# 🌿 HerbaQuest

**Scanne une plante, débloque sa carte, complète ton herbier.**
Reconnaissance de 47 espèces de plantes par deep learning, pensée pour la réalité augmentée éducative sur mobile.

> Projet de Master — *Ingénierie & Analytique des Données Appliquées à l'Industrie du Gaming* (IADAIG),
> ENS de Fès, Université Sidi Mohamed Ben Abdellah — Module Deep Learning 2026/2027.
> **Ibtissam Draoui 

![Application HerbaQuest : une photo de Monstera déclenche le quiz d'observation](docs/demo.png)

## L'idée en trois lignes

1. **Un classifieur** compare quatre architectures (CNN de zéro, MobileNetV2, ResNet50V2, EfficientNetB0) sur trois axes : précision, robustesse aux conditions de prise de vue, latence embarquée.
2. **Une confiance fiable** : le modèle est calibré (mise à l'échelle en température), puis sa confiance décide de ce qui se passe dans le jeu.
3. **Un jeu** : confiance élevée → carte débloquée ; confiance moyenne → quiz d'observation entre trois espèces ; confiance faible → « rescanne ». L'erreur du modèle devient un moment d'apprentissage.
4. **La réalité augmentée** : en mode AR, la caméra filme en direct et l'étiquette pédagogique (nom, confiance, toxicité, anecdote) est dessinée sur la vidéo, accrochée à la plante visée. Une application web mobile fait tourner le modèle **dans le navigateur du téléphone**.
5. **Le repli sur la famille** : quand le modèle hésite entre deux espèces voisines (Monstera ou Pothos ?), il additionne leurs probabilités par famille botanique et annonce « 🌿 Famille sûre : Aracées », puis le quiz porte sur l'espèce.

## Mode réalité augmentée

![Mode AR : le viseur devient vert et l'étiquette pédagogique s'accroche à la plante](docs/ar_demo.png)

*Rendu du mode AR par l'application, avec le vrai modèle, sur une image de test.*

| Étape | Ce que fait l'application |
|---|---|
| Viseur | Seul le carré visé est envoyé au modèle : l'élève cadre la plante, le fond ne perturbe pas la prédiction. |
| Suivi temporel | Moyenne mobile des probabilités sur les dernières images ; la carte n'est proposée que si la même espèce reste en tête 3 images de suite, pour que l'étiquette ne clignote pas. |
| Superposition | Viseur **vert** (plante reconnue), **ambre** (hésitation, avec les espèces concurrentes) ou **gris** (rien de reconnu) ; étiquette avec nom, nom scientifique, barre de confiance calibrée, toxicité pour les chats et anecdote. |
| Jeu | Le bouton **Capturer** débloque la carte de la plante dans le viseur et donne l'XP, comme le scanner photo. |

Le code est dans `app/ar.py` (numpy et Pillow seulement) ; l'onglet « 🥽 Mode AR (live) » de `app/app.py` le relie au modèle. Chaque image prend environ 50 ms sur un CPU de portable (modèle et dessin compris).

### Application AR mobile (dans le navigateur)

| | |
|---|---|
| ![AR mobile : viseur vert, étiquette accrochée à la plante](docs/webapp_ar.jpg) | ![Déblocage de carte avec animation](docs/webapp_card.jpg) |

Le dossier `webapp/` contient une application web autonome : le modèle TFLite tourne **sur l'appareil** avec [LiteRT.js](https://ai.google.dev/edge/litert/web) (WebGPU si disponible, sinon WebAssembly), aucune image ne quitte le téléphone. Caméra arrière en plein écran, viseur animé dont la couleur suit la confiance, étiquette avec anneau de confiance, repli sur la famille, carte qui se retourne avec particules et son, quiz, herbier de 47 cases et progression gardée dans le téléphone.

- Elle est servie par l'application Gradio à l'adresse **`/ar/`** : `python app.py` puis http://127.0.0.1:7860/ar/ (webcam du PC), ou `python app.py --share` puis `<lien https>/ar/` sur le téléphone.
- **QR code** : avec `--lan` ou `--share`, une page s'ouvre sur l'ordinateur avec un grand QR code à scanner (le même s'affiche dans le terminal, et sur la page **`/qr`**). Rien à installer sur le téléphone : le QR code ouvre l'application dans son navigateur. Un second QR code ouvre le mode démo.
- **`--lan` (recommandé)** : le téléphone se connecte directement à l'ordinateur sur le **même Wi-Fi**, en HTTPS avec un certificat créé localement (`app/.cert/`), sans tunnel ni Internet. Au premier accès, le téléphone avertit que la connexion n'est pas privée : *Paramètres avancés* → *Continuer*. Si Windows demande l'accès réseau pour Python, autorisez les réseaux privés.
- **`--share`** passe par le tunnel de Gradio (`frpc`). Windows Defender le bloque souvent (« application potentiellement indésirable ») : dans ce cas, utilisez `--lan`.
- **Mode démo** : `/ar/?demo=1` analyse une photo de Monstera incluse, sans caméra (utile si la salle est sombre ou si la caméra est refusée). Le bouton « Photo » analyse n'importe quelle image du téléphone.
- Après un nouvel entraînement : `python webapp/sync_assets.py` recopie le modèle et les fiches dans `webapp/data/` (et fixe la taille de lot du modèle à 1, ce qu'exige LiteRT.js).

## Résultats

Évaluation sur 2 216 images de test (47 classes), après un nettoyage qui retire les doublons **avant** le découpage.

| Modèle | Paramètres (M) | Accuracy | F1 macro | Top-3 | Accuracy dégradée | Latence CPU (ms) | Taille TFLite (Mo) |
|---|---|---|---|---|---|---|---|
| **EfficientNetB0** (retenu) | 4,4 | **89,3 %** | **88,5 %** | **96,8 %** | **79,1 %** | 19,7 | 17,4 |
| ResNet50V2 | 24,1 | 88,0 % | 86,7 % | 96,4 % | 78,4 % | 89,9 | 96,2 |
| MobileNetV2 | 2,6 | 84,7 % | 83,8 % | 94,9 % | 69,3 % | 8,6 | 10,2 |
| CNN entraîné de zéro | 2,4 | 69,8 % | 69,9 % | 87,7 % | 51,3 % | 68,1 | 9,7 |

*Accuracy dégradée : moyenne sur 5 dégradations (exposition, flou, rotation, bruit) × 5 niveaux. Latence : TensorFlow Lite, 1 cœur CPU.*

- EfficientNetB0 et ResNet50V2 ne diffèrent pas significativement (test de McNemar, p = 0,075), mais EfficientNetB0 est **4,6 fois plus rapide et 5,5 fois plus léger**.
- Après calibration par température, l'erreur de calibration passe de **10,3 % à 1,6 %**.
- Dans le jeu, **86,6 %** des scans débloquent une carte, et **95,0 %** de ces cartes sont justes.

| | |
|---|---|
| ![Robustesse](figures/fig_robustness.png) | ![Grad-CAM](figures/fig_gradcam.png) |
| ![Compromis](figures/fig_tradeoff.png) | ![Calibration](figures/fig_calibration.png) |

## Ce que contient le dépôt

```
HerbaQuest_notebook.ipynb   Pipeline complet : EDA → prétraitement → modèles → évaluation → export
app/
  app.py                    Application Gradio (scanner, mode AR, cartes, XP, quiz, collection)
  ar.py                     Mode réalité augmentée : viseur, suivi temporel, superposition sur la vidéo
webapp/                     Application AR mobile (HTML/JS, modèle exécuté dans le navigateur avec LiteRT.js)
  sync_assets.py            Recopie modèle et fiches depuis app/ vers webapp/data/
  plant_cards.json          47 fiches pédagogiques
  requirements.txt
  export/                   Modèle TFLite de la démo + métadonnées (produits par le notebook)
paper/
  paper_short.tex           Article à rendre : IEEE double colonne, 3 pages, les 6 parties du sujet
  paper.tex                 Version longue (état de l'art, fondements, toutes les tables), document de référence
  paper_assets/             Chiffres et figures injectés automatiquement (produits par le notebook)
figures/                    Principales figures de l'évaluation
docs/                       Captures de l'application
presentation/
  HerbaQuest_soutenance.pptx  Diapositives de la soutenance (28 diapos, notes de l'orateur)
  build_deck.js             Générateur des diapositives (pptxgenjs)
```

## Reproduire

**1. Entraînement (Kaggle, GPU gratuit)**

1. Créez un notebook Kaggle et importez `HerbaQuest_notebook.ipynb`.
2. *Add Input* → dataset **House Plant Species** ; *Accelerator* → **GPU T4** ; *Internet* → **On**.
3. Lancez d'abord avec `QUICK_RUN = True` (vérification en quelques minutes), puis `QUICK_RUN = False`.
4. Dans l'onglet *Output*, téléchargez `herbaquest_export.zip`, `herbaquest_paper_assets.zip` et `herbaquest_figures.zip`.

**2. Application (en local)**

```bash
cd app
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python app.py          # puis ouvrir http://127.0.0.1:7860
python app.py --lan    # téléphone sur le même Wi-Fi : HTTPS local + QR code à scanner (le navigateur exige HTTPS pour la caméra)
python app.py --share  # variante par Internet (tunnel Gradio, parfois bloqué par l'antivirus)
```

Le modèle de la démo (`app/export/model.tflite`) est inclus dans le dépôt. Les autres modèles se régénèrent avec le notebook.

**3. Article** : décompressez `herbaquest_paper_assets.zip` dans `paper/paper_assets/`, puis compilez `paper_short.tex` (la version de 3 pages à rendre) avec pdfLaTeX, par exemple sur Overleaf : *New Project → Upload Project* avec le dossier `paper/` entier. La version longue `paper.tex` se compile de la même façon.

## Méthode

| Étape | Choix | Pourquoi |
|---|---|---|
| Audit des données | Dimensions, luminosité, netteté, empreintes MD5 et dHash pour chaque image | Images du Web : il faut mesurer le bruit avant d'entraîner |
| Nettoyage | Doublons et étiquettes contradictoires retirés **avant** le découpage | Éviter la fuite entre entraînement et test |
| Découpage | 70 / 15 / 15 stratifié, perte pondérée | Classes déséquilibrées |
| Augmentation | Recadrage, miroir horizontal, rotation, zoom, luminosité, contraste, saturation | Chaque transformation simule un vrai scan au téléphone |
| Modèles | Transfert en deux phases (tête seule, puis 30 % des couches hautes) | Ne pas détruire les poids ImageNet |
| Hyperparamètres | Optuna (TPE + élagage médian) | Recherche efficace à budget GPU limité |
| Évaluation | F1 macro, top-3, AUC, IC bootstrap, test de McNemar | Mesurer aussi l'incertitude des résultats |
| Explicabilité | Grad-CAM, erreurs les plus confiantes | Vérifier que le modèle regarde la plante |
| Robustesse | 5 dégradations × 5 sévérités | Conditions réelles d'un scan |
| Calibration | Température + seuils choisis sur la validation | Une confiance fiable pour piloter le jeu |
| Repli hiérarchique | Probabilité d'une famille = somme de ses espèces (cellule 5.5b) | Une hésitation entre espèces voisines donne quand même une réponse juste |
| Embarqué | TensorFlow Lite, version quantifiée | Latence et taille sur mobile |

## Limites

- Images d'entraînement et de test collectées sur le Web, pas des images filmées en mode AR.
- Le mode AR est une superposition 2D accrochée au viseur : pas de détection d'objet ni de suivi 3D de la plante (piste : un détecteur type SSD-MobileNet, ou ARCore / WebXR).
- Étiquettes non validées par des botanistes.
- Hyperparamètres cherchés sur une seule architecture, une seule graine d'entraînement.
- Latence mesurée sur un CPU de serveur, pas sur un téléphone (l'application web affiche la sienne en direct).
- Les informations de toxicité des fiches sont indicatives et ne remplacent pas un avis vétérinaire.

## Données et licence

Le dataset *House Plant Species* (Kaggle) est distribué sous licence **non commerciale** : ce dépôt ne le redistribue pas, et le modèle entraîné ne doit pas être utilisé à des fins commerciales. Le code de ce dépôt est sous licence MIT.

## Références principales

Sandler et al., *MobileNetV2*, CVPR 2018 · He et al., *Identity Mappings in Deep Residual Networks*, ECCV 2016 · Tan & Le, *EfficientNet*, ICML 2019 · Selvaraju et al., *Grad-CAM*, ICCV 2017 · Guo et al., *On Calibration of Modern Neural Networks*, ICML 2017 · Hendrycks & Dietterich, *Benchmarking Neural Network Robustness*, ICLR 2019 · Akiba et al., *Optuna*, KDD 2019.
