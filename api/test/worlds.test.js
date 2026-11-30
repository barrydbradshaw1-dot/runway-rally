// Worlds: the same game in two looks, Fashion Studio and Build Crew (web/worlds.js).
// A student picks one, or follows the world the teacher set for the class. Only the choice is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKILL_IDS, mulberry32, makeTask, storyFor, storyForEs } from '../src/skills.js';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { WORLDS, WORLD_IDS, DEFAULT_WORLD, BUILD_GEAR, cleanWorld, word, gearName, slotName, tile } from '../../web/worlds.js';
import { SKILL_ITEMS, REWARD_ITEMS, SLOTS } from '../../web/items.js';

const BAD = /undefined|NaN|\[object|\$\{/;
// Words that belong to the fashion world. Build Crew problems should never use them.
const FASHION =
  /\b(fabric|fashion|dress|gown|runway|studio|boutique|sewing|stitch\w*|scarf|scarves|skirt|jewel\w*|beads?|necklace|bracelets?|earrings?|charms?|pendant|designers?|outfits?|lip ?gloss\w*|ribbons?|thread|spools?|tela|moda|pasarela|estudio|vestidos?|collar(es)?|pulseras?|hilo|costura|diseñador\w*|bufandas?|faldas?|joyas?|aretes?|desfile|lentejuelas?)\b/i;

test('worlds: two known worlds, studio first, anything else is not a world', () => {
  assert.deepEqual(WORLD_IDS, ['studio', 'build']);
  assert.equal(DEFAULT_WORLD, 'studio');
  for (const w of WORLDS) assert.ok(w.name && w.nameEs && w.icon && w.blurb && w.themeColor, w.id);
  assert.equal(cleanWorld('build'), 'build');
  assert.equal(cleanWorld('boys'), null);
  assert.equal(cleanWorld(null), null);
  assert.equal(cleanWorld({}), null);
  assert.equal(word('build', 'currency'), 'Bolts');
  assert.equal(word('studio', 'currency'), 'Thread');
  assert.equal(word('build', 'job', true), 'trabajo');
  assert.equal(word('nowhere', 'job'), 'commission', 'an unknown world falls back to the studio words');
  assert.deepEqual(tile('build', 'runway'), ['🏗️', 'Job Site']);
  assert.deepEqual(tile('studio', 'runway'), ['✨', 'Runway']);
});

test('Build Crew names every piece, and every swapped drawing exists', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../../web/avatar.js', import.meta.url), 'utf8');
  const all = [...SKILL_ITEMS, ...REWARD_ITEMS];
  assert.deepEqual(Object.keys(BUILD_GEAR).sort(), all.map((i) => i.id).sort(), 'one Build Crew entry per piece');
  for (const it of all) {
    const g = BUILD_GEAR[it.id];
    assert.ok(g.name && !/dress|gown|tiara|crown|purse|clutch|locket|bangle|necklace|pendant|bead|ballet|choker|lip|pearl|cape|stole|sandal/i.test(g.name), `${it.id}: ${g.name}`);
    if (g.art) assert.ok(src.includes(`'${g.art}':`) || src.includes(`  ${g.art}:`), `${it.id} draws as ${g.art}, which has art`);
  }
  assert.equal(gearName('build', 'sun-hat~teal', 'Sun Hat, Teal', 'Teal'), 'Full-Brim Hard Hat, Teal');
  assert.equal(gearName('studio', 'sun-hat', 'Sun Hat'), 'Sun Hat');
  for (const s of SLOTS) assert.ok(slotName('build', s.id, null), `${s.id} has a Build Crew name`);
});

test('the avatar draws every piece in both worlds', async () => {
  // a tiny stand-in for the browser's SVG elements
  const made = [];
  globalThis.document = {
    createElementNS: (ns, tag) => {
      const e = { tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = String(v); }, append(...k) { this.kids.push(...k); }, appendChild(k) { this.kids.push(k); return k; } };
      made.push(e);
      return e;
    },
    createTextNode: (t) => ({ text: t }),
  };
  try {
    const { drawAvatar } = await import('../../web/avatar.js');
    const { DEFAULT_LOOK } = await import('../../web/look.js');
    const all = [...SKILL_ITEMS, ...REWARD_ITEMS].map((i) => i.id);
    for (const world of WORLD_IDS) {
      for (const id of all) {
        made.length = 0;
        const svg = drawAvatar({ ...DEFAULT_LOOK, wear: [id] }, all, { world });
        assert.ok(svg && made.length > 20, `${world} ${id}`);
        for (const e of made) for (const [k, v] of Object.entries(e.attrs)) assert.doesNotMatch(v, /undefined|NaN/, `${world} ${id}: ${e.tag} ${k}`);
      }
      // no pieces at all: Build Crew still shows a worker in a hard hat
      made.length = 0;
      const plain = drawAvatar(DEFAULT_LOOK, [], { world });
      const label = plain.attrs['aria-label'] || '';
      if (world === 'build') assert.match(label, /hard hat/);
      else assert.doesNotMatch(label, /hard hat/);
    }
  } finally {
    delete globalThis.document;
  }
});

