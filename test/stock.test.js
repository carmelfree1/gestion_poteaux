import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createService, AppError } from '../src/service.js';
import { creerComptes, importer } from '../src/seed.js';

function setup() {
  const db = openDb(':memory:');
  const events = [];
  const svc = createService(db, { notify: (e) => { events.push(e); return 1; } });
  creerComptes(db, { super_admin: 'xxxxxxxx', admin: 'xxxxxxxx' });
  const u = (role) => db.prepare('SELECT * FROM users WHERE role=?').get(role);
  // Deux roles seulement : les prestataires n'ont pas de compte. Alias conserves pour la lisibilite des scenarios.
  const admin = u('admin');
  const users = { sup: u('super_admin'), admin, odoo: admin, terrain: admin, agent: admin };
  const P = {};
  for (const n of ['ALPHA', 'BETA']) P[n] = Number(db.prepare('INSERT INTO prestataires(nom) VALUES (?)').run(n).lastInsertRowid);
  return { db, svc, users, P, events };
}
const stock = (s, id) => s.stockPrest(id);
const rejette = (fn, code) => assert.throws(fn, (e) => e instanceof AppError && (!code || e.code === code));

test('1. implantation : 50 - 12 = 38', () => {
  const { svc, users, P } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 50);
  svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 12 });
  assert.equal(stock(svc, P.ALPHA), 38);
});

test('1b. implantation supérieure au stock refusée, rien d\'enregistré', () => {
  const { svc, users, P, db } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 10);
  const n = db.prepare('SELECT COUNT(*) n FROM ops').get().n;
  rejette(() => svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 11 }), 'STOCK_INSUFFISANT');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ops').get().n, n);
  assert.equal(stock(svc, P.ALPHA), 10);
});

test('1c. double validation (même clé) comptée une seule fois', () => {
  const { svc, users, P } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 50);
  const b = { prestataire_id: P.ALPHA, quantite: 12, cle: 'abc' };
  svc.implantation(users.agent, b);
  assert.equal(svc.implantation(users.agent, b).doublon, true);
  assert.equal(stock(svc, P.ALPHA), 38);
});

test('2. ravitaillement depuis Odoo : Odoo 500->400, terrain +100, total inchangé', () => {
  const { svc, users, P } = setup();
  svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  svc.stockInitial(users.admin, P.ALPHA, 0);
  const total = () => svc.odooState().disponible + svc.stocks().reduce((a, s) => a + s.stock, 0);
  const avant = total();
  svc.ravitaillement(users.terrain, { prestataire_id: P.ALPHA, quantite: 100, source: 'ODOO' });
  assert.equal(svc.odooState().disponible, 400);
  assert.equal(stock(svc, P.ALPHA), 100);
  assert.equal(total(), avant);
});

test('2b. ravitaillement externe : Odoo inchangé', () => {
  const { svc, users, P } = setup();
  svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 30, source: 'EXTERNE' });
  assert.equal(svc.odooState().disponible, 500);
  assert.equal(stock(svc, P.BETA), 30);
});

test('2c. ravitaillement Odoo supérieur au stock Odoo : refusé en bloc', () => {
  const { svc, users, P } = setup();
  svc.majOdoo(users.odoo, { valeur: 50, date_releve: '2026-10-19' });
  rejette(() => svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 60, source: 'ODOO' }), 'STOCK_INSUFFISANT');
  assert.equal(stock(svc, P.BETA), 0);
  assert.equal(svc.odooState().disponible, 50);
});

test('3. transfert ALPHA 100 -> BETA 20, total terrain inchangé', () => {
  const { svc, users, P } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 100);
  svc.stockInitial(users.admin, P.BETA, 5);
  svc.transfert(users.terrain, { donneur_id: P.ALPHA, receveur_id: P.BETA, quantite: 20 });
  assert.equal(stock(svc, P.ALPHA), 80);
  assert.equal(stock(svc, P.BETA), 25);
  rejette(() => svc.transfert(users.terrain, { donneur_id: P.BETA, receveur_id: P.BETA, quantite: 1 }), 'TRANSFERT');
  rejette(() => svc.transfert(users.terrain, { donneur_id: P.BETA, receveur_id: P.ALPHA, quantite: 999 }), 'STOCK_INSUFFISANT');
});

