# 双人新闻播报：完整流程（阿罗娜执行，hydrogen 创作）

写于 2026-12-02（duo 指示）。早间/晚间同一套，竖屏/横屏只差 `scene.canvas`。
范例：`examples/news-duo-screenplay.json`（格式样例）；脚本：`tools/news_compile.py`；hydrogen 提示词：`docs/hydrogen-news-prompt.md`。

## 0. 分工（先背这个）

| 谁 | 做什么 | 不做什么 |
|---|---|---|
| **hydrogen（Gemini）** | 全部创作：挑新闻要点、台词、谁先谁后、每句的语气、表情、动作、每句的镜头、要不要放全身动画 | — |
| **阿罗娜** | 机械活：搜新闻素材、拼提示词、调 hydrogen、TTS、传 WAV、跑编译脚本、validate、提交、轮询、取片、发群 | **不改台词、不改镜头、不改动作、不自己补写、不"折中"** |
| **duo** | 审片 | — |

硬规则：
1. **任何一步失败，就停下，把原始报错贴给 duo。** 不许自己写剧本顶替 hydrogen，不许降级、换模型、跳步。（hydrogen 503/忙 = 失败，停；最多按第 6 节自动重试 2 次，仍失败就停。）
2. hydrogen 给的内容只做「字段填充」和「格式校验」，不做内容判断。要改内容 = 回 hydrogen 重编。
3. 没有 hydrogen 的输出，就没有片子。

## 1. 固定事实（每次都原样塞给 hydrogen，不要改）

- 渲染服务：3090，`/scenes`（`arona-scene/1`）。竖屏 `canvas.orientation:"portrait"`（720×1280），横屏 `"landscape"`（1280×720），24 fps。
- 房间：`arona_room.glb`（镜头只在房间里可用）。命名视角：`wide / full / half / bust / face`。
- 角色（固定，不让 hydrogen 改）：
  - `arona`：`arona_toon3c.vrm`，名牌「アロナ/阿罗娜」，**scale 0.83**（和普拉娜等高，实测 425:424 像素）。
  - `plana`：`plana_polandick.vrm`，名牌「プラナ/普拉娜」，scale 1。
- 内置动作（`timeline[].action`，每句至多一个）：以 `GET /info` → `vrmModels.<vrm>.actions` 为准，2026-12-02 两个模型都是 `nod / shake / tilt / hop / shy`。
- 表情：**每个角色不一样**，用 `GET /info` → `vrmModels.<vrm>.expressions`，原样给 hydrogen：
  - 阿罗娜 19 个（含 happy / smile / smileEyes / shy / surprised / sad / angry / relaxed / cry / sweat …）。
  - 普拉娜只有 5 个：`smile / happy / angry / sad / relaxed`。**没有 blush**。写了不存在的表情会被整条拒绝。
- 全身动画（`anim.file`）：`GET /info` → `animations` 的文件名（如 `greeting.vrma`、`joy.vrma`、`approval.vrma`、`amusement.vrma` …，附时长）。只用 `layer:"upper"`（上半身，说话时不影响站位）。
- 滤镜：`/scenes` 只有 `blue-night`。**早间、晚间都用**（duo 2026-12-02 要求；我之前写成「早间不写」是错的）。
- 目前的语言：台词语言由 duo 定（日语声线 `arona_jp / plana_jp`，或 qwen 克隆音）。**把语言写进提示词，hydrogen 才不会混语。**

## 2. 总流程（一步一步，每步写明失败怎么办）

```
1. 搜素材 ─ 2. 拼提示词 ─ 3. 调 hydrogen ─ 4. 校验剧本格式 ─ 5. TTS ─ 6. 传 WAV ─ 7. 编译 ─ 8. 提交渲染 ─ 9. 取片发群
```

### 步骤 1：搜新闻素材
- 用 tavily 搜当晚/当早的新闻，取 3–5 条的标题 + 两三句摘要 + 来源链接。
- 只当素材原样交给 hydrogen。不要自己概括、不要自己挑。
- 搜不到 → 停，告诉 duo。

### 步骤 2：拼提示词
- 把 `docs/hydrogen-news-prompt.md` 里「系统提示词」整段原样放进 system，把下面这些填进「变量」：
  `{{DATE}}` `{{EDITION}}`（早间/晚间）`{{CANVAS}}`（portrait/landscape）`{{LANGUAGE}}` `{{TARGET_SECONDS}}`（默认 60–90）
  `{{LINES_HINT}}`（目标秒数÷4）`{{FILTER}}`（早间、晚间都写 `"blue-night"`）`{{MATERIAL}}`（步骤 1 的素材）
  `{{EXPRESSIONS_ARONA}}` `{{EXPRESSIONS_PLANA}}` `{{ACTIONS_ARONA}}` `{{ACTIONS_PLANA}}`（两个角色的表情和动作清单）`{{INFO_ANIMATIONS}}`（全身动画名+时长）`{{VIEWS}}`（房间命名视角）。
  **这 7 个清单每次出片前都现取 `GET /info`，不要照抄文档里的旧值**（模型、动画、视角随时会增减）。
  完整变量表见 `docs/hydrogen-news-prompt.md` 末尾。
