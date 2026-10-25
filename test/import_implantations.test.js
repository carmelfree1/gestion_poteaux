import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { creerComptes, importer } from '../src/seed.js';
import { analyserImplantations } from '../src/import_excel.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);
const XLSX = readFileSync(new URL('./fixture_implantations.xlsx', import.meta.url));
const CLASSEUR_MOUVEMENTS = readFileSync(new URL('./fixture.xlsx', import.meta.url));
const XLSX_SANS_DOSSIERS = readFileSync(new URL('./fixture_implantations_sans_dossiers.xlsx', import.meta.url));
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

test('implantations : lecture, lignes additionnées par prestataire et par date, lignes vides ou nulles ignorées', () => {
  const r = analyserImplantations(XLSX, '2026-02-04');
  assert.equal(r.mode, 'implantations'); assert.deepEqual(r.prestataires, []); assert.equal(r.odoo, null);
  assert.deepEqual(r.mouvements.map((m) => [m.date, m.prestataire, m.quantite]), [
    ['2026-02-01', 'PRESTA A', 35], ['2026-02-01', 'PRESTA B', 40], ['2026-02-01', 'PRESTA C', 12], ['2026-02-02', 'PRESTA D', 5], ['2026-02-03', 'PRESTA A', 10], ['2026-02-04', 'PRESTA B', 7]]);
  assert.ok(r.mouvements.every((m) => m.type === 'IMPLANTATION'));
  // Dossiers traités : obligatoire, additionné comme la quantité quand des lignes sont regroupées (2 + 1 pour PRESTA A le 2026-02-01).
  assert.deepEqual(r.mouvements.map((m) => m.dossiers_traites), [3, 4, 3, 1, 2, 1]);
  assert.match(r.mouvements[0].commentaire, /chantier 1 \/ chantier 2 – 2 lignes additionnées/);
  assert.deepEqual(r.anomalies.map((a) => a.ligne), [12], 'seule la quantité négative est une anomalie (zéro, vide et TOTAL sont ignorés)');
  // Sans date par défaut, la ligne sans date devient une anomalie
  const sans = analyserImplantations(XLSX);
  assert.equal(sans.mouvements.length, 5);
  assert.deepEqual(sans.anomalies.map((a) => a.ligne), [12, 13]);
  assert.match(sans.anomalies[1].raison, /date manquante/);
  assert.throws(() => analyserImplantations(XLSX, '31/02/2026'), /Date par défaut invalide/);
  // Un classeur sans colonnes prestataire/quantité est refusé clairement
  assert.throws(() => analyserImplantations(Buffer.from('pas un classeur')), /archive invalide/);
});

test('implantations : un classeur « mouvements » donne uniquement ses implantations (les ravitaillements sont signalés)', () => {
  const r = analyserImplantations(CLASSEUR_MOUVEMENTS, '2026-03-01');
  assert.ok(r.mouvements.length > 0 && r.mouvements.every((m) => m.type === 'IMPLANTATION'));
  assert.ok(r.mouvements.every((m) => Number.isInteger(m.dossiers_traites)));
  assert.ok(r.anomalies.some((a) => /ravitaillement|Ravitaillement/.test(a.raison) || /type/.test(a.raison)));
});

test('implantations : colonne « Dossiers traités » obligatoire — absente, tout le fichier est rejeté, rien n\'est inventé', () => {
  const r = analyserImplantations(XLSX_SANS_DOSSIERS, '2026-02-01');
  assert.equal(r.mouvements.length, 0);
  assert.equal(r.anomalies.length, 1);
  assert.match(r.anomalies[0].raison, /Dossiers traités.*obligatoire/);
});

