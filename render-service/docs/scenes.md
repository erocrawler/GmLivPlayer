# POST /scenes —— VRM 多角色同屏对话（arona-scene/1，MVP）

> 一个 Chromium、一个 WebGL 渲染器、一个相机、一个 Scene，里面站 1–4 个 VRM 角色；每个角色有自己的口型、表情、走位和动作；说话人高亮、名牌、单条混音音轨。
> `/jobs` 一字不改；`/scenes` 与它共用素材上传（`PUT /assets/...`）、`/info`、队列与资源门槛、署名、ffmpeg 封装。
> 状态：**MVP，已在本机软渲染（Mesa llvmpipe）离线验证，未在 3090 实测、未部署。**

## 1. 它是什么 / 不是什么

| 是 | 不是（MVP 不做） |
|---|---|
| 仅 VRM（`backend` 只能是 `vrm`，别的 → `E_SCENE_BACKEND_MIX`） | LivLiv / Live2D 角色（它们的页面互不兼容，仍走 `/jobs`） |
| 1–4 个角色同屏，布局模板 `solo / duo-lr / trio / quad / custom` | 5–6 人 |
| 房间里的镜头：视角 / 视角时间线（硬切或过渡）/ 跟随走位 / 框住某个角色（`focus`）/ 按说话人自动特写（`camera.mode:"speaker"`），见 3.5；平面背景固定镜头 | 平面背景的镜头推拉/平移（**仅房间**）、按内容的"反应镜头" |
| 一次一个人说话；时间轴重叠 → `E_SCENE_OVERLAP_LIMIT` 报错 | 抢话（重叠对白） |
| 平面背景（纯色/已上传图片）或共享 3D 房间 `bg3d` | `filter` 的别的预设（目前只有 `blue-night`）；滤镜不处理名牌 |
| `filter` 滤镜（`blue-night`，与 `/jobs` 同一份 `fx.js` 和同名同范围字段，平面和房间都有），见 3.6 | |
| 名牌（DOM 覆盖层，随截图一起出） | 字幕烧录（仍由阿罗娜侧后期烧） |
| 每人独立走位及 VRMA 轨道 | 寻路、碰撞、自动避开家具 |
| **说话时扭头互看**（`lookAt` / `timeline[].to`，见 3.4；可选，缺省关闭） | 眼神接触的精确控制（眼球只做少量跟随） |

## 2. 端点

| 方法 路径 | 作用 |
|---|---|
| `POST /scenes/validate` | 干跑：校验 + 解析后的计划（帧数、站位、每句起止、估算耗时/显存/门槛）。**不排队、不占资源（也不看静默时段，如果开了的话）。** |
| `POST /scenes` | 校验 → 门槛 → 排队（与 `/jobs` 共用一个队列，≤5，一次跑一个）。202 返回 `{id,state,plan}` |
| `GET /scenes/<id>` | `{state: queued/running/done/error, progress, frames, videoSec, renderSec, renderer, bytes, actors[], credit, warnings[], error, code, textures, bg3d?, room?}` |
| `GET /scenes/<id>/video.mp4` | 成片（`done` 后） |
| `GET /info` | 旧字段**原样不变**；新增 `scenes` 块：schema、backends、maxActors、layouts、canvasPresets、overlap、camera（`modes`、范围、`viewTimeline`、`focus`/`follow`、`speaker` 默认值；**对象**，不是最初版本的数组）、filter（预设、字段、强度范围）、quiet、vram（门槛公式与每个模型的估算 MiB） |

鉴权头与 `/jobs` 相同（`x-render-key`）。

## 3. 请求体 `arona-scene/1`

**未知键一律 400（`E_SCENE_SCHEMA`），不会静默失效。**

| 路径 | 类型/范围 | 默认 | 说明 |
|---|---|---|---|
| `schema` | `"arona-scene/1"` | 必填 | |
| `canvas` | `{orientation?, width?, height?, fps?}` | 横屏 1280×720、24 fps | 要么给 `orientation:"landscape"/"portrait"`（1280×720 / 720×1280），要么 `width`+`height`（64–2048，像素≤2.2e6）；`fps` **整数** 1–30（7.3 这类小数 → `E_SCENE_SCHEMA`，路径 `canvas.fps`）。宽≥高选横屏站位表，否则竖屏表 |
| `pre` / `post` | 0–10 s | 0.6 / 1.0 | 首句前/末句后的静默（同 `/jobs`） |
| `background` | `{color:"#rrggbb"}` 或 `{image:"<已上传 bg 素材>"}` 或 `{bg3d:"arona_room.glb"}` | `#20222b` | 三选一；房间见 `/info.bg3d` |
| `layout.template` | `solo / duo-lr / trio / quad / custom` | 按人数：1→solo 2→duo-lr 3→trio 4→quad | `custom` 每个 actor 必须给 `pos` |
| `layout.overrides.<actorId>` | `{cx, footY, h, z, face, scale, plate}` | — | 覆盖模板里该角色的站位 |
| `actors[]` | 1–4 个 | 必填 | 见下 |
| `actors[].id` | `^[a-z][a-z0-9_]{0,19}$` | 必填 | 唯一 |
| `actors[].vrm` | `/info.vrmModels` 的键（带后缀） | 必填 | 同一个文件可以出现多次（各自独立加载） |
| `actors[].name` | ≤24 字 | = id | 名牌文字 |
| `actors[].slot` | 整数，1 = 最左 | 按顺序补空位 | 模板槽位 |
| `actors[].pos` | `{cx, footY, h, z?, face?, plate?}` | — | 自定义站位（画布比例：`cx` 水平中心；`footY` 脚线，自上而下；`h` 全身高占画布高；`z` 层，大者在前）。`face` 只能是 `left/right/camera`，`plate` 只能是 `above/below`，其他值 → `E_SCENE_SCHEMA`（路径 `actors[i].pos.face` / `.plate`；以前会被静默当默认值） |
| `actors[].face` | `left / right / camera` | 模板给 | 朝向（绕 y 轴 ∓22°） |
| `actors[].scale` | 0.3–2 | 1 | |
| `actors[].idle` | bool | `true` | 呼吸/眨眼/摆动（复用单人页面的待机，各角色随机相位互不同步） |
| `actors[].expr` | `{表情id: 0–1}` | `{}` | 默认表情，校验于该模型的 `/info` 表情表 |
| `actors[].move` | `[{t,x?,y?,z?,yaw?,ease?,at?}]` | 无 | 独立走位，见 3.3 |
| `actors[].animations` | `[{t,file,loop?,layer?}]` | 无 | 每人独立 VRMA，见 `/info.animations` |
| `actors[].actions` | `[{t,name}]` | 无 | 独立内置动作，名称与 `timeline[].action` 一致，不必等自己说话 |
| `timeline[]` | 1–60 条 | 必填 | 一条 = 一句话（一个说话人） |
| `timeline[].speaker` | actor id | 必填 | |
| `timeline[].audio` / `.duration` | 已上传 16-bit PCM WAV 名 / 静默秒数 | **二选一** | 音频由上游先合成好（阿罗娜只用 qwen 克隆音） |
| `timeline[].start` / `.gap` | 绝对起点秒 / 与上一句结束的间隔秒 | 首句 0，其余 `gap=0.3` | 二选一；`gap` 为负或起点早于上一句结束 → 报错（不抢话）；起点量化到帧栅格 |
| `timeline[].text` | ≤200 字 | `""` | 仅记录/将来字幕用，**不烧录** |
| `timeline[].expr` | `{表情id: 0–1}` | — | 句首起生效，句末 +0.25 s 回到该角色默认表情（若下一句更早则不回） |
| `timeline[].action` | `nod/shake/tilt/hop/shy` | — | 句首触发一次 |
| `highlight` | `{enabled, dim, scaleSpeaker, scaleOthers, back, lift, ease, hold, lead}` | **关**（2026-12-02 起默认关，写 `enabled:true` 才开）；开启后默认值 0.78 / 1.03 / 0.98 / 0.15 m / 0 / 0.25 s / 0.35 s / 0 | 说话人亮度 1.0、其余 `dim`；缩放 speaker/others；非说话人沿景深后移 `back`（米，补偿透视不变小）；`ease` 渐变时长；`hold` 说完后继续亮多久 |
| `nameplate` | `{enabled, pos, fontSize, color, activeColor, bg, activeBg, opacity, activeOpacity}` | **关**（2026-12-02 起默认关，写 `enabled:true` 才显示）；开启后默认 `auto`；0.034（占画布短边）| `pos`: `auto`（模板决定，后排在头顶）/`above`/`below` |
| `camera` | `{mode?, view?, lens?, focus?, follow?, viewTimeline?, speaker?}` | 固定 | 仅房间；见 3.5。最简：`{view:"wide"}`（该 GLB 的 `views` 预设），省略用文件相机 |
| `filter` | `"blue-night"` 或 `{preset?, bloom?, dof?, dofRange?, grade?, outline?, bgBlur?, sparkle?}`（各 0–2，1 = 预设，0 = 关该项） | 无 | 后期滤镜，见 3.6。错 → `E_SCENE_FILTER` |
| `gain` | 0–1 | 0.65 | 口型包络增益（同 `/jobs`） |
| `lookAt` | 对象，见 3.4 | 无（= 关） | 全场景默认的"说话扭头互看"参数；给了就对所有角色开（`mode:"auto"`），除非角色自己写 `mode:"off"` |
| `actors[].lookAt` | 对象，见 3.4 | 继承 `lookAt` | 单个角色的覆盖；`mode` = `auto` / `off` / 另一个角色 id（固定看他） |
| `timeline[].to` | actor id 或 `"camera"`，不能是 `speaker` 自己 | 自动（见 3.4） | 这句话对谁说；说话人看向他 |

