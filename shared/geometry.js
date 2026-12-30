// Géométrie commune au site, à l'application et aux tests.
// Repère : mètres, Y vers le haut, points au sol notés [x, z].
// Un polygone « canonique » a une aire signée positive : l'intérieur est du côté (-dz, dx) de chaque arête.

export const signedArea = (p) => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, z1] = p[i], [x2, z2] = p[(i + 1) % p.length];
    s += x1 * z2 - x2 * z1;
  }
  return s / 2;
};
export const area = (p) => Math.abs(signedArea(p));
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const perimeter = (p) => p.reduce((s, a, i) => s + dist(a, p[(i + 1) % p.length]), 0);

export function centroid(p) {
  const A = signedArea(p);
  if (Math.abs(A) < 1e-9) return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
  let x = 0, z = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, z1] = p[i], [x2, z2] = p[(i + 1) % p.length], c = x1 * z2 - x2 * z1;
    x += (x1 + x2) * c; z += (z1 + z2) * c;
  }
  return [x / (6 * A), z / (6 * A)];
}

export function pointInPolygon([x, z], p) {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, zi] = p[i], [xj, zj] = p[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function distToSegment(q, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz;
  const t = L ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dz) / L)) : 0;
  return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dz);
}
export const distToWalls = (q, p) => Math.min(...p.map((a, i) => distToSegment(q, a, p[(i + 1) % p.length])));

const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
export function segmentsCross(a, b, c, d) {
  const e = 1e-9;
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > e && o2 < -e) || (o1 < -e && o2 > e)) && ((o3 > e && o4 < -e) || (o3 < -e && o4 > e));
}
export function isSimple(p) {
  const n = p.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (segmentsCross(p[i], p[(i + 1) % n], p[j], p[(j + 1) % n])) return false;
  }
  return true;
}

/** Remet le polygone dans le sens canonique ; les ouvertures et les pentes suivent leur mur. */
export function canonical(floor, openings = [], slopes = []) {
  if (signedArea(floor) >= 0) return { floor, openings, slopes };
  const n = floor.length, wall = (i) => (((n - 2 - i) % n) + n) % n;
  return {
    floor: floor.slice().reverse(),
    slopes: slopes.map((s) => ({ ...s, wall: wall(s.wall) })),
    openings: openings.map((o) => ({
      ...o,
      wall: wall(o.wall),
      offset: dist(floor[o.wall], floor[(o.wall + 1) % n]) - o.offset - o.width,
    })),
  };
}

/**
 * Redresse les murs presque perpendiculaires. Les murs franchement obliques ne sont pas touchés.
 * La correction est abandonnée si un coin devait bouger de plus de maxMove mètres.
 */
export function squareUp(p, tolDeg = 8, maxMove = 0.3) {
  const n = p.length;
  // Direction dominante : le plus long ensemble de murs mutuellement parallèles ou perpendiculaires.
  // Les murs obliques n'y participent pas, sinon ils fausseraient l'orientation.
  const edges = p.map((a, i) => { const b = p[(i + 1) % n]; return { L: dist(a, b), t: 4 * Math.atan2(b[1] - a[1], b[0] - a[0]) }; });
  let sx = 1, sy = 0, most = 0;
  for (const ref of edges) {
    const near = edges.filter((e) => Math.cos(e.t - ref.t) > Math.cos((4 * tolDeg * Math.PI) / 180));
    const total = near.reduce((s, e) => s + e.L, 0);
    if (total <= most) continue;
    most = total;
    sx = near.reduce((s, e) => s + e.L * Math.cos(e.t), 0);
    sy = near.reduce((s, e) => s + e.L * Math.sin(e.t), 0);
  }
  const th = Math.atan2(sy, sx) / 4, c = Math.cos(th), s = Math.sin(th);
  const q = p.map(([x, z]) => [x * c + z * s, -x * s + z * c]);
  const tol = Math.sin((tolDeg * Math.PI) / 180);
  const axis = q.map((a, i) => {
    const b = q[(i + 1) % n], L = dist(a, b) || 1;
    if (Math.abs(b[1] - a[1]) / L < tol) return 1;
    if (Math.abs(b[0] - a[0]) / L < tol) return 0;
    return -1;
  });
  for (let it = 0; it < 400; it++) for (let i = 0; i < n; i++) {
    if (axis[i] < 0) continue;
    const a = q[i], b = q[(i + 1) % n], m = (a[axis[i]] + b[axis[i]]) / 2;
    a[axis[i]] = m; b[axis[i]] = m;
  }
  const out = q.map(([x, z]) => [x * c - z * s, x * s + z * c]);
  return out.some((a, i) => dist(a, p[i]) > maxMove) ? p : out;
}

