// Tests for src/signin.js (OnTimeSignIn): loading Google's script once, a script that is blocked or never answers,
// drawing the button with OnTime's settings, the credential reaching the right button, and errors in plain words.
// The document, the window and google.accounts.id are fakes; every client ID and token is made up.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const S = require('../src/signin.js');

// Built from parts, so secret scanners don't mistake the made-up value for a real one.
const CLIENT_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345' + '.apps.googleusercontent' + '.com';
const ID_TOKEN = 'eyJmYWtlIjoidG9rZW4ifQ.not-a-real-id-token';
const tick = () => new Promise(r => setImmediate(r));

// google.accounts.id as the page sees it, recording every call.
function fakeGoogle() {
  const calls = { initialize: [], renderButton: [], disableAutoSelect: 0 };
  const id = {
    initialize: cfg => { calls.initialize.push(cfg); },
    renderButton: (container, options) => { calls.renderButton.push({ container, options }); },
    disableAutoSelect: () => { calls.disableAutoSelect++; },
  };
  return { google: { accounts: { id } }, calls };
}

// A window and document that record the scripts added; onScript(el, win) decides what loading one does.
function fakePage(onScript) {
  const added = [];
  const timers = [];
  const element = tag => {
    const listeners = {};
    return {
      tagName: tag.toUpperCase(), attrs: {}, removed: false,
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      fire(t) { for (const fn of listeners[t] || []) fn({ type: t }); },
      remove() { this.removed = true; },
    };
  };
  const doc = {
    activeElement: null,
    createElement: element,
    head: { append(s) { added.push(s); if (onScript) onScript(s, win); } },
  };
  const win = {
    document: doc,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; },
  };
  return { win, doc, added, timers };
}

// A container that can say whether an element is inside it.
function container(name) {
  const kids = new Set();
  return { name, isConnected: true, add(el) { kids.add(el); return el; }, contains: el => el === this || kids.has(el) };
}

// Google's script arrives a moment after it's added.
const loadsGoogle = g => (s, win) => setImmediate(() => { win.google = g.google; s.fire('load'); });

test("load adds Google's script once per window, however many sign-in objects ask", async () => {
  const g = fakeGoogle();
  const page = fakePage(loadsGoogle(g));
  const a = S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc });
  const b = S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc });
  await Promise.all([a.load(), b.load(), a.load()]);
  assert.equal(page.added.length, 1);
  const s = page.added[0];
  assert.equal(s.tagName, 'SCRIPT');
  assert.equal(s.attrs.src, 'https://accounts.google.com/gsi/client');
  assert.equal(S.GIS_URL, 'https://accounts.google.com/gsi/client');
  assert.equal(s.async, true);
  assert.equal(page.timers[0].ms, 20000, 'a 20-second limit by default');
  assert.equal(page.timers[0].fn, null, 'cleared once loaded');
  await b.load();
  assert.equal(page.added.length, 1, 'already loaded');
  // A page where Google's script is already there adds nothing.
  const ready = fakePage();
  ready.win.google = fakeGoogle().google;
  await S.create({ clientId: CLIENT_ID, win: ready.win, doc: ready.doc }).load();
  assert.equal(ready.added.length, 0);
});

test("load: a blocked script, one that never answers, or one that isn't Google's sign-in, reject with 'load'", async () => {
  const blocked = fakePage(s => setImmediate(() => s.fire('error')));
  const c = S.create({ clientId: CLIENT_ID, win: blocked.win, doc: blocked.doc });
  await assert.rejects(c.load(), e => e instanceof S.SignInError && e.code === 'load' && e.message === S.MESSAGES.load);
  assert.equal(blocked.added[0].removed, true, 'the failed script is taken out');
  await assert.rejects(c.load(), e => e.code === 'load');
  assert.equal(blocked.added.length, 2, 'a later try adds the script again');

  const stalled = fakePage(() => {});
  const p = S.create({ clientId: CLIENT_ID, win: stalled.win, doc: stalled.doc, loadTimeoutMs: 5000 }).load();
  assert.equal(stalled.timers[0].ms, 5000);
  stalled.timers[0].fn();   // 5 seconds pass
  await assert.rejects(p, e => e.code === 'load');
  assert.equal(stalled.added[0].removed, true);

  const wrong = fakePage((s, win) => setImmediate(() => { win.google = { accounts: {} }; s.fire('load'); }));
  await assert.rejects(S.create({ clientId: CLIENT_ID, win: wrong.win, doc: wrong.doc }).load(), e => e.code === 'load');

  const noWindow = S.create({ clientId: CLIENT_ID, win: null, doc: null });
  await assert.rejects(noWindow.load(), e => e.code === 'load');
});

