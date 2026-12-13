#!/bin/bash
# Clean-clone portability test for the Live2D pipeline.
#
#   bash tests/test_pipeline_clean_clone.sh [--head] [--keep]
#
# 1. Extracts git archive HEAD into a fresh temp dir. By default overlays the current pipeline directory
#    (tracked + non-ignored untracked files), so uncommitted work is tested; --head tests the committed tree alone.
# 2. Starts every pipeline step from a directory OUTSIDE the repository, in `env -i` with: HOME pointing at a directory that
#    does not exist, a PATH that contains only python/node/coreutils (no gemini-api), no GEMINI_* / LIVE2D_* variables.
# 3. Runs the artwork-free synthetic character through
#       make_synthetic_character -> make_full_sleeve_source -> build_live2d -> qa_full_sleeve -> compile_motions -> make_config -> validate_motions -> verify_purismcore
#    (verify_purismcore runs the real PurismCore from the snapshot's render-service/live2d/Core/).
# 4. Negative / override checks (missing PurismCore gives a clear error, LIVE2D_PURISM_CORE is honoured, the optional gemini
#    step fails politely instead of reading anything from the home directory).
#
# Needs: git, node >= 18, python >= 3.10 (3.12 tested) able to `pip install -r requirements.txt` (network), OR an already
# prepared interpreter via LIVE2D_TEST_PYTHON=<python with py-moc3, numpy, pillow, opencv>. Needs NO API key, NO gemini-api.
# exit 0 = everything green.
set -uo pipefail
USE_HEAD=0; KEEP=0
for a in "$@"; do case "$a" in --head) USE_HEAD=1;; --keep) KEEP=1;; *) echo "unknown arg $a" >&2; exit 2;; esac; done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(git -C "$HERE" rev-parse --show-toplevel)" || { echo "not inside a git repository" >&2; exit 2; }
REL="$(realpath --relative-to="$REPO" "$HERE/..")"          # render-service/tools/live2d-pipeline

TMP="$(mktemp -d)" || exit 1
cleanup() { if [ "$KEEP" = 1 ]; then echo "kept: $TMP"; else rm -rf "$TMP"; fi; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; echo "(work dir: $TMP)" >&2; KEEP=1; exit 1; }
ok() { echo "PASS: $*"; }

# ---- 1. snapshot -------------------------------------------------------------------------------------------------
CLONE="$TMP/archive checkout"
mkdir -p "$CLONE" || fail "mkdir checkout"
git -C "$REPO" archive HEAD | tar -x -C "$CLONE" || fail "git archive"
if [ "$USE_HEAD" = 0 ]; then
  # Replace the archived pipeline with only the on-disk, eligible files in that scope.
  rm -rf -- "$CLONE/$REL" || fail "remove archived pipeline before overlay"
  (cd "$REPO" && git ls-files -z --cached --others --exclude-standard -- "$REL" |
    while IFS= read -r -d '' f; do if [ -e "$f" ]; then printf '%s\0' "$f"; fi; done |
    tar --null -T - -cf -) | tar -x -C "$CLONE" || fail "overlay of current pipeline"
fi
P="$CLONE/$REL"
[ -f "$P/scripts/build_live2d.py" ] || fail "snapshot lacks $REL/scripts/build_live2d.py"
[ -f "$CLONE/render-service/live2d/Core/purismcore.js" ] || fail "snapshot lacks render-service/live2d/Core/purismcore.js"
ok "git archive ($([ "$USE_HEAD" = 1 ] && echo HEAD || echo 'HEAD + pipeline working tree')) -> checkout with $(find "$P" -type f | wc -l) pipeline files; repo is at an unrelated path"

# ---- 2. interpreter (setup phase; this is the only step that may touch the network) ---------------------------------
if [ -n "${LIVE2D_TEST_PYTHON:-}" ]; then
  # Do not dereference the interpreter symlink: its path determines the venv.
  PYBIN="$(command -v "$LIVE2D_TEST_PYTHON")" || fail "LIVE2D_TEST_PYTHON not found"
  PYBIN="$(cd "$(dirname "$PYBIN")" && pwd)/$(basename "$PYBIN")"
