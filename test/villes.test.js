// Villes de l'intérieur : stock séparé de celui des prestataires (aucun lien), suivi en plus dans le journal existant.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { createService, AppError } from '../src/service.js';
import { creerComptes } from '../src/seed.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);

async function setup() {
  const db = await baseVide();
  const svc = createService(db, {});
  await creerComptes(db, { super_admin: 'xxxxxxxxxx', admin: 'xxxxxxxxxx' });
  const u = (role) => db.get('SELECT * FROM users WHERE role=?', role);
  const sup = await u('super_admin'), admin = await u('admin');
  const P = await db.insert("INSERT INTO prestataires(nom) VALUES ('ALPHA')");
  return { db, svc, sup, admin, P };
}
const rejette = (promesse, code) => assert.rejects(promesse, (e) => e instanceof AppError && (!code || e.code === code));
const stockVille = async (db, id) => Number((await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='VILLE' AND ville_id=?", id)).s);
const stockPrest = async (db, id) => Number((await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='TERRAIN' AND prestataire_id=?", id)).s);

test('création réservée au super administrateur ; nom unique', async () => {
  const { svc, sup, admin } = await setup();
  await rejette(svc.ajouterVille(admin, 'DALOA'), 'INTERDIT');
  const { id } = await svc.ajouterVille(sup, 'daloa');
  assert.ok(id);
  await rejette(svc.ajouterVille(sup, 'Daloa'), 'VILLE'); // doublon (normalisé en majuscules)
});

test('ravitaillement puis implantation : stock correct, jamais négatif sans forçage', async () => {
  const { db, svc, sup, admin } = await setup();
  const { id } = await svc.ajouterVille(sup, 'Bouaké');
  await svc.ravitaillementVille(admin, { ville_id: id, quantite: 147, cle: 'v-rav-1' });
  assert.equal(await stockVille(db, id), 147);
  await svc.implantationVille(admin, { ville_id: id, quantite: 10, cle: 'v-imp-1' });
  assert.equal(await stockVille(db, id), 137);
  await rejette(svc.implantationVille(admin, { ville_id: id, quantite: 200, cle: 'v-imp-2' }), 'STOCK_INSUFFISANT');
  assert.equal(await stockVille(db, id), 137, 'rien écrit après un refus');
});

test('totalement séparé du stock des prestataires : aucune interférence dans un sens ni dans l\'autre', async () => {
  const { db, svc, sup, admin, P } = await setup();
  const { id: ville } = await svc.ajouterVille(sup, 'Korhogo');
  await svc.stockInitial(admin, P, 271);
  await svc.ravitaillementVille(admin, { ville_id: ville, quantite: 271, cle: 'v-rav-2' });
  await svc.implantation(admin, { prestataire_id: P, quantite: 11, cle: 'p-imp-1' });
  await svc.implantationVille(admin, { ville_id: ville, quantite: 14, cle: 'v-imp-3' });
  assert.equal(await stockPrest(db, P), 260, 'le prestataire ne voit pas l\'implantation de la ville');
  assert.equal(await stockVille(db, ville), 257, 'la ville ne voit pas l\'implantation du prestataire');
  const d = await svc.dashboard();
  assert.equal(d.terrain.total, 260); // inchangé par l'existence des villes
  assert.equal(d.villes.total, 257);
});

test('annulation (contrepassation) d\'une opération de ville : le stock revient exactement à avant, rien n\'est perdu', async () => {
  const { db, svc, sup, admin } = await setup();
  const { id } = await svc.ajouterVille(sup, 'Soubré');
  await svc.ravitaillementVille(admin, { ville_id: id, quantite: 91, cle: 'v-rav-3' });
  const imp = await svc.implantationVille(admin, { ville_id: id, quantite: 9, cle: 'v-imp-4' });
  assert.equal(await stockVille(db, id), 82);
  await svc.annuler(admin, imp.op_id, 'Erreur de saisie, test');
  assert.equal(await stockVille(db, id), 91, 'le stock est revenu à son niveau d\'avant l\'implantation annulée');
  const op = await db.get('SELECT statut FROM ops WHERE id=?', imp.op_id);
  assert.equal(op.statut, 'ANNULE');
});

test('désactivation impossible si le stock n\'est pas à zéro ; renommage', async () => {
  const { svc, sup, admin } = await setup();
  const { id } = await svc.ajouterVille(sup, 'Divo');
  await svc.ravitaillementVille(admin, { ville_id: id, quantite: 5, cle: 'v-rav-4' });
  await rejette(svc.majVille(sup, id, { actif: false }), 'VILLE');
  await svc.implantationVille(admin, { ville_id: id, quantite: 5, cle: 'v-imp-5' });
  assert.equal((await svc.majVille(sup, id, { actif: false })).ok, true);
  assert.equal((await svc.majVille(sup, id, { nom: 'Divo centre' })).ok, true);
});

test('API : routes villes (liste, stocks, écriture, droits)', async () => {
  const dbx = await baseVide();
  await creerComptes(dbx, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  const { server } = createApp(dbx);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email, mdp) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const appel = (cookie) => async (path, method = 'GET', corps) => {
    const r = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: corps ? JSON.stringify(corps) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    const sup = appel(await login('super@local.test', 'motdepasse-super')), admin = appel(await login('admin@local.test', 'motdepasse-admin'));
    assert.equal((await admin('/villes', 'POST', { nom: 'Man' })).status, 403); // réservé au super admin
    const creation = await sup('/villes', 'POST', { nom: 'Man' });
    assert.equal(creation.status, 200);
    const id = creation.data.id;
    assert.deepEqual((await admin('/villes')).data.map((v) => v.nom), ['MAN']);
    assert.equal((await admin('/villes/ravitaillements', 'POST', { ville_id: id, quantite: 174 })).status, 400, 'clé obligatoire');
    assert.equal((await admin('/villes/ravitaillements', 'POST', { ville_id: id, quantite: 174, cle: 'api-v-rav-1' })).status, 200);
    const stocks = await admin('/villes/stocks');
    assert.equal(stocks.status, 200); assert.deepEqual(stocks.data.map((v) => [v.nom, v.stock]), [['MAN', 174]]);
    assert.equal((await admin('/dashboard')).data.villes.total, 174);
  } finally { server.close(); }
});

test('dossiers traités : obligatoire dans les formulaires de saisie (required, ordinateur et mobile) ; conservé tel quel côté service, distinct du nombre de poteaux', async () => {
  const { db, svc, sup, admin, P } = await setup();
  const { id: ville } = await svc.ajouterVille(sup, 'Daloa');
  await svc.stockInitial(admin, P, 50);
  await svc.ravitaillementVille(admin, { ville_id: ville, quantite: 50, cle: 'd-rav-1' });

  // Chiffre fourni : conservé tel quel, sans aucun rapport avec la quantité de poteaux.
  const impP = await svc.implantation(admin, { prestataire_id: P, quantite: 10, dossiers_traites: 4, cle: 'd-imp-p1' });
  assert.equal((await db.get('SELECT dossiers_traites FROM ops WHERE id=?', impP.op_id)).dossiers_traites, 4);
  const impV = await svc.implantationVille(admin, { ville_id: ville, quantite: 9, dossiers_traites: 5, cle: 'd-imp-v1' });
  assert.equal((await db.get('SELECT dossiers_traites FROM ops WHERE id=?', impV.op_id)).dossiers_traites, 5);

  // Non fourni (import de rattrapage, anciens appels) : accepté quand même, NULL, jamais inventé à zéro.
  // Le formulaire de saisie, lui, rend le champ obligatoire côté client (voir public/app.js et mobile.js).
  const impSans = await svc.implantation(admin, { prestataire_id: P, quantite: 1, cle: 'd-imp-p2' });
  assert.equal((await db.get('SELECT dossiers_traites FROM ops WHERE id=?', impSans.op_id)).dossiers_traites, null);

  // Zéro est une valeur valide, distincte de « non renseigné ».
  const impZero = await svc.implantation(admin, { prestataire_id: P, quantite: 1, dossiers_traites: 0, cle: 'd-imp-p3', doublon_confirme: true });
  assert.equal((await db.get('SELECT dossiers_traites FROM ops WHERE id=?', impZero.op_id)).dossiers_traites, 0);

  await rejette(svc.implantation(admin, { prestataire_id: P, quantite: 2, dossiers_traites: -1, cle: 'd-imp-p4' }), 'DOSSIERS');
  await rejette(svc.implantation(admin, { prestataire_id: P, quantite: 2, dossiers_traites: 1.5, cle: 'd-imp-p5' }), 'DOSSIERS');
});

test('tableau de bord : le stock total additionne Odoo, prestataires ET villes de l\'intérieur', async () => {
  const { db, svc, sup, admin, P } = await setup();
  const { id: ville } = await svc.ajouterVille(sup, 'Bouaké');
  await svc.stockInitial(admin, P, 60);
  await svc.ravitaillementVille(admin, { ville_id: ville, quantite: 147, cle: 'tb-rav-1' });
  await svc.majOdoo(admin, { valeur: 120, date_releve: '2026-01-01', cle: 'tb-odoo-1' });
  await svc.majParams(admin, { odoo_terrain_distincts: 'oui' });
  const d = await svc.dashboard();
  assert.equal(d.terrain.total, 60);
  assert.equal(d.villes.total, 147);
  assert.equal(d.total.valeur, 120 + 60 + 147);
});
