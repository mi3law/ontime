// Tests for class blocks: src/blocks.js (reading config.js's blocks, and which class opens when), the setup page's
// block choice, and the landing and class pages opening the class meeting now or next. The device's clock is set to
// Kuwait, the school's, so 07:30Z is 10:30 on the classroom wall. Every name and address is made up.
'use strict';
process.env.TZ = 'Asia/Kuwait';   // before any Date is read
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const B = require('../src/blocks.js');
const { openPage, fakeScript, settle } = require('./helpers/fake-page.js');

// config.js as the pages read it.
function realConfig() {
  const win = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'config.js'), 'utf8'), { window: win });
  return win.ONTIME_CONFIG;
}
const CONFIG_BLOCKS = realConfig().blocks;
const BLOCKS = B.blocksOf(CONFIG_BLOCKS);
const at = hm => new Date(`2026-12-15T${hm}:00+03:00`);   // a time of day in Kuwait
const kw = hm => at(hm).getTime();
const plain = s => s.replace(/\u00a0/g, ' ');   // labels keep a time and its am/pm together with a no-break space

// ---------------------------------------------------------------------------------------------
// src/blocks.js

test("config.js has the school's four blocks, read as minutes and labelled the way the bell schedule is written", () => {
  assert.deepEqual(BLOCKS.map(b => [b.code, b.start, b.end, plain(b.label)]), [
    ['AB', 7 * 60 + 30, 9 * 60, '7:30–9:00 am'],
    ['CD', 9 * 60 + 7, 10 * 60 + 40, '9:07–10:40 am'],
    ['EF', 11 * 60 + 17, 12 * 60 + 50, '11:17 am–12:50 pm'],
    ['GH', 12 * 60 + 57, 14 * 60 + 30, '12:57–2:30 pm'],
  ]);
});

test('blocksOf leaves out what makes no sense and puts the rest in the order they meet', () => {
  assert.deepEqual(B.blocksOf(undefined), []);
  assert.deepEqual(B.blocksOf('AB'), []);
  const got = B.blocksOf([
    { code: 'gh', start: '12:57', end: '14:30' },
    { code: 'AB', start: '07:30', end: '9:00' },
    { code: 'ab', start: '10:00', end: '11:00' },        // the same code again
    { code: '', start: '8:00', end: '9:00' },            // no code
    { code: 'X', start: '9:00', end: '9:00' },           // ends as it starts
    { code: 'Y', start: '25:00', end: '26:00' },         // not a time
    { code: 'Z', start: '9 am', end: '10 am' },          // not H:MM
    null,
  ]);
  assert.deepEqual(got.map(b => [b.code, plain(b.label)]), [['AB', '7:30–9:00 am'], ['GH', '12:57–2:30 pm']]);
  assert.equal(B.rangeLabel(23 * 60, 23 * 60 + 59), '11:00–11:59\u00a0pm');
  assert.equal(B.rangeLabel(0, 30), '12:00–12:30\u00a0am');
  assert.equal(B.rangeLabel(11 * 60 + 17, 12 * 60 + 50), '11:17\u00a0am–12:50\u00a0pm', 'a line breaks only after the dash');
});

test('codeOf keeps a block code as the script does: letters and digits, in capitals, up to 10', () => {
  for (const [v, code] of [['CD', 'CD'], [' c/d ', 'CD'], ['g h', 'GH'], ['B1', 'B1'], ['', ''], [null, ''], ['x'.repeat(11), '']]) {
    assert.equal(B.codeOf(v), code, JSON.stringify(v));
  }
});

test('classFor: the class meeting now, else the next of the teacher\'s classes today, else none', () => {
  const classes = [
    { classId: 'cd', name: 'English 10', block: 'CD' },
    { classId: 'gh', name: 'English 11', block: 'GH' },
    { classId: 'none', name: 'Study Hall', block: '' },
  ];
  const cases = [
    ['06:00', 'cd'],   // early: the first class of the day, though AB comes first (it's a free block)
    ['07:45', 'cd'],   // during the free AB block: the next class
    ['09:03', 'cd'],   // between blocks
    ['09:07', 'cd'],
    ['10:39', 'cd'],
    ['10:40', 'gh'],   // CD is over: the next class of theirs, GH, skipping EF (free)
    ['12:56', 'gh'],
    ['14:29', 'gh'],
    ['14:30', null],   // after the last class: the page opens the last one used, as before
    ['20:00', null],
  ];
  for (const [hm, id] of cases) {
    const c = B.classFor(classes, BLOCKS, at(hm), '');
    assert.equal(c ? c.classId : null, id, hm);
  }
  // With an AB class too, AB is open until 9:00 exactly.
  const withAb = classes.concat([{ classId: 'ab', name: 'Biology', block: 'ab' }]);
  assert.equal(B.classFor(withAb, BLOCKS, at('08:59'), '').classId, 'ab');
  assert.equal(B.classFor(withAb, BLOCKS, at('09:00'), '').classId, 'cd');
});

