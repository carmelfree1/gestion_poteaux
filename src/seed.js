import './env.js';
import { env } from './env.js';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createService } from './service.js';
import { hacher, verifierRegle } from './motdepasse.js';

const TAB = String.fromCharCode(9), NL = String.fromCharCode(10);
const comptesConfigures = () => [
  [env('SUPER_ADMIN_NOM', 'Super administrateur'), env('SUPER_ADMIN_EMAIL', 'super@local.test'), 'super_admin', env('SUPER_ADMIN_PASSWORD')],
  [env('ADMIN_NOM', 'Administrateur'), env('ADMIN_EMAIL', 'admin@local.test'), 'admin', env('ADMIN_PASSWORD')],
];

export async function creerComptes(db, motsDePasse = {}) {
  const out = [];
  for (const [nom, email, role, pwEnv] of comptesConfigures()) {
    if (await db.get('SELECT 1 FROM users WHERE email=?', email)) continue;
    const pw = motsDePasse[role] ?? pwEnv ?? randomBytes(12).toString('base64url');
    const regle = verifierRegle(pw); if (regle) throw new Error(`${email} : ${regle}`);
    await db.run('INSERT INTO users(nom,email,role,pass_hash,alertes) VALUES (?,?,?,?,?) ON CONFLICT (email) DO NOTHING', nom, email, role, await hacher(pw), 1);
    out.push({ nom, email, role, mot_de_passe: pw, genere: !pwEnv && !motsDePasse[role] });
  }
  return out;
}

