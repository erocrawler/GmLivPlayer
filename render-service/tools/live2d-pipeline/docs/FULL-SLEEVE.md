# 完整袖子模式（full-sleeve）

日期：2026-12-13　适用：`render-service/tools/live2d-pipeline/` 里所有角色。**新模型一律按本模式制作**；配置里不写 `full_sleeve` 也走本模式（合成源、默认参数），`"full_sleeve": {"enabled": false}` 才退回旧的上下两段袖。

本文先讲是什么、为什么，再记录 arm6 → arm11 每一步改了什么和实测读数，然后给标准流程、参数、层序规则、验收清单，以及 Arona / Plana 两个角色的实参。所有参数名、默认值、阈值与 `scripts/full_sleeve.py`、`make_full_sleeve_source.py`、`qa_full_sleeve.py` 一致（以代码为准）。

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
3. **袖面纹样自由重画对不上原设**：生成模型重画的袖子「看着顺眼」，但花纹的周期、大小、到袖口的距离与整身原图不一致。袖面必须取样自原图/原拆件（见 §7）。
4. **垂手时胸口斜缝**：袖子在胸口高度从衣身后方切到前方（前后层切换），两层交界正好落在胸口，出现一道斜切口（arm10 → arm11，duo 2026-12-13 19:26 指出）。

## 3. 演进记录（Arona，2026-12-13，`tmp/arm6 … arm11`）

读数来自各目录的 `seam.py` / `qa.py` / `qa2.py`（0–110° 逐度共 111 档；「最短/最长边比」= 当前边长 / 静止边长，对所有三角形、所有档取极值；flips = 面积 ≤ 0 的三角形数）。下表「下段/上段」指该步里两个块各自的读数。

| 步骤 | 改了什么 | 为什么 | flips | 最短边比 | 最长边比 | 共边点（误差） |
|---|---|---|---|---|---|---|
| arm6 | 旧上袖 + 下袖 `alpha_composite` 成同一张袖面，一张网格；只做右臂；按 y = −110 分成肩端块（do 508）和腕端块（do 514），两块共用同一变形函数 | 去掉肘部两层各自刚性的断口；单层置后手腕会压住袖口、置前会挡领，所以仍分两块 | 0 / 0 | 0.186 / 0.208 | 1.162 / 1.063 | 11（0） |
| arm7 | 肘弯曲加「外侧支撑」`support = n·e^{it/2}·h·m·tan(t/4)·hold`，`hold = u(2−u)cos²(πy/2h)`，`u = (x−x0)/w` | 上一版 82.5° 时外侧 60 px 采样点半径只剩 0.22 px，外侧塌陷；改后关键形态保持 60 px | 0 / 0 | 0.186 / 0.208 | 2.141 / 1.415 | 11（0） |
| arm8 | 袖面源改为单张新袖面 `sleeve.png`（724×2172），网格坐标 → 贴图坐标用线性映射；加内侧软限幅 `x<−38 → −38+40·tanh((x+38)/40)`；加 `adj/offset` 轮廓拟合 | 原权重 110° 内侧翻面；新袖面比旧袖宽，需要拟合到身体轮廓 | 0 / 0 | 0.206 / 0.211 | 2.201 / 1.416 | 15（0） |
| arm9 | 左臂：几何镜像（`n = −i·v·m`、`t *= m`）+ 索引反绕 `[a,c,b,b,c,d]`，共用右袖 UV；左右各自按自己的枢轴绑 | 左右同步：纹样不能左右各画一次；三角纹镜像后朝向要和整身图一致 | 0 / 0（R、L 相同） | 0.210 / 0.268 | 2.063 / 1.416 | 11（0）×2 |
| arm10 | 重新按整身原图取样：`sprite` 映射改为 `(424,1080)+(.969,.247)·(3.05x, 3.06y)`，轮廓拟合重标定 | 恢复原画的蓝青渐变、稀疏浅色三角和蓬松袖型（旧版密集印花与原图周期/大小不符） | 0 / 0 | 0.209 / 0.215 | 2.195 / 1.465 | 18（0）×2 |
| arm11 | 分块线从 y = −110 移到 `split_y = 180`（袖口块只剩腕部）；`body_torso` 的绘制顺序从 510 改为 516，画在整条手臂和手之上，袖口块（514）仍覆盖手腕（511.5–512.7） | 垂手胸口斜缝来自前后层切换；只把缝挪到腕部会让袖片压到裙边，所以改成整条手臂在衣身后 | 0 / 0（袖口块 0.997–1.000 刚性） | 0.209（上段） | 2.195（上段） | 22（0）×2 |

