// app.js — page de démo : audio réel ou simulé -> sonar -> empreinte + mouvement + fusion BLE
import { makeChirp, periodFor, Correlator, Aligner, fingerprint, matchRoom, MotionDetector,
  fuse, deviceDistance, binToMeters, MATCH_THRESHOLD } from './sonar-core.js';
import { makeRoom, MicSim } from './sim.js';

const $ = (id) => document.getElementById(id);
const ROOMS = ['Chambre', 'Salon', 'Cuisine', 'Bureau', 'Salle de bain'].map((n, i) => makeRoom(200 + i, n));
ROOMS.forEach((r, i) => $('simroom').add(new Option(r.name, i)));
$('mode').onchange = () => ($('simopts').style.display = $('mode').value === 'sim' ? '' : 'none');

// ---------- Base de "cookies acoustiques" : serveur traceur si dispo, sinon localStorage ----------
const store = {
  server: false,
  async init() {
    try { const r = await fetch('api/rooms'); if (r.ok) { this.server = true; this.cache = await r.json(); } } catch {}
    if (!this.server) this.cache = JSON.parse(localStorage.getItem('echocookie') || '[]');
    $('dbinfo').textContent = this.server
      ? `Base côté serveur (${this.cache.length} pièce(s)) : survit au mode privé, au VPN, à un autre navigateur.`
      : `Pas de serveur : base dans ce navigateur seulement (${this.cache.length} pièce(s)). Lance « node server.js » pour la vraie démo.`;
  },
  async add(name, fp) {
    const entry = { name, fp: Array.from(fp), at: Date.now() };
    if (this.server) await fetch('api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry) });
    else localStorage.setItem('echocookie', JSON.stringify([...this.cache, entry]));
    await this.init();
  },
};

// ---------- Bluetooth ----------
let ble = []; // [{id, name, rssi?, txPower?, distance?}] — même format que le projet Bluetooth
const SIM_BLE = [{ id: 'aa', name: 'iPhone Alice', rssi: -62 }, { id: 'bb', name: 'Enceinte JBL', distance: 3.8 }];
$('blefile').onclick = () => $('blefileinput').click();
$('blefileinput').onchange = async (e) => {
  try { ble = JSON.parse(await e.target.files[0].text()); $('bleinfo').textContent = `${ble.length} appareil(s) importé(s).`; }
  catch { $('bleinfo').textContent = 'JSON illisible.'; }
};
$('blescan').onclick = async () => {
  if (!navigator.bluetooth?.requestLEScan) {
    $('bleinfo').textContent = "Scan passif indisponible ici (Chrome : chrome://flags/#enable-experimental-web-platform-features, et pas sur tous les OS). Importe plutôt un JSON.";
    return;
  }
  const seen = new Map();
  await navigator.bluetooth.requestLEScan({ acceptAllAdvertisements: true });
  navigator.bluetooth.addEventListener('advertisementreceived', (ev) => {
    seen.set(ev.device.id, { id: ev.device.id, name: ev.device.name || ev.name || 'inconnu', rssi: ev.rssi, txPower: ev.txPower ?? undefined });
    ble = [...seen.values()];
    $('bleinfo').textContent = `${ble.length} appareil(s) captés en direct.`;
  });
};

// ---------- Audio ----------
let running = null;
async function startMic() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const fs = ctx.sampleRate, N = periodFor(fs), chirp = makeChirp(fs);
  // Indispensable : sans ça le navigateur "nettoie" justement les échos qu'on cherche.
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  const buf = ctx.createBuffer(1, N, fs);
  buf.getChannelData(0).set(chirp.map((x) => x * 0.6));
  const player = ctx.createBufferSource(); player.buffer = buf; player.loop = true;
  player.connect(ctx.destination); player.start();
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(N, 1, 1), mute = ctx.createGain(); mute.gain.value = 0;
  const pipe = makePipeline(fs, N, chirp);
  proc.onaudioprocess = (e) => pipe(e.inputBuffer.getChannelData(0).slice());
  src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  return () => { player.stop(); proc.disconnect(); stream.getTracks().forEach((t) => t.stop()); ctx.close(); };
}
function startSim() {
  const fs = 48000, N = periodFor(fs), chirp = makeChirp(fs);
  const mic = new MicSim(fs, N, chirp, { seed: Date.now() % 1000, noise: 0.02 });
  const alice = { path: (t) => 1.3 + 0.25 * Math.sin(t * 1.5), g: 0.12 };
  const bob = { path: (t) => 2.7 + 0.2 * Math.sin(t * 1.1 + 1), g: 0.12 };
  const scene = () => mic.setScene(ROOMS[$('simroom').value], [$('p1').checked && alice, $('p2').checked && bob].filter(Boolean));
  scene(); ['simroom', 'p1', 'p2'].forEach((id) => ($(id).onchange = scene));
  if (!ble.length) { ble = SIM_BLE; $('bleinfo').textContent = 'Simulation : iPhone Alice (RSSI −62) + enceinte JBL (3,8 m).'; }
  const pipe = makePipeline(fs, N, chirp);
  const timer = setInterval(() => pipe(mic.next()), (N / fs) * 1000);
  return () => clearInterval(timer);
}

