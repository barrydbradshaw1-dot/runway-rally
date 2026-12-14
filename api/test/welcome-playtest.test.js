import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';

// "Watch a playtest" on the welcome page: anyone can watch a made-up student play, in a demo class of
// its own that belongs to nobody. It never touches a real class, a teacher's sample class or a real student.
async function boot(env = {}) {
  const store = new MemoryStore();
  await store.init();
  const { server } = createApp({ store, env: { NODE_ENV: 'test', TRUST_PROXY: '1', ...env }, seed: 7, mailer: async () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text };
  };
  return { server, call, store };
}
const OWNER = { 'x-admin-token': 'dev-admin' };
let ipN = 0;
const fromNewIp = () => ({ 'x-forwarded-for': `203.0.113.${++ipN}` });

test('a visitor can watch a made-up student play, in a demo class of its own', async () => {
  const { server, call, store } = await boot();
  try {
    // a real class with a real student, and the owner's own sample class, are there first
    const real = await call('/api/admin/classes', { method: 'POST', headers: OWNER, body: { name: 'Period 1', agree: true } });
    const kid = await call('/api/session', { method: 'POST', body: { classCode: real.json.class.code, nickname: 'Ava' } });
    assert.ok(kid.status === 200 || kid.status === 201);
    const ownSample = await call('/api/admin/sample-class', { method: 'POST', headers: OWNER, body: {} });

    assert.equal((await call('/api/public/playtest')).status, 405, 'GET is not how to start one');
    const p = await call('/api/public/playtest', { method: 'POST', body: {}, headers: fromNewIp() });
    assert.equal(p.status, 201);
    assert.deepEqual(Object.keys(p.json), ['url'], 'only the link goes out');
    const m = /^\/#demo=([A-Za-z0-9_-]{32})$/.exec(p.json.url);
    assert.ok(m);

    const claimed = await call('/api/playtest/claim', { method: 'POST', body: { code: m[1] } });
    assert.equal(claimed.status, 200);
    const st = await call('/api/state', { token: claimed.json.token });
    assert.equal(st.json.student.demo, true);
    const demoCode = st.json.student.classCode;
    assert.notEqual(demoCode, real.json.class.code);
    assert.notEqual(demoCode, ownSample.json.class.code);
    const demoClass = await store.getClass(demoCode);
    assert.equal(demoClass.publicDemo, true);
    assert.equal(demoClass.kind, 'sample');
    assert.equal(demoClass.joinOpen, false);
    assert.equal(demoClass.teacherId, undefined);

    // the bot is told the answers, like a teacher's playtest
    const start = await call('/api/commission/start', { method: 'POST', token: claimed.json.token, body: {} });
    assert.ok(start.json.task.demo?.answer);

    // nobody can join the demo class with its code
    const join = await call('/api/session', { method: 'POST', body: { classCode: demoCode, nickname: 'Zed' } });
    assert.ok(join.status >= 400, 'nobody can join');
    // the real class and the owner's sample class are as they were
    assert.equal((await store.listClass(real.json.class.code)).length, 1);
    assert.equal((await store.listClass(ownSample.json.class.code)).filter((s) => /Demo student/.test(s.nickname)).length, 0);
    // the owner's console doesn't list the demo class, and the owner's sample class is still theirs
    const list = (await call('/api/admin/classes', { headers: OWNER })).json.classes;
    assert.ok(!list.some((c) => c.code === demoCode));
    const again = await call('/api/admin/sample-class', { method: 'POST', headers: OWNER, body: {} });
    assert.equal(again.json.class.code, ownSample.json.class.code);

    // a second visitor shares the same demo class
    const p2 = await call('/api/public/playtest', { method: 'POST', body: {}, headers: fromNewIp() });
    const c2 = await call('/api/playtest/claim', { method: 'POST', body: { code: p2.json.url.slice('/#demo='.length) } });
    assert.equal((await call('/api/state', { token: c2.json.token })).json.student.classCode, demoCode);
  } finally {
    server.close();
  }
});

test('the demo class keeps only the newest playtests, and each visitor gets a few at a time', async () => {
  const { server, call, store } = await boot();
  try {
    let url;
    for (let i = 0; i < 25; i++) {
      const p = await call('/api/public/playtest', { method: 'POST', body: {}, headers: fromNewIp() });
      assert.equal(p.status, 201);
      url = p.json.url;
    }
    const code = url.slice('/#demo='.length);
    const claimed = await call('/api/playtest/claim', { method: 'POST', body: { code } });
    const cls = (await call('/api/state', { token: claimed.json.token })).json.student.classCode;
    assert.equal((await store.listClass(cls)).length, 20);

    const me = fromNewIp();
    for (let i = 0; i < 5; i++) assert.equal((await call('/api/public/playtest', { method: 'POST', body: {}, headers: me })).status, 201);
    assert.equal((await call('/api/public/playtest', { method: 'POST', body: {}, headers: me })).status, 429);
  } finally {
    server.close();
  }
});

test('PUBLIC_PLAYTEST=0 turns the welcome page playtest off', async () => {
  const { server, call } = await boot({ PUBLIC_PLAYTEST: '0' });
  try {
    assert.equal((await call('/api/public/playtest', { method: 'POST', body: {}, headers: fromNewIp() })).status, 404);
  } finally {
    server.close();
  }
});

test('the game opens /#demo= links as a playtest, with words for a visitor', async () => {
  const app = await readFile(new URL('../../web/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('#(?:playtest|demo)='));
  assert.ok(app.includes('globalThis.rrPublicDemo'));
  const pt = await readFile(new URL('../../web/playtest.js', import.meta.url), 'utf8');
  assert.ok(pt.includes('globalThis.rrPublicDemo'));
  assert.ok(pt.includes("That's what students see"));
});
