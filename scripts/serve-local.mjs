import http from 'node:http';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const types = {
  '.html':'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript', '.mjs':'text/javascript',
  '.json':'application/json', '.webmanifest':'application/manifest+json', '.png':'image/png', '.ico':'image/x-icon',
  '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf', '.svg':'image/svg+xml', '.webp':'image/webp',
  '.txt':'text/plain; charset=utf-8', '.wasm':'application/wasm', '.sf2':'application/octet-stream',
  '.sf3':'application/octet-stream'
};

// Opt-in local policy for testing a restrictive deployment. No inline scripts
// or JS eval. The SoundFont decoder may compile WebAssembly.
export const testPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'self'";

export async function serveFile(req, res, directory, policy) {
  try {
    if (!['GET','HEAD'].includes(req.method)) throw Error();
    const root = await fs.realpath(directory);
    const url = new URL(req.url,'http://127.0.0.1/');
    const file = await fs.realpath(path.join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + path.sep)) throw Error();
    const info = await fs.stat(file);
    if (!info.isFile()) throw Error();
    if (policy) res.setHeader('Content-Security-Policy', policy);
    res.writeHead(200, {
      'Content-Type': types[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = await fs.realpath(fileURLToPath(new URL('../dist', import.meta.url)));
  const port = Number(process.env.PORT ?? 4173);
  const csp = process.env.SCHREGER_TEST_CSP === '1' ? testPolicy : undefined;
  const server = http.createServer((req, res) => serveFile(req, res, root, csp));
  server.listen(port, '127.0.0.1', () =>
    console.log('Open http://127.0.0.1:' + server.address().port + '/ in your browser. Press Ctrl+C to stop.'));
}
