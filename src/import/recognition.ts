import { parseMusicXml } from '../core/import/musicxml';
import { combinePages } from '../core/import/placement';
import type { ImportedScore } from '../core/import/types';

interface ReaderManifest {
  worker: string;
  pdfModule: string;
  pdfWorker: string;
  revision: string;
}

interface ReaderMessage {
  type: string;
  id?: number;
  xml?: string;
  msg?: string;
  stage?: string;
  name?: string;
}

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvas: HTMLCanvasElement; viewport: { width: number; height: number }; background: string }): { promise: Promise<unknown>; cancel(): void };
  cleanup(): void;
}

interface PdfDocument {
  numPages: number;
  getPage(number: number): Promise<PdfPage>;
}

interface PdfModule {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: { data: Uint8Array }): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
}

function localAsset(base: URL, path: string): URL {
  const url = new URL(path, base);

  if (url.origin !== base.origin || !url.href.startsWith(base.href))
    throw Error('Recognition assets must be served from the local studio.');

  return url;
}

async function getManifest(base: URL, signal: AbortSignal): Promise<ReaderManifest> {
  const response = await fetch(new URL('reader.json', base), { signal });

  if (!response.ok)
    throw Error('Recognition module is not installed. See SCORE-IMPORT.md.');

  let manifest: ReaderManifest;

  try {
    manifest = await response.json() as ReaderManifest;
  } catch {
    throw Error('Recognition module is not installed. See SCORE-IMPORT.md.');
  }

  if (!manifest || typeof manifest.worker !== 'string' || typeof manifest.pdfModule !== 'string' || typeof manifest.pdfWorker !== 'string')
    throw Error('Invalid recognition module. Run the setup again.');

  return manifest;
}

export class ScoreReader {
  private sequence = 0;
  private pending = false;

  constructor(private readonly worker: Worker, private readonly signal: AbortSignal, private readonly progress: (text: string) => void) {}

  private request(message: Record<string, unknown>, expected: string): Promise<ReaderMessage> {
    this.signal.throwIfAborted();

    if (this.pending)
      throw Error('The score reader already has an active request.');

    this.pending = true;
    const id = ++this.sequence;

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.pending = false;
        clearTimeout(timeout);
        this.worker.removeEventListener('message', receive);
        this.worker.removeEventListener('error', fail);
        this.signal.removeEventListener('abort', abort);
      };

      const finish = (error?: Error, value?: ReaderMessage) => {
        cleanup();

        if (error)
          reject(error);
        else if (value)
          resolve(value);
      };

      const receive = (event: MessageEvent<ReaderMessage>) => {
        const data = event.data;

        if (data.type === 'progress') {
          this.progress(data.stage === 'download' ? `Preparing recognition model: ${data.name ?? ''}` : 'Preparing the music reader…');
          return;
        }

        if (data.type === 'error' && (data.id === undefined || data.id === id))
          finish(Error(data.msg || 'Recognition failed.'));
        else if (data.type === expected && (data.id === undefined || data.id === id))
          finish(undefined, data);
      };

      const fail = (event: ErrorEvent) => finish(Error(event.message || 'Music reader failed to start.'));
      const abort = () => finish(new DOMException('Import cancelled.', 'AbortError'));
      const timeout = setTimeout(() => finish(Error('Recognition request timed out. Try a smaller page.')), 15 * 60 * 1000);

      this.worker.addEventListener('message', receive);
      this.worker.addEventListener('error', fail);
      this.signal.addEventListener('abort', abort, { once: true });

      try {
        this.worker.postMessage({ ...message, id });
      } catch (error) {
        finish(error instanceof Error ? error : Error(String(error)));
      }
    });
  }

  async initialize() {
    // Use the ordinary single-threaded encoder. No cross-origin isolation
    // changes are required for our existing audio worklets or PWA.
    await this.request({ type: 'init', exact: false, noGpu: true, strictSimd: true }, 'ready');
  }

  async read(image: ArrayBuffer): Promise<ImportedScore> {
    const result = await this.request({ type: 'recognise', image }, 'result');

    if (typeof result.xml !== 'string')
      throw Error('Music reader returned no MusicXML.');

    return parseMusicXml(result.xml);
  }

  close() {
    this.worker.terminate();
  }
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('Could not render the score page.')), 'image/png');
  });
}

async function normalizeImage(file: File): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');

  try {
    const scale = Math.min(1, 4200 / Math.max(bitmap.width, bitmap.height));

    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));

    const context = canvas.getContext('2d');

    if (!context)
      throw Error('Image rendering is unavailable.');

    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    return (await canvasPng(canvas)).arrayBuffer();
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

async function readPdf(
  file: File,
  base: URL,
  manifest: ReaderManifest,
  reader: ScoreReader,
  signal: AbortSignal,
  progress: (text: string) => void
): Promise<ImportedScore> {
  signal.throwIfAborted();

  const moduleUrl = localAsset(base, manifest.pdfModule).href;
  const pdf = await import(/* @vite-ignore */ moduleUrl) as PdfModule;

  pdf.GlobalWorkerOptions.workerSrc = localAsset(base, manifest.pdfWorker).href;
  signal.throwIfAborted();

  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pages: ImportedScore[] = [];
  const cancel = () => { void task.destroy().catch(() => undefined); };

  signal.addEventListener('abort', cancel, { once: true });

  try {
    const pdfDocument = await task.promise;

    if (pdfDocument.numPages > 20)
      throw Error('Import at most 20 PDF pages at once.');

    for (let index = 1; index <= pdfDocument.numPages; index++) {
      signal.throwIfAborted();
      progress(`Rendering PDF page ${index} of ${pdfDocument.numPages}…`);

      const page = await pdfDocument.getPage(index);
      const initial = page.getViewport({ scale: 1 });
      const scale = Math.min(2480 / initial.width, 4200 / Math.max(initial.width, initial.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');

      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));

      try {
        const rendering = page.render({ canvas, viewport, background: '#ffffff' });
        const cancelRender = () => rendering.cancel();

        signal.addEventListener('abort', cancelRender, { once: true });

        try {
          await rendering.promise;
        } finally {
          signal.removeEventListener('abort', cancelRender);
        }

        signal.throwIfAborted();
        const image = await (await canvasPng(canvas)).arrayBuffer();

        progress(`Recognizing page ${index} of ${pdfDocument.numPages}…`);
        pages.push(await reader.read(image));
      } finally {
        page.cleanup();
        canvas.width = canvas.height = 0;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    await task.destroy().catch(() => undefined);
  }

  return combinePages(pages);
}

export async function recognizeScore(
  file: File,
  baseUrl: string,
  signal: AbortSignal,
  progress: (text: string) => void
): Promise<ImportedScore> {
  const base = new URL('recognition/', new URL(baseUrl, location.href));
  const manifest = await getManifest(base, signal);
  const worker = new Worker(localAsset(base, manifest.worker), { type: 'module' });
  const reader = new ScoreReader(worker, signal, progress);

  try {
    progress('Initializing the local recognition engine…');
    await reader.initialize();

    if (file.name.toLowerCase().endsWith('.pdf'))
      return await readPdf(file, base, manifest, reader, signal, progress);

    signal.throwIfAborted();
    const image = await normalizeImage(file);

    signal.throwIfAborted();
    progress('Recognizing the score image…');

    return combinePages([await reader.read(image)]);
  } finally {
    reader.close();
  }
}
