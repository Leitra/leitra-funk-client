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
  - ICE: STUN (Google) **+ eigener TURN-Server** auf dem VPS (coturn), damit
    sich Leute an verschiedenen Orten zuverlässig hören (NAT-Relay).
- **TURN-Server (coturn, auf dem VPS):** Dienst `coturn` (systemd),
  `/etc/turnserver.conf`, lauscht auf `217.160.44.189:3478` (UDP+TCP),
  `realm=beta-leitra.duckdns.org`, Long-term-Credential **user `funk`**,
  Passwort in `/root/.funk-turn-password`. Relay-Ports 49160–49200.
  **Zugangsdaten-Verteilung:** Das Passwort steht NUR in `.env.production`
  (`FUNK_ICE_SERVERS`, serverseitig). Das Dashboard legt die komplette ICE-Liste
  (STUN+TURN) ins **signierte Token** (`payload.ice`); der Client liest sie von
  dort. So liegt **kein TURN-Credential im Client-Code/Repo/Exe**. `ui/main.js`
  hat nur STUN als Fallback (`ICE_SERVERS`), nutzt sonst `payload.ice`.
- **Rust (`src-tauri/src/main.rs`)** liefert den eigentlichen Mehrwert:
  **globaler PTT-Hotkey** (`tauri-plugin-global-shortcut`), wirkt auch wenn das
  Fenster nicht im Fokus ist (Ingame). Handler emittiert Events `ptt-down` /
  `ptt-up` an die WebView. Commands: `set_ptt_shortcut(accelerator)`,
  `clear_ptt_shortcut()`. Default-Taste **F8**, Modi „Halten"/„Umschalten".
- **Windows/WebView2:** Mikrofon wird per
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--use-fake-ui-for-media-stream …`
  automatisch gewährt (WebView2 hat keinen eigenen Mic-Dialog).

## Einwählen / Token

**Ab v0.2.0: Passwort-Einwahl statt Token-Kopieren.** Der Client gibt **Server
+ Funk-Passwort + Name** ein. Er ruft `POST https://<server>/api/funk/join`
(`app/api/funk/join/route.ts`, CORS offen) auf; der Endpoint findet die Fraktion
zum geteilten `Team.funkPassword`, legt ein **fraktionsweites** Signaling-Token
(`scope:"team"`) an und gibt `{team, channels:[{id,name}], token, wsUrl,
iceServers}` zurück. Der Client zeigt die Kanäle und verbindet (Kanalwechsel via
`?channel=<id>`). **Kanäle sind frei im Dashboard verwaltbar** (DB-Modell
`FunkChannel`, Service `lib/funk/funkChannelService.ts`, Actions
`lib/funk/funkSettingsActions.ts`); keine festen Kanäle mehr. Das Funk-Passwort
+ die Kanalverwaltung stehen in `components/funk/funkClientAccess.tsx` auf der
Leitstellen-Seite (Verwaltung nur mit `TEAM_SETTINGS`).

Das intern erzeugte Signaling-Token hat weiterhin das Format aus
`lib/funk/funkToken.ts` des Web-Projekts:
`base64url(JSON{uid,name,rank,room,exp[,team,scope]}).base64url(HMAC-SHA256(body, SECRET))`,
`room = "<teamId>:<channelId>"`, Kanäle `haupt|einsatz-1|einsatz-2|fuehrung`.
Secret = `FUNK_SIGNALING_SECRET` oder `AUTH_SECRET`.

**Token auf der Leitstellen-Seite:** Das Dashboard (`.../leitstelle`) zeigt eine
Karte „Funk-Zugang für die Client-App" (`components/funk/funkClientAccess.tsx`)
mit Server, Kanälen und einem **fraktionsweiten Token** (`scope:"team"`,
`team:<teamId>`, 7 Tage gültig, serverseitig in `page.tsx` via `signFunkToken`
erzeugt). Zum Kopieren in den Client.

**Kanalwechsel:** Bei einem Team-Token (`scope:"team"`) wählt der Client den
Kanal und hängt ihn als `?channel=<id>` an die WS-URL. Der Signaling-Server
baut dann `room = "<team>:<channel>"` (nur erlaubte Kanäle). Wechsel = kurze
Neuverbindung des WS (Mikrofon bleibt). Alte Single-Channel-Tokens
(`room` exakt) funktionieren weiter.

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

## Auto-Update (ab v0.3.0, Discord-Stil)

- **Tauri-Updater-Plugin** (`tauri-plugin-updater`). Signaturschlüssel (minisign):
  Pubkey steht in `tauri.conf.json` (`plugins.updater.pubkey`), der Private Key
  + Passwort liegen **nur** als GitHub-Actions-Secrets `TAURI_SIGNING_PRIVATE_KEY`
  / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (auf dem VPS gesichert unter
  `/root/.leitra-funk-updater.key` + `.pw`). `bundle.createUpdaterArtifacts: true`.
- **Update-Feed liegt auf dem eigenen Server** (nicht GitHub, da Repo privat):
  Endpoint `https://getleitra.de/funk/updates/latest.json`, ausgeliefert statisch
  aus `/var/www/getleitra/funk/updates/` (Apache, no-cache). Die Installer dort
  sind öffentlich erreichbar (nur über die exakte URL, nirgends verlinkt).
