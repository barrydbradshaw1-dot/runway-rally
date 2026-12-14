import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore, PgStore } from '../src/store.js';

// Districts: tag classes by district, let a district turn off family links and self-delete,
// and delete one district's data at once. Set TEST_DATABASE_URL to run against Postgres too.
async function boot({ readPhoto } = {}) {
  const url = process.env.TEST_DATABASE_URL;
  const store = url ? new PgStore(url) : new MemoryStore();
  await store.init();
  if (url) await store.pool.query('TRUNCATE events, tasks, students, classes, teachers, audit_log, districts CASCADE');
  const { server, runRetention } = createApp({ store, env: { NODE_ENV: 'test' }, seed: 3, ...(readPhoto ? { readPhoto } : {}) });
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
  return { server, call, store, runRetention };
}
const OWNER = { 'x-admin-token': 'dev-admin' };

async function withApp(fn, opts) {
  const ctx = await boot(opts);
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

const PNG = 'data:image/png;base64,' + Buffer.from('a fake photo for the fake reader').toString('base64');
const DAY = 86_400_000;

test('the owner picks a state, then a district from that state\'s list', () =>
  withApp(async ({ call }) => {
    const ga = await call('/api/admin/district-choices/ga', { headers: OWNER });
    assert.equal(ga.status, 200);
    assert.equal(ga.json.state, 'GA');
    assert.equal(ga.json.standards.prefix, 'GA');
    const gwinnett = ga.json.districts.find((d) => d.name === 'Gwinnett County');
    assert.ok(gwinnett, 'Georgia districts come from the NCES list in api/data/schools');
    assert.deepEqual(ga.json.districts.map((d) => d.name), [...ga.json.districts.map((d) => d.name)].sort((a, b) => a.localeCompare(b)), 'sorted by name');
    assert.equal((await call('/api/admin/district-choices/ZZ', { headers: OWNER })).status, 404);
    const t = await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name: 'Mr Ito' } });
    assert.equal((await call('/api/admin/district-choices/GA', { headers: { 'x-admin-token': t.json.key } })).status, 200, 'teachers can read the lists too, to pick their own');
    assert.equal((await call('/api/admin/district-choices/GA')).status, 403, 'not without a key');

    const made = await call('/api/admin/districts', { method: 'POST', headers: OWNER, body: { name: 'Gwinnett County Public Schools', state: 'ga', ncesId: gwinnett.id } });
    assert.equal(made.status, 201);
    assert.equal(made.json.district.state, 'GA');
    assert.equal(made.json.district.ncesId, '1302550');
    assert.deepEqual(
      { photos: made.json.district.photos, language: made.json.district.language, keepDays: made.json.district.keepDays },
      { photos: true, language: 'en', keepDays: null },
      'new districts start with photo reading allowed, English first and the site\'s schedule',
    );
    assert.equal((await call('/api/admin/districts', { method: 'POST', headers: OWNER, body: { name: 'Gwinnett again', state: 'GA', ncesId: gwinnett.id } })).status, 409, 'the same district twice');
    assert.equal((await call('/api/admin/districts', { method: 'POST', headers: OWNER, body: { name: 'Nowhere', state: 'ZZ' } })).status, 400);
    const id = made.json.district.id;
    for (const bad of [{ keepDays: 0 }, { keepDays: 4000 }, { keepDays: 1.5 }, { keepDays: '30' }, { language: 'fr' }, { photos: 'no' }, { ncesId: 'abc' }]) {
      assert.equal((await call(`/api/admin/districts/${id}`, { method: 'PATCH', headers: OWNER, body: bad })).status, 400, JSON.stringify(bad));
    }
  }));

