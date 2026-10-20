// Copie une base PostgreSQL de l'application vers une autre (ex. votre PC -> Render), avec contrôle des chiffres.
//   node tools/copier_base.mjs [URL_SOURCE URL_DESTINATION] [--vider] [--tout]
//   Sans adresses : source = DATABASE_URL et destination = DEST_DATABASE_URL, lues dans .env (évite d'écrire un mot de passe dans la commande).
// - La destination doit être VIDE (sauf --vider qui l'efface d'abord).
// - Par défaut on ne recopie pas les sessions ni les abonnements push (liés à l'ancienne adresse : à refaire sur la nouvelle).
//   --tout les recopie aussi.
// - Tout se fait dans UNE transaction : au moindre écart de chiffres, rien n'est écrit. La source n'est jamais modifiée.
// - Connexion TLS vers l'extérieur (hébergeur) : ajoutez  DATABASE_SSL=1  devant la commande.
import '../src/env.js';
import { openDb } from '../src/db.js';

const args = process.argv.slice(2), opts = args.filter((a) => a.startsWith('--')), pos = args.filter((a) => !a.startsWith('--'));
const urlSource = pos[0] ?? process.env.DATABASE_URL, urlDest = pos[1] ?? process.env.DEST_DATABASE_URL;
if (!urlSource || !urlDest) { console.error('Usage : node tools/copier_base.mjs [URL_SOURCE URL_DESTINATION] [--vider] [--tout]  (ou DATABASE_URL et DEST_DATABASE_URL dans .env)'); process.exit(1); }
if (urlSource === urlDest) { console.error('La source et la destination sont identiques.'); process.exit(1); }
const tout = opts.includes('--tout');

// Ordre compatible avec les clés étrangères
const TABLES = ['users', 'prestataires', 'refs_odoo', 'ops', 'lignes', 'prets', 'alertes', 'rapprochements', 'connexions', 'audit',
  ...(tout ? ['sessions', 'push_subscriptions', 'envois_push'] : [])];

const masque = (u) => u.replace(/(:\/\/[^:]+:)[^@]*@/, '$1***@');
const src = await openDb(urlSource);
const dst = await openDb(urlDest);
console.log(`Source : ${masque(urlSource)}\nDestination : ${masque(urlDest)}`);

try {
  const deja = (await dst.get('SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM lignes) AS n')).n;
  if (deja > 0 && !opts.includes('--vider')) throw new Error(`La destination contient déjà des données (${deja} lignes). Relancez avec --vider pour les effacer d'abord.`);

  const compteurs = {};
  await dst.tx(async () => {
    if (opts.includes('--vider')) await dst.vider();
    for (const t of TABLES) {
      const cols = (await src.all("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=? ORDER BY ordinal_position", t)).map((c) => c.column_name);
      const lignes = await src.all(`SELECT ${cols.join(', ')} FROM ${t} ORDER BY ${cols.includes('id') ? 'id' : cols[0]}`);
      const ignorer = t === 'ops' ? new Set(['op_origine', 'annulee_par']) : new Set();   // liens posés après coup (clé étrangère vers ops)
      const utiles = cols.filter((c) => !ignorer.has(c));
      const sql = `INSERT INTO ${t}(${utiles.join(',')}) VALUES (${utiles.map(() => '?').join(',')})`;
      for (const r of lignes) await dst.run(sql, ...utiles.map((c) => r[c] ?? null));
      compteurs[t] = lignes.length;
    }
    for (const r of await src.all('SELECT id, op_origine, annulee_par FROM ops WHERE op_origine IS NOT NULL OR annulee_par IS NOT NULL'))
      await dst.run('UPDATE ops SET op_origine=?, annulee_par=? WHERE id=?', r.op_origine, r.annulee_par, r.id);
    for (const p of await src.all('SELECT cle, valeur FROM params'))
      await dst.run('INSERT INTO params(cle, valeur) VALUES (?,?) ON CONFLICT (cle) DO UPDATE SET valeur=EXCLUDED.valeur', p.cle, p.valeur);
    // Les compteurs d'identifiants repartent après le plus grand identifiant copié
    for (const t of TABLES) if ((await dst.get("SELECT 1 AS x FROM information_schema.columns WHERE table_name=? AND column_name='id'", t)))
      await dst.get(`SELECT setval(pg_get_serial_sequence('${t}','id'), COALESCE((SELECT MAX(id) FROM ${t}), 1), (SELECT MAX(id) FROM ${t}) IS NOT NULL)`);

    // ---- Contrôles : au moindre écart, tout est annulé ----
    const ecarts = [];
    for (const t of TABLES) {
      const a = (await src.get(`SELECT COUNT(*) n FROM ${t}`)).n, b = (await dst.get(`SELECT COUNT(*) n FROM ${t}`)).n;
      if (a !== b) ecarts.push(`${t} : ${a} lignes à la source, ${b} à la destination`);
    }
    const chiffres = async (db) => ({
      stocks: JSON.stringify(await db.all("SELECT prestataire_id p, SUM(delta) s FROM lignes WHERE scope='TERRAIN' GROUP BY prestataire_id ORDER BY 1")),
      odoo: JSON.stringify(await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='ODOO' AND odoo_ref_id=(SELECT MAX(id) FROM refs_odoo)")),
      refs: JSON.stringify(await db.all('SELECT id, valeur FROM refs_odoo ORDER BY id')),
      hash: (await db.get("SELECT md5(string_agg(email || ':' || pass_hash || ':' || role, ',' ORDER BY id)) h FROM users")).h,
    });
    const A = await chiffres(src), B = await chiffres(dst);
    for (const k of Object.keys(A)) if (A[k] !== B[k]) ecarts.push(`contrôle « ${k} » différent`);
    if (ecarts.length) throw new Error("Écarts détectés, rien n'a été écrit :\n - " + ecarts.join('\n - '));
  });
  console.log('\nCopie terminée et vérifiée :');
  for (const [t, n] of Object.entries(compteurs)) console.log(`  ${t.padEnd(18)} ${n} ligne(s)`);
  console.log('Stocks par prestataire, stock Odoo, références Odoo et comptes (mots de passe) identiques dans les deux bases.');
  if (!tout) console.log('Sessions et abonnements push non recopiés : reconnectez-vous et réactivez les notifications sur la nouvelle adresse.');
} catch (e) {
  console.error('\nCopie annulée :', e.message); process.exitCode = 1;
} finally { await src.close(); await dst.close(); }
