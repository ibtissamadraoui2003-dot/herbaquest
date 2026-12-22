"""
HerbaQuest — application de démonstration (Gradio)
==================================================
Scanne une plante, débloque sa carte, gagne de l'XP.

La confiance du modèle (calibrée par température dans le notebook) décide de la mécanique de jeu :
    confiance >= t_high            -> carte débloquée
    t_low <= confiance < t_high    -> mini-quiz d'observation entre les 3 propositions
    confiance < t_low              -> « rescanne sous un autre angle »

Fichiers attendus à côté de ce script :
    export/class_meta.json   (classes, rareté, température, seuils — produit par le notebook)
    export/model.tflite      (ou export/model.keras en secours)
    plant_cards.json         (fiches pédagogiques)

Deux façons de scanner :
    📷 Scanner      : une photo, analysée une fois ;
    🥽 Mode AR      : la caméra en direct, l'étiquette pédagogique est dessinée sur la vidéo (voir ar.py).

Lancement :  pip install -r requirements.txt  puis  python app.py
Sur téléphone : python app.py --share  (le navigateur n'ouvre la caméra que sur un lien HTTPS)
"""
import argparse
import json
import random
import re
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from ar import crop_reticle, draw_overlay, new_track, track_zone, update_track

HERE = Path(__file__).resolve().parent
EXPORT = HERE / "export"
RARITY_COLOR = {"Commune": "#7a7a75", "Rare": "#2a78d6", "Épique": "#6250d6", "Légendaire": "#c98500"}
QUIZ_XP, OBSERVATION_XP = 5, 5


# ----------------------------------------------------------------------------------------------
# Données : métadonnées du modèle et fiches pédagogiques
# ----------------------------------------------------------------------------------------------
def load_meta():
    path = EXPORT / "class_meta.json"
    if not path.exists():
        raise SystemExit(
            "export/class_meta.json est introuvable.\n"
            "Exécutez le notebook, téléchargez herbaquest_export.zip et décompressez-le dans app/export/."
        )
    return json.loads(path.read_text(encoding="utf-8"))


def normalize(text):
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def find_card(label, cards):
    """Associe un nom de classe du dataset à sa fiche : le mot-clé le plus long l'emporte
    (« iron cross begonia » doit trouver la fiche du bégonia croix de fer, pas celle du bégonia)."""
    name, best, best_len = normalize(label), None, 0
    for card in cards:
        for key in card["match"]:
            if key in name and len(key) > best_len:
                best, best_len = card, len(key)
    if best is None:  # classe sans fiche : carte générique, l'application reste utilisable
        best = {"nom": label.split("(")[0].strip(), "scientifique": "—", "famille": "—", "origine": "—",
                "toxique_chat": None, "toxicite": "Information non renseignée.",
                "indice": "Observe la forme et la disposition des feuilles.", "fait": "Fiche à compléter."}
    return best


# ----------------------------------------------------------------------------------------------
# Modèle : même prétraitement que dans le notebook (petit côté -> 256, recadrage central 224)
# ----------------------------------------------------------------------------------------------
def preprocess(image, img_size=224, resize_to=256):
    im = ImageOps.exif_transpose(image).convert("RGB")
    scale = resize_to / min(im.size)
    im = im.resize((max(resize_to, round(im.width * scale)), max(resize_to, round(im.height * scale))), Image.BILINEAR)
    left, top = (im.width - img_size) // 2, (im.height - img_size) // 2
    return np.asarray(im.crop((left, top, left + img_size, top + img_size)), dtype=np.float32)  # pixels 0–255


def load_predictor():
    """Renvoie une fonction image(224,224,3) -> probabilités. TFLite si possible, Keras sinon."""
    tflite_path = EXPORT / "model.tflite"
    if tflite_path.exists():
        try:
            from ai_edge_litert.interpreter import Interpreter
        except ImportError:
            try:
                from tflite_runtime.interpreter import Interpreter
            except ImportError:
                import tensorflow as tf
                Interpreter = tf.lite.Interpreter
        interpreter = Interpreter(model_path=str(tflite_path))
        interpreter.allocate_tensors()
        i = interpreter.get_input_details()[0]["index"]
        o = interpreter.get_output_details()[0]["index"]

        def run(x):
            interpreter.set_tensor(i, x[None].astype(np.float32))
            interpreter.invoke()
            return interpreter.get_tensor(o)[0]
        return run
    import tensorflow as tf
    model = tf.keras.models.load_model(str(EXPORT / "model.keras"))
    return lambda x: model.predict(x[None], verbose=0)[0]


