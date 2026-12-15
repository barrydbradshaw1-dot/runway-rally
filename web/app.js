// Runway Rally web client. No build step, no framework, and no innerHTML (text is always set safely).
import { drawAvatar } from './avatar.js';
import { CHOICES, DETAILS, DEFAULT_LOOK, BUILD_START_LOOK, STYLES, HAIR_STYLES, cleanLook, pick } from './look.js';
import { SLOTS, SKILL_ITEMS, REWARD_ITEMS, itemById, colorHex, colorName } from './items.js';
import { createSounds, soundOn, SOUND_KEY } from './sound.js';
import { WORLDS, DEFAULT_WORLD, cleanWorld, worldById, word, tile as worldTile, slotName, gearName } from './worlds.js';
const app = document.getElementById('app');
const SVG_NS = 'http://www.w3.org/2000/svg';

// In the phone apps the game is loaded from inside the app, so API calls go to the server named
// in <meta name="rr-api"> (the app build adds it). On the website it is empty: same server.
const API_BASE = (document.querySelector('meta[name="rr-api"]')?.content || '').replace(/\/+$/, '');
// The privacy policy: the phone build may name its own address; otherwise the page on the server.
const PRIVACY_URL = document.querySelector('meta[name="rr-privacy"]')?.content || `${API_BASE}/privacy/`;
const privacyLink = (text = 'Privacy policy', cls = 'muted center') => h('a', { class: cls, href: PRIVACY_URL, target: '_blank', rel: 'noopener', text });
// Help for teachers and families (the support page on the server, also from the phone apps).
const SUPPORT_URL = `${API_BASE}/support/`;
const supportLink = (text = 'Help for grown-ups', cls = 'muted center') => h('a', { class: cls, href: SUPPORT_URL, target: '_blank', rel: 'noopener', text });
const native = Boolean(window.Capacitor?.isNativePlatform?.());
const plugin = (name) => (native ? window.Capacitor?.Plugins?.[name] : undefined);
// The phone can clear web storage when space runs low, so the app also keeps the sign-in in Preferences.
const prefs = plugin('Preferences');

// A teacher's Run playtest opens /#playtest=CODE. That tab plays a made-up student and keeps
// everything in memory, so the teacher's own sign-in and settings on this browser stay as they are.
// The welcome page's "Watch a playtest" opens /#demo=CODE: the same, with a made-up student in a demo
// class that belongs to nobody, and wording for a visitor instead of a teacher (playtest.js).
const playtestCode = /^#(?:playtest|demo)=([A-Za-z0-9_-]{20,64})$/.exec(location.hash)?.[1] || '';
globalThis.rrPublicDemo = playtestCode !== '' && location.hash.startsWith('#demo=');
if (playtestCode) history.replaceState(null, '', location.pathname);

