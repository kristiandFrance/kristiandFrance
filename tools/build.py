"""
Generates the animated SVGs for the GitHub profile README.

Every SVG is self-contained (fonts embedded as base64 woff2) so it renders the
same through GitHub's image proxy on any machine. Palette and type follow the
portfolio site (kdfr.nz): near-black ground, warm signal orange, Saira + JetBrains Mono.
"""
import json
import math
import os
import random
import sys
from xml.sax.saxutils import escape

GROUND = '#090909'
PANEL = '#111111'
TEXT = '#f0eee8'
MUTED = '#8f877e'
RULE = 'rgba(198,178,158,0.22)'
RULE_SOFT = 'rgba(198,178,158,0.09)'
SIGNAL = '#d96b35'
EMBER = '#ff6a20'
SIGNAL_DEEP = '#b23205'

_fonts = json.load(open(os.path.join(os.path.dirname(__file__), 'fonts.json')))


def FontFaces(keys):
    """Returns the @font-face rules for the requested embedded font keys."""
    families = {
        'saira800': ('Saira', 800),
        'saira500': ('Saira', 500),
        'mono400': ('JBM', 400),
        'mono700': ('JBM', 700),
    }
    rules = []
    for key in keys:
        family, weight = families[key]
        rules.append(
            f"@font-face{{font-family:'{family}';font-weight:{weight};"
            f"src:url(data:font/woff2;base64,{_fonts[key]}) format('woff2');}}"
        )
    return '\n'.join(rules)


def Cross(x, y, size=7, colour=SIGNAL, width=1.2):
    """Returns a small registration cross (the site's construction-line mark) centred on x, y."""
    return (f'<path d="M{x - size} {y}H{x + size}M{x} {y - size}V{y + size}" '
            f'stroke="{colour}" stroke-width="{width}" fill="none"/>')


def Grid(width, height, step, colour=RULE_SOFT):
    """Returns a faint background grid as a single path."""
    d = ''.join(f'M{x} 0V{height}' for x in range(step, width, step))
    d += ''.join(f'M0 {y}H{width}' for y in range(step, height, step))
    return f'<path d="{d}" stroke="{colour}" stroke-width="1" fill="none"/>'


# ---------------------------------------------------------------- octree

class OctreeNode:
    """One cube of the octree: its min corner, edge length, depth and children."""

    def __init__(self, x, y, z, size, depth):
        """Stores the cube's bounds and depth; children start empty."""
        self.X = x
        self.Y = y
        self.Z = z
        self.Size = size
        self.Depth = depth
        self.Children = []


def CubeTouchesShell(node, centre, radius, thickness):
    """Returns True when the cube intersects a spherical shell (so the tree hugs a surface)."""
    cx, cy, cz = centre
    # Closest and farthest points of the box to the sphere centre bound the distance range.
    nearest = 0.0
    farthest = 0.0
    for lo, c in ((node.X, cx), (node.Y, cy), (node.Z, cz)):
        hi = lo + node.Size
        d = max(lo - c, 0, c - hi)
        nearest += d * d
        far = max(abs(lo - c), abs(hi - c))
        farthest += far * far
    return math.sqrt(nearest) <= radius + thickness and math.sqrt(farthest) >= radius - thickness


def BuildOctree(maxDepth, seed):
    """Builds a sparse octree that subdivides only where it meets a sphere surface, with a little randomness."""
    rng = random.Random(seed)
    root = OctreeNode(0, 0, 0, 1.0, 0)
    centre = (0.62, 0.6, 0.38)
    stack = [root]
    while stack:
        node = stack.pop()
        if node.Depth >= maxDepth:
            continue
        half = node.Size / 2
        for i in range(8):
            child = OctreeNode(node.X + half * (i & 1), node.Y + half * ((i >> 1) & 1),
                               node.Z + half * ((i >> 2) & 1), half, node.Depth + 1)
            if CubeTouchesShell(child, centre, 0.40, 0.0) and rng.random() > 0.1 * node.Depth:
                node.Children.append(child)
                stack.append(child)
    return root


def Iso(x, y, z, scale, ox, oy):
    """Projects a 3D point to 2D isometric screen space."""
    sx = ox + (x - y) * math.cos(math.radians(30)) * scale
    sy = oy + (x + y) * math.sin(math.radians(30)) * scale - z * scale
    return sx, sy


