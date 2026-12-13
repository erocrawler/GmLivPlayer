# assets/arona — provenance

The sleeve sheet is **not in git** (artwork; see `docs/SLEEVE-REDRAW.md`).  Identity only:

`sleeve.png` (RGBA 724x2172, 729 528 bytes, sha256 `26f850087ef2fe0493dbbf0441d536289fe48e6012e77de583858025bb7c0bc2`, also `SLEEVE.sha256`):
new-art sleeve sheet used by `configs/arona.json` (`full_sleeve.source = "file"`).  Output of the image generation tool of
2026-12-13 11:21 UTC (`codex-image-generation-2---d9eeef1f-…png`); the same bytes were used in the arm10/arm11 builds and in the
12-13 regression build.  Original kept outside the repository at `$LIVE2D_ARTIFACTS/sleeve/arona/sleeve.png`.

Not kept: generation model/version, prompt, reference image, parameters.  The original full-body art is not in the repository or the
build workspace, so the sleeve could not be diffed against it.  Not re-verified against the online Arona package, and **Arona cannot be
reproduced bit-exactly**: there is no list of its pre-change package (no `SHA256SUMS.before-sleeve`) and no pinned landmarks.
