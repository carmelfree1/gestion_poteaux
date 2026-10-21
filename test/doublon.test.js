import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { creerComptes, importer } from '../src/seed.js';
import { analyserImplantations, importerClasseur } from '../src/import_excel.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);

async function demarre() {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8 ; Odoo 120
  const { server } = createApp(db, { modificateur: 'admin@local.test' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = async (email, mdp) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    // Appel brut : ni clé ni confirmation de doublon ajoutées automatiquement.
    return async (chemin, methode, corps) => {
      const x = await fetch(base + '/api' + chemin, { method: methode, headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(corps) });
      return { status: x.status, data: await x.json().catch(() => null) };
    };
  };
  const nbOps = async () => (await db.get('SELECT COUNT(*) n FROM ops')).n;
  const id = async (nom) => (await db.get('SELECT id FROM prestataires WHERE nom=?', nom)).id;
  return { db, server, session, nbOps, id };
}
const k = () => crypto.randomUUID();

test('doublon probable : la même opération saisie par une autre personne est signalée (409), confirmable, jamais bloquée', async () => {
  const { server, session, nbOps, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin'), sup = await session('super@local.test', 'motdepasse-super');
    const a = await id('PRESTA A');
    const cle1 = k();
    const premiere = await adm('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: cle1 });
    assert.equal(premiere.status, 200);
    const avant = await nbOps();

    // Une autre personne saisit la même chose avec sa propre clé : avertissement, rien n'est écrit
    const second = await sup('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: k() });
    assert.equal(second.status, 409); assert.equal(second.data.code, 'DOUBLON_PROBABLE');
    assert.equal(second.data.similaires.length, 1); assert.equal(second.data.similaires[0].id, premiere.data.op_id);
    assert.equal(second.data.similaires[0].user_nom, 'Administrateur'); assert.ok(second.data.similaires[0].ts);
    assert.equal(await nbOps(), avant);

    // La même personne qui ressaisit est avertie aussi
    assert.equal((await adm('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: k() })).data.code, 'DOUBLON_PROBABLE');

    // Renvoi de la MÊME saisie (même clé) : c'est l'idempotence qui répond, pas l'avertissement
    const renvoi = await adm('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: cle1 });
    assert.equal(renvoi.status, 200); assert.equal(renvoi.data.doublon, true); assert.equal(await nbOps(), avant);

    // Confirmation explicite : l'opération est enregistrée (deux équipes, par exemple)
    const cle2 = k();
    const confirme = await sup('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: cle2, doublon_confirme: true });
    assert.equal(confirme.status, 200); assert.equal(confirme.data.doublon, false); assert.equal(await nbOps(), avant + 1);
    // Et un renvoi de cette confirmation reste idempotent
    assert.equal((await sup('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: cle2, doublon_confirme: true })).data.doublon, true);
    assert.equal(await nbOps(), avant + 1);

    // Une opération différente (quantité, prestataire ou date) ne déclenche rien
    const b = await id('PRESTA B');
    for (const corps of [{ prestataire_id: a, quantite: 6 }, { prestataire_id: b, quantite: 5 }, { prestataire_id: a, quantite: 5, date: '2025-01-01' }])
      assert.equal((await adm('/implantations', 'POST', { ...corps, cle: k() })).status, 200, JSON.stringify(corps));
  } finally { server.close(); }
});

test("doublon probable : une opération annulée ne compte plus ; transferts et ravitaillements ; le sens du transfert compte", async () => {
  const { server, session, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const [a, b] = [await id('PRESTA A'), await id('PRESTA B')];
    const op = (await adm('/implantations', 'POST', { prestataire_id: a, quantite: 4, cle: k() })).data.op_id;
    assert.equal((await adm('/implantations', 'POST', { prestataire_id: a, quantite: 4, cle: k() })).status, 409);
    assert.equal((await adm(`/operations/${op}/annuler`, 'POST', { motif: 'erreur' })).status, 200);
    assert.equal((await adm('/implantations', 'POST', { prestataire_id: a, quantite: 4, cle: k() })).status, 200, 'l\'originale est annulée : plus de doublon');

    assert.equal((await adm('/transferts', 'POST', { donneur_id: a, receveur_id: b, quantite: 3, cle: k() })).status, 200);
    assert.equal((await adm('/transferts', 'POST', { donneur_id: a, receveur_id: b, quantite: 3, cle: k() })).data.code, 'DOUBLON_PROBABLE');
    assert.equal((await adm('/transferts', 'POST', { donneur_id: b, receveur_id: a, quantite: 3, cle: k() })).status, 200, 'sens inverse : autre opération');

    assert.equal((await adm('/ravitaillements', 'POST', { prestataire_id: b, quantite: 9, source: 'EXTERNE', cle: k() })).status, 200);
    assert.equal((await adm('/ravitaillements', 'POST', { prestataire_id: b, quantite: 9, source: 'EXTERNE', cle: k() })).data.code, 'DOUBLON_PROBABLE');
    assert.equal((await adm('/ravitaillements', 'POST', { prestataire_id: b, quantite: 9, source: 'EXTERNE', cle: k(), doublon_confirme: true })).status, 200);
  } finally { server.close(); }
});

test('doublon probable : prêts (même bénéficiaire, activité, quantité et date) ; ni les imports ni les modifications ne sont bloqués', async () => {
  const { server, session, id, db } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const prete = (corps) => adm('/prets', 'POST', { beneficiaire: 'Superviseur Test', activite: 'Derco', quantite: 5, source: 'AUTRE', cle: k(), ...corps });
    const premier = await prete({});
    assert.equal(premier.status, 200);
    const double = await prete({ beneficiaire: 'SUPERVISEUR test' });
    assert.equal(double.status, 409); assert.equal(double.data.code, 'DOUBLON_PROBABLE'); assert.match(double.data.similaires[0].ref, /^PRET-/);
    assert.equal((await prete({ activite: 'SAV FTTH' })).status, 200, 'autre activité');
    assert.equal((await prete({ quantite: 6 })).status, 200, 'autre quantité');
    assert.equal((await prete({ doublon_confirme: true })).status, 200, 'confirmé');
    assert.equal((await db.get('SELECT COUNT(*) n FROM prets')).n, 4);

    // Modifier un enregistrement vers des valeurs déjà existantes n'est pas bloqué (action volontaire du compte désigné)
    const a = await id('PRESTA A');
    await adm('/implantations', 'POST', { prestataire_id: a, quantite: 2, cle: k() });
    const autre = (await adm('/implantations', 'POST', { prestataire_id: a, quantite: 3, cle: k() })).data.op_id;
    assert.equal((await adm(`/operations/${autre}`, 'PATCH', { prestataire_id: a, quantite: 2, motif: 'correction', cle: k() })).status, 200);

    // Un import Excel (aperçu + clés déterministes) n'est pas bloqué par l'avertissement, même si une saisie manuelle identique existe
    const b = await id('PRESTA B');
    assert.equal((await adm('/implantations', 'POST', { prestataire_id: b, quantite: 40, date: '2026-02-01', cle: k() })).status, 200);
    const admin = await db.get("SELECT * FROM users WHERE email='admin@local.test'");
    const rapport = await importerClasseur(db, admin, analyserImplantations(readFileSync(new URL('./fixture_implantations.xlsx', import.meta.url)), '2026-02-04'));
    assert.equal(rapport.resume.importees, 4);
  } finally { server.close(); }
});