test('Build Crew problems use job-site words, in English and Spanish, with the same numbers', () => {
  let changed = 0;
  let total = 0;
  for (const skill of SKILL_IDS) {
    for (const level of [1, 2, 3]) {
      for (let seed = 1; seed <= 60; seed++) {
        const where = `${skill} level ${level} seed ${seed}`;
        const b = makeTask(skill, level, 'build', mulberry32(seed), { es: true });
        const f = makeTask(skill, level, 'fabric', mulberry32(seed), { es: true });
        // same math as the studio problem with the same seed
        assert.equal(b.answerText, f.answerText, where);
        assert.deepEqual(b.mistakes.map((m) => m.value), f.mistakes.map((m) => m.value), where);
        const texts = [b.prompt, ...b.hints, b.es.prompt, ...b.es.hints, ...b.mistakes.map((m) => m.text || ''), ...b.es.mistakes.map((m) => m.text || '')];
        for (const t of texts) {
          assert.doesNotMatch(t, BAD, where);
          assert.doesNotMatch(t, FASHION, `${where}: ${t}`);
        }
        total++;
        if (b.prompt !== f.prompt) changed++;
      }
    }
  }
  assert.ok(changed / total > 0.6, `most problems read differently in Build Crew (${changed} of ${total})`);
});

test('Build Crew has its own stories; studio stories are unchanged', () => {
  for (const skill of SKILL_IDS) {
    assert.ok(storyFor(skill, 'build'), skill);
    assert.ok(storyForEs(skill, 'build'), skill);
    assert.doesNotMatch(storyFor(skill, 'build'), FASHION, skill);
    assert.doesNotMatch(storyForEs(skill, 'build'), FASHION, skill);
    assert.equal(storyFor(skill), storyFor(skill, 'studio'));
  }
  assert.equal(storyFor('decimals'), 'The boutique register needs a careful cashier.');
});

async function boot() {
  const store = new MemoryStore();
  await store.init();
  for (const code of ['ROOM1', 'CREW1']) await store.createClass(code, { kind: 'manual', name: code });
  const { server } = createApp({ store, env: { NODE_ENV: 'test' }, seed: 11 });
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
  return { server, call, store };
}
const ADMIN = { 'x-admin-token': 'dev-admin' };

test('a student picks a world; only the choice is kept', async () => {
  const { server, call, store } = await boot();
  try {
    const s = await call('/api/session', { method: 'POST', body: { classCode: 'ROOM1', nickname: 'Ava' } });
    const token = s.json.token;
    let st = (await call('/api/state', { token })).json.student;
    assert.equal(st.world, 'studio');
    assert.equal(st.worldPicked, false);

    assert.equal((await call('/api/world', { method: 'POST', token, body: { world: 'boys' } })).status, 400);
    assert.equal((await call('/api/world', { method: 'POST', token, body: {} })).status, 400);
    const r = await call('/api/world', { method: 'POST', token, body: { world: 'build' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.student.world, 'build');
    assert.equal(r.json.student.worldPicked, true);

    // a job in Build Crew tells a job-site story and asks a job-site problem
    const c = await call('/api/commission/start', { method: 'POST', token, body: { theme: 'runway' } });
    assert.equal(c.status, 200);
    assert.doesNotMatch(c.json.story, FASHION);
    assert.doesNotMatch(c.json.task.prompt, FASHION);

    // back to following the class
    const back = await call('/api/world', { method: 'POST', token, body: { world: null } });
    assert.equal(back.json.student.world, 'studio');
    assert.equal(back.json.student.worldPicked, false);

    // what is kept is the world id and nothing else
    const [ava] = await store.listClass('ROOM1');
    assert.equal(ava.world, null);
    const picks = (await store.listEvents(ava.id)).filter((x) => x.type === 'world');
    assert.equal(picks.length, 2);
    for (const e of picks) assert.deepEqual(Object.keys(e.payload), ['world']);
  } finally {
    server.close();
  }
});

test('a teacher sets the class starting world; a student who picked keeps theirs', async () => {
  const { server, call } = await boot();
  try {
    const ava = (await call('/api/session', { method: 'POST', body: { classCode: 'CREW1', nickname: 'Ava' } })).json.token;
    await call('/api/world', { method: 'POST', token: ava, body: { world: 'studio' } });
    const ben = (await call('/api/session', { method: 'POST', body: { classCode: 'CREW1', nickname: 'Ben' } })).json.token;

    assert.equal((await call('/api/admin/class/CREW1')).status, 403);
    assert.equal((await call('/api/admin/class/CREW1', { method: 'PATCH', headers: ADMIN, body: { world: 'pink' } })).status, 400);
    assert.equal((await call('/api/admin/class/CREW1', { method: 'PATCH', headers: ADMIN, body: { world: 'build' } })).status, 200);
    assert.equal((await call('/api/admin/class/CREW1', { headers: ADMIN })).json.world, 'build');

    assert.equal((await call('/api/state', { token: ben })).json.student.world, 'build', 'follows the class');
    assert.equal((await call('/api/state', { token: ava })).json.student.world, 'studio', 'kept their own pick');
    const cy = (await call('/api/session', { method: 'POST', body: { classCode: 'CREW1', nickname: 'Cy' } })).json.token;
    assert.equal((await call('/api/state', { token: cy })).json.student.world, 'build', 'new students start there');
    // other classes are not touched
    const dee = (await call('/api/session', { method: 'POST', body: { classCode: 'ROOM1', nickname: 'Dee' } })).json.token;
    assert.equal((await call('/api/state', { token: dee })).json.student.world, 'studio');
  } finally {
    server.close();
  }
});
