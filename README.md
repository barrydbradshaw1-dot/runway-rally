# Runway Rally (starter)

A mobile-first math game for students: solve math commissions, earn fashion pieces that go straight onto your designer.
This is the pilot starter for the design in the Runway Rally Game Design Document.

**What works now**
- Browser client (installable PWA): sign in with class code + nickname, pick a themed commission, number pad, layered hints, retries, Thread rewards, a new piece to wear after each good commission (put on right away, kept in the wardrobe), skill pieces that unlock with mastery.
- Server-side grading and rewards. Answers never reach the client.
- Adaptive engine v2 (see "How it teaches" below): 37 skills tied to Georgia's grade 6 to 8 math standards (with grade 3 to 5 foundation skills included for placement and catch-up), a short skills check that places each student, worked examples, steadier difficulty, mistake-specific feedback, spaced review, and prerequisite repair after repeated misses. The interest model still follows which areas the student picks (with 20% exploration).
- **My look**: students design their designer by picking features directly: 20 skin tones, 6 face shapes, eye shape and colour, brows, nose, lips, 18 hair styles from straight to coily (locs, braids, twists, afros and more), 8 head coverings (hijab, turban, head wrap, gele and others), glasses, earrings, freckles and vitiligo, and 15 classic styles from around the world, each in a traditional form and a modern take. The look is saved with the student's progress (no race or ethnicity label is ever asked for or stored, and no camera or photo is used). Earned items layer on top and can be taken off in the Wardrobe.
- Sign-in code (`RR-XXXX-XXXX`) so progress follows the student to a new device, and a private read-only family progress page at `/progress/`.
- **Teacher console** at `/admin/`: each teacher signs in with their own key, creates classes (each gets a code that can't be guessed), can delete a student or a whole class, and can close a class to new students. Inside a class they see a mastery heat map by skill, accuracy, favorite game areas, suggested small groups, who has not started, sorting, auto-refresh, CSV export, and per student: rename, download everything kept about them (JSON), or delete. A skill is flagged only after 2+ answers with mastery under 40%, or 3 misses in a row. Skills not yet tried are never flagged.
- Privacy: a public privacy policy at `/privacy/` linked from the sign-in screen, the For grown-ups menu and the console; teachers confirm their school's approval for each class; a nickname filter; a written retention schedule; deletion; per-student export; encrypted backups and rotated logs. See "Privacy controls" below.
- Postgres storage (or an in-memory store for development), Docker Compose with automatic HTTPS, backup and restore scripts.

**Not built yet (see the GDD roadmap)**: OneRoster / SSO, offline play queue, real art and audio (the avatar is placeholder SVG drawn in code), content authoring tools, native store builds.

## Run it locally (no database needed)

```bash
cd api
npm install
npm test            # unit tests + API tests
npm start           # http://localhost:3000  (memory store, admin token "dev-admin")
```

Run the API tests against a real Postgres: `TEST_DATABASE_URL=postgres://user:pass@host/db node --test test/api.test.js`

Teacher console: open `http://localhost:3000/admin/` and sign in with `dev-admin` (the owner token in development). Create a class there, or add a teacher and sign in with their key. Students join at `http://localhost:3000/` with the class code the console shows.

The same data as JSON:
```bash
curl -H "x-admin-token: dev-admin" http://localhost:3000/api/admin/class/MATH-7A
```

## Deploy to a DigitalOcean droplet

1. **Point DNS**: an A record for your hostname (for example `rally.example.com`) to the droplet IP. Add the same for `www.` your hostname if you want it to work too; Caddy redirects it to the main address.
2. **Harden once, as root**: `bash scripts/setup-droplet.sh` installs Docker, enables the firewall (22, 80, 443), fail2ban, and creates a non-root `rally` user. Open a second terminal and confirm `ssh rally@<ip>` works before closing the root session.
3. **As `rally`**: clone the repo, `cp .env.example .env`, and fill it in (`DOMAIN`, `ADMIN_TOKEN`, database option A or B).
4. **Start**: `bash scripts/deploy.sh`. Caddy gets the HTTPS certificate automatically.
5. **Before any real student signs in**: set `BACKUP_PASSPHRASE` in `.env` (see "Backups"), run `bash scripts/backup.sh` then `bash scripts/restore-test.sh`, and schedule the backup with cron. Managed Postgres users rely on the provider's backups and should test a restore there.

Update later with `git pull && bash scripts/deploy.sh`.

Database choice: bundled Postgres (`--profile localdb`, the default when `.env` points at host `db`) or DigitalOcean Managed Postgres (recommended for real classrooms because backups and patching are handled).

## Brightspace (D2L) setup, LTI 1.3

Runway Rally speaks LTI 1.3 Advantage. Students open it from a Brightspace course and are signed in with no password, no class code and no nickname screen. Instructors who open it land on the teacher console for that one course. Finishing a commission posts a grade to the Brightspace gradebook, and the console shows how many enrolled students have opened the game.

What the tool stores: a keyed hash of the Brightspace user and course, an encrypted copy of the user ID and the course's roster and grade addresses (Brightspace needs those back to receive grades), a nickname like `Designer 4821`, and game progress. Raw Brightspace user and course IDs are never written to the database. The key comes from `LTI_DATA_KEY` if set (`openssl rand -base64 32`), or else is derived from `LTI_PRIVATE_KEY_B64`, so changing either means the next launch writes fresh values (nothing is lost, but grades for a student wait for their next launch). Servers that stored raw IDs before this version are converted when the API starts.

A platform in `LTI_PLATFORMS` may carry `"districtId"` (a district's id from the owner's **Districts** panel); its courses are then put in that district. **No names or emails are stored** unless you set `LTI_STORE_NAMES=1`, which keeps only `Given F.` (first name and last initial) as the nickname.

### 1. Prerequisites

- The API must be reachable over **https** (Caddy does this for you once `DOMAIN` points at the droplet).
- Generate a signing key once and keep it. Brightspace caches your public key, so changing it breaks launches until the tool is re-registered.

```bash
openssl genrsa 2048 | base64 -w0        # paste the single line into LTI_PRIVATE_KEY_B64
openssl rand -hex 32                    # paste into LTI_SESSION_SECRET
```

### 2. Register the tool in Brightspace (admin)

In Brightspace go to **Admin Tools > Manage Extensibility > LTI Advantage > Register Tool**, choose **Standard**, and fill in the values from `https://YOUR-DOMAIN/lti/info` (it lists them):

| Brightspace field | Value |
|---|---|
| Domain | `https://YOUR-DOMAIN` |
| Redirect URLs | `https://YOUR-DOMAIN/lti/launch` |
| OpenID Connect Login URL | `https://YOUR-DOMAIN/lti/login` |
| Keyset URL | `https://YOUR-DOMAIN/lti/jwks.json` |
| Extensions | **Assignment and Grade Services** and **Names and Role Provisioning Services** |
| Roles | Send the Learner, Instructor, and Teaching Assistant roles |

Save, then create a **Deployment** for the tool: pick the org units (courses or the whole district) that may use it and tick the same two extensions. Add a **Link** to the deployment (for example "Runway Rally") and give it the launch URL `https://YOUR-DOMAIN/lti/launch`. Instructors then add the link to a course module as an external learning tool.

Brightspace now shows the values the tool needs. Copy them down:

- **Client ID**, **Deployment ID**
- Issuer (your Brightspace URL, for example `https://yourdistrict.brightspace.com`)
- **OpenID Connect Authentication Endpoint**, **Keyset URL** (the platform's), **OAuth2 Access Token URL** and **OAuth2 Audience**

### 3. Configure the server

Add to `.env` on the droplet (see `.env.example`), then `./scripts/deploy.sh`:

```bash
LTI_TOOL_URL=https://YOUR-DOMAIN
LTI_PRIVATE_KEY_B64=...
LTI_SESSION_SECRET=...
LTI_PLATFORMS=[{"issuer":"https://yourdistrict.brightspace.com","clientId":"CLIENT_ID","deploymentIds":["DEPLOYMENT_ID"],"authUrl":"https://YOUR-BRIGHTSPACE/d2l/lti/authenticate","tokenUrl":"https://auth.brightspace.com/core/connect/token","audience":"https://api.brightspace.com/auth/token","jwksUrl":"https://YOUR-BRIGHTSPACE/d2l/.well-known/jwks"}]
```

Use the exact endpoint values Brightspace shows you for the three URLs and the audience, because they differ by region and hosting. The platform URLs must be https, and the tool refuses to call any roster or grade URL that is not on the same hosts as the issuer, auth and keyset URLs (add extra hosts with `"serviceOrigins": ["https://..."]` if D2L serves those from a different host). To run several districts, put more objects in the array. If you prefer a file, set `LTI_CONFIG_FILE` to a JSON path instead.

Check it: `curl https://YOUR-DOMAIN/lti/jwks.json` should return one public key, and `curl https://YOUR-DOMAIN/lti/info` lists the registration values.

### 4. Grades

`LTI_SCORE_MODE=completion` (default) sends `finished commissions x 20`, capped at 100. This grades effort, so a student who is still struggling can earn full marks by practicing. `LTI_SCORE_MODE=mastery` sends average mastery (0 to 100) across the skills the student has tried. The first grade creates one "Runway Rally practice" grade column per course and link (out of 100). Make sure the deployment has the grade extension ticked, otherwise nothing is sent. Grade failures are logged and never interrupt play.

### 5. How it fits together

| Step | What happens |
|---|---|
| Launch | Brightspace calls `/lti/login`, the tool redirects back with a one-time `state` and `nonce`, and Brightspace posts a signed token to `/lti/launch`. |
| Checks | RS256 signature against the platform keyset, issuer, audience, expiry, nonce, one-time state, registered deployment, message type, version and role. Anything else is refused with a plain message. |
| Class | One class per Brightspace course, with code `LTI-XXXXXXXX` derived from issuer, deployment and course. |
| Students | A fresh session token is handed to the browser in the URL fragment, which is never sent to a server or logged. Progress follows the Brightspace user across launches and devices. |
| Teachers | A signed 8-hour session scoped to that one course, so an instructor can never see another course. `ADMIN_TOKEN` is the server owner's and sees every class. |
| Roster | The console shows `X of Y enrolled students have opened Runway Rally` from the Brightspace roster (counts only, refreshed every 5 minutes). |

Not supported yet: Deep Linking (add the tool as a link rather than choosing content), and per-assignment grade columns beyond one per link.

### 6. Troubleshooting

- **"This platform is not registered"**: `issuer` or `clientId` in `LTI_PLATFORMS` does not match what Brightspace sends.
- **"This deployment is not registered"**: add the Deployment ID to `deploymentIds`.
- **"The launch could not be verified"**: the platform keyset URL is wrong or Brightspace rotated keys (keys are refetched automatically on an unknown key id).
- **Blank page in the course**: the page must be allowed to load inside the Brightspace frame. The server sets `frame-ancestors` to your platform origins automatically, so check that `issuer` and `authUrl` have the right hosts.
- **No grades**: check the deployment has Assignment and Grade Services ticked and `docker compose logs api` for `grade passback failed`.
- **Launches fail after restart**: you did not set `LTI_PRIVATE_KEY_B64`, so a temporary key was used. Set it and re-save the tool in Brightspace.

Tested against a simulated Brightspace (`api/test/lti.test.js`: fake keyset, token, roster and grade endpoints). **Run one real launch in a sandbox course before a pilot**, since D2L's exact endpoint values and role names are only visible in your own tenant.

## Google Classroom setup

Teachers sign in with their school Google account, pick their Google Classroom classes and bring in the rosters. Each class gets a link (`/google/student?class=GC-XXXXXXXX`) the teacher posts in Google Classroom; students open it and sign in with their school Google account. Only students on the imported roster get in. This is plain Google sign-in plus the Classroom API, not a Classroom add-on, so there is no Marketplace listing and no grade pass-back yet.

It is **off** until `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are both set in `.env`.

What it asks Google for:

| Who | Scopes |
|---|---|
| Teacher | `openid email profile classroom.courses.readonly classroom.rosters.readonly` |
| Student | `openid` only (no name or email) |

What it stores: for teachers, name, email and a keyed hash of the Google account ID; for classes, the class name, a keyed hash of the course ID and a keyed hash of each enrolled student's Google ID; for students, a keyed hash of their Google ID, a made-up nickname and game progress. Raw Google IDs, student names and emails are never stored. The teacher's Google access token (about an hour) is kept only in memory and no refresh token is requested, so after a restart or an hour the teacher signs in with Google again to import or re-read a roster. The hash key is `GOOGLE_DATA_KEY` (`openssl rand -base64 32`). **Set it once and keep it**: changing it means students are not recognised and new student records are made.

Teacher accounts follow the same rule as the key form: a Google account on a known school domain (`k12.xx.us`, `.edu`, or anything in `SCHOOL_DOMAINS`) becomes a teacher account; an existing teacher whose email matches is linked; personal Gmail is refused. Any other domain (often a district's own, such as `gcpsk12.org`) also becomes a teacher account and the owner gets a "New teacher" email, unless `TEACHER_AUTO_APPROVE_ALL=0` or `TEACHER_SCHOOL_LIST_ONLY=1`, in which case it is told to ask for a key first.

### Google Cloud steps (owner, once)

1. In the Google Cloud console, create a project for Runway Rally and enable the **Google Classroom API**.
2. **Google Auth Platform > Branding**: app name, support email, the home page `https://YOUR-DOMAIN/`, the privacy policy `https://YOUR-DOMAIN/privacy/`, and `YOUR-DOMAIN` as an authorized domain (verify it in Search Console).
3. **Audience**: External. While it is in Testing, add the Google accounts you test with as test users.
4. **Data access**: add the scopes in the table above.
5. **Clients > Create client**: type Web application, authorized redirect URI `https://YOUR-DOMAIN/google/callback`.
6. Put the values in `/root/runway-rally/.env` and deploy:
   ```
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_DATA_KEY=<output of openssl rand -base64 32>
   ```
7. When it works with your test accounts, submit the app for verification (the Classroom scopes need it). Google asks for a short unlisted YouTube video showing the sign-in and how each scope is used. Until verified, users see an "unverified app" screen and the app is capped at 100 users.
8. Each district's Google Workspace admin must allow the app for students under 18 (**Admin console > Security > API controls > App access control**, search for the client ID, mark it trusted or limited). Until they do, students see "Access blocked: Your institution's administrator needs to review Runway Rally".

Tested against a simulated Google (`api/test/google.test.js`: fake keyset, token and Classroom endpoints). Try it with a Google Workspace for Education test domain before a pilot.

## Phone apps (iPhone and Android)

`mobile/` holds the iPhone and Android apps, built with Capacitor. They carry the student game from `web/` inside the app and talk to this server, so **deploy the server first** (the API now answers the apps' origins, `APP_ORIGINS`, and has `DELETE /api/me` for "Delete my data"). Build steps, store rules and publishing steps are in [mobile/README.md](mobile/README.md).

## How it teaches

The learning design follows well-established findings: start where the student is, show a worked example before practice, keep success around 70 to 85 percent, give feedback on the actual mistake, space review out over days, and keep sessions short.

- **Skill map.** 37 skills in a prerequisite graph, from times tables through grade 8: exponents, square roots, scientific notation, equations with x on both sides, slope, linear functions and trend lines, systems of equations, the Pythagorean theorem, and volumes of cylinders, cones and spheres. A skill opens when every prerequisite reaches 40 percent. Answers can be whole numbers, negatives, decimals or fractions; fraction-only problems explain kindly when a fraction is not in lowest terms.
- **Georgia standards.** Every skill lists the Georgia K-12 Mathematics Standards it practices (`codes` in `api/src/skills.js`) and the grade where Georgia first teaches it. Students never see codes; the family page and teacher console do. Codes were checked in November 2026 against GaDOE's grade 5 and grade 7 curriculum maps, the K-8 standards document (2021) including its grade 8 section, and the CASE registry at case.georgiastandards.org. Grade 8 matters most: Georgia requires at least Developing Learner on the grade 8 Milestones math test for promotion to grade 9.

  | Grade | Standards covered |
  | --- | --- |
  | 3 to 5 foundations | 3.PAR.3, 3.NR.4, 4.NR.4, 5.NR.3, 5.NR.4 |
  | 6 | 6.NR.1, 6.NR.3, 6.NR.4, 6.PAR.6, 6.PAR.7, 6.PAR.8, 6.GSR.5 |
  | 7 | 7.NR.1, 7.PAR.2, 7.PAR.3, 7.PAR.4, 7.GSR.5, 7.PR.6 |
  | 8 | 8.NR.1, 8.NR.2, 8.PAR.3, 8.PAR.4, 8.FGR.5, 8.FGR.6, 8.FGR.7, 8.GSR.8 |

  Every grade 8 standard has at least one skill. Not covered yet: grade 7 sampling (part of 7.PAR.4), graphing proportional relationships, angle relationships and cross sections (7.GSR.5), and the parts of grade 8 that need drawing rather than a typed answer (sketching graphs, scatter plots, proofs of the Pythagorean theorem).
- **Skills check.** Up to 18 questions, foundations first, no hints and no score, with a "Not sure yet" button. A right answer marks that skill and everything under it as known; a miss (confirmed by a second question on skills many others depend on) marks it and everything built on it as a gap, so a struggling student answers only a few questions. Known skills start at 65 percent, gaps at 20 percent.
- **Worked example.** The first time a student meets a skill at a new level, they see one solved step by step before trying one. After that, the "👀 Watch one first" button on any practice problem shows another solved problem of the same kind and level (never the one on screen), as often as they want.
- **Difficulty.** Two misses in a row step down a level, two clean wins step up, and mostly-wrong recent work drops to confidence builders. Easy problems can show at most 60 percent mastery and medium 85 percent, so a skill only reads as mastered after hard problems.
- **Feedback.** Each generator lists likely wrong answers with a short explanation (for example, adding denominators). Sign slips and decimal-place slips are caught for every skill. After two misses they see every step.
- **Spaced review.** A missed skill comes back the next day; clean reviews space out to 3, 7 and 21 days. The 3rd and 5th problems of a commission can be review from another skill. A skill left alone for two weeks fades by 10 points (never below 45 percent) and is queued for review.
- **Rewards tied to learning, never random.** A new piece needs 3 of 5 right or a real mastery gain; otherwise the student still earns Thread for effort and a tip on how to earn the next piece. Pieces come in a fixed order (37 pieces, then each in other colours), so there are no random draws or duplicates.
- **Session length.** After 3 commissions or about 20 active minutes in a day they get one wrap-up screen with the day's totals and streak. They can keep playing.
- **Family page.** "For grown-ups" on the home screen makes a private link (`/progress/#k=...`). It shows minutes and days this week, accuracy, what improved, what they are working on and what could use a hand. The key stays in the link fragment and is sent only in a header; making a new link turns the old one off.

### New endpoints

| Method and path | Purpose |
| --- | --- |
| `POST /api/session` | now also returns `recoveryCode` |
| `POST /api/session/recover` `{code}` | sign in with a recovery code (10 tries a minute per IP) |
| `POST /api/recovery-code` | issue a new code; the old one stops working (not for Brightspace or Google students) |
| `POST /api/placement/start` `{restart?}` | start or resume the skills check |
| `POST /api/placement/answer` `{taskId, answer, skip?}` | answer or skip; returns the next question or a summary |
| `POST /api/placement/skip` | do the check later |
| `POST /api/progress-link` | make a family link; the old one stops working |
| `GET /api/progress` with header `x-progress-key` | read-only family summary (60 a minute per IP) |
| `DELETE /api/me` `{confirm: nickname}` | the student deletes all of their own data ("Delete my data" under For grown-ups); logged without names |
| `POST /api/admin/sample-class` `{reset?}` | make (or start over) this teacher's sample class of made-up students |
| `POST /api/admin/sample-class/playtest` `{classCode?}` | a new playtest bot and its one-time link (`/#playtest=CODE`), in the sample class or one of the caller's own classes |
| `POST /api/playtest/claim` `{code}` | the playtest tab trades the one-time link for the bot's sign-in (20 a minute per IP) |

The client sends `x-tz-offset` (minutes behind UTC) so days and streaks follow the student's clock. Recovery and progress keys are stored as SHA-256 hashes in the new `student_keys` table (`api/db/schema.sql`), which the server creates on start. Students saved before this version are upgraded in place the next time they load.

## Layout

```
api/src/skills.js     skill graph and problem generators (templates, fresh variants)
api/src/adaptive.js   mastery, difficulty, repair, interest model
api/src/logic.js      commissions, grading, rewards, unlocks
api/src/server.js     HTTP API + static files, rate limiting, security headers
api/src/store.js      memory and Postgres storage
api/db/schema.sql     tables (student state as JSONB for the pilot)
web/                  student PWA (no build step)
web/admin/            teacher console (web/admin/prospects/: owner's sales targets)
api/src/prospects.js  sales targets: district and school data, pitch writer; states.js has the standards
api/tools/            build-school-data.mjs, the data builder for sales targets
web/progress/         read-only family progress page
mobile/               iPhone and Android apps (Capacitor), see mobile/README.md
scripts/              droplet setup, deploy, backup, restore test
```

## Adding content

- New math skill: add a generator in `skills.js`, register it in `SKILLS` with its prerequisites, add tests.
- New piece to wear: add it to `REWARD_ITEMS` (or `SKILL_ITEMS`) in `web/items.js` and draw it in `ITEM_ART` in `web/avatar.js`. A test checks every piece has art.
- A generator returns `answer` (a number), `answerText` (how it is written, such as `3/4` or `-2`), three hints whose last one states `answerText`, and `mistakes` (likely wrong answers with a short explanation). Set `requireFraction` when the answer must be a fraction. The test suite checks every skill, level and theme across hundreds of seeds.

## Spanish help ("Ver en español")

Off by default. A teacher turns it on per class in the console (Class data, "Turn on Spanish help"). Then every problem shows a **Ver en español** button. With it on, the student sees the problem in Spanish with the English underneath, plus Spanish hints, feedback and worked steps, Spanish read-aloud (es-US voice), and the problem-screen buttons in Spanish. The student's choice is remembered on that device. The teacher console, menus, avatar and rewards stay in English.

- English problems live in `api/src/skills.js`, Spanish in `api/src/skills.es.js`. Each Spanish generator mirrors the English one and draws its random numbers in the same order, so both languages show the same problem with the same answer.
- **When you change a generator's math in skills.js, make the same change in skills.es.js.** `api/test/spanish.test.js` checks every skill, level and theme across many seeds and fails if the numbers, answers or mistakes ever differ, or if any Spanish line is missing.
- Numbers keep US style in both languages (12.50, 1,500), as in Mexico and Central America. A student who types a decimal comma (2,5) is read as 2.5; 1,200 still means twelve hundred.
- The Spanish was machine-drafted (Nov 2026) and needs a bilingual math teacher's review before students rely on it.

## Homework practice (teacher assignments)

A teacher can turn their own assignment into a commission. In the teacher console, open a class and use **Homework practice → Add an assignment**: type each problem and its answer, or (when photo reading is on) take a photo of a blank copy and let the AI find the problems. The teacher checks every question, answer and skill before saving, and ticks "Students can see it now" when it is ready. Students see it under "From your teacher" on their home screen and play it like any commission, with the same hints and rewards.

- Only problems with a single-number answer (12, -3, 4.5, 3/4) can be practiced. Word answers, drawings and multi-part answers are listed as left out.
- The server rechecks the arithmetic the AI wrote down and flags any answer that does not match, or that the AI marked as unsure.
- A student's game uses a copy of the problems, so editing or hiding an assignment never breaks a game in progress.
- Up to 30 assignments per class and 25 problems per assignment.

**Photo reading is off until you add a key.** Typing problems works without it. To turn photos on, add these to `.env` and run the deploy again:

```
ANTHROPIC_API_KEY=sk-ant-...
# optional: HOMEWORK_AI_MODEL=claude-sonnet-5-5
# optional: HOMEWORK_DAILY_LIMIT=200
```

Each photo is one call to Anthropic's API (roughly 1 to 3 cents a page on Claude Sonnet 5.5), billed to the key's account. `HOMEWORK_DAILY_LIMIT` caps photos per day for the whole server (default 200), and each teacher can read at most 20 photos in 10 minutes. The photo is never saved or logged; the audit log records only how many problems were found. Anthropic's commercial terms (checked Nov 30, 2026): API inputs are deleted within 30 days unless flagged for a usage-policy violation (kept up to 2 years) or the law requires more, and aren't used for training. The privacy policy says this. A zero data retention agreement with Anthropic would remove the 30 days; ask Anthropic before relying on it, then update the policy.

## Answer sounds

When a student checks an answer they hear a soft two-note chime if it is right, or a low, gentle two-note dip if it is not (it means "try again", not a buzzer). Number pad keys make a tiny tick. Skills-check answers get only the tick, so the check still gives nothing away.

All sounds are made in code with Web Audio (`web/sound.js`): no sound files, nothing loaded from another site, nothing to license. Each lasts under half a second and stays quiet. A "🔊 Sound on / 🔇 Sound off" switch sits in the top bar of the practice, answer and skills-check screens ("Con sonido / Sin sonido" when the student is viewing Spanish), and the choice is remembered on that device. If a browser blocks sound or has no Web Audio, play simply carries on without it.

## Teachers, classes and deleting data

- **Owner:** whoever holds `ADMIN_TOKEN`. Signs in to `/admin/` with it, adds teachers (each gets a key shown once), issues a teacher a new key, removes a teacher, and sees every class.
- **Teacher:** signs in with their own key, creates classes, and sees only their own. Removing a teacher ends their access; their classes stay and the owner can hand them to someone else.
- **Teacher limits:** so free teacher keys can't be stretched across a whole school, each key holds at most `TEACHER_MAX_CLASSES` classes (default 5) and `TEACHER_MAX_STUDENTS` students across all its classes (default 150). Set either in `.env`; 0 turns it off. A teacher sees "Using 3 of 5 classes · 120 of 150 students" in the console. A 6th class is refused with a note to delete one they no longer use; a student joining once the teacher is full is told the class is full and to ask their teacher (students already in keep playing). Deleting a class or a student who left makes room. The owner has no limits and can still make or hand over classes for any teacher. The **Limits** button beside a teacher sets their own numbers (empty goes back to the default, 0 means no limit), and the change is in the audit log. Brightspace courses are not limited.
- **Deleting a student:** the Delete button on that student's row removes the student, their answers, tasks, sign-in and recovery codes, and family link.
- **Deleting a class:** type the class code under Class data and press Delete. Every student in it goes with it. This is how to meet a school's deletion request (Georgia's Student Data Privacy Act asks for 45 days).
- **Student link and trying it yourself:** a class with a code shows a **Student link** panel: `https://<your domain>/#class=CODE` opens the game with the code already filled in (the code stays in the fragment, so it is not sent with the page request), plus a **Play as a student** button that opens it in a new tab. The test player shows on the class list like any student.
- **Sample class (made-up students):** **Add a sample class** under *Sample class and playtest* on the classes screen gives a teacher (or the owner) one class of eight made-up students with made-up progress, so every part of the console has something in it: a strong student, one who needs support, one stuck right now, one gone quiet and one not started. No one can join it (kind `sample`), it never counts toward the teacher limits or the owner's teacher counts, it can't go into a district or to another teacher, its students have no sign-in codes, and the owner's list leaves out teachers' sample classes. **Start the sample over** replaces its students with a fresh set. Removing a teacher removes their sample class. `api/src/sample.js` makes the students by playing the real game rules.
- **Run playtest:** on the classes screen, in the sample class and beside **Play as a student**, it opens a new tab where a made-up student (*Playtest bot 1*, *2*, ...) starts playing by itself as soon as the button is pressed while the teacher watches: it comes with a look, a world and the skills check put off, and goes straight into a job, then keeps playing job after job until the teacher presses Stop (a visitor's Watch a playtest on /welcome takes a break after 10 jobs), pressing the same buttons a student would, with each tap ringed and a small box in the bottom-left corner saying what it is doing, so nothing covers the game (check boxes for Sound, Pause, Slow and Fast, where neither Slow nor Fast is normal speed, plus a small Stop that turns into Keep playing; "–" shrinks the box to its title. Browsers keep a page silent until a real click, which the bot's taps are not, so the answer sounds start once the watcher ticks Sound or clicks anywhere on the page). It asks for a hint, gets one wrong to show the feedback, and watches a solved example. A dropdown beside the button picks where it plays: the sample class (the newest 3 bots are kept) or one of the teacher's own classes made here, where it shows on the list next to the real students (one bot per class; a new run replaces it). Its progress shows there as it plays. The tab gets a one-time link (`/#playtest=CODE`, 10 minutes, kept only in server memory), keeps its sign-in in memory so the teacher's own browser storage is untouched, and only a made-up student's problems carry their answer (`task.demo`); a real student's never do.
- **State standards (teacher):** each class has a **State standards** panel where the teacher picks her state (all 50 and DC) and, optionally, her district and school from the NCES lists already in `api/data/schools/` (18,222 districts and 99,073 schools, no new data). Codes in the console, weekly reports and family pages switch to that state's, by the same rules as a district's state below. Her next class starts with the same choice. A district the owner set wins over the teacher's pick.
- **Districts (owner):** the **Districts** panel adds a district (pick its state, then the district from that state's NCES list in `api/data/schools/`, or type a name that isn't listed) and puts classes in it, one by one (District column) or by setting a teacher's district, which moves that teacher's untagged classes and every class they make later. Per district, the owner can turn off **family links**, **students deleting their own data** and **homework photo reading** for every class in it; set **Spanish first** as every student's starting language (a teacher's choice for one student still wins); set **Keep data** to a number of days, which deletes answers, inactive students and ended classes sooner than the site schedule (never later); and pick the district's **state standards** for the codes shown in the console, weekly reports and family pages. Georgia districts see Georgia codes; Common Core states see Common Core codes under the state's name; states that adapted Common Core see Common Core codes, labeled as such; states with their own standards (other than Georgia) see skill names only until someone maps their codes. A district with no state shows Georgia codes. Each change is in the audit log, and **Delete all data** removes every class in the district and all its students at once (type the district's name to confirm). A teacher can turn either switch off for one class under the class's Manage panel; a class allows a feature only if both the class and its district do.
- **Audit log:** each deletion, rename, export, retention run and teacher change is logged with counts only, never nicknames. The owner can read it at `GET /api/admin/audit`.

## Teacher sign-up and email

Teachers get a free key on their own, without the owner handing each one out.

1. A teacher fills in the form at **`/teachers/`** (linked from the console's sign-in screen and the teacher FAQ at **`/faq/`**): name, school, school email, grade they teach, and a box confirming they teach or work at a school.
2. Runway Rally emails a link. They open it and press **Confirm** (a press, because some school email filters open every link to scan it).
3. **School addresses get their key right away**, by email, with how to start: sign in at `/admin/`, create and name a class, share the code. School means a public district address (`name@gwinnett.k12.ga.us`, any `k12.xx.us`), a `.edu` address, or a domain on your `SCHOOL_DOMAINS` list (for districts like `cobbk12.org` or `fultonschools.org` that don't use k12.xx.us).
4. **Personal email is refused at the form.** Gmail, Yahoo, Outlook.com, iCloud, AOL, Proton and other free or internet-provider addresses (a built-in list in `api/src/teacher-signup.js`, plus your `PERSONAL_EMAIL_DOMAINS`) get "please use your school email address" and nothing is saved. Older personal requests still in the queue can only be turned down.
5. **Any other domain gets a key automatically too** once confirmed, because many districts use their own domain (`gcpsk12.org`, `cobbk12.org`). This means anyone with a working business or other non-personal address can get a key, so for each one the owner gets a "New teacher" email (to `OWNER_EMAIL`) with the name, school and email. Every teacher shows under **Teachers** in the console with their school, email and the date they were added, and **Remove** ends their key. Two switches tighten this:
   - `TEACHER_AUTO_APPROVE_ALL=0`: those addresses wait for you under **Teacher requests**, marked "not a known school domain". **Approve** emails them a key; **Turn down** sends a polite note (only if they confirmed their address) with an optional line from you. Add a district's domain to `SCHOOL_DOMAINS` so its teachers get keys on their own.
   - `TEACHER_SCHOOL_LIST_ONLY=1`: refuse every domain that isn't k12.xx.us, .edu or on `SCHOOL_DOMAINS` at the form; those teachers are told to email you.

   The sign-up page and FAQ say keys arrive within a minute, so change those lines in `web/teachers/teachers.js` and `web/faq/index.html` if you turn either switch on.

The key is only ever in the teacher's email: never on a screen, in the console or in a log, and only its hash is kept, as before. A teacher who loses it asks at `/teachers/#lost` (also linked from the console) and gets a link by email that gives them a new key; the old one stops working then. Asking for a key again with an address that already has one sends that same link instead of making a second account.

**Abuse controls.** Free keys still have the per-teacher limits (5 classes, 150 students). On top of that: a key needs a working inbox at that address; personal email is refused; unknown domains get a key with an email to you about each (or wait for you with `TEACHER_AUTO_APPROVE_ALL=0`, or are refused with `TEACHER_SCHOOL_LIST_ONLY=1`); the form has a hidden field bots fill in and a minimum fill-in time; each IP can send 5 requests in 10 minutes and each address 3 a day; the lost-key form answers the same whether or not an address has an account; links work once and for 24 hours. `TEACHER_BLOCKED_DOMAINS` drops requests from a domain, `TEACHER_AUTO_APPROVE=0` sends every request to you, `TEACHER_SIGNUP=0` closes the form, and **Remove** on a teacher ends their access.

**Update emails.** Under **Email teachers**, the owner writes a subject and a plain-text message (`{name}` becomes each teacher's name), presses **Preview**, **Send me a test** (to `OWNER_EMAIL`), then **Send to N teachers**. Every update ends with an unsubscribe link and your `BUSINESS_ADDRESS`, and carries one-click unsubscribe headers for Gmail and Yahoo. Teachers can also turn updates off or on in their console. Key emails still go to teachers who unsubscribed. Sends go one at a time (`EMAIL_SEND_GAP_MS`, default 600) and only the counts are logged. Teachers the owner adds by hand get updates once you give them an email (**Email** button, or the optional email when adding).

**Setting up email (Resend).** Nothing is sent until this is done; requests still collect in the console.

1. Make a free account at resend.com (or use one you have) and add your domain under **Domains**.
2. Resend shows a few DNS records (an MX and a TXT for sending, and a DKIM TXT). Add them where your domain's DNS is managed, then press **Verify** in Resend. Also add a DMARC TXT record named `_dmarc` with `v=DMARC1; p=none;`, which Gmail and Yahoo expect from bulk senders.
3. Create an API key with sending access.
4. In `.env`: `RESEND_API_KEY`, `EMAIL_FROM` (an address at the verified domain, like `Runway Rally <hello@yourdomain>`), `OWNER_EMAIL`, `BUSINESS_ADDRESS`, and optionally `EMAIL_REPLY_TO` and `SCHOOL_DOMAINS`. See `.env.example`.
5. Redeploy, then ask for a key at `/teachers/` with your own address to try it.

**Support.** The support address, `support@runwayrallymath.com` by default (`SUPPORT_EMAIL` in `.env`), is the one address on every page (FAQ, privacy policy, sign-up, support), in error messages and as the reply-to of every email Runway Rally sends (unless `EMAIL_REPLY_TO` is set). The pages are written with the default and the server swaps in `SUPPORT_EMAIL` when it differs. **`/support/`** has quick links (FAQ, lost key, privacy) and a contact form: name, email, who they are (teacher, parent, school staff, other) and a message. It emails `SUPPORT_EMAIL` with the sender as reply-to, so replying answers them, and keeps nothing (only a count for the day). It asks people not to include student information. Abuse controls: a hidden field, a minimum fill-in time, 5 messages per IP in 10 minutes, and `SUPPORT_DAILY_LIMIT` (default 100) for the server. With email off, the page shows the address instead of the form. Support is linked from the student sign-in screen and the For grown-ups menu, `/teachers/`, the FAQ and the teacher console. The address itself has to receive mail: set it up as email forwarding where the domain's DNS lives (Porkbun: Email Forwarding), next to Resend's sending records.

For trying things on a laptop, `EMAIL_PROVIDER=log` prints emails to the server log instead of sending them (refused when `NODE_ENV=production`, because emails hold keys).

**Upgrading an existing server.** Classes made before this version were never registered, so new students can't join them. Their current students keep playing. Sign in as the owner: those codes show as "Not registered". Press **Let students join** to keep a code, or create a new class and share its new code.

| Method and path | Who | Purpose |
| --- | --- | --- |
| `GET /api/admin/me` | any | who is signed in, and the retention settings |
| `GET /api/admin/classes` | any | classes this login can see, with student counts |
| `POST /api/admin/classes` `{name, endsOn?, agree: true}` | owner, teacher | create a class with a new code; `agree` confirms school approval; the owner may also pass `code` and `teacherId` |
| `PATCH /api/admin/class/:code` `{name?, endsOn?, joinOpen?, agree?, familyLinks?, selfDelete?}` | owner, teacher | rename, set the last day, open or close joining, confirm school approval, turn family links or self-delete on or off; the owner may set `teacherId` and `districtId` |
| `PATCH /api/admin/teachers/:id` `{maxClasses?, maxStudents?, districtId?}` | owner | one teacher's own limits (`null` means the default, `0` no limit), or their district |
| `GET`, `POST /api/admin/districts` `{name, state?, ncesId?, photos?, language?, keepDays?}` | owner | list districts with class and student counts (and the state list), or add one |
| `GET /api/admin/district-choices/:state` | owner | the state's districts from the NCES list, and which standards it uses |
| `PATCH /api/admin/districts/:id` `{name?, state?, familyLinks?, selfDelete?, photos?, language?, keepDays?}` | owner | rename, or change the district's settings: `language` is `en` or `es`, `keepDays` 1 to 3650 or `null` for the site schedule |
| `DELETE /api/admin/districts/:id/data` `{confirm: name}` | owner | delete every class in the district and all their students |
| `DELETE /api/admin/districts/:id` | owner | remove the district (its classes stay, untagged) |
| `PATCH /api/admin/class/:code/student/:id` `{nickname}` | owner, teacher, Brightspace | rename a student (same nickname checks as joining) |
| `GET /api/admin/class/:code/student/:id/export` | owner, teacher, Brightspace | download everything kept about one student as JSON |
| `DELETE /api/admin/class/:code/student/:id` | owner, teacher, Brightspace | delete one student |
| `DELETE /api/admin/class/:code` `{confirm: code}` | owner, teacher, Brightspace | delete the class and all its students |
| `GET`, `POST /api/admin/teachers` `{name, email?}` | owner | list or add teachers |
| `PATCH /api/admin/teachers/:id` `{email}` | owner | set or clear a teacher's email (`null` clears it) |
| `POST /api/teacher-requests` `{name, school, email, grade, iAmTeacher}` | anyone | ask for a key; emails a confirm link |
| `POST /api/teacher-requests/lost` `{email}` | anyone | email a link for a new key (same answer for any address) |
| `POST /api/teacher-requests/confirm` `{token}` | anyone with the emailed link | confirm the email; school addresses get a key by email |
| `GET /api/admin/teacher-requests`, `POST .../:id/approve`, `POST .../:id/deny` `{note?}` | owner | the request queue |
| `GET /api/admin/emails`, `POST /api/admin/emails/preview`, `/test`, `/send` `{subject, body, expect}` | owner | update emails to every subscribed teacher |
| `PATCH /api/admin/me` `{updates}` | teacher | turn update emails on or off |
| `POST /api/teacher-email/unsubscribe` `{token}` or `?t=` | anyone with the emailed link | stop update emails |
| `POST /api/admin/teachers/:id/key`, `DELETE /api/admin/teachers/:id` | owner | new key, or remove |
| `GET /api/admin/audit` | owner | the last 200 audit entries |
| `GET /api/admin/prospects/states`, `GET /api/admin/prospects/state/:ST` | owner | sales targets: states, and one state's districts and schools |
| `POST /api/admin/prospects/pitch` `{state, district, school?, price?, sender?, recipient?}` | owner | write a pitch email and proposal |

## Sales targets (owner only)

`/admin/prospects/` is for the server owner, not for schools. The owner's console links to it as **Sales targets**; teachers and students get a 403. Pick a state and it lists every public school district and school, with:

- how many schools serve grades 6 to 8, enrollment, Title I, and the share of students on free or reduced-price lunch;
- the share of grade 6 to 8 students proficient in math on the state test, for the newest year the federal data has and the year before, colored against the state average, with a rank counting from the lowest;
- search, sorting (lowest math first by default), "grades 6 to 8 only" and "below state average" filters, and a CSV download.

**Pitch** on a district or school writes a short email and a longer proposal. They name the state's math standards (`api/src/states.js`), list the grade 6 to 8 skills (with Common Core codes in Common Core states and Georgia codes in Georgia), quote the math results, name the state's student privacy law where `states.js` has one, and add your price line if you give one. Nothing is sent from the page: copy what you want. Check the standards name and privacy law on the state's site before sending, since states revise them.

**The data** lives in `api/data/schools/` (one JSON file per state) and ships inside the Docker image, so the page makes no outside calls. It comes from the NCES Common Core of Data directory and EDFacts state assessment results, through the Urban Institute's free Education Data Portal API. Refresh it about once a year: on GitHub open **Actions > School data > Run workflow** (optionally with state codes like `GA FL`), which commits new files; then merge and deploy. Or run `node api/tools/build-school-data.mjs` (all states, about half an hour) or `node api/tools/build-school-data.mjs GA FL` on any machine with Node 20+.

As of Nov 2026 the API's newest math results are 2020-21, when fewer students tested in many places, so 2018-19 is shown next to them. Newer state results exist on state and federal sites but are not in the API yet; when they are, the builder picks them up on its own.

## Data retention

The server deletes old data on its own, once when it starts and then every 24 hours. This is the written schedule:

| Data | Kept for | Setting (days, `0` turns it off) |
| --- | --- | --- |
| Answer history and finished problems | 365 days. The problem a student is working on is kept. | `RETENTION_ANSWER_DAYS=365` |
| A student who stops playing (profile, mastery, codes) | 730 days after they last played | `RETENTION_INACTIVE_DAYS=730` |
| A class with a last day set, and all its students | 30 days after that day | `RETENTION_CLASS_END_DAYS=30` |
| Audit log | 1,095 days | `RETENTION_AUDIT_DAYS=1095` |
| Teacher key requests (name, school, email, grade) | 90 days | `TEACHER_REQUEST_KEEP_DAYS=90` |
| Daily totals and progress snapshots | 35 days (already trimmed as students play) | none |

When a school's agreement ends, set the class's last day (or delete the class) so its data goes within 30 days. Nightly backups keep 14 copies, so deleted data can stay in a backup for up to 14 more days. DigitalOcean's daily droplet backups, if turned on, are a separate copy of the whole server that DigitalOcean keeps for 7 days (4 weeks for weekly backups). Each run logs its counts to the server log and the audit log.

## Privacy controls

- **Privacy policy:** `web/privacy/index.html`, served at `/privacy/`. Items in yellow `[brackets]` still need a decision. When a change affects what the policy promises, also set `POLICY_VERSION` in `api/src/server.js` to the new date.
- **School approval (consent for students under 13):** making a class needs the teacher to tick "My school has approved Runway Rally for this class, and I have read the privacy policy". The class records when, by whom and which policy version. Classes made before this was added still work; the console marks them "school approval not confirmed" with a **Confirm approval** button. Brightspace courses are approved when the school installs the tool.
- **Students** see one line under the sign-in form saying what Runway Rally keeps, with a link to the policy.
- **Nicknames:** `api/src/nickname.js` turns down rude words (also when spelled with look-alike characters like `5h1t`) and names that look like a full real name, such as `Maya Lopez` (a common first name followed by another word). A first name with an initial, like `Maya R`, is allowed. Add words with `NICKNAME_BLOCKLIST=word1,word2` in `.env`. A teacher can **Rename** any student from the class page.
- **Closing a class:** **Close to new students** under Class data stops new joins with that code. Students already in the class keep playing and can still use their sign-in codes.
- **Per-student export:** **Download data** on a student's row saves a JSON file with everything kept about that student: their profile and progress, every problem served and every answer and sign-in event. Sign-in tokens, the recovery code and the family link are stored only as hashes and are not in it. Use it to answer a parent's request to see a record (FERPA, 45 days).

## Backups

`scripts/backup.sh` writes `backups/rally-YYYYmmdd-HHMM.sql.gz.enc`, encrypted with AES-256 using `BACKUP_PASSPHRASE` from `.env`, and keeps the newest 14. Without the passphrase it still writes an unencrypted backup, as before, and warns.

1. Make a passphrase: `openssl rand -base64 32`, and put it in `.env` as `BACKUP_PASSPHRASE=...`.
2. Save the same passphrase in your password manager. It is the only way to open the backups if the droplet itself is lost.
3. Run `bash scripts/backup.sh`, then `bash scripts/restore-test.sh` to prove the new backup opens.
4. Delete the old unencrypted backups: `rm backups/rally-*.sql.gz` (the script reminds you while any are left).

To restore a backup by hand into the bundled database:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in backups/rally-YYYYmmdd-HHMM.sql.gz.enc | gunzip -c \
  | docker compose --profile localdb exec -T db psql -U rally -d rally
```

openssl asks for the passphrase.

**DigitalOcean droplet backups** are separate from these. They copy the whole droplet, including the live database and `.env`, so they are not protected by `BACKUP_PASSPHRASE`. DigitalOcean doesn't encrypt them at rest, keeps them in the same data center, doesn't expose them outside, and deletes daily ones after 7 days (weekly after 4 weeks). The privacy policy says this. If you'd rather every backup be encrypted with your key, turn DigitalOcean backups off and copy `backups/*.enc` somewhere off the droplet instead; then update the policy's Backups line.

Container logs are rotated (5 files of 10 MB per service, set in `docker-compose.yml`).

## Safety notes for the pilot

- Only a class code and nickname are collected from students (or, via Brightspace, a keyed user hash, an encrypted copy of the user ID for grades, and an auto nickname). No names, emails, locations or free chat unless you opt in with `LTI_STORE_NAMES=1`. Teachers who sign up give their name, school, grade and work email; that is adult account data, not student data.
- Nicknames are filtered (see "Privacy controls"). No word list catches everything, so teachers should glance at their class list; Rename fixes anything that slips through.
- Each teacher has their own key, stored only as a SHA-256 hash and shown once. A teacher sees only the classes they created or were given. Brightspace instructors get course-scoped signed sessions. `ADMIN_TOKEN` belongs to the server owner alone; don't share it with teachers.
- Students can join only a class created in the console. Codes are 8 characters from a 31-letter alphabet (about 850 billion possibilities), and joins are limited to 20 tries a minute per IP.
- Student tokens are stored hashed. Student data is isolated by class code in queries, but classes can be grouped by district (see Districts).
- Have counsel review the privacy posture (COPPA, FERPA, district agreements) before a school pilot.
- Known limit: one request at a time per student is enforced in-process, so run a single API container until you move that lock to the database.
