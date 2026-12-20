// recon.js — reconstruire le plan de la pièce à partir du sonar multi-micros.
// Chaîne : filtre adapté par micro -> réponse impulsionnelle complexe -> détection
// des échos forts (= surfaces) -> angle de chaque écho par TDOA (GCC-PHAT entre
// micros) -> chaque écho (distance, angle) = un mur -> polygone. Sol/plafond
// (angle horizontal ~0) -> hauteur sous plafond.
import { fft, Correlator, Aligner, metersToBin, binToMeters, SOUND_SPEED } from './sonar-core.js';

// ---------- GCC-PHAT : décalage temporel (en échantillons) entre deux signaux ----------
// Robuste et SANS repliement spatial : on travaille sur l'enveloppe de corrélation
// large bande, pas sur la phase d'une porteuse (qui, elle, replie dès >λ/2).
export function gccPhat(a, b, maxLag) {
  const N = a.length, re = new Float64Array(N), im = new Float64Array(N);
  const br = new Float64Array(N), bi = new Float64Array(N);
  re.set(a); br.set(b); fft(re, im); fft(br, bi);
  const cr = new Float64Array(N), ci = new Float64Array(N);
  let maxMag = 1e-12;
  for (let k = 0; k < N; k++) { const r = re[k] * br[k] + im[k] * bi[k], i = im[k] * br[k] - re[k] * bi[k]; const m = Math.hypot(r, i); if (m > maxMag) maxMag = m; }
  const eps = 0.15 * maxMag; // PHAT régularisé : ne blanchit pas les bins ~vides (signal bande étroite)
  for (let k = 0; k < N; k++) {
    const r = re[k] * br[k] + im[k] * bi[k], i = im[k] * br[k] - re[k] * bi[k];
    const mag = Math.hypot(r, i) + eps; cr[k] = r / mag; ci[k] = i / mag;
  }
  fft(cr, ci, true);
  // cherche le pic dans [-maxLag, maxLag]
  let best = -Infinity, bl = 0;
  for (let l = -maxLag; l <= maxLag; l++) {
    const idx = (l + N) % N, v = cr[idx];
    if (v > best) { best = v; bl = l; }
  }
  // raffinement sous-échantillon (parabole sur 3 points)
  const y0 = cr[(bl - 1 + N) % N], y1 = cr[(bl + N) % N], y2 = cr[(bl + 1 + N) % N];
  const denom = y0 - 2 * y1 + y2;
  const frac = denom ? (0.5 * (y0 - y2)) / denom : 0;
  return { lag: bl + (Math.abs(frac) < 1 ? frac : 0), peak: best };
}

// ---------- DOA : azimut d'une onde plane depuis les TDOA par paires ----------
// τ_mn = (p_m - p_n)·û / c  ->  moindres carrés sur û=(cosθ,sinθ) contraint ||û||=1.
export function doaFromTdoas(micGeom, tdoas) {
  // Construit A·u = c  avec u=(ux,uy), lignes = paires.
  let Axx = 0, Axy = 0, Ayy = 0, bx = 0, by = 0;
  for (const { i, j, tau } of tdoas) {
    const dx = micGeom[i][0] - micGeom[j][0], dy = micGeom[i][1] - micGeom[j][1];
    const c = -tau * SOUND_SPEED;           // (p_i - p_j)·û = c (signe calé sur test mur unique)
    Axx += dx * dx; Axy += dx * dy; Ayy += dy * dy; bx += dx * c; by += dy * c;
  }
  const det = Axx * Ayy - Axy * Axy, tr = Axx + Ayy;
  // Conditionnement : un réseau ALIGNÉ (tous les micros sur une droite) est
  // singulier -> il ne donne que l'angle le long de son axe (cône), pas le 2D.
  const rank2 = tr > 0 && det / (tr * tr) > 0.02;
  if (rank2) {
    const ux = (Ayy * bx - Axy * by) / det, uy = (-Axy * bx + Axx * by) / det;
    const n = Math.hypot(ux, uy) || 1e-9;
    return { az: Math.atan2(uy / n, ux / n), horiz: Math.min(1, n), ambiguous: false };
  }
  if (tr < 1e-12) return null;
  // Rang 1 : projette sur l'axe du réseau. On récupère cos(angle/axe) -> az ambigu (±).
  const ax = Math.sqrt(Axx), ay = Axx > Ayy ? Axy / (ax || 1e-9) : Math.sqrt(Ayy); // direction d'axe approx
  const axis = Axx >= Ayy ? [1, Axy / (Axx || 1e-9)] : [Axy / (Ayy || 1e-9), 1];
  const an = Math.hypot(axis[0], axis[1]) || 1e-9; axis[0] /= an; axis[1] /= an;
  const along = (bx * axis[0] + by * axis[1]) / (Axx * axis[0] * axis[0] + 2 * Axy * axis[0] * axis[1] + Ayy * axis[1] * axis[1] || 1e-9);
  const comp = Math.max(-1, Math.min(1, along));         // cos de l'angle à l'axe
  const horiz = Math.min(1, Math.abs(comp));
  const az = Math.atan2(Math.sqrt(Math.max(0, 1 - comp * comp)), comp); // une des deux solutions
  return { az: az * Math.sign(axis[1] || 1), horiz, ambiguous: true };
}

