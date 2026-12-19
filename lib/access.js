// Règles d'accès du site : quelles adresses sont publiques, quelle réponse donner sans session.
//
// PRINCIPE : tout ce qui n'est pas listé ici est protégé. Un fichier ajouté plus tard au dépôt reste donc
// verrouillé tant qu'on ne l'ajoute pas volontairement à la liste. Aucune règle « commence par » : on compare
// l'adresse exacte, sinon /gate-secret ou /api/authx passeraient aussi.

// Adresses exactes toujours publiques
export const PUBLIC_EXACT = new Set([
  '/gate',                                      // la page gate (cible de la réécriture)
  '/api/auth',                                  // POST : saisie du mot de passe
  '/sw.js',                                     // sinon un ancien service worker ne peut jamais se mettre à jour
  '/robots.txt', '/sitemap.xml', '/llms.txt', '/manifest.webmanifest', '/favicon.ico',
  '/mentions-legales', '/mentions-legales.html', // pages légales : lisibles sans mot de passe
  '/confidentialite', '/confidentialite.html',
  '/THIRD_PARTY_NOTICES.txt',                   // licences, liées depuis les pages légales
  '/legal.css', '/fonts.css',                   // feuilles de style des pages légales et de la gate
  '/og-image.png',                              // image d'aperçu quand on partage le lien
]);

// Dossiers publics : fichiers de la gate, polices et icônes (aucun contenu de cours)
export const PUBLIC_PREFIXES = ['/gate/', '/fonts/', '/icons/'];

// Adresse que la gate interroge pour savoir si la session est valide (réponse 204 ou 401, voir middleware.js)
export const SONDE = '/gate/session';

// Fichiers de ressources : sans session, on répond 401 (jamais la page gate, qui serait prise pour un script ou une image)
const RESSOURCE = /\.(?:m?js|css|map|json|webmanifest|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|wasm|zip|data|txt|xml|py|sqlite3?|db)$/i;

// Décode l'adresse et écarte les écritures ambiguës (.., \, //, %2f caché) : null = on ne fait confiance à rien.
export function normaliser(brut) {
  let chemin;
  try { chemin = decodeURIComponent(String(brut)); } catch { return null; }
  if (/[\\\0]|\/\/|(^|\/)\.\.?(\/|$)/.test(chemin) || !chemin.startsWith('/')) return null;
  return chemin.length > 1 && chemin.endsWith('/') ? chemin.slice(0, -1) : chemin; // « /gate/ » = « /gate »
}

// 'public'    : accessible à tous
// 'sonde'     : question « ma session est-elle valide ? » (réponse construite par le middleware)
// 'page'      : protégé ; sans session, le visiteur reçoit la page gate
// 'ressource' : protégé ; sans session, le visiteur reçoit 401
export function classer(pathname) {
  const chemin = normaliser(pathname);
  if (chemin === null) return RESSOURCE.test(String(pathname)) ? 'ressource' : 'page';
  if (chemin === SONDE) return 'sonde';
  if (PUBLIC_EXACT.has(chemin) || PUBLIC_PREFIXES.some((p) => chemin.startsWith(p))) return 'public';
  return RESSOURCE.test(chemin) ? 'ressource' : 'page';
}
