// HerbaQuest — soutenance (pptxgenjs)
const pptxgen = require("pptxgenjs");
const path = require("path");
const fs = require("fs");
const { applyTheme } = require(process.env.PPTX_SKILL + "/scripts/apply_theme.js");

const ROOT = process.argv[2];
const OUT = process.argv[3];
const FIG = (f) => path.join(ROOT, "figures", f);
const DOC = (f) => path.join(ROOT, "docs", f);

const THEME = {
  name: "HerbaQuest",
  headFontFace: "Cambria",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "14241C", lt1: "FFFFFF", dk2: "0B241B", lt2: "EEF4EF",
    accent1: "1FA35D", accent2: "E0A100", accent3: "2A78D6", accent4: "7B61FF", accent5: "C0392B", accent6: "8C8C86",
    hlink: "1FA35D", folHlink: "7B61FF",
  },
};
const HEX = THEME.colors;

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13.33 x 7.5
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
pres.title = "HerbaQuest — soutenance";
pres.author = "Ibtissam Draoui, Aya Laazizi, Majda Bakhari";
const C = pres.SchemeColor;
const W = 13.333, H = 7.5;

// ---------------------------------------------------------------- layouts
pres.defineSlideMaster({
  title: "TITRE",
  background: { color: HEX.dk2 },
  objects: [],
});
pres.defineSlideMaster({
  title: "SECTION",
  background: { color: HEX.dk2 },
  objects: [
    { placeholder: { options: { name: "kicker", type: "body", x: 0.8, y: 2.35, w: 8, h: 0.5, fontSize: 16, bold: true, color: C.accent2, charSpacing: 3 }, text: "" } },
    { placeholder: { options: { name: "title", type: "title", x: 0.8, y: 2.85, w: 11.5, h: 1.3, fontSize: 44, bold: true, color: C.background1, fontFace: THEME.headFontFace, align: "left" }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", x: 0.8, y: 4.15, w: 9.5, h: 1.0, fontSize: 18, color: C.background2 }, text: "" } },
  ],
  slideNumber: { x: 12.4, y: 6.95, w: 0.6, h: 0.3, fontSize: 10, color: C.accent6, align: "right" },
});
pres.defineSlideMaster({
  title: "CONTENU",
  background: { color: HEX.lt1 },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.35, w: 12.1, h: 0.85, fontSize: 32, bold: true, color: C.text2, fontFace: THEME.headFontFace, valign: "middle", align: "left" }, text: "" } },
    { text: { text: "HerbaQuest · Deep Learning 2026/2027 · ENS de Fès", options: { x: 0.6, y: 6.95, w: 7, h: 0.3, fontSize: 10, color: C.accent6 } } },
  ],
  slideNumber: { x: 12.1, y: 6.95, w: 0.6, h: 0.3, fontSize: 10, color: C.accent6, align: "right" },
});

// ---------------------------------------------------------------- helpers
const sizeOf = (f) => {        // largeur/hauteur d'une image (PNG/JPEG)
  const b = fs.readFileSync(f);
  if (b[0] === 0x89) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  let i = 2;
  while (i < b.length) {
    const m = b[i + 1], len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xc3) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  throw new Error("taille inconnue " + f);
};
function image(slide, file, x, y, w, h, opts = {}) {   // contain dans la boîte, centré
  const s = sizeOf(file), r = s.w / s.h;
  let iw = w, ih = w / r;
  if (ih > h) { ih = h; iw = h * r; }
  slide.addImage({ path: file, x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih, objectName: opts.name || path.basename(file),
                   altText: opts.alt || path.basename(file), rounding: false });
  return { x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih };
}
function card(slide, x, y, w, h, fill = C.background2, name = "carte") {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.12, fill: { color: fill }, line: { type: "none" }, objectName: name });
}
function iconDot(slide, x, y, emoji, fill) {
  slide.addShape(pres.shapes.OVAL, { x, y, w: 0.62, h: 0.62, fill: { color: fill }, line: { type: "none" }, objectName: "pastille" });
  slide.addText(emoji, { x, y, w: 0.62, h: 0.62, align: "center", valign: "middle", fontSize: 18, margin: 0, isTextBox: true });
}
function stat(slide, x, y, w, big, label, color = C.accent1, dark = false) {
  slide.addText(big, { x, y, w, h: 0.9, fontSize: 44, bold: true, color, fontFace: THEME.headFontFace, margin: 0, isTextBox: true });
  slide.addText(label, { x, y: y + 0.9, w, h: 0.6, fontSize: 14, color: dark ? C.background2 : C.text1, margin: 0, valign: "top", isTextBox: true });
}
function text(slide, t, x, y, w, h, o = {}) {
  slide.addText(t, { x, y, w, h, fontSize: 16, color: C.text1, valign: "top", margin: 0, isTextBox: true, paraSpaceAfter: 6, ...o });
}
const bullets = (items, o = {}) => items.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < items.length - 1, ...o } }));
function content(title, section) {
  const s = pres.addSlide({ masterName: "CONTENU", sectionTitle: section });
  s.addText(title, { placeholder: "title" });
  return s;
}
function section(kicker, title, body, sec) {
  pres.addSection({ title: sec });
  const s = pres.addSlide({ masterName: "SECTION", sectionTitle: sec });
  s.addText(kicker, { placeholder: "kicker" });
  s.addText(title, { placeholder: "title" });
  if (body) s.addText(body, { placeholder: "body" });
  return s;
}

