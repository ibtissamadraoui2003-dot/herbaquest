"""
HerbaQuest — mode réalité augmentée (AR)
=======================================
Le flux de la caméra est analysé image par image ; l'information pédagogique est dessinée
directement sur la vidéo, accrochée au viseur dans lequel l'élève cadre la plante :

    1. viseur central  : seule cette zone est envoyée au modèle (l'élève « vise » la plante) ;
    2. lissage temporel : moyenne mobile exponentielle des probabilités sur les dernières images,
                          pour que l'étiquette ne clignote pas d'une espèce à l'autre ;
    3. superposition    : couleur du viseur = zone de jeu (vert carte, ambre hésitation, gris rescanne),
                          panneau avec le nom, la confiance, la toxicité et un fait pédagogique.

Ce module ne dépend que de numpy et Pillow : il se teste sans modèle ni interface.
"""
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

RETICLE_RATIO = 0.62   # côté du viseur / petit côté de l'image
EMA_ALPHA = 0.35       # poids de l'image courante dans la moyenne mobile
STABLE_FRAMES = 3      # images consécutives avec la même espèce en tête avant d'afficher « carte »

ZONE_COLOR = {"carte": (46, 204, 113), "quiz": (245, 166, 35), "rescan": (190, 190, 190)}
PANEL_BG = (18, 55, 42, 220)
TEXT = (244, 241, 232)
MUTED = (190, 205, 195)
RED, GREEN = (255, 120, 110), (120, 230, 150)


# ----------------------------------------------------------------------------------------------
# Polices (avec repli : l'AR doit marcher partout, même sans police TrueType installée)
# ----------------------------------------------------------------------------------------------
_FONTS = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _FONTS:
        names = (["DejaVuSans-Bold.ttf", "arialbd.ttf", "Arial Bold.ttf"] if bold
                 else ["DejaVuSans.ttf", "arial.ttf", "Arial.ttf"])
        for name in names:
            try:
                _FONTS[key] = ImageFont.truetype(name, size)
                break
            except OSError:
                continue
        else:
            try:
                _FONTS[key] = ImageFont.load_default(size=size)   # Pillow >= 10.1
            except TypeError:
                _FONTS[key] = ImageFont.load_default()
    return _FONTS[key]


def text_width(draw, text, f):
    return draw.textlength(text, font=f)


def wrap(draw, text, f, max_width, max_lines=2):
    """Coupe le texte en lignes tenant dans max_width ; ajoute « … » si tout ne tient pas."""
    words, lines, line = text.split(), [], ""
    for w in words:
        trial = f"{line} {w}".strip()
        if text_width(draw, trial, f) <= max_width:
            line = trial
        else:
            if line:
                lines.append(line)
            line = w
    if line:
        lines.append(line)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        while lines[-1] and text_width(draw, lines[-1] + " …", f) > max_width:
            lines[-1] = lines[-1].rsplit(" ", 1)[0] if " " in lines[-1] else lines[-1][:-1]
        lines[-1] += " …"
    return lines


# ----------------------------------------------------------------------------------------------
# Viseur et suivi temporel
# ----------------------------------------------------------------------------------------------
def is_landscape(width, height):
    return width > height * 1.2


def reticle_box(width, height, ratio=RETICLE_RATIO):
    """Carré (gauche, haut, droite, bas) dans lequel l'élève cadre la plante.
    Image en largeur (webcam) : viseur à gauche, l'étiquette se place à droite.
    Image en hauteur (téléphone) : viseur centré, l'étiquette se place dessous."""
    side = int(min(width, height) * ratio)
    left = int(width * 0.06) if is_landscape(width, height) else (width - side) // 2
    top = (height - side) // 2
    return left, top, left + side, top + side


def crop_reticle(frame):
    """Partie de l'image analysée par le modèle : le contenu du viseur."""
    frame = ImageOps.exif_transpose(frame).convert("RGB")
    return frame.crop(reticle_box(*frame.size))


def new_track():
    return {"ema": None, "top": None, "streak": 0}


