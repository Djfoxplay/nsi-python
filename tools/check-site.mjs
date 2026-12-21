#!/usr/bin/env node
// Vérifications statiques du site « NSI Python : révisions Terminale ».
// Aucune dépendance, aucun réseau : `node tools/check-site.mjs`
// Code de sortie 1 s'il y a au moins un ECHEC (pratique avant un déploiement).
//
// Ce qui est contrôlé :
//   1. syntaxe de tous les fichiers JS ; JSON valides (vercel.json, manifest)
//   2. ressources locales des pages HTML et du CSS (scripts, styles, images, polices, icônes)
//   3. précache du service worker : chaque fichier listé existe
//   4. un seul domaine *.vercel.app (canonical, Open Graph, sitemap, robots, README, llms*.txt, pages légales, licences, build-llms.mjs)
//   5. contrat entre app.js et features.js (fonctions globales dont features.js dépend)
//   6. boutons data-click : la fonction appelée existe ; icônes #i-… définies ; ids HTML uniques
//   7. cours : chapitres ↔ LESSONS, liens openLesson('…') valides, « N chapitres » écrits à la main = CHAPTERS
//   8. exercices : ids uniques, niveaux/thèmes valides, tests présents, nom de fonction connu de l'élève,
//      réponses décimales dont l'énoncé précise l'arrondi

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IGNORES = new Set(['.git', 'node_modules', 'vendor', '__pycache__']);
let echecs = 0, attentions = 0;
const ok = m => console.log('  OK       ' + m);
const ko = m => { echecs++; console.log('  ECHEC    ' + m); };
const attention = m => { attentions++; console.log('  attention ' + m); };
const titre = t => console.log('\n' + t);
const lire = f => readFileSync(join(RACINE, f), 'utf8');

function fichiers(dossier = RACINE) {
  return readdirSync(dossier).flatMap(nom => {
    if (IGNORES.has(nom)) return [];
    const chemin = join(dossier, nom);
    return statSync(chemin).isDirectory() ? fichiers(chemin) : [chemin];
  });
}
const tous = fichiers();
const rel = f => relative(RACINE, f).replaceAll('\\', '/');
const jsFiles = tous.filter(f => ['.js', '.mjs'].includes(extname(f)));
const htmlFiles = tous.filter(f => extname(f) === '.html');

// Comme Vercel avec cleanUrls : /page -> page.html ; / -> index.html
function existeSurLeSite(chemin, depuis = RACINE) {
  const base = chemin.startsWith('/') ? join(RACINE, chemin) : join(depuis, chemin);
  return existsSync(base) && statSync(base).isFile() || existsSync(base + '.html') || existsSync(join(base, 'index.html'));
}

// ---- 1. syntaxe ----
titre('1. Syntaxe');
let syntaxeOk = true;
for (const f of jsFiles) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { syntaxeOk = false; ko(`erreur de syntaxe dans ${rel(f)} : ${String(e.stderr).split('\n').find(l => /Error/.test(l)) || ''}`); }
}
if (syntaxeOk) ok(`${jsFiles.length} fichiers JavaScript sans erreur de syntaxe`);
for (const f of ['vercel.json', 'manifest.webmanifest', 'manifest.json']) {
  if (!existsSync(join(RACINE, f))) continue;
  try { JSON.parse(lire(f)); ok(`${f} est un JSON valide`); } catch (e) { ko(`${f} : JSON invalide (${e.message})`); }
}

