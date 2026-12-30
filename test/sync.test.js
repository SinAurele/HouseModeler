// Synchronisation : deux « téléphones » simulés (pont Android remplacé par une mémoire) et le vrai serveur.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, TERMS_VERSION } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { applyCapture, emptyProject, newId } from '../shared/model.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-sync-'));
let app, token, phone, B;
const makePhone = () => ({ docs: new Map(), files: new Map(), kv: new Map() });
const seg = (m, n) => Buffer.concat([Buffer.from([0xff, m, 0, n + 2]), Buffer.alloc(n)]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xdb, 65), seg(0xc0, 15), seg(0xda, 10), Buffer.from([1, 2, 0xff, 0xd9])]);

async function native(method, a) {
  const net = async (m, url, payload, type) => {
    const r = await app.inject({ method: m, url, payload, headers: { authorization: `Bearer ${token}`, 'x-client': 'app', ...(type && { 'content-type': type }) } });
    if (r.statusCode >= 300) throw { error: r.json().error, status: r.statusCode };
    return r;
  };
  const key = `${a.pid}/${a.fid}`;
  switch (method) {
    case 'request': return (await net(a.method, a.path, a.body ?? undefined, a.body && 'application/json')).json();
    case 'list': return [...phone.docs].map(([id, d]) => ({ id, name: d.name, rooms: d.rooms.length, updatedAt: d.updatedAt }));
    case 'get': if (!phone.docs.has(a.id)) throw { error: 'Projet introuvable' }; return structuredClone(phone.docs.get(a.id));
    case 'save': phone.docs.set(a.id, JSON.parse(a.doc)); return {};
    case 'hasFiles': return a.ids.filter((f) => phone.files.has(`${a.pid}/${f}`));
    case 'upload': await net('PUT', `/api/projects/${a.pid}/files/${a.fid}`, phone.files.get(key), a.kind === 'jpeg' ? 'image/jpeg' : 'application/octet-stream'); return {};
    case 'download': phone.files.set(key, (await net('GET', `/api/projects/${a.pid}/files/${a.fid}`)).rawPayload); return {};
    default: throw { error: method };
  }
}
before(async () => {
  app = await buildApp(loadConfig({ dataDir: dir, webDir: path.join(dir, 'none'), log: false, production: false, publicOrigin: '' }));
  token = (await app.inject({ method: 'POST', url: '/api/auth/register', headers: { 'x-client': 'app' }, payload: { email: 'sync@ex.fr', password: 'une phrase de passe 42', terms: TERMS_VERSION } })).json().token;
  globalThis.window = globalThis;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => phone.kv.get(k) ?? null, setItem: (k, v) => phone.kv.set(k, v), removeItem: (k) => phone.kv.delete(k) } });
  globalThis.HMNative = { call: (id, m, json) => native(m, JSON.parse(json)).then((v) => window.__native(id, true, v), (e) => window.__native(id, false, e.error ? e : { error: String(e) })) };
  B = await import('../web/src/backend.js');
});
after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const addRoom = (doc, pid, name) => {
  const f = { id: newId(), w: 100, h: 100, fx: 80, fy: 80, cx: 50, cy: 50, p: [2, 1.5, 1.5], q: [0, 0, 0, 1] }, d = { ...f, id: newId() };
  phone.files.set(`${pid}/${f.id}`, jpeg); phone.files.set(`${pid}/${d.id}`, Buffer.alloc(200));
  return applyCapture(doc, { method: 'arcore', setId: newId(), at: 1, replace: false, rooms: [{ name, floor: [[0, 0], [4, 0], [4, 3], [0, 3]], height: 2.5, openings: [], photos: [f], depths: [d] }] }).project;
};
const names = (p, id) => p.docs.get(id).rooms.map((r) => r.name).sort();
const wait = () => new Promise((r) => setTimeout(r, 5));

test('deux téléphones modifiés chacun de leur côté convergent sans perte', async () => {
  const one = makePhone(), two = makePhone(), id = newId();
  phone = one; one.docs.set(id, addRoom(emptyProject('Maison'), id, 'Salon')); await B.syncAll(() => {});
  phone = two; await B.syncAll(() => {});
  assert.deepEqual(names(two, id), ['Salon']); assert.equal(two.files.size, 2);
  await wait();
  phone = one; one.docs.set(id, addRoom(one.docs.get(id), id, 'Cuisine'));
  phone = two; two.docs.set(id, addRoom(two.docs.get(id), id, 'Bureau')); await B.syncAll(() => {});
  phone = one; await B.syncAll(() => {});
  phone = two; await B.syncAll(() => {});
  for (const p of [one, two]) { assert.deepEqual(names(p, id), ['Bureau', 'Cuisine', 'Salon']); assert.equal(p.files.size, 6); }
  // Pièce supprimée sur l'un : elle ne réapparaît pas depuis l'autre.
  await wait();
  const d = one.docs.get(id), gone = d.rooms.find((r) => r.name === 'Bureau');
  phone = one; one.docs.set(id, { ...d, updatedAt: Date.now(), rooms: d.rooms.filter((r) => r !== gone), deletedRooms: [gone.id] }); await B.syncAll(() => {});
  phone = two; await B.syncAll(() => {});
  assert.deepEqual(names(two, id), ['Cuisine', 'Salon']);
});

test('projet supprimé en ligne : conservé sur le téléphone, sans être renvoyé', async () => {
  const id = newId(); phone = makePhone(); phone.docs.set(id, addRoom(emptyProject('Grange'), id, 'A')); await B.syncAll(() => {});
  await B.native.request('DELETE', `/api/projects/${id}`);
  await B.syncAll(() => {}); await B.syncAll(() => {});
  assert.ok(phone.docs.has(id));
  assert.ok(!(await B.native.request('GET', '/api/projects')).some((p) => p.id === id));
  await B.syncProject(id, false); // renvoi demandé explicitement
  assert.ok((await B.native.request('GET', '/api/projects')).some((p) => p.id === id));
});
