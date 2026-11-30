import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync, createHash, randomUUID } from 'node:crypto';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { signRs256 } from '../src/lti/jwt.js';
import { loadGoogleConfig, SCOPES } from '../src/google/google.js';

const CLIENT = 'rr-client.apps.googleusercontent.com';
const SCHOOL = 'school.k12.ga.us';
const OWNER = { 'x-admin-token': 'dev-admin' };

// A stand-in for Google: signing keys, the token endpoint, and the two Classroom calls Runway Rally makes.
function fakeGoogle() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'g-key-1';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const g = {
    privateKey,
    kid,
    codes: new Map(), // code -> { claims, scope, signWith }
    courses: [
      { id: '700001', name: 'Math 6', section: 'Period 2' },
      { id: '700002', name: 'Math 6', section: 'Period 5' },
    ],
    rosters: { 700001: ['s-1', 's-2', 's-3'], 700002: ['s-4'] },
    calls: [],
  };
  g.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    g.calls.push(url.origin + url.pathname);
    if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') return json({ keys: [jwk] });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get('client_id'), CLIENT);
      assert.equal(form.get('client_secret'), 'shh');
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('redirect_uri'), 'https://rr.test/google/callback');
      const c = g.codes.get(form.get('code'));
      if (!c) return json({ error: 'invalid_grant' }, 400);
      g.codes.delete(form.get('code'));
      // PKCE: the verifier must match the challenge sent at the start
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), c.challenge);
      const now = Math.floor(Date.now() / 1000);
      const idToken = signRs256({ iss: 'https://accounts.google.com', aud: CLIENT, iat: now, exp: now + 3600, nonce: c.nonce, ...c.claims }, c.signWith || privateKey, kid);
      return json({ access_token: `ya29.${c.claims.sub}`, expires_in: 3599, scope: c.scope, token_type: 'Bearer', id_token: idToken });
    }
    if (url.origin === 'https://classroom.googleapis.com') {
      assert.ok(String(init.headers.authorization).startsWith('Bearer ya29.'));
      assert.ok(url.searchParams.get('fields'), 'every Classroom call asks for only the fields it needs');
      if (url.pathname === '/v1/courses') {
        assert.equal(url.searchParams.get('teacherId'), 'me');
        return json({ courses: g.courses });
      }
      const m = /^\/v1\/courses\/(\d+)\/students$/.exec(url.pathname);
      if (m) return json({ students: (g.rosters[m[1]] || []).map((userId) => ({ userId, profile: { name: { fullName: 'Should Not Be Kept' }, emailAddress: 'kid@school.org' } })) });
    }
    return new Response('nope', { status: 404 });
  };
  return g;
}

async function boot(extraEnv = {}) {
  const google = fakeGoogle();
  const store = new MemoryStore();
  await store.init();
  const env = {
    NODE_ENV: 'test',
    ADMIN_TOKEN: 'dev-admin',
    PUBLIC_URL: 'https://rr.test',
    GOOGLE_CLIENT_ID: CLIENT,
    GOOGLE_CLIENT_SECRET: 'shh',
    GOOGLE_DATA_KEY: Buffer.alloc(32, 7).toString('base64'),
    ...extraEnv,
  };
  const { server } = createApp({ store, env, seed: 5, fetchImpl: google.fetch });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const raw = (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init });
  const api = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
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
      /* html */
    }
    return { status: res.status, json, text };
  };

  // Start at /google/<who>, "sign in" at Google, and come back to the callback.
  async function signIn(path, claims, { scope, mutate, signWith } = {}) {
    const start = await raw(path);
    assert.equal(start.status, 303);
    const loc = new URL(start.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    const q = loc.searchParams;
    const code = 'code-' + randomUUID();
    const entry = { claims, nonce: q.get('nonce'), challenge: q.get('code_challenge'), scope: scope ?? q.get('scope'), signWith };
    if (mutate) mutate(entry);
    google.codes.set(code, entry);
    const back = await raw(`/google/callback?state=${encodeURIComponent(q.get('state'))}&code=${code}`);
    return { start: loc, back, state: q.get('state'), location: back.headers.get('location'), text: back.status === 303 ? '' : await back.text() };
  }
  const teacherClaims = (over = {}) => ({ sub: 't-100', email: `lee@${SCHOOL}`, email_verified: true, hd: SCHOOL, name: 'Ms. Lee', ...over });
  async function teacherSession(over) {
    const r = await signIn('/google/teacher', teacherClaims(over));
    assert.equal(r.back.status, 303, r.text);
    const m = /^\/admin\/#google=(.+)$/.exec(r.location);
    assert.ok(m, r.location);
    return { 'x-google-session': m[1] };
  }
  async function studentToken(sub, classCode) {
    const r = await signIn(classCode ? `/google/student?class=${classCode}` : '/google/student', { sub });
    if (r.back.status !== 303) return { status: r.back.status, text: r.text };
    const m = /^\/#google=(.+)$/.exec(r.location);
    assert.ok(m, r.location);
    return { status: 303, token: m[1] };
  }
  async function importAll(headers) {
    const { json } = await api('/api/admin/google/courses', { headers });
    const r = await api('/api/admin/google/import', { method: 'POST', headers, body: { refs: json.courses.map((c) => c.ref), agree: true } });
    assert.equal(r.status, 200, r.text);
    return r.json.classes;
  }
  return { server, store, google, raw, api, signIn, teacherSession, studentToken, importAll, teacherClaims, close: () => new Promise((r) => server.close(r)) };
}

