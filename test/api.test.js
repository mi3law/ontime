// Tests for src/api.js (OnTimeApi): the session, requests, and the outbox: strict order, one request at a time,
// stored after every change and picked up again after a reload, retries with backoff, waiting for a new sign-in,
// dropping what the script refuses, the script's clock, and sync events. Also the exact request the live page sends.
// Storage, timers, the clock, the transport and fetch are all fakes; every name, address and token is made up.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Api = require('../src/api.js');

const T0 = Date.parse('2026-12-15T07:30:00.000Z');
const HOUR = 3600000;
const SCRIPT_URL = 'https://script.google.com/macros/s/fake-deployment-id/exec';
const USER = { email: 'ms.rivera@school.test', name: 'Ms. Rivera', isAdmin: false };
const iso = ms => new Date(ms).toISOString();
const clone = v => JSON.parse(JSON.stringify(v));
const tick = () => new Promise(r => setImmediate(r));
async function settle(n = 6) { for (let i = 0; i < n; i++) await tick(); }

function fakeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    map,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    json: k => (map.has(k) ? JSON.parse(map.get(k)) : null),
  };
}

// Timers that run only when the test says so.
function fakeTimers() {
  let next = 1;
  const timers = new Map();
  return {
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
    delays: () => [...timers.values()].map(t => t.ms),
    count: () => timers.size,
    runNext() {
      const first = timers.entries().next();
      if (first.done) throw new Error('no timer waiting');
      const [id, t] = first.value;
      timers.delete(id);
      t.fn();
      return t.ms;
    },
  };
}

// The script, as a transport: each call waits until the test answers it.
function manualTransport() {
  const calls = [];
  const t = body => new Promise((resolve, reject) => {
    const c = { body: clone(body), done: false };
    c.resolve = v => { c.done = true; resolve(v); };
    c.reject = e => { c.done = true; reject(e); };
    calls.push(c);
  });
  t.calls = calls;
  t.open = () => calls.filter(c => !c.done);
  t.last = () => calls[calls.length - 1];
  return t;
}

function storeSession(storage, token = 'tok-1', expiresAt = T0 + 12 * HOUR, prefix = 'ontime.') {
  storage.setItem(prefix + 'session', JSON.stringify({ token, expiresAt, user: USER }));
}

// A client with fakes all round. o.session: false for none, 'keep' to use what's in o.storage.
function rig(o = {}) {
  const storage = o.storage || fakeStorage();
  const timers = o.timers || fakeTimers();
  const clock = { now: o.now == null ? T0 : o.now };
  const prefix = o.prefix || 'ontime.';
  if (o.session === undefined) storeSession(storage, 'tok-1', T0 + 12 * HOUR, prefix);
  const transport = o.transport === false ? undefined : o.transport || manualTransport();
  const api = Api.create(Object.assign({
    transport, storage, storagePrefix: prefix, now: () => clock.now,
    setTimeoutImpl: timers.setTimeout, clearTimeoutImpl: timers.clearTimeout,
  }, o.opts || {}));
  const events = [];
  api.onSync(e => events.push(e.state + ':' + e.pending + (e.error ? ':' + e.error.code : '')));
  return { api, storage, timers, clock, transport, events, prefix };
}

const okAt = (ms, extra) => Object.assign({ ok: true, serverTime: iso(ms) }, extra || {});
const fail = (code, error) => ({ ok: false, code, error: error || 'A plain sentence from the script.' });
const trip = n => ({ classId: 'class-1', eventId: 'event-000' + n, email: 'student' + n + '@school.test', at: iso(T0) });

// ---------------------------------------------------------------------------------------------

test('ApiError: a code, a plain message, and whether a retry can help', () => {
  const e = new Api.ApiError('busy');
  assert.ok(e instanceof Error);
  assert.equal(e.name, 'ApiError');
  assert.equal(e.code, 'busy');
  assert.equal(e.retryable, true);
  assert.equal(e.message, Api.MESSAGES.busy);
  const own = new Api.ApiError('forbidden', 'This class belongs to another teacher.');
  assert.equal(own.message, 'This class belongs to another teacher.');
  assert.equal(own.retryable, false);
  assert.equal(new Api.ApiError().code, 'server');
  assert.equal(new Api.ApiError('server', '   ').message, Api.MESSAGES.server, 'a blank message gets the default');
  for (const code of ['network', 'busy', 'server']) assert.equal(new Api.ApiError(code).retryable, true, code);
  for (const code of ['auth', 'forbidden', 'not-found', 'bad-request', 'already-out', 'not-on-roster', 'brand-new']) {
    assert.equal(new Api.ApiError(code).retryable, false, code);
    assert.ok(new Api.ApiError(code).message.length > 0);
  }
  for (const m of Object.values(Api.MESSAGES)) {
    const text = typeof m === 'function' ? m(500) : m;
    assert.ok(!text.includes('!'), text);
  }
  assert.equal(Api.MESSAGES.http(503), "OnTime's script answered with an error (HTTP 503). Try again.");
});

