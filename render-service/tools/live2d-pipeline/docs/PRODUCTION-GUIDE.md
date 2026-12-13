# Live2D 角色制作流程：需要什么、怎么做、怎么省 Banana 3 请求次数

日期：2026-12-10　供以后复用和别的 agent/人试做。目录在 `render-service/tools/live2d-pipeline/`，安装与运行看同目录 `README.md`。
状态：流程已在阿罗娜、普拉娜两个角色上跑通并上线；**第 5 节“省次数”做法尚未实测，是待试方案**。

## 1. 这套东西做什么
输入一张角色正面全身立绘，输出能被本仓库 render service（PurismCore）渲染的 Live2D 模型包：`<Name>.moc3`、model3/cdi3/physics3、图集贴图、8+ 个动作、20 个表情。
不是 Cubism Editor 工程，不输出给官方 Cubism Core 用（官方 Web Core 5.1.0 / 6.0.1 在 `Model.fromMoc` 报 `RangeError: start offset of Float32Array should be a multiple of 4`，已测，未定位原因；本工具仅以仓库内附的 Core 为目标）。

## 2. 需要什么
**输入**
- 角色正面站姿全身立绘一张（做母版用）。
- `configs/<角色>.json`：`appearance`（外观文字描述）、`part_specs`（部件、绘制顺序、网格密度）、`tuning`（躯干保留区、袖子、表情位置等）、`motion_params`（指向动作的肩/肘值）、`hand_variants`。

**软件**
- Python ≥ 3.10（测试用 3.12）：`pip install -r requirements.txt`（`py-moc3`、`numpy`、`pillow`、`opencv-python-headless`）。
- Node ≥ 18（`scripts/verify_purismcore.mjs`；PurismCore 默认取本仓库 `render-service/live2d/Core/purismcore.js`，由脚本位置推算；环境变量 `LIVE2D_PURISM_CORE` 可覆盖，找不到会报错并提示）。
- **可选**（“拆件”和手形 QA 的 `--vlm` 才用到）：`gemini-api` 命令行 + Gemini 密钥，模型 `gemini-nano-banana-3`。密钥只从环境变量 `GEMINI_API_KEY`（或 `GEMINI_API_KEY_FILE` 指向的文件）读，命令用 `GEMINI_API_BIN` 可覆盖；**不要回显密钥**。编译和 Core 校验不需要它们；`check_hands.py --vlm` 另需直接提供 `GEMINI_API_KEY`。
- **可选**（看图验证）：`render_pose_sheet.py` / `render_peaks.py` / `check_hands.py` 是纯 Python 软件光栅化，只要 pillow/numpy；想在真浏览器里看，要自备 Chromium（软件 WebGL）和 ffmpeg，流水线本身不调用它们。
- 上传/渲染：render service 的 `render-client.py`（`upload-live2d`、`live2d-info`、`delete-live2d`）和它的密钥文件（只读文件，别打印内容）。

**完整袖子模式**是默认行为：`configs/<角色>.json` 不写 `full_sleeve` 也会走（合成源，默认参数）；`"full_sleeve": {"enabled": false}` 才退回旧袖。

## 3. 步骤（`scripts/run_pipeline.sh`，`LIVE2D_CHAR=<角色>`）
1. Banana 3 拆件（`scripts/banana_call.sh`，每次 2K、2:3、透明 PNG，thinking high）→ `extract_raw_images.py` 把响应里的 base64 图抽成 PNG。
2. `prepare_parts.py`：拆左右、锁定躯干、生成表情覆盖件。`gen_expression_parts.py` 用程序画表情线条（星星眼、螺旋眼、泪等）。
3. `make_full_sleeve_source.py` → `build_live2d.py` → `qa_full_sleeve.py`：先生成袖面源图，再打图集（2048/4096）、网格、变形器、虹膜遮罩，写 `.moc3`，最后跑袖子几何验收（翻面/边长比/共边点/镜像）。
4. `compile_motions.py` + `motion_lib/packs/*.py`：把归一化动作写成 motion3（标准参数表在 `motion_lib/rig_contract.py`）。
5. `make_config.py`、`validate_motions.py`、`verify_purismcore.mjs`。
6. `render_pose_sheet.py` / `render_peaks.py` / `check_hands.py`：不影响编译；实际交付前应看图检查。
7. 上传：`python3 render-client.py upload-live2d <模型名> <目录或zip> [--overwrite]`；覆盖线上模型前先备份线上目录。

## 4. 已踩过的坑（别重复）
- **半披外套 / 宽松袖穿模（Normalized Rig vs 服装扩展护栏）**：不要在 `build_live2d.py` 里按角色名硬编码特判，也不要修改 46 个核心 `STANDARD_PARAMS` 或 `motion_lib` 契约。按三类上身版型处理：
  - **贴身袖**（水手服/西装，如 Arona）：走标准 50 core parts 两段手臂。
  - **长/宽袖**（如 Plana 穿袖版）：用 `tuning.elbow` 截断淡入与 `motion_params` 收窄举臂幅度，并用 `check_arm_geometry.py` 检视 0°/60°/90°。
  - **半披外套/斗篷**：保持**不穿模的常服形态为默认服装（0）**；把额外的非核心部件声明在 `configs/<角色>.json` 的 `extra_parts`（`bind`: `body`/`head`/`arm_*_upper`/`arm_*_lower`/`jacket_lapel`），再通过 `outfits`（`ParamOutfit*` 在 0.5 阶跃切换 + `blocks_motions`）开放切换与动作冲突告警（`W_SCENE_OUTFIT_MOTION`）。
