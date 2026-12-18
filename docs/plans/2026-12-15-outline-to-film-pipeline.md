# 故事梗概 → 成片：自动制片流水线设计方案

> 日期：2026-12-15 · 状态：Phase 1 分步实施中（Step 1、Step 2a、Step 2b 已完成；分镜提示词已按“经典一镜一动作 / 全能多拍”分轨，待验证）· 基线：LocalMiniDrama v1.2.15 工作区

## 0. 摘要

现在缺的**不是再写一套生成能力**，而是一层「把已有能力串起来、不依赖浏览器、失败能续跑」的制片编排，以及一层明确的「剪辑规格 + 成片渲染」。

推荐做法：

1. 在 **LocalMiniDrama 后端**新增 `productions` 制片单：从梗概开始，按阶段推进剧本、角色/场景/道具、分镜、分镜图、分镜视频、剪辑、成片。
2. **LLM 只负责创作环节**（扩写剧本、写分镜、润色提示词），循环、重试、并发、断点续跑由确定性代码负责。
3. 复用已有 `storyGenerationService`、`episodeStoryboardService`、`imageService`、`videoService`、`videoMergeService`；把现在写在 Vue 里的一键流水线逻辑下沉到服务端。
4. 剪辑阶段引入 **EDL（剪辑表）+ ffmpeg 渲染器**：按实际片段时长排时间线，生成字幕、人物花字姓名、混音，并输出可复现的成片。
5. 现有「一键全流程」按钮改为创建/查看制片单；DSH / 内置助手只是调用这套 API 的一个入口，不把它作为核心编排器。

默认建议保留「剧本确认、分镜确认」两个可选检查点；跑顺之后可以切到全自动。

## 1. 目标与边界

### 目标

输入：故事梗概 + 少量配置（题材/画风、集数或单集、目标时长、画幅、模型选择、是否人工确认）。

输出：

- 可编辑的剧本、角色/场景/道具、分镜；
- 每个分镜的首尾帧/参考图、视频片段；
- 一条排好序、带对白字幕与人物花字姓名的成片 MP4；
- 旁路产物：SRT/ASS、EDL JSON、渲染日志、工程导出 ZIP。

必须满足：

- **全流程可无人值守**，也可在指定阶段停下等人确认；
- **可恢复**：刷新页面、关闭浏览器、后端重启后能从最近的检查点继续；
- **幂等**：已生成的内容不重复生成；重复点击「开始」不产生重复任务；
- **可返工**：单条分镜可重新出图/出视频，只让受影响的下游失效；
- **可观测**：每个阶段、每条分镜的状态、错误、重试次数、产出文件可见。

### 非目标（v1）

- 多用户、多租户、云端排队；
- 复杂时间线编辑（转场库、多层合成、关键帧动效）；
- 自动配乐（当前版本已下线 BGM 生成，v1 不做）；
- 以 OmniMux Clip / OpenReel 作为核心渲染器。当前 DSH 环境无法连接其独立编辑器，不能作为主路径。

## 2. 当前环境核对（2026-12-15）

- 后端 5679、前端 3013 均在运行，`/health` 返回 200；
- 已配置模型：DeepSeek（文本）、ComfyUI（图像/视频/超分，指向远程 ComfyUI 实例）；**当前没有 TTS 配置**；
- ffmpeg 8.1.1 在 PATH 中，`backend-node/tools/ffmpeg/ffmpeg.exe` 也存在；
- DSH 侧已装 `dsh-ffmpeg`、`dsh-remotion`、`omnimux-clip`、`dsh-better-sidebar`；OpenReel 编辑器在本机 DSH 中仍无法连接（缺 OmniMux Desktop 的 workbench 运行时）。因此成片渲染走后端 ffmpeg，OmniMux 只作为将来可选的二次精修入口；
- DSH 的 `short-drama-*` 技能族提供了剧本/分镜/剪辑的流程规范、审查与「先预览再生成」原则，可以作为**可选的创作旁路**；它的产物是 Markdown，不会自动写入 LocalMiniDrama，需要映射导入。

## 3. 现状盘点：已经有什么

| 环节 | 现有实现 | 现状与缺口 |
|---|---|---|
| 梗概 → 多集剧本 | `backend-node/src/services/storyGenerationService.js`，`POST /api/v1/generation/story`（带 `drama_id` 时异步并入库） | 可用；返回 `episodes[{episode,title,content}]` 并保存到 `episodes`。没有严格的结构化剧本契约，也没有和后续自动流程串起来 |
| 角色/场景/道具提取 | `characterGenerationService`、`backgroundExtractionService`、`propExtractionService` | 可用；必须在生成分镜前完成，否则分镜里没有角色/场景关联（openclaw-skill 已明确警告） |
| 分镜生成 | `episodeStoryboardService`，`POST /api/v1/episodes/:id/storyboards` | 可用；流式、增量落库、续写补全，支持经典/全能两种模式，分镜字段已含 `duration / dialogue / narration / characters / scene_id / image_prompt / video_prompt` |
| 分镜图 / 首尾帧 | `imageService`，单条图片接口 | 单条可用；`POST /api/v1/images/episode/:id/batch` 实际是返回空数组的桩，批量逻辑目前写在前端 |
| 分镜视频 | `videoService` / `videoClient`，单条视频接口 | 单条异步任务可用，有重启续期与厂商任务恢复；`POST /api/v1/videos/episode/:id/batch` 同样是空桩 |
| 配音 | `ttsService`（MiniMax / OpenAI 兼容 / ComfyUI 音频工作流），`POST /api/v1/audio/extract` | 代码支持，但当前没有 TTS 配置；对白/旁白 TTS 目前由前端按钮按条触发 |
| 合成 | `dramaService.finalizeEpisode` → `videoMergeService` + `mergedEpisodePostProcess` | 支持 ffmpeg 拼接、对白 TTS 混入、**解说旁白** TTS + SRT 烧录、水印；没有对白字幕烧录、人物花字姓名、响度归一、转场与 BGM |
| 一键流程 | `frontweb/src/views/FilmCreate.vue::runOneClickPipeline`（约 8546–8991 行） | 浏览器端串联 10 步：提取角色/场景/道具 → 分镜 → 角色/场景/道具图 → 分镜图 → 分镜视频 → 合成；不包含梗概→剧本；页面刷新即断；所谓确认是 20/30 秒倒计时 |
| 内置助手 | `backend-node/src/mastra/`，`/agent/chat` | 工具只覆盖查询、故事、剧本、角色、场景、分镜和部分出图；**没有视频、合成、TTS、导入导出工具**，只有删除走审批（`index.mjs:219`） |
| 对外集成 | `openclaw-skill/` | 自然语言驱动的 API 说明；但文档里的部分接口与实际不符（如 `/generation/story/stream` 在当前路由找不到；批量图/视频接口是空桩） |

### 3.1 三个关键判断

