// Tests for src/timing.js (OnTimeTiming): the timing rules at their edges (6:59, 7:00, 13:59, 14:00), thresholds from
// the admin sheet, and how timers and durations read.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const T = require('../src/timing.js');

const MIN = 60000;
const SEC = 1000;
const at = (m, s = 0, ms = 0) => m * MIN + s * SEC + ms;

test('the default thresholds are 7 and 14 minutes', () => {
  assert.deepEqual({ ...T.DEFAULT_THRESHOLDS }, { lateMinutes: 7, veryLateMinutes: 14 });
  assert.ok(Object.isFrozen(T.DEFAULT_THRESHOLDS));
});

test('statusFor and resultFor change at exactly 7:00 and 14:00', () => {
  const cases = [
    [0, 'out', 'On time'],
    [at(6, 59), 'out', 'On time'],
    [at(6, 59, 999), 'out', 'On time'],
    [at(7), 'late', 'Late'],
    [at(7, 0, 1), 'late', 'Late'],
    [at(13, 59), 'late', 'Late'],
    [at(13, 59, 999), 'late', 'Late'],
    [at(14), 'very-late', 'Very late'],
    [at(40), 'very-late', 'Very late'],
    [at(600), 'very-late', 'Very late'],
  ];
  for (const [ms, status, result] of cases) {
    assert.equal(T.statusFor(ms), status, `status at ${ms} ms`);
    assert.equal(T.resultFor(ms), result, `result at ${ms} ms`);
    assert.equal(T.statusFor(ms, { lateMinutes: 7, veryLateMinutes: 14 }), status);
    assert.equal(T.resultStatus(T.resultFor(ms)), status, 'a result has the same colour as the status');
  }
});

test("the admin sheet's thresholds apply when they make sense, and otherwise the defaults", () => {
  const t = { lateMinutes: 5, veryLateMinutes: 10 };
  assert.equal(T.statusFor(at(4, 59), t), 'out');
  assert.equal(T.statusFor(at(5), t), 'late');
  assert.equal(T.resultFor(at(9, 59), t), 'Late');
  assert.equal(T.resultFor(at(10), t), 'Very late');
  // Numbers kept as text in the sheet still count.
  assert.equal(T.resultFor(at(5), { lateMinutes: '5', veryLateMinutes: '10' }), 'Late');
  // Fractions of a minute work too.
  assert.equal(T.statusFor(at(2, 29), { lateMinutes: 2.5, veryLateMinutes: 4 }), 'out');
  assert.equal(T.statusFor(at(2, 30), { lateMinutes: 2.5, veryLateMinutes: 4 }), 'late');
  for (const bad of [null, undefined, {}, { lateMinutes: 0, veryLateMinutes: 14 }, { lateMinutes: 7, veryLateMinutes: 7 },
    { lateMinutes: 14, veryLateMinutes: 7 }, { lateMinutes: -1, veryLateMinutes: 5 }, { lateMinutes: 'x', veryLateMinutes: 14 },
    { lateMinutes: 7 }]) {
    assert.deepEqual(T.thresholdsOf(bad), { lateMinutes: 7, veryLateMinutes: 14 }, JSON.stringify(bad));
    assert.equal(T.statusFor(at(6, 59), bad), 'out');
    assert.equal(T.statusFor(at(7), bad), 'late');
    assert.equal(T.resultFor(at(14), bad), 'Very late');
  }
});

test('odd elapsed times count as no time at all', () => {
  for (const bad of [NaN, undefined, null, 'soon', -5000]) {
    assert.equal(T.statusFor(bad), 'out');
    assert.equal(T.resultFor(bad), 'On time');
  }
});

