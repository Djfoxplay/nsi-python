// Session signée (HMAC-SHA256) : le cookie contient "expiration.signature".
// Sans SESSION_SECRET, impossible de fabriquer un cookie valide, même en lisant ce code.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'nsi_session';
export const TTL = 60 * 60 * 24 * 7; // durée de la session : 7 jours (en secondes)

const sign = (exp) => createHmac('sha256', process.env.SESSION_SECRET).update(String(exp)).digest('hex');

export function createToken() {
  const exp = Math.floor(Date.now() / 1000) + TTL;
  return `${exp}.${sign(exp)}`;
}

export function verifyToken(token = '') {
  try {
    const [exp, mac] = token.split('.');
    if (!mac || !(Number(exp) > Date.now() / 1000)) return false; // expiré ou mal formé
    const a = Buffer.from(mac), b = Buffer.from(sign(exp));
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false; // SESSION_SECRET absent, etc. : on refuse (fail closed)
  }
}

export function getCookie(header = '', name = COOKIE) {
  const m = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : '';
}
