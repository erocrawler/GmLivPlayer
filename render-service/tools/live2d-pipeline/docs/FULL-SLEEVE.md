# 完整袖子模式（full-sleeve）

日期：2026-12-13（当晚按 Plana 上线版对齐重写）　适用：`render-service/tools/live2d-pipeline/` 里所有角色。**新模型一律按本模式制作**；`full_sleeve` 缺省值走合成源，但**层序必须显式写 `draw_order`（§6）**；`"full_sleeve": {"enabled": false}` 才退回旧的上下两段袖。

本文先讲是什么、为什么，再记录 Arona 的 arm6 → arm11 演进、Plana 双衣装的实际做法与它的素材来源（**重绘 + 参考，不是像素取样**，§4、§7）、标准流程与验收（含亮底、肘部余影、衣装切换自测）、参数表、已知问题，最后给出**可从仓库重建线上这一版**的复现命令（§13）。所有数值与 `scripts/full_sleeve.py`、`make_full_sleeve_source.py`、`qa_full_sleeve.py`、`configs/*.json` 一致（以代码为准）。

## 1. 它是什么

每条手臂一张**连续袖面**，一张网格，直接绑肩/肘/腕：

- 袖面网格在袖子自己的坐标系里生成：x 横跨袖宽、y 沿手臂，10 px 一格，只保留贴图有像素的格子（`window` 之内）。网格绑在肩变形器上，肘部弯曲写在网格的关键帧里（参数 `ParamArm{R,L}Elbow`，关键点 −1、−0.5、0、1/12 … 1）。
- 弯曲模型：`y ≤ −h` 随肩刚性；`y ≥ h` 绕肘刚性旋转；中间 `|y| < h` 用圆弧过渡；内侧用软限幅（`tanh`）防止翻面，外侧用「肘尖支撑」保持外侧体积。没有第二块袖子去「盖住」肘部缝，所以没有缝。
- 袖面在 `split_y`（或 layered 源的重叠带）处分成两个绘制块：**上臂块**（默认 do = 508/509）和**袖口块**（默认 do = 514/515，画在手之后、覆盖手腕）。两块共用同一个变形函数，共边点位置完全一致（误差 0）。
- 左臂 = 右臂的**几何镜像 + 三角形索引反绕**，**共用右袖的 UV**：左右永远是同一张贴图，不会各画一次。
- 手（`hand_*`）、腕变形器、手形三态与旧流程不变。

## 2. 为什么要换（旧做法的问题）

1. **上下袖分层**：上袖和下袖是两张图、各绑一个刚性变形器，肘部只能靠两层的羽化重叠遮缝。弯肘时两层绕不同枢轴转，重叠区必然裂开（Plana：肘部右缘一块半透明缺口；Arona：肘区断口）。
2. **内侧翻面**：旧权重在 110° 内侧三角形翻面（arm8 实测原权重 110° 内侧翻面）。
3. **袖面纹样与原设对不上**：袖面的花纹周期、大小、到袖口的距离必须和整身原图一致，否则和上衣纹理对不上（duo 2026-12-13 20:34：「需要原图参考，不然袖子和上衣纹理对不上」）。
4. **垂手时胸口斜缝**：袖子在胸口高度从衣身后方切到前方（前后层切换），两层交界正好落在胸口，出现一道斜切口（arm10 → arm11，duo 19:26 指出）。
5. **旧上袖层伸出前臂轮廓的残边**：弯肘后，上袖层原图末端那块柔和的半椭圆帽伸出前臂外，肘下缘挂着一块硬边 + 渐变的深色板片（§8、已知问题）。

## 3. 演进记录（Arona，2026-12-13，`tmp/arm6 … arm11`）

读数来自各目录的 `seam.py` / `qa.py` / `qa2.py`（0–110° 逐度共 111 档；「最短/最长边比」= 当前边长 / 静止边长，对所有三角形、所有档取极值；flips = 面积 ≤ 0 的三角形数）。下表「下段/上段」指该步里两个块各自的读数。

| 步骤 | 改了什么 | 为什么 | flips | 最短边比 | 最长边比 | 共边点（误差） |
|---|---|---|---|---|---|---|
| arm6 | 旧上袖 + 下袖 `alpha_composite` 成同一张袖面，一张网格；只做右臂；按 y = −110 分成肩端块（do 508）和腕端块（do 514），两块共用同一变形函数 | 去掉肘部两层各自刚性的断口；单层置后手腕会压住袖口、置前会挡领，所以仍分两块 | 0 / 0 | 0.186 / 0.208 | 1.162 / 1.063 | 11（0） |
| arm7 | 肘弯曲加「外侧支撑」`support = n·e^{it/2}·h·m·tan(t/4)·hold`，`hold = u(2−u)cos²(πy/2h)`，`u = (x−x0)/w` | 上一版 82.5° 时外侧 60 px 采样点半径只剩 0.22 px，外侧塌陷；改后关键形态保持 60 px | 0 / 0 | 0.186 / 0.208 | 2.141 / 1.415 | 11（0） |
| arm8 | 袖面源改为单张新袖面 `sleeve.png`（724×2172），网格坐标 → 贴图坐标用线性映射；加内侧软限幅 `x<−38 → −38+40·tanh((x+38)/40)`；加 `adj/offset` 轮廓拟合 | 原权重 110° 内侧翻面；新袖面比旧袖宽，需要拟合到身体轮廓 | 0 / 0 | 0.206 / 0.211 | 2.201 / 1.416 | 15（0） |
| arm9 | 左臂：几何镜像（`n = −i·v·m`、`t *= m`）+ 索引反绕 `[a,c,b,b,c,d]`，共用右袖 UV；左右各自按自己的枢轴绑 | 左右同步：纹样不能左右各画一次；三角纹镜像后朝向要和整身图一致 | 0 / 0（R、L 相同） | 0.210 / 0.268 | 2.063 / 1.416 | 11（0）×2 |
| arm10 | 重新按整身原图取样：`sprite` 映射改为 `(424,1080)+(.969,.247)·(3.05x, 3.06y)`，轮廓拟合重标定 | 恢复原画的蓝青渐变、稀疏浅色三角和蓬松袖型（旧版密集印花与原图周期/大小不符） | 0 / 0 | 0.209 / 0.215 | 2.195 / 1.465 | 18（0）×2 |
| arm11 | 分块线从 y = −110 移到 `split_y = 180`（袖口块只剩腕部）；`body_torso` 的绘制顺序从 510 改为 516，画在整条手臂和手之上，袖口块（514）仍覆盖手腕（511.5–512.7） | 垂手胸口斜缝来自前后层切换；只把缝挪到腕部会让袖片压到裙边，所以 Arona 当时改成整条手臂在衣身后（**这是 Arona 的权宜选择，不是通用规则**：它换来垂手无缝，代价是胸前交叉时手被躯干盖掉，见 §6、§9） | 0 / 0（袖口块 0.997–1.000 刚性） | 0.209（上段） | 2.195（上段） | 22（0）×2 |

