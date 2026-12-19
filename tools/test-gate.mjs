// Tests de la gate (mot de passe) : session, règles d'accès, middleware, API d'authentification, cohérence des textes.
// Aucun navigateur ni service Vercel : le vrai code du dépôt est appelé directement avec des requêtes fabriquées.
//   npm install        (une fois : installe @vercel/functions, utilisé par middleware.js)
//   node tools/test-gate.mjs
// Les secrets utilisés ici sont des valeurs de TEST. Code de sortie 1 s'il y a un échec.
import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (f) => readFileSync(join(racine, f), 'utf8');
process.env.SESSION_SECRET = 'secret-de-test-local-non-reel';
process.env.SITE_PASSWORD = 'mot-de-passe-de-test';

const { COOKIE, TTL, cookieSession, createToken, getCookie, verifyToken } = await import('../lib/session.js');
const { PUBLIC_EXACT, PUBLIC_PREFIXES, SONDE, classer, normaliser } = await import('../lib/access.js');
const { default: middleware } = await import('../middleware.js');
const { default: authHandler } = await import('../api/auth.js');

// ---------------------------------------------------------------- mini cadre de test
let ok = 0; const echecs = [];
function verifier(condition, nom, detail = '') {
  if (condition) { ok++; return; }
  echecs.push(nom + (detail ? '  -> ' + detail : ''));
  console.log('  ÉCHEC  ' + nom + (detail ? '\n         ' + detail : ''));
}
const egal = (obtenu, attendu, nom) => verifier(Object.is(obtenu, attendu) || JSON.stringify(obtenu) === JSON.stringify(attendu), nom, `obtenu ${JSON.stringify(obtenu)}, attendu ${JSON.stringify(attendu)}`);
const groupe = (titre) => console.log('\n== ' + titre + ' ==');

