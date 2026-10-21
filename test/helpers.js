import '../src/env.js';
import { openDb } from '../src/db.js';

// Une seule base par fichier de test, remise à zéro avant chaque test.
// Par défaut : PostgreSQL embarqué (PGlite, en mémoire). Avec « npm run test:pg » : un vrai serveur PostgreSQL (DATABASE_URL_TEST).
// Garde-fous : la base de test doit avoir « test » dans son nom et ne jamais être la base de production, car les tests la vident.
export const urlTest = () => (process.env.TEST_PG === '1' ? process.env.DATABASE_URL_TEST : undefined);
export const enPostgresReel = () => !!urlTest() && !/^(memory:|pglite:)/.test(urlTest());

function verifier(url) {
  if (url === process.env.DATABASE_URL) throw new Error('DATABASE_URL_TEST ne doit pas être la base de production.');
  if (!/^(memory:|pglite:)/.test(url) && !/test/i.test(new URL(url).pathname)) throw new Error('Par sécurité, le nom de la base de test doit contenir « test » (les tests vident cette base).');
}

let partage = null;
export async function baseVide() {
  const url = urlTest();
  if (url) verifier(url);
  partage ??= await openDb(url || 'memory:');
  await partage.vider();
  return partage;
}
export async function fermerBase() { if (partage) { await partage.close(); partage = null; } }

// Les écritures de stock exigent une clé d'idempotence : les aides d'appel des tests en ajoutent une unique quand le test n'en fournit pas.
// (Les tests qui vérifient l'idempotence ou le refus sans clé passent leur propre clé ou appellent l'API directement.)
let compteurCle = 0;
export const avecCle = (corps) => (corps && typeof corps === 'object' && !Array.isArray(corps) && corps.cle === undefined ? { ...corps, cle: `test-cle-${process.pid}-${++compteurCle}` } : corps);
