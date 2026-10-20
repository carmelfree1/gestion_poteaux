// Génère les icônes de l'application (aucune dépendance) : node tools/make_icons.mjs
// Dessin : un poteau et ses traverses, blanc sur bleu fibre. Un seul dessin pour toutes les tailles.
import { writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const BLEU = [11, 92, 142];
const BLANC = [255, 255, 255];

// Géométrie sur une grille de 100. La version « grasse » sert aux petites tailles (16–48 px), où les traits fins disparaissent.
const dessin = (gras) => gras
  ? [[42, 16, 58, 84], [20, 24, 80, 35], [30, 42, 70, 52], [28, 80, 72, 88]]
  : [[45.5, 20, 54.5, 80], [24, 28, 76, 34.5], [32, 43, 68, 48], [30, 78, 70, 82]];

function svg() {
  const r = dessin(false).map(([x0, y0, x1, y1]) => `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="rgb(${BLEU})"/><g fill="#fff">${r}</g></svg>\n`;
}

// Rastérisation avec suréchantillonnage 4x4 (bords lissés).
// forme : 'arrondi' (coins arrondis, fond transparent autour) | 'plein' (carré plein, pour iOS et les icônes masquables)
function raster(taille, { forme = 'arrondi', echelle = 1 } = {}) {
  const gras = taille <= 48, rects = dessin(gras), S = 4, rayon = 22;
  const px = Buffer.alloc(taille * taille * 4);
  const dansFond = (x, y) => {
    if (forme === 'plein') return true;
    const cx = Math.min(Math.max(x, rayon), 100 - rayon), cy = Math.min(Math.max(y, rayon), 100 - rayon);
    return (x - cx) ** 2 + (y - cy) ** 2 <= rayon ** 2;
  };
  const dansDessin = (x, y) => {
    const u = 50 + (x - 50) / echelle, v = 50 + (y - 50) / echelle; // le dessin se réduit autour du centre (zone sûre des icônes masquables)
    return rects.some(([x0, y0, x1, y1]) => u >= x0 && u <= x1 && v >= y0 && v <= y1);
  };
  for (let j = 0; j < taille; j++) for (let i = 0; i < taille; i++) {
    let fond = 0, blanc = 0;
    for (let b = 0; b < S; b++) for (let a = 0; a < S; a++) {
      const x = (i + (a + .5) / S) * 100 / taille, y = (j + (b + .5) / S) * 100 / taille;
      if (dansFond(x, y)) { fond++; if (dansDessin(x, y)) blanc++; }
    }
    const n = S * S, alpha = fond / n, t = fond ? blanc / fond : 0, o = (j * taille + i) * 4;
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(BLEU[c] * (1 - t) + BLANC[c] * t);
    px[o + 3] = Math.round(alpha * 255);
  }
  return png(taille, px);
}

function png(t, rgba) {
  const brut = Buffer.alloc((t * 4 + 1) * t);
  for (let y = 0; y < t; y++) { brut[y * (t * 4 + 1)] = 0; rgba.copy(brut, y * (t * 4 + 1) + 1, y * t * 4, (y + 1) * t * 4); }
  const bloc = (type, d) => {
    const l = Buffer.alloc(4); l.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(type), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([l, td, c]);
  };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(t, 0); ih.writeUInt32BE(t, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), bloc('IHDR', ih), bloc('IDAT', deflateSync(brut)), bloc('IEND', Buffer.alloc(0))]);
}

// ICO : en-tête + entrées, chaque image est un PNG (accepté par tous les navigateurs actuels)
function ico(tailles) {
  const imgs = tailles.map((t) => raster(t)), tete = Buffer.alloc(6 + 16 * imgs.length);
  tete.writeUInt16LE(1, 2); tete.writeUInt16LE(imgs.length, 4);
  let off = tete.length;
  imgs.forEach((im, k) => {
    const o = 6 + 16 * k, t = tailles[k];
    tete[o] = t >= 256 ? 0 : t; tete[o + 1] = t >= 256 ? 0 : t; tete.writeUInt16LE(1, o + 4); tete.writeUInt16LE(32, o + 6);
    tete.writeUInt32LE(im.length, o + 8); tete.writeUInt32LE(off, o + 12); off += im.length;
  });
  return Buffer.concat([tete, ...imgs]);
}

const sortie = (f, d) => { writeFileSync(new URL(`../public/${f}`, import.meta.url), d); console.log(f, d.length, 'octets'); };
sortie('favicon.svg', svg());
sortie('favicon.ico', ico([16, 32, 48]));
sortie('favicon-16.png', raster(16));
sortie('favicon-32.png', raster(32));
sortie('apple-touch-icon.png', raster(180, { forme: 'plein' }));
sortie('icon-192.png', raster(192));
sortie('icon-512.png', raster(512));
sortie('icon-maskable-512.png', raster(512, { forme: 'plein', echelle: 0.78 }));