// Inside a Brightspace iframe some browsers block storage, so fall back to memory for that visit.
const mem = {};
const store = {
  get(k) {
    if (playtestCode) return mem[k] ?? null;
    try {
      return localStorage.getItem(k) ?? mem[k] ?? null;
    } catch {
      return mem[k] ?? null;
    }
  },
  set(k, v) {
    mem[k] = v;
    if (playtestCode) return;
    prefs?.set({ key: k, value: v }).catch(() => {});
    try {
      localStorage.setItem(k, v);
    } catch {
      /* memory only */
    }
  },
  del(k) {
    delete mem[k];
    if (playtestCode) return;
    prefs?.remove({ key: k }).catch(() => {});
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

// Answer sounds (see sound.js). On unless the student switched them off on this device.
const sounds = createSounds({ isOn: () => soundOn((k) => store.get(k)) });

// Brightspace launches and Google sign-ins hand the session over in the URL fragment (never sent to a server or logged).
const launched = /^#(?:lti|google)=([A-Za-z0-9_-]{20,64})$/.exec(location.hash);
if (launched) {
  store.set('rr_token', launched[1]);
  history.replaceState(null, '', location.pathname);
}

// A teacher's student link (/#class=K7QM-4XPA) fills in the class code on the join screen.
// The code stays in the fragment, so it is never sent to the server or logged with the page request.
const linkedClass = /^#class=([A-Za-z0-9-]{3,20})$/.exec(location.hash)?.[1]?.toUpperCase() || '';
if (linkedClass) history.replaceState(null, '', location.pathname);

const state = {
  token: store.get('rr_token'),
  student: null,
  catalog: null,
  assignments: [],
  task: null,
  story: '',
  storyEs: '',
  input: '',
  steps: [], // hint steps shown so far on this problem, in order
  stepsEs: [],
  hintLevel: 0,
  busy: false,
  keyHandler: null,
};

// ---------- tiny helpers ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function s(tag, props = {}, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid) el.append(kid);
  return el;
}

// Hint steps for the current problem: cleared for a new one, filled from what the server sent.
function setSteps(x) {
  state.steps = x?.steps || [];
  state.stepsEs = x?.es?.steps || [];
  state.hintLevel = x?.level || 0;
}

function show(...nodes) {
  clearTimeout(state.stuckTimer);
  if (state.keyHandler) {
    document.removeEventListener('keydown', state.keyHandler);
    state.keyHandler = null;
  }
  app.replaceChildren(...nodes.flat().filter(Boolean));
  window.scrollTo(0, 0);
}

// ---------- Spanish help ("Ver en español") ----------
// Only when the teacher turned it on for the class: the server then sends a Spanish copy of each problem
// (task.es). The student's choice is remembered on this device. The English stays on screen.
// A tap on this device wins; otherwise the teacher's setting for the student decides (Spanish first, no tap needed).
const esChosen = () => {
  const v = store.get('rr_es');
  return v === '1' || (v !== '0' && state.student?.spanishFirst === true);
};
const useEs = () => Boolean(state.task?.es) && esChosen();
const L = (en, es) => (useEs() ? es : en);

function esToggle(redraw) {
  if (!state.task?.es) return null;
  const on = esChosen();
  return h('button', {
    class: 'ghost lang-toggle',
    lang: on ? 'en' : 'es',
    'aria-pressed': String(on),
    text: on ? 'Show in English' : 'Ver en español',
    onclick: () => {
      store.set('rr_es', on ? '0' : '1');
      redraw();
    },
  });
}

// Sound on/off switch for the answer screens. Remembered on this device.
function soundToggle() {
  const btn = h('button', { class: 'ghost sound-toggle' });
  const label = () => {
    const on = soundOn((k) => store.get(k));
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', L('Sound effects', 'Efectos de sonido'));
    btn.textContent = on ? L('🔊 Sound on', '🔊 Con sonido') : L('🔇 Sound off', '🔇 Sin sonido');
  };
  btn.addEventListener('click', (e) => {
    store.set(SOUND_KEY, soundOn((k) => store.get(k)) ? '0' : '1');
    label();
    sounds.play('tap'); // a tick so turning sound on is heard right away
    if (e.detail) btn.blur();
  });
  label();
  return btn;
}

// The problem in Spanish with the English under it, or just the English.
function promptNodes(en, es) {
  if (useEs() && es) return [h('p', { class: 'prompt', lang: 'es', text: es }), h('p', { class: 'muted small', lang: 'en', text: en })];
  return [h('p', { class: 'prompt', text: en })];
}

function speakButton(en, es) {
  if (!('speechSynthesis' in window)) return null;
  const spanish = Boolean(useEs() && es);
  return h('button', {
    class: 'ghost',
    'aria-label': spanish ? 'Leer la pregunta en voz alta' : 'Read the question aloud',
    text: spanish ? '🔊 Leer en voz alta' : '🔊 Read aloud',
    onclick: () => {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(spanish ? es : en);
      if (spanish) {
        u.lang = 'es-US';
        const voice = speechSynthesis.getVoices().find((v) => /^es([-_]|$)/i.test(v.lang));
        if (voice) u.voice = voice;
      }
      speechSynthesis.speak(u);
    },
  });
}

function storyNode() {
  const text = useEs() && state.storyEs ? state.storyEs : state.story;
  return text ? h('p', { class: 'story center', lang: useEs() && state.storyEs ? 'es' : 'en', text }) : null;
}

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(API_BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-tz-offset': String(new Date().getTimezoneOffset()), // so days and streaks follow her clock
      ...(state.token ? { authorization: `Bearer ${state.token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach Runway Rally. Check your internet connection and try again.');
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (res.status === 401 && state.token) {
    signOut();
    throw new Error('Please sign in again.');
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

function signOut() {
  store.del('rr_token');
  // on a shared device the next student starts fresh: English view, sound on
  store.del('rr_es');
  store.del(SOUND_KEY);
  store.del(WORLD_KEY);
  document.documentElement.dataset.world = DEFAULT_WORLD;
  const viaLti = state.student?.viaLti;
  const viaGoogle = state.student?.viaGoogle;
  Object.assign(state, { token: null, student: null, task: null, steps: [], stepsEs: [], hintLevel: 0, input: '' });
  if (viaLti) return show(h('div', { class: 'card stack' }, h('h2', { text: 'Session ended' }), h('p', { text: 'Open Runway Rally again from your course in Brightspace.' })));
  if (viaGoogle) return show(h('div', { class: 'card stack' }, h('h2', { text: 'Signed out' }), h('p', { text: 'To come back, open the Runway Rally link in Google Classroom, or tap Sign in with Google.' }), h('a', { class: 'button primary', href: '/google/student', text: 'Sign in with Google' })));
  loginScreen();
}


// ---------- avatar: the student's chosen look, with earned items layered on top ----------
const ownedIds = () => state.student.unlocks.map((i) => i.id);
function avatar() {
  return drawAvatar(lookIn(curWorld()), ownedIds(), { world: curWorld() });
}
// Until a student designs their own look, a new builder starts with a work-ready look.
function lookIn(world, student = state.student) {
  if (world === 'build' && !student.lookSet) return { ...BUILD_START_LOOK, wear: cleanLook(student.look).wear };
  return student.look;
}

// ---------- worlds: Fashion Studio or Build Crew ----------
// A world is only a look: the same math, the same pieces, other words, colours and art. The student
// picks one (or follows the world the teacher set for the class). Nothing about who they are is asked.
const WORLD_KEY = 'rr_world'; // this device's last world, so the sign-in screen matches
const curWorld = () => cleanWorld(state.student?.world) || cleanWorld(store.get(WORLD_KEY)) || DEFAULT_WORLD;
const W = (key) => word(curWorld(), key);
function applyWorld(world = curWorld()) {
  document.documentElement.dataset.world = world;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', worldById(world).themeColor);
  if (state.student) store.set(WORLD_KEY, world);
}
// A piece's name in the current world (Build Crew calls the same piece by its gear name).
function pieceName(it) {
  if (!it) return '';
  const full = itemById(it.id);
  return gearName(curWorld(), it.id, it.name, full?.color ? colorName(full.color) : null);
}
const currencyPill = () => h('div', { class: 'pill thread', title: W('currency'), text: `${W('currencyIcon')} ${state.student.thread}` });
const plusCurrency = (n, es = useEs()) => (es ? `+${n} ${word(curWorld(), 'currency', true)}` : `+${n} ${W('currency')}`);

// Pick a world. Both are shown with the student's own avatar, so the choice is about the look.
function worldScreen() {
  const owned = ownedIds();
  const msg = h('p', { class: 'error', role: 'alert' });
  const choose = async (id) => {
    if (state.busy) return;
    state.busy = true;
    try {
      const r = await api('/api/world', { method: 'POST', body: { world: id } });
      state.student = r.student;
      applyWorld();
      homeScreen();
    } catch (e) {
      msg.textContent = e.message;
    } finally {
      state.busy = false;
    }
  };
  const cards = WORLDS.map((w) => {
    const on = curWorld() === w.id;
    return h(
      'div',
      { class: `card stack center world-card world-${w.id}${on ? ' on' : ''}` },
      h('div', { class: 'avatar-wrap' }, drawAvatar(lookIn(w.id), owned, { world: w.id, label: `Your ${word(w.id, 'maker')} in ${w.name}` })),
      h('h3', { text: `${w.icon} ${w.name}` }),
      h('p', { class: 'muted', text: w.blurb }),
      h('button', { class: on ? 'ghost' : 'primary', text: on ? (state.student.worldPicked ? 'Playing now' : `Keep ${w.name}`) : `Play ${w.name}`, disabled: on && state.student.worldPicked, onclick: () => choose(w.id) }),
    );
  });
  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: '← Back', onclick: homeScreen }), h('h2', { text: 'Pick your world' }), h('span')),
    h('p', { class: 'muted center', text: 'Same math, same rewards. Pick the look you like. You can switch anytime and keep everything you earned.' }),
    h('div', { class: 'worlds' }, cards),
    msg,
  );
}

// ---------- screens ----------
function loginScreen(msg = '') {
  const code = h('input', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'characters', maxlength: 20, placeholder: 'Example: MATH-7A', value: linkedClass });
  const nick = h('input', { type: 'text', id: 'nick', autocomplete: 'off', maxlength: 20, placeholder: 'Pick a fun nickname' });
  const err = h('p', { class: 'error', role: 'alert', text: msg });
  const go = h('button', { class: 'primary', type: 'submit', text: W('start') });
  applyWorld();
  const form = h(
    'form',
    {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        try {
          const r = await api('/api/session', { method: 'POST', body: { classCode: code.value, nickname: nick.value } });
          state.token = r.token;
          store.set('rr_token', r.token);
          if (r.recoveryCode) recoveryCodeScreen(r.recoveryCode, { first: true });
          else await homeScreen();
        } catch (ex) {
          err.textContent = ex.message;
          go.disabled = false;
        }
      },
    },
    h('label', {}, 'Class code', code),
    h('label', {}, 'Nickname (no real names, please)', nick),
    err,
    go,
    h('p', { class: 'muted join-note' }, 'Your teacher set up this class for school. Runway Rally keeps your nickname and what you do in the game, and nothing else about you. ', privacyLink('Privacy policy', ''), ' · ', supportLink('Help for grown-ups', '')),
  );
  // Classes imported from Google Classroom: students sign in with their school Google account.
  // Only on the website (the phone apps can't finish a Google sign-in), and only when the server has it on.
  const google = h('div', { class: 'card stack', hidden: true }, h('p', { class: 'muted', text: 'Does your class use Google Classroom? Sign in with your school Google account.' }), h('a', { class: 'button', href: '/google/student', text: 'Sign in with Google' }));
  if (!API_BASE) {
    fetch('/api/google/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.enabled) google.hidden = false;
      })
      .catch(() => {});
  }
  show(
    h('div', { class: 'center stack' }, h('h1', { text: 'Runway Rally' }), h('p', { class: 'muted', text: W('tagline') })),
    h('div', { class: 'card' }, form),
    google,
    h('button', { class: 'ghost', text: 'Played before? Use your sign-in code', onclick: () => recoverScreen() }),
  );
  if (linkedClass && code.value) nick.focus();
}

// Sign back in on a new device, or after the browser was cleared.
function recoverScreen(msg = '') {
  const code = h('input', { type: 'text', id: 'rcode', autocomplete: 'off', autocapitalize: 'characters', maxlength: 14, placeholder: 'RR-ABCD-2345' });
  const err = h('p', { class: 'error', role: 'alert', text: msg });
  const go = h('button', { class: 'primary', type: 'submit', text: 'Sign in' });
  const form = h(
    'form',
    {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        try {
          const r = await api('/api/session/recover', { method: 'POST', body: { code: code.value } });
          state.token = r.token;
          store.set('rr_token', r.token);
          await homeScreen();
        } catch (ex) {
          err.textContent = ex.message;
          go.disabled = false;
        }
      },
    },
    h('label', {}, 'Your sign-in code', code),
    err,
    go,
  );
  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: '← Back', onclick: () => loginScreen() }), h('span')),
    h('div', { class: 'center stack' }, h('h2', { text: 'Welcome back' }), h('p', { class: 'muted', text: 'Type the code you saved when you started. Your designs and skills come with you.' })),
    h('div', { class: 'card' }, form),
  );
  code.focus();
}

function recoveryCodeScreen(codeText, { first = false, thenSignOut = false } = {}) {
  const copied = h('p', { class: 'muted center', role: 'status' });
  const copy = navigator.clipboard
    ? h('button', {
        text: 'Copy code',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(codeText);
            copied.textContent = 'Copied.';
          } catch {
            copied.textContent = 'Copy did not work here. Write it down instead.';
          }
        },
      })
    : null;
  show(
    h('div', { class: 'center stack' }, h('h2', { text: first ? 'Save your sign-in code' : 'Your new sign-in code' })),
    h(
      'div',
      { class: 'card stack center' },
      h('p', { text: 'Use this code to pick up where you left off on another phone, tablet or computer.' }),
      h('p', { class: 'code-big', text: codeText }),
      copy,
      copied,
      h('p', { class: 'muted', text: first ? 'Ask a grown-up to write it down or keep it somewhere safe.' : 'Your old code no longer works.' }),
    ),
    h('button', { class: 'primary', text: thenSignOut ? 'I saved it. Sign me out' : first ? 'I saved it' : 'Done', onclick: thenSignOut ? signOut : homeScreen }),
  );
}

async function loadState() {
  const r = await api('/api/state');
  state.student = r.student;
  applyWorld();
  state.catalog = r.catalog;
  state.assignments = r.assignments || []; // homework practice the teacher has turned on for the class
  state.allow = r.allow || { familyLinks: true, selfDelete: true }; // the school can turn these off
}

async function homeScreen() {
  try {
    await loadState();
  } catch (e) {
    return loginScreen(e.message);
  }
  const st = state.student;
  const start = async (theme, assignmentId) => {
    try {
      const r = await api('/api/commission/start', { method: 'POST', body: assignmentId ? { assignmentId } : theme ? { theme } : {} });
      state.student = r.student;
      state.task = r.task;
      state.story = r.resumed ? '' : r.repair ? 'Let us warm up with a building-block skill first. It will make the next one easier.' : r.story;
      state.storyEs = r.resumed ? '' : r.repair ? 'Primero calentemos con una habilidad básica. Así la siguiente será más fácil.' : r.storyEs || '';
      setSteps(r.task.shownSteps); // a resumed problem keeps the steps already shown
      state.input = '';
      if (r.task.example) exampleScreen();
      else taskScreen();
    } catch (e) {
      alert(e.message);
    }
  };
  const open = async (area, fn) => {
    api('/api/event', { method: 'POST', body: { area } }).catch(() => {});
    fn();
  };
  const tile = (emoji, label, onclick, extra = '', bot = null) => h('button', { class: `tile ${extra}`, 'data-bot': bot, onclick }, h('span', { class: 'emoji', 'aria-hidden': 'true', text: emoji }), h('span', { text: label }));

  // New players start with a short skills check, so practice begins at the right spot.
  const p = st.placement;
  const offerCheck = (!p && st.stats.answered < 10) || p?.status === 'active';
  const checkCard = offerCheck
    ? h(
        'div',
        { class: 'card stack callout' },
        h('h3', { text: p?.status === 'active' ? 'Finish your skills check' : 'Start with a quick skills check' }),
        h('p', { text: 'A few questions so the game knows where to start. No hints and no score. "Not sure yet" is a fine answer.' }),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'primary grow', 'data-bot': 'check-start', text: p?.status === 'active' ? 'Keep going' : 'Start the check', onclick: () => startPlacement(false) }),
          p?.status === 'active'
            ? null
            : h('button', {
                class: 'ghost',
                'data-bot': 'check-later',
                text: 'Later',
                onclick: async () => {
                  await api('/api/placement/skip', { method: 'POST' }).catch(() => {});
                  homeScreen();
                },
              }),
        ),
      )
    : null;

  show(
    h(
      'div',
      { class: 'topbar' },
      h('div', { class: 'row' }, h('div', { class: 'pill', text: st.nickname }), st.viaLti ? null : h('button', { class: 'ghost small notyou', text: 'Not you?', onclick: signOut })),
      h('div', { class: 'row' }, st.streak > 0 ? h('div', { class: 'pill streak', title: 'Days in a row', text: `🔥 ${st.streak}` }) : null, currencyPill()),
    ),
    checkCard,
    !checkCard && !st.worldPicked
      ? h(
          'div',
          { class: 'card stack callout' },
          h('h3', { text: 'Pick your world' }),
          h('p', { text: `You're playing ${worldById(curWorld()).name}. ${WORLDS.map((w) => w.name).join(' or ')}: same math, same rewards. Switch anytime.` }),
          h(
            'div',
            { class: 'row' },
            h('button', { class: 'primary grow', text: 'See both worlds', onclick: () => worldScreen() }),
            h('button', {
              class: 'ghost',
              'data-bot': 'world-keep',
              text: `Keep ${worldById(curWorld()).name}`,
              onclick: async () => {
                await api('/api/world', { method: 'POST', body: { world: curWorld() } }).catch(() => {});
                homeScreen();
              },
            }),
          ),
        )
      : null,
    !checkCard && st.worldPicked && !st.lookSet
      ? h(
          'div',
          { class: 'card stack callout' },
          h('h3', { text: `Make your ${W('maker')} yours` }),
          h('p', { text: 'Pick a skin tone, face, eyes, hair and style. Change it anytime.' }),
          h('button', { class: 'primary', 'data-bot': 'look-design', text: 'Design my look', onclick: () => lookScreen() }),
        )
      : null,
    goalCard(st.today),
    h('div', { class: 'card avatar-wrap pop' }, avatar()),
    st.commission
      ? h('button', { class: 'primary', 'data-bot': 'continue', onclick: () => start(null), text: st.commission.fromTeacher ? `Continue ${st.commission.fromTeacher} (${st.commission.done}/${st.commission.total})` : `Continue ${W('job')} (${st.commission.done}/${st.commission.total})` })
      : null,
    // the teacher's own assignments, turned into commissions (same scoring and rewards)
    state.assignments.length
      ? h(
          'div',
          { class: 'card stack callout' },
          h('h3', { text: 'From your teacher' }),
          h('p', { class: 'muted', text: `Practice the problems your teacher picked. They count like any ${W('job')}.` }),
          state.assignments.map((a) => h('button', { onclick: () => start(null, a.id), text: `📝 ${a.title} (${a.count} ${a.count === 1 ? 'problem' : 'problems'})` })),
        )
      : null,
    h('h2', { text: `Start a ${W('job')}` }),
    st.reviewsDue > 0 ? h('p', { class: 'muted', text: `${st.reviewsDue === 1 ? 'One skill is' : `${st.reviewsDue} skills are`} ready for a quick review. They will show up in your next ${W('job')}.` }) : null,
    h(
      'div',
      { class: 'hub' },
      ...['jewelry', 'fabric', 'runway'].map((area) => tile(...worldTile(curWorld(), area), () => start(area), '', 'job')),
      tile('🎲', 'Surprise me', () => start(null), '', 'job'),
      tile(...worldTile(curWorld(), 'locker'), () => open('wardrobe', () => wardrobeScreen())),
      tile('🪞', 'My look', () => lookScreen()),
      tile(worldById(curWorld()).icon, 'Switch world', () => worldScreen()),
    ),
    h('div', { class: 'card stack' }, h('h3', { text: 'Your skills' }), skillBars(st)),
    grownUps(st),
    st.viaLti ? null : h('button', { class: 'ghost', text: 'Sign out', onclick: st.viaGoogle ? signOut : signOutScreen }),
  );
}

// Signing out on a shared device. Coming back needs the sign-in code, so offer a fresh one first.
function signOutScreen() {
  const msg = h('p', { class: 'error', role: 'alert' });
  show(
    h(
      'div',
      { class: 'card stack' },
      h('h2', { text: `Sign out, ${state.student.nickname}?` }),
      h('p', { text: 'Your designs and skills stay saved. To come back, you need your sign-in code (it starts with RR-). If you do not have it, get a new one first.' }),
      msg,
      h('button', { class: 'primary', text: 'Sign out', onclick: signOut }),
      h('button', {
        text: 'Get my sign-in code first',
        onclick: async () => {
          try {
            const r = await api('/api/recovery-code', { method: 'POST' });
            recoveryCodeScreen(r.recoveryCode, { thenSignOut: true });
          } catch (e) {
            msg.textContent = e.message;
          }
        },
      }),
      h('button', { class: 'ghost', text: 'Stay signed in', onclick: () => homeScreen() }),
    ),
  );
}

// Things for a parent or grandparent: the sign-in code, the progress link, and a fresh skills check.
function grownUps(st) {
  const out = h('div', { class: 'stack' });
  const linkBox = h('div', { class: 'stack' });
  const allow = state.allow || { familyLinks: true, selfDelete: true };
  const getLink = !allow.familyLinks ? h('p', { class: 'muted', text: 'Your school has turned off family progress links. Ask your teacher how practice is going.' }) : h('button', {
    text: 'Family progress link',
    onclick: async () => {
      try {
        const r = await api('/api/progress-link', { method: 'POST' });
        const url = (API_BASE || location.origin) + r.path;
        const field = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Progress link' });
        const copy = navigator.clipboard
          ? h('button', {
              text: 'Copy link',
              onclick: async () => {
                try {
                  await navigator.clipboard.writeText(url);
                  copy.textContent = 'Copied';
                } catch {
                  field.select();
                }
              },
            })
          : null;
        const share = plugin('Share');
        linkBox.replaceChildren(
          h('p', { class: 'muted', text: 'Send this link to family. It shows how practice is going and cannot change anything. Making a new link turns the old one off.' }),
          field,
          share ? h('button', { text: 'Share link', onclick: () => share.share({ title: 'Runway Rally progress', url }).catch(() => {}) }) : copy,
        );
        field.addEventListener('focus', () => field.select());
      } catch (e) {
        linkBox.replaceChildren(h('p', { class: 'error', text: e.message }));
      }
    },
  });
  const details = h(
    'details',
    { class: 'card grownups' },
    h('summary', { text: 'For grown-ups' }),
    h(
      'div',
      { class: 'stack' },
      getLink,
      linkBox,
      st.viaLti || st.viaGoogle
        ? null
        : h('button', {
            text: 'Get a new sign-in code',
            onclick: async () => {
              try {
                const r = await api('/api/recovery-code', { method: 'POST' });
                recoveryCodeScreen(r.recoveryCode);
              } catch (e) {
                linkBox.replaceChildren(h('p', { class: 'error', text: e.message }));
              }
            },
          }),
      h('button', { text: 'Redo the skills check', onclick: () => startPlacement(true) }),
      allow.selfDelete
        ? h('button', { class: 'ghost', text: 'Delete my data', onclick: deleteScreen })
        : h('p', { class: 'muted', text: 'To delete your data, ask your teacher. Your school handles deleting student data.' }),
      privacyLink(),
      supportLink('Help and support'),
    ),
  );
  out.append(details);
  return out;
}

// Deleting a student's own data (asked for by Apple, and useful on the website too).
function deleteScreen() {
  const nick = h('input', { type: 'text', autocomplete: 'off', 'aria-label': 'Nickname', maxlength: 20 });
  const msg = h('p', { class: 'error', role: 'alert' });
  const form = h(
    'form',
    {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        if (state.busy) return;
        state.busy = true;
        try {
          await api('/api/me', { method: 'DELETE', body: { confirm: nick.value } });
          store.del('rr_token');
          Object.assign(state, { token: null, student: null, task: null, steps: [], stepsEs: [], hintLevel: 0, input: '' });
          show(
            h('div', { class: 'card stack center' }, h('h2', { text: 'Your data is deleted' }), h('p', { text: 'Your avatar, everything you earned and your practice history are gone from Runway Rally.' })),
            h('button', { class: 'primary', text: 'OK', onclick: loginScreen }),
          );
        } catch (err) {
          msg.textContent = err.message;
        } finally {
          state.busy = false;
        }
      },
    },
    h('label', { text: `Type your nickname (${state.student.nickname}) to delete everything` }),
    nick,
    msg,
    h('button', { class: 'danger', type: 'submit', text: 'Delete everything' }),
  );
  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: '← Back', onclick: homeScreen }), h('h2', { text: 'Delete my data' }), h('span')),
    h(
      'div',
      { class: 'card stack' },
      h('p', { text: 'This deletes your avatar, everything you earned, your skills and your practice history for good. Your teacher will no longer see your progress. It cannot be undone.' }),
      form,
    ),
  );
  nick.focus();
}

