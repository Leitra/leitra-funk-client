// Leitra Funk – Client-Logik (Vanilla JS, läuft in der Tauri-WebView).
//
// Spricht dasselbe Backend wie das Web-Dashboard:
//   - WebSocket-Signaling:  wss://<server>/funk-ws?token=<token>
//   - WebRTC-Mesh:          Audio direkt Peer-zu-Peer, PTT schaltet den Track.
// Protokoll identisch zum Dashboard (welcome / peer-join / peer-leave /
// talking / signal). Es wird keine Logik dupliziert, nur dieselbe Verbindung.

// Sichtbare Fehleranzeige: zeigt JS-/Laufzeitfehler direkt im Fenster an,
// damit nichts still scheitert (eine WebView hat keine Konsole im Blick).
//
// Alles ist in eine gekapselte Funktion (IIFE) gepackt und gegen doppeltes
// Laden geschützt: Manche WebViews werten das Skript mehrfach aus – ohne
// Kapselung führt das zu „Identifier already declared" und das ganze Skript
// bricht ab (toter Button, keine Meldung).
(function () {
  if (window.__LEITRA_FUNK_LOADED__) {
    return;
  }
  window.__LEITRA_FUNK_LOADED__ = true;

function showFatal(msg) {
  let bar = document.getElementById("fatal");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "fatal";
    bar.style.cssText =
      "position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#ed4245;color:#fff;" +
      "font:12px/1.4 monospace;padding:8px 10px;white-space:pre-wrap;max-height:40vh;overflow:auto";
    (document.body || document.documentElement).appendChild(bar);
  }
  bar.textContent = "⚠ " + String(msg);
}
window.addEventListener("error", (e) =>
  showFatal((e.error && e.error.stack) || e.message || e),
);
window.addEventListener("unhandledrejection", (e) =>
  showFatal((e.reason && (e.reason.stack || e.reason.message)) || e.reason || "Promise-Fehler"),
);

const TAURI = window.__TAURI__;
const invoke = TAURI?.core?.invoke;
const tauriListen = TAURI?.event?.listen;
const isTauri = Boolean(invoke && tauriListen);

// Standard-ICE (nur STUN). Die vollständige Liste inkl. TURN-Server kommt aus
// dem Token (payload.ice) – so steht kein TURN-Zugangsdatum im Client-Code.
const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

// --- Einstellungen (persistiert) -------------------------------------------
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem("funk:" + k);
      return v === null ? d : v;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("funk:" + k, v);
    } catch {
      /* ignorieren */
    }
  },
};

// --- Zustand ----------------------------------------------------------------
const state = {
  ws: null,
  pcs: new Map(), // peerId -> RTCPeerConnection
  audio: new Map(), // peerId -> HTMLAudioElement (direkte Audioausgabe)
  pending: new Map(), // peerId -> [RTCIceCandidateInit] (vor setRemoteDescription)
  members: new Map(), // peerId -> { name, rank, talking }
  localStream: null,
  localTrack: null,
  selfId: null,
  selfName: "Du",
  server: "", // WS-Basis (wss://…), kommt aus der Join-Antwort
  token: "",
  channel: "", // gewählte Kanal-ID
  channels: [], // [{ id, name }] – aus der Join-Antwort
  teamName: "",
  teamToken: true, // Join-Token erlaubt Kanalwechsel (scope "team")
  iceServers: ICE_SERVERS, // wird beim Verbinden aus dem Token übernommen
  transmitting: false,
  pttMode: store.get("ptt-mode", "hold"),
  pttKey: store.get("ptt-key", "F8"),
  volume: Number(store.get("volume", "1")),
  incomingMuted: false,
  capturing: false,
  audioCtx: null,
  analyser: null,
  raf: null,
};