// ================================================================ 1. session
groupe('Session : cookie signé');
const jeton = await createToken();
verifier(await verifyToken(jeton), 'un cookie neuf est valide');
verifier(!(await verifyToken(jeton, Date.now() + (TTL + 5) * 1000)), 'le cookie expire après TTL');
verifier(await verifyToken(jeton, Date.now() + (TTL - 5) * 1000), 'le cookie est encore valide juste avant TTL');
const [exp, sig] = jeton.split('.');
verifier(!(await verifyToken(`${exp}.${sig.replace(/.$/, sig.endsWith('a') ? 'b' : 'a')}`)), 'une signature modifiée est refusée');
verifier(!(await verifyToken(`${Number(exp) + 1}.${sig}`)), 'une expiration modifiée est refusée (rallonger la session est impossible)');
for (const mauvais of ['', 'abc', '123.', '.abc', 'a.b', `${exp}.${sig}.x`, `${exp}.${sig.toUpperCase()}`, `${exp}.${sig.slice(2)}`, undefined, null]) {
  verifier(!(await verifyToken(mauvais)), 'refusé : cookie mal formé ' + JSON.stringify(mauvais));
}
// Compatibilité : les sessions ouvertes avant cette version (calculées avec node:crypto) restent valides
const expAncien = Math.floor(Date.now() / 1000) + 3600;
const ancien = `${expAncien}.${createHmac('sha256', process.env.SESSION_SECRET).update(String(expAncien)).digest('hex')}`;
verifier(await verifyToken(ancien), 'un cookie créé par l\'ancienne version (node:crypto) est accepté');
verifier(sig === createHmac('sha256', process.env.SESSION_SECRET).update(exp).digest('hex'), 'le nouveau cookie est identique à celui de l\'ancienne version');
{ // un autre secret ne valide pas le cookie
  const vrai = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'un-autre-secret';
  verifier(!(await verifyToken(jeton)), 'un cookie signé avec un autre secret est refusé');
  delete process.env.SESSION_SECRET;
  verifier(!(await verifyToken(jeton)), 'sans SESSION_SECRET, tout est refusé (fail closed)');
  let leve = false; try { await createToken(); } catch { leve = true; }
  verifier(leve, 'sans SESSION_SECRET, createToken refuse de fabriquer un cookie');
  process.env.SESSION_SECRET = vrai;
}
egal(getCookie('a=1; nsi_session=XYZ; b=2'), 'XYZ', 'getCookie lit le bon cookie');
egal(getCookie('xnsi_session=NON; nsi_session_bis=NON'), '', 'getCookie ne confond pas les noms proches');
egal(getCookie(''), '', 'getCookie sans cookie');
egal(getCookie('nsi_session=A; nsi_session=B'), 'A', 'getCookie : le premier gagne');
{
  const c = cookieSession('v', TTL);
  verifier(/; HttpOnly/.test(c) && /; Secure/.test(c) && /; SameSite=Lax/.test(c) && /; Path=\//.test(c) && c.includes(`Max-Age=${TTL}`), 'le cookie est HttpOnly, Secure, SameSite=Lax, Path=/, durée TTL', c);
}

// ================================================================ 2. règles d'accès
groupe('Règles d\'accès (lib/access.js)');
const attendu = {
  '/': 'page', '/index.html': 'page', '/cours': 'page', '/inconnu': 'page', '/GATE': 'page', '/Gate/gate.js': 'ressource',
  '/app.js': 'ressource', '/lessons.js': 'ressource', '/style.css': 'ressource', '/vendor/pyodide/pyodide.asm.wasm': 'ressource',
  '/assets/fond.jpg': 'ressource', '/llms-full.txt': 'ressource', '/pwa.js': 'ressource', '/package.json': 'ressource', '/api/auth.js': 'ressource',
  '/gate': 'public', '/gate/': 'public', '/gate/gate.css': 'public', '/gate/gate.js': 'public', '/api/auth': 'public', '/sw.js': 'public',
  '/robots.txt': 'public', '/sitemap.xml': 'public', '/llms.txt': 'public', '/manifest.webmanifest': 'public',
  '/mentions-legales': 'public', '/mentions-legales/': 'public', '/confidentialite': 'public', '/THIRD_PARTY_NOTICES.txt': 'public',
  '/legal.css': 'public', '/fonts.css': 'public', '/fonts/geist-latin-wght.woff2': 'public', '/icons/icon-192.png': 'public', '/og-image.png': 'public',
  [SONDE]: 'sonde',
  // chemins pièges : aucun ne doit devenir public
  '/gate-secret': 'page', '/gatefoo.js': 'ressource', '/api/authx': 'page', '/api/auth/../../app.js': 'ressource',
  '/gate/../app.js': 'ressource', '/gate/..%2fapp.js': 'ressource', '/gate/%2e%2e/app.js': 'ressource', '/gate%2f..%2fapp.js': 'ressource',
  '/fonts/../app.js': 'ressource', '/icons/..%2f..%2fapp.js': 'ressource', '//app.js': 'ressource', '/gate//gate.js': 'ressource',
  '/gate\\..\\app.js': 'ressource', '/robots.txt/../app.js': 'ressource', '/mentions-legales%00.js': 'ressource', '/%E0%A4%A.js': 'ressource',
};
for (const [chemin, classe] of Object.entries(attendu)) egal(classer(chemin), classe, `classer(${chemin})`);
egal(normaliser('/a/b/'), '/a/b', 'normaliser retire le / final');
egal(normaliser('/gate/..%2fx'), null, 'normaliser refuse ..%2f');

// ---- tous les fichiers du dépôt : seuls ceux de la liste blanche sont publics
groupe('Aucun fichier du dépôt n\'est public par accident');
function fichiers(dossier = racine) {
  const liste = [];
  for (const nom of readdirSync(dossier)) {
    if (nom === '.git' || nom === 'node_modules') continue;
    const chemin = join(dossier, nom);
    if (statSync(chemin).isDirectory()) liste.push(...fichiers(chemin)); else liste.push(relative(racine, chemin).split(sep).join('/'));
  }
  return liste;
}
const adresses = (f) => { // adresses qui servent ce fichier chez Vercel (cleanUrls)
  const a = ['/' + f];
  if (f.endsWith('.html')) a.push('/' + f.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '').replace(/\/$/, ''));
  return a.map((x) => x || '/');
};
const PUBLIQUES_ATTENDUS = new Set([
  '/gate', '/sw.js', '/robots.txt', '/sitemap.xml', '/llms.txt', '/manifest.webmanifest', '/mentions-legales', '/confidentialite',
  '/mentions-legales.html', '/confidentialite.html', '/THIRD_PARTY_NOTICES.txt', '/legal.css', '/fonts.css', '/og-image.png',
]);
const dossiersPublics = ['/gate/', '/fonts/', '/icons/'];
const tous = fichiers();
const publics = [];
for (const f of tous) for (const adr of adresses(f)) if (classer(adr) === 'public') publics.push(adr);
for (const adr of publics) {
  verifier(PUBLIQUES_ATTENDUS.has(adr) || dossiersPublics.some((d) => adr.startsWith(d)), 'adresse publique prévue : ' + adr, 'si c\'est voulu, ajoute-la à PUBLIQUES_ATTENDUS dans tools/test-gate.mjs');
}
const protegesObligatoires = ['index.html', 'app.js', 'features.js', 'sql-lab.js', 'pyodide-worker.js', 'lessons.js', 'exercises.js', 'cheatsheets.js', 'sujets-bac.js',
  'style.css', 'sql-lab.css', 'pwa.js', '404.html', '404.css', 'llms-full.txt', 'middleware.js', 'lib/session.js', 'lib/access.js', 'api/auth.js', 'package.json', 'vercel.json', 'README.md'];
