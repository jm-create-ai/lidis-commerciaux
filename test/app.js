/* LIDIS Commerce : catalogues du Drive « Catalogue en cours », consultables hors connexion. */
(() => {
"use strict";
const C = window.LIDIS_CONFIG;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const API = "https://www.googleapis.com/drive/v3";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const DAY = 864e5;
// Version de test (adresse …/test/) : mêmes fichiers, mais données rangées à part pour ne jamais toucher à la vraie app.
const TEST = /\/test\//.test(location.pathname);
const LSP = TEST ? "test:" : "";
const ls = { get(k) { try { return localStorage.getItem(LSP + k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(LSP + k, v); } catch (e) {} } };
const DB_NAME = TEST ? "lidis-test" : "lidis";
const SS = { get: k => sessionStorage.getItem(LSP + k), set: (k, v) => sessionStorage.setItem(LSP + k, v), del: k => sessionStorage.removeItem(LSP + k) };

/* ---------- stockage local (IndexedDB) ---------- */
let idb;
function openDb() {
  return new Promise((ok, ko) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = () => { const d = r.result; for (const n of ["files", "thumbs", "meta", "text"]) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n); };
    r.onsuccess = () => ok(idb = r.result); r.onerror = () => ko(r.error);
  });
}
const tx = (store, mode, fn) => new Promise((ok, ko) => {
  const t = idb.transaction(store, mode), s = t.objectStore(store); const r = fn(s);
  t.oncomplete = () => ok(r && r.result); t.onerror = () => ko(t.error); t.onabort = () => ko(t.error);
});
const put = (store, k, v) => tx(store, "readwrite", s => s.put(v, k));
const get = (store, k) => tx(store, "readonly", s => s.get(k));
const del = (store, k) => tx(store, "readwrite", s => s.delete(k));
const keys = store => tx(store, "readonly", s => s.getAllKeys());

/* ---------- état ---------- */
let index = [], rows = [], have = new Set(), thumbs = new Map(), banImgs = new Map(), cat = "all", syncing = false, textCache = null;
const nrm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
/* Recherche tolérante : tirets et barres = espaces, apostrophes et « & » ignorés (« coca-cola » = « coca cola », « M&M's » = « MMS »).
   Si rien ne correspond, on réessaie sans tenir compte des espaces (« redbull » = « red bull »). */
const cle = s => nrm(nrm(s).replace(/['’&]/g, "").replace(/[-\/]/g, " ")).trim();
const motsCle = q => cle(q).split(" ").filter(Boolean);
const trouve = (h, mots) => mots.every(w => h.includes(w));
const trouveColle = (h, mots) => { const c = h.replace(/ /g, ""); return mots.some(w => w.length >= 4) && mots.every(w => h.includes(w) || (w.length >= 4 && c.includes(w))); };
const chercher = (list, hay, mots) => { const a = list.filter((_, i) => trouve(hay[i], mots)); return a.length ? a : list.filter((_, i) => trouveColle(hay[i], mots)); };

// Mise en avant : seule la dernière (ou celle placée en tête par l'admin) est affichée, les précédentes sont masquées partout
let oldDest = new Set();
function computeOld() { const d = index.filter(f => f.cat === "destockage").sort(byPin); oldDest = new Set(d.slice(1).map(f => f.id)); }
const shown = f => !f.cat.startsWith("_") && !oldDest.has(f.id);
// Libellés à l'affichage (s'appliquent aussi aux tablettes déjà synchronisées)
const LABELS = { destockage: "Mise en avant" };
const lab = f => LABELS[f.cat] || f.label;
// Ordre des rubriques : Mise en avant d'abord, puis Catalogues
const ORDER = { destockage: 0, catalogues: 1 };
const ord = f => ORDER[f.cat] ?? f.order;

/* ---------- classement des fichiers ---------- */
function classify(file, folders) {
  const chain = [];
  let p = file.parents && file.parents[0];
  while (p && p !== C.driveId && folders[p]) { chain.unshift(folders[p]); p = folders[p].parents && folders[p].parents[0]; }
  const name = file.name;
  if (file.admin) return { cat: "_banners", label: "Bannières", order: 9, group: "" };
  if (!chain.length) {
    if (/d[ée]stock/i.test(name)) return { cat: "destockage", label: "Mise en avant", order: 1, group: "" };
    return { cat: "catalogues", label: "Catalogues", order: 0, group: "" };
  }
  const top = chain[0].name.trim(), group = chain.slice(1).map(f => f.name.trim()).join(" · ");
  if (/banni[eè]re/i.test(top)) return { cat: "_banners", label: "Bannières", order: 9, group: "" }; // visuels de la bannière, pas affichés en rayon
  if (/book/i.test(top)) return { cat: "books", label: "Books", order: 2, group };
  if (/offre/i.test(top)) return { cat: "offres", label: "Offres", order: 3, group: [top, group].filter(Boolean).join(" · ") };
  if (/fiche/i.test(top)) return { cat: "fiches", label: "Fiches techniques", order: 4, group: group || "Divers" };
  return { cat: "f-" + chain[0].id, label: top, order: 5, group };
}
// nom = nom du fichier sur le Drive sans extension (réglages, statistiques) ; title = nom montré aux commerciaux et aux clients :
// les fichiers restent nommés « Destock S51 » sur le Drive, l'app écrit « Mise en avant S51 »
const enAvant = n => n.normalize("NFC").replace(/d[ée]stock(age)?s?/gi, "Mise en avant");
const nom = n => n.replace(/\.(pdf|jpe?g|png)$/i, "").trim();
const title = n => enAvant(nom(n));
const stamp = f => Math.max(Date.parse(f.created) || 0, Date.parse(f.modified) || 0);
const isNew = f => Date.now() - stamp(f) < C.newDays * DAY;
const mb = b => b >= 1073741824 ? (b / 1073741824).toFixed(1).replace(".", ",") + " Go" : (b / 1048576).toFixed(b > 1048576 * 10 ? 0 : 1).replace(".", ",") + " Mo";
const fmtDay = t => new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });

/* ---------- connexion Google ---------- */
let token = null, tokenExp = 0, gisReady = null;
try { const t = JSON.parse(SS.get("tok") || "null"); if (t && t.exp > Date.now() + 60000) { token = t.v; tokenExp = t.exp; } } catch (e) {}
function loadGis() {
  return gisReady ||= new Promise((ok, ko) => {
    const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true;
    s.onload = ok; s.onerror = () => { gisReady = null; ko(new Error("Pas de réseau pour se connecter.")); };
    document.head.appendChild(s);
  });
}
const jetonOk = () => !!token && tokenExp > Date.now() + 60000;
const gisPret = () => !!(window.google && google.accounts && google.accounts.oauth2);
// Le script Google est chargé d'avance : sur iPhone, la fenêtre de connexion ne s'ouvre que si elle est
// demandée directement par le toucher, sans aucune attente entre les deux.
const prepareJeton = () => { if (!jetonOk() && !gisPret() && navigator.onLine) loadGis().catch(() => {}); };
// Google ne reconnaît plus la session : on l'oublie, le prochain essai redemande la connexion
function jetonRefuse() { token = null; tokenExp = 0; try { SS.del("tok"); } catch (e) {} prepareJeton(); throw Object.assign(new Error("Votre connexion Google a expiré."), { connexion: true }); }
async function getToken() {
  if (token && tokenExp > Date.now() + 60000) return token;
  if (!C.clientId) throw new Error("App non configurée : l'ID client Google manque dans config.js.");
  if (!gisPret()) await loadGis();
  return new Promise((ok, ko) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: C.clientId, scope: SCOPE, hd: (C.invites || []).length ? undefined : C.domain, login_hint: ls.get("email") || undefined,
      callback: r => {
        if (r.error) return ko(new Error("Connexion refusée (" + r.error + ")."));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in - 60) * 1000;
        try { SS.set("tok", JSON.stringify({ v: token, exp: tokenExp })); } catch (e) {}
        ok(token);
      },
      error_callback: e => { const t = e && e.type; reportError("Connexion Google", t || "inconnue"); ko(Object.assign(new Error(t === "popup_closed" ? "Connexion annulée." : "La fenêtre de connexion Google ne s'est pas ouverte."), { connexion: true })); }
    });
    client.requestAccessToken({ prompt: ls.get("email") ? "" : undefined });
  });
}
async function api(path, as = "json", onChunk) {
  const r = await fetch(path.startsWith("http") ? path : API + path, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 401) { token = null; SS.del("tok"); throw new Error("Session expirée : touchez Mettre à jour."); }
  if (!r.ok) throw new Error("Drive a répondu " + r.status);
  if (as === "json") return r.json();
  if (as === "text") return r.text();
  if (!r.body || !onChunk) return r.blob();
  const reader = r.body.getReader(), parts = [];
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); onChunk(value.length); }
  return new Blob(parts, { type: r.headers.get("content-type") || "application/pdf" });
}

/* ---------- synchronisation ---------- */
function progress(frac, text) {
  $("prog").classList.toggle("hidden", frac == null);
  if (frac != null) $("progBar").style.width = Math.round(frac * 100) + "%";
  if (text) $("state").textContent = text;
}
async function sync() {
  if (syncing) return; syncing = true; offBadge();
  $("prompt").classList.add("hidden"); $("syncBtn").disabled = true;
  $("loginBtn").disabled = true; $("loginBtn").textContent = "Connexion en cours…"; $("helloMsg").textContent = "";
  try {
    progress(0, "Connexion…");
    await getToken();
    if (!ls.get("email")) { try { const a = await api("/about?fields=user(emailAddress)"); ls.set("email", a.user.emailAddress); } catch (e) {} }
    { const em = String(ls.get("email") || "").toLowerCase(); // seuls les comptes @lidis.fr et les invités de config.js
      if (em && !em.endsWith("@" + C.domain) && !(C.invites || []).map(x => x.toLowerCase()).includes(em)) {
        ls.set("email", ""); token = null; tokenExp = 0; SS.del("tok");
        throw new Error("Le compte " + em + " n'est pas autorisé : connectez-vous avec votre compte @" + C.domain + "."); } }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    progress(0.02, "Lecture du Drive…");
    const all = []; let pt = "";
    do {
      const q = new URLSearchParams({ corpora: "drive", driveId: C.driveId, includeItemsFromAllDrives: "true", supportsAllDrives: "true",
        q: "trashed = false", pageSize: "1000", fields: "nextPageToken,files(id,name,mimeType,parents,size,md5Checksum,modifiedTime,createdTime,description)" });
      if (pt) q.set("pageToken", pt);
      const r = await api("/files?" + q); all.push(...r.files); pt = r.nextPageToken || "";
    } while (pt);

    // Dossier d'administration (Sheet + visuels de bannière), hors du Drive des commerciaux
    if (C.adminFolderId) {
      try {
        const q = new URLSearchParams({ q: `'${C.adminFolderId}' in parents and trashed = false`, supportsAllDrives: "true", includeItemsFromAllDrives: "true",
          pageSize: "200", fields: "files(id,name,mimeType,size,md5Checksum,modifiedTime,createdTime)" });
        const r = await api("/files?" + q);
        for (const f of r.files) all.push({ ...f, parents: ["__admin"], admin: true });
      } catch (e) { ls.set("msgState", "Dossier d'administration illisible (" + (e.message || "erreur") + ")"); }
    }
    // Le Drive ne donne pas toujours aux commerciaux la liste de ce dossier (partage par groupe) :
    // on la demande alors au script de suivi, qui la lit avec les droits du propriétaire.
    let adminVia = "Drive";
    // (la liste peut aussi être partielle : il manque alors le stock ou le tarif, on complète par le script)
    const adminCsv = re => all.some(f => f.admin && /\.csv$/i.test(f.name) && re.test(f.name));
    if (C.trackUrl && C.adminFolderId && !(adminCsv(/stock/i) && adminCsv(/tarif/i))) {
      try {
        const r = await fetch(C.trackUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token, action: "admin" }) });
        const j = await r.json();
        if (j && j.ok && Array.isArray(j.files)) { for (const f of j.files) if (!all.some(x => x.id === f.id)) all.push({ ...f, parents: ["__admin"], admin: true }); adminVia = "script"; }
        else { adminVia = j && j.ok ? "script de suivi à mettre à jour" : "script : " + ((j && j.error) || "réponse invalide"); reportError("Dossier admin", adminVia); }
      } catch (e) { reportError("Dossier admin", e); }
    }
    ls.set("adminState", `Dossier admin : ${all.filter(f => f.admin).length} fichier(s) (${adminVia}).`);
    const folders = {}; for (const f of all) if (f.mimeType === "application/vnd.google-apps.folder") folders[f.id] = f;
    const docs = all.filter(f => f.mimeType === "application/pdf" || /^image\/(jpeg|png)$/.test(f.mimeType)).map(f => ({
      id: f.id, name: f.name, mime: f.mimeType, size: +f.size || 0, md5: f.md5Checksum || f.modifiedTime,
      created: f.createdTime, modified: f.modifiedTime, link: premierLien(f.description), ...classify(f, folders) }));

    // Message et bannière depuis le Google Sheet
    // On lit d'abord le Sheet par son identifiant, sinon on le cherche par son nom.
    const found = [...all].sort((x, y) => (y.admin ? 1 : 0) - (x.admin ? 1 : 0)).find(f => f.mimeType === "application/vnd.google-apps.spreadsheet" && f.name.trim().toLowerCase() === C.sheetName.toLowerCase());
    const sheetIds = [...new Set([C.sheetId, found && found.id].filter(Boolean))];
    let sheetErr = "Google Sheet des messages introuvable";
    for (const id of sheetIds) {
      try {
        rows = parseCsv(await api("/files/" + id + "/export?mimeType=text%2Fcsv", "text"));
        await put("meta", "rows", rows); sheetErr = ""; break;
      } catch (e) { sheetErr = "Messages illisibles (" + (e.message || "erreur") + ")"; }
    }
    if (sheetErr) {
      try { const j = await viaScript("messages"); if (typeof j.csv !== "string") throw new Error("script de suivi à mettre à jour"); rows = parseCsv(j.csv); await put("meta", "rows", rows); sheetErr = ""; }
      catch (e) { sheetErr += " · " + (e.message || "secours impossible"); reportError("Messages", sheetErr); }
    }
    ls.set("msgState", sheetErr || `Messages et bannière à jour (${rows.length} lignes)`);
    // Stock & DDM : le fichier « Stock…csv » le plus récent du dossier d'administration
    const stockF = all.filter(f => f.admin && /stock/i.test(f.name) && /\.csv$/i.test(f.name)).sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime))[0];
    if (stockF) { try { await loadStock(stockF); ls.set("stockState", ""); } catch (e) { reportError("Stock", e); ls.set("stockState", "Stock illisible (" + (e.message || "erreur") + ")."); flushTrack(); } }
    else ls.set("stockState", stock ? "" : "Stock : aucun fichier trouvé dans le dossier d'administration.");
    // Prix fond de rayon (T6) : le fichier « …tarif…csv » le plus récent du dossier d'administration
    const tarifF = all.filter(f => f.admin && /tarif/i.test(f.name) && /\.csv$/i.test(f.name)).sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime))[0];
    try { checkRetours(); } catch (e) { reportError("Retours en stock", e); } // avant syncRuptures, qui oublie les ruptures closes
    try { await syncRuptures(); } catch (e) { reportError("Ruptures", e); }
    if (tarifF) { try { await loadTarif(tarifF); ls.set("tarifState", ""); } catch (e) { reportError("Tarif", e); ls.set("tarifState", "T6 illisible (" + (e.message || "erreur") + ")."); } }
    else ls.set("tarifState", "T6 : aucun fichier « tarif » trouvé.");
    showStockBtn();
    // CGV pour la création client (version de test), puis envoi des dossiers en attente
    try { await loadCgv(all); } catch (e) { reportError("CGV", e); } sendPending();
    // Ce qui a changé
    const old = new Map(index.map(f => [f.id, f])), stored = new Set(await keys("files"));
    const todo = docs.filter(f => !stored.has(f.id) || !old.has(f.id) || old.get(f.id).md5 !== f.md5);
    const keep = new Set(docs.map(f => f.id));
    for (const id of stored) if (!keep.has(id)) { await del("files", id); await del("thumbs", id); have.delete(id); }
    for (const f of todo) if (stored.has(f.id)) { await del("files", f.id); have.delete(f.id); } // version modifiée : l'ancienne n'est plus valable

    // La liste est enregistrée tout de suite : l'écran principal s'affiche, avec la barre d'avancement,
    // et une coupure (app fermée, tablette en veille) reprend là où elle s'est arrêtée.
    index = docs; await put("meta", "index", index);
    showMain(); render();

    // Téléchargements, 3 à la fois, les plus utiles d'abord
    todo.sort((a, b) => ord(a) - ord(b) || stamp(b) - stamp(a));
    // Place libre sur la tablette : on prévient avant de lancer, puis on télécharge en priorité ce qui rentre
    const need = todo.reduce((s, f) => s + f.size, 0);
    let full = false;
    try {
      if (navigator.storage && navigator.storage.estimate && need) {
        const est = await navigator.storage.estimate(), free = (est.quota || 0) - (est.usage || 0);
        if (est.quota && need * 1.1 > free) {
          full = true;
          reportError("Place", `besoin ${mb(need)}, libre ${mb(Math.max(0, free))}`);
          alert2(`Il faut ${mb(need)} pour télécharger les documents, mais il ne reste que ${mb(Math.max(0, free))} de place pour l'app sur cette tablette. Les documents les plus importants seront téléchargés en premier. Libérez de la place (photos, vidéos, apps inutilisées), puis touchez « Mettre à jour ».`);
        }
      }
    } catch (e) {}
    let quota = false;
    const total = todo.reduce((s, f) => s + f.size, 0) || 1; let done = 0, fails = 0, n = 0;
    const tick = () => progress(0.05 + 0.85 * done / total, `Téléchargement ${n}/${todo.length} · ${mb(done)} sur ${mb(total)}`);
    let i = 0;
    const worker = async () => {
      while (i < todo.length) {
        const f = todo[i++];
        try {
          const blob = f.cat === "_banners" ? await adminBlob(f, k => { done += k; tick(); }) : await api("/files/" + f.id + "?alt=media&supportsAllDrives=true", "blob", k => { done += k; tick(); });
          await put("files", f.id, blob); await del("thumbs", f.id); have.add(f.id);
          if (n % 5 === 0) render();
        } catch (e) {
          fails++; if (/Session expirée/.test(e.message)) throw e;
          if (e && (e.name === "QuotaExceededError" || /quota/i.test(e.message || ""))) { quota = true; i = todo.length; }
          else reportError("Téléchargement", (e.message || e) + " · " + nom(f.name));
        }
        n++; tick();
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    ls.set("lastSync", String(Date.now()));
    track("mise à jour", null, todo.length + " fichier(s) téléchargé(s)");
    have = new Set(await keys("files"));
    render();
    background(); // aperçus, premières pages, index du texte : en fond, sans bloquer la mise à jour
    if (quota) {
      reportError("Place", "mémoire pleine, " + fails + " fichier(s) non téléchargé(s)");
      progress(null, `Mémoire de la tablette pleine : ${fails} fichier(s) non téléchargé(s)`);
      alert2(`La mémoire de la tablette est pleine : ${fails} document(s) n'ont pas pu être téléchargés. Libérez de la place (photos, vidéos, apps inutilisées), puis touchez « Mettre à jour ».`);
    } else progress(null, fails ? `À jour, ${fails} fichier(s) non téléchargé(s)` : stateText());
    showMain(); if (!quota && !full) maybeNews(true); flushTrack();
  } catch (e) {
    if (navigator.onLine) reportError("Mise à jour", e);
    progress(null, e.message || "Échec de la mise à jour");
    if (!index.length) { showHello(); $("helloMsg").textContent = e.message || "Échec de la connexion."; }
  } finally {
    flushTrack();
    syncing = false; $("syncBtn").disabled = false; offBadge();
    $("loginBtn").textContent = "Se connecter avec Google"; $("loginBtn").disabled = !$("cgu").checked;
  }
}

/* ---------- aperçus de couverture ---------- */
/* ---------- Ouverture rapide des PDF ----------
   Le PDF est lu par morceaux dans la tablette (seules les parties utiles à la page affichée),
   au lieu d'être chargé en entier en mémoire. Un « worker » pdf.js reste prêt pour la lecture,
   un autre sert aux tâches de fond (aperçus, index du texte) pour ne jamais la ralentir. */
const pdfWorkers = {};
function pdfWorker(kind) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
  return pdfWorkers[kind] || (pdfWorkers[kind] = new pdfjsLib.PDFWorker({ name: "lidis-" + kind }));
}
async function pdfFrom(blob, kind = "view") {
  const worker = pdfWorker(kind);
  if (blob.size < 3e6 || !pdfjsLib.PDFDataRangeTransport)
    return pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), worker, isEvalSupported: false }).promise;
  const t = new pdfjsLib.PDFDataRangeTransport(blob.size, null);
  t.abort = () => { t.dead = true; };
  t.requestDataRange = (b, e) => blob.slice(b, e).arrayBuffer().then(buf => { if (!t.dead) t.onDataRange(b, new Uint8Array(buf)); });
  return pdfjsLib.getDocument({ range: t, worker, isEvalSupported: false, rangeChunkSize: 524288, disableAutoFetch: true, disableStream: true }).promise;
}
const viewerOpen = () => !$("viewer").classList.contains("hidden");
const waitViewerClosed = async () => { while (viewerOpen()) await new Promise(r => setTimeout(r, 800)); };

async function makeThumbs() {
  if (!window.pdfjsLib) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
  const done = new Set(await keys("thumbs"));
  const need = index.filter(f => f.cat !== "fiches" && shown(f) && have.has(f.id) && !done.has(f.id));
  let k = 0;
  for (const f of need) {
    progress(0.9 + 0.1 * k++ / need.length, `Préparation des aperçus ${k}/${need.length}`);
    try {
      const blob = await get("files", f.id);
      let out;
      if (f.mime.startsWith("image/")) out = blob;
      else {
        await waitViewerClosed();
        const doc = await pdfFrom(blob, "bg");
        const page = await doc.getPage(1), v0 = page.getViewport({ scale: 1 }), v = page.getViewport({ scale: 360 / v0.width });
        const cv = document.createElement("canvas"); cv.width = v.width; cv.height = v.height;
        await page.render({ canvasContext: cv.getContext("2d"), viewport: v }).promise;
        out = await new Promise(r => cv.toBlob(r, "image/jpeg", 0.72)); doc.destroy();
      }
      if (out) await put("thumbs", f.id, out);
    } catch (e) {}
  }
  await loadThumbs();
}
async function loadThumbs() {
  for (const u of thumbs.values()) URL.revokeObjectURL(u);
  thumbs.clear();
  for (const id of await keys("thumbs")) { const b = await get("thumbs", id); if (b) thumbs.set(id, URL.createObjectURL(b)); }
  for (const u of banImgs.values()) URL.revokeObjectURL(u);
  banImgs.clear();
  for (const f of index.filter(f => f.cat === "_banners" && have.has(f.id))) {
    const b = await get("files", f.id); if (b) banImgs.set(f.name.toLowerCase().replace(/\.(jpe?g|png)$/, ""), URL.createObjectURL(b));
  }
}

/* ---------- texte des PDF, pour la recherche dans le contenu ---------- */
async function indexText() {
  if (!window.pdfjsLib) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
  const ids = new Set(index.map(f => f.id));
  for (const id of await keys("text")) if (!ids.has(id)) await del("text", id);
  const need = [];
  for (const f of index) if (shown(f) && f.mime === "application/pdf" && have.has(f.id)) { const t = await get("text", f.id); if (!t || t.md5 !== f.md5) need.push(f); }
  let k = 0;
  for (const f of need) {
    k++; // en fond : pas de barre d'avancement
    try {
      await waitViewerClosed();
      const doc = await pdfFrom(await get("files", f.id), "bg");
      const pages = [];
      for (let n = 1; n <= doc.numPages; n++) { if (viewerOpen()) await waitViewerClosed(); const pg = await doc.getPage(n); const tc = await pg.getTextContent(); pages.push(nrm(tc.items.map(i => i.str).join(" "))); pg.cleanup(); }
      doc.destroy(); await put("text", f.id, { md5: f.md5, pages });
    } catch (e) { await put("text", f.id, { md5: f.md5, pages: [] }); }
  }
}
async function loadText() {
  if (textCache) return textCache;
  const m = new Map(); for (const id of await keys("text")) { const t = await get("text", id); if (t && t.pages.length) m.set(id, t.pages); }
  return textCache = m;
}
let searchSeq = 0;
async function searchText(q) {
  const seq = ++searchSeq, words = motsCle(q).filter(w => w.length > 1);
  if (!words.length) return;
  const tm = await loadText(); if (seq !== searchSeq) return;
  const docs = index.filter(f => shown(f) && tm.get(f.id)).map(f => ({ f, h: tm.get(f.id).map(cle) }));
  const pagesAvec = ok => docs.map(({ f, h }) => ({ f, ps: h.flatMap((t, i) => ok(t, words) ? [i + 1] : []) })).filter(x => x.ps.length);
  let hits = pagesAvec(trouve); if (!hits.length) hits = pagesAvec(trouveColle);
  hits.sort((a, b) => b.ps.length - a.ps.length);
  const box = $("textHits"); if (!box || seq !== searchSeq) return;
  box.innerHTML = productHits(q, tm) + (hits.length ? `<section class="shelf"><h3>Dans le contenu des documents<span>${hits.length} document${hits.length > 1 ? "s" : ""}</span></h3><div class="list">${hits.slice(0, 40).map(h =>
    `<div class="hit"><b>${esc(title(h.f.name))}</b> <small>${esc(lab(h.f))}</small><div class="pgs">${h.ps.slice(0, 15).map(n => `<button data-open="${esc(h.f.id)}" data-page="${n}">p. ${n}</button>`).join("")}${h.ps.length > 15 ? `<small>+ ${h.ps.length - 15} pages</small>` : ""}</div></div>`).join("")}</div></section>`
    : (q.length >= 3 ? '<p class="foot">Aucun résultat dans le contenu des documents.</p>' : ""));
}
// Choix de l'entrepôt directement dans la section Produits (même réglage que l'écran Stock & DDM)
document.addEventListener("click", e => { const b = e.target.closest("[data-pwh]"); if (!b) return; ls.set("wh", b.dataset.pwh); const q = $("q").value.trim(); if (q) searchText(q); });
/* Recherche produit dans tous les catalogues : par code ou par désignation (fichier de stock), avec stock, T6 et pages où il apparaît */
function productHits(q, tm) {
  if (!stock) return "";
  const wh = ls.get("wh"), words = motsCle(q), qd = q.replace(/\s/g, "");
  let list = wh ? stock.w[wh] || [] : [];
  if (!wh) { const m = new Map(); for (const l of Object.values(stock.w)) for (const a of l) if (!m.has(a[0])) m.set(a[0], a); list = [...m.values()]; }
  const isCode = /^\d{3,7}$/.test(qd), c0 = qd.replace(/^0+/, "");
  let arts = isCode ? list.filter(a => a[0].replace(/^0+/, "") === c0) : [];
  if (!arts.length && isCode && wh) { // code absent de l'entrepôt choisi : on le cherche ailleurs pour au moins montrer où il apparaît
    for (const l of Object.values(stock.w)) { const x = l.find(a => a[0].replace(/^0+/, "") === c0); if (x) { const y = [x[0], x[1], x[2], []]; y.ailleurs = true; arts = [y]; break; } }
  }
  if (!arts.length && words.join("").length >= 3) arts = chercher(list, list.map(a => cle(a[0] + " " + a[1])), words);
  if (!arts.length) return "";
  const where = a => {
    const c = a[0].replace(/^0+/, ""); if (c.length < 3) return [];
    const re = new RegExp("(^|[^\\d,.])0*(" + c + (c.length === 6 ? "|" + c.slice(0, 3) + " " + c.slice(3) : "") + ")(?![\\d,])");
    const out = [];
    for (const f of index) { const pages = shown(f) && tm.get(f.id); if (!pages) continue; const ps = []; pages.forEach((t, i) => { if (re.test(t)) ps.push(i + 1); }); if (ps.length) out.push({ f, ps }); }
    return out;
  };
  const found = arts.slice(0, 40).map(a => ({ a, w: where(a) })).sort((x, y) => (y.w.length ? 1 : 0) - (x.w.length ? 1 : 0)).slice(0, 8);
  const rows = found.map(({ a, w }) => stockRow(a, w.length
    ? `<div class="pgs">${w.slice(0, 6).map(h => h.ps.slice(0, 3).map(n => `<button data-open="${esc(h.f.id)}" data-page="${n}">${esc(title(h.f.name))} · p. ${n}</button>`).join("")).join("")}</div>`
    : `<small class="nocat">Dans aucun catalogue de l'app</small>`)).join("");
  return `<section class="shelf"><h3>Produits<span>${wh ? "stock de l'entrepôt" : "choisissez votre entrepôt pour voir le stock"}</span></h3><div class="seg pwh" role="group" aria-label="Entrepôt">${WH.map(([k, nm]) => `<button data-pwh="${k}" aria-pressed="${k === wh}">${nm}</button>`).join("")}</div><div class="list prods">${rows}</div>${arts.length > 8 ? `<p class="foot">${arts.length} articles trouvés, 8 affichés : précisez la recherche.</p>` : ""}</section>`;
}

/* ---------- Google Sheet : message et bannière ---------- */
function parseCsv(t) {
  const out = []; let row = [], cell = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cell); out.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  const head = (out.shift() || []).map(h => h.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\W+/g, "_"));
  return out.filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}
function until(s) {
  if (!s) return Infinity;
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return new Date(+m[3], m[2] - 1, +m[1], 23, 59).getTime();
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return new Date(+m[1], m[2] - 1, +m[3], 23, 59).getTime();
  return Infinity;
}
const liveRows = type => rows.filter(r => (r.type || "").toLowerCase() === type && until(r.jusqu_au) >= Date.now());
// Ordre choisi par l'admin : lignes « ordre » du Sheet, dans l'ordre des lignes.
// Colonne titre = nom du document (ou son début), sans .pdf.
function pinRank(f) {
  const n = nom(f.name).toLowerCase(), vu = title(f.name).toLowerCase(), pins = liveRows("ordre").map(r => (r.titre || "").trim().toLowerCase()).filter(Boolean);
  const i = pins.findIndex(p => n.startsWith(p) || vu.startsWith(p)); return i < 0 ? Infinity : i;
}
const byPin = (a, b) => { const x = pinRank(a), y = pinRank(b); return x === y ? stamp(b) - stamp(a) : x - y; };
const safeLink = u => /^https:\/\//.test(u || "") ? u : "";

/* ---------- affichage ---------- */
const ICON = '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10 6h22l6 6v30H10z"/><path d="M32 6v6h6M16 20h16M16 27h16M16 34h10"/></svg>';
function stateText() {
  const t = +ls.get("lastSync");
  if (!t) return "Jamais synchronisé";
  const d = new Date(t), today = new Date().toDateString() === d.toDateString();
  return "À jour " + (today ? "à " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "le " + fmtDay(t)) + (navigator.onLine ? "" : " · hors ligne");
}
function cats() {
  const m = new Map(); for (const f of index) if (shown(f) && !m.has(f.cat)) m.set(f.cat, { cat: f.cat, label: lab(f), order: ord(f) });
  return [...m.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}
function renderChips() {
  $("chips").innerHTML = [{ cat: "all", label: "Tout" }, ...cats()].map(c => `<button data-c="${esc(c.cat)}" aria-pressed="${c.cat === cat}">${esc(c.label)}</button>`).join("");
}
function tile(f) {
  const kc = ["catalogues", "destockage", "books", "offres"].includes(f.cat) ? f.cat : "other";
  const th = thumbs.get(f.id);
  return `<div class="tile k-${kc}" data-open="${esc(f.id)}" role="button" tabindex="0"><div class="cover">${th ? `<img src="${th}" alt="" loading="lazy">` : ICON}${isNew(f) ? '<span class="badge">Nouveau</span>' : ""}${have.has(f.id) ? "" : '<span class="miss">Pas encore téléchargé</span>'}</div><div class="tx"><b>${esc(title(f.name))}</b><small>${f.group ? esc(f.group) + " · " : ""}${esc(fmtDay(stamp(f)))}</small></div></div>`;
}
function hero(f) {
  const th = thumbs.get(f.id);
  return `<div class="hero" data-open="${esc(f.id)}" role="button" tabindex="0"><div class="hcov">${th ? `<img src="${th}" alt="">` : ICON}</div><div class="htx"><span class="badge" style="position:static">${isNew(f) ? "Nouveau" : "À la une"}</span><h4>${esc(title(f.name))}</h4><small>Ajouté le ${esc(fmtDay(stamp(f)))}${have.has(f.id) ? "" : " · pas encore téléchargé"}</small><span class="go">Ouvrir</span></div></div>`;
}
function li(f) {
  return `<div class="li" data-open="${esc(f.id)}" role="button" tabindex="0"><span>${esc(title(f.name))}${isNew(f) ? ' <span class="badge" style="position:static">Nouveau</span>' : ""}</span><small>${have.has(f.id) ? mb(f.size) : "à télécharger"}</small></div>`;
}
// Dernier document lu, à la page où on l'a laissé
function resumeHtml() {
  let last = null; try { last = JSON.parse(ls.get("last") || "null"); } catch (e) {}
  const lf = last && index.find(f => f.id === last.id && have.has(f.id));
  return lf ? `<div class="resume" data-open="${esc(lf.id)}" data-page="${last.page || 1}" role="button" tabindex="0"><span class="k">Reprendre</span><b>${esc(title(lf.name))}</b><small>${last.page > 1 ? "page " + last.page : esc(lab(lf))}</small><span class="go">›</span></div>` : "";
}
// Derniers documents ouverts (accueil), le plus récent d'abord, chacun à la page où on l'a laissé
const RECENTS = 8;
function noteLast(id, page) {
  const e = { id, page }; ls.set("last", JSON.stringify(e));
  ls.set("recents", JSON.stringify([e, ...lsList("recents").filter(r => r.id !== id)].slice(0, 12)));
}
function recentsHtml() {
  let l = lsList("recents");
  if (!l.length) { try { l = [JSON.parse(ls.get("last") || "null")].filter(Boolean); } catch (e) {} } // première ouverture de cette version
  const docs = l.map(r => ({ page: r.page || 1, f: index.find(f => f.id === r.id && have.has(f.id)) })).filter(r => r.f && shown(r.f)).slice(0, RECENTS);
  return docs.length ? `<h2 class="rech">Derniers documents ouverts</h2><div class="recs">${docs.map(({ f, page }) => { const th = thumbs.get(f.id);
    return `<button type="button" class="rec" data-open="${esc(f.id)}" data-page="${page}"><span class="rcov">${th ? `<img src="${th}" alt="">` : ICON}</span><span class="rtx"><b>${esc(title(f.name))}</b><small>${page > 1 ? "Reprendre page\u00a0" + page : esc(lab(f))}</small></span></button>`; }).join("")}</div>` : "";
}
// Nouveautés de la semaine (documents et retours en stock) ; « vues » une fois le document ouvert ou la liste Nouveautés consultée
const docKey = f => "d|" + f.id + "|" + (f.md5 || "");
const newsDocs = () => index.filter(f => shown(f) && isNew(f));
const newsKeys = () => [...newsDocs().map(docKey), ...retoursFor(false).map(r => "r|" + r.key + "|" + r.at)];
const newsUnseen = () => { const vues = new Set(lsList("newsVues")); return newsKeys().filter(k => !vues.has(k)).length; };
function newsSee(list) { const now = new Set(newsKeys()); ls.set("newsVues", JSON.stringify([...new Set([...lsList("newsVues"), ...list])].filter(k => now.has(k)))); renderHome(); }
function render() {
  computeOld(); renderChips(); renderBanner();
  const q = $("q").value.trim(), nq = cle(q);
  const all = index.filter(f => shown(f));
  const list = all.filter(f => (q || cat === "all" || f.cat === cat) && (!nq || cle(f.name + " " + title(f.name) + " " + f.group + " " + lab(f)).includes(nq)));
  let top = q ? `<button class="qback" data-qback>‹ Retour aux catalogues</button>` : "";
  $("qClear").classList.toggle("hidden", !q);
  document.body.classList.toggle("searching", !!q); // pendant une recherche : rubriques, Nouveautés, Stock, liens et bannière masqués
  if (!q && cat === "all") top += resumeHtml();
  const body = cats().map(c => {
    let g = list.filter(f => f.cat === c.cat); if (!g.length) return "";
    g.sort(byPin);
    let inner;
    if (c.cat === "destockage" && !q) {
      inner = hero(g[0]);
    } else if (c.cat === "fiches") {
      const groups = [...new Set(g.map(f => f.group))].sort((a, b) => a.localeCompare(b));
      inner = `<div class="list">${groups.map(gr => { const it = g.filter(f => f.group === gr).sort((a, b) => a.name.localeCompare(b.name));
        return `<details${q ? " open" : ""}><summary>${esc(gr)} <span>${it.length}</span></summary>${it.map(li).join("")}</details>`; }).join("")}</div>`;
    } else inner = `<div class="grid">${g.map(tile).join("")}</div>`;
    return `<section class="shelf feat-${c.cat === "destockage" ? 1 : 0}"><h3>${esc(c.label)}<span>${g.length} document${g.length > 1 ? "s" : ""}</span></h3>${inner}</section>`;
  }).join("");
  const none = !list.length ? (q && index.length ? '<p class="foot">Aucun titre de catalogue ne correspond.</p>' : `<div class="empty">${index.length ? "Aucun document." : "Aucun document téléchargé. Touchez Mettre à jour en Wi-Fi."}</div>`) : "";
  $("shelves").innerHTML = top + body + none + '<div id="textHits"></div>';
  if (nq.length >= 3) { $("textHits").innerHTML = '<p class="foot">Recherche dans le contenu…</p>'; searchText(q); }
  const size = index.filter(f => have.has(f.id)).reduce((s, f) => s + f.size, 0);
  $("who").textContent = (ls.get("email") ? "Connecté : " + ls.get("email") + " · " : "") + "Version " + APPV + (TEST ? " TEST" : "") + " ·";
  const st = stock ? `Stock du ${new Date(stock.at).toLocaleDateString("fr-FR")} (${Object.values(stock.w).reduce((n, l) => n + l.length, 0).toLocaleString("fr-FR")} lignes).` : (ls.get("stockState") || "");
  const t6n = tarif ? Object.keys(tarif).length : 0, t6s = t6n ? `T6 : ${t6n.toLocaleString("fr-FR")} prix.` : (ls.get("tarifState") || "T6 : pas encore chargé.");
  $("foot").textContent = `${have.size} documents dans la tablette (${mb(size)}), consultables sans réseau. Source : Drive partagé « Catalogue en cours ». ${ls.get("msgState") || ""} ${st} ${t6s} ${ls.get("adminState") || ""}`;
  $("linksBtn").classList.toggle("hidden", !linkDocs().length);
  renderHome(); offBadge();
}
$("chips").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; cat = b.dataset.c; render(); });
let qt; $("q").addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(render, 250); });
// Quitter la recherche : croix dans le champ ou « Retour aux catalogues » en tête des résultats
function clearSearch() { $("q").value = ""; cat = "all"; $("q").blur(); render(); scrollTo({ top: 0, behavior: "smooth" }); }
$("qClear").onclick = clearSearch;
document.addEventListener("click", e => { if (e.target.closest("[data-qback]")) clearSearch(); });
document.addEventListener("click", e => {
  const b = e.target.closest("[data-open]"); if (b) openDoc(b.dataset.open, +b.dataset.page || 1);
});
document.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("[data-open][role=button]")) { e.preventDefault(); openDoc(e.target.dataset.open, +e.target.dataset.page || 1); } });

