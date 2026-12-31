# 分镜提示词（dsh-storyboard-prompt）

DSH 的「分镜提示词」Agent 预设插件。看懂上传视频、本地视频、多平台分享链接、图片组与文字剧情，用真实切镜与音画证据拆解镜头，交付**一份根据原视频完整还原的中英文分镜提示词 Markdown**，并可按单个文件导出 Markdown / CSV / SRT / Fountain / 便携 HTML。

![模式概览](docs/screenshots/overview.png)

![提示词产出示例](docs/screenshots/prompt-output.png)

![便携 HTML 分镜板示例](docs/screenshots/html-board.png)

## 组成

- `cordis.patch.yml`：注册「分镜提示词」模式及完整提示词，模式内挂载 **14 个专属工具**。
- `anchor.js`：插件顶层入口，用于插件页展示图标、简介与详情页。
- `index.js`：14 个 `storyboard_*` 工具注册与返回内容渲染。
- `media.js` / `exec.js` / `probe.js` / `fetch.js` / `resolve.js`：附件解析、安全下载、多平台链接解析、FFmpeg 就绪检测与子进程执行。
- `vision.js` / `shots.js` / `audio.js`：画面证据、真实切镜、角色追踪、长视频分块语音转写与字幕 OCR 辅助。
- `character.js`：角色一致性设定包（锚定参考图、稳定提示词片段、跨镜/跨集复用）。
- `deliverables.js` / `prompt.js`：参数预设、叙事模板、质量档位、多语言、校验、检查点、便携 HTML，以及一份完整提示词 Markdown 的落盘交付。
- `icon.svg`、`locale/*.json`、`docs/DETAIL*.md`、`docs/preview.svg`：插件卡片与详情资源。

## 14 个工具

| 工具 | 作用 |
|---|---|
| `storyboard_setup` | 检测 ffmpeg / ffprobe 来源（PATH、环境变量、`ffmpeg-static`/`ffprobe-static`、缓存目录），缺失时给出当前系统一键安装命令 |
| `storyboard_import` | 导入附件 ID / 本地路径 / 视频直链 / 分享链接并读取元数据（缓存复用、大小/超时/安全校验） |
| `storyboard_probe` | ffprobe 读取时长、分辨率、帧率、编码、音轨与建议抽帧密度 |
| `storyboard_frames` | 按 `start`/`end`/`interval`/`count`/`times` 抽帧，返回总览拼图 + 逐帧图片附件 |
| `storyboard_crop` | 按归一化 `region` 或 `detect="letterbox\|subject\|subtitle\|auto"` 自动定位后放大细节 |
| `storyboard_shots` | ffmpeg 场景变化 + 色彩跳变检测真实切点，返回每镜起止、代表帧与总览拼图 |
| `storyboard_motion` | 单镜首/中/尾三帧拼图，提供运镜与主体位移证据 |
| `storyboard_characters` | 跨镜颜色特征追踪，输出出现镜号、连续性缺口与核验裁切图 |
| `storyboard_transcribe` | 提取 16 kHz 单声道 WAV 并调用 DSH `speechToText`；长视频按 100 秒分块转写、拼回带时间码逐字稿，可按 `shots` 对齐台词 |
| `storyboard_audio` | 音量与静音停顿分析，给出剪辑节奏提示 |
| `storyboard_captions` | 自动定位字幕带并抽高分辨率锐化裁切图，供模型 OCR 读取硬字幕 |
| `storyboard_image_set` | 多张图片附件/路径组成带序号参考图集，支持「按图片组写分镜」 |
| `storyboard_character` | 角色一致性设定包：`check` 校验参考图/描述、`sheet` 生成角色设定表、`attach` 绑定到 checkpoint 或 storyboard |
| `storyboard_deliverable` | `options` 预设/模板/档位/语言，`validate` 校验，`checkpoint`/`resume`/`list` 断点续写，`complete` 落盘一份完整提示词 Markdown，`export` 多格式单文件导出 |

所有视频工具都接受 `attachmentId`（用户上传的视频附件），也都支持直接传 `url` 或分享口令；14 个工具只在「分镜提示词」模式下可见，不会污染其他模式。

## 输入与平台覆盖

- **上传视频 / 图片**：直接把附件 `attachmentId` 传给工具，无需用户先找本地路径。
- **本地视频 / 直链**：`.mp4`、`.mov`、`.webm` 等可直接下载的媒体地址，带防盗链的直链可传 `headers` 附加 `Referer` / `User-Agent`。
- **分享链接 / 整段口令**：抖音（`v.douyin.com`、`iesdouyin.com`、`douyin.com/video/...`，解析标题/作者/时长/互动数据并优先无水印）、B站（BV/av、`b23.tv`）、小红书、快手、YouTube（需 `yt-dlp`）。
- **纯文字剧情**：先确认画幅预设、叙事模板、质量档位与语言，再直接生成脚本，不调用视频工具。

