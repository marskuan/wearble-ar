import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FaceLandmarker, FilesetResolver } from './vendor/mediapipe/vision_bundle.mjs';
import { solvePose, STABLE, OneEuro, OneEuroQuat } from './pose.js';

// ---------------- 設定（可調、會記在瀏覽器裡） ----------------
const DEFAULTS = {
  side: 'L', px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, size: 100,
  occOn: true, occSize: 100, occShow: false, lmShow: false, smooth: 60, glow: 100,
  fov: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 75 : 60,   // 手機前鏡頭比較廣
};
const KEY = 'wearble-ar-v1';
const cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
const save = () => localStorage.setItem(KEY, JSON.stringify(cfg));

const qs = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
const video = $('video'), glCanvas = $('gl'), dbg = $('lmCanvas'), stage = $('stage');
const dctx = dbg.getContext('2d');

// ---------------- Three.js ----------------
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
scene.environmentIntensity = 0.55;
// 主光從左上前方（y 負＝上、z 負＝靠鏡頭），補一盞弱的右側光
const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(-0.5, -1, -0.7); scene.add(key, key.target);
const fill = new THREE.DirectionalLight(0xdfe8ff, 0.5); fill.position.set(1, -0.2, -0.4); scene.add(fill, fill.target);

// 世界座標 = 影像像素座標：x 往右、y 往下、z 往畫面裡。
// 透視相機放在畫面中心正前方、距離 = 焦距（像素），所以 z=0 平面上的點剛好落在原本的像素位置；
// 頭的中心擺在 z=0，比臉更後面的耳朵就會照真實鏡頭一樣變小。
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 1, 1e6);
camera.up.set(0, -1, 0);
let focalPx = 1000;

// headRoot：標準臉座標（cm）→ 影像座標，每幀由姿態解算更新
const headRoot = new THREE.Group(); headRoot.matrixAutoUpdate = false; headRoot.visible = false;
scene.add(headRoot);

const occMatHidden = new THREE.MeshBasicMaterial({ colorWrite: false });
const occMatShow = new THREE.MeshNormalMaterial({ transparent: true, opacity: 0.45 });
let occluder = null, occPivot = null;
const ears = { L: null, R: null };

// 材質：照 .blend 的 CMF 參數（Pearl gray shell、satin indicator insert、Mint frosted lens）
const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
const shellMat = new THREE.MeshPhysicalMaterial({ color: lin(0.74, 0.74, 0.73), roughness: 0.62, clearcoat: 0.075, clearcoatRoughness: 0.3, sheen: 0.15 });
const insertMat = new THREE.MeshPhysicalMaterial({ color: lin(0.79, 0.79, 0.79), metalness: 0.05, roughness: 0.44, clearcoat: 0.08 });
const recessMat = new THREE.MeshPhysicalMaterial({ color: lin(0.95, 0.95, 0.94), roughness: 0.9 });
const pixelMats = [];   // 6 顆 pixel，各自一個材質才能分別呼吸
const MAT = (name) => {
  const n = name || '';
  const pm = n.match(/Mint frosted lens 0(\d)/);
  if (pm) {
    const m = new THREE.MeshPhysicalMaterial({ color: lin(0.045, 0.22, 0.15), roughness: 0.24, clearcoat: 0.3,
      emissive: lin(0.27, 1, 0.62), emissiveIntensity: 1 });
    pixelMats[+pm[1] - 1] = m; return m;
  }
  if (/indicator insert/i.test(n)) return insertMat;
  if (/White recess|seam/i.test(n)) return recessMat;
  if (/shell|Pearl/i.test(n)) return shellMat;
  return null;
};
// 「Status Wave」呼吸燈：與 .blend 驅動器同一條公式（24fps、frame 80 起算、4 秒一輪、6 顆依序錯開）
const PHASES = [-0.2375, -0.1425, -0.0475, 0.0475, 0.1425, 0.2375];
function updatePixels(tSec) {
  const frame = 80 + tSec * 24;
  for (let i = 0; i < pixelMats.length; i++) {
    if (!pixelMats[i]) continue;
    const k = 0.5 + 0.5 * Math.cos((frame - 80) * 0.0654498469 + PHASES[i]);
    pixelMats[i].emissiveIntensity = (0.16 + 3.2 * Math.pow(k, 1.55)) * cfg.glow / 100;
  }
}

