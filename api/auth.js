// POST /api/auth   { password }  -> pose le cookie de session si le mot de passe est bon
// DELETE /api/auth               -> déconnexion (supprime le cookie)
// Le mot de passe n'existe que dans la variable d'environnement SITE_PASSWORD (Vercel).
import { createHash, timingSafeEqual } from 'node:crypto';
import { COOKIE, TTL, createToken } from '../lib/session.js';

const hash = (s) => createHash('sha256').update(String(s)).digest(); // même longueur => comparaison à temps constant
const fails = new Map(); // ip -> { n, until } : frein en mémoire (complète, ne remplace pas, le Firewall Vercel)
const MAX = 5, LOCK_MS = 60_000;
const cookie = (v, age) => `${COOKIE}=${v}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', cookie('', 0));
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).end();

  const ip = String(req.headers['x-forwarded-for'] || 'ip').split(',')[0].trim();
  const now = Date.now();
  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > now) return res.status(429).json({ ok: false, retry: Math.ceil((f.until - now) / 1000) });

  const given = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : '';
  const expected = process.env.SITE_PASSWORD;
  const ok = Boolean(expected) && timingSafeEqual(hash(given), hash(expected));

  if (!ok) {
    await new Promise((r) => setTimeout(r, 700)); // ralentit le brute force
    f.n += 1;
    const left = MAX - f.n;
    if (left <= 0) { f.n = 0; f.until = now + LOCK_MS; }
    fails.set(ip, f);
    return res.status(401).json({ ok: false, left: Math.max(left, 0) });
  }

  fails.delete(ip);
  res.setHeader('Set-Cookie', cookie(createToken(), TTL));
  return res.status(200).json({ ok: true });
}
