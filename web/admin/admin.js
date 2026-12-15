// Teacher console. A teacher signs in with their own key (kept in sessionStorage only); the server owner uses ADMIN_TOKEN.
import { WORLDS, worldById } from '../worlds.js';
const root = document.getElementById('admin');

// A Brightspace launch hands over a signed teacher session in the URL fragment; it is scoped to that one course.
const fromLti = /^#lti=([A-Za-z0-9_.-]{20,2000})$/.exec(location.hash);
if (fromLti) {
  try {
    sessionStorage.setItem('rr_lti', fromLti[1]);
  } catch {
    /* memory only */
  }
  history.replaceState(null, '', location.pathname);
}
let ltiSession = fromLti ? fromLti[1] : (() => {
  try {
    return sessionStorage.getItem('rr_lti') || '';
  } catch {
    return '';
  }
})();
// Signing in with Google hands over a signed teacher session the same way (#google=...), for this tab only.
const fromGoogle = /^#google=([A-Za-z0-9_.-]{20,2000})$/.exec(location.hash);
if (fromGoogle) {
  try {
    sessionStorage.setItem('rr_google', fromGoogle[1]);
  } catch {
    /* memory only */
  }
  history.replaceState(null, '', location.pathname);
}
let googleSession = ltiSession ? '' : fromGoogle ? fromGoogle[1] : (() => {
  try {
    return sessionStorage.getItem('rr_google') || '';
  } catch {
    return '';
  }
})();
// The time zone goes along so "this week" and "last played" follow the teacher's clock.
const authHeaders = () => ({
  ...(ltiSession ? { 'x-lti-session': ltiSession } : googleSession ? { 'x-google-session': googleSession } : { 'x-admin-token': state.token }),
  'x-tz-offset': String(new Date().getTimezoneOffset()),
});

const state = {
  me: null,
  code: sessionStorage.getItem('rr_code') || '',
  token: sessionStorage.getItem('rr_admin') || '',
  data: null,
  fetchedAt: null,
  sort: 'attention',
  timer: null,
};

const AREA_LABELS = { jewelry_bench: 'Jewelry Bench', pattern_table: 'Pattern Table', runway: 'Runway', cards: 'Cards', story: 'Story', wardrobe: 'Wardrobe' };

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

function show(...nodes) {
  root.replaceChildren(...nodes.flat().filter(Boolean));
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { ...authHeaders(), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let out = {};
  try {
    out = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const msg = ltiSession && res.status === 401 ? 'Your session expired. Open Runway Rally again from your course in Brightspace.' : res.status === 503 ? 'Admin access is not set up on the server yet (ADMIN_TOKEN).' : out.error || 'Something went wrong.';
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return out;
}

const PRIVACY = '/privacy/';
const policyLink = (text = 'privacy policy') => h('a', { href: PRIVACY, target: '_blank', rel: 'noopener', text });
const AGREE_TEXT = 'My school has approved Runway Rally for this class, and I have read the privacy policy.';

// Download a file the server sends (one student's data) with the teacher's sign-in.
async function download(path) {
  const res = await fetch(path, { headers: authHeaders() });
  if (!res.ok) {
    let msg = 'Could not download.';
    try {
      msg = (await res.json()).error || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'runway-rally-student.json';
  const a = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const fmtDay = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '');

async function fetchClass() {
  const res = await fetch(`/api/admin/class/${encodeURIComponent(state.code)}`, { headers: authHeaders() });
  let body = {};
  try {
    body = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const msg = ltiSession && res.status === 401 ? 'Your session expired. Open Runway Rally again from your course in Brightspace.' : res.status === 403 ? body.error || 'You do not have access to that class.' : res.status === 503 ? 'Admin access is not set up on the server yet (ADMIN_TOKEN).' : body.error || 'Could not load the class.';
    throw new Error(msg);
  }
  return body;
}

function loginScreen(msg = '') {
  clearInterval(state.timer);
  const token = h('input', { type: 'password', id: 'token', autocomplete: 'off', placeholder: 'Your teacher key' });
  const err = h('p', { class: 'error', role: 'alert', text: msg });
  const go = h('button', { class: 'primary', type: 'submit', text: 'Sign in' });
  const form = h(
    'form',
    {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        state.token = token.value.trim();
        try {
          state.me = await api('/api/admin/me');
          sessionStorage.setItem('rr_admin', state.token);
          await classesScreen();
        } catch (ex) {
          err.textContent = ex.status === 403 ? 'That key is not right. Ask whoever runs Runway Rally for a new one.' : ex.message;
          go.disabled = false;
        }
      },
    },
    h('label', {}, 'Teacher key', token),
    h('p', { class: 'muted' }, 'Each teacher has their own key. No key yet? ', h('a', { href: '/teachers/', text: 'Get a free teacher key' }), '. Lost yours? ', h('a', { href: '/teachers/#lost', text: 'Get a new one' }), '.'),
    err,
    go,
  );
  // shown only when Google sign-in is set up on this server
  const google = h('div', { class: 'card stack', hidden: true }, h('p', { class: 'muted', text: 'Does your school use Google Classroom? Sign in with your school Google account to bring in your classes and rosters.' }), h('a', { class: 'button primary', href: '/google/teacher', text: 'Sign in with Google' }));
  fetch('/api/google/info')
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => {
      if (info?.enabled) google.hidden = false;
    })
    .catch(() => {});
  show(h('div', { class: 'login stack' }, h('h1', { text: 'Teacher console' }), h('p', { class: 'muted', text: 'See who is learning, who is stuck, and where to pull a small group.' }), h('div', { class: 'card' }, form), google, h('p', { class: 'muted' }, h('a', { href: '/faq/', target: '_blank', rel: 'noopener', text: 'Teacher FAQ' }), ' · ', policyLink('Privacy policy'), ' · ', h('a', { href: '/support/', target: '_blank', rel: 'noopener', text: 'Help' }))));
}

// ----- Google Classroom: bring in classes and their rosters -----
function googlePanel(notify) {
  const g = state.me?.google;
  if (!g?.on || state.me?.kind !== 'teacher') return null;
  const head = h('h2', { id: 'gc-h', text: 'Google Classroom' });
  if (!g.canImport) {
    return h(
      'section',
      { class: 'panel', 'aria-labelledby': 'gc-h' },
      head,
      h('p', { class: 'muted', text: g.linked ? 'Sign in with Google again to bring in more classes or read your rosters. Google sign-ins last an hour.' : 'Sign in with your school Google account to bring in your Google Classroom classes and their rosters. Your students then sign in with their school Google accounts, with no codes to hand out.' }),
      h('a', { class: 'button primary', href: '/google/teacher', text: 'Sign in with Google' }),
    );
  }
  const list = h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Loading your Google Classroom classes…' }));
  const err = h('p', { class: 'error', role: 'alert' });
  const ends = h('input', { type: 'date' });
  const agree = h('input', { type: 'checkbox', required: true });
  const go = h('button', { class: 'primary', type: 'submit', text: 'Bring in classes', disabled: true });
  const picks = [];
  api('/api/admin/google/courses')
    .then(({ courses }) => {
      list.replaceChildren();
      if (!courses.length) return list.append(h('p', { class: 'empty', text: 'No active Google Classroom classes where you are a teacher.' }));
      for (const c of courses) {
        const box = h('input', { type: 'checkbox', value: c.ref, disabled: c.imported === 'other' });
        if (!box.disabled) picks.push(box);
        const note = c.imported === 'yours' ? ` (already here as ${c.code}: ticking it reads its roster again)` : c.imported === 'other' ? ' (another teacher already brought this class in)' : '';
        list.append(h('label', { class: 'check' }, box, h('span', { text: c.name + note })));
      }
      go.disabled = !picks.length;
    })
    .catch((ex) => list.replaceChildren(h('p', { class: 'error', text: ex.message })));
  const form = h(
    'form',
    {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        const refs = picks.filter((b) => b.checked).map((b) => b.value);
        if (!refs.length) return (err.textContent = 'Tick at least one class.');
        go.disabled = true;
        try {
          const r = await api('/api/admin/google/import', { method: 'POST', body: { refs, endsOn: ends.value || null, agree: agree.checked } });
          const done = r.classes.map((c) => `${c.name} (${c.rosterSize} students on the roster)`).join(', ');
          await notify(`Brought in ${done}. Open a class to copy the link to post in Google Classroom.${r.problems?.length ? ` Not brought in: ${r.problems.join('. ')}.` : ''}`);
        } catch (ex) {
          err.textContent = ex.message;
          go.disabled = false;
        }
      },
    },
    list,
    h('label', {}, 'Last day of class (optional)', ends),
    h('label', { class: 'check' }, agree, h('span', {}, 'My school has approved Runway Rally for these classes, and I have read the ', policyLink(), '.')),
    err,
    go,
  );
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'gc-h' },
    head,
    h('p', { class: 'muted', text: 'Runway Rally reads only class names and which students are enrolled. It keeps a scrambled stand-in for each Google account, never names or emails. Students then sign in with their school Google account.' }),
    form,
  );
}

function retentionNote() {
  const r = state.me?.retention;
  if (!r) return null;
  const parts = [];
  if (r.answerDays) parts.push(`answer history older than ${r.answerDays} days`);
  if (r.inactiveDays) parts.push(`students who have not played for ${r.inactiveDays} days`);
  if (r.classEndDays !== undefined) parts.push(`classes ${r.classEndDays} days after their end date, with all their students`);
  return parts.length ? h('p', { class: 'muted', text: `Deleted automatically: ${parts.join('; ')}.` }) : null;
}