test('classFor: two classes in the same block open the last one used here, else the first by name', () => {
  const classes = [
    { classId: 'b', name: 'English 10, Section 2', block: 'CD' },
    { classId: 'a', name: 'English 10, Section 10', block: 'CD' },
    { classId: 'c', name: 'English 10, Section 1', block: 'EF' },
  ];
  assert.equal(B.classFor(classes, BLOCKS, at('09:30'), 'a').classId, 'a');
  assert.equal(B.classFor(classes, BLOCKS, at('09:30'), 'c').classId, 'b', 'the last one used is in another block');
  assert.equal(B.classFor(classes, BLOCKS, at('09:30'), '').classId, 'b', 'Section 2 before Section 10');
});

test('classFor answers null with nothing to go on', () => {
  const classes = [{ classId: 'cd', name: 'English 10', block: 'CD' }];
  assert.equal(B.classFor([], BLOCKS, at('09:30'), ''), null);
  assert.equal(B.classFor(classes, [], at('09:30'), ''), null, 'no blocks in config.js');
  assert.equal(B.classFor(classes, BLOCKS, new Date(NaN), ''), null);
  assert.equal(B.classFor(classes, BLOCKS, null, ''), null);
  assert.equal(B.classFor([{ classId: 'x', name: 'Old', block: 'ZZ' }], BLOCKS, at('09:30'), ''), null, 'a block config.js no longer has');
});

test('in a page it defines window.OnTimeBlocks and nothing else at the top level', () => {
  const ctx = vm.createContext({});
  ctx.self = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'blocks.js'), 'utf8'), ctx);
  assert.deepEqual(Object.keys(ctx).filter(k => k !== 'self'), ['OnTimeBlocks']);
  assert.equal(typeof ctx.OnTimeBlocks.classFor, 'function');
});

// ---------------------------------------------------------------------------------------------
// The pages

const RIVERA = 'ms.rivera@school.test';
const ROSTER = [{ name: 'Ana Diaz', email: 'ana.diaz@school.test' }, { name: 'Sam Lee', email: 'sam.lee@school.test' }];
const config = { blocks: CONFIG_BLOCKS };

// Ms. Rivera teaches English 10 in CD (class-1), English 11 in EF (class-2) and a Study Hall with no block (class-3).
function riveraScript(now) {
  const clock = { now };
  const script = fakeScript(clock);
  script.addUser(RIVERA, 'Ms. Rivera', false);
  script.addClass(RIVERA, { name: 'English 10', room: '204', block: 'CD', roster: ROSTER.slice() });
  script.addClass(RIVERA, { name: 'English 11', room: '204', block: 'EF', roster: ROSTER.slice() });
  script.addClass(RIVERA, { name: 'Study Hall', roster: ROSTER.slice() });
  return { clock, script };
}

test('landing page: opens the class whose block is on now or next, over the last one used; after school, the last one used', async () => {
  const cases = [
    ['09:15', 'class-3', 'class-1'],   // CD is on
    ['10:30', 'class-2', 'class-1'],
    ['10:45', 'class-1', 'class-2'],   // between CD and EF: EF is next
    ['07:00', 'class-3', 'class-1'],   // before school: the first of the day
    ['15:00', 'class-3', 'class-3'],   // after the last block: as before blocks
    ['15:00', 'class-2', 'class-2'],
  ];
  for (const [hm, lastClass, opened] of cases) {
    const s = riveraScript(kw(hm));
    const page = await openPage('index.html', { script: s.script, clock: s.clock, session: RIVERA, lastClass, config });
    assert.deepEqual(page.replaced, ['class.html?c=' + opened], `${hm}, last used ${lastClass}`);
  }
  // Without blocks in config.js, nothing changes: the last class used.
  const s = riveraScript(kw('09:15'));
  const page = await openPage('index.html', { script: s.script, clock: s.clock, session: RIVERA, lastClass: 'class-3' });
  assert.deepEqual(page.replaced, ['class.html?c=class-3']);
});

