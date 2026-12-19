/**
 * Suivi d'utilisation de l'app LIDIS Espace commercial.
 * À coller dans le Google Sheet « Suivi appli LIDIS » : Extensions > Apps Script.
 * Reçoit les actions envoyées par les tablettes et les ajoute à l'onglet « Journal ».
 * L'identité est vérifiée auprès de Google avec le jeton de la session : seul un compte @lidis.fr est accepté.
 */
const DOMAINE = "lidis.fr";
const CONSERVATION_MOIS = 12; // les lignes plus anciennes sont effacées par purger()
// Destinataires du récapitulatif du lundi (séparés par des virgules).
const DESTINATAIRES = "jmherve@lidis.fr,tberbinau@lidis.fr,jpeyrefiche@lidis.fr";
// Groupe Google des commerciaux : sert à repérer qui n'a pas lu une nouveauté (ou ne s'est jamais connecté).
const GROUPE = "commerciaux@lidis.fr";
// Invités hors lidis.fr autorisés à utiliser l'app (même liste que « invites » dans config.js). Leurs actions ne sont pas enregistrées : hors statistiques et récap.
const INVITES = ["o.berbinau@gmail.com"];
// Comptes exclus des statistiques et du récap (leurs actions restent dans le Journal, mais ne sont pas comptées).
const HORS_STATS = ["jmherve@lidis.fr", "tberbinau@lidis.fr", "achat@lidis.fr", "achatbordeaux@lidis.fr",
  "bordeaux@lidis.fr", "montauban@lidis.fr", "contact@lidis.fr", "support@lidis.fr"];
const horsStats_ = e => { const x = String(e || "").toLowerCase(); return HORS_STATS.concat(INVITES).some(h => h.toLowerCase() === x); };
// Drive partagé « Catalogue en cours » : sert à lister les documents disponibles (tops, flops, nouveautés).
const DRIVE_CATALOGUES = "0AEfFJMap70CUUk9PVA";
const NOUVEAU_JOURS = 30;
// Dossier « Appli LIDIS – Administration » : sa liste est fournie à l'app quand le Drive ne la donne pas aux commerciaux.
const DOSSIER_ADMIN = "1RTOgdaWhUQoVQt9mmb6Cu4NmuwPaB-T1";
// Google Sheet des messages et de la bannière (lu pour les tablettes qui n'y ont pas accès directement).
const SHEET_MESSAGES = "14MDMKWNH27y0KEAcOEbE1cp_DRebNoLzUeiDJAVkBFs"; // un document est une « nouveauté » pendant 30 jours après sa mise en ligne
// Destinataire des signalements de dysfonctionnement envoyés depuis l'app (bouton en bas de l'accueil).
const SIGNALEMENT = "jmherve@lidis.fr";
// Service achats prévenu des ruptures signalées depuis l'app, selon l'entrepôt (1 Hautefort, 3 Bordeaux, 6 Montauban).
const ACHATS = { "1": "achats@lidis.fr", "3": "achatsbordeaux@lidis.fr", "6": "achatsmontauban@lidis.fr" };
const ENTREPOTS = { "1": "Hautefort", "3": "Bordeaux", "6": "Montauban" };

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const email = identifier_(body.token);
    const invite = !!email && INVITES.map(x => x.toLowerCase()).indexOf(email.toLowerCase()) >= 0;
    if (!email || (!email.toLowerCase().endsWith("@" + DOMAINE) && !invite)) return reponse_({ ok: false, error: "auth" });
    if (body.action === "admin") return reponse_({ ok: true, files: listeAdmin_() });
    if (body.action === "fichier") return reponse_(fichierAdmin_(String(body.id || "")));
    if (body.action === "messages") return reponse_({ ok: true, csv: messagesCsv_() });
    if (body.action === "signalement") return reponse_(signalement_(body, email));
    if (body.action === "rupture") return reponse_(rupture_(body, email));
    if (body.action === "ruptures") return reponse_(ruptures_(body));
    if (body.action === "dossier") return reponse_(dossierClient_(body.dossier, email));
    if (invite) return reponse_({ ok: true, n: 0 }); // invité : rien n'est enregistré dans le Journal
    const journal = preparer();
    const ev = (body.events || []).slice(0, 2000);
    if (ev.length) {
      const appareil = String(body.device || "").slice(0, 30);
      const lignes = ev.map(x => [new Date(Number(x.t) || Date.now()), email,
        String(x.type || "").slice(0, 30), String(x.doc || "").slice(0, 200), String(x.cat || "").slice(0, 60), appareil]);
      const verrou = LockService.getScriptLock(); verrou.waitLock(20000);
      try { journal.getRange(journal.getLastRow() + 1, 1, lignes.length, 6).setValues(lignes); }
      finally { verrou.releaseLock(); }
    }
    try { rafraichir(); } catch (e2) {}
    return reponse_({ ok: true, n: ev.length });
  } catch (err) {
    return reponse_({ ok: false, error: String(err) });
  }
}

/** Signalement de dysfonctionnement : e-mail à SIGNALEMENT avec le commentaire, les infos techniques et les captures. */
function signalement_(b, email) {
  const esc = t => String(t == null ? "" : t).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const infos = (Array.isArray(b.infos) ? b.infos : []).slice(0, 30);
  const pj = (Array.isArray(b.images) ? b.images : []).slice(0, 3).map((u, i) => {
    const m = String(u).match(/^data:(image\/[a-z]+);base64,(.+)$/);
    return m ? Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], "capture-" + (i + 1) + ".jpg") : null;
  }).filter(Boolean);
  const html = `<p><b>${esc(email)}</b> signale un dysfonctionnement dans l'app LIDIS Espace commercial :</p>
    <blockquote style="border-left:3px solid #2b3a7a;margin:0;padding:6px 12px;white-space:pre-wrap">${esc(b.texte || "(pas de commentaire)")}</blockquote>
    <p>${pj.length ? pj.length + " capture(s) jointe(s)." : "Pas de capture jointe."}</p>
    <table style="border-collapse:collapse;font-size:13px">${infos.map(r => `<tr><td style="padding:3px 10px 3px 0;color:#667;vertical-align:top">${esc(r[0])}</td><td style="padding:3px 0">${esc(r[1])}</td></tr>`).join("")}</table>`;
  MailApp.sendEmail({ to: SIGNALEMENT, replyTo: email, name: "App LIDIS",
    subject: "App LIDIS : dysfonctionnement signalé par " + email, htmlBody: html, attachments: pj });
  return { ok: true, sent: true };
}

/* ---------- Ruptures signalées par les commerciaux ----------
   Onglet « Ruptures » : un seul signalement ouvert par article et par entrepôt. Le premier commercial déclenche l'e-mail
   au service achats ; les suivants s'ajoutent (« mon client aussi ») sans nouvel e-mail. Le signalement est clos dès qu'une
   tablette voit l'article revenu en stock : une nouvelle rupture pourra alors être signalée. */
