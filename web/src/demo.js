// Projet de démonstration : deux pièces meublées virtuelles, « photographiées » selon le même guidage
// que l'application, puis traitées par la chaîne réelle. Sert aussi de test de bout en bout.
import * as THREE from 'three';
import { photoTargets, suggestStations, centroid } from '../../shared/geometry.js';
import { surfaces, surfaceGeometry } from './viewer/world.js';
import { newId } from '../../shared/model.js';

export const DEMO = [
  { name: 'Salon', height: 2.5, floor: [[0, 0], [5, 0], [5, 4], [0, 4]], openings: [{ wall: 1, kind: 'door', offset: 1.4, width: 0.9, bottom: 0, height: 2.05 }, { wall: 0, kind: 'window', offset: 1.7, width: 1.6, bottom: 0.9, height: 1.2 }] },
  { name: 'Chambre', height: 2.5, floor: [[5.1, 0], [8.6, 0], [8.6, 3.2], [5.1, 3.2]], openings: [{ wall: 3, kind: 'door', offset: 0.9, width: 0.9, bottom: 0, height: 2.05 }] },
  { name: 'Combles', height: 2.6, floor: [[8.7, 0], [12.7, 0], [12.7, 3.6], [8.7, 3.6]], openings: [], slopes: [{ wall: 0, low: 1, run: 1.8 }, { wall: 2, low: 1, run: 1.8 }] },
];

