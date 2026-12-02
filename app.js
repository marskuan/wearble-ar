import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FaceLandmarker, FilesetResolver } from './vendor/mediapipe/vision_bundle.mjs';
import { solvePose, solvePosePerspective, quatToMat, STABLE, OneEuro, OneEuroQuat } from './pose.js?v=2';

// ---------------- 設定（可調、會記在瀏覽器裡） ----------------
const DEFAULTS = {
  side: 'L', px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, size: 100,
  occOn: true, occSize: 100, occShow: false, lmShow: false, smooth: 60, glow: 100, pose: 'persp', yawComp: true,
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
// 世界座標 = 相機座標（公分，OpenGL 慣例：x 右、y 上、鏡頭朝 -z），相機在原點。
// 主光從左上前方，補一盞弱的右側光
const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(-0.5, 1, 0.7); scene.add(key, key.target);
const fill = new THREE.DirectionalLight(0xdfe8ff, 0.5); fill.position.set(1, 0.2, 0.4); scene.add(fill, fill.target);
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 1, 5000);
let focalPx = 1000;

// 姿態解算方式：
//  persp：自己的透視解（每個臉點依深度反投影再對齊，用「鏡頭視角」設定）— 預設
//  mp   ：MediaPipe 內建的臉部轉換矩陣（TouchDesigner MediaPipe 外掛用的就是這個；它假設垂直視角 63°）
//  weak ：舊版弱透視
const MP_VFOV = 63;
// 每種解法的系統偏差校正（標準臉座標，cm）：用測試影片已知的真實相機姿態做最小平方求得
// 參考頭左耳的正中央（標準臉座標，cm；build_wearble_ar.py 報告的耳朵範圍：上 2.62／下 -2.62、後 -8.56／前 -4.87）
const EAR_ANCHOR = [8.5, 0.0, -6.7];
const markers = { L: null, R: null };
const BIAS = { persp: [-0.44, 0.70, 0.82], mp: [0.86, 0.50, 1.98], weak: [-0.42, 0.26, 0.60] };

// headRoot：標準臉座標（cm）→ 相機座標，每幀由姿態解算更新；contentRoot 套偏差校正
const headRoot = new THREE.Group(); headRoot.matrixAutoUpdate = false; headRoot.visible = false;
const contentRoot = new THREE.Group(); headRoot.add(contentRoot);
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
  const gltf = await new GLTFLoader().loadAsync('./assets/wearble.glb?v=2');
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
    // 對準用的標記：參考頭的耳朵正中央（標準臉座標）。跟著裝置一起被使用者的位移調整帶著走
    const marker = new THREE.Mesh(new THREE.SphereGeometry(0.35, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x38e1ff, depthTest: false, transparent: true, opacity: 0.9 }));
    marker.position.fromArray(EAR_ANCHOR); marker.renderOrder = 10; marker.visible = false;
    inner.add(marker);
    markers[side] = marker;
    adj.add(inner); wrap.add(adj); contentRoot.add(wrap);
    ears[side] = { wrap, adj, center: cCenter };
  }

  occ.removeFromParent();
  occ.material = occMatHidden;
  occ.renderOrder = -1;
  const oBox = new THREE.Box3().setFromObject(occ);
  const oCenter = oBox.getCenter(new THREE.Vector3());
  occPivot = new THREE.Group(); occPivot.position.copy(oCenter);
  occ.position.sub(oCenter);
  occPivot.add(occ); contentRoot.add(occPivot);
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
  fPos.forEach(f => { f.minCut = 0.3 + 3.2 * k; f.beta = 0.1 + 0.5 * k; });   // 位置單位是公分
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

const poseMode = () => qs.get('pose') || cfg.pose;
const FLIP = new THREE.Matrix4().makeScale(1, -1, -1);   // OpenCV 相機座標（y 下、z 前）→ OpenGL（y 上、z 後）
const _M = new THREE.Matrix4(), _R = new THREE.Matrix4();