function ongletRuptures_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("Ruptures");
  if (!sh) {
    sh = ss.insertSheet("Ruptures");
    sh.appendRow(["Signalé le", "Entrepôt", "Code", "Désignation", "Signalé par", "Commentaire", "Aussi demandé par", "Nb demandes", "Statut", "Clos le", "Clé"]);
    sh.setFrozenRows(1); sh.getRange("A:A").setNumberFormat("dd/mm/yyyy hh:mm"); sh.getRange("J:J").setNumberFormat("dd/mm/yyyy hh:mm");
  }
  return sh;
}
function rupturesOuvertes_(sh) {
  const v = sh.getDataRange().getValues(), out = [];
  for (let i = 1; i < v.length; i++) if (v[i][8] === "ouverte") out.push({ row: i + 1, key: String(v[i][10]), wh: String(v[i][1]), code: String(v[i][2]), des: String(v[i][3]),
    par: String(v[i][4]), le: v[i][0] instanceof Date ? v[i][0].toISOString() : String(v[i][0]), aussi: String(v[i][6] || ""), n: Number(v[i][7]) || 1 });
  return out;
}
const publicRupt_ = r => ({ key: r.key, wh: r.wh, code: r.code, par: r.par, le: r.le, n: r.n, aussi: r.aussi });
/** Liste des ruptures ouvertes ; clôt au passage celles que la tablette voit revenues en stock (body.retour = clés). */
function ruptures_(b) {
  const sh = ongletRuptures_(), verrou = LockService.getScriptLock(); verrou.waitLock(20000);
  try {
    const retour = Array.isArray(b.retour) ? b.retour.map(String) : [];
    let list = rupturesOuvertes_(sh);
    for (const r of list) if (retour.indexOf(r.key) >= 0) { sh.getRange(r.row, 9, 1, 2).setValues([["close", new Date()]]); }
    list = list.filter(r => retour.indexOf(r.key) < 0);
    return { ok: true, ruptures: list.map(publicRupt_) };
  } finally { verrou.releaseLock(); }
}
/** Signalement d'une rupture : e-mail aux achats si c'est le premier, sinon simple ajout du commercial à la demande. */
function rupture_(b, email) {
  const wh = String(b.wh || ""), code = String(b.code || "").replace(/^0+/, ""), key = wh + "|" + code;
  if (!ACHATS[wh] || !code) return { ok: false, error: "rupture incomplète" };
  const sh = ongletRuptures_(), verrou = LockService.getScriptLock(); verrou.waitLock(20000);
  try {
    const r = rupturesOuvertes_(sh).find(x => x.key === key);
    if (r) {
      const deja = [r.par].concat(r.aussi ? r.aussi.split(", ") : []).some(e => e.split(" ")[0].toLowerCase() === email.toLowerCase());
      if (!deja) { const aussi = (r.aussi ? r.aussi + ", " : "") + email + " (" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM") + ")";
        sh.getRange(r.row, 7, 1, 2).setValues([[aussi, r.n + 1]]); r.aussi = aussi; r.n++; }
      return { ok: true, sent: false, deja, rupture: publicRupt_(r) };
    }
    const test = !!b.test, des = String(b.des || "").slice(0, 120), com = String(b.commentaire || "").slice(0, 500);
    const esc = t => String(t).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    MailApp.sendEmail({ to: test ? email : ACHATS[wh], replyTo: email, name: "App LIDIS",
      subject: (test ? "[TEST] " : "") + "Rupture signalée – " + ENTREPOTS[wh] + " : " + des + " (" + b.code + ")",
      htmlBody: `<p><b>${esc(email)}</b> signale une rupture vue dans l'app LIDIS Espace commercial :</p>
        <p style="font-size:16px"><b>${esc(des)}</b><br>Code ${esc(b.code)} · entrepôt ${ENTREPOTS[wh]}</p>
        ${com ? `<blockquote style="border-left:3px solid #2b3a7a;margin:0;padding:6px 12px;white-space:pre-wrap">${esc(com)}</blockquote>` : ""}
        <p style="color:#667;font-size:13px">Les autres commerciaux qui ont aussi la demande s'ajoutent dans l'onglet « Ruptures » du Sheet de suivi, sans nouvel e-mail. Le signalement se clôt seul quand l'article revient en stock.</p>` });
    const now = new Date();
    sh.appendRow([now, wh, b.code, des, email, com, "", 1, "ouverte", "", key]);
    return { ok: true, sent: true, rupture: { key, wh, code: String(b.code), par: email, le: now.toISOString(), n: 1, aussi: "" } };
  } finally { verrou.releaseLock(); }
}

/** Liste du dossier d'administration (stock, visuels de bannière), sans les Google Sheets. */
function listeAdmin_() {
  const out = [], fs = DriveApp.getFolderById(DOSSIER_ADMIN).getFiles();
  while (fs.hasNext()) {
    const f = fs.next(), m = f.getMimeType();
    if (!/^(text\/csv|image\/(jpeg|png)|application\/pdf)$/.test(m) && !/\.csv$/i.test(f.getName())) continue;
    out.push({ id: f.getId(), name: f.getName(), mimeType: m, size: String(f.getSize()),
      modifiedTime: f.getLastUpdated().toISOString(), createdTime: f.getDateCreated().toISOString() });
  }
  return out;
}

/** Contenu d'un fichier du dossier d'administration (et seulement de ce dossier), en base64. */
function fichierAdmin_(id) {
  const f = DriveApp.getFileById(id), ps = f.getParents();
  let ok = false; while (ps.hasNext()) if (ps.next().getId() === DOSSIER_ADMIN) ok = true;
  if (!ok) return { ok: false, error: "fichier hors du dossier d'administration" };
  const b = f.getBlob();
  return { ok: true, mime: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) };
}