/* ---------- page d'accueil ----------
   L'app s'ouvre sur les menus. Pour ajouter un menu : une ligne de plus dans MENUS
   (titre, sous = petite ligne d'information, ouvre = ce que fait le toucher, voir = condition d'affichage,
   pastille = nombre affiché en rouge, rien si 0 ; pasLib = son libellé pour les lecteurs d'écran). */
const trait = d => `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const plur = (n, un, des) => n > 1 ? `${n} ${des}` : `${n} ${un}`;
const MENUS = [
  { id: "catalogues", cls: "main", titre: "Catalogues", sous: () => plur(index.filter(shown).length, "document", "documents"), ouvre: () => goCat() },
  { id: "news", titre: "Nouveautés", icone: trait('<path d="M12 34V21a12 12 0 0 1 24 0v13l4 4H8zM20 43h8"/>'),
    pastille: () => newsUnseen(),
    sous: () => { const n = newsDocs().length, r = retoursFor(false).length; return [n ? plur(n, "document", "documents") : "", r ? plur(r, "retour en stock", "retours en stock") : ""].filter(Boolean).join(", ") || "Rien de nouveau cette semaine"; }, ouvre: () => showNews() },
  { id: "stock", titre: "Stock & DDM", icone: trait('<path d="M6 15 24 6l18 9v19l-18 9-18-9zM6 15l18 9 18-9M24 24v19"/>'),
    sous: () => "Stock du " + new Date(stock.at).toLocaleDateString("fr-FR"), ouvre: () => openStock(), voir: () => !!stock },
  { id: "liens", titre: "Envoyer des liens", icone: trait('<path d="M43 5 21 27M43 5 29 43l-8-16-16-8z"/>'),
    sous: () => "Catalogues en ligne pour un client", ouvre: () => linksMenu(), voir: () => linkDocs().length > 0 },
  { id: "client", titre: "Création client (bêta)", icone: trait('<circle cx="19" cy="15" r="8"/><path d="M5 41c0-8 6-13 14-13 4 0 7 1 9 3M37 27v14M30 34h14"/>'),
    pastille: () => kbisDus().length, pasLib: ["Kbis à ajouter", "Kbis à ajouter"],
    sous: () => { const n = dossiers.filter(d => d !== dCur && d.status !== "envoye").length, k = kbisDus().length; return [n ? plur(n, "dossier en cours", "dossiers en cours") : "", k ? k + " Kbis à ajouter" : ""].filter(Boolean).join(", ") || (dossiers.some(d => d.status === "envoye") ? "Nouveau dossier et dossiers envoyés" : "Remplir un dossier chez le client"); }, ouvre: () => startClient() },
  { id: "encours", titre: "Encours clients", icone: trait('<path d="M10 5h20l8 8v30H10zM30 5v8h8M31 22a8 8 0 1 0 0 11M15 26h11M15 30h11"/>'),
    pastille: () => encReste(), pasLib: ["client à voir", "clients à voir"],
    sous: () => encSous(), ouvre: () => openEnc(), voir: () => TEST }
];
// Les couvertures du moment sur le menu Catalogues : la mise en avant, les catalogues, puis les books et les offres
function etalHtml() {
  const l = [["destockage", 1], ["catalogues", 2], ["books", 2], ["offres", 1]].flatMap(([k, n]) => index.filter(f => shown(f) && f.cat === k && thumbs.has(f.id)).sort(byPin).slice(0, n)).slice(0, 4).map(f => thumbs.get(f.id));
  return `<span class="etal" aria-hidden="true">${(l.length ? l : ["hello-avant.jpg", "hello-catalogue.jpg", "hello-book.jpg"]).map(u => `<img src="${u}" alt="">`).join("")}</span>`;
}
let homeHtml = "", recHtml = "";
function renderHome() {
  const pas = m => { const n = m.pastille ? m.pastille() : 0; return n ? `<i class="pas"><span aria-hidden="true">${n > 99 ? "99+" : n}</span><span class="vh">${n === "!" ? "à ouvrir" : plur(n, ...(m.pasLib || ["non vue", "non vues"]))}</span></i>` : ""; };
  const btn = m => { const main = m.cls === "main"; return `<button type="button" class="menu ${main ? "main" : ""}" data-menu="${m.id}">${main ? "" : m.icone}<span><b>${esc(m.titre)}</b><small>${esc(m.sous())}</small></span>${main ? etalHtml() : pas(m)}</button>`; };
  const l = MENUS.filter(m => !m.voir || m.voir()), h = l.filter(m => m.cls === "main").map(btn).join("") + `<div class="outils">${l.filter(m => m.cls !== "main").map(btn).join("")}</div>`;
  if (h !== homeHtml) $("menus").innerHTML = homeHtml = h;
  const r = recentsHtml(); if (r !== recHtml) $("hRecents").innerHTML = recHtml = r;
}
function setView(v) {
  if (document.body.dataset.view === v) return;
  document.body.dataset.view = v;
  $("q").value = ""; cat = "all"; render(); scrollTo(0, 0);
}
function goCat() { if (document.body.dataset.view === "cat") return; history.pushState({ k: 1 }, ""); setView("cat"); }
$("menus").onclick = e => { const b = e.target.closest("[data-menu]"); if (b) MENUS.find(m => m.id === b.dataset.menu).ouvre(); };
$("hSearch").onclick = () => { goCat(); $("q").focus({ preventScroll: true }); };
$("homeBtn").onclick = () => { if (history.state && history.state.k) history.back(); else setView("home"); };
// Bouton retour Android : des catalogues à l'accueil ; un document ou un écran ouvert par-dessus revient d'où l'on vient
addEventListener("popstate", e => { const s = e.state || {}; if (s.k) setView("cat"); else if (s.v === 0) setView("home"); });

/* ---------- bannière ---------- */
let bTimer = null, bIdx = 0, bTouched = 0;
function renderBanner() {
  const bs = [...liveRows("lidis"), ...liveRows("fournisseur")];
  $("promo").classList.toggle("hidden", !bs.length || !index.length);
  $("car").innerHTML = bs.map(b => {
    const k = (b.type || "").toLowerCase() === "fournisseur" ? "fournisseur" : "lidis", u = safeLink(b.lien);
    const img = banImgs.get((b.image || "").toLowerCase().replace(/\.(jpe?g|png)$/, ""));
    const inner = img ? `<img src="${img}" alt="${esc(b.titre)}">`
      : `<div class="k">${k === "lidis" ? "Info LIDIS" : "Partenaire fournisseur"}</div><h2>${esc(b.titre)}</h2>${b.texte ? `<p>${esc(b.texte)}</p>` : ""}`;
    const cls = `slide ${k}${img ? " pic" : ""}`;
    return u ? `<a class="${cls}" href="${esc(u)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="${cls}">${inner}</div>`;
  }).join("");
  $("dots").innerHTML = bs.length > 1 ? bs.map((_, i) => `<i class="${i ? "" : "on"}"></i>`).join("") : "";
  clearInterval(bTimer); bIdx = 0;
  if (bs.length > 1) bTimer = setInterval(() => {
    if (Date.now() - bTouched < 8000 || document.hidden) return; // pause après un geste de l'utilisateur
    const c = $("car"); if (!c.children.length) return;
    bIdx = (Math.round(c.scrollLeft / Math.max(1, c.clientWidth)) + 1) % c.children.length;
    c.scrollTo({ left: c.children[bIdx].offsetLeft - c.offsetLeft, behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
  }, 5000);
}
for (const ev of ["touchstart", "pointerdown", "wheel"]) $("car").addEventListener(ev, () => { bTouched = Date.now(); }, { passive: true });
$("car").addEventListener("scroll", () => { const c = $("car"), i = Math.round(c.scrollLeft / Math.max(1, c.clientWidth)); [...$("dots").children].forEach((d, j) => d.classList.toggle("on", i === j)); }, { passive: true });

/* ---------- pop-up nouveautés ---------- */
function maybeNews(auto) {
  computeOld();
  const seen = +ls.get("seenAt") || Date.now() - C.newDays * DAY;
  const fresh = index.filter(f => shown(f) && stamp(f) > (auto ? seen : Date.now() - C.newDays * DAY)).sort((a, b) => stamp(b) - stamp(a));
  const msgs = liveRows("message"), key = msgs.map(m => m.titre + m.texte).join("|"), msgNew = msgs.length && key !== ls.get("seenMsg");
  const ret = retoursFor(auto);
  if (auto && !fresh.length && !msgNew && !ret.length) return;
  if (!$("viewer").classList.contains("hidden")) return;
  let h = retoursHtml(ret) + msgs.map(m => `<div class="quote">${m.titre ? `<b>${esc(m.titre)}</b>` : ""}${esc(m.texte)}</div>`).join("");
  const item = f => `<li><button data-open="${esc(f.id)}">${esc(title(f.name))}<small>${esc(lab(f))} · ${esc(fmtDay(stamp(f)))}</small></button></li>`;
  h += fresh.length ? `<p><b>${fresh.length} nouveau${fresh.length > 1 ? "x" : ""} document${fresh.length > 1 ? "s" : ""}</b></p><ul class="nl">${fresh.slice(0, 5).map(item).join("")}</ul>`
    + (fresh.length > 5 ? `<details class="more"><summary>Voir les ${fresh.length - 5} autres</summary><ul class="nl">${fresh.slice(5, 40).map(item).join("")}</ul></details>` : "")
    : (msgs.length || ret.length ? "" : "<p>Aucun nouveau document cette semaine.</p>");
  $("mBody").innerHTML = h; $("ov").classList.remove("hidden");
  document.querySelector(".modal").scrollTop = 0; $("ok").focus({ preventScroll: true });
  $("ov").dataset.key = key;
}
function closeNews() { retoursVus(); ls.set("seenAt", String(Date.now())); ls.set("seenMsg", $("ov").dataset.key || ""); $("ov").classList.add("hidden"); }
$("ok").onclick = closeNews;
$("mBody").addEventListener("click", e => { if (e.target.closest("[data-open]")) closeNews(); });
const showNews = () => { maybeNews(false); newsSee(newsKeys()); };
$("newsBtn").onclick = showNews;

/* ---------- lecteur PDF hors connexion ---------- */
let vDoc = null, vNum = 0, vZoom = 1, vObs = null, vRatio = 1.414, vRendered = new Map(), vUrl = null, vFile = null, vCur = 1, vStart = 1, vBlob = null;
async function openDoc(id, page = 1) {
  const f = index.find(x => x.id === id); if (!f) return;
  const blob = have.has(id) ? await get("files", id) : null; vBlob = blob;
  if (!blob) { alert2("Ce document n'est pas encore dans la tablette. Faites une mise à jour en Wi-Fi."); return; }
  track("document", f);
  vFile = f; vCur = vStart = page; $("vShare").classList.toggle("hidden", f.mime.startsWith("image/")); showVStock();
  noteLast(id, page); newsSee([docKey(f)]);
  $("viewer").classList.remove("hidden"); $("vTitle").textContent = title(f.name); $("pages").innerHTML = '<p style="color:#fff;text-align:center">Ouverture…</p>';
  document.body.style.overflow = "hidden"; vZoom = 1; history.pushState({ v: 1 }, "");
  $("viewer").classList.remove("flipm"); $("pages").classList.remove("flip", "zoomed");
  if (f.mime.startsWith("image/")) { vUrl = URL.createObjectURL(blob); $("pages").innerHTML = `<img src="${vUrl}" alt="" style="display:block;max-width:100%;margin:auto">`; $("vInfo").textContent = ""; return; }
  const goStart = () => { if (vStart > 1 || vFlip) goPage(vStart, true); showPage(); };
  // Document déjà ouvert une fois : on affiche tout de suite les pages gardées en cache, pendant que le PDF se charge
  const info = pInfo()[id], known = info && info.m === f.md5;
  if (known) { vNum = info.n; vRatio = info.r; layout(); goStart(); }
  try {
    const doc = await pdfFrom(blob, "view");
    if (vFile !== f) { doc.destroy(); return; } // fermé entre-temps
    vDoc = doc;
    const p1 = await vDoc.getPage(1), v = p1.getViewport({ scale: 1 });
    const r = v.height / v.width, changed = !known || vNum !== vDoc.numPages || Math.abs(r - vRatio) > 0.001;
    vNum = vDoc.numPages; vRatio = r; savePInfo(id, f.md5, vNum, r);
    if (changed) { layout(); goStart(); } else { vMiss.clear(); schedule(); }
  } catch (e) { if (vFile === f) $("pages").innerHTML = '<p style="color:#fff;text-align:center">Impossible d\'ouvrir ce document.</p>'; }
}
// Nombre de pages et format de chaque PDF déjà ouvert (pour l'afficher sans attendre)
const pInfo = () => { try { return JSON.parse(ls.get("pinfo") || "{}"); } catch (e) { return {}; } };
function savePInfo(id, m, n, r) { const o = pInfo(); o[id] = { m, n, r }; ls.set("pinfo", JSON.stringify(o)); }
// Les pages sont dans un conteneur #pgw, que le geste de zoom agrandit en direct avant le nouveau rendu.
const pgs = () => { const w = $("pgw"); return w ? w.querySelectorAll(".pg") : []; };
/* Mode « Feuilleter » (façon Calaméo) : une page par écran, on tourne les pages d'un glissement du doigt
   (ou avec les flèches ‹ ›). Tablette à l'horizontale : deux pages côte à côte, comme un catalogue ouvert.
   Mode « Défiler » : les pages les unes sous les autres, comme avant. Le choix est gardé dans la tablette. */
let vFlip = ls.get("flip") === "1"; // « Défiler » par défaut ; chaque commercial peut choisir « Feuilleter »
const pgMid = el => vFlip ? el.closest(".sh").offsetLeft + el.offsetLeft + el.offsetWidth / 2 : el.offsetTop + el.offsetHeight / 2;
const viewMid = box => vFlip ? box.scrollLeft + box.clientWidth / 2 : box.scrollTop + box.clientHeight / 2;
const sheets = () => { const w = $("pgw"); return w && vFlip ? w.children : []; };
function layout() {
  if (!vNum) return;
  const box = $("pages"), keepTop = box.scrollTop / Math.max(1, box.scrollHeight);
  if (vObs) vObs.disconnect(); vRendered.clear(); vGen++;
  box.classList.toggle("flip", vFlip); box.classList.toggle("zoomed", vZoom > 1.01); $("viewer").classList.toggle("flipm", vFlip);
  $("vMode").innerHTML = trait(vFlip ? '<path d="M10 5h28v16H10zM10 27h28v16H10z"/>' : '<path d="M24 12c-5-4-11-5-19-5v30c8 0 14 1 19 5 5-4 11-5 19-5V7c-8 0-14 1-19 5zM24 12v30"/>') + `<span>${vFlip ? "Défiler" : "Feuilleter"}</span>`;
  $("vMode").setAttribute("aria-label", vFlip ? "Lire en faisant défiler les pages" : "Feuilleter le catalogue page par page");
  const pg = (n, w) => `<div class="pg" data-p="${n}" style="width:${w}px;height:${Math.round(w * vRatio)}px"><span class="n">${n}</span></div>`;
  if (vFlip) {
    const bw = box.clientWidth, bh = box.clientHeight - 20;
    // Deux pages côte à côte si l'écran est en largeur et que les pages sont plus hautes que larges
    const spread = vNum > 2 && vRatio > 1 && bw > bh * 1.15;
    const w = Math.max(120, Math.min(spread ? (bw - 30) / 2 : bw - 20, bh / vRatio, 1100)) * vZoom;
    const groups = []; if (spread) { groups.push([1]); for (let n = 2; n <= vNum; n += 2) groups.push(n + 1 <= vNum ? [n, n + 1] : [n]); } else for (let n = 1; n <= vNum; n++) groups.push([n]);
    box.innerHTML = `<div id="pgw">${groups.map((g, i) => `<div class="sh${g.length > 1 ? " dbl" : ""}" data-s="${i}" style="min-width:${bw}px"><div class="shi">${g.map(n => pg(n, w)).join("")}</div></div>`).join("")}</div>`;
    goPage(vCur, true);
  } else {
    const w = Math.min(box.clientWidth - 20, 1100) * vZoom;
    box.innerHTML = `<div id="pgw">${Array.from({ length: vNum }, (_, i) => pg(i + 1, w)).join("")}</div>`;
    box.scrollTop = keepTop * box.scrollHeight;
  }
  vWant.clear(); vMiss.clear(); turnFx(); navState();
  vObs = new IntersectionObserver(es => {
    for (const e of es) { const n = +e.target.dataset.p; if (e.isIntersecting) vWant.add(n); else vWant.delete(n); }
    schedule();
  }, { root: box, rootMargin: vFlip ? "400px 1600px" : "2400px 400px" });
  for (const el of pgs()) vObs.observe(el);
}
// Va à la page n (feuilleter : la double page qui la contient)
function goPage(n, now) {
  const box = $("pages"), el = pgs()[Math.max(1, Math.min(vNum, n)) - 1]; if (!el) return;
  if (!vFlip) { box.scrollTop = el.offsetTop; return; }
  const sh = el.closest(".sh"), left = sh.offsetLeft + Math.max(0, (sh.offsetWidth - box.clientWidth) / 2);
  if (now) box.scrollLeft = left; else box.scrollTo({ left, behavior: "smooth" });
}
// Page suivante / précédente (d = +1 ou -1)
function turn(d) {
  if (!vNum) return;
  if (!vFlip) { const box = $("pages"); box.scrollBy({ top: d * box.clientHeight * 0.9, behavior: "smooth" }); return; }
  const list = [...sheets()], i = list.findIndex(sh => [...sh.querySelectorAll(".pg")].some(p => +p.dataset.p === vCur));
  const sh = list[Math.max(0, Math.min(list.length - 1, i + d))]; if (sh) goPage(+sh.querySelector(".pg").dataset.p);
}
// Effet de page qui tourne pendant le glissement (en 3D, sans toucher aux pages au repos)
let fxRaf = 0;
function turnFx() {
  fxRaf = 0;
  const box = $("pages"), bw = box.clientWidth;
  for (const sh0 of sheets()) {
    const d = vZoom > 1.01 ? 0 : (sh0.offsetLeft - box.scrollLeft) / Math.max(1, bw), sh = sh0.firstElementChild; // l'intérieur bouge, pas la cible d'aimantation
    if (Math.abs(d) < 0.003 || Math.abs(d) > 1.2) { if (sh.style.transform) { sh.style.transform = ""; sh.style.opacity = ""; } continue; }
    sh.style.transformOrigin = d > 0 ? "left center" : "right center";
    sh.style.transform = `perspective(1400px) rotateY(${(-d * 28).toFixed(2)}deg) scale(${(1 - Math.abs(d) * 0.06).toFixed(3)})`;
    sh.style.opacity = (1 - Math.abs(d) * 0.35).toFixed(3);
  }
}
function navState() {
  $("vPrev").classList.toggle("off", vCur <= 1);
  const last = sheets().length ? +[...sheets()].pop().querySelector(".pg").dataset.p : vNum;
  $("vNext").classList.toggle("off", vCur >= last);
}
// Zoom sur un point de l'écran (x, y dans la zone de lecture) : ce point reste sous le doigt.
function zoomTo(z, x, y) {
  if (!vDoc) return;
  const box = $("pages"); z = Math.max(1, Math.min(4, z));
  if (x == null) { x = box.clientWidth / 2; y = box.clientHeight / 2; }
  const fx = (box.scrollLeft + x) / Math.max(1, box.scrollWidth), fy = (box.scrollTop + y) / Math.max(1, box.scrollHeight);
  vZoom = z; layout();
  box.scrollLeft = fx * box.scrollWidth - x; box.scrollTop = fy * box.scrollHeight - y;
}
{
  const box = $("pages"); let pinch = null, lastTap = 0, tapXY = null, moved = false;
  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  box.addEventListener("touchstart", e => {
    moved = false;
    if (e.touches.length === 2 && vDoc) {
      const [a, b] = e.touches, r = box.getBoundingClientRect();
      pinch = { d0: dist(a, b), x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top, s: 1 };
      const w = $("pgw"); if (w) w.style.transformOrigin = `${box.scrollLeft + pinch.x}px ${box.scrollTop + pinch.y}px`;
      e.preventDefault();
    }
  }, { passive: false });
  box.addEventListener("touchmove", e => {
    moved = true;
    if (pinch && e.touches.length === 2) {
      pinch.s = Math.max(1 / vZoom, Math.min(4 / vZoom, dist(e.touches[0], e.touches[1]) / pinch.d0));
      const w = $("pgw"); if (w) w.style.transform = `scale(${pinch.s})`;
      e.preventDefault();
    }
  }, { passive: false });
  box.addEventListener("touchend", e => {
    if (pinch && e.touches.length < 2) {
      const w = $("pgw"); if (w) w.style.transform = "";
      const p = pinch; pinch = null; if (Math.abs(p.s - 1) > 0.03) zoomTo(vZoom * p.s, p.x, p.y);
      return;
    }
    // Double tape : zoom avant / retour
    if (!moved && e.changedTouches.length === 1 && vDoc) {
      const t = e.changedTouches[0], r = box.getBoundingClientRect(), x = t.clientX - r.left, y = t.clientY - r.top, now = Date.now();
      if (now - lastTap < 320 && tapXY && Math.hypot(x - tapXY[0], y - tapXY[1]) < 40) { clearTimeout(box._tap); zoomTo(vZoom > 1.2 ? 1 : 2.5, x, y); lastTap = 0; }
      else { lastTap = now; tapXY = [x, y]; box._touch = now; if (vStockOk()) { const cx = t.clientX, cy = t.clientY; clearTimeout(box._tap); box._tap = setTimeout(() => productTap(cx, cy), 330); } }
    }
  });
  // Souris (ordinateur) : un clic sur un produit d'un document affiche son stock
  box.addEventListener("click", e => { if (Date.now() - (box._touch || 0) > 800 && vStockOk()) productTap(e.clientX, e.clientY); });
  // Pincement du pavé tactile sur ordinateur (Ctrl + molette)
  let wz = null;
  let wt = 0;
  box.addEventListener("wheel", e => {
    if (!e.ctrlKey && vFlip && vNum && vZoom <= 1.01) {
      const dv = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY; e.preventDefault();
      if (Math.abs(dv) > 4 && Date.now() - wt > 450) { wt = Date.now(); turn(dv > 0 ? 1 : -1); }
      return;
    }
    if (!e.ctrlKey || !vDoc) return;
    e.preventDefault();
    const r = box.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    wz = (wz || vZoom) * Math.exp(-e.deltaY * 0.01);
    clearTimeout(box._wt); box._wt = setTimeout(() => { zoomTo(wz, x, y); wz = null; }, 120);
  }, { passive: false });
  // iPhone / iPad : empêche le zoom de toute la page pendant la lecture
  for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, e => { if (!$("viewer").classList.contains("hidden")) e.preventDefault(); }, { passive: false });
}
/* Cache des pages déjà affichées (images JPEG à la taille de l'écran) : une page vue une fois
   s'affiche ensuite instantanément, sans repasser par le décodage du PDF. */
const PAGE_CACHE = TEST ? "lidis-test-pages" : "lidis-pages", PAGE_MAX = 1200;
const keyFor = (f, n, w) => `/_page/${f.id}/${f.md5 || ""}/${n}/${Math.round(w)}`;
const pageKey = (n, w) => vFile ? keyFor(vFile, n, w) : "";
async function pageFromCache(n, w) {
  try { if (!self.caches || vZoom !== 1) return null; const c = await caches.open(PAGE_CACHE), r = await c.match(pageKey(n, w)); return r ? await r.blob() : null; } catch (e) { return null; }
}
let pageSaves = 0;
function pageToCache(n, w, cv, key) {
  if (!self.caches || (!key && vZoom !== 1)) return;
  key = key || pageKey(n, w);
  cv.toBlob(async b => {
    try {
      if (!b) return; const c = await caches.open(PAGE_CACHE);
      await c.put(key, new Response(b, { headers: { "Content-Type": "image/jpeg" } }));
      if (++pageSaves % 40 === 0) { const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - PAGE_MAX))) await c.delete(k); }
    } catch (e) {}
  }, "image/jpeg", 0.85);
}

/* Rendu des pages, une à la fois, la plus proche du centre de l'écran d'abord :
   1er passage rapide (résolution écran standard), puis passage net (écran haute densité). */
const vWant = new Set(), vMiss = new Set(); let vBusy = false, vGen = 0;
function schedule() {
  if (vBusy || !vNum) return;
  const box = $("pages"), mid = viewMid(box), span = vFlip ? box.clientWidth : box.clientHeight, list = pgs(), hd = (window.devicePixelRatio || 1) > 1.1;
  let best = 0, bq = 0, bd = Infinity;
  for (const n of vWant) {
    const q = vRendered.get(n) || 0, target = hd ? 2 : 1; if (q >= target) continue;
    if (!vDoc && vMiss.has(n)) continue; // pas en cache : attend le chargement du PDF
    const el = list[n - 1]; if (!el) continue;
    const d = Math.abs(pgMid(el) - mid) + (q ? span : 0);
    if (d < bd) { bd = d; best = n; bq = q + 1; }
  }
  if (best) drawPage(best, bq);
}
async function drawPage(n, q) {
  const el = pgs()[n - 1]; if (!el) return;
  vBusy = true; const gen = vGen;
  try {
    const w = el.clientWidth, hd = (window.devicePixelRatio || 1) > 1.1;
    if (!vRendered.get(n)) {
      const b = await pageFromCache(n, w);
      if (b && gen === vGen && pgs()[n - 1] === el) {
        const img = new Image(); img.src = URL.createObjectURL(b); img.alt = "";
        try { await img.decode(); } catch (e) {}
        if (gen === vGen && pgs()[n - 1] === el) {
          el.style.height = Math.round(w * img.naturalHeight / img.naturalWidth) + "px";
          el.innerHTML = ""; el.appendChild(img); vRendered.set(n, 2); setTimeout(() => URL.revokeObjectURL(img.src), 1000);
          return;
        }
      }
    }
    if (!vDoc) { vMiss.add(n); return; }
    const page = await vDoc.getPage(n), v0 = page.getViewport({ scale: 1 });
    let sc = w / v0.width * (q === 2 ? Math.min(window.devicePixelRatio || 1, 2) : 1);
    const area = v0.width * v0.height * sc * sc; if (area > 6e6) sc *= Math.sqrt(6e6 / area); // limite mémoire au fort zoom
    const v = page.getViewport({ scale: sc });
    el.style.height = Math.round(w * v0.height / v0.width) + "px";
    const cv = document.createElement("canvas"); cv.width = v.width; cv.height = v.height;
    await page.render({ canvasContext: cv.getContext("2d", { alpha: false }), viewport: v }).promise;
    if (gen !== vGen || pgs()[n - 1] !== el) return; // la mise en page a changé (zoom) pendant le rendu
    el.innerHTML = ""; el.appendChild(cv); vRendered.set(n, q);
    if (q === 2 || !hd) pageToCache(n, w, cv);
  } catch (e) {
    if (gen === vGen) vRendered.set(n, 9); // page illisible : on n'insiste pas
  } finally {
    vBusy = false;
    if (gen === vGen) trimPages();
    setTimeout(schedule, 0);
  }
}
// Tâches de fond après une mise à jour, dans l'ordre d'utilité, en pause pendant la lecture d'un document
let bgRunning = false, bgAgain = false;
async function background() {
  if (bgRunning) { bgAgain = true; return; }
  bgRunning = true;
  try {
    do {
      bgAgain = false;
      try { await makeThumbs(); render(); } catch (e) {}
      if (!syncing) progress(null, stateText());
      try { await prewarm(); } catch (e) {}
      try { await prewarm(true); } catch (e) {}
      try { await indexText(); textCache = null; } catch (e) {}
    } while (bgAgain);
  } finally { bgRunning = false; }
}

// Prépare en tâche de fond les premières pages de chaque document (hors fiches techniques) :
// à l'ouverture, la couverture s'affiche aussitôt.
async function prewarm(deep = false) {
  if (!window.pdfjsLib || !self.caches) return;
  if (deep) { // 2e passage : seulement s'il reste de la place dans la tablette
    try { const e = await navigator.storage.estimate(); if (e.quota && e.quota - e.usage < 6e8) return; } catch (x) {}
  }
  const w = Math.min(window.innerWidth - 20, 1100), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const c = await caches.open(PAGE_CACHE);
  const list = index.filter(f => shown(f) && f.cat !== "fiches" && f.mime === "application/pdf" && have.has(f.id)).sort((a, b) => ord(a) - ord(b) || stamp(b) - stamp(a));
  // Pages préparées : d'abord les premières de chaque document, puis (2e passage) la Mise en avant et les offres
  // en entier, et le début des catalogues et des books
  const upTo = f => !deep ? (f.cat === "catalogues" || f.cat === "destockage" ? 4 : 2)
    : f.cat === "destockage" ? 60 : f.cat === "offres" ? 8 : f.cat === "catalogues" ? 16 : 6;
  for (const f of list) {
    const info = pInfo()[f.id], max = Math.min(upTo(f), info && info.m === f.md5 ? info.n : upTo(f));
    const pages = Array.from({ length: max }, (_, k) => k + 1);
    if (info && info.m === f.md5 && (await Promise.all(pages.map(n => c.match(keyFor(f, n, w))))).every(Boolean)) continue;
    await waitViewerClosed();
    let doc;
    try {
      doc = await pdfFrom(await get("files", f.id), "bg");
      const p1 = await doc.getPage(1), v1 = p1.getViewport({ scale: 1 });
      savePInfo(f.id, f.md5, doc.numPages, v1.height / v1.width);
      for (const n of pages.filter(n => n <= doc.numPages)) {
        if (await c.match(keyFor(f, n, w))) continue;
        await waitViewerClosed();
        const page = await doc.getPage(n), v0 = page.getViewport({ scale: 1 });
        let sc = w / v0.width * dpr; const area = v0.width * v0.height * sc * sc; if (area > 6e6) sc *= Math.sqrt(6e6 / area);
        const v = page.getViewport({ scale: sc }), cv = document.createElement("canvas"); cv.width = v.width; cv.height = v.height;
        await page.render({ canvasContext: cv.getContext("2d", { alpha: false }), viewport: v }).promise;
        await new Promise(ok => { pageToCache(n, w, cv, keyFor(f, n, w)); setTimeout(ok, 50); });
        page.cleanup();
      }
    } catch (e) {} finally { if (doc) doc.destroy(); }
  }
}

