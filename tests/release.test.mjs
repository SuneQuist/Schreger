import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { releaseConfiguration, verifyLock, stagePublic, dependencyNotices } from '../scripts/build-release.mjs';
import { approveWoodTexture, WOOD_PATH, WOOD_SHA256 } from '../scripts/approve-wood-texture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');

async function temporary(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'schreger-release-test-'));
  try { await callback(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function put(directory, path, value) {
  const target = join(directory, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, value);
}

const approval = { SCHREGER_RELEASE_APPROVED: '1', VITE_SOURCE_URL: 'https://example.org/source/revision', SCHREGER_BASE_PATH: '/studio/' };

test('public builds require explicit approval and a safe HTTPS source and base URL', () => {
  assert.deepEqual(releaseConfiguration(approval), { source: approval.VITE_SOURCE_URL, base: '/studio/' });
  assert.throws(() => releaseConfiguration({ ...approval, SCHREGER_RELEASE_APPROVED: '' }), /APPROVED/);
  for (const source of ['http://example.org', 'javascript:alert(1)', 'https://user:password@example.org/', 'https://example.org/?token=x'])
    assert.throws(() => releaseConfiguration({ ...approval, VITE_SOURCE_URL: source }), /HTTPS|URL/);
  for (const base of ['//example.org/', '/a/../', '/a', 'https://example.org/'])
    assert.throws(() => releaseConfiguration({ ...approval, SCHREGER_BASE_PATH: base }), /BASE_PATH/);
});

test('release lockfile must match the root version, license and dependency declarations', () => {
  const packageJson = { name: 'music-studio', version: '1.0.0-rc.1', license: 'AGPL-3.0-only', dependencies: { example: '^1.0.0' } };
  const lock = { version: packageJson.version, packages: { '': { ...packageJson } } };
  assert.doesNotThrow(() => verifyLock(packageJson, lock));
  assert.throws(() => verifyLock(packageJson, { ...lock, version: '0.27.4' }), /sync/);
  assert.throws(() => verifyLock({ ...packageJson, dependencies: { example: '^2.0.0' } }, lock), /dependencies/);
  assert.throws(() => verifyLock({ ...packageJson, license: 'MIT' }, lock), /sync/);
});

async function fixture(directory) {
  const source = join(directory, 'project');
  const destination = join(directory, 'stage');
  await put(source, 'public/index.html', 'application');
  await put(source, 'public/audio/worklet.js', 'processor');
  await put(source, 'public/soundfonts/default.sf2', 'approved bank bytes');
  await put(source, 'examples/import-demo.musicxml', 'public demonstration');
  await put(source, 'public/private.music.json', 'private composition');
  await put(source, 'public/recognition/model.onnx', 'optional model');
  await put(source, 'public/textures/soundboard-wood.webp', 'unreviewed photograph');
  await put(source, 'public/soundfonts/unlisted.sf2', 'unreviewed bank');
  return { source, destination, manifest: {
    required: ['index.html'], generated: ['audio/worklet.js'],
    reviewedBinaries: [
      { path: 'soundfonts/default.sf2', required: true, sha256: hash('approved bank bytes') },
      { path: 'soundfonts/optional.sf3', required: false, sha256: hash('optional bank') }
    ],
    demo: { path: 'examples/import-demo.musicxml', sha256: hash('public demonstration') }
  } };
}

test('public staging copies only allowlisted assets and leaves local project assets untouched', async () => temporary(async directory => {
  const { source, destination, manifest } = await fixture(directory);
  const files = await stagePublic(source, destination, manifest);
  assert.deepEqual(files.map(file => file.path).sort(), ['audio/worklet.js', 'index.html', 'soundfonts/default.sf2']);
  assert.deepEqual((await readdir(destination)).sort(), ['audio', 'index.html', 'soundfonts']);
  assert.equal(await readFile(join(source, 'public/private.music.json'), 'utf8'), 'private composition');
  await put(source, 'public/soundfonts/optional.sf3', 'optional bank');
  const optional = await stagePublic(source, join(directory, 'with-optional'), manifest);
  assert.ok(optional.some(file => file.path.endsWith('optional.sf3')));
}));

test('staging rejects changed known banks and custom demo compositions', async () => temporary(async directory => {
  const { source, destination, manifest } = await fixture(directory);
  await put(source, 'public/soundfonts/default.sf2', 'unreviewed bank');
  await assert.rejects(() => stagePublic(source, destination, manifest), /checksum mismatch/);
  await put(source, 'public/soundfonts/default.sf2', 'approved bank bytes');
  await put(source, 'examples/import-demo.musicxml', 'private demo');
  await assert.rejects(() => stagePublic(source, destination, manifest), /release demo/);
}));

test('staging rejects path traversal and symbolic links in approved file locations', async t => temporary(async directory => {
  const { source, destination, manifest } = await fixture(directory);
  await assert.rejects(() => stagePublic(source, destination, { ...manifest, required: ['../examples/import-demo.musicxml'] }), /Unsafe release path/);
  await rm(join(source, 'public/index.html'));
  try { await symlink(join(source, 'public/private.music.json'), join(source, 'public/index.html'), 'file'); }
  catch (error) {
    if (['EPERM', 'ENOSYS', 'EACCES'].includes(error.code)) { t.diagnostic('Platform does not permit creating symlinks.'); return; }
    throw error;
  }
  await assert.rejects(() => stagePublic(source, destination, manifest), /non-symlinked/);
}));

test('release notices use installed production versions and omit development-only packages', async () => temporary(async directory => {
  const source = join(directory, 'project');
  const destination = join(directory, 'stage');
  const lock = { packages: {
    '': {}, 'node_modules/example': { version: '1.2.3' },
    'node_modules/example/node_modules/sub': { version: '2.0.0' },
    'node_modules/dev-only': { version: '1.0.0', dev: true },
    'node_modules/optional': { version: '1.0.0', optional: true }
  } };
  for (const [path, name, version] of [['node_modules/example', 'example', '1.2.3'], ['node_modules/example/node_modules/sub', 'sub', '2.0.0']]) {
    await put(source, `${path}/package.json`, JSON.stringify({ name, version, license: 'MIT' }));
    await put(source, `${path}/LICENSE`, `${name} license`);
    await put(source, `${path}/NOTICE`, `${name} notice`);
  }
  const inventory = await dependencyNotices(source, destination, lock);
  assert.deepEqual(inventory.map(item => `${item.name}@${item.version}`), ['example@1.2.3', 'sub@2.0.0']);
  assert.equal(await readFile(join(destination, inventory[1].notices[0]), 'utf8'), 'sub license');
  await rm(join(source, 'node_modules/example/LICENSE'));
  await assert.rejects(() => dependencyNotices(source, destination, lock), /No license/);
  await put(source, 'node_modules/example/LICENSE', 'example license');
  await put(source, 'node_modules/example/package.json', JSON.stringify({ name: 'example', version: '2.0.0', license: 'MIT' }));
  await assert.rejects(() => dependencyNotices(source, destination, lock), /does not match/);
}));

test('release version, About text and application license agree', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const about = await readFile(join(root, 'src/components/About.svelte'), 'utf8');
  const app = await readFile(join(root, 'src/App.svelte'), 'utf8');
  assert.equal(pkg.license, 'AGPL-3.0-only');
  assert.ok(about.includes(`Version ${pkg.version}`));
  assert.ok(app.includes(`Schreger · v${pkg.version}`));
  assert.equal(await readFile(join(root, 'LICENSE'), 'utf8'), await readFile(join(root, 'public/licenses/Schreger_AGPL-3.0.txt'), 'utf8'));
  const manifest = JSON.parse(await readFile(join(root, 'release-assets.json'), 'utf8'));
  assert.ok(!manifest.required.includes('textures/soundboard-wood.webp'));
  assert.ok(![...manifest.required, ...manifest.generated].some(path => path.startsWith('recognition/')));
  assert.equal(hash(await readFile(join(root, manifest.demo.path))), manifest.demo.sha256);
});


test('wood texture approval rejects changed bytes without modifying the release manifest', async () => temporary(async directory => {
  const { source, manifest } = await fixture(directory);
  const original = JSON.stringify(manifest);
  await put(source, 'release-assets.json', original);
  await assert.rejects(() => approveWoodTexture(source), /differs from the supplied image/);
  assert.equal(await readFile(join(source, 'release-assets.json'), 'utf8'), original);
}));

test('the exact owner-supplied photograph can be approved without replacing the demo or other entries', async t => {
  let photo;
  try { photo = await readFile(join(root, 'public', WOOD_PATH)); }
  catch (error) {
    if (error.code === 'ENOENT') { t.skip('Optional reviewed wood texture not installed'); return; }
    throw error;
  }
  // The old, locally customized photograph is not assumed to be the approved one.
  if (hash(photo) !== WOOD_SHA256) { t.skip('Different local wood texture; not reviewed by this helper'); return; }
  await temporary(async directory => {
    const { source, destination, manifest } = await fixture(directory);
    await put(source, 'public/' + WOOD_PATH, photo);
    await put(source, 'release-assets.json', JSON.stringify(manifest));
    await approveWoodTexture(source);
    const approved = JSON.parse(await readFile(join(source, 'release-assets.json'), 'utf8'));
    assert.deepEqual(approved, { ...manifest, reviewedBinaries: [...manifest.reviewedBinaries,
      { path: WOOD_PATH, required: false, sha256: WOOD_SHA256 }] });
    await approveWoodTexture(source);
    assert.deepEqual(JSON.parse(await readFile(join(source, 'release-assets.json'), 'utf8')), approved);
    const staged = await stagePublic(source, destination, approved);
    assert.equal(staged.find(asset => asset.path === WOOD_PATH)?.sha256, WOOD_SHA256);
    assert.deepEqual(await readFile(join(destination, WOOD_PATH)), photo);
    await put(source, 'public/' + WOOD_PATH, 'changed image');
    await assert.rejects(() => stagePublic(source, join(directory, 'changed'), approved), /checksum mismatch/);
  });
});
