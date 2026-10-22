import webpush from 'web-push';
import { AppError } from './service.js';

// Services de push reels des navigateurs. Le serveur ne contacte JAMAIS une autre adresse (anti-SSRF).
const HOTES_PAR_DEFAUT = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'web.push.apple.com', 'push.apple.com', 'notify.windows.com'];

export function createPush(db, opts = {}) {
  const {
    publicKey, privateKey, subject,
    allowedHosts = HOTES_PAR_DEFAUT, allowHttp = false,
    retryDelays = [0, 30_000, 300_000], ttl = 3600, log = console,
  } = opts;
  const configured = !!(publicKey && privateKey && subject);
  const now = () => new Date().toISOString();

  function hostAllowed(endpoint) {
    // Deux analyseurs d'adresses (WHATWG et url.parse de web-push) peuvent diverger sur « \\ » ou « @ » : on refuse tout ce qui est ambigu.
    if (/[\\\s\u0000-\u001f]/.test(endpoint)) return false;
    let u; try { u = new URL(endpoint); } catch { return false; }
    if (u.username || u.password) return false;
    if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return false;
    return allowedHosts.some((h) => u.hostname === h || u.hostname.endsWith('.' + h));
  }

  async function abonner(user, sub, appareil) {
    const e = sub?.endpoint, k = sub?.keys;
    if (!e || !k?.p256dh || !k?.auth) throw new AppError('PUSH', 'Abonnement invalide.');
    if (e.length > 1000 || !hostAllowed(e)) throw new AppError('PUSH', 'Service de notification non autorisé.');
    // Un meme appareil peut changer de compte : l'abonnement est rattache a la derniere personne connectee
    await db.run(`INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth,appareil,created) VALUES (?,?,?,?,?,?)
      ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, appareil=EXCLUDED.appareil, echecs=0`,
      user.id, e, k.p256dh, k.auth, (appareil ?? '').slice(0, 200), now());
    return { ok: true };
  }
  async function desabonner(user, endpoint) {
    return { supprimes: (await db.run('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?', String(endpoint), user.id)).changes };
  }
  const appareils = (userId) => db.all('SELECT id,appareil,created,dernier_succes,echecs FROM push_subscriptions WHERE user_id=? ORDER BY id', userId);

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const refus = (code) => code === 404 || code === 410; // abonnement expire/supprime cote navigateur
  const definitif = (code) => code >= 400 && code < 500 && code !== 429 && code !== 408;

  // Envoie a un abonnement avec nouvelles tentatives. Retourne 'OK' | 'ECHEC' | 'EXPIRE'.
  async function envoyerUn(sub, payload, alerteId) {
    let derniere = '';
    for (let i = 0; i < retryDelays.length; i++) {
      if (retryDelays[i]) await wait(retryDelays[i]);
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload),
          { vapidDetails: { subject, publicKey, privateKey }, TTL: ttl, urgency: 'high', topic: payload.topic });
        await db.run('UPDATE push_subscriptions SET dernier_succes=?, echecs=0 WHERE id=?', now(), sub.id);
        await db.run('INSERT INTO envois_push(ts,alerte_id,subscription_id,statut,tentatives) VALUES (?,?,?,?,?)', now(), alerteId ?? null, sub.id, 'OK', i + 1);
        return 'OK';
      } catch (e) {
        derniere = `${e.statusCode ?? 'réseau'} ${String(e.body || e.message).slice(0, 120)}`;
        if (refus(e.statusCode)) {
          await db.run('DELETE FROM push_subscriptions WHERE id=?', sub.id);
          await db.run('INSERT INTO envois_push(ts,alerte_id,subscription_id,statut,tentatives,erreur) VALUES (?,?,?,?,?,?)', now(), alerteId ?? null, null, 'EXPIRE', i + 1, `abonnement expiré (${e.statusCode})`);
          return 'EXPIRE';
        }
        if (definitif(e.statusCode)) { i = retryDelays.length; }
      }
    }
    await db.run('UPDATE push_subscriptions SET echecs=echecs+1 WHERE id=?', sub.id);
    await db.run('INSERT INTO envois_push(ts,alerte_id,subscription_id,statut,tentatives,erreur) VALUES (?,?,?,?,?,?)', now(), alerteId ?? null, sub.id, 'ECHEC', retryDelays.length, derniere);
    log.warn?.('Push en échec :', derniere);
    return 'ECHEC';
  }

  // Alerte de stock critique -> tous les appareils des destinataires (alertes=1)
  async function envoyerAlerte(a) {
    const resume = (txt) => db.run('UPDATE alertes SET statut_envoi = statut_envoi || ? WHERE id=?', ` · ${txt}`, a.id);
    if (!configured) return resume('PUSH : non configuré (clés VAPID absentes)');
    const subs = await db.all('SELECT s.*, u.son FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE u.alertes=1 AND u.actif=1 ORDER BY s.id');
    if (!subs.length) return resume('PUSH : aucun appareil abonné');
    const res = await Promise.all(subs.map((s) => envoyerUn(s, {
      titre: `Stock critique – ${a.nom}`, corps: a.message, url: '/?p=alertes', topic: `alerte-${a.prestataire_id}`.slice(0, 32),
      tag: `alerte-${a.prestataire_id}`, silencieux: !s.son, alerte_id: a.id,
    }, a.id)));
    await db.run('UPDATE alertes SET tentatives=tentatives+1 WHERE id=?', a.id);
    const n = (x) => res.filter((r) => r === x).length;
    return resume(`PUSH : ${n('OK')}/${subs.length} envoyé(s)${n('ECHEC') ? `, ${n('ECHEC')} en échec` : ''}${n('EXPIRE') ? `, ${n('EXPIRE')} abonnement(s) expiré(s) retiré(s)` : ''}`);
  }

  // Test : uniquement les appareils de la personne qui clique
  async function tester(user) {
    if (!configured) throw new AppError('PUSH_NON_CONFIGURE', 'Web Push non configuré : clés VAPID absentes du .env (npm run vapid).', 409);
    const subs = await db.all('SELECT * FROM push_subscriptions WHERE user_id=? ORDER BY id', user.id);
    if (!subs.length) throw new AppError('PUSH_AUCUN_APPAREIL', 'Aucun appareil abonné pour votre compte : activez d\'abord les notifications.', 409);
    const res = await Promise.all(subs.map((s) => envoyerUn(s, { titre: 'Test de notification', corps: 'Si vous voyez ceci, les alertes de stock critique arriveront sur cet appareil.', url: '/?p=alertes', tag: 'test', topic: 'test', silencieux: !s.son }, null)));
    return { appareils: subs.length, ok: res.filter((r) => r === 'OK').length, echecs: res.filter((r) => r !== 'OK').length };
  }

  const envois = (limit = 100) => db.all('SELECT e.*, s.appareil, u.nom user_nom FROM envois_push e LEFT JOIN push_subscriptions s ON s.id=e.subscription_id LEFT JOIN users u ON u.id=s.user_id ORDER BY e.id DESC LIMIT ?', limit);

  // Alerte ciblée (ex. tentative de connexion suspecte) -> tous les appareils abonnés de CE compte, sans condition sur son réglage « alertes ».
  async function avertir(userId, payload) {
    if (!configured) return;
    const subs = await db.all('SELECT s.*, u.son FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE s.user_id=?', userId);
    await Promise.all(subs.map((s) => envoyerUn(s, { ...payload, silencieux: !s.son }, null)));
  }

  return { configured, publicKey: configured ? publicKey : null, hostAllowed, abonner, desabonner, appareils, envoyerAlerte, tester, envois, avertir };
}
