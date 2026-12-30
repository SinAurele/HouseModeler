import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import { openDb } from './db.js';
import { hashPassword, checkPassword, dummyHash, newToken, sha, sameSecret, cleanJpeg } from './security.js';
import { validateProject, projectFiles, ID, newId } from '../shared/model.js';

export const TERMS_VERSION = '2026-12';
const DAY = 864e5;
const err = (code, msg) => Object.assign(new Error(msg), { statusCode: code });
const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,185}\.[^\s@<>"'.]{2,}$/;

export async function buildApp(cfg, serverOpts = {}) {
  const db = openDb(cfg.dataDir);
  const filesRoot = path.join(cfg.dataDir, 'files');
  const app = Fastify({
    ...serverOpts,
    trustProxy: cfg.trustProxy ? 1 : false,
    bodyLimit: 4 * 1024 * 1024,
    // Pas d'URL complète ni d'en-têtes dans les journaux : aucun jeton ni e-mail n'y figure.
    logger: cfg.log === false ? false : { level: 'warn' },
  });
  app.decorate('db', db);

  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: 3000, timeWindow: '1 minute' });
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'blob:', 'data:'],
        mediaSrc: ["'self'", 'blob:'], connectSrc: ["'self'", 'blob:'], workerSrc: ["'self'"], manifestSrc: ["'self'"],
        baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"],
      },
    },
    hsts: cfg.production ? { maxAge: 31536000 } : false,
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginEmbedderPolicy: false,
  });
  app.addHook('onSend', async (req, reply) => {
    reply.header('Permissions-Policy', 'camera=(self), gyroscope=(self), accelerometer=(self), xr-spatial-tracking=(self), geolocation=(), microphone=(), payment=(), usb=()');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    if (req.url.startsWith('/api/') && !reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
  });
  app.setErrorHandler((e, req, reply) => {
    const code = e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
    if (code === 500) req.log.error(e);
    const message = code === 500 ? 'Erreur interne' : code === 429 ? 'Trop de requêtes, patientez un instant' : code === 413 ? 'Fichier trop volumineux' : e.message;
    reply.code(code).send({ error: message, ...(e.extra ?? {}) });
  });

  // --- Sessions ---
  const secure = (req) => cfg.production || req.protocol === 'https';
  const cookieName = (req) => (secure(req) ? '__Host-hm' : 'hm');
  const cookieOpts = (req) => ({ path: '/', httpOnly: true, sameSite: 'strict', secure: secure(req) });
  const audit = (req, event, user = req.user?.id ?? null) => db.run('INSERT INTO audit VALUES(?,?,?,?)', Date.now(), user, req.ip, event);

  function openSession(req, reply, user) {
    const token = newToken(), now = Date.now(), mobile = req.headers['x-client'] === 'app';
    db.run('INSERT INTO sessions VALUES(?,?,?,?,?)', sha(token), user.id, now, now + cfg.sessionDays * DAY, mobile ? 'Application' : 'Navigateur');
    // L'application reçoit le jeton ; le navigateur un cookie inaccessible au JavaScript.
    if (mobile) return { email: user.email, token };
    reply.setCookie(cookieName(req), token, { ...cookieOpts(req), maxAge: cfg.sessionDays * 86400 });
    return { email: user.email };
  }
  async function auth(req) {
    const bearer = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    const token = bearer ?? req.cookies[cookieName(req)];
    const row = token && db.get('SELECT u.id, u.email, u.password, s.hash FROM sessions s JOIN users u ON u.id = s.user WHERE s.hash = ? AND s.expires > ?', sha(token), Date.now());
    if (!row) throw err(401, 'Connexion requise');
    req.user = row;
  }
  // Anti-CSRF : en plus de SameSite=Strict, toute écriture venant d'un navigateur doit venir de notre origine.
  app.addHook('onRequest', async (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    const allowed = cfg.publicOrigin || `${req.protocol}://${req.headers.host}`;
    if (origin && origin !== allowed) throw err(403, 'Origine refusée');
    if (!origin && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw err(403, 'Origine refusée');
  });

  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const creds = (b) => {
    const email = String(b?.email ?? '').trim().toLowerCase(), password = b?.password;
    if (!EMAIL.test(email)) throw err(400, 'Adresse e-mail invalide');
    if (typeof password !== 'string' || password.length > 200) throw err(400, 'Mot de passe invalide');
    return { email, password };
  };
  const strong = (password, email) => {
    if (typeof password !== 'string' || password.length < 12 || password.length > 200) throw err(400, 'Le mot de passe doit contenir au moins 12 caractères');
    if (new Set(password).size < 5 || password.toLowerCase().includes(email.split('@')[0]) && email.split('@')[0].length > 3) throw err(400, 'Mot de passe trop facile à deviner');
  };

  app.get('/healthz', { config: { rateLimit: false } }, async () => { db.get('SELECT 1'); return { ok: true }; });
  app.get('/api/config', async () => ({ signup: cfg.allowSignup, signupCode: !!cfg.signupCode, terms: TERMS_VERSION, legal: cfg.legal }));

  app.post('/api/auth/register', strict, async (req, reply) => {
    if (!cfg.allowSignup) throw err(403, 'Les inscriptions sont fermées sur ce serveur');
    if (cfg.signupCode && !sameSecret(String(req.body?.code ?? ''), cfg.signupCode)) throw err(403, 'Code d’invitation incorrect');
    const { email, password } = creds(req.body);
    strong(password, email);
    if (req.body.terms !== TERMS_VERSION) throw err(400, 'Vous devez accepter les conditions d’utilisation');
    const hash = await hashPassword(password), now = Date.now();
    if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw err(409, 'Un compte existe déjà avec cette adresse');
    const { lastInsertRowid } = db.run('INSERT INTO users(email,password,created,terms_version,terms_at) VALUES(?,?,?,?,?)', email, hash, now, TERMS_VERSION, now);
    const id = Number(lastInsertRowid);
    audit(req, 'register', id);
    return openSession(req, reply, { id, email });
  });
  app.post('/api/auth/login', strict, async (req, reply) => {
    const { email, password } = creds(req.body);
    const u = db.get('SELECT * FROM users WHERE email = ?', email), now = Date.now();
    const locked = u && u.locked_until > now;
    const ok = await checkPassword(password, u && !locked ? u.password : dummyHash);
    if (!u || locked || !ok) {
      if (u && !locked) {
        // Incrément fait par la base : des tentatives simultanées comptent toutes.
        db.run('UPDATE users SET fails = fails + 1, locked_until = CASE WHEN (fails + 1) % 10 = 0 THEN ? ELSE locked_until END WHERE id = ?', now + 15 * 60e3, u.id);
      }
      audit(req, 'login-failed', u?.id ?? null);
      throw err(401, 'E-mail ou mot de passe incorrect (après 10 échecs, le compte est bloqué 15 minutes)');
    }
    db.run('UPDATE users SET fails = 0, locked_until = 0 WHERE id = ?', u.id);
    audit(req, 'login', u.id);
    return openSession(req, reply, u);
  });

  app.register(async (api) => {
    api.addHook('onRequest', auth);
    api.addContentTypeParser(['image/jpeg', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: cfg.maxFileBytes }, (req, body, done) => done(null, body));

    const used = (user) => db.get('SELECT COALESCE(SUM(f.size),0) s FROM files f JOIN projects p ON p.id = f.project WHERE p.owner = ?', user).s;
    const reauth = async (req) => {
      if (typeof req.body?.password !== 'string' || !(await checkPassword(req.body.password.slice(0, 200), req.user.password))) throw err(403, 'Mot de passe incorrect');
    };
    // Un projet d'autrui et un projet inexistant donnent la même réponse.
    const own = (req) => {
      const p = ID.test(req.params.id) && db.get('SELECT * FROM projects WHERE id = ? AND owner = ?', req.params.id, req.user.id);
      return p || (() => { throw err(404, 'Projet introuvable'); })();
    };

    api.post('/api/auth/logout', async (req, reply) => {
      db.run('DELETE FROM sessions WHERE hash = ?', req.user.hash);
      reply.clearCookie(cookieName(req), cookieOpts(req));
      return {};
    });
    api.get('/api/me', async (req) => ({ email: req.user.email, used: used(req.user.id), quota: cfg.quotaBytes, sessions: db.get('SELECT COUNT(*) n FROM sessions WHERE user = ?', req.user.id).n }));
    api.post('/api/me/password', strict, async (req) => {
      await reauth(req);
      strong(req.body.next, req.user.email);
      db.run('UPDATE users SET password = ? WHERE id = ?', await hashPassword(req.body.next), req.user.id);
      db.run('DELETE FROM sessions WHERE user = ? AND hash <> ?', req.user.id, req.user.hash);
      audit(req, 'password-changed');
      return {};
    });
    api.post('/api/me/logout-others', async (req) => { db.run('DELETE FROM sessions WHERE user = ? AND hash <> ?', req.user.id, req.user.hash); return {}; });
    // Droit d'accès (RGPD art. 15) : données liées au compte ; les projets s'exportent en ZIP depuis le site.
    api.get('/api/me/export', async (req) => ({
      account: db.get('SELECT email, created, terms_version, terms_at FROM users WHERE id = ?', req.user.id),
      sessions: db.all('SELECT label, created, expires FROM sessions WHERE user = ?', req.user.id),
      connections: db.all('SELECT at, ip, event FROM audit WHERE user = ? ORDER BY at', req.user.id),
      projects: db.all('SELECT id, name, updated FROM projects WHERE owner = ?', req.user.id),
    }));
    // Droit à l'effacement (art. 17) : suppression immédiate des projets, fichiers et liens.
    api.post('/api/me/delete', strict, async (req, reply) => {
      await reauth(req);
      const ids = db.all('SELECT id FROM projects WHERE owner = ?', req.user.id);
      audit(req, 'account-deleted');
      db.run('DELETE FROM users WHERE id = ?', req.user.id);
      await Promise.all(ids.map((p) => fsp.rm(path.join(filesRoot, p.id), { recursive: true, force: true })));
      reply.clearCookie(cookieName(req), cookieOpts(req));
      return {};
    });

    api.get('/api/projects', async (req) => db.all('SELECT id, name, rev, updated, json_array_length(doc, \'$.rooms\') rooms FROM projects WHERE owner = ? ORDER BY updated DESC', req.user.id));
    api.get('/api/projects/:id', async (req) => { const p = own(req); return { id: p.id, rev: p.rev, doc: JSON.parse(p.doc) }; });
    api.put('/api/projects/:id', async (req) => {
      const { id } = req.params, now = Date.now();
      if (!ID.test(id)) throw err(400, 'Identifiant invalide');
      const doc = validateProject(req.body?.doc), json = JSON.stringify(doc);
      const p = db.get('SELECT owner, rev FROM projects WHERE id = ?', id);
      if (p && p.owner !== req.user.id) throw err(404, 'Projet introuvable');
      if ((p?.rev ?? 0) !== req.body.rev) throw Object.assign(err(409, 'Le projet a été modifié ailleurs'), { extra: { rev: p?.rev ?? 0 } });
      if (!p) {
        if (db.get('SELECT COUNT(*) n FROM projects WHERE owner = ?', req.user.id).n >= 500) throw err(413, 'Trop de projets');
        db.run('INSERT INTO projects VALUES(?,?,?,?,1,?)', id, req.user.id, doc.name, json, now);
        return { rev: 1 };
      }
      db.run('UPDATE projects SET name = ?, doc = ?, rev = rev + 1, updated = ? WHERE id = ?', doc.name, json, now, id);
      // Ménage : fichiers qui ne servent plus (délai de grâce pour les envois en cours).
      const keep = new Set(projectFiles(doc).map((f) => f.id));
      for (const f of db.all('SELECT id, created FROM files WHERE project = ?', id)) {
        if (keep.has(f.id) || f.created > now - DAY) continue;
        db.run('DELETE FROM files WHERE project = ? AND id = ?', id, f.id);
        await fsp.rm(path.join(filesRoot, id, f.id), { force: true });
      }
      return { rev: p.rev + 1 };
    });
    api.delete('/api/projects/:id', async (req) => {
      const p = own(req);
      db.run('DELETE FROM projects WHERE id = ?', p.id);
      await fsp.rm(path.join(filesRoot, p.id), { recursive: true, force: true });
      return {};
    });

    api.get('/api/projects/:id/files', async (req) => db.all('SELECT id FROM files WHERE project = ?', own(req).id).map((f) => f.id));
    api.put('/api/projects/:id/files/:fid', async (req) => {
      const p = own(req), { fid } = req.params;
      if (!ID.test(fid)) throw err(400, 'Identifiant invalide');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw err(400, 'Fichier vide');
      if (db.get('SELECT 1 FROM files WHERE project = ? AND id = ?', p.id, fid)) return { ok: true }; // fichiers immuables
      const jpeg = req.headers['content-type'].startsWith('image/jpeg');
      const data = jpeg ? cleanJpeg(req.body) : req.body;
      if (!jpeg && (data.length % 2 || data.length > 640 * 480 * 2)) throw err(415, 'Carte de profondeur invalide');
      if (used(req.user.id) + data.length > cfg.quotaBytes) throw err(413, 'Espace de stockage épuisé');
      const dir = path.join(filesRoot, p.id), tmp = path.join(dir, `${fid}.${newId()}.tmp`);
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await fsp.writeFile(tmp, data, { mode: 0o600 });
      await fsp.rename(tmp, path.join(dir, fid));
      try {
        db.run('INSERT OR IGNORE INTO files VALUES(?,?,?,?,?)', p.id, fid, jpeg ? 'jpeg' : 'depth', data.length, Date.now());
      } catch (e) { // projet supprimé pendant l'envoi
        await fsp.rm(dir, { recursive: true, force: true });
        throw err(404, 'Projet introuvable');
      }
      return { ok: true };
    });
    api.get('/api/projects/:id/files/:fid', async (req, reply) => sendFile(reply, own(req).id, req.params.fid));

    api.get('/api/projects/:id/shares', async (req) => db.all('SELECT id, created, expires FROM shares WHERE project = ? AND expires > ? ORDER BY created DESC', own(req).id, Date.now()));
    api.post('/api/projects/:id/shares', async (req) => {
      const p = own(req), days = Number(req.body?.days);
      if (!(days >= 1 && days <= 365)) throw err(400, 'Durée invalide');
      if (db.get('SELECT COUNT(*) n FROM shares WHERE project = ?', p.id).n >= 50) throw err(400, 'Trop de liens pour ce projet');
      const token = newToken(), id = newId(), now = Date.now();
      db.run('INSERT INTO shares VALUES(?,?,?,?,?)', id, sha(token), p.id, now, now + days * DAY);
      audit(req, 'share-created');
      return { id, token, expires: now + days * DAY };
    });
    api.delete('/api/projects/:id/shares/:sid', async (req) => { db.run('DELETE FROM shares WHERE id = ? AND project = ?', String(req.params.sid), own(req).id); return {}; });
  });

  function sendFile(reply, project, fid) {
    const f = ID.test(fid) && db.get('SELECT kind, size FROM files WHERE project = ? AND id = ?', project, fid);
    if (!f) throw err(404, 'Fichier introuvable');
    return reply.headers({
      'Content-Type': f.kind === 'jpeg' ? 'image/jpeg' : 'application/octet-stream', 'Content-Length': f.size,
      'Cache-Control': 'private, max-age=86400, immutable', Vary: 'Cookie, X-Share, Authorization',
    }).send(fs.createReadStream(path.join(filesRoot, project, fid)));
  }
  // Visite partagée : le jeton passe dans un en-tête, jamais dans l'URL reçue par le serveur.
  const shared = (req) => {
    const t = String(req.headers['x-share'] ?? '');
    const s = /^[\w-]{43}$/.test(t) && db.get('SELECT p.id, p.doc FROM shares s JOIN projects p ON p.id = s.project WHERE s.hash = ? AND s.expires > ?', sha(t), Date.now());
    return s || (() => { throw err(404, 'Ce lien de visite n’existe pas ou a expiré'); })();
  };
  app.get('/api/share', async (req) => ({ doc: JSON.parse(shared(req).doc) }));
  app.get('/api/share/files/:fid', async (req, reply) => sendFile(reply, shared(req).id, req.params.fid));

  if (fs.existsSync(cfg.webDir)) {
    await app.register(serveStatic, {
      root: cfg.webDir, cacheControl: false,
      setHeaders: (res, file) => res.setHeader?.('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  }
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: 'Introuvable' }));

  db.purge();
  const timer = setInterval(() => db.purge(), 6 * 3600e3);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); db.close(); });
  return app;
}