其余状态：arm11 在 Arona 上垂手和左右挥手抽帧通过，**胸前交叉未验**（见 §9）。`full_sleeve.py` 在 Arona 配置下重放 arm11，`Arona.moc3`（747904 字节）与贴图逐字节相同（2026-12-13 回归）。

## 4. 标准制作流程

输入（每个角色）：

- `parts/clean/arm_R_upper.png`、`arm_R_lower.png`（以及每个额外服装的上袖，如 `arm_R_upper_worn.png`）：全画布 RGBA，与母版配准；`parts/landmarks.json` 里的肩/肘/腕枢轴（`shoulder_*_pivot` / `elbow_*_pivot` / `wrist_*_pivot`）。或者：一张从**整身原图**裁出的单张袖面 `parts/sleeve.png`（`source = "file"`，必须同时给 `frame`）。
- 整身原图（对照用）：袖面的花纹、周期、大小、到袖口的距离以它为准。

步骤：

1. **取样与锚点**。袖面纹理只来自原图/原拆件。`source = "file"` 时，用整身原图裁出袖面，量原图里花纹的周期、大小、到袖口的距离，锁两个锚点（袖口、肩部）再取样，不是整袖重画；镜像后核对三角（或其它花纹）朝向与整身图一致。`source = "composite"/"layered"` 时直接用角色自己的上袖/前臂图。
2. **生成源图**：`LIVE2D_CHAR=<key> python3 scripts/make_full_sleeve_source.py`。composite：前臂压在上袖上合成一张；layered：保留上袖层和前臂层各自的原图，只给上袖层补袖口缺口（闭运算半径 15 px，仅在两层重叠带 ±40 行内，用邻域像素 `cv2.inpaint` 填色，**不调用任何生成模型**）；可选 `trim_upper_below` 去掉上袖层伸出前臂轮廓之外的残边（见 §5、§8）。脚本打印每张源图补了多少像素。
3. **写配置** `configs/<key>.json` 的 `full_sleeve`（§5）。先用默认参数跑一遍，再按 QA 读数调：软限幅、`h`、支撑区间、分块位置。
4. **构建**：`scripts/build_live2d.py`（或 `run_pipeline.sh`，已含 1、2、构建、QA 步）。袖面外的附加部件（外套款的上袖等）在 `extra_parts` 里用 `"bind": "sleeve_R" / "sleeve_L"`，`"texture"` 指向要用的右袖贴图（左孪生用同一张右袖图）。
5. **几何验收** `scripts/qa_full_sleeve.py`（`run_pipeline.sh` 已接入，失败即退出 1）：0–110° 逐度共 111 档（外加 −25° 键）无翻面；最短边比 ≥ 0.15、最长边比 ≤ 2.5（`--min-ratio/--max-ratio` 可调）；共边点误差 = 0；左右共用 UV、同网格、朝向相反；左右几何残差。再跑 `verify_purismcore.mjs`（Core 载入、层序、手臂中立位包围盒）。
6. **抽帧验收**（§6 清单）：浏览器实渲，垂手、左右挥手、弯肘 90°、胸前交叉/手举到胸前，各一组放大帧，加一次亮底。
7. **与原模型对照**：同姿势、同镜头渲原模型再渲新模型，并排放大看。

## 5. 配置参数（`full_sleeve`，缺省值见 `full_sleeve.DEFAULTS`）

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
| `draw_order` | `{"upper":508,"cuff":514,"torso":516}` | 见 §6；左臂各 +1 |
| `stub_parts`、`stub_unused` | `[]`、`true` | 不再使用的原图（`arm_L_*`、`arm_R_lower`（非 layered）、`sleeve_L` 孪生）在图集里换成 4×4 空图；`stub_unused:false` 保留全部（与首版 Arona 字节兼容） |
| `trim_upper_below` | `null` | layered：局部 y 大于该值时，上袖层不得伸出前臂层轮廓（§8 第 2 条） |
| `repair_notch` | `true` | 是否补袖口缺口 |
| `skip_pieces` | `[]` | 调试：`["upper"]` / `["cuff"]` 不输出该块。环境变量 `LIVE2D_FULL_SLEEVE_OVERRIDE='{"skip_pieces":["cuff"]}'` 可临时覆盖配置做关层对比，正式构建不要设 |

