// Construit la maquette texturée : murs, sol et plafond issus du contour mesuré,
// photos projetées dessus depuis leur position réelle, meubles issus des cartes de profondeur.
import * as THREE from 'three';
import { dist, applyT } from '../../../shared/geometry.js';
import { levelElevation } from '../../../shared/model.js';
import { ceilingAt, ceilingPieces, wallTop } from '../../../shared/ceiling.js';

const quadVert = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const fullscreen = () => {
  const scene = new THREE.Scene(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  mesh.frustumCulled = false; scene.add(mesh);
  return { scene, mesh, camera: new THREE.Camera() };
};
const projectMat = () => new THREE.ShaderMaterial({
  depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true,
  uniforms: { O: { value: new THREE.Vector3() }, U: { value: new THREE.Vector3() }, V: { value: new THREE.Vector3() }, N: { value: new THREE.Vector3() }, cam: { value: new THREE.Vector3() }, PV: { value: new THREE.Matrix4() }, photo: { value: null }, zmap: { value: null }, useZ: { value: 0 }, rankW: { value: 1 } },
  vertexShader: quadVert,
  fragmentShader: `
    varying vec2 vUv; uniform vec3 O, U, V, N, cam; uniform mat4 PV; uniform sampler2D photo, zmap; uniform float useZ, rankW;
    void main(){
      vec3 P = O + U * vUv.x + V * vUv.y, d = cam - P; float L = length(d), c = dot(N, d) / L;
      vec4 q = PV * vec4(P, 1.0);
      if (q.w < 0.05 || c < 0.03) discard;
      vec2 t = q.xy / q.w * 0.5 + 0.5, m = min(t, 1.0 - t);
      if (min(m.x, m.y) < 0.0) discard;
      float w = pow(clamp(c * 6.0 / (3.0 + L * L), 0.05, 2.0), 3.0) * (0.002 + smoothstep(0.0, 0.14, min(m.x, m.y))) * rankW;
      if (useZ > 0.5) { float z = texture2D(zmap, t).r; if (z > 0.0 && z < q.w - 0.06) w *= 0.002; }
      gl_FragColor = vec4(texture2D(photo, t).rgb * w, w);
    }`,
});
// Couleur moyenne autour de chaque zone : comble ce qu'aucune photo ne montre (centre du plafond par exemple).
const fillMat = () => new THREE.ShaderMaterial({
  depthTest: false, depthWrite: false,
  uniforms: { acc: { value: null }, base: { value: new THREE.Color() } }, vertexShader: quadVert,
  fragmentShader: `varying vec2 vUv; uniform sampler2D acc; uniform vec3 base; void main(){
    vec3 sum = vec3(0.0); float n = 0.0;
    for (int i = 0; i < 24; i++) for (int j = 0; j < 24; j++) {
      vec2 p = (vec2(float(i), float(j)) + 0.5) / 24.0, d = p - vUv; vec4 a = texture2D(acc, p);
      if (a.a > 1e-6) { float w = exp(-dot(d, d) * 90.0) + 1e-5; sum += a.rgb / a.a * w; n += w; }
    }
    gl_FragColor = vec4(n > 0.0 ? sum / n : base, 1.0); }`,
});
const resolveMat = () => new THREE.ShaderMaterial({
  depthTest: false, depthWrite: false,
  uniforms: { acc: { value: null }, fill: { value: null } }, vertexShader: quadVert,
  fragmentShader: 'varying vec2 vUv; uniform sampler2D acc, fill; void main(){ vec4 a = texture2D(acc, vUv); gl_FragColor = vec4(a.a > 1e-6 ? a.rgb / a.a : texture2D(fill, vUv).rgb, 1.0); }',
});
// Les photos sont affichées telles quelles, sans éclairage ajouté.
export const photoMaterial = (map, side = THREE.FrontSide) => new THREE.ShaderMaterial({
  side,
  uniforms: { map: { value: map } }, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying vec2 vUv; uniform sampler2D map; void main(){ gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }',
});
const plainMaterial = () => new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  vertexShader: 'varying vec3 p; void main(){ p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying vec3 p; void main(){ vec3 n = normalize(cross(dFdx(p), dFdy(p))); gl_FragColor = vec4(vec3(0.62, 0.63, 0.65) * (0.75 + 0.25 * abs(dot(n, vec3(0.3, 0.9, 0.3)))), 1.0); }',
});

