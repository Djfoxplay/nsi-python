#!/usr/bin/env python3
"""Génère og-image.png (1200 x 630), l'aperçu affiché quand le lien du site est partagé.
Usage : pip install pillow fonttools brotli  puis  python3 tools/generate-og-image.py
Les polices viennent du dossier fonts/ du projet (conversion woff2 vers ttf dans un dossier temporaire)."""
import os, tempfile
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFilter, ImageFont

RACINE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
BG, SURF, BORD = (13, 13, 15), (22, 22, 26), (52, 52, 58)
TEXTE, MUET = (240, 239, 244), (136, 136, 153)
VIOLET, ORANGE, VERT, ROUGE = (124, 110, 247), (251, 146, 60), (52, 211, 153), (248, 113, 113)
TMP = tempfile.mkdtemp()


def ttf(nom):
    """Convertit fonts/<nom>.woff2 en ttf (Pillow ne lit pas le woff2)."""
    chemin = os.path.join(TMP, nom + '.ttf')
    if not os.path.exists(chemin):
        f = TTFont(os.path.join(RACINE, 'fonts', nom + '.woff2'))
        f.flavor = None
        f.save(chemin)
    return chemin


def police(nom, taille, **axes):
    f = ImageFont.truetype(ttf(nom), taille)
    try:
        valeurs = []
        for a in f.get_variation_axes():
            n = a['name'].decode() if isinstance(a['name'], bytes) else a['name']
            cle = 'wght' if 'eight' in n else 'opsz' if 'ptical' in n else n
            valeurs.append(axes.get(cle, a['default']))
        f.set_variation_by_axes(valeurs)
    except Exception:
        pass
    return f


def main():
    W, H = 1200, 630
    img = Image.new('RGBA', (W, H), BG + (255,))
    lueur = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lueur)
    ld.ellipse([-250, -300, 650, 380], fill=VIOLET + (95,))
    ld.ellipse([650, 300, 1500, 1000], fill=ORANGE + (70,))
    img.alpha_composite(lueur.filter(ImageFilter.GaussianBlur(110)))
    d = ImageDraw.Draw(img)

    # marque en haut à gauche : l'icône de l'application et le nom du site
    icone = Image.open(os.path.join(RACINE, 'icons', 'icon-192.png')).convert('RGBA').resize((76, 76), Image.LANCZOS)
    img.alpha_composite(icone, (72, 64))
    d.text((166, 78), 'NSI', font=police('bricolage-grotesque-latin-opsz', 40, wght=800, opsz=40), fill=TEXTE)
    d.text((246, 78), 'Python', font=police('bricolage-grotesque-latin-opsz', 40, wght=500, opsz=40), fill=MUET)

    # titre sur deux lignes et sous-titre : ils restent à gauche de la fenêtre de terminal
    fd = police('bricolage-grotesque-latin-opsz', 100, wght=800, opsz=96)
    d.text((66, 168), 'Révise le', font=fd, fill=TEXTE)
    d.text((66, 266), 'bac NSI', font=fd, fill=TEXTE)
    fs = police('geist-latin-wght', 31, wght=400)
    d.text((72, 402), 'Cours, exercices corrigés et', font=fs, fill=MUET)
    d.text((72, 446), 'console Python, même sans connexion.', font=fs, fill=MUET)

    # étiquettes (angles légèrement arrondis, pas de pilules) : fond translucide posé sur un calque à part
    calque = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    cd = ImageDraw.Draw(calque)
    x = 72
    ft = police('geist-mono-latin-500', 24)
    for t in ['Première et Terminale', 'POO, SQL, graphes', 'Mode épreuve']:
        w = int(d.textlength(t, font=ft)) + 40
        cd.rounded_rectangle([x, 520, x + w, 572], radius=10, fill=(255, 255, 255, 14), outline=BORD + (255,), width=2)
        x += w + 14
    img.alpha_composite(calque)
    x = 72
    for t in ['Première et Terminale', 'POO, SQL, graphes', 'Mode épreuve']:
        d.text((x + 20, 533), t, font=ft, fill=TEXTE)
        x += int(d.textlength(t, font=ft)) + 40 + 14

    # fenêtre de terminal à droite
    d.rounded_rectangle([744, 150, 1130, 466], radius=22, fill=SURF, outline=BORD, width=2)
    for i, c in enumerate([ROUGE, (251, 191, 36), VERT]):
        d.ellipse([772 + i * 28, 176, 788 + i * 28, 192], fill=c)
    fm = police('geist-mono-latin-500', 26)
    lignes = [[('>>> ', ORANGE), ('def ', VIOLET), ('double(n):', TEXTE)],
              [('...     ', ORANGE), ('return ', VIOLET), ('n * 2', TEXTE)],
              [('>>> ', ORANGE), ('double(21)', TEXTE)],
              [('42', VERT)]]
    y = 236
    for ligne in lignes:
        x = 772
        for texte, couleur in ligne:
            d.text((x, y), texte, font=fm, fill=couleur)
            x += d.textlength(texte, font=fm)
        y += 52
    img.convert('RGB').save(os.path.join(RACINE, 'og-image.png'), optimize=True)
    print('écrit : og-image.png')


if __name__ == '__main__':
    main()
