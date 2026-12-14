# 双人新闻播报：Live2D 版（2026-12-11 起早报用这一版渲染）

duo 2026-12-11 要求早报改用 Live2D。**除渲染相关的几处外，其余完全沿用 `NEWS-DUO-PIPELINE.md`**：搜素材、拼提示词、hydrogen 创作、TTS、传 WAV、群聊锐评、叠图卡、合片、已播索引、发群。分工和硬规则不变（hydrogen 创作；阿罗娜只做机械活；主链路失败就停并贴原始报错，不降级回 VRM，不自己写剧本）。

## 1. 与 VRM 版的差别（逐步骤）

| 步骤 | VRM 版 | Live2D 版 |
|---|---|---|
| 1 固定事实 | `arona_toon3c.vrm`/`plana_polandick.vrm`、3D 房间、`blue-night` 滤镜、全身动画、镜头视角 | 角色 `Arona` / `Plana`（剧本里 actor id 仍是 `arona`/`plana`）；背景是渲染机 `assets/bg/classroom-flood.jpg`（积水教室，duo 2026-12-11 指定，转换脚本默认带上；该图不在仓库里，缺了就退回纯色 `#1c2636` 并在 warnings 里报告）；**没有 3D 房间、滤镜、全身动画、命名视角**；竖屏 720×1280、24 fps |
| 2 变量 | `{{EXPRESSIONS_*}}`、`{{ACTIONS_*}}`、`{{INFO_ANIMATIONS}}`、`{{VIEWS}}`、`{{FILTER}}` 取 VRM 清单 | 表情/动作改取 `GET /info` → `live2dModels.Arona`、`live2dModels.Plana`（见 §2）；`{{INFO_ANIMATIONS}}`、`{{VIEWS}}` 填「无」，`{{FILTER}}` 填 `null`；system 提示词末尾追加 §3 的整段 |
| 4 校验 | 表情/动作/anim/shot 逐项查 | 查：`expr` 的表情名在对应角色的 Live2D 清单里；`action` 在 Live2D 动作清单里或空。**不查** `anim`、`shot.view`（写了也会被转换脚本丢掉，不用退回） |
| 7 编译 | `news_compile.py` → `scene.json` | **`news_compile.py --live2d`**（不加这个开关会按 VRM 清单校验，`hand_wave`/`pointing`/`gloom`/`blush` 一律被拒）出 `scene.json`（只作中间物），再用 `news_live2d.py` 转成 `scene-l2d.json`（§4），**后面全用 `scene-l2d.json`** |
| 8 提交 | `POST /scenes scene.json` | `POST /scenes scene-l2d.json`；其余轮询规则不变。参考耗时：17 秒竖屏片渲染约 50 秒 |
| 7.3 叠卡时间 | 用 `scene.json` 的 validate 回包 | 用 **`scene-l2d.json`** 的 `POST /scenes/validate` 回包（镜头不同，时间轴以它为准） |

## 2. 清单怎么取（提示词由 `tools/news_prompt.py` 一键生成，见 §8；下面是它遵循的规则）（出片前现取，不要照抄）

```bash
curl -s -H 'User-Agent: Mozilla/5.0' -H "x-render-key: $(cat <key>)" https://arona.gmgard.com/info \
  | jq -c '.live2dModels | {Arona, Plana} | map_values({motions:[.motions[].alias], outfits, expressions, expressionLevels})'
```
- **表情**：取 `expressions`，**去掉 `outfits` 里列出的**（Plana 的 `coatDraped` 是服装开关，早报不用，普拉娜默认就是穿好的外套）。
- **权重档位**：每个表情只能取 `expressionLevels[表情]` 里的值。`hauEyes/roundEyes/smileEyes/spiralEyes/surprised/wobbleMouth` 只能 0 或 1；其余 0 / 0.5 / 1。写了别的值，转换脚本会吸附到最近档位并在 warnings 里报告。
- **动作**：取 `motions`，**去掉 `idle` 和 `look_*`**（待机与看向由系统处理）。2026-12-11 实际可用：`nod`、`hand_wave`、`hand_wave_left`、`pointing`、`pointing_left`。VRM 的 `shake/tilt/hop/shy` 在 Live2D 里不存在，会被丢掉。
- 表情不如 VRM 版多但有 `blush`（普拉娜也有）。Live2D 没有「全身动画」，不要让 hydrogen 写 `anim`。

