"""Copie dans webapp/data/ les fichiers produits par le notebook (modèle TFLite, métadonnées, fiches).

À relancer après chaque nouvel export du notebook :  python webapp/sync_assets.py

Le modèle exporté a une taille de lot variable (signature [-1, 224, 224, 3]) ; LiteRT.js exige une taille
fixe. On remplace donc le -1 de chaque « shape_signature » par 1 (lot d'une image), puis on vérifie avec
l'interpréteur TFLite que le modèle modifié donne exactement les mêmes sorties que l'original.
"""
import shutil
import struct
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
APP = HERE.parent / "app"
DATA = HERE / "data"
DATA.mkdir(exist_ok=True)

for src in (APP / "export" / "class_meta.json", APP / "plant_cards.json"):
    shutil.copy2(src, DATA / src.name)
    print(f"copié : {src.relative_to(HERE.parent)}")

src = APP / "export" / "model.tflite"
data = bytearray(src.read_bytes())
patched = 0
for rank in (2, 3, 4):                       # vecteurs flatbuffer : [longueur][-1][...]
    pat = struct.pack("<I", rank) + struct.pack("<i", -1)
    i = data.find(pat)
    while i != -1:
        data[i + 4:i + 8] = struct.pack("<i", 1)
        patched += 1
        i = data.find(pat, i + 8)
dst = DATA / "model.tflite"
dst.write_bytes(bytes(data))

try:
    from ai_edge_litert.interpreter import Interpreter
except ImportError:
    import tensorflow as tf
    Interpreter = tf.lite.Interpreter
a, b = Interpreter(model_path=str(src)), Interpreter(model_path=str(dst))
expected = sum(1 for d in a.get_tensor_details() if -1 in list(d["shape_signature"]))
left = sum(1 for d in b.get_tensor_details() if -1 in list(d["shape_signature"]))
assert patched == expected and left == 0, f"patch incomplet : {patched} remplacés, {expected} attendus, {left} restants"
x = np.random.default_rng(0).uniform(0, 255, (1, 224, 224, 3)).astype(np.float32)
outs = []
for it in (a, b):
    it.allocate_tensors()
    it.set_tensor(it.get_input_details()[0]["index"], x)
    it.invoke()
    outs.append(it.get_tensor(it.get_output_details()[0]["index"]).copy())
assert np.allclose(outs[0], outs[1], atol=1e-6), "le modèle modifié ne donne pas les mêmes sorties"
print(f"modèle : {patched} signatures fixées à un lot de 1, sorties identiques à l'original -> {dst.relative_to(HERE.parent)}")
