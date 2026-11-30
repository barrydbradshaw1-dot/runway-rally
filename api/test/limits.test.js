import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, teacherLimitConfig } from '../src/server.js';
import { MemoryStore, PgStore } from '../src/store.js';

// Limits on free teacher keys: how many classes, and how many students across those classes.
// Set TEST_DATABASE_URL to run this file against a real Postgres.
async function boot({ env = {} } = {}) {
  const url = process.env.TEST_DATABASE_URL;
  const store = url ? new PgStore(url) : new MemoryStore();
  await store.init();
  if (url) await store.pool.query('TRUNCATE events, tasks, students, classes, teachers, audit_log CASCADE');
  const { server } = createApp({ store, env: { NODE_ENV: 'test', ...env }, seed: 5 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, text };
  };
  return { server, call, store };
}

const OWNER = { 'x-admin-token': 'dev-admin' };
const addTeacher = async (call, name) => {
  const r = await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name } });
  return { id: r.json.teacher.id, H: { 'x-admin-token': r.json.key } };
};
const newClass = (call, H, name, extra = {}) => call('/api/admin/classes', { method: 'POST', headers: H, body: { agree: true, name, ...extra } });
const join = (call, classCode, nickname) => call('/api/session', { method: 'POST', body: { classCode, nickname } });

test('limits default to 5 classes and 150 students, read from the environment, 0 turns one off', () => {
  assert.deepEqual(teacherLimitConfig({}), { maxClasses: 5, maxStudents: 150 });
  assert.deepEqual(teacherLimitConfig({ TEACHER_MAX_CLASSES: '8', TEACHER_MAX_STUDENTS: '200' }), { maxClasses: 8, maxStudents: 200 });
  assert.deepEqual(teacherLimitConfig({ TEACHER_MAX_CLASSES: '0', TEACHER_MAX_STUDENTS: '' }), { maxClasses: 0, maxStudents: 150 });
  assert.deepEqual(teacherLimitConfig({ TEACHER_MAX_CLASSES: 'lots', TEACHER_MAX_STUDENTS: '-3' }), { maxClasses: 5, maxStudents: 150 });
});

test('a teacher key holds at most the class limit; deleting a class makes room; the owner has no limit', async () => {
  const { server, call } = await boot({ env: { TEACHER_MAX_CLASSES: '2' } });
  try {
    const t = await addTeacher(call, 'Ms Lee');
    const first = await newClass(call, t.H, 'Period 1');
    assert.equal(first.status, 201);
    assert.equal((await newClass(call, t.H, 'Period 2')).status, 201);
    const third = await newClass(call, t.H, 'Period 3');
    assert.equal(third.status, 403);
    assert.match(third.json.error, /2 of 2 classes/);

    // the console shows the teacher how much they use
    const mine = await call('/api/admin/classes', { headers: t.H });
    assert.deepEqual(mine.json.usage, { classes: 2, students: 0, maxClasses: 2, maxStudents: 150 });
    assert.deepEqual((await call('/api/admin/me', { headers: t.H })).json.usage, mine.json.usage);
    // the owner's list has no usage line
    assert.equal((await call('/api/admin/classes', { headers: OWNER })).json.usage, undefined);

    const code = first.json.class.code;
    assert.equal((await call(`/api/admin/class/${code}`, { method: 'DELETE', headers: t.H, body: { confirm: code } })).status, 200);
    assert.equal((await newClass(call, t.H, 'Period 3')).status, 201);

    // the owner can make as many classes as they like, even for this teacher
    for (const n of [1, 2, 3]) assert.equal((await newClass(call, OWNER, `Owner ${n}`)).status, 201);
    assert.equal((await newClass(call, OWNER, 'For Ms Lee', { teacherId: t.id })).status, 201);
  } finally {
    server.close();
  }
});

