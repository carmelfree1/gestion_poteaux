// Lecteur minimal de classeurs Excel (.xlsx) sans dépendance : décompresse l'archive ZIP et lit feuilles, textes et dates.
// Il ne lit que les VALEURS (pas de macros, pas de liaisons externes, rien n'est exécuté ni écrit sur le disque).
// Garde-fous : taille de l'archive, nombre d'entrées, taille décompressée (protection contre les « bombes » ZIP), nombre de lignes et de colonnes.
import { inflateRawSync } from 'node:zlib';

export const LIMITES = { archive: 5 * 1024 * 1024, decompresse: 25 * 1024 * 1024, entrees: 300, lignes: 20000, colonnes: 60 };
export class ErreurXlsx extends Error {}

const u16 = (b, o) => b.readUInt16LE(o), u32 = (b, o) => b.readUInt32LE(o);

function lireZip(buf) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw new ErreurXlsx("Ce fichier n'est pas un classeur Excel .xlsx (archive invalide).");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ErreurXlsx('Archive endommagée (fin de fichier introuvable).');
  const n = u16(buf, eocd + 10);
  if (n > LIMITES.entrees) throw new ErreurXlsx("Archive refusée : trop de fichiers à l'intérieur.");
  let p = u32(buf, eocd + 16);
  const entrees = new Map(); let total = 0;
  for (let k = 0; k < n; k++) {
    if (p + 46 > buf.length || u32(buf, p) !== 0x02014b50) throw new ErreurXlsx('Archive endommagée (répertoire central).');
    const flags = u16(buf, p + 8), methode = u16(buf, p + 10), tc = u32(buf, p + 20), tu = u32(buf, p + 24);
    const ln = u16(buf, p + 28), le = u16(buf, p + 30), lc = u16(buf, p + 32), local = u32(buf, p + 42);
    const nom = buf.toString('utf8', p + 46, p + 46 + ln);
    if (flags & 1) throw new ErreurXlsx('Classeur protégé par mot de passe : enregistrez-en une copie sans mot de passe.');
    total += tu; if (total > LIMITES.decompresse) throw new ErreurXlsx('Archive refusée : contenu décompressé trop volumineux.');
    entrees.set(nom, { methode, tc, tu, local });
    p += 46 + ln + le + lc;
  }
  return (nom) => {
    const e = entrees.get(nom);
    if (!e) return null;
    if (e.local + 30 > buf.length || u32(buf, e.local) !== 0x04034b50) throw new ErreurXlsx('Archive endommagée (entrée locale).');
    const debut = e.local + 30 + u16(buf, e.local + 26) + u16(buf, e.local + 28);
    const brut = buf.subarray(debut, debut + e.tc);
    if (brut.length !== e.tc) throw new ErreurXlsx('Archive tronquée.');
    try {
      const out = e.methode === 0 ? brut : e.methode === 8 ? inflateRawSync(brut, { maxOutputLength: LIMITES.decompresse }) : null;
      if (!out) throw new ErreurXlsx('Compression non prise en charge.');
      return out.toString('utf8');
    } catch (err) { if (err instanceof ErreurXlsx) throw err; throw new ErreurXlsx('Archive endommagée ou trop volumineuse.'); }
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decoder = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e) => {
  if (e[0] === '#') { const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''; }
  return ENT[e] ?? m;
});
const attr = (balise, nom) => { const m = new RegExp(`[\\s]${nom}="([^"]*)"`).exec(balise); return m ? decoder(m[1]) : null; };
// Concatène les <t> d'un bloc (texte riche), en ignorant les annotations phonétiques <rPh>.
const textes = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decoder(m[1])).join('');

function textesPartages(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textes(m[1]));
}

