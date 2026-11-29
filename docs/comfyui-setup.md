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
| 子图（subgraph） | ✅ 支持递归内联（`definitions.subgraphs`，含嵌套） |
| 音频类工作流 | 跳过（项目当前只支持 image/video/upscale/inpaint） |

**命名与重复**

- 工作流名 = JSON 文件名（同名文件在不同目录时才加「目录-」前缀）；
- 再次导入时同名默认**跳过**；需要覆盖时调用接口传 `{"overwrite": true}`。

**健康状态（新增）**

导入结束后会自动跑一次全量体检，结果缓存到 `comfy_workflows.health_status`：

- 列表「状态」列：`可用` / `缺节点/模型` / `不可用`，悬停可看具体缺失项与检查时间；
- 手动刷新：工具栏「刷新健康状态」；单条「预检」也会更新该条状态；
- 换实例/换镜像后点一次刷新，就能一眼看到哪些工作流失效（不用逐个点）。

**导入后建议**

1. 先点「预检」看节点/模型是否齐全（这台实例换机器时最容易缺模型）；
2. 点「预览注入」确认提示词/宽高确实落在你以为的节点上（多段式工作流可能有多个采样器）；
3. 只把确定要用的工作流名填进 AI 配置的「模型」列表，避免下拉太长。

**模型列表自动同步（新增）**

从这一版开始，**工作流名会自动写进对应 AI 配置的模型列表**，不需要手填：

| 触发时机 | 行为 |
|---|---|
| 「从实例导入」完成后 | 把 image / video / upscale / inpaint 工作流分别追加到同类配置 |
| 新建 / 改名工作流 | 新名追加到该 kind 对应的配置；改名时旧名移除 |
| 删除工作流 | 把该名称从所有 ComfyUI 配置的模型列表里移除（避免下拉里遗留永远不会成功的项） |
| 手动补同步 | `POST /api/v1/comfyui/workflows/sync-models`，body 可传 `{ "kinds": ["image"] }` |

规则：**只增不删（除删除/改名外）、保留原顺序与 `default_model`**；同步后下拉里条目可能很多，用搜索过滤即可。

**下拉里的健康状态提示（新增）**

生成入口的模型下拉会读 `health_status`：

- `缺节点/模型`、`不可用` 的项**置灰不可选**，标签后标原因，悬停看详情；
- 尚未体检（`health_status` 为空）或非 ComfyUI 的模型照常可选（不误伤其他引擎）；
- 兜底：先在「ComfyUI 工作流」页点一次「刷新健康状态」，再回生成页选择（关闭 AI 配置弹窗也会自动刷新一遍）。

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

### 6.1 生成时临时切换模型 / 分辨率（按区域，新增）

模型与分辨率都放在**各自的生成区域**里，留空/默认 = 用「AI 配置」里的默认值：

| 位置 | 模型下拉 | 分辨率下拉 |
|---|---|---|
| 资源管理 → 角色生成 | 角色图模型 | 1024 / 1280 / 1536（长边） |
| 资源管理 → 场景生成 | 场景图模型 | 同上 |
| 资源管理 → 道具生成 | 道具图模型 | 同上 |
| 分镜生成区顶部 | 分镜图模型 / 视频模型 | 图片：1024/1280/1536（长边）；视频：480p/720p/1080p |

- 图片分辨率语义 = **长边像素**（16:9 + 1536 → 1536×864；9:16 + 1536 → 864×1536；1:1 → 1536×1536）；
- 视频分辨率语义 = **短边档位**（16:9 + 1080p → 1920×1080；9:16 → 1080×1920）；
- 图片 ComfyUI 配置的 `settings.max_side` 已调到 **1536**，否则 1536 档会被压缩；
- 选择按项目记在 `localStorage`（`lmd:genModel:<dramaId>`，键含 `*Resolution`），刷新/切项目不串；
- 选中的模型随请求发给后端；未注册的 ComfyUI 工作流会直接报错（不会静默替换）。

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

## 7.1 超分（分镜图放大）

