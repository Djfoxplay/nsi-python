#!/usr/bin/env node
/* Met à jour sw.js avant un déploiement : numéro de version et liste des fichiers à mettre en cache.
   Lancé automatiquement par Vercel (buildCommand dans vercel.json). À la main : node tools/update-sw.mjs
   Le numéro de version est une empreinte du contenu des fichiers : il ne change que si un fichier change. */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = join(fileURLToPath(import.meta.url), '..', '..');

// Fichiers à la racine et dossiers à précacher (Pyodide a son propre cache, traité à part)
const FICHIERS = ['index.html', 'style.css', 'fonts.css', 'app.js', 'lessons.js', 'exercises.js', 'cheatsheets.js',
  'sujets-bac.js', 'features.js', 'sql-lab.js', 'sql-lab.css', 'pwa.js', 'pyodide-worker.js', 'manifest.webmanifest',
  'legal.css', 'mentions-legales.html', 'confidentialite.html'];
const DOSSIERS = ['assets', 'icons', 'fonts', 'vendor'];
const PYODIDE = 'vendor/pyodide';

function lister(dossier) {
  const chemin = join(RACINE, dossier);
  if (!existsSync(chemin)) return [];
  return readdirSync(chemin).flatMap(nom => {
    const rel = join(dossier, nom);
    return statSync(join(RACINE, rel)).isDirectory() ? lister(rel) : [rel];
  });
}
const url = rel => '/' + rel.split(sep).join('/');
const empreinte = liste => {
  const h = createHash('sha256');
  for (const rel of liste) { h.update(rel); h.update('\0'); h.update(readFileSync(join(RACINE, rel))); }
  return h.digest('hex');
};

const pyodide = lister(PYODIDE).sort();
const app = [...FICHIERS.filter(f => existsSync(join(RACINE, f))), ...DOSSIERS.flatMap(lister)]
  .filter(rel => !rel.split(sep).join('/').startsWith(PYODIDE + '/')).sort();

const version = empreinte(app).slice(0, 10);
const cachePyodide = 'nsi-pyodide-' + (pyodide.length ? empreinte(pyodide.filter(f => f.endsWith('pyodide-lock.json'))).slice(0, 8) : 'aucun');
// Avec cleanUrls, l'accueil est servi à « / » et les autres pages sans « .html » : ce sont ces adresses qu'on met en cache
const precache = app.map(rel => (rel === 'index.html' ? '/' : rel.endsWith('.html') ? url(rel).slice(0, -5) : url(rel)));

function remplacer(source, nom, contenu) {
  const re = new RegExp('(// @' + nom + '-START\\n)[\\s\\S]*?(// @' + nom + '-END)');
  if (!re.test(source)) throw new Error('Repère manquant dans sw.js : ' + nom);
  return source.replace(re, (m, debut, fin) => debut + contenu + '\n' + fin);
}

const chemin = join(RACINE, 'sw.js');
let sw = readFileSync(chemin, 'utf8');
sw = remplacer(sw, 'VERSION', "const VERSION = '" + version + "';");
sw = remplacer(sw, 'PRECACHE', 'const PRECACHE = ' + JSON.stringify(precache, null, 2) + ';');
sw = remplacer(sw, 'PYODIDE', "const PYODIDE_CACHE = '" + cachePyodide + "';\nconst PYODIDE_FILES = " + JSON.stringify(pyodide.map(url), null, 2) + ';');
writeFileSync(chemin, sw);
console.log('sw.js mis à jour : version ' + version + ', ' + precache.length + ' fichiers précachés, ' + pyodide.length + ' fichiers Pyodide (' + cachePyodide + ')');