else
  BASEPY=""
  for c in python3.13 python3.12 python3.11 python3.10 python3; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' 2>/dev/null; then BASEPY="$(command -v "$c")"; break; fi
  done
  [ -n "$BASEPY" ] || fail "no python >= 3.10 found (set LIVE2D_TEST_PYTHON)"
  "$BASEPY" -m venv "$TMP/venv" || fail "python -m venv"
  "$TMP/venv/bin/python" -m pip install -q --disable-pip-version-check -r "$P/requirements.txt" || fail "pip install -r requirements.txt"
  PYBIN="$TMP/venv/bin/python"
fi
NODEBIN="$(command -v node)" || fail "node not found"
NODEBIN="$(cd "$(dirname "$NODEBIN")" && pwd)/$(basename "$NODEBIN")"
"$PYBIN" -c 'import moc3, numpy, cv2, PIL' || fail "interpreter lacks py-moc3/numpy/opencv/pillow"
"$PYBIN" -c 'import sys; sys.exit(sys.version_info < (3,10))' || fail "Python >= 3.10 required"
"$NODEBIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18 ? 1 : 0)' || fail "Node >= 18 required"
ok "interpreter: $("$PYBIN" -V 2>&1), node $("$NODEBIN" -v)"

# ---- 3. clean environment ----------------------------------------------------------------------------------------------
mkdir -p "$TMP/bin" "$TMP/elsewhere" "$TMP/data work" || fail "mkdir isolation directories"
ln -s "$NODEBIN" "$TMP/bin/node" || fail "prepare node"
for t in bash env dirname; do
  target="$(command -v "$t")" || fail "missing tool: $t"
  ln -s "$target" "$TMP/bin/$t" || fail "prepare $t"
done
CLEAN=(env -i HOME="$TMP/no-such-home" PATH="$TMP/bin" LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 TMPDIR="$TMP")
cd "$TMP/elsewhere" || fail "cd elsewhere"
case "$PWD" in "$REPO"*) fail "start dir is inside the repo";; esac
"${CLEAN[@]}" bash -c 'command -v gemini-api' >/dev/null 2>&1 && fail "gemini-api is visible in the clean environment"
[ "$("${CLEAN[@]}" env | grep -c -E '^(GEMINI|LIVE2D)_')" = 0 ] || fail "GEMINI_*/LIVE2D_* leaked into the clean environment"
ok "clean env: no gemini-api on PATH, no GEMINI_*/LIVE2D_* vars, HOME does not exist, cwd outside the repo ($PWD)"

WORK="$TMP/data work"
touch "$TMP/marker"; sleep 1      # anything in the snapshot modified after this point was written by the pipeline
run() { local name="$1"; shift; local out; out="$("${CLEAN[@]}" LIVE2D_CHAR=synthetic LIVE2D_WORK="$WORK" "$@" 2>&1)"; local rc=$?
        if [ "$rc" -ne 0 ]; then printf '%s\n' "$out" >&2; fail "$name exited $rc"; fi
        printf '%s\n' "$out" | tail -n 4 | sed 's/^/      /'; ok "$name"; }

