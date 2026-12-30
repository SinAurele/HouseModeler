// Format des projets. validateProject est exécuté par le serveur sur toute donnée reçue :
// seuls les champs connus et bornés sont conservés.
import { canonical, centroid, applyT, area, isSimple, squareUp, transformRoom, composeT, dist } from './geometry.js';

export const FORMAT = 1;
export const ID = /^[a-z0-9]{8,40}$/;
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

const fail = (m) => { const e = new Error(m); e.statusCode = 400; throw e; };
const num = (v, lo, hi, what) => (typeof v === 'number' && v >= lo && v <= hi ? v : fail(`Valeur invalide : ${what}`));
const list = (v, max, what) => (Array.isArray(v) && v.length <= max ? v : fail(`Liste invalide : ${what}`));
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '');
const id = (v, what) => (typeof v === 'string' && ID.test(v) ? v : fail(`Identifiant invalide : ${what}`));

function view(f) {
  const q = list(f?.q, 4, 'orientation').map((v) => num(v, -1.01, 1.01, 'orientation'));
  const n = Math.hypot(...q);
  if (q.length !== 4 || n < 0.5) fail('Orientation invalide');
  const p = list(f.p, 3, 'position').map((v) => num(v, -200, 200, 'position'));
  if (p.length !== 3) fail('Position invalide');
  return {
    id: id(f.id, 'fichier'),
    w: num(f.w, 16, 8192, 'largeur'), h: num(f.h, 16, 8192, 'hauteur'),
    fx: num(f.fx, 1, 50000, 'focale'), fy: num(f.fy, 1, 50000, 'focale'),
    cx: num(f.cx, -8192, 8192, 'centre'), cy: num(f.cy, -8192, 8192, 'centre'),
    p, q: q.map((v) => v / n),
    rank: Math.floor(num(f.rank ?? 0, 0, 1e6, 'rang')),
    set: id(f.set, 'prise de vue'),
  };
}

export function validateRoom(r) {
  const floor = list(r?.floor, 64, 'sol').map((p) => list(p, 2, 'coin').map((v) => num(v, -200, 200, 'coin')));
  if (floor.length < 3 || floor.some((p) => p.length !== 2)) fail('Une pièce a au moins 3 coins');
  const height = num(r.height, 0.5, 30, 'hauteur');
  const c = canonical(floor, list(r.openings ?? [], 64, 'ouvertures').map((o) => ({
    wall: Math.floor(num(o?.wall, 0, floor.length - 1, 'mur')),
    kind: ['door', 'window', 'passage'].includes(o.kind) ? o.kind : 'door',
    offset: num(o.offset, -0.5, 200, 'ouverture'), width: num(o.width, 0.05, 100, 'ouverture'),
    bottom: num(o.bottom, 0, 30, 'ouverture'), height: num(o.height, 0.05, 30, 'ouverture'),
  })), list(r.slopes ?? [], 16, 'pentes').map((s) => ({
    wall: Math.floor(num(s?.wall, 0, floor.length - 1, 'mur')), low: num(s.low, 0, 30, 'pente'), run: num(s.run, 0.05, 200, 'pente'),
  })).filter((s, i, l) => s.low < height && l.findIndex((q) => q.wall === s.wall) === i));
  const pl = r.placement ?? {};
  return {
    id: id(r.id, 'pièce'),
    name: text(r.name, 80) || 'Pièce',
    updatedAt: num(r.updatedAt ?? 0, 0, 1e14, 'date'),
    method: ['arcore', 'arkit', 'sensors', 'demo'].includes(r.method) ? r.method : 'sensors',
    calibrated: !!r.calibrated,
    level: Math.floor(num(r.level ?? 0, -10, 100, 'étage')),
    placement: { x: num(pl.x ?? 0, -2000, 2000, 'x'), z: num(pl.z ?? 0, -2000, 2000, 'z'), rot: num(pl.rot ?? 0, -1000, 1000, 'rotation') },
    floor: c.floor, height, openings: c.openings, slopes: c.slopes,
    captures: list(r.captures ?? [], 200, 'prises').map((k) => ({ id: id(k?.id, 'prise de vue'), at: num(k.at, 0, 1e14, 'date') })),
    photos: list(r.photos ?? [], 600, 'photos').map(view),
    depths: list(r.depths ?? [], 1500, 'profondeurs').map((d) => ({ ...view(d), scale: num(d.scale ?? 1, 0.01, 100, 'échelle') })),
  };
}

export function validateProject(d) {
  if (!d || typeof d !== 'object' || (d.format ?? FORMAT) !== FORMAT) fail('Format de projet non reconnu');
  const rooms = list(d.rooms ?? [], 200, 'pièces').map(validateRoom);
  if (new Set(rooms.map((r) => r.id)).size !== rooms.length) fail('Pièce en double');
  return {
    format: FORMAT,
    name: text(d.name, 120) || 'Sans titre',
    updatedAt: num(d.updatedAt ?? 0, 0, 1e14, 'date'),
    deletedRooms: list(d.deletedRooms ?? [], 2000, 'suppressions').map((v) => id(v, 'pièce')),
    rooms,
  };
}

