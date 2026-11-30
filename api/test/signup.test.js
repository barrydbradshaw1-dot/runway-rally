import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore, PgStore } from '../src/store.js';
import { classifyEmail, cleanEmail, emailConfig, linkSecret, unsubToken, readUnsubToken, toHtml } from '../src/teacher-signup.js';

// Teacher sign-up (request a key, confirm the email, get the key by email), the owner's queue,
// new keys by email, and update emails with unsubscribe. No real email is sent: a fake mailer
// keeps every message in `outbox`. Set TEST_DATABASE_URL to run against a real Postgres.
async function boot({ env = {}, mailer } = {}) {
  const url = process.env.TEST_DATABASE_URL;
  const store = url ? new PgStore(url) : new MemoryStore();
  await store.init();
  if (url) await store.pool.query('TRUNCATE events, tasks, students, classes, teachers, audit_log, teacher_requests CASCADE');
  const outbox = [];
  const send = mailer === undefined ? async (m) => void outbox.push(m) : mailer;
  const { server, runRetention } = createApp({
    store,
    env: { NODE_ENV: 'test', PUBLIC_URL: 'https://rr.test', OWNER_EMAIL: 'owner@rr.test', EMAIL_SEND_GAP_MS: '0', ...env },
    seed: 3,
    mailer: send,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {}, raw } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { 'content-type': raw ? 'application/x-www-form-urlencoded' : 'application/json', ...headers },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { server, call, store, outbox, runRetention };
}

const OWNER = { 'x-admin-token': 'dev-admin' };
const ask = (call, extra = {}) =>
  call('/api/teacher-requests', { method: 'POST', body: { name: 'Ms Lee', school: 'Lanier Middle', email: 'lee@gwinnett.k12.ga.us', grade: '7', iAmTeacher: true, elapsedMs: 20000, ...extra } });
const linkIn = (msg, kind = 'confirm') => new RegExp(`#${kind}=([A-Za-z0-9_-]{43})`).exec(msg.text)?.[1];
const keyIn = (msg) => /\b(rt_[A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])/.exec(msg.text)?.[1];
const confirmLink = (call, token) => call('/api/teacher-requests/confirm', { method: 'POST', body: { token } });

test('which addresses get a key on their own', () => {
  const c = { schoolDomains: ['fultonschools.org'], blockedDomains: ['spam.example'] };
  assert.equal(classifyEmail('a@gwinnett.k12.ga.us', c).kind, 'school');
  assert.equal(classifyEmail('a@k12.ga.us', c).kind, 'school');
  assert.equal(classifyEmail('a@uga.edu', c).kind, 'school');
  assert.equal(classifyEmail('a@fultonschools.org', c).kind, 'school');
  assert.equal(classifyEmail('a@mail.fultonschools.org', c).kind, 'school');
  assert.equal(classifyEmail('a@notfultonschools.org', c).kind, 'other');
  assert.equal(classifyEmail('a@gmail.com', c).kind, 'personal');
  assert.equal(classifyEmail('a@hotmail.co.uk', c).kind, 'personal');
  assert.equal(classifyEmail('a@gcpsk12.org', c).kind, 'other');
  assert.equal(classifyEmail('a@myisp.example', { personalDomains: ['myisp.example'] }).kind, 'personal');
  // a school list entry wins over the personal list
  assert.equal(classifyEmail('a@gmail.com', { schoolDomains: ['gmail.com'] }).kind, 'school');
  assert.equal(classifyEmail('a@k12.ga.us.evil.com', c).kind, 'other');
  assert.equal(classifyEmail('a@x.spam.example', c).kind, 'blocked');
  assert.equal(cleanEmail(' Lee@Gwinnett.K12.GA.US '), 'Lee@gwinnett.k12.ga.us');
  for (const bad of ['', 'nope', 'a@b', 'a@@b.com', 'a b@c.com', 'a@b..com', 'x'.repeat(250) + '@a.com', 42]) assert.equal(cleanEmail(bad), null, String(bad));
  assert.equal(emailConfig({}).provider, 'off');
  assert.equal(emailConfig({ RESEND_API_KEY: 'k' }).provider, 'off', 'needs EMAIL_FROM too');
  assert.equal(emailConfig({ RESEND_API_KEY: 'k', EMAIL_FROM: 'Runway Rally <hi@x.org>' }).provider, 'resend');
  assert.equal(emailConfig({ EMAIL_PROVIDER: 'log', NODE_ENV: 'production' }).provider, 'off', 'never prints keys to production logs');
  assert.equal(emailConfig({ DOMAIN: 'runwayrallymath.com' }).publicUrl, 'https://runwayrallymath.com');
  assert.match(toHtml('a <b>\n\nhttps://x.org/a'), /&lt;b&gt;.*<a href="https:\/\/x.org\/a">/s);
});

test('unsubscribe links are signed and cannot be made up', () => {
  const secret = linkSecret({ ADMIN_TOKEN: 'abc' });
  const id = '6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f';
  const t = unsubToken(secret, id);
  assert.equal(readUnsubToken(secret, t), id);
  assert.equal(readUnsubToken(linkSecret({ ADMIN_TOKEN: 'other' }), t), null);
  assert.equal(readUnsubToken(secret, t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')), null);
  assert.equal(readUnsubToken(secret, `${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}.${t.split('.')[1]}`), null);
  assert.equal(linkSecret({ NODE_ENV: 'production' }), '');
});

test('a school address confirms by email and gets its key by email, never on screen', async () => {
  const { server, call, outbox, store } = await boot();
  try {
    const r = await ask(call);
    assert.equal(r.status, 202);
    assert.equal(r.json.emailOn, true);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, 'lee@gwinnett.k12.ga.us');
    assert.match(outbox[0].subject, /Confirm/);
    const token = linkIn(outbox[0]);
    assert.ok(token);
    assert.match(outbox[0].text, /https:\/\/rr\.test\/teachers\/#confirm=/);

    const c = await confirmLink(call, token);
    assert.equal(c.status, 200);
    assert.deepEqual(c.json, { result: 'key-sent' });
    assert.doesNotMatch(c.text, /rt_/);
    const welcome = outbox[1];
    assert.equal(welcome.to, 'lee@gwinnett.k12.ga.us');
    assert.match(welcome.subject, /teacher key/);
    assert.match(welcome.text, /https:\/\/rr\.test\/admin\//);
    assert.match(welcome.text, /up to 5 classes and 150 students/);
    const key = keyIn(welcome);
    assert.ok(key);

    // the key works, and the teacher is signed up for updates
    const me = await call('/api/admin/me', { headers: { 'x-admin-token': key } });
    assert.equal(me.status, 200);
    assert.equal(me.json.name, 'Ms Lee');
    assert.equal(me.json.email, 'lee@gwinnett.k12.ga.us');
    assert.equal(me.json.updates, true);

    // the link works once
    assert.equal((await confirmLink(call, token)).status, 410);
    assert.equal((await confirmLink(call, 'x'.repeat(43))).status, 410);

    // the owner sees it as handled, with no key anywhere
    const q = await call('/api/admin/teacher-requests', { headers: OWNER });
    assert.equal(q.json.requests[0].status, 'approved');
    assert.equal(q.json.requests[0].auto, true);
    assert.doesNotMatch(q.text, /rt_|tokenHash/);
    const teachers = await call('/api/admin/teachers', { headers: OWNER });
    assert.equal(teachers.json.teachers[0].email, 'lee@gwinnett.k12.ga.us');
    assert.doesNotMatch(teachers.text, /keyHash|rt_/);
    // teachers can't see the queue
    assert.equal((await call('/api/admin/teacher-requests', { headers: { 'x-admin-token': key } })).status, 403);
    assert.ok((await store.listAudit(20)).some((a) => a.action === 'add_teacher' && a.detail.via === 'school_email'));
  } finally {
    server.close();
  }
});

test('with TEACHER_AUTO_APPROVE_ALL=0, an unknown school domain waits for the owner, who approves or turns it down', async () => {
  const { server, call, outbox } = await boot({ env: { TEACHER_AUTO_APPROVE_ALL: '0' } });
  try {
    await ask(call, { email: 'lee.teacher@gcpsk12.org' });
    const c = await confirmLink(call, linkIn(outbox[0]));
    assert.deepEqual(c.json, { result: 'review' });
    // the teacher hears it is waiting and the owner gets a heads-up; nobody gets a key yet
    assert.deepEqual(outbox.slice(1).map((m) => m.to), ['lee.teacher@gcpsk12.org', 'owner@rr.test']);
    assert.ok(outbox.every((m) => !keyIn(m)));
    assert.match(outbox[2].text, /not a known school domain/);

    const q = await call('/api/admin/teacher-requests', { headers: OWNER });
    const r = q.json.requests[0];
    assert.equal(r.status, 'review');
    assert.equal(r.why, 'not a known school domain');
    const ok = await call(`/api/admin/teacher-requests/${r.id}/approve`, { method: 'POST', headers: OWNER });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.request.status, 'approved');
    assert.doesNotMatch(ok.text, /rt_/);
    const key = keyIn(outbox.at(-1));
    assert.equal(outbox.at(-1).to, 'lee.teacher@gcpsk12.org');
    assert.equal((await call('/api/admin/me', { headers: { 'x-admin-token': key } })).status, 200);
    assert.equal((await call(`/api/admin/teacher-requests/${r.id}/approve`, { method: 'POST', headers: OWNER })).status, 409);

    // a second request from another address, turned down with a polite note
    await ask(call, { name: 'Pat', email: 'pat@someacademy.org' });
    await confirmLink(call, linkIn(outbox.at(-1)));
    const pat = (await call('/api/admin/teacher-requests', { headers: OWNER })).json.requests.find((x) => x.name === 'Pat');
    const no = await call(`/api/admin/teacher-requests/${pat.id}/deny`, { method: 'POST', headers: OWNER, body: { note: 'We are only open to Georgia schools for now.' } });
    assert.equal(no.json.emailed, true);
    assert.equal(outbox.at(-1).to, 'pat@someacademy.org');
    assert.match(outbox.at(-1).text, /only open to Georgia schools/);
    assert.ok(!keyIn(outbox.at(-1)));
  } finally {
    server.close();
  }
});

test('an address nobody confirmed is never emailed a denial, and the owner can approve it to its inbox', async () => {
  const { server, call, outbox } = await boot();
  try {
    await ask(call, { name: 'Sam', email: 'sam@somewhere.org' });
    await ask(call, { name: 'Kim', email: 'kim@somewhere.org' });
    const list = (await call('/api/admin/teacher-requests', { headers: OWNER })).json.requests;
    assert.ok(list.every((x) => x.status === 'unconfirmed' && x.why === 'not a known school domain'));
    const sent = outbox.length;
    const sam = list.find((x) => x.name === 'Sam');
    const no = await call(`/api/admin/teacher-requests/${sam.id}/deny`, { method: 'POST', headers: OWNER, body: {} });
    assert.equal(no.json.emailed, false);
    assert.equal(outbox.length, sent);
    const kim = list.find((x) => x.name === 'Kim');
    assert.equal((await call(`/api/admin/teacher-requests/${kim.id}/approve`, { method: 'POST', headers: OWNER })).status, 200);
    assert.equal(outbox.at(-1).to, 'kim@somewhere.org');
    assert.ok(keyIn(outbox.at(-1)));
    // the confirm link from earlier no longer does anything
    assert.equal((await confirmLink(call, linkIn(outbox[1]))).status, 410);
  } finally {
    server.close();
  }
});

test('the form turns away bots and repeat requests', async () => {
  const { server, call, outbox } = await boot();
  try {
    assert.equal((await ask(call, { email: 'bad' })).status, 400);
    assert.equal((await ask(call, { iAmTeacher: false })).status, 400);
    assert.equal((await ask(call, { elapsedMs: 800 })).status, 400);
    // the hidden field: a normal answer, nothing stored or sent
    const bot = await ask(call, { website: 'http://spam.example' });
    assert.equal(bot.status, 202);
    assert.equal(outbox.length, 0);
    assert.equal((await call('/api/admin/teacher-requests', { headers: OWNER })).json.requests.length, 0);
    // five tries in ten minutes from one place, then wait
    assert.equal((await ask(call)).status, 202);
    assert.equal((await ask(call)).status, 429);
  } finally {
    server.close();
  }
  const two = await boot({ env: { TEACHER_SIGNUP: '0' } });
  try {
    assert.equal((await ask(two.call)).status, 503);
  } finally {
    two.server.close();
  }
});

test('at most three requests a day for one address', async () => {
  const { server, call, outbox, store } = await boot();
  try {
    for (let i = 0; i < 3; i++) await store.createTeacherRequest({ id: crypto.randomUUID(), kind: 'signup', name: 'x', email: 'lee@gwinnett.k12.ga.us', status: 'unconfirmed', createdAt: new Date().toISOString() });
    assert.equal((await ask(call)).status, 202);
    assert.equal(outbox.length, 0);
  } finally {
    server.close();
  }
});

test('with email off, requests wait in the console and nothing is sent', async () => {
  const { server, call } = await boot({ mailer: null });
  try {
    const r = await ask(call, { email: 'lee@gcpsk12.org' });
    assert.equal(r.status, 202);
    assert.equal(r.json.emailOn, false);
    const q = await call('/api/admin/teacher-requests', { headers: OWNER });
    assert.equal(q.json.email.on, false);
    assert.equal(q.json.requests[0].mailOff, true);
    const ok = await call(`/api/admin/teacher-requests/${q.json.requests[0].id}/approve`, { method: 'POST', headers: OWNER });
    assert.equal(ok.status, 503);
    // no teacher was made without a way to deliver the key
    assert.equal((await call('/api/admin/teachers', { headers: OWNER })).json.teachers.length, 0);
    const send = await call('/api/admin/emails/send', { method: 'POST', headers: OWNER, body: { subject: 'Hi', body: 'Hi', expect: 0 } });
    assert.equal(send.status, 503);
  } finally {
    server.close();
  }
});

test('if the key email fails, no teacher is made and the link still works', async () => {
  let fail = false;
  const outbox = [];
  const { server, call } = await boot({
    mailer: async (m) => {
      if (fail) throw new Error('provider down');
      outbox.push(m);
    },
  });
  try {
    await ask(call);
    const token = linkIn(outbox[0]);
    fail = true;
    const c = await confirmLink(call, token);
    assert.equal(c.status, 502);
    assert.doesNotMatch(c.text, /provider down/);
    assert.equal((await call('/api/admin/teachers', { headers: OWNER })).json.teachers.length, 0);
    fail = false;
    assert.deepEqual((await confirmLink(call, token)).json, { result: 'key-sent' });
  } finally {
    server.close();
  }
});

test('a lost key: a link by email gives a new key and the old one stops', async () => {
  const { server, call, outbox } = await boot();
  try {
    await ask(call);
    await confirmLink(call, linkIn(outbox[0]));
    const oldKey = keyIn(outbox[1]);

    // unknown addresses get the same answer and no email
    const none = await call('/api/teacher-requests/lost', { method: 'POST', body: { email: 'nobody@gwinnett.k12.ga.us' } });
    assert.equal(none.status, 202);
    assert.equal(outbox.length, 2);

    const lost = await call('/api/teacher-requests/lost', { method: 'POST', body: { email: 'LEE@gwinnett.k12.ga.us' } });
    assert.equal(lost.status, 202);
    assert.equal(outbox.length, 3);
    assert.match(outbox[2].subject, /new Runway Rally teacher key/);
    assert.ok(!keyIn(outbox[2]), 'the link email has no key in it');
    // the old key still works until the link is used
    assert.equal((await call('/api/admin/me', { headers: { 'x-admin-token': oldKey } })).status, 200);
    const c = await confirmLink(call, linkIn(outbox[2], 'newkey'));
    assert.deepEqual(c.json, { result: 'new-key' });
    const newKey = keyIn(outbox[3]);
    assert.notEqual(newKey, oldKey);
    assert.equal((await call('/api/admin/me', { headers: { 'x-admin-token': oldKey } })).status, 403);
    assert.equal((await call('/api/admin/me', { headers: { 'x-admin-token': newKey } })).status, 200);
    assert.equal((await confirmLink(call, linkIn(outbox[2], 'newkey'))).status, 410);

    // asking for a key again with the same address sends a new-key link, not a second account
    await ask(call);
    assert.match(outbox.at(-1).subject, /new Runway Rally teacher key/);
    assert.equal((await call('/api/admin/teachers', { headers: OWNER })).json.teachers.length, 1);
  } finally {
    server.close();
  }
});

test('expired links stop working', async () => {
  let t = Date.now();
  const store = new MemoryStore();
  const outbox = [];
  const { server } = createApp({ store, env: { NODE_ENV: 'test', EMAIL_SEND_GAP_MS: '0' }, now: () => t, mailer: async (m) => void outbox.push(m) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  try {
    await call('/api/teacher-requests', { name: 'Ms Lee', school: 'Lanier', email: 'lee@gwinnett.k12.ga.us', grade: '6', iAmTeacher: true, elapsedMs: 9000 });
    t += 25 * 3_600_000;
    assert.equal((await call('/api/teacher-requests/confirm', { token: linkIn(outbox[0]) })).status, 410);
  } finally {
    server.close();
  }
});

test('update emails: preview, test, send to everyone signed up, unsubscribe', async () => {
  const { server, call, outbox, store } = await boot({ env: { BUSINESS_ADDRESS: 'PO Box 1, Lawrenceville, GA 30046' } });
  try {
    // three teachers: two with email, one without
    for (const [name, email] of [['Ms Lee', 'lee@gwinnett.k12.ga.us'], ['Mr Diaz', 'diaz@cobbk12.org']]) {
      assert.equal((await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name, email } })).status, 201);
    }
    await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name: 'No Email' } });
    assert.equal((await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name: 'Dup', email: 'LEE@gwinnett.k12.ga.us' } })).status, 409);

    let st = (await call('/api/admin/emails', { headers: OWNER })).json;
    assert.equal(st.on, true);
    assert.equal(st.teachers, 3);
    assert.equal(st.withEmail, 2);
    assert.equal(st.subscribed, 2);

    const draft = { subject: 'New in Runway Rally', body: 'Hi {name},\n\nSpanish help is here.' };
    const pre = await call('/api/admin/emails/preview', { method: 'POST', headers: OWNER, body: draft });
    assert.match(pre.json.text, /^Hi Ms\. Rivera,/);
    assert.match(pre.json.text, /PO Box 1/);
    assert.equal(outbox.length, 0);

    const t = await call('/api/admin/emails/test', { method: 'POST', headers: OWNER, body: draft });
    assert.equal(t.json.sentTo, 'owner@rr.test');
    assert.equal(outbox[0].subject, '[Test] New in Runway Rally');

    assert.equal((await call('/api/admin/emails/send', { method: 'POST', headers: OWNER, body: { ...draft, expect: 5 } })).status, 409);
    const go = await call('/api/admin/emails/send', { method: 'POST', headers: OWNER, body: { ...draft, expect: 2 } });
    assert.equal(go.status, 202);
    for (let i = 0; i < 50 && (st = (await call('/api/admin/emails', { headers: OWNER })).json).running; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual({ ...st.last, at: undefined }, { at: undefined, recipients: 2, sent: 2, failed: 0 });
    const sent = outbox.slice(1);
    assert.deepEqual(sent.map((m) => m.to).sort(), ['diaz@cobbk12.org', 'lee@gwinnett.k12.ga.us']);
    const lee = sent.find((m) => m.to === 'lee@gwinnett.k12.ga.us');
    assert.match(lee.text, /^Hi Ms Lee,/);
    assert.match(lee.text, /Stop these updates: https:\/\/rr\.test\/teachers\/#unsub=/);
    assert.match(lee.headers['List-Unsubscribe'], /^<https:\/\/rr\.test\/api\/teacher-email\/unsubscribe\?t=/);
    assert.equal(lee.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    // counts only in the log
    const log = (await store.listAudit(50)).find((a) => a.action === 'email_update');
    assert.deepEqual(log.detail, { recipients: 2, sent: 2, failed: 0 });
    assert.equal(st.history.length, 1);

    // Lee unsubscribes with the one-click header (a form post with the code in the address)
    const oneClick = lee.headers['List-Unsubscribe'].slice(1, -1).replace('https://rr.test', '');
    const u = await call(oneClick, { method: 'POST', raw: 'List-Unsubscribe=One-Click' });
    assert.equal(u.status, 200);
    // Diaz with the link in the email (the page posts the code)
    const diaz = sent.find((m) => m.to === 'diaz@cobbk12.org');
    const token = /#unsub=([^\s]+)/.exec(diaz.text)[1];
    assert.equal((await call('/api/teacher-email/unsubscribe', { method: 'POST', body: { token } })).status, 200);
    assert.equal((await call('/api/teacher-email/unsubscribe', { method: 'POST', body: { token: token.slice(0, -2) + 'zz' } })).status, 400);
    assert.equal((await call(`/api/teacher-email/unsubscribe?t=${token}`)).status, 303);
    st = (await call('/api/admin/emails', { headers: OWNER })).json;
    assert.equal(st.subscribed, 0);
    assert.equal((await call('/api/admin/emails/send', { method: 'POST', headers: OWNER, body: { ...draft, expect: 0 } })).status, 400);
    const list = (await call('/api/admin/teachers', { headers: OWNER })).json.teachers;
    assert.ok(list.filter((x) => x.email).every((x) => x.updatesOff));
  } finally {
    server.close();
  }
});

