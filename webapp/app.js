/*
 * HerbaQuest AR — application web : le modèle tourne dans le navigateur (LiteRT.js, WebGPU ou WASM).
 *
 * Même chaîne que l'application Python (app/app.py et app/ar.py) :
 *   viseur -> recadrage central 224/256 -> modèle -> température -> moyenne mobile -> zones de jeu,
 *   avec le repli hiérarchique sur la famille botanique.
 */
import { loadLiteRt, loadAndCompile, Tensor, isWebGPUSupported }
  from "https://cdn.jsdelivr.net/npm/@litertjs/core@2.6.0/+esm";

const LITERT_WASM = "https://cdn.jsdelivr.net/npm/@litertjs/core@2.6.0/wasm/";
const EMA_ALPHA = 0.35, STABLE_FRAMES = 3, IMG = 224, RESIZE = 256;
const RARITY_COLOR = { "Commune": "#8c8c86", "Rare": "#2a78d6", "Épique": "#7b61ff", "Légendaire": "#e0a100" };
const RARITY_SLUG = { "Commune": "common", "Rare": "rare", "Épique": "epic", "Légendaire": "legendary" };
const RARITY_ORDER = ["Légendaire", "Épique", "Rare", "Commune"];
const QUIZ_XP = 5, OBSERVATION_XP = 5, SAVE_KEY = "herbaquest-v1";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const HQ = (window.HQ = { ready: false, frames: 0 });   // exposé pour le débogage et les tests

let meta, cards, classes, model, accel;
let track = { ema: null, top: null, streak: 0 };
let source = null;          // élément affiché : <video> ou <img>
let stream = null, modalOpen = false, lastZone = null;
let state = loadState();

// ------------------------------------------------------------------------------------------------
// Données et logique (identiques à app.py)
// ------------------------------------------------------------------------------------------------
const normalize = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function findCard(label) {
  const name = normalize(label);
  let best = null, bestLen = 0;
  for (const c of cards) for (const k of c.match) if (name.includes(k) && k.length > bestLen) { best = c; bestLen = k.length; }
  return best || { nom: label.split("(")[0].trim(), scientifique: "—", famille: "—", origine: "—", toxique_chat: null,
                   toxicite: "Information non renseignée.", indice: "Observe la forme des feuilles.", fait: "" };
}

function calibrate(probs, T) {
  const logits = Array.from(probs, (p) => Math.log(Math.min(Math.max(p, 1e-12), 1)) / T);
  const m = Math.max(...logits), e = logits.map((x) => Math.exp(x - m)), s = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / s);
}

function updateTrack(probs) {
  let ema = track.ema ? probs.map((p, i) => EMA_ALPHA * p + (1 - EMA_ALPHA) * track.ema[i]) : probs.slice();
  const s = ema.reduce((a, b) => a + b, 0); ema = ema.map((x) => x / s);
  const top = ema.indexOf(Math.max(...ema));
  track = { ema, top, streak: top === track.top ? track.streak + 1 : 1 };
}

function trackZone() {
  if (!track.ema) return { zone: "rescan", top: [], conf: 0 };
  const top = [...track.ema.keys()].sort((a, b) => track.ema[b] - track.ema[a]).slice(0, 3);
  const conf = track.ema[top[0]];
  const zone = conf >= meta.t_high && track.streak >= STABLE_FRAMES ? "carte" : conf >= meta.t_low ? "quiz" : "rescan";
  return { zone, top, conf };
}

function familyOf(probs) {          // repli hiérarchique : somme des probabilités par famille
  const tot = {};
  probs.forEach((p, i) => { const f = findCard(classes[i]).famille; if (f && f !== "—") tot[f] = (tot[f] || 0) + p; });
  const fam = Object.keys(tot).sort((a, b) => tot[b] - tot[a])[0];
  return fam ? { fam, p: tot[fam] } : { fam: null, p: 0 };
}

const level = (xp) => 1 + Math.floor(xp / 100);
const rarityOf = (label) => meta.rarity[label] || "Commune";