function skillBars(st) {
  const names = state.catalog.skills;
  // only skills she can practice now, so the list grows as she does
  const ids = Object.keys(names).filter((id) => (st.unlockedSkills || Object.keys(names)).includes(id));
  return h(
    'div',
    { class: 'bars' },
    ids.map((id) => {
      const pct = Math.round(st.mastery[id] * 100);
      const fill = h('div', { class: 'fill' });
      fill.style.width = `${pct}%`;
      return h('div', { class: 'bar' }, h('div', { class: 'row between' }, h('span', { text: names[id] }), h('span', { class: 'muted', text: `${pct}%` })), h('div', { class: 'track', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': names[id] }, fill));
    }),
    h('p', { class: 'muted small', text: 'New skills open up as you get stronger at the ones they build on.' }),
  );
}

// ---------- worked example ----------
// Shown on its own the first time a student meets a skill at a level. "Watch one first" on any problem
// opens another solved one of the same kind (opts.ex), and "Now I try" goes back to that problem.
function exampleScreen(opts = {}) {
  const ex = opts.ex || state.task.example;
  const exEs = opts.ex ? opts.exEs : state.task.es?.example;
  const spanish = Boolean(useEs() && exEs);
  const redraw = () => exampleScreen(opts);
  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: L('← Pause', '← Pausa'), onclick: () => homeScreen() }), h('div', { class: 'pill', text: L('Solved example', 'Ejemplo resuelto') })),
    storyNode(),
    h(
      'div',
      { class: 'card stack pop' },
      esToggle(redraw),
      h('p', { class: 'muted', text: L('Here is one solved step by step. Then you try one like it.', 'Aquí hay uno resuelto paso a paso. Luego intentas uno parecido.') }),
      ...promptNodes(ex.prompt, exEs?.prompt),
      h('ol', { class: 'steps', lang: spanish ? 'es' : 'en' }, (spanish ? exEs.steps : ex.steps).map((step) => h('li', { text: step }))),
    ),
    h('button', {
      class: 'primary',
      'data-bot': 'now-i-try',
      text: L('Now I try', 'Ahora lo intento yo'),
      onclick: () => {
        state.story = '';
        state.storyEs = '';
        taskScreen();
      },
    }),
  );
}

