# Audit de sécurité — Gestion des stocks de poteaux

Date : 20/10/2026 · Version auditée : branche `feat/deploiement-render` (`9fc506d`) · Correctifs : branche `fix/audit-securite`.

> **Nature de cet audit** : revue de code + attaques réelles contre une copie de démonstration, réalisées par Claude (IA). Ce n'est **pas** un audit certifié ni un test d'intrusion de l'infrastructure. Il ne remplace pas une revue par un professionnel avant une exposition à grande échelle ou des données très sensibles.

## Méthode
1. Relecture de tout le code applicatif (`src/`, `public/`, `tools/`, `render.yaml`) : authentification, droits, entrées, SQL, sessions, notifications, interface.
2. **23 sondes d'attaque actives** sur une copie de démonstration (jamais sur vos données) : traversée de répertoire, accès sans session, jeton forgé, injection, CSRF, CORS, SSRF, énumération de comptes par le temps de réponse, quantités extrêmes, corps géants, etc.
3. **Test d'injection de code (XSS)** : des charges piégées (`<img onerror=…>`, `<svg onload=…>`) ont été saisies dans tous les champs libres (nom de prestataire, commentaires, référence, bénéficiaire, activité, motif, nom d'utilisateur), puis 14 écrans (ordinateur et mobile) ont été parcourus : **0 élément injecté, 0 exécution**.
4. `npm audit` (dépendances de production), recherche de secrets dans les 15 commits Git, contrôle des fichiers suivis.
5. **12 nouveaux tests automatiques** de non-régression (`test/securite.test.js` + 1 test API), exécutés sur PGlite et sur un vrai PostgreSQL 16.

## Bilan
| | Constats |
|---|---|
| Failles confirmées et **corrigées** | 3 moyennes, 8 faibles, 2 informatives |
| Défenses vérifiées **efficaces** | 15 |
| Bugs fonctionnels découverts pendant l'audit | 2 (corrigés) |
| Reste **à votre charge** / risques acceptés | 9 (voir fin) |

Aucune faille critique ni exploitable à distance sans compte n'a été trouvée.

## Failles corrigées
| # | Gravité | Constat (preuve) | Correctif |
|---|---|---|---|
| F1 | **Moyenne** | **Énumération des comptes par le temps de réponse** : un e-mail existant répondait en ≈ 124 ms, un e-mail inconnu en ≈ 6 ms → un attaquant liste les comptes valides. | Même travail pour un compte inconnu (hachage factice). `scrypt` devient asynchrone (ne bloque plus le serveur). |
| F2 | **Moyenne** | **Session encore valide après changement de mot de passe** ou désactivation du compte (un cookie volé survivait à la réinitialisation). | Toutes les sessions du compte sont supprimées et ses flux temps réel fermés. |
| F3 | **Moyenne** | **Injection de formule dans l'export CSV/Excel** : un commentaire `=HYPERLINK(…)` était exécuté à l'ouverture dans Excel. | Les cellules texte commençant par `= + - @` sont préfixées d'une apostrophe ; les nombres restent des nombres. |
| F4 | Faible | Jetons de session stockés **en clair** en base : une fuite de la base permettrait de rejouer les sessions. | Seule l'empreinte SHA-256 est stockée. *(Au déploiement, les sessions ouvertes expirent : reconnexion.)* |
| F5 | Faible | Flux temps réel (SSE) resté ouvert après déconnexion ; aucune limite par utilisateur. | Flux fermé à la déconnexion/révocation/désactivation ; 5 flux maximum par utilisateur. |
| F6 | Faible | Limiteur d'essais de connexion : **fuite de mémoire** (entrées jamais supprimées si l'attaquant varie les e-mails). | Fenêtre de 15 min, purge réelle, plafond de 10 000 entrées. |
| F7 | Faible | Rôle `__proto__` / `constructor` / `toString` accepté par la validation → erreur interne 500 (arrêtée par une contrainte de la base). | Validation stricte (`Object.hasOwn`) → réponse 400 propre. |
| F8 | Faible | Quantité > 2 milliards → erreur 500 ; commentaire de 200 000 caractères accepté. | Quantité ≤ 1 000 000 ; limites de longueur (commentaire/motif 500, référence/bénéficiaire/activité 100, noms 60–100, mot de passe 10–200). |
| F9 | Faible | **Aucun moyen de changer son propre mot de passe** (seul le super admin le pouvait) ; minimum de 8 caractères. | Nouvelle fonction « Mon mot de passe » (ordinateur et mobile) : ancien mot de passe exigé, 5 essais puis blocage de 5 min, autres appareils déconnectés ; minimum porté à 10. |
| F10 | Faible | `scrypt` N = 16384, synchrone, paramètres non stockés. | N = 32768, asynchrone, paramètres dans le hachage ; **les anciens comptes restent valides et sont durcis à leur prochaine connexion**. |
| F11 | Faible | En-têtes `Cross-Origin-Opener-Policy` / `Cross-Origin-Resource-Policy` absents. | Ajoutés (`same-origin`). |
| F12 | Info | Corps JSON `null` / `[]` / `5` → erreur 500 ; caractères accentués coupés entre deux paquets réseau. | Corps lu en octets, objet JSON exigé. |
| F13 | Info | Journal de connexions (adresses IP = données personnelles) conservé sans limite ; sessions expirées jamais purgées. | Purge automatique des connexions de plus de 13 mois et des sessions expirées (au démarrage puis chaque jour). |