function unlock(label, confirmed, photo) {
  const prev = state.cards[label];
  if (prev && (prev.confirmed || !confirmed)) { if (photo && !prev.photo) prev.photo = photo; save(); return 0; }
  let gain = meta.xp[rarityOf(label)] || 10;
  if (prev) gain -= Math.floor(gain / 2); else if (!confirmed) gain = Math.floor(gain / 2);
  state.cards[label] = { confirmed, photo: photo || prev?.photo || null, at: Date.now() };
  addXp(gain);
  return gain;
}

function addXp(n) {
  const before = level(state.xp);
  state.xp += n; save(); renderHud();
  if (level(state.xp) > before) setTimeout(() => toast(`⭐ Niveau ${level(state.xp)} !`), 900);
}

function loadState() {
  try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || { xp: 0, cards: {} }; } catch { return { xp: 0, cards: {} }; }
}
function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); }
  catch {                               // stockage plein : on garde la progression, sans les photos les plus anciennes
    for (const c of Object.values(state.cards)) { c.photo = null; try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); return; } catch {} }
  }
}

// ------------------------------------------------------------------------------------------------
// Modèle
// ------------------------------------------------------------------------------------------------
async function fetchBytes(url, onProgress) {
  const r = await fetch(url, { cache: "no-cache" });   // revalide : jamais un ancien modèle en cache
  if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
  const total = +r.headers.get("content-length") || 0;
  if (!r.body || !total) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader(), out = new Uint8Array(total);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.set(value, got); got += value.length; onProgress(got / total);
  }
  return out;
}

async function infer(pixels) {
  let input = new Tensor(pixels, [1, IMG, IMG, 3]);
  if (accel === "webgpu") input = await input.moveTo("webgpu");
  const outs = await model.run(input);
  input.delete();
  let out = outs[0];
  for (let i = 1; i < outs.length; i++) outs[i].delete();
  if (out.accelerator !== "wasm") out = await out.moveTo("wasm");
  const probs = Array.from(out.toTypedArray());
  out.delete();
  return probs;
}

async function compile(bytes, which) {
  model = await loadAndCompile(bytes, { accelerator: which });
  accel = which;
  const probs = await infer(new Float32Array(IMG * IMG * 3).fill(128));   // essai : sortie valide ?
  const s = probs.reduce((a, b) => a + b, 0);
  if (probs.length !== classes.length || !Number.isFinite(s) || Math.abs(s - 1) > 0.05) throw new Error(`sortie invalide (${which})`);
}

async function boot() {
  const setLoad = (f, txt) => { $("loadBar").style.width = `${Math.round(f * 100)}%`; if (txt) $("loadTxt").textContent = txt; };
  try {
    setLoad(0.02, "Fiches pédagogiques…");
    [meta, { cards }] = await Promise.all([fetch("data/class_meta.json", { cache: "no-cache" }).then((r) => r.json()), fetch("data/plant_cards.json", { cache: "no-cache" }).then((r) => r.json())]);
    classes = meta.classes;
    renderHud();
    setLoad(0.05, "Moteur LiteRT…");
    await loadLiteRt(LITERT_WASM);
    const bytes = await fetchBytes("data/model.tflite", (f) => setLoad(0.05 + 0.8 * f, `Modèle EfficientNetB0 : ${Math.round(f * 100)} %`));
    setLoad(0.9, "Compilation du modèle…");
    const order = params.get("accel") ? [params.get("accel")] : (isWebGPUSupported() ? ["webgpu", "wasm"] : ["wasm"]);
    let lastErr;
    for (const a of order) {
      try { await compile(bytes, a); lastErr = null; break; } catch (e) { lastErr = e; console.warn("HerbaQuest: accélérateur", a, "indisponible :", e); }
    }
    if (lastErr) throw lastErr;
    HQ.accel = accel; HQ.ready = true;
    setLoad(1, `Prêt · calcul ${accel === "webgpu" ? "GPU (WebGPU)" : "CPU (WebAssembly)"}`);
    $("btnStart").disabled = $("btnDemo").disabled = false;
    $("btnStart").textContent = "📷 Lancer le scanner";
    if (params.get("demo")) start(true);
  } catch (e) {
    console.error(e);
    $("loadTxt").textContent = `Erreur : ${e.message}. Vérifie la connexion internet puis recharge la page.`;
    $("btnStart").textContent = "Indisponible";
  }
}

