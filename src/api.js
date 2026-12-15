// OnTimeApi: the pages' only way to OnTime's script (apps-script/Code.js): sign-in, requests, and the outbox
// (PRD "Speed and the outbox"). Works in the browser (window.OnTimeApi) and Node.
//
// The outbox is why a tap changes the screen at once: the page queues the change here and moves on. Changes are kept
// in browser storage, sent one at a time and in order, and retried until the script confirms each one, so a slow or
// dropped connection, or a reload, loses nothing. Each change carries an id made on the device, so a retry of a change
// the script already has does nothing twice.
//
// Every tab of the site shares one outbox. Only one tab sends at a time (Web Locks, where the browser has them), so two
// tabs never send the same change at once. Each change belongs to the teacher who made it: it's sent only with that
// teacher's sign-in, and waits, kept, while someone else is signed in on the device.
//
// Every request carries sentAt, the script's time (serverNow) at the moment it's sent, fresh on every retry. With the
// tap's own time (`at`, on the same clock) the script can tell how long a change waited in the outbox, and keep the
// time of a tap made while the Wi-Fi was down.
//
// Live, every call is a POST of JSON as text/plain (a "simple" request, so the browser sends no preflight, which Apps
// Script can't answer). In demo mode the page passes a transport instead (dev/demo-backend.js) and nothing leaves the
// browser.
//
// Browser storage, under storagePrefix ('ontime.' live, 'ontime.demo.' in the demo): `session` (the script's own
// sign-in token, valid 12 hours, or 30 days after a password sign-in that asked to be kept; never Google's token or
// the password), `outbox` (changes not yet confirmed) and `lastClass`. signOut()
// clears all three.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeApi = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Worth trying again: the connection, a busy lock, or a hiccup in the script. Anything else won't change on a retry.
  const RETRYABLE = ['network', 'busy', 'server'];
  const DEFAULT_DELAYS = [1000, 2000, 5000, 10000, 30000];
  const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
  const LOCK_NAME = 'ontime-outbox';
  // Lost connections in a row, while the device says it's online, before the status stops blaming the Wi-Fi. A script
  // no longer open to "Anyone" fails exactly like a lost connection (Google's sign-in page answers, without CORS).
  const UNREACHABLE_AFTER = 3;

  // Used when the script's answer has no message of its own, and for problems on the way to the script.
  const MESSAGES = {
    network: "OnTime can't be reached. Check the connection, then try again.",
    unreachable: "OnTime's script can't be reached, though this device seems to be online. If other sites work, " +
      'the script may no longer be deployed for Anyone. Changes wait here until it answers.',
    timeout: "OnTime's script took too long to answer. Try again.",
    http: status => "OnTime's script answered with an error (HTTP " + status + '). Try again.',
    unreadable: "OnTime's script didn't answer as expected. It may not be deployed for Anyone yet.",
    noScript: "OnTime isn't connected to its script yet: config.js has no script address.",
    server: "Something went wrong in OnTime's script. Try again.",
    busy: 'OnTime is busy with other changes. It will try again.',
    auth: 'Your sign-in has run out. Sign in again.',
    forbidden: 'This class belongs to another teacher.',
    'not-found': "OnTime couldn't find that.",
    'bad-request': "OnTime couldn't use that change.",
    'already-out': 'This student is already signed out.',
    'not-on-roster': "This student isn't on the class's roster.",
    locked: 'Too many wrong passwords. Wait a few minutes, then try again.',
  };

  class ApiError extends Error {
    constructor(code, message) {
      const c = typeof code === 'string' && code ? code : 'server';
      const fallback = typeof MESSAGES[c] === 'string' ? MESSAGES[c] : MESSAGES.server;
      super(typeof message === 'string' && message.trim() ? message : fallback);
      this.name = 'ApiError';
      this.code = c;
      this.retryable = RETRYABLE.indexOf(c) >= 0;
    }
  }

  // An id for a trip, made on the device (crypto.randomUUID needs https or localhost; the fallback doesn't).
  function newEventId(cryptoImpl) {
    const c = cryptoImpl !== undefined ? cryptoImpl : typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.randomUUID === 'function') {
      try {
        const id = c.randomUUID();
        if (EVENT_ID_RE.test(id)) return id;
      } catch (e) { /* not a secure page: use the fallback */ }
    }
    const b = new Uint8Array(16);
    if (c && typeof c.getRandomValues === 'function') c.getRandomValues(b);
    else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => (x < 16 ? '0' : '') + x.toString(16)).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  // Browser storage that never throws: private windows and full storage fall back to memory for this page's life.
  // A value that couldn't be stored is kept in memory and wins over the stored one, which is older.
  function safeStorage(s) {
    const mem = new Map();
    const ok = !!s && typeof s.getItem === 'function' && typeof s.setItem === 'function';
    return {
      get(k) {
        if (mem.has(k)) return mem.get(k);
        if (!ok) return null;
        try {
          const v = s.getItem(k);
          return v == null ? null : String(v);
        } catch (e) {
          return null;
        }
      },
      set(k, v) {
        if (ok) {
          try {
            s.setItem(k, v);
            mem.delete(k);
            return;
          } catch (e) { /* kept in memory below */ }
        }
        mem.set(k, v);
      },
      remove(k) {
        mem.delete(k);
        if (!ok) return;
        try { s.removeItem(k); } catch (e) { /* nothing to do */ }
      },
    };
  }

  function defaultStorage(win) {
    try {
      const w = win || (typeof window !== 'undefined' ? window : null);
      return w && w.localStorage ? w.localStorage : null;
    } catch (e) {
      return null;
    }
  }

  const parseJson = s => {
    if (typeof s !== 'string') return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  };
  const clone = v => JSON.parse(JSON.stringify(v));
  const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const validItem = i => isObject(i) && typeof i.id === 'string' && !!i.id && typeof i.action === 'string' && !!i.action && isObject(i.fields);
  const emailOf = s => (s && isObject(s.user) && typeof s.user.email === 'string' ? s.user.email.trim().toLowerCase() : '');
  // A change may go with this sign-in: it's this teacher's, or from before changes had an owner, or nobody is known.
  const mayGo = (item, email) => typeof item.owner !== 'string' || !item.owner || !email || item.owner === email;

  function create(opts) {
    const o = opts || {};
    // The page's window, for its storage and its online and visibilitychange events (in a browser, by default).
    const win = o.win !== undefined ? o.win : typeof window !== 'undefined' ? window : null;
    const prefix = typeof o.storagePrefix === 'string' ? o.storagePrefix : 'ontime.';
    const KEY = { session: prefix + 'session', outbox: prefix + 'outbox', lastClass: prefix + 'lastClass' };
    const store = safeStorage(o.storage !== undefined ? o.storage : defaultStorage(win));
    const now = typeof o.now === 'function' ? o.now : () => Date.now();
    const setT = typeof o.setTimeoutImpl === 'function' ? o.setTimeoutImpl : (fn, ms) => {
      const t = setTimeout(fn, ms);
      if (t && typeof t.unref === 'function') t.unref();   // Node: a waiting retry doesn't keep the process alive
      return t;
    };
    const clearT = typeof o.clearTimeoutImpl === 'function' ? o.clearTimeoutImpl : t => clearTimeout(t);
    const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : 30000;
    const delays = Array.isArray(o.retryDelaysMs) && o.retryDelaysMs.length && o.retryDelaysMs.every(d => Number(d) >= 0)
      ? o.retryDelaysMs.map(Number) : DEFAULT_DELAYS.slice();
    const transport = typeof o.transport === 'function' ? o.transport : null;
    const scriptUrl = String(o.scriptUrl || '').trim();
    const fetchImpl = typeof o.fetchImpl === 'function' ? o.fetchImpl
      : typeof fetch === 'function' ? (url, init) => fetch(url, init) : null;
    const nav = win && win.navigator ? win.navigator : null;
    // Web Locks (navigator.locks): one tab at a time sends the outbox. Without them, each tab sends on its own.
    const locks = (lm => (lm && typeof lm.request === 'function' ? lm : null))(o.locks !== undefined ? o.locks : nav && nav.locks);
    const online = () => { try { return !!nav && nav.onLine === true; } catch (e) { return false; } };

    const listeners = { sync: [], confirmed: [], dropped: [] };
    let running = false;        // a flush is under way (one at a time)
    let current = Promise.resolve();
    let timer = null;           // the next retry, or the first flush after loading
    let attempt = 0;            // retryable failures in a row, for the backoff
    let failure = null;         // the retryable error the outbox is waiting out
    let authError = null;       // why the session ended, while signed out
    let lastKey = null;         // the last sync event sent, to send only changes
    let knownEmail = '';        // the signed-in teacher, remembered after the session ends: their waiting changes stay theirs
    let lostInARow = 0;         // lost connections in a row while the device says it's online

    // ----- The script's clock. Each answer's serverTime was read between sending and receiving, so the offset between
    // the clocks lies between serverTime - received and serverTime - sent. Narrowing that window answer by answer keeps
    // timers steady; a window that no longer overlaps means a clock was changed, so it starts again.
    let lo = null;
    let hi = null;
    let seedOffset = 0;         // from the stored session, until this page hears from the script
    const stored = parseJson(store.get(KEY.session));
    if (stored && Number.isFinite(stored.offsetMs)) seedOffset = stored.offsetMs;

    function learnTime(serverTime, sentAt, receivedAt) {
      const s = typeof serverTime === 'string' ? Date.parse(serverTime) : NaN;
      if (!Number.isFinite(s) || !Number.isFinite(sentAt) || !Number.isFinite(receivedAt) || receivedAt < sentAt) return;
      const a = s - receivedAt;
      const b = s - sentAt;
      if (lo === null || a > hi || b < lo) { lo = a; hi = b; }
      else { lo = Math.max(lo, a); hi = Math.min(hi, b); }
    }
    const offset = () => (lo === null ? seedOffset : Math.round((lo + hi) / 2));
    const serverNow = () => now() + offset();

    // ----- Session

    function getSession() {
      const raw = store.get(KEY.session);
      if (raw == null) return null;
      const s = parseJson(raw);
      // Checked against the device's clock, corrected by what the script's answers said about it.
      if (!isObject(s) || typeof s.token !== 'string' || !s.token || !Number.isFinite(s.expiresAt) || s.expiresAt <= serverNow()) {
        store.remove(KEY.session);
        return null;
      }
      knownEmail = emailOf(s) || knownEmail;
      return { token: s.token, expiresAt: s.expiresAt, user: isObject(s.user) ? clone(s.user) : null };
    }

    // Whose changes this page sends and shows: the signed-in teacher, or the one who was until their session ended.
    function currentEmail() {
      const s = getSession();
      return s ? emailOf(s) : knownEmail;
    }

    function saveSession(token, expiresAt, user) {
      store.set(KEY.session, JSON.stringify({ token, expiresAt, user: isObject(user) ? user : null, offsetMs: offset() }));
    }

    // Forget the session that failed, unless another tab has signed in again since.
    function endSession(token, err) {
      const s = parseJson(store.get(KEY.session));
      if (!s || s.token === token) store.remove(KEY.session);
      authError = err;
    }

    // ----- Outbox storage: read and written whole on every change, so other tabs' changes aren't overwritten.

    function load() {
      const v = parseJson(store.get(KEY.outbox));
      return Array.isArray(v) ? v.filter(validItem) : [];
    }
    function save(list) {
      if (list.length) store.set(KEY.outbox, JSON.stringify(list));
      else store.remove(KEY.outbox);
    }
    function removeItem(id) {
      save(load().filter(i => i.id !== id));
    }
    // This teacher's changes (what the page shows and the outbox sends), in order.
    function mine() {
      const email = currentEmail();
      return load().filter(i => mayGo(i, email));
    }

    // ----- Events

    function emit(kind, args) {
      for (const cb of listeners[kind].slice()) {
        try { cb.apply(null, args); } catch (e) {
          // A page's listener must never stop the outbox.
          if (typeof console !== 'undefined' && console.error) console.error(e);
        }
      }
    }
    function on(kind, cb) {
      if (typeof cb !== 'function') return () => {};
      listeners[kind].push(cb);
      return () => {
        const i = listeners[kind].indexOf(cb);
        if (i >= 0) listeners[kind].splice(i, 1);
      };
    }

    // pending: this teacher's changes still to send. others: changes made under another account on this device,
    // waiting for that teacher to sign in here again.
    function syncState() {
      const session = getSession();
      const all = load();
      const pending = mine().length;
      const others = all.length - pending;
      if (!session) return { state: 'signed-out', pending, others, error: authError };
      if (!pending) return { state: 'saved', pending, others, error: null };
      if (failure && failure.code === 'network') {
        return { state: failure.unreachable ? 'unreachable' : 'offline', pending, others, error: failure };
      }
      if (failure) return { state: 'saving', pending, others, error: failure };
      return { state: 'saving', pending, others, error: null };
    }
    const keyOf = s => [s.state, s.pending, s.others, s.error ? s.error.code : ''].join('|');
    function announce() {
      const s = syncState();
      const key = keyOf(s);
      if (key === lastKey) return;
      lastKey = key;
      emit('sync', [s]);
    }

    // ----- Talking to the script

    function post(body) {
      return new Promise((resolve, reject) => {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        let settled = false;
        let t = null;
        const finish = (fn, v) => {
          if (settled) return;
          settled = true;
          clearT(t);
          fn(v);
        };
        t = setT(() => {
          if (settled) return;
          settled = true;
          if (ctrl) { try { ctrl.abort(); } catch (e) { /* already done */ } }
          reject(new ApiError('network', MESSAGES.timeout));
        }, timeoutMs);
        const init = {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(body),
          redirect: 'follow',     // Apps Script answers from script.googleusercontent.com, after a redirect
          credentials: 'omit',    // the session travels in the body; Google's cookies are never needed
        };
        if (ctrl) init.signal = ctrl.signal;
        const lost = () => finish(reject, new ApiError('network', MESSAGES.network));
        // fetch itself failed: no connection, or an answer the browser wouldn't hand over (no CORS header).
        const refused = () => finish(reject, Object.assign(new ApiError('network', MESSAGES.network), { fetchFailed: true }));
        let p;
        try { p = Promise.resolve(fetchImpl(scriptUrl, init)); } catch (e) { p = Promise.reject(e); }
        p.then(res => {
          if (settled) return;
          const status = res && typeof res.status === 'number' ? res.status : res && res.ok ? 200 : 0;
          if (!res || status < 200 || status > 299) {
            finish(reject, new ApiError('server', MESSAGES.http(status)));
            return;
          }
          let text;
          try { text = Promise.resolve(res.text()); } catch (e) { lost(); return; }
          text.then(t2 => {
            const json = parseJson(t2);
            if (json === null) finish(reject, new ApiError('server', MESSAGES.unreadable));
            else finish(resolve, json);
          }, lost);
        }, refused);
      });
    }

    // A lost connection while the device says it's online, several times in a row, is more likely the script's
    // deployment than the Wi-Fi: say so. Any answer, a timeout, or the device going offline starts the count again.
    function noteLost(err) {
      if (!(err && err.fetchFailed) || !online()) { lostInARow = 0; return err; }
      lostInARow++;
      if (lostInARow < UNREACHABLE_AFTER) return err;
      return Object.assign(new ApiError('network', MESSAGES.unreachable), { unreachable: true });
    }

    async function send(action, fields, token) {
      const body = Object.assign({}, fields, { action: String(action) });
      if (token) body.session = token;
      else delete body.session;
      // The script's time now, on the same clock as a tap's `at`: the script works out how long the change waited.
      body.sentAt = new Date(serverNow()).toISOString();
      const startedAt = now();
      let answer;
      if (transport) {
        try { answer = await transport(body); } catch (err) {
          throw err instanceof ApiError ? err : new ApiError('network', MESSAGES.network);
        }
      } else if (scriptUrl && fetchImpl) {
        try { answer = await post(body); } catch (err) { throw noteLost(err); }
        lostInARow = 0;
      } else {
        throw new ApiError('server', MESSAGES.noScript);
      }
      if (!isObject(answer)) throw new ApiError('server', MESSAGES.unreadable);
      learnTime(answer.serverTime, startedAt, now());
      if (answer.ok !== true) throw new ApiError(typeof answer.code === 'string' && answer.code ? answer.code : 'server', answer.error);
      return answer;
    }

    const asApiError = e => (e instanceof ApiError ? e : new ApiError('server'));

    // ----- Flushing

    function clearTimer() {
      if (timer !== null) { clearT(timer); timer = null; }
    }
    function scheduleRetry() {
      clearTimer();
      const ms = delays[Math.min(attempt, delays.length - 1)];
      attempt++;
      timer = setT(() => { timer = null; flush(); }, ms);
    }

    // Sends the outbox's head until it's empty, the session ends, or the script can't be reached (then a retry is
    // scheduled). Never rejects. `running` is cleared in the same step that decides to stop, so a change queued at any
    // moment is either seen by this loop or starts a new one. The outbox is read from storage at every step, since
    // another tab may have sent or added changes. Another teacher's changes are skipped, and kept.
    async function loop() {
      try {
        for (;;) {
          const session = getSession();
          const list = mine();
          if (!list.length) { failure = null; attempt = 0; }
          if (!session || !list.length) { running = false; announce(); return; }
          const item = list[0];
          announce();
          let answer;
          try {
            answer = await send(item.action, item.fields, session.token);
          } catch (err) {
            const e = asApiError(err);
            if (e.code === 'auth') {
              // Wait for a new sign-in; the change stays first in line. If another tab has signed in meanwhile, its
              // session is tried at once.
              endSession(session.token, e);
              if (getSession()) continue;
              running = false;
              announce();
              return;
            }
            if (e.retryable) {
              failure = e;
              running = false;
              scheduleRetry();
              announce();
              return;
            }
            // The script refused it for good (a student already out, a class that's gone…): drop it, and tell the
            // page so it can catch up with the script.
            removeItem(item.id);
            failure = null;
            attempt = 0;
            emit('dropped', [item, e]);
            continue;
          }
          removeItem(item.id);
          failure = null;
          attempt = 0;
          emit('confirmed', [item, answer]);
        }
      } catch (e) {
        // Only a bug gets here. Keep the changes and try again later rather than stop for good.
        running = false;
        if (typeof console !== 'undefined' && console.error) console.error(e);
        scheduleRetry();
      }
    }

    // Runs fn while holding the outbox's lock, shared by every tab of the site, so only one tab sends at a time. A tab
    // that's waiting sends nothing twice: once it has the lock, it reads the outbox afresh. If the browser has no Web
    // Locks, or refuses the request, fn simply runs.
    function oneTabAtATime(fn) {
      if (!locks) return fn();
      let started = false;
      let p;
      try {
        p = locks.request(LOCK_NAME, () => { started = true; return fn(); });
      } catch (e) {
        return fn();
      }
      return Promise.resolve(p).then(() => undefined, () => (started ? undefined : fn()));
    }

    function flush() {
      if (running) return current;
      clearTimer();
      running = true;
      current = oneTabAtATime(loop);
      return current;
    }

    // ----- The client

    function queue(action, fields) {
      if (typeof action !== 'string' || !action) throw new TypeError('queue needs an action');
      const item = { id: newEventId(), action, fields: clone(isObject(fields) ? fields : {}), createdAt: now() };
      const owner = currentEmail();
      if (owner) item.owner = owner;   // sent only with this teacher's sign-in
      const list = load();
      list.push(item);
      save(list);
      announce();
      flush();
      return clone(item);
    }

    async function request(action, fields) {
      const session = getSession();
      if (!session) {
        authError = authError || new ApiError('auth');
        announce();
        throw new ApiError('auth');
      }
      let answer;
      try {
        answer = await send(action, isObject(fields) ? fields : {}, session.token);
      } catch (err) {
        const e = asApiError(err);
        if (e.code === 'auth') {
          endSession(session.token, e);
          announce();
        }
        throw e;
      }
      // Keep the stored user up to date (an admin added in the Admins tab, say).
      if (isObject(answer.user)) {
        const s = parseJson(store.get(KEY.session));
        if (isObject(s) && s.token === session.token) saveSession(s.token, s.expiresAt, answer.user);
      }
      // The script just answered, so changes waiting out a failure can go now.
      if (failure && !running && mine().length) flush();
      return answer;
    }

    async function signIn(idToken) {
      return started(await send('session', { idToken: String(idToken == null ? '' : idToken) }, null));
    }

    // An OnTime password from the private Passwords sheet, for a device not signed in to the school's Google account.
    // The password goes to the script once and is never stored. remember: keep the session 30 days, not 12 hours.
    async function signInWithPassword(email, password, remember) {
      const fields = {
        email: String(email == null ? '' : email).trim(),
        password: String(password == null ? '' : password),
        remember: remember === true,
      };
      return started(await send('passwordSession', fields, null));
    }

    // The script's answer to either sign-in: keep the session, and send any changes waiting for it.
    function started(answer) {
      const s = isObject(answer.session) ? answer.session : {};
      const expiresAt = Number(s.expiresAt);
      if (typeof s.token !== 'string' || !s.token || !Number.isFinite(expiresAt)) throw new ApiError('server', MESSAGES.unreadable);
      saveSession(s.token, expiresAt, answer.user);
      authError = null;
      attempt = 0;
      announce();
      flush();
      return answer;
    }

    // Clears every account's waiting changes too: the page asks the teacher first (OnTimeUI.signOut).
    function signOut() {
      store.remove(KEY.session);
      store.remove(KEY.outbox);
      store.remove(KEY.lastClass);
      clearTimer();
      failure = null;
      attempt = 0;
      authError = null;
      knownEmail = '';
      lostInARow = 0;
      announce();
    }

    function onSync(cb) {
      const off = on('sync', cb);
      // Tell a new listener where things stand, so a status line never starts blank.
      if (typeof cb === 'function') {
        try { cb(syncState()); } catch (e) { if (typeof console !== 'undefined' && console.error) console.error(e); }
      }
      return off;
    }

    if (win && typeof win.addEventListener === 'function') {
      // Back online, or back on screen: try now rather than wait out the backoff.
      win.addEventListener('online', () => { attempt = 0; flush(); });
      const doc = win.document && typeof win.document.addEventListener === 'function' ? win.document : win;
      doc.addEventListener('visibilitychange', () => {
        if (!win.document || win.document.visibilityState !== 'hidden') flush();
      });
    }

    lastKey = keyOf(syncState());
    // Changes left from before a reload go once the page has had a moment to add its listeners.
    if (mine().length) timer = setT(() => { timer = null; flush(); }, 0);

    return {
      getSession,
      signIn,
      signInWithPassword,
      signOut,
      request,
      queue,
      pending: mine,
      flush,
      onSync,
      onConfirmed: cb => on('confirmed', cb),
      onDropped: cb => on('dropped', cb),
      syncState,
      serverNow,
      getLastClass: () => store.get(KEY.lastClass),
      setLastClass(id) {
        if (id == null || id === '') store.remove(KEY.lastClass);
        else store.set(KEY.lastClass, String(id));
      },
    };
  }

  return { create, ApiError, newEventId, MESSAGES, RETRYABLE: RETRYABLE.slice() };
});
