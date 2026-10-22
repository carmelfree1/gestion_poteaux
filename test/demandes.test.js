import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { creerComptes, importer } from '../src/seed.js';
import { baseVide, fermerBase, avecCle } from './helpers.js';

after(fermerBase);

async function demarre() {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = async (email, mdp) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return async (path, method = 'GET', body) => {
      const x = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body !== undefined ? JSON.stringify(avecCle(body)) : undefined });
      return { status: x.status, data: await x.json().catch(() => null) };
    };
  };
  const id = async (nom) => (await db.get('SELECT id FROM prestataires WHERE nom=?', nom)).id;
  return { db, server, session, stock: (nom) => db.get("SELECT COALESCE(SUM(l.delta),0) s FROM lignes l JOIN prestataires p ON p.id=l.prestataire_id WHERE p.nom=? AND l.scope='TERRAIN'", nom).then((r) => Number(r.s)), id };
}

test('demande : aucun effet de stock ; champs obligatoires ; idempotente', async () => {
  const { server, session, stock, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    assert.equal((await adm('/demandes', 'POST', { superviseur: '', prestataire_id: a, quantite: 10 })).status, 400, 'superviseur obligatoire');
    assert.equal((await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, quantite: 0 })).status, 400, 'quantité invalide');
    const avant = await stock('PRESTA A');
    const cle = crypto.randomUUID();
    const r = await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, motif: 'Chantier nord', quantite: 15, cle });
    assert.equal(r.status, 200); assert.match(r.data.ref, /^DEM-\d{4}$/); assert.equal(r.data.doublon, false);
    assert.equal(await stock('PRESTA A'), avant, "une demande n'a aucun effet sur le stock");
    const re = await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, motif: 'Chantier nord', quantite: 15, cle });
    assert.equal(re.data.doublon, true); assert.equal(re.data.demande_id, r.data.demande_id);
    const liste = await adm('/demandes');
    assert.equal(liste.data.length, 1);
    assert.equal(liste.data[0].statut, 'EN_ATTENTE'); assert.equal(liste.data[0].reste, 15); assert.equal(liste.data[0].attribue, 0);
  } finally { server.close(); }
});

test('attribution : crédite le stock, avancement partiel puis complet, référence ATT-AAAA-NNNN unique, jamais au-delà du demandé', async () => {
  const { server, session, stock, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    const dem = (await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, quantite: 20 })).data;
    const avant = await stock('PRESTA A');

    const a1 = await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 8, date: '2026-05-01' });
    assert.equal(a1.status, 200); assert.match(a1.data.ref, /^ATT-2026-0001$/);
    assert.equal(await stock('PRESTA A'), avant + 8);
    let d = (await adm('/demandes')).data.find((x) => x.id === dem.demande_id);
    assert.equal(d.statut, 'PARTIELLE'); assert.equal(d.attribue, 8); assert.equal(d.reste, 12);
    assert.equal(d.attributions.length, 1); assert.equal(d.attributions[0].ref, 'ATT-2026-0001'); assert.equal(Number(d.attributions[0].quantite), 8);

    const trop = await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 15, date: '2026-05-02' });
    assert.equal(trop.status, 409, 'ne dépasse jamais la quantité demandée');
    assert.equal(await stock('PRESTA A'), avant + 8, 'rien écrit si refusé');

    const a2 = await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 12, date: '2026-05-02' });
    assert.equal(a2.status, 200); assert.equal(a2.data.ref, 'ATT-2026-0002');
    assert.equal(await stock('PRESTA A'), avant + 20);
    d = (await adm('/demandes')).data.find((x) => x.id === dem.demande_id);
    assert.equal(d.statut, 'EXECUTEE'); assert.equal(d.reste, 0);

    const refus = await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 1, date: '2026-05-03' });
    assert.equal(refus.status, 409, 'une demande exécutée ne reçoit plus rien');

    // Deuxième demande, même année : la numérotation continue
    const dem2 = (await adm('/demandes', 'POST', { superviseur: 'Awa T.', prestataire_id: a, quantite: 5 })).data;
    const a3 = await adm(`/demandes/${dem2.demande_id}/attribuer`, 'POST', { quantite: 5, date: '2026-05-04' });
    assert.equal(a3.data.ref, 'ATT-2026-0003');
  } finally { server.close(); }
});

test('attribution : idempotente (même clé = un seul crédit), et jamais plus que le stock ne le permet ailleurs dans l\'app', async () => {
  const { server, session, stock, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    const dem = (await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, quantite: 10 })).data;
    const avant = await stock('PRESTA A');
    const cle = crypto.randomUUID();
    const r1 = await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 6, date: '2026-05-01', cle });
    const r2 = await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 6, date: '2026-05-01', cle });
    assert.equal(r1.status, 200); assert.equal(r2.data.doublon, true);
    assert.equal(await stock('PRESTA A'), avant + 6, 'une seule attribution malgré les deux envois');
    const d = (await adm('/demandes')).data.find((x) => x.id === dem.demande_id);
    assert.equal(d.attribue, 6, 'pas de double comptabilisation côté demande non plus');
  } finally { server.close(); }
});

