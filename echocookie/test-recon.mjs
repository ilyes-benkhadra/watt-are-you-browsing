// test-recon.mjs — boucle fermée : pièce simulée connue -> sonar -> plan reconstruit,
// erreur chiffrée sur les distances aux murs, les angles, la surface et la hauteur.
import { makeChirp, periodFor } from './sonar-core.js';
import { makeRectRoom, groundTruth, ArrayMicSim, MIC_ARRAYS } from './sim.js';
import { impulseResponses, reconstruct, detectEchoes } from './recon.js';

const fs = 48000, N = periodFor(fs), chirp = makeChirp(fs);
let ok = true;
const check = (c, m) => { console.log(`${c ? 'OK  ' : 'FAIL'} ${m}`); ok &&= c; };
const deg = (r) => (r * 180) / Math.PI;

// Moyenne complexe des RI sur plusieurs pings (stabilise).
function scan(room, dev, { micGeom = MIC_ARRAYS.square4, pings = 16, noise = 0.01, seed = 1 } = {}) {
  const mic = new ArrayMicSim(fs, N, chirp, room, dev, { micGeom, noise, latency: 800 + (seed % 1000), seed });
  let acc = null;
  for (let p = 0; p < pings; p++) {
    const irs = impulseResponses(mic.next(), fs, { chirp });
    if (!acc) acc = irs.map((ir) => ({ zr: Float32Array.from(ir.zr), zi: Float32Array.from(ir.zi), env: Float32Array.from(ir.env) }));
    else irs.forEach((ir, m) => ir.zr.forEach((_, i) => { acc[m].zr[i] += ir.zr[i]; acc[m].zi[i] += ir.zi[i]; acc[m].env[i] += ir.env[i]; }));
  }
  acc.forEach((a) => a.zr.forEach((_, i) => { a.zr[i] /= pings; a.zi[i] /= pings; a.env[i] /= pings; }));
  return reconstruct(acc, micGeom, fs);
}

// Associe chaque mur reconstruit au mur vrai le plus proche en angle.
function wallErrors(rec, gt) {
  const truth = gt.filter((g) => g.horiz > 0.9); // les 4 murs
  const errs = [];
  for (const t of truth) {
    let best = null, bd = 1e9;
    for (const w of rec.walls) { const da = Math.abs(angDiff(w.az, t.az)); if (da < bd) { bd = da; best = w; } }
    if (best) errs.push({ tag: t.tag, dRange: Math.abs(best.range - t.range), dAz: deg(bd), matched: bd < 0.35 });
  }
  return errs;
}
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

console.log('=== Reconstruction de pièces rectangulaires (réseau 4 micros) ===');
const cases = [
  { room: makeRectRoom(4.4, 5.2, 2.7), dev: { x: 0.72, y: 2.0, z: 1.14, yaw: 0.3 }, name: '4.4×5.2, PC décentré' },
  { room: makeRectRoom(3.4, 3.8, 2.5), dev: { x: 0.8, y: 2.09, z: 1.1, yaw: 0.6 }, name: '3.4×3.8, PC décentré' },
  { room: makeRectRoom(6, 4, 2.9), dev: { x: 2.16, y: 0.77, z: 1.23, yaw: -0.8 }, name: '6×4, PC près d’un mur' },
];
let allRange = [], allAz = [];
for (const [i, c] of cases.entries()) {
  const gt = groundTruth(c.room, c.dev), rec = scan(c.room, c.dev, { seed: 10 + i, micGeom: MIC_ARRAYS.square4 });
  const errs = wallErrors(rec, gt);
  const matched = errs.filter((e) => e.matched);
  const mr = matched.map((e) => e.dRange), ma = matched.map((e) => e.dAz);
  allRange.push(...mr); allAz.push(...ma);
  const trueArea = c.room.W * c.room.L, recArea = rec.footprint.area || 0;
  const h = rec.height.height, trueH = c.room.H;
  console.log(`\n${c.name}`);
  console.log(`  murs retrouvés : ${matched.length}/4`);
  console.log(`  erreur distance : ${mr.length ? (Math.max(...mr) * 100).toFixed(0) : '—'} cm max`);
  console.log(`  erreur angle    : ${ma.length ? Math.max(...ma).toFixed(0) : '—'}° max`);
  console.log(`  surface : vraie ${trueArea} m², estimée ${recArea.toFixed(1)} m² (${recArea ? (100 * Math.abs(recArea - trueArea) / trueArea).toFixed(0) : '—'} % d’écart)`);
  console.log(`  hauteur : vraie ${trueH} m, estimée ${h ? h.toFixed(2) + ' m' : '—'}`);
  console.log(`  plan fermé : ${rec.footprint.closed ? 'oui' : 'non'} (${rec.footprint.nWalls} murs distincts)`);
  check(matched.length >= 3, `  → au moins 3 murs retrouvés`);
  check(mr.every((e) => e < 0.3), `  → distances aux murs à <30 cm`);
  check(ma.every((e) => e < 12), `  → angles à <12°`);
  check(h && Math.abs(h - trueH) < 0.3, `  → hauteur à <30 cm`);
  if (rec.footprint.closed) check(Math.abs(recArea - trueArea) / trueArea < 0.2, `  → surface à <20 %`);
}
console.log(`\nGlobal : distance médiane ${median(allRange) * 100 | 0} cm, angle médian ${median(allAz) | 0}°`);

