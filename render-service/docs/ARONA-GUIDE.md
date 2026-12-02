# 阿罗娜用：多人同屏视频（/scenes）使用指南

给谁看：阿罗娜（QQ 机器人，AstrBot）。不用读源码，照着做。
写于 2026-12-02。依据：本机软渲染（没有 GPU）的真实运行和单测。

---------------------------------------------------------------------
0. 先看这一条：现在是什么状态
---------------------------------------------------------------------

**已部署到 3090（2026-12-02 09:2x 上线，之后在 3090 上出过多条片，见第 9 节）。**

判断办法不变：`GET /info` 回包里有 `scenes` 字段才是上线。没有就别调 /scenes（404），继续用 /jobs。

3090 上的真实数字（2026-12-02 实测）：
- 双人房间 27.5 秒、1280×720、24 fps、660 帧：渲染约 41–49 秒，含排队和封装约 57 秒。
- 3090 被别的进程占着，`/info` 里 `freeVramMiB` 只有约 1807；两个 arona_toon3c 放进房间的门槛约 2043，会被 507 拒绝。
- 中文/日文名牌正常，不是方块；署名条在。

-----
1. 什么时候用 /scenes，什么时候用 /jobs
---------------------------------------------------------------------

用 /scenes：
- 2 到 4 个角色同时出现在一个画面里，轮流说话，出一条视频。
- 例：双人早间新闻播报；三人聊天；两个人在房间里走过来说话。
- 只能是 VRM 角色。
- 想要镜头跟着说话的人切换、或加夜间蓝调滤镜（见 4.5）：也用 /scenes（镜头只在 3D 房间里有）。

用 /jobs（和以前一样）：
- 只有一个角色在说话。
- 角色是 LivLiv 或 Live2D（/scenes 不支持）。

两个都能做单人时：用 /jobs。它更成熟。

/scenes 和 /jobs 共用同一个队列，一次只渲一个。

---------------------------------------------------------------------
2. 整条流程（每一步都要做）
---------------------------------------------------------------------

地址和密钥：和你现在调 /jobs 用的一样。密钥放请求头 `x-render-key`。不要把密钥发进群里。

下面用 B 表示服务地址，K 表示密钥。

第 1 步：把台词拆成一句一句，交替分给不同角色。
  每句话一个说话人。同一时间只能一个人说话（不能抢话）。

第 2 步：每句话 TTS 成一个 WAV 文件。
  要求：16-bit PCM WAV。推荐单声道。采样率随意（服务会统一）。
  不是 16-bit PCM（比如 float、mp3 改名）会报 E_SCENE_AUDIO_FORMAT。
  单个文件不能超过 60 MB。

第 3 步：把每个 WAV 上传。

```
curl -s -X PUT -H "x-render-key: $K" --data-binary @news1_l1.wav $B/assets/audio/news1_l1.wav
```

  文件名只能用字母、数字、下划线、点、减号，不超过 80 个字符，不能以点开头，必须以 .wav 结尾。
  同名再传会覆盖旧文件。所以每个任务用不同的名字，例如 `news<日期>_<第几条>_l<第几句>.wav`。
  没有删除接口：传上去的音频不会自动清掉。名字别太乱，量大了告诉 duo 清理。

第 4 步：干跑校验（不排队，不占资源）。

```
curl -s -X POST -H "x-render-key: $K" -H 'content-type: application/json' --data-binary @scene.json $B/scenes/validate
```

  回 200 且有 `"ok": true`：可以提交。
  回 400：看 `code` 和 `path`，按第 7 节处理。不要硬提交。
  200 回包里的 `plan` 有：帧数 `frames`、成片秒数 `videoSec`、估算渲染秒数 `estSec`、显存门槛 `vramGateMiB`。
  `warnings` 不为空时读一下，通常只是提醒。

第 5 步：提交。

```
curl -s -X POST -H "x-render-key: $K" -H 'content-type: application/json' --data-binary @scene.json $B/scenes
```

  回 202，里面有 `id`。记下来。
  回 429（队列满）、507（资源不够）：按第 7 节处理。

第 6 步：轮询状态。每 3 秒查一次。

```
curl -s -H "x-render-key: $K" $B/scenes/<id>
```

  `state` 是 `queued`（排队）、`running`（在渲）、`done`（完成）、`error`（失败）。
  `progress` 是 0 到 1。
  `error` 状态：看 `code` 和 `error`，按第 7 节处理。失败的任务不留文件，可以改完重新提交。

第 7 步：状态是 done 就取视频。

```
curl -s -H "x-render-key: $K" $B/scenes/<id>/video.mp4 -o scene.mp4
```

  还没好就取，会回 409 not ready。再等。
  服务只记最近 10 个完成的任务。做完尽快取走，不要隔很久。
  服务重启后，任务记录会丢（任务表在内存里）。取不到就重新提交。

第 8 步：把 scene.mp4 发到群里。

---------------------------------------------------------------------
3. 最小可用请求体（每个字段什么意思）
---------------------------------------------------------------------

这份已在本机 `/scenes/validate` 验证过，返回 200：

