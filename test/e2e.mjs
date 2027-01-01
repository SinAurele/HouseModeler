// Test de bout en bout dans un vrai navigateur : compte, démo, plan, visite, mesure, VR simulée, partage, capture par capteurs.
//   node test/e2e.mjs        (CHROME=chemin pour choisir le navigateur)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { buildApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';

const exe = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-e2e-')), out = path.resolve('test/output'); fs.mkdirSync(out, { recursive: true });
const app = await buildApp(loadConfig({ dataDir: dir, log: false, production: false, publicOrigin: '' }));
await app.listen({ port: 0, host: '127.0.0.1' });
const base = `http://localhost:${app.server.address().port}`, t0 = Date.now(), problems = [];
const step = (t) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s  ${t}`);
const browser = await puppeteer.launch({ executablePath: exe, headless: true, protocolTimeout: 120000, args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-gpu-blocklist'], defaultViewport: { width: 1000, height: 760 } });
const watch = (p, name) => { p.on('pageerror', (e) => problems.push(`${name}: ${e.message}`)); p.on('console', (m) => { if (['error', 'warn'].includes(m.type()) && !/401|GPU stall|GL Driver|409/.test(m.text())) problems.push(`${name}: ${m.text()}`); }); };
const byText = (p, sel, text) => p.waitForFunction((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t) && !e.disabled), { timeout: 12000 }, sel, text);
const click = async (p, text, sel = 'button') => (await byText(p, sel, text)).evaluate((e) => e.click());
const shot = (p, n) => p.screenshot({ path: path.join(out, `${n}.png`) });
const ready = (p) => p.waitForSelector('.full[data-ready]', { timeout: 45000 });
let failed = false;
try {
  const page = await browser.newPage(); watch(page, 'site');
  await page.goto(base);
  await click(page, 'Créer un compte');
  await page.type('input[type=email]', 'test@exemple.fr'); const pw = await page.$$('input[type=password]'); assert.equal(pw.length, 2, 'confirmation du mot de passe');
  await pw[0].type('une phrase de passe 42'); await pw[1].type('une phrase de passe 4');
  await page.click('input[type=checkbox]'); await click(page, 'Créer mon compte');
  assert.equal(await pw[1].evaluate((e) => e.checkValidity()), false, 'mots de passe différents refusés'); await pw[1].type('2'); await click(page, 'Créer mon compte');
  await click(page, 'Créer un projet de démonstration'); step('compte créé, démo lancée');
  await page.waitForSelector('.plan', { timeout: 45000 }); step('démo enregistrée'); await shot(page, '1-plan');
  const plan = await page.$eval('.plan', (e) => e.textContent);
  assert.match(plan, /Salon20,0 m²/); assert.match(plan, /Chambre11,2 m²/); assert.match(plan, /Combles14,4 m²/);
  const url = page.url(), id = url.split('/').pop();

  await click(page, 'Visiter en 3D'); await ready(page); step('modèle 3D construit'); await shot(page, '2-maquette');
  const model = await page.evaluate(() => window.__viewer.groups.map((g) => ({ tris: g.userData.furniture?.geometry.attributes.position.count / 3 || 0, missing: g.userData.missing })));
  assert.ok(model.every((m) => m.tris > 2000 && !m.missing), JSON.stringify(model));
  // Centre du plafond du salon, qu'aucune photo ne montre : comblé avec la couleur voisine, sans tache.
  const ceil = await page.evaluate(() => {
    const v = window.__viewer, m = v.groups[0].userData.surfaces.find((k) => k.userData.kind === 'ceiling'), { width: w, height: h } = m.userData.target, px = new Uint8Array(w * h * 4); v.renderer.readRenderTargetPixels(m.userData.target, 0, 0, w, h, px);
    let lo = 255, hi = 0; for (let y = Math.round(h * 0.25); y < h * 0.75; y++) for (let x = Math.round(w * 0.25); x < w * 0.75; x++) { const g = px[(y * w + x) * 4 + 1]; lo = Math.min(lo, g); hi = Math.max(hi, g); }
    return { lo, hi };
  });
  step(`plafond sans photo verticale : teintes de ${ceil.lo} à ${ceil.hi}`); assert.ok(ceil.hi - ceil.lo < 20 && ceil.lo > 100, JSON.stringify(ceil));
  // Poutre des combles (4 m × 20 × 20 cm, sous-face à 1,95 m) : part de sa longueur réellement reconstruite.
  const beam = await page.evaluate(() => {
    const g = window.__viewer.groups.find((k) => k.userData.room.name === 'Combles'), p = g.userData.furniture.geometry.attributes.position, seen = new Set(); let lo = 9, hi = 0;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 1.8 && Math.abs(p.getZ(i)) < 0.25) { seen.add(Math.round(p.getX(i) / 0.1)); lo = Math.min(lo, p.getY(i)); hi = Math.max(hi, p.getY(i)); }
    return { length: seen.size * 0.1, lo, hi };
  });
  step(`poutre reconstruite sur ${beam.length.toFixed(1)} m (réel 4,0 m), sous-face à ${beam.lo.toFixed(2)} m (réel 1,95 m)`);
  assert.ok(beam.length > 3.4 && Math.abs(beam.lo - 1.95) < 0.08, JSON.stringify(beam));
  await click(page, 'Visite'); await new Promise((r) => setTimeout(r, 300)); await shot(page, '3-visite');
  // Fidélité : au point de vue, l'image rendue doit ressembler à la photo d'origine.
  const err = await page.evaluate(async () => {
    const v = window.__viewer, { photoCamera } = v.constructor.tools, W = 160, out = [];
    v.renderer.setAnimationLoop(null); v.spots.visible = false;
    const read = (src, H) => { const k = document.createElement('canvas'); k.width = W; k.height = H; const x = k.getContext('2d'); x.drawImage(src, 0, 0, W, H); return x.getImageData(0, 0, W, H).data; };
    for (const [n, room] of v.rooms.entries()) for (let i = 0; i < room.photos.length; i += 3) {
      const f = room.photos[i], c = photoCamera(f), cam = v.camera.clone(), H = Math.round((W * f.h) / f.w);
      cam.matrixAutoUpdate = cam.matrixWorldAutoUpdate = false; cam.projectionMatrix.copy(c.projection); cam.projectionMatrixInverse.copy(c.projection).invert();
      cam.matrixWorld.copy(v.groups[n].matrixWorld).multiply(c.view.clone().invert()); cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      v.renderer.render(v.scene, cam);
      const a = read(v.renderer.domElement, H), b = read(await createImageBitmap(await v.getFile(f.id)), H), N = a.length * 0.75;
      let s = 0, sum = 0, sq = 0;
      for (let k = 0; k < a.length; k++) if (k % 4 < 3) { s += Math.abs(a[k] - b[k]); sum += b[k]; sq += b[k] * b[k]; }
      out.push({ diff: s / N, contrast: Math.sqrt(sq / N - (sum / N) ** 2) });
    }
    v.renderer.setAnimationLoop(() => v.frame());
    return { n: out.length, mean: out.reduce((q, o) => q + o.diff, 0) / out.length, worst: Math.max(...out.map((o) => o.diff)), contrast: Math.max(...out.map((o) => o.contrast)) };
  });
  step(`rendu comparé à ${err.n} photos : écart moyen ${err.mean.toFixed(1)}, pire ${err.worst.toFixed(1)} sur 255 (contraste ${err.contrast.toFixed(0)})`);
  assert.ok(err.contrast > 25, 'images vides : comparaison sans valeur'); assert.ok(err.mean < 10 && err.worst < 25, 'rendu infidèle');

  // Mesure : du coin (0,0) au coin (5,0) du salon, soit 5 m.
  const measured = await page.evaluate(() => {
    const v = window.__viewer; let m; const keep = v.onMeasure; v.onMeasure = (r) => { m = r ?? m; };
    v.setMeasuring(true); const g = v.groups[0], F = g.userData.room.floor, V = v.camera.position.constructor;
    for (const [x, z] of [F[0], F[1]]) v.pick({ point: g.localToWorld(new V(x + 0.05, 0.03, z + 0.04)), group: g });
    v.onMeasure = keep; return m.value;
  });
  step(`mesure : ${measured.toFixed(3)} m (réel 5 m)`); assert.ok(Math.abs(measured - 5) < 0.03);
  const glb = await page.evaluate(async () => (await window.__viewer.exportGlb()).size); assert.ok(glb > 100000); step(`export GLB : ${(glb / 1e6).toFixed(1)} Mo`);

  const share = await page.evaluate(async (pid) => (await (await fetch(`/api/projects/${pid}/shares`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"days":7}' })).json()).token, id);
  // Plafond modifiable à la main, et retour à l'état initial.
  await page.goto(url); await page.waitForSelector('.plan');
  await page.$$eval('.plan .room', (e) => { const p = e.at(-1), o = { bubbles: true, pointerId: 1 }; try { p.dispatchEvent(new PointerEvent('pointerdown', o)); } catch { /* capture du pointeur simulé */ } });
  await click(page, 'Plafond'); await page.waitForSelector('dialog .card'); await shot(page, '8-plafond');
  assert.equal(await page.$$eval('dialog .card', (e) => e.length), 2); await click(page, 'Annuler', 'dialog button');
  await page.goto('about:blank');

  // En parallèle : visite partagée en VR (casque simulé, sans compte) et capture par capteurs sur « téléphone ».
  const vr = async () => {
    const ctx = await browser.createBrowserContext(), p = await ctx.newPage(); watch(p, 'vr');
    await p.evaluateOnNewDocument(fs.readFileSync('node_modules/iwer/build/iwer.min.js', 'utf8') + ';window.__xr = new IWER.XRDevice(IWER.metaQuest3); window.__xr.installRuntime({ forceInstall: true });');
    await p.goto(`${base}/#/s/${share}`); await ready(p);
    assert.equal(await p.$$eval('button', (b) => b.filter((e) => e.title === 'Exporter en GLB').length), 0, 'visiteur en lecture seule');
    await (await byText(p, 'button', 'VR')).click();
    await p.waitForFunction(() => window.__viewer.renderer.xr.isPresenting && !window.__viewer.pendingRoom, { timeout: 15000 }); await new Promise((r) => setTimeout(r, 1200));
    const a = await p.evaluate(() => { const v = window.__viewer, V = v.rig.position.constructor, h = new V().setFromMatrixPosition(v.camera.matrixWorld); return { floor: v.floorAt(h), y: h.y, x: h.x, z: h.z, rig: v.rig.position.toArray() }; });
    assert.equal(a.floor, 0, `le visiteur VR est dans une pièce ${JSON.stringify(a)}`); assert.ok(a.y > 1 && a.y < 2, `hauteur des yeux : ${a.y}`);
    // Bouton A : pièce suivante
    await p.evaluate(() => window.__xr.controllers.right.updateButtonValue('a-button', 1)); await new Promise((r) => setTimeout(r, 700));
    const x = await p.evaluate(() => { const v = window.__viewer; return v.rig.position.constructor.prototype.setFromMatrixPosition.call(new v.rig.position.constructor(), v.camera.matrixWorld).x; });
    assert.ok(Math.abs(x - a.x) > 2, `téléportation VR vers l’autre pièce (${a.x} → ${x})`); await shot(p, '4-vr'); step('visite partagée et VR simulée'); await ctx.close();
  };
  const phone = async () => {
    const p = await browser.newPage(); watch(p, 'capteurs'); await p.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true });
    await p.goto(url); await click(p, 'Ajouter une pièce'); await p.waitForSelector('dialog input');
    await p.type('dialog input', 'Bureau'); await click(p, 'Commencer', 'dialog button'); await byText(p, 'button', 'Marquer');
    // Téléphone simulé : on vise les coins réels d'une pièce de 4 × 3 × 2,5 m depuis (1,8 ; 1,4), à 1,58 m du sol.
    await p.evaluate(() => {
      window.look = (x, y, z) => { const n = Math.hypot(x, y, z), pitch = Math.asin(y / n), yaw = Math.atan2(-x, -z); window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: (yaw * 180) / Math.PI, beta: 90 + (pitch * 180) / Math.PI, gamma: 0 })); };
    });
    const me = [1.8, 1.58, 1.4], aim = (x, y, z) => p.evaluate((...a) => window.look(...a), x - me[0], y - me[1], z - me[2]);
    const mark = async (...a) => { await aim(...a); await new Promise((r) => setTimeout(r, 120)); await click(p, 'Marquer'); await new Promise((r) => setTimeout(r, 120)); };
    await mark(0, 0, 0); await mark(0, 2.5, 0); await mark(4, 0, 0); await mark(4, 0, 3); await mark(0, 0, 3);
    await shot(p, '5-capteurs'); await click(p, 'Terminer le tour');
    await click(p, 'Porte'); await mark(1, 0, 0); await aim(1.9, 2.05, 0); await new Promise((r) => setTimeout(r, 200)); await shot(p, '5b-ouverture'); await mark(1.9, 2.05, 0);
    await click(p, 'Passer aux photos'); await click(p, 'Retour'); // un passage trop rapide se rattrape
    await click(p, 'Fenêtre'); await mark(2.5, 1, 0); await mark(3.5, 2, 0); await click(p, 'Annuler le dernier');
    // Toit : pied à 1,2 m sur le mur x = 4, sommet à 2,5 m et 1,5 m du mur, visé sur le mur du fond.
    await click(p, 'Toit en pente'); await mark(4, 1.2, 1.5); await aim(2.5, 2.5, 3); await new Promise((r) => setTimeout(r, 200)); await shot(p, '5c-pente'); await mark(2.5, 2.5, 3); await click(p, 'Passer aux photos');
    for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2; await aim(me[0] + Math.sin(a), me[1], me[2] - Math.cos(a)); await new Promise((r) => setTimeout(r, 100)); await click(p, 'Photo ici'); await new Promise((r) => setTimeout(r, 500)); }
    await shot(p, '6-photos'); await click(p, 'Terminer'); await p.waitForSelector('.plan');
    const doc = await p.evaluate(async (pid) => (await (await fetch(`/api/projects/${pid}`)).json()).doc, id), r = doc.rooms.find((q) => q.name === 'Bureau');
    const xs = r.floor.map((q) => q[0]), zs = r.floor.map((q) => q[1]), L = [Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)];
    step(`capteurs : pièce relevée ${L.map((v) => v.toFixed(2)).join(' × ')} × ${r.height.toFixed(2)} m (réel 4 × 3 × 2,50), ${r.photos.length} photos`);
    assert.ok(Math.abs(L[0] - 4) < 0.05 && Math.abs(L[1] - 3) < 0.05 && Math.abs(r.height - 2.5) < 0.03); assert.ok(r.photos.length >= 4);
    assert.equal(r.openings.length, 1); assert.ok(Math.abs(r.openings[0].width - 0.9) < 0.05);
    const [sl] = r.slopes; assert.ok(sl && Math.abs(sl.low - 1.2) < 0.04 && Math.abs(sl.run - 1.5) < 0.05, JSON.stringify(r.slopes)); await shot(p, '7-plan-telephone'); await p.close();
  };
  // Bouton « Synchroniser » de l'application : pont Android remplacé par une mémoire, vrai serveur.
  const appSync = async () => {
    const p = await browser.newPage(); watch(p, 'synchronisation');
    await p.evaluateOnNewDocument((src) => {
      const docs = new Map(), files = new Map(), json = (r) => r.json().then((j) => { if (!r.ok) throw j; return j; });
      const on = {
        info: async () => ({ server: location.origin, email: 'test@exemple.fr', arcore: false }), takeCaptures: async () => [],
        list: async () => {
          if (!docs.size) { // projet présent seulement sur le téléphone, tiré de la démo
            const { doc } = await json(await fetch(`/api/projects/${src}`)), r = doc.rooms[0]; r.photos.splice(3); r.depths.splice(3);
            for (const f of [...r.photos, ...r.depths]) files.set(f.id, await (await fetch(`/api/projects/${src}/files/${f.id}`)).blob());
            docs.set('telephone0001', { ...doc, name: 'Téléphone', rooms: [r] });
          }
          return [...docs].map(([id, d]) => ({ id, name: d.name, rooms: d.rooms.length, updatedAt: d.updatedAt }));
        },
        get: async ({ id }) => { if (!docs.has(id)) throw { error: 'Projet introuvable' }; return structuredClone(docs.get(id)); },
        save: async ({ id, doc }) => { docs.set(id, JSON.parse(doc)); return {}; },
        request: async ({ method, path, body }) => json(await fetch(path, { method, body, headers: body ? { 'Content-Type': 'application/json' } : {} })),
        hasFiles: async ({ ids }) => ids.filter((f) => files.has(f)),
        upload: async ({ pid, fid, kind }) => json(await fetch(`/api/projects/${pid}/files/${fid}`, { method: 'PUT', body: files.get(fid), headers: { 'Content-Type': kind === 'jpeg' ? 'image/jpeg' : 'application/octet-stream' } })),
        download: async ({ pid, fid }) => { files.set(fid, await (await fetch(`/api/projects/${pid}/files/${fid}`)).blob()); return {}; },
      };
      window.HMNative = { call: (id, m, a) => on[m](JSON.parse(a)).then((v) => window.__native(id, true, v), (e) => window.__native(id, false, e.error ? e : { error: String(e) })) };
      window.__phone = docs;
    }, id);
    await p.goto(base); await byText(p, '.card strong', 'Téléphone');
    await (await p.$('button[title=Synchroniser]')).click();
    await p.waitForFunction(() => /synchronisés|Failed|Erreur|non-finite/i.test(document.querySelector('.toast')?.textContent ?? ''), { timeout: 30000 });
    assert.equal(await p.$eval('.toast', (e) => e.textContent), 'Projets synchronisés');
    const r = await p.evaluate(async () => { const d = (await (await fetch('/api/projects/telephone0001')).json()).doc, f = await (await fetch('/api/projects/telephone0001/files')).json(); return { rooms: d.rooms.length, files: f.length, here: window.__phone.size }; });
    assert.deepEqual(r, { rooms: 1, files: 6, here: 2 }); step('synchronisation depuis l’écran de l’application'); await p.close();
  };
  const res = await Promise.allSettled([vr(), phone().then(appSync)]);
  for (const r of res) if (r.status === 'rejected') throw r.reason;
  assert.deepEqual(problems, [], 'erreurs dans la console');
  step('tout est bon');
} catch (e) { failed = true; console.error(e); console.error(problems.join('\n')); for (const p of await browser.pages()) await p.screenshot({ path: path.join(out, `echec-${Math.random().toString(36).slice(2, 6)}.png`) }).catch(() => {}); } finally {
  await browser.close(); await app.close(); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