// ---------- Réponses impulsionnelles complexes, une par micro ----------
// IMPORTANT pour la DOA : tous les micros sont alignés sur UNE référence commune
// (le trajet direct du micro 0), ce qui préserve les délais inter-micros. Si on
// alignait chaque micro sur lui-même, on effacerait justement l'info d'angle.
export function impulseResponses(blocks, fs, { chirp, maxRange = 6 }) {
  const N = blocks[0].length, corr = new Correlator(chirp, N);
  const raw = blocks.map((b) => corr.correlate(b));
  // trajet direct commun = pic d'énergie du micro 0
  let s = 0, best = -1;
  for (let k = 0; k < N; k++) { const e = raw[0].re[k] ** 2 + raw[0].im[k] ** 2; if (e > best) { best = e; s = k; } }
  const L = metersToBin(maxRange, fs);
  return raw.map(({ re, im }) => {
    const a = Math.hypot(re[s], im[s]) || 1, pr = re[s] / a, pi = -im[s] / a;
    const zr = new Float32Array(L), zi = new Float32Array(L), env = new Float32Array(L);
    for (let i = 0; i < L; i++) {
      const j = (s + i) % N, r = (re[j] * pr - im[j] * pi) / a, q = (re[j] * pi + im[j] * pr) / a;
      zr[i] = r; zi[i] = q; env[i] = Math.hypot(r, q);
    }
    return { zr, zi, env };
  });
}

// ---------- Détection des échos (surfaces) dans le profil moyen ----------
export function detectEchoes(irs, fs, { rMin = 0.4, maxRange = 6, maxSurfaces = 12, sep = 0.12 } = {}) {
  const L = irs[0].env.length, mean = new Float32Array(L);
  for (const ir of irs) for (let i = 0; i < L; i++) mean[i] += ir.env[i] / irs.length;
  const i0 = metersToBin(rMin, fs), w = metersToBin(sep, fs);
  const sorted = Array.from(mean.subarray(i0)).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)] || 1e-9, thr = Math.max(3 * med, 1e-3);
  const peaks = [];
  for (let i = i0; i < L; i++) {
    if (mean[i] < thr) continue;
    let top = true;
    for (let j = Math.max(i0, i - w); j <= Math.min(L - 1, i + w); j++) if (mean[j] > mean[i]) { top = false; break; }
    if (top) peaks.push({ bin: i, range: binToMeters(i, fs), strength: mean[i] / med });
  }
  return peaks.sort((a, b) => b.strength - a.strength).slice(0, maxSurfaces);
}

// ---------- Angle d'UN écho : position sous-échantillon du pic par micro -> TDOA ----------
// Les micros étant alignés sur une référence commune, la différence de position
// du pic d'écho entre deux micros EST le TDOA. Localisation sous-bin par parabole.
export function echoDoa(irs, micGeom, bin, fs, { win = 0.08 } = {}) {
  const L = irs[0].env.length, half = Math.max(2, metersToBin(win, fs));
  const pos = irs.map((ir) => subBinPeak(ir.env, bin, half, L));
  const tdoas = [];
  for (let i = 0; i < micGeom.length; i++) for (let j = i + 1; j < micGeom.length; j++)
    tdoas.push({ i, j, tau: (pos[i] - pos[j]) / fs });
  return doaFromTdoas(micGeom, tdoas);
}
// pic d'enveloppe le plus proche de `bin`, raffiné à la parabole sur 3 points.
function subBinPeak(env, bin, half, L) {
  let k = bin, best = -1;
  for (let i = Math.max(1, bin - half); i < Math.min(L - 1, bin + half); i++) if (env[i] > best) { best = env[i]; k = i; }
  const y0 = env[k - 1] || 0, y1 = env[k], y2 = env[k + 1] || 0, den = y0 - 2 * y1 + y2;
  return k + (den ? (0.5 * (y0 - y2)) / den : 0);
}

