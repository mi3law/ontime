// The page (src/timing.js) and the script (apps-script/Code.js) must agree on every trip's result (PRD, "Timing
// rules"): the same thresholds give the same On time / Late / Very late at every elapsed time, edges included.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBackend, codeExists } = require('./helpers/backend.js');

const TIMING_PATH = path.join(__dirname, '..', 'src', 'timing.js');
const timing = (() => {
  if (!fs.existsSync(TIMING_PATH)) return null;
  try {
    const m = require(TIMING_PATH);
    return typeof m.resultFor === 'function' ? m : null;
  } catch (e) {
    return null;
  }
})();
const SKIP = !codeExists() ? 'apps-script/Code.js is not written yet' : !timing ? 'src/timing.js (OnTimeTiming.resultFor) is not written yet' : false;
const t = (name, opts, fn) => test(name, Object.assign({ skip: SKIP }, opts), fn);

const MIN = 60 * 1000;
const THRESHOLDS = [[7, 14], [5, 10], [1, 2], [3, 4], [10, 30], [2, 3], [7.5, 14.5], [15, 16]];
const STATUS = { 'On time': 'out', Late: 'late', 'Very late': 'very-late' };

// Every 500 ms over the first 40 minutes, plus a millisecond either side of each threshold.
function grid(late, veryLate) {
  const out = [0, 1, -1];
  for (let ms = 0; ms <= 40 * MIN; ms += 500) out.push(ms);
  for (const edge of [late * MIN, veryLate * MIN]) out.push(edge - 1, edge, edge + 1, edge - 1000, edge + 1000);
  out.push(2 * 60 * MIN, 9 * 60 * MIN);
  return out;
}

let backend = null;
const script = () => (backend = backend || loadBackend({ runSetup: false }));

t('src/timing.js and Code.js resultFor_ give the same result over a grid of times and thresholds', {}, () => {
  const { ctx } = script();
  let checked = 0;
  for (const [late, veryLate] of THRESHOLDS) {
    for (const ms of grid(late, veryLate)) {
      const page = timing.resultFor(ms, { lateMinutes: late, veryLateMinutes: veryLate });
      const sheet = ctx.resultFor_(ms, late, veryLate);
      assert.equal(page, sheet, `${ms} ms with ${late} / ${veryLate} min: page says ${page}, script says ${sheet}`);
      checked++;
    }
  }
  assert.ok(checked > 5000);
});

t('the edges from the PRD: 6:59 On time, 7:00 Late, 13:59 Late, 14:00 Very late, on both sides', {}, () => {
  const { ctx } = script();
  for (const [ms, result] of [[6 * MIN + 59000, 'On time'], [7 * MIN, 'Late'], [13 * MIN + 59000, 'Late'], [14 * MIN, 'Very late']]) {
    assert.equal(ctx.resultFor_(ms, 7, 14), result);
    assert.equal(timing.resultFor(ms, { lateMinutes: 7, veryLateMinutes: 14 }), result);
    assert.equal(timing.resultFor(ms), result, 'timing.js defaults to 7 and 14');
  }
  assert.deepEqual({ ...timing.DEFAULT_THRESHOLDS }, { lateMinutes: 7, veryLateMinutes: 14 });
});

t("the thresholds the script sends are the shape timing.js takes", {}, () => {
  const b = loadBackend();
  const answer = b.signIn('pat.teacher@school.test', 'Pat Teacher').answer;
  assert.equal(answer.ok, true, JSON.stringify(answer));
  for (const ms of grid(7, 14)) assert.equal(timing.resultFor(ms, answer.thresholds), b.ctx.resultFor_(ms, 7, 14));
});

t("the live status on the page matches the script's result for the same time", {}, () => {
  if (typeof timing.statusFor !== 'function') return;
  const { ctx } = script();
  for (const [late, veryLate] of THRESHOLDS) {
    for (const ms of grid(late, veryLate)) {
      if (ms < 0) continue;
      const th = { lateMinutes: late, veryLateMinutes: veryLate };
      assert.equal(timing.statusFor(ms, th), STATUS[ctx.resultFor_(ms, late, veryLate)], `${ms} ms with ${late} / ${veryLate}`);
      if (typeof timing.resultStatus === 'function') assert.equal(timing.resultStatus(ctx.resultFor_(ms, late, veryLate)), timing.statusFor(ms, th));
    }
  }
});

// The admin sheet's Minutes out and Status columns must agree with the page too (PRD "Timing rules": "the page, the
// script and the sheet formulas all apply the same rules"). The stand-in doesn't calculate formulas, so this takes the
// exact formulas Code.js writes on a real sign-out and evaluates them here, with NOW()-F as the elapsed time.
function signedOutFormulas() {
  const b = loadBackend();
  const staffId = b.mock.properties().STAFF_SHEET_ID;
  b.mock.globals.SpreadsheetApp.openById(staffId).getSheets()[0].appendRow(['pat.teacher@school.test', '', '', '']);   // staff may set up classes
  const { token } = b.signIn('pat.teacher@school.test', 'Pat Teacher');
  const made = b.post({ action: 'createClass', session: token, name: 'Parity', room: '', teacherName: 'Pat Teacher', students: [{ name: 'Ann Able', email: 'ann.able@school.test' }] });
  assert.equal(made.ok, true, JSON.stringify(made));
  const out = b.post({ action: 'tripOut', session: token, classId: made.class.classId, eventId: 'parity-0001', email: 'ann.able@school.test', at: new Date(b.now()).toISOString() });
  assert.equal(out.ok, true, JSON.stringify(out));
  const values = b.mock.values(b.mock.properties().ADMIN_SHEET_ID, 'Signed out now');
  const r = values.findIndex(row => row[9] === 'parity-0001') + 1;
  assert.ok(r > 1, 'the sign-out is on Signed out now');
  return { r, minutes: values[r - 1][6], status: values[r - 1][7] };
}