// ---- 耳朵側加權 ----
// 候選點：穩定點＋臉側（太陽穴、顴骨、耳前）的點；避開嘴、下巴、眼皮、眉毛這些會動的地方
let CAND = null, NORM = null;
function initCand() {
  const set = new Set(STABLE);
  for (let i = 0; i < 468; i++) {
    const [x, y, z] = CANON[i];
    if (Math.abs(x) > 5 && y > -4.5 && y < 6) set.add(i);
  }
  CAND = [...set];
  // 粗略法向量：從頭中心往外
  NORM = CANON.map(([x, y, z]) => { const v = [x, y, z + 6], l = Math.hypot(...v); return v.map(a => a / l); });
}
const WTS = new Float64Array(468);
// side：+1 左耳、-1 右耳、0 兩耳；R：上一輪解出的旋轉（OpenCV 座標，3x3 陣列）
function earWeights(side, R) {
  WTS.fill(0);
  for (const i of CAND) {
    const [x, y, z] = CANON[i];
    let w = 1;
    if (side) {
      const d2 = (x - side * 7.5) ** 2 + (y - 0.5) ** 2 + (z + 3) ** 2;
      w = 0.25 + Math.exp(-d2 / (2 * 5 * 5));          // 越靠近耳朵權重越高
    }
    if (R) {                                            // 背對鏡頭的點（MediaPipe 用猜的）權重壓低
      const n = NORM[i];
      const facing = -(R[2][0] * n[0] + R[2][1] * n[1] + R[2][2] * n[2]);
      w *= 0.05 + Math.max(0, facing);
    }
    WTS[i] = w;
  }
  return WTS;
}
const useWeights = () => qs.get('wt') === '1';   // 實測沒有比較準，預設關
const sideSign = () => cfg.side === 'L' ? 1 : cfg.side === 'R' ? -1 : 0;

// 算出「標準臉（cm）→ 相機座標（cm，OpenGL）」的矩陣，寫進 _M
function rawPose(res, W, H) {
  const lm = res.faceLandmarks[0];
  const mode = poseMode();
  if (mode === 'mp' && res.facialTransformationMatrixes && res.facialTransformationMatrixes[0]) {
    _M.fromArray(res.facialTransformationMatrixes[0].data);   // 已經是 OpenGL 相機座標、公分
    return { rms: 0 };
  }
  const zs = window.__ar.zScale;
  if (mode === 'weak') {
    const pts = new Array(468);
    for (let i = 0; i < 468; i++) pts[i] = [lm[i].x * W, lm[i].y * H, lm[i].z * W * zs];
    const r = solvePose(CANON, pts, STABLE);
    let mz = 0; for (const i of STABLE) mz += pts[i][2] / STABLE.length;
    // 像素世界（頭中心在 z=0、相機在 z=-f）→ 相機座標（公分）
    const s = r.s, t = r.t;
    _R.makeRotationFromQuaternion(_q.set(...r.q));
    _M.copy(_R).setPosition((t[0] - W / 2) / s, (t[1] - H / 2) / s, (t[2] - mz + focalPx) / s);
    _M.premultiply(FLIP);
    return r;
  }
  let r = solvePosePerspective(CANON, lm, STABLE, W, H, focalPx, zs);
  if (useWeights()) {
    if (!CAND) initCand();
    r = solvePosePerspective(CANON, lm, CAND, W, H, focalPx, zs, earWeights(sideSign(), quatToMat(r.q)));
  }
  _R.makeRotationFromQuaternion(_q.set(...r.q)).scale(_s.setScalar(r.s));
  _M.copy(_R).setPosition(r.t[0], r.t[1], r.t[2]).premultiply(FLIP);
  return r;
}