def family_probs(probs, classes, cards):
    """Repli hiérarchique (« échelle taxonomique ») : probabilité de chaque famille botanique =
    somme des probabilités de ses espèces. Renvoie (famille la plus probable, sa probabilité).
    Exemple : Monstera 0,5 + Pothos 0,4 -> « Aracées » à 0,9, même si l'espèce reste incertaine."""
    totals = {}
    for p, label in zip(probs, classes):
        fam = find_card(label, cards).get("famille", "—")
        if fam != "—":
            totals[fam] = totals.get(fam, 0.0) + float(p)
    if not totals:
        return None, 0.0
    fam = max(totals, key=totals.get)
    return fam, totals[fam]


def calibrate(probs, temperature):
    """Mise à l'échelle en température appliquée aux probabilités du modèle."""
    logits = np.log(np.clip(probs, 1e-12, 1.0)) / temperature
    e = np.exp(logits - logits.max())
    return e / e.sum()


# ----------------------------------------------------------------------------------------------
# Logique de jeu (indépendante de l'interface : testable seule)
# ----------------------------------------------------------------------------------------------
def new_state():
    return {"xp": 0, "cards": {}, "candidates": [], "quiz": None}


def decide(probs, meta):
    """Traduit les probabilités calibrées en décision de jeu."""
    top = [int(i) for i in np.argsort(-probs)[:3]]
    confidence = float(probs[top[0]])
    zone = "carte" if confidence >= meta["t_high"] else "quiz" if confidence >= meta["t_low"] else "rescan"
    return zone, top, confidence


def unlock(state, label, meta, confirmed=True):
    """Ajoute une carte à la collection. Renvoie l'XP gagné (0 si la carte était déjà possédée)."""
    already = label in state["cards"]
    if already and (state["cards"][label]["confirmed"] or not confirmed):
        return 0
    rarity = meta["rarity"].get(label, "Commune")
    gain = meta["xp"].get(rarity, 10)
    if already:            # carte « à confirmer » qui devient confirmée : on verse le complément
        gain -= gain // 2
    elif not confirmed:
        gain //= 2
    state["cards"][label] = {"confirmed": confirmed}
    state["xp"] += gain
    return gain


REGIONS = {  # grandes régions, pour que les mauvaises réponses ne soient jamais « à moitié vraies »
    "Amériques": ("amérique", "mexique", "brésil", "colombie", "panama", "guatemala", "caroline", "amériques"),
    "Afrique": ("afrique", "madagascar", "tanzanie", "mozambique"),
    "Asie et Océanie": ("asie", "chine", "japon", "taïwan", "vietnam", "polynésie", "australie", "inde"),
    "Europe et Méditerranée": ("europe", "méditerranée", "arabique", "nord tempéré"),
}


def regions_of(origin):
    o = origin.lower()
    return {r for r, keys in REGIONS.items() if any(k in o for k in keys)}


def overlaps(field, a, b):
    """Vrai si la réponse a pourrait aussi être juste pour b (même région, ou famille en commun)."""
    if a == b:
        return True
    if field == "origine":
        ra, rb = regions_of(a), regions_of(b)
        return not ra or not rb or bool(ra & rb)
    fa = {x.strip().lower() for x in a.split("/")}
    fb = {x.strip().lower() for x in b.split("/")}
    return bool(fa & fb)


def make_quiz(label, cards, rng=random):
    """Question de connaissance tirée de la fiche : la bonne réponse est connue, on peut la corriger."""
    card = find_card(label, cards)
    kinds = [k for k in ("toxique", "famille", "origine")
             if not (k == "toxique" and card["toxique_chat"] is None) and card.get("famille", "—") != "—"]
    if not kinds:
        return None
    kind = rng.choice(kinds)
    if kind == "toxique":
        return {"question": f"La plante « {card['nom']} » est-elle toxique pour les chats ?",
                "choices": ["Oui", "Non"], "answer": "Oui" if card["toxique_chat"] else "Non",
                "explain": card["toxicite"]}
    field = "famille" if kind == "famille" else "origine"
    others = sorted({c[field] for c in cards if not overlaps(field, c[field], card[field])})
    if len(others) < 2:
        return None
    choices = rng.sample(others, 2) + [card[field]]
    rng.shuffle(choices)
    text = "À quelle famille botanique appartient" if kind == "famille" else "De quelle région est originaire"
    return {"question": f"{text} « {card['nom']} » ?", "choices": choices, "answer": card[field],
            "explain": f"{card['nom']} ({card['scientifique']}) — {card[field]}."}