1. **引擎是现成的，编排不是。** 生成任务的异步 task、轮询、重试、断点恢复、模型路由、素材落盘都已有，缺的是服务端制片单这一层。
2. **后端没有真正的批处理。** 现在「一键全流程」是前端循环；要实现无人值守、能在服务端重启后续跑的流程，必须在服务端实现按镜 fan-out、并发限制和逐镜状态。
3. **现有合成的时间基准不对。** `finalizeEpisode` 用 `storyboards.duration`（计划时长）驱动 TTS 对齐和 SRT（`dramaService.js:815-820`），而实际生成片段可能更长/更短；剪辑必须以 **ffprobe 得到的实际时长** 为准。

## 4. 推荐架构

```
入口：创作向导页 / 现有「一键全流程」/ 内置助手 / DSH agent
                      │  REST + 状态查询（SSE 可选）
              ┌───────▼────────────────────────────┐
              │  Production Orchestrator（新增）     │
              │  SQLite 状态机：步骤、审批、检查点     │
              └───────┬─────────────┬──────────────┘
                      │             │
        创作步骤（LLM）│             │生成步骤（复用既有服务）
   story / storyboard │             │角色·场景·道具图 / 分镜图 / 视频 / TTS
                      │             │
              ┌───────▼─────────────▼──────────────┐
              │  现有 LocalMiniDrama 数据与媒体        │
              │  dramas / episodes / storyboards / ... │
              └───────┬────────────────────────────┘
                      │
              ┌───────▼────────────────────────────┐
              │  Edit Plan（EDL）→ ffmpeg Renderer   │
              │  字幕 / 花字姓名 / 混音 / 响度 / QC    │
              └─────────────────────────────────────┘
```

### 4.1 分层职责

**创作层（LLM）**

- 只产出结构化内容：多集剧本、分镜表、提示词、审查意见。
- 统一走现有 `aiClient` 和 `promptI18n`，这样模型路由、SSE、JSON 容错、提示词覆盖继续复用。
- 每个输出有 JSON Schema 校验；校验失败用同一模型修复一次，再失败则把错误暴露给用户，不静默丢内容。

**编排层（确定性代码，新增）**

- 管步骤依赖、审批门、重试、并发、超时、取消、恢复、脏检查。
- 只调用现有 service 函数，不重复写提示词或请求协议。
- 不依赖 HTTP 回环调用自己；与前端一样共享 service。

**生成层（现有）**

- 保持 `imageService` / `videoService` / `ttsService` 原样，所有生成记录仍落 `image_generations` / `video_generations`，便于返工、追溯和导出。

**剪辑层（新增，但复用现有 ffmpeg 工具函数）**

- 把「成片」从「一堆片段拼起来」升级为「由 EDL 驱动的确定性渲染」。
- EDL 可在 UI 查看/编辑，也可由流程自动生成。

## 5. 数据模型

新增两张表（下一迁移从 `30_...` 起），不复制已有业务内容：

```sql
-- 制片单：一次从梗概到成片的运行
CREATE TABLE productions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  drama_id      INTEGER NOT NULL,          -- 创建时自动建剧，或关联已有剧
  title         TEXT,
  premise       TEXT,
  config_json   TEXT,                      -- 画风/集数/时长/画幅/模型/审批门/音频策略
  status        TEXT DEFAULT 'draft',      -- draft|running|waiting_approval|completed|failed|cancelled
  current_step  TEXT,
  created_at    TEXT, updated_at TEXT, deleted_at TEXT
);

CREATE TABLE production_steps (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  production_id  INTEGER NOT NULL,
  episode_id     INTEGER,                  -- 多集时按集记录；v1 可为空
  step_key       TEXT NOT NULL,            -- 见 §5.1
  status         TEXT DEFAULT 'pending',   -- pending|running|waiting_approval|succeeded|failed|stale|skipped|cancelled
  approval       TEXT DEFAULT 'auto',      -- auto|pending|approved|rejected
  attempt        INTEGER DEFAULT 0,
  input_hash     TEXT,                     -- 步骤输入指纹（含上游内容、配置、提示词版本）
  artifact_json  TEXT,                     -- 本步产出摘要：ID/路径/告警
  task_id        TEXT,                     -- 当前正在等待的异步任务
  error_msg      TEXT,
  started_at     TEXT, finished_at TEXT, created_at TEXT, updated_at TEXT
);
```

多集场景下对 `(production_id, COALESCE(episode_id, 0), step_key)` 建唯一索引，作为步骤重复创建的数据库兜底（`episode_id` 为空时用 `COALESCE` 参与唯一性判断）。

逐镜状态不新建表：继续以 `storyboards` 和现有的 `image_generations` / `video_generations` 为事实源。编排器在步骤内 fan-out 到这些 service，并通过扫描最新生成记录判断每镜是否完成。

剪辑表（可放到第二阶段）：`episode_edit_plans(id, episode_id, production_id, revision, plan_json, render_path, status, created_at, updated_at)`。它保存一次成片对应的 EDL 和渲染结果，便于重渲染和对比，不覆盖旧版本。

### 5.1 步骤清单

| step_key | 做什么 | 审批 | 依赖 |
|---|---|---|---|
| `script` | 梗概 → 单/多集剧本（`startStoryGeneration`），保存到 `episodes` | 可选 | — |
| `assets` | 提取角色 / 场景 / 道具（三组，可并行或顺序） | 可选 | `script` |
| `storyboard` | 生成分镜脚本（`episodeStoryboardService`），可含全能润色 | **建议必选** | `assets` |
| `asset_images` | 角色 / 场景 / 道具参考图 | 可选 | `assets` |
| `keyframes` | 分镜首帧/尾帧或全能参考图（经典模式需要；全能模式按配置决定） | 可选 | `storyboard`、`asset_images` |
| `dialogue_audio` | 对白/旁白 TTS（仅当配置了 TTS 且音频策略需要） | 可选 | `storyboard` |
| `clips` | 按镜生成视频（单条 `videoService` 任务，服务端并发控制） | 可选 | `keyframes` 或按模式 |
| `edit_plan` | 生成 EDL：排序、实际时长、字幕、花字、音频 | 否（可编辑） | `clips` 等 |
| `render` | ffmpeg 渲染成片、响度、QC | 可选（最终确认） | `edit_plan` |
| `deliver` | 登记成片、生成清单、可选导出 ZIP | 否 | `render` |

单集 v1 只需要这些步骤；多集时按集展开，或在外层加「系列会审」步骤。

### 5.2 步骤契约

每个步骤一个模块，例如 `backend-node/src/services/production/steps/clips.js`：

```js
module.exports = {
  key: 'clips',
  dependsOn: ['storyboard', 'dialogue_audio'],
  approval: 'optional',
  async inputHash(ctx) { /* hash(上游 artifact + config + prompt 版本) */ },
  async run(ctx) {
    // 内部 fan-out：逐镜调 videoService，等待 task，限并发、重试
    // 返回 artifact，例如 { completed: [...], failed: [...], warnings: [...] }
  },
  validate(ctx, artifact) { /* 确定性校验，返回 ERROR/WARNING */ },
};
```