test('newEventId: ids the script accepts, with a fallback where randomUUID is missing', () => {
  const ids = new Set();
  for (let i = 0; i < 200; i++) {
    const id = Api.newEventId();
    assert.match(id, /^[A-Za-z0-9-]{8,64}$/);
    ids.add(id);
  }
  assert.equal(ids.size, 200);
  const filled = Api.newEventId({ getRandomValues: b => { b.fill(0xab); return b; } });
  assert.equal(filled, 'abababab-abab-4bab-abab-abababababab', 'a version 4 UUID from random bytes');
  const throwing = Api.newEventId({ randomUUID() { throw new Error('insecure'); }, getRandomValues: b => b.fill(1) });
  assert.match(throwing, /^01010101-0101-4101-8101-010101010101$/);
  assert.match(Api.newEventId(null), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('signIn sends the ID token alone, keeps the session, and the session runs out by the clock', async () => {
  const r = rig({ session: false });
  assert.equal(r.api.getSession(), null);
  assert.deepEqual(r.events, ['signed-out:0']);
  const p = r.api.signIn('google-id-token');
  assert.deepEqual(r.transport.calls[0].body, { action: 'session', idToken: 'google-id-token', sentAt: iso(T0) });
  r.transport.calls[0].resolve(okAt(T0, {
    session: { token: 'tok-9', expiresAt: T0 + 12 * HOUR }, user: USER, classes: [{ classId: 'class-1' }],
    thresholds: { lateMinutes: 7, veryLateMinutes: 14 },
  }));
  const answer = await p;
  assert.deepEqual(answer.classes, [{ classId: 'class-1' }]);
  assert.deepEqual(r.api.getSession(), { token: 'tok-9', expiresAt: T0 + 12 * HOUR, user: USER });
  assert.deepEqual(r.storage.json('ontime.session'), { token: 'tok-9', expiresAt: T0 + 12 * HOUR, user: USER, offsetMs: 0 });
  assert.deepEqual(r.events, ['signed-out:0', 'saved:0']);
  // A copy each time: changing it doesn't change the session.
  r.api.getSession().user.isAdmin = true;
  assert.equal(r.api.getSession().user.isAdmin, false);
  r.clock.now = T0 + 12 * HOUR - 1;
  assert.ok(r.api.getSession());
  r.clock.now = T0 + 12 * HOUR;
  assert.equal(r.api.getSession(), null);
  assert.equal(r.storage.getItem('ontime.session'), null, 'cleared');
});

test("signIn failures: Google's token refused, no connection, an answer without a session", async () => {
  const r = rig({ session: false });
  let p = r.api.signIn('bad-token');
  r.transport.last().resolve(fail('auth', "Google didn't confirm this sign-in. Try signing in again."));
  await assert.rejects(p, e => e instanceof Api.ApiError && e.code === 'auth' && e.message === "Google didn't confirm this sign-in. Try signing in again.");
  p = r.api.signIn('token');
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await assert.rejects(p, e => e.code === 'network' && e.retryable && e.message === Api.MESSAGES.network);
  p = r.api.signIn('token');
  r.transport.last().resolve(okAt(T0, { user: USER }));
  await assert.rejects(p, e => e.code === 'server' && e.message === Api.MESSAGES.unreadable);
  assert.equal(r.api.getSession(), null);
  assert.equal(r.storage.getItem('ontime.session'), null);
});

test('signInWithPassword sends the email, password and remember once, keeps the session and never the password', async () => {
  const r = rig({ session: false });
  const p = r.api.signInWithPassword('  Ms.Rivera@School.test ', ' secret words 1 ', true);
  assert.deepEqual(r.transport.calls[0].body, { action: 'passwordSession', email: 'Ms.Rivera@School.test', password: ' secret words 1 ', remember: true, sentAt: iso(T0) });
  r.transport.calls[0].resolve(okAt(T0, { session: { token: 'tok-pw', expiresAt: T0 + 720 * HOUR }, user: USER, classes: [] }));
  await p;
  assert.deepEqual(r.api.getSession(), { token: 'tok-pw', expiresAt: T0 + 720 * HOUR, user: USER });
  assert.ok(![...r.storage.map.values()].some(v => v.includes('secret words')), 'the password is never stored');
  r.clock.now = T0 + 720 * HOUR - 1;
  assert.ok(r.api.getSession(), 'a 30-day session lasts 30 days');
  // remember is true or false, nothing else; a wrong password is refused like Google's token.
  const q = r.api.signInWithPassword('ms.rivera@school.test', 'wrong', 'yes');
  assert.equal(r.transport.last().body.remember, false);
  assert.equal('session' in r.transport.last().body, false, 'a sign-in sends no session');
  r.transport.last().resolve(fail('auth', "That email and password don't match."));
  await assert.rejects(q, e => e.code === 'auth' && e.message === "That email and password don't match.");
  const l = r.api.signInWithPassword('ms.rivera@school.test', 'again');
  r.transport.last().resolve(fail('locked', 'Too many wrong passwords for this email. Try again in 10 minutes, or sign in with Google.'));
  await assert.rejects(l, e => e.code === 'locked' && !e.retryable);
});

test('request adds the action and session, passes answers back, and turns refusals into ApiErrors', async () => {
  const r = rig();
  let p = r.api.request('getClass', { classId: 'class-1', action: 'getOut', session: 'forged' });
  assert.deepEqual(r.transport.last().body, { action: 'getClass', session: 'tok-1', classId: 'class-1', sentAt: iso(T0) }, 'fields never override them');
  r.transport.last().resolve(okAt(T0, { class: { classId: 'class-1' }, roster: [] }));
  assert.deepEqual((await p).class, { classId: 'class-1' });
  p = r.api.request('me');
  assert.deepEqual(r.transport.last().body, { action: 'me', session: 'tok-1', sentAt: iso(T0) });
  r.transport.last().resolve(okAt(T0, { user: Object.assign({}, USER, { isAdmin: true }), classes: [] }));
  await p;
  assert.equal(r.api.getSession().user.isAdmin, true, "the stored user follows the script's answer");
  p = r.api.request('getClass', { classId: 'class-2' });
  r.transport.last().resolve(fail('forbidden', 'This class belongs to another teacher.'));
  await assert.rejects(p, e => e.code === 'forbidden' && e.message === 'This class belongs to another teacher.' && !e.retryable);
  assert.ok(r.api.getSession(), 'other refusals keep the session');
  p = r.api.request('me');
  r.transport.last().resolve('not an object');
  await assert.rejects(p, e => e.code === 'server' && e.retryable);
  p = r.api.request('me');
  r.transport.last().resolve({ ok: false });
  await assert.rejects(p, e => e.code === 'server' && e.message === Api.MESSAGES.server);
  p = r.api.request('me');
  r.transport.last().reject(new Api.ApiError('busy', 'Busy, try again.'));
  await assert.rejects(p, e => e.code === 'busy' && e.message === 'Busy, try again.', "a transport's own ApiError passes through");
  assert.deepEqual(r.events, ['saved:0'], 'requests alone never change the outbox state');
});

test("request: 'auth' ends the session and says signed-out; without a session nothing is sent", async () => {
  const r = rig();
  const p = r.api.request('me');
  r.transport.last().resolve(fail('auth', 'Your sign-in has run out. Sign in again.'));
  await assert.rejects(p, e => e.code === 'auth' && e.message === 'Your sign-in has run out. Sign in again.');
  assert.equal(r.api.getSession(), null);
  assert.equal(r.storage.getItem('ontime.session'), null);
  assert.deepEqual(r.events, ['saved:0', 'signed-out:0:auth']);
  const calls = r.transport.calls.length;
  await assert.rejects(r.api.request('me'), e => e.code === 'auth' && e.message === Api.MESSAGES.auth);
  assert.equal(r.transport.calls.length, calls, 'no call without a session');
  assert.deepEqual(r.events, ['saved:0', 'signed-out:0:auth']);
});

test('the outbox sends one change at a time, in order, and stores the list after every change', async () => {
  const r = rig();
  const confirmed = [];
  r.api.onConfirmed((item, answer) => confirmed.push([item.fields.eventId, answer.trip]));
  const a = r.api.queue('tripOut', trip(1));
  assert.deepEqual(Object.keys(a).sort(), ['action', 'createdAt', 'fields', 'id', 'owner']);
  assert.equal(a.owner, USER.email, 'the signed-in teacher owns it');
  assert.equal(a.action, 'tripOut');
  assert.deepEqual(a.fields, trip(1));
  assert.equal(a.createdAt, T0);
  assert.match(a.id, /^[A-Za-z0-9-]{8,64}$/);
  assert.deepEqual(r.storage.json('ontime.outbox').map(i => i.id), [a.id], 'stored at once');
  assert.equal(r.transport.calls.length, 1, 'sent at once');
  assert.deepEqual(r.transport.calls[0].body, Object.assign({ action: 'tripOut', session: 'tok-1', sentAt: iso(T0) }, trip(1)));
  const b = r.api.queue('tripIn', { classId: 'class-1', eventId: 'event-0001', at: iso(T0 + 60000) });
  const c = r.api.queue('tripUpdate', { classId: 'class-1', eventId: 'event-0001', excused: true });
  assert.equal(r.transport.calls.length, 1, 'one at a time');
  assert.deepEqual(r.api.pending().map(i => i.id), [a.id, b.id, c.id]);
  assert.deepEqual(r.storage.json('ontime.outbox').map(i => i.id), [a.id, b.id, c.id]);
  assert.equal(r.api.flush(), r.api.flush(), 'flush while sending is the same flush');

  r.transport.calls[0].resolve(okAt(T0, { trip: 'out' }));
  await settle();
  assert.deepEqual(r.storage.json('ontime.outbox').map(i => i.id), [b.id, c.id]);
  assert.equal(r.transport.calls.length, 2);
  assert.equal(r.transport.open().length, 1);
  assert.equal(r.transport.calls[1].body.action, 'tripIn');
  r.transport.calls[1].resolve(okAt(T0, { trip: 'in' }));
  await settle();
  assert.equal(r.transport.calls[2].body.action, 'tripUpdate');
  assert.equal(r.transport.calls[2].body.excused, true);
  const done = r.api.flush();
  r.transport.calls[2].resolve(okAt(T0, { trip: 'updated' }));
  await done;
  assert.deepEqual(r.api.pending(), []);
  assert.equal(r.storage.getItem('ontime.outbox'), null, 'an empty outbox leaves nothing behind');
  assert.deepEqual(confirmed, [['event-0001', 'out'], ['event-0001', 'in'], ['event-0001', 'updated']]);
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'saving:2', 'saving:3', 'saving:2', 'saving:1', 'saved:0']);
  assert.equal(r.timers.count(), 0);
});

test('pending and queue hand out copies; queue needs an action', () => {
  const r = rig();
  const fields = trip(1);
  const item = r.api.queue('tripOut', fields);
  fields.email = 'changed@school.test';
  item.fields.email = 'changed@school.test';
  r.api.pending()[0].fields.email = 'changed@school.test';
  assert.equal(r.api.pending()[0].fields.email, 'student1@school.test');
  assert.throws(() => r.api.queue('', {}), TypeError);
  assert.throws(() => r.api.queue(null, {}), TypeError);
  assert.deepEqual(r.api.queue('tripUndo').fields, {}, 'no fields is an empty object');
});

test('after a reload, a fresh client with the same storage sends what was left, in order', async () => {
  const storage = fakeStorage();
  storeSession(storage);
  const first = rig({ storage, session: 'keep' });
  first.api.queue('tripOut', trip(1));
  first.api.queue('tripOut', trip(2));
  first.api.queue('tripIn', { classId: 'class-1', eventId: 'event-0001', at: iso(T0 + 1000) });
  assert.equal(first.transport.calls.length, 1, 'the first is in flight when the page reloads');

  const second = rig({ storage, session: 'keep' });
  assert.deepEqual(second.api.pending().map(i => i.fields.eventId), ['event-0001', 'event-0002', 'event-0001']);
  assert.deepEqual(second.events, ['saving:3'], 'a new listener hears where things stand');
  assert.equal(second.transport.calls.length, 0, 'it waits a moment, so the page can add its listeners');
  assert.deepEqual(second.timers.delays(), [0]);
  second.timers.runNext();
  assert.equal(second.transport.calls.length, 1);
  assert.equal(second.transport.calls[0].body.eventId, 'event-0001');
  assert.equal(second.transport.calls[0].body.action, 'tripOut');
  second.transport.calls[0].resolve(okAt(T0));
  await settle();
  assert.equal(second.transport.calls[1].body.eventId, 'event-0002');
  second.transport.calls[1].resolve(okAt(T0));
  await settle();
  assert.equal(second.transport.calls[2].body.action, 'tripIn');
  second.transport.calls[2].resolve(okAt(T0));
  await settle();
  assert.deepEqual(second.api.pending(), []);
  assert.equal(storage.getItem('ontime.outbox'), null);

  // A tap before that first moment is up sends at once, and the waiting timer goes.
  const third = rig({ storage: fakeStorage({ 'ontime.outbox': storage.getItem('ontime.outbox') || JSON.stringify([{ id: 'item-00001', action: 'tripOut', fields: trip(3), createdAt: T0 }]) }) });
  assert.deepEqual(third.timers.delays(), [0]);
  third.api.queue('tripOut', trip(4));
  assert.equal(third.timers.count(), 0);
  assert.equal(third.transport.calls.length, 1);
  assert.equal(third.transport.calls[0].body.eventId, 'event-0003');
});

test('network failures: the change stays first, and retries back off 1, 2, 5, 10, 30, 30 seconds', async () => {
  const r = rig();
  r.api.queue('tripOut', trip(1));
  let n = 1;
  for (const delay of [1000, 2000, 5000, 10000, 30000, 30000]) {
    r.transport.last().reject(new TypeError('Failed to fetch'));
    await settle();
    assert.deepEqual(r.timers.delays(), [delay]);
    assert.equal(r.api.syncState().state, 'offline');
    assert.equal(r.api.syncState().error.code, 'network');
    assert.equal(r.api.pending().length, 1);
    assert.equal(r.transport.calls.length, n);
    assert.equal(r.timers.runNext(), delay);
    n++;
    assert.equal(r.transport.calls.length, n, 'the retry goes when the timer is up');
    assert.equal(r.transport.last().body.eventId, 'event-0001');
  }
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.equal(r.api.syncState().state, 'saved');
  assert.equal(r.timers.count(), 0);
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'offline:1:network', 'saved:0'], 'one event per change, not per retry');
  // After a success the backoff starts again from the first delay.
  r.api.queue('tripOut', trip(2));
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(r.timers.delays(), [1000]);
});