// Turns one of those formulas into a function of (elapsed minutes, Settings B2, Settings B3). Only the few pieces they
// use are understood; anything else fails the test, so a changed formula can't slip past.
function evaluator(formula, r) {
  const elapsed = new RegExp('\\(NOW\\(\\)-F' + r + '\\)\\*1440', 'g');
  const expr = String(formula).replace(/^=/, '')
    .replace(new RegExp('F' + r + '=""', 'g'), 'false')
    .replace(elapsed, '(M)')
    .replace(/Settings!\$C\$2/g, 'L')
    .replace(/Settings!\$C\$3/g, 'V')
    .replace(/\bINT\(/g, 'Math.floor(');
  assert.match(expr, /^[A-Za-z().,"<>= ]+$/, `only IF, INT, comparisons and the pieces above: ${expr}`);
  assert.doesNotMatch(expr, /[A-Z]{1,2}\d/, `no other cell references: ${expr}`);
  return new Function('M', 'L', 'V', 'IF', `return ${expr};`);
}
const IF = (c, a, b) => (c ? a : b);

t('the Signed out now Minutes out and Status formulas agree with the page at every time and threshold', {}, () => {
  const { r, minutes, status } = signedOutFormulas();
  const minutesOf = evaluator(minutes, r);
  const statusOf = evaluator(status, r);
  const SHEET = { Out: 'out', Late: 'late', 'Very late': 'very-late' };
  let checked = 0;
  for (const [late, veryLate] of THRESHOLDS) {
    for (const ms of grid(late, veryLate)) {
      if (ms < 0) continue;
      const th = { lateMinutes: late, veryLateMinutes: veryLate };
      const sheet = statusOf(ms / MIN, late, veryLate, IF);
      assert.equal(SHEET[sheet], timing.statusFor(ms, th), `${ms} ms with ${late} / ${veryLate}: the sheet says ${sheet}`);
      checked++;
    }
  }
  assert.ok(checked > 5000);
  // Minutes out is whole minutes, rounded down, as the admin page's "Time out" (formatMinutes) counts them.
  for (const ms of grid(7, 14)) {
    if (ms < 0) continue;
    assert.equal(minutesOf(ms / MIN, 7, 14, IF), Math.floor(ms / MIN), `${ms} ms`);
  }
  assert.equal(statusOf(6 * MIN / MIN + 59 / 60, 7, 14, IF), 'Out', '6:59 is still Out in the sheet');
  assert.equal(statusOf(7, 7, 14, IF), 'Late');
  assert.equal(statusOf(14, 7, 14, IF), 'Very late');
});

// Settings' In use cells (C2, C3), which the Status formulas read, must fall back exactly as the script does, so a
// mistyped setting can't make the sheet and the pages disagree. Evaluated the same careful way as the formulas above.
function inUseEvaluator(formula) {
  const expr = String(formula).replace(/^=/, '')
    .replace(/\bB2\b/g, 'A').replace(/\bB3\b/g, 'B')
    .replace(/<>/g, '!=');
  assert.match(expr, /^[A-Z().,"<>=!0-9 ]+$/, `only IF, AND, ISNUMBER, comparisons and B2/B3: ${expr}`);
  return new Function('A', 'B', 'IF', 'AND', 'ISNUMBER', `return ${expr};`);
}
const AND = (...xs) => xs.every(Boolean);
const ISNUMBER = x => typeof x === 'number' && isFinite(x);

t("Settings' In use cells fall back to 7 and 14 exactly when the script does", {}, () => {
  const b = loadBackend();
  const admin = b.mock.spreadsheetByName('OnTime Admin');
  const settings = b.mock.globals.SpreadsheetApp.openById(admin.id).getSheetByName('Settings');
  const lateOf = inUseEvaluator(settings.getRange('C2').getFormula());
  const veryOf = inUseEvaluator(settings.getRange('C3').getFormula());
  const { token } = b.signIn('pat.teacher@school.test', 'Pat Teacher');
  const VALUES = [7, 14, 5, 10, 0, -1, 2.5, 30, '', 'abc', '10', true];
  let checked = 0;
  for (const a of VALUES) {
    for (const v of VALUES) {
      settings.getRange('B2').setValue(a);
      settings.getRange('B3').setValue(v);
      const got = b.post({ action: 'me', session: token });
      assert.equal(got.ok, true, JSON.stringify(got));
      const A = settings.getRange('B2').getValue(), B = settings.getRange('B3').getValue();
      const sheet = { lateMinutes: lateOf(A, B, IF, AND, ISNUMBER), veryLateMinutes: veryOf(A, B, IF, AND, ISNUMBER) };
      assert.deepEqual(sheet, got.thresholds, `Settings ${JSON.stringify(a)} / ${JSON.stringify(v)}`);
      checked++;
    }
  }
  assert.equal(checked, VALUES.length * VALUES.length);
});
