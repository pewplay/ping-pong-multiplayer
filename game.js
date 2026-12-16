// Ping Pong Multiplayer — PewPlay
// Zero-bar club look: mode top-left, big scoreboard top-centre, red
// fullscreen + pause/sound top-right, mini ping bottom-left (online only).
// Table 500×800 seen from above (turned sideways on wide screens). Against the computer,
// two players on one screen (multi-touch / two keyboards) or online with the PewPlay module.
// Online in tempo reale (regola 4a): multiplayer/pewplay-net.js per n+t, età vera dei messaggi,
// invio 60/s diretto / 30/s via Firebase, ping e sonde; la racchetta segue il puntatore nello
// stesso fotogramma, la palla dell'ospite è prevista in locale con la stessa fisica.
// Plain script (no modules): works by opening index.html directly.
(function () {
  'use strict';

  const GAME_ID = 'ping-pong-multiplayer';
  const TITLE = 'Ping Pong';
  const TW = 500, TH = 800;          // table: width (paddles move along x) and length
  const PW = 110, PH = 16;           // paddle size
  const PY = 46;                     // paddle distance from its end of the table
  const BR = 10;                     // ball radius
  const WIN = 7;
  const SERVE_SPEED = 430, MAX_SPEED = 1150;
  const LEVELS = ['Easy', 'Normal', 'Hard'];
  const AI_SPEED = [330, 560, 860];
  const AI_ERROR = [70, 34, 10];
  const STEP = 1 / 120;         // fisica a passo fisso (120 passi/s con accumulatore)
  const REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const ME_FACE = TH - PY - PH / 2, OP_FACE = PY + PH / 2;

  const COL = {
    p1: '#14a39a', p2: '#ef5b3a', ball: '#ffffff', ballRing: '#c9d6ea', line: '#ffffff',
  };
  // colori che cambiano con il tema del sito (chiaro / scuro)
  const THEMES = {
    dark: { bg: '#10283e', wall: '#16334d', floor: '#4a3826', frame: '#6b4a2c', table: '#245a96', tableDark: '#1f4f85', net: '#e9eef7', text: '#f2f6fa', muted: '#a9bccd', shadow: 'rgba(0,0,0,.4)' },
    light: { bg: '#f6ecd9', wall: '#f8efdc', floor: '#d9bd8a', frame: '#8a6238', table: '#2f6fb3', tableDark: '#2a64a2', net: '#ffffff', text: '#1d2b3a', muted: '#63707d', shadow: 'rgba(60,40,10,.28)' },
  };
  function applyTheme() {
    const t = (window.PewPlayTheme && window.PewPlayTheme.get()) || 'dark';
    Object.assign(COL, THEMES[t] || THEMES.dark);
  }
  applyTheme();
  window.addEventListener('pewplay-theme', applyTheme);

  const store = {
    get(k, d) { try { const v = localStorage.getItem(GAME_ID + ':' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ── DOM ───────────────────────────────────────────
  const $ = id => document.getElementById(id);
  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  const overlay = $('overlay'), ovTitle = $('ov-title'), ovText = $('ov-text');
  const startEl = $('start'), recordEl = $('record');
  const ovPrimary = $('ov-primary'), ovSecondary = $('ov-secondary');
  const btnPause = $('btn-pause'), btnSound = $('btn-sound'), btnFs = $('btn-fullscreen');
  const hudMode = $('hud-mode'), hudModeName = $('hud-mode-name'), hudModeSub = $('hud-mode-sub');
  const scoreEl = $('scoreboard'), pingEl = $('ping'), pingMs = $('ping-ms');
  const sbNameL = $('sb-name-l'), sbNameR = $('sb-name-r');
  const sbScoreL = $('sb-score-l'), sbScoreR = $('sb-score-r'), sbNote = $('sb-note');
  const segBtns = Array.from(document.querySelectorAll('.seg-btn'));
  function paintLevel() { segBtns.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.level) === level))); }

  // ── state ─────────────────────────────────────────
  let W = 0, H = 0, dpr = 1;
  let view = { s: 1, x: 0, y: 0, rot: false, side: false };
  let mode = 'cpu';               // cpu | duo | online
  let level = clamp(Number(store.get('level', 1)) || 0, 0, 2);
  let soundOn = store.get('sound', true);
  let state = 'menu';             // menu | playing | paused | over
  let ball, me, op, score, serveT, flash, touches, keys = {};
  let time = 0, sparks = [], aiErr = 0, rally = 0;
  let ovActions = {};
  let room = null, net = null, link = null;   // link = PewPlayNet (multiplayer/pewplay-net.js)
  let ptr = { x: 0, y: 0 };                   // ultimo puntatore (per la sonda meScreen)

  // ── sound ─────────────────────────────────────────
  let actx = null;
  function audio() {
    if (!soundOn) return null;
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { actx = new AC(); } catch (e) { return null; }
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function tone(f, dur, type, vol, delay) {
    const a = audio(); if (!a) return;
    const t = a.currentTime + (delay || 0);
    const o = a.createOscillator(), g = a.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol || 0.1, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  const sfx = {
    hit(sp) { tone(520 + Math.min(sp, MAX_SPEED) * 0.35, 0.045, 'square', 0.06); },
    wall() { tone(300, 0.03, 'sine', 0.05); },
    point(good) { if (good) [587, 784].forEach((f, i) => tone(f, 0.16, 'triangle', 0.11, i * 0.08)); else tone(220, 0.3, 'sawtooth', 0.06); },
    win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.25, 'triangle', 0.12, i * 0.1)); },
    lose() { [392, 330, 262].forEach((f, i) => tone(f, 0.3, 'sine', 0.1, i * 0.13)); },
    click() { tone(660, 0.04, 'sine', 0.05); },
  };

  // ── setup ─────────────────────────────────────────
  // toward: 0 = the ball goes to me (bottom), 1 = to the opponent (top)
  function resetBall(toward) {
    const a = (Math.random() - 0.5) * 0.7;
    const dir = toward === 0 ? 1 : -1;
    ball = { x: TW / 2, y: TH / 2, vx: Math.sin(a) * SERVE_SPEED, vy: Math.cos(a) * SERVE_SPEED * dir };
    serveT = 0.9; rally = 0;
    aiErr = (Math.random() * 2 - 1) * AI_ERROR[level];
  }
  function newMatch() {
    me = { x: TW / 2, vx: 0, tx: TW / 2 };
    op = { x: TW / 2, vx: 0, tx: TW / 2 };
    score = [0, 0]; flash = 0; touches = new Map(); sparks = [];
    resetBall(Math.random() < 0.5 ? 0 : 1);
  }

  // ── physics ───────────────────────────────────────
  // Regola 4a: il proprio pezzo va SUBITO dove sta il puntatore, nello stesso fotogramma in cui
  // si disegna. Niente inseguimenti (vietato x += (tx - x) * dt * 30: a 60 fps fa metà strada
  // per fotogramma = ritardo anche offline). La velocità serve solo per i colpi e per
  // l'estrapolazione dell'avversario, ed è limitata senza far restare indietro il pezzo.
  function snapPaddle(p, dt) {
    const nx = clamp(p.tx, PW / 2, TW - PW / 2);
    p.vx = dt > 0 ? clamp((nx - p.x) / dt, -2600, 2600) : 0;
    p.x = nx;
  }
  // rimbalzo sulla racchetta: l'angolo dipende da dove la palla tocca la racchetta
  function bounce(b, p, dirY) {
    const off = clamp((b.x - p.x) / (PW / 2 + BR), -1, 1);
    const sp = Math.min(MAX_SPEED, Math.hypot(b.vx, b.vy) * 1.05 + 12);
    const ang = off * 1.0;                      // fino a ~57° dalla perpendicolare
    b.vx = Math.sin(ang) * sp + p.vx * 0.12;
    b.vy = Math.cos(ang) * sp * dirY;
    const s2 = Math.hypot(b.vx, b.vy);
    if (s2 > MAX_SPEED) { b.vx *= MAX_SPEED / s2; b.vy *= MAX_SPEED / s2; }
  }
  function hitsPaddle(b, prevY, p, face, bottom) {
    const reach = PW / 2 + BR;
    if (Math.abs(b.x - p.x) > reach) return false;
    if (bottom) return b.vy > 0 && prevY + BR <= face + 2 && b.y + BR >= face && b.y - BR <= face + PH;
    return b.vy < 0 && prevY - BR >= face - 2 && b.y - BR <= face && b.y + BR >= face - PH;
  }
  // dove arriverà la palla (x) quando raggiunge la riga y, con i rimbalzi sui bordi
  function predictX(b, y) {
    if (!b.vy) return b.x;
    const t = (y - b.y) / b.vy;
    if (t < 0) return b.x;
    let x = b.x + b.vx * t;
    const lo = BR, span = TW - 2 * BR;
    x -= lo;
    const m = ((x % (2 * span)) + 2 * span) % (2 * span);
    return lo + (m > span ? 2 * span - m : m);
  }
  function ai(dt) {
    let tx;
    if (ball.vy < 0 && serveT <= 0) {
      tx = predictX(ball, OP_FACE) + aiErr;
      if (level === 0 && ball.y > TH * 0.6) tx = op.x;        // l'avversario facile reagisce tardi
    } else tx = TW / 2 + (ball.x - TW / 2) * (level === 2 ? 0.3 : 0.15);
    const m = clamp(tx - op.x, -AI_SPEED[level] * dt, AI_SPEED[level] * dt);
    op.tx = op.x + m;
  }
  // returns 0/1 when someone scores, -1 otherwise
  function step(dt) {
    if (serveT > 0) { serveT -= dt; return -1; }
    const prevY = ball.y;
    ball.x += ball.vx * dt; ball.y += ball.vy * dt;
    if (ball.x < BR) { ball.x = BR; ball.vx = Math.abs(ball.vx); sfx.wall(); }
    if (ball.x > TW - BR) { ball.x = TW - BR; ball.vx = -Math.abs(ball.vx); sfx.wall(); }
    if (hitsPaddle(ball, prevY, me, ME_FACE, true)) {
      ball.y = ME_FACE - BR; bounce(ball, me, -1); onHit(0);
    } else if (mode !== 'online' && hitsPaddle(ball, prevY, op, OP_FACE, false)) {
      // online: i colpi della racchetta dell'ospite li decide l'ospite (evento 'hit')
      ball.y = OP_FACE + BR; bounce(ball, op, 1); onHit(1);
    }
    if (ball.y > TH + BR * 2) return 1;
    if (ball.y < -BR * 2) return 0;
    return -1;
  }
  function onHit(who) {
    rally++;
    sfx.hit(Math.hypot(ball.vx, ball.vy));
    spark(ball.x, ball.y, who === 0 ? COL.p1 : COL.p2, 6);
    aiErr = (Math.random() * 2 - 1) * AI_ERROR[level] * (1 + rally * 0.04);
  }
  function scored(who) {
    score[who]++;
    flash = REDUCED ? 0 : 1;
    spark(ball.x, who === 0 ? 0 : TH, who === 0 ? COL.p1 : COL.p2, 30);
    sfx.point(who === 0 || mode === 'duo');
    if (score[who] >= WIN) return finish(who);
    resetBall(who === 0 ? 1 : 0);     // la palla va verso chi ha perso il punto
  }

  // ── view ──────────────────────────────────────────
  // margini dal bordo: il tavolo (cornice compresa) ad almeno 16 px dai lati e dal fondo; la barra in alto
  // (punteggi a sinistra, pausa/audio a destra) a 24 px dai lati e 16 px dall'alto, lontana dagli angoli
  // arrotondati del telefono. In più la zona sicura (notch, barra dei gesti).
  const EDGE = 16, HEAD_X = 24, HEAD_Y = 16, BTN_W = 96, BTN_H = 44;
  let SAFE = { t: 0, r: 0, b: 0, l: 0 };
  function readSafe() {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
    document.body.appendChild(d);
    const cs = getComputedStyle(d);
    SAFE = { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0, l: parseFloat(cs.paddingLeft) || 0 };
    d.remove();
  }
  let layoutKey = '';
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    readSafe();
    layoutKey = '';
    layout();
  }
  // spazio in alto per scoreboard/modo/pulsanti: misurato dal DOM, il tavolo
  // sta sempre sotto l'HUD e non lo tocca mai
  let hudTopCache = 0, hudTopKey = '';
  function hudTop() {
    if (state === 'menu' || !me) return SAFE.t + 76;
    const key = W + 'x' + H;
    if (key === hudTopKey && hudTopCache) return hudTopCache;
    const r = scoreEl.getBoundingClientRect();
    hudTopKey = key;
    hudTopCache = Math.max(r.bottom, SAFE.t + 70) + 12;
    return hudTopCache;
  }
  function layout() {
    const top = Math.round(hudTop());
    const key = W + 'x' + H + '|' + top;
    if (key === layoutKey) return;
    layoutKey = key;
    const S = SAFE, rot = W > H * 1.05;
    const pad = 14;
    const w = (rot ? TH : TW) + pad * 2, h = (rot ? TW : TH) + pad * 2;
    const x0 = S.l + EDGE, x1 = W - S.r - EDGE, y1 = H - S.b - EDGE;
    const sc = Math.min((x1 - x0) / w, (y1 - top) / h);
    view = { s: sc, rot, side: false,
      x: x0 + (x1 - x0 - w * sc) / 2 + pad * sc,
      y: top + (y1 - top - h * sc) / 2 + pad * sc };
  }
  function toScreen(x, y) {
    return view.rot ? { x: view.x + (TH - y) * view.s, y: view.y + x * view.s } : { x: view.x + x * view.s, y: view.y + y * view.s };
  }
  function toTable(px, py) {
    return view.rot ? { x: (py - view.y) / view.s, y: TH - (px - view.x) / view.s } : { x: (px - view.x) / view.s, y: (py - view.y) / view.s };
  }
  function tableTransform() {
    const s = view.s;
    if (view.rot) ctx.setTransform(0, s * dpr, -s * dpr, 0, (view.x + TH * s) * dpr, view.y * dpr);
    else ctx.setTransform(s * dpr, 0, 0, s * dpr, view.x * dpr, view.y * dpr);
  }

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function disc(x, y, r, c) { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }

  // P1 (in basso) tonda con striscia piena, P2 (in alto) squadrata con striscia a tratti:
  // riconoscibili anche senza colori (accessibilità, punto 11 del template)
  function paddle(x, face, bottom, color) {
    const y = bottom ? face : face - PH;
    const r = bottom ? PH / 2 : 3;
    ctx.fillStyle = COL.shadow; rr(x - PW / 2 + 3, y + 4, PW, PH, r); ctx.fill();
    ctx.fillStyle = color; rr(x - PW / 2, y, PW, PH, r); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    if (bottom) { rr(x - PW / 2 + 10, y + 3, PW - 20, 3, 1.5); ctx.fill(); }
    else for (let i = 0; i < 5; i++) { rr(x - PW / 2 + 10 + i * 19, y + 3, 11, 3, 1.5); ctx.fill(); }
  }

  // la sala del club: parete crema, pavimento in legno in basso
  function scene() {
    const horizon = H * 0.78;
    let gr = ctx.createLinearGradient(0, 0, 0, horizon);
    gr.addColorStop(0, COL.wall); gr.addColorStop(1, COL.bg);
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, horizon);
    ctx.fillStyle = COL.floor; ctx.fillRect(0, horizon, W, H - horizon);
    ctx.strokeStyle = 'rgba(90,60,25,.25)'; ctx.lineWidth = 1;
    for (let i = 1; i < 5; i++) {
      const y = horizon + (H - horizon) * i / 5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(90,60,25,.35)'; ctx.fillRect(0, horizon - 3, W, 3);
    // alone di luce sopra il tavolo
    const glow = ctx.createRadialGradient(W / 2, H * 0.42, 10, W / 2, H * 0.42, Math.max(W, H) * 0.55);
    glow.addColorStop(0, 'rgba(255,244,214,.28)'); glow.addColorStop(1, 'rgba(255,244,214,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  }

  function draw() {
    syncHud();
    layout();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scene();
    tableTransform();
    // cornice e tavolo
    rr(-14, -14, TW + 28, TH + 28, 24); ctx.fillStyle = COL.frame; ctx.fill();
    rr(0, 0, TW, TH, 14); ctx.fillStyle = COL.table; ctx.fill();
    ctx.save(); rr(0, 0, TW, TH, 14); ctx.clip();
    ctx.fillStyle = COL.tableDark; ctx.fillRect(0, 0, TW, TH / 2);
    const sheen = ctx.createLinearGradient(0, 0, TW, TH);
    sheen.addColorStop(0, 'rgba(255,255,255,.10)'); sheen.addColorStop(0.45, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(0,20,50,.12)');
    ctx.fillStyle = sheen; ctx.fillRect(0, 0, TW, TH);
    // righe bianche: bordo, linea centrale (per il doppio), rete
    ctx.strokeStyle = COL.line; ctx.lineWidth = 6;
    rr(5, 5, TW - 10, TH - 10, 10); ctx.stroke();
    ctx.globalAlpha = 0.55; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(TW / 2, 8); ctx.lineTo(TW / 2, TH - 8); ctx.stroke();
    ctx.globalAlpha = 1;
    if (flash > 0) { ctx.fillStyle = 'rgba(255,255,255,' + flash * 0.35 + ')'; ctx.fillRect(0, 0, TW, TH); }
    ctx.restore();
    // rete
    ctx.fillStyle = COL.shadow; ctx.fillRect(-8, TH / 2 - 1, TW + 16, 8);
    ctx.fillStyle = COL.net; ctx.fillRect(-8, TH / 2 - 4, TW + 16, 7);
    ctx.fillStyle = 'rgba(20,40,70,.35)';
    for (let nx = -4; nx < TW + 8; nx += 9) ctx.fillRect(nx, TH / 2 - 4, 2, 7);
    ctx.fillStyle = COL.muted; rr(-13, TH / 2 - 8, 9, 15, 3); ctx.fill(); rr(TW + 4, TH / 2 - 8, 9, 15, 3); ctx.fill();

    if (me) {
      for (const q of sparks) { ctx.globalAlpha = Math.max(0, q.life / q.max); disc(q.x, q.y, q.r, q.c); }
      ctx.globalAlpha = 1;
      const guest = net && !net.host;
      const b = guest ? net.view.ball : ball;
      const serving = guest ? net.view.serve : serveT > 0;
      // dopo un punto la palla esce dal tavolo: la si vede solo dentro la cornice
      ctx.save(); rr(-14, -14, TW + 28, TH + 28, 24); ctx.clip();
      if (!serving || REDUCED || Math.sin(time * 16) > -0.3) {
        disc(b.x + 3, b.y + 5, BR, COL.shadow);
        disc(b.x, b.y, BR, COL.ball);
        ctx.strokeStyle = COL.ballRing; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(b.x, b.y, BR - 1, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
      paddle(me.x, ME_FACE, true, COL.p1);
      paddle(guest ? net.view.op.x : op.x, OP_FACE, false, COL.p2);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (state !== 'menu' && me) hud();
  }

  function names() {
    if (mode === 'cpu') return ['You', LEVELS[level] + ' CPU'];
    if (mode === 'online') return ['You', 'Rival'];
    return ['Player 1', 'Player 2'];
  }
  function hud() {
    // numeri grandi e tenui su ogni metà del tavolo (il punteggio vero è
    // nello scoreboard DOM in alto al centro)
    const sc = net && !net.host ? net.view.score : score;
    const a = toScreen(TW / 2, TH * 0.75), b = toScreen(TW / 2, TH * 0.25);
    ctx.font = '900 ' + Math.round(view.s * 150) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.fillText(String(sc[0]), a.x, a.y); ctx.fillText(String(sc[1]), b.x, b.y);
  }

  // HUD nel DOM: modalità alto-sinistra, punteggio grande alto-centro,
  // ping mini basso-sinistra solo online. Niente pillole, niente chip.
  let hudCache = '';
  function syncHud() {
    const inGame = state !== 'menu' && !!me;
    hudMode.classList.toggle('hidden', !inGame);
    scoreEl.classList.toggle('hidden', !inGame);
    btnPause.classList.toggle('hidden', !inGame);
    const ping = inGame && mode === 'online' && net && net.rtt;
    pingEl.classList.toggle('hidden', !ping);
    if (ping) {
      const ms = Math.round(net.rtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 100 ? '' : ms <= 200 ? 'warn' : 'bad';
    }
    if (!inGame) { hudCache = ''; return; }
    const nm = names();
    const sc = net && !net.host ? net.view.score : score;
    const serving = net && !net.host ? net.view.serve : serveT > 0;
    const modeName = mode === 'cpu' ? 'vs Computer' : mode === 'duo' ? '2 Players' : 'Online';
    const modeSub = mode === 'cpu' ? LEVELS[level] + ' · drag to slide your paddle'
      : mode === 'duo' ? 'Teal vs Coral · a finger per end'
      : (net && net.direct ? 'Direct link · drag to slide' : 'Drag to slide your paddle');
    const note = state === 'over' ? 'Match over'
      : serving ? '● serve' : rally > 2 ? 'Rally ' + rally : '';
    const key = [modeName, modeSub, nm[0], nm[1], sc[0], sc[1], note].join('|');
    if (key === hudCache) return;
    hudCache = key;
    hudModeName.textContent = modeName;
    hudModeSub.textContent = modeSub;
    sbNameL.textContent = nm[0];
    sbNameR.textContent = nm[1];
    sbScoreL.textContent = sc[0];
    sbScoreR.textContent = sc[1];
    sbNote.textContent = note;
  }

  function spark(x, y, c, n) {
    if (REDUCED) return;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 220;
      sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 2 + Math.random() * 2.5, c, life: 0.45, max: 0.45 });
    }
  }

  // ── loop ──────────────────────────────────────────
  // Comandi applicati una volta per fotogramma (racchetta subito sul puntatore), fisica a
  // passo fisso con accumulatore, invio di rete col ritmo di pewplay-net.js (non legato agli fps).
  let last = performance.now(), acc = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    time += dt;
    if (state === 'playing' || (mode === 'online' && net && state !== 'menu')) {
      applyControls(dt);
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 8) { physics(STEP); acc -= STEP; n++; }
      if (n >= 8) acc = 0;
    } else acc = 0;
    if (link) {
      link.frame(dt);
      const st = link.stats();
      if (net) { net.rtt = st.rtt; net.direct = st.direct; }
    }
    if (mode === 'online' && net) watchdog();
    for (const q of sparks) { q.life -= dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 0.95; q.vy *= 0.95; }
    sparks = sparks.filter(q => q.life > 0);
    flash = Math.max(0, flash - dt * 1.8);
    draw();
    requestAnimationFrame(frame);
  }

  // asse della tastiera lungo la larghezza del tavolo (x): in verticale ← →, coricato ↑ ↓
  function keyAxis(less, more, lessRot, moreRot) {
    const a = view.rot ? (keys[moreRot] ? 1 : 0) - (keys[lessRot] ? 1 : 0) : (keys[more] ? 1 : 0) - (keys[less] ? 1 : 0);
    return a;
  }
  const KEY_SPEED = 720;
  // Comandi, una volta per fotogramma: la racchetta è sul puntatore (o sul tasto) subito,
  // prima della fisica e del disegno dello stesso fotogramma.
  function applyControls(dt) {
    const k1 = keyAxis('ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown') || (mode !== 'duo' ? keyAxis('KeyA', 'KeyD', 'KeyW', 'KeyS') : 0);
    if (k1) me.tx = me.x + k1 * KEY_SPEED * dt;
    if (mode === 'duo') {
      // il giocatore 2 guarda il tavolo dall'altra parte: in verticale A/D sono girati per lui, ma
      // seguono lo schermo (come le frecce) così chi usa la tastiera non si confonde
      const k2 = keyAxis('KeyA', 'KeyD', 'KeyW', 'KeyS');
      if (k2) op.tx = op.x + k2 * KEY_SPEED * dt;
    } else if (mode === 'cpu') ai(dt);          // l'AI si muove a velocità limitata (livello)
    else if (net && net.host && net.peer) {
      // racchetta dell'ospite: ultima posizione ricevuta + velocità × età vera (tetto 100 ms),
      // nessuna interpolazione a costante fissa sopra
      op.tx = clamp(link.extrapolate(net.peer.x, net.peer.v, net.peer.age + (performance.now() - net.peer.at), 100), PW / 2, TW - PW / 2);
    }
    snapPaddle(me, dt);
    snapPaddle(op, dt);
    if (mode === 'online' && net && !net.host && net.peer) {
      const v = net.view;
      v.op.x = clamp(link.extrapolate(net.peer.x, net.peer.v, net.peer.age + (performance.now() - net.peer.at), 100), PW / 2, TW - PW / 2);
    }
  }

  // Fisica a passo fisso (STEP). L'host è l'unico arbitro di palla e punteggio; l'ospite
  // prevede la palla in locale (guestPhysics) e decide i propri colpi.
  function physics(dt) {
    if (mode === 'online' && net && !net.host) { guestPhysics(dt); return; }
    if (state === 'over' || state === 'paused' && mode !== 'online') return;
    if (mode === 'online' && net && net.waiting) return;
    if (mode === 'online' && net && net.pending !== null) {
      // punto sul lato dell'ospite in attesa: un suo colpo appena arrivato può ancora salvarlo
      net.pending -= dt;
      if (net.pending <= 0) { net.pending = null; scored(0); }
      return;
    }
    const who = step(dt);
    if (who === 0 && mode === 'online') { net.pending = 0.25; ball.vx = 0; ball.vy = 0; }
    else if (who >= 0) scored(who);
  }

  // ── online ───────────────────────────────────────
  // L'host calcola palla e punteggio nelle sue coordinate (host = in basso). L'ospite vede il
  // tavolo girato, manda la sua racchetta e i suoi colpi, e prevede la palla in locale.
  // Trasporto, numeri n, orari t, età vera, ping e sonde: multiplayer/pewplay-net.js.
  const R = v => Math.round(v * 10) / 10;
  function startOnline(r) {
    room = r;
    mode = 'online';
    newMatch();
    net = {
      host: r.isHost, againMe: false, againPeer: false,
      last: null, peer: null, target: null,
      view: { ball: { x: TW / 2, y: TH / 2, vx: 0, vy: 0 }, op: { x: TW / 2 }, score: [0, 0], serve: true },
      prevVy: 0, prevScore: [0, 0], ended: false,
      pending: null, localT: null, lastHit: 0, ballInit: false,
      waiting: false, prevState: null, resumeOver: null, rtt: 0, direct: !!r.direct,
    };
    if (net.host) r.markPlaying();
    link = window.PewPlayNet.create(r, {
      // host: palla, sua racchetta (posizione+velocità), punteggio, servizio, fine
      // ospite: sua racchetta nelle coordinate dell'host (posizione+velocità)
      getState: () => net.host
        ? { p: [R(ball.x), R(ball.y), R(ball.vx), R(ball.vy)], h: [R(me.x), R(me.vx)], s: [score[0], score[1]], sv: serveT > 0 ? 1 : 0, o: state === 'over' ? (score[0] >= WIN ? 0 : 1) : -1 }
        : { x: R(TW - me.x), v: R(-me.vx) },
      onState: (d, age) => { heard(); if (net.host) hostState(d, age); else guestState(d, age); },
      onEvent: (type, d, age) => {
        heard();
        if (type === 'hit' && net.host) onGuestHit(d, age);
        else if (type === 'again') { net.againPeer = true; checkRematch(); }
      },
    });
    // Sonde per tools/mp-test/lag-test.cjs (coordinate dell'host, uguali sui due schermi).
    // meScreen: la racchetta si muove su un asse solo, la sonda misura quell'asse sullo schermo.
    link.probe('ball', () => (net && !net.host) ? [TW - net.view.ball.x, TH - net.view.ball.y] : [ball.x, ball.y]);
    link.probe('p0', () => (net && !net.host) ? [TW - net.view.op.x, TH - PY] : [me.x, TH - PY]);
    link.probe('p1', () => (net && !net.host) ? [TW - me.x, PY] : [op.x, PY]);
    link.probe('meScreen', () => { const s = toScreen(me.x, ME_FACE); return view.rot ? [ptr.x, s.y] : [s.x, ptr.y]; });
    ptr.x = W / 2; ptr.y = H / 2;
    r.on('player-left', () => leftAlone('Your rival left the match.'));
    r.on('closed', ev => { if (ev && ev.reason !== 'left') leftAlone('The match was closed.'); });
    state = 'playing';
    hideOverlay();
  }
  function hostState(d, age) {
    if (!d || typeof d.x !== 'number') return;
    net.peer = { x: clamp(d.x, PW / 2, TW - PW / 2), v: typeof d.v === 'number' ? clamp(d.v, -2600, 2600) : 0, age, at: performance.now() };
  }
  // colpo dell'ospite (già nelle coordinate dell'host, deciso da lui nel fotogramma del contatto):
  // lo applico riportando la palla avanti dell'età vera del messaggio, con la stessa fisica
  function onGuestHit(d, age) {
    if (!net || !net.host || !d || state === 'over' || serveT > 0) return;
    if (![d.x, d.y, d.vx, d.vy].every(Number.isFinite) || d.vy <= 0) return;
    if (Math.abs(ball.x - d.x) >= 300 || d.y < OP_FACE - 40 || d.y > TH / 2 + 40) return;
    const sp = Math.hypot(d.vx, d.vy), k = sp > MAX_SPEED ? MAX_SPEED / sp : 1;
    const q = advanceBall({ x: clamp(d.x, BR, TW - BR), y: clamp(d.y, OP_FACE, TH / 2), vx: d.vx * k, vy: d.vy * k }, Math.min(age, 250) / 1000);
    ball.x = q.x; ball.y = clamp(q.y, OP_FACE, TH - BR); ball.vx = q.vx; ball.vy = q.vy;
    net.pending = null;
    rally++;
    sfx.hit(sp);
  }
  function guestState(s, age) {
    if (!s || !s.p || !s.h || !s.s) return;
    net.last = s;
    net.peer = { x: TW - s.h[0], v: -(s.h[1] || 0), age, at: performance.now() };
    // palla dell'host portata avanti dell'età vera del messaggio, con la stessa fisica (bordi)
    net.target = advanceBall({ x: TW - s.p[0], y: TH - s.p[1], vx: -s.p[2], vy: -s.p[3] }, s.sv ? 0 : age / 1000);
    const sc = [s.s[1], s.s[0]];
    if (sc[0] !== net.prevScore[0] || sc[1] !== net.prevScore[1]) {
      const restart = sc[0] + sc[1] < net.prevScore[0] + net.prevScore[1];
      if (!restart) { flash = REDUCED ? 0 : 1; sfx.point(sc[0] > net.prevScore[0]); }
      net.prevScore = sc;
      net.localT = null;
    }
    const vy = -s.p[3];
    // colpo dell'host: la palla cambia verso e viene verso di me
    if (vy > 0 && net.prevVy < 0 && !s.sv && performance.now() - net.lastHit > 250) sfx.hit(Math.hypot(s.p[2], s.p[3]));
    net.prevVy = vy;
    net.view.score = sc;
    net.view.serve = !!s.sv;
    if (s.o >= 0 && !net.ended) { net.ended = true; finish(s.o === 1 ? 0 : 1); }
    if (s.o < 0 && net.ended) {
      net.ended = false; net.againMe = false; net.againPeer = false;
      state = 'playing'; hideOverlay();
    }
  }
  // muove la palla senza racchette (solo i bordi): previsione locale, stessa fisica dell'host
  function advanceBall(p, t) {
    const q = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
    let left = t;
    while (left > 1e-4) {
      const h = Math.min(STEP, left); left -= h;
      q.x += q.vx * h; q.y += q.vy * h;
      if (q.x < BR) { q.x = BR; q.vx = Math.abs(q.vx); }
      if (q.x > TW - BR) { q.x = TW - BR; q.vx = -Math.abs(q.vx); }
    }
    return q;
  }
  function advanceInPlace(b, dt) {
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (b.x < BR) { b.x = BR; b.vx = Math.abs(b.vx); }
    if (b.x > TW - BR) { b.x = TW - BR; b.vx = -Math.abs(b.vx); }
  }
  // Ospite: la palla gira in locale a ogni passo con la stessa fisica dell'host. Quando arriva
  // uno stato lo porto avanti dell'età vera (guestState) e correggo: errore piccolo →
  // net.correct in ~80 ms, errore grande (colpo dell'altro, punto) → salto. Mai inseguimento
  // a costante fissa della posizione ricevuta.
  function guestPhysics(dt) {
    const s = net.last;
    if (!s || net.waiting || state === 'over') return;
    const v = net.view, b = v.ball, tgt = net.target;
    const now = performance.now();
    if (s.sv || !tgt) {
      if (tgt) { b.x = tgt.x; b.y = tgt.y; b.vx = tgt.vx; b.vy = tgt.vy; net.ballInit = true; }
      return;
    }
    advanceInPlace(tgt, dt);
    const prevY = b.y;
    // palla già uscita in alto: l'host ha già segnato e rimesso la palla al centro per il
    // servizio; lo anticipo in locale invece di farla volare fuori in attesa dello stato
    if (b.y < -BR * 2 && tgt.vy < 0 && net.localT === null) { b.x = TW / 2; b.y = TH / 2; b.vx = 0; b.vy = 0; return; }
    // palla uscita in basso senza mio colpo: l'host la tiene ferma in attesa (pending) prima
    // di segnare; la congelo dove è uscita, lo stato col servizio la rimetterà al centro
    if (b.y > TH + BR * 2 && net.localT === null) { b.vx = 0; b.vy = 0; return; }
    if (!net.ballInit) { b.x = tgt.x; b.y = tgt.y; b.vx = tgt.vx; b.vy = tgt.vy; net.ballInit = true; }
    else {
      advanceInPlace(b, dt);
      if (net.localT !== null) {
        // mio colpo previsto in locale: aspetto che l'host lo confermi (palla che torna indietro
        // vicino alla mia previsione) prima di correggere verso il suo stato
        net.localT += dt;
        const confirmed = net.localT > 0.08 && tgt.vy < 0 && Math.hypot(tgt.x - b.x, tgt.y - b.y) < 90;
        if (confirmed || net.localT > 0.45) net.localT = null;
      }
      if (net.localT === null) {
        const err = Math.hypot(tgt.x - b.x, tgt.y - b.y);
        if (err > 90) { b.x = tgt.x; b.y = tgt.y; b.vx = tgt.vx; b.vy = tgt.vy; }
        else {
          link.correct(b, tgt, dt, 80, 90);
          const k = 1 - Math.exp(-dt * 1000 / 80);
          b.vx += (tgt.vx - b.vx) * k; b.vy += (tgt.vy - b.vy) * k;
        }
      }
    }
    // il mio colpo: lo calcolo qui nel passo del contatto, cambio subito la palla locale e lo
    // mando all'host come evento affidabile con n e t (pewplay-net.js)
    if (state === 'playing' && net.localT === null && now - net.lastHit > 160 && tgt.vy > 0 && tgt.y <= ME_FACE + PH) {
      if (hitsPaddle(b, prevY, me, ME_FACE, true) || (b.vy > 0 && Math.abs(b.x - me.x) <= PW / 2 + BR && b.y + BR >= ME_FACE && b.y - BR <= ME_FACE + PH)) {
        b.y = ME_FACE - BR;
        bounce(b, me, -1);
        net.localT = 0;
        net.lastHit = now;
        sfx.hit(Math.hypot(b.vx, b.vy));
        spark(b.x, b.y, COL.p1, 6);
        link.event('hit', { x: R(TW - b.x), y: R(TH - b.y), vx: R(-b.vx), vy: R(-b.vy) });
      }
    }
  }
  function requestRematch() {
    if (!link || !net) return;
    net.againMe = true;
    link.event('again', {});
    checkRematch();
  }
  function checkRematch() {
    if (!net || !net.host || !net.againMe || !net.againPeer) return;
    net.againMe = false; net.againPeer = false;
    newMatch();
    net.pending = null; net.peer = null;
    state = 'playing';
    hideOverlay();
  }
  // ── l'avversario non risponde più ──
  const WAIT_AFTER = 4000, GIVE_UP_AFTER = 15000;
  function heard() {
    if (!net || !net.waiting) return;
    net.waiting = false;
    if (net.prevState === 'over') { if (net.resumeOver) net.resumeOver(); }
    else if (net.prevState === 'paused') { state = 'playing'; pause(); }
    else { state = 'playing'; hideOverlay(); }
  }
  function watchdog() {
    if (!link) return;
    const silent = link.silence();
    if (silent > GIVE_UP_AFTER) { leftAlone('Your rival lost the connection or closed the game.'); return; }
    if (silent > WAIT_AFTER && !net.waiting) {
      net.waiting = true;
      net.prevState = state;
      const wasOver = state === 'over';
      const title = ovTitle.textContent, text = ovText.textContent, oa = ovActions, p1 = ovPrimary.textContent, p2 = ovSecondary.textContent;
      net.resumeOver = wasOver ? () => showActions(title, text, p1, oa.primary, p2, oa.secondary) : null;
      if (!wasOver) state = 'paused';
      showActions('Connection', 'Waiting for your rival…\nThe match ends if they do not come back.', 'Leave match', () => { leaveOnline(); openMenu(); }, null, null);
    }
  }
  function leftAlone(msg) {
    if (!net) return;
    leaveOnline();
    state = 'over';
    mode = 'cpu';
    showActions('Match over', msg, 'Main menu', openMenu, null, null);
  }
  function leaveOnline() {
    const r = room;
    if (link) link.destroy();
    link = null; net = null; room = null;
    if (r) r.leave().catch(() => {});
  }

  // ── flow & overlays ──────────────────────────────
  function startLocal(m, lv) {
    leaveOnline();
    mode = m;
    if (lv !== undefined) { level = lv; store.set('level', lv); }
    newMatch();
    state = 'playing';
    hideOverlay();
  }
  function finish(who) {
    state = 'over';
    let title, text = net && !net.host ? net.view.score.join(' – ') : score[0] + ' – ' + score[1];
    if (mode === 'cpu') {
      const st = store.get('stats-' + level, { w: 0, l: 0 });
      if (who === 0) st.w++; else st.l++;
      store.set('stats-' + level, st);
      title = who === 0 ? 'You win!' : 'The computer wins';
      text += '\n' + LEVELS[level] + ': ' + wl(st);
    } else if (mode === 'duo') title = 'Player ' + (who === 0 ? '1' : '2') + ' wins!';
    else title = who === 0 ? 'You win!' : 'Your rival wins';
    if (who === 0 || mode === 'duo') sfx.win(); else sfx.lose();
    if (mode === 'online') {
      showActions(title, text, 'Rematch', () => {
        if (!room) return;
        requestRematch();
        ovText.textContent = 'Waiting for your rival…';
      }, 'Leave', () => { leaveOnline(); openMenu(); });
    } else {
      showActions(title, text, 'Play again', () => startLocal(mode), 'Main menu', openMenu);
    }
  }
  function wl(st) { return st.w + (st.w === 1 ? ' win' : ' wins') + ' · ' + st.l + (st.l === 1 ? ' loss' : ' losses'); }
  function recordText() {
    const st = store.get('stats-' + level, { w: 0, l: 0 });
    return st.w + st.l ? LEVELS[level] + ' record: ' + wl(st) : '';
  }
  function openMenu() {
    leaveOnline();
    state = 'menu';
    if (!me) newMatch();
    overlay.classList.add('hidden');
    startEl.classList.remove('hidden');
    startEl.scrollTop = 0;
    paintLevel();
    recordEl.textContent = recordText();
  }
  function showActions(title, text, primary, onPrimary, secondary, onSecondary) {
    ovTitle.textContent = title;
    ovText.textContent = text;
    ovPrimary.textContent = primary;
    ovSecondary.textContent = secondary || '';
    ovSecondary.classList.toggle('hidden', !secondary);
    ovActions = { primary: onPrimary, secondary: onSecondary };
    overlay.classList.remove('hidden');
  }
  function hideOverlay() { overlay.classList.add('hidden'); startEl.classList.add('hidden'); }
  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    keys = {};
    if (mode === 'online') {
      showActions('Online match', 'The match keeps running while this is open.', 'Back to the table', resume, 'Leave match', () => { leaveOnline(); openMenu(); });
    } else {
      showActions('Paused', score[0] + ' – ' + score[1], 'Resume', resume, 'Main menu', openMenu);
    }
  }
  function resume() {
    if (state !== 'paused') return;
    state = 'playing';
    last = performance.now(); acc = 0;
    hideOverlay();
  }
  function setSound(on) {
    soundOn = on; store.set('sound', on);
    btnSound.setAttribute('aria-pressed', String(on));
    btnSound.setAttribute('aria-label', on ? 'Sound on' : 'Sound off');
  }

  // ── input ─────────────────────────────────────────
  // ogni dito muove la racchetta della sua metà del tavolo (in 2 giocatori), altrimenti la mia
  canvas.addEventListener('pointerdown', e => {
    audio();
    ptr.x = e.clientX; ptr.y = e.clientY;
    if (state !== 'playing') return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const t = toTable(e.clientX, e.clientY);
    const who = mode === 'duo' && t.y < TH / 2 ? op : me;
    touches.set(e.pointerId, who);
    who.tx = t.x;
  });
  canvas.addEventListener('pointermove', e => {
    // ultima posizione del puntatore, anche con gli eventi raggruppati del browser (coalesced):
    // è quella che la racchetta raggiunge nel fotogramma in cui si disegna
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    const lastEv = evs && evs.length ? evs[evs.length - 1] : e;
    ptr.x = lastEv.clientX; ptr.y = lastEv.clientY;
    if (state !== 'playing') return;
    const t = toTable(lastEv.clientX, lastEv.clientY);
    let who = touches.get(e.pointerId);
    if (!who && e.pointerType === 'mouse') who = me;
    if (who) who.tx = t.x;
  });
  window.addEventListener('pointermove', e => { ptr.x = e.clientX; ptr.y = e.clientY; });
  const up = e => { if (touches) touches.delete(e.pointerId); };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  document.addEventListener('keydown', e => {
    if (document.querySelector('.ppl')) return; // lobby online aperta
    const onButton = e.target && e.target.tagName === 'BUTTON';
    if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
      if (e.code === 'Escape' && fsElement()) return; // Esc esce dal fullscreen, niente pausa
      e.preventDefault();
      if (state === 'playing') pause(); else if (state === 'paused') resume();
      return;
    }
    if (!startEl.classList.contains('hidden')) return; // schermata iniziale: tastiera ai pulsanti
    if (!overlay.classList.contains('hidden')) {
      if ((e.code === 'Enter' || e.code === 'Space') && !onButton) { e.preventDefault(); ovActions.primary && ovActions.primary(); }
      return;
    }
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    if (onButton) e.target.blur();
    keys[e.code] = true;
  });
  document.addEventListener('keyup', e => { keys[e.code] = false; });

  function press(btn, fn) { btn.addEventListener('click', e => { audio(); sfx.click(); btn.blur(); fn(e); }); }
  segBtns.forEach(b => press(b, () => { level = Number(b.dataset.level); store.set('level', level); paintLevel(); recordEl.textContent = recordText(); }));
  press($('btn-cpu'), () => startLocal('cpu', level));
  press($('btn-duo'), () => startLocal('duo'));
  press($('btn-online'), () => {
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: TITLE, onReady: startOnline, onCancel: openMenu });
  });
  press(ovPrimary, () => ovActions.primary && ovActions.primary());
  press(ovSecondary, () => ovActions.secondary && ovActions.secondary());
  // ── fullscreen: pulsante rosso dentro il gioco, anche in menu ──
  // Safari iPhone non ha il fullscreen degli elementi: pulsante nascosto.
  // Se la richiesta viene rifiutata (iframe senza allowfullscreen) si nasconde.
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    const el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  press(btnFs, () => {
    try {
      let pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        const el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(() => btnFs.classList.add('hidden'));
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  press(btnPause, () => { if (state === 'playing') pause(); else if (state === 'paused') resume(); });
  press(btnSound, () => setSound(!soundOn));
  for (const b of [btnPause, btnSound, btnFs]) b.addEventListener('pointerdown', e => e.stopPropagation());

  // online: chi resta via troppo a lungo esce dalla partita, così l'altro non resta bloccato
  let awayTimer = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pause();
      if (room) awayTimer = setTimeout(() => {
        if (document.hidden && room) { leaveOnline(); state = 'over'; mode = 'cpu'; showActions('Match over', 'You were away too long and left the online match.', 'Main menu', openMenu, null, null); }
      }, GIVE_UP_AFTER);
    } else clearTimeout(awayTimer);
  });
  window.addEventListener('pagehide', () => leaveOnline());
  window.addEventListener('resize', resize);

  // ── start ─────────────────────────────────────────
  setSound(soundOn);
  resize();
  newMatch();
  openMenu();
  requestAnimationFrame(t => { last = t; frame(t); });
})();
