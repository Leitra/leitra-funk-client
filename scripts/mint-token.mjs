#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Leitra Funk – Token-Generator (für Tests / privaten Gebrauch durch den
// VPS-Admin). Erzeugt ein Funk-Token exakt im Format von lib/funk/funkToken.ts
// des Web-Projekts, damit der Desktop-Client sich einwählen kann, OHNE dass am
// Dashboard etwas geändert werden muss.
//
// WICHTIG: Braucht dasselbe Geheimnis wie das Backend (FUNK_SIGNALING_SECRET
// oder AUTH_SECRET). Niemals an Endnutzer weitergeben – das ist Server-Wissen.
//
// Nutzung:
//   AUTH_SECRET=... node scripts/mint-token.mjs \
//     --team <teamId> --channel haupt --name "Max" [--uid u1] [--rank "Chef"] [--ttl 3600]
//
// Kanäle: haupt | einsatz-1 | einsatz-2 | fuehrung
// ---------------------------------------------------------------------------
import { createHmac } from "node:crypto";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const secret = process.env.FUNK_SIGNALING_SECRET || process.env.AUTH_SECRET;
if (!secret) {
  console.error("Fehler: FUNK_SIGNALING_SECRET oder AUTH_SECRET muss gesetzt sein.");
  process.exit(1);
}

const team = arg("team");
const channel = arg("channel", "haupt");
const name = arg("name", "Funker");
const uid = arg("uid", "desktop-" + Math.random().toString(36).slice(2, 10));
const rank = arg("rank", null);
const ttl = Number(arg("ttl", "3600"));

if (!team) {
  console.error('Fehler: --team <teamId> ist erforderlich. Beispiel: --team clx123 --channel haupt --name "Max"');
  process.exit(1);
}

const payload = {
  uid,
  name,
  rank,
  room: `${team}:${channel}`,
  exp: Math.floor(Date.now() / 1000) + ttl,
};

const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
const sig = createHmac("sha256", secret).update(body).digest("base64url");
const token = `${body}.${sig}`;

console.log(token);
console.error(
  `\n→ Kanal ${payload.room} · ${name} · gültig ${Math.round(ttl / 60)} min. Token oben in den Client einfügen.`,
);
