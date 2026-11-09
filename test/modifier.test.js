import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { creerComptes, importer } from '../src/seed.js';
import { baseVide, fermerBase, avecCle } from './helpers.js';

after(fermerBase);

async function demarre(modificateur = 'admin@local.test') {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8 ; Odoo 120
  const { server, svc } = createApp(db, { modificateur });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = async (email, mdp) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return async (path, method = 'GET', body) => {
      const x = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(avecCle(body)) : undefined });
      return { status: x.status, data: await x.json().catch(() => null) };
    };
  };
  const stocks = async () => Object.fromEntries((await db.all("SELECT p.nom, COALESCE(SUM(l.delta),0) AS s FROM prestataires p LEFT JOIN lignes l ON l.prestataire_id=p.id AND l.scope='TERRAIN' GROUP BY p.nom")).map((x) => [x.nom, Number(x.s)]));
  const id = async (nom) => (await db.get('SELECT id FROM prestataires WHERE nom=?', nom)).id;
  return { db, server, svc, session, stocks, id };
}

test('modifier : seul le compte désigné (ADMIN_EMAIL de la production) peut modifier ; les autres comptes ne voient pas la fonction', async () => {
  const { server, session, id } = await demarre('admin@local.test');
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin'), sup = await session('super@local.test', 'motdepasse-super');
    assert.ok((await adm('/me')).data.droits.includes('modifier'));
    assert.ok(!(await sup('/me')).data.droits.includes('modifier'), "même le super administrateur n'a pas ce droit s'il n'est pas le compte désigné");
    const a = await id('PRESTA A');
    const op = (await adm('/implantations', 'POST', { prestataire_id: a, quantite: 5, cle: 'implant-1' })).data.op_id;
    const corps = { prestataire_id: a, quantite: 6, date: '2026-01-20', motif: 'erreur de saisie' };
    assert.equal((await sup(`/operations/${op}`, 'PATCH', corps)).status, 403);
    assert.equal((await adm(`/operations/${op}`, 'PATCH', corps)).status, 200);
  } finally { server.close(); }
  // Sans compte désigné (variable absente) : personne ne peut modifier
  const sans = await demarre('');
  try {
    const adm = await sans.session('admin@local.test', 'motdepasse-admin');
    assert.ok(!(await adm('/me')).data.droits.includes('modifier'));
    const op = (await adm('/implantations', 'POST', { prestataire_id: await sans.id('PRESTA A'), quantite: 5 })).data.op_id;
    assert.equal((await adm(`/operations/${op}`, 'PATCH', { prestataire_id: await sans.id('PRESTA A'), quantite: 6, motif: 'x' })).status, 403);
  } finally { sans.server.close(); }
});

test('modifier une implantation : ancienne annulée, nouvelle liée, stocks corrects, audit avec motif', async () => {
  const { server, session, stocks, id, db } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A'), b = await id('PRESTA B');
    const op = (await adm('/implantations', 'POST', { prestataire_id: a, quantite: 50, cle: 'implant-1' })).data.op_id;
    assert.equal((await stocks())['PRESTA A'], 10);
    // 50 -> 55 avec seulement 10 en stock : valable (net -5), la contrepassation est appliquée d'abord
    const r = await adm(`/operations/${op}`, 'PATCH', { prestataire_id: a, quantite: 55, date: '2026-01-21', commentaire: 'corrigé', motif: 'quantité erronée', cle: 'modif-cle-1' });
    assert.equal(r.status, 200); assert.equal(r.data.ancienne_op, op);
    assert.equal((await stocks())['PRESTA A'], 5);
    const ops = await db.all('SELECT * FROM ops WHERE id>=? ORDER BY id', op);
    assert.deepEqual(ops.map((o) => [o.type, o.statut]), [['IMPLANTATION', 'ANNULE'], ['CONTREPASSATION', 'VALIDE'], ['IMPLANTATION', 'VALIDE']]);
    assert.equal(ops[2].op_origine, op); assert.equal(ops[2].date_op, '2026-01-21'); assert.equal(ops[2].commentaire, 'corrigé');
    assert.equal(ops[0].annulee_par, ops[1].id);
    const audit = JSON.parse((await db.get("SELECT detail FROM audit WHERE action='MODIFICATION'")).detail);
    assert.equal(audit.motif, 'quantité erronée'); assert.equal(audit.avant.lignes[0].delta, -50); assert.equal(audit.apres.lignes[0].delta, -55);
    // Changer de prestataire
    const r2 = await adm(`/operations/${r.data.op_id}`, 'PATCH', { prestataire_id: b, quantite: 55, date: '2026-01-21', motif: 'mauvais prestataire' });
    assert.equal(r2.status, 200);
    assert.deepEqual(await stocks(), { 'PRESTA A': 60, 'PRESTA B': 245, 'PRESTA C': 8 });
    // Idempotence : même clé, rien de plus
    const nb = (await db.get('SELECT COUNT(*) n FROM ops')).n;
    assert.equal((await adm(`/operations/${r.data.op_id}`, 'PATCH', { prestataire_id: b, quantite: 55, motif: 'x', cle: 'modif-cle-1' })).data.doublon, true);
    assert.equal((await db.get('SELECT COUNT(*) n FROM ops')).n, nb);
    assert.deepEqual((await adm('/verif')).data, { incoherences: [], negatifs: [] });
  } finally { server.close(); }
});

