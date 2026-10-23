import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { createApp } from '../src/server.js';
import { creerComptes } from '../src/seed.js';
import { analyserClasseur } from '../src/import_excel.js';
import { lireClasseur } from '../src/xlsx.js';
import { baseVide, fermerBase } from './helpers.js';

after(fermerBase);
const XLSX = readFileSync(new URL('./fixture.xlsx', import.meta.url));
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

test('lecture du classeur : dates, textes, anomalies, ordre chronologique, feuilles ignorées', () => {
  const r = analyserClasseur(XLSX);
  assert.deepEqual(r.prestataires, [{ nom: 'ALPHA', stock_initial: 10 }, { nom: 'BETA', stock_initial: 0 }, { nom: 'DELTA', stock_initial: 5 }]);
  assert.deepEqual(r.odoo, { valeur: 200, date_releve: '2026-03-01' });
  assert.equal(r.mouvements.length, 6);
  assert.deepEqual(r.mouvements.map((m) => m.ligne), [5, 13, 12, 6, 7, 8]); // même jour : ravitaillements avant implantations
  assert.equal(r.mouvements.find((m) => m.ligne === 7).date, '2026-03-04'); // date saisie en texte jj/mm/aaaa
  assert.equal(r.mouvements.find((m) => m.ligne === 5).prestataire, 'ALPHA'); // casse normalisée
  assert.deepEqual(r.anomalies.map((a) => a.ligne), [9, 10, 11, 14]);
  assert.deepEqual(r.ignorees, ['PRETS POTEAUX']); assert.equal(r.prets_non_importes, 2);
});

test('fichiers invalides : refus propre', () => {
  assert.throws(() => lireClasseur(Buffer.from('ceci n\'est pas un classeur')), /archive invalide/);
  assert.throws(() => lireClasseur(Buffer.alloc(0)), /archive invalide/);
  assert.throws(() => lireClasseur(XLSX.subarray(0, 200)), /endommagée|invalide/);
  assert.throws(() => lireClasseur(Buffer.alloc(6 * 1024 * 1024)), /trop volumineux/);
  // Archive ZIP valide mais sans classeur dedans
  const nom = Buffer.from('lisezmoi.txt'), data = deflateRawSync(Buffer.from('bonjour'));
  const loc = Buffer.alloc(30); loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(8, 8); loc.writeUInt32LE(data.length, 18); loc.writeUInt32LE(7, 22); loc.writeUInt16LE(nom.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(7, 24); cen.writeUInt16LE(nom.length, 28);
  const fin = Buffer.alloc(22); fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(1, 8); fin.writeUInt16LE(1, 10); fin.writeUInt32LE(46 + nom.length, 12); fin.writeUInt32LE(30 + nom.length + data.length, 16);
  assert.throws(() => lireClasseur(Buffer.concat([loc, nom, data, cen, nom, fin])), /pas un classeur Excel/);
});

test('API : aperçu sans écriture, import, ré-import sans doublon, droits et type de contenu', async () => {
  const db = await baseVide();
  await creerComptes(db, { super_admin: 'motdepasse-super', admin: 'motdepasse-admin' });
  const { server } = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const connecte = async (email, mdp) => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, mot_de_passe: mdp }) });
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const envoyer = async (cookie, mode, corps = XLSX, type = TYPE) => {
    const r = await fetch(`${base}/api/import/excel?mode=${mode}`, { method: 'POST', headers: { 'Content-Type': type, cookie }, body: corps });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const total = async () => (await db.get('SELECT (SELECT COUNT(*) FROM ops) o, (SELECT COUNT(*) FROM prestataires) p')).o + '/' + (await db.get('SELECT COUNT(*) p FROM prestataires')).p;
  try {
    const sup = await connecte('super@local.test', 'motdepasse-super'), adm = await connecte('admin@local.test', 'motdepasse-admin');

    assert.equal((await fetch(base + '/api/import/excel?mode=apercu', { method: 'POST', headers: { 'Content-Type': TYPE }, body: XLSX })).status, 401);
    assert.equal((await envoyer(adm, 'apercu')).status, 200, 'un admin peut analyser un classeur');
    assert.ok([400, 415].includes((await envoyer(sup, 'apercu', XLSX, 'application/json')).status), 'un envoi en JSON est refusé');
    assert.equal((await envoyer(sup, 'apercu', XLSX, 'text/plain')).status, 415);
    const faux = await envoyer(sup, 'apercu', Buffer.from('pas un excel'));
    assert.equal(faux.status, 400); assert.match(faux.data.erreur, /archive invalide/);

    const avant = await total();
    const ap = await envoyer(sup, 'apercu');
    assert.equal(ap.status, 200);
    assert.deepEqual(ap.data.resume, { a_importer: 4, anomalies_stock: 0, deja_importes: 0, doublons_fichier: 1, prestataire_inconnu: 1, stock_insuffisant: 0, anomalies: 4, prestataires_nouveaux: 3 });
    assert.equal(ap.data.mouvements.find((m) => m.ligne === 8).statut, 'prestataire_inconnu');
    assert.equal(ap.data.mouvements.find((m) => m.ligne === 13).statut, 'doublon_fichier');
    assert.equal(await total(), avant, "l'aperçu n'écrit rien");

    const im = await envoyer(adm, 'importer'); // l'import par un admin simple est tracé à son nom
    assert.equal(im.status, 200);
    assert.equal(im.data.resume.importees, 4); assert.equal(im.data.resume.stocks_initiaux, 3); // ALPHA 10, BETA 0 (opération sans ligne) et DELTA 5
    assert.equal(im.data.resume.prestataires, 3);
    const stocks = Object.fromEntries((await db.all("SELECT p.nom, COALESCE(SUM(l.delta),0) AS s FROM prestataires p LEFT JOIN lignes l ON l.prestataire_id=p.id AND l.scope='TERRAIN' GROUP BY p.nom")).map((x) => [x.nom, Number(x.s)]));
    assert.deepEqual(stocks, { ALPHA: 60, BETA: 50, DELTA: 5 }); // 10+100-20-30 ; 50 ; 5
    assert.equal(Number((await db.get("SELECT SUM(delta) s FROM lignes WHERE scope='ODOO'")).s ?? 0), 0, 'source externe : stock Odoo non déduit');
    assert.equal((await db.get("SELECT valeur FROM refs_odoo ORDER BY id DESC LIMIT 1")).valeur, 200);
    const trace = await db.get("SELECT u.email, a.action FROM audit a JOIN users u ON u.id=a.user_id WHERE a.action='IMPORT_EXCEL'");
    assert.equal(trace.email, 'admin@local.test');
    assert.match((await db.get("SELECT commentaire FROM ops WHERE commentaire LIKE '%=B7%'")).commentaire, /^=B7/); // texte conservé tel quel (neutralisé à l'export CSV)

    // Ré-import du même fichier : rien de nouveau
    const nb = await total();
    const re = await envoyer(sup, 'importer');
    assert.equal(re.data.resume.importees, 0); assert.equal(re.data.resume.stocks_initiaux, 0);
    assert.equal(await total(), nb, 'aucun doublon au ré-import');
    const ap2 = await envoyer(sup, 'apercu');
    assert.equal(ap2.data.resume.a_importer, 0); assert.equal(ap2.data.resume.deja_importes, 4);
  } finally { server.close(); }
});
