import http from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { extname, join, normalize, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './env.js';
import { openDb } from './db.js';
import { createService, AppError, can, ACTIVITES } from './service.js';
import { analyserClasseur, analyserImplantations, apercu, importerClasseur } from './import_excel.js';
import { LIMITES as LIMITES_XLSX } from './xlsx.js';
import { verifier, hacher, doitEtreRehache, HASH_FACTICE } from './motdepasse.js';
import { createPush } from './push.js';
import { creerComptes } from './seed.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const hashToken = (t) => createHash('sha256').update(String(t)).digest('hex');
const SESSION_MS = Number(env('SESSION_HOURS', 12)) * 3600 * 1000;
// Un même compte tolère au plus UN ordinateur ET UN mobile connectés en même temps (jamais deux appareils du même type).
const typeAppareil = (ua) => (/Mobi|Android|iPhone|iPad|iPod/i.test(ua || '') ? 'mobile' : 'ordinateur');
// Écritures de stock : la clé d'idempotence est OBLIGATOIRE (un double envoi - double clic, coupure réseau puis nouvel essai - ne doit jamais créer deux opérations).
// 8 à 100 caractères : une clé trop courte pourrait être réutilisée par erreur et faire ignorer une vraie opération.
const CLE_REQUISE = [/^\/api\/(ravitaillements|implantations|transferts|prets|regularisations|odoo|demandes)$/, /^\/api\/prets\/\d+\/retour$/, /^\/api\/operations\/\d+$/, /^\/api\/demandes\/\d+\/attribuer$/, /^\/api\/villes\/(ravitaillements|implantations)$/];
const CLE_VALIDE = /^[A-Za-z0-9_.:-]{8,100}$/;
const INACTIVITE_MS = Number(env('SESSION_IDLE_MINUTES', 30)) * 60 * 1000; // déconnexion automatique après ce délai SANS activité de l'utilisateur

export function pushDepuisEnv() {
  return {
    publicKey: env('VAPID_PUBLIC_KEY'), privateKey: env('VAPID_PRIVATE_KEY'), subject: env('VAPID_SUBJECT'),
    ...(env('PUSH_ALLOWED_HOSTS') ? { allowedHosts: env('PUSH_ALLOWED_HOSTS').split(',').map((h) => h.trim()) } : {}),
    allowHttp: env('PUSH_ALLOW_HTTP') === '1',
  };
}

// Politique de sécurité du contenu : scripts uniquement de l'application ; polices Google (Barlow, Public Sans) ; images et masques d'icônes en data:
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

// modificateur : e-mail du SEUL compte autorisé à modifier un enregistrement (par défaut MODIFICATEUR_EMAIL, sinon le compte ADMIN_EMAIL de l'environnement).
export function createApp(db, { pushOptions = pushDepuisEnv(), trustProxy = env('TRUST_PROXY') === '1', modificateur = env('MODIFICATEUR_EMAIL') || env('ADMIN_EMAIL') || '', inactiviteMs = INACTIVITE_MS, balayageMs = 60000 } = {}) {
  const push = createPush(db, pushOptions);
  const clients = new Set(); // flux SSE ouverts : { res, user }
  const notify = (evt) => {
    let n = 0;
    for (const c of clients) {
      if (evt.type === 'alerte' && !c.user.alertes) continue; // destinataires configures
      c.res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.alerte ?? {})}\n\n`);
      n++;
    }
    return n;
  };
  // Ferme les flux temps réel (déconnexion, mot de passe changé, compte désactivé). « sauf » = jeton de session à conserver.
  const fermerFlux = ({ userId, token, sauf }) => {
    for (const c of [...clients]) {
      if ((token && c.user.token === token) || (userId && c.user.id === userId && c.user.token !== sauf)) { try { c.res.end(); } catch {} clients.delete(c); }
    }
  };
  // Évènement temps réel destiné à UN SEUL compte (ex. alerte de sécurité), quel que soit son réglage « alertes » (toujours affiché).
  const notifyUser = (userId, evt) => {
    for (const c of clients) if (c.user.id === userId) { try { c.res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.data ?? {})}\n\n`); } catch {} }
  };
  const svc = createService(db, { notify, onAlert: (a) => push.envoyerAlerte(a), onSessionsFermees: (userId, sauf) => fermerFlux({ userId, sauf }), modificateur });
  // Derriere un tunnel / reverse proxy HTTPS : n'activer TRUST_PROXY=1 que si le serveur n'est joignable QUE par ce proxy
  // (HOST=127.0.0.1). Sinon un client pourrait falsifier son adresse IP.
  const clientIp = (req) => {
    if (trustProxy) {
      const cf = req.headers['cf-connecting-ip'];
      if (cf) return String(cf).slice(0, 64);
      const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (xff.length) return xff.at(-1).slice(0, 64);
    }
    return req.socket.remoteAddress;
  };
  const estHttps = (req) => trustProxy && req.headers['x-forwarded-proto'] === 'https';
  const cookieSession = (req, valeur, secondes) =>
    `sid=${valeur}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${secondes}${estHttps(req) ? '; Secure' : ''}`;
  const FENETRE = 15 * 60 * 1000;
  const tentatives = new Map(), tentativesCompte = new Map();   // par adresse IP / par e-mail : { n, until, debut }
  const lire = (m, k) => {
    const e = m.get(k), t = Date.now();
    return !e || (e.until < t && t - e.debut > FENETRE) ? { n: 0, until: 0, debut: t } : e;
  };
  const purger = (m) => {
    if (m.size < 2000) return;
    const t = Date.now(); for (const [k, v] of m) if (v.until < t && t - v.debut > FENETRE) m.delete(k);
    while (m.size > 10000) m.delete(m.keys().next().value);
  };

  // Session : valide si non expirée (durée maximale SESSION_HOURS) ET active depuis moins de `inactiviteMs`.
  // `compter` = la requête est une action de l'utilisateur : elle prolonge la session (les rafraîchissements automatiques, le temps réel et la route de santé ne comptent pas).
  const expirerSession = async (jeton, s, req) => {
    await db.run('DELETE FROM sessions WHERE token=?', jeton);
    fermerFlux({ token: jeton });
    await svc.logConnexion('EXPIRATION', { email: s.email, user_id: s.user_id, ip: req ? clientIp(req) : null, appareil: req?.headers['user-agent'], detail: `inactivité de plus de ${Math.round(inactiviteMs / 60000)} min` });
  };
  const userFromReq = async (req, compter = false) => {
    const m = /(?:^|;\s*)sid=([A-Za-z0-9_-]+)/.exec(req.headers.cookie || '');
    if (!m) return null;
    const jeton = hashToken(m[1]), t = Date.now();
    const s = await db.get('SELECT s.token, s.activite, u.id AS user_id, u.nom, u.email, u.role, u.son, u.alertes FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.actif=1', jeton, t);
    if (!s) return null;
    if (s.activite !== null && s.activite !== undefined && t - Number(s.activite) > inactiviteMs) {
      await expirerSession(jeton, s, req);
      throw new AppError('SESSION_INACTIVE', `Session expirée après ${Math.round(inactiviteMs / 60000)} minute${inactiviteMs > 90000 ? 's' : ''} d'inactivité. Reconnectez-vous.`, 401);
    }
    if (s.activite === null || s.activite === undefined || (compter && t - Number(s.activite) > 15000)) // au plus une écriture toutes les 15 s par session
      await db.run('UPDATE sessions SET activite=? WHERE token=?', t, jeton);
    return { id: s.user_id, nom: s.nom, email: s.email, role: s.role, son: s.son, alertes: s.alertes, token: jeton };
  };
  const readBody = (req) => new Promise((ok, ko) => {
    const morceaux = []; let taille = 0;
    req.on('data', (c) => { taille += c.length; if (taille > 1e6) { ko(new AppError('TAILLE', 'Requête trop grande.', 413)); req.destroy(); return; } morceaux.push(c); });
    req.on('end', () => {
      try { const d = Buffer.concat(morceaux).toString('utf8'); const v = d ? JSON.parse(d) : {}; ok(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); }
      catch { ko(new AppError('JSON', 'Corps JSON invalide.')); }
    });
    req.on('error', () => ko(new AppError('JSON', 'Requête interrompue.')));
  });
  // Corps binaire (classeur Excel) : taille plafonnée pendant la réception.
  const readRaw = (req, max) => new Promise((ok, ko) => {
    const morceaux = []; let taille = 0;
    req.on('data', (c) => { taille += c.length; if (taille > max) { ko(new AppError('TAILLE', `Fichier trop volumineux (maximum ${max / 1024 / 1024} Mo).`, 413)); req.destroy(); return; } morceaux.push(c); });
    req.on('end', () => ok(Buffer.concat(morceaux)));
    req.on('error', () => ko(new AppError('IMPORT', 'Envoi interrompu.')));
  });
  const send = (res, code, body, headers = {}) => {
    const isStr = typeof body === 'string';
    res.writeHead(code, { 'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(isStr ? body : JSON.stringify(body));
  };
  // Une cellule texte qui commence par = + - @ serait exécutée comme formule par Excel : on la préfixe d'une apostrophe (les nombres restent des nombres).
  const cellule = (c) => { let t = String(c ?? ''); if (typeof c === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
  const csv = (rows) => '\ufeff' + rows.map((r) => r.map(cellule).join(';')).join('\n');

  async function api(req, res, url) {
    const path = url.pathname, m = req.method, q = Object.fromEntries(url.searchParams);
    // Santé : par défaut SANS interroger la base (l'hébergeur appelle cette route en continu ; interroger la base la garderait éveillée
    // 24 h sur 24 et épuiserait le quota gratuit de Neon). « ?base=1 » vérifie aussi la base (500 si elle ne répond pas).
    if (path === '/api/sante') { if (q.base === '1') await db.get('SELECT 1 AS ok'); return send(res, 200, { ok: true }); }
    if (path === '/api/login' && m === 'POST') {
      const b = await readBody(req);
      const ip = clientIp(req), appareil = req.headers['user-agent'], email = String(b.email || '').toLowerCase().slice(0, 200);
      const t = lire(tentatives, ip), tc = lire(tentativesCompte, email);
      if (t.until > Date.now() || tc.until > Date.now()) { await svc.logConnexion('BLOQUE', { email, ip, appareil, detail: tc.until > Date.now() ? 'trop de tentatives sur ce compte' : 'trop de tentatives' }); throw new AppError('TROP_ESSAIS', 'Trop de tentatives. Réessayez dans une minute.', 429); }
      const u = await db.get('SELECT * FROM users WHERE email=?', email);
      const mdp = typeof b.mot_de_passe === 'string' ? b.mot_de_passe : '';
      const valide = await verifier(mdp, u?.pass_hash ?? HASH_FACTICE); // même travail pour un compte inconnu : le temps de réponse ne révèle pas si un compte existe
      if (!u || !u.actif || !valide) {
        t.n++; if (t.n >= 5) { t.n = 0; t.until = Date.now() + 60000; } tentatives.set(ip, t);
        tc.n++; if (tc.n >= 10) { tc.n = 0; tc.until = Date.now() + 600000; } tentativesCompte.set(email, tc);
        purger(tentatives); purger(tentativesCompte);
        await svc.logConnexion('ECHEC', { email, user_id: u?.id, ip, appareil, detail: !u ? 'compte inconnu' : !u.actif ? 'compte désactivé' : 'mot de passe incorrect' });
        throw new AppError('IDENTIFIANTS', 'E-mail ou mot de passe incorrect.', 401);
      }
      tentatives.delete(ip); tentativesCompte.delete(email);
      // Un même compte tolère au plus UN ordinateur ET UN mobile connectés en même temps : jamais deux appareils du même type.
      // Les sessions inactives depuis plus longtemps que le délai d'inactivité ne comptent pas (abandonnées, pas encore nettoyées).
      const type = typeAppareil(appareil), t0 = Date.now();
      const enCours = await db.all('SELECT type_appareil, activite FROM sessions WHERE user_id=? AND expires>?', u.id, t0);
      const conflit = enCours.some((s) => (s.type_appareil || 'ordinateur') === type && (s.activite == null || t0 - Number(s.activite) <= inactiviteMs));
      if (conflit) {
        const libelle = type === 'mobile' ? 'mobile' : 'ordinateur';
        await svc.logConnexion('BLOQUE', { email, user_id: u.id, ip, appareil, detail: `connexion refusée : déjà connecté sur un ${libelle}` });
        const message = `Quelqu'un a tenté de se connecter à votre compte depuis un ${libelle} alors que vous êtes déjà connecté sur un appareil de ce type. Si ce n'était pas vous, changez votre mot de passe.`;
        notifyUser(u.id, { type: 'securite', data: { message } });
        push.avertir(u.id, { titre: 'Tentative de connexion', corps: message, url: '/?p=parametres', tag: 'securite-connexion', topic: 'securite' }).catch(() => {});
        throw new AppError('SESSION_SIMULTANEE', `Vous êtes déjà connecté sur un ${libelle}. Un seul ordinateur et un seul mobile peuvent être connectés en même temps sur ce compte.`, 409);
      }
      await svc.logConnexion('CONNEXION', { email, user_id: u.id, ip, appareil });
      if (doitEtreRehache(u.pass_hash)) await db.run('UPDATE users SET pass_hash=? WHERE id=?', await hacher(mdp), u.id); // ancien format : durci à la connexion
      const token = randomBytes(32).toString('base64url');
      await db.run('INSERT INTO sessions(token,user_id,expires,activite,type_appareil) VALUES (?,?,?,?,?)', hashToken(token), u.id, Date.now() + SESSION_MS, Date.now(), type);
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookieSession(req, token, SESSION_MS / 1000) });
    }
    const compter = path !== '/api/events' && path !== '/api/sante' && (m !== 'GET' || req.headers['x-auto'] !== '1');
    const user = await userFromReq(req, compter);
    if (!user) throw new AppError('NON_CONNECTE', 'Connexion requise.', 401);
    const ct = req.headers['content-type'] || '';
    // Import Excel : type de contenu propre au format .xlsx (un site tiers ne peut pas l'envoyer sans autorisation CORS, qui n'existe pas ici).
    const importXlsx = path === '/api/import/excel' && ct.startsWith('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (m !== 'GET' && !ct.startsWith('application/json') && path !== '/api/logout' && !importXlsx)
      throw new AppError('CSRF', 'Type de contenu invalide.', 415);

    if (path === '/api/logout' && m === 'POST') {
      await db.run('DELETE FROM sessions WHERE token=?', user.token);
      fermerFlux({ token: user.token });
      await svc.logConnexion('DECONNEXION', { email: user.email, user_id: user.id, ip: clientIp(req), appareil: req.headers['user-agent'] });
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookieSession(req, '', 0) });
    }
    if (path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      const siens = [...clients].filter((x) => x.user.id === user.id);
      if (siens.length >= 5) { try { siens[0].res.end(); } catch {} clients.delete(siens[0]); }
      const c = { res, user }; clients.add(c);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clearInterval(ping); clients.delete(c); });
      return;
    }
    // regul_terrain (ajuster le stock d'un prestataire) : réservé au compte administrateur désigné, comme la modification d'un enregistrement.
    if (path === '/api/me') return send(res, 200, { ...user, token: undefined, inactivite_min: Math.round(inactiviteMs / 60000), droits: ['odoo_ref', 'ravitaillement', 'implantation', 'transfert', 'pret', 'retour', 'regul_odoo', 'admin', 'super'].filter((p) => can(user, p === 'admin' ? '*' : p)).concat(svc.peutModifier(user) ? ['modifier', ...(can(user, 'regul_terrain') ? ['regul_terrain'] : [])] : []) });
    if (path === '/api/me/prefs' && m === 'PATCH') {
      const b = await readBody(req);
      await db.run('UPDATE users SET son=? WHERE id=?', b.son ? 1 : 0, user.id);
      return send(res, 200, { ok: true });
    }
    need(user, 'lire');
    if (importXlsx && m === 'POST') {
      const implantations = q.type === 'implantations';
      const cible = q.cible === 'villes' ? 'villes' : 'prestataires';
      need(user, implantations ? 'implantation' : '*'); // administrateurs et super administrateur
      const tampon = await readRaw(req, LIMITES_XLSX.archive);
      let data;
      try { data = implantations ? analyserImplantations(tampon, q.date, cible) : analyserClasseur(tampon); } catch (e) { throw new AppError('IMPORT', e.message, 400); }
      // Import de rattrapage (implantations anciennes) : forcer les anomalies de stock négatif, réservé au compte administrateur désigné.
      const autoriserAnomalies = implantations && q.autoriser_anomalies === '1' && svc.peutModifier(user);
      if (q.mode === 'importer') { const rapport = await importerClasseur(db, user, data, svc, { autoriserAnomalies }); notify({ type: 'change' }); return send(res, 200, rapport); }
      return send(res, 200, await apercu(db, data, { autoriserAnomalies }));
    }
    // Routes de LECTURE : uniquement GET/HEAD. Sans cette garde, « POST /api/prets » était intercepté par la lecture et ne créait jamais de prêt.
    if (m === 'GET' || m === 'HEAD') {
      if (path === '/api/push/cle') return send(res, 200, { configure: push.configured, cle: push.publicKey });
      if (path === '/api/push/appareils') return send(res, 200, await push.appareils(user.id));
      if (path === '/api/push/envois') { need(user, 'super'); return send(res, 200, await push.envois()); }
      if (path === '/api/activites') return send(res, 200, ACTIVITES);
      if (path === '/api/dashboard') return send(res, 200, await svc.dashboard());
      if (path === '/api/stocks') return send(res, 200, await svc.stocks());
      if (path === '/api/prestataires' && m === 'GET') return send(res, 200, await db.all('SELECT * FROM prestataires ORDER BY nom'));
      // Villes de l'intérieur : stock séparé des prestataires, sans aucun lien entre les deux.
      if (path === '/api/villes/stocks') return send(res, 200, await svc.stocksVilles());
      if (path === '/api/villes' && m === 'GET') return send(res, 200, await db.all('SELECT * FROM villes ORDER BY nom'));
      if (path === '/api/historique') return send(res, 200, await svc.history(q));
      if (path === '/api/prets') return send(res, 200, await svc.listPrets());
      if (path === '/api/demandes') return send(res, 200, await svc.listDemandes(q));
      if (path === '/api/superviseurs') return send(res, 200, await svc.listSuperviseurs());
      if (path === '/api/alertes') return send(res, 200, await svc.listAlertes());
      if (path === '/api/odoo/refs') return send(res, 200, await svc.listRefs());
      if (path === '/api/verif') return send(res, 200, await svc.verifier());
      if (path === '/api/utilisateurs' && m === 'GET') return send(res, 200, await svc.listUtilisateurs(user));
      if (path === '/api/audit/connexions') return send(res, 200, await svc.listConnexions(user, q));
      if (path === '/api/audit/actions') return send(res, 200, await svc.listAudit(user, q));
      if (path === '/api/audit/sessions') return send(res, 200, await svc.listSessions(user));
      if (path === '/api/parametres' && m === 'GET') return send(res, 200, { ...(await svc.seuils()), odoo_terrain_distincts: await svc.param('odoo_terrain_distincts') });
      if (path === '/api/export/historique.csv') {
        need(user, '*');
        const rows = [['id', 'date', 'horodatage', 'type', 'statut', 'prestataire', 'portee', 'variation', 'avant', 'apres', 'utilisateur', 'commentaire', 'reference']];
        for (const o of await svc.history({ ...q, limit: 1000 })) for (const l of o.lignes.length ? o.lignes : [{}])
          rows.push([o.id, o.date_op, o.ts, o.type, o.statut, l.prestataire ?? l.ville ?? '', l.scope, l.delta, l.avant, l.apres, o.user_nom, o.commentaire, o.reference_doc]);
        return send(res, 200, csv(rows), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="historique.csv"' });
      }
      if (path === '/api/export/stocks.csv') {
        need(user, '*');
        return send(res, 200, csv([['prestataire', 'stock', 'etat', 'dernier_ravitaillement'], ...(await svc.stocks()).map((s) => [s.nom, s.stock, s.etat, s.dernier_ravitaillement])]),
          { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="stocks.csv"' });
      }

    }
    if (m === 'POST' || m === 'PATCH' || m === 'PUT') {
      const b = await readBody(req);
      if (CLE_REQUISE.some((re) => re.test(path)) && !CLE_VALIDE.test(typeof b.cle === 'string' ? b.cle : ''))
        throw new AppError('CLE_OBLIGATOIRE', "Clé d'idempotence obligatoire (8 à 100 caractères : lettres, chiffres, _ . : -), par exemple un UUID généré à l'ouverture du formulaire.", 400);
      let r;
      if (path === '/api/ravitaillements') r = await svc.ravitaillement(user, b);
      else if (path === '/api/implantations') r = await svc.implantation(user, b);
      else if (path === '/api/transferts') r = await svc.transfert(user, b);
      else if (path === '/api/villes/ravitaillements') r = await svc.ravitaillementVille(user, b);
      else if (path === '/api/villes/implantations') r = await svc.implantationVille(user, b);
      else if (path === '/api/villes') r = await svc.ajouterVille(user, b.nom);
      else if (path === '/api/prets') r = await svc.pret(user, b);
      else if (path === '/api/demandes') r = await svc.demande(user, b);
      else if (path === '/api/regularisations') r = await svc.regularisation(user, b);
      else if (path === '/api/odoo') r = await svc.majOdoo(user, b);
      else if (path === '/api/utilisateurs') r = await svc.creerUtilisateur(user, b);
      else if (path === '/api/prestataires') r = await svc.ajouterPrestataire(user, b.nom);
      else if (path === '/api/parametres') r = await svc.majParams(user, b);
      else if (path === '/api/me/mot-de-passe') r = await svc.changerMotDePasse(user, b);
      else if (path === '/api/activite') r = { ok: true }; // l'interface signale que l'utilisateur est actif (clic, saisie) : la session est prolongée
      else if (path === '/api/push/abonner') r = await push.abonner(user, b.subscription, req.headers['user-agent']);
      else if (path === '/api/push/desabonner') r = await push.desabonner(user, b.endpoint);
      else if (path === '/api/push/test') r = await push.tester(user);
      else if (path === '/api/alertes/test') {
        need(user, '*'); r = { livre_a: notify({ type: 'alerte', alerte: { id: 0, nom: 'TEST', stock: 0, message: 'TEST – notification de test du système d\'alertes.' } }) };
      } else {
        let mm;
        if ((mm = /^\/api\/prets\/(\d+)\/retour$/.exec(path))) r = await svc.retourPret(user, mm[1], b);
        else if ((mm = /^\/api\/demandes\/(\d+)\/attribuer$/.exec(path))) r = await svc.attribuer(user, mm[1], b);
        else if ((mm = /^\/api\/demandes\/(\d+)\/annuler$/.exec(path))) r = await svc.annulerDemande(user, mm[1], b.motif);
        else if ((mm = /^\/api\/operations\/(\d+)\/annuler$/.exec(path))) r = await svc.annuler(user, mm[1], b.motif);
        else if (m === 'PATCH' && (mm = /^\/api\/operations\/(\d+)$/.exec(path))) r = await svc.modifierOperation(user, mm[1], b);
        else if ((mm = /^\/api\/utilisateurs\/(\d+)\/revoquer$/.exec(path))) r = await svc.revoquerSessions(user, mm[1]);
        else if ((mm = /^\/api\/utilisateurs\/(\d+)$/.exec(path))) r = await svc.majUtilisateur(user, mm[1], b);
        else if ((mm = /^\/api\/prestataires\/(\d+)$/.exec(path))) r = await svc.majPrestataire(user, mm[1], b);
        else if ((mm = /^\/api\/villes\/(\d+)$/.exec(path))) r = await svc.majVille(user, mm[1], b);
      }
      if (r === undefined) throw new AppError('NOT_FOUND', 'Route inconnue.', 404);
      return send(res, 200, r);
    }
    throw new AppError('NOT_FOUND', 'Route inconnue.', 404);
  }
  const need = (user, p) => { if (!can(user, p)) throw new AppError('INTERDIT', 'Accès refusé.', 403); };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (estHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^([/\\])+/, '');
      const f = join(PUBLIC, rel);
      let ok = f.startsWith(PUBLIC + sep);              // « public/ » seulement (pas un dossier voisin « public-secret »)
      try { ok = ok && statSync(f).isFile(); } catch { ok = false; }
      if (!ok) { res.writeHead(404); return res.end('Introuvable'); }
      res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
      res.end(readFileSync(f));
    } catch (e) {
      if (e instanceof AppError) return send(res, e.status, { erreur: e.message, code: e.code, ...e.extra });
      console.error(e); send(res, 500, { erreur: 'Erreur interne du serveur.', code: 'INTERNE' });
    }
  });
  // Balayage : ferme les sessions inactives (et leur flux temps réel) même si l'utilisateur ne fait plus aucune requête.
  const balayer = async () => {
    try {
      const t = Date.now();
      const mortes = await db.all('SELECT s.token, s.user_id, s.expires, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.expires < ? OR (s.activite IS NOT NULL AND s.activite < ?)', t, t - inactiviteMs);
      for (const x of mortes) {
        await db.run('DELETE FROM sessions WHERE token=?', x.token);
        fermerFlux({ token: x.token });
        if (Number(x.expires) >= t) await svc.logConnexion('EXPIRATION', { email: x.email, user_id: x.user_id, detail: `inactivité de plus de ${Math.round(inactiviteMs / 60000)} min` });
      }
    } catch (e) { console.error('Balayage des sessions :', e.message); }
  };
  const minuteur = setInterval(balayer, balayageMs); minuteur.unref();
  server.on('close', () => clearInterval(minuteur));
  return { server, svc, clients, push };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = env('DATABASE_URL', 'pglite:data/pgdata'); // sans DATABASE_URL : PostgreSQL embarqué (PGlite) dans data/pgdata
  const db = await openDb(url);
  if (!(await db.get('SELECT 1 FROM users LIMIT 1'))) {
    if (!env('SUPER_ADMIN_PASSWORD')) { console.log('Base vide : définissez SUPER_ADMIN_EMAIL et SUPER_ADMIN_PASSWORD (8 caractères minimum), ou lancez « npm run seed ».'); process.exit(1); }
    const crees = await creerComptes(db);
    console.log('Base vide : comptes créés depuis l\'environnement :', crees.map((c) => c.email).join(', '));
  }
  const port = Number(env('PORT', 5000)), host = env('HOST', '127.0.0.1');
  const app = createApp(db);
  const nettoye = await app.svc.maintenance();
  if (nettoye.sessions || nettoye.connexions) console.log(`Nettoyage : ${nettoye.sessions} session(s) expirée(s), ${nettoye.connexions} ancienne(s) connexion(s) supprimée(s).`);
  setInterval(() => app.svc.maintenance().catch((e) => console.error('Maintenance :', e.message)), 24 * 3600 * 1000).unref();
  app.server.listen(port, host, () => console.log(`Application disponible sur http://${host}:${port} (base : ${db.type === 'postgres' ? 'PostgreSQL' : 'PGlite embarqué'})`));
  const arret = async () => { await db.close(); process.exit(0); };
  process.on('SIGINT', arret); process.on('SIGTERM', arret);
}
