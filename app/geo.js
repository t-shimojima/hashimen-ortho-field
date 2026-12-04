// オルソ座標 ⇔ 360°画像の変換（ortho_engine/pano.py と同じ式）
// yaw：数学の向き（反時計回り）。0 = 道路方向 +x、+90° = +y（車道側）。
// Photo Sphere Viewer の yaw は右回りが正なので psvYaw = -yaw。pitch は上が正。

// 路面の高さ：車道 z = a·y + b·y²。歩道（y < curb_y）は 縁石位置の車道の高さ + 段差 step の水平面。
const hasCurb = (s) => s.curb_y != null && !!s.step;
export function surfZ(y, surf) {
  const z = surf.a * y + surf.b * y * y;
  if (!hasCurb(surf) || y >= surf.curb_y) return z;
  const yc = surf.curb_y;
  return surf.a * yc + surf.b * yc * yc + surf.step;
}

/** オルソ (x, y) → カメラ cam={x,y,z} から見た {yaw, pitch} [rad] */
export function orthoToPano(cam, x, y, surf) {
  const dx = x - cam.x, dy = y - cam.y;
  const z = surfZ(y, surf);
  return { yaw: Math.atan2(dy, dx), pitch: Math.atan2(z - cam.z, Math.hypot(dx, dy)) };
}

/** {yaw, pitch} の視線と路面 z(y) の交点 → {x, y}。地平線より上は null。 */
export function panoToOrtho(cam, yaw, pitch, surf, iters = 5) {
  if (pitch >= -1e-6) return null;
  const cp = Math.cos(pitch);
  const d = [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
  const road = (y) => surf.a * y + surf.b * y * y;
  let t = -cam.z / d[2];
  for (let i = 0; i < iters; i++) {
    const y = cam.y + t * d[1];
    t = (road(y) - cam.z) / d[2];
    if (t <= 0) return null;
  }
  if (hasCurb(surf)) {
    // 車道面・歩道面のうち手前で当たる方。どちらでもなければ縁石の面（ortho_engine/surface.py と同じ）
    const yc = surf.curb_y, cands = [];
    if (cam.y + t * d[1] >= yc) cands.push(t);
    const ts = (road(yc) + surf.step - cam.z) / d[2];
    if (ts > 0 && cam.y + ts * d[1] < yc) cands.push(ts);
    if (cands.length) t = Math.min(...cands);
    else {
      if (Math.abs(d[1]) < 1e-12) return null;
      t = (yc - cam.y) / d[1];
      if (t <= 0) return null;
    }
  }
  return { x: cam.x + t * d[0], y: cam.y + t * d[1] };
}

export const toPsvYaw = (yaw) => -yaw;
export const fromPsvYaw = (psvYaw) => -psvYaw;

/** 最も水平距離が近い撮影位置の番号 */
export function nearestCamera(cams, x, y) {
  let best = 0, bd = Infinity;
  cams.forEach((c, i) => { const d = Math.hypot(c.x - x, c.y - y); if (d < bd) { bd = d; best = i; } });
  return best;
}
