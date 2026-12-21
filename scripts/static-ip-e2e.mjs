// Browser end-to-end test of the STATIC IP card (Default IP / My static IP): the real UI in headless Chrome <-> the real hub <-> a FAKE
// Groww and a FAKE static-IP proxy. Nothing real is contacted. Three hubs, one per situation:
//   A  orders on, the server's own IP NOT allowed for orders (the usual shared host)
//   B  orders on, the server's own IP allowed (TRADE_ALLOW_DIRECT=1: someone running the hub on their own static-IP server)
//   C  orders switched off on the server
// Covers: the card inside the Connect dialog before and after sign-in, the default IP shown + copy, the fill-in boxes (validation, the
// address they build, the password never on the page), saving before sign-in and having it applied right after, switching between the
// two choices, the phone layout (no sideways scroll, tap targets), and that no secret reaches the hub log.
// Usage: npm run build && node scripts/static-ip-e2e.mjs [outDir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const out = path.resolve(process.argv[2] ?? 'scripts/out');
fs.mkdirSync(out, { recursive: true });
const PROXY_USER = 'student42';
const PROXY_PASS = 'Pr0xy-P4ss-Very-Secret';
const KEY = 'GROWWAPIKEY-0123456789ABCDEF';
const SECRET = 'JBSWY3DPEHPK3PXP';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const hubs = [];
function startHub(port, proxyPort, env) {
  const hub = spawn('npx', ['tsx', 'server/mock/runPersonal.ts'], {
    env: { ...process.env, PORT: String(port), MOCK_PROXY_PORT: String(proxyPort), DIST_DIR: 'dist', MOCK_POLL_MS: '300', MOCK_RELAXED: '1', MOCK_DELAYED: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const h = { hub, log: '', port, proxyPort };
  hub.stdout.on('data', (d) => (h.log += d));
  hub.stderr.on('data', (d) => (h.log += d));
  hubs.push(h);
  return h;
}
async function ready(h) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${h.port}/api/in/session`);
      if ((await r.json()).personalLogin) return;
    } catch {}
    await sleep(250);
  }
  throw new Error('hub did not become ready\n' + h.log);
}

const workspace = { v: 1, layout: '1', panels: [{ id: 'a', symbolId: 'NSE:RELIANCE', interval: '5m', chartType: 'candles', scale: 'normal', showVolume: true, indicators: [], volumeProfile: false, heatmap: false, fpMult: 1 }], active: 'a', sync: { crosshair: true, time: false, symbol: false, interval: false }, theme: 'dark', tz: 'Asia/Kolkata', watchlist: ['NSE:RELIANCE'], magnet: 'off' };
const errors = [];
let browser;

/** a page with a few helpers bound to it; `phone` = a phone-sized, touch page */
async function open(h, phone = false) {
  const page = await browser.newPage();
  await page.setViewport(phone ? { width: 390, height: 800, isMobile: true, hasTouch: true } : { width: 1280, height: 900 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const u = m.location()?.url ?? '';
    if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED/.test(m.text()) && u && !u.includes('127.0.0.1')) return;
    if (/Failed to load resource: the server responded with a status of (4\d\d|5\d\d)/.test(m.text())) return; // a refused request the page handles and shows
    errors.push('console: ' + m.text() + (u ? ' @ ' + u : ''));
  });
  await page.evaluateOnNewDocument((w) => {
    if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('zt.workspace.v1', JSON.stringify(w)); sessionStorage.setItem('seeded', '1'); }
  }, workspace);
  await page.goto(`http://127.0.0.1:${h.port}/`, { waitUntil: 'load' });
  await page.waitForSelector(phone ? '.bottom-nav' : '.panel canvas', { timeout: 15000 });
  const tid = (id) => `[data-testid="${id}"]`;
  const p = {
    page,
    tid,
    has: async (id) => !!(await page.$(tid(id))),
    text: (id) => page.$eval(tid(id), (e) => e.innerText).catch(() => ''),
    click: async (id) => { await page.waitForSelector(tid(id), { timeout: 8000 }); await page.$eval(tid(id), (e) => e.click()); },
    waitFor: async (fn, ms = 12000, ...args) => { try { await page.waitForFunction(fn, { timeout: ms }, ...args); return true; } catch { return false; } },
    clickText: (sel, t) => page.evaluate((s, x) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(x)); if (!el) return false; el.click(); return true; }, sel, t),
    type: async (id, value) => { await page.waitForSelector(tid(id), { timeout: 8000 }); const el = await page.$(tid(id)); await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); if (value) await el.type(String(value)); await sleep(150); },
    api: (u, init) => page.evaluate(async (x, i) => { const r = await fetch(x, { credentials: 'same-origin', ...i }); let b = null; try { b = await r.json(); } catch {} return { status: r.status, body: b }; }, u, init),
    stored: () => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('pb.proxy.v1') ?? 'null'); } catch { return 'bad'; } }),
    body: () => page.evaluate(() => document.body.innerText),
  };
  p.openConnect = async () => {
    if (phone) {
      await page.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].find((e) => e.textContent.trim() === 'Trade')?.click());
      await page.waitForSelector(tid('trade-mode-live'), { timeout: 8000 });
      await page.$eval(tid('trade-mode-live'), (e) => e.click());
      await page.waitForSelector('[data-testid="live-not-connected"] .btn.primary', { timeout: 8000 });
      await page.$eval('[data-testid="live-not-connected"] .btn.primary', (e) => e.click());
    } else {
      await page.evaluate(() => document.querySelector('.panel .badge')?.closest('button')?.click());
    }
    await page.waitForSelector('.dialog', { timeout: 8000 });
    await page.waitForSelector('[data-testid="connect-static-ip"]', { timeout: 10000 }); // the broker list has loaded
  };
  p.fillDialog = async (label, value) => {
    const el = (await page.evaluateHandle((l) => { const f = [...document.querySelectorAll('.dialog .field')].find((e) => e.querySelector('label')?.textContent.trim().startsWith(l) && e.querySelector('input')); return f?.querySelector('input') ?? null; }, label)).asElement();
    if (!el) throw new Error('no field ' + label);
    await el.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await el.type(value);
  };
  p.connectGroww = async () => {
    await page.waitForSelector('.dialog .seg button', { timeout: 6000 });
    await p.clickText('.dialog .seg button', 'Groww');
    await sleep(300);
    await p.fillDialog('API key', KEY);
    await p.fillDialog('Authenticator code', SECRET);
    await p.clickText('.dialog .btn.primary', 'Connect Groww');
    return p.waitFor(() => !document.querySelector('.dialog'), 15000);
  };
  p.openTradeLive = async () => {
    if (phone) await page.evaluate(() => [...document.querySelectorAll('.bottom-nav button')].find((e) => e.textContent.trim() === 'Trade')?.click());
    else await p.clickText('.tabs button', 'Trade');
    await page.waitForSelector(tid('trade-mode-live'), { timeout: 8000 });
    await page.$eval(tid('trade-mode-live'), (e) => e.click());
  };
  /** the card's own measurements: sideways overflow of the page and of the card, and the height of everything tappable inside it */
  p.layout = () => page.evaluate(() => {
    const card = document.querySelector('[data-testid="static-ip"]');
    const small = [...(card?.querySelectorAll('button, input, summary, [role="radio"]') ?? [])].filter((e) => e.getBoundingClientRect().width > 0 && !(e instanceof HTMLInputElement && e.type === 'checkbox')).map((e) => ({ t: (e.getAttribute('data-testid') ?? e.textContent ?? '').slice(0, 24), h: Math.round(e.getBoundingClientRect().height) })).filter((x) => x.h < 32);
    const sc = card ? Math.max(0, card.scrollWidth - card.clientWidth) : -1;
    return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, cardOver: sc, small };
  });
  return p;
}