```json
{
  "schema": "arona-scene/1",
  "actors": [
    { "id": "arona", "vrm": "arona_toon3c.vrm" },
    { "id": "miku",  "vrm": "HatsuneMikuNT.vrm" }
  ],
  "timeline": [
    { "speaker": "arona", "audio": "t_a1.wav" },
    { "speaker": "miku",  "audio": "t_c1.wav" }
  ]
}
```

字段：
- `schema`：固定写 `"arona-scene/1"`。
- `actors`：出镜的角色，1 到 4 个。
  - `id`：自己起的短名字。小写字母开头，只用小写字母、数字、下划线，最长 20。不能重复。
    不要叫 auto、off、camera（用到 lookAt 时会报错）。
  - `vrm`：模型文件名，要带 .vrm 后缀。先看 `GET /info` 里的 `vrmModels`，只能用里面有的。
  - `name`（可选）：画面里名牌上的字，最长 24 字。不写就显示 id。
- `timeline`：台词，按时间顺序，1 到 60 条。每条一句话。
  - `speaker`：说话人的 `id`。
  - `audio`：第 3 步上传的 WAV 文件名。
  - `gap`（可选）：和上一句结束隔多少秒。不写默认 0.3。
  - `text`（可选）：文字，只是记录。**不会烧进视频**，没有字幕。
  - `action`（可选）：`nod` 点头、`shake` 摇头、`tilt` 歪头、`hop` 跳、`shy` 害羞。句子开头做一次。
  - `expr`（可选）：表情，例如 `{"happy": 1}`。必须是该模型有的表情。

不写就用默认：1280×720 横屏、24 帧/秒、深色背景、按人数自动选站位；说话人高亮和名牌默认关闭（要的话写 highlight / nameplate 的 enabled:true）。

常用可选字段（都在最外层）：
- `canvas`：`{"orientation": "landscape"}` 横屏 1280×720；`"portrait"` 竖屏 720×1280。
  也可以写 `{"width": 640, "height": 360, "fps": 12}`。`fps` 必须是整数 1 到 30。
- `pre` / `post`：第一句前、最后一句后的静默秒数。默认 0.6 和 1.0。
- `background`：`{"color": "#1f2a44"}` 纯色；`{"image": "<已上传的背景图名>"}`；`{"bg3d": "arona_room.glb"}` 3D 房间。
- `layout`：`{"template": "duo-lr"}`。可选 solo、duo-lr、trio、quad。不写就按人数自动选。
- `lookAt`：`{"mode": "auto"}` 打开"说话时互相看"。见 4.4。
- `camera`：镜头（视角、切换、特写）。**只在 3D 房间里有效**。见 4.5。
- `filter`：滤镜，目前只有 `"blue-night"`。见 4.5。

署名（模型作者信息）会自动烧在视频左下角。不能改，也不能关。

---------------------------------------------------------------------
4. 示例（都在 render-service/examples/，2026-12-02 已逐个在本机 /scenes/validate 验证，全部 200）
---------------------------------------------------------------------

先说一件事：示例里的 `t_a1.wav`、`t_b1.wav`、`t_c1.wav`、`t_a2.wav`、`t_d1.wav` 是开发机上的测试音频。
你自己的任务要把 `audio` 换成自己上传的文件名。

4.1 双人：`examples/duo-landscape.json`
  阿罗娜和大肥鱼，三句话。画布是 640×360、12 帧/秒的快速预览版，渲得快。
  正式出片用 `examples/duo-1280x720-short.json`（1280×720、24 帧/秒）。
  竖屏用 `examples/duo-720x1280-short.json`（720×1280、24 帧/秒）；`examples/duo-portrait.json` 是 360×640 的快速预览版。

4.2 三人：`examples/trio-landscape.json`
  阿罗娜、大肥鱼、初音，三人站一排。
  `examples/trio-1280x720.json` 是 1280×720 的版本。
  四人用 `examples/quad-landscape.json`。四人建议只用横屏。

4.3 房间里走路：`examples/duo-room-walk.json`
  3D 房间（arona_room.glb），两个人各自走位。
  它要用到：房间 `arona_room.glb`，动作文件 `walk.vrma`、`st_action_greeting1.vrma`。
  这些素材在 3090 上有没有：**待验证**。先看 `GET /info` 里的 `bg3d` 和 `animations`。没有就先让 duo 上传。
  走位有两层：`move` 只移动位置；要迈步，要再配 `walk.vrma` 这种原地走路动画。
  带互看的版本：`examples/duo-room-walk-lookat.json`。
  房间场景显存门槛更高（示例是 1902 MiB，估算值）。

4.4 说话时互相看（lookAt）：`examples/duo-lookat.json`、`examples/trio-lookat.json`
  最外层加 `"lookAt": {"mode": "auto"}` 就打开。不写就是关，每个人一直看正前方。
  规则（auto）：
  - 两个人：说话的人看对方，听的人看说话的人。
  - 三四个人：说话的人看上一个说话的人，听的人看说话的人。
  - 想指定这句话对谁说：在这条台词里写 `"to": "<对方的 id>"`；对着镜头说写 `"to": "camera"`。
  - `to` 不能是自己。
  已知限制：双人站位里头最多转 35°，剩下一点由眼球补。要更正对，调大 `lookAt.maxYawDeg`，但脖子会显得夸张。