// --- Robustesse : 24 pièces aléatoires (positions bien séparées), bruit réaliste
console.log('\n=== Robustesse sur 24 pièces aléatoires ===');
let areaErr = [], distErr = [], azErr = [], hErr = [], full = 0;
for (let t = 0; t < 24; t++) {
  const W = 3 + rand(t) * 4, L = 3 + rand(t + 99) * 4, H = 2.4 + rand(t + 7) * 0.7;
  const dev = pickDev(W, L, H, t), room = makeRectRoom(W, L, H);
  const gt = groundTruth(room, dev), rec = scan(room, dev, { seed: 200 + t, noise: 0.015 });
  const m = wallErrors(rec, gt).filter((e) => e.matched);
  if (rec.footprint.closed && m.length >= 4) { full++; areaErr.push(100 * Math.abs(rec.footprint.area - W * L) / (W * L)); }
  distErr.push(...m.map((e) => e.dRange)); azErr.push(...m.map((e) => e.dAz));
  if (rec.height.height) hErr.push(Math.abs(rec.height.height - H));
}
console.log(`  plans complets (4 murs fermés) : ${full}/24`);
console.log(`  distance aux murs : médiane ${(median(distErr) * 100) | 0} cm, 90e pct ${(pct(distErr, 90) * 100) | 0} cm`);
console.log(`  angle : médiane ${median(azErr).toFixed(0)}°, 90e pct ${pct(azErr, 90).toFixed(0)}°`);
console.log(`  surface : erreur médiane ${median(areaErr).toFixed(0)} %`);
console.log(`  hauteur : erreur médiane ${(median(hErr) * 100) | 0} cm`);
check(full >= 20, '  → ≥20/24 plans complets');
check(median(distErr) < 0.12, '  → distance médiane <12 cm');
check(median(azErr) < 6, '  → angle médian <6°');
check(median(areaErr) < 12, '  → surface médiane <12 %');

// --- Limite honnête 1 : mur à la même distance que le sol/plafond (indiscernable)
console.log('\n=== Limite : mur à la même distance que le plafond ===');
const rC = makeRectRoom(4, 5, 2.7), dC = { x: 1.0, y: 2.5, z: 1.0, yaw: 0 }; // x0=1.0, plafond=1.7, mur xW? ; ici sol=1.0=x0 !
const recC = scan(rC, dC, { seed: 5 });
const mC = wallErrors(recC, groundTruth(rC, dC)).filter((e) => e.matched).length;
console.log(`  sol (1.0 m) et mur x0 (1.0 m) confondus -> ${mC}/4 murs ; attendu : un mur manquant/faussé.`);
check(mC < 4, '  → la coïncidence est bien une limite (pas 4/4), documentée');

// --- Limite honnête 2 : 1 seul micro -> distances ok, AUCUN angle
console.log('\n=== Limite : 1 seul micro ===');
const rec1 = scan(cases[0].room, cases[0].dev, { micGeom: [[0, 0, 0]], seed: 99 });
const echoes1 = detectEchoes1(cases[0].room, cases[0].dev);
check(rec1.walls.length === 0 && rec1.footprint.area === 0, 'aucun plan 2D possible (pas de TDOA)');
console.log(`  1 micro : ${echoes1} échos en distance détectés, mais 0 angle -> profil radar 1D seulement.`);

function detectEchoes1(room, dev) {
  const mic = new ArrayMicSim(fs, N, chirp, room, dev, { micGeom: [[0, 0, 0]], noise: 0.015, seed: 3 });
  let acc = null;
  for (let p = 0; p < 16; p++) { const ir = impulseResponses(mic.next(), fs, { chirp })[0]; if (!acc) acc = Float32Array.from(ir.env); else ir.env.forEach((_, i) => (acc[i] += ir.env[i])); }
  return detectEchoes([{ env: acc, zr: acc, zi: acc }], fs).length;
}
function pickDev(W, L, H, seed) {
  let best = -1, sol = { x: W / 2, y: L / 2, z: 1 };
  for (let i = 0; i < 1500; i++) {
    const x = 0.7 + rand(seed + i) * (W - 1.4), y = 0.7 + rand(seed + i + 500) * (L - 1.4), z = 0.8 + rand(seed + i + 900) * 0.45;
    const r = [x, W - x, y, L - y, z, H - z].sort((a, b) => a - b);
    let mg = 9; for (let k = 1; k < r.length; k++) mg = Math.min(mg, r[k] - r[k - 1]);
    if (mg > best) { best = mg; sol = { x, y, z, yaw: (rand(seed) - 0.5) * 2 }; }
  }
  return sol;
}
function rand(s) { s = (s * 2654435761) >>> 0; return ((s ^ (s >>> 15)) >>> 0) / 4294967296; }
function median(a) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }
function pct(a, p) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; }
process.exit(ok ? 0 : 1);
