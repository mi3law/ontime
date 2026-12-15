// Tests for demo mode's backend (dev/demo-backend.js): the real apps-script/Code.js in a fake page window, the Google
// stand-in, the seeded sample data and the localStorage round trip. The clock is fixed (Tuesday 15 December 2026,
// 10:30 in Kuwait) and the fake latency is 0, so every run sees the same demo.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { codeExists, CODE_PATH, ROOT } = require('./helpers/backend.js');
const { createDemo, STATE_KEY } = require('../dev/demo-backend.js');

const SKIP = codeExists() ? false : 'apps-script/Code.js is not written yet';
const t = (name, fn) => test(name, { skip: SKIP }, fn);

const MIN = 60 * 1000;
const NOW = Date.parse('2026-12-15T07:30:00Z');
const kw = (day, hm) => Date.parse(`${day}T${hm}:00+03:00`);
const CONFIG = { googleClientId: '123456789012-demo0client0for0tests0only00.apps.googleusercontent.com', scriptUrl: '' };
const AUTO = 'Not signed back in (closed automatically)';
const RIVERA = 'ms.rivera@demo.school', CHEN = 'mr.chen@demo.school', NEW = 'new.teacher@demo.school';

function memoryStorage(initial) {
  const data = new Map(Object.entries(initial || {}));
  return {
    get length() { return data.size; },
    key: i => Array.from(data.keys())[i] || null,
    getItem: k => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(String(k), String(v)); },
    removeItem: k => { data.delete(k); },
    clear: () => data.clear(),
    keys: () => Array.from(data.keys()),
  };
}
const quiet = { log() {}, info() {}, warn() {}, error() {} };

// A page window as the browser would have it after loading apps-script/Code.js.
function pageWindow(storage) {
  const win = vm.createContext({ console: quiet, localStorage: storage, ONTIME_CONFIG: CONFIG });
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), win, { filename: 'Code.js' });
  return win;
}
async function startDemo({ storage = memoryStorage(), clock = { now: NOW }, delayMs = 0 } = {}) {
  const win = pageWindow(storage);
  const demo = createDemo({ window: win, storage, config: CONFIG, delayMs, now: () => clock.now });
  await demo.ready;
  return { demo, win, storage, clock };
}
async function signIn(demo, email) {
  const a = await demo.handle({ action: 'session', idToken: demo.idTokenFor(email) });
  assert.equal(a.ok, true, `${email}: ${JSON.stringify(a)}`);
  return a;
}
const ask = (demo, token, action, fields) => demo.handle(Object.assign({ action, session: token }, fields || {}));
const minutesOut = (trips, now) => trips.map(x => Math.round((now - Date.parse(x.outAt)) / MIN)).sort((a, b) => a - b);
const byName = (classes, name) => classes.find(c => c.name === name);
const sheetId = cls => /\/spreadsheets\/d\/([^/]+)\//.exec(cls.sheetUrl)[1];
// A Days cell as yyyy-MM-dd in Kuwait (UTC+3), whether the script wrote text or a Date.
const dayText = v => (Object.prototype.toString.call(v) === '[object Date]' ? new Date(v.getTime() + 3 * 60 * MIN).toISOString().slice(0, 10) : String(v).trim().slice(0, 10));
const tabValues = (win, cls, name) => win.SpreadsheetApp.openById(sheetId(cls)).getSheetByName(name).getDataRange().getValues();

// One seeded demo shared by the tests that only read.
let shared = null;
const seeded = () => (shared = shared || startDemo());