// ------------------------------------------------------------------------------------------------
// Caméra, viseur et capture de l'image
// ------------------------------------------------------------------------------------------------
async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    const v = $("video");
    v.srcObject = stream; await v.play();
    $("still").hidden = $("stillBg").hidden = true; v.hidden = false; source = v;
    setPhotoButton(false);
    return true;
  } catch (e) {
    console.warn("caméra indisponible", e);
    toast(location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1"
      ? "Caméra refusée : mode photo" : "Caméra : lien HTTPS requis");
    return false;
  }
}

function stopCamera() { stream?.getTracks().forEach((t) => t.stop()); stream = null; }

function showStill(url) {
  stopCamera();
  const img = $("still");
  img.onload = () => { $("video").hidden = true; img.hidden = $("stillBg").hidden = false; source = img; resetTrack(); };
  $("stillBg").src = url;
  img.src = url;
  setPhotoButton(true);
}

function setPhotoButton(onStill) {
  const b = $("btnPhoto");
  b.dataset.mode = onStill ? "camera" : "photo";
  b.innerHTML = onStill ? "<span>📷</span><small>Caméra</small>" : "<span>🖼️</span><small>Photo</small>";
}

function resetTrack() { track = { ema: null, top: null, streak: 0 }; }

const isStill = () => source && source.tagName === "IMG";

function layout() {               // place le viseur et renvoie son carré à l'écran
  const vw = innerWidth, vh = innerHeight, wide = vw > vh * 1.2;
  const l = $("label");
  let side, left, top;
  if (wide) {
    side = Math.min(vh * 0.6, 460);
    // photo : viseur au centre de l'image ; caméra : viseur décalé, l'étiquette à droite
    left = isStill() ? (vw - side) / 2 : Math.max(24, vw * 0.42 - side);
    top = (vh - side) / 2;
  } else {
    // en hauteur : barre du haut (~76 px), viseur, étiquette, déclencheur (~120 px) ; le viseur prend la place restante
    const hudH = 76, dockH = 120, gap = 18;
    const room = vh - hudH - dockH - gap - l.offsetHeight - 10;
    side = Math.max(140, Math.min(vw * 0.78, 440, room));
    left = (vw - side) / 2;
    top = hudH + Math.max(0, (room - side) / 2);
  }
  const r = $("reticle");
  Object.assign(r.style, { left: `${left}px`, top: `${top}px`, width: `${side}px`, height: `${side}px` });
  l.classList.toggle("side", wide);
  if (wide) Object.assign(l.style, { left: `${left + side + 26}px`, top: `${top + side / 2 - l.offsetHeight / 2}px` });
  else Object.assign(l.style, { left: `${(vw - l.offsetWidth) / 2}px`, top: `${top + side + 18}px` });
  return { left, top, side };
}

function toSource(box) {          // carré à l'écran -> carré dans l'image source (vidéo : cover ; photo : contain)
  const sw = source.videoWidth || source.naturalWidth, sh = source.videoHeight || source.naturalHeight;
  if (!sw || !sh) return null;
  const scale = (isStill() ? Math.min : Math.max)(innerWidth / sw, innerHeight / sh);
  const ox = (innerWidth - sw * scale) / 2, oy = (innerHeight - sh * scale) / 2;
  return { sx: (box.left - ox) / scale, sy: (box.top - oy) / scale, sSide: box.side / scale, sw, sh };
}

