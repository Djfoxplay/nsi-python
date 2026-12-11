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
     op « sqllab » : bac à sable SQL  { bytes, code, mode } -> { ok, results, schema, changed, bytes, ... }
                   bytes : octets de la base de l'élève (Uint8Array) ou null pour une base vide
                   mode « run » exécute le code ; mode « inspect » vérifie une base (import) et lit son schéma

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
let labPret = false;

// Bac à sable SQL : l'élève travaille sur SA base, passée en octets à chaque exécution.
// Le script s'exécute en entier ou pas du tout (si une instruction échoue, rien n'est renvoyé
// pour être enregistré). Garde-fous : taille max, durée max, pas d'ATTACH. Le code est testé
// en vrai sous Pyodide par tools/test-sql-lab.mjs : ne pas le modifier sans relancer ce test.
const LAB_PY = String.raw`
import sqlite3, json, time, math, re

LAB_MAX_BYTES = 5 * 1024 * 1024
LAB_MAX_ROWS = 500
LAB_MAX_SECONDS = 4.0
LAB_MAX_STATEMENTS = 200

_LAB_DENIED_PRAGMAS = {"max_page_count", "writable_schema", "page_size", "temp_store_directory", "data_store_directory"}
_LAB_COMMENTS = re.compile(r"--[^\n]*|/\*.*?\*/", re.S)
_nsi_lab_blob = None


def _lab_authorizer(action, arg1, arg2, dbname, source):
    if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH):
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_PRAGMA and arg1 and arg1.lower() in _LAB_DENIED_PRAGMAS and arg2 is not None:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


def _lab_split(code):
    parts = code.split(";")
    out, buf = [], ""
    for i, p in enumerate(parts):
        last = i == len(parts) - 1
        buf += p if last else p + ";"
        if not last and sqlite3.complete_statement(buf):
            out.append(buf)
            buf = ""
    if buf.strip():
        out.append(buf)
    return out


def _lab_verb(stmt):
    s = _LAB_COMMENTS.sub(" ", stmt).strip()
    m = re.match(r"[A-Za-z]+", s)
    return m.group(0).upper() if m else ""


def _lab_val(v):
    if v is None or isinstance(v, str):
        return v
    if isinstance(v, int):
        return str(v) if abs(v) > 9007199254740991 else v
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, (bytes, bytearray, memoryview)):
        return {"blob": len(v)}
    return str(v)


def _lab_ident(name):
    return '"' + name.replace('"', '""') + '"'


def _lab_schema(con):
    out = []
    rows = con.execute("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY (type = 'view'), name").fetchall()
    for name, typ in rows:
        ident = _lab_ident(name)
        cols = [{"name": c[1], "type": c[2], "notnull": bool(c[3]), "default": c[4], "pk": c[5]}
                for c in con.execute("PRAGMA table_info(" + ident + ")")]
        fks = [{"from": f[3], "table": f[2], "to": f[4]}
               for f in con.execute("PRAGMA foreign_key_list(" + ident + ")")]
        count = None
        if typ == "table":
            try:
                count = con.execute("SELECT count(*) FROM " + ident).fetchone()[0]
            except sqlite3.Error:
                count = None
        out.append({"name": name, "type": typ, "columns": cols, "fks": fks, "count": count})
    return out


def _lab_fail(message, index, total, sql, kind):
    return json.dumps({"ok": False, "error": {"message": message, "kind": kind, "index": index, "total": total, "sql": sql.strip()}}, ensure_ascii=False)


def _nsi_lab(data, code, mode):
    global _nsi_lab_blob
    _nsi_lab_blob = None
    t0 = time.monotonic()
    original = None
    if data is not None:
        if hasattr(data, "to_py"):
            data = data.to_py()
        original = bytes(data)
    con = None
    try:
        con = sqlite3.connect(":memory:", isolation_level=None)
        if original:
            con.deserialize(original)
        page = con.execute("PRAGMA page_size").fetchone()[0]
        con.execute("PRAGMA max_page_count = " + str(max(1, LAB_MAX_BYTES // page)))
        con.execute("PRAGMA foreign_keys = ON")
        if original:
            check = con.execute("PRAGMA integrity_check").fetchall()
            if check != [("ok",)]:
                return _lab_fail("La base est abîmée : " + str(check[0][0]), 0, 0, "", "DatabaseError")
    except sqlite3.Error as e:
        if con is not None:
            con.close()
        return _lab_fail(str(e), 0, 0, "", type(e).__name__)

    results, notices = [], []
    try:
        if mode == "run":
            statements = [s for s in _lab_split(code) if _lab_verb(s)]
            if len(statements) > LAB_MAX_STATEMENTS:
                return _lab_fail("Trop d'instructions d'un coup : " + str(LAB_MAX_STATEMENTS) + " maximum.", 0, len(statements), "", "Limit")
            con.set_authorizer(_lab_authorizer)
            deadline = time.monotonic() + LAB_MAX_SECONDS
            con.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 5000)
            for idx, stmt in enumerate(statements, 1):
                verb = _lab_verb(stmt)
                try:
                    cur = con.execute(stmt)
                    if cur.description is not None:
                        cols = [d[0] for d in cur.description]
                        rows = cur.fetchmany(LAB_MAX_ROWS + 1)
                        truncated = len(rows) > LAB_MAX_ROWS
                        rows = [[_lab_val(v) for v in r] for r in rows[:LAB_MAX_ROWS]]
                        results.append({"kind": "rows", "verb": verb, "sql": stmt.strip(), "columns": cols, "rows": rows, "truncated": truncated})
                    else:
                        results.append({"kind": "ok", "verb": verb, "sql": stmt.strip(), "changes": cur.rowcount if cur.rowcount >= 0 else None})
                    cur.close()
                except sqlite3.Error as e:
                    return _lab_fail(str(e), idx, len(statements), stmt, type(e).__name__)
            con.set_progress_handler(None, 0)
            con.set_authorizer(None)
            if con.in_transaction:
                con.execute("ROLLBACK")
                notices.append("transaction")
        schema = _lab_schema(con)
        try:
            blob = con.serialize()
        except sqlite3.Error:
            blob = b""  # base jamais écrite : rien à sérialiser
        changed = (blob != original) if original else (len(blob) > 0)
        if changed:
            _nsi_lab_blob = blob
        return json.dumps({"ok": True, "results": results, "schema": schema, "changed": changed,
                           "size": len(blob), "notices": notices,
                           "ms": round((time.monotonic() - t0) * 1000)}, ensure_ascii=False)
    except sqlite3.Error as e:
        return _lab_fail(str(e), 0, 0, "", type(e).__name__)
    finally:
        con.close()
`;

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

async function opSqlLab(py, m) {
  if (!labPret) {
    try { await py.loadPackage('sqlite3'); } catch (_) { /* peut déjà être intégré */ }
    py.runPython(LAB_PY);
    labPret = true;
  }
  const data = m.bytes ? py.toPy(m.bytes) : null;
  let texte;
  try { texte = py.globals.get('_nsi_lab')(data, m.code || '', m.mode || 'run'); }
  finally { if (data && data.destroy) data.destroy(); }
  const resultat = JSON.parse(texte);
  // Nouveaux octets de la base (présents seulement si quelque chose a changé)
  const blob = py.globals.get('_nsi_lab_blob');
  if (blob) { resultat.bytes = blob.toJs(); blob.destroy(); }
  return resultat;
}

self.onmessage = async (e) => {
  const m = e.data;
  let py;
  try { py = await pyodideReady; } catch (_) { return; } // initError déjà envoyé
  postMessage({ id: m.id, type: 'start' });
  try {
    const ops = { exec: opExec, call: opCall, sql: opSql, sqllab: opSqlLab };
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