// --- DOM --------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const el = {
  statusDot: $("statusDot"),
  topChannel: $("topChannel"),
  channelBar: $("channelBar"),
  connectView: $("connectView"),
  funkView: $("funkView"),
  serverUrl: $("serverUrl"),
  funkPassword: $("funkPassword"),
  displayName: $("displayName"),
  connectError: $("connectError"),
  connectBtn: $("connectBtn"),
  pttBtn: $("pttBtn"),
  pttLabel: $("pttLabel"),
  pttHint: $("pttHint"),
  levelBar: $("levelBar"),
  micHint: $("micHint"),
  keyBtn: $("keyBtn"),
  muteBtn: $("muteBtn"),
  volume: $("volume"),
  memberList: $("memberList"),
  memberCount: $("memberCount"),
  leaveBtn: $("leaveBtn"),
  updateBtn: $("updateBtn"),
  updateLabel: $("updateLabel"),
};

// --- Hilfen -----------------------------------------------------------------
function b64urlToJson(part) {
  let s = part.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text);
}

function decodeToken(token) {
  try {
    const dot = token.indexOf(".");
    if (dot <= 0) return null;
    return b64urlToJson(token.slice(0, dot));
  } catch {
    return null;
  }
}

function buildWsUrl(server, token, channel) {
  let s = (server || "").trim().replace(/\/+$/, "");
  if (s.startsWith("http://")) s = "ws://" + s.slice(7);
  else if (s.startsWith("https://")) s = "wss://" + s.slice(8);
  else if (!s.startsWith("ws://") && !s.startsWith("wss://")) s = "wss://" + s;
  if (!/\/funk-ws$/.test(s)) s += "/funk-ws";
  let url = `${s}?token=${encodeURIComponent(token)}`;
  if (channel) url += `&channel=${encodeURIComponent(channel)}`;
  return url;
}

// Zerlegt die Servereingabe (Fraktions-Funk-Link, Host oder ws(s)://-URL) in die
// HTTP-Basis (…/api/funk/join) und – falls im Link enthalten – die Fraktions-ID
// aus dem Pfad `/funk/<teamId>`. Jede Fraktion hat ihren eigenen Link.
function parseServer(input) {
  let s = (input || "").trim();
  if (s.startsWith("wss://")) s = "https://" + s.slice(6);
  else if (s.startsWith("ws://")) s = "http://" + s.slice(5);
  else if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  try {
    const u = new URL(s);
    const m = u.pathname.match(/\/funk\/([A-Za-z0-9_-]+)/);
    return { apiBase: u.origin, team: m ? m[1] : "" };
  } catch {
    return { apiBase: s.replace(/\/+$/, ""), team: "" };
  }
}

function setStatus(kind) {
  el.statusDot.className = "dot" + (kind ? " " + kind : "");
}

/** KeyboardEvent.code -> Tauri-Accelerator. null = nicht unterstützt. */
function codeToAccelerator(code) {
  if (code === "Space") return "Space";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const map = {
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    Enter: "Enter",
    Tab: "Tab",
  };
  return map[code] || null;
}

// --- WebAudio-Beeps ---------------------------------------------------------
function audioCtx() {
  if (!state.audioCtx) {
    const C = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new C();
  }
  if (state.audioCtx.state === "suspended") state.audioCtx.resume();
  return state.audioCtx;
}
function beep(freq, ms, gain = 0.05) {
  try {
    const ctx = audioCtx();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = freq;
    g.gain.value = gain;
    osc.connect(g);
    g.connect(ctx.destination);
    const now = ctx.currentTime;
    osc.start(now);
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + ms / 1000);
    osc.stop(now + ms / 1000 + 0.02);
  } catch {
    /* optional */
  }
}

// --- Signaling senden -------------------------------------------------------
function send(obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj));
  }
}

// --- WebRTC -----------------------------------------------------------------
function applyVolume() {
  const v = state.incomingMuted ? 0 : state.volume;
  for (const a of state.audio.values()) {
    try {
      a.volume = v;
    } catch {}
  }
}