4.5 镜头切换（camera）和滤镜（filter）：`examples/duo-room-camera.json`、`examples/duo-room-speaker-filter.json`、`examples/duo-filter-flat.json`、`examples/news-duo-camera.json`
  这几个示例 2026-12-02 已在本机验证：`/scenes/validate` 全部 200，并且在软渲染上各出过一条短片、抽帧看过（镜头确实在动，名牌跟着头走，滤镜生效）。3090 上的速度和显存**待验证**。

  什么时候用镜头：
  - 想让画面"跟着说话的人走"：谁开口，镜头就过渡到谁的特写。
  - 想从全景慢慢推近到某个人，说完再退回全景。
  - 人物在房间里走动，想让镜头陪着走。
  什么时候别用：
  - 纯色背景或图片背景：镜头字段会被拒绝（E_SCENE_ROOM）。平面场景只有固定镜头。要镜头就把背景换成 3D 房间（`"background": {"bg3d": "arona_room.glb"}`，3090 上有没有这个房间：**待验证**，先看 `GET /info` 的 `bg3d`）。
  - 一条很短的快讯：不切镜头最稳。镜头切太勤会让人晕，一条视频切 3 到 6 次就够了。

  最省事（自动特写，`camera.mode: "speaker"`）：
  ```json
  "camera": { "mode": "speaker", "view": "wide",
              "speaker": { "shot": { "zoom": 1.6, "lens": 1.6, "y": 0.05 }, "outro": "wide" } }
  ```
  - 每次换说话人，镜头在他开口前约 0.15 秒开始过渡到他。同一个人连着说不会重复切。
  - 不到 0.8 秒的短插话不会切过去（镜头留在上一位身上）。
  - `outro: "wide"`：最后一句说完，回到 `view`（全景）。不写就停在最后一位身上。
  - `shot` 是特写长什么样。不写就用房间自带的 `half` 视角；房间自带的视角是按竖屏调的，横屏会偏紧（只拍到头和肩）。
    上面这组数字（`zoom 1.6, lens 1.6, y 0.05`）是在 Arona 教室、640×360 横屏里看过的"到膝盖的中景"；别的房间、别的画面比例：**待验证**，先出一条短的看一眼。
  - 不会看台词内容，只看"现在是谁在说话"。要精确导演，用下面的手动方式。

  手动指定（`camera.viewTimeline`）：
  ```json
  "camera": {
    "view": "wide",
    "viewTimeline": [
      { "t": 0.9, "view": { "zoom": 1.6, "lens": 1.6, "y": 0.05 }, "focus": "arona", "dur": 0.6 },
      { "t": 2.0, "view": { "zoom": 1.6, "lens": 1.6, "y": 0.05 }, "focus": "miku",  "dur": 0.5 },
      { "t": 3.7, "view": "wide", "focus": null, "dur": 0.8 }
    ]
  }
  ```
  - `t`：从第一句音频开始算的秒数（和 `move` 一样）。
  - `view`：房间自带的视角名（`wide`、`half`、`bust`、`face`、`full`…，看 `GET /info` 的 `bg3d`），或者一组数字 `{x, y, zoom, pitch, yaw, lens}`。
  - `focus`：写角色 id，镜头就对着那个人。两个人左右站开时，不写 `focus` 的话 `face` 之类的特写只会拍到两人中间的墙。
  - `dur`：过渡用几秒（0 到 10）。**不写就是硬切**。要慢慢推过去就写 0.4 到 0.8。
  - 一个关键帧的过渡必须在下一个关键帧开始前结束，否则 E_SCENE_CAMERA_TIME。
  - 关键帧里不写 `view` = 回到基础 `camera.view` 不变。
  - 先 `/scenes/validate`：回包的 `plan.camera.keys` 列出每个关键帧，`switches` 是画面切换总次数。

  人物走动时镜头陪着走：`"camera": {"view": "full", "follow": "arona"}`。该角色必须有 `move`，否则 E_SCENE_CAMERA_TARGET。
  `follow` 写角色 id（多人场景必须指明跟谁）。想让镜头只跟一半：`{"actor": "arona", "amount": 0.5}`。

  滤镜（`filter`，纯色、图片、3D 房间都能用）：
  ```json
  "filter": "blue-night"
  "filter": { "preset": "blue-night", "grade": 0.5, "bloom": 0.6, "dof": 0.5 }
  ```
  - 目前只有一个预设 `blue-night`（夜间蓝调：背景变蓝变暗，人物加一点光晕和描边）。它是**夜景**风格，不适合要"早晨明亮"的画面；想淡一点就把 `grade` 调小。
  - 可调项：`bloom`（光晕）、`dof`（景深，只在房间里有）、`dofRange`、`grade`（调色）、`outline`（描边）、`bgBlur`（背景虚化，纯色/图片背景用）、`sparkle`（光点）。每项 0 到 2，1 = 预设，0 = 关掉这一项。和 /jobs 的同名字段意思一样。
  - 名牌（角色名）画在最上面，**不会被滤镜处理**。
  - 滤镜会让渲染变慢（房间里还有景深）。显存门槛**没有**把滤镜多用的显存算进去（/jobs 单角色 768×768 实测约多 60 MiB；/scenes 大画面+房间会更多，没测过）：待验证。