def CubeEdges(node):
    """Returns the 12 edges of a node's cube as pairs of 3D points."""
    x, y, z, s = node.X, node.Y, node.Z, node.Size
    corners = [(x + s * (i & 1), y + s * ((i >> 1) & 1), z + s * ((i >> 2) & 1)) for i in range(8)]
    pairs = [(0, 1), (2, 3), (4, 5), (6, 7), (0, 2), (1, 3), (4, 6), (5, 7), (0, 4), (1, 5), (2, 6), (3, 7)]
    return [(corners[a], corners[b]) for a, b in pairs]


def OctreeSvg(root, scale, ox, oy, baseDelay):
    """Returns SVG groups that draw the octree depth by depth, plus pulsing leaf tops; also the node count."""
    byDepth = {}
    leaves = []
    seen = set()
    count = 0
    stack = [root]
    while stack:
        node = stack.pop()
        count += 1
        if not node.Children and node.Depth > 0:
            leaves.append(node)
        stack.extend(node.Children)
        for a, b in CubeEdges(node):
            key = tuple(sorted((tuple(round(v, 5) for v in a), tuple(round(v, 5) for v in b))))
            if key in seen:
                continue
            seen.add(key)
            (x1, y1), (x2, y2) = Iso(*a, scale, ox, oy), Iso(*b, scale, ox, oy)
            byDepth.setdefault(node.Depth, []).append(f'M{x1:.1f} {y1:.1f}L{x2:.1f} {y2:.1f}')

    parts = []
    opacity = {0: 0.9, 1: 0.6, 2: 0.42, 3: 0.3, 4: 0.22}
    for depth in sorted(byDepth):
        colour = '#e39a70' if depth == 0 else SIGNAL
        # Each segment is its own subpath; pathLength on a single combined path makes the
        # whole depth level "draw in" at once, staggered by depth.
        parts.append(
            f'<path class="oct d{depth}" pathLength="1" d="{"".join(byDepth[depth])}" stroke="{colour}" '
            f'stroke-opacity="{opacity.get(depth, 0.2)}" stroke-width="{1.3 if depth == 0 else 1}" fill="none" '
            f'style="animation-delay:{baseDelay + depth * 0.45:.2f}s"/>'
        )

    # Leaf top faces glow in a slow, staggered wave once the tree has drawn.
    rng = random.Random(7)
    leaves.sort(key=lambda n: (n.X + n.Y - n.Z))
    tops = []
    for i, leaf in enumerate(leaves):
        x, y, z, s = leaf.X, leaf.Y, leaf.Z + leaf.Size, leaf.Size
        pts = [Iso(x, y, z, scale, ox, oy), Iso(x + s, y, z, scale, ox, oy),
               Iso(x + s, y + s, z, scale, ox, oy), Iso(x, y + s, z, scale, ox, oy)]
        poly = ' '.join(f'{px:.1f},{py:.1f}' for px, py in pts)
        delay = baseDelay + 2.2 + (i / max(len(leaves), 1)) * 4 + rng.random() * 0.4
        tops.append(f'<polygon class="leaf" points="{poly}" style="animation-delay:{delay:.2f}s"/>')
    parts.append('<g>' + ''.join(tops) + '</g>')
    return '\n'.join(parts), count, len(leaves)


# ---------------------------------------------------------------- header

