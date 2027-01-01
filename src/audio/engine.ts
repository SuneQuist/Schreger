import { familyOf } from '../core/modelling';
import { fitsGesture, gestureAt, gestureTimeline } from './gesture-voice';
import { AudioGuard, LiveBudget, audioDeadline, audioLease, capabilities, resumeAudio, watchProcessor, retireProcessor, type DeviceEvent } from './audio-readiness';
import { audioAssetUrl, fetchAudioAsset } from '../storage/audio-assets';
import { TempoMap } from '../core/tempo';
import { livePhrase } from '../core/live-phrase';
import { enhancementFor } from '../core/enhancement';
import { RenderInspection, type TraceRequest } from './inspect-render';
import { SpaceBus } from './space';
import { AmbienceLayer } from './ambience';
import { spacePreset, spaceTail, usesSpace, type RecordingSpace } from '../core/space';
import { companionVelocity } from '../core/physical';
import { expressionTail } from './plan';
import { normalSoundFont, normalMix, normalTrack, normalSettings, bareSettings, bareTrack, bareProject } from './soundfont-comparison';
import { activeStroke, strokeTone, auditionStroke, type Stroke } from './articulation';
import { DEFAULT_ARTICULATION, type Articulation, type ArticulationSettings } from '../core/articulation';
import { DEFAULT_DRUM_CLARITY, MEDIA } from '../core/project';
import { audibleAudio } from '../core/audio-clips';
import { MAX_VOLUME, type MixEffects } from '../core/mix';
import { INSTRUMENT_OUTPUTS, InstrumentRoutes, initialInstrumentOutputs, instrumentRouteCounts, liveInstrumentOutputs } from './instrument-routes';
import { VoicePlayer, type VoiceTake, voiceSlice, voiceTime } from './voice';
import { MasterEffects } from './master-effects';
import { alternateTrack, chooseAlternate } from './variation';
import { AUTOMATION_PARAMETERS, PITCH_RANGE, baseValue, soundControlParameters, hasAutomation, ccFromValue, wheelFromPitch, type AutomationParameter } from '../core/automation';
import { abortable } from './abort';
import { WorkletSynthesizer } from 'spessasynth_lib';
import { ChannelPool } from './channels';
import { soundBoundaryDue } from './scheduler';
import { heldVoice, type PerformanceVoice } from './performance';
import { masterGain, trackGain } from './gain';
import { monitorOutput, type OutputMonitor } from './monitor';
import { TrackMonitor } from './track-monitor';
import { liveEvent, LiveSoundState } from './live-sound';
import { acquireBankChannels, releaseBankChannels, type BankLease } from './leases';
import {
  buildClicks, countInClicks, playbackWindow, windowEvents, windowClicks, positionAtElapsed,
  catchUpMissedEvents, WindowCursor, type Click, type PlaybackWindow, type TransportOptions
} from './transport';
import { random01, performanceFor, voiceTouch, blendAttenuation } from './feel';
import { attackAttenuation, attackVelocity, buildPlan, voiceSettings, channelPitch, type Event, type PlaybackPlan } from './plan';
import { clamp, copyPatch, patchId, type Patch, type Project, type Track, type Note, type SoundSettings } from '../core/project';
import { pcmWav, stereoWav } from '../export/wav';
import type { CatalogBank } from '../core/catalog';
import { checkSoundFontCapacity, validateSoundFont, soundFontId, type SoundFontFile } from '../core/soundfont';

export type Preset = Patch;

export type LoadedBank = CatalogBank;

interface Bank extends LoadedBank {
  routes?: InstrumentRoutes;
  synth: WorkletSynthesizer;
  pool: ChannelPool;
  data: Blob;
}

type ChannelLease = BankLease<Bank>;

interface MonitorTarget {
  trackId: string;
  sound: SoundSettings;
  sectionId?: string;
  synth?: WorkletSynthesizer;
  routes?: InstrumentRoutes;
  mixEffects?: MixEffects;
  player?: TrackMonitor;
  fail(error: unknown): void;
  close(): void;
}

// Queue worklet events ahead of the audio clock so short main-thread stalls
// (layout, GC, scrolling) do not turn note scheduling into audible jitter.
// This does not delay sound controls, which are applied live.
const LOOKAHEAD_SECONDS = .22;
const SCHEDULER_INTERVAL_MS = 30;

interface Session {
  normal?: boolean;
  audio: VoicePlayer[];
  audioIds: string[];
  channels: ChannelLease[];
  plan: PlaybackPlan;
  liveSound: LiveSoundState;
  appliedSound: SoundSettings[];
  start: number;
  cursor: WindowCursor<Event>;
  clicks: WindowCursor<Click>;
  window: PlaybackWindow;
  tailSeconds: number;
  ringSeconds: number;
  keepPerformance: boolean;
  lastSent: number;
  timer: number;
  soundTimer?: number;
  // Audio-clock deadline of the next section change; ordinary pumps can skip
  // expensive per-lane sound resolution until this point is actually reached.
  soundBoundaryAt?: number;
  onEnd: () => void;
}

// A stable final tap shared by headphones, the analyzer and the recorder.
// The master insert owns the safety compressor and configurable limiter.
function outputLimiter(context: BaseAudioContext) {
  const sink = context.createGain();
  sink.connect(context.destination);
  return sink;
}

// Some WebKit hosts can access the empty trial frame but give its
// AudioWorklet a null origin. Remember the failed capability for this page.
class TrialModuleError extends Error {}
let useDocumentForProbes=false;
export class AudioEngine {
  private banks = new Map<string, Bank>();
  private performanceVoice: PerformanceVoice | undefined;
  private performanceBank?: Bank;
  private previewBank: Bank | undefined;
  private previewTrack: Track | undefined;
  private monitorTarget: MonitorTarget | undefined;
  private importing = false;
  private session: Session | undefined;
  private generation = 0;
  private preparing = false;
  private previewTimer: number | undefined;
  private closed = false;
  private masterVolume = 70;
  private auditionIndex = 0;
  private previewEffort = 0;
  private effects?: MasterEffects;
  private room?: SpaceBus;
  private background?: AmbienceLayer;
  private previewRoom?: SpaceBus;
  private audition = new WeakMap<NonNullable<Track['variation']>, Set<number>>();
  private recorderLoaded = false;
  private recorderLoading?: Promise<void>;
  private recording = false;
  // Set only on a temporary comparison engine. Never affects playback or export.
  private normalProbe = false;
  private normalPreview = false;
  private barePreview = false;
  private requestedEffects?: MixEffects;

  private get dryListening(){return this.session?.normal || this.normalPreview;}
  private recordingError: ((error: Error) => void) | undefined;
  private clickOscillators = new Set<OscillatorNode>();

  private constructor(
    private context: AudioContext | OfflineAudioContext,
    private limiter: GainNode
  ) { }

  get presets(): Preset[] {
    return [...this.banks.values()].flatMap(bank => bank.presets);
  }

  // Immutable local files for disposable profile workers. Do not expose
  // a mutable synth, live routes or channel leases to the search.
  private bundledDigest='';
  get generalDigest(){return this.bundledDigest;}

  // A held keyboard voice must finish on its original synth even if a larger
  // accompaniment needs a new one. Do not duplicate the bank in the library.
  private *liveBanks() {
    yield* this.banks.values();
    const held = this.performanceBank;
    if (held && this.banks.get(held.id) !== held) yield held;
  }

  get routingHealth() {
    return [...this.liveBanks()].map(({ id, name, synth, routes }) => ({
      id, name, voices: synth.voiceCount,
      ...(routes?.counts ?? { outputs: 0, routes: 0, channels: 0, inserts: 0 })
    }));
  }

  get profileBanks() {
    return this.library.map(bank=>({...bank,data:this.banks.get(bank.id)!.data}));
  }

  get library(): LoadedBank[] {
    return [...this.banks.values()].map(({ id, name, size, presets }) => ({
      id,
      name,
      size,
      presets
    }));
  }

  private guard?:AudioGuard;
  private releaseDevice?:()=>void;
  private previewRequest=0;
  readonly budget=new LiveBudget();
  get healthMeters(){return this.effects?.stage.reading;}
  get live(){return Boolean(this.session);}
  onDeviceEvent?:(event:DeviceEvent,reason:string)=>void;

  private deviceEvent=(event:DeviceEvent,reason:string)=>{
    this.limiter.gain.value=0;
    try { this.onDeviceEvent?.(event,reason); }
    finally {
      if(event==='failed')this.dispose();
      else {
        try{this.panic();}
        catch{this.guard?.fail('Audio could not pause safely. Restart in Audio Health.');}
      }
    }
  };

  async activate(){
    await resumeAudio(this.voiceContext);
    if(this.closed)throw Error('Audio closed during activation.');
    this.limiter.gain.value=1;
  }

