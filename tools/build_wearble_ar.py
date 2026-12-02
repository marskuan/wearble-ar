# Wearble（CMF Refined White Seam）→ AR 用 GLB ＋ 驗證圖／測試影片
# 用法（唯讀開檔，不會存回 .blend）：
#   blender -b "<CMF Refined White Seam.blend>" --python build_wearble_ar.py -- <ear-ar 資料夾> [--video] [--check]
#
# 1. 「women model」頭模 → 用 ICP 對上 MediaPipe 標準臉（canonical face，單位 cm，+X=本人左、+Y=上、+Z=臉朝前）
# 2. 在標準臉座標裡找左耳，把 Wearble 戴上去（C 形開口包住耳朵、燈朝外）
# 3. 匯出 assets/wearble.glb（Wearble 零件＋遮擋頭），可選算驗證圖、測試影片
import bpy, bmesh, sys, os, json, math
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:]
ROOT = argv[0]
DO_VIDEO = "--video" in argv
DO_CHECK = "--check" in argv
OUT_GLB = os.path.join(ROOT, "assets", "wearble.glb")
CANON_OBJ = os.path.join(ROOT, "tools", "canonical_face_model.obj")
TEST_DIR = os.path.join(ROOT, "test"); os.makedirs(TEST_DIR, exist_ok=True)

# ---- 可調參數（cm，標準臉座標）----
P = dict(
    top_gap=0.15,      # 裝置頂端比耳朵頂端高多少
    back_gap=0.05,     # 裝置後緣比耳朵後緣再往後多少
    inner_gap=0.05,    # 裝置內側離頭皮多遠
    occ_shrink=0.25,   # 遮擋頭內縮
    ear_shrink=0.08,   # 耳朵附近只縮一點（耳廓很薄，縮太多就擋不住耳後的裝置）
    # MediaPipe 臉點→姿態 的系統偏差校正（cm，標準臉座標）。用測試影片的真實相機姿態做最小平方求得，
    # 18 格可見畫面的重投影誤差 23px → 16px。只套在匯出的 GLB。
    mp_bias=(-0.42, 0.26, 0.60),
    occ_ratio=0.35,    # 遮擋頭減面比例
)
PARTS = ["Wearble", "Recessed satin indicator insert"] + [f"Pixel 0{i} · frosted mint" for i in range(1, 7)]

dg = bpy.context.evaluated_depsgraph_get()

def eval_mesh_world(obj):
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), depsgraph=dg)
    me.transform(obj.matrix_world)
    return me

# ---------- 頭模 ----------
print("STEP 頭模", flush=True)
head = bpy.data.objects["women model"]
hme = eval_mesh_world(head)
mat_names = [m.name if m else "" for m in hme.materials]
skin_i = mat_names.index("Skin_Blend_01")
iris_i = mat_names.index("Eye_Inner_Iris_SSS_01")
V = np.zeros(len(hme.vertices) * 3); hme.vertices.foreach_get("co", V); V = V.reshape(-1, 3)
mi = np.zeros(len(hme.polygons), int); hme.polygons.foreach_get("material_index", mi)
skin_v, iris_v = set(), set()
for p in hme.polygons:
    if p.material_index == skin_i: skin_v.update(p.vertices)
    elif p.material_index == iris_i: iris_v.update(p.vertices)
# 只用皮膚建 BVH
bm = bmesh.new(); bm.from_mesh(hme)
bm.faces.ensure_lookup_table()
kill = [f for f in bm.faces if f.material_index != skin_i]
bmesh.ops.delete(bm, geom=kill, context="FACES")
bvh = BVHTree.FromBMesh(bm)
skin_bm = bm

# 眼睛中心：虹膜點分兩群
I = V[list(iris_v)]
c0, c1 = I[np.argmin(I[:, 0])], I[np.argmax(I[:, 0])]
d = I.max(0) - I.min(0); ax = int(np.argmax(d))
c0, c1 = I[np.argmin(I[:, ax])], I[np.argmax(I[:, ax])]
for _ in range(20):
    lab = np.linalg.norm(I - c0, axis=1) > np.linalg.norm(I - c1, axis=1)
    c0, c1 = I[~lab].mean(0), I[lab].mean(0)
E = [c0, c1]

# ---------- 標準臉 ----------
print("STEP 標準臉", flush=True)
C = np.array([[float(x) for x in l.split()[1:4]] for l in open(CANON_OBJ, encoding="utf-8") if l.startswith("v ")])
eyeR_c = (C[33] + C[133]) / 2; eyeL_c = (C[263] + C[362]) / 2