function attachAudio(peerId, stream) {
  // Remote-Audio direkt über ein <audio>-Element ausgeben (der zuverlässige Weg
  // für WebRTC-Streams). Element hängt im DOM, ist NICHT stumm und bekommt die
  // eingestellte Lautstärke. Ein Remote-Stream NUR über WebAudio bleibt in
  // Chromium/WebView wegen eines bekannten Bugs stumm – daher kein WebAudio hier.
  let a = state.audio.get(peerId);
  if (!a) {
    a = new Audio();
    a.autoplay = true;
    a.style.display = "none";
    document.body.appendChild(a);
    state.audio.set(peerId, a);
  }
  a.srcObject = stream;
  a.muted = false;
  a.volume = state.incomingMuted ? 0 : state.volume;
  a.play().catch(() => {});
}

// Autoplay-Freischaltung: WebViews blockieren Audio, bis der Nutzer interagiert
// hat. Bei jeder Geste den AudioContext (für den Piep) reaktivieren und die
// Audio-Elemente erneut starten.
function resumePlayback() {
  if (state.audioCtx && state.audioCtx.state === "suspended") state.audioCtx.resume();
  for (const a of state.audio.values()) {
    a.muted = false;
    a.volume = state.incomingMuted ? 0 : state.volume;
    a.play().catch(() => {});
  }
}

function closePeer(peerId) {
  const pc = state.pcs.get(peerId);
  if (pc) {
    pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = null;
    try {
      pc.close();
    } catch {}
    state.pcs.delete(peerId);
  }
  const a = state.audio.get(peerId);
  if (a) {
    try {
      a.pause();
      a.srcObject = null;
      a.remove();
    } catch {}
    state.audio.delete(peerId);
  }
  state.pending.delete(peerId);
}

function ensurePeer(peerId) {
  let pc = state.pcs.get(peerId);
  if (pc) return pc;
  // iceTransportPolicy "relay": erzwingt die Verbindung über den TURN-Relay.
  // Direkte/UDP-Wege scheitern in vielen Netzen (NAT/Firewall); über den Relay
  // (TCP) klappt es zuverlässig. Serverseitig verifiziert.
  pc = new RTCPeerConnection({ iceServers: state.iceServers, iceTransportPolicy: "relay" });
  state.pcs.set(peerId, pc);
  if (state.localStream) {
    for (const t of state.localStream.getTracks()) pc.addTrack(t, state.localStream);
  }
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ t: "signal", to: peerId, data: { candidate: e.candidate } });
  };
  pc.ontrack = (e) => {
    if (e.streams[0]) attachAudio(peerId, e.streams[0]);
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") closePeer(peerId);
  };
  return pc;
}

async function makeOffer(peerId) {
  const pc = ensurePeer(peerId);
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    send({ t: "signal", to: peerId, data: { sdp: pc.localDescription } });
  } catch {}
}

async function onSignal(from, data) {
  const pc = ensurePeer(from);
  try {
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp);
      if (data.sdp.type === "offer") {
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        send({ t: "signal", to: from, data: { sdp: pc.localDescription } });
      }
      // Remote-Description gesetzt -> zwischengespeicherte Kandidaten nachreichen.
      const queued = state.pending.get(from);
      if (queued && queued.length) {
        state.pending.delete(from);
        for (const cand of queued) {
          try {
            await pc.addIceCandidate(cand);
          } catch {}
        }
      }
    } else if (data.candidate) {
      // Erst nach gesetzter Remote-Description hinzufügen, sonst geht der
      // Kandidat verloren (addIceCandidate wirft) -> ggf. keine Verbindung.
      if (pc.remoteDescription && pc.remoteDescription.type) {
        await pc.addIceCandidate(data.candidate);
      } else {
        const list = state.pending.get(from) || [];
        list.push(data.candidate);
        state.pending.set(from, list);
      }
    }
  } catch {}
}