// --- Transformations rigides au sol : {x, z, rot}, rot = rotation autour de +Y (convention three.js) ---
export const applyT = (t, [x, z]) => {
  const c = Math.cos(t.rot), s = Math.sin(t.rot);
  return [x * c + z * s + t.x, -x * s + z * c + t.z];
};
export const composeT = (a, b) => {
  const [x, z] = applyT(a, [b.x, b.z]);
  return { x, z, rot: a.rot + b.rot };
};
export const invertT = (t) => {
  const [x, z] = applyT({ x: 0, z: 0, rot: -t.rot }, [-t.x, -t.z]);
  return { x, z, rot: -t.rot };
};
const heading = (a, b) => Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
/** Transformation qui amène le segment ab sur le segment AB (milieu sur milieu). */
export function alignSegments(a, b, A, B) {
  const rot = heading(A, B) - heading(a, b);
  const m = applyT({ x: 0, z: 0, rot }, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  return { x: (A[0] + B[0]) / 2 - m[0], z: (A[1] + B[1]) / 2 - m[1], rot };
}
export function transformPose(t, pose) {
  const [x, z] = applyT(t, [pose.p[0], pose.p[2]]);
  const s = Math.sin(t.rot / 2), c = Math.cos(t.rot / 2), [qx, qy, qz, qw] = pose.q;
  return {
    p: [x, pose.p[1], z],
    q: [c * qx + s * qz, c * qy + s * qw, c * qz - s * qx, c * qw - s * qy],
  };
}

/** Applique une transformation rigide à tout le contenu d'une pièce. */
export function transformRoom(room, t) {
  const pose = (f) => ({ ...f, ...transformPose(t, f) });
  return { ...room, floor: room.floor.map((p) => applyT(t, p)), photos: room.photos.map(pose), depths: room.depths.map(pose) };
}

/** Étalonnage : met toute la pièce à l'échelle (ex. un mur mesuré au télémètre). */
export function scaleRoom(room, k) {
  const pose = (f) => ({ ...f, p: f.p.map((v) => v * k) });
  return {
    ...room,
    floor: room.floor.map((p) => p.map((v) => v * k)),
    height: room.height * k,
    slopes: (room.slopes ?? []).map((s) => ({ ...s, low: s.low * k, run: s.run * k })),
    openings: room.openings.map((o) => ({ ...o, offset: o.offset * k, width: o.width * k, bottom: o.bottom * k, height: o.height * k })),
    photos: room.photos.map(pose),
    depths: room.depths.map((d) => ({ ...pose(d), scale: (d.scale ?? 1) * k })),
  };
}

// --- Guidage des prises de vue ---
/** Directions à photographier pour couvrir toute la sphère, avec recouvrement. Angles en degrés. */
export function photoTargets(hfov, vfov) {
  const rows = [0], stepP = vfov * 0.65;
  for (let p = stepP; p <= 75; p += stepP) rows.push(p, -p);
  const out = [];
  for (const pitch of rows) {
    const n = Math.max(4, Math.ceil((360 * Math.cos((pitch * Math.PI) / 180)) / (hfov * 0.7)));
    for (let i = 0; i < n; i++) out.push({ yaw: (i * 360) / n, pitch });
  }
  if (Math.max(...rows) + vfov / 2 < 95) out.push({ yaw: 0, pitch: 89 }, { yaw: 0, pitch: -89 });
  return out;
}
export const targetDir = ({ yaw, pitch }) => {
  const y = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
  return [-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)];
};

/**
 * Propose les endroits où se placer : on choisit d'abord le point qui voit le plus de murs,
 * puis on en ajoute tant qu'une part notable des murs reste cachée ou trop éloignée.
 */
export function suggestStations(p, maxDist = 5, maxStations = 5) {
  const samples = [];
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length], L = dist(a, b), n = Math.max(2, Math.round(L / 0.4));
    const nx = -(b[1] - a[1]) / L, nz = (b[0] - a[0]) / L;
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      samples.push([a[0] + (b[0] - a[0]) * t + nx * 0.02, a[1] + (b[1] - a[1]) * t + nz * 0.02]);
    }
  });
  const xs = p.map((q) => q[0]), zs = p.map((q) => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const step = Math.max(0.3, Math.sqrt(area(p)) / 14), cands = [];
  for (let x = x0 + step / 2; x < x1; x += step) for (let z = z0 + step / 2; z < z1; z += step) {
    if (pointInPolygon([x, z], p)) cands.push({ q: [x, z], margin: Math.min(distToWalls([x, z], p), 1.2) });
  }
  const c = centroid(p);
  if (!cands.length || pointInPolygon(c, p)) cands.push({ q: c, margin: cands.length ? Math.min(distToWalls(c, p), 1.2) + 0.01 : 0 });
  for (const k of cands) {
    k.sees = samples.map((s) => dist(k.q, s) <= maxDist && !p.some((a, i) => segmentsCross(k.q, s, a, p[(i + 1) % p.length])));
  }
  const covered = samples.map(() => false), out = [];
  while (out.length < maxStations) {
    let best = null, score = -1, gain = 0;
    for (const k of cands) {
      const g = k.sees.reduce((s, v, i) => s + (v && !covered[i] ? 1 : 0), 0);
      const sc = g + k.margin * samples.length * 0.15;
      if (g > 0 && sc > score) { score = sc; best = k; gain = g; }
    }
    if (!best || (out.length && gain < samples.length * 0.06)) break;
    best.sees.forEach((v, i) => { if (v) covered[i] = true; });
    out.push(best.q);
  }
  return out.length ? out : [c];
}

