// Tests for src/roster.js (OnTimeRoster): every paste format on the setup page, header rows, blank and junk lines,
// duplicates, bad emails, mixed domains, Windows line endings, spreadsheet pastes with extra columns, and the class
// page's name search and sort. Every name and address is made up.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const R = require('../src/roster.js');

// The students alone, as [name, email].
const pairs = text => R.parse(text).students.map(s => [s.name, s.email]);
const one = text => {
  const r = R.parse(text);
  assert.equal(r.students.length, 1, JSON.stringify(r));
  return r.students[0];
};

test('Name<Tab>Email and Email<Tab>Name, as copied from Sheets or Excel', () => {
  assert.deepEqual(pairs('Sam Lee\tsam.lee@school.test\nAna Diaz\tana.diaz@school.test'), [
    ['Sam Lee', 'sam.lee@school.test'], ['Ana Diaz', 'ana.diaz@school.test'],
  ]);
  assert.deepEqual(pairs('sam.lee@school.test\tSam Lee\nana.diaz@school.test\tAna Diaz'), [
    ['Sam Lee', 'sam.lee@school.test'], ['Ana Diaz', 'ana.diaz@school.test'],
  ]);
  const s = one('  Sam   Lee \t  Sam.Lee@School.TEST  ');
  assert.deepEqual(s, { name: 'Sam Lee', email: 'sam.lee@school.test', line: 1 }, 'trimmed, spaces collapsed, email lower-cased');
});

