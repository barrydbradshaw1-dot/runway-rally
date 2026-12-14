// Zero-framework HTTP server: JSON API plus static files for the web client.
import http from 'node:http';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeStore } from './store.js';
import { checkNickname, extraBlocklist } from './nickname.js';
import { mulberry32, THEMES, SKILLS, SKILL_IDS } from './skills.js';
import { recordInterest } from './adaptive.js';
import { loadLtiConfig } from './lti/config.js';
import { createLtiService } from './lti/lti.js';
import { LtiError } from './lti/jwt.js';
import { loadGoogleConfig, createGoogleService, GoogleError } from './google/google.js';
import { homeworkConfig, makePhotoReader, ReadError, cleanImage, draftFromReading, cleanAssignment, assignmentOut, assignmentBrief, MAX_ASSIGNMENTS } from './homework.js';
import {
  ITEMS,
  newStudent,
  publicStudent,
  startCommission,
  startAssignment,
  nextTask,
  publicTask,
  giveHint, exampleFor,
  applyAnswer,
  classSummary,
  normalizeStudent,
  startPlacement,
  placementTask,
  applyPlacementAnswer,
  finishPlacement,
  progressSummary,
  weeklyReport,
  dailyGoal,
  setLook,
} from './logic.js';
import { createProspects, buildPitch } from './prospects.js';
import { publicCoverage, fillWelcome, stateStandards, knownState } from './welcome.js';
import { STATES, STATE_BY_CODE } from './states.js';
import { wrongAnswer, SAMPLE_CLASS_NAME, PLAYTEST_PREFIX, PLAYTEST_KEEP, isSampleClass, buildSampleStudents, newDemoStudent, createPlaytestLinks } from './sample.js';
import { standardsFor, standardsBrief } from './standards.js';
import { cleanWorld, DEFAULT_WORLD, WORLD_IDS } from '../../web/worlds.js';
import { emailConfig, makeMailer, cleanEmail, emailKey, classifyEmail, emails, linkSecret, unsubToken, readUnsubToken, GRADES, PERSONAL_EMAIL_MESSAGE, unknownSchoolMessage, SUPPORT_ROLES, DEFAULT_SUPPORT_EMAIL } from './teacher-signup.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const AREAS = new Set(['jewelry_bench', 'pattern_table', 'runway', 'cards', 'story', 'wardrobe']);

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const CATALOG = {
  items: ITEMS, // skill pieces; reward pieces are listed in web/items.js, which the client loads
  skills: Object.fromEntries(SKILL_IDS.map((id) => [id, SKILLS[id].name])),
  skillInfo: Object.fromEntries(SKILL_IDS.map((id) => [id, { name: SKILLS[id].name, prereq: SKILLS[id].prereq, standard: SKILLS[id].standard, codes: SKILLS[id].codes, grade: SKILLS[id].grade }])),
};

// Recovery codes: 8 characters from an alphabet without look-alikes (0/O, 1/I/L), shown as RR-XXXX-XXXX.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export function newRecoveryCode() {
  let c = '';
  for (let i = 0; i < 8; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `RR-${c.slice(0, 4)}-${c.slice(4)}`;
}
export function normalizeRecoveryCode(raw) {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  let c = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length === 10 && c.startsWith('RR')) c = c.slice(2);
  c = c.replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[2-9A-HJKMNP-Z]{8}$/.test(c) ? c : null;
}

