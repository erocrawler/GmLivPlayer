#!/bin/bash
# OPTIONAL step (needs network + a Gemini key + the `gemini-api` CLI). Nothing else in the pipeline needs any of these.
# usage: banana_call.sh <out.raw.json> <prompt> <input1> [input2...]   (2K 2:3 transparent RGBA, thinking high)
#
# Environment:
#   GEMINI_API_KEY       the key (preferred), or
#   GEMINI_API_KEY_FILE  path to a file containing only the key (read here, never printed)
#   GEMINI_API_BIN       the CLI to call (default: `gemini-api` found on PATH)
#   GEMINI_MODEL         model id (default: gemini-nano-banana-3)
set -u
if [ "$#" -lt 3 ]; then
  echo "usage: $0 <out.raw.json> <prompt> <input1> [input2...]" >&2; exit 2
fi
BIN="${GEMINI_API_BIN:-gemini-api}"
if ! command -v "$BIN" >/dev/null 2>&1; then
  echo "banana_call.sh: '$BIN' not found. This step is optional; install the gemini-api CLI or set GEMINI_API_BIN=<path>." >&2
  exit 3
fi
if [ -z "${GEMINI_API_KEY:-}" ] && [ -n "${GEMINI_API_KEY_FILE:-}" ]; then
  if [ ! -r "$GEMINI_API_KEY_FILE" ]; then echo "banana_call.sh: GEMINI_API_KEY_FILE is not a readable file" >&2; exit 4; fi
  GEMINI_API_KEY="$(tr -d '[:space:]' < "$GEMINI_API_KEY_FILE")"
fi
if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo "banana_call.sh: no key. Set GEMINI_API_KEY=<key> or GEMINI_API_KEY_FILE=<file holding the key>." >&2; exit 4
fi
export GEMINI_API_KEY
out="$1"; prompt="$2"; shift 2
args=(); for f in "$@"; do args+=(-i "$f"); done
"$BIN" image -m "${GEMINI_MODEL:-gemini-nano-banana-3}" "${args[@]}" --raw-response --body '{"generation_config":{"thinking_level":"high"},"response_format":{"type":"image","background":"transparent","mime_type":"image/png","image_size":"2K","aspect_ratio":"2:3"}}' "$prompt" > "$out" 2> "$out.err"
rc=$?
echo "$out exit=$rc bytes=$(stat -c %s "$out" 2>/dev/null || echo 0)"
exit $rc
