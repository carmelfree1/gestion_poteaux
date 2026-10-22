import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createService, AppError } from '../src/service.js';
import { creerComptes, importer } from '../src/seed.js';
import { baseVide, fermerBase, enPostgresReel, urlTest } from './helpers.js';

after(fermerBase);

async function setup() {
  const db = await baseVide();
  const events = [];
  const svc = createService(db, { notify: (e) => { events.push(e); return 1; }, modificateur: 'admin@local.test' }); // regul_terrain : réservé au compte désigné
  await creerComptes(db, { super_admin: 'xxxxxxxxxx', admin: 'xxxxxxxxxx' });
  const u = (role) => db.get('SELECT * FROM users WHERE role=?', role);
  // Deux roles seulement : les prestataires n'ont pas de compte. Alias conserves pour la lisibilite des scenarios.
  const admin = await u('admin');
  const users = { sup: await u('super_admin'), admin, odoo: admin, terrain: admin, agent: admin };
  const P = {};
  for (const n of ['ALPHA', 'BETA']) P[n] = await db.insert('INSERT INTO prestataires(nom) VALUES (?)', n);
  return { db, svc, users, P, events };
}
const stock = (s, id) => s.stockPrest(id);
const rejette = (promesse, code) => assert.rejects(promesse, (e) => e instanceof AppError && (!code || e.code === code));
const compte = async (db, sql, ...p) => (await db.get(sql, ...p)).n;

test('1. implantation : 50 - 12 = 38', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 50);
  await svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 12 });
  assert.equal(await stock(svc, P.ALPHA), 38);
});

test('1b. implantation supérieure au stock refusée, rien d\'enregistré', async () => {
  const { svc, users, P, db } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 10);
  const n = await compte(db, 'SELECT COUNT(*) n FROM ops');
  await rejette(svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 11 }), 'STOCK_INSUFFISANT');
  assert.equal(await compte(db, 'SELECT COUNT(*) n FROM ops'), n);
  assert.equal(await stock(svc, P.ALPHA), 10);
});

test('1c. double validation (même clé) comptée une seule fois', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 50);
  const b = { prestataire_id: P.ALPHA, quantite: 12, cle: 'abc' };
  await svc.implantation(users.agent, b);
  assert.equal((await svc.implantation(users.agent, b)).doublon, true);
  assert.equal(await stock(svc, P.ALPHA), 38);
});

test('2. ravitaillement depuis Odoo : Odoo 500->400, terrain +100, total inchangé', async () => {
  const { svc, users, P } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  await svc.stockInitial(users.admin, P.ALPHA, 0);
  const total = async () => (await svc.odooState()).disponible + (await svc.stocks()).reduce((a, s) => a + s.stock, 0);
  const avant = await total();
  await svc.ravitaillement(users.terrain, { prestataire_id: P.ALPHA, quantite: 100, source: 'ODOO' });
  assert.equal((await svc.odooState()).disponible, 400);
  assert.equal(await stock(svc, P.ALPHA), 100);
  assert.equal(await total(), avant);
});

test('2b. ravitaillement externe : Odoo inchangé', async () => {
  const { svc, users, P } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  await svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 30, source: 'EXTERNE' });
  assert.equal((await svc.odooState()).disponible, 500);
  assert.equal(await stock(svc, P.BETA), 30);
});

test('2c. ravitaillement Odoo supérieur au stock Odoo : refusé en bloc', async () => {
  const { svc, users, P } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 50, date_releve: '2026-10-19' });
  await rejette(svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 60, source: 'ODOO' }), 'STOCK_INSUFFISANT');
  assert.equal(await stock(svc, P.BETA), 0);
  assert.equal((await svc.odooState()).disponible, 50);
});