test("class page with no class in the address opens the block's class; with one, that class stays", async () => {
  const s = riveraScript(kw('11:30'));
  const page = await openPage('class.html', { script: s.script, clock: s.clock, session: RIVERA, lastClass: 'class-1', config });
  assert.deepEqual(page.replaced, ['class.html?c=class-2']);
  const named = await openPage('class.html', { search: '?c=class-1', script: s.script, clock: s.clock, session: RIVERA, config });
  assert.deepEqual(named.replaced, [], 'a class in the address is the one the teacher chose');
  // The class switcher says each class's block.
  const menu = named.$('class-menu').querySelectorAll('a').map(a => named.text(a));
  assert.deepEqual(menu, ['English 10 Room 204 · CD', 'English 11 Room 204 · EF', 'Study Hall', 'Set up another class']);
});

async function setupPage(o = {}) {
  const s = riveraScript(kw('10:30'));
  const page = await openPage('setup.html', Object.assign({ script: s.script, clock: s.clock, session: RIVERA, config }, o));
  page.$('class-name').value = 'English 12';
  page.$('roster-text').value = 'Sam Lee\tsam.lee@school.test';
  page.doc.fire(page.$('roster-text'), 'input');
  await settle();
  const radios = () => page.$('block-options').querySelectorAll('input');
  return Object.assign(page, { radios, creates: () => s.script.callsOf('createClass') });
}

test('setup: one choice per block, none chosen at first; Create asks for one, then sends it', async () => {
  const page = await setupPage();
  assert.equal(page.$('block-field').hidden, false);
  assert.deepEqual(page.$('block-options').querySelectorAll('label').map(l => page.text(l)),
    ['AB 7:30–9:00 am', 'CD 9:07–10:40 am', 'EF 11:17 am–12:50 pm', 'GH 12:57–2:30 pm']);
  assert.deepEqual(page.radios().map(r => [r.type, r.getAttribute('name'), r.value, r.checked]),
    [['radio', 'block', 'AB', false], ['radio', 'block', 'CD', false], ['radio', 'block', 'EF', false], ['radio', 'block', 'GH', false]]);

  await page.click(page.$('create'));
  assert.equal(page.creates().length, 0, 'nothing sent without a block');
  assert.equal(page.text(page.$('create-error')), 'Choose the block the class meets in.');
  assert.ok(page.radios().every(r => r.getAttribute('aria-invalid') === 'true'));
  assert.equal(page.doc.activeElement, page.radios()[0]);

  const gh = page.radios()[3];
  gh.checked = true;
  page.doc.fire(gh, 'change');
  assert.ok(page.radios().every(r => !r.hasAttribute('aria-invalid')), 'choosing one clears the mark');
  await page.click(page.$('create'));
  assert.equal(page.creates().length, 1);
  assert.equal(page.creates()[0].block, 'GH');
  assert.deepEqual(page.replaced, ['class.html?c=class-4']);
  assert.equal(page.script.classes[3].block, 'GH');
});

test('setup: Enter moves from the class name to the block, and from a block to the room', async () => {
  const page = await setupPage();
  page.$('class-name').focus();
  await page.key('Enter');
  assert.equal(page.doc.activeElement, page.radios()[0], 'none chosen: the first');
  page.radios()[2].checked = true;
  page.$('class-name').focus();
  await page.key('Enter');
  assert.equal(page.doc.activeElement, page.radios()[2], 'the one chosen');
  await page.key('Enter');
  assert.equal(page.doc.activeElement, page.$('room'));
  assert.equal(page.creates().length, 0);
});

test('setup: with no blocks in config.js, the page asks for none and sends none', async () => {
  const page = await setupPage({ config: {} });
  assert.equal(page.$('block-field').hidden, true);
  page.$('class-name').focus();
  await page.key('Enter');
  assert.equal(page.doc.activeElement, page.$('room'));
  await page.click(page.$('create'));
  assert.equal(page.creates().length, 1);
  assert.equal(page.creates()[0].block, '');
});
