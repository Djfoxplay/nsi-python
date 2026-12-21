/* sw.js : mode hors ligne et installation de l'application.
   - Précache versionné : la page, les scripts, les styles, les polices, les bibliothèques et les images
     sont mis en cache à l'installation. Ensuite, tout est servi depuis le cache (cache d'abord).
   - Pyodide (environ 15 Mo) a son propre cache, qui ne change qu'avec sa version : une mise à jour du site
     ne le retélécharge pas.
   - Mise à jour propre : la nouvelle version s'installe en arrière-plan puis attend que l'élève accepte
     (pwa.js affiche « Mettre à jour » et envoie SKIP_WAITING). Les anciens caches sont supprimés à l'activation.
   - Mot de passe (gate) : le service worker ne doit jamais contourner la gate. L'accueil enregistré n'est affiché
     qu'après avoir demandé au serveur si la session est valide (GET /gate/session : 204 oui, 401 non). Hors ligne,
     ou si le serveur ne répond pas, la copie enregistrée sert comme avant (le contenu est déjà sur l'appareil).
   VERSION, PRECACHE et PYODIDE sont réécrits à chaque déploiement par tools/update-sw.mjs. */
'use strict';

// @VERSION-START
const VERSION = 'ff1a0dcd37';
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
const SONDE = '/gate/session'; // répond 204 (session valide) ou 401 (pas de session) : voir middleware.js

// 'ouverte' : le serveur confirme la session. 'verrouillee' : le serveur la refuse (gate à afficher).
// 'inconnue' : hors ligne, serveur lent ou en panne : on ne peut pas savoir, on garde le comportement hors ligne.
async function etatSession() {
  const arret = new AbortController();
  const minuteur = setTimeout(() => arret.abort(), 2500);
  try {
    const reponse = await fetch(SONDE, { cache: 'no-store', credentials: 'same-origin', signal: arret.signal });
    return reponse.status === 401 ? 'verrouillee' : reponse.status === 204 ? 'ouverte' : 'inconnue';
  } catch (e) {
    return 'inconnue';
  } finally {
    clearTimeout(minuteur);
  }
}

// Télécharge la liste PRECACHE et la range dans le cache. Tout ou rien : une seule réponse refusée annule l'ensemble.
// On refuse aussi une page HTML là où un script, un style ou une image est attendu (c'est ce que renverrait la gate
// si la session avait expiré) et la gate elle-même à la place de l'accueil : jamais de mauvais fichier en cache.
let precacheEnCours = null;
function precacher(app) {
  if (!precacheEnCours) {
    precacheEnCours = Promise.all(PRECACHE.map(async chemin => {
      // cache: 'reload' : on ignore le cache HTTP pour mettre en cache la vraie dernière version
      const reponse = await fetch(new Request(chemin, { cache: 'reload' }));
      const type = reponse.headers.get('content-type') || '';
      const estUnePage = !/\.[a-z0-9]+$/i.test(chemin); // « / », « /confidentialite » : du HTML est attendu
      if (!reponse.ok || reponse.headers.has('x-nsi-gate') || (!estUnePage && type.indexOf('text/html') === 0)) {
        throw new Error('Précache refusé pour ' + chemin + ' : ' + reponse.status + ' ' + type);
      }
      await app.put(chemin, reponse);
    })).finally(() => { precacheEnCours = null; });
  }
  return precacheEnCours;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    // Sans session valide (visiteur de l'ancienne version, cookie expiré), le serveur refuserait tous les fichiers.
    // On installe quand même : cette version pourra prendre la main et montrer la gate. Le précache se fera à la
    // première ouverture avec une session (voir repondre).
    if ((await etatSession()) === 'verrouillee') return;
    await precacher(app);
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
  // La gate, la vérification de session et l'authentification ne passent jamais par le cache
  if (url.pathname === '/gate' || url.pathname.indexOf('/gate/') === 0 || url.pathname.indexOf('/api/') === 0) return;
  event.respondWith(repondre(event, requete, url));
});

async function repondre(event, requete, url) {
  const app = await caches.open(APP_CACHE);

  if (requete.mode === 'navigate') {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      // Pas de session valide : jamais la copie enregistrée, c'est le serveur qui répond (il renvoie la gate)
      const session = await etatSession();
      if (session === 'verrouillee') {
        try { return await fetch(requete); } catch (e) { return Response.error(); }
      }
      // Session valide ou impossible à vérifier : l'accueil vient du cache, cohérent avec les scripts de la même version
      const copie = await app.match('/');
      if (copie) return copie;
      // Pas de copie (installation faite sans session) : le réseau répond, et on complète le précache en arrière-plan
      if (session === 'ouverte') event.waitUntil(precacher(app).catch(() => { /* retenté à la prochaine ouverture */ }));
      return fetch(requete);
    }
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
    // On ne garde jamais une page HTML à la place d'un fichier (gate renvoyée par erreur, par exemple)
    const type = reponse.headers.get('content-type') || '';
    const htmlInattendu = type.indexOf('text/html') === 0 && requete.destination !== 'document' && requete.destination !== 'iframe';
    if (reponse.ok && reponse.type === 'basic' && !htmlInattendu) {
      const cache = url.pathname.indexOf('/vendor/pyodide/') === 0 ? pyodide : app;
      cache.put(requete, reponse.clone());
    }
    return reponse;
  } catch (e) {
    return Response.error();
  }
}