## 3. 追加到 hydrogen system 提示词末尾的整段

```
【Live2D 版附加规则】本期用二维 Live2D 角色出片，不用 3D 房间。
- 镜头、全身动画、滤镜由系统处理：你不需要写 shot / anim，写了会被忽略。
- expr 只能用我给的该角色表情清单里的名字；权重只用 0.5 或 1（带「只能 0/1」标注的表情只写 1）；不要写其他小数。
- action 只能用我给的该角色动作清单里的名字，每句至多一个，没有合适的就省略，不要写清单外的动作名。
- 台词、语气、谁先谁后、挂图范围照旧；叠图卡的句子系统会自动改成两人全景，你不用管镜头。
```

## 4. 转换命令（步骤 7 之后）

```bash
python3 render-service/tools/news_live2d.py --scene scene.json --out scene-l2d.json \
    --base https://arona.gmgard.com --key-file <x-render-key 文件> \
    --screenplay sp.json        # 带上剧本：有 overlays 的那几句自动用全景，避免卡片盖脸
# 输出一行 JSON：{"ok":true,"frames":..,"videoSec":..,"wideLines":[句号..],"camera2d":"manual|speaker","warnings":[..]}
# {"ok":false,"errors":[…]}（退出码 2）→ 按 §6：贴原始报错给 duo，不要自己改 scene
```
它做的事：角色换成 Live2D；去掉 VRM 专属字段；表情/动作按 `/info` 过滤并吸附权重档位；平面背景（默认 `classroom-flood.jpg`，`--background-image ''` 可改纯色）；镜头默认说话人特写（zoom 2.0，最后回全景）；有叠图卡的句子改全景（竖屏全景时两人头和名牌都在画面 40% 以下，而卡片在画面上方 5.5%–34.5%，不盖脸）；最后再 validate 一遍。`warnings` 只作记录，贴进回稿里即可，不用处理。`--wide-lines l3,l4` 可手动指定要全景的句子。

## 5. 验收（在 §5 的基础上加）

- 抽三帧（开头、中间、结尾）仍要发群；叠卡的每张卡起/中/末三帧确认不盖脸、不盖名牌。
- 看一眼角色：阿罗娜蓝衣白裙，普拉娜**黑色水手服外加穿好的黑外套**，两人都不能缺头缺手、没有半透明残层。
- Live2D 特写时名牌会因被裁而省略，全景时有名牌，这是正常的。

## 6. 出错怎么办
- `news_live2d.py` 返回 `ok:false`、`/scenes/validate` 报错或渲染 `state:error`：**停**，把脚本输出、`/scenes/<id>` 回包、`sp_raw.json` 发给 duo；不降级回 VRM，不自己改 `scene-l2d.json`。
- 表情权重或动作名被吸附/丢弃只是 warnings，不算失败。

## 7. 已知限制
- 没有 3D 房间背景、没有滤镜、没有全身动画、没有命名镜头视角；只有「说话人特写 / 两人全景」两种镜头。
- 动作只有上面 5 个，表情的半权重档位比 VRM 少。
- 渲染每个角色约占 100 MiB 显存，双人场景远低于门槛。

### 持久索引脚本（优先于旧的 /tmp 路径）

搜料前运行 `python3 render-service/tools/news_index.py read --group 230937489 --date YYYY-MM-DD`，把「上期已播」和「历史主题」加入发给 Hydrogen 的素材；无记录就标无。
发群时保存完整上传回执为 receipt.json。确认送达后立刻运行 `python3 render-service/tools/news_index.py record --group 230937489 --date YYYY-MM-DD --meta final-edition.json --receipt receipt.json`。元数据是实际发出版本的 date、version、title、summary、topics，可附 weather、commentary（仅摘要、来源键和哈希）、sent_at_cst。默认读写 /AstrBot/data/news/delivered，不写 /tmp。无 file_id 时先查群文件回执，不重发、不伪造索引。若走原生视频消息，须在原群历史核对视频段和发送时间后，才可用 `kind: verified_video`、字符串 `group_id` 和 `message_id` 记录。每期先执行 read，不再沿用任务旧说明中的 /tmp 路径。