好处是新增环节只加一个文件，流程推进、恢复、审批、超时都由 runner 统一处理。

## 6. 编排规则

### 6.1 状态机

- 制片单：`draft → running → (waiting_approval) → completed | failed | cancelled`
- 步骤：`pending → running → succeeded`；可选 `waiting_approval → approved/rejected`；输入变化或上游重做后变成 `stale`
- 任何一步失败：记录错误、停止自动推进，保留已完成产物；用户可 `retry` 该步或整单，不需要从梗概重来。
- 重启恢复：启动时扫描 `running` 的制片单与步骤，重新等待其 `task_id` 的异步任务；已失败但上游任务仍在的，按现有 `videoService` 的 `resumePoll` 机制恢复。若任务已不可恢复，将步骤置 `failed`，等待人工重试。
- 并发锁：同一 `production_id` 同时只允许一个 runner；同一集已有进行中的一键流程/制片单时给出明确提示，不叠加提交。

### 6.2 幂等与失效传播

- 步骤的 `input_hash` 包含：上游 artifact 摘要、该步骤相关配置（模型、画幅、时长、分镜数）、提示词版本（或 override 的 hash）。
- 进入步骤前比较 `input_hash`；一致且产物可验证时跳过。
- 审批记录绑定 `input_hash`/revision：用户修改剧本或分镜后，旧审批自动失效，步骤重新变为 `waiting_approval`，不会「用旧批准跑新内容」。
- 返工只把下游标 `stale`，**不自动删除**既有生成记录和文件。是否清理由用户或保留策略决定。
- 重复点击开始、重放请求：由步骤唯一索引、`run()` 的幂等检查和正在运行任务去重共同保证无重复提交；并发控制锁避免两个 runner 同时推进同一制片单。

### 6.3 审批与花费保护

- 审批是可配置的：`auto` / `review`。推荐「标准模式」在 `script`、`storyboard` 后各停一次；「全自动模式」全部 auto，但规则仍保留。
- 在任何批量进入付费/耗时生成前，返回**将要生成的清单**：镜数、首帧/尾帧数、每镜目标模型/时长、预计并发数；前端显示后再确认（或由 `auto` 跳过）。
- 上限护栏：单镜最大尝试次数、单制片单最大视频任务数、失败镜头阈值。超过阈值停止并标 `waiting_approval` 或 `failed`，不静默继续烧额度。
- 当前环境使用本地/远程 ComfyUI，费用主要体现在 GPU 时间和队列；仍按任务数量与时长做预算护栏，未来接入按次计费供应商时沿用同一机制。

### 6.4 并发与重试

- 并发限制放在服务端，可按 provider 配置；对同一 ComfyUI 实例遵循其队列承受能力。
- 重试只针对可重试错误（限流、超时、下载失败）；鉴权失败、参数错误直接失败并给出可读提示。
- 沿用现有生成记录里的 `provider_task_id` 恢复能力，避免重试=重新提交上游任务造成重复扣费。

## 7. 各环节的设计要点

### 7.1 剧本

- `story` 步骤内部先调用 `generateStory`（可给 1 集或多集）。多集时每集一条 `episode`，`production_steps.episode_id` 展开。
- 对模型输出做结构化校验：集数、标题、非空正文；不满足时让 JSON 修复或重试一次。
- 剧本需要可被分镜消费：现有分镜提示词从 `episodes.script_content` 读取；保持这个输入不变，避免旁路格式不兼容。
- 「剧本确认」页直接复用现有剧集文本编辑能力，保存后输入 hash 变化，下游自动失效。
- 如果将来接入 DSH 的 `short-drama-write` 产物，只需增加一个导入映射器写入 `episodes.script_content`，不必改变后续流程。

### 7.2 资产与视觉一致性

- 先提取角色/场景/道具文本，再生成分镜；角色和场景的图片作为分镜图/视频的参考图。
- 角色图沿用角色 library 与 identity anchors；场景图沿用现有多视图/单图参数。
- 参考图失败不应阻塞文本分镜；但缺参考图时，下游生成要显式提示（哪些镜缺角色/场景参考），而不是悄悄降级。
- 资产审批门可配置在参考图完成之后，避免一次生成全部角色图后来才发现设定不对。

### 7.3 分镜

- 直接复用 `episodeStoryboardService` 的经典/全能模式，不重写提示词。
- 生成参数（目标镜数、单镜时长、是否生成解说旁白、是否全能）放入 `config_json`，并作为 hash 的一部分。
- 生成完成后运行确定性校验：
  - 分镜数 > 0；镜号连续；每条有时长且在处理器的模型时长范围内；
  - 角色/场景/道具引用均存在；
  - 所有台词能在本镜时长内合理说完（用项目的语速配置估算，超长给 warning）；
  - 计划总时长与目标时长的偏差；
  - 每镜有可用的图片/视频提示词。
- 校验结果作为「分镜确认」页的提示，不替代人的判断。

### 7.4 首尾帧 / 分镜图

- 把现在 Vue 里的「这一镜到底要不要生图、用首帧还是首尾帧、怎么组装参考图」抽成**服务端模块**，前后端共用一套规则。这是把一键流程搬进服务端时最容易遗漏的部分。
- 经典模式：按现有规则生成首帧（需要时加尾帧）；全能模式：按现有规则的参考图槽位，不强制分镜图。
- 图片生成沿用 `imageService` 的单条路径；服务端按镜 fan-out，并在步骤结果里逐镜记录成功/失败/跳过原因。
- 可选的降本策略：先生成低分辨率草图/故事板拼图供审阅，确认后再出正式图（先不做，留作扩展）。

### 7.5 分镜视频

- 源镜头来自步骤 7.3；按镜调用 `videoService`，记录每一镜的最新生成结果，失败给出可读原因。
- 视频生成参数（模型、分辨率、时长、画幅、是否首尾帧、是否多图参考）按项目和镜头类型决定，不把所有镜强行套一个参数。
- 对生成的视频做轻量 QC：ffprobe 有视频流、分辨率/画幅正确、时长 > 0、有音频轨则记录；不通过的可自动重试一次。
- 部分失败策略：默认「主镜头必须全部成功才进入成片」，但允许用户选择忽略失败镜头先生成一版预览。无论如何，EDL 里显式记录缺了哪些镜，不静默跳过。
- 现有单条接口已足够；`videos/episode/:id/batch` 若要保留，应实现为真正的服务端批处理或删除，避免误导外部调用方。

### 7.6 剪辑：EDL

EDL 是成片的唯一输入。建议结构（放在 `episode_edit_plans.plan_json`）：

```json
{
  "version": 1,
  "canvas": { "width": 1280, "height": 720, "fps": 24 },
  "audioPolicy": "native",           // native | tts | native+tts | narration
  "loudness": { "targetLufs": -14, "truePeakDbtp": -1.5 },
  "shots": [
    {
      "storyboardId": 101,
      "generationId": 55,
      "source": "relative/to/storage.mp4",
      "sourceDurationSec": 5.04,
      "inSec": 0,
      "outSec": 5.04,
      "timelineStartSec": 0
    }
  ],
  "subtitles": [
    { "type": "dialogue", "text": "你……要杀我？", "startSec": 11.95, "endSec": 13.95 }
  ],
  "titles": [
    { "text": "阴丽华", "startSec": 0.4, "endSec": 3.0, "x": 0.18, "y": 0.21 }
  ]
}
```

