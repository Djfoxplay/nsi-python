# NSI Python : révisions Terminale

Site hébergé sur Vercel : https://nsi-python.vercel.app/

Les pages sont statiques, mais l'accès est protégé par un mot de passe : un middleware Vercel et une petite fonction
(`api/auth.js`) gèrent la page de connexion (la « gate »). Une seule dépendance : `@vercel/functions` (`npm install`).
Voir la section « Mot de passe du site (gate) » plus bas.

## Structure du projet

```
index.html             page unique : accueil, cours, exercices, cheat sheet, console, bac à sable SQL, épreuves, progression
404.html, 404.css      page d'erreur personnalisée
style.css, fonts.css   styles du site et polices auto-hébergées
app.js                 navigation, carrousels, exercices, console Python
features.js            progression, mode épreuve chronométré, sujets de bac
pyodide-worker.js      Python (Pyodide) exécuté dans un Web Worker (ops exec, call, sql et sqllab)
sql-lab.js, sql-lab.css  bac à sable SQL : bases de l'élève stockées dans son navigateur (IndexedDB)
pwa.js, sw.js          enregistrement du service worker et mode hors ligne
lessons.js             contenu des 22 chapitres
exercises.js           banque d'exercices
cheatsheets.js         fiches de la cheat sheet (données)
sujets-bac.js          sujets de bac corrigés (données)
manifest.webmanifest   application installable
middleware.js          contrôle d'accès exécuté par Vercel avant chaque requête (gate)
lib/access.js          quelles adresses sont publiques ; tout le reste est protégé par défaut
lib/session.js         cookie de session signé (HMAC-SHA256)
api/auth.js            POST : saisie du mot de passe ; DELETE : déconnexion
gate/                  page de connexion (faux terminal) : index.html, gate.css, gate.js
package.json           dépendance @vercel/functions et commandes npm
robots.txt, sitemap.xml, og-image.png
mentions-legales.html, confidentialite.html, legal.css   pages légales (voir « Conformité légale » plus bas)
THIRD_PARTY_NOTICES.txt  licences des bibliothèques et polices embarquées
llms.txt, llms-full.txt  description du site et cours en texte brut pour les assistants IA (générés)
vercel.json            en-têtes de sécurité, cache, commande de build
assets/                images de fond
icons/                 icônes de l'application (192, 512, maskable, iPhone)
fonts/                 polices .woff2
vendor/                bibliothèques auto-hébergées : pyodide/ codemirror/ gsap/ lenis/
tools/                 update-sw.mjs, build-llms.mjs, check-legal.mjs, check-site.mjs, check-live.mjs, test-gate.mjs, test-sql-lab.mjs, generate-icons.py, generate-og-image.py
tests/                 e2e.py (tests de bout en bout dans un vrai navigateur), gate-server.mjs (serveur local avec la vraie gate)
```

## Tester en local

Les Web Workers et le service worker ne fonctionnent pas quand la page est ouverte par double-clic (`file://`).
Utilise un petit serveur : `npx serve .`, `python3 -m http.server`, Live Server de VS Code ou `vercel dev`.
**Avec un serveur statique, la gate ne s'exécute pas** (le middleware est propre à Vercel) : tu vois le site sans mot de passe.
Pour voir et tester la vraie gate en local, lance `npm run dev:gate` puis ouvre http://localhost:3000 : ce serveur de test exécute
`middleware.js` et `api/auth.js` du dépôt, avec un mot de passe de test affiché dans le terminal (jamais le vrai).
Pour vérifier le mode hors ligne : DevTools > Application > Service Workers, puis cocher « Offline » et recharger.

## Vérifier le site avant un déploiement