署名：服务端按所用模型**固定烧录**（同 `/jobs` 的 `VRM_CREDIT` 与房间配置的 `credit`，合并去重），请求不能改/关。

### 3.1 布局模板（画布比例；`z` 大者在前）

| 模板 | 横屏 `(cx, footY, h, z)` | 竖屏 |
|---|---|---|
| `solo` | (.50 .915 .82 1) | (.50 .93 .60 1) |
| `duo-lr` | 左 (.30 .915 .80 1)→右，右 (.70 …)← | (.28 .93 .48)(.72 .93 .48) |
| `trio` | (.20 .915 .68 1)(.50 .925 .76 **2**)(.80 .915 .68 1) | 金字塔：前左 (.27 .93 .46 2)、后中 (.50 .66 .36 1，名牌在头顶)、前右 (.73 .93 .46 2) |
| `quad` | (.14/.38/.62/.86  .915 .60 1) | 2×2：后排 (.28/.72  .60 .30 1，名牌在头顶)，前排 (.28/.72  .93 .40 2) |
| `custom` | 每个 actor 的 `pos` | 同 |

平面背景站位校验（`E_SCENE_LAYOUT_BOUNDS`）：按"宽≈0.36×高"估算每个人的外框，出画>15% 或同层两人外框重叠>40% 报错。**宽体 chibi 模型（如 BlueFatFish，实际宽≈0.6×高）在紧凑模板里会比估算更挤，用 `layout.overrides.<id>.scale` / `cx` 调。**

### 3.2 三人示例（`examples/trio-1280x720.json`，已通过 `/scenes/validate`）

```json
{
  "schema": "arona-scene/1",
  "canvas": { "orientation": "landscape", "fps": 24 },
  "pre": 0.6, "post": 1.0,
  "background": { "color": "#3a4a66" },
  "layout": { "template": "trio", "overrides": { "fish": { "scale": 0.95 } } },
  "actors": [
    { "id": "arona", "name": "阿罗娜", "vrm": "arona_toon3c.vrm", "expr": { "happy": 0.25 } },
    { "id": "fish",  "name": "大肥鱼", "vrm": "BlueFatFish.vrm" },
    { "id": "miku",  "name": "初音",   "vrm": "HatsuneMikuNT.vrm", "slot": 3 }
  ],
  "timeline": [
    { "speaker": "arona", "audio": "t_a1.wav", "text": "老师们好，今天有两位客人来做客哦。", "expr": { "happy": 1 }, "action": "nod" },
    { "speaker": "fish",  "audio": "t_b1.wav", "text": "嘿嘿，大家好。", "gap": 0.4, "action": "tilt" },
    { "speaker": "miku",  "audio": "t_c1.wav", "text": "我也来啦！", "gap": 0.3 },
    { "speaker": "arona", "audio": "t_a2.wav", "text": "那我们开始吧。", "gap": 0.6, "expr": { "happy": 1 } }
  ],
  "highlight": { "enabled": true, "dim": 0.78, "scaleSpeaker": 1.03, "scaleOthers": 0.98, "back": 0.15, "ease": 0.25, "hold": 0.35 },
  "nameplate": { "enabled": true, "pos": "auto" },
  "camera": { "mode": "fixed" },
  "gain": 0.65
}
```

### 3.3 房间和每人动作

- `background.bg3d` 使用与 `/jobs` 相同的 GLB、`.bg.json`（含配置目录覆盖）、相机、环境光和阴影。GLB 只加载一次，角色与家具在同一空间，互相遮挡。镜头默认固定（不写 `camera` 的移动字段就和以前完全一样），要动见 3.5；名牌跟随人物站位（镜头动时按当前相机重新投影）。说话高亮在房间内仅改亮度，不改人物比例或坐标。
- 房间默认站位使用 `cx` 横向排开（`(cx - 0.5) × 4 m`），低于最前排的 `z` 放到后方 0.8 m；`h/footY` 只用于平面背景。房间中的人物大小用 `.bg.json` 的身高和人物自身的 `scale`。超出视野、穿过家具、地面高低变化由编排方处理。
- `move`、`animations`、`actions` 每类最多 200 条/人，`t` 均相对音频起点（与 `timeline.start` 相同，负值用于前摇）。台词和 `pre/post` 决定总时长，动作不自动延长成片。
- `move` 的 `x/y/z` 为米：以默认站位为原点，x 向默认相机右方，y 向上，z 朝默认相机；房间基准轴不随镜头预设或人物转身而变。房间键可用 `at` 指定 `/info.bg3d[文件].anchors` 中的锚点，x/z 改为相对它的偏移、缺省 y/yaw 继承锚点。段内默认线性，可设 `ease: "in"|"out"|"inout"`；`yaw:"auto"` 沿下一段移动方向，停止时沿用上一个方向。首尾关键帧外保持位置。
- `move` 只移动站位，要迈步还需配合原地走路 VRMA（例如现有压平版 `walk.vrma`，1.35 m 角色可先试约 0.72 m/s）。`animations[].loop` 省略/false 播一次，整数或小数指定循环次数，true 重复到本层下一段或片尾；`layer:"upper"` 只覆盖上身，能边走边挥手。全身片段有权重时跳过该角色的内置一次性动作；表情和口型仍独立。
- 可复现请求：`examples/duo-room-walk.json`（现有教室、阿罗娜和初音各自起步，叠加上身动作）；先在 `/info` 确认素材和命名视角，再提交 `/scenes/validate`。设置 `SCENES_FRAMELOG=1` 可在本地 `jobs/<id>/frames.jsonl` 核对每人的位置、朝向、动作和取样骨骼。

