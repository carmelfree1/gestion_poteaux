import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { creerComptes, importer } from '../src/seed.js';
import { readFileSync } from 'node:fs';
import { baseVide, fermerBase, avecCle } from './helpers.js';

after(fermerBase);
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

async function demarre() {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  await importer(db, JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url))));
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email, mdp, appareil) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(appareil ? { 'User-Agent': appareil } : {}) }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const call = (cookie) => async (path, method = 'GET', body) => {
    const r = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(avecCle(body)) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return { db, server, base, login, call };
}

test('API : authentification, permissions serveur, données importées, temps réel', async () => {
  const { server, login, call, base } = await demarre();
  try {
    assert.equal((await login('admin@local.test', 'faux')).status, 401);
    const nonCo = await fetch(base + '/api/dashboard'); assert.equal(nonCo.status, 401);

    const adminLogin = await login('admin@local.test', 'motdepasse-admin');
    const admin = call(adminLogin.cookie);
    const agent = admin, odoo = admin;

    // Données importées depuis l'Excel
    const d = (await admin('/dashboard')).data;
    assert.equal(d.odoo.disponible, 120);
    assert.equal(d.terrain.total, 368);
    assert.equal(d.total.valeur, null); // non confirmé -> avertissement, pas de total
    assert.ok(d.total.avertissement);
    assert.equal(d.terrain.critiques, 1);

    // Permissions : refus côté serveur
    // Sans session (un prestataire n'a pas de compte) : refus
    assert.equal((await call('')('/implantations', 'POST', { prestataire_id: 1, quantite: 1 })).status, 401);
    assert.equal((await call('sid=inconnu')('/odoo', 'POST', { valeur: 5, date_releve: '2026-10-20' })).status, 401);
    assert.equal((await admin('/utilisateurs')).status, 403);

    // L'agent peut implanter ; refus au-delà du stock
    const stocks = (await agent('/stocks')).data; const prestaC = stocks.find((s) => s.nom === 'PRESTA C');
    assert.equal(prestaC.stock, 8);
    assert.equal((await agent('/implantations', 'POST', { prestataire_id: prestaC.id, quantite: 9 })).status, 409);
    assert.equal((await agent('/implantations', 'POST', { prestataire_id: prestaC.id, quantite: 2, cle: 'cle-test-k1' })).status, 200);
    assert.equal((await agent('/implantations', 'POST', { prestataire_id: prestaC.id, quantite: 2, cle: 'cle-test-k1' })).data.doublon, true);
    assert.equal((await agent('/stocks')).data.find((s) => s.nom === 'PRESTA C').stock, 6);

    // MAJ Odoo par le gestionnaire Odoo
    const r = (await odoo('/odoo', 'POST', { valeur: 110, date_releve: '2026-10-20', motif: 'contrôle' })).data;
    assert.equal(r.ancienne_valeur, 120); assert.equal(r.ecart, -10); assert.equal(r.disponible, 110);

    // Contenu de type incorrect refusé (protection CSRF) : on réutilise la session déjà ouverte, sans se reconnecter
    const bad = await fetch(base + '/api/implantations', { method: 'POST', headers: { cookie: adminLogin.cookie, 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(bad.status, 415);

    // Super administrateur : audit des connexions
    assert.equal((await admin('/audit/connexions')).status, 403);
    assert.equal((await admin('/prestataires', 'POST', { nom: 'X' })).status, 403);
    assert.equal((await admin('/utilisateurs', 'POST', { nom: 'a', email: 'a@b.c', role: 'agent', mot_de_passe: '1234567890' })).status, 403);
    const sup = call((await login('super@local.test', 'motdepasse-super')).cookie);
    assert.equal((await login('admin@local.test', 'mauvais')).status, 401);
    const conn = (await sup('/audit/connexions')).data.map((c) => c.evenement + ':' + c.email);
    assert.ok(conn.includes('CONNEXION:admin@local.test'));
    assert.ok(conn.includes('ECHEC:admin@local.test')); // mauvais mot de passe du début du test
    assert.equal((await sup('/utilisateurs', 'POST', { nom: 'Nouveau', email: 'nv@x.test', role: 'admin', mot_de_passe: '1234567890' })).status, 200);
    assert.equal((await sup('/utilisateurs', 'POST', { nom: 'Z', email: 'z@x.test', role: 'agent', mot_de_passe: '1234567890' })).status, 400);
    assert.equal((await sup('/prestataires', 'POST', { nom: 'Nouveau prest' })).status, 200);
    assert.ok((await sup('/audit/actions')).data.some((a) => a.action === 'USER_CREE'));
    // un compte désactivé ne peut plus se connecter et ses sessions sont coupées
    const agentId = (await sup('/utilisateurs')).data.find((u) => u.email === 'nv@x.test').id;
    const nv = call((await login('nv@x.test', '1234567890')).cookie);
    assert.equal((await nv('/stocks')).status, 200);
    assert.equal((await sup('/utilisateurs/' + agentId, 'PATCH', { actif: false })).status, 200);
    assert.equal((await nv('/stocks')).status, 401);
    assert.equal((await login('nv@x.test', '1234567890')).status, 401);

    // Cohérence du journal
    assert.deepEqual((await admin('/verif')).data, { incoherences: [], negatifs: [] });
  } finally { server.closeAllConnections(); server.close(); }
});

test('API : un client SSE connecté reçoit le changement et l\'alerte', async () => {
  const { server, login, call, base } = await demarre();
  try {
    const cookie = (await login('admin@local.test', 'motdepasse-admin')).cookie; // ordinateur
    const agent = call((await login('admin@local.test', 'motdepasse-admin', UA_MOBILE)).cookie); // mobile : deuxième appareil toléré
    const ctrl = new AbortController();
    const res = await fetch(base + '/api/events', { headers: { cookie }, signal: ctrl.signal });
    const dec = new TextDecoder(); let flux = ''; const lecteur = res.body.getReader();
    (async () => { try { for (;;) { const { value, done } = await lecteur.read(); if (done) break; flux += dec.decode(value); } } catch {} })();
    const stocks = (await agent('/stocks')).data; const prestaB = stocks.find((s) => s.nom === 'PRESTA B'); // 300
    await agent('/implantations', 'POST', { prestataire_id: prestaB.id, quantite: 280 }); // 20 -> alerte
    await new Promise((r) => setTimeout(r, 300));
    ctrl.abort();
    assert.match(flux, /event: change/);
    assert.match(flux, /event: alerte/);
    assert.match(flux, /PRESTA B : 20 poteaux restants/);
  } finally { server.closeAllConnections(); server.close(); }
});

test('API : un prêt se crée vraiment par POST, se restitue (partiel puis total) et s\'annule ; les lectures refusent les écritures', async () => {
  const { server, login, call } = await demarre();
  try {
    const A = call((await login('admin@local.test', 'motdepasse-admin')).cookie);
    const crea = await A('/prets', 'POST', { beneficiaire: 'Superviseur Test', activite: 'Prod FTTH', quantite: 40, source: 'ODOO', cle: 'pret-api-1' });
    assert.equal(crea.status, 200);
    assert.deepEqual((await A('/activites')).data, ['Prod FTTH', 'Transf FTTH', 'SAV FTTH', 'BL FTTH', 'Prod FO', 'Derco', 'Maint Preventive', 'Backhaul-Backbone', 'Densification']);
    assert.equal((await A('/prets', 'POST', { beneficiaire: 'X', activite: 'FTTH', quantite: 1, source: 'AUTRE' })).status, 400, 'activité hors liste refusée');
    assert.equal((await A('/prets', 'POST', { beneficiaire: 'X', quantite: 1, source: 'AUTRE' })).status, 400, 'activité obligatoire');
    assert.ok(crea.data.pret_id, 'la réponse doit contenir pret_id (avant : la liste des prêts, sans création)');
    const liste = (await A('/prets')).data;
    assert.equal(liste.length, 1); assert.equal(liste[0].reste, 40);
    assert.equal((await A('/dashboard')).data.odoo.disponible, 80);              // 120 - 40
    assert.equal((await A('/prets', 'POST', { beneficiaire: 'Superviseur Test', activite: 'Prod FTTH', quantite: 40, source: 'ODOO', cle: 'pret-api-1' })).data.doublon, true); // pas de double prêt
    assert.equal((await A(`/prets/${crea.data.pret_id}/retour`, 'POST', { quantite: 15, cle: 'retour-test-1' })).status, 200);
    assert.equal((await A('/prets')).data[0].reste, 25);
    assert.equal((await A(`/prets/${crea.data.pret_id}/retour`, 'POST', { quantite: 30 })).status, 409);   // plus que le solde
    assert.equal((await A(`/prets/${crea.data.pret_id}/retour`, 'POST', { quantite: 25, cle: 'retour-test-2' })).status, 200);
    const fin = (await A('/prets')).data[0];
    assert.equal(fin.statut, 'RESTITUÉ'); assert.equal((await A('/dashboard')).data.odoo.disponible, 120);
    // une écriture (POST/PUT/DELETE) sur une route de lecture ne doit jamais renvoyer des données
    for (const [m, p] of [['POST', '/dashboard'], ['POST', '/stocks'], ['PUT', '/alertes'], ['POST', '/historique'], ['DELETE', '/prets']]) {
      const r = await A(p, m, {}); assert.ok(r.status === 404 || r.status === 405, `${m} ${p} -> ${r.status}`);
    }
  } finally { server.closeAllConnections(); server.close(); }
});
