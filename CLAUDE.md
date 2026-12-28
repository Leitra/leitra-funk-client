# CLAUDE.md – Leitra Funk Desktop-Client

Kontext für künftige Sessions. Dieses Projekt ist der **eigenständige Desktop-
Client** für den Fraktionsfunk der Leitra-Leitstelle. Es ist **getrennt** vom
Web-Projekt (`/home/Leitra`) und spricht nur dessen bestehendes Backend an.

> **Wichtig:** Am Web-Dashboard (`/home/Leitra`) wird für diesen Client **nichts**
> geändert. Der Client konsumiert ausschließlich die vorhandene API/Live-
> Verbindung. Commits/PRs **ohne** „Claude"-Attribution (stehende Nutzer-Vorgabe).

## Wo / Repo

- **Lokaler Pfad (VPS):** `/root/leitra-funk-client`
- **Repo (privat, Orga Leitra):** https://github.com/Leitra/leitra-funk-client
- **Git-Identität hier:** `finnconradtc` / `finnconradtc@users.noreply.github.com`
- Repo, Releases und CI-Artefakte sind **privat** (Download nur eingeloggt).

## Stack

- **Tauri v2** (Rust-Backend) + **Vanilla HTML/CSS/JS**-Frontend in `ui/`.
  **Kein** npm/Bundler – `ui/` sind statische Dateien (`frontendDist: "../ui"`,
  `withGlobalTauri: true`).
- Rust-Deps: `tauri` (Feature `devtools`), `tauri-plugin-global-shortcut`.
- Release-Profil schlank: `opt-level="s"`, `lto`, `strip`, `panic="abort"`.
- Rust auf dem VPS via rustup (`~/.cargo`). Linux-Build-Deps installiert:
  `libwebkit2gtk-4.1-dev librsvg2-dev libxdo-dev libayatana-appindicator3-dev
  build-essential libssl-dev pkg-config`.

## Architektur (bewusst: keine doppelte Logik)

- **WebView (`ui/main.js`)** macht alles Funk-Relevante **wie das Dashboard**:
  - WebSocket-Signaling: `wss://<server>/funk-ws?token=<token>`
  - WebRTC-**Mesh** (Audio P2P), PTT schaltet `localTrack.enabled`.
  - Protokoll identisch: Server→Client `welcome{selfId,peers}`,
    `peer-join{peer}`, `peer-leave{id}`, `talking{id,on}`, `signal{from,data}`;
    Client→Server `signal{to,data}`, `talking{on}`, `ping`.
  - Offerer-Regel: wer die **größere** Peer-ID hat, sendet das Offer.
  - ICE: öffentliche STUN-Server (Google) fest verdrahtet.
- **Rust (`src-tauri/src/main.rs`)** liefert den eigentlichen Mehrwert:
  **globaler PTT-Hotkey** (`tauri-plugin-global-shortcut`), wirkt auch wenn das
  Fenster nicht im Fokus ist (Ingame). Handler emittiert Events `ptt-down` /
  `ptt-up` an die WebView. Commands: `set_ptt_shortcut(accelerator)`,
  `clear_ptt_shortcut()`. Default-Taste **F8**, Modi „Halten"/„Umschalten".
- **Windows/WebView2:** Mikrofon wird per
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--use-fake-ui-for-media-stream …`
  automatisch gewährt (WebView2 hat keinen eigenen Mic-Dialog).

## Einwählen / Token

Der Client gibt **Server + Token manuell** ein (kein Login im Client). Token-
Format = exakt `lib/funk/funkToken.ts` des Web-Projekts:
`base64url(JSON{uid,name,rank,room,exp}).base64url(HMAC-SHA256(body, SECRET))`,
`room = "<teamId>:<channelId>"`, Kanäle `haupt|einsatz-1|einsatz-2|fuehrung`,
Default 1 h gültig. Secret = `FUNK_SIGNALING_SECRET` oder `AUTH_SECRET`.

**Persistenz:** Server-Adresse, Token sowie PTT-Taste/-Modus/Lautstärke werden
in `localStorage` gespeichert und beim nächsten Start **vorausgefüllt** – die
„Sitzung bleibt bestehen", man muss nicht alles neu eintippen. Die WebView-
Daten (localStorage) überleben App-Neustarts im App-Daten-Verzeichnis.
Einschränkung: Das **Token** läuft (standardmäßig nach ~1 h) ab; danach ist ein
neues nötig. Eine dauerhaft gültige Sitzung bräuchte den Token-Endpunkt im
Backend (siehe „Offen").

Token erzeugen (nur Admin, auf dem VPS):
```
AUTH_SECRET="$(grep -E '^AUTH_SECRET=' /home/Leitra/deploy/.env.production | cut -d= -f2- | tr -d '"')" \
  node /root/leitra-funk-client/scripts/mint-token.mjs --team <TEAM_ID> --channel haupt --name "Name" --ttl 7200
