#!/usr/bin/env python3
"""Copia forge.css en el <helmet> de cada pantalla, dentro de <style data-forge>,
y sustituye la navegación (<nav class="appnav">…</nav>) por la canónica, con la
pantalla actual marcada.

Uso: python3 sync-css.py           (actualiza)
     python3 sync-css.py --check   (falla si alguna pantalla está desincronizada)
"""
import pathlib, re, sys

here = pathlib.Path(__file__).parent
css = (here / 'forge.css').read_text(encoding='utf-8').strip()
block = '<style data-forge>\n' + css + '\n</style>'
pat = re.compile(r'<style data-forge>.*?</style>', re.S)
NAV = [
    [('Home', 'Tu trabajo', ''), ('Issues', 'Issues', ''), ('Efficiency', 'Equipo', '')],
    [('Main', 'Horas', '1 día')],
    [('Profitability', 'Proyectos', ''), ('PeriodClose', 'Cierre de mes', ''), ('Catalog', 'Catálogo', '4'), ('Health', 'Salud', '5')],
    [('Settings', 'Ajustes', '2')],
]
CURRENT = {'WorkItem': 'Issues', 'Reports': 'PeriodClose'}  # pantallas de detalle: marcan su sección


def nav_for(page):
    cur = CURRENT.get(page, page)
    out = ['<nav class="appnav" aria-label="Principal">', '<div class="brand">forge</div>']
    for i, group in enumerate(NAV):
        out.append('<div class="navg">')
        if i == 2:
            out.append('<span class="navlab">Gestión</span>')
        for f, label, count in group:
            href = '#' if f == page else f + '.dc.html'
            cur_attr = ' aria-current="page"' if f == cur else ''
            cnt = ' <span class="count">' + count + '</span>' if count else ''
            out.append('<a href="' + href + '"' + cur_attr + '><span class="lab">' + label + '</span>' + cnt + '</a>')
        out.append('</div>')
    out.append('</nav>')
    return '\n'.join(out)


navpat = re.compile(r'<nav class="appnav".*?</nav>', re.S)
stale = []
for f in sorted(here.glob('*.dc.html')):
    t = f.read_text(encoding='utf-8')
    if '<helmet>' not in t or '<dc-import' in t:
        continue  # envoltorios (Night, Mobile): solo importan otra pantalla
    if pat.search(t):
        new = pat.sub(lambda _: block, t, count=1)
    else:
        new = t.replace('<helmet>', '<helmet>\n' + block, 1)
    new = navpat.sub(lambda _: nav_for(f.name.replace('.dc.html', '')), new, count=1)
    if new != t:
        stale.append(f.name)
        if '--check' not in sys.argv:
            f.write_text(new, encoding='utf-8')
if '--check' in sys.argv and stale:
    sys.exit('Desincronizadas: ' + ', '.join(stale))
print(('Actualizadas: ' + ', '.join(stale)) if stale else 'Todo sincronizado')
