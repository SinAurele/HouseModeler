// Met à jour le site avec la dernière version publiée sur GitHub : npm run update
// Seules les versions étiquetées (vX.Y.Z), validées par les tests, sont installées. Les données sont sauvegardées avant.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const stop = (m) => { console.error(`\n  ${m}\n`); process.exit(1); };
const has = (rev) => { try { git('merge-base', '--is-ancestor', rev, 'HEAD'); return true; } catch { return false; } };

try { git('rev-parse', '--git-dir'); } catch { stop('Ce dossier ne vient pas de git. Récupérez le projet avec : git clone https://github.com/SinAurele/HouseModeler'); }
if (git('status', '--porcelain', '--untracked-files=no')) stop('Des fichiers du projet ont été modifiés sur ce PC : mise à jour annulée pour ne rien écraser.');
try { git('fetch', '--quiet', '--tags', 'origin'); } catch { stop('GitHub est injoignable. Vérifiez la connexion.'); }
const last = git('tag', '--list', 'v*', '--sort=-v:refname').split('\n')[0];
if (!last) stop('Aucune version publiée.');
if (has(last)) { console.log(`\n  Déjà à jour (${last}).\n`); process.exit(0); }

if (fs.existsSync('data/housemodeler.db')) execFileSync(process.execPath, ['server/admin.js', 'backup', 'data/backups'], { stdio: 'inherit' });
try { git('merge', '--ff-only', last); } catch { stop(`Cette copie contient des changements absents de ${last} : mise à jour annulée, rien n’a été modifié.`); }
execSync('npm ci --no-audit --no-fund', { stdio: 'inherit' });
console.log(`\n  Version ${last} installée. Arrêtez le site s’il tourne (Ctrl+C), puis relancez : npm start\n`);