```
Standard-Server: `wss://beta-leitra.duckdns.org`.

## Release-Workflow (CI)

- `.github/workflows/release.yml`, Runner **windows-latest**.
- Schritte: Checkout → Rust stable → `Swatinem/rust-cache` →
  `cargo install tauri-cli --version "^2.0" --locked` → `cargo tauri build`.
- Ausgabe: **NSIS-Installer** `Leitra.Funk_<ver>_x64-setup.exe` + portable
  `leitra-funk.exe`. Beide werden als **Artefakt** hochgeladen und bei einem
  Tag `v*` zusätzlich **ans Release** gehängt (`softprops/action-gh-release`).
- **Release auslösen:** `git tag vX.Y.Z && git push origin vX.Y.Z`.
  Version auch in `src-tauri/Cargo.toml` **und** `src-tauri/tauri.conf.json`
  hochziehen.
- **Download (privat, eingeloggt):**
  `gh release download vX.Y.Z --repo Leitra/leitra-funk-client --pattern "*.exe"`
  oder über die Releases-Seite im Browser.

## Build-/Deploy-Fallen (hier gelernt)

- **Token-Scope:** `.github/workflows/*` pushen braucht den OAuth-Scope
  **`workflow`** (`gh auth refresh -h github.com -s workflow`) – sonst
  „refusing to allow an OAuth App to create or update workflow".
- **Icons müssen RGBA sein:** `tauri::generate_context!` bricht sonst mit
  „icon … is not RGBA" ab. PNGs mit `magick … -define png:color-type=6 PNG32:…`
  erzeugen. `icon.ico` via `-define icon:auto-resize=256,128,64,48,32,16`.
- **Lokale Validierung:** `cd src-tauri && cargo check` (grün) prüft die Rust-
  Seite auf dem VPS; die echte `.exe` entsteht nur in der Windows-CI.
- **Doppel-Laden der WebView:** `ui/main.js` ist komplett in eine **IIFE** mit
  `window.__LEITRA_FUNK_LOADED__`-Guard gekapselt. Ohne das wertete die WebView
  das Skript doppelt aus → „Identifier 'isTauri' has already been declared" →
  ganzes Skript tot (Button ohne Reaktion). **Nicht entfernen.**
- Diagnose im Client: `devtools`-Feature ist an → im Fenster **F12** bzw.
  Rechtsklick → „Untersuchen". Zusätzlich zeigt `showFatal()` Fehler als rote
  Leiste unten im Fenster.

## Versionsstand / Historie

- **v0.1.2 = aktueller, erfolgreich gebauter Release** (Fix: IIFE-Guard gegen
  Doppel-Auswertung – das war die echte Ursache für den „toten" Einwählen-Button).
- v0.1.1: WebView2-Mic-Autogrant, `getUserMedia`-Timeout (8 s), Fehlerleiste,
  `devtools`-Feature.
- v0.1.0: Erstversion.

## Offen / noch zu tun

- **Echter Test auf Windows-Hardware** steht aus: (1) reagiert „Einwählen" nun,
  (2) Mikrofon in WebView2 wirklich nutzbar, (3) **Sprachtest zu zweit** (zwei
  Peers im selben Kanal – eine Person hört sich selbst nicht).
- **Auth bequemer / Sitzung dauerhaft:** aktuell manuelles Token (~1 h), Server
  und Token werden aber schon in `localStorage` gespeichert und vorausgefüllt
  (Sitzung „bleibt bestehen"). Für eine **wirklich dauerhafte** Sitzung (kein
  Ablauf, ggf. Auto-Reconnect beim Start) bräuchte es einen kleinen
  **Token-Endpunkt im Backend** (Login im Client, Token-Refresh) → würde das
  Web-Projekt erweitern, darum bewusst außen vor. Bei Bedarf mit Nutzer klären.
- **Auto-Reconnect:** Beim Start wird (noch) nicht automatisch wieder
  eingewählt; der Nutzer klickt „Einwählen". Könnte man ergänzen, sobald Token
  nicht mehr ablaufen.
- **TURN:** nur STUN als Default; bei strengen/symmetrischen NATs kann ein
  TURN-Server nötig sein (dann im Client-ICE ergänzen).
- **Komfort:** kein Tray-Icon / kein Autostart; Tastenbelegung nur Keyboard
  (keine Maustasten als PTT).
- **Root-Cause** der Doppel-Auswertung ist nicht abschließend geklärt (sauber
  per IIFE umgangen).

## Verwandt

- Funk-Backend des Web-Projekts (Signaling-Container `funk`, Apache
  `/funk-ws` + `proxy_wstunnel`): siehe Memory `leitra-deploy` bzw.
  `/home/Leitra` (`funk/signalingServer.mjs`, `lib/funk/*`).