### 3.4 说话时扭头互看（`lookAt`，arona-scene/1 内的可选字段，**旧脚本不受影响**）

**缺省是关**：整个请求里没有 `lookAt` / `to` 时，每帧发给页面的数据与加字段之前逐字相同（单测对拍）。写了 `lookAt`（顶层或某个角色）才打开；写了 `lookAt` 但不写 `mode` = `auto`。

| 键（顶层 `lookAt` 与 `actors[].lookAt` 通用） | 范围 | 默认 | 含义 |
|---|---|---|---|
| `mode` | `auto` / `off` / 角色 id | `auto` | `auto` 见下表；`<id>` = 整场固定看那个角色（听和说都是，只有带显式 `to` 的台词例外）；顶层只能写 `auto`/`off` |
| `maxYawDeg` / `maxPitchDeg` | 0–90 / 0–45 | **35 / 10** | 头颈+上身**合计**最大水平/俯仰转角（软限幅，见下） |
| `headWeight` / `neckWeight` / `spineWeight` | 0–1，三者和 >0 | 0.55 / 0.30 / 0.15 | 转角在 head / neck / spine(+chest) 间的分配**份额**（自动归一化，改它们不改总转角）；模型缺 neck → 份额并入 head；有 chest 时 spine 份额 60/40 分给 spine/chest |
| `eyeWeight` | 0–1 | 1 | 头转不到位时，剩余的水平角交给眼球（VRM `lookAt`，只做水平；模型没有 lookAt 就不做）；0 = 关 |
| `easeMs` | 50–2000 | **250** | 一次转头的缓入缓出时长（smoothstep）；**从一个人直接转向另一个人**要转的角度最多是从正前方转向某人的两倍，用 1.5×`easeMs`（默认 375 ms，峰值角速度上限 2×`maxYawDeg`/`easeMs` = 280°/s；从/回正前方是 1.5×`maxYawDeg`/`easeMs` = 210°/s） |
| `trackMs` | 0–1000 | 250 | 仅当说话人或对象在走/转身时生效：目标几何取最近 `trackMs` 内 5 个时刻的平均（用各角色当时的位姿，纯函数），头对移动目标有反应延迟、速度有界；0 = 关。站着不动的角色完全不受影响 |
| `delayMs` | 0–2000 | **120** | 听者的反应延迟：说话人开口后多久听者才转过来 |
| `leadMs` | 0–1000 | **80** | 说话人提前多久转向对象（相对句首） |
| `holdMs` | 0–3000 | 350 | 说完后说话人保持注视多久再回正 |
| `listenHoldMs` | 0–10000 | 2000 | 听者在说话人说完后继续看着他多久（停顿期间保持）；之后回正 |
| `minHoldMs` | 0–3000 | 400 | 一次转向至少保持多久才允许下一次（防来回抖）；**实际取 `max(minHoldMs, 1.5×easeMs)`**，保证转头不会被切成半截 |
| `returnToNeutral` | bool | true | 注视结束后是否回到各自的朝向；false = 一直保持最后看向的人 |

**谁看谁（`auto`）**

| 情形 | 说话人看 | 听者看 |
|---|---|---|
| 这句有 `to` | `to`（actor id，或 `"camera"` = 看镜头） | 说话人 |
| 2 人 | 对方 | 说话人 |
| 3–4 人，无 `to` | 上一位**不同**的说话人（"我在回答谁"）；没有则下一位不同的说话人；都没有（全场只有他在说话）则舞台上水平最近的人 | 说话人（不管说话人是不是在对他说） |
| 单人 | 只有 `to:"camera"` 有效；否则 `E_SCENE_LOOKAT_NOOP` 警告 | — |

actor id 不能叫 `auto` / `off` / `camera`**当且仅当**场景用了 `lookAt` 或 `to`（否则 `E_SCENE_LOOKAT_TARGET`；老脚本里这样命名的角色不受影响）。

**时间曲线**（`player/scene-look.mjs`，纯函数，只依赖时间轴）：每个角色得到一串"目标段"。说话人：`[start−leadMs, end+holdMs)` → 对象；听者：`[start+delayMs, end+listenHoldMs)` → 说话人；后开始的段覆盖先开始的（同时开始说话人优先）；没有任何段覆盖 = 回正。然后两步去抖：① 两个注视之间不到 `max(minHold,1.5×ease)+ease` 的"回正小坑"直接抹平（快对话不会回中再转回去）；② 一次换目标必须距上次换目标 ≥ `max(minHold,1.5×ease)`，更早的换目标推迟到那时，期间的中间目标丢弃。每帧页面收到 `look:{to, from, k}`（`k` = 从 `from` 转向 `to` 的缓入缓出进度，纯 `t` 的函数；已稳定在休息位的帧不带 `look` 字段）。

**几何**（`player/render-scene.html`）：目标点 = 对方两眼中点（模型有眼骨则取眼骨，否则头骨上方 4% 身高），自己的眼点同理；两者都先经**当前帧**的 Group 矩阵（站位、缩放、朝向 `face`、走位 `yaw`、高亮缩放都已包含）变到"自己的前向坐标系"，取 yaw/pitch。每个端点先**软限幅**（70% 限幅内恒等，其后 tanh 逼近但不超过限幅，接点一阶连续），再按 `k` 线性混合，所以缓动恰好用满 `easeMs`，且任何帧转角都 <`maxYawDeg`。最后把转角按份额**左乘**到 head/neck/spine/chest 的四元数上（`yaw` 绕父骨 y，`pitch` 绕自身 x，符号沿用 `VrmBody` 的 `−flip` 约定，VRM 0.x 与 1.x 同一套代码）：它是叠加层——叠在待机摇摆、内置一次性动作和 VRMA 上身层**之上**，髋、腿完全不碰，所以走路不会因此滑步；弹簧骨（头发）自然跟着转。

**为什么不用弹簧阻尼**：计划（`buildFramePlan`）是无状态的，`frame(i)` 只依赖 `i`，帧可乱序、可并行重渲；阻尼弹簧要上一帧的状态，会破坏这一性质。这里用"离散目标段 + smoothstep"得到同样平滑的曲线（转头最大角速度 = 1.5×转角/easeMs，默认 35°/250 ms ≈ 210°/s，实测与之吻合），且完全可单测。几何（需要站位/房间/走位）只能在页面里算，所以窗口 API 选的是"计划发 `{to,from,k}`、页面算角度"，而不是节点端发 `{yaw,pitch}`；旧 `window.step(mouth, dt)` 签名不变，`stepScene` 的 `frame.actors[id].look` 是可选字段。

