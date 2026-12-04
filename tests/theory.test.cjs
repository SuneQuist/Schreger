const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { parseTheory, searchTheory } = require(path.join(build, 'ui/theory.js'));
const read = file => readFileSync(path.join(root, file), 'utf8');
const files = readdirSync(path.join(root, 'src/theory')).filter(file => file.endsWith('.md'));
const topics = files.map(file => parseTheory(file.slice(0, -3), read(`src/theory/${file}`), []));

test('all eleven reference topics contain headings and readable explanations', () => {
  assert.equal(topics.length, 11);
  for (const topic of topics) {
    assert.ok(topic.title.length > 4);
    assert.ok(topic.sections.length >= 3);
    for (const section of topic.sections) {
      assert.ok(section.title.length);
      assert.ok(section.paragraphs.length);
      assert.ok(section.paragraphs.every(paragraph => paragraph.trim().length));
    }
  }
});

test('reference search includes titles, explanations and examples', () => {
  assert.deepEqual(searchTheory(topics, ' '), topics);
  assert.ok(searchTheory(topics, 'VOICE LEADING').some(topic => topic.id === 'harmony'));
  assert.ok(searchTheory(topics, 'guitar tuning').some(topic => topic.id === 'instrumentation'));
  assert.ok(searchTheory(topics, 'C#').some(topic => topic.id === 'fundamentals'));
  assert.ok(searchTheory(topics, 'syncopation').some(topic => topic.id === 'rhythm'));
  assert.deepEqual(searchTheory(topics, 'doesnotexist'), []);
});

test('plain-text parser preserves newlines in formula examples and never creates HTML', () => {
  const topic = parseTheory('example', '# Example\r\n\r\n## Formulas\r\n\r\nMajor: 0 4 7\r\nMinor: 0 3 7\r\n\r\n<script>literal</script>', ['chords']);
  assert.deepEqual(topic.sections[0].paragraphs, ['Major: 0 4 7\nMinor: 0 3 7', '<script>literal</script>']);
  assert.deepEqual(topic.related, ['chords']);
  assert.throws(() => parseTheory('invalid', 'No title', []), /Missing theory title/);
});

test('theory dialog sits beside command reference and blocks edit and import handlers', () => {
  const app = read('src/App.svelte');
  const dialog = read('src/components/TheoryReference.svelte');
  assert.ok(app.indexOf('aria-label="Music theory"') > app.indexOf('aria-label="Commands and shortcuts"'));
  assert.ok(app.includes('theoryOpen || noteActionsOpen'));
  assert.ok(app.includes('!theoryOpen && !noteActionsOpen'));
  assert.ok(dialog.includes('dialog.showModal()'));
  assert.ok(!dialog.includes('{@html'));
  for (const topic of topics)
    assert.ok(dialog.includes(`../theory/${topic.id}.md?raw`));
});
