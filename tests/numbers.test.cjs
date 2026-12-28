const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { formatNumber, formatZoom, readDisplayedNumber, readPreciseNumber, readInteger } =
  require(path.join(process.env.STUDIO_TEST_BUILD, 'ui/numbers.js'));
const { actionLabel } = require(path.join(process.env.STUDIO_TEST_BUILD, 'core/articulation.js'));
const { formatDuration } = require(path.join(process.env.STUDIO_TEST_BUILD, 'core/duration.js'));

function field(valueAsNumber, min = '', max = '') {
  return { value: String(valueAsNumber), valueAsNumber, min, max };
}

test('decimal readouts round to at most two places without padding or negative zero', () => {
  for (const [value, expected] of [
    [9.42142155610792244326, '9.42'], [9.9999, '10'], [9, '9'], [9.4, '9.4'],
    [1.005, '1.01'], [-1.005, '-1.01'], [-0.001, '0'], [0, '0'], [120.00000000001, '120'],
    [NaN, '—'], [Infinity, '—']
  ]) assert.equal(formatNumber(value), expected);
});

test('tiny zoom levels never misleadingly display zero percent', () => {
  assert.equal(formatZoom(.001), '<0.01%');
  assert.equal(formatZoom(.01), '0.01%');
  assert.equal(formatZoom(123.456), '123.46%');
});

test('accepting displayed values retains original imported precision', () => {
  const original = 9.421421556107922;
  const input = field(9.42, '0', '100');
  assert.equal(readDisplayedNumber(input, original), original);
  assert.equal(input.value, '9.42');
  const same = field(9.420000);
  assert.equal(readDisplayedNumber(same, original), original);
});

test('explicit decimal edits round, respect bounds, and restore invalid input', () => {
  const input = field(42.56789, '0', '100');
  assert.equal(readDisplayedNumber(input, 9.42), 42.57);
  assert.equal(input.value, '42.57');
  const invalid = field(NaN, '0', '100');
  assert.equal(readDisplayedNumber(invalid, 9.421421556107922), 9.421421556107922);
  assert.equal(invalid.value, '9.42');
  assert.equal(readDisplayedNumber(field(-123, '0', '100'), 50), 0);
  assert.equal(readDisplayedNumber(field(123, '0', '100'), 50), 100);
});

test('precise fields retain both original and newly entered digits behind a rounded display', () => {
  const original = 9.421421556107922;
  const accepted = field(9.42);
  assert.equal(readPreciseNumber(accepted, original), original);
  assert.equal(accepted.value, '9.42');

  // An intentional edit can differ from the original below the displayed precision.
  const edited = field(9.424567);
  assert.equal(readPreciseNumber(edited, original), 9.424567);
  assert.equal(edited.value, '9.42');
});

test('precise fields enforce bounds and restore invalid edits without losing precision', () => {
  for (const [entered, expected, displayed] of [
    [-1, 0, '0'], [201.25, 200, '200'], [NaN, 97.126543, '97.13']
  ]) {
    const input = field(entered, '0', '200');
    assert.equal(readPreciseNumber(input, 97.126543), expected);
    assert.equal(input.value, displayed);
  }
});

test('integer fields normalize the displayed text after rounding, clamping or restoring', () => {
  for (const [entered, expected] of [
    [6.55555, 7], [-6.12345, -6], [-126.8, -126], [127.8, 126], [NaN, 3]
  ]) {
    const input = field(entered, '-126', '126');
    assert.equal(readInteger(input, 3), expected);
    assert.equal(input.value, String(expected));
  }
});

test('articulation labels format bends and mute delays without changing the note', () => {
  const actions = {
    strike: 'pick', mute: 'palm', transition: 'bend', bend: 1.234567,
    expression: { delay: 42.56789 }
  };
  assert.equal(actionLabel(actions), 'Pick · Palm mute · after 42.57 ms · Bend +1.23 st');
  assert.equal(actionLabel(actions, true), 'Pk·PM·B+1.23');
  assert.equal(actionLabel({ ...actions, bend: -1.237 }, true), 'Pk·PM·B-1.24');
  for (const bend of [-.001, .001])
    assert.equal(actionLabel({ ...actions, bend }, true), 'Pk·PM·B0');
  assert.equal(actions.bend, 1.234567);
  assert.equal(actions.expression.delay, 42.56789);
});

test('duration readouts use hundredths and carry rounding into the next minute', () => {
  assert.equal(formatDuration(9.421421556107922), '0:09.42');
  assert.equal(formatDuration(59.999), '1:00');
  assert.equal(formatDuration(60.01), '1:00.01');
  assert.equal(formatDuration(60.5), '1:00.5');
});
