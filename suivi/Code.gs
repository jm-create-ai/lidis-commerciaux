/**
 * Suivi d'utilisation de l'app LIDIS Espace commercial.
 * À coller dans le Google Sheet « Suivi appli LIDIS » : Extensions > Apps Script.
 * Reçoit les actions envoyées par les tablettes et les ajoute à l'onglet « Journal ».
 * L'identité est vérifiée auprès de Google avec le jeton de la session : seul un compte @lidis.fr est accepté.
 */
const DOMAINE = "lidis.fr";
const CONSERVATION_MOIS = 12; // les lignes plus anciennes sont effacées par purger()
// Destinataires du récapitulatif du lundi (séparés par des virgules). Ajoutez l'adresse de Julien.
const DESTINATAIRES = "jmherve@lidis.fr";

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const email = identifier_(body.token);
    if (!email || !email.toLowerCase().endsWith("@" + DOMAINE)) return reponse_({ ok: false, error: "auth" });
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

/**
 * Récapitulatif envoyé chaque lundi matin : activité de la semaine écoulée par commercial,
 * documents les plus consultés, pages partagées, et alertes (tablette pas à jour, commercial inactif).
 */
function recapHebdo() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone();
  const j = preparer();
  const data = j.getLastRow() > 1 ? j.getRange(2, 1, j.getLastRow() - 1, 6).getValues() : [];
  const now = new Date(), d7 = new Date(now - 7 * 864e5), d60 = new Date(now - 60 * 864e5), d3 = new Date(now - 3 * 864e5);
  const com = {}, docs = {}, partages = {}, erreurs = {};
  for (const [date, c, evt, doc, rub] of data) {
    if (!(date instanceof Date) || !c || date < d60) continue;
    const x = com[c] || (com[c] = { ouv: 0, doc: 0, part: 0, maj: null, vu: null });
    if (evt === "mise à jour" && (!x.maj || date > x.maj)) x.maj = date;
    if (!x.vu || date > x.vu) x.vu = date;
    if (date < d7) continue;
    if (evt === "ouverture") x.ouv++;
    if (evt === "document") { x.doc++; const k = doc + " (" + rub + ")"; docs[k] = (docs[k] || 0) + 1; }
    if (evt === "partage") { x.part++; partages[doc] = (partages[doc] || 0) + 1; }
    if (evt === "erreur") { const e = erreurs[c] || (erreurs[c] = { n: 0, last: "" }); e.n++; e.last = doc; }
  }
  const f = d => d ? Utilities.formatDate(d, tz, "dd/MM 'à' HH:mm") : "jamais";
  const noms = Object.keys(com).sort((a, b) => com[b].ouv - com[a].ouv || a.localeCompare(b));
  const actifs = noms.filter(n => com[n].ouv > 0);
  const inactifs = noms.filter(n => com[n].ouv === 0);
  const retard = noms.filter(n => !com[n].maj || com[n].maj < d3);
  const top = Object.keys(docs).sort((a, b) => docs[b] - docs[a]).slice(0, 10);
  const topP = Object.keys(partages).sort((a, b) => partages[b] - partages[a]).slice(0, 10);
  const td = "padding:6px 10px;border-bottom:1px solid #e3e6f2;";
  const th = "padding:8px 10px;background:#28346f;color:#fff;text-align:left;";
  const table = (head, rows) => rows.length ? `<table style="border-collapse:collapse;width:100%;font-size:14px;margin:6px 0 18px"><tr>${head.map(h => `<th style="${th}">${h}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(v => `<td style="${td}">${v}</td>`).join("")}</tr>`).join("")}</table>` : `<p style="color:#5d6584">Rien cette semaine.</p>`;
  const esc = v => String(v).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const h2 = t => `<h2 style="color:#28346f;font-size:17px;margin:22px 0 4px">${t}</h2>`;
  let alertes = "";
  if (retard.length) alertes += `<li><b>Pas de mise à jour depuis plus de 3 jours :</b> ${retard.map(n => esc(n) + " (" + f(com[n].maj) + ")").join(", ")}</li>`;
  const errNoms = Object.keys(erreurs);
  if (errNoms.length) alertes += `<li><b>Erreurs signalées par l'app :</b><ul>${errNoms.map(n => `<li>${esc(n)} : ${erreurs[n].n} erreur(s), dernière « ${esc(erreurs[n].last)} »</li>`).join("")}</ul></li>`;
  if (inactifs.length) alertes += `<li><b>Aucune ouverture de l'app cette semaine :</b> ${inactifs.map(esc).join(", ")}</li>`;
  const html = `<div style="font-family:Arial,sans-serif;color:#1d2338;max-width:680px">
    <div style="background:#28346f;color:#fff;padding:16px 20px;border-bottom:4px solid #f3b509;border-radius:8px 8px 0 0">
      <div style="font-size:20px;font-weight:bold">App LIDIS · récapitulatif de la semaine</div>
      <div style="opacity:.85;font-size:14px">Du ${Utilities.formatDate(d7, tz, "dd/MM")} au ${Utilities.formatDate(now, tz, "dd/MM/yyyy")}</div></div>
    <p style="font-size:15px"><b>${actifs.length}</b> commercial(aux) actif(s) sur ${noms.length} suivi(s) ·
      <b>${actifs.reduce((s, n) => s + com[n].doc, 0)}</b> documents consultés · <b>${actifs.reduce((s, n) => s + com[n].part, 0)}</b> pages partagées.</p>
    ${alertes ? h2("À surveiller") + `<ul style="font-size:14px;line-height:1.5">${alertes}</ul>` : ""}
    ${h2("Par commercial")}${table(["Commercial", "Ouvertures", "Documents", "Partages", "Dernière mise à jour"], noms.map(n => [esc(n), com[n].ouv, com[n].doc, com[n].part, f(com[n].maj)]))}
    ${h2("Documents les plus consultés")}${table(["Document", "Consultations"], top.map(k => [esc(k), docs[k]]))}
    ${h2("Pages partagées aux clients")}${table(["Page", "Partages"], topP.map(k => [esc(k), partages[k]]))}
    <p style="font-size:12px;color:#5d6584">Détail complet : <a href="${ss.getUrl()}">Sheet Suivi appli LIDIS</a>.</p></div>`;
  MailApp.sendEmail({ to: DESTINATAIRES, subject: "App LIDIS · récap semaine du " + Utilities.formatDate(d7, tz, "dd/MM"), htmlBody: html });
}

/** À lancer une fois : programme le récap chaque lundi à 7 h et la purge le 1er de chaque mois. */
function installer() {
  for (const t of ScriptApp.getProjectTriggers()) if (["recapHebdo", "purger"].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger("recapHebdo").timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create();
  ScriptApp.newTrigger("purger").timeBased().onMonthDay(1).atHour(3).create();
}
