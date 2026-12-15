// Run playtest: a made-up student plays the real game on screen while a teacher watches.
// It only presses the same buttons a student would (number pad, Hint, Check, Next), one at a time,
// with each tap ringed so it is easy to follow. The server tells this made-up student the answer
// (real students never get it), so it can show a realistic mix: most right, a hint, a wrong try,
// and a solved example. It plays in the class the teacher picked: the sample class, or one of theirs.
// It starts with a look, a world and the skills check put off, so it goes straight into a job.

// A teacher's playtest keeps playing job after job until they press Stop. A visitor on the welcome page
// gets a break after VISITOR_JOBS, so a tab left open there does not play all night; Keep playing goes on.
const VISITOR_JOBS = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function runPlaytest({ state, app, h, sample = true, className = null, sound = null }) {
  let paused = false;
  let stopped = false;
  // Slower doubles every wait, Faster cuts them to about a third
  const SPEEDS = [
    { name: 'Slow', times: 2 },
    { name: 'Normal', times: 1 },
    { name: 'Fast', times: 0.35 },
  ];
  let speed = 1;
  let lastSaid = '';
  let jobsDone = 0;
  let problems = 0;
  const plans = new Map(); // task id -> { steps, i }
  const reduceMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  // ---- a small box in the bottom-left corner, so it never covers the game ----
  const caption = h('span', { class: 'pt-caption', 'aria-live': 'polite', text: 'Starting a job…' });
  const where = sample ? 'your sample class' : className ? `your class ${className}` : 'your class';
  // each control is a small check box with its name beside it
  const box = (name, cls = '') => {
    const input = h('input', { type: 'checkbox' });
    const label = h('label', { class: `pt-check ${cls}`.trim() }, input, h('span', { text: name }));
    return { input, label };
  };
  const pauseBox = box('Pause');
  const slowBox = box('Slow');
  const fastBox = box('Fast');
  // Browsers keep a page silent until a person clicks or presses a key on it, and the bot's taps don't
  // count. So the answer sounds start once the watcher ticks Sound, or clicks anywhere on the page.
  const soundBox = box('Sound', 'pt-sound');
  soundBox.label.hidden = !sound;
  let heard = false; // has a real click woken the sound in this tab yet
  function soundLabel() {
    soundBox.input.checked = Boolean(heard && sound?.isOn());
    soundBox.label.classList.toggle('pt-attn', !heard);
    soundBox.label.title = heard ? '' : 'Tick to turn on sound';
  }
  soundLabel();
  const stopBtn = h('button', { class: 'pt-btn', type: 'button', text: 'Stop' });
  const moreBtn = h('button', { class: 'pt-btn pt-more', type: 'button', text: 'Keep playing', hidden: true });
  const note = sample ? 'A made-up student is playing in your sample class. Nothing here counts for a real class.' : `A made-up student is playing in ${where}. It shows on that class's list, so delete it when you're done.`;
  const controls = [pauseBox.label, slowBox.label, fastBox.label, stopBtn];
  const body = h('div', { class: 'pt-body' }, caption, h('div', { class: 'pt-actions' }, soundBox.label, ...controls, moreBtn));
  const hideBtn = h('button', { class: 'pt-hide', type: 'button', text: '–', title: 'Make this box smaller', 'aria-label': 'Make the playtest box smaller', 'aria-expanded': 'true' });
  const title = h('strong', { class: 'pt-title', text: '▶ Playtest', title: note });
  const bar = h('div', { class: 'playtest-box', role: 'region', 'aria-label': 'Playtest' }, h('div', { class: 'pt-head' }, title, hideBtn), body);
  hideBtn.addEventListener('click', () => {
    const small = !body.hidden;
    body.hidden = small;
    hideBtn.textContent = small ? '+' : '–';
    hideBtn.setAttribute('aria-expanded', String(!small));
    hideBtn.title = small ? 'Show the playtest controls' : 'Make this box smaller';
  });
  document.body.classList.add('playtest');
  document.body.append(bar);
  if (sound) {
    soundBox.input.addEventListener('change', () => {
      sound.set(heard ? soundBox.input.checked : true);
      heard = true;
      sound.wake();
      soundLabel();
      if (sound.isOn()) sound.tick(); // a tick, so the watcher hears it worked
    });
    // any real click or key on the page also counts, so sound starts even without the check box
    const wakeOnce = (e) => {
      if (soundBox.label.contains(e.target)) return;
      if (!e.isTrusted) return; // the bot's own taps don't count with the browser either
      document.removeEventListener('pointerdown', wakeOnce, true);
      document.removeEventListener('keydown', wakeOnce, true);
      if (heard) return;
      heard = true;
      sound.wake();
      soundLabel();
    };
    document.addEventListener('pointerdown', wakeOnce, true);
    document.addEventListener('keydown', wakeOnce, true);
  }
  const PAUSED = 'Paused. You can look around, then untick Pause.';
  pauseBox.input.addEventListener('change', () => {
    paused = pauseBox.input.checked;
    if (paused) {
      const was = lastSaid;
      say(PAUSED);
      lastSaid = was;
    } else say(lastSaid);
  });
  // Slow and Fast: tick one, or neither for normal speed
  function setSpeed(i) {
    speed = Math.max(0, Math.min(SPEEDS.length - 1, i));
    slowBox.input.checked = speed === 0;
    fastBox.input.checked = speed === SPEEDS.length - 1;
  }
  slowBox.input.addEventListener('change', () => setSpeed(slowBox.input.checked ? 0 : 1));
  fastBox.input.addEventListener('change', () => setSpeed(fastBox.input.checked ? SPEEDS.length - 1 : 1));
  stopBtn.addEventListener('click', () => {
    const name = state.student?.nickname || 'The playtest student';
    finish(`Stopped after ${jobsDone} ${jobsDone === 1 ? 'job' : 'jobs'}. ${name} is in ${where} in the teacher console, with this progress. Press Keep playing to go on, or close this tab.`);
  });
  moreBtn.addEventListener('click', () => {
    breakAt = jobsDone + VISITOR_JOBS;
    stopped = false;
    moreBtn.hidden = true;
    for (const c of controls) c.hidden = false;
    say('Starting another job.');
    setTimeout(loop, 400); // lets the last round finish winding down first
  });

  // from the welcome page (/#demo=...): a visitor is watching, not a teacher
  const visitor = Boolean(globalThis.rrPublicDemo);
  if (visitor) title.title = 'A made-up student is playing so you can see how it works. It is not in any real class.';
  const forVisitor = (text) => {
    if (!visitor) return text;
    if (text.startsWith('Stopped after')) return "Stopped. That's what students see. Press Keep playing to keep watching, or close this tab to go back to the welcome page.";
    if (text.startsWith('Taking a break')) return text;
    if (/teacher console/.test(text)) return 'The playtest ended. Close this tab and press Watch a playtest on the welcome page to start a new one.';
    return text;
  };

  let breakAt = VISITOR_JOBS;
  function say(text) {
    lastSaid = text;
    caption.textContent = paused ? PAUSED : text;
  }
  function finish(text) {
    text = forVisitor(text);
    stopped = true;
    paused = false;
    pauseBox.input.checked = false;
    say(text);
    for (const c of controls) c.hidden = true;
    moreBtn.hidden = false;
  }

  // waits that pause and stop can interrupt; the speed stretches or cuts every wait, even one under way
  async function wait(ms) {
    let left = ms;
    while (left > 0 || paused) {
      if (stopped) throw new Stop();
      await sleep(100);
      if (!paused) left -= 100 / SPEEDS[speed].times;
    }
    if (stopped) throw new Stop();
  }

  const $ = (sel) => app.querySelector(sel);
  const bot = (name) => $(`[data-bot="${name}"]`);
  const visible = (el) => Boolean(el?.isConnected && !el.disabled && !el.closest('[hidden]'));

  // Rings the button, then presses it, so the teacher sees each tap.
  async function tap(el, pause = 350) {
    if (!visible(el)) return false;
    el.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    el.classList.add('bot-tap');
    await wait(pause);
    el.click();
    setTimeout(() => el.classList.remove('bot-tap'), 250);
    return true;
  }

  // Types an answer on the number pad, one key at a time.
  async function type(answer) {
    if (state.input) await tap(bot('clear'), 200);
    // x² on screen is typed as ^ then 2 on the keypad
    const sup = { '⁰': '^0', '¹': '^1', '²': '^2', '³': '^3', '⁴': '^4', '⁵': '^5', '⁶': '^6', '⁷': '^7', '⁸': '^8', '⁹': '^9' };
    for (const ch of String(answer).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => sup[c])) {
      const key = $(`[data-key="${ch === '−' ? '-' : ch}"]`);
      if (!key) continue;
      await tap(key, 160);
      await wait(260);
    }
  }

  // How this made-up student handles a problem. The first few show each part of the game once;
  // after that it is mostly right, with the odd hint or wrong try, the way a real student plays.
  function planFor(task) {
    const n = ++problems;
    const steps =
      n === 1 ? ['hint', 'right'] : n === 2 ? ['wrong', 'right'] : n === 4 ? ['watch', 'right'] : pickPlan();
    return { steps: task.demo ? steps : ['skip'], i: 0 };
  }
  function pickPlan() {
    const r = Math.random();
    if (r < 0.65) return ['right'];
    if (r < 0.82) return ['wrong', 'right'];
    if (r < 0.95) return ['hint', 'right'];
    return ['watch', 'right'];
  }

  async function onTask() {
    const t = state.task;
    if (!plans.has(t.id)) plans.set(t.id, planFor(t));
    const plan = plans.get(t.id);
    const step = plan.steps[plan.i] || 'right';
    plan.i += 1;
    if (step === 'skip') return finish('This made-up student has no answer to type. Press Keep playing to try again.');
    if (step === 'hint') {
      say('Reading the problem… stuck, so asking for a hint.');
      await wait(1800);
      const before = state.hintLevel;
      await tap(bot('hint'));
      await until(() => state.hintLevel > before, 4000);
      say('Reading the first step of the hint.');
      return wait(2600);
    }
    if (step === 'watch') {
      say('Reading the problem… asking to watch a solved one first.');
      await wait(1800);
      await tap(bot('watch'));
      return until(() => bot('now-i-try'), 4000);
    }
    const answer = step === 'wrong' ? t.demo.wrong : t.demo.answer;
    say(step === 'wrong' ? 'Working it out… (this try will be wrong, to show what students see)' : 'Working it out…');
    await wait(step === 'right' && plan.i === 1 ? 2200 : 1200);
    say(`Typing ${answer}`);
    await type(answer);
    say('Checking the answer.');
    await tap(bot('check'));
    await until(() => !bot('check') || (!state.busy && !state.input), 6000);
    if (state.task === t && bot('check')) {
      say('Not right yet. Reading the feedback.');
      await wait(2600);
    }
  }

  async function until(test, ms) {
    for (let left = ms; left > 0; left -= 100) {
      if (test()) return true;
      await wait(100);
    }
    return false;
  }

  async function onLook() {
    say('Designing a look: picking a skin tone, hair and an outfit.');
    for (const tab of ['skin', 'hair', 'style']) {
      await tap(app.querySelector(`#look-tab-${tab}`), 300);
      await wait(700);
      const opts = [...app.querySelectorAll('.look-panel label.opt')];
      const pick = opts[Math.floor(Math.random() * opts.length)];
      if (pick) await tap(pick, 450);
      await wait(900);
    }
    say('Saving the look.');
    await tap(bot('save-look'));
    await until(() => !bot('save-look'), 5000);
  }

  // One step at a time: look at the screen, do what a student would do there.
  async function act() {
    if (bot('check-later')) {
      say('Skipping the skills check for now (real students usually take it first).');
      await wait(2200);
      return tap(bot('check-later'));
    }
    if (bot('placement-next')) {
      const t = state.task;
      say('Skills check: answering.');
      await wait(1500);
      if (t?.demo) {
        await type(t.demo.answer);
        return tap(bot('placement-next'));
      }
      return tap(bot('placement-skip'));
    }
    if (bot('placement-done')) {
      say('Skills check done.');
      await wait(2000);
      return tap(bot('placement-done'));
    }
    if (bot('world-keep')) {
      say('Keeping the world it started in.');
      await wait(1800);
      return tap(bot('world-keep'));
    }
    if (bot('look-design')) {
      say('First, the student designs their look.');
      await wait(1800);
      return tap(bot('look-design'));
    }
    if (bot('save-look')) return onLook();
    if (bot('check') && state.task) return onTask();
    if (bot('now-i-try')) {
      say('Reading a solved example, step by step.');
      await wait(4500);
      return tap(bot('now-i-try'));
    }
    if (bot('next')) {
      say(state.student && bot('next').textContent.includes('Next') ? 'Got feedback. On to the next problem.' : 'Job finished!');
      await wait(2600);
      return tap(bot('next'));
    }
    if (bot('reward-done')) {
      jobsDone += 1;
      say(`Job ${jobsDone} complete. Looking at the reward.`);
      await wait(3500);
      return tap(bot('reward-done'));
    }
    if (bot('wrap-done')) {
      say('Session summary.');
      await wait(3000);
      return tap(bot('wrap-done'));
    }
    const job = bot('continue') || app.querySelector('[data-bot="job"]');
    if (job) {
      if (visitor && jobsDone >= breakAt) {
        return finish(`Taking a break after ${jobsDone} jobs. Press Keep playing to keep watching, or close this tab to go back to the welcome page.`);
      }
      say(jobsDone ? 'Starting another job.' : 'Starting a job.');
      await wait(jobsDone ? 2000 : 600);
      const jobs = [...app.querySelectorAll('[data-bot="job"]')];
      return tap(bot('continue') || jobs[Math.floor(Math.random() * jobs.length)]);
    }
    if (app.querySelector('form')) return finish('The playtest sign-in ended. Press Run playtest in the teacher console to start a new one.');
    await wait(300);
    return 'idle';
  }

  let running = false;
  async function loop() {
    if (running) return;
    running = true;
    try {
      // plays until Stop; if nothing on screen is anything it knows how to press for a while, it stops
      let idle = 0;
      while (!stopped) {
        idle = (await act()) === 'idle' ? idle + 1 : 0;
        if (idle > 120) return finish('The playtest got stuck on this screen and stopped. Press Keep playing to try again.');
        await wait(200);
      }
    } catch (e) {
      if (!(e instanceof Stop)) finish(`The playtest stopped: ${e.message}`);
    } finally {
      running = false;
    }
  }
  loop();
}

class Stop extends Error {}
