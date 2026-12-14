// Free teacher keys: ask for one, confirm your email, get a new key, or stop update emails.
// Links in our emails open this page with a code after the #, so the code never reaches a server log.
const root = document.getElementById('teachers');
const back = root.firstElementChild;

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const show = (...nodes) => root.replaceChildren(back, ...nodes.flat().filter(Boolean));
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let out = {};
  try {
    out = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) throw new Error(cap(out.error) || 'Something went wrong. Please try again.');
  return out;
}

// read the code from the link, then take it out of the address bar
const m = /^#(confirm|newkey|unsub)=([A-Za-z0-9_.-]{10,200})$/.exec(location.hash);
const lost = location.hash === '#lost';
if (m) history.replaceState(null, '', location.pathname);
// "Get a free teacher key for this school" on the welcome page fills in the school's name
let pickedSchool = '';
{
  const sm = /^#school=(.{1,300})$/.exec(location.hash);
  if (sm) {
    try {
      pickedSchool = decodeURIComponent(sm[1]).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100);
    } catch {
      pickedSchool = '';
    }
    history.replaceState(null, '', location.pathname);
  }
}

function requestForm() {
  const started = Date.now();
  const name = h('input', { type: 'text', maxlength: 60, autocomplete: 'name', required: true });
  const school = h('input', { type: 'text', maxlength: 100, autocomplete: 'organization', required: true, value: pickedSchool || undefined });
  const email = h('input', { type: 'email', maxlength: 254, autocomplete: 'email', required: true, placeholder: 'you@yourschool.org' });
  const grade = h('select', { required: true }, h('option', { value: '', text: 'Pick one' }), ['5', '6', '7', '8'].map((g) => h('option', { value: g, text: `Grade ${g}` })), h('option', { value: 'Other', text: 'Other' }));
  const teacher = h('input', { type: 'checkbox', required: true });
  const trap = h('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' });
  const err = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'primary', type: 'submit', text: 'Send' });
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        err.textContent = '';
        try {
          const r = await post('/api/teacher-requests', { name: name.value, school: school.value, email: email.value, grade: grade.value, iAmTeacher: teacher.checked, website: trap.value, elapsedMs: Date.now() - started });
          show(
            h('h1', { text: r.emailOn ? 'Check your email' : 'We got your request' }),
            h('p', { class: 'done', text: r.emailOn ? `We sent a link to ${email.value}. Open it and press Confirm. If it isn't there in a few minutes, look in your spam or junk folder.` : "We'll email you once your key is ready." }),
          );
        } catch (ex) {
          err.textContent = ex.message;
          go.disabled = false;
        }
      },
    },
    h('label', {}, 'Your name', name),
    h('label', {}, 'School', school),
    h('label', {}, 'School email', email),
    h('label', {}, 'Grade you teach', grade),
    h('label', { class: 'hp', 'aria-hidden': 'true' }, 'Leave this empty', trap),
    h('label', { class: 'check' }, teacher, h('span', { text: 'I teach or work at a school, and I will use Runway Rally with my own students.' })),
    err,
    go,
  );
  show(
    h('h1', { text: 'Get a free teacher key' }),
    h('p', { text: 'Runway Rally is free for teachers. Fill this in and we email your key, usually within a minute when you use your school email address.' }),
    h('ol', {}, h('li', { text: 'Use your school email, like name@yourdistrict.k12.ga.us or name@yourdistrict.org. Your key comes by email, usually within a minute.' }), h('li', { text: 'Gmail and other personal email can\'t get a key.' }), h('li', { text: 'Students never need an email: they join with your class code and a nickname.' })),
    form,
    h('p', { class: 'muted' }, 'Lost your key? ', h('a', { href: '#lost', onclick: (e) => { e.preventDefault(); lostForm(); }, text: 'Get a new one' }), ' · ', h('a', { href: '/faq/', text: 'Questions? Read the FAQ' }), ' · ', h('a', { href: '/privacy/', text: 'Privacy policy' }), ' · ', h('a', { href: '/support/', text: 'Help' })),
  );
}

function lostForm() {
  const email = h('input', { type: 'email', maxlength: 254, autocomplete: 'email', required: true });
  const err = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'primary', type: 'submit', text: 'Email me a link' });
  show(
    h('h1', { text: 'Get a new teacher key' }),
    h('p', { text: "Enter the email your key was sent to. We'll email a link that gives you a new key. Your classes and students stay as they are." }),
    h(
      'form',
      {
        onsubmit: async (e) => {
          e.preventDefault();
          go.disabled = true;
          try {
            await post('/api/teacher-requests/lost', { email: email.value });
            show(h('h1', { text: 'Check your email' }), h('p', { class: 'done', text: `If ${email.value} has a teacher account, a link is on its way. It works for 24 hours.` }));
          } catch (ex) {
            err.textContent = ex.message;
            go.disabled = false;
          }
        },
      },
      h('label', {}, 'Email', email),
      err,
      go,
    ),
    h('p', { class: 'muted' }, h('a', { href: '/teachers/', onclick: (e) => { e.preventDefault(); requestForm(); }, text: 'Ask for a key instead' })),
  );
}

// A link from an email: one press does it (a press, not just opening the link, because some
// school email filters open every link to scan it).
function linkAction(kind, token) {
  const text = {
    confirm: ['Confirm your email', 'Press the button to confirm this is your email.', 'Confirm'],
    newkey: ['Get a new teacher key', 'Press the button and we email you a new key. Your old key stops working.', 'Send me a new key'],
    unsub: ['Stop update emails', "Press the button to stop Runway Rally update emails. You'll still get emails about your account, like a new key.", 'Stop update emails'],
  }[kind];
  const err = h('p', { class: 'error', role: 'alert' });
  const go = h('button', {
    class: 'primary',
    text: text[2],
    onclick: async () => {
      go.disabled = true;
      try {
        if (kind === 'unsub') {
          await post('/api/teacher-email/unsubscribe', { token });
          return show(h('h1', { text: "You're unsubscribed" }), h('p', { class: 'done', text: "You won't get update emails any more. You can turn them back on in the teacher console." }));
        }
        const r = await post('/api/teacher-requests/confirm', { token });
        const msg = {
          'key-sent': ['Your key is on its way', 'We emailed your teacher key with how to start. Then open the teacher console and paste it.'],
          'new-key': ['Your new key is on its way', 'We emailed your new teacher key. Your old one no longer works.'],
          review: ['Thanks, your email is confirmed', "We don't know your school's email domain yet, so a person checks it first. You'll get an email when your key is ready."],
          exists: ['You already have a key', 'This email already has a teacher account.'],
        }[r.result] || ['Done', ''];
        show(h('h1', { text: msg[0] }), h('p', { class: 'done', text: msg[1] }), r.result === 'exists' ? h('p', {}, h('a', { href: '#lost', onclick: (e) => { e.preventDefault(); lostForm(); }, text: 'Get a new key' })) : h('p', {}, h('a', { href: '/admin/', text: 'Open the teacher console' })));
      } catch (ex) {
        err.textContent = ex.message;
        go.disabled = false;
      }
    },
  });
  show(h('h1', { text: text[0] }), h('p', { text: text[1] }), err, go);
}

if (m) linkAction(m[1], m[2]);
else if (lost) lostForm();
else requestForm();