def TypeLine(text, x, y, size, index, total, period):
    """Returns one rotating typewriter line: revealed char by char, held with a blinking cursor, then hidden."""
    charW = size * 0.6  # JetBrains Mono advance is 600/1000 em
    width = len(text) * charW
    slot = 100 / total
    start = slot * index
    typed = start + slot * 0.4
    held = start + slot * 0.94
    end = start + slot
    steps = len(text)

    # Reveal: a clip rect scaled in whole-character steps (transform is the most widely supported animatable).
    reveal = [f'0%{{transform:scaleX(0)}}']
    cursor = [f'0%{{transform:translateX(0);opacity:0}}']
    for k in range(steps + 1):
        pct = start + (typed - start) * k / steps
        reveal.append(f'{pct:.3f}%{{transform:scaleX({k / steps:.4f})}}')
        cursor.append(f'{pct:.3f}%{{transform:translateX({charW * k:.1f}px);opacity:1}}')
    blinks = 6
    for k in range(blinks):
        pct = typed + (held - typed) * (k + 1) / (blinks + 1)
        cursor.append(f'{pct:.3f}%{{transform:translateX({width:.1f}px);opacity:{k % 2}}}')
    reveal.append(f'{held:.3f}%{{transform:scaleX(1)}}')
    reveal.append(f'{held + 0.01:.3f}%{{transform:scaleX(0)}}')
    reveal.append('100%{transform:scaleX(0)}')
    cursor.append(f'{held:.3f}%{{opacity:0}}')
    cursor.append('100%{opacity:0}')
    clipId = f'tl{index}'
    return f'''
  <clipPath id="{clipId}"><rect class="tw{index}" x="{x}" y="{y - size}" height="{size * 1.4}" width="{width + 2:.1f}"/></clipPath>
  <text clip-path="url(#{clipId})" x="{x}" y="{y}" class="mono" font-size="{size}" fill="{TEXT}">{escape(text)}</text>
  <rect class="cur{index}" x="{x + 2}" y="{y - size * 0.8}" width="{size * 0.5}" height="{size * 0.95}" fill="{EMBER}" opacity="0"/>
  <style>
    .tw{index}{{transform-origin:{x}px 0;transform:scaleX(0);animation:tw{index} {period}s steps(1,end) infinite}}
    @keyframes tw{index}{{{''.join(reveal)}}}
    .cur{index}{{animation:cur{index} {period}s steps(1,end) infinite}}
    @keyframes cur{index}{{{''.join(cursor)}}}
  </style>'''


def Header(path):
    """Writes the animated hero banner: name, rotating focus line and a self-drawing sparse octree."""
    w, h = 1280, 460
    root = BuildOctree(4, 11)
    octree, nodes, leaves = OctreeSvg(root, 165, 1015, 232, 0.2)

    lines = ['engine systems & tooling', 'gameplay & enemy AI', 'Vulkan / OpenGL rendering',
             'performance, profiled', 'things underneath games']
    period = 16
    typed = ''.join(TypeLine('> ' + t, 74, 348, 24, i, len(lines), period) for i, t in enumerate(lines))

    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="Kristian de France, software engineer. Systems, engines, gameplay and AI.">
<title>Kristian de France · Software Engineer</title>
<style>
{FontFaces(['saira800', 'saira500', 'mono400', 'mono700'])}
.name{{font-family:'Saira','Arial Black',sans-serif;font-weight:800;letter-spacing:-1px}}
.mono{{font-family:'JBM',Consolas,monospace;font-weight:400}}
.monob{{font-family:'JBM',Consolas,monospace;font-weight:700}}
.label{{font-family:'JBM',Consolas,monospace;font-size:13px;letter-spacing:2px;fill:{MUTED}}}
.oct{{stroke-dasharray:1;stroke-dashoffset:1;animation:draw 2.4s cubic-bezier(.45,0,.55,1) forwards}}
@keyframes draw{{to{{stroke-dashoffset:0}}}}
.leaf{{fill:{SIGNAL};opacity:0;animation:leaf 7s ease-in-out infinite}}
@keyframes leaf{{0%,100%{{opacity:0}}12%{{opacity:.55}}40%{{opacity:.08}}}}
.rise{{opacity:0;animation:rise .9s cubic-bezier(.2,.7,.2,1) forwards}}
@keyframes rise{{from{{opacity:0;transform:translateY(14px)}}to{{opacity:1;transform:none}}}}
.blink{{animation:blink 1.1s steps(1,end) infinite}}
@keyframes blink{{50%{{opacity:0}}}}
.scan{{animation:scan 6s cubic-bezier(.45,0,.55,1) infinite}}
@keyframes scan{{0%{{transform:translateY(0);opacity:0}}10%{{opacity:.9}}90%{{opacity:.9}}100%{{transform:translateY(330px);opacity:0}}}}
.count{{animation:none}}
@media (prefers-reduced-motion:reduce){{
  .tw0{{animation:none;transform:none}} [class^=tw]:not(.tw0),[class^=cur]{{animation:none}} .oct{{animation:none;stroke-dashoffset:0}} .leaf,.scan{{animation:none;opacity:0}} .rise{{animation:none;opacity:1}} .blink{{animation:none}}
}}
</style>
<defs>
  <radialGradient id="glow" cx="78%" cy="52%" r="45%">
    <stop offset="0" stop-color="{SIGNAL}" stop-opacity=".16"/>
    <stop offset="1" stop-color="{SIGNAL}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="scanline" x1="0" x2="1">
    <stop offset="0" stop-color="{EMBER}" stop-opacity="0"/>
    <stop offset=".5" stop-color="{EMBER}" stop-opacity=".7"/>
    <stop offset="1" stop-color="{EMBER}" stop-opacity="0"/>
  </linearGradient>
