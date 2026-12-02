// Wearble 首頁：主視覺 3D、運作原理捲動解說、Status Wave 呼吸燈、嵌入式 AR 試戴
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = id => document.getElementById(id);
const site = $('site');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const paused = () => reduce || site.classList.contains('paused');

// ---------- 進場動畫、暫停 ----------
const rvObs = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); rvObs.unobserve(e.target); } }), { threshold: .15 });
document.querySelectorAll('.rv').forEach(el => rvObs.observe(el));
$('motionBtn').addEventListener('click', e => { const p = site.classList.toggle('paused'); e.currentTarget.textContent = p ? '播放動畫' : '暫停動畫'; });

// ---------- 嵌入式試戴 ----------
const frame = $('tryFrame');
frame.querySelectorAll('[data-src]').forEach(b => b.addEventListener('click', () => {
  frame.querySelector('iframe')?.remove();
  const f = document.createElement('iframe');
  f.src = b.dataset.src; f.allow = 'camera; fullscreen; clipboard-write'; f.title = 'Wearble AR 試戴';
  frame.appendChild(f); frame.classList.add('live');
  $('tryVeil').hidden = true; frame.querySelector('.poster').hidden = true;
}));
$('tryClose').addEventListener('click', () => {   // 拿掉 iframe 會一起關掉鏡頭
  frame.querySelector('iframe')?.remove(); frame.classList.remove('live');
  $('tryVeil').hidden = false; frame.querySelector('.poster').hidden = false;
});

// ---------- Wearble 模型與材質（同 AR 頁的 CMF 參數） ----------
const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
const PHASES = [-0.2375, -0.1425, -0.0475, 0.0475, 0.1425, 0.2375];
// 「Status Wave」：與 .blend 驅動器同一條公式（24fps、4 秒一輪、6 顆依序錯開）
const wave = (t, i) => { const k = 0.5 + 0.5 * Math.cos(t * 24 * 0.0654498469 + PHASES[i]); return 0.16 + 3.2 * Math.pow(k, 1.55); };

function makeDevice(src) {
  const dev = src.clone(true);
  const shell = new THREE.MeshPhysicalMaterial({ color: lin(0.74, 0.74, 0.73), roughness: 0.55, clearcoat: 0.1, clearcoatRoughness: 0.3, sheen: 0.15 });
  const insert = new THREE.MeshPhysicalMaterial({ color: lin(0.79, 0.79, 0.79), metalness: 0.05, roughness: 0.44, clearcoat: 0.08 });
  const recess = new THREE.MeshPhysicalMaterial({ color: lin(0.95, 0.95, 0.94), roughness: 0.9 });
  const pix = [];
  dev.traverse(o => {
    if (!o.isMesh) return;
    const mats = (Array.isArray(o.material) ? o.material : [o.material]).map(m => {
      const n = m.name || '', pm = n.match(/Mint frosted lens 0(\d)/);
      if (pm) { const mm = new THREE.MeshPhysicalMaterial({ color: lin(0.045, 0.22, 0.15), roughness: 0.24, clearcoat: 0.3, emissive: lin(0.27, 1, 0.62), emissiveIntensity: 1 }); pix[+pm[1] - 1] = mm; return mm; }
      if (/indicator insert/i.test(n)) return insert;
      if (/White recess|seam/i.test(n)) return recess;
      return shell;
    });
    o.material = Array.isArray(o.material) ? mats : mats[0];
  });
  dev.userData.tick = t => pix.forEach((m, i) => { if (m) m.emissiveIntensity = wave(t, i); });
  return dev;
}

function makeRenderer(canvas, exposure = 0.9) {
  const R = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  R.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = exposure; R.outputColorSpace = THREE.SRGBColorSpace;
  return R;
}
const envFor = (R) => new THREE.PMREMGenerator(R).fromScene(new RoomEnvironment(), 0.04).texture;
const onScreen = (el, margin = '100px') => { const s = { on: false }; new IntersectionObserver(es => { s.on = es[0].isIntersecting; }, { rootMargin: margin }).observe(el); return s; };

