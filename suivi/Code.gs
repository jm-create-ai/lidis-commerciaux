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
  if (!ss.getSheetByName("Synthèse")) {
    const s = ss.insertSheet("Synthèse", 0);
    // Date de début au format attendu par QUERY (aaaa-mm-jj), sans TEXT() dont les codes dépendent de la langue du fichier
    const d = "(TODAY()-30)";
    const depuis = "\"&YEAR(" + d + ")&\"-\"&RIGHT(\"0\"&MONTH(" + d + "),2)&\"-\"&RIGHT(\"0\"&DAY(" + d + "),2)&\"";
    s.getRange("A1").setValue("Activité des 30 derniers jours (mise à jour automatique)").setFontWeight("bold").setFontSize(13);
    s.getRange("A3").setFormula("=QUERY(Journal!A:F,\"select B, max(A), count(A) where C = 'ouverture' and A >= date '" + depuis + "' group by B order by max(A) desc label B 'Commercial', max(A) 'Dernière ouverture', count(A) 'Ouvertures'\",1)");
    s.getRange("E3").setFormula("=QUERY(Journal!A:F,\"select B, count(A) where C = 'document' and A >= date '" + depuis + "' group by B order by count(A) desc label B 'Commercial', count(A) 'Documents consultés'\",1)");
    s.getRange("H3").setFormula("=QUERY(Journal!A:F,\"select D, E, count(A) where C = 'document' and A >= date '" + depuis + "' group by D, E order by count(A) desc limit 25 label D 'Document', E 'Rubrique', count(A) 'Consultations'\",1)");
    s.getRange("L3").setFormula("=QUERY(Journal!A:F,\"select B, max(A) where C = 'mise à jour' group by B order by max(A) asc label B 'Commercial', max(A) 'Dernière mise à jour'\",1)");
    s.getRange("B:B").setNumberFormat("dd/mm/yyyy hh:mm");
    s.getRange("M:M").setNumberFormat("dd/mm/yyyy hh:mm");
    s.setFrozenRows(3);
  }
  const vide = ss.getSheetByName("Feuille 1") || ss.getSheetByName("Sheet1");
  if (vide && vide.getLastRow() <= 1 && ss.getSheets().length > 2) ss.deleteSheet(vide);
  return j;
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
