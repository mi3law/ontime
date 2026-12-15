/**
 * OnTime: the Apps Script web app behind the OnTime pages (see PRD.md, "Architecture", "Data model" and "Script API").
 *
 * It is the only thing that reads or writes OnTime's sheets. It runs as the account that deployed it ("Execute as:
 * Me"), answers anyone ("Who has access: Anyone"), and checks every request's sign-in itself: a Google ID token once,
 * at sign-in (checked with Google), or an OnTime password from the private Staff sheet, then its own signed session
 * token, valid 12 hours (30 days for a password sign-in that asked to be kept). Every write happens under one
 * script lock, so two teachers tapping at the same moment can't overwrite each other's rows. Each sign-out carries an
 * ID made on the teacher's device, so a retried request never logs a trip twice.
 *
 * What it keeps, all in one Drive folder owned by the script's account:
 *   OnTime/OnTime Admin   Signed out now (everyone out right now), Classrooms (one row per class), Admins, Settings
 *   OnTime/Classes/       one sheet per class: Summary, Log, Roster, Days, then one tab per student
 * Teachers see their own classes (each class sheet is shared with its teacher) and, on the Everyone out page, who is
 * out of class right now school-wide; admins, listed in the Admins tab, see everything, the admin sheet included (the
 * folder is shared with them). Students see nothing.
 * And a second folder, OnTime (private), shared with no one, so no admin can read what's in it:
 *   OnTime (private)/OnTime Staff (keep private)   one row per staff member who may set up classes (admins may too),
 *                                 each with an optional OnTime password for signing in without Google
 * (Protecting a tab of the admin sheet wouldn't do: protection stops edits, but every admin could still read it.)
 *
 * Script properties (Project Settings > Script properties); no address, email or secret is written in this file:
 *   GOOGLE_CLIENT_ID   required. The googleClientId from config.js; sign-in tokens must be issued for it.
 *   ALLOWED_DOMAIN     optional; recommended. The school's email domain (the part after the @). Only its accounts sign in.
 *   INITIAL_ADMINS     optional. Emails separated by commas or spaces; setup() copies them into the Admins tab.
 *   SESSION_SECRET     made by setup(). Signs session tokens; changing it signs everyone out.
 *   FOLDER_ID, CLASSES_FOLDER_ID, ADMIN_SHEET_ID   made by setup(): the OnTime folder, its Classes folder, the admin sheet.
 *   PRIVATE_FOLDER_ID, STAFF_SHEET_ID   made by setup(): the OnTime (private) folder and the Staff sheet in it.
 *     (Version 0.2.0 kept the sheet in My Drive, in PASSWORDS_SHEET_ID: it's still read, and setup() moves both.)
 *   undoneIn:<event id>   kept for a while after a sign-in is undone, so a retried undo can't delete the trip.
 *   createClass:<request id>   what became of one attempt to set up a class, so a retry never builds a second sheet.
 *     closeOut() clears both kinds after a day.
 *
 * Entry points: doGet (a health check), doPost (every page request: JSON in, JSON out), setup() (run once from the
 * editor), closeOut() (an hourly trigger), shareWithAdmins() (run after adding an admin). Deployment: apps-script/README.md.
 *
 * Rules for this file: the top level holds only constants of plain values and function declarations (the demo loads
 * it as an ordinary <script>, and nothing may run when it loads); the time comes only from now_(), which tests and the
 * demo replace; dates from a sheet are recognised with isDate_(), never instanceof; and no formula's result is ever
 * read back (everything the script needs is a value it wrote itself).
 *
 * Apps Script methods this file calls (dev/google-mock.js implements these; keep the list current):
 *   SpreadsheetApp: create, openById, flush, newConditionalFormatRule, RecalculationInterval.MINUTE
 *     ConditionalFormatRuleBuilder: whenFormulaSatisfied, setBackground, setFontColor, setRanges, build
 *     Spreadsheet: getId, getUrl, getName, rename, getSheets, getSheetByName, insertSheet, setSpreadsheetTimeZone,
 *       setRecalculationInterval
 *     Sheet: getName, setName, getRange, getLastRow, getMaxRows, appendRow, deleteRow, insertRowsAfter,
 *       setFrozenRows, setColumnWidth, setColumnWidths, setConditionalFormatRules, protect
 *     Protection: setWarningOnly, setDescription
 *     Range: getValues, setValues, getValue, setValue, setNumberFormat, setFontWeight, setFontSize, setFontColor,
 *       setWrap, insertCheckboxes, clearContent, getRow, createTextFinder
 *     TextFinder: matchEntireCell, findNext, findAll
 *   DriveApp: createFolder, getFolderById, getFileById
 *     Folder: getId, getUrl, createFolder, addEditor   File: moveTo, addEditor
 *   LockService: getScriptLock   Lock: tryLock, releaseLock
 *   CacheService: getScriptCache   Cache: get, put, remove
 *   PropertiesService: getScriptProperties
 *     Properties: getProperties, getProperty, setProperty, setProperties, deleteProperty
 *   UrlFetchApp: fetch   HTTPResponse: getResponseCode, getContentText
 *   Utilities: computeHmacSha256Signature, base64EncodeWebSafe, base64DecodeWebSafe, newBlob (Blob: getDataAsString),
 *     getUuid, formatDate (patterns yyyy-MM-dd and HH:mm only)
 *   Session: getScriptTimeZone, getEffectiveUser (User: getEmail)
 *   ScriptApp: requireAllScopes, AuthMode.FULL, getProjectTriggers (Trigger: getHandlerFunction), deleteTrigger,
 *     newTrigger (timeBased, everyHours, create)
 *   ContentService: createTextOutput (TextOutput: setMimeType), MimeType.JSON
 *   console: log, error
 */

const APP_NAME = 'OnTime';
const APP_VERSION = '0.3.0';

const DEFAULT_LATE_MINUTES = 7;
const DEFAULT_VERY_LATE_MINUTES = 14;
const DEFAULT_CLOSE_OUT = '17:00';
const SESSION_MS = 43200000;            // a session lasts 12 hours
const REMEMBER_MS = 2592000000;         // … or 30 days: a password sign-in that ticked "Keep me signed in"
const PASSWORD_MIN = 8;                 // shorter passwords in the Staff sheet don't work (setup says which)
const PASSWORD_MAX = 200;
const PASSWORD_TRIES = 5;               // the 5th wrong password for one email in 10 minutes locks that email's
const PASSWORD_LOCK_MS = 600000;        // password sign-in for 10 minutes (Google sign-in still works)
const PASSWORD_TRIES_PREFIX = 'pwTries:';
const CLOCK_TOLERANCE_MS = 600000;      // without a send time, a tap's time is kept if within 10 minutes of the script's
const UNDO_IN_MS = 1800000;             // a sign-in can be undone for 30 minutes
const UNDO_MARK_PREFIX = 'undoneIn:';
const UNDO_MARK_MS = 86400000;          // undo and createClass marks older than a day are cleared by closeOut()
const CREATE_MARK_PREFIX = 'createClass:';
const CREATE_STALE_MS = 420000;         // a class still "being built" after 7 minutes was cut off (a run lasts 6 at most)
const LOCK_MS = 15000;
const REGISTER_LOCK_MS = 30000;         // a class sheet already built waits longer for the lock than a tap does
const CLOSE_OUT_LOCK_MS = 30000;
const STUCK_ROW_MS = 259200000;         // closeOut stops waiting for a class sheet that won't open after 3 days
const NEW_TABS_PER_OPEN = 5;            // student tabs getClass makes in one go (the rest on the next open)
const MAX_BODY_CHARS = 200000;
const SPARE_ROWS = 20;                  // tabs that grow keep at least this many empty, formatted rows below the data
const GROW_ROWS = 500;

const MAX_CLASS_NAME = 80;
const MAX_ROOM = 20;
const MAX_BLOCK = 10;
const MAX_TEACHER_NAME = 60;
const MAX_STUDENT_NAME = 100;
const MAX_STUDENTS = 200;
const MAX_COMMENT = 500;
const MAX_TAB_NAME = 90;

const TAB_OPEN = 'Signed out now';
const TAB_CLASSROOMS = 'Classrooms';
const TAB_ADMINS = 'Admins';
const TAB_SETTINGS = 'Settings';
const ADMIN_TABS = ['Signed out now', 'Classrooms', 'Admins', 'Settings'];
const CLASS_TABS = ['Summary', 'Log', 'Roster', 'Days'];

const OPEN_HEADERS = ['Student', 'Student email', 'Teacher', 'Class', 'Room', 'Out at', 'Minutes out', 'Status',
  'Class sheet', 'Event ID', 'Class ID'];
const CLASSROOMS_HEADERS = ['Teacher', 'Teacher email', 'Class', 'Room', 'Sheet', 'Students', 'Class days', 'Sign-outs',
  'Late (unexcused)', 'Very late (unexcused)', 'Late excused', 'Out now', 'Last sign-out', 'Created', 'Class ID', 'Sheet ID',
  'Block'];
const CLASSROOMS_BLOCK_COL = 17;   // Q: last, so a Classrooms tab made before it existed keeps every other column
const ADMINS_HEADERS = ['Email', 'Note'];
const PRIVATE_FOLDER_NAME = 'OnTime (private)';
const STAFF_SHEET_NAME = 'OnTime Staff (keep private)';
const TAB_STAFF = 'Staff';
const STAFF_HEADERS = ['Email', 'Password (optional)', 'Name', 'Note'];
const SUMMARY_HEADERS = ['Name', 'Email', 'Days since last sign-out', 'Sign-outs', 'Late (unexcused)',
  'Very late (unexcused)', 'Late excused', 'Sign-outs per class day', 'Late unexcused %', 'Very late unexcused %'];
const LOG_HEADERS = ['Date', 'Student', 'Email', 'Out', 'In', 'Minutes', 'Result', 'Excused', 'Comment', 'Event ID'];
const ROSTER_HEADERS = ['Name', 'Email'];
const DAYS_HEADERS = ['Date', 'How'];
const STUDENT_TRIP_HEADERS = ['Date', 'Out', 'In', 'Minutes', 'Result', 'Excused', 'Comment'];

const ROSTER_NOTE = 'Add or remove students here. OnTime picks up changes the next time the class opens.';
const SETTINGS_NOTE = 'Change these and OnTime uses the new values on the next sign-in. Write the close-out time like 17:00 or 5:00 PM.';
const STAFF_NOTE = 'One row per staff member who may set up classes in OnTime (admins, on the Admins tab of the ' +
  'OnTime Admin sheet, may too). Password: optional, for signing in without Google, for example on a phone that ' +
  "isn't signed in to their school account: at least 8 characters, and not one they use anywhere else. Leave it blank " +
  'for Google sign-in only. Name: optional, shown in OnTime. Changing a password, or deleting the row, signs that ' +
  "teacher out of every device that used the password. Keep this sheet private: don't share it or its folder, " +
  "OnTime (private), and don't move it into the OnTime folder, which every admin can open.";
const SUMMARY_PROTECTION = 'OnTime keeps this tab up to date';
const AUTO_CLOSED = 'Not signed back in (closed automatically)';

const COLORS = {
  outText: '#14532d', outFill: '#dcf3e4',
  lateText: '#7a3e00', lateFill: '#fde4c8', lateExcusedFill: '#fdf1e3',
  veryLateText: '#7f1d1d', veryLateFill: '#f9d4d1', veryLateExcusedFill: '#fcebea',
  grey: '#999999',
};

const FORMAT_DATE = 'ddd, d mmm yyyy';
const FORMAT_DATE_TIME = 'ddd, d mmm yyyy h:mm am/pm';
const FORMAT_TIME = 'h:mm am/pm';
const FORMAT_TIME_SECONDS = 'h:mm:ss am/pm';

const ACTIONS = ['me', 'createClass', 'getClass', 'tripOut', 'tripIn', 'tripUpdate', 'tripUndo', 'getOut'];