要点：

- **时间线用实际片段时长计算**：对每个选中视频 ffprobe，得到 `sourceDurationSec`；如果 EDL 没指定剪辑入出点，就用完整片段。这修正了当前用分镜计划时长对齐音轨/字幕的问题。
- 片段可以显式设 `inSec/outSec` 做裁切；后续做「单镜重拍/替换」只需换 `generationId`。
- 输出画布统一为项目规格；分辨率/帧率不一致的片段在渲染前统一缩放/补边/重采样，避免 concat 流拷贝失败或成片忽宽忽高。
- EDL 是版本化的：重新生成成片产生新 revision，不覆盖旧文件；前端展示当前版本与历史。

### 7.7 字幕与人物花字姓名

- **对白字幕**由 `storyboards.dialogue` 生成，按 EDL 中该镜的实际开始时间与时长放置；`narration` 作为可选旁白字幕，避免与对白重复烧录。
- 长句按标点拆成 1–2 行/多条 cue；每条 cue 在镜头时长内留出起止余量。若同一镜头内有多段对白，先用现有 TTS/脚本结构扩展出分段文本，不要按字数硬切。
- 用 **ASS** 而不是只能纯文本的 SRT 生成器：字体、字号、描边、颜色、阴影、位置、`\fad`/`\t` 动画都能离线实现，之前的「凤鸣新野」字幕/花字验证也走通了这条路。
- 人物花字姓名：从分镜的 `characters` 字段按镜头顺序找每个角色的**首次出场**，每人只出现一次；左右位置交替或由配置指定。只对主要角色启用，避免每个龙套都弹名字。
- 字幕/花字的时间点都在 EDL 里，渲染器只负责按表出图；改字幕不需要重新生成视频。
- 如果最终方案需要更复杂的排版（逐字高亮、遮罩、路径动画），再把个别段落交给 Remotion；**不能**把 Remotion 变成整条流程的依赖。

### 7.8 音频

- 先定一条明确策略，避免「原视频自带对白」和「TTS 对白」重叠：
  - `native`：保留片段原声，不加 TTS（适合视频模型本身能出声的镜头）；
  - `tts`：TTS 替换对白，渲染时静音/压低原声；
  - `native+tts`：原声垫底 + TTS 主对白（需要分轨可分时）；
  - `narration`：旁白模式（TTS 旁白 + SRT/ASS）。
- 当前没有 TTS 配置，所以在配置 TTS 之前，v1 成片走 `native` 或旁白仅出字幕；需要 TTS 时先在 AI 配置里加一个 TTS 服务（支持 MiniMax / OpenAI 兼容 / ComfyUI 音频工作流）。
- TTS 对白需要按镜时长适配：超出时优先在不超过约 1.2× 的语速内加速，超过就截断/提示重新生成或延长镜头；不足时补静音。把速度上限和失败提示做在服务端，避免成片里出现被拉快到听不清的语音。
- 旁白/对白混音后再与视频合并；最后统一做 **loudnorm**（目标如 -14 LUFS，真峰值 -1.5 dBTP），需要 ffmpeg 的两个响度测量步骤，写进渲染器而不是散落在业务代码里。
- 音乐：v1 不自动生成。若用户提供 BGM 文件，可在 EDL 中加入一条音乐轨并做 ducking（后续阶段）。

### 7.9 渲染与 QC

渲染步骤（`services/production/renderer.js`）：

1. 解析 EDL，逐镜规范化成相同草稿规格的中间片（统一分辨率、fps、音轨；缺音轨补静音）；
2. 按 EDL 顺序 concat；
3. 从 EDL 生成 ASS/音频混音输入；
4. 单次或分步 ffmpeg 输出（烧录字幕/花字、混音、loudnorm、faststart）；
5. 将结果写入带 revision 的文件名并通过 `ffmpeg -i`/ffprobe 回读验证；
6. 更新 `episodes.video_url`（指向最新成片）并写入 `episode_edit_plans.render_path`。

QC 至少包括：

- 文件存在、能 ffprobe、有视频流；
- 时长与 EDL 计划时长偏差在 ±0.2s；
- 分辨率/帧率/画幅等于项目设置；
- 有音频流（除非整个项目声明无需音频）；
- 每条成功镜头的视频都被排进 EDL，无缺失（除非用户明确选择忽略）。

这些检查失败时，成片可以产出但步骤状态标 `failed`，错误列在制片单里，不让「生成了文件」冒充「流程成功」。

## 8. API 设计

沿用现有 `{ success, data }` 包装与 async task 体系：

```
POST   /api/v1/productions
       body: { title, premise, config: { genre, style, episode_count, target_duration_sec,
               aspect_ratio, models, gates, audio_policy } }
       → { production_id, drama_id, task_id }           // 建档并启动

GET    /api/v1/productions?drama_id=...                // 列表
GET    /api/v1/productions/:id                         // 制片单 + 步骤 + 产物摘要
POST   /api/v1/productions/:id/run                     // 启动/继续（幂等）
POST   /api/v1/productions/:id/steps/:stepKey/approve  // { expectedInputHash, comment }
POST   /api/v1/productions/:id/steps/:stepKey/reject   // { expectedInputHash, comment }
POST   /api/v1/productions/:id/steps/:stepKey/retry    // 只重试该步
POST   /api/v1/productions/:id/cancel
GET    /api/v1/productions/:id/events                  // SSE（可选；首版可轮询 GET /:id）
```

- 返回里直接带每一步可读的 `status/error/artifact`，前端不需要自己推导流程状态。
- 审批、重试用 `expectedInputHash` 做乐观锁：内容已被改过则返回 409，强制用户先看新内容。
- `deliver` 输出的成片可复用 `GET /api/v1/episodes/:id/download`；同时放在制片单产物里。
- 现有 `/generation/story`、`/episodes/:id/storyboards` 等接口保持兼容，供手工作坊使用，不被新流程替换。

## 9. 前端与助手入口

### 9.1 创作向导页

新增一个屏幕，而不是继续把逻辑塞进 `FilmCreate.vue`：

- 新页 `/production/new` 或剧集页的「从梗概制作」入口；
- 输入：梗概、题材/画风、单集或多集、目标时长、画幅、模型、审批模式；
- 主体：按阶段的时间线/卡片（剧本、资产、分镜、分镜图、视频、剪辑、成片），每张卡片显示状态、数量、错误、重试/继续按钮；
- 阶段产物复用现有编辑组件（剧本文本、角色/场景列表、分镜表），不重写编辑器；
- 审批以按钮 + 备注完成，不再用倒计时；
- 成片页显示 MP4 预览、字幕/花字是否开启、所用 EDL 摘要与下载链接。