**平面双人站位的几何限制**：`duo-lr` 模板里两个角色各只朝对方转 22°（其余朝镜头），到对方的方位角约 68–72°，默认 35° 的限幅下头只能转到 ~35°，剩下的由眼球补一点：VRM `lookAt` 把输入角映射成小得多的真实眼球转角（rangeMap，多数模型 90°→10°），页面按该比例放大输入，所以眼球最多转到模型自己的行程（实测 10–15°）。要更"正对"，调大 `maxYawDeg`（实测 85° 时说话人与对方的夹角 ≈ 0，但脖子会显得很夸张）或改 `layout.overrides.<id>.face` 让身体多朝对方。

**怎么验证**：开 `SCENES_FRAMELOG=1` 渲染，`jobs/<id>/frames.jsonl` 里每帧每个开了 lookAt 的角色有 `applied.<id>.look`（页面实际应用的转角 `turn`、两眼世界坐标 `eye`、**渲染用骨架**的头部前向 `fwd`、`gyaw`、眼球 yaw）。`python3 tools/verify_look.py --id <jobid> --scene s.json [--port P --root R]` 据此算：到位误差（量到的头朝向 vs 几何要求的限幅后朝向）、到目标的 3D 夹角（及限幅留下的理论残差）、静止摆动、限幅是否被突破、头相对身体的角速度峰值/p99、转头过程中的反向次数；`python3 tools/compare_feet.py <root> <无 lookAt 的 job> <有 lookAt 的 job>`（两次 `idle:false`）逐帧对比站位、双脚世界坐标、腿骨四元数是否一字不差。**软渲染数字只证明功能，与 3090 无关。**

三人示例 `examples/trio-lookat.json`（阿罗娜 → 初音 `to`，初音回答阿罗娜（auto），大肥鱼 `to:"camera"`）、双人示例 `examples/duo-lookat.json`、走位叠加示例 `examples/duo-room-walk-lookat.json`。`/scenes/validate` 的回包带 `plan.lookAt`（每句解析后的对象与每个角色的注视变化时刻），便于对脚本。

### 3.5 镜头移动（`camera.view` / `viewTimeline` / `focus` / `follow` / `mode:"speaker"`，可选字段，**仅房间**）

**设计（先写后做，实现照此）**

* 对齐 `/jobs`（`server.mjs` 的 `view` / `viewTimeline` / `follow` / `lens`，页面 `render.html` 每帧调 `room.frame()`）：同一套视角数字 `{x,y,zoom,pitch,yaw,lens}` 与范围，同一个房间命名视角（`<room>.bg.json` 的 `views`），`viewTimeline` 的缺省行为一样——**`dur` 省略 = 硬切**（最近一个 `t` 已过的关键帧生效，首个关键帧之前用 `camera` 的基础视角；没写 `view` 的关键帧 = **基础视角不变**（`camera.view` / `camera.lens`；关键帧只写"变什么"，所以 `{t:2, follow:0}` 不会把画面重置成全景——这点与 `/jobs`（没写 view 就回到房间自己的相机）不同；也不是"沿用上一个关键帧"）；写了数字对象的 `view` 则未写的数字取默认值，同 `/jobs`。`/jobs` 没有过渡，所以 `dur` / `ease` 是 `/scenes` 的扩展。
* **平面背景不支持**：平面布局的人物位置是按画布比例直接算的，背景图/纯色又是 CSS 层，镜头推拉会让它们互相错位；所以平面下所有镜头字段 → `E_SCENE_ROOM`（"镜头 / 视角只用于 bg3d 房间"）。`/jobs` 的平面单人镜头（`view` 数字）不受影响。
* **无状态**：`frame(i)` 仍是 `t` 的纯函数，镜头也是（`scene-camera.mjs: cameraAt(cam,t)`，节点与页面共用，单测）：离散关键帧 + 过渡段（`smoothstep` 默认，`linear/in/out/inout` 可选），不用弹簧。过渡必须在下一个关键帧开始前到位（否则 `E_SCENE_CAMERA_TIME`）——镜头没有"上一帧到哪了"的记忆，被打断的过渡无法定义。数字按给定值线性插值，**不走最短弧**（yaw 170→-170 会扫过 0；要绕背后就硬切）。
* **多人必须指明跟谁**：`/jobs` 的 `follow` 只有一个人。`/scenes` 里 `follow` 要写 actor id（`"arona"` 或 `{actor, amount}`，`amount` 0..1），且该 actor 必须有 `move`；关键帧里的 `follow` 可以是 actor id、`{actor, amount}`、数字/`true`（= 对 `camera.follow` 那个人的 `amount`，同 `/jobs`）、`false`/`null`（关）；省略则继承 `camera.follow`。语义同 `/jobs`：相机平移该角色自己走位位移的 `amount` 倍（只在地面 x/z，不跟 y），人物走远时画面里的人保持原位。
* **`focus`（`/scenes` 特有，多人便利）**：写 actor id，相机整体平移"该角色离房间站位点的位移"，于是房间命名视角（`half`/`bust`/`face`，对站位点调好的）框的就是**这个人**——两人站在 ±0.8 m 处时，`face` 默认只会框到两人中间的墙。`focus` 不改 `zoom/lens/pitch/yaw` 的含义，`view.x/y` 仍是之后的镜头平移微调。角色走动时 `focus` 一直跟（位移含走位），所以只想"一直拍着某人"用 `focus` 即可；`follow` 用在"保持开场构图、人走远了镜头陪着走"，二者可叠加但会重复计走位，通常选一个。
* **`camera.mode:"speaker"`（已做，默认关）**：按 `timeline` 自动写关键帧——换说话人时在句首前 `lead`（默认 0.15 s）开始过渡到 `focus: 该说话人`，镜头 `shot`（房间视角名或数字；默认 = 该房间自己的 `half` 视角，房间没有 `half` 才用 `{zoom:1, lens:2}`；可用 `lens` 覆盖）；同一个人连续说不重复切；**会持续不足 `minShot`（0.8 s）的短插话不切过去**（画面留在上一位）；`outro:"wide"` 最后一句后 0.5 s 回基础视角，`"hold"`（默认）停在最后一位。生成的关键帧会出现在 `/scenes/validate` 的 `plan.camera.keys`（带 `auto:true`），与手写 `viewTimeline` 互斥（`E_SCENE_CAMERA_TIME`）。**取舍**：这是"按谁在说话"的规则镜头，不看内容、不做反应镜头；要精确导演请手写 `viewTimeline`。
* **名牌**：房间/走位场景的名牌本来就每帧按当前相机投影（`followPlate`），镜头动了自然跟；没有镜头移动时代码路径与行为不变（旧脚本逐位对拍）。**`lookAt` 的 `to:"camera"`** 看的是 **t 时刻**的相机位置（页面用同一个纯函数重算过去几帧的相机，所以头对移动镜头也有 `trackMs` 的反应延迟）。

字段（都在 `camera` 下，缺省 = 以前的行为）：

