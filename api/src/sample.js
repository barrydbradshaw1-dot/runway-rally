// Sample class and playtest. Each teacher (and the owner) can have one sample class of made-up
// students, so the console shows what a class looks like before real students join, and a
// "Run playtest" button that opens the game in a new tab where a made-up student plays by itself.
//
// Kept apart from real data:
//   - the class has kind 'sample' and sample: true, so nobody can join it with its code
//   - its students have demo: true and nicknames that start with "Sample" or "Playtest bot"
//   - it is never put in a district, and it does not count toward a teacher's class or student limits
//   - only demo students get the answer to the problem on screen (so the playtest bot can type it)
// Nothing here is about a real person: no names, no emails, no school.
import { randomUUID } from 'node:crypto';
import { gradeAnswer } from './skills.js';
import {
  newStudent,
  startCommission,
  nextTask,
  applyAnswer,
  giveHint,
  startPlacement,
  placementTask,
  applyPlacementAnswer,
  finishPlacement,
  setLook,
} from './logic.js';
import { CHOICES } from '../../web/look.js';

export const SAMPLE_CLASS_NAME = 'Sample class (made-up students)';
export const PLAYTEST_PREFIX = 'Playtest bot';
// how many playtest bots a sample class keeps; starting a new one removes the oldest
export const PLAYTEST_KEEP = 3;
// how long the link that opens a playtest works (it works once)
export const PLAYTEST_LINK_MS = 10 * 60_000;

const DAY = 86_400_000;

// Who is in a sample class. acc: how often they get it right. commissions: how many they finish.
// from/to: when they played, in days ago. Each one shows something the console does.
export const SAMPLE_PROFILES = [
  { name: 'Sample Nova', acc: 0.92, commissions: 7, from: 6, to: 0, check: true, area: 'runway' }, // strong, every day
  { name: 'Sample Pixel', acc: 0.8, commissions: 6, from: 5, to: 0, check: true, area: 'jewelry' },
  { name: 'Sample Comet', acc: 0.72, commissions: 5, from: 4, to: 1, check: true, area: 'fabric' },
  { name: 'Sample Juniper', acc: 0.66, commissions: 4, from: 3, to: 0, check: false, area: 'runway' },
  { name: 'Sample Echo', acc: 0.3, commissions: 5, from: 5, to: 1, check: true, area: 'fabric' }, // needs support
  { name: 'Sample Maple', acc: 0.7, commissions: 3, from: 2, to: 0, check: true, area: 'jewelry', stuck: true }, // stuck right now
  { name: 'Sample Zephyr', acc: 0.75, commissions: 3, from: 12, to: 9, check: true, area: 'runway' }, // gone quiet
  { name: 'Sample Orbit', acc: 0, commissions: 0, from: 0, to: 0, check: false }, // has not started
];

export const isSampleClass = (c) => Boolean(c && (c.sample === true || c.kind === 'sample'));

// A random look, so the sample students don't all look the same. Nothing about who they are.
function randomLook(rng) {
  const look = {};
  for (const [field, list] of Object.entries(CHOICES)) {
    if (field === 'headwear' || field === 'glasses' || field === 'earrings') {
      look[field] = rng() < 0.7 ? 'none' : list[Math.floor(rng() * list.length)].id;
    } else look[field] = list[Math.floor(rng() * list.length)].id;
  }
  look.details = [];
  return look;
}

// A wrong answer a student might give: one more than the answer, or a fraction off by one.
export function wrongAnswer(task) {
  const a = String(task.answerText ?? '');
  const tries = [];
  if (/^-?\d+(\.\d+)?$/.test(a)) tries.push(String(Number(a) + 1), String(Number(a) - 1), String(Number(a) * 2 + 1));
  const f = /^(-?\d+)\/(\d+)$/.exec(a);
  if (f) tries.push(`${Number(f[1]) + 1}/${f[2]}`, `${f[1]}/${Number(f[2]) + 1}`);
  if (task.form === 'expr') tries.push(`${a} + 1`); // an expression answer, like 4x − 10, one off
  tries.push('99999', '12345');
  return tries.find((x) => !gradeAnswer(task, x).correct) || '99999';
}

