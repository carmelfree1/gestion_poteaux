# Gestion des stocks de poteaux

Application web et mobile (Node.js 22.13+, **PostgreSQL**). Base de données centrale unique, comptes, synchronisation en direct entre utilisateurs (SSE), notifications push.

## Rôles (deux seulement — les prestataires n'ont pas de compte)
- **super_admin** : comptes (création, rôle, activation, mot de passe, fermeture de sessions), prestataires (ajout, renommage, désactivation), audit des connexions et journal des actions, + toutes les opérations.
- **admin** : toutes les opérations de stock (stock Odoo, implantations, ravitaillements, transferts, prêts, régularisations, seuils, exports). Ne gère ni comptes, ni prestataires, ni audit.

Les prestataires sont uniquement des données (stock, mouvements) saisies par les administrateurs.
Garde-fous : un super admin ne peut ni se rétrograder, ni se désactiver ; il en reste toujours au moins un.

## Base de données PostgreSQL
Une seule base, un seul schéma (`src/db.js`, créé automatiquement au démarrage). Deux modes, même SQL :
- **Serveur PostgreSQL** (production) : `DATABASE_URL=postgres://utilisateur:mot_de_passe@hote:5432/poteaux`.
- **PGlite** (essai rapide, tests) : PostgreSQL embarqué, sans serveur — `DATABASE_URL=pglite:data/pgdata`, ou rien : c'est le défaut.

### Mise en place sur votre PostgreSQL
```bash
# 1. Créer l'utilisateur et les bases (éditez d'abord le mot de passe dans le fichier)
psql -U postgres -h localhost -f tools/creer_base_postgres.sql
# 2. Renseigner DATABASE_URL (et DATABASE_URL_TEST) dans .env, puis vérifier la connexion
npm run verifier-pg
# 3. Démarrer : le schéma se crée tout seul
npm start
```
- Mise à jour du schéma : `src/db.js` est idempotent (`CREATE … IF NOT EXISTS`). Pour un changement de structure futur, ajoutez une migration explicite avant de modifier une table existante.
- Aucune opération de stock n'est partielle : chaque mouvement est une transaction PostgreSQL protégée par un verrou (`pg_advisory_xact_lock`), donc aucun stock négatif même avec des saisies simultanées sur plusieurs connexions. Les lignes du journal et les références Odoo sont **immuables** (triggers `interdit_modification`).

### Reprendre une ancienne base SQLite
```bash
npm run migrer -- data/gestion.db            # cible : DATABASE_URL ; refuse si la cible contient déjà des données
npm run migrer -- data/gestion.db --vider    # efface d'abord la cible
```
Même identifiants, comptes, mots de passe, journal, prêts, alertes, abonnements push, audit. Tout se fait en une transaction avec contrôle (nombre de lignes, stock de chaque prestataire, stock Odoo) : au moindre écart, rien n'est écrit. L'ancien fichier n'est pas modifié.

### Sauvegarde et restauration
```bash
pg_dump -U poteaux -h localhost -Fc poteaux > sauvegarde-AAAA-MM-JJ.dump      # sauvegarde (à planifier, ex. chaque nuit)
pg_restore -U poteaux -h localhost -d poteaux_restauration --clean --if-exists sauvegarde-AAAA-MM-JJ.dump   # restauration
```
Testez la restauration dans une base à part (`poteaux_restauration`) avant d'en avoir besoin. Conservez les sauvegardes hors du serveur.

