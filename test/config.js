// Réglages de l'appli LIDIS Commerce.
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
  // Liens en ligne (Calaméo) des catalogues lourds : titre = nom du PDF (ou son début), lien = adresse,
  // court = adresse courte montrée au client (https://espacecommercial.lidis.fr/f8). Après un changement : node creer-liens-courts.js
  liensEnLigne: [
    { titre: "F8 Janvier 2027", court: "f8", lien: "https://www.calameo.com/read/006970252ab56d130c7a0?authid=kdaEseNz6SmW" },
    { titre: "Colis Janvier 2027", court: "colis", lien: "https://www.calameo.com/read/00697025243fd99e0dfe2?authid=2e4dtvJ6BtCJ" }
  ],
  syncEveryHours: 18,                  // proposer une mise à jour si la dernière date de plus de 18 h
  newDays: 7                           // badge « Nouveau » pendant 7 jours
};