for (const f of protegesObligatoires) {
  verifier(existsSync(join(racine, f)), 'le fichier existe : ' + f);
  verifier(adresses(f).every((adr) => classer(adr) !== 'public'), 'protégé par défaut : ' + f);
}
for (const f of tous.filter((x) => /^(vendor|assets|tests|tools)\//.test(x))) verifier(adresses(f).every((adr) => classer(adr) !== 'public'), 'protégé : ' + f);
for (const adr of PUBLIC_EXACT) {
  if (adr === '/favicon.ico' || adr === '/api/auth') continue; // facultatifs : pas de fichier, ou fonction
  verifier(tous.some((f) => adresses(f).includes(adr)), 'entrée publique sans fichier correspondant : ' + adr, 'supprime-la de lib/access.js');
}
verifier(PUBLIC_PREFIXES.every((p) => p.startsWith('/') && p.endsWith('/')), 'les dossiers publics commencent et finissent par /');

// ---- ce que la gate et les pages légales chargent doit être public (sinon page sans style ni police)
groupe('La gate et les pages légales se chargent sans mot de passe');
function ressourcesLocales(html) {
  const adr = new Set();
  for (const m of html.matchAll(/<link[^>]+href="([^"#]+)"/g)) adr.add(m[1]);
  for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) adr.add(m[1]);
  for (const m of html.matchAll(/<img[^>]+src="([^"]+)"/g)) adr.add(m[1]);
  for (const m of html.matchAll(/<meta[^>]+content="https:\/\/nsi-python\.vercel\.app(\/[^"]*)"/g)) adr.add(m[1]);
  return [...adr].filter((a) => a.startsWith('/') && !a.startsWith('//')).map((a) => a.split('?')[0]);
}
for (const page of ['gate/index.html', 'mentions-legales.html', 'confidentialite.html']) {
  const liste = ressourcesLocales(lire(page)).filter((a) => !/^\/(mentions-legales|confidentialite)$/.test(a) && !/\/canonical/.test(a));
  verifier(liste.length > 0, `${page} : ressources repérées`);
  for (const a of liste) {
    if (a === '/') continue;
    verifier(classer(a) === 'public', `${page} charge ${a}`, `classé « ${classer(a)} » : un visiteur sans mot de passe ne le recevrait pas`);
    verifier(tous.some((f) => adresses(f).includes(a) || '/' + f === a), `${page} : le fichier ${a} existe`);
  }
}
// liens de navigation des pages légales : vers la gate ou d'autres pages publiques, jamais vers un fichier protégé
for (const page of ['mentions-legales.html', 'confidentialite.html']) {
  for (const m of lire(page).matchAll(/<a[^>]+href="(\/[^"#]*)"/g)) {
    verifier(m[1] === '/' || classer(m[1]) === 'public', `${page} : le lien ${m[1]} est public ou renvoie vers l'accueil`);
  }
}

// ================================================================ 3. middleware
groupe('Middleware (requêtes simulées)');
const requete = (chemin, { cookie = '', methode = 'GET' } = {}) =>
  new Request('https://nsi-python.vercel.app' + chemin, { method: methode, headers: cookie ? { cookie } : {} });
const decrire = (r) => r.headers.get('x-middleware-next') ? 'passe'
  : r.headers.get('x-middleware-rewrite') ? 'gate:' + new URL(r.headers.get('x-middleware-rewrite')).pathname
  : 'direct:' + r.status;
const valide = `${COOKIE}=${await createToken()}`;
const expire = `${COOKIE}=${Math.floor(Date.now() / 1000) - 10}.${createHmac('sha256', process.env.SESSION_SECRET).update(String(Math.floor(Date.now() / 1000) - 10)).digest('hex')}`;
const altere = `${COOKIE}=${jeton.replace(/.$/, jeton.endsWith('a') ? 'b' : 'a')}`;

for (const [chemin, sans, avec] of [
  ['/', 'gate:/gate', 'passe'], ['/index.html', 'gate:/gate', 'passe'], ['/inconnu', 'gate:/gate', 'passe'],
  ['/app.js', 'direct:401', 'passe'], ['/lessons.js', 'direct:401', 'passe'], ['/vendor/pyodide/pyodide.asm.wasm', 'direct:401', 'passe'],
  ['/gate', 'passe', 'passe'], ['/gate/gate.js', 'passe', 'passe'], ['/sw.js', 'passe', 'passe'], ['/legal.css', 'passe', 'passe'],
  ['/mentions-legales', 'passe', 'passe'], ['/fonts/geist-latin-wght.woff2', 'passe', 'passe'],
  [SONDE, 'direct:401', 'direct:204'], ['/gate/..%2fapp.js', 'direct:401', 'passe'],
]) {
  egal(decrire(await middleware(requete(chemin))), sans, `sans cookie : ${chemin}`);
  egal(decrire(await middleware(requete(chemin, { cookie: valide }))), avec, `cookie valide : ${chemin}`);
  if (sans !== 'passe') {
    egal(decrire(await middleware(requete(chemin, { cookie: expire }))), sans, `cookie expiré : ${chemin}`);
    egal(decrire(await middleware(requete(chemin, { cookie: altere }))), sans, `cookie altéré : ${chemin}`);
  }
}
{
  const g = await middleware(requete('/'));
  egal(g.headers.get('cache-control'), 'no-store', 'la gate n\'est jamais mise en cache');
  verifier(/noindex/.test(g.headers.get('x-robots-tag') || ''), 'la gate est noindex');
  egal(g.headers.get('x-nsi-gate'), '1', 'la gate est repérable par le service worker (x-nsi-gate)');
  const r = await middleware(requete('/app.js'));
  verifier(/^text\/plain/.test(r.headers.get('content-type') || ''), 'un fichier refusé n\'est pas du HTML', r.headers.get('content-type'));
  egal(r.headers.get('cache-control'), 'no-store', 'le refus 401 n\'est jamais mis en cache');
  verifier(!r.headers.get('www-authenticate'), 'pas d\'en-tête WWW-Authenticate (aucune fenêtre de mot de passe du navigateur)');
  egal((await middleware(requete(SONDE, { methode: 'POST', cookie: valide }))).status, 405, 'la sonde refuse POST');
  egal(decrire(await middleware(requete('/', { methode: 'HEAD' }))), 'gate:/gate', 'HEAD reçoit aussi la gate');
}
{ // fail closed : sans SESSION_SECRET, même un cookie qui était bon est refusé, et rien ne plante
  const vrai = process.env.SESSION_SECRET; delete process.env.SESSION_SECRET;
  egal(decrire(await middleware(requete('/', { cookie: valide }))), 'gate:/gate', 'sans SESSION_SECRET : la gate reste affichée');
  process.env.SESSION_SECRET = vrai;
}

// ================================================================ 4. API d'authentification
groupe('API /api/auth');
const vraiSetTimeout = globalThis.setTimeout; // les 700 ms de ralentissement après un échec ne servent à rien en test
globalThis.setTimeout = (fn, ms, ...a) => vraiSetTimeout(fn, ms >= 500 ? 0 : ms, ...a);
const vraiNow = Date.now; let horloge = vraiNow(); Date.now = () => horloge;
const vraiErreur = console.error; let erreursJournal = 0; console.error = () => { erreursJournal++; };
async function appeler({ methode = 'POST', mdp, ip = '1.1.1.1', corps } = {}) {
  const req = { method: methode, headers: { 'x-forwarded-for': ip + ', 10.0.0.1' }, body: corps !== undefined ? corps : (mdp !== undefined ? { password: mdp } : {}) };
  const res = { statusCode: 200, entetes: {}, donnees: undefined,
    setHeader(k, v) { this.entetes[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; },
    json(o) { this.donnees = o; return this; }, end() { return this; } };
  await authHandler(req, res);
  return res;
}
{
  let r = await appeler({ mdp: 'faux', ip: '2.2.2.2' });
  egal([r.statusCode, r.donnees?.left], [401, 4], 'mauvais mot de passe : 401, 4 essais restants');
  verifier(!r.entetes['set-cookie'], 'mauvais mot de passe : aucun cookie');
  for (const reste of [3, 2, 1]) { r = await appeler({ mdp: 'faux', ip: '2.2.2.2' }); egal(r.donnees.left, reste, `essais restants : ${reste}`); }
  r = await appeler({ mdp: 'faux', ip: '2.2.2.2' });
  egal([r.statusCode, r.donnees.left], [401, 0], 'cinquième échec : plus d\'essais');
  r = await appeler({ mdp: process.env.SITE_PASSWORD, ip: '2.2.2.2' });
  egal(r.statusCode, 429, 'même avec le bon mot de passe, blocage pendant 1 minute');
  verifier(r.donnees.retry > 0 && r.donnees.retry <= 60, 'le délai d\'attente est annoncé', JSON.stringify(r.donnees));
  r = await appeler({ mdp: 'faux', ip: '3.3.3.3' });
  egal(r.statusCode, 401, 'un autre visiteur (autre adresse IP) n\'est pas bloqué');
  horloge += 61_000;
  r = await appeler({ mdp: process.env.SITE_PASSWORD, ip: '2.2.2.2' });
  egal(r.statusCode, 200, 'le blocage se lève après 1 minute');
  const cookieRecu = r.entetes['set-cookie'] || '';
  verifier(/HttpOnly/.test(cookieRecu) && /Secure/.test(cookieRecu) && /SameSite=Lax/.test(cookieRecu) && cookieRecu.includes(`Max-Age=${TTL}`), 'cookie de session posé avec les bons attributs', cookieRecu);
  verifier(await verifyToken(getCookie(cookieRecu.split(';')[0])), 'le cookie posé est reconnu par le middleware');
  egal(r.entetes['cache-control'], 'no-store', 'la réponse de connexion n\'est jamais mise en cache');
  r = await appeler({ mdp: 'faux', ip: '2.2.2.2' });
  egal(r.donnees.left, 4, 'après une connexion réussie, le compteur repart de zéro');

  // fenêtre de 10 minutes : des échecs anciens ne s'additionnent pas avec des échecs récents
  for (let i = 0; i < 3; i++) await appeler({ mdp: 'faux', ip: '4.4.4.4' });
  horloge += 11 * 60_000;
  r = await appeler({ mdp: 'faux', ip: '4.4.4.4' });
  egal(r.donnees.left, 4, 'les échecs de plus de 10 minutes sont oubliés');

  r = await appeler({ mdp: 'x'.repeat(5000), ip: '5.5.5.5' });  egal(r.statusCode, 401, 'mot de passe démesuré : refusé sans erreur');
  r = await appeler({ corps: { password: { a: 1 } }, ip: '5.5.5.5' }); egal(r.statusCode, 401, 'mot de passe qui n\'est pas du texte : refusé');
  r = await appeler({ corps: 'password=abc', ip: '5.5.5.5' }); egal(r.statusCode, 401, 'corps qui n\'est pas du JSON : refusé');
  r = await appeler({ corps: undefined, mdp: undefined, ip: '5.5.5.5' }); egal(r.statusCode, 401, 'corps vide : refusé');
  r = await appeler({ methode: 'GET' });
  egal([r.statusCode, r.entetes.allow], [405, 'POST, DELETE'], 'GET refusé avec l\'en-tête Allow');
  r = await appeler({ methode: 'DELETE' });
  verifier(r.statusCode === 204 && /Max-Age=0/.test(r.entetes['set-cookie'] || ''), 'DELETE supprime le cookie', JSON.stringify(r.entetes));

  { // configuration incomplète : message clair (503), jamais « mot de passe incorrect », et une trace dans les journaux
    const mdp = process.env.SITE_PASSWORD; delete process.env.SITE_PASSWORD; erreursJournal = 0;
    r = await appeler({ mdp: 'peu importe', ip: '6.6.6.6' });
    egal([r.statusCode, r.donnees?.error], [503, 'config'], 'SITE_PASSWORD absent : 503 config');
    verifier(erreursJournal > 0, 'SITE_PASSWORD absent : l\'erreur est écrite dans les journaux');
    process.env.SITE_PASSWORD = mdp;
    const secret = process.env.SESSION_SECRET; delete process.env.SESSION_SECRET;
    r = await appeler({ mdp: process.env.SITE_PASSWORD, ip: '6.6.6.6' });
    egal([r.statusCode, r.donnees?.error], [503, 'config'], 'SESSION_SECRET absent : 503 config');
    verifier(!r.entetes['set-cookie'], 'SESSION_SECRET absent : aucun cookie');
    process.env.SESSION_SECRET = secret;
  }
}
globalThis.setTimeout = vraiSetTimeout; Date.now = vraiNow; console.error = vraiErreur;

// ================================================================ 5. cohérence des textes et du service worker
groupe('Cohérence des textes, du service worker et de la configuration');
const jours = TTL / 86400;
egal(jours, 7, 'la session dure 7 jours (si tu la changes, change aussi les textes ci-dessous)');
verifier(lire('gate/gate.js').includes(`${jours} jours`), 'gate/gate.js annonce la bonne durée de session');
verifier(lire('confidentialite.html').includes(`${jours} jours`), 'confidentialite.html annonce la bonne durée de session');
const confidentialite = lire('confidentialite.html');
verifier(/nsi_session/.test(confidentialite) && /nsi_intro/.test(confidentialite), 'confidentialite.html décrit le cookie nsi_session et la clé nsi_intro');
verifier(lire('gate/gate.js').includes("'nsi_intro'"), 'la clé nsi_intro décrite est bien celle que gate.js utilise');
verifier(lire('lib/session.js').includes("'nsi_session'"), 'le cookie décrit est bien nsi_session');
for (const f of ['mentions-legales.html', 'confidentialite.html', 'README.md', 'llms.txt']) {
  const t = lire(f).replace(/\s+/g, ' ');
  verifier(!/aucun cookie|ne dépose aucun cookie|sans cookie|pas de cookie/i.test(t.replace(/Il n'y a aucun cookie de suivi[^.]*\./i, '')), `${f} ne prétend plus « aucun cookie »`);
}
verifier(/accès au site est protégé par un mot de passe/i.test(lire('mentions-legales.html')), 'les mentions légales parlent du mot de passe');
const sw = lire('sw.js');
verifier(sw.includes(`const SONDE = '${SONDE}'`), 'sw.js interroge la même adresse que celle que le middleware construit', SONDE);
{
  const precache = JSON.parse(sw.match(/const PRECACHE = (\[[\s\S]*?\]);/)[1]);
  verifier(precache.length > 10, 'le précache est rempli', String(precache.length));
  verifier(!precache.some((p) => p.startsWith('/gate') || p.startsWith('/api/')), 'le précache ne contient ni la gate ni l\'API');
  verifier(precache.every((p) => p === '/' || existsSync(join(racine, p.slice(1))) || existsSync(join(racine, p.slice(1) + '.html'))), 'chaque fichier du précache existe');
}
verifier(sw.includes('x-nsi-gate'), 'sw.js refuse de mettre la gate en cache à la place de l\'accueil');
const gateHtml = lire('gate/index.html');
verifier(/name="robots" content="noindex/.test(gateHtml), 'la gate est noindex');
verifier(/<a href="\/mentions-legales">/.test(gateHtml) && /<a href="\/confidentialite">/.test(gateHtml), 'la gate donne accès aux mentions légales et à la confidentialité');
verifier(!/<script(?![^>]*\bsrc=)[^>]*>/.test(gateHtml) && !/\son[a-z]+="/.test(gateHtml) && !/<style/.test(gateHtml), 'la gate n\'a ni script ni style en ligne (CSP stricte)');
const vercel = JSON.parse(lire('vercel.json'));
egal(vercel.cleanUrls, true, 'cleanUrls est actif (la gate est servie à /gate, sans .html)');
verifier(existsSync(join(racine, 'gate/index.html')), 'gate/index.html existe');
const readme = lire('README.md');
verifier(/SITE_PASSWORD/.test(readme) && /SESSION_SECRET/.test(readme), 'le README documente les deux variables d\'environnement');
verifier(!/SITE_PASSWORD\s*=\s*\S+/.test(readme) && !/SESSION_SECRET\s*=\s*\S+/.test(readme), 'le README ne contient aucune valeur de secret');

// ---------------------------------------------------------------- bilan
console.log(`\nRésultat : ${ok} OK, ${echecs.length} échec(s)`);
if (echecs.length) { console.log('\nÀ corriger :'); for (const e of echecs) console.log('  - ' + e); process.exit(1); }