  static async create(project?: Project): Promise<AudioEngine> {
    const support=capabilities();
    if(!support.secure)throw Error('Audio needs HTTPS or localhost.');
    if(!support.audio || !support.worklets)throw Error('This browser needs Web Audio and AudioWorklet support.');
    const release=audioLease();
    let context:AudioContext|undefined, engine:AudioEngine|undefined;
    try {
      context=new AudioContext();
      if(!context.audioWorklet?.addModule)throw Error('AudioWorklet is unavailable. Check HTTPS and browser permissions.');
      engine=new AudioEngine(context,outputLimiter(context));
      engine.releaseDevice=release;
      engine.guard=new AudioGuard(context,engine.deviceEvent);
      const signal=engine.guard.signal;
      await engine.activate();
      const base=import.meta.env.BASE_URL;
      await audioDeadline(context.audioWorklet.addModule(audioAssetUrl(base,'audio/spessasynth_processor.min.js')),
        'Audio processor load',30000,signal);
      engine.effects=new MasterEffects(context,engine.limiter,'master');
      const response=await audioDeadline(fetchAudioAsset(base,'soundfonts/generaluser.sf2',{signal}),
        'Bundled SoundFont download',60000,signal);
      if(!response.ok)throw Error('SoundFont HTTP '+response.status);
      const data=await audioDeadline(response.blob(),'Bundled SoundFont read',60000,signal);
      if(!data.size)throw Error('The bundled SoundFont is empty.');
      await engine.loadBank('generaluser','GeneralUser GS',data,undefined,initialInstrumentOutputs('generaluser',project));
      await engine.activate();
      engine.guard.start();
      return engine;
    } catch (error) {
      if(engine)engine.dispose();
      else {release();void context?.close().catch(()=>{});}
      throw error;
    }
  }

  private createSynth(destination: AudioNode, outputs = liveInstrumentOutputs(1)) {
    let routes: InstrumentRoutes | undefined;
    const synth = new WorkletSynthesizer(this.context, {
      convolverMode: false,
      audioNodeCreators: {
        worklet: (context, _name, options) => {
          const node = new AudioWorkletNode(context, 'schreger-synth', {
            ...options, numberOfOutputs: outputs, outputChannelCount: Array(outputs).fill(2)
          });
          watchProcessor(node,outputs===2 ? 'Monitoring synthesizer' : 'SoundFont, contour or physical synthesizer');
          routes = new InstrumentRoutes(node, destination, outputs === 2);
          return node;
        }
      }
    });
    return { synth, routes };
  }

