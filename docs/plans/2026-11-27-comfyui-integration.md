# ComfyUI 引擎接入实施规格（方案 C：引擎级融合）

> 目标：把**外部 / 本地 ComfyUI** 作为一等生成引擎接入 LocalMiniDrama，覆盖「出图 / 出视频 / 超分 / 局部重绘 / 画布节点」，并保证**切换 ComfyUI 地址不影响已完成数据、不影响可恢复性**。

**版本**：v1 草案（2026-11-27）
**前置阅读**：[项目架构](../architecture.md) · [ComfyUI 配置指南](../comfyui-setup.md) · [第三方代理方案](../comfyui资料1.md)
**进度记录**：[docs/progress.md](../progress.md)

---

## 实施进度

| 阶段 | 状态 | 交付物 |
|------|------|--------|
| C1 图片打通 | ✅ 2026-11-27 | `comfyuiClient.js`、`comfyuiWorkflow.js`、`routes/comfyui.js`、迁移 25、`imageClient` 分支、工作流管理页 |
| C2 视频打通 | 🟡 主体完成（2026-11-27） | `videoClient` comfyui 协议、`/history` 轮询、首/尾帧上传注入、`engine_config_id` 归属、本地落盘 `/static`；未做 orphaned 状态与前端专属提示 |
| C3 引擎融合 | ⏳ 待做 | 超分替换、局部重绘、自由画布节点、per-instance 队列 |
| P2 参考图分镜 | ✅ 首版 | `flux2-klein-ref`（Flux2-Klein ReferenceLatent，场景+角色双参考）；IPAdapter/InstantID 因实例缺自定义节点暂不可用 |
| C4 打磨 | ⏳ 待做 | 工作流随工程导出、文档补充 |

### C1 已落地内容（可直接使用）

**后端**

| 文件 | 内容 |
|------|------|
| `migrations/25_comfy_workflows.sql` | `comfy_workflows` 表；`image_generations` / `video_generations` 加 `engine_config_id`、`engine_key` |
| `src/services/comfyuiClient.js` | `/system_stats`、`/object_info`（带缓存）、`/upload/image`、`/prompt`、`/history`、`/queue`、`/view`；`ComfyUIError` 错误分类；`waitForPrompt` 轮询 |
| `src/services/comfyuiWorkflow.js` | 工作流 JSON 校验、显式 bindings 注入、节点标题约定兜底、`/object_info` 预检、工作流 CRUD、参考图读 Buffer |
| `src/services/comfyuiImportService.js` | **UI→API 转换器**（Reroute / Primitive / Set-Get / bypass / **子图递归内联** / 控件值对齐）+ 静态校验 + 自动绑定 + 批量导入 + 健康检查 |
| `src/routes/comfyui.js` | 工作流 CRUD、`preflight`、`dry-run`、`test`、`import-instance`（从实例批量导入）、实例 `system-stats` / `queue` / `interrupt` |
| `src/services/imageClient.js` | `inferProtocol` 新增 `comfyui`；`callComfyUIImageApi`（上传参考图 → 注入 → 提交 → 轮询 → 用实例 host 重拼 `/view`）；返回 `engine` 元数据；`settings.max_side` 尺寸钳制 |
| `src/services/imageService.js` | 完成时写入 `engine_config_id` / `engine_key` |
| `src/services/aiConfigService.js` + `routes/aiConfig.js` | 连接测试对 ComfyUI 走 `/system_stats`（本地实例 `api_key` 可空） |

**前端**

- `src/api/comfyui.js`：工作流与实例探针封装
- `src/components/ComfyWorkflowManager.vue`：列表 / 导入 JSON / 绑定编辑 / 预检 / 预览注入 / 试跑（产物直接预览，走 `/static`）
- `src/components/AIConfigContent.vue`：协议下拉新增「ComfyUI 原生」、`api_key` 允许留空、连接测试回显版本与设备、新增「ComfyUI 工作流」Tab

**使用步骤**

> 完整图文步骤（安装、模型、导出 API JSON、绑定、画幅、排错）见 **[ComfyUI 接入配置指南](../comfyui-setup.md)**。

1. 启动 ComfyUI（如 `http://127.0.0.1:8188`）；
2. 「AI 配置 → 添加配置」：服务类型 `image`，厂商可填 `comfyui`，**接口规范选「ComfyUI 原生」**，Base URL 填 ComfyUI 根地址（**不带 `/v1`**），API Key 留空；
3. 「ComfyUI 工作流 → 新建工作流」：粘贴/导入 API Format JSON，绑定 `positive` / `negative` / `width` / `height` / `seed` / `reference_images`；
4. 点「预检」确认节点与模型齐全 → 「预览注入」核对 JSON → 「试跑」出图；
5. 把工作流名填进 AI 配置的模型列表（一行一个），设为默认后，分镜图 / 角色图 / 场景图即走 ComfyUI。

