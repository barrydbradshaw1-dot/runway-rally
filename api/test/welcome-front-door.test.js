import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { SKILLS } from '../src/skills.js';
import { STATES } from '../src/states.js';
import { standardsFor } from '../src/standards.js';

// The front door: someone who types the main address sees the welcome page; everyone who came to play
// (class links, Brightspace and Google sign-ins, the phone apps) goes to the game. A student signed in
// on this device sees the welcome page too, with a "keep playing" button.
const frontDoor = await readFile(new URL('../../web/front-door.js', import.meta.url), 'utf8');

function visit({ path = '/', hash = '', token = null, framed = false, standalone = false, capacitor = false, appMeta = false, storageBlocked = false, iosStandalone = false } = {}) {
  const went = [];
  const replaced = [];
  const win = {
    location: { pathname: path, hash, replace: (u) => went.push(u) },
    history: { replaceState: (a, b, u) => replaced.push(u) },
    localStorage: {
      getItem: (k) => {
        if (storageBlocked) throw new Error('blocked');
        return k === 'rr_token' ? token : null;
      },
    },
    matchMedia: (q) => ({ matches: standalone && q.includes('standalone') }),
    navigator: { standalone: iosStandalone },
    document: { querySelector: (sel) => (appMeta && sel.includes('rr-api') ? {} : null) },
  };
  if (capacitor) win.Capacitor = { isNativePlatform: () => true };
  win.window = win;
  win.self = win;
  win.top = framed ? {} : win;
  vm.createContext(win);
  vm.runInContext(frontDoor, win);
  return { went, replaced, leaving: Boolean(win.rrLeaving) };
}

test('typing the main address opens the welcome page, signed in or not', () => {
  for (const path of ['/', '/index.html']) {
    for (const token of [null, 'abcdefghijklmnopqrstuvwxyz']) {
      const v = visit({ path, token });
      assert.deepEqual(v.went, ['/welcome/'], path);
      assert.ok(v.leaving, 'the game does not start');
    }
  }
  // storage that throws changes nothing: the welcome page still opens
  assert.deepEqual(visit({ storageBlocked: true }).went, ['/welcome/']);
});

test('class links, sign-ins and the student button go straight to the game', () => {
  for (const hash of ['#demo=abcdefghijklmnopqrstuvwxyz', '#playtest=abcdefghijklmnopqrstuvwxyz', '#class=K7QM-4XPA', '#lti=abcdefghijklmnopqrstuvwxyz', '#google=abcdefghijklmnopqrstuvwxyz', '#play', '#anything']) {
    const v = visit({ hash, token: 'abcdefghijklmnopqrstuvwxyz' });
    assert.deepEqual(v.went, [], hash);
    assert.equal(v.leaving, false, hash);
  }
  // "I'm a student" tidies the address bar; the game's own links keep their # for app.js to read
  assert.deepEqual(visit({ hash: '#play' }).replaced, ['/']);
  assert.deepEqual(visit({ hash: '#class=K7QM-4XPA' }).replaced, []);
});

test('phone apps, home screen apps and Brightspace stay in the game', () => {
  const cases = {
    'inside another site': { framed: true },
    'added to a home screen': { standalone: true },
    'added to an iPhone home screen': { iosStandalone: true },
    'phone app': { capacitor: true },
    "phone app's build": { appMeta: true },
    'another page': { path: '/progress/' },
  };
  for (const [name, opts] of Object.entries(cases)) assert.deepEqual(visit(opts).went, [], name);
});