## 8. 脚本化入口（2026-12-13 起，一律用脚本，不手拼、不手写合成代码）

早报试跑翻车的两个点：① 手拼提示词；② `news_compile.py` 默认按 **VRM** 清单校验（只认 `nod/shake/tilt/hop/shy` 和 5 个表情），Live2D 名字全被拒。③ 单片上限 `/info.scenes.maxFrames`=1800 帧 @24fps = **75 秒**（含片头尾 1.8 秒），实测念白约 3.9 字/秒，所以全篇台词只能约 220–240 字、13–15 句；18 句/385 字念出 98 秒，编译会报 `E_SCENE_DURATION`。

```bash
T=render-service/tools; K=/AstrBot/data/.arona_render_key; B=https://arona.gmgard.com
python3 $T/news_prompt.py --base $B --key-file $K --save-info info.json --date YYYY-MM-DD --edition 早间 \
        --canvas portrait --language 中文 --material-file material.txt --out-system system.txt --out-user user.txt
#   现取 /info → 过滤清单 → 填模板 → 追加 §3 + 时长上限；退出码 2 = 缺清单/变量，不发。
python3 $T/news_hydrogen.py --system system.txt --user user.txt --out sp_raw.json --raw sp_raw.txt
#   取 google_gemini key、503/超时等 20 秒重试最多 2 次、取出 JSON；退出码 3 = key 缺失/401/403/重试仍失败，停并告诉 duo。
python3 $T/news_voice.py sp_raw.json --info info.json --out tts-plan.json
#   退出码 2 = 校验没过（标签、各说话人自己的 expr/action 名、scene.actors 里的 .vrm、正文超长）。停下，回 hydrogen 重编（最多 2 轮）。
#   anim / shot.view / scene.filter 只告警：转换时被丢掉，不用退回。
python3 $T/news_tts.py --plan tts-plan.json --screenplay sp_raw.json --out sp_with_audio.json --wav-dir wav --upload --info info.json
#   合成 + 核验 WAV（16-bit/24k/单声道、时长、非静音）+ 总时长 ≤ 75 秒 + 上传；逐句 text/voice/instruction 一致才复用已有 WAV。
python3 $T/news_compile.py --live2d --screenplay sp_with_audio.json --out scene.json --base $B --key-file $K
python3 $T/news_live2d.py --scene scene.json --out scene-l2d.json --base $B --key-file $K --screenplay sp_with_audio.json
python3 $T/news_render.py --scene scene-l2d.json --out-dir render --base $B --key-file $K
#   validate → 提交（id 必须 12 位十六进制）→ 轮询 → 取片 → 验收（>100KB、时长差<0.5s、抽 frame_start/mid/end.jpg）；退出码 2/3/4 = 停，贴脱敏报错。
# 发群（成片先放 /AstrBot/data/outbox/，再）：
/AstrBot/data/bin/send-media file /AstrBot/data/outbox/<成片>.mp4 --group <群号> | tee receipt.json   # ok:true 且带 file_id 才算送达
python3 $T/news_index.py record --group <群号> --date YYYY-MM-DD --meta final-edition.json --receipt receipt.json   # 送达后才写（news_index 认 send-media 回执）
```
实测读数（2026-12-13 试跑，12 句 / 62.2 秒竖屏）：hydrogen 59 秒、TTS 12 句约 2 分钟、渲染 193 秒（服务端 renderSec）、取片约 115 秒（11 MB，公网下载慢）。整期约 8 分钟。
`news_prompt.py` 与模板的两处刻意差异（模板是 VRM 时代写的）：固定设定里的 `actors` 去掉 `vrm`/`scale`（否则 hydrogen 照抄 `.vrm`，`news_voice.py --info` 会拒）；去掉「普拉娜没有脸红」的 VRM 括注（Live2D 普拉娜有 `blush`）。§3 整段逐字追加，其后另加两行：actors 只写 id/name、时长硬上限。
