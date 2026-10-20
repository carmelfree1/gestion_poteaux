# Déploiement sur Render (option « hébergeur clé en main »)

Render héberge l'application (Node.js) et sa base PostgreSQL, fournit le HTTPS et redémarre l'application si elle tombe.
Tout est décrit dans `render.yaml` (à la racine du dépôt).

> **Statut** : `render.yaml`, la route de santé, le durcissement de sécurité et la copie de données sont testés en local (38 tests, dont ceux sur un vrai PostgreSQL 16).
> **Le déploiement sur Render lui-même n'a pas encore été fait** : les étapes ci-dessous sont à valider au premier essai. En cas de problème, copiez les journaux (Render → votre service → *Logs*) : ils indiquent la cause.

## Ce que ça coûte (à vérifier sur https://render.com/pricing)
| Élément | Formule dans `render.yaml` | Ancien nom | Pourquoi |
|---|---|---|---|
| Application | `0.5c-512mb` | *starter* | toujours active (la formule gratuite s'endort) |
| Base PostgreSQL | `0.1c-256mb` | *basic-256mb* | payante : pas d'expiration, sauvegardes |

Ne prenez **pas** les formules gratuites en production : l'application s'endormirait (les alertes arriveraient en retard) et la base gratuite est limitée dans le temps.

## Avant de commencer
1. Un compte **Render** (render.com) et un moyen de paiement : c'est vous qui les créez.
2. Votre dépôt GitHub `carmelfree1/gestion_poteaux` (privé : très bien, vous autoriserez Render à le lire).
3. Les **clés de notification (VAPID)** : ce sont celles de votre fichier `.env` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). La clé privée est secrète : ne l'envoyez à personne, vous la collerez seulement dans Render.
4. Le code à jour sur `main` (poussé sur GitHub).

## 1. Créer l'application et la base
1. Render → **New** → **Blueprint**.
2. Connectez GitHub et choisissez le dépôt `gestion_poteaux`, branche `main`.
3. Render lit `render.yaml` et vous demande les secrets :
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` : depuis votre `.env`.
   - `VAPID_SUBJECT` : `mailto:` suivi d'une adresse réelle (ex. `mailto:contact@votre-entreprise.ci`).
   - `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` : des valeurs **temporaires** (mot de passe de 10 caractères minimum). Elles ne servent qu'à démarrer sur une base vide ; l'étape 2 les remplace par vos vrais comptes.
4. **Apply**. Render crée la base `poteaux-db` puis l'application `poteaux-web` et lance le premier déploiement (quelques minutes).
5. Quand l'état passe à **Live**, ouvrez l'adresse `https://poteaux-web-xxxx.onrender.com` (visible en haut de la page du service). Vous voyez l'écran de connexion avec le logo.

## 2. Copier vos données dans la base de Render
Sur votre PC, dans le dossier du projet.
1. Render → `poteaux-db` → **Connections** → copiez l'**External Database URL**.
2. Ajoutez-la **temporairement** à votre `.env` (fichier non versionné), avec la ligne de sécurité TLS :
   ```
   DEST_DATABASE_URL=<l'adresse externe copiée>
   DATABASE_SSL=1
   ```
