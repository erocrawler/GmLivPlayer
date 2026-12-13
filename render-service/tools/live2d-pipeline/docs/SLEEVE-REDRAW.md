# 整袖贴图（sleeve sheet）：怎么得到、怎么复现、怎么重画

> 约定（duo，2026-12-14）：**图片不进库，进库的是可复现的方法。** `sleeve.png`（整袖贴图）是美术产物，`*.png` 被
> `.gitignore` 忽略，不入库。仓库里留下的是：本文、`assets/<char>/SLEEVE.sha256`（贴图 sha256）、`assets/<char>/PROVENANCE.md`
> （来源与已知缺口）、`SHA256SUMS.*`（旧/新线上包清单）、`assets/plana/landmarks.json`（固定线上值）、
> `scripts/extract_sleeve_from_bundle.py`（从线上包里把袖面切出来）、`scripts/repro_dual_outfit.sh`（重建 + 比哈希）。

## 1. 贴图原件放哪（仓库外）

| 角色 | 文件 | 尺寸 / 模式 | sha256 | 字节数 |
|---|---|---|---|---|
| Plana（穿好外套款 `arm_R_upper_worn`） | `<ARTIFACTS>/sleeve/plana/sleeve.png` | 724×2172 RGBA | `ccf4b70faf42e408453b588755afdc1f85d82e2fed37c70a6dce5091632ef21a` | 834 271 |
| Arona（`source = file`） | `<ARTIFACTS>/sleeve/arona/sleeve.png` | 724×2172 RGBA | `26f850087ef2fe0493dbbf0441d536289fe48e6012e77de583858025bb7c0bc2` | 729 528 |

`<ARTIFACTS>` = 环境变量 `LIVE2D_ARTIFACTS`，缺省 `$HOME/arona-repos/artifacts`（duo 的主机上就是这个目录；还放着旧包
`plana/Plana-before-sleeve/` 与线上包 `plana/Plana-online-20261213/`，整目录哈希在 `<ARTIFACTS>/SHA256SUMS.artifacts`）。
**这个目录不在 git 里，换机器需要人把它拷过去**；`repro_dual_outfit.sh` 会校验 sha256，不对就退出码 3。

## 2. 袖面是怎么得到的（照实写，未留存的就是未留存）

| 项 | Plana `sleeve.png` | Arona `sleeve.png` |
|---|---|---|
| 来源类别 | **重绘**（图像生成工具出图，不是线上图集像素取样） | **重绘** |
| 出图时间 | 2026-12-13 12:29 UTC | 2026-12-13 11:21 UTC |
| 生成工具 / 模型 | 当时的「图像生成工具」（输出文件名 `codex-image-generation-2---9e3c307c-…png`）；**具体模型名与版本未留存** | 同上（`…---d9eeef1f-…png`），**未留存** |
| 提示词 | **未留存** | **未留存** |
| 参考图 | 旧 Plana 的**实机渲染截图**（3090 上的旧线上包渲染画面）；不是整身原图（原拆件和整身原图在迁机时丢失）。**截图文件本身未留存** | **未留存**；整身原图不在仓库也不在本机 |
| 参数（seed、采样、强度等） | **未留存** | **未留存** |
| 输出分辨率 | 724×2172（3:1） | 724×2172 |
| 之后的处理 | 无像素级修改；`configs/plana.json` → `full_sleeve.variants.arm_R_upper_worn` 的 `frame {origin [385,1110], rot [0.971,0.24], scale [3.0,2.8]}` 映射进画布，`split_y = 160`，左袖共用右袖贴图 | `configs/arona.json` 的 `frame`/`profile` |
| 与旧袖的像素 diff | 平均绝对差 11.58/255，`frac_within_8` 0.432（见 FULL-SLEEVE.md §7）：是重绘，不是取样 | 无原图可 diff |

> 上表「未留存」的项**不能事后补**。下一次重绘必须按 §4 把提示词、参考图（文件 + sha256）、参数一并存进
> `<ARTIFACTS>/sleeve/<char>/redraw-<日期>/`，并把摘要写进 `assets/<char>/PROVENANCE.md`。

## 3. 复现线上包（Plana）

> **复现的是模型包，不是重新画出那张袖图。** 袖图是一次性的重绘产物（§2：提示词、参考图、参数均未留存），本流程不会、也不能「复现」它；
> 它做的是：给定**留底的旧包**和**库外留存、带 sha256 的袖图**，把线上 Plana 包逐文件重建出来（36 个文件哈希全部一致）。
> 复现输入必须是留底的旧包（`<ARTIFACTS>/sleeve/plana/Plana-before-sleeve/`）与库外袖图（`<ARTIFACTS>/sleeve/plana/sleeve.png`，sha256 见 §1 与
> `assets/plana/SLEEVE.sha256`），**不能**用 `scripts/extract_sleeve_from_bundle.py` 从线上包切出的袖面来代替。

```bash
# 需要人提供两样：① 旧线上包目录（moc3 + 4096 图集，哈希见 assets/plana/SHA256SUMS.before-sleeve：
#   Plana.moc3 9741bd67…、Plana.4096/texture_00.png 6802ba97…）；② sleeve.png（上表 sha256）
LIVE2D_PY=python3 scripts/repro_dual_outfit.sh plana <旧线上包目录> <空的工作目录> [--sleeve <sleeve.png>]
# 退出码 0 = 36 个文件与 assets/plana/SHA256SUMS.online-20261213 逐一 sha256 相同；末行 "files differing: 0"
# 退出码 3 = sleeve.png 缺失或 sha256 不符；4 = 旧包的 moc3/图集与清单不符
```