const [gltf, CANON] = await Promise.all([
  new GLTFLoader().loadAsync('./assets/wearble.glb?v=2'),
  fetch('./assets/canonical_face.json').then(r => r.json()),
]);
const SRC_DEV = gltf.scene.getObjectByName('Wearble_AR');
const SRC_HEAD = gltf.scene.getObjectByName('HeadOccluder');
SRC_DEV.updateMatrixWorld(true);
const DEV_CENTER = new THREE.Box3().setFromObject(SRC_DEV).getCenter(new THREE.Vector3());
const DEV_SIZE = new THREE.Box3().setFromObject(SRC_DEV).getSize(new THREE.Vector3());

// =====================================================================
// 主視覺：會旋轉、可拖曳的 Wearble
// =====================================================================
{
  const cv = $('hero3d'), R = makeRenderer(cv, 0.85), scene = new THREE.Scene();
  scene.environment = envFor(R); scene.environmentIntensity = 0.9;
  const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 100); cam.position.set(0, 0.1, 7.2);
  const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-3, 4, 5); scene.add(key);
  const rim = new THREE.DirectionalLight(0xa8ffe6, 1.1); rim.position.set(4, -1, -4); scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xe4f2ee, 0x202530, 0.5));

  const dev = makeDevice(SRC_DEV);
  dev.position.sub(DEV_CENTER);
  const fit = new THREE.Group(); fit.add(dev); fit.scale.setScalar(2.4 / Math.max(DEV_SIZE.x, DEV_SIZE.y, DEV_SIZE.z));
  const spin = new THREE.Group(); spin.add(fit);       // 轉動軸 = 裝置中心
  const holder = new THREE.Group(); holder.add(spin); scene.add(holder);
  const sh = new THREE.Mesh(new THREE.CircleGeometry(1.2, 48), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.18, depthWrite: false }));
  sh.rotation.x = -Math.PI / 2; sh.scale.set(1, 0.35, 1); scene.add(sh);

  function size() {
    const w = cv.clientWidth, h = cv.clientHeight; R.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    const narrow = w < 760;
    holder.position.set(narrow ? 0.35 : 1.2, narrow ? -1.1 : 0.0, 0); holder.scale.setScalar(narrow ? 0.55 : 1);
    sh.position.set(holder.position.x, holder.position.y - (narrow ? 1.0 : 1.85), 0);
  }
  new ResizeObserver(size).observe(cv); size();

  // 起始角度：+x（亮燈那面）朝向鏡頭，再轉一點成 3/4 視角
  let ry = -Math.PI / 2 + 0.55, rx = 0.12, drag = null, tt = 0, t0 = performance.now();
  cv.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, ry, rx }; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; });
  cv.addEventListener('pointermove', e => { if (!drag) return; ry = drag.ry + (e.clientX - drag.x) * 0.01; rx = Math.max(-0.8, Math.min(0.8, drag.rx + (e.clientY - drag.y) * 0.006)); });
  const end = () => { drag = null; cv.style.cursor = 'grab'; }; cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  const vis = onScreen(cv);
  (function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(50, now - t0); t0 = now;
    if (!vis.on) return;
    if (!paused()) { tt += dt / 1000; if (!drag) ry += 0.0032 * dt / 16; }
    spin.rotation.set(rx * 0.6, ry, 0.05);
    const bob = Math.sin(tt * 1.3) * 0.12; spin.position.y = bob;
    sh.material.opacity = 0.16 - bob * 0.25; sh.scale.x = 1 - bob * 0.4;
    dev.userData.tick(tt);
    R.render(scene, cam);
  })(performance.now());
}