test('modifier un ravitaillement : ordre valide, refus si un stock passerait sous zéro, source Odoo', async () => {
  const { server, session, stocks, id, db } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    const rav = (await adm('/ravitaillements', 'POST', { prestataire_id: a, quantite: 100, source: 'EXTERNE', cle: 'ravit-cle-1' })).data.op_id; // A = 160
    await adm('/implantations', 'POST', { prestataire_id: a, quantite: 150, cle: 'implant-2' });                                                  // A = 10
    // 100 -> 90 : annuler d'abord le ravitaillement serait impossible (10 - 100), l'ajouter d'abord est valable (net -10)
    assert.equal((await adm(`/operations/${rav}`, 'PATCH', { prestataire_id: a, quantite: 90, source: 'EXTERNE', motif: 'bon de livraison corrigé' })).status, 200);
    assert.equal((await stocks())['PRESTA A'], 0);
    const rav2 = (await db.get("SELECT id FROM ops WHERE type='RAVITAILLEMENT' AND statut='VALIDE' ORDER BY id DESC")).id;
    // 90 -> 50 : le stock serait de -40 : refusé, rien n'est écrit
    const nb = (await db.get('SELECT COUNT(*) n FROM ops')).n;
    const refus = await adm(`/operations/${rav2}`, 'PATCH', { prestataire_id: a, quantite: 50, source: 'EXTERNE', motif: 'test' });
    assert.equal(refus.status, 409); assert.equal((await db.get('SELECT COUNT(*) n FROM ops')).n, nb); assert.equal((await stocks())['PRESTA A'], 0);
    // Source EXTERNE -> ODOO : le stock Odoo est déduit
    const odooAvant = (await adm('/dashboard')).data.odoo.disponible;
    const rav3 = (await adm('/ravitaillements', 'POST', { prestataire_id: await id('PRESTA C'), quantite: 10, source: 'EXTERNE', cle: 'ravit-cle-3' })).data.op_id;
    assert.equal((await adm(`/operations/${rav3}`, 'PATCH', { prestataire_id: await id('PRESTA C'), quantite: 10, source: 'ODOO', motif: 'source Odoo' })).status, 200);
    assert.equal((await adm('/dashboard')).data.odoo.disponible, odooAvant - 10);
    assert.deepEqual((await adm('/verif')).data, { incoherences: [], negatifs: [] });
  } finally { server.close(); }
});