- **左右手/掌背**：静止系手指朝下，想让角色右手举起后“掌心朝观众、拇指朝身体中线”，下垂参考里拇指要在**外侧**；提示词写成“拇指靠身体”会得到手背/左手形。左手 = 右手整张水平翻转。用 `check_hands.py` 看裁图，**不要信 VLM 的左右手判断**（同图问两次答案会反）。
- **指向动作被 9:16 画面切掉指尖**：线上 Live2D 任务强制竖屏，手臂水平伸出会出画；改成斜上举（肩 0.60 / 肘 0.50 量级，具体见各角色 `motion_params`）。
- **look_left/right 不会回正**：它们 `hold_end`，末值留在 ∓21.9；已新增 `look_front`（头角度、身体、眼球三条恒 0，淡入过渡，不写死起始姿势，无口型曲线）。动作单上传：`PUT /live2d/<模型>/motions/look_front`。
- **长袖角色**：Banana 会把上袖做到手腕，需要在 `tuning.elbow` 里截断上臂、淡入下臂。
- **袖子一律走完整袖子模式**（`docs/FULL-SLEEVE.md`）：旧的「上袖 + 下袖各绑一个变形器」在肘部必有断口，弯到 90° 以上内侧还会翻面。新模型不要再手工调上下袖的重叠/淡入来遮缝；拆件时只需要保证上袖、前臂（和手）三层与母版配准，并留好整身原图作袖面取样依据。袖面**只能取样自原图/原拆件**，不得用生成模型另画一张袖子（纹样的周期、大小、到袖口的距离会对不上原设）；确需补图（例如袖口缺口）只做像素级修补，并在 FULL-SLEEVE.md 的素材来源表登记。
- **手臂层序要按姿势验，不要只验垂手**：整臂放到躯干后面（Arona）垂手无缝，但手/前臂举到胸前会被躯干盖掉；Plana 这类会双手交叠于身前的角色，前臂必须在躯干前、上臂在躯干后（`full_sleeve.draw_order.torso` < `cuff`），分层交界放在两层不重叠的行带。验收看一帧「前臂压在衣身上」，再用亮色背景看胸口有没有缝。
- **光脚**：配置 `appearance` 写什么，Banana 就画什么；需要鞋就要在描述里写并重拆腿脚。
- 已知效果短板（Plana 配置）：刘海盖眼则眼型表情只在另一只眼上可见；嘴很短则嘴形表情不明显。

## 5. 省 Banana 3 请求次数（待试，未实测）
**现状**：Plana 拆件共 9 次调用 + 1 次母版。其中头发（4 层）、脸部层（4 层）、手臂（3 层）已经是一次多张；身体、头脸、素脸参考、张嘴、闭嘴、无袖躯干各 1 次 1 张。每次都是整张画布（1664×2496），零件留在母版原位，所以对齐是“免费”的，代价是体积大（见第 6 节）。

**想法**：把多个零件**平铺**到一张图上，一次请求出一整组，而不是每个零件各占一整张画布、各调一次。

**好处（推测，未测）**：请求次数可能压到 1–3 次；零件放大后每个零件分到的像素更多；被遮挡的部分可以单独画完整。

**必须解决的问题**
1. **位置对齐丢失**：平铺后零件不在母版原位，要用定位点/腕点或配准把零件对回母版。手部拟合时配准做过（IoU 0.997、位移 0），所以可行；脸、头发这种大零件没试过。
2. **比例**：要记录每个零件相对母版的缩放，否则网格对不上。
3. **模型是否老实排版**：能否按固定格子排、不漏件、不重叠、不串色，没有数据。
4. **失败成本**：一整张出错就整张作废，坏格需要单独补。

**建议的验证顺序**
1. 先做 **2×2 手势拼图**：左右手各一格、两种手势（掌 / 指向），同视角、同腕宽、格间留白。
2. 切格 → 用**腕点**对齐母版贴回去（只切格只解决拆图，不解决对齐；不对齐举手时袖口会错位）。
3. 看四格里**几格能直接用**，坏格单补；判据：与现有已验收手形比较（`check_hands.py` 看图，左右手拇指方向必须对）。
4. 通过后再扩到头发、脸；每次都拿现有已验收零件当对照（IoU + 肉眼）。不通过就不改流水线。
5. 参考项目的做法：分组生成、按定位点对齐（langcore-live2d-studio 的 `process_rig.mjs` 和拆件指南）。它的脚本写死作者本机路径，只能借流程。

## 6. 体积与归档
- 工作区会很大：Plana 的 `parts_plana` 639MB，其中 Banana 原始响应 `*.raw.json` 477.8MB（base64 图，图已抽成 PNG，对流水线无用），零件 PNG 160.8MB（82 张，每张都是整画布，有效像素仅 0.0%–2.1%）。线上模型包只有 3–9MB（图集已把零件裁到实际大小）。
- 省法：原始 JSON 压缩留档或删除；零件 PNG 按包围盒裁剪并记录偏移（需实测不影响依赖整画布的步骤）。
- **复现要点**：只留提示词不够，Banana 3 下次不一定出同一套图。把验收过的零件图单独打包留档，仓库里记版本和 SHA-256；不要把整个工作副本放进 git。

## 7. 授权与仓库
- 角色图是同人/他人版权角色，模型贴图不进 git（render service README 也写着模型 never in git）。服务署名走 `LIVE2D_CREDIT` 或模型 config 的 `credit`，没配则兜底“模型: <名> (Live2D)”。
- 代码在本目录（`render-service/tools/live2d-pipeline/`）：只放脚本、配置、动作库、文档、合成样例；**不放素材、不放模型贴图、不放 Banana 原始响应**，数据目录用 `LIVE2D_WORK` 指到仓库外。不让部署渲染服务时自动跑制模。
- 通用性验证：`bash tests/test_pipeline_clean_clone.sh`（干净克隆 + 无 gemini-api、无 API key，用合成零件跑到 PurismCore 校验）。