// ---- 側臉角度補償 ----
// MediaPipe 的轉頭角度（yaw）在 30° 以內很準，再轉就被壓縮：真實 45° 估成約 43°、55° 估成 49°、65° 只剩 55°。
// 這張表是用測試影片逐格比對真實相機姿態量出來的（估計值 → 真實值，度）。另有固定約 +2° 的俯仰偏差。
const YAW_MAP = [[0, 0], [30, 30], [33.6, 35], [42.7, 45], [49.3, 55], [55.1, 65], [65, 82]];
const PITCH_OFF = 2.15;
function mapYaw(deg) {
  const a = Math.abs(deg), sgn = Math.sign(deg);
  for (let i = 1; i < YAW_MAP.length; i++) {
    const [x0, y0] = YAW_MAP[i - 1], [x1, y1] = YAW_MAP[i];
    if (a <= x1) return sgn * (y0 + (a - x0) * (y1 - y0) / (x1 - x0));
  }
  return sgn * YAW_MAP[YAW_MAP.length - 1][1];
}
const useYawComp = () => qs.get('yc') !== '0' && cfg.yawComp;
let FACE_C = null;   // 臉部穩定點的中心（標準臉座標）：補償時以它為支點，臉才不會離開偵測到的位置
const _e = new THREE.Euler(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q2 = new THREE.Quaternion();
function compensate(M) {
  M.decompose(_p, _q, _s);
  // 支點：「看得見的」臉點的加權中心（面向鏡頭越多權重越大）。側臉時就是靠鏡頭那半邊臉，
  // 那裡被偵測點綁得最緊，補償角度時它要留在原處
  if (!NORM) initCand();
  FACE_C = FACE_C || new THREE.Vector3();
  FACE_C.set(0, 0, 0); let wsum = 0;
  for (const i of STABLE) {
    const n = NORM[i];
    _v2.set(n[0], n[1], n[2]).applyQuaternion(_q);       // OpenGL 相機座標，面向鏡頭 = +z
    const w = Math.max(0, _v2.z) ** 2;
    FACE_C.addScaledVector(_v.fromArray(CANON[i]), w); wsum += w;
  }
  if (wsum > 0) FACE_C.divideScalar(wsum);
  else { for (const i of STABLE) FACE_C.add(_v.fromArray(CANON[i])); FACE_C.divideScalar(STABLE.length); }
  _v.copy(FACE_C).multiply(_s).applyQuaternion(_q).add(_p);          // 臉中心目前在相機座標的位置
  _e.setFromQuaternion(_q, 'YXZ');
  _e.y = THREE.MathUtils.degToRad(mapYaw(THREE.MathUtils.radToDeg(_e.y)));
  _e.x -= THREE.MathUtils.degToRad(PITCH_OFF);
  _q2.setFromEuler(_e);
  _v2.copy(FACE_C).multiply(_s).applyQuaternion(_q2);
  _p.copy(_v).sub(_v2);                                               // 讓臉中心留在原處
  M.compose(_p, _q2, _s);
}

function updatePose(res, W, H, now) {
  const r = rawPose(res, W, H);
  if (useYawComp() && poseMode() !== 'mp') compensate(_M);   // TD 模式保持 MediaPipe 原始矩陣
  const dt = Math.min(Math.max((now - lastT) / 1000, 1 / 120), 0.25);
  if (now - lastSeen > 400) { fPos.forEach(f => f.reset()); fScale.reset(); fRot.reset(); }
  lastT = now; lastSeen = now;
  _M.decompose(_p, _q, _s);
  _p.set(fPos[0].filter(_p.x, dt), fPos[1].filter(_p.y, dt), fPos[2].filter(_p.z, dt));
  const s = fScale.filter(_s.x, dt);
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
    runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true,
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
  // MediaPipe 矩陣是用固定的垂直 63° 算的，畫的時候也要用同一個視角才對得上
  camera.fov = poseMode() === 'mp' ? MP_VFOV : THREE.MathUtils.radToDeg(2 * Math.atan((H / 2) / focalPx));
  camera.position.set(0, 0, 0);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, -1);
  camera.updateProjectionMatrix();
  contentRoot.position.fromArray(BIAS[poseMode()] || [0, 0, 0]);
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
      const r = updatePose(res, W, H, now);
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

  // 解算方式、角度補償
  const poseSel = $('poseMode'); poseSel.value = cfg.pose;
  poseSel.addEventListener('change', () => { cfg.pose = poseSel.value; save(); setupCamera(); fPos.forEach(f => f.reset()); fScale.reset(); fRot.reset(); });
  const yc = $('yawComp'); yc.checked = cfg.yawComp;
  yc.addEventListener('change', () => { cfg.yawComp = yc.checked; save(); });

  // 點耳朵對準
  $('btnCalib').onclick = () => { setCalib(true); $('panel').classList.remove('open'); };
  stage.addEventListener('click', (ev) => { if (calibMode) calibrateAt(ev); });
}

