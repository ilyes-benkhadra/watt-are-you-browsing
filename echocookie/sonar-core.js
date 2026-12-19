// sonar-core.js — DSP pur (navigateur + Node), aucune dépendance.
// Chirp ultrason périodique -> corrélation circulaire -> profil d'écho complexe
// -> empreinte de la pièce, détection de mouvement, fusion avec le Bluetooth.

export const SOUND_SPEED = 343; // m/s à ~20 °C

// ---------- FFT radix-2 en place ----------
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// Période de ping : puissance de 2 (~85 ms à 48 kHz => portée max ~7 m aller-retour).
export function periodFor(fs) { return fs > 60000 ? 8192 : 4096; }

// Chirp linéaire f0->f1, fenêtre de Hann (pas de "clic" audible).
export function makeChirp(fs, { f0 = 18000, f1 = 20500, dur = 0.01 } = {}) {
  const n = Math.round(fs * dur), out = new Float32Array(n);
  const k = (f1 - f0) / dur;
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    out[i] = w * Math.sin(2 * Math.PI * (f0 * t + 0.5 * k * t * t));
  }
  return out;
}

export const binToMeters = (bin, fs) => (bin * SOUND_SPEED) / (2 * fs);
export const metersToBin = (m, fs) => Math.round((m * 2 * fs) / SOUND_SPEED);

// Filtre adapté circulaire. Sortie : signal analytique complexe (enveloppe + phase).
export class Correlator {
  constructor(chirp, N) {
    this.N = N;
    this.cr = new Float64Array(N); this.ci = new Float64Array(N);
    this.cr.set(chirp); fft(this.cr, this.ci);
  }
  correlate(block) {
    const N = this.N, re = new Float64Array(N), im = new Float64Array(N);
    re.set(block.subarray ? block.subarray(0, N) : block.slice(0, N));
    fft(re, im);
    for (let k = 0; k < N; k++) {
      // X * conj(C), puis signal analytique (fréquences négatives à 0)
      const g = k === 0 || k === N / 2 ? 1 : k < N / 2 ? 2 : 0;
      const r = re[k] * this.cr[k] + im[k] * this.ci[k];
      const i = im[k] * this.cr[k] - re[k] * this.ci[k];
      re[k] = r * g; im[k] = i * g;
    }
    fft(re, im, true);
    return { re, im };
  }
}

// Aligne sur le trajet direct haut-parleur -> micro (pic max), normalise gain et phase.
// Le décalage est verrouillé : il ne bouge que si le pic direct se déplace vraiment.
export class Aligner {
  constructor(fs, maxRange = 5) { this.fs = fs; this.L = metersToBin(maxRange, fs); this.shift = null; }
  align({ re, im }) {
    const N = re.length;
    let k0 = 0, best = -1;
    for (let k = 0; k < N; k++) { const e = re[k] * re[k] + im[k] * im[k]; if (e > best) { best = e; k0 = k; } }
    if (this.shift === null || circDist(k0, this.shift, N) > 2) this.shift = k0;
    const s = this.shift, a = Math.hypot(re[s], im[s]) || 1;
    const pr = re[s] / a, pi = -im[s] / a; // dérotation par la phase du trajet direct
    const L = this.L, zr = new Float32Array(L), zi = new Float32Array(L), env = new Float32Array(L);
    for (let i = 0; i < L; i++) {
      const j = (s + i) % N;
      const r = (re[j] * pr - im[j] * pi) / a, q = (re[j] * pi + im[j] * pr) / a;
      zr[i] = r; zi[i] = q; env[i] = Math.hypot(r, q);
    }
    return { zr, zi, env };
  }
}
const circDist = (a, b, N) => { const d = Math.abs(a - b) % N; return Math.min(d, N - d); };