test('labels and result colours', () => {
  assert.equal(T.statusLabel('out'), 'Out');
  assert.equal(T.statusLabel('late'), 'Late');
  assert.equal(T.statusLabel('very-late'), 'Very late');
  assert.equal(T.statusLabel('something'), 'Out');
  assert.equal(T.resultStatus('Out'), 'out');
  assert.equal(T.resultStatus('On time'), 'out');
  assert.equal(T.resultStatus('Late'), 'late');
  assert.equal(T.resultStatus('Very late'), 'very-late');
  assert.equal(T.resultStatus(''), 'out');
});

test('elapsedMs counts from an ISO time and is never negative', () => {
  const out = '2026-12-15T07:30:00.000Z';
  const ms = Date.parse(out);
  assert.equal(T.elapsedMs(out, ms), 0);
  assert.equal(T.elapsedMs(out, ms + at(7)), at(7));
  assert.equal(T.elapsedMs(out, ms - 3000), 0, 'a device clock a little behind');
  assert.equal(T.elapsedMs(new Date(ms), ms + 1500), 1500, 'a Date works too');
  assert.equal(T.elapsedMs(ms, ms + 2500), 2500, 'and milliseconds');
  assert.equal(T.elapsedMs('not a time', ms), 0);
  assert.equal(T.elapsedMs('', ms), 0);
  assert.equal(T.elapsedMs(null, ms), 0);
  const recent = new Date(Date.now() - 5000).toISOString();
  const e = T.elapsedMs(recent);
  assert.ok(e >= 5000 && e < 60000, 'now defaults to the device clock');
});

test('formatTimer: m:ss for the first hour, then h:mm:ss', () => {
  const cases = [
    [0, '0:00'], [999, '0:00'], [SEC, '0:01'], [at(0, 59), '0:59'], [at(1), '1:00'], [at(6, 59), '6:59'], [at(7), '7:00'],
    [at(10, 5), '10:05'], [at(59, 59), '59:59'], [at(59, 59, 999), '59:59'], [at(60), '1:00:00'], [at(61, 1), '1:01:01'],
    [at(125, 30), '2:05:30'], [-5000, '0:00'], [NaN, '0:00'], [undefined, '0:00'], [Infinity, '0:00'],
  ];
  for (const [ms, text] of cases) assert.equal(T.formatTimer(ms), text, String(ms));
});

test('formatMinutes: whole minutes, rounded down', () => {
  const cases = [
    [0, 'under a minute'], [at(0, 59, 999), 'under a minute'], [at(1), '1 min'], [at(6, 59), '6 min'], [at(7), '7 min'],
    [at(59, 59), '59 min'], [at(60), '1 h 00 min'], [at(65), '1 h 05 min'], [at(125), '2 h 05 min'], [at(600), '10 h 00 min'],
    [-1, 'under a minute'], [NaN, 'under a minute'],
  ];
  for (const [ms, text] of cases) assert.equal(T.formatMinutes(ms), text, String(ms));
});

test("formatClock shows a time of day in the device's own style", () => {
  const iso = '2026-12-15T07:05:00.000Z';
  assert.equal(T.formatClock(iso), new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  assert.match(T.formatClock(iso), /\d{1,2}:05/);
  assert.equal(T.formatClock(Date.parse(iso)), T.formatClock(iso));
  assert.equal(T.formatClock('nope'), '');
  assert.equal(T.formatClock(''), '');
  assert.equal(T.formatClock(null), '');
});

test('in a page it defines window.OnTimeTiming and nothing else at the top level', () => {
  const file = path.join(__dirname, '..', 'src', 'timing.js');
  const code = fs.readFileSync(file, 'utf8');
  const body = code.replace(/^(\s*\/\/.*\n)+/, '');
  assert.match(body, /^\(function \(root, factory\) \{/, 'only the wrapper at the top level');
  assert.match(body, /\}\);\s*$/);
  const ctx = vm.createContext({});
  ctx.self = ctx;
  vm.runInContext(code, ctx);
  assert.deepEqual(Object.keys(ctx).filter(k => k !== 'self'), ['OnTimeTiming']);
  assert.equal(ctx.OnTimeTiming.resultFor(at(7)), 'Late');
});