async function loadAssets() {
  const gltf = await new GLTFLoader().loadAsync('./assets/wearble.glb');
  const root = gltf.scene;
  const cuff = root.getObjectByName('Wearble_AR');
  const occ = root.getObjectByName('HeadOccluder');
  cuff.traverse(o => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const repl = mats.map(m => MAT(m.name) || shellMat);
    o.material = Array.isArray(o.material) ? repl : repl[0];
    o.renderOrder = 1;
  });
  cuff.updateMatrixWorld(true);
  const cBox = new THREE.Box3().setFromObject(cuff);
  const cCenter = cBox.getCenter(new THREE.Vector3());

  // 結構：wrap（鏡像用）→ adj（使用者調整，繞耳飾中心）→ inner（把中心移回原點）→ 耳飾
  for (const side of ['L', 'R']) {
    const wrap = new THREE.Group();
    if (side === 'R') wrap.scale.x = -1;
    const adj = new THREE.Group();
    const inner = new THREE.Group(); inner.position.copy(cCenter).negate();
    inner.add(side === 'L' ? cuff : cuff.clone());
    adj.add(inner); wrap.add(adj); headRoot.add(wrap);
    ears[side] = { wrap, adj, center: cCenter };
  }

  occ.removeFromParent();
  occ.material = occMatHidden;
  occ.renderOrder = -1;
  const oBox = new THREE.Box3().setFromObject(occ);
  const oCenter = oBox.getCenter(new THREE.Vector3());
  occPivot = new THREE.Group(); occPivot.position.copy(oCenter);
  occ.position.sub(oCenter);
  occPivot.add(occ); headRoot.add(occPivot);
  occluder = occ;
  applyCfg();
}

function applyCfg() {
  if (!ears.L) return;
  for (const side of ['L', 'R']) {
    const e = ears[side];
    e.wrap.visible = cfg.side.includes(side);
    e.adj.position.set(e.center.x + cfg.px, e.center.y + cfg.py, e.center.z + cfg.pz);
    e.adj.rotation.set(THREE.MathUtils.degToRad(cfg.rx), THREE.MathUtils.degToRad(cfg.ry), THREE.MathUtils.degToRad(cfg.rz));
    e.adj.scale.setScalar(cfg.size / 100);
  }
  occPivot.scale.setScalar(cfg.occSize / 100);
  occluder.visible = cfg.occOn || cfg.occShow;
  occluder.material = cfg.occShow ? occMatShow : occMatHidden;
  const k = 1 - cfg.smooth / 100;           // 0 = 最平滑
  fPos.forEach(f => { f.minCut = 0.3 + 3.2 * k; f.beta = 0.004 + 0.02 * k; });
  fScale.minCut = 0.2 + 2 * k; fScale.beta = 0.05;
  fRot.minCut = 0.3 + 3.2 * k; fRot.beta = 0.4 + 0.6 * k;
  setupCamera();
}

// ---------------- 姿態 ----------------
let CANON = null;
const fPos = [new OneEuro(), new OneEuro(), new OneEuro()];
const fScale = new OneEuro();
const fRot = new OneEuroQuat();
const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
let lastSeen = -1e9, lastT = 0;

function updatePose(lm, W, H, now) {
  const pts = new Array(468);
  const zs = window.__ar.zScale;
  for (let i = 0; i < 468; i++) pts[i] = [lm[i].x * W, lm[i].y * H, lm[i].z * W * zs];
  const r = solvePose(CANON, pts, STABLE);
  let mz = 0; for (const i of STABLE) mz += pts[i][2] / STABLE.length;
  r.t[2] -= mz;   // 頭（穩定點的中心）擺在 z=0 平面
  const dt = Math.min(Math.max((now - lastT) / 1000, 1 / 120), 0.25);
  if (now - lastSeen > 400) { fPos.forEach(f => f.reset()); fScale.reset(); fRot.reset(); }
  lastT = now; lastSeen = now;
  _p.set(fPos[0].filter(r.t[0], dt), fPos[1].filter(r.t[1], dt), fPos[2].filter(r.t[2], dt));
  const s = fScale.filter(r.s, dt);
  _q.set(r.q[0], r.q[1], r.q[2], r.q[3]);
  fRot.filter(_q, dt);
  _s.setScalar(s);
  headRoot.matrix.compose(_p, _q, _s);
  headRoot.matrixWorldNeedsUpdate = true;
  headRoot.visible = true;
  return r;
}