// --- Visée (mode capteurs seuls) ---
/** Intersection d'un rayon avec le plan horizontal y. */
export function rayToPlaneY(o, d, y) {
  const t = (y - o[1]) / d[1];
  return Number.isFinite(t) && t > 0 && t < 40 ? [o[0] + d[0] * t, o[2] + d[2] * t] : null;
}
/** Hauteur visée sur la verticale passant par le point au sol c. */
export function rayHeightAt(o, d, c) {
  const h2 = d[0] * d[0] + d[2] * d[2];
  if (h2 < 1e-6) return null;
  const t = ((c[0] - o[0]) * d[0] + (c[1] - o[2]) * d[2]) / h2;
  return t > 0 ? o[1] + d[1] * t : null;
}
/** Mur touché par un rayon : {wall, u, v} (u le long du mur, v = hauteur). */
export function rayToWall(o, d, p) {
  let best = null;
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length], L = dist(a, b), ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L;
    const den = d[0] * -uz + d[2] * ux;
    if (Math.abs(den) < 1e-6) return;
    const t = ((a[0] - o[0]) * -uz + (a[1] - o[2]) * ux) / den;
    if (t <= 0 || (best && t >= best.t)) return;
    const u = (o[0] + d[0] * t - a[0]) * ux + (o[2] + d[2] * t - a[1]) * uz;
    if (u >= -0.05 && u <= L + 0.05) best = { t, wall: i, u: Math.max(0, Math.min(L, u)), v: o[1] + d[1] * t };
  });
  return best;
}
export function openingFrom(a, b, kind, floor, height) {
  if (!a || !b || a.wall !== b.wall) return null;
  const L = dist(floor[a.wall], floor[(a.wall + 1) % floor.length]);
  const offset = Math.max(0, Math.min(a.u, b.u)), width = Math.min(L, Math.max(a.u, b.u)) - offset;
  let bottom = Math.max(0, Math.min(a.v, b.v));
  const top = Math.min(height, Math.max(a.v, b.v));
  if (kind !== 'window' || bottom < 0.12) bottom = 0;
  return width < 0.2 || top - bottom < 0.2 ? null : { wall: a.wall, kind, offset, width, bottom, height: top - bottom };
}

/** Accroche une pièce déplacée à la pièce voisine : murs dos à dos, portes en face l'une de l'autre. */
export function snapPlacement(room, others, wallThickness = 0.1, reach = 0.45) {
  let best = null;
  const P = room.floor.map((q) => applyT(room.placement, q));
  for (const o of others) {
    const Q = o.floor.map((q) => applyT(o.placement, q));
    P.forEach((a, i) => {
      const b = P[(i + 1) % P.length], ha = heading(a, b);
      Q.forEach((c, j) => {
        const d = Q[(j + 1) % Q.length];
        let dr = heading(c, d) + Math.PI - ha;
        dr = Math.atan2(Math.sin(dr), Math.cos(dr));
        if (Math.abs(dr) > 0.3) return;
        const L = dist(c, d), ux = (d[0] - c[0]) / L, uz = (d[1] - c[1]) / L, nx = -uz, nz = ux;
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const off = (m[0] - c[0]) * nx + (m[1] - c[1]) * nz;
        const along = (m[0] - c[0]) * ux + (m[1] - c[1]) * uz, half = dist(a, b) / 2;
        if (along + half < 0.2 || along - half > L - 0.2) return;
        const gap = Math.abs(off + wallThickness);
        if (gap < reach && (!best || gap < best.gap)) best = { gap, i, j, dr, m, off, along, half, ux, uz, nx, nz, L, o };
      });
    });
  }
  if (!best) return null;
  const { dr, m, off, along, half, ux, uz, nx, nz, L, o, i, j } = best;
  const doorsA = room.openings.filter((k) => k.wall === i && k.kind !== 'window').map((k) => along + half - k.offset - k.width / 2);
  const doorsB = o.openings.filter((k) => k.wall === j && k.kind !== 'window').map((k) => k.offset + k.width / 2);
  const slides = [];
  for (const a of doorsA) for (const b of doorsB) slides.push({ s: b - a, r: 0.6 });
  if (!slides.some((k) => Math.abs(k.s) < k.r)) slides.push({ s: -(along - half), r: 0.25 }, { s: L - along - half, r: 0.25 });
  const slide = slides.filter((k) => Math.abs(k.s) < k.r).sort((a, b) => Math.abs(a.s) - Math.abs(b.s))[0]?.s ?? 0;
  const spin = composeT({ x: m[0], z: m[1], rot: dr }, { x: -m[0], z: -m[1], rot: 0 });
  const push = -wallThickness - off;
  return composeT({ x: nx * push + ux * slide, z: nz * push + uz * slide, rot: 0 }, composeT(spin, room.placement));
}