t('the three demo accounts sign in: Rivera (admin, two classes), Chen (one class), New Teacher (none)', async () => {
  const { demo } = await seeded();
  assert.deepEqual(demo.accounts.map(a => [a.email, a.name]), [[RIVERA, 'Ms. Rivera'], [CHEN, 'Mr. Chen'], [NEW, 'New Teacher']]);
  for (const a of demo.accounts) {
    assert.ok(a.label && a.description, `${a.email} has a label and a description`);
    assert.match(demo.idTokenFor(a.email), /^[\w-]+\.[\w-]+\.demo$/, 'shaped like a Google ID token, but made up and unsigned');
  }
  const r = await signIn(demo, RIVERA);
  assert.deepEqual(r.user, { email: RIVERA, name: 'Ms. Rivera', isAdmin: true, canCreateClasses: true });
  assert.deepEqual(r.classes.map(c => c.name).sort(), ['English 10, Period 3', 'English 11, Period 5']);
  assert.deepEqual(r.classes.map(c => [c.room, c.teacherName]), [['204', 'Ms. Rivera'], ['204', 'Ms. Rivera']]);
  assert.equal(byName(r.classes, 'English 10, Period 3').studentCount, 24);
  assert.equal(byName(r.classes, 'English 11, Period 5').studentCount, 20);
  assert.deepEqual(['English 10, Period 3', 'English 11, Period 5'].map(name => byName(r.classes, name).block), ['CD', 'EF'], 'each class has its block');
  assert.ok(r.adminSheetUrl, 'the admin gets the admin sheet link');
  const c = await signIn(demo, CHEN);
  assert.deepEqual([c.user.isAdmin, c.classes.map(x => [x.name, x.room, x.studentCount, x.teacherName])], [false, [['Biology, Period 2', '112', 22, 'Mr. Chen']]]);
  assert.equal(c.classes[0].block, 'AB');
  const n = await signIn(demo, NEW);
  assert.deepEqual([n.user.name, n.user.isAdmin, n.classes], ['New Teacher', false, []]);
});

t('every demo account signs in with the demo password too; a wrong one is refused', async () => {
  const { demo } = await seeded();
  assert.equal(demo.password, 'ontime-demo');
  for (const a of demo.accounts) {
    const r = await demo.handle({ action: 'passwordSession', email: a.email, password: demo.password });
    assert.equal(r.ok, true, `${a.email}: ${JSON.stringify(r)}`);
    assert.deepEqual([r.user.email, r.user.name], [a.email, a.name]);
    assert.equal((await ask(demo, r.session.token, 'me')).ok, true);
  }
  const wrong = await demo.handle({ action: 'passwordSession', email: CHEN, password: 'not-the-password' });
  assert.deepEqual([wrong.ok, wrong.code], [false, 'auth']);
});

t('right now: Period 3 has three out (2, 9, 16 min), Period 5 one (40 min), Biology two (5, 15 min)', async () => {
  const { demo, clock } = await seeded();
  const r = await signIn(demo, RIVERA);
  const p3 = await ask(demo, r.session.token, 'getClass', { classId: byName(r.classes, 'English 10, Period 3').classId });
  const p5 = await ask(demo, r.session.token, 'getClass', { classId: byName(r.classes, 'English 11, Period 5').classId });
  assert.deepEqual(minutesOut(p3.open, clock.now), [2, 9, 16]);
  assert.deepEqual(minutesOut(p3.otherOpen, clock.now), [40], 'Period 5 shows as "Still out from"');
  assert.deepEqual(minutesOut(p5.open, clock.now), [40]);
  assert.deepEqual(minutesOut(p5.otherOpen, clock.now), [2, 9, 16]);
  const names = new Set(p3.roster.map(s => s.name));
  for (const trip of p3.open) assert.ok(names.has(trip.name), `${trip.name} is on the Period 3 roster`);
  const c = await signIn(demo, CHEN);
  const bio = await ask(demo, c.session.token, 'getClass', { classId: c.classes[0].classId });
  assert.deepEqual(minutesOut(bio.open, clock.now), [5, 15]);
  assert.deepEqual(bio.otherOpen, []);
  assert.equal(bio.roster.length, 22);
});