function grab(box) {              // pixels du viseur -> Float32Array 224×224×3 (0–255), comme preprocess()
  const src = toSource(box);
  if (!src) return null;
  const { sx, sy, sSide, sw, sh } = src;
  const inner = sSide * IMG / RESIZE, off = (sSide - inner) / 2;            // recadrage central 224/256
  const ctx = $("work").getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, sx + off, sy + off, inner, inner, 0, 0, IMG, IMG);
  const d = ctx.getImageData(0, 0, IMG, IMG).data, px = new Float32Array(IMG * IMG * 3);
  for (let i = 0, j = 0; i < d.length; i += 4) { px[j++] = d[i]; px[j++] = d[i + 1]; px[j++] = d[i + 2]; }
  HQ.crop = { sx, sy, sSide, sw, sh };
  return px;
}

function snapshot(box) {          // photo de la plante pour la carte (contenu du viseur)
  const { sx, sy, sSide } = toSource(box);
  const c = document.createElement("canvas"); c.width = c.height = 260;
  const ctx = c.getContext("2d"); ctx.fillStyle = "#0b241b"; ctx.fillRect(0, 0, 260, 260);
  ctx.drawImage(source, sx, sy, sSide, sSide, 0, 0, 260, 260);
  return c.toDataURL("image/jpeg", 0.8);
}

// ------------------------------------------------------------------------------------------------
// Boucle temps réel
// ------------------------------------------------------------------------------------------------
async function loop() {
  for (;;) {
    if (!modalOpen && source) {
      const box = layout();
      const px = grab(box);
      if (px) {
        const t0 = performance.now();
        const probs = calibrate(await infer(px), meta.temperature);
        const ms = performance.now() - t0;
        updateTrack(probs);
        HQ.frames++; HQ.ms = ms; HQ.probs = probs; HQ.track = track;
        renderLabel(ms);
      }
    }
    await new Promise((r) => requestAnimationFrame(r));
  }
}

function renderLabel(ms) {
  const { zone, top, conf } = trackZone();
  HQ.zone = zone; HQ.top = top.map((i) => classes[i]); HQ.conf = conf;
  for (const el of [$("reticle"), $("label"), $("shutter")]) el.className = el.className.replace(/zone-\w+/, `zone-${zone}`);
  if (zone !== lastZone && zone === "carte") navigator.vibrate?.(25);
  lastZone = zone;
  $("ringFg").style.strokeDashoffset = 119.4 * (1 - conf);
  $("ringTxt").textContent = `${Math.round(conf * 100)}%`;
  $("hPerf").textContent = `${accel === "webgpu" ? "GPU" : "CPU"} · ${Math.round(ms)} ms`;
  const chips = [];
  if (zone === "rescan") {
    $("lName").textContent = "Cadre une plante"; $("lSci").textContent = "dans le viseur";
    $("lFact").textContent = ""; $("lHint").textContent = "Rapproche-toi et vise les feuilles";
  } else {
    const label = classes[top[0]], c = findCard(label), rar = rarityOf(label);
    $("lName").textContent = c.nom; $("lSci").textContent = c.scientifique;
    if (zone === "carte") {
      chips.push(`<span class="chip rar" style="background:${RARITY_COLOR[rar]}">${rar}</span>`);
      if (c.toxique_chat !== null) chips.push(c.toxique_chat ? `<span class="chip bad">⚠ Toxique (chats)</span>` : `<span class="chip ok">✓ Sans danger (chats)</span>`);
      chips.push(`<span class="chip">${c.famille}</span>`);
      $("lFact").textContent = c.fait;
      $("lHint").textContent = state.cards[label]?.confirmed ? "✓ Déjà dans ton herbier" : "Appuie sur le déclencheur pour la capturer !";
    } else {
      const f = familyOf(track.ema);
      if (f.p >= meta.t_high) chips.push(`<span class="chip ok">🌿 Famille sûre : ${f.fam}</span>`);
      chips.push(`<span class="chip">J'hésite avec ${top.slice(1).map((i) => findCard(classes[i]).nom).join(", ")}</span>`);
      $("lFact").textContent = "";
      $("lHint").textContent = "Rapproche-toi ou change d'angle";
    }
  }
  const html = chips.join("");
  if ($("lChips").innerHTML !== html) $("lChips").innerHTML = html;
}