其余状态：arm11 在 Arona 上垂手和左右挥手抽帧通过，**胸前交叉未验**（见 §9）。`full_sleeve.py` 在 Arona 配置下重放 arm11，`Arona.moc3`（747904 字节）与贴图逐字节相同（2026-12-13 回归）。

## 4. Plana 双衣装的实际做法（2026-12-13 上线版）

Plana 有两套外套状态（`ParamOutfitCoatDrape`，表情别名 `coatDraped`）：

| | 穿好外套（默认，参数 0） | 披外套（`coatDraped` = 1） |
|---|---|---|
| 袖面来源 | **新绘整袖** `sleeve.png`（**不入库**，仓库外 `<ARTIFACTS>/sleeve/plana/`；834 271 字节，sha256 `ccf4b70f…ef21a`，记在 `assets/plana/SLEEVE.sha256`；方法见 [SLEEVE-REDRAW.md](SLEEVE-REDRAW.md)）：2026-12-13 12:29 UTC 由图像生成工具出图，**参考的是 3090 上旧 Plana 的实机渲染画面**（不是整身原图——原拆件与原整身图都已丢，见 §7）。出图提示词没有保存（图像生成工具的内部调用，只留下了输出 PNG）。 | **保留原袖**：取自 12-10 旧线上包图集里的 `arm_R_upper` + `arm_R_lower`（`recover_parts_from_bundle.py` 从旧包还原），`layered` 源，不重绘 |
| 袖面源 | `source = "file"`（`configs/plana.json` → `full_sleeve.variants.arm_R_upper_worn`） | `source = "layered"`（上袖层 + 前臂层原图，`trim_upper_below = 0` 裁掉伸出前臂轮廓的残边 845 px） |
| 网格 | 一张整袖面，`split_y = 160` 分两个绘制块：上臂块 `arm_*_upper_worn`（do 508.5/509.5，bind `sleeve_R/L`）、袖口块 `arm_*_lower_worn`（do 514.5/515.5，bind `sleeve_cuff_R/L`，贴图同为 `arm_R_upper_worn`） | 上袖层 `arm_*_upper`（do 508/509）+ 前臂层 `arm_*_lower`（do 514/515），按原图羽化交叠 |
| 弯肘参数 | `h = 230`，`inner_soft = [−27, 32]`，`inner_soft_ramp_deg = 70`，`support_x = [−98, 190]` | `h = 200`，`inner_soft = [−40, 45]`，`inner_soft_ramp_deg = 110`，`support_x = [−98, 190]` |
| 衣身 | `torso_worn_under`(507.5) / `torso_worn`(510.2) | `torso_under`(507) / `body_torso`(510) / `jacket_front`(510.5) |

切换靠 `outfits.coatDraped`：参数 0→1 时 `hide`（`torso_worn_under`、`torso_worn`、`arm_*_upper_worn`、`arm_*_lower_worn`）全隐，`show`（`torso_under`、`body_torso`、`jacket_front`、`arm_*_upper`、`arm_*_lower`）全显，阶跃点在 0.5（`OUTFIT_KEYS = [0, 0.49, 0.51, 1]`），不会出现两套各半透明。`blocks_motions`：`hand_wave`、`hand_wave_left`、`pointing`、`pointing_left`（披外套时这些举臂动作会穿模，场景规划给 `W_SCENE_OUTFIT_MOTION` 警告）。

### 4.1 构建补丁（`8cfa2e7` 之后新增的代码）