// Libère la mémoire des pages éloignées (gros catalogues)
function trimPages() {
  const keep = vZoom > 1.5 ? 4 : 10;
  if (vRendered.size <= keep) return;
  const box = $("pages"), mid = viewMid(box), list = pgs();
  const far = [...vRendered.keys()].filter(k => !vWant.has(k)).map(k => [k, list[k - 1]]).filter(x => x[1]).sort((a, b) => Math.abs(pgMid(b[1]) - mid) - Math.abs(pgMid(a[1]) - mid));
  for (const [k, node] of far.slice(0, vRendered.size - keep)) { vRendered.delete(k); node.innerHTML = `<span class="n">${k}</span>`; }
}
function showPage() { if (vNum) $("vInfo").textContent = `p. ${vCur} / ${vNum}`; }
let sp; $("pages").addEventListener("scroll", () => {
  if (vFlip && !fxRaf) fxRaf = requestAnimationFrame(turnFx);
  clearTimeout(sp); sp = setTimeout(() => {
    if (!vNum || !vFile) return;
    const box = $("pages"); let n = 1;
    if (vFlip) { const m = viewMid(box); let bd = Infinity; for (const sh of sheets()) { const d = Math.abs(sh.offsetLeft + sh.offsetWidth / 2 - m); if (d < bd) { bd = d; n = +sh.querySelector(".pg").dataset.p; } } }
    else { const y = box.scrollTop + box.clientHeight / 3; for (const el of pgs()) { if (el.offsetTop <= y) n = +el.dataset.p || n; else break; } }
    if (n !== vCur) { vCur = n; showPage(); navState(); noteLast(vFile.id, n); }
  }, 150);
}, { passive: true });
// Partager la page affichée (image), par e-mail ou messagerie, via le menu de partage de l'appareil
// Sur tablette et téléphone : menu de partage de l'appareil (Gmail, Outlook, WhatsApp…).
// Sur ordinateur : copier l'image (à coller dans un e-mail avec Ctrl+V / Cmd+V) ou la télécharger.
// Tablettes Android en « version ordinateur » (Chrome, Samsung Internet…) : l'agent ne dit plus Android,
// on les reconnaît à leur écran tactile comme pointeur principal et au partage natif.
const isDesktop = () => !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  && !(navigator.maxTouchPoints > 0 && navigator.share && window.matchMedia && matchMedia("(pointer: coarse)").matches);
async function renderShare(type) {
  const n = vCur, name = title(vFile.name);
  const page = await vDoc.getPage(n), v0 = page.getViewport({ scale: 1 }), v = page.getViewport({ scale: 1600 / v0.width });
  const cv = document.createElement("canvas"); cv.width = v.width; cv.height = v.height;
  const cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: cx, viewport: v }).promise;
  const blob = await new Promise(r => cv.toBlob(r, type, 0.88));
  return { n, name, blob, fname: `${name.replace(/[^\w\u00C0-\u017F -]+/g, "")} - page ${n}.${type === "image/png" ? "png" : "jpg"}` };
}
function download(blob, fname) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = fname; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
const docFile = () => new File([vBlob], enAvant(vFile.name).replace(/[^\w\u00C0-\u017F .-]+/g, "") || "catalogue.pdf", { type: vFile.mime });
/* Lien en ligne (Calaméo…) d'un document : description du PDF sur le Drive, sinon config.js ou lignes « calameo » du Sheet, titre = nom du document (ou son début), lien = adresse */
// Le Drive ajoute parfois du HTML à la description (« …?authid=xxx<br /> ») : le lien s'arrête avant la balise
const premierLien = t => ((t || "").replace(/&amp;/g, "&").match(/https?:\/\/[^\s<>"']+/) || [""])[0];
function webLink(f) {
  const lu = premierLien(f.link); // relu ici aussi : les tablettes déjà synchronisées ont gardé l'ancien lien
  if (lu) return safeLink(unwrapLink(lu)); // lien collé dans la description du PDF sur le Drive (https seulement)
  const n = nrm(nom(f.name)).trim(), vu = nrm(title(f.name)).trim();
  const r = [...liveRows("calameo"), ...liveRows("lien"), ...((window.LIDIS_CONFIG || {}).liensEnLigne || []).filter(r => !r.drive)].find(r => { const t = nrm(r.titre || "").trim(); return t && /^https?:\/\//i.test(r.lien || "") && (n.startsWith(t) || vu.startsWith(t)); });
  return r ? safeLink(unwrapLink(r.lien.trim())) : "";
}
// Adresse montrée au client : l'adresse courte LIDIS (config.js, champ « court ») si elle mène à ce catalogue, sinon le lien complet
const livreId = u => (/calameo\.com\/(?:read|books)\/(\w+)/i.exec(u || "") || ["", u])[1];
function clientLink(f) {
  const u = webLink(f), r = u && (C.liensEnLigne || []).find(r => r.court && livreId(r.lien) === livreId(u));
  return r ? "https://espacecommercial.lidis.fr/" + r.court : u;
}
// Lien collé depuis un e-mail filtré par Mailinblack (…/securelink/?url=…&key=…) : on retrouve le vrai lien
function unwrapLink(u) {
  try {
    const x = new URL(u.replace(/&amp;/g, "&"));
    if (/mailinblack\./i.test(x.hostname) && x.searchParams.get("key")) {
      const k = x.searchParams.get("key").replace(/-/g, "+").replace(/_/g, "/"), j = JSON.parse(atob(k + "===".slice((k.length + 3) % 4)));
      if (j && /^https?:\/\//i.test(j.url || "")) return j.url;
    }
  } catch (e) {}
  return u;
}
/* ---------- Envoi de plusieurs liens en ligne (Calaméo) avec un e-mail pré-rédigé ---------- */
// Rangés comme les rayons : par rubrique, puis l'ordre choisi dans le Sheet, puis l'alphabet (jamais par date : l'ordre ne bouge pas)
const epingle = (a, b) => { const x = pinRank(a), y = pinRank(b); return x === y ? 0 : x - y; };
const linkDocs = () => index.filter(f => shown(f) && f.mime === "application/pdf" && webLink(f))
  .sort((a, b) => ord(a) - ord(b) || lab(a).localeCompare(lab(b)) || epingle(a, b) || title(a.name).localeCompare(title(b.name), "fr", { numeric: true }));
function linksMail(sel) {
  const fs = linkDocs().filter(f => sel.has(f.id)), sig = ls.get("sig") || "";
  const subject = fs.length === 1 ? `LIDIS : ${title(fs[0].name)}` : "LIDIS : nos catalogues en ligne";
  // bloc = la partie qui change avec les cases cochées ; sans case cochée, une consigne à la place des liens (l'envoi reste bloqué)
  const bloc = !fs.length ? "[Cochez un catalogue ci-dessus : son lien se mettra ici]" : `${fs.length > 1 ? "Voici les catalogues LIDIS dont nous avons parlé, à consulter en ligne :" : "Voici le catalogue LIDIS dont nous avons parlé, à consulter en ligne :"}\n\n`
    + fs.map(f => `${title(f.name)}\n${clientLink(f)}`).join("\n\n");
  const body = `Bonjour,\n\n${bloc}\n\nJe reste à votre disposition pour toute question ou pour passer commande.\n\nBien cordialement,\n${sig}`.trimEnd() + "\n";
  return { subject, body, bloc, fs };
}
function linksMenu(pre) {
  const docs = linkDocs(), sel = new Set(pre && docs.some(f => f.id === pre) ? [pre] : []), desk = isDesktop();
  let subEdited = false, bodyEdited = false, bloc = "";
  $("mt").textContent = "Envoyer des liens";
  $("mBody").innerHTML = docs.length ? `<p class="foot" style="margin:0 0 8px">Cochez les catalogues à envoyer : le client reçoit des liens légers à consulter en ligne, sans pièce jointe.</p>
    ${[...new Set(docs.map(lab))].map(r => `<fieldset class="lkg"><legend>${esc(r)}</legend><div>${docs.filter(f => lab(f) === r).map(f => `<label class="lk"><input type="checkbox" value="${esc(f.id)}"${sel.has(f.id) ? " checked" : ""}><span>${esc(title(f.name))}</span></label>`).join("")}</div></fieldset>`).join("")}
    <div class="lkbar hidden" id="lkBar"><button type="button" id="lkZero">Tout décocher</button><button type="button" class="primary" id="lkGo"></button></div>
    <h3 class="shh" id="lkSuite">Votre signature <small>(gardée pour les prochains envois)</small></h3>
    <input id="lkSig" class="lkin" placeholder="Prénom Nom, LIDIS, téléphone" value="${esc(ls.get("sig") || "")}">
    <h3 class="shh">Objet</h3><input id="lkSub" class="lkin">
    <h3 class="shh">Message <small>(modifiable)</small></h3><textarea id="lkBody" class="lkta" rows="10"></textarea>
    <div class="shopts"><button class="primary" id="lkMail">Ouvrir dans la messagerie</button>${!desk && navigator.share ? '<button id="lkShare">Envoyer par une autre appli</button>' : ""}<button id="lkCopy">Copier le texte</button></div>
    <p id="lkMsg" class="shmsg"></p>`
    : `<p>Aucun catalogue n'a encore de lien en ligne.</p><p class="foot">Pour en ajouter un : sur le Drive, clic droit sur le PDF › Informations sur le fichier › Description, collez-y le lien Calaméo, puis faites « Mettre à jour ».</p>`;
  $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden"); document.querySelector(".modal").scrollTop = 0;
  $("ok").textContent = "Fermer";
  $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").textContent = "C'est noté"; $("ok").onclick = closeNews; };
  if (!docs.length) return;
  const msg = t => { $("lkMsg").textContent = t; };
  // Message déjà retouché : on garde le texte du commercial et on ne met à jour que les liens (ajoutés à la fin s'il les a effacés)
  const fill = () => {
    const m = linksMail(sel), b = $("lkBody");
    if (!subEdited) $("lkSub").value = m.subject;
    if (!bodyEdited) b.value = m.body;
    else if (m.bloc !== bloc) {
      if (b.value.includes(bloc)) b.value = b.value.replace(bloc, () => m.bloc);
      else if (m.fs.length) b.value = b.value.trimEnd() + "\n\n" + m.bloc + "\n";
    }
    bloc = m.bloc;
    $("lkBar").classList.toggle("hidden", !sel.size);
    $("lkGo").textContent = `Voir le message (${sel.size})`;
  };
  fill();
  $("mBody").querySelectorAll(".lk input").forEach(c => c.onchange = () => { c.checked ? sel.add(c.value) : sel.delete(c.value); fill(); });
  $("lkZero").onclick = () => { sel.clear(); $("mBody").querySelectorAll(".lk input").forEach(c => { c.checked = false; }); fill(); };
  $("lkGo").onclick = () => $("lkSuite").scrollIntoView({ behavior: "smooth", block: "start" });
  $("lkSig").oninput = () => { ls.set("sig", $("lkSig").value.trim()); fill(); };
  $("lkBody").oninput = () => { bodyEdited = true; };
  $("lkSub").oninput = () => { subEdited = true; };
  const ready = () => { if (!sel.size) { msg("Cochez au moins un catalogue."); return false; } return true; };
  const done = how => linksMail(sel).fs.forEach(f => track("partage", f, "lien en ligne (" + how + ")"));
  $("lkMail").onclick = () => { if (!ready()) return;
    location.href = "mailto:?subject=" + encodeURIComponent($("lkSub").value) + "&body=" + encodeURIComponent($("lkBody").value);
    done("mail"); msg("Votre messagerie s'ouvre avec le message prêt : ajoutez l'adresse du client et envoyez."); };
  if ($("lkShare")) $("lkShare").onclick = async () => { if (!ready()) return;
    try { await navigator.share({ title: $("lkSub").value, text: $("lkBody").value }); done("partage"); msg("Message envoyé."); } catch (e) { if (!e || e.name !== "AbortError") msg("Envoi impossible sur cet appareil."); } };
  $("lkCopy").onclick = async () => { if (!ready()) return;
    try { await navigator.clipboard.writeText($("lkBody").value); done("copie"); msg("Texte copié : collez-le dans votre e-mail."); } catch (e) { msg("Copie impossible : sélectionnez le texte du message."); } };
}
$("linksBtn").onclick = () => linksMenu();

function shareMenu() {
  const desk = isDesktop(), sz = vFile.size || (vBlob && vBlob.size) || 0, big = sz > 20 * 1048576, url = clientLink(vFile);
  $("mt").textContent = "Partager";
  $("mBody").innerHTML = `<p><b>${esc(title(vFile.name))}</b></p>
    ${url ? `<h3 class="shh">Lien du catalogue en ligne <small>(Calaméo, léger)</small></h3>
    <div class="shopts"><button class="primary" id="shLink">${desk ? "Copier le lien" : "Envoyer le lien"}</button><button id="shLinks">Plusieurs catalogues + mail rédigé</button></div>` : ""}
    <h3 class="shh">Tout le catalogue <small>(PDF · ${mb(sz)})</small></h3>
    ${big ? `<p class="shwarn">Attention : ${mb(sz)}, c'est trop lourd pour la plupart des messageries (limite de 20 à 25 Mo). Le client risque de ne pas le recevoir : ${url ? "envoyez plutôt le lien ci-dessus." : "préférez l'envoi des pages utiles."}</p>` : ""}
    <div class="shopts"><button class="${url ? "" : "primary"}" id="shDoc">${desk ? "Télécharger le catalogue (PDF)" : "Envoyer le catalogue"}</button></div>
    <h3 class="shh">Cette page seulement <small>(page ${vCur}, en image)</small></h3>
    <div class="shopts">${desk ? `<button id="shCopy">Copier la page</button><button id="shDl">Télécharger la page</button>` : `<button id="shPage">Envoyer la page</button>`}</div>
    ${desk ? `<p class="foot" style="margin:12px 0 0">Joignez le PDF ou l'image téléchargés à votre e-mail. Une page copiée se colle directement dans le message avec Ctrl + V (Cmd + V sur Mac).</p>` : ""}
    <p id="shMsg" class="shmsg"></p>`;
  $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden"); document.querySelector(".modal").scrollTop = 0;
  $("ok").textContent = "Fermer";
  $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").textContent = "C'est noté"; $("ok").onclick = closeNews; };
  const msg = t => { $("shMsg").textContent = t; };
  if ($("shLinks")) $("shLinks").onclick = () => linksMenu(vFile.id);
  if ($("shLink")) $("shLink").onclick = async () => {
    const name = title(vFile.name), text = name + " (LIDIS) : " + url;
    try {
      if (!desk && navigator.share) { await navigator.share({ title: name, text: name + " (LIDIS)", url }); track("partage", vFile, "lien en ligne"); return msg("Lien envoyé."); }
      await navigator.clipboard.writeText(text); track("partage", vFile, "lien en ligne (copie)"); msg("Lien copié : collez-le dans votre e-mail (Ctrl + V ou Cmd + V).");
    } catch (e) { if (!e || e.name !== "AbortError") msg("Lien : " + url); }
  };
  $("shDoc").onclick = async () => {
    if (!vBlob) return msg("Document indisponible.");
    const f = docFile();
    if (desk) { download(vBlob, f.name); track("partage", vFile, "catalogue entier (téléchargement)"); return msg("Catalogue téléchargé : joignez-le à votre e-mail."); }
    try {
      if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: title(vFile.name), text: title(vFile.name) + " (LIDIS)" }); track("partage", vFile, "catalogue entier"); msg("Catalogue envoyé."); }
      else { download(vBlob, f.name); track("partage", vFile, "catalogue entier (téléchargement)"); msg("Catalogue téléchargé : joignez-le à votre message."); }
    } catch (e) { if (!e || e.name !== "AbortError") msg("Envoi impossible sur cet appareil."); }
  };
  if ($("shPage")) $("shPage").onclick = async () => {
    msg("Préparation…");
    try {
      const r = await renderShare("image/jpeg"), f = new File([r.blob], r.fname, { type: "image/jpeg" });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: `${r.name} – page ${r.n}`, text: `${r.name} – page ${r.n} (LIDIS)` }); track("partage", vFile, "p. " + r.n); msg("Page envoyée."); }
      else { download(r.blob, r.fname); track("partage", vFile, "p. " + r.n + " (téléchargement)"); msg("Page téléchargée."); }
    } catch (e) { msg(e && e.name === "AbortError" ? "" : "Envoi impossible sur cet appareil."); }
  };
  if ($("shCopy")) $("shCopy").onclick = async () => {
    msg("Préparation…");
    try {
      // Le presse-papiers accepte une promesse : la copie reste liée au clic pendant le rendu de la page.
      const job = renderShare("image/png");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": job.then(r => r.blob) })]);
      track("partage", vFile, "p. " + vCur + " (copie)");
      msg("Page copiée. Collez-la dans votre e-mail (Ctrl + V ou Cmd + V).");
    } catch (e) { msg("Copie impossible dans ce navigateur : utilisez « Télécharger la page »."); }
  };
  if ($("shDl")) $("shDl").onclick = async () => {
    msg("Préparation…");
    try { const r = await renderShare("image/jpeg"); download(r.blob, r.fname); track("partage", vFile, "p. " + r.n + " (téléchargement)"); msg("Page téléchargée : joignez-la à votre e-mail."); }
    catch (e) { msg("Téléchargement impossible."); }
  };
}
/* Stock depuis un document (catalogues, books, offres, Mise en avant) : toucher un produit affiche son stock ;
   le bouton « Stock » liste toute la page. Les codes article sont lus dans le texte de la page, puis retrouvés dans le stock. */
const vStockOn = () => !!(stock && vFile && !vFile.mime.startsWith("image/"));
const vStockOk = () => vStockOn() && !!vDoc;
const showVStock = () => $("vStock").classList.toggle("hidden", !vStockOn());
let stockCodes = null;
const knownCodes = () => { if (!stockCodes || stockCodes.at !== stock.at) { stockCodes = new Set(); stockCodes.at = stock.at; for (const k in stock.w) for (const a of stock.w[k]) stockCodes.add(a[0].replace(/^0+/, "")); } return stockCodes; };
/* Codes article d'une page, à partir des morceaux de texte de pdf.js. On recompose chaque ligne (l'ordre du texte n'est pas fiable),
   puis on cherche les formats des documents LIDIS : « C/24 - 509072 », « 532139 - C/1 », « 554021 - @ » ou « - # », « Réf. 758 479 », « F149008 » (F8),
   ou un code seul sur 6 chiffres (« 606216 »). Seuls les codes présents dans le fichier de stock sont gardés. */
const CODE_RE = [
  /(?:^|\s)-\s*0*(\d{3,7})(?![\d,.])/g,
  /(?:^|[^\d,.])0*(\d{3,7})\s*-\s*(?=[^\d\s]|$)/g,
  /r[ée]f\.?\s*:?\s*(\d{3}\s?\d{3,4}|\d{3,7})(?!\d)/gi,
  /(?:^|[^\d])F\s?(\d{6})/g,                             // F8 : « F149008 », « F5090720,635HT »
  /(?:^|[^\d,.])(\d{6})\s+(?=\d+,\d+\s?HT)/g                // « 155515 1,595HT »
];
const CODE_SEUL = /^\s*(0?\d{6})\s*$/; // morceau de texte qui n'est qu'un code (« 606216 »)
function findCodes(items, known) {
  const lines = [], out = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = it.transform[5]; let L = lines.find(l => Math.abs(l.y - y) < 3);
    if (!L) lines.push(L = { y, items: [] }); L.items.push(it);
    const m = it.str.match(CODE_SEUL), c = m && m[1].replace(/^0+/, "");
    if (c && known.has(c) && !out.some(o => o.c === c)) out.push({ c, it, f: 0.5 });
  }
  for (const L of lines) {
    L.items.sort((a, b) => a.transform[4] - b.transform[4]);
    let s = ""; const map = [];
    for (const it of L.items) {
      if (s) { s += " "; map.push(null); }
      for (let k = 0; k < it.str.length; k++) map.push([it, k / it.str.length]);
      s += it.str;
    }
    for (const re of CODE_RE) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(s))) {
        const c = m[1].replace(/\s/g, "").replace(/^0+/, ""), at = map[m.index + m[0].indexOf(m[1])];
        if (at && known.has(c) && !out.some(o => o.c === c)) out.push({ c, it: at[0], f: at[1] });
      }
    }
  }
  return out;
}
// Codes de la page n, avec leur position (fraction de la largeur / hauteur de la page), en cache pour le document ouvert
const codeCache = new Map();
async function pageCodePos(n) {
  const key = vFile.id + "|" + n; if (codeCache.has(key)) return codeCache.get(key);
  const pg = await vDoc.getPage(n), v = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent();
  const out = findCodes(tc.items, knownCodes()).map(({ c, it, f }) => {
    const [x, y] = v.convertToViewportPoint(it.transform[4] + (it.width || 0) * f, it.transform[5]);
    return { c, x: x / v.width + 0.02, y: y / v.height };
  });
  if (codeCache.size > 40) codeCache.clear();
  codeCache.set(key, out); return out;
}
async function productTap(cx, cy) {
  if (!vStockOk() || !$("ov").classList.contains("hidden")) return;
  const el = document.elementFromPoint(cx, cy), pgEl = el && el.closest && el.closest(".pg"); if (!pgEl) return;
  const r = pgEl.getBoundingClientRect(), fx = (cx - r.left) / r.width, fy = (cy - r.top) / r.height, n = +pgEl.dataset.p;
  try {
    const codes = await pageCodePos(n); if (!codes.length) return;
    // Le code est imprimé SOUS la photo du produit : on cherche d'abord l'étiquette la plus proche en dessous du doigt
    // (une étiquette au-dessus appartient au produit du dessus : toucher le haut du Fanta ne doit pas donner le Coca du rang au-dessus).
    // Si rien en dessous (mise en page différente), on revient au plus proche dans toutes les directions.
    const pick = list => { let best = null, bd = Infinity; for (const o of list) { const d = Math.hypot((o.x - fx) * 1.4, (o.y - fy) * 0.8); if (d < bd) { bd = d; best = o; } } return [best, bd]; };
    let [best, bd] = pick(codes.filter(o => o.y >= fy - 0.012));
    if (!best || bd > 0.3) [best, bd] = pick(codes);
    if (!best || bd > 0.3) return;
    showStockModal([best.c], n, true, [fx, fy]);
    track("stock", vFile, "p. " + n + " · " + best.c);
  } catch (e) { reportError("Stock produit", e); }
}
async function pageStock() {
  if (!vStockOk()) return;
  const n = vCur, codes = (await pageCodePos(n)).map(o => o.c);
  showStockModal(codes, n, false);
  track("stock", vFile, "p. " + n);
}
/* Article en rupture (ou non référencé) dans l'entrepôt choisi : noms des autres entrepôts où il en reste.
   Ni quantité ni DDM : une quantité qui ne serait pas celle du lot à la DDM la plus courte trahirait des DDM plus longues. */
let whIndex = null;
function autresDepots(code, wh) {
  if (!wh || !stock) return "";
  if (!whIndex || whIndex.src !== stock) { whIndex = { src: stock, w: {} }; for (const k in stock.w) whIndex.w[k] = new Map(stock.w[k].map(a => [a[0].replace(/^0+/, ""), a])); }
  const c = String(code).replace(/^0+/, "");
  const noms = WH.filter(([k]) => { const a = k !== wh && whIndex.w[k] && whIndex.w[k].get(c); return a && stockOf(a).total > 0; }).map(w => w[1]);
  return noms.length ? `<span class="autdep">En stock à ${esc(noms.join(" et "))}</span>` : "";
}
// Ligne produit : seulement le lot à la DDM la plus courte, jamais le stock total (demande de Jean-Marie) + T6
function stockRow(a, extra = "") {
  const t0 = today0();
  const { total, first } = stockOf(a); // sans DDM : on affiche le stock total (pas de lot daté à isoler)
  if (!(total > 0)) return `<div class="sr"><div class="sl"><b>${esc(a[1])}</b><small>Code ${esc(a[0])}${a[2] ? " · par " + esc(a[2]) : ""}</small>${autresDepots(a[0], ls.get("wh"))}${extra}${a.ailleurs ? "" : ruptBox(a, ls.get("wh"))}</div><div class="sv"><span class="rupt">Rupture</span></div></div>`;
  const d = first ? Math.round((first[0] - t0) / DAY) : null;
  const p = tarif && tarif[a[0].replace(/^0+/, "")], t6 = p ? `<span class="t6">T6 : ${fmtEur(p)}</span>` : "";
  const right = first
    ? `<b class="sq">${fmtQ(first[1])}</b><small>unités à cette DDM</small><span class="ddm${d <= 30 ? " soon" : ""}">DDM ${fmtD(first[0])}</span>${t6}`
    : `<b class="sq">${fmtQ(total)}</b><small>unités</small><span class="ddm none">DDM non renseignée</span>${t6}`;
  return `<div class="sr"><div class="sl"><b>${esc(a[1])}</b><small>Code ${esc(a[0])}${a[2] ? " · par " + esc(a[2]) : ""}</small>${extra}</div><div class="sv">${right}</div></div>`;
}
/* ---------- Fiche produit à envoyer au client : photo, nom et code d'un seul article, jamais le stock ni le T6 ----------
   La photo est l'image posée dans le PDF juste au-dessus du code (ou celle que le doigt a touchée). On ne reprend que cette image :
   ni prix, ni pastille, ni produit voisin. Le nom est celui imprimé sous la photo, sinon la désignation du stock. */
async function pageImages(pg) {
  const ol = await pg.getOperatorList(), O = pdfjsLib.OPS, U = pdfjsLib.Util, st = [], grp = [], out = []; // grp : groupes ouverts, vrai = masque de transparence (son image n'est pas une photo)
  let m = [1, 0, 0, 1, 0, 0];
  ol.fnArray.forEach((fn, i) => {
    const a = ol.argsArray[i];
    if (fn === O.save) st.push(m);
    else if (fn === O.restore || fn === O.paintFormXObjectEnd) m = st.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === O.transform) m = U.transform(m, a);
    else if (fn === O.paintFormXObjectBegin) { st.push(m); if (a[0]) m = U.transform(m, a[0]); }
    else if (fn === O.beginGroup) grp.push(!!(a[0] && a[0].smask));
    else if (fn === O.endGroup) grp.pop();
    else if (fn === O.paintImageXObject && !grp.includes(true)) { const [x0, y0, x1, y1] = U.getAxialAlignedBoundingBox([0, 0, 1, 1], m); out.push({ id: a[0], m, x0, y0, x1, y1 }); }
  });
  return out;
}
async function productCard(code, n, tap) {
  const pg = await vDoc.getPage(n), v = pg.getViewport({ scale: 1 }), W = v.width, H = v.height;
  const items = (await pg.getTextContent()).items, hit = findCodes(items, knownCodes()).find(o => o.c === code); if (!hit) return null;
  const cx = hit.it.transform[4] + (hit.it.width || 0) / 2, cy = hit.it.transform[5];
  // Photos seulement : ni fond de page, ni pictogramme
  const imgs = (await pageImages(pg)).filter(b => { const w = b.x1 - b.x0, h = b.y1 - b.y0; return w > W * 0.05 && h > H * 0.03 && w * h < W * H * 0.35; });
  let best = null;
  if (tap) { const [tx, ty] = v.convertToPdfPoint(tap[0] * W, tap[1] * H);
    best = imgs.filter(b => tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1 && cx > b.x0 - 20 && cx < b.x1 + 20 && b.y0 > cy - 12 && b.y0 - cy < H * 0.12)
      .sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - cx) - Math.abs((b.x0 + b.x1) / 2 - cx))[0]; }
  if (!best) best = imgs.filter(b => cx > b.x0 && cx < b.x1 && b.y0 > cy - 12 && b.y0 - cy < H * 0.12)
    .map(b => ({ b, d: Math.abs((b.x0 + b.x1) / 2 - cx) + Math.max(0, b.y0 - cy) })).sort((a, b) => a.d - b.d).map(x => x.b)[0];
  if (!best) return null;
  // Nom imprimé entre la photo et le code, dans la même colonne
  const rows = new Map(), left = i => i.transform[4], right = i => i.transform[4] + (i.width || 0);
  for (const it of items) { const y = it.transform[5]; if (!it.str.trim() || y <= cy + 3 || y - cy > 42 || y > best.y0 + 14) continue;
    const k = [...rows.keys()].find(k => Math.abs(k - y) < 3) ?? y; rows.set(k, [...(rows.get(k) || []), it]); }
  const lines = [...rows].sort((a, b) => b[0] - a[0]).map(([, l]) => { // sur chaque ligne : le bloc de texte centré sur le code, sans les colonnes voisines
    const blocs = []; for (const it of l.sort((a, b) => left(a) - left(b))) { const p = blocs[blocs.length - 1]; if (p && left(it) - right(p[p.length - 1]) < 10) p.push(it); else blocs.push([it]); }
    const g = blocs.find(b => left(b[0]) - 8 <= cx && right(b[b.length - 1]) + 8 >= cx); if (!g) return "";
    return g.reduce((t, i, k) => t + (k && left(i) - right(g[k - 1]) > 1 ? " " : "") + i.str, "");
  });
  let name = lines.join(" ").replace(/\s+/g, " ").replace(/selon disponibilit[ée]/i, "").trim(); // pastille des présentoirs (PLV)
  // Pas de nom sous la photo (tableau de références…) : on n'est pas sûr que la photo soit la bonne, on ne propose rien
  if (!/[a-z]{2}/i.test(name) || /^(ref|r[ée]f[ée]rence|format|condi)\b/i.test(name)) return null;
  const art = Object.values(stock.w).flat().find(a => a[0].replace(/^0+/, "") === code);
  if (name.length > 70 || /\u20ac|\d,\d{2,3}|\bHT\b|\d{6}|\bC\/\s?\d/.test(name)) { if (!art) return null; name = art[1]; } // prix ou autre code dans le texte : désignation du stock
  const photo = await pdfImage(pg, best); if (!photo) return null;
  return { code, name, photo, blob: await drawCard(photo, name, code) };
}
// L'image seule, sans ses marges blanches
async function pdfImage(pg, b) {
  const objs = b.id.startsWith("g_") ? pg.commonObjs : pg.objs, o = await new Promise((ok, ko) => { objs.get(b.id, ok); setTimeout(() => ko(new Error("photo illisible")), 8000); });
  let src = o && o.bitmap;
  if (!src && o && o.data && (o.kind === 2 || o.kind === 3)) {
    src = document.createElement("canvas"); src.width = o.width; src.height = o.height;
    const id = new ImageData(o.width, o.height), d = id.data, s = o.data;
    if (o.kind === 3) d.set(s); else for (let i = 0, j = 0; j < d.length; i += 3, j += 4) { d[j] = s[i]; d[j + 1] = s[i + 1]; d[j + 2] = s[i + 2]; d[j + 3] = 255; }
    src.getContext("2d").putImageData(id, 0, 0);
  }
  if (!src) return null;
  const k = 900 / Math.max(b.x1 - b.x0, b.y1 - b.y0), cv = document.createElement("canvas");
  cv.width = Math.ceil((b.x1 - b.x0) * k); cv.height = Math.ceil((b.y1 - b.y0) * k);
  const c = cv.getContext("2d", { willReadFrequently: true }); c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height);
  c.setTransform(k, 0, 0, -k, -b.x0 * k, b.y1 * k); c.transform(...b.m); c.scale(1, -1); c.drawImage(src, 0, -1, 1, 1);
  const { data, width: w, height: h } = c.getImageData(0, 0, cv.width, cv.height); let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { const i = (y * w + x) * 4; if (data[i] < 244 || data[i + 1] < 244 || data[i + 2] < 244) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (x1 - x0 < 20 || y1 - y0 < 20) return null;
  const out = document.createElement("canvas"); out.width = x1 - x0 + 2; out.height = y1 - y0 + 2;
  const oc = out.getContext("2d"); oc.fillStyle = "#fff"; oc.fillRect(0, 0, out.width, out.height); oc.drawImage(cv, -x0, -y0); return out;
}
async function drawCard(photo, name, code) {
  const S = 1080, cv = document.createElement("canvas"); cv.width = S; cv.height = 1350; const c = cv.getContext("2d");
  try { await Promise.all(["800 56px Montserrat", "500 38px Montserrat"].map(f => document.fonts.load(f))); } catch (e) {}
  c.fillStyle = "#fff"; c.fillRect(0, 0, S, 1350);
  const k = Math.min(860 / photo.width, 860 / photo.height), pw = photo.width * k, ph = photo.height * k;
  c.imageSmoothingQuality = "high"; c.drawImage(photo, (S - pw) / 2, 70 + (860 - ph) / 2, pw, ph);
  c.fillStyle = "#28346f"; c.textAlign = "center";
  let size = 56, ls_ = []; // le nom tient sur deux lignes au plus
  for (;; size -= 4) { c.font = `800 ${size}px Montserrat, sans-serif`; ls_ = [""]; for (const w of name.split(" ")) { const t = (ls_[ls_.length - 1] + " " + w).trim(); if (c.measureText(t).width > 960 && ls_[ls_.length - 1]) ls_.push(w); else ls_[ls_.length - 1] = t; } if (ls_.length <= 2 || size <= 32) break; }
  ls_.forEach((t, i) => c.fillText(t, S / 2, 1035 + i * size * 1.15));
  c.fillStyle = "#5d6584"; c.font = "500 38px Montserrat, sans-serif"; c.fillText("Code " + code, S / 2, 1035 + (ls_.length - 1) * size * 1.15 + 62);
  c.fillStyle = "#f3b509"; c.fillRect(0, 1338, S, 12);
  try { const im = new Image(); im.src = "logo.svg"; await im.decode(); const lh = 62, lw = lh * im.naturalWidth / im.naturalHeight; c.drawImage(im, (S - lw) / 2, 1240, lw, lh); } catch (e) {}
  return new Promise(r => cv.toBlob(r, isDesktop() ? "image/png" : "image/jpeg", 0.9));
}
let cardSeq = 0;
// Petite ligne sous la fiche : miniature + « Envoyer au client ». Rien ne s'affiche si la photo n'est pas trouvée avec certitude.
async function cardRow(code, n, tap) {
  const seq = ++cardSeq, f = vFile, desk = isDesktop(); let card = null;
  try { card = await productCard(code, n, tap); } catch (e) { reportError("Fiche produit", e); }
  const box = $("pCard"); if (!card || !card.blob || !box || seq !== cardSeq || vFile !== f) return;
  const url = card.photo.toDataURL("image/jpeg", 0.7);
  box.innerHTML = `<button class="pcard"><img src="${url}" alt=""><span>Envoyer au client<small>Photo, nom et code, sans stock ni prix</small></span></button><p class="shmsg" id="pMsg"></p>`;
  box.querySelector("button").onclick = async () => {
    const msg = t => { const p = $("pMsg"); if (p) p.textContent = t; }, fname = (card.name.replace(/[^\w\u00C0-\u017F -]+/g, " ").trim() || "produit") + " - " + code;
    const done = how => track("partage", f, "fiche produit " + code + how);
    try {
      if (desk) {
        try { await navigator.clipboard.write([new ClipboardItem({ "image/png": card.blob })]); done(" (copie)"); return msg("Fiche copiée : collez-la dans votre e-mail (Ctrl + V ou Cmd + V)."); }
        catch (e) { download(card.blob, fname + ".png"); done(" (téléchargement)"); return msg("Fiche téléchargée : joignez-la à votre e-mail."); }
      }
      const file = new File([card.blob], fname + ".jpg", { type: "image/jpeg" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: card.name, text: `${card.name} – code ${code} (LIDIS)` }); done(""); msg("Fiche envoyée."); }
      else { download(card.blob, file.name); done(" (téléchargement)"); msg("Fiche téléchargée : joignez-la à votre message."); }
    } catch (e) { if (!e || e.name !== "AbortError") msg("Envoi impossible sur cet appareil."); }
  };
}
function showStockModal(codes, n, one, tap) {
  const draw = () => {
    const wh = ls.get("wh"), list = wh ? stock.w[wh] || [] : [], t0 = today0();
    const byCode = new Map(list.map(a => [a[0].replace(/^0+/, ""), a]));
    const rows = !wh ? '<p class="foot" style="margin:8px 0">Choisissez votre entrepôt.</p>' : codes.map(c => {
      const a = byCode.get(c);
      if (!a) return `<div class="sr"><div class="sl"><b>Code ${esc(c)}</b><small>Pas référencé dans cet entrepôt</small>${autresDepots(c, wh)}</div></div>`;
      return stockRow(a);
    }).join("");
    $("mBody").innerHTML = `<div class="seg" id="pWh" role="group" aria-label="Entrepôt">${WH.map(([k, nm]) => `<button data-wh="${k}" aria-pressed="${k === wh}">${nm}</button>`).join("")}</div>
      <p class="sinfo">${wh ? stockInfo() : ""}</p>
      <div class="pst">${codes.length ? rows : '<p class="foot" style="margin:8px 0">Aucun code article trouvé sur cette page.</p>'}</div>
      ${one ? '<div id="pCard"></div><button id="pAll" style="width:100%;margin-top:4px">Voir tous les produits de la page</button>' : ""}`;
    $("pWh").onclick = e => { const b = e.target.closest("[data-wh]"); if (!b) return; ls.set("wh", b.dataset.wh); draw(); };
    if (one && vFile && vFile.cat === "books") cardRow(codes[0], n, tap); // books seulement : ailleurs, photo et nom ne sortent pas assez souvent
    if (one) $("pAll").onclick = async () => { codes = (await pageCodePos(n)).map(o => o.c); one = false; $("mt").textContent = `Stock · page ${n}`; draw(); };
  };
  $("mt").textContent = one ? "Stock du produit" : `Stock · page ${n}`; draw();
  $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden"); document.querySelector(".modal").scrollTop = 0;
  $("ok").textContent = "Fermer"; 
  $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").textContent = "C'est noté"; $("ok").onclick = closeNews; };
}
$("mX").onclick = () => $("ok").click(); // croix en haut à droite de toutes les fenêtres : comme le bouton du bas (Fermer / C'est noté)
$("vStock").onclick = () => pageStock().catch(e => reportError("Stock page", e));
$("vShare").onclick = () => { if (vDoc && vFile) shareMenu(); };
function closeViewer() {
  $("viewer").classList.add("hidden"); document.body.style.overflow = "";
  if (vObs) vObs.disconnect(); vWant.clear(); vGen++; if (vDoc) vDoc.destroy(); vDoc = null; vNum = 0; $("pages").innerHTML = "";
  if (vUrl) { URL.revokeObjectURL(vUrl); vUrl = null; }
  vFile = null; vBlob = null; render();
}
// Bouton retour Android : ferme le document au lieu de quitter l'app
$("vClose").onclick = () => { if (history.state && history.state.v === 1) history.back(); else closeViewer(); };
addEventListener("popstate", () => { if (!$("viewer").classList.contains("hidden")) closeViewer(); });
$("zIn").onclick = () => zoomTo(vZoom + 0.5);
$("zOut").onclick = () => zoomTo(vZoom - 0.5);
$("vPrev").onclick = () => turn(-1);
$("vNext").onclick = () => turn(1);
$("vMode").onclick = () => { if (!vNum) return; const n = vCur; vFlip = !vFlip; ls.set("flip", vFlip ? "1" : "0"); vZoom = 1; vCur = n; layout(); goPage(n, true); showPage(); };
addEventListener("keydown", e => {
  if ($("viewer").classList.contains("hidden") || !$("ov").classList.contains("hidden") || !vFlip || /INPUT|TEXTAREA/.test((e.target || {}).tagName || "")) return;
  if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); turn(1); }
  else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); turn(-1); }
});
let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (vNum) layout(); }, 250); });
addEventListener("keydown", e => { if (e.key === "Escape") { if (!$("viewer").classList.contains("hidden")) closeViewer(); else if (!$("ov").classList.contains("hidden")) closeNews(); } });
history.replaceState({ v: 0 }, "");
function alert2(t) { $("mt").textContent = "Information"; $("mBody").innerHTML = `<p>${esc(t)}</p>`; $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden"); $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").onclick = closeNews; }; }

/* ---------- suivi d'utilisation (nominatif, annoncé aux commerciaux) ---------- */
// Les actions sont gardées dans la tablette, puis envoyées au script Google « Suivi appli »
// à chaque mise à jour. Le script vérifie l'identité avec le jeton Google de la session.
const device = /iPhone|iPad/.test(navigator.userAgent) ? "iPhone/iPad" : /Android/.test(navigator.userAgent) ? (/Mobile/.test(navigator.userAgent) ? "Android téléphone" : "Android tablette") : "Ordinateur";
function track(type, f, extra) {
  if ((C.invites || []).map(x => x.toLowerCase()).includes(String(ls.get("email") || "").toLowerCase())) return; // invité : hors statistiques
  if (!C.trackUrl || TEST) return; // la version de test ne compte pas dans le suivi
  let q = []; try { q = JSON.parse(ls.get("evq") || "[]"); } catch (e) {}
  q.push({ t: Date.now(), type, doc: f ? nom(f.name) + (extra ? " · " + extra : "") : (extra || ""), cat: f ? lab(f) : "" });
  ls.set("evq", JSON.stringify(q.slice(-1500)));
}
let flushing = false;
async function flushTrack() {
  if (flushing) return; flushing = true;
  try { await flushTrack_(); } finally { flushing = false; }
}
async function flushTrack_() {
  if (!C.trackUrl || !token || tokenExp < Date.now() + 30000 || !navigator.onLine) return;
  let q = []; try { q = JSON.parse(ls.get("evq") || "[]"); } catch (e) {}
  if (!q.length) return;
  try {
    const r = await fetch(C.trackUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token, device, events: q }) });
    const j = await r.json();
    if (j && j.ok) { let now = []; try { now = JSON.parse(ls.get("evq") || "[]"); } catch (e) {} ls.set("evq", JSON.stringify(now.slice(q.length))); }
  } catch (e) {}
}


/* ---------- Secours par le script de suivi ----------
   Le partage par groupe Google n'ouvre pas toujours l'accès aux fichiers du dossier d'administration.
   Le script de suivi, qui tourne avec les droits du propriétaire, les fournit alors à l'app. */
async function viaScript(action, extra = {}) {
  if (!C.trackUrl) throw new Error("script de suivi absent");
  const r = await fetch(C.trackUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token, action, ...extra }) });
  const j = await r.json();
  if (!j || !j.ok) throw new Error("script : " + ((j && j.error) || "réponse invalide"));
  return j;
}
async function adminBlob(f, onChunk) {
  try { return await api("/files/" + f.id + "?alt=media&supportsAllDrives=true", "blob", onChunk); }
  catch (e) {
    if (/Session expirée/.test(e.message || "")) throw e;
    const j = await viaScript("fichier", { id: f.id });
    if (!j.b64) throw new Error("script de suivi à mettre à jour");
    const bin = atob(j.b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u], { type: j.mime || f.mimeType || "application/octet-stream" });
  }
}

/* ---------- Stock & DDM (extraction ERP déposée chaque nuit dans le dossier d'administration) ---------- */
// Seuls les entrepôts ci-dessous sont gardés. Le PRMP, la valeur et les emplacements ne sont jamais stockés dans la tablette.
const WH = [["1", "Hautefort"], ["3", "Bordeaux"], ["6", "Montauban"]];
let stock = null, stockHay = {};
function splitSemi(line) {
  const out = []; let cell = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ";") { out.push(cell); cell = ""; } else cell += c;
  }
  out.push(cell); return out;
}
function parseStock(text, name, modified) {
  const lines = text.split(/\r?\n/);
  const head = splitSemi(lines[0] || "").map(h => nrm(h).trim());
  const col = re => head.findIndex(h => re.test(h));
  const cW = col(/^num entrepot/), cA = col(/^article$/), cD = col(/^designation/), cC = col(/^cdt/), cS = col(/^stock$/), cL = col(/^date limite/);
  if ([cW, cA, cD, cS].some(x => x < 0)) throw new Error("colonnes du fichier de stock non reconnues");
  const keep = new Set(WH.map(w => w[0])), w = {};
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const r = splitSemi(lines[i]), wh = (r[cW] || "").trim();
    if (!keep.has(wh)) continue;
    const des = (r[cD] || "").trim(), code = (r[cA] || "").trim();
    if (!code || des.startsWith("/")) continue; // articles « / » (PLV, hors catalogue) non affichés
    const q = parseFloat(String(r[cS] || "0").replace(/\s/g, "").replace(",", ".")) || 0;
    const m = cL >= 0 && String(r[cL] || "").match(/^(\d{2})\/(\d{2})\/(\d{2,4})/);
    const t = m ? new Date(+(m[3].length === 2 ? "20" + m[3] : m[3]), m[2] - 1, +m[1]).getTime() : 0;
    const map = w[wh] || (w[wh] = new Map());
    let a = map.get(code); if (!a) map.set(code, a = [code, des, (r[cC] || "").trim(), []]);
    if (q > 0) { const l = a[3].find(x => x[0] === t); if (l) l[1] += q; else a[3].push([t, q]); }
  }
  const sm = String(name).match(/(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/);
  const at = sm ? new Date(+sm[1], sm[2] - 1, +sm[3], +sm[4], +sm[5]).getTime() : Date.parse(modified) || Date.now();
  const out = { at, name, w: {} };
  for (const [k, map] of Object.entries(w)) out.w[k] = [...map.values()].sort((a, b) => a[1].localeCompare(b[1], "fr"));
  return out;
}
async function loadStock(f) {
  const key = f.id + "|" + (f.md5Checksum || f.modifiedTime);
  if (stock && ls.get("stockKey") === key) return;
  progress(0.03, "Récupération du stock…");
  const buf = await (await adminBlob(f)).arrayBuffer();
  let text; try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (e) { text = new TextDecoder("windows-1252").decode(buf); }
  stock = parseStock(text, f.name, f.modifiedTime); stockHay = {};
  await put("meta", "stock", stock); ls.set("stockKey", key);
}
// Lots encore valables (DDM non dépassée), stock total et DDM la plus courte
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
function stockOf(a) {
  const t0 = today0(), lots = a[3].filter(l => !l[0] || l[0] >= t0).sort((x, y) => (x[0] || Infinity) - (y[0] || Infinity));
  const total = lots.reduce((s, l) => s + l[1], 0), first = lots.find(l => l[0]);
  return { lots, total, first };
}
const fmtQ = q => (Math.round(q * 100) / 100).toLocaleString("fr-FR");
const fmtD = t => new Date(t).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit" });
function stockInfo() {
  const wh = ls.get("wh"), name = (WH.find(w => w[0] === wh) || [])[1] || "";
  if (!stock) return "Le stock n'est pas encore disponible : il arrive avec la mise à jour quotidienne.";
  const d = new Date(stock.at), age = Date.now() - stock.at;
  const txt = `Stock ${name ? name + " " : ""}au ${d.toLocaleDateString("fr-FR")} à ${String(d.getHours()).padStart(2, "0")}h${String(d.getMinutes()).padStart(2, "0")}. Les DDM dépassées ne sont pas comptées.`;
  const f = fraicheur(stock.at);
  if (f.perime) return `<span class="warn">${esc(txt)} Un stock plus récent devrait être disponible : faites une mise à jour dès que vous avez du réseau.</span>`;
  if (f.pause) return esc(txt) + `<br><span class="note">Pas de nouveau stock le week-end ni les jours fériés : celui-ci reste valable jusqu'à l'export de ${f.jour} soir.</span>`;
  return esc(txt);
}
/* Le stock est exporté les soirs de jours ouvrés (lundi-vendredi hors fériés). Le stock d'un jour reste valable
   jusqu'à l'export du jour ouvré suivant (lundi soir pour celui du vendredi). Alerte le lendemain de cet export, à midi. */
function paques(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114; return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}
const feries = {};
function ferie(d) {
  const y = d.getFullYear();
  if (!feries[y]) {
    const p = paques(y), j = x => (x.getMonth() + 1) + "-" + x.getDate(), plus = n => { const x = new Date(p); x.setDate(x.getDate() + n); return j(x); };
    feries[y] = new Set(["1-1", "5-1", "5-8", "7-14", "8-15", "11-1", "11-11", "12-25", plus(1), plus(39), plus(50)]);
  }
  return feries[y].has((d.getMonth() + 1) + "-" + d.getDate());
}
const ouvre = d => d.getDay() > 0 && d.getDay() < 6 && !ferie(d);
function fraicheur(at, now = Date.now()) {
  const jour = t => { const x = new Date(t - 6 * 3600e3); x.setHours(0, 0, 0, 0); return x; }; // un export après minuit compte pour la veille
  const next = jour(at); do next.setDate(next.getDate() + 1); while (!ouvre(next));
  const alerte = new Date(next); alerte.setDate(alerte.getDate() + 1); alerte.setHours(12, 0, 0, 0);
  const finNext = new Date(next); finNext.setHours(23, 59, 0, 0);
  const auj = jour(now), suite = new Date(jour(at)); suite.setDate(suite.getDate() + 1);
  const pause = now <= finNext.getTime() && next.getTime() - suite.getTime() > 0 && auj.getTime() >= suite.getTime(); // un week-end ou un férié sépare ce stock du prochain, et on y est
  return { perime: now > alerte.getTime(), pause, jour: next.toLocaleDateString("fr-FR", { weekday: "long" }) };
}
function renderStock() {
  const wh = ls.get("wh");
  $("sWh").innerHTML = WH.map(([k, n]) => `<button data-wh="${k}" aria-pressed="${k === wh}">${n}</button>`).join("");
  $("sInfo").innerHTML = wh ? stockInfo() : "Choisissez d'abord votre entrepôt.";
  $("sq").disabled = !wh || !stock;
  const res = $("sRes");
  if (!wh || !stock) { res.innerHTML = ""; return; }
  const list = stock.w[wh] || [];
  const words = motsCle($("sq").value);
  if (!words.length || words.join("").length < 2) { res.innerHTML = pushList(list) + `<p class="foot">Tapez un code article ou une partie de la désignation (au moins 2 caractères). ${list.length.toLocaleString("fr-FR")} articles dans cet entrepôt.</p>`; return; }
  const hay = stockHay[wh] || (stockHay[wh] = list.map(a => cle(a[0] + " " + a[1])));
  const q = words.join(" "), hits = chercher(list, hay, words);
  hits.sort((a, b) => (a[0] === q ? 0 : a[0].replace(/^0+/, "") === q ? 0 : 1) - (b[0] === q ? 0 : b[0].replace(/^0+/, "") === q ? 0 : 1));
  const MAX = 80, t0 = today0();
  res.innerHTML = (hits.length ? "" : '<p class="foot">Aucun article trouvé.</p>') + hits.slice(0, MAX).map(a => {
    const { lots, total, first } = stockOf(a);
    const days = first ? Math.round((first[0] - t0) / DAY) : null;
    const right = total > 0
      ? `<b class="sq">${fmtQ(total)}</b><small>unités</small>${first ? `<span class="ddm${days <= 30 ? " soon" : ""}">DDM ${fmtD(first[0])}</span>` : `<span class="ddm none">DDM non renseignée</span>`}`
      : `<span class="rupt">Rupture</span>`;
    return `<div class="sr"><div class="sl"><b>${esc(a[1])}</b><small>Code ${esc(a[0])}${a[2] ? " · par " + esc(a[2]) : ""}</small>${total > 0 ? "" : autresDepots(a[0], wh) + ruptBox(a, wh)}</div><div class="sv">${right}</div></div>`;
  }).join("") + (hits.length > MAX ? `<p class="foot">${hits.length} articles trouvés, ${MAX} affichés : précisez la recherche.</p>` : "");
}
/* Prix fond de rayon T6 HT, par code article (colonnes « Code Article » et « T6 HT » de l'export des tarifs) */
let tarif = null;
function parseTarif(text) {
  const lines = text.split(/\r?\n/), head = splitSemi(lines[0] || "").map(h => nrm(h).trim());
  const cA = head.findIndex(h => /^code article$|^article$/.test(h)), cT = head.findIndex(h => /^t6/.test(h));
  if (cA < 0 || cT < 0) throw new Error("colonnes « Code Article » et « T6 HT » introuvables");
  const out = {};
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const r = splitSemi(lines[i]), code = (r[cA] || "").trim().replace(/^0+/, ""), v = parseFloat(String(r[cT] || "").replace(/\s/g, "").replace(",", "."));
    if (code && v > 0) out[code] = v;
  }
  return out;
}
async function loadTarif(f) {
  const key = f.id + "|" + (f.md5Checksum || f.modifiedTime);
  if (tarif && Object.keys(tarif).length && ls.get("tarifKey") === key) return; // un tarif vide est relu
  const buf = await (await adminBlob(f)).arrayBuffer();
  let text; try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (e) { text = new TextDecoder("windows-1252").decode(buf); }
  tarif = parseTarif(text); await put("meta", "tarif", tarif); ls.set("tarifKey", key);
}
const fmtEur = v => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + " €";
/* « DDM courtes à pousser » : articles en stock dont un lot arrive à DDM dans l'horizon choisi (15 ou 30 jours).
   Affiché quand la recherche est vide. Une ligne par DDM : seulement les unités de cette DDM, jamais le stock total. */
const HZ = [15, 30];
const horizon = () => HZ.includes(+ls.get("hz")) ? +ls.get("hz") : 30;
function pushItems(list, hz) {
  const t0 = today0(), lim = t0 + hz * DAY, out = [];
  for (const a of list) {
    for (const l of stockOf(a).lots) if (l[0] && l[0] <= lim) out.push({ a, ddm: l[0], q: l[1] }); // une ligne par DDM, avec le stock de cette DDM seulement
  }
  return out.sort((x, y) => x.ddm - y.ddm || y.q - x.q);
}
let pushOpen = false; // la liste « DDM courtes à pousser » ne s'affiche qu'après un toucher sur son bouton
function pushList(list) {
  const hz = horizon(), items = pushItems(list, hz), t0 = today0();
  if (!pushOpen) return `<button class="pbtn" data-push="1"><b>DDM courtes à pousser</b><span>${items.length ? items.length + " lot" + (items.length > 1 ? "s" : "") + " à " + hz + " jours" : "Aucun lot à " + hz + " jours"}</span><i>›</i></button>`;
  const chips = HZ.map(h => `<button data-hz="${h}" aria-pressed="${h === hz}">${h} jours</button>`).join("");
  const head = `<div class="push"><div class="phead"><b>DDM courtes à pousser</b><span>${items.length ? items.length + " lot" + (items.length > 1 ? "s" : "") : "Aucun lot"}</span><button class="phide" data-push="0">Masquer</button></div>
    <div class="seg hz" id="sHz" role="group" aria-label="Horizon de DDM">${chips}</div>`;
  if (!items.length) return head + `<p class="pnone">Rien à pousser : aucun lot n'arrive à DDM dans les ${hz} prochains jours.</p></div>`;
  return head + items.map(({ a, ddm, q }) => {
    const d = Math.round((ddm - t0) / DAY), when = d <= 0 ? "aujourd'hui" : d === 1 ? "demain" : `dans ${d} j`;
    return `<div class="sr pr${d <= 7 ? " urg" : ""}"><div class="sl"><b>${esc(a[1])}</b><small>Code ${esc(a[0])}${a[2] ? " · par " + esc(a[2]) : ""}</small></div>
      <div class="sv"><b class="sq">${fmtQ(q)}</b><small>unités à cette DDM</small><span class="ddm soon">DDM ${fmtD(ddm)} · ${when}</span></div></div>`;
  }).join("") + "</div>";
}
function openStock() {
  pushOpen = false;
  $("stockv").classList.remove("hidden"); document.body.style.overflow = "hidden"; history.pushState({ s: 1 }, "");
  renderStock(); track("stock", null, (WH.find(w => w[0] === ls.get("wh")) || [, ""])[1]);
}
function closeStock() { $("stockv").classList.add("hidden"); document.body.style.overflow = ""; }
$("stockBtn").onclick = openStock;
$("sClose").onclick = () => history.back();
$("sWh").onclick = e => { const b = e.target.closest("[data-wh]"); if (!b) return; ls.set("wh", b.dataset.wh); renderStock(); if (pushOpen && !$("sq").value) $("sq").blur(); }; // jamais de focus ici : le clavier s'ouvrirait tout seul
$("sRes").onclick = e => { const p = e.target.closest("[data-push]"); if (p) { pushOpen = p.dataset.push === "1"; renderStock(); return; } const b = e.target.closest("[data-hz]"); if (!b) return; ls.set("hz", b.dataset.hz); renderStock(); };
let sT; $("sq").oninput = () => { clearTimeout(sT); sT = setTimeout(renderStock, 150); };
addEventListener("popstate", () => { if (!$("stockv").classList.contains("hidden")) closeStock(); });
const showStockBtn = () => { $("stockBtn").classList.toggle("hidden", !stock); if (typeof showVStock === "function") showVStock(); renderHome(); };

/* ---------- encours clients (version de test seulement) ----------
   Les clients et montants ci-dessous sont inventés. Ne JAMAIS mettre de données réelles ici : ce dépôt est public.
   Deux sources : l'exemple, ou la balance âgée lue par le script Google. Le tri par commercial est fait par le script,
   jamais ici : la tablette ne reçoit que les clients du compte connecté (encSrv = sa réponse).
   La tablette ne garde que le nombre de clients à voir aujourd'hui (pastille de l'accueil) et les réponses pas encore enregistrées. */
// --- Règles des tâches du jour : MÊME TEXTE dans le script Google et dans l'app (test/app.js). Changer les deux ensemble. ---
const ENC_MINI = 10, ENC_PAR_JOUR = 10, ENC_NOUVEAUX = 3; // retard ignoré sous 10 € ; environ 10 clients par jour, dont au moins 3 nouveaux
const ENC_SUITE = { contact: 3, litige: 7, promesse: 30 }; // jours au plus avant la suite notée par le commercial
const ENC_ACTIONS = { contact: ["Rappeler le client", "Passer le voir", "Lui envoyer un message"], litige: ["Vérifier la livraison", "Demander un avoir", "Voir avec la comptabilité"], promesse: ["Vérifier le règlement"], decision: ["Échéancier accordé", "Livraisons à bloquer", "Appel de la direction", "Le commercial continue"] };
const ENC_DECIDE = { "Échéancier accordé": [90, 30], "Livraisons à bloquer": [14, 7], "Appel de la direction": [7, 3], "Le commercial continue": [7, 3] }; // décision de la direction : jours au plus, jours proposés
const encMax_ = (t, act) => t === "decision" ? (ENC_DECIDE[act] || [0])[0] : ENC_SUITE[t];
const encJours_ = (de, a) => Math.round((Date.parse(a) - Date.parse(de)) / 864e5);
const encRond_ = v => Math.round(v * 100) / 100;
/** Retard certain d'un client. La balance donne l'âge des factures par tranche : on en retire le délai de paiement, sans jamais surestimer. */
function encBilan_(c, base) {
  const ages = [base === "echeance" ? 1 : 0, 31, 61, 91].map(a => a - c.max), du = encRond_(c.t.reduce((s, x) => s + x, 0) + (c.non || 0));
  let r = 0, j = 0; c.t.forEach((x, i) => { if (ages[i] > 0) { r += x; if (x > 0) j = Math.max(j, ages[i]); } });
  r = encRond_(Math.max(0, Math.min(r, du))); // un avoir ou un acompte se déduit du retard
  return r >= ENC_MINI ? { du, retard: r, j } : { du, retard: 0, j: 0 };
}
/** Le client est-il à voir ? Une réponse notée le retire de la liste jusqu'à la date de suite, puis il revient s'il est toujours en retard. */
function encTache_(c, b, auj, bal) { // bal = date de la balance : une promesse n'est « non tenue » que si une balance plus récente que la date promise le montre
  if (!b.retard) return null;
  const n = c.n[0];
  if (!n) return { motif: "première action à faire", rang: (b.j > 7 ? 1e9 : 0) + b.retard }; // une première action sous 7 jours : au-delà, il passe devant
  if (n.t === "promesse") return auj > n.pour ? { motif: bal > n.pour ? "promesse non tenue" : "promesse à vérifier", rang: 3e9 + b.retard } : null;
  const du = n.pour ? auj >= n.pour : encJours_(n.le, auj) >= ENC_SUITE[n.t];
  return du ? { motif: (n.t === "litige" ? "litige" : n.t === "decision" ? "suite de la décision" : "à relancer") + (n.act ? " : " + n.act.toLowerCase() : ""), rang: 2e9 + b.retard } : null;
}
/** Liste du jour : TOUTES les suites dues, sans limite, puis des clients sans aucune réponse pour aller vers ENC_PAR_JOUR. reste = ceux qui attendent encore. */
function encJournee_(clients, base, auj, bal) {
  const vus = clients.filter(c => c.n.length && c.n[0].le === auj && c.n[0].t !== "decision"), neufs = vus.filter(c => c.n.every(n => n.le === auj)).length;
  const tout = clients.map(c => ({ c, x: encTache_(c, encBilan_(c, base), auj, bal) })).filter(o => o.x).sort((a, b) => b.x.rang - a.x.rang);
  const suites = tout.filter(o => o.c.n.length), premiers = tout.filter(o => !o.c.n.length);
  const place = Math.max(0, Math.max(ENC_NOUVEAUX, ENC_PAR_JOUR - suites.length - (vus.length - neufs)) - neufs);
  return { jour: suites.concat(premiers.slice(0, place)), faits: vus.length, reste: premiers.slice(place) };
}
/** Faut-il une décision de la direction ? Promesse non tenue, ou deux relances sans résultat, depuis la dernière décision et sur 45 jours. Rend la raison, ou "". */
function encDecider_(c, b, auj, bal) {
  if (!b.retard || !c.n.length) return "";
  const i = c.n.findIndex(n => n.t === "decision"), l = (i < 0 ? c.n : c.n.slice(0, i)).filter(n => encJours_(n.le, auj) <= 45);
  if (l.some((n, k) => n.t === "promesse" && n.pour < bal && !(k && l[k - 1].le <= n.pour))) return "promesse non tenue"; // une réponse notée avant la date promise remplace la promesse
  const jours = new Set(l.filter(n => n.t !== "promesse" && n.pour && n.pour <= auj && n.le < bal).map(n => n.le));
  return jours.size > 1 ? jours.size + " relances sans résultat" : "";
}
/** Suivi par commercial. avant = retards de la balance précédente { date, r: { code client: retard } } ou null ; partis = clients en retard avant, absents de la balance du jour.
 *  baisse et hausse comparent deux balances : un avoir ou une correction fait baisser un retard autant qu'un règlement. */
function encPilote_(clients, partis, avant, base, auj, bal) {
  const g = {}, de = k => g[k] = g[k] || { k, late: 0, ret: 0, faits: 0, jamais: 0, suites: 0, promesses: 0, decider: 0, baisse: 0, hausse: 0, relance: 0, moins: 0 };
  clients.concat(partis || []).forEach(c => {
    const o = de(c.com), b = encBilan_(c, base), n = c.n[0], x = encTache_(c, b, auj, bal), d = encDecider_(c, b, auj, bal);
    o.faits += c.n.filter(y => y.t !== "decision" && encJours_(y.le, auj) < 7).length;
    if (b.retard) { o.late++; o.ret += b.retard; if (!n) o.jamais++; }
    if (x && n && n.pour && encJours_(n.pour, auj) > (n.t === "promesse" ? 1 : 0)) o.suites++;
    if (d) { o.decider++; if (/promesse/.test(d)) o.promesses++; }
    if (!avant) return;
    const e = encRond_(b.retard - (avant.r[c.id] || 0));
    if (e > 0) o.hausse += e;
    if (e < 0) { o.baisse -= e; o.moins++; if (c.n.some(y => y.t !== "decision" && y.le <= bal && encJours_(y.le, avant.date) <= 30)) o.relance -= e; }
  });
  return Object.keys(g).map(k => Object.assign(g[k], { evol: avant ? encRond_(g[k].hausse - g[k].baisse) : null }));
}
/** Total de plusieurs commerciaux. */
function encTotal_(l) {
  const t = { late: 0, ret: 0, faits: 0, jamais: 0, suites: 0, promesses: 0, decider: 0, baisse: 0, hausse: 0, relance: 0, moins: 0, evol: null };
  l.forEach(o => Object.keys(t).forEach(k => { if (o[k] !== null) t[k] = encRond_((t[k] || 0) + o[k]); })); return t;
}
// --- Fin des règles communes ---
const encJour = n => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const isoJour = d => new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const encAuj = () => isoJour(new Date()), encIso = n => isoJour(encJour(n));
const encDate = s => s.slice(8, 10) + "/" + s.slice(5, 7);
// Même forme que la balance âgée par date d'échéance : délai de paiement, échu par tranche (1 à 30 j, 31 à 60, 61 à 90, plus de 90), puis non échu
const encExemple = () => ({
  exemple: true, gestion: true, partis: [], avant: { date: encIso(-4), r: { T001: 3400, T002: 2150, T004: 4100, T005: 480, T006: 380, T007: 6200 } }, hist: [{ d: encIso(-4), ret: 16710, n: 6 }, { d: encAuj(), ret: 17510, n: 8 }], role: "exemple", compte: "", codes: ["A"], noms: { A: "Commercial A", B: "Commercial B", C: "Commercial C" }, date: encAuj(), base: "echeance",
  clients: [
    ["T001", "Épicerie Exemple", "A", "+30 J", [1050, 1850, 0, 0], 1400],
    ["T002", "Bar Fictif", "A", "+28 J", [2150, 0, 0, 0], 900, [{ t: "promesse", le: encIso(-9), pour: encIso(-2), txt: "Virement annoncé par le gérant", par: "commercial.a" }]],
    ["T003", "Camping Modèle", "A", "+45 J", [0, 0, 0, 0], 4500],
    ["T004", "Supérette Inventée", "A", "+30 J", [0, 0, 4100, 0], 4500, [{ t: "contact", le: encIso(-3), pour: encIso(0), txt: "Le gérant rappelle après son inventaire", act: "Passer le voir", par: "commercial.a" }]],
    ["T005", "Boulangerie Imaginaire", "A", "+28 J", [480, 0, 0, 0], 720, [{ t: "litige", le: encIso(-5), pour: encIso(2), txt: "Un colis manquant à la livraison", act: "Vérifier la livraison", par: "commercial.a" }]],
    ["T006", "Tabac-Presse Démo", "A", "+30 J", [380, 0, 0, 0], 1650],
    ["T007", "Restaurant Factice", "B", "+30 J", [1700, 0, 3900, 0], 2100],
    ["T008", "Station Exemple", "B", "+30 J", [0, 0, 0, 0], 2600],
    ["T009", "Snack Prototype", "B", "+21 J", [650, 0, 0, 0], 800],
    ["T010", "Cave Témoin", "C", "+60 J", [0, 0, 0, 0], 8600],
    ["T011", "Crêperie Virtuelle", "C", "+30 J", [1250, 0, 0, 0], 950]
  ].map(([id, nom, com, delai, t, non, n]) => ({ id, nom, com, delai, max: 0, t, non, n: n || [] }))
});
let encSrv = null, encEx = null, encLu = 0, encEtape = "", encErr = "", encTour = 0;
let encDir = false, encTous = false, encCom = null, encId = null, encForm = null, encMail = false, encOk = "", encEnvoi = false, encPlus = 0;
// « Voir comme… », direction seulement : encCtl = liste des comptes affichée, encComme = réponse du script pour le compte choisi (lecture seule)
let encCtl = false, encComme = null, encCharge = "", encTops = {};
const encNiv = () => encComme ? 4 : encCtl ? 3 : 1; // niveau dans l'historique : 1 accueil du module, 3 liste des comptes, 4 vue d'un compte, 2 fiche d'un client
const encD = () => encComme || encSrv || (encEx = encEx || encExemple());
const encRelie = () => ls.get("encRelie") === "1"; // ce compte a déjà lu ses clients : on les relit d'office
const eur = v => v.toLocaleString("fr-FR", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }) + " €";
const encSum = (l, k) => encRond_(l.reduce((s, x) => s + k(x), 0));
const encNom = k => encD().noms[k] || (k ? "Code " + k : "Sans commercial");
const encMien = d => d.role === "commercial" ? d.clients : d.clients.filter(c => d.codes.includes(c.com));
const encMoi = () => encSrv || (encEx = encEx || encExemple()); // le compte connecté, même pendant « Voir comme… »
const encJournee = (d = encD()) => encJournee_(encMien(d), d.base, encAuj(), d.date);
const encDecide = d => d.gestion ? d.clients.filter(c => encDecider_(c, encBilan_(c, d.base), encAuj(), d.date)) : []; // clients qui attendent une décision de la direction
let encOng = "pilote", encTriP = "suites", encSensP = -1; // vision direction : pilotage, à décider ou clients
const encVus = () => encDir ? encD().clients.filter(c => encCom === null || c.com === encCom) : encMien(encD());
// Choisir la vue n'a de sens que pour l'exemple, ou pour une personne de la direction qui a aussi ses propres clients
const encChoix = () => encD().role === "exemple" || (encD().role === "direction" && encD().codes.length > 0);

// Accueil : combien de clients restent à voir aujourd'hui. « ! » = la liste du jour n'a pas encore été ouverte
const encNbDec = () => encSrv && encSrv.role === "direction" ? encDecide(encSrv).length : 0;
function encReste() {
  if (encSrv || !encRelie()) return encJournee(encMoi()).jour.length + encNbDec();
  try { const m = JSON.parse(ls.get("encJour")); if (m && m.jour === encAuj()) return m.n + (m.d || 0); } catch (e) {}
  return ls.get("encRole") === "direction" ? 0 : "!";
}
function encSous() {
  const att = encEnvoi ? 0 : encAttente().length; if (att) return plur(att, "réponse", "réponses") + " à enregistrer";
  const n = encReste(), reste = plur(n, "client", "clients") + " à voir aujourd'hui";
  if (!encRelie()) return "Exemple : " + (n ? reste : "tout est fait pour aujourd'hui");
  if (n === "!") return "Votre liste du jour est à ouvrir";
  let dec = 0; try { dec = encSrv ? encNbDec() : JSON.parse(ls.get("encJour")).d || 0; } catch (e) {}
  if (dec) return plur(dec, "client", "clients") + " à décider" + (n > dec ? ", " + (n - dec) + " à voir" : "");
  return n ? reste : ls.get("encRole") === "direction" ? "Suivi des retards" : "Tout est fait pour aujourd'hui";
}
function encCompte() {
  if (!encSrv) return;
  ls.set("encRelie", "1"); ls.set("encRole", encSrv.role === "direction" && !encSrv.codes.length ? "direction" : "commercial");
  ls.set("encJour", JSON.stringify({ n: encJournee(encSrv).jour.length, d: encNbDec(), jour: encAuj() }));
}

const ENC_T = { contact: ["J'ai appelé", "Client appelé", "Ce que le client a répondu"], promesse: ["Promesse de règlement", "Promesse de règlement", "Commentaire (facultatif)"], litige: ["Litige", "Litige", "Motif du litige"], decision: ["Décision de la direction", "Décision de la direction", "Consigne pour le commercial (facultatif)"] };
// Par date d'échéance, la tranche de retard est exacte ; par date de facture, on ne connaît qu'un minimum
const encSur = () => encD().base === "echeance", encMinimum = () => encSur() ? "" : ", au moins";
const encRetard = b => encSur() ? "retard de " + ({ 1: "1 à 30 jours", 31: "31 à 60 jours", 61: "61 à 90 jours" }[b.j] || "plus de 90 jours") : "retard d'au moins " + plur(b.j, "jour", "jours");
function encEtat(c) {
  const b = encBilan_(c, encD().base), x = encTache_(c, b, encAuj(), encD().date), n = c.n[0], dec = encD().gestion ? encDecider_(c, b, encAuj(), encD().date) : "";
  const quoi = x && x.motif ? x.motif : b.retard && n ? (n.t === "promesse" ? "règlement promis pour le " + encDate(n.pour) : (n.act || "à relancer").toLowerCase() + (n.pour ? " le " + encDate(n.pour) : "")) : "";
  return { ...b, x, dec, niv: !b.retard ? 0 : b.j > 30 || dec || (x && /tenue/.test(x.motif)) ? 2 : 1, quoi: quoi ? quoi[0].toUpperCase() + quoi.slice(1) : b.retard ? "En retard" : "Pas de retard constaté" };
}
const ENC_NIV = [["ok", "À jour"], ["mid", "En retard"], ["bad", "Prioritaire"]];
const encDot = n => `<span class="vh">${ENC_NIV[n][1]}, </span>`; // la priorité, pour les lecteurs d'écran ; à l'œil, c'est la jauge qui la montre
// Jauge d'ancienneté : quatre cases, une par tranche de la balance, remplies jusqu'à la plus vieille facture en retard
const ENC_TR = ["1 à 30 j", "31 à 60 j", "61 à 90 j", "+ de 90 j"];
const encCran = j => j > 90 ? 3 : j > 60 ? 2 : j > 30 ? 1 : 0;
const encJauge = b => `<span class="ega" role="img" aria-label="${esc(encRetard(b))}">${ENC_TR.map((_, i) => `<i class="${i <= encCran(b.j) ? "t" + encCran(b.j) : ""}"></i>`).join("")}<span>${encSur() ? ENC_TR[encCran(b.j)] : "au moins " + b.j + " j"}</span></span>`;
const encCarte = (c, e, com) => `<button type="button" class="ecl" data-ec="${esc(c.id)}"><span class="et">${encDot(e.niv)}<b>${esc(c.nom)}</b>${e.dec && encDir ? `<small class="etr">À décider : ${esc(e.dec)}</small>` : `<small>${esc(e.quoi)}</small>${e.dec ? `<small class="etr">Transmis à la direction</small>` : ""}`}${com ? `<small>${esc(encNom(c.com))}</small>` : ""}</span>
    <span class="em"><b>${eur(e.retard || e.du)}</b>${e.retard ? encJauge(e) : "<small>d'encours</small>"}</span></button>`;
// Barre d'ancienneté : le retard par tranche, du plus récent au plus ancien, avec sa légende chiffrée. non = part pas encore échue, avoir = à déduire
function encBarre(t, non, avoir) {
  const l = [...t.map((v, i) => [ENC_TR[i], v, "t" + i]), ["Pas encore échu", non || 0, "tn"]].filter(x => x[1] >= .5);
  if (!l.length) return "";
  return `<div class="eba"><div class="ebb" aria-hidden="true">${l.map(x => `<i class="${x[2]}" style="flex-grow:${Math.round(x[1])}"></i>`).join("")}</div>
    <ul>${l.map(x => `<li><i class="${x[2]}" aria-hidden="true"></i>${x[0]}<b>${eur(Math.round(x[1] * 100) / 100)}</b></li>`).join("")}${avoir ? `<li><i aria-hidden="true"></i>Avoir ou acompte<b>${eur(avoir)}</b></li>` : ""}</ul></div>`;
}
const encSomme = (l, es) => l.reduce((t, c, i) => { encTranches(c, es[i].retard).forEach((v, n) => { t[n] += v; }); return t; }, [0, 0, 0, 0]).map(Math.round);
// Le grand chiffre de la direction, posé sur sa barre d'ancienneté
function encTete(l, es) {
  const nr = es.filter(e => e.retard).length;
  return `<section class="ehe"><div class="ehn"><h3>${encCom === null ? "En retard" : esc(encNom(encCom)) + ", en retard"}${encMinimum()}</h3><p class="ehg">${eur(Math.round(encSum(es, e => e.retard)))}</p><p>${nr.toLocaleString("fr-FR")} ${nr > 1 ? "clients" : "client"} sur ${l.length.toLocaleString("fr-FR")}, pour ${eur(Math.round(encSum(es, e => e.du)))} d'encours</p></div>${encBarre(encSomme(l, es))}</section>`;
}
// La liste s'affiche par paquets de 100 pour rester rapide, la suite arrive en descendant : aucun client n'est jamais caché
const ENC_MAX = 100, ENC_REPS = 6; let encLim = ENC_MAX, encTrouves = [], encReps = false;
// Colonnes du tableau de la direction ; un second toucher sur la même colonne inverse l'ordre
const ENC_COLS = [["nom", "Commercial"], ["du", "Encours"], ["ret", "En retard"], ["t0", "1 à 30 j"], ["t1", "31 à 60 j"], ["t2", "61 à 90 j"], ["t3", "+ de 90 j"], ["voir", "À voir"]]; let encTri = "ret", encSens = -1;
function encListe() {
  const q = nrm($("eq").value.trim());
  encTrouves = encVus().filter(c => !q || nrm(c.nom + " " + c.id).includes(q)).map(c => [c, encEtat(c)]).filter(([, e]) => encTous || q || e.retard)
    .sort((a, b) => b[1].niv - a[1].niv || b[1].retard - a[1].retard || b[1].du - a[1].du);
  $("eList").innerHTML = encPaquet(0, encLim) || `<p class="empty">${q ? "Aucun client trouvé." : encVus().length ? "Aucun client en retard." : "Aucun client avec un encours."}</p>`;
}
function encPaquet(de, a) {
  const l = encTrouves, reste = l.length - a, com = encDir && encCom === null;
  return l.slice(de, a).map(([c, e]) => encCarte(c, e, com)).join("") + (reste > 0 ? `<button type="button" class="esuite" id="eSuite">Afficher la suite (${reste.toLocaleString("fr-FR")} ${reste > 1 ? "clients" : "client"})</button>` : "");
}
function encSuite() { const b = $("eSuite"); if (!b) return; b.remove(); $("eList").insertAdjacentHTML("beforeend", encPaquet(encLim, encLim + ENC_MAX)); encLim += ENC_MAX; }
$("encv").querySelector(".sbody").addEventListener("scroll", () => { const b = $("eSuite"); if (b && b.getBoundingClientRect().top < innerHeight + 400) encSuite(); }, { passive: true });
// Ce qui a changé depuis la balance précédente. Une baisse n'est pas forcément un règlement : ne jamais écrire « encaissé »
function encResultat() {
  const d = encD(); if (!d.gestion) return "";
  if (!d.avant) return `<section class="eres"><h3>Résultat</h3><p>La comparaison commencera avec la prochaine balance.</p></section>`;
  const mien = c => encDir || d.role === "commercial" || d.codes.includes(c.com), t = encTotal_(encPilote_(d.clients.filter(mien), d.partis.filter(mien), d.avant, d.base, encAuj(), d.date));
  const max = Math.max(t.baisse, t.hausse, 1), ligne = (k, v, tx) => `<div class="erl ${k}">${v >= .5 ? `<i aria-hidden="true" style="width:${Math.round(v / max * 100)}%"></i>` : ""}<p>${tx}</p></div>`; // même échelle pour les deux barres
  return `<section class="eres"><h3>Depuis la balance du ${encDate(d.avant.date)}</h3>${ligne("ok", t.baisse, `<b>${eur(Math.round(t.baisse))}</b> de retard en moins${t.moins ? ", chez " + plur(t.moins, "client", "clients") : ""}${t.relance >= .5 ? `, dont ${eur(Math.round(t.relance))} chez des clients relancés` : ""}`)}${ligne("bad", t.hausse, `<b>${eur(Math.round(t.hausse))}</b> de retard en plus`)}<p class="hint ehint">Une baisse peut être un règlement, un avoir ou une correction.</p></section>`;
}
// Consignes récentes de la direction, pour le commercial
function encConsignes() {
  const l = encMien(encD()).filter(c => c.n[0] && c.n[0].t === "decision" && encJours_(c.n[0].le, encAuj()) <= 7 && encBilan_(c, encD().base).retard);
  return l.length ? `<section class="eres"><h3>Décisions de la direction</h3><div class="ectl">${l.map(c => `<button type="button" class="ecl" data-ec="${esc(c.id)}"><span class="et"><b>${esc(c.nom)}</b><small><strong>${esc(c.n[0].act)}</strong>, à revoir le ${encDate(c.n[0].pour)}</small>${c.n[0].txt ? `<small>${esc(c.n[0].txt)}</small>` : ""}</span></button>`).join("")}</div></section>` : "";
}
const ENC_PIL = [["nom", "Commercial"], ["evol", "Évolution du retard"], ["faits", "Actions sur 7\u00a0j"], ["jamais", "Sans action"], ["suites", "Suites en retard"], ["decider", "À décider"]];
const encSigne = v => v === null ? "–" : (v > 0 ? "+" : "") + eur(Math.round(v));
function encPilotage() {
  const d = encD(), l = encPilote_(d.clients, d.partis, d.avant, d.base, encAuj(), d.date).map(o => ({ ...o, nom: encNom(o.k) })), t = encTotal_(l);
  l.sort((a, b) => encSensP * (encTriP === "nom" ? a.nom.localeCompare(b.nom, "fr", { numeric: true }) : (a[encTriP] || 0) - (b[encTriP] || 0)) || b.suites - a.suites || b.ret - a.ret);
  const cel = o => ENC_PIL.slice(1).map(([id, nom]) => `<td data-l="${id === "evol" ? "" : nom}" class="${id === "evol" ? o.evol > 0 ? "bad" : "" : (id === "suites" || id === "decider") && o[id] ? "bad" : ""}">${id === "evol" ? encSigne(o.evol) : o[id].toLocaleString("fr-FR")}</td>`).join("");
  const prio = d.clients.map(c => [c, encEtat(c)]).filter(([, e]) => e.x || e.dec).sort((a, b) => !!b[1].dec - !!a[1].dec || b[1].retard - a[1].retard).slice(0, 5), h = (d.hist || []).slice(-6), vus = l.filter((o, i) => encReps || i < ENC_REPS);
  const tuile = (n, v, c) => `<div class="ek ${c || ""}"><small>${n}</small><b>${v.toLocaleString("fr-FR")}</b></div>`;
  return `${encTete(d.clients, d.clients.map(encEtat))}
    <div class="eks e4">${tuile("Actions sur 7 jours", t.faits)}${tuile("Clients sans action", t.jamais)}${tuile("Suites en retard", t.suites, t.suites ? "bad" : "")}${tuile("À décider", t.decider, t.decider ? "bad" : "")}</div>
    ${encResultat()}
    ${prio.length ? `<h4>Les ${prio.length} clients à traiter en priorité</h4><div class="ectl">${prio.map(([c, e]) => encCarte(c, e, true)).join("")}</div>` : ""}
    <h4>Où en est chaque commercial</h4><div class="etw"><table class="etab epi"><thead><tr>${ENC_PIL.map(([id, nom]) => `<th scope="col" aria-sort="${encTriP !== id ? "none" : encSensP < 0 ? "descending" : "ascending"}"><button type="button" data-ep="${id}">${nom}<i aria-hidden="true">${encTriP !== id ? "↕" : encSensP < 0 ? "▼" : "▲"}</i></button></th>`).join("")}</tr></thead>
    <tbody>${vus.map(o => `<tr><th scope="row"><button type="button" data-ek="${esc(o.k)}">${esc(o.nom)}</button></th>${cel(o)}</tr>`).join("")}</tbody><tfoot><tr><th scope="row">Total</th>${cel(t)}</tr></tfoot></table></div>
    ${l.length > ENC_REPS ? `<button type="button" class="esuite" id="eReps" aria-expanded="${encReps}">${encReps ? "Replier le tableau" : `Voir les ${l.length} commerciaux`}</button>` : ""}
    <p class="hint ehint">« Sans action » : clients en retard sans aucune réponse notée. « Suites en retard » : la date prévue est passée. Touchez un commercial pour voir ses clients.</p>
    ${h.length > 1 ? `<h4>Retard total, balance après balance</h4><div class="etw"><table class="etab ehb"><thead><tr><th scope="col">Balance du</th><td></td><th scope="col">En retard</th><th scope="col">Clients</th></tr></thead><tbody>${[...h].reverse().map(x => `<tr><th scope="row">${encDate(x.d)}</th><td aria-hidden="true"><i style="width:${Math.round(x.ret / Math.max(...h.map(y => y.ret), 1) * 100)}%"></i></td><td>${eur(Math.round(x.ret))}</td><td>${x.n.toLocaleString("fr-FR")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
}
function encADecider() {
  const d = encD(), par = (a, b) => encEtat(b).retard - encEtat(a).retard, l = encDecide(d).sort(par), pris = d.clients.filter(c => c.n[0] && c.n[0].t === "decision" && encBilan_(c, d.base).retard).sort((a, b) => a.n[0].pour < b.n[0].pour ? -1 : 1);
  return `${encOk ? `<p class="pnone" role="status">${esc(encOk)}</p>` : ""}<p class="hint ehint">Un client arrive ici après une promesse non tenue ou deux relances sans résultat, quand la balance montre qu'il est toujours en retard. Touchez-le pour décider : le commercial verra votre décision dans son écran.</p>
    ${l.length ? `<div class="ectl">${l.map(c => encCarte(c, encEtat(c), true)).join("")}</div>` : `<p class="empty">Aucun client à décider.</p>`}
    ${pris.length ? `<h4>Décisions en cours</h4><div class="ectl">${pris.map(c => `<button type="button" class="ecl" data-ec="${esc(c.id)}"><span class="et"><b>${esc(c.nom)}</b><small><strong>${esc(c.n[0].act)}</strong>, à revoir le ${encDate(c.n[0].pour)}</small><small>${esc(encNom(c.com))}</small></span><span class="em"><b>${eur(encEtat(c).retard)}</b>${encJauge(encEtat(c))}</span></button>`).join("")}</div>` : ""}`;
}
function encAFaire() {
  const { jour, faits, reste } = encJournee(), tot = faits + jour.length, suite = reste.length - encPlus;
  const cases = tot > 30 ? `<p class="ejp" aria-hidden="true"><i style="width:${Math.round(faits / tot * 100)}%"></i></p>` : `<p class="ejs" aria-hidden="true">${Array.from({ length: tot }, (_, i) => `<i class="${i < faits ? "ok" : i === faits ? "on" : ""}"></i>`).join("")}</p>`;
  return `<section class="ehe" aria-labelledby="eJt"><div class="ehn"><h3 id="eJt">À faire aujourd'hui</h3>
    ${jour.length ? `<p class="ehg">${plur(jour.length, "client", "clients")}</p><p>${eur(Math.round(encSum(jour, o => encBilan_(o.c, encD().base).retard)))} en retard${faits ? `, ${plur(faits, "client déjà vu", "clients déjà vus")}` : ""}</p>` : `<p class="ehg">Tout est fait</p><p>${faits ? "Merci, vos réponses sont notées." : "Aucun client à voir."}</p>`}${tot ? cases : ""}</div>
    ${encOk ? `<p class="pnone" role="status">${esc(encOk)}</p>` : ""}
    ${jour.length ? `<div class="ectl">${jour.map(o => encCarte(o.c, encEtat(o.c))).join("")}</div>` : ""}</section>
    ${jour.length ? `<p class="hint ehint">Un appel suffit souvent. Notez la réponse et la prochaine action : le client sort de votre liste jusqu'à cette date.</p>` : ""}
    ${encPlus && reste.length ? `<h4>En avance sur la suite</h4><div class="ectl">${reste.slice(0, encPlus).map(o => encCarte(o.c, encEtat(o.c))).join("")}</div>` : ""}
    ${reste.length ? `<p class="hint ehint">${plur(reste.length, "autre client en retard attend", "autres clients en retard attendent")} une première action.</p>${suite > 0 ? `<button type="button" id="ePlus">Voir les suivants</button>` : ""}` : ""}`;
}
// Le retard d'un client par tranche. Un avoir ou un acompte se déduit de la dette la plus ancienne : la somme des quatre tranches est toujours égale au retard affiché
function encTranches(c, retard) {
  const ages = [encSur() ? 1 : 0, 31, 61, 91], t = c.t.map((v, i) => ages[i] > c.max && v > 0 ? v : 0); let moins = encRond_(t.reduce((s, v) => s + v, 0) - retard);
  for (let i = 3; i >= 0 && moins > 0; i--) { const d = Math.min(t[i], moins); t[i] = encRond_(t[i] - d); moins = encRond_(moins - d); }
  return t;
}
function encTableau() {
  const g = new Map(Object.keys(encD().noms).map(k => [k, []])); encD().clients.forEach(c => { if (!g.has(c.com)) g.set(c.com, []); g.get(c.com).push(c); });
  // Les plus gros retards d'abord, puis le tri choisi ; le tableau est replié pour que la liste des clients reste à portée
  const somme = cl => { const es = cl.map(encEtat), t = [0, 0, 0, 0]; cl.forEach((c, i) => encTranches(c, es[i].retard).forEach((v, n) => { t[n] += v; }));
    return { du: encSum(es, e => e.du), ret: encSum(es, e => e.retard), t0: t[0], t1: t[1], t2: t[2], t3: t[3], voir: es.filter(e => e.x).length }; };
  const cases = x => ENC_COLS.slice(1).map(([id, nom]) => `<td data-l="${id === "ret" ? "" : nom}" class="${id === "t3" && x.t3 >= .5 ? "bad" : ""}">${id === "voir" ? x.voir.toLocaleString("fr-FR") : Math.round(x[id]) || !/^t/.test(id) ? eur(Math.round(x[id])) : `<span class="nul">0</span>`}</td>`).join("");
  const l = [...g].map(([k, cl]) => ({ k, nom: encNom(k), ...somme(cl) }))
    .sort((a, b) => encSens * (encTri === "nom" ? a.nom.localeCompare(b.nom, "fr", { numeric: true }) : a[encTri] - b[encTri]) || b.ret - a.ret || b.du - a.du);
  const vus = l.filter((x, i) => encReps || i < ENC_REPS || x.k === encCom);
  return `<h4>Par commercial</h4><div class="etw"><table class="etab edi"><thead><tr>${ENC_COLS.map(([id, nom]) => `<th scope="col" aria-sort="${encTri !== id ? "none" : encSens < 0 ? "descending" : "ascending"}"><button type="button" data-et="${id}">${nom}<i aria-hidden="true">${encTri !== id ? "↕" : encSens < 0 ? "▼" : "▲"}</i></button></th>`).join("")}</tr></thead><tbody>${vus.map(x =>
    `<tr class="${encCom === x.k ? "on" : ""}"><th scope="row"><button type="button" data-ek="${esc(x.k)}" aria-pressed="${encCom === x.k}">${esc(encNom(x.k))}</button></th>${cases(x)}</tr>`).join("")}</tbody><tfoot><tr><th scope="row">Total</th>${cases(somme(encD().clients))}</tr></tfoot></table></div>
    ${l.length > ENC_REPS ? `<button type="button" class="esuite" id="eReps" aria-expanded="${encReps}">${encReps ? "Replier le tableau" : `Voir les ${l.length} commerciaux`}</button>` : ""}
    <details class="more emg"><summary>Lire ce tableau</summary><p class="hint ehint">Touchez un titre de colonne pour trier, une seconde fois pour inverser. Touchez un commercial pour ne voir que ses clients. Les jours de retard se comptent après l'échéance de la facture, et les quatre tranches additionnées donnent « En retard ». « À voir » : clients en retard qui attendent une action aujourd'hui, première action ou suite prévue.</p></details>`;
}
/* ---------- « Voir comme… » : la direction contrôle ce que reçoit chaque compte ----------
   Le script refait le tri du compte choisi, avec le même code que pour lui : l'app ne filtre rien elle-même. */
const encVueDe = d => { encDir = d.role === "direction"; encCom = null; encTous = false; encMail = false; encPlus = 0; encLim = ENC_MAX; encReps = false; encOk = ""; encOng = "pilote"; }; // l'écran tel qu'il s'ouvre pour ce compte
function encControle() {
  const l = [...encSrv.comptes].sort((a, b) => (a.role === "direction") - (b.role === "direction") || a.nom.localeCompare(b.nom, "fr"));
  $("eBody").innerHTML = `<div class="edir"><h3>Voir comme…</h3><p>Touchez un compte pour ouvrir son écran, en lecture seule. Le tri est refait par Google, comme quand cette personne se connecte.</p></div>
    ${encErr ? `<p class="shwarn" role="alert">${esc(encErr)}</p>` : ""}
    <p class="hint ehint">Comparez chaque total avec la ligne « Total REPRESENTANT » du même code dans la balance.</p>
    <div class="ectl">${l.map(a => `<button type="button" class="ecl" data-eco="${esc(a.email)}" ${encCharge || a.double ? "disabled" : ""}><span class="et"><b>${esc(a.nom)}</b><small>${esc(a.email)}</small>${
      a.double ? `<small class="ebad">Adresse écrite deux fois dans l'onglet « Accès » : ce compte ne reçoit rien.</small>` : a.role === "direction" ? `<small>Direction : tous les clients</small>`
      : a.par.map(p => `<small>${esc(p.code)} ${esc(p.nom)} : ${plur(p.n, "client", "clients")}, ${eur(p.du)}</small>`).join("") + (a.absents.length ? `<small class="ebad">Aucun client dans la balance pour le code ${esc(a.absents.join(", "))}</small>` : "")}</span>
      <span class="em">${encCharge === a.email ? "<small>Lecture…</small>" : a.double ? "" : `<b>${eur(a.du)}</b><small>${a.n.toLocaleString("fr-FR")} ${a.n > 1 ? "clients" : "client"}</small>`}</span></button>`).join("")}</div>`;
}
// Appelée directement par le toucher : rien avant getToken (iPhone)
async function encVoirComme(email) {
  if (encCharge) return; const jeton = getToken(), tour = encTour, box = $("encv").querySelector(".sbody"); encErr = ""; encCharge = email; encTops[3] = box.scrollTop; encDraw();
  let r = null;
  try { await jeton; r = (await viaScript("encours", { comme: email, test: TEST })).encours; if (!r || r.compte !== email) { r = null; throw new Error("script de suivi à mettre à jour"); } }
  catch (e) { if (tour === encTour) encErr = encPanne(e); }
  if (tour !== encTour || encCharge !== email) return; encCharge = ""; // écran quitté entre-temps
  if (!encCtl || encComme || $("encv").classList.contains("hidden")) return;
  if (r) { encComme = r; encVueDe(r); history.pushState({ e: 4 }, ""); }
  encDraw(); box.scrollTop = r ? 0 : encErr ? 0 : encTops[3];
}
function encBandeau() {
  if (!encComme) return "";
  const d = encComme, a = (encSrv.comptes || []).find(x => x.email === d.compte) || { nom: d.compte };
  return `<div class="ecom" role="status"><div><b>Vous voyez l'écran de ${esc(a.nom)}</b><small>${esc(d.compte)} · lecture seule · ${plur(d.clients.length, "client", "clients")}, total ${eur(encSum(d.clients, c => encBilan_(c, d.base).du))}</small></div>${encId === null ? `<button type="button" id="eFin">Changer de compte</button>` : ""}</div>`;
}
// Balance déposée à la main : si elle est ancienne, un client affiché en retard a peut-être payé depuis
function encVieux() {
  const j = encJours_(encD().date, encAuj()); if (j <= (encD().ageMax || 3)) return "";
  return `<p class="shwarn" role="status"><b>Balance ancienne de ${j} jours.</b> Un client a peut-être payé depuis : vérifiez avant de le relancer.</p>`;
}
function encHome() {
  if (!encSrv && encRelie()) { // la vraie source est en cours de lecture : ne pas montrer l'exemple à la place
    $("eBody").innerHTML = encEtape ? `<p class="empty" role="status">${encEtape}</p>` : `${encErr ? `<p class="shwarn" role="alert">${esc(encErr)}</p>` : ""}<div class="eact"><button type="button" class="primary" id="eLire">Réessayer</button><button type="button" id="eEx">Revenir à l'exemple</button></div>`; return; }
  const cherche = $("eq") ? $("eq").value : "", l = encVus(), es = l.map(encEtat), nr = es.filter(e => e.retard).length;
  $("eBody").innerHTML = `${encBandeau()}<div id="eEnv">${encEtatEnvoi()}</div>${encVieux()}${encSrv && encErr ? `<p class="shwarn" role="alert">${esc(encErr)} Les chiffres affichés sont ceux de la lecture précédente.</p>` : ""}${encChoix() ? `<div class="seg" role="group" aria-label="Vue"><button type="button" data-ev="0" aria-pressed="${!encDir}">${encD().role === "direction" ? "Mes clients" : "Vue commercial"}</button><button type="button" data-ev="1" aria-pressed="${encDir}">${encD().role === "direction" ? "Vision direction" : "Vue direction"}</button></div>` : ""}
    ${encDir ? encD().role === "direction" ? `<div class="edir"><h3>Vision direction</h3><p>Tous les clients de tous les commerciaux. Seule la direction voit cet écran.</p>${encSrv && encSrv.comptes && !encComme ? `<button type="button" id="eComme">Voir comme un commercial…</button>` : ""}</div>` : "" : encAFaire() + encConsignes() + (encD().gestion ? encResultat() : "")}
    ${encDir && encD().gestion ? `<div class="chips eong" role="group" aria-label="Vision direction">${[["pilote", "Pilotage"], ["decider", "À décider", encDecide(encD()).length], ["clients", "Clients"]].map(([k, n, nb]) => `<button type="button" data-eo="${k}" aria-pressed="${encOng === k}">${n}${nb ? `<i class="pas">${nb}</i>` : ""}</button>`).join("")}</div>` : ""}
    ${encDir && encD().gestion && encOng !== "clients" ? (encOng === "pilote" ? encPilotage() : encADecider()) + encSource() : `${encDir ? encTete(l, es) + encTableau() + "<h4>Les clients</h4>" : `<h4>Tous mes clients</h4><section class="eres"><p><b>${eur(Math.round(encSum(es, e => e.retard)))}</b> en retard${encMinimum()}, sur ${eur(Math.round(encSum(es, e => e.du)))} d'encours</p>${encBarre(encSomme(l, es))}</section>`}
    <input id="eq" type="search" placeholder="Nom ou code client" aria-label="Rechercher un client" autocomplete="off">
    <div class="seg hz efil" role="group" aria-label="Filtre"><button type="button" data-ef="0" aria-pressed="${!encTous}">En retard (${nr.toLocaleString("fr-FR")})</button><button type="button" data-ef="1" aria-pressed="${encTous}">Tous (${l.length.toLocaleString("fr-FR")})</button></div>
    <div id="eList" class="ectl"></div>${encSource()}
    ${encDir ? "" : `<button type="button" class="linkbtn" id="eMailB" aria-expanded="${encMail}">${encMail ? "Masquer" : "Voir"} l'e-mail du matin</button>
      ${encMail ? `<div class="quote"><b>Encours : ${plur(encJournee().jour.length || 1, "client", "clients")} à voir aujourd'hui</b>Bonjour,

Votre liste du jour est prête. Un appel suffit souvent : notez la réponse du client dans l'app, et il sort de votre liste.</div><p class="hint">Du lundi au vendredi, seulement s'il y a un client à voir. Ni nom de client ni montant dans l'e-mail. Cet envoi n'est pas encore programmé.</p>` : ""}`}`}`;
  if ($("eq")) { $("eq").value = cherche; $("eq").oninput = () => { encLim = ENC_MAX; encListe(); }; encListe(); }
}
const encMin = t => t === "promesse" ? 0 : 1; // une suite se fait au plus tôt demain
const encNomC = () => encD().clients.find(c => c.id === encId);
function encTexte(c) {
  const e = encEtat(c), s = eur(e.retard);
  return e.niv < 2 ? `Bonjour,\n\nSauf erreur de notre part, votre compte présente un solde échu de ${s} qui ne nous est pas encore parvenu.\n\nSi le règlement est déjà parti, merci de ne pas tenir compte de ce message. Sinon, pouvez-vous nous indiquer la date prévue ?\n\nBien cordialement,\nVotre commercial LIDIS`
    : `Bonjour,\n\nVotre compte présente un solde échu de ${s}, toujours en attente de règlement.\n\nPouvez-vous nous confirmer la date du règlement, ou nous appeler si un point vous pose problème ? Nous chercherons une solution ensemble.\n\nBien cordialement,\nVotre commercial LIDIS`;
}
const ENC_IC = { contact: trait('<path d="M14 6h7l4 10-5 4c2 4 5 7 9 9l4-5 9 4v8c0 3-2 5-5 5C20 41 7 28 7 13c0-4 3-7 7-7z"/>'), promesse: trait('<path d="M7 11h34v30H7zM7 20h34M16 6v9M32 6v9M17 31l5 5 9-10"/>'), litige: trait('<path d="M24 6 44 41H4zM24 19v10M24 35v.5"/>'), decision: trait('<path d="M24 5 40 11v13c0 9-7 15-16 19C15 39 8 33 8 24V11zM17 24l5 5 9-10"/>') };
const encPeut = () => encDir && !encComme && !!encD().gestion && encD().role !== "commercial"; // le script vérifie aussi que seule la direction décide
function encFiche() {
  const c = encNomC(), e = encEtat(c), f = encForm, base = encD().base, ages = [0, 31, 61, 91], fins = [30, 60, 90, Infinity];
  const sit = i => ages[i] > c.max ? ["en retard", e.niv === 2 ? "bad" : "mid"] : fins[i] <= c.max ? ["pas encore dû", ""] : ["peut-être échu", ""];
  const noms = ["Moins de 30 jours", "31 à 60 jours", "61 à 90 jours", "Plus de 90 jours"];
  const lignes = c.t.map((v, i) => v ? `<tr><th scope="row">${noms[i]}</th><td>${eur(v)}</td><td class="${v < 0 ? "" : sit(i)[1]}">${v < 0 ? "avoir ou acompte" : sit(i)[0]}</td></tr>` : "").join("") + (c.non ? `<tr><th scope="row">Pas encore échu</th><td>${eur(c.non)}</td><td></td></tr>` : "");
  const revient = f && (f.t === "decision" ? (f.act === "Livraisons à bloquer" ? "L'app ne bloque rien : faites-le dans l'ERP. " : "") + "Le commercial verra cette décision dans son écran, et le client reviendra dans sa liste à cette date s'il est toujours en retard." : f.t === "promesse" ? "Ce client reviendra dans votre liste le lendemain de cette date si le règlement n'est pas arrivé." : "Ce client reviendra dans votre liste à cette date s'il est toujours en retard.");
  const ps = c.t.map(v => Math.max(0, v)), av = encRond_(c.t.concat(c.non || 0).reduce((t, v) => t + Math.min(0, v), 0)), motif = e.dec ? (encPeut() ? "À décider : " : "Transmis à la direction : ") + e.dec : e.quoi;
  $("eBody").innerHTML = `${encBandeau()}<section class="ehe"><div class="ehn">${encDot(e.niv)}<h3>${esc(c.nom)}</h3><p>${esc(c.id)}, ${esc(encNom(c.com))}</p><p class="ehg">${eur(e.retard || e.du)}</p><p>${e.retard ? `en retard${encMinimum()}, sur ${eur(e.du)} d'encours` : "d'encours, aucun retard constaté"}</p></div>
    ${encSur() ? encBarre(ps, Math.max(0, c.non || 0), av) : ""}${e.retard ? `<p class="ewhy ${ENC_NIV[e.niv][0]}">${esc(motif)}</p>` : ""}</section>
    <p class="hint ehint">Délai de paiement : ${esc((c.delai || "").trim() || "non indiqué, 30 jours retenus")}.${base === "facture" ? " La balance donne l'âge des factures, pas leur échéance : le retard affiché est un minimum." : ""}</p>
    ${encErr ? `<p class="shwarn" role="alert">${esc(encErr)}</p>` : ""}
    ${encComme ? `<p class="hint ehint">Lecture seule : ici, le commercial note la réponse du client.</p>` : `<h4>${encPeut() ? "Réponse du client, ou décision" : "Qu'a répondu le client ?"}</h4><div class="ert">${Object.keys(ENC_T).filter(k => k !== "decision" || encPeut()).map(k => `<button type="button" data-en="${k}" aria-pressed="${!!f && f.t === k}">${ENC_IC[k]}<span>${ENC_T[k][0]}</span></button>`).join("")}</div>
    ${f ? `<div class="efm">${f.t === "promesse" ? "" : `<p class="eqa" id="eQa">${f.t === "decision" ? "Que décidez-vous ?" : "Quelle est la prochaine action ?"}</p><div class="cchips" role="group" aria-labelledby="eQa">${ENC_ACTIONS[f.t].map(a => `<button type="button" data-eac="${esc(a)}" aria-pressed="${f.act === a}">${a}</button>`).join("")}</div>`}
      <label class="fl"><span>${f.t === "promesse" ? "Date de règlement promise" : `${f.t === "decision" ? "À revoir le" : "À faire le"}${encMax_(f.t, f.act) ? ` (dans ${encMax_(f.t, f.act)} jours au plus)` : ""}`}</span><input type="date" id="eDt" value="${esc(f.pour)}" min="${encIso(encMin(f.t))}" max="${encIso(encMax_(f.t, f.act) || 90)}"></label>
      <label class="fl"><span>${ENC_T[f.t][2]}</span><input id="eCm" autocomplete="off" maxlength="200" value="${esc(f.txt)}"></label><p class="hint ehint">${revient}</p>
      <button type="button" class="primary wide" data-ea="ok">Enregistrer</button></div>` : ""}
    `}${encSur() ? "" : `<h4>Ancienneté des factures</h4><div class="etw"><table class="etab"><thead><tr><th scope="col">Âge</th><th scope="col">Montant</th><th scope="col">Situation</th></tr></thead><tbody>${lignes}</tbody></table></div>`}
    ${e.retard ? `<details class="more emg"><summary>Message à envoyer au client</summary><textarea class="lkta" id="eTxt" rows="11" aria-label="Message au client">${esc(encTexte(c))}</textarea><div class="eact">${!isDesktop() && navigator.share ? `<button type="button" data-ea="part">Envoyer par une autre appli</button>` : ""}<button type="button" data-ea="cop">Copier le texte</button></div><p class="hint" id="eCop" role="status"></p></details>` : ""}
    <h4>Historique</h4>${c.n.length ? `<ul class="ehl">${c.n.map(x => `<li><b>${ENC_T[x.t][1]}${x.t === "promesse" ? " pour le " + encDate(x.pour) : ""}</b>${x.t !== "promesse" && x.act ? `<small><strong>${esc(x.act)}${x.pour ? " le " + encDate(x.pour) : ""}</strong></small>` : ""}${x.txt ? `<small>« ${esc(x.txt)} »</small>` : ""}<small>Noté le ${encDate(x.le)}${x.par ? " par " + esc(x.par) : ""}${x.ref && encSrv ? ", en attente d'enregistrement" : ""}</small></li>`).join("")}</ul>` : `<p class="hint ehint">Aucune réponse notée pour ce client.</p>`}`;
}
const encDraw = () => { if ($("encv").classList.contains("hidden")) return; $("eQuoi").textContent = encSrv ? (encSrv.reel ? ", avec de vrais clients : ne montrez pas cet écran." : " : clients et montants inventés.") : encRelie() ? "." : " : clients et montants inventés."; $("eInfo").textContent = encSrv || !encRelie() ? "Balance du " + encDate(encD().date) + encD().date.replace(/^(\d{4}).*/, "/$1") : ""; if (encCtl && !encComme) encControle(); else if (encId !== null && encNomC()) encFiche(); else encHome(); };
const ENC_ERR = {
  "encours-comme": "Ce compte ne reçoit rien : son adresse n'est plus dans l'onglet « Accès », ou elle y est écrite deux fois.",
  "encours-prepare": "Le dossier privé des encours n'est pas encore créé : lancez « preparerEncours » dans le script de suivi.",
  "encours-acces": "Votre compte n'a pas accès à ces encours. La direction peut l'ajouter dans le Sheet « Encours – accès ».",
  "encours-partage": "Le dossier des encours est partagé avec une personne qui ne devrait pas y avoir accès. Rien n'est affiché tant que ce n'est pas corrigé.",
  "encours-fichier": "Aucune balance âgée dans le dossier privé.",
  "encours-colonnes": "La balance âgée n'a pas la présentation attendue.",
  "encours-representants": "La balance âgée n'est pas éditée par représentant : impossible de savoir à qui sont les clients.",
  "encours-totaux": "Les totaux de la balance âgée ne tombent pas juste : le fichier est sans doute incomplet. Rien n'est affiché.",
  "encours-ferme": "Les encours ne sont pas encore ouverts.",
  "encours-note": "La date ou la réponse n'a pas été acceptée. Vérifiez la date."
};
function encSource() {
  if (encComme) return `<div class="esrc"><small>Balance triée par Google pour <b>${esc(encComme.compte)}</b> : ${plur(encComme.clients.length, "client reçu", "clients reçus")}.</small></div>`;
  if (encSrv) {
    return `<div class="esrc"><small>${encSrv.reel ? "Balance triée" : "Fichier d'essai trié"} par Google pour <b>${esc(encSrv.compte)}</b> : ${plur(encSrv.clients.length, "client reçu", "clients reçus")}, ${encSrv.role === "direction" ? "accès direction" : "vos clients seulement"}.</small><button type="button" class="linkbtn" id="eEx">Revenir à l'exemple</button></div>`; }
  return `<div class="esrc"><button type="button" id="eLire" ${encEtape ? "disabled" : ""}>${encEtape || "Lire mes clients"}</button><small>Affiche les clients liés à votre compte Google, et eux seuls.</small></div>${encErr ? `<p class="shwarn" role="alert">${esc(encErr)}</p>` : ""}`;
}
// Erreur du script ou de la connexion, en français simple
function encPanne(e) {
  const m = String((e && e.message) || "erreur").replace(/^script : /, "");
  if (m === "auth") { token = null; tokenExp = 0; SS.del("tok"); prepareJeton(); } // le prochain essai redemande la connexion
  return ENC_ERR[m] || (e && e.connexion ? m : /auth$/.test(m) ? "Connexion Google refusée. Réessayez avec votre compte @" + C.domain + "." : /mettre à jour/.test(m) ? "Le script de suivi n'a pas encore la dernière partie « encours » : il faut coller la nouvelle version." : !navigator.onLine || /fetch|load failed|network|réseau/i.test(m) ? "Pas de réseau, ou Google ne répond pas. Réessayez dans un instant." : "Google n'a pas répondu comme prévu (" + m + "). Réessayez.");
}
// Appelée directement par le toucher : rien avant getToken, sinon l'iPhone bloque la fenêtre de connexion (voir prepareJeton).
// discret = sans toucher (ouverture de l'app) : seulement si la connexion est déjà là, et sans message d'erreur.
async function encLire(discret) {
  if (encEtape || (discret && !jetonOk())) return;
  const jeton = getToken(), tour = encTour, debut = Date.now(); encErr = ""; encEtape = "Lecture de votre liste…"; if (!discret) encDraw();
  try {
    await jeton; const r = (await viaScript("encours", { test: TEST })).encours;
    if (!r || !Array.isArray(r.clients) || !r.base) throw new Error("script de suivi à mettre à jour");
    if (tour !== encTour) return;
    const passe = !encSrv; encSrv = r; encEx = null; encLu = Date.now(); encReposer(debut); encCompte(); if (encAttente().length) encEnvoyer();
    if (passe) { encDir = r.role === "direction"; encLim = ENC_MAX; encCom = null; encMail = false; encOk = ""; if (encId !== null) { encForm = null; history.back(); } } // une fiche de l'exemple était ouverte
  } catch (e) { if (tour === encTour && !discret) encErr = encPanne(e); }
  finally { if (tour === encTour) { encEtape = ""; if (!encForm) encDraw(); renderHome(); } }
}
const encMaj = () => { if (TEST && encRelie() && !encEtape) encLire(true); }; // tient la pastille à jour, sans fenêtre de connexion
/* Réponses en attente : le script met plusieurs secondes à répondre, le commercial n'attend pas. La réponse est prise en compte tout de suite,
   envoyée en arrière-plan, et gardée dans la tablette jusqu'à la confirmation de Google : code client et texte saisi, jamais le nom ni les montants. */
const encFile = () => { try { const l = JSON.parse(ls.get("encFile")); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
const encFileSet = l => ls.set("encFile", JSON.stringify(l));
const encAttente = () => { const qui = (encSrv ? encSrv.compte : ls.get("email") || "").toLowerCase(); return encRelie() ? encFile().filter(x => x.compte === qui) : []; };
let encPartis = [], encStop = ""; // réponses confirmées depuis peu ; raison de l'arrêt du dernier envoi
const encDeNote = x => ({ t: x.t, le: x.le, pour: x.pour, txt: x.txt, act: x.act, par: "", ref: x.ref });
const encMeme = (n, x) => n.t === x.t && n.pour === x.pour && (n.txt || "") === x.txt && n.act === x.act && n.le >= x.le;
// Une lecture faite pendant un envoi ne contient pas encore la réponse : on la repose. Déjà dans le Sheet (réponse de Google perdue) : on ne la renvoie pas.
function encReposer(debut) {
  const deja = encAttente().filter(x => { const c = encSrv.clients.find(k => k.id === x.client); return c && c.n.some(n => encMeme(n, x)); }).map(x => x.ref);
  if (deja.length) encFileSet(encFile().filter(x => !deja.includes(x.ref)));
  encPartis = encPartis.filter(x => x.fin > debut);
  encAttente().concat(encPartis.filter(x => x.compte === encSrv.compte.toLowerCase())).forEach(x => {
    const c = encSrv.clients.find(k => k.id === x.client); if (c && !c.n.some(n => encMeme(n, x))) c.n.unshift(encDeNote(x));
  });
}
const encVu = () => { if ($("eEnv")) $("eEnv").innerHTML = encEtatEnvoi(); renderHome(); }; // seule cette zone change : ne jamais redessiner pendant une saisie ou une recherche
// Un seul envoi à la fois, dans l'ordre. jeton = getToken() appelé dans le toucher
async function encEnvoyer(jeton) {
  if (encEnvoi) { if (jeton) jeton.catch(() => {}); return; }
  encEnvoi = true; encStop = ""; const vus = new Set(); let x;
  try {
    await jeton;
    while ((x = encAttente().find(y => !vus.has(y.ref)))) {
      vus.add(x.ref); if (!jetonOk()) throw new Error("auth");
      const mini = encIso(encMin(x.t)); if (x.pour < mini) { x.pour = mini; encFileSet(encFile().map(y => y.ref === x.ref ? { ...y, pour: mini } : y)); } // envoi repris un autre jour : la suite se fait au plus tôt demain
      try {
        const note = (await viaScript("encours-note", { client: x.client, type: x.t, pour: x.pour, act: x.act, txt: x.txt, ref: x.ref, test: TEST })).note; if (!note) throw new Error("script de suivi à mettre à jour");
        encPartis.push({ ...x, fin: Date.now() }); encFileSet(encFile().filter(y => y.ref !== x.ref)); encPose(x, note);
      } catch (e) {
        if (!/encours-(note|acces)$/.test(e.message)) throw e;
        encFileSet(encFile().map(y => y.ref === x.ref ? { ...y, refus: encPanne(e) } : y)); // refusée : les autres peuvent quand même partir
      }
      encVu();
    }
  } catch (e) { encStop = encPanne(e); }
  encEnvoi = false; if (encAttente().length) { encOk = ""; const v = $("eBody").querySelector(".pnone"); if (v) v.remove(); } // ne pas laisser « C'est noté » à côté de l'alerte
  encVu();
}
function encPose(x, note) { // note confirmée, ou null = réponse abandonnée
  const c = encSrv && encSrv.clients.find(k => k.id === x.client), i = c ? c.n.findIndex(n => n.ref === x.ref) : -1;
  if (i >= 0) c.n.splice(i, 1, ...(note ? [note] : [])); encCompte();
}
function encEtatEnvoi() {
  const l = encSrv && !encComme ? encAttente() : []; if (!l.length) return "";
  const nom = x => { const c = encSrv.clients.find(k => k.id === x.client); return esc(c ? c.nom : x.client); }, refus = l.filter(x => x.refus), att = l.filter(x => !x.refus);
  if (encEnvoi) return `<p class="hint ehint" role="status">${plur(l.length, "réponse", "réponses")} en cours d'enregistrement. Vous pouvez continuer.</p>`;
  return (att.length ? `<div class="shwarn" role="alert"><b>${plur(att.length, "réponse n'est pas encore enregistrée", "réponses ne sont pas encore enregistrées")}</b> : ${att.map(nom).join(", ")}. ${esc(encStop)} Rien n'est perdu, la tablette garde votre saisie.<div class="eact"><button type="button" data-er="1">Réessayer</button></div></div>` : "")
    + refus.map(x => `<div class="shwarn" role="alert"><b>Réponse refusée</b> : ${nom(x)}, ${ENC_T[x.t][0].toLowerCase()}${x.txt ? ", « " + esc(x.txt) + " »" : ""}. ${esc(x.refus)}<div class="eact"><button type="button" data-er="1">Réessayer</button><button type="button" data-ex="${esc(x.ref)}">Supprimer cette réponse</button></div></div>`).join("");
}
function encNoter() {
  const c = encNomC(), f = encForm; if (!c || !f || encComme) return;
  f.txt = $("eCm").value.replace(/\s+/g, " ").trim();
  if (!f.act) { encErr = f.t === "decision" ? "Choisissez une décision." : "Choisissez la prochaine action."; encDraw(); return; }
  f.pour = $("eDt").value; if (!f.pour || f.pour < encIso(encMin(f.t)) || f.pour > encIso(encMax_(f.t, f.act))) { encErr = "Choisissez une date entre le " + encDate(encIso(encMin(f.t))) + " et le " + encDate(encIso(encMax_(f.t, f.act))) + "."; encDraw(); return; }
  if (f.t === "litige" && !f.txt) { encErr = "Indiquez en quelques mots le motif du litige."; encDraw(); return; }
  const x = { ref: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10), compte: encSrv ? encSrv.compte.toLowerCase() : "", client: c.id, t: f.t, le: encAuj(), pour: f.pour, txt: f.txt, act: f.act };
  const jeton = encSrv && getToken(); // directement dans le toucher (iPhone)
  if (encSrv) encFileSet(encFile().concat(x));
  c.n.unshift(encDeNote(x)); encErr = ""; encCompte();
  const n = encJournee().jour.length; encOk = encDir ? "C'est noté." : "C'est noté. " + (n ? "Il reste " + plur(n, "client", "clients") + " pour aujourd'hui." : "Votre liste du jour est terminée.");
  encTops[1] = 0; encForm = null; renderHome(); if (encSrv) encEnvoyer(jeton); history.back();
}
addEventListener("online", () => { if (TEST && jetonOk() && encAttente().length) encEnvoyer(); });
function encOubli() { encTour++; encSrv = encComme = null; encCtl = false; encCharge = ""; encEtape = encErr = ""; }
function openEnc() {
  if (!TEST) return;
  encId = null; encForm = null; encCtl = false; encComme = null; encCharge = ""; encTops = {}; encOng = "pilote"; encTriP = "suites"; encSensP = -1; encReps = false; encTri = "ret"; encSens = -1; encOk = encErr = ""; encLim = ENC_MAX; encDir = !!encSrv && encSrv.role === "direction"; encCom = null; encTous = false; encMail = false; encPlus = 0; prepareJeton();
  $("encv").classList.remove("hidden"); document.body.style.overflow = "hidden"; history.pushState({ e: 1 }, "");
  if (encRelie() && (!encSrv || Date.now() - encLu > 6e5)) encLire(!!encSrv && isoJour(new Date(encLu)) === encAuj()); // plus de 10 minutes : on relit, et le premier toucher du jour redemande la connexion si besoin
  encDraw(); $("encv").querySelector(".sbody").scrollTop = 0;
}
document.addEventListener("visibilitychange", () => { if (TEST && document.visibilityState === "visible") { if (index.length) renderHome(); if (Date.now() - encLu > 6e5) encMaj(); } }); // app rouverte le lendemain
$("eClose").onclick = () => history.back();
addEventListener("popstate", e => {
  if ($("encv").classList.contains("hidden")) return;
  const niv = e.state && e.state.e;
  if (niv === 1 || niv === 3 || niv === 4) {
    if (niv < 4 && encComme) { encComme = null; encVueDe(encMoi()); }
    encId = null; encForm = null; encErr = ""; encCtl = niv >= 3; encDraw(); $("encv").querySelector(".sbody").scrollTop = encTops[niv] || 0;
  }
  else { $("encv").classList.add("hidden"); $("eBody").innerHTML = ""; document.body.style.overflow = ""; encId = null; encForm = null; encComme = null; encCtl = false; renderHome(); }
});
$("eBody").oninput = e => { if (encForm && e.target.id === "eCm") encForm.txt = e.target.value; if (encForm && e.target.id === "eDt") encForm.pour = e.target.value; };
$("eBody").onclick = async ev => {
  const b = ev.target.closest("button"); if (!b) return; const d = b.dataset, box = $("encv").querySelector(".sbody");
  if (b.id === "eLire") { encLire(); return; }
  if (d.ea === "ok") { encNoter(); return; }
  if (d.er) { const jeton = getToken(); encEnvoyer(jeton); encDraw(); return; }
  if (d.ex) { const x = encFile().find(y => y.ref === d.ex); encFileSet(encFile().filter(y => y.ref !== d.ex)); if (x) encPose(x, null); encOk = ""; encDraw(); renderHome(); return; }
  if (d.ea === "part") { try { await navigator.share({ text: $("eTxt").value }); } catch (e) { if (!e || e.name !== "AbortError") $("eCop").textContent = "Envoi impossible sur cet appareil."; } return; }
  if (d.ea === "cop") { try { await navigator.clipboard.writeText($("eTxt").value); $("eCop").textContent = "Texte copié."; } catch (e) { $("eCop").textContent = "Copie impossible : sélectionnez le texte du message."; } return; }
  if (b.id === "eSuite") { encSuite(); return; }
  if (b.id === "eComme") { encTops[1] = box.scrollTop; encCtl = true; encErr = ""; history.pushState({ e: 3 }, ""); encDraw(); box.scrollTop = 0; return; }
  if (d.eco) { encVoirComme(d.eco); return; }
  if (b.id === "eFin") { history.go(-1); return; }
  if (d.ec) { encTops[encNiv()] = box.scrollTop; encId = d.ec; encForm = encPeut() && encOng === "decider" && encEtat(encNomC()).dec ? { t: "decision", act: "", pour: encIso(3), txt: "" } : null; encOk = encErr = ""; history.pushState({ e: 2 }, ""); encDraw(); box.scrollTop = 0; return; }
  if (b.id === "eEx") { encLim = ENC_MAX; encOubli(); ls.set("encRelie", ""); encDir = false; encCom = null; encOk = ""; }
  else if (d.ev) { encLim = ENC_MAX; encDir = d.ev === "1"; encCom = null; encOk = ""; }
  else if (d.ek !== undefined) { encLim = ENC_MAX; if (encD().gestion && encOng !== "clients") { encOng = "clients"; encCom = d.ek; encReps = false; encDraw(); box.scrollTop = 0; return; } encCom = encCom === d.ek ? null : d.ek; }
  else if (d.ef) { encLim = ENC_MAX; encTous = d.ef === "1"; }
  else if (b.id === "ePlus") encPlus += ENC_PAR_JOUR;
  else if (d.et) { if (encTri === d.et) encSens = -encSens; else { encTri = d.et; encSens = d.et === "nom" ? 1 : -1; } }
  else if (b.id === "eReps") encReps = !encReps;
  else if (b.id === "eMailB") encMail = !encMail;
  else if (d.en) { encErr = ""; encForm = encForm && encForm.t === d.en ? null : { t: d.en, act: d.en === "promesse" ? ENC_ACTIONS.promesse[0] : "", pour: encIso(d.en === "promesse" ? 7 : ENC_SUITE[d.en] || 3), txt: encForm ? encForm.txt : "" }; }
  else if (d.eac) { encErr = ""; encForm.act = d.eac; if (ENC_DECIDE[d.eac]) encForm.pour = encIso(ENC_DECIDE[d.eac][1]); }
  else if (d.eo) { encOng = d.eo; encOk = ""; encReps = false; encCom = null; encLim = ENC_MAX; }
  else if (d.ep) { if (encTriP === d.ep) encSensP = -encSensP; else { encTriP = d.ep; encSensP = d.ep === "nom" ? 1 : -1; } }
  else return;
  encDraw();
};

/* ---------- l'app peut-elle s'ouvrir sans réseau ? (affiché en bas de l'écran) ---------- */
let offlineReady = null;
async function checkOffline() {
  try {
    if (!("serviceWorker" in navigator) || !self.caches) { offlineReady = false; return; }
    for (let i = 0; i < 20; i++) {
      const ok = !!navigator.serviceWorker.controller && !!(await caches.match("index.html", { ignoreSearch: true })) && !!(await caches.match("vendor/pdf.worker.min.js"));
      if (ok !== offlineReady) { offlineReady = ok; offBadge(); try { render(); } catch (e) {} }
      if (ok) return;
      await new Promise(r => setTimeout(r, 3000));
    }
  } catch (e) {}
}
navigator.serviceWorker && navigator.serviceWorker.addEventListener("controllerchange", () => checkOffline());
// Pastille dans la barre du haut : verte quand l'app s'ouvre sans réseau, jaune tant qu'elle s'y prépare
// Verte seulement quand l'app s'ouvre sans réseau ET que tous les documents sont dans la tablette.
function offState() {
  if (offlineReady === null) return null;
  if (!offlineReady) return "prep";
  if (syncing) return "dl";
  const missing = index.filter(f => shown(f) && !have.has(f.id)).length;
  if (!ls.get("lastSync") || missing) return "miss";
  return "ok";
}
const HORLOGE = '<circle cx="24" cy="24" r="18"/><path d="M24 13v11l7 5"/>';
function offBadge() {
  const b = $("offBadge"), s = offState(); if (!b || !s) return;
  const L = { ok: ['<path d="m9 25 10 10 20-22"/>', "Hors ligne OK"], prep: [HORLOGE, "Hors ligne en préparation"], dl: [HORLOGE, "Téléchargement en cours"], miss: ['<path d="M24 8v20M24 38v1"/>', "Documents incomplets"] }[s];
  b.classList.remove("hidden"); b.classList.toggle("ok", s === "ok"); b.classList.toggle("wait", s !== "ok");
  b.innerHTML = trait(L[0]) + '<span class="bl">' + L[1] + "</span>"; b.setAttribute("aria-label", L[1]);
}
$("offBadge").onclick = () => {
  const s = offState(), missing = index.filter(f => shown(f) && !have.has(f.id)).length;
  alert2({
    ok: "L'app et tous vos documents sont dans la tablette : vous pouvez l'utiliser chez vos clients, même en mode avion.",
    prep: "L'app se prépare pour fonctionner sans réseau. Gardez la connexion (Wi-Fi de préférence) jusqu'à ce que la pastille devienne verte, puis fermez et rouvrez l'app.",
    dl: "Les documents se téléchargent. Gardez l'app ouverte, en Wi-Fi, jusqu'à ce que la pastille devienne verte.",
    miss: `${missing} document(s) ne sont pas encore dans la tablette. Touchez « Mettre à jour » en Wi-Fi et attendez la pastille verte.`
  }[s] || "");
};

/* ---------- remontée des erreurs dans le suivi (pour diagnostiquer une tablette à distance) ---------- */
const APPV = "v2.55";
const sysInfo = (() => { const u = navigator.userAgent; const a = u.match(/Android [\d.]+/), i = u.match(/OS (\d+)_(\d+)/), c = u.match(/Chrome\/(\d+)/);
  return [a ? a[0] : i ? "iOS " + i[1] + "." + i[2] : "", c ? "Chrome " + c[1] : /Safari/.test(u) ? "Safari" : "", matchMedia("(display-mode: standalone)").matches ? "app installée" : "navigateur"].filter(Boolean).join(", "); })();
const errSeen = new Set(); const lastErrs = [];
function reportError(where, e) {
  const msg = String((e && (e.message || e.reason && e.reason.message)) || e || "erreur").slice(0, 120);
  const key = where + "|" + msg; if (errSeen.has(key) || errSeen.size > 20) return; errSeen.add(key);
  track("erreur", null, `${where} : ${msg} (${sysInfo}, ${APPV})`);
  lastErrs.push(new Date().toLocaleTimeString("fr-FR") + " " + where + " : " + msg); if (lastErrs.length > 8) lastErrs.shift();
}
window.addEventListener("error", e => { if (e.message) reportError("App", e.message + (e.filename ? " @" + e.filename.split("/").pop() + ":" + e.lineno : "")); });
window.addEventListener("unhandledrejection", e => reportError("App", e.reason));

/* ---------- Ruptures : signalées une seule fois au service achats de l'entrepôt ; les commerciaux suivants ajoutent « mon client aussi » ---------- */
let rupts = {}; try { rupts = JSON.parse(ls.get("rupts") || "{}"); } catch (e) {}
const ruptKey = (wh, code) => wh + "|" + String(code).replace(/^0+/, "");
const ruptSave = list => { rupts = {}; for (const r of list) rupts[r.key] = r; ls.set("rupts", JSON.stringify(rupts)); };
async function syncRuptures() {
  if (!C.trackUrl || !stock) return;
  // Signalements dont l'article est revenu en stock : la tablette demande leur clôture
  const retour = Object.values(rupts).filter(r => { const a = (stock.w[r.wh] || []).find(x => x[0].replace(/^0+/, "") === r.code.replace(/^0+/, "")); return a && stockOf(a).total > 0; }).map(r => r.key);
  const j = await viaScript("ruptures", { retour });
  if (Array.isArray(j.ruptures)) ruptSave(j.ruptures);
}
/* Retour en stock : chaque commercial est prévenu pour les ruptures qu'il a signalées ou rejointes (« mon client aussi »).
   Tout se passe dans la tablette, sans e-mail ni changement du script : « veille » = ruptures suivies par ce commercial,
   « retours » = articles revenus, montrés à l'ouverture puis gardés dans « Nouveautés » pendant newDays jours. */
const lsList = k => { try { const v = JSON.parse(ls.get(k) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
const ruptMine = r => { const me = (ls.get("email") || "").toLowerCase(); return !!me && (String(r.par || "").toLowerCase() === me || String(r.aussi || "").toLowerCase().split(", ").some(x => x.split(" ")[0] === me)); };
const stockArt = r => ((stock && stock.w[r.wh]) || []).find(a => a[0].replace(/^0+/, "") === String(r.code).replace(/^0+/, ""));
const enStock = r => { const a = stockArt(r); return !!a && stockOf(a).total > 0; };
function checkRetours() {
  if (!stock) return;
  const veille = new Map(lsList("veille").map(r => [r.key, r])), now = Date.now();
  for (const r of Object.values(rupts)) if (ruptMine(r) && !veille.has(r.key)) veille.set(r.key, { key: r.key, wh: r.wh, code: r.code, le: r.le });
  const retours = [];
  for (const r of lsList("retours")) {
    if (!r.vu && !enStock(r)) { if (!veille.has(r.key)) veille.set(r.key, { key: r.key, wh: r.wh, code: r.code, le: r.le }); } // reparti avant d'être vu : on continue de le suivre
    else if (now - r.at < C.newDays * DAY || !r.vu) retours.push(r);
  }
  for (const r of [...veille.values()]) if (enStock(r)) { veille.delete(r.key); if (!retours.some(x => x.key === r.key && (!x.vu || Math.abs(Date.parse(x.le) - Date.parse(r.le)) < 6e4))) retours.push({ ...r, at: now, vu: false }); }
  ls.set("veille", JSON.stringify([...veille.values()])); ls.set("retours", JSON.stringify(retours));
}
// Articles à montrer : ceux pas encore vus à l'ouverture, tous les récents avec le bouton « Nouveautés »
const retoursFor = auto => { const seen = new Set(); return lsList("retours").reverse().filter(r => (!auto || !r.vu) && enStock(r) && !seen.has(r.key) && seen.add(r.key)); };
const retoursHtml = list => list.length ? `<div class="retours"><p><b>De retour en stock</b></p><div class="pst">${list.map(r => stockRow(stockArt(r),
  `<small>${esc((WH.find(w => w[0] === r.wh) || [])[1] || "")} · rupture signalée le ${esc(new Date(r.le).toLocaleDateString("fr-FR"))}</small>`)).join("")}</div></div>` : "";
const retoursVus = () => { if ($("mBody").querySelector(".retours")) ls.set("retours", JSON.stringify(lsList("retours").map(r => enStock(r) ? { ...r, vu: true } : r))); };
const who = e => String(e || "").split("@")[0];
function ruptBox(a, wh) {
  if (!wh || !C.trackUrl) return "";
  const r = rupts[ruptKey(wh, a[0])], me = (ls.get("email") || "").toLowerCase();
  const inner = r
    ? `<span class="rinfo">Rupture signalée aux achats par ${esc(who(r.par))} le ${esc(new Date(r.le).toLocaleDateString("fr-FR"))}${r.n > 1 ? ` · ${r.n} demandes` : ""}</span>`
      + ((r.par.toLowerCase() === me || (r.aussi || "").toLowerCase().includes(me + " ")) ? `<span class="rinfo ok">Vous êtes compté dans la demande ✓</span>` : `<button class="rbtn" data-rplus>Mon client aussi</button>`)
    : `<button class="rbtn" data-rsig>Signaler la rupture aux achats</button>`;
  return `<div class="rbox" data-rk="${esc(ruptKey(wh, a[0]))}" data-code="${esc(a[0])}" data-des="${esc(a[1])}">${inner}</div>`;
}
async function ruptSend(box, commentaire) {
  const [wh] = box.dataset.rk.split("|");
  const st = t => { let m = box.querySelector(".rmsg"); if (!m) { m = document.createElement("span"); m.className = "rmsg"; box.appendChild(m); } m.textContent = t; };
  if (!navigator.onLine) return st("Pas de réseau : réessayez dès que la tablette est connectée.");
  box.querySelectorAll("button").forEach(b => b.disabled = true); st("Envoi en cours…"); box.classList.add("part");
  try {
    await getToken();
    const j = await viaScript("rupture", { wh, code: box.dataset.code, des: box.dataset.des, commentaire, test: TEST });
    if (!j.rupture) throw new Error("script de suivi à mettre à jour");
    rupts[j.rupture.key] = j.rupture; ls.set("rupts", JSON.stringify(rupts));
    track("rupture", null, box.dataset.des + " (" + box.dataset.code + ")" + (j.sent ? " signalée" : " +1"));
    const a = [box.dataset.code, box.dataset.des];
    box.outerHTML = ruptBox(a, wh).replace("</div>", `<span class="rmsg">${j.sent ? "Merci : le service achats " + esc((WH.find(w => w[0] === wh) || [])[1] || "") + " est prévenu." : j.deja ? "Déjà compté." : "Merci : votre demande est ajoutée, sans nouvel e-mail."}</span></div>`);
  } catch (e) { box.classList.remove("part"); box.querySelectorAll("button").forEach(b => b.disabled = false); st("Envoi impossible. " + motifEnvoi(e.message)); }
}
document.addEventListener("click", e => {
  const b = e.target.closest(".rbox button"); if (!b) return;
  e.stopPropagation(); const box = b.closest(".rbox");
  if (b.hasAttribute("data-rplus")) return ruptSend(box, "");
  if (b.hasAttribute("data-rsig")) { box.innerHTML = `<textarea class="lkta rcom" rows="2" placeholder="Commentaire facultatif : client, quantité demandée…"></textarea><button class="rbtn primary" data-rgo>Envoyer aux achats</button><button class="rbtn" data-rno>Annuler</button>`; box.querySelector("textarea").focus(); return; }
  if (b.hasAttribute("data-rgo")) return ruptSend(box, box.querySelector("textarea").value.trim());
  if (b.hasAttribute("data-rno")) box.outerHTML = ruptBox([box.dataset.code, box.dataset.des], box.dataset.rk.split("|")[0]);
}, true);

/* ---------- Signaler un dysfonctionnement : commentaire + captures, envoyés par e-mail via le script de suivi ---------- */
function bugContext() {
  let last = null; try { last = JSON.parse(ls.get("last") || "null"); } catch (e) {}
  const lf = last && index.find(f => f.id === last.id);
  const t6n = tarif ? Object.keys(tarif).length : 0;
  return [
    ["Commercial", ls.get("email") || "?"],
    ["Version", APPV + (TEST ? " (TEST)" : "")],
    ["Appareil", sysInfo + " · écran " + screen.width + "×" + screen.height + " · " + (isDesktop() ? "mode ordinateur" : "mode tablette/téléphone") + " · " + (navigator.onLine ? "en ligne" : "hors ligne")],
    ["Écran", bugFrom || "accueil"],
    ["Dernier document", lf ? title(lf.name) + " (p. " + (last.page || 1) + ")" : "—"],
    ["Documents", have.size + " / " + index.length + " dans la tablette"],
    ["Dernière mise à jour", ls.get("lastSync") ? new Date(+ls.get("lastSync")).toLocaleString("fr-FR") : "?"],
    ["Stock", stock ? "du " + new Date(stock.at).toLocaleDateString("fr-FR") : (ls.get("stockState") || "non chargé")],
    ["T6", t6n ? t6n + " prix" : (ls.get("tarifState") || "non chargé")],
    ["Dossier admin", ls.get("adminState") || "?"],
    ["Erreurs récentes", lastErrs.length ? lastErrs.join(" | ") : "aucune"],
    ["Navigateur", navigator.userAgent]
  ];
}
let bugFrom = "";
async function shrinkImg(file) {
  const img = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const cv = document.createElement("canvas"); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
  cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL("image/jpeg", 0.82);
}
function bugMenu() {
  const pics = [];
  $("mt").textContent = "Signaler un dysfonctionnement";
  $("mBody").innerHTML = `<p class="foot" style="margin:0 0 8px">Décrivez ce qui ne va pas. Votre nom, la version de l'app, la tablette et l'écran utilisé sont joints automatiquement.</p>
    <textarea id="bgTx" class="lkta" rows="5" placeholder="Ex. : le prix T6 n'apparaît pas sur le catalogue Boissons, page 4."></textarea>
    <h3 class="shh">Captures d'écran <small>(facultatif, 3 maximum)</small></h3>
    <div class="shopts"><label class="bgadd"><input type="file" id="bgFile" accept="image/*" multiple hidden>📎 Ajouter une capture</label></div>
    <div id="bgPics" class="bgpics"></div>
    <details class="more"><summary>Informations jointes</summary><p class="foot" style="word-break:break-word">${bugContext().map(([k, v]) => `<b>${esc(k)}</b> : ${esc(v)}`).join("<br>")}</p></details>
    <div class="shopts"><button class="primary" id="bgSend">Envoyer le signalement</button></div>
    <p id="bgMsg" class="shmsg"></p>`;
  $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden"); document.querySelector(".modal").scrollTop = 0;
  $("ok").textContent = "Fermer";
  $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").textContent = "C'est noté"; $("ok").onclick = closeNews; };
  const msg = t => { $("bgMsg").textContent = t; };
  const show = () => { $("bgPics").innerHTML = pics.map((u, i) => `<span><img src="${u}" alt=""><button data-rm="${i}" aria-label="Retirer">✕</button></span>`).join(""); };
  $("bgPics").onclick = e => { const b = e.target.closest("[data-rm]"); if (b) { pics.splice(+b.dataset.rm, 1); show(); } };
  $("bgFile").onchange = async () => {
    for (const f of [...$("bgFile").files].slice(0, 3 - pics.length)) { try { pics.push(await shrinkImg(f)); } catch (e) { msg("Image illisible : " + f.name); } }
    $("bgFile").value = ""; show();
  };
  $("bgSend").onclick = async () => {
    const tx = $("bgTx").value.trim();
    if (!tx && !pics.length) return msg("Décrivez le problème ou ajoutez une capture.");
    if (!navigator.onLine) return msg("Pas de réseau : réessayez dès que la tablette est connectée.");
    $("bgSend").disabled = true; $("bgSend").innerHTML = `<i class="tourne" aria-hidden="true"></i>Envoi en cours`; msg("");
    try {
      await getToken();
      const j = await viaScript("signalement", { texte: tx, infos: bugContext(), images: pics });
      if (!j.sent) throw new Error("script de suivi à mettre à jour");
      track("signalement", null, tx.slice(0, 80));
      msg("Merci, votre signalement a bien été envoyé."); $("bgSend").textContent = "Envoyé ✓";
    } catch (e) { $("bgSend").disabled = false; $("bgSend").textContent = "Envoyer le signalement"; msg("Envoi impossible. " + motifEnvoi(e.message)); }
  };
}
$("bugBtn").onclick = () => { bugFrom = "accueil" + (cat !== "all" ? " › " + cat : "") + ($("q").value.trim() ? " › recherche « " + $("q").value.trim() + " »" : ""); bugMenu(); };

/* ---------- déconnexion : rend la tablette à zéro (changement d'utilisateur, remise à plat) ---------- */
function wipeDb() {
  return new Promise(ok => {
    try { if (idb) idb.close(); } catch (e) {}
    try { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => ok(); } catch (e) { ok(); }
    setTimeout(ok, 4000);
  });
}
async function logout() {
  const b = $("doOut"); if (b) { b.disabled = true; b.textContent = "Déconnexion…"; }
  track("déconnexion");
  try { await flushTrack(); } catch (e) {}
  try { if (token && window.google && google.accounts && google.accounts.oauth2) google.accounts.oauth2.revoke(token, () => {}); } catch (e) {}
  token = null; tokenExp = 0;
  // n'efface que les données de cette version (la vraie app et la version de test ne se touchent pas)
  for (const st of [sessionStorage, localStorage]) {
    try { for (const k of Object.keys(st)) if (k.startsWith("test:") === TEST) st.removeItem(k); } catch (e) {}
  }
  try { await caches.delete(PAGE_CACHE); } catch (e) {}
  await wipeDb();
  location.replace(location.pathname);
}
function askLogout() {
  const off = !navigator.onLine;
  $("mt").textContent = "Se déconnecter ?";
  $("mBody").innerHTML = `<p>Tous les catalogues et documents enregistrés sur cette tablette seront supprimés.</p>
    <p>Pour vous reconnecter, il faudra du réseau (Wi-Fi de préférence) et retélécharger l'ensemble des documents.</p>
    ${dossiersPerdus()}${TEST && encAttente().length ? `<p><strong>${plur(encAttente().length, "réponse d'encours n'est pas encore enregistrée et sera perdue", "réponses d'encours ne sont pas encore enregistrées et seront perdues")}.</strong></p>` : ""}${off ? '<p><strong>Vous êtes actuellement sans réseau : vous ne pourrez pas vous reconnecter tout de suite.</strong></p>' : ""}
    <div class="mrow"><button id="noOut">Annuler</button><button class="danger" id="doOut">Se déconnecter</button></div>`;
  $("ok").classList.add("hidden");
  $("ov").classList.remove("hidden");
  const close = () => { $("ov").classList.add("hidden"); $("ok").classList.remove("hidden"); $("mt").textContent = "Quoi de neuf"; };
  $("noOut").onclick = close;
  $("doOut").onclick = logout;
  $("noOut").focus({ preventScroll: true });
}
$("logoutBtn").onclick = askLogout;

/* ---------- démarrage ---------- */
function showHello() { document.body.classList.add("onboard"); $("hello").classList.remove("hidden"); }
function showMain() { document.body.classList.remove("onboard"); $("hello").classList.add("hidden"); $("main").classList.remove("hidden"); $("syncBtn").classList.remove("hidden"); }
function checkPrompt() {
  const last = +ls.get("lastSync") || 0;
  const due = Date.now() - last > C.syncEveryHours * 3600e3;
  if (!due || !navigator.onLine || syncing || !index.length) return;
  if (token && tokenExp > Date.now() + 60000) { sync(); return; }
  $("promptTx").textContent = "Mise à jour quotidienne : touchez pour récupérer les derniers catalogues (en Wi-Fi de préférence).";
  $("prompt").classList.remove("hidden");
}
/* conditions d'utilisation, à accepter avant la première connexion */
const CGU = `<div class="cgutxt">
<h3>Usage professionnel</h3><p>L'app est réservée aux collaborateurs de LIDIS, pour leur activité commerciale. Elle s'utilise avec votre compte Google @lidis.fr.</p>
<h3>Confidentialité des documents</h3><p>Les catalogues, books, offres et fiches techniques sont des documents internes. Ils ne doivent pas être transmis en dehors de LIDIS, sauf les pages partagées à un client avec le bouton « Partager », dans le cadre de votre activité.</p>
<h3>Suivi d'utilisation</h3><p>Pour suivre l'adoption de l'outil, l'app enregistre avec votre adresse e-mail : les ouvertures de l'app, les mises à jour, les documents consultés, les pages partagées et le type d'appareil. Ces informations sont consultables uniquement par la direction commerciale et conservées 12 mois au plus.</p>
</div>`;
const cguOk = () => !!ls.get("cguAccepted");
$("cgu").checked = cguOk(); $("loginBtn").disabled = !cguOk();
// Le navigateur peut recocher la case tout seul en revenant sur la page : on suit l'état réel de la case.
addEventListener("pageshow", () => { if (!syncing) $("loginBtn").disabled = !$("cgu").checked; });
$("cgu").onchange = () => {
  $("loginBtn").disabled = !$("cgu").checked;
  if ($("cgu").checked) { ls.set("cguAccepted", new Date().toISOString()); track("conditions acceptées"); } else ls.set("cguAccepted", "");
};
$("cguLink").onclick = e => {
  e.preventDefault(); $("mt").textContent = "Conditions d'utilisation"; $("mBody").innerHTML = CGU; $("ov").dataset.key = ls.get("seenMsg") || "";
  $("ov").classList.remove("hidden"); document.querySelector(".modal").scrollTop = 0;
  $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").onclick = closeNews; };
};
$("syncBtn").onclick = sync; $("loginBtn").onclick = () => { if ($("cgu").checked) { if (!cguOk()) ls.set("cguAccepted", new Date().toISOString()); sync(); } }; $("promptBtn").onclick = sync;
$("promptLater").onclick = () => $("prompt").classList.add("hidden");
addEventListener("online", () => { $("state").textContent = stateText(); checkPrompt(); });
addEventListener("offline", () => { $("state").textContent = stateText(); });

if (TEST) {
  document.title = "TEST – " + document.title;
  const b = document.createElement("div"); b.id = "testBand";
  b.textContent = "TEST " + APPV + " · pas chez les clients";
  b.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#d62828;color:#fff;font:700 13px/1.2 Montserrat,sans-serif;text-align:center;padding:5px 8px;pointer-events:none;opacity:.92";
  document.body.appendChild(b); document.body.style.paddingBottom = "28px";
}
/* ---------- Création client (version de test) ----------
   Le commercial remplit la fiche en 6 étapes, chez le client, même sans réseau. Tout est gardé dans la tablette
   (IndexedDB, « meta/dossiers ») au fur et à mesure. À l'envoi, le script de suivi range le dossier dans un
   dossier Drive privé, envoie le dossier complet à l'ADV et la fiche livraison à la logistique, puis la tablette
   efface les pièces, photos et signature. Sans réseau, le dossier attend et part à la mise à jour suivante. */
const CL = {
  sites: ["Bordeaux", "Hautefort", "Montauban"], // le script envoie le dossier à l'adresse du site choisi
  activites: ["Boulangerie", "Alimentation", "Tabac", "Station", "GMS", "Autres"],
  jours: ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"],
  horaires: ["7h-19h", "8h-20h", "7h-13h", "24h/24", "7h-13h / 15h-19h", "8h-12h / 14h-18h"], // les plus courants, à toucher puis à ajuster
  creneaux: ["Comme les horaires d'ouverture", "Avant l'ouverture", "Le matin", "L'après-midi"],
  consignes: ["Code / digicode", "Interphone", "Accès poids lourd difficile", "Stationnement difficile", "Livrer en réserve", "Chambre froide", "Reprise palettes"],
  qualites: ["Gérant", "Responsable", "Directeur", "Associé"],
  // Rappels affichés à l'étape 2 (non modifiables par le commercial). Délai : article 9.1 des CGV, à garder identique
  reglement: ["Règlement par virement ou prélèvement", "LCR non acceptée", "Paiement à 30 jours à compter de la date d'émission de la facture",
    "Acompte de 50 % par virement pour une première commande d'au moins 1 000 € TTC"],
  steps: ["Client", "Adresses & règlement", "Horaires & livraison", "E-mails & site", "Récapitulatif", "Pièces & signature"]
};
let dossiers = [], dCur = null, dStep = 0, dRetour = false; // dRetour : une étape est corrigée depuis le récapitulatif
const RECAP = 4, SIGNATURE = 5;
const dSave = async () => { if (dCur) dCur.updated = Date.now(); await put("meta", "dossiers", dossiers); };
const dNew = () => ({ id: "D" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), created: Date.now(), updated: Date.now(), status: "brouillon",
  f: { activite: "", livIdem: true, facIdem: true, horaires: {}, creneaux: [CL.creneaux[0]], sansLiv: [], consignes: [], qualite: "Gérant" }, ph: {}, sig: "", gps: null });
const statusLabel = d => envois.has(d.id) ? ["Envoi en cours…", "wait"] : ({ brouillon: ["À terminer", "draft"], attente: ["En attente d'envoi", "wait"], envoye: ["Envoyé", "ok"], erreur: ["Envoi à refaire", "err"] })[d.status] || ["", ""];

// Petits outils de contrôle
const digits = s => String(s || "").replace(/\D/g, "");
function luhn(n) { let s = 0; for (let i = 0; i < n.length; i++) { let d = +n[n.length - 1 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } s += d; } return s % 10 === 0; }
const siretOk = s => { const d = digits(s); return d.length === 14 && (luhn(d) || d.startsWith("356000000")); };
/* Adresse de facturation électronique (réforme) : SIREN, SIREN_SIRET, SIREN_SIRET_CodeRoutage ou SIREN_Suffixe
   (formats de l'annuaire officiel, portail Chorus Pro). Vide : le SIREN du client, tenu à jour tant que personne ne l'a changé. */
const idFactureNet = s => { const v = String(s || "").replace(/\s/g, "").replace(/^0225:/, ""); return /^\d{14}$/.test(v) ? v.slice(0, 9) + "_" + v : v; };
const idFactureOk = s => { const v = idFactureNet(s), t = v.match(/^\d{9}_(\d{14})(_|$)/); return /^\d{9}(_[^\s_]+){0,2}$/.test(v) && luhn(v.slice(0, 9)) && (!t || t[1].startsWith(v.slice(0, 9))); };
function idFactureDefaut(f) {
  const siren = siretOk(f.siret) ? digits(f.siret).slice(0, 9) : "";
  if (siren && (!String(f.idFacture || "").trim() || f.idFacture === f._idAuto)) f.idFacture = f._idAuto = siren;
}
const tvaFrom = siren => { const n = +siren; return "FR" + String((12 + 3 * (n % 97)) % 97).padStart(2, "0") + siren; };
function ibanOk(s) {
  const v = String(s || "").replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(v) || (v.startsWith("FR") && v.length !== 27)) return false;
  const r = (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, c => c.charCodeAt(0) - 55);
  let m = 0; for (const ch of r) m = (m * 10 + +ch) % 97; return m === 1;
}
const fmtIban = s => String(s || "").replace(/\s/g, "").toUpperCase().replace(/(.{4})/g, "$1 ").trim();
const mailOk = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || "").trim());
const telOk = s => digits(s).length >= 10;

// Photo prise avec la tablette : réduite (1600 px) et compressée en JPEG pour l'envoi
function readPhoto(file, max = 1600) {
  return new Promise((ok, ko) => {
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name || "")) {
      if (file.size > 8e6) return ko(new Error("PDF trop lourd (8 Mo maximum)."));
      const r = new FileReader(); r.onload = () => ok({ name: file.name, type: "application/pdf", data: String(r.result).replace(/^data:[^;,]*/, "data:application/pdf") }); r.onerror = () => ko(r.error); r.readAsDataURL(file); return;
    }
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height)), cv = document.createElement("canvas");
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      const cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url); ok({ name: (file.name || "photo").replace(/\.\w+$/, "") + ".jpg", type: "image/jpeg", data: cv.toDataURL("image/jpeg", 0.8) });
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error("Image illisible.")); };
    img.src = url;
  });
}

/* Écran d'accueil : « Mes dossiers clients » */
function renderDossiers() {
  const box = $("dossiers"); if (!box) return;
  renderHome();
  renderKbis(); renderComptes();
  // Les Kbis à ajouter restent en tête, même anciens : la limite de 12 ne doit jamais les cacher
  const list = dossiers.slice().sort((a, b) => kbisOuvert(b) - kbisOuvert(a) || b.updated - a.updated).filter((d, i) => i < 12 || kbisOuvert(d));
  box.classList.toggle("hidden", !list.length);
  box.innerHTML = list.length ? `<h3>Mes dossiers clients</h3>` + list.map(d => {
    const [lab, cls] = kbisOuvert(d) ? kbisLabel(d) : d.code ? ["Compte ouvert", "ok"] : statusLabel(d), nm = d.f.raison || d.f.enseigne || "Nouveau client";
    return `<button class="dos" data-dos="${esc(d.id)}"><span><b>${esc(nm)}</b><small>${d.status === "brouillon" ? `Étape ${dEtape(d)} sur ${CL.steps.length} · ` : ""}${esc(d.f.ville || "")}${d.f.ville ? " · " : ""}${new Date(d.updated).toLocaleDateString("fr-FR")}${d.code ? " · code client " + esc(d.code) : ""}</small></span><em class="st ${cls}">${esc(lab)}</em></button>`;
  }).join("") : "";
}
$("dossiers").onclick = e => {
  const b = e.target.closest("[data-dos]"); if (!b) return;
  const d = dossiers.find(x => x.id === b.dataset.dos); if (!d) return;
  ouvreDossier(d);
};
function ouvreDossier(d) {
  if (kbisOuvert(d)) return askKbis(d);
  if (d.status === "envoye") return dossierEnvoye(d);
  if (d.status === "attente" || d.status === "erreur") return askSend(d);
  openClient(d);
}

/* Dossier déjà envoyé : qui a reçu quoi, et chaque e-mail peut repartir. L'app n'a plus les pièces : le script les reprend dans le Drive. */
function dossierEnvoye(d) {
  alert2(""); prepareJeton(); $("mt").textContent = kbisNom(d);
  $("mBody").innerHTML = `<p>Dossier envoyé le ${new Date(d.sentAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}. Les pièces et la signature ont été effacées de la tablette.</p>${suiviHtml(d)}<div id="dRenv"></div>`;
  renvoiListe(d, $("dRenv"));
}
const renvoyable = d => (d.envois || []).some(e => e.n); // e.n : le script a gardé de quoi renvoyer
function renvoiListe(d, box, msg) {
  box.innerHTML = (msg || "") + envoisHtml(d.envois, renvoyable(d)) + (renvoyable(d) ? "" : `<p class="hint">Ce dossier a été envoyé avant la fonction « Renvoyer » : ses e-mails ne peuvent pas repartir d'ici.</p>`);
  if (msg) box.scrollIntoView({ block: "start" });
  const cours = [...envois.keys()].find(k => k.startsWith("renvoi " + d.id + " ")); if (cours) return renvoiSuivre(d, box, envois.get(cours));
  for (const b of box.querySelectorAll("[data-rv]")) b.onclick = () => {
    const e = d.envois.find(x => x.n === b.dataset.rv), li = b.closest("li"), q = document.createElement("div"); if (!e) return;
    for (const x of box.querySelectorAll(".rvq")) x.remove(); for (const x of box.querySelectorAll("[data-rv]")) x.hidden = x === b;
    q.className = "rvq"; q.innerHTML = `<p>Un second e-mail partira${e.n === "client" ? " au client" : e.prevu ? " à " + esc(e.prevu) : ""}${TEST ? " (en test : à vous)" : ""}.</p><div class="mrow"><button type="button" class="primary" data-oui>Renvoyer</button><button type="button" data-non>Annuler</button></div>`;
    li.append(q);
    q.querySelector("[data-non]").onclick = () => renvoiListe(d, box);
    // Rien avant sendRenvoi : la connexion Google doit partir de ce toucher (voir prepareJeton)
    q.querySelector("[data-oui]").onclick = () => renvoiSuivre(d, box, sendRenvoi(d, e.n));
  };
}
function renvoiSuivre(d, box, envoi) {
  envoiVue(box, "Renvoi de l'e-mail"); const vue = box.firstElementChild;
  envoi.then(err => { if (vue.isConnected) renvoiListe(d, box, err === "" ? "" : `<div class="rverr" role="alert">${err === "connexion" ? "<p>La connexion à Google n'a pas abouti. Réessayez.</p>" : motifHtml(err, "<b>L'e-mail n'est pas reparti.</b> ")}</div>`); });
}
function sendRenvoi(d, qui) { return enCours("renvoi " + d.id + " " + qui, () => renvoiEnvoi(d, qui)); }
// Rend "" si l'e-mail est reparti, sinon la raison
async function renvoiEnvoi(d, qui) {
  if (!navigator.onLine) return "Pas de réseau pour l'instant";
  try {
    const tok = await getToken(), cle = crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random(); // même clé si le réseau coupe et que l'app réessaie : jamais deux e-mails
    const j = await posteScript({ token: tok, action: "renvoi", id: d.id, qui, cle });
    if (j && j.error === "auth") jetonRefuse();
    if (!j || !j.ok) throw new Error(j && j.error ? j.error + (j.detail ? " : " + j.detail : "") : "réponse invalide");
    if (!j.renvoi) throw new Error("script de suivi à mettre à jour"); // ancien script : il répond « ok » sans rien envoyer
    const neuf = (j.envois || []).find(e => e.n === qui);
    d.envois = d.envois.map(e => { if (e.n !== qui) return e; const x = { ...(neuf || e), ok: true, erreur: "", re: Date.now() }; if (qui === "client") { delete x.a; delete x.prevu; } return x; }); // l'adresse du client n'est pas gardée
    track("client", null, "renvoi " + qui);
    await put("meta", "dossiers", dossiers);
    return "";
  } catch (e) { reportError("Renvoi client", e); return e.connexion ? "connexion" : e.message || "erreur"; }
}
function askSend(d) {
  prepareJeton();
  $("mt").textContent = d.f.raison || "Dossier client";
  $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden");
  $("ok").textContent = "Fermer"; $("ok").onclick = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").textContent = "C'est noté"; $("ok").onclick = closeNews; };
  const suivre = envoi => {
    envoiVue($("mBody"), "Envoi du dossier"); const vue = $("mBody").firstElementChild;
    envoi.then(() => { if (vue.isConnected) dessine(); oublierAdresse(d); }); // fenêtre fermée ou remplacée entre-temps : rien à afficher
  };
  const dessine = () => {
    if (d.status === "envoye") { $("mBody").innerHTML = `<div class="done"><h3>✓ Dossier envoyé</h3>${envoisHtml(d.envois) || `<p>L'entrepôt et la livraison l'ont reçu${d.clientMail ? `, et le client reçoit par e-mail ${d.clientMail}` : ""}.</p>`}</div>`; return; }
    $("mBody").innerHTML = (d.status === "erreur" ? d.errCo ? `<p>La connexion à Google est à refaire : elle sera demandée à l'envoi.</p>` : motifHtml(d.err) + partiels(d) : `<p>Ce dossier est complet. Il partira dès qu'il y a du réseau.</p>`)
      + `<div class="mrow"><button class="primary" id="dSendNow">Envoyer maintenant</button><button id="dEdit">Modifier</button></div><p class="shmsg" id="dMsg" role="status"></p>`;
    $("dSendNow").onclick = () => { if (!navigator.onLine) { $("dMsg").textContent = "Pas de réseau pour l'instant."; return; } suivre(sendDossier(d, true)); };
    $("dEdit").onclick = () => { $("ok").onclick(); d.status = "brouillon"; dSave(); openClient(d); };
  };
  if (envois.has(d.id)) suivre(envois.get(d.id)); else dessine();
}

/* Envoi en cours : visible, et jamais deux fois. Un second toucher rejoint l'envoi déjà parti (envois), il n'en lance pas d'autre. */
const envois = new Map(); // identifiant du dossier → promesse de l'envoi en cours
function envoiVue(box, titre) {
  box.innerHTML = `<div class="envoi" role="status"><h3>${titre} en cours</h3><div class="convoi" aria-hidden="true"><i></i></div><p>Gardez l'app ouverte, cela peut prendre une minute.</p></div>`;
  const p = box.querySelector(".envoi p");
  setTimeout(() => { if (p.isConnected) p.textContent = "Toujours en cours : les photos et les PDF sont lourds. Gardez l'app ouverte."; }, 20000);
}
// Qui a reçu quoi : compte rendu du script, e-mail par e-mail. Le client peut voir cet écran : rien d'interne ici.
const envoisHtml = (l, renvoi) => !l || !l.length ? "" : `<ul class="recus">${l.map(e => `<li class="${e.ok ? "ok" : "ko"}"><b>${esc(e.qui)}</b><span>${esc(e.quoi)}</span>`
  + (e.ok ? `<em>${e.re ? "Renvoyé le " + new Date(e.re).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "Envoyé"}${e.a ? (e.re ? ", à " : " à ") + esc(e.a) : ""}</em>${TEST && e.prevu ? `<small>Dans la vraie app : ${esc(e.prevu)}</small>` : ""}`
    : `<em>Non envoyé${e.prevu ? " à " + esc(e.prevu) : ""}</em>${e.erreur ? `<small>${esc(/invalid|incorrect|non valide/i.test(e.erreur) ? "Adresse refusée." : "Google a refusé cet e-mail.")} Le dossier est bien créé : envoyez-lui le récapitulatif et les CGV vous-même.</small>` : ""}`) + (renvoi && e.n ? `<button type="button" data-rv="${esc(e.n)}">Renvoyer</button>` : "") + "</li>").join("")}</ul>`;
// Raison d'un échec, en clair. Le texte technique reste disponible, replié.
const MOTIFS = [
  [/^autorisation|googleapis\.com\/auth|pas autorisé à appeler|permission to call/i, "Le script LIDIS n'a pas encore le droit de ranger le dossier dans le Drive. Prévenez le responsable de l'app, puis renvoyez le dossier."],
  [/load failed|failed to fetch|networkerror|network connection|abort|timed? ?out|délai/i, "La connexion a été coupée pendant l'envoi. Réessayez."],
  [/lock|verrou/i, "Le serveur est occupé. Réessayez dans une minute."],
  [/à mettre à jour|action inconnue/i, "Le script LIDIS doit d'abord être mis à jour. Prévenez le responsable de l'app."],
  [/^trop de /i, "Le nombre d'envois du jour est atteint. Réessayez demain."],
];
function motifEnvoi(err) {
  const t = String(err || ""), m = MOTIFS.find(x => x[0].test(t));
  if (m) return m[1];
  return t && t.length < 90 && !/https?:|exception|error|json|token/i.test(t) ? t.replace(/\.$/, "") + "." : "Le serveur n'a pas pu enregistrer l'envoi. Réessayez dans quelques minutes.";
}
const motifHtml = (err, titre = "<b>L'envoi n'a pas abouti.</b> ") => { const m = motifEnvoi(err), t = String(err || ""); return `<p>${titre}${esc(m)}</p>${t && t.replace(/\.$/, "") !== m.replace(/\.$/, "") ? `<details class="tech"><summary>Détail technique</summary><p>${esc(t)}</p></details>` : ""}`; };
// Envoi interrompu : ce qui est déjà parti ne repartira pas
const partiels = d => (d.envois || []).some(e => e.ok) ? `<p>Une partie des e-mails est déjà partie. Le prochain envoi ne fera que le reste.</p>${envoisHtml(d.envois)}` : "";
// Envoi au script. Réseau coupé en route (l'iPhone dit « Load failed ») : un second essai, sans risque de doublon car le script reconnaît l'identifiant.
async function posteScript(corps) {
  for (let essai = 1; ; essai++) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 240000);
    try {
      const r = await fetch(C.trackUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(corps), signal: stop.signal });
      return await r.json();
    } catch (e) {
      if (essai > 1 || !(e instanceof TypeError) || !navigator.onLine) throw e;
      await new Promise(ok => setTimeout(ok, 2000));
    } finally { clearTimeout(t); }
  }
}

