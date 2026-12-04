/* features.js : progression, mode épreuve chronométré et sujets de bac corrigés.
   Chargé après app.js : il s'appuie sur ses fonctions globales (loadState, saveState, openLesson,
   validateExercise, refreshCM, cmInstances) et sur les données de lessons.js, exercises.js et sujets-bac.js.
   Aucun innerHTML : toute l'interface est construite avec des nœuds DOM. */
(function () {
  'use strict';

  /* ---------- Petits outils ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const pad = n => String(n).padStart(2, '0');
  const plural = (n, un, plus) => n + ' ' + (n > 1 ? plus : un);

  // Crée un élément : h('div', { class: 'x', text: '...', onclick: fn }, enfant1, enfant2)
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    kids.flat(Infinity).forEach(kid => { if (kid != null && kid !== false) el.append(kid); });
    return el;
  }

  // Icône du sprite SVG (le même système que le reste du site)
  function icon(id) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#' + id);
    svg.append(use);
    return svg;
  }

  // Texte mis en forme -> nœuds DOM. Gère : paragraphes, listes "- ", `code`, **gras** et blocs ```...```
  function inline(text) {
    const frag = document.createDocumentFragment();
    text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).forEach(part => {
      if (!part) return;
      if (part[0] === '`') frag.append(h('code', { text: part.slice(1, -1) }));
      else if (part.slice(0, 2) === '**') frag.append(h('strong', { text: part.slice(2, -2) }));
      else frag.append(part);
    });
    return frag;
  }
  function renderRich(text) {
    const frag = document.createDocumentFragment();
    String(text || '').split(/```\w*\n([\s\S]*?)```/).forEach((part, i) => {
      if (i % 2 === 1) { // contenu d'un bloc de code
        frag.append(h('pre', { class: 'bac-code' }, h('code', { text: part.replace(/\n$/, '') })));
        return;
      }
      part.split(/\n{2,}/).map(p => p.trim()).filter(Boolean).forEach(block => {
        const lignes = block.split('\n');
        if (lignes.every(l => l.slice(0, 2) === '- ')) frag.append(h('ul', null, lignes.map(l => h('li', null, inline(l.slice(2))))));
        else frag.append(h('p', null, inline(block.replace(/\n/g, ' '))));
      });
    });
    return frag;
  }

  /* =====================================================================
     PROGRESSION : chapitres terminés, enregistrés dans localStorage
     (même préfixe que le reste de la progression, donc effacés par « Effacer la progression »)
     ===================================================================== */
  const KEY_DONE = 'chapters-done';
  const KEY_LAST = 'last-chapter';
  const chapters = () => (typeof CHAPTERS !== 'undefined' ? CHAPTERS : []);

  function doneIds() {
    const connus = new Set(chapters().map(c => c.id));
    const saved = loadState(KEY_DONE, []);
    return (Array.isArray(saved) ? saved : []).filter(id => connus.has(id));
  }
  const isDone = id => doneIds().includes(id);
  const percent = () => (chapters().length ? Math.round(doneIds().length / chapters().length * 100) : 0);

  function setDone(id, done) {
    const set = new Set(doneIds());
    if (done) set.add(id); else set.delete(id);
    saveState(KEY_DONE, Array.from(set));
    refreshProgress();
  }

  // Bouton « chapitre terminé » affiché au bas de chaque chapitre ouvert
  function syncDoneButton(btn) {
    const done = isDone(btn.dataset.chapter);
    btn.setAttribute('aria-pressed', String(done));
    btn.querySelector('span').textContent = done ? 'Chapitre terminé' : 'Marquer ce chapitre comme terminé';
  }
  function decorateReader(id) {
    const inner = $('#lesson-detail .lesson-inner');
    if (!inner || inner.querySelector('.lesson-done')) return !!inner;
    const btn = h('button', { type: 'button', class: 'lesson-done-btn', 'data-chapter': id, 'data-testid': 'lesson-done-btn',
      onclick: () => setDone(id, !isDone(id)) }, icon('i-circle-check'), h('span'));
    syncDoneButton(btn);
    inner.append(h('div', { class: 'lesson-done' }, h('p', { class: 'lesson-done-text', text: 'Tu as fini de lire ce chapitre ?' }), btn));
    return true;
  }
  function hookReader() {
    const ouvrir = window.openLesson;
    if (typeof ouvrir !== 'function') return;
    window.openLesson = function (id) {
      const res = ouvrir.apply(this, arguments);
      saveState(KEY_LAST, id);
      const ch = chapters().find(c => c.id === id), lecteur = $('#lesson-detail');
      // Nom accessible du panneau de lecture : le chapitre ouvert
      if (ch && lecteur) lecteur.setAttribute('aria-label', 'Chapitre ' + pad(ch.chapterNum) + ' : ' + ch.title.replace(/<[^>]+>/g, ''));
      if (!decorateReader(id)) setTimeout(() => decorateReader(id), 120);
      return res;
    };
  }

  function continueButton() {
    const tous = chapters();
    const dernier = tous.find(c => c.id === loadState(KEY_LAST, null));
    const cible = dernier || tous.find(c => !isDone(c.id));
    if (!cible) return null;
    return h('button', { type: 'button', class: 'prog-continue', 'data-testid': 'prog-continue', onclick: () => window.openLesson(cible.id) },
      icon('i-play'), (dernier ? 'Reprendre : ' : 'Commencer : ') + cible.title);
  }

  function chapterRow(c, done) {
    const toggle = h('button', { type: 'button', class: 'prog-toggle', 'aria-pressed': String(done), 'data-testid': 'prog-toggle-' + c.id,
      onclick: () => { setDone(c.id, !done); const nouveau = $('[data-testid="prog-toggle-' + c.id + '"]'); if (nouveau) nouveau.focus(); } },
      h('span', { class: 'prog-box' }, done ? icon('i-check') : null), h('span', { text: done ? 'Terminé' : 'À faire' }));
    return h('li', { class: 'prog-row' + (done ? ' is-done' : ''), 'data-testid': 'prog-row-' + c.id },
      h('button', { type: 'button', class: 'prog-open', onclick: () => window.openLesson(c.id) },
        h('span', { class: 'prog-num', text: pad(c.chapterNum) }), h('span', { class: 'prog-title', text: c.title.replace(/<[^>]+>/g, '') })),
      toggle);
  }

  function renderProgress() {
    const resume = $('#prog-summary'), liste = $('#prog-list');
    if (!resume || !liste) return;
    const tous = chapters(), done = new Set(doneIds()), pct = percent();
    const cartes = $$('.exercise-card'), exFaits = cartes.filter(c => c.classList.contains('done')).length;

    const remplissage = h('span', { class: 'prog-bar-fill' });
    remplissage.style.width = pct + '%';
    const suite = continueButton();
    resume.replaceChildren(
      h('div', { class: 'prog-pct', 'data-testid': 'prog-pct' }, h('span', { class: 'prog-pct-num', text: pct }), h('span', { class: 'prog-pct-sign', text: '%' })),
      h('div', { class: 'prog-main' },
        h('div', { class: 'prog-bar', role: 'progressbar', 'aria-label': 'Progression globale', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'data-testid': 'prog-bar' }, remplissage),
        h('p', { class: 'prog-line', text: plural(done.size, 'chapitre terminé', 'chapitres terminés') + ' sur ' + tous.length }),
        h('p', { class: 'prog-line prog-line-dim', text: plural(exFaits, 'exercice validé', 'exercices validés') + ' sur ' + cartes.length }),
        suite || h('p', { class: 'prog-line', text: 'Tous les chapitres sont terminés.' })));

    const groupes = [];
    tous.forEach(c => {
      let g = groupes.find(x => x.niveau === c.level);
      if (!g) groupes.push(g = { niveau: c.level, label: c.levelLabel, items: [] });
      g.items.push(c);
    });
    liste.replaceChildren(...groupes.map(g => h('section', { class: 'prog-group', 'aria-label': 'Niveau ' + g.label },
      h('div', { class: 'prog-group-head' },
        h('span', { class: 'card-level ' + (g.niveau === 'avance' ? 'difficile' : g.niveau), text: g.label }),
        h('span', { class: 'prog-group-count', text: g.items.filter(c => done.has(c.id)).length + ' / ' + g.items.length })),
      h('ul', { class: 'prog-rows' }, g.items.map(c => chapterRow(c, done.has(c.id)))))));
  }

  function refreshProgress() {
    const done = new Set(doneIds());
    $$('.side-ch').forEach(b => b.classList.toggle('is-done', done.has(b.dataset.ch)));
    $$('.lesson-done-btn').forEach(syncDoneButton);
    renderProgress();
  }

  /* =====================================================================
     MODE ÉPREUVE : minuteur, sujet de plusieurs exercices, correction à la fin
     Les vraies cartes d'exercice (éditeur, console, tests) sont déplacées dans la page de l'épreuve,
     puis remises à leur place à la sortie. Le code enregistré avant l'épreuve est sauvegardé puis restauré.
     ===================================================================== */
  const KEY_EXAM = 'exam-session';
  const NIVEAUX = { debutant: 'Débutant', intermediaire: 'Intermédiaire', difficile: 'Difficile' };
  let session = null;      // épreuve en cours { titre, ids, minutes, startedAt, endAt, backup, finished }
  let timerId = null;
  let correction = false;  // correction en cours
  let annonces = {};
  const emplacements = {}; // repère laissé dans la grille à la place d'une carte déplacée

  const carte = id => $('[data-testid="exercise-card-' + id + '"]');
  const titreExo = id => { const c = carte(id), t = c && $('.exercise-title', c); return t ? t.textContent.trim() : id; };
  function fmt(ms) {
    const s = Math.max(0, Math.round(ms / 1000)), hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60;
    return (hh ? hh + ':' + pad(mm) : pad(mm)) + ':' + pad(ss);
  }

  // Lecture / écriture du code d'un exercice (éditeur CodeMirror s'il est déjà affiché)
  const starter = id => { const ta = document.getElementById(id); return ta ? ta.defaultValue : ''; };
  function readCode(id) {
    if (typeof cmInstances !== 'undefined' && cmInstances[id]) return cmInstances[id].getValue();
    const saved = loadState('code-' + id, null);
    const ta = document.getElementById(id);
    return saved !== null ? saved : (ta ? ta.value : '');
  }
  function writeCode(id, valeur) {
    const ta = document.getElementById(id);
    if (ta) ta.value = valeur;
    if (typeof cmInstances !== 'undefined' && cmInstances[id]) cmInstances[id].setValue(valeur);
    saveState('code-' + id, valeur);
  }
  function resetCarte(id) {
    const rep = document.getElementById('report-' + id);
    if (rep) { rep.replaceChildren(); rep.className = 'test-report'; }
    const out = document.getElementById('out-' + id);
    if (out) { out.textContent = 'Appuie sur Exécuter'; out.className = 'mini-output empty'; out.removeAttribute('style'); }
  }

  const message = texte => { const m = $('#exam-msg'); if (m) m.textContent = texte; };

  function renderLobby() {
    const box = $('#exam-subjects');
    if (!box) return;
    const epreuves = window.EPREUVES || [];
    const sujets = epreuves.map((e, i) => ({ id: 'epreuve-' + (i + 1), titre: e[0], niveau: e[1], ids: e[2] }));
    if (epreuves.length) sujets.push({ id: 'mixte', titre: 'Sujet mixte', niveau: null, ids: null, desc: 'Un exercice tiré au hasard dans chaque épreuve.' });
    box.replaceChildren(...sujets.map(s => h('article', { class: 'exam-card', 'data-testid': 'exam-subject-' + s.id },
      h('div', { class: 'exam-card-top' }, s.niveau ? h('span', { class: 'card-level ' + s.niveau, text: NIVEAUX[s.niveau] || s.niveau }) : h('span', { class: 'card-level exam-mixed', text: 'Tirage au sort' }),
        h('span', { class: 'exam-card-count', text: plural(s.ids ? s.ids.length : epreuves.length, 'exercice', 'exercices') })),
      h('h3', { class: 'exam-card-title', text: s.titre }),
      s.ids ? h('ul', { class: 'exam-card-list' }, s.ids.map(id => h('li', { text: titreExo(id) }))) : h('p', { class: 'exam-card-desc', text: s.desc }),
      h('button', { type: 'button', class: 'exam-btn exam-btn-main', 'data-testid': 'exam-start-' + s.id, onclick: () => startExam(s) }, icon('i-timer'), 'Commencer'))));
  }

  function startExam(sujet) {
    const ids = sujet.ids ? sujet.ids.slice() : (window.EPREUVES || []).map(e => e[2][Math.floor(Math.random() * e[2].length)]);
    if (!ids.length || ids.some(id => !carte(id))) { message('Les exercices ne sont pas encore prêts, réessaie dans un instant.'); return; }
    message('');
    const minutes = Number($('#exam-duration').value) || 60;
    const maintenant = Date.now();
    session = {
      titre: sujet.titre, ids, minutes, startedAt: maintenant, endAt: maintenant + minutes * 60000, finished: false,
      // code présent avant l'épreuve : rendu à la sortie
      backup: ids.map(id => ({ id, code: readCode(id) }))
    };
    saveState(KEY_EXAM, session);
    enterRun();
    ids.forEach(id => { writeCode(id, starter(id)); resetCarte(id); }); // départ propre : énoncé d'origine
    window.scrollTo(0, 0);
  }

  function moveCards() {
    const box = $('#exam-cards');
    session.ids.forEach(id => {
      const c = carte(id);
      if (!c || c.parentNode === box) return;
      emplacements[id] = document.createComment('epreuve-' + id);
      c.replaceWith(emplacements[id]);
      box.append(c);
      c.classList.add('in');
      c.hidden = false;
      c.style.removeProperty('display'); // une carte masquée par un filtre de la grille doit rester visible ici
    });
    requestAnimationFrame(() => session && session.ids.forEach(id => { if (typeof refreshCM === 'function') refreshCM(id); }));
  }

  function enterRun() {
    document.body.classList.add('exam-run');
    document.body.classList.remove('exam-result');
    $('#exam-lobby').hidden = true;
    $('#exam-result').hidden = true;
    $('#exam-run').hidden = false;
    $('#exam-title').textContent = session.titre;
    moveCards();
    $('#exam-nav').replaceChildren(...session.ids.map((id, i) => h('button', { type: 'button', class: 'exam-chip', 'data-testid': 'exam-nav-' + (i + 1),
      onclick: () => { const c = carte(id); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, 'Exercice ' + (i + 1))));
    annonces = {};
    clearInterval(timerId);
    tick();
    timerId = setInterval(tick, 1000);
  }

  function tick() {
    if (!session || session.finished) return;
    const reste = session.endAt - Date.now();
    const t = $('#exam-timer');
    t.textContent = fmt(reste);
    t.classList.toggle('warn', reste <= 10 * 60000 && reste > 60000);
    t.classList.toggle('danger', reste <= 60000);
    // Annonces pour les lecteurs d'écran (le minuteur lui-même n'est pas lu chaque seconde)
    [[10, '10 minutes'], [5, '5 minutes'], [1, 'une minute']].forEach(([m, texte]) => {
      if (session.minutes > m * 2 && reste <= m * 60000 && !annonces[m]) { annonces[m] = true; $('#exam-live').textContent = 'Il reste ' + texte + '.'; }
    });
    if (reste <= 0) finishExam('time');
  }

  async function finishExam(raison) {
    if (!session || correction) return;
    correction = true;
    clearInterval(timerId);
    const duree = Math.min(Date.now(), session.endAt) - session.startedAt;
    $('#exam-run').hidden = true;
    document.body.classList.remove('exam-run');
    document.body.classList.add('exam-result');
    renderResult(null, duree, raison); // message « correction en cours »
    const resultats = [];
    for (const id of session.ids) {
      try { await window.validateExercise(id); } catch (e) { /* on passe à l'exercice suivant */ }
      const rep = document.getElementById('report-' + id);
      const total = rep ? rep.querySelectorAll('.test-item').length : 0;
      const echecs = rep ? rep.querySelectorAll('.test-item.fail').length : 0;
      resultats.push({ id, ok: total > 0 && echecs === 0, reussis: total - echecs, total });
      const sol = document.getElementById('solution-' + id);
      if (sol) sol.classList.add('open'); // la solution s'affiche sous chaque exercice
    }
    session.finished = true;
    saveState(KEY_EXAM, session);
    correction = false;
    renderResult(resultats, duree, raison);
    refreshProgress();
  }

  function renderResult(resultats, duree, raison) {
    const box = $('#exam-result');
    box.hidden = false;
    const titre = raison === 'time' ? 'Temps écoulé' : 'Épreuve terminée';
    if (!resultats) {
      box.replaceChildren(h('h3', { class: 'exam-result-title', text: titre }), h('p', { class: 'exam-result-note', role: 'status', text: 'Correction automatique en cours...' }));
      return;
    }
    const bons = resultats.filter(r => r.ok).length;
    box.replaceChildren(
      h('h3', { class: 'exam-result-title', text: titre }),
      h('p', { class: 'exam-score', 'data-testid': 'exam-score' }, h('span', { class: 'exam-score-num', text: bons + ' / ' + resultats.length }),
        h('span', { class: 'exam-score-label', text: ' exercices réussis aux tests automatiques' })),
      h('ul', { class: 'exam-result-list' }, resultats.map((r, i) => h('li', { class: r.ok ? 'is-ok' : 'is-ko' },
        h('button', { type: 'button', class: 'exam-result-link', onclick: () => { const c = carte(r.id); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
          'Exercice ' + (i + 1) + ' : ' + titreExo(r.id)),
        h('span', { class: 'exam-result-tests', text: r.total ? r.reussis + ' / ' + r.total + ' tests' : 'non évalué' })))),
      h('p', { class: 'exam-result-note', text: 'Temps utilisé : ' + fmt(duree) + '. La solution est affichée sous chaque exercice : compare-la avec ton code.' }),
      h('div', { class: 'exam-result-actions' },
        h('button', { type: 'button', class: 'exam-btn exam-btn-main', 'data-testid': 'exam-exit', onclick: exitExam }, 'Quitter l\'épreuve')));
  }

  // Rend les cartes à la grille, restaure le code d'avant l'épreuve puis revient à l'accueil des épreuves
  function exitExam() {
    if (!session) return;
    clearInterval(timerId);
    session.backup.forEach(b => {
      writeCode(b.id, b.code);
      resetCarte(b.id);
      const aide = document.getElementById('hint-' + b.id), sol = document.getElementById('solution-' + b.id);
      if (aide) aide.classList.toggle('open', !!loadState('hint-' + b.id, false));
      if (sol) sol.classList.toggle('open', !!loadState('solution-' + b.id, false));
      const c = carte(b.id);
      if (c && emplacements[b.id] && emplacements[b.id].parentNode) emplacements[b.id].replaceWith(c);
      delete emplacements[b.id];
    });
    try { localStorage.removeItem(STORAGE_PREFIX + KEY_EXAM); } catch (e) { /* stockage indisponible */ }
    session = null;
    document.body.classList.remove('exam-run', 'exam-result');
    $('#exam-run').hidden = true;
    $('#exam-result').hidden = true;
    $('#exam-lobby').hidden = false;
    $('#exam-cards').replaceChildren();
    refreshProgress();
  }

  function confirmFinish() {
    if (session && !session.finished && window.confirm('Terminer l\'épreuve maintenant ? La correction s\'affichera.')) finishExam('fin');
  }

  // Épreuve interrompue par un rechargement de la page : on la reprend (ou on la corrige si le temps est écoulé)
  function resumeExam() {
    const saved = loadState(KEY_EXAM, null);
    if (!saved || !Array.isArray(saved.ids)) return;
    if (!saved.ids.every(id => carte(id))) { try { localStorage.removeItem(STORAGE_PREFIX + KEY_EXAM); } catch (e) { /* rien */ } return; }
    session = saved;
    const etaitFinie = session.finished;
    session.finished = false;
    enterRun();
    if (etaitFinie || Date.now() >= session.endAt) finishExam(etaitFinie ? 'fin' : 'time');
    setTimeout(() => { if (typeof window.navTo === 'function') window.navTo('epreuves'); }, 0);
  }

  /* =====================================================================
     SUJETS DE BAC CORRIGÉS : affichage de BAC_SUJETS (voir sujets-bac.js)
     ===================================================================== */
  function lienPdf(url, libelle) {
    if (!/^https?:\/\//.test(url || '')) return null;
    return h('a', { class: 'bac-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('i-file-text'), libelle);
  }

  function blocExercice(sujet, ex, i) {
    const idCorrige = 'bac-' + String(sujet.id).replace(/\s+/g, '-') + '-corrige-' + (ex.numero || i + 1);
    const corrige = h('div', { class: 'bac-corrige', id: idCorrige, hidden: true }, renderRich(ex.corrige));
    const libelle = h('span', { text: 'Voir le corrigé' });
    const bouton = h('button', { type: 'button', class: 'bac-toggle', 'aria-expanded': 'false', 'aria-controls': idCorrige,
      onclick: () => {
        const ouvrir = corrige.hidden;
        corrige.hidden = !ouvrir;
        bouton.setAttribute('aria-expanded', String(ouvrir));
        libelle.textContent = ouvrir ? 'Masquer le corrigé' : 'Voir le corrigé';
      } }, icon('i-lock-open'), libelle);
    return h('article', { class: 'bac-ex' },
      h('h4', { class: 'bac-ex-title' }, 'Exercice ' + (ex.numero || i + 1) + (ex.titre ? ' : ' + ex.titre : ''), ex.points ? h('small', { text: ' ' + plural(ex.points, 'point', 'points') }) : null),
      (ex.themes || []).length ? h('div', { class: 'bac-tags' }, ex.themes.map(t => h('span', { class: 'bac-tag', text: t }))) : null,
      h('div', { class: 'bac-enonce' }, renderRich(ex.enonce)),
      bouton, corrige);
  }

  function carteSujet(s) {
    const titre = ['Bac ' + s.annee, s.session, s.centre, s.jour].filter(Boolean).join(' · ');
    const liens = s.lien ? [lienPdf(s.lien.sujet, 'Sujet officiel (PDF)'), lienPdf(s.lien.corrige, 'Corrigé officiel (PDF)')].filter(Boolean) : [];
    return h('details', { class: 'bac-item', 'data-testid': 'bac-sujet-' + s.id },
      h('summary', { class: 'bac-summary' },
        h('span', { class: 'bac-summary-title', text: titre }),
        h('span', { class: 'bac-tags' }, [s.duree].concat(s.themes || []).filter(Boolean).map(t => h('span', { class: 'bac-tag', text: t })))),
      h('div', { class: 'bac-body' }, liens.length ? h('div', { class: 'bac-links' }, liens) : null, (s.exercices || []).map((ex, i) => blocExercice(s, ex, i))));
  }

  function renderBac() {
    const liste = $('#bac-list'), filtres = $('#bac-filters');
    if (!liste || !filtres) return;
    const data = (Array.isArray(window.BAC_SUJETS) ? window.BAC_SUJETS : []).slice().sort((a, b) => b.annee - a.annee);
    if (!data.length) {
      filtres.replaceChildren();
      liste.replaceChildren(h('p', { class: 'bac-empty', 'data-testid': 'bac-empty', text: 'Aucun sujet corrigé pour le moment. Les sujets des années précédentes seront ajoutés ici, avec leur corrigé.' }));
      return;
    }
    const annees = Array.from(new Set(data.map(s => s.annee)));
    let choix = 'toutes';
    const dessiner = () => {
      filtres.replaceChildren(...['toutes'].concat(annees).map(a => h('button', { type: 'button', class: 'filter-btn' + (a === choix ? ' active' : ''),
        'aria-pressed': String(a === choix), onclick: () => { choix = a; dessiner(); } }, a === 'toutes' ? 'Toutes les années' : String(a))));
      liste.replaceChildren(...data.filter(s => choix === 'toutes' || s.annee === choix).map(carteSujet));
    };
    dessiner();
  }

  /* ---------- Éditeurs de code : nom accessible ----------
     Chaque zone de saisie de code (celle de l'exercice, puis celle que CodeMirror crée à son affichage)
     reçoit un aria-label qui dit à quel exercice elle appartient. */
  function labelEditors() {
    $$('textarea').forEach(ta => {
      if (ta.getAttribute('aria-label') || (ta.labels && ta.labels.length)) return;
      const carte = ta.closest('.exercise-card'), titre = carte && $('.exercise-title', carte);
      let nom = 'Éditeur de code';
      if (titre) nom += ' de l\'exercice : ' + titre.textContent.trim();
      else if (ta.closest('#section-console')) nom = 'Éditeur de code de la console Python';
      ta.setAttribute('aria-label', nom);
    });
  }
  function watchEditors() {
    labelEditors();
    let attente = false;
    const obs = new MutationObserver(() => {
      if (attente) return;
      attente = true;
      requestAnimationFrame(() => { attente = false; labelEditors(); });
    });
    ['#section-exercices', '#section-console', '#exam-cards'].forEach(sel => { const n = $(sel); if (n) obs.observe(n, { childList: true, subtree: true }); });
  }

  /* ---------- Démarrage ---------- */
  function init() {
    hookReader();
    watchEditors();
    renderLobby();
    renderBac();
    refreshProgress();
    const fin = $('#exam-finish');
    if (fin) fin.addEventListener('click', confirmFinish);
    // La page Progression se remet à jour chaque fois qu'on l'ouvre
    const sectionProg = $('#section-progression');
    if (sectionProg) new MutationObserver(() => { if (sectionProg.classList.contains('is-view')) renderProgress(); })
      .observe(sectionProg, { attributes: true, attributeFilter: ['class'] });
    // Plusieurs onglets ouverts : la progression reste synchronisée
    window.addEventListener('storage', e => { if (e.key && e.key.indexOf(STORAGE_PREFIX) === 0) refreshProgress(); });
    resumeExam();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // Utilisé par les boutons de saut de la page Épreuves (data-click="scrollToId('...')")
  window.scrollToId = function (id) {
    const cible = document.getElementById(id);
    if (cible) cible.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // Exposé pour les tests et pour d'éventuels boutons ailleurs dans le site
  window.NSIProgress = { isDone, setDone, percent };
})();
