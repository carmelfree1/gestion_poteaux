import { hacher, verifier as verifierMdp, verifierRegle } from './motdepasse.js'; // « verifier » existe aussi dans createService (cohérence du journal) : alias obligatoire
export { hacher as hashPassword, verifier as checkPassword } from './motdepasse.js'; // asynchrones

export class AppError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message); this.code = code; this.status = status; this.extra = extra;
  }
}

// Activités possibles d'un prêt (liste déroulante imposée côté serveur ; les anciens prêts gardent leur valeur d'origine)
export const ACTIVITES = ['Prod FTTH', 'Transf FTTH', 'SAV FTTH', 'BL FTTH', 'Prod FO', 'Derco', 'Maint Preventive', 'Backhaul-Backbone', 'Densification'];

// Droits par role (verifies cote serveur dans chaque fonction metier)
export const PERMS = {
  super_admin: ['*', 'super'], // tout + gestion des comptes, des prestataires et audit
  admin: ['*'],                // toutes les operations de stock (les prestataires n'ont pas de compte)
};
// '*' = toutes les operations de gestion ; 'super' n'est jamais couvert par '*'
export const can = (user, perm) => !!user && Object.hasOwn(PERMS, user.role) && (PERMS[user.role].includes(perm) || (perm !== 'super' && PERMS[user.role].includes('*')));

const TYPE_PERM = {
  RAVITAILLEMENT: 'ravitaillement', IMPLANTATION: 'implantation', TRANSFERT: 'transfert',
  PRET: 'pret', RETOUR_PRET: 'retour', REGUL_TERRAIN: 'regul_terrain', REGUL_ODOO: 'regul_odoo', ATTRIBUTION: 'pret',
  RAVITAILLEMENT_VILLE: 'ravitaillement', IMPLANTATION_VILLE: 'implantation',
};

const todayStr = () => new Date().toISOString().slice(0, 10);
// Verrou PostgreSQL (advisory, lié à la transaction) : une seule opération de stock à la fois, quel que soit le nombre de connexions.
const VERROU_STOCK = 7001;
// PostgreSQL refuse NaN et les entiers hors limites (int4) : on les écarte avant la requête
const idValide = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null; };
const estDoublon = (e) => e?.code === '23505' || /unique|duplicate key/i.test(e?.message ?? '');

