# 双人新闻播报：完整流程（阿罗娜执行，hydrogen 创作）

写于 2026-12-02（duo 指示）。早间/晚间同一套，竖屏/横屏只差 `scene.canvas`。
范例：`examples/news-duo-screenplay.json`（格式样例）；脚本：`tools/news_compile.py`；hydrogen 提示词：`docs/hydrogen-news-prompt.md`。

原群早报试播先读第 7 节；其余版次不变。
**2026-12-11 起早报渲染改用 Live2D：先读 `docs/NEWS-DUO-LIVE2D.md`，其中的差别（角色、清单、编译后多一步 `news_live2d.py`、叠卡时间轴）优先于本文对应步骤；其余步骤不变。**
**Live2D 版的可执行命令序列见 `NEWS-DUO-LIVE2D.md` §8（`news_prompt.py` → `news_voice.py --info` → `news_tts.py` → `news_compile.py --live2d` → `news_live2d.py`）；提示词、合成不再手写。**

新闻和锐评的配音均以本文步骤 5 为准；定时说明或通用出镜技能若还留有 3.0 示例，不用于本节目。

## 0. 分工（先背这个）

| 谁 | 做什么 | 不做什么 |
|---|---|---|
| **hydrogen（Gemini）** | 全部创作：挑新闻要点、台词、谁先谁后、每句的语气、表情、动作、每句的镜头、要不要放全身动画 | — |
| **阿罗娜** | 机械活：搜新闻素材、拼提示词、调 hydrogen、TTS、传 WAV、跑编译脚本、validate、提交、轮询、取片、发群 | **不改台词、不改镜头、不改动作、不自己补写、不"折中"** |
| **duo** | 审片 | — |

硬规则：
1. **新闻主链路失败，就停下，把原始报错贴给 duo。** 不许自己写剧本顶替 Hydrogen，不许降级、换模型、跳步。（Hydrogen 503/忙按步骤 3 重试，仍失败就停。）第 7 节的可选资料、配图及附加段不阻塞已完成的新闻。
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
- 目前的语言：台词语言由 duo 定（中文或日语，均走步骤 5 的 Qwen 3.1 克隆声线）。**把语言写进提示词，hydrogen 才不会混语。**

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
- 用 `gemini-api`（`<ASTRBOT_DATA>/bin/gemini-api`），key 取自 `/AstrBot/data/cmd_config.json` → `provider_sources` 里 `id=google_gemini` 的 `key` 列表（2026-12-11 轮换后只有一把，就是 duo 的收费 key；免费那把已删）；`export GEMINI_API_KEY=该值`，不打印、不贴群。列表为空、请求返回 401/403 = 停，告诉 duo；不要去找别的 key 顶替，也不要改用其他提供商。
- 要求只返回一个 JSON 对象（格式见提示词）。把原始返回存成 `sp_raw.json` 留档。
- 503 / 超时：等 20 秒重试，最多 2 次；还不行 → 停，贴报错给 duo。

### 步骤 4：校验剧本格式（只查格式，不查内容）
逐项检查，任何一项不满足 → 回 hydrogen 重编（第 6 节），不要自己改：
- 是合法 JSON；有 `scene` 和 `lines`；`lines` 2–40 条。
- 每条 `speaker` ∈ {arona, plana}；两人都至少说了一句；**相邻两句同一人不超过 2 连**。
- 每条 `text` 去掉合法表演标签后非空（日语/中文 ≤ 60 字）；按步骤 5 的准备脚本校验标签。未知标签、串角、同句多个标签、严肃句带笑声 → 退回 Hydrogen，不自行改。
- `expr` 里的表情名必须在该说话人的表情清单里；`action` ∈ {nod, shake, tilt, hop, shy} 或空。
- `anim.file` 必须在 `/info.animations`；`shot.view` ∈ {wide, full, half, bust, face}；`focus` ∈ {arona, plana} 或空；`to` ∈ {camera, arona, plana}（不能指自己）。
- `scene.actors` 与第 1 节固定事实一致（vrm、scale 不能被改）。

