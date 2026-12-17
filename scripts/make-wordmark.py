#!/usr/bin/env python3
"""Outline the word "Chart" in Inter (the app's own typeface) for the logo lockups.
   python3 scripts/make-wordmark.py [Medium|SemiBold|Bold]      ->  brand/hdchart-wordmark.json
Output units: the cap height is 60 units (the mark's letters are 100 units tall), baseline at y = 0, y grows downward like SVG,
x starts at 0. No kerning is applied (the word has no pair that needs it); a little tracking is added instead."""
import json, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

weight = sys.argv[1] if len(sys.argv) > 1 else 'Medium'
TEXT = 'Chart'
CAP = 60.0
TRACK = -0.012  # em
font = TTFont(f'/usr/share/fonts/opentype/inter/Inter-{weight}.otf')
gs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font['hmtx']
upm = font['head'].unitsPerEm
s = CAP / font['OS/2'].sCapHeight
pen = SVGPathPen(gs, ntos=lambda v: ('%.2f' % v).rstrip('0').rstrip('.'))
x = 0.0
x0 = None
for ch in TEXT:
    name = cmap[ord(ch)]
    tp = TransformPen(pen, (s, 0, 0, -s, x, 0))
    gs[name].draw(tp)
    lsb = hmtx[name][1]
    if x0 is None:
        x0 = x + lsb * s
    x += hmtx[name][0] * s + TRACK * upm * s
x1 = x - (hmtx[cmap[ord(TEXT[-1])]][0] * s - 0) + (hmtx[cmap[ord(TEXT[-1])]][0] * s)  # advance end
out = {'text': TEXT, 'font': f'Inter {weight}', 'cap': CAP, 'x0': round(x0, 2), 'x1': round(x, 2), 'd': pen.getCommands()}
json.dump(out, open('brand/hdchart-wordmark.json', 'w'))
print('wrote brand/hdchart-wordmark.json', out['font'], 'x0', out['x0'], 'x1', out['x1'], 'path bytes', len(out['d']))