test("'busy' and 'server' are retried too, shown as saving", async () => {
  const r = rig({ opts: { retryDelaysMs: [50, 100] } });
  r.api.queue('tripOut', trip(1));
  r.transport.last().resolve(fail('busy', 'OnTime is busy. Try again.'));
  await settle();
  assert.deepEqual(r.timers.delays(), [50]);
  assert.deepEqual(r.api.syncState(), { state: 'saving', pending: 1, others: 0, error: r.api.syncState().error });
  assert.equal(r.api.syncState().error.code, 'busy');
  r.timers.runNext();
  r.transport.last().resolve(fail('server', "Something went wrong in OnTime's script. Try again."));
  await settle();
  assert.deepEqual(r.timers.delays(), [100]);
  r.timers.runNext();
  r.transport.last().resolve(null);   // an unreadable answer counts as the script's hiccup
  await settle();
  assert.deepEqual(r.timers.delays(), [100], 'the last delay repeats');
  r.timers.runNext();
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'saving:1:busy', 'saving:1:server', 'saved:0']);
  assert.equal(r.transport.calls.length, 4);
});

test('a change queued while waiting to retry goes behind the first, and starts a retry at once', async () => {
  const r = rig();
  r.api.queue('tripOut', trip(1));
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(r.timers.delays(), [1000]);
  r.api.queue('tripOut', trip(2));
  assert.equal(r.timers.count(), 0, 'the waiting retry is replaced by an attempt now');
  assert.equal(r.transport.calls.length, 2);
  assert.equal(r.transport.last().body.eventId, 'event-0001', 'still the first change first');
  assert.equal(r.api.syncState().state, 'offline', 'no flicker while retrying');
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.equal(r.transport.last().body.eventId, 'event-0002');
});