// Importe le JSON produit par tools/xlsx_to_json.py. Rien n'est invente : une ligne invalide est rejetee et signalee.
// options.autoriserAnomalies (implantations uniquement) : force l'import des lignes qui feraient passer un stock sous zéro (anomalie connue, cf. service.implantation).
export async function importer(db, data, acteur = null, service = null, { autoriserAnomalies = false } = {}) {
  const admin = acteur ?? await db.get("SELECT * FROM users WHERE actif=1 ORDER BY (role='admin') DESC, id LIMIT 1");
  if (!admin) throw new Error('Aucun administrateur : créez les comptes avant l\'import.');
  const svc = service ?? createService(db); // le service du serveur déclenche les alertes de stock critique et le temps réel
  const rapport = { prestataires: 0, stocks_initiaux: 0, odoo: null, importees: [], doublons: [], rejetees: [], a_verifier: [] };
  // Implantations villes de l'intérieur : stock complètement séparé de celui des prestataires (voir service.js) ; ni stock initial ni stock Odoo
  // ne sont concernés par ce mode (data.prestataires et data.odoo sont toujours vides pour un import de ce type, voir import_excel.js).
  if (data.cible === 'villes') {
    const champ = 'ville';
    const villeId = async (nom) => (await db.get('SELECT id FROM villes WHERE nom=?', String(nom).trim().toUpperCase()))?.id;
    const vus = new Set();
    for (const m of data.mouvements ?? []) {
      const vid = await villeId(m[champ]);
      const signature = [m.date, m[champ], m.type, m.quantite].join('|');
      if (!vid) { rapport.rejetees.push({ ligne: m.ligne, raison: `ville inconnue : ${m[champ]}` }); continue; }
      if (!Number.isInteger(m.quantite) || m.quantite <= 0 || !m.date) { rapport.rejetees.push({ ligne: m.ligne, raison: 'quantité ou date invalide' }); continue; }
      if (vus.has(signature)) { rapport.a_verifier.push({ ligne: m.ligne, raison: 'ligne identique à une ligne précédente (doublon possible) – importée une seule fois' }); rapport.doublons.push(`ligne ${m.ligne}`); continue; }
      vus.add(signature);
      try {
        const cle = `import:villemvt:${signature}`;
        const b = { cle, doublon_confirme: true, date: m.date, ville_id: vid, quantite: m.quantite, dossiers_traites: m.dossiers_traites, commentaire: [m.commentaire, 'Import Excel'].filter(Boolean).join(' – '), forcer_anomalie: autoriserAnomalies };
        const r = await svc.implantationVille(admin, b);
        (r.doublon ? rapport.doublons : rapport.importees).push(`ligne ${m.ligne}`);
      } catch (e) { rapport.rejetees.push({ ligne: m.ligne, raison: e.message }); }
    }
    await svc.alertesInitiales(admin);
    return rapport;
  }

  for (const p of data.prestataires ?? []) {
    const r = await db.run('INSERT INTO prestataires(nom) VALUES (?) ON CONFLICT (nom) DO NOTHING', p.nom.trim().toUpperCase());
    rapport.prestataires += r.changes;
  }
  const id = async (nom) => (await db.get('SELECT id FROM prestataires WHERE nom=?', String(nom).trim().toUpperCase()))?.id;

  for (const p of data.prestataires ?? []) {
    if (!Number.isInteger(p.stock_initial) || p.stock_initial < 0) {
      rapport.rejetees.push({ element: `stock initial ${p.nom}`, raison: 'valeur manquante ou invalide (non inventée)' }); continue;
    }
    const cle = `import:init:${p.nom}`;
    // Stock d'ouverture : seulement pour un prestataire encore sans mouvement (sinon il serait compté deux fois) ; un ré-import du même fichier reste un doublon.
    if (!(await db.get('SELECT 1 FROM ops WHERE cle=?', cle)) && await db.get('SELECT 1 FROM lignes WHERE prestataire_id=? LIMIT 1', await id(p.nom))) {
      rapport.rejetees.push({ element: `stock initial ${p.nom}`, raison: 'ce prestataire a déjà des mouvements : stock initial ignoré pour ne pas être compté deux fois' }); continue;
    }
    const r = await svc.stockInitial(admin, await id(p.nom), p.stock_initial, cle);
    if (r.doublon) rapport.doublons.push(cle); else rapport.stocks_initiaux++;
  }
  if (data.odoo && Number.isInteger(data.odoo.valeur) && data.odoo.date_releve) {
    const cle = 'import:odoo:' + data.odoo.date_releve;
    const r = await svc.majOdoo(admin, { valeur: data.odoo.valeur, date_releve: data.odoo.date_releve, motif: 'Import Excel – relevé Odoo', cle });
    rapport.odoo = r.doublon ? 'déjà importé' : data.odoo.valeur;
  } else if (data.odoo !== undefined && data.odoo !== null) rapport.rejetees.push({ element: 'stock Odoo', raison: 'valeur ou date de relevé manquante' });

  const vus = new Set();
  for (const m of data.mouvements ?? []) {
    const pid = await id(m.prestataire);
    const signature = [m.date, m.prestataire, m.type, m.quantite].join('|');
    if (!pid) { rapport.rejetees.push({ ligne: m.ligne, raison: `prestataire inconnu : ${m.prestataire}` }); continue; }
    if (!Number.isInteger(m.quantite) || m.quantite <= 0 || !m.date) { rapport.rejetees.push({ ligne: m.ligne, raison: 'quantité ou date invalide' }); continue; }
    if (vus.has(signature)) rapport.a_verifier.push({ ligne: m.ligne, raison: 'ligne identique à une ligne précédente (doublon possible) – importée une seule fois' });
    if (vus.has(signature)) { rapport.doublons.push(`ligne ${m.ligne}`); continue; }
    vus.add(signature);
    try {
      const cle = `import:mvt:${signature}`;
      const b = { cle, doublon_confirme: true, date: m.date, prestataire_id: pid, quantite: m.quantite, commentaire: [m.commentaire, 'Import Excel'].filter(Boolean).join(' – ') };
      const r = m.type === 'RAVITAILLEMENT' ? await svc.ravitaillement(admin, { ...b, source: 'EXTERNE' })
        : await svc.implantation(admin, { ...b, dossiers_traites: m.dossiers_traites, forcer_anomalie: data.mode === 'implantations' && autoriserAnomalies });
      (r.doublon ? rapport.doublons : rapport.importees).push(`ligne ${m.ligne}`);
    } catch (e) { rapport.rejetees.push({ ligne: m.ligne, raison: e.message }); }
  }
  if (rapport.importees.length)
    rapport.a_verifier.push({ raison: 'Les ravitaillements importés sont traités comme source EXTERNE (stock Odoo non déduit). À confirmer.' });
  await svc.alertesInitiales(admin);
  return rapport;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync('data', { recursive: true });
  const db = await openDb(env('DATABASE_URL', 'pglite:data/pgdata'));
  const comptes = await creerComptes(db);
  if (comptes.length) {
    const generes = comptes.filter((c) => c.genere);
    if (generes.length) appendFileSync('data/comptes_test.txt', generes.map((c) => [c.role, c.email, c.mot_de_passe].join(TAB)).join(NL) + NL);
    console.log('Comptes créés :', comptes.map((c) => c.email).join(', '), '— mots de passe générés dans data/comptes_test.txt, les autres viennent de .env');
  }
  const json = process.argv[2] || env('IMPORT_FILE', 'data/import.json');
  if (existsSync(json)) {
    const rapport = await importer(db, JSON.parse(readFileSync(json, 'utf8')));
    writeFileSync('data/rapport_import.json', JSON.stringify(rapport, null, 1));
    console.log("Rapport d'import :", JSON.stringify({ ...rapport, importees: rapport.importees.length, doublons: rapport.doublons.length }));
  }
  await db.close();
}
