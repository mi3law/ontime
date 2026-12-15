// Tests for the page scripts (src/class-page.js, src/landing-page.js, src/setup-page.js, src/admin-page.js with
// src/ui.js), run in a stand-in browser tab (test/helpers/fake-page.js) against a stand-in for the script. They cover
// where a signed-in teacher lands, double taps, the late panel and Undo, typing, the setup page's retries, and a tap
// another tab sent. Every name and address is made up.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openPage, fakeScript, fakeStorage, settle, T0, HOUR, Api, SCRIPT_URL } = require('./helpers/fake-page.js');

const RIVERA = 'ms.rivera@school.test';
const ADMIN = 'dean.admin@school.test';
const ROSTER = [
  { name: 'Ana Diaz', email: 'ana.diaz@school.test' },
  { name: 'Ben Okafor', email: 'ben.okafor@school.test' },
  { name: 'Cara Lin', email: 'cara.lin@school.test' },
  { name: 'Ali Khan', email: 'ali.khan@school.test' },
  { name: 'Sam Lee', email: 'sam.lee@school.test' },
  { name: 'Omar Haddad', email: 'omar.haddad@school.test' },
];
const email = name => ROSTER.find(s => s.name === name).email;

// Ms. Rivera's class, with students out the given minutes: { 'Ana Diaz': 5, … }.
function classScript(out = {}) {
  const clock = { now: T0 };
  const script = fakeScript(clock);
  script.addUser(RIVERA, 'Ms. Rivera', false);
  script.addUser(ADMIN, 'Dean Admin', true);
  const c = script.addClass(RIVERA, { name: 'English 10, Period 3', room: '204', roster: ROSTER.slice() });
  const ids = {};
  for (const [name, minutes] of Object.entries(out)) ids[name] = script.out(c.classId, email(name), minutes);
  return { clock, script, classId: c.classId, ids };
}

async function classPage(out, o = {}) {
  const s = classScript(out);
  const page = await openPage('class.html', Object.assign({ search: '?c=' + s.classId, script: s.script, clock: s.clock, session: RIVERA }, o));
  return Object.assign(page, s, {
    cards: () => page.$('out-list').children,
    cardNames: () => page.$('out-list').children.map(c => c.querySelector('.trip-name').textContent),
    button: name => page.$('roster').children.find(b => b.querySelector('.student-name').textContent === name),
    sent: action => s.script.callsOf(action).map(b => b.eventId),
  });
}

// ---------------------------------------------------------------------------------------------
// Where a signed-in teacher lands

test('class page with no class in the address: the last class used, else the first; none at all: setup, admins too', async () => {
  for (const [who, isAdmin] of [[ADMIN, true], ['new.teacher@school.test', false]]) {
    const clock = { now: T0 };
    const script = fakeScript(clock);
    script.addUser(who, 'Someone', isAdmin);
    const page = await openPage('class.html', { script, clock, session: who });
    assert.deepEqual(page.replaced, ['setup.html'], who + ' has no classes: setting one up, not the admin page');
  }
  const s = classScript();
  s.script.addClass(RIVERA, { name: 'English 11, Period 5', roster: ROSTER.slice(0, 2) });
  const last = await openPage('class.html', { script: s.script, clock: s.clock, session: RIVERA, lastClass: 'class-2' });
  assert.deepEqual(last.replaced, ['class.html?c=class-2']);
  const first = await openPage('class.html', { script: s.script, clock: s.clock, session: RIVERA, lastClass: 'class-gone' });
  assert.deepEqual(first.replaced, ['class.html?c=class-1']);
});