def update_track(track, probs, alpha=EMA_ALPHA):
    """Moyenne mobile exponentielle des probabilités + compteur de stabilité de l'espèce en tête."""
    probs = np.asarray(probs, dtype=np.float64)
    ema = probs if track["ema"] is None else alpha * probs + (1 - alpha) * np.asarray(track["ema"])
    ema = ema / ema.sum()
    top = int(np.argmax(ema))
    streak = track["streak"] + 1 if top == track["top"] else 1
    return {"ema": ema.tolist(), "top": top, "streak": streak}


def track_zone(track, t_high, t_low, stable_frames=STABLE_FRAMES):
    """Zone de jeu à partir des probabilités lissées. La « carte » exige une espèce stable."""
    if track["ema"] is None:
        return "rescan", [], 0.0
    ema = np.asarray(track["ema"])
    top = [int(i) for i in np.argsort(-ema)[:3]]
    conf = float(ema[top[0]])
    if conf >= t_high and track["streak"] >= stable_frames:
        zone = "carte"
    elif conf >= t_low:
        zone = "quiz"
    else:
        zone = "rescan"
    return zone, top, conf


# ----------------------------------------------------------------------------------------------
# Superposition
# ----------------------------------------------------------------------------------------------
def _brackets(draw, box, color, thickness):
    l, t, r, b = box
    n = (r - l) // 6
    for (x, y, dx, dy) in ((l, t, 1, 1), (r, t, -1, 1), (l, b, 1, -1), (r, b, -1, -1)):
        draw.line([(x, y), (x + dx * n, y)], fill=color, width=thickness)
        draw.line([(x, y), (x, y + dy * n)], fill=color, width=thickness)