---------------------------------------------------------------------
5. 早间新闻双人播报（duo 要用的场景）
---------------------------------------------------------------------

**2026-12-02 起，双人新闻（早间/晚间、竖屏/横屏）的完整流程以 `docs/NEWS-DUO-PIPELINE.md` 为准**（hydrogen 编台词/镜头/动作，阿罗娜只做机械步骤；含 `tools/news_compile.py` 编译脚本和 `docs/hydrogen-news-prompt.md` 提示词）。下面保留的是最初的早间示例，只当参考。

目标：两位角色轮流播报同一条新闻。一条新闻一条视频。

典型流程：
1. 把一条新闻拆成交替台词。例如：
   阿罗娜：开场 + 这条新闻是什么。
   初音：补充细节。
   阿罗娜：再补一句 / 点评。
   初音：收尾。
   每句话尽量短（一口气能读完的长度）。
2. 每句话 TTS 成一个 16-bit PCM WAV。
3. 全部上传（第 2 节第 3 步），文件名带上日期和条号。
4. 填请求体。直接以 `examples/news-duo-lookat.json` 为底，改 `audio` 和 `text`。
5. `/scenes/validate`，通过后 `/scenes` 提交。
6. 轮询，取片，发群。

完整示例：`examples/news-duo-lookat.json`（已在本机验证：200，177 帧，7.358 秒，门槛 1489 MiB）。

```json
{
  "schema": "arona-scene/1",
  "canvas": { "orientation": "landscape", "fps": 24 },
  "pre": 0.5, "post": 0.8,
  "background": { "color": "#1f2a44" },
  "layout": { "template": "duo-lr" },
  "lookAt": { "mode": "auto" },
  "actors": [
    { "id": "arona", "name": "阿罗娜", "vrm": "arona_toon3c.vrm" },
    { "id": "miku",  "name": "初音",   "vrm": "HatsuneMikuNT.vrm" }
  ],
  "timeline": [
    { "speaker": "arona", "audio": "t_a1.wav", "text": "早上好，欢迎收看今天的早间新闻。", "action": "nod" },
    { "speaker": "miku",  "audio": "t_c1.wav", "gap": 0.35, "text": "先来看第一条：……（这里是新闻要点）" },
    { "speaker": "arona", "audio": "t_a2.wav", "gap": 0.35, "text": "也就是说，……（补充一句）" },
    { "speaker": "miku",  "audio": "t_d1.wav", "gap": 0.35, "text": "以上就是这条新闻，我们下一条再见。" }
  ]
}
```

镜头和布局（以已实现的为准）：
- 推荐：横屏 1280×720、`duo-lr`（两人左右各一）、固定镜头。这是纯色背景的做法；要镜头切换看 5.1。
- 说话人高亮（说话人变亮、稍微放大，另一位变暗）和名牌（显示角色名）默认都是关的。需要时写 `"highlight":{"enabled":true}`、`"nameplate":{"enabled":true}` 打开；早间新闻双人播报建议不开。
- 推荐打开 `lookAt: auto`：两个人会互相看着说话。
- 背景：纯色最快、最省显存。用图片或 3D 房间也行，更慢，门槛更高。

字幕和署名：
- 字幕：**没有**。`text` 不会烧进视频。要字幕，由阿罗娜这边后期烧。
- 署名：**自动烧**在左下角（模型作者信息）。不用管，也关不掉。
- 名牌（角色名）：有，在角色头顶或脚下。可以用 `nameplate` 关掉或改位置。

5.1 加镜头切换和滤镜的版本：`examples/news-duo-camera.json`
  把背景换成 3D 房间，镜头自动对着说话的人，再加一层淡淡的蓝调滤镜。
  本机 `/scenes/validate` 验证：200，177 帧，7.358 秒，5 个镜头关键帧（`switches: 5`），门槛 1902 MiB（房间的估算值，比纯色背景高）。
  本机软渲染缩成 640×360、12 帧/秒（88 帧）出过片，约 154 秒（软渲染，不是 3090 的数字）。