| 文件 | 改动 |
|---|---|
| `scripts/full_sleeve.py` | `texture_config(name)`：按贴图名取 `full_sleeve.variants.<name>` 覆盖默认参数；`file` 源不再只限 `arm_R_upper`；`build_sleeve/rig` 带 `cfg/variant` 参数；`_frame(marks, cfg)`；`sleeve_L` / `sleeve_cuff_*` 绑定的零件自带的图集区域换成 4×4 空图（它们共用 `arm_R_upper_worn` 的贴图） |
| `scripts/build_live2d.py` | `ALLOWED_EXTRA_BINDS` 加 `sleeve_cuff_R/L`；`sleeve_*` / `sleeve_cuff_*` 分支按贴图名选 variant，`zone = "cuff"`（袖口块）或 `"upper"` |
| `scripts/qa_full_sleeve.py` | 共边检查只在同一 variant 的上臂块与袖口块之间做 |
| `scripts/verify_purismcore.mjs` | 手臂中立位包围盒检查认 `sleeve_cuff_*`；每个动作（含未列入 `seqSpecs` 的）取 0/¼/½/¾/1 五个时刻；逐动作、逐时刻核对每个衣装的 `hide/show` 门控（被 `blocks_motions` 挡住的动作只测参数 0） |
| `configs/plana.json` | `extra_parts` 增 `arm_R_lower_worn`、`arm_L_lower_worn`（`bind: sleeve_cuff_R/L`，`texture: arm_R_upper_worn`）；`part_specs` 增两项（do 514.5 / 515.5）；`outfits.coatDraped` 的 `hide/show` 各补袖口块；`full_sleeve.variants.arm_R_upper_worn`（上表） |
| `tests/test_full_sleeve.py` | Plana 配置断言改为四个袖片绑定 + 袖口块贴图 + variant 参数 |
| `scripts/prepare_dual_outfit_parts.py`（新） | 给每个 `sleeve_cuff_*` 零件复制 `clean/arm_<side>_lower.png` 作为它的 clean 件并写 bbox 进 `landmarks.json` |
| `scripts/repro_dual_outfit.sh`（新） | 从旧线上包 + 仓库外的 `sleeve.png` 一键重建并与线上哈希逐文件比对（§13）；贴图从仓库外取并校验 sha256 |
| `scripts/outfit_roundtrip.mjs`、`pose_sweep_check.py`、`elbow_edge_probe.py`、`sleeve_pixel_diff.py`、`smoke_outfit_switch.py`（新） | 验收脚本，见 §6 |
| `assets/plana/`、`assets/arona/`（新） | 袖面贴图的 sha256（`SLEEVE.sha256`，**图片不入库**）、固定的 `landmarks.json`、旧/新线上包的 sha256 清单、`PROVENANCE.md` |
| `scripts/extract_sleeve_from_bundle.py`、[SLEEVE-REDRAW.md](SLEEVE-REDRAW.md)（新） | 从线上包切出袖面作参考（**仅救援用**，不能当复现路径；复现的是模型包，不是重画袖图）；重绘提示词骨架、参考图要求、验收 |
| `tests/test_dual_outfit.py`（新） | 离线测试：素材 sha、清单、预处理脚本、复现脚本、往返检查脚本的用法错误 |

候选包的 `candidate-generator.patch`（12:48 版）与这些改动对 `8cfa2e7` 的 diff 完全一致（逐文件 `cmp`）。

## 5. 配置参数（`full_sleeve`，缺省值见 `full_sleeve.DEFAULTS`）

`full_sleeve.variants.<贴图名>` 里可以覆盖下表任一键（按贴图名取，目前 `source/file/frame/h/split_y/inner_soft/inner_soft_ramp_deg/support_x/trim_upper_below/repair_notch/draw_order` 已验证过；`y_range/x_range/window/profile` 沿用顶层值）。

| 键 | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | `false` = 旧上下袖 |
| `source` | `"composite"` | `composite`：前臂压上袖合成一张，在 `split_y` 切两块；`layered`：保留两层原图，各自一块，行区间重叠（`upper_end`、`cuff_start`）；`file`：`parts_dir/<file>` |
| `file`、`frame` | `sleeve.png`、`{"mode":"landmarks"}` | `file` 源的贴图映射：`{"origin":[x,y],"rot":[a,b],"scale":[sx,sy]}`，贴图 px = origin + (a+bi)·(x·sx + i·y·sy)；`landmarks` 模式 = 以右肘为原点、沿肩→腕方向的画布 1:1 映射 |
| `h` | 160 | 肘部过渡区半长（局部 y ∈ [−h, h]） |
| `split_y` | 180 | composite/file：上臂块与袖口块的分界（局部 y） |
| `upper_end`、`cuff_start` | 10000 / −10000 | layered：上臂块的结束行 / 袖口块的起始行；空格子由 alpha 窗口自动丢弃 |
| `y_range`、`x_range` | [−400, 430]、[−150, 150] | 网格范围（局部坐标，10 px 一格） |
| `window` | 30 | 贴图在格子周围 ±window px 内有 alpha 才保留该格 |
| `inner_soft` | [−38, 40] | `[knee, scale]`：`x < knee` 时 `x → knee + scale·tanh((x−knee)/scale)`，防内侧翻面 |
| `inner_soft_ramp_deg` | 0 | 0 = 软限幅始终开（静止也开，Arona 用）；> 0 = 随弯曲角度线性渐入，且只作用在过渡区（权重 cos²(πy/2h)），静止姿势保持原图轮廓、刚性前臂不被压缩（Plana 用 110） |
| `support_x` | [−83, 133] | 外侧肘尖支撑的 `[x0, 宽度]`，`u = (x − x0)/宽度` |
| `profile` | `null` | 轮廓拟合 `{"adj":[[y…],[v…]], "offset":[[y…],[v…]]}`，`x' = x·adj(y) + offset(y)`，分段线性，两条曲线各自的节点 |
| `elbow_deg` | [110, 25] | 键 +1 / −1 的弯曲角度 |
| `draw_order` | `{"upper":508,"cuff":514,"torso":516}` | 见 §6；左臂各 +1。**缺省 torso 516 是 Arona 的权宜值；新角色必须显式写，默认应 `torso < cuff`** |
| `stub_parts`、`stub_unused` | `[]`、`true` | 不再使用的原图（`arm_L_*`、`arm_R_lower`（非 layered）、`sleeve_L` 孪生）在图集里换成 4×4 空图；`stub_unused:false` 保留全部（与首版 Arona 字节兼容） |
| `trim_upper_below` | `null` | layered：局部 y 大于该值时，上袖层不得伸出前臂层轮廓（§8 第 2 条） |
| `repair_notch` | `true` | 是否补袖口缺口 |
| `skip_pieces` | `[]` | 调试：`["upper"]` / `["cuff"]` 不输出该块。环境变量 `LIVE2D_FULL_SLEEVE_OVERRIDE='{"skip_pieces":["cuff"]}'` 可临时覆盖配置做关层对比，正式构建不要设 |

