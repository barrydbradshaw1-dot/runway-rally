// The support form: name, email, who you are and a message. It emails the support address with the
// sender as reply-to, and nothing is saved. When email isn't set up on the server, the page shows only
// the address (already in the page above the form).
const box = document.getElementById('support-form');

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
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

function form(info) {
  const started = Date.now();
  const name = h('input', { type: 'text', maxlength: 60, autocomplete: 'name', required: true });
  const email = h('input', { type: 'email', maxlength: 254, autocomplete: 'email', required: true });
  const role = h('select', { required: true }, h('option', { value: '', text: 'Pick one' }), Object.entries(info.roles).map(([v, t]) => h('option', { value: v, text: t })));
  const message = h('textarea', { maxlength: 4000, required: true, rows: 7 });
  const trap = h('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' });
  const err = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'primary', type: 'submit', text: 'Send' });
  return h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        err.textContent = '';
        try {
          const res = await fetch('/api/support', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: name.value, email: email.value, role: role.value, message: message.value, website: trap.value, elapsedMs: Date.now() - started }),
          });
          let out = {};
          try {
            out = await res.json();
          } catch {
            /* ignore */
          }
          if (!res.ok) throw new Error(cap(out.error) || `Something went wrong. Please email ${info.email}.`);
          box.replaceChildren(h('p', { class: 'done', text: `Thanks, your message is on its way. We'll write back to ${email.value}.` }));
        } catch (ex) {
          err.textContent = ex.message.startsWith('Failed to fetch') ? `We couldn't reach Runway Rally. Check your connection, or email ${info.email}.` : ex.message;
          go.disabled = false;
        }
      },
    },
    h('p', { class: 'muted', text: 'Or send a message here and we reply by email.' }),
    h('label', {}, 'Your name', name),
    h('label', {}, 'Your email', email),
    h('label', {}, "I'm a", role),
    h('label', {}, 'How can we help?', message),
    h('p', { class: 'warn', text: "Please don't include student names or other student information. If it's about one student, a class code and nickname is enough for us to find them." }),
    h('label', { class: 'hp', 'aria-hidden': 'true' }, 'Leave this empty', trap),
    err,
    go,
  );
}

try {
  const res = await fetch('/api/support');
  const info = res.ok ? await res.json() : null;
  if (info?.formOn) box.replaceChildren(form(info));
} catch {
  /* the email address above still works */
}
