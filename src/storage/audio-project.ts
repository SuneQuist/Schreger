import { MAX_AUDIO_SECONDS, MAX_AUDIO_TRACKS, MEDIA, parseProject, uid, type AudioMedia, type AudioTrack, type Project } from '../core/project';
import { makeAudioTrack } from '../core/audio-clips';

const MB = 1024 * 1024;
const MAX_MANIFEST = 20_000_000;
const MAX_FILE = 128 * MB;
const MAX_TOTAL = 384 * MB;
const MAX_DECODED = 512 * MB;
const signature = 'SchregerAudio/1\n';
const utf8 = new TextEncoder();
const storeName = 'sources';

export function checkMedia(tracks: AudioTrack[]) {
  if (tracks.length > MAX_AUDIO_TRACKS) throw Error('This project can hold 32 audio tracks.');
  let bytes = 0, decoded = 0;
  for (const t of tracks) {
    const media = t[MEDIA];
    if (!media) throw Error('Missing audio for ' + t.name + '. Open the original project file.');
    bytes += media.blob.size;
    decoded += media.buffer.length * media.buffer.numberOfChannels * 4;
    if (media.blob.size > MAX_FILE || bytes > MAX_TOTAL || decoded > MAX_DECODED)
      throw Error('Audio exceeds the project memory limit. Use a shorter source.');
  }
}

// A fixed prefix, little-endian manifest length, UTF-8 project and size table,
// then one unmodified source blob per lane. No base64 or decoded PCM in JSON.
export function audioProjectBlob(project: Project): Blob {
  const tracks = project.audioTracks ?? [];
  checkMedia(tracks);
  const files = tracks.map(t => t[MEDIA]!.blob);
  const manifest = utf8.encode(JSON.stringify({ project, sizes: files.map(f => f.size) }));
  if (manifest.length > MAX_MANIFEST) throw Error('Project metadata exceeds 20 MB.');
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, manifest.length, true);
  return new Blob([signature, size, manifest, ...files], { type:'application/octet-stream' });
}

export async function unpackAudio(file: Blob) {
  const header = signature.length + 4;
  if (file.size < header || file.size > MAX_TOTAL + MAX_MANIFEST + header) throw Error('Invalid project size.');
  const prefix = await file.slice(0, header).arrayBuffer();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  if (decoder.decode(prefix.slice(0, signature.length)) !== signature) throw Error('Unknown audio project format.');
  const length = new DataView(prefix).getUint32(signature.length, true);
  if (length > MAX_MANIFEST || header + length > file.size) throw Error('Invalid project header.');
  const manifest = JSON.parse(decoder.decode(await file.slice(header, header + length).arrayBuffer()));
  const project = parseProject(JSON.stringify(manifest.project));
  const sizes: unknown = manifest.sizes;
  if (!Array.isArray(sizes) || sizes.length !== project.audioTracks?.length || !sizes.length)
    throw Error('Audio track list is incomplete.');
  let pos = header + length;
  const blobs = sizes.map(n => {
    if (!Number.isInteger(n) || n < 1 || n > MAX_FILE || pos + n > file.size)
      throw Error('Invalid or truncated recording.');
    const blob = file.slice(pos, pos + n);
    pos += n;
    return blob;
  });
  if (pos !== file.size || pos - header - length > MAX_TOTAL) throw Error('Unexpected audio data.');
  return { project, blobs };
}

// Content keys keep repeated imports and re-opened projects from filling
// the browser cache with copies of the same original file.
async function sourceKey(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
}

// WAV and MP3 references are transient, unlike archived project lanes.
// Decode at the native clock whenever the header identifies it, so Play A
// keeps the original and a trim incurs at most one analysis conversion.
function recordingRate(bytes:ArrayBuffer):number|undefined {
  const view=new DataView(bytes),n=bytes.byteLength;
  if(n>=12 && view.getUint32(0)===0x52494646 && view.getUint32(8)===0x57415645){
    for(let i=12;i+8<=n;){
      const size=view.getUint32(i+4,true);
      if(i+8+size>n)break;
      if(view.getUint32(i)===0x666d7420 && size>=16)return view.getUint32(i+12,true);
      i+=8+size+(size&1);
    }
    return;
  }
  // Skip ID3v2 (synchsafe size), then read a Layer III frame header.
  let start=0;
  if(n>=10 && view.getUint32(0)>>>8===0x494433){
    for(let i=6;i<10;i++)start=start*128+(view.getUint8(i)&127);
    start+=10;
  }
  for(let i=start;i+4<=Math.min(n,start+4096);i++){
    const header=view.getUint32(i);
    if(header>>>21!==0x7ff || ((header>>>17)&3)!==1 || ((header>>>12)&15)===15)continue;
    const version=(header>>>19)&3,index=(header>>>10)&3;
    if(version!==1 && index<3)return [44100,48000,32000][index]/(version===3?1:version===2?2:4);
  }
}