**C2 已落地（视频）**

- `videoClient`：`comfyui` 协议（`inferVideoProtocol`/`resolveVideoProtocol`）、`callComfyUIVideoApi`（上传首帧/尾帧/参考图 → 注入 prompt/尺寸/seed → 提交 `/prompt`）、`pollComfyUIVideoTask`（`/history` → `/view`）；
- 尺寸换算：`computeComfyVideoSize(aspect_ratio, resolution, settings)`（480p/720p/1080p × 画幅，16 对齐，`max_side` 限制）；
- `videoService`：提交时写 `engine_config_id/engine_key/engine_ref`；轮询/恢复优先按 `engine_config_id` 取配置（换地址不影响在跑任务）；成片落本地并写 `/static`；
- 绑定推断增强：从采样器/`*ImageToVideo` 的 positive/negative 上游追踪真实文本编码节点；首/尾帧从 `start_image`/`end_image` 上游追踪 `LoadImage`；
- 新建「ComfyShare 视频（Wan2.2 / H3）」配置（`service_type=video`），模型：`G05 图生视频` / `G06 首尾帧` / `G01 图生视频` / `U08 H3 极速`；
- 实测：G05 图生视频 480p/5s，**约 3 分钟**出片（1440×2560），`video_url=/static/...`、`engine_ref=prompt_id` 均已落库。

**工作流健康状态**：`migrations/27_comfy_workflow_health.sql` + `POST /comfyui/workflows/health`，预检/导入后自动写入 `health_status`，列表显示「可用 / 缺节点模型 / 不可用」。

**测试**：`test/comfyui-workflow.test.js`、`test/comfyui-client.test.js`、`test/comfyui-image-protocol.test.js`、`test/comfyui-ui-to-api.test.js`（含子图内联与「链接控件仍消费值」回归）。

**C1 已知边界**：视频协议未接入（C2）；`upscale` / `inpaint` 工作流可上传但尚未有调用入口（C3）；未实现 WS 进度与 per-instance 队列。

---

## 目录