test("renderButton sets Google up once, with OnTime's settings, and draws the button", async () => {
  const g = fakeGoogle();
  const page = fakePage(loadsGoogle(g));
  const signIn = S.create({ clientId: '  ' + CLIENT_ID + ' ', win: page.win, doc: page.doc });
  const box = container('landing');
  await signIn.renderButton(box, { onCredential() {}, onError() {} });
  assert.equal(g.calls.initialize.length, 1);
  const cfg = g.calls.initialize[0];
  assert.deepEqual(Object.keys(cfg).sort(), ['auto_select', 'callback', 'client_id', 'itp_support', 'use_fedcm_for_prompt', 'ux_mode']);
  assert.equal(cfg.client_id, CLIENT_ID);
  assert.equal(typeof cfg.callback, 'function');
  assert.equal(cfg.ux_mode, 'popup');
  assert.equal(cfg.auto_select, false);
  assert.equal(cfg.itp_support, true);
  assert.equal(cfg.use_fedcm_for_prompt, true);
  assert.equal(g.calls.renderButton.length, 1);
  assert.equal(g.calls.renderButton[0].container, box);
  assert.deepEqual(g.calls.renderButton[0].options, {
    type: 'standard', theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', logo_alignment: 'left',
  });
  await signIn.renderButton(container('setup'), { onCredential() {}, text: 'continue_with' });
  assert.equal(g.calls.initialize.length, 1, 'Google is set up once per page');
  assert.equal(g.calls.renderButton[1].options.text, 'continue_with');
  await signIn.renderButton(container('odd'), { onCredential() {}, text: 'Click me' });
  assert.equal(g.calls.renderButton[2].options.text, 'signin_with', "only Google's own button texts");
  // Another sign-in object on the same page shares the setup.
  await S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc }).renderButton(container('other'), {});
  assert.equal(g.calls.initialize.length, 1);
  assert.equal(page.added.length, 1);
});

test('a credential goes to the button the teacher used, else to the newest button', async () => {
  const g = fakeGoogle();
  const page = fakePage(loadsGoogle(g));
  const signIn = S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc });
  const got = [];
  const first = container('sign in');
  const second = container('set up');
  await signIn.renderButton(first, { onCredential: t => got.push(['first', t]) });
  await signIn.renderButton(second, { onCredential: t => got.push(['second', t]) });
  const callback = g.calls.initialize[0].callback;
  callback({ credential: ID_TOKEN, select_by: 'btn' });
  assert.deepEqual(got, [['second', ID_TOKEN]], 'the newest, when nothing has the focus');
  page.doc.activeElement = first.add({ tag: 'iframe' });
  callback({ credential: ID_TOKEN });
  assert.deepEqual(got[1], ['first', ID_TOKEN], 'the one holding the focus (Google draws the button in a frame)');
  page.doc.activeElement = second.add({ tag: 'iframe' });
  callback({ credential: 'another-token' });
  assert.deepEqual(got[2], ['second', 'another-token']);
  // Drawing the same container again replaces its handlers.
  await signIn.renderButton(first, { onCredential: t => got.push(['first again', t]) });
  page.doc.activeElement = null;
  callback({ credential: ID_TOKEN });
  assert.deepEqual(got[3], ['first again', ID_TOKEN]);
  // A button taken off the page doesn't get credentials while another is there.
  first.isConnected = false;
  callback({ credential: ID_TOKEN });
  assert.deepEqual(got[4], ['second', ID_TOKEN]);
});

test("Google's callback without a credential, and a failing onCredential, reach onError", async () => {
  const g = fakeGoogle();
  const page = fakePage(loadsGoogle(g));
  const errors = [];
  let fail = null;
  await S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc }).renderButton(container('x'), {
    onCredential: () => (fail ? fail() : undefined),
    onError: e => errors.push(e),
  });
  const callback = g.calls.initialize[0].callback;
  callback({});
  callback(null);
  assert.equal(errors.length, 2);
  assert.ok(errors.every(e => e instanceof S.SignInError && e.code === 'failed' && e.message === S.MESSAGES.failed));
  fail = () => { throw new Error('page bug'); };
  callback({ credential: ID_TOKEN });
  assert.equal(errors[2].message, 'page bug');
  const refused = Object.assign(new Error('Sign in with your school Google account.'), { code: 'auth' });
  fail = () => Promise.reject(refused);
  callback({ credential: ID_TOKEN });
  await tick();
  assert.equal(errors[3], refused, "the script's refusal, passed on as it is");
  // Without an onError nothing throws out of Google's callback.
  const quiet = fakeGoogle();
  const page2 = fakePage(loadsGoogle(quiet));
  await S.create({ clientId: CLIENT_ID, win: page2.win, doc: page2.doc }).renderButton(container('y'), {});
  assert.doesNotThrow(() => quiet.calls.initialize[0].callback({}));
  assert.doesNotThrow(() => quiet.calls.initialize[0].callback({ credential: ID_TOKEN }));
});