/* Suite donnée au dossier : code client saisi par l'ADV (page compte.html, ouverte depuis son e-mail) et résultat de la
   vérification de l'entreprise au BODACC, faite par le script à la réception. Celle-ci n'apparaît que dans la fenêtre du
   dossier, jamais sur l'accueil ni à la fin de la saisie : le client peut regarder l'écran. */
const suiviHtml = d => `${d.status === "envoye" ? `<p><b>${d.code ? "Compte ouvert, code client " + esc(d.code) : "Compte pas encore ouvert par l'ADV"}</b></p>` : ""}
  ${d.sante ? `<p class="sante${/^⚠/.test(d.sante) ? " al" : ""}">${esc(d.sante)}</p>` : ""}`;
function renderComptes() {
  const box = $("cptRap"), l = dossiers.filter(d => d.code && !d.codeVu);
  box.classList.toggle("hidden", !l.length);
  box.innerHTML = l.length ? `<p>${l.map(d => `<b>Compte ouvert : ${esc(kbisNom(d))}</b><small>Code client ${esc(d.code)}, vous pouvez passer commande</small>`).join("")}</p><div><button type="button" id="cptVu">Vu</button></div>` : "";
  if (l.length) $("cptVu").onclick = async () => { for (const d of l) d.codeVu = true; await put("meta", "dossiers", dossiers); renderDossiers(); };
}
async function syncComptes() {
  const l = dossiers.filter(d => d.status === "envoye" && (!d.code || Date.now() - d.sentAt < 60 * DAY)).slice(-100); // un code récent peut encore être corrigé
  if (!l.length || !navigator.onLine || !token || tokenExp < Date.now() + 60000) return;
  try {
    const j = await viaScript("comptes", { ids: l.map(d => d.id) }), c = j.comptes || {}; let n = 0; // ancien script : pas de « comptes »
    for (const d of l) if (c[d.id] && c[d.id] !== d.code) { d.code = c[d.id]; d.codeVu = false; n++; }
    if (n) { await put("meta", "dossiers", dossiers); renderDossiers(); }
  } catch (e) { reportError("Comptes ouverts", e); }
}

