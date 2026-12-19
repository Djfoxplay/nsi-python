#!/usr/bin/env node
// Test du moteur du Bac à sable SQL (op « sqllab » de pyodide-worker.js).
// Il charge le VRAI Pyodide embarqué dans vendor/pyodide (aucun réseau, aucune dépendance)
// et exécute le code Python tel qu'il est dans le worker. Lancement : node tools/test-sql-lab.mjs
// Code de sortie 1 s'il y a au moins un ECHEC.

import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYODIDE = join(RACINE, 'vendor', 'pyodide') + '/';
let echecs = 0;
const ok = m => console.log('  OK       ' + m);
const ko = m => { echecs++; console.log('  ECHEC    ' + m); };
const verifier = (nom, condition, detail = '') => (condition ? ok(nom) : ko(nom + (detail ? ' : ' + detail : '')));

// Le code Python du bac à sable est dans pyodide-worker.js, entre String.raw` et `;
const worker = readFileSync(join(RACINE, 'pyodide-worker.js'), 'utf8');
const m = worker.match(/const LAB_PY = String\.raw`([\s\S]*?)`;/);
if (!m) { console.log('  ECHEC    LAB_PY introuvable dans pyodide-worker.js'); process.exit(1); }

// Pyodide (pyodide.js et pyodide.asm.js) est du JavaScript CommonJS/navigateur. Depuis que package.json déclare
// "type": "module" (pour le middleware de la gate), Node lirait ces fichiers comme des modules ES et ne trouverait plus
// ni loadPyodide ni require. On les exécute donc depuis une copie temporaire, hors du périmètre de ce package.json.
const COPIE = mkdtempSync(join(tmpdir(), 'nsi-pyodide-'));
process.on('exit', () => rmSync(COPIE, { recursive: true, force: true }));
cpSync(PYODIDE, COPIE, { recursive: true });
const { loadPyodide } = createRequire(import.meta.url)(join(COPIE, 'pyodide.js'));
const py = await loadPyodide({ indexURL: COPIE + '/' });
await py.loadPackage('sqlite3');
py.runPython(m[1]);

// Même enchaînement que opSqlLab() dans le worker
function lab(octets, code, mode = 'run') {
  const data = octets ? py.toPy(octets) : null;
  let texte;
  try { texte = py.globals.get('_nsi_lab')(data, code, mode); } finally { if (data && data.destroy) data.destroy(); }
  const r = JSON.parse(texte);
  const blob = py.globals.get('_nsi_lab_blob');
  if (blob) { r.bytes = blob.toJs(); blob.destroy(); }
  return r;
}
const erreur = r => (r.ok ? '(aucune erreur)' : r.error.message);

console.log('\nBac à sable SQL : moteur (Pyodide ' + py.version + ', SQLite ' + py.runPython('import sqlite3; sqlite3.sqlite_version') + ')');

console.log('\n1. Création, enregistrement, relecture');
const base = lab(null, "CREATE TABLE eleves (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, moyenne REAL); INSERT INTO eleves VALUES (1,'Ada',15.5),(2,'Alan',17); SELECT * FROM eleves;");
verifier('script de trois instructions exécuté', base.ok && base.results.length === 3);
verifier('la base modifiée est renvoyée en octets', base.changed && base.bytes instanceof Uint8Array && base.bytes.length > 0);
verifier('le schéma décrit la table et ses lignes', base.schema[0].name === 'eleves' && base.schema[0].count === 2 && base.schema[0].columns[0].pk === 1);
const relue = lab(base.bytes, 'UPDATE eleves SET moyenne = 12 WHERE id = 1; SELECT nom, moyenne FROM eleves ORDER BY id;');
verifier('la base est relue à partir des octets enregistrés', relue.ok && JSON.stringify(relue.results[1].rows) === '[["Ada",12],["Alan",17]]');
verifier('une requête UPDATE produit de nouveaux octets', relue.changed && relue.bytes.length > 0);
const lecture = lab(base.bytes, 'SELECT * FROM eleves;');
verifier('un simple SELECT ne produit aucun nouvel enregistrement', lecture.ok && !lecture.changed && !lecture.bytes);
const vide = lab(null, '-- rien que des commentaires\n');
verifier('un script sans instruction ne plante pas', vide.ok && vide.results.length === 0 && !vide.changed);