// --- Teilnehmer rendern -----------------------------------------------------
function renderMembers() {
  el.memberCount.textContent = String(state.members.size + 1);
  const rows = [];
  rows.push(memberRow(state.selfName + " (du)", null, state.transmitting));
  for (const m of state.members.values()) rows.push(memberRow(m.name, m.rank, m.talking));
  el.memberList.innerHTML = rows.join("");
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
function memberRow(name, rank, talking) {
  const initial = esc((name || "?").trim().charAt(0).toUpperCase() || "?");
  return (
    `<div class="member${talking ? " tx" : ""}">` +
    `<span class="avatar">${initial}</span>` +
    `<span class="name">${esc(name)}</span>` +
    (rank ? `<span class="rank">${esc(rank)}</span>` : "") +
    (talking ? `<span class="talking">spricht</span>` : "") +
    `</div>`
  );
}

// --- Senden (PTT) -----------------------------------------------------------
function startTx() {
  if (state.transmitting || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  if (!state.localTrack) return;
  state.transmitting = true;
  state.localTrack.enabled = true;
  send({ t: "talking", on: true });
  beep(880, 90);
  el.pttBtn.classList.add("tx");
  el.pttLabel.textContent = "Sendet";
  renderMembers();
  levelLoop();
}
function stopTx() {
  if (!state.transmitting) return;
  state.transmitting = false;
  if (state.localTrack) state.localTrack.enabled = false;
  send({ t: "talking", on: false });
  beep(440, 70);
  el.pttBtn.classList.remove("tx");
  el.pttLabel.textContent = "Sprechen";
  el.levelBar.style.width = "0%";
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = null;
  renderMembers();
}
function toggleTx() {
  state.transmitting ? stopTx() : startTx();
}
// Dauerhafter Mikrofon-Pegel + Stille-Erkennung (läuft, solange verbunden).
function startMicMeter() {
  if (!state.meterAnalyser) return;
  const data = new Uint8Array(state.meterAnalyser.frequencyBinCount);
  let silentMs = 0;
  let lastT = performance.now();
  let everHeard = false;
  const tick = () => {
    if (!state.meterAnalyser) return;
    state.meterAnalyser.getByteTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i] - 128);
      if (v > peak) peak = v;
    }
    // Pegel-Balken anzeigen, wenn nicht gerade die Sende-Loop läuft.
    if (!state.transmitting) {
      el.levelBar.style.width = Math.min(100, Math.round((peak / 90) * 100)) + "%";
    }
    const now = performance.now();
    const dt = now - lastT;
    lastT = now;
    if (peak < 3) silentMs += dt;
    else { silentMs = 0; everHeard = true; }
    if (el.micHint) {
      if (everHeard) {
        el.micHint.textContent = "🎙 Mikrofon aktiv";
        el.micHint.className = "mic-hint ok";
      } else if (silentMs > 4000) {
        el.micHint.textContent =
          "⚠ Kein Mikrofonsignal – prüfe Eingabegerät & Mikrofon-Rechte (System/App)";
        el.micHint.className = "mic-hint warn";
      } else {
        el.micHint.textContent = "Mikrofon wird geprüft …";
        el.micHint.className = "mic-hint";
      }
    }
    state.meterRaf = requestAnimationFrame(tick);
  };
  state.meterRaf = requestAnimationFrame(tick);
}

function stopMicMeter() {
  if (state.meterRaf) cancelAnimationFrame(state.meterRaf);
  state.meterRaf = null;
  if (state.meterStream) {
    for (const t of state.meterStream.getTracks()) {
      try { t.stop(); } catch {}
    }
    state.meterStream = null;
  }
  state.meterAnalyser = null;
  if (el.micHint) { el.micHint.textContent = ""; el.micHint.className = "mic-hint"; }
}

function levelLoop() {
  if (!state.analyser) return;
  const data = new Uint8Array(state.analyser.frequencyBinCount);
  const tick = () => {
    if (!state.transmitting) {
      el.levelBar.style.width = "0%";
      state.raf = null;
      return;
    }
    state.analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i] - 128);
      if (v > peak) peak = v;
    }
    el.levelBar.style.width = Math.min(100, Math.round((peak / 90) * 100)) + "%";
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}

// --- Verbinden / Trennen ----------------------------------------------------
function showError(msg) {
  el.connectError.textContent = msg;
  el.connectError.classList.remove("hidden");
}

