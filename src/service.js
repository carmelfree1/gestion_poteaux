import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export class AppError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message); this.code = code; this.status = status; this.extra = extra;
  }
}

// Droits par role (verifies cote serveur dans chaque fonction metier)
export const PERMS = {
  super_admin: ['*', 'super'], // tout + gestion des comptes, des prestataires et audit
  admin: ['*'],                // toutes les operations de stock (les prestataires n'ont pas de compte)
};
// '*' = toutes les operations de gestion ; 'super' n'est jamais couvert par '*'
export const can = (user, perm) => !!user && (PERMS[user.role]?.includes(perm) || (perm !== 'super' && PERMS[user.role]?.includes('*')));

const TYPE_PERM = {
  RAVITAILLEMENT: 'ravitaillement', IMPLANTATION: 'implantation', TRANSFERT: 'transfert',
  PRET: 'pret', RETOUR_PRET: 'retour', REGUL_TERRAIN: 'regul_terrain', REGUL_ODOO: 'regul_odoo',
};

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pw, salt, 32).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [, salt, hash] = stored.split('$');
  const h = scryptSync(pw, Buffer.from(salt, 'hex'), 32);
  return timingSafeEqual(h, Buffer.from(hash, 'hex'));
}

const todayStr = () => new Date().toISOString().slice(0, 10);