// ---------- Tout assembler : échos -> murs + objets + hauteur ----------
export function reconstruct(irs, micGeom, fs, opts = {}) {
  const echoes = detectEchoes(irs, fs, opts);
  const horiz = [], vertical = [];
  for (const e of echoes) {
    const d = echoDoa(irs, micGeom, e.bin, fs, opts);
    if (!d) continue;
    const p = [e.range * Math.cos(d.az), e.range * Math.sin(d.az)];
    const rec = { range: e.range, az: d.az, horiz: d.horiz, strength: e.strength, ambiguous: d.ambiguous, p };
    (d.horiz < 0.45 ? vertical : horiz).push(rec);
  }
  // Mur vs objet : un MUR borne la pièce -> tous les autres réflecteurs sont de
  // son côté proche (n·p ≤ d). Un OBJET interne a des réflecteurs au-delà (le mur
  // derrière lui). On compte les « dépassements » : 0 -> mur, sinon -> objet.
  const walls = [], objects = [];
  for (const h of horiz) {
    const nx = Math.cos(h.az), ny = Math.sin(h.az);
    let beyond = 0;
    for (const o of horiz) if (o !== h && nx * o.p[0] + ny * o.p[1] > h.range + 0.3) beyond++;
    (beyond === 0 ? walls : objects).push(h);
  }
  const maxBox = Math.max(4, ...walls.map((w) => w.range)) * 2;
  const fp = footprint(walls, { maxBox });
  // on ne garde comme objets que ceux réellement À L'INTÉRIEUR du plan reconstruit
  const inside = fp.closed ? objects.filter((o) => pointInPoly(o.p, fp.polygon)) : objects;
  return { walls, objects: inside, vertical, height: estimateHeight(vertical), footprint: fp };
}
function pointInPoly(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (((yi > pt[1]) !== (yj > pt[1])) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// Sol + plafond : leurs deux distances s'additionnent = hauteur sous plafond.
export function estimateHeight(vertical) {
  if (vertical.length < 2) return vertical.length === 1 ? { height: null, note: 'une seule surface horizontale vue' } : { height: null, note: 'pas de sol/plafond détecté' };
  const d = vertical.map((v) => v.range).sort((a, b) => a - b);
  return { height: d[0] + d[1], deskToFloor: d[0], note: 'sol+plafond' };
}

// Reconstruction robuste (type Dokmanić) : la pièce est l'INTERSECTION des
// demi-plans « en deçà de chaque mur ». Chaque mur de normale n (vers le mur) à
// distance d donne la contrainte n·x ≤ d. On part d'une grande boîte et on la
// rogne mur par mur (Sutherland–Hodgman). Un mur manquant laisse ce côté borné
// par la boîte -> surface surestimée, signalée par le niveau de confiance.
export function footprint(walls, { maxBox = 8 } = {}) {
  const uniq = mergeByAzimuth(walls);
  if (uniq.length < 3) return { polygon: [], walls: uniq, area: 0, closed: false, nWalls: uniq.length };
  let poly = [[-maxBox, -maxBox], [maxBox, -maxBox], [maxBox, maxBox], [-maxBox, maxBox]];
  for (const w of uniq) poly = clipHalfPlane(poly, Math.cos(w.az), Math.sin(w.az), w.range);
  const closed = poly.length >= 3 && uniq.length >= 3 && poly.every(([x, y]) => Math.hypot(x, y) < maxBox - 1e-3);
  return { polygon: poly, walls: uniq, area: poly.length >= 3 ? polyArea(poly) : 0, closed, nWalls: uniq.length };
}
// Fusionne les murs de même direction (garde le plus fort), évite les doublons.
function mergeByAzimuth(walls, tol = 0.3) {
  const out = [];
  for (const w of walls.slice().sort((a, b) => b.strength - a.strength)) {
    if (!out.some((o) => Math.abs(angWrap(o.az - w.az)) < tol)) out.push(w);
  }
  return out;
}
const angWrap = (d) => { while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
// Garde la partie du polygone telle que nx·x + ny·y ≤ d.
function clipHalfPlane(poly, nx, ny, d) {
  const out = [], inside = ([x, y]) => nx * x + ny * y <= d + 1e-9;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], ia = inside(a), ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      const da = d - (nx * a[0] + ny * a[1]), db = d - (nx * b[0] + ny * b[1]), t = da / (da - db);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}
function polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; s += x1 * y2 - x2 * y1; } return Math.abs(s) / 2; }

