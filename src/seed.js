import './env.js';
import { env } from './env.js';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createService, hashPassword } from './service.js';

const comptesConfigures = () => [
  [env('SUPER_ADMIN_NOM', 'Super administrateur'), env('SUPER_ADMIN_EMAIL', 'super@local.test'), 'super_admin', env('SUPER_ADMIN_PASSWORD')],
  [env('ADMIN_NOM', 'Administrateur'), env('ADMIN_EMAIL', 'admin@local.test'), 'admin', env('ADMIN_PASSWORD')],
];

export function creerComptes(db, motsDePasse = {}) {
  const ins = db.prepare('INSERT OR IGNORE INTO users(nom,email,role,pass_hash,alertes) VALUES (?,?,?,?,?)');
  const out = [];
  for (const [nom, email, role, pwEnv] of comptesConfigures()) {
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) continue;
    const pw = motsDePasse[role] ?? pwEnv ?? randomBytes(9).toString('base64url');
    if (pw.length < 8) throw new Error(`Mot de passe trop court pour ${email} (8 caractères minimum).`);
    ins.run(nom, email, role, hashPassword(pw), 1);
    out.push({ nom, email, role, mot_de_passe: pw, genere: !pwEnv && !motsDePasse[role] });
  }
  return out;
}

// Importe le JSON produit par tools/xlsx_to_json.py. Rien n'est invente : une ligne invalide est rejetee et signalee.
export function importer(db, data) {
  const admin = db.prepare("SELECT * FROM users WHERE role='admin' AND actif=1 ORDER BY id LIMIT 1").get();
  if (!admin) throw new Error('Aucun administrateur : créez les comptes avant l\'import.');
  const svc = createService(db);
  const rapport = { prestataires: 0, stocks_initiaux: 0, odoo: null, importees: [], doublons: [], rejetees: [], a_verifier: [] };

  for (const p of data.prestataires ?? []) {
    const r = db.prepare('INSERT OR IGNORE INTO prestataires(nom) VALUES (?)').run(p.nom.trim().toUpperCase());
    rapport.prestataires += Number(r.changes);
  }
  const id = (nom) => db.prepare('SELECT id FROM prestataires WHERE nom=?').get(String(nom).trim().toUpperCase())?.id;

  for (const p of data.prestataires ?? []) {
    if (!Number.isInteger(p.stock_initial) || p.stock_initial < 0) {
      rapport.rejetees.push({ element: `stock initial ${p.nom}`, raison: 'valeur manquante ou invalide (non inventée)' }); continue;
    }
    const cle = `import:init:${p.nom}`;
    const r = svc.stockInitial(admin, id(p.nom), p.stock_initial, cle);
    if (r.doublon) rapport.doublons.push(cle); else rapport.stocks_initiaux++;
  }
  if (data.odoo && Number.isInteger(data.odoo.valeur) && data.odoo.date_releve) {
    const cle = 'import:odoo:' + data.odoo.date_releve;
    const r = svc.majOdoo(admin, { valeur: data.odoo.valeur, date_releve: data.odoo.date_releve, motif: 'Import Excel – relevé Odoo', cle });
    rapport.odoo = r.doublon ? 'déjà importé' : data.odoo.valeur;
  } else rapport.rejetees.push({ element: 'stock Odoo', raison: 'valeur ou date de relevé manquante' });

  const vus = new Set();
  for (const m of data.mouvements ?? []) {
    const pid = id(m.prestataire);
    const signature = [m.date, m.prestataire, m.type, m.quantite].join('|');
    if (!pid) { rapport.rejetees.push({ ligne: m.ligne, raison: `prestataire inconnu : ${m.prestataire}` }); continue; }
    if (!Number.isInteger(m.quantite) || m.quantite <= 0 || !m.date) { rapport.rejetees.push({ ligne: m.ligne, raison: 'quantité ou date invalide' }); continue; }
    if (vus.has(signature)) rapport.a_verifier.push({ ligne: m.ligne, raison: 'ligne identique à une ligne précédente (doublon possible) – importée une seule fois' });
    if (vus.has(signature)) { rapport.doublons.push(`ligne ${m.ligne}`); continue; }
    vus.add(signature);
    try {
      const cle = `import:mvt:${signature}`;
      const b = { cle, date: m.date, prestataire_id: pid, quantite: m.quantite, commentaire: [m.commentaire, 'Import Excel'].filter(Boolean).join(' – ') };
      const r = m.type === 'RAVITAILLEMENT' ? svc.ravitaillement(admin, { ...b, source: 'EXTERNE' }) : svc.implantation(admin, b);
      (r.doublon ? rapport.doublons : rapport.importees).push(`ligne ${m.ligne}`);
    } catch (e) { rapport.rejetees.push({ ligne: m.ligne, raison: e.message }); }
  }
  if (rapport.importees.length)
    rapport.a_verifier.push({ raison: 'Les ravitaillements importés sont traités comme source EXTERNE (stock Odoo non déduit). À confirmer.' });
  svc.alertesInitiales(admin);
  return rapport;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync('data', { recursive: true });
  const chemin = env('DB_PATH', 'data/gestion.db');
  const db = openDb(chemin);
  const comptes = creerComptes(db);
  if (comptes.length) {
    const generes = comptes.filter((c) => c.genere);
  if (generes.length) appendFileSync('data/comptes_test.txt', generes.map((c) => `${c.role}\t${c.email}\t${c.mot_de_passe}`).join('\n') + '\n');
    console.log('Comptes créés :', comptes.map((c) => c.email).join(', '), '— mots de passe générés dans data/comptes_test.txt, les autres viennent de .env');
  }
  const json = process.argv[2] || env('IMPORT_FILE', 'data/import.json');
  if (existsSync(json)) {
    const rapport = importer(db, JSON.parse(readFileSync(json, 'utf8')));
    writeFileSync('data/rapport_import.json', JSON.stringify(rapport, null, 1));
    console.log('Rapport d\'import :', JSON.stringify({ ...rapport, importees: rapport.importees.length, doublons: rapport.doublons.length }));
  }
}