环境见 FULL-SLEEVE.md §13（Python 3.12 + numpy/Pillow/opencv/py-moc3 + Node ≥ 18；PNG 字节取决于 Pillow/zlib 版本）。py-moc3 0.1.0 不在系统 site-packages 里：`pip install py-moc3==0.1.0`，或用仓库外留档 `<ARTIFACTS>/tools/py-moc3-pkg` 加进 `PYTHONPATH`。
**Arona 复现不了**：没有它改动前的线上包清单（`SHA256SUMS.before-sleeve` 不存在），也没有 Arona 的 landmarks 固定值；
只有 `sleeve.png` 的 sha256 与构建配置，能重建「同配置的新包」，但没有逐文件比对的基准。

## 4. 给新模型重画一张袖面（可跑通的路径）

**A. 取参考（从线上包切出现有袖面）**

> **仅救援用：** `scripts/extract_sleeve_from_bundle.py` 只用来给重绘当参考、或在袖图原件丢失时抢救。从线上包切出袖面、再用它重建线上包，是**自证**
> （输出由输入决定，哈希自然对得上），**不能当复现路径**；复现输入必须是留底的旧包与库外袖图（带 sha256），见 §3。

```bash
python3 scripts/extract_sleeve_from_bundle.py <char> <线上包目录> <仓库外输出目录>
# 产出 <part>.atlas.png（图集原始矩形）、<part>.canvas.png（贴回画布并按 landmarks bbox 裁出）、extract.json（裁剪坐标 + sha256）
```
实测（2026-12-13，线上 Plana 包 vs 原 `sleeve.png`）：`arm_R_upper_worn.atlas.png`（723×1639）就是整袖贴图左上角那一块——alpha 逐像素相同，RGB 99.0 % 像素完全相同，可见像素平均 |ΔRGB| 0.55/255（p99 23，打包时半透明边缘被重新量化）；袖口块在另一个 drawable（`arm_R_lower_worn`）的图集矩形里。所以它是重绘的**可靠参考**和「新包确实含这个袖」的证据，但**不是 `sleeve.png` 的字节**，也没有在脚本里拼回整张；要逐字节重建线上包，仍然需要 `sleeve.png` 原件（§1，sha256 校验）。

**B. 重绘提示词骨架（填空，不要省略任何一项，整段存档）**

```
Task: redraw ONE continuous sleeve sheet for a 2D character rig (Live2D full-sleeve mode), RGBA, transparent background.
Reference images: (1) <整身原图或旧实机截图，写文件名+sha256>  (2) <袖口 / 上衣局部特写，同上>
Layout: sleeve hangs straight down, shoulder seam at the top edge, cuff at the bottom, aspect 1:3 (target <W>x<H>, e.g. 724x2172),
        sleeve centered, no hand, no body, no background, no cast shadow, no outline glow.
Keep from the reference: fabric colour <…>, trim / button / cuff design <…>, line weight <…>, shading direction <光源方向>.
Pattern direction: <纹样/折痕沿袖长方向走向，写明>.  Orientation: this is the character's RIGHT sleeve seen from the front
        (viewer's left); the left sleeve is the mirror image of this sheet.
Do not: add gradients across the seam, change the cuff design, redraw the shoulder shape.
```
存档内容：模型名与版本、完整提示词、参考图文件+sha256、参数（seed / 强度 / 采样步数）、出图时间、输出文件 sha256。

**C. 验收（不是逐像素，是接缝与朝向）**

1. 肩部锚点：袖面顶边的纹理与明暗对得上上衣肩缝，图案尺度连续（垂手亮底渲染看）。
2. 袖口锚点：袖口块（`*_lower_worn`，`split_y` 以下）与手腕处衔接，袖口设计、颜色与参考一致。
3. 纹样走向：折痕/纹样沿袖长，弯肘 90°/110° 不出现翻面。
4. 镜像朝向：右袖直接用，左袖为镜像；确认镜像后袖口扣子/徽记朝向合理（`scripts/preview` 的并排对照）。
5. 脚本读数：`qa_full_sleeve.py` 111 档 flips = 0、最短边比 ≥ 0.15、最长边比 ≤ 2.5、共边点误差 0、镜像/朝向 OK；
   `verify_purismcore.mjs`、`outfit_roundtrip.mjs`、`pose_sweep_check.py` 通过（FULL-SLEEVE.md §6、§13）。
6. 与旧袖做像素 diff（`sleeve_pixel_diff.py`），读数记进 PROVENANCE。

**D. 登记**：把 `sleeve.png` 放进 `<ARTIFACTS>/sleeve/<char>/`，`sha256sum sleeve.png > assets/<char>/SLEEVE.sha256`，
PROVENANCE 补全 §2 那张表；线上包上线后把旧/新包清单存成 `SHA256SUMS.before-sleeve` / `SHA256SUMS.online-<日期>`，
并用 `repro_dual_outfit.sh` 从干净目录重建一次比哈希。
