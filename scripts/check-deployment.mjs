// node scripts/check-deployment.mjs https://YOUR-HOST/studio/ [dist]
// Compare one explicitly supplied deployment against a matching local build.
// Same-origin files only, no cookies, no redirects and no report upload.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { serveFile, testPolicy } from './serve-local.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');

export async function checkDeployment(base, directory) {
  const root = new URL(base);
  if (!root.pathname.endsWith('/') || root.username || root.password || root.search || root.hash ||
      !(root.protocol === 'https:' || (root.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(root.hostname))))
    throw Error('Use an HTTPS application base URL ending in / or a local test server.');
  const html = await readFile(join(directory, 'index.html'), 'utf8');
  const build = html.match(/name="schreger-build" content="([a-f0-9]{20})"/)?.[1];
  if (!build) throw Error('Run npm run build first.');
  const worker = await readFile(join(directory,'sw.js'),'utf8');
  const modules = JSON.parse(html.match(/name="schreger-audio" content='([^']+)'/)[1]).modules;
  const assets = JSON.parse(worker.match(/const ASSETS = (\[[\s\S]*?\]);/)[1]);
  const files = ['sw.js', ...assets.map(path => decodeURIComponent(path.slice(2))), ...Object.values(modules)];
  for (const required of ['apple-audio-check.html','apple-audio-check.js','apple-probe-processor.js'])
    if (!files.includes(required)) throw Error('Missing ' + required + ' in the offline installation.');
  const results = [];
  for (const path of files) {
    if (path.split('/').some(part => !part || part === '..' || part === '.') || path.includes('\\'))
      throw Error('Unsafe deployment path');
    const url = new URL('./' + path.split('/').map(encodeURIComponent).join('/'), root);
    const response = await fetch(url, {redirect:'error', credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(60000)});
    if (response.status !== 200) throw Error(path + ' returned HTTP ' + response.status);
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if ((/\.m?js$/.test(path) && !/^(?:text|application)\/(?:java|ecma)script$/.test(mime)) ||
        (path.endsWith('.html') && mime !== 'text/html') ||
        (path.endsWith('.css') && mime !== 'text/css') ||
        (path.endsWith('.wasm') && mime !== 'application/wasm') ||
        (path.endsWith('.sf2') && mime === 'text/html'))
      throw Error(path + ' has incorrect MIME type ' + mime);
    const bytes = await response.arrayBuffer();
    const digest = hash(Buffer.from(bytes));
    if (digest !== hash(await readFile(join(directory, path)))) throw Error('Deployed bytes differ from local build for ' + path);
    const cacheControl = response.headers.get('cache-control');
    const warn = /^(?:sw\.js|.*\.html)$/.test(path) && !/\b(?:no-cache|no-store|max-age=0)\b/i.test(cacheControl || '');
    results.push({path, bytes:bytes.byteLength, mime, sha256:digest, cacheControl,
      csp:path.endsWith('.html') ? response.headers.get('content-security-policy') : undefined,
      warning:warn ? 'Check browser and CDN revalidation for this entry point.' : undefined});
  }
  return {build, checked:results.length, warningCount:results.filter(r => r.warning).length, results};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = resolve(process.argv[3] || 'dist');
  let base = process.argv[2], server;
  try {
    if (!base || base === '--local') {
      server = createServer((req, res) => serveFile(req, res, directory, testPolicy));
      await new Promise((ok, fail) => server.on('error', fail).listen(0, '127.0.0.1', ok));
      base = 'http://127.0.0.1:' + server.address().port + '/';
    }
    console.log(JSON.stringify(await checkDeployment(base, directory), null, 2));
  } finally { server?.close(); }
}