// ---------- number pad shared by practice and the skills check ----------
// A task whose answer is an expression (form 'expr', like 4x − 10) gets the expression pad instead.
function numberPad(onChange, task) {
  if (task?.form === 'expr') return expressionPad(onChange, task);
  const display = h('div', { class: 'display', role: 'status', 'aria-label': 'Your answer', text: state.input || '0' });
  const setInput = (v) => {
    state.input = v.slice(0, 10);
    display.textContent = state.input || '0';
    onChange?.();
  };
  const press = (k) => {
    if (state.busy) return;
    const cur = state.input;
    if (k === 'back') return setInput(cur.slice(0, -1));
    if (k === '-') return setInput(cur.startsWith('-') ? cur.slice(1) : '-' + cur); // flips the sign
    if (k === '.' && (cur.includes('.') || cur.includes('/'))) return;
    if (k === '/' && (cur.includes('/') || cur.includes('.') || !/[0-9]$/.test(cur))) return;
    setInput(cur + k);
  };
  const tap = () => {
    if (!state.busy) sounds.play('tap');
  };
  const key = (label, k, aria) => h('button', { 'aria-label': aria || label, 'data-key': k, onclick: (e) => { tap(); press(k); if (e.detail) e.currentTarget.blur(); }, text: label });
  const pad = h(
    'div',
    { class: 'pad' },
    ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => key(n, n)),
    key('.', '.', 'Decimal point'),
    key('0', '0'),
    key('⌫', 'back', 'Delete'),
    key('−', '-', 'Negative'),
    key('/', '/', 'Fraction bar'),
    h('button', {
      'data-bot': 'clear',
      text: L('Clear', 'Borrar'),
      onclick: (e) => {
        tap();
        if (!state.busy) setInput('');
        if (e.detail) e.currentTarget.blur();
      },
    }),
  );
  const onKey = (e) => {
    if (/^[0-9.]$/.test(e.key)) press(e.key);
    else if (e.key === '-' || e.key === '−') press('-');
    else if (e.key === '/') press('/');
    else if (e.key === 'Backspace') press('back');
    else return false;
    return true;
  };
  return { display, pad, setInput, onKey };
}

// How a typed expression looks on screen: x^2 as x², - as −, * as ·.
const SUPERSCRIPT = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const prettyExpr = (s) => s.replace(/\^(\d+)/g, (_, n) => [...n].map((c) => SUPERSCRIPT[c]).join('')).replace(/-/g, '−').replace(/\*/g, '·');

// Keys for typing an expression answer like 8x² + 6x on a phone: numbers, the letters in the answer,
// x² for a square, ^ for any other power, + − ( ) and the fraction bar.
function expressionPad(onChange, task) {
  const letters = (Array.isArray(task.letters) && task.letters.length ? task.letters : ['x']).filter((c) => /^[a-z]$/.test(c)).slice(0, 3);
  const display = h('div', { class: 'display expr', role: 'status', 'aria-label': 'Your answer', text: prettyExpr(state.input) || '0' });
  const setInput = (v) => {
    state.input = v.slice(0, 40);
    display.textContent = prettyExpr(state.input) || '0';
    onChange?.();
  };
  const press = (k) => {
    if (state.busy) return;
    const cur = state.input;
    if (k === 'back') return setInput(cur.slice(0, -1));
    if (k === '^' && !/[0-9a-z)]$/.test(cur)) return; // a power needs something to raise
    if (k === '^' && cur.endsWith('^')) return;
    setInput(cur + k);
  };
  const tap = () => {
    if (!state.busy) sounds.play('tap');
  };
  const key = (label, k, aria, dataKey = k) => h('button', { 'aria-label': aria || label, 'data-key': dataKey, onclick: (e) => { tap(); press(k); if (e.detail) e.currentTarget.blur(); }, text: label });
  const clear = h('button', {
    'data-bot': 'clear',
    class: 'wide',
    text: L('Clear', 'Borrar'),
    onclick: (e) => {
      tap();
      if (!state.busy) setInput('');
      if (e.detail) e.currentTarget.blur();
    },
  });
  const pad = h(
    'div',
    { class: 'pad expr' },
    key('7', '7'),
    key('8', '8'),
    key('9', '9'),
    key('⌫', 'back', 'Delete'),
    key('4', '4'),
    key('5', '5'),
    key('6', '6'),
    key('+', '+', 'Plus'),
    key('1', '1'),
    key('2', '2'),
    key('3', '3'),
    key('−', '-', 'Minus'),
    key('0', '0'),
    key('.', '.', 'Decimal point'),
    key('/', '/', 'Fraction bar'),
    key('xⁿ', '^', 'Power', '^'),
    ...letters.flatMap((c) => [key(c, c, c), key(`${c}²`, `${c}^2`, `${c} squared`, `sq-${c}`)]),
    key('(', '(', 'Open parenthesis'),
    key(')', ')', 'Close parenthesis'),
    clear,
  );
  const onKey = (e) => {
    const k = e.key === '−' ? '-' : e.key === '*' ? '*' : e.key;
    if (/^[0-9.+\-/^()*]$/.test(k) || letters.includes(k.toLowerCase())) press(k.toLowerCase());
    else if (e.key === 'Backspace') press('back');
    else return false;
    return true;
  };
  return { display, pad, setInput, onKey };
}

