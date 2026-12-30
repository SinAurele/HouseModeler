import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../shared/geometry.js';
import * as C from '../shared/ceiling.js';
import * as M from '../shared/model.js';
import { surfaces, surfaceGeometry, roomEdges } from '../web/src/viewer/world.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≉ ${b}`);
const rect = [[0, 0], [4, 0], [4, 3], [0, 3]];
const attic = { floor: rect, height: 2.5, openings: [], slopes: [{ wall: 0, low: 1, run: 1.5 }, { wall: 2, low: 1, run: 1.5 }] }; // faîtage à z = 1,5
const mesh = (room) => surfaces(room).map((s) => {
  const g = surfaceGeometry(s), p = g.attributes.position, ix = g.index.array; let A = 0, V = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [p.getX(ix[i + k]), p.getY(ix[i + k]), p.getZ(ix[i + k])]);
    const u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    A += Math.hypot(...n) / 2; V += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
  }
  return { s, A, V, p };
});
const volume = (room) => -mesh(room).reduce((q, m) => q + m.V, 0); // faces tournées vers l'intérieur

test('deux pans : hauteurs, facettes, profil du pignon', () => {
  near(C.ceilingAt(attic, [2, 0]), 1); near(C.ceilingAt(attic, [2, 0.75]), 1.75); near(C.ceilingAt(attic, [1, 1.5]), 2.5);
  const P = C.ceilingPieces(attic); assert.equal(P.length, 2); near(P.reduce((s, p) => s + G.area(p.poly), 0), 12);
  assert.deepEqual(C.wallTop(attic, 0).map((p) => p[1]), [1, 1]);
  const t = C.wallTop(attic, 1); assert.equal(t.length, 3); near(t[1][0], 1.5); near(t[1][1], 2.5);
  near(C.areaAbove(attic, 1.8), 4 * (3 - 2 * 0.8));
  near(C.areaAbove({ ...attic, slopes: [] }, 1.8), 12);
});

test('la maquette est fermée : son volume est celui de la pièce, dans tous les cas', () => {
  near(volume({ ...attic, slopes: [] }), 30, 1e-4);
  near(volume(attic), 4 * (3 * 1 + (3 * 1.5) / 2), 1e-4);
  // Partie plate au centre, pente allant jusqu'au sol, pente seule, quatre pans, pièce en L : volume comparé à une intégration directe.
  const L = [[0, 0], [6, 0], [6, 2.5], [2.5, 2.5], [2.5, 6], [0, 6]];
  const cases = [
    { ...attic, slopes: [{ wall: 0, low: 1, run: 1 }, { wall: 2, low: 0.5, run: 0.8 }] },
    { ...attic, slopes: [{ wall: 1, low: 0, run: 2 }] },
    { ...attic, slopes: [0, 1, 2, 3].map((wall) => ({ wall, low: 0.8 + wall * 0.1, run: 1.2 })) },
    { floor: L, height: 2.6, openings: [], slopes: [{ wall: 0, low: 1.1, run: 2 }, { wall: 5, low: 0.9, run: 1.7 }] },
    { floor: L, height: 2.6, openings: [], slopes: [{ wall: 2, low: 1.2, run: 1.5 }] },
    { floor: rect.map((p) => G.applyT({ x: 3, z: -2, rot: 0.7 }, p)), height: 2.5, openings: [], slopes: attic.slopes },
  ];
  for (const r of cases) {
    const xs = r.floor.map((p) => p[0]), zs = r.floor.map((p) => p[1]), h = 0.01; let v = 0;
    for (let x = Math.min(...xs) + h / 2; x < Math.max(...xs); x += h) for (let z = Math.min(...zs) + h / 2; z < Math.max(...zs); z += h) if (G.pointInPolygon([x, z], r.floor)) v += C.ceilingAt(r, [x, z]) * h * h;
    near(volume(r), v, 0.12);
    for (const m of mesh(r)) if (m.s.kind === 'ceiling') for (let i = 0; i < m.p.count; i++) near(m.p.getY(i), C.ceilingAt(r, [m.p.getX(i), m.p.getZ(i)]), 1e-4);
    for (const e of roomEdges(r)) assert.ok(e.flat().every(Number.isFinite));
  }
});

test('une porte sous la pente est coupée au plafond, le pignon reste valide', () => {
  const r = { ...attic, openings: [{ wall: 1, kind: 'door', offset: 0.2, width: 0.8, bottom: 0, height: 2 }] };
  const w = mesh(r).find((m) => m.s.wall === 1); near(w.A, 3 * 1 + (3 * 1.5) / 2 - 0.8 * 1.19, 1e-4);
});

test('relevé de pentes : deux points visés, seconde pente, incohérences', () => {
  const eye = [2, 1.5, 1.5], hit = (x, y, z) => G.rayToWall(eye, [x - eye[0], y - eye[1], z - eye[2]], rect);
  const a = C.addSlope({ floor: rect, height: 1.02, slopes: [] }, hit(2, 1, 0), hit(4, 2.5, 1.5));
  near(a.height, 2.5); near(a.slopes[0].low, 1); near(a.slopes[0].run, 1.5);
  const b = C.addSlope({ floor: rect, ...a }, hit(2, 1, 3), hit(0, 2.5, 1.5));
  assert.equal(b.slopes.length, 2); near(C.ceilingAt({ floor: rect, ...b }, [2, 2.25]), 1.75);
  // Un second faîtage plus haut garde l'inclinaison de la première pente.
  const c = C.addSlope({ floor: rect, height: 2, slopes: [{ wall: 0, low: 1, run: 1 }] }, hit(2, 1, 3), hit(0, 2.5, 1.5));
  near((c.height - 1) / c.slopes[0].run, 1);
  assert.equal(C.addSlope({ floor: rect, height: 2.5 }, hit(2, 1, 0), hit(3, 2, 0)), null);
  assert.equal(C.addSlope({ floor: rect, height: 2.5 }, hit(2, 2, 0), hit(4, 1, 1.5)), null);
});

test('les pentes suivent leur mur : sens du tracé, import, étalonnage, validation', () => {
  const floor = rect.slice().reverse(), slopes = [{ wall: 2, low: 1, run: 1.5 }]; // arête 2 : (4,0)→(0,0)
  const cap = { method: 'arcore', setId: M.newId(), at: 1, replace: false, rooms: [{ floor, height: 2.5, openings: [], slopes, photos: [], depths: [] }] };
  const { project } = M.applyCapture(M.emptyProject('x'), cap), r = project.rooms[0], back = M.validateProject(JSON.parse(JSON.stringify(project))).rooms[0];
  for (const k of [r, back]) { near(C.ceilingAt(k, [0, -1.5]), 1, 1e-3); near(C.ceilingAt(k, [0, 1.4]), 2.5); }
  const s = G.scaleRoom(r, 2); near(C.ceilingAt(s, [0, -1.5]), 2 * C.ceilingAt(r, [0, -0.75]), 1e-3);
  const old = structuredClone(project); delete old.rooms[0].slopes; assert.deepEqual(M.validateProject(old).rooms[0].slopes, []);
  const bad = (v) => { const d = structuredClone(project); d.rooms[0].slopes = v; return () => M.validateProject(d); };
  assert.throws(bad([{ wall: 9, low: 1, run: 1 }])); assert.throws(bad([{ wall: 0, low: 1, run: 0 }])); assert.throws(bad([{ wall: 0, low: NaN, run: 1 }])); assert.throws(bad(Array(17).fill({ wall: 0, low: 1, run: 1 })));
});