# ----------------------------------------------------------------------------------------------
# Rendu HTML
# ----------------------------------------------------------------------------------------------
CSS = """
.hq-hud{display:flex;gap:12px;flex-wrap:wrap;margin:4px 0 8px}
.hq-pill{background:#12372a;color:#f4f1e8;border-radius:999px;padding:6px 14px;font-weight:600;font-size:14px}
.hq-card{border:3px solid var(--rar);border-radius:16px;padding:16px 18px;background:#fbfaf5;color:#16241c;
         box-shadow:0 4px 14px rgba(0,0,0,.08)}
.hq-card h3{margin:0 0 2px;font-size:22px;color:#12372a}
.hq-card .sci{font-style:italic;color:#4d5a52;margin-bottom:8px}
.hq-card .tag{display:inline-block;background:var(--rar);color:#fff;border-radius:6px;padding:2px 8px;
              font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.hq-card dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:10px 0 0;font-size:14px}
.hq-card dt{font-weight:700;color:#12372a}.hq-card dd{margin:0}
.hq-tox{color:#b3261e;font-weight:700}.hq-safe{color:#1e6b3a;font-weight:700}
.hq-msg{border-radius:12px;padding:12px 16px;font-size:16px;font-weight:600;background:#eef4ee;color:#12372a}
.hq-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.hq-mini{border:2px solid var(--rar);border-radius:12px;padding:10px;background:#fbfaf5;color:#16241c;font-size:13px}
.hq-mini.locked{border-color:#d5d3cb;color:#a3a199;background:#f1efe8}
.hq-mini b{display:block;font-size:14px}
/* Le thème sombre de Gradio impose une couleur de texte claire : on la remplace dans les cartes (fond clair). */
.hq-card dd,.hq-card p,.hq-card span:not(.tag):not(.hq-tox):not(.hq-safe){color:#2c3a31 !important}
.hq-card .sci{color:#4d5a52 !important}
.hq-card h3,.hq-card dt{color:#12372a !important}
.hq-card .tag{color:#ffffff !important}
.hq-card .hq-tox{color:#b3261e !important}.hq-card .hq-safe{color:#1e6b3a !important}
.hq-mini,.hq-mini b,.hq-mini i{color:#16241c !important}
.hq-mini.locked,.hq-mini.locked b{color:#8a887f !important}
.hq-msg{color:#12372a !important}
/* ---- Bandeau d'accueil ---- */
.hq-hero{position:relative;overflow:hidden;border-radius:22px;padding:26px 30px;margin-bottom:6px;
         background:radial-gradient(circle at 12% 18%,rgba(46,204,113,.35) 0,transparent 42%),
                    radial-gradient(circle at 88% 90%,rgba(201,133,0,.28) 0,transparent 40%),
                    linear-gradient(135deg,#0b241b,#12372a 55%,#1b4a36)}
.hq-hero h1{margin:0;font-size:36px;letter-spacing:-.5px;color:#f4f1e8 !important}
.hq-hero p{margin:6px 0 14px;font-size:16px;color:#cfe3d6 !important}
.hq-hero .chips span{display:inline-block;margin:0 6px 6px 0;padding:5px 12px;border-radius:999px;font-size:13px;
                     background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);color:#f4f1e8 !important}
.hq-hero .leaf{position:absolute;right:-10px;top:-40px;font-size:170px;opacity:.13;transform:rotate(-18deg);
               animation:hq-sway 6s ease-in-out infinite}
@keyframes hq-sway{50%{transform:rotate(-8deg) translateY(6px)}}
.hq-link{display:inline-block;margin:4px 8px 0 0;padding:10px 18px;border-radius:12px;font-weight:700;text-decoration:none;
         background:linear-gradient(135deg,#2ecc71,#1e9e5a);color:#fff !important;box-shadow:0 6px 18px rgba(46,204,113,.35)}
.hq-link:hover{filter:brightness(1.08)}
/* ---- Progression ---- */
.hq-progress{flex:1;min-width:180px;align-self:center;height:12px;border-radius:999px;background:rgba(127,127,127,.25);overflow:hidden}
.hq-progress>div{height:100%;border-radius:999px;background:linear-gradient(90deg,#2ecc71,#c98500);transition:width .6s}
.hq-rar{font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px;color:#fff !important}
/* ---- Cartes holographiques ---- */
.hq-card{position:relative;overflow:hidden;animation:hq-pop .55s cubic-bezier(.2,1.4,.4,1)}
@keyframes hq-pop{from{opacity:0;transform:perspective(600px) rotateY(35deg) scale(.85)}to{opacity:1;transform:none}}
.hq-card.r-rare{box-shadow:0 0 16px rgba(42,120,214,.25)}
.hq-card.r-epic{background:linear-gradient(135deg,#f1eeff,#fbfaf5 45%,#eaf4ff);box-shadow:0 0 22px rgba(98,80,214,.38)}
.hq-card.r-legendary{background:linear-gradient(135deg,#fff6d8,#fbfaf5 42%,#fff0c2);
                     box-shadow:0 0 0 2px #c98500,0 0 30px rgba(201,133,0,.5)}
.hq-card.r-epic::after,.hq-card.r-legendary::after{content:"";position:absolute;inset:-60%;pointer-events:none;
   background:linear-gradient(115deg,transparent 42%,rgba(255,255,255,.65) 50%,transparent 58%);animation:hq-shine 3.2s infinite}
.hq-card.r-legendary::before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.25;mix-blend-mode:multiply;
   background:linear-gradient(120deg,#ff9a9e,#fad0c4,#a1c4fd,#c2e9fb,#d4fc79,#ff9a9e);background-size:300% 300%;
   animation:hq-holo 6s linear infinite}
@keyframes hq-shine{from{transform:translateX(-45%)}to{transform:translateX(45%)}}
@keyframes hq-holo{to{background-position:300% 0}}
.hq-mini{transition:transform .2s,box-shadow .2s}
.hq-mini:not(.locked):hover{transform:translateY(-3px) scale(1.03)}
.hq-mini.r-epic{box-shadow:0 0 10px rgba(98,80,214,.35)}.hq-mini.r-legendary{box-shadow:0 0 14px rgba(201,133,0,.55)}
"""
RARITY_SLUG = {"Commune": "common", "Rare": "rare", "Épique": "epic", "Légendaire": "legendary"}
RARITY_ORDER = ["Légendaire", "Épique", "Rare", "Commune"]
MOBILE_AR_URL = "/ar/"   # application web AR (dossier webapp/), servie par app.py