/** Matrice de projection exacte d'une photo (focale et centre en pixels). */
export function photoCamera(f) {
  const n = 0.05, r = 60, P = new THREE.Matrix4().set(
    (2 * f.fx) / f.w, 0, 1 - (2 * f.cx) / f.w, 0,
    0, (2 * f.fy) / f.h, (2 * f.cy) / f.h - 1, 0,
    0, 0, -(r + n) / (r - n), (-2 * r * n) / (r - n),
    0, 0, -1, 0);
  const pose = new THREE.Matrix4().compose(new THREE.Vector3(...f.p), new THREE.Quaternion(...f.q), new THREE.Vector3(1, 1, 1));
  return { projection: P, view: pose.clone().invert(), pv: P.clone().multiply(pose.clone().invert()) };
}

/** Surfaces planes de la pièce : repère (O, U, V) tel que U×V pointe vers l'intérieur. */
export function surfaces(room) {
  const { floor } = room, xs = floor.map((p) => p[0]), zs = floor.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), v3 = (x, y, z) => new THREE.Vector3(x, y, z);
  const out = [
    { kind: 'floor', O: v3(x0, 0, z1), u: v3(1, 0, 0), v: v3(0, 0, -1), w: x1 - x0, h: z1 - z0, outline: floor.map(([x, z]) => [x - x0, z1 - z]), holes: [] },
  ];
  // Plafond : une surface par facette, chacune avec son repère (horizontal le long du mur, puis dans le sens de la montée).
  for (const { poly, plane: [px, pz, p0] } of ceilingPieces(room)) {
    const g = Math.hypot(px, pz), nx = g > 1e-6 ? px / g : 0, nz = g > 1e-6 ? pz / g : 1, k = Math.hypot(1, g);
    const st = poly.map(([x, z]) => [x * nz - z * nx, (x * nx + z * nz) * k]), s0 = Math.min(...st.map((q) => q[0])), t0 = Math.min(...st.map((q) => q[1]));
    const ox = s0 * nz + (t0 / k) * nx, oz = -s0 * nx + (t0 / k) * nz;
    out.push({ kind: 'ceiling', O: v3(ox, px * ox + pz * oz + p0, oz), u: v3(nz, 0, -nx), v: v3(nx / k, g / k, nz / k), w: Math.max(...st.map((q) => q[0])) - s0, h: Math.max(...st.map((q) => q[1])) - t0, outline: st.map(([s, t]) => [s - s0, t - t0]), holes: [] });
  }
  floor.forEach((a, i) => {
    const b = floor[(i + 1) % floor.length], L = dist(a, b);
    if (L < 0.01) return;
    const top = wallTop(room, i), h = Math.max(...top.map((p) => p[1]));
    if (h < 0.02) return;
    const topAt = (u) => { const n = Math.max(1, top.findIndex((p) => p[0] >= u)), [p, q] = [top[n - 1], top[n]]; return p[1] + ((q[1] - p[1]) * (u - p[0])) / (q[0] - p[0]); };
    const holes = room.openings.filter((o) => o.wall === i && o.kind !== 'window').map((o) => {
      const l = Math.max(0.01, o.offset), r = Math.min(L - 0.01, o.offset + o.width), t = Math.min(topAt(l) - 0.01, topAt(Math.max(l, r)) - 0.01, o.bottom + o.height);
      return r - l > 0.05 && t > 0.05 ? [[l, 0], [r, 0], [r, t], [l, t]] : null;
    }).filter(Boolean);
    out.push({ kind: 'wall', wall: i, O: v3(a[0], 0, a[1]), u: v3((b[0] - a[0]) / L, 0, (b[1] - a[1]) / L), v: v3(0, 1, 0), w: L, h, outline: null, top, holes });
  });
  return out;
}

/** Arêtes de la pièce : bas et angles des murs, contour de chaque pan de plafond. */
export function roomEdges(room) {
  const { floor } = room, out = [];
  floor.forEach(([x, z], i) => { const [a, b] = floor[(i + 1) % floor.length]; out.push([[x, 0, z], [a, 0, b]], [[x, 0, z], [x, ceilingAt(room, [x, z]), z]]); });
  for (const { poly, plane: k } of ceilingPieces(room)) { const P = poly.map(([x, z]) => [x, k[0] * x + k[1] * z + k[2], z]); P.forEach((p, i) => out.push([p, P[(i + 1) % P.length]])); }
  return out;
}

