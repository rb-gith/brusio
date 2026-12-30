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
// Comparing: null | { base, before, first, stage }. The first sound's average, line and numbers;
// stage: ready (getting the second sound ready) | on (measuring it) | done (result on screen, microphone off)
let cmp = null;
let endedAt = null;                            // when the measurement was stopped, for the picture
let slow = null, skip = 0, silentFor = 0, ticks = 0;
let stats = newStats();
let points = [];
let problem = null;
let tab = 'loud';                              // loud | pitch
let pitch = null, heard = null, pitchFrom = 0, spectrum = null; // heard: what the Pitch tab shows
let ctx = null, node = null, analyser = null, source = null, stream = null, wake = null, run = 0;

function newStats() { return { min: Infinity, max: -Infinity, sum: 0, n: 0 }; }
const average = () => stats.sum / stats.n;
function restart() { stats = newStats(); slow = null; skip = SKIP; }

function onBlock(meanSquare) {
  if (state !== 'on') return;
  silentFor = meanSquare < 1e-13 ? silentFor + 1 : 0;
  if (silentFor === 2 * PER_SEC) { problem = 'silent'; render(); }
  if (silentFor) return;
  if (problem === 'silent') { problem = null; render(); }
  if (cmp && cmp.stage === 'done') return;     // the result stays as it is while the Pitch tab listens
  if (skip > 0) { skip--; return; }
  slow = slow === null ? meanSquare : slow + SLOW * (meanSquare - slow);
  const db = Math.max(0, FULL_SCALE_DB + 10 * Math.log10(slow));
  points.push(db);
  if (points.length > GRAPH) points.shift();
  if (!cmp || cmp.stage === 'on') {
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
      analyser = ctx.createAnalyser();
      analyser.fftSize = 16384;                // about 1/3 second of sound: steps of 3 Hz
      analyser.smoothingTimeConstant = 0;
      spectrum = new Float32Array(analyser.frequencyBinCount);
    }
    if (mine !== run || document.hidden) {     // cancelled, or the app was left meanwhile: microphone off
      got.getTracks().forEach(t => t.stop());
      if (mine === run) { state = before; ctx.suspend().catch(() => {}); render(); }
      return;
    }
    stream = got;
    source = ctx.createMediaStreamSource(stream);
    source.connect(node);
    source.connect(analyser);
    pitch = newPitch(ctx.sampleRate, analyser.fftSize);
    pitchFrom = performance.now() + 700;       // skip the tap on the screen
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

// Turns the microphone off. While measuring the second sound, this also ends the comparison.
function pause() {
  if (state === 'starting') { run++; state = points.length || cmp ? 'paused' : 'idle'; if (ctx) ctx.suspend().catch(() => {}); render(); return; }
  if (state !== 'on') return;
  run++;
  state = 'paused';
  if (!cmp || cmp.stage !== 'done') endedAt = new Date();
  const old = stream; stream = null;
  if (source) { source.disconnect(); source = null; }
  if (old) old.getTracks().forEach(t => t.stop()); // the microphone is really off
  if (ctx) ctx.suspend().catch(() => {});
  if (wake) { wake.release().catch(() => {}); wake = null; }
  if (problem !== 'agc') problem = null;
  if (cmp && cmp.stage === 'on') {
    if (stats.n >= ENOUGH) cmp.stage = 'done'; else getReady();
  }
  render();
}

async function keepAwake() {
  try {
    const w = await navigator.wakeLock.request('screen');
    if (state === 'on') wake = w; else w.release();
  } catch (e) { /* not available: the screen may dim */ }
}

/* ---------- Pitch tab ---------- */
let pitchTicks = 0;
setInterval(() => {
  if (tab !== 'pitch' || state !== 'on' || $('home').hidden || silentFor || performance.now() < pitchFrom) return;
  analyser.getFloatFrequencyData(spectrum);
  const first = !heard;
  // +10.6: the browser's scale for a pure tone, compared with its average power
  heard = pitch.add(spectrum, FULL_SCALE_DB + 10.6);
  drawBars();
  if (first || pitchTicks++ % 4 === 0) renderPitch();
}, 80);
function setTab(next) {
  if (next === tab) return;
  if (cmp && cmp.stage !== 'done') { toast(tr('compareFirst')); return; }
  tab = next;
  if (tab === 'pitch') {                       // forget what was heard before the switch
    if (state === 'on') { heard = null; pitch = newPitch(ctx.sampleRate, analyser.fftSize); pitchFrom = performance.now() + 300; }
  } else if (cmp && (state === 'on' || state === 'starting')) pause(); // back to a finished comparison: microphone off
  render();
}
const thousands = v => String(v).replace(/\B(?=(\d{3})+$)/g, lang === 'it' ? '.' : ',');
function renderPitch() {
  const hz = heard && heard.hz;
  $('tone').classList.toggle('words', !hz);
  $('note').classList.toggle('words', !hz);
  if (hz) $('tone').innerHTML = `${thousands(Math.round(hz))}<span class="unit">Hz</span>`;
  else $('tone').textContent = tr(heard ? 'noTone' : 'measuring');
  $('note').textContent = hz ? noteName(hz, lang) : heard ? tr(heard.mostly) : '';
}
function drawBars() {
  const cv = $('bars'), w = cv.clientWidth, h = cv.clientHeight;
  if (!w) return;
  const g = sharp(cv, w, h);
  const B = h - 24, X = hz => Math.log(hz / PITCH_LOW) / PITCH_SPAN * w, one = w / PITCH_BARS;
  const amber = heard && heard.hz ? barOf(heard.hz) : -1;
  for (let i = 0; i < PITCH_BARS; i++) {
    const db = heard ? heard.bars[i] : 0;      // 10 dB is an empty bar, 85 dB a full one
    const tall = Math.max(3, Math.min(1, (db - 10) / 75) * (B - 4));
    g.fillStyle = i === amber ? '#BA7517' : '#AFA9EC';
    g.beginPath(); g.roundRect(i * one + one * 0.14, B - tall, one * 0.72, tall, 3); g.fill();
  }
  g.strokeStyle = g.fillStyle = '#625E70'; g.lineWidth = 1;
  g.font = '12px "Segoe UI", Roboto, Arial, sans-serif'; g.textAlign = 'center';
  g.beginPath(); g.moveTo(0, B + 0.5); g.lineTo(w, B + 0.5);
  for (const hz of [100, 1000, 10000]) { g.moveTo(X(hz), B); g.lineTo(X(hz), B + 5); }
  g.stroke();
  g.fillText('100', X(100), h - 4); g.fillText(thousands(1000), X(1000), h - 4); g.fillText(thousands(10000) + ' Hz', X(10000), h - 4);
}

/* ---------- Comparing ---------- */
function compare() {
  if (stats.n < ENOUGH) { toast(tr('tooSoon')); return; }
  cmp = { base: average(), before: points.slice(-stats.n), first: stats, stage: 'ready' };
  render();
}
function getReady() { cmp.stage = 'ready'; stats = cmp.first; points = []; }
async function startSecond() {
  if (state !== 'on') await start();
  if (state !== 'on' || !cmp || cmp.stage !== 'ready') return;
  cmp.stage = 'on';
  points = [];
  restart();
  render();
}
function stopSecond() {
  if (stats.n < ENOUGH) toast(tr('tooSoon'));
  pause();
}
function repeatSecond() { getReady(); render(); }
function newMeasurement() { cmp = null; points = []; restart(); render(); start(); }
function cancelCompare() {
  if (state === 'starting') pause();
  points = cmp.before; stats = cmp.first; cmp = null;
  render();
}

/* ---------- Screen ---------- */
function show(id, text) { $(id).hidden = !text; if (text) $(id).textContent = text; }

function render() {
  document.documentElement.lang = lang;
  $('menu-btn').setAttribute('aria-label', tr('menu'));
  const isPitch = tab === 'pitch';
  $('tab-loud').textContent = tr('tabLoud');
  $('tab-pitch').textContent = tr('tabPitch');
  $('tab-loud').setAttribute('aria-pressed', !isPitch);
  $('tab-pitch').setAttribute('aria-pressed', isPitch);
  const begun = isPitch ? state === 'on' || !!heard : state === 'on' || state === 'paused' || points.length > 0 || !!cmp;
  $('intro').hidden = begun;
  $('meter').hidden = !begun || isPitch;
  $('pitch').hidden = !begun || !isPitch;
  const stage = cmp ? cmp.stage : null, done = stage === 'done';
  $('meter').classList.toggle('done', done);
  $('intro-text').textContent = tr(isPitch ? 'introPitch' : 'intro');
  $('intro-mic').textContent = tr('introMic');
  $('approx').textContent = tr('approx');
  for (const k of ['min', 'avg', 'max']) $('l-' + k).textContent = tr(k);
  show('whose', stage && tr(stage === 'ready' ? 'firstSound' : 'secondSound'));
  $('reset').textContent = tr('reset');
  $('reset').hidden = !!cmp;
  $('save').textContent = tr('savePic');
  $('save').hidden = !(done || (!cmp && state === 'paused' && stats.n >= ENOUGH));
  $('graph').setAttribute('aria-label', tr('graph'));
  show('problem', problem && tr(problem));
  const left = $('left'), right = $('right');
  left.hidden = isPitch || !begun || stage === 'on';
  left.textContent = tr(stage === 'ready' ? 'cancel' : done ? 'repeat' : state === 'on' ? 'pause' : 'resume');
  right.textContent = tr(isPitch ? (state === 'on' ? 'pause' : begun ? 'resume' : 'start') : !begun || stage === 'ready' ? 'start' : stage === 'on' ? 'stop' : done ? 'newOne' : 'compare');
  $('bars').setAttribute('aria-label', tr('barsGraph'));
  if (isPitch) { renderPitch(); drawBars(); return; }
  renderNumbers();
  drawGraph();
}

function renderNumbers() {
  const db = points.length ? Math.round(points[points.length - 1]) : null;
  $('now').textContent = db === null ? '–' : db;
  $('word').textContent = cmp ? (cmp.stage === 'done' ? tr('result') : '')
    : state === 'paused' ? tr('paused') : db === null ? '' : tr(db < 50 ? 'quiet' : db < 70 ? 'moderate' : 'loud');
  const val = v => stats.n ? Math.round(v) : '–';
  $('s-min').textContent = val(stats.min);
  $('s-avg').textContent = val(average());
  $('s-max').textContent = val(stats.max);

  $('diff').hidden = !cmp;
  if (!cmp) return;
  const base = Math.round(cmp.base);
  let text;
  if (cmp.stage === 'ready') text = [tr('readyMain', base), tr('readySub')];
  else if (stats.n < ENOUGH) text = [tr('measuring'), tr('readyMain', base)];
  else text = [difference(), tr('diffSub', Math.round(average()), base)];
  $('diff-main').textContent = text[0];
  $('diff-sub').textContent = text[1];
}
function difference() {
  const d = Math.round(average()) - Math.round(cmp.base);
  return Math.abs(d) < 3 ? tr('same') : tr(d > 0 ? 'louder' : 'quieter', Math.abs(d));
}

function drawGraph() {
  const cv = $('graph'), w = cv.clientWidth, h = cv.clientHeight;
  if (!w) return;
  paintGraph(sharp(cv, w, h), w, h, true);
}
// An empty canvas with one dot per screen pixel, so lines and letters are sharp
function sharp(cv, w, h) {
  const ratio = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * ratio) || cv.height !== Math.round(h * ratio)) {
    cv.width = Math.round(w * ratio); cv.height = Math.round(h * ratio);
  }
  const g = cv.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  return g;
}
// Also used for the saved picture
function paintGraph(g, w, h, withKey) {
  const now = cmp && cmp.stage === 'ready' ? [] : points;    // while getting ready, only the first sound is drawn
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
  if (cmp) line(cmp.before, '#BA7517', 2);
  if (cmp && withKey) {
    // Key in the middle, under the graph
    const keys = [[tr('first'), '#BA7517', '#854F0B'], [tr('second'), '#7F77DD', '#3C3489']];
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

/* ---------- Saved picture: graph and numbers only, never the sound ---------- */
let names = { first: '', second: '' };         // remembered until the app is closed
function openSave() {
  $('save-title').textContent = tr('savePic');
  $('save-cancel').textContent = tr('cancel');
  $('save-ok').textContent = tr('save');
  $('n-first-label').textContent = tr(cmp ? 'nameFirst' : 'nameOne');
  $('n-second-label').textContent = tr('nameSecond');
  $('n-second-field').hidden = !cmp;
  $('n-first').value = names.first;
  $('n-second').value = names.second;
  $('save-note').textContent = tr('saveNote');
  $('save-box').showModal();
}
function fit(g, text, width) {
  if (g.measureText(text).width <= width) return text;
  let t = [...text];
  while (t.length && g.measureText(t.join('') + '…').width > width) t.pop();
  return t.join('') + '…';
}
function makePicture() {
  const W = 360, H = cmp ? 440 : 372, scale = 3, P = 20;
  const cv = document.createElement('canvas');
  cv.width = W * scale; cv.height = H * scale;
  const g = cv.getContext('2d');
  g.scale(scale, scale);
  const face = '"Segoe UI", Roboto, Arial, sans-serif';
  const put = (text, x, y, size, color, align, bold) => {
    g.font = (bold ? '600 ' : '') + size + 'px ' + face;
    g.fillStyle = color; g.textAlign = align || 'left';
    g.fillText(text, x, y);
  };
  g.fillStyle = '#FBF8F2'; g.fillRect(0, 0, W, H);
  const phone = navigator.language || '';
  const when = (endedAt || new Date()).toLocaleString(phone.toLowerCase().startsWith(lang) ? phone : lang === 'it' ? 'it-IT' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  put('Brusio', P, 36, 20, '#26215C', 'left', true);
  put(when, W - P, 36, 12, '#625E70', 'right');
  g.font = '600 24px ' + face;
  const title = cmp ? difference() : fit(g, names.first || tr('avgTitle', Math.round(average())), W - 2 * P);
  put(title, W / 2, 80, 24, '#3C3489', 'center', true);
  g.save();
  g.translate(P, 98); g.textAlign = 'left';
  paintGraph(g, W - 2 * P, 180, false);
  g.restore();
  // Table: one row per sound
  const cols = [220, 280, 340];
  let y = 308;
  ['min', 'avg', 'max'].forEach((k, i) => put(tr(k), cols[i], y, 12, '#625E70', 'right'));
  const row = (name, st, color, ink) => {
    y += 28;
    g.fillStyle = color; g.fillRect(P, y - 7, 14, 3);
    g.font = '15px ' + face;
    put(fit(g, name, 150), P + 20, y, 15, ink);
    [st.min, st.sum / st.n, st.max].forEach((v, i) => put(Math.round(v), cols[i], y, 16, '#26215C', 'right', true));
  };
  if (cmp) row(names.first || tr('first'), cmp.first, '#BA7517', '#854F0B');
  row((cmp ? names.second : names.first) || tr(cmp ? 'second' : 'sound'), stats, '#7F77DD', '#3C3489');
  put(tr('picNote'), W / 2, H - 16, 11, '#625E70', 'center');
  return cv;
}
function savePicture() {
  names.first = $('n-first').value.trim();
  if (cmp) names.second = $('n-second').value.trim();
  $('save-box').close();
  makePicture().toBlob(blob => {
    if (!blob) { toast(tr('picFailed')); return; }
    const d = endedAt || new Date(), two = n => String(n).padStart(2, '0');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `brusio-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    toast(tr('picSaved'));
  }, 'image/png');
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
    <h3>${esc(tr('pitchTitle'))}</h3>
    ${TEXT[lang].pitchHelp.map(s => `<p>${esc(s)}</p>`).join('')}
    <h3>${esc(tr('howTitle'))}</h3>
    <ol>${TEXT[lang].how.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
    <p>${esc(tr('fair'))}</p>
    <h3>${esc(tr('aboutTitle'))}</h3>
    <p>${esc(tr('about'))}</p><p>${esc(tr('feel'))}</p>
    <h3>${esc(tr('privacyTitle'))}</h3>
    <p>${esc(tr('privacy'))}</p>
    <p class="credit">${esc(tr('madeBy'))} · <a href="https://buymeacoffee.com/gionzana" target="_blank" rel="noopener">${esc(tr('coffee'))}</a><br>
      ${esc(tr('more'))} <a href="https://rb-gith.github.io/" target="_blank" rel="noopener">${esc(tr('moreLink'))}</a><br>
      <span id="version"></span></p>`;
  showVersion();
}
// The version really stored on this phone: the offline helper (sw.js) names its storage "brusio-v3".
// While an update is arriving there are two for a moment; the lower one is still in use.
async function showVersion() {
  try {
    const found = (await caches.keys()).map(k => /^brusio-v(\d+)$/.exec(k)).filter(Boolean).map(m => Number(m[1]));
    const el = $('version');
    if (el && found.length) el.textContent = tr('version', Math.min(...found));
  } catch (e) { /* no offline storage: nothing to show */ }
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
  if (cmp && cmp.stage === 'ready') cancelCompare();
  else if (cmp && cmp.stage === 'done') repeatSecond();
  else if (state === 'on') pause();
  else start();
});
$('tab-loud').addEventListener('click', () => setTab('loud'));
$('tab-pitch').addEventListener('click', () => setTab('pitch'));
$('right').addEventListener('click', () => {
  if (tab === 'pitch') { if (state === 'on') pause(); else start(); return; }
  if (cmp) ({ ready: startSecond, on: stopSecond, done: newMeasurement })[cmp.stage]();
  else if (!points.length && state !== 'on' && state !== 'paused') start();
  else compare();
});
$('save').addEventListener('click', openSave);
$('save-cancel').addEventListener('click', () => $('save-box').close());
$('save-form').addEventListener('submit', e => { e.preventDefault(); savePicture(); });
$('reset').addEventListener('click', () => { restart(); points = []; render(); });
$('menu-btn').addEventListener('click', () => { history.pushState({ menu: true }, ''); showMenu(true); });
$('menu').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'menu-back') history.back();
  else if (b.dataset.lang) setLang(b.dataset.lang);
});
addEventListener('popstate', () => showMenu(false));
addEventListener('resize', () => { drawGraph(); drawBars(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'on') pause(); });

if (history.state && history.state.menu) history.replaceState(null, '');
render();

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && state === 'idle') location.reload(); });
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