/** Premier onglet du Sheet des messages, au format CSV. */
function messagesCsv_() {
  const v = SpreadsheetApp.openById(SHEET_MESSAGES).getSheets()[0].getDataRange().getDisplayValues();
  return v.map(r => r.map(c => /[",\n\r]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c).join(",")).join("\n");
}

function identifier_(jeton) {
  if (!jeton) return null;
  const r = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
    { headers: { Authorization: "Bearer " + jeton }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return null;
  return JSON.parse(r.getContentText()).user.emailAddress;
}

function reponse_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/** Crée les onglets Journal et Synthèse s'ils n'existent pas. À lancer une fois à la main. */
function preparer() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let j = ss.getSheetByName("Journal");
  if (!j) {
    j = ss.insertSheet("Journal");
    j.appendRow(["Date", "Commercial", "Événement", "Document", "Rubrique", "Appareil"]);
    j.setFrozenRows(1);
    j.getRange("A:A").setNumberFormat("dd/mm/yyyy hh:mm");
  }
  if (!ss.getSheetByName("Synthèse")) ss.insertSheet("Synthèse", 0);
  const vide = ss.getSheetByName("Feuille 1") || ss.getSheetByName("Sheet1");
  if (vide && vide.getLastRow() <= 1 && ss.getSheets().length > 2) ss.deleteSheet(vide);
  return j;
}

/**
 * Calcule l'onglet Synthèse (30 derniers jours) directement en valeurs, sans formules :
 * aucune dépendance à la langue du fichier. Recalculé à chaque envoi des tablettes.
 */
function rafraichir() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const j = preparer();
  const s = ss.getSheetByName("Synthèse");
  const depuis = new Date(Date.now() - 30 * 864e5);
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues().filter(r => !horsStats_(r[1])) : [];
  const parCom = {}, parDoc = {};
  for (const [date, com, evt, doc, rub] of data) {
    if (!(date instanceof Date) || !com) continue;
    const c = parCom[com] || (parCom[com] = { ouv: null, nOuv: 0, nDoc: 0, maj: null });
    if (evt === "mise à jour" && (!c.maj || date > c.maj)) c.maj = date;
    if (date < depuis) continue;
    if (evt === "ouverture") { c.nOuv++; if (!c.ouv || date > c.ouv) c.ouv = date; }
    if (evt === "document") {
      c.nDoc++;
      const k = doc + "\u0000" + rub; parDoc[k] = (parDoc[k] || 0) + 1;
    }
  }
  s.clear();
  s.getRange("A1").setValue("Activité des 30 derniers jours · calculée le " +
    Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "dd/MM/yyyy 'à' HH:mm")).setFontWeight("bold").setFontSize(13);
  const t1 = [["Commercial", "Dernière ouverture", "Ouvertures (30 j)", "Documents consultés (30 j)", "Dernière mise à jour"]];
  Object.keys(parCom).sort((a, b) => (parCom[b].ouv || 0) - (parCom[a].ouv || 0))
    .forEach(k => { const c = parCom[k]; t1.push([k, c.ouv || "", c.nOuv, c.nDoc, c.maj || ""]); });
  s.getRange(3, 1, t1.length, 5).setValues(t1);
  s.getRange(4, 2, Math.max(1, t1.length - 1), 1).setNumberFormat("dd/mm/yyyy hh:mm");
  s.getRange(4, 5, Math.max(1, t1.length - 1), 1).setNumberFormat("dd/mm/yyyy hh:mm");
  const t2 = [["Document", "Rubrique", "Consultations (30 j)"]];
  Object.keys(parDoc).sort((a, b) => parDoc[b] - parDoc[a]).slice(0, 25)
    .forEach(k => { const [d, r] = k.split("\u0000"); t2.push([d, r, parDoc[k]]); });
  s.getRange(3, 7, t2.length, 3).setValues(t2);
  s.getRange("A3:E3").setFontWeight("bold").setBackground("#2a336c").setFontColor("#ffffff");
  s.getRange("G3:I3").setFontWeight("bold").setBackground("#2a336c").setFontColor("#ffffff");
  if (t1.length === 1) s.getRange("A4").setValue("Aucune donnée reçue pour le moment.");
  s.setFrozenRows(3); s.autoResizeColumns(1, 9);
}

/** Efface les lignes de plus de CONSERVATION_MOIS mois. À planifier une fois par mois (Déclencheurs). */
function purger() {
  const j = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Journal");
  if (!j || j.getLastRow() < 2) return;
  const limite = new Date(); limite.setMonth(limite.getMonth() - CONSERVATION_MOIS);
  const dates = j.getRange(2, 1, j.getLastRow() - 1, 1).getValues();
  let n = 0; while (n < dates.length && dates[n][0] < limite) n++;
  if (n) j.deleteRows(2, n);
}

/* ---------- Documents disponibles et lectures ---------- */
const titre_ = n => String(n).replace(/\.(pdf|jpe?g|png)$/i, "").trim();
const nom_ = e => String(e).split("@")[0];

/** Documents du Drive « Catalogue en cours », rangés comme dans l'app. Fiches techniques exclues. */
function documents_() {
  const out = [], racine = DriveApp.getFolderById(DRIVE_CATALOGUES);
  const ok = f => /\.(pdf|jpe?g|png)$/i.test(f.getName());
  const ajoute = (f, rub) => out.push({ titre: titre_(f.getName()), rub, enLigne: new Date(Math.max(f.getDateCreated(), f.getLastUpdated())) });
  const parcourir = (d, rub) => { const fs = d.getFiles(); while (fs.hasNext()) { const f = fs.next(); if (ok(f)) ajoute(f, rub); } const ds = d.getFolders(); while (ds.hasNext()) parcourir(ds.next(), rub); };
  const fs = racine.getFiles();
  while (fs.hasNext()) { const f = fs.next(); if (ok(f)) ajoute(f, /d[ée]stock/i.test(f.getName()) ? "Mise en avant" : "Catalogues"); }
  const ds = racine.getFolders();
  while (ds.hasNext()) {
    const d = ds.next(), n = d.getName().trim();
    if (/fiche|banni/i.test(n)) continue;
    parcourir(d, /book/i.test(n) ? "Books" : /offre/i.test(n) ? "Offres" : n);
  }
  // Dans l'app, seule la Mise en avant la plus récente est visible
  const mea = out.filter(d => d.rub === "Mise en avant").sort((a, b) => b.enLigne - a.enLigne)[0];
  return out.filter(d => d.rub !== "Mise en avant" || d === mea);
}

/** Membres du groupe des commerciaux ; à défaut, ceux qui ont déjà utilisé l'app. */
function commerciaux_(vus) {
  try { const u = GroupsApp.getGroupByEmail(GROUPE).getUsers().map(x => x.getEmail().toLowerCase()); if (u.length) return u.filter(x => !horsStats_(x)).sort(); } catch (e) {}
  return vus.filter(x => !horsStats_(x)).sort();
}

/** Première lecture de chaque document par chaque commercial (depuis sa mise en ligne). */
function lectures_(data, docs) {
  const enLigne = {}; docs.forEach(d => enLigne[d.titre] = d.enLigne);
  const prem = {};
  for (const [date, c, evt, doc] of data) {
    if (evt !== "document" || !(date instanceof Date) || !(doc in enLigne) || date < enLigne[doc]) continue;
    const m = prem[doc] || (prem[doc] = {}), k = String(c).toLowerCase();
    if (!m[k] || date < m[k]) m[k] = date;
  }
  return prem;
}

/** Onglet « Lectures » : date de première lecture de chaque document par commercial. */
function ongletLectures_(docs, prem, coms) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const s = ss.getSheetByName("Lectures") || ss.insertSheet("Lectures", 1);
  s.clear();
  const tri = docs.slice().sort((a, b) => b.enLigne - a.enLigne);
  const t = [["Document", "Rubrique", "Mis en ligne", "Lu par"].concat(coms.map(nom_))];
  tri.forEach(d => { const m = prem[d.titre] || {}; t.push([d.titre, d.rub, d.enLigne, coms.filter(c => m[c]).length + " / " + coms.length].concat(coms.map(c => m[c] || ""))); });
  s.getRange(1, 1, t.length, t[0].length).setValues(t);
  s.getRange(1, 1, 1, t[0].length).setFontWeight("bold").setBackground("#2a336c").setFontColor("#ffffff");
  if (t.length > 1) { s.getRange(2, 3, t.length - 1, 1).setNumberFormat("dd/mm/yyyy"); if (coms.length) s.getRange(2, 5, t.length - 1, coms.length).setNumberFormat("dd/mm/yy"); }
  s.setFrozenRows(1); s.setFrozenColumns(1); s.autoResizeColumns(1, 4);
}