</defs>
<rect width="{w}" height="{h}" rx="10" fill="{GROUND}"/>
{Grid(w, h, 40)}
<rect width="{w}" height="{h}" rx="10" fill="url(#glow)"/>

<!-- construction lines -->
<path d="M44 0V{h}M0 52H{w}M0 {h - 52}H{w}" stroke="{RULE}" stroke-width="1"/>
{Cross(44, 52)}{Cross(44, h - 52)}{Cross(w - 44, 52)}{Cross(w - 44, h - 52)}
<path d="M{w - 44} 0V{h}" stroke="{RULE_SOFT}"/>
{''.join(f'<path d="M38 {y}H44" stroke="{RULE}"/>' for y in range(72, h - 60, 20))}

<!-- top annotations -->
<g class="rise" style="animation-delay:.05s">
  <text x="74" y="34" class="label"><tspan fill="{SIGNAL}">[</tspan> SYSTEMS, ENGINES AND THE THINGS UNDERNEATH GAMES <tspan fill="{SIGNAL}">]</tspan></text>
  <text x="{w - 74}" y="34" class="label" text-anchor="end">AUCKLAND, NZ · OPEN TO WORK</text>
  <rect class="blink" x="{w - 66}" y="24" width="10" height="10" fill="{EMBER}"/>
</g>

<!-- name -->
<g class="rise" style="animation-delay:.25s">
  <text x="70" y="168" class="name" font-size="98" fill="{TEXT}">KRISTIAN</text>
</g>
<g class="rise" style="animation-delay:.4s">
  <text x="70" y="262" class="name" font-size="98" fill="{TEXT}">DE FRANCE<tspan fill="{SIGNAL}">.</tspan></text>
</g>

<!-- role + rotating focus -->
<g class="rise" style="animation-delay:.6s">
  <text x="74" y="308" class="label" letter-spacing="3" xml:space="preserve"><tspan fill="{SIGNAL}">//</tspan> SOFTWARE ENGINEER  ·  C++  ·  C#  ·  UNREAL  ·  UNITY</text>
</g>
<g class="rise" style="animation-delay:.9s">{typed}
</g>

<!-- octree -->
<g>{octree}</g>
<rect class="scan" x="760" y="60" width="480" height="1.5" fill="url(#scanline)"/>

<!-- bottom readout, mirrors the site's spec list -->
<g class="rise" style="animation-delay:1.1s">
  <text x="74" y="{h - 22}" class="label" xml:space="preserve"><tspan fill="{SIGNAL}">]</tspan> SPARSE VOXEL OCTREE   DEPTH: 04   NODES: {nodes:03d}   LEAVES: {leaves:03d}</text>
  <text x="{w - 74}" y="{h - 22}" class="label" text-anchor="end">KDFR.NZ <tspan fill="{SIGNAL}">→</tspan></text>
