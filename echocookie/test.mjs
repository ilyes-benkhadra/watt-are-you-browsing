// test.mjs — node test.mjs : chiffres de la simulation (empreinte + mouvement + fusion)
import { makeChirp, periodFor, Correlator, Aligner, fingerprint, matchRoom, similarity,
  MotionDetector, fuse, MATCH_THRESHOLD } from './sonar-core.js';
import { makeRoom, revisit, MicSim } from './sim.js';

const fs = 48000, N = periodFor(fs), chirp = makeChirp(fs), corr = new Correlator(chirp, N);
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${msg}`); ok &&= cond; };

function measure(room, seed, pings = 12, opts = {}) {
  const mic = new MicSim(fs, N, chirp, { seed, latency: 500 + seed % 2000, volume: 0.5 + (seed % 7) / 10, noise: 0.02, ...opts });
  mic.setScene(room);
  const al = new Aligner(fs), acc = new Float32Array(al.L);
  for (let p = 0; p < pings; p++) { const { env } = al.align(corr.correlate(mic.next())); env.forEach((v, i) => (acc[i] += v / pings)); }
  return fingerprint(acc, fs);
}

// 1) Pièce = cookie : 8 pièces enregistrées une fois, 15 revisites chacune
const rooms = Array.from({ length: 8 }, (_, i) => makeRoom(100 + i, `Pièce ${i + 1}`));
const db = rooms.map((r, i) => ({ name: r.name, fp: Array.from(measure(r, 1 + i)) }));
let hit = 0, tot = 0, genuine = [], impostor = [];
for (const [i, r] of rooms.entries()) for (let v = 0; v < 15; v++) {
  const fp = measure(revisit(r, 1000 * i + v), 50 + 31 * i + v);
  const res = matchRoom(fp, db);
  tot++; if (res[0].name === r.name && res[0].score >= MATCH_THRESHOLD) hit++;
  for (const x of res) (x.name === r.name ? genuine : impostor).push(x.score);
}
const fa = impostor.filter((s) => s >= MATCH_THRESHOLD).length;
console.log(`score même pièce: min ${Math.min(...genuine).toFixed(2)}, autres pièces: max ${Math.max(...impostor).toFixed(2)}`);
check(hit / tot >= 0.95, `pièce reconnue ${hit}/${tot} (seuil ${MATCH_THRESHOLD})`);
check(fa === 0, `fausses reconnaissances ${fa}/${impostor.length}`);

// Robustesse : PC reposé de plus en plus loin de sa place
for (const pos of [0.02, 0.05, 0.1, 0.3]) {
  let h = 0;
  for (const [i, r] of rooms.entries()) { const res = matchRoom(measure(revisit(r, 7 + i, { pos }), 900 + i), db); if (res[0].name === r.name && res[0].score >= MATCH_THRESHOLD) h++; }
  console.log(`     PC déplacé ~${pos * 100} cm : ${h}/${rooms.length} reconnues`);
}

// 2) Mouvement + fusion Bluetooth
const mic = new MicSim(fs, N, chirp, { seed: 3, noise: 0.02 });
const alice = { path: (t) => 1.3 + 0.25 * Math.sin(t * 1.5), g: 0.12 };  // avec son téléphone
const bob = { path: (t) => 2.7 + 0.2 * Math.sin(t * 1.1 + 1), g: 0.12 }; // sans téléphone
mic.setScene(rooms[0], [alice, bob]);
const al = new Aligner(fs), md = new MotionDetector(fs);
let targets = [];
for (let p = 0; p < 60; p++) targets = md.push(al.align(corr.correlate(mic.next()))).targets; // ~5 s
console.log('cibles sonar :', targets.map((t) => `${t.range.toFixed(2)} m (x${t.strength.toFixed(0)})`).join(', '));
const near = (d) => targets.some((t) => Math.abs(t.range - d) < 0.45);
check(near(1.3) && near(2.7), 'deux personnes qui bougent détectées vers 1,3 m et 2,7 m');

const ble = [
  { id: 'aa', name: 'iPhone Alice', rssi: -62 },          // ~1,4 m
  { id: 'bb', name: 'Enceinte JBL', distance: 3.8 },      // posée, ne bouge pas
];
const f = fuse(targets.slice(0, 2), ble);
console.log('fusion :', JSON.stringify({ matched: f.matched.map((m) => [m.d.name, +m.t.range.toFixed(2)]), ghosts: f.ghosts.map((g) => +g.range.toFixed(2)), idle: f.idle.map((d) => d.name) }));
check(f.matched.length === 1 && f.matched[0].d.name === 'iPhone Alice', "personne à ~1,3 m = porteuse de l'iPhone");
check(f.ghosts.length === 1 && Math.abs(f.ghosts[0].range - 2.7) < 0.45, 'personne sans téléphone repérée vers 2,7 m');
check(f.idle.length === 1 && f.idle[0].name === 'Enceinte JBL', 'enceinte = appareil immobile');

// 3) Pièce vide : pas de fausse personne
const mic2 = new MicSim(fs, N, chirp, { seed: 9, noise: 0.02 }); mic2.setScene(rooms[1]);
const al2 = new Aligner(fs), md2 = new MotionDetector(fs); let t2 = [];
for (let p = 0; p < 60; p++) t2 = md2.push(al2.align(corr.correlate(mic2.next()))).targets;
check(t2.length === 0, `pièce vide : ${t2.length} fausse(s) cible(s)`);

process.exit(ok ? 0 : 1);