## 6. 层序规则与验收

**不要写成「整臂恒在衣身后」**。有两种合法布局，由 `draw_order.torso` 与 `cuff` 的大小决定：

- **整臂在衣身后**（`torso > cuff`，Arona：torso 516 > 袖口 514）：袖子不在身前后切换，垂手没有缝；代价是手/前臂举到胸前（或双手交叠）时被躯干盖掉。适用于手臂永远在躯干轮廓之外活动的角色。
- **上臂在衣身后、前臂在衣身前**（`torso < cuff`，Plana：torso 510 < 袖口 514）：垂手在衣身后（上臂从外套下出来），胸前交叉 / 手举到胸前时前臂压在衣身上。可见分层交界应避开与躯干重叠的行带；上袖与前臂仍应保留贴图重叠，防止露底。Plana 用 layered 源，上袖层 / 前臂层按原图的羽化交叠（前臂层顶端有 80 px 淡入）交界，没有任何参数切换，所以**切换姿势不会跳变**。

怎么选分层位置：`make_full_sleeve_source.py` 之外，可以用 §4 第 6 步的实渲对比；也可以按行统计袖面与躯干图的重叠（Plana worn：局部 y ∈ [−20, 220) 与躯干零重叠，上臂块在此之上、袖口块在此之下）。

验收（每个角色都要过）：

1. 垂手：胸口、腰线、外套/裙下摆无缝（亮底测试，见下）。
2. 左右挥手：峰值帧袖面连续，纹样不拉成梯形；手心完整。
3. 弯肘 90° 与 110°：肘外侧体积不塌，内侧无翻面、无多出来的深色板片；放大看肘下缘。
4. **胸前交叉/手举到胸前**：必须有一帧**前臂压在衣身上**；整臂在衣身后的角色要在报告里写明这一帧手被躯干吃掉。
5. 过渡：垂手 → 交叉姿势逐帧看，层序不跳变。
6. **亮底测试**：把背景换成亮色（`scripts/preview` 的 `BG`，如 `#fff1a8`）渲垂手和交叉，看胸口有没有缝。**透底 = 覆盖/遮罩缺口**（网格没盖住、alpha 缺口），换绘制顺序补不了；**不透底只是袖边压错层**，才去调层序。
7. 与原模型同姿势并排对照（§4 第 7 步）。

## 7. 素材来源与「不重绘」规则

- 袖面只能取样自原图/原拆件。生成模型（Banana / Nano Banana 等）只在**拆件阶段**用于产出零件，完整袖子模式本身不调用任何生成模型。
- 需要补图时只做像素级修补（闭运算 + `cv2.inpaint`），在下表登记补了多少像素。
- 左右共用右袖贴图：右袖是唯一来源，左袖不单独生成。

| 层 | 来源 | 是否生成模型 | 本流程的处理 |
|---|---|---|---|
| Arona `sleeve.png`（`source=file`） | 整身原图重新取样/出图（2026-12-13 19:2x，主会话） | 是（出图步骤，不属本流程脚本；提示词与参数不在仓库） | 原样使用；`frame`/`profile` 把它映射到网格 |
| Plana `arm_R_upper`（披外套款上袖） | 2026-12-10 Banana 3 拆件「上袖 + 下袖 + 手」（提示词：`docs/agy_prompts.md`「上下臂和手」；`scripts/banana_call.sh`），再经 `prepare_parts.py` 的 `tuning.elbow`（半椭圆截断 + 淡入，纯像素运算） | 是（拆件时） | 取自线上包的图集（原拆件已不在），不填补像素，裁掉肘线以下 845 px 外伸残边 |
| Plana `arm_R_upper_worn`（穿好外套款上袖） | 2026-12-11 Banana 3「穿好外套」w2 上袖（输入 = 母版 + duo 的穿好参考图） | 是（拆件时） | 同上，裁掉 679 px 外伸残边 |
| Plana `arm_R_lower`（前臂 + 袖口） | 2026-12-10 Banana 3 拆件，`tuning.elbow.lower_fade` 的顶端淡入烘进 alpha | 是（拆件时） | 原样使用，不改 |
| Plana 左侧各层 | 不使用，共用右袖贴图 | — | 图集里换成 4×4 空图 |

