import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, TERMS_VERSION } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { cleanJpeg } from '../server/security.js';
import { emptyProject, newId } from '../shared/model.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-')), PW = 'une phrase de passe 42';
let app, n = 0;
before(async () => { app = await buildApp(loadConfig({ dataDir: dir, webDir: path.join(dir, 'none'), log: false, production: false, publicOrigin: '', quotaBytes: 4000 })); });
after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (method, url, { token, body, headers, ...o } = {}) => app.inject({
  method, url, payload: body, remoteAddress: o.ip ?? `10.0.${n >> 8}.${n++ & 255}`,
  headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
});
const signup = async (email) => (await call('POST', '/api/auth/register', { body: { email, password: PW, terms: TERMS_VERSION }, headers: { 'x-client': 'app' } })).json().token;

// JPEG minimal structurellement valide, avec EXIF, commentaire et données cachées après la fin.
const seg = (m, data) => Buffer.concat([Buffer.from([0xff, m, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
const jpeg = (extra = []) => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0aaaaaaa')), ...extra, seg(0xdb, Buffer.alloc(65)), seg(0xc0, Buffer.alloc(15)), seg(0xda, Buffer.alloc(10)), Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd9])]);

test('nettoyage JPEG : GPS et données cachées retirés', () => {
  const dirty = Buffer.concat([jpeg([seg(0xe1, Buffer.from('Exif\0\0GPS-SECRET')), seg(0xfe, Buffer.from('commentaire'))]), Buffer.from('CACHE')]);
  const c = cleanJpeg(dirty).toString('latin1');
  assert.ok(!/SECRET|commentaire|CACHE/.test(c));
  assert.deepEqual(cleanJpeg(jpeg()), jpeg());
  for (const b of [Buffer.from('<svg onload=alert(1)>'.repeat(20)), jpeg().subarray(0, 104), Buffer.alloc(300, 0xff)]) assert.throws(() => cleanJpeg(b), /invalide/);
});

test('inscription : consentement, mot de passe et doublon', async () => {
  const reg = (body) => call('POST', '/api/auth/register', { body });
  assert.equal((await reg({ email: 'a@ex.fr', password: PW })).statusCode, 400);
  assert.equal((await reg({ email: 'a@ex.fr', password: 'court', terms: TERMS_VERSION })).statusCode, 400);
  assert.equal((await reg({ email: 'pas-un-email', password: PW, terms: TERMS_VERSION })).statusCode, 400);
  const ok = await reg({ email: 'A@ex.fr', password: PW, terms: TERMS_VERSION });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().token, undefined, 'le navigateur ne voit jamais le jeton');
  assert.match(ok.headers['set-cookie'], /HttpOnly.*SameSite=Strict/i);
  assert.equal((await reg({ email: 'a@ex.fr', password: PW, terms: TERMS_VERSION })).statusCode, 409);
});

test('isolation : un compte ne voit ni ne modifie les projets d’un autre', async () => {
  const [a, b] = [await signup('alice@ex.fr'), await signup('bob@ex.fr')], id = newId(), url = `/api/projects/${id}`, fid = newId();
  assert.equal((await call('GET', '/api/projects')).statusCode, 401);
  assert.equal((await call('PUT', url, { token: a, body: { rev: 0, doc: emptyProject('Chez Alice') } })).json().rev, 1);
  assert.equal((await call('PUT', url, { token: a, body: { rev: 0, doc: emptyProject('x') } })).statusCode, 409);
  const file = { token: a, body: jpeg(), headers: { 'content-type': 'image/jpeg' } };
  assert.equal((await call('PUT', `${url}/files/${fid}`, file)).statusCode, 200);
  assert.equal((await call('GET', `${url}/files/${fid}`, { token: a })).statusCode, 200);
  for (const [m, u, body] of [['GET', url], ['DELETE', url], ['PUT', url, { rev: 1, doc: emptyProject('volé') }], ['GET', `${url}/files`], ['GET', `${url}/files/${fid}`], ['POST', `${url}/shares`, { days: 7 }]]) {
    assert.equal((await call(m, u, { token: b, body })).statusCode, 404, `${m} ${u}`);
  }
  assert.equal((await call('PUT', `${url}/files/..%2f..%2fx`, file)).statusCode, 400);
  assert.equal((await call('PUT', `${url}/files/${newId()}`, { ...file, body: Buffer.alloc(3000) })).statusCode, 415);
  // Quota (4000 octets dans ce test)
  const depth = { token: a, body: Buffer.alloc(3000), headers: { 'content-type': 'application/octet-stream' } };
  assert.equal((await call('PUT', `${url}/files/${newId()}`, depth)).statusCode, 200);
  assert.equal((await call('PUT', `${url}/files/${newId()}`, depth)).statusCode, 413);
});

test('partage : lien limité, révocable, invisible sans jeton', async () => {
  const a = await signup('carole@ex.fr'), id = newId();
  await call('PUT', `/api/projects/${id}`, { token: a, body: { rev: 0, doc: emptyProject('Maison') } });
  const s = (await call('POST', `/api/projects/${id}/shares`, { token: a, body: { days: 7 } })).json();
  const see = (t) => call('GET', '/api/share', { headers: { 'x-share': t } });
  assert.equal((await see(s.token)).json().doc.name, 'Maison');
  assert.equal((await see('A'.repeat(43))).statusCode, 404);
  assert.equal((await see('')).statusCode, 404);
  app.db.run('UPDATE shares SET expires = 1 WHERE id = ?', s.id);
  assert.equal((await see(s.token)).statusCode, 404);
  const s2 = (await call('POST', `/api/projects/${id}/shares`, { token: a, body: { days: 7 } })).json();
  await call('DELETE', `/api/projects/${id}/shares/${s2.id}`, { token: a });
  assert.equal((await see(s2.token)).statusCode, 404);
});

test('CSRF : écriture depuis un autre site refusée', async () => {
  const a = await signup('dora@ex.fr');
  assert.equal((await call('PUT', `/api/projects/${newId()}`, { token: a, body: { rev: 0, doc: emptyProject('x') }, headers: { origin: 'https://pirate.example' } })).statusCode, 403);
});

test('force brute : blocage du compte et limite par adresse', async () => {
  await signup('eve@ex.fr');
  const login = (password, ip) => call('POST', '/api/auth/login', { body: { email: 'eve@ex.fr', password }, ip });
  const fails = await Promise.all(Array.from({ length: 10 }, () => login('mauvais'))); // simultanées : aucune ne doit échapper au compteur
  assert.ok(fails.every((r) => r.statusCode === 401));
  assert.equal((await login(PW)).statusCode, 401, 'compte bloqué même avec le bon mot de passe');
  const codes = await Promise.all(Array.from({ length: 13 }, () => call('POST', '/api/auth/login', { body: {}, ip: '10.9.9.9' })));
  assert.ok(codes.some((r) => r.statusCode === 429));
});

test('changement de mot de passe et suppression du compte', async () => {
  const a = await signup('fred@ex.fr'), id = newId();
  const other = (await call('POST', '/api/auth/login', { body: { email: 'fred@ex.fr', password: PW }, headers: { 'x-client': 'app' } })).json().token;
  assert.equal((await call('POST', '/api/me/password', { token: a, body: { password: 'faux', next: 'nouvelle phrase 99' } })).statusCode, 403);
  assert.equal((await call('POST', '/api/me/password', { token: a, body: { password: PW, next: 'nouvelle phrase 99' } })).statusCode, 200);
  assert.equal((await call('GET', '/api/me', { token: other })).statusCode, 401, 'autres sessions fermées');
  await call('PUT', `/api/projects/${id}`, { token: a, body: { rev: 0, doc: emptyProject('x') } });
  await call('PUT', `/api/projects/${id}/files/${newId()}`, { token: a, body: jpeg(), headers: { 'content-type': 'image/jpeg' } });
  assert.ok(fs.existsSync(path.join(dir, 'files', id)));
  assert.equal((await call('POST', '/api/me/delete', { token: a, body: { password: 'nouvelle phrase 99' } })).statusCode, 200);
  assert.ok(!fs.existsSync(path.join(dir, 'files', id)));
  assert.equal(app.db.get('SELECT COUNT(*) n FROM projects WHERE id = ?', id).n, 0);
  assert.equal((await call('GET', '/api/me', { token: a })).statusCode, 401);
});

test('en-têtes de sécurité', async () => {
  const r = await call('GET', '/api/config');
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['x-robots-tag'], /noindex/);
});