async function classesScreen(notice = '') {
  clearInterval(state.timer);
  state.data = null;
  const owner = state.me?.kind === 'owner';
  const [{ classes, usage }, { teachers, defaults }, requests, emailInfo, { districts, states = [] }] = await Promise.all([
    api('/api/admin/classes'),
    owner ? api('/api/admin/teachers') : Promise.resolve({ teachers: [], defaults: null }),
    owner ? api('/api/admin/teacher-requests').catch(() => null) : null,
    owner ? api('/api/admin/emails').catch(() => null) : null,
    owner ? api('/api/admin/districts') : Promise.resolve({ districts: [] }),
  ]);
  const teacherName = (id) => teachers.find((t) => t.id === id)?.name || '';
  const districtPick = (label, current, onchange) =>
    h('select', { 'aria-label': label, onchange }, h('option', { value: '', text: 'No district' }), districts.map((d) => h('option', { value: d.id, text: d.name, selected: d.id === current })));

  const err = h('p', { class: 'error', role: 'alert' });
  const name = h('input', { type: 'text', maxlength: 60, placeholder: 'Example: Period 3 Math', required: true });
  const ends = h('input', { type: 'date' });
  const agree = h('input', { type: 'checkbox', required: true });
  const legacy = owner ? h('input', { type: 'text', maxlength: 20, autocapitalize: 'characters', placeholder: 'Leave empty for a new code' }) : null;
  const who = owner ? h('select', {}, h('option', { value: '', text: 'No teacher yet' }), teachers.map((t) => h('option', { value: t.id, text: t.name }))) : null;
  const inDistrict = owner && districts.length ? districtPick('District', '', null) : null;
  const make = h(
    'form',
    {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const body = { name: name.value, endsOn: ends.value || null, agree: agree.checked };
          if (legacy?.value.trim()) body.code = legacy.value.trim().toUpperCase();
          if (who?.value) body.teacherId = who.value;
          if (inDistrict?.value) body.districtId = inDistrict.value;
          const r = await api('/api/admin/classes', { method: 'POST', body });
          await classesScreen(`Class created. Share this code with your class: ${r.class.code}`);
        } catch (ex) {
          err.textContent = ex.message;
        }
      },
    },
    h('label', {}, 'Class name', name),
    h('label', {}, 'Last day of class (optional)', ends),
    owner ? h('label', {}, 'Code students already use (owner only)', legacy) : null,
    owner ? h('label', {}, 'Teacher', who) : null,
    inDistrict ? h('label', {}, "District (empty: the teacher's district)", inDistrict) : null,
    h('label', { class: 'check' }, agree, h('span', {}, 'My school has approved Runway Rally for this class, and I have read the ', policyLink(), '.')),
    err,
    h('button', { class: 'primary', type: 'submit', text: 'Create class' }),
  );

  // a teacher key holds a limited number of classes and students (the owner and Brightspace have no limit)
  const ofLimit = (n, max, word) => (max ? `${n} of ${max} ${word}` : `${n} ${word}`);
  const classesFull = Boolean(usage?.maxClasses && usage.classes >= usage.maxClasses);
  const studentsFull = Boolean(usage?.maxStudents && usage.students >= usage.maxStudents);
  const usageLine = usage ? h('p', { class: 'stamp', text: `Using ${ofLimit(usage.classes, usage.maxClasses, 'classes')} · ${ofLimit(usage.students, usage.maxStudents, 'students')}` }) : null;
  const fullNote = classesFull || studentsFull
    ? h('div', { class: 'notice', role: 'status' }, h('p', { text: [
        classesFull ? `You have ${usage.classes} of ${usage.maxClasses} classes, so you can't make another one. Delete a class you no longer use to make room.` : null,
        studentsFull ? `You have ${usage.students} of ${usage.maxStudents} students, so no new students can join your classes. Delete students who have left to make room.` : null,
      ].filter(Boolean).join(' ') }))
    : null;

  const rows = classes.map((c) => {
    const assign = owner && c.kind === 'manual'
      ? h('select', { 'aria-label': `Teacher for ${c.code}`, onchange: async (e) => { await api(`/api/admin/class/${encodeURIComponent(c.code)}`, { method: 'PATCH', body: { teacherId: e.target.value || null } }); } }, h('option', { value: '', text: 'No teacher' }), teachers.map((t) => h('option', { value: t.id, text: t.name, selected: t.id === c.teacherId })))
      : null;
    const register = owner && c.kind === 'unregistered' ? h('button', { text: 'Let students join', onclick: async () => { if (!confirm(AGREE_TEXT)) return; await api('/api/admin/classes', { method: 'POST', body: { name: c.code, code: c.code, agree: true } }); classesScreen(`Students can join ${c.code} again.`); } }) : null;
    const approve = c.kind === 'manual' && !c.authorizedAt ? h('button', { text: 'Confirm approval', onclick: () => confirmApproval(c.code).then((ok) => ok && classesScreen(`Thanks. ${c.name || c.code} is confirmed.`)).catch((e) => alert(e.message)) }) : null;
    return h(
      'tr',
      {},
      h('td', { text: c.name || c.code }),
      h('td', { class: 'mono', text: c.code }),
      h('td', { text: c.students ?? '' }),
      h('td', { text: c.sample ? 'Sample: made-up students. No one can join, and it never counts toward your limits.' : [c.kind === 'unregistered' ? 'Not registered, so no one new can join' : c.endsOn ? `Ends ${fmtDay(c.endsOn)}` : c.kind === 'lti' ? 'Brightspace course' : c.kind === 'google' ? 'Google Classroom class' : 'No end date', c.kind === 'manual' && !c.joinOpen ? 'closed to new students' : null, c.kind === 'manual' && !c.authorizedAt ? 'school approval not confirmed' : null].filter(Boolean).join(' · ') }),
      owner ? h('td', {}, assign || (c.teacherId ? teacherName(c.teacherId) : '')) : null,
      owner ? h('td', {}, c.kind === 'unregistered' || c.sample ? '' : districtPick(`District for ${c.code}`, c.districtId, async (e) => { try { await api(`/api/admin/class/${encodeURIComponent(c.code)}`, { method: 'PATCH', body: { districtId: e.target.value || null } }); } catch (ex) { alert(ex.message); } })) : null,
      h('td', {}, h('button', { text: 'Open', onclick: () => openClass(c.code) }), register, approve),
    );
  });

  // the owner gives one teacher more (or fewer) classes or students; empty means the server default
  async function editLimits(t) {
    const ask = (word, now, def) => prompt(`Most ${word} ${t.name} can have. Leave empty for the default (${def || 'no limit'}). 0 means no limit.`, t.maxClasses != null || t.maxStudents != null ? String(now ?? '') : '');
    const c = ask('classes', t.maxClasses, defaults?.maxClasses);
    if (c === null) return;
    const s = ask('students across all their classes', t.maxStudents, defaults?.maxStudents);
    if (s === null) return;
    try {
      await api(`/api/admin/teachers/${t.id}`, { method: 'PATCH', body: { maxClasses: c.trim() || null, maxStudents: s.trim() || null } });
      await classesScreen(`Limits saved for ${t.name}.`);
    } catch (ex) {
      alert(ex.message);
    }
  }

  async function editEmail(t) {
    const v = prompt(`Email for ${t.name} (for update emails and getting a new key). Leave empty to remove it.`, t.email || '');
    if (v === null) return;
    try {
      await api(`/api/admin/teachers/${t.id}`, { method: 'PATCH', body: { email: v.trim() || null } });
      await classesScreen(`Email saved for ${t.name}.`);
    } catch (ex) {
      alert(ex.message);
    }
  }

  const teacherPanel = owner
    ? (() => {
        const tName = h('input', { type: 'text', maxlength: 60, placeholder: "Teacher's name", required: true });
        const tEmail = h('input', { type: 'email', maxlength: 254, placeholder: 'Email (optional)' });
        const tErr = h('p', { class: 'error', role: 'alert' });
        const keyBox = (label, key) => h('div', { class: 'notice' }, h('p', { text: label }), h('p', { class: 'mono key', text: key }), h('p', { class: 'muted', text: 'Copy it now and give it to the teacher privately. It will not be shown again.' }));
        const slot = h('div');
        return h(
          'section',
          { class: 'panel', 'aria-labelledby': 't-h' },
          h('h2', { id: 't-h', text: 'Teachers' }),
          h('p', { class: 'muted', text: `Each teacher signs in with their own key and sees only their own classes. Keep the admin token to yourself. Each key can hold ${defaults?.maxClasses ? `up to ${defaults.maxClasses} classes` : 'any number of classes'} and ${defaults?.maxStudents ? `${defaults.maxStudents} students` : 'any number of students'} unless you give that teacher their own limits.` }),
          slot,
          teachers.length
            ? h('div', { class: 'tablewrap' }, h('table', { class: 'plain' }, h('thead', {}, h('tr', {}, h('th', { text: 'Name' }), h('th', { text: 'Classes' }), h('th', { text: 'Students' }), districts.length ? h('th', { text: 'District' }) : null, h('th', { text: '' }))), h('tbody', {}, teachers.map((t) => h('tr', {}, h('td', {}, t.limits?.custom ? `${t.name} (own limits)` : t.name, h('span', { class: 'sub', text: [t.school, t.email ? `${t.email}${t.updatesOff ? ' · no updates' : ''}` : 'no email', t.createdAt ? `added ${when(t.createdAt)}` : null].filter(Boolean).join(' · ') })), h('td', { text: ofLimit(t.classes ?? 0, t.limits?.maxClasses, '') .trim() }), h('td', { text: ofLimit(t.students ?? 0, t.limits?.maxStudents, '').trim() }),
                districts.length ? h('td', {}, districtPick(`District for ${t.name}`, t.districtId, async (e) => { try { const r = await api(`/api/admin/teachers/${t.id}`, { method: 'PATCH', body: { districtId: e.target.value || null } }); await classesScreen(r.classesMoved ? `${t.name}'s ${r.classesMoved === 1 ? 'class is' : r.classesMoved + ' classes are'} now in that district. New classes they make go there too.` : `New classes ${t.name} makes go into that district.`); } catch (ex) { alert(ex.message); } })) : null,
                h('td', {},
                h('button', { text: 'Limits', onclick: () => editLimits(t) }),
                h('button', { text: 'Email', onclick: () => editEmail(t) }),
                h('button', { text: 'New key', onclick: async () => { if (!confirm(`Give ${t.name} a new key? Their old key stops working.`)) return; const r = await api(`/api/admin/teachers/${t.id}/key`, { method: 'POST' }); slot.replaceChildren(keyBox(`New key for ${t.name}:`, r.key)); } }),
                h('button', { class: 'ghost', text: 'Remove', onclick: async () => { if (!confirm(`Remove ${t.name}? Their key stops working. Their classes and students stay, and you can give the classes to another teacher.`)) return; await api(`/api/admin/teachers/${t.id}`, { method: 'DELETE' }); classesScreen(`${t.name} was removed.`); } }),
              ))))))
            : h('p', { class: 'empty', text: 'No teachers yet.' }),
          h('form', { class: 'row', onsubmit: async (e) => { e.preventDefault(); try { const r = await api('/api/admin/teachers', { method: 'POST', body: { name: tName.value, email: tEmail.value.trim() || undefined } }); await classesScreen(); document.querySelector('#t-h')?.parentElement.querySelector('div')?.replaceChildren(keyBox(`Key for ${r.teacher.name}:`, r.key)); } catch (ex) { tErr.textContent = ex.message; } } }, tName, tEmail, h('button', { class: 'primary', type: 'submit', text: 'Add teacher' })),
          tErr,
        );
      })()
    : null;

  const districtPanel = owner
    ? (() => {
        const dErr = h('p', { class: 'error', role: 'alert' });
        const setting = async (d, body, done) => {
          try {
            await api(`/api/admin/districts/${d.id}`, { method: 'PATCH', body });
            await classesScreen(done);
          } catch (ex) {
            alert(ex.message);
          }
        };
        const deleteData = async (d) => {
          const typed = prompt(`This deletes all ${d.classes ?? 0} classes in ${d.name}, with all ${d.students ?? 0} of their students and every answer, for good. Use it when the district's agreement ends or it asks for its data to be deleted. Type the district's name to confirm:`, '');
          if (typed === null) return;
          try {
            const r = await api(`/api/admin/districts/${d.id}/data`, { method: 'DELETE', body: { confirm: typed } });
            await classesScreen(`Deleted ${r.deleted.classes} classes and ${r.deleted.students} students from ${d.name}. The audit log records it.`);
          } catch (ex) {
            alert(ex.message);
          }
        };
        const remove = async (d) => {
          if (!confirm(`Remove ${d.name}? Its classes and students stay, without a district. To delete their data, use Delete all data first.`)) return;
          await api(`/api/admin/districts/${d.id}`, { method: 'DELETE' });
          await classesScreen(`${d.name} was removed.`);
        };
        const keepFor = async (d) => {
          const raw = prompt(`Delete ${d.name}'s student data after how many days? Students who have not played for that many days are deleted, answer history older than that is deleted, and classes are deleted that many days after their end date (whichever comes first with the site's own schedule). Leave it empty to follow the site's schedule.`, d.keepDays ?? '');
          if (raw === null) return;
          const keepDays = raw.trim() === '' ? null : Number(raw.trim());
          if (keepDays !== null && !(Number.isInteger(keepDays) && keepDays >= 1 && keepDays <= 3650)) return alert('Type a whole number of days from 1 to 3650, or leave it empty.');
          await setting(d, { keepDays }, keepDays ? `${d.name}'s student data is now deleted after ${keepDays} days.` : `${d.name} follows the site's schedule again.`);
        };
        const stateName = (code) => states.find((x) => x.code === code)?.name || code;
        const statePick = (label, current, onchange) =>
          h('select', { 'aria-label': label, onchange }, h('option', { value: '', text: current ? 'No state' : 'Pick a state' }), states.map((x) => h('option', { value: x.code, text: x.name, selected: x.code === current })));
        const yesNo = (on, onText, offText) => (on ? onText : offText);
        const standardsText = (d) => {
          if (!d.state) return "Georgia's codes (no state picked)";
          if (!d.standards) return '';
          return d.standards.mapped === 'state' ? `${d.standards.name}` : d.standards.mapped === 'common-core' ? `Common Core codes (${d.standards.name} are built on them)` : `Skill names only (${d.standards.name} codes not matched yet)`;
        };

        // Add a district: pick the state, then the district from that state's list (NCES), or type a name.
        const OTHER = '__other__';
        const addState = statePick('State', '', () => loadChoices());
        const addDistrict = h('select', { 'aria-label': 'District', disabled: true }, h('option', { value: '', text: 'Pick a state first' }));
        const typedName = h('input', { type: 'text', maxlength: 100, placeholder: 'Type the district name', hidden: true, 'aria-label': 'District name' });
        let choices = [];
        addDistrict.addEventListener('change', () => {
          typedName.hidden = addDistrict.value !== OTHER;
          if (!typedName.hidden) typedName.focus();
        });
        async function loadChoices() {
          dErr.textContent = '';
          typedName.hidden = true;
          const code = addState.value;
          addDistrict.replaceChildren(h('option', { value: '', text: code ? 'Loading districts...' : 'Pick a state first' }));
          addDistrict.disabled = true;
          if (!code) return;
          try {
            const r = await api(`/api/admin/district-choices/${code}`);
            choices = r.districts;
            const taken = new Set(districts.map((d) => d.ncesId).filter(Boolean));
            addDistrict.replaceChildren(
              h('option', { value: '', text: choices.length ? `Pick one of ${choices.length} districts in ${r.stateName}` : `No district list for ${r.stateName} yet` }),
              choices.filter((c) => !taken.has(c.id)).map((c) => h('option', { value: c.id, text: c.city ? `${c.name} (${c.city})` : c.name })),
              h('option', { value: OTHER, text: 'Not on the list: type the name' }),
            );
            addDistrict.disabled = false;
            if (!choices.length) (addDistrict.value = OTHER), (typedName.hidden = false);
          } catch (ex) {
            dErr.textContent = ex.message;
          }
        }
        const addForm = h(
          'form',
          {
            class: 'row',
            onsubmit: async (e) => {
              e.preventDefault();
              dErr.textContent = '';
              const state = addState.value || null;
              const picked = choices.find((c) => c.id === addDistrict.value);
              const name = picked ? picked.name : typedName.value.trim();
              if (!state) return (dErr.textContent = 'Pick the state first.');
              if (!name) return (dErr.textContent = 'Pick the district, or choose "Not on the list" and type its name.');
              try {
                const r = await api('/api/admin/districts', { method: 'POST', body: { name, state, ncesId: picked ? picked.id : null } });
                await classesScreen(`${r.district.name} was added. Pick it beside its teachers and classes.`);
              } catch (ex) {
                dErr.textContent = ex.message;
              }
            },
          },
          h('label', {}, 'State', addState),
          h('label', {}, 'District', addDistrict),
          typedName,
          h('button', { class: 'primary', type: 'submit', text: 'Add district' }),
        );

        return h(
          'section',
          { class: 'panel', 'aria-labelledby': 'dist-h' },
          h('h2', { id: 'dist-h', text: 'Districts' }),
          h('p', { class: 'muted', text: "Put each school district's classes in its district, so you can find and delete one district's data together when its agreement ends. Each district's settings apply to all its classes: family progress links, students deleting their own data, homework photo reading, Spanish first for every student, how long its student data is kept, and which state's standard codes teachers and families see. Classes a teacher makes go into the teacher's district. For Brightspace, add \"districtId\" to that platform in LTI_PLATFORMS so its courses are tagged on launch." }),
          districts.length
            ? h('div', { class: 'tablewrap' }, h('table', { class: 'plain' },
                h('thead', {}, h('tr', {}, h('th', { text: 'District' }), h('th', { text: 'Classes' }), h('th', { text: 'Students' }), h('th', { text: 'State standards' }), h('th', { text: 'Photo reading' }), h('th', { text: 'Language' }), h('th', { text: 'Keep data' }), h('th', { text: 'Family links' }), h('th', { text: 'Students delete own data' }), h('th', { text: '' }))),
                h('tbody', {}, districts.map((d) => h('tr', {},
                  h('td', {}, d.name, h('span', { class: 'sub', text: [d.state ? stateName(d.state) : null, d.ncesId ? `NCES ${d.ncesId}` : null].filter(Boolean).join(' · ') })),
                  h('td', { text: d.classes ?? 0 }),
                  h('td', { text: d.students ?? 0 }),
                  h('td', {}, statePick(`State for ${d.name}`, d.state, (e) => setting(d, { state: e.target.value || null }, e.target.value ? `${d.name} now shows ${stateName(e.target.value)}'s standards where Runway Rally has them.` : `${d.name} shows Georgia's codes again.`)), h('span', { class: 'sub', text: standardsText(d) })),
                  h('td', {}, h('button', { class: 'ghost small', 'aria-pressed': d.photos ? 'true' : 'false', 'aria-label': `Photo reading for ${d.name}`, text: yesNo(d.photos, 'Allowed', 'Off'), onclick: () => setting(d, { photos: !d.photos }, d.photos ? `Homework photo reading is off for every class in ${d.name}. Teachers there can still type problems in.` : `Teachers in ${d.name} can use homework photo reading again.`) })),
                  h('td', {}, h('button', { class: 'ghost small', 'aria-pressed': d.language === 'es' ? 'true' : 'false', 'aria-label': `Spanish first for ${d.name}`, text: d.language === 'es' ? 'Spanish first' : 'English first', onclick: () => setting(d, { language: d.language === 'es' ? 'en' : 'es' }, d.language === 'es' ? `${d.name} is back to English first. Students a teacher set to Spanish first keep it.` : `Every student in ${d.name} now sees Spanish first, with English under it. Teachers can still change one student.`) })),
                  h('td', {}, h('button', { class: 'ghost small', 'aria-label': `How long ${d.name} keeps data`, text: d.keepDays ? `${d.keepDays} days` : 'Site schedule', onclick: () => keepFor(d).catch((ex) => alert(ex.message)) })),
                  h('td', {}, h('button', { class: 'ghost small', 'aria-pressed': d.familyLinks ? 'true' : 'false', text: d.familyLinks ? 'Allowed' : 'Off', onclick: () => setting(d, { familyLinks: !d.familyLinks }, d.familyLinks ? `Family progress links are off for every class in ${d.name}. Links families already have stop working.` : `Family progress links are allowed again in ${d.name}.`) })),
                  h('td', {}, h('button', { class: 'ghost small', 'aria-pressed': d.selfDelete ? 'true' : 'false', text: d.selfDelete ? 'Allowed' : 'Off', onclick: () => setting(d, { selfDelete: !d.selfDelete }, d.selfDelete ? `Students in ${d.name} can no longer delete their own data; their teacher or you can.` : `Students in ${d.name} can delete their own data again.`) })),
                  h('td', {}, h('button', { class: 'danger', text: 'Delete all data', onclick: () => deleteData(d) }), h('button', { class: 'ghost', text: 'Remove', onclick: () => remove(d) })),
                ))),
              ))
            : h('p', { class: 'empty', text: 'No districts yet.' }),
          addForm,
          dErr,
        );
      })()
    : null;

  show(
    h('div', { class: 'head' }, h('div', {}, h('h1', { text: owner ? 'All classes' : 'Your classes' }), state.me?.name ? h('p', { class: 'stamp', text: `Signed in as ${state.me.name}` }) : null, usageLine), h('div', { class: 'actions' }, owner ? h('a', { class: 'button ghost', href: '/admin/prospects/', text: 'Sales targets' }) : null, h('button', { class: 'ghost', text: 'Sign out', onclick: signOut }))),
    notice ? h('div', { class: 'notice', role: 'status' }, h('p', { text: notice })) : null,
    fullNote,
    h('section', { class: 'panel', 'aria-labelledby': 'c-h' }, h('h2', { id: 'c-h', text: 'Classes' }), classes.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'plain' }, h('thead', {}, h('tr', {}, h('th', { text: 'Name' }), h('th', { text: 'Code' }), h('th', { text: 'Students' }), h('th', { text: 'Status' }), owner ? h('th', { text: 'Teacher' }) : null, owner ? h('th', { text: 'District' }) : null, h('th', { text: '' }))), h('tbody', {}, rows))) : h('p', { class: 'empty', text: 'No classes yet. Create one below and share its code with your students.' })),
    googlePanel((msg) => classesScreen(msg)),
    samplePanel(classes.find((c) => c.sample), classes),
    h('section', { class: 'panel', 'aria-labelledby': 'n-h' }, h('h2', { id: 'n-h', text: 'Create a class' }), h('p', { class: 'muted', text: 'Runway Rally makes a code students type to join, like K7QM-4XPA. Only codes made here work.' }), make),
    owner ? requestsPanel(requests) : null,
    teacherPanel,
    owner ? emailPanel(emailInfo) : null,
    !owner && state.me?.kind === 'teacher' && state.me.email ? updatesPanel() : null,
    districtPanel,
    h('section', { class: 'panel' }, h('h2', { text: 'How long data is kept' }), retentionNote(), h('p', { class: 'muted' }, 'Read the full ', policyLink(), ', the ', h('a', { href: '/faq/', target: '_blank', rel: 'noopener', text: 'teacher FAQ' }), ', or ', h('a', { href: '/support/', target: '_blank', rel: 'noopener', text: 'get help' }), '.')),
  );
}

