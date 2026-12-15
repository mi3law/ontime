// OnTimeDemo: demo mode's backend. It runs the real apps-script/Code.js in the page against the Google stand-in
// (dev/google-mock.js), keeps the stand-in's sheets in localStorage ('ontime.demo.state') and fills them, on first
// use, with made-up teachers, classes, students and ten earlier class days of trips. Nothing leaves the browser.
// Load order: dev/google-mock.js, apps-script/Code.js, then this file (src/ui.js does it in demo mode).
// In the browser this defines window.OnTimeDemo; in Node it exports { createDemo } for the tests.
// Every name, address and trip here is made up (demo.school is not a real domain).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(function () { return require('./google-mock.js'); });
  else root.OnTimeDemo = factory(function () { return root.OnTimeGoogleMock; }).createDemo({ window: root, config: root.ONTIME_CONFIG || {} });
})(typeof self !== 'undefined' ? self : this, function (loadMock) {
  'use strict';

  const STATE_KEY = 'ontime.demo.state';
  const PREFIX = 'ontime.demo.';
  const VERSION = 4;   // bump when the seed changes, so browsers holding an older demo start fresh
  const TZ = 'Asia/Kuwait';
  const OWNER = 'owner@demo.school';
  const DOMAIN = 'demo.school';
  const MIN = 60 * 1000;
  const SERVER_ERROR = "Something went wrong in OnTime's script. Try again.";
  // Every demo account is on the demo's staff list, so each can set up a class, with this OnTime password, so password
  // sign-in can be tried too.
  const DEMO_PASSWORD = 'ontime-demo';

  const ACCOUNTS = [
    { email: 'ms.rivera@demo.school', name: 'Ms. Rivera', label: 'Ms. Rivera', description: 'Teacher and admin, with two classes' },
    { email: 'mr.chen@demo.school', name: 'Mr. Chen', label: 'Mr. Chen', description: 'Teacher with one class' },
    { email: 'new.teacher@demo.school', name: 'New Teacher', label: 'New Teacher', description: 'No classes yet: try setting one up' },
  ];

  const roster = names => names.map(full => {
    const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const [first, ...rest] = full.split(' ');
    return { name: full, email: `${slug(first)}.${slug(rest.join(''))}@${DOMAIN}` };
  });

  // In the order they meet each day, so the seeding clock only moves forward. Each starts when its block does
  // (config.js's blocks).
  const CLASSES = [
    {
      key: 'bio', teacher: 'mr.chen@demo.school', name: 'Biology, Period 2', room: '112', block: 'AB', start: [7, 30],
      students: roster(['Aisha Bello', 'Bruno Costa', 'Celine Dubois', 'Dina Fares', 'Emre Kaya', 'Faisal Jaber', 'Grace Liu', 'Hassan Najjar',
        'Ines Moreau', 'Jonah Ward', 'Kenji Sato', 'Layla Hussain', 'Maya Patel', 'Nikolai Ivanov', 'Olivia Hart', 'Pablo Ortega', 'Reem Khoury',
        'Sami Abboud', 'Talia Stern', 'Walid Hijazi', 'Ximena Ruiz', 'Zayd Malik']),
    },
    {
      key: 'p3', teacher: 'ms.rivera@demo.school', name: 'English 10, Period 3', room: '204', block: 'CD', start: [9, 7],
      students: roster(['Amira Haddad', 'Ben Okafor', 'Chloé Martin', 'Daniel Reyes', 'Elif Yilmaz', 'Farah Saleh', 'Gabriel Silva', 'Hana Kim',
        'Imran Qureshi', 'Jade Thompson', 'Karim Mansour', 'Leila Farouk', 'Mateo Alvarez', 'Nadia Petrov', 'Omar Khalil', 'Priya Raman',
        'Rami Aziz', 'Sofia Rossi', 'Tariq Hamdan', 'Uma Desai', 'Victor Nguyen', 'Yara Nasser', 'Zoë Clarke', 'Adam Fischer']),
    },
    {
      key: 'p5', teacher: 'ms.rivera@demo.school', name: 'English 11, Period 5', room: '204', block: 'EF', start: [11, 17],
      students: roster(['Bilal Rahman', 'Clara Jensen', 'Dana Youssef', 'Ethan Brooks', 'Fatima Idris', 'George Mendes', 'Huda Barakat',
        'Isaac Cohen', 'Jana Novak', 'Khalid Darwish', 'Lina Haddad', 'Marco Bianchi', 'Noor Ali', 'Oscar Lindqvist', 'Rania Suleiman',
        'Samir Bose', 'Tala Ibrahim', 'Usman Tariq', 'Vera Kowalski', 'Yusuf Demir']),
    },
  ];

  // Trips that make the history tell a story: [day index, class, kind, excused, comment].
  const SPECIAL = [
    [1, 'p3', 'late', true, 'Went to the nurse'],
    [3, 'p5', 'veryLate', true, 'Called to the office'],
    [5, 'bio', 'late', false, 'Lost track of time'],
    [8, 'p3', 'onTime', false, 'Filled a water bottle'],
  ];
  const FORGOTTEN = [6, 'bio'];   // never signed back in: the hourly close-out closes it as Very late
  // Out right now: [class, roster index, minutes ago].
  const OPEN_NOW = [['p5', 6, 40], ['p3', 3, 16], ['bio', 2, 15], ['p3', 10, 9], ['bio', 12, 5], ['p3', 17, 2]];

  // A small seeded random generator, so every demo has the same mix of trips.
  function random(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function memoryStorage() {
    const data = new Map();
    return {
      get length() { return data.size; },
      key: i => Array.from(data.keys())[i] || null,
      getItem: k => (data.has(String(k)) ? data.get(String(k)) : null),
      setItem: (k, v) => { data.set(String(k), String(v)); },
      removeItem: k => { data.delete(String(k)); },
      clear: () => data.clear(),
    };
  }
  // localStorage, or a stand-in when the browser refuses it (some private windows do).
  function pageStorage(win) {
    try {
      const s = win.localStorage;
      if (s && typeof s.getItem === 'function') { s.getItem(STATE_KEY); return s; }
    } catch (e) { /* fall through */ }
    return memoryStorage();
  }

  function createDemo(options) {
    const opts = options || {};
    const win = opts.window || {};
    const config = opts.config || win.ONTIME_CONFIG || {};
    const store = opts.storage || pageStorage(win);
    const baseNow = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const latency = typeof opts.delayMs === 'number' ? () => opts.delayMs : () => 300 + Math.floor(Math.random() * 500);
    const clientId = String(config.googleClientId || 'demo-client.apps.googleusercontent.com');
    const log = typeof console !== 'undefined' ? console : { warn() {}, error() {} };
    const wait = ms => new Promise(resolve => {
      if (!ms) { resolve(); return; }
      if (typeof win.setTimeout === 'function') win.setTimeout(resolve, ms);
      else if (typeof setTimeout === 'function') setTimeout(resolve, ms);
      else resolve();
    });

    const Mock = win.OnTimeGoogleMock || loadMock();
    let offset = 0;   // moves the script's clock back while the sample history is written; 0 afterwards
    const clock = () => baseNow() + offset;
    const mock = Mock.create({ timeZone: TZ, ownerEmail: OWNER, clientId, now: clock });
    const blank = mock.snapshot();

    function install() {
      if (typeof win.doPost !== 'function' || typeof win.closeOut !== 'function' || typeof win.setup !== 'function') {
        throw new Error('Demo mode needs apps-script/Code.js loaded before dev/demo-backend.js.');
      }
      mock.install(win);
      const PageDate = typeof win.Date === 'function' ? win.Date : Date;
      win.now_ = () => new PageDate(clock());
    }
    function configure() {
      const p = mock.globals.PropertiesService.getScriptProperties();
      p.setProperty('GOOGLE_CLIENT_ID', clientId);
      p.setProperty('ALLOWED_DOMAIN', DOMAIN);
      p.setProperty('INITIAL_ADMINS', 'ms.rivera@demo.school');
    }
    function post(body) {
      return JSON.parse(win.doPost({ postData: { contents: JSON.stringify(body == null ? {} : body), type: 'text/plain' } }).getContent());
    }
    // What storage held when this page last wrote or read the demo state. Another tab of the demo (the class page in
    // one, the admin page in another) saves its changes to the same storage, so each request first picks up a copy
    // that changed since. If this page's own save failed, storage still holds what it last saw, so nothing is undone.
    let known = null;
    function read() {
      try { return store.getItem(STATE_KEY); } catch (e) { return null; }
    }
    function save() {
      const json = JSON.stringify({ version: VERSION, savedAt: new Date(baseNow()).toISOString(), mock: mock.snapshot() });
      try {
        store.setItem(STATE_KEY, json);
        known = json;
      } catch (e) {
        log.warn("OnTime demo: this browser wouldn't keep the demo data, so it starts over on the next visit.", e);
      }
    }
    function restore(raw) {
      let saved = null;
      try { saved = JSON.parse(raw || 'null'); } catch (e) { saved = null; }
      if (!saved || saved.version !== VERSION || !saved.mock) return false;
      try { mock.restore(saved.mock); } catch (e) { return false; }
      configure();
      known = raw;
      return true;
    }
    function catchUp() {
      const raw = read();
      if (raw && raw !== known && !restore(raw)) known = raw;   // an unreadable copy is looked at once, not every time
    }

    // Shaped and dated like a real Google ID token (an hour to live, on the demo's clock), so the script takes it.
    function idTokenFor(email) {
      const e = String(email == null ? '' : email).trim().toLowerCase();
      const a = ACCOUNTS.find(x => x.email === e);
      return mock.idToken(a ? { email: a.email, name: a.name } : { email: e });
    }

    // --- the sample data ---------------------------------------------------------------------------

    function seed() {
      mock.restore(blank);
      configure();
      offset = 0;
      win.setup();
      const staffId = mock.globals.PropertiesService.getScriptProperties().getProperty('STAFF_SHEET_ID');
      const staff = mock.globals.SpreadsheetApp.openById(staffId).getSheets()[0];
      for (const a of ACCOUNTS) staff.appendRow([a.email, DEMO_PASSWORD, a.name, 'Demo account']);
      const realNow = baseNow();
      const at = ms => { offset = ms - baseNow(); };
      const iso = ms => new Date(ms).toISOString();
      const L = Mock.internals;
      const dayOf = ms => { const p = L.partsIn(ms, TZ); return { y: p.y, mo: p.mo, d: p.d }; };
      const atLocal = (day, h, m, s) => L.localToInstant(day.y, day.mo, day.d, h, m, s || 0, TZ);
      const must = (answer, what) => {
        if (!answer || !answer.ok) throw new Error(`The demo couldn't make its sample data (${what}): ${answer ? `${answer.error} [${answer.code}]` : 'no answer'}`);
        return answer;
      };
      const signIn = email => must(post({ action: 'session', idToken: idTokenFor(email) }), `signing in ${email}`).session.token;
      const nameOf = email => ACCOUNTS.find(a => a.email === email).name;
      const uuid = () => mock.globals.Utilities.getUuid();

      // The ten school days before today (Kuwait's weekend is Friday and Saturday).
      const days = [];
      let cursor = dayOf(realNow);
      while (days.length < 10) {
        const prev = new Date(Date.UTC(cursor.y, cursor.mo - 1, cursor.d) - 24 * 60 * MIN);
        cursor = { y: prev.getUTCFullYear(), mo: prev.getUTCMonth() + 1, d: prev.getUTCDate() };
        if (prev.getUTCDay() !== 5 && prev.getUTCDay() !== 6) days.unshift(cursor);
      }

      try {
        // The first morning: each teacher sets up their classes.
        at(atLocal(days[0], 7, 15));
        const ids = {};
        for (const c of CLASSES) {
          const token = signIn(c.teacher);
          ids[c.key] = must(post({ action: 'createClass', session: token, name: c.name, room: c.room, block: c.block, teacherName: nameOf(c.teacher), students: c.students }), `creating ${c.name}`).class.classId;
        }

        const rnd = random(20261215);
        const duration = kind => Math.round(kind === 'onTime' ? 90 + rnd() * 300 : kind === 'late' ? 430 + rnd() * 380 : 850 + rnd() * 450) * 1000;
        days.forEach((day, k) => {
          const tokens = {};
          let forgot = false;
          for (const c of CLASSES) {
            const start = atLocal(day, c.start[0], c.start[1]);
            at(start - MIN);
            const session = tokens[c.teacher] || (tokens[c.teacher] = signIn(c.teacher));
            must(post({ action: 'getClass', session, classId: ids[c.key] }), `opening ${c.name}`);
            // Who leaves, when, and for how long.
            const order = c.students.map((s, i) => [rnd(), i]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
            const count = 1 + Math.floor(rnd() * 3);
            const trips = [];
            for (let i = 0; i < count; i++) {
              const roll = rnd();
              const kind = roll < 0.68 ? 'onTime' : roll < 0.88 ? 'late' : 'veryLate';
              const outAt = start + (3 + Math.floor(rnd() * 30)) * MIN + Math.floor(rnd() * 60) * 1000;
              trips.push({ student: c.students[order[i]], kind, outAt, excused: kind !== 'onTime' && rnd() < 0.25, comment: '' });
            }
            const special = SPECIAL.find(s => s[0] === k && s[1] === c.key);
            if (special) Object.assign(trips[0], { kind: special[2], excused: special[3], comment: special[4] });
            trips.forEach(tr => { tr.inAt = tr.outAt + duration(tr.kind); });
            if (FORGOTTEN[0] === k && FORGOTTEN[1] === c.key) {
              trips.push({ student: c.students[order[count]], outAt: start + 20 * MIN, inAt: null });
              forgot = true;
            }
            const events = [];
            trips.forEach(tr => { events.push({ t: tr.outAt, tr, out: true }); if (tr.inAt) events.push({ t: tr.inAt, tr, out: false }); });
            events.sort((a, b) => a.t - b.t || (a.out ? -1 : 1));
            for (const ev of events) {
              at(ev.t);
              const tr = ev.tr;
              if (ev.out) {
                tr.eventId = uuid();
                must(post({ action: 'tripOut', session, classId: ids[c.key], eventId: tr.eventId, email: tr.student.email, at: iso(ev.t), sentAt: iso(ev.t) }), 'a sign-out');
                continue;
              }
              must(post({ action: 'tripIn', session, classId: ids[c.key], eventId: tr.eventId, at: iso(ev.t), sentAt: iso(ev.t) }), 'a sign-in');
              if (tr.excused || tr.comment) {
                const change = { action: 'tripUpdate', session, classId: ids[c.key], eventId: tr.eventId };
                if (tr.excused) change.excused = true;
                if (tr.comment) change.comment = tr.comment;
                must(post(change), 'a late return');
              }
            }
          }
          if (forgot) { at(atLocal(day, 17, 5)); win.closeOut(); }
        });

        // Today: every class opened, and six students out right now.
        at(realNow - 41 * MIN);
        const today = {};
        for (const c of CLASSES) {
          const session = today[c.teacher] || (today[c.teacher] = signIn(c.teacher));
          must(post({ action: 'getClass', session, classId: ids[c.key] }), `opening ${c.name} today`);
        }
        for (const [key, index, ago] of OPEN_NOW) {
          const c = CLASSES.find(x => x.key === key);
          const t = realNow - ago * MIN;
          at(t);
          must(post({ action: 'tripOut', session: today[c.teacher], classId: ids[key], eventId: uuid(), email: c.students[index].email, at: iso(t), sentAt: iso(t) }), 'a sign-out today');
        }
      } finally {
        offset = 0;
      }
      save();
    }

    function start() {
      install();
      if (!restore(read())) seed();
    }
    const ready = Promise.resolve().then(start);

    // One request, as the page's api.js would send it to the deployed script.
    function handle(body) {
      return ready.then(() => {
        let answer;
        catchUp();
        try { win.closeOut(); } catch (e) { log.error('OnTime demo: close-out failed', e); }
        try {
          answer = post(body);
        } catch (e) {
          log.error('OnTime demo: the script failed', e);
          answer = { ok: false, code: 'server', error: SERVER_ERROR };
        }
        save();
        return wait(latency()).then(() => answer);
      });
    }

    // Forget everything the demo kept in this browser (its data, session, outbox, last class) and start over.
    function reset() {
      return ready.catch(() => {}).then(() => {
        const keys = [];
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (k && k.indexOf(PREFIX) === 0) keys.push(k);
        }
        keys.forEach(k => store.removeItem(k));
        install();
        seed();
      });
    }

    return {
      ready,
      accounts: ACCOUNTS.map(a => Object.assign({}, a)),
      password: DEMO_PASSWORD,
      idTokenFor,
      handle,
      reset,
    };
  }

  return { createDemo, STATE_KEY };
});