test("'auth' pauses the outbox, keeping every change, until signIn resumes it in order", async () => {
  const r = rig();
  r.api.queue('tripOut', trip(1));
  r.api.queue('tripOut', trip(2));
  r.transport.last().resolve(fail('auth', 'Your sign-in has run out. Sign in again.'));
  await settle();
  assert.equal(r.api.getSession(), null);
  assert.equal(r.storage.getItem('ontime.session'), null);
  assert.equal(r.api.pending().length, 2);
  assert.equal(r.timers.count(), 0, 'no retries while signed out');
  assert.deepEqual(r.api.syncState().state, 'signed-out');
  assert.equal(r.api.syncState().error.code, 'auth');
  r.api.queue('tripOut', trip(3));
  await r.api.flush();
  assert.equal(r.transport.calls.length, 1, 'nothing is sent while signed out');
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'saving:2', 'signed-out:2:auth', 'signed-out:3:auth']);

  const p = r.api.signIn('google-id-token-2');
  assert.deepEqual(r.transport.last().body, { action: 'session', idToken: 'google-id-token-2', sentAt: iso(T0) });
  r.transport.last().resolve(okAt(T0, { session: { token: 'tok-2', expiresAt: T0 + 12 * HOUR }, user: USER }));
  await p;
  await settle();
  const sent = [];
  for (let i = 0; i < 3; i++) {
    const c = r.transport.last();
    sent.push([c.body.eventId, c.body.session]);
    c.resolve(okAt(T0));
    await settle();
  }
  assert.deepEqual(sent, [['event-0001', 'tok-2'], ['event-0002', 'tok-2'], ['event-0003', 'tok-2']]);
  assert.equal(r.api.syncState().state, 'saved');
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'saving:2', 'signed-out:2:auth', 'signed-out:3:auth',
    'saving:3', 'saving:2', 'saving:1', 'saved:0']);
});

test('a session that runs out by the clock also holds the outbox until signIn', async () => {
  const r = rig();
  r.clock.now = T0 + 12 * HOUR + 1;
  r.api.queue('tripOut', trip(1));
  assert.equal(r.transport.calls.length, 0);
  assert.equal(r.api.syncState().state, 'signed-out');
  assert.equal(r.api.syncState().error, null);
  const p = r.api.signIn('id');
  r.transport.last().resolve(okAt(r.clock.now, { session: { token: 'tok-3', expiresAt: r.clock.now + 12 * HOUR }, user: USER }));
  await p;
  await settle();
  assert.equal(r.transport.last().body.session, 'tok-3');
  assert.equal(r.transport.last().body.eventId, 'event-0001');
});

test("'auth' while another tab has already signed in again: the newer session is tried at once", async () => {
  const r = rig();
  r.api.queue('tripOut', trip(1));
  storeSession(r.storage, 'tok-other-tab');
  r.transport.last().resolve(fail('auth'));
  await settle();
  assert.equal(r.api.getSession().token, 'tok-other-tab', "the other tab's session stays");
  assert.equal(r.transport.calls.length, 2);
  assert.equal(r.transport.last().body.session, 'tok-other-tab');
});

test('a change the script refuses for good is dropped, the page is told, and the next one goes', async () => {
  for (const code of ['forbidden', 'not-found', 'bad-request', 'already-out', 'not-on-roster', 'something-new']) {
    const r = rig();
    const dropped = [];
    const confirmed = [];
    r.api.onDropped((item, err) => dropped.push([item.fields.eventId, err.code, err.message, err.retryable]));
    r.api.onConfirmed(item => confirmed.push(item.fields.eventId));
    r.api.queue('tripOut', trip(1));
    r.api.queue('tripOut', trip(2));
    r.transport.last().resolve(fail(code, 'Plain words for ' + code + '.'));
    await settle();
    assert.deepEqual(dropped, [['event-0001', code, 'Plain words for ' + code + '.', false]], code);
    assert.deepEqual(r.api.pending().map(i => i.fields.eventId), ['event-0002'], code);
    assert.deepEqual(r.storage.json('ontime.outbox').map(i => i.fields.eventId), ['event-0002'], code);
    assert.equal(r.transport.last().body.eventId, 'event-0002', code);
    assert.equal(r.timers.count(), 0);
    r.transport.last().resolve(okAt(T0));
    await settle();
    assert.deepEqual(confirmed, ['event-0002']);
    assert.equal(r.api.syncState().state, 'saved');
  }
});

