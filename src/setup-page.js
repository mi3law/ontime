// The setup page (setup.html): sign in if needed, name the class and pick its block, paste the roster, create. The
// blocks are config.js's (src/blocks.js); with none there, the page doesn't ask. The preview under the roster box
// updates as the teacher types (src/roster.js does the reading). Creating isn't queued like a tap: the page waits for
// the script, which builds the class sheet with a tab per student (10 to 30 seconds, minutes for a big class), then
// opens the class. Errors show in place and nothing typed is lost. Only staff on the script's staff list, and admins,
// may create a class: anyone else who signs in is told so in place of the form, before typing anything.
//
// Each attempt at creating a class carries a requestId, made when Create is first pressed and sent again with every
// retry of it, until the script has answered for good. The script makes one class per requestId: a retry after a
// lost connection or a timeout gets the class already made (or "still creating"), never a second sheet.
(function () {
  'use strict';

  const UI = window.OnTimeUI;
  const Roster = window.OnTimeRoster;
  const Api = window.OnTimeApi;
  const Blocks = window.OnTimeBlocks;
  const $ = id => document.getElementById(id);
  const dom = {
    top: $('top'), status: $('status'), loadError: $('load-error'),
    stepSignin: $('step-signin'), signinNote: $('signin-note'), signin: $('signin'), signedIn: $('signed-in'),
    notStaff: $('not-staff'), notStaffText: $('not-staff-text'),
    stepClass: $('step-class'), className: $('class-name'), blockField: $('block-field'), blockOptions: $('block-options'),
    room: $('room'), teacherName: $('teacher-name'), teacherEmail: $('teacher-email'),
    stepRoster: $('step-roster'), rosterText: $('roster-text'), rosterCount: $('roster-count'), rosterProblems: $('roster-problems'),
    previewWrap: $('roster-preview-wrap'), rosterRows: $('roster-rows'),
    stepCreate: $('step-create'), create: $('create'), progress: $('create-progress'), createError: $('create-error'),
  };

  if (!UI || !Roster || !Api || !Blocks) {
    dom.status.textContent = "OnTime didn't load completely. Check the connection, then reload the page.";
    return;
  }

  const el = UI.el;
  const plural = UI.plural;
  const MAX_STUDENTS = 200;
  const SIGNIN_NOTE = dom.signinNote.textContent;
  const SLOW_MS = 40000;   // past this, say a big class takes longer
  const PROGRESS = 'Creating your class sheet… This takes 10 to 30 seconds. Keep this page open.';
  const PROGRESS_SLOW = 'Still creating your class sheet. A big class can take a few minutes. Keep this page open.';
  // After an answer that leaves it unclear whether the class was made: pressing Create again is safe.
  const AGAIN = "Pressing Create again won't make a second class: if this one was made, OnTime opens it.";

  const state = {
    ctx: null,
    header: null,
    user: null,                 // { email, name, isAdmin, canCreateClasses } once signed in
    classes: [],
    blocks: [],                 // config.js's, as src/blocks.js reads them
    blockInputs: [],            // one radio button per block
    parsed: { students: [], problems: [], skipped: [] },
    busy: false,
    tick: 0,
    requestId: '',              // this attempt's, kept for every retry of it
    requestEmail: '',           // whose attempt it is: another account starts a new one
  };
  const elapsed = el('span', { class: 'progress-time', 'aria-hidden': 'true' });

  const setStatus = text => { dom.status.textContent = text || ''; dom.status.hidden = !text; };
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const tidy = s => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------------------------------------------------------------------------------------------
  // Signing in

  function updateHeader() {
    state.header.update({
      isAdmin: !!(state.user && state.user.isAdmin),
      isTeacher: state.classes.length > 0,
      links: state.classes.length ? [{ label: 'Your classes', href: UI.pageUrl(state.ctx, 'index.html'), tip: 'Go back to your classes' }] : [],
    });
  }

  // The class form, or, for someone not on the staff list, why there's none. canCreateClasses left out (an older
  // script, or a staff list it can't open) shows the form: the script has the last word.
  function showForm() {
    const allowed = !state.user || state.user.canCreateClasses !== false;
    for (const s of [dom.stepClass, dom.stepRoster, dom.stepCreate]) s.hidden = !allowed;
    dom.notStaff.hidden = allowed;
    if (!allowed) {
      const email = String(state.user.email || '');
      dom.notStaffText.textContent = 'Ask an OnTime admin to add ' + (email || 'your school email') +
        ' to the staff list, then reload this page.';
    }
  }

  function askSignIn(message) {
    state.user = null;
    dom.signinNote.textContent = message || SIGNIN_NOTE;
    dom.signinNote.hidden = false;
    dom.signedIn.hidden = true;
    dom.signin.hidden = false;
    UI.renderSignIn(dom.signin, { ctx: state.ctx, text: 'continue_with', onSignedIn: answer => signedIn(answer, true) });
    updateHeader();
    showForm();
    updateForm();
  }

  function showSignedIn() {
    const u = state.user || {};
    const n = state.classes.length;
    UI.fill(dom.signedIn,
      'Signed in as ', el('strong', null, String(u.name || u.email || '')),
      u.name && u.email ? ' (' + u.email + ')' : null, '.',
      n ? ' You already have ' + plural(n, 'class', 'classes') + ': ' : null,
      n ? el('a', { href: UI.pageUrl(state.ctx, 'index.html') }, n === 1 ? 'open it' : 'open one') : null,
      n ? '.' : null);
    dom.signedIn.hidden = false;
  }

  // answer: the script's session or me answer ({ user, classes }). fresh: just signed in on this page.
  function signedIn(answer, fresh) {
    const a = answer || {};
    state.user = a.user || state.user || {};
    if (Array.isArray(a.classes)) state.classes = a.classes;
    dom.signin.replaceChildren();
    dom.signin.hidden = true;
    dom.signinNote.hidden = true;
    showSignedIn();
    dom.teacherEmail.textContent = state.user.email
      ? 'Your email: ' + state.user.email + '. It comes from your Google sign-in, so it can\'t be changed here.' : '';
    if (!dom.teacherName.value.trim() && state.user.name) dom.teacherName.value = state.user.name;
    updateHeader();
    showForm();
    updateForm();
    UI.showError(dom.createError, null);
    if (fresh && !dom.stepClass.hidden) dom.className.focus();
  }

  // ---------------------------------------------------------------------------------------------
  // The block: one radio button per block, none chosen at first

  function buildBlocks() {
    state.blockInputs = state.blocks.map(b => el('input', { type: 'radio', name: 'block', value: b.code }));
    dom.blockOptions.replaceChildren(...state.blocks.map((b, i) => el('label', { class: 'choice' },
      state.blockInputs[i],
      el('span', { class: 'choice-text' },
        el('span', { class: 'choice-code' }, b.code), ' ',
        el('span', { class: 'choice-time' }, b.label)))));
    for (const input of state.blockInputs) {
      input.addEventListener('change', () => { for (const i of state.blockInputs) i.removeAttribute('aria-invalid'); });
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); dom.room.focus(); } });
    }
    dom.blockField.hidden = !state.blocks.length;
  }

  const chosenBlock = () => {
    const input = state.blockInputs.find(i => i.checked);
    return input ? input.value : '';
  };

  // ---------------------------------------------------------------------------------------------
  // The roster preview

  function renderPreview() {
    const text = dom.rosterText.value;
    const p = Roster.parse(text);
    state.parsed = p;
    const n = p.students.length;
    const bad = p.problems.length;

    if (!text.trim()) {
      dom.rosterCount.textContent = '';
      dom.rosterProblems.hidden = true;
      dom.previewWrap.hidden = true;
      dom.rosterRows.replaceChildren();
      updateForm();
      return;
    }

    let count = n ? plural(n, 'student', 'students') + ' ready.' : 'No students ready yet.';
    if (n > MAX_STUDENTS) count = plural(n, 'student', 'students') + ': a class can have up to ' + MAX_STUDENTS + '.';
    if (bad) count += ' ' + plural(bad, 'line', 'lines') + ' left out (below).';
    dom.rosterCount.textContent = count;
    dom.rosterCount.classList.toggle('is-ok', n > 0 && n <= MAX_STUDENTS);

    const headers = p.skipped.filter(s => s.reason === 'header');
    if (bad || headers.length) {
      const kids = [];
      if (bad) {
        kids.push(el('h3', { class: 'problems-title' }, 'Left out'));
        kids.push(el('ul', { class: 'problems-list' }, p.problems.map(x => el('li', null,
          el('span', { class: 'problems-line' }, 'Line ' + x.line + ': '),
          x.text ? '“' + clip(tidy(x.text), 80) + '”: ' : null,
          String(x.problem || '')))));
        kids.push(el('p', { class: 'hint' }, 'Fix them in the box above, or add those students later in the Roster tab.'));
      }
      for (const h of headers) kids.push(el('p', { class: 'hint' }, 'Line ' + h.line + ' skipped: it looks like a header row.'));
      dom.rosterProblems.replaceChildren(...kids);
      dom.rosterProblems.hidden = false;
    } else {
      dom.rosterProblems.hidden = true;
      dom.rosterProblems.replaceChildren();
    }

    dom.rosterRows.replaceChildren(...p.students.map(s => el('tr', { class: s.warning ? 'has-warning' : null },
      el('td', { class: 'num' }, String(s.line)),
      el('td', null, s.name),
      el('td', { class: 'email' }, s.email),
      el('td', null, s.warning
        ? el('span', { class: 'check warn' }, el('span', { 'aria-hidden': 'true' }, '⚠ '), s.warning)
        : el('span', { class: 'check ok' }, el('span', { 'aria-hidden': 'true' }, '✓ '), 'Ready')))));
    dom.previewWrap.hidden = n === 0;
    updateForm();
  }

  // ---------------------------------------------------------------------------------------------
  // Creating the class

  function updateForm() {
    const signedInNow = !!state.user;
    dom.stepClass.disabled = !signedInNow || state.busy;
    dom.stepRoster.disabled = !signedInNow || state.busy;
    const n = state.parsed.students.length;
    dom.create.disabled = state.busy || !signedInNow || n < 1 || n > MAX_STUDENTS;
  }

  // While a request is out, Create stays off, so one press can't become two classes.
  function setBusy(busy) {
    state.busy = busy;
    clearInterval(state.tick);
    dom.create.textContent = busy ? 'Creating…' : 'Create the class';
    if (busy) {
      const started = Date.now();
      dom.progress.textContent = PROGRESS;
      dom.progress.after(elapsed);
      elapsed.textContent = '0 s';
      state.tick = setInterval(() => {
        const ms = Date.now() - started;
        elapsed.textContent = Math.round(ms / 1000) + ' s';
        if (ms >= SLOW_MS && dom.progress.textContent === PROGRESS) dom.progress.textContent = PROGRESS_SLOW;
      }, 1000);
    } else {
      dom.progress.textContent = '';
      elapsed.remove();
    }
    updateForm();
  }

  function fieldError(input, message) {
    input.setAttribute('aria-invalid', 'true');
    UI.showError(dom.createError, message);
    input.focus();
  }

  const sameName = (a, b) => tidy(a).toLowerCase() === tidy(b).toLowerCase();

  // After a lost connection the class may have been made anyway: look for it before saying it failed.
  function findCreated(name, sinceMs) {
    return state.ctx.api.request('me').then(a => {
      const list = Array.isArray(a.classes) ? a.classes : [];
      return list.find(c => sameName(c.name, name) && Date.parse(c.created) >= sinceMs - 60000) || null;
    }, () => null);
  }

  function opened(c) {
    state.ctx.api.setLastClass(c.classId);
    dom.progress.textContent = 'Your class is ready. Opening it…';
    elapsed.remove();
    window.removeEventListener('beforeunload', holdPage);
    location.replace(UI.pageUrl(state.ctx, 'class.html', { c: c.classId }));
  }

  function holdPage(e) {
    if (!state.busy) return;
    e.preventDefault();
    e.returnValue = '';
  }

  async function create() {
    if (state.busy || !state.user) return;
    const name = tidy(dom.className.value);
    const room = tidy(dom.room.value);
    const teacherName = tidy(dom.teacherName.value);
    if (!name) return fieldError(dom.className, 'Give the class a name, for example "English 10, Period 3".');
    const block = chosenBlock();
    if (state.blocks.length && !block) {
      for (const i of state.blockInputs) i.setAttribute('aria-invalid', 'true');
      return fieldError(state.blockInputs[0], 'Choose the block the class meets in.');
    }
    if (!teacherName) return fieldError(dom.teacherName, 'Add your name as students know it, for example "Ms. Rivera".');
    const students = state.parsed.students.map(s => ({ name: s.name, email: s.email }));
    if (!students.length) return fieldError(dom.rosterText, 'Paste at least one student with an email address.');
    if (students.length > MAX_STUDENTS) return fieldError(dom.rosterText, 'A class can have up to ' + MAX_STUDENTS + ' students. Split the list into two classes.');

    UI.showError(dom.createError, null);
    const api = state.ctx.api;
    const since = api.serverNow();
    const email = String(state.user.email || '').toLowerCase();
    if (!state.requestId || state.requestEmail !== email) {
      state.requestId = Api.newEventId();
      state.requestEmail = email;
    }
    setBusy(true);
    window.addEventListener('beforeunload', holdPage);
    try {
      const a = await api.request('createClass', { name, room, block, teacherName, students, requestId: state.requestId });
      if (!a || !a.class || !a.class.classId) throw new Api.ApiError('server', "OnTime's script answered, but not with the new class.");
      opened(a.class);
    } catch (err) {
      const code = err && err.code;
      if (code === 'network' || code === 'server') {
        const found = await findCreated(name, since);
        if (found) { opened(found); return; }
      }
      window.removeEventListener('beforeunload', holdPage);
      setBusy(false);
      // Refused outright (a bad name, too many students…): nothing was made, so the next press is a new attempt. A
      // lost connection, a timeout, a busy or still-building script may each have made the class, or be making it:
      // the next press repeats this attempt, and the script answers with that class rather than make another.
      const unsure = !!(err && err.retryable);
      if (!unsure && code !== 'auth') state.requestId = '';
      if (code === 'auth') {
        askSignIn('Your sign-in ran out before the class was made. Sign in again, then press Create: everything you typed is still here.');
        dom.stepSignin.scrollIntoView({ block: 'start' });
        return;
      }
      UI.showError(dom.createError, unsure ? UI.messageOf(err) + ' ' + AGAIN : err);
      dom.create.focus();
    }
  }

  // ---------------------------------------------------------------------------------------------

  async function main() {
    let ctx;
    try {
      ctx = await UI.start({ page: 'setup' });
    } catch (err) {
      setStatus('');
      UI.showError(dom.loadError, err);
      return;
    }
    state.ctx = ctx;
    state.header = UI.header(ctx, { title: 'Set up a class' });
    dom.top.replaceWith(state.header.root);
    state.blocks = Blocks.blocksOf(ctx.config.blocks);
    buildBlocks();

    for (const input of [dom.className, dom.teacherName, dom.rosterText]) {
      input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); });
    }
    dom.rosterText.addEventListener('input', renderPreview);
    dom.create.addEventListener('click', create);
    // Enter in a one-line box moves on, rather than creating the class by surprise: from the name to the block (the one
    // chosen, else the first), and from a block to the room.
    const afterName = () => state.blockInputs.find(i => i.checked) || state.blockInputs[0] || dom.room;
    for (const [input, nextInput] of [[dom.className, afterName], [dom.room, () => dom.teacherName], [dom.teacherName, () => dom.rosterText]]) {
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); nextInput().focus(); } });
    }

    setStatus('');
    for (const s of [dom.stepSignin, dom.stepClass, dom.stepRoster, dom.stepCreate]) s.hidden = false;
    showForm();
    renderPreview();

    const session = ctx.api.getSession();
    if (!session) { askSignIn(); return; }
    signedIn({ user: session.user }, false);
    // Check the session is still good now, rather than after the teacher has typed everything.
    ctx.api.request('me').then(a => signedIn(a, false), err => {
      if ((err && err.code === 'auth') || !ctx.api.getSession()) askSignIn('Your sign-in has run out. Sign in again.');
    });
  }

  main();
})();