// Formats de cellule « date » : identifiants intégrés d'Excel + formats personnalisés contenant j/m/a (d/m/y).
const DATES_INTEGREES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
function stylesDates(xml) {
  const estDate = [];
  if (!xml) return estDate;
  const perso = new Map();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], 'numFmtId')), code = (attr(m[0], 'formatCode') || '').replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, '');
    perso.set(id, /[dmyhs]/i.test(code) && !/^[#0.,%\s]*$/.test(code));
  }
  const cx = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!cx) return estDate;
  for (const m of cx[1].matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attr(m[0], 'numFmtId') || 0);
    estDate.push(perso.has(id) ? perso.get(id) : DATES_INTEGREES.has(id));
  }
  return estDate;
}

// Numéro de série Excel -> date (UTC). Système 1900 (corrige le faux 29/02/1900 de Lotus) ou 1904.
function serieEnDate(n, base1904) {
  if (!Number.isFinite(n) || n < 0 || n > 2958465) return null;
  const jours = Math.floor(n);
  const ms = Date.UTC(1899, 11, 30) + (base1904 ? 1462 * 86400000 : 0) + jours * 86400000 + Math.round((n - jours) * 86400000);
  return new Date(ms);
}
const colIndex = (ref) => { let n = 0; for (const c of /^[A-Z]+/.exec(ref)?.[0] ?? '') n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };

function lireFeuille(xml, partages, estDate, base1904) {
  const lignes = [];
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const numero = Number(attr(rm[1], 'r'));
    if (!Number.isInteger(numero) || numero < 1) continue;
    if (numero > LIMITES.lignes) throw new ErreurXlsx(`Feuille trop longue (plus de ${LIMITES.lignes} lignes).`);
    const cellules = [];
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r'); if (!ref) continue;
      const col = colIndex(ref);
      if (col < 0 || col >= LIMITES.colonnes) continue;
      const t = attr(cm[1], 't'), corps = cm[2] || '';
      const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(corps)?.[1];
      let val = null;
      if (t === 'inlineStr') val = textes(corps);
      else if (v !== undefined) {
        const brut = decoder(v);
        if (t === 's') val = partages[Number(brut)] ?? null;
        else if (t === 'str') val = brut;
        else if (t === 'b') val = brut === '1';
        else if (t === 'e') val = null;
        else if (t === 'd') { const d = new Date(brut); val = Number.isNaN(+d) ? null : d; }
        else { const x = Number(brut); val = Number.isFinite(x) ? (estDate[Number(attr(cm[1], 's') || 0)] ? serieEnDate(x, base1904) ?? x : x) : null; }
      }
      if (val !== null && val !== '') cellules[col] = val;
    }
    lignes[numero - 1] = cellules;
  }
  return Array.from(lignes, (l) => l ?? []);
}

/** Lit un classeur : { feuilles: [{ nom, lignes: [[valeur|undefined…]…] }] } (dates = objets Date, texte = string, nombres = number). */
export function lireClasseur(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new ErreurXlsx('Fichier invalide.');
  if (buffer.length > LIMITES.archive) throw new ErreurXlsx(`Fichier trop volumineux (maximum ${LIMITES.archive / 1024 / 1024} Mo).`);
  const lire = lireZip(buffer);
  const wb = lire('xl/workbook.xml'), rels = lire('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) throw new ErreurXlsx("Ce fichier n'est pas un classeur Excel .xlsx (ancien format .xls ou autre type de fichier ?).");
  const cibles = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const base1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(wb);
  const partages = textesPartages(lire('xl/sharedStrings.xml')), estDate = stylesDates(lire('xl/styles.xml'));
  const feuilles = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const nom = attr(m[0], 'name'), rid = attr(m[0], 'r:id'), cible = cibles.get(rid);
    if (!nom || !cible) continue;
    const chemin = cible.startsWith('/') ? cible.slice(1) : 'xl/' + cible.replace(/^\.\//, '');
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(chemin)) continue; // ignore feuilles de graphique, macros, etc.
    const xml = lire(chemin);
    if (xml) feuilles.push({ nom, lignes: lireFeuille(xml, partages, estDate, base1904) });
  }
  if (!feuilles.length) throw new ErreurXlsx('Aucune feuille lisible dans ce classeur.');
  return { feuilles };
}