def make_theme():
    import gradio as gr
    return gr.themes.Soft(
        primary_hue="green", secondary_hue="amber", neutral_hue="stone", radius_size="lg",
        font=[gr.themes.GoogleFont("Nunito"), "ui-sans-serif", "system-ui", "sans-serif"],
    ).set(button_primary_background_fill="linear-gradient(135deg,#2ecc71,#1e9e5a)",
          button_primary_text_color="#ffffff")


def render_hero():
    return ("<div class='hq-hero'><div class='leaf'>🌿</div><h1>HerbaQuest</h1>"
            "<p>Scanne une plante, débloque sa carte, complète ton herbier, en réalité augmentée.</p>"
            "<div class='chips'><span>🌱 47 espèces</span><span>🧠 EfficientNetB0 · 89,3 % de justesse</span>"
            "<span>⚡ 20 ms par image</span><span>🎯 confiance calibrée</span></div>"
            f"<a class='hq-link' href='{MOBILE_AR_URL}' target='_blank'>📱 Ouvrir l'AR mobile</a>"
            "<a class='hq-link' href='/qr' target='_blank'>📷 QR code pour le téléphone</a></div>")


def render_card(label, cards, meta, pending=False):
    c = find_card(label, cards)
    rarity = meta["rarity"].get(label, "Commune")
    tox = ("<span class='hq-tox'>⚠ Toxique pour les chats</span>" if c["toxique_chat"]
           else "<span class='hq-safe'>✓ Sans danger pour les chats</span>" if c["toxique_chat"] is False else "—")
    suffix = " · à confirmer" if pending else ""
    return (f"<div class='hq-card r-{RARITY_SLUG.get(rarity, 'common')}' style='--rar:{RARITY_COLOR.get(rarity, '#7a7a75')}'>"
            f"<span class='tag'>{rarity}{suffix}</span><h3>{c['nom']}</h3><div class='sci'>{c['scientifique']}</div>"
            f"<dl><dt>Famille</dt><dd>{c['famille']}</dd><dt>Origine</dt><dd>{c['origine']}</dd>"
            f"<dt>Chats</dt><dd>{tox}<br>{c['toxicite']}</dd>"
            f"<dt>Reconnaître</dt><dd>{c['indice']}</dd><dt>Le saviez-vous ?</dt><dd>{c['fait']}</dd></dl></div>")


def render_hud(state, meta):
    owned, total = len(state["cards"]), len(meta["classes"])
    rar = ""
    for r in RARITY_ORDER:
        n_all = sum(1 for l in meta["classes"] if meta["rarity"].get(l, "Commune") == r)
        n_own = sum(1 for l in state["cards"] if meta["rarity"].get(l, "Commune") == r)
        rar += f"<span class='hq-rar' style='background:{RARITY_COLOR[r]}'>{r} {n_own}/{n_all}</span>"
    return (f"<div class='hq-hud'><span class='hq-pill'>⭐ Niveau {1 + state['xp'] // 100}</span>"
            f"<span class='hq-pill'>✨ {state['xp']} XP</span>"
            f"<span class='hq-pill'>🃏 {owned} / {total} cartes</span>"
            f"<div class='hq-progress' title='Herbier complété à {owned / total:.0%}'>"
            f"<div style='width:{100 * owned / total:.1f}%'></div></div>{rar}</div>")


def render_collection(state, cards, meta):
    order = {"Légendaire": 0, "Épique": 1, "Rare": 2, "Commune": 3}
    items = []
    for label in sorted(meta["classes"], key=lambda l: (order.get(meta["rarity"].get(l, "Commune"), 3), l)):
        rarity = meta["rarity"].get(label, "Commune")
        if label in state["cards"]:
            c = find_card(label, cards)
            note = "" if state["cards"][label]["confirmed"] else " (à confirmer)"
            items.append(f"<div class='hq-mini r-{RARITY_SLUG.get(rarity, 'common')}' style='--rar:{RARITY_COLOR.get(rarity)}'><b>{c['nom']}</b>"
                         f"<i>{c['scientifique']}</i><br>{rarity}{note}</div>")
        else:
            items.append(f"<div class='hq-mini locked'><b>???</b>{rarity}<br>À découvrir</div>")
    return f"<div class='hq-grid'>{''.join(items)}</div>"