</g>
</svg>'''
    open(path, 'w').write(svg)


# ---------------------------------------------------------------- project cards

def WrapText(text, maxChars):
    """Greedy word-wraps text into lines of at most maxChars characters."""
    lines, line = [], ''
    for word in text.split():
        if line and len(line) + 1 + len(word) > maxChars:
            lines.append(line)
            line = word
        else:
            line = f'{line} {word}'.strip()
    if line:
        lines.append(line)
    return lines


def Card(path, index, kicker, title, blurb, stats, stack, accent=False):
    """Writes one project card SVG in the site's panel style, with an animated signal bar."""
    w, h = 620, 300
    blurbLines = WrapText(blurb, 52)
    blurbSvg = ''.join(f'<text x="36" y="{156 + i * 24}" class="body">{escape(l)}</text>' for i, l in enumerate(blurbLines))
    chipX = 36
    chips = []
    for item in stack:
        cw = len(item) * 7.8 + 20
        chips.append(f'<rect x="{chipX}" y="{h - 66}" width="{cw:.0f}" height="26" rx="2" fill="none" stroke="{RULE}"/>'
                     f'<text x="{chipX + 10}" y="{h - 48}" class="chip">{escape(item)}</text>')
        chipX += cw + 8
    titleSize = 44 if len(title) <= 18 else 36
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="{escape(title)}: {escape(blurb)}">
<title>{escape(title)}</title>
<style>
{FontFaces(['saira800', 'saira500', 'mono400', 'mono700'])}
.title{{font-family:'Saira','Arial Black',sans-serif;font-weight:800;fill:{TEXT};letter-spacing:-.5px}}
.body{{font-family:'Saira',Arial,sans-serif;font-weight:500;font-size:17px;fill:#cfc9c0}}
.label{{font-family:'JBM',Consolas,monospace;font-size:12px;letter-spacing:2px;fill:{MUTED}}}
.stat{{font-family:'JBM',Consolas,monospace;font-weight:700;font-size:12.5px;fill:{SIGNAL}}}
.chip{{font-family:'JBM',Consolas,monospace;font-size:13px;fill:{TEXT}}}
.bar{{transform-origin:0 0;animation:bar 4.5s cubic-bezier(.45,0,.55,1) infinite}}
@keyframes bar{{0%{{transform:scaleX(0)}}45%,70%{{transform:scaleX(1);opacity:1}}100%{{transform:scaleX(1);opacity:0}}}}
.blink{{animation:blink 1.1s steps(1,end) infinite}}
@keyframes blink{{50%{{opacity:0}}}}
@media (prefers-reduced-motion:reduce){{.bar,.blink{{animation:none}}}}
</style>
<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="8" fill="{PANEL}" stroke="{RULE}"/>
{Grid(w, h, 30, 'rgba(198,178,158,0.045)')}
<path d="M0 58H{w}" stroke="{RULE_SOFT}"/>
{Cross(18, 18, 5)}{Cross(w - 18, h - 18, 5)}
<rect x="0" y="57" width="{w}" height="2" fill="{SIGNAL}" opacity=".18"/>
<rect class="bar" x="0" y="57" width="{w}" height="2" fill="{EMBER}"/>
<text x="36" y="36" class="label"><tspan fill="{SIGNAL}">[ {index:02d} ]</tspan>  {escape(kicker.upper())}</text>
{f'<rect class="blink" x="{w - 46}" y="26" width="10" height="10" fill="{EMBER}"/>' if accent else f'<rect x="{w - 46}" y="26" width="10" height="10" fill="none" stroke="{SIGNAL}"/>'}
<text x="34" y="{108 if titleSize == 44 else 104}" class="title" font-size="{titleSize}">{escape(title)}</text>
<text x="36" y="{128}" class="stat">{escape(stats)}</text>
{blurbSvg}
{''.join(chips)}
<text x="{w - 36}" y="{h - 48}" class="label" text-anchor="end" fill="{SIGNAL}" style="fill:{SIGNAL}">OPEN →</text>
</svg>'''
    open(path, 'w').write(svg)


# ---------------------------------------------------------------- stack spec sheet

