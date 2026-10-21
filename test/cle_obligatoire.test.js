import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { creerComptes, importer } from '../src/seed.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);

async function demarre() {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8 ; Odoo 120
  const { server } = createApp(db, { modificateur: 'admin@local.test' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: 'motdepasse-admin' }) });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  // Appel brut : AUCUNE clé n'est ajoutée automatiquement ici.
  const appel = async (chemin, methode, corps) => {
    const x = await fetch(base + '/api' + chemin, { method: methode, headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(corps) });
    return { status: x.status, data: await x.json().catch(() => null) };
  };
  const nbOps = async () => (await db.get('SELECT COUNT(*) n FROM ops')).n;
  const id = async (nom) => (await db.get('SELECT id FROM prestataires WHERE nom=?', nom)).id;
  return { db, server, appel, nbOps, id };
}

test("clé d'idempotence obligatoire : toute écriture de stock sans clé valide est refusée avant d'écrire quoi que ce soit", async () => {
  const { server, appel, nbOps, id } = await demarre();
  try {
    const a = await id('PRESTA A'), b = await id('PRESTA B');
    const op = (await appel('/implantations', 'POST', { prestataire_id: a, quantite: 1, cle: 'cle-initiale-1' })).data.op_id;
    const pret = await appel('/prets', 'POST', { beneficiaire: 'S', activite: 'Derco', quantite: 5, source: 'AUTRE', cle: 'pret-initial-1' });
    const ecritures = [
      ['POST', '/ravitaillements', { prestataire_id: a, quantite: 1, source: 'EXTERNE' }],
      ['POST', '/implantations', { prestataire_id: a, quantite: 1 }],
      ['POST', '/transferts', { donneur_id: a, receveur_id: b, quantite: 1 }],
      ['POST', '/prets', { beneficiaire: 'S', activite: 'Derco', quantite: 1, source: 'AUTRE' }],
      ['POST', `/prets/${pret.data.pret_id}/retour`, { quantite: 1 }],
      ['POST', '/regularisations', { cible: 'TERRAIN', prestataire_id: a, delta: 1, motif: 'test' }],
      ['POST', '/odoo', { valeur: 100, date_releve: '2026-03-01' }],
      ['PATCH', `/operations/${op}`, { prestataire_id: a, quantite: 2, motif: 'test' }],
    ];
    const avant = await nbOps();
    for (const [methode, chemin, corps] of ecritures) {
      const sans = await appel(chemin, methode, corps);
      assert.equal(sans.status, 400, `${methode} ${chemin} sans clé`); assert.equal(sans.data.code, 'CLE_OBLIGATOIRE');
      for (const mauvaise of ['', 'abc', 'courte7', 'x'.repeat(101), 'clé avec espace', 'point;virgule', 12345678, null, ['clé-valide-1'], { a: 1 }]) {
        const r = await appel(chemin, methode, { ...corps, cle: mauvaise });
        assert.equal(r.status, 400, `${methode} ${chemin} avec la clé ${JSON.stringify(mauvaise)}`); assert.equal(r.data.code, 'CLE_OBLIGATOIRE');
      }
    }
    assert.equal(await nbOps(), avant, 'rien n\'a été écrit');
    // Avec une clé valide (un UUID par exemple), l'écriture passe
    assert.equal((await appel('/implantations', 'POST', { prestataire_id: a, quantite: 7, cle: crypto.randomUUID() })).status, 200);
    assert.equal(await nbOps(), avant + 1);
  } finally { server.close(); }
});

test("clé d'idempotence : même clé = une seule opération, y compris pour deux requêtes simultanées", async () => {
  const { server, appel, nbOps, id, db } = await demarre();
  try {
    const a = await id('PRESTA A');
    const avant = await nbOps();
    const cle = crypto.randomUUID();
    const reponses = await Promise.all(Array.from({ length: 6 }, () => appel('/implantations', 'POST', { prestataire_id: a, quantite: 10, cle })));
    assert.ok(reponses.every((r) => r.status === 200));
    assert.equal(reponses.filter((r) => !r.data.doublon).length, 1, 'une seule requête crée l\'opération');
    assert.equal(reponses.filter((r) => r.data.doublon).length, 5);
    assert.equal(new Set(reponses.map((r) => r.data.op_id)).size, 1, 'toutes renvoient la même opération');
    assert.equal(await nbOps(), avant + 1);
    assert.equal(Number((await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='TERRAIN' AND prestataire_id=?", a)).s), 50, 'déduit une seule fois : 60 - 10');
    // Même vérification pour un transfert et un prêt envoyés en double
    const b = await id('PRESTA B');
    const cleT = crypto.randomUUID(), cleP = crypto.randomUUID();
    const doubles = await Promise.all([
      ...Array.from({ length: 3 }, () => appel('/transferts', 'POST', { donneur_id: b, receveur_id: a, quantite: 7, cle: cleT })),
      ...Array.from({ length: 3 }, () => appel('/prets', 'POST', { beneficiaire: 'S', activite: 'Derco', quantite: 4, source: 'ODOO', cle: cleP })),
    ]);
    assert.ok(doubles.every((r) => r.status === 200));
    assert.equal((await db.get("SELECT COUNT(*) n FROM ops WHERE type='TRANSFERT'")).n, 1);
    assert.equal((await db.get('SELECT COUNT(*) n FROM prets')).n, 1, 'un seul prêt créé malgré trois envois');
  } finally { server.close(); }
});

test("les routes sans clé continuent de fonctionner (annulation, préférences) : elles sont déjà sans effet en double", async () => {
  const { server, appel, id } = await demarre();
  try {
    const a = await id('PRESTA A');
    const op = (await appel('/implantations', 'POST', { prestataire_id: a, quantite: 1, cle: crypto.randomUUID() })).data.op_id;
    assert.equal((await appel(`/operations/${op}/annuler`, 'POST', { motif: 'erreur' })).status, 200);
    assert.equal((await appel(`/operations/${op}/annuler`, 'POST', { motif: 'erreur' })).status, 409, 'une 2e annulation ne fait rien');
    assert.equal((await appel('/me/prefs', 'PATCH', { son: true })).status, 200);
  } finally { server.close(); }
});
