// Import de fichiers Excel : transforme un classeur en données d'import (même format que data/import.json), prévisualise sans rien écrire, puis importe.
// Feuilles reconnues (par leur nom et leurs en-têtes, accents et majuscules ignorés) :
//   « MOUVEMENTS »           : Date | Prestataire | Type (Ravitaillement / Implantation) | Quantité | Commentaire
//   « STOCKS PRESTATAIRES »  : Partenaire/Prestataire | Stock initial … ; lignes « Stock Odoo total » et « Date du relevé » (valeur dans la même ligne)
// Les autres feuilles (ex. prêts) sont ignorées et signalées.
import { lireClasseur } from './xlsx.js';
import { importer } from './seed.js';

export const MAX_MOUVEMENTS = 2000;
const norm = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const iso = (d) => d.toISOString().slice(0, 10);
const nom = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

function enDate(v) {
  if (v instanceof Date && !Number.isNaN(+v)) return iso(v);
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m && (m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) m = [null, m[3], m[2].padStart(2, '0'), m[1].padStart(2, '0')];
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? iso(d) : null;
}
function enEntier(v) {
  const n = typeof v === 'number' ? v : /^\s*-?\d+([.,]0+)?\s*$/.test(String(v ?? '')) ? Number(String(v).replace(',', '.')) : NaN;
  return Number.isInteger(n) ? n : null;
}
const texte = (v) => (v instanceof Date ? iso(v) : v === undefined || v === null ? '' : String(v).trim());

/** Classeur (Buffer .xlsx) -> { prestataires, odoo, mouvements, anomalies, ignorees, feuilles } */
export function analyserClasseur(buffer) {
  const { feuilles } = lireClasseur(buffer);
  const sortie = { prestataires: [], odoo: null, mouvements: [], anomalies: [], feuilles: feuilles.map((f) => f.nom), ignorees: [], prets_non_importes: 0 };
  let reconnu = false;

  for (const f of feuilles) {
    const n = norm(f.nom);
    if (n.includes('mouvement')) {
      const h = f.lignes.findIndex((l, i) => i < 40 && l.some((c) => /^date/.test(norm(c))) && l.some((c) => /prestataire|partenaire/.test(norm(c))) && l.some((c) => /^type/.test(norm(c))));
      if (h < 0) { sortie.anomalies.push({ feuille: f.nom, raison: 'en-têtes introuvables (attendu : Date, Prestataire, Type, Quantité, Commentaire)' }); continue; }
      reconnu = true;
      const col = (re, apres = -1) => f.lignes[h].findIndex((c, i) => i > apres && re.test(norm(c)));
      const cd = col(/^date/), cp = col(/prestataire|partenaire/), ct = col(/^type/), cq = col(/quantite|poteaux|nombre|qte/), cc = col(/commentaire|remarque|observation/);
      if (cq < 0) { sortie.anomalies.push({ feuille: f.nom, raison: 'colonne « Quantité » introuvable' }); continue; }
      for (let i = h + 1; i < f.lignes.length; i++) {
        const l = f.lignes[i];
        if (!l.some((c) => c !== undefined && c !== null && c !== '')) continue;
        const ligne = i + 1, type = /^ravitaill/.test(norm(l[ct])) ? 'RAVITAILLEMENT' : /^implant/.test(norm(l[ct])) ? 'IMPLANTATION' : null;
        const date = enDate(l[cd]), q = enEntier(l[cq]), p = nom(l[cp]);
        const raison = !date ? 'date manquante ou illisible' : !p ? 'prestataire manquant' : !type ? `type inconnu « ${texte(l[ct])} » (Ravitaillement ou Implantation attendu)` : !(q > 0) ? 'quantité manquante, nulle, négative ou non entière' : null;
        if (raison) { sortie.anomalies.push({ feuille: f.nom, ligne, raison }); continue; }
        sortie.mouvements.push({ ligne, date, prestataire: p, type, quantite: q, commentaire: cc >= 0 ? texte(l[cc]) || null : null });
      }
      if (sortie.mouvements.length > MAX_MOUVEMENTS) throw new Error(`Trop de mouvements (${sortie.mouvements.length}) : maximum ${MAX_MOUVEMENTS} par import, découpez le fichier.`);
    } else if (n.includes('stock') && /prestataire|partenaire/.test(n)) {
      const h = f.lignes.findIndex((l, i) => i < 40 && l.some((c) => /prestataire|partenaire/.test(norm(c))) && l.some((c) => /stock initial/.test(norm(c))));
      if (h < 0) { sortie.anomalies.push({ feuille: f.nom, raison: 'en-têtes introuvables (attendu : Partenaire, Stock initial)' }); continue; }
      reconnu = true;
      const cn = f.lignes[h].findIndex((c) => /prestataire|partenaire/.test(norm(c))), cs = f.lignes[h].findIndex((c) => /stock initial/.test(norm(c)));
      let fin = false;
      for (let i = h + 1; i < f.lignes.length; i++) {
        const l = f.lignes[i], lib = norm(l[cn] ?? l[0]);
        const apres = (re) => l.slice(0).find((c, k) => k > Math.max(cn, 0) && re(c));
        if (/^stock odoo total/.test(lib)) { fin = true; const v = enEntier(apres((c) => enEntier(c) !== null && !(c instanceof Date))); if (v !== null) sortie.odoo = { ...(sortie.odoo ?? {}), valeur: v }; continue; }
        if (/^date du rel/.test(lib)) { fin = true; const d = enDate(apres((c) => enDate(c) !== null)); if (d) sortie.odoo = { ...(sortie.odoo ?? {}), date_releve: d }; continue; }
        if (fin || !lib || /^total/.test(lib)) { if (lib || sortie.prestataires.length) fin = true; continue; } // une ligne vide ou « Total » termine le tableau des prestataires
        const q = enEntier(l[cs]);
        sortie.prestataires.push({ nom: nom(l[cn] ?? l[0]), stock_initial: q });
        if (q === null || q < 0) sortie.anomalies.push({ feuille: f.nom, ligne: i + 1, raison: `stock initial manquant ou invalide pour ${nom(l[cn] ?? l[0])} (non inventé)` });
      }
    } else if (n.includes('pret')) {
      sortie.prets_non_importes += f.lignes.filter((l, i) => i >= 4 && l.slice(0, 4).some((c) => c !== undefined && c !== '')).length;
      sortie.ignorees.push(f.nom);
    } else sortie.ignorees.push(f.nom);
  }
  if (!reconnu) throw new Error('Aucune feuille reconnue : le classeur doit contenir une feuille « MOUVEMENTS » et/ou « STOCKS PRESTATAIRES » (avec leurs en-têtes).');
  // Ordre chronologique, ravitaillements avant implantations du même jour : un stock ne doit jamais passer sous zéro à cause de l'ordre du fichier.
  sortie.mouvements.sort((a, b) => a.date.localeCompare(b.date) || (a.type === b.type ? 0 : a.type === 'RAVITAILLEMENT' ? -1 : 1) || a.ligne - b.ligne);
  return sortie;
}