分镜图的「超分」按钮（`POST /api/v1/storyboards/:id/upscale`）现在**优先走 ComfyUI 的 `kind=upscale` 工作流**，失败/超时自动回退本地 sharp 2x，前端提示里会区分。

**会选择哪个工作流**

1. 显式传 `{"model": "M02-放大-SeedVR2-TTP高清放大"}` → 用它（需已注册且健康）；
2. 否则自动打分：名字含 `放大/超分/seedvr/esrgan` 加分，含 `洗图/转真人/文生图/全景` 减分，`health=ok` 与带 `reference_images` 绑定的加分；
3. `missing` / `invalid` 的工作流直接被排除。

> 本机实测：库里 5 个 upscale 工作流，`M01-SUPIR` 缺模型被跳过，自动选中 `M02-放大-SeedVR2-TTP高清放大`。

**工作流要求**

- 必须有 `reference_images` 或 `image` 绑定（指向 `LoadImage`），源图会先上传到实例再注入；
- 不需要提示词绑定；输出节点建议绑定（`output_nodes`），否则取第一个图片产物。

**产物尺寸**

| 设置 | 默认 | 说明 |
|---|---|---|
| `settings.upscale_max_side` | 2560 | 超分结果长边上限（≤0 关闭钳制）。`SeedVR2` 原始输出可达 6144px / 18MB，对后续视频链路太重 |

**超时与兑底**

- 上传源图 15s 快超时（实例不可达时尽快回退）；整体 5 分钟（请求可传 `timeout_ms` 覆盖）；
- 任何失败（无可用工作流 / 缺节点 / 执行报错 / 超时）→ 自动回退 sharp 2x，响应里 `engine=sharp` + `fallback_error` 说明原因；
- 响应新增 `engine`（`comfyui` | `sharp`）与 `workflow` 字段，前端据此显示提示。

---

## 7.2 长任务进度（队列位次 / 已耗时）

ComfyUI 不提供全局百分比，但项目会读 `GET /queue` 把状态写进异步任务（`async_tasks.message/progress`），前端左下角「进行中」面板实时显示：

| 状态 | 显示 |
|---|---|
| 在 `queue_pending` 里 | `ComfyUI 排队中（前面 3 个任务）` |
| 在 `queue_running` 里 | `ComfyUI 执行中（已 3分12秒）` |
| 实例查不到 / 抖动 | `ComfyUI 生成中（已 45秒）` |

- 同一任务最多每 **5 秒**查一次 `/queue`，不会把实例打爆；
- 进度百分比是**时间爬坡粗估**（20% → 90%，封顶 90%），完成时由原流程置 100%；
- 仅对图片（`callComfyUIImageApi`）与视频（`pollComfyUIVideoTask`）生效；超分是同步接口，靠按钮 loading 指示。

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

## 11.1 视频生成（C2）

- 「AI 配置」里 `service_type=video` + 接口规范 ComfyUI 原生，模型填视频工作流名（如 `G05-图生视频-Wan2.2-LightX2V最强动态`）；
- 分镜生成视频时会把**首帧图**上传到 ComfyUI `input/` 并注入 `LoadImage`，首尾帧工作流另外注入尾帧；
- 尺寸按 `resolution`（480p/720p/1080p）× 项目画幅换算；`settings.max_side` 可限制长边，`settings.fps` 可覆盖帧率；
- 时长以工作流绑定为准（`duration` 绑定到 Frames/秒数节点）；
- 实测 Wan2.2 LightX2V：480p/5s 约 **3 分钟**，成片自动下载到 `projects/.../videos/` 并写 `/static`。

> 提示：**首帧请用干净的单帧画面**（分镜首帧/角色肖像），不要用「角色四视图/设定图」当首帧——多格拼贴会被原样当成起始帧。

## 11.2 参考图分镜（角色/场景一致性）

内置两条工作流：**`flux2-klein-ref`（720×1280，9:16）** 与 **`flux2-klein-ref-169`（1280×720，16:9）**，基于 Flux2-Klein 的 `ReferenceLatent` 多图参考管线（不是 IPAdapter）。