test('4-6. prêt 40, restitution 15, restitution finale 25', () => {
  const { svc, users } = setup();
  svc.majOdoo(users.odoo, { valeur: 300, date_releve: '2026-10-19' });
  const { pret_id } = svc.pret(users.odoo, { beneficiaire: 'Superviseur A', quantite: 40 });
  assert.equal(svc.odooState().disponible, 260);
  assert.equal(svc.listPrets()[0].reste, 40);
  svc.retourPret(users.odoo, pret_id, { quantite: 15 });
  assert.equal(svc.odooState().disponible, 275);
  assert.equal(svc.listPrets()[0].reste, 25);
  assert.equal(svc.listPrets()[0].statut, 'EN COURS');
  rejette(() => svc.retourPret(users.odoo, pret_id, { quantite: 26 }), 'RETOUR');
  svc.retourPret(users.odoo, pret_id, { quantite: 25 });
  assert.equal(svc.odooState().disponible, 300);
  assert.equal(svc.listPrets()[0].reste, 0);
  assert.equal(svc.listPrets()[0].statut, 'RESTITUÉ');
});

test('7. nouvelle référence Odoo 500 -> 460 : pas de double déduction, ancienne valeur conservée', () => {
  const { svc, users, P, db } = setup();
  svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 40, source: 'ODOO' }); // Odoo 460 calculé
  const r = svc.majOdoo(users.odoo, { valeur: 460, date_releve: '2026-10-20' });
  assert.equal(r.ancienne_valeur, 460);
  assert.equal(r.ecart, 0);
  assert.equal(svc.odooState().disponible, 460); // le ravitaillement de 40 n'est pas redéduit
  svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 10, source: 'ODOO' });
  assert.equal(svc.odooState().disponible, 450);
  const refs = svc.listRefs();
  assert.equal(refs.length, 2);
  assert.equal(refs[1].valeur, 500); // ancienne référence conservée
  assert.throws(() => db.prepare('UPDATE refs_odoo SET valeur=1').run());
  assert.throws(() => db.prepare('DELETE FROM lignes').run());
});

test('7b. relevé antérieur à des mouvements déjà enregistrés : rapprochement exigé', () => {
  const { svc, users, P } = setup();
  svc.majOdoo(users.odoo, { valeur: 500, date_releve: '2026-10-19' });
  svc.ravitaillement(users.terrain, { prestataire_id: P.BETA, quantite: 40, source: 'ODOO' });
  const demande = { valeur: 470, date_releve: '2026-10-19', heure_releve: '00:00' };
  rejette(() => svc.majOdoo(users.odoo, demande), 'RAPPROCHEMENT');
  svc.majOdoo(users.odoo, { ...demande, rapprochement: 'posterieurs' });
  assert.equal(svc.odooState().disponible, 430); // 470 - 40 postérieur
  assert.equal(svc.listRefs().length, 2);
});

test('8. alerte critique : 25 -> 20 une alerte, pas de doublon, nouvelle alerte après remontée', () => {
  const { svc, users, P, events } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 25);
  svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 5 }); // 20
  assert.equal(svc.listAlertes().length, 1);
  assert.match(svc.listAlertes()[0].message, /ALPHA : 20 poteaux restants/);
  assert.equal(events.filter((e) => e.type === 'alerte').length, 1);
  svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 3 }); // 17 : déjà critique
  svc.dashboard(); svc.stocks(); // lectures répétées
  assert.equal(svc.listAlertes().length, 1);
  svc.ravitaillement(users.terrain, { prestataire_id: P.ALPHA, quantite: 50, source: 'EXTERNE' }); // 67
  svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 50 }); // 17
  assert.equal(svc.listAlertes().length, 2);
});

test('8b. alerte initiale pour un stock déjà critique, sans doublon', () => {
  const { svc, users, P } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 6);
  assert.equal(svc.alertesInitiales(users.admin).length, 2); // ALPHA (6) et BETA (0)
  assert.equal(svc.alertesInitiales(users.admin).length, 0);
});

test('9. concurrence : deux demandes se partagent un stock insuffisant, jamais de négatif', async () => {
  const { svc, users, P } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 10);
  const essais = await Promise.allSettled([
    Promise.resolve().then(() => svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 7, cle: 'u1' })),
    Promise.resolve().then(() => svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 7, cle: 'u2' })),
  ]);
  assert.equal(essais.filter((e) => e.status === 'fulfilled').length, 1);
  assert.equal(stock(svc, P.ALPHA), 3);
  assert.deepEqual(svc.verifier(), { incoherences: [], negatifs: [] });
});

test('9b. concurrence réelle entre deux connexions SQLite : une seule passe', async () => {
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'poteaux-'));
  const f = join(dir, 't.db');
  const db1 = openDb(f), db2 = openDb(f);
  const s1 = createService(db1), s2 = createService(db2);
  creerComptes(db1, { admin: 'xxxxxxxx' });
  const admin = db1.prepare("SELECT * FROM users WHERE role='admin'").get(), agent = admin;
  const pid = Number(db1.prepare("INSERT INTO prestataires(nom) VALUES ('X')").run().lastInsertRowid);
  s1.stockInitial(admin, pid, 10);
  const r = [];
  for (const [s, k] of [[s1, 'a'], [s2, 'b']]) {
    try { s.implantation(agent, { prestataire_id: pid, quantite: 7, cle: k }); r.push('ok'); } catch (e) { r.push(e.code); }
  }
  assert.deepEqual(r.sort(), ['STOCK_INSUFFISANT', 'ok']);
  assert.equal(s2.stockPrest(pid), 3);
});