async function connect() {
  el.connectError.classList.add("hidden");
  const server = el.serverUrl.value.trim();
  const password = el.funkPassword.value.trim();
  const name = el.displayName.value.trim();
  if (!server || !password) {
    showError("Bitte Server und Funk-Passwort angeben.");
    return;
  }

  setStatus("connecting");
  el.connectBtn.disabled = true;
  el.connectBtn.textContent = "Verbinde…";

  const resetBtn = () => {
    el.connectBtn.disabled = false;
    el.connectBtn.textContent = "Einwählen";
  };

  // 1) Einwählen: Funk-Passwort -> Fraktion, Kanäle + Signaling-Token.
  const { apiBase, team } = parseServer(server);
  if (!apiBase) {
    setStatus("error");
    el.connectBtn.disabled = false;
    el.connectBtn.textContent = "Einwählen";
    showError("Bitte einen gültigen Funk-Server-Link eingeben.");
    return;
  }
  let data;
  try {
    const res = await fetch(apiBase + "/api/funk/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password, name, team }),
    });
    data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok) {
      throw new Error((data && data.error) || `Einwahl fehlgeschlagen (HTTP ${res.status}).`);
    }
  } catch (e) {
    setStatus("error");
    resetBtn();
    showError("Einwahl fehlgeschlagen: " + (e?.message || e));
    return;
  }

  // Zustand + Persistenz
  store.set("server", server);
  store.set("password", password);
  store.set("name", name);
  state.server = data.wsUrl || server; // WS-Basis (buildWsUrl wandelt Schema um)
  state.token = data.token;
  state.selfName = name || "Du";
  state.teamName = (data.team && data.team.name) || "";
  state.channels = Array.isArray(data.channels) ? data.channels : [];
  state.iceServers =
    Array.isArray(data.iceServers) && data.iceServers.length ? data.iceServers : ICE_SERVERS;
  state.teamToken = true;

  const saved = store.get("channel", "");
  state.channel = state.channels.some((c) => c.id === saved)
    ? saved
    : (state.channels[0] && state.channels[0].id) || "";
  if (!state.channel) {
    setStatus("error");
    resetBtn();
    showError("Diese Fraktion hat noch keine Funkkanäle.");
    return;
  }

  // Mikrofon
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Mikrofon-API nicht verfügbar in dieser Umgebung.");
    }
    const micPromise = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    const timeout = new Promise((_, rej) =>
      setTimeout(() => rej(new Error("Mikrofon-Anfrage hat zu lange gedauert (Timeout).")), 8000),
    );
    state.localStream = await Promise.race([micPromise, timeout]);
  } catch (e) {
    setStatus("error");
    el.connectBtn.disabled = false;
    el.connectBtn.textContent = "Einwählen";
    showError(
      e && e.name === "NotAllowedError"
        ? "Mikrofonzugriff verweigert. Bitte im System/der App erlauben."
        : "Mikrofon konnte nicht geöffnet werden: " + (e?.message || e),
    );
    return;
  }
  state.localTrack = state.localStream.getAudioTracks()[0] || null;

  // Dauerhafter Mikrofon-Test: ein KLON des Mikrofon-Tracks bleibt IMMER aktiv
  // (unabhängig vom PTT-Gate) und speist einen eigenen Analyser. So ist jederzeit
  // sichtbar, ob das Mikrofon überhaupt etwas aufnimmt – auch ohne zu funken.
  try {
    const ctx = audioCtx();
    if (state.localTrack) {
      const meterTrack = state.localTrack.clone(); // erbt enabled=true
      state.meterStream = new MediaStream([meterTrack]);
      const msrc = ctx.createMediaStreamSource(state.meterStream);
      const man = ctx.createAnalyser();
      man.fftSize = 512;
      msrc.connect(man);
      state.meterAnalyser = man;
    }
  } catch {
    state.meterAnalyser = null;
  }

  // Erst NACH dem Klonen das Sende-Gate schließen (Klon bleibt aktiv).
  if (state.localTrack) state.localTrack.enabled = false;

  try {
    const ctx = audioCtx();
    const src = ctx.createMediaStreamSource(state.localStream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    state.analyser = an;
  } catch {
    state.analyser = null;
  }

  openSocket();
}