### 9.2 现有「一键全流程」

- 保持按钮位置，改为创建或继续一条制片单，前端通过状态接口渲染进度。
- 将 `runOneClickPipeline` 中「哪些资产缺图、哪些分镜缺视频、首尾帧如何选择」的判断下沉到服务端，避免前后端两套逻辑。
- 旧的逐镜手动操作全部保留；新流程只是多了一个自动推进器。

### 9.3 内置助手 / DSH

- 给内置 Mastra 助手加几个工具：`start_production`、`get_production`、`approve_production_step`、`retake_shot`。**工具调用仍只发起/查询，不直接在 LLM 里循环生成几十条视频。**
- 更新 `openclaw-skill` 文档，使其与实际接口一致，并增加制片单章节。
- DSH 侧可增加一个轻量的 HTTP 调用脚本或技能，用自然语言启动制片单；也可让 DSH 的 `short-drama-review` 在剧本/分镜/成片阶段做独立审阅，再把意见写回制片单备注。此为可选增强，不阻塞服务端流水线。
- 不要把 OmniMux Clip 作为交付前置条件：在其运行时可用时，可以增加「把 EDL + 片段导入 OpenReel 精修」的出口；不可用时后端渲染照常完成。

## 10. 建议实施顺序

### Phase 0：先跑通手工链路（不改架构）

- 用现有 UI 在一个新的小项目上手动走一遍「梗概 → 剧本 → 角色/场景 → 分镜 → 图 → 视频 → 合成」。
- 记录每步实际耗时、失败点、模型时长/音频输出、分镜计划时长与实际片段时长的偏差。
- 目的：确认当前 ComfyUI 模型组合在真实素材上的表现，再决定默认参数。

### Phase 1：服务端制片单 MVP

- 迁移 30：`productions`、`production_steps`；
- `services/production/`：runner、步骤注册、`script`、`assets`、`storyboard`、`asset_images`、`keyframes`、`clips`、`render`（先用现有 concat/旁白字幕能力）；
- REST 路由 + 最小向导页 + 两个审批门（script/storyboard）；
- 恢复、去重、客户端并发 fan-out、状态查询；
- 把一键流程按钮切到制片单，保留旧手动流程。

验收：在一个新项目上点一次开始，关闭浏览器、重启后端后仍能继续；能看到每个镜头成功/失败；最终得到一集 MP4。

### Phase 2：真正的剪辑层

- EDL 表与服务端生成；按实际时长建立时间线；
- ASS 字幕与人物花字姓名、对白字幕烧录、响度归一；
- 单镜替换/重拍与失效传播；
- 渲染 QC 与失败报告。

验收：成片字幕、对白、花字均落在正确时间；替换一镜视频后只重渲染，不重新生成其他镜头。

### Phase 3：体验与扩展

- 多集队列、系列级确认；
- TTS 配置与 `native / tts / native+tts / narration` 策略完整化；
- 助手工具 + DSH 技能接入、可选审阅阶段；
- 动画预演（分镜图 + 时长 + 临时音频，先审节奏再生成视频）；
- 可选转场/音乐（用户提供素材）、OpenReel 精修出口、Remotion 花字模板。

## 11. 测试计划

- 单元测试（Node test runner）：
  - 步骤图推进、依赖等待、审批与拒绝；
  - `input_hash` 变化使审批/下游失效；
  - 重试上限、取消、重启恢复（构造 `running` 状态 + 假 task）；
  - EDL 时间线计算（特别是实际片段时长 ≠ 分镜计划时长）。
- 集成测试：用假 provider（返回固定图片/视频/文本）跑一遍完整流程，验证数据库记录、任务 fan-out、拼接和 SRT/ASS 时间。
- 渲染测试：用本地生成的 2–3 段不同分辨率/帧率/是否有音轨的小片段，验证统一规格、字幕烧录、响度与 QC 报告；不依赖外部模型。
- 手工冒烟：本地 ComfyUI 上完整做一集 3–5 个镜头的小样本，记录耗时和模型输出；只在显式确认后消耗 GPU。
- 回归：原有手动分镜/出图/视频/合成流程和现有测试保持通过。

## 12. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| AI 扩写/分镜质量不稳定 | 整集可用性下降 | 结构化校验、剧本/分镜审批门、单镜重生成、可选审阅阶段 |
| 模型时长与分镜计划时长不一致 | 对白/字幕错位 | EDL 使用 ffprobe 实际时长；字幕在镜头内留余量；QC 校验总时长 |
| 原声与 TTS 重复/风格不统一 | 成片听感差 | 显式音频策略；默认原声；加 TTS 前检查片段是否已有对白 |
| 无 TTS 配置 | 旁白/对白配音路径不可用 | 先走字幕与原声；按需配置 TTS 后再启用音频策略 |
| provider 限流、超时、下载失败 | 流水线中断或重复扣费 | 复用已有 provider_task_id 恢复；服务端重试 + 并发上限；不盲目重提任务 |
| 服务重启/浏览器关闭 | 流程丢失 | 服务端状态持久化、启动恢复；不依赖前端内存 |
| 本机 DSH 无 OmniMux 运行时 | 无法用 OpenReel 导出 | 核心渲染走后端 ffmpeg；OmniMux 仅作将来可选精修 |
| 自动模式烧掉大量额度/时间 | 成本不可控 | 批量生成前预览清单、任务数/尝试数上限、审批门 |
| 返工误删素材 | 数据损失 | 失效只标记、不自动删；成片版本化输出；替换只影响下游 |

## 13. 需要确认的选择

1. **落点**：按产品功能做进 LocalMiniDrama（推荐，可复用且可长期维护），还是先做一条 DSH 侧的个人快捷流程（更快验证、但状态与恢复能力弱）？
2. **集数范围**：v1 先单集，还是一次排多集？
3. **自动化程度**：全自动，还是保留剧本/分镜两个确认点？建议先保留两点，跑稳后切全自动。
4. **音频策略**：接受当前「原声 + 字幕」为主，还是先配置 TTS 做对白/旁白？
5. **剪辑深度**：先做拼接 + 对白字幕 + 人物花字姓名 + 响度，还是需要转场/音乐？

确认后，建议直接从 Phase 1 的 `productions / production_steps` + 服务端 runner 开始，先不碰现有手动流程。

## 14. 实施记录

### Step 1：服务端制片单基础 + 梗概 → 剧本（2026-12-15）

已完成，等待验证后再进入 Step 2（资产提取 + 分镜）。

已落地：

- 迁移 `backend-node/migrations/30_productions.sql`：`productions`、`production_steps`（含 `(production_id, COALESCE(episode_id, 0), step_key)` 唯一索引）。
- 服务端编排：`backend-node/src/services/production/`（runner、store、gates、waitForTask、registry、steps/script）与 `productionService.js`。
  - 步骤顺序由 registry 定义，按 `input_hash` 跳过未变化步骤，输入变化时失效重跑。
  - 审批绑定 `input_hash`；`config.gates` 可按步骤设 `review` / `auto`。`script` 默认 `review`。
  - 重启恢复：`taskService.failOrphanedAsyncTasksOnStartup` 之后自动把 `running` 的制片单续跑，中断步骤回到 `pending`。
  - 台词/旁白等后续步骤尚未接入；当前只有 `script` 步骤；v1 只允许 `episode_count = 1`。