t('getOut shows Rivera all six students out, oldest first; Chen, a teacher, sees them too but not the admin sheet', async () => {
  const { demo, clock } = await seeded();
  const r = await signIn(demo, RIVERA);
  const all = await ask(demo, r.session.token, 'getOut');
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(all.rows.map(x => Math.round((clock.now - Date.parse(x.outAt)) / MIN)), [40, 16, 15, 9, 5, 2]);
  assert.deepEqual(all.rows.map(x => x.className), ['English 11, Period 5', 'English 10, Period 3', 'Biology, Period 2', 'English 10, Period 3', 'Biology, Period 2', 'English 10, Period 3']);
  assert.ok(all.adminSheetUrl, 'the admin gets the admin sheet link');
  const c = await signIn(demo, CHEN);
  const chen = await ask(demo, c.session.token, 'getOut');
  assert.equal(chen.ok, true, JSON.stringify(chen));
  assert.deepEqual(chen.rows, all.rows);
  assert.equal('adminSheetUrl' in chen, false, 'only admins get the admin sheet link');
  const n = await signIn(demo, NEW);
  assert.equal((await ask(demo, n.session.token, 'getOut')).code, 'forbidden', 'no class yet, not an admin: no list');
});

t('each class has ten earlier class days of closed trips with a realistic mix', async () => {
  const { demo, win, clock } = await seeded();
  const r = await signIn(demo, RIVERA);
  const c = await signIn(demo, CHEN);
  const today = new Date(clock.now + 3 * 60 * MIN).toISOString().slice(0, 10);
  const results = {};
  let excused = 0, comments = 0, auto = 0, trips = 0;
  for (const cls of [...r.classes, ...c.classes]) {
    const days = tabValues(win, cls, 'Days').slice(1).map(d => dayText(d[0]));
    assert.equal(days.length, 11, `${cls.name}: ten earlier days and today`);
    assert.equal(new Set(days).size, 11);
    assert.equal(days[10], today);
    assert.ok(days.slice(0, 10).every(d => d < today), 'the earlier days are in the past');
    const log = tabValues(win, cls, 'Log').slice(1);
    const open = log.filter(row => row[6] === 'Out');
    assert.ok(log.length >= 15, `${cls.name} has a history (${log.length} trips)`);
    for (const row of log) {
      const out = row[3];
      assert.equal(Object.prototype.toString.call(out), '[object Date]');
      if (row[6] === 'Out') assert.ok(clock.now - out.getTime() <= 41 * MIN, 'only today\'s trips are still open');
      else assert.ok(['On time', 'Late', 'Very late'].includes(row[6]));
      results[row[6]] = (results[row[6]] || 0) + 1;
      if (row[7] === true) excused++;
      if (row[8]) comments++;
      if (String(row[8]).includes(AUTO)) auto++;
      if (row[6] !== 'Out' && !String(row[8]).includes(AUTO)) assert.ok(row[4].getTime() > out.getTime(), 'signed back in after going out');
    }
    trips += log.length - open.length;
  }
  assert.ok(results['On time'] > results.Late && results.Late >= 3 && results['Very late'] >= 3, `mostly on time: ${JSON.stringify(results)}`);
  assert.equal(results.Out, 6);
  assert.ok(excused >= 2, `a few excused (${excused})`);
  assert.ok(comments >= 3, `a couple of comments (${comments})`);
  assert.equal(auto, 1, 'one forgotten sign-in, closed automatically');
  assert.ok(trips >= 45, `${trips} closed trips`);
});

t('the demo data is made up: every address is on demo.school, and it fits in localStorage', async () => {
  const { storage } = await seeded();
  const json = storage.getItem(STATE_KEY);
  assert.ok(json, 'the demo keeps its data under ontime.demo.state');
  const emails = new Set(json.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []);
  assert.ok(emails.size >= 66);
  for (const e of emails) assert.match(e, /@demo\.school$/, e);
  assert.ok(json.length < 3500000, `the saved demo is ${Math.round(json.length / 1024)} KB`);
});

t('the demo state survives a reload from storage', async () => {
  const storage = memoryStorage();
  const first = await startDemo({ storage });
  const r = await signIn(first.demo, RIVERA);
  const p3 = byName(r.classes, 'English 10, Period 3');
  const roster = (await ask(first.demo, r.session.token, 'getClass', { classId: p3.classId })).roster;
  const outNow = new Set((await ask(first.demo, r.session.token, 'getClass', { classId: p3.classId })).open.map(x => x.email));
  const student = roster.find(s => !outNow.has(s.email));
  const trip = await ask(first.demo, r.session.token, 'tripOut', { classId: p3.classId, eventId: 'reload-test-0001', email: student.email, at: new Date(NOW).toISOString() });
  assert.equal(trip.ok, true, JSON.stringify(trip));
  const second = await startDemo({ storage });   // a new page, same browser
  const again = await ask(second.demo, r.session.token, 'getClass', { classId: p3.classId });
  assert.equal(again.ok, true, `the old session still works: ${JSON.stringify(again)}`);
  assert.equal(again.open.length, 4);
  assert.ok(again.open.some(x => x.eventId === 'reload-test-0001'));
  const me = await ask(second.demo, r.session.token, 'me');
  assert.deepEqual(me.classes, r.classes, 'same classes, not a new seed');
});