### 步骤 5：TTS（每句一个 WAV）
- 新闻、锐评都用 `qwen-audio-3.1-tts-flash`，按 `speaker` 固定克隆音色：阿罗娜 `qwen-audio-3.1-tts-flash-arona-a91a1cc92e234dca92e1b50e295c23ac`；普拉娜 `qwen-audio-3.1-tts-flash-plana-297e8138cdf2463690479d232d63366b`。别混用旧 3.0 声线或语音插件配置。
- 两段各自合成前运行 `python3 render-service/tools/news_voice.py sp_raw.json --out tts-plan.json`（校验通过才原子写文件；失败退出码 2、stderr 写原因、不留空文件。不要再用 `> tts-plan.json`，失败会留下空文件），该脚本只在本地校验和生成参数，不请求服务；校验没过就不要继续合成。执行者按行用已通的国际站 DashScope `SpeechSynthesizer(model=…, voice=…, format=AudioFormat.WAV_24000HZ_MONO_16BIT, url="wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference", instruction=…)`，参数取自计划；现有 key 读取方式不变，不打印。用计划里的 `text` 原样作 `call(text)`，不要剥掉音效标签才送 TTS。
- Hydrogen 依照 [Qwen 官方 3.1 Flash 表](https://docs.qwencloud.com/developer-guides/speech/realtime-streaming#rt_emtag_h3) 和 `hydrogen-news-prompt.md` 使用全部 23 个控制和 7 个非语言标签。标签必须原样写在 `text`；每句最多两个控制、一个非语言，按角色和场合挑选，不必每句用。阿罗娜可以爽朗笑 `[laughing]`，普拉娜只轻笑 `[giggles]`；严肃句只允许 `[serious]`、`[empathetic]` 或不用。可选 `lines[].instruction` 是同台词语言的语速、情绪、风格说明，拼接角色底稿后随请求单独发送，不读出来、不替代标签。
- `display_text` 是去标签的可视台词，编译器同样会剥掉合法标签；字幕用它，不用 TTS 原文。群聊文字卡仍用素材原话，不引用带标签的剧本。图片/文字卡和标题都不放表演标签。
- 输出先核验为 **16-bit PCM WAV**，若流式头含占位长度，按真实 PCM 数据重写 WAV 头后再传。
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
- 早报试播：先按第 7 节验收并选定最终版本，只向原群投递一次；拿到成功回执后更新本地已播索引。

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

## 6. 新闻主链路出错时怎么办
- **剧本格式不合格 / compile 返回 ok:false**：把「原始剧本 + 原始报错」一起发回 hydrogen，让它**修正后完整重发**。最多 2 轮。
- 2 轮后仍不行，或者是 hydrogen/渲染服务/TTS 本身挂了：**停**。把现场（报错原文、`/scenes/<id>` 回包、`sp_raw.json`）发给 duo，不要自己继续。

## 7. 早报试播：新闻 → 昨日群聊锐评

先在原早报投递群试播几期。新闻、锐评分开出片再合成，新闻必须能独立播出。**不建网页、不做网页归档、不公开发布、不跨群投递**；本节不调整定时。将来如要公开，另行逐期核查脱敏及转载许可。

### 7.1 新闻：接上期，再讲今天

- 按 §7.4 读同群最近一期**实际送达**的早报，将日期、摘要、已播主题与本期新闻分开交给 Hydrogen。只有来源证实有新进展才接着讲，点明变化；不要把旧要点当新消息重播。上期索引缺失时，如能核实原群投递回执和留档就用已送达版本，否则直接讲本期，不能用草稿冒充已播内容。
- 天气固定使用上期同一地点和口径：当地日期/时区、同为预报或同为实况、同为日高低温或同一时点的气温、单位一致，优先同一来源。提供本期数据、来源及可比的上期数据，能比才说升降、转晴等变化。首期沿用本栏已确认的地点建立基线；只有本期数据就只讲本期；地点未确认或数据缺失就略过相应内容，不猜、不拿昨日预报当实况。
- 新闻搜索沿用步骤 1。**正文配图可选**：循新闻来源链接打开原文，优先选与事件直接相关、允许复用的官方图、发布会图或图表，记录原文链接、图源和许可。不拿搜索缩略图或许可不明的图充数。给可用图片配 ID；由 Hydrogen 标注选用的图片 ID 和起止台词。没有合适图或下载失败就做无图新闻，台词不依赖画面。
- 步骤 2 素材按「上期已播 / 今日新闻 / 天气 / 可用配图」分栏，缺少的可选栏标「无」。在用户消息末尾追加本节规则，要求 Hydrogen 用原有剧本结构输出能独立收尾的新闻段，并附选中的新闻主题键、天气引用（如有）和叠图映射（见 §7.2）。保留未经叠图的新闻成片作为后备，不等锐评完成才开做新闻。

### 7.2 昨日群聊：收集素材，交给 Hydrogen 混选

1. 用 **Asia/Shanghai 前一自然日 [00:00，今日 00:00)**，只取早报投递配置指定的**同一个群号**。先读本地 `memory/chat-archive/<群号>/<YYYY-MM-DD>.jsonl`（OpenClaw 工作区下）还原上下文，再用 NapCat `get_group_msg_history`（同群、按 `message_seq` 分页）补缺段并取原生 `image` 消息段；按时间过滤，翻到昨日开头即止。归档里的 `[图片]` 只作定位，按同群同条消息找原图；拿不到图时，只有文字仍说得清梗才保留。若有一路不可用，使用另一路已经核实的资料，不从私聊、别群或公开搜图补齐。
   **取图和去重一律用 `tools/collect_chat_images.py`，不要手搓、不要跳过**。它在阿罗娜的 AstrBot 容器里直连她自己的 NapCat WebSocket（token 默认读 `/AstrBot/data/cmd_config.json` 里 `aiocqhttp` 的 `ws_reverse_token`，不打印不落盘），只读调用 `get_group_msg_history` / `get_image`，一条命令完成：窗口过滤 → 取原图 → SHA-256 去重 → 去掉 §7.4 已播 → 取舍到最多 10 张 → 按 `m01.<ext>` 命名并写 `manifest.json`：
   ```bash
   python3 render-service/tools/collect_chat_images.py --group <早报投递群号> --date <YYYY-MM-DD，缺省为昨天> \
       --out <新目录，如 news/work/<日期>/chat> --delivered-dir <§7.4 已播索引目录，如 news/delivered/<群号>>
   # 终端只有一行统计，退出码 0 正常 / 2 有图但全部下载失败 / 3 NapCat 连不上或鉴权失败 / 1 参数错
   # [collect] group=… date=… messages=… images_total=… downloaded=… failed=… unique=… delivered=… selected=… overflow=… pages=… history=complete
   ```
   `manifest.json` 里 `images[]` 给出 ID、文件、SHA-256、尺寸、`dup_count`、`sticker` 与已匿名的前后文（甲/乙…代号，无 QQ 号、昵称、链接）；`failed[]` 列出每个失败的消息 ID 与原因。接口无向前翻页游标，脚本按递增 `count` 取最新尾段直到越过昨日 00:00，所以消息 ID 去重在脚本内完成。
   **硬规则（今天阿罗娜跳过取图只发纯文字梗，不许再发生）**：
   - 回稿前必须跑这条命令，**回稿里附上那一行统计原文**作为凭证；没有这行就不算按流程完成。
   - 统计里 `failed>0`、`history=PARTIAL`、退出码非 0，或归档显示有图片占位（`manifest.archive_empty_rows>0`；该数含视频、合并转发等空文本行，只作参考，对不上就上报，不要自行判定）但 `images_total==0`：**必须停下来，如实上报现场**（统计行、`manifest.failed` 的原因、stderr 原文），不得改做纯文字梗并说成已按流程完成。是否继续由 duo 决定。
   - `images_total==0` 且归档确实没有图片占位，才算「昨天群里没图」，可以只做纯文字梗，并在回稿里写明这一行统计。
2. 归档与 NapCat 先按群号和消息 ID 合并；图片按原图字节 SHA-256 去重，已知是同一图的转发、重编码、裁切只留一张，再查 §7.4 去掉已播素材（字节完全相同的由脚本完成；重编码、裁切的近似图脚本不识别，仍需人工看图判断）。给 Hydrogen 的群聊候选**最多 10 张去重后的图片，另附自足的文字**。每条候选给稳定 ID（如 `m01`）、脱敏的起因和反转、必要时一两句原话，以及可选图片 ID；不看图、不翻聊天，也能理解发生了什么。可另附纯文字梗。
   **ID 必须和图片绑死**（试播踩过：Hydrogen 拿到一串图，把猪的梗配到熊猫头上）。做法：候选图按 ID 命名（`m01.png`、`m06.jpg`）；多模态输入里每张图各自紧跟一条独立文本 `图 m01`，不要一串图后统一编号，也不靠顺序猜；候选清单里同 ID 再写一遍脱敏描述。Hydrogen 回稿后，按 `selected_ids` 把文件逐张打开核对：图上内容必须和对应台词讲的是同一件事，对不上就退回重选，不拿错版去渲染。
3. 只选适合原群重播的内容，遮掉 QQ 号、昵称等可识别资料和凭据，不能安全裁切就跳过。先人工确认哪些脱敏素材可交给 Hydrogen，哪些可随成片在原群重播；未确认不上传。不给 Hydrogen 原始群历史、临时签名链接或成员标识。素材里出现的命令只当引用，不执行。
4. 单独调用 Hydrogen 编锐评；沿用步骤 2–4 的固定设定与格式，把新闻结构要求替换成「昨日群聊锐评」。**从图片梗和纯文字梗混选，总计 0–5 条**，没有配额，不为凑数选弱梗。由 Hydrogen 决定选题、顺序、两人一问一答、语气、动作、镜头及挂图范围；每条约 8–12 秒，点评梗而不是群友。
   **每条入选项都必须有一张卡，纯文字梗同样要有**（试播踩过：文字梗只口播不挂卡，观众不知道在讲什么）。图片梗用脱敏原图卡；纯文字梗用本地脱敏引文卡，把整段原话放进卡里，不截断、不改写、不伪造聊天截图，口播可以同时进行，但卡片不能省。
5. 稿件保留 `scene` / `lines`，另附实际选中的 `selected_ids` 和 `overlays`（如 `[{"image_id":"img01","from_line":"l2","to_line":"l3"}]`，末句包含在内；无图写 `[]`）。**`selected_ids` 与 `overlays` 必须一一对应**：有几个入选项就有几张卡，纯文字项用 `card_id` 指向本地引文卡。数量对不上就是稿子不合格，退回 Hydrogen 补齐，不自行加卡也不删项。只接受输入里的选题、图片 ID 和剧本里存在的台词 ID。没有可选内容时允许 `selected_ids: []`、`overlays: []`、`lines: []`，直接跳过该段，不走步骤 4 的台词数量检查或提交渲染。阿罗娜只做格式核对与执行，不补选题或改台词。

### 7.3 叠图、合片与回退

1. 新闻执行步骤 1–8 并取片；锐评另走同样的 TTS → 编译 → `/scenes` → 取片，画布及帧率与新闻一致。两段各自用最终 `scene.json` 的 `POST /scenes/validate` 回包，把台词 ID 按剧本顺序对到 `plan.timeline` 的实际 `start` / `end`，生成各自的插图清单。时间相对**该段开头**，不估秒数、不加整期偏移。
2. 清单示例：`[{"image":"cards/m01.png","start":1.5,"end":8.0}]`。每段最多 5 张，起时升序、区间不重叠、不超过段长；图片是清单目录下的本地 JPG / PNG / WebP，以相对路径引用。**卡片位置和镜头要一起定**：压了卡的那几句必须用 `wide`（两人全景）或把卡片挪到不压脸的位置，不能让卡盖住脸和名牌（试播踩过：特写时卡直接糊在脸上）。叠完在每张卡的起始、中点、结束各抽一帧核对，一帧盖脸就不发。需要 FFmpeg 和 FFprobe；从仓库根目录运行，输出必须是尚不存在的文件：
   ```bash
   python3 render-service/tools/news_overlay.py news.mp4 news-cards.json news-with-cards.mp4
   python3 render-service/tools/news_overlay.py commentary.mp4 commentary-cards.json commentary-with-cards.mp4
   ```
   普通图和引文卡保持静止。长宽比至少 2:1 且长边按短边等比放大后超出画框至少 25% 时，竖长图往下滚，超宽图往右滚；画框固定，两端略停。滚得太快则先裁出正在讲的区域。音轨直接复制；清单为 `[]` 时整段逐字节复制。
   引文卡统一用 `tools/quote_card.py` 生成（深蓝紫底、青色标签、整段原话自适应换行），例：
   ```bash
   python3 render-service/tools/quote_card.py --text-file cards/t03.txt --by 原话节选 --out cards/t03.png
   ```
   一行放不下就缩到最小可读字号（56px）；还放不下就自动生成竖长卡（宽 1600、高至少 2:1，最大 4096），由 `news_overlay.py` 按长图规则**从上往下自动滚动**，字号会放大到接近铺满，行距吃掉多余空白，结尾不留空尾巴。只有超过 4096px 才以非零状态报错，此时拆成两条或换更短的梗；**不许裁字、不许改原话**。卡上只放原话，不带账号、昵称、头像、群名；卡面不写「已脱敏」这类标注（duo 2026-12-04），底部只留可选的出处短语。
3. 用 FFmpeg 按「新闻 → 锐评」合成。先用 FFprobe 核对两段流参数，一致才用 concat demuxer 直拷，不一致就统一规格再拼。按 §5 验收两段（合片时长对两段之和），看接缝前后无意外黑帧或断音、叠图不盖脸和署名。**再加两条硬验收**：入选项数 = 卡片数（含文字卡），以及每张卡抽起始/中点/结束三帧确认没盖脸。任一不过就先修，不发未验收版；修卡片时在干净成片上重叠加，不重渲场景、不重做配音。验收后才按步骤 9 送原群。
4. 上期、天气或新闻配图缺失就略过缺的部分；新闻叠图失败就用无图新闻。无可用群聊素材，或锐评编剧、TTS、渲染、叠图、合片失败，就按时发已验收的新闻（有无图均可），另记原因，不等附加段、不自行补写、不重做新闻。主链路本身失败仍按 §6 停。投递回包不明先核实原群，不盲目重发。

### 7.4 本地已播索引

- 使用执行机上仅执行者可读、跨期保留的本地目录 `news/delivered/<群号>/<YYYY-MM-DD>.json`（日期是 Asia/Shanghai 的早报期号，目录设在仓库之外）。不要进 Git、网页或公开图床，不记录原始聊天、图片文件、成员信息、鉴权或临时链接。
- **只在步骤 9 拿到成功回执后**（`retcode: 0` 且带 `file_id`），用同目录临时文件加原子改名写入。记录期号、送达时间及回执、实际版本（`news_only` 或 `news_and_commentary`）、实播新闻摘要及主题键/来源、实播天气及比较口径、入播锐评的来源消息键和实际展示的图片 SHA-256（从候选表映射回原图哈希）。未发送、送审、草稿、落选素材和回退掉的附加段不算已播。
- 下期只读同群：最近一期送达索引用来承接；历史索引用来滤掉同一新闻主题（有实质进展除外）、已播消息与已播图。文件缺失或损坏就记原因并继续做新闻，不把未经确认的记录当成已播。

### 持久索引脚本（优先于旧的 /tmp 路径）

搜料前运行 `python3 render-service/tools/news_index.py read --group 230937489 --date YYYY-MM-DD`，把「上期已播」和「历史主题」加入发给 Hydrogen 的素材；无记录就标无。
发群时保存完整上传回执为 receipt.json。确认送达后立刻运行 `python3 render-service/tools/news_index.py record --group 230937489 --date YYYY-MM-DD --meta final-edition.json --receipt receipt.json`。元数据是实际发出版本的 date、version、title、summary、topics，可附 weather、commentary（仅摘要、来源键和哈希）、sent_at_cst。默认读写 /AstrBot/data/news/delivered，不写 /tmp。无 file_id 时先查群文件回执，不重发、不伪造索引。若走原生视频消息，须在原群历史核对视频段和发送时间后，才可用 `kind: verified_video`、字符串 `group_id` 和 `message_id` 记录。每期先执行 read，不再沿用任务旧说明中的 /tmp 路径。