async function openClass(code) {
  state.code = code;
  try {
    sessionStorage.setItem('rr_code', code);
  } catch {
    /* ignore */
  }
  try {
    state.data = await fetchClass();
    state.fetchedAt = new Date();
    dashboard();
  } catch (e) {
    alert(e.message);
  }
}

async function confirmApproval(code) {
  if (!confirm(AGREE_TEXT)) return false;
  await api(`/api/admin/class/${encodeURIComponent(code)}`, { method: 'PATCH', body: { agree: true } });
  return true;
}

async function renameStudent(s) {
  const nickname = prompt(`New nickname for ${s.nickname} (not a real name):`, '');
  if (!nickname) return;
  try {
    await api(`/api/admin/class/${encodeURIComponent(state.code)}/student/${s.id}`, { method: 'PATCH', body: { nickname } });
    await reload();
  } catch (e) {
    alert(e.message);
  }
}

async function setSpanishFirst(s) {
  try {
    await api(`/api/admin/class/${encodeURIComponent(state.code)}/student/${s.id}`, { method: 'PATCH', body: { spanishFirst: !s.spanishFirst } });
    await reload();
  } catch (e) {
    alert(e.message);
  }
}

async function newSignInCode(s) {
  if (!confirm(`Make a new sign-in code for ${s.nickname}? Their old code stops working. Use this when they lost theirs.`)) return;
  try {
    const r = await api(`/api/admin/class/${encodeURIComponent(state.code)}/student/${s.id}/sign-in-code`, { method: 'POST' });
    prompt(`New sign-in code for ${r.nickname}. Give it to them, and they tap "Played before? Use your sign-in code".`, r.recoveryCode);
  } catch (e) {
    alert(e.message);
  }
}

async function exportStudent(s) {
  try {
    await download(`/api/admin/class/${encodeURIComponent(state.code)}/student/${s.id}/export`);
  } catch (e) {
    alert(e.message);
  }
}

async function deleteStudent(s) {
  if (!confirm(`Delete ${s.nickname} and everything they have done in Runway Rally? This cannot be undone.`)) return;
  try {
    await api(`/api/admin/class/${encodeURIComponent(state.code)}/student/${s.id}`, { method: 'DELETE' });
    await reload();
  } catch (e) {
    alert(e.message);
  }
}