test("serverNow follows the script's clock, narrowing with each answer and starting again after a clock change", async () => {
  const r = rig();
  assert.equal(r.api.serverNow(), T0, 'the device clock until the script answers');
  let p = r.api.request('me');
  r.transport.last().resolve(okAt(T0 + 5000));
  await p;
  assert.equal(r.api.serverNow(), T0 + 5000);
  r.clock.now += 1000;
  assert.equal(r.api.serverNow(), T0 + 6000);

  // A slow answer (4 s), stamped 2 s in: its window [3 s, 7 s] holds the 5 s already known, which stays.
  const sent = r.clock.now;
  p = r.api.request('me');
  r.clock.now += 4000;
  r.transport.last().resolve(okAt(sent + 5000 + 2000));
  await p;
  assert.equal(r.api.serverNow(), r.clock.now + 5000);

  // A first slow answer alone gives the middle of its window.
  const s = rig();
  p = s.api.request('me');
  s.clock.now += 2000;
  s.transport.last().resolve(okAt(T0 + 10000));
  await p;
  assert.equal(s.api.serverNow(), s.clock.now + 9000, 'window [8 s, 10 s]');

  // The device clock is set back an hour: the old window no longer fits, so it starts again.
  r.clock.now -= HOUR;
  p = r.api.request('me');
  r.transport.last().resolve(okAt(r.clock.now + HOUR + 5000));
  await p;
  assert.equal(r.api.serverNow(), r.clock.now + HOUR + 5000);

  // Answers without a usable serverTime change nothing.
  p = r.api.request('me');
  r.transport.last().resolve({ ok: true, serverTime: 'later' });
  await p;
  assert.equal(r.api.serverNow(), r.clock.now + HOUR + 5000);
});

test("the clock offset learned at sign-in is kept with the session, so a reload's timers are right at once", async () => {
  const storage = fakeStorage();
  const r = rig({ storage, session: false });
  const p = r.api.signIn('id');
  r.transport.last().resolve(okAt(T0 + 90000, { session: { token: 'tok-1', expiresAt: T0 + 12 * HOUR }, user: USER }));
  await p;
  assert.equal(storage.json('ontime.session').offsetMs, 90000);
  const again = rig({ storage, session: 'keep' });
  assert.equal(again.api.serverNow(), T0 + 90000);
  // The session's expiry is in the script's time.
  again.clock.now = T0 + 12 * HOUR - 90000;
  assert.equal(again.api.getSession(), null);
});

test('sync events: one per change, a new listener hears the current state, unsubscribing stops them', async () => {
  const r = rig();
  const second = [];
  const off = r.api.onSync(e => second.push(e));
  assert.deepEqual(second, [{ state: 'saved', pending: 0, others: 0, error: null }]);
  r.api.queue('tripOut', trip(1));
  assert.deepEqual(second[1], { state: 'saving', pending: 1, others: 0, error: null });
  off();
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.equal(second.length, 2);
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'saved:0']);
  const offAll = [r.api.onConfirmed(() => {}), r.api.onDropped(() => {}), r.api.onSync(null)];
  for (const f of offAll) { f(); f(); }
});

test("a page's listener that throws doesn't stop the outbox", async t => {
  const errors = [];
  t.mock.method(console, 'error', e => errors.push(e));
  const r = rig();
  r.api.onConfirmed(() => { throw new Error('page bug'); });
  r.api.onSync(() => { throw new Error('another page bug'); });
  r.api.queue('tripOut', trip(1));
  r.api.queue('tripOut', trip(2));
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.equal(r.transport.last().body.eventId, 'event-0002');
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.deepEqual(r.api.pending(), []);
  assert.ok(errors.length >= 2);
});

test("a successful request during a network backoff sends the outbox at once", async () => {
  const r = rig();
  r.api.queue('tripOut', trip(1));
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(r.timers.delays(), [1000]);
  const p = r.api.request('getClass', { classId: 'class-1' });
  r.transport.last().resolve(okAt(T0, { roster: [] }));
  await p;
  assert.equal(r.timers.count(), 0);
  assert.equal(r.transport.last().body.action, 'tripOut');
});

test('online and visibilitychange on the window flush early', async () => {
  const winHandlers = {};
  const docHandlers = {};
  const doc = { visibilityState: 'visible', addEventListener: (t, fn) => { (docHandlers[t] = docHandlers[t] || []).push(fn); } };
  const win = { document: doc, addEventListener: (t, fn) => { (winHandlers[t] = winHandlers[t] || []).push(fn); } };
  const fire = (handlers, t) => { for (const fn of handlers[t] || []) fn({ type: t }); };
  const r = rig({ opts: { win } });
  assert.ok(winHandlers.online && docHandlers.visibilitychange, 'listens on the window and its document');
  r.api.queue('tripOut', trip(1));
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  r.timers.runNext();
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(r.timers.delays(), [2000]);
  fire(winHandlers, 'online');
  assert.equal(r.timers.count(), 0);
  assert.equal(r.transport.calls.length, 3, 'back online: sent at once');
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(r.timers.delays(), [1000], 'and the backoff starts again');
  doc.visibilityState = 'hidden';
  fire(docHandlers, 'visibilitychange');
  assert.equal(r.transport.calls.length, 3, 'not while hidden');
  doc.visibilityState = 'visible';
  fire(docHandlers, 'visibilitychange');
  assert.equal(r.transport.calls.length, 4, 'back on screen: sent at once');
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.equal(r.api.syncState().state, 'saved');
  // A window without a document listens on the window itself.
  const bare = {};
  const r2 = rig({ opts: { win: { addEventListener: (t, fn) => { bare[t] = fn; } } } });
  assert.ok(bare.online && bare.visibilitychange);
  r2.api.queue('tripOut', trip(1));
  r2.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  bare.visibilitychange();
  assert.equal(r2.transport.calls.length, 2);
});

test('signOut clears the session, the outbox and the last class; keys follow storagePrefix', async () => {
  const storage = fakeStorage();
  const demo = rig({ storage, prefix: 'ontime.demo.' });
  assert.ok(storage.getItem('ontime.demo.session'));
  demo.api.setLastClass('class-1');
  assert.equal(storage.getItem('ontime.demo.lastClass'), 'class-1');
  assert.equal(demo.api.getLastClass(), 'class-1');
  demo.api.queue('tripOut', trip(1));
  assert.ok(storage.getItem('ontime.demo.outbox'));
  const live = Api.create({ storage, transport: manualTransport(), setTimeoutImpl: () => 0, clearTimeoutImpl: () => {} });
  assert.equal(live.getSession(), null, "the live pages don't see the demo's session");
  assert.deepEqual(live.pending(), []);
  assert.equal(live.getLastClass(), null);
  demo.api.signOut();
  assert.deepEqual([...storage.map.keys()].filter(k => k.startsWith('ontime.')), []);
  assert.equal(demo.api.getSession(), null);
  assert.deepEqual(demo.api.pending(), []);
  assert.equal(demo.api.getLastClass(), null);
  assert.equal(demo.events[demo.events.length - 1], 'signed-out:0');
  // The change that was in flight finishing later does no harm.
  demo.transport.last().resolve(okAt(T0));
  await settle();
  assert.deepEqual(demo.api.pending(), []);
  demo.api.setLastClass('class-2');
  demo.api.setLastClass(null);
  assert.equal(storage.getItem('ontime.demo.lastClass'), null);
});

