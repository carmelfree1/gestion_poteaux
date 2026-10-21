import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { createECDH, randomBytes, createPublicKey, verify } from 'node:crypto';
import webpush from 'web-push';
import ece from 'http_ece';
import { createApp } from '../src/server.js';
import { creerComptes } from '../src/seed.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);

// web-push n'accepte que le HTTPS : en test uniquement, ses requetes sont envoyees en HTTP vers le faux service local.
https.request = (opts, cb) => http.request(opts, cb);
const vapid = webpush.generateVAPIDKeys();
const b64u = (b) => Buffer.from(b).toString('base64url');

// Faux service de push (a la place de FCM/Mozilla/Apple) : enregistre les requetes recues
async function fauxService() {
  const recus = []; const statuts = [];
  const server = http.createServer((req, res) => {
    const morceaux = [];
    req.on('data', (c) => morceaux.push(c));
    req.on('end', () => { recus.push({ url: req.url, headers: req.headers, body: Buffer.concat(morceaux) }); res.writeHead(statuts.shift() ?? 201); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, recus, statuts, base: `http://127.0.0.1:${server.address().port}` };
}
// Appareil simule : cles reelles pour pouvoir dechiffrer ce que le serveur envoie
function appareil(base, nom) {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = b64u(randomBytes(16));
  return { ecdh, auth, sub: { endpoint: `${base}/push/${nom}`, keys: { p256dh: b64u(ecdh.getPublicKey()), auth } } };
}
const dechiffre = (recu, ap) => JSON.parse(ece.decrypt(recu.body, { version: 'aes128gcm', privateKey: ap.ecdh, authSecret: ap.auth }).toString());

async function monter({ configure = true, retryDelays = [0, 5, 5] } = {}) {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'xxxxxxxxxx', admin: 'xxxxxxxxxx' });
  const faux = await fauxService();
  const app = createApp(db, { pushOptions: {
    ...(configure ? { publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: 'mailto:test@example.com' } : {}),
    allowedHosts: ['127.0.0.1'], allowHttp: true, retryDelays, log: { warn() {} },
  } });
  const admin = (await db.get("SELECT * FROM users WHERE role='admin'"));
  const sup = (await db.get("SELECT * FROM users WHERE role='super_admin'"));
  const p = await db.insert("INSERT INTO prestataires(nom) VALUES ('ALPHA')");
  await app.svc.stockInitial(admin, p, 25);
  const fin = () => faux.server.close();
  return { db, faux, app, svc: app.svc, push: app.push, admin, sup, p, fin };
}

test('push : une alerte critique arrive chiffrée, signée VAPID, une seule fois', async () => {
  const { db, faux, svc, push, admin, p, fin } = await monter();
  const ap = appareil(faux.base, 'a'); await push.abonner(admin, ap.sub, 'Test');
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 5 }); // 25 -> 20 : franchit le seuil
  await svc.settle();
  assert.equal(faux.recus.length, 1);
  const r = faux.recus[0];
  const m = dechiffre(r, ap);
  assert.equal(m.titre, 'Stock critique – ALPHA');
  assert.match(m.corps, /ALPHA : 20 poteaux restants/);
  assert.equal(m.silencieux, false);
  assert.equal(m.url, '/?p=alertes');
  assert.equal(r.headers.ttl, '3600'); assert.equal(r.headers.urgency, 'high');
  // signature VAPID valide
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(r.headers.authorization);
  assert.equal(k, vapid.publicKey);
  const [h, c, sig] = t.split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.aud, faux.base); assert.equal(claims.sub, 'mailto:test@example.com'); assert.ok(claims.exp > Date.now() / 1000);
  const pub = Buffer.from(vapid.publicKey, 'base64url');
  const cle = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: cle, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  // statut d'envoi tracé, pas de doublon si le stock reste critique ou si on actualise
  assert.match((await svc.listAlertes())[0].statut_envoi, /PUSH : 1\/1 envoyé/);
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 3 }); await svc.dashboard(); await svc.stocks();
  await svc.settle();
  assert.equal(faux.recus.length, 1);
  assert.equal((await db.all("SELECT statut FROM envois_push"))[0].statut, 'OK');
  fin();
});

test('push : destinataires (alertes=1) et son désactivé respectés', async () => {
  const { db, faux, svc, push, admin, sup, p, fin } = await monter();
  const a1 = appareil(faux.base, 'admin'), a2 = appareil(faux.base, 'sup');
  await push.abonner(admin, a1.sub); await push.abonner(sup, a2.sub);
  await db.run('UPDATE users SET son=0 WHERE id=?', admin.id);
  await db.run('UPDATE users SET alertes=0 WHERE id=?', sup.id); // super admin non destinataire
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 6 });
  await svc.settle();
  assert.equal(faux.recus.length, 1);
  assert.equal(faux.recus[0].url, '/push/admin');
  assert.equal(dechiffre(faux.recus[0], a1).silencieux, true);
  fin();
});

test('push : abonnement expiré (410) retiré ; autres appareils servis', async () => {
  const { db, faux, svc, push, admin, p, fin } = await monter();
  await push.abonner(admin, appareil(faux.base, 'mort').sub); await push.abonner(admin, appareil(faux.base, 'vivant').sub);
  faux.statuts.push(410); // premier appel : expiré
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 6 });
  await svc.settle();
  assert.equal((await db.get('SELECT COUNT(*) n FROM push_subscriptions')).n, 1);
  assert.ok((await db.get("SELECT 1 FROM envois_push WHERE statut='EXPIRE'")));
  assert.match((await svc.listAlertes())[0].statut_envoi, /1\/2 envoyé.*1 abonnement\(s\) expiré/);
  fin();
});

