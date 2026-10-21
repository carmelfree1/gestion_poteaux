# Déploiement : Render (application) + Neon (base PostgreSQL gratuite)

Budget visé : **≈ 7 $/mois**. Render héberge l'application Node.js (HTTPS inclus, redémarrage automatique) ; Neon héberge la base PostgreSQL (formule gratuite).
Tout est décrit dans `render.yaml` (à la racine). La variante « base chez Render » (≈ 13 $/mois) est dans `docs/render-avec-base-render.yaml`.

> **Statut** : `render.yaml`, la route de santé, le durcissement de sécurité et la copie de données sont testés en local (50 tests, dont ceux sur un vrai PostgreSQL 16).
> **Le déploiement sur Render/Neon lui-même n'a pas encore été fait** : les étapes ci-dessous sont à valider au premier essai. En cas de problème, copiez les journaux (Render → votre service → *Logs*) : ils indiquent la cause.

## Ce que ça coûte (à vérifier à la création : chaque service affiche son prix avant validation)
| Élément | Choix | Coût indicatif |
|---|---|---|
| Application | Render `0.5c-512mb` (ancien nom *starter*), toujours active | ≈ 7 $/mois |
| Base PostgreSQL | **Neon, formule gratuite** : 1 Go, 100 heures de calcul/mois | 0 $ |
| **Total** | | **≈ 7 $/mois** (hors taxes éventuelles) |

Ne prenez pas la formule gratuite de Render pour l'application : elle s'endort après 15 minutes sans trafic (réveil ≈ 1 minute) et Render la déconseille en production.

## Ce qu'il faut savoir sur Neon gratuit
- **Mise en veille** : la base s'arrête après 5 minutes sans activité et se réveille à la requête suivante (première requête un peu plus lente).
- **Quota de 100 heures de calcul par mois** (≈ 400 h de la plus petite taille). La route de santé de l'application n'interroge **pas** la base, donc la base ne reste éveillée que pendant l'usage réel. Estimation (non mesurée) : 7 personnes, 8 h par jour ouvré → ≈ 45 heures de calcul. **Surveillez la consommation** dans la console Neon (*Billing / Usage*) le premier mois. Si le quota est dépassé, la formule payante de Neon se facture à l'usage (≈ 0,106 $ par heure de calcul, 0,35 $ par Go).
- **Sauvegardes** : seulement 6 heures d'historique de restauration chez Neon → gardez **votre propre sauvegarde** (section 6).
- **Conditions d'utilisation** : vérifiez que la formule gratuite de Neon autorise votre usage (la page des formules ne précise pas l'usage commercial).

## Avant de commencer
1. Un compte **Neon** (neon.com) et un compte **Render** (render.com) : c'est vous qui les créez (Render demande un moyen de paiement).
2. Votre dépôt GitHub `carmelfree1/gestion_poteaux` (privé : très bien, vous autoriserez Render à le lire).
3. Le fichier `.env.production` (variables secrètes prêtes à coller : clés VAPID, comptes temporaires).
4. Le code à jour sur `main` (poussé sur GitHub).

