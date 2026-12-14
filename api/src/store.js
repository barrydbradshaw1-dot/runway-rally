// Storage adapters. MemoryStore needs nothing and is used for development and tests.
// PgStore is used when DATABASE_URL is set.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export class MemoryStore {
  constructor() {
    this.students = new Map();
    this.byToken = new Map();
    this.tasks = new Map();
    this.events = [];
    this.classes = new Map();
    this.keys = new Map(); // `${kind}:${hash}` -> studentId (recovery codes, family progress links)
    this.teachers = new Map(); // id -> { id, name, keyHash, email, school, updatesOff, createdAt, districtId }
    this.teacherRequests = new Map(); // id -> sign-up or new-key request (see teacher-signup.js)
    this.districts = new Map(); // id -> { id, name, createdAt, ...settings }
    this.audit = [];
    this.updatedAt = new Map(); // studentId -> ms of the last save (for the inactivity rule)
    this.taskAt = new Map(); // taskId -> ms the task was created
  }
  async init() {}
  async setKey(studentId, kind, keyHash) {
    for (const [k, id] of this.keys) if (id === studentId && k.startsWith(kind + ':')) this.keys.delete(k);
    this.keys.set(`${kind}:${keyHash}`, studentId);
  }
  async getStudentByKey(kind, keyHash) {
    const id = this.keys.get(`${kind}:${keyHash}`);
    return id && this.students.has(id) ? structuredClone(this.students.get(id)) : null;
  }
  async addToken(studentId, tokenHash) {
    this.byToken.set(tokenHash, studentId);
  }
  async getStudentByLtiKey(key) {
    for (const s of this.students.values()) if (s.lti?.ltiKey === key) return structuredClone(s);
    return null;
  }
  async getStudentByGoogleKey(key) {
    for (const s of this.students.values()) if (s.google?.userKey === key) return structuredClone(s);
    return null;
  }
  // Google Classroom classes whose imported roster has this (hashed) Google account
  async findGoogleClasses(subTag) {
    return [...this.classes.values()].filter((c) => c.kind === 'google' && (c.googleRoster || []).includes(subTag)).map((c) => structuredClone(c));
  }
  async upsertClass(code, patch) {
    const merged = { code, ...(this.classes.get(code) || {}), ...patch };
    this.classes.set(code, merged);
    return structuredClone(merged);
  }
  async getClass(code) {
    const c = this.classes.get(code);
    return c ? structuredClone(c) : null;
  }
  // replaces a class's data as a whole (fields left out are removed)
  async replaceClass(code, data) {
    if (!this.classes.has(code)) return null;
    const c = { ...structuredClone(data), code };
    this.classes.set(code, c);
    return structuredClone(c);
  }
  async listLtiStudents() {
    return [...this.students.values()].filter((s) => s.lti).map((s) => structuredClone(s));
  }
  // saves a student without counting it as play (the inactivity clock is left alone)
  async rewriteStudent(student) {
    if (this.students.has(student.id)) this.students.set(student.id, structuredClone(student));
  }
  async createStudent(student, tokenHash) {
    this.students.set(student.id, structuredClone(student));
    this.byToken.set(tokenHash, student.id);
    this.updatedAt.set(student.id, Date.now());
  }
  async getStudentByTokenHash(hash) {
    const id = this.byToken.get(hash);
    return id ? structuredClone(this.students.get(id)) : null;
  }
  async saveStudent(student) {
    if (!this.students.has(student.id)) return; // deleted meanwhile: do not bring it back
    this.students.set(student.id, structuredClone(student));
    this.updatedAt.set(student.id, Date.now());
  }
  async saveTask(task) {
    if (task.studentId && !this.students.has(task.studentId)) return;
    if (!this.taskAt.has(task.id)) this.taskAt.set(task.id, Date.now());
    this.tasks.set(task.id, structuredClone(task));
  }
  async getTask(id) {
    const t = this.tasks.get(id);
    return t ? structuredClone(t) : null;
  }
  async addEvent(studentId, type, payload = {}) {
    this.events.push({ studentId, type, payload, at: new Date().toISOString() });
    if (this.events.length > 5000) this.events.shift();
  }
  async listClass(classCode) {
    return [...this.students.values()].filter((s) => s.classCode === classCode).map((s) => structuredClone(s));
  }

  // ----- one student's full record (per-student export) -----
  async getStudent(id) {
    const s = this.students.get(id);
    return s ? structuredClone(s) : null;
  }
  async listTasks(studentId) {
    return [...this.tasks.values()]
      .filter((t) => t.studentId === studentId)
      .map((t) => ({ ...structuredClone(t), createdAt: new Date(this.taskAt.get(t.id) ?? 0).toISOString() }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async listEvents(studentId) {
    return this.events.filter((e) => e.studentId === studentId).map(({ type, payload, at }) => ({ type, payload: structuredClone(payload), at }));
  }

  // ----- teachers and classes -----
  async createTeacher(t) {
    this.teachers.set(t.id, { ...t, createdAt: new Date().toISOString() });
  }
  async getTeacherByKeyHash(keyHash) {
    for (const t of this.teachers.values()) if (t.keyHash === keyHash) return this.#teacherOut(t);
    return null;
  }
  async getTeacher(id) {
    const t = this.teachers.get(id);
    return t ? this.#teacherOut(t) : null;
  }
  async getTeacherByGoogleTag(tag) {
    for (const t of this.teachers.values()) if (t.googleTag === tag) return this.#teacherOut(t);
    return null;
  }
  async setTeacherGoogleTag(id, tag) {
    const t = this.teachers.get(id);
    if (!t) return false;
    t.googleTag = tag;
    return true;
  }
  #teacherOut(t) {
    return { id: t.id, name: t.name, email: t.email ?? null, school: t.school ?? null, updatesOff: t.updatesOff === true, maxClasses: t.maxClasses ?? null, maxStudents: t.maxStudents ?? null, districtId: t.districtId ?? null, google: Boolean(t.googleTag) };
  }
  async getTeacherByEmail(emailKey) {
    for (const t of this.teachers.values()) if (t.email && t.email.toLowerCase() === emailKey) return this.#teacherOut(t);
    return null;
  }
  // false: no such teacher; 'taken': another teacher has that email
  async setTeacherEmail(id, email) {
    const t = this.teachers.get(id);
    if (!t) return false;
    if (email && [...this.teachers.values()].some((o) => o.id !== id && o.email?.toLowerCase() === email.toLowerCase())) return 'taken';
    t.email = email || null;
    return true;
  }
  async setTeacherUpdates(id, on) {
    const t = this.teachers.get(id);
    if (!t) return false;
    t.updatesOff = !on;
    return true;
  }
  async listMailableTeachers() {
    return [...this.teachers.values()].filter((t) => t.email && !t.updatesOff).map((t) => ({ id: t.id, name: t.name, email: t.email }));
  }

  // ----- teacher sign-up requests -----
  async createTeacherRequest(r) {
    this.teacherRequests.set(r.id, structuredClone(r));
  }
  async getTeacherRequest(id) {
    const r = this.teacherRequests.get(id);
    return r ? structuredClone(r) : null;
  }
  async getTeacherRequestByToken(tokenHash) {
    for (const r of this.teacherRequests.values()) if (r.tokenHash && r.tokenHash === tokenHash) return structuredClone(r);
    return null;
  }
  async updateTeacherRequest(id, patch) {
    const r = this.teacherRequests.get(id);
    if (!r) return null;
    Object.assign(r, structuredClone(patch));
    return structuredClone(r);
  }
  async listTeacherRequests(limit = 100) {
    return [...this.teacherRequests.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map((r) => structuredClone(r));
  }
  async countTeacherRequests(emailKey, since) {
    return [...this.teacherRequests.values()].filter((r) => r.email.toLowerCase() === emailKey && r.createdAt >= since).length;
  }
  async deleteTeacherRequestsBefore(before) {
    let n = 0;
    for (const [id, r] of this.teacherRequests) if (Date.parse(r.createdAt) < before.getTime()) this.teacherRequests.delete(id), n++;
    return n;
  }
  async setTeacherDistrict(id, districtId) {
    const t = this.teachers.get(id);
    if (!t) return false;
    t.districtId = districtId;
    return true;
  }

  // ----- districts -----
  async createDistrict(d) {
    this.districts.set(d.id, { ...structuredClone(d), createdAt: new Date().toISOString() });
  }
  async getDistrict(id) {
    const d = this.districts.get(id);
    return d ? structuredClone(d) : null;
  }
  async updateDistrict(id, patch) {
    const d = this.districts.get(id);
    if (!d) return null;
    Object.assign(d, structuredClone(patch));
    return structuredClone(d);
  }
  async listDistricts() {
    return [...this.districts.values()].map((d) => {
      const codes = [...this.classes.values()].filter((c) => c.districtId === d.id).map((c) => c.code);
      const students = [...this.students.values()].filter((s) => codes.includes(s.classCode)).length;
      return { ...structuredClone(d), classes: codes.length, students };
    });
  }
  // deletes every class tagged with the district, and all their students; the district itself stays
  async deleteDistrictData(id) {
    let classes = 0;
    let students = 0;
    for (const c of [...this.classes.values()]) {
      if (c.districtId === id) (students += await this.deleteClass(c.code)), classes++;
    }
    return { classes, students };
  }
  async deleteDistrict(id) {
    if (!this.districts.delete(id)) return false;
    for (const c of this.classes.values()) if (c.districtId === id) delete c.districtId;
    for (const t of this.teachers.values()) if (t.districtId === id) t.districtId = null;
    return true;
  }
  async listTeachers() {
    return [...this.teachers.values()].map((t) => {
      // a teacher's sample class (made-up students) is left out of the counts
      const mine = [...this.classes.values()].filter((c) => c.teacherId === t.id && !(c.sample === true || c.kind === 'sample')).map((c) => c.code);
      const students = [...this.students.values()].filter((s) => mine.includes(s.classCode)).length;
      return { ...this.#teacherOut(t), createdAt: t.createdAt, classes: mine.length, students };
    });
  }
  async setTeacherLimits(id, { maxClasses, maxStudents }) {
    const t = this.teachers.get(id);
    if (!t) return false;
    t.maxClasses = maxClasses;
    t.maxStudents = maxStudents;
    return true;
  }
  async setTeacherKey(id, keyHash) {
    const t = this.teachers.get(id);
    if (!t) return false;
    t.keyHash = keyHash;
    return true;
  }
  async deleteTeacher(id) {
    if (!this.teachers.delete(id)) return false;
    for (const c of this.classes.values()) if (c.teacherId === id) delete c.teacherId;
    return true;
  }
  async createClass(code, data) {
    if (this.classes.has(code)) return null;
    const c = { code, ...data };
    this.classes.set(code, c);
    return structuredClone(c);
  }
  async listClasses({ teacherId = null, districtId = null, includeUnregistered = false } = {}) {
    const count = (code) => [...this.students.values()].filter((s) => s.classCode === code).length;
    const out = [...this.classes.values()].filter((c) => (!teacherId || c.teacherId === teacherId) && (!districtId || c.districtId === districtId)).map((c) => ({ ...structuredClone(c), students: count(c.code) }));
    if (includeUnregistered) {
      const extra = new Set([...this.students.values()].map((s) => s.classCode).filter((code) => !this.classes.has(code)));
      for (const code of extra) out.push({ code, kind: 'unregistered', students: count(code) });
    }
    return out;
  }

  // ----- deletion -----
  #dropStudent(id) {
    this.students.delete(id);
    this.updatedAt.delete(id);
    for (const [h, sid] of this.byToken) if (sid === id) this.byToken.delete(h);
    for (const [k, sid] of this.keys) if (sid === id) this.keys.delete(k);
    for (const [tid, t] of this.tasks) if (t.studentId === id) this.tasks.delete(tid), this.taskAt.delete(tid);
    this.events = this.events.filter((e) => e.studentId !== id);
  }
  async deleteStudent(classCode, id) {
    const s = this.students.get(id);
    if (!s || s.classCode !== classCode) return 0;
    this.#dropStudent(id);
    return 1;
  }
  async deleteClass(code) {
    const ids = [...this.students.values()].filter((s) => s.classCode === code).map((s) => s.id);
    for (const id of ids) this.#dropStudent(id);
    this.classes.delete(code);
    return ids.length;
  }
  async addAudit(actor, action, detail = {}) {
    this.audit.push({ at: new Date().toISOString(), actor, action, detail });
  }
  async listAudit(limit = 100) {
    return this.audit.slice(-limit).reverse();
  }

  // ----- retention (see README "Data retention") -----
  // classCodes limits every rule to students and classes in those classes (a district's own schedule);
  // the audit rule only runs for the whole site.
  async applyRetention({ answersBefore, inactiveBefore, classesEndedBefore, auditBefore, classCodes = null }) {
    const out = { events: 0, tasks: 0, students: 0, classes: 0, classStudents: 0, audit: 0 };
    const only = classCodes ? new Set(classCodes) : null;
    const inScope = (studentId) => !only || only.has(this.students.get(studentId)?.classCode);
    if (answersBefore) {
      const cut = answersBefore.getTime();
      const n = this.events.length;
      this.events = this.events.filter((e) => Date.parse(e.at) >= cut || !inScope(e.studentId));
      out.events = n - this.events.length;
      const keep = new Set();
      for (const s of this.students.values()) {
        if (s.currentTaskId) keep.add(s.currentTaskId);
        if (s.placement?.taskId) keep.add(s.placement.taskId);
      }
      for (const [id, t] of this.tasks) {
        if ((this.taskAt.get(id) ?? 0) < cut && !keep.has(id) && inScope(t.studentId)) this.tasks.delete(id), this.taskAt.delete(id), out.tasks++;
      }
    }
    if (inactiveBefore) {
      const cut = inactiveBefore.getTime();
      for (const [id, at] of [...this.updatedAt]) if (at < cut && inScope(id)) this.#dropStudent(id), out.students++;
    }
    if (classesEndedBefore) {
      for (const c of [...this.classes.values()]) {
        if (only && !only.has(c.code)) continue;
        if (c.endsOn && c.endsOn < classesEndedBefore) (out.classStudents += await this.deleteClass(c.code)), out.classes++;
      }
    }
    if (auditBefore && !only) {
      const n = this.audit.length;
      this.audit = this.audit.filter((a) => Date.parse(a.at) >= auditBefore.getTime());
      out.audit = n - this.audit.length;
    }
    return out;
  }
  async close() {}
}

const TEACHER_COLS = 'id, name, email, school, updates_off AS "updatesOff", max_classes AS "maxClasses", max_students AS "maxStudents", district_id AS "districtId", (google_tag IS NOT NULL) AS google';

export class PgStore {
  constructor(connectionString) {
    this.connectionString = connectionString;
    this.pool = null;
  }
  async init({ migrate = true } = {}) {
    const { default: pg } = await import('pg');
    const ssl = process.env.PGSSLMODE === 'disable' ? false : process.env.DATABASE_SSL === '1' ? { rejectUnauthorized: false } : undefined;
    this.pool = new pg.Pool({ connectionString: this.connectionString, max: 10, ssl });
    // the database container may still be starting: retry for about a minute
    for (let attempt = 1; ; attempt++) {
      try {
        await this.pool.query('SELECT 1');
        break;
      } catch (err) {
        if (attempt >= 30) throw err;
        console.log(`waiting for the database (${attempt}/30): ${err.code || err.message}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (migrate) {
      const sql = await readFile(fileURLToPath(new URL('../db/schema.sql', import.meta.url)), 'utf8');
      await this.pool.query(sql);
    }
  }
  async createStudent(student, tokenHash) {
    await this.pool.query('INSERT INTO students (id, class_code, token_hash, data) VALUES ($1,$2,$3,$4)', [
      student.id,
      student.classCode,
      tokenHash,
      student,
    ]);
  }
  async getStudentByTokenHash(hash) {
    const r = await this.pool.query(
      `SELECT data FROM students WHERE token_hash = $1
       UNION ALL
       SELECT s.data FROM student_tokens t JOIN students s ON s.id = t.student_id WHERE t.token_hash = $1
       LIMIT 1`,
      [hash],
    );
    return r.rows[0]?.data ?? null;
  }
  async addToken(studentId, tokenHash) {
    await this.pool.query('INSERT INTO student_tokens (token_hash, student_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [tokenHash, studentId]);
  }
  async setKey(studentId, kind, keyHash) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM student_keys WHERE student_id = $1 AND kind = $2', [studentId, kind]);
      await c.query('INSERT INTO student_keys (key_hash, student_id, kind) VALUES ($1,$2,$3)', [keyHash, studentId, kind]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  }
  async getStudentByKey(kind, keyHash) {
    const r = await this.pool.query('SELECT s.data FROM student_keys k JOIN students s ON s.id = k.student_id WHERE k.key_hash = $1 AND k.kind = $2', [keyHash, kind]);
    return r.rows[0]?.data ?? null;
  }
  async getStudentByLtiKey(key) {
    const r = await this.pool.query("SELECT data FROM students WHERE data->>'ltiKey' = $1 OR data->'lti'->>'ltiKey' = $1 LIMIT 1", [key]);
    return r.rows[0]?.data ?? null;
  }
  async getStudentByGoogleKey(key) {
    const r = await this.pool.query("SELECT data FROM students WHERE data->'google'->>'userKey' = $1 LIMIT 1", [key]);
    return r.rows[0]?.data ?? null;
  }
  async findGoogleClasses(subTag) {
    const r = await this.pool.query("SELECT data FROM classes WHERE data->>'kind' = 'google' AND data->'googleRoster' ? $1", [subTag]);
    return r.rows.map((x) => x.data);
  }
  async upsertClass(code, patch) {
    const r = await this.pool.query(
      `INSERT INTO classes (code, data) VALUES ($1, $2)
       ON CONFLICT (code) DO UPDATE SET data = classes.data || EXCLUDED.data, updated_at = now()
       RETURNING data`,
      [code, { code, ...patch }],
    );
    return r.rows[0].data;
  }
  async getClass(code) {
    const r = await this.pool.query('SELECT data FROM classes WHERE code = $1', [code]);
    return r.rows[0]?.data ?? null;
  }
  async replaceClass(code, data) {
    const r = await this.pool.query('UPDATE classes SET data = $2, updated_at = now() WHERE code = $1 RETURNING data', [code, { ...data, code }]);
    return r.rows[0]?.data ?? null;
  }
  async listLtiStudents() {
    const r = await this.pool.query("SELECT data FROM students WHERE data ? 'lti' AND data->'lti' <> 'null'::jsonb");
    return r.rows.map((x) => x.data);
  }
  async rewriteStudent(student) {
    await this.pool.query('UPDATE students SET data = $2 WHERE id = $1', [student.id, student]);
  }
  async saveStudent(student) {
    await this.pool.query('UPDATE students SET data = $2, updated_at = now() WHERE id = $1', [student.id, student]);
  }
  async saveTask(task) {
    await this.pool.query(
      'INSERT INTO tasks (id, student_id, data) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data',
      [task.id, task.studentId, task],
    );
  }
  async getTask(id) {
    const r = await this.pool.query('SELECT data FROM tasks WHERE id = $1', [id]);
    return r.rows[0]?.data ?? null;
  }
  async addEvent(studentId, type, payload = {}) {
    await this.pool.query('INSERT INTO events (student_id, type, payload) VALUES ($1,$2,$3)', [studentId, type, payload]);
  }
  async listClass(classCode) {
    const r = await this.pool.query('SELECT data FROM students WHERE class_code = $1 ORDER BY created_at', [classCode]);
    return r.rows.map((x) => x.data);
  }

  // ----- one student's full record (per-student export) -----
  async getStudent(id) {
    const r = await this.pool.query('SELECT data FROM students WHERE id = $1', [id]);
    return r.rows[0]?.data ?? null;
  }
  async listTasks(studentId) {
    const r = await this.pool.query('SELECT data, created_at FROM tasks WHERE student_id = $1 ORDER BY created_at', [studentId]);
    return r.rows.map((x) => ({ ...x.data, createdAt: x.created_at.toISOString() }));
  }
  async listEvents(studentId) {
    const r = await this.pool.query('SELECT type, payload, at FROM events WHERE student_id = $1 ORDER BY at, id', [studentId]);
    return r.rows.map((x) => ({ type: x.type, payload: x.payload, at: x.at.toISOString() }));
  }

  // ----- teachers and classes -----
  async createTeacher({ id, name, keyHash, email = null, school = null, googleTag = null, updatesOff = false }) {
    await this.pool.query('INSERT INTO teachers (id, name, key_hash, email, school, google_tag, updates_off) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, name, keyHash, email, school, googleTag, updatesOff]);
  }
  async getTeacherByGoogleTag(tag) {
    const r = await this.pool.query(`SELECT ${TEACHER_COLS} FROM teachers WHERE google_tag = $1`, [tag]);
    return r.rows[0] ?? null;
  }
  async setTeacherGoogleTag(id, tag) {
    const r = await this.pool.query('UPDATE teachers SET google_tag = $2 WHERE id = $1', [id, tag]);
    return r.rowCount > 0;
  }
  async getTeacherByEmail(emailKey) {
    const r = await this.pool.query(`SELECT ${TEACHER_COLS} FROM teachers WHERE lower(email) = $1`, [emailKey]);
    return r.rows[0] ?? null;
  }
  async setTeacherEmail(id, email) {
    try {
      const r = await this.pool.query('UPDATE teachers SET email = $2 WHERE id = $1', [id, email || null]);
      return r.rowCount > 0;
    } catch (err) {
      if (err.code === '23505') return 'taken';
      throw err;
    }
  }
  async setTeacherUpdates(id, on) {
    const r = await this.pool.query('UPDATE teachers SET updates_off = $2 WHERE id = $1', [id, !on]);
    return r.rowCount > 0;
  }
  async listMailableTeachers() {
    const r = await this.pool.query('SELECT id, name, email FROM teachers WHERE email IS NOT NULL AND NOT updates_off ORDER BY created_at');
    return r.rows;
  }

  // ----- teacher sign-up requests -----
  async createTeacherRequest(r) {
    await this.pool.query('INSERT INTO teacher_requests (id, email_key, token_hash, created_at, data) VALUES ($1,$2,$3,$4,$5)', [
      r.id,
      r.email.toLowerCase(),
      r.tokenHash || null,
      r.createdAt,
      r,
    ]);
  }
  async getTeacherRequest(id) {
    const r = await this.pool.query('SELECT data FROM teacher_requests WHERE id = $1', [id]);
    return r.rows[0]?.data ?? null;
  }
  async getTeacherRequestByToken(tokenHash) {
    const r = await this.pool.query('SELECT data FROM teacher_requests WHERE token_hash = $1', [tokenHash]);
    return r.rows[0]?.data ?? null;
  }
  async updateTeacherRequest(id, patch) {
    const r = await this.pool.query(
      `UPDATE teacher_requests SET data = data || $2,
         token_hash = CASE WHEN $2::jsonb ? 'tokenHash' THEN $2::jsonb->>'tokenHash' ELSE token_hash END
       WHERE id = $1 RETURNING data`,
      [id, patch],
    );
    return r.rows[0]?.data ?? null;
  }
  async listTeacherRequests(limit = 100) {
    const r = await this.pool.query('SELECT data FROM teacher_requests ORDER BY created_at DESC LIMIT $1', [limit]);
    return r.rows.map((x) => x.data);
  }
  async countTeacherRequests(emailKey, since) {
    const r = await this.pool.query('SELECT count(*)::int AS n FROM teacher_requests WHERE email_key = $1 AND created_at >= $2', [emailKey, since]);
    return r.rows[0].n;
  }
  async deleteTeacherRequestsBefore(before) {
    return (await this.pool.query('DELETE FROM teacher_requests WHERE created_at < $1', [before])).rowCount;
  }
  async getTeacherByKeyHash(keyHash) {
    const r = await this.pool.query(`SELECT ${TEACHER_COLS} FROM teachers WHERE key_hash = $1`, [keyHash]);
    return r.rows[0] ?? null;
  }
  async getTeacher(id) {
    const r = await this.pool.query(`SELECT ${TEACHER_COLS} FROM teachers WHERE id = $1`, [id]);
    return r.rows[0] ?? null;
  }
  async listTeachers() {
    const r = await this.pool.query(
      `SELECT t.id, t.name, t.email, t.school, t.updates_off AS "updatesOff", t.max_classes AS "maxClasses", t.max_students AS "maxStudents", t.district_id AS "districtId", (t.google_tag IS NOT NULL) AS google, t.created_at AS "createdAt",
              (SELECT count(*)::int FROM classes c WHERE c.data->>'teacherId' = t.id::text AND coalesce(c.data->>'kind', '') <> 'sample') AS classes,
              (SELECT count(*)::int FROM students s JOIN classes c ON c.code = s.class_code WHERE c.data->>'teacherId' = t.id::text AND coalesce(c.data->>'kind', '') <> 'sample') AS students
       FROM teachers t ORDER BY t.created_at`,
    );
    return r.rows;
  }
  async setTeacherLimits(id, { maxClasses, maxStudents }) {
    const r = await this.pool.query('UPDATE teachers SET max_classes = $2, max_students = $3 WHERE id = $1', [id, maxClasses, maxStudents]);
    return r.rowCount > 0;
  }
  async setTeacherKey(id, keyHash) {
    const r = await this.pool.query('UPDATE teachers SET key_hash = $2 WHERE id = $1', [id, keyHash]);
    return r.rowCount > 0;
  }
  async setTeacherDistrict(id, districtId) {
    const r = await this.pool.query('UPDATE teachers SET district_id = $2 WHERE id = $1', [id, districtId]);
    return r.rowCount > 0;
  }

  // ----- districts -----
  async createDistrict({ id, name, ...settings }) {
    await this.pool.query('INSERT INTO districts (id, name, data) VALUES ($1,$2,$3)', [id, name, settings]);
  }
  #districtOut(row) {
    return row ? { ...row.data, id: row.id, name: row.name, createdAt: row.created_at?.toISOString?.() ?? row.created_at } : null;
  }
  async getDistrict(id) {
    const r = await this.pool.query('SELECT id, name, data, created_at FROM districts WHERE id = $1', [id]);
    return this.#districtOut(r.rows[0]);
  }
  async updateDistrict(id, { name, ...settings }) {
    const r = await this.pool.query(
      'UPDATE districts SET name = COALESCE($2, name), data = data || $3 WHERE id = $1 RETURNING id, name, data, created_at',
      [id, name ?? null, settings],
    );
    return this.#districtOut(r.rows[0]);
  }
  async listDistricts() {
    const r = await this.pool.query(
      `SELECT d.id, d.name, d.data, d.created_at,
              (SELECT count(*)::int FROM classes c WHERE c.data->>'districtId' = d.id::text) AS classes,
              (SELECT count(*)::int FROM students s JOIN classes c ON c.code = s.class_code WHERE c.data->>'districtId' = d.id::text) AS students
       FROM districts d ORDER BY d.name`,
    );
    return r.rows.map((x) => ({ ...this.#districtOut(x), classes: x.classes, students: x.students }));
  }
  async deleteDistrictData(id) {
    const r = await this.pool.query("SELECT code FROM classes WHERE data->>'districtId' = $1", [id]);
    let students = 0;
    for (const { code } of r.rows) students += await this.deleteClass(code);
    return { classes: r.rows.length, students };
  }
  async deleteDistrict(id) {
    const r = await this.pool.query('DELETE FROM districts WHERE id = $1', [id]);
    if (!r.rowCount) return false;
    await this.pool.query("UPDATE classes SET data = data - 'districtId', updated_at = now() WHERE data->>'districtId' = $1", [id]);
    await this.pool.query('UPDATE teachers SET district_id = NULL WHERE district_id = $1', [id]);
    return true;
  }
  async deleteTeacher(id) {
    const r = await this.pool.query('DELETE FROM teachers WHERE id = $1', [id]);
    if (!r.rowCount) return false;
    await this.pool.query("UPDATE classes SET data = data - 'teacherId', updated_at = now() WHERE data->>'teacherId' = $1", [id]);
    return true;
  }
  async createClass(code, data) {
    const r = await this.pool.query('INSERT INTO classes (code, data) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING RETURNING data', [code, { code, ...data }]);
    return r.rows[0]?.data ?? null;
  }
  async listClasses({ teacherId = null, districtId = null, includeUnregistered = false } = {}) {
    const r = await this.pool.query(
      `SELECT c.data, (SELECT count(*)::int FROM students s WHERE s.class_code = c.code) AS n
       FROM classes c WHERE ($1::text IS NULL OR c.data->>'teacherId' = $1) AND ($2::text IS NULL OR c.data->>'districtId' = $2)
       ORDER BY c.updated_at DESC`,
      [teacherId, districtId],
    );
    const out = r.rows.map((x) => ({ ...x.data, students: x.n }));
    if (includeUnregistered) {
      const u = await this.pool.query(
        'SELECT class_code AS code, count(*)::int AS n FROM students WHERE class_code NOT IN (SELECT code FROM classes) GROUP BY class_code ORDER BY class_code',
      );
      for (const x of u.rows) out.push({ code: x.code, kind: 'unregistered', students: x.n });
    }
    return out;
  }

  // ----- deletion (tasks, events, tokens and keys go with the student: ON DELETE CASCADE) -----
  async deleteStudent(classCode, id) {
    const r = await this.pool.query('DELETE FROM students WHERE id = $1 AND class_code = $2', [id, classCode]);
    return r.rowCount;
  }
  async deleteClass(code) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query('DELETE FROM students WHERE class_code = $1', [code]);
      await c.query('DELETE FROM classes WHERE code = $1', [code]);
      await c.query('COMMIT');
      return r.rowCount;
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  }
  async addAudit(actor, action, detail = {}) {
    await this.pool.query('INSERT INTO audit_log (actor, action, detail) VALUES ($1,$2,$3)', [actor, action, detail]);
  }
  async listAudit(limit = 100) {
    const r = await this.pool.query('SELECT at, actor, action, detail FROM audit_log ORDER BY at DESC LIMIT $1', [limit]);
    return r.rows;
  }

  // ----- retention (see README "Data retention") -----
  async applyRetention({ answersBefore, inactiveBefore, classesEndedBefore, auditBefore, classCodes = null }) {
    const out = { events: 0, tasks: 0, students: 0, classes: 0, classStudents: 0, audit: 0 };
    if (classCodes && !classCodes.length) return out;
    // $2 is null for the whole site, or the classes a district's own schedule covers
    const codes = classCodes ? [...classCodes] : null;
    if (answersBefore) {
      out.events = (
        await this.pool.query(
          'DELETE FROM events e WHERE e.at < $1 AND ($2::text[] IS NULL OR EXISTS (SELECT 1 FROM students s WHERE s.id = e.student_id AND s.class_code = ANY($2)))',
          [answersBefore, codes],
        )
      ).rowCount;
      out.tasks = (
        await this.pool.query(
          `DELETE FROM tasks t WHERE t.created_at < $1 AND NOT EXISTS (
             SELECT 1 FROM students s WHERE s.id = t.student_id
               AND (s.data->>'currentTaskId' = t.id::text OR s.data->'placement'->>'taskId' = t.id::text))
             AND ($2::text[] IS NULL OR EXISTS (SELECT 1 FROM students s WHERE s.id = t.student_id AND s.class_code = ANY($2)))`,
          [answersBefore, codes],
        )
      ).rowCount;
    }
    if (inactiveBefore) out.students = (await this.pool.query('DELETE FROM students WHERE updated_at < $1 AND ($2::text[] IS NULL OR class_code = ANY($2))', [inactiveBefore, codes])).rowCount;
    if (classesEndedBefore) {
      const r = await this.pool.query("SELECT code FROM classes WHERE data->>'endsOn' IS NOT NULL AND data->>'endsOn' < $1 AND ($2::text[] IS NULL OR code = ANY($2))", [classesEndedBefore, codes]);
      for (const { code } of r.rows) {
        out.classStudents += await this.deleteClass(code);
        out.classes++;
      }
    }
    if (auditBefore && !codes) out.audit = (await this.pool.query('DELETE FROM audit_log WHERE at < $1', [auditBefore])).rowCount;
    return out;
  }
  async close() {
    await this.pool?.end();
  }
}

export function makeStore(env = process.env) {
  return env.DATABASE_URL ? new PgStore(env.DATABASE_URL) : new MemoryStore();
}
