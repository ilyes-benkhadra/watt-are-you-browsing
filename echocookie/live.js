// live.js — vue radar temps réel : la pièce + les gens qui bougent, suivis en direct.
import { makeChirp, periodFor, binToMeters } from './sonar-core.js';
import { makeRectRoom, ArrayMicSim, MIC_ARRAYS } from './sim.js';
import { impulseResponses, reconstruct, MultiMicTracker } from './recon.js';

const $ = (id) => document.getElementById(id);
let running = false, raf = null, sweep = 0, walls = null, lastTracks = [], lastTargets = [], chans = 4;

// ---------- Simulation : pièce + personnes qui marchent ----------
function makeWalkers(n, seed) {
  const r = (i) => ((Math.sin(seed * 12.9 + i * 78.2) * 43758.5) % 1 + 1) % 1;
  return Array.from({ length: n }, (_, i) => ({
    cx: 1.2 + r(i) * 2.2, cy: 1.2 + r(i + 9) * 2.6, ax: 0.7 + r(i + 3) * 0.9, ay: 0.6 + r(i + 5) * 0.9,
    wx: 0.5 + r(i + 7) * 0.6, wy: 0.4 + r(i + 11) * 0.6, ph: r(i + 2) * 6.28, size: 0.6,
    at(t) { return { x: this.cx + this.ax * Math.sin(t * this.wx + this.ph), y: this.cy + this.ay * Math.sin(t * this.wy + this.ph * 1.7), z: 1.0, size: this.size }; },
  }));
}
function startSim() {
  const fs = 48000, N = periodFor(fs), chirp = makeChirp(fs);
  const room = makeRectRoom(4.4, 5.2, 2.7), dev = { x: 0.72, y: 2.0, z: 1.14, yaw: 0 };
  const micGeom = MIC_ARRAYS.square4; chans = 4;
  const mic = new ArrayMicSim(fs, N, chirp, room, dev, { micGeom, noise: 0.012, seed: 4 });
  const walkers = makeWalkers(parseInt($('scene').value), Date.now() % 1000);
  // scan de calibration (pièce vide) -> murs
  let acc = null; mic.objects = [];
  for (let p = 0; p < 16; p++) { const irs = impulseResponses(mic.next(), fs, { chirp }); if (!acc) acc = irs.map((ir) => ({ zr: Float32Array.from(ir.zr), zi: Float32Array.from(ir.zi), env: Float32Array.from(ir.env) })); else irs.forEach((ir, m) => ir.zr.forEach((_, i) => { acc[m].zr[i] += ir.zr[i]; acc[m].zi[i] += ir.zi[i]; acc[m].env[i] += ir.env[i]; })); }
  acc.forEach((a) => a.zr.forEach((_, i) => { a.zr[i] /= 16; a.zi[i] /= 16; a.env[i] /= 16; }));
  walls = reconstruct(acc, micGeom, fs).footprint;
  const tracker = new MultiMicTracker(micGeom, fs);
  $('sensor').innerHTML = 'Simulation · réseau 4 micros 2D · pièce 4,4 × 5,2 m';
  $('note').textContent = 'Les personnes marchent ; le radar les suit en direct.';
  const t0 = performance.now();
  const timer = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    mic.objects = walkers.map((w) => w.at(t));
    const irs = impulseResponses(mic.next(), fs, { chirp });
    const r = tracker.push(irs); lastTracks = r.tracks; lastTargets = r.targets;
    updateHUD();
  }, 80);
  draw();
  return () => clearInterval(timer);
}

// ---------- Micro réel ----------
async function startMic() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const fs = ctx.sampleRate, N = periodFor(fs), chirp = makeChirp(fs);
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 4 } }); }
  catch (e) { $('sensor').innerHTML = '<span style="color:var(--red)">Micro refusé : ' + e.message + '</span>'; return () => {}; }
  const buf = ctx.createBuffer(1, N, fs); buf.getChannelData(0).set(chirp.map((x) => x * 0.6));
  const player = ctx.createBufferSource(); player.buffer = buf; player.loop = true; player.connect(ctx.destination); player.start();
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(N, Math.max(1, src.channelCount || 1), 1), mute = ctx.createGain(); mute.gain.value = 0;
  let tracker = null, micGeom = null;
  proc.onaudioprocess = (e) => {
    const ib = e.inputBuffer, M = ib.numberOfChannels, blocks = Array.from({ length: M }, (_, c) => ib.getChannelData(c).slice());
    if (!tracker) {
      chans = M; micGeom = M >= 4 ? MIC_ARRAYS.linear4 : M >= 2 ? MIC_ARRAYS.linear2 : [[0, 0, 0]];
      tracker = new MultiMicTracker(micGeom, fs);
      $('sensor').innerHTML = `Micro réel · <b>${M}</b> canal(aux) détecté(s)`;
      $('note').innerHTML = M < 2 ? '<span style="color:var(--red)">1 micro : distance des mouvements seulement, pas d’angle.</span>' : M < 4 ? 'Micros alignés : angle avec ambiguïté avant/arrière.' : 'Réseau 2D : position complète.';
    }
    const irs = impulseResponses(blocks.slice(0, micGeom.length), fs, { chirp });
    const r = tracker.push(irs); lastTracks = r.tracks; lastTargets = r.targets; updateHUD();
  };
  src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  walls = null; draw();
  return () => { player.stop(); proc.disconnect(); stream.getTracks().forEach((t) => t.stop()); ctx.close(); };
}