## 8. 角色参数表

| | Arona | Plana |
|---|---|---|
| `source` | `file`（`parts/sleeve.png`，724×2172，整身原图袖面） | `layered`（自己的上袖层 + 前臂层，原图像素） |
| `frame` | origin (424, 1080)，rot (0.969, 0.247)，scale (3.05, 3.06) | `landmarks`（画布 1:1，原点右肘） |
| `h` / `split_y` | 160 / 180 | 200 / —（layered：全行重叠） |
| `y_range` / `x_range` | [−400, 370] / [−150, 150] | 默认 [−400, 430] / [−150, 150] |
| `inner_soft` / `ramp` | [−38, 40] / 0（始终开） | [−40, 45] / 110（随弯曲渐入，只在过渡区） |
| `support_x` | [−83, 133] | [−98, 190]（Plana 袖宽 x ∈ [−98, +92]） |
| `profile` | adj 节点 y = −300 … 270 取 .92 .94 1.04 1.08 1.03 .98 1.03 1.08；offset 节点 y = −300 … 275 取 −19 −9 −4 0 2 0 −10 −18 | 无（贴图即原图轮廓） |
| `draw_order` upper/cuff/torso | 508 / 514 / **516**（整臂在衣身后） | 508 / 514 / **510**（上臂在后、前臂在前） |
| 额外服装 | 无 | `arm_*_upper_worn` → `sleeve_R/L`，贴图 `arm_R_upper_worn`；`outfits.coatDraped` 切换披外套款 |
| `trim_upper_below` / `repair_notch` | — | 0 / false |
| 枢轴（px） | 见 `parts/landmarks.json` | 肩 R(680,719) L(983,719)；肘 R(611,1041) L(1053,1041)；腕 R(516,1360) L(1147,1359)（由线上包姿势反解） |
| 几何读数（0–110° 111 档） | flips 0；上段最短/最长边比 0.209 / 2.195；共边点 22（误差 0） | flips 0；最短/最长边比 0.298 / 1.761（穿好款上袖 0.356 / 1.761）；两侧各有披外套 284 点、穿好外套 300 点，最大误差 0；镜像残差 0.18–0.29 px |

## 9. 已知限制与没验的

- **Arona 胸前交叉/手举到胸前：未验，且按当前层序（torso 516）手和前臂会被躯干盖掉**。要支持就改成 Plana 那种 `torso < cuff` 的分层，并重新做 §6 的全套验收。
- 圆弧过渡模型不含肘尖鼓包；`h` 越大肘越圆。内侧软限幅会压缩贴图（Plana 110° 最短边比 0.298），花纹密的袖子要看放大帧。
- 肩参数 > 0.63 与身体大角度倾斜叠加抬臂、`nod`/`look_*` 与抬臂叠加：未逐帧验。
- 左右共用右袖贴图会丢掉原图里的左右细微差异（Plana 左右袖 alpha IoU 0.953–0.968，重叠区平均 RGB 差 9–10/255）。要保留差异就给左臂单独的贴图（需要扩展 `texture`），本模式不支持。
- 只剩线上包、原零件丢失时：`recover_parts_from_bundle.py` 的重建与原包最大位置差 ≤ 3 px（Plana，6 种姿势），图集字节不同（重新打包）。

## 10. 新模型 checklist