test('damaged storage is ignored, and storage that refuses writes falls back to memory', async () => {
  const storage = fakeStorage({
    'ontime.session': '{not json',
    'ontime.outbox': JSON.stringify([{ id: 'item-00001', action: 'tripOut', fields: trip(1), createdAt: T0 }, null, { id: 7 }, 'x', { id: 'item-00002', action: 'tripIn' }]),
  });
  const r = rig({ storage, session: 'keep' });
  assert.equal(r.api.getSession(), null);
  assert.equal(storage.getItem('ontime.session'), null);
  assert.deepEqual(r.api.pending().map(i => i.id), ['item-00001'], 'only whole items are kept');
  storage.setItem('ontime.outbox', 'garbage');
  assert.deepEqual(r.api.pending(), []);
  storage.setItem('ontime.session', JSON.stringify({ token: '', expiresAt: T0 + HOUR }));
  assert.equal(r.api.getSession(), null);

  // Full or blocked storage: everything still works for this page's life.
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
  const f = rig({ storage: full, session: false });
  const p = f.api.signIn('id');
  f.transport.last().resolve(okAt(T0, { session: { token: 'tok-1', expiresAt: T0 + HOUR }, user: USER }));
  await p;
  assert.equal(f.api.getSession().token, 'tok-1');
  f.api.queue('tripOut', trip(1));
  assert.equal(f.api.pending().length, 1);
  f.api.setLastClass('class-1');
  assert.equal(f.api.getLastClass(), 'class-1');
  const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }, removeItem() { throw new Error('SecurityError'); } };
  const b = rig({ storage: blocked, session: false });
  b.api.queue('tripOut', trip(1));
  assert.equal(b.api.pending().length, 1);
  b.api.signOut();
  assert.deepEqual(b.api.pending(), []);
  const none = rig({ storage: null, session: false });
  none.api.setLastClass('class-9');
  assert.equal(none.api.getLastClass(), 'class-9');
});

test("every request carries sentAt: the script's time when it's sent, fresh on every retry", async () => {
  const r = rig();
  // The script's clock runs 90 s ahead of this device's.
  let p = r.api.request('me', { sentAt: 'forged' });
  assert.equal(r.transport.last().body.sentAt, iso(T0), 'the page sets it, never the fields');
  r.transport.last().resolve(okAt(T0 + 90000));
  await p;
  // A tap at 10:30 on the script's clock waits out two lost connections.
  r.api.queue('tripOut', Object.assign(trip(1), { at: iso(r.api.serverNow()) }));
  assert.equal(r.transport.last().body.at, iso(T0 + 90000));
  assert.equal(r.transport.last().body.sentAt, iso(T0 + 90000));
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  r.clock.now += 1000;
  r.timers.runNext();
  assert.equal(r.transport.last().body.sentAt, iso(T0 + 91000), 'the retry says when it was sent');
  r.transport.last().reject(new TypeError('Failed to fetch'));
  await settle();
  r.clock.now += 20 * 60000;
  r.timers.runNext();
  const body = r.transport.last().body;
  assert.equal(body.at, iso(T0 + 90000), "the tap's own time is kept");
  assert.equal(body.sentAt, iso(T0 + 90000 + 1000 + 20 * 60000), 'so the script can tell it waited 20 min 1 s');
  assert.equal(Object.keys(r.storage.json('ontime.outbox')[0].fields).includes('sentAt'), false, 'never stored with the change');
  r.transport.last().resolve(okAt(r.clock.now + 90000));
  await settle();
  p = r.api.signIn('google-id');
  assert.equal(r.transport.last().body.sentAt, iso(r.clock.now + 90000), 'signIn too');
  r.transport.last().resolve(okAt(r.clock.now + 90000, { session: { token: 'tok-2', expiresAt: T0 + 13 * HOUR }, user: USER }));
  await p;
});

// Web Locks as the browser has them: one holder at a time, the rest wait their turn in order.
function fakeLocks() {
  const waiting = [];
  let held = false;
  const lm = {
    requests: 0,
    request(name, cb) {
      assert.equal(name, 'ontime-outbox');
      lm.requests++;
      return new Promise((resolve, reject) => {
        waiting.push(() => {
          held = true;
          Promise.resolve().then(cb).then(v => { held = false; resolve(v); next(); }, e => { held = false; reject(e); next(); });
        });
        next();
      });
    },
  };
  function next() { if (!held && waiting.length) waiting.shift()(); }
  return lm;
}

test('two tabs share the outbox, and with Web Locks only one sends at a time: nothing goes twice', async () => {
  const storage = fakeStorage();
  storeSession(storage);
  const locks = fakeLocks();
  const a = rig({ storage, session: 'keep', opts: { locks } });
  const b = rig({ storage, session: 'keep', opts: { locks } });
  const sentBy = () => a.transport.calls.map(c => 'a:' + c.body.eventId).concat(b.transport.calls.map(c => 'b:' + c.body.eventId));
  a.api.queue('tripOut', trip(1));
  await settle();
  assert.deepEqual(sentBy(), ['a:event-0001']);
  // Tab b comes back on screen, or online, while tab a is still waiting for the answer.
  b.api.flush();
  b.api.queue('tripOut', trip(2));
  await settle();
  assert.deepEqual(sentBy(), ['a:event-0001'], 'tab b waits for the lock rather than send the same change');
  a.transport.last().resolve(okAt(T0));
  await settle();
  assert.deepEqual(sentBy(), ['a:event-0001', 'a:event-0002'], "tab a reads the outbox afresh and sends b's change too");
  a.transport.last().resolve(okAt(T0));
  await settle();
  assert.deepEqual(sentBy(), ['a:event-0001', 'a:event-0002'], 'tab b, once it has the lock, finds nothing left');
  assert.deepEqual(a.api.pending(), []);
  assert.equal(b.api.syncState().state, 'saved');

  // Without Web Locks each tab sends on its own, as before.
  const s2 = fakeStorage();
  storeSession(s2);
  const c = rig({ storage: s2, session: 'keep' });
  const d = rig({ storage: s2, session: 'keep' });
  c.api.queue('tripOut', trip(3));
  d.api.flush();
  assert.equal(c.transport.calls.length + d.transport.calls.length, 2);
});

