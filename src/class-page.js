// The class page (class.html, the teacher's home): Out now, search and the roster. A tap changes the screen at once
// and goes into the outbox (src/api.js), which sends it in the background and keeps it through a reload. What the
// page shows is always the script's last answer with the outbox's unsent taps on top (src/class-state.js), so a
// student just tapped never flickers back, and timers run here, on the script's clock.
//
// Keeping in step: getClass every 30 seconds while the page is on screen and whenever it comes back into view. Each
// confirmed tap is also applied to the page's copy of the script's answer at once, and replayed over a getClass
// answer that was already on its way, so a refresh can't bring back a trip that was just closed. Only one tab sends
// the outbox at a time, so a tap from this page may be sent, and answered, in another tab: when one leaves the outbox
// unheard here, the page catches up from the script.
(function () {
  'use strict';

  const UI = window.OnTimeUI;
  const Timing = window.OnTimeTiming;
  const Roster = window.OnTimeRoster;
  const Api = window.OnTimeApi;
  const ClassState = window.OnTimeClassState;
  const Blocks = window.OnTimeBlocks;
  const $ = id => document.getElementById(id);
  const dom = {
    top: $('top'), status: $('status'),
    loadError: $('load-error'), loadErrorText: $('load-error-text'), loadRetry: $('load-retry'), loadHome: $('load-home'),
    signinAgain: $('signin-again'), signinAgainText: $('signin-again-text'), signinAgainBox: $('signin-again-box'),
    view: $('class-view'), outHeading: $('out-heading'), outCount: $('out-count'), outList: $('out-list'), outEmpty: $('out-empty'),
    otherOut: $('other-out'), search: $('search'), searchHint: $('search-hint'), roster: $('roster'), rosterEmpty: $('roster-empty'),
    rules: $('rules'),
    panel: $('late-panel'), lateTitle: $('late-title'), lateExcusedRow: $('late-excused-row'), lateExcused: $('late-excused'),
    lateComment: $('late-comment'), lateUndo: $('late-undo'), lateDone: $('late-done'),
  };

  if (!UI || !Timing || !Roster || !Api || !ClassState || !Blocks) {
    dom.status.textContent = "OnTime didn't load completely. Check the connection, then reload the page.";
    return;
  }

  const el = UI.el;
  const REFRESH_MS = 30000;
  const TAP_GUARD_MS = 2000;       // a second tap on the same student this soon is a double tap: ignored
  // A tap this soon at the same spot as the last one is the second half of a double tap, even on someone else: the
  // first tap moved the cards (or the roster), so whoever is under the pointer now is a different student.
  const SPOT_GUARD_MS = 700;
  const SPOT_SLOP_PX = 24;
  const COMMENT_SAVE_MS = 1500;    // a comment is saved once typing pauses this long
  const UNDONE_TOAST_MS = 4000;
  const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

  const state = {
    ctx: null, api: null, header: null, headerKey: '',
    classId: '',
    user: null, isAdmin: false,
    classes: null,               // from me: [ClassInfo], for the class switcher
    info: null,                  // this class's ClassInfo, from getClass
    roster: [], rosterByEmail: new Map(), rosterKey: '',
    thresholds: Timing.DEFAULT_THRESHOLDS,
    server: { open: [], other: [] },   // the script's open trips: this class, the teacher's other classes
    patches: [],                 // confirmed taps since the getClass in flight was sent
    loaded: false, loading: false,
    recentClosed: new Map(),     // eventId → trip, for every sign-in made on this page (so Undo can reopen it)
    lastTap: new Map(),          // email → ms of the last tap on that student
    lastSpot: null,              // { x, y, at } of the last tap by pointer, for the double-tap guard
    unheard: new Set(),          // ids of outbox changes queued here, until this page hears the script's answer
    here: [], others: [], hereByEmail: new Map(),
    cards: new Map(),            // eventId → Out now card
    buttons: new Map(),          // email → roster button
    otherKey: '', otherRows: [],
    late: null,                  // the late panel's trip, while it's open
    signedOut: false, lastSync: '',
  };

  const str = v => (v == null ? '' : String(v));
  const lower = v => str(v).trim().toLowerCase();
  const tidy = v => str(v).replace(/\s+/g, ' ').trim();
  const emailName = email => lower(email).split('@')[0];
  const nowIso = () => new Date(state.api.serverNow()).toISOString();
  const pendingCount = ev => {
    const p = ev && ev.pending;
    return Array.isArray(p) ? p.length : Number(p) || 0;
  };

  function setStatus(text) {
    dom.status.textContent = text || '';
    dom.status.hidden = !text;
  }

  // ---------------------------------------------------------------------------------------------
  // The page's copy of the script's answer

  function toTrip(t, classId) {
    return {
      eventId: str(t.eventId),
      classId: str(t.classId || classId),
      className: str(t.className),
      name: tidy(t.name) || emailName(t.email),
      email: lower(t.email),
      outAt: str(t.outAt),
    };
  }

  const hasTrip = (list, id) => list.some(t => t.eventId === id);

  function addTrip(server, t) {
    if (!t || !t.eventId || hasTrip(server.open, t.eventId) || hasTrip(server.other, t.eventId)) return;
    (t.classId === state.classId ? server.open : server.other).push(t);
  }

  function removeTrip(server, id) {
    server.open = server.open.filter(t => t.eventId !== id);
    server.other = server.other.filter(t => t.eventId !== id);
  }

  // What a confirmed outbox item did to the script's open trips, as a function over { open, other }.
  function patchFor(item, answer) {
    const id = str(item.fields && item.fields.eventId);
    if (!id) return null;
    if (item.action === 'tripOut') {
      const t = answer && answer.trip && answer.trip.eventId ? toTrip(answer.trip) : null;
      return t ? server => addTrip(server, t) : null;
    }
    if (item.action === 'tripIn') return server => removeTrip(server, id);
    if (item.action === 'tripUndo') {
      const how = answer && answer.undone;
      if (how === 'out') return server => removeTrip(server, id);
      const t = state.recentClosed.get(id);
      if (how === 'in' && t) return server => addTrip(server, t);
    }
    return null;
  }

  function onConfirmed(item, answer) {
    if (!item) return;
    state.unheard.delete(item.id);
    const patch = patchFor(item, answer);
    if (patch) {
      patch(state.server);
      state.patches.push(patch);
    }
    const l = state.late;
    if (l && item.action === 'tripIn' && item.fields && item.fields.eventId === l.eventId && answer && answer.trip) {
      matchServerResult(answer.trip);
    }
    render();
  }

  function onDropped(item, err) {
    if (item) state.unheard.delete(item.id);
    UI.toast("Couldn't save that: " + UI.messageOf(err));
    const l = state.late;
    if (l && item && item.action === 'tripIn' && item.fields && item.fields.eventId === l.eventId) closePanel({ discard: true });
    render();
    refresh();
  }

  function onSync(ev) {
    const s = str(ev && ev.state);
    const elsewhere = sentElsewhere();
    const back = s === 'saved' && (state.lastSync === 'offline' || state.lastSync === 'unreachable');   // catch up at once
    if (s === 'signed-out') showSignInAgain(pendingCount(ev));
    else if (back || elsewhere) refresh();
    state.lastSync = s;
  }

  // A change queued here that left the outbox with no answer heard here: another tab sent it, and only that tab
  // heard the answer. The script has it, so fetch the class again.
  function sentElsewhere() {
    if (!state.unheard.size) return false;
    const left = new Set(state.api.pending().map(i => i.id));
    let gone = false;
    for (const id of state.unheard) {
      if (!left.has(id)) { state.unheard.delete(id); gone = true; }
    }
    return gone;
  }

  // Every tap's change goes through here.
  function send(action, fields) {
    const item = state.api.queue(action, fields);
    state.unheard.add(item.id);
    return item;
  }

  // ---------------------------------------------------------------------------------------------
  // Loading and refreshing

  function setRoster(list) {
    const seen = new Set();
    const roster = [];
    for (const s of list) {
      const email = lower(s && s.email);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      roster.push({ name: tidy(s.name) || emailName(email), email });
    }
    roster.sort((a, b) => Roster.compareNames(a.name, b.name));
    const key = roster.map(s => s.email + '\u0001' + s.name).join('\u0002');
    if (key === state.rosterKey) return;
    state.rosterKey = key;
    state.roster = roster;
    state.rosterByEmail = new Map(roster.map(s => [s.email, s]));
    buildRoster();
  }

  function applyClass(answer) {
    const a = answer || {};
    if (a.class) state.info = a.class;
    if (a.thresholds && a.thresholds.lateMinutes > 0 && a.thresholds.veryLateMinutes > 0) state.thresholds = a.thresholds;
    setRoster(Array.isArray(a.roster) ? a.roster : []);
    const server = { open: [], other: [] };
    for (const t of Array.isArray(a.open) ? a.open : []) if (t && t.eventId) addTrip(server, toTrip(t, state.classId));
    for (const t of Array.isArray(a.otherOpen) ? a.otherOpen : []) if (t && t.eventId) addTrip(server, toTrip(t));
    for (const patch of state.patches) patch(server);   // taps confirmed while this answer was on its way
    state.patches = [];
    state.server = server;
    if (!state.loaded) firstShow();
    setStatus('');
    renderRules();
    updateHeader();
    render();
  }

  function firstShow() {
    state.loaded = true;
    dom.loadError.hidden = true;
    dom.view.hidden = false;
    state.api.setLastClass(state.classId);
    if (UI.prefersKeyboard()) dom.search.focus();
  }

  function refresh() {
    if (!state.classId || state.signedOut || state.loading) return;
    state.loading = true;
    state.patches = [];
    Promise.resolve()
      .then(() => state.api.request('getClass', { classId: state.classId }))
      .then(applyClass, onLoadError)
      .catch(err => console.error(err))   // a drawing bug mustn't stop the refreshes
      .then(() => { state.loading = false; });
  }

  function showLoadError(err, kind) {
    dom.loadErrorText.textContent = UI.messageOf(err);
    dom.loadRetry.hidden = kind !== 'retry';
    dom.loadHome.hidden = kind !== 'home';
    dom.loadError.hidden = false;
  }

  function onLoadError(err) {
    const code = err && err.code;
    if (code === 'auth') {
      if (!state.loaded) setStatus('');
      showSignInAgain(state.api.pending().length);
      return;
    }
    if (state.loaded) {
      setStatus("Couldn't refresh: " + UI.messageOf(err) + ' Showing what was last loaded.');
      return;
    }
    setStatus('');
    showLoadError(err, code === 'forbidden' || code === 'not-found' ? 'home' : 'retry');
  }

  function retryLoad() {
    dom.loadError.hidden = true;
    setStatus('Loading your class…');
    if (state.classId) refresh();
    else loadMe();
  }

  // No class in the address: open the one whose block is on now or next today (src/blocks.js), else the last one used
  // here, else the first. None at all: setting one up, admins too (the setup page's header has Everyone out for them).
  function pickClass() {
    const classes = state.classes || [];
    const last = state.api.getLastClass();
    const blocks = Blocks.blocksOf(state.ctx.config.blocks);
    const c = Blocks.classFor(classes, blocks, new Date(state.api.serverNow()), last)
      || classes.find(x => x.classId === last) || classes[0];
    if (c) location.replace(UI.pageUrl(state.ctx, 'class.html', { c: c.classId }));
    else location.replace(UI.pageUrl(state.ctx, 'setup.html'));
  }

  function loadMe() {
    state.api.request('me').then(a => {
      state.user = (a && a.user) || state.user;
      state.isAdmin = !!(state.user && state.user.isAdmin);
      state.classes = Array.isArray(a && a.classes) ? a.classes : [];
      if (!state.classId) { pickClass(); return; }
      updateHeader();
      render();
    }, err => {
      if (state.classId) return;   // the class still loads; the switcher just waits for the next visit
      if (err && err.code === 'auth') { setStatus(''); showSignInAgain(state.api.pending().length); return; }
      setStatus('');
      showLoadError(err, 'retry');
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Signed out with taps still waiting: sign in again right here, and the outbox carries on.

  function showSignInAgain(n) {
    state.signedOut = true;
    dom.signinAgainText.textContent = n
      ? 'Your sign-in has run out. Sign in again to send ' + UI.plural(n, 'waiting change', 'waiting changes') + '. Nothing is lost.'
      : 'Your sign-in has run out. Sign in again to keep going.';
    if (!dom.signinAgain.hidden) return;
    dom.signinAgain.hidden = false;
    UI.renderSignIn(dom.signinAgainBox, { ctx: state.ctx, onSignedIn: signedInAgain });
  }

  function signedInAgain(answer) {
    const a = answer || {};
    const was = state.user && state.user.email;
    if (was && a.user && a.user.email && lower(a.user.email) !== lower(was)) {
      // Someone else signed in on this device: start from their own classes.
      location.replace(UI.pageUrl(state.ctx, 'index.html'));
      return;
    }
    state.signedOut = false;
    dom.signinAgain.hidden = true;
    dom.signinAgainBox.replaceChildren();
    state.user = a.user || state.user;
    state.isAdmin = !!(state.user && state.user.isAdmin);
    if (Array.isArray(a.classes)) state.classes = a.classes;
    if (!state.classId) { pickClass(); return; }
    if (!state.loaded) setStatus('Loading your class…');
    updateHeader();
    refresh();
  }

  // ---------------------------------------------------------------------------------------------
  // Header and the thresholds line

  function updateHeader() {
    const info = state.info;
    const classes = state.classes || (info ? [info] : null);
    const opts = {
      title: info ? str(info.name) : '',
      classes: classes ? classes.map(c => ({ classId: c.classId, name: c.name, room: c.room, block: Blocks.codeOf(c.block) })) : null,
      currentClassId: state.classId,
      isAdmin: state.isAdmin,
      isTeacher: !!(classes && classes.length),
      sheetUrl: info ? str(info.sheetUrl) : '',
      sync: true,
    };
    const key = JSON.stringify(opts) + (state.api.getSession() ? '+' : '-');
    if (key === state.headerKey) return;   // rebuilding would drop the keyboard focus for nothing
    state.headerKey = key;
    state.header.update(opts);
  }

  function renderRules() {
    const t = state.thresholds;
    dom.rules.textContent = 'Late from ' + t.lateMinutes + ' min, very late from ' + t.veryLateMinutes + ' min.';
  }

  // ---------------------------------------------------------------------------------------------
  // Drawing. render() works out who is out and rebuilds what changed; tick() moves the timers every second.

  function classNames() {
    const m = new Map();
    for (const c of state.classes || []) m.set(c.classId, str(c.name));
    if (state.info) m.set(state.classId, str(state.info.name));
    return m;
  }

  function render() {
    if (!state.loaded) return;
    const trips = ClassState.apply({
      open: state.server.open.concat(state.server.other),
      pending: state.api.pending(),
      roster: state.roster,
      recentClosed: state.recentClosed,
      classNames: classNames(),
    });
    state.here = trips.filter(t => t.classId === state.classId);
    state.others = trips.filter(t => t.classId !== state.classId);
    state.hereByEmail = new Map(state.here.map(t => [t.email, t]));
    renderOutNow();
    renderOthers();
    renderRosterState();
    updateSearch();
    tick();
    const n = state.here.length;
    document.title = (n ? '(' + n + ') ' : '') + str(state.ctx.config.appName || 'OnTime');
  }

  function makeCard(t) {
    const c = {
      nameEl: el('span', { class: 'trip-name' }, t.name),
      wordEl: el('span', { class: 'trip-status' }),
      timerEl: el('span', { class: 'trip-timer' }),
      status: '', word: '', time: '',
    };
    c.root = el('button', { type: 'button', class: 'trip-card', 'aria-describedby': 'card-hint', onclick: e => tapTrip(t.eventId, e) },
      c.nameEl, ' ', el('span', { class: 'trip-meta' }, c.wordEl, ' ', c.timerEl));   // the spaces keep words apart for screen readers
    return c;
  }

  function renderOutNow() {
    const focused = document.activeElement;
    const hadFocus = dom.outList.contains(focused);
    const keep = new Set();
    state.here.forEach((t, i) => {
      let c = state.cards.get(t.eventId);
      if (!c) { c = makeCard(t); state.cards.set(t.eventId, c); }
      if (c.nameEl.textContent !== t.name) c.nameEl.textContent = t.name;
      keep.add(t.eventId);
      // Move only what's out of place, so a focused card keeps its focus.
      if (dom.outList.children[i] !== c.root) dom.outList.insertBefore(c.root, dom.outList.children[i] || null);
    });
    for (const [id, c] of state.cards) {
      if (!keep.has(id)) { c.root.remove(); state.cards.delete(id); }
    }
    if (hadFocus && !focused.isConnected) focusFallback();
    const n = state.here.length;
    dom.outEmpty.hidden = n > 0;
    dom.outCount.textContent = n ? String(n) : '';
    dom.outCount.hidden = !n;
  }

  function renderOthers() {
    const key = state.others.map(t => t.eventId + ':' + t.name + ':' + t.className).join(',');
    if (key !== state.otherKey) {
      state.otherKey = key;
      state.otherRows = state.others.map(t => {
        const row = { eventId: t.eventId, timeEl: el('span', { class: 'other-time' }), status: '', text: '' };
        row.root = el('button', { type: 'button', class: 'other-trip', 'aria-describedby': 'card-hint', onclick: e => tapTrip(t.eventId, e) },
          'Still out from ' + (t.className || 'another class') + ': ', el('strong', null, t.name), ', ', row.timeEl);
        return row;
      });
      dom.otherOut.replaceChildren(...state.otherRows.map(r => r.root));
    }
    dom.otherOut.hidden = state.others.length === 0;
  }

  function makeStudentButton(s) {
    const b = { email: s.email, name: s.name, stateEl: el('span', { class: 'student-state' }), out: false, status: '', text: '' };
    b.root = el('button', { type: 'button', class: 'student', 'aria-describedby': 'roster-hint', onclick: e => tapStudent(s.email, e) },
      el('span', { class: 'student-name' }, s.name), ' ', b.stateEl);
    return b;
  }

  function buildRoster() {
    let focusedEmail = '';
    for (const b of state.buttons.values()) if (b.root === document.activeElement) focusedEmail = b.email;
    const old = state.buttons;
    state.buttons = new Map();
    const nodes = state.roster.map(s => {
      let b = old.get(s.email);
      if (!b || b.name !== s.name) b = makeStudentButton(s);
      state.buttons.set(s.email, b);
      return b.root;
    });
    dom.roster.replaceChildren(...nodes);
    dom.rosterEmpty.hidden = state.roster.length > 0;
    const again = focusedEmail && state.buttons.get(focusedEmail);
    if (again) again.root.focus();
  }

  function renderRosterState() {
    for (const b of state.buttons.values()) {
      const out = state.hereByEmail.has(b.email);
      if (out === b.out) continue;
      b.out = out;
      b.root.setAttribute('aria-describedby', out ? 'card-hint' : 'roster-hint');
      b.root.classList.toggle('is-out', out);
      if (!out) {
        b.root.removeAttribute('data-status');
        b.stateEl.textContent = '';
        b.status = '';
        b.text = '';
      }
    }
  }

  function paint(node, holder, status, textEl, text) {
    if (holder.status !== status) { holder.status = status; node.setAttribute('data-status', status); }
    if (holder.text !== text) { holder.text = text; textEl.textContent = text; }
  }

  function tick() {
    if (!state.loaded || document.hidden) return;
    const now = state.api.serverNow();
    for (const t of state.here) {
      const ms = Timing.elapsedMs(t.outAt, now);
      const status = Timing.statusFor(ms, state.thresholds);
      const word = Timing.statusLabel(status);
      const time = Timing.formatTimer(ms);
      const c = state.cards.get(t.eventId);
      if (c) {
        if (c.word !== word) { c.word = word; c.wordEl.textContent = word; }
        paint(c.root, c, status, c.timerEl, time);
      }
      const b = state.buttons.get(t.email);
      if (b) paint(b.root, b, status, b.stateEl, word + ' · ' + time);
    }
    for (const r of state.otherRows) {
      const t = state.others.find(x => x.eventId === r.eventId);
      if (!t) continue;
      const ms = Timing.elapsedMs(t.outAt, now);
      paint(r.root, r, Timing.statusFor(ms, state.thresholds), r.timeEl, Timing.formatMinutes(ms));
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Search

  function matches() {
    const q = dom.search.value;
    return state.roster.filter(s => Roster.matches(s.name, q));
  }

  function updateSearch() {
    const q = dom.search.value.trim();
    if (!q) {
      for (const b of state.buttons.values()) b.root.hidden = false;
      dom.searchHint.textContent = '';
      return;
    }
    const found = matches();
    const keep = new Set(found.map(s => s.email));
    for (const b of state.buttons.values()) b.root.hidden = !keep.has(b.email);
    if (!found.length) dom.searchHint.textContent = 'No student matches "' + q + '".';
    else if (found.length === 1) {
      const s = found[0];
      dom.searchHint.textContent = 'Enter signs ' + s.name + (state.hereByEmail.has(s.email) ? ' back in.' : ' out.');
    } else dom.searchHint.textContent = found.length + ' students match. Keep typing, or tap one.';
  }

  function clearSearch() {
    if (!dom.search.value) return;
    dom.search.value = '';
    updateSearch();
  }

  function onSearchKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      const found = matches();
      if (dom.search.value.trim() && found.length === 1) tapStudent(found[0].email);
    } else if (e.key === 'Escape' && dom.search.value) {
      e.preventDefault();
      e.stopPropagation();   // Esc in a box with text clears it; a second Esc may close the late panel
      clearSearch();
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Taps

  // Where a click happened, if a pointer made it (a click from the keyboard has no spot).
  function spotOf(e) {
    if (!e || !e.detail || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return null;
    return { x: e.clientX, y: e.clientY };
  }

  // Every tap on a student goes through here: the double-tap guards, closing the late panel, clearing the search.
  // e: the click, when there is one.
  function act(email, fn, e) {
    const now = Date.now();
    if (now - (state.lastTap.get(email) || 0) < TAP_GUARD_MS) return;
    const spot = spotOf(e);
    const last = state.lastSpot;
    if (spot && last && now - last.at < SPOT_GUARD_MS &&
        Math.abs(spot.x - last.x) <= SPOT_SLOP_PX && Math.abs(spot.y - last.y) <= SPOT_SLOP_PX) return;
    state.lastTap.set(email, now);
    state.lastSpot = spot ? { x: spot.x, y: spot.y, at: now } : null;
    closePanel();
    fn();
    clearSearch();
  }

  function tapStudent(email, e) {
    act(email, () => {
      const t = state.hereByEmail.get(email);
      if (t) signInTrip(t);
      else signOutStudent(email);
    }, e);
  }

  function tapTrip(eventId, e) {
    const t = state.here.concat(state.others).find(x => x.eventId === eventId);
    if (t) act(t.email, () => signInTrip(t), e);
  }

  function signOutStudent(email) {
    const s = state.rosterByEmail.get(email);
    if (!s) return;
    const eventId = Api.newEventId();
    send('tripOut', { classId: state.classId, eventId, email, at: nowIso() });
    render();
    UI.toast(s.name + ' signed out', { actionLabel: 'Undo', onAction: () => undo(eventId) });
  }

  function signInTrip(trip) {
    const at = nowIso();
    const ms = Math.max(0, Date.parse(at) - Date.parse(trip.outAt)) || 0;
    const result = Timing.resultFor(ms, state.thresholds);
    state.recentClosed.set(trip.eventId, Object.assign({}, trip));
    send('tripIn', { classId: trip.classId, eventId: trip.eventId, at });
    render();
    if (result === 'On time') {
      UI.toast(trip.name + ' back · ' + Timing.formatMinutes(ms), { actionLabel: 'Undo', onAction: () => undo(trip.eventId) });
    } else {
      openPanel(trip, ms, result);
    }
  }

  // Deletes a sign-out, or reopens a sign-in (the timer still counting from the first time out). A reopen says so, so
  // a refresh that already shows the trip open again doesn't read the waiting undo as a delete (src/class-state.js).
  function undo(eventId) {
    const open = state.here.concat(state.others).find(t => t.eventId === eventId);
    const t = open || state.recentClosed.get(eventId);
    if (state.late && state.late.eventId === eventId) closePanel({ discard: true });
    const fields = { classId: (t && t.classId) || state.classId, eventId };
    if (!open) fields.reopen = true;
    send('tripUndo', fields);
    if (t) state.lastTap.delete(t.email);
    render();
    const name = t ? t.name : 'That student';
    UI.toast(open ? 'Undone: ' + name + " isn't signed out" : 'Undone: ' + name + ' is out again', { timeoutMs: UNDONE_TOAST_MS });
  }

  // ---------------------------------------------------------------------------------------------
  // The late panel: opens after a late return (the time back is already recorded). Excused and Comment are saved as
  // they change. Done, Esc, or tapping another student closes it, keeping what was entered. Its Undo (and Ctrl+Z
  // while it's open) undoes this sign-in, the most recent action, so the previous tap's toast goes when it opens. On a
  // laptop the comment box has the focus, so the teacher can just type; closing gives the search box back.

  function paintPanel() {
    const l = state.late;
    dom.lateTitle.textContent = l.name + ' back after ' + Timing.formatMinutes(l.ms) + ' · ' + l.result;
    dom.panel.setAttribute('data-status', Timing.resultStatus(l.result));
    dom.lateExcusedRow.hidden = !(l.result === 'Late' || l.result === 'Very late');
  }

  function openPanel(trip, ms, result) {
    closePanel();
    UI.closeToast();
    state.late = {
      eventId: trip.eventId, classId: trip.classId, name: trip.name, email: trip.email,
      ms, result, sentComment: '', timer: 0, returnFocus: document.activeElement,
    };
    dom.lateExcused.checked = false;
    dom.lateComment.value = '';
    paintPanel();
    dom.panel.hidden = false;
    document.body.classList.add('has-panel');
    // A phone or iPad keeps its on-screen keyboard down until the teacher taps the comment box.
    if (UI.prefersKeyboard()) dom.lateComment.focus();
    else dom.lateTitle.focus();
  }

  // The script's result can differ from the page's by a few seconds' rounding; the panel follows the script.
  function matchServerResult(t) {
    const l = state.late;
    if (!t.result || t.result === l.result) return;
    l.result = str(t.result);
    // The exact time out, from the script's own times: its Minutes are rounded to a tenth, so 13:57 would read
    // "14 min · Late" here, while the page counts whole minutes rounded down everywhere else.
    const ms = Date.parse(t.inAt) - Date.parse(t.outAt);
    if (Number.isFinite(ms) && ms >= 0) l.ms = ms;
    else if (Number.isFinite(Number(t.minutes)) && t.minutes !== null) l.ms = Number(t.minutes) * 60000;
    paintPanel();
  }

  function saveComment() {
    const l = state.late;
    if (!l) return;
    clearTimeout(l.timer);
    l.timer = 0;
    const comment = dom.lateComment.value.trim().slice(0, 500);
    if (comment === l.sentComment) return;
    l.sentComment = comment;
    send('tripUpdate', { classId: l.classId, eventId: l.eventId, comment });
  }

  // Where focus goes when what had it is gone: the search box on a laptop, else the Out now heading (focusing a text
  // box on a phone or iPad would pop up the keyboard).
  function focusFallback() {
    if (UI.prefersKeyboard()) dom.search.focus();
    else dom.outHeading.focus();
  }

  function restoreFocus(target) {
    if (target && target.isConnected && target !== document.body && !dom.panel.contains(target) && !target.closest('[hidden]')) {
      target.focus();
    } else {
      focusFallback();
    }
  }

  function closePanel(opts) {
    const l = state.late;
    if (!l) return;
    if (!(opts && opts.discard)) saveComment();
    clearTimeout(l.timer);
    const hadFocus = dom.panel.contains(document.activeElement);
    state.late = null;
    dom.panel.hidden = true;
    document.body.classList.remove('has-panel');
    if (!hadFocus) return;
    if (UI.prefersKeyboard()) dom.search.focus();   // ready for the next name
    else restoreFocus(l.returnFocus);
  }

  // ---------------------------------------------------------------------------------------------

  function onKey(e) {
    if (e.key === 'Escape') {
      if (state.late) { e.preventDefault(); closePanel(); }
      return;
    }
    if (UI.isUndoKey(e)) {
      // With the late panel open, the shortcut undoes that sign-in, as the panel's Undo does. A comment box with text
      // in it undoes its own typing.
      if (state.late && !(UI.isEditable(e.target) && e.target.value)) { e.preventDefault(); undo(state.late.eventId); }
      return;
    }
    // On a laptop, typing anywhere on the page goes into the search box, or, in the late panel, its comment box.
    if (!state.loaded || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (str(e.key).length !== 1 || e.key === ' ' || UI.isEditable(e.target)) return;
    if (e.target && e.target.closest && e.target.closest('.class-menu')) return;
    if (state.late && dom.panel.contains(e.target)) dom.lateComment.focus();
    else dom.search.focus();
  }

  function wire() {
    dom.search.addEventListener('input', updateSearch);
    dom.search.addEventListener('keydown', onSearchKey);
    dom.lateDone.addEventListener('click', () => closePanel());
    dom.lateUndo.addEventListener('click', () => { if (state.late) undo(state.late.eventId); });
    dom.lateExcused.addEventListener('change', () => {
      const l = state.late;
      if (!l) return;
      send('tripUpdate', { classId: l.classId, eventId: l.eventId, excused: dom.lateExcused.checked });
    });
    dom.lateComment.addEventListener('input', () => {
      const l = state.late;
      if (!l) return;
      clearTimeout(l.timer);
      l.timer = setTimeout(saveComment, COMMENT_SAVE_MS);
    });
    dom.lateComment.addEventListener('change', saveComment);
    dom.lateComment.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); closePanel(); }
    });
    dom.panel.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); }
    });
    dom.loadRetry.addEventListener('click', retryLoad);
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      tick();
      refresh();
    });
  }

  async function main() {
    let ctx;
    try {
      ctx = await UI.start({ page: 'class' });
    } catch (err) {
      setStatus('');
      showLoadError(err, 'none');
      return;
    }
    state.ctx = ctx;
    state.api = ctx.api;
    dom.loadHome.href = UI.pageUrl(ctx, 'index.html');
    const session = UI.requireSession(ctx, { next: 'class.html' + location.search });
    if (!session) return;
    state.user = session.user || null;
    state.isAdmin = !!(state.user && state.user.isAdmin);
    const c = str(new URLSearchParams(location.search).get('c')).trim();
    state.classId = ID_RE.test(c) ? c : '';

    state.header = UI.header(ctx, { sync: true, isAdmin: state.isAdmin });
    dom.top.replaceWith(state.header.root);
    UI.syncStatus(ctx, state.header.sync);
    wire();
    state.api.onSync(onSync);
    state.api.onConfirmed(onConfirmed);
    state.api.onDropped(onDropped);

    loadMe();
    refresh();
    setInterval(tick, 1000);
    setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    if (state.api.pending().length) Promise.resolve().then(() => state.api.flush()).catch(() => {});
  }

  main();
})();
