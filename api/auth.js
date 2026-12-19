// POST /api/auth   { password }  -> pose le cookie de session si le mot de passe est bon
// DELETE /api/auth               -> déconnexion (supprime le cookie)
// Le mot de passe n'existe que dans la variable d'environnement SITE_PASSWORD (Vercel) ;
// le secret qui signe le cookie, dans SESSION_SECRET.
import { createHash, timingSafeEqual } from 'node:crypto';
import { TTL, cookieSession, createToken } from '../lib/session.js';

const hash = (s) => createHash('sha256').update(String(s)).digest(); // même longueur => comparaison à temps constant

// Frein anti force brute, gardé en mémoire de l'instance du serveur (jamais écrit sur disque).
// Il complète le Firewall Vercel, il ne le remplace pas : chaque instance a son propre compteur.
// MAX échecs en FENETRE_MS => blocage de LOCK_MS. Une entrée sans activité depuis FENETRE_MS est oubliée.
const echecs = new Map(); // ip -> { n, debut, jusqua }
const MAX = 5, LOCK_MS = 60_000, FENETRE_MS = 10 * 60_000, DELAI_MS = 700;

function oublierLesVieux(maintenant) {
  for (const [ip, f] of echecs) if (f.jusqua <= maintenant && maintenant - f.debut > FENETRE_MS) echecs.delete(ip);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', cookieSession('', 0));
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, DELETE');
    return res.status(405).end();
  }

  // Configuration incomplète : on le dit clairement (503) au lieu de répondre « mot de passe incorrect »
  const attendu = process.env.SITE_PASSWORD;
  if (!attendu || !process.env.SESSION_SECRET) {
    console.error('Gate : SITE_PASSWORD ou SESSION_SECRET manque dans les variables d’environnement du projet Vercel.');
    return res.status(503).json({ ok: false, error: 'config' });
  }

  // Sur Vercel, x-forwarded-for est posé par la plateforme (le visiteur ne peut pas le choisir)
  const ip = String(req.headers['x-forwarded-for'] || 'ip').split(',')[0].trim();
  const maintenant = Date.now();
  oublierLesVieux(maintenant);
  const f = echecs.get(ip) || { n: 0, debut: maintenant, jusqua: 0 };
  if (f.jusqua > maintenant) return res.status(429).json({ ok: false, retry: Math.ceil((f.jusqua - maintenant) / 1000) });

  const donne = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : '';
  const ok = timingSafeEqual(hash(donne), hash(attendu));

  if (!ok) {
    await new Promise((r) => setTimeout(r, DELAI_MS)); // ralentit le brute force
    f.n += 1;
    const reste = MAX - f.n;
    if (reste <= 0) { f.n = 0; f.jusqua = maintenant + LOCK_MS; }
    echecs.set(ip, f);
    return res.status(401).json({ ok: false, left: Math.max(reste, 0) });
  }

  echecs.delete(ip);
  try {
    res.setHeader('Set-Cookie', cookieSession(await createToken(), TTL));
  } catch (erreur) {
    console.error('Gate : impossible de créer la session.', erreur.message);
    return res.status(503).json({ ok: false, error: 'config' });
  }
  return res.status(200).json({ ok: true });
}
