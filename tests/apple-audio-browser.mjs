// Run from the project root after npm run build.
// node tests/apple-audio-browser.mjs [dist] [chromium,webkit,firefox] [default,44100,48000,96000]
// Playwright browser binaries are required. CHROMIUM_PATH may name a local binary.
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium, webkit, firefox } from 'playwright-core';
import { serveFile, testPolicy } from '../scripts/serve-local.mjs';

const directory = resolve(process.argv[2] || 'dist');
const engines = (process.argv[3] || 'chromium,webkit,firefox').split(',');
const rates = (process.argv[4] || 'default').split(',');
const server = createServer((req, res) => serveFile(req, res, directory, testPolicy));
await new Promise((ok, fail) => server.on('error', fail).listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const kinds = ['native', 'worklet', 'synth2', 'synth67', 'natural', 'expressive', 'master'];
const log = record => console.log(JSON.stringify(record));
try {
  for (const engine of engines) {
    let browser;
    try {
      browser = await ({ chromium, webkit, firefox })[engine].launch({
        headless: true,
        ...(engine === 'chromium' ? { executablePath: process.env.CHROMIUM_PATH,
          args:['--autoplay-policy=user-gesture-required', '--disable-dev-shm-usage'] } : {})
      });
      const page = await browser.newPage({ viewport: { width:390, height:844 } });
      page.on('pageerror', error => log({ engine, pageError: error.message }));
      page.on('console', m => { if (m.type() === 'error') log({engine, browserError:m.text().slice(0,500)}); });
      page.on('requestfailed', req => log({engine, failed:req.url(), error:req.failure()}));
      await page.goto(origin + '/apple-audio-check.html');
      await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Ready'));
      log({ engine, version:browser.version(), platform:process.platform,
        report:JSON.parse((await page.locator('#report').textContent()).split('\n')[0]) });
      for (const rate of rates) {
        await page.locator('#rate').selectOption(rate === 'default' ? '' : rate);
        for (const test of kinds) {
          const button = page.locator(`[data-test="${test}"]`);
          const previous = await page.locator('#report').textContent();
          await button.click();
          await page.waitForFunction(() => !document.querySelector('[data-test]').disabled, null, {timeout:140000});
          const records = (await page.locator('#report').textContent()).slice(previous.length).trim().split('\n').map(JSON.parse);
          const result = records.find(r => r.step === 'result');
          const passed = !!result && !result.fault && result.peak > .00001 && result.rms > 0 &&
            result.clockSeconds > 0 && result.nonfinite === 0 && result.state === 'running';
          log({ engine, rate, test, passed, records });
          if (!passed) process.exitCode = 1;
        }
      }
    } catch (error) {
      log({engine, error:String(error)});
      process.exitCode = 1;
    } finally { await browser?.close(); }
  }
} finally { server.close(); }