// ============================================================================
//  Suivi temps réel : personnes qui bougent, position (distance + angle) par ping
// ============================================================================
// Fond complexe lent par micro ; ce qui s'en écarte = mouvement. Les pics du
// signal de mouvement donnent la distance, et leur décalage entre micros l'angle.
export class MultiMicTracker {
  constructor(micGeom, fs, { rMin = 0.6, maxRange = 6, alpha = 0.06, sepM = 0.4, maxT = 5 } = {}) {
    Object.assign(this, { micGeom, fs, rMin, maxRange, alpha, sepM, maxT });
    this.bg = null; this.tracks = []; this.nextId = 1;
  }
  // irs : RI complexes par micro (impulseResponses, référence commune). -> cibles + pistes.
  push(irs) {
    const M = irs.length, L = irs[0].zr.length;
    if (!this.bg) { this.bg = irs.map((ir) => ({ r: Float32Array.from(ir.zr), i: Float32Array.from(ir.zi) })); return { targets: [], tracks: [] }; }
    // mouvement complexe par micro + magnitude moyenne
    const mo = irs.map((ir, m) => { const a = new Float32Array(L); for (let k = 0; k < L; k++) a[k] = Math.hypot(ir.zr[k] - this.bg[m].r[k], ir.zi[k] - this.bg[m].i[k]); return a; });
    const mean = new Float32Array(L); for (let k = 0; k < L; k++) { let s = 0; for (let m = 0; m < M; m++) s += mo[m][k]; mean[k] = s / M; }
    // détection des pics de mouvement
    const i0 = metersToBin(this.rMin, fs(this)), w = metersToBin(this.sepM, fs(this)), fss = this.fs;
    const sorted = Array.from(mean.subarray(i0)).sort((a, b) => a - b), med = sorted[sorted.length >> 1] || 1e-9, thr = Math.max(5 * med, 2e-3);
    const peaks = [];
    for (let k = i0; k < L; k++) { if (mean[k] < thr) continue; let top = true; for (let j = Math.max(i0, k - w); j <= Math.min(L - 1, k + w); j++) if (mean[j] > mean[k]) { top = false; break; } if (top) peaks.push({ bin: k, strength: mean[k] / med }); }
    peaks.sort((a, b) => b.strength - a.strength);
    let targets = [];
    for (const pk of peaks.slice(0, this.maxT)) {
      const d = doaFromArrays(mo, this.micGeom, pk.bin, fss);
      const range = binToMeters(pk.bin, fss), az = d ? d.az : 0;
      targets.push({ range, az, horiz: d ? d.horiz : 0, ambiguous: d ? d.ambiguous : true, strength: pk.strength, x: range * Math.cos(az), y: range * Math.sin(az) });
    }
    // une personne peut donner 2 pics voisins : on fusionne les cibles proches (< 0,6 m).
    const merged = [];
    for (const t of targets) { if (!merged.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < 0.6)) merged.push(t); }
    targets = merged;
    // mise à jour du fond (lent)
    for (let m = 0; m < M; m++) for (let k = 0; k < L; k++) { this.bg[m].r[k] += this.alpha * (irs[m].zr[k] - this.bg[m].r[k]); this.bg[m].i[k] += this.alpha * (irs[m].zi[k] - this.bg[m].i[k]); }
    this.associate(targets);
    return { targets, tracks: this.tracks };
  }
  // association plus proche voisin -> pistes persistantes avec lissage et traînée
  associate(targets) {
    for (const t of this.tracks) t.seen = false;
    for (const tg of targets) {
      const x = tg.range * Math.cos(tg.az), y = tg.range * Math.sin(tg.az);
      let best = null, bd = 0.8;
      for (const tr of this.tracks) if (!tr.seen) { const d = Math.hypot(tr.x - x, tr.y - y); if (d < bd) { bd = d; best = tr; } }
      if (best) { best.x += 0.5 * (x - best.x); best.y += 0.5 * (y - best.y); best.seen = true; best.miss = 0; best.hits++; best.trail.push([best.x, best.y]); if (best.trail.length > 25) best.trail.shift(); }
      else this.tracks.push({ id: this.nextId++, x, y, seen: true, miss: 0, hits: 1, trail: [[x, y]] });
    }
    for (const tr of this.tracks) if (!tr.seen) tr.miss++;
    this.tracks = this.tracks.filter((tr) => tr.miss < 8);
    // fusionne deux pistes qui se sont collées (garde la plus ancienne/sûre)
    for (let i = 0; i < this.tracks.length; i++) for (let j = this.tracks.length - 1; j > i; j--) {
      const a = this.tracks[i], b = this.tracks[j];
      if (Math.hypot(a.x - b.x, a.y - b.y) < 0.5) { a.hits = Math.max(a.hits, b.hits); this.tracks.splice(j, 1); }
    }
  }
}
const fs = (self) => self.fs;
// DOA à un bin donné à partir d'un tableau-par-micro (mouvement ou enveloppe).
function doaFromArrays(arrs, micGeom, bin, fss, win = 0.08) {
  const L = arrs[0].length, half = Math.max(2, metersToBin(win, fss));
  const pos = arrs.map((a) => subBinPeak(a, bin, half, L));
  const tdoas = [];
  for (let i = 0; i < micGeom.length; i++) for (let j = i + 1; j < micGeom.length; j++) tdoas.push({ i, j, tau: (pos[i] - pos[j]) / fss });
  return doaFromTdoas(micGeom, tdoas);
}
