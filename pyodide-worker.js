/* pyodide-worker.js
   Exécute Python (Pyodide) dans un Web Worker, hors du thread principal.
   Si le code d'un élève boucle à l'infini, seul ce worker est bloqué : la page
   reste fluide, et app.js peut le terminer (bouton « Arrêter » ou délai dépassé)
   puis en relancer un neuf.

   Messages reçus de app.js :  { id, op, ... }
     op « exec » : exécute du code    { code, fresh, inputs }  ->  { stdout }
     op « call » : exécute puis appelle une fonction sur des cas de test
                   { code, fn, cases, inputs }                ->  { stdout, calls }
     op « sql »  : requête SQLite     { helper, setup, code, after, check, mode } -> texte JSON

   Messages envoyés à app.js :
     { type: 'ready' } / { type: 'initError' }   chargement de Pyodide
     { id, type: 'start' }                       le code commence (le délai se déclenche ici)
     { id, type: 'done', result }                succès
     { id, type: 'error', message }              erreur Python (trace complète)
*/

// Pyodide 0.26.4 est auto-hébergé dans vendor/pyodide/ (un seul endroit à changer pour une autre version)
const PYODIDE_BASE = new URL('vendor/pyodide/', self.location.href).href;

let pyodideReady;
try {
  importScripts(PYODIDE_BASE + 'pyodide.js');
  pyodideReady = loadPyodide({ indexURL: PYODIDE_BASE });
} catch (err) {
  pyodideReady = Promise.reject(err);
}
pyodideReady.then(
  () => postMessage({ type: 'ready' }),
  err => postMessage({ type: 'initError', message: String((err && err.message) || err) })
);

let sqlPret = false;

// Préparation exécutée avant chaque programme : sortie capturée dans un buffer et
// input() rejoué. Un worker ne peut pas ouvrir de boîte de saisie : quand input()
// n'a plus de valeur en réserve, il lève _NsiNeedInput. app.js demande alors la
// valeur à l'élève (prompt) et relance le programme avec la saisie en plus.
const PREPARATION = `
import sys, io, builtins
sys.stdout = io.StringIO()
sys.stderr = sys.stdout
_nsi_file = list(_nsi_inputs)

class _NsiNeedInput(BaseException):
    pass

def _nsi_input(invite=""):
    if _nsi_file:
        valeur = _nsi_file.pop(0)
        sys.stdout.write(str(invite) + valeur + "\\n")
        return valeur
    raise _NsiNeedInput(str(invite))

builtins.input = _nsi_input
`;

// Quand sys.stderr est redirigé (c'est le cas ici), Pyodide laisse vide le message
// d'une erreur Python. On le reconstruit alors depuis sys.last_value.
function texteErreur(py, err) {
  const msg = String((err && err.message) || '').trim();
  if (msg) return msg;
  if (err && err.type) {
    try {
      return py.runPython('import sys, traceback\n"".join(traceback.format_exception_only(sys.last_value))').trim();
    } catch (_) { /* on retombe sur le nom de l'erreur */ }
    return String(err.type);
  }
  return String(err);
}

const derniereLigne = (py, err) => texteErreur(py, err).split('\n').pop();

function preparer(py, inputs) {
  py.globals.set('_nsi_inputs', py.toPy(inputs || []));
  py.runPython(PREPARATION);
}

async function opExec(py, m) {
  preparer(py, m.inputs);
  // fresh : namespace neuf (tests) ; sinon espace global partagé, comme avant
  const options = m.fresh ? { globals: py.globals.get('dict')() } : undefined;
  await py.runPythonAsync(m.code, options);
  return { stdout: py.runPython('sys.stdout.getvalue()') };
}

async function opCall(py, m) {
  preparer(py, m.inputs);
  // Le code de l'élève tourne dans un namespace dédié à ce test
  const ns = py.globals.get('dict')();
  await py.runPythonAsync(m.code, { globals: ns });
  const stdout = py.runPython('sys.stdout.getvalue()');
  let calls = null;
  if (m.fn) {
    const fn = ns.get(m.fn);
    if (fn === undefined) {
      throw new Error('La fonction "' + m.fn + '" est introuvable. As-tu bien gardé son nom exact ?');
    }
    calls = m.cases.map(args => {
      try {
        const brut = fn(...args.map(a => py.toPy(a)));
        // .toJs() convertit listes et dicts Python en tableaux/objets JS ; les types
        // simples (int, str, bool, None) sont déjà convertis et n'ont pas de .toJs
        let valeur = (brut && typeof brut.toJs === 'function')
          ? brut.toJs({ dict_converter: Object.fromEntries })
          : brut;
        // Un objet Python non convertible ne peut pas traverser postMessage : on l'envoie en texte
        try { structuredClone(valeur); } catch (_) { valeur = String(brut); }
        return { ok: true, value: valeur };
      } catch (err) {
        return {
          ok: false,
          error: err && err.type === '_NsiNeedInput'
            ? 'input() ne peut pas être testé automatiquement dans une fonction'
            : derniereLigne(py, err)
        };
      }
    });
  }
  return { stdout, calls };
}

async function opSql(py, m) {
  if (!sqlPret) {
    try { await py.loadPackage('sqlite3'); } catch (_) { /* peut déjà être intégré */ }
    py.runPython(m.helper);
    sqlPret = true;
  }
  return py.globals.get('_nsi_sql')(m.setup, m.code, m.after, m.check, m.mode);
}

self.onmessage = async (e) => {
  const m = e.data;
  let py;
  try { py = await pyodideReady; } catch (_) { return; } // initError déjà envoyé
  postMessage({ id: m.id, type: 'start' });
  try {
    const ops = { exec: opExec, call: opCall, sql: opSql };
    postMessage({ id: m.id, type: 'done', result: await ops[m.op](py, m) });
  } catch (err) {
    if (err && err.type === '_NsiNeedInput') {
      // input() a besoin d'une valeur : l'invite est le premier argument de l'exception
      const invite = py.runPython('str(sys.last_value.args[0]) if sys.last_value.args else ""');
      postMessage({ id: m.id, type: 'done', result: { needInput: { prompt: invite } } });
    } else {
      postMessage({ id: m.id, type: 'error', message: texteErreur(py, err) });
    }
  }
};