export function surfaceGeometry(s) {
  // Une porte descend jusqu'au sol : elle fait partie du contour du mur plutôt que d'un trou.
  let pts = s.outline;
  if (!pts) {
    pts = [[0, 0]];
    let last = 0;
    for (const o of s.holes.slice().sort((a, b) => a[0][0] - b[0][0])) {
      if (o[0][0] <= last) continue;
      pts.push(o[0], o[3], o[2], o[1]); last = o[1][0];
    }
    pts.push([s.w, 0], ...s.top.slice().reverse());
    pts = pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
  }
  const g = new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))));
  const p = g.attributes.position, uv = g.attributes.uv, q = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    uv.setXY(i, x / s.w, y / s.h);
    q.copy(s.O).addScaledVector(s.u, x).addScaledVector(s.v, y);
    p.setXYZ(i, q.x, q.y, q.z);
  }
  g.deleteAttribute('normal');
  g.computeBoundingSphere();
  return g;
}

async function loadPhoto(blob, maxSide, mipmaps) {
  let bmp = await createImageBitmap(blob);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const flipped = await createImageBitmap(bmp, { imageOrientation: 'flipY', resizeWidth: Math.round(bmp.width * k), resizeHeight: Math.round(bmp.height * k), resizeQuality: 'medium' });
  bmp.close();
  const t = new THREE.Texture(flipped);
  t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = mipmaps;
  t.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.needsUpdate = true;
  t.addEventListener('dispose', () => flipped.close());
  return t;
}