const MSG = {
  badRequest: "OnTime couldn't read that request.",
  tooLarge: 'That request is too large for OnTime.',
  unknownAction: "OnTime's script doesn't know that request. Reload the page to get the latest OnTime.",
  server: "Something went wrong in OnTime's script. Try again.",
  busy: 'OnTime is busy with another change. Try again in a moment.',
  stillCreating: 'OnTime is still creating this class. Wait a moment, then check your classes.',
  noClientId: "OnTime's script isn't set up yet: add GOOGLE_CLIENT_ID.",
  notSetUp: "OnTime's script isn't set up yet: run setup in the script editor.",
  notAuthorized: "OnTime's script can't check sign-ins yet: run setup in the script editor and allow every permission.",
  googleUnreachable: "OnTime couldn't reach Google to check the sign-in. Try again.",
  signInFailed: "Google didn't confirm this sign-in. Try signing in again.",
  wrongDomain: 'Sign in with your school Google account.',
  sessionOver: 'Your sign-in has run out. Sign in again.',
  passwordsOff: "Password sign-in isn't turned on for OnTime. Sign in with Google.",
  passwordWrong: "That email and password don't match. If you don't have an OnTime password, ask an OnTime admin " +
    'for one, or sign in with Google.',
  passwordChanged: 'Your OnTime password was changed or removed. Sign in again.',
  noStaffSheet: "OnTime can't open its staff sheet. Sign in with Google, or ask an OnTime admin to run setup.",
  notStaff: "Only staff on OnTime's staff list can set up classes. Ask an OnTime admin to add you to it.",
  noClassId: 'The request has no class.',
  noClass: "OnTime can't find this class. It may have been removed from the admin sheet.",
  otherTeacher: 'This class belongs to another teacher.',
  noSheet: "OnTime can't open this class's sheet. It may have been deleted.",
  noEventId: "This change has no valid ID, so OnTime can't save it safely.",
  noRequestId: "This setup has no valid ID, so OnTime can't create the class safely. Reload the page and try again.",
  noStudentEmail: 'This sign-out has no valid student email.',
  notOnRoster: "This student isn't on the class's Roster tab.",
  noTrip: "This trip isn't in the class's Log any more.",
  noOutTime: "This trip has no Out time in the Log, so OnTime can't time it.",
  onlyLate: 'Only late trips can be excused.',
  excusedFlag: 'Excused must be on or off.',
  commentText: 'A comment must be text.',
  commentLength: 'A comment can be up to 500 characters.',
  tooLateToUndo: "This trip can't be undone any more; edit it in the Log.",
  teachersAndAdmins: 'This page is for teachers and administrators.',
  className: 'Give the class a name, up to 80 characters.',
  room: 'The room can be up to 20 characters.',
  block: 'The block can be up to 10 letters or digits, for example CD.',
  teacherName: 'Add your name as students know it, up to 60 characters.',
  noStudents: 'Add at least one student to the roster.',
  tooManyStudents: 'A class can have up to 200 students.',
};

// ------------------------------------------------------------------------------------------------
// The clock and the timing rule (the page's src/timing.js applies the same rule; test/parity.test.js checks they agree)

/** The only place this file reads the clock. Tests and the demo replace it to move time. */
function now_() { return new Date(); }

/** 'Very late' from veryLateMinutes, 'Late' from lateMinutes, else 'On time'. 6:59 is on time and 7:00 late, at 7 / 14. */
function resultFor_(elapsedMs, lateMinutes, veryLateMinutes) {
  const late = typeof lateMinutes === 'number' ? lateMinutes : DEFAULT_LATE_MINUTES;
  const veryLate = typeof veryLateMinutes === 'number' ? veryLateMinutes : DEFAULT_VERY_LATE_MINUTES;
  if (elapsedMs >= veryLate * 60000) return 'Very late';
  if (elapsedMs >= late * 60000) return 'Late';
  return 'On time';
}

// ------------------------------------------------------------------------------------------------
// Web app entry points

/** A health check: opening the /exec address shows this. */
function doGet(e) {
  return json_({ ok: true, app: APP_NAME, version: APP_VERSION });
}

/** Every page request. Always answers JSON; never a stack trace. */
function doPost(e) {
  let answer;
  try {
    answer = handle_(e);
  } catch (err) {
    answer = errorAnswer_(err);
  }
  return json_(answer);
}

function handle_(e) {
  const body = parseBody_(e);
  const req = newRequest_();
  const answer = route_(req, body);
  return Object.assign({ ok: true }, answer, { serverTime: now_().toISOString() });
}

function route_(req, body) {
  const action = body.action;
  if (action === 'session') return startSession_(req, body.idToken);
  if (action === 'passwordSession') return passwordSession_(req, body);
  if (ACTIONS.indexOf(action) === -1) throw fail_('bad-request', MSG.unknownAction);
  const user = signedInUser_(req, body.session);
  if (action === 'me') return home_(req, user);
  if (action === 'createClass') return createClass_(req, user, body);
  if (action === 'getClass') return getClass_(req, user, body);
  if (action === 'tripOut') return tripOut_(req, user, body);
  if (action === 'tripIn') return tripIn_(req, user, body);
  if (action === 'tripUpdate') return tripUpdate_(req, user, body);
  if (action === 'tripUndo') return tripUndo_(req, user, body);
  return getOut_(req, user);
}

function parseBody_(e) {
  const text = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (!text) throw fail_('bad-request', MSG.badRequest);
  if (text.length > MAX_BODY_CHARS) throw fail_('bad-request', MSG.tooLarge);
  let body;
  try {
    body = JSON.parse(text);
  } catch (err) {
    throw fail_('bad-request', MSG.badRequest);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.action !== 'string') {
    throw fail_('bad-request', MSG.badRequest);
  }
  return body;
}

/** One request's memo: the script properties, and each spreadsheet and tab opened at most once. */
function newRequest_() {
  return { props: PropertiesService.getScriptProperties().getProperties() || {}, spreadsheets: {}, tabs: {}, memo: {} };
}

function json_(obj) {
  const out = ContentService.createTextOutput(JSON.stringify(obj));
  out.setMimeType(ContentService.MimeType.JSON);
  return out;
}

/** An error the page may show: a code and a plain sentence written in this file. */
function fail_(code, message) {
  const err = new Error(message);
  err.ontimeCode = code;
  return err;
}

/** Only messages written in this file reach the page; anything Google throws becomes the generic line, and is logged. */
function errorAnswer_(err) {
  if (err && err.ontimeCode) return { ok: false, code: err.ontimeCode, error: err.message };
  console.error('OnTime request failed: ' + (err && err.stack ? err.stack : err));
  return { ok: false, code: 'server', error: MSG.server };
}

function prop_(req, key) {
  return str_(req.props[key]).trim();
}

/**
 * Runs fn under the script lock (waiting up to waitMs, 15 s by default), or answers busy. Keep what runs inside short:
 * every teacher's taps wait for it.
 */
function locked_(fn, waitMs) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs || LOCK_MS)) throw fail_('busy', MSG.busy);
  try {
    return fn();
  } finally {
    unlock_(lock);
  }
}

/**
 * Saves every sheet write still waiting, then releases the lock. Apps Script holds writes back until the next read or
 * the end of the run, so without the flush the next request could take the lock and read the sheets as they were
 * (and, say, add a second Signed out now row). Runs even when fn failed partway, so what it did write is saved.
 */
function unlock_(lock) {
  try {
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------------------------------------
// Sign-in and sessions

/** Checks a Google ID token with Google, then answers a session of OnTime's own and the user's home data. */
function startSession_(req, idToken) {
  const clientId = prop_(req, 'GOOGLE_CLIENT_ID');
  if (!clientId) throw fail_('server', MSG.noClientId);
  const secret = prop_(req, 'SESSION_SECRET');
  if (!secret) throw fail_('server', MSG.notSetUp);
  const who = checkIdToken_(idToken, clientId, allowedDomain_(req));
  const expiresAt = now_().getTime() + SESSION_MS;
  const token = makeSessionToken_({ e: who.email, n: who.name, x: expiresAt }, secret);
  return Object.assign({ session: { token: token, expiresAt: expiresAt } }, home_(req, who));
}

function allowedDomain_(req) {
  return domainOf_(prop_(req, 'ALLOWED_DOMAIN'));
}

function domainOf_(value) {
  return str_(value).trim().toLowerCase().replace(/^@/, '');
}

function checkIdToken_(idToken, clientId, allowedDomain) {
  if (typeof idToken !== 'string' || !idToken || idToken.length > 8192) throw fail_('auth', MSG.signInFailed);
  if (!looksLikeIdToken_(idToken, clientId)) throw fail_('auth', MSG.signInFailed);
  let res;
  try {
    res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
      { muteHttpExceptions: true });
  } catch (err) {
    const why = err && err.message ? err.message : String(err);
    console.error('OnTime could not reach Google tokeninfo: ' + why);
    // A permission left unticked at setup reads like a network failure unless it's told apart.
    if (/permission/i.test(why)) throw fail_('server', MSG.notAuthorized);
    throw fail_('server', MSG.googleUnreachable);
  }
  if (res.getResponseCode() !== 200) throw fail_('auth', MSG.signInFailed);
  let info;
  try {
    info = JSON.parse(res.getContentText());
  } catch (err) {
    throw fail_('auth', MSG.signInFailed);
  }
  if (!info || typeof info !== 'object') throw fail_('auth', MSG.signInFailed);
  if (info.aud !== clientId) throw fail_('auth', MSG.signInFailed);
  if (info.iss !== 'accounts.google.com' && info.iss !== 'https://accounts.google.com') throw fail_('auth', MSG.signInFailed);
  if (info.email_verified !== 'true' && info.email_verified !== true) throw fail_('auth', MSG.signInFailed);
  if (!(Number(info.exp) * 1000 > now_().getTime())) throw fail_('auth', MSG.signInFailed);
  const email = normEmail_(info.email);
  if (!isEmail_(email)) throw fail_('auth', MSG.signInFailed);
  if (allowedDomain) {
    const hd = typeof info.hd === 'string' ? info.hd.trim().toLowerCase() : '';
    if (hd !== allowedDomain && !endsWith_(email, '@' + allowedDomain)) throw fail_('auth', MSG.wrongDomain);
  }
  const name = typeof info.name === 'string' ? oneLine_(info.name).slice(0, MAX_STUDENT_NAME) : '';
  return { email: email, name: name || email.split('@')[0] };
}

/**
 * A free first look at an ID token, before spending one of the day's URL fetches on Google's check: three base64url
 * parts, and claims that say they're for OnTime's client, from Google, and not expired. Nothing here is verified
 * (anyone can write such claims), so tokeninfo stays the real check; this only turns junk away for nothing.
 */
function looksLikeIdToken_(idToken, clientId) {
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts.every(function (p) { return /^[A-Za-z0-9_-]+$/.test(p); })) return false;
  let claims;
  try {
    let payload = parts[1];
    while (payload.length % 4) payload += '=';
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(payload)).getDataAsString());
  } catch (err) {
    return false;
  }
  if (!claims || typeof claims !== 'object') return false;
  if (claims.aud !== clientId) return false;
  if (claims.iss !== 'accounts.google.com' && claims.iss !== 'https://accounts.google.com') return false;
  return Number(claims.exp) * 1000 > now_().getTime();
}

/**
 * Signs in with an email and an OnTime password from the private Staff sheet, for a device that isn't signed in to
 * the school's Google account. The same session as a Google sign-in, except that it carries a mark of the password, so
 * changing or deleting the teacher's row ends it on every device (signedInUser_ checks), and that remember: true keeps
 * it for 30 days instead of 12 hours. Five wrong passwords for one email in 10 minutes lock that email's password
 * sign-in for 10 minutes, the right password included. "No such email" and "wrong password" answer alike, and count
 * alike, so the answer never tells who has a password.
 */
function passwordSession_(req, body) {
  const secret = prop_(req, 'SESSION_SECRET');
  if (!secret) throw fail_('server', MSG.notSetUp);
  const email = normEmail_(body.email);
  const typed = typeof body.password === 'string' ? body.password.trim() : '';
  if (!isEmail_(email) || !typed || typed.length > PASSWORD_MAX) throw fail_('auth', MSG.passwordWrong);
  const list = staff_(req);
  const entries = list ? list.passwords : null;
  if (!entries || !Object.keys(entries).length) throw fail_('auth', MSG.passwordsOff);
  const entry = entries[email] || null;

  // Counted under the lock, so a burst of guesses sent at once can't all slip in before the count catches up. The
  // cache key is a signature of the email, so the cache never holds an address.
  const key = PASSWORD_TRIES_PREFIX + signature_(email, secret);
  const verdict = locked_(function () {
    const cache = CacheService.getScriptCache();
    const now = now_().getTime();
    let tries = readTries_(cache.get(key));
    if (tries.until > now) return { lockedMs: tries.until - now };
    if (entry && sameText_(entry.password, typed)) {
      if (tries.n) cache.remove(key);
      return { ok: true };
    }
    if (!(now - tries.first < PASSWORD_LOCK_MS)) tries = { n: 0, first: now, until: 0 };
    tries.n++;
    if (tries.n >= PASSWORD_TRIES) tries.until = now + PASSWORD_LOCK_MS;
    cache.put(key, JSON.stringify(tries), Math.ceil(PASSWORD_LOCK_MS / 1000));
    return tries.until ? { lockedMs: PASSWORD_LOCK_MS } : { ok: false };
  });
  if (verdict.lockedMs) {
    const minutes = Math.max(1, Math.ceil(verdict.lockedMs / 60000));
    throw fail_('locked', 'Too many wrong passwords for this email. Try again in ' + minutes +
      (minutes === 1 ? ' minute' : ' minutes') + ', or sign in with Google.');
  }
  if (!verdict.ok) throw fail_('auth', MSG.passwordWrong);

  const who = { email: email, name: entry.name || email.split('@')[0] };
  const expiresAt = now_().getTime() + (body.remember === true ? REMEMBER_MS : SESSION_MS);
  const token = makeSessionToken_({ e: who.email, n: who.name, x: expiresAt, p: passwordMark_(email, entry.password, secret) }, secret);
  return Object.assign({ session: { token: token, expiresAt: expiresAt } }, home_(req, who));
}

