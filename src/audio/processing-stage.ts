import { watchProcessor, retireProcessor } from './audio-readiness';
import type { MeterReading, ProcessingSettings } from '../core/processing';

export type FlushRequest = { type:'flush'; port:MessagePort };

// Offline rendering can consume a whole short excerpt in one batch.
// Each processor has its own queue, so wait on every active port.
export function flushWorklet(node:AudioWorkletNode) {
  return new Promise<void>((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(() => {
      port1.close();
      reject(Error('Offline audio processor did not respond. Try real-time WAV export.'));
    }, 10000);
    port1.onmessage = () => { clearTimeout(timeout); port1.close(); resolve(); };
    node.port.postMessage({ type: 'flush', port: port2 }, [port2]);
  });
}

export type ProcessingMessage =
  | { type: 'settings'; value?: ProcessingSettings }
  | { type: 'relaxed'; value:boolean }
  | { type: 'truePeakDisplay'; value:boolean }
  | { type: 'monitor'; value: boolean }
  | { type: 'compare'; value: boolean }
  | { type: 'start'; frame: number }
  | { type: 'close' };

// Always read the processed signal at the final tap, including when a meter
// or a temporary loudness-matched dry reference is being auditioned.
export class ProcessingStage {
  private node?: AudioWorkletNode;
  private dryDelay?: DelayNode;
  private safety?: DynamicsCompressorNode;
  private from: AudioNode;
  private ctx: BaseAudioContext;
  private monitor: boolean;
  reading?: MeterReading;

  constructor(wet: AudioNode, private raw: AudioNode, private destination: AudioNode,
    mode: 'master' | 'monitor' | 'insert') {
    this.ctx = wet.context;
    this.monitor = mode !== 'insert' && !('startRendering' in this.ctx);
    this.from = wet;
    if (mode === 'master') {
      // Retain the RC22 safety curve on older mixes. With user dynamics,
      // make the legacy compressor unity so compression is never doubled.
      const safety = this.ctx.createDynamicsCompressor();
      safety.threshold.value = -6;
      safety.knee.value = 6;
      safety.ratio.value = 12;
      safety.attack.value = .003;
      safety.release.value = .15;
      wet.connect(safety);
      this.from = this.safety = safety;
    }
    this.from.connect(destination);
    if (this.monitor) this.attach();
  }

  get inspectionNode() { return this.node; }

  private send(m: ProcessingMessage) { this.node?.port.postMessage(m); }

  private attach() {
    if (this.node) return;
    const node = new AudioWorkletNode(this.ctx, 'schreger-processing', {
      numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2],
      channelCountMode: 'explicit', channelCount: 2
    });
    watchProcessor(node,this.safety?'Master processing':this.monitor?'Monitor processing':'Instrument processing');
    this.node = node;
    node.port.onmessage = ({ data }: MessageEvent<MeterReading>) => { this.reading = data; };
    this.send({ type: 'monitor', value:this.monitor });
    if (this.safety && this.monitor) this.send({ type: 'truePeakDisplay', value: false });
    this.from.disconnect(this.destination);
    this.from.connect(node, 0, 0);
    if (this.safety) {
      // Web Audio's compressor has a 6 ms pre-delay, including at ratio one.
      this.dryDelay = this.ctx.createDelay(.02);
      this.dryDelay.delayTime.value = .006;
      this.raw.connect(this.dryDelay).connect(node, 0, 1);
    } else this.raw.connect(node, 0, 1);
    node.connect(this.destination);
  }

  // Only the master is permanently connected. Keep its Health meters and
  // integrated loudness running, and pay for 4× peak interpolation only
  // while a live analyser is attached. Overlapping taps can close in any order.
  private displays=0;
  showTruePeak() {
    if (++this.displays===1) this.send({ type:'truePeakDisplay', value:true });
    let closed=false;
    return () => {
      if(closed)return;
      closed=true;
      if(--this.displays===0) this.send({ type:'truePeakDisplay', value:false });
    };
  }

  private relaxed=false;
  relaxReporting(value:boolean) {
    if(this.relaxed===value || !this.monitor)return;
    this.relaxed=value;
    this.send({type:'relaxed',value});
  }

  set(settings?: ProcessingSettings) {
    if (settings) this.attach();
    if (this.safety) {
      const ratio = settings?.limiter?.enabled || settings?.compressor.enabled ? 1 : 12;
      this.safety.ratio.setTargetAtTime(ratio, this.ctx.currentTime, .005);
    }
    this.send({type:'settings', value:settings});
  }
  start(time: number) {
    this.send({type:'start', frame: Math.round(time * this.ctx.sampleRate)});
  }
  compare(dry: boolean) {
    if (dry) this.attach();
    this.send({ type:'compare', value:dry });
  }
  close() {
    this.send({type:'close'});
    if (this.node) {
      retireProcessor(this.node);
      this.node.port.onmessage = null;
      this.raw.disconnect(this.dryDelay ?? this.node);
      this.node.disconnect();
      this.node = undefined;
      this.dryDelay?.disconnect();
    }
    this.from.disconnect();
  }
}