// ---------------- 點耳朵對準 ----------------
// 側臉時點一下自己耳朵的正中央：從鏡頭打一條射線穿過點到的位置，
// 把目前的耳朵標記移到射線上最近的點，差值換回標準臉座標，加進「位置」設定。
let calibMode = false;
function setCalib(on) {
  calibMode = on;
  for (const m of Object.values(markers)) if (m) m.visible = on;
  stage.style.cursor = on ? 'crosshair' : '';
  if (on) toast('把頭轉向側面，點一下你耳朵的正中央（青色點是目前的位置）', 6000);
}
const _ray = new THREE.Raycaster(), _ndc = new THREE.Vector2(), _a = new THREE.Vector3(), _tgt = new THREE.Vector3();
function clientToVideo(ev) {
  // 畫面座標 → 影片像素（處理鏡像與 object-fit: cover/contain）
  const rect = glCanvas.getBoundingClientRect();
  let x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  if (stage.classList.contains('mirror')) x = rect.width - x;
  const contain = stage.classList.contains('contain');
  const sc = contain ? Math.min(rect.width / W, rect.height / H) : Math.max(rect.width / W, rect.height / H);
  return [(x - (rect.width - W * sc) / 2) / sc, (y - (rect.height - H * sc) / 2) / sc];
}
function calibrateAt(ev) {
  if (!headRoot.visible) { toast('還沒偵測到臉'); return; }
  const [u, v] = clientToVideo(ev);
  _ndc.set(u / W * 2 - 1, 1 - v / H * 2);
  _ray.setFromCamera(_ndc, camera);
  scene.updateMatrixWorld(true);
  // 選螢幕上離點擊最近的那個耳朵
  let best = null, bd = Infinity;
  for (const side of ['L', 'R']) {
    if (!ears[side].wrap.visible) continue;
    markers[side].getWorldPosition(_a);
    const p = _a.clone().project(camera), d = (p.x - _ndc.x) ** 2 + (p.y - _ndc.y) ** 2;
    if (d < bd) { bd = d; best = side; }
  }
  if (!best) return;
  const wrap = ears[best].wrap;
  markers[best].getWorldPosition(_a);
  _ray.ray.closestPointToPoint(_a, _tgt);
  const a = wrap.worldToLocal(_a.clone()), b = wrap.worldToLocal(_tgt.clone());
  const d = b.sub(a);      // wrap 座標＝標準臉（右耳是鏡像，所以直接加就對）
  cfg.px = +(cfg.px + d.x).toFixed(2); cfg.py = +(cfg.py + d.y).toFixed(2); cfg.pz = +(cfg.pz + d.z).toFixed(2);
  for (const id of ['px', 'py', 'pz']) { cfg[id] = Math.max(-3, Math.min(3, cfg[id])); $(id).value = cfg[id]; $(id).parentElement.querySelector('output').textContent = cfg[id].toFixed(2); }
  applyCfg(); save();
  toast(`已對準（左右 ${cfg.px}、上下 ${cfg.py}、前後 ${cfg.pz} cm）。可以再點一次微調，換另一個角度點更準`, 5000);
  clearTimeout(calibT); calibT = setTimeout(() => setCalib(false), 8000);
}
let calibT = 0;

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
  let lm = null, res = null;
  for (let k = 0; k < 3; k++) {  // 同一張圖連跑幾次，讓追蹤穩定
    res = landmarker.detectForVideo(video, performance.now() + k);
    lm = res.faceLandmarks && res.faceLandmarks[0];
  }
  if (lm) { fPos.forEach(f => f.reset()); fScale.reset(); fRot.reset(); updatePose(res, W, H, performance.now()); } else headRoot.visible = false;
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
function toast(msg, ms = 1800) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }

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
$('btnStart').onclick = () => boot(true);
if (qs.has('src')) boot(false);
else if (qs.has('autostart')) boot(true);      // 首頁嵌入時，按鈕已經按在外層了
$('btnDemo').onclick = () => { location.search = '?src=test/test_head.mp4&contain&fov=39.6' + (qs.has('embed') ? '&embed=1' : ''); };
// 單獨開啟時顯示「回首頁」；嵌在首頁裡就不用
if (!qs.has('embed') && window.top === window) $('homeLink').hidden = false;