export const emptyProject = (name) => ({ format: FORMAT, name, updatedAt: Date.now(), deletedRooms: [], rooms: [] });
export const projectFiles = (d) => d.rooms.flatMap((r) => [
  ...r.photos.map((f) => ({ id: f.id, kind: 'jpeg' })),
  ...r.depths.map((f) => ({ id: f.id, kind: 'depth' })),
]);

/** Fusion téléphone / serveur : pour chaque pièce, la version la plus récente gagne. */
export function mergeProjects(a, b) {
  const deleted = new Set([...a.deletedRooms, ...b.deletedRooms]);
  const rooms = new Map();
  for (const r of [...a.rooms, ...b.rooms]) {
    if (!deleted.has(r.id) && !(rooms.get(r.id)?.updatedAt >= r.updatedAt)) rooms.set(r.id, r);
  }
  const last = a.updatedAt >= b.updatedAt ? a : b;
  return { ...last, deletedRooms: [...deleted], rooms: [...rooms.values()] };
}

/** Hauteur (m) du sol de chaque étage. */
export function levelElevation(rooms, level) {
  let y = 0;
  const h = (l) => Math.max(0, ...rooms.filter((r) => r.level === l).map((r) => r.height)) || 2.5;
  for (let l = 0; l < level; l++) y += h(l) + 0.3;
  for (let l = -1; l >= level; l--) y -= h(l) + 0.3;
  return y;
}

/**
 * Intègre au projet le résultat brut d'une capture.
 * capture = { method, setId, at, replace, rooms: [{ roomId?, name?, floor, height, openings, slopes?, photos, depths }] }
 * Pièce nouvelle : coordonnées dans le repère de la session. Pièce existante : coordonnées déjà dans son repère.
 */
export function applyCapture(project, capture, { square = true } = {}) {
  const now = Date.now();
  const rooms = project.rooms.slice(), touched = [];
  let session = null; // repère de la session → repère du projet
  for (const c of capture.rooms) {
    const stamp = (f, rank) => ({ ...f, rank, set: capture.setId });
    const at = rooms.findIndex((r) => r.id === c.roomId);
    if (at >= 0) {
      const r = rooms[at];
      const top = Math.max(0, ...r.photos.map((f) => f.rank), ...r.depths.map((f) => f.rank));
      const rank = capture.replace && r.photos.length ? top + 1 : top;
      rooms[at] = validateRoom({
        ...r, updatedAt: now,
        captures: [...r.captures, { id: capture.setId, at: capture.at }],
        photos: [...r.photos, ...c.photos.map((f) => stamp(f, rank))],
        depths: [...r.depths, ...c.depths.map((f) => stamp(f, rank))],
        openings: [...r.openings, ...(c.openings ?? [])],
      });
      if (c.sessionToRoom) session = composeT(r.placement, c.sessionToRoom);
      touched.push(r.id);
      continue;
    }
    if (c.floor.length < 3 || area(c.floor) < 0.3 || !isSimple(c.floor)) fail('Le contour de la pièce est incorrect : reprenez les coins dans l’ordre, en faisant le tour de la pièce.');
    const base = canonical(c.floor, c.openings ?? [], c.slopes ?? []);
    const floor = square ? squareUp(base.floor) : base.floor;
    // Les ouvertures restent dans leur mur après redressement.
    const openings = base.openings.map((o) => {
      const L = dist(floor[o.wall], floor[(o.wall + 1) % floor.length]), width = Math.min(o.width, L);
      return { ...o, width, offset: Math.max(0, Math.min(o.offset, L - width)) };
    });
    const m = centroid(floor);
    const local = transformRoom({ floor, photos: c.photos, depths: c.depths }, { x: -m[0], z: -m[1], rot: 0 });
    if (!session) {
      // Première pièce de la session : posée à droite de ce qui existe déjà.
      const right = Math.max(...rooms.filter((r) => r.level === 0).flatMap((r) => r.floor.map((p) => applyT(r.placement, p)[0])), -Infinity);
      const left = Math.min(...floor.map((p) => p[0]));
      session = Number.isFinite(right) ? { x: right + 0.6 - left, z: -m[1], rot: 0 } : { x: -m[0], z: -m[1], rot: 0 };
    }
    const room = validateRoom({
      ...local, openings, slopes: base.slopes, id: newId(), name: c.name || `Pièce ${rooms.length + 1}`, updatedAt: now, method: capture.method,
      height: c.height, level: 0, placement: composeT(session, { x: m[0], z: m[1], rot: 0 }),
      captures: [{ id: capture.setId, at: capture.at }],
      photos: local.photos.map((f) => stamp(f, 0)), depths: local.depths.map((f) => stamp(f, 0)),
    });
    rooms.push(room); touched.push(room.id);
  }
  return { project: { ...project, updatedAt: now, rooms }, rooms: touched };
}
