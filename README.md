# Gestion des stocks de poteaux — version de test locale

Application web (Node.js 22.13+, SQLite intégré, une seule dépendance : `web-push`).
Base de données centrale unique, comptes, synchronisation en direct entre utilisateurs (SSE).

## Rôles (deux seulement — les prestataires n'ont pas de compte)
- **super_admin** : comptes (création, rôle, activation, mot de passe, fermeture de sessions), prestataires (ajout, renommage, désactivation), audit des connexions et journal des actions, + toutes les opérations.
- **admin** : toutes les opérations de stock (stock Odoo, implantations, ravitaillements, transferts, prêts, régularisations, seuils, exports). Ne gère ni comptes, ni prestataires, ni audit.

Les prestataires sont uniquement des données (stock, mouvements) saisies par les administrateurs.
Garde-fous : un super admin ne peut ni se rétrograder, ni se désactiver ; il en reste toujours au moins un.

## Configuration (.env)
```bash
cp .env.example .env     # puis éditez .env (jamais versionné)
```
Variables : `PORT`, `HOST`, `DB_PATH`, `SESSION_HOURS`, e-mails/noms/mots de passe des comptes initiaux, `IMPORT_FILE`.
Un mot de passe vide est généré au hasard et écrit dans `data/comptes_test.txt` (ignoré par git).

## Lancer
```bash
npm install      # une seule dépendance : web-push (chiffrement + signature VAPID)
npm run seed    # crée la base, les comptes, importe IMPORT_FILE s'il existe
npm start       # http://localhost:5000
npm test        # tests (calculs, concurrence, permissions, import, API, temps réel) — données fictives
```

## Notifications push (alertes de stock critique, application fermée)
```bash
npm run vapid -- vous@exemple.com   # génère les clés VAPID dans .env (la clé privée n'est jamais affichée)
npm start
```
Puis, sur chaque téléphone/ordinateur : page **Alertes → Activer les notifications**, puis **Envoyer une notification de test**.
Destinataires : comptes avec « Reçoit les alertes » (Super administration → Comptes). Chaque alerte est envoyée aux appareils abonnés avec 3 tentatives (immédiate, +30 s, +5 min) ; abonnements expirés retirés automatiquement ; détail des envois visible par le super admin.

Ce qui dépend de la plateforme (à vérifier sur vos appareils) :
- **Android / Chrome, Edge, Firefox** : fonctionne navigateur fermé, tant que le navigateur n'est pas « forcé à l'arrêt » et que l'économie de batterie ne le bloque pas.
- **iPhone / iPad** : iOS 16.4 minimum, l'application doit être **installée sur l'écran d'accueil** (Partager → Sur l'écran d'accueil) et ouverte depuis l'icône.
- **HTTPS obligatoire** hors `localhost` (service worker et push). Sur le réseau local en `http://192.168…` ça ne marche pas.
- Le **son** est celui du système (réglages du téléphone) : un son personnalisé n'est pas contrôlable par le web. L'option « Son des alertes » envoie la notification en silencieux pour le compte concerné.
- Si le téléphone est éteint ou hors ligne, le service de push garde le message 1 h (TTL) puis l'abandonne.

## Application mobile (installable)
Sur petit écran (≤ 820 px), l'application s'affiche en **version mobile** : barre d'onglets (Accueil, Stocks, **+ Saisie**, Alertes, Plus), saisie plein écran avec pas +/− et aperçu du stock avant/après, listes tactiles, feuilles de confirmation, bouton Retour d'Android géré, plein écran une fois installée (menu du navigateur → « Ajouter à l'écran d'accueil »). Même serveur, mêmes comptes, mêmes droits ; toutes les fonctions de la version ordinateur y sont (stocks, saisies, prêts, historique, stock Odoo, alertes et notifications, paramètres, super administration).
- `?m=0` force la version ordinateur, `?m=1` force la version mobile (mémorisé dans le navigateur) ; « Plus → Passer à la version ordinateur » et, côté ordinateur, « Version mobile » dans le menu.
- Fichiers : `public/mobile.js` (écrans), `public/mobile.css` (styles).

## Importer un classeur Excel (vos données restent hors du dépôt)
```bash
python tools/xlsx_to_json.py "fichier.xlsx" data/import.json   # data/import.json est ignoré par git
npm run seed                                                  # rapport dans data/rapport_import.json
```
Rien n'est inventé : lignes invalides rejetées, doublons ignorés. Les ravitaillements importés sont traités comme **source externe** (Odoo non déduit) — à confirmer.

## Règles de calcul (src/service.js)
- Journal central `ops` + `lignes` immuables (triggers SQL) ; corrections par contrepassation avec motif.
- Stock prestataire = somme de ses lignes. Stock Odoo = dernière référence + lignes rattachées à cette référence (jamais de double déduction).
- Chaque opération est une transaction `BEGIN IMMEDIATE` ; clé d'idempotence contre les doubles validations.
- Droits vérifiés côté serveur.

## Limites connues
- Web Push : validé sur un vrai téléphone **Android (Chrome)**, application fermée, via Google FCM et un tunnel HTTPS (20/10/2026) : abonnement, notification de test et alerte de stock critique reçus. **Non testé** : iPhone/Safari (PWA installée, iOS 16.4+), Firefox, Edge, et la durée de vie d'un abonnement sur plusieurs jours.
- Pas de React/TypeScript/Supabase (choix pour un test local) ; pas d'import Excel depuis l'interface ; pas de sauvegarde automatique (copier `data/gestion.db`, serveur arrêté) ; non testé sur téléphone réel ; HTTPS requis avant toute mise en ligne.