test('the game page loads front-door.js first, as a plain script, and the game waits for it', async () => {
  const html = await readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
  const door = html.indexOf('<script src="/front-door.js"></script>');
  assert.ok(door > 0, 'front-door.js');
  assert.ok(door < html.indexOf('</head>'), 'in the head, before anything draws');
  assert.ok(door < html.indexOf('/app.js'));
  const app = await readFile(new URL('../../web/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('if (window.rrLeaving) return;'));
  const sw = await readFile(new URL('../../web/sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("'/front-door.js'"));
});

async function boot() {
  const store = new MemoryStore();
  await store.init();
  const { server } = createApp({ store, env: { NODE_ENV: 'test', PUBLIC_URL: 'https://rr.test' }, seed: 5, mailer: async () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path) => {
    const res = await fetch(base + path);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* html */
    }
    return { status: res.status, text, json };
  };
  return { server, call };
}

const index = JSON.parse(await readFile(new URL('../data/schools/index.json', import.meta.url), 'utf8')).states;
const fmt = (n) => n.toLocaleString('en-US');

test('the welcome page shows coverage counted from the school lists and skills', async () => {
  const { server, call } = await boot();
  try {
    const page = (await call('/welcome/')).text;
    assert.ok(!page.includes('{{rr:'), 'every number is filled in');
    const codes = Object.keys(index);
    const districts = codes.reduce((t, c) => t + index[c].districts, 0);
    const schools = codes.reduce((t, c) => t + index[c].schools, 0);
    assert.ok(page.includes(`<strong>${codes.filter((c) => c !== 'DC').length}</strong><span>states and DC</span>`));
    assert.ok(page.includes(`<strong>${fmt(districts)}</strong><span>school districts</span>`));
    assert.ok(page.includes(`<strong>${fmt(schools)}</strong><span>schools</span>`));
    const grades = Object.values(SKILLS).map((s) => s.grade);
    const middle = grades.filter((g) => g >= 6 && g <= 8).length;
    const found = grades.filter((g) => g < 6).length;
    assert.ok(page.includes(`<strong>${middle + found}</strong><span>math skills</span>`));
    assert.ok(page.includes(`${grades.filter((g) => g === 6).length} in grade 6`));
    assert.ok(page.includes(`plus ${found} grade 3 to 5 foundation skills`));
    const by = (m) => STATES.filter((s) => standardsFor(s.code).mapped === m).length;
    assert.ok(page.includes(`In ${by('state')} of these places`));
    assert.ok(page.includes(`In ${by('common-core')} more`));
    assert.ok(page.includes(`In the other ${by('none')}`));
    // every state in the picker, without JavaScript needed to list them
    assert.equal((page.match(/<option value="[A-Z]{2}">/g) || []).length, codes.length);
    assert.ok(page.includes('<option value="GA">Georgia</option>'));
  } finally {
    server.close();
  }
});

test('the picker gets districts, standards and schools from public lists, with no math results', async () => {
  const { server, call } = await boot();
  try {
    const cov = await call('/api/public/coverage');
    assert.equal(cov.status, 200);
    assert.equal(cov.json.statesList.length, Object.keys(index).length);
    assert.equal(cov.json.districts, Object.values(index).reduce((t, s) => t + s.districts, 0));

    const ga = await call('/api/public/states/ga');
    assert.equal(ga.status, 200);
    assert.equal(ga.json.stateName, 'Georgia');
    assert.equal(ga.json.standards.mapped, 'state');
    assert.equal(ga.json.districts.length, index.GA.districts);
    assert.ok(ga.json.standards.summary.includes('Georgia'));
    const tx = await call('/api/public/states/TX');
    assert.equal(tx.json.standards.mapped, 'none');
    assert.match(tx.json.standards.summary, /shown by name/);

    const gwinnett = ga.json.districts.find((d) => /Gwinnett/.test(d.name));
    assert.ok(gwinnett, 'Gwinnett County is in the list');
    const schools = await call(`/api/public/states/GA/districts/${gwinnett.id}/schools`);
    assert.equal(schools.status, 200);
    assert.ok(schools.json.schools.length > 50);
    assert.ok(schools.json.schools.some((x) => x.middle));
    // only names, cities and grade spans go out: no math results or other owner-only fields
    for (const x of ga.json.districts) for (const key of Object.keys(x)) assert.ok(['id', 'name', 'city'].includes(key), key);
    for (const x of schools.json.schools) for (const key of Object.keys(x)) assert.ok(['id', 'name', 'city', 'grades', 'middle'].includes(key), key);
    assert.ok(!/"math|"mathRank|"tested|"enrollment/.test(cov.text + ga.text + schools.text));

    assert.equal((await call('/api/public/states/ZZ')).status, 404);
    assert.equal((await call('/api/public/states/GA/districts/0000000/schools')).status, 404);
    assert.equal((await call('/api/public/nope')).status, 404);
  } finally {
    server.close();
  }
});

test('picking a school carries its name to teacher sign-up', async () => {
  const picker = await readFile(new URL('../../web/welcome/picker.js', import.meta.url), 'utf8');
  assert.ok(picker.includes('/teachers/#school=${encodeURIComponent(schoolName)}'));
  const teachers = await readFile(new URL('../../web/teachers/teachers.js', import.meta.url), 'utf8');
  assert.ok(teachers.includes('#school='));
  assert.ok(teachers.includes('value: pickedSchool || undefined'));
});