test('push : nouvelles tentatives sur erreur serveur, pas sur erreur définitive, opération de stock jamais bloquée', async () => {
  const { db, faux, svc, push, admin, p, fin } = await monter();
  await push.abonner(admin, appareil(faux.base, 'a').sub);
  faux.statuts.push(500, 503); // puis 201
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 6 });
  await svc.settle();
  assert.equal(faux.recus.length, 3);
  assert.equal((await db.get("SELECT tentatives t FROM envois_push WHERE statut='OK'")).t, 3);

  // échec persistant : 3 tentatives puis ECHEC enregistré
  faux.recus.length = 0; faux.statuts.push(500, 500, 500);
  await svc.ravitaillement(admin, { doublon_confirme: true, prestataire_id: p, quantite: 100, source: 'EXTERNE' });
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 100 }); // repasse sous le seuil -> nouvelle alerte
  await svc.settle();
  assert.equal(faux.recus.length, 3);
  assert.equal((await db.get("SELECT statut FROM envois_push ORDER BY id DESC LIMIT 1")).statut, 'ECHEC');
  assert.equal((await db.get('SELECT echecs FROM push_subscriptions')).echecs, 1);
  assert.match((await svc.listAlertes())[0].statut_envoi, /1 en échec/);

  // erreur définitive (400) : une seule tentative
  faux.recus.length = 0; faux.statuts.push(400);
  await svc.ravitaillement(admin, { doublon_confirme: true, prestataire_id: p, quantite: 100, source: 'EXTERNE' });
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 100 });
  await svc.settle();
  assert.equal(faux.recus.length, 1);
  assert.equal((await svc.stockPrest(p)), 19); // les opérations de stock ont toutes réussi
  fin();
});

test('push : coupure réseau (service injoignable) -> échec tracé, stock intact', async () => {
  const { db, faux, svc, push, admin, p } = await monter();
  await push.abonner(admin, appareil(faux.base, 'a').sub);
  await new Promise((r) => faux.server.close(r)); // plus personne n'écoute
  await svc.implantation(admin, { doublon_confirme: true, prestataire_id: p, quantite: 6 });
  await svc.settle();
  assert.equal((await db.get("SELECT statut FROM envois_push")).statut, 'ECHEC');
  assert.equal((await svc.stockPrest(p)), 19);
  assert.equal((await svc.listAlertes()).length, 1);
});

test('push : non configuré ou aucun appareil -> alerte enregistrée avec statut explicite', async () => {
  const a = await monter({ configure: false });
  await a.push.abonner(a.admin, appareil(a.faux.base, 'a').sub);
  await a.svc.implantation(a.admin, { doublon_confirme: true, prestataire_id: a.p, quantite: 6 });
  await a.svc.settle();
  assert.equal(a.faux.recus.length, 0);
  assert.match((await a.svc.listAlertes())[0].statut_envoi, /non configuré/);
  a.fin();
  const b = await monter();
  await b.svc.implantation(b.admin, { doublon_confirme: true, prestataire_id: b.p, quantite: 6 });
  await b.svc.settle();
  assert.match((await b.svc.listAlertes())[0].statut_envoi, /aucun appareil abonné/);
  b.fin();
});

test('push API : abonnement authentifié, hôtes non autorisés refusés (SSRF), test et désabonnement', async () => {
  const { app, faux, db, fin } = await monter();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const nu = await fetch(base + '/api/push/cle'); assert.equal(nu.status, 401);
    const l = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: 'xxxxxxxxxx' }) });
    const cookie = l.headers.get('set-cookie').split(';')[0];
    const call = async (path, method = 'GET', body) => { const r = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json() }; };
    assert.deepEqual((await call('/push/cle')).data, { configure: true, cle: vapid.publicKey });

    const ap = appareil(faux.base, 'api');
    for (const endpoint of ['https://evil.example.com/x', 'http://169.254.169.254/latest', 'file:///etc/passwd', 'pas une url'])
      assert.equal((await call('/push/abonner', 'POST', { subscription: { ...ap.sub, endpoint } })).status, 400, endpoint);
    assert.equal((await call('/push/abonner', 'POST', { subscription: { endpoint: ap.sub.endpoint } })).status, 400);
    assert.equal((await db.get('SELECT COUNT(*) n FROM push_subscriptions')).n, 0);

    assert.equal((await call('/push/abonner', 'POST', { subscription: ap.sub })).status, 200);
    assert.equal((await call('/push/abonner', 'POST', { subscription: ap.sub })).status, 200); // idempotent
    assert.equal((await db.get('SELECT COUNT(*) n FROM push_subscriptions')).n, 1);
    assert.equal((await call('/push/appareils')).data.length, 1);

    const t = await call('/push/test', 'POST', {});
    assert.deepEqual(t.data, { appareils: 1, ok: 1, echecs: 0 });
    assert.equal(dechiffre(faux.recus[0], ap).titre, 'Test de notification');

    assert.equal((await call('/push/desabonner', 'POST', { endpoint: ap.sub.endpoint })).data.supprimes, 1);
    assert.equal((await call('/push/test', 'POST', {})).status, 409); // plus d'appareil
    assert.equal((await call('/push/envois')).status, 403); // réservé au super admin
  } finally { app.server.closeAllConnections(); app.server.close(); fin(); }
});
