"""纯标准库 SVG 图表（data-report 技能自带，沙箱里没有 matplotlib 也能出图）。

用法：
    import svgchart
    svg = svgchart.bar(["华东", "华南"], [120.5, 98.2], title="各区销售额", unit="万元")
    svg = svgchart.line(["1月", "2月"], {"2025": [1, 2], "2024": [1, 1.5]}, title="月度趋势")
    svg = svgchart.hbar(labels, values, title="Top 10 产品")
    svg = svgchart.pie(labels, values, title="占比")
返回的是 <svg> 字符串，直接嵌进 HTML。
"""
from html import escape
import math

PALETTE = ["#2f6fd6", "#e0802e", "#2f9e6b", "#c4453a", "#7a5cc7", "#8a7a3d", "#3c9aa8", "#a85a8c"]
FONT = "font-family='-apple-system,BlinkMacSystemFont,PingFang SC,Microsoft YaHei,sans-serif'"


def _nice(v):
    if v <= 0:
        return 1
    exp = math.floor(math.log10(v))
    f = v / 10 ** exp
    for n in (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10):
        if f <= n:
            return n * 10 ** exp
    return 10 ** (exp + 1)


def _fmt(v, digits=1):
    if v is None:
        return "-"
    if abs(v) >= 1000:
        return f"{v:,.{digits}f}"
    return f"{v:.{digits}f}"


def _frame(w, h, title, body):
    t = f"<text x='{w / 2}' y='22' text-anchor='middle' font-size='15' font-weight='600' fill='#222' {FONT}>{escape(title)}</text>" if title else ""
    return f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {w} {h}' width='100%' style='max-width:{w}px' role='img' aria-label='{escape(title)}'>{t}{body}</svg>"


def bar(labels, values, title="", unit="", width=720, height=360, digits=1, color=None):
    labels = [str(x) for x in labels]
    values = [float(v or 0) for v in values]
    left, right, top, bottom = 64, 16, 40, 56
    pw, ph = width - left - right, height - top - bottom
    vmax = _nice(max(values + [0]) * 1.1)
    vmin = min(0, min(values + [0]))
    span = vmax - vmin or 1
    y = lambda v: top + ph - (v - vmin) / span * ph
    parts = []
    for i in range(5):
        gv = vmin + span * i / 4
        gy = y(gv)
        parts.append(f"<line x1='{left}' x2='{left + pw}' y1='{gy:.1f}' y2='{gy:.1f}' stroke='#e6e6e6'/>")
        parts.append(f"<text x='{left - 6}' y='{gy + 4:.1f}' text-anchor='end' font-size='11' fill='#777' {FONT}>{_fmt(gv, 0 if span > 20 else digits)}</text>")
    n = max(1, len(values))
    slot = pw / n
    bw = min(48, slot * 0.62)
    for i, (lab, v) in enumerate(zip(labels, values)):
        x = left + slot * i + (slot - bw) / 2
        y0, y1 = y(max(v, 0)), y(min(v, 0))
        c = color or PALETTE[0]
        parts.append(f"<rect x='{x:.1f}' y='{y0:.1f}' width='{bw:.1f}' height='{max(1, y1 - y0):.1f}' rx='3' fill='{c}'><title>{escape(lab)}：{_fmt(v, digits)}{escape(unit)}</title></rect>")
        parts.append(f"<text x='{x + bw / 2:.1f}' y='{y0 - 5:.1f}' text-anchor='middle' font-size='11' fill='#333' {FONT}>{_fmt(v, digits)}</text>")
        short = lab if len(lab) <= 8 else lab[:7] + "…"
        parts.append(f"<text x='{x + bw / 2:.1f}' y='{top + ph + 18:.1f}' text-anchor='middle' font-size='11' fill='#555' {FONT}>{escape(short)}</text>")
    if unit:
        parts.append(f"<text x='{left}' y='{top - 8}' font-size='11' fill='#777' {FONT}>单位：{escape(unit)}</text>")
    parts.append(f"<line x1='{left}' x2='{left + pw}' y1='{y(0):.1f}' y2='{y(0):.1f}' stroke='#999'/>")
    return _frame(width, height, title, "".join(parts))


def hbar(labels, values, title="", unit="", width=720, digits=1):
    labels = [str(x) for x in labels]
    values = [float(v or 0) for v in values]
    row = 28
    left, right, top = 150, 70, 40
    height = top + row * len(values) + 16
    pw = width - left - right
    vmax = max(values + [0]) or 1
    parts = []
    for i, (lab, v) in enumerate(zip(labels, values)):
        yy = top + i * row
        w = max(1, v / vmax * pw)
        short = lab if len(lab) <= 12 else lab[:11] + "…"
        parts.append(f"<text x='{left - 8}' y='{yy + 17}' text-anchor='end' font-size='12' fill='#444' {FONT}>{escape(short)}</text>")
        parts.append(f"<rect x='{left}' y='{yy + 5}' width='{w:.1f}' height='{row - 10}' rx='3' fill='{PALETTE[i % len(PALETTE)] if len(values) <= 3 else PALETTE[0]}'><title>{escape(lab)}：{_fmt(v, digits)}{escape(unit)}</title></rect>")
        parts.append(f"<text x='{left + w + 6:.1f}' y='{yy + 17}' font-size='11' fill='#333' {FONT}>{_fmt(v, digits)}{escape(unit)}</text>")
    return _frame(width, height, title, "".join(parts))