- REST 路由（`backend-node/src/routes/productions.js`，已挂载到 `/api/v1`）：
  - `POST /productions`：`{ title?, premise, config? }`，默认自动启动。
  - `GET /productions`、`GET /productions/:id`、`POST /productions/:id/run`。
  - `POST /productions/:id/steps/:stepKey/approve` / `reject`，可带 `expectedInputHash`、`comment`。
- 剧本步骤复用 `storyGenerationService.startStoryGeneration`，等待 `async_tasks` 完成后汇总 `episodes`，并把模型偶发的 `U+FFFD` 替换字符从已保存剧本中清除。
- 前端入口尚未接入（计划在 Step 6 做最小向导页）；现有「一键全流程」暂未改动。

自动化验证：

- 新增 `productionService.test.js`、`productionScriptStep.test.js`、`productionRoutes.test.js`，共 17 个测试全部通过；
- 全量后端测试中另有 4 个与本步无关的既有/环境失败（临时目录权限、旧测试库缺列、网络回退），未改动的相关代码路径不涉及本步新增文件。

接口实测：

- `POST /api/v1/productions` 创建梗概并自动启动；
- 约 6 秒后 `status = waiting_approval`，剧本入库；
- 带 `expectedInputHash` 调 approve（或 reject）后，制片单继续或停在等待态；
- 验证样本：`production_id = 1`、`drama_id = 4`（《自动流水线验证·雪夜来信》），审批后状态 `completed`。

## 15. 剧本扩写质量审查（2026-12-15，供 Step 2 参考）

以当前库中最新一版 `drama_id=4 / episode_id=8` 的剧本《破庙死讯》（990 字、4 场、对白 196 字、动作 534 字）为准，使用当前人物/场景/道具提取提示词做了一次**不落库**的 dry-run。结论：格式基本合规、可读，但直接进入资产提取和分镜会带入几类确定性问题。

| dry-run | 实际结果 | 问题 |
|---|---|---|
| 人物提取 | 沈砚、赵屠、老和尚（3 人） | 场 1 有台词、场 3 人物行出现的「伙计」没有被提取；人物提取提示词明确要求「有名字的角色」，而剧本用「伙计」「两个伙计」这种泛称 |
| 场景提取 | 破庙、破庙供桌后、破庙庙门、破庙地窖口（4 个） | 4 个场头都是同一「破庙」的机位/局部，不是可复用地点资产；场 4 实际主要发生在「地窖内」，场头却写成「地窖口」 |
| 道具提取 | 朱砂密信、铁烛台、半块玉牌、麻绳（4 个） | 麻绳被判为「关键证物」属于过度提取；「半块玉牌」没有表达「两块一对」；「信」的名称由模型自定，跨集容易重复建资产 |

其他发现：

- 剧本没有给人物任何外形/服装锚点，人物提取会自行脑补（例如赵屠的「左颊旧刀疤」）；这些脑补一旦入库就会成为「共通资产」的事实。
- `人物：` 行与实际出场不一致：场 1 的伙计出现在动作和台词中但人物行没有；场 2 的赵屠在门外可见但人物行没有；场 3 末尾老和尚已经出现但人物行没有。动作行大量用「他」，多人同场时指代不够明确。
- 分镜提示词直接接收完整 `script_content`，末尾的 `钩子类型：身份` 也会原样进入；当前代码没有剥离。分镜的 `characters` 只能用已提取角色 ID，缺少「伙计」时会出现「有台词/有动作但没有角色引用」的镜头。
- 时长不稳定：同一梗概上一版约 1425 字，这一版 990 字；按分镜提示词自己的估算口径（对白约 4.5 字/秒、动作约 12 字/秒）约 84–102 秒，贴近 90–120 秒的下限，脚本步骤目前没有时长估算校验。
- 当前扩写提示词是「红果竖屏爽剧」四拍模板，本集更偏悬疑调查，没有出现模板要求的「技能可视化/反制」爽点。如果后续要覆盖悬疑等题材，四拍和爽点规则需要按题材参数化。
- **流程一致性**：15:36 剧集被重新生成成 990 字的新版，但 `production_id=1` 的步骤 artifact 仍是上一版摘要，状态仍为 `completed / approved`。当前审批只绑定输入 `input_hash`，没有绑定实际剧本内容；Step 2 若直接读最新 `episodes.script_content` 进行资产/分镜，会绕过已批准版本。需要在 Step 2 前补 `output_hash`/内容漂移检测。
- **接入注意**：`characterGenerationService` 在未传 `outline` 时使用 `dramas` 的标题/简介/类型，不是当前集剧本；前端一键流程通过显式传 `outline = scriptContent` 规避了这一点，制片单的 `assets` 步骤也必须显式传入当前剧本。

建议在 Step 2 前/中处理：

1. 扩写提示词：场头只写可复用地点，不写机位/局部；同一地点换机位不拆场，实际进入新空间才另起场头；有台词或有戏剧功能的角色必须有稳定姓名/代号；`人物：` 行必须覆盖本场实际出场的全部有名角色；动作行写明动作主体；关键道具全篇同名。
2. 资产步骤：提取后做「台词说话人 → 角色」「场头 → 场景」的映射校验；场景资产按可复用地点合并去重；增加资产审批门（至少先审人物/场景列表），再进入图片/视频生成。
3. 流程：审批绑定实际剧本内容 hash；外部重新生成或编辑让审批失效；步骤 artifact 摘要与最新内容保持同步。
4. Step 2 的 `assets` 步骤必须把当前 `script_content` 作为人物/场景/道具提取的输入（尤其人物提取的 `outline`），并确保三类资产先于分镜生成。

## 16. 实施记录：Step 2a（扩写提示词 + 漂移检测 + 资产提取校验）

2026-12-15 完成，等待验证；分镜阶段（Step 2b）尚未接入。

### 16.1 扩写提示词

中文与英文的 `story_expansion` 提示词都新增了资产/分镜边界规则：

- 场景头只写可复用地点（如「破庙正殿」「破庙地窖」），不写机位、方位或局部；同地点换机位不另起场；每集尽量不超过 3 个可复用地点。
- 有台词、推动剧情或反复出现的角色必须有稳定姓名/代号；无名群演不得有台词或成为动作主体；`人物：` 行覆盖本场全部实际出场的有名角色；多人同场的动作行必须写明动作主体。
- 关键道具使用统一名称；信件/告示等关键信息必须由角色读出来或用台词确认，不依赖画面中的长段文字。

### 16.2 内容漂移检测