test('update emails need the postal address; teachers can turn updates back on; the owner can set an email', async () => {
  const { server, call, outbox } = await boot();
  try {
    const add = await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name: 'Ms Lee' } });
    const T = { 'x-admin-token': add.json.key };
    assert.equal((await call('/api/admin/me', { headers: T })).json.updates, false, 'no email yet');
    assert.equal((await call(`/api/admin/teachers/${add.json.teacher.id}`, { method: 'PATCH', headers: OWNER, body: { email: 'nope' } })).status, 400);
    const set = await call(`/api/admin/teachers/${add.json.teacher.id}`, { method: 'PATCH', headers: OWNER, body: { email: 'lee@gwinnett.k12.ga.us' } });
    assert.deepEqual(set.json, { email: 'lee@gwinnett.k12.ga.us' });
    // setting the email leaves the limits alone
    const t = (await call('/api/admin/teachers', { headers: OWNER })).json.teachers[0];
    assert.equal(t.limits.custom, false);
    assert.equal((await call('/api/admin/me', { headers: T })).json.updates, true);

    assert.equal((await call('/api/admin/me', { method: 'PATCH', headers: T, body: { updates: false } })).status, 200);
    assert.equal((await call('/api/admin/me', { headers: T })).json.updates, false);
    assert.equal((await call('/api/admin/me', { method: 'PATCH', headers: T, body: { updates: true } })).status, 200);
    assert.equal((await call('/api/admin/me', { method: 'PATCH', headers: OWNER, body: { updates: true } })).status, 403);
    assert.equal((await call('/api/admin/emails', { headers: T })).status, 403);

    const send = await call('/api/admin/emails/send', { method: 'POST', headers: OWNER, body: { subject: 'Hi', body: 'Hello', expect: 1 } });
    assert.equal(send.status, 400);
    assert.match(send.json.error, /BUSINESS_ADDRESS/);
    assert.equal((await call('/api/admin/emails/preview', { method: 'POST', headers: OWNER, body: { subject: '', body: 'x' } })).status, 400);
    assert.equal(outbox.length, 0);
  } finally {
    server.close();
  }
});