- 变量缺一个就停，不要留空发出去。

### 步骤 3：调 hydrogen
- 用 `gemini-api`（`/home/erocrawler/AstrBot/data/bin/gemini-api`），key **固定**：`/AstrBot/data/cmd_config.json` → `provider_sources` 里 `id=google_gemini` 的 `key` 列表，**取末四位是 `xyBg` 的那一把（duo 指定的收费 key），不要用列表第 0 个（末四位 DqqA，非收费）**；`export GEMINI_API_KEY=该值`，不打印、不贴群。key 没找到 = 停，告诉 duo。
- 要求只返回一个 JSON 对象（格式见提示词）。把原始返回存成 `sp_raw.json` 留档。
- 503 / 超时：等 20 秒重试，最多 2 次；还不行 → 停，贴报错给 duo。

### 步骤 4：校验剧本格式（只查格式，不查内容）
逐项检查，任何一项不满足 → 回 hydrogen 重编（第 6 节），不要自己改：
- 是合法 JSON；有 `scene` 和 `lines`；`lines` 2–40 条。
- 每条 `speaker` ∈ {arona, plana}；两人都至少说了一句；**相邻两句同一人不超过 2 连**。
- 每条 `text` 非空，长度合理（日语/中文 ≤ 60 字；超了就是读不完，回 hydrogen 让它拆）。
- `expr` 里的表情名必须在该说话人的表情清单里；`action` ∈ {nod, shake, tilt, hop, shy} 或空。
- `anim.file` 必须在 `/info.animations`；`shot.view` ∈ {wide, full, half, bust, face}；`focus` ∈ {arona, plana} 或空；`to` ∈ {camera, arona, plana}（不能指自己）。
- `scene.actors` 与第 1 节固定事实一致（vrm、scale 不能被改）。

### 步骤 5：TTS（每句一个 WAV）
- 用说话人对应的声线：阿罗娜 → 阿罗娜音色，普拉娜 → 普拉娜音色（qwen 克隆音，**音色 ID 固定**：阿罗娜 `qwen-audio-3.0-tts-flash-arona-6a03132cb55d4e25915403d5518195da`，普拉娜 `qwen-audio-3.0-tts-flash-plana-2d67827f11d1435d88a8695b54380e78`；旧的 `plana-04df3b…` 不要用。ID 取自阿罗娜 12-03 的说明，我没有在 qwen 侧核实它们存在）。
- 文本 = `lines[i].text` 原文，一个字不改。`tone` 只用于选 TTS 的语气参数（如果该声线支持），不支持就忽略。
- 输出必须是 **16-bit PCM WAV**。**Genie-TTS 出来的 WAV 头是流式占位（时长会算成 67108 秒）**，要用 Python `wave` 重写头再传，或 `ffmpeg -i in.wav -c:a pcm_s16le out.wav`。
- 单句时长 > 12 秒或 < 0.8 秒 → 当格式问题，回 hydrogen 重编（拆句/合并）。

### 步骤 6：上传 WAV
- `PUT /assets/audio/news<日期>_<序号>_<lineId>.wav`（只允许字母数字下划线点减号，≤80 字符，`.wav` 结尾，同名覆盖）。
- 把上传后的文件名写回 `lines[i].audio`。有一句没传成功 → 停。

### 步骤 7：编译（脚本，不动脑子）
```bash
python3 render-service/tools/news_compile.py --screenplay sp.json --out scene.json \
        --base http://127.0.0.1:27662 --key-file /workspace/plana-render/.key
# 阿罗娜在别的机器上：--base https://arona.gmgard.com，key 用同一把 x-render-key
```
- 它做的事：1) 把 `scene`+`lines` 拼成 `arona-scene/1`（身体朝镜头、`lookAt:auto`、高亮关、名牌开）；2) 先 `/scenes/validate` 一遍拿到每句的起止时间；3) 把「第几句用什么镜头/动画」换算成绝对时间写进 `camera.viewTimeline` 和 `actors[].animations`，镜头在句首前 0.15 秒开始过渡、最后一句后 0.3 秒退回基础视角；4) 再 validate。
- 输出一行 JSON：`{"ok":true,"frames":..,"videoSec":..,"estSec":..,"vramGateMiB":..,"cameraSwitches":..}` → 继续；`{"ok":false,"errors":[…]}`（退出码 2）→ 第 6 节。

### 步骤 8：提交渲染
- `POST /scenes` 提交 `scene.json`，取 `id`；先确认 `id` 是 12 位十六进制，不是就是报错，停。
- 轮询 `GET /scenes/<id>`，每 3 秒一次；`state` = `done` / `error`。**不要在报错时空等**：`id` 不合法就不要进轮询。
- 门槛：`/info.freeVramMiB` 约 1807，门槛 `vramGateMiB` 超过它会 507。507 → 停，告诉 duo。
- 渲染耗时参考：27.5 秒的双人房间片约 41–49 秒渲染；竖屏 12.6 秒（304 帧，含镜头切换和一段上半身动画）renderSec 25.4 秒。