def message(text):
    return f"<div class='hq-msg'>{text}</div>"


# ----------------------------------------------------------------------------------------------
# Interface
# ----------------------------------------------------------------------------------------------
def build_app():
    import gradio as gr

    meta = load_meta()
    cards = json.loads((HERE / "plant_cards.json").read_text(encoding="utf-8"))["cards"]
    classes = meta["classes"]
    predict = load_predictor()
    missing = [c for c in classes if "match" not in find_card(c, cards)]
    if missing:
        print(f"⚠ {len(missing)} classe(s) sans fiche pédagogique : {missing}")

    def display_name(label):
        return find_card(label, cards)["nom"]

    def quiz_updates(state, label):
        quiz = make_quiz(label, cards)
        state["quiz"] = quiz
        if quiz is None:
            return gr.update(visible=False), gr.update(), gr.update(value="")
        return (gr.update(visible=True), gr.update(choices=quiz["choices"], value=None, label=quiz["question"]),
                gr.update(value=""))

    def scan(image, state):
        hidden = gr.update(visible=False)
        if image is None:
            return (state, message("📷 Prends ou charge une photo de plante."), "", {}, hidden, gr.update(),
                    hidden, gr.update(), gr.update(), render_hud(state, meta), render_collection(state, cards, meta))
        probs = calibrate(predict(preprocess(image, meta["img_size"], meta["resize_to"])), meta["temperature"])
        zone, top, conf = decide(probs, meta)
        scores = {display_name(classes[i]): float(probs[i]) for i in top}
        state["candidates"], state["quiz"] = [classes[i] for i in top], None
        obs, obs_radio, quiz_box, quiz_radio, quiz_fb = hidden, gr.update(), hidden, gr.update(), gr.update(value="")
        if zone == "carte":
            label = classes[top[0]]
            gain = unlock(state, label, meta)
            msg = message(f"🃏 Carte débloquée ! +{gain} XP" if gain else "🃏 Tu possèdes déjà cette carte.")
            card = render_card(label, cards, meta)
            quiz_box, quiz_radio, quiz_fb = quiz_updates(state, label)
        elif zone == "quiz":
            fam, fam_p = family_probs(probs, classes, cards)
            if fam and fam_p >= meta["t_high"]:
                msg = message(f"🌿 Famille trouvée : <b>{fam}</b> ({fam_p:.0%}) ! Mais quelle espèce ? "
                              "Compare les indices ci-dessous avec ta plante, puis choisis.")
            else:
                msg = message("❓ J'hésite entre trois espèces. Compare les indices ci-dessous avec ta plante, puis choisis.")
            card = "".join(f"<p><b>{display_name(l)}</b> — {find_card(l, cards)['indice']}</p>" for l in state["candidates"])
            obs = gr.update(visible=True)
            obs_radio = gr.update(choices=[display_name(l) for l in state["candidates"]], value=None)
        else:
            msg = message(f"🔄 Je ne suis pas assez sûr ({conf:.0%}). Rapproche-toi, cadre les feuilles et rescanne.")
            card = ""
        return (state, msg, card, scores, obs, obs_radio, quiz_box, quiz_radio, quiz_fb,
                render_hud(state, meta), render_collection(state, cards, meta))

    def choose(choice, state):
        label = next((l for l in state["candidates"] if display_name(l) == choice), None)
        if label is None:
            return (state, message("Choisis l'une des trois propositions."), gr.update(), gr.update(), gr.update(),
                    gr.update(), gr.update(), render_hud(state, meta), render_collection(state, cards, meta))
        gain = unlock(state, label, meta, confirmed=False)
        state["xp"] += OBSERVATION_XP
        msg = message(f"🔎 Bien observé ! Carte ajoutée « à confirmer » : +{gain + OBSERVATION_XP} XP. "
                      "Rescanne sous un meilleur angle pour la confirmer.")
        quiz_box, quiz_radio, quiz_fb = quiz_updates(state, label)
        return (state, msg, render_card(label, cards, meta, pending=True), gr.update(visible=False), quiz_box, quiz_radio,
                quiz_fb, render_hud(state, meta), render_collection(state, cards, meta))

    def answer(choice, state):
        quiz = state.get("quiz")
        if not quiz:                      # question déjà répondue (second clic) : on garde le résultat affiché
            return state, gr.update(), render_hud(state, meta)
        if choice is None:
            return state, "Choisis une réponse.", render_hud(state, meta)
        state["quiz"] = None
        if choice == quiz["answer"]:
            state["xp"] += QUIZ_XP
            return state, f"✅ Exact ! +{QUIZ_XP} XP — {quiz['explain']}", render_hud(state, meta)
        return state, f"❌ Pas tout à fait : la bonne réponse était « {quiz['answer']} ». {quiz['explain']}", render_hud(state, meta)

    # ------------------------------------------------------------------ mode réalité augmentée
    def ar_frame(frame, track, state):
        """Une image de la caméra -> la même image avec l'étiquette AR dessinée dessus."""
        if frame is None:
            return None, new_track()
        start = time.perf_counter()
        crop = preprocess(crop_reticle(frame), meta["img_size"], meta["resize_to"])
        probs = calibrate(predict(crop), meta["temperature"])
        track = {**update_track(track, probs), "tick": track.get("tick", 0) + 1}
        zone, top, conf = track_zone(track, meta["t_high"], meta["t_low"])
        label = classes[top[0]]
        c = find_card(label, cards)
        info = {"zone": zone, "conf": conf, "name": c["nom"], "sci": c["scientifique"], "toxic": c["toxique_chat"],
                "fact": c["fait"], "alternatives": [display_name(classes[i]) for i in top],
                "rarity_color": tuple(int(RARITY_COLOR.get(meta["rarity"].get(label, "Commune"), "#7a7a75")[k:k + 2], 16)
                                      for k in (1, 3, 5)),
                "unlocked": state["cards"].get(label, {}).get("confirmed", False),
                "tick": track["tick"], "ms": (time.perf_counter() - start) * 1000}
        if zone == "quiz":
            fam, fam_p = family_probs(np.asarray(track["ema"]), classes, cards)
            info["family"] = fam if fam_p >= meta["t_high"] else None
        return draw_overlay(frame, info), track

    def ar_capture(track, state):
        """Bouton « Capturer » : débloque la carte de la plante actuellement reconnue dans le viseur."""
        zone, top, conf = track_zone(track, meta["t_high"], meta["t_low"])
        if zone == "carte":
            label = classes[top[0]]
            gain = unlock(state, label, meta)
            msg = message(f"🃏 Carte débloquée en AR ! +{gain} XP" if gain else "🃏 Tu possèdes déjà cette carte.")
            card_html = render_card(label, cards, meta)
        elif zone == "quiz":
            fam, fam_p = family_probs(np.asarray(track["ema"]), classes, cards)
            lead = (f"🌿 Famille trouvée : <b>{fam}</b> ({fam_p:.0%}), mais l'espèce reste incertaine ({conf:.0%})."
                    if fam and fam_p >= meta["t_high"] else f"❓ Pas encore assez sûr ({conf:.0%}).")
            msg = message(f"{lead} Compare les indices, rapproche-toi, puis recapture.")
            card_html = "".join(f"<p><b>{display_name(classes[i])}</b> — {find_card(classes[i], cards)['indice']}</p>"
                                for i in top)
        else:
            msg, card_html = message("🔄 Aucune plante reconnue : cadre-la dans le viseur."), ""
        return state, msg, card_html, render_hud(state, meta), render_collection(state, cards, meta)

    gradio_major = int(gr.__version__.split(".")[0])
    # Gradio 6 attend le CSS dans launch() (voir __main__) ; les versions 4 et 5 dans Blocks.
    with gr.Blocks(title="HerbaQuest", **({"css": CSS, "theme": make_theme()} if gradio_major < 6 else {})) as app:
        state = gr.State(new_state())
        gr.HTML(render_hero())
        hud = gr.HTML(render_hud(new_state(), meta))
        with gr.Tab("📷 Scanner"):
            with gr.Row():
                with gr.Column(scale=1):
                    image = gr.Image(type="pil", label="Photo de la plante", height=340)
                    scan_btn = gr.Button("Scanner", variant="primary")
                    scores = gr.Label(num_top_classes=3, label="Propositions du modèle (confiance calibrée)")
                with gr.Column(scale=1):
                    status = gr.HTML(message("📷 Prends ou charge une photo de plante."))
                    card = gr.HTML()
                    with gr.Group(visible=False) as obs_box:
                        obs_radio = gr.Radio([], label="Quelle plante as-tu devant toi ?")
                        obs_btn = gr.Button("Valider mon observation")
                    with gr.Group(visible=False) as quiz_box:
                        quiz_radio = gr.Radio([], label="Question bonus")
                        quiz_btn = gr.Button("Répondre")
                        quiz_fb = gr.Markdown()
        with gr.Tab("🥽 Mode AR (live)"):
            track = gr.State(new_track())
            gr.Markdown("Autorise la caméra, puis vise une plante : son étiquette s'affiche **sur la vidéo**. "
                        "Le viseur devient **vert** quand la plante est reconnue avec certitude, **ambre** si le "
                        "modèle hésite. Appuie alors sur **Capturer** pour débloquer la carte.")
            gr.HTML(f"<a class='hq-link' href='{MOBILE_AR_URL}' target='_blank'>📱 Version mobile plein écran : "
                    "le modèle tourne directement dans le téléphone</a>")
            with gr.Row():
                with gr.Column(scale=1):
                    cam = gr.Image(sources=["webcam"], streaming=True, type="pil", label="Caméra")
                with gr.Column(scale=1):
                    ar_view = gr.Image(type="pil", label="Vue augmentée", interactive=False)
            capture_btn = gr.Button("📸 Capturer", variant="primary")
            ar_status = gr.HTML(message("🥽 Lance la caméra et vise une plante."))
            ar_card = gr.HTML()
        with gr.Tab("🃏 Collection"):
            collection = gr.HTML(render_collection(new_state(), cards, meta))
        gr.Markdown("<small>Projet académique — Ibtissam Draoui, Aya Laazizi, Majda Bakhari — Master IADAIG, ENS de Fès. Les informations de toxicité sont "
                    "indicatives et ne remplacent pas l'avis d'un vétérinaire.</small>")

        scan_btn.click(scan, [image, state], [state, status, card, scores, obs_box, obs_radio, quiz_box, quiz_radio,
                                              quiz_fb, hud, collection])
        obs_btn.click(choose, [obs_radio, state], [state, status, card, obs_box, quiz_box, quiz_radio, quiz_fb, hud, collection])
        quiz_btn.click(answer, [quiz_radio, state], [state, quiz_fb, hud])
        # Gradio 5 règle la cadence du flux ; Gradio 4 (Python 3.9) envoie les images dès que possible.
        stream_opts = {"stream_every": 0.2, "time_limit": None} if gradio_major >= 5 else {}
        cam.stream(ar_frame, [cam, track, state], [ar_view, track], show_progress="hidden", **stream_opts)
        capture_btn.click(ar_capture, [track, state], [state, ar_status, ar_card, hud, collection])
    return app


