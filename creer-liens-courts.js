#!/usr/bin/env node
// Crée une page de redirection par adresse courte déclarée dans config.js (liensEnLigne, champ « court ») :
// court: "f8" → https://espacecommercial.lidis.fr/f8 ouvre le lien Calaméo.
// À relancer après chaque changement de liensEnLigne : node creer-liens-courts.js
const fs = require("fs"), path = require("path"), vm = require("vm");
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "config.js"), "utf8"), ctx);
const esc = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const vus = new Set();
for (const { titre, lien, court } of ctx.window.LIDIS_CONFIG.liensEnLigne || []) {
  if (!court) continue;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(court) || ["test", "fonts", "vendor"].includes(court) || vus.has(court)) throw new Error("Adresse courte refusée : " + court);
  if (!/^https:\/\//.test(lien)) throw new Error("Lien refusé : " + lien);
  vus.add(court);
  const dir = path.join(__dirname, court);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LIDIS : ${esc(titre)}</title>
<meta property="og:title" content="LIDIS : ${esc(titre)}"><meta property="og:description" content="Catalogue à consulter en ligne">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0;url=${esc(lien)}">
<style>body{font-family:sans-serif;text-align:center;padding:20vh 20px;color:#26326f}a{color:inherit}</style></head>
<body><p>Ouverture du catalogue…</p><p><a href="${esc(lien)}">Ouvrir ${esc(titre)}</a></p></body></html>
`);
  console.log(court, "→", lien);
}