// Öffnet die WebSocket-Verbindung (für den aktuell gewählten Kanal). Wird auch
// beim Kanalwechsel erneut aufgerufen – das Mikrofon bleibt dabei erhalten.
function openSocket() {
  let ws;
  try {
    ws = new WebSocket(
      buildWsUrl(state.server, state.token, state.teamToken ? state.channel : null),
    );
  } catch (e) {
    teardown();
    setStatus("error");
    el.connectBtn.disabled = false;
    el.connectBtn.textContent = "Einwählen";
    showError("Verbindung fehlgeschlagen: " + (e?.message || e));
    return;
  }
  state.ws = ws;
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleMessage(msg);
  };
  ws.onerror = () => {};
  ws.onclose = () => {
    disconnect(true);
  };
}

// Schließt nur Netz (WS + Peers), Mikrofon/Analyser bleiben – für Kanalwechsel.
function closeNet() {
  if (state.raf) {
    cancelAnimationFrame(state.raf);
    state.raf = null;
  }
  if (state.ws) {
    state.ws.onmessage = state.ws.onclose = state.ws.onerror = null;
    try {
      state.ws.close();
    } catch {}
    state.ws = null;
  }
  for (const id of Array.from(state.pcs.keys())) closePeer(id);
  state.selfId = null;
  state.members.clear();
}

function switchChannel(ch) {
  if (!state.teamToken || ch === state.channel) return;
  if (!state.channels.some((c) => c.id === ch)) return;
  if (state.transmitting) stopTx();
  state.channel = ch;
  store.set("channel", ch);
  closeNet();
  renderChannels();
  updateTopChannel();
  renderMembers();
  setStatus("connecting");
  openSocket();
}

function updateTopChannel() {
  const c = state.channels.find((x) => x.id === state.channel);
  const chan = c ? c.name : state.channel;
  el.topChannel.textContent = state.teamName ? `${state.teamName} · ${chan}` : chan;
}

function renderChannels() {
  if (!el.channelBar) return;
  if (!state.teamToken || state.channels.length === 0) {
    el.channelBar.classList.add("hidden");
    return;
  }
  el.channelBar.classList.remove("hidden");
  el.channelBar.innerHTML = state.channels
    .map(
      (c) =>
        `<button class="chan-btn${c.id === state.channel ? " active" : ""}" data-ch="${esc(c.id)}">${esc(c.name)}</button>`,
    )
    .join("");
  for (const b of el.channelBar.querySelectorAll(".chan-btn")) {
    b.addEventListener("click", () => switchChannel(b.dataset.ch));
  }
}

function handleMessage(msg) {
  switch (msg.t) {
    case "welcome": {
      state.selfId = String(msg.selfId);
      state.members.clear();
      for (const p of msg.peers || []) {
        state.members.set(p.id, { name: p.name, rank: p.rank, talking: !!p.talking });
        if (state.selfId > p.id) makeOffer(p.id);
        else ensurePeer(p.id);
      }
      onConnected(msg.room);
      break;
    }
    case "peer-join": {
      const p = msg.peer;
      state.members.set(p.id, { name: p.name, rank: p.rank, talking: !!p.talking });
      if (state.selfId > p.id) makeOffer(p.id);
      else ensurePeer(p.id);
      renderMembers();
      break;
    }
    case "peer-leave": {
      closePeer(msg.id);
      state.members.delete(msg.id);
      renderMembers();
      break;
    }
    case "talking": {
      const m = state.members.get(msg.id);
      if (m) {
        m.talking = !!msg.on;
        if (m.talking && !state.incomingMuted) beep(600, 50, 0.03);
        renderMembers();
      }
      break;
    }
    case "signal":
      onSignal(String(msg.from), msg.data || {});
      break;
  }
}

function onConnected() {
  setStatus("online");
  updateTopChannel();
  renderChannels();
  el.connectView.classList.add("hidden");
  el.funkView.classList.remove("hidden");
  el.connectBtn.disabled = false;
  el.connectBtn.textContent = "Einwählen";
  renderMembers();
  updatePttHint();
  beep(1200, 60);
  resumePlayback();
  // Dauerhaften Mikrofon-Test starten (zeigt an, ob das Mikrofon aufnimmt).
  startMicMeter();
  // Globalen Hotkey registrieren.
  registerGlobalPtt();
}

