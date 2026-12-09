# Builds docs/demo.svg: an animated terminal showing real `hijackable check` output.
# The text below is copied from `npx -y hijackable@0.1.1 check 'npx -y cpa-demo-unclaimed'`
# (cpa-demo-unclaimed is a synthetic, never-published name used for the demo). Long finding
# lines are wrapped the same way the README shows them. Run: python3 scripts/demo-svg.py
from html import escape
from pathlib import Path

CMD = "npx hijackable check 'npx -y cpa-demo-unclaimed'"
RED, CYAN, BOLD, DIM, GREEN = '#ff6b6b', '#5fd7ff', 'bold', '#8b949e', '#7ee787'
# Each line: list of (text, style) where style is None, a colour, or 'bold'.
OUT = [
    [('hijackable check', BOLD)],
    [('Command:  npx -y cpa-demo-unclaimed', None)],
    [('Found:    1 registry command(s), 0 pipe-to-shell, 0 skipped', None)],
    [],
    [('Findings', BOLD)],
    [('   ', None), ('CLAIMABLE', RED), ('  npm:cpa-demo-unclaimed  No npm package named cpa-demo-unclaimed exists,', None)],
    [('              and no existing name blocks it: anyone can register it.  (L1)', None)],
    [('   ', None), ('UNPINNED', CYAN), ('   npm:cpa-demo-unclaimed  The npm package cpa-demo-unclaimed is not pinned', None)],
    [('              to an exact version: no version is given.  (L1)', None)],
]

W, PAD, LH, FS, TOP = 790, 22, 21, 14, 52
H = TOP + LH * (len(OUT) + 0.5) + PAD
FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
TYPE_START, TYPE_DUR = 0.6, 1.8  # seconds
OUT_START, STEP = TYPE_START + TYPE_DUR + 0.5, 0.12


def tspans(parts):
    out = []
    for text, style in parts:
        t = escape(text).replace(' ', '&#160;')
        if style == BOLD:
            out.append(f'<tspan font-weight="bold" fill="#e6edf3">{t}</tspan>')
        elif style:
            out.append(f'<tspan fill="{style}" font-weight="bold">{t}</tspan>')
        else:
            out.append(f'<tspan>{t}</tspan>')
    return ''.join(out)


lines = []
y = TOP
cmd_x = PAD + 2 * FS * 0.62
cmd_w = (len(CMD) + 1) * FS * 0.62
steps = ";".join(str(round(cmd_w * i / len(CMD))) for i in range(len(CMD) + 1))
lines.append(f'<clipPath id="type"><rect x="{cmd_x:.0f}" y="{y - LH}" height="{LH + 6}" width="0">'
             f'<animate attributeName="width" begin="{TYPE_START}s" dur="{TYPE_DUR}s" '
             f'calcMode="discrete" values="{steps}" fill="freeze"/></rect></clipPath>')
lines.append(f'<text x="{PAD}" y="{y}" fill="{GREEN}" font-weight="bold">$</text>')
lines.append(f'<text x="{cmd_x:.0f}" y="{y}" clip-path="url(#type)">{escape(CMD)}</text>')
y += LH * 1.5
for i, parts in enumerate(OUT):
    if parts:
        begin = OUT_START + i * STEP
        lines.append(f'<text x="{PAD}" y="{y:.0f}" opacity="0">{tspans(parts)}'
                     f'<animate attributeName="opacity" from="0" to="1" begin="{begin:.2f}s" dur="0.15s" fill="freeze"/></text>')
    y += LH

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H:.0f}" viewBox="0 0 {W} {H:.0f}" role="img" aria-label="hijackable check flags npx -y cpa-demo-unclaimed as CLAIMABLE: no npm package by that name exists and anyone can register it">
<title>hijackable check: a command that names a package anyone can register</title>
<rect width="{W}" height="{H:.0f}" rx="10" fill="#0d1117"/>
<rect width="{W}" height="30" rx="10" fill="#161b22"/><rect y="20" width="{W}" height="10" fill="#161b22"/>
<circle cx="20" cy="15" r="6" fill="#ff5f56"/><circle cx="40" cy="15" r="6" fill="#ffbd2e"/><circle cx="60" cy="15" r="6" fill="#27c93f"/>
<g font-family="{FONT}" font-size="{FS}" fill="#c9d1d9">
{chr(10).join(lines)}
</g>
</svg>
'''
Path(__file__).resolve().parent.parent.joinpath('docs', 'demo.svg').write_text(svg)
print('wrote docs/demo.svg', W, round(H))