## 6. 层序规则与验收

**不要把层序写成「整臂恒在衣身后」。** 规则是：**垂手时手臂在衣身后，胸前交叉 / 手举到胸前时前臂切到衣身前**，且切换过程不跳变。做法（Plana 的 `torso < cuff`）：

- 上臂块（do 508/509）在衣身（do 510）之后：垂手时上臂从外套下面出来，胸口没有前后层切换的斜缝；
- 袖口块（do 514/515）在衣身之前：前臂 / 袖口 / 手在交叉姿势里压在衣身上；
- 没有任何随参数切换层序的开关——手臂几何自己移动，哪一块与躯干重叠由位置决定，所以姿势连续变化时层序不会跳；
- 分块位置要避开与躯干重叠的行带，并且上、下块保留共边点（误差 0），防止露底。

「整臂在衣身后」（`torso > cuff`，Arona 现状：torso 516 > 袖口 514）只是垂手最稳的权宜选择：交叉 / 举到胸前时手会被躯干吃掉。**这是 Arona 的已知问题（§9），不是模板。**

验收（每个角色都要过，每条都要有读数或帧）：

1. **垂手**：胸口、腰线、外套 / 裙下摆无缝；亮底测试见 6 条。
2. **左右挥手**：峰值帧袖面连续，纹样不拉成梯形；手心完整。
3. **弯肘 90° 与 110°**：肘外侧体积不塌，内侧无翻面、无多出来的深色板片；放大看肘下缘（判据见 §8）。
4. **胸前交叉 / 手举到胸前：必须有一帧「前臂压在衣身上」**。离线判据：`scripts/pose_sweep_check.py <包目录> <输出目录>`——最后一帧「袖口块与躯干同时不透明、且合成色等于袖口块自己的颜色」的像素数 `forearm_over_body_px > 0`（整臂在衣身后的角色该值为 0，必须在报告里写明）。
5. **切换不跳变**：同一脚本逐步（默认 16 步，rest → 交叉）算相邻帧平均绝对差，`jump_ratio = max / median` 必须 ≤ 4（`JUMP_LIMIT`），层序一翻就是尖峰。Plana 上线版读数：穿好 1.21，披外套 1.19；交叉帧袖口压身像素 30 110（穿好）/ 85 434（披外套）。
6. **亮底测试**：把背景换成亮色（`scripts/preview` 的 `BG`，如 `#fff1a8`；离线版 `elbow_edge_probe.py` 默认就是亮底）渲垂手和交叉，看胸口有没有缝。**透底 = 覆盖 / 遮罩缺口**（网格没盖住、alpha 缺口），换绘制顺序补不了；**不透底只是袖边压错层**，才去调层序。纯 alpha 渲染（同脚本输出 `*_alpha.png`）用来把「贴图明暗」和「叠层 / 网格形状」分开：alpha 图里看到直边 / 多边形边 = 形状问题，与颜色无关。
7. **与原模型同姿势并排对照**；袖面 PNG 做像素 diff（§7）。
8. **衣装切换往返（爱丽丝 12-13 20:52 的「穿好 → 披着 → 穿好」）**：
   - 离线（必做，无需渲染机）：`node scripts/outfit_roundtrip.mjs <包>/<Name>.moc3 configs/<key>.json`——同一个模型实例上依次设 `P=0 → 1 → 0`，在 5 个弯肘值 × 左右共 10 组上断言：`hide` 件在 A 全显、B 全隐；`show` 件相反；**C（切回）与 A 的每个 drawable 不透明度和顶点逐位相同**，且每个状态至少有一个袖片可见。Plana 上线版输出：`default sleeves [arm_L_lower_worn,arm_L_upper_worn,arm_R_lower_worn,arm_R_upper_worn] -> switched [arm_L_lower,arm_L_upper,arm_R_lower,arm_R_upper] -> back [同默认]`，`OK: ... 10 bend/side combinations`。
   - 线上（可选，队列空闲时）：`RENDER_URL=… RENDER_KEY_FILE=… python3 scripts/smoke_outfit_switch.py Plana out.mp4`——一条 2.8 s（服务端实际 3.37 s）的静音场景：第 1、3 句默认衣装 + `hand_wave`，第 2 句 `expr: {coatDraped: 1}`；队列忙就退出码 3 不提交。再按 0.5/0.9/1.3（穿好 + 挥手）、1.7/2.1（披外套）、2.5/2.9（切回穿好）抽帧人工看：切回后是新袖，不是旧袖残留。

## 7. 素材来源、重绘与「原图参考」的界线

两种来源，**不要混着写**：

