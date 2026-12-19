// Session signée (HMAC-SHA256) : le cookie contient « expiration.signature ».
// Sans SESSION_SECRET, impossible de fabriquer un cookie valide, même en lisant ce code.
//
// Ce fichier utilise Web Crypto (crypto.subtle) et non node:crypto : le même code tourne à l'identique dans le
// middleware et dans la fonction api/auth.js, quel que soit le runtime choisi par Vercel (Node ou Edge).
// Le format du cookie est resté exactement le même qu'avant : les sessions déjà ouvertes restent valides.

export const COOKIE = 'nsi_session';
export const TTL = 60 * 60 * 24 * 7; // durée de la session : 7 jours (en secondes)

const encodeur = new TextEncoder();
const SIGNATURE = /^[0-9a-f]{64}$/; // HMAC-SHA256 en hexadécimal

const versHex = (octets) => Array.from(new Uint8Array(octets), (o) => o.toString(16).padStart(2, '0')).join('');
const depuisHex = (hex) => Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));

// Le secret reste dans la variable d'environnement : il n'est jamais copié ailleurs que le temps d'un appel.
function importerCle(usage) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET est absent des variables d’environnement');
  return crypto.subtle.importKey('raw', encodeur.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

// Crée un cookie valable TTL secondes. `maintenant` n'est modifié que par les tests.
export async function createToken(maintenant = Date.now()) {
  const exp = Math.floor(maintenant / 1000) + TTL;
  const signature = await crypto.subtle.sign('HMAC', await importerCle('sign'), encodeur.encode(String(exp)));
  return `${exp}.${versHex(signature)}`;
}

// true seulement si le cookie est bien formé, signé avec notre secret et pas expiré.
export async function verifyToken(token = '', maintenant = Date.now()) {
  try {
    const [exp, mac, ...reste] = String(token).split('.');
    if (reste.length || !/^\d{1,12}$/.test(exp || '') || !SIGNATURE.test(mac || '')) return false; // mal formé
    if (!(Number(exp) > maintenant / 1000)) return false;                                          // expiré
    // verify() compare les signatures à temps constant
    return await crypto.subtle.verify('HMAC', await importerCle('verify'), depuisHex(mac), encodeur.encode(exp));
  } catch {
    return false; // SESSION_SECRET absent, etc. : on refuse (fail closed)
  }
}

// Lit la valeur d'un cookie dans l'en-tête « Cookie ». Renvoie '' s'il est absent.
export function getCookie(entete = '', nom = COOKIE) {
  for (const morceau of String(entete).split(';')) {
    const i = morceau.indexOf('=');
    if (i > 0 && morceau.slice(0, i).trim() === nom) return morceau.slice(i + 1).trim();
  }
  return '';
}

// En-tête Set-Cookie. HttpOnly : illisible par JavaScript ; Secure : HTTPS uniquement ;
// SameSite=Lax : le cookie suit un lien externe (WhatsApp, e-mail) mais pas une requête d'un autre site.
export const cookieSession = (valeur, age) => `${COOKIE}=${valeur}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