def Stack(path):
    """Writes the tech-stack spec sheet: grouped rows with animated years-of-use bars."""
    rows = [
        ('LANGUAGES', [('C++', 5), ('C# / .NET', 5), ('Python', 4), ('Lua', 2)]),
        ('ENGINES', [('Unreal Engine', 5), ('Unity', 4), ('Godot', 1)]),
        ('GRAPHICS', [('Vulkan', 0), ('OpenGL', 0), ('PS4 / PS5', 0)]),
        ('PLATFORM', [('Win32', 0), ('Raw Input', 0), ('Linux', 0), ('Android', 0)]),
        ('NET + DATA', [('UDP / TCP', 0), ('Steam API', 0), ('LAN', 0), ('SQLite', 0)]),
        ('TOOLING', [('GitHub Actions', 0), ('CI/CD', 0), ('doctest', 0), ('Inno Setup', 0), ('Box2D', 0)]),
    ]
    w = 1280
    rowH = 64
    top = 70
    h = top + rowH * len(rows) + 18
    body = []
    delay = 0.2
    for r, (group, items) in enumerate(rows):
        y = top + r * rowH
        body.append(f'<path d="M44 {y + rowH - 8}H{w - 44}" stroke="{RULE_SOFT}"/>')
        body.append(f'<text x="74" y="{y + 28}" class="label"><tspan fill="{SIGNAL}">]</tspan> {group}</text>')
        x = 270
        for name, years in items:
            tw = len(name) * 11.4
            if years:
                # Name, then a 5-segment bar for years of use (filled segments light up one by one).
                body.append(f'<text x="{x}" y="{y + 28}" class="item">{escape(name)}</text>')
                bx = x + tw + 12
                for s in range(5):
                    filled = s < years
                    cls = 'seg' if filled else ''
                    style = f' style="animation-delay:{delay:.2f}s"' if filled else ''
                    body.append(f'<rect class="{cls}" x="{bx + s * 15:.1f}" y="{y + 13}" width="11" height="17" '
                                f'fill="{SIGNAL if filled else "none"}" stroke="{SIGNAL if filled else RULE}"{style}/>')
                    if filled:
                        delay += 0.06
                body.append(f'<text x="{bx + 82:.1f}" y="{y + 28}" class="yrs">{years}Y</text>')
                x = bx + 82 + 60
            else:
                body.append(f'<rect x="{x - 12}" y="{y + 5}" width="{tw + 24:.0f}" height="32" rx="2" fill="none" stroke="{RULE}"/>')
                body.append(f'<text x="{x}" y="{y + 28}" class="item">{escape(name)}</text>')
                x += tw + 40
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="Tech stack: C++ and C# 5 years, Unreal 5 years, Unity 4 years, Python 4 years, Vulkan, OpenGL, Win32, SQLite, GitHub Actions and more.">
<title>Stack</title>
<style>
{FontFaces(['mono400', 'mono700'])}
.label{{font-family:'JBM',Consolas,monospace;font-size:13px;letter-spacing:2px;fill:{MUTED}}}
.item{{font-family:'JBM',Consolas,monospace;font-size:19px;fill:{TEXT}}}
.yrs{{font-family:'JBM',Consolas,monospace;font-weight:700;font-size:15px;fill:{SIGNAL}}}
.seg{{opacity:.15;animation:seg .35s ease-out forwards}}
@keyframes seg{{to{{opacity:1}}}}
@media (prefers-reduced-motion:reduce){{.seg{{animation:none;opacity:1}}}}
</style>
<rect width="{w}" height="{h}" rx="10" fill="{GROUND}"/>
{Grid(w, h, 40)}
<path d="M44 0V{h}M0 44H{w}" stroke="{RULE}"/>
{Cross(44, 44)}{Cross(w - 44, h - 20)}
<text x="74" y="30" class="label"><tspan fill="{SIGNAL}">[</tspan> STACK / SPEC SHEET <tspan fill="{SIGNAL}">]</tspan></text>
<text x="{w - 74}" y="30" class="label" text-anchor="end">■ = 1 YEAR OF USE</text>
{''.join(body)}
</svg>'''
    open(path, 'w').write(svg)


# ---------------------------------------------------------------- section headings + footer

def Heading(path, number, text):
    """Writes a section heading strip: index, title and a rule that draws in."""
    w, h = 1280, 64
    tw = len(text) * 13.2
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="{escape(text)}">
<title>{escape(text)}</title>
<style>
{FontFaces(['mono400', 'mono700'])}
.n{{font-family:'JBM',Consolas,monospace;font-weight:700;font-size:15px;fill:{SIGNAL};letter-spacing:2px}}
.t{{font-family:'JBM',Consolas,monospace;font-weight:700;font-size:22px;fill:{TEXT};letter-spacing:3px}}
.rule{{stroke-dasharray:1;stroke-dashoffset:1;animation:d 1.6s cubic-bezier(.45,0,.55,1) .2s forwards}}
@keyframes d{{to{{stroke-dashoffset:0}}}}
@media (prefers-reduced-motion:reduce){{.rule{{animation:none;stroke-dashoffset:0}}}}
</style>
<text x="4" y="40" class="n">[ {number:02d} ]</text>
<text x="80" y="41" class="t">{escape(text.upper())}</text>
<path class="rule" pathLength="1" d="M{100 + tw:.0f} 34H{w - 24}" stroke="{RULE}" stroke-width="1"/>
{Cross(w - 12, 34, 6)}
</svg>'''
    open(path, 'w').write(svg)