| 类别 | 做法 | 验收判据（像素 diff） |
|---|---|---|
| **取样**（resample） | 袖面像素来自原整身图 / 原拆件 / 线上图集，只做网格重排、轮廓裁边、像素级修补（闭运算 + `cv2.inpaint`）。Plana **披外套款**上袖 / 前臂层（取自线上图集） | 袖面贴图与原图对应区域对齐做 diff：**大面积近乎逐像素一致**（`scripts/sleeve_pixel_diff.py`：`frac_within_8` 高、差异图只有边缘线） |
| **重绘**（regenerate） | 图像生成工具按参考图画整张袖面，之后只做 `frame` 映射。Plana **穿好外套款** `sleeve.png`（不入库，sha256 见 `assets/plana/SLEEVE.sha256`）；Arona `sleeve.png`（不入库，`assets/arona/SLEEVE.sha256`，724×2172，12-13 11:21 UTC 出图，提示词未留存；旧版文档写作「整身原图重新取样 / 出图」，但整身原图不在仓库也不在本机工作区，无法复核，本版按「重绘」记录） | 折痕高光**系统性对不上**：有色差环带、线稿描边消失或位置不同。这不算错，但**必须有参考图**，且验收看接缝（肩 / 袖口锚点纹理与明暗对得上、图案尺度连续）而不是逐像素 |

**本次 diff（Plana 穿好外套，新绘 vs 旧线上袖，同机位、只画 `arm_R_*`，`sleeve_pixel_diff.py`，结果留档于 `memory/2026-12-13.md`）：** 静止（肘 0）：双方不透明 68 116 px，平均绝对差 11.58/255，`frac_within_8` = 0.432，`frac_within_24` = 0.832；仅旧袖有 21 535 px、仅新袖 1 897 px（旧袖更宽更短，且带肘下缘板片）；弯肘 0.82：平均 11.01，0.444 / 0.847。看 `diff.png` / `signed.png`：褶皱与高光走向整体不同，旧袖有黑色外轮廓线，新袖没有——**结论：这是重绘，不是取样**；对数值的正确读法是「重绘 + 参考 = 轮廓、衣料色、袖口位置相近，细节不同」，不能用它证明与原图一致。

**参考图的真实情况（要如实写，别美化）：** 普拉娜这一版重绘用的参考是**旧模型的实机截图**，不是整身原图（原拆件和原整身图在迁机时丢失）。因此：袖面与上衣的纹理对齐只能对「旧实机画面」负责；要对原整身图验收，需要找回整身原图后重做一次 diff。没有保存出图提示词和参考图 → **下次必须把提示词、参考图路径与 sha256 一起入库**（放 `assets/<char>/PROVENANCE.md`）。

生成模型的使用范围：拆件阶段（Banana，`scripts/banana_call.sh`、`docs/agy_prompts.md`）与整袖重绘阶段（本节）。**流水线脚本本身（`full_sleeve.py`、`make_full_sleeve_source.py`、`build_live2d.py`）不调用任何生成模型**；需要补图只做像素级修补，并在下表登记。

| 层 | 来源 | 本流程的处理 |
|---|---|---|
| Plana `arm_R_upper_worn`（穿好外套款整袖） | `sleeve.png`（仓库外，`assets/plana/SLEEVE.sha256`），生成工具重绘，参考旧实机画面 | `source = file`，`frame` 映射（§12）；左袖共用右袖贴图 |
| Plana `arm_R_upper`（披外套款上袖） | 2026-12-10 Banana 3 拆件，经 `prepare_parts.py tuning.elbow`，现取自旧线上包图集 | `layered`，裁掉肘线以下 845 px 外伸残边，不补像素 |
| Plana `arm_R_lower`（前臂 + 袖口，披外套款） | 同上，`tuning.elbow.lower_fade` 顶端淡入烘进 alpha | 原样使用，不改 |
| Plana `arm_*_lower_worn`（穿好外套款袖口块） | **没有自己的图**：贴图是 `arm_R_upper_worn`（新绘整袖）的 `split_y` 以下部分；其 clean 件是 `arm_*_lower.png` 的字节复制，只用于占位和 bbox | `prepare_dual_outfit_parts.py` |
| Arona `sleeve.png` | `sleeve.png`（仓库外，`assets/arona/SLEEVE.sha256`），重绘 | `source = file`，`frame`、`profile` 映射 |
| 左侧各层 | 不使用，共用右袖贴图 | 图集里换成 4×4 空图（`stub_unused`） |


## 8. 肘部「额外影子」：判据与本次结论

**判据（先分清是哪一类，再动手）**：

| 现象 | 原因 | 怎么确认 |
|---|---|---|
| **直边 / 多边形边**，纯 alpha 渲染里也看得见 | 遮罩或网格残片、重复图层、网格格子裁出的硬边 | `elbow_edge_probe.py … --only '^arm_R_'`，看 `*_alpha.png`；形状与颜色无关 |
| **柔边渐变**，纯 alpha 里是渐隐带 | 原图烘焙的阴影 / 羽化帽被变形带偏 | 同上；对照肘 0° 的同机位——0° 直臂时不出现、弯肘才出现，说明是变形把被盖住的部分拉出来了 |
| 换绘制顺序能消失 | 层序问题 | 亮底下不透底才是层序问题；透底是覆盖缺口，换顺序没用 |

方法：**0° 直臂与弯肘同机位对照**；**纯 alpha 渲染**（爱丽丝的 A/B 小坑：新袖换上后余边消失，也可能是新 PNG 透明轮廓变了；所以只看袖面 drawable 的 alpha，把贴图明暗和叠层分开）；只画袖片（`--only '^arm_R_'`），避免头发、躯干把边遮住。离线软光栅，不占渲染机。

**本次读数（线上包 = 候选包，哈希一致；弯肘 0.82，同机位 `crop 40,860,700,1260`，对照旧线上包）：**

