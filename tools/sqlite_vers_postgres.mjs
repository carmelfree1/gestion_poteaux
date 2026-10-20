// Reprend une ancienne base SQLite (data/gestion.db) dans PostgreSQL, sans rien perdre : mêmes identifiants, comptes, mots de passe,
// journal des mouvements, prêts, alertes, abonnements push, audit.
//   node tools/sqlite_vers_postgres.mjs data/gestion.db            (cible : DATABASE_URL du .env)
//   node tools/sqlite_vers_postgres.mjs data/gestion.db --vider    (efface d'abord la base PostgreSQL cible)
// Tout se fait dans UNE transaction : en cas d'écart, rien n'est écrit. L'ancien fichier n'est jamais modifié (hors vidage du journal WAL).
import '../src/env.js';
import { env } from '../src/env.js';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { openDb } from '../src/db.js';

const [, , fichier, ...opts] = process.argv;
if (!fichier || !existsSync(fichier)) { console.error('Usage : node tools/sqlite_vers_postgres.mjs <fichier.db> [--vider]'); process.exit(1); }
const url = env('DATABASE_URL');
if (!url) { console.error('DATABASE_URL absente du .env : indiquez la base PostgreSQL cible.'); process.exit(1); }

const lite = new DatabaseSync(fichier);
lite.exec('PRAGMA wal_checkpoint(TRUNCATE)'); // ramène le contenu du journal WAL dans le fichier principal
const existe = (t) => !!lite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);

// SQLite stockait parfois « 2026-10-20 14:39:00 » (UTC, sans fuseau) : on le convertit en horodatage ISO
const ts = (v) => (v == null ? null : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? `${v.replace(' ', 'T')}Z` : v);
const TABLES = [
  ['users', ['id', 'nom', 'email', 'role', 'pass_hash', 'actif', 'son', 'alertes', 'created'], { created: ts }],
  ['sessions', ['token', 'user_id', 'expires']],
  ['prestataires', ['id', 'nom', 'actif']],
  ['refs_odoo', ['id', 'valeur', 'date_releve', 'ts', 'motif', 'user_id', 'ancienne_valeur', 'ecart'], { ts }],
  ['ops', ['id', 'cle', 'type', 'ts', 'date_op', 'user_id', 'commentaire', 'reference_doc', 'statut', 'pret_id', 'ref_odoo_id'], { ts }],
  ['lignes', ['id', 'op_id', 'scope', 'prestataire_id', 'delta', 'avant', 'apres', 'odoo_ref_id']],
  ['prets', ['id', 'ref', 'ts', 'date_pret', 'beneficiaire', 'activite', 'quantite', 'source', 'restitue', 'statut', 'user_id', 'commentaire'], { ts }],
  ['alertes', ['id', 'ts', 'prestataire_id', 'stock', 'seuil', 'op_id', 'message', 'statut_envoi', 'tentatives'], { ts }],
  ['rapprochements', ['id', 'ref_id', 'ligne_id', 'decision', 'ts', 'user_id'], { ts }],
  ['connexions', ['id', 'ts', 'email', 'user_id', 'evenement', 'ip', 'appareil', 'detail'], { ts }],
  ['audit', ['id', 'ts', 'user_id', 'action', 'detail'], { ts }],
  ['push_subscriptions', ['id', 'user_id', 'endpoint', 'p256dh', 'auth', 'appareil', 'created', 'dernier_succes', 'echecs'], { created: ts, dernier_succes: ts }],
  ['envois_push', ['id', 'ts', 'alerte_id', 'subscription_id', 'statut', 'tentatives', 'erreur'], { ts }],
];

const db = await openDb(url);
const dejaDesDonnees = (await db.get('SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM lignes) AS n')).n;
if (dejaDesDonnees > 0 && !opts.includes('--vider')) {
  console.error(`La base PostgreSQL cible contient déjà des données (${dejaDesDonnees} lignes). Relancez avec --vider pour les effacer d'abord.`);
  await db.close(); process.exit(1);
}