test('landing page with a session: next, else a class, else setup, an admin with no classes included', async () => {
  const s = classScript();
  s.script.addClass(RIVERA, { name: 'English 11, Period 5', roster: ROSTER.slice(0, 2) });
  const cases = [
    [{ session: ADMIN }, ['setup.html']],
    [{ session: 'new.teacher@school.test' }, ['setup.html']],
    [{ session: RIVERA }, ['class.html?c=class-1']],
    [{ session: RIVERA, lastClass: 'class-2' }, ['class.html?c=class-2']],
    [{ session: ADMIN, search: '?next=admin.html' }, ['admin.html']],
    [{ session: RIVERA, search: '?next=https://elsewhere.example/' }, ['class.html?c=class-1']],
  ];
  s.script.addUser('new.teacher@school.test', 'New Teacher', false);
  for (const [o, expected] of cases) {
    const page = await openPage('index.html', Object.assign({ script: s.script, clock: s.clock }, o));
    assert.deepEqual(page.replaced, expected, JSON.stringify(o));
  }
  // No session: the page stays, with the sign-in.
  const asked = s.script.calls.length;
  const none = await openPage('index.html', { script: s.script, clock: s.clock });
  assert.deepEqual(none.replaced, []);
  assert.equal(none.$('intro').hidden, false);
  assert.equal(s.script.calls.length, asked, 'nothing asked of the script');
  // The live landing page keeps the demo one click away; Reset is for the demo itself.
  assert.equal(none.$('demo-link').hidden, false);
  assert.equal(none.$('demo-link').getAttribute('href'), 'index.html?demo=1');
  assert.equal(none.$('demo-reset').hidden, true);
});

test('landing page: the OnTime password form signs a teacher in without Google, and on to their class', async () => {
  const s = classScript();
  s.script.passwords.set(RIVERA, 'correct horse 42');
  const page = await openPage('index.html', { script: s.script, clock: s.clock });
  const details = page.$('signin').querySelector('details');
  assert.ok(details, 'the password form is in the sign-in box, folded away');
  assert.equal(page.text(details.querySelector('summary')), 'Sign in with an OnTime password');
  assert.ok(!details.open, 'closed while Google sign-in loads');
  const form = details.querySelector('form');
  const email = form.querySelector('input[type="email"]');
  const password = form.querySelector('input[type="password"]');
  const remember = form.querySelector('input[type="checkbox"]');
  assert.equal(email.getAttribute('autocomplete'), 'username', 'password managers can fill it');
  assert.equal(password.getAttribute('autocomplete'), 'current-password');
  for (const box of [email, password]) assert.ok(form.querySelector(`label[for="${box.id}"]`), 'each box has its label');
  // Google's script never loads (a filter blocks it): the form opens by itself.
  await page.advance(20000);
  assert.equal(details.open, true);

  const error = form.querySelector('.error');
  const submit = async () => { const ev = page.doc.fire(form, 'submit'); await page.settle(); return ev; };
  assert.equal((await submit()).defaultPrevented, true, 'the page never navigates');
  assert.equal(error.textContent, 'Type your school email.');
  email.value = ' Ms.Rivera@school.test ';
  await submit();
  assert.equal(error.textContent, 'Type your OnTime password.');
  assert.equal(s.script.callsOf('passwordSession').length, 0, 'nothing sent until both are typed');
  // A wrong password: refused, and the password box emptied for another try.
  password.value = 'wrong password';
  await submit();
  assert.equal(error.textContent, "That email and password don't match.");
  assert.equal(error.hidden, false);
  assert.equal(password.value, '');
  assert.deepEqual(page.replaced, []);
  // The right one, kept for 30 days: signed in, and straight to the class.
  password.value = 'correct horse 42';
  remember.checked = true;
  await submit();
  const sent = s.script.callsOf('passwordSession').pop();
  assert.deepEqual([sent.email, sent.password, sent.remember, 'session' in sent], ['Ms.Rivera@school.test', 'correct horse 42', true, false]);
  assert.deepEqual(page.replaced, ['class.html?c=class-1']);
  const stored = page.storage.getItem('ontime.session');
  assert.equal(JSON.parse(stored).expiresAt, s.clock.now + 720 * HOUR);
  assert.ok(![...page.storage.map.values()].some(v => String(v).includes('correct horse')), 'the password is never stored');
});

