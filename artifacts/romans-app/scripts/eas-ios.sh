#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${ASC_API_KEY_PATH:-}" ]]; then
  echo "ERROR: ASC_API_KEY_PATH secret is empty." >&2
  echo "Set it in Replit Secrets to the contents of your AuthKey_*.p8 file." >&2
  exit 1
fi

KEY_ID="Y4D2MNZBDG"
TMP_KEY_FILE="/tmp/AuthKey_${KEY_ID}.p8"

python3 - <<'PY' > "$TMP_KEY_FILE"
import os, re, sys
v = os.environ.get("ASC_API_KEY_PATH", "")
v = re.sub(r"\s+", " ", v).strip()
m = re.match(r"(-----BEGIN [A-Z ]+-----)\s+(.+?)\s+(-----END [A-Z ]+-----)\s*$", v)
if not m:
    sys.stderr.write("ASC_API_KEY_PATH does not look like a PEM-encoded key.\n")
    sys.exit(1)
header, body, footer = m.groups()
body = re.sub(r"\s+", "", body)
wrapped = "\n".join(body[i:i+64] for i in range(0, len(body), 64))
sys.stdout.write(header + "\n" + wrapped + "\n" + footer + "\n")
PY

chmod 600 "$TMP_KEY_FILE"
export ASC_API_KEY_PATH="$TMP_KEY_FILE"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

exec pnpm exec eas "$@"