```json
{
  "schema": "arona-scene/1",
  "canvas": { "orientation": "landscape", "fps": 24 },
  "pre": 0.5, "post": 0.8,
  "background": { "bg3d": "arona_room.glb" },
  "camera": { "mode": "speaker", "view": "wide", "speaker": { "shot": { "zoom": 1.6, "lens": 1.6, "y": 0.05 }, "dur": 0.5, "lead": 0.15, "minShot": 0.8, "outro": "wide" } },
  "filter": { "preset": "blue-night", "grade": 0.5, "bloom": 0.6, "dof": 0.5, "sparkle": 0 },
  "lookAt": { "mode": "auto" },
  "nameplate": { "enabled": true, "pos": "above" },
  "actors": [
    { "id": "arona", "name": "阿罗娜", "vrm": "arona_toon3c.vrm" },
    { "id": "miku",  "name": "初音",   "vrm": "HatsuneMikuNT.vrm" }
  ],
  "timeline": [
    { "speaker": "arona", "audio": "t_a1.wav", "text": "早上好，欢迎收看今天的早间新闻。", "action": "nod" },
    { "speaker": "miku",  "audio": "t_c1.wav", "gap": 0.35, "text": "先来看第一条：……（这里是新闻要点）" },
    { "speaker": "arona", "audio": "t_a2.wav", "gap": 0.35, "text": "也就是说，……（补充一句）" },
    { "speaker": "miku",  "audio": "t_d1.wav", "gap": 0.35, "text": "以上就是这条新闻，我们下一条再见。" }
  ]
}
```
  - 开场是全景（两人都在），阿罗娜一开口镜头就过渡到她，换初音时过渡到初音，最后一句后退回全景。
  - 滤镜只有夜景一个预设：这里把 `grade`、`bloom`、`dof` 调到 0.5 左右让它淡一点，`sparkle` 关掉。要完全明亮的早晨画面，就别写 `filter`。
  - 名牌在头顶，每帧跟着头走。
  - 用 3D 房间就要有房间素材和更高的显存：`/scenes/validate` 的 `vramGateMiB` 是门槛；3090 上够不够：**待验证**。

多条新闻怎么办：
- 方案 A（推荐）：一条新闻渲一条视频，最后在阿罗娜这边把几条拼起来。
  服务没有"拼接"功能。
  已在本机试过：两条同参数的视频，用 ffmpeg 的 concat 直接拼（不重编码）可以拼成功：
  ```
  printf "file 'n1.mp4'\nfile 'n2.mp4'\n" > list.txt
  ffmpeg -f concat -safe 0 -i list.txt -c copy both.mp4
  ```
  本机试的是两条 7.33 秒的视频，拼出 14.71 秒，画面和声音都在。
  要求：几条视频的分辨率、帧率、音频采样率一致（都用同一份请求参数就一致）。
  参数不一致时要不要重编码：**待验证**。
- 方案 B：把几条新闻的台词都放进一个请求的 `timeline`（最多 60 句、1800 帧）。
  缺点：整段中间没有转场、没有条目标题，其中一句出错整段重来。
  1800 帧在 24 帧/秒下约 75 秒，12 帧/秒约 150 秒。

渲染耗时（只有估算，没有 3090 实测）：
- `/scenes/validate` 回包里的 `estSec` 是估算秒数。它是用 /jobs 的日志外推的，不是实测。
  例：上面这个新闻示例（177 帧）估算约 41 秒。
- 本机软渲染（没有 GPU）实测：同一个示例缩成 640×360、12 帧/秒（88 帧），渲染约 32 秒，从提交到完成约 44 秒。
  软渲染比 3090 慢，这个数字**不能当 3090 的耗时**。
- 3090 上真实耗时：**待验证**。上线后跑一次，看 `GET /scenes/<id>` 里的 `renderSec`。
- 安排早间新闻：多条新闻是排队一个一个渲的。留足时间，别卡着发新闻的点。

成片大小：1280×720 大约每秒视频 0.1 到 0.3 MB（文档估算）。本机 640×360 的 7.3 秒视频是 0.57 MB。
QQ 群能发多大：**待验证**。先小批量试。

---------------------------------------------------------------------
6. 限制（超了会被拒绝）
---------------------------------------------------------------------

- 人数：1 到 4 个。
- 台词：最多 60 条。
- 帧数：最多 1800 帧（超了报 E_SCENE_DURATION）。降低 `fps` 或拆成两个请求。
- 画布：像素不能超过 2.2e6，宽和高各在 64 到 2048。1280×720、1920×1080（约 207 万像素）可以；2048×1500 不行（E_SCENE_PIXELS）。越大越慢、越占显存。
- 一次只能一个人说话。后一句不能在前一句结束前开始（没有抢话）。
- 镜头：只有 3D 房间里能切换、推拉、跟随（见 4.5）；纯色/图片背景是固定镜头。没有入场退场。
  关键帧最多 100 个；`dur` 最多 10 秒；数值范围：`zoom` 0.2 到 5，`lens` 1 到 4，`pitch` ±60，`yaw` ±180，`x`、`y` ±2。
  镜头数字是线性过渡，不走最短弧：`yaw` 从 170 到 -170 会扫过正面，要绕背后就用硬切。
- 只支持 VRM 角色。
- 没有字幕烧录。滤镜只有 `blue-night` 一个预设，名牌不被滤镜处理。
- 显存门槛是**估算值**：由模型文件大小算出来的，误差在 0.6 倍到 1.5 倍之间，没有在 3090 实测过。
  3090 和别的服务共用显存。空闲显存不够会回 507。人越多、模型越大，门槛越高。
  例（估算）：两人 1373 MiB；三人 1612 MiB；四人含两个大模型 1992 MiB。
  查当前空闲显存：`GET /info` 的 `freeVramMiB`。
