# NSI Python : révisions Terminale

Site statique (aucune dépendance à installer) hébergé sur Vercel : https://revise-python.vercel.app/

## Structure du projet

```
index.html             page unique : accueil, cours, exercices, cheat sheet, console, épreuves, progression
404.html, 404.css      page d'erreur personnalisée
style.css, fonts.css   styles du site et polices auto-hébergées
app.js                 navigation, carrousels, exercices, console Python
features.js            progression, mode épreuve chronométré, sujets de bac
pyodide-worker.js      Python (Pyodide) exécuté dans un Web Worker
pwa.js, sw.js          enregistrement du service worker et mode hors ligne
lessons.js             contenu des 22 chapitres
exercises.js           banque d'exercices
cheatsheets.js         fiches de la cheat sheet (données)
sujets-bac.js          sujets de bac corrigés (données)
manifest.webmanifest   application installable
robots.txt, sitemap.xml, og-image.png
vercel.json            en-têtes de sécurité, cache, commande de build
assets/                images de fond
icons/                 icônes de l'application (192, 512, maskable, iPhone)
fonts/                 polices .woff2
vendor/                bibliothèques auto-hébergées : pyodide/ codemirror/ gsap/ lenis/
tools/                 update-sw.mjs, generate-icons.py, generate-og-image.py
```

## Tester en local

Les Web Workers et le service worker ne fonctionnent pas quand la page est ouverte par double-clic (`file://`).
Utilise un petit serveur : `npx serve .`, `python3 -m http.server`, Live Server de VS Code ou `vercel dev`.
Pour vérifier le mode hors ligne : DevTools > Application > Service Workers, puis cocher « Offline » et recharger.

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
Le paquet SQLite de Pyodide (`sqlite3-1.0.0.zip`) doit rester à côté de `pyodide.asm.wasm`.

## Ajouter un sujet de bac

Ouvre `sujets-bac.js` : le format d'un sujet (année, centre, exercices, énoncé, corrigé, liens PDF) est décrit en commentaire.
Ajoute un objet dans le tableau `BAC_SUJETS`, rien d'autre à modifier. Tant que le tableau est vide, la page affiche un message d'attente.

## Sécurité

`vercel.json` envoie en en-tête HTTP : Content-Security-Policy (dont `frame-ancestors 'none'`), Permissions-Policy,
X-Content-Type-Options, Referrer-Policy et X-Frame-Options. Tout le code vient de `'self'` ; `script-src` n'a ni
`'unsafe-inline'` ni `'unsafe-eval'` (seul `'wasm-unsafe-eval'` est ouvert, pour WebAssembly de Pyodide).
Les `onclick="..."` ont été remplacés par `data-click="..."` (gestionnaire central au début de `app.js`).
`style-src` garde `'unsafe-inline'` : le site utilise des attributs `style` (variables CSS, animations).

### innerHTML restants dans app.js (14) et justification

| Lieu (fonction ou rôle) | Pourquoi c'est sûr |
|---|---|
| carte d'exercice de la banque, titres de thèmes et de niveaux, bandeau « Parcours bac blanc » | texte et icônes issus de `exercises.js` et de constantes du dépôt, jamais de saisie d'élève |
| cartes de chapitres (accueil et cours) | `CHAPTERS` : données du dépôt, avec `<code>` et icônes |
| contenu d'un chapitre (`lesson.content`, deux endroits) | HTML riche écrit dans `lessons.js` (code, tableaux, schémas) |
| messages « Le code n'a pas pu s'exécuter » (trois endroits) | gabarit constant, le message d'erreur passe par `escapeHtml` |
| rapport de tests | chaque valeur issue du code de l'élève passe par `escapeHtml` |
| libellé du bouton « Valider » après les tests (variable `btnHtml`) | chaîne constante enregistrée avant l'exécution |
| animation « reel » des cartes du hero | titres issus du dépôt et valeurs numériques calculées |

Remplacés par des nœuds DOM ou `textContent` : cartes des carrousels Cours et Cheat Sheet, liste des chapitres de la barre
latérale, lettres des titres animés, libellés des filtres, vidage des panneaux, bouton « Arrêter », bouton « Valider »,
message « Exécution des tests », et tout `features.js`.
