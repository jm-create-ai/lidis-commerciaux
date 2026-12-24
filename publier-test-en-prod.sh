#!/bin/sh
# Recopie la version de test (dossier test/) dans la vraie app, une fois qu'elle a été validée.
# Le manifeste de test (nom « LIDIS TEST ») n'est pas recopié.
set -e
cd "$(dirname "$0")"
for f in app.js config.js index.html compte.html sw.js *.png *.jpg *.svg; do cp "test/$f" "$f"; done
cp -r test/fonts test/vendor .
echo "Copie faite : vérifiez avec « git diff » puis publiez (commit + push sur main)."
