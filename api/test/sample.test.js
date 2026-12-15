import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore, PgStore } from '../src/store.js';
import { buildSampleStudents, wrongAnswer, SAMPLE_PROFILES, createPlaytestLinks, PLAYTEST_KEEP } from '../src/sample.js';
import { classSummary, newStudent, startCommission, nextTask } from '../src/logic.js';
import { mulberry32, gradeAnswer } from '../src/skills.js';

// The sample class (made-up students) and the playtest bot teachers can watch.
// Set TEST_DATABASE_URL to run against Postgres too.
async function boot({ now } = {}) {
  const url = process.env.TEST_DATABASE_URL;
  const store = url ? new PgStore(url) : new MemoryStore();
  await store.init();
  if (url) await store.pool.query('TRUNCATE events, tasks, students, classes, teachers, audit_log, districts CASCADE');
  const { server } = createApp({ store, env: { NODE_ENV: 'test', TEACHER_MAX_CLASSES: '1', TEACHER_MAX_STUDENTS: '2' }, seed: 5, ...(now ? { now } : {}) });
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

async function withApp(fn, opts) {
  const ctx = await boot(opts);
  try {
    await fn(ctx);
  } finally {
    ctx.server.close();
    if (ctx.store.close) await ctx.store.close();
  }
}

async function teacher(call, name = 'Ms Lee') {
  const t = await call('/api/admin/teachers', { method: 'POST', headers: OWNER, body: { name } });
  return { T: { 'x-admin-token': t.json.key }, id: t.json.teacher.id };
}

test('made-up students show every part of the console: strong, needs support, stuck, gone quiet, not started', () => {
  for (const seed of [1, 2, 3]) {
    const students = buildSampleStudents('SAMPLE-1', { rng: mulberry32(seed), now: Date.parse('2026-12-14T17:00:00Z') });
    assert.equal(students.length, SAMPLE_PROFILES.length);
    assert.ok(students.every((s) => s.demo === true && s.classCode === 'SAMPLE-1' && s.nickname.startsWith('Sample ')));
    const sum = classSummary(students, { now: Date.parse('2026-12-14T17:00:00Z') });
    const by = Object.fromEntries(sum.map((x) => [x.nickname, x]));
    assert.equal(by['Sample Orbit'].answered, 0, 'one has not started');
    assert.ok(by['Sample Nova'].answered >= 30 && by['Sample Nova'].commissions === 7);
    assert.ok(by['Sample Echo'].needsHelpWith.length > 0, 'one needs support');
    assert.ok(by['Sample Maple'].stuckOn.length > 0, 'one is stuck right now');
    assert.equal(by['Sample Zephyr'].quiet, true, 'one has gone quiet');
    assert.ok(sum.filter((x) => x.placement === 'done').length >= 4);
  }
});

test('a wrong answer for the bot is really wrong', () => {
  const rng = mulberry32(9);
  for (let i = 0; i < 200; i++) {
    const s = newStudent({ id: `s${i}`, classCode: 'X', nickname: 'Bot' });
    startCommission(s, { rng });
    const t = nextTask(s, rng);
    assert.equal(gradeAnswer(t, t.answerText).correct, true);
    assert.equal(gradeAnswer(t, wrongAnswer(t)).correct, false);
  }
});

test('playtest links work once and run out', () => {
  let t = 0;
  const links = createPlaytestLinks({ now: () => t, hash: (c) => 'h' + c });
  links.add('a'.repeat(24), 'bot1');
  assert.equal(links.take('a'.repeat(24)), 'bot1');
  assert.equal(links.take('a'.repeat(24)), null, 'only once');
  links.add('b'.repeat(24), 'bot2');
  t = 11 * 60_000;
  assert.equal(links.take('b'.repeat(24)), null, 'gone after 10 minutes');
});

test('a teacher gets one sample class of made-up students; nobody can join it and it is outside the limits', () =>
  withApp(async ({ call, store }) => {
    const { T, id } = await teacher(call);
    // the limit is 1 class and 2 students: the sample class must not use them up
    const made = await call('/api/admin/sample-class', { method: 'POST', headers: T });
    assert.equal(made.status, 201);
    assert.equal(made.json.made, true);
    assert.equal(made.json.class.sample, true);
    assert.equal(made.json.class.kind, 'sample');
    assert.equal(made.json.class.students, SAMPLE_PROFILES.length);
    const code = made.json.class.code;
    const again = await call('/api/admin/sample-class', { method: 'POST', headers: T });
    assert.equal(again.status, 200);
    assert.equal(again.json.class.code, code, 'one sample class per teacher');

    const list = await call('/api/admin/classes', { headers: T });
    assert.deepEqual(list.json.usage && [list.json.usage.classes, list.json.usage.students], [0, 0]);
    assert.equal(list.json.classes.filter((c) => c.sample).length, 1);
    const real = await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 1', agree: true } });
    assert.equal(real.status, 201, 'the sample class does not take the one real class slot');
    const j1 = await call('/api/session', { method: 'POST', body: { classCode: real.json.class.code, nickname: 'Ava' } });
    const j2 = await call('/api/session', { method: 'POST', body: { classCode: real.json.class.code, nickname: 'Bea' } });
    assert.equal(j1.status, 201);
    assert.equal(j2.status, 201, 'made-up students do not count toward the student limit');

    // no one can join the sample class with its code, and its students are not mixed with real ones
    assert.equal((await call('/api/session', { method: 'POST', body: { classCode: code, nickname: 'Cam' } })).status, 404);
    const realList = await call(`/api/admin/class/${real.json.class.code}`, { headers: T });
    assert.deepEqual(realList.json.students.map((s) => s.nickname).sort(), ['Ava', 'Bea']);
    const sample = await call(`/api/admin/class/${code}`, { headers: T });
    assert.equal(sample.json.sample, true);
    assert.equal(sample.json.students.length, SAMPLE_PROFILES.length);
    assert.ok(sample.json.students.every((s) => s.nickname.startsWith('Sample ')));
    // reports work on it like any class
    assert.equal((await call(`/api/admin/class/${code}/reports`, { headers: T })).status, 200);

    // made-up students have no sign-in code
    const one = sample.json.students[0];
    assert.equal((await call(`/api/admin/class/${code}/student/${one.id}/sign-in-code`, { method: 'POST', headers: T })).status, 400);

    // the owner's teacher list leaves the sample class out of the counts, and the owner doesn't see it
    const teachers = await call('/api/admin/teachers', { headers: OWNER });
    const lee = teachers.json.teachers.find((x) => x.id === id);
    assert.equal(lee.classes, 1);
    assert.equal(lee.students, 2);
    const all = await call('/api/admin/classes', { headers: OWNER });
    assert.ok(!all.json.classes.some((c) => c.code === code), "the owner's list leaves out teachers' sample classes");

    // a sample class never goes into a district or to another teacher
    const d = (await call('/api/admin/districts', { method: 'POST', headers: OWNER, body: { name: 'North County' } })).json.district;
    assert.equal((await call(`/api/admin/class/${code}`, { method: 'PATCH', headers: OWNER, body: { districtId: d.id } })).status, 400);
    assert.equal((await call(`/api/admin/class/${code}`, { method: 'PATCH', headers: OWNER, body: { teacherId: null } })).status, 400);
    const moved = await call(`/api/admin/teachers/${id}`, { method: 'PATCH', headers: OWNER, body: { districtId: d.id } });
    assert.equal(moved.json.classesMoved, 1, 'only the real class moves into the district');
    assert.equal((await store.getClass(code)).districtId, undefined);

    // starting over makes fresh made-up students in the same class
    const reset = await call('/api/admin/sample-class', { method: 'POST', headers: T, body: { reset: true } });
    assert.equal(reset.status, 201);
    assert.equal(reset.json.class.code, code);
    assert.equal((await store.listClass(code)).length, SAMPLE_PROFILES.length);

    // removing the teacher removes their sample class; their real class stays
    assert.equal((await call(`/api/admin/teachers/${id}`, { method: 'DELETE', headers: OWNER })).status, 200);
    assert.equal(await store.getClass(code), null);
    assert.ok(await store.getClass(real.json.class.code));
  }));

test('the owner has a sample class too', () =>
  withApp(async ({ call }) => {
    const made = await call('/api/admin/sample-class', { method: 'POST', headers: OWNER });
    assert.equal(made.status, 201);
    assert.equal(made.json.class.teacherId, null);
    const all = await call('/api/admin/classes', { headers: OWNER });
    assert.equal(all.json.classes.filter((c) => c.sample).length, 1);
    const again = await call('/api/admin/sample-class/playtest', { method: 'POST', headers: OWNER });
    assert.equal(again.json.classCode, made.json.class.code);
  }));

test('Run playtest: a one-time link signs in a bot in the sample class, and only the bot sees answers', () =>
  withApp(async ({ call, store }) => {
    const { T } = await teacher(call);
    const p = await call('/api/admin/sample-class/playtest', { method: 'POST', headers: T });
    assert.equal(p.status, 201);
    assert.equal(p.json.nickname, 'Playtest bot 1');
    const m = /^\/#playtest=([A-Za-z0-9_-]{32})$/.exec(p.json.url);
    assert.ok(m, 'the link carries the code in the # part, which the browser never sends');
    const code = m[1];
    // the sample class was made on the way
    const sample = (await call('/api/admin/classes', { headers: T })).json.classes.find((c) => c.sample);
    assert.equal(sample.code, p.json.classCode);

    assert.equal((await call('/api/playtest/claim', { method: 'POST', body: { code: 'x'.repeat(32) } })).status, 404);
    const claimed = await call('/api/playtest/claim', { method: 'POST', body: { code } });
    assert.equal(claimed.status, 200);
    assert.equal((await call('/api/playtest/claim', { method: 'POST', body: { code } })).status, 404, 'the link works once');
    const token = claimed.json.token;

    const st = await call('/api/state', { token });
    assert.equal(st.json.student.demo, true);
    assert.equal(st.json.student.classCode, p.json.classCode);
    // ready to play the moment the tab opens: a look, a world, and the skills check put off
    assert.equal(st.json.student.lookSet, true);
    assert.equal(st.json.student.worldPicked, true);
    assert.equal(st.json.student.placement?.status, 'skipped');
    assert.equal(claimed.json.sample, true);

    // the bot is told the answer and plays a whole commission with it
    const start = await call('/api/commission/start', { method: 'POST', token, body: {} });
    let task = start.json.task;
    assert.ok(task.demo?.answer, 'the bot gets the answer');
    assert.notEqual(task.demo.wrong, task.demo.answer, 'and a wrong one to try');
    let last;
    for (let i = 0; i < 5; i++) {
      last = await call('/api/answer', { method: 'POST', token, body: { taskId: task.id, answer: task.demo.answer } });
      assert.equal(last.json.correct, true);
      if (last.json.commissionComplete) break;
      task = last.json.next;
      assert.ok(task.demo?.answer);
    }
    assert.equal(last.json.commissionComplete, true);
    const pl = await call('/api/placement/start', { method: 'POST', token });
    assert.ok(pl.json.task.demo?.answer, 'the skills check too');

    // a real student never gets the answer
    const real = await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 1', agree: true } });
    const kid = await call('/api/session', { method: 'POST', body: { classCode: real.json.class.code, nickname: 'Ava' } });
    const kidStart = await call('/api/commission/start', { method: 'POST', token: kid.json.token, body: {} });
    assert.equal(kidStart.json.task.demo, undefined);
    assert.ok(!kidStart.text.includes('"answer"'));
    assert.equal(kidStart.json.student.demo, undefined);

    // the sample class keeps only the newest few bots
    for (let i = 0; i < PLAYTEST_KEEP + 1; i++) await call('/api/admin/sample-class/playtest', { method: 'POST', headers: T });
    const bots = (await store.listClass(p.json.classCode)).filter((s) => s.nickname.startsWith('Playtest bot')).map((s) => s.nickname).sort();
    assert.equal(bots.length, PLAYTEST_KEEP);
    assert.ok(bots.includes(`Playtest bot ${PLAYTEST_KEEP + 2}`));
    assert.ok(!bots.includes('Playtest bot 1'));
  }));

test('Run playtest in one of your own classes: the bot joins next to your students, one at a time', () =>
  withApp(async ({ call, store }) => {
    const { T } = await teacher(call);
    const other = await teacher(call, 'Mr Ray');
    const real = await call('/api/admin/classes', { method: 'POST', headers: T, body: { name: 'Period 1', agree: true } });
    const code = real.json.class.code;
    await call('/api/session', { method: 'POST', body: { classCode: code, nickname: 'Ava' } });

    const p = await call('/api/admin/sample-class/playtest', { method: 'POST', headers: T, body: { classCode: code } });
    assert.equal(p.status, 201);
    assert.equal(p.json.classCode, code);
    assert.equal(p.json.sample, false);
    const claimed = await call('/api/playtest/claim', { method: 'POST', body: { code: /=(.+)$/.exec(p.json.url)[1] } });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.json.sample, false);
    assert.equal(claimed.json.className, 'Period 1');
    const st = await call('/api/state', { token: claimed.json.token });
    assert.equal(st.json.student.classCode, code);
    const start = await call('/api/commission/start', { method: 'POST', token: claimed.json.token, body: {} });
    assert.ok(start.json.task.demo?.answer, 'the bot still plays with the answer');

    // a real class keeps one bot: a second run replaces the first, and real students are left alone
    await call('/api/admin/sample-class/playtest', { method: 'POST', headers: T, body: { classCode: code } });
    const names = (await call(`/api/admin/class/${code}`, { headers: T })).json.students.map((s) => s.nickname).sort();
    assert.deepEqual(names, ['Ava', 'Playtest bot 2']);
    // no sample class was made on the way
    assert.equal((await call('/api/admin/classes', { headers: T })).json.classes.filter((c) => c.sample).length, 0);

    // only a class you can manage, and only one made here
    assert.equal((await call('/api/admin/sample-class/playtest', { method: 'POST', headers: other.T, body: { classCode: code } })).status, 403);
    assert.equal((await call('/api/admin/sample-class/playtest', { method: 'POST', headers: T, body: { classCode: '!!' } })).status, 400);
    await store.createClass('LTI-ABC123', { kind: 'lti', teacherId: null, contextTitle: 'Math' });
    assert.equal((await call('/api/admin/sample-class/playtest', { method: 'POST', headers: OWNER, body: { classCode: 'LTI-ABC123' } })).status, 400);
  }));

