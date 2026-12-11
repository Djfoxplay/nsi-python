#!/usr/bin/env python3
"""Génère les icônes de l'application dans icons/ (PNG).
Usage : pip install pillow  puis  python3 tools/generate-icons.py
Le dessin reprend le favicon du site : une invite de commande ">_" orange sur fond sombre."""
import os
from PIL import Image, ImageDraw, ImageFilter

SORTIE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'icons')
FOND, VIOLET, ORANGE = (13, 13, 15), (124, 110, 247), (251, 146, 60)
SS = 4  # suréchantillonnage : on dessine 4 fois plus grand puis on réduit pour des bords lisses


def glyphe(taille):
    """Calque transparent avec le tracé ">_" (repère de 24 unités, comme le favicon)."""
    s = taille * SS
    u = s * 0.05                      # une unité : le glyphe occupe la moitié de la largeur de l'icône
    ox = oy = s / 2 - 12 * u
    calque = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(calque)
    pts = lambda l: [(ox + x * u, oy + y * u) for x, y in l]
    epaisseur = int(2.3 * u)
    for trait in ([(7, 8), (11, 12), (7, 16)], [(13, 16), (17, 16)]):
        p = pts(trait)
        d.line(p, fill=ORANGE + (255,), width=epaisseur, joint='curve')
        for x, y in p:               # extrémités arrondies
            d.ellipse([x - epaisseur / 2, y - epaisseur / 2, x + epaisseur / 2, y + epaisseur / 2], fill=ORANGE + (255,))
    return calque


def icone(taille, mode):
    """mode : 'any' (coins arrondis transparents), 'maskable' (plein cadre pour Android) ou 'apple' (plein cadre)."""
    s = taille * SS
    img = Image.new('RGBA', (s, s), FOND + (255,))
    lueur = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lueur)
    ld.ellipse([-0.25 * s, -0.35 * s, 0.7 * s, 0.6 * s], fill=VIOLET + (80,))
    ld.ellipse([0.4 * s, 0.5 * s, 1.35 * s, 1.45 * s], fill=ORANGE + (55,))
    img.alpha_composite(lueur.filter(ImageFilter.GaussianBlur(s * 0.12)))
    g = glyphe(taille)
    halo = g.filter(ImageFilter.GaussianBlur(s * 0.025))
    halo.putalpha(halo.getchannel('A').point(lambda a: int(a * 0.55)))
    img.alpha_composite(halo)
    img.alpha_composite(g)
    if mode == 'any':
        masque = Image.new('L', (s, s), 0)
        ImageDraw.Draw(masque).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=255)
        ImageDraw.Draw(img).rounded_rectangle([1, 1, s - 2, s - 2], radius=int(s * 0.22), outline=(255, 255, 255, 26), width=SS)
        img.putalpha(masque)
    out = img.resize((taille, taille), Image.LANCZOS)
    return out.convert('RGB') if mode == 'apple' else out


if __name__ == '__main__':
    os.makedirs(SORTIE, exist_ok=True)
    for nom, taille, mode in [('icon-192.png', 192, 'any'), ('icon-512.png', 512, 'any'),
                              ('maskable-512.png', 512, 'maskable'), ('apple-touch-icon.png', 180, 'apple')]:
        icone(taille, mode).save(os.path.join(SORTIE, nom), optimize=True)
        print('écrit : icons/' + nom)