- **Veröffentlichen nach jedem Release** (auf dem VPS, `gh` eingeloggt):
  `bash scripts/publish-update.sh vX.Y.Z` – lädt die signierten Artefakte aus
  dem GitHub-Release, kopiert sie in den Web-Ordner und schreibt `latest.json`.
  **Muss nach jedem Release laufen**, sonst sieht die App kein Update.
- **UI:** `check_for_update` / `install_update` sind Rust-Commands (nutzen
  `UpdaterExt`, keine JS-Plugin-Bindings nötig). `ui/main.js` `wireUpdater()`
  prüft beim Start + alle 30 Min; bei Treffer erscheint der Button **oben rechts**
  (`#updateBtn`). Klick → `install_update` → Download + Installation + `app.restart()`.
- **Wichtig:** Auto-Update greift erst **ab einer installierten v0.3.0** (ältere
  Versionen kennen den Updater noch nicht). v0.3.0 muss also einmalig manuell
  installiert werden; danach aktualisiert sich alles von selbst.

## macOS-Build (ab v0.3.0)

- CI baut per Matrix auf `windows-latest` **und** `macos-latest`
  (`--target universal-apple-darwin`, Intel + Apple Silicon in einem Bundle).
  `bundle.targets: ["nsis","app","dmg"]` (je Plattform greift, was passt).
  macOS-Icon `src-tauri/icons/icon.icns` (aus `source.png` via `png2icns`).
- **Nicht Apple-notarisiert** (kein Developer-Zertifikat): beim ERSTEN Öffnen
  Gatekeeper-Warnung → Rechtsklick auf die App → „Öffnen". Auto-Update läuft
  danach normal (Updater-Signatur ≠ Apple-Notarisierung).

## Versionsstand / Historie

- **v0.3.0 = aktueller Release**: **Auto-Update** (Updater-Plugin, Feed auf
  getleitra.de, Update-Button oben rechts, Neustart automatisch) + **macOS-Build**
  (universal). Siehe Abschnitte oben.
- v0.2.1: pro Fraktion eigener **Funk-Server-Link**
  (`https://<host>/funk/<teamId>`) als Servereingabe; Client liest Origin +
  Team-ID aus dem Link (`parseServer`) und sendet die Team-ID an `/api/funk/join`
  (Backend prüft, dass das Passwort zur Fraktion passt). Fenster etwas breiter
  (540 px) + Inhalt zentriert (max-width 640) für mehr Dashboard-Look.
- v0.2.0: Passwort-Einwahl (Server + Fraktions-Funk-
  Passwort + Name) statt Token-Kopieren; Kanäle kommen dynamisch aus dem
  Backend (`/api/funk/join`) und sind im Dashboard frei anlegbar. Login-Felder
  (Server/Passwort/Name) werden in `localStorage` vorausgefüllt.
- v0.1.3: eigener TURN-Server (Audio über NAT hinweg),
  fraktionsweites Token + **Kanalwechsel** im Client, Token-Karte auf der
  Leitstellen-Seite.
- v0.1.2: IIFE-Guard gegen Doppel-Auswertung (echte Ursache des „toten"
  Einwählen-Buttons).
- v0.1.1: WebView2-Mic-Autogrant, `getUserMedia`-Timeout (8 s), Fehlerleiste,
  `devtools`-Feature.
- v0.1.0: Erstversion.

## Offen / noch zu tun

- **Echter Test auf Windows-Hardware** steht aus: (1) reagiert „Einwählen" nun,
  (2) Mikrofon in WebView2 wirklich nutzbar, (3) **Sprachtest zu zweit** an
  verschiedenen Orten (TURN ist jetzt da – sollte darüber laufen; verifizieren),
  (4) Kanalwechsel im Client.
- **Auth bequemer / Sitzung dauerhaft:** aktuell manuelles Token (~1 h), Server
  und Token werden aber schon in `localStorage` gespeichert und vorausgefüllt
  (Sitzung „bleibt bestehen"). Für eine **wirklich dauerhafte** Sitzung (kein
  Ablauf, ggf. Auto-Reconnect beim Start) bräuchte es einen kleinen
  **Token-Endpunkt im Backend** (Login im Client, Token-Refresh) → würde das
  Web-Projekt erweitern, darum bewusst außen vor. Bei Bedarf mit Nutzer klären.
- **Auto-Reconnect:** Beim Start wird (noch) nicht automatisch wieder
  eingewählt; der Nutzer klickt „Einwählen". Könnte man ergänzen, sobald Token
  nicht mehr ablaufen.
- **TURN** ist eingerichtet (coturn) und reist im Token mit; bei sehr strengen
  Netzen ggf. zusätzlich TURN über Port 443/TLS anbieten.
- **Komfort:** kein Tray-Icon / kein Autostart; Tastenbelegung nur Keyboard
  (keine Maustasten als PTT).
- **Root-Cause** der Doppel-Auswertung ist nicht abschließend geklärt (sauber
  per IIFE umgangen).

## Verwandt

- Funk-Backend des Web-Projekts (Signaling-Container `funk`, Apache
  `/funk-ws` + `proxy_wstunnel`): siehe Memory `leitra-deploy` bzw.
  `/home/Leitra` (`funk/signalingServer.mjs`, `lib/funk/*`).
