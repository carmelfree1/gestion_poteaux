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
  const login = (ip, mdp = 'faux', proto) => fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(proto ? { 'X-Forwarded-Proto': proto } : {}) },
    body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: mdp }),
  });
  return { db, app, login, fin: () => { app.server.closeAllConnections(); app.server.close(); } };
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
    const http = await login('198.51.100.9', 'motdepasse-admin');              // sans en-tête https : pas de Secure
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
