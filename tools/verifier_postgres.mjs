// Vérifie la connexion à PostgreSQL et les droits nécessaires : npm run verifier-pg
import '../src/env.js';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url || /^(memory:|pglite:)/.test(url)) { console.error('DATABASE_URL doit pointer vers un serveur PostgreSQL (postgres://utilisateur:mot_de_passe@localhost:5432/poteaux).'); process.exit(1); }
const c = new pg.Client({ connectionString: url });
const aide = { ECONNREFUSED: 'Le serveur PostgreSQL ne répond pas : est-il démarré (service « postgresql-x64-16 ») et sur le bon port ?',
  '28P01': 'Mot de passe incorrect pour cet utilisateur.', '28000': 'Utilisateur inconnu ou connexion refusée par pg_hba.conf.',
  '3D000': 'Cette base n\'existe pas : lancez d\'abord tools/creer_base_postgres.sql.' };
try {
  await c.connect();
  const v = (await c.query('SHOW server_version')).rows[0].server_version;
  const enc = (await c.query('SHOW server_encoding')).rows[0].server_encoding;
  const who = (await c.query('SELECT current_user u, current_database() d')).rows[0];
  await c.query('CREATE TEMP TABLE _essai(x int)'); await c.query('DROP TABLE _essai');
  const tables = (await c.query("SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n;
  console.log(`Connexion réussie : PostgreSQL ${v}, base « ${who.d} », utilisateur « ${who.u} », encodage ${enc}, ${tables} table(s) déjà présente(s).`);
  if (enc !== 'UTF8') console.warn('ATTENTION : l\'encodage n\'est pas UTF8 (accents mal gérés). Recréez la base avec ENCODING \'UTF8\'.');
} catch (e) {
  console.error('Échec de la connexion :', aide[e.code] ?? e.message);
  process.exitCode = 1;
} finally { await c.end().catch(() => {}); }