function runFusion(input) {
  return new Promise((ok, ko) => {
    const w = new Worker(new URL('./fusion.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => { w.terminate(); data.ok ? ok(data.ok) : ko(new Error(data.error)); };
    w.onerror = (e) => { w.terminate(); ko(new Error(e.message || 'Calcul 3D interrompu')); };
    w.postMessage(input);
  });
}

const BASE = { floor: 0xb9a78f, ceiling: 0xf3f2ee, wall: 0xe4e2dc };

export async function buildRoom(renderer, room, getFile, { density = 256, progress = () => {}, furniture = true } = {}) {
  const group = new THREE.Group(), owned = [], own = (x) => (owned.push(x), x);
  group.userData = { room, surfaces: [], furniture: null, dispose: () => owned.forEach((o) => o.dispose()) };
  const top = Math.max(0, ...room.photos.map((f) => f.rank));
  const get = async (id) => { try { return await getFile(id); } catch { return null; } };

  // 1. Meubles à partir des profondeurs de la version la plus récente de la pièce.
  const recent = furniture ? room.depths.filter((d) => d.rank === top) : [];
  if (recent.length) {
    progress(0, 'Reconstruction des volumes');
    const step = Math.max(1, recent.length / 140), picked = [];
    for (let i = 0; i < recent.length; i += step) picked.push(recent[Math.floor(i)]);
    const depths = (await Promise.all(picked.map(async (d) => {
      const b = await get(d.id), buf = b && await b.arrayBuffer();
      return buf?.byteLength === d.w * d.h * 2 ? { ...d, data: new Uint16Array(buf) } : null;
    }))).filter(Boolean);
    try {
      const m = depths.length && await runFusion({ floor: room.floor, height: room.height, slopes: room.slopes, depths, photos: room.photos });
      if (m && m.position.length) {
        const g = own(new THREE.BufferGeometry());
        g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
        g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
        m.groups.forEach((k, i) => g.addGroup(k.start, k.count, i));
        const mats = [];
        for (const k of m.groups) {
          const blob = k.photo >= 0 && await get(room.photos[k.photo].id);
          mats.push(own(blob ? photoMaterial(own(await loadPhoto(blob, 1024, true)), THREE.DoubleSide) : plainMaterial()));
        }
        const mesh = new THREE.Mesh(g, mats);
        mesh.userData.kind = 'furniture';
        group.add(mesh);
        group.userData.furniture = mesh;
      }
    } catch (e) { console.warn('Volumes ignorés :', e.message); }
  }

  // 2. Accumulation des photos sur chaque surface, une photo en mémoire à la fois.
  const surf = surfaces(room), half = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const size = (m) => Math.max(16, Math.min(2048, Math.round(m * density)));
  const prev = { target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), auto: renderer.autoClear, xr: renderer.xr.enabled };
  renderer.xr.enabled = false; renderer.autoClear = false; renderer.setClearColor(0, 0);
  for (const s of surf) {
    s.acc = new THREE.WebGLRenderTarget(size(s.w), size(s.h), half);
    renderer.setRenderTarget(s.acc); renderer.clear();
  }
  const fs = fullscreen(), mat = projectMat(), u = mat.uniforms;
  const zTarget = new THREE.WebGLRenderTarget(384, 384, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const zMat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { P: { value: null } }, vertexShader: 'uniform mat4 P; varying float z; void main(){ gl_Position = P * vec4(position, 1.0); z = gl_Position.w; }', fragmentShader: 'varying float z; void main(){ gl_FragColor = vec4(z, 0.0, 0.0, 1.0); }' });
  const occ = new THREE.Scene();
  if (group.userData.furniture) { const m = new THREE.Mesh(group.userData.furniture.geometry, zMat); m.frustumCulled = false; m.geometry = m.geometry.clone(); m.geometry.clearGroups(); occ.add(m); }
  const blobs = room.photos.map(() => null);
  let next = 0, missing = 0;
  const prefetch = () => { for (; next < Math.min(room.photos.length, prefetch.at + 4); next++) blobs[next] = get(room.photos[next].id); };
  for (let i = 0; i < room.photos.length; i++) {
    prefetch.at = i; prefetch();
    progress(i / room.photos.length, 'Application des photos');
    const f = room.photos[i], blob = await blobs[i];
    blobs[i] = null;
    if (!blob) { missing++; continue; }
    let tex;
    try { tex = await loadPhoto(blob, 1920, false); } catch { missing++; continue; }
    const cam = photoCamera(f);
    renderer.xr.enabled = false; renderer.autoClear = false; renderer.setClearColor(0, 0);
    if (occ.children.length) { zMat.uniforms.P.value = cam.pv; renderer.setRenderTarget(zTarget); renderer.clear(); renderer.render(occ, fs.camera); }
    u.photo.value = tex; u.PV.value = cam.pv; u.cam.value.set(...f.p); u.rankW.value = 32 ** Math.max(-2, f.rank - top);
    u.zmap.value = zTarget.texture; u.useZ.value = occ.children.length ? 1 : 0;
    fs.mesh.material = mat;
    for (const s of surf) {
      u.O.value.copy(s.O); u.U.value.copy(s.u).multiplyScalar(s.w); u.V.value.copy(s.v).multiplyScalar(s.h); u.N.value.crossVectors(s.u, s.v);
      renderer.setRenderTarget(s.acc); renderer.render(fs.scene, fs.camera);
    }
    tex.dispose();
    renderer.setRenderTarget(null);
  }
  // 3. Texture finale de chaque surface.
  const res = resolveMat(), fill = fillMat(), coarse = new THREE.WebGLRenderTarget(32, 32, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  for (const s of surf) {
    const rt = own(new THREE.WebGLRenderTarget(s.acc.width, s.acc.height, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 }));
    const shade = s.kind === 'wall' ? 0.9 + 0.1 * Math.abs(s.u.x) : 1;
    const b = new THREE.Color().setHex(BASE[s.kind], THREE.LinearSRGBColorSpace).multiplyScalar(shade);
    fill.uniforms.acc.value = s.acc.texture; fill.uniforms.base.value = b; fs.mesh.material = fill;
    renderer.setRenderTarget(coarse); renderer.render(fs.scene, fs.camera);
    res.uniforms.acc.value = s.acc.texture; res.uniforms.fill.value = coarse.texture; fs.mesh.material = res;
    renderer.setRenderTarget(rt); renderer.render(fs.scene, fs.camera);
    s.acc.dispose();
    const mesh = new THREE.Mesh(own(surfaceGeometry(s)), own(photoMaterial(rt.texture)));
    mesh.userData = { kind: s.kind, wall: s.wall, target: rt };
    group.add(mesh); group.userData.surfaces.push(mesh);
  }
  renderer.setRenderTarget(prev.target); renderer.setClearColor(prev.color, prev.alpha); renderer.autoClear = prev.auto; renderer.xr.enabled = prev.xr;
  mat.dispose(); res.dispose(); fill.dispose(); coarse.dispose(); zMat.dispose(); zTarget.dispose(); fs.mesh.geometry.dispose(); occ.children[0]?.geometry.dispose();

  // Arêtes, utiles dans la vue maquette.
  const line = roomEdges(room).flat(2);
  const lg = own(new THREE.BufferGeometry()); lg.setAttribute('position', new THREE.Float32BufferAttribute(line, 3));
  const edges = new THREE.LineSegments(lg, own(new THREE.LineBasicMaterial({ color: 0x1d3a5f })));
  edges.userData.kind = 'edges'; group.add(edges); group.userData.edges = edges;
  group.userData.missing = missing;
  progress(1, '');
  return group;
}