function readTries_(text) {
  let t = null;
  try {
    t = text ? JSON.parse(text) : null;
  } catch (err) {
    t = null;
  }
  if (!t || typeof t !== 'object') return { n: 0, first: 0, until: 0 };
  return { n: Number(t.n) || 0, first: Number(t.first) || 0, until: Number(t.until) || 0 };
}

/**
 * A mark of one teacher's current password, kept in their password sessions: it changes when the password does. A
 * signature, so it tells nothing about the password, even to someone holding the token.
 */
function passwordMark_(email, password, secret) {
  return signature_(asciiJson_(['password', email, password]), secret).slice(0, 22);
}

/**
 * The Staff sheet's working rows, or null when there is no Staff sheet yet (setup makes it): staff, by email
 * ({ name }), everyone who may set up classes besides the admins; and passwords, by email ({ password, name }), the
 * staff with a working OnTime password. Read once per request.
 */
function staff_(req) {
  if (req.memo.staff === undefined) {
    const id = staffSheetId_(req);
    let list = null;
    if (id) {
      let ss;
      try {
        ss = openSs_(req, id);
      } catch (err) {
        console.error('OnTime could not open the staff sheet: ' + (err && err.message ? err.message : err));
        throw fail_('server', MSG.noStaffSheet);
      }
      list = readStaff_(ss, allowedDomain_(req));
    }
    req.memo.staff = list;
  }
  return req.memo.staff;
}

/** STAFF_SHEET_ID, or PASSWORDS_SHEET_ID from version 0.2.0 until setup has run again. */
function staffSheetId_(req) {
  return prop_(req, 'STAFF_SHEET_ID') || prop_(req, 'PASSWORDS_SHEET_ID');
}

/**
 * The rows of the staff sheet's first tab (found by position, so renaming it changes nothing) that work: a valid
 * email, from the school's domain when ALLOWED_DOMAIN is set. The first row for an email counts. A password is
 * optional; one shorter than 8 characters (or longer than 200) doesn't work, but its row still counts as staff. Also
 * answers what was left out, for setup to report.
 */
function readStaff_(ss, domain) {
  const staff = Object.create(null);
  const passwords = Object.create(null);
  const skipped = { badEmail: 0, otherDomain: 0, badPassword: 0, duplicate: 0 };
  rowsOf_(ss.getSheets()[0], 2, 3).forEach(function (v) {
    if (!str_(v[0]).trim() && !str_(v[1]).trim()) return;   // a blank row
    const email = normEmail_(v[0]);
    const password = typeof v[1] === 'number' ? String(v[1]) : typeof v[1] === 'string' ? v[1].trim() : '';
    if (!isEmail_(email)) { skipped.badEmail++; return; }
    if (domain && !endsWith_(email, '@' + domain)) { skipped.otherDomain++; return; }
    if (staff[email]) { skipped.duplicate++; return; }
    const name = oneLine_(v[2]).slice(0, MAX_TEACHER_NAME);
    staff[email] = { name: name };
    if (!password) return;
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) { skipped.badPassword++; return; }
    passwords[email] = { password: password, name: name };
  });
  return { staff: staff, passwords: passwords, skipped: skipped };
}

/** Admins, and the staff on the Staff sheet, may set up classes. */
function canCreateClasses_(req, email) {
  if (isAdmin_(req, email)) return true;
  const list = staff_(req);
  return !!(list && list.staff[email]);
}

/** payload.signature, both web-safe base64. The payload is ASCII-only JSON, so no character set can garble a name. */
function makeSessionToken_(data, secret) {
  const payload = Utilities.base64EncodeWebSafe(asciiJson_(data));
  return payload + '.' + signature_(payload, secret);
}

function signature_(payload, secret) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, secret));
}

/**
 * The signed-in user ({ email, name }) from a session token, or auth. Never trusts anything the token doesn't sign. A
 * password session also needs the teacher's password to be the one it was made with, so it ends, everywhere, as soon
 * as their password in the Staff sheet changes or goes.
 */
function signedInUser_(req, token) {
  const secret = prop_(req, 'SESSION_SECRET');
  if (!secret) throw fail_('server', MSG.notSetUp);
  const data = readSessionToken_(token, secret);
  if (!data) throw fail_('auth', MSG.sessionOver);
  if (data.mark) {
    const list = staff_(req);
    const entry = list ? list.passwords[data.email] : null;
    if (!entry || !sameText_(passwordMark_(data.email, entry.password, secret), data.mark)) {
      throw fail_('auth', MSG.passwordChanged);
    }
  }
  return { email: data.email, name: data.name };
}

function readSessionToken_(token, secret) {
  if (typeof token !== 'string' || token.length < 3 || token.length > 4096) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 1 || dot === token.length - 1) return null;
  const payload = token.slice(0, dot);
  if (!sameText_(signature_(payload, secret), token.slice(dot + 1))) return null;
  let data;
  try {
    data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(payload)).getDataAsString());
  } catch (err) {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const email = normEmail_(data.e);
  if (!isEmail_(email) || typeof data.x !== 'number' || !(data.x > now_().getTime())) return null;
  if (data.p !== undefined && (typeof data.p !== 'string' || !data.p)) return null;
  const name = typeof data.n === 'string' ? oneLine_(data.n) : '';
  return { email: email, name: name || email.split('@')[0], mark: data.p || '' };
}

/** Compares every character, so the time taken doesn't tell how much of a forged signature was right. */
function sameText_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** JSON with every non-ASCII character written as \uXXXX (JSON.parse reads it back the same). */
function asciiJson_(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, function (c) {
    return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4);
  });
}

// ------------------------------------------------------------------------------------------------
// me, and the home data the session answer shares

function home_(req, user) {
  const isAdmin = isAdmin_(req, user.email);
  const answer = {
    user: { email: user.email, name: user.name, isAdmin: isAdmin },
    classes: classesFor_(req, user.email).map(classInfo_),
    thresholds: thresholds_(req),
  };
  if (isAdmin) answer.adminSheetUrl = adminSs_(req).getUrl();
  // For the setup page, so a teacher who isn't on the staff list learns it before typing a roster. Left out when the
  // Staff sheet won't open: that mustn't stop anyone signing in, and createClass says what's wrong.
  try {
    answer.user.canCreateClasses = canCreateClasses_(req, user.email);
  } catch (err) {
    if (!err || err.ontimeCode !== 'server') throw err;
  }
  return answer;
}

// ------------------------------------------------------------------------------------------------
// The admin sheet

function adminSs_(req) {
  const id = prop_(req, 'ADMIN_SHEET_ID');
  if (!id) throw fail_('server', MSG.notSetUp);
  try {
    return openSs_(req, id);
  } catch (err) {
    console.error('OnTime could not open the admin sheet: ' + (err && err.message ? err.message : err));
    throw fail_('server', "OnTime can't open its admin sheet. Run setup in the script editor.");
  }
}

function openSs_(req, id) {
  if (!req.spreadsheets[id]) req.spreadsheets[id] = SpreadsheetApp.openById(id);
  return req.spreadsheets[id];
}

function tab_(req, ss, name) {
  const key = ss.getId() + '\n' + name;
  if (!req.tabs[key]) req.tabs[key] = ss.getSheetByName(name);
  return req.tabs[key];
}

/**
 * A tab of the admin sheet, or a plain error. Not "run setup": setup would make the tab again, empty, and Classrooms and
 * Signed out now are OnTime's only list of classes and of open trips, so the old tab must come back instead.
 */
function adminTab_(req, name) {
  const sheet = tab_(req, adminSs_(req), name);
  if (!sheet) {
    throw fail_('server', 'The OnTime Admin sheet has no "' + name + '" tab. Rename it back, or restore it from the sheet\'s version history.');
  }
  return sheet;
}

function admins_(req) {
  if (!req.memo.admins) {
    req.memo.admins = rowsOf_(adminTab_(req, TAB_ADMINS), 2, 1).map(function (v) { return normEmail_(v[0]); }).filter(isEmail_);
  }
  return req.memo.admins;
}

function isAdmin_(req, email) {
  return admins_(req).indexOf(email) !== -1;
}

/** The Settings tab: thresholds (B2, B3) and close-out time (B4), with the defaults for anything that doesn't make sense. */
function settings_(req) {
  if (!req.memo.settings) {
    let late = DEFAULT_LATE_MINUTES;
    let veryLate = DEFAULT_VERY_LATE_MINUTES;
    let closeOutAt = DEFAULT_CLOSE_OUT;
    const sheet = tab_(req, adminSs_(req), TAB_SETTINGS);
    if (sheet) {
      const v = sheet.getRange('B2:B4').getValues();
      // Real numbers only, so the script agrees with the In use formulas (ISNUMBER) that the sheet's Status column reads.
      const a = typeof v[0][0] === 'number' ? v[0][0] : NaN;
      const b = typeof v[1][0] === 'number' ? v[1][0] : NaN;
      if (a > 0 && b > 0 && b > a) {
        late = a;
        veryLate = b;
      }
      closeOutAt = closeOutTime_(v[2][0], tz_(req)) || DEFAULT_CLOSE_OUT;
    }
    req.memo.settings = { thresholds: { lateMinutes: late, veryLateMinutes: veryLate }, closeOut: closeOutAt };
  }
  return req.memo.settings;
}

function thresholds_(req) {
  const t = settings_(req).thresholds;
  return { lateMinutes: t.lateMinutes, veryLateMinutes: t.veryLateMinutes };
}

/**
 * 'HH:MM' from a text cell, 24-hour (17:00) or 12-hour (5:00 PM, 4:30pm, 4:30 p.m.), or from a time cell (a Date);
 * '' if it's none of these.
 */
function closeOutTime_(v, tz) {
  if (isDate_(v)) return isFinite(v.getTime()) ? Utilities.formatDate(v, tz, 'HH:mm') : '';
  const m = /^\s*(\d{1,2}):(\d{2})\s*(?:([AaPp])\.?\s*[Mm]\.?)?\s*$/.exec(str_(v));
  if (!m || Number(m[2]) > 59) return '';
  let hour = Number(m[1]);
  if (m[3]) {
    if (hour < 1 || hour > 12) return '';
    hour = hour % 12 + (/p/i.test(m[3]) ? 12 : 0);
  } else if (hour > 23) {
    return '';
  }
  return ('0' + hour).slice(-2) + ':' + m[2];
}

function tz_(req) {
  if (!req.memo.tz) req.memo.tz = Session.getScriptTimeZone();
  return req.memo.tz;
}

// ------------------------------------------------------------------------------------------------
// Classes (the Classrooms tab is OnTime's list of classes, found by Class ID)

function classrooms_(req) {
  if (!req.memo.classrooms) {
    req.memo.classrooms = rowsOf_(adminTab_(req, TAB_CLASSROOMS), 2, CLASSROOMS_BLOCK_COL).map(function (v, i) {
      return {
        row: i + 2,
        teacherName: str_(v[0]).trim(),
        teacherEmail: normEmail_(v[1]),
        name: str_(v[2]).trim(),
        room: str_(v[3]).trim(),
        students: number_(v[5]) || 0,
        days: number_(v[6]) || 0,
        created: isDate_(v[13]) && isFinite(v[13].getTime()) ? v[13] : null,
        classId: str_(v[14]).trim(),
        sheetId: str_(v[15]).trim(),
        block: blockCode_(v[16]),
      };
    }).filter(function (c) { return c.classId && c.sheetId; });
  }
  return req.memo.classrooms;
}

/** The user's classes, newest first. */
function classesFor_(req, email) {
  return classrooms_(req).filter(function (c) { return c.teacherEmail === email; }).sort(function (a, b) {
    const ta = a.created ? a.created.getTime() : 0;
    const tb = b.created ? b.created.getTime() : 0;
    return tb - ta || b.row - a.row;
  });
}

function classInfo_(c) {
  return {
    classId: c.classId,
    name: c.name,
    room: c.room,
    teacherName: c.teacherName,
    teacherEmail: c.teacherEmail,
    sheetUrl: sheetUrl_(c.sheetId),
    studentCount: c.students,
    created: iso_(c.created),
    block: c.block || '',
  };
}

/** The class, if the user is its teacher; otherwise bad-request, not-found or forbidden. */
function teacherClass_(req, user, classId) {
  if (typeof classId !== 'string' || !classId.trim() || classId.length > 100) throw fail_('bad-request', MSG.noClassId);
  const id = classId.trim();
  const cls = classrooms_(req).filter(function (c) { return c.classId === id; })[0];
  if (!cls) throw fail_('not-found', MSG.noClass);
  if (cls.teacherEmail !== user.email) throw fail_('forbidden', MSG.otherTeacher);
  return cls;
}

function classSs_(req, cls) {
  try {
    return openSs_(req, cls.sheetId);
  } catch (err) {
    console.error('OnTime could not open a class sheet: ' + (err && err.message ? err.message : err));
    throw fail_('not-found', MSG.noSheet);
  }
}

