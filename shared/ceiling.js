// Plafonds en pente (pièces sous toiture).
// Une pente est rattachée à un mur : { wall, low, run }. Le plafond est à `low` mètres au pied de ce mur
// et monte jusqu'à la hauteur de la pièce à `run` mètres du mur. Avec plusieurs pentes, la plus basse l'emporte.
import { area, dist } from './geometry.js';

const EPS = 1e-9;
/** Distance horizontale au mur (positive vers l'intérieur), sous forme linéaire k[0]·x + k[1]·z + k[2]. */
const wallLine = (floor, i) => {
  const a = floor[i], b = floor[(i + 1) % floor.length], L = dist(a, b) || 1, x = -(b[1] - a[1]) / L, z = (b[0] - a[0]) / L;
  return [x, z, -(a[0] * x + a[1] * z)];
};
const val = (k, [x, z]) => k[0] * x + k[1] * z + k[2];
const minus = (a, b) => a.map((v, i) => v - b[i]);
const live = (room) => (room.slopes ?? []).filter((s) => s.low < room.height - 0.01 && s.wall < room.floor.length).map((s) => {
  const line = wallLine(room.floor, s.wall), g = (room.height - s.low) / s.run;
  return { ...s, line, plane: [line[0] * g, line[1] * g, line[2] * g + s.low] };
});

export const wallDistance = (floor, wall, p) => val(wallLine(floor, wall), p);
/** Hauteur du plafond au-dessus d'un point du sol. */
export const ceilingAt = (room, p) => live(room).reduce((h, s) => Math.min(h, Math.max(s.low, val(s.plane, p))), room.height);

/** Partie d'un polygone où la fonction linéaire k est positive. */
function clip(poly, k) {
  const out = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length], u = val(k, a), v = val(k, b);
    if (u >= -EPS) out.push(a);
    if ((u > EPS && v < -EPS) || (u < -EPS && v > EPS)) { const t = u / (u - v); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  });
  return out;
}

/** Découpe le plafond en facettes planes : { poly, plane, wall } (wall absent pour une partie horizontale). */
export function ceilingPieces(room) {
  const slopes = live(room);
  // Dans chaque zone, toutes les pentes sont linéaires : derrière la ligne du mur, une pente reste à sa hauteur basse.
  let zones = [{ poly: room.floor, fns: [{ plane: [0, 0, room.height] }] }];
  for (const s of slopes) zones = zones.flatMap(({ poly, fns }) => [
    { poly: clip(poly, s.line), fns: [...fns, { plane: s.plane, wall: s.wall }] },
    { poly: clip(poly, s.line.map((v) => -v)), fns: [...fns, { plane: [0, 0, s.low] }] },
  ]).filter((z) => z.poly.length > 2 && area(z.poly) > 1e-4);
  return zones.flatMap(({ poly, fns }) => {
    const uniq = fns.filter((f, i) => !fns.slice(0, i).some((g) => minus(f.plane, g.plane).every((v) => Math.abs(v) < 1e-9)));
    return uniq.map((f) => ({ ...f, poly: uniq.reduce((p, g) => (g === f || p.length < 3 ? p : clip(p, minus(g.plane, f.plane))), poly) }));
  }).filter((p) => p.poly.length > 2 && area(p.poly) > 1e-4);
}

/** Profil haut d'un mur : [[distance le long du mur, hauteur], …]. */
export function wallTop(room, i) {
  const a = room.floor[i], b = room.floor[(i + 1) % room.floor.length], L = dist(a, b), at = (u) => [a[0] + ((b[0] - a[0]) * u) / L, a[1] + ((b[1] - a[1]) * u) / L];
  const slopes = live(room), fns = [[0, 0, room.height], ...slopes.flatMap((s) => [s.plane, [0, 0, s.low]])], cuts = [0, L];
  for (const k of [...slopes.map((s) => s.line), ...fns.flatMap((f, n) => fns.slice(n + 1).map((g) => minus(f, g)))]) {
    const u = val(k, a), v = val(k, b);
    if (u * v < -EPS) cuts.push((u / (u - v)) * L);
  }
  const pts = cuts.sort((p, q) => p - q).filter((u, n, l) => !n || u - l[n - 1] > 1e-6).map((u) => [u, ceilingAt(room, at(u))]);
  // Seuls les changements de pente sont conservés.
  return pts.filter((p, n) => !n || n === pts.length - 1 || Math.abs((p[1] - pts[n - 1][1]) * (pts[n + 1][0] - p[0]) - (pts[n + 1][1] - p[1]) * (p[0] - pts[n - 1][0])) > 1e-9);
}

/** Surface au sol où le plafond est au moins à `min` mètres. */
export function areaAbove(room, min) {
  if (room.height < min) return 0;
  const poly = live(room).reduce((p, s) => (s.low >= min || p.length < 3 ? p : clip(p, [s.plane[0], s.plane[1], s.plane[2] - min])), room.floor);
  return poly.length > 2 ? area(poly) : 0;
}

/**
 * Ajoute une pente à partir de deux points visés sur les murs : `foot` au pied de la pente (en haut du mur bas),
 * `top` là où elle s'arrête, vu sur un autre mur (pignon). Renvoie { height, slopes } ou null si c'est incohérent.
 */
export function addSlope({ floor, height, slopes = [] }, foot, top) {
  if (!foot || !top || foot.wall === top.wall) return null;
  const a = floor[top.wall], b = floor[(top.wall + 1) % floor.length], L = dist(a, b);
  const d = wallDistance(floor, foot.wall, [a[0] + ((b[0] - a[0]) * top.u) / L, a[1] + ((b[1] - a[1]) * top.u) / L]), low = Math.max(0, foot.v);
  if (d < 0.15 || top.v - low < 0.15 || top.v > 15) return null;
  const others = slopes.filter((s) => s.wall !== foot.wall);
  // La première pente fixe la hauteur de la pièce ; ensuite, elle ne peut qu'augmenter. Un écart de visée est ignoré.
  const H = Math.abs(top.v - height) < 0.1 || (others.length && top.v < height) ? height : top.v;
  const kept = others.filter((s) => s.low < Math.min(H, height) - 0.01).map((s) => ({ ...s, run: (s.run * (H - s.low)) / (height - s.low) }));
  return { height: H, slopes: [...kept, { wall: foot.wall, low, run: (d * (H - low)) / (top.v - low) }] };
}