function taskScreen() {
  const t = state.task;
  const { display, pad, setInput, onKey } = numberPad(null, t);
  // Hints build the method one step at a time; every step shown so far stays on screen.
  const hintBox = h('div', { class: 'hint-box', 'aria-live': 'polite' });
  const msg = h('div', { role: 'alert' });
  const lastNote = h('p', { class: 'muted small last-note', hidden: true });
  const hintBtn = h('button', {
    'data-bot': 'hint',
    onclick: async (e) => {
      if (e.detail) e.currentTarget.blur();
      hintBtn.classList.remove('nudge');
      try {
        const r = await api('/api/hint', { method: 'POST', body: { taskId: t.id } });
        setSteps(r);
        drawHints();
      } catch (e) {
        msg.replaceChildren(h('div', { class: 'feedback try', text: e.message }));
      }
    },
  });
  function drawHints() {
    const es = useEs() && state.stepsEs.length === state.steps.length;
    const steps = es ? state.stepsEs : state.steps;
    hintBox.hidden = !steps.length;
    hintBox.lang = es ? 'es' : 'en';
    hintBox.replaceChildren(
      h('p', { class: 'hint-head', text: L('Step by step', 'Paso a paso') }),
      h('ol', { class: 'steps' }, steps.map((x, i) => h('li', { class: i === steps.length - 1 ? 'new' : '', text: x }))),
    );
    const n = state.hintLevel;
    hintBtn.textContent = n === 0 ? L('💡 Hint', '💡 Pista') : n === 1 ? L('💡 Next step', '💡 Siguiente paso') : L('💡 Show answer', '💡 Ver respuesta');
    hintBtn.disabled = n >= 3;
    lastNote.hidden = n !== 2;
    lastNote.textContent = L('The last step shows the answer, so it will not count as right. Try it with the steps above first.', 'El último paso muestra la respuesta, así que no contará como correcta. Inténtalo primero con los pasos de arriba.');
  }
  drawHints();
  // Stuck: nothing typed for a while and no hint yet, so point to the next step.
  const nudge = () => {
    if (state.input || state.hintLevel >= 2 || state.task !== t) return;
    hintBtn.classList.add('nudge');
    msg.replaceChildren(h('div', { class: 'feedback try', text: L('Stuck? Tap the hint for the next step.', '¿Atascado? Toca la pista para ver el siguiente paso.') }));
  };
  const check = h('button', {
    class: 'primary',
    'data-bot': 'check',
    text: L('Check', 'Revisar'),
    onclick: async () => {
      if (!state.input || state.busy) return;
      sounds.wake(); // browsers allow sound only from a tap, so wake it now, before waiting on the server
      state.busy = true;
      check.disabled = true;
      try {
        const r = await api('/api/answer', { method: 'POST', body: { taskId: t.id, answer: state.input } });
        state.student = r.student;
        sounds.play(r.correct ? 'right' : 'wrong');
        if (r.retry) {
          display.classList.add('shake');
          setTimeout(() => display.classList.remove('shake'), 400);
          const es = useEs() && r.es?.feedback;
          msg.replaceChildren(h('div', { class: 'feedback try', lang: es ? 'es' : 'en', text: es || r.feedback }));
          if (r.hint) {
            setSteps({ ...r.hint, ...(r.es?.hint ? { es: r.es.hint } : {}) }); // the next step of the method shows on its own
            drawHints();
          }
          state.busy = false;
          setInput('');
        } else {
          resultScreen(r);
          return;
        }
      } catch (e) {
        msg.replaceChildren(h('div', { class: 'feedback try', text: e.message }));
      }
      state.busy = false;
      check.disabled = false;
    },
  });

  const speak = speakButton(t.prompt, t.es?.prompt);
  const watch = h('button', {
    class: 'ghost',
    'data-bot': 'watch',
    text: L('👀 Watch one first', '👀 Mira un ejemplo'),
    onclick: async (e) => {
      if (state.busy) return;
      if (e.detail) e.currentTarget.blur();
      try {
        const r = await api('/api/example', { method: 'POST', body: { taskId: t.id } });
        if (state.task !== t) return;
        exampleScreen({ ex: r.example, exEs: r.es?.example || null });
      } catch (err) {
        msg.replaceChildren(h('div', { class: 'feedback try', text: err.message }));
      }
    },
  });

  const dots = h('div', { class: 'progress', role: 'img', 'aria-label': `Task ${t.number} of ${t.of}` }, Array.from({ length: t.of }, (_, i) => h('span', { class: `dot ${i < t.number - 1 ? 'done' : i === t.number - 1 ? 'now' : ''}` })));
  const formTip = t.form === 'expr'
    ? L('Type an expression, like 4x − 10. Use x² or xⁿ for a power.', 'Escribe una expresión, como 4x − 10. Usa x² o xⁿ para una potencia.')
    : t.requireFraction
    ? L('Answer as a fraction, like 3/4.', 'Responde con una fracción, como 3/4.')
    : t.form === 'fraction'
      ? L('A fraction like 3/4 or a decimal both work.', 'Sirve una fracción como 3/4 o un decimal.')
      : null;

  const nodes = [
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: L('← Pause', '← Pausa'), onclick: () => homeScreen() }), h('div', { class: 'row' }, soundToggle(), currencyPill())),
    dots,
    storyNode(),
    h(
      'div',
      { class: 'card stack pop' },
      esToggle(taskScreen),
      t.review ? h('span', { class: 'badge', text: L('Quick review', 'Repaso rápido') }) : null,
      t.likeIt ? h('span', { class: 'badge', text: L('Try one like it', 'Intenta uno parecido') }) : null,
      t.mixed && !t.review ? h('span', { class: 'badge', text: L('Mixed practice', 'Práctica mixta') }) : null,
      t.fromTeacher ? h('span', { class: 'badge', text: L('From your teacher', 'De tu docente') }) : null,
      ...promptNodes(t.prompt, t.es?.prompt),
      formTip ? h('p', { class: 'muted small', text: formTip }) : null,
      h('div', { class: 'row wrap' }, speak, watch),
    ),
    display,
    hintBox,
    lastNote,
    msg,
    pad,
    h('div', { class: 'row answer-actions' }, hintBtn, check),
  ];
  show(...nodes);
  check.style.flex = '1';
  hintBtn.style.flex = '1';
  state.stuckTimer = setTimeout(nudge, STUCK_SECONDS * 1000);
  // attach after show(), which clears the previous screen's handler
  state.keyHandler = (e) => {
    if (e.target instanceof HTMLButtonElement && e.key === 'Enter') return; // let a focused button handle its own Enter
    if (onKey(e)) e.preventDefault();
    else if (e.key === 'Enter') check.click();
  };
  document.addEventListener('keydown', state.keyHandler);
}

const STUCK_SECONDS = 45;

// ---------- skills check (placement) ----------
async function startPlacement(restart) {
  try {
    const r = await api('/api/placement/start', { method: 'POST', body: restart ? { restart: true } : {} });
    state.student = r.student;
    state.task = r.task;
    state.input = '';
    state.busy = false;
    placementScreen();
  } catch (e) {
    alert(e.message);
  }
}

function placementScreen() {
  const t = state.task;
  const { display, pad, onKey } = numberPad();
  const msg = h('div', { role: 'alert' });
  const send = async (skip) => {
    if (state.busy || (!skip && !state.input)) return;
    state.busy = true;
    try {
      const r = await api('/api/placement/answer', { method: 'POST', body: { taskId: t.id, answer: state.input, skip } });
      state.student = r.student;
      state.input = '';
      state.busy = false;
      if (r.next) {
        state.task = r.next;
        placementScreen();
      } else placementDoneScreen(r.summary);
    } catch (e) {
      state.busy = false;
      msg.replaceChildren(h('div', { class: 'feedback try', text: e.message }));
    }
  };
  const done = h('button', { class: 'primary', 'data-bot': 'placement-next', text: L('Next', 'Siguiente'), onclick: () => send(false) });
  const notSure = h('button', { 'data-bot': 'placement-skip', text: L('Not sure yet', 'Todavía no sé'), onclick: () => send(true) });
  done.style.flex = '1';
  notSure.style.flex = '1';
  const formTip = t.requireFraction ? L('Answer as a fraction, like 3/4.', 'Responde con una fracción, como 3/4.') : null;
  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: L('← Later', '← Después'), onclick: () => homeScreen() }), h('div', { class: 'row' }, soundToggle(), h('div', { class: 'pill', text: L(`Skills check · ${t.number}`, `Prueba de habilidades · ${t.number}`) }))),
    t.number === 1
      ? h('p', { class: 'story center', text: L('No hints, no score, nothing to lose. Skip anything you have not learned yet.', 'Sin pistas, sin puntos, nada que perder. Salta lo que todavía no hayas aprendido.') })
      : null,
    h('div', { class: 'card stack pop' }, esToggle(placementScreen), ...promptNodes(t.prompt, t.es?.prompt), formTip ? h('p', { class: 'muted small', text: formTip }) : null, speakButton(t.prompt, t.es?.prompt)),
    display,
    msg,
    pad,
    h('div', { class: 'row answer-actions' }, notSure, done),
  );
  state.keyHandler = (e) => {
    if (e.target instanceof HTMLButtonElement && e.key === 'Enter') return;
    if (onKey(e)) e.preventDefault();
    else if (e.key === 'Enter') done.click();
  };
  document.addEventListener('keydown', state.keyHandler);
}

function placementDoneScreen(summary) {
  const list = (items) => h('ul', { class: 'plain' }, items.map((x) => h('li', { text: x })));
  show(
    h('div', { class: 'center stack pop' }, h('h2', { text: 'Skills check done!' }), h('p', { class: 'muted', text: 'Practice now starts right where it helps most.' })),
    summary.strong.length ? h('div', { class: 'card stack' }, h('h3', { text: 'Already strong' }), list(summary.strong)) : null,
    summary.startingWith.length ? h('div', { class: 'card stack' }, h('h3', { text: 'Starting with' }), list(summary.startingWith)) : null,
    h('button', { class: 'primary', 'data-bot': 'placement-done', text: `Go to the ${W('place')}`, onclick: homeScreen }),
  );
}

