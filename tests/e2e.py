#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Tests de bout en bout du site « NSI Python : révisions Terminale ».

Ce que fait ce script :
  1. il copie le site dans un dossier temporaire et le sert comme Vercel le fait
     (cleanUrls + en-têtes de vercel.json, donc la vraie politique CSP) ;
  2. il pilote un vrai Chromium (Playwright) : chargement, navigation, console Python,
     bouton « Arrêter », tous les exercices (solution ET code de départ), sauvegarde,
     hors-ligne et mise à jour de la PWA, accessibilité de base.

Installation (une seule fois) :  pip install playwright   puis   playwright install chromium
Lancement :   python tests/e2e.py                  (tous les groupes)
              python tests/e2e.py console pwa      (seulement certains groupes)
Groupes : chargement, console, exercices, persistance, pwa, acces, sql
Option : AXE_JS=/chemin/vers/axe.min.js active l'audit d'accessibilité automatique (axe-core).
Rien n'est envoyé sur internet : tout tourne en local.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import TimeoutError as PWTimeout
from playwright.sync_api import sync_playwright

RACINE = Path(__file__).resolve().parent.parent
SECTIONS = ['cours', 'exercices', 'cheatsheet', 'console', 'sqllab', 'epreuves', 'progression']
RESULTATS = []  # (zone, nom, ok) avec ok = True, False ou None (non testé)


def verifier(zone, nom, ok, detail=''):
    RESULTATS.append((zone, nom, ok))
    marque = {True: 'OK    ', False: 'ECHEC ', None: 'ND    '}[ok]
    print(f'  {marque}[{zone}] {nom}' + (f'  -> {detail}' if detail and ok is not True else ''), flush=True)


def info(texte):
    print('  info  ' + texte, flush=True)


# ---------------------------------------------------------------- serveur (imite Vercel)
TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
    '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2',
    '.zip': 'application/zip', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
}