test('a district can turn off homework photo reading for all its classes', () =>
  withApp(
    async ({ call }) => {
      const { d, T, after, before } = await setup(call);
      const read = (code) => call(`/api/admin/class/${code}/homework/read`, { method: 'POST', headers: T, body: { image: PNG } });
      assert.equal((await read(after.code)).status, 200);
      assert.equal((await call(`/api/admin/class/${after.code}`, { headers: T })).json.homework.photos, true);

      assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { photos: false } })).status, 200);
      for (const code of [after.code, before.code]) {
        const r = await read(code);
        assert.equal(r.status, 403);
        assert.match(r.json.error, /North County Schools has turned off photo reading/);
        const cls = (await call(`/api/admin/class/${code}`, { headers: T })).json;
        assert.deepEqual(cls.homework, { photos: false, offBy: 'North County Schools' });
      }
      // typing the problems in still works
      const typed = await call(`/api/admin/class/${after.code}/assignments`, { method: 'POST', headers: T, body: { title: 'Page 12', problems: [{ prompt: 'Solve for x: x + 7 = 12', answer: '5', skill: 'eq_one_step' }] } });
      assert.equal(typed.status, 201);

      const audit = (await call('/api/admin/audit', { headers: OWNER })).json.entries;
      const e = audit.find((x) => x.action === 'district_settings');
      assert.equal(e.detail.photos, false);

      assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { photos: true } })).status, 200);
      assert.equal((await read(after.code)).status, 200);
    },
    { readPhoto: async () => ({ problems: [], skipped: [], note: '' }) },
  ));

test('a Spanish first district shows every student Spanish first; a teacher can still change one student', () =>
  withApp(async ({ call }) => {
    const { d, T, after, join } = await setup(call);
    const s = await join(after.code, 'Lucero');
    assert.equal(s.student.spanishFirst, false);
    const cls0 = (await call(`/api/admin/class/${after.code}`, { headers: T })).json;
    assert.equal(cls0.spanish, false);

    assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { language: 'es' } })).status, 200);
    assert.equal((await call('/api/state', { token: s.token })).json.student.spanishFirst, true, 'a student already in the class');
    const s2 = await join(after.code, 'Estrella');
    assert.equal(s2.student.spanishFirst, true, 'a new student');
    const cls = (await call(`/api/admin/class/${after.code}`, { headers: T })).json;
    assert.equal(cls.spanish, true, 'Spanish help is on for the whole district');
    assert.equal(cls.allow.district.language, 'es');
    assert.ok(cls.students.every((x) => x.spanishFirst));

    // the teacher turns it off for one student who reads English best
    const id = cls.students.find((x) => x.nickname === 'Lucero').id;
    const off = await call(`/api/admin/class/${after.code}/student/${id}`, { method: 'PATCH', headers: T, body: { spanishFirst: false } });
    assert.equal(off.json.spanishFirst, false);
    assert.equal((await call('/api/state', { token: s.token })).json.student.spanishFirst, false);
    assert.equal((await call('/api/state', { token: s2.token })).json.student.spanishFirst, true);

    const reports = (await call(`/api/admin/class/${after.code}/reports`, { headers: T })).json;
    assert.equal(reports.spanish, true);
    assert.deepEqual(Object.fromEntries(reports.reports.map((r) => [r.nickname, r.spanishFirst])), { Estrella: true, Lucero: false });

    // back to English: students follow the district again, except the one the teacher chose for
    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { language: 'en' } });
    assert.equal((await call('/api/state', { token: s2.token })).json.student.spanishFirst, false);
    assert.equal((await call(`/api/admin/class/${after.code}`, { headers: T })).json.spanish, false);
  }));

