import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { emailConfig, makeMailer, DEFAULT_SUPPORT_EMAIL } from '../src/teacher-signup.js';

// The support page and form: the form emails SUPPORT_EMAIL with the sender as reply-to and keeps
// nothing. No real email is sent: a fake mailer keeps every message in `outbox`.
async function boot({ env = {}, mailer } = {}) {
  const store = new MemoryStore();
  await store.init();
  const outbox = [];
  const send = mailer === undefined ? async (m) => void outbox.push(m) : mailer;
  const { server } = createApp({ store, env: { NODE_ENV: 'test', PUBLIC_URL: 'https://rr.test', ...env }, seed: 5, mailer: send });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* page */
    }
    return { status: res.status, json, text };
  };
  return { server, call, store, outbox };
}

const msg = (extra = {}) => ({ name: 'Ms Lee', email: 'lee@gcpsk12.org', role: 'teacher', message: 'My class code stopped letting students join. Can you help?', elapsedMs: 9000, ...extra });

test('the support address is one setting, support@runwayrallymath.com unless SUPPORT_EMAIL says otherwise', () => {
  assert.equal(DEFAULT_SUPPORT_EMAIL, 'support@runwayrallymath.com');
  assert.equal(emailConfig({}).supportEmail, 'support@runwayrallymath.com');
  assert.equal(emailConfig({ SUPPORT_EMAIL: ' help@example.org ' }).supportEmail, 'help@example.org');
  assert.equal(emailConfig({ SUPPORT_EMAIL: 'not an email' }).supportEmail, 'support@runwayrallymath.com');
  // replies to our emails go to support, unless EMAIL_REPLY_TO is set
  assert.equal(emailConfig({}).replyTo, 'support@runwayrallymath.com');
  assert.equal(emailConfig({ EMAIL_REPLY_TO: 'me@example.org' }).replyTo, 'me@example.org');
});

test('a message is emailed to support with the sender as reply-to, and nothing is stored', async () => {
  const { server, call, store, outbox } = await boot();
  try {
    const info = await call('/api/support');
    assert.equal(info.json.formOn, true);
    assert.equal(info.json.email, 'support@runwayrallymath.com');
    assert.deepEqual(Object.keys(info.json.roles), ['teacher', 'parent', 'school', 'other']);

    const r = await call('/api/support', { method: 'POST', body: msg() });
    assert.equal(r.status, 202);
    assert.equal(outbox.length, 1);
    const m = outbox[0];
    assert.equal(m.to, 'support@runwayrallymath.com');
    assert.equal(m.replyTo, 'lee@gcpsk12.org');
    assert.match(m.subject, /Teacher, Ms Lee/);
    assert.ok(m.text.includes('My class code stopped letting students join'));
    assert.ok(m.text.includes('lee@gcpsk12.org'));
    // nothing about the message is kept, not even in the audit log
    assert.equal((await store.listAudit()).length, 0);

    // parents may write from personal email
    assert.equal((await call('/api/support', { method: 'POST', body: msg({ email: 'mom@gmail.com', role: 'parent' }) })).status, 202);
    assert.match(outbox[1].subject, /Parent or family/);
  } finally {
    server.close();
  }
});

test('the form checks what it gets and turns away bots quietly', async () => {
  const { server, call, outbox } = await boot();
  try {
    const bad = async (body, re) => {
      const r = await call('/api/support', { method: 'POST', body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.json.error, re);
    };
    await bad(msg({ name: 'L' }), /name/);
    await bad(msg({ email: 'nope' }), /email/);
    await bad(msg({ role: 'robot' }), /who you are/);
    await bad(msg({ message: 'help' }), /a little more/);
    await bad(msg({ message: 'x'.repeat(4001) }), /too long/);
    // the five tries above used up this address's limit, so the rest come from a fresh server
  } finally {
    server.close();
  }
  const b = await boot();
  try {
    const r = await b.call('/api/support', { method: 'POST', body: msg({ elapsedMs: 500 }) });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /very fast/);
    // a bot that fills the hidden field gets a normal answer, and nothing is sent
    assert.equal((await b.call('/api/support', { method: 'POST', body: msg({ website: 'http://spam' }) })).status, 202);
    assert.equal(b.outbox.length, 0);
  } finally {
    b.server.close();
  }
  assert.equal(outbox.length, 0);
});

