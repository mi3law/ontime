// The landing page (index.html). With a session in this browser it goes straight on: to the page that sent the
// teacher here (?next=), else to their class (the last one used on this device, else the first), else to setting one
// up. That includes an admin with no classes yet: the setup page's header has Everyone out, and the admin page has
// Set up a class. Without a session it shows what OnTime does and the sign-in: Google's button, or in the demo a
// button per made-up account. Right after signing in, a teacher with several classes picks one.
(function () {
  'use strict';

  const UI = window.OnTimeUI;
  const $ = id => document.getElementById(id);
  const dom = {
    status: $('status'), error: $('error'), retryRow: $('retry-row'), retry: $('retry'),
    picker: $('picker'), pickerTitle: $('picker-title'), pickerList: $('picker-list'), pickerMore: $('picker-more'),
    intro: $('intro'), signin: $('signin'), setupLink: $('setup-link'), demoReset: $('demo-reset'), sourceLink: $('source-link'),
  };

  if (!UI) {
    dom.status.textContent = "OnTime didn't load completely. Check the connection, then reload the page.";
    return;
  }

  const el = UI.el;
  const next = UI.safeNext(new URLSearchParams(location.search).get('next'));
  let ctx = null;

  function setStatus(text) {
    dom.status.textContent = text || '';
    dom.status.hidden = !text;
  }

  function go(url) {
    setStatus('Opening…');
    location.replace(url);
  }

  function showIntro(err) {
    setStatus('');
    dom.retryRow.hidden = true;
    dom.picker.hidden = true;
    dom.intro.hidden = false;
    UI.showError(dom.error, err || null);
    UI.renderSignIn(dom.signin, { ctx, onSignedIn: answer => route(answer, true) });
  }

  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });

  // Several classes, just signed in: the last class used on this device first, then the rest by name.
  function showPicker(classes, isAdmin) {
    const last = ctx.api.getLastClass();
    const ordered = classes.slice().sort(byName).sort((a, b) => (b.classId === last) - (a.classId === last));
    dom.pickerList.replaceChildren(...ordered.map(c => el('li', null,
      el('a', { class: 'picker-class', href: UI.pageUrl(ctx, 'class.html', { c: c.classId }) },
        el('span', { class: 'picker-name' }, String(c.name || '')),
        c.room ? [' ', el('span', { class: 'picker-room' }, 'Room ' + c.room)] : null,
        c.classId === last ? [' ', el('span', { class: 'picker-last' }, 'Last used here')] : null))));
    UI.fill(dom.pickerMore,
      el('a', { href: UI.pageUrl(ctx, 'setup.html') }, 'Set up another class'),
      isAdmin ? ' · ' : null,
      isAdmin ? el('a', { href: UI.pageUrl(ctx, 'admin.html') }, 'Everyone out') : null);
    setStatus('');
    UI.showError(dom.error, null);
    dom.intro.hidden = true;
    dom.picker.hidden = false;
    dom.pickerTitle.setAttribute('tabindex', '-1');
    dom.pickerTitle.focus();
  }

  // answer: the script's session or me answer. fresh: the teacher has just signed in on this page.
  function route(answer, fresh) {
    const a = answer || {};
    const classes = Array.isArray(a.classes) ? a.classes.filter(c => c && c.classId) : [];
    const isAdmin = !!(a.user && a.user.isAdmin);
    if (next) return go(next);
    if (fresh && classes.length > 1) return showPicker(classes, isAdmin);
    if (classes.length) {
      const last = ctx.api.getLastClass();
      const c = classes.find(x => x.classId === last) || classes[0];
      return go(UI.pageUrl(ctx, 'class.html', { c: c.classId }));
    }
    return go(UI.pageUrl(ctx, 'setup.html'));
  }

  // A session is in this browser: ask the script who this is and where to go.
  function checkSession() {
    setStatus('Opening OnTime…');
    dom.retryRow.hidden = true;
    UI.showError(dom.error, null);
    ctx.api.request('me').then(a => route(a, false), err => {
      if ((err && err.code === 'auth') || !ctx.api.getSession()) return showIntro(err);
      setStatus('');
      UI.showError(dom.error, err);
      dom.retryRow.hidden = false;
      dom.retry.focus();
    });
  }

  async function main() {
    try {
      ctx = await UI.start({ page: 'landing' });
    } catch (err) {
      setStatus('');
      dom.intro.hidden = false;
      UI.showError(dom.error, err);
      return;
    }
    dom.setupLink.href = UI.pageUrl(ctx, 'setup.html');
    const repo = String(ctx.config.repoUrl || '');
    if (/^https:\/\//.test(repo)) dom.sourceLink.href = repo;
    if (ctx.demo) {
      dom.demoReset.hidden = false;
      dom.demoReset.addEventListener('click', () => UI.resetDemo(ctx));
    }
    dom.retry.addEventListener('click', checkSession);

    if (!ctx.api.getSession()) return showIntro();
    if (next) return go(next);   // the page that sent us here checks the session itself
    checkSession();
  }

  main();
})();
