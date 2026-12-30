'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- Settings (only the language is kept) ---------- */
const KEY = 'brusio-settings';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { /* first use */ }
let lang = saved.lang === 'en' || saved.lang === 'it' ? saved.lang : /^it\b/i.test(navigator.language || '') ? 'it' : 'en';
const tr = (key, ...args) => args.reduce((s, a) => s.replace('{}', () => a), TEXT[lang][key]);
function setLang(next) {
  lang = next;
  try { localStorage.setItem(KEY, JSON.stringify({ lang })); } catch (e) { /* works without saving */ }
  renderMenu(); render();
}

/* ---------- Measuring ---------- */
// Android asks phone makers for a level of 2500 (of 32768) at 90 dB, so full scale is about 112 dB.
const FULL_SCALE_DB = 90 - 20 * Math.log10(2500 / 32768);
const PER_SEC = 8, GRAPH = 30 * PER_SEC, ENOUGH = 3 * PER_SEC;
const SKIP = 5;                                // ignore the tap on the screen and the microphone waking up
const SLOW = 1 - Math.exp(-1 / PER_SEC);       // "Slow" setting of a sound meter: 1 second

let state = 'idle';                            // idle | starting | on | paused
let cmp = null;                                // null | { base, before, on }: the first sound's average and line
let slow = null, skip = 0, silentFor = 0, ticks = 0;
let stats = newStats();
let points = [];
let problem = null;
let ctx = null, node = null, source = null, stream = null, wake = null, run = 0;

function newStats() { return { min: Infinity, max: -Infinity, sum: 0, n: 0 }; }
const average = () => stats.sum / stats.n;
function restart() { stats = newStats(); slow = null; skip = SKIP; }

function onBlock(meanSquare) {
  if (state !== 'on') return;
  silentFor = meanSquare < 1e-13 ? silentFor + 1 : 0;
  if (silentFor === 2 * PER_SEC) { problem = 'silent'; render(); }
  if (silentFor) return;
  if (problem === 'silent') { problem = null; render(); }
  if (skip > 0) { skip--; return; }
  slow = slow === null ? meanSquare : slow + SLOW * (meanSquare - slow);
  const db = Math.max(0, FULL_SCALE_DB + 10 * Math.log10(slow));
  points.push(db);
  if (points.length > GRAPH) points.shift();
  if (!cmp || cmp.on) {
    stats.min = Math.min(stats.min, db);
    stats.max = Math.max(stats.max, db);
    stats.sum += db; stats.n++;                // plain average of the levels: one short bang counts little
  }
  drawGraph();
  if (ticks++ % 4 === 0) renderNumbers();      // twice a second is easier to read
}