function classTab_(req, ss, name) {
  const sheet = tab_(req, ss, name);
  if (!sheet) throw fail_('not-found', 'This class\'s sheet has no "' + name + '" tab. Put it back from the sheet\'s version history.');
  return sheet;
}

/**
 * The Roster tab's students with a valid email, in order, each email once, and no more than createClass allows (200):
 * a whole grade pasted in by mistake must not have getClass build hundreds of tabs.
 */
function readRoster_(req, ss) {
  const seen = Object.create(null);
  const students = [];
  rowsOf_(classTab_(req, ss, 'Roster'), 2, 2).forEach(function (v) {
    if (students.length >= MAX_STUDENTS) return;
    const email = normEmail_(v[1]);
    if (!isEmail_(email) || seen[email]) return;
    seen[email] = true;
    students.push({ name: oneLine_(v[0]) || email.split('@')[0], email: email });
  });
  return students;
}

// ------------------------------------------------------------------------------------------------
// createClass

function createClass_(req, user, body) {
  if (!canCreateClasses_(req, user.email)) throw fail_('forbidden', MSG.notStaff);
  const name = requiredText_(body.name, MAX_CLASS_NAME, MSG.className);
  const room = optionalText_(body.room, MAX_ROOM, MSG.room);
  const block = blockOf_(body.block);
  const teacherName = requiredText_(body.teacherName, MAX_TEACHER_NAME, MSG.teacherName);
  const students = cleanStudents_(body.students);
  // One ID per setup attempt, the same for every retry of it. Pages from before it was sent still work, unprotected.
  const requestId = body.requestId == null ? '' : requestId_(body.requestId);
  const classesFolder = folder_(req, 'CLASSES_FOLDER_ID');
  adminTab_(req, TAB_CLASSROOMS);   // fail before making anything if the admin sheet isn't there
  const thresholds = thresholds_(req);

  // A retry answers what the first try made, or busy while it's still building, never a second sheet.
  if (requestId) {
    const earlier = locked_(function () { return claimCreate_(req, user, requestId); });
    if (earlier) return { class: classInfo_(earlier) };
  }

  let cls;
  try {
    // Building the sheet touches only the new file, so it happens outside the lock: other teachers' taps don't wait.
    const classId = Utilities.getUuid();
    const ss = SpreadsheetApp.create('OnTime · ' + name + ' · ' + teacherName);
    const sheetId = ss.getId();
    const file = DriveApp.getFileById(sheetId);
    file.moveTo(classesFolder);
    ss.setSpreadsheetTimeZone(tz_(req));
    buildClassSheet_(ss, { name: name, room: room, teacherName: teacherName }, students, thresholds);
    shareWith_(file, user.email, 'class sheet', ownerEmail_());
    cls = {
      row: 0, classId: classId, name: name, room: room, teacherName: teacherName, teacherEmail: user.email,
      sheetId: sheetId, students: students.length, days: 0, created: new Date(now_().getTime()), block: block,
    };
    // Built: from here on, a retry only has to register it.
    if (requestId) writeCreateMark_(requestId, builtMark_(cls));
  } catch (err) {
    if (requestId) forgetCreateMark_(requestId);   // nothing was registered, so a retry starts over
    throw err;
  }
  locked_(function () { registerClass_(req, cls, requestId); }, REGISTER_LOCK_MS);
  return { class: classInfo_(cls) };
}

function requestId_(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(value)) throw fail_('bad-request', MSG.noRequestId);
  return value;
}

/**
 * Under the lock, what an earlier try of this setup left (read fresh: another try may have just changed it). Answers
 * the class to give back, or null after marking this try as the one building it. A try still building answers busy;
 * one cut off (no word for 7 minutes) is built again; one built but not yet registered is registered now.
 */
function claimCreate_(req, user, requestId) {
  const mark = readCreateMark_(requestId);
  const now = now_().getTime();
  if (mark && mark.email !== user.email) throw fail_('forbidden', MSG.otherTeacher);
  if (mark && mark.state === 'done') {
    req.memo.classrooms = null;
    const cls = classrooms_(req).filter(function (c) { return c.classId === mark.classId; })[0];
    if (cls) return cls;   // otherwise its row was deleted from Classrooms since, and the class is made again
  }
  if (mark && mark.state === 'built') {
    const built = classFromMark_(mark);
    registerClass_(req, built, requestId);
    return built;
  }
  if (mark && mark.state === 'building' && now - Number(mark.at) < CREATE_STALE_MS) throw fail_('busy', MSG.stillCreating);
  writeCreateMark_(requestId, { email: user.email, state: 'building', at: now });
  return null;
}

/** Adds the class to Classrooms, under the lock, unless another try of the same setup already did. */
function registerClass_(req, cls, requestId) {
  const mark = requestId ? readCreateMark_(requestId) : null;
  if (mark && mark.state === 'done' && mark.classId === cls.classId) return;
  appendClassroom_(req, cls);
  if (requestId) writeCreateMark_(requestId, { email: cls.teacherEmail, state: 'done', at: now_().getTime(), classId: cls.classId });
}

function readCreateMark_(requestId) {
  const raw = PropertiesService.getScriptProperties().getProperty(CREATE_MARK_PREFIX + requestId);
  if (!raw) return null;
  try {
    const mark = JSON.parse(raw);
    return mark && typeof mark === 'object' ? mark : null;
  } catch (err) {
    return null;
  }
}

function writeCreateMark_(requestId, mark) {
  PropertiesService.getScriptProperties().setProperty(CREATE_MARK_PREFIX + requestId, JSON.stringify(mark));
}

function forgetCreateMark_(requestId) {
  PropertiesService.getScriptProperties().deleteProperty(CREATE_MARK_PREFIX + requestId);
}

/** Everything needed to register a built sheet later, from the sheet's own values rather than a retry's. */
function builtMark_(cls) {
  return {
    email: cls.teacherEmail, state: 'built', at: now_().getTime(), classId: cls.classId, sheetId: cls.sheetId,
    name: cls.name, room: cls.room, teacherName: cls.teacherName, students: cls.students, created: cls.created.getTime(),
    block: cls.block,
  };
}

function classFromMark_(m) {
  return {
    row: 0, classId: str_(m.classId), name: str_(m.name), room: str_(m.room), teacherName: str_(m.teacherName),
    teacherEmail: str_(m.email), sheetId: str_(m.sheetId), students: Number(m.students) || 0, days: 0,
    created: new Date(Number(m.created) || now_().getTime()), block: blockCode_(m.block),
  };
}

function requiredText_(value, max, message) {
  const s = typeof value === 'string' ? oneLine_(value) : '';
  if (!s || s.length > max) throw fail_('bad-request', message);
  return s;
}

/**
 * The class's block from createClass: none, or a code such as "CD" (config.js's blocks name them; the script keeps
 * whatever code the page sends, so a school can change its blocks without a new script version).
 */
function blockOf_(value) {
  if (value == null || value === '') return '';
  const code = typeof value === 'string' ? blockCode_(value) : '';
  if (!code) throw fail_('bad-request', MSG.block);
  return code;
}

/** A block code as kept: letters and digits only, in capitals, so "cd" or "C/D" typed in Classrooms reads as "CD". */
function blockCode_(v) {
  const code = str_(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length <= MAX_BLOCK ? code : '';
}

function optionalText_(value, max, message) {
  if (value == null) return '';
  if (typeof value === 'number' && isFinite(value)) value = String(value);
  if (typeof value !== 'string') throw fail_('bad-request', message);
  const s = oneLine_(value);
  if (s.length > max) throw fail_('bad-request', message);
  return s;
}

/** Every student needs a name and a valid email; a repeated email keeps its first row. */
function cleanStudents_(list) {
  if (!Array.isArray(list) || !list.length) throw fail_('bad-request', MSG.noStudents);
  if (list.length > MAX_STUDENTS) throw fail_('bad-request', MSG.tooManyStudents);
  const seen = Object.create(null);
  const students = [];
  list.forEach(function (s, i) {
    const n = i + 1;
    if (!s || typeof s !== 'object') throw fail_('bad-request', 'Student ' + n + ' on the roster is missing.');
    const name = typeof s.name === 'string' ? oneLine_(s.name) : '';
    if (!name || name.length > MAX_STUDENT_NAME) throw fail_('bad-request', 'Student ' + n + ' needs a name, up to 100 characters.');
    const email = typeof s.email === 'string' ? normEmail_(s.email) : '';
    if (!isEmail_(email)) throw fail_('bad-request', 'Student ' + n + ' has no valid email address.');
    if (seen[email]) return;
    seen[email] = true;
    students.push({ name: name, email: email });
  });
  return students;
}

function folder_(req, key) {
  const id = prop_(req, key);
  if (!id) throw fail_('server', MSG.notSetUp);
  try {
    return DriveApp.getFolderById(id);
  } catch (err) {
    console.error('OnTime could not open its folder (' + key + '): ' + (err && err.message ? err.message : err));
    throw fail_('server', MSG.notSetUp);
  }
}

/** Shares a file or folder as Editor, unless it's the script's own account. A failure is logged, never fatal. */
function shareWith_(item, email, what, owner) {
  if (email === owner) return false;
  try {
    item.addEditor(email);
    return true;
  } catch (err) {
    console.error('OnTime could not share the ' + what + ' with ' + email + ': ' + (err && err.message ? err.message : err));
    return false;
  }
}

function ownerEmail_() {
  try {
    return normEmail_(Session.getEffectiveUser().getEmail());
  } catch (err) {
    return '';
  }
}

function appendClassroom_(req, cls) {
  const sheet = adminTab_(req, TAB_CLASSROOMS);
  const row = sheet.getLastRow() + 1;
  sheet.appendRow([
    text_(cls.teacherName), text_(cls.teacherEmail), text_(cls.name), text_(cls.room), hyperlink_(sheetUrl_(cls.sheetId)),
    cls.students, 0, 0, 0, 0, 0, outNowFormula_(row), '', cls.created, text_(cls.classId), text_(cls.sheetId),
    text_(cls.block),
  ]);
  // A Classrooms tab made before Block existed gets its header the first time a class is added.
  const head = sheet.getRange(1, CLASSROOMS_BLOCK_COL);
  if (!str_(head.getValue()).trim()) {
    head.setValue(CLASSROOMS_HEADERS[CLASSROOMS_BLOCK_COL - 1]);
    head.setFontWeight('bold');
  }
  req.memo.classrooms = null;
}

// ------------------------------------------------------------------------------------------------
// Building a class sheet (PRD "Class sheet"; every number in it is a formula over the Log)

function buildClassSheet_(ss, info, students, thresholds) {
  const summary = ss.getSheets()[0];
  summary.setName('Summary');
  // Every tab exists before any formula refers to it.
  const log = ss.insertSheet('Log', 1);
  const roster = ss.insertSheet('Roster', 2);
  const days = ss.insertSheet('Days', 3);
  buildLog_(log);
  buildRoster_(roster, students);
  buildDays_(days);
  buildSummary_(summary, info, students, thresholds);
  const taken = reservedTabNames_();
  students.forEach(function (s, i) {
    buildStudentTab_(insertStudentTab_(ss, s.name, 4 + i, taken), s);
  });
}

/** A new tab for a student. If Google refuses the name, a plainer one is used, so one odd name can't stop a class. */
function insertStudentTab_(ss, name, index, taken) {
  try {
    return ss.insertSheet(uniqueTabName_(name, taken), index);
  } catch (err) {
    const plain = str_(name).replace(/[^\p{L}\p{N} .-]+/gu, ' ');
    return ss.insertSheet(uniqueTabName_(plain, taken), index);
  }
}

function summaryTitle_(info) {
  return info.name + (info.room ? ' · Room ' + info.room : '') + ' · ' + info.teacherName;
}

function thresholdsLine_(t) {
  return 'Late from ' + t.lateMinutes + ' min, very late from ' + t.veryLateMinutes +
    ' min. These numbers update by themselves; to correct a trip, edit the Log.';
}

function buildSummary_(sheet, info, students, thresholds) {
  const rows = [
    padRow_([text_(summaryTitle_(info))], 10),
    // Whole columns, less the header: a day typed into a row inserted at the top of Days still counts.
    padRow_(['Class days', '=COUNTA(Days!A:A)-1'], 10),
    padRow_([thresholdsLine_(thresholds)], 10),
    SUMMARY_HEADERS.slice(),
  ].concat(students.map(function (s, i) { return summaryRow_(s, 5 + i); }));
  sheet.getRange(1, 1, rows.length, 10).setValues(rows);
  sheet.getRange('A1').setFontWeight('bold');
  sheet.getRange('A1').setFontSize(14);
  sheet.getRange('A4:J4').setFontWeight('bold');
  sheet.getRange('A4:J4').setWrap(true);
  sheet.setFrozenRows(4);
  // Plain numbers, set outright: Sheets would otherwise guess, and could show "days since" (a date minus a date) as a date.
  sheet.getRange('C5:G').setNumberFormat('0');
  sheet.getRange('H5:J').setNumberFormat('0%');
  sheet.setColumnWidth(1, 180);
  sheet.setColumnWidth(2, 220);
  sheet.setColumnWidths(3, 8, 110);
  sheet.protect().setWarningOnly(true).setDescription(SUMMARY_PROTECTION);
}

/** One Summary row: name and email, then formulas over the Log for row r. */
function summaryRow_(s, r) {
  const b = 'B' + r;
  const late = 'COUNTIFS(Log!C:C,' + b + ',Log!G:G,"Late")';
  const veryLate = 'COUNTIFS(Log!C:C,' + b + ',Log!G:G,"Very late")';
  const lateExcused = 'COUNTIFS(Log!C:C,' + b + ',Log!G:G,"Late",Log!H:H,TRUE)';
  const veryLateExcused = 'COUNTIFS(Log!C:C,' + b + ',Log!G:G,"Very late",Log!H:H,TRUE)';
  return [
    text_(s.name),
    text_(s.email),
    '=IF(D' + r + '=0,"",TODAY()-INT(MAXIFS(Log!D:D,Log!C:C,' + b + ')))',
    '=COUNTIFS(Log!C:C,' + b + ')',
    '=' + late + '-' + lateExcused,
    '=' + veryLate + '-' + veryLateExcused,
    '=' + lateExcused + '+' + veryLateExcused,
    '=IF($B$2=0,"",D' + r + '/$B$2)',
    '=IF(D' + r + '=0,"",E' + r + '/D' + r + ')',
    '=IF(D' + r + '=0,"",F' + r + '/D' + r + ')',
  ];
}

function buildLog_(sheet) {
  sheet.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS.slice()]);
  sheet.getRange('A1:J1').setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 130);
  sheet.setColumnWidth(2, 170);
  sheet.setColumnWidth(3, 220);
  sheet.setColumnWidth(9, 260);
  formatLog_(sheet);
}

