// Tests for the OnTime script (apps-script/Code.js), run against the Google stand-in (dev/google-mock.js).
// Black box: everything goes through doPost (and the editor functions setup and closeOut) and is checked against the
// build contract (§4.3–4.6) and what the stand-in shows of the sheets. The first part checks the stand-in itself,
// against Node's crypto and Buffer and against what Google does, so the rest can trust it.
// Synthetic data only: school.test and example.com addresses, made-up names.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { loadBackend, codeExists, CODE_PATH, DEFAULT_PROPERTIES, CLIENT_ID, Mock } = require('./helpers/backend.js');

const SKIP = codeExists() ? false : 'apps-script/Code.js is not written yet';
const t = (name, fn) => test(name, { skip: SKIP }, fn);

const MIN = 60 * 1000, HOUR = 60 * MIN;
const pad = n => String(n).padStart(2, '0');
const kw = (day, hm, s = 0) => Date.parse(`${day}T${hm}:${pad(s)}+03:00`);   // a wall-clock time in Kuwait
const iso = ms => new Date(ms).toISOString();
const eid = () => crypto.randomUUID();

const MSG = {
  session: 'Your sign-in has run out. Sign in again.',
  google: "Google didn't confirm this sign-in. Try signing in again.",
  domain: 'Sign in with your school Google account.',
  server: "Something went wrong in OnTime's script. Try again.",
  noClient: "OnTime's script isn't set up yet: add GOOGLE_CLIENT_ID.",
  forbidden: 'This class belongs to another teacher.',
  notExcusable: 'Only late trips can be excused.',
  noUndo: "This trip can't be undone any more; edit it in the Log.",
  auto: 'Not signed back in (closed automatically)',
};
const COLOUR = { outFill: '#dcf3e4', lateText: '#7a3e00', lateFill: '#fde4c8', lateExcused: '#fdf1e3', veryText: '#7f1d1d', veryFill: '#f9d4d1', veryExcused: '#fcebea', grey: '#999999' };

const HEADERS = {
  signedOut: ['Student', 'Student email', 'Teacher', 'Class', 'Room', 'Out at', 'Minutes out', 'Status', 'Class sheet', 'Event ID', 'Class ID'],
  classrooms: ['Teacher', 'Teacher email', 'Class', 'Room', 'Sheet', 'Students', 'Class days', 'Sign-outs', 'Late (unexcused)', 'Very late (unexcused)', 'Late excused', 'Out now', 'Last sign-out', 'Created', 'Class ID', 'Sheet ID', 'Block'],
  admins: ['Email', 'Note'],
  summary: ['Name', 'Email', 'Days since last sign-out', 'Sign-outs', 'Late (unexcused)', 'Very late (unexcused)', 'Late excused', 'Sign-outs per class day', 'Late unexcused %', 'Very late unexcused %'],
  log: ['Date', 'Student', 'Email', 'Out', 'In', 'Minutes', 'Result', 'Excused', 'Comment', 'Event ID'],
  trips: ['Date', 'Out', 'In', 'Minutes', 'Result', 'Excused', 'Comment'],
};
const ROSTER_NOTE = 'Add or remove students here. OnTime picks up changes the next time the class opens.';
const SETTINGS_NOTE = 'Change these and OnTime uses the new values on the next sign-in. Write the close-out time like 17:00 or 5:00 PM.';
const thresholdsText = (l, v) => `Late from ${l} min, very late from ${v} min. These numbers update by themselves; to correct a trip, edit the Log.`;
const summaryFormulas = r => [
  `=IF(D${r}=0,"",TODAY()-INT(MAXIFS(Log!D:D,Log!C:C,B${r})))`,
  `=COUNTIFS(Log!C:C,B${r})`,
  `=COUNTIFS(Log!C:C,B${r},Log!G:G,"Late")-COUNTIFS(Log!C:C,B${r},Log!G:G,"Late",Log!H:H,TRUE)`,
  `=COUNTIFS(Log!C:C,B${r},Log!G:G,"Very late")-COUNTIFS(Log!C:C,B${r},Log!G:G,"Very late",Log!H:H,TRUE)`,
  `=COUNTIFS(Log!C:C,B${r},Log!G:G,"Late",Log!H:H,TRUE)+COUNTIFS(Log!C:C,B${r},Log!G:G,"Very late",Log!H:H,TRUE)`,
  `=IF($B$2=0,"",D${r}/$B$2)`,
  `=IF(D${r}=0,"",E${r}/D${r})`,
  `=IF(D${r}=0,"",F${r}/D${r})`,
];
// Whole columns, so a row inserted by hand at the top of Summary or the Log is still read (the headers never match).
const STUDENT_A4 = '=IFERROR(INDEX(Summary!C:J,MATCH($B$1,Summary!B:B,0)),"")';
const STUDENT_A7 = '=IFERROR(SORT(FILTER({Log!A:A,Log!D:I},Log!C:C=$B$1),2,FALSE),"No trips yet")';
const CLASS_DAYS = '=COUNTA(Days!A:A)-1';
// Minutes out rounds down like the pages' timers; Status compares the exact time out, so the sheet agrees with the pages
// at 7:00 and 14:00 (PRD "Timing rules"; test/parity.test.js models both formulas).
const soMinutes = r => `=IF(F${r}="","",INT((NOW()-F${r})*1440))`;
const soStatus = r => `=IF(F${r}="","",IF((NOW()-F${r})*1440>=Settings!$C$3,"Very late",IF((NOW()-F${r})*1440>=Settings!$C$2,"Late","Out")))`;
const IN_USE = (c, d) => `=IF(AND(ISNUMBER(B2),ISNUMBER(B3),B2>0,B3>B2),${c},${d})`;
const outNowFormula = r => `=COUNTIF('Signed out now'!K:K,O${r})`;
const link = url => `=HYPERLINK("${url}","Open")`;

const STUDENTS = [
  { name: 'Ann Able', email: 'ann.able@school.test' },
  { name: 'Ben Best', email: 'ben.best@school.test' },
  { name: 'Cara Cole', email: 'cara.cole@school.test' },
  { name: 'Dev Dorn', email: 'dev.dorn@school.test' },
];
const TRIP_KEYS = ['classId', 'className', 'email', 'eventId', 'name', 'outAt'];
const CLOSED_KEYS = [...TRIP_KEYS, 'comment', 'excused', 'inAt', 'minutes', 'result'].sort();
const CLASS_KEYS = ['block', 'classId', 'created', 'name', 'room', 'sheetUrl', 'studentCount', 'teacherEmail', 'teacherName'];

// ------------------------------------------------------------------------------------------------
// Helpers

const call = (b, token, action, fields) => b.post(Object.assign({ action, session: token }, fields || {}));
function ok(b, r) {
  assert.equal(r && r.ok, true, `expected ok, got ${JSON.stringify(r)}`);
  assert.equal(r.serverTime, iso(b.now()), 'serverTime is the script clock');
  return r;
}
function fails(r, code, message) {
  assert.equal(r && r.ok, false, `expected an error, got ${JSON.stringify(r)}`);
  assert.equal(r.code, code, JSON.stringify(r));
  assert.equal(typeof r.error, 'string');
  assert.ok(r.error.trim().length > 0, 'the error says something');
  assert.ok(!/\n\s*at\s|\.js:\d+/.test(r.error), 'no stack trace in the error');
  if (message !== undefined) assert.equal(r.error, message);
  return r;
}
const keys = o => Object.keys(o).sort();
const adminId = b => b.mock.properties().ADMIN_SHEET_ID;
const adminUrl = b => `https://docs.google.com/spreadsheets/d/${adminId(b)}/edit`;
const tab = (b, id, name) => b.mock.globals.SpreadsheetApp.openById(id).getSheetByName(name);
const rows = (b, id, name) => b.mock.values(id, name);
const dataRows = (b, id, name) => rows(b, id, name).slice(1);
const cell = (b, id, name, a1) => b.mock.cell(id, name, a1);
function sheetIdOf(cls) {
  const m = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([^/]+)\//.exec(cls.sheetUrl || '');
  assert.ok(m, `sheetUrl is a Google Sheets link: ${cls.sheetUrl}`);
  return m[1];
}
// The 1-based row and the values of the first row whose column (0-based) holds value.
function findRow(values, col, value) {
  const i = values.findIndex(r => r[col] === value);
  return i < 0 ? null : { r: i + 1, row: values[i] };
}
const logRow = (b, id, eventId) => findRow(rows(b, id, 'Log'), 9, eventId);
const signedOutRow = (b, eventId) => findRow(rows(b, adminId(b), 'Signed out now'), 9, eventId);
const classroomsRow = (b, classId) => findRow(rows(b, adminId(b), 'Classrooms'), 14, classId);

// The private Staff sheet: who may set up classes (besides admins), each with an optional OnTime password.
const staffId = b => b.mock.properties().STAFF_SHEET_ID;
const staffTab = b => b.mock.globals.SpreadsheetApp.openById(staffId(b)).getSheets()[0];
const onStaff = (b, email) => !!staffId(b) && staffTab(b).getDataRange().getValues().some(r => String(r[0]).trim().toLowerCase() === email);
// Rows of [email, password?, name?, note?] added to the Staff sheet, as the script's account would type them.
function addStaff(b, list) {
  for (const row of list) staffTab(b).appendRow(row.concat(['', '', '', '']).slice(0, 4));
}
// A teacher signed in with Google. On the staff list unless staff: false, so they may set up classes.
function teacher(b, email = 'pat.teacher@school.test', name = 'Pat Teacher', { staff = true } = {}) {
  if (staff && staffId(b) && !onStaff(b, email.toLowerCase())) addStaff(b, [[email, '', '', 'Staff']]);
  const { token, answer } = b.signIn(email, name);
  assert.equal(answer.ok, true, `sign-in for ${email}: ${JSON.stringify(answer)}`);
  return token;
}
function newClass(b, token, fields) {
  const r = ok(b, call(b, token, 'createClass', Object.assign({ name: 'English 10, Period 3', room: '204', teacherName: 'Ms. Teacher', students: STUDENTS }, fields || {})));
  return { cls: r.class, id: sheetIdOf(r.class) };
}
// A fresh script with setup done, one signed-in teacher and their class.
function world(opts) {
  const b = loadBackend(opts);
  const token = teacher(b);
  const { cls, id } = newClass(b, token);
  return { b, token, cls, id };
}
// As the page sends them: at is the tap, sentAt this attempt to send it (pass sentAt: undefined for a page from before it).
const out = (b, token, cls, email, fields) => call(b, token, 'tripOut', Object.assign({ classId: cls.classId, eventId: eid(), email, at: iso(b.now()), sentAt: iso(b.now()) }, fields || {}));
const back = (b, token, cls, eventId, fields) => call(b, token, 'tripIn', Object.assign({ classId: cls.classId, eventId, at: iso(b.now()), sentAt: iso(b.now()) }, fields || {}));
const setSetting = (b, a1, value) => tab(b, adminId(b), 'Settings').getRange(a1).setValue(value);

// ------------------------------------------------------------------------------------------------
// The stand-in itself

test('stand-in: SHA-256 and HMAC-SHA256 agree with Node crypto', () => {
  const { sha256, hmacSha256, utf8Encode } = Mock.internals;
  const inputs = ['', 'abc', 'The quick brown fox jumps over the lazy dog', 'Zoë Ünal – 学生 🎒', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)];
  for (const s of inputs) {
    assert.deepEqual(sha256(utf8Encode(s)), [...crypto.createHash('sha256').update(s, 'utf8').digest()], `sha256 of ${s.slice(0, 20)}`);
  }
  const U = Mock.create({}).globals.Utilities;
  const signed = buf => [...buf].map(x => (x > 127 ? x - 256 : x));
  for (const key of ['', 'key', 'k'.repeat(64), 'k'.repeat(100), 'clé secrète 🔑']) {
    for (const msg of inputs) {
      const expected = crypto.createHmac('sha256', key).update(msg, 'utf8').digest();
      assert.deepEqual(hmacSha256(utf8Encode(key), utf8Encode(msg)), [...expected]);
      assert.deepEqual(U.computeHmacSha256Signature(msg, key), signed(expected), 'Utilities answers signed bytes, like Java');
    }
  }
});