async function start() {
  if (state === 'starting' || state === 'on') return;
  const before = state, mine = ++run;
  state = 'starting'; problem = null;
  let got = null;
  try {
    if (!navigator.mediaDevices || !window.AudioWorkletNode) throw { name: 'Unsupported' };
    // Made inside the tap, otherwise the browser keeps it silent.
    if (!ctx) ctx = new AudioContext();
    const woke = ctx.resume();
    got = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    await woke;
    if (!node) {
      await ctx.audioWorklet.addModule('meter.js');
      node = new AudioWorkletNode(ctx, 'meter', { channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = e => onBlock(e.data);
      node.connect(ctx.destination);           // stays silent; keeps the meter running
    }
    if (mine !== run) { got.getTracks().forEach(t => t.stop()); return; }
    stream = got;
    source = ctx.createMediaStreamSource(stream);
    source.connect(node);
    const track = stream.getAudioTracks()[0];
    track.onended = () => { if (stream === got) pause(); };
    if (track.getSettings && track.getSettings().autoGainControl === true) problem = 'agc';
    slow = null; skip = SKIP; silentFor = 0; ticks = 0;
    state = 'on';
    keepAwake();
  } catch (e) {
    if (got) got.getTracks().forEach(t => t.stop());
    if (mine !== run) return;
    state = before;
    problem = e.name === 'NotAllowedError' ? 'denied' : e.name === 'NotFoundError' || e.name === 'NotReadableError' ? 'noMic' : 'unsupported';
  }
  render();
}

function pause() {
  if (state !== 'on') return;
  run++;
  state = 'paused';
  const old = stream; stream = null;
  if (source) { source.disconnect(); source = null; }
  if (old) old.getTracks().forEach(t => t.stop()); // the microphone is really off
  if (ctx) ctx.suspend().catch(() => {});
  if (wake) { wake.release().catch(() => {}); wake = null; }
  problem = null;
  render();
}

async function keepAwake() {
  try {
    const w = await navigator.wakeLock.request('screen');
    if (state === 'on') wake = w; else w.release();
  } catch (e) { /* not available: the screen may dim */ }
}

/* ---------- Comparing ---------- */
function compare() {
  if (stats.n < ENOUGH) { toast(tr('tooSoon')); return; }
  cmp = { base: average(), before: points.slice(-stats.n), on: false };
  render();
}
function startSecond() {
  cmp.on = true;
  points = [];
  restart();
  if (state === 'on') render(); else start();
}
function cancelCompare() { points = cmp.before; cmp = null; render(); }
function stopCompare() { cmp = null; points = []; restart(); render(); }

/* ---------- Screen ---------- */
function show(id, text) { $(id).hidden = !text; if (text) $(id).textContent = text; }

function render() {
  document.documentElement.lang = lang;
  $('menu-btn').setAttribute('aria-label', tr('menu'));
  const begun = state === 'on' || state === 'paused' || points.length > 0 || !!cmp;
  $('intro').hidden = begun;
  $('meter').hidden = !begun;
  $('intro-text').textContent = tr('intro');
  $('intro-mic').textContent = tr('introMic');
  $('approx').textContent = tr('approx');
  for (const k of ['min', 'avg', 'max']) $('l-' + k).textContent = tr(k);
  $('reset').textContent = tr('reset');
  $('reset').hidden = !!cmp;
  $('graph').setAttribute('aria-label', tr('graph'));
  show('problem', problem && tr(problem));
  const left = $('left'), right = $('right');
  left.hidden = !begun;
  left.textContent = cmp && !cmp.on ? tr('cancel') : state === 'on' ? tr('pause') : tr('resume');
  right.textContent = !begun || (cmp && !cmp.on) ? tr('start') : cmp ? tr('stopCompare') : tr('compare');
  renderNumbers();
  drawGraph();
}

function renderNumbers() {
  const db = points.length ? Math.round(points[points.length - 1]) : null;
  $('now').textContent = db === null ? '–' : db;
  $('word').textContent = state === 'paused' ? tr('paused')
    : cmp || db === null ? '' : tr(db < 50 ? 'quiet' : db < 70 ? 'moderate' : 'loud');
  const val = v => stats.n ? Math.round(v) : '–';
  $('s-min').textContent = val(stats.min);
  $('s-avg').textContent = val(average());
  $('s-max').textContent = val(stats.max);

  $('diff').hidden = !cmp;
  if (!cmp) return;
  const base = Math.round(cmp.base);
  let main, sub;
  if (!cmp.on) { main = tr('readyMain', base); sub = tr('readySub'); }
  else if (stats.n < ENOUGH) { main = tr('measuring'); sub = tr('readyMain', base); }
  else {
    const now = Math.round(average()), d = now - base;
    main = Math.abs(d) < 3 ? tr('same') : tr(d > 0 ? 'louder' : 'quieter', Math.abs(d));
    sub = tr('diffSub', now, base);
  }
  $('diff-main').textContent = main;
  $('diff-sub').textContent = sub;
}

function drawGraph() {
  const cv = $('graph'), w = cv.clientWidth, h = cv.clientHeight;
  if (!w) return;
  const ratio = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * ratio) || cv.height !== Math.round(h * ratio)) {
    cv.width = Math.round(w * ratio); cv.height = Math.round(h * ratio);
  }
  const g = cv.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  const now = cmp && !cmp.on ? [] : points;    // while getting ready, only the first sound is drawn
  const all = cmp ? now.concat(cmp.before) : now;
  let lo = Math.min(40, Math.floor(Math.min(...all, 99) / 20) * 20);
  let hi = Math.max(80, Math.ceil(Math.max(...all, 0) / 20) * 20);
  const L = 30, T = 8, B = h - 22, R = w - 6;
  // Normally the line ends at the right edge; when comparing, both lines start from the left.
  const step = (R - L) / (GRAPH - 1);
  const X = (i, len) => cmp ? L + i * step : R - (len - 1 - i) * step;
  const Y = v => B - (v - lo) * (B - T) / (hi - lo);
  g.font = '12px "Segoe UI", Roboto, Arial, sans-serif';
  g.lineWidth = 1; g.strokeStyle = '#E2DCCF'; g.fillStyle = '#625E70';
  g.textBaseline = 'middle';
  const every = Y(lo) - Y(lo + 10) < 16 ? 20 : 10; // a line every 10 dB; fewer numbers when they'd touch
  for (let v = lo; v <= hi; v += 10) {
    g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke();
    if (v % every === 0) g.fillText(v, 0, Y(v));
  }
  g.textBaseline = 'alphabetic';
  g.fillText(cmp ? '0 s' : tr('ago'), L, h - 3);
  g.textAlign = 'right'; g.fillText(cmp ? '30 s' : tr('nowLabel'), R, h - 3); g.textAlign = 'left';
  const line = (list, color, width) => {
    g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round';
    g.beginPath();
    list.forEach((v, i) => i ? g.lineTo(X(i, list.length), Y(v)) : g.moveTo(X(i, list.length), Y(v)));
    g.stroke();
  };
  if (cmp) {
    line(cmp.before, '#BA7517', 2);
    // Key in the middle, under the graph
    const keys = [[tr('before'), '#BA7517', '#854F0B'], [tr('nowLabel'), '#7F77DD', '#3C3489']];
    let x = (L + R - keys.reduce((sum, k) => sum + 22 + g.measureText(k[0]).width, 16)) / 2;
    for (const [word, color, ink] of keys) {
      g.strokeStyle = color; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x, h - 7); g.lineTo(x + 16, h - 7); g.stroke();
      g.fillStyle = ink; g.fillText(word, x + 22, h - 3);
      x += 38 + g.measureText(word).width;
    }
  }
  if (!now.length) return;
  line(now, '#7F77DD', 2.5);
  g.fillStyle = '#3C3489';
  g.beginPath(); g.arc(X(now.length - 1, now.length), Y(now[now.length - 1]), 4.5, 0, 7); g.fill();
}