let referenceDecoder: OfflineAudioContext | undefined;
export async function importReferenceFile(file:File,analysisRate:number):Promise<AudioBuffer> {
  if(!/\.(wav|mp3)$/i.test(file.name))throw Error('Choose WAV or MP3 files.');
  if(!file.size || file.size>MAX_FILE)throw Error('Choose a WAV or MP3 up to 128 MiB.');
  try {
    const bytes=await file.arrayBuffer();
    const native=recordingRate(bytes);
    const rate=native && native>=8000 && native<=192000 ? native : analysisRate;
    if(referenceDecoder?.sampleRate!==rate){
      try { referenceDecoder=new OfflineAudioContext(2,1,rate); }
      catch { referenceDecoder=new OfflineAudioContext(2,1,analysisRate); }
    }
    const buffer=await referenceDecoder.decodeAudioData(bytes);
    if(buffer.duration<.01 || buffer.duration>MAX_AUDIO_SECONDS || buffer.numberOfChannels>2)
      throw Error('Use mono or stereo audio from 10 milliseconds to 30 minutes.');
    if(buffer.length*buffer.numberOfChannels*4>MAX_DECODED)throw Error('Choose a shorter recording.');
    return buffer;
  } catch(cause) {
    throw Error(file.name+' · '+(cause instanceof Error?cause.message:'Cannot decode audio.'));
  }
}

let decoder: OfflineAudioContext | undefined;
async function decode(blob: Blob): Promise<AudioMedia & { id:string }> {
  if (!blob.size || blob.size > MAX_FILE) throw Error('Choose a WAV or MP3 up to 128 MiB.');
  decoder ??= new OfflineAudioContext(2, 1, 44100);
  const bytes = await blob.arrayBuffer();
  const id = await sourceKey(bytes);
  const buffer = await decoder.decodeAudioData(bytes);
  if (buffer.duration < .01 || buffer.duration > MAX_AUDIO_SECONDS || buffer.numberOfChannels > 2)
    throw Error('Use mono or stereo audio from 10 milliseconds to 30 minutes.');
  return { blob, buffer, id };
}

// Only commits introduce new cache keys. Undo, trims and autosave never
// rewrite the source or copy a large recording into every history entry.
function audioDB() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('schreger-audio', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export async function storeAudio(tracks: AudioTrack[]) {
  if (!tracks.length) return;
  for (const track of tracks)
    track.sourceId ??= await sourceKey(await track[MEDIA]!.blob.arrayBuffer());
  const db = await audioDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error('Audio storage failed.'));
      for (const track of tracks) tx.objectStore(storeName).put(track[MEDIA]!.blob, track.sourceId!);
    });
  } finally { db.close(); }
}

async function attach(project: Project, blobs: Blob[], external: boolean) {
  const loaded: AudioTrack[] = [];
  for (const [i, track] of (project.audioTracks ?? []).entries()) {
    if (!(blobs[i] instanceof Blob)) throw Error('Missing cached recording for ' + track.name);
    const media = await decode(blobs[i]);
    if (track.sourceId && track.sourceId !== media.id) throw Error('Recording data changed for ' + track.name);
    if (Math.abs(media.buffer.duration - track.sourceSeconds) > .1)
      throw Error('Audio duration does not match ' + track.name);
    // Never resolve an imported file's ID against private browser storage.
    loaded.push({ ...track, id: external ? uid() : track.id, sourceId:media.id, [MEDIA]: media });
    checkMedia(loaded);
  }
  return { ...project, audioTracks: loaded };
}

export async function restoreAudio(project: Project) {
  const tracks = project.audioTracks ?? [];
  if (!tracks.length) return project;
  const db = await audioDB();
  try {
    const store = db.transaction(storeName, 'readonly').objectStore(storeName);
    const blobs = await Promise.all(tracks.map(track => new Promise<Blob>((resolve,reject) => {
      const request = store.get(track.sourceId ?? track.id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    })));
    return await attach(project, blobs, false);
  } finally { db.close(); }
}

export async function openProjectFile(file: File) {
  if (!/\.schreger$/i.test(file.name)) {
    if (file.size > MAX_MANIFEST) throw Error('Project file is too large.');
    const project = parseProject(await file.text());
    if (project.audioTracks?.length) throw Error('Open the .schreger file containing the recordings.');
    return project;
  }
  const { project, blobs } = await unpackAudio(file);
  return attach(project, blobs, true);
}

export async function importAudioFiles(project: Project, files: File[], tick: number) {
  const existing = project.audioTracks ?? [];
  const tracks: AudioTrack[] = [];
  if (existing.length + files.length > MAX_AUDIO_TRACKS) throw Error('This project can hold 32 audio tracks.');
  for (const file of files) {
    if (!/\.(wav|mp3)$/i.test(file.name)) throw Error('Choose WAV or MP3 files.');
    try {
      const media = await decode(file);
      tracks.push({ ...makeAudioTrack(media, file.name.replace(/\.[^.]+$/, ''), tick), sourceId:media.id });
      checkMedia([...existing,...tracks]);
    } catch (cause) {
      throw Error(file.name + ' · ' + (cause instanceof Error ? cause.message : 'Cannot decode audio.'));
    }
  }
  return tracks;
}