console.log('\n2. Erreurs : message de SQLite, numéro d\'instruction, rien n\'est enregistré');
const cas = [
  ['SELEC nom FROM eleves', /near "SELEC": syntax error/],
  ['SELECT COUNTT(*) FROM eleves', /no such function: COUNTT/],
  ['SELECT nmo FROM eleves', /no such column: nmo/],
  ['SELECT nom FROM eleve', /no such table: eleve/],
  ["INSERT INTO eleves VALUES (1, 'Doublon', 1.0)", /UNIQUE constraint failed: eleves\.id/],
  ['INSERT INTO eleves (id) VALUES (9)', /NOT NULL constraint failed: eleves\.nom/],
  ["INSERT INTO eleves VALUES (5, 'x')", /table eleves has 3 columns but 2 values were supplied/],
  ['SELECT nom FROM eleves WHERE', /incomplete input|syntax error/]
];
for (const [sql, attendu] of cas) {
  const r = lab(base.bytes, "INSERT INTO eleves VALUES (3, 'Grace', 18); " + sql + ';');
  verifier(sql, !r.ok && attendu.test(r.error.message) && r.error.index === 2 && r.error.total === 2 && !r.bytes, erreur(r));
}
const atomique = lab(base.bytes, "INSERT INTO eleves VALUES (3, 'Grace', 18); SELECT nmo FROM eleves;");
verifier('script tout ou rien : l\'INSERT valide n\'est pas conservé quand la suite échoue', !atomique.ok && !atomique.bytes);

console.log('\n3. Clés étrangères, transactions, déclencheurs');
const fk = lab(null, 'CREATE TABLE a (id INTEGER PRIMARY KEY); CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id)); INSERT INTO b VALUES (1, 42);');
verifier('les clés étrangères sont vérifiées', !fk.ok && /FOREIGN KEY constraint failed/.test(erreur(fk)), erreur(fk));
const trans = lab(null, 'CREATE TABLE t (x); BEGIN; INSERT INTO t VALUES (1);');
verifier('une transaction jamais validée est annulée et signalée', trans.ok && trans.notices.includes('transaction'));
const trig = lab(null, "CREATE TABLE t(x); CREATE TRIGGER trg AFTER INSERT ON t BEGIN INSERT INTO t VALUES (9); END; -- fin; avec point-virgule\nSELECT 'a;b' AS v;");
verifier('déclencheur, commentaire et texte contenant « ; » découpés correctement', trig.ok && trig.results.map(x => x.verb).join() === 'CREATE,CREATE,SELECT' && trig.results[2].rows[0][0] === 'a;b');

console.log('\n4. Garde-fous');
const attach = lab(base.bytes, "ATTACH DATABASE 'x.db' AS x;");
verifier('ATTACH est refusé', !attach.ok && /not authorized/.test(erreur(attach)), erreur(attach));
const pragma = lab(base.bytes, 'PRAGMA max_page_count = 99999999;');
verifier('on ne peut pas relever la limite de taille', !pragma.ok && /not authorized/.test(erreur(pragma)), erreur(pragma));
const lecturePragma = lab(base.bytes, 'PRAGMA max_page_count;');
verifier('lire un PRAGMA reste possible', lecturePragma.ok && lecturePragma.results[0].kind === 'rows');
const gros = lab(null, 'CREATE TABLE gros (x TEXT); WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c LIMIT 100000) INSERT INTO gros SELECT hex(zeroblob(1000)) FROM c;');
verifier('une base ne peut pas dépasser 5 Mo', !gros.ok && /database or disk is full/.test(erreur(gros)), erreur(gros));
const debut = Date.now();
const boucle = lab(null, 'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c) SELECT count(*) FROM c;');
const duree = Date.now() - debut;
verifier('une requête infinie est interrompue proprement (' + duree + ' ms)', !boucle.ok && /interrupted/.test(erreur(boucle)) && duree < 8000, erreur(boucle));
const beaucoup = lab(null, 'CREATE TABLE n (v); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c LIMIT 800) INSERT INTO n SELECT i FROM c; SELECT * FROM n;');
verifier('un résultat de plus de 500 lignes est tronqué et signalé', beaucoup.ok && beaucoup.results[2].rows.length === 500 && beaucoup.results[2].truncated === true);

console.log('\n5. Import d\'un fichier et types de valeurs');
const faux = lab(new Uint8Array(20).fill(7), '', 'inspect');
verifier('un fichier qui n\'est pas une base est refusé', !faux.ok && /not a database/.test(erreur(faux)), erreur(faux));
const bon = lab(base.bytes, '', 'inspect');
verifier('une vraie base est acceptée et son schéma lu', bon.ok && bon.schema.length === 1 && !bon.changed);
const types = lab(null, "SELECT x'ff00', 9223372036854775807, 1e999, NULL, 'é';");
verifier('BLOB, grands entiers, infini, NULL et accents sont transmis sans casser le JSON',
  JSON.stringify(types.results[0].rows) === '[[{"blob":2},"9223372036854775807","inf",null,"é"]]', JSON.stringify(types.ok && types.results[0].rows));

console.log('\n' + (echecs ? echecs + ' échec(s)' : 'Tout est bon'));
process.exit(echecs ? 1 : 0);