function renderMenu() {
  $('menu').innerHTML = `<header class="topbar">
      <button class="icon-btn back" id="menu-back" aria-label="${esc(tr('back'))}">‹</button><h2>${esc(tr('menu'))}</h2>
    </header>
    <h3>${esc(tr('language'))}</h3>
    <div class="seg">
      <button data-lang="en" aria-pressed="${lang === 'en'}">English</button>
      <button data-lang="it" aria-pressed="${lang === 'it'}">Italiano</button>
    </div>
    <h3>${esc(tr('howTitle'))}</h3>
    <ol>${TEXT[lang].how.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
    <p>${esc(tr('fair'))}</p>
    <h3>${esc(tr('aboutTitle'))}</h3>
    <p>${esc(tr('about'))}</p><p>${esc(tr('feel'))}</p>
    <h3>${esc(tr('privacyTitle'))}</h3>
    <p>${esc(tr('privacy'))}</p>
    <p class="credit">${esc(tr('madeBy'))} · <a href="https://buymeacoffee.com/gionzana" target="_blank" rel="noopener">${esc(tr('coffee'))}</a><br>
      ${esc(tr('more'))} <a href="https://rb-gith.github.io/" target="_blank" rel="noopener">${esc(tr('moreLink'))}</a></p>`;
}
function showMenu(on) {
  if (on) { pause(); renderMenu(); }
  $('menu').hidden = !on;
  $('home').hidden = on;
  scrollTo(0, 0);
  if (!on) render();
}

let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2500);
}

/* ---------- Taps ---------- */
$('left').addEventListener('click', () => {
  if (cmp && !cmp.on) cancelCompare();
  else if (state === 'on') pause();
  else start();
});
$('right').addEventListener('click', () => {
  if (!cmp && !points.length && state !== 'on' && state !== 'paused') start();
  else if (!cmp) compare();
  else if (!cmp.on) startSecond();
  else stopCompare();
});
$('reset').addEventListener('click', () => { restart(); points = []; render(); });
$('menu-btn').addEventListener('click', () => { history.pushState({ menu: true }, ''); showMenu(true); });
$('menu').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'menu-back') history.back();
  else if (b.dataset.lang) setLang(b.dataset.lang);
});
addEventListener('popstate', () => showMenu(false));
addEventListener('resize', drawGraph);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

if (history.state && history.state.menu) history.replaceState(null, '');
render();

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && state === 'idle') location.reload(); });
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