def Footer(path):
    """Writes the closing strip with a flat octree row and sign-off line."""
    w, h = 1280, 110
    rng = random.Random(3)
    cells = []
    # A 1D "octree" bar: segments subdivide unevenly, and each lights up in turn.
    x = 44.0
    i = 0
    while x < w - 44:
        size = rng.choice([8, 16, 16, 32, 64])
        size = min(size, w - 44 - x)
        cells.append(f'<rect class="c" x="{x:.0f}" y="20" width="{size - 2:.0f}" height="10" fill="{SIGNAL}" style="animation-delay:{i * 0.05:.2f}s"/>')
        x += size
        i += 1
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="Thanks for visiting.">
<title>Thanks for visiting</title>
<style>
{FontFaces(['mono400'])}
.label{{font-family:'JBM',Consolas,monospace;font-size:13px;letter-spacing:2px;fill:{MUTED}}}
.c{{opacity:.1;animation:c 4s ease-in-out infinite}}
@keyframes c{{0%,100%{{opacity:.1}}8%{{opacity:.9}}30%{{opacity:.1}}}}
@media (prefers-reduced-motion:reduce){{.c{{animation:none;opacity:.4}}}}
</style>
{''.join(cells)}
{Cross(44, 70)}{Cross(w - 44, 70)}
<path d="M58 70H{w - 58}" stroke="{RULE}"/>
<text x="{w / 2}" y="98" class="label" text-anchor="middle"><tspan fill="{SIGNAL}">[</tspan> TAKING THINGS APART TO SEE WHY THEY WERE BUILT THAT WAY <tspan fill="{SIGNAL}">]</tspan></text>
</svg>'''
    open(path, 'w').write(svg)


if __name__ == '__main__':
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    Header(f'{out}/header.svg')
    Card(f'{out}/card-mimictyper.svg', 1, 'Open source · Solo · Windows', 'MimicTyper',
         'Learns how you type, then types like you: human rhythm, pauses and self-corrected typos, from a fuzzy-logic model of your own keystrokes.',
         '<1 MS CAPTURE · 107 UNIT TESTS · CI RELEASES', ['C++', 'Vulkan', 'Win32', 'SQLite'], accent=True)
    Card(f'{out}/card-yha.svg', 2, 'Steam · Early Access · Team of 5', "You're Here Again",
         'Movement shooter with damage that scales with your speed, 10+ enemy types, 3 bosses and a Steam Workshop level editor.',
         '33 LEVELS · 3 BOSSES · 4 LANGUAGES', ['Unity', 'C#', 'Steamworks', 'CI/CD'])
    Card(f'{out}/card-octnav.svg', 3, 'Unity plugin · Team of 3', 'OctNav',
         'Sparse voxel octree navigation: partial rebuilds of only what changed, and airborne + grounded A* solved off the main thread.',
         'RUNTIME SVO · THREADED A* · SPLINE SMOOTHING', ['C#', 'Unity', 'A*', 'Octrees'])
    Card(f'{out}/card-tangletails.svg', 4, 'KiwiJam 2026 · 48 hours · Team of 7', 'Tangletails',
         'First place out of 120+ entrants. Gameplay systems plus all the music and sound design, concept to shipped build in two days.',
         '1ST PLACE · 120+ ENTRANTS · 48 H', ['Godot', 'C#', 'Audio'], accent=True)
    Stack(f'{out}/stack.svg')
    Heading(f'{out}/h-work.svg', 1, 'Selected work')
    Heading(f'{out}/h-stack.svg', 2, 'Stack')
    Heading(f'{out}/h-more.svg', 3, 'Also built')
    Heading(f'{out}/h-activity.svg', 4, 'Activity')
    Footer(f'{out}/footer.svg')