/* Kbis ajouté après coup : le dossier part sans attendre, puis l'app le réclame.
   d.kbis = { st, at, pause, err } ; st : « du » (à ajouter), « attente » (photo prise, pas encore partie), « erreur », « ok ».
   Rappels : pastille et liste tout de suite, bandeau sur l'accueil dès le lendemain ; « Plus tard » le masque 2 jours. */
const KBIS_DEBUT = 1, KBIS_PAUSE = 2;
const kbisOuvert = d => d.status === "envoye" && !!d.kbis && d.kbis.st !== "ok";
const kbisDus = () => dossiers.filter(d => kbisOuvert(d) && d.kbis.st === "du").sort((a, b) => a.sentAt - b.sentAt);
const kbisLabel = d => ({ du: ["Kbis à ajouter", "due"], attente: ["Kbis en attente d'envoi", "wait"], erreur: ["Kbis à renvoyer", "err"] })[d.kbis.st];
const kbisNom = d => d.f.raison || "Dossier client";
function renderKbis() {
  const box = $("kbisRap"), now = Date.now();
  const l = kbisDus().filter(d => now - d.sentAt > KBIS_DEBUT * DAY && now > (d.kbis.pause || 0));
  box.classList.toggle("hidden", !l.length);
  if (!l.length) { box.innerHTML = ""; return; }
  const j = Math.floor((now - l[0].sentAt) / DAY);
  box.innerHTML = `<p><b>${l.length > 1 ? l.length + " Kbis à ajouter" : "Kbis à ajouter : " + esc(kbisNom(l[0]))}</b><small>${l.length > 1 ? "Le plus ancien : " + esc(kbisNom(l[0])) + ", dossier" : "Dossier"} envoyé il y a ${plur(j, "jour", "jours")}</small></p>
    <div><button type="button" class="primary" data-kr="add">Ajouter</button><button type="button" data-kr="later">Plus tard</button></div>`;
  box.onclick = async e => {
    const b = e.target.closest("[data-kr]"); if (!b) return;
    if (b.dataset.kr === "add") { if (l.length === 1) askKbis(l[0]); else $("dossiers").scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    for (const d of l) d.kbis.pause = Date.now() + KBIS_PAUSE * DAY;
    await put("meta", "dossiers", dossiers); renderDossiers();
  };
}
function kbisMail(d) {
  const t = "Bonjour,\n\nPour finaliser l'ouverture de votre compte LIDIS" + (d.f.raison ? " (" + d.f.raison + ")" : "") + ", il nous manque votre extrait Kbis de moins de 3 mois.\n\n"
    + "Pouvez-vous me l'envoyer en réponse à ce message ? Une photo lisible ou un PDF suffit.\n\nMerci d'avance,";
  location.href = "mailto:" + encodeURIComponent(d.f.email || "").replace(/%40/g, "@") + "?subject=" + encodeURIComponent("Votre Kbis pour l'ouverture de votre compte LIDIS") + "&body=" + encodeURIComponent(t);
}
function askKbis(d) {
  const p = d.ph && d.ph.kbis, close = () => { $("ov").classList.add("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").textContent = "C'est noté"; $("ok").onclick = closeNews; };
  $("mt").textContent = "Kbis : " + kbisNom(d);
  $("mBody").innerHTML = `<p>Dossier envoyé le ${new Date(d.sentAt).toLocaleDateString("fr-FR")} sans Kbis. ${p ? "Le Kbis est dans la tablette, il reste à l'envoyer." : "Ajoutez-le ici : il rejoint le dossier et part à l'ADV."}</p>
    ${suiviHtml(d)}
    ${d.kbis.err && d.kbis.st === "erreur" ? motifHtml(d.kbis.err) : ""}
    <div class="ph"><div class="phl"><b>Kbis de moins de 3 mois</b><small>${p ? "✓ " + (p.type === "application/pdf" ? esc(p.name) : "photo enregistrée") : "Pas encore fourni"}</small></div>
      ${p && p.type !== "application/pdf" ? `<img src="${p.data}" alt="">` : ""}
      <label class="phb${p ? " alt" : ""}"><input type="file" accept="image/*,application/pdf" id="kFile" hidden>${p ? "Reprendre" : "Photo ou fichier"}</label></div>
    ${p ? `<button type="button" class="primary wide" id="kSend">Envoyer le Kbis à l'ADV</button>` : `<button type="button" class="wide" id="kMail">Demander le Kbis au client par e-mail</button>
      <button type="button" class="linkbtn" id="kDone">L'ADV l'a déjà reçu : ne plus me le rappeler</button>`}
    <p class="shmsg" id="kMsg" role="status"></p><h3 class="shh">E-mails déjà envoyés</h3><div id="dRenv"></div>`;
  renvoiListe(d, $("dRenv"));
  $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden");
  $("ok").textContent = "Fermer"; $("ok").onclick = close;
  $("kFile").onchange = async e => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    try { const ph = await readPhoto(file); d.ph = { ...d.ph, kbis: ph }; Object.assign(d.kbis, { st: "attente", err: "" }); await put("meta", "dossiers", dossiers); renderDossiers(); askKbis(d); }
    catch (err) { $("kMsg").textContent = err.message || "Photo impossible."; }
  };
  const suivre = envoi => {
    envoiVue($("mBody"), "Envoi du Kbis"); const vue = $("mBody").firstElementChild;
    envoi.then(ok => {
      if (!vue.isConnected) return; // fenêtre fermée entre-temps
      if (ok) { $("mBody").innerHTML = `<div class="done"><h3>✓ Kbis envoyé à l'ADV</h3><p>Il est rangé dans le dossier du client et effacé de la tablette.</p></div>`; return; }
      askKbis(d); if (d.kbis.st === "attente") $("kMsg").textContent = "Le Kbis partira à la prochaine mise à jour avec du réseau.";
    });
  };
  if (envois.has("kbis " + d.id)) suivre(envois.get("kbis " + d.id));
  else if (p) $("kSend").onclick = () => suivre(sendKbis(d, true));
  else {
    $("kMail").onclick = () => { kbisMail(d); $("kMsg").textContent = "Votre messagerie s'ouvre avec le message prêt" + (d.f.email ? "." : " : ajoutez l'adresse du client."); };
    $("kDone").onclick = async () => { kbisFini(d); await put("meta", "dossiers", dossiers); renderDossiers(); close(); };
  }
}
// Kbis reçu : plus rien à garder que le résumé
function kbisFini(d) { d.kbis = { st: "ok", at: Date.now() }; d.ph = {}; delete d.f.email; }
function sendKbis(d, interactive) { return enCours("kbis " + d.id, () => kbisEnvoi(d, interactive)); }
// Lance l'envoi, ou rend celui qui est déjà en cours. Rien d'asynchrone avant : la connexion Google doit partir du toucher.
function enCours(cle, lance) {
  if (!envois.has(cle)) { const p = lance().finally(() => { envois.delete(cle); renderDossiers(); }); envois.set(cle, p); renderDossiers(); }
  return envois.get(cle);
}
async function kbisEnvoi(d, interactive) {
  if (!d.ph || !d.ph.kbis) return false;
  if (!navigator.onLine) { d.kbis.st = "attente"; await put("meta", "dossiers", dossiers); renderDossiers(); return false; }
  try {
    const tok = interactive ? await getToken() : (token && tokenExp > Date.now() + 60000 ? token : null);
    if (!tok) { d.kbis.st = "attente"; return false; }
    const envoye = d.ph.kbis;
    const j = await posteScript({ token: tok, action: "kbis", id: d.id, piece: envoye });
    if (j && j.error === "auth") jetonRefuse();
    if (!j || !j.ok) throw new Error(j && j.error ? j.error + (j.detail ? " : " + j.detail : "") : "réponse invalide");
    if (!j.kbis) throw new Error("script de suivi à mettre à jour"); // ancien script : il répond « ok » sans rien enregistrer
    if (d.ph.kbis !== envoye) { d.kbis.st = "attente"; return false; } // photo reprise pendant l'envoi
    kbisFini(d); track("client", null, "Kbis ajouté");
    return true;
  } catch (e) {
    Object.assign(d.kbis, { st: "erreur", err: e.message || "erreur" }); reportError("Kbis client", e);
    return false;
  } finally { await put("meta", "dossiers", dossiers); renderDossiers(); }
}
// Avertissement avant déconnexion : tout ce qui n'est pas parti serait effacé
function dossiersPerdus() {
  const n = dossiers.filter(d => d.status !== "envoye").length, k = dossiers.filter(kbisOuvert).length;
  const l = [n ? plur(n, "dossier client pas encore envoyé", "dossiers clients pas encore envoyés") : "", k ? k + " Kbis à ajouter" : ""].filter(Boolean);
  return l.length ? `<p><strong>Vous avez ${l.join(" et ")} : ils seront effacés aussi. Terminez-les avant de vous déconnecter.</strong></p>` : "";
}