默认拒绝本机回环与保留地址（从 `127.0.0.1` 拉流时传 `allowLocal: true`）；单文件上限 512 MB、超时 5 分钟；重复调用命中 `%TEMP%\dsh-storyboard-videos` 缓存，`refresh: true` 可强制重下。

## 提示词产出与参数

先做画面/音频证据采集，核对「画面证据表」后再动笔，按全局设定 + 逐镜提示词输出：

- **全局 8 类**：场景细节、人物形象、人物细节、人物表情细节、人物服装细节、风格（光源 / 方向 / 冷暖）、声音、约束，另附准确少量的负面提示词（3~6 条）。
- **逐镜 5 类**：分镜、运镜、主体、动作、镜头；每镜「景别、角度、运镜、速度」四项必须凑齐，光影三要素在全局和逐镜都要交代。
- **参数预设**：9:16 短视频、16:9 横版宣传、1:1 方形社媒、2.39:1 电影分镜、9:16 竖屏短剧；质量档位 `quick` / `standard` / `production`；模板三幕式、起承转合、AIDA、问题-方案-CTA、悬疑反转、教程步骤；输出语言 `zh` / `en`。
- **角色一致性**：用 `storyboard_character` 记录人物外貌、服装、特征与锚定参考图，attach 到分镜后，Markdown / HTML / JSON 与完整提示词自动带上角色锚定段。
- **一份完整提示词交付**：`storyboard_deliverable(action="complete")` 落盘并 `present` `<项目>_完整提示词.md`：按原视频完整还原的分镜提示词，可直接投喂 AI 视频模型复刻或参考，保留画风、光影（光源/方向/冷暖）、场景、角色、景别、角度、运镜、速度、动作、台词、字幕、音效与负面词。额外要表格/字幕/剧本/可视化板时用 `storyboard_deliverable(action="export")` 导出 CSV、JSON、SRT、Fountain、便携 HTML（证据帧以 data URL 内嵌，单文件可独立打开）；长脚本配合 `checkpoint` / `resume`。

## 前置条件

首次使用建议运行 `storyboard_setup`：工具会自动查找 PATH、`DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE`、可选的 `ffmpeg-static` / `ffprobe-static` 及 `%USERPROFILE%\.dsh\storyboard-agent\bin`，缺失时给出 winget / scoop / brew / apt 一键安装命令。图片组与文字剧情模式无需 FFmpeg。

语音转写依赖 DSH 当前会话的 `speechToText` 服务（未启用时仍会产出 WAV，自动改用画面字幕 OCR）；YouTube 解析需另装 `yt-dlp`。插件核心零必需 npm 依赖，视频与音频均在本机处理，不上传给第三方。

## 安装

**方式一：插件市场 / npm（推荐）**

在 DSH 的 **插件 → 插件市场** 搜索 `dsh-storyboard-prompt` 一键安装，或在 **插件 → 添加插件** 输入 `dsh-storyboard-prompt`；命令行：

```sh
dsh plugin --profile <profile> add dsh-storyboard-prompt
```

然后重启 DSH，并**新建一个会话**，在模式选择器里选「分镜提示词」（已有会话保留启动时的插件集，不会热更新预设）。

**方式二：本地目录 / GitHub 源码**

1. 克隆或下载本仓库到本地任意目录，例如 `dsh-storyboard-prompt`。
2. 打开 DSH 的 **插件 / Plugins** 页 → **添加插件 / Add plugin** → 选择该目录。
3. 重启 DSH 并**新建会话**，在模式选择器里选「分镜提示词」即可；14 个工具仅在该模式出现。

也可以在 profile 的 `package.json` 中声明 `"dsh-storyboard-prompt": "link:<你的本地目录>"`，再执行 `pnpm install` 并重启 DSH。

## 自测与 CI

```sh
node test-smoke.mjs
node test-regression.mjs
```

`test-smoke.mjs` 用 ffmpeg 合成 3 段彩色场景 + 正弦音轨，端到端验证探测、切镜、运镜、抽帧、裁切、角色追踪、字幕、音频、导出、检查点与全部工具注册；`test-regression.mjs` 离线用 fixture 验证分享链接解析、分块转写规划、角色包、便携 HTML、完整提示词交付与 YAML 锚点一致性。GitHub Actions（`.github/workflows/ci.yml`）在每次 push / PR 自动跑语法检查、YAML 锚点校验、两套测试与 `npm pack --dry-run`。

## 许可

MIT，见 [LICENSE](LICENSE)。
