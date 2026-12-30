import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

const cfg = loadConfig();
if (cfg.production && !/^https:\/\//.test(cfg.publicOrigin)) {
  console.error('PUBLIC_ORIGIN doit être défini en production (ex. https://visite.exemple.fr)');
  process.exit(1);
}
const apps = [];
/** Démarre un serveur ; hors production, passe au port suivant si celui-ci est occupé. */
async function start(port, movable, options) {
  for (let p = port; ; p++) {
    const app = await buildApp(cfg, options);
    try { await app.listen({ host: cfg.host, port: p }); apps.push(app); return p; } catch (e) {
      await app.close();
      if (e.code !== 'EADDRINUSE') throw e;
      if (!movable || p >= port + 20) { console.error(`Le port ${p} est déjà utilisé par un autre programme.`); process.exit(1); }
      console.log(`Port ${p} occupé, essai du suivant.`);
    }
  }
}
cfg.port = await start(cfg.port, !cfg.production && !cfg.fixedPort);

const addresses = Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
if (!cfg.production) {
  // Test local : la VR et la caméra exigent HTTPS dès qu'on n'est plus sur « localhost ».
  const dir = path.join(cfg.dataDir, 'dev-cert'), key = path.join(dir, 'key.pem'), crt = path.join(dir, 'cert.pem');
  if (!fs.existsSync(crt) || fs.statSync(crt).mtimeMs < Date.now() - 300 * 864e5) {
    const { generate } = await import('selfsigned');
    const c = await generate([{ name: 'commonName', value: 'HouseModeler (test local)' }], {
      keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(Date.now() + 365 * 864e5),
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...addresses.map((ip) => ({ type: 7, ip }))] }],
    });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(key, c.private, { mode: 0o600 });
    fs.writeFileSync(crt, c.cert);
  }
  cfg.httpsPort = await start(cfg.httpsPort, !process.env.HTTPS_PORT, { https: { key: fs.readFileSync(key), cert: fs.readFileSync(crt) } });
  console.log(`\n  HouseModeler est prêt.\n\n  Sur ce PC              http://localhost:${cfg.port}`);
  for (const a of addresses) console.log(`  Application Android    http://${a}:${cfg.port}\n  Casque VR / iPhone     https://${a}:${cfg.httpsPort}  (certificat de test : accepter l'avertissement)`);
  console.log('\n  Pour arrêter : Ctrl+C dans cette fenêtre.\n');
} else console.log(`HouseModeler écoute sur le port ${cfg.port} pour ${cfg.publicOrigin}`);

for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await Promise.all(apps.map((a) => a.close())); process.exit(0); });
