// Génère llms.txt (description du site) et llms-full.txt (les cours en texte brut) à partir du contenu du site.
// Pourquoi : les cours sont affichés par JavaScript (lessons.js). Les robots et assistants IA qui n'exécutent pas
// JavaScript ne les voient pas : llms-full.txt leur donne le texte complet, sans rien changer à l'application.
//
// Lancé automatiquement au déploiement (voir "buildCommand" dans vercel.json). Pour le lancer à la main :
//     node tools/build-llms.mjs
// Aucune dépendance. Les deux fichiers générés sont aussi dans le dépôt, pour qu'ils existent même sans build.
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://nsi-python.vercel.app';
const lire = f => readFileSync(join(racine, f), 'utf8');

// --- Chargement des données du site (fichiers JS « navigateur ») dans un bac à sable ---
function charger(fichier, expression) {
  const bac = { window: {}, console };
  vm.createContext(bac);
  return vm.runInContext(lire(fichier) + '\n;(' + expression + ')', bac);
}
const LESSONS = charger('lessons.js', 'LESSONS');
let banque = [];
try { banque = charger('exercises.js', "typeof EXERCISE_BANK !== 'undefined' ? EXERCISE_BANK : window.EXERCISE_BANK") || []; } catch (e) { /* comptage facultatif */ }
const nbBanque = Array.isArray(banque) ? banque.length : Object.keys(banque).length;
const nbPage = (lire('index.html').match(/class="exercise-card[ "]/g) || []).length;
const nbExercices = nbBanque + nbPage;

