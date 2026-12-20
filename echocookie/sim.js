// sim.js — pièces virtuelles : génère exactement ce que le micro entendrait
// (trajet direct + échos des murs/meubles + personnes qui bougent + bruit),
// pour tester toute la chaîne sans matériel.
import { fft, SOUND_SPEED } from './sonar-core.js';

export function rng(seed) { // mulberry32, reproductible
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

// Une pièce = liste de réflecteurs {r (m), g}. Murs forts, meubles plus faibles.
export function makeRoom(seed, name = `Pièce ${seed}`) {
  const r = rng(seed), refl = [];
  const walls = 3 + Math.floor(r() * 3);
  for (let i = 0; i < walls; i++) refl.push({ r: 0.6 + r() * 3.2, g: 0.25 + r() * 0.35 });
  const furn = 5 + Math.floor(r() * 8);
  for (let i = 0; i < furn; i++) refl.push({ r: 0.3 + r() * 3.5, g: 0.04 + r() * 0.15 });
  return { name, refl };
}

// Revisite de la même pièce : PC reposé un peu ailleurs, objets bougés, volume différent.
export function revisit(room, seed, { pos = 0.015, gain = 0.12, clutter = true } = {}) {
  const r = rng(seed);
  const refl = room.refl.map((x) => ({ r: x.r + gauss(r) * pos, g: x.g * (1 + gauss(r) * gain) }));
  if (clutter && r() < 0.5) refl.push({ r: 0.4 + r() * 3, g: 0.03 + r() * 0.06 }); // un sac posé...
  return { name: room.name, refl };
}

// Simulateur de micro : rend des blocs de N échantillons (une période de ping chacun).
export class MicSim {
  constructor(fs, N, chirp, { latency = 1234, noise = 0.004, volume = 1, seed = 1 } = {}) {
    Object.assign(this, { fs, N, latency, noise, volume, t: 0, r: rng(seed) });
    this.cr = new Float64Array(N); this.ci = new Float64Array(N);
    this.cr.set(chirp); fft(this.cr, this.ci);
    this.scene = { refl: [], people: [] };
  }
  // people : [{ path: (tSec) => distance m, g }]
  setScene(room, people = []) { this.scene = { refl: room.refl, people }; }
  next() {
    const { N, fs } = this, tSec = this.t * N / fs; this.t++;
    const paths = [{ d: 0, g: 2 }]; // trajet direct : HP et micro à ~10 cm, c'est le plus fort
    for (const x of this.scene.refl) paths.push({ d: (2 * x.r) / SOUND_SPEED, g: x.g / Math.max(x.r, 0.3) });
    for (const p of this.scene.people) {
      const dist = p.path(tSec) + 0.004 * Math.sin(2 * Math.PI * 0.25 * tSec); // + respiration
      paths.push({ d: (2 * dist) / SOUND_SPEED, g: p.g / Math.max(dist, 0.3) });
    }
    const re = new Float64Array(N), im = new Float64Array(N), lat = this.latency / fs;
    for (let k = 0; k < N; k++) {
      const f = (k <= N / 2 ? k : k - N) * fs / N;
      let hr = 0, hi = 0;
      for (const p of paths) { const ph = -2 * Math.PI * f * (p.d + lat); hr += p.g * Math.cos(ph); hi += p.g * Math.sin(ph); }
      re[k] = (this.cr[k] * hr - this.ci[k] * hi) * this.volume;
      im[k] = (this.cr[k] * hi + this.ci[k] * hr) * this.volume;
    }
    fft(re, im, true);
    const out = new Float32Array(N);
    for (let i = 0; i < N; i++) out[i] = re[i] + gauss(this.r) * this.noise;
    return out;
  }
}

// ============================================================================
//  Reconstruction : pièce rectangulaire 3D + réseau de micros (vérité terrain)
// ============================================================================
// Modèle image-source d'ordre 1 : 6 surfaces (4 murs + sol + plafond).
// Chaque surface = une image-miroir du haut-parleur ; l'écho arrive de sa
// direction. Les micros, écartés de quelques cm, voient des délais légèrement
// différents (TDOA) -> c'est ça qui donne l'angle.

export function rot2(a) { const c = Math.cos(a), s = Math.sin(a); return (x, y) => [c * x - s * y, s * x + c * y]; }

// Géométrie de micros courante sur un portable : barrette horizontale.
export const MIC_ARRAYS = {
  linear2: [[-0.075, 0, 0], [0.075, 0, 0]],                         // 2 micros, 15 cm
  linear4: [[-0.11, 0, 0], [-0.037, 0, 0], [0.037, 0, 0], [0.11, 0, 0]], // 4 micros, 22 cm
  square4: [[-0.08, -0.06, 0], [0.08, -0.06, 0], [-0.08, 0.06, 0], [0.08, 0.06, 0]],
};

// room: { W, L, H, refl? }  device: { x, y, z, yaw }
export function makeRectRoom(W, L, H, { reflect = 0.55 } = {}) { return { W, L, H, reflect }; }

export function imageSources(room, dev) {
  const { W, L, H } = room, { x, y, z } = dev;
  // [position monde 3D, type, gain relatif] ; ordre 1 uniquement
  return [
    { p: [-x, y, z], kind: 'wall', tag: 'x0' },
    { p: [2 * W - x, y, z], kind: 'wall', tag: 'xW' },
    { p: [x, -y, z], kind: 'wall', tag: 'y0' },
    { p: [x, 2 * L - y, z], kind: 'wall', tag: 'yL' },
    { p: [x, y, -z], kind: 'floor', tag: 'floor' },
    { p: [x, y, 2 * H - z], kind: 'ceil', tag: 'ceil' },
  ];
}

// Vérité terrain, en repère APPAREIL (ce que la reconstruction doit retrouver).
// Pour chaque surface : distance perpendiculaire (= range attendu) et azimut.
export function groundTruth(room, dev, micGeom = MIC_ARRAYS.linear4) {
  const srcs = imageSources(room, dev), spk = [dev.x, dev.y, dev.z];
  const inv = rot2(-dev.yaw);
  return srcs.map((s) => {
    const dx = s.p[0] - dev.x, dy = s.p[1] - dev.y, dz = s.p[2] - dev.z;
    const [lx, ly] = inv(dx, dy);               // repère appareil (yaw retiré)
    const range = Math.hypot(dx, dy, dz) / 2;   // distance perpendiculaire à la surface
    const az = Math.atan2(ly, lx);              // azimut vrai
    const horiz = Math.hypot(dx, dy) / Math.hypot(dx, dy, dz); // 1=mural, ~0=sol/plafond
    return { tag: s.tag, kind: s.kind, range, az, horiz };
  });
}

export class ArrayMicSim {
  constructor(fs, N, chirp, room, dev, { micGeom = MIC_ARRAYS.linear4, noise = 0.004, latency = 1000, seed = 1, objects = [] } = {}) {
    Object.assign(this, { fs, N, room, dev, noise, latency, objects });
    this.M = micGeom.length; this.r = rng(seed);
    const R = rot2(dev.yaw);
    this.spk = [dev.x, dev.y, dev.z];
    this.mics = micGeom.map(([mx, my, mz]) => { const [wx, wy] = R(mx, my); return [dev.x + wx, dev.y + wy, dev.z + mz]; });
    this.cr = new Float64Array(N); this.ci = new Float64Array(N); this.cr.set(chirp); fft(this.cr, this.ci);
    this.t = 0;
  }
  // Rend M blocs (un par micro) pour un ping.
  next() {
    const { N, fs, room, dev } = this, lat = this.latency / fs;
    // image-sources (murs/sol/plafond) : délai = dist(micro, image)
    const srcs = [{ p: this.spk, kind: 'direct', g: 2 }];
    for (const s of imageSources(room, dev)) {
      const refl = s.kind === 'wall' ? room.reflect : s.kind === 'floor' ? 0.5 : 0.45;
      srcs.push({ p: s.p, kind: s.kind, g: refl });
    }
    // objets internes : réflecteur ponctuel, délai = dist(hp,obj)+dist(obj,micro)
    const objs = this.objects.map((o) => ({ pos: [o.x, o.y, o.z ?? dev.z], size: o.size ?? 0.3 }));
    const out = [];
    for (let m = 0; m < this.M; m++) {
      const mic = this.mics[m], re = new Float64Array(N), im = new Float64Array(N);
      for (let k = 0; k < N; k++) {
        const f = (k <= N / 2 ? k : k - N) * fs / N;
        let hr = 0, hi = 0;
        for (const s of srcs) {
          const d = dist(mic, s.p) / 343 + lat, g = s.kind === 'direct' ? s.g : s.g / Math.max(dist(mic, s.p), 0.5);
          const ph = -2 * Math.PI * f * d; hr += g * Math.cos(ph); hi += g * Math.sin(ph);
        }
        for (const o of objs) {
          const path = dist(this.spk, o.pos) + dist(mic, o.pos), d = path / 343 + lat;
          const g = (o.size * room.reflect) / Math.max(path * path / 4, 0.3);
          const ph = -2 * Math.PI * f * d; hr += g * Math.cos(ph); hi += g * Math.sin(ph);
        }
        re[k] = this.cr[k] * hr - this.ci[k] * hi; im[k] = this.cr[k] * hi + this.ci[k] * hr;
      }
      fft(re, im, true);
      const sig = new Float32Array(N);
      for (let i = 0; i < N; i++) sig[i] = re[i] + gauss(this.r) * this.noise;
      out.push(sig);
    }
    this.t++;
    return out; // [Float32Array x M]
  }
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Vérité terrain des objets, en repère APPAREIL : distance + azimut attendus.
export function groundTruthObjects(dev, objects) {
  const inv = rot2(-dev.yaw);
  return objects.map((o) => {
    const dx = o.x - dev.x, dy = o.y - dev.y, dz = (o.z ?? dev.z) - dev.z;
    const [lx, ly] = inv(dx, dy);
    return { range: Math.hypot(dx, dy, dz), az: Math.atan2(ly, lx), size: o.size ?? 0.3 };
  });
}