// ------------------------------------------------------------------------------------------------
// Capture, révélation, quiz
// ------------------------------------------------------------------------------------------------
function capture() {
  if (!source || modalOpen) return;
  const { zone, top, conf } = trackZone();
  const photo = snapshot(layout());
  if (zone === "carte") {
    const label = classes[top[0]];
    reveal(label, unlock(label, true, photo), false);
  } else if (zone === "quiz") {
    observationQuiz(top.map((i) => classes[i]), photo, conf);
  } else {
    toast("Aucune plante reconnue : vise-la dans le viseur");
  }
}

function cardHtml(label) {
  const c = findCard(label), rar = rarityOf(label), own = state.cards[label];
  const tox = c.toxique_chat === null ? "—" : c.toxique_chat ? `<span class="tox">⚠ Toxique</span>` : `<span class="safe">✓ Sans danger</span>`;
  const num = String(classes.indexOf(label) + 1).padStart(2, "0");
  return `<div class="card r-${RARITY_SLUG[rar]}${own && !own.confirmed ? " pending" : ""}" style="--rar:${RARITY_COLOR[rar]}">
    <div class="card-top"><span class="card-rar">${rar}${own && !own.confirmed ? " · à confirmer" : ""}</span><span class="card-num">N° ${num} / ${classes.length}</span></div>
    <div class="card-art">🌿${own?.photo ? `<img src="${own.photo}" alt="">` : ""}</div>
    <div class="card-name">${c.nom}</div><div class="card-sci">${c.scientifique}</div>
    <dl><dt>Famille</dt><dd>${c.famille}</dd><dt>Origine</dt><dd>${c.origine}</dd><dt>Chats</dt><dd>${tox}</dd><dt>Indice</dt><dd>${c.indice}</dd></dl>
    <div class="fact">💡 ${c.fait}</div></div>`;
}

function reveal(label, gain, fromHerbier) {
  modalOpen = true;
  const rar = rarityOf(label), color = RARITY_COLOR[rar];
  const m = $("reveal"); m.hidden = false; m.style.setProperty("--rar", color);
  $("revealTitle").textContent = fromHerbier ? findCard(label).nom
    : gain ? (rar === "Légendaire" ? "✨ Carte LÉGENDAIRE ! ✨" : rar === "Épique" ? "Carte épique !" : "Nouvelle carte !")
    : "Déjà dans ton herbier";
  $("cardFront").innerHTML = cardHtml(label);
  $("revealXp").textContent = gain ? `+${gain} XP` : "";
  const flip = $("flip"); flip.classList.remove("open");
  $("btnBonus").hidden = fromHerbier;
  $("btnBonus").onclick = () => bonusQuiz(label);
  if (fromHerbier) { flip.classList.add("open"); return; }
  requestAnimationFrame(() => setTimeout(() => {
    flip.classList.add("open");
    if (gain) { burst(color, rar === "Légendaire" ? 220 : rar === "Épique" ? 150 : 90); chime(rar); navigator.vibrate?.([30, 40, 70]); }
  }, 350));
}

function closeModals() {
  for (const id of ["reveal", "quiz", "herbier"]) $(id).hidden = true;
  modalOpen = false; resetTrack(); renderHud();
}

function openQuiz(kicker, title, choices, onPick) {
  modalOpen = true;
  $("quiz").hidden = false; $("qKicker").textContent = kicker; $("qTitle").textContent = title; $("qFeedback").textContent = "";
  const box = $("qChoices"); box.innerHTML = "";
  choices.forEach((ch) => {
    const b = document.createElement("button"); b.className = "choice";
    b.innerHTML = `<b>${ch.title}</b>${ch.sub ? `<small>${ch.sub}</small>` : ""}`;
    b.onclick = () => onPick(ch, b, box); box.appendChild(b);
  });
}