// Celebrations drawn over the screen, then removed. A right answer gets a quick burst of gold
// sparkles from the answer card. A new piece gets a slower shower of coloured stars and hearts
// from the top, and the piece's card glows. Skipped when the device asks for less motion.
const FX_COLORS = ['#ffb800', '#ff5fa8', '#9b5cff', '#24c6a0', '#4aa8ff'];
function celebrate(kind, anchor) {
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const layer = h('div', { class: `fx fx-${kind}`, 'aria-hidden': 'true' });
  const rnd = (a, b) => a + Math.random() * (b - a);
  if (kind === 'right' || kind === 'goal') {
    const goal = kind === 'goal';
    const box = (anchor || document.body).getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + Math.min(box.height, 120) / 2;
    const n = goal ? 24 : 18;
    for (let i = 0; i < n; i++) {
      const angle = (i / n) * Math.PI * 2 + rnd(-0.2, 0.2);
      const dist = goal ? rnd(120, 230) : rnd(80, 170);
      const spark = h('span', { class: 'spark', text: goal ? (i % 3 ? '★' : '🎯') : i % 3 ? '✦' : '✧' });
      spark.style.left = `${x}px`;
      spark.style.top = `${y}px`;
      spark.style.color = goal ? FX_COLORS[i % FX_COLORS.length] : i % 4 ? '#ffb800' : '#ff5fa8';
      spark.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
      spark.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
      spark.style.setProperty('--size', `${rnd(18, 32)}px`);
      spark.style.animationDelay = `${rnd(0, 0.08)}s`;
      layer.append(spark);
    }
  } else {
    const shapes = curWorld() === 'build' ? ['★', '✦', '⚙', '▲', '◆'] : ['★', '✦', '♥', '✿', '✧'];
    for (let i = 0; i < 36; i++) {
      const bit = h('span', { class: 'confetti', text: shapes[i % shapes.length] });
      bit.style.left = `${rnd(0, 100)}vw`;
      bit.style.color = FX_COLORS[i % FX_COLORS.length];
      bit.style.setProperty('--dx', `${rnd(-60, 60)}px`);
      bit.style.setProperty('--spin', `${rnd(-540, 540)}deg`);
      bit.style.setProperty('--size', `${rnd(16, 30)}px`);
      bit.style.animationDuration = `${rnd(1.6, 2.6)}s`;
      bit.style.animationDelay = `${rnd(0, 0.7)}s`;
      layer.append(bit);
    }
    for (const card of document.querySelectorAll('.new-piece, .unlock-item')) card.classList.add('glow');
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), kind === 'piece' ? 3600 : 1200);
}

function resultScreen(r) {
  const cls = r.correct ? 'good' : 'reveal';
  const names = state.catalog.skills;
  const es = useEs() && r.es ? r.es : null;
  const steps = es?.steps || r.steps;
  const card = h(
      'div',
      { class: `feedback ${cls} pop stack`, lang: es ? 'es' : 'en' },
      h('p', { text: es?.feedback || r.feedback }),
      r.correct ? null : h('p', { text: es ? `La respuesta es ${r.revealedAnswer}. Así se resuelve:` : `The answer is ${r.revealedAnswer}. Here is how:` }),
      r.correct || !steps ? null : h('ol', { class: 'steps' }, steps.map((step) => h('li', { text: step }))),
      h('p', { class: 'reward', text: plusCurrency(r.thread, Boolean(es)) }),
    );
  const kids = [esToggle(() => resultScreen(r)), card];
  if (r.likeItNext && !r.commissionComplete) kids.push(h('p', { class: 'muted center', text: L('Next: one like it, so you can use these steps yourself.', 'Ahora: uno parecido, para que uses estos pasos tú solo.') }));
  if (r.goalMet) kids.push(h('div', { class: 'unlock goal-banner pop', text: L(`🎯 Daily goal met! ${r.goalMet.goal} problems today. ${plusCurrency(r.goalMet.bonus, false)}`, `🎯 ¡Meta diaria cumplida! ${r.goalMet.goal} problemas hoy. ${plusCurrency(r.goalMet.bonus, true)}`) }));
  else if (r.today && !r.today.met) kids.push(h('p', { class: 'muted small center', text: L(`Today's goal: ${r.today.answered} of ${r.today.goal} problems`, `Meta de hoy: ${r.today.answered} de ${r.today.goal} problemas`) }));
  for (const u of r.unlocked) kids.push(h('div', { class: 'unlock unlock-item pop', text: L(`New item unlocked: ${pieceName(u)}`, `Nueva pieza desbloqueada: ${pieceName(u)}`) }));
  for (const k of r.newlyUnlockedSkills || []) kids.push(h('div', { class: 'unlock pop', text: L(`New skill opened: ${names[k]}`, `Nueva habilidad: ${names[k]}`) }));
  const nodes = [h('div', { class: 'topbar' }, h('div', { class: 'pill', text: state.student.nickname }), h('div', { class: 'row' }, soundToggle(), currencyPill())), ...kids];
  if (r.unlocked.length) nodes.push(h('div', { class: 'card avatar-wrap' }, avatar()));
  const next = h('button', {
    class: 'primary',
    'data-bot': 'next',
    text: r.commissionComplete ? (r.reward ? L(`See your new ${W('piece')}`, curWorld() === 'build' ? 'Ver tu equipo nuevo' : 'Ver tu pieza nueva') : L('See how you did', 'Ver cómo te fue')) : L('Next', 'Siguiente'),
    onclick: () => {
      state.busy = false;
      setSteps(null);
      state.input = '';
      state.story = '';
      state.storyEs = '';
      if (r.commissionComplete) rewardScreen(r);
      else {
        state.task = r.next;
        if (r.next.example) exampleScreen();
        else taskScreen();
      }
    },
  });
  nodes.push(next);
  show(...nodes);
  next.focus();
  if (r.correct && !r.revealed) celebrate('right', card);
  if (r.unlocked.length) celebrate('piece');
  else if (r.goalMet) celebrate('goal', document.querySelector('.goal-banner'));
}

// A good commission earns the next piece, already on the designer. One tap takes it off again
// (and puts back whatever was in that spot before).
function rewardScreen(r) {
  const after = () => (r.sessionDone ? wrapScreen(r.sessionDone) : homeScreen());
  const score = r.score ? h('p', { class: 'muted', text: `${r.score.correct} of ${r.score.total} right` }) : null;
  const done = h('button', { class: 'primary', 'data-bot': 'reward-done', text: r.sessionDone ? 'Next' : `Back to the ${W('place')}`, onclick: after });
  const header = h('div', { class: 'center stack' }, h('h2', { text: r.reward ? `${W('Job')} complete!` : `${W('Job')} complete` }), score, r.bonusThread ? h('p', { class: 'reward', text: `Bonus: ${plusCurrency(r.bonusThread, false)} for great work` }) : null);
  if (!r.reward) {
    const body = r.allCollected
      ? [h('p', { class: 'reward', text: plusCurrency(r.allCollected, false) }), h('p', { text: `You have every ${W('piece')} in every colour. Amazing work!` })]
      : [h('p', { class: 'reward', text: `${plusCurrency(r.effortThread, false)} for sticking with it` }), h('p', { text: r.rewardHint })];
    show(header, h('div', { class: 'card stack center pop' }, body), r.repaired ? h('p', { class: 'muted center', text: 'You worked on a building-block skill. That makes the next one easier.' }) : null, done);
    done.focus();
    return;
  }
  const { item, replaced } = r.reward;
  const slot = SLOTS.find((x) => x.id === item.slot);
  const where = slotName(curWorld(), item.slot, slot?.name || '').toLowerCase() || W('lockerLower');
  const locker = W('lockerLower');
  const itemName = pieceName(item);
  const replacedName = pieceName(replaced);
  let wearing = true;
  const pic = h('div', { class: 'card avatar-wrap' }, avatar());
  const note = h('p', { class: 'muted small center', 'aria-live': 'polite' });
  const toggle = h('button', { class: 'ghost' });
  const label = () => {
    toggle.textContent = wearing ? 'Take it off' : 'Put it on';
    note.textContent = wearing
      ? replaced
        ? `It took the place of your ${replacedName}, which is still in your ${locker}.`
        : `It's on your ${W('maker')} now. Find it anytime in your ${locker} under ${where}.`
      : replaced
        ? `Your ${replacedName} is back on. ${itemName} is in your ${locker}.`
        : `${itemName} is in your ${locker}.`;
  };
  toggle.addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true;
    const look = cleanLook(state.student.look);
    const wear = look.wear.filter((w) => itemById(w)?.slot !== item.slot);
    if (!wearing) wear.push(item.id);
    else if (replaced) wear.push(replaced.id);
    try {
      await saveWear(wear);
      wearing = !wearing;
      pic.replaceChildren(avatar());
      label();
    } catch (e) {
      alert(e.message);
    } finally {
      state.busy = false;
    }
  });
  label();
  show(
    header,
    h('div', { class: 'card stack center pop new-piece' }, h('span', { class: 'badge', text: curWorld() === 'build' ? 'New gear' : 'New piece' }), h('h3', { text: itemName })),
    pic,
    note,
    h('div', { class: 'row' }, toggle, done),
    r.repaired ? h('p', { class: 'muted center', text: 'You strengthened a building-block skill. Nice.' }) : null,
  );
  done.focus();
  celebrate('piece');
}

