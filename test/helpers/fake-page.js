// A small stand-in for a browser tab, enough to run OnTime's page scripts (src/*-page.js with src/ui.js and the rest)
// in Node: the page's own HTML parsed into elements, events that bubble, focus, typing, timers and a clock the test
// moves by hand, localStorage, location, and fetch answered by a stand-in for OnTime's script.
//
// It's no browser: no layout, no CSS, no real Google sign-in. A click carries the spot the test gives it, and the
// test decides what is where. Every name and address is made up.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Api = require('../../src/api.js');

const ROOT = path.join(__dirname, '..', '..');
const T0 = Date.parse('2026-12-15T07:30:00.000Z');   // Tuesday 15 December 2026, 10:30 in Kuwait
const HOUR = 3600000;
const SCRIPT_URL = 'https://script.google.com/macros/s/fake-deployment-id/exec';
const CLIENT_ID = '123456789012-fakeclientidfortests0.apps.googleusercontent.com';
const iso = ms => new Date(ms).toISOString();
const tick = () => new Promise(r => setImmediate(r));
async function settle(n = 8) { for (let i = 0; i < n; i++) await tick(); }

// ---------------------------------------------------------------------------------------------
// Nodes

// The links between nodes are hidden from enumeration, so a failed assertion prints a node, not the whole page.
const hide = (obj, props) => { for (const k of Object.keys(props)) Object.defineProperty(obj, k, { value: props[k], writable: true, enumerable: false }); };