function teardown() {
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = null;
  state.transmitting = false;
  if (state.ws) {
    state.ws.onmessage = state.ws.onclose = state.ws.onerror = null;
    try {
      state.ws.close();
    } catch {}
    state.ws = null;
  }
  for (const id of Array.from(state.pcs.keys())) closePeer(id);
  state.pending.clear();
  stopMicMeter();
  if (state.localStream) {
    for (const t of state.localStream.getTracks()) t.stop();
    state.localStream = null;
  }
  state.localTrack = null;
  state.analyser = null;
  state.selfId = null;
  state.members.clear();
}

function disconnect(fromClose) {
  teardown();
  if (isTauri) invoke("clear_ptt_shortcut").catch(() => {});
  setStatus("");
  el.funkView.classList.add("hidden");
  el.connectView.classList.remove("hidden");
  el.connectBtn.disabled = false;
  el.connectBtn.textContent = "Einwählen";
  el.topChannel.textContent = "";
  if (el.channelBar) {
    el.channelBar.classList.add("hidden");
    el.channelBar.innerHTML = "";
  }
  el.pttBtn.classList.remove("tx");
  el.pttLabel.textContent = "Sprechen";
  if (fromClose) showError("Verbindung getrennt.");
}

// --- Globaler Hotkey (Tauri) ------------------------------------------------
async function registerGlobalPtt() {
  if (!isTauri) return;
  const acc = codeToAcceleratorSafe(state.pttKey);
  try {
    await invoke("set_ptt_shortcut", { accelerator: acc });
  } catch (e) {
    showGlobalHotkeyWarn(acc, e);
  }
}
function codeToAcceleratorSafe(key) {
  // pttKey ist bereits ein Accelerator (z. B. "F8"); zur Sicherheit normalisieren.
  return key;
}
function showGlobalHotkeyWarn(acc, e) {
  el.pttHint.textContent = `Globaler Hotkey „${acc}" konnte nicht gesetzt werden (${e}). Taste im Fenster funktioniert weiterhin.`;
}

function updatePttHint() {
  const where = isTauri ? "systemweit (auch im Spiel)" : "nur im Fenster";
  el.pttHint.textContent =
    state.pttMode === "hold"
      ? `Taste „${state.pttKey}" halten – ${where} – oder Button gedrückt halten.`
      : `Taste „${state.pttKey}" oder Button: Senden an/aus – ${where}.`;
  el.keyBtn.textContent = state.pttKey;
}

// --- PTT-Eingaben -----------------------------------------------------------
function wirePttInputs() {
  // Button
  el.pttBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (el.funkView.classList.contains("hidden")) return;
    state.pttMode === "hold" ? startTx() : toggleTx();
  });
  el.pttBtn.addEventListener("pointerup", (e) => {
    e.preventDefault();
    if (state.pttMode === "hold") stopTx();
  });
  el.pttBtn.addEventListener("pointerleave", () => {
    if (state.pttMode === "hold" && state.transmitting) stopTx();
  });

  // Tauri: globaler Hotkey
  if (isTauri) {
    tauriListen("ptt-down", () => {
      if (el.funkView.classList.contains("hidden")) return;
      state.pttMode === "hold" ? startTx() : toggleTx();
    });
    tauriListen("ptt-up", () => {
      if (state.pttMode === "hold") stopTx();
    });
  }

  // Fallback (Browser ohne Tauri) + Tastenbelegung
  window.addEventListener("keydown", (e) => {
    if (state.capturing) {
      e.preventDefault();
      if (e.code === "Escape") {
        setCapturing(false);
        return;
      }
      const acc = codeToAccelerator(e.code);
      if (!acc) {
        el.pttHint.textContent = "Diese Taste wird nicht unterstützt. Bitte andere wählen.";
        return;
      }
      state.pttKey = acc;
      store.set("ptt-key", acc);
      setCapturing(false);
      updatePttHint();
      if (!el.funkView.classList.contains("hidden")) registerGlobalPtt();
      return;
    }
    if (isTauri) return; // im Client macht das der globale Hotkey
    if (el.funkView.classList.contains("hidden")) return;
    if (codeToAccelerator(e.code) !== state.pttKey) return;
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    state.pttMode === "hold" ? startTx() : toggleTx();
  });
  window.addEventListener("keyup", (e) => {
    if (isTauri || state.capturing) return;
    if (el.funkView.classList.contains("hidden")) return;
    if (codeToAccelerator(e.code) !== state.pttKey) return;
    if (state.pttMode === "hold") stopTx();
  });
  window.addEventListener("blur", () => {
    if (!isTauri && state.pttMode === "hold") stopTx();
  });
}