3. Lancez la copie (elle efface d'abord la base de Render, qui ne contient que les comptes temporaires) :
   ```powershell
   node tools/copier_base.mjs --vider
   ```
   Source = votre `DATABASE_URL` locale, destination = `DEST_DATABASE_URL`. Tout se fait dans une transaction avec contrôle : au moindre écart de chiffres, rien n'est écrit. L'outil affiche le nombre de lignes copiées par table.
4. **Retirez** `DEST_DATABASE_URL` et `DATABASE_SSL` de votre `.env` (sinon vos tests ou outils locales pourraient viser la production).
5. Ouvrez l'application sur Render et connectez-vous avec **vos comptes habituels** (mêmes mots de passe : ils ont été copiés). Contrôlez : Odoo 150, terrain 807, total 957, 3 prestataires critiques.

Les sessions et les abonnements push ne sont **pas** copiés : ils appartiennent à l'ancienne adresse.

## 3. Comptes de production
Vos comptes actuels ont des adresses `…@local.test`, qui ne sont pas de vraies adresses.
1. Super administration → Comptes → **Nouveau compte** pour chaque vraie personne (e-mail réel, mot de passe fort).
2. Désactivez les comptes `@local.test` quand les vrais comptes fonctionnent (le super administrateur doit toujours en garder un actif).
3. Cochez « Reçoit les alertes » pour les personnes concernées.

## 4. Notifications sur les téléphones
L'adresse a changé : chaque téléphone doit s'abonner de nouveau.
1. Ouvrez la **nouvelle adresse** sur le téléphone (Chrome ; Safari sur iPhone après « Sur l'écran d'accueil »).
2. Connectez-vous → **Alertes** → **Activer les notifications** → **Envoyer une notification de test**.
3. Désinstallez l'ancienne application installée depuis l'adresse du tunnel, puis installez la nouvelle (menu du navigateur → « Ajouter à l'écran d'accueil »).

## 5. Nom de domaine de l'entreprise (facultatif)
Render → `poteaux-web` → **Settings** → **Custom Domains** → ajoutez par exemple `stocks.votre-entreprise.ci`. Render indique l'enregistrement **CNAME** à créer chez votre registrar de domaine ; le certificat HTTPS est automatique. Les téléphones devront s'abonner de nouveau aux notifications avec cette adresse.

## 6. Sauvegardes
- La base payante de Render fait des **sauvegardes automatiques** : vérifiez leur durée de conservation dans Render → `poteaux-db` → *Recovery*.
- En plus, faites une sauvegarde **à vous**, hors de Render, régulièrement (au moins chaque semaine, et avant chaque mise à jour importante) :
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools\sauvegarde.ps1
  ```
  Le script lit `BACKUP_DATABASE_URL` (adresse externe de la base) dans votre `.env`, crée `sauvegardes\poteaux-AAAA-MM-JJ_HHMM.dump` et garde les 14 dernières. Il utilise `pg_dump` (installé avec votre PostgreSQL).
- **Testez une restauration** au moins une fois, dans une base à part (voir le `README.md`, section « Sauvegarde et restauration »).

## 7. Mettre à jour l'application
`autoDeployTrigger: "off"` : la production ne change que quand vous le décidez.
1. Poussez le code sur `main` (GitHub).
2. Render → `poteaux-web` → **Manual Deploy** → **Deploy latest commit**.
3. Le schéma de la base se met à jour tout seul au démarrage (il ne supprime rien).
4. **Retour en arrière** : Render → `poteaux-web` → **Events** → choisissez le déploiement précédent → **Rollback**. (Une migration de base ne se défait pas : sauvegardez avant une mise à jour qui change la structure.)

## Sécurité : ce qui est en place et ce qui reste à votre charge
**En place** : HTTPS (Render), cookie de session `Secure` + `HttpOnly` + `SameSite=Strict`, en-têtes de sécurité (CSP, HSTS, anti-cadre), blocage des essais de connexion **par adresse IP et par compte**, adresse IP des visiteurs lue sur `CF-Connecting-IP` (non falsifiable), audit des connexions, base accessible seulement par l'application (adresse interne de Render).
**À votre charge** : mots de passe forts et uniques, ne jamais partager un compte, désactiver les comptes d'anciens utilisateurs, garder la clé VAPID privée secrète, vérifier de temps en temps l'onglet *Connexions* de la super administration (échecs, adresses inconnues).
**Limites** : pas de double authentification (2FA) ; les e-mails de réinitialisation n'existent pas (un mot de passe oublié est réinitialisé par le super administrateur).

## En cas de problème
| Symptôme | Cause probable | Que faire |
|---|---|---|
| Le déploiement échoue au démarrage | variable manquante | *Logs* : le message dit laquelle (ex. « Base vide : définissez SUPER_ADMIN… ») |
| « Cannot find module » | installation incomplète | refaire **Manual Deploy → Clear build cache & deploy** |
| La page répond 502/503 | l'application redémarre ou la route `/api/sante` échoue | attendre 1 minute ; sinon *Logs* (la base répond-elle ?) |
| Connexion impossible : « Trop de tentatives » | blocage anti-devinette | attendre 1 minute (adresse) ou 10 minutes (compte) |
| Les notifications n'arrivent pas | téléphone non abonné sur la nouvelle adresse | étape 4 ; voir la page Alertes → détail des envois |
| `copier_base` : erreur de certificat/SSL | connexion externe sans TLS | vérifier `DATABASE_SSL=1` dans `.env` |