test('admin page: Set up a class for an admin with no classes, Your classes for one with some', async () => {
  const s = classScript();
  const page = await openPage('admin.html', { script: s.script, clock: s.clock, session: ADMIN });
  const links = p => p.doc.querySelectorAll('.top-link').filter(a => a.tagName === 'A').map(a => [p.text(a), a.href]);
  assert.deepEqual(links(page), [['Set up a class', 'setup.html']]);
  s.script.addClass(ADMIN, { name: 'Study Hall', roster: ROSTER.slice(0, 1) });
  const again = await openPage('admin.html', { script: s.script, clock: s.clock, session: ADMIN });
  assert.deepEqual(links(again), [['Your classes', 'index.html']]);
  // The setup page gives an admin the way back: Everyone out.
  const setup = await openPage('setup.html', { script: s.script, clock: s.clock, session: ADMIN });
  assert.ok(links(setup).some(([label, href]) => label === 'Everyone out' && href === 'admin.html'));
});

test('Everyone out: teachers see the list too, but only admins get the admin sheet; no class and not an admin, no list', async () => {
  const s = classScript({ 'Ana Diaz': 5, 'Ben Okafor': 9 });
  const open = session => openPage('admin.html', { script: s.script, clock: s.clock, session });
  const names = p => p.$('out-rows').children.map(tr => p.text(tr.querySelector('.who')));
  const sheetLink = p => p.$('sheet-slot').querySelector('a');

  const admin = await open(ADMIN);
  assert.deepEqual(names(admin), ['Ben Okafor', 'Ana Diaz']);
  assert.equal(admin.$('admin-only').hidden, false);
  assert.ok(sheetLink(admin), 'the admin gets the admin sheet link');

  const teacher = await open(RIVERA);
  assert.equal(teacher.$('not-allowed').hidden, true);
  assert.equal(teacher.$('admin-view').hidden, false);
  assert.deepEqual(names(teacher), ['Ben Okafor', 'Ana Diaz']);
  assert.equal(teacher.$('admin-only').hidden, true, 'no admin sheet for a teacher');
  assert.equal(sheetLink(teacher), null);

  const nobody = 'new.teacher@school.test';
  s.script.addUser(nobody, 'New Teacher', false);
  const none = await open(nobody);
  assert.equal(none.$('not-allowed').hidden, false);
  assert.equal(none.$('admin-view').hidden, true);
  assert.equal(none.$('setup-link').href, 'setup.html');

  // A teacher who isn't an admin finds Everyone out in the class page's header, and on the setup page.
  const links = p => p.doc.querySelectorAll('.top-link').filter(a => a.tagName === 'A').map(a => [p.text(a), a.href]);
  const cls = await openPage('class.html', { search: '?c=' + s.classId, script: s.script, clock: s.clock, session: RIVERA });
  assert.ok(links(cls).some(([label, href]) => label === 'Everyone out' && href === 'admin.html'));
  const setup = await openPage('setup.html', { script: s.script, clock: s.clock, session: RIVERA });
  assert.ok(links(setup).some(([label, href]) => label === 'Everyone out' && href === 'admin.html'));
  const newSetup = await openPage('setup.html', { script: s.script, clock: s.clock, session: nobody });
  assert.ok(!links(newSetup).some(([label]) => label === 'Everyone out'), 'no Everyone out before the first class');
});

// ---------------------------------------------------------------------------------------------
// Taps