| 路径 | 类型/范围 | 说明 |
|---|---|---|
| `camera.view` | 房间视角名，或 `{x,y,zoom,pitch,yaw,lens}`（x/y −2..2，zoom 0.2..5，pitch ±60，yaw ±180，lens 1..4；缺省取默认） | 基础视角（首个关键帧之前）。数字对象是 `/scenes` 新增（以前只能写名字）。**没有 `gaze`**（`/jobs` 的 gaze 是"角色头眼跟镜头"，这里用 `lookAt` + `to:"camera"`）；写了 → `E_SCENE_SCHEMA` |
| `camera.lens` | 1..4 | 基础视角的长焦倍数，盖过 `view` 自带的 lens。**没写 `view` 的关键帧**随基础（含这个 lens）；写了 `view` 的关键帧用那个 view 自己的 lens（或关键帧自己的 `lens`），不继承它 |
| `camera.focus` | actor id | 基础就框着这个人 |
| `camera.follow` | actor id 或 `{actor, amount?}` | 基础跟随 |
| `camera.viewTimeline[]` | ≤100 条 `{t, view?, lens?, focus?, follow?, dur?, ease?}` | `t` −10..120（同 `move`，相对音频起点），按 t 排序，**时间不能相同**；`dur` 0..10 s（缺省 0 = 硬切）；`ease` `linear/in/out/inout`（缺省 `inout` = smoothstep）；`focus`/`follow` 省略继承基础，`null`/`false` 关 |
| `camera.mode` | `fixed`（缺省）/ `speaker` | 见上 |
| `camera.speaker` | `{shot?, lens?, dur?, ease?, lead?, minShot?, outro?}` | 仅 `mode:"speaker"`；`dur` 0..3（0.5）、`lead` 0..2（0.15）、`minShot` 0..10（0.8）、`outro` `hold`/`wide` |

`/scenes/validate` 的回包带 `plan.camera`（有镜头移动时）：`{mode, dynamic, base, keys:[{t, cut|dur+ease, view, focus?, follow?, auto?}], switches, cuts, transitions}`，`switches` = 关键帧（画面切换）总数。`/info.scenes.camera` 列出能力与范围。

### 3.6 滤镜（`filter`，可选字段；**与 `/jobs` 同一份 `fx.js`，没有复制**）

* 写法与语义同 `/jobs` 的 `filter`：`"blue-night"`，或 `{preset, bloom, dof, dofRange, grade, outline, bgBlur, sparkle}`，每项 0..2 是对预设的倍数（1 = 预设，0 = 关该项）；缺省/`null`/`false` = 没有滤镜，管线与以前完全一样（`fx.js` 都不会被页面加载）。预设名/键名/范围的检查在 `fx-config.mjs`，`server.mjs`（`/jobs`）和 `scene-plan.mjs` 共用一份。`/scenes` 比 `/jobs` 严一档：数字必须是 JSON 数字（`"1.5"` 字符串在 `/jobs` 被接受，这里 → `E_SCENE_FILTER`，路径 `filter.<键>`）。
* **在哪一步**：页面里，每帧 `renderer.render()` 之后的后处理（调色、景深、泛光、描边、光点），然后截图 → ffmpeg 编码；ffmpeg 阶段没有额外滤镜（署名的 drawtext 照旧在最后，不被滤镜处理）。**名牌是 DOM 覆盖层，画在滤镜之上，不被处理**。
* **平面背景**：背景（CSS 层）被模糊/调色，人物加泛光/描边（`fx.js` 的 `flat` 预设，同 `/jobs`）；**房间**：HDR 调色、夜空、景深、泛光、描边（`room` 预设）。景深的焦点 = 所有角色胸口到相机距离的平均值（`/jobs` 是一个角色；一个角色时数值相同），清晰带宽度按最高的角色；人物遮罩覆盖所有角色。
* **无状态**：光点的时间钟由页面按本帧的时间设置（`fxInfo.time = t + pre`），不再数"已合成多少帧"（`/jobs` 仍是数帧），所以乱序渲染的 `/scenes` 帧仍是时间的函数。
* **回归**：`/jobs` 的平面 + 滤镜、房间 + 滤镜两条请求，在 a1c6a96 与新代码上逐位一致（本机软渲染，`idle:false`，各 25/25 帧）。
* 显存：滤镜多用的渲染目标（半精度浮点、MSAA 2x，若干张画布大小的目标）**没有计入** `/scenes` 的显存门槛。`README.md` 记录的 `/jobs` 实测是 768×768 单角色约 +60 MiB（3090）；`/scenes` 1280×720 + 房间 + 滤镜的峰值**待验证**（按画布面积粗估会更大，未测）。

## 4. 错误码

回包：HTTP 状态 + `{"error","code","path","errors":[{code,path,message}…],"warnings":[…]}`；`errors` 列出**所有**发现的问题，`code/path` 是第一个。