function managePanel() {
  const { classCode, endsOn, kind, joinOpen, authorizedAt, spanish, familyLinks, selfDelete, allow, world } = state.data;
  const toggle = h('button', {
    text: joinOpen ? 'Close to new students' : 'Open to new students',
    onclick: async () => {
      try {
        await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'PATCH', body: { joinOpen: !joinOpen } });
        await reload();
      } catch (e) {
        alert(e.message);
      }
    },
  });
  const joining = kind === 'manual'
    ? h('div', { class: 'row' }, h('p', { text: joinOpen ? 'New students can join with the class code.' : 'Closed: no one new can join. Students already in the class keep playing.' }), toggle)
    : null;
  // Spanish help: a "Ver en español" button on each problem, Spanish read-aloud and Spanish hints.
  const spanishToggle = h('button', {
    text: spanish ? 'Turn off Spanish help' : 'Turn on Spanish help',
    onclick: async () => {
      try {
        await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'PATCH', body: { spanish: !spanish } });
        await reload();
      } catch (e) {
        alert(e.message);
      }
    },
  });
  const districtEs = allow?.district?.language === 'es';
  const spanishRow = kind !== 'unregistered' && districtEs
    ? h('div', { class: 'row' }, h('p', { text: `Spanish first: ${allow.district.name} has every student see each problem in Spanish first, with English under it, for all its classes. Spanish help is on. You can still change one student with Spanish first on their row.` }))
    : kind !== 'unregistered'
    ? h(
        'div',
        { class: 'row' },
        h('p', {
          text: spanish
            ? 'Spanish help is on: students see a "Ver en español" button on each problem, with Spanish hints and read-aloud. The English stays on screen.'
            : 'Spanish help is off. Turn it on to give students a "Ver en español" button on each problem, for English learners.',
        }),
        spanishToggle,
      )
    : null;
  // The game world new students start in. Each student can still switch on their own home screen;
  // a world is only a look (same math and rewards), so nothing about a student decides it.
  const worldNow = worldById(world);
  const worldRow = kind !== 'unregistered'
    ? h(
        'div',
        { class: 'row' },
        h('p', { text: `Starting world: ${worldNow.name}. New students start there, and each student can switch between ${WORLDS.map((w) => w.name).join(' and ')} on their home screen. Same math and rewards in both.` }),
        ...WORLDS.filter((w) => w.id !== worldNow.id).map((w) =>
          h('button', {
            text: `Start new students in ${w.name}`,
            onclick: async () => {
              try {
                await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'PATCH', body: { world: w.id } });
                await reload();
              } catch (e) {
                alert(e.message);
              }
            },
          }),
        ),
      )
    : null;
  // Family progress links and "Delete my data" in the student app. A district can turn them off for all its classes.
  const districtName = allow?.district?.name;
  const switchRow = (key, on, districtOn, label, onText, offText) => {
    if (kind === 'unregistered') return null;
    if (districtOn === false) return h('div', { class: 'row' }, h('p', { text: `${label}: turned off by ${districtName || 'your district'} for all its classes.` }));
    return h(
      'div',
      { class: 'row' },
      h('p', { text: on ? onText : offText }),
      h('button', {
        text: on ? `Turn off ${label.toLowerCase()}` : `Turn on ${label.toLowerCase()}`,
        onclick: async () => {
          try {
            await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'PATCH', body: { [key]: !on } });
            await reload();
          } catch (e) {
            alert(e.message);
          }
        },
      }),
    );
  };
  const familyRow = switchRow('familyLinks', familyLinks !== false, allow?.district?.familyLinks, 'Family links',
    'Family links are on: under For grown-ups, a student can make a private read-only progress link for their family.',
    'Family links are off: students cannot make progress links, and links already made stop working.');
  const selfDeleteRow = switchRow('selfDelete', selfDelete !== false, allow?.district?.selfDelete, 'Self-delete',
    'Self-delete is on: a student can delete their own data under For grown-ups by typing their nickname.',
    'Self-delete is off: students are told to ask you. You can still delete any student here.');
  const approval = kind === 'manual'
    ? authorizedAt
      ? h('p', { class: 'muted', text: `School approval confirmed ${new Date(authorizedAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}.` })
      : h('div', { class: 'row' }, h('p', { text: 'Please confirm your school has approved Runway Rally for this class.' }), h('button', { text: 'Confirm approval', onclick: () => confirmApproval(classCode).then((ok) => ok && reload()).catch((e) => alert(e.message)) }))
    : null;
  const typed = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', placeholder: classCode, 'aria-label': 'Type the class code to confirm' });
  const del = h('button', { class: 'danger', text: 'Delete this class', disabled: true });
  typed.addEventListener('input', () => { del.disabled = typed.value.trim().toUpperCase() !== classCode; });
  del.addEventListener('click', async () => {
    try {
      const r = await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'DELETE', body: { confirm: classCode } });
      if (ltiSession) return show(h('div', { class: 'card' }, h('p', { text: `Deleted ${r.deleted === 1 ? '1 student' : r.deleted + ' students'} and their answers.` })));
      await classesScreen(`Class ${classCode} was deleted with ${r.deleted === 1 ? '1 student' : r.deleted + ' students'} and all their answers.`);
    } catch (e) {
      alert(e.message);
    }
  });
  const end = h('input', { type: 'date', value: endsOn || '' });
  const save = h('button', { text: 'Save end date', onclick: async () => { try { await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'PATCH', body: { endsOn: end.value || null } }); await reload(); } catch (e) { alert(e.message); } } });
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'd-h' },
    h('h2', { id: 'd-h', text: 'Class data' }),
    joining,
    spanishRow,
    worldRow,
    familyRow,
    selfDeleteRow,
    districtName ? h('p', { class: 'muted', text: `This class is in ${districtName}.${allow.district.keepDays ? ` ${districtName} has its students' data deleted after ${allow.district.keepDays} days: students who have not played that long, answers older than that, and classes that long after their end date.` : ''}` }) : null,
    kind === 'manual' ? h('div', { class: 'row' }, h('label', {}, 'Last day of class', end), save) : null,
    approval,
    retentionNote(),
    h('p', { class: 'muted', text: "Download data on a student's row gives everything kept about that student, for a parent's request to see it. Rename fixes a nickname that is unkind or is a real name. New sign-in code helps a student who lost theirs. With Spanish help on, Spanish first shows that student every problem in Spanish (English under it) from the start, with no tap; they can still switch." }),
    h('p', { class: 'muted', text: `To delete everything for this class, type ${classCode} and press Delete. Every student in it and all their answers are removed for good.` }),
    h('div', { class: 'row' }, typed, del),
  );
}

// ---------- the state and district whose standard codes this class shows ----------
// A teacher picks her state (all 50 and DC) and, if she likes, her district from the NCES list. The codes
// beside each skill, weekly reports and family pages switch to that state's. A district the owner set wins.
function standardsPanel() {
  const { classCode, standards, standardsChoice: pick, kind } = state.data;
  if (!pick || kind === 'unregistered') return null;
  const now = standards?.name ? `Codes shown now: ${standards.name}${standards.mapped === 'common-core' ? ' (shown as Common Core codes, which can be numbered differently)' : standards.mapped === 'none' ? ' (skill names only, until we match its codes)' : ''}.` : '';
  if (pick.from === 'district') {
    return h('section', { class: 'panel', 'aria-labelledby': 'st-h' }, h('h2', { id: 'st-h', text: 'State standards' }), h('p', { class: 'muted', text: `${state.data.allow?.district?.name || 'Your district'} sets the state for this class. ${now}` }));
  }
  const msg = h('p', { class: 'muted', role: 'status' });
  const save = async (body, done) => {
    try {
      await api(`/api/admin/class/${encodeURIComponent(classCode)}`, { method: 'PATCH', body });
      await reload();
      msg.textContent = done;
    } catch (e) {
      msg.textContent = e.message;
    }
  };
  const stateSel = h('select', { 'aria-label': 'Your state' }, h('option', { value: '', text: 'Georgia (the default)' }), pick.states.map((x) => h('option', { value: x.code, text: x.name })));
  stateSel.value = pick.state || '';
  const districtSel = h('select', { 'aria-label': 'Your district', disabled: true }, h('option', { value: '', text: pick.district ? pick.district.name : 'Pick a state first' }));
  const schoolSel = h('select', { 'aria-label': 'Your school', disabled: true }, h('option', { value: '', text: pick.school ? pick.school.name : 'Pick a district first' }));
  const fillSchools = async (code, districtId) => {
    schoolSel.replaceChildren(h('option', { value: '', text: 'Loading schools...' }));
    schoolSel.disabled = true;
    try {
      const r = await api(`/api/admin/district-choices/${code}/${districtId}/schools`);
      schoolSel.replaceChildren(h('option', { value: '', text: r.schools.length ? 'Your school (optional)' : 'No schools listed for this district' }), r.schools.map((x) => h('option', { value: x.id, text: [x.name, x.grades ? `grades ${x.grades}` : null, x.city].filter(Boolean).join(', ') })));
      schoolSel.value = pick.school && pick.district?.id === districtId ? pick.school.id : '';
      schoolSel.disabled = !r.schools.length;
    } catch (e) {
      schoolSel.replaceChildren(h('option', { value: '', text: 'Could not load schools' }));
      msg.textContent = e.message;
    }
  };
  const fillDistricts = async (code) => {
    districtSel.replaceChildren(h('option', { value: '', text: 'Loading districts...' }));
    districtSel.disabled = true;
    try {
      const r = await api(`/api/admin/district-choices/${code}`);
      districtSel.replaceChildren(h('option', { value: '', text: `Your district in ${r.stateName} (optional)` }), r.districts.map((d) => h('option', { value: d.id, text: d.city ? `${d.name} (${d.city})` : d.name })));
      districtSel.value = pick.state === code && pick.district ? pick.district.id : '';
      districtSel.disabled = false;
    } catch (e) {
      districtSel.replaceChildren(h('option', { value: '', text: 'Could not load districts' }));
      msg.textContent = e.message;
    }
  };
  if (pick.state) fillDistricts(pick.state);
  if (pick.state && pick.district) fillSchools(pick.state, pick.district.id);
  stateSel.addEventListener('change', () => save({ standardsState: stateSel.value || null }, stateSel.value ? `Switched to ${stateSel.selectedOptions[0].text}. Pick your district if you like.` : 'Back to Georgia standards.'));
  districtSel.addEventListener('change', () => save({ standardsDistrict: districtSel.value || null }, districtSel.value ? `Saved ${districtSel.selectedOptions[0].text}. Pick your school if you like.` : 'District cleared.'));
  schoolSel.addEventListener('change', () => save({ standardsSchool: schoolSel.value || null }, schoolSel.value ? `Saved ${schoolSel.selectedOptions[0].text}.` : 'School cleared.'));
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'st-h' },
    h('h2', { id: 'st-h', text: 'State standards' }),
    h('p', { class: 'muted', text: `Pick your state, district and school. The standard codes beside each skill, in weekly reports and on family pages switch to your state's. New classes you make start with the same choice. ${now}` }),
    h('div', { class: 'row' }, h('label', {}, 'State', stateSel), h('label', {}, 'District', districtSel), h('label', {}, 'School', schoolSel)),
    msg,
  );
}

// ---------- homework practice: the teacher's own assignments as commissions ----------
const classPath = () => `/api/admin/class/${encodeURIComponent(state.code)}`;

function homeworkPanel() {
  const { assignments = [], homework = {} } = state.data;
  const setLive = async (a, live) => {
    try {
      await api(`${classPath()}/assignments/${a.id}`, { method: 'PATCH', body: { live } });
      await reload();
    } catch (e) {
      alert(e.message);
    }
  };
  const remove = async (a) => {
    if (!confirm(`Delete "${a.title}"? Students who are partway through it can still finish.`)) return;
    try {
      await api(`${classPath()}/assignments/${a.id}`, { method: 'DELETE' });
      await reload();
    } catch (e) {
      alert(e.message);
    }
  };
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'hw-h' },
    h('div', { class: 'toolbar' }, h('h2', { id: 'hw-h', text: 'Homework practice' }), h('button', { class: 'primary', text: 'Add an assignment', onclick: () => assignmentScreen(null) })),
    h('p', {
      class: 'muted',
      text: homework.photos
        ? 'Turn your own assignment into a commission: take a photo, use a screenshot, or type the problems in. You check every problem and answer before students see it.'
        : 'Turn your own assignment into a commission by typing the problems in. You check every problem and answer before students see it.',
    }),
    homework.offBy ? h('p', { class: 'muted', text: `${homework.offBy} has turned off photo reading, so no photos are sent to our AI provider for this class.` }) : null,
    assignments.length
      ? h(
          'div',
          { class: 'tablewrap' },
          h(
            'table',
            { class: 'plain' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Assignment' }), h('th', { text: 'Problems' }), h('th', { text: 'Students see it' }), h('th', { text: '' }))),
            h(
              'tbody',
              {},
              assignments.map((a) =>
                h(
                  'tr',
                  {},
                  h('td', { text: a.title }),
                  h('td', { text: String(a.problems.length) }),
                  h('td', {}, h('span', { class: a.live ? 'chip' : 'chip idle', text: a.live ? 'Yes' : 'Hidden' })),
                  h(
                    'td',
                    { class: 'rowactions' },
                    h('button', { class: 'ghost small', text: a.live ? 'Hide' : 'Show to students', onclick: () => setLive(a, !a.live) }),
                    h('button', { class: 'ghost small', text: 'Edit', onclick: () => assignmentScreen(a) }),
                    h('button', { class: 'ghost small', text: 'Delete', 'aria-label': `Delete ${a.title}`, onclick: () => remove(a) }),
                  ),
                ),
              ),
            ),
          ),
        )
      : h('p', { class: 'empty', text: 'No assignments yet.' }),
  );
}

