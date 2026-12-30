// Fusion des cartes de profondeur (TSDF) puis extraction d'un maillage (surface nets).
// Donne du volume aux meubles. Calcul pur, exécuté dans un worker.
import { pointInPolygon, distToWalls } from '../../../shared/geometry.js';
import { ceilingAt } from '../../../shared/ceiling.js';

/** Matrice 3x3 (lignes) caméra → pièce d'un quaternion. */
export function rot([x, y, z, w]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

/** Écarte les pixels au bord des objets, où la profondeur mélange premier plan et arrière-plan. */
function dropEdges({ data, w, h }) {
  const out = data.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * w + x, v = data[o];
    if ((x + 1 < w && Math.abs(data[o + 1] - v) > v * 0.12) || (x && Math.abs(data[o - 1] - v) > v * 0.12)
      || (y + 1 < h && Math.abs(data[o + w] - v) > v * 0.12) || (y && Math.abs(data[o - w] - v) > v * 0.12)) out[o] = 0;
  }
  return out;
}

export function fuse({ floor, height, slopes = [], depths, photos, maxVoxels = 2.2e6, maxFrames = 140 }) {
  const xs = floor.map((p) => p[0]), zs = floor.map((p) => p[1]);
  const x0 = Math.min(...xs), z0 = Math.min(...zs), W = Math.max(...xs) - x0, D = Math.max(...zs) - z0;
  const s = Math.max(0.04, Math.cbrt((W * D * height) / maxVoxels));
  const nx = Math.ceil(W / s) + 1, ny = Math.ceil(height / s) + 1, nz = Math.ceil(D / s) + 1;
  const T = new Float32Array(nx * ny * nz).fill(1), S = new Float32Array(nx * ny * nz), trunc = 3 * s;
  // Colonnes strictement à l'intérieur de la pièce : les murs sont déjà modélisés par le contour.
  const cols = [];
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const q = [x0 + i * s, z0 + k * s];
    if (pointInPolygon(q, floor) && distToWalls(q, floor) > 0.07) cols.push(i, k);
  }
  const step = Math.max(1, depths.length / maxFrames);
  for (let f = 0; f < depths.length; f += step) {
    const d = depths[Math.floor(f)], R = rot(d.q), [px, py, pz] = d.p, k = (d.scale ?? 1) / 1000, data = dropEdges(d);
    for (let c = 0; c < cols.length; c += 2) {
      const X = x0 + cols[c] * s - px, Z = z0 + cols[c + 1] * s - pz;
      // Coordonnées caméra, linéaires en Y le long de la colonne.
      let Y = -py, cx = R[0] * X + R[3] * Y + R[6] * Z, cy = R[1] * X + R[4] * Y + R[7] * Z, cz = -(R[2] * X + R[5] * Y + R[8] * Z);
      const dx = R[3] * s, dy = R[4] * s, dz = -R[5] * s;
      let idx = (cols[c + 1] * ny * nx) + cols[c];
      for (let j = 0; j < ny; j++, cx += dx, cy += dy, cz += dz, idx += nx) {
        if (cz < 0.15) continue;
        const u = Math.floor(d.cx + (d.fx * cx) / cz), v = Math.floor(d.cy - (d.fy * cy) / cz);
        if (u < 0 || v < 0 || u >= d.w || v >= d.h) continue;
        const m = data[v * d.w + u] * k;
        if (m < 0.15 || m > 7) continue;
        const sdf = m - cz;
        if (sdf < -trunc) continue;
        const w = 1 / (0.5 + m * m), t = sdf > trunc ? 1 : sdf / trunc;
        T[idx] = (T[idx] * S[idx] + t * w) / (S[idx] + w);
        S[idx] += w;
      }
    }
  }

  // --- Surface nets ---
  const at = (i, j, k) => (k * ny + j) * nx + i;
  const vid = new Int32Array(nx * ny * nz).fill(-1), V = [], E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const corner = new Float64Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let neg = 0, seen = true;
    for (let c = 0; c < 8; c++) {
      const id = at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2));
      if (!S[id]) { seen = false; break; }
      corner[c] = T[id];
      if (corner[c] < 0) neg++;
    }
    if (!seen || !neg || neg === 8) continue;
    let x = 0, y = 0, z = 0, n = 0;
    for (const [a, b] of E) {
      if ((corner[a] < 0) === (corner[b] < 0)) continue;
      const t = corner[a] / (corner[a] - corner[b]);
      x += (a & 1) + t * ((b & 1) - (a & 1));
      y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
      z += (a >> 2) + t * ((b >> 2) - (a >> 2));
      n++;
    }
    vid[at(i, j, k)] = V.length / 3;
    V.push(x0 + (i + x / n) * s, (j + y / n) * s, z0 + (k + z / n) * s);
  }
  let tris = [];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) tris.push(a, c, b, a, d, c); else tris.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const o = at(i, j, k), neg = T[o] < 0;
    if (!S[o]) continue;
    if (S[o + 1] && T[o + 1] < 0 !== neg) quad(vid[at(i, j - 1, k - 1)], vid[at(i, j, k - 1)], vid[o], vid[at(i, j - 1, k)], !neg);
    if (S[o + nx] && T[o + nx] < 0 !== neg) quad(vid[at(i - 1, j, k - 1)], vid[at(i - 1, j, k)], vid[o], vid[at(i, j, k - 1)], !neg);
    if (S[o + nx * ny] && T[o + nx * ny] < 0 !== neg) quad(vid[at(i - 1, j - 1, k)], vid[at(i, j - 1, k)], vid[o], vid[at(i - 1, j, k)], !neg);
  }
  // Retrait du sol, du plafond, et des petits morceaux isolés (bruit).
  const kept = [], room = { floor, height, slopes }, top3 = (n) => ceilingAt(room, [V[n * 3], V[n * 3 + 2]]) - (slopes.length ? 0.12 : 0.08);
  for (let t = 0; t < tris.length; t += 3) {
    const y = (V[tris[t] * 3 + 1] + V[tris[t + 1] * 3 + 1] + V[tris[t + 2] * 3 + 1]) / 3;
    if (y > 0.07 && y < top3(tris[t])) kept.push(tris[t], tris[t + 1], tris[t + 2]);
  }
  tris = kept;
  const parent = Int32Array.from({ length: V.length / 3 }, (_, i) => i);
  const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  for (let t = 0; t < tris.length; t += 3) { parent[find(tris[t])] = find(tris[t + 1]); parent[find(tris[t + 1])] = find(tris[t + 2]); }
  const size = new Map();
  for (let t = 0; t < tris.length; t += 3) { const r = find(tris[t]); size.set(r, (size.get(r) ?? 0) + 1); }
  const minTris = 0.06 / (s * s); // ≈ 0,03 m² de surface

  // --- Choix de la photo pour chaque triangle ---
  const cams = photos.map((f) => ({ ...f, R: rot(f.q) })), top = Math.max(0, ...photos.map((f) => f.rank));
  const project = (f, X, Y, Z) => {
    const x = X - f.p[0], y = Y - f.p[1], z = Z - f.p[2], R = f.R, d = -(R[2] * x + R[5] * y + R[8] * z);
    if (d < 0.1) return null;
    const u = (f.cx + (f.fx * (R[0] * x + R[3] * y + R[6] * z)) / d) / f.w, v = (f.cy - (f.fy * (R[1] * x + R[4] * y + R[7] * z)) / d) / f.h;
    return u < 0.005 || v < 0.005 || u > 0.995 || v > 0.995 ? null : [u, 1 - v];
  };
  const hidden = (P, cam) => {
    const dx = cam[0] - P[0], dy = cam[1] - P[1], dz = cam[2] - P[2], L = Math.hypot(dx, dy, dz);
    for (let t = 2.2 * s; t < L - s; t += s) {
      const i = Math.round((P[0] + (dx * t) / L - x0) / s), j = Math.round((P[1] + (dy * t) / L) / s), k = Math.round((P[2] + (dz * t) / L - z0) / s);
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return false;
      const o = at(i, j, k);
      if (S[o] && T[o] < 0) return true;
    }
    return false;
  };
  const buckets = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    if (size.get(find(tris[t])) < minTris) continue;
    const p = [0, 1, 2].map((n) => [V[tris[t + n] * 3], V[tris[t + n] * 3 + 1], V[tris[t + n] * 3 + 2]]), [a, b, c] = p;
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], g = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]], nl = Math.hypot(...n);
    if (nl < 1e-10) continue;
    const m = [0, 1, 2].map((q) => (a[q] + b[q] + c[q]) / 3);
    const scores = [];
    cams.forEach((f, i) => {
      const v = [f.p[0] - m[0], f.p[1] - m[1], f.p[2] - m[2]], L = Math.hypot(...v), cos = (v[0] * n[0] + v[1] * n[1] + v[2] * n[2]) / (L * nl);
      if (cos > 0.1) scores.push([(cos / (0.5 + L * L)) * 32 ** (f.rank - top), i]);
    });
    scores.sort((q, r) => r[0] - q[0]);
    let photo = -1, uv = [0, 0, 0, 0, 0, 0];
    for (const [, i] of scores) {
      const q = p.map((k) => project(cams[i], ...k));
      if (q.some((k) => !k) || hidden(m, cams[i].p)) continue;
      photo = i; uv = q.flat(); break;
    }
    if (!buckets.has(photo)) buckets.set(photo, { pos: [], uv: [] });
    const B = buckets.get(photo);
    B.pos.push(...a, ...b, ...c); B.uv.push(...uv);
  }
  const total = [...buckets.values()].reduce((q, b) => q + b.pos.length, 0);
  const position = new Float32Array(total), uv = new Float32Array((total / 3) * 2), groups = [];
  let o = 0;
  for (const [photo, b] of buckets) {
    position.set(b.pos, o); uv.set(b.uv, (o / 3) * 2);
    groups.push({ photo, start: o / 3, count: b.pos.length / 3 });
    o += b.pos.length;
  }
  return { position, uv, groups, voxel: s };
}