export function createService(db, { notify = () => 0, onAlert = null } = {}) {
  const enAttente = new Set(); // envois push en cours (utile aux tests)
  const now = () => new Date().toISOString();

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
  }
  const need = (user, perm) => {
    if (!can(user, perm)) throw new AppError('INTERDIT', 'Vous n\'avez pas le droit d\'effectuer cette opération.', 403);
  };
  const param = (k) => db.prepare('SELECT valeur FROM params WHERE cle=?').get(k)?.valeur;
  const seuils = () => ({ critique: Number(param('seuil_critique')), vigilance: Number(param('seuil_vigilance')) });
  const etatDe = (s) => {
    const t = seuils();
    return s < 0 ? 'ANOMALIE' : s <= t.critique ? 'CRITIQUE' : s <= t.vigilance ? 'VIGILANCE' : 'CONFORME';
  };
  const audit = (user, action, detail) =>
    db.prepare('INSERT INTO audit(ts,user_id,action,detail) VALUES (?,?,?,?)').run(now(), user?.id ?? null, action, JSON.stringify(detail ?? {}));

  const qty = (v, nom = 'La quantité') => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new AppError('QUANTITE', `${nom} doit être un nombre entier positif.`);
    return n;
  };
  const dateOk = (v) => {
    const d = v || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d))) throw new AppError('DATE', 'Date invalide.');
    return d;
  };
  const prest = (id) => {
    const p = db.prepare('SELECT * FROM prestataires WHERE id=?').get(Number(id));
    if (!p) throw new AppError('PRESTATAIRE', 'Prestataire introuvable.', 404);
    if (!p.actif) throw new AppError('PRESTATAIRE', `Le prestataire ${p.nom} est désactivé.`);
    return p;
  };

  // ---------- Calcul des stocks (toujours depuis le journal) ----------
  const stockPrest = (id) =>
    db.prepare("SELECT COALESCE(SUM(delta),0) s FROM lignes WHERE scope='TERRAIN' AND prestataire_id=?").get(id).s;
  const currentRef = () => db.prepare('SELECT * FROM refs_odoo ORDER BY id DESC LIMIT 1').get();
  function odooState() {
    const ref = currentRef();
    if (!ref) return null;
    const r = db.prepare(`SELECT COALESCE(SUM(CASE WHEN delta>0 THEN delta END),0) e,
        COALESCE(SUM(CASE WHEN delta<0 THEN -delta END),0) s
        FROM lignes WHERE scope='ODOO' AND odoo_ref_id=?`).get(ref.id);
    return { ref, entrees: r.e, sorties: r.s, disponible: ref.valeur + r.e - r.s };
  }

  // ---------- Moteur : applique une operation de facon atomique ----------
  // Doit etre appele dans tx(). lignes: [{scope, prestataire_id, delta}]
  function applyOp({ type, cle, date, commentaire, doc, user, lignes, allowNegative = false, pret_id = null, op_origine = null }, pending) {
    if (cle) {
      const dup = db.prepare('SELECT id FROM ops WHERE cle=?').get(cle);
      if (dup) return { op_id: dup.id, doublon: true };
    }
    const ref = currentRef();
    const opId = db.prepare(`INSERT INTO ops(cle,type,ts,date_op,user_id,commentaire,reference_doc,pret_id,op_origine,ref_odoo_id)
       VALUES (?,?,?,?,?,?,?,?,?,?)`).run(cle ?? null, type, now(), date, user?.id ?? null, commentaire ?? null, doc ?? null, pret_id, op_origine, ref?.id ?? null).lastInsertRowid;
    const insL = db.prepare('INSERT INTO lignes(op_id,scope,prestataire_id,delta,avant,apres,odoo_ref_id) VALUES (?,?,?,?,?,?,?)');
    const crit = seuils().critique;
    for (const l of lignes) {
      let avant, nom, refId = null;
      if (l.scope === 'TERRAIN') {
        avant = stockPrest(l.prestataire_id);
        nom = db.prepare('SELECT nom FROM prestataires WHERE id=?').get(l.prestataire_id).nom;
      } else {
        const o = odooState();
        if (!o) throw new AppError('ODOO_REF', 'Aucun stock de référence Odoo : saisissez d\'abord la mise à jour du stock Odoo.');
        avant = o.disponible; nom = 'Odoo'; refId = o.ref.id;
      }
      const apres = avant + l.delta;
      if (apres < 0 && l.delta < 0 && !allowNegative)
        throw new AppError('STOCK_INSUFFISANT', `Stock insuffisant pour ${nom} : ${avant} disponible(s), ${-l.delta} demandé(s).`, 409, { disponible: avant });
      insL.run(opId, l.scope, l.prestataire_id ?? null, l.delta, avant, apres, refId);
      if (l.scope === 'TERRAIN' && avant > crit && apres <= crit) {
        const message = `ALERTE STOCK CRITIQUE – ${nom} : ${apres} poteaux restants. Seuil critique : ${crit}. Vérifiez le stock et planifiez le ravitaillement.`;
        const id = db.prepare('INSERT INTO alertes(ts,prestataire_id,stock,seuil,op_id,message) VALUES (?,?,?,?,?,?)')
          .run(now(), l.prestataire_id, apres, crit, opId, message).lastInsertRowid;
        pending.push({ alerte: { id, prestataire_id: l.prestataire_id, nom, stock: apres, message } });
      }
    }
    return { op_id: Number(opId), doublon: false };
  }

  function run(fn) {
    const pending = [];
    const res = tx(() => fn(pending));
    for (const p of pending) if (p.alerte) dispatchAlert(p.alerte);
    notify({ type: 'change' });
    return res;
  }
  function dispatchAlert(a) {
    const n = notify({ type: 'alerte', alerte: a });
    db.prepare('UPDATE alertes SET statut_envoi=?, tentatives=tentatives+1 WHERE id=?')
      .run(n > 0 ? `LIVRÉE EN APP (${n} appareil(s))` : 'ENREGISTRÉE – aucune page ouverte', a.id);
    if (onAlert) { // notification push en arriere-plan, sans bloquer l'operation de stock
      const p = Promise.resolve().then(() => onAlert(a)).catch((e) => console.error('Push :', e.message)).finally(() => enAttente.delete(p));
      enAttente.add(p);
    }
  }

  // ---------- Operations metier ----------
  function ravitaillement(user, b) {
    need(user, 'ravitaillement');
    const q = qty(b.quantite), p = prest(b.prestataire_id), date = dateOk(b.date);
    const source = b.source === 'ODOO' ? 'ODOO' : 'EXTERNE';
    return run((pend) => applyOp({
      type: 'RAVITAILLEMENT', cle: b.cle, date, user, commentaire: b.commentaire, doc: b.reference,
      lignes: [...(source === 'ODOO' ? [{ scope: 'ODOO', delta: -q }] : []), { scope: 'TERRAIN', prestataire_id: p.id, delta: q }],
    }, pend));
  }
  function implantation(user, b) {
    need(user, 'implantation');
    const q = qty(b.quantite, 'Le nombre de poteaux implantés'), p = prest(b.prestataire_id), date = dateOk(b.date);
    return run((pend) => applyOp({
      type: 'IMPLANTATION', cle: b.cle, date, user, commentaire: b.commentaire,
      lignes: [{ scope: 'TERRAIN', prestataire_id: p.id, delta: -q }],
    }, pend));
  }
  function transfert(user, b) {
    need(user, 'transfert');
    const q = qty(b.quantite), d = prest(b.donneur_id), r = prest(b.receveur_id), date = dateOk(b.date);
    if (d.id === r.id) throw new AppError('TRANSFERT', 'Le donneur et le receveur doivent être différents.');
    return run((pend) => applyOp({
      type: 'TRANSFERT', cle: b.cle, date, user, commentaire: b.commentaire, doc: b.reference,
      lignes: [{ scope: 'TERRAIN', prestataire_id: d.id, delta: -q }, { scope: 'TERRAIN', prestataire_id: r.id, delta: q }],
    }, pend));
  }
  function pret(user, b) {
    need(user, 'pret');
    const q = qty(b.quantite), date = dateOk(b.date);
    if (!b.beneficiaire?.trim()) throw new AppError('PRET', 'Le bénéficiaire est obligatoire.');
    const source = b.source === 'AUTRE' ? 'AUTRE' : 'ODOO';
    return run((pend) => {
      if (b.cle && db.prepare('SELECT 1 FROM ops WHERE cle=?').get(b.cle)) return applyOp({ cle: b.cle }, pend);
      const n = db.prepare('SELECT COUNT(*)+1 n FROM prets').get().n;
      const pid = db.prepare(`INSERT INTO prets(ref,ts,date_pret,beneficiaire,activite,quantite,source,user_id,commentaire)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(`PRET-${String(n).padStart(4, '0')}`, now(), date, b.beneficiaire.trim(), b.activite ?? null, q, source, user.id, b.commentaire ?? null).lastInsertRowid;
      return { ...applyOp({
        type: 'PRET', cle: b.cle, date, user, commentaire: b.commentaire, pret_id: Number(pid),
        lignes: source === 'ODOO' ? [{ scope: 'ODOO', delta: -q }] : [],
      }, pend), pret_id: Number(pid) };
    });
  }
  function retourPret(user, pretId, b) {
    need(user, 'retour');
    const q = qty(b.quantite, 'La quantité restituée'), date = dateOk(b.date);
    return run((pend) => {
      if (b.cle && db.prepare('SELECT 1 FROM ops WHERE cle=?').get(b.cle)) return applyOp({ cle: b.cle }, pend);
      const p = db.prepare('SELECT * FROM prets WHERE id=?').get(Number(pretId));
      if (!p) throw new AppError('PRET', 'Prêt introuvable.', 404);
      if (p.statut === 'ANNULÉ') throw new AppError('PRET', 'Ce prêt est annulé.');
      const reste = p.quantite - p.restitue;
      if (q > reste) throw new AppError('RETOUR', `Restitution supérieure au solde restant (${reste}).`, 409, { reste });
      const r = applyOp({
        type: 'RETOUR_PRET', cle: b.cle, date, user, commentaire: b.commentaire, pret_id: p.id,
        lignes: p.source === 'ODOO' ? [{ scope: 'ODOO', delta: q }] : [],
      }, pend);
      db.prepare("UPDATE prets SET restitue=restitue+?, statut=CASE WHEN restitue+?=quantite THEN 'RESTITUÉ' ELSE statut END WHERE id=?").run(q, q, p.id);
      return r;
    });
  }
  function regularisation(user, b) {
    const delta = Number(b.delta);
    if (!Number.isInteger(delta) || delta === 0) throw new AppError('QUANTITE', 'L\'écart doit être un entier non nul.');
    if (!b.motif?.trim()) throw new AppError('MOTIF', 'Un motif est obligatoire pour une régularisation.');
    const date = dateOk(b.date);
    if (b.cible === 'ODOO') {
      need(user, 'regul_odoo');
      return run((pend) => applyOp({ type: 'REGUL_ODOO', cle: b.cle, date, user, commentaire: b.motif, allowNegative: false, lignes: [{ scope: 'ODOO', delta }] }, pend));
    }
    need(user, 'regul_terrain');
    const p = prest(b.prestataire_id);
    return run((pend) => applyOp({ type: 'REGUL_TERRAIN', cle: b.cle, date, user, commentaire: b.motif, allowNegative: user.role === 'admin', lignes: [{ scope: 'TERRAIN', prestataire_id: p.id, delta }] }, pend));
  }

  // Mise a jour manuelle du stock Odoo (nouveau point de reference)
  function majOdoo(user, b) {
    need(user, 'odoo_ref');
    const v = Number(b.valeur);
    if (!Number.isInteger(v) || v < 0) throw new AppError('QUANTITE', 'Le stock Odoo doit être un entier positif ou nul.');
    const date = dateOk(b.date_releve);
    return run((pend) => {
      if (b.cle && db.prepare('SELECT 1 FROM ops WHERE cle=?').get(b.cle)) return applyOp({ cle: b.cle }, pend);
      const cur = odooState();
      // Mouvements Odoo de la reference courante enregistres APRES l'heure du releve : rapprochement necessaire
      let ambigus = [];
      if (cur) {
        const releveTs = b.heure_releve ? new Date(`${date}T${b.heure_releve}`).toISOString() : null;
        if (releveTs) {
          ambigus = db.prepare(`SELECT l.id, o.type, l.delta, o.ts FROM lignes l JOIN ops o ON o.id=l.op_id
            WHERE l.scope='ODOO' AND l.odoo_ref_id=? AND o.ts > ?`).all(cur.ref.id, releveTs);
        }
        if (ambigus.length && !['inclus', 'posterieurs'].includes(b.rapprochement))
          throw new AppError('RAPPROCHEMENT', `${ambigus.length} mouvement(s) Odoo ont été enregistrés après l'heure du relevé. Indiquez s'ils sont déjà inclus dans la nouvelle valeur (« inclus ») ou s'ils lui sont postérieurs (« posterieurs »).`, 409, { mouvements: ambigus });
      }
      const refId = Number(db.prepare(`INSERT INTO refs_odoo(valeur,date_releve,ts,motif,user_id,ancienne_valeur,ecart) VALUES (?,?,?,?,?,?,?)`)
        .run(v, date, now(), b.motif ?? null, user.id, cur?.disponible ?? null, cur ? v - cur.disponible : null).lastInsertRowid);
      if (ambigus.length) {
        // Les lignes ne sont pas modifiees ; la decision est tracee. « posterieurs » => elles s'appliquent aussi a la nouvelle reference.
        const ins = db.prepare('INSERT INTO rapprochements(ref_id,ligne_id,decision,ts,user_id) VALUES (?,?,?,?,?)');
        for (const a of ambigus) ins.run(refId, a.id, b.rapprochement, now(), user.id);
        if (b.rapprochement === 'posterieurs') {
          const o = db.prepare('INSERT INTO ops(type,ts,date_op,user_id,commentaire,ref_odoo_id) VALUES (?,?,?,?,?,?)');
          // Reporte chaque mouvement posterieur comme ligne de report sur la nouvelle reference
          const op = Number(o.run('REPORT_RAPPROCHEMENT', now(), date, user.id, 'Report des mouvements postérieurs au relevé', refId).lastInsertRowid);
          let courant = v;
          for (const a of ambigus) {
            db.prepare('INSERT INTO lignes(op_id,scope,delta,avant,apres,odoo_ref_id) VALUES (?,?,?,?,?,?)').run(op, 'ODOO', a.delta, courant, courant + a.delta, refId);
            courant += a.delta;
          }
        }
      }
      const fin = odooState();
      const res = applyOp({ type: 'MAJ_ODOO', cle: b.cle, date, user, commentaire: b.motif ?? 'Mise à jour du stock Odoo', lignes: [] }, pend);
      audit(user, 'MAJ_ODOO', { ancienne: cur?.disponible ?? null, nouvelle: v, calcule_apres: fin.disponible });
      return { ...res, ref_id: refId, ancienne_valeur: cur?.disponible ?? null, ecart: cur ? v - cur.disponible : null, disponible: fin.disponible };
    });
  }

  // Correction par contrepassation (rien n'est supprime)
  function annuler(user, opId, motif) {
    if (!motif?.trim()) throw new AppError('MOTIF', 'Un motif est obligatoire pour une correction.');
    return run((pend) => {
      const op = db.prepare('SELECT * FROM ops WHERE id=?').get(Number(opId));
      if (!op) throw new AppError('OP', 'Opération introuvable.', 404);
      const perm = TYPE_PERM[op.type];
      if (!perm) throw new AppError('OP', 'Ce type d\'opération ne peut pas être annulé.');
      need(user, perm);
      if (op.statut === 'ANNULE') throw new AppError('OP', 'Opération déjà annulée.', 409);
      const ref = currentRef();
      const lignes = db.prepare('SELECT * FROM lignes WHERE op_id=?').all(op.id)
        // La partie Odoo n'est contrepassee que si elle appartient encore a la reference courante
        .filter((l) => l.scope === 'TERRAIN' || (ref && l.odoo_ref_id === ref.id))
        .map((l) => ({ scope: l.scope, prestataire_id: l.prestataire_id, delta: -l.delta }));
      if (op.type === 'PRET') {
        const p = db.prepare('SELECT * FROM prets WHERE id=?').get(op.pret_id);
        if (p.restitue > 0) throw new AppError('PRET', 'Ce prêt a déjà des restitutions : annulez-les d\'abord.', 409);
        db.prepare("UPDATE prets SET statut='ANNULÉ' WHERE id=?").run(p.id);
      }
      if (op.type === 'RETOUR_PRET') {
        const q = db.prepare("SELECT COALESCE(SUM(delta),0) q FROM lignes WHERE op_id=?").get(op.id).q;
        const p = db.prepare('SELECT * FROM prets WHERE id=?').get(op.pret_id);
        // quantite du retour : portee par la ligne Odoo ; pour source AUTRE on ne peut pas la deduire
        if (p.source === 'AUTRE') throw new AppError('PRET', 'Annulation de retour non supportée pour un prêt hors Odoo.');
        db.prepare("UPDATE prets SET restitue=restitue-?, statut='EN COURS' WHERE id=?").run(q, p.id);
      }
      const r = applyOp({ type: 'CONTREPASSATION', date: todayStr(), user, commentaire: motif, lignes, op_origine: op.id, pret_id: op.pret_id }, pend);
      db.prepare("UPDATE ops SET statut='ANNULE', annulee_par=? WHERE id=?").run(r.op_id, op.id);
      audit(user, 'ANNULATION', { op: op.id, motif });
      return r;
    });
  }

  // Import initial (stock d'ouverture) : une seule fois par prestataire
  function stockInitial(user, prestataireId, quantite, cle) {
    need(user, '*');
    const p = prest(prestataireId);
    return run((pend) => applyOp({
      type: 'STOCK_INITIAL', cle, date: todayStr(), user, commentaire: 'Stock d\'ouverture',
      lignes: quantite ? [{ scope: 'TERRAIN', prestataire_id: p.id, delta: quantite }] : [],
    }, pend));
  }

  // Alerte initiale : prestataires deja critiques et sans aucune alerte enregistree
  function alertesInitiales(user) {
    need(user, '*');
    const crit = seuils().critique, created = [];
    for (const s of stocks()) {
      if (s.stock > crit || db.prepare('SELECT 1 FROM alertes WHERE prestataire_id=?').get(s.id)) continue;
      const message = `ALERTE STOCK CRITIQUE – ${s.nom} : ${s.stock} poteaux restants. Seuil critique : ${crit}. Vérifiez le stock et planifiez le ravitaillement.`;
      const id = Number(db.prepare('INSERT INTO alertes(ts,prestataire_id,stock,seuil,message) VALUES (?,?,?,?,?)').run(now(), s.id, s.stock, crit, message).lastInsertRowid);
      created.push({ id, prestataire_id: s.id, nom: s.nom, stock: s.stock, message });
    }
    created.forEach(dispatchAlert);
    return created;
  }

  // ---------- Lectures ----------
  function stocks() {
    return db.prepare('SELECT * FROM prestataires WHERE actif=1 ORDER BY nom').all().map((p) => {
      const s = stockPrest(p.id);
      const l = db.prepare(`SELECT MAX(o.date_op) d FROM ops o WHERE o.type='RAVITAILLEMENT' AND o.statut='VALIDE' AND EXISTS
        (SELECT 1 FROM lignes l WHERE l.op_id=o.id AND l.prestataire_id=?)`).get(p.id).d;
      return { id: p.id, nom: p.nom, stock: s, etat: etatDe(s), dernier_ravitaillement: l };
    });
  }
  const sumOps = (type, extra = '', args = []) => db.prepare(
    `SELECT COALESCE(SUM(ABS(l.delta)),0) q FROM lignes l JOIN ops o ON o.id=l.op_id
     WHERE o.type=? AND o.statut='VALIDE' AND l.scope='TERRAIN' AND ${type === 'TRANSFERT' ? 'l.delta>0' : '1=1'} ${extra}`).get(type, ...args).q;
  // les contrepassations sont des ops separees : on soustrait leur effet pour rester coherent
  function net(type, extra = '', args = []) { return sumOps(type, extra, args); }

  function dashboard() {
    const o = odooState(), st = stocks();
    const today = todayStr();
    const d0 = new Date(); const wk = new Date(d0 - ((d0.getDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    const mo = today.slice(0, 8) + '01';
    const imp = (from) => net('IMPLANTATION', 'AND o.date_op>=?', [from]);
    const terrain = st.reduce((a, s) => a + s.stock, 0);
    const distincts = param('odoo_terrain_distincts') === 'oui';
    const prets = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(quantite-restitue),0) reste FROM prets WHERE statut='EN COURS'").get();
    const evol = db.prepare(`SELECT o.date_op d, SUM(-l.delta) q FROM ops o JOIN lignes l ON l.op_id=o.id
      WHERE o.type='IMPLANTATION' AND o.statut='VALIDE' AND o.date_op>=date('now','-29 day') GROUP BY o.date_op ORDER BY o.date_op`).all();
    return {
      seuils: seuils(),
      odoo: o && { reference: o.ref.valeur, date_releve: o.ref.date_releve, maj: o.ref.ts, entrees: o.entrees, sorties: o.sorties, disponible: o.disponible },
      terrain: {
        total: terrain, critiques: st.filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE').length,
        implantations: net('IMPLANTATION'), ravitaillements: net('RAVITAILLEMENT'),
        transferts: db.prepare("SELECT COUNT(*) n FROM ops WHERE type='TRANSFERT' AND statut='VALIDE'").get().n,
      },
      total: !o ? { valeur: null, avertissement: 'Stock Odoo non renseigné.' }
        : { valeur: distincts ? o.disponible + terrain : null,
            avertissement: distincts ? null : 'Rapprochement nécessaire : confirmez que le stock Odoo et le stock terrain sont distincts (Paramètres) avant d\'additionner.' },
      indicateurs: { aujourdhui: imp(today), semaine: imp(wk), mois: imp(mo), prets_en_cours: prets.n, reste_a_restituer: prets.reste },
      stocks: st, evolution: evol,
      dernieres: history({ limit: 8 }),
      synchro: now(),
    };
  }

  function history({ from, to, prestataire_id, user_id, type, q, limit = 200 } = {}) {
    const w = [], a = [];
    if (from) { w.push('o.date_op>=?'); a.push(from); }
    if (to) { w.push('o.date_op<=?'); a.push(to); }
    if (type) { w.push('o.type=?'); a.push(type); }
    if (user_id) { w.push('o.user_id=?'); a.push(Number(user_id)); }
    if (prestataire_id) { w.push('EXISTS (SELECT 1 FROM lignes x WHERE x.op_id=o.id AND x.prestataire_id=?)'); a.push(Number(prestataire_id)); }
    if (q) { w.push("(o.reference_doc LIKE ? OR o.commentaire LIKE ? OR CAST(o.id AS TEXT)=?)"); a.push(`%${q}%`, `%${q}%`, q); }
    const ops = db.prepare(`SELECT o.*, u.nom user_nom FROM ops o LEFT JOIN users u ON u.id=o.user_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY o.id DESC LIMIT ?`).all(...a, Math.min(Number(limit) || 200, 1000));
    const ls = db.prepare(`SELECT l.*, p.nom prestataire FROM lignes l LEFT JOIN prestataires p ON p.id=l.prestataire_id WHERE l.op_id=?`);
    return ops.map((o) => ({ ...o, lignes: ls.all(o.id) }));
  }

  function listPrets() {
    return db.prepare(`SELECT p.*, p.quantite-p.restitue reste, u.nom user_nom FROM prets p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC`).all();
  }
  const listAlertes = () => db.prepare(`SELECT a.*, p.nom prestataire FROM alertes a LEFT JOIN prestataires p ON p.id=a.prestataire_id ORDER BY a.id DESC LIMIT 200`).all();
  const listRefs = () => db.prepare('SELECT r.*, u.nom user_nom FROM refs_odoo r LEFT JOIN users u ON u.id=r.user_id ORDER BY r.id DESC').all();

  // Verifie que le journal est coherent (utilise par les tests et /api/verif)
  function verifier() {
    const pb = db.prepare("SELECT prestataire_id, SUM(delta) s FROM lignes WHERE scope='TERRAIN' GROUP BY prestataire_id").all();
    const chaine = [];
    for (const p of pb) {
      const ls = db.prepare("SELECT * FROM lignes WHERE scope='TERRAIN' AND prestataire_id=? ORDER BY id").all(p.prestataire_id);
      let c = 0; for (const l of ls) { if (l.avant !== c || l.apres !== c + l.delta) chaine.push({ ligne: l.id }); c = l.apres; }
    }
    return { incoherences: chaine, negatifs: stocks().filter((s) => s.stock < 0).map((s) => s.nom) };
  }

  // ---------- Administration ----------
  function creerUtilisateur(user, b) {
    need(user, 'super');
    if (!b.email || !b.nom || !PERMS[b.role]) throw new AppError('USER', 'Nom, e-mail et rôle valides requis.');
    if (!b.mot_de_passe || b.mot_de_passe.length < 8) throw new AppError('USER', 'Mot de passe : 8 caractères minimum.');
    try {
      const id = db.prepare('INSERT INTO users(nom,email,role,pass_hash) VALUES (?,?,?,?)').run(b.nom, b.email.toLowerCase(), b.role, hashPassword(b.mot_de_passe)).lastInsertRowid;
      audit(user, 'USER_CREE', { id: Number(id), email: b.email.toLowerCase(), role: b.role });
      return { id: Number(id) };
    } catch (e) { if (/UNIQUE/.test(e.message)) throw new AppError('USER', 'Cet e-mail existe déjà.'); throw e; }
  }
  function majUtilisateur(user, id, b) {
    need(user, 'super');
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(Number(id));
    if (!u) throw new AppError('USER', 'Utilisateur introuvable.', 404);
    if (b.role && !PERMS[b.role]) throw new AppError('USER', 'Rôle invalide.');
    const role = b.role ?? u.role, actif = b.actif === undefined ? u.actif : b.actif ? 1 : 0;
    if (b.alertes !== undefined) db.prepare('UPDATE users SET alertes=? WHERE id=?').run(b.alertes ? 1 : 0, u.id);
    if (u.id === user.id && (role !== 'super_admin' || !actif)) throw new AppError('USER', 'Vous ne pouvez pas retirer vos propres droits de super administrateur ni désactiver votre compte.');
    if (u.role === 'super_admin' && (role !== 'super_admin' || !actif) && db.prepare("SELECT COUNT(*) n FROM users WHERE role='super_admin' AND actif=1").get().n <= 1)
      throw new AppError('USER', 'Il doit rester au moins un super administrateur actif.');
    db.prepare('UPDATE users SET role=?, actif=?, nom=? WHERE id=?').run(role, actif, b.nom ?? u.nom, u.id);
    if (b.mot_de_passe) {
      if (b.mot_de_passe.length < 8) throw new AppError('USER', 'Mot de passe : 8 caractères minimum.');
      db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(b.mot_de_passe), u.id);
    }
    if (!actif) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    audit(user, 'USER_MAJ', { id: u.id, email: u.email, role_avant: u.role, role, actif_avant: !!u.actif, actif: !!actif, mot_de_passe_reinitialise: !!b.mot_de_passe });
    notify({ type: 'change' });
    return { ok: true };
  }
  function ajouterPrestataire(user, nom) {
    need(user, 'super');
    if (!nom?.trim()) throw new AppError('PRESTATAIRE', 'Nom requis.');
    try { const id = db.prepare('INSERT INTO prestataires(nom) VALUES (?)').run(nom.trim().toUpperCase()).lastInsertRowid; audit(user, 'PRESTATAIRE_AJOUTE', { id: Number(id), nom: nom.trim().toUpperCase() }); notify({ type: 'change' }); return { id: Number(id) }; }
    catch (e) { if (/UNIQUE/.test(e.message)) throw new AppError('PRESTATAIRE', 'Ce prestataire existe déjà.'); throw e; }
  }
  function majPrestataire(user, id, b) {
    need(user, 'super');
    if (b.actif === false && stockPrest(Number(id)) !== 0) throw new AppError('PRESTATAIRE', 'Désactivation impossible : le stock n\'est pas à zéro.');
    audit(user, 'PRESTATAIRE_MAJ', { id: Number(id), ...b });
    if (b.nom !== undefined) db.prepare('UPDATE prestataires SET nom=? WHERE id=?').run(b.nom.trim().toUpperCase(), Number(id));
    if (b.actif !== undefined) db.prepare('UPDATE prestataires SET actif=? WHERE id=?').run(b.actif ? 1 : 0, Number(id));
    notify({ type: 'change' });
    return { ok: true };
  }
  function majParams(user, b) {
    need(user, '*');
    const s = db.prepare('UPDATE params SET valeur=? WHERE cle=?');
    const nb = (v, n) => { if (!Number.isInteger(Number(v)) || Number(v) < 0) throw new AppError('PARAM', `${n} invalide.`); return String(Number(v)); };
    const c = b.seuil_critique !== undefined ? nb(b.seuil_critique, 'Seuil critique') : param('seuil_critique');
    const v = b.seuil_vigilance !== undefined ? nb(b.seuil_vigilance, 'Seuil de vigilance') : param('seuil_vigilance');
    if (Number(c) >= Number(v)) throw new AppError('PARAM', 'Le seuil critique doit être inférieur au seuil de vigilance.');
    s.run(c, 'seuil_critique'); s.run(v, 'seuil_vigilance');
    if (b.odoo_terrain_distincts !== undefined) s.run(b.odoo_terrain_distincts === 'oui' ? 'oui' : 'non', 'odoo_terrain_distincts');
    audit(user, 'PARAMS', b);
    notify({ type: 'change' });
    return { ok: true };
  }

  // ---------- Audit (super administrateur) ----------
  function logConnexion(evenement, { email, user_id, ip, appareil, detail } = {}) {
    db.prepare('INSERT INTO connexions(ts,email,user_id,evenement,ip,appareil,detail) VALUES (?,?,?,?,?,?,?)')
      .run(now(), email ?? null, user_id ?? null, evenement, ip ?? null, (appareil ?? '').slice(0, 200), detail ?? null);
  }
  function listConnexions(user, { evenement, q, limit = 300 } = {}) {
    need(user, 'super');
    const w = [], a = [];
    if (evenement) { w.push('evenement=?'); a.push(evenement); }
    if (q) { w.push('(email LIKE ? OR ip LIKE ?)'); a.push(`%${q}%`, `%${q}%`); }
    return db.prepare(`SELECT c.*, u.nom user_nom FROM connexions c LEFT JOIN users u ON u.id=c.user_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.id DESC LIMIT ?`)
      .all(...a, Math.min(Number(limit) || 300, 2000));
  }
  function listAudit(user, { limit = 300 } = {}) {
    need(user, 'super');
    return db.prepare('SELECT a.*, u.nom user_nom FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT ?').all(Math.min(Number(limit) || 300, 2000));
  }
  function listSessions(user) {
    need(user, 'super');
    return db.prepare(`SELECT u.id user_id, u.nom, u.email, u.role, COUNT(*) sessions, MAX(s.expires) expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.expires>? GROUP BY u.id ORDER BY u.nom`).all(Date.now());
  }
  function revoquerSessions(user, userId) {
    need(user, 'super');
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(Number(userId));
    if (!u) throw new AppError('USER', 'Utilisateur introuvable.', 404);
    const n = Number(db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id).changes);
    logConnexion('SESSION_REVOQUEE', { email: u.email, user_id: u.id, detail: `par ${user.email}` });
    audit(user, 'SESSIONS_REVOQUEES', { cible: u.email, sessions: n });
    return { revoquees: n };
  }
  function listUtilisateurs(user) {
    need(user, 'super');
    return db.prepare(`SELECT u.id,u.nom,u.email,u.role,u.actif,u.son,u.alertes,
      (SELECT MAX(ts) FROM connexions c WHERE c.user_id=u.id AND c.evenement='CONNEXION') derniere_connexion,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id=u.id AND s.expires>?) sessions_actives,
      (SELECT COUNT(*) FROM push_subscriptions p WHERE p.user_id=u.id) push_appareils FROM users u ORDER BY u.id`).all(Date.now());
  }

  return {
    settle: () => Promise.all([...enAttente]),
    logConnexion, listConnexions, listAudit, listSessions, revoquerSessions, listUtilisateurs,
    tx, can, param, seuils, etatDe, audit, stockPrest, odooState, stocks, dashboard, history, listPrets, listAlertes, listRefs, verifier,
    ravitaillement, implantation, transfert, pret, retourPret, regularisation, majOdoo, annuler, stockInitial, alertesInitiales,
    creerUtilisateur, majUtilisateur, ajouterPrestataire, majPrestataire, majParams,
  };
}