/** The Log's formats and colours, over every row the tab has (run again after the tab grows). */
function formatLog_(sheet) {
  sheet.getRange('A2:J').setFontWeight('normal');
  sheet.getRange('A2:A').setNumberFormat(FORMAT_DATE);
  sheet.getRange('D2:E').setNumberFormat(FORMAT_TIME_SECONDS);
  sheet.getRange('F2:F').setNumberFormat('0.0');
  sheet.getRange('J:J').setFontColor(COLORS.grey);
  // From row 1, so a row inserted by hand at the top of the Log is inside the range and coloured too. The header's
  // own Result ("Result") never matches a rule.
  sheet.setConditionalFormatRules(tripRules_([sheet.getRange('A1:J')], '$G1', '$H1'));
}

/** Row colours for trips, most specific first: excused very late, excused late, very late, late, still out. */
function tripRules_(ranges, result, excused) {
  return [
    rule_('=AND(' + result + '="Very late",' + excused + '=TRUE)', COLORS.veryLateExcusedFill, null, ranges),
    rule_('=AND(' + result + '="Late",' + excused + '=TRUE)', COLORS.lateExcusedFill, null, ranges),
    rule_('=' + result + '="Very late"', COLORS.veryLateFill, COLORS.veryLateText, ranges),
    rule_('=' + result + '="Late"', COLORS.lateFill, COLORS.lateText, ranges),
    rule_('=' + result + '="Out"', COLORS.outFill, null, ranges),
  ];
}

function rule_(formula, background, fontColor, ranges) {
  let builder = SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground(background);
  if (fontColor) builder = builder.setFontColor(fontColor);
  return builder.setRanges(ranges).build();
}

function buildRoster_(sheet, students) {
  sheet.getRange(1, 1, 1, 3).setValues([ROSTER_HEADERS.concat([ROSTER_NOTE])]);
  sheet.getRange('A1:B1').setFontWeight('bold');
  sheet.setFrozenRows(1);
  if (students.length) {
    sheet.getRange(2, 1, students.length, 2).setValues(students.map(function (s) { return [text_(s.name), text_(s.email)]; }));
  }
  sheet.setColumnWidth(1, 200);
  sheet.setColumnWidth(2, 240);
}

function buildDays_(sheet) {
  sheet.getRange(1, 1, 1, 2).setValues([DAYS_HEADERS.slice()]);
  sheet.getRange('A1:B1').setFontWeight('bold');
  sheet.setFrozenRows(1);
  // Today goes in as plain text (yyyy-MM-dd), so the time zone can never shift it to another day.
  sheet.getRange('A2:A').setNumberFormat('@');
  sheet.setColumnWidth(1, 120);
  sheet.setColumnWidth(2, 160);
}

/**
 * A student's tab: name and email (B1 is the key OnTime finds the tab by), their Summary numbers, then their trips.
 * The formulas read whole columns, so a trip typed into a row inserted at the top of the Log still shows; the header
 * rows never match, since "Email" is never a student's email.
 */
function buildStudentTab_(sheet, s) {
  const rows = [
    padRow_([text_(s.name), text_(s.email)], 8),
    padRow_([], 8),
    SUMMARY_HEADERS.slice(2),
    padRow_(['=IFERROR(INDEX(Summary!C:J,MATCH($B$1,Summary!B:B,0)),"")'], 8),
    padRow_([], 8),
    padRow_(STUDENT_TRIP_HEADERS.slice(), 8),
    padRow_(['=IFERROR(SORT(FILTER({Log!A:A,Log!D:I},Log!C:C=$B$1),2,FALSE),"No trips yet")'], 8),
  ];
  sheet.getRange(1, 1, rows.length, 8).setValues(rows);
  sheet.getRange('A1').setFontWeight('bold');
  sheet.getRange('A1').setFontSize(14);
  sheet.getRange('A3:H3').setFontWeight('bold');
  sheet.getRange('A3:H3').setWrap(true);
  sheet.getRange('A6:G6').setFontWeight('bold');
  sheet.getRange('A4:E4').setNumberFormat('0');
  sheet.getRange('F4:H4').setNumberFormat('0%');
  sheet.getRange('A7:A').setNumberFormat(FORMAT_DATE);
  sheet.getRange('B7:C').setNumberFormat(FORMAT_TIME);
  sheet.getRange('D7:D').setNumberFormat('0.0');
  sheet.setConditionalFormatRules(tripRules_([sheet.getRange('A7:G')], '$E7', '$F7'));
}

function reservedTabNames_() {
  const taken = Object.create(null);
  CLASS_TABS.forEach(function (n) { taken[n.toLowerCase()] = true; });
  return taken;
}

/** The student's name, cut to 90 characters, with " (2)", " (3)"… if a tab already has it (tab names ignore case). */
function uniqueTabName_(name, taken) {
  const base = oneLine_(name).slice(0, MAX_TAB_NAME).trim() || 'Student';
  let candidate = base;
  for (let n = 2; taken[candidate.toLowerCase()]; n++) candidate = base + ' (' + n + ')';
  taken[candidate.toLowerCase()] = true;
  return candidate;
}

// ------------------------------------------------------------------------------------------------
// getClass: the class's roster and open trips, and the sheet brought up to date with the Roster and today

function getClass_(req, user, body) {
  const cls = teacherClass_(req, user, body.classId);
  const ss = classSs_(req, cls);
  const roster = readRoster_(req, ss);
  const thresholds = thresholds_(req);

  // Look first without the lock; most opens need no write at all. If something does, look again under the lock
  // (another device may have just done it) and write only what's still needed.
  if (syncPlan_(req, cls, ss, roster, thresholds).needed) {
    locked_(function () {
      const plan = syncPlan_(req, cls, ss, roster, thresholds);
      if (plan.needed) applySync_(req, cls, ss, roster, plan);
    });
  }

  const otherIds = classesFor_(req, user.email)
    .filter(function (c) { return c.classId !== cls.classId; })
    .map(function (c) { return c.classId; });
  const rows = openRows_(adminTab_(req, TAB_OPEN)).filter(function (r) { return r.eventId; });
  const info = classInfo_(cls);
  info.studentCount = roster.length;
  return {
    class: info,
    roster: roster,
    open: sortByOut_(rows.filter(function (r) { return r.classId === cls.classId; }).map(openTrip_)),
    otherOpen: sortByOut_(rows.filter(function (r) { return otherIds.indexOf(r.classId) !== -1; }).map(openTrip_)),
    thresholds: thresholds,
  };
}

/** What getClass has to write: today on Days, Summary rows for a changed Roster, a new thresholds line, the counts. */
function syncPlan_(req, cls, ss, roster, thresholds) {
  const tz = tz_(req);
  const today = Utilities.formatDate(now_(), tz, 'yyyy-MM-dd');
  let dayCount = 0;
  let hasToday = false;
  rowsOf_(classTab_(req, ss, 'Days'), 2, 1).forEach(function (v) {
    const day = dayKey_(v[0], tz);
    if (!day) return;
    dayCount++;
    if (day === today) hasToday = true;
  });
  if (!hasToday) dayCount++;

  const summary = classTab_(req, ss, 'Summary');
  const last = summary.getLastRow();
  const block = last >= 3 ? summary.getRange(3, 1, last - 2, 2).getValues() : [];
  const line = thresholdsLine_(thresholds);
  // Name and email together, so a name corrected on the Roster reaches Summary and the student's tab too.
  const summaryKeys = block.slice(2).filter(function (v) { return normEmail_(v[1]); })
    .map(function (v) { return normEmail_(v[1]) + '|' + oneLine_(str_(v[0])); });
  const plan = {
    today: today,
    addDay: !hasToday,
    dayCount: dayCount,
    rebuild: !sameSet_(summaryKeys, roster.map(function (s) { return s.email + '|' + oneLine_(s.name); })),
    line: line,
    rewriteLine: !block.length || str_(block[0][0]) !== line,
    summaryLast: last,
  };
  plan.counts = dayCount !== cls.days || roster.length !== cls.students;
  plan.needed = plan.addDay || plan.rebuild || plan.rewriteLine || plan.counts;
  return plan;
}

function applySync_(req, cls, ss, roster, plan) {
  if (plan.addDay) classTab_(req, ss, 'Days').appendRow([plan.today, 'Opened in OnTime']);
  const summary = classTab_(req, ss, 'Summary');
  if (plan.rewriteLine) summary.getRange(3, 1).setValue(plan.line);
  // Summary follows the Roster only once every student has a tab. Until then it still differs from the Roster, so the
  // next open (the class page asks every 30 seconds) carries on with the tabs, a few at a time.
  if (plan.rebuild && addStudentTabs_(ss, roster)) writeSummaryRows_(summary, roster, plan.summaryLast);
  updateStats_(req, cls, ss, { students: roster.length, days: plan.dayCount });
}

/** A Days cell as yyyy-MM-dd: a date typed by hand, or the text OnTime writes. '' for a blank cell. */
function dayKey_(v, tz) {
  if (isDate_(v)) return isFinite(v.getTime()) ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : '';
  return str_(v).trim().slice(0, 10);
}

/** Rewrites every Summary student row from the Roster, in Roster order. */
function writeSummaryRows_(summary, roster, last) {
  if (last >= 5) summary.getRange(5, 1, last - 4, 10).clearContent();
  if (!roster.length) return;
  const need = 4 + roster.length;
  const max = summary.getMaxRows();
  if (need > max) summary.insertRowsAfter(max, need - max);
  summary.getRange(5, 1, roster.length, 10).setValues(roster.map(function (s, i) { return summaryRow_(s, 5 + i); }));
}

/**
 * Adds a tab for each Roster student who has none (tabs are found by the email in B1, so renaming a tab is fine), and
 * answers whether every student has one now. A new tab takes a second or so, and this runs under the lock that every
 * teacher's taps wait for, so one call makes at most NEW_TABS_PER_OPEN of them and leaves the rest to the next.
 */
function addStudentTabs_(ss, roster) {
  const sheets = ss.getSheets();
  const taken = reservedTabNames_();
  const haveTab = Object.create(null);
  sheets.forEach(function (sheet) {
    const name = sheet.getName();
    taken[name.toLowerCase()] = true;
    if (CLASS_TABS.indexOf(name) !== -1) return;
    const head = sheet.getRange(1, 1, 1, 2).getValues()[0];
    const email = normEmail_(head[1]);
    if (email && !haveTab[email]) haveTab[email] = { sheet: sheet, name: str_(head[0]) };
  });
  let index = sheets.length;
  let made = 0;
  let missing = 0;
  roster.forEach(function (s) {
    const have = haveTab[s.email];
    if (have) {
      // The name was corrected on the Roster: follow it in A1 and, when the new name is free, in the tab's name.
      if (have.sheet && oneLine_(have.name) !== oneLine_(s.name)) {
        have.sheet.getRange(1, 1).setValue(text_(s.name));
        delete taken[have.sheet.getName().toLowerCase()];
        have.sheet.setName(uniqueTabName_(s.name, taken));
      }
      return;
    }
    haveTab[s.email] = true;
    if (made >= NEW_TABS_PER_OPEN) {
      missing++;
      return;
    }
    buildStudentTab_(insertStudentTab_(ss, s.name, index++, taken), s);
    made++;
  });
  return missing === 0;
}