const paint = (w, h, fn) => { const c = document.createElement('canvas'); c.width = w; c.height = h; fn(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
function scene() {
  const s = new THREE.Scene(); s.background = new THREE.Color(0xbfe0ff);
  s.add(new THREE.HemisphereLight(0xffffff, 0xcbb99f, 2.6));
  const sun = new THREE.DirectionalLight(0xfff1dc, 1.3); sun.position.set(-2, 5, 3); s.add(sun);
  const lam = (o) => new THREE.MeshLambertMaterial(o);
  const wood = (dark) => paint(1024, 1024, (x, w, h) => { for (let r = 0; r < 16; r++) for (let c = 0; c < 5; c++) { const l = (dark ? 32 : 52) + ((r * 7 + c * 13) % 9); x.fillStyle = `hsl(28 42% ${l}%)`; x.fillRect(c * 256 - (r % 2) * 128, r * 64, 254, 62); } });
  const paper = paint(512, 512, (x, w, h) => { x.fillStyle = '#dfe8e0'; x.fillRect(0, 0, w, h); x.fillStyle = '#b9cdbd'; for (let i = 0; i < 64; i++) { x.beginPath(); x.arc((i % 8) * 64 + (((i >> 3) % 2) * 32), (i >> 3) * 64 + 20, 7, 0, 7); x.fill(); } });
  const art = (hue) => paint(256, 192, (x, w, h) => { x.fillStyle = `hsl(${hue} 60% 85%)`; x.fillRect(0, 0, w, h); for (let i = 0; i < 9; i++) { x.fillStyle = `hsl(${hue + i * 37} 65% ${35 + i * 5}%)`; x.beginPath(); x.arc((i * 83) % w, (i * 57) % h, 18 + i * 4, 0, 7); x.fill(); } });
  const box = (x, y, z, w, h, d, m) => { const k = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), typeof m === 'number' ? lam({ color: m }) : m); k.position.set(x, y + h / 2, z); s.add(k); return k; };
  DEMO.filter((r) => !r.slopes).forEach((r, n) => {
    const [x0, z0] = r.floor[0], [x1, z1] = r.floor[2], W = x1 - x0, D = z1 - z0, H = r.height;
    const f = wood(n); f.wrapS = f.wrapT = THREE.RepeatWrapping; f.repeat.set(W / 2.5, D / 2.5);
    const flat = (w, h, m, p, rx, ry) => { const k = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m); k.position.set(...p); k.rotation.set(rx, ry, 0); s.add(k); };
    flat(W, D, lam({ map: f }), [x0 + W / 2, 0, z0 + D / 2], -Math.PI / 2, 0);
    flat(W, D, lam({ color: 0xfbfaf6 }), [x0 + W / 2, H, z0 + D / 2], Math.PI / 2, 0);
    r.floor.forEach((a, i) => {
      const b = r.floor[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]), sh = new THREE.Shape([[0, 0], [L, 0], [L, H], [0, H]].map((q) => new THREE.Vector2(...q)));
      for (const o of r.openings.filter((q) => q.wall === i)) { const l = o.offset, b2 = Math.max(o.bottom, 0.001), t = o.bottom + o.height; sh.holes.push(new THREE.Path([[l, b2], [l + o.width, b2], [l + o.width, t], [l, t]].map((q) => new THREE.Vector2(...q)))); }
      const t = paper.clone(); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(0.8, 0.8);
      const m = new THREE.Mesh(new THREE.ShapeGeometry(sh), i === 2 && !n ? lam({ map: t }) : lam({ color: [0xf1e9dc, 0xdbe6ee][n], side: THREE.FrontSide }));
      m.position.set(a[0], 0, a[1]); m.rotation.y = Math.atan2(-(b[1] - a[1]), b[0] - a[0]); s.add(m);
    });
  });
  // Salon : tapis, canapé, table basse, bibliothèque, tableaux
  box(2.4, 0, 2.3, 2.4, 0.012, 1.6, 0x9c3f3f);
  box(2.4, 0, 3.5, 2.0, 0.42, 0.85, 0x3f6d8f); box(2.4, 0.42, 3.83, 2.0, 0.42, 0.2, 0x355d7b); box(1.3, 0, 3.5, 0.2, 0.62, 0.85, 0x355d7b); box(3.5, 0, 3.5, 0.2, 0.62, 0.85, 0x355d7b);
  box(2.4, 0.36, 2.2, 1.1, 0.06, 0.6, 0xa8713e); for (const [a, b] of [[-0.5, -0.25], [0.5, -0.25], [-0.5, 0.25], [0.5, 0.25]]) box(2.4 + a, 0, 2.2 + b, 0.06, 0.36, 0.06, 0x7a4f2a);
  box(0.2, 0, 1.4, 0.36, 1.8, 1.2, 0x8c5a33); for (let i = 0; i < 4; i++) for (let j = 0; j < 11; j++) box(0.385, 0.12 + i * 0.42, 0.9 + j * 0.1, 0.02, 0.28 + ((i + j) % 3) * 0.03, 0.075, new THREE.Color().setHSL(((i * 5 + j * 3) % 17) / 17, 0.5, 0.45).getHex());
  const pic = (x, y, z, ry, w, h, hue) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.02), lam({ map: art(hue) })); m.position.set(x, y, z); m.rotation.y = ry; s.add(m); };
  pic(0.8, 1.6, 0.012, 0, 0.8, 0.6, 20); pic(4.2, 1.6, 3.988, Math.PI, 0.7, 0.5, 200); pic(4.988, 1.55, 3.3, -Math.PI / 2, 0.8, 0.6, 110);
  // Chambre : lit, armoire
  box(7.8, 0, 1.6, 1.5, 0.3, 1.7, 0x7a5535); box(7.8, 0.3, 1.6, 1.45, 0.2, 1.62, 0xf4f1ea); box(7.65, 0.5, 1.6, 1.1, 0.05, 1.66, 0xc96f4a); box(8.35, 0.5, 1.6, 0.3, 0.12, 1.3, 0xffffff); box(8.55, 0, 1.6, 0.06, 1.0, 1.7, 0x5f4128);
  box(6.1, 0, 2.93, 1.4, 2.0, 0.5, 0xd9d3c5); box(6.1, 0.05, 2.675, 0.015, 1.9, 0.015, 0x444444); pic(6.9, 1.6, 0.012, 0, 0.8, 0.6, 280);
  // Combles : deux pans de toit, une poutre, un coffre
  surfaces(DEMO.find((r) => r.slopes)).forEach((f, i) => { const g = surfaceGeometry(f), m = f.kind === 'floor' ? wood(0) : null; g.computeVertexNormals(); s.add(new THREE.Mesh(g, m ? lam({ map: m }) : lam({ color: f.kind === 'ceiling' ? [0xf4efe4, 0xe6ddc9][i % 2] : 0xe9dcc8 }))); });
  box(10.7, 1.95, 1.8, 3.98, 0.2, 0.2, 0x7a5535); box(11.9, 0, 1.8, 0.7, 0.55, 1.1, 0x3f7f6d); pic(8.712, 1.3, 1.8, Math.PI / 2, 0.7, 0.5, 150);
  return s;
}