const compteurs = {};
try {
  await db.tx(async () => {
    if (opts.includes('--vider')) await db.vider();
    for (const [table, colonnes, conv = {}] of TABLES) {
      if (!existe(table)) { compteurs[table] = 0; continue; }
      const rows = lite.prepare(`SELECT ${colonnes.join(', ')} FROM ${table} ORDER BY ${colonnes[0] === 'token' ? 'token' : 'id'}`).all();
      const sql = `INSERT INTO ${table}(${colonnes.join(',')}) VALUES (${colonnes.map(() => '?').join(',')})`;
      for (const r of rows) await db.run(sql, ...colonnes.map((c) => (conv[c] ? conv[c](r[c]) : r[c] ?? null)));
      compteurs[table] = rows.length;
    }
    // Liens entre opérations (annulations) : posés après coup pour respecter l'ordre des clés étrangères
    if (existe('ops'))
      for (const r of lite.prepare('SELECT id, op_origine, annulee_par FROM ops WHERE op_origine IS NOT NULL OR annulee_par IS NOT NULL').all())
        await db.run('UPDATE ops SET op_origine=?, annulee_par=? WHERE id=?', r.op_origine ?? null, r.annulee_par ?? null, r.id);
    // Paramètres : les valeurs de l'ancienne base remplacent les valeurs par défaut
    if (existe('params')) for (const r of lite.prepare('SELECT cle, valeur FROM params').all())
      await db.run('INSERT INTO params(cle, valeur) VALUES (?,?) ON CONFLICT (cle) DO UPDATE SET valeur=EXCLUDED.valeur', r.cle, r.valeur);
    // Les compteurs d'identifiants repartent après le plus grand identifiant repris
    for (const [table, colonnes] of TABLES) if (colonnes[0] === 'id')
      await db.get(`SELECT setval(pg_get_serial_sequence('${table}','id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), (SELECT MAX(id) FROM ${table}) IS NOT NULL)`);

    // ---- Contrôles : si un chiffre diffère, tout est annulé ----
    const ecarts = [];
    for (const [table] of TABLES) if (existe(table)) {
      const a = lite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, b = (await db.get(`SELECT COUNT(*) n FROM ${table}`)).n;
      if (a !== b) ecarts.push(`${table} : ${a} lignes dans SQLite, ${b} dans PostgreSQL`);
    }
    if (existe('lignes')) {
      const lite_s = Object.fromEntries(lite.prepare("SELECT prestataire_id p, SUM(delta) s FROM lignes WHERE scope='TERRAIN' GROUP BY prestataire_id").all().map((r) => [r.p, r.s]));
      for (const r of await db.all("SELECT prestataire_id p, SUM(delta) s FROM lignes WHERE scope='TERRAIN' GROUP BY prestataire_id"))
        if (lite_s[r.p] !== r.s) ecarts.push(`stock du prestataire ${r.p} : ${lite_s[r.p]} → ${r.s}`);
      const liteOdoo = lite.prepare("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='ODOO' AND odoo_ref_id=(SELECT MAX(id) FROM refs_odoo)").get().s;
      const pgOdoo = (await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='ODOO' AND odoo_ref_id=(SELECT MAX(id) FROM refs_odoo)")).s;
      if (liteOdoo !== pgOdoo) ecarts.push(`mouvements Odoo : ${liteOdoo} → ${pgOdoo}`);
    }
    if (ecarts.length) throw new Error('Écarts détectés, rien n\'a été écrit :\n - ' + ecarts.join('\n - '));
  });
  console.log('Migration terminée et vérifiée :');
  for (const [t, n] of Object.entries(compteurs)) console.log(`  ${t.padEnd(20)} ${n} ligne(s)`);
  console.log('Les stocks par prestataire et le stock Odoo calculés sont identiques dans les deux bases.');
} catch (e) {
  console.error('Migration annulée :', e.message); process.exitCode = 1;
} finally { lite.close(); await db.close(); }