// =================================================================== 1. Titre
pres.addSection({ title: "Introduction" });
let s = pres.addSlide({ masterName: "TITRE", sectionTitle: "Introduction" });
image(s, DOC("webapp_ar.jpg"), 6.35, 0.75, 6.55, 4.6, { alt: "Application HerbaQuest AR : une Monstera reconnue dans le viseur" });
s.addText("PROJET 4 · RÉALITÉ AUGMENTÉE ÉDUCATIVE", { x: 0.7, y: 1.2, w: 5.6, h: 0.4, fontSize: 14, bold: true, color: C.accent2, charSpacing: 2, margin: 0, isTextBox: true });
s.addText("HerbaQuest", { x: 0.7, y: 1.65, w: 5.6, h: 1.2, fontSize: 60, bold: true, color: C.background1, fontFace: THEME.headFontFace, margin: 0, isTextBox: true });
s.addText("Reconnaître 47 plantes par transfert d'apprentissage, et transformer la confiance du modèle en jeu", {
  x: 0.7, y: 2.95, w: 5.4, h: 1.2, fontSize: 20, color: C.background2, margin: 0, isTextBox: true });
s.addText([
  { text: "Ibtissam Draoui · Aya Laazizi · Majda Bakhari", options: { bold: true, breakLine: true } },
  { text: "Master IADAIG · ENS de Fès · Université Sidi Mohamed Ben Abdellah", options: { breakLine: true } },
  { text: "Module Deep Learning 2026/2027" },
], { x: 0.7, y: 5.55, w: 8, h: 1.1, fontSize: 14, color: C.background2, margin: 0, isTextBox: true });
s.addNotes("Bonjour. Nous présentons HerbaQuest, notre projet 4 : une application qui reconnaît des plantes et affiche des informations pédagogiques en réalité augmentée. L'image montre l'application réelle : le modèle tourne dans le navigateur et reconnaît une Monstera à 98 %. Plan : le problème, les données, le prétraitement, les modèles, l'évaluation, puis le passage au jeu et à la démo AR.");