function drawDebug(lm, W, H) {
  dctx.clearRect(0, 0, W, H);
  if (!cfg.lmShow || !lm) return;
  dctx.fillStyle = 'rgba(56,225,255,.8)';
  for (let i = 0; i < 468; i++) { dctx.fillRect(lm[i].x * W - 1, lm[i].y * H - 1, 2, 2); }
  dctx.fillStyle = '#ffb030';
  for (const i of [234, 454]) { dctx.beginPath(); dctx.arc(lm[i].x * W, lm[i].y * H, 5, 0, 7); dctx.fill(); }
}

// ---------------- 攝影機／影片 ----------------
let facing = 'user', stream = null;
async function startCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  await video.play();
  stage.classList.toggle('mirror', facing === 'user');
}
async function startFile(src) {
  video.srcObject = null; video.src = src; video.loop = true; video.muted = true;
  await video.play();
  stage.classList.remove('mirror');
  if (qs.has('contain')) stage.classList.add('contain');
}

// ---------------- MediaPipe ----------------
let landmarker = null;
async function initLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: './assets/face_landmarker.task', delegate },
    runningMode: 'VIDEO', numFaces: 1,
    minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { landmarker = await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
  catch (e) { console.warn('GPU 失敗，改用 CPU', e); landmarker = await FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
}

// ---------------- 主迴圈 ----------------
let W = 0, H = 0, lastVideoTime = -1, frames = 0, fpsT = performance.now();
const statusEl = $('status'), statusText = $('statusText');
const setStatus = (cls, txt) => { statusEl.className = cls; statusText.textContent = txt; };
window.__ar = { zScale: +qs.get('zs') || 1, cfg, get pose() { return headRoot.visible ? headRoot.matrix.toArray() : null; }, lastRms: null, detections: 0 };
window.__ar.dbg = { ears, headRoot, camera, THREE };

// 鏡頭水平視角 → 焦距（像素）。筆電／手機前鏡頭大約 60–75°。
function setupCamera() {
  if (!W) return;
  const hfov = THREE.MathUtils.degToRad(+qs.get('fov') || cfg.fov);
  focalPx = (W / 2) / Math.tan(hfov / 2);
  camera.aspect = W / H;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan((H / 2) / focalPx));
  camera.position.set(W / 2, H / 2, -focalPx);
  camera.lookAt(W / 2, H / 2, 0);
  camera.updateProjectionMatrix();
}

function resize() {
  W = video.videoWidth; H = video.videoHeight;
  const pr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pr);
  renderer.setSize(W, H, false);
  dbg.width = W; dbg.height = H;
  setupCamera();
  camera.updateProjectionMatrix();
}

function loop() {
  requestAnimationFrame(loop);
  if (!landmarker || video.readyState < 2) return;
  if (video.videoWidth !== W || video.videoHeight !== H) resize();
  const now = performance.now();
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const res = landmarker.detectForVideo(video, now);
    const lm = res.faceLandmarks && res.faceLandmarks[0];
    if (lm) {
      const r = updatePose(lm, W, H, now);
      window.__ar.lastRms = r.rms; window.__ar.detections++;
      setStatus('ok', '已偵測到臉');
    } else if (now - lastSeen > 250) {
      headRoot.visible = false;
      setStatus('warn', '找不到臉，請面向鏡頭');
    }
    drawDebug(lm, W, H);
    frames++;
  }
  updatePixels(now / 1000);
  renderer.render(scene, camera);
  if (now - fpsT > 1000) { $('fps').textContent = `${frames} fps`; frames = 0; fpsT = now; }
}

// ---------------- 介面 ----------------
function bindUI() {
  const fmt = { px: v => v.toFixed(2), py: v => v.toFixed(2), pz: v => v.toFixed(2), rx: v => v + '°', ry: v => v + '°', rz: v => v + '°',
    size: v => v + '%', occSize: v => v + '%', smooth: v => v, glow: v => v + '%', fov: v => v + '°' };
  for (const id of Object.keys(fmt)) {
    const el = $(id), out = el.parentElement.querySelector('output');
    const sync = () => { out.textContent = fmt[id](cfg[id]); };
    el.value = cfg[id]; sync();
    el.addEventListener('input', () => { cfg[id] = parseFloat(el.value); sync(); applyCfg(); save(); });
    el.addEventListener('dblclick', () => { cfg[id] = DEFAULTS[id]; el.value = cfg[id]; sync(); applyCfg(); save(); });
  }
  for (const id of ['occOn', 'occShow', 'lmShow']) {
    const el = $(id); el.checked = cfg[id];
    el.addEventListener('change', () => { cfg[id] = el.checked; applyCfg(); save(); });
  }
  const segBtns = [...document.querySelectorAll('#side button')];
  const segSync = () => segBtns.forEach(b => b.classList.toggle('on', b.dataset.v === cfg.side));
  segBtns.forEach(b => b.addEventListener('click', () => { cfg.side = b.dataset.v; segSync(); applyCfg(); save(); }));
  segSync();

  $('btnPanel').onclick = () => $('panel').classList.toggle('open');
  $('btnReset').onclick = () => { Object.assign(cfg, DEFAULTS); save(); location.reload(); };
  $('btnCopy').onclick = async () => {
    const txt = JSON.stringify(cfg);
    try { await navigator.clipboard.writeText(txt); toast('參數已複製'); } catch { prompt('參數', txt); }
  };
  $('btnFlip').onclick = async () => { facing = facing === 'user' ? 'environment' : 'user'; try { await startCamera(); } catch (e) { toast('切換失敗：' + e.message); } };
  $('btnShot').onclick = snapshot;
}