test('a browser that refuses the lock still sends the outbox', async () => {
  for (const locks of [{ request() { throw new Error('SecurityError'); } }, { request: () => Promise.reject(new Error('AbortError')) }, { request: 'not a function' }]) {
    const r = rig({ opts: { locks } });
    r.api.queue('tripOut', trip(1));
    await settle();
    assert.equal(r.transport.calls.length, 1);
    r.transport.last().resolve(okAt(T0));
    await settle();
    assert.equal(r.api.syncState().state, 'saved');
  }
});

test("another teacher signing in on this device: the first teacher's changes wait, kept, until they sign in again", async () => {
  const CHEN = { email: 'mr.chen@school.test', name: 'Mr. Chen', isAdmin: false };
  const storage = fakeStorage({
    // From before changes had an owner: it goes with whoever is signed in, as it always did.
    'ontime.outbox': JSON.stringify([{ id: 'item-00009', action: 'tripOut', fields: trip(9), createdAt: T0 }]),
  });
  storeSession(storage);
  const r = rig({ storage, session: 'keep', opts: { retryDelaysMs: [1000] } });
  r.api.queue('tripOut', trip(1));
  r.api.queue('tripIn', { classId: 'class-1', eventId: 'event-0001', at: iso(T0 + 60000) });
  assert.deepEqual(r.api.pending().map(i => i.owner || ''), ['', USER.email, USER.email]);
  r.transport.last().resolve(fail('auth'));   // Ms. Rivera's session runs out with three changes waiting
  await settle();
  assert.deepEqual(r.api.syncState(), { state: 'signed-out', pending: 3, others: 0, error: r.api.syncState().error },
    'still hers while nobody else has signed in');
  r.api.queue('tripOut', trip(2));
  assert.equal(r.api.pending()[3].owner, USER.email, 'a tap while signed out is still hers');

  // Mr. Chen signs in on the same laptop.
  const p = r.api.signIn('chen-id-token');
  r.transport.last().resolve(okAt(T0, { session: { token: 'tok-chen', expiresAt: T0 + 12 * HOUR }, user: CHEN }));
  await p;
  await settle();
  assert.deepEqual(r.transport.last().body.eventId, 'event-0009', 'the change with no owner goes with his session');
  r.transport.last().resolve(okAt(T0));
  await settle();
  const sentWithChen = r.transport.calls.filter(c => c.body.session === 'tok-chen').map(c => c.body.eventId);
  assert.deepEqual(sentWithChen, ['event-0009'], "Ms. Rivera's changes never go with his sign-in");
  assert.deepEqual(r.api.pending(), [], 'his page sees none of her changes');
  assert.deepEqual(r.api.syncState(), { state: 'saved', pending: 0, others: 3, error: null });
  assert.equal(r.storage.json('ontime.outbox').length, 3, 'kept, not dropped');
  r.api.queue('tripOut', trip(5));
  assert.equal(r.transport.last().body.eventId, 'event-0005');
  assert.equal(r.transport.last().body.session, 'tok-chen');
  r.transport.last().resolve(okAt(T0));
  await settle();
  assert.equal(r.events[r.events.length - 1], 'saved:0');

  // Ms. Rivera signs in again: hers go, in order.
  const q = r.api.signIn('rivera-id-token');
  r.transport.last().resolve(okAt(T0, { session: { token: 'tok-rivera', expiresAt: T0 + 12 * HOUR }, user: USER }));
  await q;
  await settle();
  const sent = [];
  while (r.transport.open().length) {
    const c = r.transport.last();
    sent.push(c.body.action + ':' + c.body.eventId + ':' + c.body.session);
    c.resolve(okAt(T0));
    await settle();
  }
  assert.deepEqual(sent, ['tripOut:event-0001:tok-rivera', 'tripIn:event-0001:tok-rivera', 'tripOut:event-0002:tok-rivera']);
  assert.deepEqual(r.api.syncState(), { state: 'saved', pending: 0, others: 0, error: null });
});

// ---------------------------------------------------------------------------------------------
// The live path: fetch to the script's /exec address.

const response = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
});
function fakeFetch(answer) {
  const calls = [];
  const f = (url, init) => { calls.push({ url, init }); return answer(url, init, calls.length); };
  f.calls = calls;
  return f;
}
const liveRig = (fetchImpl, opts) => rig({ transport: false, opts: Object.assign({ scriptUrl: SCRIPT_URL, fetchImpl }, opts || {}) });

test('live: a POST of JSON as text/plain, following the redirect, without cookies', async () => {
  const f = fakeFetch(() => Promise.resolve(response(200, okAt(T0 + 2000, { user: USER, classes: [] }))));
  const r = liveRig(f);
  const answer = await r.api.request('me', { extra: 'x' });
  assert.deepEqual(answer.classes, []);
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(url, SCRIPT_URL);
  assert.deepEqual(Object.keys(init).sort(), ['body', 'credentials', 'headers', 'method', 'redirect', 'signal']);
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'text/plain;charset=utf-8' });
  assert.equal(typeof init.body, 'string');
  assert.deepEqual(JSON.parse(init.body), { action: 'me', session: 'tok-1', extra: 'x', sentAt: iso(T0) });
  assert.equal(init.redirect, 'follow');
  assert.equal(init.credentials, 'omit');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.signal.aborted, false);
  assert.equal(r.timers.count(), 0, 'the timeout is cleared once answered');
  assert.equal(r.api.serverNow(), T0 + 2000);
  // signIn sends no session.
  const s = liveRig(fakeFetch(() => Promise.resolve(response(200, okAt(T0, { session: { token: 'tok-5', expiresAt: T0 + HOUR }, user: USER })))));
  await s.api.signIn('google-id');
  assert.equal(s.api.getSession().token, 'tok-5');
});