test("API : l'import d'implantations déduit le stock de chaque prestataire, prévient du stock insuffisant, alerte et ne double rien", async () => {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: 'motdepasse-admin' }) });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  const envoyer = async (mode, date = '2026-02-04', corps = XLSX) => {
    const x = await fetch(`${base}/api/import/excel?type=implantations&mode=${mode}&date=${date}`, { method: 'POST', headers: { 'Content-Type': TYPE, cookie }, body: corps });
    return { status: x.status, data: await x.json().catch(() => null) };
  };
  const stocks = async () => Object.fromEntries((await db.all("SELECT p.nom, COALESCE(SUM(l.delta),0) AS s FROM prestataires p LEFT JOIN lignes l ON l.prestataire_id=p.id AND l.scope='TERRAIN' GROUP BY p.nom")).map((x) => [x.nom, Number(x.s)]));
  try {
    assert.equal((await fetch(`${base}/api/import/excel?type=implantations&mode=apercu`, { method: 'POST', headers: { 'Content-Type': TYPE }, body: XLSX })).status, 401);
    const avant = await stocks();
    const ap = await envoyer('apercu');
    assert.equal(ap.status, 200); assert.equal(ap.data.mode, 'implantations');
    assert.deepEqual(ap.data.resume, { a_importer: 4, anomalies_stock: 0, deja_importes: 0, doublons_fichier: 0, prestataire_inconnu: 1, stock_insuffisant: 1, anomalies: 1, prestataires_nouveaux: 0 });
    assert.equal(ap.data.mouvements.find((m) => m.prestataire === 'PRESTA C').statut, 'stock_insuffisant');
    assert.equal(ap.data.mouvements.find((m) => m.prestataire === 'PRESTA D').statut, 'prestataire_inconnu');
    assert.deepEqual(ap.data.mouvements.filter((m) => m.prestataire === 'PRESTA A').map((m) => m.stock_apres), [25, 15], 'stock restant simulé');
    assert.deepEqual(await stocks(), avant, "l'aperçu n'écrit rien");

    const alertesAvant = (await db.get('SELECT COUNT(*) n FROM alertes')).n;
    const im = await envoyer('importer');
    assert.equal(im.status, 200); assert.equal(im.data.resume.importees, 4); assert.equal(im.data.resume.rejetees, 2); // C (stock) et D (inconnu)
    assert.deepEqual(await stocks(), { 'PRESTA A': 15, 'PRESTA B': 253, 'PRESTA C': 8 }); // 60-35-10 ; 300-40-7 ; inchangé
    assert.equal((await db.get("SELECT COUNT(*) n FROM ops WHERE type='IMPLANTATION'")).n, 4);
    assert.equal((await db.get('SELECT COUNT(*) n FROM alertes')).n, alertesAvant + 1, 'PRESTA A passe sous le seuil critique : alerte créée');
    assert.equal((await db.get("SELECT COUNT(*) n FROM audit WHERE action='IMPORT_IMPLANTATIONS'")).n, 1);
    assert.equal((await db.get("SELECT COUNT(*) n FROM ops WHERE commentaire LIKE '%2 lignes additionnées%'")).n, 1);

    // Ré-import du même fichier : aucune double déduction
    const re = await envoyer('importer');
    assert.equal(re.data.resume.importees, 0);
    assert.deepEqual(await stocks(), { 'PRESTA A': 15, 'PRESTA B': 253, 'PRESTA C': 8 });
    const ap2 = await envoyer('apercu');
    assert.equal(ap2.data.resume.a_importer, 0); assert.equal(ap2.data.resume.deja_importes, 4);

    // Date par défaut invalide ou fichier non reconnu : refus propre
    assert.equal((await envoyer('apercu', '2026-13-45')).status, 400);
    assert.equal((await envoyer('apercu', '2026-02-04', Buffer.from('pas un excel'))).status, 400);
  } finally { server.close(); }
});

test('API : import de rattrapage (autoriser_anomalies) – réservé au compte désigné, force une anomalie connue au lieu de rejeter', async () => {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8
  const { server } = createApp(db, { modificateur: 'admin@local.test' }); // admin@local.test est le compte désigné
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email, mdp) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const envoyer = (cookie, mode, autoriser) => fetch(`${base}/api/import/excel?type=implantations&mode=${mode}&date=2026-02-04${autoriser ? '&autoriser_anomalies=1' : ''}`,
    { method: 'POST', headers: { 'Content-Type': TYPE, cookie }, body: XLSX }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => null) }));
  const stockC = async () => Number((await db.get("SELECT COALESCE(SUM(l.delta),0) s FROM prestataires p LEFT JOIN lignes l ON l.prestataire_id=p.id AND l.scope='TERRAIN' WHERE p.nom='PRESTA C' GROUP BY p.nom")).s);
  try {
    const admin = await login('admin@local.test', 'motdepasse-admin'), super_ = await login('super@local.test', 'motdepasse-super');
    // Sans l'option : toujours refusé comme avant (aucune régression)
    const sans = await (await envoyer(admin, 'apercu', false)).data;
    assert.equal(sans.mouvements.find((m) => m.prestataire === 'PRESTA C').statut, 'stock_insuffisant');
    assert.equal(sans.resume.anomalies_stock, 0);
    // Un compte qui n'est pas le compte désigné : l'option est ignorée, toujours refusé
    const superEssai = await (await envoyer(super_, 'apercu', true)).data;
    assert.equal(superEssai.mouvements.find((m) => m.prestataire === 'PRESTA C').statut, 'stock_insuffisant');
    // Le compte désigné avec l'option : importée quand même, comme anomalie connue, la simulation continue avec le stock négatif
    const avecAnomalie = await (await envoyer(admin, 'apercu', true)).data;
    const ligneC = avecAnomalie.mouvements.find((m) => m.prestataire === 'PRESTA C');
    assert.equal(ligneC.statut, 'ok_anomalie'); assert.equal(ligneC.stock_apres, -4);
    assert.equal(avecAnomalie.resume.anomalies_stock, 1); assert.equal(avecAnomalie.resume.stock_insuffisant, 0); assert.equal(avecAnomalie.resume.a_importer, 5);
    assert.equal((await stockC()), 8, 'rien écrit tant que ce n\'est qu\'un aperçu');

    // Import réel : la ligne C est importée malgré le stock négatif, tracée comme anomalie
    const im = await envoyer(admin, 'importer', true);
    assert.equal(im.status, 200); assert.equal(im.data.resume.importees, 5); assert.equal(im.data.resume.rejetees, 1); // D reste inconnu
    assert.equal(await stockC(), -4);
    const opC = await db.get("SELECT o.commentaire FROM ops o JOIN lignes l ON l.op_id=o.id JOIN prestataires p ON p.id=l.prestataire_id WHERE p.nom='PRESTA C' AND o.type='IMPLANTATION'");
    assert.match(opC.commentaire, /Import de rattrapage.*anomalie connue/);
  } finally { server.close(); }
});