test('stand-in: UTF-8, web-safe base64 and blobs agree with Node', () => {
  const { utf8Encode, utf8Decode } = Mock.internals;
  const U = Mock.create({}).globals.Utilities;
  for (const s of ['', 'a', 'ab', 'abc', 'Zoë Ünal', '学生 🎒 تاريخ', '\u0000\u007f\u0080\u07ff\u0800\uffff', '\ud83d\ude00', 'lone \ud800 surrogate']) {
    assert.deepEqual(utf8Encode(s), [...Buffer.from(s, 'utf8')]);
    assert.equal(utf8Decode(Buffer.from(s, 'utf8')), Buffer.from(s, 'utf8').toString('utf8'));
    const b64 = Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    assert.equal(U.base64EncodeWebSafe(s), b64, 'strings are encoded as UTF-8, with padding');
    const bytes = U.base64DecodeWebSafe(b64);
    assert.ok(bytes.every(x => x >= -128 && x <= 127), 'decoded bytes are signed');
    assert.equal(U.newBlob(bytes).getDataAsString(), Buffer.from(s, 'utf8').toString('utf8'));
    assert.equal(U.base64EncodeWebSafe(bytes), b64, 'signed bytes encode the same');
    assert.deepEqual(U.base64DecodeWebSafe(b64.replace(/=+$/, '')), bytes, 'padding is optional');
  }
  const all = Array.from({ length: 256 }, (_, i) => i);
  assert.equal(U.base64EncodeWebSafe(all), Buffer.from(all).toString('base64url') + '==');
  assert.equal(utf8Decode([0xff, 0x41]), '\ufffdA', 'a bad byte decodes as U+FFFD');
  for (const bad of ['a+b/', 'abc$', 'a', 'ab cd']) assert.throws(() => U.base64DecodeWebSafe(bad), /Could not decode/);
  assert.match(U.getUuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(U.getUuid(), U.getUuid());
});

test('stand-in: Utilities.formatDate uses the time zone and knows only the three patterns', () => {
  const U = Mock.create({}).globals.Utilities;
  const d = new Date('2026-12-15T21:30:00Z');   // 00:30 on the 16th in Kuwait
  assert.equal(U.formatDate(d, 'Asia/Kuwait', 'yyyy-MM-dd'), '2026-12-16');
  assert.equal(U.formatDate(d, 'Asia/Kuwait', 'HH:mm'), '00:30');
  assert.equal(U.formatDate(d, 'Asia/Kuwait', 'yyyy-MM-dd HH:mm'), '2026-12-16 00:30');
  assert.equal(U.formatDate(d, 'Etc/UTC', 'yyyy-MM-dd HH:mm'), '2026-12-15 21:30');
  assert.equal(U.formatDate(vm.runInNewContext('new Date("2026-12-15T07:05:00Z")'), 'Asia/Kuwait', 'HH:mm'), '10:05', 'a Date from another realm');
  assert.throws(() => U.formatDate(d, 'Asia/Kuwait', 'dd/MM/yyyy'), /formatDate/);
  assert.throws(() => U.formatDate('2026-12-15', 'Asia/Kuwait', 'HH:mm'));
  assert.throws(() => U.formatDate(new Date(NaN), 'Asia/Kuwait', 'HH:mm'));
});

test('stand-in: new spreadsheets have Sheet1, 1000 x 26; ranges outside the sheet throw like Google', () => {
  const S = Mock.create({}).globals.SpreadsheetApp;
  const ss = S.create('Scratch');
  assert.deepEqual(ss.getSheets().map(s => s.getName()), ['Sheet1']);
  const sh = ss.getSheets()[0];
  assert.equal(sh.getMaxRows(), 1000);
  assert.equal(sh.getMaxColumns(), 26);
  const outside = /The coordinates of the range are outside the dimensions of the sheet\.$/;
  assert.throws(() => sh.getRange(1001, 1), outside);
  assert.throws(() => sh.getRange(1, 27), outside);
  assert.throws(() => sh.getRange(999, 1, 3, 1), outside);
  assert.throws(() => sh.getRange('A1001'), outside);
  assert.throws(() => sh.getRange('AA1'), outside);
  assert.throws(() => sh.getRange(2, 1, 0, 3), /number of rows in the range must be at least 1/);
  assert.throws(() => sh.getRange(2, 1, 1, 0), /number of columns in the range must be at least 1/);
  assert.throws(() => sh.getRange(0, 1), /starting row of the range is too small/);
  assert.throws(() => sh.getRange(1, 0), /starting column of the range is too small/);
  assert.throws(() => sh.getRange(1.5, 1));
  assert.throws(() => sh.getRange('nonsense!'));
  const open = sh.getRange('A2:J');
  assert.deepEqual([open.getRow(), open.getColumn(), open.getNumRows(), open.getNumColumns(), open.getA1Notation()], [2, 1, 999, 10, 'A2:J1000']);
  assert.deepEqual([sh.getRange('K:K').getNumRows(), sh.getRange('K:K').getColumn()], [1000, 11]);
  assert.equal(sh.getRange('2:2').getNumColumns(), 26);
  assert.equal(sh.getRange('$B$3').getA1Notation(), 'B3');
  const added = ss.insertSheet('Second');
  assert.deepEqual([added.getMaxRows(), added.getMaxColumns(), added.getIndex()], [1000, 26, 2]);
  assert.equal(ss.getSpreadsheetTimeZone(), 'America/New_York', "a new spreadsheet has its own zone until the script sets one");
  assert.throws(() => S.openById('no-such-id'));
});

test('stand-in: writing cells: formulas, apostrophes, typed text and plain-text cells', () => {
  const S = Mock.create({}).globals.SpreadsheetApp;
  const ss = S.create('Scratch');
  ss.setSpreadsheetTimeZone('Asia/Kuwait');
  const sh = ss.getSheets()[0];
  const put = (a1, v) => { sh.getRange(a1).setValue(v); return sh.getRange(a1); };
  let r = put('A1', '=1+1');
  assert.deepEqual([r.getValue(), r.getFormula()], ['', '=1+1'], "formula cells read as '' (nothing is calculated)");
  r = put('A2', "'=1+1");
  assert.deepEqual([r.getValue(), r.getFormula()], ['=1+1', ''], 'a leading apostrophe makes text and is dropped');
  assert.equal(put('A3', '204').getValue(), 204, 'digits become a number');
  assert.equal(put('A4', '0042').getValue(), 42);
  assert.equal(put('A5', "'0042").getValue(), '0042');
  assert.equal(put('A6', 'TRUE').getValue(), true);
  assert.equal(put('A7', 'Late').getValue(), 'Late');
  assert.equal(put('A8', '-1').getValue(), -1);
  assert.equal(put('A9', '+1').getValue(), 1);
  const time = put('A10', '17:00').getValue();
  assert.equal(Object.prototype.toString.call(time), '[object Date]', '17:00 becomes a time of day');
  assert.equal(Mock.internals.formatDate(time, 'Asia/Kuwait', 'yyyy-MM-dd HH:mm'), '1899-12-30 17:00');
  const day = put('A11', '2026-12-15').getValue();
  assert.equal(day.toISOString(), '2026-12-14T21:00:00.000Z', 'a typed date is midnight in the sheet zone');
  sh.getRange('B:B').setNumberFormat('@');
  assert.equal(put('B1', '17:00').getValue(), '17:00', 'plain-text cells keep text as typed');
  assert.equal(put('B2', '2026-12-15').getValue(), '2026-12-15');
  assert.equal(put('B3', '204').getValue(), '204');
  const when = new Date('2026-12-15T07:30:00Z');
  assert.equal(put('C1', when).getValue().getTime(), when.getTime());
  assert.notEqual(sh.getRange('C1').getValue(), sh.getRange('C1').getValue(), 'each read is a new Date');
  assert.equal(put('C2', false).getValue(), false);
  assert.equal(put('C3', 7.5).getValue(), 7.5);
  assert.throws(() => put('C4', NaN));
  assert.throws(() => put('C4', { a: 1 }));
  assert.throws(() => sh.getRange('A1:B2').setValues([[1, 2]]), /number of rows in the data does not match/);
  assert.throws(() => sh.getRange('A1:B2').setValues([[1, 2], [3]]), /number of columns in the data does not match/);
  assert.throws(() => sh.getRange('A1:B1').setValues([1, 2]));
  sh.getRange('D1:E1').setValues([['=A3*2', "'+x"]]);
  assert.deepEqual(sh.getRange('D1:E1').getFormulas(), [['=A3*2', '']]);
  assert.deepEqual(sh.getRange('D1:E1').getValues(), [['', '+x']]);
  sh.getRange('F2:F4').setFormula('=A2*$B$1');
  assert.deepEqual(sh.getRange('F2:F4').getFormulas(), [['=A2*$B$1'], ['=A3*$B$1'], ['=A4*$B$1']], 'a block formula moves its relative references, like fill-down');
  sh.getRange('G1').setNumberFormat('0%');
  sh.getRange('G1').setValue(0.25);
  assert.equal(sh.getRange('G1').getDisplayValue(), '25%');
  sh.getRange('G2').setNumberFormat('ddd, d mmm yyyy h:mm am/pm');
  sh.getRange('G2').setValue(when);
  assert.equal(sh.getRange('G2').getDisplayValue(), 'Tue, 15 Dec 2026 10:30 AM');
});

test('stand-in: getLastRow counts values, formulas and checkboxes, never formats', () => {
  const sh = Mock.create({}).globals.SpreadsheetApp.create('Scratch').getSheets()[0];
  assert.equal(sh.getLastRow(), 0);
  assert.deepEqual(sh.getDataRange().getValues(), [['']]);
  sh.getRange('A1:C500').setNumberFormat('@').setFontWeight('bold').setBackground('#FFFFFF');
  assert.equal(sh.getLastRow(), 0, 'formats are not content');
  sh.getRange('A3').setFormula('=1');
  assert.equal(sh.getLastRow(), 3, 'a formula is content');
  sh.getRange('B5').insertCheckboxes();
  assert.equal(sh.getLastRow(), 5, 'a FALSE checkbox is content');
  assert.equal(sh.getRange('B5').getValue(), false);
  sh.getRange('B6').setValue(true);
  sh.getRange('B6').insertCheckboxes();
  assert.equal(sh.getRange('B6').getValue(), true, 'insertCheckboxes leaves a value that is already there');
  assert.equal(sh.getLastColumn(), 2);
  sh.appendRow(['next', '', 'x']);
  assert.equal(sh.getLastRow(), 7);
  assert.equal(sh.getLastColumn(), 3);
  sh.getRange('A3').clearContent();
  assert.equal(sh.getRange('A3').getFormula(), '');
});

test('stand-in: appendRow grows a full sheet; deleteRow shifts rows up and fixes formula references', () => {
  const mock = Mock.create({});
  const ss = mock.globals.SpreadsheetApp.create('Scratch');
  const sh = ss.getSheets()[0];
  sh.setName('Trips');
  const other = ss.insertSheet('Other');
  sh.setFrozenRows(1);
  sh.appendRow(['Header']);
  for (let r = 2; r <= 5; r++) sh.appendRow([`row ${r}`, `=A${r}&"!"`, `=IF(A${r}="","",Other!$B$1)`, '=COUNTA(A:A)', '=COUNTA(A2:A)', `=SUM(A${r}:A5)`]);
  other.getRange('A1').setFormula("=Trips!A3&'Trips'!A4");
  other.getRange('A2').setFormula('=Trips!A2');
  sh.getRange('H3').setBackground('#F9D4D1');
  sh.deleteRow(3);
  assert.equal(sh.getMaxRows(), 999, 'the sheet shrinks by one row');
  assert.deepEqual(sh.getRange('A2:A4').getValues(), [['row 2'], ['row 4'], ['row 5']]);
  assert.deepEqual(sh.getRange(3, 2, 1, 5).getFormulas(), [['=A3&"!"', '=IF(A3="","",Other!$B$1)', '=COUNTA(A:A)', '=COUNTA(A2:A)', '=SUM(A3:A4)']], 'references below the deleted row move up');
  assert.equal(sh.getRange('F2').getFormula(), '=SUM(A2:A4)', 'a range over the deleted row shrinks');
  assert.equal(other.getRange('A1').getFormula(), "=#REF!&'Trips'!A3", 'a reference to the deleted row breaks, others move');
  assert.equal(other.getRange('A2').getFormula(), '=Trips!A2');
  assert.equal(mock.cell(ss.getId(), 'Trips', 'H3').background, null, 'formats move up with their rows');
  assert.equal(sh.getLastRow(), 4);
  // A full sheet grows on appendRow.
  const small = ss.insertSheet('Small');
  for (let i = 0; i < 999; i++) small.deleteRow(1);
  assert.equal(small.getMaxRows(), 1);
  small.getRange('A1').setValue('only');
  small.appendRow(['grown']);
  assert.deepEqual([small.getMaxRows(), small.getLastRow(), small.getRange('A2').getValue()], [2, 2, 'grown']);
  assert.throws(() => small.getRange('A3'), /outside the dimensions/);
  small.setFrozenRows(1);
  assert.throws(() => small.deleteRow(2), /not possible to delete all non-frozen rows/);
  assert.throws(() => sh.deleteRow(2000), /out of bounds/);
});

test('stand-in: the TextFinder ignores case and matches whole cells only when asked', () => {
  const sh = Mock.create({}).globals.SpreadsheetApp.create('Scratch').getSheets()[0];
  sh.getRange('A1:A4').setValues([['abc-123'], ['ABC-1234'], ['x'], ['abc-123']]);
  sh.getRange('C2').setValue('abc-123');
  assert.equal(sh.createTextFinder('abc-123').findAll().length, 4, 'part of a cell matches by default');
  const whole = sh.createTextFinder('ABC-123').matchEntireCell(true);
  assert.deepEqual(whole.findAll().map(r => r.getA1Notation()), ['A1', 'C2', 'A4'], 'row by row, ignoring case');
  assert.equal(whole.findNext().getA1Notation(), 'A1');
  assert.equal(whole.findNext().getA1Notation(), 'C2');
  assert.equal(whole.findNext().getA1Notation(), 'A4');
  assert.equal(whole.findNext(), null);
  const inA = sh.getRange('A2:A').createTextFinder('abc-123').matchEntireCell(true);
  assert.deepEqual(inA.findAll().map(r => r.getRow()), [4], 'a range finder looks only inside its range');
  assert.equal(sh.createTextFinder('nothing here').findNext(), null);
  assert.equal(sh.getRange('B1:B9').createTextFinder('abc').findNext(), null);
});

test('stand-in: tab names are unique ignoring case; insertSheet places tabs by index', () => {
  const ss = Mock.create({}).globals.SpreadsheetApp.create('Scratch');
  ss.getSheets()[0].setName('Summary');
  ss.insertSheet('Log', 1);
  ss.insertSheet('Roster');
  ss.insertSheet('First', 0);
  assert.deepEqual(ss.getSheets().map(s => s.getName()), ['First', 'Summary', 'Log', 'Roster']);
  assert.throws(() => ss.insertSheet('log'), /already exists/);
  assert.throws(() => ss.getSheetByName('Roster').setName('SUMMARY'), /already exists/);
  assert.throws(() => ss.insertSheet('x'.repeat(101)));
  assert.throws(() => ss.insertSheet('Late', 9));
  assert.equal(ss.getSheetByName('LOG').getName(), 'Log');
  assert.equal(ss.getSheetByName('Nope'), null);
  ss.deleteSheet(ss.getSheetByName('First'));
  assert.equal(ss.getSheets()[0].getIndex(), 1);
});

test('stand-in: conditional formats, protection and Drive', () => {
  const mock = Mock.create({ ownerEmail: 'owner@school.test' });
  const { SpreadsheetApp: S, DriveApp } = mock.globals;
  const ss = S.create('Scratch');
  const [a, b] = [ss.getSheets()[0], ss.insertSheet('B')];
  const rule = S.newConditionalFormatRule().whenFormulaSatisfied('=$G2="Late"').setBackground('#FDE4C8').setFontColor('#7A3E00').setRanges([a.getRange('A2:J')]).build();
  a.setConditionalFormatRules(a.getConditionalFormatRules().concat([rule]));
  assert.deepEqual(mock.conditionalRules(ss.getId(), 'Sheet1'), [{ formula: '=$G2="Late"', background: '#fde4c8', fontColor: '#7a3e00', ranges: ['A2:J1000'] }]);
  assert.throws(() => b.setConditionalFormatRules([rule]), /different sheet/);
  assert.throws(() => S.newConditionalFormatRule().setBackground('#fff').build());
  a.protect().setWarningOnly(true).setDescription('Kept up to date');
  assert.deepEqual(mock.sheetInfo(ss.getId(), 'Sheet1').protection, { warningOnly: true, description: 'Kept up to date' });
  const folder = DriveApp.createFolder('Top');
  const inner = folder.createFolder('Inner');
  DriveApp.getFileById(ss.getId()).moveTo(inner);
  assert.equal(mock.driveItem(ss.getId()).parentId, inner.getId());
  assert.equal(mock.driveItem(inner.getId()).parentId, folder.getId());
  assert.equal(DriveApp.getFolderById(folder.getId()).getName(), 'Top');
  assert.throws(() => DriveApp.getFolderById('missing'), /No item with the given ID/);
  assert.throws(() => DriveApp.getFileById('missing'), /No item with the given ID/);
  folder.addViewer('Dean@School.test').addEditor('dean@school.test');
  DriveApp.getFileById(ss.getId()).addEditor('teacher@school.test');
  assert.deepEqual(mock.sharedWith(folder.getId()), [{ email: 'dean@school.test', role: 'editor' }]);
  assert.deepEqual(mock.sharedWith(ss.getId()), [{ email: 'teacher@school.test', role: 'editor' }]);
  mock.failSharing(e => e.endsWith('@example.com'));
  assert.throws(() => folder.addEditor('someone@example.com'));
  assert.throws(() => folder.addEditor('not an email'), /Invalid email/);
  assert.equal(mock.globals.Session.getEffectiveUser().getEmail(), 'owner@school.test');
});

test('stand-in: locks, properties, triggers and text output', () => {
  const mock = Mock.create({});
  const { LockService, PropertiesService, ScriptApp, ContentService } = mock.globals;
  const lock = LockService.getScriptLock();
  assert.equal(lock.tryLock(15000), true);
  assert.equal(mock.lockHeld(), true);
  lock.releaseLock();
  assert.equal(mock.lockHeld(), false);
  mock.setLockAvailable(false);
  assert.equal(LockService.getScriptLock().tryLock(15000), false);
  const p = PropertiesService.getScriptProperties();
  assert.equal(p.getProperty('MISSING'), null);
  p.setProperty('A', 1).setProperties({ B: 'two' });
  assert.deepEqual(p.getProperties(), { A: '1', B: 'two' });
  p.deleteProperty('A');
  assert.deepEqual(mock.properties(), { B: 'two' });
  const trig = ScriptApp.newTrigger('closeOut').timeBased().everyHours(1).create();
  assert.equal(trig.getHandlerFunction(), 'closeOut');
  assert.deepEqual(mock.triggers(), [{ handler: 'closeOut', everyHours: 1 }]);
  ScriptApp.deleteTrigger(ScriptApp.getProjectTriggers()[0]);
  assert.deepEqual(mock.triggers(), []);
  assert.throws(() => ScriptApp.newTrigger('closeOut').timeBased().everyHours(3).create());
  const outp = ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
  assert.equal(outp.getContent(), '{"ok":true}');
  assert.equal(outp.getMimeType(), ContentService.MimeType.JSON);
});

test('stand-in: tokeninfo answers made-up ID tokens; claims in the token override the defaults', () => {
  let clock = Date.parse('2026-12-15T07:30:00Z');
  const mock = Mock.create({ clientId: CLIENT_ID, now: () => clock });
  const fetch = (tok, mute = true) => mock.globals.UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tok), { muteHttpExceptions: mute });
  let r = fetch(Mock.makeIdToken({ email: 'Pat@School.test', name: 'Pat Teacher' }));
  assert.equal(r.getResponseCode(), 200);
  let info = JSON.parse(r.getContentText());
  assert.equal(info.aud, CLIENT_ID);
  assert.equal(info.iss, 'https://accounts.google.com');
  assert.equal(info.email, 'Pat@School.test');
  assert.equal(info.email_verified, 'true');
  assert.equal(info.name, 'Pat Teacher');
  assert.equal(info.hd, 'school.test');
  assert.equal(info.exp, String(clock / 1000 + 3600));
  clock += 60000;
  info = JSON.parse(fetch(Mock.makeIdToken({ email: 'x@gmail.com', aud: 'other', exp: '5', email_verified: false, hd: null })).getContentText());
  assert.deepEqual([info.aud, info.exp, info.email_verified, 'hd' in info], ['other', '5', false, false]);
  assert.equal('hd' in JSON.parse(fetch(Mock.makeIdToken({ email: 'x@gmail.com' })).getContentText()), false, 'no hd for gmail.com');
  assert.equal(fetch('garbage').getResponseCode(), 400);
  assert.equal(fetch('demo.' + Buffer.from('not json').toString('base64url')).getResponseCode(), 400);
  assert.throws(() => fetch('garbage', false), /returned code 400/);
  assert.throws(() => mock.globals.UrlFetchApp.fetch('https://example.com/', {}));
  const custom = Mock.create({ tokeninfo: () => ({ status: 503, body: 'down' }) });
  assert.equal(custom.globals.UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=x', { muteHttpExceptions: true }).getResponseCode(), 503);
});

test('stand-in: made-up ID tokens are shaped like real ones; mock.idToken dates them and names the client', () => {
  let clock = Date.parse('2026-12-15T07:30:00Z');
  const mock = Mock.create({ clientId: CLIENT_ID, now: () => clock });
  const parts = Mock.makeIdToken({ email: 'pat@school.test' }).split('.');
  assert.equal(parts.length, 3, 'header.claims.signature');
  assert.equal(parts[2], 'demo', 'unsigned: the last part only says it is made up');
  assert.deepEqual(JSON.parse(Buffer.from(parts[0], 'base64url').toString()), { alg: 'none', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(parts[1], 'base64url').toString()), { email: 'pat@school.test' }, 'exactly the claims given');
  const claims = tok => JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString());
  const nowSec = clock / 1000;
  assert.deepEqual(claims(mock.idToken({ email: 'pat@school.test' })), { iss: 'https://accounts.google.com', azp: CLIENT_ID, aud: CLIENT_ID, iat: nowSec, exp: nowSec + 3600, email: 'pat@school.test' });
  assert.deepEqual(claims(mock.idToken({ email: 'x@school.test', aud: 'other', hd: null })), { iss: 'https://accounts.google.com', azp: CLIENT_ID, aud: 'other', iat: nowSec, exp: nowSec + 3600, email: 'x@school.test', hd: null }, 'claims override, null kept so tokeninfo leaves it out');
  const info = JSON.parse(mock.globals.UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + mock.idToken({ email: 'pat@school.test' }), { muteHttpExceptions: true }).getContentText());
  assert.deepEqual([info.exp, info.iat, info.aud], [String(nowSec + 3600), String(nowSec), CLIENT_ID], 'tokeninfo answers numbers as text, as Google does');
  const notJson = `${parts[0]}.${Buffer.from('not json').toString('base64url')}.demo`;
  assert.equal(mock.globals.UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + notJson, { muteHttpExceptions: true }).getResponseCode(), 400);
  assert.equal(mock.globals.UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + parts.slice(0, 2).join('.') + '.signed', { muteHttpExceptions: true }).getResponseCode(), 400, 'only made-up tokens');
});

test('stand-in: flush, requireAllScopes and AuthMode exist and do nothing', () => {
  const { SpreadsheetApp, ScriptApp } = Mock.create({}).globals;
  assert.equal(SpreadsheetApp.flush(), undefined);
  assert.equal(ScriptApp.AuthMode.FULL, 'FULL');
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  assert.throws(() => ScriptApp.requireAllScopes('everything'));
});

test('stand-in: snapshot and restore round-trip Dates and every kind of state', () => {
  const mock = Mock.create({});
  const G = mock.globals;
  const ss = G.SpreadsheetApp.create('Round trip');
  const sh = ss.getSheets()[0];
  const when = new Date('2026-12-15T07:30:00.123Z');
  sh.appendRow(['Name', when, '=A1', true, 7.5, "'=text"]);
  sh.getRange('G1').insertCheckboxes();
  sh.getRange('B:B').setNumberFormat('h:mm am/pm');
  sh.setConditionalFormatRules([G.SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$A1="x"').setBackground('#fff').setRanges([sh.getRange('A1:G')]).build()]);
  sh.setFrozenRows(1);
  G.PropertiesService.getScriptProperties().setProperty('SESSION_SECRET', 's3');
  G.ScriptApp.newTrigger('closeOut').timeBased().everyHours(1).create();
  G.DriveApp.createFolder('OnTime').addEditor('dean@school.test');
  const json = JSON.stringify(mock.snapshot());
  assert.ok(json.includes('{"$date":"2026-12-15T07:30:00.123Z"}'), 'Dates are stored as {"$date": iso}');
  const copy = Mock.create({});
  copy.restore(JSON.parse(json));
  const back = copy.globals.SpreadsheetApp.openById(ss.getId()).getSheets()[0];
  const v = back.getRange('B1').getValue();
  assert.equal(Object.prototype.toString.call(v), '[object Date]');
  assert.equal(v.getTime(), when.getTime());
  assert.deepEqual(copy.values(ss.getId(), 'Sheet1'), mock.values(ss.getId(), 'Sheet1'));
  assert.deepEqual(copy.formats(ss.getId(), 'Sheet1'), mock.formats(ss.getId(), 'Sheet1'));
  assert.deepEqual(copy.checkboxes(ss.getId(), 'Sheet1'), ['G1']);
  assert.deepEqual(copy.conditionalRules(ss.getId(), 'Sheet1'), mock.conditionalRules(ss.getId(), 'Sheet1'));
  assert.deepEqual(copy.sheetInfo(ss.getId(), 'Sheet1'), mock.sheetInfo(ss.getId(), 'Sheet1'));
  assert.deepEqual(copy.properties(), { SESSION_SECRET: 's3' });
  assert.deepEqual(copy.triggers(), [{ handler: 'closeOut', everyHours: 1 }]);
  assert.deepEqual(copy.snapshot(), mock.snapshot());
  // The restored copy is independent of the original.
  back.getRange('A1').setValue('Changed');
  assert.equal(mock.values(ss.getId(), 'Sheet1')[0][0], 'Name');
  copy.restore(json);
  assert.equal(copy.values(ss.getId(), 'Sheet1')[0][0], 'Name', 'restore also takes the JSON text');
});

test('stand-in: values and Dates from another realm go in and come back as Dates and arrays', () => {
  const sh = Mock.create({}).globals.SpreadsheetApp.create('Realms').getSheets()[0];
  const other = vm.runInNewContext('[[new Date("2026-12-15T07:30:00Z"), "x", 1, false]]');
  sh.getRange('A1:D1').setValues(other);
  const got = sh.getRange('A1:D1').getValues();
  assert.ok(Array.isArray(got) && Array.isArray(got[0]));
  assert.equal(Object.prototype.toString.call(got[0][0]), '[object Date]');
  assert.equal(got[0][0].getTime(), Date.parse('2026-12-15T07:30:00Z'));
  assert.deepEqual(got[0].slice(1), ['x', 1, false]);
  // Rules and ranges handed over in another realm's arrays come back as this realm's arrays.
  const mock = Mock.create({});
  const S = mock.globals.SpreadsheetApp;
  const ss = S.create('Realms');
  const s1 = ss.getSheets()[0];
  const make = vm.runInNewContext('(S, sh) => [S.newConditionalFormatRule().whenFormulaSatisfied("=$A1=1").setBackground("#fff").setRanges([sh.getRange("A1:B2")]).build()]');
  s1.setConditionalFormatRules(make(S, s1));
  const rules = mock.conditionalRules(ss.getId(), 'Sheet1');
  assert.equal(Object.getPrototypeOf(rules), Array.prototype);
  assert.equal(Object.getPrototypeOf(rules[0].ranges), Array.prototype);
  assert.deepEqual(rules, [{ formula: '=$A1=1', background: '#fff', fontColor: null, ranges: ['A1:B2'] }]);
});

test('stand-in: as a browser script it defines only OnTimeGoogleMock', () => {
  const ctx = vm.createContext({});
  const before = new Set(Object.getOwnPropertyNames(ctx));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dev', 'google-mock.js'), 'utf8'), ctx);
  assert.deepEqual(Object.getOwnPropertyNames(ctx).filter(k => !before.has(k)), ['OnTimeGoogleMock']);
  const mock = ctx.OnTimeGoogleMock.create({});
  assert.match(mock.globals.Utilities.getUuid(), /^[0-9a-f-]{36}$/, 'works without Web Crypto too');
  const target = {};
  mock.install(target);
  assert.deepEqual(Object.keys(target).sort(), ['CacheService', 'ContentService', 'DriveApp', 'LockService', 'PropertiesService', 'ScriptApp', 'Session', 'SpreadsheetApp', 'UrlFetchApp', 'Utilities']);
});

// ------------------------------------------------------------------------------------------------
// Rules for the code (§4.1)

t('Code.js loads with no Google calls; only the five public functions lack a trailing _', () => {
  const ctx = vm.createContext({ console: { log() {}, error() {}, info() {}, warn() {} } });
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), ctx, { filename: 'Code.js' });   // throws if it touches a service
  const fns = Object.getOwnPropertyNames(ctx).filter(k => typeof ctx[k] === 'function' && k !== 'console');
  const pub = fns.filter(k => !k.endsWith('_')).sort();
  assert.deepEqual(pub, ['closeOut', 'doGet', 'doPost', 'setup', 'shareWithAdmins']);
  assert.ok(fns.includes('now_') && fns.includes('resultFor_'), 'now_ and resultFor_ are top-level functions');
  const vars = Object.getOwnPropertyNames(ctx).filter(k => typeof ctx[k] !== 'function' && k !== 'console');
  assert.deepEqual(vars, [], 'no var or implicit globals at the top level');
});

