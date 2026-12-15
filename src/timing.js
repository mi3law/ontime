// OnTimeTiming: the timing rules (PRD "Timing rules") and how times are shown. The script (resultFor_ in
// apps-script/Code.js) and the admin sheet's formulas use the same thresholds and the same edges: a trip is Late from
// exactly 7:00 and Very late from exactly 14:00 (test/parity.test.js checks the page and the script agree).
// Works in the browser (window.OnTimeTiming) and Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeTiming = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MINUTE = 60000;
  const DEFAULT_THRESHOLDS = Object.freeze({ lateMinutes: 7, veryLateMinutes: 14 });
  const LABELS = { out: 'Out', late: 'Late', 'very-late': 'Very late' };

  // The script reads Settings the same way: two positive numbers with very late after late, or else the defaults. The
  // pages normally get the thresholds from the script, so this only matters when they are missing.
  function thresholdsOf(t) {
    const late = t ? Number(t.lateMinutes) : NaN;
    const veryLate = t ? Number(t.veryLateMinutes) : NaN;
    if (Number.isFinite(late) && Number.isFinite(veryLate) && late > 0 && veryLate > late) {
      return { lateMinutes: late, veryLateMinutes: veryLate };
    }
    return { lateMinutes: DEFAULT_THRESHOLDS.lateMinutes, veryLateMinutes: DEFAULT_THRESHOLDS.veryLateMinutes };
  }

  const msOf = v => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  // While a student is out: 'out' (green), 'late' (orange) or 'very-late' (red). These are also the CSS class names.
  function statusFor(elapsedMs, thresholds) {
    const t = thresholdsOf(thresholds);
    const ms = msOf(elapsedMs);
    if (ms >= t.veryLateMinutes * MINUTE) return 'very-late';
    if (ms >= t.lateMinutes * MINUTE) return 'late';
    return 'out';
  }

  // When they're back: the Result written to the Log, exactly as the script writes it.
  function resultFor(elapsedMs, thresholds) {
    const t = thresholdsOf(thresholds);
    const ms = msOf(elapsedMs);
    if (ms >= t.veryLateMinutes * MINUTE) return 'Very late';
    if (ms >= t.lateMinutes * MINUTE) return 'Late';
    return 'On time';
  }

  // The word shown beside the colour, so colour is never the only signal.
  const statusLabel = status => LABELS[status] || LABELS.out;

  // A Result from the sheet or the script ('Out', 'On time', 'Late', 'Very late') -> its colour's status.
  function resultStatus(result) {
    if (result === 'Very late') return 'very-late';
    if (result === 'Late') return 'late';
    return 'out';
  }

  function timeOf(v) {
    if (v == null || v === '') return NaN;
    if (typeof v === 'number') return v;
    if (Object.prototype.toString.call(v) === '[object Date]') return v.getTime();
    return Date.parse(String(v));
  }

  // How long since outAt (an ISO time), never negative: a device clock a little behind the script's would otherwise
  // show a trip that hasn't started yet.
  function elapsedMs(outAtIso, nowMs) {
    const out = timeOf(outAtIso);
    const now = nowMs == null ? Date.now() : Number(nowMs);
    if (!Number.isFinite(out) || !Number.isFinite(now)) return 0;
    return Math.max(0, now - out);
  }

  const pad = n => (n < 10 ? '0' : '') + n;

  // The live timer: m:ss for the first hour, then h:mm:ss.
  function formatTimer(ms) {
    const s = Math.floor(Math.max(0, msOf(ms)) / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
  }

  // A duration in words, in whole minutes rounded down: "under a minute", "6 min", "1 h 05 min".
  function formatMinutes(ms) {
    const m = Math.floor(Math.max(0, msOf(ms)) / MINUTE);
    if (m < 1) return 'under a minute';
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h ' + pad(m % 60) + ' min';
  }

  // A time of day in the device's own style, such as "10:05 AM" or "10:05".
  function formatClock(iso) {
    const t = timeOf(iso);
    if (!Number.isFinite(t)) return '';
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  return {
    DEFAULT_THRESHOLDS,
    thresholdsOf,
    statusFor,
    resultFor,
    statusLabel,
    resultStatus,
    elapsedMs,
    formatTimer,
    formatMinutes,
    formatClock,
  };
});