function observationQuiz(labels, photo, conf) {
  const f = familyOf(track.ema);
  const kicker = f.p >= meta.t_high ? `Famille trouvée : ${f.fam} · espèce à ${Math.round(conf * 100)} %` : `J'hésite (${Math.round(conf * 100)} %)`;
  openQuiz(kicker, "Compare les indices : quelle plante as-tu devant toi ?",
    labels.map((l) => ({ label: l, title: findCard(l).nom, sub: findCard(l).indice })),
    (ch) => {
      $("quiz").hidden = true;
      const gain = unlock(ch.label, false, photo);
      addXp(OBSERVATION_XP);
      reveal(ch.label, gain + OBSERVATION_XP, false);
      $("revealTitle").textContent = "🔎 Bien observé !";
    });
}

function bonusQuiz(label) {
  const c = findCard(label);
  const fams = [...new Set(cards.map((x) => x.famille))].filter((f) => !f.split("/").some((p) => c.famille.includes(p.trim())));
  const kinds = []; if (c.toxique_chat !== null) kinds.push("tox"); if (c.famille !== "—" && fams.length >= 2) kinds.push("fam");
  if (!kinds.length) return;
  const kind = kinds[Math.floor(Math.random() * kinds.length)];
  let q, answer, explain;
  if (kind === "tox") {
    q = `« ${c.nom} » est-elle toxique pour les chats ?`; answer = c.toxique_chat ? "Oui" : "Non"; explain = c.toxicite;
  } else {
    q = `À quelle famille botanique appartient « ${c.nom} » ?`; answer = c.famille; explain = `${c.nom} (${c.scientifique}) appartient aux ${c.famille}.`;
  }
  const opts = kind === "tox" ? ["Oui", "Non"] : [answer, ...fams.sort(() => Math.random() - 0.5).slice(0, 2)].sort(() => Math.random() - 0.5);
  $("reveal").hidden = true;
  let done = false;
  openQuiz("Question bonus", q, opts.map((o) => ({ title: o })), (ch, btn, box) => {
    if (done) return; done = true;
    [...box.children].forEach((b) => { if (b.querySelector("b").textContent === answer) b.classList.add("right"); });
    if (ch.title === answer) { addXp(QUIZ_XP); $("qFeedback").innerHTML = `✅ Exact ! +${QUIZ_XP} XP. ${explain}`; chime("Rare"); }
    else { btn.classList.add("wrong"); $("qFeedback").innerHTML = `❌ Pas tout à fait. ${explain}`; }
  });
}

// ------------------------------------------------------------------------------------------------
// Herbier et HUD
// ------------------------------------------------------------------------------------------------
function renderHud() {
  if (!meta) return;
  const owned = Object.keys(state.cards).length;
  $("hLevel").textContent = level(state.xp);
  $("hXp").style.width = `${state.xp % 100}%`;
  $("hCards").textContent = `🃏 ${owned} / ${classes.length}`;
}

function openHerbier() {
  modalOpen = true; $("herbier").hidden = false;
  const owned = Object.keys(state.cards);
  $("hbCount").textContent = owned.length;
  $("hbRarity").innerHTML = RARITY_ORDER.map((r) => {
    const all = classes.filter((l) => rarityOf(l) === r).length, mine = owned.filter((l) => rarityOf(l) === r).length;
    return `<span style="background:${RARITY_COLOR[r]}">${r} ${mine}/${all}</span>`;
  }).join("");
  const sorted = [...classes].sort((a, b) => RARITY_ORDER.indexOf(rarityOf(a)) - RARITY_ORDER.indexOf(rarityOf(b)) || findCard(a).nom.localeCompare(findCard(b).nom));
  const grid = $("hbGrid"); grid.innerHTML = "";
  for (const l of sorted) {
    const own = state.cards[l], rar = rarityOf(l), b = document.createElement("button");
    if (own) {
      b.className = `slot owned${own.confirmed ? "" : " pending"}`; b.style.setProperty("--rar", RARITY_COLOR[rar]);
      if (own.photo) { b.style.backgroundImage = `linear-gradient(transparent 35%, rgba(255,253,246,.96) 70%), url(${own.photo})`; b.style.backgroundSize = "cover"; b.classList.add("photo"); }
      b.innerHTML = `<b>${findCard(l).nom}</b><i>${rar}</i>`;
      b.onclick = () => { $("herbier").hidden = true; reveal(l, 0, true); };
    } else {
      b.className = "slot locked"; b.innerHTML = `<i style="color:${RARITY_COLOR[rar]}">${rar}</i>`;
    }
    grid.appendChild(b);
  }
}

