// Ping Pong Multiplayer — PewPlay
// Table 500×800 seen from above (turned sideways on wide screens). Against the computer,
// two players on one screen (multi-touch / two keyboards) or online with the PewPlay module.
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
  const NET_HZ = 30;            // aggiornamenti al secondo via Firebase
  const NET_HZ_DIRECT = 60;     // con il collegamento diretto tra i due giocatori
  const ME_FACE = TH - PY - PH / 2, OP_FACE = PY + PH / 2;

  const COL = {
    p1: '#14a39a', p2: '#ef5b3a', ball: '#ffffff', ballRing: '#c9d6ea', line: '#ffffff',
  };
  // colori che cambiano con il tema del sito (chiaro / scuro)
  const THEMES = {
    dark: { bg: '#0a0a0f', frame: '#1c1c27', table: '#245a96', tableDark: '#1f4f85', net: '#e9eef7', text: '#f2f2f7', muted: '#a1a1b3', shadow: 'rgba(0,0,0,.35)' },
    light: { bg: '#f7f7fa', frame: '#dedde6', table: '#2f6fb3', tableDark: '#2a64a2', net: '#ffffff', text: '#161622', muted: '#5f5f73', shadow: 'rgba(20,20,60,.22)' },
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
  const btnPause = $('btn-pause'), btnSound = $('btn-sound');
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
  let room = null, net = null;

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
  function movePaddle(p, dt, direct) {
    const tx = clamp(p.tx, PW / 2, TW - PW / 2);
    const k = direct ? 1 : Math.min(1, dt * 30);
    const nx = p.x + (tx - p.x) * k;
    p.vx = (nx - p.x) / dt;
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
    if (mode === 'cpu') ai(dt);
    movePaddle(me, dt, false); movePaddle(op, dt, mode === 'cpu');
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
    flash = 1;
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
  function hudLines() {
    const nm = names();
    ctx.font = '800 15px system-ui, sans-serif';
    const a = ctx.measureText(nm[0] + '  0').width, b = ctx.measureText(nm[1] + '  0').width;
    ctx.font = '700 12px system-ui, sans-serif';
    return { a, b, ping: mode === 'online' ? ctx.measureText('Ping 999 ms · direct').width : 0 };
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
  // sotto la barra in alto, oppure (in orizzontale) a tutta altezza con punteggi e pulsanti ai lati:
  // tiene la disposizione con il tavolo più grande
  function layout() {
    const key = W + 'x' + H + '|' + mode + '|' + level;
    if (key === layoutKey) return;
    layoutKey = key;
    const S = SAFE, rot = W > H * 1.05;
    const pad = 14;
    const w = (rot ? TH : TW) + pad * 2, h = (rot ? TW : TH) + pad * 2;
    const L = hudLines();
    const fit = (x0, y0, x1, y1) => {
      const s = Math.min((x1 - x0) / w, (y1 - y0) / h);
      return { s, rot, x: x0 + (x1 - x0 - w * s) / 2 + pad * s, y: y0 + (y1 - y0 - h * s) / 2 + pad * s, side: false };
    };
    const bottom = H - S.b - EDGE, left = S.l + EDGE, right = W - S.r - EDGE;
    let best = fit(left, S.t + HEAD_Y + BTN_H + 8, right, bottom);
    if (rot) {
      const sideL = S.l + HEAD_X + Math.max(L.a, L.b) + 14, sideR = S.r + HEAD_X + Math.max(BTN_W, L.ping) + 14;
      const side = Math.max(sideL, sideR);
      const b = fit(side, S.t + EDGE, W - side, bottom);
      if (b.s > best.s * 1.02) { b.side = true; best = b; }
    }
    view = best;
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

  function paddle(x, face, bottom, color) {
    const y = bottom ? face : face - PH;
    ctx.fillStyle = COL.shadow; rr(x - PW / 2 + 3, y + 4, PW, PH, PH / 2); ctx.fill();
    ctx.fillStyle = color; rr(x - PW / 2, y, PW, PH, PH / 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.35)'; rr(x - PW / 2 + 10, y + 3, PW - 20, 3, 1.5); ctx.fill();
  }

  function draw() {
    layout();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, W, H);
    tableTransform();
    // cornice e tavolo
    rr(-14, -14, TW + 28, TH + 28, 24); ctx.fillStyle = COL.frame; ctx.fill();
    rr(0, 0, TW, TH, 14); ctx.fillStyle = COL.table; ctx.fill();
    ctx.save(); rr(0, 0, TW, TH, 14); ctx.clip();
    ctx.fillStyle = COL.tableDark; ctx.fillRect(0, 0, TW, TH / 2);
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
    ctx.fillStyle = COL.muted; rr(-13, TH / 2 - 8, 9, 15, 3); ctx.fill(); rr(TW + 4, TH / 2 - 8, 9, 15, 3); ctx.fill();

    if (me) {
      for (const q of sparks) { ctx.globalAlpha = Math.max(0, q.life / q.max); disc(q.x, q.y, q.r, q.c); }
      ctx.globalAlpha = 1;
      const guest = net && !net.host;
      const b = guest ? net.view.ball : ball;
      const serving = guest ? net.view.serve : serveT > 0;
      // dopo un punto la palla esce dal tavolo: la si vede solo dentro la cornice
      ctx.save(); rr(-14, -14, TW + 28, TH + 28, 24); ctx.clip();
      if (!serving || Math.sin(time * 16) > -0.3) {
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
    const nm = names();
    const sc = net && !net.host ? net.view.score : score;
    // numeri grandi e tenui su ogni metà del tavolo
    const a = toScreen(TW / 2, TH * 0.75), b = toScreen(TW / 2, TH * 0.25);
    ctx.font = '900 ' + Math.round(view.s * 150) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.fillText(String(sc[0]), a.x, a.y); ctx.fillText(String(sc[1]), b.x, b.y);
    const hx = SAFE.l + HEAD_X, cy = SAFE.t + HEAD_Y + BTN_H / 2;
    const t1 = nm[0] + '  ' + sc[0];
    ctx.font = '800 15px system-ui, sans-serif';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const c1 = COL.bg === '#f7f7fa' ? '#0b7d76' : COL.p1;           // teal più scuro sul fondo chiaro (contrasto)
    const c2 = COL.bg === '#f7f7fa' ? '#c43d1f' : COL.p2;
    let pingX = hx, pingY = cy + 22, pingAlign = 'left';
    if (view.side) {
      ctx.fillStyle = c1; ctx.fillText(t1, hx, cy - 9);
      ctx.fillStyle = c2; ctx.fillText(nm[1] + '  ' + sc[1], hx, cy + 13);
      pingX = W - SAFE.r - HEAD_X; pingY = SAFE.t + HEAD_Y + BTN_H + 16; pingAlign = 'right';
    } else {
      const w1 = ctx.measureText(t1).width, end = W - SAFE.r - HEAD_X - BTN_W - 12;
      let two = sc[1] + '  ' + nm[1];
      if (hx + w1 + 22 + ctx.measureText(two).width > end) two = sc[1] + '  ' + (mode === 'cpu' ? 'CPU' : mode === 'duo' ? 'P2' : nm[1]);
      const y0 = cy - (mode === 'online' ? 7 : 0);
      ctx.fillStyle = c1; ctx.fillText(t1, hx, y0);
      ctx.fillStyle = c2; ctx.fillText(two, hx + w1 + 22, y0);
      pingY = cy + 13;
      const after = hx + w1 + 22 + ctx.measureText(two).width;   // misurato con il carattere del punteggio
      if (mode !== 'online' && end - after > 120) {
        ctx.fillStyle = COL.muted; ctx.font = '700 12px system-ui, sans-serif';
        ctx.fillText('FIRST TO ' + WIN, after + 22, cy);
      }
    }
    ctx.font = '700 12px system-ui, sans-serif'; ctx.textAlign = pingAlign;
    if (mode === 'online' && net && net.rtt) {
      const ms = Math.round(net.rtt);
      const lightBg = COL.bg === '#f7f7fa';    // colori più scuri sul fondo chiaro (contrasto ≥ 4.5:1)
      ctx.fillStyle = ms <= 100 ? (lightBg ? '#17784f' : '#22a06b') : ms <= 200 ? (lightBg ? '#8a6400' : '#d39b00') : (lightBg ? '#c22f35' : '#e5484d');
      ctx.fillText('Ping ' + ms + ' ms' + (net.direct ? ' · direct' : ''), pingX, pingY);
    }
  }

  function spark(x, y, c, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 220;
      sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 2 + Math.random() * 2.5, c, life: 0.45, max: 0.45 });
    }
  }

  // ── loop ──────────────────────────────────────────
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    time += dt;
    if (state === 'playing' || (mode === 'online' && net && state !== 'menu')) update(dt);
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
  function update(dt) {
    const k1 = keyAxis('ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown') || (mode !== 'duo' ? keyAxis('KeyA', 'KeyD', 'KeyW', 'KeyS') : 0);
    if (k1) me.tx = me.x + k1 * KEY_SPEED * dt * 2;
    if (mode === 'duo') {
      // il giocatore 2 guarda il tavolo dall'altra parte: in verticale A/D sono girati per lui, ma
      // seguono lo schermo (come le frecce) così chi usa la tastiera non si confonde
      const k2 = keyAxis('KeyA', 'KeyD', 'KeyW', 'KeyS');
      if (k2) op.tx = op.x + k2 * KEY_SPEED * dt * 2;
    }

    if (mode === 'online' && !net.host) { guestUpdate(dt); return; }
    if (mode === 'online' && (state === 'over' || net.waiting)) { hostSend(dt); return; }
    if (mode === 'online' && net.pending !== null) {
      // punto sul lato dell'ospite in attesa: un suo colpo appena arrivato può ancora salvarlo
      net.pending -= dt;
      movePaddle(me, dt, false); movePaddle(op, dt, false);
      if (net.pending <= 0) { net.pending = null; scored(0); }
      hostSend(dt);
      return;
    }
    const sub = 4;
    for (let i = 0; i < sub; i++) {
      const who = step(dt / sub);
      if (who === 0 && mode === 'online') { net.pending = 0.25; ball.vx = 0; ball.vy = 0; break; }
      if (who >= 0) { scored(who); break; }
      if (state === 'over') break;
    }
    if (mode === 'online') hostSend(dt);
  }

  // ── online ───────────────────────────────────────
  // L'host calcola palla e punteggio nelle sue coordinate (host = in basso). L'ospite vede il tavolo
  // girato, manda la sua racchetta e i suoi colpi, e disegna dove la palla sarà "adesso".
  const R = v => Math.round(v * 10) / 10;
  function startOnline(r) {
    room = r;
    mode = 'online';
    newMatch();
    net = {
      host: r.isHost, acc: 0, seq: 0, again: new Set(),
      last: null, recvAt: 0,
      view: { ball: { x: TW / 2, y: TH / 2 }, op: { x: TW / 2 }, score: [0, 0], serve: true },
      prevVy: 0, prevScore: [0, 0], ended: false, prevBallY: TH / 2,
      pending: null, local: null, lastHit: 0,
      lastSeen: performance.now(), waiting: false, mineSeq: 0,
      sentAt: {}, rtt: 0, peerSeq: 0, target: null, direct: !!r.direct,
    };
    if (net.host) r.markPlaying();
    const onMine = d => {
      if (!net || !net.host || !d) return;
      if (typeof d.n === 'number') { if (d.n <= net.peerSeq) return; net.peerSeq = d.n; }
      if (typeof d.x === 'number') { op.tx = d.x; heard(); }
      if (typeof d.e === 'number') rttSample(d.e);
    };
    // colpo dell'ospite (già nelle coordinate dell'host)
    const onGuestHit = d => {
      if (!net || !net.host || !d || state === 'over' || serveT > 0) return;
      if ([d.x, d.y, d.vx, d.vy].every(Number.isFinite) && Math.abs(ball.x - d.x) < 300 && d.vy > 0) {
        ball.x = clamp(d.x, BR, TW - BR); ball.y = clamp(d.y, OP_FACE, TH / 2);
        const sp = Math.hypot(d.vx, d.vy), k = sp > MAX_SPEED ? MAX_SPEED / sp : 1;
        ball.vx = d.vx * k; ball.vy = d.vy * k;
        net.pending = null;
        rally++;
        sfx.hit(sp);
      }
    };
    r.on('players-data', all => { for (const uid in all) if (uid !== r.uid && all[uid]) onMine(all[uid]); });
    r.on('state', s => { if (net && !net.host && s) guestState(s); });
    r.on('direct-message', m => {
      if (!net || !m) return;
      if (m.k === 's' && !net.host && m.s) guestState(m.s);
      else if (m.k === 'm' && net.host) onMine(m.d);
      else if (m.k === 'hit' && net.host) onGuestHit(m.d);
    });
    r.on('direct', open => { if (net) net.direct = open; });
    r.on('event', e => {
      if (!net) return;
      if (e.type === 'again' && net.host) {
        net.again.add(e.from);
        if (net.again.size >= 2) { net.again.clear(); newMatch(); net.pending = null; state = 'playing'; hideOverlay(); }
      }
      if (e.type === 'hit' && !e.mine) onGuestHit(e.d);
    });
    r.on('player-left', () => leftAlone('Your rival left the match.'));
    r.on('closed', ev => { if (ev && ev.reason !== 'left') leftAlone('The match was closed.'); });
    state = 'playing';
    hideOverlay();
  }
  function hostSend(dt) {
    net.acc += dt;
    if (net.acc < 1 / (net.direct ? NET_HZ_DIRECT : NET_HZ)) return;
    net.acc = 0;
    net.seq++;
    net.sentAt[net.seq % 128] = { n: net.seq, t: performance.now() };
    const st = {
      p: [R(ball.x), R(ball.y), R(ball.vx), R(ball.vy)],
      h: [R(me.x), R(me.vx)],
      e: net.peerSeq,
      s: [score[0], score[1]],
      sv: serveT > 0 ? 1 : 0,
      o: state === 'over' ? (score[0] >= WIN ? 0 : 1) : -1,
      n: net.seq,
    };
    if (!room.sendDirect({ k: 's', s: st })) room.replaceState(st).catch(() => {});
    else if (net.seq % 30 === 0) room.replaceState(st).catch(() => {});   // copia lenta su Firebase, di riserva
  }
  function guestState(s) {
    if (!s.p || !s.h || !s.s) return;
    if (net.last && typeof s.n === 'number' && s.n <= net.last.n && s.n > net.last.n - 1000) return;
    net.last = s; net.recvAt = performance.now();
    heard();
    if (typeof s.e === 'number') rttSample(s.e);
    const lead = Math.min(0.2, (net.rtt || 120) / 2000);
    net.target = advanceBall({ x: TW - s.p[0], y: TH - s.p[1], vx: -s.p[2], vy: -s.p[3] }, s.sv ? 0 : lead);
    const sc = [s.s[1], s.s[0]];
    if (sc[0] !== net.prevScore[0] || sc[1] !== net.prevScore[1]) {
      const restart = sc[0] + sc[1] < net.prevScore[0] + net.prevScore[1];
      if (!restart) { flash = 1; sfx.point(sc[0] > net.prevScore[0]); }
      net.prevScore = sc;
      net.local = null;
    }
    const vy = -s.p[3];
    // colpo dell'host: la palla cambia verso e viene verso di me
    if (vy > 0 && net.prevVy < 0 && !s.sv && performance.now() - net.lastHit > 250) sfx.hit(Math.hypot(s.p[2], s.p[3]));
    net.prevVy = vy;
    net.view.score = sc;
    net.view.serve = !!s.sv;
    if (s.o >= 0 && !net.ended) { net.ended = true; finish(s.o === 1 ? 0 : 1); }
    if (s.o < 0 && net.ended) { net.ended = false; state = 'playing'; hideOverlay(); }
  }
  function rttSample(seq) {
    const rec = net.sentAt[seq % 128];
    if (!rec || rec.n !== seq || rec.used) return;
    rec.used = true;
    const ms = performance.now() - rec.t;
    if (ms > 0 && ms < 3000) net.rtt = net.rtt ? net.rtt * 0.85 + ms * 0.15 : ms;
  }
  // muove la palla senza racchette (solo i bordi): previsione dell'ospite
  function advanceBall(p, t) {
    const q = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
    let left = t;
    while (left > 1e-4) {
      const h = Math.min(1 / 120, left); left -= h;
      q.x += q.vx * h; q.y += q.vy * h;
      if (q.x < BR) { q.x = BR; q.vx = Math.abs(q.vx); }
      if (q.x > TW - BR) { q.x = TW - BR; q.vx = -Math.abs(q.vx); }
    }
    return q;
  }
  function guestUpdate(dt) {
    movePaddle(me, dt, false);
    net.acc += dt;
    if (net.acc >= 1 / (net.direct ? NET_HZ_DIRECT : NET_HZ)) {
      net.acc = 0;
      net.mineSeq++;
      net.sentAt[net.mineSeq % 128] = { n: net.mineSeq, t: performance.now() };
      const mine = { x: R(TW - me.x), n: net.mineSeq, e: net.last ? net.last.n : 0 };
      if (!room.sendDirect({ k: 'm', d: mine }) || net.mineSeq % 30 === 0) room.setMine(mine).catch(() => {});
    }
    const s = net.last;
    if (!s) return;
    const v = net.view;
    const now = performance.now();
    if (net.target && !s.sv) net.target = advanceBall(net.target, dt);
    const tgt = net.target || { x: TW - s.p[0], y: TH - s.p[1], vx: -s.p[2], vy: -s.p[3] };
    const prevY = v.ball.y;
    if (net.local) {
      // previsione locale del mio colpo finché l'host non lo conferma
      const L = net.local;
      L.t += dt;
      L.x += L.vx * dt; L.y += L.vy * dt;
      if (L.x < BR) { L.x = BR; L.vx = Math.abs(L.vx); }
      if (L.x > TW - BR) { L.x = TW - BR; L.vx = -Math.abs(L.vx); }
      const confirmed = L.t > 0.08 && tgt.vy < 0 && Math.hypot(tgt.x - L.x, tgt.y - L.y) < 90;
      if (confirmed || L.t > 0.45) net.local = null;
      v.ball.x = L.x; v.ball.y = L.y;
    } else if (Math.hypot(tgt.x - v.ball.x, tgt.y - v.ball.y) > 90) { v.ball.x = tgt.x; v.ball.y = tgt.y; }
    else { const kc = Math.min(1, dt * 28); v.ball.x += (tgt.x - v.ball.x) * kc; v.ball.y += (tgt.y - v.ball.y) * kc; }
    // il mio colpo: lo calcolo qui, lo mostro subito e lo mando all'host
    if (state === 'playing' && !s.sv && !net.local && now - net.lastHit > 160) {
      const cur = { x: v.ball.x, y: v.ball.y, vx: tgt.vx, vy: tgt.vy };
      if (hitsPaddle(cur, prevY, me, ME_FACE, true) || (cur.vy > 0 && Math.abs(cur.x - me.x) <= PW / 2 + BR && cur.y + BR >= ME_FACE && cur.y - BR <= ME_FACE + PH)) {
        cur.y = ME_FACE - BR;
        bounce(cur, me, -1);
        net.local = { x: cur.x, y: cur.y, vx: cur.vx, vy: cur.vy, t: 0 };
        net.target = { x: cur.x, y: cur.y, vx: cur.vx, vy: cur.vy };
        net.lastHit = now;
        v.ball.x = cur.x; v.ball.y = cur.y;
        sfx.hit(Math.hypot(cur.vx, cur.vy));
        spark(cur.x, cur.y, COL.p1, 6);
        const hit = { x: R(TW - cur.x), y: R(TH - cur.y), vx: R(-cur.vx), vy: R(-cur.vy) };
        if (!room.sendDirect({ k: 'hit', d: hit }, { reliable: true })) room.send('hit', hit).catch(() => {});
      }
    }
    // racchetta dell'host: ultima posizione + velocità per il tempo trascorso
    const age = Math.min(0.15, (now - net.recvAt) / 1000 + (net.rtt || 120) / 2000);
    const hx = TW - (s.h[0] + (s.h[1] || 0) * age);
    v.op.x += (clamp(hx, PW / 2, TW - PW / 2) - v.op.x) * Math.min(1, dt * 30);
  }
  // ── l'avversario non risponde più ──
  const WAIT_AFTER = 4000, GIVE_UP_AFTER = 15000;
  function heard() {
    if (!net) return;
    net.lastSeen = performance.now();
    if (net.waiting) {
      net.waiting = false;
      if (net.prevState === 'over') { if (net.resumeOver) net.resumeOver(); }
      else if (net.prevState === 'paused') { state = 'playing'; pause(); }
      else { state = 'playing'; hideOverlay(); }
    }
  }
  function watchdog() {
    const silent = performance.now() - net.lastSeen;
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
    const r = room;
    net = null; room = null;
    if (r) r.leave().catch(() => {});
    state = 'over';
    mode = 'cpu';
    showActions('Match over', msg, 'Main menu', openMenu, null, null);
  }
  function leaveOnline() {
    const r = room;
    net = null; room = null;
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
        room.send('again', null).catch(() => {});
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
    last = performance.now();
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
    if (state !== 'playing') return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const t = toTable(e.clientX, e.clientY);
    const who = mode === 'duo' && t.y < TH / 2 ? op : me;
    touches.set(e.pointerId, who);
    who.tx = t.x;
  });
  canvas.addEventListener('pointermove', e => {
    if (state !== 'playing') return;
    const t = toTable(e.clientX, e.clientY);
    let who = touches.get(e.pointerId);
    if (!who && e.pointerType === 'mouse') who = me;
    if (who) who.tx = t.x;
  });
  const up = e => { if (touches) touches.delete(e.pointerId); };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  document.addEventListener('keydown', e => {
    if (document.querySelector('.ppl')) return; // lobby online aperta
    const onButton = e.target && e.target.tagName === 'BUTTON';
    if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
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
  press(btnPause, () => { if (state === 'playing') pause(); else if (state === 'paused') resume(); });
  press(btnSound, () => setSound(!soundOn));
  for (const b of [btnPause, btnSound]) b.addEventListener('pointerdown', e => e.stopPropagation());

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