## 1. Créer la base chez Neon
1. Neon → **New project**. Nom : `poteaux`. **Région : Europe (Francfort, `aws-eu-central-1`)**. Version PostgreSQL : 16 ou 17. Base de données : `poteaux`.
2. Page du projet → **Connect** : choisissez la connexion **directe** (désactivez l'option « Pooled connection »), puis copiez l'adresse. Elle ressemble à
   `postgresql://utilisateur:motdepasse@ep-xxxx.eu-central-1.aws.neon.tech/poteaux?sslmode=require`.
   **Remplacez à la fin `sslmode=require` par `sslmode=verify-full`** (même chiffrement, avec vérification complète du certificat ; sinon le pilote affiche un avertissement de sécurité au démarrage).
   Cette adresse contient un mot de passe : traitez-la comme un secret.
   **Sans éditeur** (si votre éditeur refuse d'enregistrer, ou pour éviter toute erreur de collage) : `powershell -ExecutionPolicy Bypass -File tools\definir_url_neon.ps1` demande l'adresse (saisie invisible), impose `verify-full`, retire `channel_binding` et l'enregistre dans `.env.production`.

## 2. Copier vos données dans Neon (avant de déployer)
Sur votre PC, dans le dossier du projet.
1. Ajoutez **temporairement** à votre `.env` (non versionné) :
   ```
   DEST_DATABASE_URL=<l'adresse Neon copiée>
   ```
2. Lancez la copie (la base Neon est vide ; le schéma se crée tout seul) :
   ```powershell
   node tools/copier_base.mjs
   ```
   Source = votre `DATABASE_URL` locale, destination = `DEST_DATABASE_URL`. Tout se fait dans une transaction avec contrôle : au moindre écart de chiffres, rien n'est écrit. L'outil affiche le nombre de lignes copiées par table. (Si Neon était déjà rempli, ajoutez `--vider`.)
3. **Retirez** `DEST_DATABASE_URL` de votre `.env` (sinon vos outils locaux pourraient viser la production).

Les sessions et les abonnements push ne sont **pas** copiés : ils appartiennent à l'ancienne adresse.

## 3. Créer l'application chez Render
1. Render → **New** → **Blueprint** → connectez GitHub → dépôt `gestion_poteaux`, branche `main`.
2. Render lit `render.yaml` et demande les secrets (copiez-les depuis `.env.production`) :
   - `DATABASE_URL` : l'adresse **Neon** de l'étape 1.
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:` + une vraie adresse).
   - `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` : des valeurs quelconques (10 caractères minimum). Elles ne servent que si la base est vide ;
   - **attention : `ADMIN_EMAIL` désigne aussi le seul compte autorisé à MODIFIER un enregistrement** (bouton « Modifier » de l'historique). Mettez-y l'adresse **réelle** du compte administrateur concerné. Pour désigner un autre compte sans toucher à `ADMIN_EMAIL`, ajoutez la variable `MODIFICATEUR_EMAIL` (adresse exacte du compte) ; après l'étape 2, elle ne l'est pas.
3. **Apply** : Render construit et démarre l'application (quelques minutes).
4. Quand l'état passe à **Live**, ouvrez `https://poteaux-web-xxxx.onrender.com` : écran de connexion avec le logo.
5. Connectez-vous avec **vos comptes habituels** (mêmes mots de passe : ils ont été copiés). Contrôlez : Odoo 150, terrain 807, total 957, 3 prestataires critiques.

## 4. Comptes de production
Vos comptes actuels ont des adresses `…@local.test`, qui ne sont pas de vraies adresses.
1. Super administration → Comptes → **Nouveau compte** pour chaque vraie personne (e-mail réel, mot de passe de 10 caractères minimum).
2. Désactivez les comptes `@local.test` quand les vrais comptes fonctionnent (le super administrateur doit toujours en garder un actif).
3. Cochez « Reçoit les alertes » pour les personnes concernées.
4. Chacun change son mot de passe dans *Paramètres* (ordinateur) ou *Plus → Mon compte* (mobile).

## 5. Notifications sur les téléphones
L'adresse a changé : chaque téléphone doit s'abonner de nouveau.
1. Ouvrez la **nouvelle adresse** sur le téléphone (Chrome ; Safari sur iPhone après « Sur l'écran d'accueil »).
2. Connectez-vous → **Alertes** → **Activer les notifications** → **Envoyer une notification de test**.
3. Désinstallez l'ancienne application installée depuis l'adresse du tunnel, puis installez la nouvelle (menu du navigateur → « Ajouter à l'écran d'accueil »).

## 6. Sauvegardes (indispensables : Neon gratuit ne garde que 6 heures)
Au moins **chaque semaine**, et avant chaque mise à jour importante :
1. Le plus simple : le script lit l'adresse Neon dans `.env.production` (option `-FichierEnv`). Sinon, ajoutez `BACKUP_DATABASE_URL=<adresse Neon>` à votre `.env`.
2. Lancez :
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\sauvegarde.ps1 -FichierEnv .env.production
   ```
   Avec `sslmode=verify-full`, le script fournit lui-même à `pg_dump` les certificats racines publics (générés par Node, supprimés ensuite). Il crée `sauvegardes\poteaux-AAAA-MM-JJ_HHMM.dump` et garde les 14 dernières. Il utilise `pg_dump` (installé avec votre PostgreSQL). Copiez ces fichiers **hors de votre PC** (clé USB, autre disque, cloud privé).
3. **Testez une restauration** au moins une fois, dans une base à part (voir `README.md`, section « Sauvegarde et restauration »).
- Neon propose en plus une restauration sur 6 heures et un instantané manuel (console Neon) : utile contre une fausse manipulation récente, pas comme sauvegarde.

## 7. Nom de domaine de l'entreprise (facultatif)
Render → `poteaux-web` → **Settings** → **Custom Domains** → ajoutez par exemple `stocks.votre-entreprise.ci`. Render indique l'enregistrement **CNAME** à créer chez votre registrar ; le certificat HTTPS est automatique. Les téléphones devront s'abonner de nouveau aux notifications avec cette adresse.

## 8. Mettre à jour l'application
`autoDeployTrigger: "off"` : la production ne change que quand vous le décidez.
1. Poussez le code sur `main` (GitHub).
2. Render → `poteaux-web` → **Manual Deploy** → **Deploy latest commit**.
3. Le schéma de la base se met à jour tout seul au démarrage (il ne supprime rien).
4. **Retour en arrière** : Render → `poteaux-web` → **Events** → choisissez le déploiement précédent → **Rollback**. (Une migration de base ne se défait pas : faites une sauvegarde avant une mise à jour qui change la structure.)

## Sécurité : ce qui est en place et ce qui reste à votre charge
**En place** : HTTPS (Render), connexion à la base chiffrée et vérifiée (Neon, `sslmode=verify-full`), cookie de session `Secure` + `HttpOnly` + `SameSite=Strict`, en-têtes de sécurité (CSP, HSTS, anti-cadre), blocage des essais de connexion **par adresse IP et par compte**, adresse IP des visiteurs lue sur `CF-Connecting-IP` (non falsifiable), audit des connexions, jetons de session stockés sous forme d'empreinte, rapport complet : `docs/AUDIT_SECURITE.md`.
**À votre charge** : mots de passe forts et uniques, ne jamais partager un compte, désactiver les comptes d'anciens utilisateurs, garder la clé VAPID privée et l'adresse Neon secrètes, vérifier de temps en temps l'onglet *Connexions* de la super administration.
**Limites** : pas de double authentification (2FA) ; pas de réinitialisation du mot de passe par e-mail (le super administrateur le fait).

## En cas de problème
| Symptôme | Cause probable | Que faire |
|---|---|---|
| Le déploiement échoue au démarrage | variable manquante ou adresse Neon invalide | *Logs* : le message dit laquelle |
| Première page lente le matin | base Neon réveillée après la veille | normal ; la page suivante est rapide |
| « timeout » à la connexion à la base | réveil de Neon plus long que d'habitude | réessayer ; le délai de connexion est de 30 s |
| Plus aucune réponse en fin de mois | quota de 100 heures de calcul Neon épuisé | console Neon *Usage* ; passer à la formule payante (usage) ou réduire l'activité |
| « Cannot find module » | installation incomplète | **Manual Deploy → Clear build cache & deploy** |
| 502/503 | l'application redémarre | attendre 1 minute ; sinon *Logs* |
| « Trop de tentatives » | blocage anti-devinette | attendre 1 minute (adresse) ou 10 minutes (compte) |
| Les notifications n'arrivent pas | téléphone non abonné sur la nouvelle adresse | étape 5 ; page Alertes → détail des envois |
| `copier_base` : erreur SSL | adresse Neon sans `?sslmode=verify-full` | recopier l'adresse complète depuis Neon et terminer par `?sslmode=verify-full` |
