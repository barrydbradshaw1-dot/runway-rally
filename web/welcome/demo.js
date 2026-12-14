// Two small things on the welcome page:
//   - "Watch a playtest": asks the server for a made-up student in the welcome page's own demo class
//     (never a real class) and opens the game in a new tab, where that student plays live (a break after 10 jobs)
//     (/#demo=...). The welcome page stays open in its own tab.
//   - A student already signed in on this device sees "Keep playing" instead of "start playing".
//     This only reads whether a sign-in is saved here; it changes and sends nothing.
const studentLink = document.getElementById('student-link');
try {
  if (studentLink && localStorage.getItem('rr_token')) studentLink.textContent = "I'm a student: keep playing";
} catch {
  /* storage blocked: keep the usual words */
}

const box = document.getElementById('watch-box');
const button = document.getElementById('watch');
const note = document.getElementById('watch-note');
const usual = note ? note.textContent : '';
if (box && button) {
  box.hidden = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    if (note) note.textContent = 'Starting a playtest…';
    // The tab opens right away, while the click still counts, so the browser doesn't block it as a pop-up.
    // It's our own page, so it can be pointed at the playtest once the server answers.
    let tab = null;
    try {
      tab = window.open('', '_blank');
      if (tab) tab.document.title = 'Starting a playtest…';
    } catch {
      tab = null;
    }
    try {
      const r = await fetch('/api/public/playtest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const out = await r.json().catch(() => ({}));
      if (!r.ok || typeof out.url !== 'string' || !out.url.startsWith('/#demo=')) throw new Error(out.error || 'the playtest could not start');
      if (tab && !tab.closed) {
        tab.location.replace(out.url);
        button.disabled = false;
        if (note) note.textContent = 'The playtest is playing in a new tab. Press the button again to watch another.';
        setTimeout(() => note && (note.textContent = usual), 12000);
      } else {
        location.assign(out.url); // pop-ups blocked: play it in this tab instead
      }
    } catch (e) {
      if (tab && !tab.closed) tab.close();
      button.disabled = false;
      if (note) note.textContent = `Sorry, ${e.message}. Try again in a minute.`;
      setTimeout(() => note && (note.textContent = usual), 8000);
    }
  });
}