test("API : un import antidaté se valide contre le stock à LA DATE DE LA LIGNE, jamais contre le stock actuel (des opérations plus récentes, hors du fichier, ne doivent pas le fausser)", async () => {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)))); // PRESTA A 60, B 300, C 8
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: 'motdepasse-admin' }) });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  const appel = async (chemin, methode, corps) => {
    const x = await fetch(base + '/api' + chemin, { method: methode, headers: { 'Content-Type': 'application/json', cookie }, body: corps ? JSON.stringify(corps) : undefined });
    return { status: x.status, data: await x.json().catch(() => null) };
  };
  const stockA = async () => Number((await db.get("SELECT COALESCE(SUM(l.delta),0) s FROM prestataires p LEFT JOIN lignes l ON l.prestataire_id=p.id AND l.scope='TERRAIN' WHERE p.nom='PRESTA A' GROUP BY p.nom")).s);
  try {
    const a = (await appel('/stocks')).data.find((s) => s.nom === 'PRESTA A').id;
    // Une implantation RÉCENTE (datée d'aujourd'hui, hors du fichier de rattrapage) consomme une grande partie du stock ACTUEL de PRESTA A.
    assert.equal((await appel('/implantations', 'POST', { prestataire_id: a, quantite: 50, cle: 'recente-1' })).status, 200);
    assert.equal(await stockA(), 10, 'stock actuel très réduit par cette opération récente, sans rapport avec le fichier');

    // Le fichier de rattrapage implante PRESTA A les 1er et 3 février 2026 (35 puis 10) : bien AVANT l'opération récente.
    // Avec l'ancien calcul (stock ACTUEL comme point de départ), 10 - 35 aurait été refusé pour stock insuffisant alors que
    // le stock réel au 1er février (60, avant l'opération récente) le permettait largement.
    const x = await fetch(`${base}/api/import/excel?type=implantations&mode=apercu&date=2026-02-04`, { method: 'POST', headers: { 'Content-Type': TYPE, cookie }, body: XLSX });
    const ap = await x.json();
    const lignesA = ap.mouvements.filter((m) => m.prestataire === 'PRESTA A');
    assert.deepEqual(lignesA.map((m) => m.statut), ['ok', 'ok'], "aucune des deux lignes n'est refusée : validées contre le stock à leur propre date");
    assert.deepEqual(lignesA.map((m) => m.stock_apres), [25, 15], 'stock simulé à la date de chaque ligne (60-35=25, puis 25-10=15), pas depuis le stock actuel (10)');

    const imp = await fetch(`${base}/api/import/excel?type=implantations&mode=importer&date=2026-02-04`, { method: 'POST', headers: { 'Content-Type': TYPE, cookie }, body: XLSX });
    assert.equal((await imp.json()).resume.importees, 4); // A (x2), B, C (D reste inconnu)
    // Stock final = 60 (initial) - 50 (récente) - 35 - 10 (rattrapage) = -35 : reflète fidèlement la réalité chronologique complète,
    // même si cela révèle après coup que l'opération récente avait, elle, été saisie sur un stock déjà insuffisant.
    assert.equal(await stockA(), -35);
  } finally { server.close(); }
});
