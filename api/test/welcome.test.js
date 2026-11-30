import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';

// The welcome page at /welcome/: static, works without JavaScript, and follows the site's
// content security policy (no inline scripts or styles). The game itself stays at /.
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
    for (const href of ['href="/"', 'href="/teachers/"', 'href="/faq/"', 'href="/support/"', 'href="/privacy/"']) assert.ok(page.includes(href), href);
    // the student game is still what / serves
    const root = (await call('/')).text;
    assert.ok(root.includes('/app.js'));
    assert.ok(!root.includes('welcome.js'));
  } finally {
    server.close();
  }
});

test('the welcome page has no inline scripts, styles or forms, and collects nothing', async () => {
  const { server, call } = await boot();
  try {
    const page = (await call('/welcome/')).text;
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page), 'inline script');
    assert.ok(!/\sstyle=/i.test(page), 'inline style attribute');
    assert.ok(!/<style/i.test(page), 'style element');
    assert.ok(!/<form|<input/i.test(page), 'form');
    const js = (await call('/welcome/welcome.js')).text;
    assert.ok(!/fetch\(|XMLHttpRequest|localStorage|sessionStorage|sendBeacon/.test(js), 'welcome.js sends or stores something');
    assert.ok(js.includes('prefers-reduced-motion'));
  } finally {
    server.close();
  }
});