  private async loadBank(id: string, name: string, data: Blob, validated?: ArrayBuffer,
    outputs = liveInstrumentOutputs(1), staged = false): Promise<Bank> {
    // Read the immutable Blob before constructing a worklet, so there is no
    // unattached readiness promise while the file read is still pending.
    const buffer = validated ?? await audioDeadline(data.arrayBuffer(),'SoundFont read',45000,this.guard?.signal);
    // Start the digest before the sampler transfers the buffer. A failed
    // digest disables enhancement on this asset, never ordinary playback.
    const fingerprint=!staged&&id==='generaluser'&&globalThis.crypto?.subtle
      ? soundFontId(buffer).catch(()=>'') : undefined;
    const { synth, routes } = this.createSynth(this.effects?.input ?? this.limiter, outputs);
    const size = data.size;

    try {
      // Retain the original immutable Blob for optional isolated monitoring.
      const live=!('startRendering' in this.context);
      void synth.isReady.catch(()=>{}); // addSoundBank may throw synchronously
      const ready=Promise.all([synth.isReady, synth.soundBankManager.addSoundBank(buffer,id)]);
      void ready.catch(()=>{}); // connect itself can throw before the await
      if(live)synth.connect(this.effects?.input ?? this.limiter);
      await audioDeadline(ready,'SoundFont processor initialization',45000,this.guard?.signal);

      const reportedPresets = synth.presetList.length
        ? [...synth.presetList]
        : await new Promise<WorkletSynthesizer['presetList']>((resolve, reject) => {
          const listenerId = 'initial-presets';
          const signal=this.guard?.signal;
          const abort=()=>{cleanup();reject(signal?.reason);};

          function cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener('abort',abort);
            synth.eventHandler.removeEvent('presetListChange', listenerId);
          }

          const timer = window.setTimeout(() => {
            cleanup();
            reject(Error('Preset loading timed out'));
          }, 10000);

          if(signal?.aborted)return abort();
          signal?.addEventListener('abort',abort,{once:true});
          synth.eventHandler.addEvent('presetListChange', listenerId, list => {
            if (!list.length)
              return;

            cleanup();
            resolve([...list]);
          });
        });

      if (this.closed)
        throw Error('Audio engine has been closed.');

      const presets = reportedPresets.map(preset => copyPatch({
        ...preset,
        bankId: id === 'generaluser' ? undefined : id
      }));

      if(!live)synth.connect(this.effects?.input ?? this.limiter);
      synth.setSystemParameter('gain', masterGain(this.masterVolume));

      if(fingerprint)this.bundledDigest=await audioDeadline(fingerprint,'SoundFont analysis',30000,this.guard?.signal);
      this.guard?.signal.throwIfAborted();
      const bank = {
        id,
        name,
        size,
        presets,
        synth, routes,
        data,
        pool: new ChannelPool(synth)
      };
      if (!staged) this.banks.set(id, bank);
      return bank;
    } catch (error) {
      routes?.close();
      synth.destroy();

      throw error;
    }
  }

  private releaseBank(bank: Bank) {
    bank.routes?.close();
    bank.synth.destroy();
  }

  // An AudioWorkletNode cannot change its number of outputs. Resize one bank
  // at a time between sessions, before assigning any MIDI channels. A failed
  // or cancelled decode must not replace the last usable bank.
  private async prepareRoutes(plan: PlaybackPlan, generation: number, signal?: AbortSignal) {
    const interrupted = () => generation !== this.generation || this.closed;
    for (const [id, owners] of instrumentRouteCounts(plan.lanes)) {
      signal?.throwIfAborted();
      if (interrupted()) return false;
      const bank = this.banks.get(id);
      if (!bank?.routes) throw Error('Instrument library or output routes unavailable.');
      const current = bank.routes.outputs;
      const outputs = liveInstrumentOutputs(owners, current);
      if (outputs === current) continue;
      // When overdubbing, the two reserved returns can already cover the
      // held voice and the previous take. Avoid a decode under held notes.
      if (this.performanceBank === bank && current >= owners + 2) continue;
      const loading = this.loadBank(id, bank.name, bank.data, undefined, outputs, true);
      let replacement: Bank;
      try {
        replacement = await abortable(loading, signal);
      } catch (error) {
        if (signal?.aborted) {
          void loading.then(late => this.releaseBank(late), () => {});
          throw error;
        }
        if (interrupted()) return false;
        // Reclaiming a surplus is optional. Still play the smaller project.
        if (outputs < current) continue;
        throw error;
      }
      if (interrupted() || signal?.aborted || this.banks.get(id) !== bank) {
        this.releaseBank(replacement);
        signal?.throwIfAborted();
        return false;
      }
      replacement.routes?.inheritComparisons(bank.routes);
      this.banks.set(id, replacement);
      if (this.performanceBank !== bank) this.releaseBank(bank);
    }
    return true;
  }

  async importSoundFont(file: SoundFontFile, project?: Project): Promise<void> {
    if (this.closed || this.preparing || this.session || this.importing || this.recording)
      throw Error('Stop playback before importing an instrument library.');

    if (this.banks.has(file.id))
      return;

    checkSoundFontCapacity(this.library, file.data.size);

    this.importing = true;
    this.stopPreview();

    try {
      const buffer = await audioDeadline(file.data.arrayBuffer(),'Library read',45000,this.guard?.signal);

      validateSoundFont(buffer);

      if (await audioDeadline(soundFontId(buffer),'Library validation',30000,this.guard?.signal) !== file.id)
        throw Error('SoundFont contents do not match the saved library identity.');

      await this.loadBank(file.id, file.name, file.data, buffer, initialInstrumentOutputs(file.id,project));
    } finally {
      this.importing = false;
    }
  }

  unloadSoundFont(id: string): void {
    if (id === 'generaluser' || this.session || this.preparing || this.importing || this.recording)
      throw Error('Cannot remove this SoundFont right now.');

    this.stopPreview();

    const bank = this.banks.get(id);

    bank?.routes?.close();
    bank?.synth.destroy();
    this.banks.delete(id);
  }

  private bankFor(patch: Patch): Bank {
    const bank = this.banks.get(patch.bankId ?? 'generaluser');

    if (!bank || !bank.presets.some(preset => patchId(preset) === patchId(patch)))
      throw Error(`Instrument unavailable: ${patch.name}. Import its original SoundFont first.`);

    return bank;
  }

  meters(trackId?: string) {
    if (trackId === undefined) return this.effects?.stage.reading;
    return this.monitorTarget?.routes?.reading(trackId);
  }

  compare(trackId: string | undefined, dry: boolean) {
    if (this.recording && dry) return;
    if (trackId === undefined) this.effects?.stage.compare(dry);
    else {
      for (const bank of this.liveBanks()) bank.routes?.compare(trackId, dry);
      this.monitorTarget?.routes?.compare(trackId, dry);
    }
  }

  openMasterMonitor(): OutputMonitor {
    const tap = monitorOutput(this.context, this.limiter);
    const hide = this.effects?.stage.showTruePeak();
    return { analyser:tap.analyser, close() { hide?.(); tap.close(); } };
  }

  openMonitor(track: Track, report: (status: string) => void, sectionId?: string): OutputMonitor {
    this.monitorTarget?.close();

    const original = this.bankFor(track.instrument);
    const source = this.context.createGain();
    const tap = monitorOutput(this.context, source);
    const silent = this.context.createGain();

    // Pull the monitor's real audio through the graph, without adding it to
    // the audible mix or the WAV recorder's input.
    silent.gain.value = 0;
    tap.analyser.connect(silent);
    silent.connect(this.context.destination);
    const hideMasterPeak = this.effects?.stage.showTruePeak();

    let closed = false;

    const target: MonitorTarget = {
      trackId: track.id,
      mixEffects: track.mixEffects,
      sound: track.sound,
      sectionId,
      fail: error => {
        if (closed)
          return;

        report(`Instrument monitor unavailable: ${error instanceof Error ? error.message : String(error)}`);
        target.close();
      },
      close: () => {
        if (closed)
          return;

        closed = true;

        if (this.monitorTarget === target)
          this.monitorTarget = undefined;

        // Destroy the optional render even if a failed worklet refuses a
        // final channel message. The main synthesizers are untouched.
        try {
          target.player?.close();
        } catch (error) {
          console.warn('Could not silence the closing instrument monitor.', error);
        }

        try {
          target.routes?.close();
          target.synth?.destroy();
        } catch (error) {
          console.warn('Could not destroy the closing instrument monitor.', error);
        } finally {
          hideMasterPeak?.();
          tap.close();
          source.disconnect();
          silent.disconnect();
        }
      }
    };

    this.monitorTarget = target;
    report('Preparing selected instrument…');

    void (async () => {
      const buffer = await audioDeadline(original.data.arrayBuffer(),'Monitor bank read',45000,this.guard?.signal);

      if (closed || this.closed)
        return;

      const { synth, routes } = this.createSynth(source, 2);
      target.routes = routes;
      target.synth = synth;

      // Closing while preparation is pending rejects both operations. Attach
      // handlers to both immediately, rather than awaiting the bank first and
      // leaving readiness to reject without a handler on a rapid modal close.
      void synth.isReady.catch(()=>{});
      const pending=Promise.all([synth.isReady, synth.soundBankManager.addSoundBank(buffer, original.id)]);
      void pending.catch(()=>{});
      synth.connect(source);
      await audioDeadline(pending,'Monitor initialization',45000,this.guard?.signal);

      if (closed || this.closed)
        return;

      const bank: Bank = { ...original, synth, routes, pool: new ChannelPool(synth) };

      synth.setSystemParameter('gain', masterGain(this.masterVolume));

      const player = new TrackMonitor(track.id, {
        now: () => this.context.currentTime,
        acquire: count => bank.pool.acquire(count),
        release: (channels, fence) => {
          for (const channel of channels) routes?.release(channel);
          bank.pool.release(channels, fence);
        },
        configure: (channel, selected, voice, preview) => {
          routes?.assign(channel, track.id, this.dryListening ? undefined : target.mixEffects);
          this.configure(bank, channel, selected, voice, preview);
        },
        applySound: (channel, selected, voice, preview) => this.applySound(bank, channel, selected, voice, preview),
        send: (channel, event, time) => {
          this.sendEvent(bank, channel, event, time);
        },
        silence: (channel, fence) => this.silenceChannel(bank, channel, fence)
      }, target.fail);

      target.player = player;
      player.setSound(target.sound, target.sectionId);
      report('');
      await player.follow(this.session);
    })().catch(target.fail);

    return { analyser: tap.analyser, close: target.close };
  }

  private updateMonitor(action: (target: MonitorTarget) => void) {
    const target = this.monitorTarget;

    if (!target)
      return;

    try {
      action(target);
    } catch (error) {
      target.fail(error);
    }
  }

  private silenceChannel(bank: Bank, channel: number, fence: number) {
    bank.synth.midiChannels[channel].setSystemParameter('isMuted', true);
    bank.synth.controllerChange(channel, 7, 0);
    bank.synth.controllerChange(channel, 120, 0);

    if (fence > this.context.currentTime)
      bank.synth.controllerChange(channel, 120, 0, { time: fence });
  }

  get liveVelocities(): boolean {
    return Boolean(this.session?.plan.attacks);
  }

  get voiceContext(): AudioContext {
    if ('startRendering' in this.context) throw Error('A microphone requires a live audio context.');
    return this.context;
  }

  get elapsed(): number {
    if (!this.session)
      return 0;

    const elapsed = Math.max(0, this.context.currentTime - this.session.start);

    return positionAtElapsed(this.session.window, elapsed);
  }

  // Shared by playback, windowed events and the analyzer. Already sounding
  // strings keep their physical state until the next attack.
  setArticulation(id: string, settings?: ArticulationSettings) {
    const cell = this.session?.plan.articulations?.get(id);
    if (cell && !this.recording) {
      delete cell.physical;
      Object.assign(cell, settings ?? DEFAULT_ARTICULATION);
    }
  }

  // A single room follows the inserts for all banks and recorded clips.
  // Leave the normal output path entirely intact until a room is requested.
  private openRoom(project:Project, settings:RecordingSpace, preview=false) {
    const ids=[...project.tracks,...project.audioTracks ?? []].map(t=>t.id);
    const bus=new SpaceBus(this.effects?.input ?? this.limiter, settings, ids, project.tracks);
    if (preview) this.previewRoom=bus;
    else this.room=bus;
    return bus;
  }

  private startBackground(project:Project, settings:RecordingSpace|undefined, time:number, offset:number, length:number) {
    if (!this.background && usesSpace(settings) && settings.ambience?.level)
      this.background=new AmbienceLayer(this.effects?.input ?? this.limiter,project.seed,time,offset,length,this.masterVolume);
    this.background?.update(settings);
  }

  private closeRoom() {
    this.background?.close();
    this.background=undefined;
    if (this.room) this.performanceBank?.routes?.restoreLiveReturn();
    this.room?.close();
    this.room=undefined;
  }

  setSpace(project:Project, value?:RecordingSpace) {
    if(this.dryListening)return;
    if (this.recording || this.closed) return;
    const settings=value ?? project.space;
    if (this.previewRoom && settings) {
      this.previewRoom.update(settings,project.tracks);
      if (this.previewTrack?.instrument.isDrum)
        this.previewBank?.routes?.setDrumDistance(0,this.previewRoom.directGain(this.previewTrack.id));
    }
    if (!settings) this.stopPreview();
    const session=this.session;
    if (!session) return;
    session.liveSound.space = Boolean(settings?.enabled);
    if (this.room) {
      this.room.update(settings ?? spacePreset('dry'),project.tracks);
    } else if (usesSpace(settings)) {
      const room=this.openRoom(project,settings);
      session.plan.lanes.forEach((lane,i)=>{
        const id=lane.sourceTrackId ?? lane.track.id;
        const {bank,channel}=session.channels[i];
        const mix=project.tracks.find(track=>track.id===id)?.mixEffects;
        bank.routes?.assign(channel,id,mix,room.input(id));
      });
      session.audio.forEach((player,i)=>player.route(room.input(session.audioIds[i])));
    }
    const activeRoom=this.room;
    if (activeRoom) session.plan.lanes.forEach((lane,i)=>{
      if (!lane.track.instrument.isDrum) return;
      const {bank,channel}=session.channels[i];
      bank.routes?.setDrumDistance(channel,activeRoom.directGain(lane.sourceTrackId ?? lane.track.id));
    });
    session.tailSeconds=Math.max(.8,spaceTail(settings)+session.ringSeconds);
    const {window:w}=session;
    this.startBackground(project,settings,session.start,w.start,w.loop ? Infinity : w.end-w.start);
  }


  setSustained(id:string, settings?:import('../core/sustained').Sustained) {
    const cell=this.session?.plan.sustained?.get(id);
    if(cell && !this.recording && cell.family===settings?.family) Object.assign(cell,settings);
  }

  setImpact(id:string, settings:import('../core/struck').StruckSettings) {
    const cell = this.session?.plan.impacts?.get(id);
    if (cell && !this.recording && cell.family===settings.family) {
      delete cell.overrides;
      delete cell.technique;
      Object.assign(cell,settings);
    }
  }

  setDrumClarity(id:string,value:number) {
    if(this.dryListening)return;
    if (this.recording || this.closed) return;
    for (const bank of this.liveBanks()) bank.routes?.setDrumClarity(id,value);
    this.updateMonitor(target=>target.routes?.setDrumClarity(id,value));
  }

  setInstrumentEffects(id: string, settings?: MixEffects) {
    const inserts = this.session?.liveSound.trackInserts;
    if (settings) inserts?.add(id);
    else inserts?.delete(id);
    if (!this.dryListening) for (const bank of this.liveBanks()) bank.routes?.set(id, settings);
    this.updateMonitor(target => {
      if (target.trackId !== id) return;
      target.mixEffects = settings;
      if (!this.dryListening) target.routes?.set(id, settings);
    });
  }

  setEffects(settings?: MixEffects) {
    if (this.session) this.session.liveSound.masterInsert = Boolean(settings);
    this.requestedEffects = settings;
    if (!this.dryListening) this.effects?.set(settings);
  }

  setMaster(volume: number) {
    this.masterVolume = clamp(volume, 0, MAX_VOLUME);
    if (this.session) this.session.liveSound.master = this.masterVolume;
    this.effects?.level(this.masterVolume);
    this.background?.level(this.masterVolume);
    this.session?.audio.forEach(player => player.level(this.masterVolume));

    for (const bank of this.liveBanks())
      bank.synth.setSystemParameter('gain', masterGain(this.masterVolume));

    this.updateMonitor(target => target.synth?.setSystemParameter('gain', masterGain(this.masterVolume)));
  }

  private configure(bank: Bank, channel: number, track: Track, voice: number, preview = false, directGain=1) {
    const synthesizer = bank.synth;
    const patch = track.instrument;
    bank.routes?.kit(channel,patch.isDrum ? track.drumClarity ?? DEFAULT_DRUM_CLARITY : undefined,directGain);

    synthesizer.controllerChange(channel, 120, 0); // all sound off on this channel only
    synthesizer.controllerChange(channel, 121, 0); // reset controllers before reusing it
    synthesizer.midiChannels[channel].setDrums(patch.isDrum);
    synthesizer.controllerChange(channel, 0, patch.bankMSB);
    synthesizer.controllerChange(channel, 32, patch.bankLSB);
    synthesizer.programChange(channel, patch.program);

    synthesizer.pitchWheelRange(channel, PITCH_RANGE);
    synthesizer.pitchWheel(channel, 8192);
    synthesizer.controllerChange(channel, 11, 127);
    synthesizer.controllerChange(channel, 1, 0);
    synthesizer.channelPressure(channel, 0);
    this.applySound(bank, channel, track, voice, preview);
    synthesizer.midiChannels[channel].setSystemParameter('isMuted', false);
  }

  private applySound(bank: Bank, channel: number, track: Track, voice: number, preview = false) {
    const synthesizer = bank.synth;
    const settings = track.sound;
    const voiceMix = preview
      ? { volume: settings.volume, pan: settings.pan, pitch: settings.pitch }
      : voiceSettings(track, voice);

    const part = synthesizer.midiChannels[channel];

    // Updating a control must never reset a channel or cut off its current notes.
    const automated = (parameter: AutomationParameter) => !preview && hasAutomation(track, parameter);
    // The fader remains authoritative even while CC7 automation is active.
    // Updating it changes held notes without replacing the scheduled lane.
    part.setSystemParameter('gain', trackGain(settings.volume, preview ? 1 : settings.repetition.voices));
    if (!automated('volume')) {
      synthesizer.controllerChange(channel, 7, 100);
    }
    if (!automated('pan')) synthesizer.controllerChange(channel, 10, ccFromValue('pan', voiceMix.pan));
    for (const parameter of soundControlParameters) {
      if (!automated(parameter))
        this.sendControl(bank, channel, parameter, baseValue(settings, parameter));
    }
    const tuning = channelPitch(track, voice, preview);
    part.setSystemParameter('fineTune', tuning.fineTune);
    if (tuning.wheel !== null)
      synthesizer.pitchWheel(channel, tuning.wheel);
  }

  private sendControl(bank: Bank, channel: number, parameter: AutomationParameter, value: number, time?: number) {
    const options = time === undefined ? undefined : { time };
    if (parameter === 'pitch')
      bank.synth.pitchWheel(channel, wheelFromPitch(value), options);
    else if (parameter === 'pressure')
      bank.synth.channelPressure(channel, ccFromValue(parameter, value), options);
    else
      bank.synth.controllerChange(channel, AUTOMATION_PARAMETERS[parameter].cc, ccFromValue(parameter, value), options);
  }

  setVelocities(trackId: string, values: ReadonlyMap<string, number>) {
    const cells = this.session?.plan.attacks?.get(trackId);
    if (!cells || this.recording) return;
    for (const [id, value] of values) {
      const cell = cells.get(id);
      if (cell) cell.value = clamp(Math.round(value), 0, 127);
    }
  }

  // Offline comparison only. The physical and sampler event queues must
  // both become due at the same process() call. The control messages share
  // the timestamp too, preserving the planner's off/control/on ordering.
  private sendMatchedEvent(bank: Bank, channel: number, event: Event, lead: number, rate: number) {
    if (!bank.routes) throw Error('Matched probes need instrument routes.');
    // Round up to the first frame at or after the scheduled event. Snap
    // sub-1e-7 frame numerical jitter at grid points, including after seek.
    const frame = lead + Math.ceil(event.time * rate - 1e-7);
    // Keep both clocks safely inside the interval (F-1,F]. The worklet
    // rounds UP to the next sample. An exact endpoint can round up again
    // after repeated floating-point process() increments. This bias has
    // zero whole-sample advance and applies neither to score nor output.
    const time = Math.max(0, (frame - .25) / rate);
    bank.routes.boundary(time);
    this.sendEvent(bank, channel, event, time);
  }

  private sendEvent(bank: Bank, channel: number, event: Event, time: number) {
    if (event.control)
      this.sendControl(bank, channel, event.control.parameter, event.control.value, time);
    else if (event.on) {
      const velocity = attackVelocity(event);
      if (velocity > 0 && event.companion) {
        if(event.stem==='modelStem')return;
        const { parent } = event.companion;
        const c = parent.settings.physical?.companion;
        if (!activeStroke(parent) || !parent.settings.physical?.enabled || !c?.enabled || !c.alternate || !c.volume) return;
        bank.routes?.shape(channel, event.key, { touch:event.touch, companion:event.companion, attenuation:0 }, time);
        bank.synth.noteOn(channel, event.key, companionVelocity(velocity,c.velocity), { time });
        return;
      }
      if (velocity > 0) {
        // Reserve a neutral shape only for an audible plain repeat. Muted
        // attacks and the inactive side of a split must not enqueue a slot.
        if (event.touch || event.fade || event.stroke || event.reserveShape || event.stem) {
          let stroke = event.stroke;
          if (stroke && event.fade) {
            // Equal-power SF layers share one vibrating string.
            const high = (event.attack?.value ?? event.velocity) >= event.fade.threshold;
            if (event.fade.alternate !== high) stroke = { ...stroke, sampleOnly: true };
          }
          bank.routes?.shape(channel, event.key, { touch: event.touch, attenuation: attackAttenuation(event), stroke, ...(event.stem&&{stem:event.stem}) },
            activeStroke(stroke) ? time : undefined);
        }
        bank.synth.noteOn(channel, event.key, velocity, { time });
      }
    }
    else {
      if (event.companion || activeStroke(event.stroke)) bank.routes?.boundary(time);
      bank.synth.noteOff(channel, event.key, { time });
    }
  }

  setTrackSound(trackId: string, sound: SoundSettings, sectionId?: string) {
    const session = this.session;
    session?.liveSound.preview(trackId, sound, sectionId);

    this.updateMonitor(target => {
      if (target.trackId !== trackId)
        return;

      target.sound = sound;
      target.sectionId = sectionId;
      target.player?.setSound(sound, sectionId);
    });

    if (this.previewBank && this.previewTrack?.id === trackId) {
      this.previewTrack = { ...this.previewTrack, sound:this.barePreview ? bareSettings(sound) : this.normalPreview ? normalSettings(sound) : sound };
      this.applySound(this.previewBank, 0, this.previewTrack, 0, true);
    }

    if (session)
      this.refreshLiveSound(session);
  }

  // Commit/cancel a gesture or restore a sound-only history snapshot without
  // touching the note cursor, leased channels or the transport's audio clock.
  syncTrackSound(track: Track): void {
    this.setInstrumentEffects(track.id, track.mixEffects);
    const session = this.session;
    session?.liveSound.sync(track);
    this.updateMonitor(target => {
      if (target.trackId !== track.id)
        return;
      target.sound = track.sections?.find(section => section.id === target.sectionId)?.sound ?? track.sound;
      target.player?.setSound(target.sound, target.sectionId);
    });
    if (this.previewBank && this.previewTrack?.id === track.id) {
      const sectionId = this.monitorTarget?.sectionId;
      const sound = track.sections?.find(section => section.id === sectionId)?.sound ?? track.sound;
      this.previewTrack = { ...this.previewTrack, sound:this.barePreview ? bareSettings(sound) : this.normalPreview ? normalSettings(sound) : sound };
      this.applySound(this.previewBank, 0, this.previewTrack, 0, true);
    }
    if (session)
      this.refreshLiveSound(session);
  }

  // Selecting a scope changes audition/monitor controls only. It must not be
  // interpreted as an edit to whichever section currently owns a shared lane.
  setMonitorScope(track: Track, sectionId?: string): void {
    this.updateMonitor(target => {
      if (target.trackId !== track.id)
        return;
      target.sectionId = sectionId;
      target.sound = track.sections?.find(section => section.id === sectionId)?.sound ?? track.sound;
      target.player?.setSound(target.sound, sectionId);
    });
  }

  private refreshLiveSound(session: Session): void {
    if (this.session !== session)
      return;
    const position = positionAtElapsed(session.window, this.context.currentTime - session.start);
    session.plan.lanes.forEach((lane, index) => {
      const track = session.liveSound.trackAt(lane, position);
      if (session.appliedSound[index] === track.sound)
        return;
      const { bank, channel } = session.channels[index];
      this.applySound(bank, channel, track, lane.voice);
      session.appliedSound[index] = track.sound;
    });
    this.updateMonitor(target => target.player?.refreshSound());
  }

  private scheduleSoundBoundary(session: Session): void {
    if (this.session !== session)
      return;
    clearTimeout(session.soundTimer);
    const now = this.context.currentTime;
    const delay = session.liveSound.nextBoundaryDelay(session.window, now - session.start);
    session.soundBoundaryAt = delay === undefined ? undefined : now + delay;
    if (delay === undefined)
      return;
    // Channel gain and direct drum tuning do not accept future timestamps in
    // SpessaSynth. Apply at the running audio-clock boundary, without sending
    // next-section settings early along with the note scheduler's lookahead.
    session.soundTimer = window.setTimeout(() => {
      this.refreshLiveSound(session);
      this.scheduleSoundBoundary(session);
    }, Math.max(1, Math.min(delay * 1000, 2147483647)));
  }

  // Channel zero is reserved for interactive audition, never transport.
  // Realistic mode uses it for sustained and simultaneous held notes.
  async openPerformance(track: Track, scene?:Project): Promise<PerformanceVoice> {
    if (this.closed || this.preparing || this.session || this.importing || this.recording)
      throw Error('Stop playback before opening the instrument.');

    const generation = this.generation;
    await this.activate();

    if (this.closed || generation !== this.generation || this.preparing || this.session || this.importing || this.recording)
      throw Error('Instrument preparation was interrupted.');

    this.stopPreview();
    const player=scene&&livePhrase(scene,track,this.bundledDigest,this.context.sampleRate);
    if(player)track=player.voice;
    const bank = this.bankFor(track.instrument);
    const alternate = alternateTrack(track);
    if (track.variation) this.bankFor(alternate.instrument);
    const extra = track.variation ? await bank.pool.acquire(1) : [];
    if (this.closed || generation !== this.generation || this.preparing || this.session || this.importing || this.recording) {
      if (extra.length) bank.pool.release(extra, this.context.currentTime);
      throw Error('Instrument preparation was interrupted.');
    }
    const channels = [0, ...extra];
    try {
      for (const channel of channels) {
        bank.routes?.assign(channel, track.id, track.mixEffects);
        this.configure(bank, channel, channel ? alternate : track, 0, true);
        // Drums need direct tuning converted to a wheel for live bends.
        if (track.instrument.isDrum) {
          bank.synth.midiChannels[channel].setSystemParameter('fineTune', 0);
          this.sendControl(bank, channel, 'pitch', track.sound.pitch);
        }
      }
    } catch (error) {
      for (const channel of channels) bank.routes?.release(channel);
      if (extra.length) bank.pool.release(extra, this.context.currentTime);
      throw error;
    }
    const next = new Set<number>();
    const held = new Map<number, number[]>();
    let index = 0;
    const voice = heldVoice(
      () => this.context.currentTime,
      (key, velocity) => {
        if (velocity <= 0) return;
        const v = track.variation;
        index++;
        const performanceTouch = track.feel && performanceFor(track.feel, index, track.id, key);
        const contact=player?.press(this.context.currentTime,key,velocity);
        const stroke = auditionStroke(track, key, velocity);
        if(stroke&&contact?.noteColour)stroke.noteOffsets=contact.noteColour.offsets;
        if (stroke) {
          // A live key has no planned duration or fingering. Give each held
          // pitch a string of its own and let the actual key-up stop the pair.
          if (!stroke.struck) stroke.stringId += '/held/' + key;
          stroke.seed = (stroke.seed ^ Math.imul(index, 0x9e3779b9)) >>> 0;
          stroke.duration = Infinity;
        }
        const pressed: number[] = [];
        const chosen = chooseAlternate(track, key, velocity, next) ? extra[0] : 0;
        for (const channel of channels) {
          const attenuation = v?.mode === 'velocity' && v.fade
            ? blendAttenuation(velocity, v.threshold, v.fade, channel !== 0)
            : channel === chosen ? 0 : Infinity;
          if (!Number.isFinite(attenuation)) continue;
          const sounding=channel?alternate:track;
          const auto=enhancementFor(sounding,undefined,undefined,Math.sin(index*2.4),this.bundledDigest,stroke,key,velocity);
          const touch = auto || contact?.contour || track.contour || track.excitation || track.fingerprint
            ? voiceTouch(performanceTouch,track,contact,undefined,auto) : performanceTouch;
          if (touch || attenuation || stroke) bank.routes?.shape(channel, key, {
            touch, attenuation, stroke:stroke && pressed.length ? { ...stroke, sampleOnly:true } : stroke
          });
          bank.synth.noteOn(channel, key, clamp(velocity + (touch?.velocity ?? 0), 1, 127));
          pressed.push(channel);
        }
        held.set(key, pressed);
      },
      key => {
        player?.release(this.context.currentTime,key);
        for (const channel of held.get(key) ?? []) bank.synth.noteOff(channel, key);
        held.delete(key);
      },
      () => {
        for (const channel of channels) {
          bank.synth.controllerChange(channel, 120, 0);
          bank.routes?.release(channel);
        }
        if (extra.length) bank.pool.release(extra, this.context.currentTime + .025);
        if (this.performanceVoice === voice) {
          this.performanceVoice = undefined;
          this.performanceBank = undefined;
          if (this.banks.get(bank.id) !== bank) this.releaseBank(bank);
        }
      },
      (parameter, value) => {
        for (const channel of channels) this.sendControl(bank, channel, parameter, value);
      }
    );

    this.performanceVoice = voice;
    this.performanceBank = bank;

    return voice;
  }

  preview(track: Track, key: number, velocity = 100, kind?: Articulation, stringIndex?: number, demonstrate = false, actions?: import('../core/articulation').NoteActions, scene?:Project, note?:Note, normal=false, bare=false) {
    if (this.closed || this.preparing || this.session || this.importing || this.recording)
      return;

    if (velocity > 0 && this.context.state && this.context.state!=='running') {
      const request=++this.previewRequest;
      void this.activate().then(()=>{
        if(request===this.previewRequest && !this.closed)
          this.preview(track,key,velocity,kind,stringIndex,demonstrate,actions,scene,note,normal,bare);
      }).catch(()=>this.guard?.fail('Note preview could not resume. Restart audio in Audio Health.'));
      return;
    }
    if (velocity <= 0) {
      this.stopPreview();
      return;
    }
    if (bare) {
      normal=true;
      track=bareTrack(track,true);
    }
    // Alternating the sample program must not change the physical model.
    const sourceTrack = track;
    if (track.variation) {
      const next = this.audition.get(track.variation) ?? new Set<number>();
      this.audition.set(track.variation, next);
      if (chooseAlternate(track, key, velocity, next)) track = alternateTrack(track);
    }
    const bank = this.bankFor(track.instrument);
    // Frequent velocity auditions can reuse the same filters and waveshapers.
    const room=normal ? undefined : scene?.space;
    const reuse = this.previewBank === bank && this.previewTrack?.id === track.id &&
      Boolean(this.previewRoom)===usesSpace(room);
    this.stopPreview(false, reuse);
    if (normal) {
      this.normalPreview=true;
      this.barePreview=bare;
      this.effects?.set(undefined);
      track=normalTrack(track);
    }
    if (reuse) {
      bank.routes?.set(track.id, track.mixEffects);
      if (room) this.previewRoom?.update(room,scene?.tracks);
    } else {
      const bus=scene && usesSpace(room) ? this.openRoom(scene,room,true) : undefined;
      bank.routes?.assign(0, track.id, track.mixEffects,bus?.input(track.id));
    }
    this.configure(bank, 0, track, 0, true,this.previewRoom?.directGain(track.id));

    this.previewBank = bank;
    this.previewTrack = track;

    const monitor = this.monitorTarget?.player;

    const performanceTouch = track.feel && performanceFor(track.feel, ++this.auditionIndex, track.id, key);
    const inferred=!normal&&note?.inferredAction?{...note,actions:actions??note.actions}:undefined;
    const tempo=scene&&(inferred||note?.swell)?new TempoMap(scene):undefined;
    const seconds=note&&tempo?tempo.secondsAt(note.start+note.duration)-tempo.secondsAt(note.start):undefined;
    const motion=inferred && fitsGesture(inferred,familyOf(sourceTrack))
      ? (tempo ? gestureTimeline([...sourceTrack.notes.filter(n=>n.id!==inferred.id),inferred],familyOf(sourceTrack),tempo).get(inferred)
        : gestureAt(inferred,.85)) : undefined;
    const auditionSeconds=motion?clamp(motion.seconds,.12,4):.35;
    const stroke = normal ? undefined : auditionStroke(sourceTrack, key, velocity, kind, stringIndex, inferred?.actions??actions, note);
    if(stroke && motion) {
      stroke.duration=auditionSeconds;
      if(motion.from!==undefined)stroke.from=motion.from;
    }
    if(stroke && note?.noteColour && note.noteColour.profile.endsWith(':material') &&
      sourceTrack.articulation?.physical?.enabled)stroke.noteOffsets=note.noteColour.offsets;
    velocity = clamp(velocity + (performanceTouch?.velocity ?? 0), 1, 127);
    const press = (pitch: number, attack?: Stroke) => {
      if (normal) {
        bank.synth.noteOn(0, pitch, velocity);
        return;
      }
      const gesture=strokeTone(track,attack,note);
      const effort=note&&scene?random01(scene.seed,note.id,0)*2-1:Math.sin(++this.previewEffort*2.4);
      const auto=enhancementFor(track,note,gesture?.contour,effort,this.bundledDigest,attack,key,velocity);
      const touch=motion || auto || gesture || track.contour || track.excitation || track.fingerprint ||
        note?.swell || note?.contour || note?.excitation || note?.fingerprint
        ? voiceTouch(performanceTouch,track,note,gesture,auto,seconds) : performanceTouch;
      if(touch&&motion&&pitch===key)touch.gesture=motion;
      if (touch || attack) bank.routes?.shape(0, pitch, { touch, stroke: attack, attenuation: 0 });
      bank.synth.noteOn(0, pitch, velocity);
      this.updateMonitor(target => {
        if (target.player === monitor) monitor?.preview(track, pitch, velocity, touch, attack);
      });
    };
    const release = (pitch: number) => {
      bank.synth.noteOff(0, pitch);
      this.updateMonitor(target => {
        if (target.player === monitor) monitor?.releasePreview(pitch);
      });
    };
    const audition = (attack?: Stroke) => {
      press(key, attack);
      this.previewTimer = window.setTimeout(() => {
        release(key);
        this.previewTimer = undefined;
      }, auditionSeconds*1000);
    };
    // A standalone Soundboard audition has no predecessor. Demonstrate a
    // short connected pair. A new click cancels the pending second strike.
    if (demonstrate && activeStroke(stroke) && ['hammer', 'pull', 'slide'].includes(stroke.kind)) {
      const interval = stroke.kind === 'slide' ? (key >= 5 ? -5 : 5) : stroke.kind === 'hammer' ? -2 : 2;
      const from = clamp(key + interval, 0, 127);
      if (from !== key) {
        press(from, { ...stroke, kind: 'finger', fret: Math.max(0, stroke.fret + from - key), duration: .18 });
        this.previewTimer = window.setTimeout(() => {
          release(from);
          audition({ ...stroke, from, fromVelocity: velocity, fromAge: .18 });
        }, 180);
        return;
      }
    }
    audition(stroke);
  }

  stopPreview(keepPerformance = false, reuseRoute = false) {
    this.previewRequest++;
    if (this.normalPreview) {
      this.normalPreview=false;
      this.barePreview=false;
      this.effects?.set(this.requestedEffects);
    }
    if (!keepPerformance) {
      this.performanceVoice?.close();
      this.performanceVoice = undefined;
    }

    if (this.previewTimer !== undefined) {
      clearTimeout(this.previewTimer);

      this.previewTimer = undefined;
    }

    this.previewBank?.synth.controllerChange(0, 120, 0);
    if (!reuseRoute) {
      this.previewBank?.routes?.release(0);
      this.previewRoom?.close();
      this.previewRoom=undefined;
    }
    this.previewBank = undefined;
    this.previewTrack = undefined;
    this.updateMonitor(target => target.player?.stopPreview());
  }

  async play(
    project: Project,
    onEnd: () => void,
    options: TransportOptions = { loop: false, metronome: false },
    onStart?: (start: number, duration: number) => void
  ): Promise<boolean> {
    if (this.closed || this.preparing || this.importing)
      return false;

    this.stop(Boolean(options.keepPerformance));

    const generation = ++this.generation;

    this.preparing = true;

    let channels: ChannelLease[] = [];

    try {
      options.signal?.throwIfAborted();
      await abortable(this.activate(), options.signal);
      if (generation !== this.generation || this.closed)
        return false;

      const mode = this.recording || options.keepPerformance ? 'tuned' :
        options.playbackSound ?? (options.normalSoundFont ? 'normal' : 'tuned');
      const normal = mode !== 'tuned';
      const originalEffects = project.mixEffects;
      if (mode === 'bare') project=bareProject(project);
      let plan: PlaybackPlan;
      try {
        plan = buildPlan(project, Boolean(options.editVelocities),this.bundledDigest,undefined,this.voiceContext.sampleRate);
      } catch (error) {
        // Never block a previously playable dense project just because live
        // split layers would exceed the channel or event budget.
        if (!options.editVelocities) throw error;
        plan = buildPlan(project,false,this.bundledDigest,undefined,this.voiceContext.sampleRate);
      }
      // Normal keeps the performed timing, split gates and same-string cuts.
      if (normal) {
        if (mode === 'normal') plan = normalSoundFont(plan);
        this.requestedEffects = originalEffects;
        project = normalMix(project);
      }
      const liveSound = new LiveSoundState(project, plan, normal, mode === 'bare');
      const ringSeconds=expressionTail(plan);
      const region = playbackWindow(project, options, plan.end);
      const clicks = options.metronome ? buildClicks(project) : [];
      const firstEvents = windowEvents(plan.events, region.start, region.end);
      const firstClicks = windowClicks(clicks, region.start, region.end);
      const loopEvents = region.loop ? windowEvents(plan.events, region.loopStart, region.end) : [];
      const loopClicks = region.loop ? windowClicks(clicks, region.loopStart, region.end) : [];

      const audio = audibleAudio(project);
      if (!plan.events.length && !clicks.length && !options.allowSilence && !options.voiceTake?.enabled && !audio.length)
        throw Error('Add notes to an audible track first.');

      if (!await this.prepareRoutes(plan, generation, options.signal)) return false;
      const laneBanks = plan.lanes.map(lane => this.bankFor(lane.track.instrument));

      // Preserve plan order so event lane indices still address the right bank.
      const allocated = await acquireBankChannels(
        laneBanks,
        () => this.context.currentTime,
        () => generation !== this.generation || this.closed,
        options.signal
      );

      if (!allocated)
        return false;

      channels = allocated;
      options.signal?.throwIfAborted();

      this.setMaster(project.masterVolume);
      if(normal) this.effects?.set(undefined);
      else this.setEffects(project.mixEffects);

      const room=usesSpace(project.space)?this.openRoom(project,project.space):undefined;
      const appliedSound: SoundSettings[] = [];
      plan.lanes.forEach((lane, index) => {
        const { bank, channel } = channels[index];
        const track = liveSound.trackAt(lane, region.start);
        const id=lane.sourceTrackId ?? track.id;
        bank.routes?.assign(channel,id,track.mixEffects,room?.input(id));
        this.configure(bank, channel, track, lane.voice,false,room?.directGain(id));
        appliedSound.push(track.sound);
      });

      const countIn = options.countIn ? countInClicks(project, options.startTick ?? 0) : undefined;
      const firstBeat = this.context.currentTime + .09;
      const start = firstBeat + (countIn?.duration ?? 0);

      this.effects?.start(start, project.seed, project.masterVolume);
      const session: Session = {
        normal, audio: [],
        audioIds:[],
        channels,
        plan,
        liveSound,
        appliedSound,
        start,
        cursor: new WindowCursor(firstEvents, loopEvents, region),
        clicks: new WindowCursor(firstClicks, loopClicks, region),
        window: region,
        ringSeconds, tailSeconds: options.tailSeconds ?? Math.max(.8,spaceTail(project.space)+ringSeconds),
        keepPerformance: Boolean(options.keepPerformance),
        lastSent: start,
        timer: 0,
        onEnd
      };

      this.session = session;
      const output = this.effects?.input ?? this.limiter;
      this.startBackground(project,project.space,start,region.start,region.loop?Infinity:region.end-region.start);
      if (options.voiceTake?.enabled) {
        session.audioIds.push('voice-take');
        session.audio.push(new VoicePlayer(this.context,room?.input('voice-take') ?? output,options.voiceTake,project,region,start));
      }
      for (const track of audio) {
        const media = track[MEDIA];
        if (!media) throw Error(`Missing audio for ${track.name}. Open the saved .schreger file.`);
        session.audioIds.push(track.id);
        session.audio.push(new VoicePlayer(this.context, room?.input(track.id) ?? output, {
          buffer: media.buffer, volume: track.volume, offsetMs: 0, tick: 0, enabled: true
        }, project, region, start, track.clips));
      }
      this.updateMonitor(target => { void target.player?.follow(session); });
      if (countIn) {
        for (const click of countIn.clicks)
          this.scheduleClick(firstBeat + click.time, click.accent);
      }

      onStart?.(start, region.end - region.start);

      this.budget.reset();
      session.timer = window.setInterval(() => this.pump(session), SCHEDULER_INTERVAL_MS);

      this.pump(session);
      this.scheduleSoundBoundary(session);

      return true;
    } catch (error) {
      if (this.session)
        this.stop(Boolean(options.keepPerformance));
      else {
        this.closeRoom();
        if(options.normalSoundFont || options.playbackSound && options.playbackSound!=='tuned')this.effects?.set(this.requestedEffects);
        for (const { bank, channel } of channels) bank.routes?.release(channel);
        releaseBankChannels(channels, this.context.currentTime);
      }

      throw error;
    } finally {
      this.preparing = false;
    }
  }

  private pump(session: Session) {
    if (this.session !== session)
      return;

    const now = this.context.currentTime;
    this.budget.sample(performance.now(),SCHEDULER_INTERVAL_MS);
    this.effects?.stage.relaxReporting(this.budget.reduced);
    // Sections are refreshed at their scheduled boundaries and on explicit
    // edits. Rechecking every lane every 30 ms used CPU even on static songs.
    // Recover if the boundary timer was delayed by a busy main thread.
    if (soundBoundaryDue(session.soundBoundaryAt, now)) {
      this.refreshLiveSound(session);
      this.scheduleSoundBoundary(session);
    }
    const horizon = now + LOOKAHEAD_SECONDS;
    for (const player of session.audio) player.pump(now, horizon);
    let next = session.cursor.peek();

    // Separate a late timer from a genuinely overdue MIDI event. A long
    // gap during a rest or inside the lookahead reserve need not delay sound.
    if (next) this.budget.dueNote(now - (session.start + next.time));

    // An export must not silently shift notes when browser timers are throttled.
    if (this.recording && next && now - (session.start + next.time) > .05) {
      this.recordingError?.(Error('Audio scheduling was interrupted. Keep the tab active and export again.'));
      this.stop();

      return;
    }

    // A heavily throttled tab must not replay several missed loop cycles at once.
    if (session.window.loop && next && now - (session.start + next.time) > .5) {
      this.stop(session.keepPerformance);
      session.onEnd();
      return;
    }

    if (next && now - (session.start + next.time) > .075) {
      const caught = catchUpMissedEvents(session.cursor, session.start, now);
      for (const event of caught.events) {
        const { bank, channel } = session.channels[event.lane];
        this.sendEvent(bank, channel, liveEvent(event, session.plan.lanes[event.lane], session.liveSound, session.window), now);
      }
      if (caught.events.length)
        session.lastSent = Math.max(session.lastSent, now);
      next = session.cursor.peek();
    }

    while (next && session.start + next.time <= horizon) {
      const event = next.item;
      const { bank, channel } = session.channels[event.lane];
      const scheduled = session.start + next.time;
      // A dense pump can outlive its clock snapshot. Re-read only for
      // measured attacks and leave ordinary controller ordering intact.
      const clock = event.on && event.stroke?.supportDelay48 ? this.context.currentTime : now;
      const launch = liveEvent(event, session.plan.lanes[event.lane], session.liveSound, session.window,
        clock > scheduled + 1e-8 ? undefined : next.time);
      const time = Math.max(now, scheduled);
      this.sendEvent(bank, channel, launch, time);
      session.lastSent = Math.max(session.lastSent, time);

      session.cursor.advance();

      next = session.cursor.peek();
    }

    let click = session.clicks.peek();

    if (session.window.loop && click && now - (session.start + click.time) > .5) {
      this.stop(session.keepPerformance);
      session.onEnd();
      return;
    }

    while (click && session.start + click.time <= horizon) {
      const delay = session.start + click.time - now;

      // Do not play a burst of old clicks if a background tab resumes late.
      if (delay >= -.03)
        this.scheduleClick(this.context.currentTime + Math.max(0, delay), click.item.accent);

      session.clicks.advance();

      click = session.clicks.peek();
    }

    this.updateMonitor(target => target.player?.pump(horizon));

    if (!session.window.loop && !next && now >= session.start + session.window.end - session.window.start + session.tailSeconds) {
      this.stop(session.keepPerformance);
      session.onEnd();
    }
  }

  private scheduleClick(time: number, accent: boolean) {
    if (!this.masterVolume)
      return;

    const clickVolume = (accent ? .10 : .06) * this.masterVolume / 100;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();

    oscillator.frequency.value = accent ? 1350 : 950;

    gain.gain.setValueAtTime(.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(.0001, clickVolume), time + .003);
    gain.gain.exponentialRampToValueAtTime(.0001, time + .045);

    oscillator.connect(gain);
    gain.connect(this.context.destination);
    this.clickOscillators.add(oscillator);

    oscillator.onended = () => {
      this.clickOscillators.delete(oscillator);
      oscillator.disconnect();
      gain.disconnect();
    };

    oscillator.start(time);
    oscillator.stop(time + .05);
  }

  // A separate offline graph uses the identical worklet, instrument inserts,
  // master bus, decoded clips and controller path. Feed bounded batches while
  // its clock is suspended so dense scores cannot outrun the scheduler.
  // Use a private export coordinator. Its recording flag, preview channel
  // and cancellation controller must never belong to the live transport.
  // renderOffline reads the selected bank's immutable Blob into a fresh graph.
  renderProbe(project:Project, signal:AbortSignal, seconds:number, seek=0, normal=false, clock?:'matched') {
    if(this.closed||!Number.isFinite(seconds)||seconds<=0||seconds>12)
      throw Error('Cannot render this instrument preview.');
    const probe=new AudioEngine(this.context,this.limiter);
    probe.bundledDigest=this.bundledDigest;
    probe.normalProbe=normal;
    probe.banks=new Map(this.banks);
    return probe.renderWav(project,signal,()=>{},undefined,undefined,seconds,seek,clock);
  }

  // The comparison clock belongs to this render only. A matching session
  // can include a signal trace. Ordinary playback and exports stay unchanged.
  async renderWav(project: Project, signal: AbortSignal, progress: (fraction: number) => void,
    take?: VoiceTake, trace?:TraceRequest, excerptSeconds?:number, seek=0, clock?:'matched') {
    // Offline contexts have no close(). Some browsers retain their worklet
    // and decoded bank long after disconnecting it. Give each matching trial
    // a disposable, same-origin owner. No URLs or project data enter the frame.
    if (!excerptSeconds || trace || take || useDocumentForProbes || typeof document==='undefined')
      return this.renderOffline(OfflineAudioContext, project, signal, progress, take, trace, excerptSeconds, seek, clock);
    signal.throwIfAborted();
    const owner=document.createElement('iframe');
    owner.hidden=true;
    owner.tabIndex=-1;
    owner.setAttribute('aria-hidden','true');
    owner.dataset.matchTrial='';
    document.body.append(owner);
    try {
      const realm=owner.contentWindow as (Window & typeof globalThis) | null;
      return await this.renderOffline(realm?.OfflineAudioContext ?? OfflineAudioContext,
        project, signal, progress, take, trace, excerptSeconds, seek, clock);
    } catch (reason) {
      // WebKit can mask the underlying module error under strict CSP. Use
      // the failing operation, never a browser name or localized message.
      signal.throwIfAborted();
      if(!(reason instanceof TrialModuleError))throw reason;
      useDocumentForProbes=true;
    } finally { owner.remove(); }
    return this.renderOffline(OfflineAudioContext,project,signal,progress,take,trace,excerptSeconds,seek,clock);
  }

  private async offlineModule(context:OfflineAudioContext,inFrame:boolean){
    try{
      await context.audioWorklet.addModule(audioAssetUrl(import.meta.env.BASE_URL,'audio/spessasynth_processor.min.js'));
    }catch(cause){
      if(inFrame)throw new TrialModuleError('Could not load the trial processor.',{cause});
      throw cause;
    }
  }

  private async renderOffline(Context: typeof OfflineAudioContext, project: Project, signal: AbortSignal,
    progress: (fraction: number) => void, take?: VoiceTake, trace?:TraceRequest, excerptSeconds?:number, seek=0, clock?:'matched') {
    if (this.closed || this.preparing || this.session || this.importing || this.recording)
      throw Error('Stop playback before exporting audio.');
    signal.throwIfAborted();
    const performancePlan = buildPlan(project,false,this.bundledDigest,undefined,this.voiceContext.sampleRate);
    const plan = this.normalProbe ? normalSoundFont(performancePlan) : performancePlan;
    if(this.normalProbe)project=normalMix(project);
    const audio = audibleAudio(project);
    if (!plan.events.length && !audio.length && !(take?.enabled && take.volume &&
        voiceSlice(voiceTime(project, take), take.buffer.duration, 0, plan.end)))
      throw Error('Add notes, an audible audio track or a voice take first.');
    // Reference matching only reads the start of each WAV. Skip rendering
    // the unused release tail without changing the plan, effects or latency.
    // A phrase check uses the live transport's controller and held-note
    // chase. Keep the uncut performance plan until after interpretation.
    if (seek) {
      if (!(seek>0 && seek<plan.end && excerptSeconds && excerptSeconds>0) || trace || take)
        throw Error('Choose a phrase within the playable song.');
      plan.events = windowEvents(plan.events,seek,plan.end);
    }
    const full = plan.end - seek + Math.max(2,spaceTail(project.space)+expressionTail(plan));
    const duration = !trace && !take && excerptSeconds && excerptSeconds > 0
      ? Math.min(full, excerptSeconds + .02) : full;
    if (duration > 600) throw Error('WAV export currently supports up to ten minutes of audio.');
    const rate = this.context.sampleRate;
    const frames = Math.round(duration * rate);
    const lead = Math.round(.09 * rate);
    const start = lead / rate;
    const context = new Context(2, frames + lead, rate);
    const limiter = outputLimiter(context);
    const renderer = new AudioEngine(context, limiter);
    const inspection=trace ? new RenderInspection() : undefined;
    this.recording = true;
    const players: VoicePlayer[] = [];
    const cancel = new AbortController();
    const abort = () => cancel.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    this.recordingError = error => cancel.abort(error);
    const stop = cancel.signal;
    try {
      this.stopPreview();
      renderer.guard=new AudioGuard(context,(_event,reason)=>cancel.abort(Error(reason)));
      await audioDeadline(this.offlineModule(context,Context!==OfflineAudioContext),
        'Offline processor load',30000,stop);
      renderer.effects = new MasterEffects(context, limiter, 'master');
      const banks = new Set(plan.lanes.map(lane => this.bankFor(lane.track.instrument)));
      // A reference trial only needs the main mix and one instrument return.
      // Two outputs have special monitor semantics in createSynth.
      const outputs = excerptSeconds && new Set(plan.lanes.map(l=>l.sourceTrackId ?? l.track.id)).size===1
        ? 3 : INSTRUMENT_OUTPUTS;
      for (const bank of banks) {
        stop.throwIfAborted();
        await abortable(renderer.loadBank(bank.id, bank.name, bank.data, undefined, outputs), stop);
      }
      const channels = await acquireBankChannels(plan.lanes.map(lane => renderer.bankFor(lane.track.instrument)),
        () => context.currentTime, () => stop.aborted, stop);
      if (!channels) throw new DOMException('WAV export cancelled.', 'AbortError');
      renderer.setMaster(project.masterVolume);
      renderer.setEffects(project.mixEffects);
      renderer.effects.start(start, project.seed, project.masterVolume);
      const room=usesSpace(project.space)?renderer.openRoom(project,project.space):undefined;
      renderer.startBackground(project,project.space,start,seek,plan.end-seek);
      // The planner groups only sections with identical sound/automation.
      plan.lanes.forEach((lane, i) => {
        const { bank, channel } = channels[i];
        const id=lane.sourceTrackId ?? lane.track.id;
        bank.routes?.assign(channel,id,lane.track.mixEffects,room?.input(id));
        renderer.configure(bank, channel, lane.track, lane.voice,false,room?.directGain(id));
      });
      const region = { start: seek, loop: false, loopStart: 0, end: plan.end };
      let collect:((result:AudioBuffer)=>Promise<void>)|undefined;
      if(inspection && trace){
        const routes=channels[0]?.bank.routes;
        if(!routes || banks.size!==1 || project.tracks.length!==1 || take || audio.length)
          throw Error('Inspect one instrument from a single SoundFont at a time.');
        collect=inspection.attach(context,lead,trace,project,plan,routes,renderer.effects);
      }
      const input = renderer.effects.input;
      if (take?.enabled) players.push(new VoicePlayer(context, room?.input('voice-take') ?? input, take, project, region, start));
      for (const lane of audio) {
        const media = lane[MEDIA];
        if (!media) throw Error(`Missing audio for ${lane.name}. Open the saved .schreger file.`);
        players.push(new VoicePlayer(context, room?.input(lane.id) ?? input, { buffer: media.buffer, volume: lane.volume,
          offsetMs: 0, tick: 0, enabled: true }, project, region, start, lane.clips));
      }
      for (const player of players) player.pump(0, start);
      let cursor = 0;
      let done: Promise<AudioBuffer> | undefined;
      // Firefox can render offline without implementing scheduled suspensions.
      // Queue the identical performance once on those hosts, with no DSP change.
      const batch = typeof context.suspend==='function' && typeof context.resume==='function'
        ? Math.ceil(rate / 256) * 128 : context.length;
      for (let frame = 0; frame < context.length; frame += batch) {
        stop.throwIfAborted();
        const until = frame + batch;
        // Queue one extra quantum for matched renders. An event precisely
        // on a suspension edge uses a slightly interior timestamp and could
        // otherwise be consumed as a late message between process() calls.
        const queueUntil = (until + (clock==='matched' ? 128 : 0)) / rate;
        while (cursor < plan.events.length && plan.events[cursor].time + start < queueUntil) {
          const event = plan.events[cursor++];
          const { bank, channel } = channels[event.lane];
          if (clock==='matched') renderer.sendMatchedEvent(bank, channel, event, lead, rate);
          else renderer.sendEvent(bank, channel, event, start + event.time);
        }
        // Wait until each port has consumed its batch before running ahead.
        await abortable(Promise.all([
          ...[...renderer.banks.values()].map(bank => bank.routes?.flush(frame===0)),
          frame===0 ? renderer.effects.flush() : undefined
        ]), stop);
        const pause = until < context.length ? context.suspend((until + .5) / rate) : undefined;
        if (!done) done = context.startRendering();
        else await audioDeadline(context.resume(),'Offline processor resume',30000,stop);
        if (pause) {
          await abortable(Promise.race([pause, done]), stop);
          progress(until / context.length);
        }
      }
      const result = await abortable(done!, stop);
      stop.throwIfAborted();
      if(collect){
        const timeout=window.setTimeout(()=>cancel.abort(Error('The inspection taps did not respond.')),10000);
        try { await abortable(collect(result),stop); } finally { clearTimeout(timeout); }
      }
      const blob = stereoWav(result, lead);
      progress(1);
      return blob;
    } finally {
      signal.removeEventListener('abort', abort);
      this.recordingError = undefined;
      this.recording = false;
      for (const player of players) player.stop();
      inspection?.close();
      renderer.dispose();
    }
  }


  // Capture the actual mixed PCM output, not a second approximate MIDI performance.
  // Export runs in real time, includes a release tail, and excludes the metronome.
  async recordWav(project: Project, signal: AbortSignal, onProgress: (progress: number) => void, voiceTake?: VoiceTake): Promise<Blob> {
    if (this.closed || this.preparing || this.session || this.importing || this.recording)
      throw Error('Stop playback before exporting audio.');

    signal.throwIfAborted();
    const plan = buildPlan(project,false,this.bundledDigest,undefined,this.voiceContext.sampleRate);
    const tailSeconds = Math.max(2,spaceTail(project.space)+expressionTail(plan));
    const duration = plan.end + tailSeconds;

    if (!plan.events.length && !audibleAudio(project).length && !(voiceTake?.enabled && voiceTake.volume &&
      voiceSlice(voiceTime(project, voiceTake), voiceTake.buffer.duration, 0, plan.end)))
      throw Error('Add notes, an audible audio track or a voice take first.');

    if (duration > 600)
      throw Error('WAV export currently supports up to ten minutes of audio.');

    // Monitoring choices must never enter a real-time bounce.
    this.compare(undefined, false);
    for (const track of project.tracks) this.compare(track.id, false);
    this.recording = true;
    this.stopPreview();

    let recorder: AudioWorkletNode | undefined;
    let progressTimer: number | undefined;
    let timeout: number | undefined;
    let abort: (() => void) | undefined;
    let rejectCapture: ((error: Error) => void) | undefined;

    try {
      await abortable(this.activate(), signal);
      signal.throwIfAborted();

      if (!this.recorderLoaded) {
        const base = import.meta.env.BASE_URL;

        // A cancelled caller must not register the same worklet twice if
        // the first module load is still finishing in the audio context.
        this.recorderLoading ??= audioDeadline(this.context.audioWorklet.addModule(audioAssetUrl(base,'audio/pcm-recorder.js')), 'Recording processor load',30000,this.guard?.signal)
          .then(() => { this.recorderLoaded = true; })
          .finally(() => { this.recorderLoading = undefined; });
        await abortable(this.recorderLoading, signal);
      }

      signal.throwIfAborted();

      recorder = new AudioWorkletNode(this.context, 'studio-pcm-recorder', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 2,
        channelCountMode: 'explicit'
      });

      const chunks: ArrayBuffer[] = [];
      const sampleRate = this.context.sampleRate;
      watchProcessor(recorder,'WAV recording processor');
      const activeRecorder = recorder;
      let startedAt = 0;
      let expectedFrames = 0;

      this.limiter.connect(activeRecorder);
      activeRecorder.connect(this.context.destination);

      const captured = new Promise<Blob>((resolve, reject) => {
        rejectCapture = reject;
        this.recordingError = reject;
        abort = () => {
          this.stop();
          reject(new DOMException('Audio export cancelled.', 'AbortError'));
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();

        activeRecorder.onprocessorerror = () => reject(Error('PCM recorder stopped unexpectedly.'));

        activeRecorder.port.onmessage = event => {
          const data = event.data as { chunk?: ArrayBuffer; done?: boolean };

          if (data.chunk)
            chunks.push(data.chunk);

          if (data.done) {
            try {
              resolve(pcmWav(chunks, sampleRate, expectedFrames));
            } catch (error) {
              reject(error);
            }
          }
        };
      });

      // Attach the rejection handler before awaiting channel allocation.
      void captured.catch(() => {});

      const started = await this.play(project, () => {}, {
        loop: false,
        metronome: false,
        voiceTake,
        tailSeconds: tailSeconds + .25,
        signal
      }, (start, length) => {
        startedAt = start;

        const firstFrame = Math.round(start * sampleRate);
        expectedFrames = Math.round((length + tailSeconds) * sampleRate);

        activeRecorder.port.postMessage({ firstFrame, frames: expectedFrames });
      });

      signal.throwIfAborted();

      if (!started)
        throw Error('Could not start audio export.');

      progressTimer = window.setInterval(() => {
        onProgress(clamp((this.context.currentTime - startedAt) / duration, 0, 1));
      }, 100);

      // Protect against suspended contexts or a tab being put to sleep.
      timeout = window.setTimeout(() => rejectCapture?.(Error('Audio capture timed out. Keep the tab active and try again.')), (duration + 60) * 1000);

      const wav = await captured;
      signal.throwIfAborted();

      onProgress(1);

      return wav;
    } finally {
      if (abort)
        signal.removeEventListener('abort', abort);

      clearInterval(progressTimer);
      clearTimeout(timeout);
      this.stop();

      if (recorder) {
        retireProcessor(recorder);
        recorder.onprocessorerror = null;
        recorder.port.onmessage = null;
        if(!this.closed)this.limiter.disconnect(recorder);
        recorder.disconnect();
        recorder.port.close();
      }

      this.recordingError = undefined;
      this.recording = false;
    }
  }

  stop(keepPerformance = false) {
    this.closeRoom();
    this.effects?.stage.relaxReporting(false);
    this.effects?.stop();
    this.generation++;
    this.stopPreview(keepPerformance);
    this.updateMonitor(target => { void target.player?.follow(undefined); });

    for (const oscillator of this.clickOscillators) {
      oscillator.stop();
    }

    this.clickOscillators.clear();

    const session = this.session;

    this.session = undefined;
    if (session?.normal) this.effects?.set(this.requestedEffects);

    if (!session)
      return;

    for (const player of session.audio) player.stop();
    clearInterval(session.timer);
    clearTimeout(session.soundTimer);

    const now = this.context.currentTime;
    // Already-posted future notes cannot be recalled using this API. Silence the
    // lease, then kill any late arrivals after its final scheduled message.
    const fence = Math.max(now, session.lastSent) + .025;

    for (const { bank, channel } of session.channels) {
      this.silenceChannel(bank, channel, fence);
      bank.routes?.release(channel);
    }

    releaseBankChannels(session.channels, fence + .025);
  }

  // Emergency silence, including channels not currently owned by a lease.
  // stop() fences queued messages and preserves normal channel reuse rules.
  panic() {
    if (this.closed)
      return;

    this.recordingError?.(new DOMException('Audio export interrupted.', 'AbortError'));
    this.stop();

    for (const bank of this.banks.values()) {
      for (let channel = 0; channel < bank.synth.midiChannels.length; channel++)
        bank.synth.controllerChange(channel, 120, 0);
    }
  }

  dispose() {
    if (this.closed)
      return;

    this.guard?.close();
    try {
      this.recordingError?.(new DOMException('Audio engine closed.', 'AbortError'));
      this.stop();
      this.monitorTarget?.close();
      for (const bank of this.banks.values()) {
        bank.routes?.close();
        bank.synth.destroy();
      }
      this.effects?.close();
    } catch(error) {
      console.warn('Audio device cleanup',error);
    } finally {
      this.closed=true;
      this.banks.clear();
      if (!('startRendering' in this.context)) {
        this.limiter.disconnect();
        this.releaseDevice?.();
        void this.context.close().catch(()=>{});
      }
    }
  }
}
