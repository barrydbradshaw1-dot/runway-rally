// Google sign-in and Google Classroom roster import.
//
// Off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. What it does:
//   Teachers sign in with their school Google account and import a Google Classroom class. The import
//   reads the class name and the list of enrolled students' Google user IDs, nothing else.
//   Students sign in with their school Google account ("openid" only: no name, email or photo) and are
//   let in only if their account is on the imported roster of that class.
//
// Privacy: Google user and course IDs are never stored as they are. Like Brightspace IDs (lti/protect.js),
// only a keyed one-way hash is kept, so the database can match a student to the roster but cannot be
// turned back into a Google ID. No refresh tokens are asked for or stored. A teacher's Google access
// token lives in this server's memory only, for less than an hour, to list and import classes.
// Grades are not sent to Google Classroom in this version.
import { createHash, createHmac, hkdfSync, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { decodeJwt, verifyRs256, JwksCache, LtiError } from '../lti/jwt.js';
import { makeProtector } from '../lti/protect.js';

export const GOOGLE = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
  issuers: ['https://accounts.google.com', 'accounts.google.com'],
  classroom: 'https://classroom.googleapis.com/v1',
};
export const SCOPES = {
  courses: 'https://www.googleapis.com/auth/classroom.courses.readonly',
  rosters: 'https://www.googleapis.com/auth/classroom.rosters.readonly',
};
// what a teacher is asked for, and what a student is asked for
export const TEACHER_SCOPES = ['openid', 'email', 'profile', SCOPES.courses, SCOPES.rosters];
export const STUDENT_SCOPES = ['openid'];
export const MAX_ROSTER = 3000;

export class GoogleError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

// The key for hashing Google IDs must stay the same across restarts, or returning students are not
// recognised. GOOGLE_DATA_KEY (32 random bytes, base64) is best; LTI_DATA_KEY or ADMIN_TOKEN are used
// when it is not set.
function dataKey(env) {
  const raw = env.GOOGLE_DATA_KEY || env.LTI_DATA_KEY;
  if (raw) {
    const k = Buffer.from(raw, 'base64');
    if (k.length < 32) throw new Error('GOOGLE_DATA_KEY should be 32 random bytes in base64 (openssl rand -base64 32)');
    return Buffer.from(hkdfSync('sha256', k, Buffer.alloc(0), 'runway-rally google data', 32));
  }
  if (env.ADMIN_TOKEN) return Buffer.from(hkdfSync('sha256', Buffer.from(env.ADMIN_TOKEN), Buffer.alloc(0), 'runway-rally google data', 32));
  return randomBytes(32);
}

export function loadGoogleConfig(env = process.env) {
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const enabled = Boolean(clientId && clientSecret);
  const baseUrl = (env.GOOGLE_REDIRECT_BASE || env.PUBLIC_URL || (env.DOMAIN ? `https://${env.DOMAIN}` : '')).replace(/\/+$/, '');
  if (enabled) {
    if (!baseUrl) throw new Error('Google config: set DOMAIN (or GOOGLE_REDIRECT_BASE) so the sign-in return address can be built');
    const u = new URL(baseUrl);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname)))) throw new Error('Google config: the return address must use https');
    if (!env.GOOGLE_DATA_KEY && env.NODE_ENV === 'production') console.warn('Google: GOOGLE_DATA_KEY is not set, so Google IDs are hashed with a key made from LTI_DATA_KEY or ADMIN_TOKEN. Changing that value later means students are not recognised.');
  }
  const key = dataKey(env);
  const sessionKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'google teacher session', 32));
  const mac = (s) => createHmac('sha256', sessionKey).update(s).digest();
  return {
    enabled,
    clientId,
    clientSecret,
    redirectUri: `${baseUrl}/google/callback`,
    protect: makeProtector(key),
    signSession(payload, ttlSeconds = 8 * 3600, nowMs = Date.now()) {
      const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(nowMs / 1000) + ttlSeconds })).toString('base64url');
      return `${body}.${mac(body).toString('base64url')}`;
    },
    verifySession(token, nowMs = Date.now()) {
      if (typeof token !== 'string' || token.length > 2000) return null;
      const [body, sig] = token.split('.');
      if (!body || !sig) return null;
      const want = mac(body);
      const got = Buffer.from(sig, 'base64url');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
      try {
        const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        return p.exp > Math.floor(nowMs / 1000) ? p : null;
      } catch {
        return null;
      }
    },
  };
}

