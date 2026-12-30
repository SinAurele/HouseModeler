import crypto from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(crypto.scrypt);
const N = 65536, r = 8, p = 2, maxmem = 128 * N * r * 2;

// Chaque calcul consomme 64 Mo : on en limite le nombre simultané pour protéger le serveur.
let running = 0;
const waiting = [];
async function limited(fn) {
  if (running >= 2) {
    if (waiting.length > 50) throw Object.assign(new Error('Serveur occupé, réessayez'), { statusCode: 503 });
    await new Promise((ok) => waiting.push(ok));
  }
  running++;
  try { return await fn(); } finally { running--; waiting.shift()?.(); }
}

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = await limited(() => scrypt(pw.normalize('NFKC'), salt, 32, { N, r, p, maxmem }));
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${h.toString('base64')}`;
}
export async function checkPassword(pw, stored) {
  const [, n, rr, pp, salt, hash] = stored.split('$');
  const want = Buffer.from(hash, 'base64');
  const got = await limited(() => scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length, { N: +n, r: +rr, p: +pp, maxmem: 256 * n * rr }));
  return crypto.timingSafeEqual(got, want);
}
export const dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
export const sameSecret = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

/**
 * Vérifie la structure d'un JPEG et en retire toutes les métadonnées (EXIF, GPS, commentaires, vignettes).
 * Le serveur ne décode jamais les images : sa surface d'attaque reste minimale.
 */
export function cleanJpeg(buf) {
  const bad = () => { throw Object.assign(new Error('Image JPEG invalide'), { statusCode: 415 }); };
  if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) bad();
  const out = [buf.subarray(0, 2)];
  let i = 2, frame = false;
  for (;;) {
    if (i + 4 > buf.length || buf[i] !== 0xff) bad();
    const m = buf[i + 1];
    if (m === 0xff) { i++; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) bad();
    if (m >= 0xc0 && m <= 0xc2) frame = true;
    // APP0 (JFIF) et APP14 (Adobe, espace de couleur) sont utiles au décodage ; le reste est retiré.
    if (!((m >= 0xe1 && m <= 0xef && m !== 0xee) || m === 0xfe)) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
    if (m === 0xda) break;
  }
  if (!frame) bad();
  // Données d'image jusqu'au marqueur de fin ; tout ce qui suit (images annexes, données cachées) est retiré.
  let end = i;
  for (;;) {
    end = buf.indexOf(0xff, end);
    if (end < 0 || end + 1 >= buf.length) bad();
    if (buf[end + 1] === 0xd9) break;
    if (buf[end + 1] === 0xe1 || buf[end + 1] === 0xfe) bad();
    end += 2;
  }
  out.push(buf.subarray(i, end + 2));
  return Buffer.concat(out);
}