test('3. transfert ALPHA 100 -> BETA 20, total terrain inchangé', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 100);
  await svc.stockInitial(users.admin, P.BETA, 5);
  await svc.transfert(users.terrain, { donneur_id: P.ALPHA, receveur_id: P.BETA, quantite: 20 });
  assert.equal(await stock(svc, P.ALPHA), 80);
  assert.equal(await stock(svc, P.BETA), 25);
  await rejette(svc.transfert(users.terrain, { donneur_id: P.BETA, receveur_id: P.BETA, quantite: 1 }), 'TRANSFERT');
  await rejette(svc.transfert(users.terrain, { donneur_id: P.BETA, receveur_id: P.ALPHA, quantite: 999 }), 'STOCK_INSUFFISANT');
});

test('4-6. prêt 40, restitution 15, restitution finale 25', async () => {
  const { svc, users } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 300, date_releve: '2026-10-19' });
  const { pret_id } = await svc.pret(users.odoo, { beneficiaire: 'Superviseur A', activite: 'Prod FTTH', quantite: 40 });
  assert.equal((await svc.odooState()).disponible, 260);
  assert.equal((await svc.listPrets())[0].reste, 40);
  await svc.retourPret(users.odoo, pret_id, { quantite: 15 });
  assert.equal((await svc.odooState()).disponible, 275);
  assert.equal((await svc.listPrets())[0].reste, 25);
  assert.equal((await svc.listPrets())[0].statut, 'EN COURS');
  await rejette(svc.retourPret(users.odoo, pret_id, { quantite: 26 }), 'RETOUR');
  await svc.retourPret(users.odoo, pret_id, { quantite: 25 });
  assert.equal((await svc.odooState()).disponible, 300);
  assert.equal((await svc.listPrets())[0].reste, 0);
  assert.equal((await svc.listPrets())[0].statut, 'RESTITUÉ');
});

test('7. nouvelle référence Odoo 500 -> 460 : pas de double déduction, ancienne valeur conservée', async () => {
  const { svc, users, P, db } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  await svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 40, source: 'ODOO' }); // Odoo 460 calculé
  const r = await svc.majOdoo(users.odoo, { valeur: 460, date_releve: '2026-10-20' });
  assert.equal(r.ancienne_valeur, 460);
  assert.equal(r.ecart, 0);
  assert.equal((await svc.odooState()).disponible, 460); // le ravitaillement de 40 n'est pas redéduit
  await svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 10, source: 'ODOO' });
  assert.equal((await svc.odooState()).disponible, 450);
  const refs = await svc.listRefs();
  assert.equal(refs.length, 2);
  assert.equal(refs[1].valeur, 500); // ancienne référence conservée
  await assert.rejects(db.run('UPDATE refs_odoo SET valeur=1'), /immuable/);
  await assert.rejects(db.run('DELETE FROM lignes'), /immuable/);
});

test('7b. relevé antérieur à des mouvements déjà enregistrés : rapprochement exigé', async () => {
  const { svc, users, P } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  await svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 40, source: 'ODOO' });
  const demande = { valeur: 470, date_releve: '2026-10-19', heure_releve: '00:00' };
  await rejette(svc.majOdoo(users.odoo, demande), 'RAPPROCHEMENT');
  await svc.majOdoo(users.odoo, { ...demande, rapprochement: 'posterieurs' });
  assert.equal((await svc.odooState()).disponible, 430); // 470 - 40 postérieur
  assert.equal((await svc.listRefs()).length, 2);
});

test('8. alerte critique : 25 -> 20 une alerte, pas de doublon, nouvelle alerte après remontée', async () => {
  const { svc, users, P, events } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 25);
  await svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 5 }); // 20
  assert.equal((await svc.listAlertes()).length, 1);
  assert.match((await svc.listAlertes())[0].message, /ALPHA : 20 poteaux restants/);
  assert.equal(events.filter((e) => e.type === 'alerte').length, 1);
  await svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 3 }); // 17 : déjà critique
  await svc.dashboard(); await svc.stocks(); // lectures répétées
  assert.equal((await svc.listAlertes()).length, 1);
  await svc.ravitaillement(users.terrain, { prestataire_id: P.ALPHA, quantite: 50, source: 'EXTERNE' }); // 67
  await svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 50 }); // 17
  assert.equal((await svc.listAlertes()).length, 2);
});

