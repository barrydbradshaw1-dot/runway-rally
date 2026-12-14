// The welcome page's "Find your school": state, then district, then school, and what Runway Rally
// covers there. Asks the server only for public school directory facts (/api/public/...), and stores
// nothing. Without JavaScript the picker stays hidden and the page still works.
const $ = (id) => document.getElementById(id);
const fields = $('pick');
const stateSel = $('pick-state');
const districtSel = $('pick-district');
const schoolSel = $('pick-school');
const result = $('pick-result');
const signup = $('pick-signup');
const nojs = $('pick-nojs');

const cache = new Map();
async function get(path) {
  if (cache.has(path)) return cache.get(path);
  const res = await fetch(path, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(res.status === 429 ? 'Too many lookups from here. Wait a minute and try again.' : 'That list did not load. Please try again.');
  const out = await res.json();
  cache.set(path, out);
  return out;
}

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}

function fill(sel, first, items, label) {
  sel.replaceChildren(el('option', { value: '', text: first }), ...items.map((x) => el('option', { value: x.id, text: label(x) })));
  sel.disabled = !items.length;
}
function reset(sel, first) {
  sel.replaceChildren(el('option', { value: '', text: first }));
  sel.disabled = true;
}

const num = (n) => Number(n).toLocaleString('en-US');
const where = (x) => (x.city ? `${x.name} (${x.city})` : x.name);
let current = { state: null, district: null };

function setSignup(schoolName) {
  signup.href = schoolName ? `/teachers/#school=${encodeURIComponent(schoolName)}` : '/teachers/';
  signup.textContent = schoolName ? 'Get a free teacher key for this school' : 'Get a free teacher key';
}

function show(...nodes) {
  result.replaceChildren(...nodes.flat().filter(Boolean));
}

function stateCard(st) {
  return el(
    'div',
    { class: 'pick-card' },
    el('p', {}, el('strong', { text: `${st.stateName}: ${num(st.districts.length)} school districts` })),
    el('p', { text: `Standards: ${st.standards.name}. ${st.standards.summary}` }),
  );
}

stateSel.addEventListener('change', async () => {
  const code = stateSel.value;
  reset(districtSel, 'Choose a state first');
  reset(schoolSel, 'Choose a district first');
  setSignup('');
  current = { state: null, district: null };
  if (!code) return show();
  show(el('p', { class: 'muted', text: 'Loading districts…' }));
  try {
    const st = await get(`/api/public/states/${encodeURIComponent(code)}`);
    if (stateSel.value !== code) return;
    current.state = st;
    fill(districtSel, `Choose a district (${num(st.districts.length)})`, st.districts, where);
    show(stateCard(st));
  } catch (err) {
    show(el('p', { class: 'error', text: err.message }));
  }
});

districtSel.addEventListener('change', async () => {
  const st = current.state;
  const id = districtSel.value;
  reset(schoolSel, 'Choose a district first');
  setSignup('');
  current.district = null;
  if (!st) return;
  if (!id) return show(stateCard(st));
  show(stateCard(st), el('p', { class: 'muted', text: 'Loading schools…' }));
  try {
    const d = await get(`/api/public/states/${encodeURIComponent(st.state)}/districts/${encodeURIComponent(id)}/schools`);
    if (districtSel.value !== id) return;
    current.district = d;
    fill(schoolSel, `Choose a school (${num(d.schools.length)})`, d.schools, (x) => (x.grades ? `${where(x)}, grades ${x.grades}` : where(x)));
    show(
      stateCard(st),
      el('p', {}, el('strong', { text: `${d.district.name}: ${num(d.schools.length)} ${d.schools.length === 1 ? 'school' : 'schools'}` }), `, ${num(d.schools.filter((x) => x.middle).length)} of them teaching any of grades 6 to 8.`),
    );
  } catch (err) {
    show(stateCard(st), el('p', { class: 'error', text: err.message }));
  }
});

schoolSel.addEventListener('change', () => {
  const st = current.state;
  const d = current.district;
  const school = d?.schools.find((x) => x.id === schoolSel.value);
  if (!st || !d) return;
  if (!school) {
    setSignup('');
    return show(stateCard(st));
  }
  setSignup(school.name);
  show(
    el(
      'div',
      { class: 'pick-card done' },
      el('p', {}, el('strong', { text: `✓ ${school.name}` }), school.grades ? ` (grades ${school.grades})` : '', ` in ${d.district.name}, ${st.stateName}.`),
      el('p', { text: `Runway Rally works here. ${st.standards.summary}` }),
      school.middle ? null : el('p', { class: 'muted', text: 'Runway Rally is built for grades 6 to 8, with grade 3 to 5 foundation skills, so it fits best where those grades are taught.' }),
      el('p', { text: 'Teachers here can get a free key with their school email, then pick this school when they make a class.' }),
    ),
  );
});

if (fields && stateSel) {
  fields.hidden = false;
  if (nojs) nojs.hidden = true;
}
