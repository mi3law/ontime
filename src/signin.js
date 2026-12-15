// OnTimeSignIn: the "Sign in with Google" button (Google Identity Services), for the live pages; demo mode has its own
// buttons. Works in the browser (window.OnTimeSignIn) and Node.
//
// Google gives the page an ID token: proof of who the teacher is, with no access to their mail, Drive or anything
// else. The page hands it straight to OnTime's script (OnTimeApi.signIn), which checks it with Google and answers with
// a session of its own. The ID token itself is never stored, logged or shown.
//
// Google's script is loaded once per page, only when a button is wanted. Google takes one sign-in setup per page, so
// every button on a page shares it: a credential goes to the button the teacher used (the one holding the focus),
// or else to the most recently drawn one.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeSignIn = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GIS_URL = 'https://accounts.google.com/gsi/client';
  const CLIENT_ID_RE = /^\d{6,30}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$/;
  const LOAD_TIMEOUT = 20000;
  const BUTTON_TEXTS = ['signin_with', 'signup_with', 'continue_with', 'signin'];

  // Adapted from CensorSearch's sign-in messages.
  const MESSAGES = {
    load: "Google sign-in didn't load: a network filter or browser extension may block accounts.google.com.",
    popupBlocked: "The browser blocked Google's sign-in window. Allow pop-ups for this page, then try again.",
    popupClosed: 'The sign-in window closed before signing in finished.',
    denied: "Google sign-in was cancelled, or the school's Google settings don't allow OnTime.",
    admin: "The school's Google settings don't allow OnTime. Ask the school's IT to allow it.",
    internal: "Only the school's Google accounts can sign in here. Sign in with your school account.",
    unreachable: "OnTime can't be reached. Check the connection, then try again.",
    config: "OnTime's Google sign-in isn't set up: config.js needs the school's Google client ID.",
    failed: "Google sign-in didn't work. Try again.",
  };

  // Google's error codes, and our own, -> a plain sentence.
  function messageFor(code) {
    switch (String(code || '')) {
      case 'load': return MESSAGES.load;
      case 'popup_failed_to_open': return MESSAGES.popupBlocked;
      case 'popup_closed': return MESSAGES.popupClosed;
      case 'access_denied': return MESSAGES.denied;
      case 'admin_policy_enforced': return MESSAGES.admin;
      case 'org_internal': return MESSAGES.internal;
      case 'network': return MESSAGES.unreachable;
      case 'config': return MESSAGES.config;
      default: return MESSAGES.failed;
    }
  }

  class SignInError extends Error {
    constructor(code, message) {
      const c = String(code || 'failed');
      super(typeof message === 'string' && message ? message : messageFor(c));
      this.name = 'SignInError';
      this.code = c;
    }
  }

  const isClientId = s => CLIENT_ID_RE.test(String(s == null ? '' : s).trim());

  const idOf = win => {
    const g = win && win.google;
    const id = g && g.accounts && g.accounts.id;
    return id && typeof id.initialize === 'function' && typeof id.renderButton === 'function' ? id : null;
  };

  // Google's script, added once per window however many sign-in objects ask. A failed load is forgotten, so a later
  // try adds the script again.
  const loading = new WeakMap();
  function loadGis(win, doc, timeoutMs) {
    if (idOf(win)) return Promise.resolve();
    if (loading.has(win)) return loading.get(win);
    const p = new Promise((resolve, reject) => {
      let s = null;
      let timer = 0;
      let settled = false;
      const done = ok => {
        if (settled) return;
        settled = true;
        if (timer) win.clearTimeout(timer);
        if (ok && idOf(win)) { resolve(); return; }
        if (s && typeof s.remove === 'function') s.remove();
        loading.delete(win);
        reject(new SignInError('load'));
      };
      try {
        s = doc.createElement('script');
        s.addEventListener('load', () => done(true));
        s.addEventListener('error', () => done(false));
        s.async = true;
        s.defer = true;
        s.setAttribute('src', GIS_URL);
        timer = win.setTimeout(() => done(false), timeoutMs);
        (doc.head || doc.body).append(s);
      } catch (e) {
        done(false);
      }
    });
    loading.set(win, p);
    return p;
  }

  // Per window: the client Google was set up with, and the buttons drawn, newest last.
  const pages = new WeakMap();
  function pageOf(win, doc) {
    let p = pages.get(win);
    if (!p) { p = { clientId: null, doc, buttons: [] }; pages.set(win, p); }
    return p;
  }

  function report(button, err) {
    const onError = button.handlers.onError;
    if (typeof onError === 'function') {
      try { onError(err); } catch (e) { /* the page's own handler */ }
    }
  }

  // Google's callback -> the right button's onCredential.
  function deliver(page, response) {
    const live = page.buttons.filter(b => b.container.isConnected !== false);
    const buttons = live.length ? live : page.buttons;
    if (!buttons.length) return;
    const active = page.doc && page.doc.activeElement;
    let button = null;
    if (active) {
      for (const b of buttons) {
        if (b.container === active || (typeof b.container.contains === 'function' && b.container.contains(active))) button = b;
      }
    }
    button = button || buttons[buttons.length - 1];
    const credential = response && typeof response.credential === 'string' ? response.credential : '';
    if (!credential) { report(button, new SignInError('failed')); return; }
    const onCredential = button.handlers.onCredential;
    if (typeof onCredential !== 'function') return;
    let out;
    try { out = onCredential(credential); } catch (e) { report(button, e); return; }
    if (out && typeof out.then === 'function') out.then(null, e => report(button, e));
  }

  function create(opts) {
    const o = opts || {};
    const win = o.win || (typeof window !== 'undefined' ? window : null);
    const doc = o.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
    const clientId = String(o.clientId == null ? '' : o.clientId).trim();
    const loadTimeoutMs = Number(o.loadTimeoutMs) > 0 ? Number(o.loadTimeoutMs) : LOAD_TIMEOUT;

    const load = () => (win && doc ? loadGis(win, doc, loadTimeoutMs) : Promise.reject(new SignInError('load')));

    // Draws Google's button in container. Resolves once it's drawn. If it can't be (Google's script blocked, no client
    // ID), onError hears why and the promise still resolves; without onError, the promise rejects instead. Either way
    // each problem reaches the page once.
    async function renderButton(container, handlers) {
      const h = handlers || {};
      const fail = err => {
        if (typeof h.onError === 'function') { h.onError(err); return; }
        throw err;
      };
      if (!isClientId(clientId)) return fail(new SignInError('config'));
      if (!container) return fail(new SignInError('failed'));
      try {
        await load();
      } catch (e) {
        return fail(e instanceof SignInError ? e : new SignInError('load'));
      }
      const id = idOf(win);
      const page = pageOf(win, doc);
      try {
        if (page.clientId !== clientId) {
          id.initialize({
            client_id: clientId,
            callback: r => deliver(page, r),
            ux_mode: 'popup',
            auto_select: false,
            itp_support: true,
            use_fedcm_for_prompt: true,
          });
          page.clientId = clientId;
        }
        page.buttons = page.buttons.filter(b => b.container !== container);
        page.buttons.push({ container, handlers: h });
        id.renderButton(container, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: BUTTON_TEXTS.indexOf(h.text) >= 0 ? h.text : 'signin_with',
          logo_alignment: 'left',
        });
      } catch (e) {
        return fail(new SignInError('failed'));
      }
    }

    // After signing out, so Google doesn't sign the same account straight back in on a shared device.
    function disableAutoSelect() {
      const id = idOf(win);
      if (id && typeof id.disableAutoSelect === 'function') {
        try { id.disableAutoSelect(); } catch (e) { /* nothing to undo */ }
      }
    }

    return { load, renderButton, disableAutoSelect };
  }

  return { create, SignInError, MESSAGES, messageFor, isClientId, GIS_URL };
});