test("live: HTTP errors and answers that aren't JSON are the script's problem; a lost connection is 'network'", async () => {
  const cases = [
    [() => Promise.resolve(response(500, 'Internal error')), 'server', Api.MESSAGES.http(500)],
    [() => Promise.resolve(response(404, '<html>Not found</html>')), 'server', Api.MESSAGES.http(404)],
    [() => Promise.resolve(response(302, '')), 'server', Api.MESSAGES.http(302)],
    [() => Promise.resolve(response(200, '<!DOCTYPE html><title>Sign in</title>')), 'server', Api.MESSAGES.unreadable],
    [() => Promise.resolve(response(200, '"just a string"')), 'server', Api.MESSAGES.unreadable],
    [() => Promise.resolve(response(200, '')), 'server', Api.MESSAGES.unreadable],
    [() => Promise.reject(new TypeError('Failed to fetch')), 'network', Api.MESSAGES.network],
    [() => { throw new TypeError('blocked by the page'); }, 'network', Api.MESSAGES.network],
    [() => Promise.resolve({ status: 200, ok: true, text: () => Promise.reject(new TypeError('connection reset')) }), 'network', Api.MESSAGES.network],
    [() => Promise.resolve(null), 'server', Api.MESSAGES.http(0)],
    [() => Promise.resolve(response(200, fail('not-on-roster', "This student isn't on the roster."))), 'not-on-roster', "This student isn't on the roster."],
  ];
  for (const [answer, code, message] of cases) {
    const r = liveRig(fakeFetch(answer));
    await assert.rejects(r.api.request('me'), e => e instanceof Api.ApiError && e.code === code && e.message === message, message);
    assert.equal(r.timers.count(), 0, message);
  }
});

test("live: no answer within the timeout is 'network', and the request is cancelled", async () => {
  let init = null;
  const f = fakeFetch((u, i) => { init = i; return new Promise(() => {}); });
  const r = liveRig(f, { timeoutMs: 5000 });
  const p = r.api.request('me');
  assert.deepEqual(r.timers.delays(), [5000]);
  r.timers.runNext();
  await assert.rejects(p, e => e.code === 'network' && e.message === Api.MESSAGES.timeout && e.retryable);
  assert.equal(init.signal.aborted, true);
  // The default is 30 seconds; a late answer after the timeout changes nothing.
  let late;
  const g = fakeFetch(() => new Promise(resolve => { late = resolve; }));
  const d = liveRig(g);
  const q = d.api.request('me');
  assert.deepEqual(d.timers.delays(), [30000]);
  d.timers.runNext();
  await assert.rejects(q, e => e.code === 'network');
  late(response(200, okAt(T0 + 99999)));
  await settle();
  assert.equal(d.api.serverNow(), T0);
});

test('live: the outbox posts its changes in order, and a timeout is retried like any lost connection', async () => {
  const answers = [];
  const f = fakeFetch(() => new Promise(resolve => answers.push(resolve)));
  const r = liveRig(f, { timeoutMs: 8000 });
  r.api.queue('tripOut', trip(1));
  r.api.queue('tripOut', trip(2));
  assert.equal(f.calls.length, 1);
  assert.deepEqual(r.timers.delays(), [8000]);
  r.timers.runNext();   // no answer in time
  await settle();
  assert.deepEqual(r.timers.delays(), [1000]);
  assert.equal(r.api.syncState().state, 'offline');
  r.timers.runNext();
  assert.equal(f.calls.length, 2);
  assert.equal(JSON.parse(f.calls[1].init.body).eventId, 'event-0001');
  answers[1](response(200, okAt(T0)));
  await settle();
  assert.equal(JSON.parse(f.calls[2].init.body).eventId, 'event-0002');
  answers[2](response(200, okAt(T0)));
  await settle();
  assert.equal(r.api.syncState().state, 'saved');
});

test("live: lost connections again and again while the device is online: the status stops blaming the Wi-Fi", async () => {
  const nav = { onLine: true };
  const win = { navigator: nav, addEventListener() {} };
  let failing = 'refused';
  const f = fakeFetch(() => (failing === 'refused' ? Promise.reject(new TypeError('Failed to fetch'))
    : failing === 'hang' ? new Promise(() => {}) : Promise.resolve(response(200, okAt(T0)))));
  const r = liveRig(f, { win, retryDelaysMs: [1000], timeoutMs: 5000 });
  r.api.queue('tripOut', trip(1));
  await settle();
  assert.equal(r.api.syncState().state, 'offline', 'one lost connection is the Wi-Fi');
  r.timers.runNext();
  await settle();
  assert.equal(r.api.syncState().state, 'offline');
  r.timers.runNext();
  await settle();
  const s = r.api.syncState();
  assert.equal(s.state, 'unreachable', 'the third in a row, online all along');
  assert.equal(s.error.code, 'network');
  assert.equal(s.error.retryable, true, 'still retried: nothing is dropped');
  assert.equal(s.error.message, Api.MESSAGES.unreachable);
  assert.match(Api.MESSAGES.unreachable, /deployed for Anyone/);
  assert.equal(r.api.pending().length, 1);
  await assert.rejects(r.api.request('me'), e => e.code === 'network' && e.message === Api.MESSAGES.unreachable, 'requests say so too');
  // Offline for real: back to the plain message.
  nav.onLine = false;
  r.timers.runNext();
  await settle();
  assert.equal(r.api.syncState().state, 'offline');
  assert.equal(r.api.syncState().error.message, Api.MESSAGES.network);
  // Online again: the count starts over. A timeout isn't a refusal, and starts it over too.
  nav.onLine = true;
  r.timers.runNext();
  await settle();
  r.timers.runNext();
  await settle();
  assert.equal(r.api.syncState().state, 'offline', 'two in a row so far');
  failing = 'hang';
  r.timers.runNext();
  r.timers.runNext();   // the 5 s timeout
  await settle();
  assert.equal(r.api.syncState().state, 'offline');
  failing = 'refused';
  r.timers.runNext();
  await settle();
  assert.equal(r.api.syncState().state, 'offline', 'one refusal after the timeout');
  failing = 'answer';
  r.timers.runNext();
  await settle();
  assert.equal(r.api.syncState().state, 'saved');
  assert.deepEqual(r.events, ['saved:0', 'saving:1', 'offline:1:network', 'unreachable:1:network', 'offline:1:network', 'saved:0']);
});

test('with neither a transport nor a script address, nothing is lost: changes wait', async () => {
  const r = rig({ transport: false });
  await assert.rejects(r.api.request('me'), e => e.code === 'server' && e.message === Api.MESSAGES.noScript);
  r.api.queue('tripOut', trip(1));
  await settle();
  assert.equal(r.api.pending().length, 1);
  assert.deepEqual(r.timers.delays(), [1000]);
});

test('in a page it defines window.OnTimeApi and nothing else at the top level', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'api.js'), 'utf8');
  const body = code.replace(/^(\s*\/\/.*\n)+/, '');
  assert.match(body, /^\(function \(root, factory\) \{/);
  const ctx = vm.createContext({ setTimeout, clearTimeout });
  ctx.self = ctx;
  vm.runInContext(code, ctx);
  assert.deepEqual(Object.keys(ctx).filter(k => !['self', 'setTimeout', 'clearTimeout'].includes(k)), ['OnTimeApi']);
  assert.equal(typeof ctx.OnTimeApi.create, 'function');
});
