# LocalMiniDrama 项目结构与实现分析

> 版本：v1.2.10 · 许可证：MIT · 本文档基于仓库当前代码整理，用于快速理解「每一部分是什么、怎么串起来、可以怎么改」。

- 导航：[项目主页](../README.md) | [快速开始](quickstart.md) | [AI 配置](configuration.md) | [ComfyUI 接入配置](comfyui-setup.md) | [开发进度记录](progress.md) | [画布工作流计划](plans/2026-06-15-drama-canvas-workflow-plan.md)

---

## 目录

- [1. 项目定位](#1-项目定位)
- [2. 技术栈](#2-技术栈)
- [3. 仓库结构](#3-仓库结构)
- [4. 系统总览](#4-系统总览)
- [5. 后端 backend-node](#5-后端-backend-node)
- [6. 前端 frontweb](#6-前端-frontweb)
- [7. 桌面端 desktop](#7-桌面端-desktop)
- [8. 端到端创作流程](#8-端到端创作流程)
- [9. 对外集成](#9-对外集成)
- [10. 测试与质量保障](#10-测试与质量保障)
- [11. 构建与发布](#11-构建与发布)
- [12. 二次开发扩展点](#12-二次开发扩展点)
- [13. 约束与注意事项](#13-约束与注意事项)

---

## 1. 项目定位

LocalMiniDrama（本地短剧助手）是一个**本地优先（local-first）**的 AI 短剧 / 漫剧生产工具：

- **数据不出本机**：SQLite 数据库 + 本地媒体目录，素材不上云；
- **自带流程**：剧本 → 角色 / 场景 / 道具 → 分镜 → 静帧图 → 视频片段 → 整集合成；
- **多服务商**：文本 / 图片 / 视频三类模型各自独立配置，支持 OpenAI 兼容协议及多家国内厂商专有协议；
- **三种发布形态**：源码开发（Vite dev server + Node）、Web 端（后端直接托管 `frontweb/dist`）、Electron 桌面 exe；
- **双视图编辑**：列表模式（精细编辑）+ 画布模式（可视化流水线），另有「自由画布」Studio 模式。

代码为**纯 JavaScript**（无 TypeScript），三个子项目各自独立 `package.json`、无 monorepo 工具链，版本号统一为 `1.2.10`。

---

## 2. 技术栈

| 层 | 技术 | 说明 |
|----|------|------|
| 前端 | Vue 3.4 · Vite 5 · Element Plus 2.5 · Pinia · vue-router 4 | SPA，路由懒加载 |
| 画布 | `@vue-flow/core` 1.48 + background / controls / minimap | 分镜画布与自由画布都基于 Vue Flow |
| 后端 | Node.js ≥ 18 · Express 4 · better-sqlite3 11 | 单进程 REST 服务，端口 5679 |
| 数据 | SQLite（WAL 模式） | `backend-node/data/drama_generator.db` |
| 媒体 | sharp（图片压缩/解码）· ffmpeg / ffprobe（合成、尾帧、转码） | ffmpeg 支持 PATH 或 `backend-node/tools/ffmpeg/` |
| 压缩包 | adm-zip | 工程 ZIP 导出/导入 |
| AI 助手 | `@mastra/core` Agent · `@mastra/memory` · `@mastra/libsql` | 服务端 Agent + SSE 流式对话 + 工具审批 |
| 校验 | zod（Agent 工具入参）、jsonrepair / safeJson（模型返回容错） | |
| 桌面 | Electron 44 · electron-builder 26 | 打包 NSIS 安装包与 portable |
| 测试 | Node.js 内置 `node --test` | 后端 40 个测试文件、前端 6 个 |

---

## 3. 仓库结构

```
LocalMiniDrama/
├── backend-node/            # 后端：Express + SQLite（核心业务全在这）
│   ├── src/
│   │   ├── server.js        # 启动入口（TLS 开关、监听、优雅退出）
│   │   ├── app.js           # Express 装配：中间件、静态资源、路由、错误处理
│   │   ├── config/          # config.yaml 加载、视频生成参数
│   │   ├── constants/       # 画风预设
│   │   ├── db/              # better-sqlite3 连接 + 迁移执行器
│   │   ├── routes/          # HTTP 层（24 个路由文件，统一在 index.js 汇总）
│   │   ├── services/        # 业务层（55 个服务文件：生成、素材、合成、导入导出…）
│   │   ├── mastra/          # AI 助手运行时（Agent / 工具 / 技能 / SSE）
│   │   ├── utils/           # ffmpeg 路径、安全 JSON、IPv4 优先等
│   │   ├── logger.js        # 结构化日志
│   │   └── response.js      # 统一响应封装
│   ├── migrations/          # 01~24 号 SQL 迁移
│   ├── configs/config.yaml  # 运行配置（含 API key 之外的全局参数）
│   ├── skills/short-drama/  # Agent 技能定义（SKILL.md）
│   ├── tools/ffmpeg/        # 随包 ffmpeg 二进制
│   └── test/                # node --test 测试
├── frontweb/                # 前端：Vue 3 SPA
│   └── src/{views,components,composables,stores,api,utils,router,styles}
├── desktop/                 # Electron 壳：拉起后端 + 加载前端 dist
│   ├── main.js              # 主进程（端口探测、后端启动、窗口）
│   └── scripts/             # 拷贝后端/前端、打包脚本
├── docs/                    # 使用文档 + 设计计划（plans/）
├── openclaw-skill/          # 外部 AI 助手（OpenClaw）调用本项目的技能包
├── example_drama/           # 示例工程 ZIP（随安装包分发）
├── 各大平台中转站配置/       # 第三方中转站 / 本地反向代理的配置示例
├── 项目截图/                 # 文档与 README 用图
├── index.html               # 项目官网落地页（独立静态页，与 SPA 无关）
├── run_dev.bat / run_dev.ps1# 一键启动前后端
└── AGENTS.md / CONTRIBUTING.md / SECURITY.md / CHANGELOG.md
```

---

## 4. 系统总览

```
┌──────────────────────────────────────────────────────────────┐
│ Electron (desktop/main.js)                                   │
│  ├─ 选中空闲端口启动内置 backend（打包版 desktop/backend-app） │
│  └─ BrowserWindow → 加载 frontweb/dist（WEB_DIST_PATH）        │
└───────────────┬──────────────────────────────────────────────┘
                │ HTTP (localhost:5679)
┌───────────────▼──────────────────────────────────────────────┐
│ backend-node (Express)                                       │
│  /api/v1/**  REST  ──►  services/**  ──►  SQLite + 本地文件    │
│  /static/**  媒体静态资源                                     │
│  /health     健康检查                                         │
│  前端 dist 未打包时 → 由 Vite dev server 提供（3013）          │
└───────────────┬──────────────────────────────────────────────┘
                │ 各家 HTTP API（OpenAI 兼容 / 专有协议）
     ┌──────────┴──────────┬───────────────┬──────────────┐
  文本 LLM            图片模型         视频模型        TTS
 (DashScope/Volc/    (DashScope/Kling/ (Volc Ark/Kling/ (MiniMax/
  OpenAI/Ollama…)     Gemini/NanoBanana) DashScope/Agnes) edge-tts/HTTP)
```

关键约定：

- 所有业务接口统一前缀 **`/api/v1`**，响应格式 `{ success, data | error:{code,message}, timestamp }`（见 `src/response.js`）；
- 生成类长任务是**异步**的：接口先返回 `task_id`，前端轮询 `GET /api/v1/tasks/:task_id`；
- 媒体文件落盘到 `storage.local_path`，通过 `/static/**` 对外提供，数据库中同时保存 `image_url`（对外 URL）与 `local_path`（相对路径）。

---

## 5. 后端 backend-node

### 5.1 启动流程

1. `src/server.js`：读取配置 → 可选 `insecure_tls`（全局跳过证书校验，仅测试用）→ `createApp()` → 动态 `import('./mastra/index.mjs')` 初始化 AI 助手（失败只告警，不阻塞）→ `app.listen(port, host)`；监听 `SIGINT/SIGTERM` 优雅关闭（5s 兜底）。
2. `src/app.js` `createApp()`：
   - `preferIpv4Dns`：全局 DNS 优先 IPv4（解决 Windows/Electron 下 IPv6 黑洞导致 `ETIMEDOUT`）；
   - `getDb()` 打开 SQLite（WAL + busy_timeout 5000）；
   - `runMigrationsAndEnsure()`：跑迁移 + 列补齐（`ensureColumns()` 式宽容升级）；
   - `applyVendorLock()`：厂商锁定模式（限制只能使用配置文件中指定的厂商）；
   - 启动自愈：`failOrphanedAsyncTasksOnStartup()` 把重启后卡住的任务标失败；`resumeProcessingVideoGenerations()` 重新接管仍在处理中的视频任务；
   - 中间件：`express.json({limit:'10mb'})` → CORS（`server.cors_origins`）→ 请求日志 → `/static` 静态目录 → `/health` → `/api/v1` 路由；
   - 前端托管：若 `WEB_DIST_PATH` 或 `../frontweb/dist` 存在，则托管 `/assets` 与 SPA history fallback（`*` → `index.html`），否则返回提示页；
   - 404 与统一错误处理（超过大小限制返回 413 + 中文提示）。

### 5.2 配置 `configs/config.yaml`

| 段 | 作用 |
|----|------|
| `app` | 名称、版本、`debug`、`language`（zh/en，影响提示词语言） |
| `server` | `port`(5679)、`host`、`cors_origins`、`insecure_tls` |
| `database` | `type: sqlite`、`path` |
| `storage` | `local_path`（媒体根目录）、`base_url`（拼接对外 URL） |
| `video` | `generation_timeout_minutes`（异步视频轮询总超时，默认 30） |
| `ai` | 默认 text/image/video provider（未命中模型路由时的兜底） |
| `style` | 默认画风、角色/场景/道具默认风格词、默认画幅与尺寸 |
| `vendor_lock` | 厂商锁定开关与配置文件 |
| `image_proxy` | 图床代理（视频模型需要公网图 URL 时上传中转）、TTL、超时与重试 |

> 配置路径查找顺序：`cwd/configs/config.yaml` → `cwd/config.yaml` → `<repo>/configs/config.yaml`。
> Electron 版首次运行把配置写到 `%APPDATA%\localminidrama-desktop\backend\configs\config.yaml`。

### 5.3 HTTP 层（`src/routes/`）

`routes/index.js` 单文件汇总 **166 条路由**，按领域分组：

| 分组 | 代表接口 | 说明 |
|------|---------|------|
| 剧集 `dramas` | `GET/POST /dramas`、`PUT /dramas/:id/episodes`、`POST /dramas/import`、`GET /dramas/:id/export`、`POST /dramas/import-novel`、`PUT /dramas/:id/canvas-layout` | 工程 CRUD、分集剧本保存、ZIP 导入导出、小说导入、画布坐标持久化 |
| 生成 `generation` | `POST /generation/story`、`POST /generation/characters` | 有 `drama_id` 走异步 + 入库；无则同步返回 |
| AI 配置 `ai-configs` | CRUD、`POST /ai-configs/test`、`/vendor-lock`、`/bulk-update-key`、即梦/Ark 素材认证 | 三类模型配置与连通性测试 |
| 模型路由 `scene-model-map` | `/scene-model-map` CRUD | 按业务键指定模型（`ai_model_map` 表） |
| 角色 / 场景 / 道具 | `characters`、`scenes`、`props` + 三个 `*-library` 全局素材库 | 生成图、四宫格、提示词生成、加入本集/素材库、从图提取描述 |
| 分镜 `storyboards` | CRUD、`frame-prompt(s)`、`polish-prompt`、`universal-segment-*`、`rebuild-video-prompt`、`split-by-audio`、`batch-infer-params`、`upscale`、`link-tail-frame` | 分镜生成/编辑、首尾帧提示词、全能片段、按音频拆镜、批量推断摄影参数 |
| 图片 `images` | 列表、创建、`/episode/:id/backgrounds`、批量、上传 | 图片生成记录与批量出图 |
| 视频 `videos` | 列表、创建、`/image/:id`（图生视频）、批量、`/:id/resume-poll` | 视频生成记录与断点续轮询 |
| 合成 `video-merges` | CRUD | 整集合成任务 |
| 音频 `audio` | `/audio/extract`、`/audio/extract/batch` | 台词 TTS、解说旁白 |
| 素材 `assets` | CRUD、从图片/视频导入 | 全局媒体素材库 |
| 任务 `tasks` | `GET /tasks/:id`、`POST /tasks/:id/cancel`、`GET /tasks` | 异步任务查询/取消 |
| 设置 `settings` | 语言、生成设置、`/settings/prompts`（提示词覆盖） | 全局设置 |
| 助手 `agent` | `POST /agent/chat`(SSE)、`/approve`、`/decline`、`GET /agent/history` | 内置 AI 助手 |
| 自由画布 `free-canvases` | 列表/创建/详情、`/commands`、`/confirm-run`、`/upload` | Studio 模式的图文档接口 |
| ComfyUI `comfyui` | `/comfyui/workflows` CRUD、`/preflight`、`/dry-run`、`/test`、`/comfyui/instances/{system-stats,queue,interrupt}` | 本地/外部 ComfyUI 工作流管理与实例探针（见 [接入规格](plans/2026-11-27-comfyui-integration.md)） |

### 5.4 业务服务层（`src/services/`）

按职责可划分为五类：

| 类别 | 主要文件 | 职责 |
|------|---------|------|
| **AI 适配层** | `aiClient.js`、`imageClient.js`、`videoClient.js`、`comfyuiClient.js`、`comfyuiWorkflow.js`、`comfyuiImportService.js`、`ttsService.js` | 各协议调用、重试/超时、参考图解析、结果解析、参数归一化；ComfyUI 走原生 `/prompt`+`/history` |
| **生成编排** | `storyGenerationService`、`characterGenerationService`、`backgroundExtractionService`、`propExtractionService`、`propImageGenerationService`、`episodeStoryboardService`、`framePromptService`、`imageService`、`videoService`、`videoMergeService` | 把「提示词 + 参考图」编排成一次生成任务，落库、下载、记录历史 |
| **素材与领域** | `dramaService`、`sceneService`、`propService`、`characterLibraryService`、`sceneLibraryService`、`propLibraryService`、`assetService`、`libraryDedup` | 领域 CRUD、素材库去重与复用 |
| **工程与文件** | `dramaExportService`、`dramaImportService`、`novelImportService`、`storageLayout`、`uploadService`、`mergedEpisodePostProcess`、`narrationVideoPostProcess`、`tailFrameLinkService`、`mediaAspectRatioSpec` | ZIP 工程、目录分层、上传、整集后处理（TTS 轨/字幕/水印）、尾帧衔接、画幅规格 |
| **基础设施** | `taskService`、`aiConfigService`、`settingsService`、`promptOverridesService`、`promptI18n`、`modelId`、`angleService`、`freeCanvas/*` | 任务、配置、提示词、模型 ID 归一、96 视角组合、自由画布文档引擎 |

几个值得注意的实现细节：

- **`episodeStoryboardService.js`（1694 行）**：分镜生成的完整流水线——构建提示词 → 流式调用模型 → 边生成边**增量落库**（`tryIncrementalSave`，中断也能保留已解析镜头）→ 续写补全（`buildContinuationPrompt`，最多多轮直到目标镜数）→ 派生 `image_prompt` / `video_prompt` / 首尾帧提示词；另含按音频拆镜、重建视频提示词。
- **`videoService.js`**：异步视频任务的骨架——建记录 → 调 provider 拿 `task_id` → 轮询 → 成功后下载到本地（鉴权下载、`fetch` 回退、按目标像素归一化）→ 写 `completed_at`；进程重启后 `resumeProcessingVideoGenerations()` 继续接管。
- **`storageLayout.js`**：媒体目录按工程分桶 `projects/{0001_20260101_剧名}/…`，无 `drama_id` 的素材进 `library/`；`storage_folder_label` 固化进 `dramas.metadata`，避免改名后文件分裂到两个目录。
- **`angleService.js`**：8 方向 × 4 俯仰 × 3 景别 = 96 种结构化视角，输出英文镜头描述片段供出图提示词使用。
- **`mediaAspectRatioSpec.js`**：各厂商画幅/尺寸参数的「官方字段说明 + 归一化」，把 UI 的 `16:9` 映射成 `848x480`、`1280x720` 等具体值，避免参数误传。
- **`utils/safeJson.js` + `jsonrepair`**：模型返回的 JSON 容错解析（代码围栏、截断、脏字符）。
- **`utils/preferIpv4Dns.js` / `ipv4Http.js`**：统一 IPv4 优先与 `family: 4`，规避部分代理/Cloudflare 的 IPv6 黑洞。

### 5.5 AI 服务商适配

三类能力各自独立选路，逻辑集中在三个 client：

**文本 `aiClient.js`**
- 统一走 OpenAI 兼容 `chat/completions`，支持**SSE 流式**（每个 token 重置静默计时器，默认 60s 无数据才超时，彻底规避长任务 `fetch failed`）；
- 非流式短请求（视觉分析）与长耗时 JSON 请求分别用 `postJSONNonStream` / `postJSONWithTimeout`（默认 10 分钟）；
- DeepSeek 特殊 chat options（`deepseekConfig.js`）、模型 ID 归一与 Ark 重映射（`modelId.js`）、`maxTokens` 重试。

**图片 `imageClient.js`**
- 协议识别 `inferProtocol(provider, model)`：DashScope（通义万相/Qwen-Image）、Kling、NanoBanana、Gemini（Imagen）、Agnes、Volcengine Seedream、OpenAI 兼容；
- 每个协议适配尺寸/画幅、参考图上限（`getStoryboardReferenceLimits`、`@图片N` 标签计数）、`negative_prompt` 合并策略；
- 图片代理缓存（`image_proxy_cache` 表）解决部分厂商 URL 有效期短 / 必须公网可访问的问题；
- sharp 压缩 base64 参考图（默认目标 2MB）。

**视频 `videoClient.js`（5084 行，最大单文件）**
- 协议：Volcengine Ark / Volcengine Omni（多参考图、Seedance 2 家族）、Kling Omni（JWT 鉴权、官方/三方 host 差异）、DashScope 万相（含首尾帧、交错流）、Agnes、MiniMax H3、低价 Seedance2 中转；
- 处理「本地图片如何变成模型可访问的 URL」：公网 URL 直用 / 图床上传 / 本地 base64（`resolveImageInputFor*`）；
- 时长/尺寸/画幅的模型级归一化，退休模型重映射（`remapRetiredCheapSeedance2Model`）；
- 成片下载鉴权 + 重试 + fetch 回退。

**TTS `ttsService.js`**：MiniMax T2A v2、本地 `edge-tts`、通用 HTTP 三种。

**模型路由 `ai_model_map`**：按业务键（`storyboard_gen` / `character_gen` / `frame_prompt` / `image_polish` 等）指定 `config_id` 与 `model_override`，未命中时回退 `config.yaml` 的 `ai.default_*_provider`。前端「AI 配置 → 场景模型映射」页面对应此表。

### 5.6 异步任务

- 表 `async_tasks`：`id(uuid) / type / status(pending|processing|completed|failed) / progress / message / resource_id / result / error / completed_at`；
- `taskService` 提供创建、进度更新、失败、取消、按资源查询；
- 长任务（故事、角色、分镜、批量图/视频、合成）都返回 `task_id`；
- 前端 `useGenerationTaskSync` / `taskWatcher` 轮询；
- 启动时孤儿任务标失败 + 视频任务续期，保证「关掉再开」不会永远卡住。

### 5.7 数据模型（22 张表）

| 分组 | 表 |
|------|----|
| 工程 | `dramas`（含 `metadata` 存画风/目录标签/画布布局）、`episodes` |
| 角色 | `characters`、`episode_characters`、`character_libraries` |
| 场景 / 道具 | `scenes`、`scene_libraries`、`props`、`prop_libraries`、`storyboard_props` |
| 分镜 | `storyboards`（经典/全能双模式、段落分组、结构化视角、解说、identity anchors）、`frame_prompts` |
| 生成记录 | `image_generations`、`video_generations`、`video_merges` |
| 素材 | `assets`、`image_proxy_cache` |
| 配置 | `ai_service_configs`、`ai_model_map`、`prompt_overrides` |
| 任务 | `async_tasks` |
| 自由画布 | `free_canvases`（`document` 存节点/边/viewport JSON + `revision` 乐观锁） |

迁移策略：`migrations/01_init.sql` 建最小骨架，后续 02~24 号按需 `ALTER TABLE` 加列/加表；启动时由 `db/migrate.js` 顺序执行并补齐缺失列（因此升级不需要手动 `npm run migrate`，该脚本仅用于首次初始化或调试）。所有业务表普遍带 `deleted_at`（软删除）。

### 5.8 提示词体系（`promptI18n.js` + `prompt_overrides`）

- `promptI18n.js`（1620 行）集中存放所有中英文提示词模板：角色提取、场景/道具提取、分镜脚本、图片/视频提示词润色、全能片段、解说旁白等；
- 语言取自 `app.language`；画风从 `dramas.metadata.style_prompt_zh/en` 合并进 `cfg.style`（`utils/dramaStyleMerge.js`、`constants/generationStylePresets.js`）；
- 用户可在「设置 → 提示词」覆盖任意模板，落到 `prompt_overrides` 表，启动时加载进内存缓存（`loadOverridesIntoCache`），保存即生效；
- 覆盖层只存「可编辑正文」，硬性 JSON 格式约束仍由代码保证。

### 5.9 内置 AI 助手（`src/mastra/`）

- 运行时：`@mastra/core` 的 `Agent` + `Memory`（`LibSQLStore` 存会话），ESM 模块（`.mjs`）与 CJS 业务层混用，延迟 `import` 避免启动失败拖垮主服务；
- `context.mjs`：校验 `drama_id` / `episode_id` 作用域；`model.mjs`：解析文本模型；
- `tools.mjs`：把业务服务包装成 Agent 工具（查询当前项目、生成剧本、保存剧本、生成角色/场景/分镜、出图、查任务、更新/删除…），删除类工具走**审批**（`guardDeleteApproval`）；
- `skills.mjs` + `skills/short-drama/SKILL.md`：以 Markdown 技能文件描述工具使用规范，启动时加载并校验 frontmatter；
- `sse.mjs`：把流式事件（文本增量、工具调用、审批请求）转成 SSE；
- 路由：`POST /agent/chat`（SSE 流）、`/approve`、`/decline`、`GET /agent/history`；
- 前端入口：右下角「助手」按钮 → `components/AgentDrawer.vue`（仅在 `/drama/:id`、`/film/:id`、`/film/:id/canvas` 显示）。

### 5.10 自由画布后端（`src/services/freeCanvas/`）

面向 Studio 模式的「文档型」编辑器后端：

| 文件 | 职责 |
|------|------|
| `document.js` | 节点类型白名单（`text/script/character/scene/prop/storyboard/upload/image/video/audio/compose/style/group`）、可写字段、长度限制、**连线语义表**（`text|prompt_for|script`、`image|media_input_for|video`、`video|composition_input_for|compose` 等）、节点摘要 |
| `commands.js` | 文档变更命令（增删节点/边、改字段、移动），服务端校验避免前端直改 JSON |
| `layout.js` | 自动布局 |
| `prompts.js` | 由上游节点 + 连线推导下游节点提示词 |
| `run.js` | 执行节点生成：`generate_image` / `generate_video` / `generate_audio`，**付费动作二次确认**（`confirm-run`）、模型缺失提示 |
| `store.js` | `free_canvases` 读写 + `revision` 乐观锁 |
| `complete.js` | 文本补全辅助 |

---

## 6. 前端 frontweb

### 6.1 入口与构建

- `main.js`：创建 Vue 应用 → 先 `import './composables/useTheme.js'`（挂载前初始化亮/暗主题）→ Pinia → 路由 → Element Plus（zh-cn locale + 全量图标注册）→ 用 `ElConfigProvider` 包一层统一 Message 行为；
- `vite.config.js`：别名 `@ → src`、`host 0.0.0.0`、端口 **3013**，`/api` 与 `/static` 代理到 `127.0.0.1:5679`，代理超时 **600s**（给长耗时生成留余量）；
- `utils/request.js`：axios 实例 `baseURL /api/v1`、超时 600s；响应拦截器**自动解包** `{success, data}`，失败时把后端 `error.message` 写回 `Error.message` 并弹 `ElMessage`；`blob` 类型原样返回（下载场景）。

### 6.2 路由与页面职责

| 路由 | 视图 | 职责 |
|------|------|------|
| `/` | `FilmList.vue`（1339 行） | 项目卡片列表、新建、导入/导出、示例工程 |
| `/drama/:id` | `DramaDetail.vue`（1535 行） | 剧集管理：分集剧本、角色/场景/道具、资源库、「加入本集」 |
| `/film/:id` | `FilmCreate.vue`（10768 行） | **工作台**：分镜列表编辑、提示词/参考图、批量出图出视频、合成、导出台词表（项目最大单文件） |
| `/film/:id/canvas` | `DramaCanvas.vue` + `components/dramaCanvas/*` | **画布模式**：与列表同源数据的 Vue Flow 流水线，节点内编辑/生成、框选建工作流、整组重跑 |
| `/studio` | `StudioList.vue` | 自由画布列表 |
| `/studio/:id` | `StudioCanvas.vue`（1289 行） | 自由画布编辑器（节点 + 连线 + 运行 + 回执） |
| `/free-create` | `FreeCreate.vue` | 自由创作入口/引导 |
| `/ai-config` | `AiConfig.vue` + `AIConfigContent.vue` | 三类模型配置、连通性测试、场景模型映射、提示词编辑 |
| `/media-library` | `MediaLibrary.vue` | 全局媒体素材库 |

`App.vue` 只做两件事：渲染 `router-view`，以及在剧集相关路由上挂「助手」悬浮按钮 + `AgentDrawer`。

### 6.3 代码分层

```
src/
├── api/            # 18 个模块，一对一映射后端 REST 资源（薄封装 axios）
├── views/          # 路由级页面
├── components/
│   ├── AgentDrawer.vue / AIConfigContent.vue / PromptEditor.vue
│   ├── SceneModelMap.vue / Sd2AssetManagement.vue / StylePickerButton.vue
│   ├── ComfyWorkflowManager.vue             # ComfyUI 工作流上传 / 绑定 / 预检 / 试跑
│   ├── UniversalSegmentOmniAtEditor.vue   # @图片N 多图引用编辑器
│   └── dramaCanvas/                        # 画布：节点组件 + 各类面板/对话框
├── composables/    # 组合式逻辑：画布 CRUD/布局/运行器/节点状态、任务同步、主题、故事生成
├── stores/         # Pinia：film.js（当前剧集上下文）、generationTaskStore.js、agentContext.js
├── utils/          # request、taskWatcher、mediaUrl、storyboardMedia、canvasWorkflow/Adapter、
│                   # modelSelection、videoOmniSupport、exportStoryboardSheet、freeCanvasReceipt…
└── styles/theme.css# CSS 变量驱动的亮/暗主题
```

设计要点：

- **视图/逻辑分离**：`FilmCreate.vue` 与 `DramaCanvas.vue` 都通过 composables（`useCanvas*`）承载画布与生成逻辑，保证两种视图操作同一份后端数据；
- **任务同步统一**：`generationTaskStore` + `useGenerationTaskSync` + `taskWatcher` 统一轮询与状态回填，页面不各写一套；
- **适配层**：`utils/dramaCanvasAdapter.js` 在「列表模型」与「画布图模型」之间转换，`canvasWorkflow.js` 负责框选成组与整组重跑；
- **模型选择**：`modelSelection.js` + `videoOmniSupport.js` 决定某模型是否支持多参考图/全能片段，与后端 `videoClient` 的能力判断保持一致；
- **导出**：`exportStoryboardSheet.js` 生成可直接打印/审阅的分镜表 HTML。

---

## 7. 桌面端 desktop

- `main.js`：
  - 启动即 `dns.setDefaultResultOrder('ipv4first')`；
  - 固定 `userData` 为 `%APPDATA%\localminidrama-desktop`（避免 productName 改动造成路径漂移），并兼容迁移旧 `%APPDATA%\LocalMiniDrama`；
  - 写 `main-startup.log` 记录启动异常（未捕获异常/未处理 rejection）；
  - **在后端之前先探测并选择空闲端口**，再以 `require` 方式在 Electron 主进程内启动后端（打包版用 `desktop/backend-app`，开发版按 ABI 选择，避免 better-sqlite3 ABI 不匹配）；
  - 窗口加载 `frontweb/dist`（通过 `WEB_DIST_PATH` 让后端托管）。
- `scripts/`：`copy-backend.js`（把 backend-node 拷成 backend-app）、`copy-front.js`、`dist-cn.js`、`clean-win-unpacked.js`、`initial-migrations/`。
- `electron-builder` 配置（`desktop/package.json` 的 `build`）：`asarUnpack` better-sqlite3 / sharp / @img / @libsql；`extraResources` 打入 `frontweb/dist`、`example_drama`、`backend-node/tools/ffmpeg`；产物为 NSIS 安装包 + portable（另有 lite 版配置 `electron-builder-lite.json`、mac 版配置与 ffmpeg-mac）。

---

## 8. 端到端创作流程

```
① 新建剧集（dramas）
      ↓ 梗概 + 画风
② 故事生成  POST /generation/story  ──► storyGenerationService
      ↓           （多集剧本 → episodes.script_content）
③ 角色提取/生成 POST /generation/characters ──► character(library) + imageClient
   AI 提取角色列表 → 逐个生成形象图（支持四宫格、identity anchors 保持一致性）
      ↓
④ 场景 / 道具提取与出图 ──► scenes / props（可一键「加入本集」/「加入素材库」）
      ↓
⑤ 分镜生成  POST /episodes/:id/storyboards ──► episodeStoryboardService
      经典模式：文本 → 首帧/尾帧 → 视频；全能模式：全能把片段描述 → 视频
      （增量落库、续写补全、结构化视角、@图片N 多图参考）
      ↓
⑥ 分镜静帧  POST /images/... ──► imageClient（参考图 = 角色图 + 场景图 + 道具图）
      ↓
⑦ 分镜视频  POST /videos/... ──► videoClient（首尾帧 / 多参考图）
      异步：task_id → 轮询 → 下载落盘 → 归一化像素
      ↓
⑧ 整集合成  POST /video-merges ──► videoMergeService + ffmpeg
      拼接 → 对白 TTS 轨 → 解说旁白 + SRT 字幕 → 水印（mergedEpisodePostProcess）
      ↓
⑨ 导出：工程 ZIP（/dramas/:id/export）、成片下载（/episodes/:id/download）、分镜表 HTML
```

典型轮询链路：`POST 生成` → 返回 `task_id` → 前端 1~2s 轮询 `GET /tasks/:id` → `completed` 后拉取资源（`/images`、`/videos`）并刷新 UI。

---

## 9. 对外集成

| 集成 | 位置 | 说明 |
|------|------|------|
| OpenClaw 技能包 | `openclaw-skill/`（`SKILL.md` / `skill.json` / `tools.json`） | 让外部 AI 助手用自然语言驱动本后端：只需配置 `base_url`（默认 `http://localhost:5679`），覆盖剧集/剧本/角色/场景/道具/分镜/图片/视频/合成/导入导出/AI 配置的全 API |
| 中转站配置示例 | `各大平台中转站配置/*.json` | 302AI、云雾、飞儿、geeknow、n1n、OpenLux 等第三方 OpenAI 兼容中转的 `ai_service_configs` 导入样例；含即梦 freeapi 本地反向代理、ComfyUI 配置说明 |
| 示例工程 | `example_drama/*.zip` | 标准版安装包内置，`GET /dramas/examples` + `POST /dramas/import-example` 导入 |
| 官网落地页 | 根目录 `index.html` | 独立静态营销页（Tailwind CDN + 百度统计），与 SPA 无关 |

---

## 10. 测试与质量保障

```bash
cd backend-node && node --test test/*.test.js   # 40 个文件
cd frontweb   && node --test test/*.test.js     # 6 个文件
```

测试聚焦「易回归的纯逻辑与协议细节」，而非 UI 端到端：

- **协议/参数**：`agnesImageSize`、`agnesVideoBody`、`agnesVideoPoll`、`volcOmniEndpoints`、`minimaxH3`、`dashScopeWanInterleaveStream`、`dashscopeKf2vTraditionalFirstFrame`、`cheapSeedance2Video`、`retiredOfficialModels`；
- **容错/重试**：`maxTokensRetry`、`imageProxyCache`、`videoResumePoll`、`videoClientAsyncLocalImage`、`ipv4Http`；
- **业务逻辑**：`taskService`、`promptI18nConsistency`、`dramaStyleMergeCustom`、`characterAppearanceVideoPrompt`、`libraryDedup`、`videoMergeConcat`；
- **助手与画布**：`agent-*`（工具、上下文、路由、模型、审批范围）、`freeCanvas-*`（document/commands/layout/prompts/run/store/upload/路由）。

前端测试覆盖 `agentStream`、`freeCanvasReceipt`、`modelSelection`、`styleOptions`、`taskWatcher`、`videoOmniSupport` 等工具函数。

代码规范：无 ESLint/Prettier 配置，以现有风格（2 空格、CommonJS 后端 / ESM 前端）为准；`AGENTS.md`、`CONTRIBUTING.md` 说明协作方式。

---

## 11. 构建与发布

```bash
# 前端产物（后端会自动托管，需要时）
cd frontweb && npm run build          # → frontweb/dist

# 本地开发一键启动
./run_dev.bat                          # 或 run_dev.ps1：装依赖 + 起后端 5679 + 前端 3013

# Electron 打包（Windows）
cd desktop && npm run dist             # prepare-backend → build:front → copy-front → electron-builder --win
npm run dist:cn                        # 国内镜像/精简变体
npm run pack                           # 仅生成 --dir 便于调试
```

CI：`.github/workflows/release.yml` 在推送 `v*.*.*` tag 时于 `windows-latest` 上装依赖（Node 22 + Python 3.12 供 better-sqlite3/sharp）、构建前端、打包并上传 Release 资产。

---

## 12. 二次开发扩展点

| 目标 | 改哪里 | 要点 |
|------|--------|------|
| 接入新的图片服务商 | `services/imageClient.js`（`inferProtocol` + 一个 `call*ImageApi`）、`services/mediaAspectRatioSpec.js` | 复用现有 `createAndGenerateImage` 的落库/下载/参考图流程，只需实现「请求 + 解析结果」 |
| 接入新的视频服务商 | `services/videoClient.js`（协议识别 + create/poll 两个函数）、`videoService.js` | 返回统一的 `task_id` 语义，交给 `processVideoGeneration` 轮询；注意本地图片→公网 URL 的处理 |
| 接入 ComfyUI 生图 / 生视频 / 超分 | 见 [ComfyUI 引擎接入实施规格](plans/2026-11-27-comfyui-integration.md) | 原生协议 + 工作流绑定；关键是任务归属（`engine_config_id`）与产物本地化 |
| 新增文本模型/中转 | 无需改代码 | 「AI 配置」里加 OpenAI 兼容配置，或用 `各大平台中转站配置/*.json` 导入 |
| 调整某个业务用哪个模型 | `ai_model_map` 表（前端「场景模型映射」页） | key 见 `services/modelId.js` 与调用处 |
| 改提示词 | `services/promptI18n.js`（默认）或「设置 → 提示词」（覆盖） | 覆盖优先于默认，且中英文各一套 |
| 新增数据库字段/表 | `backend-node/migrations/NN_*.sql`（递增编号） | 启动自动执行；同时注意导出/导入服务（`dramaExportService` / `dramaImportService`）的 schema 版本 `EXPORT_VERSION` |
| 新增 REST 接口 | `routes/<domain>.js` + 在 `routes/index.js` 注册 + `services/*` 实现 | 用 `response.success/badRequest/...`；长任务走 `taskService` |
| 新增画布能力（自由画布） | `services/freeCanvas/document.js`（节点类型/字段/连线语义）、`commands.js`、`run.js` | 前端同步 `views/StudioCanvas.vue`、`utils/freeCanvasReceipt.js` |
| 新增分镜画布节点 | `frontweb/src/components/dramaCanvas/*` + `composables/useCanvas*.js` | 数据仍走 `/dramas/:id/canvas-layout` 与常规分镜接口 |
| 新增 Agent 工具 | `src/mastra/tools.mjs` + `skills/short-drama/SKILL.md` | 写操作要有作用域校验，删除类需 `requireApproval` |
| 换 UI 主题 | `frontweb/src/styles/theme.css` + `composables/useTheme.js` | 全部颜色走 CSS 变量 |

---

## 13. 约束与注意事项

1. **无 monorepo 工具**：三个子项目各自 `npm install`，版本号手工对齐（发版时 README、docs、`index.html`、三个 `package.json` + lock 一起改）。
2. **ffmpeg 依赖**：合成、尾帧衔接、TTS 音轨、像素归一化需要 ffmpeg/ffprobe；缺失时相关功能报错，但 CRUD 与出图出视频仍可用（`utils/ffmpegPath.js` 会优先找 `tools/ffmpeg/`）。
3. **API Key 存储**：以明文存于 SQLite `ai_service_configs.api_key`，属本地工具取舍；不要在多用户共享环境下部署。
4. **`insecure_tls: true`** 会全局关闭证书校验（`NODE_TLS_REJECT_UNAUTHORIZED=0`），仅建议在自建/中转环境临时使用。
5. **单进程/单库**：SQLite + 进程内定时器承载所有异步任务，不支持多实例水平扩展；Electron 版因此固定单实例并自行选端口。
6. **超大单文件**：`FilmCreate.vue`（约 1.07 万行）、`videoClient.js`（约 5 千行）是主要维护热点，改动时优先抽 composable / 拆函数，避免继续膨胀。
7. **导出/导入版本敏感**：`dramaExportService` 的 `EXPORT_VERSION`（当前 1.4）变化会影响旧工程兼容性，改 schema 时需同步考虑。
8. **前后端能力判断需同步**：新增模型后要同时更新后端 `videoClient`/`imageClient` 的能力表与前端 `modelSelection.js`/`videoOmniSupport.js`，否则 UI 可能给出不支持的选项。
9. **SSE 与长任务超时**：文本长任务依赖流式（静默超时 60s），若接入不支持 `stream: true` 的中转，长分镜生成容易失败——用「场景模型映射」为分镜指定支持流式的模型。
10. **数据目录**：开发态 `backend-node/data/`；Electron 态 `%APPDATA%\localminidrama-desktop\backend\data\`（含 `configs/`、媒体 `storage/`）。

---

## 附：术语表

| 术语 | 含义 |
|------|------|
| Drama / Episode | 短剧项目 / 其中的一集 |
| Storyboard | 分镜（单镜头）：台词、动作、画面描述、图片、视频 |
| 经典模式 vs 全能模式 | 分镜两种生成范式：普通首尾帧参考图流 vs Seedance 等「全能片段」多图参考流 |
| 首帧 / 尾帧 | 分镜的起始帧与结束帧；尾帧可衔接为下一镜首帧（尾帧衔接） |
| `@图片N` | 分镜提示词中引用第 N 张参考图的语法 |
| 素材库（library） | 跨工程复用的角色/场景/道具/媒体素材集合 |
| 自由画布（Studio） | 不受「剧集-分集-分镜」结构约束的节点式创作画布 |
| 模型路由（`ai_model_map`） | 按业务场景把某个环节指向特定 AI 配置与模型 |