| code | HTTP | 触发 |
|---|---|---|
| `E_SCENE_SCHEMA` | 400 | 未知键、类型/范围错、`schema` 不对、`camera.mode` 不是 fixed/speaker、`camera.viewTimeline` 不是 ≤100 条的数组、平面背景素材不存在、`timeline` 条数 |
| `E_SCENE_ACTOR_COUNT` | 400 | actors 不在 1..4（`SCENES_MAX_ACTORS` 可再压低） |
| `E_SCENE_ACTOR_DUP` | 400 | actor id 重复或不符 `^[a-z][a-z0-9_]{0,19}$` |
| `E_SCENE_ACTOR_MODEL` | 400 | `vrm` 不是 `/info.vrmModels` 里的文件 |
| `E_SCENE_BACKEND_MIX` | 400 | `backend` 不是 `vrm`（同场景只支持 VRM） |
| `E_SCENE_LAYOUT_UNKNOWN` | 400 | 模板名不在 `/info.scenes.layouts` |
| `E_SCENE_LAYOUT_SLOTS` | 400 | 槽位不够/重复/越界、`custom` 缺 `pos`、overrides 指向不存在的 actor |
| `E_SCENE_ROOM` | 400 | 房间/配置、镜头预设或走位锚点无效；**平面背景里写了任何镜头字段**（`camera.view/lens/focus/follow/viewTimeline/mode:speaker`） |
| `E_SCENE_CAMERA_RANGE` | 400 | 镜头数字越界/类型错：`view` 的 `x y zoom pitch yaw lens`、`camera.lens`、关键帧 `lens`/`dur`/`ease`、`follow.amount`、`speaker` 的数值/`ease`/`outro`（未知键仍是 `E_SCENE_SCHEMA`） |
| `E_SCENE_CAMERA_TIME` | 400 | `viewTimeline`：`t` 超出 −10..120、两个关键帧 `t` 相同、上一个的 `t+dur` 超过下一个的 `t`；同时写了 `viewTimeline` 与 `mode:"speaker"` |
| `E_SCENE_CAMERA_TARGET` | 400 | `focus` / `follow` 不是 actor id；`follow` 的 actor 没有 `move`；关键帧里只写数字的 `follow` 而 `camera.follow` 没指明跟谁 |
| `E_SCENE_FILTER` | 400 | `filter` 不是预设名/对象、未知预设、未知键、数值不是 0..2 的 JSON 数字（`path` 为 `filter` 或 `filter.<键>`） |
| `E_SCENE_LAYOUT_BOUNDS` | 400 | 出画 >15% 或同层重叠 >40% |
| `E_SCENE_LINE_SPEAKER` | 400 | `speaker` 不是 actor id |
| `E_SCENE_AUDIO_MISSING` | 400 | 音频素材不存在 / 没给 `audio`·`duration` / 两个都给 |
| `E_SCENE_AUDIO_FORMAT` | 400 | 不是 16-bit PCM WAV |
| `E_SCENE_EXPR_UNKNOWN` / `E_SCENE_MOTION_UNKNOWN` | 400 | 表情/内置动作不在该模型的能力表，或 VRMA 文件不可用 |
| `E_SCENE_LOOKAT_TARGET` | 400 | `actors[].lookAt.mode` 或 `timeline[].to` 不是 actor id（`to` 还可以是 `"camera"`）；顶层 `lookAt.mode` 不是 auto/off；用了 lookAt/to 而 actor id 是保留字 `auto`/`off`/`camera` |
| `E_SCENE_LOOKAT_SELF` | 400 | 角色看自己（`mode` = 自己的 id，或 `to` = 说话人自己） |
| `E_SCENE_LOOKAT_RANGE` | 400 | lookAt 数值缺失/非数/越界，或 head+neck+spine 权重和为 0（未知键、`returnToNeutral` 不是 bool 仍是 `E_SCENE_SCHEMA`） |
| `E_SCENE_TIME_ORDER` | 400 | `start<0`、首句负 gap、`start` 早于上一句 `start` |
| `E_SCENE_OVERLAP_LIMIT` | 400 | 一句在上一句结束前开始（超过 1 帧容差）——**MVP 不支持抢话** |
| `E_SCENE_DURATION` | 400 | 帧数 > 1800 |
| `E_SCENE_PIXELS` | 400 | 画布像素 > 2.2e6 |
| `E_SCENE_QUIET_WINDOW` | 503 + `Retry-After` | **默认关闭，可选**：只有显式设置了 `SCENES_QUIET="HH:MM-HH:MM"`（北京时间）才会出现，落在该时段内的提交被拒。不设置就永远不会出现（`/info.scenes.quiet` 为 `[]`）。`/scenes/validate` 不受影响 |
| `E_SCENE_BUSY` | 429 | 队列满（≥5） |
| `E_SCENE_RESOURCE` | 507 | 空闲显存 < 本场景门槛 / 根盘 < 1500 MB / shm < 1000 MB（提交时和开跑时各查一次） |
| `E_SCENE_TIMEOUT` | 任务态 error | 单帧（默认 30 s）、整个帧循环（默认 max(300 s, 4 s×帧数)）或 **ffmpeg 封装（默认 300 s，`SCENE_FFMPEG_TIMEOUT_S`；超时即 SIGKILL）**超时 |
| `E_SCENE_PAGE_LOAD` | 任务态 error | **渲染页面加载失败**：页面文件 404（消息里带文件名，如 `/scene-look.mjs (HTTP 404)`）、同源请求失败、加载期间页面抛错。几秒内就报，不再等满 180 s。通常是部署漏了文件 |
| `E_SCENE_PAGE_CRASH` | 任务态 error | 渲染页面（Chromium 标签页）崩溃 |
| `E_SCENE_LAYER_FAILED` | 任务态 error | 页面/模型加载失败、ffmpeg 失败等 |
| `E_SCENE_LOOKAT_UNUSED` / `E_SCENE_LOOKAT_NOOP` | warning | 该句 `to` 但说话人的 lookAt 是关的（无效果）/ 单人场景开了 lookAt 却没有 `to:"camera"` |
| `E_SCENE_ACTOR_SILENT` / `E_SCENE_CREDIT_SKIPPED` | warning | 角色没台词 / 仅开发机：ffmpeg 无 drawtext（`SCENES_ALLOW_NO_DRAWTEXT=1`），生产没有这个开关就直接报错 |

## 5. 实现要点（为什么这么做）

* **同屏渲染**：`render-scene.html` 里每个角色仍是一对真正的 `VrmBody`+`BodyPlayer`（来自线上已有的 `dist-multi`，**不重编译**），所以待机、表情、一次性动作、口型驱动与单人页面逐字节相同；只是把每个 `VrmBody` 的 `renderer` 换成空壳（`render()` 只写骨骼/表情/弹簧骨，不画），再把各自的 `vrm.scene` 搬进**同一个** `THREE.Scene` 的一个 `Group`，Group 带布局位置/缩放/朝向/高亮；每帧只 `renderer.render()` 一次。一个 WebGL 上下文、一份阴影/光照、一个相机（平面 fov 20°，房间复用 GLB 相机）。
* **站位**：`placeActor()`（`player/scene-core.mjs`，节点和浏览器共用，单测）按"脚线落在 `footY`、全身高 = `h`"反解 Group 位置与缩放，并补偿层深带来的透视，所以屏幕上的大小只由 `h·scale·高亮缩放` 决定。
* **高亮**：`activation(t)` 是每句话的梯形（升 `ease`、保持到句末 `+hold`、降 `ease`），**只依赖 t**（帧可乱序）；亮度通过逐材质 `color/shadeColorFactor/emissive/matcapFactor` 乘系数实现（MToon 的光照因子，不是后期滤镜，所以按角色独立）。
* **名牌**：选 **DOM/CSS 覆盖层**而不是 Canvas 贴图：`Page.captureScreenshot` 本来就截整页，DOM 文字用 Chromium 自己的字体回退（CJK 不用另做字形图集）、样式（圆角/半透明/配色）一行 CSS；静止平面角色的位置由布局表直接算；房间和走动角色用站位投影（不跟随骨骼）；每帧显式写样式（无 CSS transition），确定性。代价：依赖 3090 上 Chromium 能找到 CJK 字体（`fc-match "WenQuanYi Zen Hei Mono"` 已在 `/jobs` 署名里用到，**部署后要看一帧确认**）。
* **口型分轨**：`buildTracks()` 把每句 WAV 放到该说话人自己的轨道上（统一到最高采样率，线性重采样），再对**每条轨道**调用 `server.mjs` 里原有的 `envelope()`（通过依赖注入拿到，没复制）；每帧页面收到 `{actorId:{mouth,hl,expr?,acts?}}`。
* **混音**：各轨相加成一条单声道（有峰值 >0.98 时整体缩放），写 16-bit WAV 到 `/dev/shm`，与 `/jobs` 同一条 ffmpeg 命令（`adelay=pre`、`apad`、`-t total`、AAC 128k、libx264 crf20）封装。
* **超时/清理**：页面加载 180 s（但页面文件 404/请求失败/页面抛错/崩溃会**立刻**失败：`E_SCENE_PAGE_LOAD`/`E_SCENE_PAGE_CRASH`）、单帧（evaluate 与截图各自）30 s、整个帧循环预算、ffmpeg 封装 300 s（超时 SIGKILL）、浏览器关闭 15 s（超时则杀进程）——任何一处挂住都不会永久占住共享队列；任何失败都 `browser.close()`、删 `/dev/shm/<id>`、删 `jobs/<id>`（不在根盘留半成品）。只作用于新代码路径，`/jobs` 的帧循环没动。
* **日志摘要**：每个场景在服务日志里有一行开始、一行结束的 `scene-summary {json}`（任务 id、actors 数、frames、renderer、显存门槛判定 `vramGate` pass/fail/n/a、`freeVramBeforeMiB`/`freeVramAfterMiB`（取不到写 `n/a`）、耗时、`result` ok/error、`code`），失败时也有。`grep scene-summary` 即可。
* **释放**：任务结束先 `disposeScene()`（`VRMUtils.deepDispose` 每个角色 + `renderer.dispose()` + `forceContextLoss()`），状态里的 `textures:{before,after}` 是 three.js 自己的资源计数（实测 after 全为 0）；随后 `browser.close()`（一任务一 Chromium，与 `/jobs` 相同）。

