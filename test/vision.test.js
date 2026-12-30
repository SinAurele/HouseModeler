import test from 'node:test';
import assert from 'node:assert/strict';
import { fuse, rot } from '../web/src/viewer/fusion.js';
import { estimateFocal } from '../shared/focal.js';
import { photoTargets } from '../shared/geometry.js';

const quat = (yaw, pitch) => { const a = (yaw * Math.PI) / 360, b = (pitch * Math.PI) / 360; return [Math.cos(a) * Math.sin(b), Math.sin(a) * Math.cos(b), -Math.sin(a) * Math.sin(b), Math.cos(a) * Math.cos(b)]; };

test('fusion : un meuble de dimensions connues est reconstruit à quelques cm', () => {
  // Pièce 4×3×2,5 m, boîte 1×0,8×0,6 m au milieu ; cartes de profondeur calculées par lancer de rayons.
  const box = { lo: [1.5, 0, 1.2], hi: [2.5, 0.8, 1.8] }, room = { lo: [0, 0, 0], hi: [4, 2.5, 3] };
  const cast = (o, d) => {
    let t = Infinity;
    for (let a = 0; a < 3; a++) if (d[a]) t = Math.min(t, ((d[a] > 0 ? room.hi[a] : room.lo[a]) - o[a]) / d[a]);
    let n = 0, f = Infinity;
    for (let a = 0; a < 3; a++) { const p = (box.lo[a] - o[a]) / d[a], q = (box.hi[a] - o[a]) / d[a]; n = Math.max(n, Math.min(p, q)); f = Math.min(f, Math.max(p, q)); }
    return n < f && n > 0 ? Math.min(t, n) : t;
  };
  const w = 80, h = 60, f = 60, depths = [];
  for (const p of [[0.5, 1.5, 0.5], [3.5, 1.5, 0.5], [3.5, 1.5, 2.6], [0.5, 1.5, 2.6]]) for (let yaw = 0; yaw < 360; yaw += 45) for (const pitch of [-35, 0]) {
    const q = quat(yaw, pitch), R = rot(q), data = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = [(x + 0.5 - w / 2) / f, -(y + 0.5 - h / 2) / f, -1];
      data[y * w + x] = Math.round(cast(p, [0, 1, 2].map((r) => R[r * 3] * c[0] + R[r * 3 + 1] * c[1] + R[r * 3 + 2] * c[2])) * 1000);
    }
    depths.push({ w, h, fx: f, fy: f, cx: w / 2, cy: h / 2, p, q, data });
  }
  const photos = depths.map((d) => ({ ...d, rank: 0 }));
  const m = fuse({ floor: [[0, 0], [4, 0], [4, 3], [0, 3]], height: 2.5, depths, photos });
  assert.ok(m.position.length > 3000, 'maillage présent');
  // Étendue mesurée aux percentiles 2 et 98 : un sommet isolé ne représente pas le meuble.
  const axis = [0, 1, 2].map((k) => Array.from(m.position).filter((_, i) => i % 3 === k).sort((x, y) => x - y));
  const lo = axis.map((v) => v[Math.floor(v.length * 0.02)]), hi = axis.map((v) => v[Math.floor(v.length * 0.98)]);
  for (const a of [0, 2]) { assert.ok(Math.abs(lo[a] - box.lo[a]) < 0.05, `min ${a}: ${lo[a]}`); assert.ok(Math.abs(hi[a] - box.hi[a]) < 0.05, `max ${a}: ${hi[a]}`); }
  assert.ok(Math.abs(hi[1] - 0.8) < 0.05);
  // Orientation : les normales sortent du meuble (dessus vers le haut).
  let up = 0, down = 0, textured = 0;
  for (let i = 0; i < m.position.length; i += 9) {
    const P = m.position, e = [0, 1, 2].map((k) => P[i + 3 + k] - P[i + k]), g = [0, 1, 2].map((k) => P[i + 6 + k] - P[i + k]);
    const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]], ny = n[1] / Math.hypot(...n);
    if (P[i + 1] > 0.7 && Math.abs(ny) > 0.7) ny > 0 ? up++ : down++;
  }
  for (const g of m.groups) if (g.photo >= 0) textured += g.count;
  assert.ok(up > 50 && down < up * 0.02, `haut ${up}, bas ${down}`);
  assert.ok(textured / (m.position.length / 3) > 0.9, 'surfaces rattachées à une photo');
});

test('focale retrouvée à partir de la rotation', () => {
  const w = 72, h = 96, real = 80;
  const tex = (d) => 0.5 + 0.2 * Math.sin(5 * d[0] + 3 * d[1]) + 0.2 * Math.sin(7 * d[2] - 4 * d[1] + 1) + 0.1 * Math.sin(15 * d[0] * d[2] + 9 * d[1]);
  const frames = photoTargets(48, 62).map(({ yaw, pitch }) => {
    const q = quat(yaw, pitch), R = rot(q), gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = [x - w / 2, -(y - h / 2), -real], n = Math.hypot(...c);
      gray[y * w + x] = tex([0, 1, 2].map((r) => (R[r * 3] * c[0] + R[r * 3 + 1] * c[1] + R[r * 3 + 2] * c[2]) / n));
    }
    return { gray, w, h, q };
  });
  for (const guess of [66, 74, 95]) {
    const r = estimateFocal(frames, guess);
    assert.ok(r && Math.abs(r.f / real - 1) < 0.02, `depuis ${guess} : ${r?.f}`);
  }
  assert.equal(estimateFocal(frames.map((f) => ({ ...f, gray: new Float32Array(w * h) })), 80), null);
});
