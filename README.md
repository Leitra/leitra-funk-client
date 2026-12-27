# Leitra Funk – Desktop-Client

Schlanker, ressourcensparender Desktop-Client (Tauri v2, Rust) für den
**Fraktionsfunk der Leitra-Leitstelle**. Der Client spricht **dasselbe Backend**
wie das Web-Dashboard – dieselbe Live-Verbindung (`/funk-ws`) und derselbe
WebRTC-Mesh für die Audioübertragung. Es wird **keine Logik doppelt** gebaut und
am bestehenden Web-Dashboard **nichts verändert**.

Der eigentliche Mehrwert gegenüber dem Browser: ein **globaler Push-to-Talk-
Hotkey**, der auch funktioniert, wenn das Fenster **nicht im Fokus** ist – also
auch **während man im Spiel** ist.

## Architektur

| Teil | Technik | Aufgabe |
|------|---------|---------|
| WebView (`ui/`) | HTML/CSS/Vanilla-JS | Funk-UI, WebSocket-Signaling, WebRTC-Mesh, Audio |
| Rust-Backend (`src-tauri/`) | Tauri v2 + `global-shortcut` | Globaler PTT-Hotkey, Fenster, nativer Shell |

Die WebView übernimmt WebRTC/`getUserMedia` (identisch zum Dashboard). Der
globale Hotkey wird in Rust registriert und als Event (`ptt-down`/`ptt-up`) an
die WebView gemeldet, die dann sendet bzw. aufhört.

## Einwählen (Token)

Das Dashboard holt sein Funk-Token über eine interne Server-Action (an die
Discord-Session gebunden). Da am Dashboard **nichts** geändert wird, gibt der
Desktop-Client das Token manuell ein. Als VPS-Admin erzeugst du ein Token mit
dem beiliegenden Skript **auf dem Server** (es braucht das Backend-Geheimnis):

```bash
# auf dem VPS, im Verzeichnis des Web-Projekts (für AUTH_SECRET):
AUTH_SECRET="$(grep -E '^AUTH_SECRET=' /home/Leitra/deploy/.env.production | cut -d= -f2- | tr -d '"')" \
  node scripts/mint-token.mjs --team <TEAM_ID> --channel haupt --name "Dein Name" --ttl 3600
```

Kanäle: `haupt`, `einsatz-1`, `einsatz-2`, `fuehrung`.
Das ausgegebene Token in den Client einfügen, Server z. B.
`wss://beta-leitra.duckdns.org`, dann **Einwählen**.

> Token sind standardmäßig 1 Stunde gültig. Für echten Mehrbenutzer-Betrieb
> wäre der saubere nächste Schritt ein kleiner Token-Endpunkt im Backend
> (Login im Client) – das würde aber das Web-Projekt erweitern und ist hier
> bewusst außen vor.

## Entwicklung

Voraussetzungen: Rust (stable) + Tauri-CLI. Unter Linux zusätzlich die
WebKitGTK-Dev-Pakete.

```bash
# Tauri-CLI
cargo install tauri-cli --version "^2.0" --locked

# Linux-Dev-Abhängigkeiten (Debian/Ubuntu)
sudo apt-get install -y libwebkit2gtk-4.1-dev librsvg2-dev libxdo-dev \
  libayatana-appindicator3-dev build-essential libssl-dev pkg-config

# Starten (Dev)
cargo tauri dev

# Lokaler Build
cargo tauri build
```

Es gibt **kein** npm/Node-Frontend-Build – `ui/` sind statische Dateien.

## Windows-.exe bauen

Die Windows-`.exe` entsteht automatisch per GitHub Actions auf einem
**Windows-Runner** (siehe `.github/workflows/release.yml`):

- **Bei jedem Lauf** liegt die App als Build-Artefakt (`leitra-funk-windows`)
  auf der Actions-Run-Seite – Download nur eingeloggt (privates Repo).
- **Bei einem Versions-Tag** (`vX.Y.Z`) wird zusätzlich ein **Release** erstellt
  und die `.exe` (inkl. NSIS-Installer `*-setup.exe`) als Asset angehängt.

Release auslösen:

```bash
git tag v0.1.0
git push origin v0.1.0
```

## Windows-.exe herunterladen (eingeloggt)

Repo und Releases sind **privat** – Download nur als berechtigter, eingeloggter
GitHub-Nutzer:

- **Browser:** Repo → „Releases" → gewünschte Version → Asset `*-setup.exe`
  bzw. `leitra-funk.exe`.
- **CLI:**
  ```bash
  gh release download v0.1.0 --repo Leitra/leitra-funk-client --pattern "*.exe"
  ```
- **Ohne Release (letzter Build):** Repo → „Actions" → letzter Lauf → Artefakt
  `leitra-funk-windows`.

Der NSIS-`*-setup.exe` installiert die App; `leitra-funk.exe` ist die portable
Variante.

## Hinweise / Grenzen

- **Mikrofon-Freigabe:** In der Windows-WebView (WebView2) muss der Mikrofon-
  zugriff ggf. einmal erlaubt werden. Auf echter Windows-Hardware prüfen.
- **TURN:** Es werden öffentliche STUN-Server genutzt. Bei strengen NATs kann
  für zuverlässige Verbindungen ein TURN-Server nötig sein.
- **Privat:** Repo, Releases und Builds bleiben privat; kein öffentlicher Zugriff.
