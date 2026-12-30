// Administration en ligne de commande :
//   node server/admin.js users | reset-password <email> | delete-user <email> | backup <dossier>
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { hashPassword, newToken } from './security.js';

const cfg = loadConfig(), db = openDb(cfg.dataDir), [cmd, arg] = process.argv.slice(2);
const user = () => db.get('SELECT * FROM users WHERE email = ?', String(arg).toLowerCase()) ?? (() => { console.error('Compte introuvable'); process.exit(1); })();
if (cmd === 'users') {
  console.table(db.all('SELECT u.email, date(u.created/1000,\'unixepoch\') cree, COUNT(DISTINCT p.id) projets, COALESCE(SUM(f.size),0)/1048576 Mo FROM users u LEFT JOIN projects p ON p.owner = u.id LEFT JOIN files f ON f.project = p.id GROUP BY u.id'));
} else if (cmd === 'reset-password') {
  const u = user(), pw = newToken().slice(0, 16);
  db.run('UPDATE users SET password = ?, fails = 0, locked_until = 0 WHERE id = ?', await hashPassword(pw), u.id);
  db.run('DELETE FROM sessions WHERE user = ?', u.id);
  console.log(`Mot de passe provisoire : ${pw}\nÀ transmettre de façon sûre ; la personne doit le changer dans « Mon compte ».`);
} else if (cmd === 'delete-user') {
  const u = user(), ids = db.all('SELECT id FROM projects WHERE owner = ?', u.id);
  db.run('DELETE FROM users WHERE id = ?', u.id);
  for (const p of ids) fs.rmSync(path.join(cfg.dataDir, 'files', p.id), { recursive: true, force: true });
  console.log('Compte et données supprimés');
} else if (cmd === 'backup' && arg) {
  const dest = path.join(path.resolve(arg), `housemodeler-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  db.backup(path.join(dest, 'housemodeler.db'));
  fs.cpSync(path.join(cfg.dataDir, 'files'), path.join(dest, 'files'), { recursive: true });
  console.log(`Sauvegarde créée : ${dest}`);
} else {
  console.log('Usage : users | reset-password <email> | delete-user <email> | backup <dossier>');
}
db.close();