// =====================================================================
// 運作原理：捲動到哪一步，3D 頭模就演示哪一步
// =====================================================================
{
  const sec = $('technology'), cv = $('txCanvas'), hud = $('txHud');
  const copy = $('txCopy'), kick = $('txKick'), title = $('txTitle'), body = $('txBody');
  const ticks = [...document.querySelectorAll('.tx-ticks i')];
  const R = makeRenderer(cv, 1.0), scene = new THREE.Scene();
  scene.environment = envFor(R); scene.environmentIntensity = 0.55;
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-30, 40, 50); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fffe0, 1.4); rim.position.set(40, 10, -50); scene.add(rim);
  const cam = new THREE.PerspectiveCamera(30, 1, 1, 1000);

  // 頭的轉動中心大約在標準臉座標 (0, 0, -6)
  const PIVOT = new THREE.Vector3(0, 0.5, -6);
  const head = new THREE.Group(); scene.add(head);
  const local = new THREE.Group(); local.position.copy(PIVOT).negate(); head.add(local);

  const HEAD_LIT = new THREE.Color(0x5b5f66), HEAD_DIM = new THREE.Color(0x1e2125);
  const headMat = new THREE.MeshStandardMaterial({ color: 0x5b5f66, roughness: 0.62, metalness: 0 });
  const headMesh = new THREE.Mesh(SRC_HEAD.geometry, headMat); local.add(headMesh);

  // 468 個臉部特徵點
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(CANON.flat(), 3));
  const pMat = new THREE.PointsMaterial({ color: 0x7fe8c4, size: 0.26, transparent: true, opacity: 0, depthTest: true, sizeAttenuation: true });
  const pts = new THREE.Points(pg, pMat); pts.renderOrder = 5; pts.scale.setScalar(1.025); pts.position.z += 0.1; local.add(pts);

  // 姿態軸
  const axMat = new THREE.LineBasicMaterial({ color: 0xf5f5f7, transparent: true, opacity: 0, depthTest: false });
  const axG = new THREE.BufferGeometry();
  axG.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 9], 3));
  const axes = new THREE.LineSegments(axG, axMat); axes.renderOrder = 6; axes.position.set(0, 0.5, 1.5); local.add(axes);

  // 裝置（可縮放出現）＋被遮住時的虛影
  const devPivot = new THREE.Group(); devPivot.position.copy(DEV_CENTER); local.add(devPivot);
  const devOff = new THREE.Group(); devPivot.add(devOff);
  const dev = makeDevice(SRC_DEV); dev.position.copy(DEV_CENTER).negate(); devOff.add(dev);
  const ghostMat = new THREE.MeshBasicMaterial({ color: 0x7fe8c4, transparent: true, opacity: 0, depthTest: false, depthWrite: false });
  const ghost = SRC_DEV.clone(true); ghost.traverse(o => { if (o.isMesh) { o.material = ghostMat; o.renderOrder = 4; } });
  ghost.position.copy(DEV_CENTER).negate(); devOff.add(ghost);

  // 耳朵中心標記＋點擊漣漪
  const EAR = new THREE.Vector3(8.5, 0, -6.7);
  const mkMat = new THREE.MeshBasicMaterial({ color: 0x38e1ff, transparent: true, opacity: 0, depthTest: false });
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.32, 20, 14), mkMat); marker.position.copy(EAR); marker.renderOrder = 8; local.add(marker);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthTest: false, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.05, 48), ringMat); ring.renderOrder = 9; scene.add(ring);

  // 各步驟的鏡頭與演示狀態
  // az/el：鏡頭繞頭的方位（弧度）；yaw：頭本身的轉向；sw：頭左右擺動幅度
  const D = Math.PI / 180;
  const S = {
    intro: { az: 0.5, el: 0.1, dist: 84, tgt: [0, -2.5, 0], yaw: -35 * D, sw: 14 * D, pts: 0, ax: 0, dev: 1, mk: 0, head: 1, ghost: 0 },
    p1: { az: 0.0, el: 0.05, dist: 66, tgt: [0, -0.5, 0], yaw: 0, sw: 10 * D, pts: 1, ax: 0, dev: 0, mk: 0, head: 0.2, ghost: 0 },
    p2: { az: 0.35, el: 0.18, dist: 74, tgt: [0, -1, 0], yaw: -15 * D, sw: 25 * D, pts: 0.55, ax: 1, dev: 0, mk: 0, head: 0.8, ghost: 0 },
    p3: { az: 0.0, el: 0.05, dist: 74, tgt: [0, -1, 0], yaw: -42 * D, sw: 23 * D, pts: 0.35, ax: 1, dev: 0, mk: 0, head: 1, ghost: 0, comp: true },
    p4: { az: 0.0, el: 0.06, dist: 44, tgt: [0, 0.3, 0], yaw: -90 * D, sw: 0, pts: 0, ax: 0, dev: 1, mk: 1, head: 1, ghost: 0, earCam: true },
    p5: { az: 0, el: 0.1, dist: 78, tgt: [0, -1.5, 0], yaw: -5 * D, sw: 75 * D, pts: 0, ax: 0, dev: 1, mk: 0, head: 1, ghost: 1 },
    p6: { az: 0.0, el: 0.06, dist: 44, tgt: [0, 0.3, 0], yaw: -90 * D, sw: 0, pts: 0, ax: 0, dev: 1, mk: 1, head: 1, ghost: 0, earCam: true, calib: true },
    outro: { az: 0.55, el: 0.1, dist: 84, tgt: [0, -2.5, 0], yaw: -35 * D, sw: 14 * D, pts: 0, ax: 0, dev: 1, mk: 0, head: 1, ghost: 0 },
  };
  const intro = ['運作原理', '鏡頭怎麼找到你的耳朵', '耳朵常常被頭髮蓋住，也很難直接辨識。所以 Wearble AR 不直接找耳朵，而是先找臉，再從臉推算耳朵。往下捲動看每一步。'];
  const outro = ['運作原理', '每秒三十次，跟著你轉', '這六步在每一幀畫面裡都重來一次，再用濾波把抖動壓下來。慢慢轉頭很穩，快速轉頭也跟得上。'];
  const parts = [
    ['p1', '找到臉', 'MediaPipe 在每一幀畫面裡找出臉上 468 個特徵點。這些點又密又穩，比直接找耳朵可靠得多。'],
    ['p2', '算出頭的姿態', '把標準臉模型對齊到這些點，依每個點的深度還原成 3D，算出頭的旋轉、位置，還有離鏡頭多遠。'],
    ['p3', '補回側臉角度', '轉到側面時，MediaPipe 會低估角度：真實 65° 只估到約 55°。查表補回來，裝置的朝向才不會歪。'],
    ['p4', '推算耳朵', '頭的姿態確定後，耳朵就在標準頭模型上的固定位置。Wearble 照設計檔的 1:1 尺寸掛上去。'],
    ['p5', '藏到頭後面', '一顆看不見的頭跟著你轉，只寫入深度、不畫顏色。轉頭時，被頭擋住的部分（綠色虛影）就不會畫出來。'],
    ['p6', '點一下就對準', '每個人的耳朵位置都不太一樣。側過臉點一下耳朵中央，系統從鏡頭打一條射線，把裝置移到射線上最近的位置。'],
  ];
  // 補償表（真實 yaw ↔ MediaPipe 估計），只用來顯示
  const YAW = [[0, 0], [30, 30], [33.6, 35], [42.7, 45], [49.3, 55], [55.1, 65], [65, 82]];
  const est = (deg) => { const a = Math.abs(deg); for (let i = 1; i < YAW.length; i++) if (a <= YAW[i][1]) { const [e0, t0] = YAW[i - 1], [e1, t1] = YAW[i]; return Math.sign(deg) * (e0 + (e1 - e0) * (a - t0) / (t1 - t0)); } return deg; };

  const cur = { ...S.intro, tgt: [...S.intro.tgt] }; let goal = S.intro, slot = -1, txt = '';
  let t0 = performance.now(), tt = 0, calT = 0;
  function setText(t) {
    if (t[1] === txt) return; txt = t[1]; copy.classList.add('out');
    setTimeout(() => { kick.textContent = t[0]; title.textContent = t[1]; body.textContent = t[2]; copy.classList.remove('out'); }, reduce ? 0 : 180);
  }
  const SLOTS = 8;
  function onScroll() {
    const r = sec.getBoundingClientRect(), p = Math.min(.99999, Math.max(0, -r.top / (r.height - innerHeight))), i = Math.floor(p * SLOTS);
    if (i === slot) return; slot = i; const k = i - 1;
    if (k >= 0 && k < parts.length) { goal = S[parts[k][0]]; setText(['0' + (k + 1) + ' / 06', parts[k][1], parts[k][2]]); }
    else { goal = i === SLOTS - 1 ? S.outro : S.intro; setText(i === SLOTS - 1 ? outro : intro); }
    ticks.forEach((t, j) => t.classList.toggle('on', j === k));
    calT = 0;
  }
  addEventListener('scroll', onScroll, { passive: true }); addEventListener('resize', onScroll); onScroll();

  function size() {
    const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    R.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
  }
  new ResizeObserver(size).observe(cv); size();

  const vis = onScreen(sec, '0px');
  const _t = new THREE.Vector3(), _e = new THREE.Vector3();
  const ease = x => 1 - Math.pow(1 - x, 3);
  (function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(64, now - t0) / 1000; t0 = now;
    if (!vis.on) return;
    if (!paused()) tt += dt;
    calT += dt;
    const e = reduce ? 1 : 1 - Math.pow(0.02, dt);       // 約 0.7 秒追到目標
    for (const k of ['az', 'el', 'dist', 'yaw', 'sw', 'pts', 'ax', 'dev', 'mk', 'head', 'ghost']) cur[k] += (goal[k] - cur[k]) * e;
    for (let i = 0; i < 3; i++) cur.tgt[i] += (goal.tgt[i] - cur.tgt[i]) * e;

    const yaw = cur.yaw + cur.sw * Math.sin(tt * 0.8);
    head.rotation.set(0.04 * Math.sin(tt * 0.6), yaw, 0);
    head.updateMatrixWorld(true);

    pMat.opacity = cur.pts; pts.visible = cur.pts > 0.01;
    axMat.opacity = cur.ax; axes.visible = cur.ax > 0.01;
    headMat.color.lerpColors(HEAD_DIM, HEAD_LIT, cur.head);
    ghostMat.opacity = 0.3 * cur.ghost; ghost.visible = cur.ghost > 0.01;
    devPivot.scale.setScalar(Math.max(0.001, cur.dev)); devPivot.visible = cur.dev > 0.01;
    dev.userData.tick(tt);

    // 點擊對準：裝置先偏一點，被「點」一下後滑回耳朵上，循環
    const cyc = calT % 3.2;
    if (goal.calib) {
      const k = cyc < 1.2 ? 0 : ease(Math.min(1, (cyc - 1.2) / 0.7));
      devOff.position.set(-1.6 * (1 - k), -1.1 * (1 - k), 1.2 * (1 - k));
      marker.getWorldPosition(_e); ring.position.copy(_e); ring.lookAt(cam.position);
      const rk = cyc >= 1.0 && cyc < 1.9 ? (cyc - 1.0) / 0.9 : -1;
      ringMat.opacity = rk >= 0 ? 0.9 * (1 - rk) : 0; ring.scale.setScalar(rk >= 0 ? 0.4 + 1.6 * rk : 1);
    } else { devOff.position.multiplyScalar(1 - e); ringMat.opacity = 0; }
    mkMat.opacity = cur.mk * (goal.calib ? 0.75 + 0.25 * Math.sin(tt * 6) : 0.9); marker.visible = cur.mk > 0.01;

    // 鏡頭：看耳朵的步驟把目標換成耳朵的世界座標
    _t.fromArray(cur.tgt);
    if (goal.earCam) { marker.getWorldPosition(_e); _t.lerp(_e, Math.min(1, cur.mk)); }
    cam.position.set(_t.x + cur.dist * Math.sin(cur.az) * Math.cos(cur.el), _t.y + cur.dist * Math.sin(cur.el), _t.z + cur.dist * Math.cos(cur.az) * Math.cos(cur.el));
    cam.lookAt(_t);

    // HUD
    let h = '';
    const yd = -yaw / D, pd = head.rotation.x / D;
    if (goal === S.p1) h = 'MediaPipe Face Landmarker\n<b>468</b> 個特徵點 · 每一幀';
    else if (goal === S.p2) h = `轉向  <b>${yd.toFixed(1).padStart(6)}°</b>\n俯仰  <b>${pd.toFixed(1).padStart(6)}°</b>\n距離  <b>${(55 + 3 * Math.sin(tt * 0.5)).toFixed(1)} cm</b>`;
    else if (goal === S.p3) h = `真實轉向       <b>${Math.abs(yd).toFixed(1).padStart(5)}°</b>\nMediaPipe 估計  ${Math.abs(est(yd)).toFixed(1).padStart(5)}°`;
    else if (goal === S.p4) h = '耳朵中心（標準臉座標）\n<b>x 8.5  y 0.0  z −6.7</b> cm';
    else if (goal === S.p5) h = '遮擋頭：只寫入深度、不畫顏色\n<b>綠色虛影</b> = 被擋住、不會畫出的部分';
    else if (goal === S.p6) { const k = cyc < 1.2 ? 0 : ease(Math.min(1, (cyc - 1.2) / 0.7)); h = `點擊 → 射線 → 最近點\n位移  <b>${(2.3 * (1 - k)).toFixed(2)} cm</b>`; }
    hud.classList.toggle('on', !!h); if (h && hud.innerHTML !== h) hud.innerHTML = h;
    R.render(scene, cam);
  })(performance.now());
}