try {
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });

  // ============================================================================================================== A: orders on, own IP not allowed
  const A = startHub(8831, 8832, { MOCK_TRADE: '1' });
  await ready(A);
  const PROXY_URL = `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:${A.proxyPort}`;

  // -- on a phone, before signing in: the card is in the Connect dialog and fits
  {
    const ph = await open(A, true);
    await ph.openConnect();
    await ph.page.$eval(ph.tid('connect-static-ip') + ' summary', (e) => e.click());
    await ph.click('sip-choice-own');
    await sleep(400);
    const l = await ph.layout();
    check('phone, Connect dialog: the Static IP card has no sideways scroll', l.sw <= l.iw + 1 && l.cardOver <= 1, JSON.stringify({ sw: l.sw, iw: l.iw, cardOver: l.cardOver }));
    check('…and everything tappable in it is at least 32 px tall', l.small.length === 0, JSON.stringify(l.small));
    await ph.page.$eval('[data-testid="static-ip"]', (e) => e.scrollIntoView({ block: 'center' }));
    await sleep(300);
    await ph.page.screenshot({ path: path.join(out, 'static-ip-phone-connect.png') });
    await ph.page.close();
  }

  const d = await open(A);
  await d.openConnect();
  check('the Connect dialog has a "Static IP for placing orders" section before anyone is connected', await d.has('connect-static-ip'));
  check('…folded away until a broker is connected', (await d.page.$eval(d.tid('connect-static-ip'), (e) => e.open)) === false);
  await d.page.$eval(d.tid('connect-static-ip') + ' summary', (e) => e.click());
  check('…and it opens', await d.waitFor(() => document.querySelector('[data-testid="connect-static-ip"]')?.open === true, 3000));
  check('both choices are there: Default IP and My static IP', (await d.has('sip-choice-default')) && (await d.has('sip-choice-own')) && /Default IP/.test(await d.text('sip-choice-default')) && /My static IP/.test(await d.text('sip-choice-own')));
  check('it starts on Default IP, which says to connect first', (await d.page.$eval(d.tid('sip-choice-default'), (e) => e.getAttribute('aria-checked'))) === 'true' && /Connect your broker first/.test(await d.text('sip-default-wait')));
  await d.page.screenshot({ path: path.join(out, 'static-ip-connect-default.png') });

  await d.click('sip-choice-own');
  check('My static IP shows boxes for IP/host, port, username and password', (await d.has('sip-host')) && (await d.has('sip-port')) && (await d.has('sip-user')) && (await d.has('sip-pass')));
  check('…the password box hides what is typed', (await d.page.$eval(d.tid('sip-pass'), (e) => e.type)) === 'password');
  const link = await d.page.$eval(d.tid('sip-shop-link'), (a) => ({ href: a.href, target: a.target, rel: a.rel }));
  check('…and a link to staticip.in that opens in a new tab safely', /^https:\/\/staticip\.in\/?$/.test(link.href) && link.target === '_blank' && /noopener/.test(link.rel), JSON.stringify(link));
  check('…with "How do I get a static IP?" steps', /Buy one from a provider/.test(await d.page.$eval(d.tid('sip-how'), (e) => e.textContent)));

  // validation: nothing is saved while a box is wrong, and each box says what is wrong
  await d.click('trade-proxy-save');
  check('saving with empty boxes names the boxes that need filling', (await d.waitFor(() => !!document.querySelector('[data-testid="sip-err-host"]') && !!document.querySelector('[data-testid="sip-err-port"]'), 3000)) && /IP or host/.test(await d.text('sip-err-host')) && /port/i.test(await d.text('sip-err-port')));
  check('…and nothing was saved', (await d.stored()) === null);
  await d.type('sip-host', 'http://127.0.0.1:8832');
  await d.type('sip-port', '70000');
  await d.click('trade-proxy-save');
  check('an address typed into the host box is refused with a hint', await d.waitFor(() => /no http/.test(document.querySelector('[data-testid="sip-err-host"]')?.innerText ?? ''), 3000), await d.text('sip-err-host'));
  check('…and a port above 65535 is refused', /1 to 65535/.test(await d.text('sip-err-port')), await d.text('sip-err-port'));
  await d.type('sip-host', '127.0.0.1');
  await d.type('sip-port', String(A.proxyPort));
  await d.type('sip-user', PROXY_USER);
  await d.type('sip-pass', PROXY_PASS);
  await d.click('trade-proxy-save');
  check('valid boxes are saved on this device before sign-in', await d.waitFor(() => !!document.querySelector('[data-testid="sip-saved"]'), 5000), (await d.text('sip-saved')).replace(/\n/g, ' '));
  const savedText = await d.text('sip-saved');
  check('…shown as host:port only — no login, no password', /127\.0\.0\.1:\d+/.test(savedText) && !savedText.includes(PROXY_PASS) && !savedText.includes(PROXY_USER), savedText.replace(/\n/g, ' ').slice(0, 100));
  check('…the boxes build exactly the address the paste field would have taken', (await d.stored())?.url === PROXY_URL, JSON.stringify((await d.stored())?.url).replace(PROXY_PASS, '***'));
  check('…and the password is nowhere on the page', !(await d.body()).includes(PROXY_PASS) && !(await d.page.content()).includes(PROXY_PASS));
  await d.page.screenshot({ path: path.join(out, 'static-ip-connect-saved.png') });

  // sign in: the saved proxy goes onto the hub by itself and its IP is checked
  check('connecting closes the dialog', await d.connectGroww());
  const poll = async (pred, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { const j = (await d.api('/api/in/trade/status')).body; if (j && pred(j)) return true; } return false; }; // node-side, every 0.5 s (the hub rate-limits a page that asks every frame)
  const applied = await poll((j) => j.proxy?.ip === '203.0.113.9' && j.networkReady === true);
  if (!applied && process.env.SIP_DEBUG) console.log('DEBUG hub log tail:\n' + A.log.slice(-2500) + '\nDEBUG status ' + JSON.stringify((await d.api('/api/in/trade/status')).body) + '\nDEBUG stored ' + JSON.stringify(await d.stored()) + '\nDEBUG page ' + (await d.body()).slice(0, 200));
  check('right after sign-in the saved static IP is put on the server and checked (203.0.113.9)', applied);
  const st1 = (await d.api('/api/in/trade/status')).body;
  check('…without arming anything', st1?.armed === false);
  check('…and the server never sends the login back', !JSON.stringify(st1).includes(PROXY_PASS) && !JSON.stringify(st1).includes(PROXY_USER) && st1?.proxy?.login === true);

  // the dialog again, now connected
  await d.openConnect();
  check('connected: the Static IP section is open by itself', await d.waitFor(() => document.querySelector('[data-testid="connect-static-ip"]')?.open === true, 5000));
  check('…on My static IP, showing the IP to register', await d.waitFor(() => /203\.0\.113\.9/.test(document.querySelector('[data-testid="trade-ip"]')?.innerText ?? ''), 8000), (await d.text('trade-ip')).slice(0, 100));
  await d.click('sip-choice-default');
  check('Default IP shows the IP the internet sees for this server', await d.waitFor(() => /198\.51\.100\.7/.test(document.querySelector('[data-testid="sip-default-ip"]')?.innerText ?? ''), 8000), await d.text('sip-default-ip'));
  check('…with a copy button', await d.has('sip-copy-default'));
  check('…and says plainly it is not set up to send orders from that IP', /not set up to send orders from its own IP/.test(await d.text('sip-default-msg')), (await d.text('sip-default-msg')).slice(0, 120));
  check('"Use default IP" is disabled on this server', (await d.page.$eval(d.tid('sip-use-default'), (e) => e.disabled)) === true);
  check('…and a button leads to My static IP instead', await d.has('sip-to-own'));
  await d.page.screenshot({ path: path.join(out, 'static-ip-connect-connected.png') });
  await d.page.keyboard.press('Escape');

  // the Trade tab: the same card is step 2 of the Live setup, with the box path and the paste path producing the same result
  await d.openTradeLive();
  check('Trade → Live: step 2 is the Static IP card', await d.waitFor(() => !!document.querySelector('[data-testid="live-setup"] [data-testid="static-ip"]'), 8000) && /2\. Static IP/.test(await d.text('live-setup')));
  check('…already using the saved static IP', /203\.0\.113\.9/.test(await d.text('trade-ip')));
  await d.click('trade-proxy-clear');
  check('Remove takes the proxy off the server and out of this browser', await d.waitFor(() => !!document.querySelector('[data-testid="sip-host"]'), 8000) && (await d.api('/api/in/trade/status')).body?.proxy === undefined && (await d.stored()) === null);
  await d.type('sip-host', '127.0.0.1');
  await d.type('sip-port', String(A.proxyPort));
  await d.type('sip-user', PROXY_USER);
  await d.type('sip-pass', 'WRONGPASS');
  await d.click('trade-proxy-save');
  check('a wrong password in the boxes is reported as that', await d.waitFor(() => /username or password/.test((document.querySelector('[data-testid="trade-egress"]')?.innerText ?? '') + (document.querySelector('[data-testid="trade-proxy-error"]')?.innerText ?? '')), 15000));
  check('…and Live stays blocked', (await d.page.$eval(d.tid('trade-arm'), (e) => e.disabled)) === true);
  await d.click('trade-proxy-clear');
  await d.waitFor(() => !!document.querySelector('[data-testid="sip-host"]'), 8000);
  await d.type('sip-host', '127.0.0.1');
  await d.type('sip-port', String(A.proxyPort));
  await d.type('sip-user', PROXY_USER);
  await d.type('sip-pass', PROXY_PASS);
  await d.click('trade-proxy-save');
  check('the right details give the new IP to register', await d.waitFor(() => /203\.0\.113\.9/.test(document.querySelector('[data-testid="trade-ip"]')?.innerText ?? ''), 15000));
  check('…and it passes the server\'s IP check', await d.waitFor(() => /IP check passed/.test(document.querySelector('[data-testid="trade-egress"]')?.innerText ?? ''), 5000));
  check('…Arm is now possible', (await d.page.$eval(d.tid('trade-arm'), (e) => e.disabled)) === false);
  check('…the password is still nowhere on the page', !(await d.body()).includes(PROXY_PASS) && !(await d.page.content()).includes(PROXY_PASS));
  await d.click('sip-change');
  await d.click('sip-paste-toggle');
  check('"Paste the full address instead" is still there, and hides what is typed', (await d.page.$eval(d.tid('trade-proxy-input'), (e) => e.type)) === 'password');
  await d.type('trade-proxy-input', PROXY_URL);
  await d.click('trade-proxy-save');
  check('…and works', await d.waitFor(() => /IP check passed/.test(document.querySelector('[data-testid="trade-egress"]')?.innerText ?? '') && /203\.0\.113\.9/.test(document.querySelector('[data-testid="trade-ip"]')?.innerText ?? ''), 15000));
  await d.page.screenshot({ path: path.join(out, 'static-ip-trade-live.png') });

  // the same Trade tab on a phone (the session is shared by the browser)
  {
    const ph = await open(A, true);
    await ph.openTradeLive();
    await ph.waitFor(() => !!document.querySelector('[data-testid="live-setup"] [data-testid="static-ip"]'), 10000);
    await ph.page.$eval('[data-testid="static-ip"]', (e) => e.scrollIntoView());
    await sleep(500);
    const l = await ph.layout();
    check('phone, Trade → Live: no sideways scroll', l.sw <= l.iw + 1 && l.cardOver <= 1, JSON.stringify({ sw: l.sw, iw: l.iw, cardOver: l.cardOver }));
    check('…and everything tappable in the card is at least 32 px tall', l.small.length === 0, JSON.stringify(l.small));
    await ph.page.screenshot({ path: path.join(out, 'static-ip-phone-live.png') });
    await ph.page.close();
  }
  await d.page.close();
  check('no secrets (broker key, proxy password) reached the hub log (A)', !A.log.includes(KEY) && !A.log.toUpperCase().includes(SECRET) && !A.log.includes(PROXY_PASS));

  // ============================================================================================================== B: own IP allowed for orders
  const B = startHub(8833, 8834, { MOCK_TRADE: '1', MOCK_ALLOW_DIRECT: '1' });
  await ready(B);
  {
    const b = await open(B);
    await b.openConnect();
    check('(B) connecting works', await b.connectGroww());
    await b.openTradeLive();
    check('(B) Live → step 2: the Default IP is shown with a copy button', await b.waitFor(() => /198\.51\.100\.7/.test(document.querySelector('[data-testid="sip-default-ip"]')?.innerText ?? ''), 10000) && (await b.has('sip-copy-default')));
    check('(B) …and the server says to register exactly that IP', /Register exactly this IP/.test(await b.text('sip-default-msg')), (await b.text('sip-default-msg')).slice(0, 100));
    check('(B) …the default IP already carries orders (no proxy needed)', (await b.has('trade-ip-default')) && (await b.api('/api/in/trade/status')).body?.networkReady === true);
    check('(B) …"Using the default IP" is shown, disabled', /Using the default IP/.test(await b.text('sip-use-default')) && (await b.page.$eval(b.tid('sip-use-default'), (e) => e.disabled)) === true);
    await b.page.screenshot({ path: path.join(out, 'static-ip-default-allowed.png') });
    await b.click('sip-choice-own');
    await b.type('sip-host', '127.0.0.1');
    await b.type('sip-port', String(B.proxyPort));
    await b.type('sip-user', PROXY_USER);
    await b.type('sip-pass', PROXY_PASS);
    await b.click('trade-proxy-save');
    check('(B) a static IP can still be added: it replaces the default (203.0.113.9)', await b.waitFor(() => /203\.0\.113\.9/.test(document.querySelector('[data-testid="trade-ip"]')?.innerText ?? ''), 15000));
    check('(B) …and is remembered in this browser', !!(await b.stored())?.url);
    await b.click('sip-choice-default');
    await b.waitFor(() => !document.querySelector('[data-testid="sip-use-default"]')?.disabled, 5000);
    check('(B) back on Default IP, "Use default IP" is available', (await b.page.$eval(b.tid('sip-use-default'), (e) => e.disabled)) === false && /Use default IP/.test(await b.text('sip-use-default')));
    await b.click('sip-use-default');
    check('(B) pressing it takes the proxy off the server and checks the default IP', await b.waitFor(() => !!document.querySelector('[data-testid="trade-ip-default"]'), 15000) && (await b.api('/api/in/trade/status')).body?.proxy === undefined && /IP check passed/.test(await b.text('trade-egress')));
    check('(B) …and forgets the saved proxy so a later visit does not bring it back', (await b.stored()) === null);
    await b.page.close();
  }
  check('no secrets reached the hub log (B)', !B.log.includes(KEY) && !B.log.includes(PROXY_PASS));

  // ============================================================================================================== C: orders switched off on the server
  const C = startHub(8835, 8836, {}); // no MOCK_TRADE: real orders are not switched on
  await ready(C);
  {
    const c = await open(C);
    await c.openConnect();
    check('(C) connecting works', await c.connectGroww());
    await c.openConnect();
    check('(C) the Static IP section opens after sign-in', await c.waitFor(() => document.querySelector('[data-testid="connect-static-ip"]')?.open === true, 5000));
    check('(C) Default IP says real orders are off on this server', await c.waitFor(() => /not switched on real orders/.test(document.querySelector('[data-testid="sip-orders-off"]')?.innerText ?? ''), 8000), (await c.text('sip-orders-off')).slice(0, 120));
    check('(C) …and there is no "Use default IP" button to press', !(await c.has('sip-use-default')));
    await c.click('sip-choice-own');
    await c.type('sip-host', 'proxy.example.com');
    await c.type('sip-port', '3128');
    await c.type('sip-user', PROXY_USER);
    await c.type('sip-pass', PROXY_PASS);
    check('(C) the button says it saves on this device (nothing can be sent to the server yet)', /Save on this device/.test(await c.text('trade-proxy-save')));
    await c.click('trade-proxy-save');
    check('(C) it is saved on this device', await c.waitFor(() => !!document.querySelector('[data-testid="sip-saved"]'), 5000) && (await c.stored())?.url === `http://${PROXY_USER}:${PROXY_PASS}@proxy.example.com:3128`);
    check('(C) …and says it is used once the server allows real orders', /allows real orders/.test(await c.text('sip-saved')), (await c.text('sip-saved')).replace(/\n/g, ' ').slice(0, 140));
    check('(C) nothing reached the server (no proxy there)', (await c.api('/api/in/trade/status')).body?.proxy === undefined);
    await c.page.screenshot({ path: path.join(out, 'static-ip-orders-off.png') });
    await c.page.close();
  }

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  results.push(false);
  console.log('FAIL  unexpected error:', e?.stack ?? e);
} finally {
  await browser?.close().catch(() => {});
  for (const h of hubs) { try { process.kill(-h.hub.pid, 'SIGTERM'); } catch {} }
  await sleep(300);
  const bad = results.filter((r) => !r).length;
  console.log(`\n${results.length - bad}/${results.length} checks passed`);
  process.exit(bad ? 1 : 0);
}