def line(labels, series, title="", unit="", width=720, height=360, digits=1):
    labels = [str(x) for x in labels]
    series = {str(k): [None if v is None else float(v) for v in vs] for k, vs in series.items()}
    left, right, top, bottom = 64, 16, 48, 56
    pw, ph = width - left - right, height - top - bottom
    allv = [v for vs in series.values() for v in vs if v is not None] or [0]
    vmax = _nice(max(allv) * 1.1)
    vmin = min(0, min(allv))
    span = vmax - vmin or 1
    y = lambda v: top + ph - (v - vmin) / span * ph
    n = max(1, len(labels) - 1)
    x = lambda i: left + pw * i / n
    parts = []
    for i in range(5):
        gv = vmin + span * i / 4
        parts.append(f"<line x1='{left}' x2='{left + pw}' y1='{y(gv):.1f}' y2='{y(gv):.1f}' stroke='#e6e6e6'/>")
        parts.append(f"<text x='{left - 6}' y='{y(gv) + 4:.1f}' text-anchor='end' font-size='11' fill='#777' {FONT}>{_fmt(gv, 0 if span > 20 else digits)}</text>")
    step = max(1, len(labels) // 12)
    for i, lab in enumerate(labels):
        if i % step == 0:
            parts.append(f"<text x='{x(i):.1f}' y='{top + ph + 18}' text-anchor='middle' font-size='11' fill='#555' {FONT}>{escape(lab)}</text>")
    for si, (name, vs) in enumerate(series.items()):
        c = PALETTE[si % len(PALETTE)]
        pts = [(x(i), y(v)) for i, v in enumerate(vs) if v is not None]
        if pts:
            parts.append(f"<polyline fill='none' stroke='{c}' stroke-width='2.2' points='{' '.join(f'{a:.1f},{b:.1f}' for a, b in pts)}'/>")
        for i, v in enumerate(vs):
            if v is not None:
                parts.append(f"<circle cx='{x(i):.1f}' cy='{y(v):.1f}' r='3' fill='{c}'><title>{escape(name)} {escape(labels[i])}：{_fmt(v, digits)}{escape(unit)}</title></circle>")
        lx = left + si * 120
        parts.append(f"<rect x='{lx}' y='30' width='12' height='4' fill='{c}'/><text x='{lx + 16}' y='35' font-size='11' fill='#444' {FONT}>{escape(name)}</text>")
    if unit:
        parts.append(f"<text x='{left + pw}' y='35' text-anchor='end' font-size='11' fill='#777' {FONT}>单位：{escape(unit)}</text>")
    return _frame(width, height, title, "".join(parts))


def pie(labels, values, title="", width=520, height=320, digits=1):
    labels = [str(x) for x in labels]
    values = [max(0.0, float(v or 0)) for v in values]
    total = sum(values) or 1
    cx, cy, r = 160, height / 2 + 10, min(120, height / 2 - 30)
    parts, a0 = [], -math.pi / 2
    for i, (lab, v) in enumerate(zip(labels, values)):
        a1 = a0 + v / total * 2 * math.pi
        large = 1 if a1 - a0 > math.pi else 0
        x0, y0 = cx + r * math.cos(a0), cy + r * math.sin(a0)
        x1, y1 = cx + r * math.cos(a1), cy + r * math.sin(a1)
        c = PALETTE[i % len(PALETTE)]
        if v >= total - 1e-9:
            parts.append(f"<circle cx='{cx}' cy='{cy}' r='{r}' fill='{c}'/>")
        else:
            parts.append(f"<path d='M{cx},{cy} L{x0:.1f},{y0:.1f} A{r},{r} 0 {large} 1 {x1:.1f},{y1:.1f} Z' fill='{c}' stroke='#fff'><title>{escape(lab)}：{v / total * 100:.{digits}f}%</title></path>")
        parts.append(f"<rect x='{cx + r + 30}' y='{50 + i * 22}' width='12' height='12' fill='{c}'/><text x='{cx + r + 48}' y='{60 + i * 22}' font-size='12' fill='#333' {FONT}>{escape(lab)} {v / total * 100:.{digits}f}%</text>")
        a0 = a1
    return _frame(width, height, title, "".join(parts))


if __name__ == "__main__":
    print(bar(["A", "B", "C"], [3, 5, 2], title="示例", unit="万元"))
