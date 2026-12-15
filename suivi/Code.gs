/**
 * Suivi d'utilisation de l'app LIDIS Espace commercial.
 * À coller dans le Google Sheet « Suivi appli LIDIS » : Extensions > Apps Script.
 * Reçoit les actions envoyées par les tablettes et les ajoute à l'onglet « Journal ».
 * L'identité est vérifiée auprès de Google avec le jeton de la session : seul un compte @lidis.fr est accepté.
 */
const DOMAINE = "lidis.fr";
const CONSERVATION_MOIS = 12; // les lignes plus anciennes sont effacées par purger()
// Destinataires du récapitulatif du lundi (séparés par des virgules). Ajoutez l'adresse de Julien.
const DESTINATAIRES = "jmherve@lidis.fr,tberbinau@lidis.fr,jpeyrefiche@lidis.fr";
// Groupe Google des commerciaux : sert à repérer qui n'a pas lu une nouveauté (ou ne s'est jamais connecté).
const GROUPE = "commerciaux@lidis.fr";
// Drive partagé « Catalogue en cours » : sert à lister les documents disponibles (tops, flops, nouveautés).
const DRIVE_CATALOGUES = "0AEfFJMap70CUUk9PVA";
const NOUVEAU_JOURS = 30;
// Dossier « Appli LIDIS – Administration » : sa liste est fournie à l'app quand le Drive ne la donne pas aux commerciaux.
const DOSSIER_ADMIN = "1RTOgdaWhUQoVQt9mmb6Cu4NmuwPaB-T1";
// Google Sheet des messages et de la bannière (lu pour les tablettes qui n'y ont pas accès directement).
const SHEET_MESSAGES = "14MDMKWNH27y0KEAcOEbE1cp_DRebNoLzUeiDJAVkBFs"; // un document est une « nouveauté » pendant 30 jours après sa mise en ligne

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const email = identifier_(body.token);
    if (!email || !email.toLowerCase().endsWith("@" + DOMAINE)) return reponse_({ ok: false, error: "auth" });
    if (body.action === "admin") return reponse_({ ok: true, files: listeAdmin_() });
    if (body.action === "fichier") return reponse_(fichierAdmin_(String(body.id || "")));
    if (body.action === "messages") return reponse_({ ok: true, csv: messagesCsv_() });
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
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues() : [];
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
  try { const u = GroupsApp.getGroupByEmail(GROUPE).getUsers().map(x => x.getEmail().toLowerCase()); if (u.length) return u.sort(); } catch (e) {}
  return vus.slice().sort();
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
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues() : [];
  const docs = documents_(), vus = [...new Set(data.map(r => String(r[1]).toLowerCase()).filter(Boolean))];
  const coms = commerciaux_(vus);
  ongletLectures_(docs, lectures_(data, docs), coms);
}

/**
 * Récapitulatif envoyé chaque lundi matin : chiffres de la semaine, alertes, activité par commercial,
 * tops et flops, nouveautés avec leurs premières lectures, pages partagées.
 */