// Pistes confirmées : vues plusieurs pings de suite (évite les blips fugaces).
const confirmed = () => lastTracks.filter((k) => k.hits >= 3);

// ---------- HUD ----------
function updateHUD() {
  const shown = confirmed();
  $('count').textContent = shown.length;
  $('list').innerHTML = shown.map((k) => {
    const r = Math.hypot(k.x, k.y), az = Math.atan2(k.y, k.x) * 180 / Math.PI;
    return `<li><span class="pill" style="background:${colorFor(k.id)}"></span>Cible #${k.id} · ${r.toFixed(1)} m${chans >= 2 ? ` · ${az.toFixed(0)}°` : ''}</li>`;
  }).join('') || '<li class="dim">rien ne bouge</li>';
}
const colorFor = (id) => `hsl(${(id * 67) % 360} 85% 62%)`;

// ---------- Radar ----------
function draw() {
  if (!running) return;
  const c = $('radar'), g = c.getContext('2d'), W = c.width, H = c.height, cx = W / 2, cy = H / 2;
  g.clearRect(0, 0, W, H);
  const maxR = 6, s = (Math.min(W, H) / 2 - 24) / maxR, T = (x, y) => [cx + x * s, cy - y * s];
  // anneaux + graduations
  g.strokeStyle = '#123'; g.fillStyle = '#2a4a6a'; g.font = '12px system-ui'; g.lineWidth = 1;
  for (let r = 1; r <= maxR; r++) { g.beginPath(); g.arc(cx, cy, r * s, 0, 7); g.stroke(); g.fillText(r + ' m', cx + 3, cy - r * s + 13); }
  for (let a = 0; a < 360; a += 30) { const rad = a * Math.PI / 180; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(rad) * maxR * s, cy - Math.sin(rad) * maxR * s); g.strokeStyle = '#0d1a2b'; g.stroke(); }
  // plan de la pièce (si reconstruit)
  if (walls && walls.polygon && walls.polygon.length >= 3) {
    g.strokeStyle = 'rgba(52,211,153,0.5)'; g.fillStyle = 'rgba(52,211,153,0.05)'; g.lineWidth = 2;
    g.beginPath(); walls.polygon.forEach((p, i) => { const [x, y] = T(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.fill(); g.stroke();
  }
  // balayage sonar
  sweep = (sweep + 0.035) % (2 * Math.PI);
  const grad = g.createConicGradient ? g.createConicGradient(-sweep, cx, cy) : null;
  if (grad) { grad.addColorStop(0, 'rgba(34,211,238,0.22)'); grad.addColorStop(0.08, 'rgba(34,211,238,0)'); grad.addColorStop(1, 'rgba(34,211,238,0)'); g.fillStyle = grad; g.beginPath(); g.arc(cx, cy, maxR * s, 0, 7); g.fill(); }
  g.strokeStyle = 'rgba(34,211,238,0.5)'; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(sweep) * maxR * s, cy - Math.sin(sweep) * maxR * s); g.stroke();
  // pistes : traînée + blip
  for (const k of confirmed()) {
    const col = colorFor(k.id);
    g.strokeStyle = col; g.globalAlpha = 0.35; g.lineWidth = 2; g.beginPath();
    k.trail.forEach((p, i) => { const [x, y] = T(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); g.globalAlpha = 1;
    const [x, y] = T(k.x, k.y);
    g.shadowColor = col; g.shadowBlur = 18; g.fillStyle = col; g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill(); g.shadowBlur = 0;
    g.fillStyle = '#cfe8ff'; g.font = 'bold 13px system-ui'; g.fillText('#' + k.id, x + 11, y + 4);
  }
  // le PC (capteur) au centre
  g.fillStyle = '#e0faff'; g.strokeStyle = '#22d3ee'; g.shadowColor = '#22d3ee'; g.shadowBlur = 12;
  g.beginPath(); g.arc(cx, cy, 7, 0, 7); g.fill(); g.shadowBlur = 0;
  g.fillStyle = '#2a4a6a'; g.fillText('PC', cx + 10, cy + 4);
  raf = requestAnimationFrame(draw);
}
let _stop = null;

$('go').onclick = async () => {
  $('go').disabled = true; $('stop').disabled = false; $('mode').disabled = $('scene').disabled = true;
  running = true; lastTracks = []; lastTargets = [];
  _stop = $('mode').value === 'mic' ? await startMic() : startSim();
};
$('stop').onclick = () => {
  running = false; if (raf) cancelAnimationFrame(raf); raf = null;
  if (typeof _stop === 'function') _stop(); _stop = null;
  $('go').disabled = false; $('stop').disabled = true; $('mode').disabled = $('scene').disabled = false;
};