// ------------------------------------------------------------------------------------------------
// Effets : particules, son, notification
// ------------------------------------------------------------------------------------------------
function burst(color, n) {
  const cv = $("particles"), ctx = cv.getContext("2d"), dpr = devicePixelRatio || 1;
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; ctx.scale(dpr, dpr);
  const cx = innerWidth / 2, cy = innerHeight * 0.45, palette = [color, "#ffffff", "#2ecc71", "#ffe08a"];
  const ps = Array.from({ length: n }, () => {
    const a = Math.random() * Math.PI * 2, v = 3 + Math.random() * 9;
    return { x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 3, r: 2 + Math.random() * 4, c: palette[Math.random() * 4 | 0], life: 1, leaf: Math.random() < 0.25, rot: Math.random() * 6 };
  });
  (function frame() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    let alive = 0;
    for (const p of ps) {
      if (p.life <= 0) continue; alive++;
      p.x += p.vx; p.y += p.vy; p.vy += 0.22; p.vx *= 0.985; p.life -= 0.012; p.rot += 0.1;
      ctx.globalAlpha = Math.max(p.life, 0); ctx.fillStyle = p.c;
      if (p.leaf) { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.font = "16px serif"; ctx.fillText("🍃", -8, 8); ctx.restore(); }
      else { ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); }
    }
    if (alive) requestAnimationFrame(frame); else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })();
}

let audio;
function chime(rarity) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const notes = { "Commune": [523, 659, 784], "Rare": [523, 659, 784, 1047], "Épique": [587, 740, 880, 1175, 1480], "Légendaire": [523, 659, 784, 1047, 1319, 1568, 2093] }[rarity] || [523, 784];
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.09;
      o.type = "triangle"; o.frequency.value = f; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      o.start(t); o.stop(t + 0.55);
    });
  } catch { /* son facultatif */ }
}

function toast(text) {
  const t = $("toast"); t.hidden = false; t.textContent = text;
  t.style.animation = "none"; void t.offsetWidth; t.style.animation = "";
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), 2600);
}

// ------------------------------------------------------------------------------------------------
// Démarrage
// ------------------------------------------------------------------------------------------------
async function start(demo) {
  try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {}   // débloque l'audio
  $("splash").classList.add("gone");
  for (const id of ["hud", "dock", "reticle", "label"]) $(id).hidden = false;
  if (demo || !(await startCamera())) showStill("demo/monstera.jpg");
  setTimeout(() => ($("splash").hidden = true), 700);
  loop();
}

$("btnStart").onclick = () => start(false);
$("btnDemo").onclick = () => start(true);
$("shutter").onclick = capture;
$("btnHerbier").onclick = openHerbier;
$("btnPhoto").onclick = () => ($("btnPhoto").dataset.mode === "camera" ? startCamera().then((ok) => ok && resetTrack()) : $("fileInput").click());
$("fileInput").onchange = (e) => { const f = e.target.files[0]; if (f) showStill(URL.createObjectURL(f)); e.target.value = ""; };
$("btnContinue").onclick = closeModals;
$("qClose").onclick = closeModals;
$("hbClose").onclick = closeModals;
$("hbReset").onclick = (e) => {
  if (e.target.dataset.armed) { state = { xp: 0, cards: {} }; save(); renderHud(); openHerbier(); delete e.target.dataset.armed; e.target.textContent = "Recommencer l'herbier"; }
  else { e.target.dataset.armed = "1"; e.target.textContent = "Appuie encore pour tout effacer"; }
};
addEventListener("keydown", (e) => { if (e.code === "Space" && !modalOpen) { e.preventDefault(); capture(); } if (e.key === "Escape") closeModals(); });
HQ.capture = capture; HQ.state = () => state;
boot();