test('Google sign-in stays off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are both set', async () => {
  assert.equal(loadGoogleConfig({}).enabled, false);
  assert.equal(loadGoogleConfig({ GOOGLE_CLIENT_ID: 'x' }).enabled, false);
  assert.equal(loadGoogleConfig({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', DOMAIN: 'rr.test' }).enabled, true);
  assert.throws(() => loadGoogleConfig({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', PUBLIC_URL: 'http://rr.test' }), /https/);
  const t = await boot({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
  try {
    assert.deepEqual((await t.api('/api/google/info')).json, { enabled: false });
    assert.equal((await t.raw('/google/teacher')).status, 404);
    assert.equal((await t.raw('/google/student')).status, 404);
    assert.equal((await t.api('/api/admin/google/courses', { headers: OWNER })).status, 404);
    assert.equal(t.google.calls.length, 0, 'nothing is sent to Google');
  } finally {
    await t.close();
  }
});

test('the teacher sign-in asks Google for read-only Classroom scopes, with PKCE and no offline access', async () => {
  const t = await boot();
  try {
    assert.deepEqual((await t.api('/api/google/info')).json, { enabled: true });
    const r = await t.raw('/google/teacher');
    const q = new URL(r.headers.get('location')).searchParams;
    assert.deepEqual(q.get('scope').split(' ').sort(), ['email', 'openid', 'profile', SCOPES.courses, SCOPES.rosters].sort());
    assert.ok(SCOPES.courses.endsWith('.readonly') && SCOPES.rosters.endsWith('.readonly'));
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.equal(q.get('access_type'), 'online');
    assert.equal(q.get('redirect_uri'), 'https://rr.test/google/callback');
    const s = new URL((await t.raw('/google/student')).headers.get('location')).searchParams;
    assert.equal(s.get('scope'), 'openid', 'students are asked only who they are');
  } finally {
    await t.close();
  }
});

test('a teacher signs in with a school Google account, brings in Classroom classes, and students sign in from the class link', async () => {
  const t = await boot();
  try {
    const headers = await t.teacherSession();
    const me = (await t.api('/api/admin/me', { headers })).json;
    assert.equal(me.kind, 'teacher');
    assert.equal(me.name, 'Ms. Lee');
    assert.deepEqual(me.google, { on: true, linked: true, canImport: true });

    const courses = (await t.api('/api/admin/google/courses', { headers })).json.courses;
    assert.equal(courses.length, 2);
    assert.equal(courses[0].name, 'Math 6 · Period 2');
    assert.match(courses[0].code, /^GC-[0-9A-F]{8}$/);
    assert.ok(!JSON.stringify(courses).includes('70000'), 'Google course IDs are not sent to the browser');

    const noAgree = await t.api('/api/admin/google/import', { method: 'POST', headers, body: { refs: [courses[0].ref] } });
    assert.equal(noAgree.status, 400);
    assert.match(noAgree.json.error, /approved/);

    const done = await t.importAll(headers);
    assert.equal(done.length, 2);
    assert.equal(done[0].rosterSize, 3);
    const code = done[0].code;

    // the class page has the student link and the roster count
    const cls = (await t.api(`/api/admin/class/${code}`, { headers })).json;
    assert.equal(cls.kind, 'google');
    assert.equal(cls.google.studentLink, `https://rr.test/google/student?class=${code}`);
    assert.deepEqual({ enrolled: cls.roster.enrolled, launched: cls.roster.launched }, { enrolled: 3, launched: 0 });

    // a student on the roster signs in and gets a game session; signing in again finds the same student
    const first = await t.studentToken('s-2', code);
    assert.equal(first.status, 303, first.text);
    const st = (await t.api('/api/state', { token: first.token })).json.student;
    assert.equal(st.viaGoogle, true);
    assert.equal(st.classCode, code);
    const again = await t.studentToken('s-2', code);
    assert.equal((await t.api('/api/state', { token: again.token })).json.student.nickname, st.nickname);
    // without the class link, the one class they're on is found
    const plain = await t.studentToken('s-2');
    assert.equal((await t.api('/api/state', { token: plain.token })).json.student.nickname, st.nickname);

    const after = (await t.api(`/api/admin/class/${code}`, { headers })).json;
    assert.equal(after.roster.launched, 1);
    assert.equal(after.students.length, 1);
  } finally {
    await t.close();
  }
});

test('Google IDs, names and emails from Classroom are never stored, only keyed hashes', async () => {
  const t = await boot();
  try {
    const headers = await t.teacherSession();
    const [cls] = await t.importAll(headers);
    await t.studentToken('s-1', cls.code);
    const dump = JSON.stringify({ classes: [...t.store.classes.values()], students: [...t.store.students.values()] });
    for (const raw of ['700001', 's-1', 's-2', 'Should Not Be Kept', 'kid@school.org', 'ya29.']) assert.ok(!dump.includes(`"${raw}"`) && !dump.includes(raw + '|'), `${raw} must not be stored`);
    const kept = [...t.store.classes.values()].find((c) => c.code === cls.code);
    assert.ok(kept.googleRoster.every((x) => /^[0-9a-f]{64}$/.test(x)));
    const teacher = (await t.api('/api/admin/teachers', { headers: OWNER })).json.teachers[0];
    assert.ok(!JSON.stringify(teacher).includes('t-100'));
  } finally {
    await t.close();
  }
});

test('a student who is not on the roster is turned away, and so is one from another class', async () => {
  const t = await boot();
  try {
    const headers = await t.teacherSession();
    const [p2] = await t.importAll(headers);
    const outsider = await t.studentToken('s-99', p2.code);
    assert.equal(outsider.status, 403);
    assert.match(outsider.text, /roster/);
    const other = await t.studentToken('s-4', p2.code);
    assert.equal(other.status, 403);
    const none = await t.studentToken('s-99');
    assert.equal(none.status, 403);
    assert.equal(t.store.students.size, 0);
  } finally {
    await t.close();
  }
});

test('reading the roster again lets a new student in', async () => {
  const t = await boot();
  try {
    const headers = await t.teacherSession();
    const [p2] = await t.importAll(headers);
    assert.equal((await t.studentToken('s-new', p2.code)).status, 403);
    t.google.rosters['700001'].push('s-new');
    const sync = await t.api(`/api/admin/class/${p2.code}/google-sync`, { method: 'POST', headers });
    assert.equal(sync.status, 200, sync.text);
    assert.equal(sync.json.roster.enrolled, 4);
    assert.equal((await t.studentToken('s-new', p2.code)).status, 303);
  } finally {
    await t.close();
  }
});

test('personal Google accounts cannot become teachers, and other domains follow TEACHER_AUTO_APPROVE_ALL', async () => {
  const t = await boot({ TEACHER_AUTO_APPROVE_ALL: '0' });
  try {
    const gmail = await t.signIn('/google/teacher', t.teacherClaims({ email: 'lee@gmail.com', hd: undefined }));
    assert.equal(gmail.back.status, 403);
    assert.match(gmail.text, /school Google account/);
    const unknown = await t.signIn('/google/teacher', t.teacherClaims({ sub: 't-2', email: 'lee@acme.com', hd: 'acme.com' }));
    assert.equal(unknown.back.status, 403);
    assert.match(unknown.text, /teacher key/);
    const unverified = await t.signIn('/google/teacher', t.teacherClaims({ email_verified: false }));
    assert.equal(unverified.back.status, 403);
    assert.equal((await t.api('/api/admin/teachers', { headers: OWNER })).json.teachers.length, 0);
  } finally {
    await t.close();
  }
  // by default (Barry's choice), a district's own domain gets a teacher account like the key form gives it
  const d = await boot();
  try {
    const h = await d.teacherSession({ sub: 't-3', email: 'lee@acme.com', hd: 'acme.com' });
    assert.equal((await d.api('/api/admin/me', { headers: h })).json.kind, 'teacher');
    const gmail = await d.signIn('/google/teacher', d.teacherClaims({ sub: 't-4', email: 'lee@gmail.com', hd: undefined }));
    assert.equal(gmail.back.status, 403);
  } finally {
    await d.close();
  }
});

test('a teacher who already has a key is linked by email, and SCHOOL_DOMAINS lets in a district domain', async () => {
  const t = await boot({ SCHOOL_DOMAINS: 'gcpsk12.org' });
  try {
    const id = randomUUID();
    await t.store.createTeacher({ id, name: 'Mr. Park', email: 'park@acme.com', keyHash: 'x'.repeat(64) });
    const headers = await t.teacherSession({ sub: 't-park', email: 'park@acme.com', hd: 'acme.com', name: 'Park' });
    assert.equal((await t.api('/api/admin/me', { headers })).json.name, 'Mr. Park');
    const gw = await t.teacherSession({ sub: 't-gw', email: 'kim@gcpsk12.org', hd: 'gcpsk12.org', name: 'Kim' });
    assert.equal((await t.api('/api/admin/me', { headers: gw })).json.kind, 'teacher');
    assert.equal((await t.api('/api/admin/teachers', { headers: OWNER })).json.teachers.length, 2);
  } finally {
    await t.close();
  }
});

test('a forged, replayed or wrong-audience Google sign-in is refused', async () => {
  const t = await boot();
  try {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const forged = await t.signIn('/google/teacher', t.teacherClaims(), { signWith: other });
    assert.equal(forged.back.status, 401);
    const badNonce = await t.signIn('/google/teacher', t.teacherClaims(), { mutate: (e) => (e.nonce = 'nope') });
    assert.equal(badNonce.back.status, 401);
    const badAud = await t.signIn('/google/teacher', t.teacherClaims({ aud: 'someone-else' }));
    assert.equal(badAud.back.status, 401);
    // the state is single use
    const ok = await t.signIn('/google/teacher', t.teacherClaims());
    assert.equal(ok.back.status, 303);
    t.google.codes.set('again', { claims: t.teacherClaims(), nonce: 'n', challenge: 'c', scope: '' });
    assert.equal((await t.raw(`/google/callback?state=${encodeURIComponent(ok.state)}&code=again`)).status, 400);
    // Google's own refusal (a school admin who has not allowed the app) gets a plain message
    const start = new URL((await t.raw('/google/student')).headers.get('location'));
    const denied = await t.raw(`/google/callback?state=${encodeURIComponent(start.searchParams.get('state'))}&error=admin_policy_enforced`);
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /administrator/);
    // a made-up console session is refused
    assert.equal((await t.api('/api/admin/me', { headers: { 'x-google-session': 'abc.def' } })).status, 401);
  } finally {
    await t.close();
  }
});

test('a teacher who did not allow Classroom access can sign in but cannot import', async () => {
  const t = await boot();
  try {
    const r = await t.signIn('/google/teacher', t.teacherClaims(), { scope: 'openid email profile' });
    const headers = { 'x-google-session': /#google=(.+)$/.exec(r.location)[1] };
    assert.equal((await t.api('/api/admin/me', { headers })).json.google.canImport, false);
    const c = await t.api('/api/admin/google/courses', { headers });
    assert.equal(c.status, 403);
    assert.match(c.json.error, /Classroom boxes/);
  } finally {
    await t.close();
  }
});

test('one teacher cannot take over or sync another teacher’s Google class', async () => {
  const t = await boot();
  try {
    const lee = await t.teacherSession();
    const [p2] = await t.importAll(lee);
    const ng = await t.teacherSession({ sub: 't-200', email: `ng@${SCHOOL}`, name: 'Mr. Ng' });
    const courses = (await t.api('/api/admin/google/courses', { headers: ng })).json.courses;
    assert.equal(courses[0].imported, 'other');
    const grab = await t.api('/api/admin/google/import', { method: 'POST', headers: ng, body: { refs: [courses[0].ref], agree: true } });
    assert.equal(grab.status, 400);
    assert.match(grab.json.error, /another teacher/);
    assert.equal((await t.api(`/api/admin/class/${p2.code}/google-sync`, { method: 'POST', headers: ng })).status, 403);
    assert.equal((await t.api(`/api/admin/class/${p2.code}`, { headers: ng })).status, 403);
  } finally {
    await t.close();
  }
});

test('Google students do not get sign-in codes, and the console hides that button for them', async () => {
  const t = await boot();
  try {
    const headers = await t.teacherSession();
    const [p2] = await t.importAll(headers);
    const s = await t.studentToken('s-1', p2.code);
    assert.equal((await t.api('/api/recovery-code', { method: 'POST', token: s.token })).status, 400);
    const id = (await t.api(`/api/admin/class/${p2.code}`, { headers })).json.students[0].id;
    assert.ok(id);
    const code = await t.api(`/api/admin/class/${p2.code}/student/${id}/sign-in-code`, { method: 'POST', headers });
    assert.equal(code.status, 400, code.text);
    assert.match(code.json.error, /Google/);
    const console = await readFile(new URL('../../web/admin/admin.js', import.meta.url), 'utf8');
    assert.match(console, /!\['lti', 'google'\]\.includes\(state\.data\.kind\) \? h\('button', \{ class: 'ghost small', text: 'New sign-in code'/);
  } finally {
    await t.close();
  }
});