- 静默时段：服务端可以设一个"暂停时段"，设了以后这个时段提交 /scenes 会回 503，并在 `Retry-After` 里告诉你等多少秒。
  **默认是关闭的**（duo 2026-12-02 决定）。如果你遇到 503 且 `code` 是 E_SCENE_QUIET_WINDOW，按 Retry-After 的秒数等再提交。
  `/scenes/validate` 不受影响。
- 排队：队列最多 5 个，和 /jobs 共用，一次渲一个。第 6 个会回 429 E_SCENE_BUSY。
- 超时（服务端自己会停掉卡住的任务，不会一直堵住）：
  - 页面加载：最多 180 秒；页面文件缺失、请求失败会几秒内就报错（E_SCENE_PAGE_LOAD）。
  - 单帧：30 秒。
  - 整个出帧过程：至少 300 秒，或每帧 4 秒（取大的）。
  - 最后的视频封装：300 秒。
- 成片大小：见第 5 节。
- 音频只认 16-bit PCM WAV。

---------------------------------------------------------------------
7. 错误码和该怎么办
---------------------------------------------------------------------

校验错误（HTTP 400）。回包里有 `code`、`path`（出错的位置）、`errors`（所有问题，第一个是主要的）。
改好请求体，再 `/scenes/validate`，通过了再提交。

E_SCENE_SCHEMA
  请求体格式不对：多了不认识的字段、类型不对、数值超范围、`schema` 写错。
  看 `path` 找到字段。常见的：`canvas.fps` 不是整数（写 24，不要写 7.3）；
  `actors[i].pos.face` 不是 left/right/camera；`actors[i].pos.plate` 不是 above/below；
  JSON 本身坏了；请求体超过 1 MB（回 413）。
E_SCENE_ACTOR_COUNT
  角色数不在 1 到 4。减少或拆成两个请求。
E_SCENE_ACTOR_DUP
  两个角色的 id 重复，或 id 不符合规则（小写字母开头，只能小写字母/数字/下划线，最长 20）。改 id。
E_SCENE_ACTOR_MODEL
  `vrm` 文件在服务器上没有。先 `GET /info` 看 `vrmModels`，用里面有的名字（带 .vrm 后缀）。
  没有想用的模型：找 duo 上传。
E_SCENE_BACKEND_MIX
  `backend` 不是 vrm。/scenes 只支持 VRM。别写 backend，或换用 /jobs。
E_SCENE_LAYOUT_UNKNOWN
  `layout.template` 名字不对。用 solo、duo-lr、trio、quad、custom。或者干脆不写。
E_SCENE_LAYOUT_SLOTS
  站位出问题：槽位不够、重复、越界；用了 custom 但某个角色没写 `pos`；overrides 指向不存在的角色。
  最简单：不写 layout，让它按人数自动排。
E_SCENE_LAYOUT_BOUNDS
  角色站出画面超过 15%，或同一层两个人重叠超过 40%。把 `layout.overrides.<id>` 的 `scale` 调小或 `cx` 拉开。
  宽身体的模型（大肥鱼）在紧凑站位里更挤，先调它。
E_SCENE_ROOM
  3D 房间、房间配置、镜头预设（`camera.view`）或走位锚点（`move[].at`）无效；
  或者在纯色/图片背景里用了镜头字段（镜头只在 3D 房间里有）。
  用 `GET /info` 的 `bg3d` 里列出的名字。不确定就先换成纯色背景，并去掉镜头字段。
E_SCENE_CAMERA_RANGE
  镜头的数字不对：`camera.view`/关键帧里的 `x y zoom pitch yaw lens` 越界或不是数字（例如写成字符串 "2"）、
  `lens` 不在 1 到 4、`dur` 不在 0 到 10、`ease` 不是 linear/in/out/inout、`follow.amount` 不在 0 到 1、`speaker` 的选项越界。
  看 `path` 找到是哪一项，改成范围内的数字。
E_SCENE_CAMERA_TIME
  镜头关键帧的时间不对：两个关键帧 `t` 相同；上一个关键帧的 `dur` 还没走完，下一个就开始了（缩短 `dur` 或把下一个往后挪）；
  `t` 不在 -10 到 120；或者同时写了 `viewTimeline` 和 `mode: "speaker"`（二选一）。
E_SCENE_CAMERA_TARGET
  `focus` 或 `follow` 写的不是角色 id；或者 `follow` 的角色没有 `move`（没有走位就没有东西可跟）；
  或者关键帧里的 `follow` 只写了数字，但基础 `camera.follow` 没指明跟谁。
E_SCENE_FILTER
  `filter` 不对：预设名不是 `blue-night`、有不认识的字段、数值不在 0 到 2、数值是字符串（/scenes 比 /jobs 严：不接受 "1.5"）。
  `path` 会指到具体字段（例如 `filter.bloom`）。