def draw_overlay(frame, info):
    """Dessine l'AR sur l'image de la caméra.

    info : {"zone", "conf", "name", "sci", "toxic" (True/False/None), "fact", "rarity_color",
            "alternatives" (noms, zone quiz), "ms" (latence), "unlocked" (bool)}
    """
    frame = ImageOps.exif_transpose(frame).convert("RGB")
    w, h = frame.size
    box = reticle_box(w, h)
    l, t, r, b = box
    side = r - l
    unit = max(1, min(w, h) // 40)            # échelle : le rendu s'adapte à la résolution
    zone, conf = info.get("zone", "rescan"), float(info.get("conf", 0.0))
    color = ZONE_COLOR[zone]

    layer = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # assombrir hors du viseur : l'œil va vers la plante
    for rect in ((0, 0, w, t), (0, b, w, h), (0, t, l, b), (r, t, w, b)):
        if rect[2] > rect[0] and rect[3] > rect[1]:
            d.rectangle(rect, fill=(0, 0, 0, 90))
    _brackets(d, box, color + (255,), max(3, unit // 2))
    if zone == "rescan":                       # ligne de balayage : « je cherche »
        y = t + int((info.get("tick", 0) * 0.07 % 1) * side)
        d.line([(l + unit, y), (r - unit, y)], fill=color + (160,), width=max(2, unit // 4))

    f_title, f_body, f_small = font(int(unit * 1.5), True), font(int(unit * 1.05)), font(int(unit * 0.9))
    pad = unit
    side_panel = is_landscape(w, h)
    if side_panel:                             # à droite du viseur
        px = r + 2 * unit
        panel_w = min(w - px - pad, max(int(w * 0.42), int(unit * 22)))
    else:                                      # sous (ou au-dessus du) viseur
        panel_w = min(max(side, int(w * 0.42)), w - 2 * pad)
        px = max(pad, min((l + r) // 2 - panel_w // 2, w - pad - panel_w))
    inner = panel_w - 2 * pad - unit // 2

    lines = []                                 # (texte, police, couleur), déjà coupé à la largeur du panneau

    def add(text, f, col, max_lines=2):
        lines.extend((line, f, col) for line in wrap(d, text, f, inner, max_lines))

    if zone == "rescan":
        add("Cadre une plante dans le viseur", f_title, TEXT)
        add("Rapproche-toi et vise les feuilles", f_body, MUTED)
    else:
        add(info.get("name", "?"), f_title, TEXT)
        if info.get("sci") and info["sci"] != "—":
            add(info["sci"], f_small, MUTED, 1)
        lines.append(("__bar__", f_body, color))
        if zone == "carte":
            toxic = info.get("toxic")
            if toxic is not None:
                add("Toxique pour les chats" if toxic else "Sans danger pour les chats", f_body, RED if toxic else GREEN)
            add(info.get("fact", ""), f_small, TEXT, 3)
            add("Carte déjà dans ta collection" if info.get("unlocked")
                else "Appuie sur « Capturer » pour débloquer la carte", f_small, color)
        else:
            if info.get("family"):             # repli hiérarchique : l'espèce hésite, la famille est sûre
                add(f"Famille sûre : {info['family']}", f_body, GREEN)
            alts = info.get("alternatives") or []
            if len(alts) > 1:
                add("J'hésite avec : " + ", ".join(alts[1:]), f_small, MUTED)
            add("Rapproche-toi ou change d'angle", f_small, color)

    def line_h(f):
        return int(getattr(f, "size", unit) * 1.3)

    bar_h = int(unit * 0.9)
    panel_h = pad * 2 + sum(bar_h + unit // 2 if txt == "__bar__" else line_h(f) for txt, f, _ in lines)
    cx, cy, k = (l + r) // 2, (t + b) // 2, unit
    if side_panel:                             # centré sur le viseur, flèche vers la gauche
        py = max(pad, min(cy - panel_h // 2, h - pad - panel_h))
        tri = [(px, cy - k), (px, cy + k), (r + 2, cy)]
    elif b + unit + panel_h <= h - pad:        # dessous, flèche vers le haut
        py = b + unit
        tri = [(cx - k, py), (cx + k, py), (cx, b + 2)]
    elif t - unit - panel_h >= pad:            # au-dessus, flèche vers le bas
        py = t - unit - panel_h
        tri = [(cx - k, py + panel_h), (cx + k, py + panel_h), (cx, t - 2)]
    else:                                      # pas de place : en bas de l'image, sans flèche
        py, tri = h - pad - panel_h, None
    d.rounded_rectangle((px, py, px + panel_w, py + panel_h), radius=unit, fill=PANEL_BG,
                        outline=color + (255,), width=max(2, unit // 4))
    stripe = color if zone == "rescan" else tuple(info.get("rarity_color", color))   # bande = rareté de la carte
    d.rectangle((px + unit // 4, py + unit, px + unit // 4 + max(3, unit // 3), py + panel_h - unit),
                fill=stripe + (255,))
    if tri:                                    # petite flèche : l'étiquette « pointe » vers la plante
        d.polygon(tri, fill=color + (255,))

    x, y = px + pad + unit // 2, py + pad
    for txt, f, col in lines:
        if txt == "__bar__":
            bw = inner - int(text_width(d, "100 %", f)) - unit
            d.rounded_rectangle((x, y, x + bw, y + bar_h), radius=bar_h // 2, fill=(255, 255, 255, 50))
            d.rounded_rectangle((x, y, x + max(bar_h, int(bw * conf)), y + bar_h), radius=bar_h // 2,
                                fill=col + (255,))
            d.text((x + bw + unit // 2, y + bar_h // 2), f"{conf:.0%}".replace("%", " %"), font=f,
                   fill=TEXT + (255,), anchor="lm")
            y += bar_h + unit // 2
        else:
            d.text((x, y), txt, font=f, fill=tuple(col) + (255,))
            y += line_h(f)

    # bandeau d'état en haut à gauche
    status = f"HerbaQuest AR · {info['ms']:.0f} ms" if info.get("ms") is not None else "HerbaQuest AR"
    sw = int(text_width(d, status, f_small)) + 2 * unit
    d.rounded_rectangle((pad, pad, pad + sw, pad + int(unit * 1.8)), radius=unit // 2, fill=(0, 0, 0, 140))
    d.text((pad + unit, pad + int(unit * 0.9)), status, font=f_small, fill=TEXT + (255,), anchor="lm")

    return Image.alpha_composite(frame.convert("RGBA"), layer).convert("RGB")
