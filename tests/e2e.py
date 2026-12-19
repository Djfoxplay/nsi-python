#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Tests de bout en bout du site « NSI Python : révisions Terminale ».

Ce que fait ce script :
  1. il copie le site dans un dossier temporaire et le sert comme Vercel le fait
     (cleanUrls + en-têtes de vercel.json, donc la vraie politique CSP) ;
  2. il pilote un vrai Chromium (Playwright) : chargement, navigation, console Python,
     bouton « Arrêter », tous les exercices (solution ET code de départ), sauvegarde,
     hors-ligne et mise à jour de la PWA, accessibilité de base ;
  3. groupes gate et gate-sw : ils lancent tests/gate-server.mjs (le vrai middleware et la vraie fonction
     d'authentification, mots de passe de TEST) et testent la page de mot de passe, la session et le service worker.

Installation (une seule fois) :  pip install playwright   puis   playwright install chromium
Lancement :   python tests/e2e.py                  (tous les groupes)
              python tests/e2e.py console pwa      (seulement certains groupes)
Groupes : chargement, console, exercices, persistance, pwa, acces, sql, gate, gate-sw
Option : AXE_JS=/chemin/vers/axe.min.js active l'audit d'accessibilité automatique (axe-core).
Rien n'est envoyé sur internet : tout tourne en local.
"""
import hashlib
import hmac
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


# ---------------------------------------------------------------- gate (mot de passe)
# Ces groupes lancent tests/gate-server.mjs : un serveur Node qui exécute le VRAI middleware.js et le VRAI api/auth.js
# du dépôt (mots de passe de TEST définis ici, jamais ceux du vrai site). Ils testent la gate dans Chromium.
MDP_TEST = 'mot-de-passe-e2e'
SECRET_TEST = 'secret-e2e-' + os.urandom(8).hex()
CAPTURES = Path(tempfile.gettempdir()) / 'nsi-gate-captures'


class ServeurGate:
    """Serveur Node de la gate. sw_ancien : fichier sw.js d'avant la correction (test de migration)."""

    def __init__(self, sw_ancien=None):
        env = dict(os.environ, SITE_PASSWORD=MDP_TEST, SESSION_SECRET=SECRET_TEST)
        if sw_ancien:
            env['SW_ANCIEN'] = str(sw_ancien)
        self.proc = subprocess.Popen(['node', 'tests/gate-server.mjs', '--port', '0', '--hooks'], cwd=RACINE, env=env,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        minuteur = threading.Timer(25, self.proc.kill)
        minuteur.start()
        self.port, self.sortie = None, ''
        for ligne in self.proc.stdout:
            self.sortie += ligne
            m = re.match(r'LISTENING (\d+)', ligne)
            if m:
                self.port = int(m.group(1))
                break
        minuteur.cancel()
        if not self.port:
            raise RuntimeError('le serveur de test de la gate ne démarre pas (as-tu lancé « npm install » ?) : ' + self.sortie[-300:])
        threading.Thread(target=lambda: [None for _ in self.proc.stdout], daemon=True).start()  # vide le tuyau
        self.base = f'http://127.0.0.1:{self.port}'

    def ancien_sw(self, actif):
        import urllib.request
        urllib.request.urlopen(f"{self.base}/__test/sw/{'ancien' if actif else 'nouveau'}").read()

    def arreter(self):
        self.proc.terminate()
        try:
            self.proc.wait(5)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def jeton_test(exp, secret=None):
    """Cookie de session fabriqué avec le secret de TEST (pour simuler un cookie expiré ou altéré)."""
    mac = hmac.new((secret or SECRET_TEST).encode(), str(exp).encode(), hashlib.sha256).hexdigest()
    return f'{exp}.{mac}'


def contexte_gate(nav, base, ip, **opts):
    """Contexte de test : une adresse IP à lui (les essais ratés sont comptés par IP), animations réduites par défaut."""
    options = dict(extra_http_headers={'x-forwarded-for': ip}, reduced_motion='reduce')
    options.update(opts)
    ctx, page, j = nouvelle_page(nav, **options)
    page.requetes = []
    page.on('request', lambda r: page.requetes.append(urlsplit(r.url).path))
    return ctx, page, j


def est_gate(page):
    return 'accès protégé' in page.title() and page.locator('#win').count() == 1 and page.locator('[data-testid=hero-title]').count() == 0


def est_accueil(page):
    return page.locator('[data-testid=hero-title]').count() == 1 and page.locator('#win').count() == 0


def attendre_gate(page, delai=25000):
    page.wait_for_selector('#form:not([hidden])', timeout=delai)


def attendre_accueil(page, delai=45000):
    # « attached » et non « visible » : avec un lien profond (#exercices) l'accueil est masqué au profit de la section demandée
    page.wait_for_selector('[data-testid=hero-title]', state='attached', timeout=delai)
    try:
        page.wait_for_selector('[data-testid=intro-loader]', state='hidden', timeout=30000)
    except PWTimeout:
        pass


def saisir(page, mdp):
    page.fill('#pw', mdp)
    page.press('#pw', 'Enter')


def groupe_gate(nav, base, site):
    try:
        srv = ServeurGate()
    except RuntimeError as e:
        verifier('Gate', 'serveur de test de la gate', None, str(e))
        return
    try:
        _gate_scenarios(nav, srv)
    finally:
        srv.arreter()


def _gate_scenarios(nav, srv):
    b = srv.base
    # ---- 1. visiteur sans session : la gate remplace tout, y compris les adresses directes
    ctx, page, j = contexte_gate(nav, b, '10.0.1.1')
    rep = page.goto(b + '/', wait_until='load')
    attendre_gate(page)
    verifier('Gate', 'sans session, « / » affiche la gate (statut 200)', rep.status == 200 and est_gate(page), f'{rep.status} {page.title()!r}')
    en_tetes = {k.lower(): v for k, v in rep.headers.items()}
    verifier('Gate', 'la gate n\'est jamais mise en cache et n\'est pas indexée',
             en_tetes.get('cache-control') == 'no-store' and 'noindex' in en_tetes.get('x-robots-tag', ''), json.dumps({k: en_tetes.get(k) for k in ('cache-control', 'x-robots-tag')}))
    verifier('Gate', 'la CSP du site s\'applique aussi à la gate', "script-src 'self'" in en_tetes.get('content-security-policy', ''))
    verifier('Gate', 'aucun fichier du site n\'est demandé avant la saisie du mot de passe',
             not any(p in ('/app.js', '/lessons.js', '/exercises.js', '/style.css', '/index.html') for p in page.requetes), str(page.requetes))
    # la gate ne doit produire aucune erreur (polices, CSP, scripts)
    page.wait_for_timeout(500)
    verifier('Gate', 'aucune erreur JS, console, requête échouée ni statut >= 400 sur la gate',
             not any(j[c] for c in j), json.dumps(j, ensure_ascii=False)[:300])
    verifier('Gate', 'les polices du site (Geist Mono, Bricolage) sont chargées sur la gate',
             page.evaluate("document.fonts.ready.then(() => document.fonts.check(\"14px 'Geist Mono'\") && document.fonts.check(\"800 16px 'Bricolage Grotesque'\"))"))
    for chemin in ('/index.html', '/?utm=test', '/inconnu', '/#cours', '/cours'):
        page.goto(b + chemin, wait_until='load')
        verifier('Gate', f'sans session, {chemin} affiche la gate', est_gate(page), page.title())
    ctx.close()

    # ---- 2. fichiers : refus 401 (jamais de HTML à la place d'un script ou d'une image)
    ctx, page, j = contexte_gate(nav, b, '10.0.1.2')
    refus = []
    for chemin in ('/app.js', '/lessons.js', '/exercises.js', '/style.css', '/features.js', '/pwa.js', '/vendor/pyodide/pyodide.asm.js',
                   '/assets/', '/llms-full.txt', '/package.json', '/middleware.js', '/lib/session.js', '/api/auth.js', '/tests/e2e.py',
                   '/gate/..%2fapp.js', '/gate/%2e%2e/app.js', '/gate%2f..%2fapp.js'):
        r = ctx.request.get(b + chemin, max_redirects=0)
        type_ = r.headers.get('content-type', '')
        if not (r.status == 401 and type_.startswith('text/plain')) and not (chemin == '/assets/' and 'text/html' in type_):
            refus.append(f'{chemin} -> {r.status} {type_}')
    verifier('Gate', 'sans session, aucun fichier du site n\'est servi (401 en texte, jamais de HTML ni de contenu)', not refus, '; '.join(refus))
    publics = []
    for chemin, type_ in (('/mentions-legales', 'text/html'), ('/confidentialite', 'text/html'), ('/legal.css', 'text/css'), ('/fonts.css', 'text/css'),
                          ('/THIRD_PARTY_NOTICES.txt', 'text/plain'), ('/robots.txt', 'text/plain'), ('/sitemap.xml', 'xml'), ('/llms.txt', 'text/plain'),
                          ('/manifest.webmanifest', 'manifest'), ('/sw.js', 'javascript'), ('/og-image.png', 'image/png'), ('/icons/icon-192.png', 'image/png'),
                          ('/gate/gate.js', 'javascript'), ('/gate/gate.css', 'text/css')):
        r = ctx.request.get(b + chemin, max_redirects=0)
        if r.status != 200 or type_ not in r.headers.get('content-type', ''):
            publics.append(f"{chemin} -> {r.status} {r.headers.get('content-type', '')}")
    verifier('Gate', 'sans session, ce qui doit rester public l\'est (pages légales, licences, styles, polices, sw.js, aperçu de partage)', not publics, '; '.join(publics))
    r = ctx.request.get(b + '/sw.js')
    verifier('Gate', '/sw.js est du JavaScript (un service worker déjà installé peut donc se mettre à jour)', 'javascript' in r.headers.get('content-type', '') and 'caches.open' in r.text())
    r = ctx.request.get(b + '/gate/session')
    verifier('Gate', 'la sonde /gate/session répond 401 sans session', r.status == 401)
    ctx.close()

    # ---- 3. pages légales lisibles sans mot de passe, avec leur mise en forme
    ctx, page, j = contexte_gate(nav, b, '10.0.1.3')
    for chemin, titre in (('/mentions-legales', 'Mentions légales'), ('/confidentialite', 'Politique de confidentialité')):
        page.goto(b + chemin, wait_until='load')
        page.evaluate('document.fonts.ready')
        fond = page.evaluate('getComputedStyle(document.body).backgroundColor')
        police = page.evaluate("getComputedStyle(document.querySelector('h1')).fontFamily")
        verifier('Gate', f'{chemin} sans session : page lisible et mise en forme',
                 titre in page.inner_text('h1') and fond == 'rgb(13, 13, 15)' and 'Bricolage' in police, f'{fond} {police}')
    verifier('Gate', 'les pages légales ne produisent ni erreur ni ressource refusée sans session', not any(j[c] for c in j), json.dumps(j, ensure_ascii=False)[:300])
    verifier('Gate', 'la confidentialité décrit le cookie de session', 'nsi_session' in page.content())
    ctx.close()

    # ---- 4. mauvais mot de passe, puis blocage
    ctx, page, j = contexte_gate(nav, b, '10.0.1.4')
    page.goto(b + '/', wait_until='load')
    attendre_gate(page)
    saisir(page, 'pas-le-bon')
    page.wait_for_selector('.err', timeout=15000)
    verifier('Gate', 'mauvais mot de passe : message d\'erreur, la gate reste affichée',
             'PermissionError' in page.inner_text('#out') and '4 essais restants' in page.inner_text('#out') and est_gate(page))
    verifier('Gate', 'mauvais mot de passe : le champ est vidé et garde le focus', page.input_value('#pw') == '' and page.evaluate('document.activeElement.id') == 'pw')
    verifier('Gate', 'mauvais mot de passe : aucun cookie posé', not [c for c in ctx.cookies() if c['name'] == 'nsi_session'])
    for _ in range(4):
        n = page.locator('.err').count()
        saisir(page, 'toujours-faux')
        page.wait_for_function('n => document.querySelectorAll(".err").length > n', arg=n, timeout=15000)
    saisir(page, MDP_TEST)
    page.wait_for_function('() => document.querySelector("#out").innerText.includes("RateLimitError")', timeout=15000)
    verifier('Gate', 'après 5 échecs, même le bon mot de passe est refusé un moment (RateLimitError)', est_gate(page) and not [c for c in ctx.cookies() if c['name'] == 'nsi_session'])
    verifier('Gate', 'aucune erreur JS pendant les essais ratés', not j['erreurs JS'], json.dumps(j['erreurs JS'])[:200])
    ctx.close()

    # ---- 5. bon mot de passe : accueil, cookie, rechargement, nouvelle session, expiration
    ctx, page, j = contexte_gate(nav, b, '10.0.1.5')
    page.goto(b + '/#exercices', wait_until='load')
    attendre_gate(page)
    saisir(page, MDP_TEST)
    attendre_accueil(page)
    verifier('Gate', 'bon mot de passe : l\'accueil s\'affiche à la même adresse, sans quitter la page', est_accueil(page) and urlsplit(page.url).path == '/', page.url)
    cookie = next((c for c in ctx.cookies() if c['name'] == 'nsi_session'), None)
    duree = (cookie['expires'] - time.time()) / 86400 if cookie else 0
    verifier('Gate', 'cookie de session : HttpOnly, Secure, SameSite=Lax, 7 jours',
             bool(cookie) and cookie['httpOnly'] and cookie['secure'] and cookie['sameSite'] == 'Lax' and 6.9 < duree < 7.1, json.dumps(cookie)[:200] if cookie else 'absent')
    verifier('Gate', 'le cookie de session est invisible pour JavaScript', 'nsi_session' not in page.evaluate('document.cookie'))
    verifier('Gate', 'après connexion, le lien profond (#exercices) est conservé et la section demandée s\'affiche',
             page.evaluate('location.hash') == '#exercices' and page.locator('#section-exercices').is_visible())
    for chemin in ('/', '/index.html', '/#console'):
        page.goto(b + chemin, wait_until='load')
        page.wait_for_timeout(300)
        verifier('Gate', f'avec session, {chemin} affiche le site', est_accueil(page), page.title())
    page.reload(wait_until='load')
    verifier('Gate', 'avec session, le rechargement garde le site', est_accueil(page))
    # fetch() du navigateur : il envoie le cookie HttpOnly (l'API de test de Playwright ne renvoie pas un cookie Secure en http)
    r = page.evaluate("fetch('/app.js').then(r => [r.status, r.headers.get('content-type')])")
    verifier('Gate', 'avec session, les fichiers sont servis', r[0] == 200 and 'javascript' in r[1], str(r))
    verifier('Gate', 'la sonde /gate/session répond 204 avec session', page.evaluate("fetch('/gate/session', {cache: 'no-store'}).then(r => r.status)") == 204)
    verifier('Gate', 'aucune erreur ni ressource manquante sur le site après connexion', not any(j[c] for c in j), json.dumps(j, ensure_ascii=False)[:300])
    # nouvelle session (autre fenêtre privée) : la gate revient
    ctx2, page2, _ = contexte_gate(nav, b, '10.0.1.6')
    page2.goto(b + '/', wait_until='load')
    verifier('Gate', 'une nouvelle session (sans cookie) revoit la gate', est_gate(page2), page2.title())
    ctx2.close()
    # expiration, cookie altéré, cookie supprimé
    for nom, valeur in (('cookie expiré', jeton_test(int(time.time()) - 60)), ('cookie signé avec un autre secret', jeton_test(int(time.time()) + 3600, 'autre-secret')),
                        ('cookie mal formé', 'nimporte-quoi')):
        ctx.clear_cookies()
        ctx.add_cookies([{'name': 'nsi_session', 'value': valeur, 'url': b}])
        page.goto(b + '/', wait_until='load')
        verifier('Gate', f'{nom} : la gate revient', est_gate(page), page.title())
    ctx.add_cookies([{'name': 'nsi_session', 'value': jeton_test(int(time.time()) + 3600), 'url': b}])
    page.goto(b + '/', wait_until='load')
    verifier('Gate', 'un cookie valide fabriqué avec le secret de test est accepté (la vérification est bien celle du serveur)', est_accueil(page))
    ctx.clear_cookies()
    page.reload(wait_until='load')
    verifier('Gate', 'cookie supprimé : la gate revient au rechargement', est_gate(page))
    ctx.close()

    # ---- 6. animation complète (sans animations réduites) et bouton « Passer »
    ctx, page, j = contexte_gate(nav, b, '10.0.1.7', reduced_motion='no-preference')
    t0 = time.time()
    page.goto(b + '/', wait_until='load')
    page.wait_for_timeout(1500)
    verifier('Gate', 'animation : le formulaire n\'apparaît pas tout de suite', page.locator('#form').is_hidden())
    verifier('Gate', 'animation : le bouton « Passer l\'intro » est visible et assez grand', page.locator('#skip').is_visible() and page.locator('#skip').bounding_box()['height'] >= 30)
    page.click('#skip')
    page.wait_for_selector('#form:not([hidden])', timeout=5000)
    verifier('Gate', 'animation : « Passer » affiche aussitôt la question et le champ', 'mot de passe du site' in page.inner_text('#out') and page.evaluate('document.activeElement.id') == 'pw', f'{time.time() - t0:.1f} s')
    page.goto(b + '/', wait_until='load')
    attendre_gate(page, 6000)
    verifier('Gate', 'l\'intro déjà vue n\'est pas rejouée pendant la visite (sessionStorage)', page.locator('#form').is_visible())
    ctx.close()
    ctx, page, j = contexte_gate(nav, b, '10.0.1.8', reduced_motion='no-preference')
    page.goto(b + '/', wait_until='load')
    page.keyboard.press('Escape')
    page.wait_for_selector('#form:not([hidden])', timeout=5000)
    verifier('Gate', 'animation : la touche Échap passe l\'intro', True)
    ctx.close()

    # ---- 7. clavier et lecteur d'écran
    ctx, page, j = contexte_gate(nav, b, '10.0.1.9')
    page.goto(b + '/', wait_until='load')
    attendre_gate(page)
    ordre = []
    page.focus('#pw')
    for _ in range(4):
        ordre.append(page.evaluate("document.activeElement.id || document.activeElement.textContent.trim() || document.activeElement.tagName"))
        page.keyboard.press('Tab')
    verifier('Gate', 'ordre de tabulation : champ, Entrer, Mentions légales, Confidentialité', ordre == ['pw', 'Entrer', 'Mentions légales', 'Confidentialité'], str(ordre))
    page.focus('#pw')
    page.keyboard.press('Tab')
    contour = page.evaluate("getComputedStyle(document.activeElement).outlineStyle + ' ' + getComputedStyle(document.activeElement).outlineWidth")
    verifier('Gate', 'le focus clavier est visible (contour)', contour.startswith('solid') and not contour.endswith(' 0px'), contour)
    verifier('Gate', 'le champ a un nom accessible et un type password',
             page.get_attribute('#pw', 'aria-label') == 'Mot de passe du site' and page.get_attribute('#pw', 'type') == 'password')
    verifier('Gate', 'la gate a un h1, un repère main et une zone d\'annonce pour lecteur d\'écran',
             page.locator('h1').count() == 1 and page.locator('main').count() == 1 and page.get_attribute('#sr', 'role') == 'status' and 'Saisis le mot de passe' in page.inner_text('#sr'))
    verifier('Gate', 'les liens légaux de la gate fonctionnent sans mot de passe',
             page.get_attribute('a[href="/mentions-legales"]', 'href') == '/mentions-legales' and ctx.request.get(b + '/confidentialite').status == 200)
    ctx.close()

    # ---- 8. mise en page sur téléphone et ordinateur
    CAPTURES.mkdir(exist_ok=True)
    tailles = [('android-petit', 360, 740, True), ('iphone-14', 390, 844, True), ('samsung-s', 412, 915, True),
               ('paysage-844x390', 844, 390, True), ('tablette', 820, 1180, True), ('bureau', 1280, 900, False)]
    for nom, w, h, mobile in tailles:
        ctx, page, j = contexte_gate(nav, b, '10.0.2.' + str(10 + len(nom)), viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1)
        page.goto(b + '/', wait_until='load')
        attendre_gate(page)
        page.evaluate('document.fonts.ready')
        mesure = page.evaluate("""() => { const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect();
            return {x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom}; };
          return { debord: document.documentElement.scrollWidth - window.innerWidth, vw: innerWidth, vh: innerHeight,
                   pw: r('#pw'), go: r('.go'), win: r('#win'), liens: [...document.querySelectorAll('.status a')].map(a => { const b = a.getBoundingClientRect(); return [b.height, b.bottom]; }) }; }""")
        dans_ecran = mesure['pw'] and mesure['go'] and mesure['pw']['b'] <= mesure['vh'] + 1 and mesure['go']['b'] <= mesure['vh'] + 1 and mesure['go']['r'] <= mesure['vw'] + 1
        tactile_ok = (not mobile) or (mesure['go']['h'] >= 44 and mesure['pw']['h'] >= 44 and all(l[0] >= 24 for l in mesure['liens']))
        verifier('Gate', f'{nom} ({w}x{h}) : pas de débordement horizontal, champ et bouton entièrement visibles, cibles tactiles assez grandes',
                 mesure['debord'] <= 0 and bool(dans_ecran) and bool(tactile_ok), json.dumps(mesure)[:300])
        page.screenshot(path=str(CAPTURES / f'gate-{nom}.png'))
        if nom == 'iphone-14':
            page.fill('#pw', 'abcdef')
            avant = page.evaluate('[window.scrollX, window.scrollY]')
            page.screenshot(path=str(CAPTURES / 'gate-iphone-14-saisie.png'))
            verifier('Gate', 'téléphone : la saisie ne fait pas défiler ni zoomer la page', avant == [0, 0] and page.evaluate('visualViewport.scale') == 1)
        ctx.close()
    info(f'captures de la gate : {CAPTURES}')


def groupe_gate_sw(nav, base, site):
    """Service worker et gate : l'accueil enregistré ne doit jamais contourner le mot de passe."""
    import urllib.request
    ancien = Path(tempfile.mkdtemp(prefix='nsi-sw-ancien-')) / 'sw-ancien.js'
    try:
        ancien.write_text(subprocess.run(['git', 'show', '15f29a5:sw.js'], cwd=RACINE, check=True, capture_output=True, text=True).stdout, encoding='utf-8')
    except Exception:
        ancien = None
        verifier('Gate SW', 'ancien service worker (commit 15f29a5) lisible pour le test de migration', None, 'git ou l\'historique est indisponible')
    try:
        srv = ServeurGate(ancien)
    except RuntimeError as e:
        verifier('Gate SW', 'serveur de test de la gate', None, str(e))
        return
    try:
        _gate_sw_scenarios(nav, srv, ancien is not None)
    finally:
        srv.arreter()


def _attendre_cache(page, delai=120000):
    try:
        page.wait_for_function("""async () => { const k = await caches.keys(); const a = k.find(n => n.startsWith('nsi-app-'));
          return !!a && !!(await (await caches.open(a)).match('/')); }""", timeout=delai)
        return True
    except PWTimeout:
        return False


def _gate_sw_scenarios(nav, srv, avec_migration):
    b = srv.base
    # ---- A. nouveau service worker : l'accueil enregistré n'est montré qu'avec une session valide
    ctx, page, j = contexte_gate(nav, b, '10.0.3.1', service_workers='allow')
    page.goto(b + '/', wait_until='load')
    attendre_gate(page)
    saisir(page, MDP_TEST)
    attendre_accueil(page)
    page.evaluate('navigator.serviceWorker.ready.then(() => true)')
    pret = _attendre_cache(page)
    verifier('Gate SW', 'avec une session valide, le service worker installe le précache (accueil compris)', pret)
    copie = page.evaluate("""async () => { const a = (await caches.keys()).find(n => n.startsWith('nsi-app-')); const r = await (await caches.open(a)).match('/');
      return r ? await r.text() : ''; }""")
    verifier('Gate SW', 'la copie enregistrée de « / » est le vrai accueil, jamais la gate', 'hero-title' in copie and 'gate-titre' not in copie)
    page.reload(wait_until='load')
    verifier('Gate SW', 'avec session, l\'accueil enregistré s\'affiche', est_accueil(page))
    # la session disparaît (expiration, cookie supprimé) : la gate doit revenir MÊME avec l'accueil en cache
    ctx.clear_cookies()
    page.goto(b + '/', wait_until='load')
    verifier('Gate SW', 'session disparue : la gate s\'affiche, pas l\'accueil enregistré', est_gate(page), page.title())
    page.goto(b + '/index.html', wait_until='load')
    verifier('Gate SW', 'session disparue : /index.html affiche aussi la gate', est_gate(page), page.title())
    ctx.add_cookies([{'name': 'nsi_session', 'value': jeton_test(int(time.time()) - 60), 'url': b}])
    page.goto(b + '/', wait_until='load')
    verifier('Gate SW', 'cookie expiré : la gate s\'affiche', est_gate(page))
    caches_apres = page.evaluate("""async () => { const a = (await caches.keys()).find(n => n.startsWith('nsi-app-')); const r = await (await caches.open(a)).match('/');
      return r ? await r.text() : ''; }""")
    verifier('Gate SW', 'la gate n\'a pas remplacé l\'accueil dans le cache', 'hero-title' in caches_apres and 'gate-titre' not in caches_apres)
    # nouvelle connexion : on retrouve le site
    page.fill('#pw', MDP_TEST) if page.locator('#pw').count() else None
    attendre_gate(page, 15000)
    saisir(page, MDP_TEST)
    attendre_accueil(page)
    verifier('Gate SW', 'après une nouvelle connexion, le site revient', est_accueil(page))
    # hors ligne : la copie enregistrée sert, comme avant la gate
    ctx.set_offline(True)
    page.reload(wait_until='load')
    verifier('Gate SW', 'hors ligne : le site enregistré s\'affiche', est_accueil(page))
    ctx.set_offline(False)
    # un fichier refusé n'entre jamais dans le cache
    ctx.clear_cookies()
    # (les fichiers déjà enregistrés viennent du cache, c'est voulu : on teste un fichier protégé qui n'y est pas)
    resultat = page.evaluate("fetch('/llms-full.txt', {cache: 'no-store'}).then(r => [r.status, r.headers.get('content-type')])")
    dans_cache = page.evaluate("""async () => { const a = (await caches.keys()).find(n => n.startsWith('nsi-app-')); return !!(await (await caches.open(a)).match('/llms-full.txt')); }""")
    verifier('Gate SW', 'session disparue : un fichier non enregistré reçoit 401 (pas du HTML) et n\'entre pas dans le cache',
             resultat[0] == 401 and resultat[1].startswith('text/plain') and not dans_cache, f'{resultat} cache={dans_cache}')
    ctx.close()

    # ---- B. migration : un visiteur dont l'ancien service worker (d'avant la gate) sert encore l'accueil sans mot de passe
    if not avec_migration:
        return
    ctx, page, j = contexte_gate(nav, b, '10.0.3.2', service_workers='allow')
    srv.ancien_sw(True)
    page.goto(b + '/', wait_until='load')
    attendre_gate(page)
    saisir(page, MDP_TEST)
    attendre_accueil(page)
    page.evaluate('navigator.serviceWorker.ready.then(() => true)')
    _attendre_cache(page)
    version_ancienne = page.evaluate("fetch('/sw.js').then(r => r.text()).then(t => t.includes('/gate/session'))")
    verifier('Gate SW', 'migration : le service worker installé est bien l\'ancien (sans sonde de session)', version_ancienne is False)
    ctx.clear_cookies()
    page.goto(b + '/', wait_until='load')
    contourne = est_accueil(page)
    info('migration : avec l\'ancien service worker, le site s\'affiche encore sans session (comportement d\'avant la correction)' if contourne
         else 'migration : l\'ancien service worker ne contourne pas la gate dans ce test')
    # déploiement de la correction : le serveur sert maintenant le nouveau sw.js, le navigateur le détecte
    srv.ancien_sw(False)
    page.evaluate('navigator.serviceWorker.getRegistration().then(r => r.update())')
    try:
        page.wait_for_function("navigator.serviceWorker.getRegistration().then(r => !!r.waiting)", timeout=30000)
        installe = True
    except PWTimeout:
        installe = False
    verifier('Gate SW', 'migration : sans session, le nouveau service worker s\'installe quand même (il peut donc prendre la main)', installe)
    if installe:
        page.evaluate("navigator.serviceWorker.getRegistration().then(r => r.waiting.postMessage({type: 'SKIP_WAITING'}))")
        try:
            page.wait_for_function("navigator.serviceWorker.getRegistration().then(r => r.active && r.active.scriptURL.endsWith('/sw.js') && !r.waiting)", timeout=20000)
        except PWTimeout:
            pass
        page.wait_for_timeout(800)
        page.goto(b + '/', wait_until='load')
        verifier('Gate SW', 'migration : une fois le nouveau service worker actif, la gate s\'affiche à la place de l\'ancien accueil', est_gate(page), page.title())
        attendre_gate(page, 15000)
        saisir(page, MDP_TEST)
        attendre_accueil(page)
        verifier('Gate SW', 'migration : après connexion, le site s\'affiche', est_accueil(page))
        pret = _attendre_cache(page, 90000)
        verifier('Gate SW', 'migration : le précache est complété automatiquement après la connexion', pret)
        ctx.set_offline(True)
        page.reload(wait_until='load')
        verifier('Gate SW', 'migration : le mode hors ligne fonctionne de nouveau', est_accueil(page))
        ctx.set_offline(False)
    ctx.close()
    srv.ancien_sw(False)


GROUPES = {'chargement': groupe_chargement, 'console': groupe_console, 'exercices': groupe_exercices,
           'persistance': groupe_persistance, 'pwa': groupe_pwa, 'acces': groupe_acces, 'sql': groupe_sql,
           'gate': groupe_gate, 'gate-sw': groupe_gate_sw}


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
