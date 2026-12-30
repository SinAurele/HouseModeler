// Capture « capteurs seuls » : caméra + gyroscope + accéléromètre, pour les téléphones sans ARCore et l'iPhone.
// On vise les coins depuis un point fixe : la distance se déduit de la hauteur du téléphone et de l'angle de visée.
import * as THREE from 'three';
import { h, btn, toast, dialog, ask, parseMeters, meters, sqm, run } from './ui.js';
import * as G from '../../shared/geometry.js';
import { addSlope, ceilingAt } from '../../shared/ceiling.js';
import { newId } from '../../shared/model.js';
import { estimateFocal } from '../../shared/focal.js';

const DEG = Math.PI / 180, LONG_FOV = 66; // champ typique du grand côté d'une photo de téléphone

/** Orientation de la caméra arrière dans un repère Y vers le haut. */
export function orientationQuat({ alpha, beta, gamma }, screen = 0) {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(beta * DEG, alpha * DEG, -gamma * DEG, 'YXZ'))
    .multiply(new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -screen * DEG));
}

export async function captureScreen(root, { room = null, saveFile }) {
  const intro = await dialog(room ? `Compléter « ${room.name} »` : 'Nouvelle pièce', (close) => {
    const size = h('input', { type: 'text', inputMode: 'decimal', value: localStorage.getItem('height') ?? '1,70' });
    const name = h('input', { value: '', placeholder: 'Salon, cuisine…', maxLength: 80 }), replace = h('input', { type: 'checkbox' });
    return [
      !room && h('label', {}, 'Nom de la pièce', name),
      h('label', {}, 'Votre taille (m)', size),
      h('p', { class: 'muted' }, 'Tenez le téléphone vertical, à hauteur des yeux. Restez au même endroit et tournez sur vous-même.'),
      room && h('label', { class: 'check' }, replace, h('span', {}, 'La pièce a changé : les nouvelles photos remplacent les anciennes')),
      h('p', { class: 'muted' }, 'Avant de commencer : évitez les personnes, documents et écrans dans le champ.'),
      h('div', { class: 'row' }, btn('Annuler', () => close(null)), btn('Commencer', () => {
        const v = parseMeters(size.value); if (!v || v < 0.8 || v > 2.4) throw new Error('Indiquez une taille en mètres, par exemple 1,70');
        localStorage.setItem('height', size.value);
        // iOS exige que l'autorisation soit demandée pendant le toucher.
        const perm = window.DeviceOrientationEvent?.requestPermission?.() ?? Promise.resolve('granted');
        close({ eye: v - 0.12, name: name.value.trim(), replace: replace.checked, perm });
      }, { cls: 'main' })),
    ];
  });
  if (!intro) return null;
  if (!window.isSecureContext) throw new Error('La caméra exige une connexion sécurisée (https).');
  if (await intro.perm !== 'granted') throw new Error('L’accès aux capteurs de mouvement a été refusé.');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 } } });
  } catch (e) { throw new Error(e.name === 'NotFoundError' ? 'Aucune caméra trouvée sur cet appareil.' : 'L’accès à la caméra a été refusé. Autorisez-le dans les réglages.'); }

  const video = h('video', { playsInline: true, muted: true, autoplay: true }); video.srcObject = stream;
  const over = h('canvas', { class: 'over' }), map = h('canvas', { class: 'map', width: 220, height: 220 }), title = h('b'), help = h('span'), bottom = h('div', { class: 'hud bottom bottom' });
  const el = h('div', { class: 'full capture' }, video, over, h('div', { class: 'guide', 'aria-live': 'polite' }, title, help), map, bottom);
  root.append(el);
  await video.play();

  const eye = [0, intro.eye, 0], cam = new THREE.PerspectiveCamera(), q = new THREE.Quaternion(), prevQ = new THREE.Quaternion();
  const S = { step: '', corners: [], height: 2.5, ceiling: false, openings: [], slopes: [], undo: [], pendingOpen: null, kind: null, photos: [], thumbs: [], targets: [], hold: 0, speed: 9, align: [], T: { x: 0, z: 0, rot: 0 }, stations: [], at: [0, 0], wakeLock: null, first: 0 };
  const known = room && { floor: room.floor, height: room.height, slopes: room.slopes };
  const vw = () => video.videoWidth, vh = () => video.videoHeight;
  const focal = () => Math.max(vw(), vh()) / 2 / Math.tan((LONG_FOV / 2) * DEG);
  let sensed = false, stop = false, resolve;
  const onOrient = (e) => { if (e.alpha == null) return; sensed = true; q.copy(orientationQuat(e, screen.orientation?.angle ?? window.orientation ?? 0)); };
  window.addEventListener('deviceorientation', onOrient);
  navigator.wakeLock?.request('screen').then((w) => { S.wakeLock = w; }).catch(() => {});
  const done = new Promise((ok) => { resolve = ok; });
  const finish = (v) => {
    stop = true; window.removeEventListener('deviceorientation', onOrient); stream.getTracks().forEach((t) => t.stop()); S.wakeLock?.release().catch(() => {}); el.remove(); resolve(v);
  };
  setTimeout(() => { if (!sensed && !stop) toast('Aucun capteur de mouvement détecté. Utilisez un téléphone.', true); }, 3000);

  const dir = () => new THREE.Vector3(0, 0, -1).applyQuaternion(q).toArray();
  const aimFloor = () => { const p = S.ceiling && S.step === 'corners' ? G.rayToPlaneY(eye, dir(), S.height) : G.rayToPlaneY(eye, dir(), 0); return p && Math.hypot(...p) < 12 ? p : null; };
  // Repère de travail : celui de la première station (pièce nouvelle) ou de la pièce existante.
  const floor = () => known?.floor ?? S.corners;
  const toRoom = (p) => G.applyT(S.T, p);

  const say = (t, s) => { title.textContent = t; help.textContent = s; };
  const cancel = () => btn('Quitter', async () => { if (!S.photos.length && S.corners.length < 2 || await dialog('Quitter la capture ?', (c) => [h('p', {}, 'Les éléments relevés seront perdus.'), h('div', { class: 'row' }, btn('Continuer la capture', () => c(false)), btn('Quitter', () => c(true), { cls: 'bad' }))])) finish(null); });

  function go(step) {
    S.step = step; S.hold = 0;
    if (step === 'corners') {
      const n = S.corners.length;
      say(n ? `Coin ${n + 1}` : 'Premier coin', n < 3 ? (S.ceiling ? 'Visez l’angle des murs au plafond.' : 'Visez l’angle des murs, au ras du sol.') : 'Continuez le tour. Au dernier coin, touchez « Terminer le tour ».');
      bottom.replaceChildren(cancel(), n && btn('Annuler le coin', () => { S.corners.pop(); go('corners'); }), n >= 1 && btn(S.ceiling ? 'Viser au sol' : 'Viser au plafond', () => { S.ceiling = !S.ceiling; go('corners'); }), btn('Marquer', mark, { cls: 'main' }), n >= 3 && btn('Terminer le tour', closeLoop));
    } else if (step === 'height') {
      say('Hauteur du plafond', 'Sans changer de coin, levez le téléphone jusqu’à l’angle du plafond.');
      bottom.replaceChildren(btn('Saisir la hauteur', async () => { const v = parseMeters(await ask('Hauteur sous plafond', 'En mètres', '2,50', { inputMode: 'decimal' })); if (v && v > 1.5 && v < 15) { S.height = v; go('corners'); } }), btn('Marquer', mark, { cls: 'main' }));
    } else if (step === 'openings') {
      const n = S.openings.length, k = S.slopes.length;
      say('Portes, fenêtres, toit', n || k ? `Relevé : ${n} ouverture${n > 1 ? 's' : ''}, ${k} pente${k > 1 ? 's' : ''}. Ajoutez-en ou passez aux photos.` : 'Facultatif : choisissez un élément à relever, ou passez aux photos.');
      bottom.replaceChildren(btn('Porte', () => open('door')), btn('Fenêtre', () => open('window')), btn('Passage', () => open('passage')), btn('Toit en pente', () => open('slope')),
        btn(S.undo.length ? 'Annuler le dernier' : 'Revoir les coins', () => { const u = S.undo.pop(); if (u) Object.assign(S, u); go(u ? 'openings' : 'corners'); }), btn('Passer aux photos', startPhotos, { cls: 'main' }));
    } else if (step === 'opening') {
      if (S.kind === 'slope') say(S.pendingOpen ? 'Haut de la pente' : 'Pied de la pente', S.pendingOpen ? 'Sur un mur voisin, visez l’endroit où la pente s’arrête (plafond ou faîtage).' : 'Visez la ligne où le toit rejoint le mur bas.');
      else say(S.pendingOpen ? 'Angle opposé' : 'Premier angle', S.pendingOpen ? 'Premier angle marqué. Étirez le rectangle jusqu’à l’angle opposé, en haut.' : 'Visez un angle du bas de l’ouverture.');
      bottom.replaceChildren(btn(S.pendingOpen ? 'Refaire le 1er point' : 'Annuler', () => { const p = S.pendingOpen; S.pendingOpen = null; go(p ? 'opening' : 'openings'); }), btn('Marquer', mark, { cls: 'main' }));
    } else if (step === 'align') {
      const k = S.first + S.align.length, F = floor();
      say(S.align.length ? 'Second coin de repérage' : 'Où êtes-vous dans la pièce ?', 'Visez au sol le coin clignotant sur le plan.');
      S.want = k % F.length;
      bottom.replaceChildren(cancel(), btn('Autre coin', () => { S.first = (S.first + 1) % F.length; S.align = []; go('align'); }), btn('Marquer', mark, { cls: 'main' }));
    } else if (step === 'photos') {
      say('Photos', 'Restez à cet endroit et amenez le viseur sur les points orange. Pour changer de place, touchez « Autre endroit ».');
      bottom.replaceChildren(!known && btn('Retour', () => go('openings')), btn('Photo ici', () => shoot(null)), btn('Autre endroit', moveOn), btn('Terminer', end, { cls: 'main' }));
    }
  }
  function open(kind) { S.kind = kind; S.pendingOpen = null; go('opening'); }
  function mark() {
    navigator.vibrate?.(30);
    if (S.step === 'height') {
      const y = G.rayHeightAt(eye, dir(), S.corners[0]);
      if (!y || y < 1.6 || y > 8) throw new Error('Hauteur incohérente : visez l’angle du plafond juste au-dessus du coin marqué.');
      S.height = y; toast(`Hauteur : ${meters(y)}`); return go('corners');
    }
    if (S.step === 'opening') {
      const w = G.rayToWall([S.T.x, eye[1], S.T.z], turned(dir()), floor());
      if (!w) throw new Error('Visez un mur');
      if (!S.pendingOpen) { S.pendingOpen = w; return go('opening'); }
      const before = { openings: S.openings.slice(), slopes: S.slopes.slice(), height: S.height };
      if (S.kind === 'slope') {
        const s = addSlope(shape(), S.pendingOpen, w);
        if (!s) throw new Error('Visez le haut de la pente sur un autre mur que celui du pied');
        S.pendingOpen = null; Object.assign(S, s); S.undo.push(before); toast(`Pente ajoutée, hauteur maximale ${meters(S.height)}`); return go('openings');
      }
      const o = draft(w); S.pendingOpen = null;
      if (!o) { go('opening'); throw new Error('Ouverture trop petite, ou angles sur deux murs différents : reprenez le premier angle'); }
      S.undo.push(before); S.openings.push(o); return go('openings');
    }
    const p = aimFloor();
    if (!p) throw new Error('Visez plus bas, vers l’angle au sol');
    if (S.step === 'align') {
      S.align.push(p);
      if (S.align.length < 2) return go('align');
      const F = floor(), A = F[S.first % F.length], B = F[(S.first + 1) % F.length], got = G.dist(...S.align), want = G.dist(A, B);
      const T = G.alignSegments(...S.align, A, B); S.align = [];
      if (Math.abs(got / want - 1) > 0.2 || !G.pointInPolygon([T.x, T.z], F)) { go('align'); throw new Error(`Repérage incohérent (${meters(got)} au lieu de ${meters(want)}). Recommencez.`); }
      S.T = T; return startPhotos();
    }
    if (S.corners.length && G.dist(p, S.corners.at(-1)) < 0.12) throw new Error('Ce coin est déjà marqué');
    if (S.corners.length > 2 && G.dist(p, S.corners[0]) < 0.35) return closeLoop();
    S.corners.push(p);
    go(S.corners.length === 1 ? 'height' : 'corners');
  }
  const shape = () => ({ floor: floor(), height: S.height, slopes: S.slopes });
  /** Ouverture entre le premier angle marqué et le point visé, limitée par le plafond. */
  const draft = (w) => {
    const p = S.pendingOpen, F = floor(); if (!p || !w || p.wall !== w.wall) return null;
    const a = F[p.wall], b = F[(p.wall + 1) % F.length], L = G.dist(a, b), at = (u) => ceilingAt(shape(), [a[0] + ((b[0] - a[0]) * u) / L, a[1] + ((b[1] - a[1]) * u) / L]);
    return G.openingFrom(p, w, S.kind, F, Math.min(at(p.u), at(w.u)));
  };
  const turned = (d) => { const [x, z] = G.applyT({ x: 0, z: 0, rot: S.T.rot }, [d[0], d[2]]); return [x, d[1], z]; };
  function closeLoop() {
    if (!G.isSimple(S.corners)) throw new Error('Les murs se croisent : annulez le dernier coin et reprenez dans l’ordre.');
    const c = G.canonical(S.corners); S.corners = c.floor; S.ceiling = false; S.undo = []; S.openings = []; S.slopes = [];
    toast(`Surface : ${sqm(G.area(S.corners))}`); go('openings');
  }
  function startPhotos() {
    const f = focal(), k = (n) => (Math.atan(n / 2 / f) * 2) / DEG, yaw = new THREE.Euler().setFromQuaternion(q, 'YXZ').y / DEG;
    S.targets = G.photoTargets(k(vw()), k(vh())).map((t) => ({ d: G.targetDir({ ...t, yaw: t.yaw + yaw }), done: false }));
    S.stations = G.suggestStations(floor()); S.at = [S.T.x, S.T.z];
    go('photos');
  }
  async function shoot(target) {
    if (S.busy) return;
    S.busy = true;
    try {
      const c = h('canvas', { width: vw(), height: vh() }), pose = q.clone(); c.getContext('2d').drawImage(video, 0, 0);
      const t = h('canvas', { width: Math.round(vw() / Math.max(vw(), vh()) * 96), height: Math.round(vh() / Math.max(vw(), vh()) * 96) }), x = t.getContext('2d', { willReadFrequently: true });
      x.drawImage(c, 0, 0, t.width, t.height);
      const px = x.getImageData(0, 0, t.width, t.height).data, gray = Float32Array.from({ length: t.width * t.height }, (_, i) => (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255);
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.88)), id = newId();
      await saveFile(id, blob);
      S.thumbs.push({ gray, w: t.width, h: t.height, q: pose.toArray() });
      S.photos.push({ id, w: c.width, h: c.height, cx: c.width / 2, cy: c.height / 2, ...G.transformPose(S.T, { p: eye, q: pose.toArray() }) });
      if (target) target.done = true;
      navigator.vibrate?.(60); el.animate?.([{ opacity: 0.4 }, { opacity: 1 }], 180);
      if (S.targets.length && S.targets.every((k) => k.done)) { S.targets = []; toast('Tour complet ! Vous pouvez terminer, ou compléter depuis un autre endroit.'); }
    } finally { S.busy = false; }
  }
  async function moveOn() {
    if (!S.photos.length) throw new Error('Prenez d’abord quelques photos ici');
    S.targets = []; S.first = 0; S.align = [];
    toast('Allez au point bleu proposé sur le plan, puis repérez deux coins.'); go('align');
  }
  function end() {
    if (!S.photos.length) throw new Error('Prenez au moins une photo, ou quittez');
    // Focale réelle déduite de la superposition des photos ; à défaut, valeur typique.
    const guess = focal(), k = Math.max(vw(), vh()) / 96, est = estimateFocal(S.thumbs, guess / k), f = est ? est.f * k : guess;
    const photos = S.photos.map((p) => ({ ...p, fx: f, fy: f }));
    finish({
      method: 'sensors', setId: newId(), at: Date.now(), replace: intro.replace,
      rooms: [room ? { roomId: room.id, photos, depths: [], openings: [], floor: [] } : { name: intro.name, floor: S.corners, height: S.height, openings: S.openings, slopes: S.slopes, photos, depths: [] }],
    });
  }

  // --- Boucle d'affichage ---
  const x = over.getContext('2d'), m = map.getContext('2d');
  let last = performance.now();
  const loop = (now) => {
    if (stop) return;
    requestAnimationFrame(loop);
    const W = el.clientWidth, H = el.clientHeight, dpr = Math.min(devicePixelRatio, 2);
    if (over.width !== Math.round(W * dpr)) { over.width = Math.round(W * dpr); over.height = Math.round(H * dpr); }
    const dt = Math.max(0.001, (now - last) / 1000); last = now;
    S.speed = S.speed * 0.8 + (q.angleTo(prevQ) / dt) * 0.2; prevQ.copy(q);
    const scale = Math.max(W / (vw() || W), H / (vh() || H)), f = focal() * scale, inv = q.clone().invert();
    const proj = (p) => { const v = new THREE.Vector3(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]).applyQuaternion(inv); return v.z > -0.05 ? null : [W / 2 - (v.x * f) / v.z, H / 2 + (v.y * f) / v.z]; };
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H);
    // Contour de la pièce, dans le repère de la station.
    const back = G.invertT(S.T), F = (known && !S.align.length && S.step !== 'photos' ? [] : floor()).map((p) => G.applyT(back, p));
    const seg = (a, b, c = '#ff8a3d') => { const p = proj(a), r = proj(b); if (p && r) { x.strokeStyle = c; x.lineWidth = 3; x.beginPath(); x.moveTo(...p); x.lineTo(...r); x.stroke(); } };
    const aimed = ['corners', 'align'].includes(S.step) ? aimFloor() : null;
    if (S.step !== 'align') {
      F.forEach((a, i) => { const b = F[i + 1] ?? (S.step === 'corners' || S.step === 'height' ? null : F[0]); if (b) { seg([a[0], 0, a[1]], [b[0], 0, b[1]]); const n = S.slopes.length ? 12 : 1, up = (t) => { const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; return [p[0], ceilingAt(shape(), G.applyT(S.T, p)), p[1]]; }; for (let k = 0; k < n; k++) seg(up(k / n), up((k + 1) / n), '#ffffffaa'); } if (S.step !== 'height') seg([a[0], 0, a[1]], [a[0], ceilingAt(shape(), G.applyT(S.T, a)), a[1]], '#ffffffaa'); });
      if (S.step === 'corners' && aimed && F.length) { const a = F.at(-1); seg([a[0], 0, a[1]], [aimed[0], 0, aimed[1]], '#fff'); }
    }
    let hint = null;
    if (S.step === 'opening' || S.step === 'openings') {
      const Fr = floor(), at = (wall, u, y) => { const a = Fr[wall], b = Fr[(wall + 1) % Fr.length], L = G.dist(a, b), p = G.applyT(back, [a[0] + ((b[0] - a[0]) * u) / L, a[1] + ((b[1] - a[1]) * u) / L]); return [p[0], y, p[1]]; };
      const box = (wall, u0, u1, y0, y1, c) => { const q = [at(wall, u0, y0), at(wall, u1, y0), at(wall, u1, y1), at(wall, u0, y1)]; q.forEach((p, i) => seg(p, q[(i + 1) % 4], c)); };
      for (const o of S.openings) box(o.wall, o.offset, o.offset + o.width, o.bottom, o.bottom + o.height, '#5db7ff');
      const w = S.step === 'opening' && G.rayToWall([S.T.x, eye[1], S.T.z], turned(dir()), Fr), p0 = S.step === 'opening' && S.pendingOpen;
      if (p0) {
        if (w && S.kind !== 'slope' && w.wall === p0.wall) { box(w.wall, p0.u, w.u, p0.v, w.v, '#35c27a'); hint = `${meters(Math.abs(w.u - p0.u))} × ${meters(Math.abs(w.v - p0.v))}`; }
        else if (w && S.kind === 'slope' && w.wall !== p0.wall) { seg(at(p0.wall, 0, p0.v), at(p0.wall, G.dist(Fr[p0.wall], Fr[(p0.wall + 1) % Fr.length]), p0.v), '#35c27a'); hint = `haut à ${meters(w.v)}`; }
        else hint = S.kind === 'slope' ? 'visez un autre mur' : 'restez sur le même mur';
        const s = proj(at(p0.wall, p0.u, p0.v)); if (s) { x.fillStyle = '#35c27a'; x.beginPath(); x.arc(...s, 10, 0, 7); x.fill(); x.lineWidth = 3; x.strokeStyle = '#fff'; x.stroke(); }
      } else if (w) hint = `à ${meters(w.v)} du sol`;
    }
    let ring = 0;
    if (S.step === 'photos') {
      const d = new THREE.Vector3(...dir()); let best = null;
      for (const t of S.targets) {
        if (t.done) continue;
        const a = d.angleTo(new THREE.Vector3(...t.d)); if (!best || a < best.a) best = { a, t };
        const p = proj(t.d.map((v, i) => eye[i] + v)); if (p) { x.fillStyle = '#ff8a3d'; x.beginPath(); x.arc(...p, 13, 0, 7); x.fill(); x.lineWidth = 3; x.strokeStyle = '#fff'; x.stroke(); }
      }
      if (best) {
        const p = proj(best.t.d.map((v, i) => eye[i] + v));
        if (!p || p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) { // flèche vers le point le plus proche
          const v = new THREE.Vector3(...best.t.d).applyQuaternion(inv), a = Math.atan2(-v.y, v.x);
          x.save(); x.translate(W / 2 + Math.cos(a) * 90, H / 2 + Math.sin(a) * 90); x.rotate(a); x.fillStyle = '#ff8a3d'; x.beginPath(); x.moveTo(26, 0); x.lineTo(-12, 18); x.lineTo(-12, -18); x.fill(); x.restore();
        }
        if (best.a < 5.5 * DEG && S.speed < 0.22 && !S.busy) { S.hold += dt; ring = S.hold / 0.45; if (S.hold > 0.45) { S.hold = 0; run(() => shoot(best.t)); } } else S.hold = 0;
        const left = S.targets.filter((t) => !t.done).length;
        help.textContent = best.a < 5.5 * DEG && S.speed >= 0.22 ? 'Ne bougez plus…' : `Amenez le viseur sur un point orange. ${S.targets.length - left}/${S.targets.length} photos.`;
      }
    }
    x.strokeStyle = '#fff'; x.lineWidth = 2.5; x.beginPath(); x.arc(W / 2, H / 2, 24, 0, 7); x.moveTo(W / 2 - 9, H / 2); x.lineTo(W / 2 + 9, H / 2); x.moveTo(W / 2, H / 2 - 9); x.lineTo(W / 2, H / 2 + 9); x.stroke();
    if (ring) { x.strokeStyle = '#ff8a3d'; x.lineWidth = 6; x.beginPath(); x.arc(W / 2, H / 2, 31, -Math.PI / 2, -Math.PI / 2 + Math.min(1, ring) * 6.283); x.stroke(); }
    if (aimed || hint) {
      const a = !hint && S.step === 'corners' && S.corners.at(-1), t = hint ?? (a ? `mur ${meters(G.dist(a, aimed))}` : `à ${meters(Math.hypot(...aimed))}`);
      x.font = '700 18px system-ui'; x.textAlign = 'center'; x.fillStyle = '#0b1a2bd0'; const w = x.measureText(t).width + 20; x.fillRect(W / 2 - w / 2, H / 2 + 40, w, 30); x.fillStyle = '#fff'; x.fillText(t, W / 2, H / 2 + 61);
    }
    drawMap(now, aimed);
  };
  function drawMap(now, aimed) {
    m.clearRect(0, 0, 220, 220);
    const F = floor(), P = [...F, ...(S.step === 'corners' && aimed ? [toRoom(aimed)] : []), ...(known ? [] : [[0, 0]])];
    if (P.length < 2) return;
    const xs = P.map((p) => p[0]), zs = P.map((p) => p[1]), a = Math.min(...xs), b = Math.min(...zs), k = 180 / Math.max(1, Math.max(...xs) - a, Math.max(...zs) - b), at = (p) => [20 + (p[0] - a) * k, 20 + (p[1] - b) * k];
    m.strokeStyle = '#fff'; m.lineWidth = 4; m.beginPath(); F.forEach((p, i) => (i ? m.lineTo(...at(p)) : m.moveTo(...at(p)))); if (S.step !== 'corners' && S.step !== 'height') m.closePath(); m.stroke();
    const dot = (p, c, r = 8) => { m.fillStyle = c; m.beginPath(); m.arc(...at(p), r, 0, 7); m.fill(); };
    if (S.step === 'photos' || S.step === 'align') S.stations.concat(S.stations.length ? [] : G.suggestStations(F)).forEach((p) => dot(p, '#5db7ff', 7));
    if (S.step === 'align') { if (Math.floor(now / 350) % 2) dot(F[S.want], '#ff8a3d', 13); } else {
      const d = turned(dir()), o = [S.T.x, S.T.z], c = at(o); dot(o, '#ff8a3d'); m.strokeStyle = '#ff8a3d'; m.beginPath(); m.moveTo(...c); m.lineTo(c[0] + d[0] * 26, c[1] + d[2] * 26); m.stroke();
    }
  }
  S.height = known?.height ?? 2.5; S.slopes = known?.slopes ?? [];
  go(room ? 'align' : 'corners');
  requestAnimationFrame(loop);
  return done;
}