/** Met à jour l'onglet Lectures à la demande (le récap du lundi le fait aussi). */
function majLectures() {
  const j = preparer();
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues().filter(r => !horsStats_(r[1])) : [];
  const docs = documents_(), vus = [...new Set(data.map(r => String(r[1]).toLowerCase()).filter(Boolean))];
  const coms = commerciaux_(vus);
  ongletLectures_(docs, lectures_(data, docs), coms);
}

/**
 * Récapitulatif envoyé chaque lundi matin : chiffres de la semaine, alertes, activité par commercial,
 * tops et flops, nouveautés avec leurs premières lectures, pages partagées.
 */
function recapHebdo(dest) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone();
  const j = preparer();
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues().filter(r => !horsStats_(r[1])) : [];
  const now = new Date(), d7 = new Date(now - 7 * 864e5), d30 = new Date(now - 30 * 864e5), d3 = new Date(now - 3 * 864e5);
  const dNew = new Date(now - NOUVEAU_JOURS * 864e5), d2 = new Date(now - 2 * 864e5);

  // Activité
  const com = {}, vues = {}, lecteurs = {}, lect30 = {}, partages = {}, erreurs = {};
  for (const [date, c0, evt, doc, rub] of data) {
    if (!(date instanceof Date) || !c0) continue;
    const c = String(c0).toLowerCase();
    const x = com[c] || (com[c] = { ouv: 0, doc: 0, part: 0, maj: null, vu: null });
    if (evt === "mise à jour" && (!x.maj || date > x.maj)) x.maj = date;
    if (!x.vu || date > x.vu) x.vu = date;
    if (evt === "document" && date >= d30) (lect30[doc] || (lect30[doc] = new Set())).add(c);
    if (date < d7) continue;
    if (evt === "ouverture") x.ouv++;
    if (evt === "document") { x.doc++; vues[doc] = (vues[doc] || 0) + 1; (lecteurs[doc] || (lecteurs[doc] = new Set())).add(c); }
    if (evt === "partage") { x.part++; partages[doc] = (partages[doc] || 0) + 1; }
    if (evt === "erreur") { const e = erreurs[c] || (erreurs[c] = { n: 0, last: "" }); e.n++; e.last = doc; }
  }
  let docs = [], driveErr = "";
  try { docs = documents_(); } catch (e) { driveErr = String(e.message || e); }
  const coms = commerciaux_(Object.keys(com));
  const N = coms.length;
  const prem = lectures_(data, docs);
  try { if (docs.length) ongletLectures_(docs, prem, coms); } catch (e) {}

  // Nouveautés (mises en ligne il y a moins de 30 jours) et qui ne les a pas lues
  const nouv = docs.filter(d => d.enLigne >= dNew).sort((a, b) => b.enLigne - a.enLigne);
  const nonLu = {};
  nouv.filter(d => d.enLigne < d2).forEach(d => coms.forEach(c => { if (!(prem[d.titre] || {})[c]) (nonLu[c] || (nonLu[c] = [])).push(d.titre); }));

  // Tops et flops
  const top = Object.keys(vues).sort((a, b) => vues[b] - vues[a]).slice(0, 10);
  const flop = docs.filter(d => d.enLigne < d7)
    .map(d => ({ d, n: (lect30[d.titre] || new Set()).size }))
    .filter(x => x.n < N / 2).sort((a, b) => a.n - b.n || a.d.enLigne - b.d.enLigne).slice(0, 10);
  const topP = Object.keys(partages).sort((a, b) => partages[b] - partages[a]).slice(0, 10);

  // Semaine précédente (pour les évolutions)
  const d14 = new Date(now - 14 * 864e5), prev = { actifs: new Set(), doc: 0, part: 0 };
  for (const [date, c0, evt] of data) {
    if (!(date instanceof Date) || date < d14 || date >= d7 || !c0) continue;
    const c = String(c0).toLowerCase();
    if (evt === "ouverture" && coms.includes(c)) prev.actifs.add(c);
    if (evt === "document") prev.doc++;
    if (evt === "partage") prev.part++;
  }

  // Ouvertures jour par jour sur les 7 derniers jours (hier compris, aujourd'hui exclu)
  const jourCle = d => Utilities.formatDate(d, tz, "yyyy-MM-dd"), parJour = {};
  for (const [date, , evt] of data) if (date instanceof Date && date >= d14 && evt === "ouverture") parJour[jourCle(date)] = (parJour[jourCle(date)] || 0) + 1;
  const JOURS = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"], jours = [];
  for (let i = 7; i >= 1; i--) {
    const d = new Date(now - i * 864e5), dow = +Utilities.formatDate(d, tz, "u") % 7;
    jours.push({ l: JOURS[dow] + " " + Utilities.formatDate(d, tz, "dd"), n: parJour[jourCle(d)] || 0, weekend: dow === 0 || dow === 6 });
  }

  // Mise en forme
  const f = d => d ? Utilities.formatDate(d, tz, "dd/MM 'à' HH:mm") : "";
  const fj = d => d ? Utilities.formatDate(d, tz, "dd/MM") : "";
  const actifs = coms.filter(c => com[c] && com[c].ouv > 0);
  const nbNouvLus = c => nouv.filter(d => (prem[d.titre] || {})[c]).length;
  // Dernier jour ouvré avant aujourd'hui : une mise à jour depuis ce jour-là est « à jour » (le week-end ne compte pas)
  const ouvre = new Date(now); ouvre.setHours(0, 0, 0, 0);
  do ouvre.setDate(ouvre.getDate() - 1); while ([0, 6].includes(+Utilities.formatDate(ouvre, tz, "u") % 7));
  const etat = x => !x || !x.maj ? "jamais" : x.maj >= ouvre ? "ok" : x.maj >= d3 ? "moyen" : "retard";

  const alertes = [];
  const jamais = coms.filter(c => !com[c]);
  if (jamais.length) alertes.push({ niveau: "rouge", titre: "Jamais connecté à l'app", items: jamais.map(nom_) });
  const inactifs = coms.filter(c => com[c] && com[c].ouv === 0);
  if (inactifs.length) alertes.push({ niveau: "rouge", titre: "Aucune ouverture de l'app cette semaine", items: inactifs.map(nom_) });
  const retard = coms.filter(c => com[c] && (!com[c].maj || com[c].maj < d3));
  if (retard.length) alertes.push({ niveau: "orange", titre: "Pas de mise à jour depuis plus de 3 jours", items: retard.map(c => nom_(c) + " (" + (f(com[c].maj) || "jamais") + ")") });
  // « Nouveautés pas encore consultées » et « Erreurs signalées par l'app » retirées du récap à la demande de Jean-Marie (16/12).
  if (driveErr) alertes.push({ niveau: "orange", titre: "Liste des documents indisponible (tops, flops et nouveautés incomplets)", items: [driveErr] });

  const noms = coms.concat(Object.keys(com).filter(c => !coms.includes(c)));
  const m = {
    periode: "Du " + Utilities.formatDate(d7, tz, "dd/MM") + " au " + Utilities.formatDate(now, tz, "dd/MM/yyyy"),
    N, actifs: actifs.length, actifsPrev: prev.actifs.size,
    docs: { n: Object.values(com).reduce((s, x) => s + x.doc, 0), prev: prev.doc },
    partages: { n: Object.values(com).reduce((s, x) => s + x.part, 0), prev: prev.part, liste: topP.map(k => ({ titre: k, n: partages[k] })) },
    nouvLus: { lus: coms.reduce((s, c) => s + nbNouvLus(c), 0), total: N * nouv.length }, nbNouv: nouv.length,
    jours, alertes,
    commerciaux: noms.map(c => { const x = com[c] || { ouv: 0, doc: 0, part: 0 };
      return { nom: nom_(c), doc: x.doc, ouv: x.ouv, part: x.part, nouvLus: nbNouvLus(c), nouvTot: nouv.length, maj: f(x.maj), majEtat: etat(com[c]) }; })
      .sort((a, b) => b.doc - a.doc || b.ouv - a.ouv || a.nom.localeCompare(b.nom)),
    top: top.map(k => ({ titre: k, n: vues[k], lecteurs: lecteurs[k].size })),
    flop: flop.map(x => ({ titre: x.d.titre, rub: x.d.rub, depuis: fj(x.d.enLigne), n: x.n })),
    nouveautes: nouv.map(d => {
      const mm = prem[d.titre] || {}, ds = coms.map(c => mm[c]).filter(Boolean).sort((a, b) => a - b);
      const premier = ds.length ? Object.keys(mm).find(c => +mm[c] === +ds[0]) : "";
      const delais = ds.map(x => (x - d.enLigne) / 864e5), med = delais.length ? delais[Math.floor((delais.length - 1) / 2)] : null;
      return { titre: d.titre, rub: d.rub, le: fj(d.enLigne), lus: ds.length, premier: f(ds[0]), premierNom: premier ? nom_(premier) : "",
        med: med == null ? "" : med < 1 ? "moins d'1 jour" : Math.round(med) + " j" };
    }),
    url: ss.getUrl(), driveErr
  };
  MailApp.sendEmail({ to: typeof dest === "string" && dest ? dest : DESTINATAIRES, subject: "App LIDIS · récap semaine du " + Utilities.formatDate(d7, tz, "dd/MM"), htmlBody: recapHtml_(m) });
}