/* Formulaire en 6 étapes */
function openClient(d) {
  dCur = d || dNew(); if (!d) dossiers.push(dCur);
  dStep = Math.min(dCur.step || 0, SIGNATURE); dRetour = false; $("cNext").onclick = nextHandler;
  $("clientv").classList.remove("hidden"); document.body.style.overflow = "hidden"; history.pushState({ c: 1 }, ""); prepareJeton();
  drawStep(); track("client", null, d ? "reprise" : "nouveau");
}
// Quelque chose a-t-il été saisi ? (sinon, quitter ne laisse pas de brouillon vide)
function dSaisi(d) {
  const net = f => JSON.stringify(Object.keys(f).filter(k => k[0] !== "_" && k !== "plages" && f[k] !== "").sort().map(k => [k, f[k]]));
  return !!d.sig || !!d.gps || Object.keys(d.ph).length > 0 || net(d.f) !== net(dNew().f);
}
async function closeClient() {
  if ($("clientv").contains(document.activeElement)) document.activeElement.blur(); // le champ en cours est validé avant de quitter
  $("clientv").classList.add("hidden"); document.body.style.overflow = "";
  const d = dCur, brouillon = d && d.status === "brouillon" && dossiers.includes(d), garde = brouillon && dSaisi(d);
  if (d) clearTimeout(d._t);
  if (brouillon && !garde) dossiers = dossiers.filter(x => x !== d);
  if (garde) d.updated = Date.now();
  dCur = null; renderDossiers();
  try { await dSave(); if (garde) dDire(`<b>Dossier enregistré${d.f.raison ? " : " + esc(d.f.raison) : ""}</b><small>Pour le reprendre à l'étape ${dEtape(d)}, touchez « Création client ».</small>`); }
  catch (e) { reportError("Brouillon client", e); if (garde) dDire(`<b>Le dossier n'a pas pu être enregistré</b><small>Il reste ouvert tant que l'app n'est pas fermée. Libérez de la place sur l'appareil, puis rouvrez-le et quittez à nouveau.</small>`); }
}
const dEtape = d => Math.min(d.step || 0, SIGNATURE) + 1;
let dDireT; function dDire(html) { const b = $("cDit"); b.innerHTML = html; b.classList.remove("hidden"); clearTimeout(dDireT); dDireT = setTimeout(() => b.classList.add("hidden"), 7000); }
// « Création client » : les dossiers à terminer d'abord, puis ceux déjà envoyés, pour vérifier ou renvoyer
function startClient() {
  const recent = (a, b) => b.updated - a.updated, l = dossiers.filter(d => d.status !== "envoye").sort(recent), faits = dossiers.filter(d => d.status === "envoye").sort((a, b) => b.sentAt - a.sentAt), br = d => d.status === "brouillon";
  $("cDit").classList.add("hidden");
  if (!l.length && !faits.length) return openClient(null);
  prepareJeton(); $("mt").textContent = "Création client";
  const ligne = (d, detail, cls, lab) => `<button type="button" class="dos" data-rep="${esc(d.id)}"><span><b>${esc(d.f.raison || d.f.enseigne || "Nouveau client")}</b><small>${esc(detail)}</small></span><em class="st ${cls}">${esc(lab)}</em></button>`;
  const envoye = d => { const [lab, cls] = kbisOuvert(d) ? kbisLabel(d) : d.code ? ["Compte ouvert", "ok"] : statusLabel(d); return ligne(d, "Envoyé le " + new Date(d.sentAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }), cls, lab); };
  $("mBody").innerHTML = `<button type="button" class="primary wide" id="dNeuf" style="margin-top:14px">Nouveau client</button>
    ${l.length ? `<h3 class="shh">À terminer</h3><div class="dossiers">${l.map(d => ligne(d, br(d) ? `Étape ${dEtape(d)} sur ${CL.steps.length} : ${CL.steps[dEtape(d) - 1]}` : statusLabel(d)[0], br(d) ? "draft" : statusLabel(d)[1], br(d) ? "Reprendre" : "Ouvrir")).join("")}</div>` : ""}
    ${faits.length ? `<h3 class="shh">Envoyés</h3><div class="dossiers">${faits.slice(0, 50).map(envoye).join("")}</div>` : ""}`;
  const close = () => { $("ov").classList.add("hidden"); $("ok").classList.remove("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").onclick = closeNews; };
  $("ok").classList.add("hidden"); $("ok").onclick = close; $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden"); // la croix suffit pour fermer
  $("dNeuf").onclick = () => { close(); openClient(null); };
  for (const b of $("mBody").querySelectorAll("[data-rep]")) b.onclick = () => { close(); const d = dossiers.find(d => d.id === b.dataset.rep); if (d) ouvreDossier(d); };
}
$("cClose").onclick = () => history.back();
addEventListener("popstate", () => { if (!$("cgvv").classList.contains("hidden")) return fermerCgv(); if (!$("clientv").classList.contains("hidden")) closeClient(); });