test('modifier un transfert, et cas refusés (motif, type non modifiable, opération déjà annulée, valeurs invalides)', async () => {
  const { server, session, stocks, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const [a, b, c] = [await id('PRESTA A'), await id('PRESTA B'), await id('PRESTA C')];
    const t = (await adm('/transferts', 'POST', { donneur_id: a, receveur_id: b, quantite: 20, cle: 'transfert-1' })).data.op_id;
    assert.deepEqual(await stocks(), { 'PRESTA A': 40, 'PRESTA B': 320, 'PRESTA C': 8 });
    assert.equal((await adm(`/operations/${t}`, 'PATCH', { donneur_id: a, receveur_id: c, quantite: 25, motif: 'mauvais receveur' })).status, 200);
    assert.deepEqual(await stocks(), { 'PRESTA A': 35, 'PRESTA B': 300, 'PRESTA C': 33 });
    const nv = (await adm('/historique?type=TRANSFERT')).data.find((o) => o.statut === 'VALIDE').id;
    const ok = { donneur_id: a, receveur_id: c, quantite: 25 };
    assert.equal((await adm(`/operations/${nv}`, 'PATCH', ok)).status, 400, 'motif obligatoire');
    assert.equal((await adm(`/operations/${nv}`, 'PATCH', { ...ok, donneur_id: a, receveur_id: a, motif: 'x' })).status, 400, 'donneur = receveur');
    assert.equal((await adm(`/operations/${nv}`, 'PATCH', { ...ok, quantite: 0, motif: 'x' })).status, 400);
    assert.equal((await adm(`/operations/${nv}`, 'PATCH', { ...ok, date: 'pas-une-date', motif: 'x' })).status, 400);
    assert.equal((await adm(`/operations/${t}`, 'PATCH', { ...ok, motif: 'x' })).status, 409, "l'original déjà remplacé ne se modifie plus");
    assert.equal((await adm('/operations/99999', 'PATCH', { ...ok, motif: 'x' })).status, 404);
    // Un prêt n'est pas modifiable (il s'annule)
    const pret = (await adm('/prets', 'POST', { beneficiaire: 'S', activite: 'Derco', quantite: 5, source: 'AUTRE' })).data.op_id;
    assert.equal((await adm(`/operations/${pret}`, 'PATCH', { ...ok, motif: 'x' })).status, 400);
  } finally { server.close(); }
});

test('ajuster le stock (+/-) : réservé au compte désigné, comme Modifier ; le super administrateur ne le voit pas même avec les droits du rôle', async () => {
  const { server, session, stocks, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin'), sup = await session('super@local.test', 'motdepasse-super');
    assert.ok((await adm('/me')).data.droits.includes('regul_terrain'));
    assert.ok(!(await sup('/me')).data.droits.includes('regul_terrain'), "le super administrateur a le rôle mais n'est pas le compte désigné");
    const a = await id('PRESTA A');
    const avant = (await stocks())['PRESTA A'];
    const refuse = await sup('/regularisations', 'POST', { cible: 'TERRAIN', prestataire_id: a, delta: 10, motif: 'inventaire' });
    assert.equal(refuse.status, 403);
    assert.equal((await stocks())['PRESTA A'], avant, 'rien n\'a été écrit');
    const ok = await adm('/regularisations', 'POST', { cible: 'TERRAIN', prestataire_id: a, delta: 10, motif: 'inventaire physique' });
    assert.equal(ok.status, 200);
    assert.equal((await stocks())['PRESTA A'], avant + 10);
    const retire = await adm('/regularisations', 'POST', { cible: 'TERRAIN', prestataire_id: a, delta: -4, motif: 'poteaux cassés' });
    assert.equal(retire.status, 200);
    assert.equal((await stocks())['PRESTA A'], avant + 6);

    // Ajustement sur une ville de l'intérieur
    const vCree = await sup('/villes', 'POST', { nom: 'SOUBRE' });
    assert.equal(vCree.status, 200);
    const villeId = vCree.data.id;
    const vRefuse = await sup('/regularisations', 'POST', { cible: 'VILLE', ville_id: villeId, delta: 25, motif: 'inventaire' });
    assert.equal(vRefuse.status, 403);
    const vOk = await adm('/regularisations', 'POST', { cible: 'VILLE', ville_id: villeId, delta: 25, motif: 'inventaire physique ville' });
    assert.equal(vOk.status, 200);
    const vStocks = (await adm('/villes/stocks')).data;
    assert.equal(vStocks.find((v) => v.id === villeId)?.stock, 25);
    const vRetire = await adm('/regularisations', 'POST', { cible: 'VILLE', ville_id: villeId, delta: -5, motif: 'perte' });
    assert.equal(vRetire.status, 200);
    const vStocks2 = (await adm('/villes/stocks')).data;
    assert.equal(vStocks2.find((v) => v.id === villeId)?.stock, 20);

    // Sans compte désigné (variable absente) : personne ne peut ajuster
    const sans = await demarre('');
    try {
      const admSans = await sans.session('admin@local.test', 'motdepasse-admin');
      assert.ok(!(await admSans('/me')).data.droits.includes('regul_terrain'));
      assert.equal((await admSans('/regularisations', 'POST', { cible: 'TERRAIN', prestataire_id: await sans.id('PRESTA A'), delta: 5, motif: 'x' })).status, 403);
    } finally { sans.server.close(); }
  } finally { server.close(); }
});