/** Test : envoie le récap tout de suite, uniquement à Jean-Marie (les autres destinataires ne reçoivent rien). */
function testRecapMoi() {
  recapHebdo("jmherve@lidis.fr");
}

/** À lancer une fois : programme le récap chaque lundi à 7 h et la purge le 1er de chaque mois. */
function installer() {
  for (const t of ScriptApp.getProjectTriggers()) if (["recapHebdo", "purger"].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger("recapHebdo").timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create();
  ScriptApp.newTrigger("purger").timeBased().onMonthDay(1).atHour(3).create();
}

/** Mise en forme du récap hebdo (e-mail HTML compatible Gmail / Outlook : tableaux et styles en ligne, pas d'images). */
function recapHtml_(m) {
  const NAVY = "#28346f", GOLD = "#f3b509", MUTE = "#5d6584", LINE = "#e3e6f2", BG = "#f4f5fa";
  const OK = "#1f8a4c", WARN = "#d97706", BAD = "#b3261e";
  const esc = v => String(v == null ? "" : v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
  const bar = (p, col, h) => { p = Math.max(0, Math.min(100, p)); h = h || 10;
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>`
      + (p > 0 ? `<td width="${p}%" style="background:${col};height:${h}px;border-radius:${h / 2}px;font-size:0;line-height:0">&nbsp;</td>` : "")
      + (p < 100 ? `<td style="background:${BG};height:${h}px;font-size:0;line-height:0">&nbsp;</td>` : "") + `</tr></table>`; };
  const delta = (n, prev) => {
    if (prev == null) return "";
    const d = n - prev; if (!d) return `<span style="color:${MUTE};font-size:12px">= semaine préc.</span>`;
    const up = d > 0; return `<span style="color:${up ? OK : BAD};font-size:12px;font-weight:bold">${up ? "▲" : "▼"} ${Math.abs(d)}</span> <span style="color:${MUTE};font-size:12px">vs sem. préc.</span>`;
  };
  const section = (titre, sous, corps) => `<tr><td style="padding:22px 24px 4px"><div style="font-size:17px;font-weight:bold;color:${NAVY}">${titre}</div>`
    + (sous ? `<div style="font-size:12px;color:${MUTE};margin-top:2px">${sous}</div>` : "") + `</td></tr><tr><td style="padding:8px 24px 0">${corps}</td></tr>`;
  const vide = t => `<div style="font-size:13px;color:${MUTE};padding:6px 0">${t}</div>`;

  // 1. Indicateurs clés
  const tuile = (val, lib, extra, jauge) => `<td width="25%" valign="top" style="padding:6px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${LINE};border-top:4px solid ${GOLD};border-radius:8px">
    <tr><td style="padding:12px 12px 10px"><div style="font-size:26px;font-weight:bold;color:${NAVY};line-height:1.1">${val}</div>
    <div style="font-size:12px;color:${MUTE};margin:3px 0 7px">${lib}</div>${jauge || ""}<div style="margin-top:6px">${extra || "&nbsp;"}</div></td></tr></table></td>`;
  const tauxNouv = pct(m.nouvLus.lus, m.nouvLus.total);
  const kpi = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    ${tuile(`${m.actifs}<span style="font-size:15px;color:${MUTE}"> / ${m.N}</span>`, "commerciaux actifs", delta(m.actifs, m.actifsPrev), bar(pct(m.actifs, m.N), m.actifs >= m.N * 0.8 ? OK : m.actifs >= m.N / 2 ? WARN : BAD, 6))}
    ${tuile(m.docs.n, "documents consultés", delta(m.docs.n, m.docs.prev))}
    ${tuile(m.partages.n, "pages partagées aux clients", delta(m.partages.n, m.partages.prev))}
    ${tuile(m.nouvLus.total ? tauxNouv + "<span style=\"font-size:15px\"> %</span>" : "–", "des nouveautés lues", m.nouvLus.total ? `<span style="color:${MUTE};font-size:12px">${m.nbNouv} nouveauté(s) sur 30 j</span>` : "", m.nouvLus.total ? bar(tauxNouv, tauxNouv >= 80 ? OK : tauxNouv >= 50 ? WARN : BAD, 6) : "")}
  </tr></table>`;

  // 2. Activité jour par jour (histogramme vertical)
  const maxJ = Math.max(1, ...m.jours.map(j => j.n)), H = 70;
  const histo = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${LINE};border-radius:8px"><tr>`
    + m.jours.map(j => { const h = Math.max(j.n ? 4 : 0, Math.round(H * j.n / maxJ));
      return `<td valign="bottom" align="center" style="padding:12px 4px 4px;width:${(100 / m.jours.length).toFixed(1)}%">
        <div style="font-size:12px;font-weight:bold;color:${NAVY};margin-bottom:3px">${j.n || ""}</div>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto"><tr><td style="width:30px;height:${H - h}px;font-size:0;line-height:0">&nbsp;</td></tr>
        <tr><td style="width:30px;height:${h}px;background:${j.weekend ? "#b9c0dc" : NAVY};border-radius:4px 4px 0 0;font-size:0;line-height:0">&nbsp;</td></tr></table></td>`; }).join("")
    + `</tr><tr>` + m.jours.map(j => `<td align="center" style="padding:4px 2px 10px;font-size:11px;color:${MUTE};border-top:1px solid ${LINE}">${esc(j.l)}</td>`).join("") + `</tr></table>`;

  // 3. Points d'attention
  const alertes = m.alertes.length ? m.alertes.map(a => { const col = a.niveau === "rouge" ? BAD : WARN, fond = a.niveau === "rouge" ? "#fdecea" : "#fff4e0";
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;background:${fond};border-left:4px solid ${col};border-radius:6px"><tr><td style="padding:10px 12px">
      <div style="font-size:14px;font-weight:bold;color:${col}">${esc(a.titre)} <span style="background:${col};color:#fff;border-radius:10px;padding:1px 8px;font-size:12px">${a.items.length}</span></div>
      <div style="font-size:13px;color:#1d2338;margin-top:5px;line-height:1.6">${a.items.map(esc).join(" · ")}</div></td></tr></table>`; }).join("")
    : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e8f5ee;border-left:4px solid ${OK};border-radius:6px"><tr><td style="padding:10px 12px;font-size:14px;color:${OK};font-weight:bold">✓ Rien à signaler cette semaine</td></tr></table>`;

  // 4. Par commercial
  const maxDoc = Math.max(1, ...m.commerciaux.map(c => c.doc));
  const pastille = e => ({ ok: [OK, "à jour"], moyen: [WARN, "1 à 3 j"], retard: [BAD, "+ de 3 j"], jamais: [BAD, "jamais"] }[e]);
  const th = t => `<td style="padding:6px 6px;font-size:11px;color:${MUTE};text-transform:uppercase;letter-spacing:.3px;border-bottom:2px solid ${LINE}">${t}</td>`;
  const comms = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px"><tr>${th("Commercial")}${th("Documents consultés")}${th("Ouv.")}${th("Part.")}${th("Nouveautés")}${th("Mise à jour")}</tr>`
    + m.commerciaux.map(c => { const [col, lib] = pastille(c.majEtat);
      return `<tr><td style="padding:8px 6px;border-bottom:1px solid ${LINE};font-weight:bold;white-space:nowrap">${esc(c.nom)}</td>
      <td style="padding:8px 6px;border-bottom:1px solid ${LINE};width:34%"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td>${bar(pct(c.doc, maxDoc), NAVY, 10)}</td><td width="30" align="right" style="font-weight:bold;color:${NAVY}">${c.doc}</td></tr></table></td>
      <td align="center" style="padding:8px 4px;border-bottom:1px solid ${LINE}">${c.ouv}</td>
      <td align="center" style="padding:8px 4px;border-bottom:1px solid ${LINE}">${c.part}</td>
      <td align="center" style="padding:8px 4px;border-bottom:1px solid ${LINE};color:${c.nouvTot && c.nouvLus < c.nouvTot ? WARN : "#1d2338"}">${c.nouvTot ? c.nouvLus + "/" + c.nouvTot : "–"}</td>
      <td style="padding:8px 6px;border-bottom:1px solid ${LINE};white-space:nowrap"><span style="color:${col};font-size:15px">●</span> <span style="font-size:12px">${esc(c.maj || lib)}</span></td></tr>`; }).join("") + `</table>`;

  // 5. Tops, flops, nouveautés, partages
  const ligneBar = (titre, sous, p, col, val) => `<tr><td style="padding:7px 0;border-bottom:1px solid ${LINE}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="font-size:13px;font-weight:bold;color:#1d2338">${esc(titre)}${sous ? `<span style="font-weight:normal;color:${MUTE};font-size:12px"> · ${sous}</span>` : ""}</td>
    <td align="right" style="font-size:13px;font-weight:bold;color:${col};white-space:nowrap;padding-left:8px">${val}</td></tr>
    <tr><td colspan="2" style="padding-top:5px">${bar(p, col, 8)}</td></tr></table></td></tr>`;
  const liste = rows => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`;
  const maxTop = Math.max(1, ...m.top.map(t => t.n));
  const tops = m.top.length ? liste(m.top.map((t, i) => ligneBar(`${i + 1}. ${t.titre}`, `${t.lecteurs}/${m.N} commerciaux`, pct(t.n, maxTop), NAVY, t.n + " vues")).join("")) : vide("Aucune consultation cette semaine.");
  const flops = m.flop.length ? liste(m.flop.map(f => ligneBar(f.titre, esc(f.rub) + " · en ligne depuis le " + esc(f.depuis), pct(f.n, m.N), f.n ? WARN : BAD, f.n ? f.n + "/" + m.N : "aucun")).join(""))
    : vide(m.driveErr ? "Liste des documents indisponible." : "Aucun flop : chaque document a été ouvert par au moins la moitié des commerciaux.");
  const nouv = m.nouveautes.length ? liste(m.nouveautes.map(d => { const p = pct(d.lus, m.N);
    return ligneBar(d.titre, `${esc(d.rub)} · en ligne le ${esc(d.le)}` + (d.premier ? ` · 1<sup>re</sup> lecture ${esc(d.premier)} (${esc(d.premierNom)})` : "") + (d.med ? ` · délai médian ${esc(d.med)}` : ""),
      p, p >= 80 ? OK : p >= 50 ? WARN : BAD, d.lus ? `lu par ${d.lus}/${m.N}` : "pas encore lu"); }).join("")) : vide("Aucune nouveauté depuis 30 jours.");
  const maxP = Math.max(1, ...m.partages.liste.map(t => t.n));
  const parts = m.partages.liste.length ? liste(m.partages.liste.map(t => ligneBar(t.titre, "", pct(t.n, maxP), "#c48f00", t.n + " partage" + (t.n > 1 ? "s" : ""))).join("")) : vide("Aucun partage cette semaine.");

  return `<div style="background:${BG};padding:16px 0;font-family:Arial,Helvetica,sans-serif;color:#1d2338">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden">
  <tr><td style="background:${NAVY};border-bottom:4px solid ${GOLD};padding:18px 24px">
    <div style="font-size:12px;color:${GOLD};font-weight:bold;letter-spacing:1px">LIDIS · ESPACE COMMERCIAL</div>
    <div style="font-size:21px;color:#fff;font-weight:bold;margin-top:4px">Récapitulatif de la semaine</div>
    <div style="font-size:13px;color:#c9cfe6;margin-top:2px">${esc(m.periode)}</div></td></tr>
  <tr><td style="padding:14px 18px 0">${kpi}</td></tr>
  ${section("À surveiller", "", alertes)}
  ${section("Activité jour par jour", "Ouvertures de l'app par l'ensemble des commerciaux", histo)}
  ${section("Par commercial", "Classés par nombre de documents consultés · pastille : dernière mise à jour de la tablette", comms)}
  ${section("Tops de la semaine", "Les documents les plus consultés", tops)}
  ${section("Flops", "En ligne depuis plus d'une semaine, ouverts par moins de la moitié des commerciaux sur 30 jours (hors fiches techniques)", flops)}
  ${section("Nouveautés", "Documents mis en ligne depuis 30 jours : part des commerciaux qui les ont lus", nouv)}
  ${section("Pages partagées aux clients", "", parts)}
  <tr><td style="padding:22px 24px 20px;font-size:12px;color:${MUTE}">Détail : <a href="${esc(m.url)}" style="color:${NAVY}">Sheet Suivi appli LIDIS</a> (onglets Synthèse, Lectures et Journal).</td></tr>
  </table></div>`;
}


/* ======================= Création client (module de l'app) =======================
 * Reçoit le dossier rempli sur la tablette, le range dans un dossier Drive privé,
 * envoie le dossier complet à l'ADV et la fiche livraison à la logistique,
 * et ajoute une ligne à l'onglet « Dossiers clients » de ce Sheet.
 * Dossier envoyé depuis la version de TEST de l'app : tout part uniquement au commercial qui l'envoie.
 */
const ADV = "jmherve@lidis.fr";          // à remplacer par l'adresse de l'ADV avant l'ouverture aux commerciaux
const LOGISTIQUE = "jmherve@lidis.fr";   // à remplacer par l'adresse du service logistique
const COPIE_CLIENT = false;              // true : le client reçoit aussi sa fiche et ses CGV signées (jamais en test)
// Dossier Drive privé des dossiers clients. Vide : créé automatiquement dans votre Drive (« Dossiers clients – app LIDIS »).
const DOSSIER_CLIENTS = "";

function dossierClient_(d, email) {
  if (!d || !d.id || !d.f) return { ok: false, error: "dossier vide" };
  const f = d.f, test = !!d.test, tz = Session.getScriptTimeZone();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("Dossiers clients");
  if (!sh) {
    sh = ss.insertSheet("Dossiers clients");
    sh.appendRow(["Reçu le", "Commercial", "Client", "SIRET", "Ville", "Statut", "Dossier Drive", "Test", "Identifiant"]);
    sh.setFrozenRows(1); sh.getRange("A:A").setNumberFormat("dd/mm/yyyy hh:mm");
  }
  const verrou = LockService.getScriptLock(); verrou.waitLock(30000);
  try {
    // Déjà reçu (renvoi après une coupure réseau) : on ne recrée rien
    const ids = sh.getLastRow() > 1 ? sh.getRange(2, 9, sh.getLastRow() - 1, 1).getValues().map(r => r[0]) : [];
    const deja = ids.indexOf(d.id);
    if (deja >= 0) return { ok: true, folder: sh.getRange(deja + 2, 7).getValue(), deja: true };

    const racine = dossierRacine_();
    const nom = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd") + " " + (f.raison || "Client") + " (" + (f.siret || "") + ")" + (test ? " [TEST]" : "");
    const dos = racine.createFolder(nom);
    const blob_ = (p, nomFichier) => {
      if (!p || !p.data) return null;
      const m = String(p.data).match(/^data:([^;]+);base64,(.*)$/); if (!m) return null;
      return Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], nomFichier + (m[1] === "application/pdf" ? ".pdf" : m[1] === "image/png" ? ".png" : ".jpg"));
    };
    const pieces = {};
    for (const [k, lib] of [["kbis", "Kbis"], ["rib", "RIB"], ["autre", "Autre pièce"], ["devanture", "Devanture"], ["porte", "Porte de livraison"]]) {
      const b = blob_(d.ph && d.ph[k], lib); if (b) pieces[k] = dos.createFile(b);
    }
    const sig = d.sig || "";
    const ficheHtml = ficheHtml_(d, email, tz), livHtml = livraisonHtml_(d), cgvHtml = attestationHtml_(d, email, tz);
    const pdf = (html, n) => dos.createFile(Utilities.newBlob(html, "text/html", n + ".html").getAs("application/pdf").setName(n + ".pdf"));
    const fiche = pdf(ficheHtml, "Fiche de création client"), liv = pdf(livHtml, "Fiche livraison"), att = pdf(cgvHtml, "Acceptation des CGV signée");
    let cgv = null;
    if (d.cgv && d.cgv.id) { try { cgv = DriveApp.getFileById(d.cgv.id).makeCopy("CGV acceptées.pdf", dos); } catch (e) {} }

    const pref = test ? "[TEST] " : "";
    const pj = l => l.filter(Boolean).map(x => x.getBlob());
    const versAdv = test ? email : ADV, versLog = test ? email : LOGISTIQUE;
    MailApp.sendEmail({ to: versAdv, replyTo: email, subject: pref + "Nouveau client à créer dans l'ERP : " + (f.raison || ""),
      htmlBody: advMail_(d, email, dos.getUrl(), test), attachments: pj([fiche, att, cgv, pieces.kbis, pieces.rib, pieces.autre]) });
    MailApp.sendEmail({ to: versLog, replyTo: email, subject: pref + "Fiche livraison nouveau client : " + (f.raison || "") + " – " + (f.ville || ""),
      htmlBody: livHtml, attachments: pj([liv]) });
    if (COPIE_CLIENT && !test && f.email) {
      MailApp.sendEmail({ to: f.email, replyTo: email, name: "LIDIS", subject: "Votre ouverture de compte LIDIS",
        htmlBody: "<p>Bonjour,</p><p>Merci pour votre confiance. Vous trouverez ci-joint votre fiche de création de compte et nos conditions générales de vente, signées.</p><p>L'équipe LIDIS</p>",
        attachments: pj([fiche, att, cgv]) });
    }
    sh.appendRow([new Date(), email, f.raison || "", "'" + (f.siret || ""), f.ville || "", "À saisir dans l'ERP", dos.getUrl(), test ? "oui" : "", d.id]);
    return { ok: true, folder: dos.getUrl() };
  } finally { verrou.releaseLock(); }
}

function dossierRacine_() {
  if (DOSSIER_CLIENTS) return DriveApp.getFolderById(DOSSIER_CLIENTS);
  const p = PropertiesService.getScriptProperties(), id = p.getProperty("DOSSIER_CLIENTS");
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const dos = DriveApp.createFolder("Dossiers clients – app LIDIS");
  p.setProperty("DOSSIER_CLIENTS", dos.getId());
  return dos;
}

const h_ = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ligne_ = (l, v) => v ? `<tr><td style="padding:4px 10px 4px 0;color:#5d6584;width:42%;vertical-align:top">${h_(l)}</td><td style="padding:4px 0;font-weight:600">${h_(v)}</td></tr>` : "";
const bloc_ = (t, lignes) => `<h3 style="color:#28346f;font-size:15px;margin:18px 0 6px;border-bottom:2px solid #f3b509;padding-bottom:3px">${h_(t)}</h3><table style="border-collapse:collapse;font-size:13px;width:100%">${lignes.join("")}</table>`;
const adr_ = (a, cp, v) => [a, [cp, v].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const horaires_ = f => Object.keys(f.horaires || {}).filter(j => f.horaires[j]).map(j => j + " : " + f.horaires[j]).join(" · ") || "non renseignés";
const gpsLien_ = d => d.gps ? "https://www.google.com/maps/dir/?api=1&destination=" + d.gps.lat + "," + d.gps.lng : "";

function ficheHtml_(d, email, tz) {
  const f = d.f, date = Utilities.formatDate(new Date(d.validated || Date.now()), tz, "dd/MM/yyyy HH:mm");
  return `<html><body style="font-family:Arial,sans-serif;color:#1d2338;font-size:13px">
  <h1 style="color:#28346f;font-size:20px;margin:0">Fiche de création client LIDIS${d.test ? " (TEST)" : ""}</h1>
  <p style="color:#5d6584;margin:4px 0 0">Saisie le ${h_(date)} par ${h_(email)} sur l'app Espace commercial</p>
  ${bloc_("Client", [ligne_("Dénomination sociale", f.raison), ligne_("Enseigne", f.enseigne), ligne_("SIRET", f.siret), ligne_("SIREN", f.siren), ligne_("TVA intracommunautaire", f.tva),
    ligne_("Activité", f.activite), ligne_("Adresse du magasin", adr_(f.adresse, f.cp, f.ville)), ligne_("Propriétaire / responsable", f.responsable),
    ligne_("Téléphone fixe", f.telFixe), ligne_("Portable", f.telPort), ligne_("E-mail", f.email), ligne_("Adresse de facturation électronique", f.idFacture)])}
  ${bloc_("Adresses et règlement", [ligne_("Livraison", f.livIdem ? "Adresse du magasin" : adr_(f.livAdresse, f.livCp, f.livVille)),
    ligne_("Facturation", f.facIdem ? "Adresse du magasin" : adr_(f.facAdresse, f.facCp, f.facVille)), ligne_("Horaires d'ouverture", horaires_(f)),
    ligne_("Mode de règlement", f.mode), ligne_("Conditions", (d.reglement || []).join(" ; ") + (f.reglOk ? " — acceptées par le client" : "")),
    ligne_("Titulaire du compte", f.titulaire), ligne_("IBAN", f.iban), ligne_("BIC", f.bic)])}
  ${bloc_("E-mails", [ligne_("Alertes produits (qualité)", f.mailQualite), ligne_("SMS de crise", f.smsCrise), ligne_("Responsable crise", f.nomCrise),
    ligne_("Factures – exploitation", f.mailExploit), ligne_("Factures – comptabilité", f.mailCompta), ligne_("Catalogues et nouveautés", f.mailCata)])}
  ${bloc_("Signature", [ligne_("Signataire", (f.sigNom || "") + (f.qualite ? ", " + f.qualite : "")), ligne_("Date", date), ligne_("CGV acceptées", f.cgvOk ? "oui" + (d.cgv ? " (" + d.cgv.name + ")" : "") : "non")])}
  ${d.sig ? `<p style="margin-top:8px"><img src="${d.sig}" style="width:260px;border:1px solid #d9deee"></p>` : ""}
  </body></html>`;
}

function attestationHtml_(d, email, tz) {
  const f = d.f, date = Utilities.formatDate(new Date(d.validated || Date.now()), tz, "dd/MM/yyyy 'à' HH:mm");
  return `<html><body style="font-family:Arial,sans-serif;color:#1d2338;font-size:13px">
  <h1 style="color:#28346f;font-size:20px">Acceptation des conditions générales de vente${d.test ? " (TEST)" : ""}</h1>
  <p>Je soussigné(e) <b>${h_(f.sigNom)}</b>, ${h_(f.qualite || "")} de <b>${h_(f.raison)}</b> (SIRET ${h_(f.siret)}), déclare avoir pris connaissance des conditions générales de vente de LIDIS et les accepter sans réserve, ainsi que les conditions de règlement suivantes : ${h_((d.reglement || []).join(" ; "))}.</p>
  <p>Signé le ${h_(date)}, sur la tablette du représentant LIDIS ${h_(email)}${d.gps ? ` (position : ${d.gps.lat.toFixed(5)}, ${d.gps.lng.toFixed(5)})` : ""}.</p>
  ${d.cgv ? `<p style="color:#5d6584;font-size:11px">Document CGV présenté : ${h_(d.cgv.name)} — empreinte SHA-256 : ${h_(d.cgv.sha256 || "")}</p>` : ""}
  ${d.sig ? `<p><img src="${d.sig}" style="width:300px;border:1px solid #d9deee"></p>` : ""}
  </body></html>`;
}

function livraisonHtml_(d) {
  const f = d.f, ph = d.ph || {}, img = p => p && p.data && p.type !== "application/pdf" ? `<img src="${p.data}" style="width:300px;border-radius:8px;margin:0 8px 8px 0">` : "";
  const adresse = f.livIdem === false ? adr_(f.livAdresse, f.livCp, f.livVille) : adr_(f.adresse, f.cp, f.ville);
  return `<html><body style="font-family:Arial,sans-serif;color:#1d2338;font-size:14px">
  <h1 style="color:#28346f;font-size:20px;margin:0">Fiche livraison${d.test ? " (TEST)" : ""} : ${h_(f.raison)}</h1>
  <p style="font-size:16px;margin:6px 0 12px"><b>${h_(f.enseigne || "")}</b> ${h_(adresse)}</p>
  ${d.gps ? `<p><a href="${gpsLien_(d)}" style="display:inline-block;background:#28346f;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:bold">Ouvrir l'itinéraire jusqu'à l'entrée de livraison</a></p>` : ""}
  <div>${img(ph.devanture)}${img(ph.porte)}</div>
  ${bloc_("Livraison", [ligne_("Créneaux", (f.creneaux || []).join(", ")), ligne_("Horaires d'ouverture", horaires_(f)), ligne_("Jours sans livraison", (f.sansLiv || []).join(", ") || "aucun"),
    ligne_("Consignes", (f.consignes || []).join(", ")), ligne_("Commentaire", f.commentaire), ligne_("Réceptionne", [f.recepNom, f.recepTel].filter(Boolean).join(" – ")),
    ligne_("Téléphone du magasin", f.telFixe || f.telPort)])}
  </body></html>`;
}

function advMail_(d, email, url, test) {
  const f = d.f;
  return `<div style="font-family:Arial,sans-serif;color:#1d2338;font-size:14px">
  ${test ? '<p style="background:#d62828;color:#fff;padding:6px 10px;font-weight:bold">TEST : dossier envoyé depuis la version de test de l\'app, à ne pas saisir.</p>' : ""}
  <p>Nouveau client saisi par <b>${h_(email)}</b> : <b>${h_(f.raison)}</b>, ${h_(f.ville || "")}.</p>
  <p><a href="${h_(url)}">Ouvrir le dossier dans le Drive</a> · Une fois saisi dans l'ERP, passez la ligne à « Saisi » dans l'onglet « Dossiers clients » du Sheet <a href="${h_(SpreadsheetApp.getActiveSpreadsheet().getUrl())}">Suivi appli LIDIS</a>.</p>
  ${ficheHtml_(d, email, Session.getScriptTimeZone()).replace(/<\/?(html|body)[^>]*>/g, "")}
  <p style="color:#5d6584">Pièces jointes : fiche de création, acceptation des CGV signée, CGV, Kbis, RIB${d.ph && d.ph.autre ? ", autre pièce" : ""}.</p></div>`;
}
