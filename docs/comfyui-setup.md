# ComfyUI 接入配置指南（LocalMiniDrama v1.2.10 · C1 图片链路）

> 面向：想把出图引擎换成**本地 / 局域网 ComfyUI** 的用户。
> 覆盖：安装启动 → 准备/导出工作流 → 项目内注册与字段绑定 → AI 配置 → 预检/试跑 → 正式出图 → 排错。
> 相关文档：[架构说明](architecture.md) · [C1~C4 实施规格](plans/2026-11-27-comfyui-integration.md) · [AI 配置指南](configuration.md)

---

## 目录

- [0. 前置条件](#0-前置条件)
- [1. 全流程总览](#1-全流程总览)
- [2. 安装并启动 ComfyUI](#2-安装并启动-comfyui)
- [3. 准备模型与工作流](#3-准备模型与工作流)
- [4. 导出 API 格式 JSON](#4-导出-api-格式-json)
- [5. 在项目里注册工作流](#5-在项目里注册工作流)
- [6. 添加 AI 配置](#6-添加-ai-配置)
- [5.4 从实例批量导入已有工作流](#54-从实例批量导入已有工作流)
- [7. 预检 → 预览注入 → 试跑 → 正式出图](#7-预检--预览注入--试跑--正式出图)
- [8. 参考图（角色/场景一致性）](#8-参考图角色场景一致性)
- [9. 画幅与尺寸（重要）](#9-画幅与尺寸重要)
- [10. 远程 / 局域网 / 容器部署](#10-远程--局域网--容器部署)
- [11. 排错对照表](#11-排错对照表)
- [12. 当前能力边界](#12-当前能力边界)
- [附录 A：用 OpenAI 兼容代理的老方案](#附录-a用-openai-兼容代理的老方案)
- [附录 B：古装 / 历史剧提示词模板](#附录-b古装--历史剧提示词模板juggernaut-xl)

---

## 0. 前置条件

| 项 | 要求 |
|---|---|
| LocalMiniDrama | v1.2.10 及以上（含 `backend-node/src/services/comfyuiClient.js`） |
| ComfyUI | 任意较新版本，需可访问 HTTP API（默认 `8188`） |
| 模型 | 工作流里用到的 checkpoint / lora / upscale 模型必须在**该 ComfyUI 实例**里已存在 |
| Node / 浏览器 | 与本项目一致（Node ≥ 18）；浏览器用 Chrome/Edge 即可 |
| 显卡 | 本地出图建议 ≥ 8GB 显存；16:9 的 2560×1440 需要更大显存（见第 9 节） |

> 本项目**不需要**安装任何「OpenAI 兼容代理」（Rust 项目），走的是 ComfyUI 原生 API。

---

## 1. 全流程总览

```
ComfyUI 里画好工作流
      ↓ 导出 API 格式 JSON
项目「AI 配置 → ComfyUI 工作流」注册（填名称 + 绑定字段）
      ↓
项目「AI 配置 → 添加配置」：接口规范选「ComfyUI 原生」
      ↓  模型列表填工作流名
预检（节点/模型是否齐全）→ 预览注入（看 JSON 对不对）→ 试跑（出一张图）
      ↓
正式使用：分镜/角色/场景图生成时自动调用
```

数据流上要注意两点（也是这套设计的关键）：

1. **ComfyUI 只负责出图**，产物由本项目下载到本地 `storage/`，数据库里存的是 `/static/...` —— 所以**之后换 ComfyUI 地址不会影响已生成的图片**；
2. 生成任务会记录提交时使用的「实例配置 id」，但 C1 图片是同步请求，仍建议**不要在生成过程中改地址**（改完下一条请求即生效）。

---

## 2. 安装并启动 ComfyUI

### 2.1 Windows 便携版（推荐）

1. 下载 ComfyUI 便携包（`ComfyUI_windows_portable`），解压到无空格/无中文的目录，如 `D:\ComfyUI`；
2. 双击 `run_nvidia_gpu.bat` 启动，浏览器打开 `http://127.0.0.1:8188` 能看到节点画布即成功。

### 2.2 手动/源码方式

```bash
git clone https://github.com/comfyanonymous/ComfyUI
cd ComfyUI
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
python main.py --listen 127.0.0.1 --port 8188
```

### 2.3 启动参数

| 场景 | 参数 |
|---|---|
| 只本机用（默认） | 不加参数，或 `--listen 127.0.0.1 --port 8188` |
| 局域网另一台机器要用 | `--listen 0.0.0.0 --port 8188`（并放行 Windows 防火墙 8188） |
| 指定模型目录 | `--base-directory D:\ComfyUI-data`（把 `models/`、`output/` 统一放一处） |

### 2.4 自检（不用打开项目就能验证）

```bash
curl http://127.0.0.1:8188/system_stats
curl http://127.0.0.1:8188/object_info
```

- `/system_stats` 返回含 `comfyui_version`、`devices` 的 JSON → 通；
- 连不上 → 检查是否启动、端口是否被占用、是否需要 `--listen`。

> 记住这个根地址（`http://127.0.0.1:8188`），后面「Base URL」要填它，**不要带 `/v1`**。

---

## 3. 准备模型与工作流

### 3.1 模型放哪

```
ComfyUI/models/checkpoints/*.safetensors    ← SDXL / SD1.5 / Flux 主模型
ComfyUI/models/loras/                       ← 风格/角色 LoRA
ComfyUI/models/ipadapter/                   ← IPAdapter（人物一致性常用）
ComfyUI/models/controlnet/                  ← ControlNet
ComfyUI/models/upscale_models/              ← 超分（C3 阶段会用到）
```

推荐起步模型：**SDXL 系列**（写实/漫剧都够用），或 Flux（质量更好但更吃显存）。

### 3.2 一个可直接用的最小工作流

在 ComfyUI 里新建默认文生图，然后按下面结构调整；也可以直接把这段 JSON 粘贴进项目的「ComfyUI 工作流」里试用（把 `ckpt_name` 换成你自己的模型文件名）。

```json
{
  "4": { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "sd_xl_base_1.0.safetensors" } },
  "5": { "class_type": "EmptyLatentImage", "inputs": { "width": 832, "height": 1216, "batch_size": 1 } },
  "6": { "class_type": "CLIPTextEncode", "_meta": { "title": "Positive" }, "inputs": { "text": "", "clip": ["4", 1] } },
  "7": { "class_type": "CLIPTextEncode", "_meta": { "title": "Negative" }, "inputs": { "text": "low quality, blurry, watermark, text", "clip": ["4", 1] } },
  "3": { "class_type": "KSampler", "inputs": {
    "seed": 0, "steps": 28, "cfg": 7, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": 1,
    "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0]
  } },
  "8": { "class_type": "VAEDecode", "inputs": { "samples": ["3", 0], "vae": ["4", 2] } },
  "9": { "class_type": "SaveImage", "inputs": { "filename_prefix": "lmd", "images": ["8", 0] } }
}
```

**必备节点**：`CheckpointLoaderSimple`、`CLIPTextEncode`（正/负各一）、`KSampler`、`EmptyLatentImage`、`VAEDecode`、`SaveImage`（**必须有 `SaveImage`，否则拿不到产物**）。

### 3.3 给节点起语义标题（可选但推荐）

如果懒得配绑定，本项目会回退到「节点标题约定」注入参数。右键节点 → **Title**，按规则命名：

| 节点 | 标题要求 | 注入内容 |
|---|---|---|
| 正向 `CLIPTextEncode` | 含 `Positive` | 正向提示词 |
| 负向 `CLIPTextEncode` | 含 `Negative` | 负向提示词 |
| `EmptyLatentImage` 等 | 无需标题 | 宽 / 高 / batch_size |
| `PrimitiveInt` / `INTConstant` / `Float…` | `Width` / `Height` / `Duration` / `FPS` | 对应数值 |
| `LoadImage` | `Reference Image 1`、`Reference Image 2`… | 参考图（按序号） |
| `RandomNoise` / `KSampler` | 无需标题 | seed / steps / cfg / denoise |

> 标题约定不如显式绑定可靠（容易误伤其它 `CLIPTextEncode`）。**用了第 5 节的绑定，就以绑定为准。**

---

## 4. 导出 API 格式 JSON

本项目要的是 **API Format**（节点带 `class_type`），不是 ComfyUI 默认保存的 UI 工作流。

1. ComfyUI 设置（齿轮）→ 勾选 **`Dev mode`（开发者模式）**；
2. 工具栏出现 **Save (API Format)**（新版在 `Workflow → Export (API)`）；
3. 保存得到 `xxx.json`，形如 `{"3": {"class_type": "KSampler", "inputs": {...}}, ...}`；
4. 如果误存成 UI 格式（含 `nodes`/`links` 数组），项目会报：
   `工作流节点缺少 class_type（请用 ComfyUI「Save (API Format)」导出…）`。

> 小技巧：文件名建议与用途一致（如 `sdxl-t2i-9x16.json`），导入项目时名称会自动取文件名。

---

## 5. 在项目里注册工作流

入口：**AI 配置页 → 顶部 Tab「ComfyUI 工作流」→ 新建工作流**（`http://localhost:3013/ai-config`）。

### 5.1 填写项

| 字段 | 说明 | 示例 |
|---|---|---|
| 名称 | 就是**模型名**，生成时按它匹配；建议带画幅/用途 | `sdxl-t2i-9x16` |
| 类型 | `image`（C1 只支持图片；video/upscale/inpaint 可先占位） | `image` |
| 工作流 JSON | 粘贴或「导入 JSON 文件」 | 见 3.2 |
| 字段绑定 | 字段 → 节点 ID + 输入名 | 见 5.2 |
| 默认参数 | 没被请求覆盖时使用的值（JSON） | `{"steps":28,"cfg":7}` |
| 输出节点 | 只从这些节点取产物，留空自动扫描 | `9` |
| 备注 | 给人看的 | `SDXL 9:16` |

> 节点 ID 怎么看：API Format JSON 里的键就是节点 ID（`"6"`），或 ComfyUI 界面里节点右上角的编号。

### 5.2 绑定字段（推荐逐个绑，避免猜错）

| 字段 key | 含义 | 常见节点 / 输入名 |
|---|---|---|
| `positive` | 正向提示词 | `CLIPTextEncode` → `text` |
| `negative` | 负向提示词 | `CLIPTextEncode` → `text` |
| `width` / `height` | 输出宽高（像素） | `EmptyLatentImage` → `width` / `height` |
| `batch_size` | 一次几张（保持 1） | `EmptyLatentImage` → `batch_size` |
| `seed` | 随机种子 | `KSampler` → `seed`（`RandomNoise` 用 `noise_seed`） |
| `steps` / `cfg` / `denoise` | 采样参数 | `KSampler` 同名输入 |
| `duration` / `fps` | 视频用（C2 才生效） | 数值原语 → `value` |
| `reference_images` | 参考图，**可多行、按顺序** | `LoadImage` → `image` |
| `first_frame` / `last_frame` | 首/尾帧（C2 才生效） | `LoadImage` → `image` |
| `image` / `mask` | 局部重绘（C3） | `LoadImage` → `image` |

对应 3.2 示例的绑定：

```
positive         → 6 / text
negative         → 7 / text
seed             → 3 / seed
width（可选）     → 5 / width
height（可选）    → 5 / height
```

### 5.3 参考图绑定（角色/场景一致性时用）

在「字段绑定」里连续加多行，字段都选 `reference_images`，节点填不同的 `LoadImage`：

```
reference_images → 12 / image     ← 第 1 张（角色）
reference_images → 13 / image     ← 第 2 张（场景）
```

顺序 = 项目传入参考图的顺序（见第 8 节）。未绑定的行会被忽略，不会报错。

---

## 5.4 从实例批量导入已有工作流

如果这个 ComfyUI 实例里已经存了很多工作流（ComfyUI 保存的工作流都在用户目录 `workflows/` 下），不用一个个导出再上传：

**入口**：AI 配置 →「ComfyUI 工作流」→ 工具栏 **「从实例导入」**（或 `POST /api/v1/comfyui/workflows/import-instance`）。

它做的事：

1. 读取实例 `GET /userdata?dir=workflows&recurse=true`（递归所有子目录）；
2. 逐个下载 JSON，把 **UI 格式（nodes/links）自动转成 API 格式**（class_type + inputs）；
3. 静态校验：节点类是否存在、必填链路是否齐全、链接是否悬空、模型文件是否在枚举里；
4. 自动推断绑定：正向/负向提示词、宽高、seed、输出节点（`SaveImage` / `SaveVideo` 等）；
5. 只导入通过校验的，其余在结果弹窗里列出跳过原因。

**转换支持 / 不支持的节点**

| 类型 | 处理 |
|---|---|
| `Reroute` / `PrimitiveNode` | 解析为直连 / 字面量 |
| `SetNode` / `GetNode`（KJNodes、Easy-Use 同名节点） | 按变量名解析回源 |
| `Note` / `MarkdownNote` / `Label` 等纯显示节点 | 跳过 |
| bypass（mode 4） | 按类型透传上游 |
| 静音（mode 2） | 视为不可用，缺失必填链路时该工作流会被跳过 |
| 子图（subgraph） | **暂不支持**，直接跳过并提示 |
| 音频类工作流 | 跳过（项目当前只支持 image/video/upscale/inpaint） |

**命名与重复**

- 工作流名 = JSON 文件名（同名文件在不同目录时才加「目录-」前缀）；
- 再次导入时同名默认**跳过**；需要覆盖时调用接口传 `{"overwrite": true}`。

**导入后建议**

1. 先点「预检」看节点/模型是否齐全（这台实例换机器时最容易缺模型）；
2. 点「预览注入」确认提示词/宽高确实落在你以为的节点上（多段式工作流可能有多个采样器）；
3. 只把确定要用的工作流名填进 AI 配置的「模型」列表，避免下拉太长。

> 已知限制：工作流里的自定义节点（如 `easy promptList` 批量提示词、`ResolutionSelector` 联动宽高）不保证语义完全还原；这类工作流建议只用「预览注入」核对后再正式跑。

## 6. 添加 AI 配置

入口：**AI 配置 → 「AI 配置」Tab → 添加配置**。

| 字段 | 值 | 注意 |
|---|---|---|
| 服务类型 | `图片生成`（分镜图可选 `分镜图生成`） | C1 只接图片 |
| 厂商 | `comfyui`（可自由输入） | 只是标识 |
| **接口规范** | **`ComfyUI 原生（本地 / 局域网工作流）`** | 必选，否则会走 OpenAI 兼容逻辑 |
| Base URL | `http://127.0.0.1:8188` | **不要带 `/v1`**；带 `http://` |
| API Key | 留空 | 本地实例不鉴权；远程反代需要时再填 |
| 模型 | 一行一个工作流名：`sdxl-t2i-9x16` | 必须与第 5 步「名称」完全一致 |
| 默认 | 勾选（图片类只保留一个默认） | |
| 启用 | 勾选 | |

可选高级项（`settings` JSON，填在配置的 `settings` 字段 / 高级项里）：

```json
{ "request_timeout_ms": 600000, "max_reference_images": 4, "max_side": 1280, "headers": {} }
```

| 键 | 默认 | 说明 |
|---|---|---|
| `request_timeout_ms` | 600000（10 分钟） | 单次生成总超时；首次加载模型会慢 |
| `max_reference_images` | 4 | 最多上传几张参考图（1~9） |
| **`max_side`** | 不限制 | **强烈建议设 1280**：把项目传的 2560×1440 等大尺寸按比例钳制到最长边 ≤ 该值（对齐 8 的倍数），避免显存不足（见第 9 节） |
| `headers` | `{}` | 远程反代需要的自定义头（如 `X-Auth-Token`）；填了 `api_key` 会自动加 `Authorization: Bearer` |

保存后点该行的「测试连接」：成功会显示 `连接测试成功（ComfyUI 0.3.x · cuda:0 NVIDIA …）`。

**并发建议**：`AI 配置 → 生成设置` 里把「图片并发」调成 **1**（本地单卡同时跑两个 SDXL 很容易爆显存）。

---

## 7. 预检 → 预览注入 → 试跑 → 正式出图

在「ComfyUI 工作流」列表里，逐项做：

1. **预检**（调 `/object_info`）
   - ✅ `节点与模型齐全，可以生成`
   - ❌ `缺少节点类型：FaceDetailer` → 装对应自定义节点后重启 ComfyUI
   - ❌ `缺少模型文件：xxx.safetensors` → 把模型放进 `models/checkpoints/`（或对应目录）后刷新
2. **预览注入**（dry-run，不实际生成）：输入一段提示词，检查 JSON 里 `text` / `width` / `seed` 是否落到**正确的节点**。这一步能挡住 90% 的绑定错误。
3. **试跑**（仅 image 类型）：等 1~3 分钟，弹窗里会直接显示生成的图（走本地 `/static`，不依赖 ComfyUI 的 `/view` 可达性）。
4. **正式出图**：回到剧集 → 分镜/角色/场景 → 生成图片。模型下拉里会出现 `sdxl-t2i-9x16`（来自第 6 步的模型列表）。

> 试跑与正式生成都写入 `image_generations`，可在「媒体素材库」中查看，也会记录 `engine_config_id`，方便排查是哪台实例出的图。

---

## 8. 参考图（角色/场景一致性）

### 8.1 项目会传哪些图

生成分镜图时，本项目按「角色形象图 + 场景图 + 道具图 + 首帧」组装参考图（去重、上限受 `getStoryboardReferenceLimits` 约束，**默认最多 4 张，其中角色最多 3 张**）。本地的文件会先转成 Buffer 再上传到 ComfyUI 的 `input/`，公网 URL 会先下载。

### 8.2 ComfyUI 侧怎么用

参考图上传后，`LoadImage` 节点的 `image` 输入会被填成上传后的文件名。要让参考图真正影响结果，需要接一致性节点：

| 方案 | 说明 | 典型工作流 |
|---|---|---|
| **IPAdapter** | 最常用，风格/人脸/服装参考 | `LoadImage → IPAdapterApply → KSampler` |
| **PuLID / InstantID** | 人脸 ID 保持更好，需额外模型 | `LoadImage → PuLID → KSampler` |
| **ControlNet**（reference/lineart/depth） | 构图/线稿约束 | `LoadImage → ControlNetApply → KSampler` |
| 直接 VAE Encode img2img | 简单但改动大时容易崩 | `LoadImage → VAEEncode → KSampler(denoise 0.5~0.7)` |

绑定方式：把 `reference_images` 依次绑到这些工作流里的 `LoadImage` 节点（见 5.3）。

### 8.3 常见坑

- **只绑了 LoadImage 但没接下游节点** → 图上传了但不影响结果（ComfyUI 会忽略未使用的节点）；
- **参考图数量**：项目最多给 4 张，绑 5 行以上不会报错但多余行为空；
- **上传失败**：日志里会有 `[ComfyUI图生] 参考图上传失败，已跳过`，此时会继续用纯文生图（不至于整单失败）。

---

## 9. 画幅与尺寸（重要）

这是接入后**最容易踩的坑**，先说结论：

> **不要把 `width`/`height` 直接绑到 latent 节点而不设 `max_side`**：项目会传 1440×2560 / 2560×1440 这类尺寸，SDXL 直接跑很容易爆显存。
> 最简做法：绑定宽高 + 在 AI 配置 `settings` 里设 `"max_side": 1280`（第 9.2 节方案 1）。

### 9.1 为什么

本项目按「画幅」自动换算目标像素（`imageService.aspectRatioToSize`）：

| 项目画幅 | 传给生成的目标尺寸 |
|---|---|
| 16:9 | **2560 × 1440** |
| 9:16 | **1440 × 2560** |
| 1:1 | 1920 × 1920 |
| 4:3 / 3:4 | 2240×1680 / 1680×2240 |

如果绑定 `width/height`，SDXL 就要直接跑 2560×1440 —— 显存吃紧、速度慢、还容易出重复肢体。

### 9.2 推荐做法（任选一种）

**方案 1（最省事，推荐）：绑定 width/height，并设 `max_side`**

在 AI 配置的 `settings` 里加 `"max_side": 1280`，同时把 `width`/`height` 绑到 latent 节点。项目传什么画幅都会被自动换算：

| 项目画幅 | 项目传的尺寸 | 开启 `max_side:1280` 后实际注入 |
|---|---|---|
| 16:9 | 2560×1440 | **1280×720** |
| 9:16 | 1440×2560 | **720×1280** |
| 1:1 | 1920×1920 | **1280×1280** |
| 4:3 | 2240×1680 | 1280×960 |

优点：一个工作流通吃所有画幅，比例自动正确，不会出现黑边。

**方案 2：一个画幅一个工作流（不绑宽高）**

| 项目画幅 | 建议 latent 尺寸 | 说明 |
|---|---|---|
| 9:16（短剧默认） | `832 × 1216` 或 `768 × 1344` | 比例一致，成品不会被加黑边 |
| 16:9 | `1216 × 832` | 同上 |
| 1:1 | `1024 × 1024` | |

工作流命名建议：`sdxl-t2i-9x16`、`sdxl-t2i-16x9`，在 AI 配置的模型列表里都写上，生成时按需选。

为什么不加黑边：本项目保存图片时会「contain + 黑色背景」把图对齐到目标尺寸（`normalizeLocalImageToTargetSize`）。**当工作流输出比例 = 项目画幅比例时，等比缩放不会产生黑边**，只是被放大到目标像素；比例不一致才会出现上下/左右黑边。

### 9.3 显存不够时的处理

- 把 `max_side` 降到 `1024`（或 `960`）；
- 工作流里 `batch_size` 保持 1；
- AI 配置 → 生成设置 → 图片并发改为 **1**；
- 模型换成 SD1.5 / SDXL-Lightning 等轻量系列（质量下降但快很多）。

> `max_side` 只影响 ComfyUI 协议注入的宽高，不会改变项目数据库里的画幅字段，也不会影响云端服务商。

---

## 10. 远程 / 局域网 / 容器部署

| 场景 | ComfyUI 启动 | 项目 Base URL | 备注 |
|---|---|---|---|
| 同一台 Windows | 默认 | `http://127.0.0.1:8188` | 最简单 |
| 局域网另一台跑图机 | `--listen 0.0.0.0` | `http://192.168.1.50:8188` | 放行防火墙 8188；固定 IP 或 DHCP 保留 |
| 本项目跑在 Docker 里 | ComfyUI 在宿主机 | `http://host.docker.internal:8188` | 容器内 `127.0.0.1` 是容器自己 |
| ComfyUI 在容器里 | 端口映射 8188 | 映射后的宿主机地址 | |
| 跨公网（不推荐裸奔） | 反代 + 鉴权 | `https://comfy.example.com` | 反代加 token，配置里填 `api_key`（→ `Authorization: Bearer`）或 `settings.headers` |

安全要点：

- **不要把 8188 直接暴露到公网**（无鉴权、可执行任意工作流）；
- 反代自签证书时，需要在本项目 `configs/config.yaml` 里设 `server.insecure_tls: true`（全局跳过证书校验，仅自用环境）；
- 远程实例第一次跑工作流会加载模型，记得把 `request_timeout_ms` 留足（默认 10 分钟）。

---

## 11. 排错对照表

| 现象 / 报错 | 原因 | 处理 |
|---|---|---|
| `无法连接 ComfyUI（…/system_stats）: fetch failed` | ComfyUI 没启动 / 端口不对 / 只监听 127 而你在另一台机器 | 启动 ComfyUI，`curl /system_stats` 验证；跨机加 `--listen 0.0.0.0` |
| `ComfyUI 鉴权失败` | 反代要求 token，但配置没填 | 配置里填 `api_key` 或 `settings.headers` |
| `ComfyUI 工作流「xxx」未注册` | 模型名与工作流名不一致（大小写/空格） | 让 AI 配置的模型列表与工作流「名称」逐字一致 |
| `没有可用的 ComfyUI 配置` | 接口规范没选「ComfyUI 原生」，或配置未启用 | 检查服务类型/接口规范/启用勾选 |
| `缺少 base_url 或 api_key`（测试连接时） | 旧版本后端 | 升级到 C1 之后的版本；或临时随便填一个 key |
| `节点 30(FaceDetailer) 校验失败 / not found` | 缺自定义节点 | ComfyUI Manager 安装后重启；再点「预检」 |
| `Value not in list` / `缺少模型文件` | 模型没放进 ComfyUI，或文件名不一致 | 放到 `models/checkpoints` 等目录，重启 ComfyUI，刷新 `/object_info` |
| `工作流节点缺少 class_type` | 导出成了 UI 格式 | 开 Dev mode，重新「Save (API Format)」 |
| `ComfyUI 执行完成但未找到图片产物` | 没有 `SaveImage` 节点 / 输出节点填错 | 加 `SaveImage`；或把「输出节点」改成正确节点 ID |
| `ComfyUI 生成超时（600s）` | 分辨率过大、模型首次加载、队列拥堵 | 降 latent 尺寸；调大 `request_timeout_ms`；AI 配置 → 生成设置 → 图片并发改 1 |
| 生成图有黑边 | 工作流输出比例 ≠ 项目画幅比例 | 按第 9 节让工作流与画幅比例一致 |
| 人物不一致 / 参考图没生效 | 参考图没接到影响结果的节点，或绑定错节点 | 用「预览注入」确认 `LoadImage.image` 被填；按 8.2 接 IPAdapter/PuLID |
| `CUDA out of memory` | 分辨率/批次过大，或并发 > 1 | 降尺寸；`batch_size` 保持 1；并发改 1 |
| 图片生成成功但页面看不到 | 落盘失败（磁盘权限/路径） | 看后端日志 `[图生] Step5 保存失败` |

日志位置：开发模式看终端输出；Electron 版看 `%APPDATA%\localminidrama-desktop\backend\logs`（若开启 `LOG_FILE`）或应用内任务错误信息。

---

## 12. 当前能力边界（C1）

| 能力 | 状态 |
|---|---|
| 分镜图 / 角色图 / 场景图 / 道具图 走 ComfyUI | ✅ |
| 参考图上传 + 按顺序注入 | ✅（最多 4 张，可用 `max_reference_images` 调整） |
| 尺寸钳制（`settings.max_side`） | ✅ |
| 预检 / 预览注入 / 试跑 | ✅ |
| 多实例（多条 ComfyUI 配置） | ✅（按 `model` 命中配置；默认配置兜底） |
| 视频生成走 ComfyUI | ⏳ C2（工作流可先上传，`kind` 选 `video`） |
| 超分 / 局部重绘 | ⏳ C3 |
| WebSocket 实时进度、实例级排队 | ⏳ C3 |
| 工作流随工程 ZIP 导出 | ⏳ C4 |

---

## 附录 B：古装 / 历史剧提示词模板（Juggernaut XL）

内置工作流 **`juggernaut-xl-guofeng`**（`AIO` 说明：Juggernaut XL v8 · 30 步 / CFG 6.5 · 负面词防和服/韩服/现代元素串味）。

**正向（英文，SDXL 系最吃英文）**

```
cinematic still, ancient Chinese historical drama, {Ming dynasty},
hanfu with cross-collar and wide sleeves, silk brocade with subtle embroidery,
elaborate hair bun with jade hairpin and buyao,
{palace corridor with red pillars and lattice windows / misty courtyard / mountain temple},
warm candlelight, soft rim light, volumetric haze, film grain, 35mm,
shallow depth of field, highly detailed face, symmetrical features
```

**负面（工作流已内置，可在「编辑工作流 → 节点 7」里改）**

```
kimono, hanbok, japanese clothing, korean clothing, japanese, korean, geisha, samurai,
modern clothing, jeans, t-shirt, suit, zipper, glasses, watch, sneakers,
western castle, gothic architecture, text, watermark, logo, signature,
extra limbs, extra fingers, deformed hands, bad anatomy,
low quality, worst quality, blurry, jpeg artifacts, nsfw, nude, naked, violence, gore
```

**参数**

| 项 | 建议 |
|---|---|
| 尺寸 | 9:16 竖屏 `720×1280`；16:9 大景 `1280×720`（宫殿全景可把 `max_side` 提到 1536） |
| 步数 / CFG | 30 / 6.5，`dpmpp_2m` + `karras` |
| 定妆 | 先固定 seed 试 5~10 张，选定后作为该角色的基准 seed |

> 想用纯中文提示词（「明制汉服、圆领袍、马面裙、云肩、步摇、宫殿长廊、暖色烛光、电影感」）时，把模型切到 `C01-文生图-Zimage基础版` / `A03-H3-文生图` 这类中文原生模型。

## 附录 A：用 OpenAI 兼容代理的老方案

如果你已经在用 `comfyui-openai-api`（把 ComfyUI 包成 OpenAI 接口的 Rust 代理），也可以继续走：

```
接口规范：OpenAI 兼容
Base URL：http://127.0.0.1:8080/v1      ← 代理地址，注意带 /v1
模型：工作流文件名（不带 .json）
```

差异对比：

| | 原生（本文档） | OpenAI 兼容代理 |
|---|---|---|
| 需要额外进程 | 否 | 是（Rust 代理） |
| 参数注入 | 显式绑定，可靠 | 只能靠节点标题约定 |
| 参考图语义 | 明确（多行绑定） | 弱（只按 Reference Image N 排序） |
| 超分/重绘 | C3 支持 | 不支持 |
| 适用 | 长期使用 | 快速验证 / 代理已存在 |

两者**可以共存**：老配置保留不动，新增一条「ComfyUI 原生」配置即可，互不影响。
