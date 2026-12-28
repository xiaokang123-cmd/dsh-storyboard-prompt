# 分镜提示词（dsh-storyboard-prompt）

DSH 的「分镜提示词」Agent 预设插件。先看懂视频画面（概览抽帧 → 逐镜精看 → 关键细节局部放大），再按 13 类提示词拆成可直接投喂 AI 视频模型的中英双语脚本。

![模式概览](docs/screenshots/overview.png)

![提示词产出示例](docs/screenshots/prompt-output.png)

## 组成

- `cordis.patch.yml`：注册「分镜提示词」模式及其提示词，模式内挂载抽帧工具。
- `anchor.js`：插件顶层入口，用于插件页展示图标、简介与详情页。
- `fetch.js` / `resolve.js` / `index.js` / `probe.js`：模式内专属工具 `storyboard_import`、`storyboard_probe`、`storyboard_frames`、`storyboard_crop`。
- `icon.svg`、`locale/*.json`、`docs/DETAIL*.md`、`docs/preview.svg`：插件卡片与详情资源。

## 工具

| 工具 | 作用 |
|---|---|
| `storyboard_import` | 通过 http(s) 视频直链或抖音分享链接下载到本地缓存（带大小/超时/安全校验与缓存复用），并读取元数据 |
| `storyboard_probe` | 用 ffprobe 读取本地视频时长、分辨率、帧率、编码，给出建议抽帧密度 |
| `storyboard_frames` | 用 ffmpeg 抽取关键帧，返回总览拼图 + 逐帧图片附件；支持 `start`/`end`/`interval`/`count`/`times` |
| `storyboard_crop` | 按时刻与归一化区域 `{x, y, w, h}`（0~1，原点左上）用 ffmpeg 裁剪放大面部、表情、服装纹理、手部、道具等细节 |

`storyboard_probe`、`storyboard_frames` 与 `storyboard_crop` 也支持直接传 `url`（视频直链或抖音分享链接/口令），会自动下载并缓存后解析。四个工具挂载在预设的 `plugins` 列表里，只在「分镜提示词」模式下可见，不会出现在其他模式。

## 提示词产出结构

先做三遍观察（probe 概览 → frames 逐镜精看 → crop 局部放大），核对画面证据表后再动笔，按 13 类输出：

- **全局 8 类**：场景细节、人物形象、人物细节、人物表情细节、人物服装细节、风格（光源 / 方向 / 冷暖）、声音、约束，另附准确少量的负面提示词（3~6 条）。
- **逐镜 5 类**：分镜、运镜、主体、动作、镜头；每镜的「景别、角度、运镜、速度」四项必须凑齐，风格与光影的光源、方向、冷暖三要素在全局和逐镜都要交代。

## 视频链接导入

用户直接发视频直链（如 `https://example.com/clip.mp4`）或整段抖音分享口令（如 `9.23 复制打开抖音… https://v.douyin.com/xxx/ …`）即可，模型会先调 `storyboard_import` 下载到 `%TEMP%\dsh-storyboard-videos`，再抽帧。注意：

- 抖音：`v.douyin.com`、`iesdouyin.com`、`www.douyin.com/video/...` 通过公开分享页解析标题、作者、时长、互动数据与播放地址，优先取无水印版本并保留原地址兜底；无需登录 Cookie。解析和下载都在本机完成。
- 其他平台目前只接受可直接下载的视频文件（.mp4 / .mov / .webm 等）；网页分享页、需要登录或防盗链的地址会被拒绝，此时请用户上传文件或导出关键帧。带防盗链的直链可传 `headers` 附加 `Referer` / `User-Agent`。
- 默认拒绝本机回环与保留地址（内网 NAS 地址可直接拉取）；从 `127.0.0.1` 等本机服务拉取时传 `allowLocal: true`。
- 默认单文件上限 512 MB、超时 5 分钟，可通过 `maxBytes` / `timeoutMs` 调整；同一视频重复调用命中缓存，`refresh: true` 可强制重下。

## 前置条件

本机安装 FFmpeg 并加入 PATH；否则可设置 `DSH_STORYBOARD_FFMPEG` 和 `DSH_STORYBOARD_FFPROBE` 指向可执行文件。

## 安装

**方式一：插件市场 / npm（推荐）**

在 DSH 的 **插件 → 插件市场** 搜索 `dsh-storyboard-prompt` 一键安装，或在 **插件 → 添加插件** 输入 `dsh-storyboard-prompt`；命令行：

```sh
dsh plugin --profile <profile> add dsh-storyboard-prompt
```

然后重启 DSH，在模式选择器里选「分镜提示词」。

**方式二：本地目录 / GitHub 源码**

1. 克隆或下载本仓库到本地任意目录，例如 `dsh-storyboard-prompt`。
2. 打开 DSH 的 **插件 / Plugins** 页 → **添加插件 / Add plugin** → 选择该目录。
3. 重启 DSH，在模式选择器里选「分镜提示词」即可；四个工具仅在该模式出现。

也可以在 profile 的 `package.json` 中声明 `"dsh-storyboard-prompt": "link:<你的本地目录>"`，再执行 `pnpm install` 并重启 DSH。

**前置条件**：本机已安装 FFmpeg 并加入 PATH（或设置 `DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE`）。插件不需要额外 npm 依赖，也不上传视频到任何第三方服务。

## 许可

MIT，见 [LICENSE](LICENSE)。