def umeyama(src, dst):
    ms, md = src.mean(0), dst.mean(0); a, b = src - ms, dst - md
    U, D, Vt = np.linalg.svd(b.T @ a / len(src)); S = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0: S[2, 2] = -1
    R = U @ S @ Vt; s = np.trace(np.diag(D) @ S) / (a ** 2).sum(1).mean()
    return s, R, md - s * R @ ms

def nearest(P):
    return np.array([bvh.find_nearest(Vector(p))[0][:] for p in P])

EYE_W = 40
def icp(s, R, t, iters, eL, eR, ew=None):
    ew = EYE_W if ew is None else ew
    for _ in range(iters):
        Pp = (s * (R @ C.T)).T + t; Q = nearest(Pp)
        dd = np.linalg.norm(Pp - Q, axis=1); keep = dd <= np.percentile(dd, 90)
        src = np.vstack([C[keep]] + [eyeL_c[None]] * ew + [eyeR_c[None]] * ew)
        dst = np.vstack([Q[keep]] + [eL[None]] * ew + [eR[None]] * ew)
        s, R, t = umeyama(src, dst)
    Pp = (s * (R @ C.T)).T + t; dd = np.linalg.norm(Pp - nearest(Pp), axis=1)
    eye_err = np.linalg.norm(s * R @ eyeL_c + t - eL) + np.linalg.norm(s * R @ eyeR_c + t - eR)
    return s, R, t, float(np.sqrt((dd ** 2).mean())), float(eye_err), eL, eR

def rot_axis(axis, ang):
    axis = axis / np.linalg.norm(axis); K = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + math.sin(ang) * K + (1 - math.cos(ang)) * K @ K

best = None
for (eL, eR) in [(E[0], E[1]), (E[1], E[0])]:
    s0 = np.linalg.norm(eL - eR) / np.linalg.norm(eyeL_c - eyeR_c)
    a_c = (eyeL_c - eyeR_c); a_h = (eL - eR)
    a_c = a_c / np.linalg.norm(a_c); a_h = a_h / np.linalg.norm(a_h)
    v = np.cross(a_c, a_h); cth = float(a_c @ a_h)
    R0 = rot_axis(v, math.acos(max(-1, min(1, cth)))) if np.linalg.norm(v) > 1e-9 else np.eye(3)
    for k in range(12):
        R = rot_axis(a_h, 2 * math.pi * k / 12) @ R0
        t = (eL + eR) / 2 - s0 * R @ ((eyeL_c + eyeR_c) / 2)
        r = icp(s0, R, t, 12, eL, eR)
        score = r[3] + r[4]
        print("  start", k, round(r[3], 3), round(r[4], 3), flush=True)
        if best is None or score < best[0]: best = (score, r)
r = best[1]
s, R, t, rms, eye_err, _, _ = icp(r[0], r[1], r[2], 30, r[5], r[6])
# 眼球網格中心比眼角深，最後精修拿掉眼睛約束，只貼皮膚
s, R, t, rms, eye_err, _, _ = icp(s, R, t, 60, r[5], r[6], ew=0)
nose_h = s * R @ C[4] + t
print("ICP rms", rms, "eye_err", eye_err, "scale", s, flush=True)

# head = s R c + t  →  c = R^T (head - t) / s
M = np.eye(4); M[:3, :3] = R.T / s; M[:3, 3] = -R.T @ t / s
H2C = Matrix(M.tolist()); C2H = H2C.inverted()

# ---------- 在標準臉座標找左耳 ----------
print("STEP 在標準臉座標找左耳", flush=True)
Hc = (np.array(M[:3, :3]) @ V[list(skin_v)].T).T + M[:3, 3]
reg = Hc[(Hc[:, 0] > 4) & (np.abs(Hc[:, 1]) < 7) & (Hc[:, 2] < 2) & (Hc[:, 2] > -16)]
xmax = reg[:, 0].max()
ear = reg[reg[:, 0] > xmax - 1.5]
ear_top, ear_bot = ear[:, 1].max(), ear[:, 1].min()
ear_back, ear_front = ear[:, 2].min(), ear[:, 2].max()
ear_cy = (ear_top + ear_bot) / 2

# 耳後頭皮的 x（從外往內打射線）
def skin_x(y, z):
    o = C2H @ Vector((30, y, z)); dd = (C2H.to_3x3() @ Vector((-1, 0, 0))).normalized()
    hit = bvh.ray_cast(o, dd)
    return (H2C @ hit[0]).x if hit[0] else 7.0

