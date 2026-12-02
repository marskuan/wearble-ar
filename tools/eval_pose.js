// 準度評估（開發用）：在 ?src=test/test_head.mp4&fov=39.6&pose=<方法> 的頁面 console 執行
//   const { evalPose } = await import('./tools/eval_pose.js'); await evalPose()
// 測試影片的真實相機姿態是已知的（render 時 yaw = 65°·sin、pitch = 6°·sin，Blender 50mm 鏡頭），
// 把裝置的中心／上端／下端三點，用 AR 姿態投影和用真實相機投影的位置相比（像素），
// 並用最小平方找出最佳的固定偏差校正。
export async function evalPose({ step = 5, includeHidden = false, withRot = true } = {}) {
  const { ears, headRoot, camera, THREE } = window.__ar.dbg;
  const E = ears.L.center.clone();
  const W = 1280, H = 720, F = 1280 * 50 / 36;
  const hc = new THREE.Vector3(0.5, 1.0, -6.0);
  const trueProj = (P, t) => {
    const tt = t / 5;
    const yaw = 65 * Math.sin(2 * Math.PI * tt) * Math.PI / 180, pitch = 6 * Math.sin(4 * Math.PI * tt) * Math.PI / 180;
    const d = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const C = hc.clone().addScaledVector(d, 75);
    const fwd = hc.clone().sub(C).normalize();
    const up = new THREE.Vector3(0, 1, 0); up.sub(fwd.clone().multiplyScalar(up.dot(fwd))).normalize();
    const right = fwd.clone().cross(up).normalize();
    const q = P.clone().sub(C);
    return [W / 2 + F * q.dot(right) / q.dot(fwd), H / 2 - F * q.dot(up) / q.dot(fwd)];
  };
  const estProj = (P) => { const w = P.clone().applyMatrix4(headRoot.matrix); w.project(camera); return [(w.x + 1) / 2 * W, (1 - w.y) / 2 * H]; };
  const pts = [E.clone(), E.clone().add(new THREE.Vector3(0, 2.6, -0.5)), E.clone().add(new THREE.Vector3(0, -2.6, 0.8))];
  const frames = [];
  for (let k = 0; k < 150; k += step) {
    const t = (k + 0.5) / 30, yawd = 65 * Math.sin(2 * Math.PI * t / 5);
    if (!includeHidden && yawd < -15) continue;
    await window.__ar.compareAt(t, null, 'tmp.jpg');
    frames.push(headRoot.visible ? { t, M: headRoot.matrix.clone(), yawd } : { t, miss: true, yawd });
  }
  const ok = frames.filter(f => !f.miss);
  // 校正 = 先繞標準臉原點轉 rot（度），再平移 delta（cm）
  const eul = new THREE.Euler(), qq = new THREE.Quaternion();
  const err = (p) => {
    qq.setFromEuler(eul.set(...p.slice(3).map(THREE.MathUtils.degToRad)));
    let s = 0, n = 0; const per = [];
    for (const f of ok) {
      headRoot.matrix.copy(f.M); let fe = 0;
      for (const P of pts) { const a = estProj(P.clone().applyQuaternion(qq).add(new THREE.Vector3(p[0], p[1], p[2]))), b = trueProj(P, f.t); fe += (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; }
      s += fe; n += pts.length; per.push(Math.round(Math.sqrt(fe / pts.length)));
    }
    return { rms: Math.sqrt(s / n), per };
  };
  const nP = withRot ? 6 : 3;
  let p = [0, 0, 0, 0, 0, 0]; const base = err(p);
  for (let it = 0; it < 80; it++) for (let ax = 0; ax < nP; ax++) for (const st of (ax < 3 ? [0.4, 0.1, 0.02] : [4, 1, 0.25])) for (const sg of [1, -1]) {
    const p2 = p.slice(); p2[ax] += sg * st; if (err(p2).rms < err(p).rms) p = p2;
  }
  const fin = err(p); const delta = { toArray: () => p };
  return {
    mode: new URLSearchParams(location.search).get('pose'), n: ok.length, miss: frames.length - ok.length,
    rawRms: +base.rms.toFixed(1), rawPer: base.per.join(','), bias: delta.toArray().map(x => +x.toFixed(2)),
    biasRms: +fin.rms.toFixed(1), biasPer: fin.per.join(','), yaws: ok.map(f => Math.round(f.yawd)).join(','),
  };
}
