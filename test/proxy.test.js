import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { creerComptes } from '../src/seed.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);

async function demarre(trustProxy) {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  const app = createApp(db, { trustProxy, pushOptions: {} });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const login = (ip, mdp = 'faux', proto, appareil) => fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(proto ? { 'X-Forwarded-Proto': proto } : {}), ...(appareil ? { 'User-Agent': appareil } : {}) },
    body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: mdp }),
  });
  return { db, app, base, login, fin: () => { app.server.closeAllConnections(); app.server.close(); } };
}

test('proxy de confiance : blocage et audit par vraie IP, cookie Secure en HTTPS', async () => {
  const { db, login, fin } = await demarre(true);
  try {
    for (let i = 0; i < 5; i++) assert.equal((await login('203.0.113.7')).status, 401);
    assert.equal((await login('203.0.113.7')).status, 429);                    // ce visiteur est bloqué
    assert.equal((await login('198.51.100.2')).status, 401);                   // un autre visiteur ne l'est pas
    const ok = await login('198.51.100.2', 'motdepasse-admin', 'https');
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /HttpOnly.*SameSite=Strict.*Secure/);
    const ips = (await db.all('SELECT DISTINCT ip FROM connexions')).map((r) => r.ip).sort();
    assert.deepEqual(ips, ['198.51.100.2', '203.0.113.7']);                    // l'audit garde la vraie adresse
    // deuxième appareil (mobile) : le premier (ordinateur) reste connecté, un même compte tolère les deux à la fois
    const http = await login('198.51.100.9', 'motdepasse-admin', undefined, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'); // sans en-tête https : pas de Secure
    assert.doesNotMatch(http.headers.get('set-cookie'), /Secure/);
  } finally { fin(); }
});

test('sans proxy de confiance : les en-têtes falsifiables sont ignorés', async () => {
  const { db, login, fin } = await demarre(false);
  try {
    for (let i = 0; i < 5; i++) await login('203.0.113.' + i);                  // IP « différentes » falsifiées
    assert.equal((await login('203.0.113.99')).status, 429);                   // elles comptent comme une seule source réelle
    assert.deepEqual((await db.all('SELECT DISTINCT ip FROM connexions WHERE ip IS NOT NULL')).map((r) => r.ip).filter((i) => i.startsWith('203')), []);
    const ok = await login(null, 'motdepasse-admin', 'https');
    assert.equal(ok.status, 429);                                              // toujours bloqué
  } finally { fin(); }
});

const post = (base, en, mdp = 'faux') => fetch(base + '/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...en },
  body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: mdp }),
});

test('IP fiable : CF-Connecting-IP prioritaire, sinon la DERNIÈRE entrée de X-Forwarded-For (la première est falsifiable)', async () => {
  const { db, base, fin } = await demarre(true);
  try {
    await post(base, { 'X-Forwarded-For': '1.1.1.1, 2.2.2.2, 203.0.113.9' });                       // le visiteur a ajouté 1.1.1.1 lui-même
    await post(base, { 'CF-Connecting-IP': '198.51.100.77', 'X-Forwarded-For': '9.9.9.9' });
    const ips = (await db.all('SELECT DISTINCT ip FROM connexions')).map((r) => r.ip).sort();
    assert.deepEqual(ips, ['198.51.100.77', '203.0.113.9']);
  } finally { fin(); }
});

test("blocage par compte : changer d'adresse IP ne permet pas de deviner un mot de passe", async () => {
  const { db, base, fin } = await demarre(true);
  try {
    for (let i = 0; i < 10; i++) assert.equal((await post(base, { 'CF-Connecting-IP': `203.0.113.${i + 1}` })).status, 401); // 10 adresses différentes
    assert.equal((await post(base, { 'CF-Connecting-IP': '198.51.100.200' })).status, 429);                                   // 11e adresse : compte bloqué
    assert.equal((await post(base, { 'CF-Connecting-IP': '198.51.100.201' }, 'motdepasse-admin')).status, 429);               // même avec le bon mot de passe
    assert.ok(await db.get("SELECT 1 FROM connexions WHERE evenement='BLOQUE' AND detail LIKE '%compte%'"));
  } finally { fin(); }
});

test('en-têtes de sécurité, HSTS seulement en HTTPS, route de santé', async () => {
  const { base, fin } = await demarre(true);
  try {
    const sante = await fetch(base + '/api/sante');
    assert.equal(sante.status, 200); assert.deepEqual(await sante.json(), { ok: true });
    const h = sante.headers;
    assert.match(h.get('content-security-policy'), /default-src 'self'/);
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(h.get('x-frame-options'), 'DENY');
    assert.equal(h.get('referrer-policy'), 'same-origin');
    assert.equal(h.get('strict-transport-security'), null);                                    // pas de HSTS en HTTP simple
    const https = await fetch(base + '/', { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.match(https.headers.get('strict-transport-security'), /max-age=31536000/);
    assert.equal(https.status, 200);                                                           // la page elle-même porte aussi les en-têtes
    assert.match(https.headers.get('content-security-policy'), /script-src 'self'/);
  } finally { fin(); }
});

test('route de santé : ne réveille pas la base par défaut, la vérifie avec ?base=1', async () => {
  const { db, base, fin } = await demarre(true);
  const original = db.get;
  try {
    let appels = 0;
    db.get = async (...a) => { appels++; return original(...a); };
    const r = await fetch(base + '/api/sante');
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(appels, 0, 'la route de santé ne doit pas interroger la base (quota gratuit de Neon)');
    db.get = async () => { throw new Error('base indisponible'); };
    assert.equal((await fetch(base + '/api/sante?base=1')).status, 500);   // la vérification approfondie détecte une base en panne
    assert.equal((await fetch(base + '/api/sante')).status, 200);          // la santé simple reste verte
  } finally { db.get = original; fin(); }
});