// ---------- Chaîne de traitement ----------
let lastFp = null;
function makePipeline(fs, N, chirp) {
  const corr = new Correlator(chirp, N), al = new Aligner(fs), md = new MotionDetector(fs);
  let mean = null, n = 0, targets = [];
  return (block) => {
    let rms = 0; for (const x of block) rms += x * x; $('vu').style.width = Math.min(100, Math.sqrt(rms / block.length) * 800) + '%';
    const z = al.align(corr.correlate(block));
    mean = mean || new Float32Array(z.env.length);
    const a = Math.max(0.05, 1 / ++n); z.env.forEach((v, i) => (mean[i] += a * (v - mean[i])));
    const res = md.push(z); targets = res.targets;
    drawProfile(mean, fs); drawWater(res.motion);
    if (n % 6 === 0 && n >= 12) { lastFp = fingerprint(mean, fs); showRoom(lastFp); showPeople(targets); }
  };
}

function showRoom(fp) {
  $('enroll').disabled = false;
  const res = matchRoom(fp, store.cache);
  const el = $('room');
  if (res[0] && res[0].score >= MATCH_THRESHOLD) {
    el.className = 'big bad'; el.textContent = `Je sais où tu es : ${res[0].name}`;
  } else { el.className = 'big warn'; el.textContent = 'Pièce inconnue'; }
  $('roomdetail').textContent = res.slice(0, 3).map((r) => `${r.name} ${(r.score * 100).toFixed(0)} %`).join(' · ');
}
function showPeople(targets) {
  const f = fuse(targets, ble), li = [];
  for (const m of f.matched) li.push(`<li class="ok">Quelqu'un bouge à ${m.t.range.toFixed(1)} m, sûrement avec <b>${esc(m.d.name)}</b> (BLE ≈ ${m.d.dist.toFixed(1)} m)</li>`);
  for (const g of f.ghosts) li.push(`<li class="bad">Quelqu'un bouge à ${g.range.toFixed(1)} m <b>sans aucun appareil</b></li>`);
  for (const d of f.idle) li.push(`<li class="dim">${esc(d.name)} à ≈ ${deviceDistance(d).toFixed(1)} m ne bouge pas (posé, ou porteur immobile)</li>`);
  $('people').innerHTML = li.join('') || '<li class="dim">Personne ne bouge.</li>';
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- Dessin ----------
function drawProfile(env, fs) {
  const c = $('profile'), g = c.getContext('2d'), W = c.width, H = c.height;
  g.fillStyle = '#0b0e13'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#8b949e'; g.font = '20px system-ui';
  for (let m = 0; m <= 5; m++) { const x = (m / 5) * W; g.fillRect(x, H - 8, 1, 8); g.fillText(`${m} m`, Math.min(x + 4, W - 40), H - 12); }
  g.strokeStyle = '#58a6ff'; g.lineWidth = 2; g.beginPath();
  for (let i = 0; i < env.length; i++) {
    const x = (binToMeters(i, fs) / 5) * W, y = H - 24 - Math.min(1, Math.log10(1 + 30 * env[i]) / 1.5) * (H - 30);
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.stroke();
}
let row = 0;
function drawWater(m) {
  const c = $('water'), g = c.getContext('2d'), W = c.width, H = c.height;
  g.drawImage(c, 0, 1); // décale vers le bas
  const img = g.createImageData(W, 1);
  for (let x = 0; x < W; x++) {
    const v = Math.min(1, Math.sqrt(m[Math.floor((x / W) * m.length)] * 60));
    img.data.set([v * 255, v * 180, 40 + v * 60, 255], x * 4);
  }
  g.putImageData(img, 0, 0); row++;
}

// ---------- Boutons ----------
$('start').onclick = async () => {
  await store.init();
  $('start').disabled = true; $('stop').disabled = false; $('mode').disabled = true;
  try { running = $('mode').value === 'mic' ? await startMic() : startSim(); }
  catch (e) { $('room').textContent = 'Micro refusé ou indisponible : ' + e.message; $('stop').onclick(); }
};
$('stop').onclick = () => { running?.(); running = null; $('start').disabled = false; $('stop').disabled = true; $('mode').disabled = false; };
$('enroll').onclick = async () => {
  if (!lastFp) return;
  await store.add($('roomname').value.trim() || `Pièce ${store.cache.length + 1}`, lastFp);
  showRoom(lastFp);
};
store.init();