/** Prévisualisation : ce que l'import ferait, sans rien écrire. */
export async function apercu(db, data) {
  const existants = new Map((await db.all('SELECT id, nom FROM prestataires')).map((p) => [p.nom, p.id]));
  const declares = new Set(data.prestataires.map((p) => p.nom));
  const dejaCle = async (cle) => !!(await db.get('SELECT 1 FROM ops WHERE cle=?', cle));
  const prestataires = [];
  for (const p of data.prestataires) {
    const id = existants.get(p.nom);
    const initialFait = await dejaCle(`import:init:${p.nom}`);
    const mouvements = id ? !!(await db.get('SELECT 1 FROM lignes WHERE prestataire_id=? LIMIT 1', id)) : false;
    const statut = p.stock_initial === null || p.stock_initial < 0 ? 'invalide' : initialFait ? 'deja_importe' : mouvements ? 'ignore_a_des_mouvements' : 'ok';
    prestataires.push({ nom: p.nom, stock_initial: p.stock_initial, nouveau: !id, statut });
  }
  const odoo = data.odoo && data.odoo.valeur !== undefined && data.odoo.date_releve
    ? { ...data.odoo, statut: (await dejaCle('import:odoo:' + data.odoo.date_releve)) ? 'deja_importe' : 'ok' }
    : data.odoo ? { ...data.odoo, statut: 'incomplet' } : null;
  const vus = new Set(), lignes = [];
  for (const m of data.mouvements) {
    const signature = [m.date, m.prestataire, m.type, m.quantite].join('|');
    const statut = !existants.has(m.prestataire) && !declares.has(m.prestataire) ? 'prestataire_inconnu' : vus.has(signature) ? 'doublon_fichier' : (await dejaCle(`import:mvt:${signature}`)) ? 'deja_importe' : 'ok';
    vus.add(signature);
    lignes.push({ ...m, statut });
  }
  const compte = (k) => lignes.filter((l) => l.statut === k).length;
  return {
    feuilles: data.feuilles, ignorees: data.ignorees, prets_non_importes: data.prets_non_importes, anomalies: data.anomalies,
    prestataires, odoo, mouvements: lignes.slice(0, 500), mouvements_total: lignes.length,
    resume: { a_importer: compte('ok'), deja_importes: compte('deja_importe'), doublons_fichier: compte('doublon_fichier'), prestataire_inconnu: compte('prestataire_inconnu'), anomalies: data.anomalies.length,
      prestataires_nouveaux: prestataires.filter((p) => p.nouveau).length },
  };
}

/** Import réel, au nom du super administrateur connecté ; tracé dans l'audit. */
export async function importerClasseur(db, user, data) {
  const rapport = await importer(db, data, user);
  const resume = { prestataires: rapport.prestataires, stocks_initiaux: rapport.stocks_initiaux, odoo: rapport.odoo, importees: rapport.importees.length, doublons: rapport.doublons.length, rejetees: rapport.rejetees.length };
  await db.run('INSERT INTO audit(ts,user_id,action,detail) VALUES (?,?,?,?)', new Date().toISOString(), user.id, 'IMPORT_EXCEL', JSON.stringify(resume));
  return { ...rapport, resume };
}
