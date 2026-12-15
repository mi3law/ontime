// Runs apps-script/Code.js in a Node vm context against the Google stand-in (dev/google-mock.js), with a clock the
// tests move by hand. The stand-in lives in this (the test's) realm and Code.js in the vm's, as Apps Script's own
// objects do, so a script that leans on instanceof Date or instanceof Array fails here too.
// Synthetic data only: every address is on school.test or example.com.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Mock = require('../../dev/google-mock.js');

const ROOT = path.join(__dirname, '..', '..');
const CODE_PATH = path.join(ROOT, 'apps-script', 'Code.js');
const DEFAULT_NOW = Date.parse('2026-12-15T07:30:00Z');   // Tuesday 15 December 2026, 10:30 in Kuwait
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const DEFAULT_PROPERTIES = Object.freeze({ GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_DOMAIN: 'school.test', INITIAL_ADMINS: 'admin@school.test' });

const codeExists = () => fs.existsSync(CODE_PATH);

// properties: the script properties to start with (null or undefined values are left out). tokeninfo: optional
// replacement for the stand-in's tokeninfo answer, (idToken, defaultAnswer) -> { status, body }.
function loadBackend({
  now = DEFAULT_NOW,
  properties = DEFAULT_PROPERTIES,
  ownerEmail = 'owner@school.test',
  runSetup = true,
  tokeninfo,
  timeZone = 'Asia/Kuwait',
} = {}) {
  let clock = now;
  const logs = { log: [], error: [], all: [] };
  const say = kind => (...args) => {
    // Errors made inside the vm aren't instanceof this realm's Error, so look at the tag instead.
    const line = args.map(a => (Object.prototype.toString.call(a) === '[object Error]' ? a.stack || a.message : typeof a === 'string' ? a : safeJson(a))).join(' ');
    (logs[kind] || logs.log).push(line);
    logs.all.push(line);
    if (process.env.ONTIME_SHOW_LOGS === '1') process.stderr.write(`[Code.js ${kind}] ${line}\n`);
  };
  const props = properties || {};
  const mock = Mock.create({ timeZone, ownerEmail, clientId: props.GOOGLE_CLIENT_ID, now: () => clock, tokeninfo });
  const scriptProps = mock.globals.PropertiesService.getScriptProperties();
  for (const k of Object.keys(props)) if (props[k] !== undefined && props[k] !== null) scriptProps.setProperty(k, String(props[k]));

  const ctx = { console: { log: say('log'), info: say('log'), warn: say('log'), error: say('error') } };
  mock.install(ctx);
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), ctx, { filename: 'Code.js' });
  const VmDate = vm.runInContext('Date', ctx);
  ctx.now_ = () => new VmDate(clock);

  const postRaw = body => {
    const contents = typeof body === 'string' ? body : JSON.stringify(body);
    const output = ctx.doPost({ postData: { contents, type: 'text/plain', length: contents.length, name: 'postData' }, parameter: {}, parameters: {}, queryString: '', contentLength: contents.length });
    const text = output.getContent();
    return { output, text, json: JSON.parse(text) };
  };
  const api = {
    ctx,
    mock,
    logs,
    post: body => postRaw(body).json,
    postRaw,
    run: (name, ...args) => ctx[name](...args),
    now: () => clock,
    setNow(ms) { clock = ms; },
    advance(ms) { clock += ms; },
    // A made-up ID token dated by this clock and made for GOOGLE_CLIENT_ID, as Google's would be; claims override.
    idToken: claims => mock.idToken(claims),
    signIn(email, name) {
      const claims = name === undefined ? { email } : { email, name };
      const answer = api.post({ action: 'session', idToken: mock.idToken(claims) });
      return { token: answer && answer.session ? answer.session.token : null, answer };
    },
  };
  if (runSetup) ctx.setup();
  return api;
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

module.exports = { loadBackend, codeExists, CODE_PATH, ROOT, DEFAULT_NOW, DEFAULT_PROPERTIES, CLIENT_ID, Mock };