// Class codes made by the server: 8 characters from the same alphabet, shown as ABCD-2345
// (about 850 billion possibilities, and joining is rate limited), so a code cannot be guessed.
export function newClassCode() {
  let c = '';
  for (let i = 0; i < 8; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
export function newTeacherKey() {
  return 'rt_' + randomBytes(24).toString('base64url');
}
const DAY_MS = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const cleanDay = (raw) => (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) ? raw : null);
const cleanName = (raw, max = 60) => (typeof raw === 'string' ? raw.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max) : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// How long data is kept. Defaults match the written schedule in the README ("Data retention").
export function retentionConfig(env = process.env) {
  const days = (name, def) => {
    const v = env[name];
    if (v === undefined || v === '') return def;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : def;
  };
  return {
    answerDays: days('RETENTION_ANSWER_DAYS', 365),
    inactiveDays: days('RETENTION_INACTIVE_DAYS', 730),
    classEndDays: days('RETENTION_CLASS_END_DAYS', 30),
    auditDays: days('RETENTION_AUDIT_DAYS', 1095),
  };
}

// How much one teacher key can hold, so the free teacher accounts can't be stretched to a whole
// school. Only teacher keys are limited: the owner (ADMIN_TOKEN) and Brightspace courses are not.
// 0 turns a limit off. The owner can give one teacher different numbers in the console.
export function teacherLimitConfig(env = process.env) {
  const num = (name, def) => {
    const v = env[name];
    if (v === undefined || v === '') return def;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : def;
  };
  return { maxClasses: num('TEACHER_MAX_CLASSES', 5), maxStudents: num('TEACHER_MAX_STUDENTS', 150) };
}
// What the owner may set for one teacher: a whole number, or null for the server default.
const MAX_LIMIT = 100000;
function cleanLimit(v, label) {
  if (v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v.trim()) : v;
  if (!Number.isInteger(n) || n < 0 || n > MAX_LIMIT) throw new HttpError(400, `${label} should be a whole number from 0 to ${MAX_LIMIT}, or empty for the default`);
  return n;
}

// Nickname filter and real-name check: see nickname.js.
export function cleanNickname(raw, env = process.env) {
  return checkNickname(raw, { extra: extraBlocklist(env) }).nickname ?? null;
}

// The privacy policy a teacher agrees to when making a class. Change it when the policy changes,
// so the console can ask teachers to look again.
export const POLICY_VERSION = '2026-11-30';

export function cleanClassCode(raw) {
  if (typeof raw !== 'string') return null;
  const c = raw.trim().toUpperCase();
  return /^[A-Z0-9-]{3,20}$/.test(c) ? c : null;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createApp({ store = makeStore(), env = process.env, seed, fetchImpl, now, readPhoto, mailer } = {}) {
  const rng = seed === undefined ? () => Math.random() : mulberry32(seed);
  const webDir = resolve(env.WEB_DIR || fileURLToPath(new URL('../../web', import.meta.url)));
  const production = env.NODE_ENV === 'production';
  const adminToken = env.ADMIN_TOKEN || (production ? null : 'dev-admin');
  const trustProxy = env.TRUST_PROXY === '1';
  const ltiConfig = loadLtiConfig(env);
  const lti = createLtiService({ store, config: ltiConfig, fetchImpl, now });
  // Google sign-in and Google Classroom roster import (google/google.js); off until GOOGLE_CLIENT_ID/SECRET are set
  const googleConfig = loadGoogleConfig(env);
  const google = createGoogleService({ store, config: googleConfig, fetchImpl, now });
  const pubBase = (s) => ({ ...publicStudent(s), viaLti: Boolean(s.lti), viaGoogle: Boolean(s.google), ...(s.demo === true ? { demo: true } : {}) });
  const pub = pubBase;
  const clock = () => (now ? now() : Date.now());
  // The browser sends its time zone offset (minutes behind UTC) so days and streaks follow her clock.
  const tzOf = (req) => {
    const n = Number(req.headers['x-tz-offset']);
    return Number.isInteger(n) && Math.abs(n) <= 840 ? n : 0;
  };
  const retention = retentionConfig(env);
  const teacherLimits = teacherLimitConfig(env);
  // A teacher's limits (their own numbers if the owner set them, else the server's) and what they use.
  // A limit of 0 (or null) means no limit.
  const limitsOf = (t) => ({
    maxClasses: t?.maxClasses ?? teacherLimits.maxClasses,
    maxStudents: t?.maxStudents ?? teacherLimits.maxStudents,
  });
  async function teacherUsage(teacher) {
    // the sample class and its made-up students never count toward a teacher's limits
    const mine = (await store.listClasses({ teacherId: teacher.id })).filter((c) => !isSampleClass(c));
    const { maxClasses, maxStudents } = limitsOf(teacher);
    return {
      classes: mine.length,
      students: mine.reduce((n, c) => n + (c.students || 0), 0),
      maxClasses: maxClasses || null,
      maxStudents: maxStudents || null,
    };
  }
  // Teacher sign-up and email (teacher-signup.js). sendMail is null when email is not set up.
  const mail = emailConfig(env);
  const sendMail = mailer !== undefined ? mailer : makeMailer(mail, { fetchImpl: fetchImpl || globalThis.fetch });
  const unsubSecret = linkSecret(env);
  const bulk = { running: false, last: null };
  // support form messages sent today (only this count is kept, never the messages)
  const supportDay = { day: '', n: 0 };
  // Sales targeting data for the owner (see prospects.js and api/tools/build-school-data.mjs).
  const prospects = createProspects(env.PROSPECTS_DATA_DIR ? { dataDir: resolve(env.PROSPECTS_DATA_DIR) } : {});
  // Homework practice: reading a photo of an assignment needs ANTHROPIC_API_KEY (see homework.js).
  const homework = homeworkConfig(env);
  const photoReader = readPhoto || (homework.photos ? makePhotoReader({ apiKey: env.ANTHROPIC_API_KEY, model: homework.model }) : null);
  const photoDay = { day: '', n: 0 };
  const nicknameExtra = extraBlocklist(env);
  const nicknameOf = (raw) => {
    const r = checkNickname(raw, { extra: nicknameExtra });
    if (r.error) throw new HttpError(400, r.error);
    return r.nickname;
  };
  // A teacher (or the owner) confirms, for each class, that their school has approved Runway Rally
  // and that they have read the privacy policy. This is the school's consent for students under 13.
  const authorization = (who) => ({ at: new Date(clock()).toISOString(), by: actorOf(who), policy: POLICY_VERSION });
  // The phone apps load the game from inside the app (origin capacitor://localhost on iPhone,
  // https://localhost on Android) and call this API across origins. Only these origins get CORS
  // headers, and only on /api/. No cookies are involved: students send a bearer token.
  const appOrigins = new Set(
    (env.APP_ORIGINS ?? 'capacitor://localhost,https://localhost')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  );
  // Deletes what the schedule says is too old. 0 days turns a rule off.
  async function runRetention(at = clock()) {
    const before = (d) => (d > 0 ? new Date(at - d * DAY_MS) : null);
    const result = await store.applyRetention({
      answersBefore: before(retention.answerDays),
      inactiveBefore: before(retention.inactiveDays),
      classesEndedBefore: retention.classEndDays >= 0 ? isoDay(at - retention.classEndDays * DAY_MS) : null,
      auditBefore: before(retention.auditDays),
    });
    // A district can ask for its students' data to be kept for less time than the site keeps it.
    // Each rule then uses the district's number of days where it is shorter.
    for (const d of await store.listDistricts()) {
      const keep = keepDaysOf(d);
      if (!keep) continue;
      const codes = (await store.listClasses({ districtId: d.id })).map((c) => c.code);
      if (!codes.length) continue;
      const shorter = (site) => (site > 0 ? Math.min(site, keep) : keep);
      const r = await store.applyRetention({
        answersBefore: before(shorter(retention.answerDays)),
        inactiveBefore: before(shorter(retention.inactiveDays)),
        classesEndedBefore: isoDay(at - (retention.classEndDays >= 0 ? Math.min(retention.classEndDays, keep) : keep) * DAY_MS),
        classCodes: codes,
      });
      for (const [k, n] of Object.entries(r)) result[k] = (result[k] || 0) + n;
      if (Object.values(r).some((n) => n > 0)) await store.addAudit('retention', 'district_retention', { districtId: d.id, keepDays: keep, ...r });
    }
    if (mail.requestKeepDays > 0) result.teacherRequests = await store.deleteTeacherRequestsBefore(new Date(at - mail.requestKeepDays * DAY_MS));
    if (Object.values(result).some((n) => n > 0)) await store.addAudit('retention', 'retention', result);
    return result;
  }

  // ----- sample class and playtest (see sample.js) -----
  // A teacher's sample class is the one with their teacherId; the owner's has no teacher.
  const playtestLinks = createPlaytestLinks({ now: clock, hash: (code) => sha256('playtest:' + code) });
  async function sampleClassOf(who) {
    const mineOnly = who.role === 'teacher' ? { teacherId: who.teacherId } : {};
    return (await store.listClasses(mineOnly)).find((c) => isSampleClass(c) && !c.publicDemo && (who.role === 'teacher' ? c.teacherId === who.teacherId : !c.teacherId)) || null;
  }
  // The welcome page's "Watch a playtest": its own made-up class that belongs to nobody, never a real one.
  // Nobody can join it (joinOpen false), and it holds only the newest few playtest bots.
  const PUBLIC_DEMO_KEEP = 20;
  const publicDemoOn = env.PUBLIC_PLAYTEST !== '0';
  let publicDemoCode = null;
  let publicDemoMaking = null; // two visitors at once still share one class
  function ensurePublicDemoClass() {
    publicDemoMaking ||= findOrMakePublicDemoClass().finally(() => (publicDemoMaking = null));
    return publicDemoMaking;
  }
  async function findOrMakePublicDemoClass() {
    if (publicDemoCode) {
      const c = await store.getClass(publicDemoCode);
      if (c && c.publicDemo) return c;
    }
    let cls = (await store.listClasses({})).find((c) => isSampleClass(c) && c.publicDemo && !c.teacherId) || null;
    const data = { kind: 'sample', sample: true, publicDemo: true, name: 'Welcome page playtests (made-up students)', joinOpen: false, createdAt: new Date(clock()).toISOString() };
    for (let i = 0; i < 5 && !cls; i++) cls = await store.createClass(newClassCode(), data);
    if (!cls) throw new HttpError(500, 'could not start a playtest, try again');
    publicDemoCode = cls.code;
    return cls;
  }
  const publicDemoAll = { n: 0, reset: 0 };
  // Makes the caller's sample class if they have none. reset: the made-up students start over.
  async function ensureSampleClass(who, { reset = false } = {}) {
    if (who.role === 'lti') throw new HttpError(403, 'the sample class is for teacher accounts. Open the console with your teacher key to use it');
    const had = await sampleClassOf(who);
    if (had && !reset) return { cls: had, made: false };
    if (had) await store.deleteClass(had.code);
    const data = { kind: 'sample', sample: true, name: SAMPLE_CLASS_NAME, joinOpen: false, createdAt: new Date(clock()).toISOString(), ...(who.role === 'teacher' ? { teacherId: who.teacherId } : {}) };
    let cls = null;
    if (had) cls = await store.createClass(had.code, { ...data, createdAt: had.createdAt || data.createdAt });
    for (let i = 0; i < 5 && !cls; i++) cls = await store.createClass(newClassCode(), data);
    if (!cls) throw new HttpError(500, 'could not make a class code, try again');
    const students = buildSampleStudents(cls.code, { rng, now: clock() });
    // each made-up student gets a sign-in token nobody holds, so no one can sign in as them
    for (const st of students) await store.createStudent(st, sha256('sample:' + randomBytes(24).toString('base64url')));
    await store.addAudit(actorOf(who), had ? 'sample_class_reset' : 'sample_class', { classCode: cls.code, students: students.length });
    return { cls: { ...cls, students: students.length }, made: true };
  }
  // A playtest bot is told the answer (and a wrong one to try first), so it can play on screen like a student.
  // Only made-up students: a real student's problem never carries its answer.
  const peek = (student, task, out) =>
    student.demo === true && task?.answerText !== undefined ? { ...out, demo: { answer: String(task.answerText), wrong: wrongAnswer(task) } } : out;

  async function issueRecoveryCode(student) {
    const code = newRecoveryCode();
    await store.setKey(student.id, 'recovery', sha256('recovery:' + normalizeRecoveryCode(code)));
    return code;
  }

  // --- tiny in-memory rate limiter (per client IP) ---
  const hits = new Map();
  function limited(ip, max, windowMs = 60_000) {
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || now > h.reset) {
      hits.set(ip, { n: 1, reset: now + windowMs });
      return false;
    }
    h.n += 1;
    return h.n > max;
  }
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }, 60_000);
  sweep.unref();

  // --- per-student lock so two quick taps cannot race a read-modify-write ---
  const locks = new Map();
  async function withLock(id, fn) {
    const prev = locks.get(id) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    locks.set(id, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(id) === next) locks.delete(id);
    }
  }

  const clientIp = (req) =>
    (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';

  async function readJson(req, limit = 10_000) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > limit) throw new HttpError(413, 'request too large');
      chunks.push(c);
    }
    if (!size) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpError(400, 'invalid JSON');
    }
  }

  function send(res, status, body, headers = {}) {
    const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
    const payload = isObj ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'content-type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    });
    res.end(payload);
  }

  async function auth(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{20,64})$/.exec(req.headers.authorization || '');
    if (!m) throw new HttpError(401, 'sign in first');
    const student = await store.getStudentByTokenHash(sha256(m[1]));
    if (!student) throw new HttpError(401, 'session not found');
    return student;
  }

  // Who is using the teacher console:
  //   { role: 'owner' }                       ADMIN_TOKEN: the server owner, sees every class
  //   { role: 'teacher', teacherId, name }    a teacher's own key: only the classes they created
  //   { role: 'lti', classCode, title }       a Brightspace instructor: only that course
  async function requireTeacher(req) {
    // a teacher who signed in with Google: a signed session naming their teacher account
    const gs = req.headers['x-google-session'];
    if (gs) {
      const p = google.verifySession(String(gs));
      if (!p || p.kind !== 'gteacher' || !p.teacherId) throw new HttpError(401, 'your Google sign-in expired, sign in with Google again');
      const t = await store.getTeacher(p.teacherId);
      if (!t) throw new HttpError(403, 'forbidden');
      return { role: 'teacher', teacherId: t.id, name: t.name, maxClasses: t.maxClasses ?? null, maxStudents: t.maxStudents ?? null, viaGoogle: true };
    }
    const sess = req.headers['x-lti-session'];
    if (sess) {
      const p = ltiConfig.verifySession(String(sess));
      if (!p || p.kind !== 'teacher' || !p.classCode) throw new HttpError(401, 'your session expired, open Runway Rally from your course again');
      return { role: 'lti', classCode: p.classCode, title: p.title };
    }
    const raw = String(req.headers['x-admin-token'] || '');
    if (/^rt_[A-Za-z0-9_-]{32}$/.test(raw)) {
      const t = await store.getTeacherByKeyHash(sha256('teacher:' + raw));
      if (!t) throw new HttpError(403, 'forbidden');
      return { role: 'teacher', teacherId: t.id, name: t.name, maxClasses: t.maxClasses ?? null, maxStudents: t.maxStudents ?? null };
    }
    if (!adminToken) throw new HttpError(503, 'admin access is not configured');
    const given = Buffer.from(raw);
    const want = Buffer.from(adminToken);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new HttpError(403, 'forbidden');
    return { role: 'owner' };
  }
  function requireOwner(who) {
    if (who.role !== 'owner') throw new HttpError(403, 'only the server owner can do that');
  }
  async function canManage(who, code) {
    if (who.role === 'owner') return true;
    if (who.role === 'lti') return who.classCode === code;
    const c = await store.getClass(code);
    return Boolean(c && c.teacherId === who.teacherId);
  }
  const actorOf = (who) => (who.role === 'teacher' ? `teacher:${who.teacherId}` : who.role === 'lti' ? `lti:${who.classCode}` : 'owner');
  const classOut = (c) => ({
    code: c.code,
    name: c.name || c.contextTitle || null,
    kind: c.kind || (c.code.startsWith('LTI-') ? 'lti' : 'manual'),
    teacherId: c.teacherId || null,
    endsOn: c.endsOn || null,
    joinOpen: c.joinOpen !== false,
    spanish: c.spanish === true,
    familyLinks: c.familyLinks !== false,
    selfDelete: c.selfDelete !== false,
    world: cleanWorld(c.world) || DEFAULT_WORLD,
    districtId: c.districtId || null,
    rosterSyncedAt: c.googleSyncedAt || null,
    authorizedAt: c.authorization?.at || null,
    authorizedPolicy: c.authorization?.policy || null,
    createdAt: c.createdAt || null,
    students: c.students ?? null,
    sample: isSampleClass(c),
  });

  // What a class lets its students and teacher do. Family progress links and "Delete my data" are on
  // unless the class's teacher or its district turned them off. A district's choice applies to all its
  // classes, and so do its photo reading switch and its language.
  async function allowFor(cls) {
    const district = cls?.districtId ? await store.getDistrict(cls.districtId) : null;
    return {
      familyLinks: cls?.familyLinks !== false && district?.familyLinks !== false,
      selfDelete: cls?.selfDelete !== false && district?.selfDelete !== false,
      photos: district?.photos !== false,
      spanishFirst: district?.language === 'es',
      // the game world new students start in (each student can switch; see web/worlds.js)
      world: cleanWorld(cls?.world) || DEFAULT_WORLD,
      // whose standard codes to show: the district's state wins; otherwise the state the teacher picked for the class
      standardsState: district?.state || cleanStateCode(cls?.standardsState) || null,
      standardsFrom: district?.state ? 'district' : cleanStateCode(cls?.standardsState) ? 'class' : null,
      district: district
        ? {
            id: district.id,
            name: district.name,
            state: district.state || null,
            familyLinks: district.familyLinks !== false,
            selfDelete: district.selfDelete !== false,
            photos: district.photos !== false,
            language: district.language === 'es' ? 'es' : 'en',
            keepDays: keepDaysOf(district),
          }
        : null,
    };
  }
  const cleanStateCode = (v) => (typeof v === 'string' && STATE_BY_CODE[v.toUpperCase()] ? v.toUpperCase() : null);
  const allowForStudent = async (s) => allowFor(s?.classCode ? await store.getClass(s.classCode) : null);
  // the codes shown beside each skill: the district's state's, or Georgia's when it has none
  const standardsOf = (allow) => standardsFor(allow?.standardsState || null);
  const skillInfoFor = (std) => Object.fromEntries(Object.entries(CATALOG.skillInfo).map(([id, x]) => [id, { ...x, standard: std.skills[id].standard, codes: std.skills[id].codes, grade: std.skills[id].grade }]));
  // Spanish first for one student: the teacher's own choice for that student when they made one,
  // otherwise on when the teacher turned it on before or the student's district is Spanish first.
  const spanishFirstFor = (s, allow) => (s.spanishFirstSet ? s.spanishFirst === true : s.spanishFirst === true || allow?.spanishFirst === true);
  const withSpanishFirst = (list, allow) => list.map((s) => ({ ...s, spanishFirst: spanishFirstFor(s, allow) }));
  const keepDaysOf = (d) => (Number.isInteger(d?.keepDays) && d.keepDays > 0 ? d.keepDays : null);
  const districtOut = (d) => ({
    id: d.id,
    name: d.name,
    state: d.state || null,
    ncesId: d.ncesId || null,
    familyLinks: d.familyLinks !== false,
    selfDelete: d.selfDelete !== false,
    photos: d.photos !== false,
    language: d.language === 'es' ? 'es' : 'en',
    keepDays: keepDaysOf(d),
    standards: d.state ? standardsBrief(standardsFor(d.state)) : null,
    createdAt: d.createdAt || null,
    classes: d.classes ?? null,
    students: d.students ?? null,
  });
  async function cleanDistrictId(raw) {
    if (raw === null || raw === '') return null;
    if (typeof raw !== 'string' || !UUID.test(raw) || !(await store.getDistrict(raw))) throw new HttpError(400, 'unknown district');
    return raw;
  }
  // A district a teacher picked from a state's NCES list, kept as { id, name }. null clears it.
  async function cleanNcesDistrict(stateCode, raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const id = String(typeof raw === 'object' ? raw.id : raw);
    if (!/^\d{5,12}$/.test(id)) throw new HttpError(400, "district should be the district's NCES number");
    const found = ((await prospects.state(stateCode))?.districts || []).find((d) => String(d.id) === id);
    if (!found) throw new HttpError(400, `that district is not on ${STATE_BY_CODE[stateCode].name}'s list`);
    return { id, name: found.name };
  }
  // A school a teacher picked from her district's NCES list, kept as { id, name }. null clears it.
  async function cleanNcesSchool(stateCode, districtId, raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    if (!districtId) throw new HttpError(400, 'pick a district first');
    const id = String(typeof raw === 'object' ? raw.id : raw);
    if (!/^\d{8,14}$/.test(id)) throw new HttpError(400, "school should be the school's NCES number");
    const found = ((await prospects.state(stateCode))?.schools || []).find((x) => String(x.id) === id && String(x.district) === String(districtId));
    if (!found) throw new HttpError(400, 'that school is not on the district\'s list');
    return { id, name: found.name };
  }
  // What the owner may set on a district. Anything left out stays as it is.
  const MAX_KEEP_DAYS = 3650;
  function cleanDistrictSettings(body) {
    const patch = {};
    for (const k of ['familyLinks', 'selfDelete', 'photos']) {
      if (body[k] === undefined) continue;
      if (typeof body[k] !== 'boolean') throw new HttpError(400, `${k} should be true or false`);
      patch[k] = body[k];
    }
    if (body.language !== undefined) {
      if (body.language !== 'en' && body.language !== 'es') throw new HttpError(400, "language should be 'en' or 'es'");
      patch.language = body.language;
    }
    if (body.keepDays !== undefined) {
      const n = body.keepDays === '' ? null : body.keepDays;
      if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= MAX_KEEP_DAYS)) throw new HttpError(400, `keepDays should be a whole number of days from 1 to ${MAX_KEEP_DAYS}, or null to follow the site's schedule`);
      patch.keepDays = n;
    }
    if (body.state !== undefined) {
      const st = body.state === null || body.state === '' ? null : String(body.state).toUpperCase();
      if (st !== null && !STATE_BY_CODE[st]) throw new HttpError(400, 'unknown state');
      patch.state = st;
    }
    if (body.ncesId !== undefined) {
      const id = body.ncesId === null || body.ncesId === '' ? null : String(body.ncesId);
      if (id !== null && !/^\d{5,12}$/.test(id)) throw new HttpError(400, 'ncesId should be the district\'s NCES number');
      patch.ncesId = id;
    }
    return patch;
  }
  // The class has the Spanish help ("Ver en español") turned on. Off unless a teacher turns it on.
  // (or its district is Spanish first, which turns the help on for all its classes)
  async function spanishOn(student) {
    if (!student.classCode) return false;
    const c = await store.getClass(student.classCode);
    return c?.spanish === true || (await allowFor(c)).spanishFirst;
  }

  // The teacher's assignments that students can play right now (titles only, no problems).
  async function liveAssignments(student) {
    if (!student.classCode) return [];
    const c = await store.getClass(student.classCode);
    return (c?.assignments || []).filter((a) => a.live === true).map(assignmentBrief);
  }

  async function taskFor(student) {
    if (!student.commission || !student.currentTaskId) return null;
    const task = await store.getTask(student.currentTaskId);
    return task && !task.answered ? task : null;
  }

  // ---------------- teacher sign-up and email helpers ----------------
  const iso = (ms) => new Date(ms).toISOString();
  const reqHash = (token) => sha256('treq:' + token);
  const linkFor = (mode, token) => `${mail.publicUrl}/teachers/#${mode}=${token}`;
  // Sends one email. Fails with a message a person can act on, never with the provider's details.
  async function deliver(to, message) {
    if (!sendMail) throw new HttpError(503, "email isn't set up on the server yet, so nothing can be sent");
    try {
      await sendMail({ to, ...message });
    } catch (err) {
      console.error('email failed:', err.message);
      throw new HttpError(502, "we couldn't send the email just now. Please try again in a few minutes");
    }
  }
  const requestOut = (r) => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    school: r.school || null,
    grade: r.grade || null,
    email: r.email,
    emailKind: r.emailKind || null,
    why: r.why || null,
    status: r.status,
    auto: r.auto === true,
    mailOff: r.mailOff === true,
    createdAt: r.createdAt,
    confirmedAt: r.confirmedAt || null,
    decidedAt: r.decidedAt || null,
  });
  // Makes the teacher and emails them their key. The key is never shown on screen or kept.
  async function giveKey(r, actor) {
    if (await store.getTeacherByEmail(emailKey(r.email))) throw new HttpError(409, 'a teacher with that email already has a key. They can get a new one from the lost-key form');
    const key = newTeacherKey();
    const teacher = { id: randomUUID(), name: r.name, email: r.email, school: r.school || null, keyHash: sha256('teacher:' + key) };
    await store.createTeacher(teacher);
    const { maxClasses, maxStudents } = limitsOf({});
    try {
      await deliver(r.email, emails.welcome(mail, { name: r.name, key, maxClasses, maxStudents }));
    } catch (err) {
      await store.deleteTeacher(teacher.id);
      throw err;
    }
    await store.addAudit(actor, 'add_teacher', { teacherId: teacher.id, via: actor === 'owner' ? 'approved_request' : r.emailKind === 'school' ? 'school_email' : 'other_email' });
    return teacher;
  }
  // Emails a link that gives the teacher a new key (the old one keeps working until they use it).
  async function startRekey(teacher) {
    const token = randomBytes(32).toString('base64url');
    const r = {
      id: randomUUID(),
      kind: 'rekey',
      name: teacher.name,
      email: teacher.email,
      teacherId: teacher.id,
      status: 'unconfirmed',
      tokenHash: reqHash(token),
      tokenExpires: iso(clock() + mail.linkHours * 3_600_000),
      createdAt: iso(clock()),
    };
    await store.createTeacherRequest(r);
    await deliver(teacher.email, emails.rekeyLink(mail, { name: teacher.name, link: linkFor('newkey', token), hours: mail.linkHours }));
  }
  const tooMany = async (email) => (await store.countTeacherRequests(emailKey(email), iso(clock() - DAY_MS))) >= 3;
  const cleanText = (raw, max) => (typeof raw === 'string' ? raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');
  function updateDraft(body) {
    const subject = cleanText(body.subject, 150).replace(/\s+/g, ' ');
    const text = cleanText(body.body, 20_000);
    if (!subject) throw new HttpError(400, 'write a subject');
    if (!text) throw new HttpError(400, 'write the message');
    return { subject, body: text };
  }
  const unsubUrl = (teacherId) => `${mail.publicUrl}/teachers/#unsub=${unsubToken(unsubSecret, teacherId)}`;
  async function emailStatus() {
    const all = await store.listTeachers();
    const subscribed = (await store.listMailableTeachers()).length;
    const history = (await store.listAudit(500)).filter((a) => a.action === 'email_update').slice(0, 10);
    return {
      on: Boolean(sendMail),
      provider: mail.provider,
      from: sendMail ? mail.from : null,
      ownerEmail: mail.ownerEmail,
      supportEmail: mail.supportEmail,
      businessAddress: mail.businessAddress,
      autoApprove: mail.autoApprove,
      signupOpen: mail.signupOpen,
      teachers: all.length,
      withEmail: all.filter((t) => t.email).length,
      subscribed,
      running: bulk.running,
      last: bulk.last,
      history: history.map((a) => ({ at: a.at, ...a.detail })),
    };
  }
  async function sendToAll(draft, recipients) {
    bulk.running = true;
    let sent = 0;
    let failed = 0;
    for (const t of recipients) {
      try {
        await sendMail({ to: t.email, ...emails.update(mail, { ...draft, name: t.name, unsubscribeUrl: unsubUrl(t.id) }) });
        sent++;
      } catch (err) {
        failed++;
        console.error('update email failed:', err.message);
      }
      if (mail.sendGapMs) await new Promise((r) => setTimeout(r, mail.sendGapMs));
    }
    bulk.running = false;
    bulk.last = { at: iso(clock()), recipients: recipients.length, sent, failed };
    await store.addAudit('owner', 'email_update', { recipients: recipients.length, sent, failed });
  }

  // ---------------- API routes ----------------
  async function api(req, res, url) {
    const { method } = req;
    const path = url.pathname;

    // ----- teacher sign-up (public): ask for a key, confirm the email, get the key by email -----
    if (method === 'POST' && (path === '/api/teacher-requests' || path === '/api/teacher-requests/lost')) {
      if (path === '/api/teacher-requests' && !mail.signupOpen) throw new HttpError(503, 'Teacher sign-up is closed right now. Please email us instead');
      if (limited('signup:' + clientIp(req), 5, 10 * 60_000)) throw new HttpError(429, 'too many requests from here. Try again in a few minutes');
      const body = await readJson(req);
      const done = () => send(res, 202, { ok: true, emailOn: Boolean(sendMail) });
      // a hidden field people never see: bots that fill it in get a normal answer and nothing happens
      if (body.website) return done();
      const email = cleanEmail(body.email);
      if (!email) throw new HttpError(400, 'enter your email address, like name@school.org');
      const cls = classifyEmail(email, mail);
      if (path === '/api/teacher-requests/lost') {
        // the same answer whether or not the email has an account, so the form can't be used to find teachers
        const teacher = await store.getTeacherByEmail(emailKey(email));
        if (teacher && sendMail && !(await tooMany(email))) await startRekey(teacher);
        return done();
      }
      // keys go to school addresses only: Gmail and other personal email is refused here, with a reason
      if (cls.kind === 'personal') throw new HttpError(400, PERSONAL_EMAIL_MESSAGE);
      if (cls.kind === 'other' && mail.schoolListOnly) throw new HttpError(400, unknownSchoolMessage(mail));
      const name = cleanName(body.name);
      const school = cleanName(body.school, 100);
      const grade = GRADES.includes(String(body.grade)) ? String(body.grade) : null;
      if (name.length < 2) throw new HttpError(400, 'enter your name');
      if (school.length < 2) throw new HttpError(400, 'enter your school');
      if (!grade) throw new HttpError(400, 'pick the grade you teach');
      if (body.iAmTeacher !== true) throw new HttpError(400, 'tick the box to confirm you teach or work at a school');
      if (!(Number(body.elapsedMs) >= 3000)) throw new HttpError(400, 'that was very fast. Check the form, then press Send again');
      if (cls.kind === 'blocked' || (await tooMany(email))) return done();
      const existing = await store.getTeacherByEmail(emailKey(email));
      if (existing) {
        if (sendMail) await startRekey(existing);
        return done();
      }
      const token = randomBytes(32).toString('base64url');
      const r = {
        id: randomUUID(),
        kind: 'signup',
        name,
        school,
        grade,
        email,
        emailKind: cls.kind,
        why: cls.why,
        status: 'unconfirmed',
        tokenHash: reqHash(token),
        tokenExpires: iso(clock() + mail.linkHours * 3_600_000),
        createdAt: iso(clock()),
        mailOff: !sendMail,
      };
      await store.createTeacherRequest(r);
      if (sendMail) {
        try {
          await deliver(email, emails.confirm(mail, { name, link: linkFor('confirm', token), hours: mail.linkHours }));
        } catch (err) {
          await store.updateTeacherRequest(r.id, { mailOff: true });
          throw err;
        }
      }
      return done();
    }

    if (method === 'POST' && path === '/api/teacher-requests/confirm') {
      if (limited('confirm:' + clientIp(req), 20, 10 * 60_000)) throw new HttpError(429, 'too many tries. Wait a few minutes');
      const body = await readJson(req);
      const gone = () => new HttpError(410, 'That link has expired or was already used. You can ask again from the teacher sign-up page');
      if (typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) throw gone();
      const found = await store.getTeacherRequestByToken(reqHash(body.token));
      if (!found || found.status !== 'unconfirmed' || Date.parse(found.tokenExpires) < clock()) throw gone();
      return withLock('treq:' + found.id, async () => {
        const r = await store.getTeacherRequest(found.id);
        if (r.status !== 'unconfirmed') throw gone();
        const at = iso(clock());
        if (r.kind === 'rekey') {
          const t = await store.getTeacher(r.teacherId);
          if (!t || emailKey(t.email) !== emailKey(r.email)) {
            await store.updateTeacherRequest(r.id, { status: 'done', tokenHash: null, decidedAt: at });
            throw gone();
          }
          const key = newTeacherKey();
          await deliver(r.email, emails.newKey(mail, { name: t.name, key }));
          await store.setTeacherKey(t.id, sha256('teacher:' + key));
          await store.updateTeacherRequest(r.id, { status: 'done', tokenHash: null, confirmedAt: at, decidedAt: at });
          await store.addAudit(`teacher:${t.id}`, 'new_teacher_key', { teacherId: t.id, via: 'email' });
          return send(res, 200, { result: 'new-key' });
        }
        if (await store.getTeacherByEmail(emailKey(r.email))) {
          await store.updateTeacherRequest(r.id, { status: 'done', tokenHash: null, confirmedAt: at, decidedAt: at });
          return send(res, 200, { result: 'exists' });
        }
        // school addresses always; other domains (often a district's own) too unless TEACHER_AUTO_APPROVE_ALL=0
        if (mail.autoApprove && (r.emailKind === 'school' || (r.emailKind === 'other' && mail.autoApproveAll))) {
          const teacher = await giveKey(r, 'signup');
          await store.updateTeacherRequest(r.id, { status: 'approved', auto: true, teacherId: teacher.id, tokenHash: null, confirmedAt: at, decidedAt: at });
          // a heads-up for keys that went to an address we couldn't tell was a school's; it doesn't hold anything up
          if (r.emailKind !== 'school' && mail.ownerEmail) await deliver(mail.ownerEmail, emails.newTeacherNotice(mail, { name: r.name, school: r.school, email: r.email })).catch(() => {});
          return send(res, 200, { result: 'key-sent' });
        }
        await store.updateTeacherRequest(r.id, { status: 'review', tokenHash: null, confirmedAt: at });
        // these two are courtesy notes: a failure doesn't undo the confirmation
        await deliver(r.email, emails.review(mail, { name: r.name })).catch(() => {});
        if (mail.ownerEmail) await deliver(mail.ownerEmail, emails.ownerNotice(mail, { name: r.name, school: r.school, email: r.email, why: r.why })).catch(() => {});
        return send(res, 200, { result: 'review' });
      });
    }

    // Stop update emails. Mail apps call this straight from the List-Unsubscribe header (one click),
    // and the link in each email opens /teachers/ which calls it.
    if (path === '/api/teacher-email/unsubscribe') {
      const fromQuery = url.searchParams.get('t');
      if (method === 'GET') {
        res.writeHead(303, { location: `/teachers/#unsub=${encodeURIComponent(fromQuery || '')}`, 'cache-control': 'no-store' });
        return res.end();
      }
      if (method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (limited('unsub:' + clientIp(req), 30)) throw new HttpError(429, 'too many tries, wait a minute');
      const token = fromQuery || (await readJson(req)).token;
      const id = readUnsubToken(unsubSecret, token);
      if (!id) throw new HttpError(400, "that unsubscribe link isn't right. Reply to any of our emails and we'll take you off");
      if (await store.setTeacherUpdates(id, false)) await store.addAudit(`teacher:${id}`, 'email_unsubscribe', {});
      return send(res, 200, { ok: true });
    }

    // ----- the welcome page's picker and coverage counts (public NCES directory facts only) -----
    //   GET /api/public/coverage                         states, districts, schools and skills covered
    //   GET /api/public/states/GA                        one state's districts and what its classes see
    //   GET /api/public/states/GA/districts/ID/schools   one district's schools
    //   POST /api/public/playtest                        a made-up student in the welcome page's own demo
    //                                                    class, and a one-time link where it plays (/#demo=...)
    if (path === '/api/public/playtest') {
      if (method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (!publicDemoOn) throw new HttpError(404, 'playtests from the welcome page are turned off');
      if (limited('public-playtest:' + clientIp(req), 5, 10 * 60_000)) throw new HttpError(429, 'that is a lot of playtests. Wait a few minutes and try again');
      const now = clock();
      if (now > publicDemoAll.reset) Object.assign(publicDemoAll, { n: 0, reset: now + 60_000 });
      if (++publicDemoAll.n > 30) throw new HttpError(429, 'lots of people are watching playtests right now. Try again in a minute');
      const cls = await ensurePublicDemoClass();
      const kids = (await store.listClass(cls.code)).filter((x) => x.demo === true);
      kids.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      for (const old of kids.slice(0, Math.max(0, kids.length - (PUBLIC_DEMO_KEEP - 1)))) await store.deleteStudent(cls.code, old.id);
      const bot = newDemoStudent({ classCode: cls.code, nickname: 'Demo student', rng, look: false }); // designs its look on screen, like the teacher playtest
      bot.playtest = true;
      await store.createStudent(bot, sha256('sample:' + randomBytes(24).toString('base64url')));
      const code = randomBytes(24).toString('base64url');
      playtestLinks.add(code, bot.id);
      return send(res, 201, { url: `/#demo=${code}` });
    }
    if (path.startsWith('/api/public/')) {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed');
      if (limited('public:' + clientIp(req), 60)) throw new HttpError(429, 'too many requests, wait a minute');
      const cache = { 'cache-control': 'public, max-age=3600' };
      if (path === '/api/public/coverage') {
        const { list, ...cov } = await publicCoverage(prospects);
        return send(res, 200, { ...cov, statesList: list }, cache);
      }
      const ms = /^\/api\/public\/states\/([A-Za-z]{2})$/.exec(path);
      const md = /^\/api\/public\/states\/([A-Za-z]{2})\/districts\/(\d{5,12})\/schools$/.exec(path);
      const code = (ms || md)?.[1]?.toUpperCase();
      if (!code) throw new HttpError(404, 'not found');
      if (!knownState(code)) throw new HttpError(404, 'unknown state');
      const st = await prospects.state(code);
      if (ms) {
        const districts = (st?.districts || []).map((d) => ({ id: String(d.id), name: d.name, city: d.city || null })).sort((a, b) => a.name.localeCompare(b.name));
        return send(res, 200, { state: code, stateName: STATE_BY_CODE[code].name, standards: stateStandards(code), districts }, cache);
      }
      const district = (st?.districts || []).find((d) => String(d.id) === md[2]);
      if (!district) throw new HttpError(404, 'unknown district');
      const schools = (st.schools || [])
        .filter((x) => String(x.district) === md[2])
        .map((x) => ({ id: String(x.id), name: x.name, city: x.city || null, grades: x.grades || null, middle: Boolean(x.middle) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return send(res, 200, { state: code, district: { id: String(district.id), name: district.name }, schools }, cache);
    }

    // ----- support form (public): emails SUPPORT_EMAIL with the sender as reply-to, and keeps nothing -----
    if (path === '/api/support') {
      if (method === 'GET') return send(res, 200, { formOn: Boolean(sendMail), email: mail.supportEmail, roles: SUPPORT_ROLES });
      if (method !== 'POST') throw new HttpError(405, 'method not allowed');
      const writeUs = `Please email ${mail.supportEmail} instead`;
      if (!sendMail) throw new HttpError(503, `The support form isn't working right now. ${writeUs}`);
      if (limited('support:' + clientIp(req), 5, 10 * 60_000)) throw new HttpError(429, `too many messages from here. Try again in a few minutes, or email ${mail.supportEmail}`);
      const body = await readJson(req, 20_000);
      const done = () => send(res, 202, { ok: true });
      // the hidden field people never see: bots that fill it in get a normal answer and nothing is sent
      if (body.website) return done();
      const name = cleanName(body.name);
      const email = cleanEmail(body.email);
      const role = Object.hasOwn(SUPPORT_ROLES, String(body.role)) ? String(body.role) : null;
      const message = typeof body.message === 'string' ? body.message.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
      if (name.length < 2) throw new HttpError(400, 'enter your name');
      if (!email) throw new HttpError(400, 'enter your email address so we can write back');
      if (!role) throw new HttpError(400, 'pick who you are');
      if (message.length < 10) throw new HttpError(400, 'write a little more about what you need');
      if (message.length > 4000) throw new HttpError(400, 'that message is too long. Please keep it under 4,000 characters');
      if (!(Number(body.elapsedMs) >= 3000)) throw new HttpError(400, 'that was very fast. Check the form, then press Send again');
      const today = isoDay(clock());
      if (supportDay.day !== today) Object.assign(supportDay, { day: today, n: 0 });
      if (mail.supportDailyLimit > 0 && supportDay.n >= mail.supportDailyLimit) throw new HttpError(429, `The support form is busy today. ${writeUs}`);
      supportDay.n += 1;
      try {
        await sendMail({ to: mail.supportEmail, replyTo: email, ...emails.support(mail, { name, email, role, message }) });
      } catch (err) {
        supportDay.n -= 1;
        console.error('support email failed:', err.message);
        throw new HttpError(502, `We couldn't send your message just now. ${writeUs}`);
      }
      return done();
    }

    // A playtest tab trades its one-time link for the bot's sign-in (the tab keeps it in memory only).
    if (method === 'POST' && path === '/api/playtest/claim') {
      if (limited('playtest:' + clientIp(req), 20)) throw new HttpError(429, 'too many tries, wait a minute');
      const body = await readJson(req);
      const code = typeof body.code === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(body.code) ? body.code : null;
      const id = code ? playtestLinks.take(code) : null;
      const bot = id ? await store.getStudent(id) : null;
      if (!bot || bot.demo !== true) throw new HttpError(404, 'this playtest link has expired or was already used. Start a new playtest from the teacher console');
      const token = randomBytes(24).toString('base64url');
      await store.addToken(bot.id, sha256(token));
      await store.addEvent(bot.id, 'session_start', { playtest: true });
      const cls = await store.getClass(bot.classCode);
      return send(res, 200, { token, nickname: bot.nickname, sample: Boolean(cls && isSampleClass(cls)), className: cls ? classOut(cls).name : null });
    }

    if (method === 'POST' && path === '/api/session') {
      const body = await readJson(req);
      const classCode = cleanClassCode(body.classCode);
      if (!classCode) throw new HttpError(400, 'enter the class code from your teacher');
      const nickname = nicknameOf(body.nickname);
      // only classes a teacher created can be joined, and wrong guesses are limited
      if (limited('join:' + clientIp(req), 20)) throw new HttpError(429, 'too many tries, wait a minute');
      const cls = await store.getClass(classCode);
      if (!cls || cls.kind !== 'manual') throw new HttpError(404, 'that class code did not match a class. Check it with your teacher');
      if (cls.endsOn && cls.endsOn < isoDay(clock())) throw new HttpError(403, 'that class has ended');
      if (cls.joinOpen === false) throw new HttpError(403, 'that class is not taking new students. Ask your teacher');
      // a teacher key holds a limited number of students across all its classes
      if (cls.teacherId) {
        const teacher = await store.getTeacher(cls.teacherId);
        if (teacher) {
          const use = await teacherUsage(teacher);
          if (use.maxStudents && use.students >= use.maxStudents) {
            throw new HttpError(403, 'this class is full and cannot take new students right now. Ask your teacher');
          }
        }
      }
      // the same nickname twice would quietly start that student over and give the teacher two rows with one name
      const sameName = (a) => String(a || '').trim().toLowerCase() === nickname.trim().toLowerCase();
      if ((await store.listClass(classCode)).some((s) => sameName(s.nickname))) {
        throw new HttpError(
          409,
          `Someone in this class already uses the nickname ${nickname}. If that is you, tap "Played before? Use your sign-in code" below. Lost your code? Your teacher can give you a new one. Otherwise, pick a different nickname`,
        );
      }
      const token = randomBytes(24).toString('base64url');
      const student = newStudent({ id: randomUUID(), classCode, nickname });
      await store.createStudent(student, sha256(token));
      const recoveryCode = await issueRecoveryCode(student);
      await store.addEvent(student.id, 'session_start');
      return send(res, 201, { token, recoveryCode, student: { ...pub(student), spanishFirst: spanishFirstFor(student, await allowForStudent(student)) } });
    }

    // Sign back in on a new device (or after clearing the browser) with the recovery code.
    if (method === 'POST' && path === '/api/session/recover') {
      if (limited('recover:' + clientIp(req), 10)) throw new HttpError(429, 'too many tries, wait a minute');
      const body = await readJson(req);
      const code = normalizeRecoveryCode(body.code);
      if (!code) throw new HttpError(400, 'that code does not look right. It looks like RR-ABCD-2345');
      const found = await store.getStudentByKey('recovery', sha256('recovery:' + code));
      if (!found) throw new HttpError(404, 'that code did not match anyone. Check it and try again');
      const student = normalizeStudent(found);
      const token = randomBytes(24).toString('base64url');
      await store.addToken(student.id, sha256(token));
      await store.addEvent(student.id, 'session_recover');
      return send(res, 200, { token, student: { ...pub(student), spanishFirst: spanishFirstFor(student, await allowForStudent(student)) } });
    }

    // Family progress page: read-only, opened with a private link the student's family keeps.
    if (method === 'GET' && path === '/api/progress') {
      if (limited('progress:' + clientIp(req), 60)) throw new HttpError(429, 'too many tries, wait a minute');
      const key = String(req.headers['x-progress-key'] || '');
      if (!/^[A-Za-z0-9_-]{32,64}$/.test(key)) throw new HttpError(401, 'this progress link is not valid');
      const found = await store.getStudentByKey('progress', sha256('progress:' + key));
      if (!found) throw new HttpError(404, 'this progress link was replaced or is not valid. Ask for a new one');
      const allow = await allowForStudent(found);
      if (!allow.familyLinks) throw new HttpError(403, "this student's school has turned off family progress links. Ask the teacher how the student is doing");
      return send(res, 200, progressSummary(found, { now: clock(), tz: tzOf(req), standards: standardsOf(allow) }));
    }

    // ----- homework practice: the teacher's own assignments (see homework.js) -----
    //   POST   /api/admin/class/CODE/homework/read         read a photo of a blank assignment (nothing is kept)
    //   POST   /api/admin/class/CODE/assignments           save a new assignment
    //   PUT    /api/admin/class/CODE/assignments/ID        replace one
    //   PATCH  /api/admin/class/CODE/assignments/ID        { live } shows or hides it for students
    //   DELETE /api/admin/class/CODE/assignments/ID
    {
      const m = /^\/api\/admin\/class\/([^/]+)\/(homework\/read|assignments)(?:\/([0-9a-f-]{36}))?$/.exec(path);
      if (m) {
        if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
        const who = await requireTeacher(req);
        const code = cleanClassCode(decodeURIComponent(m[1]));
        if (!code) throw new HttpError(400, 'bad class code');
        if (!(await canManage(who, code))) throw new HttpError(403, 'forbidden');
        if (!(await store.getClass(code))) throw new HttpError(404, 'class not found');

        if (m[2] === 'homework/read') {
          if (method !== 'POST' || m[3]) throw new HttpError(404, 'not found');
          const allow = await allowFor(await store.getClass(code));
          if (!allow.photos) throw new HttpError(403, `${allow.district?.name || 'Your district'} has turned off photo reading. You can still type the problems in.`);
          if (!photoReader) throw new HttpError(503, 'Reading photos is turned off on this server. You can still type the problems in.');
          // The photo stays in memory for this one request. It is never saved or logged.
          const img = cleanImage(await readJson(req, 7_500_000));
          if (img.error) throw new HttpError(400, img.error);
          if (limited('photo:' + actorOf(who), 20, 10 * 60_000)) throw new HttpError(429, 'That is a lot of photos at once. Wait a few minutes and try again.');
          const today = isoDay(clock());
          if (photoDay.day !== today) Object.assign(photoDay, { day: today, n: 0 });
          if (photoDay.n >= homework.dailyLimit) throw new HttpError(429, 'Photo reading has reached its limit for today. You can still type the problems in.');
          photoDay.n += 1;
          let reading;
          try {
            reading = await photoReader(img);
          } catch (err) {
            if (err instanceof ReadError) throw new HttpError(422, err.message);
            console.error('photo reading failed', err?.status ?? '', err?.name ?? '');
            throw new HttpError(502, 'The photo could not be read right now. Try again in a minute, or type the problems in.');
          }
          const draft = draftFromReading(reading);
          await store.addAudit(actorOf(who), 'read_homework_photo', { classCode: code, problems: draft.problems.length });
          return send(res, 200, draft);
        }

        return withLock('class:' + code, async () => {
          const cls = await store.getClass(code);
          const list = Array.isArray(cls.assignments) ? cls.assignments : [];
          const at = new Date(clock()).toISOString();
          if (!m[3]) {
            if (method !== 'POST') throw new HttpError(405, 'method not allowed');
            if (list.length >= MAX_ASSIGNMENTS) throw new HttpError(409, `A class can have up to ${MAX_ASSIGNMENTS} assignments. Delete an old one first.`);
            const r = cleanAssignment(await readJson(req, 200_000));
            if (r.error) throw new HttpError(400, r.error);
            const a = { id: randomUUID(), ...r.assignment, createdAt: at, updatedAt: at };
            await store.upsertClass(code, { assignments: [a, ...list] });
            await store.addAudit(actorOf(who), 'add_assignment', { classCode: code, problems: a.problems.length });
            return send(res, 201, { assignment: assignmentOut(a) });
          }
          const k = list.findIndex((a) => a.id === m[3]);
          if (k < 0) throw new HttpError(404, 'that assignment was not found');
          if (method === 'DELETE') {
            await store.upsertClass(code, { assignments: list.filter((_, j) => j !== k) });
            await store.addAudit(actorOf(who), 'delete_assignment', { classCode: code });
            return send(res, 200, { deleted: true });
          }
          if (method === 'PATCH') {
            const body = await readJson(req);
            if (typeof body.live !== 'boolean') throw new HttpError(400, 'live should be true or false');
            const a = { ...list[k], live: body.live, updatedAt: at };
            await store.upsertClass(code, { assignments: list.map((x, j) => (j === k ? a : x)) });
            return send(res, 200, { assignment: assignmentOut(a) });
          }
          if (method === 'PUT') {
            const r = cleanAssignment(await readJson(req, 200_000));
            if (r.error) throw new HttpError(400, r.error);
            const a = { ...list[k], ...r.assignment, updatedAt: at };
            await store.upsertClass(code, { assignments: list.map((x, j) => (j === k ? a : x)) });
            await store.addAudit(actorOf(who), 'edit_assignment', { classCode: code, problems: a.problems.length });
            return send(res, 200, { assignment: assignmentOut(a) });
          }
          throw new HttpError(405, 'method not allowed');
        });
      }
    }

    // ----- Google Classroom: a teacher who signed in with Google imports classes and syncs rosters -----
    //   GET  /api/google/info                      is Google sign-in on (public, for the sign-in buttons)
    //   GET  /api/admin/google/courses             the teacher's active Google Classroom classes
    //   POST /api/admin/google/import  { refs, agree, endsOn? }   makes (or re-syncs) a class for each
    //   POST /api/admin/class/CODE/google-sync     reads the class roster from Google again
    if (method === 'GET' && path === '/api/google/info') return send(res, 200, { enabled: google.enabled });
    if (path === '/api/admin/google/courses' || path === '/api/admin/google/import' || /^\/api\/admin\/class\/[^/]+\/google-sync$/.test(path)) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      if (!google.enabled) throw new HttpError(404, 'Google sign-in is not set up on this server');
      if (who.role !== 'teacher') throw new HttpError(403, 'sign in with your school Google account to bring in Google Classroom classes');
      try {
        if (method === 'GET' && path === '/api/admin/google/courses') {
          const list = await google.listCourses(who.teacherId);
          const courses = [];
          for (const c of list) {
            const existing = await store.getClass(c.code);
            courses.push({ ref: c.ref, name: c.name, code: c.code, imported: existing ? (existing.teacherId === who.teacherId ? 'yours' : 'other') : null });
          }
          return send(res, 200, { courses });
        }
        if (method === 'POST' && path === '/api/admin/google/import') {
          const body = await readJson(req);
          const refs = Array.isArray(body.refs) ? [...new Set(body.refs.filter((r) => typeof r === 'string' && /^[0-9a-f]{64}$/.test(r)))] : [];
          if (!refs.length) throw new HttpError(400, 'pick at least one Google Classroom class');
          if (refs.length > 10) throw new HttpError(400, 'bring in at most 10 classes at a time');
          if (body.agree !== true) throw new HttpError(400, 'tick the box to confirm your school has approved Runway Rally and you have read the privacy policy');
          const endsOn = body.endsOn ? cleanDay(body.endsOn) : null;
          if (body.endsOn && !endsOn) throw new HttpError(400, 'the end date should look like 2027-06-01');
          const list = await google.listCourses(who.teacherId);
          const teacher = await store.getTeacher(who.teacherId);
          const use = await teacherUsage({ id: who.teacherId, ...who });
          let classCount = use.classes;
          const done = [];
          const problems = [];
          for (const ref of refs) {
            const course = list.find((c) => c.ref === ref);
            if (!course) {
              problems.push('one class was not in your active Google Classroom classes');
              continue;
            }
            const existing = await store.getClass(course.code);
            if (existing && existing.teacherId !== who.teacherId) {
              problems.push(`${course.name} was already brought in by another teacher`);
              continue;
            }
            if (!existing && use.maxClasses && classCount >= use.maxClasses) {
              problems.push(`${course.name}: you already have ${classCount} of ${use.maxClasses} classes. Delete a class you no longer use to make room`);
              continue;
            }
            const googleRoster = await google.rosterTags(who.teacherId, course.id);
            const synced = { googleRoster, googleSyncedAt: new Date(clock()).toISOString() };
            let saved;
            if (existing) saved = await store.upsertClass(course.code, synced);
            else {
              saved = await store.createClass(course.code, {
                kind: 'google',
                name: course.name,
                courseTag: course.ref,
                endsOn,
                joinOpen: true,
                authorization: authorization(who),
                createdAt: new Date(clock()).toISOString(),
                teacherId: who.teacherId,
                ...(teacher?.districtId ? { districtId: teacher.districtId } : {}),
                ...synced,
              });
              if (!saved) {
                problems.push(`${course.name} could not be saved, try again`);
                continue;
              }
              classCount++;
            }
            await store.addAudit(actorOf(who), existing ? 'google_sync' : 'google_import', { classCode: course.code, students: googleRoster.length });
            done.push({ ...classOut(saved), rosterSize: googleRoster.length });
          }
          return send(res, done.length ? 200 : 400, { classes: done, problems, ...(done.length ? {} : { error: problems.join('. ') || 'nothing was brought in' }) });
        }
        if (method === 'POST') {
          const code = cleanClassCode(decodeURIComponent(path.split('/')[4]));
          if (!code) throw new HttpError(400, 'bad class code');
          const cls = await store.getClass(code);
          if (!cls || cls.kind !== 'google') throw new HttpError(404, 'that is not a Google Classroom class');
          if (cls.teacherId !== who.teacherId) throw new HttpError(403, 'only the teacher who brought in this class can sync its roster');
          const list = await google.listCourses(who.teacherId);
          const course = list.find((c) => c.ref === cls.courseTag);
          if (!course) throw new HttpError(404, "this class isn't in your active Google Classroom classes any more, so its roster can't be read");
          const googleRoster = await google.rosterTags(who.teacherId, course.id);
          await store.upsertClass(code, { googleRoster, googleSyncedAt: new Date(clock()).toISOString() });
          await store.addAudit(actorOf(who), 'google_sync', { classCode: code, students: googleRoster.length });
          return send(res, 200, { roster: google.rosterSummary({ googleRoster, googleSyncedAt: new Date(clock()).toISOString() }, await store.listClass(code)) });
        }
        throw new HttpError(405, 'method not allowed');
      } catch (err) {
        if (err instanceof GoogleError) throw new HttpError(err.status, err.message);
        throw err;
      }
    }

    if (method === 'GET' && path.startsWith('/api/admin/class/')) {
      // tighter limit than the general one so the admin token cannot be guessed quickly
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      const rest = path.slice('/api/admin/class/'.length).split('/');
      const code = cleanClassCode(decodeURIComponent(rest[0]));
      if (!code) throw new HttpError(400, 'bad class code');
      if (!(await canManage(who, code))) throw new HttpError(403, 'forbidden');
      // Everything kept about one student, for a school's or family's request to see it (FERPA).
      if (rest.length === 4 && rest[1] === 'student' && UUID.test(rest[2]) && rest[3] === 'export') {
        const s = await store.getStudent(rest[2]);
        if (!s || s.classCode !== code) throw new HttpError(404, 'that student is not in this class');
        const [tasks, events] = await Promise.all([store.listTasks(s.id), store.listEvents(s.id)]);
        await store.addAudit(actorOf(who), 'export_student', { classCode: code, students: 1 });
        const day = isoDay(clock());
        return send(
          res,
          200,
          {
            about: 'Everything Runway Rally keeps about this student. Sign-in tokens, the recovery code and the family link are stored only as one-way hashes, so they are not included.',
            exportedAt: new Date(clock()).toISOString(),
            classCode: code,
            student: s,
            problems: tasks,
            activity: events,
          },
          { 'content-disposition': `attachment; filename="runway-rally-${code}-${String(s.nickname || 'student').replace(/[^A-Za-z0-9_-]/g, '_')}-${day}.json"` },
        );
      }
      // Weekly progress reports for families, one student or the whole class. Built from what is
      // already kept; the teacher prints them or saves them as a PDF. Nothing is emailed or stored.
      if ((rest.length === 4 && rest[1] === 'student' && UUID.test(rest[2]) && rest[3] === 'report') || (rest.length === 2 && rest[1] === 'reports')) {
        const one = rest.length === 4;
        let list;
        if (one) {
          const s = await store.getStudent(rest[2]);
          if (!s || s.classCode !== code) throw new HttpError(404, 'that student is not in this class');
          list = [s];
        } else list = await store.listClass(code);
        const cls = await store.getClass(code);
        const allow = await allowFor(cls);
        await store.addAudit(actorOf(who), 'weekly_report', { classCode: code, students: list.length });
        const at = { now: clock(), tz: tzOf(req), standards: standardsOf(allow) };
        return send(res, 200, {
          classCode: code,
          title: cls?.contextTitle || cls?.name || null,
          spanish: cls?.spanish === true || allow.spanishFirst,
          reports: withSpanishFirst(list, allow).map((s) => weeklyReport(s, at)).sort((a, b) => a.nickname.localeCompare(b.nickname)),
        });
      }
      if (rest.length !== 1) throw new HttpError(404, 'not found');
      const list = await store.listClass(code);
      const cls = await store.getClass(code);
      const allow = await allowFor(cls);
      const std = standardsOf(allow);
      const out = {
        classCode: code,
        title: cls?.contextTitle || cls?.name || null,
        endsOn: cls?.endsOn || null,
        joinOpen: cls ? cls.joinOpen !== false : false,
        // the district's Spanish first turns Spanish help on for every class in it
        spanish: cls?.spanish === true || allow.spanishFirst,
        familyLinks: cls?.familyLinks !== false,
        selfDelete: cls?.selfDelete !== false,
        world: allow.world,
        allow,
        authorizedAt: cls?.authorization?.at || null,
        authorizedPolicy: cls?.authorization?.policy || null,
        policyVersion: POLICY_VERSION,
        kind: cls ? classOut(cls).kind : 'unregistered',
        sample: isSampleClass(cls),
        skills: CATALOG.skills,
        skillInfo: skillInfoFor(std),
        standards: standardsBrief(std),
        // the state and district picker in the class's Manage panel
        standardsChoice: {
          state: cleanStateCode(cls?.standardsState),
          district: cls?.standardsDistrict || null,
          school: cls?.standardsSchool || null,
          from: allow.standardsFrom,
          states: STATES.map((x) => ({ code: x.code, name: x.name })),
        },
        students: classSummary(withSpanishFirst(list, allow), { now: clock(), tz: tzOf(req) }),
        assignments: (cls?.assignments || []).map(assignmentOut),
        // photos: reading a photo works for this class; offBy: the district that turned it off
        homework: { photos: Boolean(photoReader) && allow.photos, offBy: allow.photos ? null : allow.district?.name || null },
      };
      if (lti.hasRoster(cls)) out.roster = await lti.rosterSummary(code, list);
      if (cls?.kind === 'google') {
        out.roster = google.rosterSummary(cls, list);
        out.google = {
          // the link the teacher posts in Google Classroom; students open it and sign in with Google
          studentLink: `${mail.publicUrl}/google/student?class=${encodeURIComponent(code)}`,
          canSync: who.role === 'teacher' && cls.teacherId === who.teacherId,
          signedIn: who.role === 'teacher' && google.canImport(who.teacherId),
        };
      }
      return send(res, 200, out);
    }

    // ----- a new sign-in code for a student who lost theirs (the old code stops working) -----
    if (method === 'POST' && /^\/api\/admin\/class\/[^/]+\/student\/[0-9a-f-]{36}\/sign-in-code$/.test(path)) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      const rest = path.slice('/api/admin/class/'.length).split('/');
      const code = cleanClassCode(decodeURIComponent(rest[0]));
      if (!code) throw new HttpError(400, 'bad class code');
      if (!(await canManage(who, code))) throw new HttpError(403, 'forbidden');
      if (!UUID.test(rest[2])) throw new HttpError(404, 'not found');
      const s = await store.getStudent(rest[2]);
      if (!s || s.classCode !== code) throw new HttpError(404, 'that student is not in this class');
      if (s.demo) throw new HttpError(400, 'this is a made-up student in your sample class, so it has no sign-in code');
      if (s.lti) throw new HttpError(400, 'Brightspace students sign in through Brightspace and do not need a code');
      if (s.google) throw new HttpError(400, 'this student signs in with their school Google account and does not need a code');
      const recoveryCode = await issueRecoveryCode(s);
      await store.addEvent(s.id, 'recovery_code_new', { by: 'teacher' });
      await store.addAudit(actorOf(who), 'new_sign_in_code', { classCode: code, students: 1 });
      return send(res, 200, { nickname: s.nickname, recoveryCode });
    }

    // ----- deleting student data (a school's deletion request; Georgia asks for it within 45 days) -----
    if (method === 'DELETE' && path.startsWith('/api/admin/class/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      const rest = path.slice('/api/admin/class/'.length).split('/');
      const code = cleanClassCode(decodeURIComponent(rest[0]));
      if (!code) throw new HttpError(400, 'bad class code');
      if (!(await canManage(who, code))) throw new HttpError(403, 'forbidden');
      if (rest.length === 3 && rest[1] === 'student' && UUID.test(rest[2])) {
        const n = await store.deleteStudent(code, rest[2]);
        if (!n) throw new HttpError(404, 'that student is not in this class');
        await store.addAudit(actorOf(who), 'delete_student', { classCode: code, students: 1 });
        return send(res, 200, { deleted: 1 });
      }
      if (rest.length !== 1) throw new HttpError(404, 'not found');
      const body = await readJson(req);
      if (cleanClassCode(body.confirm) !== code) throw new HttpError(400, 'type the class code to confirm');
      const n = await store.deleteClass(code);
      await store.addAudit(actorOf(who), 'delete_class', { classCode: code, students: n });
      return send(res, 200, { deleted: n });
    }

    if (method === 'PATCH' && path.startsWith('/api/admin/class/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      const rest = path.slice('/api/admin/class/'.length).split('/');
      const code = cleanClassCode(decodeURIComponent(rest[0]));
      if (!code) throw new HttpError(400, 'bad class code');
      if (!(await canManage(who, code))) throw new HttpError(403, 'forbidden');
      // a teacher renames a student whose nickname is unkind or is a real name,
      // or sets Spanish to show first for an English learner (no tap needed on the student's side)
      if (rest.length === 3 && rest[1] === 'student' && UUID.test(rest[2])) {
        const body = await readJson(req);
        const rename = body.nickname !== undefined;
        const setEs = body.spanishFirst !== undefined;
        if (!rename && !setEs) throw new HttpError(400, 'nothing to change');
        if (setEs && typeof body.spanishFirst !== 'boolean') throw new HttpError(400, 'spanishFirst should be true or false');
        const nickname = rename ? nicknameOf(body.nickname) : null;
        const saved = await withLock(rest[2], async () => {
          const s = await store.getStudent(rest[2]);
          if (!s || s.classCode !== code) return null;
          if (rename) s.nickname = nickname;
          if (setEs) (s.spanishFirst = body.spanishFirst), (s.spanishFirstSet = true);
          await store.saveStudent(s);
          return s;
        });
        if (!saved) throw new HttpError(404, 'that student is not in this class');
        if (rename) await store.addAudit(actorOf(who), 'rename_student', { classCode: code, students: 1 });
        if (setEs) await store.addAudit(actorOf(who), 'spanish_first', { classCode: code, students: 1, on: body.spanishFirst });
        return send(res, 200, { nickname: saved.nickname, spanishFirst: saved.spanishFirst === true });
      }
      if (rest.length !== 1) throw new HttpError(404, 'not found');
      const cls = await store.getClass(code);
      if (!cls) throw new HttpError(404, 'class not found');
      const body = await readJson(req);
      const patch = {};
      if (body.joinOpen !== undefined) {
        if (typeof body.joinOpen !== 'boolean') throw new HttpError(400, 'joinOpen should be true or false');
        patch.joinOpen = body.joinOpen;
      }
      if (body.spanish !== undefined) {
        if (typeof body.spanish !== 'boolean') throw new HttpError(400, 'spanish should be true or false');
        patch.spanish = body.spanish;
      }
      for (const k of ['familyLinks', 'selfDelete']) {
        if (body[k] === undefined) continue;
        if (typeof body[k] !== 'boolean') throw new HttpError(400, `${k} should be true or false`);
        patch[k] = body[k];
      }
      if (body.world !== undefined) {
        if (!cleanWorld(body.world)) throw new HttpError(400, `world should be one of ${WORLD_IDS.join(', ')}`);
        patch.world = body.world;
      }
      if (isSampleClass(cls) && ((body.districtId !== undefined && body.districtId !== null) || (body.teacherId !== undefined && who.role === 'owner'))) {
        throw new HttpError(400, 'a sample class has only made-up students, so it stays out of districts and with the teacher who made it');
      }
      if (body.districtId !== undefined) {
        requireOwner(who);
        patch.districtId = await cleanDistrictId(body.districtId);
      }
      // the teacher's own state and district for this class, for the standard codes shown (a district the owner set wins)
      if (body.standardsState !== undefined) {
        const st = body.standardsState === null || body.standardsState === '' ? null : cleanStateCode(body.standardsState);
        if (body.standardsState && !st) throw new HttpError(400, 'unknown state');
        patch.standardsState = st;
        patch.standardsDistrict = st ? await cleanNcesDistrict(st, body.standardsDistrict) : null;
        patch.standardsSchool = st ? await cleanNcesSchool(st, patch.standardsDistrict?.id, body.standardsSchool) : null;
      } else if (body.standardsDistrict !== undefined) {
        const st = cleanStateCode(cls.standardsState);
        if (!st) throw new HttpError(400, 'pick a state first');
        patch.standardsDistrict = await cleanNcesDistrict(st, body.standardsDistrict);
        patch.standardsSchool = await cleanNcesSchool(st, patch.standardsDistrict?.id, body.standardsSchool);
      } else if (body.standardsSchool !== undefined) {
        const st = cleanStateCode(cls.standardsState);
        if (!st) throw new HttpError(400, 'pick a state first');
        patch.standardsSchool = await cleanNcesSchool(st, cls.standardsDistrict?.id, body.standardsSchool);
      }
      if (body.agree === true) patch.authorization = authorization(who);
      if (body.name !== undefined) patch.name = cleanName(body.name) || cls.name;
      if (body.endsOn !== undefined) {
        if (body.endsOn !== null && !cleanDay(body.endsOn)) throw new HttpError(400, 'the end date should look like 2027-06-01');
        patch.endsOn = body.endsOn;
      }
      if (who.role === 'owner' && body.teacherId !== undefined) patch.teacherId = body.teacherId && UUID.test(body.teacherId) ? body.teacherId : null;
      const saved = await store.upsertClass(code, patch);
      if ('standardsState' in patch || 'standardsDistrict' in patch || 'standardsSchool' in patch) {
        const district = 'standardsDistrict' in patch ? patch.standardsDistrict : cls.standardsDistrict;
        await store.addAudit(actorOf(who), 'class_standards', { classCode: code, state: patch.standardsState ?? cls.standardsState ?? null, ncesId: district?.id ?? null, schoolId: patch.standardsSchool?.id ?? null });
      }
      for (const k of ['familyLinks', 'selfDelete', 'districtId']) {
        if (k in patch) await store.addAudit(actorOf(who), k === 'districtId' ? 'class_district' : `class_${k}`, { classCode: code, ...(k === 'districtId' ? { districtId: patch[k] } : { on: patch[k] }) });
      }
      return send(res, 200, { class: classOut(saved) });
    }

    if (method === 'GET' && path === '/api/admin/me') {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      const common = { retention, policyVersion: POLICY_VERSION };
      if (who.role === 'owner') return send(res, 200, { kind: 'owner', ...common });
      if (who.role === 'teacher') {
        const t = await store.getTeacher(who.teacherId);
        return send(res, 200, {
          kind: 'teacher',
          name: who.name,
          email: t?.email || null,
          updates: Boolean(t?.email) && !t?.updatesOff,
          usage: await teacherUsage({ id: who.teacherId, ...who }),
          google: { on: google.enabled, linked: Boolean(t?.google), canImport: google.canImport(who.teacherId) },
          ...common,
        });
      }
      return send(res, 200, { kind: 'lti', classCode: who.classCode, title: who.title, ...common });
    }

    // a teacher turns update emails on or off for themselves
    if (method === 'PATCH' && path === '/api/admin/me') {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      if (who.role !== 'teacher') throw new HttpError(403, 'only a teacher account has email settings');
      const body = await readJson(req);
      if (typeof body.updates !== 'boolean') throw new HttpError(400, 'updates should be true or false');
      await store.setTeacherUpdates(who.teacherId, body.updates);
      await store.addAudit(`teacher:${who.teacherId}`, body.updates ? 'email_subscribe' : 'email_unsubscribe', {});
      return send(res, 200, { updates: body.updates });
    }

    // ----- classes: a teacher creates a class and gets a code that cannot be guessed -----
    if (path === '/api/admin/classes') {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      if (method === 'GET') {
        if (who.role === 'lti') {
          const c = await store.getClass(who.classCode);
          return send(res, 200, { classes: c ? [classOut({ ...c, students: (await store.listClass(c.code)).length })] : [] });
        }
        let list = await store.listClasses(who.role === 'owner' ? { includeUnregistered: true } : { teacherId: who.teacherId });
        // each teacher's sample class is made up, so the owner sees only their own
        // the welcome page's playtest class is made up too, and belongs to nobody
        if (who.role === 'owner') list = list.filter((c) => !(isSampleClass(c) && (c.teacherId || c.publicDemo)));
        const usage = who.role === 'teacher' ? await teacherUsage({ id: who.teacherId, ...who }) : undefined;
        return send(res, 200, { classes: list.map(classOut), ...(usage ? { usage } : {}) });
      }
      if (method === 'POST') {
        if (who.role === 'lti') throw new HttpError(403, 'Brightspace courses get their class automatically');
        const body = await readJson(req);
        const name = cleanName(body.name);
        if (!name) throw new HttpError(400, 'give the class a name, like Period 3 Math');
        if (body.agree !== true) throw new HttpError(400, 'tick the box to confirm your school has approved Runway Rally and you have read the privacy policy');
        const endsOn = body.endsOn ? cleanDay(body.endsOn) : null;
        if (body.endsOn && !endsOn) throw new HttpError(400, 'the end date should look like 2027-06-01');
        if (who.role === 'teacher') {
          const use = await teacherUsage({ id: who.teacherId, ...who });
          if (use.maxClasses && use.classes >= use.maxClasses) {
            throw new HttpError(
              403,
              `you already have ${use.classes} of ${use.maxClasses} classes, the most your teacher account can have. Delete a class you no longer use to make room, or ask Runway Rally for more`,
            );
          }
        }
        let teacherId = who.role === 'teacher' ? who.teacherId : null;
        if (who.role === 'owner' && body.teacherId) {
          if (!UUID.test(body.teacherId)) throw new HttpError(400, 'unknown teacher');
          teacherId = body.teacherId;
        }
        // a class goes into the district the owner picks, or else its teacher's district
        let districtId = who.role === 'owner' && body.districtId ? await cleanDistrictId(body.districtId) : null;
        if (!districtId && teacherId) districtId = (await store.getTeacher(teacherId))?.districtId || null;
        // a teacher's new class starts with the state and district they picked for their newest class
        let pickedStandards = null;
        if (!districtId && teacherId) {
          const mine = (await store.listClasses({ teacherId })).filter((c) => cleanStateCode(c.standardsState));
          mine.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
          if (mine[0]) pickedStandards = { standardsState: cleanStateCode(mine[0].standardsState), standardsDistrict: mine[0].standardsDistrict || null, standardsSchool: mine[0].standardsSchool || null };
        }
        const data = { kind: 'manual', name, endsOn, joinOpen: true, authorization: authorization(who), createdAt: new Date(clock()).toISOString(), ...(teacherId ? { teacherId } : {}), ...(districtId ? { districtId } : {}), ...(pickedStandards || {}) };
        // the owner may register a code students already use (classes made before teacher logins)
        if (who.role === 'owner' && body.code) {
          const code = cleanClassCode(body.code);
          if (!code || code.startsWith('LTI-')) throw new HttpError(400, 'bad class code');
          const made = await store.createClass(code, data);
          if (!made) throw new HttpError(409, 'that class code is already registered');
          return send(res, 201, { class: classOut(made) });
        }
        for (let i = 0; i < 5; i++) {
          const made = await store.createClass(newClassCode(), data);
          if (made) return send(res, 201, { class: classOut(made) });
        }
        throw new HttpError(500, 'could not make a class code, try again');
      }
      throw new HttpError(405, 'method not allowed');
    }

    // ----- sample class and playtest -----
    //   POST /api/admin/sample-class            { reset? }  the caller's sample class (made if missing)
    //   POST /api/admin/sample-class/playtest  { classCode? }  a new playtest bot, and a one-time link that opens
    //                                                      the game where it plays by itself (/#playtest=...);
    //                                                      in the sample class, or one of the caller's own classes
    if (method === 'POST' && (path === '/api/admin/sample-class' || path === '/api/admin/sample-class/playtest')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      const body = await readJson(req);
      if (path === '/api/admin/sample-class') {
        const { cls, made } = await ensureSampleClass(who, { reset: body.reset === true });
        return send(res, made ? 201 : 200, { class: classOut(cls), made });
      }
      // { classCode } runs it in one of the caller's own classes (a class they made here); none = the sample class
      let cls;
      const wanted = body.classCode === undefined || body.classCode === null || body.classCode === '' ? null : cleanClassCode(String(body.classCode));
      if (body.classCode && !wanted) throw new HttpError(400, 'bad class code');
      if (wanted) {
        if (!(await canManage(who, wanted))) throw new HttpError(403, 'forbidden');
        cls = await store.getClass(wanted);
        if (!cls) throw new HttpError(404, 'no such class');
        const kind = classOut(cls).kind;
        if (kind !== 'manual' && kind !== 'sample') throw new HttpError(400, 'a playtest can run in the sample class or in a class you made here');
      } else {
        ({ cls } = await ensureSampleClass(who));
      }
      const sample = isSampleClass(cls);
      const kids = (await store.listClass(cls.code)).filter((x) => x.demo === true && x.playtest === true && String(x.nickname || '').startsWith(PLAYTEST_PREFIX));
      const numberOf = (x) => Number(/(\d+)$/.exec(x.nickname)?.[1] || 0);
      kids.sort((a, b) => numberOf(a) - numberOf(b));
      // keep the newest few bots in the sample class, so a teacher can look at what they did without the class
      // filling up; a real class keeps only one, so it never crowds the real students
      const keep = sample ? PLAYTEST_KEEP - 1 : 0;
      for (const old of kids.slice(0, Math.max(0, kids.length - keep))) await store.deleteStudent(cls.code, old.id);
      const n = kids.length ? numberOf(kids[kids.length - 1]) + 1 : 1;
      // ready to play at once: a look, a world and the skills check put off, so the first tap starts a job
      const bot = newDemoStudent({ classCode: cls.code, nickname: `${PLAYTEST_PREFIX} ${n}`, rng });
      bot.playtest = true;
      bot.world = cleanWorld(cls.world) || DEFAULT_WORLD;
      bot.placement = { status: 'skipped', results: {}, misses: {}, asked: 0, taskId: null };
      await store.createStudent(bot, sha256('sample:' + randomBytes(24).toString('base64url')));
      const code = randomBytes(24).toString('base64url');
      playtestLinks.add(code, bot.id);
      await store.addAudit(actorOf(who), 'playtest_start', { classCode: cls.code, students: 1, sample });
      return send(res, 201, { classCode: cls.code, className: classOut(cls).name, sample, nickname: bot.nickname, url: `/#playtest=${code}` });
    }

    // ----- one district's schools, for a teacher's school dropdown (public NCES data) -----
    {
      const m = /^\/api\/admin\/district-choices\/([A-Za-z]{2})\/(\d{5,12})\/schools$/.exec(path);
      if (m && method === 'GET') {
        if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
        await requireTeacher(req);
        const code = m[1].toUpperCase();
        if (!STATE_BY_CODE[code]) throw new HttpError(404, 'unknown state');
        const st = await prospects.state(code);
        const district = (st?.districts || []).find((d) => String(d.id) === m[2]);
        if (!district) throw new HttpError(404, 'unknown district');
        const schools = (st.schools || [])
          .filter((x) => String(x.district) === m[2])
          .map((x) => ({ id: String(x.id), name: x.name, city: x.city || null, grades: x.grades || null }))
          .sort((a, b) => a.name.localeCompare(b.name));
        return send(res, 200, { state: code, district: { id: String(district.id), name: district.name }, schools });
      }
    }

    // ----- the state and district dropdowns when the owner adds a district -----
    {
      const m = /^\/api\/admin\/district-choices\/([A-Za-z]{2})$/.exec(path);
      if (m && method === 'GET') {
        if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
        await requireTeacher(req); // public NCES data: teachers pick their own district for a class's standards
        const code = m[1].toUpperCase();
        if (!STATE_BY_CODE[code]) throw new HttpError(404, 'unknown state');
        const st = await prospects.state(code);
        const districts = (st?.districts || []).map((d) => ({ id: String(d.id), name: d.name, city: d.city || null })).sort((a, b) => a.name.localeCompare(b.name));
        return send(res, 200, { state: code, stateName: STATE_BY_CODE[code].name, standards: standardsBrief(standardsFor(code)), districts });
      }
    }

    // ----- districts (owner only) -----
    //   GET    /api/admin/districts                       every district, with class and student counts
    //   POST   /api/admin/districts        { name, state?, ncesId?, ...settings }
    //   PATCH  /api/admin/districts/ID     { name?, state?, ncesId?, familyLinks?, selfDelete?, photos?, language?, keepDays? }
    //   GET    /api/admin/district-choices/GA  one state's school districts (NCES list), for the dropdown
    //   settings: photos (homework photo reading), language 'en' | 'es' (Spanish first for every student),
    //   keepDays (delete its students' data after this many days, where shorter than the site's schedule)
    //   DELETE /api/admin/districts/ID/data { confirm: name }  deletes every class in it, with all their students
    //   DELETE /api/admin/districts/ID     removes the district; its classes stay, without a district
    if (path === '/api/admin/districts' || path.startsWith('/api/admin/districts/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      requireOwner(who);
      if (path === '/api/admin/districts') {
        if (method === 'GET') return send(res, 200, { districts: (await store.listDistricts()).map(districtOut), states: STATES.map((x) => ({ code: x.code, name: x.name })) });
        if (method === 'POST') {
          const body = await readJson(req);
          const name = cleanName(body.name, 100);
          if (!name) throw new HttpError(400, "enter the district's name");
          const settings = cleanDistrictSettings(body);
          if (settings.ncesId && (await store.listDistricts()).some((x) => x.ncesId === settings.ncesId)) throw new HttpError(409, `${name} is already in your districts`);
          const d = { id: randomUUID(), name, familyLinks: true, selfDelete: true, photos: true, language: 'en', keepDays: null, state: null, ncesId: null, ...settings };
          await store.createDistrict(d);
          await store.addAudit('owner', 'add_district', { districtId: d.id });
          return send(res, 201, { district: districtOut(await store.getDistrict(d.id)) });
        }
        throw new HttpError(405, 'method not allowed');
      }
      const [id, sub] = path.slice('/api/admin/districts/'.length).split('/');
      if (!UUID.test(id)) throw new HttpError(404, 'not found');
      const d = await store.getDistrict(id);
      if (!d) throw new HttpError(404, 'district not found');
      if (method === 'PATCH' && !sub) {
        const body = await readJson(req);
        const patch = {};
        Object.assign(patch, cleanDistrictSettings(body));
        if (body.name !== undefined) patch.name = cleanName(body.name, 100) || d.name;
        if (!Object.keys(patch).length) throw new HttpError(400, 'nothing to change');
        const saved = await store.updateDistrict(id, patch);
        // the log keeps which settings changed and to what (no student data is involved)
        const { name: _n, ...logged } = patch;
        await store.addAudit('owner', 'district_settings', { districtId: id, ...logged, ...(patch.name !== undefined ? { renamed: true } : {}) });
        return send(res, 200, { district: districtOut(saved) });
      }
      // a district's agreement ended, or it asked for all its data to go: delete every class tagged with it
      if (method === 'DELETE' && sub === 'data') {
        const body = await readJson(req);
        const typed = typeof body.confirm === 'string' ? body.confirm.trim().toLowerCase() : '';
        if (!typed || typed !== d.name.trim().toLowerCase()) throw new HttpError(400, "type the district's name to confirm");
        const r = await store.deleteDistrictData(id);
        await store.addAudit('owner', 'delete_district_data', { districtId: id, classes: r.classes, students: r.students });
        return send(res, 200, { deleted: r });
      }
      if (method === 'DELETE' && !sub) {
        await store.deleteDistrict(id);
        await store.addAudit('owner', 'remove_district', { districtId: id });
        return send(res, 200, { removed: true });
      }
      throw new HttpError(404, 'not found');
    }

    // ----- teacher logins (owner only) -----
    if (path === '/api/admin/teachers' || path.startsWith('/api/admin/teachers/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      const who = await requireTeacher(req);
      requireOwner(who);
      if (path === '/api/admin/teachers') {
        if (method === 'GET') {
          const teachers = (await store.listTeachers()).map((t) => {
            const { maxClasses, maxStudents } = limitsOf(t);
            return { ...t, limits: { maxClasses: maxClasses || null, maxStudents: maxStudents || null, custom: t.maxClasses != null || t.maxStudents != null } };
          });
          return send(res, 200, { teachers, defaults: { maxClasses: teacherLimits.maxClasses || null, maxStudents: teacherLimits.maxStudents || null } });
        }
        if (method === 'POST') {
          const body = await readJson(req);
          const name = cleanName(body.name);
          if (!name) throw new HttpError(400, "enter the teacher's name");
          let email = null;
          if (body.email) {
            email = cleanEmail(body.email);
            if (!email) throw new HttpError(400, "that email doesn't look right");
            if (await store.getTeacherByEmail(emailKey(email))) throw new HttpError(409, 'another teacher already has that email');
          }
          const key = newTeacherKey();
          const teacher = { id: randomUUID(), name, keyHash: sha256('teacher:' + key), ...(email ? { email } : {}) };
          await store.createTeacher(teacher);
          await store.addAudit('owner', 'add_teacher', { teacherId: teacher.id });
          return send(res, 201, { teacher: { id: teacher.id, name }, key });
        }
        throw new HttpError(405, 'method not allowed');
      }
      const [id, sub] = path.slice('/api/admin/teachers/'.length).split('/');
      if (!UUID.test(id)) throw new HttpError(404, 'not found');
      if (method === 'POST' && sub === 'key') {
        const key = newTeacherKey();
        if (!(await store.setTeacherKey(id, sha256('teacher:' + key)))) throw new HttpError(404, 'teacher not found');
        await store.addAudit('owner', 'new_teacher_key', { teacherId: id });
        return send(res, 200, { key });
      }
      // the owner gives one teacher more (or fewer) classes or students; null goes back to the default
      // or puts the teacher in a district: their classes without a district, and new ones, go into it
      if (method === 'PATCH' && !sub) {
        const body = await readJson(req);
        const out = {};
        if ('email' in body) {
          const email = body.email ? cleanEmail(body.email) : null;
          if (body.email && !email) throw new HttpError(400, "that email doesn't look right");
          const ok = await store.setTeacherEmail(id, email);
          if (ok === 'taken') throw new HttpError(409, 'another teacher already has that email');
          if (!ok) throw new HttpError(404, 'teacher not found');
          await store.addAudit('owner', 'teacher_email', { teacherId: id, set: Boolean(email) });
          out.email = email;
        }
        if ('districtId' in body) {
          const districtId = await cleanDistrictId(body.districtId);
          if (!(await store.setTeacherDistrict(id, districtId))) throw new HttpError(404, 'teacher not found');
          let moved = 0;
          if (districtId) {
            for (const c of await store.listClasses({ teacherId: id })) {
              if (!c.districtId && !isSampleClass(c)) await store.upsertClass(c.code, { districtId }), moved++;
            }
          }
          await store.addAudit('owner', 'teacher_district', { teacherId: id, districtId, classes: moved });
          Object.assign(out, { districtId, classesMoved: moved });
        }
        if ('maxClasses' in body || 'maxStudents' in body || !('email' in body || 'districtId' in body)) {
          const maxClasses = cleanLimit(body.maxClasses ?? null, 'Classes');
          const maxStudents = cleanLimit(body.maxStudents ?? null, 'Students');
          if (!(await store.setTeacherLimits(id, { maxClasses, maxStudents }))) throw new HttpError(404, 'teacher not found');
          await store.addAudit('owner', 'teacher_limits', { teacherId: id, maxClasses, maxStudents });
          Object.assign(out, { maxClasses, maxStudents });
        }
        return send(res, 200, out);
      }
      if (method === 'DELETE' && !sub) {
        if (!(await store.getTeacher(id))) throw new HttpError(404, 'teacher not found');
        // their sample class is made up, so it goes with them (their real classes stay)
        for (const c of await store.listClasses({ teacherId: id })) if (isSampleClass(c)) await store.deleteClass(c.code);
        if (!(await store.deleteTeacher(id))) throw new HttpError(404, 'teacher not found');
        await store.addAudit('owner', 'remove_teacher', { teacherId: id });
        return send(res, 200, { removed: true });
      }
      throw new HttpError(404, 'not found');
    }

    // ----- teacher requests (owner only): the queue of sign-ups that wait for a person -----
    if (path === '/api/admin/teacher-requests' || path.startsWith('/api/admin/teacher-requests/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      requireOwner(await requireTeacher(req));
      if (method === 'GET' && path === '/api/admin/teacher-requests') {
        const requests = (await store.listTeacherRequests(200)).filter((r) => r.kind === 'signup').map(requestOut);
        return send(res, 200, { requests, email: { on: Boolean(sendMail), autoApprove: mail.autoApprove, signupOpen: mail.signupOpen, schoolListOnly: mail.schoolListOnly, autoApproveAll: mail.autoApproveAll } });
      }
      const m = /^\/api\/admin\/teacher-requests\/([0-9a-f-]{36})\/(approve|deny)$/.exec(path);
      if (method !== 'POST' || !m) throw new HttpError(404, 'not found');
      return withLock('treq:' + m[1], async () => {
        const r = await store.getTeacherRequest(m[1]);
        if (!r || r.kind !== 'signup') throw new HttpError(404, 'request not found');
        if (r.status !== 'unconfirmed' && r.status !== 'review') throw new HttpError(409, 'that request was already handled');
        const at = iso(clock());
        if (m[2] === 'approve') {
          // requests sent before personal email was refused can still be in the queue
          if (r.emailKind === 'personal') throw new HttpError(409, 'keys go to school email addresses only, so this one can only be turned down');
          const teacher = await giveKey(r, 'owner');
          const saved = await store.updateTeacherRequest(r.id, { status: 'approved', teacherId: teacher.id, tokenHash: null, decidedAt: at });
          return send(res, 200, { request: requestOut(saved) });
        }
        const body = await readJson(req);
        const note = cleanText(body.note, 600);
        const saved = await store.updateTeacherRequest(r.id, { status: 'denied', tokenHash: null, decidedAt: at });
        await store.addAudit('owner', 'deny_teacher_request', {});
        // only an address the person confirmed gets a reply, so the form can't be used to send mail to strangers
        let emailed = false;
        if (r.status === 'review' && sendMail) emailed = await deliver(r.email, emails.denied(mail, { name: r.name, note })).then(() => true, () => false);
        return send(res, 200, { request: requestOut(saved), emailed });
      });
    }

    // ----- update emails to teachers (owner only) -----
    if (path === '/api/admin/emails' || path.startsWith('/api/admin/emails/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      requireOwner(await requireTeacher(req));
      if (method === 'GET' && path === '/api/admin/emails') return send(res, 200, await emailStatus());
      if (method !== 'POST') throw new HttpError(405, 'method not allowed');
      const body = await readJson(req, 64_000);
      const draft = updateDraft(body);
      if (path === '/api/admin/emails/preview') {
        const sample = emails.update(mail, { ...draft, name: 'Ms. Rivera', unsubscribeUrl: `${mail.publicUrl}/teachers/#unsub=...` });
        return send(res, 200, { subject: sample.subject, text: sample.text, from: mail.from });
      }
      if (path === '/api/admin/emails/test') {
        if (!mail.ownerEmail) throw new HttpError(400, 'add OWNER_EMAIL to .env so test emails have somewhere to go');
        await deliver(mail.ownerEmail, emails.update(mail, { ...draft, subject: `[Test] ${draft.subject}`, name: 'Ms. Rivera', unsubscribeUrl: unsubUrl('00000000-0000-0000-0000-000000000000') }));
        return send(res, 200, { sentTo: mail.ownerEmail });
      }
      if (path === '/api/admin/emails/send') {
        if (!sendMail) throw new HttpError(503, "email isn't set up on the server yet, so nothing can be sent");
        if (!mail.businessAddress) throw new HttpError(400, 'add BUSINESS_ADDRESS to .env first. The law (CAN-SPAM) needs a postal address in every update email');
        if (!unsubSecret) throw new HttpError(503, 'unsubscribe links need ADMIN_TOKEN or EMAIL_LINK_SECRET');
        if (bulk.running) throw new HttpError(409, 'an update is still sending. Wait for it to finish');
        const recipients = await store.listMailableTeachers();
        if (!recipients.length) throw new HttpError(400, 'no teachers with an email are signed up for updates yet');
        // the console says how many will get it; if that changed meanwhile, the owner looks again
        if (body.expect !== recipients.length) throw new HttpError(409, `the number of teachers changed to ${recipients.length}. Check and send again`);
        bulk.running = true;
        sendToAll(draft, recipients).catch((err) => {
          bulk.running = false;
          console.error('update send failed:', err.message);
        });
        return send(res, 202, { recipients: recipients.length });
      }
      throw new HttpError(404, 'not found');
    }

    // ----- sales targeting (owner only): districts, schools and pitches for /admin/prospects/ -----
    //   GET  /api/admin/prospects/states      every state, with what data has been built
    //   GET  /api/admin/prospects/state/GA    one state's districts and schools
    //   POST /api/admin/prospects/pitch       { state, district, school?, price, sender, recipient, steps } -> email and proposal
    if (path.startsWith('/api/admin/prospects/')) {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      requireOwner(await requireTeacher(req));
      if (method === 'GET' && path === '/api/admin/prospects/states') return send(res, 200, { states: await prospects.states() });
      const one = /^\/api\/admin\/prospects\/state\/([A-Z]{2})$/.exec(path);
      if (method === 'GET' && one) {
        const st = await prospects.state(one[1]);
        if (!st) throw new HttpError(404, 'unknown state');
        return send(res, 200, st);
      }
      if (method === 'POST' && path === '/api/admin/prospects/pitch') {
        const body = await readJson(req);
        const st = typeof body.state === 'string' ? await prospects.state(body.state.toUpperCase()) : null;
        if (!st) throw new HttpError(404, 'unknown state');
        const district = st.districts.find((d) => d.id === String(body.district || ''));
        if (!district) throw new HttpError(404, 'unknown district');
        let school = null;
        if (body.school) {
          school = st.schools.find((x) => x.id === String(body.school) && x.district === district.id);
          if (!school) throw new HttpError(404, 'unknown school');
        }
        const sender = body.sender && typeof body.sender === 'object' ? body.sender : {};
        return send(res, 200, buildPitch({ st, district, school, price: body.price, sender, recipient: body.recipient, steps: body.steps }));
      }
      throw new HttpError(404, 'not found');
    }

    if (method === 'GET' && path === '/api/admin/audit') {
      if (limited('admin:' + clientIp(req), 30)) throw new HttpError(429, 'too many attempts, wait a minute');
      requireOwner(await requireTeacher(req));
      return send(res, 200, { entries: await store.listAudit(200) });
    }

    // everything below needs a signed-in student
    const me = await auth(req);
    return withLock(me.id, async () => {
      const student = normalizeStudent(await store.getStudentByTokenHash(sha256(/Bearer (\S+)/.exec(req.headers.authorization)[1])));
      const tz = tzOf(req);
      // the signed-in student, plus today's goal on her own clock (and Spanish first from her district)
      const allowS = await allowForStudent(student);
      const firstEs = spanishFirstFor(student, allowS);
      // the world the student plays in: their own pick, or the class's starting world
      const worldNow = () => cleanWorld(student.world) || allowS.world;
      const pub = (s) => ({ ...pubBase(s), spanishFirst: firstEs, today: dailyGoal(s, { now: clock(), tz }), world: worldNow(), worldPicked: Boolean(cleanWorld(s.world)) });

      if (method === 'GET' && path === '/api/state') {
        const { familyLinks, selfDelete } = await allowForStudent(student);
        return send(res, 200, { student: pub(student), catalog: CATALOG, assignments: await liveAssignments(student), allow: { familyLinks, selfDelete } });
      }

      if (method === 'POST' && path === '/api/event') {
        const body = await readJson(req);
        if (!AREAS.has(body.area)) throw new HttpError(400, 'unknown area');
        recordInterest(student.interest, body.area, 1);
        await store.saveStudent(student);
        await store.addEvent(student.id, 'area_open', { area: body.area });
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && path === '/api/commission/start') {
        const body = await readJson(req);
        const existing = await taskFor(student);
        if (existing) {
          return send(res, 200, { resumed: true, task: peek(student, existing, publicTask(existing, student.commission)), student: pub(student) });
        }
        if (body.assignmentId !== undefined) {
          const cls = student.classCode ? await store.getClass(student.classCode) : null;
          const a = (cls?.assignments || []).find((x) => x.id === body.assignmentId && x.live === true);
          if (!a) throw new HttpError(404, 'that assignment is not available any more');
          const { story } = startAssignment(student, a, { now: clock() });
          const task = nextTask(student, rng, { now: clock() });
          await store.saveTask(task);
          await store.saveStudent(student);
          await store.addEvent(student.id, 'commission_start', { skill: task.skill, theme: 'runway', assignment: a.id });
          return send(res, 200, { story, repair: false, task: peek(student, task, publicTask(task, student.commission)), student: pub(student) });
        }
        if (body.theme !== undefined && !THEMES.includes(body.theme)) throw new HttpError(400, 'unknown theme');
        const es = await spanishOn(student);
        const { story, storyEs, repair } = startCommission(student, { theme: body.theme, rng, now: clock(), es, world: worldNow() });
        const task = nextTask(student, rng, { now: clock(), es });
        await store.saveTask(task);
        await store.saveStudent(student);
        await store.addEvent(student.id, 'commission_start', { skill: student.commission.skill, theme: student.commission.theme, repair });
        return send(res, 200, { story, ...(storyEs ? { storyEs } : {}), repair, task: peek(student, task, publicTask(task, student.commission)), student: pub(student) });
      }

      if (method === 'POST' && path === '/api/hint') {
        const body = await readJson(req);
        const task = await store.getTask(String(body.taskId));
        if (!task || task.studentId !== student.id) throw new HttpError(404, 'task not found');
        const h = giveHint(task);
        if (h.error) throw new HttpError(409, h.error);
        await store.saveTask(task);
        await store.addEvent(student.id, 'hint', { skill: task.skill, level: h.level });
        return send(res, 200, h);
      }

      if (method === 'POST' && path === '/api/example') {
        const body = await readJson(req);
        const task = await store.getTask(String(body.taskId));
        if (!task || task.studentId !== student.id) throw new HttpError(404, 'task not found');
        const ex = exampleFor(task, rng);
        if (ex.error) throw new HttpError(409, ex.error);
        await store.addEvent(student.id, 'example', { skill: task.skill, level: task.level });
        return send(res, 200, ex);
      }

      if (method === 'POST' && path === '/api/answer') {
        const body = await readJson(req);
        const task = await store.getTask(String(body.taskId));
        if (!task || task.studentId !== student.id) throw new HttpError(404, 'task not found');
        if (task.placement) throw new HttpError(409, 'answer skills check questions with /api/placement/answer');
        const result = applyAnswer(student, task, body.answer, rng, { now: clock(), tz });
        if (result.error) throw new HttpError(409, result.error);
        await store.saveTask(task);
        let next = null;
        if (!result.retry && !result.commissionComplete) {
          const t = nextTask(student, rng, { now: clock(), es: await spanishOn(student) });
          await store.saveTask(t);
          next = peek(student, t, publicTask(t, student.commission));
        }
        await store.saveStudent(student);
        if (result.commissionComplete) lti.schedulePostScore(student);
        await store.addEvent(student.id, 'answer', {
          skill: task.skill,
          level: task.level,
          correct: result.correct,
          retry: result.retry,
          hintLevel: task.hintLevel,
          review: task.review,
        });
        return send(res, 200, { ...result, next, student: pub(student) });
      }

      // ----- placement check -----
      if (method === 'POST' && path === '/api/placement/start') {
        const body = await readJson(req);
        const p = student.placement;
        if (p?.status === 'active' && p.taskId && !body.restart) {
          const t = await store.getTask(p.taskId);
          if (t && !t.answered) return send(res, 200, { resumed: true, task: peek(student, t, publicTask(t)), student: pub(student) });
        }
        startPlacement(student, { now: clock() });
        const task = placementTask(student, rng, { es: await spanishOn(student), world: worldNow() });
        await store.saveTask(task);
        await store.saveStudent(student);
        await store.addEvent(student.id, 'placement_start');
        return send(res, 200, { task: peek(student, task, publicTask(task)), student: pub(student) });
      }

      if (method === 'POST' && path === '/api/placement/answer') {
        const body = await readJson(req);
        const task = await store.getTask(String(body.taskId));
        if (!task || task.studentId !== student.id || !task.placement) throw new HttpError(404, 'question not found');
        const r = applyPlacementAnswer(student, task, body.answer, { skip: body.skip === true });
        if (r.error) throw new HttpError(409, r.error);
        await store.saveTask(task);
        const next = placementTask(student, rng, { es: await spanishOn(student), world: worldNow() });
        let summary = null;
        if (next) await store.saveTask(next);
        else summary = finishPlacement(student, { now: clock() });
        await store.saveStudent(student);
        await store.addEvent(student.id, summary ? 'placement_done' : 'placement_answer', { skill: task.skill, skipped: body.skip === true });
        return send(res, 200, { next: next ? peek(student, next, publicTask(next)) : null, summary, student: pub(student) });
      }

      if (method === 'POST' && path === '/api/placement/skip') {
        if (!student.placement || student.placement.status !== 'done') student.placement = { status: 'skipped', results: {}, misses: {}, asked: 0, taskId: null };
        await store.saveStudent(student);
        return send(res, 200, { student: pub(student) });
      }

      // ----- recovery code and family link (each new one replaces the old one) -----
      if (method === 'POST' && path === '/api/recovery-code') {
        if (student.lti || student.google) throw new HttpError(400, 'you sign in through your school, so you do not need a code');
        const code = await issueRecoveryCode(student);
        await store.addEvent(student.id, 'recovery_code_new');
        return send(res, 200, { recoveryCode: code });
      }

      // The game world (Fashion Studio, Build Crew...). null goes back to the class's starting world.
      // Only the choice is kept: a world is a look, not anything about the student.
      if (method === 'POST' && path === '/api/world') {
        const body = await readJson(req);
        if (body.world !== null && !cleanWorld(body.world)) throw new HttpError(400, `world should be one of ${WORLD_IDS.join(', ')}`);
        student.world = body.world === null ? null : cleanWorld(body.world);
        await store.saveStudent(student);
        await store.addEvent(student.id, 'world', { world: student.world });
        return send(res, 200, { student: pub(student) });
      }

      // "My look": the features and styles the student picked for their designer.
      if (method === 'POST' && path === '/api/look') {
        const body = await readJson(req);
        if (!body.look || typeof body.look !== 'object' || Array.isArray(body.look)) throw new HttpError(400, 'send a look');
        setLook(student, body.look, { wardrobe: body.wardrobe === true });
        await store.saveStudent(student);
        return send(res, 200, { student: pub(student) });
      }

      // A student (or their grown-up) deletes their own data from the app. Apple requires this
      // for apps where people create an account. The nickname must be typed to confirm.
      if (method === 'DELETE' && path === '/api/me') {
        if (!(await allowForStudent(student)).selfDelete) throw new HttpError(403, 'your school deletes student data through your teacher. Ask your teacher, or a grown-up can ask the school');
        const body = await readJson(req);
        const typed = typeof body.confirm === 'string' ? body.confirm.trim().toLowerCase() : '';
        if (!typed || typed !== String(student.nickname || '').trim().toLowerCase()) throw new HttpError(400, 'type your nickname to confirm');
        const n = await store.deleteStudent(student.classCode, student.id);
        await store.addAudit('student', 'delete_self', { classCode: student.classCode, students: n });
        return send(res, 200, { deleted: n });
      }

      if (method === 'POST' && path === '/api/progress-link') {
        if (!(await allowForStudent(student)).familyLinks) throw new HttpError(403, 'your school has turned off family progress links');
        const key = randomBytes(24).toString('base64url');
        await store.setKey(student.id, 'progress', sha256('progress:' + key));
        await store.addEvent(student.id, 'progress_link_new');
        return send(res, 200, { path: `/progress/#k=${key}` });
      }

      throw new HttpError(404, 'not found');
    });
  }

  // ---------------- LTI 1.3 ----------------
  async function readForm(req, max = 64_000) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > max) throw new LtiError(413, 'The request was too large.');
      chunks.push(c);
    }
    return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
  }

  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function ltiError(res, status, message) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Runway Rally</title><link rel="stylesheet" href="/styles.css"></head><body><main class="card"><h1>Runway Rally</h1><p>${esc(message)}</p></main></body></html>`;
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
  }

  async function ltiRoute(req, res, url) {
    const path = url.pathname;
    if (path === '/lti/jwks.json' && req.method === 'GET') {
      return send(res, 200, lti.jwksDocument(), { 'cache-control': 'public, max-age=300' });
    }
    if (path === '/lti/info' && req.method === 'GET') return send(res, 200, lti.info());
    if (!ltiConfig.enabled) return ltiError(res, 404, 'Brightspace sign-in is not set up on this server.');
    if (limited('lti:' + clientIp(req), 120)) return ltiError(res, 429, 'Too many launches at once. Try again in a minute.');
    try {
      if (path === '/lti/login' && (req.method === 'GET' || req.method === 'POST')) {
        const params = req.method === 'POST' ? await readForm(req) : Object.fromEntries(url.searchParams);
        res.writeHead(302, { location: lti.login(params), 'cache-control': 'no-store' });
        return res.end();
      }
      if (path === '/lti/launch' && req.method === 'POST') {
        const out = await lti.launch(await readForm(req));
        res.writeHead(303, { location: out.location, 'cache-control': 'no-store' });
        return res.end();
      }
    } catch (err) {
      if (err instanceof LtiError) return ltiError(res, err.status, err.message);
      console.error('lti error', err);
      return ltiError(res, 500, 'Something went wrong opening Runway Rally. Please try again.');
    }
    return ltiError(res, 404, 'Not found.');
  }

  // ---------------- Google sign-in ----------------
  // A teacher's Google account becomes (or is linked to) a teacher account. The same school-email rule
  // as the teacher sign-up form applies: personal accounts are refused, and an unknown domain needs a
  // teacher key first (asked for at /teachers/), after which Google sign-in links to it by email.
  async function googleTeacherFor(idn) {
    const known = await store.getTeacherByGoogleTag(idn.teacherTag);
    if (known) return known;
    const byEmail = await store.getTeacherByEmail(emailKey(idn.email));
    if (byEmail) {
      if (byEmail.google) throw new GoogleError(409, 'That email is already linked to a different Google account. Please contact Runway Rally for help.');
      await store.setTeacherGoogleTag(byEmail.id, idn.teacherTag);
      await store.addAudit(`teacher:${byEmail.id}`, 'link_google', {});
      return byEmail;
    }
    const c = classifyEmail(idn.email, mail);
    // the same rule as the key form: school domains always; other non-personal domains (often a district's own)
    // too unless TEACHER_AUTO_APPROVE_ALL=0, with a heads-up email to the owner
    const allowed = mail.autoApprove && (c.kind === 'school' || (c.kind === 'other' && mail.autoApproveAll && !mail.schoolListOnly));
    if (!allowed) {
      throw new GoogleError(
        403,
        c.kind === 'personal'
          ? 'Please sign in with your school Google account, not a personal one.'
          : `Runway Rally doesn't know ${idn.domain} as a school yet. Ask for a free teacher key at ${mail.publicUrl}/teachers/ with this email address. Once you have it, Sign in with Google works too.`,
      );
    }
    // the key hash is random and never shown: this teacher signs in with Google (or asks for a key later)
    const teacher = { id: randomUUID(), name: idn.name || idn.email.split('@')[0], email: idn.email, keyHash: sha256('teacher:google:' + randomBytes(24).toString('base64url')), googleTag: idn.teacherTag, updatesOff: true };
    await store.createTeacher(teacher);
    await store.addAudit(`teacher:${teacher.id}`, 'add_teacher', { teacherId: teacher.id, via: c.kind === 'school' ? 'google' : 'google_other_email' });
    if (c.kind !== 'school' && mail.ownerEmail) await deliver(mail.ownerEmail, emails.newTeacherNotice(mail, { name: teacher.name, school: `${idn.domain} (signed in with Google)`, email: idn.email })).catch(() => {});
    return store.getTeacher(teacher.id);
  }
  async function canAddStudent(cls) {
    if (!cls.teacherId) return true;
    const teacher = await store.getTeacher(cls.teacherId);
    if (!teacher) return true;
    const use = await teacherUsage(teacher);
    return !(use.maxStudents && use.students >= use.maxStudents);
  }
  const redirect = (res, location) => {
    res.writeHead(303, { location, 'cache-control': 'no-store' });
    res.end();
  };
  async function googleRoute(req, res, url) {
    const path = url.pathname;
    if (req.method !== 'GET') return ltiError(res, 405, 'Not allowed.');
    if (!google.enabled) return ltiError(res, 404, 'Google sign-in is not set up on this server.');
    if (limited('google:' + clientIp(req), 60)) return ltiError(res, 429, 'Too many sign-ins at once. Try again in a minute.');
    try {
      if (path === '/google/teacher') return redirect(res, google.authUrl({ kind: 'teacher' }));
      if (path === '/google/student') {
        const raw = url.searchParams.get('class');
        const classCode = raw ? cleanClassCode(raw) : null;
        if (raw && !classCode) return ltiError(res, 400, 'That class link is not right. Ask your teacher for the link again.');
        if (classCode) {
          const cls = await store.getClass(classCode);
          if (!cls || cls.kind !== 'google') return ltiError(res, 404, 'That class link did not match a Runway Rally class. Ask your teacher for the link again.');
        }
        return redirect(res, google.authUrl({ kind: 'student', classCode }));
      }
      if (path === '/google/callback') {
        const out = await google.finish(Object.fromEntries(url.searchParams));
        if (out.st.kind === 'teacher') {
          const teacher = await googleTeacherFor(google.teacherIdentity(out.claims));
          google.keepToken(teacher.id, out.accessToken, out.scopes, out.expiresIn);
          const session = google.signSession({ kind: 'gteacher', teacherId: teacher.id }, 8 * 3600, clock());
          return redirect(res, `/admin/#google=${session}`);
        }
        const { token } = await google.studentSignIn(out.claims, out.st.classCode, { newStudent, canAddStudent });
        return redirect(res, `/#google=${token}`);
      }
    } catch (err) {
      if (err instanceof GoogleError) return ltiError(res, err.status, err.message);
      console.error('google sign-in error', err);
      return ltiError(res, 500, 'Something went wrong signing in with Google. Please try again.');
    }
    return ltiError(res, 404, 'Not found.');
  }

  // ---------------- static files ----------------
  const welcomePage = join(webDir, 'welcome', 'index.html');
  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(join(webDir, rel));
    if (file !== webDir && !file.startsWith(webDir + sep)) throw new HttpError(403, 'forbidden');
    let target = file;
    try {
      const st = await stat(target);
      if (st.isDirectory()) target = join(target, 'index.html');
    } catch {
      target = join(webDir, 'index.html'); // single-page app fallback
    }
    let data;
    try {
      data = await readFile(target);
    } catch {
      throw new HttpError(404, 'not found');
    }
    const ext = extname(target);
    // pages are written with the default support address; SUPPORT_EMAIL replaces it everywhere
    if (ext === '.html' && mail.supportEmail !== DEFAULT_SUPPORT_EMAIL) data = Buffer.from(data.toString('utf8').replaceAll(DEFAULT_SUPPORT_EMAIL, mail.supportEmail));
    // the welcome page's coverage counts and state list come from the school data, filled in here so
    // they show without JavaScript
    if (target === welcomePage) data = Buffer.from(fillWelcome(data.toString('utf8'), await publicCoverage(prospects)));
    const noCache = target.endsWith('index.html') || target.endsWith('sw.js');
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': noCache ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  const frameAncestors = ltiConfig.enabled && ltiConfig.frameAncestors.length ? ltiConfig.frameAncestors.join(' ') : "'none'";
  const server = http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader(
      'content-security-policy',
      `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors ${frameAncestors}; base-uri 'none'`,
    );
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/lti/')) return await ltiRoute(req, res, url);
      if (url.pathname.startsWith('/google/')) return await googleRoute(req, res, url);
      if (url.pathname.startsWith('/api/')) {
        const origin = req.headers.origin;
        if (origin && appOrigins.has(origin)) {
          res.setHeader('access-control-allow-origin', origin);
          res.setHeader('vary', 'origin');
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'access-control-allow-methods': 'GET, POST, DELETE',
              'access-control-allow-headers': 'content-type, authorization, x-tz-offset',
              'access-control-max-age': '600',
            });
            return res.end();
          }
        }
        const ip = clientIp(req);
        if (limited(ip, 600)) throw new HttpError(429, 'slow down a little');
        return await api(req, res, url);
      }
      return await serveStatic(req, res, url);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error('unhandled error', err);
      return send(res, 500, { error: 'something went wrong' });
    }
  });
  server.on('close', () => clearInterval(sweep));
  return { server, store, lti, google, runRetention };
}

// Run directly: node src/server.js
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { server, store, lti, runRetention } = createApp();
  await store.init({ migrate: process.env.AUTO_MIGRATE !== '0' });
  // rows saved before Brightspace IDs were protected are rewritten before anyone launches
  await lti.upgradeStoredIds().catch((err) => console.error('LTI ID upgrade failed', err.message));
  // the retention schedule runs once at start and then every day
  const prune = () => runRetention().then((r) => console.log('retention', JSON.stringify(r))).catch((err) => console.error('retention failed', err.message));
  prune();
  setInterval(prune, 86_400_000).unref();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  server.listen(port, host, () => console.log(`Runway Rally API on ${host}:${port} (${process.env.DATABASE_URL ? 'postgres' : 'memory store'})`));
  const stop = async () => {
    server.close();
    await store.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