- **旧包（两套衣装都有）**：弯肘时肘下缘出现一块**硬边直线多边形 + 柔边渐隐带**的板片（纯 alpha 里就在）；0° 直臂没有。成因是旧上袖层末端的柔和半椭圆帽伸出前臂轮廓、再被矩形网格裁切——**不是单一的「烘焙阴影」**，同时有柔边（贴图 alpha）和直边（网格裁边）。
- **新包 · 穿好外套（新绘整袖）**：轮廓平滑，纯 alpha 没有板片、没有渐隐带——**结案**。
- **新包 · 披外套（保留原袖）**：板片已消失（`trim_upper_below = 0` 裁掉 845 px），**但肘下缘还剩一小段锯齿边**（约 10–15 px 宽、一二十 px 高，画布 1664 宽下约 1%），上臂块与袖口块的 alpha 边缘都有阶梯状锯齿（单独只画 `arm_R_upper` / `arm_R_lower` 都能看到）。不是板片、不是渐变阴影；**成因未最终确认**，怀疑是格子（10 px）+ `window` 对贴图边缘的取舍加上裁边后的像素台阶被外侧 1.7× 拉伸放大。**列入已知问题 KI-1**，线上版带着它。

被证伪的说法（保留原文，防止走回头路）：①「换新袖后余边消失 = 旧贴图烘焙阴影；还在原位 = 遮罩 / 网格残片」——**二分法不成立**：旧板片同时含柔边和直边，新袖里两类都消失，披外套款又剩下第三类（边缘锯齿）。②「同一个余边在新袖试装里还在」（muse 12-13 20:55 的问法）——穿好外套款不在；披外套款剩的是锯齿而不是原来那块。

## 9. 已知问题与没验的

- **KI-1 披外套款肘下缘锯齿**（§8）：约 10–15 px 阶梯边。修复方向（未做，需 duo 决定）：①给 layered 源图 alpha 外沿补 1–2 格并做 3 px 羽化；②把 `trim` 之后的 alpha 做小半径开闭运算；③也重绘披外套款整袖。验收用 `elbow_edge_probe.py --only '^arm_R_'`。
- **KI-2 Arona 胸前交叉未验，且按 torso 516 手会被躯干盖掉**：改成 `torso < cuff` 的分层并重做 §6 的全套验收后才能关闭。
- **KI-3 Plana 穿好款袖面没有旧袖的黑色外轮廓线**（披外套款有）：两套衣装的袖子线稿风格不一致；是否补描边需 duo 决定。
- **KI-4 重绘的参考图与提示词没有留存**（§7）：袖面对「整身原图」的对齐无法复核，只对旧实机画面负责。
- 圆弧过渡模型不含肘尖鼓包；`h` 越大肘越圆。内侧软限幅会压缩贴图（Plana 披外套款 110° 最短边比 0.298），花纹密的袖子要看放大帧。
- 肩参数 > 0.63 与身体大角度倾斜叠加抬臂、`nod` / `look_*` 与抬臂叠加：未逐帧验。
- 左右共用右袖贴图会丢掉原图里的左右细微差异（Plana 披外套款左右袖 alpha IoU 0.953–0.968，重叠区平均 RGB 差 9–10/255）。要保留差异就给左臂单独的贴图（需要扩展 `texture`），本模式不支持。
- 只剩线上包、原零件丢失时：`recover_parts_from_bundle.py` 的重建与原包最大位置差 ≤ 3 px；**取整边界会差 1 px**（Plana `shoulder_L_pivot` 719 vs 线上 720，导致 moc3 字节不同，所以 `assets/plana/landmarks.json` 固定了线上值）。

## 10. 新模型 checklist

1. 拆件：上袖、前臂（、手）三层与母版配准，**保留整身原图**；`landmarks.json` 有肩 / 肘 / 腕枢轴。
2. **显式写 `draw_order`**（上臂 508、前臂 514、**衣身 510，即 `torso < cuff`**）；只有「手臂永远在躯干轮廓之外活动」且验收报告写明时才用 `torso > cuff`。
3. 整袖贴图：**重绘就必须带参考图**（整身原图 + 现有袖口 / 上衣局部），把提示词、参考图路径与 sha256 写进 `assets/<char>/PROVENANCE.md`，PNG **不入库**：放仓库外 `<ARTIFACTS>/sleeve/<char>/sleeve.png`，`sha256sum` 写进 `assets/<char>/SLEEVE.sha256`；提示词骨架与验收见 [SLEEVE-REDRAW.md](SLEEVE-REDRAW.md)。
4. 写 `full_sleeve`（多衣装用 `variants`），先默认参数；`make_full_sleeve_source.py` → 构建 → `qa_full_sleeve.py`。
5. 读数过线：111 档 flips = 0、最短边比 ≥ 0.15、最长边比 ≤ 2.5、共边点误差 0、镜像 / 朝向 OK。
6. §6 的 8 项验收逐条过：垂手亮底、挥手、弯肘 90°/110°、**交叉帧前臂压在衣身上**、切换不跳变、**衣装往返**。
7. §8 的肘部余影：0° 与弯肘各一帧 + 纯 alpha，结论写进报告。
8. 袖面 PNG 与原图 / 旧袖做像素 diff（§7），把读数写进文档。
9. 登记素材来源（§7 表）；入库 `SLEEVE.sha256`、固定的 `landmarks.json`、新旧包 sha256 清单（`assets/<char>/`）；**不提交 PNG / moc3 / 贴图图集 / npz**。
10. 用 `scripts/repro_dual_outfit.sh`（或单衣装等价流程）从干净目录重建一遍，与线上包逐文件比哈希。

## 11. 常见坑

