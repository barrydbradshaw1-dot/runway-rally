import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';

// The welcome page at /welcome/: works without JavaScript and follows the site's content security
// policy (no inline scripts or styles). The game itself is still what / serves; front-door.js sends a
// visitor who only typed the main address to /welcome/ (see welcome-front-door.test.js).
async function boot() {
  const store = new MemoryStore();
  await store.init();
  const { server } = createApp({ store, env: { NODE_ENV: 'test', PUBLIC_URL: 'https://rr.test' }, seed: 5, mailer: async () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path) => {
    const res = await fetch(base + path);
    return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
  };
  return { server, call };
}

test('the welcome page is served with its own style and script', async () => {
  const { server, call } = await boot();
  try {
    const page = await call('/welcome/');
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.ok(page.text.includes('Welcome to'));
    assert.ok(page.text.includes('Runway Rally!'));
    for (const file of ['/welcome/welcome.css', '/welcome/welcome.js']) {
      assert.ok(page.text.includes(file), file);
      assert.equal((await call(file)).status, 200, file);
    }
  } finally {
    server.close();
  }
});

test('the welcome page sends students to the game and teachers to sign-up, with help links', async () => {
  const { server, call } = await boot();
  try {
    const page = (await call('/welcome/')).text;
    for (const href of ['href="/#play"', 'href="/teachers/"', 'href="/faq/"', 'href="/support/"', 'href="/privacy/"']) assert.ok(page.includes(href), href);
    // the student game is still what / serves
    const root = (await call('/')).text;
    assert.ok(root.includes('/app.js'));
    assert.ok(root.includes('/front-door.js'));
    assert.ok(!root.includes('welcome.js'));
  } finally {
    server.close();
  }
});

test('the welcome page has no inline scripts, styles, forms or text boxes, and collects nothing', async () => {
  const { server, call } = await boot();
  try {
    const page = (await call('/welcome/')).text;
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page), 'inline script');
    assert.ok(!/\sstyle=/i.test(page), 'inline style attribute');
    assert.ok(!/<style/i.test(page), 'style element');
    assert.ok(!/<form|<input|<textarea/i.test(page), 'form');
    const js = (await call('/welcome/welcome.js')).text;
    assert.ok(!/fetch\(|XMLHttpRequest|localStorage|sessionStorage|sendBeacon/.test(js), 'welcome.js sends or stores something');
    assert.ok(js.includes('prefers-reduced-motion'));
    // the picker only reads the public school lists, and stores nothing
    const picker = (await call('/welcome/picker.js')).text;
    assert.ok(!/XMLHttpRequest|localStorage|sessionStorage|sendBeacon|method:/.test(picker), 'picker.js sends or stores something');
    const asks = picker.match(/get\(`[^`]*`\)/g) || [];
    assert.equal(asks.length, 2);
    for (const a of asks) assert.ok(a.startsWith('get(`/api/public/'), a);
    // "Watch a playtest" only asks for a demo playtest, and only reads whether a student is signed in here
    const demo = (await call('/welcome/demo.js')).text;
    assert.deepEqual(demo.match(/fetch\('[^']*'/g), ["fetch('/api/public/playtest'"]);
    assert.ok(!/XMLHttpRequest|sessionStorage|sendBeacon|setItem|removeItem|clear\(/.test(demo), 'demo.js stores something');
    assert.ok(demo.includes("localStorage.getItem('rr_token')"));
    // the playtest opens in its own tab, opened during the click so it isn't blocked as a pop-up
    assert.ok(demo.includes("window.open('', '_blank')") && demo.includes('tab.location.replace(out.url)'));
    // a small link near the top to how student data is handled, and the full policy in the footer
    assert.ok(page.includes('<p class="privacy-link"><a href="/student-data/">'));
    assert.ok(page.includes('href="/privacy/"'));
    // what we never ask for and what we keep, as a section of the welcome page itself
    for (const words of ['Students give us only a nickname', 'What we never ask for', 'Email address', 'Photos or pictures', '<li>Chat</li>', 'What we keep', '<a class="button primary" href="/privacy/">Read the privacy policy</a>'])
      assert.ok(page.includes(words), words);
    assert.ok(page.includes('src="/welcome/demo.js"') && page.includes('id="watch"') && page.includes('id="student-link"'));
  } finally {
    server.close();
  }
});

test('the runway cast covers the whole range of skin tones and many hair textures and head coverings', async () => {
  const { server, call } = await boot();
  try {
    const js = (await call('/welcome/welcome.js')).text;
    const skins = new Set(js.match(/skin: 'tone\d\d'/g));
    assert.ok(skins.size >= 18, `only ${skins.size} skin tones`);
    for (const look of ['short-coils', 'locs', 'box-braids', 'afro', 'curls', 'long-straight', 'monolid', 'hijab', 'turban']) assert.ok(js.includes(`'${look}'`), look);
    // designers take turns only when motion is allowed; the button works either way
    assert.ok(js.includes('if (still) return; // with less motion'));
    const page = (await call('/welcome/')).text;
    assert.ok(page.includes('id="more"'));
  } finally {
    server.close();
  }
});

test('the student data page says students give only a nickname, and links the full policy', async () => {
  const { server, call } = await boot();
  try {
    const r = await call('/student-data/');
    assert.equal(r.status, 200);
    const page = r.text;
    for (const words of ['only a nickname', 'No email address', 'No photos or pictures', 'No chat', 'Students never upload photos', 'href="/privacy/"', '45 days'])
      assert.ok(page.includes(words), words);
    assert.ok(!/<script|\sstyle=|<style/i.test(page), 'no inline scripts or styles');
  } finally {
    server.close();
  }
});