### 步骤 9：取片发群
- `GET /scenes/<id>/video.mp4`，存本地。
- 发群：**用群文件**（NapCat 的 `upload_group_file`；`message` 工具直接发 mp4 会显示 sent 但群里看不到）。`scripts/send_groupfile.py` 是普拉娜这边工作区的脚本，**阿罗娜没有它**，用你自己平时发群文件的方式即可。验收：接口返回 `retcode: 0` 且带 `file_id`。
- 同时把 `sp.json`（剧本）和 `scene.json` 留档到 `news/<日期>/`，让 duo 能复盘。

## 3. 格式细节（给阿罗娜核对用）

**脚本强制的固定项**：`tools/news_compile.py` 会无视 hydrogen 写的 `scene.actors`（固定为阿罗娜 scale 0.83 / 普拉娜 scale 1）；竖屏时无视 `scene.base_view` 和 `scene.cx`，强制用下面的全景机位和站位；竖屏下 `shot.view:"wide"` 自动换成这个全景机位（命名视角 wide 在竖屏里人物太小）。所以 hydrogen 抄错或漏写这几项不影响出片。

**剧本 `sp.json`** 由 hydrogen 产出，阿罗娜只补 `lines[i].audio`：
```
{
  "meta": {"date","title","language"},
  "scene": {"canvas","layout":"duo-lr","room":"arona_room.glb","base_view":"wide"|{x,y,zoom,pitch,yaw,lens},
            "cx":{"arona":0.42,"plana":0.58},"nameplate":true,"filter":null|"blue-night",
            "actors":[{"id","vrm","name","scale"}, …]},
  "lines":[{"id","speaker","tone","text","expr","action","to","gap","shot":{"view","focus","dur","lens"},
            "anim":{"file","layer","offset","actor"}}]
}
```
- 竖屏全景推荐：`base_view = {"x":0,"y":0.33,"zoom":2.6,"pitch":0,"yaw":0,"lens":1}`，`cx = {"arona":0.42,"plana":0.58}`（实测两人全身入画、等高）。竖屏用房间命名视角 `wide` 时人物只占画面约 20% 高，不推荐。
- 竖屏的景别由脚本换算（hydrogen 照常写 `view` 名字，**不需要写数字**）：`wide` = 上面的两人全景；`full` = 单人头到脚；`half` = 单人头到膝（大部分上半身，推荐的主力特写）；`bust` / `face` 沿用房间视角（头肩 / 脸）。
- `shot.view` 写命名视角，`focus` 写说话人 id 才会框到那个人（否则框两人中间的墙）。特写（`half/bust/face`）推荐都写 `focus`。
- `to:"camera"` = 对屏幕前的老师说话（看镜头）；两人之间对话写对方 id。
- 阿罗娜不要直接改 `scene.json`；要改就回 hydrogen。

## 4. 已知限制（别白折腾）
- 走公网 `https://arona.gmgard.com` 时，请求头必须带浏览器样的 `User-Agent`。Python `urllib` 默认的 UA 会被 Cloudflare 拒绝：`403`，正文 `error code: 1010`。这和 `content-type` 无关（2026-12-02 实测：同一把 key，默认 UA 403，加 UA 200；curl 默认 UA 200）。`news_compile.py` 已带 UA；阿罗娜自己写的请求代码也要带。
- 普拉娜表情只有 5 个，没有脸红；阿罗娜有 19 个，用 `/info` 为准。
- 普拉娜模型 `plana_polandick.vrm` 内置授权写「禁止再分发」，与来源页面（CC BY 4.0）不一致；公开发布前要 duo 判断。
- `/scenes` 页面**没有开场弹簧骨预热**，第一帧头发/衣服可能被甩开约 1 秒。`/jobs` 有 `warm` 参数，`/scenes` 没有。遇到就告诉 duo，不要自己裁视频。
- 高亮（说话人放大/变暗）默认关：平面背景下它会缩放人物并带来衣服抖动。编译脚本固定关。
- 没有字幕、没有 BGM；署名条自动烧在左下角。
- 滤镜子参数（bloom/dof/grade…）没调过，用 `"blue-night"` 默认。

## 5. 验收（阿罗娜只做机械检查，好坏由 duo 判）
1. `video.mp4` 存在，大小 > 100 KB。
2. 视频时长与 `/scenes/<id>` 的 `videoSec` 相差 < 0.5 秒。
3. 抽三帧（开头、中间、结尾）一并发群，方便 duo 一眼看构图。（本机没有 ffmpeg 就用 python `cv2` 抽帧。）

## 6. 出错时怎么办（只有两种出路）
- **剧本格式不合格 / compile 返回 ok:false**：把「原始剧本 + 原始报错」一起发回 hydrogen，让它**修正后完整重发**。最多 2 轮。
- 2 轮后仍不行，或者是 hydrogen/渲染服务/TTS 本身挂了：**停**。把现场（报错原文、`/scenes/<id>` 回包、`sp_raw.json`）发给 duo，不要自己继续。
