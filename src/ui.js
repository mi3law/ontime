// OnTimeUI: what the four pages share. start() reads config.js, decides demo or live, loads the demo when needed and
// makes the api (src/api.js) and sign-in (src/signin.js) clients. The helpers build the header, the toasts, the
// sign-in buttons and the sync status line. Browser only (window.OnTimeUI); in Node it loads but has nothing to do.
//
// Names, class names and comments are typed by people, so every piece of the page is built with createElement and
// textContent, never innerHTML. No inline styles or scripts either: the pages' Content Security Policy forbids them.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeUI = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Loaded one after another in demo mode only: the Google stand-in, the real script, then the demo that runs it.
  const DEMO_SCRIPTS = ['dev/google-mock.js', 'apps-script/Code.js', 'dev/demo-backend.js'];
  // Where the landing page may send someone after sign-in (never another site).
  const NEXT_RE = /^(setup|class|admin)\.html(\?[A-Za-z0-9=&%._~-]*)?$/;
  const SHEET_RE = /^https:\/\/docs\.google\.com\/[^\s"'<>]*$/;
  const TOAST_MS = 8000;
  // Creating a class builds a tab per student, which can take Apps Script minutes for a big class. Wait out Apps
  // Script's own 6-minute limit, so the page hears how it ended.
  const SETUP_TIMEOUT_MS = 390000;

  const TEXT = {
    partMissing: "Part of OnTime didn't load. Check the connection, then reload the page.",
    demoLoad: "The demo didn't load. Reload the page to try again.",
    generic: 'Something went wrong. Try again.',
    demoBanner: 'Demo: made-up classes and students, kept only in this browser.',
    demoReset: 'Reset the demo? Every change you made is deleted and the sample classes come back.',
    demoSheet: 'The demo has no real Google Sheet to open. Once OnTime is set up, this opens the sheet.',
    signingIn: 'Signing in…',
    loadingGoogle: 'Loading Google sign-in…',
    noSignIn: "Google sign-in isn't available on this page. Reload to try again.",
    pickDemo: 'Sign in as one of the demo accounts:',
    passwordSummary: 'Sign in with an OnTime password',
    passwordNote: "For a phone or other device that isn't signed in to your school Google account. An OnTime admin gives you the password.",
    passwordDemo: pw => "In the demo, every account's password is " + pw + '.',
    passwordEmail: 'School email',
    passwordLabel: 'OnTime password',
    passwordRemember: 'Keep me signed in on this device for 30 days (only on your own device)',
    passwordSubmit: 'Sign in',
    needEmail: 'Type your school email.',
    needPassword: 'Type your OnTime password.',
  };

  const str = v => (v == null ? '' : String(v));
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

  // ---------------------------------------------------------------------------------------------
  // Building the page

  function addKids(parent, kids) {
    for (const k of kids) {
      if (k == null || k === false) continue;
      if (Array.isArray(k)) addKids(parent, k);
      else parent.append(k);   // strings become text nodes, so typed names stay text
    }
    return parent;
  }

  // el('button', { type: 'button', class: 'x', onclick: fn }, 'Text', child…). Attributes set with false or null are
  // left off; true sets an empty attribute (hidden, disabled). Handlers must be functions: no inline code.
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const k of Object.keys(attrs || {})) {
      const v = attrs[k];
      if (v == null || v === false || k === 'style') continue;
      if (k.slice(0, 2) === 'on') { if (typeof v === 'function') e.addEventListener(k.slice(2), v); continue; }
      if (k === 'class') e.className = str(v);
      else e.setAttribute(k, v === true ? '' : str(v));
    }
    return addKids(e, children);
  }

  // Replaces parent's contents with kids, skipping null and false (the DOM's own replaceChildren would print "null").
  function fill(parent, ...kids) {
    parent.replaceChildren();
    return addKids(parent, kids);
  }

  // An input, textarea or other box where the keyboard types text (not a checkbox or button).
  function isEditable(t) {
    if (!t || !t.tagName) return false;
    if (t.isContentEditable) return true;
    if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
    if (t.tagName !== 'INPUT') return false;
    return !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(t.type || 'text');
  }

  // A laptop or Chromebook (mouse or trackpad): there the search box may take focus without popping up a keyboard.
  function prefersKeyboard() {
    try { return !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches); } catch (e) { return false; }
  }

  function messageOf(err) {
    if (err && err.code && typeof err.message === 'string' && err.message) return err.message;
    if (err) console.error(err);
    return TEXT.generic;
  }

  function uiError(message) {
    const e = new Error(message);
    e.code = 'ui';
    return e;
  }

  // Shows err's plain message in container (or hides it when err is null).
  function showError(container, err) {
    if (!container) return;
    if (!err) { container.textContent = ''; container.hidden = true; return; }
    container.textContent = typeof err === 'string' ? err : messageOf(err);
    container.hidden = false;
  }

  // ---------------------------------------------------------------------------------------------
  // Addresses. A demo opened with ?demo=1 (while a script address is set) keeps ?demo=1 on every page it links to.

  function pageUrl(ctx, file, params) {
    const q = new URLSearchParams();
    for (const k of Object.keys(params || {})) {
      const v = params[k];
      if (v != null && v !== '') q.set(k, str(v));
    }
    if (ctx && ctx.demoParam) q.set('demo', '1');
    const s = q.toString();
    return file + (s ? '?' + s : '');
  }

  function safeNext(next) {
    const s = str(next).trim();
    return NEXT_RE.test(s) ? s : '';
  }

  // ---------------------------------------------------------------------------------------------
  // Start-up

  function safeStorage() {
    try {
      const s = window.localStorage;
      s.setItem('ontime.check', '1');
      s.removeItem('ontime.check');
      return s;
    } catch (e) {
      // Storage turned off (some private windows): keep things for this visit only.
      const m = new Map();
      return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, str(v)); },
        removeItem: k => { m.delete(k); },
        key: i => Array.from(m.keys())[i] || null,
        clear: () => m.clear(),
        get length() { return m.size; },
      };
    }
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.async = false;
      s.addEventListener('load', () => resolve());
      s.addEventListener('error', () => reject(uiError(TEXT.demoLoad)));
      s.src = src;
      document.head.append(s);
    });
  }

  // A demo opened with ?demo=1 on a live site also gets the way back: Leave the demo, to the live landing page.
  function demoBanner(ctx) {
    const reset = el('button', { type: 'button', class: 'link-button', onclick: () => resetDemo(ctx) }, 'Reset');
    const leave = ctx.demoParam ? [' ', el('a', { class: 'link-button', href: 'index.html' }, 'Leave the demo')] : null;
    document.body.prepend(el('div', { class: 'demo-banner', role: 'note' }, el('span', null, TEXT.demoBanner), ' ', reset, leave));
  }

  function resetDemo(ctx) {
    const demo = window.OnTimeDemo;
    if (!demo || !window.confirm(TEXT.demoReset)) return Promise.resolve(false);
    return Promise.resolve().then(() => demo.reset()).then(() => {
      location.replace(pageUrl(ctx, 'index.html'));
      return true;
    }, err => { toast(messageOf(err)); return false; });
  }

  // page: 'landing' | 'setup' | 'class' | 'admin'. Resolves { config, demo, api, signIn } (plus page and demoParam).
  async function start(opts) {
    const page = (opts && opts.page) || 'landing';
    toastRegion();   // in the page before the first toast, so screen readers announce that one too
    const config = Object.assign({ appName: 'OnTime', schoolName: '', googleClientId: '', scriptUrl: '', repoUrl: '' }, window.ONTIME_CONFIG || {});
    const scriptUrl = str(config.scriptUrl).trim();
    const demoParam = new URLSearchParams(location.search).get('demo') === '1';
    const demo = !scriptUrl || demoParam;
    const ctx = { config, demo, api: null, signIn: null, page, demoParam: demoParam && !!scriptUrl };

    const missing = ['OnTimeTiming', 'OnTimeRoster', 'OnTimeApi', 'OnTimeClassState'].concat(demo ? [] : ['OnTimeSignIn'])
      .filter(name => !window[name]);
    if (missing.length) throw uiError(TEXT.partMissing);

    if (demo) {
      document.documentElement.classList.add('is-demo');
      demoBanner(ctx);
      for (const src of DEMO_SCRIPTS) await loadScript(src);
      if (!window.OnTimeDemo) throw uiError(TEXT.demoLoad);
      await window.OnTimeDemo.ready;
    }

    const apiOpts = {
      scriptUrl: demo ? '' : scriptUrl,
      storage: safeStorage(),
      storagePrefix: demo ? 'ontime.demo.' : 'ontime.',
      win: window,
    };
    if (demo) apiOpts.transport = body => window.OnTimeDemo.handle(body);
    else if (typeof window.fetch === 'function') apiOpts.fetchImpl = window.fetch.bind(window);
    if (page === 'setup') apiOpts.timeoutMs = SETUP_TIMEOUT_MS;
    ctx.api = window.OnTimeApi.create(apiOpts);
    ctx.signIn = demo ? null : window.OnTimeSignIn.create({ clientId: str(config.googleClientId).trim() });
    return ctx;
  }

  // The session, or null after sending the visitor to the landing page to sign in (and come back to next).
  function requireSession(ctx, opts) {
    const s = ctx.api.getSession();
    if (s) return s;
    location.replace(pageUrl(ctx, 'index.html', { next: safeNext(opts && opts.next) }));
    return null;
  }

  // Signing out clears every change still waiting on this device, another account's too, so it asks first.
  function signOut(ctx) {
    const s = ctx.api.syncState();
    const others = s.others || 0;
    const n = (s.pending || 0) + others;
    if (n) {
      let what = n === 1 ? "1 change hasn't reached the class sheet yet. Signing out now loses it." :
        n + " changes haven't reached the class sheet yet. Signing out now loses them.";
      const whose = others === n ? (n === 1 ? 'It is' : 'They are') : others === 1 ? '1 of them is' : others + ' of them are';
      if (others) what += ' ' + whose + ' from another account, waiting for that teacher to sign in here.';
      if (!window.confirm(what + ' Sign out anyway?')) return false;
    }
    ctx.api.signOut();
    if (ctx.signIn && typeof ctx.signIn.disableAutoSelect === 'function') {
      try { ctx.signIn.disableAutoSelect(); } catch (e) { /* Google's script may not be loaded on this page */ }
    }
    location.replace(pageUrl(ctx, 'index.html'));
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Toasts: one at a time, bottom centre; a new one replaces the old. The timer waits while the pointer or the
  // keyboard is on the toast. Ctrl+Z (Cmd+Z) presses the toast's button (Undo) when no text box is being edited and
  // the page hasn't used the key itself (the class page's late panel has its own Undo).

  let region = null;
  let current = null;
  let undoKeyBound = false;

  const isUndoKey = e => (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && str(e.key).toLowerCase() === 'z';

  function bindUndoKey() {
    if (undoKeyBound) return;
    undoKeyBound = true;
    document.addEventListener('keydown', e => {
      if (!isUndoKey(e) || e.defaultPrevented) return;
      if (isEditable(e.target) && e.target.value) return;   // the box undoes its own typing
      if (current && current.action) { e.preventDefault(); current.action(); }
    });
  }

  // The live region the toasts go in. Screen readers announce changes to a region already in the page, not one
  // that arrives with its first message, so start() puts it in at once.
  function toastRegion() {
    if (!region || !region.isConnected) {
      region = el('div', { class: 'toast-region', role: 'status', 'aria-live': 'polite' });
      document.body.append(region);
    }
    return region;
  }

  function toast(message, opts) {
    const o = opts || {};
    toastRegion();
    if (current) current.close();

    const box = el('div', { class: 'toast' }, el('span', { class: 'toast-text' }, str(message)));
    let left = o.timeoutMs > 0 ? o.timeoutMs : TOAST_MS;
    let timer = 0, startedAt = 0, hover = false, focus = false, closed = false;
    const handle = {
      action: null,
      close() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        box.remove();
        if (current === handle) current = null;
      },
    };
    if (o.actionLabel && typeof o.onAction === 'function') {
      handle.action = () => { if (closed) return; handle.close(); o.onAction(); };
      box.append(' ', el('button', { type: 'button', class: 'toast-action', onclick: handle.action }, str(o.actionLabel)));
    }
    const hold = () => {
      if (closed) return;
      if ((hover || focus) && timer) {
        clearTimeout(timer);
        timer = 0;
        left = Math.max(1500, left - (Date.now() - startedAt));
      } else if (!hover && !focus && !timer) {
        startedAt = Date.now();
        timer = setTimeout(handle.close, left);
      }
    };
    box.addEventListener('pointerenter', () => { hover = true; hold(); });
    box.addEventListener('pointerleave', () => { hover = false; hold(); });
    box.addEventListener('focusin', () => { focus = true; hold(); });
    box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget)) { focus = false; hold(); } });

    region.append(box);
    current = handle;
    hold();
    bindUndoKey();
    return handle;
  }

  function closeToast() {
    if (current) current.close();
  }

  // ---------------------------------------------------------------------------------------------
  // Sign-in: Google's button (live), or one button per made-up account (demo), and below it, folded away, a form for
  // an OnTime password (for a phone or other device that isn't signed in to the school's Google account). onSignedIn
  // gets the script's session answer ({ session, user, classes, thresholds, adminSheetUrl? }).

  let formCount = 0;

  // The password form. attempt(run, lines) is renderSignIn's: it runs the sign-in and shows how it went in lines.
  function passwordForm(ctx, attempt) {
    const n = ++formCount;
    const emailId = 'signin-email-' + n;
    const passId = 'signin-password-' + n;
    const email = el('input', { type: 'email', id: emailId, name: 'email', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false', inputmode: 'email' });
    const password = el('input', { type: 'password', id: passId, name: 'password', autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false' });
    const remember = el('input', { type: 'checkbox', name: 'remember' });
    const submit = el('button', { type: 'submit', class: 'button primary' }, TEXT.passwordSubmit);
    const status = el('p', { class: 'signin-status', role: 'status', 'aria-live': 'polite' });
    const error = el('p', { class: 'error', role: 'alert', hidden: true });
    const demo = ctx.demo && window.OnTimeDemo && window.OnTimeDemo.password ? str(window.OnTimeDemo.password) : '';

    function send(e) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();   // the page never navigates (CSP: form-action 'none')
      const address = email.value.trim();
      if (!address) { showError(error, TEXT.needEmail); email.focus(); return; }
      if (!password.value.trim()) { showError(error, TEXT.needPassword); password.focus(); return; }
      attempt(() => ctx.api.signInWithPassword(address, password.value, remember.checked), {
        status,
        error,
        onFail(err) {
          if (err && err.code === 'auth') password.value = '';   // a wrong password: type it again
          password.focus();
        },
      });
    }

    const form = el('form', { class: 'password-form', novalidate: true, onsubmit: send },
      el('p', { class: 'password-note' }, demo ? TEXT.passwordDemo(demo) : TEXT.passwordNote),
      el('div', { class: 'field' }, el('label', { for: emailId }, TEXT.passwordEmail), email),
      el('div', { class: 'field' }, el('label', { for: passId }, TEXT.passwordLabel), password),
      el('label', { class: 'remember' }, remember, el('span', null, TEXT.passwordRemember)),
      el('p', { class: 'password-actions' }, submit),
      status, error);
    const root = el('details', { class: 'password-signin' }, el('summary', null, TEXT.passwordSummary), form);
    return { root, form, error, buttons: [submit], open() { root.open = true; } };
  }

  function renderSignIn(container, opts) {
    const o = opts || {};
    const ctx = o.ctx;
    const status = el('p', { class: 'signin-status', role: 'status', 'aria-live': 'polite' });
    const errorLine = el('p', { class: 'error', role: 'alert', hidden: true });
    let busy = false;
    let buttons = [];
    let pw = null;

    const setBusy = b => {
      busy = b;
      for (const x of buttons.concat(pw ? pw.buttons : [])) x.disabled = b;
    };
    // run: () => the script's session answer, called inside the promise so a throw shows as an error. lines: where
    // "Signing in…" and a failure show ({ status, error, onFail? }); by default, under Google's or the demo's buttons.
    function attempt(run, lines) {
      if (busy) return;
      const l = lines || { status, error: errorLine };
      setBusy(true);
      l.status.textContent = TEXT.signingIn;
      showError(errorLine, null);
      if (pw) showError(pw.error, null);
      Promise.resolve().then(run).then(answer => {
        setBusy(false);
        l.status.textContent = '';
        if (typeof o.onSignedIn === 'function') o.onSignedIn(answer);
      }, err => {
        setBusy(false);
        l.status.textContent = '';
        showError(l.error, err);
        if (typeof l.onFail === 'function') l.onFail(err);
      });
    }
    // getToken: () => the ID token (Google's, or a demo one).
    const useToken = getToken => attempt(() => ctx.api.signIn(getToken()));
    pw = passwordForm(ctx, attempt);

    if (ctx.demo) {
      const demo = window.OnTimeDemo;
      buttons = (demo && Array.isArray(demo.accounts) ? demo.accounts : []).map(a => el('button', {
        type: 'button',
        class: 'demo-account',
        onclick: () => useToken(() => demo.idTokenFor(a.email)),
      }, el('span', { class: 'demo-account-name' }, str(a.label || a.name || a.email)),
      a.description ? [' ', el('span', { class: 'demo-account-note' }, str(a.description))] : null));
      container.replaceChildren(el('p', { class: 'demo-accounts-intro' }, TEXT.pickDemo), el('div', { class: 'demo-accounts' }, buttons), status, errorLine, pw.root);
      return;
    }

    const slot = el('div', { class: 'google-button' });
    container.replaceChildren(slot, status, errorLine, pw.root);
    // Google's button can't be drawn (its script blocked, or no client ID): the password form is the way in.
    const googleFailed = err => {
      status.textContent = '';
      showError(errorLine, err);
      if (err && (err.code === 'load' || err.code === 'config')) pw.open();
    };
    if (!ctx.signIn) { showError(errorLine, TEXT.noSignIn); pw.open(); return; }
    status.textContent = TEXT.loadingGoogle;
    Promise.resolve().then(() => ctx.signIn.renderButton(slot, {
      text: o.text || 'signin_with',
      onCredential: idToken => useToken(() => idToken),
      onError: googleFailed,
    })).then(() => { if (status.textContent === TEXT.loadingGoogle) status.textContent = ''; }, googleFailed);
  }

  // ---------------------------------------------------------------------------------------------
  // Header: the app's mark, the page title (on the class page, a button that opens the class list), then the sync
  // status, and the buttons together: Open sheet, Everyone out (admins, and teachers: anyone with a class), the page's
  // links and Sign out. Each button has a tooltip. opts: { title, classes ([{ classId, name, room, block }]),
  // currentClassId, isAdmin, isTeacher, sheetUrl, sync (show the status line), links: [{ label, href, tip }] }. Returns
  // { root, sync, update(opts) }.

  const TIPS = {
    switchClass: 'Switch to another class, or set up a new one',
    openSheet: "Open this class's Google Sheet in a new tab: every trip, with each student's totals and late rates",
    everyoneOut: 'Every student out of class right now, across the school',
    signOut: 'Sign out of OnTime on this device',
  };

  function sortClasses(classes) {
    return classes.slice().sort((a, b) => str(a.name).localeCompare(str(b.name), undefined, { numeric: true, sensitivity: 'base' }));
  }

  // The class sheet (or admin sheet) link. In the demo there's no real sheet, so the button says so instead.
  function sheetLink(ctx, url, label, cls) {
    if (ctx.demo) return el('button', { type: 'button', class: cls, onclick: () => toast(TEXT.demoSheet) }, label);
    if (!SHEET_RE.test(str(url))) return null;
    return el('a', { class: cls, href: str(url), target: '_blank', rel: 'noopener noreferrer' }, label);
  }

  // A tooltip: a short note under a control, shown on hover (after a moment) or keyboard focus, never on a tap. The note
  // is an element the control points to (aria-describedby), so screen readers read it too. It sits centred under the
  // control, or lines up with its left or right edge when centred would run off the screen. Esc hides it.
  let tipCount = 0;
  function withTip(control, text) {
    if (!control || !text) return control;
    const id = 'tip-' + (++tipCount);
    control.setAttribute('aria-describedby', id);
    const tip = el('span', { class: 'tip', role: 'tooltip', id }, str(text));
    const wrap = el('span', { class: 'tip-wrap' }, control, tip);
    const place = () => {
      wrap.classList.remove('tip-off');
      if (typeof control.getBoundingClientRect !== 'function' || !document.documentElement) return;
      const r = control.getBoundingClientRect();
      const half = tip.getBoundingClientRect().width / 2;
      const mid = r.left + r.width / 2;
      wrap.classList.toggle('tip-start', mid - half < 8);
      wrap.classList.toggle('tip-end', mid - half >= 8 && mid + half > document.documentElement.clientWidth - 8);
    };
    wrap.addEventListener('mouseenter', place);
    wrap.addEventListener('focusin', place);
    return wrap;
  }

  function header(ctx, opts) {
    const root = el('header', { class: 'top' });
    const sync = el('span', { class: 'sync', role: 'status', 'aria-live': 'polite' });
    let o = Object.assign({}, opts);
    let menu = null, switchBtn = null;

    const closeMenu = focusBack => {
      if (!menu || menu.hidden) return;
      menu.hidden = true;
      switchBtn.setAttribute('aria-expanded', 'false');
      if (focusBack) switchBtn.focus();
    };

    document.addEventListener('click', e => {
      if (menu && !menu.hidden && !menu.contains(e.target) && !(switchBtn && switchBtn.contains(e.target))) closeMenu(false);
    });
    // Esc hides a tooltip that's showing, until the pointer or the focus moves to another button.
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') for (const w of root.querySelectorAll('.tip-wrap')) w.classList.add('tip-off');
    });

    function build() {
      const wasOpen = !!(menu && !menu.hidden);
      menu = null;
      switchBtn = null;
      const brand = el('a', { class: 'brand', href: pageUrl(ctx, 'index.html') },
        el('img', { src: 'assets/uas-globe-white.webp', alt: '', width: 36, height: 36 }),
        el('span', { class: 'brand-name' }, str(ctx.config.appName || 'OnTime')));

      let title;
      if (Array.isArray(o.classes)) {
        const currentClass = o.classes.find(c => c.classId === o.currentClassId);
        const label = o.title || (currentClass && currentClass.name) || 'Your classes';
        switchBtn = el('button', { type: 'button', class: 'class-switch', 'aria-expanded': 'false', 'aria-controls': 'class-menu' },
          el('span', { class: 'class-switch-name' }, str(label)),
          el('span', { class: 'visually-hidden' }, ' (switch class)'),
          el('span', { class: 'class-switch-caret', 'aria-hidden': 'true' }, '▾'));
        const list = el('ul', { class: 'class-menu-list' });
        for (const c of sortClasses(o.classes)) {
          const where = [c.room ? 'Room ' + str(c.room) : '', str(c.block)].filter(Boolean).join(' · ');
          const a = el('a', { href: pageUrl(ctx, 'class.html', { c: c.classId }) },
            el('span', { class: 'class-menu-name' }, str(c.name)),
            where ? [' ', el('span', { class: 'class-menu-room' }, where)] : null);
          if (c.classId === o.currentClassId) a.setAttribute('aria-current', 'page');
          list.append(el('li', null, a));
        }
        list.append(el('li', { class: 'class-menu-setup' }, el('a', { href: pageUrl(ctx, 'setup.html') }, 'Set up another class')));
        menu = el('div', { class: 'class-menu', id: 'class-menu', hidden: true }, list);
        switchBtn.addEventListener('click', () => {
          const open = menu.hidden;
          menu.hidden = !open;
          switchBtn.setAttribute('aria-expanded', String(open));
          if (open) {
            const first = menu.querySelector('a[aria-current]') || menu.querySelector('a');
            if (first) first.focus();
          }
        });
        const onEsc = e => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); closeMenu(true); } };
        switchBtn.addEventListener('keydown', onEsc);
        menu.addEventListener('keydown', onEsc);
        title = el('h1', { class: 'top-title' }, withTip(switchBtn, TIPS.switchClass));
      } else {
        title = el('h1', { class: 'top-title' }, str(o.title || ''));
      }

      const actions = el('nav', { class: 'top-actions', 'aria-label': 'Page' });
      addKids(actions, [
        o.sync ? sync : null,
        o.sheetUrl ? withTip(sheetLink(ctx, o.sheetUrl, 'Open sheet', 'top-link'), TIPS.openSheet) : null,
        (o.isAdmin || o.isTeacher) && ctx.page !== 'admin' ? withTip(el('a', { class: 'top-link', href: pageUrl(ctx, 'admin.html') }, 'Everyone out'), TIPS.everyoneOut) : null,
        (o.links || []).map(l => withTip(el('a', { class: 'top-link', href: l.href }, str(l.label)), l.tip)),
        ctx.api && ctx.api.getSession() ? withTip(el('button', { type: 'button', class: 'top-link', onclick: () => signOut(ctx) }, 'Sign out'), TIPS.signOut) : null,
      ]);
      root.replaceChildren(el('div', { class: 'top-main' }, brand, title), actions);
      if (menu) {
        root.append(menu);
        if (wasOpen) { menu.hidden = false; switchBtn.setAttribute('aria-expanded', 'true'); }
      }
    }

    build();
    return {
      root,
      sync,
      update(next) { o = Object.assign(o, next); build(); },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // The sync status line: what the outbox is doing, in a word or two.

  // others: changes made under another account on this device, waiting for that teacher to sign in here again.
  function syncText(state, n, others) {
    const waiting = what => (n ? what + ': ' + plural(n, 'change', 'changes') + ' waiting' : what);
    let text;
    if (state === 'saving') text = 'Saving…';
    else if (state === 'offline') text = waiting('Offline');
    else if (state === 'unreachable') text = waiting("Can't reach OnTime");
    else if (state === 'signed-out') text = waiting('Signed out');
    else text = n ? 'Saving…' : 'Saved';
    if (others) text += ' · ' + plural(others, 'change', 'changes') + ' from another account waiting';
    return text;
  }

  const OTHERS_NOTE = "Changes made while another teacher was signed in on this device. They're sent when that teacher signs in here again.";

  function syncStatus(ctx, element) {
    const show = ev => {
      const e = ev || {};
      const n = Array.isArray(e.pending) ? e.pending.length : Number(e.pending) || 0;
      const others = Number(e.others) || 0;
      const state = str(e.state) || 'saved';
      element.textContent = syncText(state, n, others);
      element.setAttribute('data-state', state === 'saved' && n ? 'saving' : state);
      if (e.error && e.error.message && state !== 'saved') element.title = str(e.error.message);
      else if (others) element.title = OTHERS_NOTE;
      else element.removeAttribute('title');
    };
    const n = ctx.api.pending().length;
    show({ state: n ? 'saving' : 'saved', pending: n });
    return ctx.api.onSync(show);
  }

  return {
    start, el, fill, toast, closeToast, renderSignIn, requireSession, header, syncStatus, syncText, showError, messageOf,
    pageUrl, safeNext, signOut, sheetLink, resetDemo, plural, prefersKeyboard, isEditable, isUndoKey, TEXT,
  };
});