// ------------------------------------------------------------------------------------------------
// Trips

function tripOut_(req, user, body) {
  const cls = teacherClass_(req, user, body.classId);
  const eventId = eventId_(body.eventId);
  const email = typeof body.email === 'string' ? normEmail_(body.email) : '';
  if (!isEmail_(email)) throw fail_('bad-request', MSG.noStudentEmail);
  const ss = classSs_(req, cls);
  return locked_(function () {
    const log = classTab_(req, ss, 'Log');
    const openSheet = adminTab_(req, TAB_OPEN);
    const openNow = openRows_(openSheet);
    const found = findLogRow_(log, eventId);
    if (found) {
      // A retry: answer the trip already logged. If the first try stopped between its two writes, finish it.
      const trip = tripFrom_(cls, found.values, eventId);
      const listed = openNow.some(function (r) { return r.eventId === eventId; });
      if (str_(found.values[6]) === 'Out' && !listed) addOpenRow_(cls, openSheet, trip, found.values[3]);
      return { trip: trip };
    }
    const student = readRoster_(req, ss).filter(function (s) { return s.email === email; })[0];
    if (!student) throw fail_('not-on-roster', MSG.notOnRoster);
    if (openNow.some(function (r) { return r.classId === cls.classId && r.email === email; })) {
      throw fail_('already-out', student.name + ' is already signed out.');
    }
    const out = tapTime_(body) || now_();
    const row = makeRoom_(log, 'log') + 1;
    log.appendRow([out, text_(student.name), text_(email), out, '', '', 'Out', false, '', text_(eventId)]);
    log.getRange(row, 8).insertCheckboxes();
    const trip = {
      eventId: eventId, classId: cls.classId, className: cls.name, name: student.name, email: email, outAt: out.toISOString(),
    };
    addOpenRow_(cls, openSheet, trip, out);
    return { trip: trip };
  });
}

function tripIn_(req, user, body) {
  const cls = teacherClass_(req, user, body.classId);
  const eventId = eventId_(body.eventId);
  const ss = classSs_(req, cls);
  const t = thresholds_(req);
  return locked_(function () {
    const log = classTab_(req, ss, 'Log');
    const found = findLogRow_(log, eventId);
    if (!found) {
      // Deleted from the Log by hand: take it off Signed out now too, or the student shows as out until close-out.
      removeOpenRows_(req, eventId, cls.classId);
      throw fail_('not-found', MSG.noTrip);
    }
    const v = found.values;
    const tapped = tapTime_(body);
    // Closed automatically while this sign-in waited in the outbox: its real time replaces the close-out's guess. Not
    // when the tap's time can't be trusted, which would swap one guess for another.
    const lateTap = str_(v[6]) !== 'Out' && !!tapped && autoClosed_(v);
    if (str_(v[6]) !== 'Out' && !lateTap) {
      // A retry, or a trip closed by hand in the Log: answer it as it is, and make sure it's off Signed out now.
      removeOpenRows_(req, eventId, cls.classId);
      return { trip: closedTrip_(cls, v, eventId) };
    }
    if (!isDate_(v[3]) || !isFinite(v[3].getTime())) throw fail_('bad-request', MSG.noOutTime);
    const outMs = v[3].getTime();
    let back = tapped || now_();
    if (back.getTime() < outMs) back = new Date(outMs);
    const elapsed = back.getTime() - outMs;
    const minutes = Math.floor(elapsed / 6000) / 10;   // rounded down, like the pages: 6:59 reads 6.9, never 7.0 and On time
    const result = resultFor_(elapsed, t.lateMinutes, t.veryLateMinutes);
    if (lateTap) {
      v[8] = withoutAutoClosed_(v[8]);
      log.getRange(found.row, 5, 1, 5).setValues([[back, minutes, result, v[7], text_(v[8])]]);
    } else {
      log.getRange(found.row, 5, 1, 3).setValues([[back, minutes, result]]);
    }
    v[4] = back;
    v[5] = minutes;
    v[6] = result;
    removeOpenRows_(req, eventId, cls.classId);
    clearUndoMark_(req, eventId);
    updateStats_(req, cls, ss, null);
    return { trip: closedTrip_(cls, v, eventId) };
  });
}

function tripUpdate_(req, user, body) {
  const cls = teacherClass_(req, user, body.classId);
  const eventId = eventId_(body.eventId);
  const hasExcused = body.excused !== undefined && body.excused !== null;
  if (hasExcused && typeof body.excused !== 'boolean') throw fail_('bad-request', MSG.excusedFlag);
  const hasComment = body.comment !== undefined && body.comment !== null;
  let comment = '';
  if (hasComment) {
    if (typeof body.comment !== 'string') throw fail_('bad-request', MSG.commentText);
    comment = cleanComment_(body.comment);
    if (comment.length > MAX_COMMENT) throw fail_('bad-request', MSG.commentLength);
  }
  const ss = classSs_(req, cls);
  return locked_(function () {
    const log = classTab_(req, ss, 'Log');
    const found = findLogRow_(log, eventId);
    if (!found) throw fail_('not-found', MSG.noTrip);
    const v = found.values;
    const result = str_(v[6]);
    // Excusing is for late trips only; switching Excused off is always allowed (it changes nothing on other trips).
    if (hasExcused && body.excused && result !== 'Late' && result !== 'Very late') throw fail_('bad-request', MSG.onlyLate);
    const excusedChanged = hasExcused && (v[7] === true) !== body.excused;
    if (hasExcused && hasComment) {
      log.getRange(found.row, 8, 1, 2).setValues([[body.excused, text_(comment)]]);
    } else if (hasExcused) {
      log.getRange(found.row, 8).setValue(body.excused);
    } else if (hasComment) {
      log.getRange(found.row, 9).setValue(text_(comment));
    }
    if (hasExcused) v[7] = body.excused;
    if (hasComment) v[8] = comment;
    if (excusedChanged) updateStats_(req, cls, ss, null);
    return { trip: closedTrip_(cls, v, eventId) };
  });
}

function tripUndo_(req, user, body) {
  const cls = teacherClass_(req, user, body.classId);
  const eventId = eventId_(body.eventId);
  const ss = classSs_(req, cls);
  return locked_(function () {
    const log = classTab_(req, ss, 'Log');
    const found = findLogRow_(log, eventId);
    if (!found) {
      // Already undone, never saved, or deleted from the Log by hand (then it must leave Signed out now too).
      removeOpenRows_(req, eventId, cls.classId);
      return { undone: 'none' };
    }
    const v = found.values;
    if (str_(v[6]) === 'Out') {
      // Still out because an earlier undo reopened it: this is a retry of that undo, and must not delete the trip. The
      // page also marks an undo of a sign-in (reopen: true), which never deletes, even once the mark has gone (or if
      // the sign-in itself never got through): the student is out, as the teacher wanted.
      if (body.reopen === true || hasUndoMark_(eventId)) return { undone: 'in' };
      removeRow_(log, found.row, 'log');
      removeOpenRows_(req, eventId, cls.classId);
      updateStats_(req, cls, ss, null);
      return { undone: 'out' };
    }
    const back = isDate_(v[4]) && isFinite(v[4].getTime()) ? v[4] : null;
    if (!back || now_().getTime() - back.getTime() > UNDO_IN_MS) throw fail_('bad-request', MSG.tooLateToUndo);
    log.getRange(found.row, 5, 1, 4).setValues([['', '', 'Out', false]]);
    const openSheet = adminTab_(req, TAB_OPEN);
    const listed = openRows_(openSheet).some(function (r) { return r.eventId === eventId; });
    if (!listed) addOpenRow_(cls, openSheet, tripFrom_(cls, v, eventId), v[3]);
    setUndoMark_(req, eventId);
    updateStats_(req, cls, ss, null);
    return { undone: 'in' };
  });
}

function eventId_(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(value)) throw fail_('bad-request', MSG.noEventId);
  return value;
}

/**
 * When a tap happened, on the script's clock, or null if the request can't say (the caller then uses now). The page
 * stamps the tap (at) and each attempt to send it (sentAt) with the same clock, so at + (now - sentAt) keeps how long
 * the tap waited in the outbox (Wi-Fi down, a laptop asleep) and cancels any error in that clock. Never later than
 * now. More than 12 hours back (longer than a session lasts), or without both times (a page from before sentAt),
 * the old rule applies: at, if it's within 10 minutes of the script's clock.
 */
function tapTime_(body) {
  const now = now_().getTime();
  const at = timeOf_(body.at);
  const sentAt = timeOf_(body.sentAt);
  if (isFinite(at) && isFinite(sentAt)) {
    const t = Math.min(at + (now - sentAt), now);
    if (t >= now - SESSION_MS) return new Date(t);
  }
  if (isFinite(at) && Math.abs(at - now) <= CLOCK_TOLERANCE_MS) return new Date(at);
  return null;
}

/** A time the page sent (ISO text or milliseconds), in milliseconds; NaN if it isn't one. */
function timeOf_(v) {
  if (typeof v === 'string' && v.length <= 40) return Date.parse(v);
  if (typeof v === 'number') return v;
  return NaN;
}

/** A trip closeOut closed (Very late, no In time, its note last) that nobody has excused or edited since. */
function autoClosed_(v) {
  return str_(v[6]) === 'Very late' && str_(v[4]) === '' && v[7] !== true && endsWith_(str_(v[8]).trim(), AUTO_CLOSED);
}

/** The comment without closeOut's note (and the " · " before it). */
function withoutAutoClosed_(comment) {
  const s = str_(comment).trim();
  return s.slice(0, s.length - AUTO_CLOSED.length).replace(/\s*·\s*$/, '').trim();
}

/** The Log row for an event ID ({ row, values: A..J }), or null. */
function findLogRow_(log, eventId) {
  const cell = log.getRange('J:J').createTextFinder(eventId).matchEntireCell(true).findNext();
  if (!cell) return null;
  const row = cell.getRow();
  if (row < 2) return null;
  return { row: row, values: log.getRange(row, 1, 1, 10).getValues()[0] };
}

function tripFrom_(cls, v, eventId) {
  return {
    eventId: eventId,
    classId: cls.classId,
    className: cls.name,
    name: oneLine_(v[1]),
    email: normEmail_(v[2]),
    outAt: iso_(v[3]) || iso_(v[0]),
  };
}

function closedTrip_(cls, v, eventId) {
  const trip = tripFrom_(cls, v, eventId);
  trip.inAt = iso_(v[4]);
  trip.minutes = typeof v[5] === 'number' && isFinite(v[5]) ? v[5] : null;
  trip.result = str_(v[6]);
  trip.excused = v[7] === true;
  trip.comment = str_(v[8]);
  return trip;
}

// An undone sign-in leaves a mark (a script property) until the trip closes again, so a retried undo is recognised.
// The mark is read from the store under the lock, never from the copy the request took when it started: a retry that
// started a moment before the first undo set its mark would otherwise take the reopened trip for a sign-out, and
// delete it.
function hasUndoMark_(eventId) {
  return !!PropertiesService.getScriptProperties().getProperty(UNDO_MARK_PREFIX + eventId);
}

function setUndoMark_(req, eventId) {
  const value = String(now_().getTime());
  PropertiesService.getScriptProperties().setProperty(UNDO_MARK_PREFIX + eventId, value);
  req.props[UNDO_MARK_PREFIX + eventId] = value;
}

/** Deletes the mark whatever the request's copy says (deleting a mark that isn't there does nothing). */
function clearUndoMark_(req, eventId) {
  PropertiesService.getScriptProperties().deleteProperty(UNDO_MARK_PREFIX + eventId);
  delete req.props[UNDO_MARK_PREFIX + eventId];
}

// ------------------------------------------------------------------------------------------------
// Signed out now (the admin sheet's first tab: one row per student out of class, school-wide)

function openRows_(sheet) {
  return rowsOf_(sheet, 2, 11).map(function (v, i) {
    return {
      row: i + 2,
      name: oneLine_(v[0]),
      email: normEmail_(v[1]),
      teacherName: oneLine_(v[2]),
      className: oneLine_(v[3]),
      room: oneLine_(v[4]),
      outAt: isDate_(v[5]) && isFinite(v[5].getTime()) ? v[5] : null,
      eventId: str_(v[9]).trim(),
      classId: str_(v[10]).trim(),
    };
  });
}

function openTrip_(r) {
  return { eventId: r.eventId, classId: r.classId, className: r.className, name: r.name, email: r.email, outAt: iso_(r.outAt) };
}

/** Oldest first; a row without a time goes last. */
function sortByOut_(list) {
  return list.sort(function (a, b) {
    if (!a.outAt || !b.outAt) return a.outAt ? -1 : b.outAt ? 1 : 0;
    return Date.parse(a.outAt) - Date.parse(b.outAt);
  });
}

/**
 * Minutes out counts whole minutes, rounded down, like the pages' timers; Status compares the exact time out with the
 * thresholds, so the sheet turns Late at 7:00 as the pages do (PRD "Timing rules"), not half a minute early.
 */
function openMinutesFormula_(r) {
  return '=IF(F' + r + '="","",INT((NOW()-F' + r + ')*1440))';
}

