// Source overlays contain only scripts, src and tests. Leave custom local
// diagnostics in place and flag differences before the next deployment.
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';

export const diagnosticFiles = ['apple-audio-check.html', 'apple-audio-check.js', 'apple-probe-processor.js'];

export async function prepareDiagnostics(publicDir = new URL('../public/', import.meta.url)) {
  await mkdir(publicDir, { recursive: true });
  for (const file of diagnosticFiles) {
    const content = await readFile(new URL('./diagnostics/' + file, import.meta.url));
    const destination = new URL(file, publicDir);
    try {
      await writeFile(destination, content, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const previous = await readFile(destination);
      // Upgrade only the exact, unmodified two-file RC63.1 investigation kit.
      if (file === 'apple-audio-check.html' &&
          createHash('sha256').update(previous).digest('hex') === 'd953cb472f7aeb0a5f86d97a42fdfa0a6c63ec6c0123d2593973b3abeb1b8f56') {
        await writeFile(destination, content);
      } else if (!previous.equals(content))
        console.warn('Preserved custom public/' + file + '. Compare against scripts/diagnostics before deployment.');
    }
  }
}