| 项 | 说明 |
|---|---|
| 模型 | `flux/flux-2-klein-9b-fp8.safetensors` + `qwen_3_8b_fp8mixed`（flux2 clip）+ `flux2-vae` |
| 参考图 | **参考图 1 = 场景/构图**，**参考图 2 = 角色**（`LoadImage → ImageScaleToTotalPixels → VAEEncode → ReferenceLatent` 串联） |
| 出图 | 4 步（Klein few-step）、CFG 1、固定 **720×1280（9:16）** |
| 绑定 | `positive` / `seed` / `reference_images[2]` |
| 参考图数量 | 项目组装顺序是「场景 → 角色 → 道具」；只有 1 张时会自动补位（重复最后一张），完全没有参考图会明确报错 |

**用法**：分镜（经典模式）→ 生成分镜参考图 → 模型选 `flux2-klein-ref`。实测同一分镜（场景=旧公寓、角色=林薇）出图：房间结构、窗光、沙发、纸箱与场景图一致，人物发型/脸型跟随角色图。

> ⚠️ 这台实例**没装** `ComfyUI_IPAdapter_plus` / `ComfyUI_InstantID` / `PuLID_ComfyUI`，所以 `easy ipadapterApply`、`easy instantIDApply`、`easy pulIDApply` **运行时会报 “you need to install 'ComfyUI_IPAdapter_plus'”**。要用 IPAdapter/InstantID 需先在该实例安装对应自定义节点（或在镜像里自带）。当前可用的一致性方案就是上面的 Flux2-Klein `ReferenceLatent`。

> 若项目画幅是 16:9，需要另建一条 `flux2-klein-ref-16x9`（把 `Flux2Scheduler`/`EmptyFlux2LatentImage` 改成 1280×720）。

## 11.3 MiniMax H3 参考生视频（多图参考）

H3 的参考链路与 Wan/LTX 不同：参考图不是 `LoadImage`，而是参考节点上的 **文件名控件**。

| 环节 | 说明 |
|---|---|
| 参考节点 | `ZealmanH3PickReferenceMedia`（`ref_image_0..8` 为控件，值 = 已上传到 `input/` 的文件名） |
| 视频节点 | `MiniMaxH3ReferenceToVideo`（`ref_images.ref_image_N` 来自参考节点的输出） |
| 提示词 | 参考节点的 `prompt` 要求 **结构化 JSON**：`subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music` |
| 画幅 | `aspect_ratio` 为枚举字符串，如 `9:16 (Portrait Widescreen)` |
| 时长 | 参考节点 `seconds`（秒，1~150）；项目会优先用**分镜时长**（`storyboards.duration`） |
| 产物 | 输出在 `outputs[node].images` 里（mp4，`metadata.kind=video`）+ `animated` 标记 |

后端已自动处理（`callComfyUIVideoApi`）：

1. 识别 `ZealmanH3PickReferenceMedia` → 把项目组装的参考图（场景 → 角色）依次注入 `ref_image_0..N`；
2. 把项目提示词包装成上面的结构化 JSON（`<Subject 1>` 环境、`<Subject 2..>` 人物，要求保持人脸/发型/服装一致）；
3. 画幅由项目 `aspect_ratio` 映射为 H3 枚举；`seconds` 取分镜时长；
4. 轮询时能从 `images` 键里的 mp4 正确取产物。

**实测**：`U01-minimax_h3多图参考生视频加速版` + 2 张参考图（旧公寓场景 + 林薇角色）→ 15s / 1440×2560 / H.264+AAC，人物与场景均与参考图一致。

> 耗时参考：H3「加速版」15 秒片约 **5 分钟**；1080p（megapixels=2.0）5 秒片约 **6.5 分钟**，720p（0.9）约 3 分钟。草稿建议 720p。

**分辨率与画面清晰度**

