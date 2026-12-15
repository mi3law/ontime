// OnTimeBlocks: the school day's blocks (config.js's blocks) and which class to open when OnTime opens. A teacher
// gives each class its block at setup; opening OnTime then goes to the class meeting now, or, between classes, the
// next one of theirs today. Times are the device's own time of day, the same as the clock on the classroom wall.
// Works in the browser (window.OnTimeBlocks) and Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeBlocks = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
  const MAX_CODE = 10;   // the script keeps up to 10 (MAX_BLOCK in apps-script/Code.js)

  // A block code as the script keeps it: letters and digits only, in capitals ("c/d" is "CD"); '' if none or too long.
  function codeOf(v) {
    const code = String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, '');
    return code.length <= MAX_CODE ? code : '';
  }

  // '7:30' or '14:30' → minutes after midnight; anything else → NaN.
  function minutesOf(v) {
    const m = TIME_RE.exec(String(v == null ? '' : v).trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  }

  const clock = m => ((Math.floor(m / 60) + 11) % 12 + 1) + ':' + String(m % 60).padStart(2, '0');
  const half = m => (m < 720 ? 'am' : 'pm');

  // "7:30–9:00 am", "11:17 am–12:50 pm": the way the bell schedule is written. A time keeps its am or pm (a no-break
  // space), so a narrow box breaks the line only after the dash.
  function rangeLabel(start, end) {
    const NBSP = '\u00a0';
    return half(start) === half(end)
      ? clock(start) + '–' + clock(end) + NBSP + half(end)
      : clock(start) + NBSP + half(start) + '–' + clock(end) + NBSP + half(end);
  }

  // config.blocks → [{ code, start, end, label }] in the order they meet (start and end in minutes after midnight).
  // An entry without a code, with a time that isn't H:MM, ending before it starts, or repeating a code is left out.
  function blocksOf(list) {
    const seen = new Set();
    const blocks = [];
    for (const b of Array.isArray(list) ? list : []) {
      const code = codeOf(b && b.code);
      const start = minutesOf(b && b.start);
      const end = minutesOf(b && b.end);
      if (!code || seen.has(code) || !(start < end)) continue;
      seen.add(code);
      blocks.push({ code, start, end, label: rangeLabel(start, end) });
    }
    return blocks.sort((a, b) => a.start - b.start);
  }

  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });

  // The class to open at `now` (a Date): of the blocks not over yet today, the first with a class of the teacher's in
  // it. Two classes in that block: the one last used on this device, else the first by name. Null when there's none
  // (after their last class of the day, or no class has a block), and the page decides as it did before blocks.
  function classFor(classes, blocks, now, lastClassId) {
    const list = Array.isArray(classes) ? classes.filter(c => c && c.classId) : [];
    if (!list.length || !Array.isArray(blocks) || !now || typeof now.getTime !== 'function' || !Number.isFinite(now.getTime())) return null;
    const minute = now.getHours() * 60 + now.getMinutes();
    for (const b of blocks) {
      if (b.end <= minute) continue;
      const inBlock = list.filter(c => codeOf(c.block) === b.code);
      if (inBlock.length) return inBlock.find(c => c.classId === lastClassId) || inBlock.sort(byName)[0];
    }
    return null;
  }

  // The block a class is in, or null: for showing "CD · 9:07–10:40 am" beside it.
  function blockOf(cls, blocks) {
    const code = codeOf(cls && cls.block);
    return (code && Array.isArray(blocks) && blocks.find(b => b.code === code)) || null;
  }

  return {
    codeOf,
    minutesOf,
    rangeLabel,
    blocksOf,
    classFor,
    blockOf,
  };
});