# ---------- Wearble：裝置座標 → 標準臉 ----------
print("STEP Wearble：裝置座標 → 標準臉", flush=True)
# 裝置：+Z=上、-Y=朝外（燈在這面）、-X=朝前（C 形開口）
R_dc = np.array([[0, -1, 0], [0, 0, 1], [-1, 0, 0]], float)
parts = [bpy.data.objects[n] for n in PARTS]
meshes = {o.name: eval_mesh_world(o) for o in parts}
allv = np.concatenate([np.array([v.co[:] for v in m.vertices]) for m in meshes.values()])
Dc = (R_dc @ allv.T).T
dmin, dmax = Dc.min(0), Dc.max(0)
tx = skin_x(ear_cy, ear_back - 0.5) + P["inner_gap"] - dmin[0]
ty = ear_top + P["top_gap"] - dmax[1]
tz = ear_back - P["back_gap"] - dmin[2]
D2C = Matrix.Identity(4)
D2C.col[0][:3] = R_dc[:, 0]; D2C.col[1][:3] = R_dc[:, 1]; D2C.col[2][:3] = R_dc[:, 2]
D2C = Matrix.Translation((tx, ty, tz)) @ D2C

report = dict(icp_eye_err=round(eye_err,3), icp_scale=round(float(s), 4), icp_rms_cm=round(rms, 3),
              ear=dict(top=round(float(ear_top), 2), bot=round(float(ear_bot), 2), back=round(float(ear_back), 2),
                       front=round(float(ear_front), 2), xmax=round(float(xmax), 2)),
              device_size_cm=(dmax - dmin).round(2).tolist(), device_offset=[round(tx, 2), round(ty, 2), round(tz, 2)])

# ---------- 建匯出用物件 ----------
print("STEP 建匯出用物件", flush=True)
BIAS = Matrix.Translation(P["mp_bias"])
col = bpy.data.collections.new("AR_EXPORT")
to_bl = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))  # 標準臉 → Blender 慣例（匯出器會轉回 Y 上）
root = bpy.data.objects.new("Wearble_AR", None); col.objects.link(root)
new_objs = [root]
for n, me in meshes.items():
    me = me.copy(); me.transform(to_bl @ BIAS @ D2C)
    o = bpy.data.objects.new(n, me); col.objects.link(o); o.parent = root; new_objs.append(o)

# 遮擋頭：皮膚、減面、內縮
occ_me = bpy.data.meshes.new("HeadOccluder"); skin_bm.to_mesh(occ_me)
occ = bpy.data.objects.new("HeadOccluder", occ_me); col.objects.link(occ)
occ_me.transform(BIAS @ H2C)
occ_me.materials.clear()
print("REPORT_PRE" + json.dumps(report, ensure_ascii=False), flush=True)
scn = bpy.context.scene
scn.collection.children.link(col)
vl = bpy.context.view_layer
dec = occ.modifiers.new("dec", "DECIMATE"); dec.ratio = P["occ_ratio"]
dg2 = bpy.context.evaluated_depsgraph_get(); dg2.update()
dm = bpy.data.meshes.new_from_object(occ.evaluated_get(dg2), depsgraph=dg2)
occ.modifiers.remove(occ.modifiers["dec"]); occ.data = dm; occ_me = dm
print("STEP 內縮", flush=True)
b2 = bmesh.new(); b2.from_mesh(occ_me); b2.normal_update()
for v in b2.verts:
    near_ear = abs(v.co.x) > 6.5 and -10.5 < v.co.z < -1.5 and -4 < v.co.y < 6
    v.co -= v.normal * (P["ear_shrink"] if near_ear else P["occ_shrink"])
b2.to_mesh(occ_me); b2.free()
occ_me.transform(to_bl)
new_objs.append(occ)
report["occ_tris"] = sum(len(p.vertices) - 2 for p in occ_me.polygons)
print("STEP 匯出", flush=True)
for o in vl.objects: o.select_set(False)
for o in new_objs: o.select_set(True)
vl.objects.active = root
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format="GLB", use_selection=True, export_apply=False,
                          export_yup=True, export_animations=False, export_cameras=False, export_lights=False)
report["glb_bytes"] = os.path.getsize(OUT_GLB)