/** Renvoie { capture, files: [{ id, blob }] }, au même format que l'application. */
export async function demoCapture(progress = () => {}) {
  const s = scene(), W = 960, H = 1280, dw = 120, dh = 160, vfov = 68, r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  r.setPixelRatio(1); r.setSize(W, H, false);
  const cam = new THREE.PerspectiveCamera(vfov, W / H, 0.05, 40), f = H / 2 / Math.tan((vfov * Math.PI) / 360), hfov = (Math.atan(W / 2 / f) * 360) / Math.PI;
  const zt = new THREE.WebGLRenderTarget(dw, dh, { type: THREE.FloatType }), zm = new THREE.ShaderMaterial({ side: THREE.DoubleSide, vertexShader: 'varying float z; void main(){ vec4 p = modelViewMatrix * vec4(position, 1.0); z = -p.z; gl_Position = projectionMatrix * p; }', fragmentShader: 'varying float z; void main(){ gl_FragColor = vec4(z, 0.0, 0.0, 1.0); }' });
  const files = [], rooms = [], targets = photoTargets(hfov, vfov).filter((t) => t.pitch < 80), // comme l'application : jamais à la verticale vers le plafond
     total = DEMO.length * targets.length;
  let n = 0;
  const aim = (p, t) => { cam.position.set(...p); cam.rotation.set((t.pitch * Math.PI) / 180, (t.yaw * Math.PI) / 180, 0, 'YXZ'); cam.updateMatrixWorld(); };
  const pose = (w, h) => ({ id: newId(), w, h, fx: (f * w) / W, fy: (f * h) / H, cx: w / 2, cy: h / 2, p: cam.position.toArray(), q: cam.quaternion.toArray() });
  const depth = (out) => {
    const px = new Float32Array(dw * dh * 4), d = new Uint16Array(dw * dh), bg = s.background;
    s.background = null; s.overrideMaterial = zm; r.setRenderTarget(zt); r.setClearColor(0, 0); r.clear(); r.render(s, cam); r.setRenderTarget(null); s.overrideMaterial = null; s.background = bg;
    r.readRenderTargetPixels(zt, 0, 0, dw, dh, px);
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) { const z = px[((dh - 1 - y) * dw + x) * 4]; d[y * dw + x] = z > 0 ? z * 1000 * (1 + (Math.random() - 0.5) * 0.01) : 0; }
    const e = pose(dw, dh); out.push(e); files.push({ id: e.id, blob: new Blob([d], { type: 'application/octet-stream' }) });
  };
  for (const room of DEMO) {
    const photos = [], depths = [], [sx, sz] = suggestStations(room.floor)[0], c = centroid(room.floor);
    for (const t of targets) {
      aim([sx + Math.sin(n) * 0.06, 1.55 + Math.cos(n) * 0.03, sz + Math.cos(n * 2) * 0.06], t); // léger tremblement, comme à la main
      r.render(s, cam);
      const blob = await new Promise((ok) => r.domElement.toBlob(ok, 'image/jpeg', 0.88)), e = pose(W, H);
      photos.push(e); files.push({ id: e.id, blob });
      if (Math.abs(t.pitch) < 80) depth(depths);
      progress(++n / total);
    }
    for (const q of room.floor) for (let yaw = 0; yaw < 360; yaw += 60) { aim([c[0] + (q[0] - c[0]) * 0.55, 1.5, c[1] + (q[1] - c[1]) * 0.55], { yaw, pitch: -20 }); depth(depths); }
    // Combles : « photos libres » depuis plusieurs endroits, tournées vers le centre et la poutre.
    if (room.slopes) for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4, p = [c[0] + Math.sin(a) * 1.3, 1.45, c[1] + Math.cos(a) * 0.95];
      for (const pitch of [-15, 25]) {
        aim(p, { yaw: (a * 180) / Math.PI, pitch }); r.render(s, cam);
        const blob = await new Promise((ok) => r.domElement.toBlob(ok, 'image/jpeg', 0.88)), e = pose(W, H);
        photos.push(e); files.push({ id: e.id, blob }); depth(depths);
      }
    }
    rooms.push({ ...structuredClone(room), photos, depths });
  }
  zt.dispose(); r.dispose(); r.forceContextLoss();
  return { capture: { method: 'demo', setId: newId(), at: Date.now(), replace: false, rooms }, files };
}