- 分层袖口必须采样 `arm_R_lower`；合成或单图源才与上袖使用相同图集区域。几何扫描和 Core 加载可以同时通过而 UV 仍取错；应在挥手、弯肘峰值确认袖口覆盖手腕。
- 只验垂手：整臂在衣身后的布局在胸前交叉时手会消失（Plana 首版 arm11 层序直接套用，交叉帧手不见了，才改成 `torso < cuff`）。
- 软限幅在静止姿势也生效会把原图轮廓压进去（`inner_soft_ramp_deg > 0` 解决）；限幅不限制 y 会把刚性前臂也压扁（现只作用在过渡区）。
- 质量统计要只看有像素的三角形（`solid` 标记），网格边缘的空格子在内侧限幅下比值很小，没有意义。
- 上袖层原图末端是柔和的半椭圆帽，静止时藏在前臂层下面；弯肘后伸出前臂轮廓的部分会在肘下缘挂成一块深色半透明板（Plana 线上旧版就有）。`trim_upper_below` 去掉，裁边会留下小锯齿（KI-1）。
- 左右镜像后必须核对朝向：用位置空间与 UV 空间的三角形面积符号乘积，右臂全相同、左臂全相反（`qa_full_sleeve.py` 已查）。
- `LIVE2D_FULL_SLEEVE_OVERRIDE` 只用于排查；构建出来的包会带着覆盖后的网格，别拿去部署。
- 多衣装只验默认衣装：披外套款的袖口块 `arm_*_lower` 必须在 `outfits.*.show` 里、穿好款的 `arm_*_lower_worn` 在 `hide` 里，否则切换后两套袖口同时显示；`verify_purismcore.mjs` 的门控检查和 `outfit_roundtrip.mjs` 都会拦。
- 「线上哈希对上候选包」只证明包发对了，不证明能从仓库重建；重建要看 §13 的逐文件比对。

## 12. 角色参数表（Arona / Plana）

| | Arona | Plana · 穿好外套（默认，variant `arm_R_upper_worn`） | Plana · 披外套（顶层） |
|---|---|---|---|
| `source` | `file`（`sleeve.png`，724×2172，重绘） | `file`（`sleeve.png`，重绘） | `layered`（上袖层 + 前臂层，原图像素） |
| `frame` | origin (424, 1080)，rot (0.969, 0.247)，scale (3.05, 3.06) | origin (385, 1110)，rot (0.971, 0.24)，scale (3.0, 2.8) | `landmarks`（画布 1:1，原点右肘） |
| `h` / `split_y` | 160 / 180 | 230 / 160 | 200 / —（layered：全行重叠） |
| `y_range` / `x_range` | [−400, 370] / [−150, 150] | 默认 [−400, 430] / [−150, 150] | 同左 |
| `inner_soft` / `ramp` | [−38, 40] / 0（始终开） | [−27, 32] / 70 | [−40, 45] / 110 |
| `support_x` | [−83, 133] | [−98, 190] | [−98, 190]（袖宽 x ∈ [−98, +92]） |
| `profile` | adj 节点 y = −300 … 270 取 .92 .94 1.04 1.08 1.03 .98 1.03 1.08；offset 节点 y = −300 … 275 取 −19 −9 −4 0 2 0 −10 −18 | 无 | 无 |
| `draw_order` upper/cuff/torso | 508 / 514 / **516**（整臂在衣身后，KI-2） | 508 / 514 / **510**（实际件 508.5 / 514.5，衣身 510.2） | 508 / 514 / **510** |
| `trim_upper_below` / `repair_notch` | — | — / false | 0 / false |
| `stub_unused` | false | 默认 true | 默认 true |
| 枢轴（px） | 见 `parts/landmarks.json` | 肩 R(680,719) L(983,720)；肘 R(611,1041) L(1053,1041)；腕 R(516,1360) L(1147,1359)（由旧线上包姿势反解，`assets/plana/landmarks.json` 固定） | 同左 |
| 几何读数（0–110° 111 档，`qa_full_sleeve.py`） | flips 0；上段最短 / 最长边比 0.209 / 2.195；共边点 22（误差 0） | flips 0；上臂块 0.484 / 1.775，袖口块 0.420 / 1.445；共边 19 点（y = 160，误差 0）；镜像残差 0.23 / 0.30 px | flips 0；上臂块 0.328 / 1.761，袖口块 0.298 / 1.761；共边 284 点（y = −100…90，误差 0）；镜像残差 0.18 / 0.29 px |
| Core 门控 | — | 47 参数、58 drawable、9 动作、21 表情、6 组合；每个衣装 × 每个动作 × 5 个时刻 | 同左 |

## 13. 复现命令与线上包清单

**环境（本次复现用的）**：Docker 镜像 `astrbot-derived:p7-366b2cfd`（ID 366b2cfd927f）：Python 3.12.15、numpy 2.5.4、Pillow 12.3.0、opencv-python-headless 5.0.0.93、py-moc3 0.1.0（PYTHONPATH 提供；不在镜像的系统 site-packages 里，留档于 `<ARTIFACTS>/tools/py-moc3-pkg`，或 `pip install py-moc3==0.1.0`）、Node v24.22.0、PurismCore 1.1.0（仓库内）。PNG 字节取决于 Pillow / zlib 版本；换环境后贴图哈希若变，比较解码后的像素，不要当成构建错。

**线上包与备份包**（3090 `/workspace/plana-render/player/Resources/Plana`；备份在 `/workspace/plana-render/plana-before-sleeve-lrygg8/Plana`；清单全文在 `assets/plana/`）：