const F = () => dCur.f;
const inp = (k, label, o = {}) => `<label class="fl${o.half ? " half" : ""}${o.cl ? " " + o.cl : ""}"${o.req ? " data-req" : ""}><span>${label}${o.req ? " *" : ""}</span><input data-k="${k}" value="${esc(F()[k] || "")}" ${o.type ? `type="${o.type}"` : ""} ${o.im ? `inputmode="${o.im}"` : ""} placeholder="${esc(o.ph || " ")}" autocomplete="off"></label>`;
const chips = (k, opts, multi) => `<div class="cchips${opts.length < 4 ? " seg" : ""}" data-ck="${k}" data-multi="${multi ? 1 : 0}">${opts.map(o => `<button type="button" data-v="${esc(o)}" aria-pressed="${multi ? (F()[k] || []).includes(o) : F()[k] === o}">${esc(o)}</button>`).join("")}</div>`;
const tog = (k, label) => `<label class="tog"><input type="checkbox" data-k="${k}" ${F()[k] ? "checked" : ""}><span>${label}</span></label>`;
// Une rubrique : son titre et son explication, puis ce qu'il y a à remplir (côte à côte sur tablette)
const sec = (titre, aide, contenu) => `<section class="sec"><header><h4>${titre}</h4>${aide ? `<p class="hint">${aide}</p>` : ""}</header><div>${contenu}</div></section>`;
const champs = h => `<div class="champs">${h}</div>`; // champs collés les uns aux autres, comme sur une fiche papier
const photo = (k, label, req, pdf) => {
  const p = dCur.ph[k];
  return `<div class="ph${p ? " ok" : ""}"${req ? ` data-need="${k}"` : ""}>${p && p.type !== "application/pdf" ? `<img src="${p.data}" alt="">` : ""}<div class="phl"><b>${label}${req ? " *" : ""}</b><small>${!p ? "Pas encore fournie" : p.type === "application/pdf" ? "✓ " + esc(p.name) : "✓ Photo enregistrée"}</small></div>
    ${p ? `<button type="button" class="phx linkbtn" data-phx="${k}">Retirer</button>` : ""}
    <div class="phs"><label class="phb${p ? " alt" : ""}"><input type="file" accept="image/*" capture="environment" data-ph="${k}" hidden>${p && p.type !== "application/pdf" ? "Reprendre" : "Prendre en photo"}</label>
    <label class="phb alt"><input type="file" accept="image/*${pdf ? ",application/pdf" : ""}" data-ph="${k}" data-src="fichier" hidden>${pdf ? "Choisir un fichier" : "Choisir une photo"}</label></div></div>`;
};
const cpVille = p => inp(p ? p + "Cp" : "cp", "Code postal", { req: 1, im: "numeric", cl: "cp" }) + inp(p ? p + "Ville" : "ville", "Ville", { req: 1, cl: "ville" });
const adr = p => inp(p + "Adresse", "Adresse", { req: 1 }) + cpVille(p);

/* Horaires d'ouverture et de livraison, en quelques touches. « plages » = groupes de jours aux mêmes horaires :
   [{ j: ["Lundi", …], h: "7h-13h / 15h-19h" }]. Un jour n'est que dans un groupe ; dans aucun, il est fermé.
   Le script de suivi reçoit toujours f.horaires, un texte par jour ouvert. */
const hFmt = m => { const t = m > 1440 ? m - 1440 : m; return Math.floor(t / 60) + "h" + (t % 60 ? String(t % 60).padStart(2, "0") : ""); }; // au-delà de 24 h : le lendemain
const hTxt = t => t.map(hFmt).reduce((a, x, i) => a + (i ? (i % 2 ? "-" : " / ") : "") + x, "");
function hParse(s) { // « 7h-13h / 15h30-19h » => minutes, ou null si ce n'est pas une suite d'heures
  const t = [];
  for (const p of String(s || "").replace(/\s/g, "").replace(/–/g, "-").split("/")) {
    const m = /^(\d{1,2})[h:](\d{2})?-(\d{1,2})[h:](\d{2})?$/i.exec(p); if (!m) return null;
    t.push(m[1] * 60 + +(m[2] || 0), m[3] * 60 + +(m[4] || 0));
  }
  if (t.length > 4) return null;
  for (let i = 1; i < t.length; i++) if (t[i] <= t[i - 1]) t[i] += 1440;
  return t.every((x, i) => x <= H_MAX && (!i || x > t[i - 1])) ? t : null;
}
const H_MAX = 28 * 60; // fermeture à 4 h du matin au plus tard
function horPlages(f) {
  if (f.plages) return f.plages;
  const g = []; // brouillon commencé avec l'ancienne saisie, un texte par jour
  for (const j of CL.jours) { const h = String((f.horaires || {})[j] || "").trim(); if (!h || /^ferm/i.test(h)) continue; const x = g.find(p => p.h === h); x ? x.j.push(j) : g.push({ j: [j], h }); }
  if (f._sansLivMain === undefined) f._sansLivMain = !!(f.sansLiv || []).length;
  return f.plages = g.length ? g : [{ j: CL.jours.slice(0, 6), h: "" }];
}
const horManque = f => { const p = horPlages(f).filter(p => p.j.length); return p.some(x => x.h) ? p.filter(x => !x.h).flatMap(x => x.j) : []; }; // jours cochés sans heures
function horSync(f) {
  const h = {};
  for (const j of CL.jours) { const p = horPlages(f).find(p => p.h && p.j.includes(j)); if (p) h[j] = p.h; }
  f.horaires = h;
  // Jours sans livraison : les jours de fermeture, tant que le commercial n'y a pas touché
  if (!f._sansLivMain) f.sansLiv = Object.keys(h).length ? CL.jours.slice(0, 6).filter(j => !h[j] && !horManque(f).includes(j)) : [];
}
// « Lundi au samedi : 7h-19h ; Dimanche : fermé »
function horTexte(f) {
  const h = f.horaires || {}, g = []; if (!CL.jours.some(j => h[j])) return "";
  for (const j of CL.jours) { const v = h[j] || "fermé", d = g[g.length - 1]; d && d.v === v ? d.b = j : g.push({ a: j, b: j, v }); }
  return g.map(x => (x.a === x.b ? x.a : x.a + (CL.jours.indexOf(x.b) - CL.jours.indexOf(x.a) === 1 ? " et " : " au ") + x.b.toLowerCase()) + " : " + x.v).join(" ; ");
}
// Réglage fin : − et + d'une demi-heure, ou l'heure elle-même (au quart d'heure)
function horHeures(k, txt) {
  const t = hParse(txt); if (!t) return "";
  const heure = (m, i) => { const nom = (i % 2 ? "Fin" : "Début") + (t.length > 2 ? i < 2 ? " du matin" : " de l'après-midi" : ""), o = []; for (let x = 0; x <= (i ? H_MAX : 1425); x += 15) o.push(x); if (!o.includes(m)) o.push(m);
    return `<span class="hs"><button type="button" data-hc="m|${k}|${i}|-30" aria-label="${nom} : plus tôt">−</button><select data-hc="s|${k}|${i}" aria-label="${nom}">${o.sort((a, b) => a - b).map(x => `<option value="${x}"${x === m ? " selected" : ""}>${hFmt(x)}</option>`).join("")}</select><button type="button" data-hc="m|${k}|${i}|30" aria-label="${nom} : plus tard">+</button></span>`; };
  const ligne = i => `<div class="hl">${heure(t[i], i)}<span>à</span>${heure(t[i + 1], i + 1)}</div>`;
  return ligne(0) + (t.length > 2 ? ligne(2) : "")
    + (t.length > 2 ? `<button type="button" class="linkbtn" data-hc="c|${k}">Retirer la coupure</button>` : t[0] < 780 && t[1] > 900 ? `<button type="button" class="linkbtn" data-hc="c|${k}">Ajouter une coupure</button>` : "");
}
function horHtml() {
  const f = F(), ps = horPlages(f), bt = (hc, on, txt, lab) => `<button type="button" data-hc="${esc(hc)}" aria-pressed="${on}"${lab ? ` aria-label="${lab}"` : ""}>${esc(txt)}</button>`;
  const jours = (act, on, l) => `<div class="hj">${l.map(j => bt(act + "|" + j, on(j), j.slice(0, 3), j)).join("")}</div>`;
  const bloc = (p, i) => { const pre = !p.h || CL.horaires.includes(p.h) || hParse(p.h) ? CL.horaires : [p.h, ...CL.horaires];
    return `<section class="hb">${i ? `<header><b>Jours différents</b><button type="button" class="linkbtn" data-hc="x|${i}">Retirer</button></header>` : ""}
    ${jours("j|" + i, j => p.j.includes(j), CL.jours)}
    <div class="cchips hp">${pre.map(h => bt("p|" + i + "|" + h, p.h === h, h)).join("")}</div>${horHeures(i, p.h)}</section>`; };
  const c = f.creneaux || [], precis = c.find(hParse), libres = c.filter(v => v !== precis && !CL.creneaux.includes(v)); // libres : créneaux d'un ancien brouillon
  const res = horTexte(f);
  return sec("Horaires d'ouverture", "Cochez les jours, touchez les horaires les plus proches, puis ajustez si besoin.", ps.map(bloc).join("")
      + (res ? `<p class="hres" role="status">${esc(res).replace(/ ; /g, "<br>")}</p>` : "")
      + (ps.some(p => p.h) ? `<button type="button" class="wide" data-hc="a">+ Certains jours sont différents</button>` : ""))
    + sec("Quand livrer ? *", "Plusieurs choix possibles.", `<div class="cchips">${[...libres, ...CL.creneaux].map(v => bt("l|" + v, c.includes(v), v)).join("")}${bt("l|precis", !!precis, "Heures précises")}</div>${precis ? horHeures("L", precis) : ""}`)
    + sec("Jours sans livraison", !f._sansLivMain && (f.sansLiv || []).length ? "Remplis d'après les jours de fermeture." : "", jours("n", j => (f.sansLiv || []).includes(j), CL.jours.slice(0, 6)));
}
function horAction(hc, val) {
  const f = F(), ps = horPlages(f), [a, k, x, y] = hc.split("|"), p = ps[k];
  const lire = () => hParse(k === "L" ? f.creneaux.find(hParse) : p.h), ecrire = t => { if (k === "L") f.creneaux[f.creneaux.findIndex(v => hParse(v))] = hTxt(t); else p.h = hTxt(t); };
  if (a === "j") { const on = p.j.includes(x); for (const q of ps) q.j = q.j.filter(j => j !== x); if (!on) p.j.push(x); }
  else if (a === "p") p.h = x;
  else if (a === "a") ps.push({ j: [], h: "" });
  else if (a === "x") { ps[0].j.push(...p.j); ps.splice(k, 1); }
  else if (a === "c") { const t = lire(); ecrire(t.length > 2 ? [t[0], t[3]] : [t[0], 780, 900, t[1]]); }
  else if (a === "m" || a === "s") {
    // Les autres heures sont poussées si besoin : l'ordre reste toujours bon
    const t = lire(), i = +x; t[i] = a === "s" ? +val : t[i] + +y;
    for (let n = i + 1; n < t.length; n++) if (t[n] <= t[n - 1]) t[n] = t[n - 1] + 30;
    for (let n = i - 1; n >= 0; n--) if (t[n] >= t[n + 1]) t[n] = t[n + 1] - 30;
    if (t[0] >= 0 && t[0] < 1440 && t[t.length - 1] <= H_MAX && t[t.length - 1] - t[0] <= 1440) ecrire(t);
  }
  else if (a === "l") { // plusieurs choix ; « Comme les horaires d'ouverture » ne se combine qu'avec « Avant l'ouverture »
    const [comme, avant] = CL.creneaux, l = f.creneaux || [], v = k === "precis" ? l.find(hParse) || "8h-12h" : k;
    f.creneaux = l.includes(v) ? l.filter(q => q !== v) : [...l.filter(q => v === comme ? q === avant : q !== comme), v];
    f.creneaux.sort((q, z) => (CL.creneaux.indexOf(q) + 1 || 9) - (CL.creneaux.indexOf(z) + 1 || 9));
  }
  else if (a === "n") { const s = new Set(f.sansLiv || []); s.has(k) ? s.delete(k) : s.add(k); f.sansLiv = CL.jours.filter(j => s.has(j)); f._sansLivMain = true; }
  horSync(f); dSave();
  $("cHor").innerHTML = horHtml();
  const el = [...$("cHor").querySelectorAll("[data-hc]")].find(b => b.dataset.hc === hc); if (el) el.focus({ preventScroll: true });
}

// Une seule case : l'acceptation des CGV et leur envoi avec le récapitulatif, à l'adresse affichée
const cgvTexte = () => `J'ai lu et j'accepte les conditions générales de vente. Elles me seront envoyées avec le récapitulatif${mailOk(F().email) ? ` à <b>${esc(F().email.trim())}</b>` : " par e-mail"}.`;

