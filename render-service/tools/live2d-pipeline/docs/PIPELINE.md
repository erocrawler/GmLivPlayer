# Live2D pipeline (Arona / Plana / synthetic) — 流水线速查

选角色：`LIVE2D_CHAR=arona|plana|synthetic`（configs/<char>.json：name、parts_dir、dist_dir、verify_dir、part_specs(绘制顺序+网格)、accessories、tuning、motion_params）。`synthetic` 是不含第三方素材的合成样例（tests/make_synthetic_character.py）。
路径：代码/配置根 = 脚本所在目录的上一级（`LIVE2D_ROOT` 可覆盖）；数据（parts/dist/verify）根 = `LIVE2D_WORK`（默认同上；真角色请指到仓库外）。PurismCore 默认取 `../../live2d/Core/purismcore.js`（相对本目录），`LIVE2D_PURISM_CORE` 可覆盖。

流程：Banana3 拆件(scripts/banana_call.sh + extract_raw_images.py；**可选步骤**，要 gemini-api 和 GEMINI_API_KEY) -> prepare_parts.py(拆左右、锁定躯干、表情件) -> build_live2d.py(moc3) ->
compile_motions.py(motion_lib/packs/core_basics.py) -> make_config.py -> validate_motions.py -> verify_purismcore.mjs -> render_pose_sheet.py / render_peaks.py / check_hands.py。
一键：`LIVE2D_PY=<python> LIVE2D_CHAR=plana scripts/run_pipeline.sh [--prepare] [--visual]`。

**袖子（2026-12-13 起，新模型一律按「完整袖子模式」制作）**：每条手臂一张连续袖面直绑肩/肘/腕，不再用上下两段各自刚性的旧袖。流程里多了两步：`make_full_sleeve_source.py`（从角色自己的上袖/前臂图合成袖面源图，只补袖口缺口，**不重绘**）在 `build_live2d.py` 之前，`qa_full_sleeve.py`（0–110° 逐度翻面/边长比、共边点、左右镜像、朝向）在其之后。配置段 `configs/<char>.json` 的 `full_sleeve`（缺省即合成源 + 默认参数），规则、参数、验收清单和 Arona / Plana 两套实参见 [FULL-SLEEVE.md](FULL-SLEEVE.md)。原拆件丢失、只剩线上包时：`scripts/recover_parts_from_bundle.py` 从 moc3 + 图集还原零件和关键点，`scripts/compare_bundles.py` 核对重建结果。

手形（3 态）：`ParamHand{R|L}Form` ∈ [-1,1]：-1 张开手掌(hand_*_palm)、0 松弛(hand_*_open)、+1 指向(hand_*_point)。贴图来自 parts*/hands_v2/（gen/ 里是 Banana 原图、
refit_hands.sh 重新拼合；fit_hand.py：绿幕抠图→袖口内保留旧手腕像素→袖口外用新手）。

⚠ 左右手/掌背（2026-12-10 事故）：静止系里手指朝下。想让角色右手(画面左)举起后“掌心朝观众、拇指朝身体中线(画面右)”，
下垂参考系里拇指必须在【外侧】(画面左)；第一版提示词写成“拇指靠身体一侧”，结果是手背/左手形。左手=整张 gen 水平翻转后拼到左臂。
验证用 check_hands.py 看 6 个手形裁图（别信 VLM 的左右手判断，同一张图问两次答案会反）。

Plana 专属调参在 configs/plana.json tuning：躯干保留区、nose_cut_y、额头收边、sweat_pos、elbow(上臂截断+下臂淡入，因为 Banana 把上袖做到了手腕)、
motion_params(指向肩/肘；长袖手臂指向时指尖会出 9:16 画面)。肘部上下袖的接缝/翻面问题改由完整袖子模式解决（`full_sleeve`），`tuning.elbow` 只负责拆件阶段把「做到手腕的上袖」截断。build_live2d.py 里 angry 鼓腮按 head_face bbox 自动偏移/缩放（Arona 等价于恒等）。

---
> 完整的需求清单、踩坑、省 Banana 请求次数的方案（待试）和体积归档，见同目录 `PRODUCTION-GUIDE.md`。
