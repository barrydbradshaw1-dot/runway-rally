import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore, PgStore } from '../src/store.js';

// Districts: tag classes by district, let a district turn off family links and self-delete,
// and delete one district's data at once. Set TEST_DATABASE_URL to run against Postgres too.
async function boot() {
  const url = process.env.TEST_DATABASE_URL;
  const store = url ? new PgStore(url) : new MemoryStore();
  await store.init();
  if (url) await store.pool.query('TRUNCATE events, tasks, students, classes, teachers, audit_log, districts CASCADE');
  const { server } = createApp({ store, env: { NODE_ENV: 'test' }, seed: 3 });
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

async function withApp(fn) {
  const ctx = await boot();
  try {
    await fn(ctx);
  } finally {
    ctx.server.close();
    if (ctx.store.close) await ctx.store.close();
  }
}

async function setup(call) {
  const d = (await call('/api/admin/districts', { method: 'POST', headers: OWNER, body: { name: 'North County Schools' } })).json.district;
  const t = await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name: 'Ms Lee' } });
  const T = { 'x-admin-token': t.json.key };
  const before = (await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 1', agree: true } })).json.class;
  const moved = await call(`/api/admin/teachers/${t.json.teacher.id}`, { method: 'PATCH', headers: OWNER, body: { districtId: d.id } });
  const after = (await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 2', agree: true } })).json.class;
  const join = async (code, nickname) => (await call('/api/session', { method: 'POST', body: { classCode: code, nickname } })).json;
  return { d, T, teacherId: t.json.teacher.id, before, after, moved, join };
}

test('only the owner manages districts; a teacher in a district puts old and new classes in it', () =>
  withApp(async ({ call, store }) => {
    const { d, T, teacherId, before, after, moved } = await setup(call);
    assert.equal(d.familyLinks, true);
    assert.equal(d.selfDelete, true);
    assert.equal(moved.status, 200);
    assert.equal(moved.json.classesMoved, 1, 'the class made before the teacher had a district moves in');
    assert.equal((await store.getClass(before.code)).districtId, d.id);
    assert.equal(after.districtId, d.id, 'a new class goes into the teacher\'s district');
    assert.equal((await store.getTeacher(teacherId)).maxClasses, null, 'setting a district leaves the teacher\'s limits alone');

    assert.equal((await call('/api/admin/districts', { headers: T })).status, 403);
    assert.equal((await call('/api/admin/districts', { method: 'POST', headers: T, body: { name: 'X' } })).status, 403);
    assert.equal((await call(`/api/admin/class/${after.code}`, { method: 'PATCH', headers: T, body: { districtId: null } })).status, 403, 'a teacher cannot move a class out of its district');
    assert.equal((await call(`/api/admin/class/${after.code}`, { method: 'PATCH', headers: OWNER, body: { districtId: '44444444-4444-4444-8444-444444444444' } })).status, 400, 'unknown district');

    const list = (await call('/api/admin/districts', { headers: OWNER })).json.districts;
    assert.equal(list.length, 1);
    assert.equal(list[0].classes, 2);
  }));

test('a district can turn off family progress links; links already made stop working', () =>
  withApp(async ({ call }) => {
    const { d, after, join } = await setup(call);
    const s = await join(after.code, 'Sparkle');
    const link = await call('/api/progress-link', { method: 'POST', token: s.token });
    assert.equal(link.status, 200);
    const key = link.json.path.split('#k=')[1];
    assert.equal((await call('/api/progress', { headers: { 'x-progress-key': key } })).status, 200);
    assert.equal((await call('/api/state', { token: s.token })).json.allow.familyLinks, true);

    assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { familyLinks: false } })).status, 200);
    assert.equal((await call('/api/state', { token: s.token })).json.allow.familyLinks, false);
    assert.equal((await call('/api/progress-link', { method: 'POST', token: s.token })).status, 403);
    assert.equal((await call('/api/progress', { headers: { 'x-progress-key': key } })).status, 403, 'the old link is turned off too');

    // a teacher cannot turn it back on for one class while the district has it off
    await call(`/api/admin/class/${after.code}`, { method: 'PATCH', headers: OWNER, body: { familyLinks: true } });
    assert.equal((await call('/api/progress-link', { method: 'POST', token: s.token })).status, 403);
    const cls = (await call(`/api/admin/class/${after.code}`, { headers: OWNER })).json;
    assert.equal(cls.allow.familyLinks, false);
    assert.equal(cls.allow.district.name, 'North County Schools');
  }));

test('a district or a teacher can turn off students deleting their own data; the teacher still can', () =>
  withApp(async ({ call }) => {
    const { d, T, after, before, join } = await setup(call);
    const s = await join(after.code, 'Glitter');
    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { selfDelete: false } });
    assert.equal((await call('/api/state', { token: s.token })).json.allow.selfDelete, false);
    const self = await call('/api/me', { method: 'DELETE', token: s.token, body: { confirm: 'Glitter' } });
    assert.equal(self.status, 403);
    assert.match(self.json.error, /teacher/);
    const id = (await call(`/api/admin/class/${after.code}`, { headers: T })).json.students[0].id;
    assert.equal((await call(`/api/admin/class/${after.code}/student/${id}`, { method: 'DELETE', headers: T })).status, 200);

    // a teacher can turn it off for one class without a district setting
    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { selfDelete: true } });
    const s2 = await join(before.code, 'Ribbon');
    assert.equal((await call(`/api/admin/class/${before.code}`, { method: 'PATCH', headers: T, body: { selfDelete: false } })).status, 200);
    assert.equal((await call('/api/me', { method: 'DELETE', token: s2.token, body: { confirm: 'Ribbon' } })).status, 403);
    await call(`/api/admin/class/${before.code}`, { method: 'PATCH', headers: T, body: { selfDelete: true } });
    assert.equal((await call('/api/me', { method: 'DELETE', token: s2.token, body: { confirm: 'Ribbon' } })).status, 200);
  }));

test("deleting a district's data removes every class in it and all their students, and nothing else", () =>
  withApp(async ({ call, store }) => {
    const { d, before, after, join } = await setup(call);
    const other = (await call('/api/admin/classes', { method: 'POST', headers: OWNER, body: { name: 'Elsewhere', agree: true } })).json.class;
    await join(before.code, 'Velvet');
    await join(after.code, 'Satin');
    const stay = await join(other.code, 'Linen');

    assert.equal((await call(`/api/admin/districts/${d.id}/data`, { method: 'DELETE', headers: OWNER, body: { confirm: 'wrong' } })).status, 400);
    const r = await call(`/api/admin/districts/${d.id}/data`, { method: 'DELETE', headers: OWNER, body: { confirm: 'north county schools' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.deleted, { classes: 2, students: 2 });
    assert.equal(await store.getClass(before.code), null);
    assert.equal(await store.getClass(after.code), null);
    assert.equal((await call('/api/state', { token: stay.token })).status, 200, 'other districts are untouched');

    const audit = (await call('/api/admin/audit', { headers: OWNER })).json.entries;
    const e = audit.find((x) => x.action === 'delete_district_data');
    assert.deepEqual({ classes: e.detail.classes, students: e.detail.students }, { classes: 2, students: 2 });
    assert.ok(!JSON.stringify(audit).includes('Velvet'), 'the log keeps counts, never nicknames');

    // removing the district keeps the record of what happened and frees its classes
    assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'DELETE', headers: OWNER })).status, 200);
    assert.equal((await call('/api/admin/districts', { headers: OWNER })).json.districts.length, 0);
  }));