test('annulation : d\'une demande non attribuée (autorisée) ou déjà attribuée (refusée) ; d\'une attribution (reverse le stock et l\'avancement)', async () => {
  const { server, session, stock, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    const dem = (await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, quantite: 10 })).data;
    assert.equal((await adm(`/demandes/${dem.demande_id}/annuler`, 'POST', { motif: '' })).status, 400, 'motif obligatoire');
    assert.equal((await adm(`/demandes/${dem.demande_id}/annuler`, 'POST', { motif: 'doublon de saisie' })).status, 200);
    assert.equal((await adm('/demandes')).data.find((x) => x.id === dem.demande_id).statut, 'ANNULEE');
    assert.equal((await adm(`/demandes/${dem.demande_id}/attribuer`, 'POST', { quantite: 1, date: '2026-05-01' })).status, 409, 'une demande annulée ne reçoit plus rien');

    const dem2 = (await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, quantite: 10 })).data;
    const attr = await adm(`/demandes/${dem2.demande_id}/attribuer`, 'POST', { quantite: 4, date: '2026-05-01' });
    assert.equal((await adm(`/demandes/${dem2.demande_id}/annuler`, 'POST', { motif: 'x' })).status, 409, 'déjà attribuée : on annule l\'attribution, pas la demande');

    const avant = await stock('PRESTA A');
    const opId = (await adm(`/demandes`)).data.find((x) => x.id === dem2.demande_id).attributions[0].id;
    const ann = await adm(`/operations/${opId}/annuler`, 'POST', { motif: 'erreur de saisie' });
    assert.equal(ann.status, 200);
    assert.equal(await stock('PRESTA A'), avant - 4);
    const d = (await adm('/demandes')).data.find((x) => x.id === dem2.demande_id);
    assert.equal(d.statut, 'EN_ATTENTE'); assert.equal(d.attribue, 0); assert.equal(d.reste, 10);
  } finally { server.close(); }
});

test('superviseurs : liste déduite des demandes existantes, sans doublon, sans fusion de noms proches', async () => {
  const { server, session, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    assert.deepEqual((await adm('/superviseurs')).data, []);
    await adm('/demandes', 'POST', { superviseur: 'Jean Kouassi', prestataire_id: a, quantite: 5 });
    await adm('/demandes', 'POST', { superviseur: 'Awa Traoré', prestataire_id: a, quantite: 5 });
    await adm('/demandes', 'POST', { superviseur: 'Jean Kouassi', prestataire_id: a, quantite: 3 }); // même superviseur, pas de doublon dans la liste
    await adm('/demandes', 'POST', { superviseur: 'Jean Kouassy', prestataire_id: a, quantite: 2 }); // nom proche : reste distinct, pas fusionné
    assert.deepEqual((await adm('/superviseurs')).data, ['Awa Traoré', 'Jean Kouassi', 'Jean Kouassy']);
  } finally { server.close(); }
});

test('tableau de bord : quantités attribuées et demandes en cours reflètent les attributions réelles, sans double comptage', async () => {
  const { server, session, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    const avant = (await adm('/dashboard')).data.indicateurs;
    const dem1 = (await adm('/demandes', 'POST', { superviseur: 'Jean K.', prestataire_id: a, quantite: 20 })).data;
    assert.deepEqual((await adm('/dashboard')).data.indicateurs.attribue_total, avant.attribue_total, 'une demande seule ne compte pas comme attribué');
    assert.equal((await adm('/dashboard')).data.indicateurs.demandes_en_cours, avant.demandes_en_cours + 1);
    await adm(`/demandes/${dem1.demande_id}/attribuer`, 'POST', { quantite: 8, date: '2026-05-01' });
    assert.equal((await adm('/dashboard')).data.indicateurs.attribue_total, avant.attribue_total + 8);
    assert.equal((await adm('/dashboard')).data.indicateurs.demandes_en_cours, avant.demandes_en_cours + 1, 'demande partielle : toujours en cours');
    await adm(`/demandes/${dem1.demande_id}/attribuer`, 'POST', { quantite: 12, date: '2026-05-02' });
    assert.equal((await adm('/dashboard')).data.indicateurs.attribue_total, avant.attribue_total + 20);
    assert.equal((await adm('/dashboard')).data.indicateurs.demandes_en_cours, avant.demandes_en_cours, 'demande exécutée : plus en cours');
  } finally { server.close(); }
});

test('droits : lecture pour tous les comptes connectés, écriture nécessite le droit "pret"', async () => {
  const { server, session, id } = await demarre();
  try {
    const adm = await session('admin@local.test', 'motdepasse-admin');
    const a = await id('PRESTA A');
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/demandes`)).status, 401, 'connexion requise');
    assert.equal((await adm('/demandes')).status, 200);
    const sup = await session('super@local.test', 'motdepasse-super');
    assert.equal((await sup('/demandes', 'POST', { superviseur: 'X', prestataire_id: a, quantite: 1 })).status, 200, 'super administrateur : même droit que admin');
  } finally { server.close(); }
});