test('a double click on an Out now card signs in that student only, not the one whose card slides into its place', async () => {
  const page = await classPage({ 'Ana Diaz': 5, 'Ben Okafor': 4, 'Cara Lin': 3 });
  assert.deepEqual(page.cardNames(), ['Ana Diaz', 'Ben Okafor', 'Cara Lin']);
  await page.click(page.cards()[0], { x: 120, y: 300 });
  assert.deepEqual(page.cardNames(), ['Ben Okafor', 'Cara Lin'], "Ben's card is now where Ana's was");
  await page.advance(150);
  await page.click(page.cards()[0], { x: 121, y: 301, detail: 2 });   // the second click of the double click
  assert.deepEqual(page.sent('tripIn'), [page.ids['Ana Diaz']], 'Ben is still out');
  assert.deepEqual(page.cardNames(), ['Ben Okafor', 'Cara Lin']);
  // Quick taps on two different students still work: Cara, a moment later, somewhere else.
  await page.advance(300);
  await page.click(page.cards()[1], { x: 380, y: 300 });
  assert.deepEqual(page.sent('tripIn'), [page.ids['Ana Diaz'], page.ids['Cara Lin']]);
  // And a deliberate tap on the same spot a second later is a new tap.
  await page.advance(1000);
  await page.click(page.cards()[0], { x: 120, y: 300 });
  assert.deepEqual(page.sent('tripIn'), [page.ids['Ana Diaz'], page.ids['Cara Lin'], page.ids['Ben Okafor']]);
  assert.deepEqual(page.cardNames(), []);
});

test('a double tap on the roster signs out one student, even when the new card pushes the roster down', async () => {
  const page = await classPage({});
  await page.click(page.button('Omar Haddad'), { x: 200, y: 500 });
  assert.deepEqual(page.cardNames(), ['Omar Haddad']);
  // The new Out now card moved the roster: Ali's button is under the pointer now.
  await page.advance(200);
  await page.click(page.button('Ali Khan'), { x: 200, y: 500, detail: 2 });
  assert.deepEqual(page.script.callsOf('tripOut').map(b => b.email), [email('Omar Haddad')]);
  // A keyboard press has no spot: Enter on Ali's button signs him out at once.
  await page.click(page.button('Ali Khan'), { keyboard: true });
  assert.deepEqual(page.script.callsOf('tripOut').map(b => b.email), [email('Omar Haddad'), email('Ali Khan')]);
  // The same student tapped twice is still ignored for 2 seconds.
  await page.advance(1000);
  await page.click(page.button('Ali Khan'), { x: 40, y: 40 });
  assert.deepEqual(page.sent('tripIn'), []);
});

test('the late panel closes the previous toast: its Undo and Ctrl+Z undo only the late sign-in', async () => {
  const page = await classPage({ 'Sam Lee': 9 });
  await page.click(page.button('Ali Khan'), { x: 300, y: 600 });
  assert.deepEqual(page.toasts(), ['Ali Khan signed out']);
  await page.advance(4000);
  await page.click(page.cards().find(c => /Sam Lee/.test(c.textContent)), { x: 100, y: 200 });
  assert.equal(page.$('late-panel').hidden, false);
  assert.equal(page.text(page.$('late-title')), 'Sam Lee back after 9 min · Late');
  assert.deepEqual(page.toasts(), [], "Ali's toast, and its Undo, are gone");
  await page.key('z', { ctrlKey: true });
  assert.deepEqual(page.script.callsOf('tripUndo').map(b => [b.eventId, b.reopen === true]), [[page.ids['Sam Lee'], true]],
    "Ctrl+Z undid Sam's sign-in (a reopen), not Ali's sign-out");
  assert.equal(page.$('late-panel').hidden, true);
  assert.deepEqual(page.cardNames().sort(), ['Ali Khan', 'Sam Lee'], 'Ali is still out');
  assert.deepEqual(page.toasts(), ['Undone: Sam Lee is out again']);
});

test("Undo on a toast: a sign-in's undo says it reopens, a sign-out's undo deletes", async () => {
  const page = await classPage({ 'Ana Diaz': 2 });
  await page.click(page.cards()[0], { x: 100, y: 100 });
  assert.deepEqual(page.toasts(), ['Ana Diaz back · 2 min']);
  await page.click(page.doc.querySelector('.toast-action'));
  assert.deepEqual(page.cardNames(), ['Ana Diaz']);
  const undos = page.script.callsOf('tripUndo');
  assert.equal(undos.length, 1);
  assert.equal(undos[0].reopen, true, 'undoing a sign-in says it reopens');
  await page.advance(3000);
  await page.click(page.button('Omar Haddad'), { x: 300, y: 600 });
  await page.click(page.doc.querySelector('.toast-action'));
  const last = page.script.callsOf('tripUndo').pop();
  assert.equal('reopen' in last, false, 'undoing a sign-out deletes');
});