// Today's goal on the home screen: a few problems a day builds the habit.
function goalCard(today) {
  if (!today) return null;
  const pct = Math.min(100, Math.round((100 * today.answered) / today.goal));
  return h(
    'div',
    { class: `card goal ${today.met ? 'met' : ''}` },
    h('div', { class: 'row between' }, h('strong', { text: today.met ? '🎯 Goal met today!' : "🎯 Today's goal" }), h('span', { class: 'muted', text: `${Math.min(today.answered, today.goal)} of ${today.goal} problems` })),
    h('div', { class: 'track', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': "Today's goal" }, Object.assign(h('div', { class: 'fill' }), { style: `width:${pct}%` })),
    today.met ? h('p', { class: 'muted small', text: 'Nice work. Come back tomorrow to keep it going.' }) : null,
  );
}

// Shown once a day after a solid session: a natural place to stop.
function wrapScreen(d) {
  show(
    h('div', { class: 'center stack pop' }, h('h2', { text: 'Great session!' }), d.streak > 1 ? h('p', { class: 'reward', text: `🔥 ${d.streak} days in a row` }) : null),
    h(
      'div',
      { class: 'card stack center' },
      h('p', { text: `Today: ${d.answered} problems, ${d.correct} right, about ${Math.max(1, d.minutes)} minutes.` }),
      h('p', { class: 'muted', text: 'Your brain keeps building these skills after you stop. A little every day beats a lot at once. See you tomorrow!' }),
    ),
    h('button', { class: 'primary', 'data-bot': 'wrap-done', text: `Back to the ${W('place')}`, onclick: homeScreen }),
  );
}

// ---------- My look ----------
// Students pick their designer's features and styles directly. Nothing asks for or stores race or
// ethnicity, and no camera or photo is used. Each choice is a native radio button or checkbox, so
// arrow keys, Tab and screen readers work without extra code.
const LOOK_TABS = [
  { id: 'skin', label: 'Skin' },
  { id: 'face', label: 'Face' },
  { id: 'eyes', label: 'Eyes' },
  { id: 'hair', label: 'Hair' },
  { id: 'head', label: 'Head' },
  { id: 'style', label: 'Style' },
  { id: 'extras', label: 'Extras' },
];

function lookScreen({ tab = 'skin' } = {}) {
  const world = curWorld();
  const draft = cleanLook(lookIn(world));
  const owned = ownedIds();
  let active = tab;
  let dirty = false;
  const preview = h('div', { class: 'card avatar-wrap look-preview' });
  const panel = h('div', { class: 'look-panel stack', role: 'tabpanel', id: 'look-panel', tabindex: '-1' });
  const msg = h('p', { class: 'error', role: 'alert' });
  const paint = () => preview.replaceChildren(drawAvatar(draft, owned, { world }));

  const swatchColor = (field, item) => {
    if (field === 'skin') return item.base;
    if (field === 'lipColor' && (!item.hex || item.hex === 'gloss')) return pick('skin', draft.skin).lip;
    return item.hex;
  };

  // One set of choices. Pictures show the student's own designer with that choice applied.
  const group = (field, legend, { swatch = false, view = 'head', items = CHOICES[field], over = {}, note, era = false } = {}) => {
    const opts = items.map((item) => {
      const input = h('input', { type: 'radio', name: `look-${field}`, value: item.id, class: 'sr-only' });
      input.checked = draft[field] === item.id;
      input.addEventListener('change', () => input.checked && choose(field, item.id));
      let pic;
      if (swatch) {
        pic = h('span', { class: `swatch${item.hex === 'gloss' ? ' gloss' : ''}`, 'aria-hidden': 'true' });
        pic.style.background = swatchColor(field, item);
      } else {
        pic = drawAvatar({ ...draft, ...over, [field]: item.id }, owned, { view, hideHair: over.hideHair, label: '', world });
      }
      const name = era ? `${item.name} (${item.era === 'traditional' ? 'traditional' : 'modern take'})` : item.name;
      return h(
        'label',
        { class: `opt${swatch ? ' sw' : ''}${input.checked ? ' on' : ''}`, title: swatch ? item.name : null },
        input,
        pic,
        h('span', { class: swatch ? 'sr-only' : 'opt-name', text: name }),
        era ? h('span', { class: 'era', 'aria-hidden': 'true', text: item.era === 'traditional' ? 'Traditional' : 'Modern' }) : null,
      );
    });
    return h(
      'fieldset',
      { class: 'look-group' },
      h('legend', {}, legend, swatch ? h('span', { class: 'muted small picked', text: ` · ${pick(field, draft[field]).name}` }) : null),
      note ? h('p', { class: 'muted small', text: note }) : null,
      h('div', { class: swatch ? 'opts swatches' : 'opts thumbs' }, opts),
    );
  };

  const checks = (legend, items, field) =>
    h(
      'fieldset',
      { class: 'look-group' },
      h('legend', { text: legend }),
      h(
        'div',
        { class: 'checks' },
        items.map((item) => {
          const input = h('input', { type: 'checkbox', name: `look-${field}`, value: item.id });
          input.checked = draft[field].includes(item.id);
          input.addEventListener('change', () => {
            const set = new Set(draft[field]);
            if (input.checked) set.add(item.id);
            else set.delete(item.id);
            choose(field, [...set], item.id);
          });
          return h('label', { class: 'check' }, input, h('span', { text: item.name }));
        }),
      ),
    );

  const panels = {
    skin: () => [group('skin', 'Skin tone', { swatch: true, note: 'Pick any tone. You can change it anytime.' })],
    face: () => [
      group('face', 'Face shape', { view: 'head', over: { hideHair: true, headwear: 'none' } }),
      group('brows', 'Brows', { view: 'eyes' }),
      group('nose', 'Nose', { view: 'nose' }),
      group('lips', 'Lips', { view: 'mouth' }),
      group('lipColor', 'Lip color', { swatch: true }),
    ],
    eyes: () => [group('eyes', 'Eye shape', { view: 'eyes' }), group('eyeColor', 'Eye color', { swatch: true })],
    hair: () => {
      const hidden = pick('headwear', draft.headwear).covers === 'all';
      const textures = [...new Set(HAIR_STYLES.map((x) => x.texture))];
      return [
        hidden ? h('p', { class: 'callout card', text: 'Your head covering hides your hair. You can still pick a style here, or change the covering under Head.' }) : null,
        group('hairColor', 'Hair color', { swatch: true }),
        ...textures.map((t) => group('hair', t, { items: HAIR_STYLES.filter((x) => x.texture === t), over: { headwear: 'none' } })),
      ];
    },
    head: () => [group('headwear', 'Head covering', { view: 'head' }), group('headColor', 'Fabric color', { swatch: true })],
    style: () => {
      // Build Crew wears work clothes, so only the shirt colour applies there. The style is kept for Fashion Studio.
      if (world === 'build')
        return [
          group('styleColor', 'Work shirt color', { swatch: true }),
          h('p', { class: 'muted small', text: 'On the job site your builder wears work clothes, a safety vest and a hard hat. Your outfit style waits for you in Fashion Studio.' }),
        ];
      const families = [...new Set(STYLES.map((x) => x.family))];
      return [
        group('styleColor', 'Fabric color', { swatch: true }),
        h('p', { class: 'muted small', text: 'Classic clothes from around the world, each in a traditional form and a modern take. Wear anything you like.' }),
        ...families.map((f) => {
          const items = STYLES.filter((x) => x.family === f);
          const where = items[0].origin === 'Everyday' ? 'Everyday' : `${f} · ${items[0].origin}`;
          return group('style', where, { items, view: 'full', era: f !== 'Everyday' });
        }),
      ];
    },
    extras: () => [checks('Details', DETAILS, 'details'), group('glasses', 'Glasses', { view: 'face' }), group('earrings', 'Earrings', { view: 'head', over: { headwear: 'none' } })],
  };

  const tabButtons = LOOK_TABS.map((t) =>
    h('button', {
      role: 'tab',
      id: `look-tab-${t.id}`,
      'aria-controls': 'look-panel',
      class: 'look-tab',
      text: t.label,
      onclick: () => openTab(t.id),
    }),
  );
  const tabs = h('div', { class: 'look-tabs', role: 'tablist', 'aria-label': 'Parts of your look' }, tabButtons);
  tabs.addEventListener('keydown', (e) => {
    const i = LOOK_TABS.findIndex((t) => t.id === active);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: LOOK_TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const n = (next + LOOK_TABS.length) % LOOK_TABS.length;
    openTab(LOOK_TABS[n].id);
    tabButtons[n].focus();
  });

  function render(focus) {
    tabButtons.forEach((b, i) => {
      const on = LOOK_TABS[i].id === active;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', `look-tab-${active}`);
    panel.replaceChildren(...panels[active]().filter(Boolean));
    if (focus) panel.querySelector(`input[name="look-${focus.field}"][value="${focus.value}"]`)?.focus();
  }
  function openTab(id) {
    active = id;
    render();
  }
  // Pictures show the student's own designer, so a new pick redraws them; focus stays put.
  function choose(field, value, focusValue = value) {
    draft[field] = value;
    dirty = true;
    msg.textContent = '';
    paint();
    render({ field, value: focusValue });
  }

  const save = h('button', {
    class: 'primary grow',
    'data-bot': 'save-look',
    text: 'Save my look',
    onclick: async () => {
      if (state.busy) return;
      state.busy = true;
      save.disabled = true;
      try {
        const r = await api('/api/look', { method: 'POST', body: { look: draft } });
        state.student = r.student;
        dirty = false;
        homeScreen();
      } catch (e) {
        msg.textContent = e.message;
      } finally {
        state.busy = false;
        save.disabled = false;
      }
    },
  });
  const leave = () => {
    if (dirty && !confirm('Leave without saving your new look?')) return;
    homeScreen();
  };
  const reset = h('button', {
    class: 'ghost',
    text: 'Start over',
    onclick: () => {
      Object.assign(draft, cleanLook({ ...(world === 'build' ? BUILD_START_LOOK : DEFAULT_LOOK), wear: draft.wear })); // keeps the pieces she has on
      dirty = true;
      paint();
      render();
    },
  });

  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: '← Back', onclick: leave }), h('h2', { text: 'My look' }), h('span')),
    h('p', { class: 'muted center', text: world === 'build' ? 'Make your builder yours. Pick any features you like.' : 'Design your designer. Pick any features and styles you like.' }),
    preview,
    tabs,
    panel,
    msg,
    h('div', { class: 'row look-actions' }, reset, save),
  );
  paint();
  render();
}