E_SCENE_LINE_SPEAKER
  某句台词的 `speaker` 不是 `actors` 里的 id。检查拼写。
E_SCENE_AUDIO_MISSING
  音频文件没上传，或名字写错；或者没给 `audio` 也没给 `duration`；或者两个都给了。
  先上传，再提交。名字要和上传时一模一样。
E_SCENE_AUDIO_FORMAT
  音频不是 16-bit PCM WAV。用 ffmpeg 转：`ffmpeg -i in.wav -c:a pcm_s16le out.wav`，重新上传。
E_SCENE_EXPR_UNKNOWN
  用了该模型没有的表情。看 `/info` 里该模型的表情列表，或先去掉 `expr`。
E_SCENE_MOTION_UNKNOWN
  用了模型没有的动作，或动作文件（.vrma）不可用。内置动作只有 nod、shake、tilt、hop、shy。
E_SCENE_LOOKAT_TARGET
  `lookAt.mode` 或台词里的 `to` 不是角色 id（`to` 还可以是 "camera"）；
  或者用了 lookAt/to，同时有角色 id 叫 auto、off、camera。改角色 id 或改 `to`。
E_SCENE_LOOKAT_SELF
  角色看自己（`mode` 写成自己的 id，或 `to` 写成说话人自己）。改成别人。
E_SCENE_LOOKAT_RANGE
  lookAt 的数值缺失、不是数字、或越界；或头/颈/脊的权重加起来是 0。用默认值（只写 `{"mode":"auto"}`）。
E_SCENE_TIME_ORDER
  台词时间不对：`start` 为负，首句的 `gap` 为负，或 `start` 比上一句的 `start` 还早。
  简单做法：只用 `gap`，不用 `start`。
E_SCENE_OVERLAP_LIMIT
  后一句在上一句结束前就开始了（不支持抢话）。加大 `gap`，或拆开。
E_SCENE_DURATION
  帧数超过 1800。降低 `fps`，或缩短、或拆成两个请求。
E_SCENE_PIXELS
  画布太大（像素超过 2.2e6）。用 `"orientation": "landscape"` 或小一点的宽高。

提交时的错误：
E_SCENE_QUIET_WINDOW（503，带 Retry-After）
  服务端设了暂停时段，现在正好在里面（默认没设）。按 `Retry-After` 秒数后再提交。
E_SCENE_BUSY（429）
  队列满了（5 个）。过一会儿再提交。不要连续狂发。
E_SCENE_RESOURCE（507）
  空闲显存不够，或磁盘 / 共享内存不够。
  先看 `GET /info` 的 `freeVramMiB`，再看 `/scenes/validate` 回的 `vramGateMiB`。
  办法：减人数；背景换纯色；换小一点的模型；过几分钟再试。一直 507 就告诉 duo。

任务失败（`GET /scenes/<id>` 里 `state` 是 error，看 `code`）：
E_SCENE_TIMEOUT
  某一步超时：单帧、整个出帧过程，或最后的视频封装（ffmpeg 超过 300 秒会被杀掉）。
  减少帧数（降 fps、缩短）或缩小画面，重新提交。反复出现就告诉 duo。
E_SCENE_PAGE_LOAD
  渲染页面加载失败。消息里会写哪个文件（例如 `/scene-look.mjs (HTTP 404)`）。
  这是服务器部署不完整，不是你的请求有问题。别重试。把消息原文告诉 duo。
E_SCENE_PAGE_CRASH
  渲染用的浏览器标签页崩了。可以重试一次。还崩就告诉 duo。
E_SCENE_LAYER_FAILED
  其他运行时失败：模型加载失败、页面报错、ffmpeg 出错等。看 `error` 里的消息。
  检查模型文件是不是坏的。可以重试一次。还失败就告诉 duo。
  失败的任务不会留下半成品。

只是警告（`warnings`，不影响出片，读一下）：
E_SCENE_ACTOR_SILENT
  某个角色没有任何台词（画面里会有他，但不说话）。如果不想要他，从 `actors` 里去掉。
E_SCENE_LOOKAT_UNUSED
  某句写了 `to`，但说话人的 lookAt 是关的，所以没有效果。
E_SCENE_LOOKAT_NOOP
  单人场景开了 lookAt，但没有 `to:"camera"`，所以没有效果。
E_SCENE_CREDIT_SKIPPED
  只会出现在开发机（ffmpeg 没有 drawtext，署名没烧）。线上不会出现；线上缺 drawtext 会直接报 E_SCENE_RESOURCE。

其他常见 HTTP 状态：
- 401：密钥没带或不对。
- 404 `no such scene`：任务号错了，或服务重启过，任务记录丢了。重新提交。
- 409 `not ready`：视频还没好。继续轮询。
- 400 `bad kind/name/extension`（上传时）：文件名不合规则，或后缀不对。音频必须是 .wav。
- 507 `disk low`（上传时）：磁盘快满了。告诉 duo。

-------------------------------------------------------------------------------------------------------------------------------------
8. 部署状态（已上线）
---------------------------------------------------------------------