test('old requests are deleted by the retention schedule', async () => {
  const { server, call, outbox, runRetention } = await boot();
  try {
    await ask(call);
    assert.equal(outbox.length, 1);
    assert.equal((await runRetention(Date.now() + 91 * 86_400_000)).teacherRequests, 1);
    assert.equal((await call('/api/admin/teacher-requests', { headers: OWNER })).json.requests.length, 0);
  } finally {
    server.close();
  }
});

test('the sign-up page is served', async () => {
  const { server, call } = await boot();
  try {
    const page = await call('/teachers/');
    assert.equal(page.status, 200);
    assert.match(page.text, /teachers\.js/);
  } finally {
    server.close();
  }
});

test('Gmail and other personal email is refused at the form, and nothing is saved or sent', async () => {
  const { server, call, outbox, store } = await boot({ env: { PERSONAL_EMAIL_DOMAINS: 'myisp.example' } });
  try {
    for (const email of ['lee@gmail.com', 'Lee@Yahoo.com', 'lee@icloud.com', 'lee@myisp.example']) {
      const r = await ask(call, { email });
      assert.equal(r.status, 400, email);
      assert.match(r.json.error, /school email address/);
    }
    assert.equal(outbox.length, 0);
    assert.equal((await call('/api/admin/teacher-requests', { headers: OWNER })).json.requests.length, 0);

    // a personal request saved before this change can't be approved, only turned down
    const old = { id: '11111111-2222-4333-8444-555555555555', kind: 'signup', name: 'Old', school: 'X', grade: '7', email: 'old@gmail.com', emailKind: 'personal', why: 'personal email', status: 'review', tokenHash: null, createdAt: new Date().toISOString() };
    await store.createTeacherRequest(old);
    const no = await call(`/api/admin/teacher-requests/${old.id}/approve`, { method: 'POST', headers: OWNER });
    assert.equal(no.status, 409);
    assert.match(no.json.error, /school email/);
    assert.equal((await call('/api/admin/teachers', { headers: OWNER })).json.teachers.length, 0);
    assert.equal((await call(`/api/admin/teacher-requests/${old.id}/deny`, { method: 'POST', headers: OWNER, body: {} })).status, 200);

    // the lost-key form still answers the same for any address
    assert.equal((await call('/api/teacher-requests/lost', { method: 'POST', body: { email: 'lee@gmail.com' } })).status, 202);
  } finally {
    server.close();
  }
});

