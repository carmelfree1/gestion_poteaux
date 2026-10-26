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

/**
 * Classeur d'implantations journalières -> données d'import (uniquement des IMPLANTATION, qui seront déduites du stock de chaque prestataire,
 * ou du stock de chaque ville de l'intérieur si cible = 'villes' — les deux stocks sont complètement séparés, voir service.js).
 * Colonnes reconnues (en-têtes, accents et majuscules ignorés) : Prestataire/Partenaire (ou Ville, si cible='villes') |
 * Quantité/Poteaux implantés | Date (facultative) | Dossiers traités (obligatoire) | Commentaire (facultatif).
 * Les lignes d'une même entité et d'une même date sont additionnées. Une quantité vide ou nulle est ignorée sans erreur.
 * @param dateDefaut date (AAAA-MM-JJ) utilisée pour les lignes sans date, ou pour un fichier sans colonne date.
 * @param cible 'prestataires' (défaut) ou 'villes'.
 */
export function analyserImplantations(buffer, dateDefaut = null, cible = 'prestataires') {
  const defaut = dateDefaut ? enDate(dateDefaut) : null;
  if (dateDefaut && !defaut) throw new Error('Date par défaut invalide.');
  const { feuilles } = lireClasseur(buffer);
  const champ = cible === 'villes' ? 'ville' : 'prestataire';
  const libelle = cible === 'villes' ? 'Ville' : 'Prestataire';
  const sortie = { mode: 'implantations', cible, prestataires: [], odoo: null, mouvements: [], anomalies: [], feuilles: feuilles.map((f) => f.nom), ignorees: [], prets_non_importes: 0 };
  const estQuantite = (c) => !/^date/.test(norm(c)) && /implant|quantite|poteaux|nombre|qte/.test(norm(c));
  const estEntite = (c) => (cible === 'villes' ? /ville/.test(norm(c)) : /prestataire|partenaire/.test(norm(c)));
  const entete = (f) => f.lignes.findIndex((l, i) => i < 40 && l.some(estEntite) && l.some(estQuantite));
  const rang = (f) => (norm(f.nom).includes('implant') ? 0 : norm(f.nom).includes('mouvement') ? 1 : 2);
  const f = [...feuilles].sort((a, b) => rang(a) - rang(b)).find((x) => entete(x) >= 0);
  if (!f) throw new Error(`Aucune feuille reconnue : le classeur doit avoir des colonnes « ${libelle} » et « Quantité » (ou « Poteaux implantés »), et facultativement « Date » et « Commentaire ».`);
  sortie.ignorees = feuilles.filter((x) => x !== f).map((x) => x.nom);
  const h = entete(f), tete = f.lignes[h];
  const cp = tete.findIndex(estEntite);
  const cq = tete.some((c) => /implante|implantation/.test(norm(c)) && estQuantite(c)) ? tete.findIndex((c) => /implante|implantation/.test(norm(c)) && estQuantite(c)) : tete.findIndex(estQuantite);
  const cd = tete.findIndex((c) => /^date/.test(norm(c))), ct = tete.findIndex((c) => /^type/.test(norm(c))), cc = tete.findIndex((c) => /commentaire|remarque|observation/.test(norm(c)));
  // « Dossiers traités » : colonne obligatoire (distincte du nombre de poteaux), comme dans le formulaire de saisie.
  const cdt = tete.findIndex((c) => /dossier/.test(norm(c)));
  const groupes = new Map();
  for (let i = h + 1; i < f.lignes.length; i++) {
    const l = f.lignes[i], ligne = i + 1;
    if (!l.some((c) => c !== undefined && c !== null && c !== '')) continue;
    const p = nom(l[cp]);
    if (/^TOTAL/.test(p)) continue;
    const brut = l[cq];
    if (brut === undefined || brut === null || brut === '' || brut === 0) continue; // rien implanté ce jour-là
    if (ct >= 0 && texte(l[ct]) && !/^implant/.test(norm(l[ct]))) { sortie.anomalies.push({ feuille: f.nom, ligne, raison: `ligne ignorée : type « ${texte(l[ct])} » (seules les implantations sont importées)` }); continue; }
    const date = cd >= 0 && l[cd] !== undefined && l[cd] !== '' ? enDate(l[cd]) : defaut, q = enEntier(brut);
    const dtBrut = cdt >= 0 ? l[cdt] : undefined, dt = enEntier(dtBrut);
    const raison = !p ? `${libelle.toLowerCase()} manquant${cible === 'villes' ? 'e' : ''}` : !date ? (cd >= 0 && l[cd] ? 'date illisible' : 'date manquante (indiquez une date par défaut)') : !(q > 0) ? 'quantité négative ou non entière'
      : cdt < 0 ? 'colonne « Dossiers traités » introuvable (obligatoire)' : (dtBrut === undefined || dtBrut === null || dtBrut === '') ? 'dossiers traités manquant' : dt === null || dt < 0 ? 'dossiers traités invalide (entier positif ou nul attendu)' : null;
    if (raison) { sortie.anomalies.push({ feuille: f.nom, ligne, raison }); continue; }
    const cle = date + '|' + p, g = groupes.get(cle) ?? { ligne, date, [champ]: p, type: 'IMPLANTATION', quantite: 0, dossiers_traites: 0, commentaires: [], lignes: 0 };
    g.quantite += q; g.dossiers_traites += dt; g.lignes++; const c = cc >= 0 ? texte(l[cc]) : ''; if (c && !g.commentaires.includes(c)) g.commentaires.push(c);
    groupes.set(cle, g);
  }
  sortie.mouvements = [...groupes.values()].sort((a, b) => a.date.localeCompare(b.date) || a.ligne - b.ligne)
    .map(({ commentaires, lignes, ...m }) => ({ ...m, commentaire: [commentaires.join(' / '), lignes > 1 ? `${lignes} lignes additionnées` : ''].filter(Boolean).join(' – ') || null }));
  if (sortie.mouvements.length > MAX_MOUVEMENTS) throw new Error(`Trop de lignes (${sortie.mouvements.length}) : maximum ${MAX_MOUVEMENTS} par import, découpez le fichier.`);
  return sortie;
}