// ---- 2. ressources locales ----
titre('2. Ressources locales (HTML et CSS)');
const manquantes = [];
for (const f of htmlFiles) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    const url = m[1].split('#')[0].split('?')[0];
    if (!url || /^(https?:|mailto:|tel:|data:|javascript:|blob:)/.test(url)) continue;
    if (!existeSurLeSite(url, dirname(f))) manquantes.push(`${rel(f)} -> ${url}`);
  }
}
for (const f of tous.filter(f => extname(f) === '.css')) {
  for (const m of readFileSync(f, 'utf8').matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    if (/^(data:|https?:|#|%23)/.test(m[1])) continue;
    if (!existeSurLeSite(m[1].split('?')[0].split('#')[0], dirname(f))) manquantes.push(`${rel(f)} -> ${m[1]}`);
  }
}
manquantes.length ? manquantes.forEach(x => ko('ressource introuvable : ' + x)) : ok('toutes les ressources locales existent');

// ---- 3. précache du service worker ----
titre('3. Service worker');
const sw = lire('sw.js');
for (const nom of ['PRECACHE', 'PYODIDE_FILES']) {
  const m = sw.match(new RegExp(`const ${nom}\\s*=\\s*(\\[[\\s\\S]*?\\]);`));
  if (!m) { attention(`${nom} introuvable dans sw.js`); continue; }
  let liste = [];
  try { liste = JSON.parse(m[1]); } catch { attention(`${nom} : format non lisible automatiquement`); continue; }
  const absents = liste.filter(u => !existeSurLeSite(u.split('?')[0]));
  absents.length ? ko(`${nom} : fichier(s) absent(s) -> addAll() échouerait et rien ne serait mis en cache : ${absents.join(', ')}`)
                 : ok(`${nom} : les ${liste.length} fichiers existent`);
}

// ---- 4. cohérence du domaine ----
titre('4. Domaine unique');
const sources = ['index.html', 'sitemap.xml', 'robots.txt', 'README.md', 'llms.txt', 'llms-full.txt', 'manifest.webmanifest', '404.html',
  'mentions-legales.html', 'confidentialite.html', 'THIRD_PARTY_NOTICES.txt', 'tools/build-llms.mjs'].filter(f => existsSync(join(RACINE, f)));
const domaines = new Map();
for (const f of sources) for (const m of lire(f).matchAll(/https?:\/\/([a-z0-9.-]+\.vercel\.app)/gi)) {
  domaines.set(m[1], [...(domaines.get(m[1]) || []), f]);
}
if (domaines.size <= 1) ok(`un seul domaine utilisé : ${[...domaines.keys()][0] || '(aucun)'}`);
else for (const [d, fs] of domaines) ko(`plusieurs domaines vercel.app : ${d} (${[...new Set(fs)].join(', ')})`);
const index = lire('index.html');
const canonical = (index.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
const ogUrl = (index.match(/property="og:url" content="([^"]+)"/) || [])[1];
canonical && canonical === ogUrl ? ok('canonical = og:url') : ko(`canonical (${canonical}) ≠ og:url (${ogUrl})`);

// ---- 5. contrat app.js <-> features.js ----
titre('5. Contrat entre app.js et features.js');
const app = lire('app.js'), features = lire('features.js');
const defini = (nom, texte) => new RegExp(`(function\\s+${nom}\\b|window\\.${nom}\\s*=|\\b(?:const|let|var)\\s+${nom}\\b|\\b${nom}\\s*=\\s*(?:async\\s*)?(?:function|\\())`).test(texte);
const dependances = ['loadState', 'saveState', 'openLesson', 'validateExercise', 'refreshCM', 'cmInstances', 'navTo', 'CHAPTERS', 'STORAGE_PREFIX']
  .filter(n => new RegExp(`\\b${n}\\b`).test(features));
const absentes = dependances.filter(n => !defini(n, app));
absentes.length ? ko('features.js utilise des globales qui ne sont plus définies dans app.js : ' + absentes.join(', '))
                : ok(`features.js dépend de ${dependances.length} globales d'app.js, toutes présentes : ${dependances.join(', ')}`);

// ---- 6. boutons, icônes, ids ----
titre('6. Boutons, icônes, identifiants');
const texteJs = jsFiles.map(f => readFileSync(f, 'utf8')).join('\n') + htmlFiles.map(f => readFileSync(f, 'utf8')).join('\n');
const appels = new Set();
for (const f of [...jsFiles, ...htmlFiles]) {
  for (const m of readFileSync(f, 'utf8').matchAll(/data-click=\\?["']([A-Za-z_$][\w$]*)\(/g)) appels.add(m[1]);
}
const EXEMPLES = new Set(['nomDeFonction']); // placeholders cités dans des commentaires de documentation
const sansFonction = [...appels].filter(n => !EXEMPLES.has(n) && !defini(n, texteJs));
sansFonction.length ? sansFonction.forEach(n => ko(`data-click appelle ${n}() mais aucune fonction de ce nom n'est définie`))
                    : ok(`${appels.size} fonctions appelées par data-click, toutes définies`);
const symboles = new Set([...index.matchAll(/\bid="(i-[a-z0-9-]+)"/g)].map(m => m[1]));
const icones = new Set();
for (const f of [...jsFiles, ...htmlFiles]) for (const m of readFileSync(f, 'utf8').matchAll(/#(i-[a-z0-9-]+)/g)) icones.add(m[1]);
const iconesAbsentes = [...icones].filter(i => i !== 'i-nom' && !symboles.has(i)); // i-nom : exemple de commentaire
iconesAbsentes.length ? ko('icônes référencées mais absentes du sprite SVG : ' + iconesAbsentes.join(', '))
                      : ok(`${icones.size} icônes utilisées, toutes définies`);
const ids = {};
for (const m of index.matchAll(/\sid="([^"]+)"/g)) ids[m[1]] = (ids[m[1]] || 0) + 1;
const doublons = Object.entries(ids).filter(([, n]) => n > 1).map(([i]) => i);
doublons.length ? ko('ids dupliqués dans index.html : ' + doublons.slice(0, 10).join(', ')) : ok('ids uniques dans index.html');

// ---- 7. cours ----
titre('7. Cours');
const bloc = app.slice(app.indexOf('const CHAPTERS = ['));
const fin = bloc.indexOf('\n];');
let CHAPTERS = [], LESSONS = {};
try {
  CHAPTERS = vm.runInNewContext(bloc.slice('const CHAPTERS ='.length, fin + 3).trim().replace(/;$/, ''));
  LESSONS = vm.runInNewContext(lire('lessons.js') + '\nLESSONS');
} catch (e) { ko('lecture de CHAPTERS / LESSONS impossible : ' + e.message); }
const idsChap = CHAPTERS.map(c => c.id);
new Set(idsChap).size === idsChap.length ? ok(`${idsChap.length} chapitres, ids uniques`) : ko('ids de chapitres dupliqués');
const sansCours = idsChap.filter(i => !LESSONS[i]), orphelins = Object.keys(LESSONS).filter(i => !idsChap.includes(i));
sansCours.length ? ko('chapitres sans contenu dans LESSONS : ' + sansCours.join(', ')) : ok('chaque chapitre a son contenu');
orphelins.length ? attention('contenus de LESSONS absents de la liste des chapitres : ' + orphelins.join(', ')) : ok('aucun cours orphelin');
// Les « N chapitres » écrits à la main (noscript, données structurées, compteur de repli, README) doivent suivre CHAPTERS
const mentionsNb = [...index.matchAll(/(\d+) chapitres/g), ...lire('README.md').matchAll(/(\d+) chapitres/g)].map(m => Number(m[1]));
const repliNb = Number((index.match(/id="cours-total">(\d+)</) || [])[1]);
const fauxNb = [...new Set([...mentionsNb, repliNb])].filter(n => n !== idsChap.length);
fauxNb.length ? ko(`nombre de chapitres écrit à la main ≠ ${idsChap.length} (CHAPTERS) : ${fauxNb.map(n => Number.isNaN(n) ? '#cours-total introuvable' : n).join(', ')}`)
              : ok(`les mentions « ${idsChap.length} chapitres » (index.html, README) suivent CHAPTERS`);
const liens = new Set();
for (const m of texteJs.matchAll(/openLesson\(\\?['"]([a-z0-9_-]+)\\?['"]\)/g)) liens.add(m[1]);
const liensCasses = [...liens].filter(i => !LESSONS[i] && !idsChap.includes(i));
liensCasses.length ? ko('openLesson() vers un chapitre inexistant : ' + liensCasses.join(', ')) : ok(liens.size ? `${liens.size} liens openLesson valides` : 'aucun lien openLesson statique à vérifier (ils sont générés depuis CHAPTERS)');

// ---- 8. exercices ----
titre('8. Exercices');
const ctx = { }; ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(lire('exercises.js'), ctx);
const banque = ctx.EXERCISE_BANK || [], gen = ctx.GEN_TESTS || {};
const NIVEAUX = new Set(['debutant', 'facile', 'intermediaire', 'difficile']);
const idsEx = banque.map(e => e[0]);
new Set(idsEx).size === idsEx.length ? ok(`${idsEx.length} exercices, ids uniques`) : ko('ids d\'exercices dupliqués');
const mal = banque.filter(([id, th, niv, titreEx, enonce, , solution]) =>
  [id, titreEx, enonce, solution].some(x => typeof x !== 'string' || !x.trim()) || !NIVEAUX.has(niv) || !/^[a-z]+$/.test(th));
mal.length ? ko('exercices incomplets ou thème/niveau invalide : ' + mal.map(e => e[0]).slice(0, 12).join(', ')) : ok('champs, niveaux et thèmes valides');
const orphTests = Object.keys(gen).filter(i => !idsEx.includes(i));
orphTests.length ? ko('tests GEN_TESTS sans exercice : ' + orphTests.join(', ')) : ok('chaque test automatique correspond à un exercice');
// (Que chaque exercice ait bien un test est vérifié par tests/e2e.py : toutes les solutions y sont validées.)
const nomInconnu = [], decimal = [];
for (const [id, , , , enonce, depart, solution] of banque) {
  const t = gen[id];
  if (!t) continue;
  if (t.type === 'call' && t.fn && !new RegExp(`\\b${t.fn}\\b`).test(enonce + '\n' + depart)) nomInconnu.push(`${id} (${t.fn})`);
  const attendus = JSON.stringify(t.cases || []).match(/"expected":\s*-?\d+\.\d{2,}/g) || [];
  if (attendus.length && !/arrondi|décimale|chiffres après la virgule|round/i.test(enonce + depart)) decimal.push(id);
}
nomInconnu.length ? ko('le nom de la fonction attendue n\'apparaît ni dans l\'énoncé ni dans le code de départ : ' + nomInconnu.join(', '))
                  : ok('le nom de la fonction à écrire est toujours donné à l\'élève');
decimal.length ? attention('réponse décimale sans mention d\'arrondi dans l\'énoncé (une bonne réponse non arrondie serait refusée) : ' + decimal.join(', '))
               : ok('réponses décimales : l\'arrondi attendu est précisé');

console.log(`\nRésultat : ${echecs} échec(s), ${attentions} point(s) d'attention`);
process.exit(echecs ? 1 : 0);
