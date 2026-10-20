// Mots de passe : scrypt asynchrone (ne bloque pas le serveur), paramètres stockés avec le hachage (on peut les durcir plus tard
// sans casser les anciens comptes : un mot de passe est rehaché au connexion suivante).
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const COURANT = { N: 32768, r: 8, p: 1 };   // ≈ 32 Mo et ≈ 100 ms ; l'ancien format utilisait N = 16384
const LEGACY = { N: 16384, r: 8, p: 1 };
const LONGUEUR = 32;
const MAXMEM = 256 * 1024 * 1024;
export const MDP_MIN = 10, MDP_MAX = 200;

const deriver = (pw, sel, { N, r, p }) => scryptAsync(pw, sel, LONGUEUR, { N, r, p, maxmem: MAXMEM });

export async function hacher(pw) {
  const sel = randomBytes(16);
  const h = await deriver(String(pw), sel, COURANT);
  return `scrypt$${COURANT.N}$${COURANT.r}$${COURANT.p}$${sel.toString('hex')}$${h.toString('hex')}`;
}

function lire(stocke) {
  const t = String(stocke ?? '').split('$');
  if (t[0] !== 'scrypt') return null;
  if (t.length === 3) return { ...LEGACY, sel: t[1], hash: t[2] };                                           // ancien format
  if (t.length === 6) return { N: +t[1], r: +t[2], p: +t[3], sel: t[4], hash: t[5] };
  return null;
}

// Toujours le même travail, que le compte existe ou non (le temps de réponse ne révèle pas l'existence d'un compte).
export async function verifier(pw, stocke) {
  const f = lire(stocke);
  const texte = String(pw ?? '');
  if (!f || texte.length > MDP_MAX || !Number.isInteger(f.N) || f.N > 1 << 17) { await deriver('x', Buffer.alloc(16), COURANT); return false; }
  const attendu = Buffer.from(f.hash, 'hex');
  const h = await deriver(texte, Buffer.from(f.sel, 'hex'), f);
  return attendu.length === h.length && timingSafeEqual(attendu, h);
}

export const doitEtreRehache = (stocke) => !String(stocke).startsWith(`scrypt$${COURANT.N}$${COURANT.r}$${COURANT.p}$`);

// Hachage factice (compte inconnu) calculé au démarrage : même coût qu'un vrai hachage.
export const HASH_FACTICE = await hacher(randomBytes(12).toString('hex'));

export function verifierRegle(pw) {
  const s = String(pw ?? '');
  if (s.length < MDP_MIN) return `Mot de passe : ${MDP_MIN} caractères minimum.`;
  if (s.length > MDP_MAX) return `Mot de passe : ${MDP_MAX} caractères maximum.`;
  return null;
}