function snapshot() {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const mirror = stage.classList.contains('mirror');
  if (mirror) { g.translate(W, 0); g.scale(-1, 1); }
  g.drawImage(video, 0, 0, W, H);
  renderer.render(scene, camera);
  g.drawImage(glCanvas, 0, 0, W, H);
  c.toBlob(b => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `wearble-ar-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.click();
    toast('已存成 PNG');
  });
}
window.__ar.snapshot = () => { // 給自動測試用：回傳 dataURL
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  if (stage.classList.contains('mirror')) { g.translate(W, 0); g.scale(-1, 1); }
  g.drawImage(video, 0, 0, W, H); renderer.render(scene, camera); g.drawImage(glCanvas, 0, 0, W, H);
  return c.toDataURL('image/jpeg', 0.85);
};

// 自動測試用：停在第 t 秒，偵測一次（不平滑），左邊 AR、右邊 Blender 標準答案，存到 test/
window.__ar.compareAt = async (t, gtSrc, name) => {
  const seek = (v, tt) => new Promise(r => { v.addEventListener('seeked', r, { once: true }); v.currentTime = tt; });
  video.pause(); await seek(video, t);
  if (gtSrc) {
    window.__gt = window.__gt || Object.assign(document.createElement('video'), { muted: true, src: gtSrc });
    if (window.__gt.readyState < 2) await new Promise(r => window.__gt.addEventListener('loadeddata', r, { once: true }));
    await seek(window.__gt, t);
  }
  lastSeen = -1e9;
  let lm = null;
  for (let k = 0; k < 3; k++) {  // 同一張圖連跑幾次，讓追蹤穩定
    const res = landmarker.detectForVideo(video, performance.now() + k);
    lm = res.faceLandmarks && res.faceLandmarks[0];
  }
  if (lm) { fPos.forEach(f => f.reset()); fScale.reset(); fRot.reset(); updatePose(lm, W, H, performance.now()); } else headRoot.visible = false;
  updatePixels(t);
  const c = document.createElement('canvas'); c.width = gtSrc ? W * 2 : W; c.height = H;
  const g = c.getContext('2d');
  g.drawImage(video, 0, 0, W, H); renderer.render(scene, camera); g.drawImage(glCanvas, 0, 0, W, H);
  if (gtSrc) g.drawImage(window.__gt, W, 0, W, H);
  g.fillStyle = '#fff'; g.font = '28px sans-serif';
  g.fillText(`AR  t=${t.toFixed(2)}s ${lm ? '' : '(no face)'}`, 20, 40); if (gtSrc) g.fillText('Blender 標準答案', W + 20, 40);
  await fetch('/__save?name=' + encodeURIComponent(name), { method: 'POST', body: c.toDataURL('image/jpeg', 0.85) });
  return !!lm;
};

let toastT = 0;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1800); }

// ---------------- 啟動 ----------------
async function boot(useCamera) {
  $('gate').classList.add('hide');
  setStatus('', '載入模型中…');
  try {
    if (useCamera) await startCamera(); else await startFile(qs.get('src'));
  } catch (e) {
    $('gate').classList.remove('hide');
    $('gateMsg').textContent = '開不了攝影機：' + e.message + (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1' ? '（手機要用 https 網址）' : '');
    return;
  }
  await Promise.all([initLandmarker(), loadAssets()]);
  setStatus('warn', '尋找臉中…');
}

CANON = await (await fetch('./assets/canonical_face.json')).json();
bindUI();
requestAnimationFrame(loop);
if (qs.has('src')) boot(false);
else $('btnStart').onclick = () => boot(true);
$('btnDemo').onclick = () => { location.search = '?src=test/test_head.mp4&contain&fov=39.6'; };
