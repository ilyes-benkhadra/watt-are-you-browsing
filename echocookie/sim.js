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
