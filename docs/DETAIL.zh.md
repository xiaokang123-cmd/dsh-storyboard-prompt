![分镜提示词模式示意：先用 storyboard_setup 确认 FFmpeg 就绪，再由 storyboard_probe / storyboard_shots / storyboard_frames 采集画面证据，storyboard_crop 放大细节，结合分块转写与角色设定包输出中英文完整分镜提示词](preview.svg)

## 它能做什么

把上传视频、本地视频、多平台分享链接、图片组或文字剧情，拆成可直接投喂 AI 视频模型的中英文分镜提示词脚本。

- **14 个模式内工具**：`storyboard_setup`（FFmpeg 就绪检测与安装引导）、`storyboard_import`（附件/本地/直链/分享链接导入）、`probe`（元数据）、`frames`（抽帧）、`crop`（局部放大与自动定位）、`shots`（真实切镜检测）、`motion`（运镜三帧证据）、`characters`（跨镜角色颜色追踪）、`transcribe`（长视频分块语音转写与按镜对齐）、`audio`（音量与停顿节奏）、`captions`（字幕带 OCR 裁切）、`image_set`（多图参考图集）、`character`（角色一致性设定包）、`deliverable`（预设/模板/档位/语言/校验/检查点/完整提示词交付与多格式导出）。
- **先证据后动笔**：真实切镜 + 运镜三帧 + 局部放大 + 台词/字幕/音轨证据，核对「画面证据表」后再按全局设定 + 逐镜提示词输出；每镜凑齐「景别、角度、运镜、速度」，光影写清「光源、方向、冷暖」，附跨镜一致的角色锁定表。
- **一份完整提示词交付**：5 种画幅预设、3 档质量、6 种叙事模板、2 种语言；长脚本可 checkpoint / resume，定稿前 validate；`storyboard_deliverable(action="complete")` 落盘并 `present` 一份根据原视频完整还原的 `<项目>_完整提示词.md`（含画风、光影、场景、角色、声音、约束、负面词与逐镜细节）；需要表格/字幕/剧本/可视化板时再用 `storyboard_deliverable(action="export")` 单独导出 Markdown 表格、CSV、JSON、SRT、Fountain、便携 HTML（证据帧内嵌 data URL）。

## 使用方式

1. 在模式选择器里选择「分镜提示词」（**新建会话**后选择，已有会话不会热更新预设）。
2. 首次使用先调用 `storyboard_setup`；若 FFmpeg 未就绪，按给出的 winget / scoop / brew / apt 命令安装，或改用图片组 / 关键帧模式。
3. 直接上传视频/图片文件，或给出本地绝对路径、视频直链，或粘贴抖音 / B站 / 小红书 / 快手 / YouTube 分享链接；模型会导入并探测元数据，再检测切镜与抽帧。
4. 需要确认运镜、角色一致性、台词或硬字幕时，分别调用 `storyboard_motion`、`storyboard_characters`、`storyboard_transcribe`（长视频自动分块并可按 `shots` 对齐台词）/ `storyboard_captions`；要看清面部、表情、服装纹理或道具细节，用 `storyboard_crop` 传时刻与区域，或 `detect="auto"` 自动定位。
5. 有固定人物时用 `storyboard_character(action="check"|"sheet"|"attach")` 建立角色锚定包并绑定到分镜；定稿后用 `storyboard_deliverable(action="complete")` 落盘一份完整提示词 Markdown 并 `present` 交付；需要表格/字幕/可视化板时再用 `storyboard_deliverable(action="export")`。
6. 只给文字剧情时，先确认画幅预设、质量档位、叙事模板与语言，再直接生成脚本。

## 隐私与边界

- 视频链接只在本机解析并下载到临时缓存，默认拒绝本机回环与保留地址、限制 512MB 与 5 分钟；ffmpeg/ffprobe 只在本机运行，不把视频上传到第三方；语音转写使用 DSH 已配置的 `speechToText` 服务。
- 图片附件仅在选中本模式时可见，供当前模型读取画面。
- 看不到的细节不编造，无法确认的标注「（推测）」；角色追踪只作辅助证据，需以裁切图核验；不指认真实人物身份。
- FFmpeg 就绪顺序：`storyboard_setup` → `DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE` → 可选 `ffmpeg-static` / `ffprobe-static` → `%USERPROFILE%\.dsh\storyboard-agent\bin` → PATH。核心零必需 npm 依赖。
