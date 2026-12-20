// test-live.mjs — suivi temps réel : des personnes marchent sur des trajets connus,
// on vérifie que les pistes collent à la vérité terrain au fil des pings.
import { makeChirp, periodFor } from './sonar-core.js';
import { makeRectRoom, ArrayMicSim, MIC_ARRAYS } from './sim.js';
import { impulseResponses, MultiMicTracker } from './recon.js';

const fs = 48000, N = periodFor(fs), chirp = makeChirp(fs);
let ok = true; const check = (c, m) => { console.log(`${c ? 'OK  ' : 'FAIL'} ${m}`); ok &&= c; };

const room = makeRectRoom(4.4, 5.2, 2.7), dev = { x: 0.72, y: 2.0, z: 1.14, yaw: 0 };
const mic = new ArrayMicSim(fs, N, chirp, room, dev, { micGeom: MIC_ARRAYS.square4, noise: 0.012, seed: 4 });
const tracker = new MultiMicTracker(MIC_ARRAYS.square4, fs);
// deux personnes, trajets connus (repère monde)
const A = (t) => ({ x: 1.6 + 0.9 * Math.sin(t * 0.7), y: 2.6, z: 1.0, size: 0.6 });
const B = (t) => ({ x: 2.8, y: 2.2 + 0.8 * Math.sin(t * 0.5 + 1), z: 1.0, size: 0.6 });

let errA = [], errB = [], confFrames = 0, frames = 0;
const t0 = 0;
for (let p = 0; p < 120; p++) {
  const t = p * N / fs;
  mic.objects = [A(t), B(t)];
  const { tracks } = tracker.push(impulseResponses(mic.next(), fs, { chirp }));
  if (p < 20) continue; // laisser le fond se stabiliser
  frames++;
  const conf = tracks.filter((k) => k.hits >= 3).map((k) => [k.x + dev.x, k.y + dev.y]);
  if (conf.length >= 2) confFrames++;
  const ga = A(t), gb = B(t);
  const na = nearest(conf, [ga.x, ga.y]), nb = nearest(conf, [gb.x, gb.y]);
  if (na) errA.push(na); if (nb) errB.push(nb);
}
console.log(`frames exploitées : ${frames}, avec ≥2 pistes confirmées : ${confFrames} (${(100 * confFrames / frames) | 0} %)`);
console.log(`erreur position A : médiane ${(median(errA) * 100) | 0} cm`);
console.log(`erreur position B : médiane ${(median(errB) * 100) | 0} cm`);
check(confFrames / frames > 0.8, 'les 2 personnes suivies >80 % du temps');
check(median(errA) < 0.4 && median(errB) < 0.4, 'position suivie à <40 cm (médiane)');

// pièce vide -> aucune piste confirmée
const mic2 = new ArrayMicSim(fs, N, chirp, room, dev, { micGeom: MIC_ARRAYS.square4, noise: 0.012, seed: 9 });
const tr2 = new MultiMicTracker(MIC_ARRAYS.square4, fs); mic2.objects = [];
let confirmedEmpty = 0;
for (let p = 0; p < 60; p++) { const { tracks } = tr2.push(impulseResponses(mic2.next(), fs, { chirp })); if (p > 20 && tracks.some((k) => k.hits >= 3)) confirmedEmpty++; }
check(confirmedEmpty === 0, `pièce vide : 0 fausse piste confirmée (${confirmedEmpty})`);

function nearest(pts, g) { if (!pts.length) return null; let b = 1e9; for (const p of pts) b = Math.min(b, Math.hypot(p[0] - g[0], p[1] - g[1])); return b < 1.0 ? b : null; }
function median(a) { if (!a.length) return 9; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }
process.exit(ok ? 0 : 1);
