// Routing Middleware Vercel : s'exécute AVANT le cache et les fichiers statiques.
// Sans cookie de session valide, rien du site n'est envoyé : le visiteur reçoit la page gate (même URL)
// pour une page, et un refus 401 pour un fichier (script, image, police...).
// Les règles (quoi est public) sont dans lib/access.js ; la signature du cookie dans lib/session.js.
import { next, rewrite } from '@vercel/functions';
import { classer } from './lib/access.js';
import { getCookie, verifyToken } from './lib/session.js';

// En-têtes des réponses « verrouillé » : jamais mises en cache, jamais indexées.
// x-nsi-gate permet au service worker de reconnaître la gate sans lire le contenu de la page.
const VERROUILLE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };

export default async function middleware(request) {
  const { pathname } = new URL(request.url);
  const classe = classer(pathname);
  if (classe === 'public') return next();

  const valide = await verifyToken(getCookie(request.headers.get('cookie') || ''));

  // Le service worker demande « ma session est-elle encore valide ? » avant d'afficher l'accueil enregistré
  if (classe === 'sonde') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: VERROUILLE });
    return new Response(null, { status: valide ? 204 : 401, headers: VERROUILLE });
  }

  if (valide) return next();

  if (classe === 'ressource') {
    return new Response('Accès protégé : ouvre le site pour saisir le mot de passe.', {
      status: 401,
      headers: { ...VERROUILLE, 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  // Page : « /gate » sans .html, car cleanUrls est activé dans vercel.json
  return rewrite(new URL('/gate', request.url), { headers: { ...VERROUILLE, 'x-nsi-gate': '1' } });
}