// Two tabs of one browser (the class page in one, the admin page in the other) each run their own copy of the demo,
// over the same localStorage. A sign-out in one must show in the other, and neither may undo the other's changes.
t('two tabs share the demo: each request picks up what the other tab saved', async () => {
  const storage = memoryStorage();
  const classTab = await startDemo({ storage });
  const adminTab = await startDemo({ storage });
  const r = await signIn(classTab.demo, RIVERA);
  const token = r.session.token;
  const p3 = byName(r.classes, 'English 10, Period 3');
  const before = (await ask(adminTab.demo, token, 'getOut')).rows.length;
  const g = await ask(classTab.demo, token, 'getClass', { classId: p3.classId });
  const free = g.roster.find(s => !g.open.some(x => x.email === s.email));
  const out = await ask(classTab.demo, token, 'tripOut', { classId: p3.classId, eventId: 'two-tabs-0001', email: free.email, at: new Date(NOW).toISOString() });
  assert.equal(out.ok, true, JSON.stringify(out));
  const seen = await ask(adminTab.demo, token, 'getOut');   // this tab saves too, after reading the other's change
  assert.equal(seen.rows.length, before + 1);
  assert.ok(seen.rows.some(x => x.eventId === 'two-tabs-0001'), 'the admin tab sees the sign-out made in the class tab');
  const back = await ask(classTab.demo, token, 'tripIn', { classId: p3.classId, eventId: 'two-tabs-0001', at: new Date(NOW).toISOString() });
  assert.equal(back.ok, true, `the class tab still finds its trip after the admin tab saved: ${JSON.stringify(back)}`);
  assert.equal((await ask(adminTab.demo, token, 'getOut')).rows.length, before);
  // A third page opened now sees the same thing.
  const later = await startDemo({ storage });
  assert.equal((await ask(later.demo, token, 'getOut')).rows.length, before);
});

t('a tab whose own save fails keeps its changes rather than reloading an older copy', async () => {
  const storage = memoryStorage();
  const { demo } = await startDemo({ storage });
  const r = await signIn(demo, RIVERA);
  const p3 = byName(r.classes, 'English 10, Period 3');
  const g = await ask(demo, r.session.token, 'getClass', { classId: p3.classId });
  const free = g.roster.find(s => !g.open.some(x => x.email === s.email));
  const setItem = storage.setItem;
  const warn = console.warn;
  const warnings = [];
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    const out = await ask(demo, r.session.token, 'tripOut', { classId: p3.classId, eventId: 'full-store-0001', email: free.email, at: new Date(NOW).toISOString() });
    assert.equal(out.ok, true, JSON.stringify(out));
    const again = await ask(demo, r.session.token, 'getClass', { classId: p3.classId });
    assert.ok(again.open.some(x => x.eventId === 'full-store-0001'), 'the sign-out is still there on the next request');
    assert.ok(warnings.length > 0 && /wouldn't keep the demo data/.test(warnings[0]), 'the page is told, in the console');
  } finally {
    storage.setItem = setItem;
    console.warn = warn;
  }
});