test("a district's own keep-for days delete its students' data sooner, and nobody else's", () =>
  withApp(async ({ call, runRetention }) => {
    const { d, after, join } = await setup(call);
    const other = (await call('/api/admin/classes', { method: 'POST', headers: OWNER, body: { name: 'Elsewhere', agree: true } })).json.class;
    const inside = await join(after.code, 'Quartz');
    const outside = await join(other.code, 'Opal');
    assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { keepDays: 30 } })).status, 200);
    assert.equal((await call('/api/admin/districts', { headers: OWNER })).json.districts[0].keepDays, 30);

    const early = await runRetention(Date.now() + 20 * DAY);
    assert.equal(early.students, 0, 'not yet');
    const r = await runRetention(Date.now() + 31 * DAY);
    assert.equal(r.students, 1);
    assert.equal((await call('/api/state', { token: inside.token })).status, 401, "the district's student is gone");
    assert.equal((await call('/api/state', { token: outside.token })).status, 200, 'other classes follow the site schedule');
    const audit = (await call('/api/admin/audit', { headers: OWNER })).json.entries;
    const e = audit.find((x) => x.action === 'district_retention');
    assert.equal(e.detail.districtId, d.id);
    assert.equal(e.detail.keepDays, 30);
    assert.equal(e.detail.students, 1);

    // null goes back to the site's schedule
    assert.equal((await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { keepDays: null } })).json.district.keepDays, null);
  }));

test("teachers and families see the district's state standard codes", () =>
  withApp(async ({ call }) => {
    const { d, T, after, join } = await setup(call);
    const info = async () => (await call(`/api/admin/class/${after.code}`, { headers: T })).json;
    let cls = await info();
    assert.equal(cls.standards.prefix, 'GA', 'no state: Georgia, as before');
    assert.deepEqual(cls.skillInfo.ratio.codes, ['6.NR.4']);

    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { state: 'CA' } });
    cls = await info();
    assert.equal(cls.standards.prefix, 'CCSS');
    assert.equal(cls.standards.mapped, 'state');
    assert.equal(cls.standards.name, 'California Common Core State Standards for Mathematics');
    assert.deepEqual(cls.skillInfo.ratio.codes, ['6.RP.A.1']);
    assert.equal(cls.skillInfo.ratio.standard, '6.RP.A.1');
    assert.equal(cls.skillInfo.mult_facts.grade, 3);
    assert.ok(Object.values(cls.skillInfo).every((x) => x.codes.length), 'every skill has a Common Core code');

    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { state: 'NY' } });
    cls = await info();
    assert.equal(cls.standards.mapped, 'common-core', 'New York adapted Common Core: codes are labeled Common Core');
    assert.match(cls.standards.footer, /can be numbered differently/);

    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { state: 'TX' } });
    cls = await info();
    assert.equal(cls.standards.prefix, null, 'Texas wrote its own standards: no codes until there is a crosswalk');
    assert.deepEqual(cls.skillInfo.ratio.codes, []);

    // the family page follows the district too
    await call(`/api/admin/districts/${d.id}`, { method: 'PATCH', headers: OWNER, body: { state: 'CA' } });
    const s = await join(after.code, 'Garnet');
    const key = (await call('/api/progress-link', { method: 'POST', token: s.token })).json.path.split('#k=')[1];
    const p = (await call('/api/progress', { headers: { 'x-progress-key': key } })).json;
    assert.equal(p.standards.prefix, 'CCSS');
  }));