// A new made-up student, ready to save. demo: true is what keeps it apart from real students.
export function newDemoStudent({ classCode, nickname, rng = Math.random, look = true }) {
  const s = newStudent({ id: randomUUID(), classCode, nickname });
  s.demo = true;
  if (look) setLook(s, { ...randomLook(rng), wear: s.look.wear });
  return s;
}

// Plays one commission for a made-up student with the real game rules, at time t (ms).
// mode: 'normal' answers right about acc of the time; 'stuck' gets the first two right and misses the rest.
function playCommission(s, rng, { acc, theme, t, mode = 'normal' }) {
  startCommission(s, { theme, rng, now: t });
  let n = 0;
  for (let guard = 0; guard < 40 && s.commission; guard++) {
    const task = nextTask(s, rng, { now: t });
    n += 1;
    const right = mode === 'stuck' ? n <= 2 : rng() < acc;
    if (mode === 'normal' && rng() < 0.2) giveHint(task);
    let r = applyAnswer(s, task, right ? task.answerText : wrongAnswer(task), rng, { now: t });
    if (r.retry) {
      t += 20_000;
      const second = mode === 'stuck' ? false : rng() < acc;
      r = applyAnswer(s, task, second ? task.answerText : wrongAnswer(task), rng, { now: t });
    }
    t += 40_000 + Math.floor(rng() * 50_000);
    if (r.commissionComplete) break;
  }
  return t;
}

// The skills check, answered the way this student would.
function playCheck(s, rng, { acc, t }) {
  startPlacement(s, { now: t });
  for (let guard = 0; guard < 40; guard++) {
    const task = placementTask(s, rng);
    if (!task) break;
    const right = rng() < acc;
    applyPlacementAnswer(s, task, right ? task.answerText : wrongAnswer(task), { skip: !right && rng() < 0.5 });
  }
  finishPlacement(s, { now: t });
}

// The made-up students of a sample class, with real-looking progress made by the game's own rules.
export function buildSampleStudents(classCode, { rng = Math.random, now = Date.now() } = {}) {
  return SAMPLE_PROFILES.map((p) => {
    const s = newDemoStudent({ classCode, nickname: p.name, rng });
    if (!p.commissions) return s;
    const days = Math.max(1, p.from - p.to + 1);
    let t = now - p.from * DAY - 3 * 3600_000;
    if (p.check) playCheck(s, rng, { acc: p.acc, t });
    const perDay = Math.max(1, Math.ceil(p.commissions / days));
    let day = p.from;
    let today = 0;
    for (let i = 0; i < p.commissions; i++) {
      if (today >= perDay && day > p.to) {
        day -= 1;
        today = 0;
        t = Math.max(t, now - day * DAY - 3 * 3600_000);
      }
      const stuckNow = p.stuck && i === p.commissions - 1;
      const theme = rng() < 0.6 ? p.area : undefined;
      t = playCommission(s, rng, { acc: p.acc, theme, t: Math.min(t, now - 60_000), mode: stuckNow ? 'stuck' : 'normal' });
      today += 1;
    }
    s.world = 'studio';
    return s;
  });
}

// One-time links that open a playtest. Only a hash of the link's code is kept, in memory.
export function createPlaytestLinks({ now = () => Date.now(), hash }) {
  const links = new Map(); // hash -> { studentId, exp }
  return {
    add(code, studentId) {
      const at = now();
      for (const [k, v] of links) if (v.exp < at) links.delete(k);
      links.set(hash(code), { studentId, exp: at + PLAYTEST_LINK_MS });
    },
    take(code) {
      const k = hash(code);
      const v = links.get(k);
      if (!v) return null;
      links.delete(k);
      return v.exp >= now() ? v.studentId : null;
    },
  };
}