test('each address can send 5 messages in 10 minutes, and the server a daily limit', async () => {
  const { server, call, outbox } = await boot({ env: { SUPPORT_DAILY_LIMIT: '2' } });
  try {
    assert.equal((await call('/api/support', { method: 'POST', body: msg() })).status, 202);
    assert.equal((await call('/api/support', { method: 'POST', body: msg() })).status, 202);
    const busy = await call('/api/support', { method: 'POST', body: msg() });
    assert.equal(busy.status, 429);
    assert.match(busy.json.error, /support@runwayrallymath\.com/);
    assert.equal(outbox.length, 2);
    await call('/api/support', { method: 'POST', body: msg() });
    await call('/api/support', { method: 'POST', body: msg() });
    const slow = await call('/api/support', { method: 'POST', body: msg() });
    assert.equal(slow.status, 429);
    assert.match(slow.json.error, /too many messages/);
  } finally {
    server.close();
  }
});

test('with email off, the form is off and people are given the address', async () => {
  const { server, call } = await boot({ mailer: null });
  try {
    assert.equal((await call('/api/support')).json.formOn, false);
    const r = await call('/api/support', { method: 'POST', body: msg() });
    assert.equal(r.status, 503);
    assert.match(r.json.error, /email support@runwayrallymath\.com/);
    const page = await call('/support/');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('mailto:support@runwayrallymath.com'));
  } finally {
    server.close();
  }
});

test('a failed send says so and points to the address', async () => {
  const { server, call } = await boot({ mailer: async () => { throw new Error('down'); } });
  try {
    const r = await call('/api/support', { method: 'POST', body: msg() });
    assert.equal(r.status, 502);
    assert.match(r.json.error, /support@runwayrallymath\.com/);
  } finally {
    server.close();
  }
});

test('SUPPORT_EMAIL changes the address on every page and where the form sends', async () => {
  const { server, call, outbox } = await boot({ env: { SUPPORT_EMAIL: 'help@example.org' } });
  try {
    for (const path of ['/support/', '/faq/', '/privacy/']) {
      const page = await call(path);
      assert.ok(page.text.includes('help@example.org'), path);
      assert.ok(!page.text.includes('support@runwayrallymath.com'), path);
    }
    await call('/api/support', { method: 'POST', body: msg() });
    assert.equal(outbox[0].to, 'help@example.org');
  } finally {
    server.close();
  }
});

test('pages link to support and use the new address', async () => {
  const { server, call } = await boot();
  try {
    const faq = await call('/faq/');
    assert.ok(faq.text.includes('href="/support/"'));
    assert.ok(!faq.text.includes('nexusdataengineering.com'));
    const privacy = await call('/privacy/');
    assert.ok(privacy.text.includes('support@runwayrallymath.com'));
    assert.ok(!privacy.text.includes('support@nexusdataengineering.com'));
    for (const js of ['/app.js', '/teachers/teachers.js', '/admin/admin.js']) assert.ok((await call(js)).text.includes('/support/'), js);
    const page = await call('/support/');
    for (const href of ['/faq/', '/teachers/#lost', '/privacy/', '/support/support.js']) assert.ok(page.text.includes(href), href);
  } finally {
    server.close();
  }
});

test('Resend gets the reply-to of the message when it has one', async () => {
  const sent = [];
  const fetchImpl = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({}) };
  };
  const send = makeMailer(emailConfig({ RESEND_API_KEY: 'k', EMAIL_FROM: 'Runway Rally <hello@runwayrallymath.com>' }), { fetchImpl });
  await send({ to: 'support@runwayrallymath.com', subject: 's', text: 't', replyTo: 'lee@gcpsk12.org' });
  await send({ to: 'lee@gcpsk12.org', subject: 's', text: 't' });
  assert.equal(sent[0].reply_to, 'lee@gcpsk12.org');
  assert.equal(sent[1].reply_to, 'support@runwayrallymath.com');
});