// =====================================================================
// Status Wave：六顆燈＋六條曲線
// =====================================================================
{
  const pix = [...document.querySelectorAll('#swPix i')], cv = $('swPlot'), g = cv.getContext('2d');
  const vis = onScreen(cv);
  let tt = 0, t0 = performance.now();
  function size() { const d = Math.min(2, devicePixelRatio || 1); cv.width = cv.clientWidth * d; cv.height = cv.clientHeight * d; }
  new ResizeObserver(size).observe(cv); size();
  const MAX = 3.36;
  (function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(64, now - t0) / 1000; t0 = now;
    if (!vis.on) return;
    if (!paused()) tt += dt;
    pix.forEach((el, i) => {
      const v = wave(tt, i) / MAX;
      el.style.background = `rgba(127,232,196,${0.12 + 0.88 * v})`;
      el.style.boxShadow = `0 0 ${4 + 30 * v}px rgba(127,232,196,${0.7 * v})`;
    });
    const W = cv.width, H = cv.height, P = 4; g.clearRect(0, 0, W, H);
    g.lineWidth = Math.max(1, W / 500);
    for (let i = 0; i < 6; i++) {
      g.strokeStyle = `rgba(127,232,196,${0.25 + i * 0.12})`; g.beginPath();
      for (let x = 0; x <= W; x += 3) { const t = tt - P + (x / W) * P, y = H - 6 - (H - 12) * wave(t, i) / MAX; x ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
    }
    g.fillStyle = '#f5f5f7'; g.fillRect(W - 2, 0, 2, H);
  })(performance.now());
}