test('renderButton problems reach the page once: through onError when given, or as a rejection', async () => {
  // Google's script blocked.
  const blocked = fakePage(s => setImmediate(() => s.fire('error')));
  const errors = [];
  const signIn = S.create({ clientId: CLIENT_ID, win: blocked.win, doc: blocked.doc });
  await signIn.renderButton(container('x'), { onCredential() {}, onError: e => errors.push(e) });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'load');
  assert.equal(errors[0].message, S.MESSAGES.load);
  await assert.rejects(signIn.renderButton(container('x'), { onCredential() {} }), e => e.code === 'load');
  // No client ID in config.js, or one that isn't a client ID.
  for (const id of ['', null, 'not-a-client-id', CLIENT_ID + '.evil.example']) {
    const page = fakePage(loadsGoogle(fakeGoogle()));
    const s = S.create({ clientId: id, win: page.win, doc: page.doc });
    await assert.rejects(s.renderButton(container('x'), {}), e => e.code === 'config' && e.message === S.MESSAGES.config, String(id));
    assert.equal(page.added.length, 0, "Google's script isn't even loaded");
  }
  // Google's own renderButton failing.
  const g = fakeGoogle();
  g.google.accounts.id.renderButton = () => { throw new Error('bad parent'); };
  const page = fakePage(loadsGoogle(g));
  const errs = [];
  await S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc }).renderButton(container('x'), { onError: e => errs.push(e.code) });
  assert.deepEqual(errs, ['failed']);
  await assert.rejects(S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc }).renderButton(null, {}), e => e.code === 'failed');
});

test("disableAutoSelect asks Google once it's loaded, and is harmless before", async () => {
  const g = fakeGoogle();
  const page = fakePage(loadsGoogle(g));
  const signIn = S.create({ clientId: CLIENT_ID, win: page.win, doc: page.doc });
  assert.doesNotThrow(() => signIn.disableAutoSelect());
  assert.equal(g.calls.disableAutoSelect, 0);
  await signIn.load();
  signIn.disableAutoSelect();
  assert.equal(g.calls.disableAutoSelect, 1);
  g.google.accounts.id.disableAutoSelect = () => { throw new Error('gone'); };
  assert.doesNotThrow(() => signIn.disableAutoSelect());
});

test("Google's error codes become CensorSearch's plain sentences", () => {
  const cases = [
    ['load', S.MESSAGES.load], ['popup_failed_to_open', S.MESSAGES.popupBlocked], ['popup_closed', S.MESSAGES.popupClosed],
    ['access_denied', S.MESSAGES.denied], ['admin_policy_enforced', S.MESSAGES.admin], ['org_internal', S.MESSAGES.internal],
    ['network', S.MESSAGES.unreachable], ['config', S.MESSAGES.config], ['something_new', S.MESSAGES.failed], ['', S.MESSAGES.failed],
  ];
  for (const [code, message] of cases) {
    assert.equal(S.messageFor(code), message, code);
    const e = new S.SignInError(code);
    assert.ok(e instanceof Error);
    assert.equal(e.name, 'SignInError');
    assert.equal(e.code, code || 'failed');
    assert.equal(e.message, message);
  }
  assert.equal(new S.SignInError('load', 'Own words.').message, 'Own words.');
  for (const m of Object.values(S.MESSAGES)) {
    assert.ok(!m.includes('!'), m);
    assert.ok(!/CensorSearch/.test(m), 'the messages name OnTime: ' + m);
  }
  assert.equal(S.isClientId(CLIENT_ID), true);
  assert.equal(S.isClientId(CLIENT_ID.toUpperCase()), false);
});

test('in a page it defines window.OnTimeSignIn and nothing else at the top level', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'signin.js'), 'utf8');
  const body = code.replace(/^(\s*\/\/.*\n)+/, '');
  assert.match(body, /^\(function \(root, factory\) \{/);
  const ctx = vm.createContext({});
  ctx.self = ctx;
  vm.runInContext(code, ctx);
  assert.deepEqual(Object.keys(ctx).filter(k => k !== 'self'), ['OnTimeSignIn']);
  assert.equal(typeof ctx.OnTimeSignIn.create, 'function');
});