def qr_svg(text):
    """QR code en SVG (bibliothèque qrcode, sans dépendance graphique) ; None si elle n'est pas installée."""
    try:
        import qrcode
        import qrcode.image.svg
    except ImportError:
        return None
    img = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathFillImage, border=2)
    svg = img.to_string(encoding="unicode")
    return svg[svg.index("<svg"):]  # sans l'en-tête XML, pour l'insérer dans la page


def print_qr(text):
    """Affiche le QR code dans le terminal (secours si la page ne s'ouvre pas)."""
    try:
        import qrcode
    except ImportError:
        return
    qr = qrcode.QRCode(border=1)
    qr.add_data(text)
    try:
        qr.print_ascii(invert=True)
    except UnicodeEncodeError:  # console qui n'affiche pas les demi-blocs
        pass


def lan_ip():
    """Adresse de l'ordinateur sur le Wi-Fi (aucun paquet n'est envoyé : connect() en UDP choisit juste l'interface)."""
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def make_cert(ip):
    """Certificat HTTPS auto-signé pour le Wi-Fi local : le téléphone n'ouvre la caméra que sur une page HTTPS.
    Il est créé dans app/.cert/ et refait si l'adresse de l'ordinateur change."""
    import datetime
    import ipaddress
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID
    folder = HERE / ".cert"
    cert_path, key_path, ip_path = folder / "cert.pem", folder / "key.pem", folder / "ip.txt"
    if cert_path.exists() and key_path.exists() and ip_path.exists() and ip_path.read_text() == ip:
        return str(cert_path), str(key_path)
    folder.mkdir(exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "HerbaQuest (local)")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=365))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(ip)),
                                                        x509.DNSName("localhost")]), critical=False)
            .sign(key, hashes.SHA256()))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                           serialization.NoEncryption()))
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    ip_path.write_text(ip)
    return str(cert_path), str(key_path)