- H3 的清晰度由参考节点 `megapixels` 决定：**480p≈0.4 / 720p≈0.9 / 1080p≈2.0**（后端按「视频配置 → 分辨率」自动换算并注入，日志会打印）；
- 成片归一化策略（`videoService.normalizeVideoFileToTargetPixels`）：
  - 尺寸已匹配 → **跳过重编码**（避免二次压缩掉细节）；
  - 模型输出**小于**目标 → **不放大**（放大只会更糊），保留原分辨率并写警告日志；
  - 需要缩小 → `lanczos` 缩放 + `crf 18` 高质量档。
> 该 pod 没有 `minimax_h3_image_*` 权重，所以 **H3 只能做视频**（A02/A03/A04 的 H3 出图工作流会报缺模型）。

### 全能文案 → H3 语法（自动翻译）

H3 不认项目「全能模式」的 `@图片N` / `分镜N：T秒：` 语法，后端会在提交时自动翻译（`services/h3UniversalPrompt.js`）：

| 全能文案 | H3 语法 |
|---|---|
| `@图片1`、`@图片2` | `<Picture 1>`、`<Picture 2>`；**N 超过实际参考图数量时直接报错并中止生成** |
| `分镜1：3秒：…`、`分镜2：5秒：…` | `[Shot 1] At 00:00.000, …`、`[Shot 2] At 00:03.000, …`（时间码 = 该镜头起始时间） |
| `台词：“别怕”` / `对白：…` | `<d>[Chinese] 别怕</d>` |
| `音效：…` / `环境音：…` | JSON 的 `overall_soundscape` |
| `主题：…` / `摘要：…` | JSON 的 `summary` |

同时生成 `subject_definitions` / `retention_analysis`（1=环境、2..=人物），与 `ref_image_0..N` 的注入顺序一致。
前端 `canUseUniversalOmniVideoApi` 已支持「ComfyUI + MiniMax H3 默认模型」走 omni 参考顺序（否则只会发场景图）。

> 注意：H3 的 `seconds` 由**分镜时长**决定；如果全能文案里写的是 3×5=15 秒，而分镜时长设成 5 秒，视频只会渲染前 5 秒。

**引用数量必须与参考图一致（硬校验）**

- 前端：单条/批量生成前都会校验「全能文案里的 `@图片N` 最大值 ≤ 参考图槽位数」，不一致直接弹窗阻止，不提交任务；
- 后端：`@图片N` 超过参考图数量时，`callComfyUIVideoApi` 直接返回错误，**不会提交到 ComfyUI**；任务状态为 failed 并带可读原因（如：“全能文案引用了 @图片3、@图片4，但当前只选了 2 张参考图…”）。
- 参考图槽位顺序：场景 → 角色 → 道具（与全能模式提示词中的编号一致）。


## 11.4 画幅与分辨率（横竖 / 清晰度怎么配）

视频的「横竖」和「像素」由三层决定，别只改一层：

| 层级 | 在哪改 | 说明 |
|---|---|---|
| **画幅（横竖）** | 剧集页顶部「🚀 一键全流程」右侧下拉（16:9 / 9:16 / 3:4 / 1:1 / 4:3 / 21:9）→ 写入 `dramas.metadata.aspect_ratio` | 唯一决定横/竖的开关；同时影响分镜图、场景图、道具图、视频 |
| **分辨率档位** | 「视频配置 → 分辨率」（480p / 720p / 1080p，默认已改为 **1080p**） | 生成阶段实际像素；Wan 系注入 `width/height`，H3 系换算为 `megapixels`（480p≈0.4 / 720p≈0.9 / 1080p≈2.0） |
| **落盘像素** | `videoService.resolutionTargetPixels(aspect, resolution)` | 按「短边=resolution」计算：16:9 + 1080p → **1920×1080**，9:16 → 1080×1920；未选档位时退回按画幅的高像素表（16:9 → 2560×1440） |
| 工作流内部尺寸 | 工作流 JSON 的尺寸节点 / AI 配置 `settings.max_side` | `max_side` 现在是 1920，1080p 才不会被压回 720p |

> 视频长度由**分镜时长**（`storyboards.duration`）决定，不是请求里的 `duration`。
> 旧视频不会自动改尺寸，需要重新生成。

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
