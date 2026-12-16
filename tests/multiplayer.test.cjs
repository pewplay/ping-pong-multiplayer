// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// ping-pong-multiplayer online relay, finto Firebase semantica RTDB vera, diretto off.
// Due match completi (primo a 7) + rivincita doppio consenso (ospite accetta per primo)
// giocata fino in fondo. Host segue la palla col mouse (sonde __pewplayNetProbes,
// coordinate host), ospite si parcheggia dal lato opposto alla palla: punti all'host.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
let errCount = 0;
function logErr(s) { errCount++; if (logs.length < 25) logs.push(s); }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 600, height: 1000 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('ping-pong-multiplayer:sound', 'false'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logErr(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logErr(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2500);

  const dom = p => p.evaluate(() => ({
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    title: document.getElementById('ov-title').textContent,
    text: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
    stats: window.__pewplayNetStats ? window.__pewplayNetStats() : null,
    ball: window.__pewplayNetProbes.ball(),
    p0: window.__pewplayNetProbes.p0(),
    p1: window.__pewplayNetProbes.p1(),
    meScreen: window.__pewplayNetProbes.meScreen(),
  }));
  console.log('join HOST', JSON.stringify(await dom(host)));
  console.log('join GUEST', JSON.stringify(await dom(guest)));
  console.log('errors at join', errCount); logs.slice(0, 5).forEach(l => console.log(l));

  // calibrazione clientX -> x tavolo per pagina (mouse reale, paddle sul puntatore)
  async function calibrate(page, probeName) {
    const pts = [];
    for (const cx of [150, 450]) {
      await page.mouse.move(cx, 500);
      await sleep(350);
      const d = await dom(page);
      const tableX = probeName === 'p0' ? d.p0[0] : 500 - d.p1[0];
      pts.push({ cx, tableX });
    }
    const scale = (pts[1].cx - pts[0].cx) / (pts[1].tableX - pts[0].tableX); // px schermo per unità tavolo
    const origin = pts[0].cx - pts[0].tableX * scale;
    console.log('calibrate', probeName, JSON.stringify(pts), 'scale', scale.toFixed(3), 'origin', origin.toFixed(1));
    return { scale, origin };
  }
  const calH = await calibrate(host, 'p0');
  const calG = await calibrate(guest, 'p1');
  const toClient = (cal, tableX) => cal.origin + clamp(tableX, 55, 445) * cal.scale;

  // gioca un match fino al pannello fine partita su entrambe le pagine
  async function playMatch(label, timeoutMs) {
    const t0 = Date.now();
    let ballSamples = 0, ballMoved = 0, prevBall = null;
    while (Date.now() - t0 < timeoutMs) {
      const h = await dom(host);
      if (h.overlay && /win/.test(h.title)) {
        const g = await dom(guest);
        if (g.overlay && /win/.test(g.title)) {
          console.log(label, 'finished in', ((Date.now() - t0) / 1000).toFixed(1), 's HOST', h.title, '|', h.text, '|', h.primary,
            ' GUEST', g.title, '|', g.text, '|', g.primary, 'ballSamples', ballSamples, 'ballMoved', ballMoved, 'errors', errCount);
          return { h, g };
        }
      }
      ballSamples++;
      if (prevBall && Math.hypot(h.ball[0] - prevBall[0], h.ball[1] - prevBall[1]) > 1) ballMoved++;
      prevBall = h.ball;
      // host segue la palla; ospite parcheggia dal lato opposto (coordinate ospite: arrivo = 500 - ball.x)
      await host.mouse.move(toClient(calH, h.ball[0]), 500);
      const arrivalGuest = 500 - h.ball[0];
      await guest.mouse.move(toClient(calG, arrivalGuest < 250 ? 445 : 55), 500);
      await sleep(40);
    }
    console.log(label, 'TIMEOUT', JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  const end1 = await playMatch('match1', 150000);

  // rivincita: ospite accetta per primo, poi host; deve ripartire 0-0 e giocarsi fino in fondo
  let rematchStarted = false, end2 = null;
  if (end1) {
    await guest.click('#ov-primary');
    await sleep(900);
    const gWait = await dom(guest);
    console.log('rematch guest waiting:', gWait.overlay, '|', gWait.text);
    await host.click('#ov-primary');
    for (let i = 0; i < 50 && !rematchStarted; i++) {
      const h = await dom(host), g = await dom(guest);
      rematchStarted = !h.overlay && !g.overlay;
      if (!rematchStarted) await sleep(300);
    }
    console.log('rematch started:', rematchStarted, 'errors', errCount);
    if (rematchStarted) end2 = await playMatch('match2', 150000);
  }

  const mirrored = e => {
    if (!e) return false;
    const hs = e.h.text.split('–').map(s => parseInt(s, 10));
    const gs = e.g.text.split('–').map(s => parseInt(s, 10));
    return hs.length === 2 && gs.length === 2 && hs[0] === gs[1] && hs[1] === gs[0] && Math.max(hs[0], hs[1]) === 7;
  };
  const statsH = (await dom(host)).stats, statsG = (await dom(guest)).stats;
  console.log('stats HOST', JSON.stringify(statsH), 'GUEST', JSON.stringify(statsG));
  const ok = !!(end1 && end2 && rematchStarted && mirrored(end1) && mirrored(end2)
    && statsH && statsG && statsH.direct === false && statsG.direct === false);
  console.log('complete:', ok, 'mirrored1', mirrored(end1), 'mirrored2', mirrored(end2));
  console.log('ERRORS', errCount);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