function setCapturing(on) {
  state.capturing = on;
  el.keyBtn.classList.toggle("capturing", on);
  el.keyBtn.textContent = on ? "Taste…" : state.pttKey;
}

// --- Auto-Update (Discord-Stil: Symbol oben rechts) -------------------------
// Prüft beim Start und danach regelmäßig, ob eine neuere Version bereitsteht.
// Ein Klick lädt + installiert sie und startet die App automatisch neu.
function wireUpdater() {
  if (!isTauri || !el.updateBtn) return;
  let available = false;

  el.updateBtn.addEventListener("click", async () => {
    if (!available || el.updateBtn.disabled) return;
    el.updateBtn.disabled = true;
    el.updateBtn.classList.add("spin");
    el.updateLabel.textContent = "Lädt…";
    try {
      // Bei Erfolg startet die App automatisch neu (kehrt nicht zurück).
      await invoke("install_update");
    } catch (e) {
      el.updateBtn.classList.remove("spin");
      el.updateBtn.disabled = false;
      el.updateLabel.textContent = "Update";
      showFatal("Update fehlgeschlagen: " + (e?.message || e));
    }
  });

  const check = async () => {
    try {
      const info = await invoke("check_for_update");
      if (info && info.version) {
        available = true;
        el.updateLabel.textContent = "Update " + info.version;
        el.updateBtn.classList.remove("hidden");
      }
    } catch {
      // offline o. Ä. – still ignorieren, beim nächsten Durchlauf erneut.
    }
  };
  check();
  setInterval(check, 30 * 60 * 1000); // alle 30 Minuten erneut prüfen
}

// --- UI verdrahten ----------------------------------------------------------
function init() {
  // Werte laden
  el.serverUrl.value = store.get("server", "");
  el.funkPassword.value = store.get("password", "");
  el.displayName.value = store.get("name", "");
  state.volume = Number(store.get("volume", "1"));
  el.volume.value = String(state.volume);
  el.keyBtn.textContent = state.pttKey;
  for (const b of document.querySelectorAll(".seg-btn")) {
    b.classList.toggle("active", b.dataset.mode === state.pttMode);
  }

  el.connectBtn.addEventListener("click", connect);
  el.leaveBtn.addEventListener("click", () => disconnect(false));

  // Jede Nutzer-Geste schaltet (falls nötig) die Audiowiedergabe frei.
  window.addEventListener("pointerdown", () => {
    if (state.selfId) resumePlayback();
  });

  el.keyBtn.addEventListener("click", () => setCapturing(!state.capturing));

  for (const b of document.querySelectorAll(".seg-btn")) {
    b.addEventListener("click", () => {
      state.pttMode = b.dataset.mode;
      store.set("ptt-mode", state.pttMode);
      for (const x of document.querySelectorAll(".seg-btn")) x.classList.toggle("active", x === b);
      if (state.pttMode === "toggle" && state.transmitting) stopTx();
      updatePttHint();
    });
  }

  el.volume.addEventListener("input", () => {
    state.volume = Number(el.volume.value);
    store.set("volume", String(state.volume));
    applyVolume();
  });
  el.muteBtn.addEventListener("click", () => {
    state.incomingMuted = !state.incomingMuted;
    el.muteBtn.textContent = state.incomingMuted ? "🔇" : "🔊";
    applyVolume();
  });

  wirePttInputs();
  wireUpdater();
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
})();