- `production_steps` 新增 `output_hash`（迁移 `31_production_output_hash.sql`）。
- 步骤可定义同步的 `getOutputHash(ctx)` / `buildArtifact(ctx)`；runner 在步骤成功后写入产出指纹，并在每次推进前检测变化。
- 审批后若剧本被外部编辑或重新生成：runner 会把审批重置为 `pending`，刷新 artifact，停在等待确认；需重新 approve 才能继续。审批时会把审批绑定到当前输出内容；审批前的编辑会被接受并刷新摘要。
- `GET /productions/:id` 新增 `has_drift`，步骤新增 `output_hash`、`output_drift`、`approval_stale`、`awaiting_approval`。`production_id=1` 因为先审批后又被重新生成，现在会显示 `has_drift=true`，需要重新确认。
- 剧本步骤的 artifact 现在包含 `estimated_duration_sec`、`hook_type`、`warnings`。确定性校验包括：场次人物行漏列说话人、缺少钩子类型、按 4.5 字/秒对白 + 12 字/秒动作估算时长超出 90–120 秒。

### 16.3 资产提取步骤

- registry 顺序：`script` → `assets`；`assets` 依赖 `script`，默认 gate 为 `review`。
- `assets` 步骤顺序调用现有角色/场景/道具提取服务；人物提取显式传入当前 `script_content` 作为 `outline`；三类任务各自等待完成。
- 提取后校验并写入 artifact（作为软告警，由资产审批门处理）：
  - 台词说话人/人物行中的名字是否都提取为角色；
  - 场头地点是否都能映射到场景；
  - 场景地点是否存在前缀包含关系（提示可能应合并为同一可复用场景）。
- artifact 同时包含角色/场景/道具摘要及三类任务 ID。

### 16.4 验证

- 用新提示词做了一次不落库试生成：`破庙死信`，1373 字；场头收敛为`破庙正殿`/`破庙柴房`两个可复用地点（4 场复用）；人物只有沈砚、赵屠，人物行与说话人一致；试提取得到 2 个角色、2 个场景、6 个道具，资产校验无告警；按新时长估算为 129.2 秒，触发 90–120 秒上限告警（说明资产适配已改善，但篇幅仍可能超目标，留待审批判断）。
- 相关新增/修改测试 30 项全部通过；全量后端测试仍有 4 项与本轮无关的既有/环境失败（agent 审批测试临时目录权限、agent-tools 旧测试库缺列、尾帧临时文件权限、图片回退测试网络返回 HTML）。

## 17. 实施记录：Step 2b（分镜阶段）

2026-12-15 完成，等待验证；分镜图/首尾帧（Step 3）尚未接入。

### 17.1 步骤与配置

- registry 顺序为 `script` → `assets` → `storyboard`；`storyboard` 依赖 `assets`，默认 `gate = review`。
- 分镜步骤复用 `episodeStoryboardService.generateStoryboard`（通过 `dramaService.generateStoryboard`），发起异步任务、等待 `async_tasks` 完成，再读取当前分镜并校验。任务返回 0 条分镜时步骤失败；截断/连接中断但已保存部分分镜时步骤成功，并在 artifact 中给出 `STORYBOARD_GENERATION_TRUNCATED` 告警。
- 生成前做资产前置校验：必须有至少 1 个角色和 1 个场景，否则直接失败，不消耗分镜生成。
- `config.storyboard` 支持以下生成参数（均为可选）：

```json
{
  "target_duration_sec": 90,
  "storyboard": {
    "count": 18,
    "video_duration": 90,
    "include_narration": false,
    "universal_omni": false,
    "model": "可选文本模型"
  }
}
```

- `video_duration` 未给时使用 `target_duration_sec`；`model` 未给时回退 `config.models.storyboard`，再回退系统默认文本模型。
- 分镜 `input_hash` 包含：剧本指纹、当前资产指纹、上述生成参数。因此剧本、资产设定或生成参数变化都会触发分镜重跑。
- `assets` 步骤补上了 `output_hash` 与可刷新 artifact：审批后手工修改角色/场景/道具设定，资产步骤会显示 `output_drift/approval_stale`，流转到该步骤时停在等待重新确认，不会带着旧资产审批进入分镜。
- 分镜 `output_hash` 只覆盖会影响审批的创作字段（镜号、时长、台词/动作、场景与角色/道具引用、提示词、全能文案等），不包含视频 URL、封面、状态等生成结果字段；审批后手工改分镜内容会导致下游无法继续，必须重新确认。

### 17.2 分镜确定性校验

步骤 artifact 中的 `warnings` 目前覆盖：

- `STORYBOARD_EMPTY`：没有任何分镜；
- `STORYBOARD_NUMBER_INVALID` / `STORYBOARD_NUMBER_DUPLICATE` / `STORYBOARD_NUMBER_GAP`：镜号非法、重复或不连续；
- `STORYBOARD_DURATION_INVALID` / `STORYBOARD_DURATION_OUT_OF_RANGE`：缺少时长，或不在当前服务支持的 4–15 秒范围；
- `STORYBOARD_DIALOGUE_TOO_LONG`：对白 + 旁白按 4.5 字/秒估算超过本镜时长 0.5 秒以上；
- `STORYBOARD_TOTAL_DURATION_DEVIATION`：计划总时长与目标时长偏差超过 `max(10 秒, 目标 × 20%)`；
- `STORYBOARD_CHARACTER_REF_INVALID` / `STORYBOARD_SCENE_REF_INVALID` / `STORYBOARD_PROP_REF_INVALID`：引用了不存在的资产；
- `STORYBOARD_DIALOGUE_SPEAKER_NOT_EXTRACTED` / `STORYBOARD_SPEAKER_NOT_IN_SHOT`：说话人不是已提取角色，或不在此镜角色引用中；
- `STORYBOARD_SCENE_NOT_LINKED` / `STORYBOARD_SCENE_NOT_EXTRACTED` / `STORYBOARD_SCENE_MISSING`：场景未绑定、无法匹配已提取场景或缺失；
- `STORYBOARD_IMAGE_PROMPT_MISSING` / `STORYBOARD_VIDEO_PROMPT_MISSING` / `STORYBOARD_UNIVERSAL_TEXT_MISSING`：提示词或全能文案缺失；
- `STORYBOARD_CONTENT_EMPTY`：动作、对白、旁白都为空。

这些校验只产出告警供审批判断，不会自动改分镜或删除数据。

### 17.3 审批与验证