t('reset clears every ontime.demo.* key, keeps the rest, and seeds a fresh demo', async () => {
  const storage = memoryStorage({ 'ontime.session': 'live session, not the demo\'s', 'other.app': 'x' });
  const { demo } = await startDemo({ storage });
  const r = await signIn(demo, RIVERA);
  const p3 = byName(r.classes, 'English 10, Period 3');
  storage.setItem('ontime.demo.session', JSON.stringify({ token: r.session.token }));
  storage.setItem('ontime.demo.outbox', '[]');
  storage.setItem('ontime.demo.lastClass', p3.classId);
  const extra = await ask(demo, r.session.token, 'getClass', { classId: p3.classId });
  const free = extra.roster.find(s => !extra.open.some(x => x.email === s.email));
  assert.equal((await ask(demo, r.session.token, 'tripOut', { classId: p3.classId, eventId: 'reset-test-0001', email: free.email, at: new Date(NOW).toISOString() })).ok, true);
  await demo.reset();
  assert.deepEqual(storage.keys().sort(), ['ontime.demo.state', 'ontime.session', 'other.app']);
  assert.equal((await ask(demo, r.session.token, 'me')).code, 'auth', 'sessions from before the reset are gone');
  const fresh = await signIn(demo, RIVERA);
  const p3new = byName(fresh.classes, 'English 10, Period 3');
  assert.notEqual(p3new.classId, p3.classId);
  const g = await ask(demo, fresh.session.token, 'getClass', { classId: p3new.classId });
  assert.equal(g.open.length, 3);
  assert.ok(!g.open.some(x => x.eventId === 'reset-test-0001'));
});

t('every request runs the close-out first, so trips left from before 17:00 close by themselves', async () => {
  const storage = memoryStorage();
  const clock = { now: NOW };
  const { demo } = await startDemo({ storage, clock });
  const r = await signIn(demo, RIVERA);
  clock.now = kw('2026-12-15', '17:30');
  const all = await ask(demo, r.session.token, 'getOut');
  assert.deepEqual(all.rows, []);
  const p3 = await ask(demo, r.session.token, 'getClass', { classId: byName(r.classes, 'English 10, Period 3').classId });
  assert.deepEqual(p3.open, []);
});

t('handle answers like the script does, after the fake delay', async () => {
  const { demo } = await startDemo({ storage: memoryStorage(), delayMs: 40 });
  const t0 = Date.now();
  const a = await demo.handle({ action: 'session', idToken: demo.idTokenFor(CHEN) });
  assert.ok(Date.now() - t0 >= 35, 'the answer waits for the fake latency');
  assert.equal(a.ok, true);
  assert.equal(a.serverTime, new Date(NOW).toISOString());
  assert.equal((await demo.handle({ action: 'nope' })).code, 'bad-request');
  assert.equal((await demo.handle({ action: 'me', session: 'garbage' })).code, 'auth');
});

t('ready fails plainly when apps-script/Code.js is missing', async () => {
  const demo = createDemo({ window: vm.createContext({ console: quiet }), storage: memoryStorage(), config: CONFIG, delayMs: 0, now: () => NOW });
  await assert.rejects(demo.ready, /Code\.js/);
});

t('in a page, the three scripts define window.OnTimeDemo and the Google stand-in, nothing else of the demo', async () => {
  const storage = memoryStorage();
  const win = vm.createContext({ console: quiet, localStorage: storage, ONTIME_CONFIG: CONFIG, setTimeout, clearTimeout });
  const run = rel => vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), win, { filename: rel });
  let before = new Set(Object.getOwnPropertyNames(win));
  run('dev/google-mock.js');
  assert.deepEqual(Object.getOwnPropertyNames(win).filter(k => !before.has(k)), ['OnTimeGoogleMock']);
  run('apps-script/Code.js');
  before = new Set(Object.getOwnPropertyNames(win));
  run('dev/demo-backend.js');
  assert.deepEqual(Object.getOwnPropertyNames(win).filter(k => !before.has(k)), ['OnTimeDemo']);
  const demo = win.OnTimeDemo;
  assert.deepEqual(Object.keys(demo).sort(), ['accounts', 'handle', 'idTokenFor', 'password', 'ready', 'reset']);
  await demo.ready;
  assert.equal(typeof win.SpreadsheetApp.openById, 'function', 'the stand-in is installed on the page');
  assert.ok(storage.getItem(STATE_KEY), 'the demo is saved');
  const a = await demo.handle({ action: 'session', idToken: demo.idTokenFor(RIVERA) });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.classes.length, 2);
});