// ---------- Wardrobe ----------
// Saves which pieces are on. Only pieces the student owns are kept (the server checks too).
async function saveWear(wear) {
  const look = { ...cleanLook(state.student.look), wear };
  const r = await api('/api/look', { method: 'POST', body: { look, wardrobe: true } });
  state.student = r.student;
}

const SLOT_VIEW = { head: 'head', neck: 'body', scarf: 'body', top: 'body', dress: 'full', outer: 'body', cape: 'full', wrist: 'body', bag: 'body', shoes: 'feet' };

// Every earned piece, one spot at a time. Picking one puts it on right away; each spot holds one.
// A piece earned in more than one colour gets a row of colour choices once it is on.
function wardrobeScreen(focus) {
  const owned = ownedIds();
  const world = curWorld();
  const look = cleanLook(lookIn(world));
  const names = state.catalog.skills;
  const mine = owned.map(itemById).filter(Boolean);
  const msg = h('p', { class: 'error', role: 'alert' });
  const without = (slot) => look.wear.filter((w) => itemById(w)?.slot !== slot);

  const choose = async (slot, id, field, value) => {
    if (state.busy) return;
    state.busy = true;
    try {
      await saveWear(id ? [...without(slot), id] : without(slot));
      wardrobeScreen({ field, value });
    } catch (e) {
      msg.textContent = e.message;
    } finally {
      state.busy = false;
    }
  };

  const groups = SLOTS.map((slot) => {
    const pieces = mine.filter((it) => it.slot === slot.id);
    if (!pieces.length) return null;
    const field = `wear-${slot.id}`;
    const current = look.wear.map(itemById).find((it) => it?.slot === slot.id) || null;
    const view = SLOT_VIEW[slot.id];
    const option = (value, name, wearId, checked, extra) => {
      const input = h('input', { type: 'radio', name: field, value, class: 'sr-only' });
      input.checked = checked;
      input.addEventListener('change', () => input.checked && choose(slot.id, wearId, field, value));
      const pic = drawAvatar({ ...look, wear: wearId ? [...without(slot.id), wearId] : without(slot.id) }, owned, { view, label: '', world });
      return h('label', { class: `opt${checked ? ' on' : ''}` }, input, pic, h('span', { class: 'opt-name', text: name }), extra ? h('span', { class: 'era', text: extra }) : null);
    };
    const bases = [...new Set(pieces.map((it) => it.base))];
    const opts = [option('none', 'None', null, !current)];
    for (const base of bases) {
      const versions = pieces.filter((it) => it.base === base);
      const on = current?.base === base;
      const shown = on ? current.id : base;
      opts.push(option(base, pieceName(itemById(base)), shown, on, versions.length > 1 ? `${versions.length} colours` : null));
    }
    let colours = null;
    const versions = current ? pieces.filter((it) => it.base === current.base) : [];
    if (versions.length > 1) {
      const cfield = `wear-color-${slot.id}`;
      colours = h(
        'div',
        { class: 'opts swatches', role: 'radiogroup', 'aria-label': `${pieceName(itemById(current.base))} colour` },
        versions.map((v) => {
          const input = h('input', { type: 'radio', name: cfield, value: v.id, class: 'sr-only' });
          input.checked = v.id === current.id;
          input.addEventListener('change', () => input.checked && choose(slot.id, v.id, cfield, v.id));
          const sw = h('span', { class: 'swatch', 'aria-hidden': 'true' });
          sw.style.background = colorHex(v.color) || '#ffffff';
          const colourName = colorName(v.color) || 'Colour';
          return h('label', { class: `opt sw${input.checked ? ' on' : ''}`, title: colourName }, input, sw, h('span', { class: 'sr-only', text: colourName }));
        }),
      );
    }
    return h('fieldset', { class: 'look-group' }, h('legend', { text: slotName(world, slot.id, slot.name) }), h('div', { class: 'opts thumbs' }, opts), colours);
  });

  const rewardCount = REWARD_ITEMS.filter((it) => owned.includes(it.id)).length;
  const colourCount = mine.filter((it) => it.kind === 'reward' && it.id !== it.base).length;
  const progress =
    rewardCount < REWARD_ITEMS.length
      ? `You have ${rewardCount} of ${REWARD_ITEMS.length} ${world === 'build' ? 'gear pieces' : 'pieces'}. Finish a ${W('job')} with 3 or more right to earn the next one.`
      : `You have all ${REWARD_ITEMS.length} ${world === 'build' ? 'gear pieces' : 'pieces'} and ${colourCount} colour versions. Each good ${W('job')} adds a new colour.`;
  const locked = SKILL_ITEMS.filter((i) => i.skill && !owned.includes(i.id));

  show(
    h('div', { class: 'topbar' }, h('button', { class: 'ghost', text: '← Back', onclick: homeScreen }), h('h2', { text: W('locker') }), h('span')),
    h('div', { class: 'card avatar-wrap look-preview' }, avatar()),
    h('button', { class: 'primary', text: '🪞 Change my look', onclick: () => lookScreen() }),
    h('p', { class: 'muted small', text: progress }),
    msg,
    groups,
    locked.length
      ? h(
          'div',
          { class: 'card stack' },
          h('h3', { text: world === 'build' ? 'Skill gear' : 'Skill pieces' }),
          h('div', { class: 'items' }, locked.map((i) => h('div', { class: 'item locked' }, h('strong', { text: pieceName(i) }), h('span', { class: 'muted', text: `Reach ${Math.round(i.threshold * 100)}% in ${names[i.skill]}` })))),
        )
      : null,
  );
  if (focus) app.querySelector(`input[name="${focus.field}"][value="${focus.value}"]`)?.focus();
}

// ---------- boot ----------
// The website caches itself with a service worker; the phone apps already carry their files.
if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
(async () => {
  if (window.rrLeaving) return; // front-door.js is opening the welcome page instead
  if (!state.token && prefs) {
    try {
      const { value } = await prefs.get({ key: 'rr_token' });
      if (value) {
        state.token = value;
        mem.rr_token = value;
      }
    } catch {
      /* no saved sign-in */
    }
  }
  if (playtestCode) return startPlaytest();
  applyWorld();
  if (state.token) homeScreen();
  else loginScreen();
})();

// Run playtest: claim the one-time link for a made-up student, then let it play on screen (playtest.js).
async function startPlaytest() {
  document.title = 'Runway Rally playtest';
  let claim;
  try {
    claim = await api('/api/playtest/claim', { method: 'POST', body: { code: playtestCode } });
    state.token = claim.token;
    mem.rr_token = claim.token;
  } catch (e) {
    return show(
      h(
        'div',
        { class: 'card stack' },
        h('h2', { text: 'This playtest link has run out' }),
        h('p', { text: 'Each playtest link works once, for 10 minutes. Go back to the teacher console and press Run playtest again.' }),
        h('p', { class: 'muted small', text: e.message }),
      ),
    );
  }
  applyWorld();
  const { runPlaytest } = await import('./playtest.js');
  // A tap by the bot is not a real tap, and browsers only allow sound after one. So the playtest bar has
  // a Sound button, and the watcher's first click or key anywhere on the page wakes the sound too.
  const sound = {
    wake: () => sounds.wake(),
    isOn: () => soundOn((k) => store.get(k)),
    set: (on) => store.set(SOUND_KEY, on ? '1' : '0'),
    tick: () => sounds.play('tap'),
  };
  runPlaytest({ state, app, h, home: homeScreen, sample: claim.sample !== false, className: claim.className || null, sound });
  homeScreen();
}