- `node tools/check-site.mjs` (aucune dépendance, quelques secondes) : syntaxe JS, ressources et liens, précache du
  service worker, domaine unique (y compris pages légales et licences), fonctions appelées par les boutons, icônes, cours
  (contenu de chaque chapitre, nombre de chapitres écrit dans les pages) et exercices (ids, niveaux, nom de fonction donné
  à l'élève, arrondi précisé pour les réponses décimales). Code de sortie 1 s'il y a un échec.
- `node tools/test-gate.mjs` (après `npm install`, quelques secondes) : teste le middleware, la session et l'API d'authentification sans navigateur.
  Il vérifie surtout que tout fichier du dépôt est protégé tant qu'il n'est pas dans la liste blanche de `lib/access.js`, que les pages
  légales et la gate peuvent charger leurs styles sans mot de passe, et que les textes (durée de session, cookie) sont cohérents.
- `node tools/check-live.mjs https://nsi-python.vercel.app` : à lancer **après chaque déploiement** qui touche à la gate, au service worker ou à
  `vercel.json`. Il vérifie sur le site en ligne (requêtes HTTP seulement) que la gate s'affiche, que les fichiers sont refusés sans mot de passe,
  que les pages légales restent lisibles et que `sw.js` est la bonne version. Avec `GATE_PASSWORD='...'` dans l'environnement, il teste aussi la connexion
  (le mot de passe n'est jamais affiché). Pour une prévisualisation protégée par Vercel, ajoute `VERCEL_PROTECTION_BYPASS`.
- `node tools/test-sql-lab.mjs` (aucune dépendance, une dizaine de secondes) : exécute le moteur du bac à sable SQL dans le
  vrai Pyodide de `vendor/` : enregistrement et relecture d'une base, erreurs, tout ou rien, clés étrangères, limites de taille
  et de durée, import d'un fichier. À relancer après toute modification du code Python de `pyodide-worker.js`.
- `python tests/e2e.py` (une fois : `pip install playwright` puis `playwright install chromium`) : lance le site dans un
  vrai Chromium avec les en-têtes de `vercel.json` (donc la vraie CSP) et teste le chargement, la console Python
  (erreurs, `input()`, bouton Arrêter, délai de 10 s), les 159 solutions de référence de la banque d'exercices, la sauvegarde après rechargement,
  le mode hors ligne, la mise à jour de la PWA, le clavier et le mobile. On peut cibler des groupes :
  `python tests/e2e.py console pwa` (groupes : chargement, console, exercices, persistance, pwa, acces, sql, gate).
  Le groupe `gate` lance `tests/gate-server.mjs` (vrai middleware, vraie fonction d'authentification) et teste dans Chromium : la gate sur
  tous les chemins d'accueil, le mot de passe, l'expiration, le service worker (dont l'ancien, avant la gate) et l'affichage sur téléphone.
  Pour l'audit d'accessibilité automatique : `AXE_JS=chemin/vers/axe.min.js python tests/e2e.py acces`
  (`npm i axe-core` fournit `node_modules/axe-core/axe.min.js`).

## Bac à sable SQL

Page « Bac SQL » (`#sqllab`). Chaque visiteur crée ses propres bases SQLite, stockées dans son navigateur et nulle part ailleurs.

- **Stockage** : IndexedDB `nsi-sql-lab` (magasin `bases` pour les fiches, magasin `blobs` pour les octets SQLite). Si IndexedDB est
  refusé (navigation privée stricte), les bases restent en mémoire le temps de la visite et la page prévient l'élève.
- **Exécution** : `sql-lab.js` envoie les octets de la base au worker (op `sqllab` de `pyodide-worker.js`), qui les charge avec
  `sqlite3.deserialize`, exécute les instructions, puis renvoie les nouveaux octets seulement si quelque chose a changé.
  Un script s'exécute en entier ou pas du tout : à la première erreur, rien n'est enregistré.
- **Limites** (dans le code Python de `pyodide-worker.js` et dans `sql-lab.js`) : 5 Mo par base, 20 bases, 500 lignes renvoyées,
  4 secondes par exécution (la requête est interrompue sans tuer le worker), pas d'`ATTACH`.
- **Onglets** : « Requêtes » (éditeur, résultats, schéma) et « Tables » (chaque table affichée comme un tableur, même vide).
- **Texte légal** : les noms de stockage sont listés dans `confidentialite.html`. Si tu en ajoutes ou en renommes, mets ce tableau à jour.
  Le bouton « Réinitialiser ma progression » n'efface volontairement pas les bases (IndexedDB ne commence pas par `nsi-revision:`).

## Déployer

Chaque déploiement Vercel lance `node tools/update-sw.mjs` (voir `vercel.json`). Ce script calcule une empreinte des
fichiers et réécrit `VERSION` et `PRECACHE` dans `sw.js`. Sans changement de fichier, la version ne bouge pas.
Les élèves qui ont installé le site voient « Une nouvelle version du site est prête » et acceptent quand ils veulent.
Avant le premier déploiement avec la gate, vérifie dans Vercel (Settings, Environment Variables) que `SITE_PASSWORD` et `SESSION_SECRET`
existent pour Production **et** Preview. Sans elles, personne ne peut entrer (la gate répond « ConfigError » au lieu de laisser passer).
Si Vercel refuse la configuration de build, supprime `buildCommand` et `outputDirectory` de `vercel.json` et lance
`node tools/update-sw.mjs` à la main avant chaque `git push`.

## Icônes et image de partage

```
pip install pillow fonttools brotli
python3 tools/generate-icons.py        # icons/icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon.png
python3 tools/generate-og-image.py     # og-image.png (1200 x 630, aperçu du lien partagé)
```
Pour changer le dessin, modifie la fonction `glyphe()` de `generate-icons.py` (tracé en repère 24 unités, comme le favicon).

## Bibliothèques auto-hébergées (vendor/)

Pyodide 0.26.4, CodeMirror 5.65.16, GSAP 3.12.5 (+ ScrollTrigger), Lenis 1.1.13. Pour changer de version : remplacer les
fichiers du dossier, mettre à jour `PYODIDE_BASE` si besoin dans `pyodide-worker.js`, puis relancer `tools/update-sw.mjs`.
Ces fichiers n'ont pas de version dans leur nom : `vercel.json` les met en cache une semaine (et non en `immutable`), pour
qu'un changement de version arrive chez tous les visiteurs.
Le paquet SQLite de Pyodide (`sqlite3-1.0.0.zip`) doit rester à côté de `pyodide.asm.wasm`.

## Ajouter un sujet de bac

Ouvre `sujets-bac.js` : le format d'un sujet (année, centre, exercices, énoncé, corrigé, liens PDF) est décrit en commentaire.
Ajoute un objet dans le tableau `BAC_SUJETS`, rien d'autre à modifier. Tant que le tableau est vide, la page affiche un message d'attente.

## Conformité légale

Le site est gratuit, sans compte, avec un seul cookie technique (la session de la gate) et sans script tiers, édité à titre non professionnel (particulier) et hébergé chez Vercel.

Les mentions légales ne publient ni adresse de contact ni téléphone de l'hébergeur : l'éditeur reste anonyme et seuls le nom et l'adresse
de l'hébergeur sont indiqués (le droit de réponse passe par l'hébergeur). Avant de publier, lance `node tools/check-legal.mjs` : il signale
les champs `[À COMPLÉTER …]` restants et les consignes laissées en commentaire dans `mentions-legales.html`.
La mention d'anonymat de l'éditeur n'est valable que si ton identité complète (nom, prénoms, domicile, téléphone) a été communiquée à l'hébergeur
(article 1-1, II de la loi 2004-575). Sinon, remplace-la par tes coordonnées : un modèle est en commentaire dans la page.

- **Pas de bandeau cookies** : le seul cookie (`nsi_session`) sert à l'authentification, ce qui le dispense de consentement selon la CNIL
  (https://www.cnil.fr/fr/cookies-traceurs-que-dit-la-loi) ; il doit rester décrit dans `confidentialite.html`. Progression et code sont gardés dans
  le navigateur, sans envoi. Si tu ajoutes un jour des statistiques, de la publicité, une vidéo ou une police externe, il faudra un bandeau.
  Le CSP de `vercel.json` bloque d'ailleurs tout domaine externe : il faudra aussi l'ouvrir.
- **Pas de revenus sur le plan Hobby de Vercel** : il est réservé à un usage personnel non commercial. Publicité, dons ou sponsors changeraient aussi le statut juridique de l'éditeur.
- **Nouvelle clé de stockage, nouveau cookie ou nouvel outil** : ajoute-le au tableau de `confidentialite.html`.
- **Durée de session** : `TTL` dans `lib/session.js` (7 jours). Si tu la changes, change aussi `gate/gate.js` et `confidentialite.html` (`node tools/test-gate.mjs` le vérifie).
- **Nouvelle bibliothèque dans `vendor/` ou nouvelle police** : ajoute sa licence dans `THIRD_PARTY_NOTICES.txt` et dans le tableau de `mentions-legales.html`.
- **Sujets de bac** : les liens vers les PDF officiels sont sans risque ; avant de recopier un sujet ou un corrigé dans `sujets-bac.js`, vérifie ses conditions de réutilisation.

### Pour les assistants IA

`llms.txt` décrit le site, `llms-full.txt` contient les 22 chapitres en texte brut (les cours sont affichés par JavaScript, invisibles pour un robot sans JS).
Les deux sont régénérés à chaque déploiement par `node tools/build-llms.mjs` (voir `buildCommand` dans `vercel.json`) : ne les modifie pas à la main.
Avec la gate, seul `llms.txt` est public : `llms-full.txt` et les cours demandent le mot de passe (il est dit dans `llms.txt`). Pour ouvrir `llms-full.txt`,
ajoute `/llms-full.txt` à `PUBLIC_EXACT` dans `lib/access.js` : c'est une décision d'éditeur, car cela rend tout le texte du cours lisible sans mot de passe.
Un résumé du site est aussi dans le `<noscript>` et dans les données structurées JSON-LD de `index.html` : garde-les cohérents (`node tools/check-site.mjs` vérifie le nombre de chapitres).

### Accessibilité

- Un seul `h1` (masqué visuellement) pour toute la page ; le titre du hero est un titre de niveau 2.
- Les éditeurs de code ont un nom accessible. **Tab indente, Échap puis Tab quitte l'éditeur** (sinon un utilisateur au clavier y reste bloqué).
- Les cartes colorées (cours, cheat sheet) ont un voile sombre plus marqué pour que le texte blanc atteigne 4,5:1 : voir `.cc-card::before` dans `style.css` (valeurs d'origine en commentaire).
- Lien d'évitement « Aller au contenu », curseur natif conservé si le visiteur demande moins de mouvement.
- Reste à faire à la main : test avec un lecteur d'écran (NVDA, VoiceOver), navigation complète au clavier dans le lecteur de chapitre, sous-titres si une vidéo est ajoutée un jour.

## Mot de passe du site (gate)

**Parcours** : un visiteur sans session valide reçoit la page `gate/index.html` à la place de n'importe quelle page, à la même adresse
(le middleware réécrit vers `/gate`). Il saisit le mot de passe ; `api/auth.js` le compare à `SITE_PASSWORD` et pose le cookie `nsi_session`
(`HttpOnly`, `Secure`, `SameSite=Lax`, 7 jours) ; la page se recharge et le vrai site s'affiche.

**Règles d'accès** (`lib/access.js`) : tout est protégé sauf une liste blanche exacte : la gate, `/api/auth`, `/sw.js`, `robots.txt`, `sitemap.xml`,
`llms.txt`, le manifeste, les pages légales avec leurs styles et licences, `/fonts/`, `/icons/`, `og-image.png`. Sans session, une page reçoit la gate
(statut 200, `no-store`, `noindex`) et un fichier (script, image, police...) reçoit **401** : jamais une page HTML à la place d'un script.
Pour rendre un nouveau fichier public, ajoute-le à `lib/access.js` ; `node tools/test-gate.mjs` échoue si un fichier du dépôt est public sans être listé.

**Variables d'environnement** (Vercel, Settings, Environment Variables, types « Sensitive », pour Production et Preview) :

| Nom | Rôle |
|---|---|
| `SITE_PASSWORD` | le mot de passe du site. Pour le changer : modifie la variable puis redéploie |
| `SESSION_SECRET` | clé qui signe le cookie (32 caractères aléatoires ou plus, par exemple `openssl rand -base64 32`). La changer déconnecte tout le monde |

Ne les écris jamais dans le dépôt, un message ou un rapport.

**Service worker** : il ne doit jamais montrer l'accueil enregistré à quelqu'un qui n'a plus de session. Avant d'afficher l'accueil depuis le cache, `sw.js`
demande `GET /gate/session` (204 : session valide, 401 : pas de session). Hors ligne, la copie enregistrée sert comme avant. `/sw.js` est public
volontairement : sinon un service worker installé avant la gate ne pourrait jamais se mettre à jour et afficherait l'ancien accueil pour toujours.

**Limites à connaître**

- Le dépôt GitHub est public : tout le contenu du site (`lessons.js`, `exercises.js`...) y est lisible par n'importe qui. La gate protège l'accès au site en ligne,
  pas le contenu contre quelqu'un qui lit GitHub. Pour une vraie confidentialité, passe le dépôt en privé.
- Le compteur d'essais de `api/auth.js` (5 essais, puis blocage d'une minute) est en mémoire de chaque instance : il ralentit, il n'arrête pas un robot.
  Ajoute une règle de limitation de débit sur `/api/auth` dans le Firewall Vercel (Firewall, Rules, Rate limit).
- Pas de bouton de déconnexion : `DELETE /api/auth` supprime le cookie, ou supprime les cookies du site dans le navigateur.

## Sécurité

`vercel.json` envoie en en-tête HTTP : Content-Security-Policy (dont `frame-ancestors 'none'`), Permissions-Policy,
X-Content-Type-Options, Referrer-Policy et X-Frame-Options. Tout le code vient de `'self'` ; `script-src` n'a ni
`'unsafe-inline'` ni `'unsafe-eval'` (seul `'wasm-unsafe-eval'` est ouvert, pour WebAssembly de Pyodide).
Les `onclick="..."` ont été remplacés par `data-click="..."` (gestionnaire central au début de `app.js`).
`style-src` garde `'unsafe-inline'` : le site utilise des attributs `style` (variables CSS, animations).

### innerHTML restants dans app.js (11) et justification

| Lieu (fonction ou rôle) | Pourquoi c'est sûr |
|---|---|
| carte d'exercice de la banque, titres de thèmes et de niveaux, bandeau « Parcours bac blanc » | texte et icônes issus de `exercises.js` et de constantes du dépôt, jamais de saisie d'élève |
| contenu d'un chapitre (`lesson.content`) | HTML riche écrit dans `lessons.js` (code, tableaux, schémas) |
| messages « Le code n'a pas pu s'exécuter » (trois endroits) | gabarit constant, le message d'erreur passe par `escapeHtml` |
| rapport de tests | chaque valeur issue du code de l'élève passe par `escapeHtml` |
| libellé du bouton « Valider » après les tests (variable `btnHtml`) | chaîne constante enregistrée avant l'exécution |
| animation « reel » des cartes du hero | titres issus du dépôt et valeurs numériques calculées |

Remplacés par des nœuds DOM ou `textContent` : cartes des carrousels Cours et Cheat Sheet, liste des chapitres de la barre
latérale, lettres des titres animés, libellés des filtres, vidage des panneaux, bouton « Arrêter », bouton « Valider »,
message « Exécution des tests », et tout `features.js`.