class Node {
  constructor(doc) { hide(this, { ownerDocument: doc, parentNode: null, childNodes: [], listeners: {} }); }
  get isConnected() {
    let n = this;
    while (n) { if (n === this.ownerDocument) return true; n = n.parentNode; }
    return false;
  }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(); if (String(v)) this.append(String(v)); }
  get children() { return this.childNodes.filter(c => c instanceof Element); }
  get firstChild() { return this.childNodes[0] || null; }
  contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  wrap(k) { return typeof k === 'string' || typeof k === 'number' ? new Text(this.ownerDocument, String(k)) : k; }
  detach() { if (this.parentNode) { const p = this.parentNode; p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } }
  insertBefore(node, ref) {
    const n = this.wrap(node);
    if (n === ref) return n;
    n.detach();
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    n.parentNode = this;
    return n;
  }
  append(...kids) { for (const k of kids) this.insertBefore(k, null); }
  prepend(...kids) { const first = this.childNodes[0] || null; for (const k of kids) this.insertBefore(k, first); }
  replaceChildren(...kids) { for (const c of this.childNodes.slice()) c.detach(); this.append(...kids); }
  remove() { this.detach(); }
  after(...kids) {
    const p = this.parentNode;
    if (!p) return;
    const next = p.childNodes[p.childNodes.indexOf(this) + 1] || null;
    for (const k of kids) p.insertBefore(k, next);
  }
  replaceWith(...kids) {
    const p = this.parentNode;
    if (!p) return;
    const next = p.childNodes[p.childNodes.indexOf(this) + 1] || null;
    this.detach();
    for (const k of kids) p.insertBefore(k, next);
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) { const l = this.listeners[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
}

class Text extends Node {
  constructor(doc, text) { super(doc); this.data = text; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}

class ClassList {
  constructor(el) { this.el = el; }
  list() { return (this.el.getAttribute('class') || '').split(/\s+/).filter(Boolean); }
  contains(c) { return this.list().includes(c); }
  add(...cs) { const l = this.list(); for (const c of cs) if (!l.includes(c)) l.push(c); this.el.setAttribute('class', l.join(' ')); }
  remove(...cs) { this.el.setAttribute('class', this.list().filter(c => !cs.includes(c)).join(' ')); }
  toggle(c, force) {
    const on = force === undefined ? !this.contains(c) : !!force;
    if (on) this.add(c); else this.remove(c);
    return on;
  }
}

const EDITABLE_INPUT = t => !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(t || 'text');

class Element extends Node {
  constructor(doc, tag) {
    super(doc);
    this.tagName = tag.toUpperCase();
    hide(this, { attrs: new Map(), classList: new ClassList(this) });
    this.style = {};
    this.isContentEditable = false;
    this._value = null;
    this.checked = false;
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  hasAttribute(k) { return this.attrs.has(k); }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get type() { return this.getAttribute('type') || (this.tagName === 'INPUT' ? 'text' : this.tagName === 'BUTTON' ? 'submit' : ''); }
  get title() { return this.getAttribute('title') || ''; }
  set title(v) { this.setAttribute('title', v); }
  get href() { return this.getAttribute('href') || ''; }
  set href(v) { this.setAttribute('href', v); }
  get src() { return this.getAttribute('src') || ''; }
  set src(v) { this.setAttribute('src', v); }
  get value() { return this._value === null ? (this.tagName === 'TEXTAREA' ? this.textContent : this.getAttribute('value') || '') : this._value; }
  set value(v) { this._value = String(v); }
  get editable() { return this.tagName === 'TEXTAREA' || (this.tagName === 'INPUT' && EDITABLE_INPUT(this.type)); }
  // Inside something hidden, or a disabled button or fieldset: what a click or focus can't reach.
  get unreachable() {
    for (let n = this; n && n instanceof Element; n = n.parentNode) if (n.hidden) return true;
    return false;
  }
  get disabledNow() {
    if (this.disabled) return true;
    for (let n = this.parentNode; n && n instanceof Element; n = n.parentNode) if (n.tagName === 'FIELDSET' && n.disabled) return true;
    return false;
  }
  matches(sel) { return sel.split(',').some(s => matchOne(this, s.trim())); }
  closest(sel) { for (let n = this; n && n instanceof Element; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = n => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() {
    const doc = this.ownerDocument;
    if (!this.isConnected || this.unreachable || this.disabledNow) return;
    const before = doc.activeElement;
    if (before === this) return;
    doc._active = this;
    if (before && before !== doc.body) doc.fire(before, 'focusout', { relatedTarget: this });
    doc.fire(this, 'focusin', { relatedTarget: before });
  }
  blur() { if (this.ownerDocument._active === this) this.ownerDocument._active = null; }
  scrollIntoView() {}
}

// Selectors the pages use: tag, .class, #id, [attr], [attr="value"], combined (a[aria-current]).
function matchOne(el, sel) {
  const re = /^([a-zA-Z0-9]*)((?:\.[\w-]+|#[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/;
  const m = re.exec(sel);
  if (!m) throw new Error('fake-page: selector not supported: ' + sel);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  const parts = m[2].match(/\.[\w-]+|#[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g) || [];
  return parts.every(p => {
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '#') return el.id === p.slice(1);
    const a = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(p);
    return a[2] === undefined ? el.hasAttribute(a[1]) : el.getAttribute(a[1]) === a[2];
  });
}

class Document extends Node {
  constructor() {
    super(null);
    hide(this, { _active: null });
    this.ownerDocument = this;
    this.title = '';
    this.hidden = false;
    this.visibilityState = 'visible';
  }
  get documentElement() { return this.children[0] || null; }
  get head() { return this.documentElement && this.documentElement.querySelector('head'); }
  get body() { return this.documentElement && this.documentElement.querySelector('body'); }
  get activeElement() { return this._active && this._active.isConnected ? this._active : this.body; }
  createElement(tag) { return new Element(this, tag); }
  createTextNode(t) { return new Text(this, String(t)); }
  getElementById(id) {
    const walk = n => { for (const c of n.children) { if (c.id === id) return c; const f = walk(c); if (f) return f; } return null; };
    return walk(this);
  }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  // Sends an event from target up to the document. Returns the event.
  fire(target, type, props) {
    let stopped = false;
    const ev = Object.assign({
      type, target, bubbles: true, defaultPrevented: false, detail: 0,
      ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, isComposing: false,
      preventDefault() { ev.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
    }, props || {});
    for (let n = target; n && !stopped; n = n.parentNode) {
      ev.currentTarget = n;
      for (const fn of (n.listeners[type] || []).slice()) fn.call(n, ev);
    }
    return ev;
  }
}

// ---------------------------------------------------------------------------------------------
// HTML → nodes. Enough for OnTime's own four pages: elements, attributes, text, comments and a few entities.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const decode = s => s.replace(/&(lt|gt|amp|quot|#39|nbsp);/g, (m, e) => ({ lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", nbsp: ' ' })[e]);

function parseHtml(html) {
  const doc = new Document();
  const stack = [doc];
  const top = () => stack[stack.length - 1];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|[^<]+/gi;
  let m;
  while ((m = re.exec(html))) {
    const [tok, close, open, attrText] = m;
    if (close) {
      const tag = close.toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === tag) { stack.length = i; break; }
    } else if (open) {
      const el = doc.createElement(open);
      const are = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let a;
      while ((a = are.exec(attrText || ''))) el.setAttribute(a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ''));
      if (el.tagName === 'INPUT' && el.hasAttribute('checked')) el.checked = true;
      top().append(el);
      if (!VOID.has(open.toLowerCase()) && !/\/>$/.test(tok)) stack.push(el);
    } else if (tok[0] !== '<') {
      top().append(new Text(doc, decode(tok)));
    }
  }
  return doc;
}

// ---------------------------------------------------------------------------------------------
// A clock and timers that move only when the test says so.

function fakeTimers(clock) {
  let next = 1;
  const timers = new Map();
  const add = (fn, ms, every) => { const id = next++; timers.set(id, { fn, at: clock.now + Math.max(0, Number(ms) || 0), every }); return id; };
  return {
    setTimeout: (fn, ms) => add(fn, ms, 0),
    setInterval: (fn, ms) => add(fn, ms, Math.max(1, Number(ms) || 0)),
    clearTimeout: id => { timers.delete(id); },
    clearInterval: id => { timers.delete(id); },
    // Moves the clock on by ms, running each timer when its time comes (and the promises it starts).
    async advance(ms) {
      const end = clock.now + ms;
      for (;;) {
        let id = null, t = null;
        for (const [k, v] of timers) if (v.at <= end && (!t || v.at < t.at)) { id = k; t = v; }
        if (!t) break;
        clock.now = Math.max(clock.now, t.at);
        if (t.every) t.at += t.every; else timers.delete(id);
        t.fn();
        await settle();
      }
      clock.now = end;
      await settle();
    },
  };
}

function fakeStorage() {
  const map = new Map();
  return {
    map,
    get length() { return map.size; },
    key: i => Array.from(map.keys())[i] || null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: k => { map.delete(k); },
    clear: () => map.clear(),
  };
}

// ---------------------------------------------------------------------------------------------
// A stand-in for OnTime's script (apps-script/Code.js), answering as its API does (PRD "Script API"). Small on
// purpose: the real script has its own tests. Tests may answer a request themselves with script.intercept.

const ADMIN_SHEET_URL = 'https://docs.google.com/spreadsheets/d/admin-sheet/edit';

function fakeScript(clock) {
  const s = {
    clock,
    users: new Map(),        // email → { name, isAdmin, staff (on the staff list: may set up classes) }
    passwords: new Map(),    // email → an OnTime password (passwordSession)
    sessions: new Map(),     // token → email
    classes: [],             // { classId, name, room, block, teacherName, teacherEmail, roster, created }
    trips: new Map(),        // eventId → { eventId, classId, email, name, outAt, inAt, result }
    built: new Map(),        // requestId → classId
    calls: [],               // every request body, in order
    intercept: null,         // body => undefined (answer normally) | an answer | 'lost' | 'hang' | a Promise of one
    thresholds: { lateMinutes: 7, veryLateMinutes: 14 },
  };
  const ok = extra => Object.assign({ ok: true }, extra, { serverTime: iso(clock.now) });
  const fail = (code, error) => ({ ok: false, code, error, serverTime: iso(clock.now) });
  const info = c => ({ classId: c.classId, name: c.name, room: c.room, teacherName: c.teacherName, teacherEmail: c.teacherEmail,
    sheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-' + c.classId + '/edit', studentCount: c.roster.length, created: c.created,
    block: c.block || '' });
  const open = t => ({ eventId: t.eventId, classId: t.classId, className: s.classes.find(c => c.classId === t.classId).name, name: t.name, email: t.email, outAt: t.outAt });
  const home = email => {
    const u = s.users.get(email);
    return { user: { email, name: u.name, isAdmin: !!u.isAdmin, canCreateClasses: canCreate(email) }, classes: s.classes.filter(c => c.teacherEmail === email).map(info), thresholds: s.thresholds };
  };
  const canCreate = email => { const u = s.users.get(email); return !!(u.isAdmin || u.staff); };

  // staff: on the staff list (the default), so they may set up classes.
  s.addUser = (email, name, isAdmin, staff = true) => { s.users.set(email, { name, isAdmin: !!isAdmin, staff: !!staff }); };
  s.session = email => { const token = 'tok-' + email.split('@')[0]; s.sessions.set(token, email); return { token, expiresAt: clock.now + 12 * HOUR, user: home(email).user }; };
  s.addClass = (email, c) => {
    const cls = Object.assign({ classId: 'class-' + (s.classes.length + 1), room: '', teacherName: s.users.get(email).name, teacherEmail: email, roster: [], created: iso(clock.now - 30 * 86400000) }, c);
    s.classes.push(cls);
    return cls;
  };
  s.out = (classId, email, minutesAgo) => {
    const c = s.classes.find(x => x.classId === classId);
    const st = c.roster.find(x => x.email === email);
    const eventId = 'ev-' + email.split('@')[0].replace(/[^a-z0-9]/g, '') + '-0000-0000';
    s.trips.set(eventId, { eventId, classId, email, name: st.name, outAt: iso(clock.now - minutesAgo * 60000), inAt: '', result: 'Out' });
    return eventId;
  };
  s.openTrips = () => Array.from(s.trips.values()).filter(t => t.result === 'Out');
  s.callsOf = action => s.calls.filter(b => b.action === action);

  s.answer = body => {
    if (body.action === 'session') return fail('auth', "Google didn't confirm this sign-in.");
    if (body.action === 'passwordSession') {
      const who = String(body.email || '').trim().toLowerCase();
      if (!s.users.has(who) || s.passwords.get(who) !== String(body.password || '').trim()) return fail('auth', "That email and password don't match.");
      const session = s.session(who);
      if (body.remember === true) session.expiresAt = clock.now + 720 * HOUR;
      return ok(Object.assign({ session: { token: session.token, expiresAt: session.expiresAt } }, home(who)));
    }
    const email = s.sessions.get(body.session);
    if (!email) return fail('auth', 'Your sign-in has run out. Sign in again.');
    const cls = () => s.classes.find(c => c.classId === body.classId && c.teacherEmail === email);
    switch (body.action) {
      case 'me': return ok(home(email));
      case 'getClass': {
        const c = cls();
        if (!c) return fail('not-found', "OnTime couldn't find that class.");
        const mine = new Set(s.classes.filter(x => x.teacherEmail === email).map(x => x.classId));
        const trips = s.openTrips();
        return ok({ class: info(c), roster: c.roster, open: trips.filter(t => t.classId === c.classId).map(open),
          otherOpen: trips.filter(t => t.classId !== c.classId && mine.has(t.classId)).map(open), thresholds: s.thresholds });
      }
      case 'tripOut': {
        const c = cls();
        const had = s.trips.get(body.eventId);
        if (had) return ok({ trip: open(had) });
        if (s.openTrips().some(t => t.classId === c.classId && t.email === body.email)) return fail('already-out', 'This student is already signed out.');
        const st = c.roster.find(x => x.email === body.email);
        const t = { eventId: body.eventId, classId: c.classId, email: body.email, name: st.name, outAt: body.at, inAt: '', result: 'Out' };
        s.trips.set(t.eventId, t);
        return ok({ trip: open(t) });
      }
      case 'tripIn': {
        const t = s.trips.get(body.eventId);
        if (!t) return fail('not-found', "OnTime couldn't find that trip.");
        if (t.result === 'Out') {
          t.inAt = body.at;
          const min = (Date.parse(t.inAt) - Date.parse(t.outAt)) / 60000;
          t.result = min >= s.thresholds.veryLateMinutes ? 'Very late' : min >= s.thresholds.lateMinutes ? 'Late' : 'On time';
        }
        return ok({ trip: Object.assign(open(t), { inAt: t.inAt, result: t.result, minutes: Math.round((Date.parse(t.inAt) - Date.parse(t.outAt)) / 6000) / 10 }) });
      }
      case 'tripUpdate': return ok({ trip: open(s.trips.get(body.eventId)) });
      case 'tripUndo': {
        const t = s.trips.get(body.eventId);
        if (!t) return ok({ undone: 'none' });
        if (t.result === 'Out' && body.reopen === true) return ok({ undone: 'in' });   // a sign-in's undo never deletes
        if (t.result === 'Out') { s.trips.delete(body.eventId); return ok({ undone: 'out' }); }
        t.result = 'Out';
        t.inAt = '';
        return ok({ undone: 'in' });
      }
      case 'createClass': {
        if (!canCreate(email)) return fail('forbidden', "Only staff on OnTime's staff list can set up classes. Ask an OnTime admin to add you to it.");
        const id = body.requestId;
        if (id && s.built.has(id)) return ok({ class: info(s.classes.find(c => c.classId === s.built.get(id))) });
        const c = s.addClass(email, { name: body.name, room: body.room, block: body.block || '', teacherName: body.teacherName, roster: body.students, created: iso(clock.now) });
        if (id) s.built.set(id, c.classId);
        return ok({ class: info(c) });
      }
      case 'getOut': {
        const isAdmin = s.users.get(email).isAdmin;
        if (!isAdmin && !s.classes.some(c => c.teacherEmail === email)) return fail('forbidden', 'This page is for teachers and administrators.');
        const rows = s.openTrips().map(t => Object.assign(open(t), { teacherName: s.classes.find(c => c.classId === t.classId).teacherName, room: '' }));
        return ok(Object.assign({ rows, thresholds: s.thresholds }, isAdmin ? { adminSheetUrl: ADMIN_SHEET_URL } : {}));
      }
      default: return fail('bad-request', 'Unknown action.');
    }
  };

  // fetch, as the page calls it: lost connections reject, as the browser's fetch does.
  s.fetch = (url, init) => {
    const body = JSON.parse(init.body);
    s.calls.push(body);
    let a = s.intercept ? s.intercept(body) : undefined;
    if (a === undefined) a = s.answer(body);
    const respond = v => {
      if (v === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (v === 'hang') return new Promise((resolve, reject) => {
        if (init.signal) init.signal.addEventListener('abort', () => reject(new Error('AbortError')));
      });
      return Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify(v)) });
    };
    return a && typeof a.then === 'function' ? a.then(respond) : respond(a);
  };
  return s;
}

// ---------------------------------------------------------------------------------------------
// Opening a page

// file: 'class.html' etc. o: { search, script, session (an email), storage, fine (a laptop: mouse and keyboard),
// lastClass, confirm (answers window.confirm), locks (Web Locks for navigator.locks), config (added to config.js's) }.
async function openPage(file, o = {}) {
  const clock = o.clock || { now: T0 };
  const timers = fakeTimers(clock);
  const script = o.script || fakeScript(clock);
  const storage = o.storage || fakeStorage();
  const doc = parseHtml(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const replaced = [];
  const confirms = [];
  const winListeners = {};
  const prefix = 'ontime.';
  if (o.session) {
    const s = script.session(o.session);
    storage.setItem(prefix + 'session', JSON.stringify({ token: s.token, expiresAt: s.expiresAt, user: s.user, offsetMs: 0 }));
  }
  if (o.lastClass) storage.setItem(prefix + 'lastClass', o.lastClass);
  const search = o.search || '';
  const sandbox = {
    document: doc,
    console: { log() {}, info() {}, warn() {}, error: o.onError || (() => {}) },
    location: { search, href: 'https://teacher.example/ontime/' + file + search, replace: url => { replaced.push(url); } },
    localStorage: storage,
    navigator: { onLine: true, locks: o.locks },
    ONTIME_CONFIG: Object.assign({ appName: 'OnTime', schoolName: 'Test School', googleClientId: CLIENT_ID, scriptUrl: SCRIPT_URL, repoUrl: 'https://example.com/ontime' }, o.config),
    matchMedia: q => ({ matches: !!o.fine && /pointer:\s*fine/.test(q) }),
    confirm: m => { confirms.push(m); return o.confirm === undefined ? true : !!o.confirm; },
    fetch: script.fetch,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    URLSearchParams, AbortController, crypto: globalThis.crypto,
    addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
    removeEventListener: (t, fn) => { const l = winListeners[t] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    __now: () => clock.now,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext('Date.now = function () { return __now(); };', ctx);
  // The page's own scripts, in the page's order; config.js is the one above.
  for (const s of doc.head.querySelectorAll('script')) {
    const src = s.getAttribute('src');
    if (src === 'config.js') continue;
    vm.runInContext(fs.readFileSync(path.join(ROOT, src), 'utf8'), ctx, { filename: src });
  }
  await settle();

  const $ = id => doc.getElementById(id);
  const page = {
    win: sandbox, doc, $, clock, timers, script, storage, replaced, confirms,
    advance: ms => timers.advance(ms),
    settle,
    // A click, by pointer at a spot (x, y) unless o.keyboard. A disabled or hidden button takes no click.
    async click(el, at = {}) {
      if (!el) throw new Error('fake-page: nothing to click');
      if (el.unreachable || el.disabledNow) return null;
      const props = at.keyboard ? { detail: 0, clientX: 0, clientY: 0 } : { detail: at.detail || 1, clientX: at.x || 10, clientY: at.y || 10 };
      el.focus();
      const ev = doc.fire(el, 'click', props);
      await settle();
      return ev;
    },
    // A key pressed where the focus is. A printable key nobody prevented types into the box that has the focus then.
    async key(key, mods = {}) {
      const target = doc.activeElement;
      const ev = doc.fire(target, 'keydown', Object.assign({ key }, mods));
      if (!ev.defaultPrevented && key.length === 1 && !mods.ctrlKey && !mods.metaKey && !mods.altKey) {
        const t = doc.activeElement;
        if (t.editable) { t.value = t.value + key; doc.fire(t, 'input'); }
      }
      await settle();
      return ev;
    },
    async type(text) { for (const ch of text) await page.key(ch); },
    fireWindow(type) { for (const fn of (winListeners[type] || []).slice()) fn({ type }); },
    outbox: () => JSON.parse(storage.getItem(prefix + 'outbox') || '[]'),
    toasts: () => doc.querySelectorAll('.toast').map(t => t.querySelector('.toast-text').textContent),
    text: el => el.textContent.replace(/\s+/g, ' ').trim(),
  };
  return page;
}

module.exports = { openPage, fakeScript, fakeStorage, parseHtml, settle, T0, HOUR, iso, CLIENT_ID, SCRIPT_URL, Api };