1. 拆件：上袖、前臂（、手）三层与母版配准，保留整身原图；`landmarks.json` 有肩/肘/腕枢轴。
2. 选布局：角色会不会双手交叠/举手到胸前？会 → `torso < cuff`（layered 或 composite，分层放在不重叠带）；不会 → 整臂在衣身后。
3. 写 `full_sleeve`，先默认参数；`make_full_sleeve_source.py` → 构建 → `qa_full_sleeve.py`。
4. 读数过线：111 档 flips = 0、最短边比 ≥ 0.15、最长边比 ≤ 2.5、共边点误差 0、镜像/朝向 OK。
5. 实渲抽帧：垂手、左右挥手、弯肘 90°/110°、胸前交叉（前臂压在衣身上）、亮底垂手；放大看胸口、肘下缘、袖口、下摆。
6. 与原模型（若有）并排对照；有多余半透明残边就按 §8 `trim_upper_below` 处理。
7. 登记素材来源（§7 表）；不提交母图、贴图、npz（`.gitignore` 已排除数据目录）。

## 11. 常见坑

- 分层袖口必须采样 `arm_R_lower`；合成或单图源才与上袖使用相同图集区域。几何扫描和 Core 加载可以同时通过而 UV 仍取错；应在挥手、弯肘峰值确认袖口覆盖手腕。

- 只验垂手：整臂在衣身后的布局在胸前交叉时手会消失（Plana 首版 arm11 层序直接套用，交叉帧手不见了，才改成 `torso < cuff`）。
- 软限幅在静止姿势也生效会把原图轮廓压进去（`inner_soft_ramp_deg > 0` 解决）；限幅不限制 y 会把刚性前臂也压扁（现只作用在过渡区）。
- 质量统计要只看有像素的三角形（`solid` 标记），网格边缘的空格子在内侧限幅下比值很小，没有意义。
- 上袖层原图末端是柔和的半椭圆帽，静止时藏在前臂层下面；弯肘后伸出前臂轮廓的部分会在肘下缘挂成一块深色半透明板（Plana 线上原版就有，首版新包把补缺口的像素也加在了这里，更明显）。`trim_upper_below` 去掉。
- 左右镜像后必须核对朝向：用位置空间与 UV 空间的三角形面积符号乘积，右臂全相同、左臂全相反（`qa_full_sleeve.py` 已查）。
- `LIVE2D_FULL_SLEEVE_OVERRIDE` 只用于排查；构建出来的包会带着覆盖后的网格，别拿去部署。

## 12. 复现命令

```bash
P=<repo>/render-service/tools/live2d-pipeline
# 离线测试（合成袖面，无角色素材）
python3.12 -m unittest "$P/tests/test_full_sleeve.py"
# 完整流程（合成角色）
LIVE2D_WORK=$WORK LIVE2D_CHAR=synthetic LIVE2D_PY=$PY bash "$P/scripts/run_pipeline.sh"

# 只有已备份的线上包时重建 Plana（零件由包还原）：
python3 "$P/scripts/recover_parts_from_bundle.py" <线上 Plana 包目录> "$WORK/parts_plana"
export LIVE2D_WORK=$WORK LIVE2D_CHAR=plana
python3 "$P/scripts/make_full_sleeve_source.py"
python3 "$P/scripts/build_live2d.py"
python3 "$P/scripts/qa_full_sleeve.py"
python3 "$P/motion_lib/compile_motions.py" "$WORK/dist/Plana" && python3 "$P/scripts/make_config.py" \
  && python3 "$P/motion_lib/validate_motions.py" "$WORK/dist/Plana" && node "$P/scripts/verify_purismcore.mjs"
python3 "$P/scripts/compare_bundles.py" <线上 Plana 包目录> "$WORK/dist/Plana"   # 比较未改部件；左右袖几何本来就不同

# 渲染验收（渲染机上，见 scripts/preview/preview_on_host.sh 的头注释）
RENDER_SSH="-p <port> root@<host>" RIG=<rig 目录> "$P/scripts/preview/preview_on_host.sh" "$WORK/dist" Plana sleeve1
```

预览用的渲染机环境：`render-live2d-layer.html` 页面、Chromium、`fixed.js`（播放器核心 bundle，加了一行 `drawables.vertexPositions *= 0.75` 防止挥手出框；`render_preview.cjs` 在运行时注入）。预览不改线上服务；部署另行授权：先留完整线上包 $BACKUP，使用 `python3 render-client.py upload-live2d Plana "$WORK/dist/Plana" --overwrite`；回滚使用 `python3 render-client.py upload-live2d Plana "$BACKUP" --overwrite`。上传与回滚后分别用 `python3 render-client.py live2d-info Plana` 检查。
