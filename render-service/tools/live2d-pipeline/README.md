# Live2D 制模参考流水线

用已对齐的 RGBA 零件生成 Live2D 模型包（MOC3、贴图图集、物理、动作和表情）。这是离线制模工具，不是服务启动或部署步骤。目标 Core 是本仓库内附的 PurismCore；不生成 Cubism Editor 工程，官方 Cubism Core 兼容性不在本流程范围内。

## 安装和试跑

需要 Python ≥ 3.10（推荐 3.12）、Node ≥ 18、Bash。下面的验收脚本还需要 Git 和 GNU tar/coreutils，验证环境为 Linux。核心构建无需 Chromium、ffmpeg、npm、Gemini CLI 或 API key。依赖安装可能联网；依赖装好后，核心流程离线运行。

把示例里的 `<repo>` 替换成检出目录的**绝对路径**。以下命令可从仓库外执行：

```bash
P="<repo>/render-service/tools/live2d-pipeline"
WORK="$(mktemp -d)"
python3.12 -m venv "$WORK/venv"
PY="$WORK/venv/bin/python"
"$PY" -m pip install -r "$P/requirements.txt"

"$PY" "$P/tests/make_synthetic_character.py" "$WORK"
LIVE2D_WORK="$WORK" LIVE2D_CHAR=synthetic LIVE2D_PY="$PY" bash "$P/scripts/run_pipeline.sh"
```

模型在 `$WORK/dist/Synth/`，校验数据在 `$WORK/verify_synthetic/`。默认依次执行 `build_live2d.py → compile_motions.py → make_config.py → validate_motions.py → verify_purismcore.mjs`，有错误即退出。样例由 832×1248 透明画布和纯色几何图形组成，不需要角色图。它提供整套标准 rig 的最少输入（50 层及 `landmarks.json`），因此无需放宽断言：相同校验器检查文件引用、Core 载入和更新、参数、遮罩、以关键点为基准的几何、手形三态、动作与表情组合。合成测试不检查真实角色的美术效果或浏览器像素。

### 独立验收

```bash
bash "$P/tests/test_pipeline_clean_clone.sh"
```

测试解开 `git archive HEAD`，默认仅覆盖流水线目录工作树里的已跟踪和未忽略文件，便于验证尚未提交的代码；`--head` 则只验已提交版本。构建从独立的仓库外目录开始，清空继承的环境，使用无 `gemini-api` 的 PATH 和不存在的家目录，且不传 API key。测试成功默认清理临时数据，`--keep` 可保留；失败保留目录供排查。已有装好依赖的 Python 环境，可用 `LIVE2D_TEST_PYTHON=/path/to/venv/bin/python` 跳过安装。

这是独立于渲染服务 `bash tools/test.sh`（`node --test "test/*.test.mjs"`）的制模测试；不会把 Python 依赖带进服务的单测。

## 换角色、目录和 Core

- 复制 `configs/arona.json` 或 `configs/plana.json` 作模板，并用 `LIVE2D_CHAR=<key>` 选 `configs/<key>.json`。设定角色名 `name`、相对数据目录 `parts_dir` / `dist_dir` / `verify_dir`，再按需要改 `part_specs`（部件/顺序/网格）、配件、`tuning`（原图像素坐标）、`motion_params`。默认角色是 `arona`。
- 代码/配置根取脚本所在目录的上一级；`LIVE2D_ROOT` 可改到另一套流水线目录。三个配置数据目录相对 `LIVE2D_WORK`（未设置时用代码根）；请为真实素材和产物指定仓库外的绝对数据目录。建议每次构建使用独立的数据目录，构建会覆盖同名产物并重写预设动作。
- 已有预处理零件：放至 `parts_dir/clean/<part>.png`，将 `landmarks.json` 放至 `parts_dir/`。图片须共享画布坐标；用样例生成器查看关键点、画布和 bbox 格式。若从对齐好的母版/拆件图开始，参考[制作指南](docs/PRODUCTION-GUIDE.md)的输入，再加 `--prepare`。不要求拆件图来自某个特定工具。
- 默认 Core 是 `../../live2d/Core/purismcore.js`（相对本 README 目录，不受工作目录或 `LIVE2D_ROOT` 影响）。可通过 `LIVE2D_PURISM_CORE` 指向兼容 Core 的 JS 文件；找不到时会提示路径及覆盖方式。

## 袖子：完整袖子模式（默认）