## 6. curl 示例

```bash
K=$(cat /workspace/plana-render/.key); B=http://localhost:27662
# 1) 上传音频（上游先 TTS 好；每句一个 16-bit PCM WAV）
curl -s -X PUT -H "x-render-key: $K" --data-binary @l1.wav $B/assets/audio/s1-l1.wav
# 2) 干跑
curl -s -X POST -H "x-render-key: $K" -H 'content-type: application/json' --data-binary @scene.json $B/scenes/validate | python3 -m json.tool
# 3) 提交
ID=$(curl -s -X POST -H "x-render-key: $K" -H 'content-type: application/json' --data-binary @scene.json $B/scenes | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')
# 4) 轮询 + 取片
until curl -s -H "x-render-key: $K" $B/scenes/$ID | grep -Eq '"state":"(done|error)"'; do sleep 3; done
curl -s -H "x-render-key: $K" $B/scenes/$ID/video.mp4 -o scene.mp4
```

## 7. 部署到 3090（清单；**未执行**）

> **仓库布局 ≠ 主机布局。** 仓库里 `render-service/` 是平铺的（`server.mjs`、`scenes.mjs`、`render-scene.html`、`scene-*.mjs` 同一层）；主机上 Node 文件在 `service/`，页面与前端文件在 `player/`。下表里的 `service/…`、`player/…` 指**主机**路径。仓库→主机的映射、暂存脚本（`tools/stage-host-layout.sh`）与完整步骤见 [DEPLOY-3090.md](DEPLOY-3090.md)；`scene-core.mjs`、`scene-look.mjs` 在主机上要**两边都放**（页面以 `/scene-core.mjs` 载入，`scene-plan.mjs`/`scenes.mjs` 以 `./scene-core.mjs` 载入）。

**要拷的文件（全部新增，除 `server.mjs`、`fx.js`；与 `tools/stage-host-layout.sh` 一致，下表即其输出：`service/` 10 个、`player/` 10 个 + Live2D 4 项）**

| 文件 | 去向 | 大小 |
|---|---|---|
| `service/scenes.mjs`、`service/scene-plan.mjs`、`service/audio-mix.mjs`、`service/vram-estimate.mjs` | `/workspace/plana-render/service/` | ≈ 61 KB |
| **`service/scene-core.mjs`、`service/scene-look.mjs`**（与 player/ 里的是同一个文件，**两边都要放**：漏了 `service/` 这份服务起不来，漏了 `player/` 这份页面 404 → `E_SCENE_PAGE_LOAD`） | `/workspace/plana-render/service/` | ≈ 22 KB |
| `player/render-scene.html`、`player/scene-{core,motion,clips,room,look,camera}.mjs` | `/workspace/plana-render/player/`（**注意是 player/，静态站根**） | ≈ 60 KB |
| **`service/scene-camera.mjs`**（与 player/ 里的是同一个文件，**两边都要放**：纯函数的镜头时间线，服务端校验和页面渲染共用）、**`service/fx-config.mjs`**（滤镜字段的检查，`server.mjs` 和 `scene-plan.mjs` 共用；只放 service/） | `/workspace/plana-render/service/` | ≈ 11 KB |
| `service/server.mjs`（补丁：+6 行/−2 行，见 `git diff main -- service/server.mjs`） | 先传成 `server-new.mjs`，`node --check`，备份后 `mv` | 55 KB |

VRMA 路径复用 `/jobs` 已用的 `@pixiv/three-vrm-animation`，房间需包含 `VrmBody.setRoom` 的现有 `dist-multi`。

**这次比第一版多改了两个主机上已有的文件**：`service/server.mjs`（`filter` 的检查改为引用 `fx-config.mjs`，其余同 §7 的补丁）和 **`player/fx.js`**（让它能服务多个角色 + 可由页面设置时钟；对 `/jobs` 的行为不变：本机 a1c6a96 对拍逐位一致，**部署后仍要在 3090 上跑一条 `/jobs` 的 `filter` 请求回归**）。

不需要改/拷：`render.html`、`dist-multi/`、`bg3d-config.mjs`、node_modules、VRM 素材、`.key`。`tools/`、`test/`、`examples/`、`docs/` 是开发用，可不拷。

**步骤**

1. 预检：`/info` → `running:false queued:0`（重启会掐掉在跑的任务，所以只在空闲时重启）；`df` 余量 ≥ 1500 MB + 一点点。
2. 备份：`cp service/server.mjs service/server.mjs.bak-before-scenes-$(date +%Y%m%dT%H%M%S)`。
3. 新文件先放（它们只被新 server 引用，放着不影响旧进程）；`server-new.mjs` 用 `/opt/nvm/versions/node/v24.21.0/bin/node --check` 过一遍；再 `mv server-new.mjs server.mjs`。
4. **需要重启**：`supervisorctl restart arona-render`（约 5 s）。其它服务（strata/llama）不动。
5. 验收：`supervisorctl status` RUNNING；`/info` 200 且带 `scenes`、旧字段不变；回归一条最短的 `/jobs`（`duration:2`）出片；`POST /scenes/validate` 200；然后**一个 1 人 `solo`、中文名牌、3 秒**的真实 `/scenes` 出片，抽一帧确认 ① 名牌中文不是方块 ② 署名条（drawtext）在 ③ 有声音。再跑 2 人。
6. 4 人：门槛按模型算（见 §8），先 `GET /info` 看 `scenes.vram`，当前空闲显存不够会 507，不是 bug。

**磁盘增量**：代码 ≈ 0.07 MB + 备份 0.055 MB ≈ **0.13 MB**；每个成片 mp4 ≈ 0.1–0.3 MB/秒（720p）计入 `jobs/`（与 `/jobs` 共用 `KEEP_JOBS=10` 的清理，**重启后旧目录不再被清**——已知老问题）；帧图与混音在 `/dev/shm`（≤ 帧数×~0.1 MB ≈ 最多 ~270 MB，任务结束即删）。根盘余量现状只比门槛 1500 MB 高 ~88 MB，**这点增量够用，但 `jobs/` 的 669 MB 旧产物不清理的话，任何新功能的成片都会把它顶穿——需要 duo 授权清理（我没有动 3090 的 jobs/）**。

**回滚**：`mv service/server.mjs.bak-before-scenes-<ts> service/server.mjs && supervisorctl restart arona-render`；新文件留着无害（也可 `rm`）。`/jobs` 在回滚前后行为相同。

