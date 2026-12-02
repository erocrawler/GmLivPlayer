#!/bin/bash
# tools/test.sh [--fault]   — THE test entry point of render-service (run it from anywhere).
#   (no flag)  unit tests: `node --test "test/*.test.mjs"` — plain Node, no browser, no GPU, no network, ~2 s.
#   --fault    unit tests + real-browser fault injection (tools/fault-tests.mjs: starts the real service on 127.0.0.1 in a temp dir,
#              needs ARONA_FAULT_ASSETS / ARONA_FAULT_DEPS / a Chromium / ffmpeg — see the header of that file; a few minutes with software GL).
# exit: 0 all green | 1 a test failed | 2 --fault was asked for but this machine lacks what it needs (reported, never silently green)
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
rc=0
node --test "test/*.test.mjs" || rc=1
if [ "${1:-}" = "--fault" ]; then
  node tools/fault-tests.mjs; f=$?
  if [ $f -eq 1 ]; then rc=1; elif [ $f -eq 2 ] && [ $rc -eq 0 ]; then rc=2; fi
fi
case $rc in 0) echo "test.sh: OK";; 2) echo "test.sh: unit tests OK, fault tests SKIPPED (missing prerequisites above)";; *) echo "test.sh: FAILED";; esac
exit $rc
