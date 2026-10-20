import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, nom TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('super_admin','admin')),
  pass_hash TEXT NOT NULL, actif INTEGER NOT NULL DEFAULT 1,
  son INTEGER NOT NULL DEFAULT 1, alertes INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prestataires (
  id INTEGER PRIMARY KEY, nom TEXT NOT NULL UNIQUE, actif INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS params (cle TEXT PRIMARY KEY, valeur TEXT NOT NULL);

-- Points de reference du stock Odoo (jamais modifies ni supprimes)
CREATE TABLE IF NOT EXISTS refs_odoo (
  id INTEGER PRIMARY KEY, valeur INTEGER NOT NULL CHECK (valeur >= 0),
  date_releve TEXT NOT NULL, ts TEXT NOT NULL, motif TEXT,
  user_id INTEGER REFERENCES users(id),
  ancienne_valeur INTEGER, ecart INTEGER
);

-- Journal des operations (une operation = une ou plusieurs lignes, toujours ensemble)
CREATE TABLE IF NOT EXISTS ops (
  id INTEGER PRIMARY KEY, cle TEXT UNIQUE,
  type TEXT NOT NULL, ts TEXT NOT NULL, date_op TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id), commentaire TEXT, reference_doc TEXT,
  statut TEXT NOT NULL DEFAULT 'VALIDE' CHECK (statut IN ('VALIDE','ANNULE')),
  op_origine INTEGER REFERENCES ops(id), annulee_par INTEGER REFERENCES ops(id),
  pret_id INTEGER, ref_odoo_id INTEGER REFERENCES refs_odoo(id)
);
CREATE TABLE IF NOT EXISTS lignes (
  id INTEGER PRIMARY KEY, op_id INTEGER NOT NULL REFERENCES ops(id),
  scope TEXT NOT NULL CHECK (scope IN ('TERRAIN','ODOO')),
  prestataire_id INTEGER REFERENCES prestataires(id),
  delta INTEGER NOT NULL, avant INTEGER NOT NULL, apres INTEGER NOT NULL,
  odoo_ref_id INTEGER REFERENCES refs_odoo(id),
  CHECK ((scope='TERRAIN' AND prestataire_id IS NOT NULL) OR (scope='ODOO' AND prestataire_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_lignes_p ON lignes(scope, prestataire_id);
CREATE INDEX IF NOT EXISTS idx_lignes_o ON lignes(scope, odoo_ref_id);
CREATE INDEX IF NOT EXISTS idx_lignes_op ON lignes(op_id);

-- Immuabilite : on ne modifie/supprime jamais une ligne de stock (corrections par contrepassation)
CREATE TRIGGER IF NOT EXISTS lignes_no_update BEFORE UPDATE OF delta, avant, apres, scope, prestataire_id, op_id ON lignes
BEGIN SELECT RAISE(ABORT, 'ligne immuable'); END;
CREATE TRIGGER IF NOT EXISTS lignes_no_delete BEFORE DELETE ON lignes
BEGIN SELECT RAISE(ABORT, 'ligne immuable'); END;
CREATE TRIGGER IF NOT EXISTS refs_no_update BEFORE UPDATE ON refs_odoo
BEGIN SELECT RAISE(ABORT, 'reference immuable'); END;
CREATE TRIGGER IF NOT EXISTS refs_no_delete BEFORE DELETE ON refs_odoo
BEGIN SELECT RAISE(ABORT, 'reference immuable'); END;

CREATE TABLE IF NOT EXISTS prets (
  id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE, ts TEXT NOT NULL, date_pret TEXT NOT NULL,
  beneficiaire TEXT NOT NULL, activite TEXT, quantite INTEGER NOT NULL CHECK (quantite > 0),
  source TEXT NOT NULL CHECK (source IN ('ODOO','AUTRE')),
  restitue INTEGER NOT NULL DEFAULT 0 CHECK (restitue >= 0 AND restitue <= quantite),
  statut TEXT NOT NULL DEFAULT 'EN COURS' CHECK (statut IN ('EN COURS','RESTITUÉ','ANNULÉ')),
  user_id INTEGER REFERENCES users(id), commentaire TEXT
);
CREATE TABLE IF NOT EXISTS alertes (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, prestataire_id INTEGER REFERENCES prestataires(id),
  stock INTEGER NOT NULL, seuil INTEGER NOT NULL, op_id INTEGER REFERENCES ops(id),
  message TEXT NOT NULL, statut_envoi TEXT NOT NULL DEFAULT 'EN ATTENTE', tentatives INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rapprochements (
  id INTEGER PRIMARY KEY, ref_id INTEGER NOT NULL REFERENCES refs_odoo(id),
  ligne_id INTEGER NOT NULL, decision TEXT NOT NULL, ts TEXT NOT NULL, user_id INTEGER
);
CREATE TABLE IF NOT EXISTS connexions (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, email TEXT, user_id INTEGER,
  evenement TEXT NOT NULL CHECK (evenement IN ('CONNEXION','ECHEC','DECONNEXION','SESSION_REVOQUEE','BLOQUE')),
  ip TEXT, appareil TEXT, detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_conn_ts ON connexions(ts);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  appareil TEXT, created TEXT NOT NULL, dernier_succes TEXT, echecs INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS envois_push (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, alerte_id INTEGER, subscription_id INTEGER,
  statut TEXT NOT NULL CHECK (statut IN ('OK','ECHEC','EXPIRE')), tentatives INTEGER NOT NULL, erreur TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL, detail TEXT
);
`;

// Ancienne base avec d'autres roles : reconstruction de users (SQLite ne modifie pas un CHECK).
// Seuls 'super_admin' et 'admin' existent ; tout autre ancien role devient 'admin'.
function migrerUsers(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get()?.sql ?? '';
  if (!sql || /CHECK \(role IN \('super_admin','admin'\)\)/.test(sql)) return;
  db.exec('PRAGMA foreign_keys = OFF; BEGIN');
  try {
    db.exec(`CREATE TABLE users_new (
      id INTEGER PRIMARY KEY, nom TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('super_admin','admin')),
      pass_hash TEXT NOT NULL, actif INTEGER NOT NULL DEFAULT 1,
      son INTEGER NOT NULL DEFAULT 1, alertes INTEGER NOT NULL DEFAULT 0,
      created TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO users_new(id,nom,email,role,pass_hash,actif,son,alertes,created)
        SELECT id,nom,email,CASE WHEN role='super_admin' THEN 'super_admin' ELSE 'admin' END,pass_hash,actif,son,alertes,created FROM users;
      DROP TABLE users; ALTER TABLE users_new RENAME TO users; COMMIT`);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  db.exec('PRAGMA foreign_keys = ON');
}

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  migrerUsers(db);
  db.exec(SCHEMA);
  const ins = db.prepare('INSERT OR IGNORE INTO params(cle, valeur) VALUES (?, ?)');
  for (const [k, v] of Object.entries({
    seuil_critique: '20', seuil_vigilance: '80', odoo_terrain_distincts: 'non',
  })) ins.run(k, v);
  return db;
}