def demarrer_serveur(site):
    config = json.loads((site / 'vercel.json').read_text(encoding='utf-8'))
    regles = [(re.compile('^' + r['source'] + '$'), r['headers']) for r in config.get('headers', [])]

    class Gestionnaire(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *args):  # pas de bruit dans le terminal
            pass

        def repondre(self, code, corps=b'', chemin='/', type_=None, extra=None):
            entetes = {'Cache-Control': 'public, max-age=0, must-revalidate'}  # valeur par défaut de Vercel
            if type_:
                entetes['Content-Type'] = type_
            for motif, liste in regles:
                if motif.match(chemin):
                    entetes.update({h['key']: h['value'] for h in liste})
            entetes.update(extra or {})
            self.send_response(code)
            for cle, valeur in entetes.items():
                self.send_header(cle, valeur)
            self.send_header('Content-Length', str(len(corps)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(corps)

        def do_GET(self):
            chemin = unquote(urlsplit(self.path).path)
            if chemin.endswith('.html'):  # cleanUrls : /page.html -> /page
                cible = chemin[:-5]
                cible = '/' if cible in ('', '/index') else cible
                return self.repondre(308, b'', chemin, extra={'Location': cible})
            rel = chemin.lstrip('/')
            if chemin == '/':
                fichier = site / 'index.html'
            elif rel and (site / rel).is_file():
                fichier = site / rel
            elif rel and (site / (rel + '.html')).is_file():
                fichier = site / (rel + '.html')
            else:
                page_404 = site / '404.html'
                return self.repondre(404, page_404.read_bytes() if page_404.exists() else b'404', chemin,
                                     'text/html; charset=utf-8')
            fichier = fichier.resolve()
            if site.resolve() not in fichier.parents:
                return self.repondre(403, b'', chemin)
            self.repondre(200, fichier.read_bytes(), chemin, TYPES.get(fichier.suffix.lower(), 'application/octet-stream'))

        do_HEAD = do_GET

    class Serveur(ThreadingHTTPServer):
        def handle_error(self, request, client_address):  # le navigateur coupe souvent des connexions : pas de trace
            pass

    srv = Serveur(('127.0.0.1', 0), Gestionnaire)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}'


# ---------------------------------------------------------------- outils navigateur
def nouvelle_page(nav, **opts):
    options = dict(viewport={'width': 1280, 'height': 900}, service_workers='block')
    options.update(opts)
    ctx = nav.new_context(**options)
    page = ctx.new_page()
    page.set_default_timeout(60000)
    page.prompt_reponse = None  # réponse donnée aux boîtes prompt() (input() de Python)
    j = {'console': [], 'erreurs JS': [], 'requêtes échouées': [], 'HTTP >= 400': []}
    page.on('console', lambda m: j['console'].append(m.text[:150]) if m.type == 'error' else None)
    page.on('pageerror', lambda e: j['erreurs JS'].append(str(e)[:150]))
    page.on('requestfailed', lambda r: j['requêtes échouées'].append(r.url[-60:]))
    page.on('response', lambda r: j['HTTP >= 400'].append(f'{r.status} {r.url[-60:]}') if r.status >= 400 else None)
    page.on('dialog', lambda d: d.accept(page.prompt_reponse) if (d.type == 'prompt' and page.prompt_reponse) else d.dismiss())
    return ctx, page, j


def ouvrir(page, base, chemin='/'):
    page.goto(base + chemin, wait_until='load')
    try:
        page.wait_for_selector('[data-testid=intro-loader]', state='hidden', timeout=15000)
    except PWTimeout:
        pass


def aller(page, section):
    page.evaluate('n => window.navTo(n)', section)
    page.wait_for_timeout(400)


def python_pret(page, delai=90000):
    try:
        page.wait_for_function("() => { const b = document.getElementById('pyodide-status'); return !!b && b.textContent === 'Python prêt'; }",
                               timeout=delai)
        return True
    except PWTimeout:
        return False


def lancer(page, code):
    """Met `code` dans l'éditeur de la console puis clique sur « Exécuter »."""
    page.evaluate("c => cmInstances['main-editor'].setValue(c)", code)
    page.evaluate("document.querySelector('[data-testid=console-run-btn]').click()")


def attendre_sortie(page, texte, delai=30000):
    try:
        page.wait_for_function("t => (document.querySelector('[data-testid=console-output]').innerText || '').includes(t)", arg=texte, timeout=delai)
        return True
    except PWTimeout:
        return False


def sortie(page):
    return page.inner_text('[data-testid=console-output]').strip().replace('\n', ' | ')[:160]


# ---------------------------------------------------------------- groupes de tests
def groupe_chargement(nav, base, site):
    ctx, page, j = nouvelle_page(nav)
    ouvrir(page, base)
    m = page.evaluate("""() => { const n = performance.getEntriesByType('navigation')[0], r = performance.getEntriesByType('resource');
      return { load: Math.round(n.loadEventEnd), requetes: r.length + 1,
               ko: Math.round((r.reduce((s, e) => s + (e.transferSize || 0), 0) + (n.transferSize || 0)) / 1024) }; }""")
    info(f"premier chargement : {m['requetes']} requêtes, {m['ko']} Ko, événement load à {m['load']} ms (réseau local)")
    verifier('Accueil', 'chargement sans erreur JS, sans ressource manquante, sans violation CSP',
             not any(j.values()), json.dumps(j, ensure_ascii=False)[:300])
    avant = sum(len(v) for v in j.values())
    absentes = []
    for n in SECTIONS:
        aller(page, n)
        if not page.evaluate("n => document.querySelector('#section-' + n).classList.contains('is-view')", n):
            absentes.append(n)
    verifier('Navigation', f'les {len(SECTIONS)} sections s\'affichent', not absentes, ', '.join(absentes))
    verifier('Navigation', 'aucune erreur pendant la navigation', sum(len(v) for v in j.values()) == avant,
             json.dumps(j, ensure_ascii=False)[:300])
    # ouvrir puis fermer un chapitre
    aller(page, 'cours')
    r = page.evaluate("""() => { try { const ch = (typeof CHAPTERS !== 'undefined') ? CHAPTERS[0] : null;
      if (!ch) return 'CHAPTERS introuvable'; window.openLesson(ch.id); return 'ok'; } catch (e) { return String(e); } }""")
    visible = "() => document.querySelector('[data-testid=lesson-reader]').classList.contains('visible')"
    page.wait_for_timeout(600)
    ouvert = r == 'ok' and page.evaluate(visible)
    page.evaluate("const b = document.querySelector('[data-testid=lesson-back-btn]'); if (b) b.click();")
    page.wait_for_timeout(600)
    ferme = not page.evaluate(visible) and page.evaluate("document.querySelector('#section-cours').classList.contains('is-view')")
    verifier('Cours', 'ouvrir puis fermer un chapitre', ouvert and ferme, f'ouvert={ouvert} fermé={ferme} ({r})')
    verifier('Épreuves', 'démarrer / terminer un sujet chronométré', None, 'non automatisé : à vérifier à la main')
    ctx.close()


def groupe_console(nav, base, site):
    ctx, page, j = nouvelle_page(nav)
    ouvrir(page, base)
    aller(page, 'console')
    t0 = time.time()
    page.click('#section-console .CodeMirror')  # le focus dans l'éditeur préchauffe Python
    verifier('Console', 'Python (Pyodide dans le worker) démarre au premier focus de l\'éditeur', python_pret(page))
    info(f'Python prêt en {time.time() - t0:.1f} s (premier démarrage)')
    # 1) saisie réelle au clavier dans CodeMirror (fermeture automatique des parenthèses comprise)
    page.click('#section-console .CodeMirror')
    page.keyboard.press('Control+A')
    page.keyboard.type('print(6*7)')
    page.evaluate("document.querySelector('[data-testid=console-run-btn]').click()")
    verifier('Console', 'taper au clavier puis exécuter un calcul', attendre_sortie(page, '42'), sortie(page))
    # 2) erreurs : le message doit rester lisible
    lancer(page, 'print(')
    verifier('Console', 'erreur de syntaxe affichée proprement', attendre_sortie(page, 'SyntaxError'), sortie(page))
    lancer(page, 'print(1/0)')
    ok = attendre_sortie(page, 'ZeroDivisionError')
    verifier('Console', 'erreur d\'exécution affichée proprement', ok and 'PythonError' not in sortie(page), sortie(page))
    # 3) input() : le worker demande la saisie, la page la fournit
    page.prompt_reponse = 'Zoé'
    lancer(page, 'nom = input("Nom ? ")\nprint("Salut", nom)')
    verifier('Console', 'input() fonctionne (saisie demandée puis relancée)', attendre_sortie(page, 'Salut Zoé'), sortie(page))
    # 4) deux clics très rapprochés sur « Exécuter »
    page.evaluate("c => cmInstances['main-editor'].setValue(c)", 'print("deux")')
    page.evaluate("() => { const b = document.querySelector('[data-testid=console-run-btn]'); b.click(); b.click(); }")
    ok = attendre_sortie(page, 'deux')
    page.wait_for_timeout(800)
    verifier('Console', 'deux exécutions rapides de suite restent cohérentes', ok and 'Erreur' not in sortie(page), sortie(page))
    # 5) boucle infinie : la page reste fluide, « Arrêter » apparaît, Python repart
    lancer(page, 'while True:\n    pass')
    try:
        page.wait_for_selector('[data-testid=py-stop-btn]', timeout=15000)
        apparu = True
    except PWTimeout:
        apparu = False
    verifier('Console', 'le bouton « Arrêter » apparaît pendant une boucle infinie', apparu)
    if apparu:
        ms = page.evaluate("new Promise(r => { const t = performance.now(); requestAnimationFrame(() => r(performance.now() - t)); })")
        verifier('Console', 'la page reste fluide pendant la boucle infinie', ms < 500, f'{ms:.0f} ms pour une image')
        page.evaluate("document.querySelector('[data-testid=py-stop-btn]').click()")
        verifier('Console', '« Arrêter » interrompt le programme avec un message clair', attendre_sortie(page, 'arrêtée', 15000), sortie(page))
        lancer(page, 'print("apres")')
        verifier('Console', 'Python est relancé et refonctionne après « Arrêter »', attendre_sortie(page, 'apres', 90000), sortie(page))
    # 6) délai maximal (10 s) sans cliquer sur Arrêter
    lancer(page, 'while True:\n    pass')
    verifier('Console', 'le délai de 10 s arrête une boucle infinie avec un message clair', attendre_sortie(page, 'dépassé', 40000), sortie(page))
    lancer(page, 'print("encore")')
    verifier('Console', 'Python refonctionne après le délai dépassé', attendre_sortie(page, 'encore', 90000), sortie(page))
    # 7) le code de la console survit à un rechargement
    page.evaluate("cmInstances['main-editor'].setValue('x = 123')")
    page.wait_for_timeout(900)
    page.reload()
    aller(page, 'console')
    page.wait_for_function("typeof cmInstances !== 'undefined' && cmInstances['main-editor']", timeout=15000)
    verifier('Progression', 'le code de la console est restauré après rechargement',
             page.evaluate("cmInstances['main-editor'].getValue()") == 'x = 123')
    ctx.close()


def groupe_exercices(nav, base, site):
    ctx, page, j = nouvelle_page(nav)
    ouvrir(page, base)
    aller(page, 'exercices')
    page.set_default_timeout(280000)
    r = page.evaluate("""async () => {
      const sortie = { total: 0, ok: 0, ko: [], manquants: [], departOK: [] };
      await (typeof pyBoot === 'function' ? pyBoot() : getPyodide());
      for (const [id, theme, niveau, titre, enonce, depart, solution] of window.EXERCISE_BANK) {
        const ta = document.getElementById(id);
        if (!ta) { sortie.manquants.push(id); continue; }
        sortie.total++;
        for (const variante of ['solution', 'depart']) {
          ta.value = variante === 'solution' ? solution : depart;
          await window.validateExercise(id);
          const h = document.querySelector('#report-' + id + ' .test-report-header');
          const reussi = !!h && h.classList.contains('all-pass');
          if (variante === 'solution') { if (reussi) sortie.ok++; else sortie.ko.push(id + ' (' + (h ? h.textContent.trim().slice(0, 50) : 'aucun rapport') + ')'); }
          else if (reussi) sortie.departOK.push(id);
        }
      }
      return sortie;
    }""")
    verifier('Exercices', f"les {r['total']} solutions de référence sont acceptées", not r['ko'] and r['total'] > 0,
             f"{len(r['ko'])} refusées : " + '; '.join(r['ko'][:12]))
    verifier('Exercices', 'chaque exercice de la banque existe dans la page', not r['manquants'],
             f"{len(r['manquants'])} absents : " + ', '.join(r['manquants'][:15]))
    verifier('Exercices', 'le code de départ n\'est jamais accepté tel quel (tests assez stricts)', not r['departOK'],
             f"{len(r['departOK'])} exercices : " + ', '.join(r['departOK'][:20]))
    ctx.close()


def montrer(page, ident):
    """Fait défiler la carte d'exercice : l'éditeur CodeMirror n'est créé que lorsqu'elle devient visible."""
    page.evaluate("i => document.getElementById(i).closest('.exercise-card').scrollIntoView({ block: 'center' })", ident)
    page.wait_for_function('i => typeof cmInstances !== "undefined" && cmInstances[i]', arg=ident, timeout=20000)


def groupe_persistance(nav, base, site):
    ctx, page, j = nouvelle_page(nav)
    ouvrir(page, base)
    aller(page, 'exercices')
    cible = page.evaluate("""() => { const g = window.GEN_TESTS;
      const b = window.EXERCISE_BANK.find(e => g[e[0]] && g[e[0]].type === 'call' && document.getElementById(e[0]));
      return b ? [b[0], b[6]] : null; }""")
    if not cible:
        verifier('Progression', 'exercice de test introuvable', None)
        return
    ident, solution = cible
    montrer(page, ident)
    # 1) l'élève tape la bonne réponse dans l'éditeur puis valide
    page.evaluate('([i, s]) => cmInstances[i].setValue(s)', [ident, solution])
    page.wait_for_timeout(900)  # la sauvegarde automatique attend 400 ms
    page.evaluate("i => document.getElementById('validate-btn-' + i).click()", ident)
    sel = f'#report-{ident} .test-report-header.all-pass'
    try:
        page.wait_for_selector(sel, timeout=60000)
        valide = True
    except PWTimeout:
        valide = False
    verifier('Progression', f'valider la bonne réponse de {ident}', valide)
    # 2) rechargement : éditeur, textarea (lu par la validation) et état « fait »
    page.reload()
    aller(page, 'exercices')
    montrer(page, ident)
    etat = page.evaluate("""i => ({ cm: cmInstances[i].getValue(), ta: document.getElementById(i).value,
      fait: document.getElementById(i).closest('.exercise-card').classList.contains('done') })""", ident)
    verifier('Progression', 'après rechargement : le code est restauré dans l\'éditeur', etat['cm'] == solution)
    verifier('Progression', 'après rechargement : l\'exercice reste marqué « fait »', etat['fait'])
    verifier('Progression', 'après rechargement : le champ lu par « Valider » contient le code affiché',
             etat['ta'] == solution, 'la validation testerait le code de départ au lieu du code affiché')
    # 3) valider sans retoucher l'éditeur
    page.evaluate("i => document.getElementById('validate-btn-' + i).click()", ident)
    try:
        page.wait_for_selector(sel, timeout=60000)
        ok = True
    except PWTimeout:
        ok = False
    verifier('Progression', 'après rechargement : « Valider » sans retoucher le code réussit', ok)
    ctx.close()


def groupe_pwa(nav, base, site):
    ctx, page, j = nouvelle_page(nav, service_workers='allow')
    ouvrir(page, base)
    page.evaluate('navigator.serviceWorker.ready.then(() => true)')
    try:
        page.wait_for_function("""async () => { const k = await caches.keys();
          const a = k.find(n => n.startsWith('nsi-app-')), p = k.find(n => n.startsWith('nsi-pyodide-'));
          if (!a || !p) return false;
          return (await (await caches.open(p)).keys()).length >= 6 && (await (await caches.open(a)).keys()).length > 0; }""",
                               timeout=120000)
    except PWTimeout:
        pass
    sw = (site / 'sw.js').read_text(encoding='utf-8')
    prevus = len(json.loads(re.search(r'const PRECACHE = (\[.*?\]);', sw, re.S).group(1)))
    en_cache = page.evaluate("async () => { const a = (await caches.keys()).find(n => n.startsWith('nsi-app-')); return a ? (await (await caches.open(a)).keys()).length : 0; }")
    verifier('PWA', 'le précache est complet après l\'installation', en_cache >= prevus, f'{en_cache} en cache / {prevus} prévus')
    verifier('PWA', 'le service worker contrôle la page', page.evaluate('!!navigator.serviceWorker.controller'))
    # hors ligne
    ctx.set_offline(True)
    page.reload(wait_until='load')
    verifier('PWA', 'recharger hors ligne : la page d\'accueil s\'affiche', page.locator('[data-testid=hero-title]').is_visible())
    aller(page, 'console')
    page.click('#section-console .CodeMirror')  # le focus dans l'éditeur lance Python
    pret = python_pret(page, 60000)
    if pret:
        lancer(page, 'print(40 + 2)')
        verifier('PWA', 'hors ligne : Python s\'exécute depuis le cache', attendre_sortie(page, '42'), sortie(page))
    else:
        verifier('PWA', 'hors ligne : Python s\'exécute depuis le cache', False, 'Python ne démarre pas hors ligne')
    rep = page.goto(base + '/mentions-legales')
    verifier('PWA', 'hors ligne : la page « mentions légales » est disponible', bool(rep) and rep.status == 200 and 'entions' in page.inner_text('h1'))
    rep = page.goto(base + '/page-qui-n-existe-pas')
    verifier('PWA', 'hors ligne : une adresse inconnue retombe sur l\'accueil', bool(rep) and page.locator('[data-testid=hero-title]').is_visible())
    ctx.set_offline(False)
    ouvrir(page, base)
    # mise à jour : on change un fichier puis on régénère sw.js comme le fait Vercel au déploiement
    ancien = page.evaluate("async () => (await caches.keys()).find(n => n.startsWith('nsi-app-'))")
    page.evaluate('window.__avant = 1')
    app = site / 'app.js'
    app.write_text(app.read_text(encoding='utf-8') + '\n// e2e : version 2\n', encoding='utf-8')
    subprocess.run(['node', 'tools/update-sw.mjs'], cwd=site, check=True, capture_output=True)
    page.evaluate('navigator.serviceWorker.getRegistration().then(r => r.update())')
    try:
        page.wait_for_selector('[data-testid=update-toast]', timeout=60000)
        banniere = True
    except PWTimeout:
        banniere = False
    verifier('PWA', 'une nouvelle version affiche la bannière « Mettre à jour »', banniere)
    if banniere:
        page.wait_for_timeout(1500)
        verifier('PWA', 'la page ne se recharge pas toute seule (un exercice en cours est protégé)', page.evaluate('window.__avant === 1'))
        page.evaluate("document.querySelector('[data-testid=update-toast] .toast-btn-main').click()")
        try:
            page.wait_for_function("""async (ancien) => { const k = (await caches.keys()).filter(n => n.startsWith('nsi-app-'));
              return window.__avant === undefined && k.length === 1 && k[0] !== ancien; }""", arg=ancien, timeout=60000)
            propre = True
        except PWTimeout:
            propre = False
        verifier('PWA', 'après « Mettre à jour » : page rechargée, un seul cache d\'app, ancien cache supprimé', propre)
        corps = ''
        for _ in range(5):  # la page peut encore être en train de se recharger
            try:
                page.wait_for_load_state('load')
                page.wait_for_timeout(1000)
                corps = page.evaluate("fetch('/app.js').then(r => r.text())")
                break
            except Exception:
                continue
        verifier('PWA', 'après mise à jour : le script servi est celui de la nouvelle version', corps.rstrip().endswith('// e2e : version 2'))
    verifier('PWA', 'aucune erreur JS pendant tout le scénario', not j['erreurs JS'], json.dumps(j['erreurs JS'])[:200])
    ctx.close()


def groupe_acces(nav, base, site):
    # petit écran : aucun débordement horizontal
    ctx, page, j = nouvelle_page(nav, viewport={'width': 360, 'height': 740}, is_mobile=True, has_touch=True)
    ouvrir(page, base)
    trop_larges = []
    for n in SECTIONS:
        aller(page, n)
        exces = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        if exces > 1:
            trop_larges.append(f'{n} (+{exces}px)')
    verifier('Mobile', 'aucune section ne déborde en largeur sur 360 px', not trop_larges, ', '.join(trop_larges))
    ctx.close()
    # clavier seul : chaque arrêt de tabulation a un nom et un focus visible
    ctx, page, j = nouvelle_page(nav)
    ouvrir(page, base)
    sans_nom, sans_focus, arrets = [], [], 0
    for _ in range(18):
        page.keyboard.press('Tab')
        a = page.evaluate("""() => { const el = document.activeElement; if (!el || el === document.body) return null;
          const cs = getComputedStyle(el);
          const nom = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.getAttribute('alt') || el.value || '').trim().slice(0, 30);
          return { tag: el.tagName.toLowerCase() + (el.id ? '#' + el.id : ''), nom,
                   visible: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none' }; }""")
        if not a:
            continue
        arrets += 1
        if not a['nom']:
            sans_nom.append(a['tag'])
        if not a['visible']:
            sans_focus.append(a['tag'])
    verifier('Clavier', f'{arrets} premiers arrêts de tabulation : tous ont un nom accessible', arrets > 0 and not sans_nom, ', '.join(sans_nom))
    verifier('Clavier', 'ces arrêts ont un indicateur de focus visible', arrets > 0 and not sans_focus, ', '.join(sans_focus))
    ctx.close()
    # audit automatique axe-core (facultatif)
    axe = os.environ.get('AXE_JS', '')
    if not axe or not Path(axe).is_file():
        verifier('Accessibilité', 'audit axe-core', None, 'non lancé (définir AXE_JS=chemin/vers/axe.min.js)')
        return
    ctx, page, j = nouvelle_page(nav, bypass_csp=True, reduced_motion='reduce')  # sans animation : axe mesure les vraies couleurs
    ouvrir(page, base)
    page.add_script_tag(path=axe)
    regles = {}
    for n in SECTIONS:
        aller(page, n)
        page.wait_for_timeout(1500)  # laisse finir les animations d'apparition
        for ident, impact, nb, aide in page.evaluate("""() => axe.run(document, { resultTypes: ['violations'] })
            .then(r => r.violations.map(v => [v.id, v.impact, v.nodes.length, v.help]))"""):
            cle = (ident, impact, aide)
            regles[cle] = regles.get(cle, 0) + nb
    graves = {k: v for k, v in regles.items() if k[1] in ('critical', 'serious')}
    verifier('Accessibilité', 'axe-core : aucune violation critique ou sérieuse', not graves,
             '; '.join(f'{k[0]} x{v} ({k[2][:50]})' for k, v in sorted(graves.items(), key=lambda x: -x[1])[:8]))
    autres = {k: v for k, v in regles.items() if k not in graves}
    if autres:
        info('axe-core, violations mineures : ' + '; '.join(f'{k[0]} x{v}' for k, v in sorted(autres.items(), key=lambda x: -x[1])[:6]))
    ctx.close()


def groupe_sql(nav, base, site):
    """Bac à sable SQL : vrai Chromium, vraie CSP, vrai Worker, vrai IndexedDB."""
    cm_js = "t => document.querySelector('#lab-editor .CodeMirror').CodeMirror.setValue(t)"
    ctx, page, j = nouvelle_page(nav)
    ouvrir(page, base, '/#sqllab')
    page.wait_for_selector('[data-testid=lab-empty]', state='visible')
    verifier('Bac SQL', 'la page vide propose de créer une première base', True)

    page.click('[data-testid=lab-start-classe]')  # Python se charge au premier usage
    try:
        page.wait_for_selector('[data-testid=lab-base-item]', timeout=90000)
        cree = True
    except PWTimeout:
        cree = False
    verifier('Bac SQL', 'création d\'une base « Classe »', cree)
    if not cree:
        ctx.close()
        return
    verifier('Bac SQL', 'le schéma montre les 3 tables', page.locator('[data-testid=lab-table-card]').count() == 3)

    page.click('[data-testid=lab-run]')
    page.wait_for_selector('[data-testid=lab-grid] tbody tr')
    n = page.locator('[data-testid=lab-grid] tbody tr').count()
    verifier('Bac SQL', 'le brouillon de départ (JOIN + GROUP BY) affiche 6 lignes', n == 6, str(n))

    page.evaluate(cm_js, 'SELEC * FROM eleves;')
    page.click('[data-testid=lab-run]')
    page.wait_for_selector('[data-testid=lab-error]')
    verifier('Bac SQL', 'une faute de frappe est expliquée en français', 'Erreur de syntaxe' in page.inner_text('[data-testid=lab-error]'))

    page.evaluate(cm_js, "INSERT INTO eleves (prenom, nom, classe) VALUES ('Zoé', 'Petit', 'T1');")
    page.click('#lab-editor .CodeMirror')  # vraie frappe clavier : Ctrl+Entrée exécute
    page.keyboard.press('Control+Enter')
    page.wait_for_selector('[data-testid=lab-result]:has-text("1 ligne ajoutée")')
    verifier('Bac SQL', 'Ctrl+Entrée exécute la requête (INSERT)', True)

    page.click('[data-testid=lab-tab-tables]')
    page.wait_for_selector('[data-testid=lab-grid-vue] tbody tr')
    n = page.locator('[data-testid=lab-grid-vue] tbody tr').count()
    verifier('Bac SQL', 'onglet Tables : la table « eleves » s\'affiche avec ses 7 lignes', n == 7, str(n))
    verifier('Bac SQL', 'onglet Tables : la clé primaire est repérée dans l\'en-tête', page.locator('[data-testid=lab-grid-vue] thead .lab-flag-pk').count() == 1)
    page.click('[data-testid=lab-tab-requetes]')

    page.evaluate(cm_js, 'CREATE TABLE salles (id INTEGER PRIMARY KEY, nom TEXT NOT NULL);')
    page.click('[data-testid=lab-run]')
    page.click('[data-testid=lab-viewtable]')
    page.wait_for_selector('[data-testid=lab-grid-vue] .lab-vide')
    verifier('Bac SQL', 'une table vide s\'affiche avec ses colonnes et un message', page.locator('[data-testid=lab-grid-vue] thead th').count() == 3)

    with page.expect_download() as dl:
        page.click('[data-testid=lab-export]')
    verifier('Bac SQL', 'export : le navigateur télécharge ma_classe.sqlite', dl.value.suggested_filename == 'ma_classe.sqlite', dl.value.suggested_filename)

    page.wait_for_timeout(1000)  # laisse partir l'enregistrement du brouillon
    page.reload(wait_until='load')
    page.wait_for_selector('[data-testid=lab-base-item]')
    page.wait_for_selector('[data-testid=lab-table-card]')
    verifier('Bac SQL', 'après rechargement : la base et ses 4 tables sont toujours là', page.locator('[data-testid=lab-table-card]').count() == 4)
    page.click('[data-testid=lab-tab-tables]')
    page.wait_for_selector('[data-testid=lab-grid-vue] tbody tr')
    verifier('Bac SQL', 'après rechargement : les données sont intactes', '7 lignes' in page.inner_text('[data-testid=lab-vue-resume]'))

    ctx2, page2, j2 = nouvelle_page(nav)  # un autre visiteur = un autre contexte de navigateur
    ouvrir(page2, base, '/#sqllab')
    page2.wait_for_selector('[data-testid=lab-empty]', state='visible')
    verifier('Bac SQL', 'un autre visiteur ne voit pas ces bases', page2.locator('[data-testid=lab-base-item]').count() == 0)

    verifier('Bac SQL', 'aucune erreur JS, requête échouée ni violation CSP', not any(j.values()) and not any(j2.values()),
             json.dumps({**j, 'visiteur 2': j2}, ensure_ascii=False)[:300])
    ctx.close()
    ctx2.close()


GROUPES = {'chargement': groupe_chargement, 'console': groupe_console, 'exercices': groupe_exercices,
           'persistance': groupe_persistance, 'pwa': groupe_pwa, 'acces': groupe_acces, 'sql': groupe_sql}


def main():
    choix = sys.argv[1:] or list(GROUPES)
    if any(c not in GROUPES for c in choix):
        sys.exit('Groupes possibles : ' + ', '.join(GROUPES))
    site = Path(tempfile.mkdtemp(prefix='nsi-e2e-')) / 'site'
    shutil.copytree(RACINE, site, ignore=shutil.ignore_patterns('.git', 'node_modules', '__pycache__'))
    srv, base = demarrer_serveur(site)
    with sync_playwright() as p:
        nav = p.chromium.launch(args=['--no-sandbox'])
        for nom in choix:
            print(f'\n== {nom} ==', flush=True)
            try:
                GROUPES[nom](nav, base, site)
            except Exception as e:  # un groupe qui plante ne doit pas bloquer les suivants
                verifier(nom, 'le groupe de tests a planté', False, repr(e)[:300])
        nav.close()
    srv.shutdown()
    shutil.rmtree(site.parent, ignore_errors=True)
    ok = sum(1 for r in RESULTATS if r[2] is True)
    ko = sum(1 for r in RESULTATS if r[2] is False)
    nd = sum(1 for r in RESULTATS if r[2] is None)
    print(f'\nRésultat : {ok} OK, {ko} échec(s), {nd} non testé(s)')
    sys.exit(1 if ko else 0)


if __name__ == '__main__':
    main()
