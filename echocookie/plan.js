// plan.js — scanne la pièce (sim ou micro réel multi-canaux) et dessine le plan.
import { makeChirp, periodFor, binToMeters, metersToBin } from './sonar-core.js';
import { makeRectRoom, groundTruth, ArrayMicSim, MIC_ARRAYS } from './sim.js';
import { impulseResponses, reconstruct, detectEchoes } from './recon.js';

const $ = (id) => document.getElementById(id);
const num = (id) => parseFloat($(id).value);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
$('mode').onchange = () => { const sim = $('mode').value === 'sim'; document.querySelectorAll('.f input, #array').forEach((e) => (e.disabled = !sim)); };

// ---------- Moyenne complexe des RI multi-micros sur plusieurs pings ----------
function averageIRs(nextBlocks, fs, chirp, pings) {
  let acc = null;
  for (let p = 0; p < pings; p++) {
    const irs = impulseResponses(nextBlocks(), fs, { chirp });
    if (!acc) acc = irs.map((ir) => ({ zr: Float32Array.from(ir.zr), zi: Float32Array.from(ir.zi), env: Float32Array.from(ir.env) }));
    else irs.forEach((ir, m) => ir.zr.forEach((_, i) => { acc[m].zr[i] += ir.zr[i]; acc[m].zi[i] += ir.zi[i]; acc[m].env[i] += ir.env[i]; }));
  }
  acc.forEach((a) => a.zr.forEach((_, i) => { a.zr[i] /= pings; a.zi[i] /= pings; a.env[i] /= pings; }));
  return acc;
}

// ---------- Scan simulé ----------
function scanSim() {
  const fs = 48000, N = periodFor(fs), chirp = makeChirp(fs);
  const room = makeRectRoom(num('W'), num('L'), num('H'));
  const dev = { x: num('dx'), y: num('dy'), z: num('dz'), yaw: 0.3 };
  const micGeom = MIC_ARRAYS[$('array').value];
  const mic = new ArrayMicSim(fs, N, chirp, room, dev, { micGeom, noise: 0.015, seed: (Math.random() * 1e6) | 0 });
  const irs = averageIRs(() => mic.next(), fs, chirp, 16);
  const rec = reconstruct(irs, micGeom, fs);
  render(rec, irs, fs, { room, dev, micGeom });
}

// ---------- Scan micro réel (multi-canaux) ----------
async function scanMic() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const fs = ctx.sampleRate, N = periodFor(fs), chirp = makeChirp(fs);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 4 } });
  } catch (e) { $('status').textContent = 'Micro refusé : ' + e.message; return; }
  const buf = ctx.createBuffer(1, N, fs); buf.getChannelData(0).set(chirp.map((x) => x * 0.6));
  const player = ctx.createBufferSource(); player.buffer = buf; player.loop = true; player.connect(ctx.destination); player.start();
  const src = ctx.createMediaStreamSource(stream);
  const nCh = Math.max(1, src.channelCount || 1);
  const proc = ctx.createScriptProcessor(N, nCh, 1), mute = ctx.createGain(); mute.gain.value = 0;
  const frames = [];
  await new Promise((res) => {
    proc.onaudioprocess = (e) => {
      const ib = e.inputBuffer, M = ib.numberOfChannels;
      frames.push(Array.from({ length: M }, (_, c) => ib.getChannelData(c).slice()));
      if (frames.length >= 20) res();
    };
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  });
  player.stop(); proc.disconnect(); stream.getTracks().forEach((t) => t.stop()); ctx.close();
  const M = frames[0].length;
  // Géométrie supposée : barrette horizontale selon le nombre de canaux réels.
  const micGeom = M >= 4 ? MIC_ARRAYS.linear4 : M === 2 || M === 3 ? MIC_ARRAYS.linear2 : [[0, 0, 0]];
  let p = 4; // ignore les premières trames (montée en régime)
  const irs = averageIRs(() => frames[Math.min(p++, frames.length - 1)].slice(0, micGeom.length), fs, chirp, Math.min(14, frames.length - 5));
  const rec = reconstruct(irs, micGeom, fs);
  render(rec, irs, fs, { micGeom, realChannels: M });
}

