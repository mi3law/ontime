// OnTimeRoster: reads a roster pasted into the setup page, and matches and sorts names for the class page's search
// (PRD "Class setup" and "Class page"). Works in the browser (window.OnTimeRoster) and Node.
//
// A paste comes from a spreadsheet, the school's student information system or an email list, one student per line:
//   Name<Tab>Email, Email<Tab>Name, Last, First<Tab>Email (-> "First Last"), Name, Email and Last, First, Email (CSV,
//   quotes allowed), Name <email>, email (Name). Extra spreadsheet columns (ids, grades, phone numbers) are ignored.
// A header row (a line before the first student, with no email address, that mentions "email") is skipped, and when it names Last and First
// columns it decides their order. Nothing here touches the page: the preview shows the result as text.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnTimeRoster = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The script checks every email with the same pattern (apps-script/Code.js, createClass).
  const EMAIL_RE = /^[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"']+$/;
  // "Email", "E-mail", "Email address", "Student emails"; not a name such as "Emailia".
  const HEADER_RE = /\be-?mail(s|[\s_-]*address(es)?)?\b/i;
  // Invisible characters a paste can carry (zero-width space and joiners, word joiner, byte order mark).
  const INVISIBLE_RE = /[​-‍⁠﻿]/g;
  // Non-breaking and other odd spaces, from web pages and word processors.
  const ODD_SPACE_RE = /[  -   　]/g;
  const ROMAN_RE = /^(II|III|IV|VI|VII|VIII|IX)$/;
  // Header words for columns that are never the student's name.
  const NOT_NAME_RE = /\b(id|number|no|code|grade|year|class|period|section|phone|mobile|parent|guardian|mother|father|teacher|counselor|advisor|homeroom|dob|birth|gender|sex)\b/;
  const GUARDIAN_RE = /\b(parent|guardian|mother|father|family)\b/;

  const MSG = {
    noEmail: 'No email address',
    notEmail: text => 'Not an email address: "' + text + '"',
    noName: 'No name',
    duplicate: line => 'Same email as line ' + line,
    domain: domain => 'Email domain differs from the rest (' + domain + ')',
  };

  const str = v => (v == null ? '' : String(v));
  const isEmail = s => EMAIL_RE.test(str(s).trim());

  // Lower case, accents removed, spaces collapsed: "  José  ÁLVAREZ " -> "jose alvarez".
  function fold(s) {
    return str(s).normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  const wordsOf = folded => folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  // The class page's search: every word typed starts a word of the name ("sam l", "lee s"), or the name contains what
  // was typed ("ria" finds Maria). Case and accents never matter; an empty search matches everyone.
  function matches(name, query) {
    const q = fold(query);
    if (!q) return true;
    const n = fold(name);
    if (n.includes(q)) return true;
    const qWords = wordsOf(q);
    if (!qWords.length) return false;
    const nWords = wordsOf(n);
    return qWords.every(qw => nWords.some(w => w.startsWith(qw)));
  }

  // Alphabetical by first name, then the rest, as students are called in class. Takes names or { name } objects.
  function compareNames(a, b) {
    const sa = str(a && typeof a === 'object' ? a.name : a).trim();
    const sb = str(b && typeof b === 'object' ? b.name : b).trim();
    const [fa, ...ra] = sa.split(/\s+/);
    const [fb, ...rb] = sb.split(/\s+/);
    const opts = { sensitivity: 'base' };
    return fa.localeCompare(fb, undefined, opts) || ra.join(' ').localeCompare(rb.join(' '), undefined, opts) || (sa < sb ? -1 : sa > sb ? 1 : 0);
  }

  // ---------------------------------------------------------------------------------------------
  // Cells

  // Surrounding quotes, straight or curly; "" inside a quoted cell is one quote, as spreadsheets write it.
  function unquote(s) {
    let t = str(s).trim();
    if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') t = t.slice(1, -1).replace(/""/g, '"').trim();
    else if (t.length >= 2 && /^[“”]/.test(t) && /[“”]$/.test(t)) t = t.slice(1, -1).trim();
    return t;
  }

  // One CSV line: commas (or semicolons) separate cells, and double quotes protect commas inside a cell.
  function splitCsv(line, sep) {
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') quoted = false;
        else cur += c;
      } else if (c === '"' && cur.trim() === '') {
        quoted = true;
        cur = '';
      } else if (c === sep) {
        cells.push(cur);
        cur = '';
      } else {
        cur += c;
      }
    }
    cells.push(cur);
    return cells.map(c => unquote(c));
  }

  function splitLine(line) {
    if (line.includes('\t')) return { sep: 'tab', cells: line.split('\t').map(unquote) };
    if (line.includes(',')) return { sep: 'csv', cells: splitCsv(line, ',') };
    if (line.includes(';')) return { sep: 'csv', cells: splitCsv(line, ';') };
    return { sep: 'none', cells: [unquote(line)] };
  }

  // A cell that is an email address and nothing else (mailto: and <> allowed), lower-cased; else null.
  function emailOf(cell) {
    let s = str(cell).trim().replace(/^mailto:/i, '');
    if (s[0] === '<' && s[s.length - 1] === '>') s = s.slice(1, -1).trim();
    return isEmail(s) ? s.toLowerCase() : null;
  }

  // A cell holding both: Name <email>, email (Name) or Name (email).
  function mixedOf(cell) {
    const s = str(cell).trim();
    let m = /^(.*?)<\s*([^<>\s]*@[^<>\s]*)\s*>[\s,;]*$/.exec(s);
    if (m) return { name: m[1], email: m[2] };
    m = /^([^\s()<>]+@[^\s()<>]+)\s*\((.*)\)[\s,;]*$/.exec(s);
    if (m) return { name: m[2], email: m[1] };
    m = /^(.*?)\(\s*([^\s()<>]+@[^\s()<>]+)\s*\)[\s,;]*$/.exec(s);
    if (m) return { name: m[1], email: m[2] };
    return null;
  }

  // ---------------------------------------------------------------------------------------------
  // Names

  // "Lee, Sam" -> "Sam Lee".
  function unreverse(s) {
    const i = s.indexOf(',');
    if (i < 0) return s;
    const last = s.slice(0, i).trim();
    const first = s.slice(i + 1).replace(/,/g, ' ').trim();
    return first ? first + ' ' + last : last;
  }

  // "MARY-JANE O'NEIL" -> "Mary-Jane O'Neil". Only for names written wholly in capitals: a name with any lower-case
  // letter ("DeShawn", "AJ Smith") is left as typed.
  function fixCapitals(name) {
    if (name !== name.toUpperCase() || name === name.toLowerCase()) return name;
    return name.split(' ').map(w => (ROMAN_RE.test(w) ? w
      : w.toLowerCase().replace(/(^|[-'’.])(\p{L})/gu, (m, p, c) => p + c.toUpperCase()))).join(' ');
  }

  function cleanName(raw) {
    let s = unquote(str(raw)).replace(/\s+/g, ' ').trim();
    s = s.replace(/^(\d{1,3}[.)]|[-*•·])\s+/, '');   // a numbered or bulleted list
    if (s.includes(',')) s = unreverse(s);
    s = s.replace(/\s+/g, ' ').trim();
    if (!/\p{L}/u.test(s)) return '';
    return fixCapitals(s);
  }

  // A cell that looks like (part of) a name: letters, no digits, no @, more than one letter. Ids, grades and codes
  // such as "M" or "10" are left out.
  const nameLike = s => /\p{L}/u.test(s) && !s.includes('@') && !/\d/.test(s) && s.replace(/[\s.'’-]/g, '').length >= 2;
  const wordy = s => /\p{L}/u.test(s) && !s.includes('@');

  // The name from a row's other cells, when no header row says which column is which: the first name-like cell, plus
  // the next one when the first is a single word (a First and a Last column, joined in order). In CSV, two unquoted
  // name cells are the written "Last, First" form, so they're swapped.
  function guessName(cells, emailIdx, sep) {
    const usable = i => i !== emailIdx && cells[i] !== '';
    let picks = [];
    for (const test of [nameLike, wordy]) {
      picks = cells.map((c, i) => i).filter(i => usable(i) && test(cells[i]));
      if (picks.length) break;
    }
    if (!picks.length) return '';
    const i0 = picks[0];
    const first = cells[i0];
    const next = cells[i0 + 1];
    if (!/[\s,]/.test(first) && i0 + 1 !== emailIdx && next !== undefined && nameLike(next)) {
      return sep === 'csv' ? next + ' ' + first : first + ' ' + next;
    }
    return first;
  }

  // What a header row says about its columns: { sep, email, name, first, last } (column indexes, -1 when absent).
  function readHeader(sep, cells) {
    const h = { sep, count: cells.length, email: -1, name: -1, first: -1, last: -1 };
    const emails = [];
    cells.forEach((cell, i) => {
      const k = cell.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (/\be ?mail\b/.test(k) || /email/.test(k)) { emails.push({ i, guardian: GUARDIAN_RE.test(k) }); return; }
      if (NOT_NAME_RE.test(k)) return;
      const first = /\b(first|given|forename|preferred)\b/.test(k);
      const last = /\b(last|surname|family)\b/.test(k);
      if (first && last) { if (h.name < 0) h.name = i; }
      else if (first) { if (h.first < 0) h.first = i; }
      else if (last) { if (h.last < 0) h.last = i; }
      else if (/\b(name|names|student|students|pupil|learner)\b/.test(k)) { if (h.name < 0) h.name = i; }
    });
    const own = emails.find(e => !e.guardian) || emails[0];
    if (own) h.email = own.i;
    return h;
  }

  function nameFromHeader(cells, emailIdx, header) {
    const usable = i => i >= 0 && i !== emailIdx && i < cells.length && cells[i] !== '' && wordy(cells[i]);
    if (header.first >= 0 || header.last >= 0) {
      const parts = [header.first, header.last].filter(usable).map(i => cells[i]);
      if (parts.length) return parts.join(' ');
    }
    if (usable(header.name)) return cells[header.name];
    return '';
  }

  // A header row decides the columns of rows pasted the same way. A CSV row with a different number of cells than its
  // header ("Lee, Sam, sam@…" under "Name, Email") doesn't line up with it, so it's read without it.
  function headerFor(sep, cells, header) {
    if (!header || header.sep !== sep) return null;
    if (sep === 'csv' && cells.length !== header.count) return null;
    return header;
  }

  // One row's cells -> { name, email } or { problem }.
  function readRow(sep, cells, header) {
    const h = headerFor(sep, cells, header);
    let emailIdx = -1;
    let email = null;
    let name = '';
    if (h && h.email >= 0) {
      email = emailOf(cells[h.email]);
      if (email) emailIdx = h.email;
    }
    for (let i = 0; !email && i < cells.length; i++) {
      email = emailOf(cells[i]);
      if (email) emailIdx = i;
    }
    for (let i = 0; !email && i < cells.length; i++) {
      const m = mixedOf(cells[i]);
      const e = m && emailOf(m.email);
      if (e) { email = e; emailIdx = i; name = m.name; }
    }
    if (!email && sep === 'none' && !mixedOf(cells[0])) {
      // Name and email separated by spaces only, as in a typed list: "Sam Lee sam.lee@school.test".
      const tokens = cells[0].split(/\s+/).filter(Boolean);
      const at = tokens.findIndex(t => t.includes('@'));
      const token = at >= 0 ? tokens[at].replace(/^[<([]+|[>)\],;]+$/g, '') : '';
      const e = token ? emailOf(token) : null;
      if (e) { email = e; name = tokens.filter((t, i) => i !== at).join(' '); }
      else if (at >= 0) return { problem: MSG.notEmail(token) };
    }
    if (!email) {
      const bad = cells.find(c => c.includes('@'));
      if (bad) {
        const m = mixedOf(bad);
        return { problem: MSG.notEmail(m ? m.email.trim() : bad) };
      }
      return { problem: MSG.noEmail };
    }
    let clean = cleanName(name);
    if (!clean && h) clean = cleanName(nameFromHeader(cells, emailIdx, h));
    if (!clean) clean = cleanName(guessName(cells.map(c => (c.includes('@') ? '' : c)), emailIdx, sep));
    if (!clean) return { problem: MSG.noName, email };
    return { name: clean, email };
  }

  // An email list copied from a mail program puts several "Name <email>" on one line.
  function listEntries(line) {
    if (line.includes('\t')) return null;
    const entries = line.match(/[^<>]*<[^<>]*>/g);
    if (!entries || entries.length < 2 || entries.filter(e => e.includes('@')).length < 2) return null;
    // Anything after the last address (a signature, a stray word) is left out.
    return entries.map(e => e.replace(/^[\s,;]+/, '').trim());
  }

  // ---------------------------------------------------------------------------------------------
  // The whole paste

  function parse(text) {
    const students = [];
    const problems = [];
    const skipped = [];
    const firstLine = new Map();   // email -> the line it first appeared on
    let header = null;

    const add = (lineNo, lineText, row) => {
      if (row.problem) { problems.push({ line: lineNo, text: lineText, problem: row.problem }); return; }
      if (firstLine.has(row.email)) {
        problems.push({ line: lineNo, text: lineText, problem: MSG.duplicate(firstLine.get(row.email)) });
        return;
      }
      firstLine.set(row.email, lineNo);
      students.push({ name: row.name, email: row.email, line: lineNo });
    };

    const lines = str(text).split(/\r\n|\r|\n/);
    lines.forEach((raw, idx) => {
      const lineNo = idx + 1;
      const line = raw.replace(INVISIBLE_RE, '').replace(ODD_SPACE_RE, ' ');
      const lineText = line.trim();
      if (!lineText) { skipped.push({ line: lineNo, text: lineText, reason: 'blank' }); return; }

      const entries = listEntries(lineText);
      if (entries) {
        for (const entry of entries) {
          const m = mixedOf(entry);
          add(lineNo, lineText, m ? readRow('none', [entry], null) : { problem: MSG.noEmail });
        }
        return;
      }

      // "Lee, Sam <sam@…>" holds a comma that isn't a CSV separator, so whole-line forms come first.
      const whole = line.includes('\t') ? null : mixedOf(lineText);
      if (whole && emailOf(whole.email)) { add(lineNo, lineText, readRow('none', [lineText], null)); return; }

      const { sep, cells } = splitLine(line);
      if (cells.every(c => c === '')) { skipped.push({ line: lineNo, text: lineText, reason: 'blank' }); return; }
      // Only before the first student: further down, a line that mentions "email" but has none ("Sam Lee, no email")
      // is a student who needs fixing, so it's listed as a problem instead of skipped without a word.
      if (!lineText.includes('@') && HEADER_RE.test(lineText) && students.length === 0) {
        header = readHeader(sep, cells);
        skipped.push({ line: lineNo, text: lineText, reason: 'header' });
        return;
      }
      add(lineNo, lineText, readRow(sep, cells, header));
    });

    // A different domain is often a typo or a personal address, but may be right (a student from another campus),
    // so the student stays in with a warning. With no clear most common domain there is nothing to compare against.
    const counts = new Map();
    for (const s of students) {
      const d = s.email.slice(s.email.lastIndexOf('@') + 1);
      counts.set(d, (counts.get(d) || 0) + 1);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length > 1 && ranked[0][1] > ranked[1][1]) {
      const common = ranked[0][0];
      for (const s of students) {
        if (s.email.slice(s.email.lastIndexOf('@') + 1) !== common) s.warning = MSG.domain(common);
      }
    }

    return { students, problems, skipped };
  }

  return { parse, isEmail, fold, matches, compareNames, MESSAGES: MSG };
});
