// CHROMIUM_PATH=/path/to/chromium node tests/transport-end-browser.cjs [Vite URL]
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    const song = await page.evaluate(async () => {
      const { createProject, makeNote, PPQ } = await import('/src/core/project.ts');
      const project = createProject();
      // This duration does not round-trip to the last tick at 135 BPM.
      project.bars = 1;
      project.bpm = 135;
      project.tracks[0].notes = [makeNote(60, 0, PPQ * 4, 80)];
      project.name = 'End of song';
      return project;
    });
    await page.locator('input[accept*=".schreger"]').setInputFiles({
      name: 'end.music.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(song))
    });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('music-studio-v1-project'))?.name === 'End of song');
    await page.getByRole('button', { name: 'Enable audio', exact: true }).click();
    const play = page.locator('.transport-play');
    await play.waitFor();
    const space = () => page.keyboard.press('Space');
    const running = page.locator('.transport-play.transport-running[aria-label="Pause"]');
    const stopped = page.locator('.transport-play:not(.transport-running)[aria-label="Play"]');
    const releasing = page.locator('.transport-play.transport-running[aria-label="Play"]');
    const clock = () => page.locator('.clock').first().innerText();
    const restart = async () => {
      await space();
      await running.waitFor({ timeout: 5000 });
      assert.match(await clock(), /^00:00\./);
    };

    const follow = page.locator('[title="Follow playback marker"]:visible').first();
    await follow.click();
    assert.equal(await follow.getAttribute('aria-pressed'), 'false');
    await play.click();
    await running.waitFor();
    await page.waitForFunction(() => document.querySelector('.clock').textContent.trim() >= '00:00.2');
    await space();
    await stopped.waitFor();
    const pausedAt = await clock();
    assert.ok(pausedAt >= '00:00.2' && pausedAt < '00:01.7');
    await space();
    await running.waitFor();
    assert.ok((await clock()) >= pausedAt);
    assert.equal(await follow.getAttribute('aria-pressed'), 'false');

    await releasing.waitFor();
    assert.equal(await clock(), '00:01.7');
    await restart();
    assert.equal(await follow.getAttribute('aria-pressed'), 'true');
    console.log('Space resumes a pause and restarts at the endpoint during release');

    await follow.click();
    await stopped.waitFor();
    assert.equal(await clock(), '00:01.7');
    await restart();
    assert.equal(await follow.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Control+Space');
    await stopped.waitFor();
    assert.equal(await clock(), '00:00.0');
    console.log('One Space after natural completion rewinds the arrangement and resumes Follow');

    await page.getByRole('button', { name: 'Loop playback', exact: true }).click();
    await space();
    await running.waitFor();
    await page.waitForFunction(() => document.querySelector('.clock').textContent.trim() >= '00:01.4');
    await page.waitForFunction(() => document.querySelector('.clock').textContent.trim() < '00:01.0');
    await space();
    await stopped.waitFor();
    await page.keyboard.press('Control+Space');
    await page.getByRole('button', { name: 'Loop playback', exact: true }).click();
    console.log('Space still pauses normally after a loop wraps');

    await page.keyboard.press('Control+ArrowRight');
    await page.locator('[title="Only the selected instrument"]:visible').first().click();
    await space();
    await running.waitFor();
    await stopped.waitFor();
    assert.equal(await clock(), '00:01.7');
    await restart();
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const boardPlay = page.locator('dialog.soundboard .board-play');
    await releasing.waitFor();
    assert.match(await boardPlay.innerText(), /Play song/i);
    await restart();
    assert.match(await boardPlay.innerText(), /Pause song/i);
    await page.keyboard.press('Control+Space');
    await stopped.waitFor();
    assert.equal(await clock(), '00:00.0');
    console.log('Track and Soundboard Space both restart from the beginning');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