每条手臂是一张连续袖面直绑肩/肘/腕，肘区无拼缝、弯到 110° 无翻面，左臂是右臂的几何镜像并共用右袖 UV。**新模型一律按这个模式做**：规则、参数、层序、验收清单、Arona/Plana 实参和复现命令见 [docs/FULL-SLEEVE.md](docs/FULL-SLEEVE.md)。相关脚本：`scripts/full_sleeve.py`（网格与肘部弯曲）、`scripts/make_full_sleeve_source.py`（袖面源图）、`scripts/qa_full_sleeve.py`（几何验收，已接入 `run_pipeline.sh`）、`scripts/recover_parts_from_bundle.py` + `scripts/compare_bundles.py`（只剩成品包时还原零件并对比）。离线测试：`python -m unittest tests/test_full_sleeve.py`（需要 numpy / pillow / opencv）。 双衣装（穿好 / 披外套）的构建补丁、重建脚本 `scripts/repro_dual_outfit.sh`、验收脚本（`outfit_roundtrip.mjs`、`pose_sweep_check.py`、`elbow_edge_probe.py`、`sleeve_pixel_diff.py`、`smoke_outfit_switch.py`）见同一文档的 §4、§6、§13；测试 `tests/test_dual_outfit.py`。

## 可选步骤

- **Banana 拆件**：仅 `scripts/banana_call.sh <响应文件> <提示词> <输入图> [更多输入图...]` 需要联网及另行安装 `gemini-api` CLI；默认从 PATH 找，可用 `GEMINI_API_BIN` 指向其他可执行文件。密钥由 `GEMINI_API_KEY` 或 `GEMINI_API_KEY_FILE`（显式指定密钥文件）提供，不搜索家目录。不要把密钥、原始响应或素材写入仓库。用 `scripts/extract_raw_images.py` 提取响应中的图片，并按[拆件提示词示例](docs/agy_prompts.md)核对输出名、顺序及对齐。
- **看图验证**：加 `--visual` 运行 Python 光栅化的姿势表、峰值和手形裁图。只有另行使用 `scripts/check_hands.py --vlm` 辅助看图时才需 `gemini-api`、`GEMINI_API_KEY` 和联网；此选项会将裁图交给外部模型分析。手掌/手背和拇指方向仍须人工确认。如需另做浏览器实渲或视频抽帧，另备 Chromium/WebGL 和 ffmpeg；编译、校验和 Python 光栅图不使用二者。

## 素材与授权

角色设定、参考图及模型贴图可能受第三方版权保护；示例配置与提示词不授予角色或素材使用权。请自行确认授权与署名要求。不要提交素材、角色模型/贴图、生成的验收图或 Banana 原始响应；仓库仅保留代码、配置、动作库、文档与合成输入生成器。

**图片不入库，入库的是方法**：新绘整袖贴图 `sleeve.png` 等美术产物一律不提交（`*.png` 保持默认忽略）。`assets/<char>/` 里只留可复现所需的文本：`SLEEVE.sha256`（贴图 sha256）、固定的 `landmarks.json`、新旧线上包的 sha256 清单与 `PROVENANCE.md`；贴图原件放仓库外 `$LIVE2D_ARTIFACTS/sleeve/<char>/`（缺省 `$HOME/arona-repos/artifacts`）。怎么得到、怎么重画、怎么复现见 [docs/SLEEVE-REDRAW.md](docs/SLEEVE-REDRAW.md)；`scripts/extract_sleeve_from_bundle.py` 可从线上包切出袖面作参考，`scripts/repro_dual_outfit.sh` 从旧线上包 + 贴图重建并逐文件比哈希（[docs/FULL-SLEEVE.md §13](docs/FULL-SLEEVE.md)）。模型包本体（moc3、图集、动作、表情）、母图、拆件、验收图、模型输出同样不入库。

### Oversized sleeves and half-worn coats

