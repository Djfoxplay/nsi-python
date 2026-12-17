// Routing Middleware Vercel : s'exécute AVANT les fichiers statiques.
// Sans cookie de session valide, le visiteur reçoit la page gate (même URL) :
// le contenu du site n'est jamais envoyé au navigateur tant que le mot de passe n'est pas validé.
import { next, rewrite } from '@vercel/functions';
import { getCookie, verifyToken } from './lib/session.js';

// Chemins toujours publics (à adapter : mentions légales, confidentialité, accessibilité, etc.)
const PUBLIC = ['/gate/', '/api/auth', '/robots.txt', '/sitemap.xml', '/llms.txt', '/manifest.webmanifest', '/favicon.ico','/mentions-legales','/confidentialite'];

export default function middleware(request) {
  const { pathname } = new URL(request.url);
  if (PUBLIC.some((p) => pathname.startsWith(p))) return next();
  if (verifyToken(getCookie(request.headers.get('cookie') || ''))) return next();
  return rewrite(new URL('/gate/index.html', request.url));
}
