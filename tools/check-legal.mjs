#!/usr/bin/env node
/* Vérifie qu'il ne reste aucun champ à remplir dans les pages légales avant une mise en ligne.
   Usage : node tools/check-legal.mjs   (code de sortie 1 s'il reste quelque chose, pour pouvoir l'utiliser dans un script) */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = join(fileURLToPath(import.meta.url), '..', '..');
const PAGES = ['mentions-legales.html', 'confidentialite.html'];
const MOTIFS = [
  [/\[À COMPLÉTER[^\]]*\]/g, 'champ à compléter'],
  [/À LIRE AVANT LA MISE EN LIGNE/g, 'consigne laissée en commentaire (à vérifier puis à supprimer)'],
  [/\[PRÉNOM NOM\]/g, 'modèle d\'identité encore présent'],
];

let restant = 0;
for (const page of PAGES) {
  const lignes = readFileSync(join(RACINE, page), 'utf8').split('\n');
  lignes.forEach((ligne, i) => {
    for (const [re, quoi] of MOTIFS) {
      for (const m of ligne.matchAll(re)) { restant++; console.log(`${page}:${i + 1}  ${quoi} : ${m[0]}`); }
    }
  });
}
if (restant) {
  console.log(`\n${restant} point(s) à traiter avant de publier. Les commentaires HTML « À LIRE… » peuvent rester si tu as vérifié la consigne, mais c'est plus propre de les supprimer.`);
  process.exit(1);
}
console.log('Rien à compléter : les pages légales sont prêtes.');
