// 頭部姿態：把 MediaPipe 標準臉（cm）用相似轉換對到偵測到的臉點（像素）。
// dst = s · R · src + t   （Horn 四元數法，最小平方）

// 只用不太會隨表情動的點：額頭、鼻樑、眼角、顴骨、臉側。避開嘴、下巴、眉毛。
export const STABLE = [
  10, 151, 9, 8, 109, 338, 67, 297, 108, 337, 69, 299, 104, 333,
  168, 6, 197, 195, 5, 4, 1, 45, 275, 48, 278, 98, 327,
  33, 133, 362, 263, 130, 359,
  116, 345, 117, 346, 118, 347, 123, 352, 50, 280, 205, 425, 187, 411,
  234, 454, 127, 356, 93, 323, 132, 361, 162, 389, 21, 251, 54, 284,
];

function jacobi4(A) {
  const a = A.map(r => r.slice());
  const v = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q];
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (let k = 0; k < 4; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (let k = 0; k < 4; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2], a[3][3]], vecs: v };
}

// src, dst: 陣列 [[x,y,z],…]；idx：要用的點。回傳 {s, q:[x,y,z,w], t:[x,y,z], rms}
export function solvePose(src, dst, idx, wts = null) {
  const n = idx.length;
  let wsum = 0; for (const i of idx) wsum += wts ? wts[i] : 1;
  const ms = [0, 0, 0], md = [0, 0, 0];
  for (const i of idx) { const w = (wts ? wts[i] : 1) / wsum; for (let k = 0; k < 3; k++) { ms[k] += src[i][k] * w; md[k] += dst[i][k] * w; } }
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let ss = 0;
  for (const i of idx) {
    const w = wts ? wts[i] : 1;
    const a = [src[i][0] - ms[0], src[i][1] - ms[1], src[i][2] - ms[2]];
    const b = [dst[i][0] - md[0], dst[i][1] - md[1], dst[i][2] - md[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += w * a[r] * b[c];
    ss += w * (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
  }
  const [[Sxx, Sxy, Sxz], [Syx, Syy, Syz], [Szx, Szy, Szz]] = S;
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  const { vals, vecs } = jacobi4(N);
  let bi = 0; for (let k = 1; k < 4; k++) if (vals[k] > vals[bi]) bi = k;
  let [w, x, y, z] = [vecs[0][bi], vecs[1][bi], vecs[2][bi], vecs[3][bi]];
  const qn = Math.hypot(w, x, y, z); w /= qn; x /= qn; y /= qn; z /= qn;
  const R = quatToMat([x, y, z, w]);
  // 尺度：Σ b·(R a) / Σ|a|² = trace(R S)... 直接算
  let num = 0;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) num += R[r][c] * S[c][r];
  const s = num / ss;
  const Rms = mul3(R, ms);
  const t = [md[0] - s * Rms[0], md[1] - s * Rms[1], md[2] - s * Rms[2]];
  let err = 0;
  for (const i of idx) {
    const p = mul3(R, src[i]);
    for (let k = 0; k < 3; k++) { const d = s * p[k] + t[k] - dst[i][k]; err += d * d; }
  }
  return { s, q: [x, y, z, w], t, rms: Math.sqrt(err / n) };
}

// 透視版：已知焦距 f（像素），把每個臉點依它自己的深度反投影回 3D（公分，OpenCV 座標：x 右、y 下、z 往前），
// 再做相似轉換；用「臉跟標準臉一樣大」反推距離，迭代幾次收斂（跟 MediaPipe 幾何管線同一個想法）。
// lm：MediaPipe 正規化臉點；回傳 {s, q, t(cm), rms}，dst = s·R·c + t
export function solvePosePerspective(src, lm, idx, W, H, f, zScale = 1, wts = null) {
  const cx = W / 2, cy = H / 2, n = 468;
  // 1) 弱透視初值：像素/公分
  const px = new Array(n);
  for (let i = 0; i < n; i++) px[i] = [lm[i].x * W, lm[i].y * H, lm[i].z * W * zScale];
  let r = solvePose(src, px, idx, wts);
  let spx = r.s;                          // 像素 / 公分
  let mz = 0; for (const i of idx) mz += px[i][2] / idx.length;
  let Z0 = f / spx;                        // 臉中心到鏡頭的距離（公分）
  const P = new Array(n);
  for (let it = 0; it < 4; it++) {
    for (let i = 0; i < n; i++) {
      const Z = Z0 + (px[i][2] - mz) / spx;
      P[i] = [(px[i][0] - cx) * Z / f, (px[i][1] - cy) * Z / f, Z];
    }
    r = solvePose(src, P, idx, wts);
    // 重建出來的臉是標準臉的 r.s 倍 → 假設真臉等於標準臉大小，距離要除以 r.s
    Z0 /= r.s; spx *= r.s;
    if (Math.abs(r.s - 1) < 1e-4) break;
  }
  return r;
}

export function quatToMat([x, y, z, w]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}
function mul3(M, v) { return [0, 1, 2].map(r => M[r][0] * v[0] + M[r][1] * v[1] + M[r][2] * v[2]); }

// One Euro 濾波：慢動作時強力平滑（去抖），快動作時跟得上（不拖影）
const alpha = (cut, dt) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));
export class OneEuro {
  constructor(minCut = 1.5, beta = 0.01, dCut = 1) { Object.assign(this, { minCut, beta, dCut }); this.x = null; this.dx = 0; }
  reset() { this.x = null; this.dx = 0; }
  filter(v, dt) {
    if (this.x === null) { this.x = v; return v; }
    const d = (v - this.x) / dt;
    this.dx += alpha(this.dCut, dt) * (d - this.dx);
    this.x += alpha(this.minCut + this.beta * Math.abs(this.dx), dt) * (v - this.x);
    return this.x;
  }
}
// 四元數版：用角速度決定截止頻率，再 slerp
export class OneEuroQuat {
  constructor(minCut = 1.5, beta = 0.6, dCut = 1) { Object.assign(this, { minCut, beta, dCut }); this.q = null; this.w = 0; }
  reset() { this.q = null; this.w = 0; }
  filter(q, dt) { // q: THREE.Quaternion（會被改寫成結果）
    if (!this.q) { this.q = q.clone(); return q; }
    if (this.q.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
    const ang = this.q.angleTo(q) / dt;
    this.w += alpha(this.dCut, dt) * (ang - this.w);
    this.q.slerp(q, alpha(this.minCut + this.beta * Math.abs(this.w), dt));
    return q.copy(this.q);
  }
}
