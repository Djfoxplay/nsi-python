// Contrôle d'un site DÉPLOYÉ (production ou prévisualisation Vercel) : la gate protège-t-elle bien, et les pages publiques
// restent-elles lisibles ? À lancer après chaque déploiement qui touche à la gate, au service worker ou à vercel.json.
//
//   node tools/check-live.mjs https://nsi-python.vercel.app
//   GATE_PASSWORD='le vrai mot de passe' node tools/check-live.mjs https://nsi-python.vercel.app     (teste aussi la connexion)
//   VERCEL_PROTECTION_BYPASS='secret' node tools/check-live.mjs https://ma-previsualisation.vercel.app (prévisualisation protégée par Vercel)
//
// Le mot de passe n'est jamais affiché. Sans GATE_PASSWORD, un seul essai de connexion raté est envoyé (le blocage ne commence qu'à 5).
// Aucun navigateur : seulement des requêtes HTTP. Code de sortie 1 s'il y a un échec.
const base = (process.argv[2] || '').replace(/\/$/, '');
if (!/^https?:\/\//.test(base)) { console.error('Usage : node tools/check-live.mjs https://adresse-du-site'); process.exit(2); }
const MDP = process.env.GATE_PASSWORD || '';
const entetesBase = process.env.VERCEL_PROTECTION_BYPASS ? { 'x-vercel-protection-bypass': process.env.VERCEL_PROTECTION_BYPASS } : {};

let ok = 0; const echecs = [];
const verifier = (condition, nom, detail = '') => {
  if (condition) { ok++; console.log('  OK     ' + nom); }
  else { echecs.push(nom); console.log('  ÉCHEC  ' + nom + (detail ? '\n         ' + detail : '')); }
};
const appeler = async (chemin, { methode = 'GET', cookie = '', corps, redirect = 'manual' } = {}) => {
  const r = await fetch(base + chemin, {
    method: methode, redirect,
    headers: { ...entetesBase, ...(cookie ? { cookie } : {}), ...(corps ? { 'content-type': 'application/json' } : {}) },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  const texte = (await r.text()).slice(0, 400000);
  return { statut: r.status, type: r.headers.get('content-type') || '', en: r.headers, texte };
};
const resume = (r) => `${r.statut} ${r.type}`;
// Point à surveiller sans être une panne : certains en-têtes dépendent de la façon dont Vercel fusionne les réponses du middleware
const avertir = (condition, nom, detail = '') => { if (condition) { ok++; console.log('  OK     ' + nom); } else console.log('  AVERT  ' + nom + (detail ? '  (' + detail + ')' : '')); };

console.log(`\nContrôle de ${base}\n`);

// Une prévisualisation protégée par Vercel Authentication répond par une page de connexion Vercel : inutile d'aller plus loin
const racine = await appeler('/');
if (racine.statut === 401 && /vercel/i.test(racine.texte + [...racine.en.keys()].join(' ')) && !/accès protégé/i.test(racine.texte)) {
  console.log('Ce déploiement est protégé par Vercel Authentication (page de connexion Vercel, pas la gate du site).');
  console.log('Utilise l\'adresse de production, ou fournis VERCEL_PROTECTION_BYPASS (Settings, Deployment Protection, Protection Bypass for Automation).');
  process.exit(2);
}

console.log('Sans mot de passe');
verifier(racine.statut === 200 && /accès protégé/i.test(racine.texte) && !/hero-title/.test(racine.texte), '« / » affiche la gate et non l\'accueil', resume(racine));
avertir((racine.en.get('cache-control') || '').includes('no-store'), 'la gate n\'est jamais mise en cache (en-tête no-store)', racine.en.get('cache-control') || 'absent');
avertir(racine.en.get('x-nsi-gate') === '1', 'la gate est repérable par le service worker (en-tête x-nsi-gate)', racine.en.get('x-nsi-gate') || 'absent');
verifier(/noindex/.test(racine.en.get('x-robots-tag') || '') || /name="robots" content="noindex/.test(racine.texte), 'la gate n\'est pas indexée');
for (const chemin of ['/inconnu', '/cours', '/?x=1']) {
  const r = await appeler(chemin);
  verifier(r.statut === 200 && /accès protégé/i.test(r.texte), `${chemin} affiche la gate`, resume(r));
}
{
  const r = await appeler('/index.html');
  const suit = r.statut >= 300 && r.statut < 400 ? await appeler(r.en.get('location') ? new URL(r.en.get('location'), base).pathname : '/') : r;
  verifier(/accès protégé/i.test(suit.texte), '/index.html mène à la gate', resume(r));
}
for (const chemin of ['/app.js', '/lessons.js', '/exercises.js', '/style.css', '/pwa.js', '/features.js', '/llms-full.txt', '/package.json', '/middleware.js', '/lib/session.js', '/vendor/pyodide/pyodide.asm.js']) {
  const r = await appeler(chemin);
  verifier(r.statut === 401 && r.type.startsWith('text/plain') && !/<html/i.test(r.texte), `${chemin} est refusé (401, texte)`, resume(r));
}
for (const chemin of ['/gate/..%2fvercel.json', '/gate/%2e%2e/vercel.json', '/gate%2f..%2fapp.js', '/robots.txt/../app.js']) {
  const r = await appeler(chemin);
  verifier(!(r.statut === 200 && /javascript|json/.test(r.type) && !/accès protégé/i.test(r.texte)), `${chemin} ne contourne pas la gate`, resume(r));
}
{
  const r = await appeler('/gate/session');
  verifier(r.statut === 401, 'la sonde /gate/session répond 401', resume(r));
}
const publics = [['/mentions-legales', 'text/html'], ['/confidentialite', 'text/html'], ['/legal.css', 'text/css'], ['/fonts.css', 'text/css'],
  ['/THIRD_PARTY_NOTICES.txt', 'text/plain'], ['/robots.txt', 'text/plain'], ['/sitemap.xml', 'xml'], ['/llms.txt', 'text/plain'],
  ['/manifest.webmanifest', 'json'], ['/sw.js', 'javascript'], ['/og-image.png', 'image/png'], ['/icons/icon-192.png', 'image/png'],
  ['/gate/gate.js', 'javascript'], ['/gate/gate.css', 'text/css']];
for (const [chemin, type] of publics) {
  const r = await appeler(chemin);
  verifier(r.statut === 200 && r.type.includes(type), `${chemin} reste public`, resume(r));
}
{
  const r = await appeler('/sw.js');
  verifier(r.texte.includes('/gate/session'), 'sw.js est la version qui vérifie la session (la correction est bien déployée)');
  const l = await appeler('/legal.css');
  verifier((r.en.get('cache-control') || '').includes('no-cache') || (r.en.get('cache-control') || '').includes('max-age=0'), 'sw.js n\'est pas gardé en cache par le navigateur', r.en.get('cache-control') || 'absent');
  verifier(l.type.startsWith('text/css'), 'les pages légales reçoivent leur feuille de style');
}
{
  const r = await appeler('/api/auth');
  verifier(r.statut === 405, 'GET /api/auth est refusé (405)', resume(r));
  if (!MDP) {
    const e = await appeler('/api/auth', { methode: 'POST', corps: { password: 'essai-de-controle-incorrect' } });
    verifier(e.statut === 401 && /"ok":false/.test(e.texte), 'un mauvais mot de passe est refusé (401)', resume(e));
    verifier(!e.en.get('set-cookie'), 'un mauvais mot de passe ne pose aucun cookie');
  }
}

if (MDP) {
  console.log('\nAvec le mot de passe (non affiché)');
  const c = await appeler('/api/auth', { methode: 'POST', corps: { password: MDP } });
  verifier(c.statut === 200 && /"ok":true/.test(c.texte), 'le mot de passe est accepté', resume(c));
  const pose = c.en.get('set-cookie') || '';
  verifier(/nsi_session=/.test(pose) && /HttpOnly/i.test(pose) && /Secure/i.test(pose) && /SameSite=Lax/i.test(pose) && /Max-Age=604800/.test(pose), 'le cookie est HttpOnly, Secure, SameSite=Lax, 7 jours');
  const cookie = pose.split(';')[0];
  if (cookie.startsWith('nsi_session=')) {
    const accueil = await appeler('/', { cookie });
    verifier(accueil.statut === 200 && /hero-title/.test(accueil.texte) && !/accès protégé/i.test(accueil.texte), 'avec le cookie, « / » affiche le site', resume(accueil));
    const js = await appeler('/app.js', { cookie });
    verifier(js.statut === 200 && /javascript/.test(js.type), 'avec le cookie, les fichiers sont servis', resume(js));
    verifier((await appeler('/gate/session', { cookie })).statut === 204, 'avec le cookie, la sonde répond 204');
    const faux = await appeler('/', { cookie: cookie.slice(0, -2) + (cookie.endsWith('ab') ? 'cd' : 'ab') });
    verifier(/accès protégé/i.test(faux.texte), 'un cookie modifié est refusé (la gate revient)');
    const sortie = await appeler('/api/auth', { methode: 'DELETE', cookie });
    verifier(sortie.statut === 204 && /Max-Age=0/.test(sortie.en.get('set-cookie') || ''), 'la déconnexion supprime le cookie', resume(sortie));
  }
} else {
  console.log('\n(GATE_PASSWORD absent : la connexion n\'est pas testée.)');
}

console.log(`\nRésultat : ${ok} OK, ${echecs.length} échec(s)`);
if (echecs.length) { console.log('\nÀ corriger :'); for (const e of echecs) console.log('  - ' + e); process.exit(1); }
