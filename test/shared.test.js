import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../shared/geometry.js';
import * as M from '../shared/model.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≉ ${b}`);
const rect = [[0, 0], [4, 0], [4, 3], [0, 3]];

test('aire, centre et sens canonique', () => {
  near(G.area(rect), 12);
  assert.deepEqual(G.centroid(rect), [2, 1.5]);
  const rev = rect.slice().reverse(); // arête 0 : (0,3)→(4,3)
  const c = G.canonical(rev, [{ wall: 0, kind: 'door', offset: 0.5, width: 1, bottom: 0, height: 2 }]);
  assert.ok(G.signedArea(c.floor) > 0);
  const o = c.openings[0], a = c.floor[o.wall], b = c.floor[(o.wall + 1) % 4];
  // La porte occupait x∈[0.5,1.5] sur z=3 : elle doit toujours y être.
  const L = G.dist(a, b), xs = [o.offset, o.offset + o.width].map((u) => a[0] + ((b[0] - a[0]) * u) / L).sort();
  near(a[1], 3); near(b[1], 3); near(xs[0], 0.5); near(xs[1], 1.5);
});

test('redressement des angles : une pièce bruitée redevient rectangulaire', () => {
  const noisy = [[0.03, -0.04], [4.05, 0.05], [3.96, 3.04], [-0.05, 2.97]].map((p) => G.applyT({ x: 1, z: 2, rot: 0.6 }, p));
  const s = G.squareUp(noisy);
  for (let i = 0; i < 4; i++) {
    const a = s[i], b = s[(i + 1) % 4], c = s[(i + 2) % 4];
    near(((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (G.dist(a, b) * G.dist(b, c)), 0, 1e-4);
  }
  near(G.area(s), 12, 0.25);
  const oblique = [[0, 0], [4, 0], [5.5, 3], [0, 3]];
  const o = G.squareUp(oblique);
  assert.ok(G.dist(o[2], [5.5, 3]) < 0.05, 'un mur oblique reste oblique');
});

test('transformations : alignement, inverse et poses', () => {
  const t = { x: 1.2, z: -3, rot: 2.1 };
  const back = G.applyT(G.invertT(t), G.applyT(t, [0.3, 0.7]));
  near(back[0], 0.3); near(back[1], 0.7);
  const f = G.alignSegments(rect[0], rect[1], G.applyT(t, rect[0]), G.applyT(t, rect[1]));
  const p = G.applyT(f, rect[2]), q = G.applyT(t, rect[2]);
  near(p[0], q[0]); near(p[1], q[1]);
  // Une caméra regardant -Z, tournée de +90° autour de Y, regarde -X.
  const { q: r } = G.transformPose({ x: 0, z: 0, rot: Math.PI / 2 }, { p: [0, 0, 0], q: [0, 0, 0, 1] });
  near(r[1], Math.SQRT1_2); near(r[3], Math.SQRT1_2);
});

test('visée : coin au sol, plafond et mur', () => {
  const o = [2, 1.5, 1.5], aim = (x, y, z) => { const d = [x - o[0], y - o[1], z - o[2]], n = Math.hypot(...d); return d.map((v) => v / n); };
  const c = G.rayToPlaneY(o, aim(4, 0, 3), 0);
  near(c[0], 4); near(c[1], 3);
  near(G.rayHeightAt(o, aim(4, 2.6, 3), [4, 3]), 2.6);
  const w = G.rayToWall(o, aim(1, 1, 0), rect);
  assert.equal(w.wall, 0); near(w.u, 1); near(w.v, 1);
  assert.equal(G.rayToPlaneY(o, [0, 1, 0], 0), null);
});

test('guidage : la sphère entière est couverte', () => {
  for (const [h, v] of [[50, 65], [38, 65], [60, 75]]) {
    const T = G.photoTargets(h, v);
    assert.ok(T.length <= 45, `${T.length} photos`);
    let missed = 0, n = 0;
    for (let i = 0; i < 2000; i++) {
      const y = 1 - (2 * (i + 0.5)) / 2000, a = i * 2.399963, r = Math.sqrt(1 - y * y), d = [r * Math.cos(a), y, r * Math.sin(a)];
      n++;
      const seen = T.some((t) => {
        const f = G.targetDir(t), yaw = (t.yaw * Math.PI) / 180, right = [Math.cos(yaw), 0, -Math.sin(yaw)];
        const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
        const dot = (a2) => a2[0] * d[0] + a2[1] * d[1] + a2[2] * d[2], z = dot(f);
        return z > 0 && Math.abs(dot(right) / z) < Math.tan((h * Math.PI) / 360) && Math.abs(dot(up) / z) < Math.tan((v * Math.PI) / 360);
      });
      if (!seen) missed++;
    }
    assert.ok(missed / n < 0.01, `${h}x${v} : ${missed}/${n} directions non couvertes`);
  }
});

test('points de vue proposés : un seul au centre, plusieurs dans une pièce en L', () => {
  const s = G.suggestStations(rect);
  assert.equal(s.length, 1);
  assert.ok(G.distToWalls(s[0], rect) > 0.8);
  const L = [[0, 0], [8, 0], [8, 2.5], [2.5, 2.5], [2.5, 8], [0, 8]];
  const m = G.suggestStations(L);
  assert.ok(m.length >= 2);
  m.forEach((q) => assert.ok(G.pointInPolygon(q, L)));
});

test('accrochage : murs dos à dos et portes face à face', () => {
  const a = { floor: rect, placement: { x: 0, z: 0, rot: 0 }, openings: [{ wall: 1, kind: 'door', offset: 1, width: 0.8 }] };
  const b = { floor: rect, placement: { x: 4.3, z: 0.25, rot: 0.08 }, openings: [{ wall: 3, kind: 'door', offset: 1.1, width: 0.8 }] };
  const t = G.snapPlacement(b, [a]);
  near(Math.sin(t.rot), 0, 1e-6); near(t.x, 4.1, 1e-6);
  near(t.z + (3 - 1.1 - 0.4), 1.4, 1e-6); // centres des portes alignés
  assert.equal(G.snapPlacement({ ...b, placement: { x: 9, z: 0, rot: 0 } }, [a]), null);
});

const pic = (id) => ({ id, w: 100, h: 100, fx: 80, fy: 80, cx: 50, cy: 50, p: [2, 1.5, 1.5], q: [0, 0, 0, 1] });
const cap = (rooms, extra) => ({ method: 'arcore', setId: M.newId(), at: 1000, replace: false, rooms, ...extra });

test('intégration d’une capture, mise à jour et fusion', () => {
  const p0 = M.emptyProject('Maison');
  const r1 = { floor: rect, height: 2.5, openings: [], photos: [pic('photo00000001')], depths: [] };
  const r2 = { ...r1, floor: rect.map(([x, z]) => [x + 4.1, z]), photos: [] };
  const { project: p1, rooms: [id1, id2] } = M.applyCapture(p0, cap([r1, r2]));
  const A = p1.rooms.find((r) => r.id === id1), B = p1.rooms.find((r) => r.id === id2);
  near(B.placement.x - A.placement.x, 4.1); // position relative conservée
  near(A.photos[0].p[0], 0); near(A.photos[0].p[2], 0);
  const { project: p2 } = M.applyCapture(p1, cap([{ roomId: id1, floor: [], photos: [pic('photo00000002')], depths: [] }], { replace: true }));
  assert.deepEqual(p2.rooms[0].photos.map((f) => f.rank), [0, 1]);
  const gone = { ...p1, rooms: p1.rooms.filter((r) => r.id !== id2), deletedRooms: [id2], updatedAt: 1 };
  const merged = M.mergeProjects(p2, gone);
  assert.deepEqual(merged.rooms.map((r) => r.id), [id1]);
  assert.equal(merged.rooms[0].photos.length, 2);
  M.validateProject(JSON.parse(JSON.stringify(merged)));
  assert.throws(() => M.applyCapture(p0, cap([{ ...r1, floor: [[0, 0], [4, 3], [4, 0], [0, 3]] }])), /contour/);
});

test('étalonnage', () => {
  const { project } = M.applyCapture(M.emptyProject('x'), cap([{ floor: rect, height: 2.5, openings: [], photos: [pic('photo00000001')], depths: [pic('depth00000001')] }]));
  const r = G.scaleRoom(project.rooms[0], 1.1);
  near(G.area(r.floor), 12 * 1.21); near(r.height, 2.75); near(r.depths[0].scale, 1.1);
});

test('validation : données hostiles refusées ou nettoyées', () => {
  const ok = M.applyCapture(M.emptyProject('x'), cap([{ floor: rect, height: 2.5, openings: [], photos: [], depths: [] }])).project;
  const bad = (f) => { const d = structuredClone(ok); f(d); return () => M.validateProject(d); };
  assert.throws(bad((d) => { d.rooms[0].floor[0][0] = NaN; }));
  assert.throws(bad((d) => { d.rooms[0].floor[0][0] = '1'; }));
  assert.throws(bad((d) => { d.rooms[0].id = '../../etc'; }));
  assert.throws(bad((d) => { d.rooms.push(d.rooms[0]); }));
  assert.throws(bad((d) => { d.rooms[0].height = 1e9; }));
  const d = structuredClone(ok); d.secret = 'x'; d.rooms[0].evil = 1; d.name = '  a\u0000b ';
  const v = M.validateProject(d);
  assert.equal(v.secret, undefined); assert.equal(v.rooms[0].evil, undefined); assert.equal(v.name, 'ab');
});

test('altitude des étages', () => {
  const rooms = [{ level: 0, height: 2.5 }, { level: 1, height: 2.4 }, { level: -1, height: 2 }];
  near(M.levelElevation(rooms, 0), 0); near(M.levelElevation(rooms, 1), 2.8); near(M.levelElevation(rooms, 2), 5.5); near(M.levelElevation(rooms, -1), -2.3);
});