export function placeRoom(group, room, rooms) {
  group.position.set(room.placement.x, levelElevation(rooms, room.level), room.placement.z);
  group.rotation.set(0, room.placement.rot, 0);
  group.updateMatrixWorld(true);
}

/** Points de prise de vue regroupés (moins de 60 cm d'écart), en coordonnées de la pièce. */
export function viewpoints(room) {
  const out = [], top = Math.max(0, ...room.photos.map((f) => f.rank));
  for (const f of room.photos) {
    if (f.rank !== top) continue;
    const c = out.find((k) => Math.hypot(k.p[0] - f.p[0], k.p[2] - f.p[2]) < 0.6);
    if (c) { c.p = c.p.map((v, i) => (v * c.n + f.p[i]) / (c.n + 1)); c.n++; } else out.push({ p: f.p.slice(), n: 1 });
  }
  return out.filter((c) => c.n >= 4).map((c) => c.p);
}
export const worldPoint = (room, rooms, [x, y, z]) => { const [a, b] = applyT(room.placement, [x, z]); return new THREE.Vector3(a, y + levelElevation(rooms, room.level), b); };

/** Export GLB de tout le projet (Blender, Unity, SketchUp...). */
export async function exportGlb(renderer, groups) {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const root = new THREE.Scene(), toCanvas = (w, h, rgba) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'), img = x.createImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(rgba.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    x.putImageData(img, 0, 0);
    return c;
  };
  for (const g of groups) {
    const out = new THREE.Group();
    out.name = g.userData.room.name; out.position.copy(g.position); out.quaternion.copy(g.quaternion);
    for (const m of g.userData.surfaces) {
      const { width: w, height: h } = m.userData.target, px = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(m.userData.target, 0, 0, w, h, px);
      const t = new THREE.CanvasTexture(toCanvas(w, h, px)); t.colorSpace = THREE.SRGBColorSpace;
      const k = new THREE.Mesh(m.geometry, new THREE.MeshBasicMaterial({ map: t }));
      k.name = m.userData.kind === 'wall' ? `mur ${m.userData.wall + 1}` : m.userData.kind === 'floor' ? 'sol' : 'plafond';
      out.add(k);
    }
    const f = g.userData.furniture;
    if (f) f.geometry.groups.forEach((q, i) => {
      const geo = new THREE.BufferGeometry(), cut = (n, s) => new THREE.BufferAttribute(f.geometry.attributes[n].array.slice(q.start * s, (q.start + q.count) * s), s);
      geo.setAttribute('position', cut('position', 3)); geo.setAttribute('uv', cut('uv', 2));
      const src = f.material[i].uniforms.map?.value;
      let map = null;
      if (src) { const c = document.createElement('canvas'); c.width = src.image.width; c.height = src.image.height; const x = c.getContext('2d'); x.translate(0, c.height); x.scale(1, -1); x.drawImage(src.image, 0, 0); map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; }
      const k = new THREE.Mesh(geo, new THREE.MeshBasicMaterial(map ? { map } : { color: 0x999999 })); k.name = `meubles ${i + 1}`; out.add(k);
    });
    root.add(out);
  }
  const buf = await new GLTFExporter().parseAsync(root, { binary: true });
  return new Blob([buf], { type: 'model/gltf-binary' });
}