function openStatusFormula_(r) {
  const minutes = '(NOW()-F' + r + ')*1440';
  return '=IF(F' + r + '="","",IF(' + minutes + '>=Settings!$C$3,"Very late",IF(' + minutes + '>=Settings!$C$2,"Late","Out")))';
}

/**
 * Settings' In use column: the value typed in B2 or B3 when both are numbers above 0 with Very late above Late, else
 * the default, exactly as settings_() decides. The Status formulas read these cells, so a mistyped setting falls back
 * the same way in the sheet as in the pages.
 */
function settingsInUseFormula_(cell) {
  const fallback = cell === 'B2' ? DEFAULT_LATE_MINUTES : DEFAULT_VERY_LATE_MINUTES;
  return '=IF(AND(ISNUMBER(B2),ISNUMBER(B3),B2>0,B3>B2),' + cell + ',' + fallback + ')';
}

function addOpenRow_(cls, sheet, trip, out) {
  const r = makeRoom_(sheet, 'open') + 1;
  sheet.appendRow([
    text_(trip.name), text_(trip.email), text_(cls.teacherName), text_(cls.name), text_(cls.room),
    isDate_(out) ? out : '',
    openMinutesFormula_(r),
    openStatusFormula_(r),
    hyperlink_(sheetUrl_(cls.sheetId)),
    text_(trip.eventId),
    text_(cls.classId),
  ]);
}

/**
 * Deletes every Signed out now row with this event ID and Class ID. The class check matters: a trip missing from a
 * teacher's own Log also clears its row, and that must never reach another teacher's student.
 */
function removeOpenRows_(req, eventId, classId) {
  const sheet = adminTab_(req, TAB_OPEN);
  const rows = sheet.getRange('J:J').createTextFinder(eventId).matchEntireCell(true).findAll()
    .map(function (cell) { return cell.getRow(); })
    .filter(function (row) { return row >= 2 && str_(sheet.getRange(row, 11).getValue()).trim() === classId; })
    .sort(function (a, b) { return b - a; });
  if (!rows.length) return;
  makeRoom_(sheet, 'open');
  rows.forEach(function (row) { sheet.deleteRow(row); });
}

function formatOpenTab_(sheet) {
  sheet.getRange('A2:K').setFontWeight('normal');
  sheet.getRange('F2:F').setNumberFormat(FORMAT_TIME);
  sheet.getRange('J:K').setFontColor(COLORS.grey);
  const ranges = [sheet.getRange('A2:K')];
  sheet.setConditionalFormatRules([
    rule_('=$H2="Very late"', COLORS.veryLateFill, COLORS.veryLateText, ranges),
    rule_('=$H2="Late"', COLORS.lateFill, COLORS.lateText, ranges),
  ]);
}

// ------------------------------------------------------------------------------------------------
// Rows in tabs that grow (the Log and Signed out now)

/**
 * Keeps at least SPARE_ROWS empty rows below the data, already carrying the tab's formats and colours, so appendRow
 * always lands on a formatted row, and deleteRow never removes the last row below the header (Google refuses that).
 * Deleting rows shrinks a tab, so Signed out now needs this as much as the Log. Returns the last row with data.
 */
function makeRoom_(sheet, kind) {
  const last = sheet.getLastRow();
  const max = sheet.getMaxRows();
  if (max - last < SPARE_ROWS) {
    sheet.insertRowsAfter(max, GROW_ROWS);
    if (kind === 'log') formatLog_(sheet);
    if (kind === 'open') formatOpenTab_(sheet);
  }
  return last;
}

function removeRow_(sheet, row, kind) {
  makeRoom_(sheet, kind);
  sheet.deleteRow(row);
}

// ------------------------------------------------------------------------------------------------
// Classrooms stats (after a sign-in, an undo, an excused change, a close-out, and getClass's Roster/Days sync)

/** Counts the class's Log into its Classrooms row; counts ({ students, days }) also rewrites Students and Class days. */
function updateStats_(req, cls, ss, counts) {
  const log = tab_(req, ss, 'Log');
  if (!log) return;
  let trips = 0;
  let late = 0;
  let veryLate = 0;
  let excused = 0;
  let lastOut = null;
  rowsOf_(log, 2, 8).forEach(function (v) {   // A..H; uses C (email), D (out), G (result), H (excused)
    if (!str_(v[2]).trim()) return;
    trips++;
    const result = str_(v[6]);
    const isExcused = v[7] === true;
    if (result === 'Late' || result === 'Very late') {
      if (isExcused) excused++;
      else if (result === 'Late') late++;
      else veryLate++;
    }
    if (isDate_(v[3]) && isFinite(v[3].getTime()) && (!lastOut || v[3].getTime() > lastOut.getTime())) lastOut = v[3];
  });
  const sheet = adminTab_(req, TAB_CLASSROOMS);
  const row = classroomsRow_(sheet, cls.classId);   // looked up again here: someone may have sorted the tab
  if (!row) return;
  const stats = [trips, late, veryLate, excused, outNowFormula_(row), lastOut || ''];
  if (counts) sheet.getRange(row, 6, 1, 8).setValues([[counts.students, counts.days].concat(stats)]);
  else sheet.getRange(row, 8, 1, 6).setValues([stats]);
}

function classroomsRow_(sheet, classId) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const ids = sheet.getRange(2, 15, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (str_(ids[i][0]).trim() === classId) return i + 2;
  }
  return 0;
}

function outNowFormula_(row) {
  return "=COUNTIF('Signed out now'!K:K,O" + row + ')';
}

// ------------------------------------------------------------------------------------------------
// getOut (teachers and admins): everyone out of class now, school-wide. A teacher is anyone with a class in OnTime.
// Only admins get the admin sheet's link: the sheet stays theirs alone.

function getOut_(req, user) {
  const isAdmin = isAdmin_(req, user.email);
  if (!isAdmin && !classesFor_(req, user.email).length) throw fail_('forbidden', MSG.teachersAndAdmins);
  const rows = openRows_(adminTab_(req, TAB_OPEN)).filter(function (r) { return r.eventId; }).map(function (r) {
    return {
      eventId: r.eventId, classId: r.classId, name: r.name, email: r.email, teacherName: r.teacherName,
      className: r.className, room: r.room, outAt: iso_(r.outAt),
    };
  });
  const answer = { rows: sortByOut_(rows), thresholds: thresholds_(req) };
  if (isAdmin) answer.adminSheetUrl = adminSs_(req).getUrl();
  return answer;
}

// ------------------------------------------------------------------------------------------------
// closeOut (hourly trigger; safe to run any time): closes trips still open after the close-out time or from an
// earlier day, as Very late (PRD "End-of-day close-out")

function closeOut() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CLOSE_OUT_LOCK_MS)) {
    console.log('closeOut: OnTime was busy, so this run was skipped; the next one catches up.');
    return { closed: 0, removed: 0 };
  }
  try {
    return closeOutLocked_(newRequest_());
  } catch (err) {
    console.error('closeOut failed: ' + (err && err.stack ? err.stack : err));
    return { closed: 0, removed: 0 };
  } finally {
    unlock_(lock);
  }
}

function closeOutLocked_(req) {
  if (!prop_(req, 'ADMIN_SHEET_ID')) return { closed: 0, removed: 0 };
  const sheet = adminTab_(req, TAB_OPEN);
  const candidates = openRows_(sheet).filter(function (r) { return r.eventId && r.outAt; });
  if (!candidates.length) {
    clearOldMarks_(req);
    return { closed: 0, removed: 0 };
  }
  const tz = tz_(req);
  const now = now_();
  const nowDay = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const nowHM = Utilities.formatDate(now, tz, 'HH:mm');
  const closeAt = settings_(req).closeOut;
  const due = candidates.filter(function (r) {
    const outDay = Utilities.formatDate(r.outAt, tz, 'yyyy-MM-dd');
    const outHM = Utilities.formatDate(r.outAt, tz, 'HH:mm');
    return outDay < nowDay || (outHM < closeAt && nowHM >= closeAt);
  });

  const byClass = Object.create(null);
  due.forEach(function (r) { (byClass[r.classId] = byClass[r.classId] || []).push(r); });
  let closed = 0;
  const leaving = [];   // rows whose trip is closed now, was closed already, or is gone: they leave Signed out now
  Object.keys(byClass).forEach(function (classId) {
    const rows = byClass[classId];
    const cls = classrooms_(req).filter(function (c) { return c.classId === classId; })[0];
    if (!cls) {
      // The class is gone from Classrooms, so nothing can ever close these trips: just take them off.
      Array.prototype.push.apply(leaving, rows);
      return;
    }
    let ss = null;
    let log = null;
    try {
      ss = openSs_(req, cls.sheetId);
      log = tab_(req, ss, 'Log');
    } catch (err) {
      console.error('closeOut could not open a class sheet: ' + (err && err.message ? err.message : err));
    }
    if (!log) {
      // Often a passing Google error. Signed out now is the only way back to these trips, so the rows stay for the
      // next hourly run, unless the trip began over three days ago: by then the sheet or its Log is gone for good.
      const stuck = rows.filter(function (r) { return now.getTime() - r.outAt.getTime() > STUCK_ROW_MS; });
      if (stuck.length) console.error('closeOut gave up on ' + stuck.length + ' trip(s) of class ' + classId + ', out for over 3 days: its sheet or Log won\'t open.');
      Array.prototype.push.apply(leaving, stuck);
      return;
    }
    let changed = false;
    rows.forEach(function (r) {
      clearUndoMark_(req, r.eventId);
      leaving.push(r);
      const found = findLogRow_(log, r.eventId);
      if (!found || str_(found.values[6]) !== 'Out') return;
      const old = str_(found.values[8]).trim();
      const comment = old + (old ? ' · ' : '') + AUTO_CLOSED;
      log.getRange(found.row, 5, 1, 5).setValues([['', '', 'Very late', found.values[7], text_(comment)]]);
      closed++;
      changed = true;
    });
    if (changed) updateStats_(req, cls, ss, null);
  });

  // By event ID, not by the row numbers read at the start, so a tab sorted by hand meanwhile can't misdirect it.
  leaving.forEach(function (r) { removeOpenRows_(req, r.eventId, r.classId); });
  clearOldMarks_(req);
  if (leaving.length) console.log('closeOut: closed ' + closed + ' trip(s), removed ' + leaving.length + ' row(s) from Signed out now.');
  return { closed: closed, removed: leaving.length };
}

/** Undo and createClass marks older than a day; a retry never comes that late. */
function clearOldMarks_(req) {
  const now = now_().getTime();
  Object.keys(req.props).forEach(function (key) {
    let at;
    if (key.indexOf(UNDO_MARK_PREFIX) === 0) {
      at = Number(req.props[key]);
    } else if (key.indexOf(CREATE_MARK_PREFIX) === 0) {
      const mark = readCreateMark_(key.slice(CREATE_MARK_PREFIX.length)) || {};
      at = Number(mark.at);
      if (mark.state === 'built' && !(now - at < UNDO_MARK_MS)) {
        console.error('closeOut: a class sheet was built but never added to Classrooms: ' + sheetUrl_(str_(mark.sheetId)));
      }
    } else {
      return;
    }
    if (now - at < UNDO_MARK_MS) return;
    PropertiesService.getScriptProperties().deleteProperty(key);
    delete req.props[key];
  });
}

// ------------------------------------------------------------------------------------------------
// setup (run once from the editor; safe to run again: it keeps what exists and puts back what's missing)

function setup() {
  // Google may let the person running setup tick only some permissions. Every one is needed (sign-in fails without
  // "Connect to an external service"), so ask again for any left out, before anything is made.
  if (typeof ScriptApp.requireAllScopes === 'function') ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_MS)) throw new Error('OnTime is busy. Run setup again in a minute.');
  try {
    return setupLocked_();
  } finally {
    unlock_(lock);
  }
}

