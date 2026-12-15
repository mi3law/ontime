// The Everyone out page (admin.html): every student out of class right now, school-wide, longest out first, read-only.
// The list comes from the script's getOut (the admin sheet's Signed out now tab), refreshed every 30 seconds while the
// page is on screen; the times and colours move every second here. Teachers (anyone with a class) and the emails on the
// Admins tab get the list, but only admins get the admin sheet's link: the script decides, and anyone else sees a
// plain message.
(function () {
  'use strict';

  const UI = window.OnTimeUI;
  const Timing = window.OnTimeTiming;
  const Roster = window.OnTimeRoster;
  const $ = id => document.getElementById(id);
  const dom = {
    top: $('top'), status: $('status'), loadError: $('load-error'), loadErrorText: $('load-error-text'), loadRetry: $('load-retry'),
    notAllowed: $('not-allowed'), setupLink: $('setup-link'), adminOnly: $('admin-only'),
    view: $('admin-view'), counts: $('counts'), search: $('search'), searchHint: $('search-hint'), refreshError: $('refresh-error'),
    tableWrap: $('table-wrap'), rows: $('out-rows'), nobody: $('nobody'), updated: $('updated'), sheetSlot: $('sheet-slot'),
  };

  if (!UI || !Timing || !Roster) {
    dom.status.textContent = "OnTime didn't load completely. Check the connection, then reload the page.";
    return;
  }

  const el = UI.el;
  const REFRESH_MS = 30000;
  const COLUMNS = ['Student', 'Teacher', 'Class', 'Room', 'Out at', 'Time out', 'Status'];

  const state = {
    ctx: null, api: null, header: null,
    rows: [],                    // [{ eventId, classId, name, email, teacherName, className, room, outAt, haystack }]
    shown: [],                   // the rows on screen: [{ row, tr, timeCell, statusCell, status, text, word }]
    thresholds: Timing.DEFAULT_THRESHOLDS,
    sheetUrl: '',
    loaded: false, loading: false, stopped: false,
    countsText: '',
  };

  const str = v => (v == null ? '' : String(v));
  const tidy = v => str(v).replace(/\s+/g, ' ').trim();
  const setStatus = text => { dom.status.textContent = text || ''; dom.status.hidden = !text; };
  const timeOf = r => { const ms = Date.parse(r.outAt); return Number.isFinite(ms) ? ms : Infinity; };

  function normalize(r) {
    const row = {
      eventId: str(r.eventId), classId: str(r.classId),
      name: tidy(r.name) || str(r.email).split('@')[0], email: str(r.email).trim().toLowerCase(),
      teacherName: tidy(r.teacherName), className: tidy(r.className), room: tidy(r.room), outAt: str(r.outAt),
    };
    row.haystack = [row.name, row.teacherName, row.className, row.room, row.email].join(' ');
    return row;
  }

  // ---------------------------------------------------------------------------------------------
  // Drawing

  function cell(label, ...kids) {
    return el('td', { 'data-label': label }, ...kids);
  }

  function render() {
    const q = dom.search.value.trim();
    const list = q ? state.rows.filter(r => Roster.matches(r.haystack, q)) : state.rows;
    state.shown = list.map(r => {
      const timeCell = cell(COLUMNS[5]);
      const statusWord = el('span', { class: 'status-word' });
      const tr = el('tr', null,
        cell(COLUMNS[0], el('span', { class: 'who-wrap' }, el('span', { class: 'who' }, r.name), ' ', r.email ? el('span', { class: 'who-email' }, r.email) : null)),
        cell(COLUMNS[1], r.teacherName),
        cell(COLUMNS[2], r.className),
        cell(COLUMNS[3], r.room || '–'),
        cell(COLUMNS[4], Timing.formatClock(r.outAt)),
        timeCell,
        cell(COLUMNS[6], statusWord));
      return { row: r, tr, timeCell, statusWord, status: '', text: '', word: '' };
    });
    dom.rows.replaceChildren(...state.shown.map(s => s.tr));
    const none = state.rows.length === 0;
    dom.nobody.hidden = !none;
    dom.tableWrap.hidden = none || state.shown.length === 0;
    if (!q || none) dom.searchHint.textContent = '';
    else if (!state.shown.length) dom.searchHint.textContent = 'Nobody out matches "' + q + '".';
    else dom.searchHint.textContent = 'Showing ' + state.shown.length + ' of ' + state.rows.length + '.';
    tick();
  }

  function tick() {
    if (!state.loaded || document.hidden) return;
    const now = state.api.serverNow();
    let late = 0, veryLate = 0;
    for (const r of state.rows) {
      const s = Timing.statusFor(Timing.elapsedMs(r.outAt, now), state.thresholds);
      if (s === 'late') late++;
      else if (s === 'very-late') veryLate++;
    }
    const n = state.rows.length;
    const counts = n ? n + ' out of class · ' + late + ' late · ' + veryLate + ' very late' : 'Nobody is out of class right now.';
    if (counts !== state.countsText) { state.countsText = counts; dom.counts.textContent = counts; }
    for (const s of state.shown) {
      const ms = Timing.elapsedMs(s.row.outAt, now);
      const status = Timing.statusFor(ms, state.thresholds);
      if (s.status !== status) {
        s.status = status;
        s.tr.setAttribute('data-status', status);
        s.statusWord.textContent = Timing.statusLabel(status);
      }
      const text = Timing.formatMinutes(ms);
      if (s.text !== text) { s.text = text; s.timeCell.textContent = text; }
    }
  }

  // Admins only: the script sends the admin sheet's address to no one else.
  function showSheetLink() {
    if (!state.sheetUrl || dom.sheetSlot.childNodes.length) return;
    const link = UI.sheetLink(state.ctx, state.sheetUrl, 'Open the admin sheet', 'button');
    if (!link) return;
    dom.sheetSlot.replaceChildren(link);
    dom.adminOnly.hidden = false;
  }

  // ---------------------------------------------------------------------------------------------
  // Loading

  function load() {
    if (state.loading || state.stopped) return;
    state.loading = true;
    Promise.resolve()
      .then(() => state.api.request('getOut'))
      .then(a => {
        const answer = a || {};
        state.rows = (Array.isArray(answer.rows) ? answer.rows : []).filter(r => r && r.eventId).map(normalize)
          .sort((x, y) => timeOf(x) - timeOf(y) || x.name.localeCompare(y.name));
        if (answer.thresholds && answer.thresholds.lateMinutes > 0 && answer.thresholds.veryLateMinutes > 0) state.thresholds = answer.thresholds;
        if (answer.adminSheetUrl) state.sheetUrl = str(answer.adminSheetUrl);
        if (!state.loaded) {
          state.loaded = true;
          dom.view.hidden = false;
          dom.loadError.hidden = true;
        }
        setStatus('');
        dom.refreshError.hidden = true;
        dom.updated.textContent = 'Updated ' + Timing.formatClock(new Date().toISOString()) + '. Refreshes every 30 seconds.';
        showSheetLink();
        render();
      }, onError)
      .catch(err => console.error(err))
      .then(() => { state.loading = false; });
  }

  function onError(err) {
    const code = err && err.code;
    if (code === 'forbidden') {
      state.stopped = true;
      setStatus('');
      dom.view.hidden = true;
      dom.loadError.hidden = true;
      dom.notAllowed.hidden = false;
      return;
    }
    if (code === 'auth') {
      state.stopped = true;
      location.replace(UI.pageUrl(state.ctx, 'index.html', { next: UI.safeNext('admin.html' + location.search) }));
      return;
    }
    if (state.loaded) {
      dom.refreshError.textContent = "Couldn't refresh: " + UI.messageOf(err) + ' Showing what was last loaded.';
      dom.refreshError.hidden = false;
      return;
    }
    setStatus('');
    dom.loadErrorText.textContent = UI.messageOf(err);
    dom.loadError.hidden = false;
  }

  async function main() {
    let ctx;
    try {
      ctx = await UI.start({ page: 'admin' });
    } catch (err) {
      setStatus('');
      dom.loadErrorText.textContent = UI.messageOf(err);
      dom.loadRetry.hidden = true;
      dom.loadError.hidden = false;
      return;
    }
    state.ctx = ctx;
    state.api = ctx.api;
    const session = UI.requireSession(ctx, { next: 'admin.html' + location.search });
    if (!session) return;
    dom.setupLink.href = UI.pageUrl(ctx, 'setup.html');

    state.header = UI.header(ctx, { title: 'Everyone out', isAdmin: !!(session.user && session.user.isAdmin) });
    dom.top.replaceWith(state.header.root);
    // A link to the admin's own classes, or to setting one up for an admin who has none yet (the pilot teacher, say).
    ctx.api.request('me').then(a => {
      const has = !!(a && Array.isArray(a.classes) && a.classes.length);
      state.header.update({
        links: [has ? { label: 'Your classes', href: UI.pageUrl(ctx, 'index.html'), tip: 'Go back to your classes' }
          : { label: 'Set up a class', href: UI.pageUrl(ctx, 'setup.html'), tip: 'Set up a class of your own: its sheet and its roster' }],
      });
    }, () => {});

    dom.search.addEventListener('input', render);
    dom.search.addEventListener('keydown', e => {
      if (e.key === 'Escape' && dom.search.value) { e.preventDefault(); dom.search.value = ''; render(); }
    });
    dom.loadRetry.addEventListener('click', () => {
      dom.loadError.hidden = true;
      setStatus('Loading…');
      load();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      tick();
      load();
    });

    load();
    setInterval(tick, 1000);
    setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  }

  main();
})();