## Bugs fonctionnels découverts pendant l'audit
- **B1 — Création de prêt cassée par l'API** : `POST /api/prets` était intercepté par la route de lecture et renvoyait la liste **sans créer de prêt**, alors que l'interface affichait « Prêt enregistré ». Bug ancien, jamais vu car les tests ne passaient pas par l'API. **Corrigé** (routes de lecture limitées à GET/HEAD) + test de bout en bout (création, doublon, restitution partielle et totale, solde Odoo).
- **B2 — Erreur dans mon propre correctif, attrapée par le test avant livraison** : une fonction interne `verifier` masquait la vérification des mots de passe, ce qui aurait fait accepter n'importe quel « mot de passe actuel » au changement de mot de passe. Corrigé (alias) avant tout déploiement.

## Faux positif vérifié
Une adresse de notification `https://fcm.googleapis.com\@evil.example/` a d'abord semblé contourner la liste blanche anti-SSRF. Vérification : les deux analyseurs d'adresses (celui du contrôle et celui de la bibliothèque d'envoi) lisent bien l'hôte `fcm.googleapis.com` (le reste n'est qu'un chemin) : **pas de SSRF**. Par prudence, le contrôle refuse désormais toute adresse ambiguë (`\`, identifiants, espaces).

## Défenses vérifiées efficaces
Injection SQL (requêtes paramétrées partout) · XSS stocké (échappement + CSP, 0 injection sur 14 écrans) · CSRF (cookie `SameSite=Strict` + JSON obligatoire : 415 sur formulaire / text-plain) · CORS (aucun en-tête d'ouverture) · traversée de répertoire (11 variantes, 0 fuite) · cloisonnement admin / super admin (10 routes refusées en 403) · accès sans session (6 routes en 401) · jeton de session forgé et injection dans le cookie · fuite d'information dans les erreurs (aucune trace) · corps de 2 Mo coupé · JSON invalide · attributs du cookie (`HttpOnly`, `SameSite=Strict`, `Secure` en HTTPS) · blocage des essais malgré en-têtes d'IP falsifiés · anti-SSRF des notifications (10 variantes) · **aucun secret** dans les 15 commits (les correspondances sont des exemples de documentation) · dépendances : **0 vulnérabilité** (`npm audit`).

## À votre charge / risques acceptés
| # | Niveau | Sujet | Que faire |
|---|---|---|---|
| A1 | **Moyen** | Sur votre PC, l'application se connecte à PostgreSQL avec le **super-utilisateur `postgres`** : en cas de compromission de l'application, l'attaquant aurait tous les droits sur le serveur. | Créer le rôle dédié `poteaux` (`tools/creer_base_postgres.sql`) et l'utiliser dans `DATABASE_URL`. Sur Render, le rôle dédié est déjà prévu. |
| A2 | Moyen | **Fichiers sensibles locaux** : `data/comptes_test.txt` (mots de passe en clair), `data/gestion.db` et `data/gestion-test-archive.db` (anciennes bases SQLite avec hachages et données), `data/import.json`. Les branches locales `web-push` et `propre`, et l'ancien dossier `C:\Mes_projets\gestion_poteaux`, contiennent l'**ancien historique avec vos stocks**. Vérifié : rien de tout cela n'est sur GitHub. | Supprimer ces fichiers/branches/dossier quand la migration est terminée (`git branch -D web-push propre`). |
| A3 | Moyen | **Pas de double authentification (2FA)**. | À envisager si l'application est exposée durablement. |
| A4 | Faible | Le blocage par compte (10 échecs → 10 min) permet à un attaquant de **verrouiller temporairement** un compte (déni de service ciblé). Compromis assumé, journalisé. | Surveiller l'onglet *Connexions*. |
| A5 | Faible | La CSP garde `style-src 'unsafe-inline'` (styles des gabarits) ; les polices viennent de Google (l'adresse IP des visiteurs lui est transmise). | Héberger les polices en local si la confidentialité l'exige. |
| A6 | Faible | Les notifications affichent des chiffres de stock sur l'écran verrouillé. | Information à connaître. |
| A7 | Faible | Le limiteur d'essais est en mémoire : remis à zéro au redémarrage, valable pour **une seule instance**. | À revoir si vous passez à plusieurs instances. |
| A8 | Faible | Pas de réinitialisation du mot de passe par e-mail : le super administrateur le fait. | Choix de conception. |
| A9 | Info | `TRUST_PROXY=1` ne doit être activé que derrière un proxy de confiance (Render/Cloudflare, tunnel `cloudflared`) ; sinon l'adresse IP serait falsifiable. | Déjà documenté dans `docs/DEPLOIEMENT.md`. |

## Hors périmètre
Infrastructure Render (réseau, console, comptes), code des dépendances, sécurité du poste de travail, test de charge, appareils iOS, ingénierie sociale.