const str = (v, max = 2000) => (typeof v === 'string' && v.length <= max ? v : '');
const s256 = (v) => createHash('sha256').update(v).digest('base64url');

// What Google says when a sign-in is refused, in words a teacher or student can act on.
function friendlyError(code) {
  if (code === 'access_denied') return 'Sign-in was cancelled. You can close this page, or go back and try again.';
  if (code === 'admin_policy_enforced' || code === 'access_not_configured' || code === 'org_internal') {
    return "Your school's Google administrator needs to allow Runway Rally before you can sign in with your school account. Ask your teacher or your school's technology office.";
  }
  return 'Google could not sign you in just now. Please try again.';
}

export function createGoogleService({ store, config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const { tag } = config.protect;
  // what is stored instead of a Google ID
  const subTag = (sub) => tag(`gsub|${sub}`); // one Google account (matches the roster)
  const userKey = (classCode, sub) => tag(`guser|${classCode}|${sub}`); // one student record in one class
  const courseTag = (courseId) => tag(`gcourse|${courseId}`);
  const classCodeFor = (courseId) => 'GC-' + courseTag(courseId).slice(0, 8).toUpperCase();
  const jwks = new JwksCache(fetchImpl, { now });
  const states = new Map(); // state -> { kind, nonce, verifier, classCode, exp }. Single container, like LTI.
  const tokens = new Map(); // teacherId -> { token, scopes, exp }. Memory only, never written down.

  const sweep = () => {
    const t = now();
    for (const [k, v] of states) if (v.exp < t) states.delete(k);
    for (const [k, v] of tokens) if (v.exp < t) tokens.delete(k);
  };

  function authUrl({ kind, classCode = null }) {
    if (!config.enabled) throw new GoogleError(404, 'Google sign-in is not set up on this server.');
    sweep();
    if (states.size > 5000) throw new GoogleError(429, 'Too many sign-ins at once. Try again in a minute.');
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    states.set(state, { kind, nonce, verifier, classCode, exp: now() + 10 * 60_000 });
    const u = new URL(GOOGLE.authUrl);
    const q = u.searchParams;
    q.set('client_id', config.clientId);
    q.set('redirect_uri', config.redirectUri);
    q.set('response_type', 'code');
    q.set('scope', (kind === 'teacher' ? TEACHER_SCOPES : STUDENT_SCOPES).join(' '));
    q.set('state', state);
    q.set('nonce', nonce);
    q.set('code_challenge', s256(verifier));
    q.set('code_challenge_method', 'S256');
    q.set('access_type', 'online'); // no refresh token
    q.set('prompt', 'select_account');
    return u.toString();
  }

  // Exchanges the code Google sent back and checks the signed ID token.
  async function finish(params) {
    const state = str(params.state, 200);
    const st = states.get(state);
    states.delete(state); // single use
    if (params.error) throw new GoogleError(403, friendlyError(str(params.error, 100)));
    if (!st || st.exp < now()) throw new GoogleError(400, 'This sign-in expired. Please start again.');
    const code = str(params.code, 2000);
    if (!code) throw new GoogleError(400, 'Google did not send a sign-in code. Please start again.');
    const res = await fetchImpl(GOOGLE.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, grant_type: 'authorization_code', code_verifier: st.verifier }),
    });
    if (!res.ok) throw new GoogleError(502, 'Google could not finish the sign-in. Please start again.');
    const tok = await res.json();
    let decoded;
    try {
      decoded = decodeJwt(tok.id_token);
      const jwk = await jwks.keyFor(GOOGLE.jwksUrl, decoded.header.kid);
      if (!verifyRs256(decoded, jwk)) throw new GoogleError(401, 'The Google sign-in could not be verified.');
    } catch (err) {
      if (err instanceof GoogleError) throw err;
      if (err instanceof LtiError) throw new GoogleError(401, 'The Google sign-in could not be verified.');
      throw err;
    }
    const c = decoded.payload;
    const nowSec = Math.floor(now() / 1000);
    if (!GOOGLE.issuers.includes(c.iss)) throw new GoogleError(401, 'The sign-in did not come from Google.');
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!aud.includes(config.clientId)) throw new GoogleError(401, 'The sign-in was not meant for Runway Rally.');
    if (typeof c.exp !== 'number' || c.exp + 60 < nowSec) throw new GoogleError(401, 'This sign-in expired. Please start again.');
    if (c.nonce !== st.nonce) throw new GoogleError(401, 'The Google sign-in could not be verified.');
    if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) throw new GoogleError(400, 'Google did not say who signed in.');
    const scopes = String(tok.scope || '').split(/\s+/).filter(Boolean);
    return { st, claims: c, accessToken: str(tok.access_token, 4000), expiresIn: Number(tok.expires_in) || 3600, scopes };
  }

  // ---------- teachers ----------
  // The identity of a teacher who signed in. The caller (server.js) decides whether they may be a teacher.
  function teacherIdentity(claims) {
    const email = str(claims.email, 254).toLowerCase();
    if (!email || claims.email_verified !== true) throw new GoogleError(403, 'Google did not confirm an email address for this account.');
    if (!str(claims.hd, 253)) {
      throw new GoogleError(403, 'Please sign in with your school Google account. Personal Gmail accounts cannot be used for the teacher console.');
    }
    const name = str(claims.name, 200).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60);
    return { sub: claims.sub, teacherTag: tag(`gteacher|${claims.sub}`), email, name, domain: str(claims.hd, 253).toLowerCase() };
  }
  function keepToken(teacherId, accessToken, scopes, expiresIn) {
    if (!accessToken) return;
    sweep();
    if (tokens.size > 2000) tokens.delete(tokens.keys().next().value);
    tokens.set(teacherId, { token: accessToken, scopes, exp: now() + Math.min(expiresIn, 3600) * 1000 - 60_000 });
  }
  function tokenFor(teacherId) {
    const t = tokens.get(teacherId);
    if (!t || t.exp < now()) return null;
    return t;
  }
  const canImport = (teacherId) => {
    const t = tokenFor(teacherId);
    return Boolean(t && t.scopes.includes(SCOPES.courses) && t.scopes.includes(SCOPES.rosters));
  };
  function needToken(teacherId) {
    const t = tokenFor(teacherId);
    if (!t) throw new GoogleError(401, 'Sign in with Google again to see your Google Classroom classes');
    if (!t.scopes.includes(SCOPES.courses) || !t.scopes.includes(SCOPES.rosters)) {
      throw new GoogleError(403, 'Runway Rally was not allowed to see your Google Classroom classes and rosters. Sign in with Google again and tick both Classroom boxes');
    }
    return t.token;
  }

  async function classroomGet(token, path, params) {
    const u = new URL(GOOGLE.classroom + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
    const res = await fetchImpl(u, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (res.status === 401) throw new GoogleError(401, 'Your Google sign-in ran out. Sign in with Google again');
    if (res.status === 403) throw new GoogleError(403, 'Google Classroom did not allow this. Your school may need to turn on Classroom access for Runway Rally');
    if (!res.ok) throw new GoogleError(502, `Google Classroom did not answer (${res.status}). Try again in a minute`);
    return res.json();
  }

  // The teacher's active Google Classroom classes. Course IDs stay on the server; the console gets a ref.
  async function listCourses(teacherId) {
    const token = needToken(teacherId);
    const out = [];
    let pageToken = '';
    for (let page = 0; page < 5; page++) {
      // fields= asks Google for only these fields, so nothing else about the class is sent to us
      const body = await classroomGet(token, '/courses', { teacherId: 'me', courseStates: 'ACTIVE', pageSize: 100, pageToken, fields: 'courses(id,name,section),nextPageToken' });
      for (const c of body.courses || []) {
        if (typeof c.id !== 'string' || !c.id) continue;
        out.push({ id: c.id, ref: courseTag(c.id), code: classCodeFor(c.id), name: cleanTitle(c.name, c.section) });
      }
      pageToken = body.nextPageToken || '';
      if (!pageToken) break;
    }
    return out;
  }
  const cleanTitle = (name, section) =>
    [str(name, 300), str(section, 300)].filter(Boolean).join(' · ').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) || 'Google Classroom class';

  // Enrolled students of one course, as hashes only. Teachers and co-teachers are not included.
  async function rosterTags(teacherId, courseId) {
    const token = needToken(teacherId);
    const tags = new Set();
    let pageToken = '';
    for (let page = 0; page < 60; page++) {
      const body = await classroomGet(token, `/courses/${encodeURIComponent(courseId)}/students`, { pageSize: 100, pageToken, fields: 'students(userId),nextPageToken' });
      for (const s of body.students || []) if (typeof s.userId === 'string' && s.userId) tags.add(subTag(s.userId));
      if (tags.size > MAX_ROSTER) throw new GoogleError(400, `that class has more than ${MAX_ROSTER} students, which is more than Runway Rally can import`);
      pageToken = body.nextPageToken || '';
      if (!pageToken) break;
    }
    return [...tags].sort();
  }

  // Finds the course behind one ref from listCourses.
  async function courseByRef(teacherId, ref) {
    const list = await listCourses(teacherId);
    return list.find((c) => c.ref === ref) || null;
  }

  // ---------- students ----------
  // Finds (or makes) the student record for a Google account that is on the class roster.
  async function studentSignIn(claims, classCode, { newStudent, canAddStudent }) {
    const tagOfSub = subTag(claims.sub);
    let cls = null;
    if (classCode) {
      cls = await store.getClass(classCode);
      if (!cls || cls.kind !== 'google') throw new GoogleError(404, 'That class link did not match a Runway Rally class. Ask your teacher for the link again.');
      if (!(cls.googleRoster || []).includes(tagOfSub)) {
        throw new GoogleError(403, "Your Google account isn't on this class's roster in Runway Rally yet. Ask your teacher to sync the class roster, then try again. Make sure you signed in with your school account.");
      }
    } else {
      const hits = (await store.findGoogleClasses(tagOfSub)).filter((c) => c.kind === 'google');
      if (!hits.length) throw new GoogleError(403, "Your Google account isn't on any Runway Rally class yet. Ask your teacher to import your Google Classroom class or sync its roster. Make sure you signed in with your school account.");
      if (hits.length > 1) {
        // more than one class: use the one this student already plays in, if there is exactly one
        const mine = [];
        for (const c of hits) if (await store.getStudentByGoogleKey(userKey(c.code, claims.sub))) mine.push(c);
        if (mine.length !== 1) throw new GoogleError(409, "You're in more than one Runway Rally class. Open the Runway Rally link your teacher posted in Google Classroom.");
        cls = mine[0];
      } else cls = hits[0];
    }
    if (cls.endsOn && cls.endsOn < new Date(now()).toISOString().slice(0, 10)) throw new GoogleError(403, 'That class has ended.');
    const key = userKey(cls.code, claims.sub);
    let student = await store.getStudentByGoogleKey(key);
    const token = randomBytes(24).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    if (!student) {
      if (!(await canAddStudent(cls))) throw new GoogleError(403, 'This class is full and cannot take new students right now. Ask your teacher.');
      student = newStudent({ id: randomUUID(), classCode: cls.code, nickname: `Designer ${randomInt(1000, 10000)}` });
      student.google = { userKey: key, subTag: tagOfSub };
      await store.createStudent(student, hash);
      await store.addEvent(student.id, 'google_first_sign_in');
    } else {
      await store.addToken(student.id, hash);
      await store.addEvent(student.id, 'google_sign_in');
    }
    return { student, token };
  }

  function rosterSummary(cls, students) {
    const roster = new Set(cls?.googleRoster || []);
    const joined = students.filter((s) => s.google?.subTag && roster.has(s.google.subTag)).length;
    return { enrolled: roster.size, launched: joined, notLaunched: Math.max(0, roster.size - joined), syncedAt: cls?.googleSyncedAt || null };
  }

  return {
    enabled: config.enabled,
    authUrl,
    finish,
    teacherIdentity,
    keepToken,
    canImport,
    listCourses,
    courseByRef,
    rosterTags,
    classCodeFor,
    courseTag,
    studentSignIn,
    rosterSummary,
    signSession: config.signSession,
    verifySession: config.verifySession,
    dropToken: (teacherId) => tokens.delete(teacherId),
  };
}