function stepHtml(n) {
  const f = F();
  if (n === 0) return `<h3>Le client</h3>
    ${sec("Entrepôt LIDIS du client *", "C'est lui qui reçoit le dossier et qui livre.", `<div class="entr">${chips("site", CL.sites)}</div>`)}
    ${sec("Société", `<span id="cSiretMsg">Avec du réseau, le SIRET remplit la société, la TVA et l'adresse.</span>`, champs(`<div class="row">${inp("siret", "N° SIRET", { req: 1, im: "numeric", ph: "14 chiffres" })}<button type="button" id="cSiret" class="primary">Rechercher</button></div>
      ${inp("raison", "Dénomination sociale", { req: 1 })}${inp("siren", "SIREN", { im: "numeric", half: 1 })}${inp("tva", "N° TVA", { half: 1 })}`))}
    ${sec("Magasin", "", `<p class="lab">Activité *</p>` + chips("activite", CL.activites) + champs(inp("enseigne", "Enseigne" + (f.activite === "GMS" ? " (obligatoire pour une GMS)" : ""), { req: f.activite === "GMS" }) + inp("adresse", "Adresse du magasin", { req: 1 }) + cpVille("")))}
    ${sec("Contact", "Le client recevra à cet e-mail le récapitulatif de son ouverture de compte et les CGV signées.", champs(inp("responsable", "Propriétaire ou responsable", { req: 1 }) + inp("telFixe", "Téléphone fixe", { type: "tel", half: 1 }) + inp("telPort", "Portable", { type: "tel", half: 1 }) + inp("email", "E-mail principal", { req: 1, type: "email" })))}`;
  if (n === 1) return `<h3>Adresses et règlement</h3>
    ${sec("Livraison et facturation", "", tog("livIdem", "Livrer à l'adresse du magasin") + (f.livIdem ? "" : champs(adr("liv")))
      + tog("facIdem", "Facturer à l'adresse du magasin") + (f.facIdem ? "" : champs(inp("facSociete", "Nom de société (pour la facture)", { req: 1 }) + adr("fac"))))}
    ${sec("Conditions de règlement", "À lire au client.", `<ul class="rules">${CL.reglement.map(r => `<li>${esc(r)}</li>`).join("")}</ul>${tog("reglOk", "Le client a pris connaissance de ces conditions *")}`)}
    ${sec("Mode de règlement *", "", chips("mode", ["Virement", "Prélèvement"]))}
    ${sec("RIB *", "", champs(inp("titulaire", "Titulaire du compte", { req: 1 }) + inp("iban", "IBAN", { req: 1, ph: "FR76 …" }) + inp("bic", "BIC", {}))
      + `<p class="hint sous" id="cIbanMsg">${f.iban ? (ibanOk(f.iban) ? "✓ IBAN valide" : "IBAN incorrect : vérifiez la saisie.") : ""}</p>` + photo("rib", "RIB (photo ou PDF)", true, true))}`;
  if (n === 2) return `<h3>Horaires et livraison</h3>
    <div id="cHor">${horHtml()}</div>
    ${sec("Pour le chauffeur", "Une fois devant la porte, enregistrez votre position : le chauffeur aura l'itinéraire jusqu'à elle.", photo("devanture", "Photo de la devanture", true) + photo("porte", "Photo de la porte de livraison (si différente)")
      + `<button type="button" id="cGps" class="wide">Je suis à l'entrée de livraison</button><p class="hint sous" id="cGpsMsg">${dCur.gps ? `✓ Position enregistrée (précision ${Math.round(dCur.gps.acc)} m)` : ""}</p>`)}
    ${sec("Consignes", "Plusieurs choix possibles.", chips("consignes", CL.consignes, true) + champs(`<label class="fl"><span>Commentaire</span><textarea data-k="commentaire" rows="2" placeholder="Code, accès, où déposer…">${esc(f.commentaire || "")}</textarea></label>`
      + inp("recepNom", "Qui réceptionne", { half: 1 }) + inp("recepTel", "Son téléphone", { type: "tel", half: 1 })))}`;
  if (n === 3) {
    const mel = (k, label, o = {}) => `<div class="row">${inp(k, label, { ...o, type: "email" })}${mailOk(f.email) ? `<button type="button" class="same" data-same="${k}">E-mail principal</button>` : ""}</div>`;
    return `<h3>E-mails et site</h3>${mailOk(f.email) ? `<p class="hint">Le bouton « E-mail principal » recopie <b>${esc(f.email)}</b>.</p>` : ""}
    ${sec("Alertes produits et retraits (DGCCRF)", "Pour prévenir le client si un produit doit être retiré de la vente.", champs(mel("mailQualite", "E-mail qualité", { req: 1 }) + inp("nomCrise", "Responsable", { req: 1, half: 1 }) + inp("smsCrise", "Portable (SMS)", { req: 1, type: "tel", half: 1 })))}
    ${sec("Bons de livraison par e-mail", "Un deuxième e-mail est possible, pour la comptabilité par exemple.", champs(mel("mailExploit", "E-mail", { req: 1 }) + mel("mailCompta", "Deuxième e-mail (facultatif)")))}
    ${sec("Factures par facturation électronique (RFE)", `Le SIREN suffit. À compléter si le client a une adresse plus précise : SIREN_SIRET, SIREN_SIRET_code de routage ou SIREN_suffixe.${f.facIdem ? "" : ` <b>Les factures sont au nom de ${esc(f.facSociete || "une autre société")} : si son SIREN est différent, indiquez-le ici.</b>`}`, champs(inp("idFacture", "Adresse de facturation électronique")))}
    ${sec("Catalogues et nouveautés", "", champs(mel("mailCata", "E-mail (facultatif)")))}
    ${sec("Accès au e-commerce LIDIS *", "Le client souhaite-t-il commander sur le site ?", chips("ecommerce", ["Oui", "Non"]))}`;
  }
  if (n === RECAP) return recapHtml();
  return `<h3>Pièces et signature</h3>
    ${sec("Pièces", dCur.ph.kbis ? "" : "Pas de Kbis sous la main ? Envoyez le dossier sans : l'app vous rappellera de l'ajouter.", photo("kbis", "Kbis de moins de 3 mois", false, true) + photo("autre", "Autre pièce (facultatif)", false, true))}
    ${sec("Conditions générales de vente", "", `<div class="cgv" id="cCgv"><p class="hint">Chargement des CGV…</p></div><button type="button" class="wide" id="cCgvLire" disabled>Lire en plein écran</button>
      ${champs(inp("email", "E-mail du client", { req: 1, type: "email" }))}${tog("cgvOk", `<span id="cCgvTxt">${cgvTexte()}</span> *`)}`)}
    ${sec("Signature du client *", "Une seule signature vaut pour la fiche de création et les CGV.", `${f._resigner && !dCur.sig ? '<p class="hint warn">La fiche a changé après la signature : le client doit signer à nouveau.</p>' : ""}
      ${champs(inp("sigNom", "Nom du signataire", { req: 1 }))}<p class="lab">Qualité *</p>${chips("qualite", CL.qualites)}<div class="sigw"><canvas id="cSig"></canvas><button type="button" id="cSigX">Effacer</button></div>`)}`;
}
function missing(n) {
  const f = F(), m = [], need = (c, t) => { if (!c) m.push(t); };
  if (n === 0) {
    need(CL.sites.includes(f.site), "entrepôt LIDIS du client");
    need(siretOk(f.siret), "SIRET valide (14 chiffres)"); need(f.raison, "dénomination sociale"); need(f.adresse && f.cp && f.ville, "adresse complète");
    need(f.responsable, "responsable"); need(f.activite, "activité"); need(f.activite !== "GMS" || f.enseigne, "enseigne"); need(mailOk(f.email), "e-mail principal valide");
    need(telOk(f.telFixe) || telOk(f.telPort), "un téléphone");
  } else if (n === 1) {
    if (!f.livIdem) need(f.livAdresse && f.livCp && f.livVille, "adresse de livraison");
    if (!f.facIdem) need(f.facSociete, "nom de société à facturer");
    if (!f.facIdem) need(f.facAdresse && f.facCp && f.facVille, "adresse de facturation");
    need(f.reglOk, "conditions de règlement acceptées"); need(f.mode, "mode de règlement"); need(f.titulaire, "titulaire du compte");
    need(ibanOk(f.iban), "IBAN valide"); need(dCur.ph.rib, "RIB (photo ou fichier)");
  } else if (n === 2) {
    if (horManque(f).length) m.push("horaires d'ouverture (" + horManque(f).join(", ").toLowerCase() + ")");
    need((f.creneaux || []).length, "moment de livraison"); need(dCur.ph.devanture, "photo de la devanture");
  } else if (n === 3) {
    need(mailOk(f.mailQualite), "e-mail qualité"); need(telOk(f.smsCrise), "portable SMS de crise"); need(f.nomCrise, "nom du responsable crise");
    need(mailOk(f.mailExploit), "e-mail pour les bons de livraison");
    need(idFactureOk(f.idFacture), "adresse de facturation électronique valide (SIREN à 9 chiffres, seul ou suivi de « _ » et d'un complément)");
    for (const k of ["mailCompta", "mailCata"]) if (f[k] && !mailOk(f[k])) m.push("e-mail " + (k === "mailCompta" ? "bons de livraison (deuxième)" : "catalogues") + " valide");
    need(f.ecommerce, "accès au e-commerce LIDIS (oui ou non)");
  } else if (n === SIGNATURE) {
    need(mailOk(f.email), "e-mail du client valide"); need(dCur.cgv && f.cgvOk, "acceptation des CGV"); need(f.sigNom, "nom du signataire"); need(f.qualite, "qualité du signataire"); need(dCur.sig, "signature");
  }
  return m;
}
// Ce que le client relit avant de signer, avec un retour direct à l'étape à corriger
function recapHtml() {
  const f = F(), adresse = (a, c, v) => [a, [c, v].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const bloc = (n, titre, lignes) => `<section class="recap"><header><b>${titre}</b><button type="button" class="linkbtn" data-goto="${n}" aria-label="Modifier : ${titre}">Modifier</button></header>
    <dl>${lignes.filter(l => l[1]).map(l => `<dt>${l[0]}</dt><dd>${esc(l[1])}</dd>`).join("")}</dl></section>`;
  return `<h3>Récapitulatif</h3><p class="hint">À relire avec le client avant sa signature.</p>
    ${bloc(0, "Client", [["Entrepôt LIDIS", f.site], ["Société", f.raison], ["Enseigne", f.enseigne], ["SIRET", f.siret], ["N° TVA", f.tva], ["Activité", f.activite], ["Adresse", adresse(f.adresse, f.cp, f.ville)],
      ["Responsable", f.responsable], ["Téléphone", [f.telFixe, f.telPort].filter(Boolean).join(", ")], ["E-mail", f.email]])}
    ${bloc(1, "Adresses et règlement", [["Livraison", f.livIdem ? "Adresse du magasin" : adresse(f.livAdresse, f.livCp, f.livVille)],
      ["Facturation", f.facIdem ? "Adresse du magasin" : f.facSociete + ", " + adresse(f.facAdresse, f.facCp, f.facVille)],
      ["Règlement", f.mode], ["Conditions", CL.reglement.join("\n")], ["Titulaire", f.titulaire], ["IBAN", fmtIban(f.iban)], ["BIC", f.bic]])}
    ${bloc(2, "Horaires et livraison", [["Ouverture", horTexte(f).replace(/ ; /g, "\n") || "Non renseignée"], ["Moment de livraison", (f.creneaux || []).join(", ")], ["Pas de livraison", (f.sansLiv || []).join(", ")], ["Consignes", (f.consignes || []).join(", ")],
      ["Commentaire", f.commentaire], ["Réception", [f.recepNom, f.recepTel].filter(Boolean).join(", ")], ["Position", dCur.gps ? "Enregistrée" : ""]])}
    ${bloc(3, "E-mails et site", [["Alertes produits", f.mailQualite], ["SMS de crise", [f.nomCrise, f.smsCrise].filter(Boolean).join(", ")], ["Bons de livraison par e-mail", [f.mailExploit, f.mailCompta].filter(Boolean).join(", ")], ["Factures par RFE", f.idFacture],
      ["Catalogues", f.mailCata], ["Accès au e-commerce", f.ecommerce]])}`;
}
// Une réponse modifiée après la signature : ce que le client a signé n'est plus la fiche, il doit signer à nouveau
function ficheModifiee() { if (dStep < SIGNATURE && dCur.sig) { dCur.sig = ""; F()._resigner = true; } }
function askDelete(d) {
  $("mt").textContent = "Supprimer ce dossier ?";
  $("mBody").innerHTML = `<p>Le dossier ${d.f.raison ? "de <b>" + esc(d.f.raison) + "</b>" : "en cours"} sera effacé de la tablette, avec ses photos. Il n'a pas été envoyé à l'ADV : il ne pourra pas être récupéré.</p>
    <div class="mrow"><button type="button" id="dNo">Garder</button><button type="button" class="danger" id="dYes">Supprimer</button></div>`;
  const close = () => { $("ov").classList.add("hidden"); $("ok").classList.remove("hidden"); $("mt").textContent = "Quoi de neuf"; $("ok").onclick = closeNews; };
  $("ok").classList.add("hidden"); $("ok").onclick = close; $("ov").dataset.key = ls.get("seenMsg") || ""; $("ov").classList.remove("hidden");
  $("dNo").onclick = close;
  $("dYes").onclick = () => { clearTimeout(d._t); dossiers = dossiers.filter(x => x !== d); close(); history.back(); };
  $("dNo").focus({ preventScroll: true });
}
$("cDel").onclick = () => { if (dCur) askDelete(dCur); };
// En-tête : le nom du client dès qu'il est connu, et l'étape en cours
function drawNom() { $("cNom").textContent = F().enseigne || F().raison || "Nouveau client"; $("cEtape").textContent = `Étape ${dStep + 1} : ${CL.steps[dStep]}`; $("cEntr").textContent = F().site ? "Entrepôt " + F().site : "Entrepôt à choisir"; $("cEntr").classList.toggle("att", !F().site); }
// « Suivant » refusé : les champs vides sont marqués et le premier ramené à l'écran (sans ouvrir le clavier)
function marquer() {
  const l = [...$("cBody").querySelectorAll(".fl[data-req]")].filter(x => !x.querySelector("input").value.trim()).concat([...$("cBody").querySelectorAll("[data-need]")].filter(x => !dCur.ph[x.dataset.need]), [...$("cBody").querySelectorAll(".entr")].filter(() => !F().site));
  for (const x of l) x.classList.add("manque");
  if (l.length) l.sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1)[0].scrollIntoView({ block: "center" });
}
function drawStep() {
  if (!dCur) return; // écran quitté pendant la lecture d'une photo
  idFactureDefaut(F());
  $("cSteps").innerHTML = CL.steps.map((s, i) => `<button type="button" data-step="${i}" class="${i === dStep ? "on" : i < dStep ? "done" : ""}"${i === dStep ? ' aria-current="step"' : ""} aria-label="Étape ${i + 1} : ${esc(s)}"><i><b>${i < dStep ? "✓" : i + 1}</b><span>${s}</span></i></button>`).join("");
  drawNom();
  $("cBody").innerHTML = stepHtml(dStep);
  $("cPrev").classList.toggle("hidden", dStep === 0);  $("cNext").disabled = false; // un envoi a pu rester en cours pour un autre dossier
  $("cNext").textContent = dStep === SIGNATURE ? "Valider et envoyer à " + F().site : dRetour ? "Revenir au récapitulatif" : dStep === RECAP ? "Le client confirme ›" : "Suivant ›";
  $("cDel").classList.toggle("hidden", dCur.status !== "brouillon"); $("cClose").textContent = "Enregistrer et quitter";
  $("cErr").textContent = ""; $("cBody").scrollTop = 0; $("clientv").querySelector(".cbody").scrollTop = 0;
  if (dStep === SIGNATURE) { showCgv(); initSig(); prepareJeton(); }
}
// Saisie : enregistrée à chaque frappe
$("cBody").addEventListener("input", e => {
  const t = e.target, f = F();
  ficheModifiee();
  if (t.dataset.k) {
    if (t.type === "checkbox") return;
    f[t.dataset.k] = t.value;
    if (t.value && t.closest(".manque")) t.closest(".manque").classList.remove("manque");
    if (t.dataset.k === "email" && dStep === SIGNATURE) {
      $("cCgvTxt").innerHTML = cgvTexte();
      if (dCur.sig) { dCur.sig = ""; f._resigner = true; initSig(); $("cErr").textContent = "L'e-mail a changé après la signature : le client doit signer à nouveau."; }
    }
    if (t.dataset.k === "raison" || t.dataset.k === "enseigne") drawNom();
    if (t.dataset.k === "iban") $("cIbanMsg").textContent = t.value ? (ibanOk(t.value) ? "✓ IBAN valide" : "IBAN incomplet ou incorrect") : "";
  }
  clearTimeout(dCur._t); dCur._t = setTimeout(dSave, 400);
});
$("cBody").addEventListener("change", async e => {
  if (!dCur) return;
  const t = e.target, f = F();
  if (t.tagName === "SELECT" && t.dataset.hc) return horAction(t.dataset.hc, t.value);
  if (t.type === "checkbox" && t.dataset.k) { f[t.dataset.k] = t.checked;
    if (t.dataset.k === "cgvOk") dCur.cgv = t.checked ? cgvVues : null; // la version exacte que le client a eue sous les yeux
    await dSave(); if (t.dataset.k === "livIdem" || t.dataset.k === "facIdem") drawStep(); return; }
  if (t.dataset.k === "iban" && ibanOk(t.value)) { f.iban = fmtIban(t.value); t.value = f.iban; dSave(); }
  if (t.dataset.k === "idFacture") { f.idFacture = idFactureNet(t.value); idFactureDefaut(f); t.value = f.idFacture || ""; dSave(); }
  if (t.dataset.k === "siret") { f.siret = digits(t.value); t.value = f.siret; dSave(); }
  if (t.dataset.ph && t.files && t.files[0]) {
    const d = dCur;
    try { d.ph[t.dataset.ph] = await readPhoto(t.files[0]); await dSave(); if (dCur === d) drawStep(); }
    catch (err) { $("cErr").textContent = err.message || "Photo impossible."; }
  }
});
$("cBody").addEventListener("click", async e => {
  const f = F(), c = e.target.closest("[data-v]"), g = e.target.closest("[data-goto]");
  const hc = e.target.closest("button[data-hc]"); if (hc) { ficheModifiee(); horAction(hc.dataset.hc); return; }
  if (g) { dRetour = true; dStep = dCur.step = +g.dataset.goto; dSave(); drawStep(); return; }
  if (e.target.closest("[data-v],[data-phx],[data-same]")) ficheModifiee();
  if (c) {
    const box = c.parentElement, k = box.dataset.ck, v = c.dataset.v;
    if (box.dataset.multi === "1") { const a = new Set(f[k] || []); a.has(v) ? a.delete(v) : a.add(v); f[k] = [...a]; }
    else f[k] = f[k] === v && k !== "qualite" && k !== "site" ? "" : v;
    if (k === "site") { drawNom(); box.closest(".entr").classList.remove("manque"); }
    await dSave(); const y = $("clientv").querySelector(".cbody").scrollTop; if (k === "activite") { drawStep(); $("clientv").querySelector(".cbody").scrollTop = y; }
    else for (const b of box.children) b.setAttribute("aria-pressed", box.dataset.multi === "1" ? (f[k] || []).includes(b.dataset.v) : f[k] === b.dataset.v);
    return;
  }
  const x = e.target.closest("[data-phx]"); if (x) { delete dCur.ph[x.dataset.phx]; await dSave(); drawStep(); return; }
  const s = e.target.closest("[data-same]"); if (s) { f[s.dataset.same] = f.email || ""; await dSave(); const i = $("cBody").querySelector(`[data-k="${s.dataset.same}"]`); if (i) { i.value = f.email || ""; i.closest(".fl").classList.remove("manque"); } return; }
  if (e.target.closest("#cCgvLire,#cCgv canvas")) return lireCgv();
  if (e.target.id === "cSiret") return siretLookup();
  if (e.target.id === "cGps") return gpsHere();
  if (e.target.id === "cSigX") { dCur.sig = ""; dSave(); initSig(); }
});
$("cSteps").onclick = e => { const b = e.target.closest("[data-step]"); if (!b || dCur.status !== "brouillon") return; const n = +b.dataset.step; if (n > dStep) return $("cNext").onclick(); dRetour = false; dStep = dCur.step = n; drawStep(); };
$("cPrev").onclick = () => { if (dStep > 0) { dRetour = false; dStep = dCur.step = dStep - 1; dSave(); drawStep(); } };
$("cNext").onclick = async () => {
  const m = missing(dStep);
  if (m.length) { $("cErr").textContent = "À compléter : " + m.join(", ") + "."; marquer(); return; }
  if (dStep < SIGNATURE) { dStep = dCur.step = dRetour ? RECAP : dStep + 1; dRetour = false; await dSave(); drawStep(); return; }
  for (let i = 0; i < RECAP; i++) if (missing(i).length) { dStep = dCur.step = i; drawStep(); $("cErr").textContent = "À compléter : " + missing(i).join(", ") + "."; return; }
  const d = dCur, site = d.f.site; d.status = "attente"; $("cDel").classList.add("hidden"); $("cClose").textContent = "‹ Retour"; d.validated = Date.now();
  // Rien d'autre avant sendDossier : la connexion Google doit partir de ce toucher (voir prepareJeton)
  const enreg = dSave(), envoi = sendDossier(d, true);
  envoiEcran();
  try { await enreg; } catch (e) { reportError("Dossier client", e); }
  envoiFini(d, site, await envoi); oublierAdresse(d);
};
function envoiEcran() {
  envoiVue($("cBody"), "Envoi du dossier"); document.querySelector(".cbody").scrollTop = 0;
  $("cNext").disabled = true; $("cNext").innerHTML = `<i class="tourne" aria-hidden="true"></i>Envoi en cours`; $("cErr").textContent = ""; $("cPrev").classList.add("hidden");
}
// Fin de l'envoi : réussi, à refaire (connexion Google ou erreur), ou sans réseau
function envoiFini(d, site, sent) {
  if (dCur !== d) return; // écran quitté pendant l'envoi
  $("cNext").disabled = false;
  $("cBody").innerHTML = sent
    ? `<div class="done"><h3>✓ Dossier envoyé</h3>${d.envois && d.envois.length ? envoisHtml(d.envois) + `<p>Le dossier est rangé dans le Drive et suivi dans le tableau des ouvertures de compte.</p>` : `<ul><li>Le dossier complet est parti à l'entrepôt de ${esc(site)}.</li><li>La fiche livraison est partie à son équipe de livraison.</li>${d.clientMail ? `<li>Le client reçoit par e-mail ${d.clientMail}.</li>` : ""}<li>Le dossier est rangé dans le Drive et suivi dans le tableau des ouvertures de compte.</li></ul>`}<p class="hint">Les pièces, photos et signature ont été effacées de la tablette.</p></div>
      ${kbisOuvert(d) ? `<div class="kbis"><p><b>Il manque le Kbis</b><small>Ajoutez-le dès que vous l'avez, depuis « Mes dossiers clients ». L'app vous le rappellera.</small></p><div><button type="button" class="primary" id="cKbisMail">Le demander au client par e-mail</button></div></div>` : ""}`
    : navigator.onLine
    ? `<div class="done att"><h3>Le dossier n'est pas encore parti</h3>${d.errCo ? "<p>La connexion à Google est à refaire. Touchez le bouton : le dossier partira juste après.</p>" : motifHtml(d.err, "") + partiels(d)}<button type="button" class="primary wide" id="cRenvoi">${d.errCo ? "Se reconnecter et envoyer" : "Réessayer l'envoi"}</button><p class="hint" style="margin:12px 0 0">Tout est enregistré sur l'appareil. Vous pouvez aussi l'envoyer plus tard, depuis « Création client ».</p></div>`
    : `<div class="done att"><h3>Dossier enregistré, en attente d'envoi</h3><p>Pas de réseau pour l'instant.</p><p class="hint">Il partira à la prochaine mise à jour avec du réseau. Vous le retrouvez dans « Création client ».</p></div>`;
  if ($("cRenvoi")) $("cRenvoi").onclick = async () => { const envoi = sendDossier(d, true); envoiEcran(); envoiFini(d, site, await envoi); oublierAdresse(d); };
  if ($("cKbisMail")) $("cKbisMail").onclick = () => kbisMail(d);
  $("cErr").textContent = ""; $("cPrev").classList.add("hidden"); $("cNext").textContent = "Terminer"; $("cNext").onclick = () => { $("cNext").onclick = nextHandler; history.back(); };
}
const nextHandler = $("cNext").onclick;
// Adresse du client montrée à la fin de l'envoi, puis retirée du résumé gardé sur l'appareil
function oublierAdresse(d) { if (d.status !== "envoye" || !d.envois) return; d.envois = d.envois.map(e => { if (e.qui !== "Client") return e; const { a, prevu, ...x } = e; return x; }); dSave(); }

// SIRET : annuaire officiel des entreprises (API publique, sans clé)
async function siretLookup() {
  const f = F(), s = digits(($("cBody").querySelector('[data-k="siret"]') || {}).value || f.siret), msg = $("cSiretMsg");
  f.siret = s;
  if (!siretOk(s)) { msg.textContent = "Le SIRET doit faire 14 chiffres (numéro invalide)."; return; }
  if (!navigator.onLine) { msg.textContent = "Pas de réseau : saisissez les informations à la main."; return; }
  msg.textContent = "Recherche…";
  try {
    const r = await fetch("https://recherche-entreprises.api.gouv.fr/search?q=" + s + "&page=1&per_page=1");
    const j = await r.json(), e = j && j.results && j.results[0];
    if (!e) { msg.textContent = "Aucune entreprise trouvée pour ce SIRET : vérifiez-le ou saisissez à la main."; return; }
    const et = (e.matching_etablissements || []).find(x => x.siret === s) || (e.siege && e.siege.siret === s ? e.siege : null) || e.siege || {};
    const rue = [et.numero_voie, et.indice_repetition, et.type_voie, et.libelle_voie].filter(Boolean).join(" ") || (et.adresse || "").replace(/\s*\d{5}.*$/, "");
    Object.assign(f, { raison: e.nom_raison_sociale || e.nom_complet || f.raison, siren: e.siren, tva: tvaFrom(e.siren),
      adresse: rue || f.adresse, cp: et.code_postal || f.cp, ville: et.libelle_commune || f.ville, enseigne: f.enseigne || (et.liste_enseignes || [])[0] || "" });
    const dir = (e.dirigeants || []).find(x => x.nom); if (dir && !f.responsable) f.responsable = [dir.prenoms, dir.nom].filter(Boolean).join(" ");
    if (et.etat_administratif === "F") f._ferme = true;
    ficheModifiee(); await dSave(); drawStep();
    $("cSiretMsg").textContent = et.etat_administratif === "F" ? "Attention : cet établissement est indiqué comme fermé dans l'annuaire." : "✓ Informations remplies depuis l'annuaire : vérifiez-les.";
  } catch (err) { msg.textContent = "Recherche impossible (" + (err.message || "réseau") + ") : saisissez à la main."; }
}
function gpsHere() {
  const msg = $("cGpsMsg");
  if (!navigator.geolocation) { msg.textContent = "Position indisponible sur cet appareil."; return; }
  msg.textContent = "Recherche de la position…";
  navigator.geolocation.getCurrentPosition(async p => {
    dCur.gps = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; await dSave();
    msg.textContent = `✓ Position enregistrée (précision ${Math.round(p.coords.accuracy)} m)`;
  }, err => { msg.textContent = err.code === 1 ? "Position refusée : autorisez la localisation pour l'app dans les réglages." : "Position introuvable : réessayez à l'extérieur."; },
  { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
}
// CGV : PDF « CGV… » du dossier d'administration, gardé dans la tablette pour être lu sans réseau
// La case d'acceptation reste bloquée tant que les CGV ne sont pas à l'écran.
let cgvVues = null;
async function showCgv() {
  const box = $("cCgv"), d = dCur, caseOk = $("cBody").querySelector('[data-k="cgvOk"]');
  const bloque = b => { caseOk.disabled = b; caseOk.closest(".tog").classList.toggle("off", b); if (b) { caseOk.checked = d.f.cgvOk = false; d.cgv = null; dSave(); } };
  cgvVues = null; caseOk.disabled = true; caseOk.closest(".tog").classList.add("off");
  const c = await get("meta", "cgv");
  if (!box.isConnected) return;
  if (!c || !c.blob) { bloque(true); box.innerHTML = '<p class="hint warn">Les CGV ne sont pas encore dans la tablette : faites une mise à jour en Wi-Fi.</p>'; return; }
  try {
    const doc = await pdfFrom(c.blob, "bg"); box.innerHTML = "";
    const w = Math.min(box.clientWidth || 700, 900), dpr = devicePixelRatio || 1;
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i), v0 = pg.getViewport({ scale: 1 }), fit = w * dpr / v0.width;
      // Assez fin pour rester net en zoomant, sans dépasser la mémoire d'un téléphone (12 millions de points en tout)
      const v = pg.getViewport({ scale: Math.max(fit, Math.min(fit * 3, Math.sqrt(12e6 / doc.numPages / (v0.width * v0.height)))) });
      const cv = document.createElement("canvas"); cv.width = v.width; cv.height = v.height; cv.style.width = "100%";
      await pg.render({ canvasContext: cv.getContext("2d"), viewport: v }).promise; box.appendChild(cv);
    }
    doc.destroy();
    if (!box.isConnected) return;
    if (d.f.cgvOk && (!d.cgv || d.cgv.sha256 !== c.sha256)) bloque(true); // CGV remplacées depuis l'acceptation : à accepter à nouveau
    cgvVues = { id: c.id, name: c.name, sha256: c.sha256 }; bloque(false); $("cCgvLire").disabled = false;
  } catch (e) { if (!box.isConnected) return; bloque(true); box.innerHTML = '<p class="hint warn">CGV illisibles sur cet appareil.</p>'; reportError("CGV", e); }
}
/* CGV en plein écran : zoom à deux doigts, boutons − et +, double touche. Seule la page des CGV bouge.
   Les pages affichées sous la case sont déplacées ici, puis remises à leur place. */
let cgvZ = 1;
function lireCgv() {
  if ($("cCgvLire").disabled) return;
  $("cgvPg").append(...$("cCgv").querySelectorAll("canvas"));
  $("cgvv").classList.remove("hidden"); history.pushState({ c: 2 }, ""); cgvZ = 1; $("cgvPg").style.width = "100%"; $("cgvBox").scrollTo(0, 0); cgvBtns(); $("cgvClose").focus({ preventScroll: true });
}
function fermerCgv() { $("cgvv").classList.add("hidden"); if ($("cCgv")) { $("cCgv").append(...$("cgvPg").children); $("cCgvLire").focus({ preventScroll: true }); } else $("cgvPg").innerHTML = ""; }
const cgvBtns = () => { $("cgvOut").disabled = cgvZ <= 1; $("cgvIn").disabled = cgvZ >= 5; };
// Zoom autour d'un point de l'écran (par défaut le milieu), qui reste sous les doigts
function cgvZoom(z, x, y) {
  const b = $("cgvBox"), n = Math.max(1, Math.min(5, z)), k = n / cgvZ;
  if (x === undefined) { x = b.clientWidth / 2; y = b.clientHeight / 2; }
  const l = (b.scrollLeft + x) * k - x, t = (b.scrollTop + y) * k - y;
  cgvZ = n; $("cgvPg").style.width = n * 100 + "%"; b.scrollLeft = l; b.scrollTop = t; cgvBtns();
}
$("cgvClose").onclick = () => history.back();
$("cgvIn").onclick = () => cgvZoom(cgvZ * 1.4);
$("cgvOut").onclick = () => cgvZoom(cgvZ / 1.4);
{
  const b = $("cgvBox"), ecart = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY); let p = null, tap = 0, txy = null, bouge = false;
  b.addEventListener("touchstart", e => { bouge = e.touches.length > 1; if (e.touches.length === 2) { p = { d: ecart(e.touches), z: cgvZ }; e.preventDefault(); } }, { passive: false });
  b.addEventListener("touchmove", e => {
    bouge = true; if (!p || e.touches.length !== 2) return;
    e.preventDefault(); const r = b.getBoundingClientRect(), [u, v] = e.touches;
    cgvZoom(p.z * ecart(e.touches) / p.d, (u.clientX + v.clientX) / 2 - r.left, (u.clientY + v.clientY) / 2 - r.top);
  }, { passive: false });
  b.addEventListener("touchend", e => {
    if (e.touches.length < 2 && p) { p = null; return; }
    if (bouge || !e.changedTouches.length) return;
    const t = e.changedTouches[0], r = b.getBoundingClientRect(), x = t.clientX - r.left, y = t.clientY - r.top, n = Date.now();
    if (n - tap < 320 && txy && Math.hypot(x - txy[0], y - txy[1]) < 40) { cgvZoom(cgvZ > 1.2 ? 1 : 2.5, x, y); tap = 0; } else { tap = n; txy = [x, y]; }
  });
  for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, e => { if (!$("cgvv").classList.contains("hidden")) e.preventDefault(); }, { passive: false }); // iPhone : pas de zoom de tout l'écran
}
// Signature au doigt
function initSig() {
  const cv = $("cSig"); if (!cv) return;
  const r = cv.getBoundingClientRect(), k = devicePixelRatio || 1;
  cv.width = Math.round(r.width * k); cv.height = Math.round(r.height * k);
  const cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
  cx.lineWidth = 2.5 * k; cx.lineCap = cx.lineJoin = "round"; cx.strokeStyle = "#14204f";
  if (dCur.sig) { const im = new Image(); im.onload = () => cx.drawImage(im, 0, 0, cv.width, cv.height); im.src = dCur.sig; }
  let last = null;
  const pt = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * k, (e.clientY - b.top) * k]; };
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); last = pt(e); e.preventDefault(); };
  cv.onpointermove = e => { if (!last) return; const p = pt(e); cx.beginPath(); cx.moveTo(...last); cx.lineTo(...p); cx.stroke(); last = p; e.preventDefault(); };
  cv.onpointerup = cv.onpointercancel = () => { if (!last) return; last = null; dCur.sig = cv.toDataURL("image/png"); delete dCur.f._resigner; dSave(); };
}

/* Envoi au script de suivi. Renvoie true si le dossier est parti. */
function sendDossier(d, interactive) { return d.status === "envoye" ? Promise.resolve(true) : enCours(d.id, () => dossierEnvoi(d, interactive)); }
async function dossierEnvoi(d, interactive) {
  if (!CL.sites.includes(d.f.site)) { d.status = "erreur"; d.errCo = false; d.err = "Entrepôt LIDIS non choisi : touchez « Modifier », c'est à l'étape 1."; await dSave(); return false; }
  if (!navigator.onLine) { d.status = "attente"; await dSave(); renderDossiers(); return false; }
  try {
    const tok = interactive ? await getToken() : (token && tokenExp > Date.now() + 60000 ? token : null);
    if (!tok) { d.status = "attente"; return false; }
    const payload = { id: d.id, test: TEST, commercial: ls.get("email") || "", created: d.created, validated: d.validated || Date.now(),
      f: Object.fromEntries(Object.entries(d.f).filter(([k]) => !k.startsWith("_"))), ph: d.ph, sig: d.sig, gps: d.gps,
      cgv: d.cgv || null, reglement: CL.reglement, appv: APPV };
    const j = await posteScript({ token: tok, action: "dossier", dossier: payload });
    if (j) d.envois = Array.isArray(j.envois) ? j.envois : [];
    if (j && j.error === "auth") jetonRefuse();
    if (!j || !j.ok) throw new Error(j && j.error ? j.error + (j.detail ? " : " + j.detail : "") : "réponse invalide");
    if (!j.folder) throw new Error("script de suivi à mettre à jour"); // ancien script : il répond « ok » sans rien enregistrer
    // Envoyé : on ne garde que le résumé, jamais les pièces, photos ni signature (et l'e-mail du client tant que son Kbis manque, pour le lui demander)
    const sansKbis = !payload.ph.kbis;
    Object.assign(d, { status: "envoye", sentAt: Date.now(), ph: {}, sig: "", gps: null, err: "", errCo: false, folder: j.folder || "", clientMail: j.recap ? "son récapitulatif et les CGV signées" : j.client ? "les CGV et son acceptation signée" : "", sante: j.sante || "" });
    delete d.cgv; delete d.cgvMail; // cgvMail : ancien envoi des CGV à l'étape 1 (v2.10 à v2.24)
    d.f = { raison: d.f.raison, ville: d.f.ville, siret: d.f.siret, ...(sansKbis ? { email: d.f.email } : {}) };
    if (sansKbis) d.kbis = { st: "du", at: Date.now() };
    track("client", null, "envoyé");
    return true;
  } catch (e) {
    d.status = "erreur"; d.errCo = !!e.connexion; d.err = e.message || "erreur"; reportError("Dossier client", e);
    return false;
  } finally { await dSave(); }
}
async function sendPending() {
  for (const d of [...dossiers]) if (d.status === "attente" || d.status === "erreur") await sendDossier(d, false);
  for (const d of dossiers) if (kbisOuvert(d) && d.kbis.st !== "du") await sendKbis(d, false);
  await syncComptes(); encMaj();
}
async function loadCgv(all) {
  const f = all.filter(x => x.admin && /^cgv/i.test(x.name) && (x.mimeType === "application/pdf" || /\.pdf$/i.test(x.name))).sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime))[0];
  if (!f) return;
  const key = f.id + "|" + (f.md5Checksum || f.modifiedTime), old = await get("meta", "cgv");
  if (old && old.key === key) return;
  const blob = await adminBlob(f), h = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  await put("meta", "cgv", { key, id: f.id, name: f.name, blob, sha256: [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("") });
}
addEventListener("online", () => { prepareJeton(); sendPending(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") prepareJeton(); });

(async () => {
  if ("serviceWorker" in navigator) {
    // Nouvelle version publiée : l'app se recharge seule (hors lecture d'un document), et vérifie à chaque retour au premier plan
    const hadCtl = !!navigator.serviceWorker.controller; let reloaded = false;
    const reloadSoon = () => { if (reloaded || !hadCtl) return; if (envois.size || !$("viewer").classList.contains("hidden") || !$("stockv").classList.contains("hidden") || !$("clientv").classList.contains("hidden") || !$("encv").classList.contains("hidden")) return setTimeout(reloadSoon, 5000); reloaded = true; location.reload(); };
    navigator.serviceWorker.addEventListener("controllerchange", reloadSoon);
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
      reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    }).catch(() => {});
  }
  checkOffline();
  try { await openDb(); } catch (e) { showHello(); $("helloMsg").textContent = "Stockage indisponible sur cet appareil."; return; }
  index = (await get("meta", "index")) || []; rows = (await get("meta", "rows")) || [];
  stock = (await get("meta", "stock")) || null; showStockBtn();
  dossiers = (await get("meta", "dossiers")) || []; for (const d of dossiers) delete d._sending; // marque laissée par les versions avant v2.36
  renderDossiers();
  tarif = (await get("meta", "tarif")) || null;
  have = new Set(await keys("files")); await loadThumbs();
  $("state").textContent = stateText();
  if (!index.length) { showHello(); if (!C.clientId) $("helloMsg").textContent = "App non configurée : l'ID client Google manque."; return; }
  prepareJeton(); showMain(); render(); track("ouverture"); maybeNews(true); checkPrompt(); flushTrack(); syncComptes(); encMaj();
  setTimeout(background, 4000); // reprend les tâches de fond interrompues (aperçus, premières pages, index)
})();
})();
