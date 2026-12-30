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
  // drive: true = le lien vient de la description du PDF sur le Drive ; la ligne ne sert qu'à donner l'adresse courte tant que le lien est le même
  liensEnLigne: [
    { titre: "F8 Janvier 2027", court: "f8", lien: "https://www.calameo.com/read/006970252ab56d130c7a0?authid=kdaEseNz6SmW" },
    { titre: "Colis Janvier 2027", court: "colis", lien: "https://www.calameo.com/read/00697025243fd99e0dfe2?authid=2e4dtvJ6BtCJ" },
    { titre: "F8-NOEL 2026", court: "f8-noel", lien: "https://www.calameo.com/read/006970252d617b21a17da?authid=rFRtch2x1qEM", drive: true },
    { titre: "PAQUES 2027", court: "paques", lien: "https://www.calameo.com/read/00697025239faafb5ce24?authid=WklreXCPlGRt", drive: true },
    { titre: "Fèves 2027-sans prix", court: "feves-sans-prix", lien: "https://www.calameo.com/read/006970252aa1ac2495f84?authid=98KeulR0VZTT", drive: true },
    { titre: "Fèves 2027", court: "feves", lien: "https://www.calameo.com/read/0069702524dd4524496c0?authid=cLXftP78Fnk9", drive: true },
    { titre: "Mise en avant S1", court: "mise-en-avant-s1", lien: "https://www.calameo.com/read/006970252cac6bd01f8c3?authid=9aCmtWGvfhGP", drive: true },
    { titre: "Confiserie", court: "confiserie", lien: "https://www.calameo.com/read/006970252cab4e7a068f8", drive: true },
    { titre: "Boissons", court: "boissons", lien: "https://www.calameo.com/read/0069702523f1bb0897257", drive: true },
    { titre: "Biscuiterie", court: "biscuiterie", lien: "https://www.calameo.com/read/006970252ba92a2907505", drive: true },
    { titre: "Vins", court: "vins", lien: "https://www.calameo.com/read/006970252393aacc2d3bb", drive: true },
    { titre: "Pipier", court: "pipier", lien: "https://www.calameo.com/read/0069702528e791dc0fec0", drive: true },
    { titre: "DPH", court: "dph", lien: "https://www.calameo.com/read/00697025209c7c484e2a2", drive: true },
    { titre: "Emballage", court: "emballage", lien: "https://www.calameo.com/read/0069702520e5aaa414cb3", drive: true },
    { titre: "Pâtisserie Industrielle", court: "patisserie", lien: "https://www.calameo.com/read/0069702523a3446c008b0", drive: true },
    { titre: "PLV", court: "plv", lien: "https://www.calameo.com/read/006970252e1354092e01c", drive: true },
    { titre: "Epicerie", court: "epicerie", lien: "https://www.calameo.com/read/006970252e7cd376d82b3", drive: true },
    { titre: "Snacking salé", court: "snacking-sale", lien: "https://www.calameo.com/read/006970252b4d96a60062b", drive: true }
  ],
  syncEveryHours: 18,                  // proposer une mise à jour si la dernière date de plus de 18 h
  newDays: 7                           // badge « Nouveau » pendant 7 jours
};