test('8b. alerte initiale pour un stock déjà critique, sans doublon', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 6);
  assert.equal((await svc.alertesInitiales(users.admin)).length, 2); // ALPHA (6) et BETA (0)
  assert.equal((await svc.alertesInitiales(users.admin)).length, 0);
});

test('9. concurrence : deux demandes se partagent un stock insuffisant, jamais de négatif', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 10);
  const essais = await Promise.allSettled([
    svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 7, cle: 'u1' }),
    svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 7, cle: 'u2' }),
  ]);
  assert.equal(essais.filter((e) => e.status === 'fulfilled').length, 1);
  assert.equal(await stock(svc, P.ALPHA), 3);
  assert.deepEqual(await svc.verifier(), { incoherences: [], negatifs: [] });
});

test('9b. concurrence réelle : 12 demandes simultanées sur 2 connexions PostgreSQL, jamais de négatif',
  { skip: enPostgresReel() ? false : 'nécessite DATABASE_URL_TEST (serveur PostgreSQL réel)' }, async () => {
    const { svc, users, P } = await setup();
    const db2 = await openDb(urlTest()); // deuxième pool : vraies connexions concurrentes
    const svc2 = createService(db2);
    try {
      await svc.stockInitial(users.admin, P.ALPHA, 50);
      const jobs = Array.from({ length: 12 }, (_, i) => (i % 2 ? svc : svc2).implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 7, cle: 'c' + i, doublon_confirme: true }));
      const res = await Promise.allSettled(jobs);
      assert.equal(res.filter((r) => r.status === 'fulfilled').length, 7); // 7 x 7 = 49 <= 50 < 56
      assert.equal(await stock(svc, P.ALPHA), 1);
      assert.deepEqual(await svc.verifier(), { incoherences: [], negatifs: [] });
    } finally { await db2.close(); }
  });

test('10. permissions : sans compte ou sans droit, tout est refusé côté serveur', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 50);
  // pas de compte (ex. un prestataire) : aucune opération
  await rejette(svc.implantation(null, { prestataire_id: P.ALPHA, quantite: 1 }), 'INTERDIT');
  await rejette(svc.ravitaillement({ role: 'prestataire' }, { prestataire_id: P.ALPHA, quantite: 1 }), 'INTERDIT');
  await rejette(svc.majOdoo(undefined, { valeur: 10, date_releve: '2026-10-19' }), 'INTERDIT');
  // l'administrateur ne gère ni comptes, ni prestataires, ni audit
  await rejette(svc.creerUtilisateur(users.admin, { nom: 'a', email: 'a@b.c', role: 'admin', mot_de_passe: '1234567890' }), 'INTERDIT');
  await rejette(svc.ajouterPrestataire(users.admin, 'X'), 'INTERDIT');
  await rejette(svc.listConnexions(users.admin), 'INTERDIT');
  assert.equal(await stock(svc, P.ALPHA), 50);
});

test('seuls super_admin et admin existent', async () => {
  const { svc, users, db } = await setup();
  await rejette(svc.creerUtilisateur(users.sup, { nom: 'A', email: 'a@x.test', role: 'agent', mot_de_passe: '1234567890' }), 'USER');
  await rejette(svc.creerUtilisateur(users.sup, { nom: 'A', email: 'a@x.test', role: 'lecteur', mot_de_passe: '1234567890' }), 'USER');
  await assert.rejects(db.run("UPDATE users SET role='agent'")); // contrainte CHECK de la base
  await svc.creerUtilisateur(users.sup, { nom: 'A', email: 'a@x.test', role: 'admin', mot_de_passe: '1234567890' });
  await rejette(svc.creerUtilisateur(users.sup, { nom: 'A2', email: 'A@x.test', role: 'admin', mot_de_passe: '1234567890' }), 'USER'); // e-mail déjà pris (casse ignorée)
});