// Shrinks a photo or screenshot in the browser before it is sent: about 1,600 pixels on the long side is
// plenty to read, and the AI reader scales anything bigger down anyway. Big PNG screenshots become a small JPEG.
const PICTURE_MAX_BYTES = 40 * 1024 * 1024; // refuse anything larger before trying to open it
function shrinkPhoto(file, max = 1600) {
  return new Promise((resolveP, reject) => {
    if (!file || (file.type && !file.type.startsWith('image/'))) return reject(new Error('That file is not a picture. Use a photo or a screenshot.'));
    if (file.size > PICTURE_MAX_BYTES) return reject(new Error('That picture is very large. Try a screenshot, or a photo from the camera.'));
    // Read the file as a data: URL. A blob: URL would be blocked by the page's security policy
    // (img-src allows only 'self' and data:), and every picture would fail to open.
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('That picture could not be opened here. Try a JPEG or PNG, or take a screenshot of it.'));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = c.getContext('2d');
        // Screenshots can have see-through parts, which turn black in a JPEG and hide dark text. Paint white first.
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolveP(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('That picture could not be opened here. Try a JPEG or PNG, or take a screenshot of it.'));
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// The first picture in a paste or a drop, if there is one.
function pictureFrom(dataTransfer) {
  for (const item of dataTransfer?.items || []) if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
  for (const f of dataTransfer?.files || []) if (f.type.startsWith('image/')) return f;
  return null;
}

function assignmentScreen(existing) {
  clearInterval(state.timer); // the class page refreshes itself; this screen must not be wiped mid-edit
  const { skills, skillInfo = {}, homework = {} } = state.data;
  const draft = existing
    ? { title: existing.title, live: existing.live, problems: existing.problems.map((p) => ({ ...p, hints: [...(p.hints || [])], flag: null })) }
    : { title: '', live: false, problems: [] };
  const skillIds = Object.keys(skills).sort((a, b) => (skillInfo[a]?.grade ?? 99) - (skillInfo[b]?.grade ?? 99));
  const blank = () => ({ prompt: '', answer: '', skill: '', hints: ['', '', ''], flag: null });
  if (!draft.problems.length) draft.problems.push(blank());

  const list = h('div', { class: 'stack' });
  const found = h('div', { class: 'stack' });
  const err = h('p', { class: 'error', role: 'alert' });

  function problemCard(p, k) {
    const prompt = h('textarea', { rows: '2', maxlength: '400', 'aria-label': `Problem ${k + 1} question` });
    prompt.value = p.prompt;
    prompt.addEventListener('input', () => (p.prompt = prompt.value));
    const answer = h('input', { type: 'text', maxlength: '60', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', placeholder: '12, -3, 3/4 or 4x - 10', 'aria-label': `Problem ${k + 1} answer` });
    answer.value = p.answer;
    answer.addEventListener('input', () => (p.answer = answer.value));
    const skill = h(
      'select',
      { 'aria-label': `Problem ${k + 1} skill` },
      h('option', { value: '', text: 'Pick the skill…' }),
      skillIds.map((id) => h('option', { value: id, text: `${skills[id]}${skillInfo[id]?.grade ? ` (grade ${skillInfo[id].grade})` : ''}`, selected: p.skill === id })),
    );
    skill.addEventListener('change', () => (p.skill = skill.value));
    const hints = [0, 1, 2].map((j) => {
      const inp = h('input', { type: 'text', maxlength: '200', placeholder: j === 2 ? 'Last hint: gives the answer (filled in if blank)' : `Hint ${j + 1} (optional)`, 'aria-label': `Problem ${k + 1} hint ${j + 1}` });
      inp.value = p.hints[j] || '';
      inp.addEventListener('input', () => (p.hints[j] = inp.value));
      return inp;
    });
    return h(
      'div',
      { class: 'problem' },
      h(
        'div',
        { class: 'toolbar' },
        h('strong', { text: `Problem ${k + 1}` }),
        p.flag ? h('span', { class: 'chip warn', text: p.flag }) : null,
        h('button', {
          class: 'ghost small',
          text: 'Remove',
          onclick: () => {
            draft.problems.splice(k, 1);
            renderList();
          },
        }),
      ),
      h('label', {}, 'Question', prompt),
      h('div', { class: 'row' }, h('label', {}, 'Answer', answer), h('label', { class: 'grow' }, 'Skill it practices', skill)),
      h('details', {}, h('summary', { text: 'Hints (students see them one at a time)' }), h('div', { class: 'stack' }, hints)),
    );
  }
  function renderList() {
    list.replaceChildren(...draft.problems.map(problemCard));
  }

  // Two ways in on phones and tablets: the camera, or a picture already saved (screenshots included).
  // On a computer the camera button is hidden; teachers pick a file, drop one on the box, or paste a screenshot.
  const cameraInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const pickInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,image/*', hidden: true });
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  const cameraBtn = touch ? h('button', { type: 'button', text: '📷 Take a photo', onclick: () => cameraInput.click() }) : null;
  const pickBtn = h('button', { type: 'button', text: '🖼️ Choose a picture or screenshot', onclick: () => pickInput.click() });
  const status = h('p', { class: 'muted', role: 'status' });
  const dropZone = h(
    'div',
    { class: 'dropzone', tabindex: '0', 'aria-label': 'Photo or screenshot of the assignment' },
    h('div', { class: 'row' }, cameraBtn, pickBtn),
    h('p', { class: 'muted', text: touch ? 'Take a photo of the page, or pick a screenshot from your photos.' : 'Or drop a picture here, or copy a screenshot and paste it with Ctrl+V (⌘V on a Mac).' }),
    status,
  );
  let busy = false;
  async function readPicture(file) {
    if (!file || busy) return;
    busy = true;
    for (const b of [cameraBtn, pickBtn]) if (b) b.disabled = true;
    status.textContent = 'Reading the picture…';
    found.replaceChildren();
    try {
      const image = await shrinkPhoto(file);
      const r = await api(`${classPath()}/homework/read`, { method: 'POST', body: { image } });
      // drop the empty starter problem, then add what was read
      draft.problems = draft.problems.filter((p) => p.prompt.trim() || p.answer.trim());
      draft.problems.push(...r.problems);
      if (!draft.problems.length) draft.problems.push(blank());
      renderList();
      found.replaceChildren(
        ...[
          h('p', { class: 'notice', text: r.problems.length ? `Found ${r.problems.length} ${r.problems.length === 1 ? 'problem' : 'problems'}. Check each question, answer and skill below. Ones with a note need a closer look.` : 'No problems with a number or expression answer were found in that picture.' }),
          r.note ? h('p', { class: 'muted', text: r.note }) : null,
          r.skipped.length
            ? h('details', { open: !r.problems.length }, h('summary', { text: `${r.skipped.length} left out (the game can check answers that are a number or an expression, like 4x - 10)` }), h('ul', {}, r.skipped.map((s) => h('li', { text: `${s.text}: ${s.reason}` }))))
            : null,
        ].filter(Boolean),
      );
    } catch (e) {
      found.replaceChildren(h('p', { class: 'error', text: e.message }));
    }
    status.textContent = '';
    for (const b of [cameraBtn, pickBtn]) if (b) b.disabled = false;
    busy = false;
  }
  for (const input of [cameraInput, pickInput]) {
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      readPicture(file);
    });
  }
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('over');
    const file = pictureFrom(e.dataTransfer);
    if (file) readPicture(file);
    else found.replaceChildren(h('p', { class: 'error', text: 'Drop a picture: a photo or a screenshot.' }));
  });
  // Paste a screenshot anywhere on this screen, except into a text box (text pastes there as usual).
  const onPaste = (e) => {
    if (!dropZone.isConnected) return document.removeEventListener('paste', onPaste);
    const file = pictureFrom(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    readPicture(file);
  };
  if (homework.photos) document.addEventListener('paste', onPaste);

  const title = h('input', { type: 'text', maxlength: '60', placeholder: 'Tuesday homework, page 42', 'aria-label': 'Assignment name' });
  title.value = draft.title;
  title.addEventListener('input', () => (draft.title = title.value));
  const live = h('input', { type: 'checkbox', id: 'hw-live', checked: draft.live });
  live.addEventListener('change', () => (draft.live = live.checked));

  const save = h('button', {
    class: 'primary',
    text: existing ? 'Save changes' : 'Save assignment',
    onclick: async () => {
      err.textContent = '';
      save.disabled = true;
      const body = { title: draft.title, live: draft.live, problems: draft.problems.map(({ prompt, answer, skill, hints }) => ({ prompt, answer, skill, hints })) };
      try {
        if (existing) await api(`${classPath()}/assignments/${existing.id}`, { method: 'PUT', body });
        else await api(`${classPath()}/assignments`, { method: 'POST', body });
        await reload();
      } catch (e) {
        err.textContent = e.message;
        save.disabled = false;
      }
    },
  });

  renderList();
  show(
    h('div', { class: 'head' }, h('h1', { text: existing ? 'Edit assignment' : 'Add an assignment' }), h('div', { class: 'actions' }, h('button', { class: 'ghost', text: 'Back to the class', onclick: () => reload() }))),
    h(
      'section',
      { class: 'panel hwform' },
      h('label', {}, 'Name students will see', title),
      homework.photos
        ? h(
            'div',
            { class: 'stack' },
            dropZone,
            cameraInput,
            pickInput,
            h('p', { class: 'muted', text: 'Use a blank copy, with no student names or work on it. The picture is sent once to our AI provider to find the problems, and is not kept. Problems whose answer is a number or an expression (like 4x - 10) can be practiced.' }),
            found,
          )
        : h('p', { class: 'muted', text: 'Type each problem and its answer. The answer can be a number (like 12, -3, 4.5 or 3/4) or an expression (like 4x - 10 or 8x^2 + 6x). Students get credit for any equal answer once it is simplified.' }),
    ),
    list,
    h('div', { class: 'row' }, h('button', { text: '+ Add a problem', onclick: () => { draft.problems.push(blank()); renderList(); } })),
    h('section', { class: 'panel' }, h('label', { class: 'check', for: 'hw-live' }, live, h('span', { text: 'Students can see it now (you can hide it again anytime)' })), err, h('div', { class: 'row' }, save)),
  );
}

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (m) => `${Math.round(m * 100)}%`;
const cls = (m, started) => (!started ? 'none' : m < 0.35 ? 'low' : m < 0.6 ? 'mid' : 'high');

function niceDay(iso, lang = 'en') {
  if (!iso) return lang === 'es' ? 'todavía no' : 'not yet';
  return new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'es' ? 'es' : 'en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

// ---------- weekly reports for families ----------
// Built on request from what is already kept, shown here, then printed or saved as a PDF by the
// teacher. Runway Rally never emails a report and keeps no parent contact details.
const REPORT_TEXT = {
  en: {
    title: 'Weekly math practice report',
    week: (a, b) => `Week of ${a} to ${b}`,
    minutes: 'minutes practiced',
    days: 'days practiced',
    problems: 'problems answered',
    right: 'answered right',
    goal: (n, g) => `Daily goal (${g} problems) met on ${n} of 7 days`,
    dayByDay: 'Day by day',
    problemsShort: 'problems',
    improved: 'Got better this week',
    working: 'Working on now',
    help: 'Could use a hand',
    helpTip: 'Sit together for one round of practice on these and ask for the thinking out loud. That helps more than giving the answer.',
    strong: 'Strong skills',
    none: 'No practice this week yet.',
    atHome: 'How to help at home',
    tips: [
      'Ten to fifteen minutes most days works better than one long session. The daily goal in the game is 10 problems.',
      'Ask your student to explain one problem to you. Explaining it builds understanding.',
      'When a problem is hard, the game shows hints one step at a time. Encourage trying each step before the last hint, which gives the answer.',
    ],
    lastPlayed: (d) => `Last played: ${d}`,
    footer: 'Percentages show how steady a skill is, not a grade.',
    from: 'Runway Rally math practice',
  },
  es: {
    title: 'Informe semanal de práctica de matemáticas',
    week: (a, b) => `Semana del ${a} al ${b}`,
    minutes: 'minutos de práctica',
    days: 'días de práctica',
    problems: 'problemas respondidos',
    right: 'respuestas correctas',
    goal: (n, g) => `Meta diaria (${g} problemas) cumplida ${n} de 7 días`,
    dayByDay: 'Día por día',
    problemsShort: 'problemas',
    improved: 'Mejoró esta semana',
    working: 'Practicando ahora',
    help: 'Le vendría bien ayuda',
    helpTip: 'Siéntense juntos para una ronda de práctica en estos temas y pídale que explique su razonamiento en voz alta. Eso ayuda más que darle la respuesta.',
    strong: 'Habilidades fuertes',
    none: 'Todavía no hay práctica esta semana.',
    atHome: 'Cómo ayudar en casa',
    tips: [
      'De diez a quince minutos casi todos los días funciona mejor que una sesión larga. La meta diaria del juego es de 10 problemas.',
      'Pídale a su estudiante que le explique un problema. Explicarlo ayuda a entenderlo.',
      'Cuando un problema es difícil, el juego da pistas paso a paso. Anímele a intentar cada paso antes de la última pista, que da la respuesta.',
    ],
    lastPlayed: (d) => `Última vez que practicó: ${d}`,
    footer: 'Los porcentajes muestran qué tan firme está cada habilidad; no son una calificación.',
    from: 'Práctica de matemáticas Runway Rally',
  },
};

function reportCard(r, lang, classTitle) {
  const T = REPORT_TEXT[lang];
  const name = (g) => (lang === 'es' && g.nameEs ? g.nameEs : g.name);
  // the codes of the district's state (Georgia's when it has none); some states show skill names only
  const prefix = r.standards ? r.standards.prefix : 'GA';
  const tag = (g) => (g.standard ? `${g.grade ? `${lang === 'es' ? 'Grado' : 'Grade'} ${g.grade} · ` : ''}${prefix ? `${prefix} ` : ''}${g.standard}` : '');
  const row = (g, right) => h('li', {}, h('span', {}, name(g), h('span', { class: 'sub', text: tag(g) })), h('span', { class: 'right', text: right }));
  const w = r.thisWeek;
  const acc = w.answered ? `${Math.round((100 * w.correct) / w.answered)}%` : '—';
  const section = (title, ...body) => h('section', { class: 'rsec' }, h('h3', { text: title }), ...body);
  const short = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'es' ? 'es' : 'en-US', { month: 'short', day: 'numeric' });
  const dayName = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'es' ? 'es' : 'en-US', { weekday: 'short' });
  return h(
    'article',
    { class: 'report', lang },
    h('header', {}, h('p', { class: 'sub', text: `${T.from}${classTitle ? ` · ${classTitle}` : ''}` }), h('h2', { text: `${T.title}: ${r.nickname}` }), h('p', { class: 'sub', text: `${T.week(short(r.from), short(r.to))} · ${T.lastPlayed(niceDay(r.lastActive, lang))}` })),
    h(
      'div',
      { class: 'rstats' },
      [[w.minutes, T.minutes], [w.daysActive, T.days], [w.answered, T.problems], [acc, T.right]].map(([n, l]) => h('div', {}, h('strong', { text: String(n) }), h('span', { text: l }))),
    ),
    h('p', { class: 'rgoal', text: `🎯 ${T.goal(r.goalDays, r.goal)}` }),
    h(
      'table',
      { class: 'rdays' },
      h('caption', { text: T.dayByDay }),
      h('tr', {}, r.days.map((d) => h('th', { scope: 'col', text: dayName(d.day) }))),
      h('tr', {}, r.days.map((d) => h('td', { text: d.answered ? `${d.answered}${d.goalMet ? ' ✓' : ''}` : '–', title: `${d.answered} ${T.problemsShort}` }))),
    ),
    w.answered === 0 ? h('p', { text: T.none }) : null,
    r.improved.length ? section(T.improved, h('ul', {}, r.improved.map((g) => row(g, `${g.from}% → ${g.to}%`)))) : null,
    r.workingOn.length ? section(T.working, h('ul', {}, r.workingOn.map((g) => row(g, `${g.percent}%`)))) : null,
    r.needsHelp.length ? section(T.help, h('p', { class: 'sub', text: T.helpTip }), h('ul', {}, r.needsHelp.map((g) => row(g, `${g.percent}%`)))) : null,
    r.strong.length ? section(T.strong, h('p', { text: (lang === 'es' ? r.strongEs : r.strong).join(', ') })) : null,
    section(T.atHome, h('ul', { class: 'tips' }, T.tips.map((t) => h('li', { text: t })))),
    h('p', { class: 'sub', text: [T.footer, r.standards ? (lang === 'es' ? r.standards.footerEs : r.standards.footer) : ''].filter(Boolean).join(' ') }),
  );
}

async function reportScreen(student) {
  clearInterval(state.timer); // the class page refreshes itself; a report should stay put while it is read or printed
  const base = `/api/admin/class/${encodeURIComponent(state.code)}`;
  let data;
  try {
    data = await api(student ? `${base}/student/${student.id}/report` : `${base}/reports`);
  } catch (e) {
    alert(e.message);
    return reload();
  }
  let lang = student?.spanishFirst ? 'es' : 'en';
  const list = h('div', { class: 'reports' });
  const langBtn = (code, label) => h('button', { class: 'ghost', 'aria-pressed': String(lang === code), text: label, onclick: () => { lang = code; render(); } });
  const bar = h('div', { class: 'row' });
  function render() {
    bar.replaceChildren(langBtn('en', 'English'), langBtn('es', 'Español'));
    list.replaceChildren(...data.reports.map((r) => reportCard(r, lang, data.title)));
  }
  render();
  show(
    h(
      'div',
      { class: 'head noprint' },
      h('div', {}, h('h1', { text: student ? `Weekly report: ${student.nickname}` : `Weekly reports: ${data.reports.length} ${data.reports.length === 1 ? 'student' : 'students'}` }), h('p', { class: 'stamp', text: 'Print these, or choose "Save as PDF" in the print window, to send home. Runway Rally does not email anyone. Reports show the nickname only, so add the student\'s name by hand if you need to.' })),
      h('div', { class: 'actions' }, bar, h('button', { class: 'primary', text: 'Print or save as PDF', onclick: () => window.print() }), h('button', { class: 'ghost', text: 'Back to class', onclick: () => reload() })),
    ),
    h('p', { class: 'muted noprint', text: 'The Spanish version was drafted by machine. Please have a Spanish speaker read it once before relying on it.' }),
    list,
  );
}

function sortedStudents(list, skillIds) {
  const arr = list.slice();
  if (state.sort === 'name') arr.sort((a, b) => a.nickname.localeCompare(b.nickname));
  else if (state.sort === 'lowest') arr.sort((a, b) => avg(skillIds.map((k) => a.mastery[k])) - avg(skillIds.map((k) => b.mastery[k])));
  else arr.sort((a, b) => b.needsHelpWith.length - a.needsHelpWith.length || a.nickname.localeCompare(b.nickname));
  return arr;
}

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheets from running a nickname as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv() {
  const { students, skills } = state.data;
  const ids = Object.keys(skills);
  const rows = [['Nickname', 'Answered', 'Accuracy %', 'Commissions', ...ids.map((k) => `${skills[k]}${state.data.skillInfo?.[k]?.standard ? ` (${state.data.skillInfo[k].standard})` : ''} mastery %`), ...ids.map((k) => `${skills[k]} answered`), 'Daily goal met (last 7 days)', 'Last played', 'Favorite areas', 'Needs help with']];
  for (const s of sortedStudents(students, ids)) {
    rows.push([s.nickname, s.answered, s.accuracy ?? '', s.commissions, ...ids.map((k) => ((s.attempts?.[k] ?? 0) > 0 ? Math.round(s.mastery[k] * 100) : '')), ...ids.map((k) => s.attempts?.[k] ?? 0), s.goalDaysThisWeek ?? '', s.lastActive ?? '', s.topAreas.map((a) => AREA_LABELS[a] || a).join('; '), s.needsHelpWith.map((k) => skills[k]).join('; ')]);
  }
  const blob = new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `runway-rally-${state.data.classCode}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function dashboard() {
  const { students, skills, classCode, title, roster, kind } = state.data;
  const rosterLine = roster && !roster.error ? `${roster.launched} of ${roster.enrolled} enrolled students have opened Runway Rally${roster.notLaunched ? ` · ${roster.notLaunched} have not yet` : ''}` : roster?.error ? 'Course roster is unavailable right now' : '';
  // with 19 skills, show only the columns someone in the class has practiced (all of them if nobody has yet)
  const allIds = Object.keys(skills);
  const triedIds = allIds.filter((k) => students.some((s) => (s.attempts?.[k] ?? 0) > 0));
  const ids = triedIds.length ? triedIds : allIds;
  const started = students.filter((s) => s.answered > 0);
  const accs = started.map((s) => s.accuracy).filter((a) => a !== null);
  const needHelp = students.filter((s) => s.needsHelpWith.length);

  const refresh = h('button', { text: 'Refresh', onclick: reload });
  const csv = h('button', { text: 'Export CSV', onclick: exportCsv, disabled: !students.length });
  const reports = h('button', { text: 'Weekly reports', title: 'Progress reports for families, to print or save as PDF', onclick: () => reportScreen(null), disabled: !students.length });
  const out = h('button', { class: 'ghost', text: 'Sign out', onclick: signOut });
  const back = ltiSession ? null : h('button', { class: 'ghost', text: 'All classes', onclick: () => classesScreen().catch((e) => alert(e.message)) });
  const sort = h(
    'select',
    { id: 'sort', 'aria-label': 'Sort students', onchange: (e) => { state.sort = e.target.value; dashboard(); } },
    h('option', { value: 'attention', text: 'Needs help first', selected: state.sort === 'attention' }),
    h('option', { value: 'lowest', text: 'Lowest average mastery', selected: state.sort === 'lowest' }),
    h('option', { value: 'name', text: 'Name A to Z', selected: state.sort === 'name' }),
  );

  const groups = ids
    .map((k) => ({ k, who: students.filter((s) => s.needsHelpWith.includes(k)).map((s) => s.nickname) }))
    .filter((g) => g.who.length);

  const notStarted = students.filter((s) => s.answered === 0).map((s) => s.nickname);
  // Alerts: someone stuck right now (3 misses in a row) or gone quiet (played before, nothing in a week).
  const stuck = students.filter((s) => s.stuckOn?.length);
  const quiet = students.filter((s) => s.quiet);
  const checkIn = stuck.length || quiet.length
    ? h(
        'section',
        { class: 'panel alert', 'aria-labelledby': 'c-h' },
        h('h2', { id: 'c-h', text: 'Check in with' }),
        stuck.length
          ? h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Stuck right now: 3 misses in a row on a skill. A quick word or a worked example usually gets them moving.' }), h('div', { class: 'names' }, stuck.map((s) => h('span', { class: 'chip warn', text: `${s.nickname}: ${s.stuckOn.map((k) => skills[k] || k).join(', ')}` }))))
          : null,
        quiet.length
          ? h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Gone quiet: played before, but not in the last 7 days.' }), h('div', { class: 'names' }, quiet.map((s) => h('span', { class: 'chip idle', text: `${s.nickname}: last played ${niceDay(s.lastActive)}` }))))
          : null,
      )
    : null;

  const table = h(
    'table',
    {},
    h('thead', {}, h('tr', {}, h('th', { text: 'Student' }), ids.map((k) => h('th', {}, skills[k], state.data.skillInfo?.[k]?.standard ? h('span', { class: 'sub', text: `${state.data.standards ? state.data.standards.prefix || '' : 'GA'} ${state.data.skillInfo[k].standard}`.trim() }) : null)), h('th', { text: 'Accuracy' }), h('th', { text: 'Recent accuracy' }), h('th', { text: 'Skills check' }), h('th', { text: 'Commissions' }), h('th', { text: 'Daily goal met' }), h('th', { text: 'Last played' }), h('th', { text: 'Favorite areas' }), h('th', { text: '' }))),
    h(
      'tbody',
      {},
      sortedStudents(students, ids).map((s) =>
        h(
          'tr',
          {},
          h('td', { text: s.nickname }),
          ids.map((k) => {
            const m = s.mastery[k];
            const tried = (s.attempts?.[k] ?? 0) > 0;
            const flagged = s.needsHelpWith.includes(k);
            return h('td', { class: `cell ${cls(m, tried)}` }, tried ? pct(m) : '—', h('span', { class: 'sub', text: !tried ? 'not tried' : flagged ? 'needs support' : `${s.attempts[k]} answered` }));
          }),
          h('td', { text: s.accuracy === null ? '—' : `${s.accuracy}%` }),
          h('td', { text: s.recentAccuracy === null || s.recentAccuracy === undefined ? '—' : `${s.recentAccuracy}%` }),
          h('td', { text: s.placement || '—' }),
          h('td', { text: String(s.commissions) }),
          h('td', { text: s.goalDaysThisWeek === undefined ? '—' : `${s.goalDaysThisWeek} of last 7 days` }),
          h('td', { class: s.quiet ? 'quietcell' : '', text: niceDay(s.lastActive) }),
          h('td', { text: s.topAreas.length ? s.topAreas.map((a) => AREA_LABELS[a] || a).join(', ') : '—' }),
          h(
            'td',
            { class: 'rowactions' },
            s.id && state.data.spanish
              ? h('button', { class: 'ghost small', text: s.spanishFirst ? 'Spanish first: on' : 'Spanish first: off', 'aria-pressed': s.spanishFirst ? 'true' : 'false', 'aria-label': `Spanish first for ${s.nickname}`, onclick: () => setSpanishFirst(s) })
              : null,
            s.id ? h('button', { class: 'ghost small', text: 'Weekly report', 'aria-label': `Weekly report for ${s.nickname}`, onclick: () => reportScreen(s) }) : null,
            s.id ? h('button', { class: 'ghost small', text: 'Rename', 'aria-label': `Rename ${s.nickname}`, onclick: () => renameStudent(s) }) : null,
            s.id && !['lti', 'google'].includes(state.data.kind) ? h('button', { class: 'ghost small', text: 'New sign-in code', 'aria-label': `New sign-in code for ${s.nickname}`, onclick: () => newSignInCode(s) }) : null,
            s.id ? h('button', { class: 'ghost small', text: 'Download data', 'aria-label': `Download data for ${s.nickname}`, onclick: () => exportStudent(s) }) : null,
            s.id ? h('button', { class: 'ghost small', text: 'Delete', 'aria-label': `Delete ${s.nickname}`, onclick: () => deleteStudent(s) }) : null,
          ),
        ),
      ),
    ),
  );

  show(
    h('div', { class: 'head' }, h('div', {}, h('h1', { text: title ? title : `Class ${classCode}` }), rosterLine ? h('p', { class: 'stamp', text: rosterLine }) : null, h('p', { class: 'stamp', text: `Updated ${state.fetchedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · refreshes every 30 seconds` })), h('div', { class: 'actions' }, back, refresh, reports, csv, out)),
    h(
      'div',
      { class: 'stats' },
      h('div', { class: 'stat' }, h('div', { class: 'n', text: String(students.length) }), h('div', { class: 'l', text: 'Students joined' })),
      h('div', { class: 'stat' }, h('div', { class: 'n', text: String(started.length) }), h('div', { class: 'l', text: 'Have played' })),
      h('div', { class: 'stat' }, h('div', { class: 'n', text: accs.length ? `${Math.round(avg(accs))}%` : '—' }), h('div', { class: 'l', text: 'Average accuracy' })),
      h('div', { class: 'stat' }, h('div', { class: 'n', text: String(students.reduce((a, s) => a + s.commissions, 0)) }), h('div', { class: 'l', text: 'Commissions finished' })),
      h('div', { class: 'stat' }, h('div', { class: 'n', text: String(needHelp.length) }), h('div', { class: 'l', text: 'Need support' })),
    ),
    checkIn,
    kind === 'google' ? googleClassPanel() : kind === 'manual' ? studentLinkPanel() : kind === 'sample' ? sampleClassPanel() : null,
    h(
      'section',
      { class: 'panel', 'aria-labelledby': 'g-h' },
      h('h2', { id: 'g-h', text: 'Suggested small groups' }),
      groups.length
        ? h('div', { class: 'groups' }, groups.map((g) => h('div', { class: 'group' }, h('div', { class: 'skill', text: skills[g.k] }), h('div', { class: 'muted', text: g.who.length > 1 ? `Group of ${g.who.length}` : '1:1 check-in' }), h('div', { class: 'names' }, g.who.map((n) => h('span', { class: 'chip warn', text: n }))))))
        : h('p', { class: 'empty', text: started.length ? 'No one needs extra support right now.' : 'Groups appear once students start playing.' }),
      h('p', { class: 'muted', text: 'A student is flagged on a skill after 2 or more answers with mastery still under 40%, or 3 misses in a row. Skills not yet tried are never flagged.' }),
      notStarted.length ? h('div', {}, h('p', { class: 'muted', text: 'Not started yet' }), h('div', { class: 'names' }, notStarted.map((n) => h('span', { class: 'chip idle', text: n })))) : null,
    ),
    h(
      'section',
      { class: 'panel', 'aria-labelledby': 'm-h' },
      h('div', { class: 'toolbar' }, h('h2', { id: 'm-h', text: 'Mastery by skill' }), sort),
      students.length ? h('div', { class: 'tablewrap' }, table) : h('p', { class: 'empty', text: kind === 'lti' ? 'No students have opened Runway Rally yet. They launch it from your Brightspace course.' : kind === 'google' ? 'No students have signed in yet. Post the class link in Google Classroom; students open it and sign in with their school Google account.' : `No students have joined ${classCode} yet. Share the class code with your class.` }),
      h('div', { class: 'legend' }, h('span', { class: 'l1', text: 'Below 35%' }), h('span', { class: 'l2', text: '35% to 59%' }), h('span', { class: 'l3', text: '60% and up' }), h('span', { text: 'Percentages are shown in every cell, not just color' })),
    ),
    standardsPanel(),
    homeworkPanel(),
    managePanel(),
  );

  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (!document.hidden) reload(true);
  }, 30000);
}

// A class with a code: a link that opens the game with the code filled in, and a way to try it yourself.
// The code rides in the fragment (#class=...), so it is not sent to the server with the page request.
function studentLinkPanel() {
  const { classCode, joinOpen } = state.data;
  const url = `${location.origin}/#class=${encodeURIComponent(classCode)}`;
  const link = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Link for students', onfocus: (e) => e.target.select() });
  const copy = h('button', {
    text: 'Copy link',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = 'Copied';
      } catch {
        link.select();
      }
    },
  });
  const play = h('a', { class: 'button primary', href: url, target: '_blank', rel: 'noopener', text: 'Play as a student' });
  const watch = playtestButton('Run playtest', 'button', { classes: [{ code: classCode, name: state.data.title, kind: 'manual' }], pick: classCode });
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'sl-h' },
    h('h2', { id: 'sl-h', text: 'Student link' }),
    h('p', { class: 'muted', text: `Students who open this link see the join screen with ${classCode} already filled in, so they only pick a nickname. Play as a student opens the game in a new tab so you can try it yourself. Your test player shows on this class's list like any student, so delete it when you're done.` }),
    h('p', { class: 'muted', text: "Run playtest opens a new tab where a made-up student starts playing by itself right away, so you can watch how it works. Pick where it plays: with your students in this class (it shows on the list as Playtest bot, so delete it when you're done) or in your sample class." }),
    joinOpen ? null : h('p', { class: 'muted', text: 'This class is closed to new students right now, so the link only works for students already in it. Open it under Manage to let new students join.' }),
    h('div', { class: 'row' }, link, copy, play, watch),
  );
}

// ---------- sample class and Run playtest ----------
// Each teacher (and the owner) can have one sample class of made-up students, to see the console with
// data in it. No one can join it, it never counts toward limits, and it is never put in a district.
// Run playtest opens the game in a new tab, where a made-up student in the sample class plays by itself.
// classes: the caller's own classes to offer beside the sample class in a dropdown (none = no dropdown);
// pick: the class code chosen at first ('' = the sample class).
function playtestButton(text = 'Run playtest', cls = 'button', { classes = [], pick = '' } = {}) {
  const msg = h('span', { class: 'muted small', role: 'status' });
  const own = classes.filter((c) => c.kind === 'manual' && !c.sample);
  const where = own.length
    ? h(
        'select',
        { 'aria-label': 'Where the playtest plays', class: 'playtest-where' },
        h('option', { value: '', text: 'Sample class (made-up students)' }),
        ...own.map((c) => h('option', { value: c.code, text: `With your students: ${c.name || c.code}`, selected: c.code === pick })),
      )
    : null;
  const btn = h('button', {
    class: cls,
    text,
    onclick: async () => {
      // open the tab now, while the click still counts, so the browser does not block it
      const tab = window.open('', '_blank');
      const classCode = where?.value || '';
      try {
        const r = await api('/api/admin/sample-class/playtest', { method: 'POST', body: classCode ? { classCode } : {} });
        if (!tab) {
          msg.textContent = 'Your browser blocked the new tab. Allow pop-ups for this site, then press Run playtest again.';
          return;
        }
        tab.opener = null;
        tab.location.href = `${location.origin}${r.url}`;
        msg.textContent = r.sample
          ? `${r.nickname} is playing in the new tab, in your sample class.`
          : `${r.nickname} is playing in the new tab, on ${r.className || r.classCode}'s list next to your students. Delete it there when you're done.`;
      } catch (e) {
        tab?.close();
        msg.textContent = e.message;
      }
    },
  });
  return h('span', { class: 'playtest-run' }, where, btn, msg);
}

function samplePanel(sample, classes = []) {
  const add = h('button', {
    text: 'Add a sample class',
    onclick: async () => {
      try {
        await api('/api/admin/sample-class', { method: 'POST' });
        await classesScreen('Your sample class is ready. Open it to see how the console looks with students in it.');
      } catch (e) {
        alert(e.message);
      }
    },
  });
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'sp-h' },
    h('h2', { id: 'sp-h', text: 'Sample class and playtest' }),
    h('p', { class: 'muted', text: 'A sample class has made-up students with made-up progress, so you can see every part of the console before your own students play: who needs support, who is stuck, who has gone quiet. No one can join it, and it never counts toward your limits.' }),
    h('p', { class: 'muted', text: 'Run playtest opens the game in a new tab, where a made-up student starts playing by itself right away: it answers problems, asks for a hint and gets one wrong, so you can watch what students see. Pick where it plays: the sample class, or one of your classes, where it shows on the list next to your students.' }),
    h('div', { class: 'row' }, sample ? h('button', { text: 'Open sample class', onclick: () => openClass(sample.code) }) : add, playtestButton('Run playtest', 'button primary', { classes })),
  );
}

function sampleClassPanel() {
  const reset = h('button', {
    class: 'ghost',
    text: 'Start the sample over',
    onclick: async () => {
      if (!confirm('Replace every student in the sample class, playtest students too, with a fresh set of made-up students?')) return;
      try {
        await api('/api/admin/sample-class', { method: 'POST', body: { reset: true } });
        await reload();
      } catch (e) {
        alert(e.message);
      }
    },
  });
  return h(
    'section',
    { class: 'panel callout', 'aria-labelledby': 'sc-h' },
    h('h2', { id: 'sc-h', text: 'This is your sample class' }),
    h('p', { text: 'Every student here is made up, so you can try the console freely: open a weekly report, sort the table, rename or delete someone. No one can join this class, and it never counts toward your limits or mixes with your real classes.' }),
    h('p', { class: 'muted', text: 'Run playtest opens a new tab where a made-up student starts playing by itself right away. It shows up here as Playtest bot, and its progress updates as it plays.' }),
    h('div', { class: 'row' }, playtestButton('Run playtest', 'button primary'), reset),
  );
}

// A Google Classroom class: the link students open, and reading the roster again
function googleClassPanel() {
  const g = state.data.google;
  if (!g) return null;
  const link = h('input', { type: 'text', readonly: true, value: g.studentLink, 'aria-label': 'Link for students', onfocus: (e) => e.target.select() });
  const copy = h('button', {
    text: 'Copy link',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(g.studentLink);
        copy.textContent = 'Copied';
      } catch {
        link.select();
      }
    },
  });
  const msg = h('p', { class: 'muted', role: 'status' });
  const sync = g.canSync && g.signedIn
    ? h('button', {
        text: 'Read the roster again',
        onclick: async () => {
          sync.disabled = true;
          try {
            const r = await api(`/api/admin/class/${encodeURIComponent(state.code)}/google-sync`, { method: 'POST' });
            msg.textContent = `Roster read again: ${r.roster.enrolled} students.`;
            await reload(true);
          } catch (ex) {
            msg.textContent = ex.message;
            sync.disabled = false;
          }
        },
      })
    : g.canSync
      ? h('a', { class: 'button', href: '/google/teacher', text: 'Sign in with Google to read the roster again' })
      : null;
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'gl-h' },
    h('h2', { id: 'gl-h', text: 'Google Classroom' }),
    h('p', { class: 'muted', text: 'Post this link in your Google Classroom class (as a material or announcement). Students open it and sign in with their school Google account. Only students on the roster can join. If a student joins your Google class later, read the roster again.' }),
    h('div', { class: 'row' }, link, copy, sync),
    msg,
  );
}

// ----- owner: teacher sign-up requests -----
const REQ_STATUS = { unconfirmed: 'Email not confirmed yet', review: 'Waiting for you', approved: 'Key sent', denied: 'Turned down', done: 'Already a teacher' };
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
function requestsPanel(data) {
  if (!data) return h('section', { class: 'panel' }, h('h2', { text: 'Teacher requests' }), h('p', { class: 'error', text: 'Could not load teacher requests.' }));
  const open = data.requests.filter((r) => r.status === 'review' || r.status === 'unconfirmed');
  const recent = data.requests.filter((r) => r.status !== 'review' && r.status !== 'unconfirmed').slice(0, 10);
  const act = async (r, what) => {
    try {
      if (what === 'approve') {
        if (!confirm(`Send ${r.name} a teacher key at ${r.email}?`)) return;
        await api(`/api/admin/teacher-requests/${r.id}/approve`, { method: 'POST' });
        return classesScreen(`Key emailed to ${r.email}.`);
      }
      const note = prompt(`Turn down ${r.name}? They get a polite email if they confirmed their address. Add a short note (optional):`, '');
      if (note === null) return;
      const out = await api(`/api/admin/teacher-requests/${r.id}/deny`, { method: 'POST', body: { note } });
      return classesScreen(out.emailed ? `Turned down. ${r.email} got a polite note.` : 'Turned down. No email was sent.');
    } catch (ex) {
      alert(ex.message);
    }
  };
  const row = (r, buttons) =>
    h('tr', {},
      h('td', {}, r.name, h('span', { class: 'sub', text: r.school || '' })),
      h('td', {}, r.email, h('span', { class: 'sub', text: r.why || '' })),
      h('td', { text: r.grade ? (r.grade === 'Other' ? 'Other' : `Grade ${r.grade}`) : '' }),
      h('td', {}, REQ_STATUS[r.status] || r.status, h('span', { class: 'sub', text: [when(r.createdAt), r.auto ? 'automatic' : null, r.mailOff ? 'email was off, no link sent' : null].filter(Boolean).join(' · ') })),
      h('td', {}, buttons ? [r.emailKind === 'personal' ? null : h('button', { text: 'Approve', disabled: !data.email.on, onclick: () => act(r, 'approve') }), h('button', { class: 'ghost', text: 'Turn down', onclick: () => act(r, 'deny') })] : null),
    );
  const table = (rows, buttons) => h('div', { class: 'tablewrap' }, h('table', { class: 'plain' }, h('thead', {}, h('tr', {}, ['Teacher', 'Email', 'Grade', 'Status', ''].map((t) => h('th', { text: t })))), h('tbody', {}, rows.map((r) => row(r, buttons)))));
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'r-h' },
    h('h2', { id: 'r-h', text: open.length ? `Teacher requests (${open.length} open)` : 'Teacher requests' }),
    h('p', { class: 'muted' }, 'Teachers ask at ', h('a', { href: '/teachers/', target: '_blank', rel: 'noopener', text: '/teachers/' }), '. ', data.email.autoApprove ? 'School addresses (k12 districts, .edu and your SCHOOL_DOMAINS list) get their key by email as soon as they confirm. Gmail and other personal email is refused at the form. ' + (data.email.schoolListOnly ? 'Other domains are refused too (TEACHER_SCHOOL_LIST_ONLY=1).' : data.email.autoApproveAll ? 'Other addresses (often a district\'s own domain) get a key automatically too, and you get an email about each one. They show under Teachers below, where Remove ends a key.' : 'Other addresses (often a district\'s own domain) wait here for you (TEACHER_AUTO_APPROVE_ALL=0).') : 'Every request waits here for you (TEACHER_AUTO_APPROVE=0).', data.email.signupOpen ? '' : ' The form is closed (TEACHER_SIGNUP=0).'),
    data.email.on ? null : h('p', { class: 'notice', text: "Email isn't set up yet, so no links or keys can be sent. Requests still show here. See README, Teacher sign-up and email." }),
    open.length ? table(open, true) : h('p', { class: 'empty', text: 'Nothing waiting.' }),
    recent.length ? h('details', {}, h('summary', { text: 'Recently handled' }), table(recent, false)) : null,
  );
}

// ----- owner: update emails to every teacher -----
function emailPanel(info) {
  if (!info) return h('section', { class: 'panel' }, h('h2', { text: 'Email teachers' }), h('p', { class: 'error', text: 'Could not load email settings.' }));
  const subject = h('input', { type: 'text', maxlength: 150, placeholder: 'Subject, like New this month in Runway Rally' });
  const body = h('textarea', { rows: 8, maxlength: 20000, placeholder: 'Hi {name},\n\nWrite your update here. {name} becomes each teacher\'s name.' });
  const out = h('div');
  const err = h('p', { class: 'error', role: 'alert' });
  const draft = () => ({ subject: subject.value, body: body.value });
  const run = (fn) => async () => {
    err.textContent = '';
    try {
      await fn();
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  const missing = [
    info.on ? null : 'email is not set up (RESEND_API_KEY and EMAIL_FROM)',
    info.businessAddress ? null : 'BUSINESS_ADDRESS is empty (the law needs a postal address in update emails)',
    info.ownerEmail ? null : 'OWNER_EMAIL is empty (where test emails go)',
  ].filter(Boolean);
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'e-h' },
    h('h2', { id: 'e-h', text: 'Email teachers' }),
    h('p', { class: 'muted', text: `${info.subscribed} of ${info.teachers} teachers get updates (${info.withEmail} have an email). Every update has an unsubscribe link; key emails still go to everyone.${info.from ? ` Sent from ${info.from}.` : ''}${info.supportEmail ? ` Replies and the support form go to ${info.supportEmail}.` : ''}` }),
    missing.length ? h('div', { class: 'notice' }, h('p', { text: 'Before you can send:' }), h('ul', {}, missing.map((m) => h('li', { text: m })))) : null,
    info.running ? h('p', { class: 'notice', text: 'An update is sending now. Refresh in a minute to see the count.' }) : null,
    h('div', { class: 'stack' }, h('label', {}, 'Subject', subject), h('label', {}, 'Message (plain text)', body)),
    h('div', { class: 'row' },
      h('button', { text: 'Preview', onclick: run(async () => { const p = await api('/api/admin/emails/preview', { method: 'POST', body: draft() }); out.replaceChildren(h('div', { class: 'notice' }, h('p', { class: 'stamp', text: `From ${p.from} · Subject: ${p.subject}` }), h('pre', { class: 'mailpreview', text: p.text }))); }) }),
      h('button', { text: 'Send me a test', disabled: !info.on || !info.ownerEmail, onclick: run(async () => { const r = await api('/api/admin/emails/test', { method: 'POST', body: draft() }); out.replaceChildren(h('p', { class: 'notice', text: `Test sent to ${r.sentTo}.` })); }) }),
      h('button', { class: 'primary', text: `Send to ${info.subscribed} teachers`, disabled: !info.on || !info.businessAddress || !info.subscribed || info.running, onclick: run(async () => {
        if (!confirm(`Send "${subject.value}" to ${info.subscribed} teachers? This can't be undone.`)) return;
        const r = await api('/api/admin/emails/send', { method: 'POST', body: { ...draft(), expect: info.subscribed } });
        await classesScreen(`Sending to ${r.recipients} teachers. Refresh in a minute to see how many went.`);
      }) }),
    ),
    err,
    out,
    info.history?.length ? h('details', {}, h('summary', { text: 'Past updates' }), h('ul', {}, info.history.map((x) => h('li', { text: `${when(x.at)}: ${x.sent} sent${x.failed ? `, ${x.failed} failed` : ''} of ${x.recipients}` })))) : null,
  );
}

// ----- teacher: their own update emails -----
function updatesPanel() {
  const box = h('input', { type: 'checkbox', checked: state.me.updates, onchange: async (e) => {
    try {
      await api('/api/admin/me', { method: 'PATCH', body: { updates: e.target.checked } });
      state.me.updates = e.target.checked;
    } catch (ex) {
      e.target.checked = !e.target.checked;
      alert(ex.message);
    }
  } });
  return h('section', { class: 'panel' }, h('h2', { text: 'Email' }), h('label', { class: 'check' }, box, h('span', { text: `Email me Runway Rally updates at ${state.me.email}` })), h('p', { class: 'muted', text: 'Emails about your account, like a new key, always come.' }));
}

async function reload(quiet = false) {
  try {
    state.data = await fetchClass();
    state.fetchedAt = new Date();
    dashboard();
  } catch (e) {
    if (!quiet) alert(e.message);
  }
}

function signOut() {
  if (ltiSession) {
    try {
      sessionStorage.removeItem('rr_lti');
    } catch {
      /* ignore */
    }
    ltiSession = '';
    state.data = null;
    return show(h('div', { class: 'card' }, h('p', { text: 'Signed out. Open Runway Rally again from your course in Brightspace.' })));
  }
  sessionStorage.removeItem('rr_admin');
  sessionStorage.removeItem('rr_code');
  sessionStorage.removeItem('rr_google');
  googleSession = '';
  state.token = '';
  state.me = null;
  state.data = null;
  loginScreen();
}

if (ltiSession) {
  api('/api/admin/me')
    .then((me) => {
      state.me = me;
      state.code = me.classCode;
      return fetchClass();
    })
    .then((d) => {
      state.data = d;
      state.fetchedAt = new Date();
      dashboard();
    })
    .catch((e) => show(h('div', { class: 'card' }, h('p', { text: e.message }))));
} else if (googleSession || state.token) {
  api('/api/admin/me')
    .then((me) => {
      state.me = me;
      return classesScreen();
    })
    .catch((e) => {
      if (googleSession && (e.status === 401 || e.status === 403)) {
        sessionStorage.removeItem('rr_google');
        googleSession = '';
      }
      loginScreen(e.status === 403 ? 'Please sign in again.' : e.message);
    });
} else loginScreen();
