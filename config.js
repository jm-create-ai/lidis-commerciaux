// Réglages de l'appli LIDIS Commerciaux.
// clientId : l'ID client OAuth créé dans console.cloud.google.com (type Application Web).
window.LIDIS_CONFIG = {
  clientId: "1035729627055-a5qap3oadbfc3i2ulgtjrt4ngakvo9rd.apps.googleusercontent.com",
  driveId: "0AEfFJMap70CUUk9PVA",      // Drive partagé « Catalogue en cours »
  // Dossier « Appli LIDIS – Administration » (hors du Drive des commerciaux) :
  // contient le Google Sheet du pop-up et de la bannière, et les visuels de bannière.
  adminFolderId: "1RTOgdaWhUQoVQt9mmb6Cu4NmuwPaB-T1",
  sheetName: "Appli – Messages",
  sheetId: "14MDMKWNH27y0KEAcOEbE1cp_DRebNoLzUeiDJAVkBFs", // le Google Sheet lui-même (lu directement par son identifiant)
  domain: "lidis.fr",
  invites: ["o.berbinau@gmail.com"],   // adresses hors lidis.fr autorisées à se connecter (hors statistiques et récap)
  trackUrl: "https://script.google.com/macros/s/AKfycbxPsqbGQIj9IPODm4Cn6LgwWC-Pw78pNDxpOxTKp8r5wVdwpWpK4CzYD_obg5es3umVYA/exec",                        // adresse du script Google « Suivi appli » (vide = pas de suivi)
  syncEveryHours: 18,                  // proposer une mise à jour si la dernière date de plus de 18 h
  newDays: 7                           // badge « Nouveau » pendant 7 jours
};