test('on a laptop the late panel takes the typing: the comment box has the focus, and Enter gives it back to search', async () => {
  const page = await classPage({ 'Sam Lee': 9 }, { fine: true });
  assert.equal(page.doc.activeElement, page.$('search'), 'the search box has the focus when the page opens');
  await page.type('sam');
  assert.equal(page.text(page.$('search-hint')), 'Enter signs Sam Lee back in.');
  await page.key('Enter');
  assert.equal(page.$('late-panel').hidden, false);
  assert.equal(page.doc.activeElement, page.$('late-comment'));
  await page.type('went to nurse');
  assert.equal(page.$('late-comment').value, 'went to nurse');
  assert.equal(page.$('search').value, '', 'nothing went into the search box');
  assert.equal(page.$('roster').children.filter(b => b.hidden).length, 0, 'the roster is not filtered');
  await page.key('Enter');
  assert.equal(page.$('late-panel').hidden, true);
  assert.deepEqual(page.script.callsOf('tripUpdate').map(b => b.comment), ['went to nurse']);
  assert.equal(page.doc.activeElement, page.$('search'), 'ready for the next name');
});

test('on a phone or iPad the late panel leaves the keyboard down, and typed keys still reach its comment box', async () => {
  const page = await classPage({ 'Sam Lee': 15 });
  await page.click(page.cards()[0], { x: 100, y: 100 });
  assert.equal(page.text(page.$('late-title')), 'Sam Lee back after 15 min · Very late');
  assert.equal(page.doc.activeElement, page.$('late-title'), 'no text box focused: no on-screen keyboard');
  await page.type('nurse');   // a hardware keyboard
  assert.equal(page.$('late-comment').value, 'nurse');
  assert.equal(page.$('search').value, '');
});

test('the toasts\' live region is in the page from the start, so the first toast is announced', async () => {
  const page = await classPage({});
  const region = page.doc.querySelector('.toast-region');
  assert.ok(region, 'there before any toast');
  assert.equal(region.getAttribute('role'), 'status');
  assert.equal(region.getAttribute('aria-live'), 'polite');
  assert.equal(region.children.length, 0);
  await page.click(page.button('Ana Diaz'), { x: 10, y: 10 });
  assert.equal(page.doc.querySelector('.toast-region'), region, 'the first toast goes into it');
  assert.deepEqual(page.toasts(), ['Ana Diaz signed out']);
});

// Web Locks as the browser has them: one holder at a time, the rest wait in order. Shared by the "tabs".
function fakeLocks() {
  const waiting = [];
  let held = false;
  const next = () => { if (!held && waiting.length) waiting.shift()(); };
  return {
    request: (name, cb) => new Promise((resolve, reject) => {
      waiting.push(() => {
        held = true;
        Promise.resolve().then(cb).then(v => { held = false; resolve(v); next(); }, e => { held = false; reject(e); next(); });
      });
      next();
    }),
  };
}

