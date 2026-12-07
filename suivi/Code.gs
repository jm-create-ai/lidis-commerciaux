/**
 * Suivi d'utilisation de l'appli LIDIS Espace commercial.
 * À coller dans le Google Sheet « Suivi appli LIDIS » : Extensions > Apps Script.
 * Reçoit les actions envoyées par les tablettes et les ajoute à l'onglet « Journal ».
 * L'identité est vérifiée auprès de Google avec le jeton de la session : seul un compte @lidis.fr est accepté.
 */
const DOMAINE = "lidis.fr";
const CONSERVATION_MOIS = 12; // les lignes plus anciennes sont effacées par purger()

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
    try { rafraichirSiBesoin_(); } catch (e2) {}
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
 * aucune dépendance à la langue du fichier. Lancé à chaque envoi (au plus toutes les 10 min)
 * et, si vous le souhaitez, par un déclencheur horaire.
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
  PropertiesService.getScriptProperties().setProperty("derniereSynthese", String(Date.now()));
}

function rafraichirSiBesoin_() {
  const der = Number(PropertiesService.getScriptProperties().getProperty("derniereSynthese") || 0);
  if (Date.now() - der > 10 * 60000) rafraichir();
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