function recapHebdo() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone();
  const j = preparer();
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues() : [];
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

  // Mise en forme
  const f = d => d ? Utilities.formatDate(d, tz, "dd/MM 'à' HH:mm") : "jamais";
  const fj = d => d ? Utilities.formatDate(d, tz, "dd/MM") : "";
  const esc = v => String(v).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const td = "padding:6px 10px;border-bottom:1px solid #e3e6f2;vertical-align:top;";
  const th = "padding:8px 10px;background:#28346f;color:#fff;text-align:left;";
  const table = (head, rows, vide) => rows.length ? `<table style="border-collapse:collapse;width:100%;font-size:14px;margin:6px 0 18px"><tr>${head.map(h => `<th style="${th}">${h}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(v => `<td style="${td}">${v}</td>`).join("")}</tr>`).join("")}</table>` : `<p style="color:#5d6584;font-size:14px">${vide || "Rien cette semaine."}</p>`;
  const h2 = (t, sous) => `<h2 style="color:#28346f;font-size:17px;margin:24px 0 2px">${t}</h2>${sous ? `<p style="color:#5d6584;font-size:13px;margin:0 0 4px">${sous}</p>` : ""}`;
  const noms = coms.concat(Object.keys(com).filter(c => !coms.includes(c))).sort((a, b) => ((com[b] || {}).ouv || 0) - ((com[a] || {}).ouv || 0) || a.localeCompare(b));
  const actifs = coms.filter(c => com[c] && com[c].ouv > 0);

  let alertes = "";
  const jamais = coms.filter(c => !com[c]);
  if (jamais.length) alertes += `<li><b>Jamais connecté à l'app :</b> ${jamais.map(c => esc(nom_(c))).join(", ")}</li>`;
  const inactifs = coms.filter(c => com[c] && com[c].ouv === 0);
  if (inactifs.length) alertes += `<li><b>Aucune ouverture de l'app cette semaine :</b> ${inactifs.map(c => esc(nom_(c))).join(", ")}</li>`;
  const nl = Object.keys(nonLu).filter(c => com[c]);
  if (nl.length) alertes += `<li><b>Nouveautés pas encore consultées :</b><ul>${nl.map(c => `<li>${esc(nom_(c))} : ${nonLu[c].map(esc).join(", ")}</li>`).join("")}</ul></li>`;
  const retard = coms.filter(c => com[c] && (!com[c].maj || com[c].maj < d3));
  if (retard.length) alertes += `<li><b>Pas de mise à jour depuis plus de 3 jours :</b> ${retard.map(c => esc(nom_(c)) + " (" + f(com[c].maj) + ")").join(", ")}</li>`;
  const errNoms = Object.keys(erreurs);
  if (errNoms.length) alertes += `<li><b>Erreurs signalées par l'app :</b><ul>${errNoms.map(c => `<li>${esc(nom_(c))} : ${erreurs[c].n} erreur(s), dernière « ${esc(erreurs[c].last)} »</li>`).join("")}</ul></li>`;
  if (driveErr) alertes += `<li><b>Liste des documents indisponible</b> (tops, flops et nouveautés incomplets) : ${esc(driveErr)}</li>`;

  const nbNouvLus = c => nouv.filter(d => (prem[d.titre] || {})[c]).length;
  const lignesNouv = nouv.map(d => {
    const m = prem[d.titre] || {}, ds = coms.map(c => m[c]).filter(Boolean).sort((a, b) => a - b);
    const premier = ds.length ? Object.keys(m).find(c => +m[c] === +ds[0]) : "";
    const delais = ds.map(x => (x - d.enLigne) / 864e5), med = delais.length ? delais[Math.floor((delais.length - 1) / 2)] : null;
    return [esc(d.titre) + `<br><span style="color:#5d6584;font-size:12px">${esc(d.rub)}</span>`, fj(d.enLigne), `<b>${ds.length}</b> / ${N}`,
      ds.length ? `${f(ds[0])}<br><span style="color:#5d6584;font-size:12px">${esc(nom_(premier))}</span>` : `<span style="color:#b3261e">pas encore lu</span>`,
      med == null ? "" : med < 1 ? "moins d'1 jour" : Math.round(med) + " j"];
  });

  const html = `<div style="font-family:Arial,sans-serif;color:#1d2338;max-width:720px">
    <div style="background:#28346f;color:#fff;padding:16px 20px;border-bottom:4px solid #f3b509;border-radius:8px 8px 0 0">
      <div style="font-size:20px;font-weight:bold">App LIDIS · récapitulatif de la semaine</div>
      <div style="opacity:.85;font-size:14px">Du ${Utilities.formatDate(d7, tz, "dd/MM")} au ${Utilities.formatDate(now, tz, "dd/MM/yyyy")}</div></div>
    <p style="font-size:15px;line-height:1.5"><b>${actifs.length}</b> commercial(aux) actif(s) sur ${N} ·
      <b>${Object.values(com).reduce((s, x) => s + x.doc, 0)}</b> documents consultés ·
      <b>${Object.values(com).reduce((s, x) => s + x.part, 0)}</b> partages aux clients ·
      <b>${nouv.length}</b> nouveauté(s) en ligne depuis 30 jours.</p>
    ${alertes ? h2("À surveiller") + `<ul style="font-size:14px;line-height:1.5">${alertes}</ul>` : ""}
    ${h2("Par commercial")}${table(["Commercial", "Ouvertures", "Documents", "Partages", "Nouveautés lues", "Dernière mise à jour"],
      noms.map(c => { const x = com[c] || { ouv: 0, doc: 0, part: 0 }; return [esc(nom_(c)), x.ouv, x.doc, x.part, nouv.length ? nbNouvLus(c) + " / " + nouv.length : "–", f(x.maj)]; }))}
    ${h2("Tops de la semaine", "Les 10 documents les plus consultés")}${table(["Document", "Consultations", "Commerciaux"], top.map(k => [esc(k), vues[k], lecteurs[k].size + " / " + N]))}
    ${h2("Flops", "Documents en ligne depuis plus d'une semaine, ouverts par moins de la moitié des commerciaux sur 30 jours (hors fiches techniques)")}${table(["Document", "Rubrique", "En ligne depuis", "Commerciaux (30 j)"], flop.map(x => [esc(x.d.titre), esc(x.d.rub), fj(x.d.enLigne), x.n ? x.n + " / " + N : `<span style="color:#b3261e">aucun</span>`]), driveErr ? "Liste des documents indisponible." : "Aucun flop : chaque document a été ouvert par au moins la moitié des commerciaux.")}
    ${h2("Nouveautés et premières lectures", "Documents mis en ligne depuis 30 jours : qui les a lus, et en combien de temps")}${table(["Document", "En ligne le", "Lu par", "Première lecture", "Délai médian"], lignesNouv, "Aucune nouveauté depuis 30 jours.")}
    ${h2("Pages partagées aux clients")}${table(["Document", "Partages"], topP.map(k => [esc(k), partages[k]]))}
    <p style="font-size:12px;color:#5d6584">Détail : <a href="${ss.getUrl()}">Sheet Suivi appli LIDIS</a>, onglets Synthèse, Lectures (date de première lecture de chaque document par commercial) et Journal.</p></div>`;
  MailApp.sendEmail({ to: DESTINATAIRES, subject: "App LIDIS · récap semaine du " + Utilities.formatDate(d7, tz, "dd/MM"), htmlBody: html });
}

/** À lancer une fois : programme le récap chaque lundi à 7 h et la purge le 1er de chaque mois. */
function installer() {
  for (const t of ScriptApp.getProjectTriggers()) if (["recapHebdo", "purger"].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger("recapHebdo").timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create();
  ScriptApp.newTrigger("purger").timeBased().onMonthDay(1).atHour(3).create();
}