**可调环境变量**（supervisor 里加；都有默认）：`SCENES_QUIET`（**默认空 = 关闭**；要开才设成 `HH:MM-HH:MM`，北京时间）、`SCENES_MAX_ACTORS`（≤4）、`SCENES_VRAM_FIXED_MIB`（120）、`SCENES_VRAM_MARGIN_MIB`（750）、`SCENE_FRAME_TIMEOUT_MS`（30000）、`SCENE_LOAD_TIMEOUT_MS`（180000）、`SCENE_TOTAL_TIMEOUT_MIN_S`（300）、`SCENE_TOTAL_MS_PER_FRAME`（4000）、`SCENE_FFMPEG_TIMEOUT_S`（300：本机 4 核实测 libx264 编 600 帧 720p 用 7.4 s，最大场景 1800 帧约 1 分钟，300 s 约 5 倍余量；可写小数）、`SCENE_CLOSE_TIMEOUT_MS`（15000：关浏览器的上限，超时就杀进程）。关掉 scenes：不提供开关，直接回滚；或 `SCENES_MAX_ACTORS=0`（`/scenes` 全部 400）。

## 8. 显存：没有实测，怎么估

软渲染没有显存数据。估算方法（`tools/vram-estimate.mjs`，`service/vram-estimate.mjs`）：**每个 VRM 的模型相关部分 = 贴图（宽×高×4 B×4/3，含 mip）+ 几何（所有网格 accessor 的存储大小，含 morph target）**，再加一个与模型无关的固定部分（Chromium GPU 进程 + 一个 GL 上下文 + 绘制缓冲/MSAA + 着色器；取 120 MiB，**只是猜测**）。

| 模型 | 贴图 | 几何 | 合计 |
|---|---|---|---|
| arona_toon3c.vrm | 362.7 MiB（5 张） | 17.8 | **380** |
| BlueFatFish.vrm | 120.2（8 张） | 2.9 | **123** |
| HatsuneMikuNT.vrm | 218.7（11 张） | 19.7 | **238** |

校准：线上单人平面 VRM 实测总增量 +420…456 MiB（11-06 日志）；估算 120+380 = 500 MiB，偏高约 10%，同量级。**不确定度：模型部分 ×0.6…×1.5**（驱动对齐/拷贝/MSAA resolve/着色器缓存；`renderer.info.memory` 只给个数不给字节）。同一个 VRM 文件放两个角色 = 贴图加载两份（没做共享），按两份算。

门槛 = `max(1200, 固定 + Σ各角色模型 + 房间增量（如有） + 750)`（750 = `/jobs` 的 1200 门槛相对单人实测 ~456 留的余量；Strata 涨 600 MiB 就渲不上）：

| 平面场景（本机 3 个 VRM） | 估算峰值 | 门槛 | 2026-12-01 记录的 3090 空闲 1807 MiB |
|---|---|---|---|
| 1 人 Arona | 500 | 1250 | 过 |
| 2 人 Arona+鱼 | 623 | 1373 | 过 |
| 3 人 +初音 | 862 | 1612 | 过（余 ~200 MiB，**很紧**） |
| 4 人 Arona×2+鱼+初音 | 1242 | 1992 | **507 拒绝** |
| 4 人 鱼+初音+另两个轻量模型 | 视模型 | 视模型 | 可能过 |

房间增量包括 GLB 贴图/几何、环境、阴影和超采样缓冲的粗估；`/scenes/validate` 回 `roomMiB`。示例教室、双人、4096 阴影贴图估算门槛 1902 MiB，GPU 尚未实测。

所以：**4 人同屏在现在的 3090 空闲显存下，含两个 Arona 级大贴图模型的场景会被门槛挡住**；要么释放显存（回到 llama/Strata 轻量 profile），要么后续做贴图降采样/同文件共享（未做）。`/info.scenes.vram.modelMiB` 会列出线上每个模型的估算值。

## 9. 已知限制

* 没有抢话；没有入退场；只有 VRM；没有字幕烧录（`text` 仅记录）。镜头：**仅房间**（平面背景的镜头字段 → `E_SCENE_ROOM`）；滤镜只有 `blue-night` 一个预设，名牌不被滤镜处理。
* 镜头：过渡必须在下一个关键帧前结束（无状态，不能被打断）；数字线性插值不走最短弧（yaw 170→−170 扫过 0）；`keepInside`（别钻出房间）只作用于绕站位点的轨道，`focus`/`follow` 平移之后相机可能进到墙里/家具里（编排方自己看一眼）；`focus` 在地面 x/z 上跟人，并按被聚焦角色自己的头部高度上下移动（`camera.focusHeight`：默认 `auto`，取场景里最高的人为基准；`off` 回到以前的固定高度；写数值则按米偏移）；`follow` 只跟地面 x/z，不跟 `y`（坐着/上台阶的抬升）；`speaker` 模式不看台词内容，默认特写取房间自带 `half`（按竖屏调的，横屏偏紧：用 `speaker.shot` 放松，Arona 教室 640×360 里 `{zoom:1.6, lens:1.6, y:0.05}` 是到膝盖的中景，别的房间/画幅**待验证**）；`to:"camera"` 看的是 t 时刻的相机，镜头在动时即使说话人不动，头部也按 `trackMs` 做反应延迟的平均。
* 滤镜：多用的显存没进门槛（见 3.6）；本机软渲染 640×360 的房间双人，加滤镜后耗时约 1.5 倍（~90 s → ~140 s，同一台机器、非严格对比）；3090 **待验证**。
* look-at：只有头、颈、上身（spine/chest）在转，眼球只做水平跟随；`maxPitchDeg` 默认只有 10°，身高悬殊（大肥鱼看阿罗娜）时仰角会被限住，需要时调大；说话人/对象身体在 0.5 s 内转几百度（如 `move.yaw` 突变 150°）时，头会跟着目标走，角速度由 `trackMs` 限制但仍会比 `easeMs` 的设定快；`to:"camera"` 看的是页面相机位置（平面背景为固定相机，房间为 GLB 相机），不是"观众"的真实视线；同一场景里 `lookAt` 与一次性动作/VRMA 同时驱动 head 时是**叠加**（VRMA 上身层里有点头/挥手，头的最终朝向 = 动画 + 转头）。
* GPU 路径没实测（只用 Mesa llvmpipe 验证了功能）；页面用的 WebGL 能力与 `/jobs` 页面相同，Chromium 参数沿用线上那一套。**每帧耗时的软渲染数字不能当 3090 数据**。
* 名牌字体依赖 3090 的 Chromium 字体回退（部署后看一帧）；署名 drawtext 本机 ffmpeg 没有该滤镜，本机验证里是跳过的，**命令与 `/jobs` 逐字相同**，上线后必须看一帧署名条。
* 宽体 chibi 模型在紧凑模板里会更挤；竖屏 4 人（2×2）在 360×640 上很挤，建议 4 人用横屏。
* mp4 的最后一个不满帧会被 `ffmpeg -t` 截掉（和 `/jobs` 一样）：成片帧数是计划帧数或少 1。
* 每个角色各自加载自己的贴图（同文件重复也是），显存按份数线性涨。
* `E_SCENE_ACTOR_COUNT` 上限 4 是显存现实，不是协议上限；协议字段已为 6 人留空间（模板表可加）。
