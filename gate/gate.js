/* Gate NSI Python : faux terminal (séquence de boot) puis saisie du mot de passe.
   Aucun secret dans ce fichier : la vérification se fait côté serveur (POST /api/auth). */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const out = $('out'), term = $('term'), win = $('win'), form = $('form'), pw = $('pw');
  const skipBtn = $('skip'), state = $('state'), sr = $('sr');

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let seen = false;
  try { seen = sessionStorage.getItem('nsi_intro') === '1'; } catch (_) {}

  let fast = reduce || seen;      // true : tout s'affiche instantanément (intro déjà vue, ou animations réduites)
  let ready = false, busy = false;
  const waiters = new Set();

  // Pause interrompable : « Passer » résout immédiatement toutes les pauses en cours.
  const sleep = (ms) => fast ? Promise.resolve() : new Promise((resolve) => {
    const end = () => { clearTimeout(t); waiters.delete(end); resolve(); };
    const t = setTimeout(end, ms);
    waiters.add(end);
  });
  const speedUp = () => { fast = true; [...waiters].forEach((f) => f()); };
  // Pause non interrompable pour le feedback d'authentification (toujours visible).
  const pause = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));

  // Annonce pour les lecteurs d'écran : le terminal animé n'est pas lu caractère par caractère,
  // seuls les moments utiles (prêt à saisir, erreur, accès autorisé) sont annoncés.
  const annoncer = (texte) => { sr.textContent = ''; setTimeout(() => { sr.textContent = texte; }, 50); };

  // Ajoute une ligne. `parts` : une chaîne ou une liste de [texte, classe]. textContent : jamais d'HTML injecté.
  function line(parts, cls = '') {
    const d = document.createElement('div');
    d.className = 'l ' + cls;
    [].concat(parts).forEach((p) => {
      const [text, c] = Array.isArray(p) ? p : [p];
      const s = document.createElement('span');
      if (c) s.className = c;
      s.textContent = text;
      d.append(s);
    });
    out.append(d);
    term.scrollTop = term.scrollHeight;
    return d;
  }

  // Commande tapée caractère par caractère, avec curseur clignotant.
  async function type(cmd) {
    const d = line([['~/nsi-python', 'path'], [' ❯ ', 'ok']]);
    const txt = document.createElement('span');
    const cur = Object.assign(document.createElement('span'), { className: 'cur' });
    d.append(txt, cur);
    for (const ch of cmd) { txt.textContent += ch; await sleep(30 + Math.random() * 45); }
    await sleep(250);
    cur.remove();
  }

  /* ---- Script de l'intro : [statut, message, pause après la ligne en ms] ---- */
  const LABEL = { ok: '[ OK ]', info: '[INFO]', warn: '[WARN]' };
  const STEPS = [
    ['info', 'nsi-boot 1.0, vérification de l’environnement', 350],
    ['ok', 'Python 3.12.1 détecté', 300],
    ['ok', 'Environnement virtuel .venv activé', 300],
    ['ok', 'Modules importés : math, random, sqlite3, collections', 450],
    ['ok', 'Ressources chargées : cours, exercices, épreuves', 600],
    ['ok', 'Kernel prêt, session 7f3a9c ouverte', 500],
    ['warn', 'Session verrouillée : authentification requise', 450],
  ];

  async function boot() {
    await type('python3 -m nsi.boot --terminale');
    for (const [kind, msg, wait] of STEPS) {
      line([[LABEL[kind], kind], ' ' + msg]);
      await sleep(wait);
    }
    // Information donnée avant la saisie : le cookie n'est posé qu'après un mot de passe correct (durée = TTL de lib/session.js)
    line('Une fois connecté, un cookie technique garde ta session ouverte 7 jours.', 'dim');
    line('Quel est le mot de passe du site ?', 'q');
    ready = true;
    skipBtn.hidden = true;                    // masque le bouton « Passer »
    form.hidden = false;
    try { sessionStorage.setItem('nsi_intro', '1'); } catch (_) {}
    pw.focus();
    pw.scrollIntoView({ block: 'nearest' });  // le champ reste visible, même avec le clavier du téléphone
    annoncer('Session verrouillée. Saisis le mot de passe du site, puis valide avec Entrée.');
  }

  /* ---- États erreur / succès ---- */
  function fail(msg) {
    line([['✗ ', 'err'], [msg, 'err']]);          // style stderr
    annoncer(msg);
    win.classList.remove('shake'); void win.offsetWidth; win.classList.add('shake');
    pw.value = ''; busy = false; pw.focus();      // le focus reste sur l'input
  }

  async function success() {
    pw.disabled = true;
    state.textContent = 'déverrouillé'; state.className = 'ok';
    annoncer('Accès autorisé, ouverture du site.');
    line([['[ OK ]', 'ok'], ' Accès autorisé, ouverture de la session']);
    const bar = line('');
    for (let i = 0; i <= 10; i++) {
      bar.textContent = `Chargement  [${'█'.repeat(i)}${'░'.repeat(10 - i)}] ${i * 10} %`;
      await pause(80);
    }
    document.body.classList.add('leave');          // fondu vers le site
    await pause(450);
    // Le cookie de session est posé : la même adresse renvoie maintenant le vrai site.
    if (location.pathname.startsWith('/gate')) location.replace('/' + location.search + location.hash);
    else location.reload();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = pw.value;
    if (!value || busy) return;
    busy = true;
    line([['❯ ', 'ok'], ['•'.repeat(Math.min(value.length, 24)), 'dim']]);
    let res, data = {};
    try {
      res = await fetch('/api/auth', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: value }),
      });
      data = await res.json().catch(() => ({}));
    } catch (_) {
      return fail('ConnectionError : serveur injoignable, vérifie ta connexion.');
    }
    if (res.ok && data.ok) return success();
    if (res.status === 429) return fail(`RateLimitError : trop de tentatives, réessaie dans ${data.retry || 60} s.`);
    if (res.status === 503) return fail('ConfigError : le serveur n’est pas configuré. Préviens l’éditeur du site.');
    if (res.status === 401) {
      return fail('PermissionError : [Errno 13] accès refusé, mot de passe incorrect' +
        (data.left ? ` (${data.left} essai${data.left > 1 ? 's' : ''} restant${data.left > 1 ? 's' : ''}).` : '.'));
    }
    fail(`ServerError : réponse inattendue (code ${res.status}), réessaie dans un instant.`);
  });

  skipBtn.addEventListener('click', speedUp);
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ready) speedUp(); });
  term.addEventListener('click', () => { if (ready && !getSelection().toString()) pw.focus(); });

  boot();
})();
