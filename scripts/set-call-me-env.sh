#!/usr/bin/env bash
# Switches on "Make a phone call" on the live site by writing its settings to .env.
# Run ON the website server, from the app folder, so the secret keys never leave your terminal:
#
#   cd /opt/truffl-website && bash scripts/set-call-me-env.sh            # no SMS code: Tara calls straight away
#   cd /opt/truffl-website && bash scripts/set-call-me-env.sh VA…        # with a Twilio Verify SMS code first
#
# The script asks for the secrets without showing them, keeps a backup of .env, and restarts the site.
# To switch the feature off again: remove TRUFFL_API_KEY from .env and run `pm2 restart truffl-website`.
set -euo pipefail
cd "$(dirname "$0")/.."

SERVICE_SID="${1:-}"
if [[ -n "$SERVICE_SID" && ! "$SERVICE_SID" =~ ^VA[0-9a-fA-F]{32}$ ]]; then
  echo "Usage: bash scripts/set-call-me-env.sh [VA… Twilio Verify service SID, 34 characters]" >&2
  exit 1
fi

read -rs -p "Truffl API key with outbound_calls:create (hidden): " TRUFFL_KEY; echo
[[ -n "$TRUFFL_KEY" ]] || { echo "The Truffl key was empty; nothing was changed." >&2; exit 1; }
if [[ -n "$SERVICE_SID" ]]; then
  read -r  -p "Twilio API key SID (starts with SK): " TW_KEY
  read -rs -p "Twilio API key secret (hidden): " TW_SECRET; echo
  [[ "$TW_KEY" =~ ^SK[0-9a-fA-F]{32}$ ]] || { echo "That does not look like a Twilio API key SID (SK + 32 characters)." >&2; exit 1; }
  [[ -n "$TW_SECRET" ]] || { echo "The Twilio secret was empty; nothing was changed." >&2; exit 1; }
  export SET_CALL_ME_VERIFY=sms SET_OTP_PROVIDER=twilio SET_TWILIO_VERIFY_SERVICE_SID="$SERVICE_SID" \
         SET_TWILIO_API_KEY_SID="$TW_KEY" SET_TWILIO_API_KEY_SECRET="$TW_SECRET"
else
  export SET_CALL_ME_VERIFY=none SET_OTP_PROVIDER=off
fi

touch .env
cp .env ".env.bak-$(date +%Y%m%d-%H%M%S)"
chmod 600 .env .env.bak-* 2>/dev/null || true

# Values are passed through the environment, never on a command line, so they stay out of `ps` and shell history.
SET_TRUFFL_API_KEY="$TRUFFL_KEY" \
SET_CALL_ME_AGENT_ID="botdef_1afb3e0a-ef05-42f7-ba4e-668af2f70a74" \
SET_CALL_ME_CALLER_ID="+91 80655 34595" \
node -e '
const fs = require("fs");
const want = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("SET_")).map(([k, v]) => [k.slice(4), v]));
const lines = fs.readFileSync(".env", "utf8").split("\n").filter((l, i, a) => !(i === a.length - 1 && l === ""));
const seen = new Set();
const out = lines.map((l) => {
  const m = l.match(/^\s*([\w.-]+)\s*=/);
  if (m && m[1] in want) { seen.add(m[1]); return `${m[1]}="${want[m[1]]}"`; }
  return l;
});
for (const [k, v] of Object.entries(want)) if (!seen.has(k)) out.push(`${k}="${v}"`);
fs.writeFileSync(".env", out.join("\n") + "\n", { mode: 0o600 });
console.log("Updated .env:", Object.keys(want).join(", "));
'
unset TRUFFL_KEY TW_SECRET SET_TWILIO_API_KEY_SECRET 2>/dev/null || true

pm2 restart truffl-website --update-env >/dev/null
echo "Site restarted. Open https://trufflinnovations.in and try \"Make a phone call\" with your own number."