test('10. permissions : sans compte ou sans droit, tout est refusé côté serveur', () => {
  const { svc, users, P } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 50);
  // pas de compte (ex. un prestataire) : aucune opération
  rejette(() => svc.implantation(null, { prestataire_id: P.ALPHA, quantite: 1 }), 'INTERDIT');
  rejette(() => svc.ravitaillement({ role: 'prestataire' }, { prestataire_id: P.ALPHA, quantite: 1 }), 'INTERDIT');
  rejette(() => svc.majOdoo(undefined, { valeur: 10, date_releve: '2026-10-19' }), 'INTERDIT');
  // l'administrateur ne gère ni comptes, ni prestataires, ni audit
  rejette(() => svc.creerUtilisateur(users.admin, { nom: 'a', email: 'a@b.c', role: 'admin', mot_de_passe: '12345678' }), 'INTERDIT');
  rejette(() => svc.ajouterPrestataire(users.admin, 'X'), 'INTERDIT');
  rejette(() => svc.listConnexions(users.admin), 'INTERDIT');
  assert.equal(stock(svc, P.ALPHA), 50);
});

test('seuls super_admin et admin existent', () => {
  const { svc, users, db } = setup();
  rejette(() => svc.creerUtilisateur(users.sup, { nom: 'A', email: 'a@x.test', role: 'agent', mot_de_passe: '12345678' }), 'USER');
  rejette(() => svc.creerUtilisateur(users.sup, { nom: 'A', email: 'a@x.test', role: 'lecteur', mot_de_passe: '12345678' }), 'USER');
  assert.throws(() => db.prepare("UPDATE users SET role='agent'").run());
  svc.creerUtilisateur(users.sup, { nom: 'A', email: 'a@x.test', role: 'admin', mot_de_passe: '12345678' });
});

