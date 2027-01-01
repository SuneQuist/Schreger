// The first page may be uncontrolled and addModule has no integrity option.
// Use a content-addressed URL for each worklet. A missing old version fails
// safely instead of loading the next release's module into a running engine.
type Worklet = 'audio/spessasynth_processor.min.js' | 'audio/pcm-recorder.js';
type Bank = 'soundfonts/generaluser.sf2';
interface AudioAssets {
  modules: Record<Worklet, string>;
  bank: string;
}

function assetManifest(): AudioAssets | undefined {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="schreger-audio"]');
  if (meta) return JSON.parse(meta.content) as AudioAssets;
  if (document.querySelector('meta[name="schreger-build"]'))
    throw Error('The audio manifest is missing. Save your work and reload Schreger.');
  // Development builds use Vite's normal URLs.
}

export function audioAssetUrl(base: string, path: Worklet): string {
  const assets = assetManifest();
  if (assets && !assets.modules[path]) throw Error('This build has no matching audio processor. Reload Schreger.');
  return base + (assets ? assets.modules[path] : path);
}

export function fetchAudioAsset(base: string, path: Bank, options: RequestInit = {}): Promise<Response> {
  const assets = assetManifest();
  if (assets && !assets.bank) throw Error('This build has no SoundFont checksum. Reload Schreger.');
  return fetch(base + path, { ...options, integrity: assets?.bank, redirect: 'error' });
}
