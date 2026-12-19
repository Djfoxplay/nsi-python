// Serveur local pour tester la gate SANS déployer : il exécute le VRAI middleware.js et le VRAI api/auth.js du dépôt,
// et sert les fichiers comme Vercel le fait (cleanUrls, en-têtes de vercel.json, 404.html).
//
//   npm run dev:gate                         puis ouvrir http://localhost:3000
//   node tests/gate-server.mjs --port 0      port libre, annoncé sur la sortie standard (utilisé par tests/e2e.py)
//
// Les mots de passe ci-dessous sont des mots de passe de TEST. Ce serveur ne lit jamais les variables du vrai site :
// pour en imposer d'autres, lance-le avec SITE_PASSWORD et SESSION_SECRET dans l'environnement.
// Ce n'est pas Vercel : il reproduit les règles utiles aux tests (ordre redirections, middleware, fonctions, fichiers),
// il ne remplace pas un essai final sur une prévisualisation Vercel.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (nom, defaut) => { const i = process.argv.indexOf('--' + nom); return i > 0 ? process.argv[i + 1] : defaut; };
const ROOT = resolve(arg('root', resolve(dirname(fileURLToPath(import.meta.url)), '..')));
const PORT = Number(arg('port', 3000));
const MODE_TEST = process.argv.includes('--hooks'); // points d'entrée /__test/... pour tests/e2e.py (jamais en usage normal)

process.env.SITE_PASSWORD ??= 'mot-de-passe-de-test';
process.env.SESSION_SECRET ??= 'secret-de-test-' + randomBytes(16).toString('hex');

const importer = (fichier) => import(pathToFileURL(join(ROOT, fichier)).href);
const { default: middleware } = await importer('middleware.js');
const { default: authHandler } = await importer('api/auth.js');

// --- en-têtes de vercel.json : un motif « /assets/(.*) » devient une expression régulière ---
const config = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
const echapper = (s) => s.replace(/[.+?^${}|[\]\\]/g, '\\$&');
const REGLES_ENTETES = (config.headers || []).map((r) => ({
  re: new RegExp('^' + r.source.split('(.*)').map(echapper).join('(.*)') + '$'),
  entetes: r.headers,
}));

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.zip': 'application/zip',
  '.webmanifest': 'application/manifest+json', '.data': 'application/octet-stream', '.py': 'text/x-python',
};

// Fichier correspondant à une adresse, comme avec cleanUrls : /a -> a.html, /gate -> gate/index.html
async function trouver(chemin) {
  const base = join(ROOT, chemin);
  if (base !== ROOT && !base.startsWith(ROOT + sep)) return null;
  const candidats = [base, base + '.html', join(base, 'index.html')];
  for (const c of candidats) {
    try { if ((await stat(c)).isFile()) return c; } catch { /* suivant */ }
  }
  return null;
}

// Fonction api/auth.js : ajoute à la requête et à la réponse Node les raccourcis que Vercel fournit (req.body, res.status().json())
async function lancerFonction(req, res) {
  const morceaux = [];
  for await (const m of req) morceaux.push(m);
  const brut = Buffer.concat(morceaux).toString('utf8');
  req.body = /json/.test(req.headers['content-type'] || '') ? (() => { try { return JSON.parse(brut); } catch { return {}; } })() : brut;
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (objet) => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(objet)); };
  await authHandler(req, res);
}

let swAncien = false; // tests : sert l'ancien sw.js (fichier donné par SW_ANCIEN) à la place du nouveau

const serveur = createServer(async (req, res) => {
  try {
    const origine = `http://${req.headers.host || 'localhost'}`;
    const url = new URL(req.url, origine);
    let chemin = url.pathname;

    if (MODE_TEST && chemin.startsWith('/__test/')) {
      if (chemin === '/__test/sw/ancien') swAncien = true;
      if (chemin === '/__test/sw/nouveau') swAncien = false;
      res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok');
    }

    // 1) redirections cleanUrls : /page.html -> /page, /index.html -> /
    if (config.cleanUrls && /\.html$/.test(chemin)) {
      const propre = chemin.replace(/index\.html$/, '').replace(/\.html$/, '') || '/';
      res.writeHead(308, { location: propre + url.search }); return res.end();
    }

    // 2) middleware (avant les fichiers et les fonctions)
    const entetesFinaux = {};
    const reponseMw = await middleware(new Request(origine + req.url, { method: req.method, headers: req.headers }));
    const reecrit = reponseMw.headers.get('x-middleware-rewrite');
    const suite = reponseMw.headers.get('x-middleware-next');
    reponseMw.headers.forEach((valeur, nom) => { if (!nom.startsWith('x-middleware-')) entetesFinaux[nom] = valeur; });

    const enTetesVercelJson = () => {
      for (const r of REGLES_ENTETES) if (r.re.test(url.pathname)) for (const h of r.entetes) entetesFinaux[h.key.toLowerCase()] ??= h.value;
    };

    if (!reecrit && !suite) { // le middleware a répondu lui-même (401, sonde 204/401...)
      enTetesVercelJson();
      res.writeHead(reponseMw.status, entetesFinaux);
      return res.end(req.method === 'HEAD' ? undefined : Buffer.from(await reponseMw.arrayBuffer()));
    }
    if (reecrit) chemin = new URL(reecrit).pathname;

    // 3) fonction
    if (chemin === '/api/auth' || chemin === '/api/auth.js') return await lancerFonction(req, res);

    // 4) fichiers statiques
    enTetesVercelJson();
    let fichier = await trouver(decodeURIComponent(chemin));
    if (swAncien && chemin === '/sw.js' && process.env.SW_ANCIEN) fichier = resolve(process.env.SW_ANCIEN);
    let statut = 200;
    if (!fichier) { fichier = join(ROOT, '404.html'); statut = 404; }
    const contenu = await readFile(fichier);
    entetesFinaux['content-type'] = entetesFinaux['content-type'] || TYPES[extname(fichier)] || 'application/octet-stream';
    entetesFinaux['cache-control'] ??= 'public, max-age=0, must-revalidate';
    res.writeHead(statut, entetesFinaux);
    res.end(req.method === 'HEAD' ? undefined : contenu);
  } catch (erreur) {
    console.error(erreur);
    res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Erreur du serveur de test');
  }
});

serveur.listen(PORT, '127.0.0.1', () => {
  const { port } = serveur.address();
  console.log('LISTENING ' + port);
  if (!MODE_TEST) {
    console.log(`Site avec la gate : http://localhost:${port}`);
    console.log(`Mot de passe de test : ${process.env.SITE_PASSWORD}   (variables SITE_PASSWORD et SESSION_SECRET de ton environnement si elles sont définies)`);
  }
});