test('contrepassation : correction tracée, rien de supprimé, motif obligatoire', async () => {
  const { svc, users, P, db } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 50);
  const { op_id } = await svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 12 });
  await rejette(svc.annuler(users.agent, op_id, ''), 'MOTIF');
  await svc.annuler(users.agent, op_id, 'Erreur de saisie');
  assert.equal(await stock(svc, P.ALPHA), 50);
  await rejette(svc.annuler(users.agent, op_id, 'encore'), 'OP');
  assert.equal((await db.get('SELECT statut FROM ops WHERE id=?', op_id)).statut, 'ANNULE');
  assert.equal(await compte(db, "SELECT COUNT(*) n FROM ops WHERE type='IMPLANTATION'"), 1);
  assert.deepEqual(await svc.verifier(), { incoherences: [], negatifs: [] });
});

test('prêt : annulation puis régularisation exigeant un motif', async () => {
  const { svc, users, P } = await setup();
  await svc.majOdoo(users.odoo, { valeur: 100, date_releve: '2026-10-19' });
  const { op_id } = await svc.pret(users.odoo, { beneficiaire: 'S', activite: 'Derco', quantite: 10 });
  await svc.annuler(users.odoo, op_id, 'erreur');
  assert.equal((await svc.odooState()).disponible, 100);
  await rejette(svc.regularisation(users.admin, { cible: 'TERRAIN', prestataire_id: P.BETA, delta: 5, motif: '' }), 'MOTIF');
  await svc.regularisation(users.admin, { cible: 'TERRAIN', prestataire_id: P.BETA, delta: 5, motif: 'inventaire' });
  assert.equal(await stock(svc, P.BETA), 5);
});

test('11. import : doublons contrôlés, valeurs manquantes rejetées, rien inventé', async () => {
  const { db, svc } = await setup();
  const data = {
    prestataires: [{ nom: 'AAA', stock_initial: 10 }, { nom: 'BBB', stock_initial: null }],
    odoo: { valeur: 150, date_releve: '2026-10-19' },
    mouvements: [
      { ligne: 5, date: '2026-10-19', prestataire: 'AAA', type: 'RAVITAILLEMENT', quantite: 20 },
      { ligne: 6, date: '2026-10-19', prestataire: 'AAA', type: 'RAVITAILLEMENT', quantite: 20 }, // doublon
      { ligne: 7, date: '2026-10-19', prestataire: 'ZZZ', type: 'RAVITAILLEMENT', quantite: 5 }, // inconnu
      { ligne: 8, date: null, prestataire: 'AAA', type: 'IMPLANTATION', quantite: 5 }, // date manquante
    ],
  };
  const r1 = await importer(db, data);
  assert.equal(r1.importees.length, 1);
  assert.equal(r1.rejetees.length, 3); // stock initial BBB, ZZZ, date manquante
  assert.ok(r1.a_verifier.length >= 1);
  const aaa = (await db.get("SELECT id FROM prestataires WHERE nom='AAA'")).id;
  assert.equal(await svc.stockPrest(aaa), 30);
  const r2 = await importer(db, data); // second import : rien n'est compté deux fois
  assert.equal(r2.importees.length, 0);
  assert.equal(await svc.stockPrest(aaa), 30);
  assert.equal((await svc.odooState()).disponible, 150);
});

test('super admin : seul lui gère comptes et prestataires ; l\'admin ne le peut plus', async () => {
  const { svc, users } = await setup();
  const nouveau = { nom: 'N', email: 'n@x.test', role: 'admin', mot_de_passe: '1234567890' };
  await rejette(svc.creerUtilisateur(users.admin, nouveau), 'INTERDIT');
  await rejette(svc.ajouterPrestataire(users.admin, 'NOUVEAU'), 'INTERDIT');
  await rejette(svc.majUtilisateur(users.admin, users.agent.id, { role: 'admin' }), 'INTERDIT');
  await rejette(svc.listConnexions(users.admin), 'INTERDIT');
  await rejette(svc.listAudit(users.admin), 'INTERDIT');
  const { id } = await svc.creerUtilisateur(users.sup, nouveau);
  assert.ok(id);
  await svc.ajouterPrestataire(users.sup, 'nouveau prest');
  assert.ok((await svc.stocks()).some((s) => s.nom === 'NOUVEAU PREST'));
  await rejette(svc.ajouterPrestataire(users.sup, 'Nouveau Prest'), 'PRESTATAIRE'); // doublon
  const audit = await svc.listAudit(users.sup);
  assert.ok(audit.some((a) => a.action === 'USER_CREE' && JSON.parse(a.detail).email === 'n@x.test'));
  assert.ok(audit.some((a) => a.action === 'PRESTATAIRE_AJOUTE'));
  // le super admin conserve les droits opérationnels
  assert.ok(svc.can(users.sup, 'implantation') && svc.can(users.sup, 'super') && !svc.can(users.admin, 'super'));
});