// =================================================================== 2. Problème
s = content("Le défi : un modèle fiable pour une AR éducative", "Introduction");
const probs = [
  ["🌿", "Reconnaître", "47 espèces de plantes d'intérieur, sur des photos prises au téléphone : lumière, flou, angle.", C.accent1],
  ["🎯", "Savoir douter", "Une étiquette fausse affichée avec assurance enseigne une erreur. La confiance doit être fiable.", C.accent2],
  ["📱", "Tenir sur un téléphone", "Quelques dizaines de millisecondes par image, un modèle de quelques Mo, hors ligne.", C.accent3],
];
probs.forEach(([e, t, d, col], i) => {
  const x = 0.6 + i * 4.1;
  card(s, x, 1.6, 3.8, 3.4, C.background2, "carte-" + i);
  iconDot(s, x + 0.35, 1.95, e, col);
  text(s, t, x + 0.35, 2.8, 3.2, 0.5, { fontSize: 20, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  text(s, d, x + 0.35, 3.35, 3.15, 1.5, { fontSize: 15 });
});
text(s, "Question : quel réseau offre le meilleur compromis précision / robustesse / latence, et comment exploiter sa confiance dans l'expérience éducative ?",
  0.6, 5.45, 12.1, 0.9, { fontSize: 17, italic: true, color: C.text2 });
s.addNotes("Une application de réalité augmentée éducative pose trois exigences : reconnaître correctement, savoir quand le modèle n'est pas sûr, et tourner sur un téléphone. Notre question de recherche combine ces trois axes.");

// =================================================================== 3. Idée
s = content("Notre réponse en trois idées", "Introduction");
const ideas = [
  ["1", "Un classifieur comparé", "4 architectures : CNN de zéro, MobileNetV2, ResNet50V2, EfficientNetB0. Comparées sur la précision, la robustesse et la latence."],
  ["2", "Une confiance calibrée", "Mise à l'échelle en température : quand le modèle dit 80 %, il a raison environ 8 fois sur 10."],
  ["3", "Un jeu qui apprend", "La confiance pilote le jeu : carte débloquée, quiz d'observation, ou « rescanne ». En direct, en réalité augmentée."],
];
ideas.forEach(([n, t, d], i) => {
  const y = 1.55 + i * 1.65;
  s.addShape(pres.shapes.OVAL, { x: 0.7, y, w: 0.9, h: 0.9, fill: { color: C.accent1 }, line: { type: "none" }, objectName: "numero-" + n });
  s.addText(n, { x: 0.7, y, w: 0.9, h: 0.9, align: "center", valign: "middle", fontSize: 28, bold: true, color: C.background1, fontFace: THEME.headFontFace, margin: 0, isTextBox: true });
  text(s, t, 1.9, y - 0.02, 5, 0.5, { fontSize: 21, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  text(s, d, 1.9, y + 0.48, 5.2, 1.0, { fontSize: 15 });
});
image(s, DOC("webapp_card.jpg"), 7.4, 1.5, 5.4, 4.9, { alt: "Carte débloquée dans l'application" });
s.addNotes("Trois idées structurent le projet. D'abord une vraie comparaison de modèles. Ensuite une confiance calibrée, pour qu'un pourcentage affiché ait un sens. Enfin, cette confiance décide de la mécanique de jeu. À droite, la carte qu'obtient l'élève, avec sa propre photo de la plante.");

// =================================================================== 4. Données
section("SECTION 1", "Données et exploration", "House Plant Species (Kaggle) : 14 784 images, 47 classes", "Données");
s = content("Un jeu de données Web, déséquilibré et bruité", "Données");
image(s, FIG("fig_class_distribution.png"), 0.6, 1.35, 5.4, 5.45, { alt: "Distribution des classes" });
stat(s, 6.6, 1.5, 3, "14 784", "images collectées sur le Web");
stat(s, 9.7, 1.5, 3, "47", "espèces de plantes d'intérieur");
stat(s, 6.6, 3.2, 3, "× 8,3", "écart entre la classe la plus et la moins fournie", C.accent2);
stat(s, 9.7, 3.2, 3, "57,7 %", "kNN sur des descripteurs ImageNet : les classes sont séparables", C.accent3);
text(s, bullets(["Licence non commerciale : le jeu n'est pas redistribué", "Images de tailles et de qualités très variables : à mesurer avant d'entraîner"]),
  6.6, 5.2, 6.1, 1.3, { fontSize: 15 });
s.addNotes("Le dataset House Plant Species compte 14 784 images en 47 classes. Il est déséquilibré, avec un facteur 8,3 entre classes. Un kNN sur des descripteurs ImageNet atteint déjà 57,7 % : les classes sont séparables, ce qui justifie le transfert d'apprentissage.");

s = content("L'audit de l'EDA : mesurer chaque image avant d'entraîner", "Données");
const audit = [
  ["📐", "Dimensions et formats", "Tailles très variables : redimensionnement + recadrage central 224 px"],
  ["💡", "Luminosité, contraste, netteté", "Photos sombres ou floues : l'augmentation simulera ces conditions"],
  ["🧬", "Empreintes MD5 et dHash", "9 doublons, 0 conflit d'étiquette : retirés avant le découpage"],
  ["🔍", "Séparabilité (t-SNE, kNN)", "Classes proches (Aracées, Marantacées) : on s'attend à des confusions"],
];
audit.forEach(([e, t, d], i) => {
  const x = 0.6 + (i % 2) * 6.15, y = 1.55 + Math.floor(i / 2) * 2.45;
  card(s, x, y, 5.95, 2.2, C.background2, "audit-" + i);
  iconDot(s, x + 0.3, y + 0.3, e, C.accent1);
  text(s, t, x + 1.15, y + 0.33, 4.6, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  text(s, d, x + 1.15, y + 0.9, 4.55, 1.2, { fontSize: 15 });
});
s.addNotes("L'EDA ne se limite pas aux comptages : chaque image est auditée. Dimensions, photométrie, empreintes de doublons, et séparabilité. Chaque constat débouche sur une décision de prétraitement.");

// =================================================================== 5. Prétraitement
section("SECTION 2", "Prétraitement", "Nettoyer avant de découper, augmenter comme un vrai scan", "Prétraitement");
s = content("Du jeu brut au pipeline d'entraînement", "Prétraitement");
const steps = [["Nettoyage", "13 images retirées\n(9 doublons, 4 trop petites)"], ["Découpage", "70 / 15 / 15 stratifié\n10 339 · 2 216 · 2 216"],
  ["Poids de classes", "perte pondérée\ncontre le déséquilibre"], ["Augmentation", "recadrage, miroir, rotation,\nzoom, lumière, couleur"]];
steps.forEach(([t, d], i) => {
  const x = 0.6 + i * 3.1;
  card(s, x, 1.7, 2.75, 2.3, i === 0 ? C.accent1 : C.background2, "etape-" + i);
  text(s, `0${i + 1}`, x + 0.25, 1.85, 1, 0.5, { fontSize: 16, bold: true, color: i === 0 ? C.background1 : C.accent1 });
  text(s, t, x + 0.25, 2.3, 2.3, 0.5, { fontSize: 20, bold: true, color: i === 0 ? C.background1 : C.text2, fontFace: THEME.headFontFace });
  text(s, d, x + 0.25, 2.85, 2.35, 1.1, { fontSize: 14, color: i === 0 ? C.background1 : C.text1 });
  if (i < 3) s.addText("→", { x: x + 2.75, y: 2.5, w: 0.35, h: 0.6, fontSize: 24, color: C.accent6, align: "center", margin: 0, isTextBox: true });
});
card(s, 0.6, 4.4, 12.1, 2.1, C.background2, "principe");
iconDot(s, 0.9, 4.7, "🛡️", C.accent2);
text(s, "Le point clé : retirer les doublons AVANT le découpage", 1.75, 4.68, 10.6, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, "Sinon, une même photo peut se retrouver dans l'entraînement et dans le test : le score mesure la mémoire du modèle, pas sa capacité à généraliser. Chaque augmentation simule une vraie condition de scan au téléphone.",
  1.75, 5.2, 10.7, 1.2, { fontSize: 15 });
s.addNotes("Le prétraitement suit l'EDA. Point méthodologique important : les doublons sont retirés avant le découpage, pour éviter toute fuite entre entraînement et test. Le découpage est stratifié, la perte pondérée, et l'augmentation reproduit les conditions réelles d'un scan.");

// =================================================================== 6. Modèles
section("SECTION 3", "Modélisation", "Quatre architectures, un même protocole", "Modèles");
s = content("Quatre architectures, du plus simple au plus efficace", "Modèles");
const rows = [
  [{ text: "Modèle", options: { bold: true, color: C.background1, fill: { color: C.text2 } } }, { text: "Paramètres", options: { bold: true, color: C.background1, fill: { color: C.text2 } } },
   { text: "Idée clé", options: { bold: true, color: C.background1, fill: { color: C.text2 } } }, { text: "Rôle", options: { bold: true, color: C.background1, fill: { color: C.text2 } } }],
  ["CNN de zéro", "2,4 M", "Convolutions empilées, sans pré-entraînement", "Référence : que vaut le transfert ?"],
  ["MobileNetV2", "2,6 M", "Convolutions séparables, blocs inversés", "Le plus rapide sur mobile"],
  ["ResNet50V2", "24,1 M", "Connexions résiduelles, profondeur", "Le gros modèle classique"],
  [{ text: "EfficientNetB0", options: { bold: true, color: C.accent1 } }, "4,4 M", "Mise à l'échelle composée (profondeur, largeur, résolution)", { text: "Retenu", options: { bold: true, color: C.accent1 } }],
];
s.addTable(rows, { x: 0.6, y: 1.5, w: 12.1, colW: [2.4, 1.6, 4.8, 3.3], fontSize: 15, color: C.text1, border: { type: "solid", pt: 0.75, color: "D7E2D9" },
  rowH: 0.62, valign: "middle", margin: 0.1, fontFace: THEME.bodyFontFace, objectName: "tableau-modeles" });
card(s, 0.6, 5.0, 12.1, 1.5, C.background2, "transfert");
iconDot(s, 0.9, 5.42, "🔁", C.accent1);
text(s, "Transfert en deux phases", 1.75, 5.2, 4, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, "1) tête seule, base ImageNet gelée ; 2) dégel des 30 % de couches hautes, avec un taux d'apprentissage faible, pour ne pas détruire les poids pré-entraînés.",
  1.75, 5.7, 10.7, 0.8, { fontSize: 15 });
s.addNotes("Nous comparons quatre architectures avec le même protocole. Le CNN de zéro sert de référence pour mesurer l'apport du transfert. Les trois autres sont pré-entraînées sur ImageNet et affinées en deux phases.");

s = content("Hyperparamètres : Optuna plutôt qu'une grille", "Modèles");
stat(s, 0.7, 1.5, 2.9, "1,7·10⁻³", "taux d'apprentissage");
stat(s, 3.7, 1.5, 2.9, "0,18", "dropout");
stat(s, 6.7, 1.5, 2.9, "256", "neurones de la couche dense");
stat(s, 9.7, 1.5, 2.9, "0,08", "lissage des étiquettes");
card(s, 0.6, 3.45, 5.9, 3.05, C.background2, "optuna");
text(s, "Recherche bayésienne (TPE)", 0.95, 3.7, 5.3, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, bullets(["Échantillonne les zones prometteuses", "Élagage médian : arrête tôt les essais faibles", "Adapté à un budget GPU limité (Kaggle T4)"]), 0.95, 4.25, 5.3, 2.1, { fontSize: 15 });
card(s, 6.8, 3.45, 5.9, 3.05, C.background2, "ablation");
text(s, "Ablation : l'augmentation aide-t-elle ?", 7.15, 3.7, 5.3, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, [
  { text: "Sans : 79,7 % en validation, mais 7,1 points d'écart avec l'entraînement (le modèle apprend par cœur)", options: { bullet: true, breakLine: true } },
  { text: "Avec : 77,6 %, écart de 0,9 point seulement", options: { bullet: true, breakLine: true } },
  { text: "Sous dégradations, perte relative de 16,5 % au lieu de 21,0 % : l'augmentation régularise", options: { bullet: true } },
], 7.15, 4.25, 5.3, 2.1, { fontSize: 15 });
s.addNotes("Les hyperparamètres sont choisis par Optuna. L'ablation est nuancée : sans augmentation, la validation est un peu plus haute, mais l'écart avec l'entraînement passe à 7,1 points, signe de surapprentissage ; avec augmentation, le modèle perd moins sous dégradations. Nous le rapportons tel quel.");

// =================================================================== 7. Évaluation
section("SECTION 4", "Évaluation et interprétation", "2 216 images de test, jamais vues pendant l'entraînement", "Évaluation");
s = content("EfficientNetB0 : la meilleure précision, et robuste", "Évaluation");
s.addChart(pres.charts.BAR, [
  { name: "Accuracy (test)", labels: ["EfficientNetB0", "ResNet50V2", "MobileNetV2", "CNN de zéro"], values: [89.3, 88.0, 84.7, 69.8] },
  { name: "Accuracy dégradée (25 conditions)", labels: ["EfficientNetB0", "ResNet50V2", "MobileNetV2", "CNN de zéro"], values: [79.1, 78.4, 69.3, 51.3] },
], { x: 0.6, y: 1.4, w: 7.6, h: 5.2, barDir: "col", barGapWidthPct: 60, chartColors: [HEX.accent1, HEX.accent2],
     showValue: true, dataLabelPosition: "outEnd", dataLabelFontSize: 12, dataLabelFormatCode: "0.0", dataLabelColor: HEX.dk1, dataLabelFontFace: "+mn-lt",
     valAxisMinVal: 0, valAxisMaxVal: 100, valAxisLabelFontSize: 12, catAxisLabelFontSize: 13, valAxisLabelColor: "5B6B61", catAxisLabelColor: HEX.dk1,
     valAxisLabelFontFace: "+mn-lt", catAxisLabelFontFace: "+mn-lt", valGridLine: { color: "E3EAE4", size: 0.75 }, catGridLine: { style: "none" },
     showLegend: true, legendPos: "b", legendFontSize: 13, legendFontFace: "+mn-lt", showTitle: true, title: "Accuracy en %", titleFontSize: 14, titleColor: HEX.dk1, titleFontFace: "+mn-lt" });
stat(s, 8.7, 1.5, 4, "88,5 %", "F1 macro (EfficientNetB0)");
stat(s, 8.7, 3.0, 4, "96,8 %", "la bonne espèce est dans le top-3");
stat(s, 8.7, 4.5, 4, "0,997", "AUC macro", C.accent3);
text(s, "IC bootstrap 95 % : [88,0 ; 90,6]", 8.7, 6.05, 4, 0.4, { fontSize: 14, color: "5B6B61" });
s.addNotes("Sur le test, EfficientNetB0 obtient 89,3 % d'accuracy, 88,5 % de F1 macro et 96,8 % en top-3. En jaune, la précision moyenne sous 25 dégradations : il reste le meilleur, à 79,1 %. Le CNN de zéro plafonne à 70 % : le transfert d'apprentissage fait la différence.");

s = content("Écart non significatif, mais 4,6× plus rapide", "Évaluation");
image(s, FIG("fig_tradeoff.png"), 0.6, 1.35, 7.1, 5.3, { alt: "Compromis précision / latence" });
card(s, 8.1, 1.5, 4.6, 2.2, C.background2, "mcnemar");
text(s, "Test de McNemar", 8.4, 1.7, 4, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, "EfficientNetB0 contre ResNet50V2 : p = 0,075. Pas de différence significative au seuil de 5 %.", 8.4, 2.2, 4.1, 1.4, { fontSize: 15 });
stat(s, 8.4, 3.95, 4.3, "× 4,6", "plus rapide : 19,7 ms contre 89,9 ms");
stat(s, 8.4, 5.3, 4.3, "× 5,5", "plus léger : 17,4 Mo contre 96,2 Mo", C.accent2);
s.addNotes("À précision statistiquement équivalente, le test de McNemar donne p = 0,075, EfficientNetB0 est 4,6 fois plus rapide et 5,5 fois plus léger. Pour une application mobile, le choix est clair.");

s = content("Où se trompe-t-il ? Des confusions qui ont un sens", "Évaluation");
image(s, FIG("fig_confusion.png"), 0.6, 1.3, 6.2, 5.5, { alt: "Matrice de confusion" });
card(s, 7.2, 1.5, 5.5, 4.9, C.background2, "lecture");
text(s, "Lecture de la matrice", 7.55, 1.75, 4.9, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, bullets([
  "Diagonale nette : la plupart des espèces sont bien reconnues",
  "Les erreurs restent entre proches : dragonnier et yucca (Asparagacées), maranta, cténanthe et calathéa (Marantacées), kalanchoé et arbre de jade (Crassulacées)",
  "Ce sont les erreurs d'un débutant : elles justifient le quiz et le repli sur la famille",
]), 7.55, 2.35, 4.9, 3.9, { fontSize: 15, paraSpaceAfter: 10 });
s.addNotes("La matrice de confusion montre que les erreurs ne sont pas aléatoires : elles se concentrent entre espèces de la même famille botanique. Cette observation motive notre repli hiérarchique, présenté plus loin.");

s = content("Une confiance enfin fiable : la calibration", "Évaluation");
image(s, FIG("fig_calibration.png"), 0.6, 1.4, 12.1, 4.2, { alt: "Diagramme de fiabilité avant et après calibration" });
stat(s, 0.8, 5.55, 3.4, "1,6 %", "erreur de calibration (ECE), contre 10,3 % avant", C.accent1);
stat(s, 4.4, 5.55, 3.0, "T = 0,67", "température apprise sur la validation", C.accent2);
text(s, "Un seul paramètre, appris sur la validation : la précision ne change pas, mais les pourcentages affichés deviennent honnêtes.", 7.6, 5.6, 5.1, 1.2, { fontSize: 15 });
s.addNotes("Les réseaux modernes sont souvent mal calibrés. La mise à l'échelle en température, un seul paramètre appris sur la validation, fait passer l'erreur de calibration de 10,3 % à 1,6 %. C'est ce qui nous autorise à utiliser la confiance pour piloter le jeu.");

s = content("Le modèle regarde-t-il la plante ? Grad-CAM", "Évaluation");
image(s, FIG("fig_gradcam.png"), 0.6, 1.35, 12.1, 4.4, { alt: "Cartes Grad-CAM" });
text(s, "Les zones chaudes couvrent les feuilles et leur forme, pas le pot ni le fond : le modèle s'appuie sur des indices botaniques. Les erreurs les plus confiantes ont aussi été inspectées une par une.",
  0.6, 5.95, 12.1, 0.9, { fontSize: 16 });
s.addNotes("Grad-CAM montre où le modèle regarde. Les activations se concentrent sur les feuilles, ce qui confirme qu'il apprend des indices botaniques plutôt que le décor.");

s = content("Robustesse : 5 dégradations × 5 niveaux de sévérité", "Évaluation");
image(s, FIG("fig_robustness.png"), 0.6, 1.4, 12.1, 3.2, { alt: "Robustesse aux dégradations" });
stat(s, 0.8, 4.9, 3.6, "79,1 %", "accuracy moyenne dégradée (EfficientNetB0)");
stat(s, 4.7, 4.9, 3.6, "− 11,5 %", "perte relative seulement", C.accent2);
text(s, "Sous-exposition, surexposition, flou, rotation, bruit : les conditions d'un vrai scan. Le CNN de zéro s'effondre à 51,3 %.", 8.6, 4.95, 4.1, 1.6, { fontSize: 15 });
s.addNotes("Nous avons testé 5 dégradations à 5 niveaux, comme dans le benchmark de Hendrycks et Dietterich. EfficientNetB0 garde 79,1 % en moyenne. C'est essentiel pour une application utilisée dans des conditions réelles.");

// =================================================================== 8. Du modèle au jeu
section("SECTION 5", "Du modèle au jeu", "La confiance calibrée devient une mécanique pédagogique", "Jeu");
s = content("Trois zones de confiance, trois moments d'apprentissage", "Jeu");
const zones = [
  [C.accent1, "≥ 0,68", "Carte débloquée", "86,6 % des scans", "95,0 % de ces cartes sont justes"],
  [C.accent2, "0,16 – 0,68", "Quiz d'observation", "13,4 % des scans", "la bonne espèce est dans les 3 choix dans 83,4 % des cas"],
  [C.accent6, "< 0,16", "« Rescanne »", "0,05 % des scans", "1 image sur 2 216 ; prévu pour les vraies photos dégradées"],
];
zones.forEach(([col, thr, t, share, d], i) => {
  const x = 0.6 + i * 4.1;
  card(s, x, 1.55, 3.8, 4.15, C.background2, "zone-" + i);
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: x + 0.3, y: 1.85, w: 1.9, h: 0.5, rectRadius: 0.08, fill: { color: col }, line: { type: "none" }, objectName: "seuil-" + i });
  s.addText(thr, { x: x + 0.3, y: 1.85, w: 1.9, h: 0.5, fontSize: 15, bold: true, color: C.background1, align: "center", valign: "middle", margin: 0, isTextBox: true });
  text(s, t, x + 0.3, 2.65, 3.3, 0.55, { fontSize: 21, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  text(s, share, x + 0.3, 3.3, 3.3, 0.6, { fontSize: 26, bold: true, color: col, fontFace: THEME.headFontFace });
  text(s, d, x + 0.3, 4.0, 3.3, 1.4, { fontSize: 15 });
});
text(s, "Seuils choisis sur la validation (95 % de cartes justes visé), puis mesurés sur le test. L'erreur du modèle devient une question pour l'élève.", 0.6, 5.95, 12.1, 0.8, { fontSize: 16, italic: true, color: C.text2 });
s.addNotes("La confiance calibrée décide de ce qui se passe. Au-dessus de 0,68 : la carte est débloquée, et 95 % de ces cartes sont justes. Entre les deux seuils : un quiz d'observation entre trois espèces, qui contient la bonne dans 83 % des cas. L'incertitude du modèle devient un moment d'apprentissage.");

s = content("Nouveau : le repli sur la famille botanique", "Jeu");
card(s, 0.6, 1.5, 6.1, 4.95, C.background2, "idee-famille");
text(s, "Quand l'espèce hésite, la famille est souvent sûre", 0.95, 1.75, 5.5, 0.9, { fontSize: 20, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, [
  { text: "P(famille) = somme des probabilités de ses espèces", options: { bold: true, breakLine: true } },
  { text: " ", options: { breakLine: true } },
  { text: "Monstera 0,50 + Pothos 0,40 → Aracées 0,92", options: { bullet: true, breakLine: true } },
  { text: "L'application affiche : « Famille sûre : Aracées. Mais quelle espèce ? »", options: { bullet: true, breakLine: true } },
  { text: "Comme l'échelle taxonomique de Seek (iNaturalist)", options: { bullet: true } },
], 0.95, 2.7, 5.5, 3.6, { fontSize: 15, paraSpaceAfter: 6 });
stat(s, 7.2, 1.55, 2.6, "8", "Aracées parmi les 47 classes");
stat(s, 10.0, 1.55, 2.6, "8", "Asparagacées", C.accent2);
stat(s, 7.2, 3.25, 2.6, "4", "Marantacées", C.accent3);
text(s, "Les familles regroupent justement les espèces que la matrice de confusion mélange. L'élève apprend la classification botanique même quand le modèle hésite.",
  7.2, 5.0, 5.5, 1.5, { fontSize: 15 });
s.addNotes("Nouvelle fonctionnalité : le repli hiérarchique. Comme les erreurs restent dans une même famille, on additionne les probabilités des espèces d'une famille. Quand l'espèce est incertaine mais la famille sûre, l'application le dit. L'évaluation chiffrée de ce repli est intégrée au notebook.");

// =================================================================== 9. Démo
section("SECTION 6", "Démo : la réalité augmentée", "Le modèle tourne dans le téléphone, en direct", "Démo");
s = content("HerbaQuest AR : le modèle tourne dans le navigateur", "Démo");
image(s, DOC("webapp_ar.jpg"), 0.6, 1.35, 8.0, 3.6, { alt: "Viseur AR en direct" });
const feats = [["📷", "Caméra en direct", "viseur vert, ambre ou gris selon la confiance"], ["🧠", "LiteRT.js", "WebGPU ou WebAssembly : 40 à 200\u00a0ms par image sur CPU"],
  ["🔒", "Sur l'appareil", "aucune image ne quitte le téléphone"], ["🃏", "Herbier", "cartes avec la photo de l'élève, XP, quiz"]];
feats.forEach(([e, t, d], i) => {
  const y = 1.4 + i * 1.33;
  iconDot(s, 8.95, y, e, C.accent1);
  text(s, t, 9.75, y - 0.03, 3, 0.45, { fontSize: 17, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  text(s, d, 9.75, y + 0.42, 3.05, 0.8, { fontSize: 14 });
});
card(s, 0.6, 5.25, 8.0, 1.3, C.background2, "chaine");
text(s, "Même chaîne qu'en Python : viseur → recadrage 224 → modèle → température → moyenne mobile sur 3 images → zone de jeu. Vérifié : mêmes 3 premières espèces dans le même ordre.",
  0.9, 5.4, 7.5, 1.1, { fontSize: 14 });
s.addNotes("Démonstration en direct. L'application web charge le modèle TFLite et l'exécute dans le navigateur avec LiteRT.js. Le viseur change de couleur selon la confiance, l'étiquette s'accroche à la plante. En cas de souci de caméra, le mode démo utilise une photo. Lancer : python app.py --share, puis ouvrir le lien /ar/ sur le téléphone.");

s = content("Débloquer une carte : la récompense pédagogique", "Démo");
image(s, DOC("webapp_card.jpg"), 0.6, 1.35, 7.4, 5.3, { alt: "Révélation d'une carte" });
text(s, bullets([
  "La carte porte la photo prise par l'élève",
  "Rareté selon la fréquence dans le jeu : commune, rare, épique, légendaire",
  "Famille, origine, toxicité pour les chats, indice de reconnaissance, anecdote",
  "Question bonus (famille, toxicité) : +5 XP",
  "Progression sauvegardée sur l'appareil",
]), 8.4, 1.6, 4.3, 4.9, { fontSize: 15, paraSpaceAfter: 10 });
s.addNotes("La capture déclenche la révélation de la carte, avec particules, son et vibration. Chaque carte porte la photo de l'élève et des informations pédagogiques. Une question bonus vérifie ce qui a été appris.");

s = content("Prêt pour le mobile : TensorFlow Lite", "Démo");
stat(s, 0.7, 1.6, 3.6, "17,4 Mo", "modèle TFLite (float32)");
stat(s, 4.6, 1.6, 3.6, "19,7 ms", "par image sur 1 cœur CPU");
stat(s, 8.5, 1.6, 4, "4,9 Mo", "version quantifiée 8 bits, à 86,3 % d'accuracy", C.accent2);
card(s, 0.6, 3.6, 12.1, 2.35, C.background2, "deploiement");
text(s, "Deux interfaces, un seul modèle", 0.95, 3.85, 11, 0.5, { fontSize: 19, bold: true, color: C.text2, fontFace: THEME.headFontFace });
text(s, bullets([
  "Application Gradio (Python) : scanner photo, mode AR en direct, collection",
  "Application web mobile : tout dans le navigateur, servie par le même serveur (lien HTTPS pour la caméra du téléphone)",
  "Quantification 8 bits : taille divisée par 3,5 pour 1,4 point d'accuracy (86,3 % contre 87,7 %, sur 300 images)",
]), 0.95, 4.4, 11.4, 2.0, { fontSize: 15, paraSpaceAfter: 8 });
s.addNotes("Le modèle exporté pèse 17,4 Mo et prend 20 ms par image. La version quantifiée descend à 4,9 Mo pour 86,3 % d'accuracy.");

// =================================================================== 10. Conclusion
section("CONCLUSION", "Limites et perspectives", null, "Conclusion");
s = content("Ce qu'il reste à faire", "Conclusion");
card(s, 0.6, 1.5, 5.95, 4.3, C.background2, "limites");
text(s, "Limites", 0.95, 1.75, 5.3, 0.5, { fontSize: 21, bold: true, color: C.accent5, fontFace: THEME.headFontFace });
text(s, bullets([
  "Images du Web, pas de vrais scans en AR",
  "Étiquettes non validées par des botanistes",
  "Une seule graine d'entraînement, Optuna sur une seule architecture",
  "Latence mesurée sur CPU de serveur",
  "AR 2D accrochée au viseur, sans détection d'objet",
]), 0.95, 2.35, 5.35, 3.3, { fontSize: 16, paraSpaceAfter: 10 });
card(s, 6.75, 1.5, 5.95, 4.3, C.background2, "perspectives");
text(s, "Perspectives", 7.1, 1.75, 5.3, 0.5, { fontSize: 21, bold: true, color: C.accent1, fontFace: THEME.headFontFace });
text(s, bullets([
  "Collecter de vrais scans avec l'application",
  "Détecteur d'objets (SSD-MobileNet) pour plusieurs plantes à la fois",
  "Rejet des plantes hors des 47 espèces",
  "Ancrage 3D avec WebXR ou ARCore",
  "Étude avec des élèves : apprennent-ils vraiment ?",
]), 7.1, 2.35, 5.35, 3.3, { fontSize: 16, paraSpaceAfter: 10 });
s.addNotes("Nous sommes lucides sur les limites : données du Web, une seule graine, AR en 2D. Les perspectives : collecter de vrais scans, détecter plusieurs plantes, rejeter les espèces inconnues, et mesurer l'apprentissage réel avec des élèves.");

s = pres.addSlide({ masterName: "TITRE", sectionTitle: "Conclusion" });
s.addText("En résumé", { x: 0.7, y: 0.7, w: 8, h: 0.6, fontSize: 18, bold: true, color: C.accent2, margin: 0, isTextBox: true });
const recap = [["89,3 %", "d'accuracy, 96,8 % en top-3"], ["1,6 %", "d'erreur de calibration"], ["20 ms", "par image, 17 Mo"], ["47", "cartes à collectionner en AR"]];
recap.forEach(([b, l], i) => {
  const x = 0.7 + i * 3.1;
  s.addText(b, { x, y: 1.5, w: 2.9, h: 1.0, fontSize: 44, bold: true, color: i === 3 ? C.accent2 : C.accent1, fontFace: THEME.headFontFace, margin: 0, isTextBox: true });
  s.addText(l, { x, y: 2.5, w: 2.8, h: 0.7, fontSize: 15, color: C.background2, margin: 0, valign: "top", isTextBox: true });
});
s.addText("Un modèle fiable, une confiance honnête, un jeu qui en fait un outil d'apprentissage.", { x: 0.7, y: 3.8, w: 11.9, h: 1.0, fontSize: 26, color: C.background1, fontFace: THEME.headFontFace, margin: 0, isTextBox: true });
s.addText("Merci ! Questions ?", { x: 0.7, y: 5.2, w: 8, h: 0.9, fontSize: 40, bold: true, color: C.accent2, fontFace: THEME.headFontFace, margin: 0, isTextBox: true });
s.addText("Ibtissam Draoui · Aya Laazizi · Majda Bakhari — Master IADAIG, ENS de Fès", { x: 0.7, y: 6.3, w: 11, h: 0.4, fontSize: 13, color: C.background2, margin: 0, isTextBox: true });
s.addNotes("En résumé : un modèle précis et robuste, une confiance calibrée, et un jeu en réalité augmentée qui transforme l'incertitude en apprentissage. Merci, nous répondons à vos questions.");

(async () => {
  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("écrit :", OUT);
})();