test("students stop joining once a teacher's classes hold the student limit, in any of their classes", async () => {
  const { server, call } = await boot({ env: { TEACHER_MAX_STUDENTS: '3' } });
  try {
    const t = await addTeacher(call, 'Ms Lee');
    const other = await addTeacher(call, 'Mr Diaz');
    const a = (await newClass(call, t.H, 'Period 1')).json.class.code;
    const b = (await newClass(call, t.H, 'Period 2')).json.class.code;
    const c = (await newClass(call, other.H, 'Period 1')).json.class.code;
    const owners = (await newClass(call, OWNER, 'Owner class')).json.class.code;

    assert.equal((await join(call, a, 'Ava')).status, 201);
    assert.equal((await join(call, a, 'Ben')).status, 201);
    assert.equal((await join(call, b, 'Cy')).status, 201);
    const full = await join(call, b, 'Dee');
    assert.equal(full.status, 403);
    assert.match(full.json.error, /full/);
    assert.match(full.json.error, /Ask your teacher/);
    assert.equal((await join(call, a, 'Eli')).status, 403);
    assert.deepEqual((await call('/api/admin/classes', { headers: t.H })).json.usage, { classes: 2, students: 3, maxClasses: 5, maxStudents: 3 });

    // other teachers and the owner's own classes are not affected
    assert.equal((await join(call, c, 'Dee')).status, 201);
    assert.equal((await join(call, owners, 'Fay')).status, 201);

    // deleting a student who left makes room again
    const roster = (await call(`/api/admin/class/${a}`, { headers: t.H })).json.students;
    const ava = roster.find((s) => s.nickname === 'Ava').id;
    assert.equal((await call(`/api/admin/class/${a}/student/${ava}`, { method: 'DELETE', headers: t.H })).status, 200);
    assert.equal((await join(call, b, 'Dee')).status, 201);
  } finally {
    server.close();
  }
});

test('the owner can give one teacher their own limits and put them back to the default', async () => {
  const { server, call } = await boot({ env: { TEACHER_MAX_CLASSES: '1', TEACHER_MAX_STUDENTS: '1' } });
  try {
    const t = await addTeacher(call, 'Ms Lee');
    const code = (await newClass(call, t.H, 'Period 1')).json.class.code;
    assert.equal((await newClass(call, t.H, 'Period 2')).status, 403);
    assert.equal((await join(call, code, 'Ava')).status, 201);
    assert.equal((await join(call, code, 'Ben')).status, 403);

    // teachers cannot raise their own limits
    assert.equal((await call(`/api/admin/teachers/${t.id}`, { method: 'PATCH', headers: t.H, body: { maxClasses: 50 } })).status, 403);
    assert.equal((await call(`/api/admin/teachers/${t.id}`, { method: 'PATCH', headers: OWNER, body: { maxClasses: 'many' } })).status, 400);
    assert.equal((await call(`/api/admin/teachers/${t.id}`, { method: 'PATCH', headers: OWNER, body: { maxClasses: -1 } })).status, 400);

    const set = await call(`/api/admin/teachers/${t.id}`, { method: 'PATCH', headers: OWNER, body: { maxClasses: '3', maxStudents: 2 } });
    assert.deepEqual(set.json, { maxClasses: 3, maxStudents: 2 });
    assert.equal((await newClass(call, t.H, 'Period 2')).status, 201);
    assert.equal((await join(call, code, 'Ben')).status, 201);
    assert.equal((await join(call, code, 'Cy')).status, 403);

    const list = await call('/api/admin/teachers', { headers: OWNER });
    assert.deepEqual(list.json.defaults, { maxClasses: 1, maxStudents: 1 });
    const lee = list.json.teachers.find((x) => x.id === t.id);
    assert.equal(lee.classes, 2);
    assert.equal(lee.students, 2);
    assert.deepEqual(lee.limits, { maxClasses: 3, maxStudents: 2, custom: true });

    // 0 means no limit for this teacher
    await call(`/api/admin/teachers/${t.id}`, { method: 'PATCH', headers: OWNER, body: { maxClasses: 0, maxStudents: null } });
    assert.equal((await newClass(call, t.H, 'Period 3')).status, 201);
    assert.deepEqual((await call('/api/admin/classes', { headers: t.H })).json.usage, { classes: 3, students: 2, maxClasses: null, maxStudents: 1 });

    // empty goes back to the server default
    await call(`/api/admin/teachers/${t.id}`, { method: 'PATCH', headers: OWNER, body: { maxClasses: null, maxStudents: null } });
    assert.equal((await newClass(call, t.H, 'Period 4')).status, 403);
    assert.equal((await call('/api/admin/teachers/00000000-0000-4000-8000-000000000000', { method: 'PATCH', headers: OWNER, body: {} })).status, 404);

    // the change is in the audit log
    const audit = await call('/api/admin/audit', { headers: OWNER });
    assert.ok(audit.text.includes('teacher_limits'));
  } finally {
    server.close();
  }
});