## Sécurité
Audit du 20/10/2026 (revue du code, 23 attaques réelles, test d'injection sur 14 écrans) : rapport, correctifs et risques restants dans **[docs/AUDIT_SECURITE.md](docs/AUDIT_SECURITE.md)**. Mots de passe : 10 caractères minimum (scrypt), changement par l'utilisateur dans *Paramètres* (ordinateur) ou *Plus → Mon compte* (mobile). Tests de non-régression : `test/securite.test.js`.

## Déploiement en production
Hébergement : application sur Render (≈ 7 $/mois) + base PostgreSQL gratuite chez Neon, décrit dans `render.yaml` (variante base chez Render : `docs/render-avec-base-render.yaml`) ; guide pas à pas, copie des données, sauvegardes, mises à jour et dépannage : **[docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)**.
**Import Excel** (administrateurs et super administrateur : menu *Import Excel* sur ordinateur, onglet *Plus → Import Excel* sur téléphone) : un classeur `.xlsx` (5 Mo maximum) avec une feuille `MOUVEMENTS` (Date, Prestataire, Type = Ravitaillement/Implantation, Quantité, Commentaire) et/ou `STOCKS PRESTATAIRES` (Partenaire, Stock initial, ligne « Stock Odoo total », ligne « Date du relevé »). Le fichier est d'abord analysé **sans rien écrire** (aperçu ligne par ligne, anomalies, doublons), puis importé après confirmation. Les mouvements sont classés par date ; un ré-import du même fichier ne crée aucun doublon ; les lignes invalides sont listées et jamais devinées ; l'import est tracé dans l'audit. Le lecteur `.xlsx` (`src/xlsx.js`) n'a aucune dépendance et ne lit que les valeurs (ni macros ni liaisons).

**Import des implantations journalières** (page *Implantations journalières* sur ordinateur, onglet *Saisie → Import Excel* sur téléphone) : un classeur avec les colonnes `Prestataire` et `Poteaux implantés` (ou `Quantité`), et facultativement `Date` et `Commentaire`. Les poteaux implantés sont **déduits automatiquement du stock** de chaque prestataire, à la date indiquée (un fichier peut couvrir plusieurs jours). L'aperçu simule le stock **à la date de chaque ligne** (pas le stock actuel, qui inclut des opérations plus récentes sans rapport avec le fichier) et refuse d'avance toute implantation qui l'aurait fait passer sous zéro à ce moment-là ; les lignes d'un même prestataire et d'une même date sont additionnées ; une quantité vide ou nulle est ignorée ; les prestataires inconnus ne sont jamais créés ; un stock qui passe sous le seuil critique déclenche l'alerte habituelle. Réimporter le même fichier ne déduit rien deux fois.

**Import de rattrapage** (case à cocher sur la même page, visible seulement pour le compte administrateur désigné) : pour des implantations anciennes dont le stock théorique serait malgré tout insuffisant (des ravitaillements réels jamais saisis, par exemple), les lignes concernées sont importées quand même, marquées « anomalie connue » dans leur commentaire et dans l'aperçu, plutôt que rejetées silencieusement.

**Affichage d'une modification dans l'historique** : comme le journal est immuable, modifier un enregistrement crée en réalité deux lignes (l'annulation de l'ancien, la nouvelle valeur). Affichées brutes, l'annulation ressemblerait à un ajout et pourrait laisser croire que l'ancien enregistrement est « complété » plutôt que remplacé. L'historique (ordinateur et mobile) les distingue donc clairement : la ligne corrigée porte « Enregistrement modifié » avec l'ancienne valeur entre parenthèses et un lien vers l'opération remplacée ; l'annulation technique s'affiche en retrait sous le libellé « Annulation technique » ; l'originale annulée pointe vers sa correction.

**Avant → Après d'une modification** : quand d'autres opérations ont eu lieu entre l'original et sa correction, l'ordre technique des deux étapes (annulation puis correction, ou l'inverse — choisi pour ne jamais passer un stock sous zéro) peut faire que l'une des deux étapes, prise seule, affiche un chiffre intermédiaire qui ressemble à une hausse. L'historique affiche donc, sur la ligne « Enregistrement modifié », le vrai avant → après **global** (le stock juste avant la modification → le stock juste après, net de tout), jamais un chiffre intermédiaire.

**Ajuster le stock d'un prestataire (+ / −)** : un moyen simple de corriger un stock sans passer par l'historique — page *Stocks prestataires* sur ordinateur (bouton + ou − sur chaque ligne), fiche du prestataire sur téléphone. **Réservé au compte administrateur désigné** (`MODIFICATEUR_EMAIL`, sinon `ADMIN_EMAIL`), comme le bouton Modifier ; les boutons n'apparaissent même pas pour les autres comptes, super administrateur compris. Quantité et motif obligatoires ; c'est une régularisation (`REGUL_TERRAIN`), tracée dans l'historique comme n'importe quelle autre opération, annulable (par tout administrateur), et qui ne fait jamais passer un stock sous zéro (sauf pour un admin, qui peut forcer une anomalie connue).

**Module Demandes et attributions de poteaux** (menu *Demandes et attributions*, ordinateur et mobile) : une demande d'un superviseur (texte libre, liste déroulante des noms déjà saisis, sans fusion automatique) vers un prestataire, **sans effet sur le stock** tant qu'elle n'est pas attribuée. Une ou plusieurs attributions (référence `ATT-AAAA-NNNN` unique, jamais réutilisée) créditent le stock du prestataire comme un ravitaillement, via le journal existant ; le statut (en attente / partielle / exécutée) suit l'avancement, jamais au-delà de la quantité demandée. Chaque attribution ouvre une fiche avec la demande d'origine. Annulable (demande sans attribution, ou attribution via le bouton Annuler habituel, qui recrédite la demande).

**Suivi quotidien des activités** : la page *Historique* existante affiche désormais, pour les filtres choisis, deux indicateurs distincts — nombre de dossiers (opérations valides) et nombre total de poteaux — et un message explicite si aucune activité n'est enregistrée. Choisir une seule date règle automatiquement le « jusqu'au ». Chaque ligne ouvre une fiche de détail en lecture seule. Pas de champ ni de filtre superviseur sur cette page (c'est le journal des opérations de stock, pas des demandes).

**Tableau de bord cliquable** : les tuiles d'activité (implantés aujourd'hui, attribués, etc.) et chaque barre du graphique par prestataire ouvrent l'historique déjà filtré sur la bonne date, le bon type ou le bon prestataire — sans dupliquer les calculs, en réutilisant les mêmes filtres et les mêmes routes que la consultation manuelle.

**Pagination** : les tableaux qui peuvent devenir longs (Historique, Demandes et attributions, Alertes, Stocks prestataires, Références Odoo, et les listes de Super administration) sont découpés en pages de 20 lignes côté client, avec navigation Précédent/Suivant. Les indicateurs (dossiers, poteaux) restent calculés sur l'ensemble des résultats filtrés, pas seulement la page affichée.

« Prêts et restitutions » et « Demandes et attributions » coexistent dans le menu : le premier pour un prêt avec retour physique attendu, le second pour une attribution de poteaux sans retour. Les deux sont réellement utilisés, aucun des deux n'a été retiré.

**Prêts regroupés par dossier** (ordinateur et mobile) : la page affiche d'abord un dossier par superviseur (nombre de prêts, total prêté/restitué, reste à restituer), triés en mettant en avant ceux qui doivent encore restituer des poteaux. Ouvrir un dossier affiche ses prêts en détail avec les mêmes actions (nouveau prêt déjà pré-rempli à ce nom, restitution). Aucune nouvelle donnée : uniquement un regroupement, côté client, des prêts déjà enregistrés.

**Villes de l'intérieur** (menu *Villes de l'intérieur*, ordinateur et mobile) : un second stock, **totalement séparé** de celui des prestataires (aucun rapprochement, aucun lien entre les deux). Chaque ville a son propre stock, alimenté par ravitaillement et déduit par implantation, suivant les mêmes règles que le stock des prestataires (jamais sous zéro, annulable par contrepassation, tracé dans l'historique et l'audit). Une ville se crée et se renomme dans *Super administration → Villes de l'intérieur* (réservé au super administrateur) ; elle ne peut être désactivée que si son stock est à zéro. Le tableau de bord affiche le total des villes, leur nombre de critiques, **et additionne leur stock au Stock total** (Odoo + prestataires + villes).

**Dossiers traités** : champ obligatoire du formulaire d'implantation (prestataires et villes, ordinateur et mobile), distinct du nombre de poteaux posés. Obligatoire dans les deux formulaires de saisie ; resté facultatif pour l'import Excel de rattrapage, qui ne contient pas cette donnée. Visible dans la fiche de détail d'une opération.

**Mobile aligné sur le design ordinateur** : coins arrondis, ombres douces et puces d'icône colorées reprises sur les tuiles de saisie, les indicateurs du tableau de bord, les opérations de l'historique, les boutons, les champs de formulaire et les fenêtres du bas — même langage visuel que la refonte de l'interface ordinateur (jetons `--rayon`/`--ombre` partagés). La structure reste pensée pour le téléphone (onglets en bas, fiches plein écran) : seules les formes changent, pas la navigation.

**Modifier un enregistrement** (bouton *Modifier* de l'historique, ordinateur et téléphone) : réservé au **seul compte désigné** (`MODIFICATEUR_EMAIL`, sinon le compte `ADMIN_EMAIL` de l'environnement) ; même le super administrateur ne l'a pas s'il n'est pas ce compte. Valable pour les implantations, ravitaillements et transferts. Le journal étant immuable, une modification = **annulation par contrepassation de l'original + nouvel enregistrement corrigé**, dans une seule transaction : l'original reste visible (statut ANNULE), la correction y renvoie, un **motif est obligatoire** et l'audit conserve l'avant/après. Une modification qui ferait passer un stock sous zéro est refusée. Les prêts, restitutions, régularisations et mises à jour Odoo ne se modifient pas (ils s'annulent).