test("a tap another tab sent: the page hears no answer, so it catches up from the script and the student stays out", async () => {
  const locks = fakeLocks();
  const storage = fakeStorage();
  const page = await classPage({ 'Ana Diaz': 3 }, { locks, storage });
  // Another tab of OnTime, signed in as the same teacher, is sending a change and waiting for the script's answer.
  let release;
  page.script.intercept = body => (body.action === 'tripUpdate' ? new Promise(r => { release = () => r(page.script.answer(body)); }) : undefined);
  const other = Api.create({ storage, scriptUrl: SCRIPT_URL, fetchImpl: page.script.fetch, locks, now: () => page.clock.now,
    setTimeoutImpl: () => 0, clearTimeoutImpl: () => {} });
  other.queue('tripUpdate', { classId: page.classId, eventId: page.ids['Ana Diaz'], comment: '' });
  await settle();
  const loads = page.script.callsOf('getClass').length;
  await page.click(page.button('Omar Haddad'), { x: 200, y: 500 });
  assert.deepEqual(page.cardNames(), ['Ana Diaz', 'Omar Haddad']);
  assert.equal(page.script.callsOf('tripOut').length, 0, 'this tab waits its turn');
  release();
  await settle(20);
  assert.deepEqual(page.script.callsOf('tripOut').map(b => b.email), [email('Omar Haddad')], 'the other tab sent it, once');
  assert.deepEqual(page.outbox(), []);
  assert.equal(page.script.callsOf('getClass').length, loads + 1, 'the page fetched the class again');
  // Drawing again (another tap) keeps Omar out: the page has the script's word for it now.
  await page.advance(1500);
  await page.click(page.button('Ali Khan'), { x: 200, y: 700 });
  assert.deepEqual(page.cardNames(), ['Ana Diaz', 'Omar Haddad', 'Ali Khan']);
});

test("the status line says when another account's changes are waiting on this device", async () => {
  const s = classScript();
  const storage = fakeStorage();
  storage.setItem('ontime.outbox', JSON.stringify([
    { id: 'item-00001', action: 'tripOut', owner: 'mr.chen@school.test', createdAt: T0 - HOUR,
      fields: { classId: 'class-9', eventId: 'ev-chen-0001-0000', email: 'pat.doe@school.test', at: new Date(T0 - HOUR).toISOString() } },
  ]));
  const page = await openPage('class.html', { search: '?c=' + s.classId, script: s.script, clock: s.clock, session: RIVERA, storage });
  const sync = page.doc.querySelector('.sync');
  assert.equal(page.text(sync), 'Saved · 1 change from another account waiting');
  assert.match(sync.getAttribute('title'), /another teacher was signed in/);
  assert.equal(s.script.callsOf('tripOut').length, 0, "his change isn't sent with her sign-in");
  assert.equal(page.$('other-out').hidden, true, "and her page doesn't show it");
  // Signing out asks first, and counts it.
  await page.click(page.doc.querySelectorAll('.top-link').find(b => page.text(b) === 'Sign out'));
  assert.equal(page.confirms.length, 1);
  assert.equal(page.confirms[0], "1 change hasn't reached the class sheet yet. Signing out now loses it. It is from another account, " +
    'waiting for that teacher to sign in here. Sign out anyway?');
  assert.deepEqual(page.outbox(), [], 'confirmed: cleared');
});

// ---------------------------------------------------------------------------------------------
// Setting up a class

async function setupPage(o = {}) {
  const s = classScript();
  const page = await openPage('setup.html', Object.assign({ script: s.script, clock: s.clock, session: RIVERA }, o));
  page.$('class-name').value = 'English 12, Period 1';
  page.$('roster-text').value = 'Sam Lee\tsam.lee@school.test\nAna Diaz\tana.diaz@school.test';
  page.doc.fire(page.$('roster-text'), 'input');
  await settle();
  return Object.assign(page, { creates: () => s.script.callsOf('createClass') });
}

test("setup: someone not on the staff list is told so in place of the form; staff and admins get the form", async () => {
  const s = classScript();
  s.script.addUser('kim.other@school.test', 'Kim Other', false, false);
  const page = await openPage('setup.html', { script: s.script, clock: s.clock, session: 'kim.other@school.test' });
  assert.equal(page.$('not-staff').hidden, false);
  assert.equal(page.text(page.$('not-staff-text')), 'Ask an OnTime admin to add kim.other@school.test to the staff list, then reload this page.');
  for (const id of ['step-class', 'step-roster', 'step-create']) assert.equal(page.$(id).hidden, true, id);
  assert.equal(page.$('signed-in').hidden, false, 'still says who is signed in');
  // Added to the list since signing in: the next visit shows the form.
  s.script.users.get('kim.other@school.test').staff = true;
  const again = await openPage('setup.html', { script: s.script, clock: s.clock, session: 'kim.other@school.test' });
  assert.equal(again.$('not-staff').hidden, true);
  assert.equal(again.$('step-class').hidden, false);
  for (const who of [RIVERA, ADMIN]) {
    const p = await openPage('setup.html', { script: s.script, clock: s.clock, session: who });
    assert.deepEqual([p.$('not-staff').hidden, p.$('step-create').hidden], [true, false], who);
  }
});

