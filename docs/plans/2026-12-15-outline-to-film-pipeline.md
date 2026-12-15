# 故事梗概 → 成片：自动制片流水线设计方案

> 日期：2026-12-15 · 状态：设计提案（未实现）· 基线：LocalMiniDrama v1.2.15 工作区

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
