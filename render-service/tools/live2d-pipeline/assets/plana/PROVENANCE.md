# assets/plana — provenance

The sleeve sheet itself is **not in git** (artwork; see `docs/SLEEVE-REDRAW.md`).  Only its identity is recorded here.

| file | what | sha256 |
|---|---|---|
| *(not in git)* `sleeve.png` | New-art full sleeve sheet for the **worn-coat** outfit (RGBA 724x2172, 834 271 bytes). Redrawn with the image generation tool on 2026-12-13 12:29 UTC (output name `codex-image-generation-2---9e3c307c-…png`), then used unchanged as `configs/plana.json` → `full_sleeve.variants.arm_R_upper_worn.file`. Original kept outside the repository at `$LIVE2D_ARTIFACTS/sleeve/plana/sleeve.png` (default `$HOME/arona-repos/artifacts`). | `ccf4b70faf42e408453b588755afdc1f85d82e2fed37c70a6dce5091632ef21a` (also `SLEEVE.sha256`) |
| `SLEEVE.sha256` | `sha256sum -c` list for the sheet; `scripts/repro_dual_outfit.sh` checks it (exit 3 on mismatch). | – |
| `landmarks.json` | Landmarks of the shipped build (shoulder / elbow / wrist pivots, part bboxes incl. the two cuff clones). Pinned because the pivots recovered from the old bundle land on x.5 and round differently (`shoulder_L_pivot` 719 vs the shipped 720). | see file |
| `SHA256SUMS.before-sleeve` | Files of the Plana package that was online before the change (backup `plana-before-sleeve-lrygg8` on the render host; also kept outside the repo). Input of `scripts/repro_dual_outfit.sh` (only the moc3 and the atlas are read, and both are sha256-checked first). | – |
| `SHA256SUMS.online-20261213` | The 36 model files of the package uploaded on 2026-12-13 (`Plana.moc3` `f1005082…`). Expected output of `scripts/repro_dual_outfit.sh`. | – |

How the sheet was made (what is known; **not kept = not kept**)

| item | value |
|---|---|
| source class | redraw (image generation), not pixel sampling from the online atlas |
| generation model / version | not kept |
| prompt | not kept |
| reference image | screenshots of the previous online Plana (real render of the old package, not the original full-body art, which is lost); the screenshot files themselves not kept |
| parameters (seed, strength, steps) | not kept |
| output size | 724x2172 |

The next redraw must store prompt, reference file + sha256 and parameters under `$LIVE2D_ARTIFACTS/sleeve/plana/redraw-<date>/` and summarise them here
(skeleton and acceptance: `docs/SLEEVE-REDRAW.md` section 4).  To get the sleeve of the shipped package as a *reference* use
`scripts/extract_sleeve_from_bundle.py plana <online package> <out dir outside the repo>` (atlas texels of the shipped sleeve: alpha identical, RGB 99 % identical to the original sheet over the used region, not byte-identical; see the script's HONEST LIMIT).
