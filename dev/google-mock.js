// OnTimeGoogleMock: an in-memory stand-in for the Google services apps-script/Code.js calls (build contract §4.10), so
// the real script runs unchanged in the Node tests and, in demo mode, in the browser. Works in the browser
// (window.OnTimeGoogleMock) and Node. No dependencies: SHA-256, HMAC-SHA256, UTF-8 and base64 are plain JavaScript, so
// everything stays synchronous, like Apps Script.
//
// It copies Google where a mistake in the script would show: a range outside the sheet throws; a string starting
// with = becomes a formula; a leading ' makes text (and is dropped); text that looks like a number, date or time
// becomes one unless the cell is formatted as plain text (@); getValues() gives '' for formula cells (nothing is
// calculated) and Dates as Dates; getLastRow() counts any value or formula (a FALSE checkbox counts); deleteRow()
// shifts rows up, shrinks the sheet and fixes references in formulas, as Sheets does; open-ended ranges (A2:J, K:K)
// run to the last row; tab names are unique ignoring case; the TextFinder ignores case and matches part of a cell
// unless matchEntireCell(true); UrlFetchApp throws on HTTP errors unless muteHttpExceptions is set.
// Anything Code.js calls that isn't on the contract's list is simply missing here, so it fails loudly.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeGoogleMock = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const isDate = v => Object.prototype.toString.call(v) === '[object Date]';
  const pad = (n, w) => String(n).padStart(w || 2, '0');

  // ---------------------------------------------------------------------------------------------
  // Bytes: UTF-8, base64, SHA-256, HMAC-SHA256. Apps Script hands bytes around as signed Java bytes (-128..127).

  function utf8Encode(str) {
    const s = String(str);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } else c = 0xfffd;
      } else if (c >= 0xdc00 && c <= 0xdfff) c = 0xfffd;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  function utf8Decode(bytes) {
    const out = [];
    const n = bytes.length;
    let i = 0;
    while (i < n) {
      const b0 = bytes[i] & 0xff;
      let cp, need, min;
      if (b0 < 0x80) { out.push(String.fromCharCode(b0)); i++; continue; }
      if (b0 >= 0xc2 && b0 <= 0xdf) { cp = b0 & 0x1f; need = 1; min = 0x80; }
      else if (b0 >= 0xe0 && b0 <= 0xef) { cp = b0 & 0x0f; need = 2; min = 0x800; }
      else if (b0 >= 0xf0 && b0 <= 0xf4) { cp = b0 & 0x07; need = 3; min = 0x10000; }
      else { out.push('�'); i++; continue; }
      let j = 1;
      for (; j <= need; j++) {
        const b = i + j < n ? bytes[i + j] & 0xff : -1;
        if (b < 0 || (b & 0xc0) !== 0x80) break;
        cp = (cp << 6) | (b & 0x3f);
      }
      if (j <= need || cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) { out.push('�'); i += Math.max(1, j); continue; }
      out.push(String.fromCodePoint(cp));
      i += need + 1;
    }
    return out.join('');
  }

  const toSigned = bytes => Array.prototype.map.call(bytes, b => ((b & 0xff) > 127 ? (b & 0xff) - 256 : b & 0xff));
  const toUnsigned = bytes => Array.prototype.map.call(bytes, b => b & 0xff);
  const isBytes = v => Array.isArray(v) || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(v));
  const bytesOf = v => (isBytes(v) ? toUnsigned(v) : utf8Encode(v == null ? '' : String(v)));

  const B64_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  function base64Encode(bytes, alphabet, withPadding) {
    const a = alphabet || B64_STD;
    let out = '';
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      const n = ((bytes[i] & 0xff) << 16) | ((bytes[i + 1] & 0xff) << 8) | (bytes[i + 2] & 0xff);
      out += a[n >> 18] + a[(n >> 12) & 63] + a[(n >> 6) & 63] + a[n & 63];
    }
    const rest = bytes.length - i;
    if (rest === 1) {
      const n = (bytes[i] & 0xff) << 16;
      out += a[n >> 18] + a[(n >> 12) & 63] + (withPadding ? '==' : '');
    } else if (rest === 2) {
      const n = ((bytes[i] & 0xff) << 16) | ((bytes[i + 1] & 0xff) << 8);
      out += a[n >> 18] + a[(n >> 12) & 63] + a[(n >> 6) & 63] + (withPadding ? '=' : '');
    }
    return out;
  }

  // Padding is optional; any character outside the alphabet throws, as Utilities.base64DecodeWebSafe does.
  function base64Decode(text, alphabet) {
    const a = alphabet || B64_STD;
    const s = String(text).replace(/={1,2}$/, '');
    if (s.length % 4 === 1) throw new Error('Could not decode string.');
    const out = [];
    let buf = 0, bits = 0;
    for (let i = 0; i < s.length; i++) {
      const v = a.indexOf(s[i]);
      if (v < 0) throw new Error('Could not decode string.');
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xff); }
    }
    return out;
  }

  const SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  // SHA-256 of a byte array (0..255 or signed); returns 32 bytes 0..255.
  function sha256(input) {
    const n = input.length;
    const total = Math.ceil((n + 9) / 64) * 64;
    const m = new Uint8Array(total);
    for (let i = 0; i < n; i++) m[i] = input[i] & 0xff;
    m[n] = 0x80;
    const hi = Math.floor(n / 0x20000000), lo = (n * 8) >>> 0;
    m[total - 8] = (hi >>> 24) & 0xff; m[total - 7] = (hi >>> 16) & 0xff; m[total - 6] = (hi >>> 8) & 0xff; m[total - 5] = hi & 0xff;
    m[total - 4] = (lo >>> 24) & 0xff; m[total - 3] = (lo >>> 16) & 0xff; m[total - 2] = (lo >>> 8) & 0xff; m[total - 1] = lo & 0xff;
    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const w = new Int32Array(64);
    const rotr = (x, k) => (x >>> k) | (x << (32 - k));
    for (let off = 0; off < total; off += 64) {
      for (let t = 0; t < 16; t++) {
        const p = off + t * 4;
        w[t] = (m[p] << 24) | (m[p + 1] << 16) | (m[p + 2] << 8) | m[p + 3];
      }
      for (let t = 16; t < 64; t++) {
        const a = w[t - 15], b = w[t - 2];
        const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
        const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
      for (let t = 0; t < 64; t++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (k + S1 + ch + SHA_K[t] + w[t]) | 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
    }
    const out = [];
    for (const x of h) out.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
    return out;
  }

  function hmacSha256(keyBytes, messageBytes) {
    let key = toUnsigned(keyBytes);
    if (key.length > 64) key = sha256(key);
    const inner = new Array(64), outer = new Array(64);
    for (let i = 0; i < 64; i++) { const k = key[i] || 0; inner[i] = k ^ 0x36; outer[i] = k ^ 0x5c; }
    return sha256(outer.concat(sha256(inner.concat(toUnsigned(messageBytes)))));
  }

  // Random bytes: Web Crypto when there is one (browser, Node), else Math.random (fine for a stand-in).
  function randomBytes(n) {
    const a = new Uint8Array(n);
    const c = typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function' ? crypto : null;
    if (c) c.getRandomValues(a);
    else for (let i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256);
    return a;
  }
  function uuid() {
    const b = randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = Array.prototype.map.call(b, x => pad(x.toString(16))).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function randomId(len) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
    return Array.prototype.map.call(randomBytes(len), x => chars[x & 63]).join('');
  }

  // ---------------------------------------------------------------------------------------------
  // Time zones (Intl does the work, so this matches what the browser and Node know about each zone).

  const dtfCache = {};
  function partsIn(ms, tz) {
    let f = dtfCache[tz];
    if (!f) {
      f = dtfCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
    }
    const o = {};
    for (const part of f.formatToParts(new Date(ms))) if (part.type !== 'literal') o[part.type] = part.value;
    const y = Number(o.year), mo = Number(o.month), d = Number(o.day);
    return { y, mo, d, h: Number(o.hour) % 24, mi: Number(o.minute), s: Number(o.second), ms: ((ms % 1000) + 1000) % 1000, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() };
  }
  function offsetAt(ms, tz) {
    const p = partsIn(ms, tz);
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - (ms - p.ms);
  }
  // The instant a wall-clock time in tz stands for.
  function localToInstant(y, mo, d, h, mi, s, tz) {
    const guess = Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0);
    const first = guess - offsetAt(guess, tz);
    return guess - offsetAt(first, tz);
  }

  const DATE_PATTERNS = ['yyyy-MM-dd', 'HH:mm', 'yyyy-MM-dd HH:mm'];
  function formatDate(date, tz, pattern) {
    if (!isDate(date) || isNaN(date.getTime())) throw new Error('Invalid argument: date');
    if (DATE_PATTERNS.indexOf(pattern) < 0) {
      throw new Error(`The stand-in's Utilities.formatDate knows only ${DATE_PATTERNS.join(', ')}, not "${pattern}".`);
    }
    const p = partsIn(date.getTime(), String(tz));
    const day = `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}`, hm = `${pad(p.h)}:${pad(p.mi)}`;
    return pattern === 'yyyy-MM-dd' ? day : pattern === 'HH:mm' ? hm : `${day} ${hm}`;
  }

  // ---------------------------------------------------------------------------------------------
  // Cell values: what Sheets makes of text typed in, and how a cell shows.

  function validYmd(y, mo, d) {
    const t = new Date(Date.UTC(y, mo - 1, d));
    return mo >= 1 && mo <= 12 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
  }

  // Text that Sheets turns into a number, boolean, date or time (en-US style); anything else stays text.
  function parseTyped(s, tz) {
    const t = s.trim();
    if (t === '') return s;
    if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true';
    if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return Number(t);
    let m = /^([-+]?(?:\d+\.?\d*|\.\d+))\s*%$/.exec(t);
    if (m) return Number(m[1]) / 100;
    const time = (h, mi, sec, ampm) => {
      let hh = Number(h);
      if (ampm) {
        if (hh < 1 || hh > 12) return null;
        hh = (hh % 12) + (/^p/i.test(ampm) ? 12 : 0);
      }
      if (hh > 23 || Number(mi) > 59 || Number(sec || 0) > 59) return null;
      return [hh, Number(mi), Number(sec || 0)];
    };
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
    if (m && validYmd(+m[1], +m[2], +m[3])) {
      const tm = m[4] ? time(m[4], m[5], m[6]) : [0, 0, 0];
      if (tm) return new Date(localToInstant(+m[1], +m[2], +m[3], tm[0], tm[1], tm[2], tz));
    }
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
    if (m && validYmd(+m[3], +m[1], +m[2])) {
      const tm = m[4] ? time(m[4], m[5], m[6]) : [0, 0, 0];
      if (tm) return new Date(localToInstant(+m[3], +m[1], +m[2], tm[0], tm[1], tm[2], tz));
    }
    m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(t);
    if (m) {
      const tm = time(m[1], m[2], m[3], m[4]);
      // Sheets keeps a time of day as that time on 30 Dec 1899.
      if (tm) return new Date(localToInstant(1899, 12, 30, tm[0], tm[1], tm[2], tz));
    }
    return s;
  }

  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // A Sheets date pattern ('ddd, d mmm yyyy h:mm am/pm' and the like), best effort.
  function formatSheetDate(date, pattern, tz) {
    const p = partsIn(date.getTime(), tz);
    const tokens = [];
    let i = 0;
    while (i < pattern.length) {
      const ch = pattern[i];
      if (ch === '"') {
        const j = pattern.indexOf('"', i + 1);
        tokens.push({ lit: pattern.slice(i + 1, j < 0 ? pattern.length : j) });
        i = j < 0 ? pattern.length : j + 1;
        continue;
      }
      if (ch === '\\') { tokens.push({ lit: pattern[i + 1] || '' }); i += 2; continue; }
      const m = /^(am\/pm|a\/p|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s)/i.exec(pattern.slice(i));
      if (m) { tokens.push({ tok: m[1].toLowerCase() }); i += m[1].length; continue; }
      tokens.push({ lit: ch });
      i++;
    }
    const toks = tokens.filter(x => x.tok);
    toks.forEach((x, k) => {
      if (x.tok !== 'm' && x.tok !== 'mm') return;
      const prev = toks[k - 1], next = toks[k + 1];
      if ((prev && prev.tok[0] === 'h') || (next && next.tok[0] === 's')) x.tok = x.tok === 'm' ? 'min' : 'mmin';
    });
    const twelve = toks.some(x => x.tok === 'am/pm' || x.tok === 'a/p');
    const h12 = p.h % 12 || 12;
    return tokens.map(x => {
      if (!x.tok) return x.lit;
      switch (x.tok) {
        case 'yyyy': return pad(p.y, 4);
        case 'yy': return pad(p.y % 100);
        case 'mmmm': return MONTHS[p.mo - 1];
        case 'mmm': return MONTHS[p.mo - 1].slice(0, 3);
        case 'mm': return pad(p.mo);
        case 'm': return String(p.mo);
        case 'dddd': return WEEKDAYS[p.wd];
        case 'ddd': return WEEKDAYS[p.wd].slice(0, 3);
        case 'dd': return pad(p.d);
        case 'd': return String(p.d);
        case 'hh': return pad(twelve ? h12 : p.h);
        case 'h': return String(twelve ? h12 : p.h);
        case 'mmin': return pad(p.mi);
        case 'min': return String(p.mi);
        case 'ss': return pad(p.s);
        case 's': return String(p.s);
        case 'am/pm': return p.h < 12 ? 'AM' : 'PM';
        case 'a/p': return p.h < 12 ? 'A' : 'P';
        default: return '';
      }
    }).join('');
  }

  function displayOf(cell, numberFormat, tz) {
    if (!cell || cell.f) return '';
    const v = cell.v;
    if (v === undefined || v === null || v === '') return '';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'number') {
      if (numberFormat === '0%') return `${Math.round(v * 100)}%`;
      if (numberFormat === '0.0%') return `${(v * 100).toFixed(1)}%`;
      if (numberFormat === '0.0') return v.toFixed(1);
      if (numberFormat === '0.00') return v.toFixed(2);
      if (numberFormat === '0') return String(Math.round(v));
      return String(v);
    }
    if (isDate(v)) {
      if (numberFormat && numberFormat !== '@' && /[dmyhs]/i.test(numberFormat)) return formatSheetDate(v, numberFormat, tz);
      const p = partsIn(v.getTime(), tz);
      if (p.y === 1899 && p.mo === 12 && p.d === 30) return formatSheetDate(v, 'h:mm:ss', tz);
      if (p.h === 0 && p.mi === 0 && p.s === 0) return formatSheetDate(v, 'm/d/yyyy', tz);
      return formatSheetDate(v, 'm/d/yyyy h:mm:ss', tz);
    }
    return String(v);
  }

  // ---------------------------------------------------------------------------------------------
  // A1 notation, and the references inside formulas (moved when rows are deleted or inserted, as Sheets does).

  function colNum(letters) {
    let n = 0;
    for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n;
  }
  function colName(n) {
    let s = '';
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  const a1Cell = (r, c) => colName(c) + r;
  const a1Of = q => (q.r1 === q.r2 && q.c1 === q.c2 ? a1Cell(q.r1, q.c1) : `${a1Cell(q.r1, q.c1)}:${a1Cell(q.r2, q.c2)}`);

  const NOT_FOUND = 'Range not found';
  const OUTSIDE = 'The coordinates of the range are outside the dimensions of the sheet.';

  function parseA1(text, maxRows, maxCols) {
    const s = String(text == null ? '' : text).trim();
    if (!s || s.indexOf('!') >= 0) throw new Error(NOT_FOUND);
    const bits = s.split(':');
    if (bits.length > 2) throw new Error(NOT_FOUND);
    const ends = bits.map(b => {
      const m = /^\$?([A-Za-z]{1,3})?\$?(\d+)?$/.exec(b);
      if (!m || (!m[1] && !m[2])) throw new Error(NOT_FOUND);
      return { c: m[1] ? colNum(m[1]) : null, r: m[2] ? Number(m[2]) : null };
    });
    const [a, b] = ends;
    let q;
    if (!b) {
      if (a.c === null || a.r === null) throw new Error(NOT_FOUND);
      q = { r1: a.r, c1: a.c, r2: a.r, c2: a.c };
    } else if (a.c !== null && a.r !== null && b.c !== null && b.r !== null) q = { r1: a.r, c1: a.c, r2: b.r, c2: b.c };
    else if (a.c !== null && a.r !== null && b.c !== null) q = { r1: a.r, c1: a.c, r2: maxRows, c2: b.c };   // A2:J
    else if (a.c !== null && a.r === null && b.c !== null && b.r === null) q = { r1: 1, c1: a.c, r2: maxRows, c2: b.c };   // K:K
    else if (a.c === null && b.c === null) q = { r1: a.r, c1: 1, r2: b.r, c2: maxCols };   // 2:2
    else throw new Error(NOT_FOUND);
    if (q.r1 > q.r2) { const t = q.r1; q.r1 = q.r2; q.r2 = t; }
    if (q.c1 > q.c2) { const t = q.c1; q.c1 = q.c2; q.c2 = t; }
    if (q.r1 < 1 || q.c1 < 1) throw new Error(NOT_FOUND);
    return q;
  }

  const IDENT = /[A-Za-z0-9_.]/;
  const REF_BODY = /(\$?)([A-Z]{1,3})?(\$?)(\d+)?(?::(\$?)([A-Z]{1,3})?(\$?)(\d+)?)?/y;
  const SHEET_PREFIX = /([A-Za-z_][A-Za-z0-9_]*)!/y;

  // Reads one reference (cell, box, A2:J, K:K, 2:2) at position i, or null.
  function refBodyAt(s, i) {
    REF_BODY.lastIndex = i;
    const m = REF_BODY.exec(s);
    if (!m || m[0] === '') return null;
    const a = { colAbs: m[1] === '$', col: m[2] || null, rowAbs: m[3] === '$', row: m[4] ? Number(m[4]) : null };
    let b = m[5] !== undefined || m[6] !== undefined || m[7] !== undefined || m[8] !== undefined
      ? { colAbs: m[5] === '$', col: m[6] || null, rowAbs: m[7] === '$', row: m[8] ? Number(m[8]) : null } : null;
    let end = i + m[0].length;
    if (b && !b.col && !b.row) { b = null; end = s.indexOf(':', i); }
    if ((a.colAbs && !a.col) || (a.rowAbs && !a.row)) return null;
    let shape;
    if (!b) shape = a.col && a.row ? 'cell' : null;
    else if (a.col && a.row && b.col && b.row) shape = 'box';
    else if (a.col && a.row && b.col && !b.row) shape = 'open';
    else if (a.col && !a.row && b.col && !b.row) shape = 'cols';
    else if (!a.col && a.row && !b.col && b.row) shape = 'rows';
    if (!shape) return null;
    const next = s[end] || '';
    if (IDENT.test(next) || next === '(' || next === '$') return null;
    return { shape, a, b, end };
  }

  // Calls fn(ref) for every reference outside string literals; fn returns replacement text or null to keep it.
  function mapRefs(formula, fn) {
    const s = String(formula);
    let out = '';
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') {
        let j = i + 1;
        while (j < s.length) { if (s[j] === '"') { if (s[j + 1] === '"') { j += 2; continue; } break; } j++; }
        out += s.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      const prev = i > 0 ? s[i - 1] : '';
      if (ch === "'") {
        let j = i + 1;
        while (j < s.length) { if (s[j] === "'") { if (s[j + 1] === "'") { j += 2; continue; } break; } j++; }
        const sheet = s.slice(i + 1, j).replace(/''/g, "'");
        const body = s[j + 1] === '!' ? refBodyAt(s, j + 2) : null;
        if (body) {
          const rep = fn(Object.assign({ sheet, prefix: s.slice(i, j + 2) }, body));
          out += rep == null ? s.slice(i, body.end) : rep;
          i = body.end;
        } else { out += s.slice(i, j + 1); i = j + 1; }
        continue;
      }
      if (prev && (IDENT.test(prev) || prev === '$')) { out += ch; i++; continue; }
      SHEET_PREFIX.lastIndex = i;
      const pm = /[A-Za-z_]/.test(ch) ? SHEET_PREFIX.exec(s) : null;
      if (pm) {
        const body = refBodyAt(s, i + pm[0].length);
        if (body) {
          const rep = fn(Object.assign({ sheet: pm[1], prefix: pm[0] }, body));
          out += rep == null ? s.slice(i, body.end) : rep;
          i = body.end;
          continue;
        }
      }
      const body = refBodyAt(s, i);
      if (body) {
        const rep = fn(Object.assign({ sheet: null, prefix: '' }, body));
        out += rep == null ? s.slice(i, body.end) : rep;
        i = body.end;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  const endText = e => (e.col ? (e.colAbs ? '$' : '') + e.col : '') + (e.row ? (e.rowAbs ? '$' : '') + e.row : '');
  const refText = ref => ref.prefix + endText(ref.a) + (ref.b ? ':' + endText(ref.b) : '');
  const copyRef = ref => Object.assign({}, ref, { a: Object.assign({}, ref.a), b: ref.b ? Object.assign({}, ref.b) : null });

  // Row r of sheetName was deleted: references below it move up, a reference to that row alone becomes #REF!.
  function formulaAfterDelete(f, sheetName, hostName, r) {
    return mapRefs(f, ref => {
      if ((ref.sheet === null ? hostName : ref.sheet).toLowerCase() !== sheetName.toLowerCase()) return null;
      const x = copyRef(ref);
      if (x.shape === 'cell') {
        if (x.a.row === r) return '#REF!';
        if (x.a.row < r) return null;
        x.a.row -= 1;
      } else if (x.shape === 'box' || x.shape === 'rows') {
        if (x.b.row < r) return null;
        if (x.a.row > r) { x.a.row -= 1; x.b.row -= 1; } else if (x.a.row === x.b.row) return '#REF!'; else x.b.row -= 1;
      } else if (x.shape === 'open') {
        if (x.a.row <= r) return null;
        x.a.row -= 1;
      } else return null;
      return refText(x);
    });
  }
  function formulaAfterInsert(f, sheetName, hostName, after, n) {
    return mapRefs(f, ref => {
      if ((ref.sheet === null ? hostName : ref.sheet).toLowerCase() !== sheetName.toLowerCase()) return null;
      const x = copyRef(ref);
      if (x.shape === 'cell') { if (x.a.row <= after) return null; x.a.row += n; }
      else if (x.shape === 'box' || x.shape === 'rows') {
        if (x.a.row > after) { x.a.row += n; x.b.row += n; } else if (x.b.row > after) x.b.row += n; else return null;
      } else if (x.shape === 'open') { if (x.a.row <= after) return null; x.a.row += n; }
      else return null;
      return refText(x);
    });
  }
  // setFormula on a block: each cell gets the formula with its relative references moved, as fill-down does.
  function formulaShifted(f, dr, dc) {
    if (!dr && !dc) return f;
    return mapRefs(f, ref => {
      const x = copyRef(ref);
      for (const e of [x.a, x.b]) {
        if (!e) continue;
        if (e.row && !e.rowAbs) { e.row += dr; if (e.row < 1) return '#REF!'; }
        if (e.col && !e.colAbs) { const c = colNum(e.col) + dc; if (c < 1) return '#REF!'; e.col = colName(c); }
      }
      return refText(x);
    });
  }

  // A stored block {r1, c1, r2, c2} after deleting row r (null when nothing is left), or inserting n rows after row a.
  function boxAfterDelete(q, r) {
    if (q.r2 < r) return q;
    if (q.r1 > r) return Object.assign({}, q, { r1: q.r1 - 1, r2: q.r2 - 1 });
    if (q.r1 === q.r2) return null;
    return Object.assign({}, q, { r2: q.r2 - 1 });
  }
  function boxAfterInsert(q, a, n) {
    if (q.r1 > a) return Object.assign({}, q, { r1: q.r1 + n, r2: q.r2 + n });
    if (q.r2 >= a) return Object.assign({}, q, { r2: q.r2 + n });
    return q;
  }

  // ---------------------------------------------------------------------------------------------
  // The stand-in.

  const NO_ITEM = 'No item with the given ID could be found. Possibly because you have not edited this item or you do not have permission to access it.';
  const NO_SPREADSHEET = 'Unexpected error while getting the method or property openById on object SpreadsheetApp.';
  const NEW_SHEET_TZ = 'America/New_York';   // a new spreadsheet's own time zone, until the script sets it
  const FORMAT_KEYS = ['numberFormat', 'fontWeight', 'fontSize', 'fontColor', 'background', 'wrap', 'horizontalAlignment'];
  const RECALC = { ON_CHANGE: 'ON_CHANGE', MINUTE: 'MINUTE', HOUR: 'HOUR' };
  const AUTH_MODES = { NONE: 'NONE', CUSTOM_FUNCTION: 'CUSTOM_FUNCTION', LIMITED: 'LIMITED', FULL: 'FULL' };
  const EVERY_HOURS = [1, 2, 4, 6, 8, 12];

  const sheetUrl = id => `https://docs.google.com/spreadsheets/d/${id}/edit`;
  const folderUrl = id => `https://drive.google.com/drive/folders/${id}`;
  const colour = c => (c == null ? null : String(c).toLowerCase());
  const emptyCell = c => !c || (!c.f && (c.v === undefined || c.v === null || c.v === ''));
  const signature = (owner, method, args) => `The parameters (${Array.prototype.map.call(args, a => (a === null ? 'null' : Array.isArray(a) ? 'number[]' : typeof a)).join(',')}) don't match the method signature for ${owner}.${method}.`;

  function emptyState() { return { v: 1, seq: 0, props: {}, triggers: [], items: {} }; }

  function create(options) {
    const opts = options || {};
    const TZ = opts.timeZone || 'Asia/Kuwait';
    const OWNER = String(opts.ownerEmail || 'owner@demo.school').trim();
    const clientId = opts.clientId;
    const customTokeninfo = typeof opts.tokeninfo === 'function' ? opts.tokeninfo : null;
    let clock = typeof opts.now === 'function' ? opts.now : () => Date.now();
    let state = emptyState();
    let lockAvailable = true, lockHeld = false, shareFails = null;

    // Wrappers hand out plain objects; these maps find the stand-in's own data behind them.
    const RANGES = new WeakMap(), FOLDERS = new WeakMap(), RULES = new WeakMap(), TRIGGERS = new WeakMap();

    // --- spreadsheet model -----------------------------------------------------------------------

    function newSheetModel(name, id) {
      return { id, name, maxRows: 1000, maxCols: 26, rows: [], ops: [], cfr: [], frozenRows: 0, protection: null, tabColor: null, widths: {}, hiddenCols: [] };
    }
    function nextSheetId() { state.seq += 1; return 100000000 + ((state.seq * 2654435761) % 1900000000); }
    function newBook(name) {
      const id = '1' + randomId(43);
      state.seq += 1;
      const b = { id, kind: 'spreadsheet', name: String(name), parent: null, shares: [], tz: NEW_SHEET_TZ, recalc: 'ON_CHANGE', sheets: [newSheetModel('Sheet1', 0)] };
      state.items[id] = b;
      return b;
    }
    function newFolder(name, parent) {
      const id = '1' + randomId(32);
      state.seq += 1;
      const f = { id, kind: 'folder', name: String(name), parent: parent || null, shares: [] };
      state.items[id] = f;
      return f;
    }
    const findSheet = (b, name) => b.sheets.find(sh => sh.name.toLowerCase() === String(name).toLowerCase()) || null;
    function checkSheetName(b, name, self) {
      if (!name.trim()) throw new Error('Sheet names can\'t be blank.');
      if (name.length > 100) throw new Error('Sheet names can have at most 100 characters.');
      const other = findSheet(b, name);
      if (other && other !== self) throw new Error(`A sheet with the name "${name}" already exists. Please enter another name.`);
    }

    const cellAt = (sh, r, c) => (sh.rows[r - 1] && sh.rows[r - 1][c - 1]) || null;
    function ensureCell(sh, r, c) {
      const row = sh.rows[r - 1] || (sh.rows[r - 1] = []);
      return row[c - 1] || (row[c - 1] = {});
    }
    function formatAt(sh, r, c, key) {
      for (let i = sh.ops.length - 1; i >= 0; i--) {
        const op = sh.ops[i];
        if (op.k === key && r >= op.r1 && r <= op.r2 && c >= op.c1 && c <= op.c2) return op.v;
      }
      return null;
    }
    function lastRow(sh) {
      for (let i = sh.rows.length - 1; i >= 0; i--) if (sh.rows[i] && sh.rows[i].some(c => !emptyCell(c))) return i + 1;
      return 0;
    }
    function lastCol(sh) {
      let n = 0;
      for (const row of sh.rows) {
        if (!row) continue;
        for (let j = row.length - 1; j >= n; j--) if (!emptyCell(row[j])) { n = j + 1; break; }
      }
      return n;
    }

    function readValue(cell) {
      if (!cell || cell.f) return '';
      const v = cell.v;
      if (v === undefined || v === null) return '';
      return isDate(v) ? new Date(v.getTime()) : v;
    }

    // One cell written the way setValue/setValues/appendRow write it.
    function writeValue(b, sh, r, c, v) {
      let stored, formula = null;
      if (v === undefined || v === null || v === '') stored = '';
      else if (typeof v === 'string') {
        const text = formatAt(sh, r, c, 'numberFormat') === '@';
        if (v[0] === '=' && !text) formula = v;
        else if (v[0] === "'") stored = v.slice(1);
        else stored = text ? v : parseTyped(v, b.tz);
      } else if (typeof v === 'number') {
        if (!isFinite(v)) throw new Error(`The stand-in won't write ${v} into a cell (row ${r}, column ${c}).`);
        stored = v;
      } else if (typeof v === 'boolean') stored = v;
      else if (isDate(v)) {
        if (isNaN(v.getTime())) throw new Error(`The stand-in won't write an invalid Date into a cell (row ${r}, column ${c}).`);
        stored = new Date(v.getTime());
      } else throw new Error(`Cannot convert ${Object.prototype.toString.call(v)} to a cell value (row ${r}, column ${c}).`);
      if (formula === null && stored === '' && !cellAt(sh, r, c)) return;
      const cell = ensureCell(sh, r, c);
      delete cell.v; delete cell.f;
      if (formula !== null) cell.f = formula; else if (stored !== '') cell.v = stored;
    }
    function writeFormula(b, sh, r, c, f) {
      if (f === undefined || f === null || f === '') { const cell = cellAt(sh, r, c); if (cell) { delete cell.v; delete cell.f; } return; }
      const s = String(f);
      if (s[0] !== '=') { writeValue(b, sh, r, c, s); return; }
      const cell = ensureCell(sh, r, c);
      delete cell.v;
      cell.f = s;
    }
    function addFormat(sh, q, key, value) {
      // A newer format over the same cells replaces older ones, so formats set on every request don't pile up.
      sh.ops = sh.ops.filter(op => !(op.k === key && op.r1 >= q.r1 && op.r2 <= q.r2 && op.c1 >= q.c1 && op.c2 <= q.c2));
      sh.ops.push({ r1: q.r1, c1: q.c1, r2: q.r2, c2: q.c2, k: key, v: value });
    }
    function eachFormula(b, fn) {
      for (const host of b.sheets) for (const row of host.rows) if (row) for (const cell of row) if (cell && cell.f) cell.f = fn(cell.f, host.name);
    }
    function insertRows(b, sh, after, n) {
      sh.rows.splice(after, 0, ...new Array(n));
      sh.maxRows += n;
      sh.ops = sh.ops.map(op => boxAfterInsert(op, after, n));
      sh.cfr.forEach(rule => { rule.ranges = rule.ranges.map(q => boxAfterInsert(q, after, n)); });
      eachFormula(b, (f, host) => formulaAfterInsert(f, sh.name, host, after, n));
    }

    function bounds(sh, q) {
      if (q.r2 > sh.maxRows || q.c2 > sh.maxCols) throw new Error(OUTSIDE);
      return q;
    }
    function resolveRange(sh, args) {
      if (args.length === 1 && typeof args[0] === 'string') return bounds(sh, parseA1(args[0], sh.maxRows, sh.maxCols));
      if (args.length < 2 || args.length > 4) throw new Error(signature('SpreadsheetApp.Sheet', 'getRange', args));
      const [row, col] = args;
      const nr = args.length > 2 && args[2] !== undefined ? args[2] : 1;
      const nc = args.length > 3 && args[3] !== undefined ? args[3] : 1;
      if (![row, col, nr, nc].every(Number.isInteger)) throw new Error(signature('SpreadsheetApp.Sheet', 'getRange', args));
      if (row < 1) throw new Error('The starting row of the range is too small.');
      if (col < 1) throw new Error('The starting column of the range is too small.');
      if (nr < 1) throw new Error('The number of rows in the range must be at least 1.');
      if (nc < 1) throw new Error('The number of columns in the range must be at least 1.');
      return bounds(sh, { r1: row, c1: col, r2: row + nr - 1, c2: col + nc - 1 });
    }
    function check2D(v, nr, nc, method) {
      if (!Array.isArray(v) || !v.every(Array.isArray)) throw new Error(signature('SpreadsheetApp.Range', method, [v]));
      if (v.length !== nr) throw new Error(`The number of rows in the data does not match the number of rows in the range. The data has ${v.length} but the range has ${nr}.`);
      for (const row of v) if (row.length !== nc) throw new Error(`The number of columns in the data does not match the number of columns in the range. The data has ${row.length} but the range has ${nc}.`);
    }

    function textFinder(b, sh, q, text) {
      if (text === undefined || text === null || String(text) === '') throw new Error('Invalid argument: findText');
      const needle = String(text).toLowerCase();
      let entire = false, hits = null, pos = -1;
      const search = () => {
        const out = [];
        const r2 = Math.min(q.r2, sh.rows.length);
        for (let r = q.r1; r <= r2; r++) {
          const row = sh.rows[r - 1];
          if (!row) continue;
          for (let c = q.c1; c <= Math.min(q.c2, row.length); c++) {
            const shown = displayOf(row[c - 1], formatAt(sh, r, c, 'numberFormat'), b.tz).toLowerCase();
            if (entire ? shown === needle : shown.indexOf(needle) >= 0) out.push([r, c]);
          }
        }
        return out;
      };
      const api = {
        matchEntireCell(on) { entire = !!on; hits = null; return api; },
        findNext() {
          if (!hits) { hits = search(); pos = -1; }
          pos += 1;
          return pos < hits.length ? rangeApi(b, sh, { r1: hits[pos][0], c1: hits[pos][1], r2: hits[pos][0], c2: hits[pos][1] }) : null;
        },
        findAll: () => search().map(([r, c]) => rangeApi(b, sh, { r1: r, c1: c, r2: r, c2: c })),
      };
      return api;
    }

    // --- wrappers --------------------------------------------------------------------------------

    function rangeApi(b, sh, q) {
      const nr = q.r2 - q.r1 + 1, nc = q.c2 - q.c1 + 1;
      const each = fn => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) fn(q.r1 + i, q.c1 + j, i, j); };
      const block = fn => {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = sh.rows[q.r1 - 1 + i];
          const line = new Array(nc);
          for (let j = 0; j < nc; j++) line[j] = fn(row ? row[q.c1 - 1 + j] || null : null);
          out.push(line);
        }
        return out;
      };
      const fmt = (key, value) => { addFormat(sh, q, key, value); return api; };
      const api = {
        getRow: () => q.r1,
        getColumn: () => q.c1,
        getNumRows: () => nr,
        getNumColumns: () => nc,
        getA1Notation: () => a1Of(q),
        getSheet: () => sheetApi(b, sh),
        getValues: () => block(readValue),
        getValue: () => readValue(cellAt(sh, q.r1, q.c1)),
        getDisplayValue: () => displayOf(cellAt(sh, q.r1, q.c1), formatAt(sh, q.r1, q.c1, 'numberFormat'), b.tz),
        getFormulas: () => block(cell => (cell && cell.f) || ''),
        getFormula: () => { const cell = cellAt(sh, q.r1, q.c1); return (cell && cell.f) || ''; },
        setValues(v) { check2D(v, nr, nc, 'setValues'); each((r, c, i, j) => writeValue(b, sh, r, c, v[i][j])); return api; },
        setValue(v) { each((r, c) => writeValue(b, sh, r, c, v)); return api; },
        setFormula(f) { each((r, c, i, j) => writeFormula(b, sh, r, c, f == null ? f : formulaShifted(String(f), i, j))); return api; },
        setFormulas(f) { check2D(f, nr, nc, 'setFormulas'); each((r, c, i, j) => writeFormula(b, sh, r, c, f[i][j])); return api; },
        setNumberFormat: f => fmt('numberFormat', String(f)),
        setNumberFormats(f) {
          check2D(f, nr, nc, 'setNumberFormats');
          each((r, c, i, j) => addFormat(sh, { r1: r, c1: c, r2: r, c2: c }, 'numberFormat', String(f[i][j])));
          return api;
        },
        setFontWeight: w => fmt('fontWeight', w == null ? null : String(w)),
        setFontSize: n => fmt('fontSize', Number(n)),
        setFontColor: c => fmt('fontColor', colour(c)),
        setBackground: c => fmt('background', colour(c)),
        setWrap: on => fmt('wrap', !!on),
        setHorizontalAlignment: a => fmt('horizontalAlignment', a == null ? null : String(a)),
        insertCheckboxes() {
          each((r, c) => { const cell = ensureCell(sh, r, c); cell.cb = true; if (emptyCell(cell)) { delete cell.f; cell.v = false; } });
          return api;
        },
        clearContent() { each((r, c) => { const cell = cellAt(sh, r, c); if (cell) { delete cell.v; delete cell.f; } }); return api; },
        createTextFinder: text => textFinder(b, sh, q, text),
      };
      RANGES.set(api, { sh, q });
      return api;
    }

    function sheetApi(b, sh) {
      const api = {
        getName: () => sh.name,
        setName(name) { const n = String(name); checkSheetName(b, n, sh); sh.name = n; return api; },
        getSheetId: () => sh.id,
        getIndex: () => b.sheets.indexOf(sh) + 1,
        getRange(...args) { return rangeApi(b, sh, resolveRange(sh, args)); },
        getDataRange: () => rangeApi(b, sh, { r1: 1, c1: 1, r2: Math.max(1, lastRow(sh)), c2: Math.max(1, lastCol(sh)) }),
        getLastRow: () => lastRow(sh),
        getLastColumn: () => lastCol(sh),
        getMaxRows: () => sh.maxRows,
        getMaxColumns: () => sh.maxCols,
        appendRow(values) {
          if (!Array.isArray(values)) throw new Error(signature('SpreadsheetApp.Sheet', 'appendRow', [values]));
          const r = lastRow(sh) + 1;
          if (r > sh.maxRows) insertRows(b, sh, sh.maxRows, r - sh.maxRows);
          if (values.length > sh.maxCols) sh.maxCols = values.length;
          values.forEach((v, j) => writeValue(b, sh, r, j + 1, v));
          return api;
        },
        deleteRow(r) {
          if (!Number.isInteger(r)) throw new Error(signature('SpreadsheetApp.Sheet', 'deleteRow', [r]));
          if (r < 1 || r > sh.maxRows) throw new Error('Those rows are out of bounds.');
          if (sh.maxRows - 1 <= sh.frozenRows) throw new Error('Sorry, it is not possible to delete all non-frozen rows.');
          sh.rows.splice(r - 1, 1);
          sh.maxRows -= 1;
          sh.ops = sh.ops.map(op => boxAfterDelete(op, r)).filter(Boolean);
          sh.cfr.forEach(rule => { rule.ranges = rule.ranges.map(q => boxAfterDelete(q, r)).filter(Boolean); });
          eachFormula(b, (f, host) => formulaAfterDelete(f, sh.name, host, r));
          return api;
        },
        insertRowsAfter(after, n) {
          if (!Number.isInteger(after) || !Number.isInteger(n)) throw new Error(signature('SpreadsheetApp.Sheet', 'insertRowsAfter', [after, n]));
          if (after < 1 || after > sh.maxRows) throw new Error('Those rows are out of bounds.');
          if (n < 1) throw new Error('The number of rows to insert must be at least 1.');
          insertRows(b, sh, after, n);
          return api;
        },
        setFrozenRows(n) {
          if (!Number.isInteger(n) || n < 0 || n > sh.maxRows) throw new Error('Invalid argument: rows');
          sh.frozenRows = n;
        },
        setColumnWidth(col, px) { sh.widths[col] = Number(px); return api; },
        setColumnWidths(col, n, px) { for (let i = 0; i < n; i++) sh.widths[col + i] = Number(px); return api; },
        hideColumns(col, n) {
          for (let i = 0; i < (n === undefined ? 1 : n); i++) if (sh.hiddenCols.indexOf(col + i) < 0) sh.hiddenCols.push(col + i);
        },
        setTabColor(c) { sh.tabColor = colour(c); return api; },
        createTextFinder: text => textFinder(b, sh, { r1: 1, c1: 1, r2: sh.maxRows, c2: sh.maxCols }, text),
        setConditionalFormatRules(rules) {
          if (!Array.isArray(rules)) throw new Error(signature('SpreadsheetApp.Sheet', 'setConditionalFormatRules', [rules]));
          // Array.from, not rules.map: the caller's array may come from another realm, and map would make more of those.
          sh.cfr = Array.from(rules, rule => {
            const d = RULES.get(rule);
            if (!d) throw new Error('Invalid argument: rules');
            if (d.ranges.some(x => x.sh !== sh)) throw new Error('The conditional format rule cannot reference a different sheet.');
            return { formula: d.formula, bg: d.bg, fc: d.fc, ranges: Array.from(d.ranges, x => Object.assign({}, x.q)) };
          });
        },
        getConditionalFormatRules: () => sh.cfr.map(d => ruleApi({ formula: d.formula, bg: d.bg, fc: d.fc, ranges: d.ranges.map(q => ({ sh, q: Object.assign({}, q) })) })),
        protect() {
          const p = sh.protection || (sh.protection = { warningOnly: false, description: '' });
          const prot = {
            setWarningOnly(on) { p.warningOnly = !!on; return prot; },
            setDescription(text) { p.description = String(text); return prot; },
          };
          return prot;
        },
        clear() { sh.rows.forEach(row => row && row.forEach(cell => { if (cell) { delete cell.v; delete cell.f; } })); sh.ops = []; return api; },
        clearContents() { sh.rows.forEach(row => row && row.forEach(cell => { if (cell) { delete cell.v; delete cell.f; } })); return api; },
      };
      return api;
    }

    function ruleApi(d) {
      const rule = {};
      RULES.set(rule, d);
      return rule;
    }

    function bookApi(b) {
      const api = {
        getId: () => b.id,
        getUrl: () => sheetUrl(b.id),
        getName: () => b.name,
        rename(name) { b.name = String(name); },
        getSheets: () => b.sheets.map(sh => sheetApi(b, sh)),
        getSheetByName(name) { const sh = findSheet(b, name); return sh ? sheetApi(b, sh) : null; },
        insertSheet(name, index) {
          let n = name;
          if (n === undefined || n === null) { let k = b.sheets.length + 1; while (findSheet(b, 'Sheet' + k)) k++; n = 'Sheet' + k; }
          n = String(n);
          checkSheetName(b, n, null);
          const at = index === undefined || index === null ? b.sheets.length : index;
          if (!Number.isInteger(at) || at < 0 || at > b.sheets.length) throw new Error('Invalid argument: sheetIndex');
          const sh = newSheetModel(n, nextSheetId());
          b.sheets.splice(at, 0, sh);
          return sheetApi(b, sh);
        },
        deleteSheet(sheet) {
          const i = b.sheets.findIndex(sh => sheet && sh.id === sheet.getSheetId());
          if (i < 0) throw new Error('Invalid argument: sheet');
          if (b.sheets.length === 1) throw new Error('Sorry, it is not possible to delete all the sheets in a spreadsheet.');
          b.sheets.splice(i, 1);
        },
        setSpreadsheetTimeZone(tz) { partsIn(0, String(tz)); b.tz = String(tz); },
        getSpreadsheetTimeZone: () => b.tz,
        setRecalculationInterval(x) {
          if (!RECALC[x]) throw new Error('Invalid argument: recalculationInterval');
          b.recalc = x;
          return api;
        },
      };
      return api;
    }

    function share(item, email, role) {
      const e = String(email == null ? '' : email).trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Invalid email: ' + e);
      const lower = e.toLowerCase();
      if (shareFails && shareFails(lower)) throw new Error(`Sharing with ${e} failed (the stand-in was told to refuse it).`);
      const had = item.shares.find(s => s.email === lower);
      if (had) { if (role === 'editor') had.role = 'editor'; } else item.shares.push({ email: lower, role });
    }
    function folderApi(f) {
      const api = {
        getId: () => f.id,
        getUrl: () => folderUrl(f.id),
        getName: () => f.name,
        createFolder: name => folderApi(newFolder(name, f.id)),
        addEditor(email) { share(f, email, 'editor'); return api; },
        addViewer(email) { share(f, email, 'viewer'); return api; },
      };
      FOLDERS.set(api, f);
      return api;
    }
    function fileApi(item) {
      const api = {
        getId: () => item.id,
        getUrl: () => (item.kind === 'spreadsheet' ? sheetUrl(item.id) : folderUrl(item.id)),
        moveTo(folder) {
          const f = FOLDERS.get(folder);
          if (!f || !state.items[f.id]) throw new Error('Invalid argument: destination');
          item.parent = f.id;
          return api;
        },
        addEditor(email) { share(item, email, 'editor'); return api; },
        addViewer(email) { share(item, email, 'viewer'); return api; },
      };
      return api;
    }

    // --- tokeninfo -------------------------------------------------------------------------------

    // Google's answer for a made-up token (see makeIdToken): its claims, over the defaults a real token carries, and,
    // like Google, numbers as text. A claim set to null is left out.
    function defaultTokeninfo(idToken) {
      const bad = { status: 400, body: { error: 'invalid_token', error_description: 'Invalid Value' } };
      const m = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.demo$/.exec(String(idToken == null ? '' : idToken));
      if (!m) return bad;
      let claims;
      try { claims = JSON.parse(utf8Decode(base64Decode(m[1], B64_SAFE))); } catch (e) { return bad; }
      if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return bad;
      const nowSec = Math.floor(clock() / 1000);
      const email = claims.email == null ? '' : String(claims.email);
      const domain = (email.split('@')[1] || '').trim().toLowerCase();
      const info = { iss: 'https://accounts.google.com', azp: clientId, aud: clientId, sub: String(100000000000 + (sha256(utf8Encode(email.toLowerCase()))[0] * 1000003)) };
      if (email) info.email = email;
      info.email_verified = 'true';
      if (claims.name != null) info.name = String(claims.name);
      if (domain && domain !== 'gmail.com') info.hd = domain;
      info.iat = String(nowSec);
      info.exp = String(nowSec + 3600);
      info.alg = 'RS256';
      info.typ = 'JWT';
      for (const k of Object.keys(claims)) {
        if (claims[k] === null) delete info[k];
        else info[k] = typeof claims[k] === 'number' ? String(claims[k]) : claims[k];
      }
      return { status: 200, body: info };
    }
    // A made-up token carrying what a real Google ID token says about itself (issuer, this client, an hour to live,
    // on the stand-in's clock), so it passes the script's own look at a token before tokeninfo. claims override those;
    // null leaves one out.
    function idToken(claims) {
      const nowSec = Math.floor(clock() / 1000);
      const all = { iss: 'https://accounts.google.com', azp: clientId, aud: clientId, iat: nowSec, exp: nowSec + 3600 };
      for (const k of Object.keys(claims || {})) all[k] = claims[k];
      return makeIdToken(all);
    }
    function parseQuery(q) {
      const out = {};
      for (const part of String(q).split('&')) {
        if (!part) continue;
        const i = part.indexOf('=');
        const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\+/g, ' '));
        out[k] = i < 0 ? '' : decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' '));
      }
      return out;
    }

    // --- services --------------------------------------------------------------------------------

    // The script cache, as Google keeps it: strings only, each entry gone after its time (10 minutes unless given, 6
    // hours at most), keys up to 250 characters. Not part of snapshot(): Google's cache doesn't outlive much either.
    const cacheEntries = new Map();
    const scriptCache = {
      get(k) {
        const e = cacheEntries.get(String(k));
        if (!e) return null;
        if (e.until <= clock()) { cacheEntries.delete(String(k)); return null; }
        return e.value;
      },
      put(k, v, seconds) {
        const key = String(k);
        if (key.length > 250) throw new Error('Argument too large: key');
        const s = seconds === undefined ? 600 : Number(seconds);
        if (!(s > 0)) throw new Error(signature('CacheService.Cache', 'put', [k, v, seconds]));
        cacheEntries.set(key, { value: String(v), until: clock() + Math.min(s, 21600) * 1000 });
      },
      remove(k) { cacheEntries.delete(String(k)); },
    };

    const scriptProperties = {
      getProperty: k => (Object.prototype.hasOwnProperty.call(state.props, String(k)) ? state.props[String(k)] : null),
      setProperty(k, v) { state.props[String(k)] = String(v); return scriptProperties; },
      setProperties(obj, deleteAllOthers) {
        if (deleteAllOthers) state.props = {};
        for (const k of Object.keys(obj || {})) state.props[k] = String(obj[k]);
        return scriptProperties;
      },
      getProperties: () => Object.assign({}, state.props),
      deleteProperty(k) { delete state.props[String(k)]; return scriptProperties; },
    };

    const scriptLock = {
      tryLock(ms) {
        if (typeof ms !== 'number') throw new Error(signature('LockService.Lock', 'tryLock', [ms]));
        if (!lockAvailable) return false;
        lockHeld = true;
        return true;
      },
      releaseLock() { lockHeld = false; },
      hasLock: () => lockHeld,
    };

    function triggerApi(d) {
      const t = { getHandlerFunction: () => d.handler, getUniqueId: () => d.id };
      TRIGGERS.set(t, d);
      return t;
    }

    const globals = {
      SpreadsheetApp: {
        create: name => bookApi(newBook(name)),
        openById(id) {
          const item = state.items[String(id)];
          if (!id || !item || item.kind !== 'spreadsheet') throw new Error(NO_SPREADSHEET);
          return bookApi(item);
        },
        // The stand-in writes every change at once, so there is never anything waiting to be saved.
        flush() {},
        newConditionalFormatRule() {
          const d = { formula: null, bg: null, fc: null, ranges: [] };
          const builder = {
            whenFormulaSatisfied(f) { d.formula = String(f); return builder; },
            setBackground(c) { d.bg = colour(c); return builder; },
            setFontColor(c) { d.fc = colour(c); return builder; },
            setRanges(ranges) {
              if (!Array.isArray(ranges)) throw new Error(signature('SpreadsheetApp.ConditionalFormatRuleBuilder', 'setRanges', [ranges]));
              d.ranges = Array.from(ranges, r => {
                const info = RANGES.get(r);
                if (!info) throw new Error('Invalid argument: ranges');
                return { sh: info.sh, q: Object.assign({}, info.q) };
              });
              return builder;
            },
            build() {
              if (!d.formula) throw new Error('The conditional format rule needs a condition (whenFormulaSatisfied).');
              return ruleApi({ formula: d.formula, bg: d.bg, fc: d.fc, ranges: Array.from(d.ranges) });
            },
          };
          return builder;
        },
        RecalculationInterval: Object.assign({}, RECALC),
      },
      DriveApp: {
        createFolder: name => folderApi(newFolder(name, null)),
        getFolderById(id) {
          const f = state.items[String(id)];
          if (!id || !f || f.kind !== 'folder') throw new Error(NO_ITEM);
          return folderApi(f);
        },
        getFileById(id) {
          const item = state.items[String(id)];
          if (!id || !item) throw new Error(NO_ITEM);
          return fileApi(item);
        },
      },
      LockService: { getScriptLock: () => scriptLock },
      CacheService: { getScriptCache: () => scriptCache },
      PropertiesService: { getScriptProperties: () => scriptProperties },
      UrlFetchApp: {
        fetch(url, params) {
          const u = String(url);
          const m = /^https:\/\/(?:oauth2\.googleapis\.com\/tokeninfo|www\.googleapis\.com\/oauth2\/v3\/tokeninfo)\?(.*)$/.exec(u);
          if (!m) throw new Error(`The stand-in's UrlFetchApp only answers Google's tokeninfo, not ${u.split('?')[0]}`);
          const idToken = parseQuery(m[1]).id_token;
          const answer = (customTokeninfo ? customTokeninfo(idToken, defaultTokeninfo) : defaultTokeninfo(idToken)) || { status: 500, body: '' };
          const code = Number(answer.status) || 200;
          const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
          if (code >= 400 && !(params && params.muteHttpExceptions)) {
            throw new Error(`Request failed for https://oauth2.googleapis.com returned code ${code}. Truncated server response: ${text.slice(0, 100)} (use muteHttpExceptions option to examine full response)`);
          }
          return { getResponseCode: () => code, getContentText: () => text };
        },
      },
      Utilities: {
        computeHmacSha256Signature: (value, key) => toSigned(hmacSha256(bytesOf(key), bytesOf(value))),
        base64EncodeWebSafe: data => base64Encode(bytesOf(data), B64_SAFE, true),
        base64DecodeWebSafe: text => toSigned(base64Decode(String(text), B64_SAFE)),
        newBlob(data) {
          const bytes = bytesOf(data);
          return { getDataAsString: () => utf8Decode(bytes) };
        },
        getUuid: uuid,
        formatDate,
      },
      Session: {
        getScriptTimeZone: () => TZ,
        getEffectiveUser: () => ({ getEmail: () => OWNER }),
      },
      ScriptApp: {
        AuthMode: Object.assign({}, AUTH_MODES),
        // The stand-in grants every permission, so there is never one to ask for again.
        requireAllScopes(mode) {
          if (!AUTH_MODES[mode]) throw new Error(signature('ScriptApp', 'requireAllScopes', [mode]));
        },
        getProjectTriggers: () => state.triggers.map(triggerApi),
        deleteTrigger(t) {
          const d = TRIGGERS.get(t);
          if (!d) throw new Error('Invalid argument: trigger');
          state.triggers = state.triggers.filter(x => x.id !== d.id);
        },
        newTrigger(fn) {
          const handler = String(fn);
          return {
            timeBased() {
              let hours = null;
              const clockBuilder = {
                everyHours(n) {
                  if (EVERY_HOURS.indexOf(n) < 0) throw new Error('The value passed to everyHours must be 1, 2, 4, 6, 8 or 12.');
                  hours = n;
                  return clockBuilder;
                },
                create() {
                  if (!hours) throw new Error('This trigger has no schedule: call everyHours first.');
                  state.seq += 1;
                  const d = { id: String(9000000 + state.seq), handler, everyHours: hours };
                  state.triggers.push(d);
                  return triggerApi(d);
                },
              };
              return clockBuilder;
            },
          };
        },
      },
      ContentService: {
        MimeType: { JSON: 'JSON', TEXT: 'TEXT', JAVASCRIPT: 'JAVASCRIPT', CSV: 'CSV' },
        createTextOutput(content) {
          const text = content === undefined || content === null ? '' : String(content);
          let mime = 'TEXT';
          const out = { setMimeType(m) { mime = m; return out; }, getContent: () => text, getMimeType: () => mime };
          return out;
        },
      },
    };

    // --- inspection, for tests -------------------------------------------------------------------

    function book(id) {
      const b = state.items[id];
      if (!b || b.kind !== 'spreadsheet') throw new Error(`The stand-in has no spreadsheet ${id}`);
      return b;
    }
    function sheetOf(id, name) {
      const sh = findSheet(book(id), name);
      if (!sh) throw new Error(`The stand-in's spreadsheet ${id} has no tab "${name}"`);
      return sh;
    }
    const describe = b => ({ id: b.id, name: b.name, url: sheetUrl(b.id), timeZone: b.tz, recalculationInterval: b.recalc, parentId: b.parent });
    const reviveDates = (k, v) => (v && typeof v === 'object' && !Array.isArray(v) && typeof v.$date === 'string' && Object.keys(v).length === 1 ? new Date(v.$date) : v);

    const mock = {
      globals,
      idToken,
      install(target) { for (const k of Object.keys(globals)) target[k] = globals[k]; return target; },
      snapshot() {
        return JSON.parse(JSON.stringify(state, function (k, v) { const raw = this[k]; return isDate(raw) ? { $date: raw.toISOString() } : v; }));
      },
      restore(saved) {
        const s = typeof saved === 'string' ? JSON.parse(saved, reviveDates) : JSON.parse(JSON.stringify(saved, function (k, v) { const raw = this[k]; return isDate(raw) ? { $date: raw.toISOString() } : v; }), reviveDates);
        state = Object.assign(emptyState(), s || {});
        lockHeld = false;
      },
      setNow(fn) { clock = typeof fn === 'function' ? fn : () => Number(fn); },
      setLockAvailable(on) { lockAvailable = !!on; },
      failSharing(predicate) { shareFails = typeof predicate === 'function' ? predicate : null; },
      lockHeld: () => lockHeld,
      spreadsheetByName(name) {
        const b = Object.keys(state.items).map(id => state.items[id]).find(x => x.kind === 'spreadsheet' && x.name === name);
        return b ? describe(b) : null;
      },
      spreadsheets: () => Object.keys(state.items).map(id => state.items[id]).filter(x => x.kind === 'spreadsheet').map(describe),
      driveItem(id) {
        const it = state.items[id];
        if (!it) return null;
        return { id: it.id, kind: it.kind, name: it.name, parentId: it.parent, url: it.kind === 'spreadsheet' ? sheetUrl(it.id) : folderUrl(it.id) };
      },
      sheetNames: id => book(id).sheets.map(sh => sh.name),
      values(id, name) {
        const sh = sheetOf(id, name);
        const rows = lastRow(sh), cols = lastCol(sh);
        const out = [];
        for (let r = 1; r <= rows; r++) {
          const line = [];
          for (let c = 1; c <= cols; c++) { const cell = cellAt(sh, r, c); line.push(cell && cell.f ? cell.f : readValue(cell)); }
          out.push(line);
        }
        return out;
      },
      cell(id, name, a1) {
        const b = book(id), sh = sheetOf(id, name);
        const q = parseA1(a1, sh.maxRows, sh.maxCols);
        const cell = cellAt(sh, q.r1, q.c1);
        const out = { value: readValue(cell), formula: (cell && cell.f) || '', checkbox: !!(cell && cell.cb), display: displayOf(cell, formatAt(sh, q.r1, q.c1, 'numberFormat'), b.tz) };
        for (const k of FORMAT_KEYS) out[k] = formatAt(sh, q.r1, q.c1, k);
        return out;
      },
      formats(id, name) {
        const sh = sheetOf(id, name);
        const out = {};
        for (const op of sh.ops) {
          for (let r = op.r1; r <= Math.min(op.r2, sh.maxRows); r++) {
            for (let c = op.c1; c <= Math.min(op.c2, sh.maxCols); c++) {
              const key = a1Cell(r, c);
              (out[key] || (out[key] = {}))[op.k] = op.v;
            }
          }
        }
        return out;
      },
      checkboxes(id, name) {
        const sh = sheetOf(id, name);
        const out = [];
        sh.rows.forEach((row, i) => row && row.forEach((cell, j) => { if (cell && cell.cb) out.push(a1Cell(i + 1, j + 1)); }));
        return out;
      },
      conditionalRules: (id, name) => sheetOf(id, name).cfr.map(d => ({ formula: d.formula, background: d.bg, fontColor: d.fc, ranges: d.ranges.map(a1Of) })),
      sheetInfo(id, name) {
        const b = book(id), sh = sheetOf(id, name);
        return {
          name: sh.name, sheetId: sh.id, index: b.sheets.indexOf(sh) + 1, maxRows: sh.maxRows, maxColumns: sh.maxCols,
          lastRow: lastRow(sh), lastColumn: lastCol(sh), frozenRows: sh.frozenRows,
          protection: sh.protection ? Object.assign({}, sh.protection) : null, tabColor: sh.tabColor,
          hiddenColumns: sh.hiddenCols.slice(), columnWidths: Object.assign({}, sh.widths),
        };
      },
      sharedWith(id) {
        const it = state.items[id];
        return it ? it.shares.map(s => ({ email: s.email, role: s.role })) : [];
      },
      triggers: () => state.triggers.map(t => ({ handler: t.handler, everyHours: t.everyHours })),
      properties: () => Object.assign({}, state.props),
      cacheKeys: () => Array.from(cacheEntries.keys()).filter(k => scriptCache.get(k) !== null),
    };
    return mock;
  }

  // A made-up Google ID token for the stand-in's tokeninfo, shaped like a real one (header.claims.signature, each
  // base64url) but unsigned: the last part is just "demo". The claims are exactly the ones given (see mock.idToken).
  const DEMO_HEADER = base64Encode(utf8Encode('{"alg":"none","typ":"JWT"}'), B64_SAFE, false);
  function makeIdToken(claims) {
    return DEMO_HEADER + '.' + base64Encode(utf8Encode(JSON.stringify(claims || {})), B64_SAFE, false) + '.demo';
  }

  return {
    create,
    makeIdToken,
    // The building blocks, for the stand-in's own tests and the demo's clock.
    internals: { utf8Encode, utf8Decode, base64Encode, base64Decode, sha256, hmacSha256, toSigned, partsIn, localToInstant, formatDate, parseA1, mapRefs, formulaAfterDelete, formulaShifted, B64_SAFE, B64_STD },
  };
});