**Déconnexion pour inactivité** : une session est fermée après **30 minutes sans activité** de l'utilisateur (réglable : `SESSION_IDLE_MINUTES`), en plus de la durée maximale `SESSION_HOURS`. Seule l'activité réelle compte (clic, saisie, toucher, envoi de formulaire) ; les rafraîchissements automatiques du temps réel, le flux temps réel lui-même et la route de santé ne prolongent pas la session. Le serveur est maître : il refuse la session (code `SESSION_INACTIVE`), supprime la session, ferme son flux temps réel (balayage chaque minute) et trace un événement `EXPIRATION` dans l'audit des connexions ; l'interface retire aussi l'écran dès le délai atteint et affiche « Session expirée après 30 minutes d'inactivité ».

**Connexions simultanées limitées** : un même compte tolère au plus **un ordinateur ET un mobile** connectés en même temps, jamais deux appareils du même type (déduit du User-Agent envoyé à la connexion). Une tentative de connexion en trop est refusée (`SESSION_SIMULTANEE`, 409) avec un message explicite, tracée dans l'audit des connexions (`BLOQUE`), et déclenche une alerte vers le compte déjà connecté (notification temps réel + notification push si configurée) : « Quelqu'un a tenté de se connecter à votre compte depuis un [ordinateur/mobile]… ». Les sessions réellement inactives (au-delà du délai `SESSION_IDLE_MINUTES`, pas encore nettoyées) ne comptent pas comme occupant une place.