test('TEACHER_SCHOOL_LIST_ONLY=1 refuses unknown domains too, and school addresses still get a key', async () => {
  const { server, call, outbox } = await boot({ env: { TEACHER_SCHOOL_LIST_ONLY: '1', SCHOOL_DOMAINS: 'cobbk12.org' } });
  try {
    const r = await ask(call, { email: 'lee@gcpsk12.org' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /support@/);
    assert.equal(outbox.length, 0);
    assert.equal((await ask(call, { email: 'kim@cobbk12.org' })).status, 202);
    assert.deepEqual((await confirmLink(call, linkIn(outbox[0]))).json, { result: 'key-sent' });
    assert.ok(keyIn(outbox.at(-1)));
    assert.equal((await call('/api/admin/teacher-requests', { headers: OWNER })).json.email.schoolListOnly, true);
  } finally {
    server.close();
  }
});

test('the teacher FAQ is served, plain, and linked from sign-up and the console', async () => {
  const { server, call } = await boot();
  try {
    const page = await call('/faq/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(page.text, /Teacher FAQ/);
    assert.ok(!/<script/i.test(page.text), 'plain page, no scripts');
    assert.ok(page.text.includes('support@nexusdataengineering.com'));
    // the limits it names are the defaults the server uses
    assert.match(page.text, /5 classes and 150 students/);
    assert.ok((await call('/teachers/teachers.js')).text.includes('/faq/'));
    assert.ok((await call('/admin/admin.js')).text.includes('/faq/'));
  } finally {
    server.close();
  }
});

test('a district on its own domain gets a key automatically, the owner hears about it and sees the teacher', async () => {
  const { server, call, outbox } = await boot();
  try {
    await ask(call, { name: 'Ms Lee', school: 'Lanier Middle', email: 'lee@gcpsk12.org' });
    assert.deepEqual((await confirmLink(call, linkIn(outbox[0]))).json, { result: 'key-sent' });
    const welcome = outbox.find((m) => m.to === 'lee@gcpsk12.org' && keyIn(m));
    assert.ok(welcome, 'the teacher gets their key');
    const note = outbox.find((m) => m.to === 'owner@rr.test');
    assert.match(note.subject, /New teacher: Ms Lee/);
    assert.match(note.text, /Lanier Middle/);
    assert.match(note.text, /lee@gcpsk12\.org/);
    assert.ok(!keyIn(note), 'the owner never sees the key');
    // nothing waits in the queue, and the teacher shows with their school and email
    const q = (await call('/api/admin/teacher-requests', { headers: OWNER })).json;
    assert.equal(q.email.autoApproveAll, true);
    assert.equal(q.requests[0].status, 'approved');
    const t = (await call('/api/admin/teachers', { headers: OWNER })).json.teachers.find((x) => x.email === 'lee@gcpsk12.org');
    assert.equal(t.school, 'Lanier Middle');
    assert.ok(t.createdAt);
    // Remove ends the key
    const key = keyIn(welcome);
    assert.equal((await call('/api/admin/me', { headers: { 'x-admin-token': key } })).status, 200);
    assert.equal((await call(`/api/admin/teachers/${t.id}`, { method: 'DELETE', headers: OWNER })).status, 200);
    assert.notEqual((await call('/api/admin/me', { headers: { 'x-admin-token': key } })).status, 200);

    // a k12 address gets its key with no note to the owner
    const before = outbox.filter((m) => m.to === 'owner@rr.test').length;
    await ask(call, { name: 'Kim', email: 'kim@gwinnett.k12.ga.us' });
    await confirmLink(call, linkIn(outbox.at(-1)));
    assert.equal(outbox.filter((m) => m.to === 'owner@rr.test').length, before);
  } finally {
    server.close();
  }
});
