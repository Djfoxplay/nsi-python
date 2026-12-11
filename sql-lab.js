/* sql-lab.js : Bac à sable SQL

   Chaque visiteur crée ses propres bases de données SQLite. Elles sont stockées dans le
   navigateur (IndexedDB, base « nsi-sql-lab »), sur son appareil : rien n'est envoyé à un
   serveur, et personne d'autre ne peut les voir. Le moteur est le module sqlite3 de Python
   (Pyodide), déjà chargé pour la console : voir l'op « sqllab » dans pyodide-worker.js.

   Principe d'une exécution : on relit les octets de la base dans IndexedDB, le worker les
   charge en mémoire, exécute les instructions, puis renvoie les nouveaux octets seulement si
   quelque chose a changé. Si une instruction échoue, rien n'est enregistré : le script est
   « tout ou rien », et la base ne peut pas rester à moitié modifiée.

   Dépend de app.js : pyCall() et pyEverReady (pont vers le worker Python).
   Pas d'innerHTML : tout le contenu saisi par l'élève passe par textContent. */
(function () {
  'use strict';

  const root = document.getElementById('lab');
  if (!root) return;

  // ------------------------------------------------------------------ réglages
  const DB_NAME = 'nsi-sql-lab';
  const DB_VERSION = 1;
  const MAX_BYTES = 5 * 1024 * 1024; // taille maximale d'une base (le worker applique la même limite)
  const MAX_BASES = 20;
  const MAX_NAME = 40;
  const MAGIC = 'SQLite format 3\u0000'; // les 16 premiers octets de tout fichier SQLite

  // ------------------------------------------------------------------ bases de départ
  const MODELES = {
    vide: {
      nom: 'Ma base',
      sql: '',
      brouillon: '-- Écris tes instructions SQL ici, puis Ctrl+Entrée pour les exécuter.\n' +
        'CREATE TABLE exemple (\n  id INTEGER PRIMARY KEY,\n  nom TEXT NOT NULL\n);\n'
    },
    classe: {
      nom: 'Ma classe',
      sql: [
        'CREATE TABLE eleves (id INTEGER PRIMARY KEY, prenom TEXT NOT NULL, nom TEXT NOT NULL, classe TEXT NOT NULL);',
        'CREATE TABLE matieres (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, coefficient INTEGER NOT NULL DEFAULT 1);',
        'CREATE TABLE notes (id INTEGER PRIMARY KEY, eleve_id INTEGER NOT NULL REFERENCES eleves(id),',
        '  matiere_id INTEGER NOT NULL REFERENCES matieres(id), note REAL NOT NULL);',
        "INSERT INTO eleves (id, prenom, nom, classe) VALUES (1, 'Camille', 'Martin', 'T1'), (2, 'Yanis', 'Benali', 'T1'),",
        "  (3, 'Lina', 'Dupont', 'T2'), (4, 'Hugo', 'Garcia', 'T2'), (5, 'Inès', 'Moreau', 'T1'), (6, 'Noah', 'Lambert', 'T2');",
        "INSERT INTO matieres (id, nom, coefficient) VALUES (1, 'NSI', 4), (2, 'Mathématiques', 4), (3, 'Philosophie', 2);",
        'INSERT INTO notes (eleve_id, matiere_id, note) VALUES',
        '  (1, 1, 16.5), (1, 2, 14), (1, 3, 12), (2, 1, 13), (2, 2, 15.5), (2, 3, 10),',
        '  (3, 1, 18), (3, 2, 16), (3, 3, 14.5), (4, 1, 9.5), (4, 2, 11), (4, 3, 13),',
        '  (5, 1, 15), (5, 2, 12.5), (5, 3, 16), (6, 1, 11), (6, 2, 8.5), (6, 3, 12);'
      ].join('\n'),
      brouillon: '-- Moyenne de chaque élève (Ctrl+Entrée pour exécuter)\n' +
        'SELECT eleves.prenom, ROUND(AVG(notes.note), 1) AS moyenne\n' +
        'FROM eleves\nJOIN notes ON notes.eleve_id = eleves.id\n' +
        'GROUP BY eleves.id\nORDER BY moyenne DESC;\n'
    },
    biblio: {
      nom: 'Ma bibliothèque',
      sql: [
        'CREATE TABLE auteurs (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, pays TEXT NOT NULL, naissance INTEGER);',
        'CREATE TABLE livres (id INTEGER PRIMARY KEY, titre TEXT NOT NULL, annee INTEGER, genre TEXT,',
        '  auteur_id INTEGER NOT NULL REFERENCES auteurs(id));',
        "INSERT INTO auteurs (id, nom, pays, naissance) VALUES (1, 'Victor Hugo', 'France', 1802), (2, 'Jules Verne', 'France', 1828),",
        "  (3, 'Albert Camus', 'France', 1913), (4, 'Marguerite Duras', 'France', 1914), (5, 'Molière', 'France', 1622),",
        "  (6, 'Gabriel García Márquez', 'Colombie', 1927);",
        'INSERT INTO livres (titre, annee, genre, auteur_id) VALUES',
        "  ('Les Misérables', 1862, 'Roman', 1), ('Les Contemplations', 1856, 'Poésie', 1),",
        "  ('Voyage au centre de la Terre', 1864, 'Aventure', 2), ('De la Terre à la Lune', 1865, 'Aventure', 2),",
        "  ('L''Étranger', 1942, 'Roman', 3), ('La Peste', 1947, 'Roman', 3),",
        "  ('L''Amant', 1984, 'Roman', 4), ('Moderato cantabile', 1958, 'Roman', 4),",
        "  ('Tartuffe', 1664, 'Théâtre', 5), ('Le Misanthrope', 1666, 'Théâtre', 5),",
        "  ('Cent ans de solitude', 1967, 'Roman', 6), ('Chronique d''une mort annoncée', 1981, 'Roman', 6);"
      ].join('\n'),
      brouillon: '-- Les livres avec leur auteur, du plus ancien au plus récent\n' +
        'SELECT livres.titre, livres.annee, auteurs.nom\n' +
        'FROM livres\nJOIN auteurs ON auteurs.id = livres.auteur_id\n' +
        'ORDER BY livres.annee;\n'
    }
  };

  // ------------------------------------------------------------------ petits outils DOM
  const $ = id => document.getElementById(id);

  // h('div', { class: 'x', 'data-id': 3 }, enfant1, 'texte', ...) : jamais d'innerHTML
  function h(tag, attrs, ...enfants) {
    const n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(k => {
        const v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') n.className = v;
        else if (k === 'value') n.value = v;
        else n.setAttribute(k, v === true ? '' : String(v));
      });
    }
    enfants.flat().forEach(e => { if (e != null && e !== false) n.append(e.nodeType ? e : document.createTextNode(String(e))); });
    return n;
  }

  function ico(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + id);
    svg.append(use);
    return svg;
  }

  function bouton(libelle, action, icone, classe, donnees) {
    return h('button', Object.assign({ type: 'button', class: 'icon-btn lab-btn' + (classe ? ' ' + classe : ''), 'data-lab': action, 'data-testid': 'lab-' + action }, donnees || {}),
      icone ? ico(icone) : null, ' ', libelle);
  }

  // Nom de table ou de colonne entre guillemets, sans risque d'injection (les guillemets sont doublés)
  const ident = nom => '"' + String(nom).replace(/"/g, '""') + '"';
  // Version lisible pour les exemples proposés : guillemets seulement si c'est nécessaire
  const MOTS_SQL = new Set(['select', 'from', 'where', 'order', 'group', 'table', 'index', 'values', 'key', 'default', 'primary', 'references', 'check', 'unique', 'limit', 'join', 'on', 'as', 'by', 'in', 'is', 'not', 'null', 'and', 'or', 'set', 'update', 'delete', 'insert', 'into', 'create', 'drop', 'alter']);
  const identSimple = nom => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(nom) && !MOTS_SQL.has(nom.toLowerCase())) ? nom : ident(nom);

  const plur = (n, un, plusieurs) => n + ' ' + (n > 1 ? plusieurs : un);

  function fmtTaille(n) {
    if (n < 1024) return n + ' o';
    if (n < 1024 * 1024) return (n / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' Ko';
    return (n / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' Mo';
  }

  function fmtDate(t) {
    try { return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(t)); }
    catch (_) { return ''; }
  }

  const uneLigne = s => s.replace(/\s+/g, ' ').trim();
  const copie = o => JSON.parse(JSON.stringify(o));
  const nbTables = schema => schema.filter(t => t.type === 'table').length;

  function nouvelId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function nettoyerNom(nom) {
    const n = String(nom || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    return n || 'Ma base';
  }

  function nomUnique(nom, ignorerId) {
    const pris = new Set(bases.filter(b => b.id !== ignorerId).map(b => b.name.toLowerCase()));
    if (!pris.has(nom.toLowerCase())) return nom;
    for (let i = 2; i < 100; i++) {
      const suffixe = ' ' + i;
      const essai = nom.slice(0, MAX_NAME - suffixe.length) + suffixe;
      if (!pris.has(essai.toLowerCase())) return essai;
    }
    return nom;
  }

  function nomDeFichier(nom) {
    const s = nom.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return (s || 'base') + '.sqlite';
  }

  // ------------------------------------------------------------------ messages d'erreur en français
  // SQLite répond en anglais. On traduit les erreurs les plus courantes et on garde le
  // message d'origine en dessous : savoir le lire fait aussi partie de l'apprentissage.
  function traduire(msg) {
    let m;
    msg = String(msg);
    if ((m = msg.match(/^near "([\s\S]*)": syntax error$/))) return 'Erreur de syntaxe près de « ' + m[1] + ' ». Vérifie l\'orthographe des mots-clés, les virgules et les parenthèses.';
    if (/^incomplete input$/.test(msg)) return 'La requête est incomplète : il manque probablement la fin (une condition, une parenthèse, un point-virgule).';
    if ((m = msg.match(/^no such table: (?:main\.)?(.+)$/))) return 'La table « ' + m[1] + ' » n\'existe pas. Vérifie son nom dans la liste des tables.';
    if ((m = msg.match(/^no such column: (.+)$/))) return 'La colonne « ' + m[1] + ' » n\'existe pas. Vérifie son nom dans la liste des tables.';
    if ((m = msg.match(/^no such function: (.+)$/))) return 'La fonction « ' + m[1] + ' » n\'existe pas. Vérifie son orthographe (COUNT, SUM, AVG, MIN, MAX, ROUND, UPPER...).';
    if ((m = msg.match(/^table (.+) has no column named (.+)$/))) return 'La table « ' + m[1] + ' » n\'a pas de colonne « ' + m[2] + ' ».';
    if ((m = msg.match(/^table (.+) has (\d+) columns? but (\d+) values? were supplied$/))) return 'La table « ' + m[1] + ' » a ' + plur(+m[2], 'colonne', 'colonnes') + ' mais tu fournis ' + plur(+m[3], 'valeur', 'valeurs') + '. Liste les colonnes après le nom de la table pour choisir lesquelles remplir.';
    if ((m = msg.match(/^(\d+) values? for (\d+) columns?$/))) return 'Tu donnes ' + plur(+m[1], 'valeur', 'valeurs') + ' pour ' + plur(+m[2], 'colonne', 'colonnes') + '.';
    if ((m = msg.match(/^UNIQUE constraint failed: (.+)$/))) return 'Cette valeur existe déjà dans ' + m[1] + ' : cette colonne doit être unique (clé primaire ou UNIQUE).';
    if ((m = msg.match(/^NOT NULL constraint failed: (.+)$/))) return 'La colonne ' + m[1] + ' ne peut pas rester vide (NOT NULL).';
    if (/^FOREIGN KEY constraint failed$/.test(msg)) return 'Clé étrangère non respectée : la valeur ne correspond à aucune ligne de la table référencée, ou d\'autres lignes en dépendent encore.';
    if ((m = msg.match(/^CHECK constraint failed: (.+)$/))) return 'Une règle CHECK n\'est pas respectée : ' + m[1] + '.';
    if ((m = msg.match(/^(table|index|view|trigger) (.+) already exists$/))) return 'Cet objet existe déjà : ' + m[1] + ' « ' + m[2] + ' ». Choisis un autre nom, ou ajoute IF NOT EXISTS.';
    if ((m = msg.match(/^ambiguous column name: (.+)$/))) return 'La colonne « ' + m[1] + ' » existe dans plusieurs tables : écris table.colonne pour préciser laquelle.';
    if ((m = msg.match(/^misuse of aggregate(?: function)?:? ?(\w+)\(/))) return 'La fonction d\'agrégation ' + m[1] + ' est mal placée : elle ne va pas dans un WHERE, utilise HAVING ou une sous-requête.';
    if ((m = msg.match(/^unrecognized token: "?([\s\S]*?)"?$/))) return 'Texte non reconnu : ' + m[1] + '. Il manque peut-être une apostrophe fermante autour d\'un texte.';
    if (/^database or disk is full$/.test(msg)) return 'Cette base a atteint la taille maximale (' + fmtTaille(MAX_BYTES) + ').';
    if (/^interrupted$/.test(msg)) return 'La requête a été arrêtée car elle dure trop longtemps (4 secondes maximum). Vérifie qu\'elle ne tourne pas à l\'infini, par exemple une récursion sans condition d\'arrêt.';
    if (/^not authorized$/.test(msg)) return 'Cette instruction n\'est pas autorisée dans le bac à sable.';
    if (/^file is not a database$/.test(msg)) return 'Ce fichier n\'est pas une base SQLite lisible.';
    if (/^datatype mismatch$/.test(msg)) return 'Le type de la valeur ne correspond pas à celui de la colonne.';
    return msg;
  }

  // ------------------------------------------------------------------ stockage (IndexedDB)
  // Deux magasins : « bases » (nom, dates, schéma, brouillon : léger, listé au démarrage) et
  // « blobs » (les octets SQLite, lus seulement quand on en a besoin). Si le navigateur refuse
  // IndexedDB (navigation privée stricte, stockage bloqué), on garde tout en mémoire le temps
  // de la visite et on prévient l'élève.
  const store = (function () {
    let ouverture = null;
    let enMemoire = false;
    const mem = { metas: new Map(), blobs: new Map() };

    const req = r => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
    const fini = t => new Promise((ok, ko) => { t.oncomplete = () => ok(); t.onerror = () => ko(t.error); t.onabort = () => ko(t.error || new Error('transaction annulée')); });

    async function db() {
      if (enMemoire) return null;
      if (!ouverture) {
        ouverture = new Promise((ok, ko) => {
          if (!window.indexedDB) { ko(new Error('IndexedDB indisponible')); return; }
          let rq;
          try { rq = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { ko(e); return; }
          rq.onupgradeneeded = () => {
            const d = rq.result;
            if (!d.objectStoreNames.contains('bases')) d.createObjectStore('bases', { keyPath: 'id' });
            if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { keyPath: 'id' });
          };
          rq.onsuccess = () => { rq.result.onversionchange = () => rq.result.close(); ok(rq.result); };
          rq.onerror = () => ko(rq.error);
          rq.onblocked = () => ko(new Error('Ouverture bloquée par un autre onglet'));
        });
      }
      try { return await ouverture; } catch (_) { enMemoire = true; return null; }
    }

    return {
      persistant: () => !enMemoire,
      async init() { await db(); },
      async list() {
        const d = await db();
        if (!d) return Array.from(mem.metas.values());
        return req(d.transaction('bases').objectStore('bases').getAll());
      },
      async getBytes(id) {
        const d = await db();
        if (!d) return mem.blobs.get(id) || null;
        const rec = await req(d.transaction('blobs').objectStore('blobs').get(id));
        return rec && rec.bytes ? rec.bytes : null;
      },
      // bytes === undefined : on ne touche pas aux octets (mise à jour du nom ou du brouillon)
      async put(meta, bytes) {
        const d = await db();
        if (!d) {
          mem.metas.set(meta.id, copie(meta));
          if (bytes !== undefined) mem.blobs.set(meta.id, bytes);
          return;
        }
        const t = d.transaction(['bases', 'blobs'], 'readwrite');
        t.objectStore('bases').put(copie(meta));
        if (bytes !== undefined) t.objectStore('blobs').put({ id: meta.id, bytes: bytes });
        await fini(t);
      },
      async remove(id) {
        const d = await db();
        if (!d) { mem.metas.delete(id); mem.blobs.delete(id); return; }
        const t = d.transaction(['bases', 'blobs'], 'readwrite');
        t.objectStore('bases').delete(id);
        t.objectStore('blobs').delete(id);
        await fini(t);
      }
    };
  })();

  // ------------------------------------------------------------------ état
  let bases = [];        // fiches (sans les octets), la plus récemment modifiée d'abord
  let current = null;    // fiche de la base ouverte
  let cm = null;         // éditeur CodeMirror
  let busy = false;
  let mode = null;       // null | 'rename' | 'delete' (barre d'actions de la base)
  let undo = null;       // { id, bytes, schema, size } : état avant la dernière modification
  let chargement = false; // vrai pendant cm.setValue (pour ne pas enregistrer un brouillon vide)
  let brouillonTimer = null;
  let initialise = false;
  let onglet = 'requetes'; // 'requetes' | 'tables'
  let tableVue = null;     // table affichée dans l'onglet Tables
  let vueCache = null;     // { cle, res } : évite de relancer Python tant que la base n'a pas changé
  let jetonVue = 0;        // ignore une réponse arrivée trop tard (l'élève a changé de table entre temps)
  const LIMITE_VUE = 200;  // lignes affichées dans l'onglet Tables
  let alerteTemporaire = false; // message d'attente affiché dans la bannière (aucune base ouverte, donc pas de zone de résultats)

  // ------------------------------------------------------------------ messages
  function alerte(texte, type) {
    const a = $('lab-alert');
    a.textContent = texte || '';
    a.hidden = !texte;
    a.className = 'lab-alert' + (type ? ' lab-alert-' + type : '');
  }

  function statut(texte) {
    const zone = $('lab-results');
    zone.replaceChildren(h('p', { class: 'lab-status', 'data-testid': 'lab-status' }, texte));
  }

  function setBusy(v) {
    busy = v;
    root.classList.toggle('is-busy', v);
    root.setAttribute('aria-busy', String(v));
    const run = $('lab-run');
    if (run) { run.disabled = v; run.replaceChildren(ico('i-play'), ' ', v ? 'Exécution...' : 'Exécuter'); }
    majAnnuler();
  }

  // ------------------------------------------------------------------ appel du moteur SQL
  async function moteur(bytes, code, modeOp, silencieux) {
    if (typeof pyCall !== 'function') throw new Error('Le moteur Python n\'est pas disponible sur cette page.');
    const premiere = typeof pyEverReady !== 'undefined' && !pyEverReady;
    const attente = texte => {
      if (silencieux) return;
      if (current) statut(texte);
      else { alerte(texte, 'info'); alerteTemporaire = true; }
    };
    if (premiere) attente('Chargement de Python (environ 10 Mo, une seule fois)...');
    return pyCall('sqllab', { bytes: bytes || null, code: code || '', mode: modeOp },
      { anchor: $('lab-editor'), onStart: () => attente(premiere ? 'Préparation...' : 'Exécution...') });
  }

  // ------------------------------------------------------------------ affichage : liste des bases
  function afficherBases() {
    const ul = $('lab-bases');
    ul.replaceChildren(...bases.map(b => {
      const actif = current && current.id === b.id;
      const bt = h('button', { type: 'button', class: 'lab-base' + (actif ? ' active' : ''), 'data-lab': 'open', 'data-id': b.id, 'data-testid': 'lab-base-item', 'aria-current': actif ? 'true' : null },
        h('span', { class: 'lab-base-name' }, b.name),
        h('span', { class: 'lab-base-meta' }, plur(b.tables || 0, 'table', 'tables') + ', ' + fmtTaille(b.size || 0) + ', ' + fmtDate(b.updatedAt)));
      return h('li', null, bt);
    }));
    $('lab-bases-empty').hidden = bases.length > 0;
    $('lab-count').textContent = bases.length + '/' + MAX_BASES;
  }

  async function afficherStockage() {
    const total = bases.reduce((s, b) => s + (b.size || 0), 0);
    $('lab-storage').textContent = 'Tes bases occupent ' + fmtTaille(total) + ' sur cet appareil.';
    const bt = $('lab-persist');
    bt.hidden = true;
    if (!store.persistant()) return;
    try {
      if (navigator.storage && navigator.storage.persisted && navigator.storage.persist) {
        bt.hidden = await navigator.storage.persisted();
      }
    } catch (_) { /* on laisse le bouton caché */ }
  }

  // ------------------------------------------------------------------ affichage : barre d'actions
  function afficherBarre() {
    const bar = $('lab-bar');
    bar.replaceChildren();
    if (!current) return;
    if (mode === 'rename') {
      const champ = h('input', { class: 'lab-input lab-rename', type: 'text', maxlength: MAX_NAME, 'aria-label': 'Nouveau nom de la base', 'data-testid': 'lab-rename-input', value: current.name });
      champ.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); garde(ACTIONS['rename-ok']); }
        if (e.key === 'Escape') { mode = null; afficherBarre(); }
      });
      bar.append(champ, bouton('Enregistrer', 'rename-ok', 'i-check'), bouton('Annuler', 'cancel', 'i-x'));
      setTimeout(() => { champ.focus(); champ.select(); }, 0);
      return;
    }
    bar.append(h('h3', { class: 'lab-title', 'data-testid': 'lab-title' }, current.name));
    if (mode === 'delete') {
      bar.append(h('div', { class: 'lab-actions' },
        h('span', { class: 'lab-confirm' }, 'Supprimer définitivement cette base ?'),
        bouton('Oui, supprimer', 'delete-ok', 'i-x', 'danger'),
        bouton('Annuler', 'cancel', 'i-arrow-left')));
      return;
    }
    bar.append(h('div', { class: 'lab-actions' },
      bouton('Renommer', 'rename', 'i-pencil'),
      bouton('Dupliquer', 'duplicate', 'i-layers'),
      bouton('Exporter', 'export', 'i-download'),
      bouton('Supprimer', 'delete', 'i-x')));
  }

  // ------------------------------------------------------------------ affichage : schéma des tables
  function afficherSchema() {
    const zone = $('lab-schema');
    zone.replaceChildren();
    const schema = (current && current.schema) || [];
    if (!schema.length) {
      zone.append(h('p', { class: 'lab-hint' }, 'Aucune table pour le moment. Crée-en une avec CREATE TABLE.'));
      return;
    }
    schema.forEach(t => {
      const fkParColonne = {};
      t.fks.forEach(f => { fkParColonne[f.from] = f.table + (f.to ? '.' + f.to : ''); });
      const colonnes = t.columns.map(c => h('li', { class: 'lab-col' },
        h('button', { type: 'button', class: 'lab-col-name', 'data-lab': 'insert', 'data-text': c.name, title: 'Insérer « ' + c.name + ' » dans l\'éditeur' }, c.name),
        h('span', { class: 'lab-col-type' }, c.type || 'sans type'),
        c.pk ? h('span', { class: 'lab-flag lab-flag-pk', title: 'Clé primaire' }, ico('i-key'), ' PK') : null,
        fkParColonne[c.name] ? h('span', { class: 'lab-flag lab-flag-fk', title: 'Clé étrangère vers ' + fkParColonne[c.name] }, ico('i-link'), ' ' + fkParColonne[c.name]) : null,
        c.notnull && !c.pk ? h('span', { class: 'lab-flag', title: 'Valeur obligatoire' }, 'NOT NULL') : null));
      zone.append(h('article', { class: 'lab-table', 'data-testid': 'lab-table-card' },
        h('header', { class: 'lab-table-head' },
          h('button', { type: 'button', class: 'lab-table-name', 'data-lab': 'insert', 'data-text': t.name, title: 'Insérer « ' + t.name + ' » dans l\'éditeur' }, ico('i-grid-3x3'), ' ' + t.name),
          h('span', { class: 'lab-table-count' }, t.type === 'view' ? 'vue' : plur(t.count == null ? 0 : t.count, 'ligne', 'lignes')),
          h('button', { type: 'button', class: 'lab-table-view', 'data-lab': 'viewtable', 'data-name': t.name, title: 'Voir « ' + t.name + ' » sous forme de tableau', 'aria-label': 'Voir la table ' + t.name }, ico('i-search'))),
        h('ul', { class: 'lab-cols' }, colonnes)));
    });
  }

  // ------------------------------------------------------------------ affichage : résultats
  // Analyse « CREATE TABLE x », « DROP INDEX y »... : { verbe, type, nom } ou null
  function ddl(sql) {
    const m = sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '').match(/^(CREATE|DROP|ALTER)\s+(?:TEMP(?:ORARY)?\s+)?(?:UNIQUE\s+)?(TABLE|VIEW|INDEX|TRIGGER)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?("[^"]+"|`[^`]+`|\[[^\]]+\]|[^\s(]+)/i);
    return m ? { verbe: m[1].toUpperCase(), type: m[2].toUpperCase(), nom: m[3].replace(/^["`\[]|["`\]]$/g, '') } : null;
  }

  function decrire(res) {
    const n = res.changes;
    const d = ddl(res.sql);
    if (d) {
      const objet = { TABLE: 'Table', VIEW: 'Vue', INDEX: 'Index', TRIGGER: 'Déclencheur' }[d.type];
      const fait = { CREATE: 'créé', DROP: 'supprimé', ALTER: 'modifié' }[d.verbe];
      const accord = (d.type === 'TABLE' || d.type === 'VIEW') ? fait + 'e' : fait; // table et vue sont féminins
      return objet + ' « ' + d.nom + ' » ' + accord + '.';
    }
    if (n != null) {
      if (res.verb === 'INSERT' || res.verb === 'REPLACE') return plur(n, 'ligne ajoutée', 'lignes ajoutées') + '.';
      if (res.verb === 'UPDATE') return plur(n, 'ligne modifiée', 'lignes modifiées') + '.';
      if (res.verb === 'DELETE') return plur(n, 'ligne supprimée', 'lignes supprimées') + '.';
    }
    return 'Instruction exécutée.';
  }

  function cellule(v, clePrimaire) {
    if (v === null) return h('td', { class: 'lab-null' }, 'NULL');
    if (typeof v === 'number') return h('td', { class: 'lab-num' + (clePrimaire ? ' lab-pkcell' : '') }, String(v));
    if (typeof v === 'object' && v && typeof v.blob === 'number') return h('td', { class: 'lab-blob' }, 'BLOB, ' + plur(v.blob, 'octet', 'octets'));
    const s = String(v);
    return h('td', { class: 'lab-text' + (clePrimaire ? ' lab-pkcell' : ''), title: s.length > 40 ? s : null }, s);
  }

  function tableau(res) {
    const tete = h('tr', null, h('th', { class: 'lab-rn', scope: 'col' }, '#'), res.columns.map(c => h('th', { scope: 'col' }, c)));
    const corps = res.rows.map((ligne, i) => h('tr', null, h('td', { class: 'lab-rn' }, String(i + 1)), ligne.map(cellule)));
    return h('div', { class: 'lab-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Résultat de la requête, défilement possible' },
      h('table', { class: 'lab-grid', 'data-testid': 'lab-grid' }, h('thead', null, tete), h('tbody', null, corps)));
  }

  function carteResultat(res) {
    const entete = h('header', { class: 'lab-res-head' },
      h('span', { class: 'lab-verb' }, res.verb),
      h('code', { class: 'lab-res-sql', title: res.sql }, uneLigne(res.sql)));
    const carte = h('article', { class: 'lab-res lab-res-' + res.kind, 'data-testid': 'lab-result' }, entete);
    if (res.kind === 'rows') {
      const nb = res.rows.length;
      carte.append(h('p', { class: 'lab-stat' },
        (res.truncated ? nb + ' premières lignes affichées' : plur(nb, 'ligne', 'lignes')) + ', ' + plur(res.columns.length, 'colonne', 'colonnes')));
      carte.append(tableau(res));
      if (nb === 0) carte.append(h('p', { class: 'lab-hint' }, 'La requête n\'a renvoyé aucune ligne.'));
      if (res.truncated) carte.append(h('p', { class: 'lab-hint' }, 'Seules les ' + nb + ' premières lignes sont affichées. Ajoute LIMIT ou un WHERE pour cibler ta requête.'));
    } else {
      carte.append(h('p', { class: 'lab-ok-msg' }, ico('i-circle-check'), ' ', decrire(res)));
      const d = ddl(res.sql);
      const existe = d && d.type === 'TABLE' && d.verbe !== 'DROP' && ((current && current.schema) || []).find(t => t.name.toLowerCase() === d.nom.toLowerCase());
      if (existe) carte.append(h('div', { class: 'lab-res-actions' }, bouton('Voir la table', 'viewtable', 'i-search', null, { 'data-name': existe.name })));
    }
    return carte;
  }

  function afficherResultats(r) {
    const zone = $('lab-results');
    zone.replaceChildren();
    if (!r.results.length) {
      zone.append(h('p', { class: 'lab-hint' }, 'Rien à exécuter : l\'éditeur ne contient que des commentaires.'));
      return;
    }
    r.results.forEach(res => zone.append(carteResultat(res)));
    if (r.notices && r.notices.indexOf('transaction') >= 0) {
      zone.append(h('p', { class: 'lab-hint' }, 'Une transaction n\'a pas été validée (COMMIT manquant) : ses modifications ont été annulées.'));
    }
    zone.append(h('p', { class: 'lab-time' }, 'Exécuté en ' + r.ms + ' ms'));
  }

  function afficherErreur(err) {
    const zone = $('lab-results');
    zone.replaceChildren();
    const titre = err.total > 1 ? 'Erreur dans l\'instruction ' + err.index + ' sur ' + err.total : 'Erreur dans la requête';
    const carte = h('article', { class: 'lab-error', role: 'alert', 'data-testid': 'lab-error' },
      h('p', { class: 'lab-error-title' }, ico('i-triangle-alert'), ' ', titre),
      h('p', { class: 'lab-error-msg' }, traduire(err.message)));
    if (err.sql) carte.append(h('pre', { class: 'lab-error-sql' }, err.sql));
    if (traduire(err.message) !== err.message) carte.append(h('p', { class: 'lab-error-raw' }, 'Message de SQLite : ' + err.message));
    if (err.total > 1) carte.append(h('p', { class: 'lab-hint' }, 'Rien n\'a été modifié dans ta base : un script s\'exécute en entier ou pas du tout.'));
    zone.append(carte);
  }

  // ------------------------------------------------------------------ onglet Tables : « à quoi ressemble ma table »
  function afficherOnglets() {
    const nb = ((current && current.schema) || []).length;
    $('lab-tab-count').textContent = nb ? String(nb) : '';
    ['requetes', 'tables'].forEach(nom => {
      const actif = onglet === nom;
      const tab = $('lab-tab-' + nom);
      tab.setAttribute('aria-selected', String(actif));
      tab.tabIndex = actif ? 0 : -1;
      tab.classList.toggle('active', actif);
      $('lab-panel-' + nom).hidden = !actif;
    });
  }

  function exempleValeur(type) {
    const t = String(type || '').toUpperCase();
    if (/INT/.test(t)) return '0';
    if (/REAL|FLOA|DOUB|NUM|DEC/.test(t)) return '0.0';
    if (/BLOB/.test(t)) return 'NULL';
    return "'texte'";
  }

  // INSERT prêt à compléter : la clé primaire entière est laissée de côté (SQLite la numérote seul)
  function modeleInsert(t) {
    let cols = t.columns.filter(c => !(c.pk && /INT/i.test(c.type || '')));
    if (!cols.length) cols = t.columns;
    return 'INSERT INTO ' + identSimple(t.name) + ' (' + cols.map(c => identSimple(c.name)).join(', ') + ')\nVALUES (' + cols.map(c => exempleValeur(c.type)).join(', ') + ');\n';
  }

  function ajouterALEditeur(texte) {
    onglet = 'requetes';
    afficherOnglets();
    const derniere = cm.lastLine();
    const dernier = cm.getLine(derniere);
    cm.replaceRange((dernier === '' ? '' : '\n') + '\n' + texte, { line: derniere, ch: dernier.length });
    cm.setCursor({ line: cm.lineCount() - 1, ch: 0 });
    setTimeout(() => { cm.refresh(); cm.focus(); }, 0);
  }

  function drapeau(classe, titre, ...contenu) { return h('span', { class: 'lab-flag ' + classe, title: titre }, contenu); }

  function carteTable(t, res) {
    const nb = t.count == null ? res.rows.length : t.count;
    const fk = {};
    t.fks.forEach(f => { fk[f.from] = f.table + (f.to ? '.' + f.to : ''); });
    const entete = h('tr', null,
      h('th', { class: 'lab-rn', scope: 'col' }, '#'),
      t.columns.map(c => h('th', { scope: 'col', class: c.pk ? 'lab-pkcol' : null },
        h('div', { class: 'lab-th' },
          h('span', { class: 'lab-th-name' }, c.name),
          h('span', { class: 'lab-th-meta' },
            h('span', { class: 'lab-col-type' }, c.type || 'sans type'),
            c.pk ? drapeau('lab-flag-pk', 'Clé primaire', ico('i-key'), ' PK') : null,
            fk[c.name] ? drapeau('lab-flag-fk', 'Clé étrangère vers ' + fk[c.name], ico('i-link'), ' ' + fk[c.name]) : null,
            c.notnull && !c.pk ? drapeau('', 'Valeur obligatoire', 'NOT NULL') : null)))));
    const lignes = res.rows.length
      ? res.rows.map((l, i) => h('tr', null, h('td', { class: 'lab-rn' }, String(i + 1)), l.map((v, j) => cellule(v, t.columns[j] && t.columns[j].pk))))
      : [h('tr', { class: 'lab-vide' }, h('td', { colspan: String(t.columns.length + 1) }, 'Cette table est vide pour le moment. Ajoute des lignes avec INSERT INTO.'))];
    const actions = h('div', { class: 'lab-actions' },
      t.type === 'table' ? bouton('Ajouter des lignes', 'insertmodel', 'i-plus') : null,
      bouton('Écrire un SELECT', 'selectall', 'i-pencil'));
    const resume = (t.type === 'view' ? 'Vue' : 'Table') + ' « ' + t.name + ' » : ' + plur(nb, 'ligne', 'lignes') + ', ' + plur(t.columns.length, 'colonne', 'colonnes') +
      (nb > res.rows.length ? ', les ' + res.rows.length + ' premières lignes sont affichées' : '');
    return h('article', { class: 'lab-res lab-res-rows lab-vue', 'data-testid': 'lab-vue' },
      h('header', { class: 'lab-res-head lab-vue-head' }, h('span', { class: 'lab-verb' }, t.type === 'view' ? 'VUE' : 'TABLE'), h('code', { class: 'lab-res-sql' }, t.name), actions),
      h('p', { class: 'lab-stat', 'data-testid': 'lab-vue-resume' }, resume),
      h('div', { class: 'lab-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Contenu de la table ' + t.name + ', défilement possible' },
        h('table', { class: 'lab-grid lab-grid-vue', 'data-testid': 'lab-grid-vue' }, h('thead', null, entete), h('tbody', null, lignes))));
  }

  async function chargerVue() {
    if (!current) return;
    const zone = $('lab-tables');
    const jeton = ++jetonVue;
    const schema = current.schema || [];
    if (!schema.length) {
      zone.replaceChildren(h('div', { class: 'lab-empty lab-empty-tables', 'data-testid': 'lab-tables-empty' },
        h('h3', { class: 'lab-empty-title' }, 'Aucune table à afficher'),
        h('p', { class: 'lab-hint' }, 'Crée une table avec CREATE TABLE dans l\'onglet Requêtes : elle apparaîtra ici sous forme de tableau, même si elle est encore vide.'),
        bouton('Écrire un CREATE TABLE', 'newtable', 'i-pencil')));
      return;
    }
    let t = schema.find(x => x.name === tableVue);
    if (!t) { t = schema[0]; tableVue = t.name; }
    const puces = h('div', { class: 'lab-chips', role: 'group', 'aria-label': 'Choisir la table à afficher' },
      schema.map(x => h('button', { type: 'button', class: 'lab-chip' + (x.name === t.name ? ' active' : ''), 'data-lab': 'pick', 'data-name': x.name, 'data-testid': 'lab-chip', 'aria-pressed': String(x.name === t.name) }, ico('i-grid-3x3'), ' ' + x.name)));
    const cle = current.id + '|' + current.updatedAt + '|' + t.name;
    let res = vueCache && vueCache.cle === cle ? vueCache.res : null;
    if (!res) {
      const premiere = typeof pyEverReady !== 'undefined' && !pyEverReady;
      zone.replaceChildren(puces, h('p', { class: 'lab-status' }, premiere ? 'Chargement de Python (environ 10 Mo, une seule fois)...' : 'Chargement de la table...'));
      let r;
      try {
        const octets = await store.getBytes(current.id);
        r = await moteur(octets, 'SELECT * FROM ' + ident(t.name) + ' LIMIT ' + LIMITE_VUE + ';', 'run', true);
      } catch (e) {
        if (jeton === jetonVue) zone.replaceChildren(puces, h('p', { class: 'lab-hint' }, messageErreur(e)));
        return;
      }
      if (jeton !== jetonVue) return;
      if (!r.ok) { zone.replaceChildren(puces, h('p', { class: 'lab-hint' }, 'Impossible d\'afficher cette table : ' + traduire(r.error.message))); return; }
      res = r.results[0];
      vueCache = { cle: cle, res: res };
    }
    zone.replaceChildren(puces, carteTable(t, res));
  }

  // ------------------------------------------------------------------ affichage général
  function majAnnuler() {
    const bt = $('lab-undo');
    if (bt) bt.disabled = busy || !(undo && current && undo.id === current.id);
  }

  function afficherTout() {
    const ouverte = !!current;
    $('lab-empty').hidden = ouverte;
    $('lab-work').hidden = !ouverte;
    afficherBases();
    afficherBarre();
    afficherSchema();
    afficherOnglets();
    majAnnuler();
    afficherStockage();
    if (ouverte && onglet === 'tables') chargerVue();
    if (ouverte && cm) setTimeout(() => cm.refresh(), 0);
  }

  // ------------------------------------------------------------------ brouillon de l'éditeur
  function planifierBrouillon() {
    if (chargement || !current) return;
    clearTimeout(brouillonTimer);
    brouillonTimer = setTimeout(enregistrerBrouillon, 600);
  }

  function enregistrerBrouillon() {
    clearTimeout(brouillonTimer);
    brouillonTimer = null;
    if (!current || !cm) return;
    current.draft = cm.getValue();
    store.put(current).catch(() => { /* le brouillon n'est pas vital */ });
  }

  // ------------------------------------------------------------------ gestion des bases
  async function ouvrirBase(id) {
    enregistrerBrouillon();
    const meta = bases.find(b => b.id === id);
    if (!meta) return;
    current = meta;
    mode = null;
    chargement = true;
    cm.setValue(meta.draft != null ? meta.draft : '');
    cm.clearHistory();
    chargement = false;
    $('lab-results').replaceChildren(h('p', { class: 'lab-hint' }, 'Écris une requête puis clique sur Exécuter (ou Ctrl+Entrée).'));
    afficherTout();
  }

  function triParDate() { bases.sort((a, b) => b.updatedAt - a.updatedAt); }

  async function creerBase(nom, cleModele) {
    if (bases.length >= MAX_BASES) throw new Error('Tu as atteint la limite de ' + MAX_BASES + ' bases. Supprime-en une avant d\'en créer une autre.');
    const modele = MODELES[cleModele] || MODELES.vide;
    let octets = null, schema = [];
    if (modele.sql) {
      const r = await moteur(null, modele.sql, 'run');
      if (!r.ok) throw new Error('Impossible de préparer cette base : ' + traduire(r.error.message));
      octets = r.bytes;
      schema = r.schema;
    }
    const maintenant = Date.now();
    const meta = {
      id: nouvelId(), name: nomUnique(nettoyerNom(nom || modele.nom)), createdAt: maintenant, updatedAt: maintenant,
      size: octets ? octets.length : 0, tables: nbTables(schema), schema: schema, draft: modele.brouillon
    };
    await store.put(meta, octets);
    bases.push(meta);
    triParDate();
    await ouvrirBase(meta.id);
  }

  // Enregistre les octets d'une base et met sa fiche à jour (nom de la base inchangé)
  async function enregistrerDonnees(octets, schema) {
    const avant = { size: current.size, tables: current.tables, schema: current.schema, updatedAt: current.updatedAt };
    current.size = octets.length;
    current.tables = nbTables(schema);
    current.schema = schema;
    current.updatedAt = Date.now();
    current.draft = cm.getValue();
    try { await store.put(current, octets); }
    catch (e) { Object.assign(current, avant); throw e; }
    triParDate();
  }

  const ACTIONS = {
    async open(el) { await ouvrirBase(el.getAttribute('data-id')); },

    async start(el) { await creerBase(null, el.getAttribute('data-tpl')); },

    async create() {
      const champ = $('lab-new-name');
      await creerBase(champ.value, $('lab-new-tpl').value);
      champ.value = '';
    },

    async run() { await executer(); },

    async undo() {
      if (!undo || !current || undo.id !== current.id) return;
      const u = undo;
      await enregistrerDonnees(u.bytes, u.schema);
      undo = null;
      afficherTout();
      $('lab-results').replaceChildren(h('p', { class: 'lab-hint' }, 'Dernière modification annulée : ta base est revenue à l\'état précédent.'));
    },

    rename() { mode = 'rename'; afficherBarre(); },
    'rename-ok'() {
      const champ = $('lab-bar').querySelector('input');
      if (!champ || !current) return;
      current.name = nomUnique(nettoyerNom(champ.value), current.id);
      mode = null;
      return store.put(current).then(afficherTout);
    },
    delete() { mode = 'delete'; afficherBarre(); },
    cancel() { mode = null; afficherBarre(); },

    async 'delete-ok'() {
      const id = current.id;
      await store.remove(id);
      bases = bases.filter(b => b.id !== id);
      if (undo && undo.id === id) undo = null;
      current = null;
      mode = null;
      if (bases.length) await ouvrirBase(bases[0].id); else afficherTout();
    },

    async duplicate() {
      if (bases.length >= MAX_BASES) throw new Error('Tu as atteint la limite de ' + MAX_BASES + ' bases.');
      const octets = await store.getBytes(current.id);
      const maintenant = Date.now();
      const meta = Object.assign(copie(current), {
        id: nouvelId(), name: nomUnique(nettoyerNom(current.name + ' (copie)')), createdAt: maintenant, updatedAt: maintenant, draft: cm.getValue()
      });
      await store.put(meta, octets);
      bases.push(meta);
      triParDate();
      await ouvrirBase(meta.id);
    },

    async export() {
      const octets = await store.getBytes(current.id);
      if (!octets || !octets.length) { alerte('Cette base est encore vide : crée d\'abord une table, puis exporte-la.', 'info'); return; }
      const blob = new Blob([octets], { type: 'application/vnd.sqlite3' });
      const url = URL.createObjectURL(blob);
      const lien = h('a', { href: url, download: nomDeFichier(current.name) });
      document.body.append(lien);
      lien.click();
      lien.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    },

    import() { $('lab-file').click(); },

    async persist() {
      let accorde = false;
      try { accorde = await navigator.storage.persist(); } catch (_) { /* refus ou indisponible */ }
      alerte(accorde ? 'Protection activée : le navigateur évitera d\'effacer tes bases automatiquement.' : 'Le navigateur n\'a pas accordé la protection pour le moment. Exporte tes bases importantes pour en garder une copie.', accorde ? 'ok' : 'info');
      afficherStockage();
    },

    async tab(el) {
      onglet = el.getAttribute('data-tab') === 'tables' ? 'tables' : 'requetes';
      afficherOnglets();
      if (onglet === 'tables') await chargerVue();
      else if (cm) setTimeout(() => cm.refresh(), 0);
    },

    async viewtable(el) {
      tableVue = el.getAttribute('data-name');
      onglet = 'tables';
      afficherOnglets();
      await chargerVue();
      $('lab-tab-tables').scrollIntoView && $('lab-tab-tables').scrollIntoView({ block: 'nearest' });
    },

    async pick(el) { tableVue = el.getAttribute('data-name'); await chargerVue(); },

    insertmodel() {
      const t = ((current && current.schema) || []).find(x => x.name === tableVue);
      if (t) ajouterALEditeur(modeleInsert(t));
    },

    selectall() {
      const t = ((current && current.schema) || []).find(x => x.name === tableVue);
      if (t) ajouterALEditeur('SELECT * FROM ' + identSimple(t.name) + ';\n');
    },

    newtable() { ajouterALEditeur('CREATE TABLE ma_table (\n  id INTEGER PRIMARY KEY,\n  nom TEXT NOT NULL\n);\n'); },

    insert(el) {
      if (!cm) return;
      cm.replaceSelection(el.getAttribute('data-text'));
      cm.focus();
    }
  };

  async function executer() {
    if (!current) return;
    const code = cm.somethingSelected() ? cm.getSelection() : cm.getValue();
    if (!code.trim()) { statut('Écris une requête avant d\'exécuter.'); return; }
    const id = current.id;
    // On relit toujours la base enregistrée : si elle a changé dans un autre onglet, on part de la dernière version
    const avant = await store.getBytes(id);
    const r = await moteur(avant, code, 'run');
    if (!r.ok) { afficherErreur(r.error); return; }
    if (r.changed && r.bytes) {
      const sauvegarde = { id: id, bytes: avant, schema: current.schema, size: current.size };
      await enregistrerDonnees(r.bytes, r.schema);
      undo = avant ? sauvegarde : { id: id, bytes: new Uint8Array(0), schema: sauvegarde.schema, size: 0 };
      r.results.forEach(res => {
        const d = res.kind === 'ok' && ddl(res.sql);
        const creee = d && d.type === 'TABLE' && d.verbe === 'CREATE' && r.schema.find(t => t.name.toLowerCase() === d.nom.toLowerCase());
        if (creee) tableVue = creee.name; // l'onglet Tables s'ouvrira sur la table qu'on vient de créer
      });
      afficherBases();
      afficherSchema();
      afficherOnglets();
      afficherStockage();
    }
    afficherResultats(r);
    majAnnuler();
  }

  async function importer(fichier) {
    if (bases.length >= MAX_BASES) throw new Error('Tu as atteint la limite de ' + MAX_BASES + ' bases. Supprime-en une avant d\'importer.');
    if (fichier.size > MAX_BYTES) throw new Error('Ce fichier est trop gros : ' + fmtTaille(MAX_BYTES) + ' maximum par base.');
    const octets = new Uint8Array(await lire(fichier));
    const entete = Array.prototype.map.call(octets.subarray(0, 16), c => String.fromCharCode(c)).join('');
    if (octets.length < 100 || entete !== MAGIC) throw new Error('Ce fichier n\'est pas une base SQLite (extensions courantes : .sqlite, .sqlite3, .db).');
    const r = await moteur(octets, '', 'inspect');
    if (!r.ok) throw new Error('Impossible d\'importer ce fichier : ' + traduire(r.error.message));
    const maintenant = Date.now();
    const premiere = r.schema.find(t => t.type === 'table');
    const meta = {
      id: nouvelId(), name: nomUnique(nettoyerNom(fichier.name.replace(/\.[^.]+$/, ''))), createdAt: maintenant, updatedAt: maintenant,
      size: octets.length, tables: nbTables(r.schema), schema: r.schema,
      draft: premiere ? 'SELECT * FROM "' + premiere.name.replace(/"/g, '""') + '";\n' : '-- Base importée\n'
    };
    await store.put(meta, octets);
    bases.push(meta);
    triParDate();
    await ouvrirBase(meta.id);
  }

  function lire(fichier) {
    if (fichier.arrayBuffer) return fichier.arrayBuffer();
    return new Promise((ok, ko) => {
      const lecteur = new FileReader();
      lecteur.onload = () => ok(lecteur.result);
      lecteur.onerror = () => ko(lecteur.error);
      lecteur.readAsArrayBuffer(fichier);
    });
  }

  // ------------------------------------------------------------------ branchements
  function messageErreur(e) {
    if (e && e.pyAbort) return e.message;
    if (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message)))) return 'Espace de stockage plein sur cet appareil : la base n\'a pas pu être enregistrée. Exporte tes bases puis supprime celles dont tu n\'as plus besoin.';
    return (e && e.message) || String(e);
  }

  async function garde(fn, el) {
    if (busy) return;
    alerte('');
    setBusy(true);
    alerteTemporaire = false;
    try {
      await fn(el);
      if (alerteTemporaire) alerte('');
    } catch (e) {
      alerte(messageErreur(e), 'erreur');
      if (current) $('lab-results').replaceChildren();
    } finally {
      alerteTemporaire = false;
      setBusy(false);
    }
  }

  root.addEventListener('click', e => {
    const el = e.target.closest('[data-lab]');
    if (!el || !root.contains(el) || el.disabled) return;
    const fn = ACTIONS[el.getAttribute('data-lab')];
    if (!fn) return;
    e.preventDefault();
    garde(fn, el);
  });

  $('lab-new-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); garde(ACTIONS.create); }
  });

  $('lab-file').addEventListener('change', e => {
    const fichier = e.target.files && e.target.files[0];
    e.target.value = '';
    if (fichier) garde(() => importer(fichier));
  });

  $('lab-tabs').addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const cible = (e.key === 'ArrowLeft' || e.key === 'Home') ? 'requetes' : 'tables';
    const tab = $('lab-tab-' + cible);
    tab.focus();
    tab.click();
  });

  window.addEventListener('pagehide', enregistrerBrouillon);

  // ------------------------------------------------------------------ démarrage (à la première visite de la page)
  function creerEditeur() {
    const run = () => { if (!busy) garde(ACTIONS.run); };
    const libres = { 'Ctrl-Enter': run, 'Cmd-Enter': run };
    const touches = Object.assign({}, libres, {
      Tab: c => c.replaceSelection('  '),
      Esc: c => c.setOption('extraKeys', libres) // Échap puis Tab : sortir de l'éditeur au clavier
    });
    cm = CodeMirror.fromTextArea($('lab-editor-text'), {
      mode: 'text/x-sqlite', theme: 'nsi', lineNumbers: true, indentUnit: 2, tabSize: 2,
      matchBrackets: true, autoCloseBrackets: true, viewportMargin: Infinity, extraKeys: touches
    });
    cm.getInputField().setAttribute('aria-label', 'Éditeur SQL du bac à sable. Ctrl+Entrée pour exécuter. Échap puis Tab pour quitter l\'éditeur.');
    cm.on('blur', () => cm.setOption('extraKeys', touches));
    cm.on('change', planifierBrouillon);
  }

  async function demarrer() {
    initialise = true;
    creerEditeur();
    try {
      await store.init();
      bases = await store.list();
    } catch (e) {
      bases = [];
    }
    triParDate();
    if (!store.persistant()) {
      alerte('Le stockage du navigateur est indisponible (navigation privée ?). Tes bases seront perdues quand tu fermeras cet onglet : exporte-les pour les garder.', 'info');
    }
    if (bases.length) await ouvrirBase(bases[0].id); else afficherTout();
  }

  function visite() {
    if (document.body.dataset.view !== 'sqllab') return;
    if (typeof getPyodide === 'function') getPyodide(); // préchauffage : Python se charge pendant que l'élève lit
    if (!initialise) demarrer();
    else if (cm) setTimeout(() => cm.refresh(), 0);
  }

  new MutationObserver(visite).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  visite();
})();