def render_qr_page(share_base, lan=False):
    """Page plein écran à projeter : la salle scanne le QR code et ouvre l'AR mobile sur son téléphone."""
    head = ("<!DOCTYPE html><html lang='fr'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'><title>HerbaQuest · QR code</title>"
            "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
            "background:#0b241b;color:#f4f1e8;font-family:Nunito,system-ui,sans-serif;text-align:center}"
            "h1{font-family:Georgia,serif;font-size:2.4rem;margin:.1em 0}p{font-size:1.15rem;opacity:.85;margin:.4em 0}"
            ".qr{background:#fff;border-radius:24px;padding:18px;width:min(50vh,82vw);margin:12px auto;"
            "box-shadow:0 0 60px rgba(31,163,93,.45)}.qr svg{width:100%;height:auto;display:block}"
            "code{background:rgba(255,255,255,.1);padding:.25em .6em;border-radius:8px;font-size:1rem;word-break:break-all}"
            ".row{display:flex;gap:28px;justify-content:center;align-items:center;flex-wrap:wrap}"
            ".small{width:130px;padding:8px;border-radius:14px;margin:0}.hint{font-size:.95rem;opacity:.7}</style></head><body><main>")
    if not share_base:
        return (head + "<h1>🌿 HerbaQuest</h1><p>Pas de lien public pour l'instant.</p>"
                "<p>Relancez avec <code>python app.py --lan</code> (même Wi-Fi) ou <code>python app.py --share</code> (lien Internet) : "
                "le téléphone n'ouvre la caméra que sur un lien HTTPS.</p>"
                "</main></body></html>")
    url = share_base.rstrip("/") + "/ar/"
    big, small = qr_svg(url), qr_svg(url + "?demo=1")
    if big is None:
        return (head + f"<h1>🌿 HerbaQuest AR</h1><p>Ouvrez ce lien sur le téléphone :</p><p><code>{url}</code></p>"
                "<p class='hint'>Pour afficher un QR code : <code>pip install qrcode</code></p></main></body></html>")
    return (head + "<h1>🌿 HerbaQuest AR</h1><p>Scannez avec l'appareil photo du téléphone, puis autorisez la caméra.</p>"
            f"<div class='qr'>{big}</div><p><code>{url}</code></p>"
            f"<div class='row'><div class='qr small'>{small}</div>"
            "<p class='hint' style='max-width:320px;text-align:left'>Sans caméra ou dans le noir :<br>"
            "<b>mode démo</b>, avec une photo de Monstera incluse.</p></div>"
            + ("<p class='hint'>Téléphone sur le <b>même Wi-Fi</b> que l'ordinateur. Au premier accès, le téléphone avertit "
               "que la connexion n'est pas privée (certificat local) : touchez <b>Paramètres avancés</b> puis <b>Continuer</b>.</p>"
               if lan else "") +
            "<p class='hint'>Rien à installer. Le lien reste valable tant que l'application tourne sur l'ordinateur.</p>"
            "</main></body></html>")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="HerbaQuest — démo")
    parser.add_argument("--share", action="store_true",
                        help="lien public HTTPS par Internet (tunnel Gradio) et page QR code")
    parser.add_argument("--lan", action="store_true",
                        help="HTTPS sur le Wi-Fi local, sans tunnel (certificat auto-signé) et page QR code")
    args = parser.parse_args()
    import sys
    for stream in (sys.stdout, sys.stderr):  # une console non UTF-8 ne doit pas faire planter les messages avec emoji
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    import gradio as gr
    extra = {"css": CSS, "theme": make_theme()} if int(gr.__version__.split(".")[0]) >= 6 else {}
    demo = build_app()
    if args.lan:
        ip = lan_ip()
        cert, key = make_cert(ip)
        extra.update(server_name="0.0.0.0", ssl_certfile=cert, ssl_keyfile=key, ssl_verify=False)
    demo.launch(share=args.share and not args.lan, prevent_thread_lock=True, **extra)
    public = demo.share_url or (f"https://{ip}:{demo.server_port}/" if args.lan else None)
    # L'application web AR (webapp/) est servie sur /ar/ par le même serveur : le lien --share (HTTPS)
    # donne donc accès aux deux, ce qui permet d'ouvrir la caméra sur un téléphone.
    # /qr affiche un grand QR code vers ce lien, à projeter pour que la salle le scanne.
    from fastapi.responses import HTMLResponse
    demo.app.add_api_route("/qr", lambda: HTMLResponse(render_qr_page(public, lan=bool(args.lan and not demo.share_url))),
                           methods=["GET"])
    demo.app.router.routes.insert(0, demo.app.router.routes.pop())  # avant la route générique de Gradio (pages)
    webapp = HERE.parent / "webapp"
    if webapp.is_dir():
        from fastapi.staticfiles import StaticFiles
        demo.app.mount("/ar", StaticFiles(directory=webapp, html=True), name="herbaquest-ar")
        base = (public or demo.local_url).rstrip("/")
        print(f"📱 AR mobile : {base}/ar/")
    qr_page = demo.local_url.rstrip("/") + "/qr"
    if public:
        print("📷 Scannez ce QR code avec le téléphone (ou ouvrez " + qr_page + ") :")
        print_qr(public.rstrip("/") + "/ar/")
        import tempfile
        import webbrowser
        # La page QR est aussi écrite dans un fichier local : elle s'ouvre sur l'ordinateur sans avertissement de certificat.
        qr_file = Path(tempfile.gettempdir()) / "herbaquest_qr.html"
        qr_file.write_text(render_qr_page(public, lan=bool(args.lan and not demo.share_url)), encoding="utf-8")
        webbrowser.open(qr_file.as_uri())
    else:
        if args.share:
            print("⚠ Pas de lien public : l'antivirus a peut-être bloqué le tunnel de Gradio (frpc). "
                  "Utilisez plutôt : python app.py --lan")
        print("📷 Pour un QR code à scanner avec le téléphone : relancez avec --lan (même Wi-Fi) ou --share")
    demo.block_thread()