| 文件 | 旧包（上线前备份，`SHA256SUMS.before-sleeve`） | 新包（2026-12-13 上线，`SHA256SUMS.online-20261213`，36 个文件） |
|---|---|---|
| `Plana.moc3` | `9741bd679ee9f241180bb7db278736117424b0a5159d7b2def0168918fbb3637`（569 536 B） | `f1005082c85006171d37ca12a7d7caf847e829441d509af2203a03fa990ae236`（3 940 352 B） |
| `Plana.4096/texture_00.png` | `6802ba9719cc232c94f6491b4b1b2d388a2cbd266cb96f3e037ff275482a5386` | `0fde05a031c3276072c72602536dfc1cb0e22cf3489115bcc04b9d77c41750b7` |
| `Plana.model3.json` | `488542321523dd6483e5aa01ae3f9033c2f6f8297a27ccd97256e0fd4d0403f5` | `a9170b35653a8b0184ae763e981b8caf4aac43bf768595f6409179da1613ce4b` |
| `Plana.config.json` | `f261a9d261de40d82c41c0a603524f9667b544545166c7ea2aecceb867d9102e` | `988145da4dbe15e61108328b6afd86b4c08796432fe14a9170e32bc36ab930a1` |

全部 36 / 39 个文件的哈希以 `assets/plana/SHA256SUMS.*` 为准（旧包清单 39 行含服务端写的 `.uploaded_*.json` 和 `.bak` 配置，新包清单只列模型文件；线上目录另有 `.uploaded_model.json`，不在清单内）。

**输入**：①旧线上包目录（只读 `Plana.moc3` 和 `Plana.4096/texture_00.png`，哈希见上表；本机留档 `tmp/plana-sleeve-20261213/src/Plana-online`，与 3090 备份逐文件相同）；②仓库外的 `sleeve.png`（`<ARTIFACTS>/sleeve/plana/sleeve.png`，sha256 以 `assets/plana/SLEEVE.sha256` 校验，不对退出码 3）、仓库里的 `assets/plana/landmarks.json`、`configs/plana.json`、全部 `scripts/`、`motion_lib/`。

```bash
P=<repo>/render-service/tools/live2d-pipeline
# 在装好 numpy / pillow / opencv / py-moc3 的 Python 3.12 + Node 环境里（或 §13 的镜像里）：
LIVE2D_PY=python3 bash "$P/scripts/repro_dual_outfit.sh" plana <旧线上包目录> <空的工作目录> [--sleeve <sleeve.png>]
# 退出码 0 = 36 个文件的 sha256 与 assets/plana/SHA256SUMS.online-20261213 逐一相同；末行 "files differing: 0"
```

脚本做的事：`recover_parts_from_bundle.py` 还原零件 → 用 `assets/plana/landmarks.json` 覆盖还原出的 landmarks（固定线上值）→ 复制（已校验 sha256 的）`sleeve.png` → `prepare_dual_outfit_parts.py` → `make_full_sleeve_source.py` → `build_live2d.py` → `qa_full_sleeve.py` → `compile_motions.py` → `make_config.py` → `validate_motions.py` → `verify_purismcore.mjs` → 逐文件比哈希。

**复现实测（2026-12-13，镜像见上，干净目录）**：
- 第一次（没有固定 landmarks）：36 个文件里 **35 个逐字节相同，`Plana.moc3` 不同**（`ffe0d9d63165…` vs 线上 `f1005082c850…`，同为 3 940 352 B）。原因：从旧包反解的 `shoulder_L_pivot` 落在 x.5 取整边界，当前 numpy 取整成 719，线上构建用的是 720；贴图、model3、config、全部动作与表情都相同。**假设「差异来自时间戳 / 压缩」被证伪**——贴图哈希一致，压缩不是原因。
- 固定 `assets/plana/landmarks.json`（`shoulder_L_pivot = [983, 720]`）后第二次：**36 / 36 逐字节相同，`files differing: 0`**，`qa_full_sleeve.py` RESULT: PASS，`validate_motions.py` OK，`verify_purismcore.mjs` 21 表情 + 6 组合通过。
- 对照：同一输出目录与候选包 `production-candidate/`（`candidate-generator.patch` 之后的构建）逐文件一致。

其他命令：

```bash
# 离线测试（合成袖面 + 素材 / 清单 / 预处理 / 复现脚本检查）
python3.12 -m unittest "$P/tests/test_full_sleeve.py" "$P/tests/test_dual_outfit.py" "$P/tests/test_rig_guardrails.py"
# 衣装往返 / 交叉不跳变 / 肘部余影 / 像素 diff（都是离线软光栅或 Core 评估）
node "$P/scripts/outfit_roundtrip.mjs" <包>/Plana.moc3 "$P/configs/plana.json"
python3 "$P/scripts/pose_sweep_check.py" <包目录> <输出目录>
python3 "$P/scripts/elbow_edge_probe.py" <包目录> <输出目录> --only '^arm_R_'
python3 "$P/scripts/sleeve_pixel_diff.py" <新包目录> <参考包目录> <输出目录>
# 线上冒烟（渲染队列空闲时；key 只读文件，不打印）
RENDER_URL=https://<host> RENDER_KEY_FILE=<key 文件> python3 "$P/scripts/smoke_outfit_switch.py" Plana out.mp4

# 渲染验收（渲染机上，见 scripts/preview/preview_on_host.sh 的头注释）
RENDER_SSH="-p <port> root@<host>" RIG=<rig 目录> "$P/scripts/preview/preview_on_host.sh" "$WORK/dist" Plana sleeve1
```

预览用的渲染机环境：`render-live2d-layer.html` 页面、Chromium、`fixed.js`（播放器核心 bundle，加了一行 `drawables.vertexPositions *= 0.75` 防止挥手出框；`render_preview.cjs` 在运行时注入）。预览不改线上服务；部署另行授权：先留完整线上包 $BACKUP，使用 `python3 render-client.py upload-live2d Plana "$WORK/dist/Plana" --overwrite`；回滚使用 `python3 render-client.py upload-live2d Plana "$BACKUP" --overwrite`。上传与回滚后分别用 `python3 render-client.py live2d-info Plana` 检查，并按 §6 第 8 条的线上冒烟走一遍。