For half-worn coats, generate the **inner uniform torso only** between the shoulder seams.
Remove both sleeves and all outer jacket flaps hanging outside the ribcage or past the
armpits. Keep the collar and tie aligned. If the design intentionally has a hanging
coat panel or empty sleeve, generate it separately, not in the torso texture.
See the [Plana-specific prompt](docs/agy_prompts.md#普拉娜半披外套专用替换上面的阿罗娜提示词).
Generate complete upper (shoulder to elbow) and lower (elbow to wrist) sleeves, including
material hidden by the coat in the reference. Extend and round the shoulder and elbow caps.

`run_pipeline.sh --prepare` now runs the read-only arm QA after parts preparation and before
compiling the model. To check existing parts only, run `scripts/check_arm_geometry.py` with
the same `LIVE2D_CHAR` and `LIVE2D_WORK`. Review `arm-geometry.png` and `arm-geometry.json`
in the verify directory. The torso-only panel catches baked-in sleeves; the 0°, 60°, and
90° panels stress-test overlap. Torso overhang uses the armpit-to-elbow band by default
(optional `tuning.arm_qa_chest_band: [y0,y1]`); skirt width is not included. Warnings never
crop artwork. The previews rotate the existing arm pair about the shoulder with the elbow
held at rest; final rig and motion renders are still needed.

### Normalized Rig Guardrails & Recommendations

To prevent unique anime silhouettes (loose jackets, capes, long sleeves, extra accessories) from fracturing the shared `motion_lib` and render-service API, keep the rig split into two layers:

1. **Layer A — Invariant Control Contract (never fork per character):**
   - Keep the exact **46** `STANDARD_PARAMS` in `motion_lib/rig_contract.py` with standard IDs/ranges (`ParamAngle*`, `ParamBodyAngle*`, `ParamEye*`, `ParamMouth*`, `ParamArm*`, `ParamHand*Form`, etc.) and the **50** base `CORE_PARTS`.
   - Keep the shared normalized `motion_lib` aliases and the 20 standard prod expression aliases with fixed weight tiers (`[0, 1]` binary swaps vs `[0, 0.5, 1]` graded expressions).
2. **Layer B — Data-Driven Character Extensions (declared in `configs/<char>.json`):**
   - Never add `if char == "..."` branches or hardcoded pixel constants in `build_live2d.py`.
   - Declare any non-core parts under `extra_parts` (`bind`: `body`, `head`, `arm_R_upper`, `arm_L_upper`, `arm_R_lower`, `arm_L_lower`, or `jacket_lapel` with `follow`/`hx`/`vy`/`xpad_px`). `build_live2d.py` validates every config through `validate_rig_extensions()` and rejects undeclared non-core parts, invalid `ParamOutfit*` names, or alias collisions.
3. **Upper-Body Silhouette Archetypes:**
   - **Fitted sleeves** (sailor tops, blazers — e.g., Arona): standard 2-segment `arm_*_upper` + `arm_*_lower` with no extra torso overrides.
   - **Draped / oversized outer wear** (open jackets, cardigans, capes — e.g., Plana): make the **arm-motion-safe worn/inner look the default** (`0`), and expose the draped/loose silhouette as an `outfits` binary toggle (e.g., `coatDraped` on `ParamOutfitCoatDrape`) paired with `blocks_motions` so scene planners warn instead of clipping raised arms.
   - **Long / wide sleeves**: keep standard upper/lower articulation using `tuning.elbow` truncation/feathering and arm-reach clamps in `motion_params`.
4. **Pre-Upload Verification Checklist:**
   - Run `check_arm_geometry.py`, `validate_motions.py`, `verify_purismcore.mjs`, `tests/test_rig_guardrails.py`, and `tests/test_pipeline_clean_clone.sh` before uploading to `/live2d/<model>`.

### Extra outfits (binary drawable swaps & motion guards)

A character config may declare:
- `"extra_parts"`: data-driven deformer bindings (`body`, `head`, `arm_{R,L}_{upper,lower}`, `jacket_lapel`) for non-core drawables in `part_specs`.
- `"outfits": {"<alias>": {"param": "ParamOutfitX", "name": "...", "hide": [parts], "show": [parts], "blocks_motions": [motions]}}`.

`build_live2d.py` appends one extra `ParamOutfit*` parameter per outfit (`[0, 1]`, default `0`) after the 46 standard parameters and gates the listed parts' opacity using `OUTFIT_KEYS = [0.0, 0.49, 0.51, 1.0]` (step-switched at `0.5` so a fading expression never shows two half-transparent outfits). An `<alias>.exp3.json` (Overwrite, value `1`) is written and `make_config.py` lists the alias in `outfits` with `levels: [0, 1]` and optional `blocksMotions`, which `GET /info` and `GET /live2d/<model>` expose under `outfitMotionGuards` (`POST /scenes` emits `W_SCENE_OUTFIT_MOTION` warnings on conflicts). Parts of a swapped outfit use `extra_parts` to bind onto existing deformers (e.g. `torso_worn` -> `body`, `arm_*_upper_worn` -> `arm_*_upper`). Characters without `extra_parts`/`outfits` build with the pure 50-part core.

Plana uses this for her coat: the **worn** coat is the default look; expression `coatDraped` (weight `1`) switches back to the half-draped jacket (`jacket_front`/`torso_under`/draped upper arms/`body_torso`) and marks raised-arm motions (`hand_wave*`, `pointing*`) in `blocks_motions`. `verify_purismcore.mjs` checks outfit parameter bounds, `0`/`1` + `0.49`/`0.51` step behavior, and `blocksMotions` propagation.