test('Last, First<Tab>Email becomes First Last', () => {
  assert.deepEqual(pairs('Lee, Sam\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Lee,Sam\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('van der Berg, Mira Jo\tmira@school.test'), [['Mira Jo van der Berg', 'mira@school.test']]);
  assert.deepEqual(pairs('"Lee, Sam"\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']], 'Excel quotes a cell with a comma');
  assert.deepEqual(pairs('sam.lee@school.test\tLee, Sam'), [['Sam Lee', 'sam.lee@school.test']]);
});

test('CSV: Name, Email and Last, First, Email, with quotes', () => {
  assert.deepEqual(pairs('Sam Lee, sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Sam Lee,sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Lee, Sam, sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('"Lee, Sam", sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('"Lee, Sam","sam.lee@school.test"'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('sam.lee@school.test, "Lee, Sam"'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('"Sam ""Sammy"" Lee", sam.lee@school.test'), [['Sam "Sammy" Lee', 'sam.lee@school.test']], 'doubled quotes');
  assert.deepEqual(pairs('Sam Lee; sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']], 'semicolons, from some spreadsheets');
  assert.deepEqual(pairs('Sam Lee, sam.lee@school.test, 10, Room 4'), [['Sam Lee', 'sam.lee@school.test']], 'extra CSV columns');
});

test('Name <email>, email (Name) and Name (email), as in an email list', () => {
  assert.deepEqual(pairs('Sam Lee <sam.lee@school.test>'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('"Lee, Sam" <sam.lee@school.test>'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Lee, Sam <sam.lee@school.test>'), [['Sam Lee', 'sam.lee@school.test']], 'the comma is not a CSV separator here');
  assert.deepEqual(pairs('Sam Lee <sam.lee@school.test>,'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('sam.lee@school.test (Sam Lee)'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Sam Lee (sam.lee@school.test)'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('<sam.lee@school.test>\tSam Lee'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('mailto:sam.lee@school.test\tSam Lee'), [['Sam Lee', 'sam.lee@school.test']]);
  // Several on one line, as a mail program copies its To field.
  const r = R.parse('Sam Lee <sam.lee@school.test>, "Diaz, Ana" <ana.diaz@school.test>; Kofi Mensah <kofi@school.test>');
  assert.deepEqual(r.students, [
    { name: 'Sam Lee', email: 'sam.lee@school.test', line: 1 },
    { name: 'Ana Diaz', email: 'ana.diaz@school.test', line: 1 },
    { name: 'Kofi Mensah', email: 'kofi@school.test', line: 1 },
  ]);
  assert.deepEqual(pairs('"Lee, Sam" <sam@school.test>, Ana Diaz <ana@school.test> (sent from my phone)'), [
    ['Sam Lee', 'sam@school.test'], ['Ana Diaz', 'ana@school.test'],
  ], 'text after the last address is left out, and no address is lost');
});

test('a name and email separated by spaces only, as typed', () => {
  assert.deepEqual(pairs('Sam Lee sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('sam.lee@school.test Sam Lee'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('1. Sam Lee sam.lee@school.test\n2) Ana Diaz ana.diaz@school.test\n- Kofi Mensah kofi@school.test'), [
    ['Sam Lee', 'sam.lee@school.test'], ['Ana Diaz', 'ana.diaz@school.test'], ['Kofi Mensah', 'kofi@school.test'],
  ], 'numbered and bulleted lists');
});

test('header rows are skipped, and Last/First headers set the order of the name columns', () => {
  let r = R.parse('Name\tEmail\nSam Lee\tsam.lee@school.test');
  assert.deepEqual(r.skipped, [{ line: 1, text: 'Name\tEmail', reason: 'header' }]);
  assert.deepEqual(r.students.map(s => s.line), [2]);
  assert.deepEqual(r.problems, []);
  for (const h of ['Student name, Email address', 'E-mail\tName', 'EMAIL', 'Full Name,Email', 'Student\tStudent Emails', 'email_address\tname']) {
    r = R.parse(h + '\nSam Lee\tsam.lee@school.test');
    assert.equal(r.skipped[0].reason, 'header', h);
    assert.equal(r.students.length, 1, h);
  }
  // Two name columns: in order, unless the header says Last before First.
  assert.deepEqual(pairs('Lee\tSam\tsam.lee@school.test'), [['Lee Sam', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Sam\tLee\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Last\tFirst\tEmail\nLee\tSam\tsam.lee@school.test\nDiaz\tAna\tana.diaz@school.test'), [
    ['Sam Lee', 'sam.lee@school.test'], ['Ana Diaz', 'ana.diaz@school.test'],
  ]);
  assert.deepEqual(pairs('Surname\tGiven name\tEmail\nLee\tSam\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('First Name\tLast Name\tEmail Address\nSam\tLee\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Last,First,Email\nLee,Sam,sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('First,Last,Email\nSam,Lee,sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']], 'a CSV header overrides Last, First');
  assert.deepEqual(pairs('Email\tLast, First\nsam.lee@school.test\tLee, Sam'), [['Sam Lee', 'sam.lee@school.test']]);
  // A CSV row that doesn't line up with its header is read on its own.
  assert.deepEqual(pairs('Name, Email\nLee, Sam, sam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  // A name that merely contains the letters isn't a header.
  r = R.parse('Emailia Stone');
  assert.deepEqual(r.problems, [{ line: 1, text: 'Emailia Stone', problem: 'No email address' }]);
  // After the first student, a line mentioning "email" without one is a student to fix, not a header to skip.
  r = R.parse('Name\tEmail\nSam Lee\tsam.lee@school.test\nNo Email Person\nAli Noor (no email yet)');
  assert.deepEqual(r.skipped.map(x => [x.line, x.reason]), [[1, 'header']]);
  assert.deepEqual(r.problems.map(x => [x.line, x.problem]), [[3, 'No email address'], [4, 'No email address']]);
});

test('a spreadsheet pasted with extra columns: ids, grades and phone numbers are ignored', () => {
  const withHeader = [
    'Student ID\tLast Name\tFirst Name\tGrade\tEmail\tPhone\tParent Email',
    '10234\tLee\tSam\t10\tsam.lee@school.test\t555-0100\tpat.lee@example.com',
    '10235\tDiaz\tAna\t10\tana.diaz@school.test\t555-0101\t',
    '10236\tMensah\tKofi\t11\tkofi.mensah@school.test\t\tama.mensah@example.com',
  ].join('\n');
  const r = R.parse(withHeader);
  assert.deepEqual(r.students.map(s => [s.name, s.email]), [
    ['Sam Lee', 'sam.lee@school.test'], ['Ana Diaz', 'ana.diaz@school.test'], ['Kofi Mensah', 'kofi.mensah@school.test'],
  ]);
  assert.deepEqual(r.problems, []);
  assert.ok(r.students.every(s => !s.warning), "the parents' addresses don't count");
  // The parent's email column comes first: the header still picks the student's.
  assert.deepEqual(pairs('Parent Email\tName\tStudent Email\npat.lee@example.com\tSam Lee\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  // Without a header: the first email is the student's, and the name comes from the text columns.
  assert.deepEqual(pairs('10234\tSam Lee\t10\tsam.lee@school.test\t555-0100'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('1\tLee, Sam\tF\tsam.lee@school.test'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('S10234\tSam Lee\tsam.lee@school.test\tpat.lee@example.com'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('sam.lee@school.test\tSam Lee\tGrade 10\tM'), [['Sam Lee', 'sam.lee@school.test']]);
  assert.deepEqual(pairs('Sam Lee\t\t\tsam.lee@school.test\t\t'), [['Sam Lee', 'sam.lee@school.test']], 'empty cells between');
});

test('blank lines are skipped with their line numbers', () => {
  const r = R.parse('\nSam Lee\tsam.lee@school.test\n   \n\t\t\n,,\n \nAna Diaz\tana.diaz@school.test\n');
  assert.deepEqual(r.students.map(s => s.line), [2, 7]);
  assert.deepEqual(r.skipped.map(s => [s.line, s.reason]), [[1, 'blank'], [3, 'blank'], [4, 'blank'], [5, 'blank'], [6, 'blank'], [8, 'blank']]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(R.parse(''), { students: [], problems: [], skipped: [{ line: 1, text: '', reason: 'blank' }] });
  assert.deepEqual(R.parse(null).students, []);
});

test('Windows and old Mac line endings, a byte order mark and invisible characters', () => {
  const r = R.parse('﻿Name\tEmail\r\nSam Lee\tsam.lee@school.test\r\nAna​ Diaz\tana.diaz@school.test\r\n\r\nKofi Mensah\tkofi@school.test\rMia Chen\tmia@school.test');
  assert.deepEqual(r.students.map(s => [s.name, s.email, s.line]), [
    ['Sam Lee', 'sam.lee@school.test', 2], ['Ana Diaz', 'ana.diaz@school.test', 3],
    ['Kofi Mensah', 'kofi@school.test', 5], ['Mia Chen', 'mia@school.test', 6],
  ]);
  assert.equal(r.skipped[0].reason, 'header');
  assert.ok(r.students.every(s => !/\r/.test(s.email) && !/\r/.test(s.name)));
});

test('ALL-CAPS names turn to Title Case; other capitals are left as typed', () => {
  assert.equal(one('SAM LEE\tsam.lee@school.test').name, 'Sam Lee');
  assert.equal(one('LEE, SAM\tsam.lee@school.test').name, 'Sam Lee');
  assert.equal(one("MARY-JANE O'NEIL\tmj@school.test").name, "Mary-Jane O'Neil");
  assert.equal(one('JOSÉ ÁLVAREZ\tjose@school.test').name, 'José Álvarez');
  assert.equal(one('SAM LEE III\tsam3@school.test').name, 'Sam Lee III');
  assert.equal(one('J.R. SMITH\tjr@school.test').name, 'J.R. Smith');
  assert.equal(one('DeShawn McKay\tdeshawn@school.test').name, 'DeShawn McKay');
  assert.equal(one('AJ Smith\taj@school.test').name, 'AJ Smith');
  assert.equal(one('ana diaz\tana@school.test').name, 'ana diaz', 'lower case is left as typed');
  assert.equal(one('ليلى حسن\tlayla@school.test').name, 'ليلى حسن', 'scripts without capitals are untouched');
});

test('the same email twice: the first stays, the second is a problem', () => {
  const r = R.parse('Sam Lee\tsam.lee@school.test\nAna Diaz\tana.diaz@school.test\nSamuel Lee\tSAM.LEE@school.test');
  assert.deepEqual(r.students.map(s => s.name), ['Sam Lee', 'Ana Diaz']);
  assert.deepEqual(r.problems, [{ line: 3, text: 'Samuel Lee\tSAM.LEE@school.test', problem: 'Same email as line 1' }]);
});

test('missing and malformed emails, and missing names, are problems with the line', () => {
  const r = R.parse([
    'Sam Lee',
    'Ana Diaz\tana.diaz@school',
    'Kofi Mensah\tkofi mensah@school.test',
    'Mia Chen <mia.chen@>',
    'ben@@school.test\tBen Ito',
    'lena.ruiz@school.test',
    '12345\tomar.haddad@school.test',
    'Ravi Patel ravi@school',
    'Noor Ali\tnoor@school.test',
  ].join('\n'));
  assert.deepEqual(r.problems, [
    { line: 1, text: 'Sam Lee', problem: 'No email address' },
    { line: 2, text: 'Ana Diaz\tana.diaz@school', problem: 'Not an email address: "ana.diaz@school"' },
    { line: 3, text: 'Kofi Mensah\tkofi mensah@school.test', problem: 'Not an email address: "kofi mensah@school.test"' },
    { line: 4, text: 'Mia Chen <mia.chen@>', problem: 'Not an email address: "mia.chen@"' },
    { line: 5, text: 'ben@@school.test\tBen Ito', problem: 'Not an email address: "ben@@school.test"' },
    { line: 6, text: 'lena.ruiz@school.test', problem: 'No name' },
    { line: 7, text: '12345\tomar.haddad@school.test', problem: 'No name' },
    { line: 8, text: 'Ravi Patel ravi@school', problem: 'Not an email address: "ravi@school"' },
  ]);
  assert.deepEqual(r.students, [{ name: 'Noor Ali', email: 'noor@school.test', line: 9 }]);
});

test('a student whose email domain differs from the rest gets a warning but stays in', () => {
  const r = R.parse('Sam Lee\tsam.lee@school.test\nAna Diaz\tana.diaz@school.test\nKofi Mensah\tkofi.m@example.com\nMia Chen\tmia@school.test');
  assert.equal(r.students.length, 4);
  assert.deepEqual(r.students.filter(s => s.warning).map(s => [s.name, s.warning]), [
    ['Kofi Mensah', 'Email domain differs from the rest (school.test)'],
  ]);
  assert.ok(!('warning' in r.students[0]));
  // No clear most common domain: nothing to compare against.
  const tie = R.parse('Sam Lee\tsam@school.test\nAna Diaz\tana@example.com');
  assert.ok(tie.students.every(s => !s.warning));
  assert.ok(R.parse('Sam Lee\tsam@example.com').students.every(s => !s.warning));
  // Domains compare without regard to capitals.
  assert.ok(R.parse('Sam Lee\tsam@School.Test\nAna Diaz\tana@school.test').students.every(s => !s.warning));
});

test('a realistic paste: header, junk, blanks, duplicates and a stray domain together', () => {
  const text = [
    'English 10, Period 3',
    'Last Name\tFirst Name\tEmail',
    'LEE\tSAM\tsam.lee@school.test',
    'Diaz\tAna\tana.diaz@school.test',
    '',
    'Mensah\tKofi\tkofi.mensah@example.com',
    'Chen\tMia\tmia.chen@school',
    'Diaz\tAna\tana.diaz@school.test',
    '\t\t',
  ].join('\r\n');
  const r = R.parse(text);
  assert.deepEqual(r.students.map(s => [s.name, s.line, s.warning || '']), [
    ['Sam Lee', 3, ''], ['Ana Diaz', 4, ''], ['Kofi Mensah', 6, 'Email domain differs from the rest (school.test)'],
  ]);
  assert.deepEqual(r.problems.map(p => [p.line, p.problem]), [
    [1, 'No email address'], [7, 'Not an email address: "mia.chen@school"'], [8, 'Same email as line 4'],
  ]);
  assert.deepEqual(r.skipped.map(s => [s.line, s.reason]), [[2, 'header'], [5, 'blank'], [9, 'blank']]);
});

test("isEmail uses the script's pattern", () => {
  for (const ok of ['sam.lee@school.test', 'a@b.test', 'SAM@SCHOOL.TEST', ' sam@school.test ', 'first+tag@sub.school.test', 'x_y-z@a-b.example.com']) {
    assert.equal(R.isEmail(ok), true, ok);
  }
  for (const bad of ['', null, undefined, 'sam', 'sam@school', '@school.test', 'sam@.test', 'sam@school.', 'sam lee@school.test',
    'sam@@school.test', "o'neil@school.test", 'sam@school.test>', '<sam@school.test>', 'sam,lee@school.test', 'sam@school;test.com']) {
    assert.equal(R.isEmail(bad), false, String(bad));
  }
});

test('fold: lower case, no accents, single spaces', () => {
  assert.equal(R.fold('  José   ÁLVAREZ '), 'jose alvarez');
  assert.equal(R.fold('Zoë Brontë-Smith'), 'zoe bronte-smith');
  assert.equal(R.fold('Ngọc Trần'), 'ngoc tran');
  assert.equal(R.fold(null), '');
});

test('matches: word starts, any part of the name, case and accents ignored', () => {
  const name = 'José Álvarez-Ruiz';
  for (const q of ['', '  ', 'j', 'jos', 'JOSE', 'alv', 'ruiz', 'jo al', 'al jo', 'josé álvarez', 'varez', 'z-ru', 'é']) {
    assert.equal(R.matches(name, q), true, q);
  }
  for (const q of ['x', 'jose x', 'jo zz', 'alvarezz', 'ana']) assert.equal(R.matches(name, q), false, q);
  assert.equal(R.matches('Sam Lee', 'sam l'), true);
  assert.equal(R.matches('Sam Lee', 'lee s'), true);
  assert.equal(R.matches('Sam Lee', 'ee'), true, 'any part of the name');
  assert.equal(R.matches('Sam Lee', 's  l'), true);
  assert.equal(R.matches("Liam O'Brien", 'obr'), false);
  assert.equal(R.matches("Liam O'Brien", "o'br"), true);
  assert.equal(R.matches("Liam O'Brien", 'brien'), true);
  assert.equal(R.matches('Sam Lee', '-'), false, 'punctuation alone matches nothing it is not in');
});

test('compareNames: by first name, then the rest', () => {
  const names = ['Sam Lee', 'ana Diaz', 'Sam Adams', 'Álvaro Ruiz', 'Ben Ito', 'Sam', 'Zoe Chen', 'Alvaro Diaz'];
  assert.deepEqual(names.slice().sort(R.compareNames), ['Alvaro Diaz', 'Álvaro Ruiz', 'ana Diaz', 'Ben Ito', 'Sam', 'Sam Adams', 'Sam Lee', 'Zoe Chen']);
  assert.ok(R.compareNames({ name: 'Ana' }, { name: 'Ben' }) < 0, 'roster entries work too');
  assert.equal(R.compareNames('Sam Lee', 'Sam Lee'), 0);
  assert.notEqual(R.compareNames('sam lee', 'Sam Lee'), 0, 'a stable order even when only capitals differ');
});

test('in a page it defines window.OnTimeRoster and nothing else at the top level', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'roster.js'), 'utf8');
  const body = code.replace(/^(\s*\/\/.*\n)+/, '');
  assert.match(body, /^\(function \(root, factory\) \{/);
  const ctx = vm.createContext({});
  ctx.self = ctx;
  vm.runInContext(code, ctx);
  assert.deepEqual(Object.keys(ctx).filter(k => k !== 'self'), ['OnTimeRoster']);
  assert.equal(ctx.OnTimeRoster.parse('Sam Lee\tsam@school.test').students.length, 1);
});