test('a teacher picks her own state and district for a class, and the codes follow', () =>
  withApp(async ({ call }) => {
    const t = await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name: 'Ms Rivera' } });
    const T = { 'x-admin-token': t.json.key };
    const cls = (await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 4', agree: true } })).json.class;
    const info = async (code = cls.code) => (await call(`/api/admin/class/${code}`, { headers: T })).json;
    let c = await info();
    assert.equal(c.standards.prefix, 'GA', 'nothing picked: Georgia');
    assert.equal(c.standardsChoice.state, null);
    assert.equal(c.standardsChoice.states.length, 51, 'all 50 states and DC');

    const ca = (await call('/api/admin/district-choices/CA', { headers: T })).json;
    const abc = ca.districts.find((d) => d.name === 'ABC Unified');
    assert.ok(abc);
    const set = await call(`/api/admin/class/${cls.code}`, { method: 'PATCH', headers: T, body: { standardsState: 'ca', standardsDistrict: abc.id } });
    assert.equal(set.status, 200);
    c = await info();
    assert.equal(c.standards.prefix, 'CCSS');
    assert.equal(c.standards.stateName, 'California');
    assert.deepEqual(c.skillInfo.ratio.codes, ['6.RP.A.1']);
    assert.deepEqual(c.standardsChoice, { ...c.standardsChoice, state: 'CA', district: { id: abc.id, name: 'ABC Unified' }, from: 'class' });

    // then her school, from that district's list
    const schools = await call(`/api/admin/district-choices/CA/${abc.id}/schools`, { headers: T });
    assert.equal(schools.status, 200);
    assert.ok(schools.json.schools.length > 5, 'ABC Unified has its schools listed');
    assert.ok(schools.json.schools.every((x) => /^\d+$/.test(x.id) && x.name));
    const school = schools.json.schools[0];
    assert.equal((await call(`/api/admin/class/${cls.code}`, { method: 'PATCH', headers: T, body: { standardsSchool: school.id } })).status, 200);
    assert.deepEqual((await info()).standardsChoice.school, { id: school.id, name: school.name });
    assert.equal((await call(`/api/admin/district-choices/CA/${abc.id}/schools`)).status, 403, 'not without a key');
    assert.equal((await call('/api/admin/district-choices/CA/9999999/schools', { headers: T })).status, 404);
    const gaSchool = (await call('/api/admin/district-choices/GA', { headers: T })).json.districts[0];
    const gaList = (await call(`/api/admin/district-choices/GA/${gaSchool.id}/schools`, { headers: T })).json.schools;
    if (gaList.length) assert.equal((await call(`/api/admin/class/${cls.code}`, { method: 'PATCH', headers: T, body: { standardsSchool: gaList[0].id } })).status, 400, 'a school outside her district');

    // students and families see the same codes
    const s = (await call('/api/session', { method: 'POST', body: { classCode: cls.code, nickname: 'Comet' } })).json;
    const key = (await call('/api/progress-link', { method: 'POST', token: s.token })).json.path.split('#k=')[1];
    assert.equal((await call('/api/progress', { headers: { 'x-progress-key': key } })).json.standards.prefix, 'CCSS');

    // bad picks are refused
    assert.equal((await call(`/api/admin/class/${cls.code}`, { method: 'PATCH', headers: T, body: { standardsState: 'ZZ' } })).status, 400);
    const ga = (await call('/api/admin/district-choices/GA', { headers: T })).json.districts[0];
    assert.equal((await call(`/api/admin/class/${cls.code}`, { method: 'PATCH', headers: T, body: { standardsDistrict: ga.id } })).status, 400, 'a Georgia district for a California class');

    // her next class starts with the same pick
    const next = (await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 5', agree: true } })).json.class;
    c = await info(next.code);
    assert.equal(c.standardsChoice.state, 'CA');
    assert.equal(c.standardsChoice.district.name, 'ABC Unified');
    assert.equal(c.standardsChoice.school.name, school.name);

    // a district the owner set wins over the teacher's pick
    const d = (await call('/api/admin/districts', { method: 'POST', headers: OWNER, body: { name: 'Texas ISD', state: 'TX' } })).json.district;
    await call(`/api/admin/class/${cls.code}`, { method: 'PATCH', headers: OWNER, body: { districtId: d.id } });
    c = await info();
    assert.equal(c.standards.stateName, 'Texas');
    assert.equal(c.standardsChoice.from, 'district');

    // clearing the pick goes back to Georgia
    await call(`/api/admin/class/${next.code}`, { method: 'PATCH', headers: T, body: { standardsState: null } });
    c = await info(next.code);
    assert.equal(c.standards.prefix, 'GA');
    assert.equal(c.standardsChoice.district, null);
    assert.equal(c.standardsChoice.school, null);
  }));