test('super admin : protections (dernier super admin, auto-désactivation, rôle invalide)', async () => {
  const { svc, users } = await setup();
  await rejette(svc.majUtilisateur(users.sup, users.sup.id, { role: 'admin' }), 'USER');
  await rejette(svc.majUtilisateur(users.sup, users.sup.id, { actif: false }), 'USER');
  await rejette(svc.majUtilisateur(users.sup, users.agent.id, { role: 'root' }), 'USER');
  await svc.majUtilisateur(users.sup, users.agent.id, { role: 'super_admin' });
  await svc.majUtilisateur(users.sup, users.agent.id, { role: 'admin' });
  const { id } = await svc.creerUtilisateur(users.sup, { nom: 'S2', email: 's2@x.test', role: 'super_admin', mot_de_passe: '1234567890' });
  const s2 = { id, role: 'super_admin' };
  await svc.majUtilisateur(s2, users.sup.id, { actif: false }); // possible : il reste s2
  await rejette(svc.majUtilisateur(s2, id, { role: 'admin' }), 'USER'); // dernier super admin actif protégé
});

test('identifiants invalides : refus propre, jamais d\'erreur de base de données', async () => {
  const { svc, users } = await setup();
  for (const mauvais of ['abc', '99999999999', '-4', 'NaN', null])
    await rejette(svc.majUtilisateur(users.sup, mauvais, { nom: 'x' }), 'USER');
  await rejette(svc.implantation(users.agent, { prestataire_id: '99999999999', quantite: 1 }), 'PRESTATAIRE');
  await rejette(svc.annuler(users.agent, 'abc', 'x'), 'OP');
  assert.deepEqual(await svc.history({ prestataire_id: '99999999999', user_id: 'abc' }), []);
});

test('audit des connexions et révocation de sessions', async () => {
  const { svc, users, db } = await setup();
  await svc.logConnexion('ECHEC', { email: 'x@y.z', ip: '1.2.3.4', appareil: 'test', detail: 'compte inconnu' });
  await svc.logConnexion('CONNEXION', { email: users.agent.email, user_id: users.agent.id, ip: '1.2.3.4' });
  await db.run('INSERT INTO sessions(token,user_id,expires) VALUES (?,?,?)', 'tok', users.agent.id, Date.now() + 1e6);
  assert.equal((await svc.listSessions(users.sup))[0].sessions, 1);
  assert.equal((await svc.revoquerSessions(users.sup, users.agent.id)).revoquees, 1);
  const ev = (await svc.listConnexions(users.sup)).map((c) => c.evenement);
  assert.ok(ev.includes('ECHEC') && ev.includes('CONNEXION') && ev.includes('SESSION_REVOQUEE'));
  assert.equal((await svc.listConnexions(users.sup, { evenement: 'ECHEC' })).length, 1);
  assert.equal((await svc.listConnexions(users.sup, { q: 'X@Y' })).length, 1); // recherche insensible à la casse
  await assert.rejects(db.run("INSERT INTO connexions(ts,evenement) VALUES (now(),'INCONNU')"));
});

test('types de données : entiers et dates comme avant (nombres et chaînes ISO)', async () => {
  const { svc, users, P } = await setup();
  await svc.stockInitial(users.admin, P.ALPHA, 40);
  const [h] = await svc.history({ limit: 1 });
  assert.equal(typeof h.id, 'number');
  assert.match(h.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const d = await svc.dashboard();
  assert.equal(typeof d.terrain.total, 'number');
  assert.equal(d.terrain.total, 40);
  assert.equal(typeof d.indicateurs.mois, 'number');
});