/** Prévisualisation : ce que l'import ferait, sans rien écrire.
 * autoriserAnomalies (implantations uniquement) : au lieu de rejeter une ligne qui ferait passer un stock sous zéro, l'importe quand même comme
 * anomalie connue (statut 'ok_anomalie') et poursuit la simulation avec ce stock négatif — réservé au compte administrateur désigné (server.js). */
export async function apercu(db, data, { autoriserAnomalies = false } = {}) {
  // cible : 'prestataires' (défaut, classeur général ou implantations prestataires) ou 'villes' (implantations villes de l'intérieur) —
  // deux stocks complètement séparés (voir service.js), jamais mélangés dans cette simulation.
  const cible = data.cible === 'villes' ? 'villes' : 'prestataires';
  const champ = cible === 'villes' ? 'ville' : 'prestataire', table = cible, scope = cible === 'villes' ? 'VILLE' : 'TERRAIN', idCol = cible === 'villes' ? 'ville_id' : 'prestataire_id';
  const clePrefixe = cible === 'villes' ? 'import:villemvt:' : 'import:mvt:';
  const inconnuStatut = cible === 'villes' ? 'ville_inconnue' : 'prestataire_inconnu';
  const existants = new Map((await db.all(`SELECT id, nom FROM ${table}`)).map((p) => [p.nom, p.id]));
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
  // Simulation du stock de chaque entité (prestataire ou ville). Pour un import d'implantations (souvent antidaté, parfois sur plusieurs jours),
  // le stock ACTUEL (qui inclut des opérations plus récentes que les dates du fichier) n'a aucun sens comme point de départ : on utilise le stock
  // tel qu'il était à la date de chaque ligne (voir stockPrestADate/stockVilleADate côté service), pas le total d'aujourd'hui.
  const dateAware = data.mode === 'implantations';
  let stock, existantADate;
  if (dateAware) {
    // STOCK_INITIAL est toujours daté du jour de sa saisie (pas de l'ancienneté réelle du stock) : il compte pour toute date.
    const historique = await db.all(`SELECT e.nom, o.date_op date, o.type, l.delta FROM lignes l JOIN ops o ON o.id=l.op_id JOIN ${table} e ON e.id=l.${idCol} WHERE l.scope='${scope}' ORDER BY o.date_op`);
    const parEntite = new Map();
    for (const h of historique) { if (!parEntite.has(h.nom)) parEntite.set(h.nom, []); parEntite.get(h.nom).push(h); }
    existantADate = (nom, date) => (parEntite.get(nom) ?? []).reduce((s, h) => (h.date <= date || h.type === 'STOCK_INITIAL' ? s + Number(h.delta) : s), 0);
    stock = new Map(); // ne contient que la part « nouvelle » déjà appliquée dans cette simulation, par entité
  } else {
    stock = new Map((await db.all(`SELECT e.nom, COALESCE(SUM(l.delta),0) AS s FROM ${table} e LEFT JOIN lignes l ON l.${idCol}=e.id AND l.scope='${scope}' GROUP BY e.nom`)).map((x) => [x.nom, Number(x.s)]));
    for (const p of prestataires) if (p.statut === 'ok') stock.set(p.nom, (stock.get(p.nom) ?? 0) + p.stock_initial);
  }
  const vus = new Set(), lignes = [];
  for (const m of data.mouvements) {
    const entite = m[champ];
    const signature = [m.date, entite, m.type, m.quantite].join('|');
    let statut = !existants.has(entite) && !declares.has(entite) ? inconnuStatut : vus.has(signature) ? 'doublon_fichier' : (await dejaCle(`${clePrefixe}${signature}`)) ? 'deja_importe' : 'ok';
    let stock_apres;
    if (statut === 'ok') {
      const delta = m.type === 'RAVITAILLEMENT' ? m.quantite : -m.quantite;
      // dateAware : « stock » ne porte ici que la part déjà appliquée des NOUVEAUX mouvements de cette simulation ; l'existant (en base) est
      // relu à la date de la ligne via existantADate, jamais depuis le total actuel.
      const avant = dateAware ? existantADate(entite, m.date) + (stock.get(entite) ?? 0) : stock.get(entite) ?? 0;
      const apres = avant + delta;
      if (apres < 0) {
        // Autorisé uniquement pour un import de rattrapage (implantations) : importé quand même comme anomalie connue, la simulation continue avec ce stock négatif.
        if (autoriserAnomalies && dateAware) { statut = 'ok_anomalie'; stock.set(entite, (stock.get(entite) ?? 0) + delta); stock_apres = apres; }
        else statut = 'stock_insuffisant';
      } else { stock.set(entite, (stock.get(entite) ?? 0) + delta); stock_apres = apres; }
    }
    vus.add(signature);
    lignes.push({ ...m, statut, ...(stock_apres !== undefined ? { stock_apres } : {}) });
  }
  const compte = (k) => lignes.filter((l) => l.statut === k).length;
  return {
    mode: data.mode ?? 'general', cible, feuilles: data.feuilles, ignorees: data.ignorees, prets_non_importes: data.prets_non_importes, anomalies: data.anomalies,
    prestataires, odoo, mouvements: lignes.slice(0, 500), mouvements_total: lignes.length,
    resume: { a_importer: compte('ok') + compte('ok_anomalie'), anomalies_stock: compte('ok_anomalie'), deja_importes: compte('deja_importe'), doublons_fichier: compte('doublon_fichier'), prestataire_inconnu: compte(inconnuStatut), stock_insuffisant: compte('stock_insuffisant'), anomalies: data.anomalies.length,
      prestataires_nouveaux: prestataires.filter((p) => p.nouveau).length },
  };
}

/** Import réel, au nom du super administrateur connecté ; tracé dans l'audit. */
export async function importerClasseur(db, user, data, service = null, options = {}) {
  const rapport = await importer(db, data, user, service, options);
  const resume = { prestataires: rapport.prestataires, stocks_initiaux: rapport.stocks_initiaux, odoo: rapport.odoo, importees: rapport.importees.length, doublons: rapport.doublons.length, rejetees: rapport.rejetees.length };
  const action = data.mode === 'implantations' ? (data.cible === 'villes' ? 'IMPORT_IMPLANTATIONS_VILLES' : 'IMPORT_IMPLANTATIONS') : 'IMPORT_EXCEL';
  await db.run('INSERT INTO audit(ts,user_id,action,detail) VALUES (?,?,?,?)', new Date().toISOString(), user.id, action, JSON.stringify(resume));
  return { ...rapport, resume };
}
