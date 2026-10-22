import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createService } from '../src/service.js';
import { creerComptes, importer } from '../src/seed.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);

test("historique : la recherche trouve les opérations par nom de prestataire, référence, commentaire ou numéro", async () => {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A, B, C
  const svc = createService(db);
  const admin = await db.get("SELECT * FROM users WHERE email='admin@local.test'");
  const a = (await db.get("SELECT id FROM prestataires WHERE nom='PRESTA A'")).id, b = (await db.get("SELECT id FROM prestataires WHERE nom='PRESTA B'")).id;
  const op = (await svc.implantation(admin, { prestataire_id: a, quantite: 3, commentaire: 'chantier nord', cle: 'recherche-a-1' })).op_id;
  await svc.implantation(admin, { prestataire_id: b, quantite: 4, commentaire: 'chantier sud', cle: 'recherche-b-1' });

  const noms = async (q) => [...new Set((await svc.history({ q })).flatMap((o) => o.lignes.map((l) => l.prestataire)))].sort();
  assert.deepEqual(await noms('presta a'), ['PRESTA A'], 'par nom de prestataire, sans tenir compte de la casse');
  assert.deepEqual(await noms('PRESTA'), ['PRESTA A', 'PRESTA B', 'PRESTA C'], 'recherche partielle');
  assert.deepEqual((await svc.history({ q: 'chantier sud' })).map((o) => o.lignes[0].prestataire), ['PRESTA B'], 'par commentaire');
  assert.deepEqual((await svc.history({ q: String(op) })).map((o) => o.id), [op], 'par numéro');
  assert.deepEqual(await svc.history({ q: 'prestataire-inexistant' }), []);
});