t('Code.js takes the time only from now_ and never uses instanceof Date or Array', () => {
  const src = fs.readFileSync(CODE_PATH, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  assert.equal((src.match(/new\s+Date\s*\(\s*\)/g) || []).length, 1, 'new Date() appears once, in now_');
  assert.match(src, /function\s+now_\s*\(\s*\)\s*\{\s*return\s+new\s+Date\s*\(\s*\)\s*;?\s*\}/);
  assert.doesNotMatch(src, /Date\.now\s*\(/);
  assert.doesNotMatch(src, /instanceof\s+(Date|Array)\b/);
});

// ------------------------------------------------------------------------------------------------
// doGet and doPost basics

t('doGet answers a JSON health check', () => {
  const b = loadBackend();
  const output = b.run('doGet', { parameter: {}, parameters: {}, queryString: '' });
  assert.equal(output.getMimeType(), b.mock.globals.ContentService.MimeType.JSON);
  const json = JSON.parse(output.getContent());
  assert.equal(json.ok, true);
  assert.equal(json.app, 'OnTime');
  assert.equal(json.version, '0.3.0');
});

t('doPost answers JSON, and bad-request for bodies it cannot read or actions it does not know', () => {
  const b = loadBackend();
  const raw = b.postRaw({ action: 'nope' });
  assert.equal(raw.output.getMimeType(), b.mock.globals.ContentService.MimeType.JSON);
  fails(raw.json, 'bad-request');
  fails(b.post('this is not JSON'), 'bad-request');
  fails(b.post(''), 'bad-request');
  fails(b.post('[1,2]'), 'bad-request');
  fails(b.post({}), 'bad-request');
  // No body at all: still a JSON error, never a thrown exception.
  for (const e of [{}, undefined]) {
    const r = JSON.parse(b.run('doPost', e).getContent());
    assert.equal(r.ok, false);
    assert.ok(['bad-request', 'server'].includes(r.code), JSON.stringify(r));
  }
});

// ------------------------------------------------------------------------------------------------
// setup()

t('setup makes the OnTime folder, its Classes folder and the admin sheet with its four tabs', () => {
  const b = loadBackend();
  const p = b.mock.properties();
  for (const k of ['FOLDER_ID', 'CLASSES_FOLDER_ID', 'ADMIN_SHEET_ID', 'SESSION_SECRET']) assert.ok(p[k], `${k} is set`);
  assert.ok(p.SESSION_SECRET.length >= 32, 'the session secret is long');
  const folder = b.mock.driveItem(p.FOLDER_ID), classes = b.mock.driveItem(p.CLASSES_FOLDER_ID), item = b.mock.driveItem(p.ADMIN_SHEET_ID);
  assert.deepEqual([folder.kind, folder.name], ['folder', 'OnTime']);
  assert.deepEqual([classes.kind, classes.name, classes.parentId], ['folder', 'Classes', p.FOLDER_ID]);
  assert.deepEqual([item.kind, item.name, item.parentId], ['spreadsheet', 'OnTime Admin', p.FOLDER_ID]);
  const admin = b.mock.spreadsheetByName('OnTime Admin');
  assert.equal(admin.timeZone, 'Asia/Kuwait');
  assert.equal(admin.recalculationInterval, 'MINUTE');
  assert.deepEqual(b.mock.sheetNames(admin.id), ['Signed out now', 'Classrooms', 'Admins', 'Settings']);
  for (const [name, headers] of [['Signed out now', HEADERS.signedOut], ['Classrooms', HEADERS.classrooms], ['Admins', HEADERS.admins], ['Settings', ['Setting', 'Value', 'In use']]]) {
    assert.deepEqual(rows(b, admin.id, name)[0], headers, `${name} headers`);
    assert.equal(cell(b, admin.id, name, 'A1').fontWeight, 'bold', `${name} header is bold`);
    assert.equal(b.mock.sheetInfo(admin.id, name).frozenRows, 1, `${name} header is frozen`);
  }
  assert.deepEqual(rows(b, admin.id, 'Signed out now').length, 1, 'nobody is out yet');
  assert.deepEqual(rows(b, admin.id, 'Classrooms').length, 1, 'no classes yet');
  assert.deepEqual(dataRows(b, admin.id, 'Admins'), [['admin@school.test', 'Added by setup']]);
  const settings = rows(b, admin.id, 'Settings');
  assert.deepEqual(settings.slice(1, 4).map(r => r.slice(0, 3)), [['Late after (minutes)', 7, IN_USE('B2', 7)], ['Very late after (minutes)', 14, IN_USE('B3', 14)], ['Close-out time', '17:00', '']]);
  assert.equal(cell(b, admin.id, 'Settings', 'B4').numberFormat, '@', 'the close-out time is plain text');
  assert.equal(settings[5][0], SETTINGS_NOTE);
  const rules = b.mock.conditionalRules(admin.id, 'Signed out now');
  const very = rules.find(r => r.formula === '=$H2="Very late"'), late = rules.find(r => r.formula === '=$H2="Late"');
  assert.ok(very && late, `Signed out now has Late and Very late rules: ${JSON.stringify(rules)}`);
  assert.deepEqual([very.background, very.fontColor, late.background, late.fontColor], [COLOUR.veryFill, COLOUR.veryText, COLOUR.lateFill, COLOUR.lateText]);
  for (const r of [very, late]) assert.match(r.ranges[0], /^A2:K\d*$/);
  assert.deepEqual(b.mock.triggers(), [{ handler: 'closeOut', everyHours: 1 }]);
  assert.deepEqual(b.mock.sharedWith(p.FOLDER_ID), [{ email: 'admin@school.test', role: 'editor' }]);
  const logged = b.logs.all.join('\n');
  assert.ok(logged.includes(adminUrl(b)) || logged.includes(adminId(b)), 'setup logs the admin sheet address');
});

t('setup run again keeps everything, adds new admins once and leaves a single closeOut trigger', () => {
  const b = loadBackend();
  const before = b.mock.properties();
  const token = teacher(b);
  const { cls } = newClass(b, token);
  tab(b, adminId(b), 'Admins').appendRow(['dean@school.test', 'Added by hand']);
  const { ScriptApp, PropertiesService } = b.mock.globals;
  ScriptApp.newTrigger('closeOut').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('somethingElse').timeBased().everyHours(6).create();
  PropertiesService.getScriptProperties().setProperty('INITIAL_ADMINS', ' Admin@School.test,second@school.test  third@school.test ');
  b.run('setup');
  const after = b.mock.properties();
  for (const k of ['FOLDER_ID', 'CLASSES_FOLDER_ID', 'ADMIN_SHEET_ID', 'SESSION_SECRET']) assert.equal(after[k], before[k], `${k} is kept`);
  assert.equal(b.mock.spreadsheets().filter(s => s.name === 'OnTime Admin').length, 1);
  assert.deepEqual(dataRows(b, adminId(b), 'Admins').map(r => r[0]), ['admin@school.test', 'dean@school.test', 'second@school.test', 'third@school.test']);
  const trig = b.mock.triggers();
  assert.equal(trig.filter(x => x.handler === 'closeOut').length, 1);
  assert.deepEqual(trig.find(x => x.handler === 'closeOut'), { handler: 'closeOut', everyHours: 1 });
  assert.equal(trig.filter(x => x.handler === 'somethingElse').length, 1, "other triggers aren't touched");
  const me = ok(b, call(b, token, 'me'));
  assert.deepEqual(me.classes, [cls], 'classes and sessions survive');
  assert.deepEqual(b.mock.sharedWith(after.FOLDER_ID).map(s => s.email).sort(), ['admin@school.test', 'dean@school.test', 'second@school.test', 'third@school.test']);
});

t("setup makes a new admin sheet when ADMIN_SHEET_ID doesn't open", () => {
  const b = loadBackend({ properties: { ...DEFAULT_PROPERTIES, ADMIN_SHEET_ID: 'no-such-sheet' } });
  const id = adminId(b);
  assert.notEqual(id, 'no-such-sheet');
  assert.deepEqual(b.mock.sheetNames(id), ['Signed out now', 'Classrooms', 'Admins', 'Settings']);
});

t('setup shares the folder with each admin except the script owner, and carries on when sharing fails', () => {
  const b = loadBackend({ runSetup: false, properties: { ...DEFAULT_PROPERTIES, INITIAL_ADMINS: 'Owner@School.test admin@school.test, blocked@example.com' } });
  b.mock.failSharing(e => e === 'blocked@example.com');
  b.run('setup');
  assert.deepEqual(b.mock.sharedWith(b.mock.properties().FOLDER_ID), [{ email: 'admin@school.test', role: 'editor' }]);
  assert.deepEqual(dataRows(b, adminId(b), 'Admins').map(r => r[0]), ['owner@school.test', 'admin@school.test', 'blocked@example.com']);
  assert.ok(b.logs.all.some(l => l.includes('blocked@example.com')), 'the failed share is logged');
  b.mock.failSharing(null);
  b.run('shareWithAdmins');
  assert.deepEqual(b.mock.sharedWith(b.mock.properties().FOLDER_ID).map(s => s.email).sort(), ['admin@school.test', 'blocked@example.com']);
});

t('without GOOGLE_CLIENT_ID, setup says so and sign-in answers server', () => {
  const b = loadBackend({ properties: { ALLOWED_DOMAIN: 'school.test', INITIAL_ADMINS: 'admin@school.test' } });
  assert.ok(b.logs.all.join('\n').includes('GOOGLE_CLIENT_ID'), 'setup lists what is still missing');
  fails(b.post({ action: 'session', idToken: b.idToken({ email: 'pat@school.test' }) }), 'server', MSG.noClient);
});

// ------------------------------------------------------------------------------------------------
// Sign-in (§4.5)

t('session: a good Google sign-in gets a 12-hour session, the user, their classes and the thresholds', () => {
  const b = loadBackend();
  const r = ok(b, b.post({ action: 'session', idToken: b.idToken({ email: 'Pat.Teacher@School.TEST', name: 'Pat Teacher' }) }));
  assert.deepEqual(keys(r.session), ['expiresAt', 'token']);
  assert.equal(typeof r.session.token, 'string');
  assert.equal(r.session.expiresAt, b.now() + 12 * HOUR);
  assert.deepEqual(r.user, { email: 'pat.teacher@school.test', name: 'Pat Teacher', isAdmin: false, canCreateClasses: false });
  assert.deepEqual(r.classes, []);
  assert.deepEqual(r.thresholds, { lateMinutes: 7, veryLateMinutes: 14 });
  assert.equal('adminSheetUrl' in r, false, 'only admins get the admin sheet link');
  const me = ok(b, call(b, r.session.token, 'me'));
  assert.deepEqual(me.user, r.user);
  assert.deepEqual(me.thresholds, r.thresholds);
});

t('session: the name falls back to the email; admins get isAdmin and the admin sheet link', () => {
  const b = loadBackend();
  assert.equal(b.signIn('sam.lee@school.test').answer.user.name, 'sam.lee');
  const a = ok(b, b.signIn('Admin@School.test', 'Dana Admin').answer);
  assert.deepEqual(a.user, { email: 'admin@school.test', name: 'Dana Admin', isAdmin: true, canCreateClasses: true });
  assert.equal(a.adminSheetUrl, adminUrl(b));
  assert.equal(ok(b, call(b, a.session.token, 'me')).adminSheetUrl, adminUrl(b));
});

t("session: tokens Google doesn't vouch for get auth", () => {
  const b = loadBackend();
  const nowSec = b.now() / 1000;
  const signIn = claims => b.post({ action: 'session', idToken: b.idToken(claims) });
  const pat = { email: 'pat@school.test', name: 'Pat' };
  const authFails = (r, what) => { fails(r, 'auth'); assert.ok([MSG.google, MSG.domain].includes(r.error), `${what}: plain message, got "${r.error}"`); };
  authFails(signIn({ ...pat, aud: 'someone-else.apps.googleusercontent.com' }), 'wrong client');
  authFails(signIn({ ...pat, iss: 'https://evil.example.com' }), 'wrong issuer');
  authFails(signIn({ ...pat, email_verified: 'false' }), 'unverified');
  authFails(signIn({ ...pat, email_verified: false }), 'unverified (boolean)');
  authFails(signIn({ ...pat, email_verified: null }), 'no email_verified');
  authFails(signIn({ ...pat, exp: String(nowSec - 60) }), 'expired');
  authFails(signIn({ ...pat, exp: String(nowSec) }), 'expiring this very second');
  authFails(signIn({ name: 'No Email' }), 'no email');
  authFails(b.post({ action: 'session', idToken: 'garbage' }), 'garbage');
  authFails(b.post({ action: 'session', idToken: '' }), 'empty');
  const missing = b.post({ action: 'session' });
  assert.ok(['auth', 'bad-request'].includes(missing.code), `no idToken: ${JSON.stringify(missing)}`);
  ok(b, signIn({ ...pat, iss: 'accounts.google.com' }));
  ok(b, signIn({ ...pat, email_verified: true }));
  ok(b, signIn({ ...pat, exp: String(nowSec + 1) }));
});

t("session: tokeninfo errors and answers that aren't JSON get auth", () => {
  for (const answer of [{ status: 500, body: 'oops' }, { status: 200, body: '<html>not json</html>' }, { status: 200, body: '[]' }]) {
    const b = loadBackend({ tokeninfo: () => answer });
    const r = fails(b.post({ action: 'session', idToken: b.idToken({ email: 'pat@school.test' }) }), 'auth');
    assert.ok([MSG.google, MSG.domain].includes(r.error), JSON.stringify(answer));
  }
});

t('session: a token that is plainly not a Google sign-in for OnTime is refused without asking Google', () => {
  let asked = 0;
  const b = loadBackend({ tokeninfo: (tok, dflt) => { asked++; return dflt(tok); } });
  const nowSec = b.now() / 1000;
  const pat = { email: 'pat@school.test', name: 'Pat' };
  const header = Mock.makeIdToken({}).split('.')[0];
  const junk = [
    'garbage', 'a.b', 'a.b.c.d', 'a.b.', '.b.c', 'a+b.c.d', `${header}.${Buffer.from('not json').toString('base64url')}.demo`,
    `${header}.${Buffer.from('[1]').toString('base64url')}.demo`,
    b.idToken({ ...pat, aud: 'someone-else.apps.googleusercontent.com' }),
    b.idToken({ ...pat, aud: null }),
    b.idToken({ ...pat, iss: 'https://evil.example.com' }),
    b.idToken({ ...pat, exp: nowSec - 1 }),
    b.idToken({ ...pat, exp: 'never' }),
  ];
  for (const idToken of junk) fails(b.post({ action: 'session', idToken }), 'auth', MSG.google);
  assert.equal(asked, 0, 'not one of the day\'s URL fetches spent');
  ok(b, b.post({ action: 'session', idToken: b.idToken(pat) }));
  assert.equal(asked, 1, 'a token that looks right is still checked with Google');
  // Claims can be written by anyone: Google's answer decides.
  fails(loadBackend({ tokeninfo: () => ({ status: 400, body: { error: 'invalid_token' } }) }).signIn('pat@school.test').answer, 'auth', MSG.google);
});

t("session: a permission left unticked at setup says so, instead of \"couldn't reach Google\"", () => {
  const b = loadBackend();
  b.mock.globals.UrlFetchApp.fetch = () => { throw new Error('You do not have permission to call UrlFetchApp.fetch. Required permissions: https://www.googleapis.com/auth/script.external_request'); };
  const r = fails(b.signIn('pat@school.test').answer, 'server');
  assert.match(r.error, /run setup in the script editor and allow every permission/);
  b.mock.globals.UrlFetchApp.fetch = () => { throw new Error('Address unavailable: https://oauth2.googleapis.com'); };
  fails(b.signIn('pat@school.test').answer, 'server', "OnTime couldn't reach Google to check the sign-in. Try again.");
});

t('setup asks Google again for any permission left out, before it makes anything', () => {
  const b = loadBackend({ runSetup: false });
  const calls = [];
  const S = b.mock.globals.ScriptApp;
  S.requireAllScopes = mode => { calls.push([mode, b.mock.properties().FOLDER_ID || null]); };
  b.run('setup');
  assert.deepEqual(calls, [['FULL', null]]);
});

t('session: ALLOWED_DOMAIN needs hd to match (any case) or the email to end in @domain', () => {
  const b = loadBackend();
  const signIn = claims => b.post({ action: 'session', idToken: b.idToken(claims) });
  for (const claims of [
    { email: 'pat@other.test' },
    { email: 'pat@notschool.test' },
    { email: 'pat@school.test.other.test' },
    { email: 'pat@other.test', hd: 'other.test' },
    { email: 'pat@gmail.com' },
  ]) {
    const r = fails(signIn(claims), 'auth');
    assert.ok([MSG.domain, MSG.google].includes(r.error), JSON.stringify(claims));
  }
  ok(b, signIn({ email: 'pat@school.test', hd: null }));
  ok(b, signIn({ email: 'pat@school.test', hd: 'SCHOOL.TEST' }));
  ok(b, signIn({ email: 'PAT@SCHOOL.TEST' }));
  const open = loadBackend({ properties: { ...DEFAULT_PROPERTIES, ALLOWED_DOMAIN: undefined } });
  ok(open, open.post({ action: 'session', idToken: open.idToken({ email: 'someone@example.com' }) }));
});

t('session tokens: the payload and signature follow §4.5 and are checked on every request', () => {
  const b = loadBackend();
  const token = teacher(b);
  const U = b.mock.globals.Utilities;
  const dot = token.lastIndexOf('.');
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  const claims = JSON.parse(U.newBlob(U.base64DecodeWebSafe(payload)).getDataAsString());
  assert.deepEqual(claims, { e: 'pat.teacher@school.test', n: 'Pat Teacher', x: b.now() + 12 * HOUR });
  const secret = b.mock.properties().SESSION_SECRET;
  const sign = (p, key) => `${p}.${U.base64EncodeWebSafe(U.computeHmacSha256Signature(p, key))}`;
  assert.equal(sign(payload, secret), token, 'token = payload + "." + base64(HMAC-SHA256(payload, SESSION_SECRET))');
  // Someone else's email with the teacher's signature, or a signature from another secret.
  const evil = U.base64EncodeWebSafe(JSON.stringify({ e: 'admin@school.test', n: 'Admin', x: claims.x }));
  fails(call(b, `${evil}.${sig}`, 'getOut'), 'auth', MSG.session);
  fails(call(b, sign(evil, 'not-the-secret'), 'getOut'), 'auth', MSG.session);
  ok(b, call(b, sign(evil, secret), 'getOut'));   // only the real secret makes a session
  // Garbage.
  for (const bad of ['', 'garbage', '.', 'a.b', '..', `${payload}.`, `.${sig}`, `${token}x`, `${payload}.${sig.slice(1)}`, token.toUpperCase(), 'x'.repeat(5000), `${token}.${sig}`]) {
    fails(call(b, bad, 'me'), 'auth', MSG.session);
  }
  fails(b.post({ action: 'me' }), 'auth');
  fails(b.post({ action: 'me', session: 42 }), 'auth');
  // Signed with the real secret, but not a session payload.
  for (const p of [U.base64EncodeWebSafe('not json'), U.base64EncodeWebSafe('[]'), U.base64EncodeWebSafe(JSON.stringify({ e: 'pat.teacher@school.test', n: 'Pat' }))]) {
    fails(call(b, sign(p, secret), 'me'), 'auth', MSG.session);
  }
});

t('session tokens run out after 12 hours', () => {
  const b = loadBackend();
  const t0 = b.now();
  const token = teacher(b);
  b.setNow(t0 + 12 * HOUR - 1);
  ok(b, call(b, token, 'me'));
  b.setNow(t0 + 12 * HOUR);
  fails(call(b, token, 'me'), 'auth', MSG.session);
  b.setNow(t0 + 13 * HOUR);
  fails(call(b, token, 'getClass', { classId: 'anything' }), 'auth', MSG.session);
});

// ------------------------------------------------------------------------------------------------
// Password sign-in, for a device that isn't signed in to the school's Google account

const PW = {
  wrong: "That email and password don't match. If you don't have an OnTime password, ask an OnTime admin for one, or sign in with Google.",
  off: "Password sign-in isn't turned on for OnTime. Sign in with Google.",
  changed: 'Your OnTime password was changed or removed. Sign in again.',
  noSheet: "OnTime can't open its staff sheet. Sign in with Google, or ask an OnTime admin to run setup.",
  locked: n => `Too many wrong passwords for this email. Try again in ${n} ${n === 1 ? 'minute' : 'minutes'}, or sign in with Google.`,
};
const DAY = 24 * HOUR;
const pwSignIn = (b, email, password, fields) => b.post(Object.assign({ action: 'passwordSession', email, password }, fields || {}));
function pwTeacher(b, email = 'pat.teacher@school.test', password = 'correct horse 42', fields) {
  const r = ok(b, pwSignIn(b, email, password, fields));
  return r.session.token;
}
// A fresh script whose Staff sheet gives Pat a password.
function pwWorld(opts) {
  const b = loadBackend(opts);
  addStaff(b, [['pat.teacher@school.test', 'correct horse 42', 'Pat Teacher', 'Phone']]);
  return b;
}

t('setup makes the Staff sheet in a private folder of its own, outside the shared OnTime folder, shared with no one', () => {
  const b = loadBackend();
  const id = staffId(b);
  assert.ok(id, 'STAFF_SHEET_ID is set');
  const privateId = b.mock.properties().PRIVATE_FOLDER_ID;
  assert.ok(privateId, 'PRIVATE_FOLDER_ID is set');
  const folder = b.mock.driveItem(privateId);
  assert.deepEqual([folder.kind, folder.name, folder.parentId], ['folder', 'OnTime (private)', null], 'a folder in My Drive');
  const item = b.mock.driveItem(id);
  assert.deepEqual([item.kind, item.name], ['spreadsheet', 'OnTime Staff (keep private)']);
  assert.equal(item.parentId, privateId, 'in the private folder');
  assert.notEqual(item.parentId, b.mock.properties().FOLDER_ID, 'not in the OnTime folder, which every admin can open');
  assert.deepEqual(b.mock.sharedWith(id), [], 'shared with no one');
  assert.deepEqual(b.mock.sharedWith(privateId), [], 'nor is its folder');
  b.run('shareWithAdmins');
  assert.deepEqual([b.mock.sharedWith(privateId), b.mock.sharedWith(id)], [[], []], 'sharing with admins leaves both alone');
  assert.deepEqual(b.mock.sheetNames(id), ['Staff']);
  assert.deepEqual(rows(b, id, 'Staff')[0].slice(0, 4), ['Email', 'Password (optional)', 'Name', 'Note']);
  assert.equal(cell(b, id, 'Staff', 'A1').fontWeight, 'bold');
  assert.equal(b.mock.sheetInfo(id, 'Staff').frozenRows, 1);
  assert.equal(cell(b, id, 'Staff', 'B2').numberFormat, '@', 'passwords are plain text, so leading zeros stay');
  assert.match(cell(b, id, 'Staff', 'F1').value, /Keep this sheet private/);
  assert.equal(b.mock.spreadsheetByName('OnTime Staff (keep private)').timeZone, 'Asia/Kuwait');
  const logged = b.logs.all.join('\n');
  assert.ok(logged.includes(`https://docs.google.com/spreadsheets/d/${id}/edit`), 'setup logs where the sheet is');
  assert.ok(logged.includes(folder.url), 'and its folder');
  assert.ok(logged.includes('The staff list is empty, so only admins can set up classes.'), 'that no one is on it yet');
  assert.ok(logged.includes('Password sign-in is off'), 'and that no one has a password yet');
  // Running setup again keeps it and what's in it; one that won't open is made again, empty.
  addStaff(b, [['pat.teacher@school.test', 'correct horse 42']]);
  b.run('setup');
  assert.equal(staffId(b), id);
  assert.equal(b.mock.properties().PRIVATE_FOLDER_ID, privateId);
  assert.equal(dataRows(b, id, 'Staff').length, 1);
  assert.equal(b.mock.spreadsheets().filter(s => s.name === 'OnTime Staff (keep private)').length, 1);
  // Moved out of its folder (into the shared OnTime folder, say): setup puts it back.
  b.mock.globals.DriveApp.getFileById(id).moveTo(b.mock.globals.DriveApp.getFolderById(b.mock.properties().FOLDER_ID));
  b.run('setup');
  assert.equal(b.mock.driveItem(id).parentId, privateId);
  // A sheet that won't open is made again, empty, in the same folder; a folder that won't open, made again.
  const store = b.mock.globals.PropertiesService.getScriptProperties();
  store.setProperty('STAFF_SHEET_ID', 'gone');
  b.run('setup');
  assert.notEqual(staffId(b), 'gone');
  assert.deepEqual(dataRows(b, staffId(b), 'Staff'), []);
  assert.equal(b.mock.driveItem(staffId(b)).parentId, privateId);
  store.setProperty('PRIVATE_FOLDER_ID', 'gone');
  b.run('setup');
  const again = b.mock.properties().PRIVATE_FOLDER_ID;
  assert.notEqual(again, 'gone');
  assert.equal(b.mock.driveItem(staffId(b)).parentId, again);
});

t("setup reports who is on the staff list, who has a password, and which rows don't work", () => {
  const b = loadBackend();
  addStaff(b, [
    ['pat.teacher@school.test', 'correct horse 42'],
    ['sam.lee@school.test', 12345678],                        // a number cell still works
    ['Not an email', 'long enough password'],
    ['someone@example.com', 'long enough password'],          // outside ALLOWED_DOMAIN
    ['short@school.test', 'short'],                           // staff, but the password doesn't work
    ['blank@school.test', ''],                                // staff, Google sign-in only
    ['PAT.teacher@school.test', 'a second password'],         // the first row for an email counts
    ['', ''],
  ]);
  b.logs.all.length = 0;
  b.run('setup');
  const line = b.logs.all.find(l => l.startsWith('Staff list'));
  assert.equal(line, 'Staff list: 4 staff members and the admins can set up classes. Password sign-in: 2 have a password. ' +
    "These rows don't work: 1 without a valid email; 1 with an email outside ALLOWED_DOMAIN; 1 repeating an email above " +
    "it (only the first row counts); 1 with a password shorter than 8 characters (still staff, but that password doesn't work).");
  ok(b, pwSignIn(b, 'sam.lee@school.test', '12345678'));
  fails(pwSignIn(b, 'pat.teacher@school.test', 'a second password'), 'auth', PW.wrong);
  fails(pwSignIn(b, 'someone@example.com', 'long enough password'), 'auth', PW.wrong);
  fails(pwSignIn(b, 'short@school.test', 'short'), 'auth', PW.wrong);
  // Staff with no working password still sign in with Google and set up classes.
  for (const email of ['short@school.test', 'blank@school.test']) {
    const token = teacher(b, email, 'Someone', { staff: false });
    assert.equal(ok(b, call(b, token, 'me')).user.canCreateClasses, true, email);
  }
});

t('passwordSession: the right password gets a 12-hour session like a Google sign-in, the name from the sheet', () => {
  const b = pwWorld();
  addStaff(b, [['Sam.Lee@School.test', '  spaces around  ']]);
  const r = ok(b, pwSignIn(b, '  Pat.Teacher@SCHOOL.test ', 'correct horse 42'));
  assert.deepEqual(keys(r.session), ['expiresAt', 'token']);
  assert.equal(r.session.expiresAt, b.now() + 12 * HOUR);
  assert.deepEqual(r.user, { email: 'pat.teacher@school.test', name: 'Pat Teacher', isAdmin: false, canCreateClasses: true });
  assert.deepEqual(r.classes, []);
  assert.deepEqual(r.thresholds, { lateMinutes: 7, veryLateMinutes: 14 });
  assert.deepEqual(ok(b, call(b, r.session.token, 'me')).user, r.user);
  // No Name: the email's first part. Spaces around a password, typed or in the sheet, don't count.
  const sam = ok(b, pwSignIn(b, 'sam.lee@school.test', 'spaces around '));
  assert.equal(sam.user.name, 'sam.lee');
  // An admin signing in with a password is still an admin.
  addStaff(b, [['admin@school.test', 'admin password 1', 'Dana Admin']]);
  const a = ok(b, pwSignIn(b, 'admin@school.test', 'admin password 1'));
  assert.equal(a.user.isAdmin, true);
  ok(b, call(b, a.session.token, 'getOut'));
  // Nothing is ever asked of Google.
  assert.ok(!b.logs.all.some(l => /tokeninfo/.test(l)));
});

t('passwordSession with remember: true lasts 30 days; anything else, 12 hours', () => {
  const b = pwWorld();
  const t0 = b.now();
  const kept = ok(b, pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42', { remember: true }));
  assert.equal(kept.session.expiresAt, t0 + 30 * DAY);
  for (const remember of [false, 'yes', 1]) {
    assert.equal(ok(b, pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42', { remember })).session.expiresAt, t0 + 12 * HOUR);
  }
  b.setNow(t0 + 29 * DAY);
  ok(b, call(b, kept.session.token, 'me'));
  b.setNow(t0 + 30 * DAY);
  fails(call(b, kept.session.token, 'me'), 'auth', MSG.session);
});

t('passwordSession: a wrong password and an unknown email answer alike; malformed requests too', () => {
  const b = pwWorld();
  fails(pwSignIn(b, 'pat.teacher@school.test', 'Correct horse 42'), 'auth', PW.wrong);
  fails(pwSignIn(b, 'nobody@school.test', 'correct horse 42'), 'auth', PW.wrong);
  for (const [email, password] of [['', 'correct horse 42'], ['not an email', 'x'], ['pat.teacher@school.test', ''], ['pat.teacher@school.test', '   '],
    ['pat.teacher@school.test', 'x'.repeat(201)], [42, 'correct horse 42'], ['pat.teacher@school.test', 12345678], [undefined, undefined]]) {
    fails(pwSignIn(b, email, password), 'auth', PW.wrong);
  }
});

t('passwordSession: with no password in the sheet, or no Staff sheet at all, password sign-in is off', () => {
  const b = loadBackend();
  fails(pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'), 'auth', PW.off);
  const old = loadBackend({ runSetup: false });
  old.run('setup');
  old.mock.globals.PropertiesService.getScriptProperties().deleteProperty('STAFF_SHEET_ID');   // set up before passwords existed
  fails(pwSignIn(old, 'pat.teacher@school.test', 'correct horse 42'), 'auth', PW.off);
  ok(old, call(old, teacher(old), 'me'));   // Google sign-in is unaffected
});

t("passwordSession: a Staff sheet that won't open answers server and says so; Google sessions carry on", () => {
  const b = pwWorld();
  const google = teacher(b);
  const pw = pwTeacher(b);
  b.mock.globals.PropertiesService.getScriptProperties().setProperty('STAFF_SHEET_ID', 'deleted');
  fails(pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'), 'server', PW.noSheet);
  fails(call(b, pw, 'me'), 'server', PW.noSheet);   // retried, not signed out: it may be a passing Google error
  ok(b, call(b, google, 'me'));
  assert.ok(b.logs.error.some(l => l.includes('could not open the staff sheet')));
});

t('five wrong passwords lock that email for 10 minutes, the right one included; other emails are not affected', () => {
  const b = pwWorld();
  addStaff(b, [['sam.lee@school.test', 'sams password']]);
  const t0 = b.now();
  for (let i = 0; i < 4; i++) fails(pwSignIn(b, 'pat.teacher@school.test', `guess ${i}`), 'auth', PW.wrong);
  fails(pwSignIn(b, 'pat.teacher@school.test', 'guess 5'), 'locked', PW.locked(10));
  fails(pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'), 'locked', PW.locked(10));
  fails(pwSignIn(b, 'Pat.Teacher@school.test', 'correct horse 42'), 'locked', PW.locked(10));   // any case of the email
  ok(b, pwSignIn(b, 'sam.lee@school.test', 'sams password'));
  ok(b, call(b, teacher(b), 'me'));   // Google sign-in still works for Pat
  b.setNow(t0 + 9 * MIN + 30000);
  fails(pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'), 'locked', PW.locked(1));
  b.setNow(t0 + 10 * MIN);
  ok(b, pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'));
  // An email with no password locks the same way, so locking tells nothing either.
  for (let i = 0; i < 4; i++) fails(pwSignIn(b, 'nobody@school.test', `guess ${i}`), 'auth', PW.wrong);
  fails(pwSignIn(b, 'nobody@school.test', 'guess 5'), 'locked', PW.locked(10));
  // The cache holds no email address.
  assert.ok(b.mock.cacheKeys().length > 0);
  for (const k of b.mock.cacheKeys()) assert.doesNotMatch(k, /@|school\.test/);
  assert.equal(b.mock.lockHeld(), false);
});

t('wrong passwords are counted over 10 minutes; the right password starts the count again', () => {
  const b = pwWorld();
  const t0 = b.now();
  for (let i = 0; i < 4; i++) fails(pwSignIn(b, 'pat.teacher@school.test', `guess ${i}`), 'auth');
  b.setNow(t0 + 10 * MIN);
  for (let i = 0; i < 4; i++) fails(pwSignIn(b, 'pat.teacher@school.test', `again ${i}`), 'auth', PW.wrong);
  ok(b, pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'));
  for (let i = 0; i < 4; i++) fails(pwSignIn(b, 'pat.teacher@school.test', `more ${i}`), 'auth', PW.wrong);
});

t('when the script lock is taken, password sign-in answers busy and counts nothing', () => {
  const b = pwWorld();
  b.mock.setLockAvailable(false);
  fails(pwSignIn(b, 'pat.teacher@school.test', 'wrong'), 'busy');
  b.mock.setLockAvailable(true);
  assert.deepEqual(b.mock.cacheKeys(), []);
  ok(b, pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'));
});

t("changing or deleting a teacher's password ends their password sessions everywhere, and only those", () => {
  const b = pwWorld();
  addStaff(b, [['sam.lee@school.test', 'sams password']]);
  const phone = pwTeacher(b);
  const tablet = pwTeacher(b, undefined, undefined, { remember: true });
  const laptop = teacher(b);                       // Pat's Google sign-in
  const sam = pwTeacher(b, 'sam.lee@school.test', 'sams password');
  // A new Name or Note changes nothing.
  staffTab(b).getRange('C2:D2').setValues([['Ms. Teacher', 'New phone']]);
  ok(b, call(b, phone, 'me'));
  // A new password does.
  staffTab(b).getRange('B2').setValue('a brand new one');
  for (const token of [phone, tablet]) fails(call(b, token, 'me'), 'auth', PW.changed);
  fails(call(b, phone, 'getClass', { classId: 'anything' }), 'auth', PW.changed);
  ok(b, call(b, laptop, 'me'));
  ok(b, call(b, sam, 'me'));
  // Changing it back brings the old sessions back: the mark is of the password itself.
  staffTab(b).getRange('B2').setValue('correct horse 42');
  ok(b, call(b, phone, 'me'));
  // Deleting the row ends them too.
  staffTab(b).deleteRow(2);
  fails(call(b, phone, 'me'), 'auth', PW.changed);
  ok(b, call(b, sam, 'me'));
});

t('password sessions follow §4.5 with a password mark, and the mark is checked on every request', () => {
  const b = pwWorld();
  const token = pwTeacher(b);
  const U = b.mock.globals.Utilities;
  const payload = token.slice(0, token.lastIndexOf('.'));
  const claims = JSON.parse(U.newBlob(U.base64DecodeWebSafe(payload)).getDataAsString());
  assert.deepEqual(keys(claims), ['e', 'n', 'p', 'x']);
  assert.equal(claims.e, 'pat.teacher@school.test');
  assert.match(claims.p, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(!JSON.stringify(claims).includes('correct horse'), 'the token never holds the password');
  const secret = b.mock.properties().SESSION_SECRET;
  const sign = p => `${p}.${U.base64EncodeWebSafe(U.computeHmacSha256Signature(p, secret))}`;
  const forge = c => sign(U.base64EncodeWebSafe(JSON.stringify(c)));
  fails(call(b, forge({ ...claims, p: 'x'.repeat(22) }), 'me'), 'auth', PW.changed);
  for (const p of ['', 42, null, ['a']]) fails(call(b, forge({ ...claims, p }), 'me'), 'auth', MSG.session);
  // Another teacher's mark doesn't fit this teacher.
  addStaff(b, [['sam.lee@school.test', 'correct horse 42']]);
  fails(call(b, forge({ ...claims, e: 'sam.lee@school.test' }), 'me'), 'auth', PW.changed);
});

t('a teacher signed in with a password sets up a class and signs students out and in', () => {
  const b = pwWorld();
  const token = pwTeacher(b);
  const { cls, id } = newClass(b, token);
  assert.equal(cls.teacherEmail, 'pat.teacher@school.test');
  assert.deepEqual(b.mock.sharedWith(id), [{ email: 'pat.teacher@school.test', role: 'editor' }]);
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  const trip = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(3 * MIN);
  assert.equal(ok(b, back(b, token, cls, trip.eventId)).trip.result, 'On time');
  // The same classes as Pat's Google sign-in: classes belong to the email.
  assert.deepEqual(ok(b, call(b, teacher(b), 'me')).classes, [cls]);
});

// ------------------------------------------------------------------------------------------------
// me

t("me lists the teacher's own classes, newest first, and admins' classes too", () => {
  const b = loadBackend();
  const pat = teacher(b);
  const first = newClass(b, pat, { name: 'Period 1' }).cls;
  b.advance(MIN);
  const second = newClass(b, pat, { name: 'Period 2', room: '' }).cls;
  const kim = teacher(b, 'kim.other@school.test', 'Kim Other');
  const theirs = newClass(b, kim, { name: 'Biology', teacherName: 'Mr. Other' }).cls;
  const me = ok(b, call(b, pat, 'me'));
  assert.deepEqual(me.classes, [second, first]);
  assert.equal(me.classes[1].room, '204');
  assert.equal(me.classes[0].room, '');
  assert.deepEqual(ok(b, call(b, kim, 'me')).classes, [theirs]);
  const admin = ok(b, call(b, teacher(b, 'admin@school.test', 'Admin'), 'me'));
  assert.deepEqual([admin.user.isAdmin, admin.classes, admin.adminSheetUrl], [true, [], adminUrl(b)]);
});

// ------------------------------------------------------------------------------------------------
// Who may set up a class: the staff on the Staff sheet, and the admins

const NOT_STAFF = "Only staff on OnTime's staff list can set up classes. Ask an OnTime admin to add you to it.";
const CLASS = { name: 'Biology', room: '112', teacherName: 'Mr. Other', students: STUDENTS };

t('createClass: only staff on the Staff sheet and admins may set up classes; everyone may still sign in', () => {
  const b = loadBackend();
  const kim = teacher(b, 'kim.other@school.test', 'Kim Other', { staff: false });
  const me = ok(b, call(b, kim, 'me'));
  assert.deepEqual(me.user, { email: 'kim.other@school.test', name: 'Kim Other', isAdmin: false, canCreateClasses: false });
  fails(call(b, kim, 'createClass', CLASS), 'forbidden', NOT_STAFF);
  fails(call(b, kim, 'createClass', { ...CLASS, requestId: 'kim-attempt-1' }), 'forbidden', NOT_STAFF);
  assert.equal(b.mock.spreadsheets().length, 2, 'nothing made: only the admin sheet and the Staff sheet exist');
  assert.equal(dataRows(b, adminId(b), 'Classrooms').length, 0);
  // An admin needn't be on the list.
  const admin = teacher(b, 'admin@school.test', 'Dana Admin', { staff: false });
  assert.equal(ok(b, call(b, admin, 'me')).user.canCreateClasses, true);
  ok(b, call(b, admin, 'createClass', { ...CLASS, name: 'Study Hall' }));
  assert.equal(onStaff(b, 'admin@school.test'), false);
  // On the list, in any case and with no password: Kim may, from her next request, with no new sign-in.
  addStaff(b, [['  Kim.Other@School.TEST ', '', 'Ms. Kim', 'Biology']]);
  assert.equal(ok(b, call(b, kim, 'me')).user.canCreateClasses, true);
  const cls = ok(b, call(b, kim, 'createClass', CLASS)).class;
  // Taken off the list: no more new classes, but the ones she has keep working, Everyone out included.
  staffTab(b).deleteRow(2);
  assert.equal(ok(b, call(b, kim, 'me')).user.canCreateClasses, false);
  fails(call(b, kim, 'createClass', { ...CLASS, name: 'Chemistry' }), 'forbidden', NOT_STAFF);
  ok(b, call(b, kim, 'getClass', { classId: cls.classId }));
  ok(b, out(b, kim, cls, 'ann.able@school.test'));
  ok(b, call(b, kim, 'getOut'));
  // Someone with no class who isn't staff (a student, say) gets nothing else either.
  const student = teacher(b, 'ann.able@school.test', 'Ann Able', { staff: false });
  fails(call(b, student, 'createClass', CLASS), 'forbidden', NOT_STAFF);
  fails(call(b, student, 'getOut'), 'forbidden');
});

t("a Staff sheet that won't open: me still answers, without canCreateClasses; createClass says why; admins carry on", () => {
  const b = loadBackend();
  const pat = teacher(b);
  const admin = teacher(b, 'admin@school.test', 'Dana Admin', { staff: false });
  b.mock.globals.PropertiesService.getScriptProperties().setProperty('STAFF_SHEET_ID', 'deleted');
  const me = ok(b, call(b, pat, 'me'));
  assert.equal('canCreateClasses' in me.user, false, 'unknown, so left out');
  ok(b, b.signIn('pat.teacher@school.test', 'Pat Teacher').answer);   // signing in still works
  fails(call(b, pat, 'createClass', CLASS), 'server', PW.noSheet);
  assert.equal(ok(b, call(b, admin, 'me')).user.canCreateClasses, true);
  ok(b, call(b, admin, 'createClass', CLASS));
});

t('setup takes over a Passwords sheet from version 0.2.0: the same sheet and rows, renamed, moved, in STAFF_SHEET_ID', () => {
  const b = loadBackend();
  const id = staffId(b);
  const store = b.mock.globals.PropertiesService.getScriptProperties();
  // As 0.2.0 left it: its name, its tab, its header, and PASSWORDS_SHEET_ID.
  const ss = b.mock.globals.SpreadsheetApp.openById(id);
  ss.rename('OnTime Passwords (keep private)');
  ss.getSheets()[0].setName('Passwords');
  ss.getSheets()[0].getRange('A1:D1').setValues([['Email', 'Password', 'Name', 'Note']]);
  ss.getSheets()[0].getRange('F1').setValue('One row per teacher who may sign in with a password instead of Google.');
  addStaff(b, [['pat.teacher@school.test', 'correct horse 42', 'Pat Teacher', 'Phone'], ['sam.lee@school.test', '', '', '']]);
  store.setProperty('PASSWORDS_SHEET_ID', id);
  store.deleteProperty('STAFF_SHEET_ID');
  store.deleteProperty('PRIVATE_FOLDER_ID');   // 0.2.0 had no private folder
  // Updated code, setup not run yet: the old property still works, for passwords and the staff list alike.
  const phone = pwTeacher(b);
  ok(b, call(b, phone, 'createClass', CLASS));
  const sam = b.signIn('sam.lee@school.test', 'Sam Lee').token;
  assert.equal(ok(b, call(b, sam, 'me')).user.canCreateClasses, true);
  // setup moves it over, and nothing else changes for anyone.
  b.run('setup');
  assert.equal(store.getProperty('STAFF_SHEET_ID'), id);
  assert.equal(store.getProperty('PASSWORDS_SHEET_ID'), null);
  assert.equal(b.mock.driveItem(id).name, 'OnTime Staff (keep private)');
  assert.equal(b.mock.driveItem(id).parentId, store.getProperty('PRIVATE_FOLDER_ID'), 'moved into the private folder');
  assert.equal(b.mock.driveItem(store.getProperty('PRIVATE_FOLDER_ID')).name, 'OnTime (private)');
  assert.deepEqual(b.mock.sheetNames(id), ['Staff']);
  assert.deepEqual(rows(b, id, 'Staff')[0].slice(0, 4), ['Email', 'Password (optional)', 'Name', 'Note']);
  assert.match(cell(b, id, 'Staff', 'F1').value, /may set up classes/);
  assert.deepEqual(dataRows(b, id, 'Staff').map(r => r.slice(0, 2)), [['pat.teacher@school.test', 'correct horse 42'], ['sam.lee@school.test', '']]);
  assert.equal(b.mock.spreadsheets().filter(x => /keep private/.test(x.name)).length, 1, 'no second sheet');
  ok(b, call(b, phone, 'me'));   // the password session carries on
  assert.equal(ok(b, call(b, sam, 'me')).user.canCreateClasses, true);
});

// ------------------------------------------------------------------------------------------------
// createClass

t('createClass checks its fields and answers bad-request, creating nothing', () => {
  const b = loadBackend();
  const token = teacher(b);
  const base = { name: 'English 10', room: '204', teacherName: 'Ms. Teacher', students: STUDENTS };
  const many = n => Array.from({ length: n }, (_, i) => ({ name: `Student ${i}`, email: `student${i}@school.test` }));
  const cases = [
    { name: '' }, { name: '   ' }, { name: 'x'.repeat(81) }, { name: undefined },
    { room: 'x'.repeat(21) },
    { teacherName: '' }, { teacherName: '  ' }, { teacherName: 'x'.repeat(61) }, { teacherName: undefined },
    { students: [] }, { students: 'ann.able@school.test' }, { students: undefined }, { students: many(201) },
    { students: [{ name: 'No Email', email: 'not-an-email' }] },
    { students: [{ name: 'Bad', email: 'two@@school.test' }, { name: 'Worse', email: 'a b@school.test' }] },
  ];
  for (const c of cases) fails(call(b, token, 'createClass', { ...base, ...c }), 'bad-request');
  assert.equal(b.mock.spreadsheets().length, 2, 'only the admin sheet and the passwords sheet exist');
  assert.equal(rows(b, adminId(b), 'Classrooms').length, 1);
  fails(b.post({ action: 'createClass', ...base }), 'auth');
  // The longest allowed values are fine.
  ok(b, call(b, token, 'createClass', { ...base, name: 'n'.repeat(80), room: 'r'.repeat(20), teacherName: 't'.repeat(60) }));
});

t('createClass with a student whose email is wrong either refuses or leaves that student out', () => {
  const b = loadBackend();
  const token = teacher(b);
  const r = call(b, token, 'createClass', { name: 'Mixed', room: '', teacherName: 'Ms. Teacher', students: [...STUDENTS, { name: 'Bad Email', email: 'bad@' }] });
  if (!r.ok) { fails(r, 'bad-request'); return; }
  assert.equal(r.class.studentCount, 4);
  assert.ok(!rows(b, sheetIdOf(r.class), 'Roster').some(row => row[0] === 'Bad Email'));
});

t('createClass builds the class sheet: file, tabs in order, Roster, Days and sharing', () => {
  const b = loadBackend();
  const token = teacher(b, 'pat.teacher@school.test', 'Pat Teacher');
  const students = [...STUDENTS, { name: 'Ann Again', email: ' ANN.ABLE@School.test ' }, { name: 'Eve Eden', email: 'Eve.Eden@School.TEST' }];
  const r = ok(b, call(b, token, 'createClass', { name: 'English 10, Period 3', room: '204', teacherName: 'Ms. Teacher', students }));
  const cls = r.class;
  assert.deepEqual(keys(cls), CLASS_KEYS);
  assert.match(cls.classId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(
    [cls.name, cls.room, cls.teacherName, cls.teacherEmail, cls.studentCount, cls.created],
    ['English 10, Period 3', '204', 'Ms. Teacher', 'pat.teacher@school.test', 5, iso(b.now())],
  );
  const id = sheetIdOf(cls);
  const file = b.mock.driveItem(id);
  assert.equal(file.name, 'OnTime · English 10, Period 3 · Ms. Teacher');
  assert.equal(file.parentId, b.mock.properties().CLASSES_FOLDER_ID, 'the sheet is in the Classes folder');
  assert.equal(cls.sheetUrl, file.url);
  assert.equal(b.mock.spreadsheetByName(file.name).timeZone, 'Asia/Kuwait');
  const roster = [...STUDENTS, { name: 'Eve Eden', email: 'eve.eden@school.test' }];
  assert.deepEqual(b.mock.sheetNames(id), ['Summary', 'Log', 'Roster', 'Days', ...roster.map(s => s.name)]);
  const R = rows(b, id, 'Roster');
  assert.deepEqual(R[0].slice(0, 3), ['Name', 'Email', ROSTER_NOTE]);
  assert.deepEqual(R.slice(1).map(row => row.slice(0, 2)), roster.map(s => [s.name, s.email]), 'duplicates dropped, first kept, emails lower-cased');
  assert.equal(cell(b, id, 'Roster', 'A1').fontWeight, 'bold');
  assert.equal(b.mock.sheetInfo(id, 'Roster').frozenRows, 1);
  assert.deepEqual(rows(b, id, 'Days')[0], ['Date', 'How']);
  assert.equal(cell(b, id, 'Days', 'A2').numberFormat, '@', 'Days A is plain text');
  assert.ok(b.mock.sharedWith(id).some(s => s.email === 'pat.teacher@school.test' && s.role === 'editor'), 'shared with the teacher as editor');
  assert.deepEqual(ok(b, call(b, token, 'me')).classes, [cls]);
});

t('createClass: Summary has the header lines, thresholds, headers and one row of formulas per student', () => {
  const { b, id } = world();
  const S = rows(b, id, 'Summary');
  assert.equal(S[0][0], 'English 10, Period 3 · Room 204 · Ms. Teacher');
  assert.deepEqual([cell(b, id, 'Summary', 'A1').fontWeight, cell(b, id, 'Summary', 'A1').fontSize], ['bold', 14]);
  assert.deepEqual(S[1].slice(0, 2), ['Class days', CLASS_DAYS]);
  assert.equal(S[2][0], thresholdsText(7, 14));
  assert.deepEqual(S[3], HEADERS.summary);
  assert.equal(cell(b, id, 'Summary', 'A4').fontWeight, 'bold');
  assert.equal(b.mock.sheetInfo(id, 'Summary').frozenRows, 4);
  assert.equal(S.length, 4 + STUDENTS.length, 'no extra rows');
  STUDENTS.forEach((s, k) => assert.deepEqual(S[4 + k], [s.name, s.email, ...summaryFormulas(5 + k)], `Summary row ${5 + k}`));
  for (const a1 of ['H5', 'I5', 'J5', 'H8', 'J8']) assert.equal(cell(b, id, 'Summary', a1).numberFormat, '0%', a1);
  // Set outright, so Sheets can't show Days since last sign-out (a date minus a date) as a date.
  for (const a1 of ['C5', 'D5', 'E5', 'F5', 'G5', 'C8', 'G8']) assert.equal(cell(b, id, 'Summary', a1).numberFormat, '0', a1);
  assert.deepEqual(b.mock.sheetInfo(id, 'Summary').protection, { warningOnly: true, description: 'OnTime keeps this tab up to date' });
});

t('createClass: Log has its headers, colours and no checkboxes yet', () => {
  const { b, id } = world();
  assert.deepEqual(rows(b, id, 'Log'), [HEADERS.log]);
  assert.equal(cell(b, id, 'Log', 'A1').fontWeight, 'bold');
  assert.equal(b.mock.sheetInfo(id, 'Log').frozenRows, 1);
  assert.deepEqual(b.mock.checkboxes(id, 'Log'), [], 'no checkboxes on empty rows (FALSE would count as content)');
  assert.equal(b.mock.sheetInfo(id, 'Log').lastRow, 1);
  const rules = b.mock.conditionalRules(id, 'Log');
  assert.deepEqual(rules.map(r => r.formula), ['=AND($G1="Very late",$H1=TRUE)', '=AND($G1="Late",$H1=TRUE)', '=$G1="Very late"', '=$G1="Late"', '=$G1="Out"']);
  assert.deepEqual(rules.map(r => r.background), [COLOUR.veryExcused, COLOUR.lateExcused, COLOUR.veryFill, COLOUR.lateFill, COLOUR.outFill]);
  for (const r of rules) assert.match(r.ranges[0], /^A1:J\d*$/, 'from the header row, so a row inserted at the top is coloured too');
});

t('createClass: each student tab has name, email, their Summary numbers and their trips', () => {
  const { b, id } = world();
  for (const s of STUDENTS) {
    const T = rows(b, id, s.name);
    assert.deepEqual(T[0].slice(0, 2), [s.name, s.email]);
    assert.deepEqual([cell(b, id, s.name, 'A1').fontWeight, cell(b, id, s.name, 'A1').fontSize], ['bold', 14]);
    assert.deepEqual(T[2].slice(0, 8), HEADERS.summary.slice(2));
    assert.equal(cell(b, id, s.name, 'A3').fontWeight, 'bold');
    assert.equal(cell(b, id, s.name, 'A4').formula, STUDENT_A4);
    for (const a1 of ['F4', 'G4', 'H4']) assert.equal(cell(b, id, s.name, a1).numberFormat, '0%', `${s.name} ${a1}`);
    for (const a1 of ['A4', 'B4', 'C4', 'D4', 'E4']) assert.equal(cell(b, id, s.name, a1).numberFormat, '0', `${s.name} ${a1}`);
    assert.deepEqual(T[5].slice(0, 7), HEADERS.trips);
    assert.equal(cell(b, id, s.name, 'A7').formula, STUDENT_A7);
    assert.equal(cell(b, id, s.name, 'A8').numberFormat, 'ddd, d mmm yyyy');
    assert.equal(cell(b, id, s.name, 'B8').numberFormat, 'h:mm am/pm');
    assert.equal(cell(b, id, s.name, 'C8').numberFormat, 'h:mm am/pm');
    assert.equal(cell(b, id, s.name, 'D8').numberFormat, '0.0');
    const rules = b.mock.conditionalRules(id, s.name);
    assert.deepEqual(rules.map(r => r.formula), ['=AND($E7="Very late",$F7=TRUE)', '=AND($E7="Late",$F7=TRUE)', '=$E7="Very late"', '=$E7="Late"', '=$E7="Out"']);
    for (const r of rules) assert.match(r.ranges[0], /^A7:G\d*$/);
  }
});

t('createClass: the Classrooms row has the class, its links, zero stats and both ids', () => {
  const { b, cls, id } = world();
  const found = classroomsRow(b, cls.classId);
  assert.ok(found, 'the class has a Classrooms row');
  const { r, row } = found;
  assert.deepEqual(row.slice(0, 3), ['Ms. Teacher', 'pat.teacher@school.test', 'English 10, Period 3']);
  assert.equal(String(row[3]), '204');
  assert.equal(row[4], link(cls.sheetUrl));
  assert.deepEqual(row.slice(5, 11), [4, 0, 0, 0, 0, 0], 'Students, then zero class days and trips');
  assert.equal(row[11], outNowFormula(r));
  assert.equal(row[13].getTime(), b.now(), 'Created');
  assert.deepEqual(row.slice(14, 16), [cls.classId, id]);
  for (const a1 of [`M${r}`, `N${r}`]) assert.equal(cell(b, adminId(b), 'Classrooms', a1).numberFormat, 'ddd, d mmm yyyy h:mm am/pm', a1);
  for (const a1 of [`O${r}`, `P${r}`]) assert.equal(cell(b, adminId(b), 'Classrooms', a1).fontColor, COLOUR.grey, a1);
});

t('createClass keeps the class block: in Classrooms (column Q), in the class it answers and in me', () => {
  const b = loadBackend();
  const token = teacher(b);
  const { cls } = newClass(b, token, { block: 'CD' });
  assert.equal(cls.block, 'CD');
  const { r, row } = classroomsRow(b, cls.classId);
  assert.equal(row[16], 'CD');
  assert.equal(cell(b, adminId(b), 'Classrooms', `Q${r}`).formula, '', 'the block is text');
  assert.deepEqual(ok(b, call(b, token, 'me')).classes.map(c => c.block), ['CD']);
  // Kept as the code, however it's written; none is fine too.
  assert.equal(newClass(b, token, { block: ' c/d ' }).cls.block, 'CD');
  for (const none of [undefined, null, '']) assert.equal(newClass(b, token, { block: none }).cls.block, '', String(none));
  const base = { name: 'English 10', room: '204', teacherName: 'Ms. Teacher', students: STUDENTS };
  for (const bad of ['B'.repeat(11), '//', 42, true, {}]) {
    fails(call(b, token, 'createClass', { ...base, block: bad }), 'bad-request', 'The block can be up to 10 letters or digits, for example CD.');
  }
  assert.equal(dataRows(b, adminId(b), 'Classrooms').length, 5, 'a bad block makes nothing');
});

t('a block typed into Classrooms by hand reaches the pages; a Classrooms tab from before Block gets its header', () => {
  const b = loadBackend();
  const token = teacher(b);
  const sheet = tab(b, adminId(b), 'Classrooms');
  sheet.getRange('Q1').setValue('');   // made before the Block column existed
  const { cls } = newClass(b, token);
  assert.equal(rows(b, adminId(b), 'Classrooms')[0][16], 'Block');
  assert.equal(cell(b, adminId(b), 'Classrooms', 'Q1').fontWeight, 'bold');
  const { r } = classroomsRow(b, cls.classId);
  for (const [typed, block] of [['ef', 'EF'], ['G/H', 'GH'], ['', ''], ['Lunch duty block', '']]) {
    sheet.getRange(`Q${r}`).setValue(typed);
    assert.equal(ok(b, call(b, token, 'me')).classes[0].block, block, JSON.stringify(typed));
  }
});

t("createClass without a room, and for the script's own account (no sharing needed)", () => {
  const b = loadBackend();
  const token = teacher(b, 'owner@school.test', 'Owner Teacher');
  const r = ok(b, call(b, token, 'createClass', { name: 'Biology', teacherName: 'Mr. Owner', students: STUDENTS }));
  assert.equal(r.class.room, '');
  const id = sheetIdOf(r.class);
  assert.equal(rows(b, id, 'Summary')[0][0], 'Biology · Mr. Owner');
  assert.ok(!b.mock.sharedWith(id).some(s => s.email === 'owner@school.test'), "the script's owner isn't added as an editor");
});

t("createClass still works when sharing with the teacher fails", () => {
  const b = loadBackend();
  const token = teacher(b);
  b.mock.failSharing(e => e === 'pat.teacher@school.test');
  const { cls } = newClass(b, token);
  assert.ok(classroomsRow(b, cls.classId));
});

t('createClass names student tabs uniquely: (2) for repeats, reserved names and names that differ only in case', () => {
  const b = loadBackend();
  const token = teacher(b);
  const long = 'Abcdefghij'.repeat(9) + 'Klmno';   // 95 characters: the tab keeps the first 90
  const students = [
    { name: 'Sam Lee', email: 'sam.lee@school.test' },
    { name: 'Sam Lee', email: 'sam.lee2@school.test' },
    { name: 'Summary', email: 'summary.kid@school.test' },
    { name: 'log', email: 'log.kid@school.test' },
    { name: long, email: 'long.name@school.test' },
  ];
  const { id } = newClass(b, token, { students });
  const names = b.mock.sheetNames(id).slice(4);
  assert.deepEqual(names.slice(0, 3), ['Sam Lee', 'Sam Lee (2)', 'Summary (2)']);
  assert.match(names[3], /^log \(\d+\)$/);
  assert.equal(names[4], long.slice(0, 90));
  names.forEach((n, k) => assert.equal(rows(b, id, n)[0][1], students[k].email, `tab ${n} has B1 = the email`));
});

t('createClass handles 200 students', () => {
  const b = loadBackend();
  const token = teacher(b);
  const students = Array.from({ length: 200 }, (_, i) => ({ name: `Student ${String(i).padStart(3, '0')}`, email: `student${i}@school.test` }));
  const { cls, id } = newClass(b, token, { students });
  assert.equal(cls.studentCount, 200);
  assert.equal(b.mock.sheetNames(id).length, 204);
});

// The setup page sends one requestId per attempt and the same one on every retry of it (a slow answer, a busy lock).
const classSheets = b => b.mock.spreadsheets().filter(x => x.name.startsWith('OnTime · '));
const setupBody = (requestId, fields) => ({ name: 'English 10, Period 3', room: '204', teacherName: 'Ms. Teacher', students: STUDENTS, requestId, ...fields });

t('createClass with the same requestId twice makes one class and answers it again', () => {
  const b = loadBackend();
  const token = teacher(b);
  const first = ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0001')));
  b.advance(MIN);
  const again = ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0001')));
  assert.deepEqual(again.class, first.class);
  assert.equal(classSheets(b).length, 1, 'one class sheet in Drive');
  assert.equal(dataRows(b, adminId(b), 'Classrooms').length, 1, 'one Classrooms row');
  // A new attempt is a new class; a page without requestId still works.
  ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0002')));
  ok(b, call(b, token, 'createClass', setupBody(undefined)));
  assert.equal(classSheets(b).length, 3);
  for (const bad of ['short', 'has spaces in it', 'x'.repeat(65), 42, '']) fails(call(b, token, 'createClass', setupBody(bad)), 'bad-request');
  assert.equal(classSheets(b).length, 3, 'a bad requestId makes nothing');
  // Another teacher never gets this class back.
  fails(call(b, teacher(b, 'kim.other@school.test', 'Kim Other'), 'createClass', setupBody('setup-attempt-0001')), 'forbidden', MSG.forbidden);
});

t('a retry that arrives while the first try is still building answers busy, and builds nothing', () => {
  const b = loadBackend();
  const token = teacher(b);
  const S = b.mock.globals.SpreadsheetApp;
  const create = S.create;
  let during = null;
  S.create = name => {
    // The page gave up waiting and tried again while this run builds the sheet.
    if (!during) during = call(b, token, 'createClass', setupBody('setup-attempt-0001'));
    return create(name);
  };
  const r = ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0001')));
  fails(during, 'busy', 'OnTime is still creating this class. Wait a moment, then check your classes.');
  assert.equal(classSheets(b).length, 1);
  S.create = create;
  assert.deepEqual(ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0001'))).class, r.class);
});

t("a sheet built while the lock was busy isn't lost: the retry registers it instead of building another", () => {
  const b = loadBackend();
  const token = teacher(b);
  const lock = b.mock.globals.LockService.getScriptLock();
  const tryLock = lock.tryLock;
  const waits = [];
  let n = 0;
  lock.tryLock = ms => { waits.push(ms); n++; return n === 2 ? false : tryLock(ms); };   // busy only when registering
  fails(call(b, token, 'createClass', setupBody('setup-attempt-0001', { block: 'AB' })), 'busy');
  assert.deepEqual(waits, [15000, 30000], 'registering a built sheet waits 30 seconds for the lock, not 15');
  assert.equal(classSheets(b).length, 1);
  assert.equal(dataRows(b, adminId(b), 'Classrooms').length, 0);
  const r = ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0001', { name: 'Edited meanwhile', block: 'GH' })));
  assert.equal(classSheets(b).length, 1, 'no second sheet');
  assert.equal(r.class.name, 'English 10, Period 3', 'the class as it was built');
  assert.equal(r.class.block, 'AB', 'with the block it was built with');
  assert.equal(classroomsRow(b, r.class.classId).row[16], 'AB');
  assert.equal(r.class.sheetUrl, classSheets(b)[0].url);
  assert.deepEqual(ok(b, call(b, token, 'me')).classes, [r.class]);
  lock.tryLock = tryLock;
});

t('a try that failed, or was cut off, lets the next one build the class', () => {
  const b = loadBackend();
  const token = teacher(b);
  const S = b.mock.globals.SpreadsheetApp;
  const create = S.create;
  S.create = () => { throw new Error('stand-in Drive failure'); };
  fails(call(b, token, 'createClass', setupBody('setup-attempt-0001')), 'server');
  S.create = create;
  ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0001')));
  assert.equal(classSheets(b).length, 1);
  // A run cut off mid-build leaves its mark: busy for 7 minutes, then built again.
  const store = b.mock.globals.PropertiesService.getScriptProperties();
  store.setProperty('createClass:setup-attempt-0002', JSON.stringify({ email: 'pat.teacher@school.test', state: 'building', at: b.now() }));
  b.advance(6 * MIN);
  fails(call(b, token, 'createClass', setupBody('setup-attempt-0002')), 'busy');
  b.advance(2 * MIN);
  ok(b, call(b, token, 'createClass', setupBody('setup-attempt-0002')));
  assert.equal(classSheets(b).length, 2);
});

t('createClass and trips write user text as text, never as a formula or a number', () => {
  const b = loadBackend();
  const token = teacher(b);
  const name = '=IMPORTXML("https://example.com","//a")';
  const students = [
    { name: '=HYPERLINK("https://example.com/x","click")', email: 'eq@school.test' },
    { name: '+SUM(1,2)', email: 'plus@school.test' },
    { name: '-Dash', email: 'minus@school.test' },
    { name: '@at', email: 'at@school.test' },
  ];
  const r = ok(b, call(b, token, 'createClass', { name, room: '-1', teacherName: '+Teacher', students }));
  assert.deepEqual([r.class.name, r.class.room, r.class.teacherName], [name, '-1', '+Teacher']);
  const id = sheetIdOf(r.class);
  const asText = (sid, tabName, a1, expected) => {
    const c = cell(b, sid, tabName, a1);
    assert.equal(c.formula, '', `${tabName}!${a1} is not a formula`);
    assert.equal(c.value, expected, `${tabName}!${a1}`);
  };
  const { r: cr } = classroomsRow(b, r.class.classId);
  asText(adminId(b), 'Classrooms', `A${cr}`, '+Teacher');
  asText(adminId(b), 'Classrooms', `C${cr}`, name);
  asText(adminId(b), 'Classrooms', `D${cr}`, '-1');
  asText(id, 'Summary', 'A1', `${name} · Room -1 · +Teacher`);
  students.forEach((s, k) => {
    asText(id, 'Roster', `A${2 + k}`, s.name);
    asText(id, 'Summary', `A${5 + k}`, s.name);
  });
  const tabs = b.mock.sheetNames(id).slice(4);
  tabs.forEach((n, k) => asText(id, n, 'A1', students[k].name));
  const o = ok(b, out(b, token, r.class, 'eq@school.test'));
  assert.equal(o.trip.name, students[0].name);
  const so = signedOutRow(b, o.trip.eventId);
  asText(adminId(b), 'Signed out now', `A${so.r}`, students[0].name);
  asText(adminId(b), 'Signed out now', `C${so.r}`, '+Teacher');
  asText(adminId(b), 'Signed out now', `D${so.r}`, name);
  asText(adminId(b), 'Signed out now', `E${so.r}`, '-1');
  asText(id, 'Log', `B${logRow(b, id, o.trip.eventId).r}`, students[0].name);
  const g = ok(b, call(b, token, 'getClass', { classId: r.class.classId }));
  assert.deepEqual([g.class.room, g.class.name, g.class.teacherName], ['-1', name, '+Teacher']);
  assert.deepEqual(g.roster, students);
});

// ------------------------------------------------------------------------------------------------
// getClass

t('getClass returns the class, roster, open trips and thresholds, and adds today to Days once', () => {
  const { b, token, cls, id } = world();
  let r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.deepEqual(r.class, cls);
  assert.deepEqual(r.roster, STUDENTS);
  assert.deepEqual([r.open, r.otherOpen, r.thresholds], [[], [], { lateMinutes: 7, veryLateMinutes: 14 }]);
  assert.deepEqual(dataRows(b, id, 'Days'), [['2026-12-15', 'Opened in OnTime']], 'today, written as text');
  b.advance(HOUR);
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.equal(dataRows(b, id, 'Days').length, 1, 'once a day');
  assert.equal(classroomsRow(b, cls.classId).row[6], 1, 'Classrooms Class days');
  b.setNow(kw('2026-12-16', '07:00'));
  const t2 = teacher(b);
  ok(b, call(b, t2, 'getClass', { classId: cls.classId }));
  assert.deepEqual(dataRows(b, id, 'Days').map(d => d[0]), ['2026-12-15', '2026-12-16']);
  assert.equal(classroomsRow(b, cls.classId).row[6], 2);
});

t('getClass uses the Kuwait date: 23:30 and 00:30 are two class days', () => {
  const b = loadBackend({ now: kw('2026-12-15', '23:30') });
  const token = teacher(b);
  const { cls, id } = newClass(b, token);
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  b.setNow(kw('2026-12-16', '00:30'));
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.deepEqual(dataRows(b, id, 'Days').map(d => d[0]), ['2026-12-15', '2026-12-16']);
});

t('a day typed into Days by hand, as a date or as text, counts as today', () => {
  for (const typed of [d => { d.getRange('A2').setNumberFormat('yyyy-mm-dd'); d.getRange('A2').setValue(new Date(kw('2026-12-15', '00:00'))); },
    d => { d.getRange('A2').setNumberFormat('ddd, d mmm yyyy h:mm am/pm'); d.getRange('A2').setValue(new Date(kw('2026-12-15', '08:15'))); },
    d => d.getRange('A2').setValue(' 2026-12-15 ')]) {
    const { b, token, cls, id } = world();
    const days = tab(b, id, 'Days');
    typed(days);
    days.getRange('B2').setValue('Added by hand');
    ok(b, call(b, token, 'getClass', { classId: cls.classId }));
    assert.equal(dataRows(b, id, 'Days').length, 1, 'no second row for today');
  }
});

t('getClass brings Summary, the student tabs and Classrooms up to date with Roster edits', () => {
  const { b, token, cls, id } = world();
  const roster = tab(b, id, 'Roster');
  roster.deleteRow(3);   // Ben Best leaves
  roster.appendRow([' Eve Eden ', ' Eve.Eden@School.test ']);
  roster.appendRow(['No Email Here', 'not-an-email']);
  const expected = [STUDENTS[0], STUDENTS[2], STUDENTS[3], { name: 'Eve Eden', email: 'eve.eden@school.test' }];
  const r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.deepEqual(r.roster, expected);
  assert.equal(r.class.studentCount, 4);
  const S = rows(b, id, 'Summary');
  assert.equal(S.length, 4 + expected.length, 'no row left over for the student who left');
  expected.forEach((s, k) => assert.deepEqual(S[4 + k], [s.name, s.email, ...summaryFormulas(5 + k)], `Summary row ${5 + k}`));
  const names = b.mock.sheetNames(id);
  assert.ok(names.includes('Ben Best'), "a removed student's tab stays");
  assert.ok(names.includes('Eve Eden'), 'a new student gets a tab');
  assert.deepEqual(rows(b, id, 'Eve Eden')[0].slice(0, 2), ['Eve Eden', 'eve.eden@school.test']);
  assert.equal(cell(b, id, 'Eve Eden', 'A4').formula, STUDENT_A4);
  assert.equal(cell(b, id, 'Eve Eden', 'A7').formula, STUDENT_A7);
  assert.equal(classroomsRow(b, cls.classId).row[5], 4, 'Classrooms Students');
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.deepEqual(b.mock.sheetNames(id), names, 'a second look adds nothing');
  fails(out(b, token, cls, 'ben.best@school.test'), 'not-on-roster');
  ok(b, out(b, token, cls, 'eve.eden@school.test'));
});

t('getClass follows a name corrected on the Roster: Summary, the tab name and the tab A1', () => {
  const { b, token, cls, id } = world();
  const roster = tab(b, id, 'Roster');
  const before = rows(b, id, 'Roster');
  const r0 = before.findIndex(r => r[1] === STUDENTS[0].email);
  roster.getRange(r0 + 1, 1).setValue('Annabel Able');
  const r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.equal(r.roster.find(s => s.email === STUDENTS[0].email).name, 'Annabel Able');
  const S = rows(b, id, 'Summary');
  assert.ok(S.some(row => row[0] === 'Annabel Able' && row[1] === STUDENTS[0].email), 'Summary shows the new name');
  const names = b.mock.sheetNames(id);
  assert.ok(names.includes('Annabel Able'), 'the tab is renamed');
  assert.ok(!names.includes(STUDENTS[0].name), 'no tab keeps the old name');
  assert.deepEqual(rows(b, id, 'Annabel Able')[0].slice(0, 2), ['Annabel Able', STUDENTS[0].email]);
  assert.equal(names.length, b.mock.sheetNames(id).length);
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.deepEqual(b.mock.sheetNames(id), names, 'a second look changes nothing');
});

t('getClass makes a few student tabs per open and writes Summary once every student has one', () => {
  const { b, token, cls, id } = world();
  const roster = tab(b, id, 'Roster');
  const added = Array.from({ length: 12 }, (_, i) => ({ name: `New Student ${i + 1}`, email: `new${i + 1}@school.test` }));
  for (const s of added) roster.appendRow([s.name, s.email]);
  const expected = [...STUDENTS, ...added];
  const tabs = () => b.mock.sheetNames(id).slice(4);
  const summaryEmails = () => rows(b, id, 'Summary').slice(4).map(r => r[1]);
  const opens = [];
  for (let k = 0; k < 4; k++) {
    const r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
    assert.deepEqual(r.roster, expected, 'the roster is whole from the first open');
    opens.push([tabs().length, summaryEmails().length]);
  }
  assert.deepEqual(opens, [[9, 4], [14, 4], [16, 16], [16, 16]], 'tabs 5 at a time; Summary when the last is made');
  assert.deepEqual(tabs(), expected.map(s => s.name));
  assert.deepEqual(summaryEmails(), expected.map(s => s.email));
  assert.equal(classroomsRow(b, cls.classId).row[5], 16, 'Classrooms counts every student at once');
  ok(b, out(b, token, cls, 'new12@school.test'), 'a new student can be signed out before their tab exists');
});

t('the Roster is read up to 200 students, as many as createClass allows', () => {
  const { b, token, cls, id } = world();
  const roster = tab(b, id, 'Roster');
  for (let i = 0; i < 250; i++) roster.appendRow([`Pasted ${i}`, `pasted${i}@school.test`]);
  const r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.equal(r.roster.length, 200);
  assert.deepEqual(r.roster.slice(0, 4), STUDENTS);
  assert.equal(r.roster[199].email, 'pasted195@school.test');
  assert.equal(b.mock.sheetNames(id).length, 4 + 4 + 5, 'and only a few tabs made in this open');
  fails(out(b, token, cls, 'pasted196@school.test'), 'not-on-roster');
});

t('a row inserted by hand at the top of Days or the Log is still counted, listed and coloured', () => {
  const { b, token, cls, id } = world();
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(8 * MIN);
  ok(b, back(b, token, cls, ann.eventId));
  // The teacher adds a day the class met before OnTime, and a trip they wrote on paper, each in a new row 2.
  tab(b, id, 'Days').insertRowsAfter(1, 1);
  tab(b, id, 'Log').insertRowsAfter(1, 1);
  assert.equal(cell(b, id, 'Summary', 'B2').formula, CLASS_DAYS, 'Class days still counts all of column A (less the header)');
  assert.equal(cell(b, id, 'Ann Able', 'A7').formula, STUDENT_A7, "the student's trips still read the whole Log");
  assert.equal(cell(b, id, 'Ann Able', 'A4').formula, STUDENT_A4);
  for (const r of b.mock.conditionalRules(id, 'Log')) assert.match(r.ranges[0], /^A1:J\d+$/, 'the colours still start above row 2');
});

t('a student added to the Roster can be signed out before the class is opened again', () => {
  const { b, token, cls, id } = world();
  tab(b, id, 'Roster').appendRow(['Fay Fox', 'fay.fox@school.test']);
  const o = ok(b, out(b, token, cls, 'fay.fox@school.test'));
  assert.equal(o.trip.name, 'Fay Fox');
});

t('getClass reads the thresholds from Settings and rewrites Summary A3 when they change', () => {
  const { b, token, cls, id } = world();
  setSetting(b, 'B2', 5);
  setSetting(b, 'B3', 10);
  let r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.deepEqual(r.thresholds, { lateMinutes: 5, veryLateMinutes: 10 });
  assert.equal(rows(b, id, 'Summary')[2][0], thresholdsText(5, 10));
  assert.deepEqual(ok(b, call(b, token, 'me')).thresholds, { lateMinutes: 5, veryLateMinutes: 10 });
  for (const [late, very] of [[5, 4], [5, 5], ['abc', 14], [0, 14], [-1, 14], ['', 14], [7, ''], [true, 14]]) {
    setSetting(b, 'B2', late);
    setSetting(b, 'B3', very);
    r = ok(b, call(b, token, 'getClass', { classId: cls.classId }));
    assert.deepEqual(r.thresholds, { lateMinutes: 7, veryLateMinutes: 14 }, `Settings ${late} / ${very} fall back to 7 / 14`);
    assert.equal(rows(b, id, 'Summary')[2][0], thresholdsText(7, 14));
  }
});

t("getClass lists this class's open trips and, separately, the teacher's other classes'", () => {
  const b = loadBackend();
  const pat = teacher(b);
  const a = newClass(b, pat, { name: 'Period 3' }).cls;
  const p5 = newClass(b, pat, { name: 'Period 5', students: [{ name: 'Gil Gray', email: 'gil.gray@school.test' }] }).cls;
  const kim = teacher(b, 'kim.other@school.test', 'Kim Other');
  const c = newClass(b, kim, { name: 'Biology', teacherName: 'Mr. Other' }).cls;
  const ta = ok(b, out(b, pat, a, 'ann.able@school.test')).trip;
  b.advance(MIN);
  const tb = ok(b, out(b, pat, p5, 'gil.gray@school.test')).trip;
  ok(b, out(b, kim, c, 'ann.able@school.test'));
  assert.deepEqual(keys(ta), TRIP_KEYS);
  assert.deepEqual(ta, { eventId: ta.eventId, classId: a.classId, className: 'Period 3', name: 'Ann Able', email: 'ann.able@school.test', outAt: iso(b.now() - MIN) });
  let r = ok(b, call(b, pat, 'getClass', { classId: a.classId }));
  assert.deepEqual([r.open, r.otherOpen], [[ta], [tb]]);
  r = ok(b, call(b, pat, 'getClass', { classId: p5.classId }));
  assert.deepEqual([r.open, r.otherOpen], [[tb], [ta]]);
});

t("only the class's teacher may open it; unknown classes are not-found", () => {
  const { b, cls } = world();
  const kim = teacher(b, 'kim.other@school.test', 'Kim Other');
  fails(call(b, kim, 'getClass', { classId: cls.classId }), 'forbidden', MSG.forbidden);
  const admin = teacher(b, 'admin@school.test', 'Admin');
  fails(call(b, admin, 'getClass', { classId: cls.classId }), 'forbidden', MSG.forbidden);
  fails(call(b, kim, 'getClass', { classId: 'no-such-class' }), 'not-found');
  const missing = call(b, kim, 'getClass', {});
  assert.ok(['not-found', 'bad-request'].includes(missing.code), JSON.stringify(missing));
  for (const [action, fields] of [['tripOut', { email: 'ann.able@school.test', eventId: eid(), at: iso(b.now()) }], ['tripIn', { eventId: eid(), at: iso(b.now()) }], ['tripUpdate', { eventId: eid(), comment: 'x' }], ['tripUndo', { eventId: eid() }]]) {
    fails(call(b, kim, action, { classId: cls.classId, ...fields }), 'forbidden', MSG.forbidden);
    fails(call(b, kim, action, { classId: 'no-such-class', ...fields }), 'not-found');
  }
});

// ------------------------------------------------------------------------------------------------
// tripOut and tripIn

t('tripOut adds the trip to the Log and to Signed out now, with formulas for its row', () => {
  const { b, token, cls, id } = world();
  const t0 = b.now();
  const o = ok(b, out(b, token, cls, 'ann.able@school.test'));
  const E = o.trip.eventId;
  const lr = logRow(b, id, E);
  assert.equal(lr.r, 2);
  assert.deepEqual(lr.row, [new Date(t0), 'Ann Able', 'ann.able@school.test', new Date(t0), '', '', 'Out', false, '', E]);
  assert.deepEqual(b.mock.checkboxes(id, 'Log'), ['H2']);
  assert.equal(cell(b, id, 'Log', 'A2').numberFormat, 'ddd, d mmm yyyy');
  assert.equal(cell(b, id, 'Log', 'D2').numberFormat, 'h:mm:ss am/pm');
  assert.equal(cell(b, id, 'Log', 'E2').numberFormat, 'h:mm:ss am/pm');
  assert.equal(cell(b, id, 'Log', 'F2').numberFormat, '0.0');
  assert.equal(cell(b, id, 'Log', 'J2').fontColor, COLOUR.grey);
  const so = signedOutRow(b, E);
  assert.ok(so, 'the trip is in Signed out now');
  assert.deepEqual(so.row.slice(0, 4), ['Ann Able', 'ann.able@school.test', 'Ms. Teacher', 'English 10, Period 3']);
  assert.equal(String(so.row[4]), '204');
  assert.deepEqual(so.row.slice(5), [new Date(t0), soMinutes(so.r), soStatus(so.r), link(cls.sheetUrl), E, cls.classId]);
  const aid = adminId(b);
  assert.equal(cell(b, aid, 'Signed out now', `F${so.r}`).numberFormat, 'h:mm am/pm');
  assert.equal(cell(b, aid, 'Signed out now', `J${so.r}`).fontColor, COLOUR.grey);
  assert.equal(cell(b, aid, 'Signed out now', `K${so.r}`).fontColor, COLOUR.grey);
  // A second trip gets the next row; after the first comes back, its formulas still point at its own row.
  b.advance(MIN);
  const o2 = ok(b, out(b, token, cls, 'ben.best@school.test'));
  const so2 = signedOutRow(b, o2.trip.eventId);
  assert.equal(so2.r, so.r + 1);
  assert.deepEqual(so2.row.slice(6, 8), [soMinutes(so2.r), soStatus(so2.r)]);
  assert.equal(logRow(b, id, o2.trip.eventId).r, 3);
  ok(b, back(b, token, cls, E));
  assert.equal(signedOutRow(b, E), null, 'signed back in: the row is gone');
  const left = signedOutRow(b, o2.trip.eventId);
  assert.deepEqual(left.row.slice(6, 8), [soMinutes(left.r), soStatus(left.r)]);
  assert.equal(rows(b, aid, 'Signed out now').length, 2, 'one row left under the header');
});

// Minutes are rounded down to a tenth, like the pages: 6:59 is 6.9 (On time), never 7.0.
const EDGES_DEFAULT = [[6 * MIN + 59000, 'On time', 6.9], [7 * MIN, 'Late', 7], [13 * MIN + 59000, 'Late', 13.9], [14 * MIN, 'Very late', 14]];
const EDGES_5_10 = [[4 * MIN + 59000, 'On time', 4.9], [5 * MIN, 'Late', 5], [9 * MIN + 59000, 'Late', 9.9], [10 * MIN, 'Very late', 10]];

for (const [label, settings, edges] of [['7 and 14 minutes (default)', null, EDGES_DEFAULT], ['5 and 10 minutes (Settings changed)', [5, 10], EDGES_5_10]]) {
  t(`tripIn at the timing edges with ${label}`, () => {
    for (const [elapsed, result, minutes] of edges) {
      const { b, token, cls, id } = world();
      if (settings) { setSetting(b, 'B2', settings[0]); setSetting(b, 'B3', settings[1]); }
      const t0 = b.now();
      const o = ok(b, out(b, token, cls, 'ann.able@school.test'));
      assert.deepEqual(o.trip, { eventId: o.trip.eventId, classId: cls.classId, className: cls.name, name: 'Ann Able', email: 'ann.able@school.test', outAt: iso(t0) });
      b.advance(elapsed);
      const i = ok(b, back(b, token, cls, o.trip.eventId));
      assert.deepEqual(keys(i.trip), CLOSED_KEYS);
      assert.deepEqual(i.trip, { ...o.trip, inAt: iso(t0 + elapsed), minutes, result, excused: false, comment: '' }, `${elapsed / 1000} s`);
      assert.deepEqual(logRow(b, id, o.trip.eventId).row, [new Date(t0), 'Ann Able', 'ann.able@school.test', new Date(t0), new Date(t0 + elapsed), minutes, result, false, '', o.trip.eventId]);
      assert.equal(signedOutRow(b, o.trip.eventId), null);
    }
  });
}

t('minutes are rounded down to a tenth', () => {
  const { b, token, cls, id } = world();
  const o = ok(b, out(b, token, cls, 'ann.able@school.test'));
  b.advance(3 * MIN + 17000);   // 3.283… minutes
  assert.equal(ok(b, back(b, token, cls, o.trip.eventId)).trip.minutes, 3.2);
  assert.equal(logRow(b, id, o.trip.eventId).row[5], 3.2);
});

t('retries of tripOut and tripIn with the same eventId change nothing', () => {
  const { b, token, cls, id } = world();
  const E = eid();
  const t0 = b.now();
  const o1 = ok(b, out(b, token, cls, 'ann.able@school.test', { eventId: E }));
  b.advance(30000);
  const o2 = ok(b, out(b, token, cls, 'ann.able@school.test', { eventId: E }));
  assert.deepEqual(o2.trip, o1.trip);
  assert.equal(dataRows(b, id, 'Log').length, 1);
  assert.equal(dataRows(b, adminId(b), 'Signed out now').length, 1);
  b.advance(8 * MIN);
  const i1 = ok(b, back(b, token, cls, E));
  const logged = logRow(b, id, E).row;
  b.advance(MIN);
  const i2 = ok(b, back(b, token, cls, E));
  assert.deepEqual(i2.trip, i1.trip, 'a repeated sign-in answers the first one');
  assert.deepEqual(logRow(b, id, E).row, logged);
  const o3 = ok(b, out(b, token, cls, 'ann.able@school.test', { eventId: E }));
  assert.deepEqual([o3.trip.eventId, o3.trip.outAt], [E, iso(t0)], 'a late retry of the sign-out answers the logged trip');
  assert.equal(dataRows(b, id, 'Log').length, 1);
  assert.equal(dataRows(b, adminId(b), 'Signed out now').length, 0);
  assert.equal(classroomsRow(b, cls.classId).row[7], 1, 'one sign-out counted');
});

t('tripOut refuses a student already out, one not on the roster, and bad event ids', () => {
  const { b, token, cls } = world();
  const first = ok(b, out(b, token, cls, 'ann.able@school.test'));
  fails(out(b, token, cls, 'ann.able@school.test'), 'already-out');
  fails(out(b, token, cls, ' ANN.ABLE@School.TEST '), 'already-out');
  ok(b, back(b, token, cls, first.trip.eventId));
  ok(b, out(b, token, cls, 'ann.able@school.test'));
  fails(out(b, token, cls, 'stranger@school.test'), 'not-on-roster');
  const ben = ok(b, out(b, token, cls, ' Ben.Best@School.TEST '));
  assert.deepEqual([ben.trip.email, ben.trip.name], ['ben.best@school.test', 'Ben Best']);
  for (const bad of ['short', 'has spaces in it', 'x'.repeat(65), 'semi;colon-123456', '', '../../etc/passwd', null]) {
    fails(out(b, token, cls, 'cara.cole@school.test', { eventId: bad }), 'bad-request');
  }
  fails(call(b, token, 'tripOut', { classId: cls.classId, email: 'cara.cole@school.test', at: iso(b.now()) }), 'bad-request');
  ok(b, out(b, token, cls, 'cara.cole@school.test', { eventId: 'abcdefgh' }));
  ok(b, out(b, token, cls, 'dev.dorn@school.test', { eventId: 'A'.repeat(64) }));
  fails(back(b, token, cls, eid()), 'not-found');
});

t('from a page that sends no sentAt, the tap time is kept within 10 minutes of the script clock; otherwise the script uses its own', () => {
  const { b, token, cls } = world();
  const t0 = b.now();
  const outAt = (email, at) => ok(b, out(b, token, cls, email, { at, sentAt: undefined })).trip.outAt;
  assert.equal(outAt('ann.able@school.test', iso(t0 - 9 * MIN - 59000)), iso(t0 - 9 * MIN - 59000));
  assert.equal(outAt('ben.best@school.test', iso(t0 - 10 * MIN - 1000)), iso(t0));
  assert.equal(outAt('cara.cole@school.test', iso(t0 + 11 * MIN)), iso(t0));
  assert.equal(outAt('dev.dorn@school.test', 'not a time'), iso(t0));
});

// The outbox holds taps while Wi-Fi is down. Each send carries sentAt, so the script keeps the time each tap waited.
t('taps that waited in the outbox keep their own times, however long the wait (up to 12 hours)', () => {
  const { b, token, cls, id } = world();
  const t0 = b.now();
  // Signed out while online; Wi-Fi drops; tapped back 5 minutes later; the sign-in goes out 20 minutes after that.
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(25 * MIN);
  let i = ok(b, back(b, token, cls, ann.eventId, { at: iso(t0 + 5 * MIN) })).trip;
  assert.deepEqual([i.inAt, i.minutes, i.result], [iso(t0 + 5 * MIN), 5, 'On time'], 'a 5-minute trip stays On time');
  // Both taps made offline (out, then back 20 minutes later), both sent 5 minutes after that.
  const tOut = b.now();
  const E = eid();
  b.advance(25 * MIN);
  const o = ok(b, out(b, token, cls, 'ben.best@school.test', { eventId: E, at: iso(tOut) })).trip;
  assert.equal(o.outAt, iso(tOut), 'the sign-out keeps its time too');
  i = ok(b, back(b, token, cls, E, { at: iso(tOut + 20 * MIN) })).trip;
  assert.deepEqual([i.inAt, i.minutes, i.result], [iso(tOut + 20 * MIN), 20, 'Very late'], 'a 20-minute trip is Very late, not 0 minutes');
  assert.deepEqual(logRow(b, id, E).row.slice(3, 7), [new Date(tOut), new Date(tOut + 20 * MIN), 20, 'Very late']);
  // A tap kept overnight-long, just under 12 hours, is still trusted.
  const cara = ok(b, out(b, token, cls, 'cara.cole@school.test')).trip;
  b.advance(12 * HOUR - MIN);
  i = ok(b, back(b, teacher(b), cls, cara.eventId, { at: cara.outAt })).trip;   // signed in again: 12 hours is a session
  assert.equal(i.inAt, cara.outAt);
});

t("the device clock's error cancels out: at + (script time - sentAt), never later than the script's clock", () => {
  const { b, token, cls } = world();
  // The page thinks it's 2 hours later than it is (its offset is wrong): at and sentAt are both 2 hours ahead.
  const skew = 2 * HOUR;
  const tap = b.now() - 3 * MIN;
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test', { at: iso(tap + skew), sentAt: iso(b.now() + skew) })).trip;
  assert.equal(ann.outAt, iso(tap), '3 minutes in the outbox, whatever the clock said');
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test', { at: iso(tap - skew), sentAt: iso(b.now() - skew) })).trip;
  assert.equal(ben.outAt, iso(tap), 'a clock behind works the same');
  // A tap stamped after its own send can't be in the future: the script's clock.
  const cara = ok(b, out(b, token, cls, 'cara.cole@school.test', { at: iso(b.now() + 5 * MIN), sentAt: iso(b.now()) })).trip;
  assert.equal(cara.outAt, iso(b.now()));
  // Every retry carries a fresh sentAt, so a tap retried later still gets its first time.
  const E = eid();
  const first = b.now();
  b.advance(15 * MIN);   // the first try never reached the script; this is the retry
  const dev = ok(b, out(b, token, cls, 'dev.dorn@school.test', { eventId: E, at: iso(first), sentAt: iso(b.now()) })).trip;
  assert.equal(dev.outAt, iso(first));
});

t('a tap more than 12 hours old, or with a sentAt that is no time, falls back to the 10-minute rule', () => {
  const { b, token, cls } = world();
  const t0 = b.now();
  const outAt = (email, fields) => ok(b, out(b, token, cls, email, fields)).trip.outAt;
  assert.equal(outAt('ann.able@school.test', { at: iso(t0 - 12 * HOUR - MIN), sentAt: iso(t0) }), iso(t0), 'too old: the script clock');
  assert.equal(outAt('ben.best@school.test', { at: iso(t0 - 5 * MIN), sentAt: 'soon' }), iso(t0 - 5 * MIN), 'no send time: within 10 minutes, kept');
  assert.equal(outAt('cara.cole@school.test', { at: iso(t0 - 30 * MIN), sentAt: null }), iso(t0), 'no send time, 30 minutes off: the script clock');
  assert.equal(outAt('dev.dorn@school.test', { at: 'not a time', sentAt: iso(t0) }), iso(t0));
});

t('tripIn is never before the time out', () => {
  const { b, token, cls } = world();
  const cara = ok(b, out(b, token, cls, 'cara.cole@school.test', { at: iso(b.now() - 5 * MIN) })).trip;
  const i = ok(b, back(b, token, cls, cara.eventId, { at: iso(b.now() - 8 * MIN) })).trip;
  assert.deepEqual([i.inAt, i.minutes, i.result], [cara.outAt, 0, 'On time']);
  // From an older page too.
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test', { sentAt: undefined })).trip;
  const j = ok(b, back(b, token, cls, ann.eventId, { at: iso(b.now() - 2 * MIN), sentAt: undefined })).trip;
  assert.deepEqual([j.inAt, j.minutes], [ann.outAt, 0]);
});

t('Classrooms keeps the class totals after each sign-in', () => {
  const { b, token, cls } = world();
  const trip = (email, minutes) => {
    const o = ok(b, out(b, token, cls, email)).trip;
    b.advance(minutes * MIN);
    ok(b, back(b, token, cls, o.eventId));
    b.advance(MIN);
    return o;
  };
  trip('ann.able@school.test', 3);
  trip('ben.best@school.test', 8);
  trip('cara.cole@school.test', 15);
  const dev = trip('dev.dorn@school.test', 9);
  ok(b, call(b, token, 'tripUpdate', { classId: cls.classId, eventId: dev.eventId, excused: true }));
  const last = trip('ann.able@school.test', 2);
  const row = classroomsRow(b, cls.classId).row;
  assert.deepEqual(row.slice(5, 11), [4, 0, 5, 1, 1, 1], 'Students, Class days, Sign-outs, Late, Very late, Late excused');
  assert.equal(row[12].getTime(), Date.parse(last.outAt), 'Last sign-out');
});

// ------------------------------------------------------------------------------------------------
// tripUpdate

t('tripUpdate excuses late trips only and keeps comments as plain text', () => {
  const { b, token, cls, id } = world();
  const upd = (eventId, fields) => call(b, token, 'tripUpdate', { classId: cls.classId, eventId, ...fields });
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(8 * MIN);
  const closed = ok(b, back(b, token, cls, ann.eventId)).trip;
  let u = ok(b, upd(ann.eventId, { excused: true })).trip;
  assert.deepEqual(u, { ...closed, excused: true });
  assert.equal(logRow(b, id, ann.eventId).row[7], true);
  u = ok(b, upd(ann.eventId, { comment: '  Went to the nurse  ' })).trip;
  assert.deepEqual([u.excused, u.comment], [true, 'Went to the nurse']);
  assert.equal(logRow(b, id, ann.eventId).row[8], 'Went to the nurse');
  u = ok(b, upd(ann.eventId, { excused: false })).trip;
  assert.deepEqual([u.excused, u.comment], [false, 'Went to the nurse']);
  for (const text of ['=cmd|"/c calc"!A1', '+1', '-2', '@x', '=1+1']) {
    u = ok(b, upd(ann.eventId, { comment: text })).trip;
    assert.equal(u.comment, text);
    const c = cell(b, id, 'Log', `I${logRow(b, id, ann.eventId).r}`);
    assert.deepEqual([c.value, c.formula], [text, ''], `comment ${text} is stored as text`);
  }
  const long = upd(ann.eventId, { comment: 'z'.repeat(501) });
  if (long.ok) assert.ok(long.trip.comment.length <= 500, 'a long comment is cut to 500 characters');
  else fails(long, 'bad-request');
  // On time and still out: no excusing.
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  fails(upd(ben.eventId, { excused: true }), 'bad-request', MSG.notExcusable);
  b.advance(3 * MIN);
  ok(b, back(b, token, cls, ben.eventId));
  fails(upd(ben.eventId, { excused: true }), 'bad-request', MSG.notExcusable);
  assert.equal(ok(b, upd(ben.eventId, { comment: 'Back quickly' })).trip.comment, 'Back quickly');
  fails(upd(eid(), { comment: 'nobody' }), 'not-found');
});

// ------------------------------------------------------------------------------------------------
// tripUndo

t('tripUndo deletes an open trip from the Log and Signed out now', () => {
  const { b, token, cls, id } = world();
  const undo = eventId => call(b, token, 'tripUndo', { classId: cls.classId, eventId });
  const done = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  b.advance(2 * MIN);
  ok(b, back(b, token, cls, done.eventId));
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  assert.deepEqual(ok(b, undo(ann.eventId)), { ok: true, serverTime: iso(b.now()), undone: 'out' });
  assert.equal(logRow(b, id, ann.eventId), null);
  assert.equal(signedOutRow(b, ann.eventId), null);
  assert.deepEqual(ok(b, call(b, token, 'getClass', { classId: cls.classId })).open, []);
  assert.equal(ok(b, undo(ann.eventId)).undone, 'none');
  assert.equal(classroomsRow(b, cls.classId).row[7], 1, 'Sign-outs after the undo');
  ok(b, out(b, token, cls, 'ann.able@school.test'));
});

t('tripUndo reopens a trip signed in within the last 30 minutes, timer still from the time out', () => {
  const { b, token, cls, id } = world();
  const t0 = b.now();
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(8 * MIN);
  ok(b, back(b, token, cls, ann.eventId));
  ok(b, call(b, token, 'tripUpdate', { classId: cls.classId, eventId: ann.eventId, excused: true }));
  assert.equal(classroomsRow(b, cls.classId).row[7], 1);
  b.advance(29 * MIN);
  assert.equal(ok(b, call(b, token, 'tripUndo', { classId: cls.classId, eventId: ann.eventId })).undone, 'in');
  const row = logRow(b, id, ann.eventId).row;
  assert.deepEqual(row.slice(3, 8), [new Date(t0), '', '', 'Out', false]);
  const so = signedOutRow(b, ann.eventId);
  assert.ok(so, 'back in Signed out now');
  assert.deepEqual(so.row.slice(5, 8), [new Date(t0), soMinutes(so.r), soStatus(so.r)]);
  assert.deepEqual(ok(b, call(b, token, 'getClass', { classId: cls.classId })).open, [ann]);
  assert.deepEqual(classroomsRow(b, cls.classId).row.slice(7, 11), [1, 0, 0, 0], 'stats updated');
  b.advance(MIN);
  const again = ok(b, back(b, token, cls, ann.eventId)).trip;
  assert.deepEqual([again.minutes, again.result, again.excused], [38, 'Very late', false]);
});

// In real Apps Script two copies of one request can overlap (a retry after a dropped connection, two open tabs). The
// second copy read the script properties when it started, before the first set its undo mark.
t('a retried undo of a sign-in reads the undo mark fresh, so it never deletes the reopened trip', () => {
  const { b, token, cls, id } = world();
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(8 * MIN);
  ok(b, back(b, token, cls, ann.eventId));
  const before = b.mock.properties();   // what the overlapping copy saw when it started
  const undo = () => call(b, token, 'tripUndo', { classId: cls.classId, eventId: ann.eventId });
  assert.equal(ok(b, undo()).undone, 'in');
  const store = b.mock.globals.PropertiesService.getScriptProperties();
  const getProperties = store.getProperties;
  store.getProperties = () => Object.assign({}, before);
  try {
    assert.equal(ok(b, undo()).undone, 'in', 'the second copy is a retry of the first');
  } finally {
    store.getProperties = getProperties;
  }
  assert.equal(logRow(b, id, ann.eventId).row[6], 'Out', 'the trip is still in the Log');
  assert.ok(signedOutRow(b, ann.eventId), 'and the student still shows as out');
  // Signing them in clears the mark, even from a request whose copy of the properties never had it.
  store.getProperties = () => Object.assign({}, before);
  try {
    b.advance(MIN);
    ok(b, back(b, token, cls, ann.eventId));
  } finally {
    store.getProperties = getProperties;
  }
  assert.ok(!Object.keys(b.mock.properties()).some(k => k.startsWith('undoneIn:')), 'no undo mark left behind');
});

t('an undo marked reopen (the page undoing a sign-in) never deletes a trip that is out, mark or no mark', () => {
  const { b, token, cls, id } = world();
  const undo = (eventId, fields) => call(b, token, 'tripUndo', Object.assign({ classId: cls.classId, eventId }, fields || {}));
  const store = b.mock.globals.PropertiesService.getScriptProperties();
  const marks = () => Object.keys(b.mock.properties()).filter(k => k.startsWith('undoneIn:'));
  // Reopened, then its mark gone (cleared after a day, say): a late retry of the same undo leaves the trip alone.
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(4 * MIN);
  ok(b, back(b, token, cls, ann.eventId));
  assert.equal(ok(b, undo(ann.eventId, { reopen: true })).undone, 'in');
  marks().forEach(k => store.deleteProperty(k));
  assert.equal(ok(b, undo(ann.eventId, { reopen: true })).undone, 'in');
  assert.equal(logRow(b, id, ann.eventId).row[6], 'Out', 'still in the Log');
  assert.ok(signedOutRow(b, ann.eventId), 'and on Signed out now');
  // A sign-in that never got through, then its undo: the student stays out, as the teacher wanted.
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  assert.equal(ok(b, undo(ben.eventId, { reopen: true })).undone, 'in');
  assert.ok(logRow(b, id, ben.eventId) && signedOutRow(b, ben.eventId));
  // Only true counts; without it an open trip's undo still deletes it.
  assert.equal(ok(b, undo(ben.eventId, { reopen: 'yes' })).undone, 'out');
  assert.equal(logRow(b, id, ben.eventId), null);
  assert.equal(ok(b, undo(ben.eventId, { reopen: true })).undone, 'none');
});

t('a trip deleted or closed by hand in the Log leaves Signed out now at the next tap or undo', () => {
  const { b, token, cls, id } = world();
  const log = tab(b, id, 'Log');
  const open = () => ok(b, call(b, token, 'getClass', { classId: cls.classId })).open.map(x => x.name);
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  const cara = ok(b, out(b, token, cls, 'cara.cole@school.test')).trip;
  const dev = ok(b, out(b, token, cls, 'dev.dorn@school.test')).trip;
  // Ann: deleted from the Log, then tapped in. Ben: deleted, then undone. Cara: closed by hand, then tapped in.
  log.deleteRow(logRow(b, id, ann.eventId).r);
  log.deleteRow(logRow(b, id, ben.eventId).r);
  const r = logRow(b, id, cara.eventId).r;
  log.getRange(r, 5, 1, 3).setValues([[new Date(b.now()), 0, 'On time']]);
  fails(back(b, token, cls, ann.eventId), 'not-found');
  assert.equal(ok(b, call(b, token, 'tripUndo', { classId: cls.classId, eventId: ben.eventId })).undone, 'none');
  assert.equal(ok(b, back(b, token, cls, cara.eventId)).trip.result, 'On time');
  assert.deepEqual([signedOutRow(b, ann.eventId), signedOutRow(b, ben.eventId), signedOutRow(b, cara.eventId)], [null, null, null]);
  assert.deepEqual(open(), ['Dev Dorn'], 'only the student really out');
  ok(b, out(b, token, cls, 'ann.able@school.test'), 'and Ann can be signed out again');
  // Another teacher can't clear this class's rows by sending its event IDs with a class of their own.
  const kim = teacher(b, 'kim.other@school.test', 'Kim Other');
  const theirs = newClass(b, kim, { name: 'Biology', teacherName: 'Mr. Other' }).cls;
  fails(back(b, kim, theirs, dev.eventId), 'not-found');
  assert.equal(ok(b, call(b, kim, 'tripUndo', { classId: theirs.classId, eventId: dev.eventId })).undone, 'none');
  assert.ok(signedOutRow(b, dev.eventId), "Dev is still out in Pat's class");
});

t("tripUndo refuses trips signed in more than 30 minutes ago or closed automatically; unknown trips are 'none'", () => {
  const { b, token, cls, id } = world();
  const undo = eventId => call(b, token, 'tripUndo', { classId: cls.classId, eventId });
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.advance(3 * MIN);
  ok(b, back(b, token, cls, ann.eventId));
  const before = logRow(b, id, ann.eventId).row;
  b.advance(31 * MIN);
  fails(undo(ann.eventId), 'bad-request', MSG.noUndo);
  assert.deepEqual(logRow(b, id, ann.eventId).row, before);
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  b.setNow(kw('2026-12-15', '17:00'));
  b.run('closeOut');
  fails(undo(ben.eventId), 'bad-request', MSG.noUndo);
  assert.deepEqual(ok(b, undo(eid())), { ok: true, serverTime: iso(b.now()), undone: 'none' });
});

// ------------------------------------------------------------------------------------------------
// getOut

t('getOut is for teachers and admins: every open trip in the school, oldest first; the admin sheet link for admins only', () => {
  const b = loadBackend();
  const pat = teacher(b);
  const a = newClass(b, pat).cls;
  const kim = teacher(b, 'kim.other@school.test', 'Kim Other');
  const c = newClass(b, kim, { name: 'Biology, Period 2', room: '112', teacherName: 'Mr. Other', students: [{ name: 'Xavi Young', email: 'xavi.young@school.test' }] }).cls;
  const t0 = b.now();
  const ann = ok(b, out(b, pat, a, 'ann.able@school.test')).trip;
  b.advance(MIN);
  const xavi = ok(b, out(b, kim, c, 'xavi.young@school.test', { at: iso(b.now() - 9 * MIN) })).trip;
  b.advance(MIN);
  const ben = ok(b, out(b, pat, a, 'ben.best@school.test')).trip;
  tab(b, adminId(b), 'Signed out now').appendRow(['Written by hand', 'hand@school.test']);
  // Someone with no class and not on the Admins tab (a student, say) gets nothing.
  fails(call(b, teacher(b, 'no.class@school.test', 'No Class'), 'getOut'), 'forbidden', 'This page is for teachers and administrators.');
  const admin = teacher(b, 'admin@school.test', 'Admin');
  const r = ok(b, call(b, admin, 'getOut'));
  const row = (trip, cls, teacherName) => ({ eventId: trip.eventId, classId: cls.classId, name: trip.name, email: trip.email, teacherName, className: cls.name, room: cls.room, outAt: trip.outAt });
  assert.deepEqual(r.rows, [row(xavi, c, 'Mr. Other'), row(ann, a, 'Ms. Teacher'), row(ben, a, 'Ms. Teacher')]);
  // A teacher sees the same list, every class's, but not the admin sheet.
  const seen = ok(b, call(b, pat, 'getOut'));
  assert.deepEqual(seen.rows, r.rows);
  assert.equal('adminSheetUrl' in seen, false, 'only admins get the admin sheet link');
  assert.equal(xavi.outAt, iso(t0 + MIN - 9 * MIN));
  assert.deepEqual(r.thresholds, { lateMinutes: 7, veryLateMinutes: 14 });
  assert.equal(r.adminSheetUrl, adminUrl(b));
  // An admin added to the Admins tab by hand.
  tab(b, adminId(b), 'Admins').appendRow(['  Dean@School.test ', 'Added by hand']);
  const dean = b.signIn('dean@school.test', 'Dean');
  assert.equal(dean.answer.user.isAdmin, true);
  assert.equal(ok(b, call(b, dean.token, 'getOut')).rows.length, 3);
});

// ------------------------------------------------------------------------------------------------
// closeOut()

t('closeOut at the close-out time closes trips that began before it, as Very late with a note', () => {
  const { b, token, cls, id } = world();
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.setNow(kw('2026-12-15', '16:50'));
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  ok(b, call(b, token, 'tripUpdate', { classId: cls.classId, eventId: ben.eventId, comment: 'Went to the nurse' }));
  b.setNow(kw('2026-12-15', '16:59'));
  b.run('closeOut');
  assert.ok(signedOutRow(b, ann.eventId) && signedOutRow(b, ben.eventId), 'nothing closes before 17:00');
  b.setNow(kw('2026-12-15', '17:00'));
  b.run('closeOut');
  for (const [trip, comment] of [[ann, MSG.auto], [ben, `Went to the nurse · ${MSG.auto}`]]) {
    const row = logRow(b, id, trip.eventId).row;
    assert.deepEqual(row.slice(4, 9), ['', '', 'Very late', false, comment], trip.name);
    assert.equal(signedOutRow(b, trip.eventId), null);
  }
  assert.deepEqual(classroomsRow(b, cls.classId).row.slice(7, 11), [2, 0, 2, 0], 'counted as Very late, unexcused');
  const late = ok(b, back(b, token, cls, ann.eventId)).trip;
  assert.deepEqual([late.result, late.inAt, late.minutes, late.excused, late.comment], ['Very late', iso(b.now()), 390, false, ''], 'a real sign-in after close-out records its time');
  // A trip begun after 17:00 waits until the next day.
  b.setNow(kw('2026-12-15', '17:10'));
  const cara = ok(b, out(b, token, cls, 'cara.cole@school.test')).trip;
  b.setNow(kw('2026-12-15', '17:30'));
  b.run('closeOut');
  assert.ok(signedOutRow(b, cara.eventId), 'begun after the close-out time: still open');
  b.setNow(kw('2026-12-16', '07:00'));
  b.run('closeOut');
  assert.equal(signedOutRow(b, cara.eventId), null);
  assert.equal(logRow(b, id, cara.eventId).row[6], 'Very late');
});

t('a sign-in that waited in the outbox past close-out replaces the automatic close with its real time', () => {
  const { b, token, cls, id } = world({ now: kw('2026-12-15', '16:50') });
  const upd = (eventId, fields) => ok(b, call(b, token, 'tripUpdate', { classId: cls.classId, eventId, ...fields }));
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  upd(ann.eventId, { comment: 'Went to the nurse' });
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  const cara = ok(b, out(b, token, cls, 'cara.cole@school.test')).trip;
  const dev = ok(b, out(b, token, cls, 'dev.dorn@school.test')).trip;
  const tapped = kw('2026-12-15', '16:55');   // every one tapped back at 16:55, and the laptop closed before sending
  b.setNow(kw('2026-12-15', '17:00'));
  b.run('closeOut');
  assert.deepEqual(classroomsRow(b, cls.classId).row.slice(7, 10), [4, 0, 4], 'all four closed as Very late');
  // Before the sign-ins arrive, the teacher has excused Ben's trip and rewritten Cara's comment: those stay as they are.
  upd(ben.eventId, { excused: true });
  upd(cara.eventId, { comment: 'Came back, I think' });
  b.setNow(kw('2026-12-15', '17:20'));
  const sent = { at: iso(tapped), sentAt: iso(b.now()) };
  const a = ok(b, back(b, token, cls, ann.eventId, sent)).trip;
  assert.deepEqual([a.inAt, a.minutes, a.result, a.excused, a.comment], [iso(tapped), 5, 'On time', false, 'Went to the nurse']);
  assert.deepEqual(logRow(b, id, ann.eventId).row.slice(4, 9), [new Date(tapped), 5, 'On time', false, 'Went to the nurse']);
  assert.deepEqual(ok(b, back(b, token, cls, ann.eventId, { at: iso(tapped), sentAt: iso(b.now() + MIN) })).trip, a, 'a retry answers the same');
  const bn = ok(b, back(b, token, cls, ben.eventId, sent)).trip;
  assert.deepEqual([bn.inAt, bn.result, bn.excused], [null, 'Very late', true], 'excused by the teacher: left alone');
  const c = ok(b, back(b, token, cls, cara.eventId, sent)).trip;
  assert.deepEqual([c.inAt, c.result, c.comment], [null, 'Very late', 'Came back, I think'], 'edited by the teacher: left alone');
  // A page from before sentAt: a tap 25 minutes old can't be trusted, so the automatic close stays.
  const d = ok(b, back(b, token, cls, dev.eventId, { at: iso(tapped), sentAt: undefined })).trip;
  assert.deepEqual([d.inAt, d.result, d.comment], [null, 'Very late', MSG.auto]);
  assert.deepEqual(classroomsRow(b, cls.classId).row.slice(7, 11), [4, 0, 2, 1], 'Sign-outs, Late, Very late (Cara, Dev), Late excused (Ben)');
});

t("closeOut closes earlier days' trips at any hour and leaves later trips alone", () => {
  const { b, cls, id } = world();
  let token = teacher(b);
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.setNow(kw('2026-12-16', '08:00'));
  token = teacher(b);
  const ben = ok(b, out(b, token, cls, 'ben.best@school.test')).trip;
  b.setNow(kw('2026-12-16', '09:00'));
  b.run('closeOut');
  assert.equal(logRow(b, id, ann.eventId).row[6], 'Very late');
  assert.equal(signedOutRow(b, ann.eventId), null);
  assert.equal(logRow(b, id, ben.eventId).row[6], 'Out');
  assert.ok(signedOutRow(b, ben.eventId));
  assert.deepEqual(ok(b, call(b, token, 'getClass', { classId: cls.classId })).open.map(x => x.eventId), [ben.eventId]);
});

t('closeOut reads the close-out time from Settings, as text or as a time, else 17:00', () => {
  const cases = [
    [s => s.getRange('B4').setValue('15:30'), '15:29', '15:30'],
    [s => { s.getRange('B4').setNumberFormat('h:mm'); s.getRange('B4').setValue('14:00'); }, '13:59', '14:00'],
    [s => s.getRange('B4').setValue('soon'), '16:59', '17:00'],
    [s => s.getRange('B4').setValue('4:30 PM'), '16:29', '16:30'],
    [s => s.getRange('B4').setValue(' 4:30pm '), '16:29', '16:30'],
    [s => s.getRange('B4').setValue('3:15 p.m.'), '15:14', '15:15'],
    [s => s.getRange('B4').setValue('12:30 PM'), '12:29', '12:30'],
    [s => s.getRange('B4').setValue('13:00 PM'), '16:59', '17:00'],
    [s => s.getRange('B4').setValue('0:30 AM'), '16:59', '17:00'],
  ];
  for (const [set, before, at] of cases) {
    const { b, token, cls } = world({ now: kw('2026-12-15', '09:00') });
    set(tab(b, adminId(b), 'Settings'));
    const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
    b.setNow(kw('2026-12-15', before));
    b.run('closeOut');
    assert.ok(signedOutRow(b, ann.eventId), `still open at ${before}`);
    b.setNow(kw('2026-12-15', at));
    b.run('closeOut');
    assert.equal(signedOutRow(b, ann.eventId), null, `closed at ${at}`);
  }
});

t('closeOut drops Signed out now rows whose Log row or class is gone', () => {
  const b = loadBackend();
  const token = teacher(b);
  const a = newClass(b, token, { name: 'Period 3' });
  const c = newClass(b, token, { name: 'Period 5' });
  const ann = ok(b, out(b, token, a.cls, 'ann.able@school.test')).trip;
  const ben = ok(b, out(b, token, c.cls, 'ben.best@school.test')).trip;
  const cara = ok(b, out(b, token, a.cls, 'cara.cole@school.test')).trip;
  tab(b, a.id, 'Log').deleteRow(logRow(b, a.id, ann.eventId).r);
  tab(b, adminId(b), 'Classrooms').deleteRow(classroomsRow(b, c.cls.classId).r);
  b.setNow(kw('2026-12-15', '17:05'));
  b.run('closeOut');
  assert.equal(dataRows(b, adminId(b), 'Signed out now').length, 0);
  assert.equal(logRow(b, a.id, cara.eventId).row[6], 'Very late');
  assert.ok(ben.eventId);
});

t("closeOut keeps the rows of a class sheet that won't open, and closes them on a later run", () => {
  const b = loadBackend();
  const token = teacher(b);
  const a = newClass(b, token, { name: 'Period 3' });
  const c = newClass(b, token, { name: 'Period 5' });
  const ann = ok(b, out(b, token, a.cls, 'ann.able@school.test')).trip;
  const ben = ok(b, out(b, token, c.cls, 'ben.best@school.test')).trip;
  const S = b.mock.globals.SpreadsheetApp;
  const openById = S.openById;
  S.openById = sid => { if (sid === a.id) throw new Error('Service Spreadsheets failed while accessing document'); return openById(sid); };
  b.setNow(kw('2026-12-15', '17:05'));
  b.run('closeOut');
  assert.ok(signedOutRow(b, ann.eventId), "Ann's row stays: it's the only way back to her trip");
  assert.equal(logRow(b, a.id, ann.eventId).row[6], 'Out');
  assert.equal(signedOutRow(b, ben.eventId), null, 'the other class closes as usual');
  assert.equal(logRow(b, c.id, ben.eventId).row[6], 'Very late');
  S.openById = openById;
  b.setNow(kw('2026-12-15', '18:05'));
  b.run('closeOut');
  assert.equal(signedOutRow(b, ann.eventId), null);
  assert.deepEqual(logRow(b, a.id, ann.eventId).row.slice(6, 9), ['Very late', false, MSG.auto]);
});

t("closeOut gives up on trips over 3 days old whose class sheet won't open, and logs it", () => {
  const { b, token, cls, id } = world();
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  const S = b.mock.globals.SpreadsheetApp;
  const openById = S.openById;
  S.openById = sid => { if (sid === id) throw new Error('No item with the given ID could be found.'); return openById(sid); };
  b.setNow(kw('2026-12-18', '10:29'));
  b.run('closeOut');
  assert.ok(signedOutRow(b, ann.eventId), 'just under 3 days: still kept');
  b.setNow(kw('2026-12-18', '10:31'));
  b.run('closeOut');
  assert.equal(signedOutRow(b, ann.eventId), null);
  assert.ok(b.logs.error.some(l => l.includes('gave up on 1 trip')), 'the give-up is logged');
});

t('closeOut clears undo and createClass marks after a day, and logs a sheet that was built but never registered', () => {
  const { b, token, cls } = world();
  const store = b.mock.globals.PropertiesService.getScriptProperties();
  const t0 = b.now();
  store.setProperty('undoneIn:old-event-0001', String(t0 - 25 * HOUR));
  store.setProperty('undoneIn:new-event-0001', String(t0 - HOUR));
  store.setProperty('createClass:old-request-1', JSON.stringify({ email: 'pat.teacher@school.test', state: 'done', at: t0 - 25 * HOUR, classId: cls.classId }));
  store.setProperty('createClass:lost-request', JSON.stringify({ email: 'pat.teacher@school.test', state: 'built', at: t0 - 25 * HOUR, sheetId: 'lost-sheet-id' }));
  store.setProperty('createClass:new-request-1', JSON.stringify({ email: 'pat.teacher@school.test', state: 'done', at: t0 - HOUR, classId: cls.classId }));
  b.run('closeOut');
  const marks = Object.keys(b.mock.properties()).filter(k => /^(undoneIn|createClass):/.test(k)).sort();
  assert.deepEqual(marks, ['createClass:new-request-1', 'undoneIn:new-event-0001']);
  assert.ok(b.logs.error.some(l => l.includes('built but never added') && l.includes('lost-sheet-id')));
  ok(b, out(b, token, cls, 'ann.able@school.test'));
});

t('closeOut skips its run when the lock is taken', () => {
  const { b, token, cls } = world();
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  b.mock.setLockAvailable(false);
  b.setNow(kw('2026-12-15', '17:30'));
  b.run('closeOut');
  assert.ok(signedOutRow(b, ann.eventId), 'nothing closed');
  b.mock.setLockAvailable(true);
  b.run('closeOut');
  assert.equal(signedOutRow(b, ann.eventId), null);
});

// ------------------------------------------------------------------------------------------------
// The lock, errors, and opening each sheet once

t('when the script lock is taken, writes answer busy and reads go on', () => {
  const { b, token, cls } = world();
  const admin = teacher(b, 'admin@school.test', 'Admin');
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  b.mock.setLockAvailable(false);
  fails(out(b, token, cls, 'ben.best@school.test'), 'busy');
  fails(back(b, token, cls, ann.eventId), 'busy');
  fails(call(b, token, 'tripUpdate', { classId: cls.classId, eventId: ann.eventId, comment: 'x' }), 'busy');
  fails(call(b, token, 'tripUndo', { classId: cls.classId, eventId: ann.eventId }), 'busy');
  fails(call(b, token, 'createClass', { name: 'Another', room: '', teacherName: 'Ms. Teacher', students: STUDENTS }), 'busy');
  ok(b, call(b, token, 'me'));
  ok(b, call(b, admin, 'getOut'));
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));   // today is already in Days: nothing to write
  b.setNow(kw('2026-12-16', '08:00'));
  const t2 = teacher(b);
  fails(call(b, t2, 'getClass', { classId: cls.classId }), 'busy');   // a new day needs writing
  b.mock.setLockAvailable(true);
  ok(b, call(b, t2, 'getClass', { classId: cls.classId }));
  ok(b, out(b, t2, cls, 'ben.best@school.test'));
});

t('every locked step saves its sheet writes (flush) before releasing the lock, even when it fails partway', () => {
  const { b, token, cls } = world();
  const events = [];
  const S = b.mock.globals.SpreadsheetApp;
  S.flush = () => { events.push(b.mock.lockHeld() ? 'flush (locked)' : 'flush (unlocked)'); };
  const lock = b.mock.globals.LockService.getScriptLock();
  const release = lock.releaseLock;
  lock.releaseLock = () => { events.push('release'); release(); };
  const check = (label, fn) => {
    events.length = 0;
    fn();
    assert.deepEqual(events, ['flush (locked)', 'release'], label);
  };
  let ann;
  check('tripOut', () => { ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip; });
  check('a refused tripOut', () => fails(out(b, token, cls, 'ann.able@school.test'), 'already-out'));
  b.advance(8 * MIN);
  check('tripIn', () => ok(b, back(b, token, cls, ann.eventId)));
  check('tripUpdate', () => ok(b, call(b, token, 'tripUpdate', { classId: cls.classId, eventId: ann.eventId, excused: true })));
  check('tripUndo', () => ok(b, call(b, token, 'tripUndo', { classId: cls.classId, eventId: ann.eventId })));
  check('getClass (a new day to write)', () => ok(b, call(b, token, 'getClass', { classId: cls.classId })));
  check('closeOut', () => { b.setNow(kw('2026-12-15', '17:30')); b.run('closeOut'); });
  check('setup', () => b.run('setup'));
  // A flush that fails still lets the lock go.
  S.flush = () => { throw new Error('stand-in flush failure'); };
  b.setNow(kw('2026-12-16', '08:00'));
  fails(out(b, teacher(b), cls, 'ben.best@school.test'), 'server');
  assert.equal(b.mock.lockHeld(), false);
});

t('the script lock is released after every request', () => {
  const { b, token, cls } = world();
  assert.equal(b.mock.lockHeld(), false, 'after setup and createClass');
  const ann = ok(b, out(b, token, cls, 'ann.able@school.test')).trip;
  assert.equal(b.mock.lockHeld(), false, 'after tripOut');
  fails(out(b, token, cls, 'ann.able@school.test'), 'already-out');
  assert.equal(b.mock.lockHeld(), false, 'after a refused tripOut');
  b.advance(8 * MIN);
  ok(b, back(b, token, cls, ann.eventId));
  ok(b, call(b, token, 'tripUpdate', { classId: cls.classId, eventId: ann.eventId, excused: true }));
  ok(b, call(b, token, 'tripUndo', { classId: cls.classId, eventId: ann.eventId }));
  ok(b, call(b, token, 'getClass', { classId: cls.classId }));
  assert.equal(b.mock.lockHeld(), false);
  b.run('closeOut');
  assert.equal(b.mock.lockHeld(), false, 'after closeOut');
});

t("a missing admin tab says to put the old one back, not to run setup (that would make it empty)", () => {
  const { b, token } = world();
  const ss = b.mock.globals.SpreadsheetApp.openById(adminId(b));
  ss.deleteSheet(ss.getSheetByName('Classrooms'));
  const r = fails(call(b, token, 'me'), 'server');
  assert.equal(r.error, 'The OnTime Admin sheet has no "Classrooms" tab. Rename it back, or restore it from the sheet\'s version history.');
  assert.doesNotMatch(r.error, /setup/);
});

t('an unexpected error answers server in plain words and logs the real error', () => {
  const { b, token, cls } = world();
  b.mock.globals.LockService.getScriptLock = () => { throw new Error('stand-in failure 4711'); };
  const r = fails(out(b, token, cls, 'ann.able@school.test'), 'server', MSG.server);
  assert.ok(!r.error.includes('4711'));
  assert.ok(b.logs.error.join('\n').includes('stand-in failure 4711'), 'console.error has the real error');
  // A sheet that won't open is a server error too, in plain words.
  const c = loadBackend();
  const t2 = teacher(c);
  c.mock.globals.SpreadsheetApp.openById = () => { throw new Error('stand-in failure 4712'); };
  assert.ok(!fails(call(c, t2, 'me'), 'server').error.includes('4712'));
});

t('each request opens each spreadsheet at most once', () => {
  const { b, token, cls } = world();
  const admin = teacher(b, 'admin@school.test', 'Admin');
  const S = b.mock.globals.SpreadsheetApp;
  const open = S.openById;
  let counts = {};
  S.openById = id => { counts[id] = (counts[id] || 0) + 1; return open(id); };
  const check = (label, fn) => {
    counts = {};
    ok(b, fn());
    const what = id => (id === adminId(b) ? 'the admin sheet' : id === staffId(b) ? 'the Staff sheet' : 'the class sheet');
    for (const [id, n] of Object.entries(counts)) assert.ok(n <= 1, `${label} opened ${what(id)} ${n} times`);
  };
  check('getClass', () => call(b, token, 'getClass', { classId: cls.classId }));
  let ann;
  check('tripOut', () => { const r = out(b, token, cls, 'ann.able@school.test'); ann = r.trip; return r; });
  b.advance(8 * MIN);
  check('tripIn', () => back(b, token, cls, ann.eventId));
  check('tripUpdate', () => call(b, token, 'tripUpdate', { classId: cls.classId, eventId: ann.eventId, excused: true }));
  check('tripUndo', () => call(b, token, 'tripUndo', { classId: cls.classId, eventId: ann.eventId }));
  check('me', () => call(b, token, 'me'));
  check('getOut', () => call(b, admin, 'getOut'));
  staffTab(b).getRange('B2').setValue('correct horse 42');   // Pat's row on the staff list gets a password
  check('passwordSession', () => pwSignIn(b, 'pat.teacher@school.test', 'correct horse 42'));
  const pw = pwTeacher(b);
  check('getClass with a password session', () => call(b, pw, 'getClass', { classId: cls.classId }));
  check('tripOut with a password session', () => out(b, pw, cls, 'ben.best@school.test'));
});