- [1. 目标与非目标](#1-目标与非目标)
- [2. 设计原则（地址无关性）](#2-设计原则地址无关性)
- [3. 总体架构](#3-总体架构)
- [4. 数据模型](#4-数据模型)
- [5. 后端模块设计](#5-后端模块设计)
- [6. 与现有链路的接入点](#6-与现有链路的接入点)
- [7. 前端设计](#7-前端设计)
- [8. 超分 / 局部重绘 / 自由画布](#8-超分--局部重绘--自由画布)
- [9. 并发、排队与超时](#9-并发排队与超时)
- [10. 地址切换运维手册](#10-地址切换运维手册)
- [11. 阶段拆分与工作量](#11-阶段拆分与工作量)
- [12. 测试计划](#12-测试计划)
- [13. 风险与回滚](#13-风险与回滚)
- [14. 验收标准](#14-验收标准)
- [附录 A：三种方案的取舍](#附录-a三种方案的取舍)

---

## 1. 目标与非目标

### 目标

| # | 目标 |
|---|------|
| G1 | 图片、视频生成可选 `comfyui` 协议（原生 `/prompt` + `/history` + `/view` + `/upload/image`），不依赖外部 Rust 代理 |
| G2 | 工作流（workflow JSON）作为「模型」在项目内管理：上传、绑定字段、试跑、删除 |
| G3 | 参考图 / 首尾帧语义明确（显式节点绑定，不靠节点标题猜） |
| G4 | **地址无关**：改 `base_url` 只影响新任务，正在跑的任务按提交时实例完成 |
| G5 | 产物一律本地化（`/static/...`），任何 ComfyUI 绝对 URL 不落库 |
| G6 | 超分（upscale）与局部重绘（inpaint）复用同一套引擎与工作流管理 |
| G7 | 失败可诊断：实例不可达 / 缺节点 / 缺模型 / 排队超时，返回可读错误而非 30 分钟后静默失败 |

### 非目标

- 不做 ComfyUI 前端 UI 代理（不做节点图在线编辑器）——编辑在工作流 JSON 层面完成；
- 不实现 ComfyUI 多实例的自动扩缩容；
- 不改变现有云厂商协议（`dashscope` / `volcengine` / `kling` …）的行为；
- 不把 Rust 代理打进 Electron 安装包（保持独立进程，见方案 A 文档）。

---

## 2. 设计原则（地址无关性）

| 原则 | 含义 | 违反后果 |
|------|------|----------|
| **P1 地址单一来源** | 连接信息只存 `ai_service_configs`（每条 `provider=comfyui` 的配置即一个实例）。工作流 JSON、任务记录、业务表**不保存 host** | 换地址要改多处，漏一处就报错 |
| **P2 任务归属固化** | 视频/异步任务在提交时写入 `engine_config_id`；轮询与「继续查询」按 id 取配置，而非按 `model` 现查默认配置 | 切换地址后轮询打到新实例 → 拿不到结果，等满超时才失败 |
| **P3 产物本地化** | 生成成功后立刻下载到 `storage/`，DB 只存 `/static/...` 与相对 `local_path` | 历史记录在换地址后全部失效 |
| **P4 URL 重拼** | ComfyUI 的 `/view` 返回可能带容器名/内网 host，解析 `filename/subfolder/type` 后用当前实例 host 重拼 | 下载失败（DNS 解析不了 `backend-b`） |
| **P5 缓存键含实例** | 参考图上传缓存 key = `sha256(instanceId + fileBytes)` | 换实例后引用不存在的 `input/` 文件名 |
| **P6 能力预检** | 保存配置 / 首次使用工作流前，用 `/system_stats` + `/object_info` 校验 | 用户等到超时才看到「缺节点」 |
| **P7 可回滚** | 新协议默认关闭；`api_protocol` 留空即为旧行为 | 出问题无法一键退回 |

---

## 3. 总体架构

```
frontweb
  ├─ AI 配置：新增协议「ComfyUI 原生」+ 实例连通性测试
  └─ ComfyUI 工作流管理：上传 JSON / 字段绑定 / 试跑 / 预览产物
        │  REST /api/v1
        ▼
backend-node
  ├─ routes/comfyui.js        工作流 CRUD、试跑、object-info 代理、queue 查询
  ├─ services/comfyuiClient.js    协议实现（prompt/history/view/upload/object_info/ws）
  ├─ services/comfyuiWorkflow.js  工作流模板 + 字段绑定 + 产物节点解析 + 能力预检
  ├─ services/comfyuiQueue.js     每实例串行队列 / 并发闸门（可选，C3）
  ├─ imageClient / videoClient    新增 protocol='comfyui' 分支
  ├─ imageService / videoService  现有落库、下载、归一化逻辑不变（复用）
  └─ services/freeCanvas/run.js   可选：kind=image/video 的工作流节点（C3）
        │  HTTP + (可选) WebSocket
        ▼
ComfyUI 实例（本地 :8188 / 局域网 / 远程 GPU）
  ├─ POST /prompt            {prompt: 工作流 JSON, client_id}
  ├─ GET  /history/{id}      任务完成态与 outputs
  ├─ GET  /queue             排队/执行中
  ├─ POST /upload/image      参考图上传到 input/
  ├─ GET  /view?filename=…   产物字节
  ├─ GET  /object_info       节点/模型可用性（预检）
  └─ WS   /ws?clientId=…     进度（可选）
```

---

## 4. 数据模型

### 4.1 连接信息：复用 `ai_service_configs`（不新建实例表）

| 字段 | 取值 |
|------|------|
| `service_type` | `image` / `video` / `upscale`（新增可选值）/ `storyboard_image` |
| `provider` | `comfyui` |
| `api_protocol` | `comfyui` |
| `base_url` | `http://127.0.0.1:8188`（**不带 `/v1`**，与 OpenAI 兼容协议区分） |
| `api_key` | 可选（远程实例的 `Authorization` 头；本地留空） |
| `model` | JSON 数组，列出该实例可用的**工作流名**（等于 `comfy_workflows.name`） |
| `settings` | JSON：`{ "concurrency": 1, "request_timeout_ms": 600000, "max_side": 1280, "max_reference_images": 4, "headers": {} }`（`max_side` 已于 C1 实现） |

> 一条配置 = 一个实例。多实例就是多条配置，用现有 `is_default` / `priority` 排序，与现有 AI 配置页完全兼容。

### 4.2 工作流表（迁移 25）

```sql
-- backend-node/migrations/25_comfy_workflows.sql
CREATE TABLE IF NOT EXISTS comfy_workflows (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,          -- 唯一名，对外即 model 名
  kind            TEXT NOT NULL,          -- image | video | upscale | inpaint
  workflow_json   TEXT NOT NULL,          -- ComfyUI「Save (API Format)」节点图
  bindings        TEXT NOT NULL DEFAULT '{}',  -- 字段 → 节点输入 的显式映射（见 5.2）
  defaults        TEXT NOT NULL DEFAULT '{}',  -- 缺省参数：width/height/fps/duration/steps/cfg/seed
  instance_ids    TEXT,                   -- JSON 数组；空 = 所有 comfyui 实例可用
  output_nodes    TEXT,                   -- JSON 数组；留空则自动扫描 outputs
  requires        TEXT,                   -- JSON：{classes:[], models:[]}，预检声明（可自动生成）
  notes           TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_comfy_workflows_name
  ON comfy_workflows(name) WHERE deleted_at IS NULL;
```

### 4.3 任务归属（关键）

```sql
-- backend-node/migrations/25_comfy_workflows.sql（续）
ALTER TABLE video_generations ADD COLUMN engine_config_id INTEGER;
ALTER TABLE video_generations ADD COLUMN engine_key TEXT;        -- 如 'comfyui'
ALTER TABLE image_generations ADD COLUMN engine_config_id INTEGER;
ALTER TABLE image_generations ADD COLUMN engine_key TEXT;
```

同步在 `backend-node/src/db/migrate.js` 的 `ensureAllColumns()` 里登记这两组列（迁移失败/老库兜底）：

```js
ensureColumns(database, 'video_generations', [
  { name: 'engine_config_id', type: 'INTEGER' },
  { name: 'engine_key', type: 'TEXT' },
]);
ensureColumns(database, 'image_generations', [
  { name: 'engine_config_id', type: 'INTEGER' },
  { name: 'engine_key', type: 'TEXT' },
]);
```

`async_tasks.resource_id` 保持现状（图片/视频记录 id），不需要改表。

### 4.4 需要改的读取路径

| 位置 | 现状 | 改法 |
|------|------|------|
| `videoService.resumePollForVideoGeneration` | `getDefaultVideoConfig(db, row.model)` | 先按 `row.engine_config_id` 取，取不到再回退旧逻辑（兼容历史数据） |
| `videoService.resumeFailedVideoPoll` | 同上 | 同上 |
| `videoService.processVideoGeneration` | 提交时取默认配置 | 提交成功后写回 `engine_config_id` / `engine_key` |
| `imageService.processImageGeneration` | 同步，无轮询 | 仅写入 `engine_config_id`/`engine_key` 便于审计；不需要读回 |
| `aiConfigService` | 无按 id 取配置的导出 | 新增 `getConfigById(db, id)`（`SELECT * FROM ai_service_configs WHERE id=? AND deleted_at IS NULL`） |

> 兼容性：老任务 `engine_config_id` 为 NULL → 走现有「按 model 猜」逻辑，行为不变。

---

## 5. 后端模块设计

### 5.1 `services/comfyuiClient.js`（新增，约 400 行）

| 函数 | 说明 |
|------|------|
| `resolveInstance(config)` | 归一化 `base_url`（去尾 `/`）、认证头、超时、`client_id` |
| `systemStats(config)` | `GET /system_stats`，3s 超时，用于连通性测试与预检 |
| `objectInfo(config)` | `GET /object_info`，返回节点类名 → 输入规格（缓存 10 分钟/实例） |
| `uploadImage(config, buffer, filename)` | `POST /upload/image`（multipart），返回 `{name, subfolder, type}`；带 P5 缓存 |
| `submitPrompt(config, workflow, clientId)` | `POST /prompt`，返回 `prompt_id` |
| `getHistory(config, promptId)` | `GET /history/{prompt_id}` |
| `getQueue(config)` | `GET /queue`（运行中 + 待运行） |
| `cancel(config, promptId)` | `POST /queue` `{delete:[prompt_id]}` + `POST /interrupt` |
| `collectOutputs(config, historyEntry, kind)` | 从 `outputs[*].images/videos/gifs` 提取 `{filename, subfolder, type}` |
| `viewUrl(config, file)` | **P4**：用当前实例 host 拼 `/view?filename=…&subfolder=…&type=…` |
| `downloadOutput(config, file)` | `GET viewUrl` 取字节（供 imageService/videoService 复用现有落盘） |
| `probeProgress(config, promptId, onProgress)` | 可选：轮询 `/queue` 估算进度，映射到 `async_tasks.progress`；`use_ws` 时走 `/ws` |

**错误分类**（供 G7）：`unreachable` / `unauthorized` / `missing_node` / `missing_model` / `queue_timeout` / `execution_error`（ComfyUI `/history` 里 `status.messages` 的 `execution_error` 原文）。

### 5.2 `services/comfyuiWorkflow.js`（新增，约 200~300 行）

负责「工作流 JSON + 绑定」→「可提交的 prompt JSON」。

```js
// bindings 结构（显式优先，标题约定仅作兜底）
{
  "positive":         { "node": "6",  "input": "text" },
  "negative":         { "node": "7",  "input": "text" },
  "width":            { "node": "5",  "input": "width" },
  "height":           { "node": "5",  "input": "height" },
  "batch_size":       { "node": "5",  "input": "batch_size" },
  "seed":             { "node": "3",  "input": "seed" },
  "steps":            { "node": "3",  "input": "steps" },
  "fps":              { "node": "20", "input": "fps" },
  "duration":         { "node": "21", "input": "value" },
  "first_frame":      { "node": "12", "input": "image" },   // LoadImage
  "last_frame":       { "node": "13", "input": "image" },
  "reference_images": [ { "node": "14", "input": "image" },  // 可多张，按顺序注入
                        { "node": "15", "input": "image" } ],
  "local_prompts":    { "node": "30", "input": "local_prompts" }  // 多镜头/全能（可选）
}
```

函数：

- `parseWorkflowRow(row)` → `{ workflow, bindings, defaults, outputNodes }`
- `applyBindings(workflow, bindings, params)` → 深拷贝后注入，**未绑定的字段一律忽略**（不猜）；
- `legacyTitleInjection(workflow, params)` → 兼容代理的标题约定（`Positive` / `Reference Image 1` / `Width`…），仅当 `bindings` 为空时启用；
- `extractOutputFiles(historyEntry, outputNodes, kind)` → 有序产物列表；
- `preflight(workflowRow, objectInfoMap)` → `{ ok, missingClasses[], missingModels[] }`（从 `class_type` 与 `inputs` 里识别 `ckpt_name` / `lora_name` / `upscale_model` 等字段值）。

### 5.3 `routes/comfyui.js`（新增）

| 方法 | 路径 | 用途 |
|------|------|------|
| GET | `/comfyui/workflows` | 列表（按 kind 过滤） |
| POST | `/comfyui/workflows` | 新建（粘贴或上传 JSON） |
| GET | `/comfyui/workflows/:id` | 详情 |
| PUT | `/comfyui/workflows/:id` | 更新 JSON / 绑定 / 缺省参数 |
| DELETE | `/comfyui/workflows/:id` | 软删 |
| POST | `/comfyui/workflows/:id/preflight` | 用 `/object_info` 校验节点与模型 |
| POST | `/comfyui/workflows/:id/dry-run` | 仅返回「注入后的 prompt JSON」，不提交（调试绑定） |
| POST | `/comfyui/workflows/:id/test` | 真实试跑（需二次确认，付费/耗时动作） |
| GET | `/comfyui/instances/:configId/system-stats` | 连通性 |
| GET | `/comfyui/instances/:configId/queue` | 队列状态 |
| POST | `/comfyui/instances/:configId/interrupt` | 中断当前任务 |

全部走现有 `response.success/badRequest/...` 封装；试跑复用 `taskService`（返回 `task_id`）。

### 5.4 协议分支接入

**`imageClient.js`**

```js
function inferProtocol(provider, model) {
  ...
  if (p === 'comfyui' || p === 'comfy') return 'comfyui';   // 新增
  return 'openai';
}

// callImageApi 内新增分支（置于 gemini 分支之后、通用 openai 之前）
if (protocol === 'comfyui') {
  return callComfyUIImageApi(db, config, log, {
    prompt: effectivePrompt, negative_prompt: mergedNegativePrompt,
    model, size, image_gen_id,
    reference_image_urls: opts.reference_image_urls,
    files_base_url: opts.files_base_url,
    storage_local_path: opts.storage_local_path,
  });
}
```

`callComfyUIImageApi` 流程：
1. `comfy_workflows` 按 `name = model` 查出 `kind='image'` 的行（找不到 → 明确报错「工作流未注册」）；
2. 参考图（`local_path` 或 `data:` → Buffer，公网 URL → 先下载）逐个 `uploadImage` → 得到 `input/` 文件名；
3. `applyBindings` 注入 prompt / negative / width / height / seed / `reference_images`；
4. `submitPrompt` → 轮询 `getHistory`（间隔 1s，超时读 `settings.request_timeout_ms`，默认 10 分钟，与现有 `IMAGE_HTTP_TIMEOUT_MS` 对齐）；
5. `collectOutputs` → 取第一张 → `viewUrl` 返回 `{ image_url }`（**返回 HTTP URL，不返回 b64**，让 `imageService` 走现有 `downloadImageToLocal`）。

> 这样图片链路完全复用现有 Step5 落盘 / 归一化 / 四宫格拆分（`splitQuadGridToImages`），**P3 自动满足**。

**`videoClient.js`**

```js
function inferVideoProtocol(provider) {
  ...
  if (p === 'comfyui' || p === 'comfy') return 'comfyui';   // 新增
  return 'openai';
}
```

- `callVideoApi` 新增分支：`submitPrompt` 成功后返回 `{ task_id: 'comfy:<prompt_id>' }`（前缀用于识别）；
- `buildQueryUrl`：`protocol === 'comfyui'` → `${base}/history/${promptId}`（**不拼 query_endpoint**，避免用户配置错误）；
- `pollVideoTask` 新增分支：`getHistory` 里存在 `outputs` 且状态 `success|completed` → 取视频产物 → `viewUrl` → 返回 `{ video_url }`；`status.messages` 含 `execution_error` → 返回原文错误；
- `videoService.finalizeSuccessfulVideo` 保持不变：下载 + ffmpeg 像素归一化 + 写库。

**任务归属（P2）**：`videoService.processVideoGeneration` 提交成功后：

```js
db.prepare('UPDATE video_generations SET provider_task_id=?, engine_config_id=?, engine_key=? WHERE id=?')
  .run(String(taskId), config.id || null, 'comfyui', videoGenId);
```

`resumePollForVideoGeneration` / `resumeFailedVideoPoll` / `resumePollForVideoGeneration`：

```js
const config = (row.engine_config_id && aiConfigService.getConfigById(db, row.engine_config_id))
  || videoClient.getDefaultVideoConfig(db, row.model);   // 兼容历史数据
```

若 `provider_task_id` 带 `comfy:` 前缀但旧实例已不可达 → 标记 `orphaned`（见 7.3），提供「重新生成」。

---

## 6. 与现有链路的接入点

| 文件 | 改动 | 说明 |
|------|------|------|
| `src/services/comfyuiClient.js` | 新增 | 协议实现（5.1） |
| `src/services/comfyuiWorkflow.js` | 新增 | 绑定与预检（5.2） |
| `src/routes/comfyui.js` | 新增 | 工作流管理 API（5.3） |
| `src/routes/index.js` | 注册 | 挂到 `/api/v1` |
| `src/services/imageClient.js` | `inferProtocol` + `callImageApi` 分支 + `callComfyUIImageApi` | 约 +120 行 |
| `src/services/videoClient.js` | `inferVideoProtocol` + `resolveVideoProtocol` + `callVideoApi` 分支 + `buildQueryUrl` + `pollVideoTask` 分支 | 约 +180 行 |
| `src/services/videoService.js` | 写 `engine_config_id`；轮询按 id 取配置；orphaned 状态 | 约 +40 行 |
| `src/services/aiConfigService.js` | 新增 `getConfigById`；`service_type='upscale'` 支持；连测分支 | 约 +40 行 |
| `src/routes/aiConfig.js` | `testConnection` 对 `comfyui` 走 `/system_stats` | 约 +25 行 |
| `src/db/migrate.js` | `ensureAllColumns` 登记新列 | 约 +10 行 |
| `migrations/25_comfy_workflows.sql` | 新增 | 4.2 + 4.3 |
| `src/services/mediaAspectRatioSpec.js` | 补 ComfyUI 的 width/height 映射说明 | 文档级 |

**不改**：`imageService`（除写两个字段）、`uploadService`、`storageLayout`、`taskService`、`videoMergeService`、提示词体系。

---

## 7. 前端设计

### 7.1 AI 配置（`components/AIConfigContent.vue`）

- 协议下拉（L364 附近）新增：
  `<el-option label="ComfyUI 原生（本地 / 局域网工作流）" value="comfyui" />`
- `providerProtocolMap`（L1470 附近）加 `comfyui: 'comfyui'`；
- 表单提示：`base_url` **不带** `/v1`；`model` 填**工作流名**（逗号分隔可填多个）；
- 「连接测试」按钮：`service_type` 为 image/video 且协议为 comfyui 时，改调 `/comfyui/instances/:id/system-stats`（未保存时用临时参数）；
- 高级项：`settings.concurrency`（默认 1）、`request_timeout_ms`、`use_ws`。

### 7.2 工作流管理页（新增 `components/ComfyWorkflowManager.vue`）

入口：AI 配置页第 4 个 Tab「ComfyUI 工作流」。

| 区块 | 内容 |
|------|------|
| 列表 | 名称 / kind / 适用实例 / 最近预检结果（✅/❌） |
| 上传 | 拖拽 `.json`（API Format）、粘贴 JSON、自动识别 `class_type` 清单 |
| 绑定 | 左侧字段（positive/negative/width/…/reference_images），右侧「节点下拉（显示 `id + class_type + #title`）」+「输入名下拉」 |
| 缺省参数 | width/height/fps/duration/steps/cfg/seed |
| 调试 | 「生成注入后的 JSON」（dry-run，只读预览） |
| 预检 | 调 `/preflight`，红色列出缺节点/缺模型 |
| 试跑 | 需二次确认；产物直接预览（来自本地 `/static`） |

### 7.3 状态呈现

- 视频任务新增状态语义：`orphaned`（引擎不可达 / 实例已切换且无结果）→ 「继续查询」置灰，显示「重新生成」；
- 前端 `taskWatcher` / `generationTaskStore` 增加 `orphaned` 分支（仅 UI 文案，不动轮询逻辑）。

---

## 8. 超分 / 局部重绘 / 自由画布

### 8.1 超分（替换当前 sharp 2x）

现状：`routes/storyboards.js` `upscale` 只是 `sharp.resize(w*2, h*2)`。

改造（**保持 API 契约不变**，前端零改动）：

```js
// service_type = 'upscale' 的 comfyui 配置 + kind='upscale' 工作流
if (comfyUpscaleAvailable(db)) {
  const { local_path, width, height } = await comfyuiUpscale(db, log, { srcRelPath, scale: 2 });
  return response.success(res, { local_path, width, height });
}
// 否则回退 sharp（现状）
```

要点：源图先用现有 `uploadImage` 送进 `input/`；产物必须 `downloadImageToLocal` 后返回 `local_path`（P3）。

### 8.2 局部重绘（新增）

- 路由 `POST /images/:id/inpaint`：参数 `{ mask_image_url, prompt, negative_prompt }`；
- 工作流 `kind='inpaint'`，绑定 `image` / `mask` / `positive`；
- 产物作为**新的一条** `image_generations`（保留原图，便于版本对比）。

### 8.3 自由画布（`services/freeCanvas/`）

- `document.js` 的 `TYPES`（现有 13 类）**不新增类型**，而是给 `image` / `video` 节点增加可选字段 `engine: 'comfyui' | 'cloud'` 与 `workflow: '<name>'`（写入 `WRITABLE`）；
- `run.js` 的 `generate_image` / `generate_video` 依据 `engine/workflow` 选择 `preferred_provider` 与 `preferredModel`（现有 `imageService`/`videoService` 已支持按 provider/model 指定）；
- 付费动作二次确认（现有 `PAID` 机制）保持不变；
- 前端 `StudioCanvas.vue` 节点面板加「引擎 / 工作流」下拉。

---

## 9. 并发、排队与超时

| 项 | 建议 | 原因 |
|----|------|------|
| 每实例并发 | 默认 **1**，在 `settings.concurrency` 配 | 单卡同时跑两个 SDXL/视频工作流极易 OOM |
| 项目全局并发 | 保持 `settings.generation.concurrency`，但调度时按 provider 分池 | 云厂商可 3~5，本地 1 |
| 提交超时 | `request_timeout_ms` 默认 600000 | 首次加载 checkpoint 很慢 |
| 轮询间隔 | 图片 1s / 视频 5s（`/history` 轻量） | 比现有云厂商 10s 更积极 |
| 排队上限 | 实例 `queue` 长度 > N（默认 4）时直接返回「排队过满」 | 避免无限堆积 |
| 视频总超时 | 沿用 `video.generation_timeout_minutes` | 与云厂商一致 |
| WS 进度 | 默认关（`use_ws:false`），可选开启 | `/ws` 需要长连接与重连逻辑 |

C3 阶段可加 `services/comfyuiQueue.js`：进程内 per-instance 信号量 + FIFO，配合 `taskService` 的 `pending` 状态展示「排队中」。

---

## 10. 地址切换运维手册

### 10.1 切换前检查

1. 目标实例 `/system_stats` 可达（`curl` 或「连接测试」）；
2. `/object_info` 含工作流所需节点（预检全绿）；
3. 工作流用到的 checkpoint / lora / upscale 模型已存在；
4. 目标实例 `input/` 可写（upload 测试）；
5. 目标实例的输出目录可被 `/view` 读到。

### 10.2 切换时会发生什么（预期行为）

| 对象 | 行为 |
|------|------|
| 已完成图片 / 视频 / 合成 | 无变化（`/static` 本地路径） |
| 正在生成的图片（同步请求） | 该次请求仍用旧地址完成；若旧实例此时下线则失败 → 重试新地址 |
| 正在生成的视频 | 按 `engine_config_id` 继续在**旧实例**轮询；旧实例下线 → `orphaned` → 用户点「重新生成」 |
| 之后的新请求 | 立即使用新地址（配置无缓存） |
| 历史失败任务的「继续查询」 | 按 `engine_config_id` 回旧实例；不可达则转 `orphaned` |
| 自由画布节点 | 新请求用新地址 |

### 10.3 切换后验证

```bash
curl -s {base}/system_stats | head -c 200
curl -s -X POST http://127.0.0.1:5679/api/v1/comfyui/workflows/1/preflight
# 生成一张测试图，确认 image_generations.image_url 是 /static/... 而不是 http://comfyui...
```

---

## 11. 阶段拆分与工作量

| 阶段 | 内容 | 交付 | 估算 |
|------|------|------|------|
| **C1 图片打通** | ✅ 已完成 | `comfyuiClient` + `comfyuiWorkflow` + 迁移 25 + `imageClient` 分支 + 工作流 CRUD + 预检 + 前端协议选项与工作流页 | 分镜图、角色图、场景图可走 ComfyUI | 后端 ~450 行 + 前端 ~250 行 + 测试 |
| **C2 视频打通** | `videoClient` 分支 + 轮询 + `engine_config_id` 归属 + orphaned 状态 + 首尾帧绑定 | 分镜视频可走 ComfyUI，切地址不影响在跑任务 | 后端 ~230 行 + 前端 ~60 行 + 测试 |
| **C3 引擎融合** | 超分替换、局部重绘、自由画布节点引擎选择、per-instance 队列、可选 WS 进度 | 本地免费超分 / 重绘 / 画布工作流 | 后端 ~400 行 + 前端 ~200 行 |
| **C4 打磨** | 工作流导入导出（随工程 ZIP）、错误文案、文档、`docs/configuration.md` 补充 | 可交付 | 文档 + ~100 行 |

合计约 **1500~1900 行**（含测试），4 个 PR 可独立评审。

---

## 12. 测试计划

沿用 `node --test test/*.test.js`（无新增测试框架）。

| 测试文件 | 覆盖 |
|----------|------|
| `comfyuiWorkflow.test.js` | 绑定注入（含未绑定忽略、reference_images 顺序）、dry-run JSON 结构、legacy 标题兜底 |
| `comfyuiClient.test.js` | `/view` URL 重拼（容器名 → 配置 host）、history 产物解析（images/videos/gifs）、错误分类 |
| `comfyuiPreflight.test.js` | `object_info` → 缺节点/缺模型识别 |
| `comfyuiImageProtocol.test.js` | `inferProtocol('comfyui')`、`callImageApi` 分支选择（mock client） |
| `comfyuiVideoResume.test.js` | `engine_config_id` 优先、缺失回退、实例不可达 → orphaned |
| `comfyuiQueue.test.js`（C3） | 并发闸门、排队超上限拒绝 |

前端：`comfyWorkflowBindings.test.js`（绑定表单 ↔ JSON 转换）、`comfyEngineSelection.test.js`（画布节点 engine/workflow 解析）。

---

## 13. 风险与回滚

| 风险 | 缓解 | 回滚 |
|------|------|------|
| 工作流差异大，绑定配置易错 | dry-run 预览 + 预检 + 试跑 | 不改旧协议，配置页删掉 comfyui 配置即可 |
| ComfyUI 单卡被并发打爆 | 默认 `concurrency=1` + 队列上限 | 调回 1 / 停用配置 |
| 长任务轮询占用进程 | 复用现有 `activeVideoPolls` 与启动恢复机制 | — |
| 远程实例网络抖动 | 明确错误分类 + 快速失败（3s 探测） | — |
| 用户已有方案 A 的代理配置 | 两者共存：`api_protocol=openai`（代理）与 `comfyui`（原生）互不影响 | — |
| 迁移失败导致启动异常 | `runOne` 已忽略 `duplicate column`；`ensureAllColumns` 兜底 | 删除迁移文件 + 列可保留（`deleted_at` 逻辑不受影响） |

**灰度建议**：先在「图片」上开（影响面最小），确认一周后再接视频；`upscale` 默认关闭，由 `service_type='upscale'` 配置是否存在决定。

---

## 14. 验收标准

- [ ] AI 配置可选「ComfyUI 原生」，连接测试能显示 ComfyUI 版本 / 设备；
- [ ] 上传一个 SDXL 图片工作流，绑定 positive/negative/width/height，分镜图可生成并落盘为 `/static/...`；
- [ ] 参考图（角色 + 场景）能按绑定顺序进入工作流，生成结果人物一致；
- [ ] 首尾帧视频工作流可生成视频，`video_generations.local_path` 有值；
- [ ] 视频生成中把 `base_url` 改到另一实例：任务仍在旧实例完成（或旧实例下线后标记 `orphaned`），新任务走新地址；
- [ ] 切换地址后，历史图片/视频/成片全部可正常打开；
- [ ] 缺失节点或模型的实例，预检/生成给出**具体缺什么**的错误，而不是超时；
- [ ] `npm run migrate` 与直接启动（自动迁移）两种方式都能建出新表与新列；
- [ ] `node --test test/*.test.js` 全绿，新增测试覆盖注入/解析/归属/预检。

---

## 附录 A：三种方案的取舍

| | A：OpenAI 兼容代理 | B：原生协议（本规格 C1/C2） | C：引擎融合（本规格 C1~C4） |
|---|---|---|---|
| 代码量 | ~0 | ~900 行 | ~1500~1900 行 |
| 参考图/首尾帧 | 靠节点标题约定 | 显式绑定 | 显式绑定 |
| 任务归属/切地址 | 不可控（代理统一入口，切地址=换代理后端，无法区分） | 可控（`engine_config_id`） | 可控 |
| 超分/重绘 | ❌ | 预留 | ✅ |
| 推荐 | 快速验证 / 非本机 ComfyUI | 长期使用 | 本地创作重度用户 |

**落地顺序**：先用 A 验证 ComfyUI 工作流本身可用 → 再按本文档做 C1（图片）→ C2（视频）→ C3（融合）。A 与 C 可共存，不需要拆掉代理。
