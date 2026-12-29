#!/usr/bin/env bash
# Veroeffentlicht einen Release als Auto-Update-Feed auf getleitra.de.
#
# Laedt die signierten Updater-Artefakte (Windows -setup.exe, macOS
# .app.tar.gz) + deren .sig aus dem privaten GitHub-Release, kopiert sie ins
# oeffentliche Web-Verzeichnis und schreibt das Tauri-Update-Manifest
# latest.json. Die laufende App prueft diesen Endpunkt und aktualisiert sich.
#
# Nutzung (auf dem VPS, gh authentifiziert):   bash scripts/publish-update.sh vX.Y.Z
set -euo pipefail

TAG="${1:?Nutzung: publish-update.sh vX.Y.Z}"
VER="${TAG#v}"
REPO="Leitra/leitra-funk-client"
WEB="/var/www/getleitra/funk/updates"
BASE="https://getleitra.de/funk/updates"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Lade Release $TAG ..."
gh release download "$TAG" --repo "$REPO" --dir "$TMP" --clobber \
  --pattern "*-setup.exe" --pattern "*-setup.exe.sig" \
  --pattern "*.app.tar.gz" --pattern "*.app.tar.gz.sig"

WIN_EXE="$(ls "$TMP"/*-setup.exe 2>/dev/null | head -1 || true)"
WIN_SIG="$(ls "$TMP"/*-setup.exe.sig 2>/dev/null | head -1 || true)"
MAC_TGZ="$(ls "$TMP"/*.app.tar.gz 2>/dev/null | head -1 || true)"
MAC_SIG="$(ls "$TMP"/*.app.tar.gz.sig 2>/dev/null | head -1 || true)"

mkdir -p "$WEB"
PLATFORMS=""
add_platform() { # key url sigfile
  local sig; sig="$(tr -d '\n\r' < "$3")"
  PLATFORMS="${PLATFORMS}\"$1\":{\"signature\":\"$sig\",\"url\":\"$2\"},"
}

if [ -n "$WIN_EXE" ] && [ -n "$WIN_SIG" ]; then
  DEST="Leitra.Funk_${VER}_x64-setup.exe"
  cp "$WIN_EXE" "$WEB/$DEST"
  add_platform "windows-x86_64" "$BASE/$DEST" "$WIN_SIG"
  echo "  + Windows: $DEST"
fi
if [ -n "$MAC_TGZ" ] && [ -n "$MAC_SIG" ]; then
  DEST="Leitra.Funk_${VER}_universal.app.tar.gz"
  cp "$MAC_TGZ" "$WEB/$DEST"
  add_platform "darwin-x86_64" "$BASE/$DEST" "$MAC_SIG"
  add_platform "darwin-aarch64" "$BASE/$DEST" "$MAC_SIG"
  echo "  + macOS (universal): $DEST"
fi

if [ -z "$PLATFORMS" ]; then
  echo "FEHLER: keine Updater-Artefakte gefunden (sind sie am Release?)." >&2
  exit 1
fi

PLATFORMS="${PLATFORMS%,}"
PUBDATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$WEB/latest.json" <<EOF
{
  "version": "$VER",
  "notes": "Automatisches Update auf Version $VER.",
  "pub_date": "$PUBDATE",
  "platforms": { $PLATFORMS }
}
EOF

chown -R www-data:www-data /var/www/getleitra/funk
echo "latest.json geschrieben nach $WEB:"
cat "$WEB/latest.json"
