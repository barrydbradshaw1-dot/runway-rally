-- Pilot schema. Student state is stored as one JSONB document per student, which keeps the
-- pilot simple. Split into relational tables once the shape of the data settles.
-- No real names, emails or locations are collected: only a class code and a nickname.

CREATE TABLE IF NOT EXISTS students (
  id          uuid PRIMARY KEY,
  class_code  text NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS students_class_idx ON students (class_code);

CREATE TABLE IF NOT EXISTS tasks (
  id          uuid PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES students (id) ON DELETE CASCADE,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tasks_student_idx ON tasks (student_id, created_at DESC);

CREATE TABLE IF NOT EXISTS events (
  id          bigserial PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES students (id) ON DELETE CASCADE,
  type        text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}',
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_student_idx ON events (student_id, at DESC);

-- LTI (Brightspace and other LMS launches)
-- A student can have several sign-in tokens (one per device or launch).
CREATE TABLE IF NOT EXISTS student_tokens (
  token_hash  text PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES students (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_tokens_student_idx ON student_tokens (student_id);

-- One row per LMS course (class code derived from platform, deployment and course id).
CREATE TABLE IF NOT EXISTS classes (
  code        text PRIMARY KEY,
  data        jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS students_lti_idx ON students ((data->'lti'->>'ltiKey'));

-- Recovery codes (sign back in on a new device) and family progress links. Only hashes are stored,
-- and each student has at most one of each kind: making a new one replaces the old one.
CREATE TABLE IF NOT EXISTS student_keys (
  key_hash    text PRIMARY KEY,
  student_id  uuid NOT NULL REFERENCES students (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('recovery', 'progress')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_keys_student_idx ON student_keys (student_id, kind);

-- Teacher logins. Each teacher has their own key (only its hash is stored) and sees only their own
-- classes. ADMIN_TOKEN stays with the owner of the server.
CREATE TABLE IF NOT EXISTS teachers (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  key_hash    text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS classes_teacher_idx ON classes ((data->>'teacherId'));
-- Per-teacher limits set by the owner. NULL means the server default (TEACHER_MAX_CLASSES,
-- TEACHER_MAX_STUDENTS).
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS max_classes integer;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS max_students integer;
-- A teacher's email (from the sign-up form, or added by the owner) for their key and for updates.
-- updates_off: they unsubscribed from updates. Account emails, like a new key, still go.
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS updates_off boolean NOT NULL DEFAULT false;
-- the school a teacher named when they signed up (shown to the owner in /admin)
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS school text;
CREATE UNIQUE INDEX IF NOT EXISTS teachers_email_idx ON teachers (lower(email)) WHERE email IS NOT NULL;

-- Requests for a teacher key from the public form, and requests for a new key. Only a hash of the
-- emailed link is kept. Deleted after TEACHER_REQUEST_KEEP_DAYS (90).
CREATE TABLE IF NOT EXISTS teacher_requests (
  id          uuid PRIMARY KEY,
  email_key   text NOT NULL,
  token_hash  text UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  data        jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS teacher_requests_email_idx ON teacher_requests (email_key, created_at);
CREATE INDEX IF NOT EXISTS teacher_requests_created_idx ON teacher_requests (created_at);

-- What was deleted, when and by whom (counts only, never student data). Kept as proof that a
-- school's deletion request was carried out.
CREATE TABLE IF NOT EXISTS audit_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS events_at_idx ON events (at);
CREATE INDEX IF NOT EXISTS tasks_created_idx ON tasks (created_at);
CREATE INDEX IF NOT EXISTS students_updated_idx ON students (updated_at);

-- Districts (made by the owner). A class belongs to at most one district (classes.data->>'districtId'),
-- so one district's data can be found and deleted together when its agreement ends. A district can
-- also turn off family progress links and students deleting their own data for all its classes.
CREATE TABLE IF NOT EXISTS districts (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS classes_district_idx ON classes ((data->>'districtId'));
-- New classes a teacher makes go into the teacher's district.
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS district_id uuid;

-- Google sign-in (see src/google/google.js). A teacher who signs in with Google is linked by a keyed
-- hash of their Google account ID, never the ID itself. Students are found by a hash kept in their data.
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS google_tag text;
CREATE UNIQUE INDEX IF NOT EXISTS teachers_google_idx ON teachers (google_tag) WHERE google_tag IS NOT NULL;
CREATE INDEX IF NOT EXISTS students_google_idx ON students ((data->'google'->>'userKey'));
