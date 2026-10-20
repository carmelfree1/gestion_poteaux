// Genere les cles VAPID et les ecrit dans .env (la cle privee n'est jamais affichee).
// Usage : npm run vapid -- adresse@exemple.com
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';

const racine = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(racine, '.env');
if (!existsSync(envPath)) copyFileSync(join(racine, '.env.example'), envPath);
let txt = readFileSync(envPath, 'utf8');
if (/^VAPID_PRIVATE_KEY=\S+/m.test(txt)) {
  console.log('Des clés VAPID existent déjà dans .env : conservées (les remplacer invaliderait tous les abonnements).');
  process.exit(0);
}
const email = process.argv[2];
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Indiquez une adresse e-mail de contact réelle : npm run vapid -- vous@exemple.com');
  process.exit(1);
}
const k = webpush.generateVAPIDKeys();
const set = (cle, val) => { txt = new RegExp(`^${cle}=.*$`, 'm').test(txt) ? txt.replace(new RegExp(`^${cle}=.*$`, 'm'), `${cle}=${val}`) : txt.trimEnd() + `\n${cle}=${val}\n`; };
set('VAPID_PUBLIC_KEY', k.publicKey); set('VAPID_PRIVATE_KEY', k.privateKey); set('VAPID_SUBJECT', `mailto:${email}`);
writeFileSync(envPath, txt);
console.log('Clés VAPID écrites dans .env. Redémarrez le serveur. Les abonnements existants resteront valides tant que ces clés ne changent pas.');
