import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { creerComptes } from '../src/seed.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);
const MIN = 60000;

async function demarre(options = {}) {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  const { server } = createApp(db, options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async () => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@local.test', mot_de_passe: 'motdepasse-admin' }) });
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const appel = (cookie) => async (chemin, { methode = 'GET', corps, entetes = {} } = {}) => {
    const r = await fetch(base + '/api' + chemin, { method: methode, headers: { cookie, ...(methode === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...entetes }, body: corps ? JSON.stringify(corps) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const activite = async () => Number((await db.get('SELECT activite FROM sessions')).activite);
  const reculer = (ms) => db.run('UPDATE sessions SET activite=?', Date.now() - ms);
  return { db, server, base, login, appel, activite, reculer };
}

test("inactivité : après 30 minutes sans activité la session est fermée, tracée dans l'audit, et le compte doit se reconnecter", async () => {
  const { db, server, login, appel, reculer } = await demarre();
  try {
    const A = appel(await login());
    const me = await A('/me');
    assert.equal(me.status, 200); assert.equal(me.data.inactivite_min, 30);
    await reculer(29 * MIN);
    assert.equal((await A('/dashboard')).status, 200, 'à 29 minutes la session est encore valide');
    await reculer(31 * MIN);
    const r = await A('/dashboard');
    assert.equal(r.status, 401); assert.equal(r.data.code, 'SESSION_INACTIVE'); assert.match(r.data.erreur, /30 minutes d'inactivité/);
    assert.equal((await db.get('SELECT COUNT(*) n FROM sessions')).n, 0, 'la session est supprimée');
    const ev = await db.all("SELECT email, detail FROM connexions WHERE evenement='EXPIRATION'");
    assert.equal(ev.length, 1); assert.equal(ev[0].email, 'admin@local.test'); assert.match(ev[0].detail, /inactivité/);
    const apres = await A('/dashboard');
    assert.equal(apres.status, 401); assert.equal(apres.data.code, 'NON_CONNECTE');
    // Une nouvelle connexion repart pour 30 minutes
    const B = appel(await login());
    assert.equal((await B('/dashboard')).status, 200);
  } finally { server.close(); }
});

test("inactivité : les actions de l'utilisateur prolongent la session, pas les rafraîchissements automatiques ni le temps réel", async () => {
  const { server, base, login, appel, activite, reculer } = await demarre();
  try {
    const cookie = await login(), A = appel(cookie);
    const recent = async () => Date.now() - (await activite()) < 5000;
    await reculer(20 * MIN);
    assert.equal((await A('/dashboard', { entetes: { 'x-auto': '1' } })).status, 200);
    assert.equal(await recent(), false, 'une lecture automatique (X-Auto) ne prolonge pas la session');
    assert.equal((await A('/dashboard')).status, 200);
    assert.equal(await recent(), true, 'une lecture normale la prolonge');
    await reculer(20 * MIN);
    assert.equal((await A('/activite', { methode: 'POST', corps: {} })).status, 200);
    assert.equal(await recent(), true, "le signal d'activité de l'interface la prolonge");
    await reculer(20 * MIN);
    assert.equal((await A('/me/prefs', { methode: 'PATCH', corps: { son: true }, entetes: { 'x-auto': '1' } })).status, 200);
    assert.equal(await recent(), true, 'une écriture compte toujours');
    await reculer(20 * MIN);
    const flux = await fetch(base + '/api/events', { headers: { cookie } }); // temps réel : ne compte pas
    assert.equal(flux.status, 200); await flux.body.cancel();
    assert.equal(await recent(), false, 'le temps réel ne prolonge pas la session');
    await reculer(31 * MIN);
    assert.equal((await fetch(base + '/api/events', { headers: { cookie } })).status, 401, 'le temps réel est refusé pour une session inactive');
  } finally { server.close(); }
});

test('inactivité : le balayage ferme la session et son flux temps réel sans aucune requête du client', async () => {
  const { db, server, base, login } = await demarre({ inactiviteMs: 400, balayageMs: 100 });
  const arret = new AbortController();
  try {
    const cookie = await login();
    const flux = await fetch(base + '/api/events', { headers: { cookie }, signal: arret.signal });
    assert.equal(flux.status, 200);
    const lecteur = flux.body.getReader();
    await lecteur.read(); // premier message du flux
    const fin = await Promise.race([lecteur.read(), new Promise((r) => setTimeout(() => r('toujours ouvert'), 3000))]);
    assert.equal(fin.done, true, 'le flux est fermé par le serveur');
    assert.equal((await db.get('SELECT COUNT(*) n FROM sessions')).n, 0);
    assert.equal((await db.get("SELECT COUNT(*) n FROM connexions WHERE evenement='EXPIRATION'")).n, 1);
  } finally { arret.abort(); server.close(); }
});

test("inactivité : une session créée avant la mise à jour (sans date d'activité) démarre à maintenant au lieu d'être fermée", async () => {
  const { db, server, login, appel, activite } = await demarre();
  try {
    const A = appel(await login());
    await db.run('UPDATE sessions SET activite=NULL');
    assert.equal((await A('/dashboard')).status, 200);
    assert.ok(Date.now() - (await activite()) < 5000);
  } finally { server.close(); }
});