# ---- 4. the pipeline ----------------------------------------------------------------------------------------------------
run "make_synthetic_character" "$PYBIN" "$P/tests/make_synthetic_character.py" "$WORK"
run "make_full_sleeve_source"  "$PYBIN" "$P/scripts/make_full_sleeve_source.py"
run "build_live2d"             "$PYBIN" "$P/scripts/build_live2d.py"
run "qa_full_sleeve"           "$PYBIN" "$P/scripts/qa_full_sleeve.py"
DIST="$WORK/dist/Synth"
run "compile_motions"          "$PYBIN" "$P/motion_lib/compile_motions.py" "$DIST"
run "make_config"              "$PYBIN" "$P/scripts/make_config.py"
run "validate_motions"         "$PYBIN" "$P/motion_lib/validate_motions.py" "$DIST"
run "verify_purismcore"        node "$P/scripts/verify_purismcore.mjs"
[ -s "$DIST/Synth.moc3" ] && [ -s "$WORK/verify_synthetic/purismcore_poses.json" ] || fail "expected outputs missing"
ok "outputs: $(stat -c %s "$DIST/Synth.moc3") byte Synth.moc3, $(ls "$DIST/motions" | wc -l) motions, $(ls "$DIST/expressions" | wc -l) expressions, verify json written"
[ -z "$(cd "$CLONE" && find "$REL" -newer "$TMP/marker" -type f 2>/dev/null | head -1)" ] || fail "the pipeline wrote files into the repository tree (should only write under LIVE2D_WORK)"
run "run_pipeline.sh (headless default)" env LIVE2D_PY="$PYBIN" bash "$P/scripts/run_pipeline.sh"
[ -z "$(find "$WORK/verify_synthetic" -name '*.png' -print -quit)" ] || fail "headless pipeline wrote visual QA images"
[ -z "$(find "$CLONE/$REL" -newer "$TMP/marker" -type f -print -quit)" ] || fail "wrapper wrote files into the archive checkout"
ok "nothing written inside the repository snapshot (all output under LIVE2D_WORK)"

# ---- 5. negative + override checks ------------------------------------------------------------------------------------
out="$("${CLEAN[@]}" LIVE2D_CHAR=synthetic LIVE2D_WORK="$WORK" LIVE2D_PURISM_CORE="$TMP/nope/purismcore.js" node "$P/scripts/verify_purismcore.mjs" 2>&1)"; rc=$?
[ $rc -ne 0 ] && echo "$out" | grep -q "LIVE2D_PURISM_CORE" || fail "missing PurismCore should exit non-zero with a hint (rc=$rc): $out"
ok "missing PurismCore -> exit $rc with 'Set LIVE2D_PURISM_CORE=...' hint"
cp "$CLONE/render-service/live2d/Core/purismcore.js" "$TMP/elsewhere/core-copy.js"
run "verify_purismcore with LIVE2D_PURISM_CORE override" env LIVE2D_PURISM_CORE="$TMP/elsewhere/core-copy.js" node "$P/scripts/verify_purismcore.mjs"
out="$("${CLEAN[@]}" LIVE2D_CHAR=nonexistent LIVE2D_WORK="$WORK" "$PYBIN" "$P/scripts/charcfg.py" 2>&1)"; rc=$?
[ $rc -ne 0 ] && echo "$out" | grep -q "no config for LIVE2D_CHAR" || fail "unknown character should fail clearly (rc=$rc): $out"
ok "unknown LIVE2D_CHAR -> clear error"
out="$("${CLEAN[@]}" bash "$P/scripts/banana_call.sh" "$TMP/x.raw.json" "prompt" "$TMP/x.png" 2>&1)"; rc=$?
[ $rc -eq 3 ] && echo "$out" | grep -q "optional" || fail "banana_call.sh without gemini-api should exit 3 politely (rc=$rc): $out"
printf '#!/bin/sh\nexit 0\n' > "$TMP/fake-gemini"; chmod +x "$TMP/fake-gemini"
out="$("${CLEAN[@]}" GEMINI_API_BIN="$TMP/fake-gemini" bash "$P/scripts/banana_call.sh" "$TMP/x.raw.json" "prompt" "$TMP/x.png" 2>&1)"; rc=$?
[ $rc -eq 4 ] && echo "$out" | grep -q "GEMINI_API_KEY" || fail "banana_call.sh without a key should exit 4 and name GEMINI_API_KEY (rc=$rc): $out"
ok "banana_call.sh: no CLI -> exit 3, CLI but no key -> exit 4, both with a hint"

echo "ALL GREEN: live2d-pipeline clean-clone test passed"