test('setup: a lost or slow Create can be pressed again, and the retry carries the same requestId', async () => {
  const page = await setupPage();
  assert.equal(page.$('teacher-name').value, 'Ms. Rivera', 'filled in from Google');
  const create = page.$('create');
  assert.equal(create.disabled, false);
  let mode = 'hang';
  page.script.intercept = body => {
    if (body.action !== 'createClass') return undefined;
    if (mode === 'hang') return 'hang';
    if (mode === 'building') return { ok: false, code: 'busy', error: 'OnTime is still creating this class. Wait a moment, then check your classes.' };
    return undefined;
  };
  await page.click(create);
  assert.equal(page.creates().length, 1);
  const id = page.creates()[0].requestId;
  assert.match(id, /^[A-Za-z0-9-]{8,64}$/);
  assert.equal(create.disabled, true, 'Create is off while the request is out');
  assert.equal(page.text(create), 'Creating…');
  await page.click(create);
  assert.equal(page.creates().length, 1, 'a second press sends nothing');
  await page.advance(45000);
  assert.equal(page.text(page.$('create-progress')), 'Still creating your class sheet. A big class can take a few minutes. Keep this page open.');
  // The page waits out Apps Script's 6-minute limit, then checks whether the class was made after all.
  await page.advance(5 * 60000);
  assert.equal(create.disabled, true, 'still waiting at 5 min 45 s');
  await page.advance(60000);
  assert.equal(create.disabled, false);
  assert.equal(page.text(page.$('create-error')),
    "OnTime's script took too long to answer. Try again. Pressing Create again won't make a second class: if this one was made, OnTime opens it.");
  // Still being built: the script says so, and nothing new is made.
  mode = 'building';
  await page.click(create);
  assert.equal(page.creates()[1].requestId, id);
  assert.equal(page.text(page.$('create-error')),
    "OnTime is still creating this class. Wait a moment, then check your classes. Pressing Create again won't make a second class: if this one was made, OnTime opens it.");
  // Done: the same attempt gets the class.
  mode = 'answer';
  await page.click(create);
  assert.equal(page.creates()[2].requestId, id);
  assert.equal(page.script.classes.filter(c => c.name === 'English 12, Period 1').length, 1);
  assert.deepEqual(page.replaced, ['class.html?c=class-2']);
});

test('setup: a dropped connection is safe to retry too, and a refusal starts a new attempt', async () => {
  const page = await setupPage();
  const create = page.$('create');
  let answers = ['lost'];
  page.script.intercept = body => (body.action === 'createClass' && answers.length ? answers.shift() : undefined);
  await page.click(create);
  await settle(20);
  assert.equal(page.text(page.$('create-error')),
    "OnTime can't be reached. Check the connection, then try again. Pressing Create again won't make a second class: if this one was made, OnTime opens it.");
  assert.equal(page.script.callsOf('me').length >= 2, true, 'it looked for the class before saying so');
  answers = [{ ok: false, code: 'bad-request', error: 'Student 2 on the roster needs a name, up to 100 characters.' }];
  await page.click(create);
  await settle(20);
  assert.equal(page.text(page.$('create-error')), 'Student 2 on the roster needs a name, up to 100 characters.');
  assert.equal(page.creates()[1].requestId, page.creates()[0].requestId, 'the retry after the drop was the same attempt');
  await page.click(create);
  await settle(20);
  assert.notEqual(page.creates()[2].requestId, page.creates()[1].requestId, 'refused outright: nothing was made, so a new attempt');
  assert.deepEqual(page.replaced, ['class.html?c=class-2']);
});
