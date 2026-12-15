# NSI Python : révisions Terminale

Site statique (aucune dépendance à installer) hébergé sur Vercel : https://nsi-python.vercel.app/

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
robots.txt, sitemap.xml, og-image.png
mentions-legales.html, confidentialite.html, legal.css   pages légales (voir « Conformité légale » plus bas)
THIRD_PARTY_NOTICES.txt  licences des bibliothèques et polices embarquées
llms.txt, llms-full.txt  description du site et cours en texte brut pour les assistants IA (générés)
vercel.json            en-têtes de sécurité, cache, commande de build
assets/                images de fond
icons/                 icônes de l'application (192, 512, maskable, iPhone)
fonts/                 polices .woff2
vendor/                bibliothèques auto-hébergées : pyodide/ codemirror/ gsap/ lenis/
tools/                 update-sw.mjs, build-llms.mjs, check-legal.mjs, check-site.mjs, test-sql-lab.mjs, generate-icons.py, generate-og-image.py
tests/                 e2e.py (tests de bout en bout dans un vrai navigateur)
```

## Tester en local

Les Web Workers et le service worker ne fonctionnent pas quand la page est ouverte par double-clic (`file://`).
Utilise un petit serveur : `npx serve .`, `python3 -m http.server`, Live Server de VS Code ou `vercel dev`.
Pour vérifier le mode hors ligne : DevTools > Application > Service Workers, puis cocher « Offline » et recharger.

## Vérifier le site avant un déploiement

- `node tools/check-site.mjs` (aucune dépendance, quelques secondes) : syntaxe JS, ressources et liens, précache du
  service worker, domaine unique (y compris pages légales et licences), fonctions appelées par les boutons, icônes, cours
  (contenu de chaque chapitre, nombre de chapitres écrit dans les pages) et exercices (ids, niveaux, nom de fonction donné
  à l'élève, arrondi précisé pour les réponses décimales). Code de sortie 1 s'il y a un échec.
- `node tools/test-sql-lab.mjs` (aucune dépendance, une dizaine de secondes) : exécute le moteur du bac à sable SQL dans le
  vrai Pyodide de `vendor/` : enregistrement et relecture d'une base, erreurs, tout ou rien, clés étrangères, limites de taille
  et de durée, import d'un fichier. À relancer après toute modification du code Python de `pyodide-worker.js`.
- `python tests/e2e.py` (une fois : `pip install playwright` puis `playwright install chromium`) : lance le site dans un
  vrai Chromium avec les en-têtes de `vercel.json` (donc la vraie CSP) et teste le chargement, la console Python
  (erreurs, `input()`, bouton Arrêter, délai de 10 s), les 159 solutions de référence de la banque d'exercices, la sauvegarde après rechargement,
  le mode hors ligne, la mise à jour de la PWA, le clavier et le mobile. On peut cibler des groupes :
  `python tests/e2e.py console pwa` (groupes : chargement, console, exercices, persistance, pwa, acces, sql).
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

Le site est gratuit, sans compte, sans cookie ni script tiers, édité à titre non professionnel (particulier) et hébergé chez Vercel.

Les mentions légales ne publient ni adresse de contact ni téléphone de l'hébergeur : l'éditeur reste anonyme et seuls le nom et l'adresse
de l'hébergeur sont indiqués (le droit de réponse passe par l'hébergeur). Avant de publier, lance `node tools/check-legal.mjs` : il signale
les champs `[À COMPLÉTER …]` restants et les consignes laissées en commentaire dans `mentions-legales.html`.
La mention d'anonymat de l'éditeur n'est valable que si ton identité complète (nom, prénoms, domicile, téléphone) a été communiquée à l'hébergeur
(article 1-1, II de la loi 2004-575). Sinon, remplace-la par tes coordonnées : un modèle est en commentaire dans la page.

- **Pas de bandeau cookies** : le site n'a aucun traceur soumis à consentement (progression et code sont gardés dans le navigateur, sans envoi).
  Si tu ajoutes un jour des statistiques, de la publicité, une vidéo ou une police externe, il faudra un bandeau et mettre à jour `confidentialite.html`.
  Le CSP de `vercel.json` bloque d'ailleurs tout domaine externe : il faudra aussi l'ouvrir.
- **Pas de revenus sur le plan Hobby de Vercel** : il est réservé à un usage personnel non commercial. Publicité, dons ou sponsors changeraient aussi le statut juridique de l'éditeur.
- **Nouvelle clé de stockage ou nouvel outil** : ajoute-le au tableau de `confidentialite.html`.
- **Nouvelle bibliothèque dans `vendor/` ou nouvelle police** : ajoute sa licence dans `THIRD_PARTY_NOTICES.txt` et dans le tableau de `mentions-legales.html`.
- **Sujets de bac** : les liens vers les PDF officiels sont sans risque ; avant de recopier un sujet ou un corrigé dans `sujets-bac.js`, vérifie ses conditions de réutilisation.

### Pour les assistants IA

`llms.txt` décrit le site, `llms-full.txt` contient les 22 chapitres en texte brut (les cours sont affichés par JavaScript, invisibles pour un robot sans JS).
Les deux sont régénérés à chaque déploiement par `node tools/build-llms.mjs` (voir `buildCommand` dans `vercel.json`) : ne les modifie pas à la main.
Un résumé du site est aussi dans le `<noscript>` et dans les données structurées JSON-LD de `index.html` : garde-les cohérents (`node tools/check-site.mjs` vérifie le nombre de chapitres).

### Accessibilité

- Un seul `h1` (masqué visuellement) pour toute la page ; le titre du hero est un titre de niveau 2.
- Les éditeurs de code ont un nom accessible. **Tab indente, Échap puis Tab quitte l'éditeur** (sinon un utilisateur au clavier y reste bloqué).
- Les cartes colorées (cours, cheat sheet) ont un voile sombre plus marqué pour que le texte blanc atteigne 4,5:1 : voir `.cc-card::before` dans `style.css` (valeurs d'origine en commentaire).
- Lien d'évitement « Aller au contenu », curseur natif conservé si le visiteur demande moins de mouvement.
- Reste à faire à la main : test avec un lecteur d'écran (NVDA, VoiceOver), navigation complète au clavier dans le lecteur de chapitre, sous-titres si une vidéo est ajoutée un jour.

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