export function createService(db, { notify = () => 0, onAlert = null, onSessionsFermees = () => {}, modificateur = '', fenetreDoublonMs = 12 * 3600 * 1000 } = {}) {
  const compteModificateur = String(modificateur ?? '').trim().toLowerCase(); // e-mail du seul compte autorisé à modifier un enregistrement
  const essaisMdp = new Map(); // essais de changement de mot de passe par utilisateur (session volée : pas de devinette du mot de passe actuel)
  const enAttente = new Set(); // envois push en cours (utile aux tests)
  const now = () => new Date().toISOString();

  const need = (user, perm) => {
    if (!can(user, perm)) throw new AppError('INTERDIT', 'Vous n\'avez pas le droit d\'effectuer cette opération.', 403);
  };
  const param = async (k) => (await db.get('SELECT valeur FROM params WHERE cle=?', k))?.valeur;
  const seuils = async () => {
    const rows = await db.all("SELECT cle, valeur FROM params WHERE cle IN ('seuil_critique','seuil_vigilance')");
    const m = Object.fromEntries(rows.map((r) => [r.cle, Number(r.valeur)]));
    return { critique: m.seuil_critique, vigilance: m.seuil_vigilance };
  };
  const etatAvec = (s, t) => (s < 0 ? 'ANOMALIE' : s <= t.critique ? 'CRITIQUE' : s <= t.vigilance ? 'VIGILANCE' : 'CONFORME');
  const etatDe = async (s) => etatAvec(s, await seuils());
  const audit = (user, action, detail) =>
    db.run('INSERT INTO audit(ts,user_id,action,detail) VALUES (?,?,?,?)', now(), user?.id ?? null, action, JSON.stringify(detail ?? {}));

  const qty = (v, nom = 'La quantité') => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new AppError('QUANTITE', `${nom} doit être un nombre entier positif.`);
    if (n > 1_000_000) throw new AppError('QUANTITE', `${nom} est trop grande (1 000 000 maximum).`);
    return n;
  };
  // Dossiers traités : facultatif, distinct du nombre de poteaux (ex. plusieurs poteaux pour un même dossier, ou l'inverse).
  // Obligatoire dans les formulaires de saisie (ordinateur et mobile, voir required côté client) ; reste accepté sans valeur ici
  // pour ne pas casser l'import de rattrapage (fichier Excel sans cette colonne) ni les anciens appels programmatiques.
  const dossiersOk = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new AppError('DOSSIERS', 'Le nombre de dossiers traités doit être un entier positif ou nul.');
    if (n > 1_000_000) throw new AppError('DOSSIERS', 'Le nombre de dossiers traités est trop grand (1 000 000 maximum).');
    return n;
  };
  const txt = (v, max, nom) => {
    if (v == null || v === '') return null;
    const t = String(v);
    if (t.length > max) throw new AppError('TEXTE', `${nom} est trop long (${max} caractères maximum).`);
    return t;
  };
  const dateOk = (v) => {
    const d = v || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d))) throw new AppError('DATE', 'Date invalide.');
    return d;
  };
  const prest = async (id) => {
    const n = idValide(id);
    const p = n ? await db.get('SELECT * FROM prestataires WHERE id=?', n) : undefined;
    if (!p) throw new AppError('PRESTATAIRE', 'Prestataire introuvable.', 404);
    if (!p.actif) throw new AppError('PRESTATAIRE', `Le prestataire ${p.nom} est désactivé.`);
    return p;
  };

  // ---------- Calcul des stocks (toujours depuis le journal) ----------
  const stockPrest = async (id) =>
    (await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='TERRAIN' AND prestataire_id=?", id)).s;
  // Stock tel qu'il était à une date donnée (ne compte que les opérations datées ce jour-là ou avant) : nécessaire pour une saisie ou un import
  // antidaté, où le stock total ACTUEL (qui inclut des opérations plus récentes) n'a aucun sens comme point de départ.
  // STOCK_INITIAL (stock d'ouverture) est toujours daté du jour de sa saisie, quelle que soit l'ancienneté réelle du stock qu'il représente :
  // il doit donc toujours compter, même pour une date antérieure à sa propre date_op.
  const stockPrestADate = async (id, date) =>
    (await db.get("SELECT COALESCE(SUM(l.delta),0) s FROM lignes l JOIN ops o ON o.id=l.op_id WHERE l.scope='TERRAIN' AND l.prestataire_id=? AND (o.date_op<=? OR o.type='STOCK_INITIAL')", id, date)).s;
  // Stock des villes de l'intérieur : complètement séparé de celui des prestataires (aucun rapprochement entre les deux).
  const stockVille = async (id) =>
    (await db.get("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='VILLE' AND ville_id=?", id)).s;
  // Même principe que stockPrestADate, pour une ville (import ou saisie antidatée).
  const stockVilleADate = async (id, date) =>
    (await db.get("SELECT COALESCE(SUM(l.delta),0) s FROM lignes l JOIN ops o ON o.id=l.op_id WHERE l.scope='VILLE' AND l.ville_id=? AND (o.date_op<=? OR o.type='STOCK_INITIAL')", id, date)).s;
  const currentRef = () => db.get('SELECT * FROM refs_odoo ORDER BY id DESC LIMIT 1');
  async function odooState() {
    const ref = await currentRef();
    if (!ref) return null;
    const r = await db.get(`SELECT COALESCE(SUM(CASE WHEN delta>0 THEN delta END),0) e,
        COALESCE(SUM(CASE WHEN delta<0 THEN -delta END),0) s
        FROM lignes WHERE scope='ODOO' AND odoo_ref_id=?`, ref.id);
    return { ref, entrees: r.e, sorties: r.s, disponible: ref.valeur + r.e - r.s };
  }

  // ---------- Moteur : applique une operation de facon atomique ----------
  // A appeler dans run(). lignes: [{scope, prestataire_id, delta}]
  // --- Avertissement de doublon probable ---
  // Deux personnes peuvent saisir le même événement réel : la clé d'idempotence ne protège que d'un renvoi de la MÊME saisie.
  // Avant d'enregistrer, on cherche une opération identique (même type, même date, mêmes prestataires et mêmes quantités) créée dans la fenêtre récente.
  // Si elle existe, la requête est refusée (409 DOUBLON_PROBABLE) sauf si l'utilisateur confirme (doublon_confirme: true) : jamais de blocage définitif.
  const signature = (ls) => ls.filter((l) => l.scope === 'TERRAIN' || l.scope === 'VILLE').map((l) => `${l.scope}:${l.prestataire_id ?? l.ville_id}:${l.delta}`).sort().join('|');
  const refuserDoublon = (similaires) => {
    throw new AppError('DOUBLON_PROBABLE', 'Une opération identique a déjà été enregistrée récemment. Il peut s\'agir d\'un doublon.', 409, { similaires });
  };
  async function controleDoublon(b, type, date, lignes) {
    if (b.doublon_confirme === true) return;
    if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return; // renvoi de la même saisie : traité par l'idempotence
    const depuis = new Date(Date.now() - fenetreDoublonMs).toISOString(), cible = signature(lignes);
    const candidates = await db.all("SELECT o.id, o.ts, u.nom AS user_nom FROM ops o LEFT JOIN users u ON u.id=o.user_id WHERE o.type=? AND o.date_op=? AND o.statut='VALIDE' AND o.ts>? ORDER BY o.id DESC LIMIT 20", type, date, depuis);
    const similaires = [];
    for (const o of candidates) if (signature(await db.all('SELECT scope, prestataire_id, ville_id, delta FROM lignes WHERE op_id=?', o.id)) === cible) similaires.push({ id: o.id, ts: o.ts, user_nom: o.user_nom });
    if (similaires.length) refuserDoublon(similaires);
  }
  async function controleDoublonPret(b, date, benef, activite, q) {
    if (b.doublon_confirme === true) return;
    if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return;
    const depuis = new Date(Date.now() - fenetreDoublonMs).toISOString();
    const similaires = await db.all("SELECT p.id, p.ref, p.ts, u.nom AS user_nom FROM prets p LEFT JOIN users u ON u.id=p.user_id WHERE LOWER(p.beneficiaire)=LOWER(?) AND p.activite=? AND p.quantite=? AND p.date_pret=? AND p.statut<>'ANNULÉ' AND p.ts>? ORDER BY p.id DESC LIMIT 20", benef, activite, q, date, depuis);
    if (similaires.length) refuserDoublon(similaires.map((p) => ({ id: p.id, ref: p.ref, ts: p.ts, user_nom: p.user_nom })));
  }

  async function applyOp({ type, cle, date, commentaire, doc, user, lignes, allowNegative = false, dateAware = false, pret_id = null, op_origine = null, controle = null, demande_id = null, dossiers_traites = null }, pending) {
    if (cle) {
      const dup = await db.get('SELECT id FROM ops WHERE cle=?', cle);
      if (dup) return { op_id: dup.id, doublon: true };
    }
    if (controle) await controleDoublon(controle, type, date, lignes);
    const ref = await currentRef();
    const opId = await db.insert(`INSERT INTO ops(cle,type,ts,date_op,user_id,commentaire,reference_doc,pret_id,op_origine,ref_odoo_id,demande_id,dossiers_traites)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, cle ?? null, type, now(), date, user?.id ?? null, commentaire ?? null, doc ?? null, pret_id, op_origine, ref?.id ?? null, demande_id, dossiers_traites);
    const crit = (await seuils()).critique;
    for (const l of lignes) {
      let avant, nom, refId = null;
      if (l.scope === 'TERRAIN') {
        // dateAware : le stock de référence est celui à la date de l'opération, pas le total actuel (qui inclut des opérations plus récentes,
        // sans aucun sens comme point de départ pour une saisie ou un import antidaté — voir stockPrestADate).
        avant = dateAware ? await stockPrestADate(l.prestataire_id, date) : await stockPrest(l.prestataire_id);
        nom = (await db.get('SELECT nom FROM prestataires WHERE id=?', l.prestataire_id)).nom;
      } else if (l.scope === 'VILLE') {
        avant = dateAware ? await stockVilleADate(l.ville_id, date) : await stockVille(l.ville_id);
        nom = (await db.get('SELECT nom FROM villes WHERE id=?', l.ville_id)).nom;
      } else {
        const o = await odooState();
        if (!o) throw new AppError('ODOO_REF', 'Aucun stock de référence Odoo : saisissez d\'abord la mise à jour du stock Odoo.');
        avant = o.disponible; nom = 'Odoo'; refId = o.ref.id;
      }
      const apres = avant + l.delta;
      if (apres < 0 && l.delta < 0 && !allowNegative)
        throw new AppError('STOCK_INSUFFISANT', `Stock insuffisant pour ${nom} : ${avant} disponible(s), ${-l.delta} demandé(s).`, 409, { disponible: avant });
      await db.run('INSERT INTO lignes(op_id,scope,prestataire_id,ville_id,delta,avant,apres,odoo_ref_id) VALUES (?,?,?,?,?,?,?,?)',
        opId, l.scope, l.prestataire_id ?? null, l.ville_id ?? null, l.delta, avant, apres, refId);
      if (l.scope === 'TERRAIN' && avant > crit && apres <= crit) {
        const message = `ALERTE STOCK CRITIQUE – ${nom} : ${apres} poteaux restants. Seuil critique : ${crit}. Vérifiez le stock et planifiez le ravitaillement.`;
        const id = await db.insert('INSERT INTO alertes(ts,prestataire_id,stock,seuil,op_id,message) VALUES (?,?,?,?,?,?)',
          now(), l.prestataire_id, apres, crit, opId, message);
        pending.push({ alerte: { id, prestataire_id: l.prestataire_id, nom, stock: apres, message } });
      }
    }
    return { op_id: opId, doublon: false };
  }

  async function run(fn) {
    const pending = [];
    const res = await db.tx(async () => {
      await db.run('SELECT pg_advisory_xact_lock(?)', VERROU_STOCK); // sérialise les opérations de stock
      return fn(pending);
    });
    for (const p of pending) if (p.alerte) await dispatchAlert(p.alerte);
    notify({ type: 'change' });
    return res;
  }
  async function dispatchAlert(a) {
    const n = notify({ type: 'alerte', alerte: a });
    await db.run('UPDATE alertes SET statut_envoi=?, tentatives=tentatives+1 WHERE id=?',
      n > 0 ? `LIVRÉE EN APP (${n} appareil(s))` : 'ENREGISTRÉE – aucune page ouverte', a.id);
    if (onAlert) { // notification push en arriere-plan, sans bloquer l'operation de stock
      const p = Promise.resolve().then(() => onAlert(a)).catch((e) => console.error('Push :', e.message)).finally(() => enAttente.delete(p));
      enAttente.add(p);
    }
  }

  // ---------- Operations metier ----------
  async function ravitaillement(user, b) {
    need(user, 'ravitaillement');
    const q = qty(b.quantite), p = await prest(b.prestataire_id), date = dateOk(b.date);
    const source = b.source === 'ODOO' ? 'ODOO' : 'EXTERNE';
    return run((pend) => applyOp({
      type: 'RAVITAILLEMENT', controle: b, cle: b.cle, date, user, commentaire: txt(b.commentaire, 500, 'Le commentaire'), doc: txt(b.reference, 100, 'La référence'),
      lignes: [...(source === 'ODOO' ? [{ scope: 'ODOO', delta: -q }] : []), { scope: 'TERRAIN', prestataire_id: p.id, delta: q }],
    }, pend));
  }
  async function implantation(user, b) {
    need(user, 'implantation');
    const q = qty(b.quantite, 'Le nombre de poteaux implantés'), p = await prest(b.prestataire_id), date = dateOk(b.date), dossiers = dossiersOk(b.dossiers_traites);
    // Import de rattrapage (implantations anciennes) : le stock théorique peut être insuffisant si des ravitaillements réels n'ont jamais été saisis.
    // Réservé au compte administrateur désigné, qui force alors une anomalie connue et traçable (même principe que l'ajustement +/- de stock).
    const forcer = b.forcer_anomalie === true && peutModifier(user);
    const commentaire = [txt(b.commentaire, 500, 'Le commentaire'), forcer ? 'Import de rattrapage : stock théorique négatif au moment de l\'import (anomalie connue, à rapprocher).' : null].filter(Boolean).join(' – ') || null;
    return run((pend) => applyOp({
      type: 'IMPLANTATION', controle: b, cle: b.cle, date, user, commentaire, allowNegative: forcer, dateAware: true, dossiers_traites: dossiers,
      lignes: [{ scope: 'TERRAIN', prestataire_id: p.id, delta: -q }],
    }, pend));
  }
  async function transfert(user, b) {
    need(user, 'transfert');
    const q = qty(b.quantite), d = await prest(b.donneur_id), r = await prest(b.receveur_id), date = dateOk(b.date);
    if (d.id === r.id) throw new AppError('TRANSFERT', 'Le donneur et le receveur doivent être différents.');
    return run((pend) => applyOp({
      type: 'TRANSFERT', controle: b, cle: b.cle, date, user, commentaire: txt(b.commentaire, 500, 'Le commentaire'), doc: txt(b.reference, 100, 'La référence'),
      lignes: [{ scope: 'TERRAIN', prestataire_id: d.id, delta: -q }, { scope: 'TERRAIN', prestataire_id: r.id, delta: q }],
    }, pend));
  }
  async function pret(user, b) {
    need(user, 'pret');
    const q = qty(b.quantite), date = dateOk(b.date);
    if (!b.beneficiaire?.trim()) throw new AppError('PRET', 'Le bénéficiaire est obligatoire.');
    const source = b.source === 'AUTRE' ? 'AUTRE' : 'ODOO';
    const benef = txt(b.beneficiaire.trim(), 100, 'Le bénéficiaire'), activite = txt(b.activite, 100, 'L\'activité'), comm = txt(b.commentaire, 500, 'Le commentaire');
    if (!ACTIVITES.includes(activite)) throw new AppError('PRET', 'Choisissez l\'activité dans la liste.');
    return run(async (pend) => {
      if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return applyOp({ cle: b.cle }, pend);
      await controleDoublonPret(b, date, benef, activite, q);
      const n = (await db.get('SELECT COUNT(*)+1 n FROM prets')).n;
      const pid = await db.insert(`INSERT INTO prets(ref,ts,date_pret,beneficiaire,activite,quantite,source,user_id,commentaire)
        VALUES (?,?,?,?,?,?,?,?,?)`, `PRET-${String(n).padStart(4, '0')}`, now(), date, benef, activite, q, source, user.id, comm);
      return { ...(await applyOp({
        type: 'PRET', cle: b.cle, date, user, commentaire: comm, pret_id: pid,
        lignes: source === 'ODOO' ? [{ scope: 'ODOO', delta: -q }] : [],
      }, pend)), pret_id: pid };
    });
  }
  async function retourPret(user, pretId, b) {
    need(user, 'retour');
    const q = qty(b.quantite, 'La quantité restituée'), date = dateOk(b.date);
    return run(async (pend) => {
      if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return applyOp({ cle: b.cle }, pend);
      const idPret = idValide(pretId);
      const p = idPret ? await db.get('SELECT * FROM prets WHERE id=? FOR UPDATE', idPret) : undefined;
      if (!p) throw new AppError('PRET', 'Prêt introuvable.', 404);
      if (p.statut === 'ANNULÉ') throw new AppError('PRET', 'Ce prêt est annulé.');
      const reste = p.quantite - p.restitue;
      if (q > reste) throw new AppError('RETOUR', `Restitution supérieure au solde restant (${reste}).`, 409, { reste });
      const r = await applyOp({
        type: 'RETOUR_PRET', cle: b.cle, date, user, commentaire: txt(b.commentaire, 500, 'Le commentaire'), pret_id: p.id,
        lignes: p.source === 'ODOO' ? [{ scope: 'ODOO', delta: q }] : [],
      }, pend);
      await db.run("UPDATE prets SET restitue=restitue+?, statut=CASE WHEN restitue+?=quantite THEN 'RESTITUÉ' ELSE statut END WHERE id=?", q, q, p.id);
      return r;
    });
  }
  // ---------- Demandes et attributions de poteaux (superviseur -> prestataire, sans retour physique) ----------
  // Une demande n'a AUCUN effet sur le stock. Seule une attribution validée en a un, via le journal ops/lignes existant (comme un ravitaillement).
  // Une demande peut être satisfaite par plusieurs attributions partielles ; le lien et l'avancement (attribué / reste) sont toujours traçables.
  async function demande(user, b) {
    need(user, 'pret');
    const q = qty(b.quantite, 'La quantité demandée'), date = dateOk(b.date), p = await prest(b.prestataire_id);
    const superviseur = txt(b.superviseur?.trim(), 100, 'Le superviseur');
    if (!superviseur) throw new AppError('DEMANDE', 'Le superviseur est obligatoire.');
    const motif = txt(b.motif, 200, 'Le motif'), commentaire = txt(b.commentaire, 500, 'Le commentaire');
    return run(async (pend) => {
      // Une demande n'a aucun effet de stock : pas d'entrée dans le journal « ops », donc sa propre colonne « cle » porte l'idempotence.
      if (b.cle) { const dup = await db.get('SELECT id, ref FROM demandes WHERE cle=?', b.cle); if (dup) return { doublon: true, demande_id: dup.id, ref: dup.ref }; }
      const n = (await db.get("SELECT COUNT(*)+1 n FROM demandes")).n;
      const ref = `DEM-${String(n).padStart(4, '0')}`;
      const id = await db.insert(`INSERT INTO demandes(ref,cle,ts,date_demande,superviseur,prestataire_id,motif,commentaire,quantite_demandee,user_id)
        VALUES (?,?,?,?,?,?,?,?,?,?)`, ref, b.cle ?? null, now(), date, superviseur, p.id, motif, commentaire, q, user.id);
      await audit(user, 'DEMANDE_CREEE', { id, ref, superviseur, prestataire: p.nom, quantite_demandee: q });
      return { doublon: false, demande_id: id, ref };
    });
  }
  async function attribuer(user, demandeId, b) {
    need(user, 'pret');
    const q = qty(b.quantite, 'La quantité attribuée'), date = dateOk(b.date), commentaire = txt(b.commentaire, 500, 'Le commentaire');
    return run(async (pend) => {
      if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return applyOp({ cle: b.cle }, pend);
      const id = idValide(demandeId);
      const d = id ? await db.get('SELECT * FROM demandes WHERE id=? FOR UPDATE', id) : undefined;
      if (!d) throw new AppError('DEMANDE', 'Demande introuvable.', 404);
      if (d.statut === 'ANNULEE') throw new AppError('DEMANDE', 'Cette demande est annulée.', 409);
      if (d.statut === 'EXECUTEE') throw new AppError('DEMANDE', 'Cette demande est déjà entièrement attribuée.', 409);
      const reste = d.quantite_demandee - d.attribue;
      if (q > reste) throw new AppError('ATTRIBUTION', `Quantité supérieure au reste à attribuer (${reste}).`, 409, { reste });
      const annee = date.slice(0, 4);
      const n = (await db.get("SELECT COUNT(*)+1 n FROM ops WHERE type='ATTRIBUTION' AND reference_doc LIKE ?", `ATT-${annee}-%`)).n;
      const ref = `ATT-${annee}-${String(n).padStart(4, '0')}`;
      const r = await applyOp({
        type: 'ATTRIBUTION', cle: b.cle, date, user, commentaire, doc: ref, demande_id: d.id,
        lignes: [{ scope: 'TERRAIN', prestataire_id: d.prestataire_id, delta: q }],
      }, pend);
      await db.run("UPDATE demandes SET attribue=attribue+?, statut=CASE WHEN attribue+?>=quantite_demandee THEN 'EXECUTEE' ELSE 'PARTIELLE' END WHERE id=?", q, q, d.id);
      await audit(user, 'ATTRIBUTION_VALIDEE', { demande: d.id, ref_attribution: ref, quantite: q, op: r.op_id });
      return { ...r, ref };
    });
  }
  async function annulerDemande(user, demandeId, motif) {
    need(user, 'pret');
    if (!motif?.trim()) throw new AppError('MOTIF', 'Un motif est obligatoire pour annuler une demande.');
    const id = idValide(demandeId);
    const d = id ? await db.get('SELECT * FROM demandes WHERE id=?', id) : undefined;
    if (!d) throw new AppError('DEMANDE', 'Demande introuvable.', 404);
    if (d.statut === 'ANNULEE') throw new AppError('DEMANDE', 'Déjà annulée.', 409);
    if (d.attribue > 0) throw new AppError('DEMANDE', 'Cette demande a déjà des attributions : elle ne peut plus être annulée.', 409);
    await db.run("UPDATE demandes SET statut='ANNULEE' WHERE id=?", d.id);
    await audit(user, 'DEMANDE_ANNULEE', { id: d.id, ref: d.ref, motif: txt(motif, 500, 'Le motif') });
    return { ok: true };
  }
  const listSuperviseurs = () => db.all("SELECT DISTINCT superviseur FROM demandes WHERE statut<>'ANNULEE' ORDER BY superviseur").then((r) => r.map((x) => x.superviseur));
  async function listDemandes({ superviseur, prestataire_id, statut, from, to, limit = 300 } = {}) {
    const w = [], a = [];
    if (superviseur) { w.push('d.superviseur=?'); a.push(superviseur); }
    if (prestataire_id) { w.push('d.prestataire_id=?'); a.push(idValide(prestataire_id) ?? 0); }
    if (statut) { w.push('d.statut=?'); a.push(statut); }
    if (from) { w.push('d.date_demande>=?'); a.push(from); }
    if (to) { w.push('d.date_demande<=?'); a.push(to); }
    const demandes = await db.all(`SELECT d.*, p.nom prestataire, u.nom user_nom, d.quantite_demandee-d.attribue reste FROM demandes d
      LEFT JOIN prestataires p ON p.id=d.prestataire_id LEFT JOIN users u ON u.id=d.user_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY d.id DESC LIMIT ?`, ...a, Math.min(Number(limit) || 300, 1000));
    if (!demandes.length) return [];
    const attribs = await db.all(`SELECT o.id, o.reference_doc ref, o.date_op, o.demande_id, o.statut, u.nom user_nom,
        (SELECT delta FROM lignes WHERE op_id=o.id LIMIT 1) quantite
      FROM ops o LEFT JOIN users u ON u.id=o.user_id WHERE o.type='ATTRIBUTION' AND o.demande_id IN (${demandes.map(() => '?').join(',')}) ORDER BY o.id`,
      ...demandes.map((d) => d.id));
    return demandes.map((d) => ({ ...d, attributions: attribs.filter((x) => x.demande_id === d.id) }));
  }
  async function regularisation(user, b) {
    const delta = Number(b.delta);
    if (!Number.isInteger(delta) || delta === 0) throw new AppError('QUANTITE', 'L\'écart doit être un entier non nul.');
    if (!b.motif?.trim()) throw new AppError('MOTIF', 'Un motif est obligatoire pour une régularisation.');
    const date = dateOk(b.date), motif = txt(b.motif, 500, 'Le motif');
    if (b.cible === 'ODOO') {
      need(user, 'regul_odoo');
      return run((pend) => applyOp({ type: 'REGUL_ODOO', cle: b.cle, date, user, commentaire: motif, allowNegative: false, lignes: [{ scope: 'ODOO', delta }] }, pend));
    }
    if (b.cible === 'VILLE') {
      need(user, 'regul_terrain');
      if (!peutModifier(user)) throw new AppError('INTERDIT', 'Seul le compte administrateur désigné peut ajuster le stock d\'une ville.', 403);
      const v = await ville(b.ville_id);
      return run((pend) => applyOp({ type: 'REGUL_TERRAIN', cle: b.cle, date, user, commentaire: motif, allowNegative: user.role === 'admin', lignes: [{ scope: 'VILLE', ville_id: v.id, delta }] }, pend));
    }
    need(user, 'regul_terrain');
    if (!peutModifier(user)) throw new AppError('INTERDIT', 'Seul le compte administrateur désigné peut ajuster le stock d\'un prestataire.', 403);
    const p = await prest(b.prestataire_id);
    return run((pend) => applyOp({ type: 'REGUL_TERRAIN', cle: b.cle, date, user, commentaire: motif, allowNegative: user.role === 'admin', lignes: [{ scope: 'TERRAIN', prestataire_id: p.id, delta }] }, pend));
  }

  // Mise a jour manuelle du stock Odoo (nouveau point de reference)
  async function majOdoo(user, b) {
    need(user, 'odoo_ref');
    const v = Number(b.valeur);
    if (!Number.isInteger(v) || v < 0) throw new AppError('QUANTITE', 'Le stock Odoo doit être un entier positif ou nul.');
    const date = dateOk(b.date_releve), motif = txt(b.motif, 500, 'Le motif');
    if (b.heure_releve && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.heure_releve)) throw new AppError('DATE', 'Heure du relevé invalide (HH:MM).');
    return run(async (pend) => {
      if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return applyOp({ cle: b.cle }, pend);
      const cur = await odooState();
      // Mouvements Odoo de la reference courante enregistres APRES l'heure du releve : rapprochement necessaire
      let ambigus = [];
      if (cur) {
        const releveTs = b.heure_releve ? new Date(`${date}T${b.heure_releve}`).toISOString() : null;
        if (releveTs) {
          ambigus = await db.all(`SELECT l.id, o.type, l.delta, o.ts FROM lignes l JOIN ops o ON o.id=l.op_id
            WHERE l.scope='ODOO' AND l.odoo_ref_id=? AND o.ts > ?`, cur.ref.id, releveTs);
        }
        if (ambigus.length && !['inclus', 'posterieurs'].includes(b.rapprochement))
          throw new AppError('RAPPROCHEMENT', `${ambigus.length} mouvement(s) Odoo ont été enregistrés après l'heure du relevé. Indiquez s'ils sont déjà inclus dans la nouvelle valeur (« inclus ») ou s'ils lui sont postérieurs (« posterieurs »).`, 409, { mouvements: ambigus });
      }
      const refId = await db.insert(`INSERT INTO refs_odoo(valeur,date_releve,ts,motif,user_id,ancienne_valeur,ecart) VALUES (?,?,?,?,?,?,?)`,
        v, date, now(), motif, user.id, cur?.disponible ?? null, cur ? v - cur.disponible : null);
      if (ambigus.length) {
        // Les lignes ne sont pas modifiees ; la decision est tracee. « posterieurs » => elles s'appliquent aussi a la nouvelle reference.
        for (const a of ambigus) await db.run('INSERT INTO rapprochements(ref_id,ligne_id,decision,ts,user_id) VALUES (?,?,?,?,?)', refId, a.id, b.rapprochement, now(), user.id);
        if (b.rapprochement === 'posterieurs') {
          // Reporte chaque mouvement posterieur comme ligne de report sur la nouvelle reference
          const op = await db.insert('INSERT INTO ops(type,ts,date_op,user_id,commentaire,ref_odoo_id) VALUES (?,?,?,?,?,?)',
            'REPORT_RAPPROCHEMENT', now(), date, user.id, 'Report des mouvements postérieurs au relevé', refId);
          let courant = v;
          for (const a of ambigus) {
            await db.run('INSERT INTO lignes(op_id,scope,delta,avant,apres,odoo_ref_id) VALUES (?,?,?,?,?,?)', op, 'ODOO', a.delta, courant, courant + a.delta, refId);
            courant += a.delta;
          }
        }
      }
      const fin = await odooState();
      const res = await applyOp({ type: 'MAJ_ODOO', cle: b.cle, date, user, commentaire: motif ?? 'Mise à jour du stock Odoo', lignes: [] }, pend);
      await audit(user, 'MAJ_ODOO', { ancienne: cur?.disponible ?? null, nouvelle: v, calcule_apres: fin.disponible });
      return { ...res, ref_id: refId, ancienne_valeur: cur?.disponible ?? null, ecart: cur ? v - cur.disponible : null, disponible: fin.disponible };
    });
  }

  // Correction par contrepassation (rien n'est supprime)
  async function annuler(user, opId, motif) {
    if (!motif?.trim()) throw new AppError('MOTIF', 'Un motif est obligatoire pour une correction.');
    txt(motif, 500, 'Le motif');
    return run(async (pend) => {
      const id = idValide(opId);
      const op = id ? await db.get('SELECT * FROM ops WHERE id=? FOR UPDATE', id) : undefined;
      if (!op) throw new AppError('OP', 'Opération introuvable.', 404);
      const perm = TYPE_PERM[op.type];
      if (!perm) throw new AppError('OP', 'Ce type d\'opération ne peut pas être annulé.');
      need(user, perm);
      if (op.statut === 'ANNULE') throw new AppError('OP', 'Opération déjà annulée.', 409);
      const ref = await currentRef();
      const lignes = (await db.all('SELECT * FROM lignes WHERE op_id=? ORDER BY id', op.id))
        // La partie Odoo n'est contrepassee que si elle appartient encore a la reference courante
        .filter((l) => l.scope === 'TERRAIN' || l.scope === 'VILLE' || (ref && l.odoo_ref_id === ref.id))
        .map((l) => ({ scope: l.scope, prestataire_id: l.prestataire_id, ville_id: l.ville_id, delta: -l.delta }));
      if (op.type === 'PRET') {
        const p = await db.get('SELECT * FROM prets WHERE id=? FOR UPDATE', op.pret_id);
        if (p.restitue > 0) throw new AppError('PRET', 'Ce prêt a déjà des restitutions : annulez-les d\'abord.', 409);
        await db.run("UPDATE prets SET statut='ANNULÉ' WHERE id=?", p.id);
      }
      if (op.type === 'RETOUR_PRET') {
        const q = (await db.get('SELECT COALESCE(SUM(delta),0) q FROM lignes WHERE op_id=?', op.id)).q;
        const p = await db.get('SELECT * FROM prets WHERE id=? FOR UPDATE', op.pret_id);
        // quantite du retour : portee par la ligne Odoo ; pour source AUTRE on ne peut pas la deduire
        if (p.source === 'AUTRE') throw new AppError('PRET', 'Annulation de retour non supportée pour un prêt hors Odoo.');
        await db.run("UPDATE prets SET restitue=restitue-?, statut='EN COURS' WHERE id=?", q, p.id);
      }
      if (op.type === 'ATTRIBUTION') {
        const q = (await db.get('SELECT COALESCE(SUM(delta),0) q FROM lignes WHERE op_id=?', op.id)).q;
        await db.run("UPDATE demandes SET attribue=attribue-?, statut=CASE WHEN attribue-?<=0 THEN 'EN_ATTENTE' ELSE 'PARTIELLE' END WHERE id=?", q, q, op.demande_id);
      }
      const r = await applyOp({ type: 'CONTREPASSATION', date: todayStr(), user, commentaire: motif, lignes, op_origine: op.id, pret_id: op.pret_id }, pend);
      await db.run("UPDATE ops SET statut='ANNULE', annulee_par=? WHERE id=?", r.op_id, op.id);
      await audit(user, 'ANNULATION', { op: op.id, motif });
      return r;
    });
  }

  // Import initial (stock d'ouverture) : une seule fois par prestataire
  async function stockInitial(user, prestataireId, quantite, cle) {
    need(user, '*');
    const p = await prest(prestataireId);
    return run((pend) => applyOp({
      type: 'STOCK_INITIAL', cle, date: todayStr(), user, commentaire: 'Stock d\'ouverture',
      lignes: quantite ? [{ scope: 'TERRAIN', prestataire_id: p.id, delta: quantite }] : [],
    }, pend));
  }

  // Alerte initiale : prestataires deja critiques et sans aucune alerte enregistree
  async function alertesInitiales(user) {
    need(user, '*');
    const crit = (await seuils()).critique, created = [];
    await db.tx(async () => {
      for (const s of await stocks()) {
        if (s.stock > crit || await db.get('SELECT 1 FROM alertes WHERE prestataire_id=?', s.id)) continue;
        const message = `ALERTE STOCK CRITIQUE – ${s.nom} : ${s.stock} poteaux restants. Seuil critique : ${crit}. Vérifiez le stock et planifiez le ravitaillement.`;
        const id = await db.insert('INSERT INTO alertes(ts,prestataire_id,stock,seuil,message) VALUES (?,?,?,?,?)', now(), s.id, s.stock, crit, message);
        created.push({ id, prestataire_id: s.id, nom: s.nom, stock: s.stock, message });
      }
    });
    for (const a of created) await dispatchAlert(a);
    return created;
  }

  // ---------- Lectures ----------
  async function stocks() {
    const t = await seuils(), today = todayStr();
    const rows = await db.all(`SELECT p.id, p.nom, COALESCE(SUM(l.delta),0) AS stock,
        (SELECT MAX(o.date_op) FROM ops o WHERE o.type='RAVITAILLEMENT' AND o.statut='VALIDE'
           AND EXISTS (SELECT 1 FROM lignes x WHERE x.op_id=o.id AND x.prestataire_id=p.id)) AS dernier_ravitaillement,
        (SELECT COALESCE(SUM(-l2.delta),0) FROM lignes l2 JOIN ops o2 ON o2.id=l2.op_id
           WHERE l2.scope='TERRAIN' AND l2.prestataire_id=p.id AND o2.type='IMPLANTATION' AND o2.statut='VALIDE' AND o2.date_op=?) AS implantes,
        (SELECT COALESCE(SUM(o3.dossiers_traites),0) FROM lignes l3 JOIN ops o3 ON o3.id=l3.op_id
           WHERE l3.scope='TERRAIN' AND l3.prestataire_id=p.id AND o3.type='IMPLANTATION' AND o3.statut='VALIDE' AND o3.date_op=?) AS dossiers
      FROM prestataires p LEFT JOIN lignes l ON l.prestataire_id=p.id AND l.scope='TERRAIN'
      WHERE p.actif=1 GROUP BY p.id, p.nom ORDER BY p.nom`, today, today);
    return rows.map((r) => ({ id: r.id, nom: r.nom, stock: r.stock, etat: etatAvec(r.stock, t), dernier_ravitaillement: r.dernier_ravitaillement, implantes: r.implantes, dossiers: r.dossiers }));
  }
  const net = async (type, extra = '', args = []) => (await db.get(
    `SELECT COALESCE(SUM(ABS(l.delta)),0) q FROM lignes l JOIN ops o ON o.id=l.op_id
     WHERE o.type=? AND o.statut='VALIDE' AND l.scope='TERRAIN' ${extra}`, type, ...args)).q;

  // Villes de l'intérieur : stock séparé de celui des prestataires (même principe, sans rapport avec lui).
  async function stocksVilles() {
    const t = await seuils(), today = todayStr();
    const rows = await db.all(`SELECT v.id, v.nom, COALESCE(SUM(l.delta),0) AS stock,
        (SELECT COALESCE(SUM(-l2.delta),0) FROM lignes l2 JOIN ops o2 ON o2.id=l2.op_id
           WHERE l2.scope='VILLE' AND l2.ville_id=v.id AND o2.type='IMPLANTATION_VILLE' AND o2.statut='VALIDE' AND o2.date_op=?) AS implantes,
        (SELECT COALESCE(SUM(o3.dossiers_traites),0) FROM lignes l3 JOIN ops o3 ON o3.id=l3.op_id
           WHERE l3.scope='VILLE' AND l3.ville_id=v.id AND o3.type='IMPLANTATION_VILLE' AND o3.statut='VALIDE' AND o3.date_op=?) AS dossiers
      FROM villes v LEFT JOIN lignes l ON l.ville_id=v.id AND l.scope='VILLE'
      WHERE v.actif=1 GROUP BY v.id, v.nom ORDER BY v.nom`, today, today);
    return rows.map((r) => ({ id: r.id, nom: r.nom, stock: r.stock, etat: etatAvec(r.stock, t), implantes: r.implantes, dossiers: r.dossiers }));
  }

  async function dashboard() {
    const [o, st, t, stv] = await Promise.all([odooState(), stocks(), seuils(), stocksVilles()]);
    const today = todayStr();
    const d0 = new Date(); const wk = new Date(d0 - ((d0.getDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    const mo = today.slice(0, 8) + '01';
    const imp = (from) => net('IMPLANTATION', 'AND o.date_op>=?', [from]);
    const terrain = st.reduce((a, s) => a + s.stock, 0);
    const distincts = (await param('odoo_terrain_distincts')) === 'oui';
    const [prets, evol, implAuj, implSem, implMois, implTot, ravTot, nbTransferts, dernieres, attribueTot, demandesEnCours, dossiersTot] = await Promise.all([
      db.get("SELECT COUNT(*) n, COALESCE(SUM(quantite-restitue),0) reste FROM prets WHERE statut='EN COURS'"),
      db.all(`SELECT o.date_op d, SUM(-l.delta) q FROM ops o JOIN lignes l ON l.op_id=o.id
        WHERE o.type='IMPLANTATION' AND o.statut='VALIDE' AND o.date_op >= to_char(CURRENT_DATE - 29, 'YYYY-MM-DD') GROUP BY o.date_op ORDER BY o.date_op`),
      imp(today), imp(wk), imp(mo), net('IMPLANTATION'), net('RAVITAILLEMENT'),
      db.get("SELECT COUNT(*) n FROM ops WHERE type='TRANSFERT' AND statut='VALIDE'"), history({ limit: 8 }),
      net('ATTRIBUTION'), db.get("SELECT COUNT(*) n FROM demandes WHERE statut IN ('EN_ATTENTE','PARTIELLE')"),
      // Dossiers traités : distinct du nombre de poteaux implantés, cumulé sur les implantations prestataires + villes.
      db.get("SELECT COALESCE(SUM(dossiers_traites),0) n FROM ops WHERE type IN ('IMPLANTATION','IMPLANTATION_VILLE') AND statut='VALIDE'"),
    ]);
    return {
      seuils: t,
      odoo: o && { reference: o.ref.valeur, date_releve: o.ref.date_releve, maj: o.ref.ts, entrees: o.entrees, sorties: o.sorties, disponible: o.disponible },
      terrain: {
        total: terrain, critiques: st.filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE').length,
        implantations: implTot, ravitaillements: ravTot, transferts: nbTransferts.n,
      },
      // Stock total = Odoo + prestataires (une fois le rapprochement confirmé) + villes de l'intérieur (toujours additionnées : stock physique réel,
      // séparé des prestataires mais pas du total général des poteaux disponibles).
      total: !o ? { valeur: null, avertissement: 'Stock Odoo non renseigné.' }
        : { valeur: distincts ? o.disponible + terrain + stv.reduce((a, s) => a + s.stock, 0) : null,
            avertissement: distincts ? null : 'Rapprochement nécessaire : confirmez que le stock Odoo et le stock terrain sont distincts (Paramètres) avant d\'additionner.' },
      indicateurs: { aujourdhui: implAuj, semaine: implSem, mois: implMois, prets_en_cours: prets.n, reste_a_restituer: prets.reste, attribue_total: attribueTot, demandes_en_cours: demandesEnCours.n, dossiers_traites_total: dossiersTot.n },
      stocks: st, evolution: evol, dernieres, synchro: now(),
      // Villes de l'intérieur : totalement séparé du reste (voir stocksVilles) ; juste visible ici pour le tableau de bord.
      villes: { total: stv.reduce((a, s) => a + s.stock, 0), critiques: stv.filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE').length, stocks: stv },
    };
  }

  // --- Modification d'un enregistrement (réservée au compte désigné) ---
  // Le journal est immuable : une modification = contrepassation de l'opération d'origine + nouvelle opération corrigée, dans UNE transaction.
  // L'original reste visible (statut ANNULE) et la nouvelle opération pointe vers lui ; tout est tracé dans l'audit avec le motif.
  const MODIFIABLES = ['IMPLANTATION', 'RAVITAILLEMENT', 'TRANSFERT'];
  const peutModifier = (user) => !!compteModificateur && String(user?.email ?? '').trim().toLowerCase() === compteModificateur;
  async function modifierOperation(user, opId, b) {
    if (!peutModifier(user)) throw new AppError('INTERDIT', 'Seul le compte administrateur désigné peut modifier un enregistrement.', 403);
    if (!b.motif?.trim()) throw new AppError('MOTIF', 'Un motif est obligatoire pour une modification.');
    const motif = txt(b.motif, 500, 'Le motif');
    return run(async (pend) => {
      if (b.cle && await db.get('SELECT 1 FROM ops WHERE cle=?', b.cle)) return applyOp({ cle: b.cle }, pend);
      const id = idValide(opId);
      const op = id ? await db.get('SELECT * FROM ops WHERE id=? FOR UPDATE', id) : undefined;
      if (!op) throw new AppError('OP', 'Opération introuvable.', 404);
      if (!MODIFIABLES.includes(op.type)) throw new AppError('OP', 'Ce type d\'opération ne se modifie pas : annulez-la, puis saisissez-la de nouveau.');
      need(user, TYPE_PERM[op.type]);
      if (op.statut === 'ANNULE') throw new AppError('OP', 'Opération déjà annulée : elle ne peut plus être modifiée.', 409);
      const anciennes = await db.all('SELECT * FROM lignes WHERE op_id=? ORDER BY id', op.id);
      const ref = await currentRef();
      const contre = anciennes.filter((l) => l.scope === 'TERRAIN' || (ref && l.odoo_ref_id === ref.id)) // comme une annulation : la partie Odoo n'est reprise que si la référence est la même
        .map((l) => ({ scope: l.scope, prestataire_id: l.prestataire_id, delta: -l.delta }));
      const date = dateOk(b.date), commentaire = txt(b.commentaire, 500, 'Le commentaire');
      let lignes, doc = null;
      if (op.type === 'IMPLANTATION') {
        const q = qty(b.quantite, 'Le nombre de poteaux implantés'), p = await prest(b.prestataire_id);
        lignes = [{ scope: 'TERRAIN', prestataire_id: p.id, delta: -q }];
      } else if (op.type === 'RAVITAILLEMENT') {
        const q = qty(b.quantite), p = await prest(b.prestataire_id); doc = txt(b.reference, 100, 'La référence');
        lignes = [...(b.source === 'ODOO' ? [{ scope: 'ODOO', delta: -q }] : []), { scope: 'TERRAIN', prestataire_id: p.id, delta: q }];
      } else {
        const q = qty(b.quantite), d = await prest(b.donneur_id), r = await prest(b.receveur_id); doc = txt(b.reference, 100, 'La référence');
        if (d.id === r.id) throw new AppError('TRANSFERT', 'Le donneur et le receveur doivent être différents.');
        lignes = [{ scope: 'TERRAIN', prestataire_id: d.id, delta: -q }, { scope: 'TERRAIN', prestataire_id: r.id, delta: q }];
      }
      // Ordre d'application : celui qui ne fait JAMAIS passer un stock sous zéro (ex. passer une implantation de 20 à 30 poteaux avec 25 en stock est valable : net -10).
      const cle = (l) => `${l.scope}:${l.prestataire_id ?? ''}`, stock0 = new Map();
      for (const l of [...contre, ...lignes]) if (!stock0.has(cle(l))) stock0.set(cle(l), l.scope === 'TERRAIN' ? await stockPrest(l.prestataire_id) : (await odooState())?.disponible);
      const valide = (seq) => { const s = new Map(stock0); for (const part of seq) for (const l of part) { const v = s.get(cle(l)); if (v === undefined) continue; s.set(cle(l), v + l.delta); if (v + l.delta < 0 && l.delta < 0) return false; } return true; };
      const correction = { type: op.type, cle: b.cle, date, user, commentaire, doc, lignes, op_origine: op.id };
      const annulation = { type: 'CONTREPASSATION', date: todayStr(), user, commentaire: `Modification de l'opération n°${op.id} : ${motif}`, lignes: contre, op_origine: op.id };
      const ordre = valide([contre, lignes]) ? [annulation, correction] : valide([lignes, contre]) ? [correction, annulation] : null;
      if (!ordre) throw new AppError('STOCK_INSUFFISANT', 'Cette modification ferait passer un stock sous zéro : corrigez d\'abord les opérations suivantes.', 409);
      let ctr, neuve;
      for (const o of ordre) { const r = await applyOp(o, pend); if (o === annulation) ctr = r; else neuve = r; }
      await db.run("UPDATE ops SET statut='ANNULE', annulee_par=? WHERE id=?", ctr.op_id, op.id);
      const resume = (ls) => ls.map((l) => ({ prestataire_id: l.prestataire_id ?? null, scope: l.scope, delta: l.delta }));
      await audit(user, 'MODIFICATION', { op: op.id, nouvelle_op: neuve.op_id, motif, avant: { date: op.date_op, commentaire: op.commentaire, reference: op.reference_doc, lignes: resume(anciennes) }, apres: { date, commentaire, reference: doc, lignes: resume(lignes) } });
      return { op_id: neuve.op_id, ancienne_op: op.id, doublon: false };
    });
  }
  async function history({ from, to, prestataire_id, user_id, type, q, limit = 200 } = {}) {
    const w = [], a = [];
    if (from) { w.push('o.date_op>=?'); a.push(from); }
    if (to) { w.push('o.date_op<=?'); a.push(to); }
    if (type) { w.push('o.type=?'); a.push(type); }
    if (user_id) { w.push('o.user_id=?'); a.push(idValide(user_id) ?? 0); }
    if (prestataire_id) { w.push('EXISTS (SELECT 1 FROM lignes x WHERE x.op_id=o.id AND x.prestataire_id=?)'); a.push(idValide(prestataire_id) ?? 0); }
    if (q) { w.push("(o.reference_doc ILIKE ? OR o.commentaire ILIKE ? OR CAST(o.id AS TEXT)=? OR EXISTS (SELECT 1 FROM lignes x JOIN prestataires px ON px.id=x.prestataire_id WHERE x.op_id=o.id AND px.nom ILIKE ?))"); a.push(`%${q}%`, `%${q}%`, String(q), `%${q}%`); }
    const ops = await db.all(`SELECT o.*, u.nom user_nom FROM ops o LEFT JOIN users u ON u.id=o.user_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY o.id DESC LIMIT ?`, ...a, Math.min(Number(limit) || 200, 1000));
    if (!ops.length) return [];
    const ls = await db.all(`SELECT l.*, p.nom prestataire, v.nom ville FROM lignes l LEFT JOIN prestataires p ON p.id=l.prestataire_id LEFT JOIN villes v ON v.id=l.ville_id
      WHERE l.op_id IN (${ops.map(() => '?').join(',')}) ORDER BY l.id`, ...ops.map((o) => o.id));
    return ops.map((o) => ({ ...o, lignes: ls.filter((l) => l.op_id === o.id) }));
  }

  const listPrets = () => db.all('SELECT p.*, p.quantite-p.restitue reste, u.nom user_nom FROM prets p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC');
  const listAlertes = () => db.all('SELECT a.*, p.nom prestataire FROM alertes a LEFT JOIN prestataires p ON p.id=a.prestataire_id ORDER BY a.id DESC LIMIT 200');
  const listRefs = () => db.all('SELECT r.*, u.nom user_nom FROM refs_odoo r LEFT JOIN users u ON u.id=r.user_id ORDER BY r.id DESC');

  // Verifie que le journal est coherent (utilise par les tests et /api/verif)
  async function verifier() {
    const lignes = await db.all("SELECT id, prestataire_id, delta, avant, apres FROM lignes WHERE scope='TERRAIN' ORDER BY prestataire_id, id");
    const chaine = []; let cour = null, c = 0;
    for (const l of lignes) {
      if (l.prestataire_id !== cour) { cour = l.prestataire_id; c = 0; }
      if (l.avant !== c || l.apres !== c + l.delta) chaine.push({ ligne: l.id });
      c = l.apres;
    }
    return { incoherences: chaine, negatifs: (await stocks()).filter((s) => s.stock < 0).map((s) => s.nom) };
  }

  // ---------- Administration ----------
  async function creerUtilisateur(user, b) {
    need(user, 'super');
    if (!b.email || !b.nom || !Object.hasOwn(PERMS, b.role)) throw new AppError('USER', 'Nom, e-mail et rôle valides requis.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(b.email))) throw new AppError('USER', 'Adresse e-mail invalide.');
    txt(b.nom, 100, 'Le nom'); txt(b.email, 200, 'L\'e-mail');
    const regle = verifierRegle(b.mot_de_passe); if (regle) throw new AppError('USER', regle);
    let id;
    try { id = await db.insert('INSERT INTO users(nom,email,role,pass_hash) VALUES (?,?,?,?)', b.nom, b.email.toLowerCase(), b.role, await hacher(b.mot_de_passe)); }
    catch (e) { if (estDoublon(e)) throw new AppError('USER', 'Cet e-mail existe déjà.'); throw e; }
    await audit(user, 'USER_CREE', { id, email: b.email.toLowerCase(), role: b.role });
    return { id };
  }
  async function majUtilisateur(user, id, b) {
    need(user, 'super');
    const idU = idValide(id);
    const u = idU ? await db.get('SELECT * FROM users WHERE id=?', idU) : undefined;
    if (!u) throw new AppError('USER', 'Utilisateur introuvable.', 404);
    if (b.role && !Object.hasOwn(PERMS, b.role)) throw new AppError('USER', 'Rôle invalide.');
    if (b.nom !== undefined) txt(b.nom, 100, 'Le nom');
    const role = b.role ?? u.role, actif = b.actif === undefined ? u.actif : b.actif ? 1 : 0;
    if (u.id === user.id && (role !== 'super_admin' || !actif)) throw new AppError('USER', 'Vous ne pouvez pas retirer vos propres droits de super administrateur ni désactiver votre compte.');
    const regle = b.mot_de_passe ? verifierRegle(b.mot_de_passe) : null; if (regle) throw new AppError('USER', regle);
    const nouveauHash = b.mot_de_passe ? await hacher(b.mot_de_passe) : null;
    await db.tx(async () => {
      await db.run('SELECT pg_advisory_xact_lock(?)', VERROU_STOCK + 1); // évite de retirer en même temps les deux derniers super admins
      if (u.role === 'super_admin' && (role !== 'super_admin' || !actif) && (await db.get("SELECT COUNT(*) n FROM users WHERE role='super_admin' AND actif=1")).n <= 1)
        throw new AppError('USER', 'Il doit rester au moins un super administrateur actif.');
      if (b.alertes !== undefined) await db.run('UPDATE users SET alertes=? WHERE id=?', b.alertes ? 1 : 0, u.id);
      await db.run('UPDATE users SET role=?, actif=?, nom=? WHERE id=?', role, actif, b.nom ?? u.nom, u.id);
      if (nouveauHash) await db.run('UPDATE users SET pass_hash=? WHERE id=?', nouveauHash, u.id);
      // mot de passe changé ou compte désactivé : toutes les sessions ouvertes (donc un cookie volé) deviennent inutilisables
      if (nouveauHash || !actif) await db.run('DELETE FROM sessions WHERE user_id=?', u.id);
      await audit(user, 'USER_MAJ', { id: u.id, email: u.email, role_avant: u.role, role, actif_avant: !!u.actif, actif: !!actif, mot_de_passe_reinitialise: !!b.mot_de_passe });
    });
    if (nouveauHash || !actif) onSessionsFermees(u.id);
    notify({ type: 'change' });
    return { ok: true };
  }
  async function ajouterPrestataire(user, nom) {
    need(user, 'super');
    if (!nom?.trim()) throw new AppError('PRESTATAIRE', 'Nom requis.');
    const n = nom.trim().toUpperCase();
    txt(n, 60, 'Le nom du prestataire');
    let id;
    try { id = await db.insert('INSERT INTO prestataires(nom) VALUES (?)', n); }
    catch (e) { if (estDoublon(e)) throw new AppError('PRESTATAIRE', 'Ce prestataire existe déjà.'); throw e; }
    await audit(user, 'PRESTATAIRE_AJOUTE', { id, nom: n });
    notify({ type: 'change' });
    return { id };
  }
  async function majPrestataire(user, id, b) {
    need(user, 'super');
    const idP = idValide(id);
    if (!idP) throw new AppError('PRESTATAIRE', 'Prestataire introuvable.', 404);
    if (b.actif === false && (await stockPrest(idP)) !== 0) throw new AppError('PRESTATAIRE', 'Désactivation impossible : le stock n\'est pas à zéro.');
    await audit(user, 'PRESTATAIRE_MAJ', { id: idP, ...b });
    try {
      if (b.nom !== undefined) { const n = String(b.nom).trim().toUpperCase(); if (!n) throw new AppError('PRESTATAIRE', 'Nom requis.'); txt(n, 60, 'Le nom du prestataire'); await db.run('UPDATE prestataires SET nom=? WHERE id=?', n, idP); }
    } catch (e) { if (estDoublon(e)) throw new AppError('PRESTATAIRE', 'Ce prestataire existe déjà.'); throw e; }
    if (b.actif !== undefined) await db.run('UPDATE prestataires SET actif=? WHERE id=?', b.actif ? 1 : 0, idP);
    notify({ type: 'change' });
    return { ok: true };
  }

  // ---------- Villes de l'intérieur : gestion et stock, totalement séparés des prestataires ----------
  async function ajouterVille(user, nom) {
    need(user, 'super');
    if (!nom?.trim()) throw new AppError('VILLE', 'Nom requis.');
    const n = nom.trim().toUpperCase();
    txt(n, 60, 'Le nom de la ville');
    let id;
    try { id = await db.insert('INSERT INTO villes(nom) VALUES (?)', n); }
    catch (e) { if (estDoublon(e)) throw new AppError('VILLE', 'Cette ville existe déjà.'); throw e; }
    await audit(user, 'VILLE_AJOUTEE', { id, nom: n });
    notify({ type: 'change' });
    return { id };
  }
  async function majVille(user, id, b) {
    need(user, 'super');
    const idV = idValide(id);
    if (!idV) throw new AppError('VILLE', 'Ville introuvable.', 404);
    if (b.actif === false && (await stockVille(idV)) !== 0) throw new AppError('VILLE', 'Désactivation impossible : le stock n\'est pas à zéro.');
    await audit(user, 'VILLE_MAJ', { id: idV, ...b });
    try {
      if (b.nom !== undefined) { const n = String(b.nom).trim().toUpperCase(); if (!n) throw new AppError('VILLE', 'Nom requis.'); txt(n, 60, 'Le nom de la ville'); await db.run('UPDATE villes SET nom=? WHERE id=?', n, idV); }
    } catch (e) { if (estDoublon(e)) throw new AppError('VILLE', 'Cette ville existe déjà.'); throw e; }
    if (b.actif !== undefined) await db.run('UPDATE villes SET actif=? WHERE id=?', b.actif ? 1 : 0, idV);
    notify({ type: 'change' });
    return { ok: true };
  }
  const ville = async (id) => {
    const n = idValide(id);
    const v = n ? await db.get('SELECT * FROM villes WHERE id=?', n) : undefined;
    if (!v) throw new AppError('VILLE', 'Ville introuvable.', 404);
    if (!v.actif) throw new AppError('VILLE', `La ville ${v.nom} est désactivée.`);
    return v;
  };
  async function ravitaillementVille(user, b) {
    need(user, 'ravitaillement');
    const q = qty(b.quantite), v = await ville(b.ville_id), date = dateOk(b.date);
    return run((pend) => applyOp({
      type: 'RAVITAILLEMENT_VILLE', controle: b, cle: b.cle, date, user, commentaire: txt(b.commentaire, 500, 'Le commentaire'),
      lignes: [{ scope: 'VILLE', ville_id: v.id, delta: q }],
    }, pend));
  }
  async function implantationVille(user, b) {
    need(user, 'implantation');
    const q = qty(b.quantite, 'Le nombre de poteaux implantés'), v = await ville(b.ville_id), date = dateOk(b.date), dossiers = dossiersOk(b.dossiers_traites);
    // Import de rattrapage : même principe que implantation() (voir ce commentaire), pour les villes de l'intérieur.
    const forcer = b.forcer_anomalie === true && peutModifier(user);
    const commentaire = [txt(b.commentaire, 500, 'Le commentaire'), forcer ? 'Import de rattrapage : stock théorique négatif au moment de l\'import (anomalie connue, à rapprocher).' : null].filter(Boolean).join(' – ') || null;
    return run((pend) => applyOp({
      type: 'IMPLANTATION_VILLE', controle: b, cle: b.cle, date, user, commentaire, allowNegative: forcer, dateAware: true, dossiers_traites: dossiers,
      lignes: [{ scope: 'VILLE', ville_id: v.id, delta: -q }],
    }, pend));
  }

  async function majParams(user, b) {
    need(user, '*');
    const nb = (v, n) => { if (!Number.isInteger(Number(v)) || Number(v) < 0) throw new AppError('PARAM', `${n} invalide.`); return String(Number(v)); };
    const c = b.seuil_critique !== undefined ? nb(b.seuil_critique, 'Seuil critique') : await param('seuil_critique');
    const v = b.seuil_vigilance !== undefined ? nb(b.seuil_vigilance, 'Seuil de vigilance') : await param('seuil_vigilance');
    if (Number(c) >= Number(v)) throw new AppError('PARAM', 'Le seuil critique doit être inférieur au seuil de vigilance.');
    await db.tx(async () => {
      const s = (val, cle) => db.run('UPDATE params SET valeur=? WHERE cle=?', val, cle);
      await s(c, 'seuil_critique'); await s(v, 'seuil_vigilance');
      if (b.odoo_terrain_distincts !== undefined) await s(b.odoo_terrain_distincts === 'oui' ? 'oui' : 'non', 'odoo_terrain_distincts');
      await audit(user, 'PARAMS', b);
    });
    notify({ type: 'change' });
    return { ok: true };
  }

  // L'utilisateur change SON mot de passe : ancien mot de passe exigé, autres appareils déconnectés
  async function changerMotDePasse(user, b) {
    if (!user) throw new AppError('INTERDIT', 'Connexion requise.', 401);
    const e = essaisMdp.get(user.id) ?? { n: 0, until: 0 };
    if (e.until > Date.now()) throw new AppError('TROP_ESSAIS', 'Trop de tentatives. Réessayez dans quelques minutes.', 429);
    const u = await db.get('SELECT * FROM users WHERE id=? AND actif=1', user.id);
    if (!u || !(await verifierMdp(String(b.actuel ?? ''), u.pass_hash))) {
      e.n++; if (e.n >= 5) { e.n = 0; e.until = Date.now() + 300000; } essaisMdp.set(user.id, e);
      await audit(user, 'MOT_DE_PASSE_ECHEC', {});
      throw new AppError('MDP', 'Le mot de passe actuel est incorrect.', 403);
    }
    essaisMdp.delete(user.id);
    const regle = verifierRegle(b.nouveau); if (regle) throw new AppError('MDP', regle);
    if (String(b.nouveau) === String(b.actuel)) throw new AppError('MDP', 'Le nouveau mot de passe doit être différent de l\'ancien.');
    const h = await hacher(String(b.nouveau));
    await db.tx(async () => {
      await db.run('UPDATE users SET pass_hash=? WHERE id=?', h, u.id);
      await db.run('DELETE FROM sessions WHERE user_id=? AND token<>?', u.id, user.token ?? '');
      await audit(user, 'MOT_DE_PASSE_CHANGE', {});
    });
    onSessionsFermees(u.id, user.token);
    return { ok: true };
  }
  // Nettoyage : sessions expirées, journal de connexions de plus de 13 mois (données personnelles : adresses IP)
  async function maintenance() {
    const sessions = (await db.run('DELETE FROM sessions WHERE expires < ?', Date.now())).changes;
    const connexions = (await db.run("DELETE FROM connexions WHERE ts < now() - interval '13 months'")).changes;
    return { sessions, connexions };
  }

  // ---------- Audit (super administrateur) ----------
  const logConnexion = (evenement, { email, user_id, ip, appareil, detail } = {}) =>
    db.run('INSERT INTO connexions(ts,email,user_id,evenement,ip,appareil,detail) VALUES (?,?,?,?,?,?,?)',
      now(), email ?? null, user_id ?? null, evenement, ip ?? null, (appareil ?? '').slice(0, 200), detail ?? null);
  async function listConnexions(user, { evenement, q, limit = 300 } = {}) {
    need(user, 'super');
    const w = [], a = [];
    if (evenement) { w.push('c.evenement=?'); a.push(evenement); }
    if (q) { w.push('(c.email ILIKE ? OR c.ip ILIKE ?)'); a.push(`%${q}%`, `%${q}%`); }
    return db.all(`SELECT c.*, u.nom user_nom FROM connexions c LEFT JOIN users u ON u.id=c.user_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.id DESC LIMIT ?`,
      ...a, Math.min(Number(limit) || 300, 2000));
  }
  async function listAudit(user, { limit = 300 } = {}) {
    need(user, 'super');
    return db.all('SELECT a.*, u.nom user_nom FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT ?', Math.min(Number(limit) || 300, 2000));
  }
  async function listSessions(user) {
    need(user, 'super');
    return db.all(`SELECT u.id user_id, u.nom, u.email, u.role, COUNT(*) sessions, MAX(s.expires) expires FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.expires>? GROUP BY u.id, u.nom, u.email, u.role ORDER BY u.nom`, Date.now());
  }
  async function revoquerSessions(user, userId) {
    need(user, 'super');
    const idU = idValide(userId);
    const u = idU ? await db.get('SELECT * FROM users WHERE id=?', idU) : undefined;
    if (!u) throw new AppError('USER', 'Utilisateur introuvable.', 404);
    const n = (await db.run('DELETE FROM sessions WHERE user_id=?', u.id)).changes;
    await logConnexion('SESSION_REVOQUEE', { email: u.email, user_id: u.id, detail: `par ${user.email}` });
    await audit(user, 'SESSIONS_REVOQUEES', { cible: u.email, sessions: n });
    onSessionsFermees(u.id);
    return { revoquees: n };
  }
  async function listUtilisateurs(user) {
    need(user, 'super');
    return db.all(`SELECT u.id,u.nom,u.email,u.role,u.actif,u.son,u.alertes,
      (SELECT MAX(ts) FROM connexions c WHERE c.user_id=u.id AND c.evenement='CONNEXION') derniere_connexion,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id=u.id AND s.expires>?) sessions_actives,
      (SELECT COUNT(*) FROM push_subscriptions p WHERE p.user_id=u.id) push_appareils FROM users u ORDER BY u.id`, Date.now());
  }

  return {
    settle: () => Promise.all([...enAttente]),
    logConnexion, listConnexions, listAudit, listSessions, revoquerSessions, listUtilisateurs,
    tx: db.tx, can, param, seuils, etatDe, audit, stockPrest, odooState, stocks, dashboard, history, listPrets, listAlertes, listRefs, verifier,
    ravitaillement, implantation, transfert, pret, retourPret, regularisation, majOdoo, annuler, modifierOperation, peutModifier, stockInitial, alertesInitiales,
    demande, attribuer, annulerDemande, listDemandes, listSuperviseurs,
    creerUtilisateur, majUtilisateur, ajouterPrestataire, majPrestataire, majParams, changerMotDePasse, maintenance,
    stocksVilles, ajouterVille, majVille, ravitaillementVille, implantationVille,
  };
}