// ---------- Rendu ----------
function render(rec, irs, fs, meta) {
  drawProfile(irs, fs);
  const closed = rec.footprint.closed, poly = rec.footprint.polygon;
  const h = rec.height.height;
  // KPI
  if (closed) { $('area').className = 'kpi ok'; $('area').textContent = `≈ ${rec.footprint.area.toFixed(1)} m² au sol`; }
  else { $('area').className = 'kpi warn'; $('area').textContent = rec.footprint.nWalls >= 3 ? 'Plan partiel (un mur manquant)' : 'Plan impossible'; }
  $('height').className = h ? 'kpi ok' : 'kpi dim';
  $('height').textContent = h ? `≈ ${h.toFixed(2)} m sous plafond` : 'Hauteur : sol/plafond non vus';
  if (closed) { const [a, b] = rectSides(poly); $('dims').textContent = `≈ ${a.toFixed(1)} m × ${b.toFixed(1)} m`; } else $('dims').textContent = '';
  $('walls').innerHTML = rec.footprint.walls.map((w) => `<li>mur à ${w.range.toFixed(2)} m, azimut ${(w.az * 180 / Math.PI).toFixed(0)}°${w.ambiguous ? ' <span class="warn">(angle ambigu : réseau aligné)</span>' : ''}</li>`).join('');
  const amb = rec.footprint.walls.some((w) => w.ambiguous);
  const quality = rec.footprint.nWalls < 3 ? '<span class="bad">pas assez de murs distincts pour fermer un plan</span>'
    : !closed ? '<span class="warn">plan partiel (un côté manquant)</span>'
    : amb ? '<span class="warn">plan fermé mais angles ambigus (réseau aligné)</span>' : '<span class="ok">plan 2D complet</span>';
  $('status').innerHTML = meta.realChannels !== undefined
    ? `Micro réel : le navigateur a fourni <b>${meta.realChannels}</b> canal(aux). ${meta.realChannels < 2 ? '<span class="bad">1 seul micro → distances uniquement, pas de plan.</span>' : quality}`
    : `Réseau ${amb ? 'aligné' : '2D'} : ${quality}.`;
  drawPlan(rec, meta);
  drawIso(rec, h);
}
function bbox(poly) { const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]); return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
// Longueurs des côtés d'un quadrilatère (rectangle tourné) : 2 valeurs distinctes.
function rectSides(poly) {
  const len = poly.map((p, i) => { const q = poly[(i + 1) % poly.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
  len.sort((a, b) => a - b);
  const a = (len[0] + len[1]) / 2, b = (len[len.length - 1] + len[len.length - 2]) / 2;
  return [a, b];
}

function drawPlan(rec, meta) {
  const c = $('plan'), g = c.getContext('2d'), W = c.width, H = c.height, cx = W / 2, cy = H / 2;
  g.fillStyle = '#0b0e13'; g.fillRect(0, 0, W, H);
  // échelle : ~7 m de côté visibles
  const maxR = Math.max(3, ...rec.footprint.walls.map((w) => w.range)) + 0.5, s = (Math.min(W, H) / 2 - 20) / maxR;
  const T = (x, y) => [cx + x * s, cy - y * s]; // y vers le haut
  // grille 1 m
  g.strokeStyle = '#1b2029'; g.lineWidth = 1; g.fillStyle = '#30363d'; g.font = '11px system-ui';
  for (let r = 1; r <= maxR; r++) { g.beginPath(); g.arc(cx, cy, r * s, 0, 7); g.stroke(); g.fillText(r + ' m', cx + 2, cy - r * s + 12); }
  // vérité terrain (sim) en pointillés
  if (meta.room && meta.dev) {
    const gt = groundTruth(meta.room, meta.dev).filter((e) => e.horiz > 0.9);
    const poly = polyFromWalls(gt.map((w) => ({ az: w.az, range: w.range })));
    if (poly.length >= 3) { g.setLineDash([6, 5]); g.strokeStyle = '#6e7681'; g.lineWidth = 1.5; drawPoly(g, poly, T); g.setLineDash([]); }
  }
  // polygone reconstruit
  if (rec.footprint.polygon.length >= 3) { g.strokeStyle = '#3fb950'; g.fillStyle = 'rgba(63,185,80,0.10)'; g.lineWidth = 2.5; drawPoly(g, rec.footprint.polygon, T, true); }
  // échos : murs (bleu) + sol/plafond (orange, au centre)
  for (const w of rec.footprint.walls) { const [x, y] = T(w.range * Math.cos(w.az), w.range * Math.sin(w.az)); dot(g, x, y, 5, '#58a6ff'); }
  for (const v of rec.vertical) { dot(g, cx, cy - v.range * s * 0.0, 0, ''); } // (représentés en 3D)
  // appareil
  dot(g, cx, cy, 6, '#f85149'); g.fillStyle = '#f85149'; g.fillText('PC', cx + 8, cy + 4);
}
function polyFromWalls(walls) {
  if (walls.length < 3) return [];
  let poly = [[-20, -20], [20, -20], [20, 20], [-20, 20]];
  for (const w of walls) { const nx = Math.cos(w.az), ny = Math.sin(w.az), d = w.range; poly = clip(poly, nx, ny, d); }
  return poly.every(([x, y]) => Math.hypot(x, y) < 19) ? poly : [];
}
function clip(poly, nx, ny, d) { const out = [], ins = ([x, y]) => nx * x + ny * y <= d + 1e-9; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], ia = ins(a), ib = ins(b); if (ia) out.push(a); if (ia !== ib) { const da = d - (nx * a[0] + ny * a[1]), db = d - (nx * b[0] + ny * b[1]), t = da / (da - db); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); } } return out; }
function drawPoly(g, poly, T, fill) { g.beginPath(); poly.forEach((p, i) => { const [x, y] = T(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); if (fill) g.fill(); g.stroke(); }
function dot(g, x, y, r, col) { if (!r) return; g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }

function drawIso(rec, h) {
  const c = $('iso'), g = c.getContext('2d'), W = c.width, H = c.height;
  g.fillStyle = '#0b0e13'; g.fillRect(0, 0, W, H);
  const poly = rec.footprint.polygon;
  if (poly.length < 3 || !h) { g.fillStyle = '#6e7681'; g.font = '15px system-ui'; g.fillText('Pas de volume reconstruit', 20, 30); return; }
  const bb = bbox(poly), maxR = Math.max(bb.w, bb.h, 3), s = (Math.min(W, H) * 0.42) / maxR;
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length, cy = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  // projection isométrique simple
  const iso = (x, y, z) => { const X = (x - cx), Y = (y - cy); return [W / 2 + (X - Y) * s * 0.8, H * 0.62 - (X + Y) * s * 0.42 - z * s]; };
  const base = poly.map((p) => iso(p[0], p[1], 0)), top = poly.map((p) => iso(p[0], p[1], h));
  // sol
  g.fillStyle = 'rgba(88,166,255,0.10)'; g.strokeStyle = '#2d333b'; path(g, base); g.fill(); g.stroke();
  // murs
  for (let i = 0; i < poly.length; i++) { const j = (i + 1) % poly.length; g.fillStyle = 'rgba(63,185,80,0.10)'; g.strokeStyle = '#3fb950'; g.beginPath(); g.moveTo(...base[i]); g.lineTo(...base[j]); g.lineTo(...top[j]); g.lineTo(...top[i]); g.closePath(); g.fill(); g.stroke(); }
  // plafond
  g.fillStyle = 'rgba(240,136,62,0.08)'; g.strokeStyle = '#3fb950'; path(g, top); g.fill(); g.stroke();
  // PC
  const d = iso(cx, cy, rec.deskZ || 1.0); g.fillStyle = '#f85149'; g.beginPath(); g.arc(d[0], d[1], 5, 0, 7); g.fill();
  g.fillStyle = '#8b949e'; g.font = '13px system-ui'; g.fillText(`${h.toFixed(2)} m`, top[0][0] + 6, (top[0][1] + base[0][1]) / 2);
}
function path(g, pts) { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.closePath(); }

function drawProfile(irs, fs) {
  const c = $('profile'), g = c.getContext('2d'), W = c.width, H = c.height;
  g.fillStyle = '#0b0e13'; g.fillRect(0, 0, W, H);
  const L = irs[0].env.length, mean = new Float32Array(L);
  for (const ir of irs) for (let i = 0; i < L; i++) mean[i] += ir.env[i] / irs.length;
  const maxR = 6; g.fillStyle = '#30363d'; g.font = '11px system-ui';
  for (let m = 0; m <= maxR; m++) { const x = (m / maxR) * W; g.fillRect(x, H - 8, 1, 8); g.fillText(m + ' m', Math.min(x + 3, W - 28), H - 11); }
  g.strokeStyle = '#58a6ff'; g.lineWidth = 2; g.beginPath();
  for (let i = 0; i < L; i++) { const x = (binToMeters(i, fs) / maxR) * W, y = H - 20 - Math.min(1, Math.log10(1 + 25 * mean[i]) / 1.4) * (H - 26); i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
}

$('run').onclick = async () => {
  $('run').disabled = true; $('status').textContent = 'Scan en cours…';
  try { $('mode').value === 'mic' ? await scanMic() : scanSim(); }
  catch (e) { $('status').textContent = 'Erreur : ' + e.message; }
  $('run').disabled = false;
};
$('mode').onchange();