// --- Mini analyseur HTML : suffisant pour le HTML maison des chapitres ---
const VIDES = new Set(['br', 'img', 'use', 'hr', 'input', 'meta', 'link']);
const ENTITES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
const decoder = s => s.replace(/&(lt|gt|amp|quot|apos|nbsp|#39);/g, m => ENTITES[m]);

function analyser(html) {
  const arbre = { tag: '#racine', attrs: {}, enfants: [] };
  const pile = [arbre];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { // balise fermante
      const t = m[1].toLowerCase();
      for (let i = pile.length - 1; i > 0; i--) if (pile[i].tag === t) { pile.length = i; break; }
    } else if (m[2]) { // balise ouvrante
      const tag = m[2].toLowerCase();
      const attrs = {};
      for (const a of m[3].matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
      const noeud = { tag, attrs, enfants: [] };
      pile[pile.length - 1].enfants.push(noeud);
      if (!VIDES.has(tag) && !m[4]) pile.push(noeud);
    } else if (m[5] != null) {
      pile[pile.length - 1].enfants.push({ tag: '#texte', texte: decoder(m[5]) });
    }
  }
  return arbre;
}

const classes = n => (n.attrs && n.attrs.class ? n.attrs.class.split(/\s+/) : []);
const a = (n, c) => classes(n).includes(c);
const brut = n => n.tag === '#texte' ? n.texte : (n.enfants || []).map(brut).join('');

function enLigne(n) {
  if (n.tag === '#texte') return n.texte.replace(/\s+/g, ' ');
  if (['svg', 'use', 'button', 'script', 'style'].includes(n.tag) || a(n, 'callout-icon')) return '';
  if (n.tag === 'br') return '\n';
  const dedans = (n.enfants || []).map(enLigne).join('');
  const t = dedans.trim();
  if (!t) return dedans;
  if (n.tag === 'strong' || n.tag === 'b') return '**' + t + '**';
  if (n.tag === 'em' || n.tag === 'i') return '*' + t + '*';
  if (n.tag === 'code' || n.tag === 'kbd') return '`' + t + '`';
  return dedans;
}
const nettoyer = s => s.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

const TYPES_ASTUCE = { 'callout-warn': 'Attention', 'callout-tip': 'Astuce', 'callout-why': 'Pourquoi', 'callout-info': 'À savoir' };

function bloc(n, etiquettes) {
  if (n.tag === '#texte') return n.texte.trim() ? [nettoyer(n.texte.replace(/\s+/g, ' '))] : [];
  if (['svg', 'use', 'button', 'script', 'style'].includes(n.tag)) return [];
  if (a(n, 'back-btn') || a(n, 'detail-title') || a(n, 'tabs')) return [];
  if (a(n, 'detail-meta')) {
    const items = (n.enfants || []).filter(e => e.tag === 'span').map(e => nettoyer(enLigne(e))).filter(Boolean);
    return items.length ? ['*' + items.join(' · ') + '*'] : [];
  }
  if (a(n, 'code-block') || n.tag === 'pre') {
    const pre = n.tag === 'pre' ? n : (function trouver(x) { for (const e of x.enfants || []) { if (e.tag === 'pre') return e; const r = trouver(e); if (r) return r; } return null; })(n);
    if (!pre) return [];
    const etiquette = n.tag === 'pre' ? '' : nettoyer(brut((function t(x) { for (const e of x.enfants || []) { if (a(e, 'code-label')) return e; const r = t(e); if (r) return r; } return { enfants: [] }; })(n)));
    const langage = /sql/i.test(etiquette) ? 'sql' : 'python';
    const code = brut(pre).replace(/\s+$/g, '').replace(/^\n+/, '');
    return [(etiquette ? 'Code : `' + etiquette + '`\n\n' : '') + '```' + langage + '\n' + code + '\n```'];
  }
  if (a(n, 'concept')) {
    const titre = (n.enfants || []).find(e => a(e, 'concept-title'));
    const corps = (n.enfants || []).filter(e => e !== titre);
    return [(titre ? '#### ' + nettoyer(enLigne(titre)) : ''), ...conteneur(corps, etiquettes)].filter(Boolean);
  }
  if (classes(n).some(c => TYPES_ASTUCE[c])) {
    const nom = TYPES_ASTUCE[classes(n).find(c => TYPES_ASTUCE[c])];
    const texte = nettoyer((n.enfants || []).map(enLigne).join(''));
    return [texte.split('\n').map((l, i) => '> ' + (i === 0 ? '**' + nom + ' :** ' : '') + l).join('\n')];
  }
  if (a(n, 'tab-content')) {
    const nom = etiquettes[n.attrs.id] || '';
    return [(nom ? '### Niveau ' + nom : ''), ...conteneur(n.enfants || [], etiquettes)].filter(Boolean);
  }
  if (n.tag === 'div') return conteneur(n.enfants || [], etiquettes);
  const t = nettoyer(enLigne(n));
  return t ? [t] : [];
}

// Regroupe le texte « en ligne » d'un conteneur en paragraphes, et sort les blocs (code, astuces…) à leur place.
function conteneur(enfants, etiquettes) {
  const blocs = [];
  let tampon = '';
  const vider = () => { const t = nettoyer(tampon); if (t) t.split(/\n{2,}/).forEach(p => blocs.push(p.replace(/\n/g, '  \n'))); tampon = ''; };
  for (const e of enfants) {
    const estBloc = e.tag === 'div' || e.tag === 'pre';
    if (estBloc) { vider(); blocs.push(...bloc(e, etiquettes)); } else tampon += enLigne(e);
  }
  vider();
  return blocs;
}

// --- Les chapitres, dans l'ordre du cours ---
const NIVEAUX = { debutant: 'Débutant', intermediaire: 'Intermédiaire', difficile: 'Difficile', avance: 'Avancé' };
const chapitres = Object.entries(LESSONS).map(([cle, l]) => {
  const arbre = analyser(l.content);
  const etiquettes = {};
  (function chercher(n) { for (const e of n.enfants || []) { if (e.tag === 'button' && a(e, 'tab') && e.attrs['aria-controls']) etiquettes[e.attrs['aria-controls']] = nettoyer(enLigne({ tag: 'span', enfants: e.enfants })); chercher(e); } })(arbre);
  const num = /Chapitre\s+(\d+)/.exec(brut(arbre));
  // Niveau et durée : lus dans l'en-tête du chapitre (« Chapitre 2 », « ~20 min », « Débutant »), sinon dans LESSONS
  const meta = [];
  (function chercher(n) { for (const e of n.enfants || []) { if (a(e, 'detail-meta-item')) meta.push(nettoyer(enLigne(e))); chercher(e); } })(arbre);
  const duree = (meta.find(t => /min/i.test(t)) || (l.duration || '')).replace(/^~/, '');
  const niveau = meta.find(t => /débutant|intermédiaire|difficile|avancé/i.test(t)) || NIVEAUX[l.level] || l.level || '';
  return { cle, titre: l.title, niveau, duree, numero: num ? Number(num[1]) : null, corps: conteneur(arbre.enfants, etiquettes) };
}).sort((x, y) => (x.numero ?? 999) - (y.numero ?? 999));

const DESCRIPTION = 'NSI Python est un site gratuit de révision de la spécialité NSI (Python) pour le bac, en Première et en Terminale : ' + chapitres.length + ' chapitres de cours, plus de 100 exercices corrigés automatiquement, des fiches de synthèse, des épreuves chronométrées et une console Python exécutable dans le navigateur. Il est édité à titre non professionnel, sans publicité, sans compte ni cookie.';

// --- llms-full.txt : les cours en texte brut ---
const complet = [
  '# NSI Python : cours en texte brut',
  '',
  '> ' + DESCRIPTION,
  '',
  'Ce fichier reprend le texte des ' + chapitres.length + ' chapitres du cours affichés sur ' + SITE + '/ (section « Cours »). Il est généré automatiquement à partir du site : le site lui-même a besoin de JavaScript pour afficher ces cours. Les exemples de code sont en Python 3 (certains chapitres utilisent SQL). Droits réservés : les courtes citations avec le nom du site et un lien sont autorisées (voir ' + SITE + '/mentions-legales).',
  '',
  '## Sommaire',
  '',
  ...chapitres.map(c => '- ' + (c.numero != null ? 'Chapitre ' + c.numero + ' : ' : '') + c.titre + ' (' + c.niveau + ', ' + c.duree + ')'),
  '',
  ...chapitres.flatMap(c => ['## ' + (c.numero != null ? 'Chapitre ' + c.numero + ' : ' : '') + c.titre, '', ...c.corps.flatMap(b => [b, ''])]),
].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';

// --- llms.txt : description courte du site (proposition llmstxt.org) ---
const court = [
  '# NSI Python',
  '',
  '> ' + DESCRIPTION,
  '',
  'Le site est une application d\'une seule page : ses sections s\'ouvrent par des ancres (#cours, #exercices…). Les cours sont affichés par JavaScript ; leur texte complet est disponible sans JavaScript dans llms-full.txt. Le contenu est en français. Les courtes citations avec le nom du site et un lien sont les bienvenues. L\'accès aux cours et aux exercices est protégé par un mot de passe : sans lui, seuls ce fichier, les mentions légales, la politique de confidentialité et les licences sont lisibles.',
  '',
  '## Sections du site',
  '',
  '- [Accueil](' + SITE + '/) : présentation et accès à toutes les sections',
  '- [Cours](' + SITE + '/#cours) : ' + chapitres.length + ' chapitres, de Python de base aux graphes et à la programmation dynamique',
  '- [Exercices](' + SITE + '/#exercices) : ' + nbExercices + ' exercices par thème et par niveau, corrigés automatiquement dans le navigateur',
  '- [Cheat Sheet](' + SITE + '/#cheatsheet) : fiches de synthèse',
  '- [Console Python](' + SITE + '/#console) : console Python 3 exécutable dans le navigateur, sans installation',
  '- [Épreuves](' + SITE + '/#epreuves) : épreuves chronométrées pour s\'entraîner au bac',
  '- [Progression](' + SITE + '/#progression) : suivi de la progression, enregistré uniquement dans le navigateur',
  '',
  '## Texte intégral',
  '',
  '- [Cours en texte brut](' + SITE + '/llms-full.txt) : les ' + chapitres.length + ' chapitres en texte, lisibles sans JavaScript',
  '',
  '## Chapitres du cours',
  '',
  ...chapitres.map(c => '- ' + (c.numero != null ? 'Chapitre ' + c.numero + ' : ' : '') + c.titre + ' (' + c.niveau + ', ' + c.duree + ')'),
  '',
  '## Informations',
  '',
  '- [Mentions légales](' + SITE + '/mentions-legales) : éditeur, hébergeur, propriété intellectuelle',
  '- [Politique de confidentialité](' + SITE + '/confidentialite) : un seul cookie technique (accès par mot de passe), aucune donnée collectée à des fins de suivi',
  '- [Licences des composants tiers](' + SITE + '/THIRD_PARTY_NOTICES.txt)',
  '',
].join('\n');

writeFileSync(join(racine, 'llms-full.txt'), complet, 'utf8');
writeFileSync(join(racine, 'llms.txt'), court, 'utf8');
console.log('llms.txt : ' + court.length + ' caractères | llms-full.txt : ' + complet.length + ' caractères, ' + chapitres.length + ' chapitres, ' + nbExercices + ' exercices comptés');