test('the playtest tab keeps its sign-in in memory and presses only buttons a student has', async () => {
  const { readFile } = await import('node:fs/promises');
  const web = (f) => readFile(new URL(`../../web/${f}`, import.meta.url), 'utf8');
  const app = await web('app.js');
  const bot = await web('playtest.js');
  // the teacher's own sign-in and settings on that browser are never touched
  assert.ok(app.includes("if (playtestCode) return mem[k] ?? null;"));
  assert.ok(app.includes("/api/playtest/claim"));
  // every button the bot looks for is on a real screen
  const wanted = [...bot.matchAll(/bot\('([a-z-]+)'\)/g)].map((m) => m[1]);
  for (const name of new Set(wanted)) assert.ok(app.includes(`'data-bot': '${name}'`), name);
  assert.ok(app.includes("'data-key': k"), 'number pad keys');
  assert.ok(!/fetch\(|api\(/.test(bot), 'the bot only presses buttons; it calls nothing itself');
  assert.ok((await web('sw.js')).includes("'/playtest.js'"));
  // the watcher can pause and change the speed both ways, with small check boxes and a small Stop
  for (const label of ["box('Pause')", "box('Slow')", "box('Fast')", "box('Sound'", "'Stop'"]) assert.ok(bot.includes(label), label);
  assert.ok(bot.includes("type: 'checkbox'"));
  // the controls sit in a small corner box, not a banner across the top that covers the game
  const css = await web('styles.css');
  assert.ok(css.includes('.playtest-box') && !css.includes('.playtest-bar') && !/body\.playtest #app \{ padding-top/.test(css));
  assert.ok(bot.includes("class: 'playtest-box'") && !bot.includes('playtest-bar'));
  // browsers keep the tab silent until a real click, so there is a Sound check box and a real click wakes it
  assert.ok(bot.includes('e.isTrusted') && bot.includes('sound.wake()'));
  assert.ok(app.includes('wake: () => sounds.wake()'));
  // a teacher's playtest keeps playing until Stop; only a visitor's takes a break
  assert.ok(!bot.includes('JOBS_TO_PLAY') && bot.includes('while (!stopped)') && bot.includes('visitor && jobsDone >= breakAt'));
  assert.ok(bot.includes("'Keep playing'"));
  // the console offers a dropdown: the sample class or one of the teacher's own classes
  const admin = await web('admin/admin.js');
  assert.ok(admin.includes('Sample class (made-up students)'));
  assert.ok(admin.includes("body: classCode ? { classCode } : {}"));
});