test('migration : ancienne base à 6 rôles -> les rôles métier deviennent admin, données conservées', async () => {
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const f = join(mkdtempSync(join(tmpdir(), 'poteaux-')), 'old.db');
  const old = new DatabaseSync(f);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('super_admin','admin','gest_odoo','gest_terrain','agent','lecteur')),
    pass_hash TEXT NOT NULL, actif INTEGER NOT NULL DEFAULT 1, son INTEGER NOT NULL DEFAULT 1, alertes INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO users(nom,email,role,pass_hash) VALUES ('S','s@x','super_admin','h'),('A','a@x','admin','h'),('G','g@x','gest_odoo','h'),('L','l@x','lecteur','h');`);
  old.close();
  const db = openDb(f);
  assert.deepEqual(db.prepare('SELECT role FROM users ORDER BY id').all().map((r) => r.role), ['super_admin', 'admin', 'admin', 'admin']);
  assert.throws(() => db.prepare("UPDATE users SET role='agent'").run());
  openDb(f); // idempotent
});

test('contrepassation : correction tracée, rien de supprimé, motif obligatoire', () => {
  const { svc, users, P, db } = setup();
  svc.stockInitial(users.admin, P.ALPHA, 50);
  const { op_id } = svc.implantation(users.agent, { prestataire_id: P.ALPHA, quantite: 12 });
  rejette(() => svc.annuler(users.agent, op_id, ''), 'MOTIF');
  svc.annuler(users.agent, op_id, 'Erreur de saisie');
  assert.equal(stock(svc, P.ALPHA), 50);
  rejette(() => svc.annuler(users.agent, op_id, 'encore'), 'OP');
  assert.equal(db.prepare("SELECT statut FROM ops WHERE id=?").get(op_id).statut, 'ANNULE');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ops WHERE type='IMPLANTATION'").get().n, 1);
  assert.deepEqual(svc.verifier(), { incoherences: [], negatifs: [] });
});

test('prêt : annulation puis régularisation exigeant un motif', () => {
  const { svc, users, P } = setup();
  svc.majOdoo(users.odoo, { valeur: 100, date_releve: '2026-10-19' });
  const { op_id } = svc.pret(users.odoo, { beneficiaire: 'S', quantite: 10 });
  svc.annuler(users.odoo, op_id, 'erreur');
  assert.equal(svc.odooState().disponible, 100);
  rejette(() => svc.regularisation(users.admin, { cible: 'TERRAIN', prestataire_id: P.BETA, delta: 5, motif: '' }), 'MOTIF');
  svc.regularisation(users.admin, { cible: 'TERRAIN', prestataire_id: P.BETA, delta: 5, motif: 'inventaire' });
  assert.equal(stock(svc, P.BETA), 5);
});

test('11. import : doublons contrôlés, valeurs manquantes rejetées, rien inventé', () => {
  const { db, svc } = setup();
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
  const r1 = importer(db, data);
  assert.equal(r1.importees.length, 1);
  assert.equal(r1.rejetees.length, 3); // stock initial BBB, ZZZ, date manquante
  assert.ok(r1.a_verifier.length >= 1);
  const aaa = db.prepare("SELECT id FROM prestataires WHERE nom='AAA'").get().id;
  assert.equal(svc.stockPrest(aaa), 30);
  const r2 = importer(db, data); // second import : rien n'est compté deux fois
  assert.equal(r2.importees.length, 0);
  assert.equal(svc.stockPrest(aaa), 30);
  assert.equal(svc.odooState().disponible, 150);
});

test('super admin : seul lui gère comptes et prestataires ; l\'admin ne le peut plus', () => {
  const { svc, users } = setup();
  const nouveau = { nom: 'N', email: 'n@x.test', role: 'admin', mot_de_passe: '12345678' };
  rejette(() => svc.creerUtilisateur(users.admin, nouveau), 'INTERDIT');
  rejette(() => svc.ajouterPrestataire(users.admin, 'NOUVEAU'), 'INTERDIT');
  rejette(() => svc.majUtilisateur(users.admin, users.agent.id, { role: 'admin' }), 'INTERDIT');
  rejette(() => svc.listConnexions(users.admin), 'INTERDIT');
  rejette(() => svc.listAudit(users.admin), 'INTERDIT');
  const { id } = svc.creerUtilisateur(users.sup, nouveau);
  assert.ok(id);
  svc.ajouterPrestataire(users.sup, 'nouveau prest');
  assert.ok(svc.stocks().some((s) => s.nom === 'NOUVEAU PREST'));
  assert.ok(svc.listAudit(users.sup).some((a) => a.action === 'USER_CREE' && JSON.parse(a.detail).email === 'n@x.test'));
  assert.ok(svc.listAudit(users.sup).some((a) => a.action === 'PRESTATAIRE_AJOUTE'));
  // le super admin conserve les droits opérationnels
  assert.ok(svc.can(users.sup, 'implantation') && svc.can(users.sup, 'super') && !svc.can(users.admin, 'super'));
});

test('super admin : protections (dernier super admin, auto-désactivation, rôle invalide)', () => {
  const { svc, users } = setup();
  rejette(() => svc.majUtilisateur(users.sup, users.sup.id, { role: 'admin' }), 'USER');
  rejette(() => svc.majUtilisateur(users.sup, users.sup.id, { actif: false }), 'USER');
  rejette(() => svc.majUtilisateur(users.sup, users.agent.id, { role: 'root' }), 'USER');
  svc.majUtilisateur(users.sup, users.agent.id, { role: 'super_admin' });
  svc.majUtilisateur(users.sup, users.agent.id, { role: 'admin' });
  const { id } = svc.creerUtilisateur(users.sup, { nom: 'S2', email: 's2@x.test', role: 'super_admin', mot_de_passe: '12345678' });
  const s2 = { id, role: 'super_admin' };
  svc.majUtilisateur(s2, users.sup.id, { actif: false }); // possible : il reste s2
  rejette(() => svc.majUtilisateur(s2, id, { role: 'admin' }), 'USER'); // dernier super admin actif protégé
});

test('audit des connexions et révocation de sessions', () => {
  const { svc, users, db } = setup();
  svc.logConnexion('ECHEC', { email: 'x@y.z', ip: '1.2.3.4', appareil: 'test', detail: 'compte inconnu' });
  svc.logConnexion('CONNEXION', { email: users.agent.email, user_id: users.agent.id, ip: '1.2.3.4' });
  db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES (?,?,?)').run('tok', users.agent.id, Date.now() + 1e6);
  assert.equal(svc.listSessions(users.sup)[0].sessions, 1);
  assert.equal(svc.revoquerSessions(users.sup, users.agent.id).revoquees, 1);
  const ev = svc.listConnexions(users.sup).map((c) => c.evenement);
  assert.ok(ev.includes('ECHEC') && ev.includes('CONNEXION') && ev.includes('SESSION_REVOQUEE'));
  assert.equal(svc.listConnexions(users.sup, { evenement: 'ECHEC' }).length, 1);
  assert.throws(() => db.prepare("INSERT INTO connexions(ts,evenement) VALUES ('x','INCONNU')").run());
});
