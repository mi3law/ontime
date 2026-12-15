// Tests for src/class-state.js (OnTimeClassState.apply): the script's open trips with the outbox's unsent taps on top.
// Every name and address is made up.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ClassState = require('../src/class-state.js');

const CLASS = 'class-p3';
const OTHER = 'class-p5';
const roster = [
  { name: 'Sam Lee', email: 'sam.lee@school.test' },
  { name: 'Ana Diaz', email: 'ana.diaz@school.test' },
  { name: 'Omar Haddad', email: 'omar.haddad@school.test' },
];

const trip = (eventId, email, name, outAt, classId = CLASS, className = 'English 10, Period 3') =>
  ({ eventId, classId, className, name, email, outAt });

let n = 0;
const item = (action, fields) => ({ id: 'item-' + (++n), action, fields, createdAt: 0 });
const out = (eventId, email, at, classId = CLASS) => item('tripOut', { classId, eventId, email, at });
const back = (eventId, classId = CLASS) => item('tripIn', { classId, eventId, at: '2026-12-15T07:40:00.000Z' });
const undo = (eventId, classId = CLASS) => item('tripUndo', { classId, eventId });
const reopen = (eventId, classId = CLASS) => item('tripUndo', { classId, eventId, reopen: true });
const update = (eventId, fields) => item('tripUpdate', Object.assign({ classId: CLASS, eventId }, fields));

const ids = trips => trips.map(t => t.eventId);

test('with nothing given it returns no trips', () => {
  assert.deepEqual(ClassState.apply({}), []);
  assert.deepEqual(ClassState.apply(), []);
  assert.deepEqual(ClassState.apply({ open: null, pending: null, roster: null, recentClosed: null }), []);
});

test("the script's open trips come back sorted, longest out first, and the inputs aren't changed", () => {
  const open = [
    trip('ev-b-0001', 'ana.diaz@school.test', 'Ana Diaz', '2026-12-15T07:20:00.000Z'),
    trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z'),
    trip('ev-c-0001', 'omar.haddad@school.test', 'Omar Haddad', '2026-12-15T07:12:00.000Z', OTHER, 'English 11, Period 5'),
  ];
  const before = JSON.stringify(open);
  const result = ClassState.apply({ open, pending: [], roster });
  assert.deepEqual(ids(result), ['ev-a-0001', 'ev-c-0001', 'ev-b-0001']);
  assert.equal(JSON.stringify(open), before);
  assert.notEqual(result[0], open[1], 'copies, not the same objects');
  assert.equal(result[1].classId, OTHER, "trips from the teacher's other classes keep their class");
  assert.equal(result[1].className, 'English 11, Period 5');
});

test('trips out at the same moment sort by name, then event id; unreadable times go last', () => {
  const at = '2026-12-15T07:00:00.000Z';
  const open = [
    trip('ev-z-0001', 'sam.lee@school.test', 'Sam Lee', at),
    trip('ev-y-0001', 'ana.diaz@school.test', 'Ana Diaz', at),
    trip('ev-x-0001', 'omar.haddad@school.test', 'Omar Haddad', 'not a time'),
    trip('ev-w-0002', 'sam.lee2@school.test', 'Sam Lee', at, OTHER),
  ];
  assert.deepEqual(ids(ClassState.apply({ open })), ['ev-y-0001', 'ev-w-0002', 'ev-z-0001', 'ev-x-0001']);
});

test('the same open trip twice (by event id) shows once', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  assert.deepEqual(ids(ClassState.apply({ open: [t, Object.assign({}, t)] })), ['ev-a-0001']);
});

test('an unsent sign-out adds the trip, named from the roster', () => {
  const result = ClassState.apply({
    open: [trip('ev-a-0001', 'ana.diaz@school.test', 'Ana Diaz', '2026-12-15T07:01:00.000Z')],
    pending: [out('ev-new-0001', 'Sam.Lee@School.test', '2026-12-15T07:30:00.000Z')],
    roster,
  });
  assert.deepEqual(ids(result), ['ev-a-0001', 'ev-new-0001']);
  assert.deepEqual(result[1], {
    eventId: 'ev-new-0001', classId: CLASS, className: 'English 10, Period 3',
    name: 'Sam Lee', email: 'sam.lee@school.test', outAt: '2026-12-15T07:30:00.000Z',
  });
});

test("an unsent sign-out for someone not on the roster is named from the email; className comes from classNames", () => {
  const [t] = ClassState.apply({
    pending: [out('ev-new-0002', 'new.student@school.test', '2026-12-15T07:30:00.000Z', OTHER)],
    roster,
    classNames: new Map([[OTHER, 'English 11, Period 5']]),
  });
  assert.equal(t.name, 'new.student');
  assert.equal(t.className, 'English 11, Period 5');
  const [u] = ClassState.apply({ pending: [out('ev-new-0003', 'sam.lee@school.test', '2026-12-15T07:30:00.000Z')], roster, classNames: { [CLASS]: 'Period 3' } });
  assert.equal(u.className, 'Period 3');
  const [v] = ClassState.apply({ pending: [out('ev-new-0004', 'sam.lee@school.test', '2026-12-15T07:30:00.000Z')], roster });
  assert.equal(v.className, '', 'no name to be had');
});