# ---------- 驗證圖／測試影片（頭模原位，裝置轉回頭模座標） ----------
print("STEP 驗證圖／測試影片（頭模原位，裝置轉回頭模座標）", flush=True)
def make_render_scene(with_device):
    sc = bpy.data.scenes.new("AR_RENDER")
    hme2 = head.data.copy()
    sk = bpy.data.materials.new("SkinSimple"); sk.use_nodes = True
    bs = sk.node_tree.nodes["Principled BSDF"]; bs.inputs["Base Color"].default_value = (0.78, 0.55, 0.43, 1); bs.inputs["Roughness"].default_value = 0.5
    ey = bpy.data.materials.new("EyeSimple"); ey.use_nodes = True
    be = ey.node_tree.nodes["Principled BSDF"]; be.inputs["Base Color"].default_value = (0.05, 0.03, 0.02, 1); be.inputs["Roughness"].default_value = 0.15
    for i, m in enumerate(hme2.materials):
        hme2.materials[i] = ey if (m and "Iris" in m.name) else sk
    hr = bpy.data.objects.new("HeadRender", hme2); sc.collection.objects.link(hr)
    dev = []
    if with_device:
        for n, me in meshes.items():
            m2 = me.copy(); m2.transform(C2H @ D2C)
            o = bpy.data.objects.new(n + "_chk", m2); sc.collection.objects.link(o); dev.append(o)
    # 相機：在標準臉座標的正前方 → 轉回頭模座標
    hc = C2H @ Vector((0.5, 1.0, -6.0))          # 頭中心附近
    cam_d = bpy.data.cameras.new("C"); cam_d.lens = 50
    cam = bpy.data.objects.new("C", cam_d); sc.collection.objects.link(cam); sc.camera = cam
    w = bpy.data.worlds.new("W"); sc.world = w
    w.use_nodes = True; w.node_tree.nodes["Background"].inputs[0].default_value = (0.22, 0.23, 0.25, 1)
    w.node_tree.nodes["Background"].inputs[1].default_value = 0.5
    Rh = C2H.to_3x3().normalized()
    def light(name, pc, power, size):
        ld = bpy.data.lights.new(name, "SUN"); ld.energy = power; ld.angle = 0.2
        lo = bpy.data.objects.new(name, ld); sc.collection.objects.link(lo)
        lo.location = C2H @ Vector(pc)
        lo.rotation_euler = (hc - lo.location).to_track_quat("-Z", "Y").to_euler()
    s_ = float(s)
    light("Key", (-30, 25, 45), 3.0, 0)
    light("Fill", (40, 5, 40), 1.0, 0)
    light("Rim", (10, 30, -50), 1.5, 0)
    sc.render.engine = "BLENDER_EEVEE"
    sc.render.resolution_x, sc.render.resolution_y = 1280, 720
    sc.view_settings.view_transform = "Standard"
    return sc, cam, hc, Rh

def place_cam(cam, hc, Rh, yaw, pitch, dist=75.0):
    tgt = hc if dist > 50 else C2H @ Vector((8.5, 0.8, -5.5))
    # 在標準臉座標：從臉前方（+Z）看，頭轉 yaw = 相機反向繞
    d = Vector((math.sin(math.radians(yaw)) * math.cos(math.radians(pitch)), math.sin(math.radians(pitch)), math.cos(math.radians(yaw)) * math.cos(math.radians(pitch))))
    cam.location = tgt + (Rh @ d) * dist * float(s)
    cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()
    up = Rh @ Vector((0, 1, 0))
    q = (tgt - cam.location).to_track_quat("-Z", "Y")
    # 讓相機的上方向對齊頭的 +Y
    cam_up = q @ Vector((0, 1, 0)); fwd = (tgt - cam.location).normalized()
    ang = cam_up.angle(up - fwd * up.dot(fwd))
    if (cam_up.cross(up - fwd * up.dot(fwd))).dot(fwd) < 0: ang = -ang
    cam.rotation_euler = (Matrix.Rotation(ang, 4, fwd) @ q.to_matrix().to_4x4()).to_euler()

if DO_CHECK:
    sc, cam, hc, Rh = make_render_scene(True)
    for tag, yaw, dist in [("front", 0, 75), ("left45", 45, 75), ("left80", 80, 75), ("right45", -45, 75), ("close_side", 85, 30), ("close_back", 140, 30)]:
        place_cam(cam, hc, Rh, yaw, 5, dist)
        sc.render.filepath = os.path.join(TEST_DIR, f"check_{tag}.png")
        bpy.ops.render.render(write_still=True, scene=sc.name)
if DO_VIDEO:
    for with_dev, name in [(False, "test_head.mp4"), (True, "test_head_gt.mp4")]:
        sc, cam, hc, Rh = make_render_scene(with_dev)
        FR = 150; sc.frame_start, sc.frame_end = 1, FR; sc.render.fps = 30
        for f in range(1, FR + 1):
            tt = (f - 1) / FR
            place_cam(cam, hc, Rh, 65 * math.sin(2 * math.pi * tt), 6 * math.sin(4 * math.pi * tt))
            cam.keyframe_insert("location", frame=f); cam.keyframe_insert("rotation_euler", frame=f)
        sc.render.image_settings.media_type = "VIDEO"
        sc.render.image_settings.file_format = "FFMPEG"
        sc.render.ffmpeg.format = "MPEG4"; sc.render.ffmpeg.codec = "H264"
        sc.render.ffmpeg.constant_rate_factor = "HIGH"
        sc.render.filepath = os.path.join(TEST_DIR, name)
        bpy.ops.render.render(animation=True, scene=sc.name)
print("REPORT" + json.dumps(report, ensure_ascii=False))