**Idempotence (clé obligatoire)** : toute écriture de stock (ravitaillement, implantation, transfert, prêt, restitution, régularisation, mise à jour Odoo, modification d'un enregistrement) **exige une clé d'idempotence** dans la requête (`cle`, 8 à 100 caractères : lettres, chiffres, `_ . : -` ; un UUID convient). Sans clé valide, le serveur répond 400 `CLE_OBLIGATOIRE` avant d'écrire quoi que ce soit. Une même clé ne crée qu'**une seule** opération, même si plusieurs requêtes arrivent en même temps : les suivantes renvoient `doublon: true` avec la même opération. Les formulaires de l'application génèrent la clé à leur ouverture et n'en changent qu'après un succès. L'annulation (déjà sans effet la seconde fois) et les imports Excel (clés déterministes) n'ont pas besoin de clé fournie.

**Avertissement de doublon probable** : la clé d'idempotence protège d'un renvoi de la *même* saisie, pas de deux personnes qui saisissent le *même événement*. Avant d'enregistrer une implantation, un ravitaillement, un transfert ou un prêt, le serveur cherche une opération **identique et valide** (même type, même date, mêmes prestataires et mêmes quantités ; pour un prêt : même bénéficiaire, activité, quantité et date) créée dans les **12 dernières heures**, par n'importe quel utilisateur. S'il en trouve, il répond `409 DOUBLON_PROBABLE` avec les opérations en cause (numéro, heure, auteur) et **n'écrit rien** ; l'interface affiche l'avertissement et l'utilisateur choisit : annuler, ou « Enregistrer quand même » (`doublon_confirme: true`). Rien n'est jamais bloqué définitivement (deux équipes peuvent faire la même chose le même jour). Une opération annulée ne compte plus ; un renvoi de la même saisie (même clé) reste traité par l'idempotence ; les imports Excel et les modifications ne sont pas soumis à cet avertissement.

**Interface ordinateur (refonte)** : coins arrondis, ombres douces, menu latéral en deux groupes (*Menu* / *Général*) avec pastille d'alertes, barre du haut (recherche, cloche, utilisateur), cartes de chiffres à bouton rond, histogramme par prestataire coloré selon l'état avec les seuils, anneau des états, carte sombre des prêts. Les formes s'inspirent d'un modèle de tableau de bord ; la palette (bleu ardoise, états vert/ambre/rouge, thème sombre) et les polices restent celles de l'application. La barre de recherche (raccourci `/`) ouvre l'historique filtré par prestataire, référence, commentaire ou numéro. L'application mobile et la page de connexion ne sont pas concernées.

Outils : `tools/copier_base.mjs` (copie vérifiée d'une base PostgreSQL vers une autre), `tools/sauvegarde.ps1` (`pg_dump` horodaté avec rotation). Route de santé : `/api/sante`.

## Configuration (.env)
```bash
cp .env.example .env     # puis éditez .env (jamais versionné)
```
Variables : `DATABASE_URL`, `DATABASE_URL_TEST`, `PORT`, `HOST`, `SESSION_HOURS`, `SESSION_IDLE_MINUTES`, `TRUST_PROXY`, comptes initiaux, `IMPORT_FILE`, clés VAPID.
Un mot de passe de compte vide est généré au hasard et écrit dans `data/comptes_test.txt` (ignoré par git).

## Lancer
```bash
npm install
npm run seed    # crée les comptes et importe IMPORT_FILE s'il existe
npm start       # http://localhost:5000
npm test        # 50 tests sur PostgreSQL embarqué (PGlite) — données fictives
npm run test:pg # mêmes tests sur VOTRE serveur PostgreSQL (DATABASE_URL_TEST, base dédiée « …test »)
```

## Application mobile (installable)
Sur petit écran (≤ 820 px), l'application s'affiche en **version mobile** : barre d'onglets (Accueil, Stocks, **+ Saisie**, Alertes, Plus), saisie plein écran avec pas +/− et aperçu du stock avant/après, listes tactiles, feuilles de confirmation, bouton Retour d'Android géré, plein écran une fois installée (menu du navigateur → « Ajouter à l'écran d'accueil »). Même serveur, mêmes comptes, mêmes droits ; toutes les fonctions de la version ordinateur y sont.
- `?m=0` force la version ordinateur, `?m=1` force la version mobile (mémorisé dans le navigateur).
- Fichiers : `public/mobile.js` (écrans), `public/mobile.css` (styles).

## Logo
Le logo de Côte d'Ivoire Cables s'affiche dans le menu, l'écran de connexion et la barre mobile, et sert d'icône (onglet, écran d'accueil, notifications). Il passe en blanc sur fond sombre.
Pour le changer : remplacez `assets/logo-source.jpg` (logo d'une seule couleur sur fond blanc), puis `powershell -ExecutionPolicy Bypass -File tools/make_logo.ps1` régénère tous les fichiers de `public/`.

## Notifications push (alertes de stock critique, application fermée)
```bash
npm run vapid -- vous@exemple.com   # génère les clés VAPID dans .env (la clé privée n'est jamais affichée)
npm start
```
Puis, sur chaque téléphone/ordinateur : page **Alertes → Activer les notifications**, puis **Envoyer une notification de test**.
Destinataires : comptes avec « Reçoit les alertes » (Super administration → Comptes). Chaque alerte est envoyée aux appareils abonnés avec 3 tentatives (immédiate, +30 s, +5 min) ; abonnements expirés retirés automatiquement ; détail des envois visible par le super admin.

Ce qui dépend de la plateforme :
- **Android / Chrome, Edge, Firefox** : fonctionne navigateur fermé, tant que le navigateur n'est pas « forcé à l'arrêt » et que l'économie de batterie ne le bloque pas.
- **iPhone / iPad** : iOS 16.4 minimum, l'application doit être **installée sur l'écran d'accueil** et ouverte depuis l'icône.
- **HTTPS obligatoire** hors `localhost`. Derrière un tunnel ou un reverse proxy : `TRUST_PROXY=1` et `HOST=127.0.0.1`.
- Le **son** est celui du système ; l'option « Son des alertes » envoie la notification en silencieux pour le compte concerné.
- Si le téléphone est éteint ou hors ligne, le service de push garde le message 1 h puis l'abandonne.

## Importer un classeur Excel (vos données restent hors du dépôt)
```bash
python tools/xlsx_to_json.py "fichier.xlsx" data/import.json   # data/import.json est ignoré par git
npm run seed                                                  # rapport dans data/rapport_import.json
```
Rien n'est inventé : lignes invalides rejetées, doublons ignorés. Les ravitaillements importés sont traités comme **source externe** (Odoo non déduit).

## Règles de calcul (src/service.js)
- Journal central `ops` + `lignes` immuables ; corrections par contrepassation avec motif.
- Stock prestataire = somme de ses lignes. Stock Odoo = dernière référence + lignes rattachées à cette référence (jamais de double déduction).
- Clé d'idempotence contre les doubles validations. Droits vérifiés côté serveur.

## Limites connues
- Web Push validé sur un téléphone **Android (Chrome)**, application fermée, via Google FCM et un tunnel HTTPS (20/10/2026). **Non testé** : iPhone/Safari, Firefox, Edge, durée de vie d'un abonnement sur plusieurs jours.
- Le chemin « serveur PostgreSQL » (`pg`) est testé via `npm run test:pg` sur votre serveur ; les tests automatiques courants utilisent PGlite (même moteur PostgreSQL, sans serveur).
- Pas d'import Excel depuis l'interface (script en ligne de commande), pas de mode hors ligne, pas de sauvegarde automatique (à planifier avec `pg_dump`), HTTPS requis avant toute mise en ligne.