test('a sign-out the script already confirmed is not added twice', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  const result = ClassState.apply({ open: [t], pending: [out('ev-a-0001', 'sam.lee@school.test', '2026-12-15T07:05:00.000Z')], roster });
  assert.deepEqual(ids(result), ['ev-a-0001']);
  const twice = ClassState.apply({ pending: [out('ev-b-0001', 'ana.diaz@school.test', 'x'), out('ev-b-0001', 'ana.diaz@school.test', 'x')], roster });
  assert.deepEqual(ids(twice), ['ev-b-0001']);
});

test('a second sign-out for a student already out of the same class is left out (the script refuses it)', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  const result = ClassState.apply({ open: [t], pending: [out('ev-a-0002', 'sam.lee@school.test', '2026-12-15T07:30:00.000Z')], roster });
  assert.deepEqual(ids(result), ['ev-a-0001']);
  const elsewhere = ClassState.apply({ open: [t], pending: [out('ev-a-0003', 'sam.lee@school.test', '2026-12-15T07:30:00.000Z', OTHER)], roster });
  assert.deepEqual(ids(elsewhere), ['ev-a-0001', 'ev-a-0003'], 'out of another class is a different trip');
});

test('an unsent sign-in removes the trip; one for a trip that is not open changes nothing', () => {
  const open = [
    trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z'),
    trip('ev-b-0001', 'ana.diaz@school.test', 'Ana Diaz', '2026-12-15T07:06:00.000Z'),
  ];
  assert.deepEqual(ids(ClassState.apply({ open, pending: [back('ev-a-0001')] })), ['ev-b-0001']);
  assert.deepEqual(ids(ClassState.apply({ open, pending: [back('ev-unknown-1')] })), ['ev-a-0001', 'ev-b-0001']);
  assert.deepEqual(ids(ClassState.apply({ open, pending: [back('ev-a-0001'), back('ev-a-0001')] })), ['ev-b-0001']);
});

test('an unsent undo deletes an open trip, whether the sign-out was sent or not', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  assert.deepEqual(ClassState.apply({ open: [t], pending: [undo('ev-a-0001')] }), []);
  assert.deepEqual(ClassState.apply({ pending: [out('ev-b-0001', 'ana.diaz@school.test', 'x'), undo('ev-b-0001')], roster }), []);
});

test('undoing a sign-in reopens the trip from recentClosed, counting from the first time out', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  const recentClosed = new Map([['ev-a-0001', t]]);
  const result = ClassState.apply({ open: [], pending: [undo('ev-a-0001')], roster, recentClosed });
  assert.deepEqual(result, [t]);
  assert.notEqual(result[0], t);
  assert.deepEqual(ClassState.apply({ pending: [undo('ev-a-0001')], recentClosed: { 'ev-a-0001': t } }), [t], 'a plain object works too');
  assert.deepEqual(ClassState.apply({ pending: [undo('ev-a-0001')] }), [], 'nothing to reopen it from');
  assert.deepEqual(ClassState.apply({ pending: [undo('toString')], recentClosed: {} }), [], "an object's built-in names aren't trips");
});

test('undoing a sign-in made in the same walk needs no recentClosed', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  const result = ClassState.apply({ open: [t], pending: [back('ev-a-0001'), undo('ev-a-0001')] });
  assert.deepEqual(result, [t]);
});

test('edits (tripUpdate) and unknown or broken items change nothing', () => {
  const t = trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:05:00.000Z');
  const result = ClassState.apply({
    open: [t],
    pending: [update('ev-a-0001', { excused: true }), update('ev-a-0001', { comment: 'Nurse' }), item('somethingElse', { eventId: 'ev-a-0001' }),
      { action: 'tripIn' }, null, item('tripOut', { classId: CLASS, eventId: 'ev-b-0001' }), item('tripIn', {})],
    roster,
  });
  assert.deepEqual(result, [t]);
});

// Every order of a sign-out, a sign-in and an undo for one trip, before the script has confirmed any of them. The
// expected answers are what the script itself would end with (tripOut is idempotent by event id; tripUndo deletes an
// open trip or reopens a closed one; a sign-in or undo for a trip it doesn't have does nothing).
const AT = '2026-12-15T07:05:00.000Z';
const ORDERS = {
  'out,in,undo': true,
  'out,undo,in': false,
  'in,out,undo': false,
  'in,undo,out': true,
  'undo,out,in': false,
  'undo,in,out': true,
};
const make = step => step === 'out' ? out('ev-x-0001', 'sam.lee@school.test', AT) : step === 'in' ? back('ev-x-0001') : undo('ev-x-0001');

for (const [order, isOut] of Object.entries(ORDERS)) {
  test(`unsent ${order} for a new trip leaves the student ${isOut ? 'out' : 'in'}`, () => {
    const result = ClassState.apply({ open: [], pending: order.split(',').map(make), roster });
    assert.deepEqual(ids(result), isOut ? ['ev-x-0001'] : []);
    if (isOut) assert.equal(result[0].outAt, AT);
  });
}

