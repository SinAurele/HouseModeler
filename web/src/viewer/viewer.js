// Visionneuse : maquette, visite à la première personne, mesures et réalité virtuelle.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildRoom, placeRoom, viewpoints, worldPoint, exportGlb, photoCamera } from './world.js';
import { applyT, pointInPolygon, distToSegment, centroid } from '../../../shared/geometry.js';
import { levelElevation } from '../../../shared/model.js';
import { meters } from '../ui.js';

const EYE = 1.6, UP = new THREE.Vector3(0, 1, 0);

export class Viewer {
  static tools = { photoCamera };
  constructor(el, { rooms, getFile, onMeasure = () => {}, onMode = () => {} }) {
    Object.assign(this, { el, rooms, getFile, onMeasure, onMode, groups: [], marks: [], picks: [], measuring: false, mode: 'orbit', keys: new Set(), yaw: 0, pitch: 0, fly: null });
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 2)); r.setClearColor(0xdfe5ea);
    r.xr.enabled = true; r.xr.setReferenceSpaceType('local-floor');
    el.prepend(r.domElement);
    this.scene = new THREE.Scene();
    this.rig = new THREE.Group(); this.scene.add(this.rig);
    this.camera = new THREE.PerspectiveCamera(65, 1, 0.05, 500); this.camera.rotation.order = 'YXZ'; this.rig.add(this.camera);
    this.orbit = new OrbitControls(this.camera, r.domElement);
    this.orbit.maxPolarAngle = Math.PI * 0.49; this.orbit.enableDamping = true;
    this.overlay = new THREE.Group(); this.scene.add(this.overlay);
    this.spots = new THREE.Group(); this.scene.add(this.spots);
    this.ray = new THREE.Raycaster();
    this.abort = new AbortController();
    const on = (t, e, f) => t.addEventListener(e, f, { signal: this.abort.signal });
    on(r.domElement, 'pointerdown', (e) => this.down(e)); on(r.domElement, 'pointermove', (e) => this.drag(e));
    on(r.domElement, 'pointerup', (e) => this.up(e)); on(r.domElement, 'pointercancel', () => { this.press = null; });
    on(r.domElement, 'wheel', (e) => { if (this.mode === 'walk') { e.preventDefault(); this.camera.fov = THREE.MathUtils.clamp(this.camera.fov + e.deltaY * 0.03, 25, 85); this.camera.updateProjectionMatrix(); } });
    on(window, 'keydown', (e) => { if (!/INPUT|SELECT/.test(e.target.tagName) && /^(Arrow|Key[WASDZQ])/.test(e.code)) { this.keys.add(e.code); if (this.mode === 'walk') e.preventDefault(); } });
    on(window, 'keyup', (e) => this.keys.delete(e.code)); on(window, 'blur', () => this.keys.clear());
    this.observer = new ResizeObserver(() => this.resize()); this.observer.observe(el);
    this.resize();
    this.setupVr();
    this.clock = performance.now();
    r.setAnimationLoop(() => this.frame());
  }
  async load(progress) {
    const density = this.rooms.length <= 3 ? 280 : this.rooms.length <= 8 ? 200 : 130;
    let missing = 0;
    for (const [i, room] of this.rooms.entries()) {
      if (this.disposed) return { missing };
      const g = await buildRoom(this.renderer, room, this.getFile, { density, progress: (k, t) => progress((i + k) / this.rooms.length, `${room.name} — ${t}`) });
      if (this.disposed) { g.userData.dispose(); return { missing }; }
      placeRoom(g, room, this.rooms); this.scene.add(g); this.groups.push(g); missing += g.userData.missing;
    }
    const ring = new THREE.RingGeometry(0.13, 0.19, 32).rotateX(-Math.PI / 2), mat = new THREE.MeshBasicMaterial({ color: 0xff8a3d, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false });
    for (const room of this.rooms) for (const p of viewpoints(room)) {
      const m = new THREE.Mesh(ring, mat); m.position.copy(worldPoint(room, this.rooms, [p[0], 0.02, p[2]])); m.userData.spot = worldPoint(room, this.rooms, p); this.spots.add(m);
    }
    this.setMode('orbit');
    return { missing };
  }
  setMode(mode, room) {
    this.mode = mode; this.fly = null;
    this.orbit.enabled = mode === 'orbit';
    this.groups.forEach((g) => { g.userData.edges.visible = mode === 'orbit'; });
    this.rig.position.set(0, 0, 0); this.rig.rotation.set(0, 0, 0);
    this.camera.fov = mode === 'orbit' ? 45 : 70; this.camera.updateProjectionMatrix();
    if (mode === 'orbit') {
      const box = new THREE.Box3(); this.groups.forEach((g) => box.expandByObject(g));
      if (box.isEmpty()) box.set(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 2.5, 3));
      const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3()), d = (Math.hypot(s.x, s.y, s.z) * 1.25) / Math.min(1, this.camera.aspect * 0.85);
      this.camera.position.set(c.x + d * 0.42, c.y + d * 0.68, c.z + d * 0.6); this.orbit.target.copy(c); this.orbit.update();
    } else this.goto(room ?? this.rooms[0]);
    this.onMode(mode);
  }
  /** Place le visiteur dans une pièce, au point de prise de vue s'il y en a un (image la plus fidèle). */
  goto(room) {
    if (!room) return;
    const v = viewpoints(room)[0];
    let c = centroid(room.floor); if (!pointInPolygon(c, room.floor)) c = room.floor[0];
    const p = worldPoint(room, this.rooms, v ?? [c[0], EYE, c[1]]);
    if (this.renderer.xr.isPresenting) return this.vrTo(p.setY(levelElevation(this.rooms, room.level)));
    if (this.mode !== 'walk') return this.setMode('walk', room);
    this.camera.position.copy(p);
  }
  floorAt(p) { // sol de la pièce sous un point, ou null
    for (const r of this.rooms) {
      const y = levelElevation(this.rooms, r.level);
      if (Math.abs(p.y - y) > r.height + 0.5 || p.y < y - 0.3) continue;
      const F = r.floor.map((q) => applyT(r.placement, q)), q = [p.x, p.z];
      if (pointInPolygon(q, F)) return y;
      for (const o of r.openings) if (o.kind !== 'window') {
        const a = F[o.wall], b = F[(o.wall + 1) % F.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), at = (u) => [a[0] + ((b[0] - a[0]) * u) / L, a[1] + ((b[1] - a[1]) * u) / L];
        if (distToSegment(q, at(o.offset + 0.1), at(o.offset + o.width - 0.1)) < 0.35) return y;
      }
    }
    return null;
  }
  // --- Souris et tactile ---
  cast(e) {
    const b = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), this.camera);
    return this.hit();
  }
  hit() {
    const spot = !this.measuring && this.ray.intersectObjects(this.spots.children)[0];
    const h = this.ray.intersectObjects(this.groups.flatMap((g) => g.children.filter((c) => c.isMesh && (c.userData.kind !== 'furniture' || c.visible))))[0];
    if (spot && this.mode === 'walk' && (!h || spot.distance < h.distance + 0.1)) return { spot: spot.object.userData.spot, point: spot.point };
    return h && { point: h.point, kind: h.object.userData.kind, group: h.object.parent };
  }
  down(e) { this.press = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, id: e.pointerId, lx: e.clientX, ly: e.clientY }; }
  drag(e) {
    const p = this.press; if (!p || p.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) p.moved = true;
    if (this.mode === 'walk' && p.moved) {
      const k = (this.camera.fov / this.renderer.domElement.clientHeight) * (Math.PI / 180) * 1.3;
      this.yaw += (e.clientX - p.lx) * k; this.pitch = THREE.MathUtils.clamp(this.pitch + (e.clientY - p.ly) * k, -1.5, 1.5);
    }
    p.lx = e.clientX; p.ly = e.clientY;
  }
  up(e) {
    const p = this.press; this.press = null;
    if (!p || p.moved || performance.now() - p.t > 600) return;
    const h = this.cast(e);
    if (!h) return;
    if (this.measuring) return this.pick(h);
    if (this.mode !== 'walk') return;
    if (h.spot) this.fly = h.spot.clone();
    else if (h.kind === 'floor') { const y = this.floorAt(h.point); if (y != null) this.fly = new THREE.Vector3(h.point.x, y + EYE, h.point.z); }
  }
  // --- Mesures ---
  setMeasuring(on) { this.measuring = on; this.picks = []; if (!on) this.clearMeasures(); }
  clearMeasures() { this.picks = []; this.marks.forEach((m) => m.tag.remove()); this.marks = []; this.overlay.children.slice().forEach((c) => { this.overlay.remove(c); c.geometry?.dispose(); c.material?.dispose(); }); this.onMeasure(null); }
  /** Rapproche le point visé d'un coin ou d'une arête de la pièce à moins de 12 cm. */
  snap(h) {
    const { room } = h.group.userData, p = h.group.worldToLocal(h.point.clone()), H = room.height;
    let best = null;
    const test = (q, r) => { const d = q.distanceTo(p); if (d < r && (!best || d < best.d)) best = { d, q }; };
    room.floor.forEach(([x, z]) => { test(new THREE.Vector3(x, 0, z), 0.14); test(new THREE.Vector3(x, H, z), 0.14); });
    if (!best) room.floor.forEach((a, i) => {
      const b = room.floor[(i + 1) % room.floor.length], q = new THREE.Vector3();
      for (const l of [new THREE.Line3(new THREE.Vector3(a[0], 0, a[1]), new THREE.Vector3(b[0], 0, b[1])), new THREE.Line3(new THREE.Vector3(a[0], H, a[1]), new THREE.Vector3(b[0], H, b[1])), new THREE.Line3(new THREE.Vector3(a[0], 0, a[1]), new THREE.Vector3(a[0], H, a[1]))]) test(l.closestPointToPoint(p, true, q).clone(), 0.07);
    });
    return h.group.localToWorld(best?.q ?? p);
  }
  pick(h) {
    const p = this.snap(h), dot = new THREE.Mesh(new THREE.SphereGeometry(0.025), new THREE.MeshBasicMaterial({ color: 0xc2500b, depthTest: false, transparent: true }));
    dot.position.copy(p); dot.renderOrder = 5; this.overlay.add(dot);
    this.picks.push({ p, room: h.group.userData.room });
    if (this.picks.length < 2) return;
    const [a, b] = this.picks; this.picks = [];
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a.p, b.p]), new THREE.LineBasicMaterial({ color: 0xc2500b, depthTest: false, transparent: true })); line.renderOrder = 5; this.overlay.add(line);
    const value = a.p.distanceTo(b.p), tag = document.createElement('div');
    tag.className = 'tag'; tag.textContent = meters(value); this.el.append(tag);
    this.marks.push({ at: a.p.clone().add(b.p).multiplyScalar(0.5), tag });
    this.onMeasure({ value, room: a.room === b.room ? a.room : null });
  }
  // --- VR ---
  setupVr() {
    this.hands = [0, 1].map((i) => {
      const c = this.renderer.xr.getController(i), l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0xff8a3d }));
      l.scale.z = 6; c.add(l); this.rig.add(c); c.visible = false;
      c.addEventListener('connected', (e) => { c.userData.pad = e.data.gamepad; c.visible = true; });
      c.addEventListener('disconnected', () => { c.userData.pad = null; c.visible = false; });
      c.addEventListener('selectstart', () => {
        const h = this.aim(c); if (!h) return;
        const y = this.floorAt(h.point); if (h.kind === 'floor' && y != null) this.vrTo(new THREE.Vector3(h.point.x, y, h.point.z));
      });
      return c;
    });
    this.target = new THREE.Mesh(new THREE.RingGeometry(0.15, 0.22, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff8a3d, side: THREE.DoubleSide })); this.target.visible = false; this.scene.add(this.target);
    this.renderer.xr.addEventListener('sessionend', () => { this.target.visible = false; this.camera.scale.set(1, 1, 1); this.resize(); this.setMode('walk'); });
  }
  aim(c) { this.ray.ray.origin.setFromMatrixPosition(c.matrixWorld); this.ray.ray.direction.set(0, 0, -1).transformDirection(c.matrixWorld); return this.hit(); }
  /** Déplace l'utilisateur (et non l'origine de sa zone de jeu) jusqu'au point p du sol. */
  vrTo(p) { const head = new THREE.Vector3().setFromMatrixPosition(this.camera.matrixWorld); this.rig.position.x += p.x - head.x; this.rig.position.z += p.z - head.z; this.rig.position.y = p.y; }
  static vrSupported = () => navigator.xr?.isSessionSupported('immersive-vr').catch(() => false) ?? Promise.resolve(false);
  async enterVr() {
    const s = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] });
    this.setMode('walk');
    this.camera.position.set(0, 0, 0); this.camera.rotation.set(0, 0, 0); this.onMode('vr');
    await this.renderer.xr.setSession(s);
    this.pendingRoom = this.rooms[0]; this.pendingFrames = 3; // attendre une position de casque valide
  }
  vrFrame(dt) {
    if (this.pendingRoom && this.pendingFrames-- <= 0) { const r = this.pendingRoom; this.pendingRoom = null; this.goto(r); }
    let shown = false;
    for (const c of this.hands) {
      if (!c.visible) continue;
      const h = this.aim(c); if (h?.kind === 'floor' && this.floorAt(h.point) != null) { this.target.position.copy(h.point).y += 0.02; shown = true; }
      const pad = c.userData.pad; if (!pad) continue;
      const x = pad.axes[2] ?? 0, y = pad.axes[3] ?? 0, u = c.userData;
      if (Math.abs(x) > 0.7 && !u.turned) { u.turned = true; this.turn(-Math.sign(x) * Math.PI / 6); } else if (Math.abs(x) < 0.4) u.turned = false;
      if (Math.abs(y) > 0.3 && Math.abs(x) < 0.5) {
        const head = new THREE.Vector3().setFromMatrixPosition(this.camera.matrixWorld), d = new THREE.Vector3(0, 0, -1).transformDirection(this.camera.matrixWorld).setY(0).normalize().multiplyScalar(-y * 1.4 * dt), n = head.clone().add(d);
        if (this.floorAt(n) != null) this.rig.position.add(d);
      }
      const press = !!pad.buttons[4]?.pressed; // bouton A ou X : pièce suivante
      if (press && !u.pressed) { this.at = ((this.at ?? 0) + 1) % this.rooms.length; this.goto(this.rooms[this.at]); }
      u.pressed = press;
    }
    this.target.visible = shown;
  }
  turn(a) { const head = new THREE.Vector3().setFromMatrixPosition(this.camera.matrixWorld); this.rig.position.sub(head).applyAxisAngle(UP, a).add(head); this.rig.rotation.y += a; }
  // --- Boucle ---
  frame() {
    const now = performance.now(), dt = Math.min(0.1, (now - this.clock) / 1000); this.clock = now;
    if (this.renderer.xr.isPresenting) this.vrFrame(dt);
    else if (this.mode === 'orbit') this.orbit.update();
    else {
      const k = this.keys, f = (k.has('ArrowUp') || k.has('KeyW') || k.has('KeyZ')) - (k.has('ArrowDown') || k.has('KeyS')), s = k.has('KeyD') - (k.has('KeyA') || k.has('KeyQ'));
      this.yaw += (k.has('ArrowLeft') - k.has('ArrowRight')) * dt * 1.6;
      if (f || s) {
        this.fly = null;
        const d = new THREE.Vector3(s, 0, -f).normalize().applyAxisAngle(UP, this.yaw).multiplyScalar(dt * 1.8), n = this.camera.position.clone().add(d), y = this.floorAt(n);
        if (y != null) this.camera.position.copy(n).setY(y + EYE);
      }
      if (this.fly) { this.camera.position.lerp(this.fly, 1 - Math.exp(-dt * 7)); if (this.camera.position.distanceTo(this.fly) < 0.01) { this.camera.position.copy(this.fly); this.fly = null; } }
      this.camera.rotation.set(this.pitch, this.yaw, 0);
    }
    this.spots.visible = this.mode === 'walk' && !this.measuring;
    this.renderer.render(this.scene, this.camera);
    const w = this.el.clientWidth, h = this.el.clientHeight, v = new THREE.Vector3();
    for (const m of this.marks) { v.copy(m.at).project(this.camera); m.tag.hidden = v.z > 1; m.tag.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%, -50%)`; }
  }
  setFurniture(on) { this.groups.forEach((g) => { if (g.userData.furniture) g.userData.furniture.visible = on; }); }
  get hasFurniture() { return this.groups.some((g) => g.userData.furniture); }
  exportGlb() { return exportGlb(this.renderer, this.groups); }
  resize() { const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1; if (this.renderer.xr.isPresenting) return; this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  dispose() {
    this.disposed = true; this.abort.abort(); this.observer.disconnect(); this.renderer.setAnimationLoop(null);
    this.renderer.xr.getSession()?.end(); this.clearMeasures(); this.groups.forEach((g) => g.userData.dispose());
    this.orbit.dispose(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
  }
}
