/* sw.js : mode hors ligne et installation de l'application.
   - Précache versionné : la page, les scripts, les styles, les polices, les bibliothèques et les images
     sont mis en cache à l'installation. Ensuite, tout est servi depuis le cache (cache d'abord).
   - Pyodide (environ 15 Mo) a son propre cache, qui ne change qu'avec sa version : une mise à jour du site
     ne le retélécharge pas.
   - Mise à jour propre : la nouvelle version s'installe en arrière-plan puis attend que l'élève accepte
     (pwa.js affiche « Mettre à jour » et envoie SKIP_WAITING). Les anciens caches sont supprimés à l'activation.
   VERSION, PRECACHE et PYODIDE sont réécrits à chaque déploiement par tools/update-sw.mjs. */
'use strict';

// @VERSION-START
const VERSION = 'a751cac261';
// @VERSION-END

// @PRECACHE-START
const PRECACHE = [
  "/app.js",
  "/assets/bg-code.3ba88008.webp",
  "/assets/bg-fond.8c57c99f.webp",
  "/assets/bg-glyphes.eae32858.webp",
  "/cheatsheets.js",
  "/confidentialite",
  "/exercises.js",
  "/features.js",
  "/fonts.css",
  "/fonts/bricolage-grotesque-latin-opsz.woff2",
  "/fonts/geist-latin-wght.woff2",
  "/fonts/geist-mono-latin-400.woff2",
  "/fonts/geist-mono-latin-500.woff2",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/",
  "/legal.css",
  "/lessons.js",
  "/manifest.webmanifest",
  "/mentions-legales",
  "/pwa.js",
  "/pyodide-worker.js",
  "/sql-lab.css",
  "/sql-lab.js",
  "/style.css",
  "/sujets-bac.js",
  "/vendor/codemirror/closebrackets.min.js",
  "/vendor/codemirror/codemirror.min.css",
  "/vendor/codemirror/codemirror.min.js",
  "/vendor/codemirror/matchbrackets.min.js",
  "/vendor/codemirror/python.min.js",
  "/vendor/codemirror/sql.min.js",
  "/vendor/gsap/ScrollTrigger.min.js",
  "/vendor/gsap/gsap.min.js",
  "/vendor/lenis/lenis.min.js"
];
// @PRECACHE-END

// @PYODIDE-START
const PYODIDE_CACHE = 'nsi-pyodide-6b66f355';
const PYODIDE_FILES = [
  "/vendor/pyodide/pyodide-lock.json",
  "/vendor/pyodide/pyodide.asm.js",
  "/vendor/pyodide/pyodide.asm.wasm",
  "/vendor/pyodide/pyodide.js",
  "/vendor/pyodide/python_stdlib.zip",
  "/vendor/pyodide/sqlite3-1.0.0.zip"
];
// @PYODIDE-END

const APP_CACHE = 'nsi-app-' + VERSION;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    // cache: 'reload' : on ignore le cache HTTP pour mettre en cache la vraie dernière version
    await app.addAll(PRECACHE.map(url => new Request(url, { cache: 'reload' })));
    // Pyodide : téléchargé seulement s'il manque. Si le réseau coupe en route, l'installation continue
    // et le fichier sera mis en cache à sa première utilisation.
    const pyodide = await caches.open(PYODIDE_CACHE);
    await Promise.all(PYODIDE_FILES.map(async url => {
      if (await pyodide.match(url)) return;
      try { await pyodide.add(new Request(url, { cache: 'reload' })); } catch (e) { /* repris plus tard */ }
    }));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const gardes = [APP_CACHE, PYODIDE_CACHE];
    const noms = await caches.keys();
    await Promise.all(noms.filter(n => n.indexOf('nsi-') === 0 && !gardes.includes(n)).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

// pwa.js envoie ce message quand l'élève accepte la mise à jour
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const requete = event.request;
  if (requete.method !== 'GET') return;
  const url = new URL(requete.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(repondre(requete, url));
});

async function repondre(requete, url) {
  const app = await caches.open(APP_CACHE);

  if (requete.mode === 'navigate') {
    // La page d'accueil vient du cache : elle reste cohérente avec les scripts de la même version
    if (url.pathname === '/' || url.pathname === '/index.html') return (await app.match('/')) || fetch(requete);
    // Autres adresses : le réseau décide (page 404 comprise). Hors ligne : la page précachée si elle existe
    // (mentions légales, confidentialité), sinon l'accueil.
    try { return await fetch(requete); }
    catch (e) { return (await app.match(url.pathname, { ignoreSearch: true })) || (await app.match('/')) || Response.error(); }
  }

  const pyodide = await caches.open(PYODIDE_CACHE);
  const enCache = (await app.match(requete, { ignoreSearch: true })) || (await pyodide.match(requete, { ignoreSearch: true }));
  if (enCache) return enCache;

  try {
    const reponse = await fetch(requete);
    if (reponse.ok && reponse.type === 'basic') {
      const cache = url.pathname.indexOf('/vendor/pyodide/') === 0 ? pyodide : app;
      cache.put(requete, reponse.clone());
    }
    return reponse;
  } catch (e) {
    return Response.error();
  }
}