// The same three steps when the script already has the trip open (an earlier sign-out was confirmed).
const ORDERS_OPEN = {
  'out,in,undo': true,     // out: already there; in closes; undo reopens
  'out,undo,in': false,    // undo deletes; in finds nothing
  'in,out,undo': true,     // in closes; out: already made; undo reopens
  'in,undo,out': true,     // closed, reopened, out already there
  'undo,out,in': false,    // deleted, made again, closed
  'undo,in,out': true,     // deleted, nothing to close, made again
};
for (const [order, isOut] of Object.entries(ORDERS_OPEN)) {
  test(`unsent ${order} for a trip the script has open leaves the student ${isOut ? 'out' : 'in'}`, () => {
    const t = trip('ev-x-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T06:50:00.000Z');
    const result = ClassState.apply({ open: [t], pending: order.split(',').map(make), roster });
    assert.deepEqual(ids(result), isOut ? ['ev-x-0001'] : []);
  });
}

test('two undos after a sign-in reopen and then delete; a sign-in after the reopen closes it again', () => {
  const t = trip('ev-x-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T06:50:00.000Z');
  assert.deepEqual(ClassState.apply({ open: [t], pending: [back('ev-x-0001'), undo('ev-x-0001'), undo('ev-x-0001')] }), []);
  assert.deepEqual(ClassState.apply({ open: [t], pending: [back('ev-x-0001'), undo('ev-x-0001'), back('ev-x-0001')] }), []);
  assert.deepEqual(ids(ClassState.apply({ open: [t], pending: [back('ev-x-0001'), undo('ev-x-0001'), back('ev-x-0001'), undo('ev-x-0001')] })), ['ev-x-0001']);
});

test('a confirmed sign-in (gone from the script and the outbox) with an unsent undo comes back from recentClosed', () => {
  const t = trip('ev-x-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T06:50:00.000Z');
  const recentClosed = new Map([['ev-x-0001', t]]);
  assert.deepEqual(ClassState.apply({ open: [], pending: [undo('ev-x-0001')], recentClosed }), [t]);
  // ... and an undo of a deleted sign-out doesn't bring it back even when recentClosed has it
  assert.deepEqual(ClassState.apply({ open: [t], pending: [undo('ev-x-0001'), undo('ev-x-0001')], recentClosed }), []);
});

test('several students at once: each trip follows its own items, and the result stays sorted', () => {
  const open = [
    trip('ev-a-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T07:00:00.000Z'),
    trip('ev-o-0001', 'omar.haddad@school.test', 'Omar Haddad', '2026-12-15T06:40:00.000Z', OTHER, 'English 11, Period 5'),
  ];
  const pending = [
    out('ev-b-0001', 'ana.diaz@school.test', '2026-12-15T07:10:00.000Z'),
    back('ev-a-0001'),
    out('ev-c-0001', 'omar.haddad@school.test', '2026-12-15T06:55:00.000Z'),
    back('ev-o-0001', OTHER),
    undo('ev-o-0001', OTHER),
  ];
  const result = ClassState.apply({ open, pending, roster, recentClosed: new Map() });
  assert.deepEqual(ids(result), ['ev-o-0001', 'ev-c-0001', 'ev-b-0001']);
  assert.deepEqual(result.map(t => t.name), ['Omar Haddad', 'Omar Haddad', 'Ana Diaz']);
});

test("an undone sign-in stays out when a refresh already shows the script's reopen, before the undo is confirmed", () => {
  const t = trip('ev-x-0001', 'sam.lee@school.test', 'Sam Lee', '2026-12-15T06:50:00.000Z');
  const recentClosed = new Map([['ev-x-0001', t]]);
  // The script has reopened the trip (getClass shows it open) but the undo's answer hasn't arrived yet.
  assert.deepEqual(ids(ClassState.apply({ open: [t], pending: [reopen('ev-x-0001')], recentClosed })), ['ev-x-0001']);
  // Before the script has it: the sign-in confirmed, the reopen still waiting.
  assert.deepEqual(ClassState.apply({ open: [], pending: [reopen('ev-x-0001')], recentClosed }), [t]);
  // Both still waiting: closed, then reopened.
  assert.deepEqual(ids(ClassState.apply({ open: [t], pending: [back('ev-x-0001'), reopen('ev-x-0001')], recentClosed })), ['ev-x-0001']);
  // Undoing the sign-out after that (no reopen mark) still deletes it.
  assert.deepEqual(ClassState.apply({ open: [t], pending: [reopen('ev-x-0001'), undo('ev-x-0001')], recentClosed }), []);
  assert.deepEqual(ClassState.apply({ open: [t], pending: [back('ev-x-0001'), reopen('ev-x-0001'), undo('ev-x-0001')], recentClosed }), []);
  // Only a real true counts.
  assert.deepEqual(ClassState.apply({ open: [t], pending: [item('tripUndo', { classId: CLASS, eventId: 'ev-x-0001', reopen: 'yes' })] }), []);
});