// ---------- Empreinte acoustique de la pièce ----------
// Profil d'écho moyen (0,25–4 m) -> 64 cases log -> centré-réduit.
export function fingerprint(meanEnv, fs, { rMin = 0.25, rMax = 4, bins = 64 } = {}) {
  const a = metersToBin(rMin, fs), b = Math.min(metersToBin(rMax, fs), meanEnv.length);
  // flou ~SMOOTH m : un écho qui bouge de 2 cm ne doit pas changer de case
  const env = blur(meanEnv, metersToBin(SMOOTH, fs));
  const fp = new Float32Array(bins), w = (b - a) / bins;
  for (let k = 0; k < bins; k++) {
    let m = 0;
    for (let i = Math.floor(a + k * w); i < Math.floor(a + (k + 1) * w); i++) m = Math.max(m, env[i]);
    fp[k] = Math.log10(m + 3e-3);
  }
  return zNorm(fp);
}
export let SMOOTH = 0.04;
export const setSmooth = (v) => (SMOOTH = v);
function blur(v, r) { // flou triangulaire de rayon r cases
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0, w = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(v.length - 1, i + r); j++) { const k = r + 1 - Math.abs(i - j); s += v[j] * k; w += k; }
    out[i] = s / w;
  }
  return out;
}
function zNorm(v) {
  let mu = 0; for (const x of v) mu += x; mu /= v.length;
  let sd = 0; for (const x of v) sd += (x - mu) ** 2; sd = Math.sqrt(sd / v.length) || 1;
  return Float32Array.from(v, (x) => (x - mu) / sd);
}
// Corrélation de Pearson, tolérante à ±maxShift cases (PC légèrement déplacé).
export function similarity(a, b, maxShift = 2) {
  let best = -1;
  for (let s = -maxShift; s <= maxShift; s++) {
    let sum = 0, n = 0;
    for (let i = Math.max(0, s); i < Math.min(a.length, b.length + s); i++) { sum += a[i] * b[i - s]; n++; }
    best = Math.max(best, sum / n);
  }
  return best;
}
export function matchRoom(fp, db) {
  return db.map((r) => ({ name: r.name, score: similarity(fp, Float32Array.from(r.fp)) }))
    .sort((x, y) => y.score - x.score);
}
export const MATCH_THRESHOLD = 0.75; // calé sur la simulation (voir test.mjs)

// ---------- Mouvement ----------
// Fond complexe lent ; tout ce qui change de phase/amplitude = quelque chose qui bouge.
export class MotionDetector {
  constructor(fs, { rMin = 0.3, alpha = 0.08, smooth = 0.3 } = {}) {
    Object.assign(this, { fs, alpha, smooth, i0: metersToBin(rMin, fs) });
    this.br = null;
  }
  push({ zr, zi }) {
    const L = zr.length;
    if (!this.br) { this.br = Float32Array.from(zr); this.bi = Float32Array.from(zi); this.m = new Float32Array(L); return { motion: this.m, targets: [] }; }
    for (let i = 0; i < L; i++) {
      const d = Math.hypot(zr[i] - this.br[i], zi[i] - this.bi[i]);
      this.m[i] = (1 - this.smooth) * this.m[i] + this.smooth * d;
      this.br[i] += this.alpha * (zr[i] - this.br[i]);
      this.bi[i] += this.alpha * (zi[i] - this.bi[i]);
    }
    return { motion: this.m, targets: this.targets() };
  }
  targets({ k = 6, sep = 0.4, max = 4 } = {}) {
    const m = this.m, s = this.i0, vals = Array.from(m.subarray(s)).sort((a, b) => a - b);
    const floor = vals[Math.floor(vals.length / 2)] || 1e-9, thr = Math.max(k * floor, 2e-3);
    const w = metersToBin(sep, this.fs), out = [];
    for (let i = s; i < m.length; i++) {
      if (m[i] < thr) continue;
      let peak = true;
      for (let j = Math.max(s, i - w); j < Math.min(m.length, i + w); j++) if (m[j] > m[i]) { peak = false; break; }
      if (peak) out.push({ range: binToMeters(i, this.fs), strength: m[i] / floor });
    }
    out.sort((a, b) => b.strength - a.strength);
    const top = out.slice(0, max);
    // les échos secondaires d'une même personne sont bien plus faibles : on les coupe
    return top.filter((t) => t.strength > 0.25 * (top[0]?.strength || 0));
  }
}

// ---------- Fusion avec le Bluetooth ----------
export function rssiToDistance(rssi, txPower = -59, n = 2.2) { return 10 ** ((txPower - rssi) / (10 * n)); }
export function deviceDistance(d) { return d.distance ?? rssiToDistance(d.rssi, d.txPower ?? -59); }

// Appariement glouton par distance au PC (sonar = 1 haut-parleur + 1 micro => distance seule).
export function fuse(targets, devices, tol = 1.0) {
  const devs = devices.map((d) => ({ ...d, dist: deviceDistance(d) }));
  const pairs = [];
  for (const t of targets) for (const d of devs) pairs.push({ t, d, err: Math.abs(t.range - d.dist) });
  pairs.sort((a, b) => a.err - b.err);
  const usedT = new Set(), usedD = new Set(), matched = [];
  for (const p of pairs) {
    if (p.err > tol || usedT.has(p.t) || usedD.has(p.d)) continue;
    usedT.add(p.t); usedD.add(p.d); matched.push(p);
  }
  return {
    matched,                                          // quelqu'un qui bouge, avec cet appareil
    ghosts: targets.filter((t) => !usedT.has(t)),     // quelqu'un qui bouge SANS appareil
    idle: devs.filter((d) => !usedD.has(d)),          // appareil immobile / posé / derrière un mur
  };
}