- 分镜 artifact 包含：集信息、分镜/角色/场景/道具数量、目标总时长、计划总时长及偏差、生成参数、每条分镜的摘要（角色/道具名称、台词、动作、场景、时长、提示词预览）和告警列表。完整数据仍以 `storyboards` 表及现有分镜接口为准。
- 分镜步骤默认停在 `waiting_approval`；调用 `POST /api/v1/productions/:id/steps/storyboard/approve` 后（后续尚无步骤）制片单变为 `completed`。修改分镜后重新运行/审批会按内容指纹要求重新确认。
- 新增测试：`productionStoryboardValidation.test.js`、`productionStoryboardStep.test.js`；扩展 `productionService.test.js` 与 `productionAssetsStep.test.js`。相关 8 个测试文件共 42 项全部通过。
- 全量后端测试：531 项，524 通过、4 项失败（与上一轮相同的既有/环境问题：agent 审批临时目录 EPERM、agent-tools 旧测试库缺 `universal_segment_text` 列、尾帧临时文件权限、图片回退测试返回 HTML）、3 项跳过。本轮没有新增失败。
- 真实接口验证（`production_id=2`，`drama_id=5`，`episode_id=9`，`script/assets` 使用 auto 门、`storyboard` 使用 review 门）：
  - 剧本《破庙血信》1164 字，估算 107.3 秒，剧本校验无告警；
  - 资产 2 个角色（沈砚、赵屠）、1 个场景（破庙正殿）、6 个道具，资产校验无告警；
  - 分镜 20 条、计划总时长 81 秒（目标 90 秒，偏差在允许范围内），无资产引用/镜号/时长范围/提示词告警；仅 3 条 `STORYBOARD_DIALOGUE_TOO_LONG`（第 9、14、18 镜，约 5.1/6.4/5.8 秒压在 4 秒镜头里）；
  - 制片单停在 `waiting_approval / storyboard`，未替用户批准。
- `production_id=1` 仍是 Step 2a 留下的漂移样本，`has_drift=true`，未自动批准；其 `assets`/`storyboard` 步骤行会在下次运行或重新审批时补齐。

## 18. 修订：分镜分轨（经典 / 全能）+ 镜头语言 + 生成链路修正

2026-12-15，按用户选择改为 **C（两种模式分开）**，等待验证。

### 18.1 经典模式与全能模式分开

- **经典模式（`universal_omni=false`，默认）**：一镜一动作节拍、一条主运镜，禁止内部切镜或多个独立动作。无对白动作镜遵守节奏上限（默认 5 秒）；含对白镜按 4.5 字/秒保证台词读完，可延长到 15 秒。每个镜头都必须是一个完整的电影镜头设计。
- **全能模式（`universal_omni=true`）**：每个分镜可包含 1–8 个 beat，按原有的多子分镜段落格式输出 `creation_mode="universal"` 和 `universal_segment_text`；每个 beat 只做一个动作和一条主运镜。不再套用经典模式的“一镜一动作”和单镜 5 秒上限，节奏拆分也不会自动拆全能分镜。
- `getStoryboardSystemPrompt` / `getStoryboardUserPromptSuffix` 增加 `universalOmni` 模式参数；服务在组装提示词之前确定模式，再分别生成提示词。
- 删除原先“用户指定分镜数量优先、可以合并动作”的硬覆盖。分镜数量改为 **±20% 软目标**，总时长 ±10%，与生成提示词及校验口径一致；不得为了凑数合并独立动作或删减对白。

### 18.2 镜头语言与人物情绪

- 中英文分镜提示词都新增并要求：每一镜必须用景别、机位角度、运镜、构图、前后景、光线、色彩和声音交代当下空间；环境、光线、陈设和声音氛围要具体；人物情绪必须通过表情、眼神、姿态、呼吸和手部表演体现，不能只写“谁做了什么”。
- `layout_description` 恢复全链路：从 AI 分镜对象提取，写入 SQLite（含流式增量保存），从分镜列表/单条查询返回，进入步骤 artifact 和 `output_hash`。此前模型会返回布局合同，但服务层丢弃、数据库全为 `null`。
- `emotion`、`emotion_intensity` 同样持久化并展示；此前只参与服务端拼提示词，不落库。

### 18.3 生成链路与校验修正

- 分镜提示词前剥离 `钩子类型：` 元信息行，不改数据库中原始剧本。
- 全局 `storyboard_pace` / `storyboard_max_shot_seconds` 在组装提示词前注入，修复设置页改节奏后提示词不生效、后处理却生效的问题。
- 任务结果里的 `total_duration` / `batch_total_duration` 改为按真正落库的分镜重算；此前模型原始时长为 72 秒，保存夹取后数据库为 81 秒，任务结果仍写 72。
- 分镜提示词生成版本 `mode-aware-cinematic-v1` 计入 `input_hash`，后续调整生成逻辑时会触发重跑。
- 分镜 artifact 增加：`target_storyboard_count`、`dialogue_coverage`（剧本每句对白是否逐字进入分镜）、每条分镜的 `layout_description`、`atmosphere`、`emotion`、`emotion_intensity`。
- 新增校验：
  - `STORYBOARD_SCRIPT_DIALOGUE_MISSING`：剧本对白未进入分镜；
  - `STORYBOARD_COUNT_DEVIATION`：实际镜数超出目标 ±20%；
  - `STORYBOARD_TOTAL_DURATION_DEVIATION` 的容差改为与生成提示词一致的 ±10%；
  - 资产侧新增 `ASSET_DUPLICATE_SCENE`，专门抓同地点+同时间的精确重复场景；`人物：` 行支持空格分隔（如“沈砚 赵屠”），避免把两个角色误判成一个名字。

### 18.4 验证

- 相关测试 87 项全部通过；全量后端 546 项中 539 通过、4 项仍有既有的临时目录/旧测试库/ffmpeg/网络回退失败、3 项跳过，本轮无新增失败。
- 经典模式实跑样本（`production_id=3`、`drama_id=6`、`episode_id=10`，`script/assets` auto、`storyboard` review）：
  - 剧本 818 字，估算 68.8 秒（低于 90–120 秒，已由剧本步骤标出）；角色 2 个、场景 4 条、道具 4 个；
  - 分镜 21 条、计划总时长 93 秒（目标 90 秒，偏差在 ±10% 内；目标 18 镜，±20% 软范围内）；
  - 21/21 条分镜都有非空 `layout_description` 和 `emotion`，`emotion_intensity` 也有值；
  - 分镜的 `dialogue_coverage` 为 15/16，漏掉 `沈砚：躲雨，不碍你事。`，已通过 `STORYBOARD_SCRIPT_DIALOGUE_MISSING` 标出；
  - 任务结果的 `total_duration` 与数据库实际总时长均为 93 秒（此前 72/81 不一致的问题已不存在）；
  - 资产步骤提取出 4 条完全相同的 `破庙正殿（夜）`；代码修复后用当前逻辑只读复算，已能报 `ASSET_DUPLICATE_SCENE`，不再误报 `ASSET_MISSING_CHARACTER`（“沈砚 赵屠”空格分隔的解析问题）。
- 全能模式已通过中英文提示词单测覆盖，尚未做真实模型出片验证。
- `production_id=2` 是 Step 2b 初版样本，因后续输出/输入哈希变化现在 `has_drift=true`；`production_id=3` 是当前版本的经典模式样本。

### 18.5 尚未处理

- 剧本仍可能漏掉短台词；目前只做确定性告警并经审批门拦住，暂未做自动重试或用对白清单强制补齐。
- 完全重复的场景资产目前只告警，未自动合并/去重。
- 多集支持、按集过滤资产、生成前保留旧分镜、Step 3（角色/场景/道具图 + 首尾帧）仍待后续步骤。
