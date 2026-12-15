// OnTimeClassState: who is out right now, as the class page shows it. The script's last answer (its open trips) with
// the outbox's unsent taps on top, so a student just tapped never flickers back while the tap is still being sent.
// Pure: no page, no clock, no storage. Works in the browser (window.OnTimeClassState) and Node (the tests).
//
// The outbox items are walked in order with the same rules the script applies, one trip (event id) at a time:
//   tripOut  makes a trip, unless that event already exists or the student is already out of that class
//   tripIn   closes an open trip
//   tripUndo deletes an open trip, or reopens a closed one (from this walk, or from recentClosed: the trips the
//            teacher signed in during this visit, kept so an undone sign-in can come back with its first time out).
//            An undo marked `reopen` (the page undoing a sign-in) never deletes: when the trip is already open, the
//            script's answer shows the reopen it has done, so there's nothing left to do
//   tripUpdate changes nothing here (excused and comment don't show on the page)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeClassState = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const str = v => (v == null ? '' : String(v));
  const lower = v => str(v).trim().toLowerCase();

  // A Map, a plain object or nothing → a lookup function.
  function lookup(m) {
    if (!m) return () => undefined;
    if (typeof m.get === 'function') return k => m.get(k);
    return k => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : undefined);
  }

  const timeOf = t => {
    const ms = Date.parse(t.outAt);
    return Number.isFinite(ms) ? ms : Infinity;   // a trip with no readable time goes last rather than breaking the sort
  };

  // Longest out first; the same time by name, then event id, so the order never jumps between renders.
  function byOutAt(a, b) {
    const d = timeOf(a) - timeOf(b);
    if (d) return d < 0 ? -1 : 1;
    const n = str(a.name).localeCompare(str(b.name), undefined, { sensitivity: 'base' });
    if (n) return n;
    return str(a.eventId) < str(b.eventId) ? -1 : str(a.eventId) > str(b.eventId) ? 1 : 0;
  }

  // open: the script's open trips (this class and the teacher's others). pending: the outbox (api.pending()).
  // roster: [{ name, email }] to name trips the script hasn't confirmed yet. recentClosed: Map eventId → Trip.
  // classNames (optional): { classId: name } or a Map, for the className of an unconfirmed trip.
  function apply(input) {
    const o = input || {};
    const recent = lookup(o.recentClosed);
    const className = lookup(o.classNames);
    const names = new Map();
    for (const s of Array.isArray(o.roster) ? o.roster : []) {
      if (s && s.email) names.set(lower(s.email), str(s.name).trim());
    }

    const trips = new Map();    // eventId → trip, in the state the walk has reached
    const status = new Map();   // eventId → 'open' | 'closed' | 'gone'
    const known = new Map();    // eventId → the last trip seen for it, so an undone sign-in can reopen it

    for (const t of Array.isArray(o.open) ? o.open : []) {
      if (!t || !t.eventId || status.get(t.eventId) === 'open') continue;   // the same trip twice counts once
      const copy = Object.assign({}, t, { email: lower(t.email) });
      trips.set(t.eventId, copy);
      status.set(t.eventId, 'open');
      known.set(t.eventId, copy);
    }

    const isOutOf = (classId, email) => {
      for (const t of trips.values()) if (t.classId === classId && t.email === email) return true;
      return false;
    };
    const classNameFor = classId => {
      const n = className(classId);
      if (n) return str(n);
      for (const t of trips.values()) if (t.classId === classId && t.className) return t.className;
      return '';
    };
    const reopen = id => {
      const t = known.get(id) || recent(id);
      if (!t) return;
      const copy = Object.assign({}, t, { email: lower(t.email) });
      trips.set(id, copy);
      status.set(id, 'open');
      known.set(id, copy);
    };

    for (const item of Array.isArray(o.pending) ? o.pending : []) {
      const f = (item && item.fields) || {};
      const id = str(f.eventId);
      if (!id) continue;
      const now = status.get(id);
      if (item.action === 'tripOut') {
        if (now === 'open' || now === 'closed') continue;   // already made: the script returns the same trip
        const email = lower(f.email);
        const classId = str(f.classId);
        if (!email || isOutOf(classId, email)) continue;    // the script answers already-out for these
        const t = {
          eventId: id,
          classId,
          className: classNameFor(classId),
          name: names.get(email) || email.split('@')[0],
          email,
          outAt: str(f.at),
        };
        trips.set(id, t);
        status.set(id, 'open');
        known.set(id, t);
      } else if (item.action === 'tripIn') {
        if (now !== 'open') continue;
        trips.delete(id);
        status.set(id, 'closed');
      } else if (item.action === 'tripUndo') {
        if (now === 'open') {
          if (f.reopen === true) continue;
          trips.delete(id);
          status.set(id, 'gone');
        } else if (now === 'closed' || now === undefined) {
          reopen(id);
        }
      }
    }

    return Array.from(trips.values()).sort(byOutAt);
  }

  return { apply };
});
