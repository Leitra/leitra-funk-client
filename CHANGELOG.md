# Changelog

Alle nennenswerten Änderungen am **Leitra Funk** Desktop-Client.
Format orientiert an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/);
Versionen folgen [SemVer](https://semver.org/lang/de/).

## [0.3.7] – 2026-12-29
### Behoben
- **Verbindung blieb bei „verbindet…" hängen / kein Ton.** Ursache: In vielen
  Netzen (restriktive NAT/Firewall, blockiertes UDP) kam keine direkte Peer-
  Verbindung zustande; der direkte und der UDP-Relay-Weg scheiterten. Serverseitig
  verifiziert: TURN über **TCP** funktioniert zuverlässig, UDP nicht. Der Client
  erzwingt jetzt `iceTransportPolicy: "relay"` – alle Funkverbindungen laufen über
  den TURN-Relay (TCP). In einem Zwei-Browser-Test gegen den echten Server bestätigt
  (Audio fließt, Status „connected").

## [0.3.6] – 2026-12-29
### Behoben
- **Stimme war trotz bestehender Verbindung nicht hörbar.** Die Diagnose zeigte
  „verbunden" bei beiden – die WebRTC-Verbindung stand also, nur der Ton kam
  nicht an. Ursache: Die Ausgabe über WebAudio (v0.3.5) trifft einen bekannten
  Chromium-Bug, bei dem ein **Remote-Stream** über WebAudio stumm bleibt (der
  Piep war hörbar, weil er lokal erzeugt wird). Der eingehende Funk läuft jetzt
  wieder **direkt über ein entstummtes `<audio>`-Element** – der zuverlässige
  Weg für WebRTC-Audio. Lautstärke/Stummschaltung wirken darauf.
- Gleiche Korrektur im Web-Dashboard-Funk.
- Neu: **Verbindungsanzeige** im Web-Funk (pro Gegenstelle: verbunden/…,
  und ob Audiodaten ankommen) zur schnellen Diagnose.

## [0.3.5] – 2026-12-29
### Behoben
- **Stimme war nicht hörbar (nur der Piep-Ton):** In der WebView gab das
  `<audio>`-Element den Remote-Stream nicht wieder, während der WebAudio-Pfad
  (Piep) funktionierte. Der eingehende Funk läuft jetzt **über WebAudio**
  (MediaStream → Gain → Ausgabe); ein stummes `<audio>`-Element hält nur noch die
  Empfangspipeline am Laufen. Lautstärke/Stummschaltung wirken auf den Gain-Node.
- Gleiche Korrektur im Web-Dashboard-Funk.

## [0.3.4] – 2026-12-29
### Behoben
- **Sprachübertragung (man hörte die Gegenseite nicht):** Zwei Ursachen beseitigt.
  1. **ICE-Kandidaten gingen verloren:** Kandidaten, die vor der Remote-Description
     eintrafen, warf `addIceCandidate` weg → über verschiedene Netze kam keine
     Medienverbindung zustande. Sie werden jetzt zwischengespeichert und nach
     `setRemoteDescription` nachgereicht.
  2. **Remote-Audio stumm in WebViews:** Das `<audio>`-Element hängt jetzt im DOM
     (WKWebView/WebView2 gaben Ton aus einem losgelösten Element nicht zuverlässig
     wieder); zusätzlich `muted=false` erzwungen.
  3. **Autoplay blockiert:** Eingehender Funk wird jetzt bei jeder Nutzer-Geste
     (und direkt nach dem Einwählen) freigeschaltet, da Browser/WebViews das
     automatische Abspielen sonst unterbinden.
- Gleiche Korrektur im Web-Dashboard-Funk.

## [0.3.3] – 2026-12-29
### Hinzugefügt
- Neues **Leitra-App-Icon** (Fenster, Installer, Dock/Taskbar).
### Behoben
- **macOS:** Mikrofon war nicht nutzbar („Mikrofon-API nicht verfügbar"). Ursache
  war das fehlende Mikrofon-Entitlement (`com.apple.security.device.audio-input`)
  samt Verwendungszweck – ohne das blendet macOS die Mikrofon-API aus. Beides ergänzt.

## [0.3.1] – 2026-12-29
### Hinzugefügt
- **Automatisches Update (Discord-Stil):** Steht eine neue Version bereit,
  erscheint oben rechts ein Update-Symbol. Ein Klick lädt, installiert und startet
  die App neu – kein manuelles Neu-Herunterladen mehr.
- **macOS-Build** (universal: Intel + Apple Silicon).
### Behoben
- macOS-Build brach in `tauri::generate_context!` ab (`serde_json`-Dependency ergänzt).
### Hinweis
- Auto-Update greift erst ab einer installierten **0.3.1+**; diese Version muss
  einmalig manuell installiert werden.

## [0.2.1] – 2026-12-28
### Hinzugefügt
- **Eigener Funk-Server-Link je Fraktion** (`…/funk/<teamId>`) als Servereingabe;
  das Backend prüft, dass das Passwort zur Fraktion passt.
- Fenster etwas breiter (540 px), Inhalt zentriert – mehr Dashboard-Charakter.

## [0.2.0] – 2026-12-28
### Geändert
- **Einwahl per Funk-Passwort** (Server + Funk-Passwort + Name) statt Token-Kopieren.
- **Funkkanäle** kommen dynamisch aus dem Backend und sind im Dashboard frei anlegbar.
- Login-Felder werden lokal vorausgefüllt (Sitzung bleibt bestehen).

## [0.1.3] – 2026-12-28
### Hinzugefügt
- Eigener **TURN-Server** (Sprache zuverlässig über verschiedene Netze/NAT hinweg).
- Fraktionsweites Token mit **Kanalwechsel** im Client; Token-Karte im Dashboard.

## [0.1.2] – 2026-12-28
### Behoben
- Toter „Einwählen"-Button: Die WebView wertete das Skript doppelt aus
  (`Identifier 'isTauri' has already been declared`). Per IIFE-Guard gekapselt.

## [0.1.1] – 2026-12-28
### Hinzugefügt / Behoben
- WebView2-Mikrofon wird unter Windows automatisch gewährt.
- `getUserMedia`-Timeout (8 s), sichtbare Fehlerleiste, Entwickler-Tools (F12).

## [0.1.0] – 2026-12-27
### Hinzugefügt
- Erstversion: WebRTC-Mesh-Funk, globaler Push-to-Talk-Hotkey (auch im Spiel),
  Kanäle, Lautstärke/Empfang, Windows-Build via GitHub Actions.
