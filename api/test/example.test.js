// "Watch one first": the first problem of a new skill and level opens with a solved example, and the
// "Watch one first" button on any practice problem shows another solved one of the same kind on demand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { exampleFor } from '../src/logic.js';
import { makeTask, mulberry32, SKILL_IDS } from '../src/skills.js';

async function boot() {
  const store = new MemoryStore();
  await store.init();
  await store.createClass('ROOM1', { kind: 'manual', name: 'ROOM1' });
  const { server } = createApp({ store, env: { NODE_ENV: 'test' }, seed: 7 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { server, store, call };
}

test('an example on demand is the same kind and level, solved, and never the problem on screen', () => {
  for (const skill of SKILL_IDS) {
    for (const level of [1, 2, 3]) {
      for (const theme of ['fabric', 'build']) {
        const task = makeTask(skill, level, theme, mulberry32(level * 31 + skill.length), { es: true });
        const r = exampleFor(task, mulberry32(99));
        const where = `${skill} ${level} ${theme}`;
        assert.equal(typeof r.example.prompt, 'string', where);
        assert.ok(r.example.steps.length >= 2, where);
        assert.notEqual(r.example.prompt, task.prompt, where);
        assert.equal(typeof r.es.example.prompt, 'string', `${where}: Spanish copy`);
        assert.equal(r.es.example.steps.length, r.example.steps.length, where);
      }
    }
  }
  const plain = exampleFor(makeTask('mult_facts', 1, 'fabric', mulberry32(1)), mulberry32(2));
  assert.ok(!('es' in plain), 'no Spanish unless the class has it on');
  assert.ok(exampleFor({ answered: true }, mulberry32(1)).error);
  assert.ok(exampleFor({ placement: true }, mulberry32(1)).error);
});

test('the first problem shows the example, and Watch one first works on later problems too', async () => {
  const { server, call } = await boot();
  try {
    const s = await call('/api/session', { method: 'POST', body: { classCode: 'ROOM1', nickname: 'Ana' } });
    const token = s.json.token;
    const c = await call('/api/commission/start', { method: 'POST', token, body: { theme: 'fabric' } });
    assert.equal(c.status, 200);
    assert.ok(c.json.task.example?.steps?.length, 'a new skill opens with a solved example');
    const task = c.json.task;
    const ex = await call('/api/example', { method: 'POST', token, body: { taskId: task.id } });
    assert.equal(ex.status, 200);
    assert.notEqual(ex.json.example.prompt, task.prompt);
    // after answering, the next problem of the same skill and level has no automatic example, but the button still works
    const a = await call('/api/answer', { method: 'POST', token, body: { taskId: task.id, answer: '999999' } });
    const again = a.json.retry ? await call('/api/answer', { method: 'POST', token, body: { taskId: task.id, answer: '999998' } }) : a;
    const next = again.json.next;
    assert.ok(next, 'a next problem');
    const ex2 = await call('/api/example', { method: 'POST', token, body: { taskId: next.id } });
    assert.equal(ex2.status, 200);
    assert.ok(ex2.json.example.steps.length >= 2);
    // only for your own problem, and not once it is answered
    const other = await call('/api/session', { method: 'POST', body: { classCode: 'ROOM1', nickname: 'Bo' } });
    assert.equal((await call('/api/example', { method: 'POST', token: other.json.token, body: { taskId: next.id } })).status, 404);
    assert.equal((await call('/api/example', { method: 'POST', token, body: { taskId: task.id } })).status, 409);
  } finally {
    server.close();
  }
});

test('the practice screen has a Watch one first button in English and Spanish that returns to the problem', async () => {
  const app = await readFile(new URL('../../web/app.js', import.meta.url), 'utf8');
  const task = app.slice(app.indexOf('function taskScreen'), app.indexOf('// ---------- skills check'));
  assert.match(task, /'👀 Watch one first', '👀 Mira un ejemplo'/);
  assert.match(task, /api\('\/api\/example'/);
  assert.match(task, /exampleScreen\(\{ ex: r\.example/);
  const ex = app.slice(app.indexOf('function exampleScreen'), app.indexOf('function numberPad'));
  assert.match(ex, /esToggle\(redraw\)/, 'switching language keeps the same example');
});
