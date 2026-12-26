# LIDIS Commerce

Appli tablette (PWA) : catalogues, books, offres et fiches techniques du Drive partagé « Catalogue en cours », téléchargés dans la tablette et consultables sans réseau.

- Réglages : `config.js` (ID client Google, Drive, nom du Google Sheet).
- Contenu : Lorène et Julien déposent et suppriment les fichiers dans le Drive. Le pop-up et la bannière se règlent dans le Google Sheet « Appli – Messages » (colonnes `type | titre | texte | lien | jusqu_au`, type = `message`, `lidis` ou `fournisseur`).
- Adresse : https://espacecommercial.lidis.fr
- Installation : ouvrir l'adresse dans Chrome sur la tablette, menu ⋮ > Ajouter à l'écran d'accueil, puis se connecter avec le compte @lidis.fr en Wi-Fi.

## Version de test

- Adresse : https://espacecommercial.lidis.fr/test/ (bandeau rouge « VERSION DE TEST » en bas de l'écran).
- Même code que la vraie app, mais ses données (documents, réglages, connexion) sont rangées à part et elle n'envoie rien au suivi d'utilisation.
- Toute modification se fait d'abord dans le dossier `test/`. Une fois validée sur la tablette de test, `./publier-test-en-prod.sh` la recopie dans la vraie app.
- Numéro de version : changer `APPV` (app.js) et `VERSION` (sw.js) dans les deux copies.

## Adresses courtes des catalogues

`https://espacecommercial.lidis.fr/f8` ouvre le catalogue en ligne. Elles se déclarent dans `config.js` et `test/config.js` (`liensEnLigne`, champ `court`), puis `node creer-liens-courts.js` crée les pages.

## Script de suivi (Apps Script)

Le code du script de suivi n'est plus publié dans ce dépôt public (il est collé à la main dans le Sheet de suivi, Extensions › Apps Script). La copie de référence est gardée hors du dépôt.