- 已上线，第 0 节有 3090 实测数字。第 9 节是上线后踩到的坑和做法，出片前先读。
- 仍待验证：QQ 群能发多大的视频（我们用群文件发 mp4，不是聊天流里的视频）；`/scenes` 开场弹簧骨预热（第 9.4 节）。

遇到本文没写到的情况：把 `GET /scenes/<id>` 回的原文和你提交的请求体发给 duo。

---------------------------------------------------------------------
9. 2026-12-02 在 3090 上的实测补充（阿罗娜 + 普拉娜剧场）
---------------------------------------------------------------------

范例请求体：`examples/duo-room-lookat-camera-filter.json`（阿罗娜 + 普拉娜，房间，说话人看镜头，blue-night 滤镜；其中的 `theater_l*.wav` 是 3090 上已有的测试音频）。

9.1 两个角色高度不一样
- 同样 scale 下，`arona_toon3c.vrm` 渲出来比 `plana_polandick.vrm` 高约 20%。其他模型之间也会有差，不要默认等高。
- 做法：给高的那个写 `actors[].scale`（0.3–2）。阿罗娜 + 普拉娜用 `arona.scale = 0.83`，实测两人高度 425 对 424 像素。
- 量法：渲两条相同场景，一条正常，一条用 `move` 把全部角色移到画面外（`x:40`，范围 −50..50），两帧做差得到每个人的轮廓。脚必须在画面里，帧底裁掉脚会量错。

9.2 说话人高亮会让人"变大"、衣服抖
- 高亮默认关。要开的话，平面背景下 `scaleSpeaker`/`scaleOthers` 会改人物大小，`back` 会改景深位置，裙子和外套跟着抖：
  A/B（同台词）外套下摆区帧差，带缩放最大 7.16；`scaleSpeaker:1, scaleOthers:1, back:0` 最大 0.01。
- 所以用高亮就写 `{"enabled":true,"dim":0.9,"scaleSpeaker":1,"scaleOthers":1,"back":0}`，只留亮度变化。房间里高亮本来只改亮度。

9.3 对话朝向：和老师说话要看屏幕
- `lookAt` 的 `auto` 在两人对话里是说话人看对方，`duo-lr` 的 `face` 也各朝对方 22°。
- 要看屏幕：每句台词写 `"to":"camera"`；身体朝前：`layout.overrides.<id>.face:"camera"`。两人之间的回应那一句仍写 `"to":"<对方id>"`。
- 听者按 auto 仍会转头看说话人，这是规定行为。
- `"camera"` 指页面相机位置，不是观众的真实视线。

9.4 开场弹簧骨（裙子/头发"炸开"）
- 现象：第一帧头发、衣服被甩开，约 1 秒（25 帧）才落定。
- `/jobs` 已加预热参数 `warm`（秒，默认 1.5，范围 0–10，越界 400）：截图前先空跑几帧让弹簧骨落定，实测所有帧帧差为 0。`warm:0` 等于旧行为。
- `/scenes` 用的是另一个页面（render-scene.html），**没有**这个预热。要避开开场那一秒：用 `pre` 留足静默并在后期裁掉，或者让第一句晚点开始。（待验证）

9.5 镜头
- 房间里 `camera.view` 可写对象 `{x,y,zoom,pitch,yaw,lens}`；**不能写 `gaze`**（E_SCENE_SCHEMA，`/jobs` 才有）。
- `y` 增大 → 画面内容上移（脚入画）；`zoom` 越大越裁。`arona_room.glb` 里两人全身用 `{"x":0,"y":0.3,"zoom":2.1,"pitch":0,"yaw":0,"lens":1}`。
- 平面/自定义位置：`pos.cx` 必须在 0–1，`move.x/y/z` 在 −50..50。

9.6 滤镜
- `/scenes` 目前只有 `blue-night` 一个预设，写 `"filter":"blue-night"`。白天场景套它会变夜景，是否合适自己判断。子参数 bloom/dof/grade/outline/bgBlur/sparkle 各 0–2，没实测过。

9.7 音频（TTS）的坑
- Genie-TTS 出来的 WAV 头是流式占位（算出来 67108 秒），服务要的是 16-bit PCM。用 Python `wave` 重写头（32 kHz/mono）再上传，或用 ffmpeg 转成 `pcm_s16le`。
- 日语声线 `arona_jp`/`plana_jp` 出来的 6 句共 25.7 秒。

9.8 模型
- 3090 上现有：`arona_toon3c.vrm`、`arona_toon3_fixed6.vrm`、`BlueFatFish.vrm`、`plana_polandick.vrm`、`plana_slim.vrm`。
- `plana_polandick.vrm`（Sketchfab Polandick，CC BY 4.0）表情只有 smile/happy/angry/sad/relaxed，**没有 blush**，请求 blush 会报 unknown expression。该文件的 VRM 内置授权写"禁止再分发"，与页面不一致，公开发布前要 duo 判断。
- `plana_slim.vrm` 是从 MMD 转换的版本，材质发黑、手臂姿态异常，**不要用**。