function setupLocked_() {
  const store = PropertiesService.getScriptProperties();
  const props = store.getProperties() || {};
  const read = function (key) { return str_(props[key]).trim(); };
  const tz = Session.getScriptTimeZone();
  const saved = {};

  let ss = null;
  if (read('ADMIN_SHEET_ID')) {
    try {
      ss = SpreadsheetApp.openById(read('ADMIN_SHEET_ID'));
    } catch (err) {
      console.log('The admin sheet in ADMIN_SHEET_ID could not be opened, so setup makes a new one.');
    }
  }
  let folder = openFolder_(read('FOLDER_ID'));
  if (!folder) {
    folder = DriveApp.createFolder('OnTime');
    saved.FOLDER_ID = folder.getId();
    if (ss) DriveApp.getFileById(ss.getId()).moveTo(folder);
  }
  let classes = openFolder_(read('CLASSES_FOLDER_ID'));
  if (!classes) {
    classes = folder.createFolder('Classes');
    saved.CLASSES_FOLDER_ID = classes.getId();
  }
  const fresh = !ss;
  if (fresh) {
    ss = SpreadsheetApp.create('OnTime Admin');
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    saved.ADMIN_SHEET_ID = ss.getId();
  }
  ss.setSpreadsheetTimeZone(tz);
  ensureAdminTabs_(ss, fresh);
  ss.setRecalculationInterval(SpreadsheetApp.RecalculationInterval.MINUTE);   // keeps Minutes out and Status current

  // The Staff sheet lives in a folder of its own, OnTime (private), shared with no one: never in the OnTime folder,
  // which is shared with every admin. Version 0.2.0 kept it in My Drive, in PASSWORDS_SHEET_ID, as "OnTime Passwords
  // (keep private)": the same sheet, so it's kept, renamed, moved, and its header and note brought up to date. Its rows
  // already work as they are.
  let privateFolder = openFolder_(read('PRIVATE_FOLDER_ID'));
  if (!privateFolder) {
    privateFolder = DriveApp.createFolder(PRIVATE_FOLDER_NAME);
    saved.PRIVATE_FOLDER_ID = privateFolder.getId();
  }
  const staffKey = read('STAFF_SHEET_ID') ? 'STAFF_SHEET_ID' : read('PASSWORDS_SHEET_ID') ? 'PASSWORDS_SHEET_ID' : '';
  let staff = null;
  if (staffKey) {
    try {
      staff = SpreadsheetApp.openById(read(staffKey));
    } catch (err) {
      console.log('The staff sheet in ' + staffKey + ' could not be opened, so setup makes a new, empty one.');
    }
  }
  if (!staff) staff = SpreadsheetApp.create(STAFF_SHEET_NAME);
  if (staff.getName() !== STAFF_SHEET_NAME) staff.rename(STAFF_SHEET_NAME);
  DriveApp.getFileById(staff.getId()).moveTo(privateFolder);   // there already: nothing changes
  staff.setSpreadsheetTimeZone(tz);
  buildStaffTab_(staff.getSheets()[0]);
  if (read('STAFF_SHEET_ID') !== staff.getId()) saved.STAFF_SHEET_ID = staff.getId();

  if (!read('SESSION_SECRET')) saved.SESSION_SECRET = Utilities.getUuid() + Utilities.getUuid();
  if (Object.keys(saved).length) store.setProperties(saved);
  if (read('PASSWORDS_SHEET_ID')) store.deleteProperty('PASSWORDS_SHEET_ID');   // now in STAFF_SHEET_ID

  // The first admins, from INITIAL_ADMINS, so no email address is ever written into the code.
  const adminsTab = ss.getSheetByName(TAB_ADMINS);
  const admins = rowsOf_(adminsTab, 2, 1).map(function (v) { return normEmail_(v[0]); }).filter(isEmail_);
  read('INITIAL_ADMINS').split(/[\s,;]+/).forEach(function (part) {
    if (!part) return;
    const email = normEmail_(part);
    if (!isEmail_(email)) {
      console.log('INITIAL_ADMINS has an entry that is not an email address; it was skipped.');
      return;
    }
    if (admins.indexOf(email) !== -1) return;
    adminsTab.appendRow([text_(email), 'Added by setup']);
    admins.push(email);
  });

  // Exactly one hourly closeOut trigger, however often setup runs.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'closeOut') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('closeOut').timeBased().everyHours(1).create();

  shareWithAdmins();

  const missing = [];
  if (!read('GOOGLE_CLIENT_ID')) missing.push('add the GOOGLE_CLIENT_ID script property (the googleClientId in config.js); sign-in fails without it');
  if (!read('ALLOWED_DOMAIN')) missing.push('add the ALLOWED_DOMAIN script property (the part after the @ in a school email), so only school accounts sign in');
  if (!admins.length) missing.push('add admins: type their emails in the Admins tab (or in INITIAL_ADMINS), then run shareWithAdmins');
  console.log('OnTime folder: ' + folder.getUrl());
  console.log('OnTime Admin sheet: ' + ss.getUrl());
  console.log('OnTime (private) folder (share it with no one): ' + privateFolder.getUrl());
  console.log('OnTime Staff sheet, in that folder: ' + staff.getUrl());
  console.log(staffReport_(readStaff_(staff, domainOf_(read('ALLOWED_DOMAIN')))));
  console.log(missing.length ? 'Still to do: ' + missing.join('; ') + '.' : 'OnTime is set up. Next: deploy it as a web app.');
  return {
    folderUrl: folder.getUrl(), adminSheetUrl: ss.getUrl(),
    privateFolderUrl: privateFolder.getUrl(), staffSheetUrl: staff.getUrl(),
    missing: missing,
  };
}

/**
 * Lines for the Execution log: who may set up classes, how many can sign in with a password, and any rows that don't
 * work.
 */
function staffReport_(result) {
  const n = Object.keys(result.staff).length;
  const p = Object.keys(result.passwords).length;
  const s = result.skipped;
  const problems = [];
  if (s.badEmail) problems.push(s.badEmail + ' without a valid email');
  if (s.otherDomain) problems.push(s.otherDomain + ' with an email outside ALLOWED_DOMAIN');
  if (s.duplicate) problems.push(s.duplicate + ' repeating an email above it (only the first row counts)');
  if (s.badPassword) {
    problems.push(s.badPassword + ' with a password shorter than ' + PASSWORD_MIN + ' characters (still staff, but ' +
      (s.badPassword === 1 ? "that password doesn't" : "those passwords don't") + ' work)');
  }
  const who = n ? 'Staff list: ' + n + (n === 1 ? ' staff member' : ' staff members') + ' and the admins can set up classes.' :
    'The staff list is empty, so only admins can set up classes. Add teachers to the Staff sheet.';
  const pw = p ? ' Password sign-in: ' + p + (p === 1 ? ' has' : ' have') + ' a password.' :
    ' Password sign-in is off: no one has a password in the Staff sheet.';
  return who + pw + (problems.length ? " These rows don't work: " + problems.join('; ') + '.' : '');
}

function openFolder_(id) {
  if (!id) return null;
  try {
    return DriveApp.getFolderById(id);
  } catch (err) {
    console.log('A folder in the script properties could not be opened, so setup makes a new one.');
    return null;
  }
}

/**
 * Makes any of the admin sheet's four tabs that are missing; existing tabs are left as they are. A new sheet's own
 * first tab becomes Signed out now (found by position: its name depends on the account's language).
 */
function ensureAdminTabs_(ss, fresh) {
  ADMIN_TABS.forEach(function (name, i) {
    if (ss.getSheetByName(name)) return;
    let sheet;
    if (i === 0 && fresh) {
      sheet = ss.getSheets()[0];
      sheet.setName(name);
    } else {
      sheet = ss.insertSheet(name, Math.min(i, ss.getSheets().length));
    }
    if (name === TAB_OPEN) buildOpenTab_(sheet);
    else if (name === TAB_CLASSROOMS) buildClassroomsTab_(sheet);
    else if (name === TAB_ADMINS) buildAdminsTab_(sheet);
    else buildSettingsTab_(sheet);
  });
}

function headerRow_(sheet, headers) {
  sheet.getRange(1, 1, 1, headers.length).setValues([headers.slice()]);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sheet.setFrozenRows(1);
}

function buildOpenTab_(sheet) {
  headerRow_(sheet, OPEN_HEADERS);
  formatOpenTab_(sheet);
  sheet.setColumnWidth(1, 170);
  sheet.setColumnWidth(2, 220);
  sheet.setColumnWidths(3, 3, 130);
}

function buildClassroomsTab_(sheet) {
  headerRow_(sheet, CLASSROOMS_HEADERS);
  sheet.getRange('M2:N').setNumberFormat(FORMAT_DATE_TIME);
  sheet.getRange('O:P').setFontColor(COLORS.grey);
  sheet.setColumnWidth(2, 220);
  sheet.setColumnWidth(3, 170);
}

function buildAdminsTab_(sheet) {
  headerRow_(sheet, ADMINS_HEADERS);
  sheet.setColumnWidth(1, 260);
  sheet.setColumnWidth(2, 260);
}

/** The Staff sheet's one tab, new or from version 0.2.0 (named Passwords then): safe to run on one with rows in it. */
function buildStaffTab_(sheet) {
  if (sheet.getName() !== TAB_STAFF) sheet.setName(TAB_STAFF);
  headerRow_(sheet, STAFF_HEADERS);
  sheet.getRange('B:B').setNumberFormat('@');   // plain text, so a password like 00123456 keeps its zeros
  sheet.getRange('F1').setValue(STAFF_NOTE);
  sheet.getRange('F1').setWrap(true);
  sheet.setColumnWidth(1, 260);
  sheet.setColumnWidth(2, 180);
  sheet.setColumnWidth(3, 160);
  sheet.setColumnWidth(4, 200);
  sheet.setColumnWidth(6, 420);
}

function buildSettingsTab_(sheet) {
  sheet.getRange('B4').setNumberFormat('@');   // plain text, so 17:00 stays "17:00" and not a time of day
  sheet.getRange(1, 1, 4, 3).setValues([
    ['Setting', 'Value', 'In use'],
    ['Late after (minutes)', DEFAULT_LATE_MINUTES, settingsInUseFormula_('B2')],
    ['Very late after (minutes)', DEFAULT_VERY_LATE_MINUTES, settingsInUseFormula_('B3')],
    ['Close-out time', DEFAULT_CLOSE_OUT, ''],
  ]);
  sheet.getRange('C2:C3').setFontColor(COLORS.grey);
  sheet.getRange('A1:C1').setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.getRange('A6').setValue(SETTINGS_NOTE);
  sheet.setColumnWidth(1, 220);
}

// ------------------------------------------------------------------------------------------------
// shareWithAdmins (run after adding an admin): shares the OnTime folder, and so every sheet in it, with the Admins tab

function shareWithAdmins() {
  const props = PropertiesService.getScriptProperties().getProperties() || {};
  const folderId = str_(props.FOLDER_ID).trim();
  const sheetId = str_(props.ADMIN_SHEET_ID).trim();
  if (!folderId || !sheetId) {
    console.log('Run setup first: there is no OnTime folder yet.');
    return { shared: 0, failed: 0 };
  }
  const folder = DriveApp.getFolderById(folderId);
  const tab = SpreadsheetApp.openById(sheetId).getSheetByName(TAB_ADMINS);
  const emails = tab ? rowsOf_(tab, 2, 1).map(function (v) { return normEmail_(v[0]); }).filter(isEmail_) : [];
  const owner = ownerEmail_();
  let shared = 0;
  let failed = 0;
  emails.forEach(function (email) {
    if (email === owner) return;
    if (shareWith_(folder, email, 'OnTime folder', owner)) shared++;
    else failed++;
  });
  console.log('shareWithAdmins: shared the OnTime folder with ' + shared + ' admin(s)' + (failed ? '; ' + failed + ' failed (see the errors above)' : '') + '.');
  return { shared: shared, failed: failed };
}

// ------------------------------------------------------------------------------------------------
// Small helpers

/** Rows firstRow..last of the first numCols columns ([] when there are none). */
function rowsOf_(sheet, firstRow, numCols) {
  const last = sheet.getLastRow();
  if (last < firstRow) return [];
  return sheet.getRange(firstRow, 1, last - firstRow + 1, numCols).getValues();
}

function padRow_(cells, width) {
  const row = cells.slice();
  while (row.length < width) row.push('');
  return row;
}

function str_(v) {
  return v == null ? '' : String(v);
}

/** One line of text: control characters and runs of spaces become one space. */
function oneLine_(v) {
  return str_(v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A comment keeps its line breaks; other control characters become spaces. */
function cleanComment_(s) {
  return str_(s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
}

function normEmail_(v) {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

/** The same pattern as the page's src/roster.js. */
function isEmail_(s) {
  return typeof s === 'string' && s.length <= 254 && /^[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"']+$/.test(s);
}

function endsWith_(s, suffix) {
  return s.length >= suffix.length && s.slice(s.length - suffix.length) === suffix;
}

/** A number from a number cell or a typed number; NaN otherwise. */
function number_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : NaN;
  if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return NaN;
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]';
}

function iso_(v) {
  return isDate_(v) && isFinite(v.getTime()) ? new Date(v.getTime()).toISOString() : null;
}

function sameSet_(a, b) {
  const inA = Object.create(null);
  const inB = Object.create(null);
  a.forEach(function (x) { inA[x] = true; });
  b.forEach(function (x) { inB[x] = true; });
  const keysA = Object.keys(inA);
  return keysA.length === Object.keys(inB).length && keysA.every(function (x) { return inB[x]; });
}

/**
 * User text goes into a cell as text: the leading apostrophe stops Sheets reading "=…", "+…", "-…" or "@…" as a
 * formula (and "3/4" or "10:30" as a date or time). Sheets hides the apostrophe and keeps the rest exactly.
 */
function text_(v) {
  const s = str_(v);
  return s === '' ? '' : "'" + s;
}

function sheetUrl_(id) {
  return 'https://docs.google.com/spreadsheets/d/' + id + '/edit';
}

function hyperlink_(url) {
  return '=HYPERLINK("' + url.replace(/"/g, '""') + '","Open")';
}
