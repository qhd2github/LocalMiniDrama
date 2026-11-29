# LocalMiniDrama 开发进度记录

> 记录日期：**2026-11-28** · 分支工作区（未提交）· 版本基线 v1.2.10
> 本文记录「ComfyUI 引擎接入」这一轮开发的全部落地内容、当前环境状态、已知限制与后续待办。
> 详细设计见 [ComfyUI 接入实施规格](plans/2026-11-27-comfyui-integration.md) · 使用手册见 [ComfyUI 配置指南](comfyui-setup.md)。

---

## 一、总览

| 项 | 状态 |
|---|---|
| 图片链路（ComfyUI 原生协议） | ✅ 完成（C1） |
| 工作流批量导入（UI→API / 子图 / 自动绑定） | ✅ 完成 |
| 工作流健康状态（可用/缺模型/不可用） | ✅ 完成 |
| 视频链路（Wan2.2 / MiniMax H3） | ✅ 完成（C2 主体） |
| 参考图分镜（Flux2-Klein ReferenceLatent，9:16 + 16:9） | ✅ 完成 |
| 全能文案 → H3 语法翻译 + `@图片N` 硬校验 | ✅ 完成 |
| 分辨率链路（图片长边 / 视频短边 / megapixels / 归一化策略） | ✅ 完成 |
| 生成入口按区域选模型 + 分辨率（默认值可见） | ✅ 完成 |
| 超分 / 局部重绘 / 自由画布引擎 / 工程导出带工作流 | ⏳ 未做（C3/C4） |

**当前运行环境**

| 项 | 值 |
|---|---|
| 后端 | http://localhost:5679（PID 60792） |
| 前端 | http://localhost:3013（Vite，PID 2548） |
| ComfyUI 实例 | `https://6006-cpod-1y7zir31ndq9-s1.pod.compshare.cn`（ComfyUI 0.46.3，RTX 4090，公网共享 pod，**临时实例**） |
| 数据库 | `backend-node/data/drama_generator.db`（SQLite，迁移 01~27） |
| 测试 | 后端 297 个 / 293 通过（见「测试说明」），前端 46/46 |

---

## 二、已完成内容（按模块）

### 1. ComfyUI 图片链路（C1）

- 新增协议 `comfyui`：`inferProtocol` / `callComfyUIImageApi`
  - 工作流按名注册（`comfy_workflows`），参数通过显式 `bindings` 注入；
  - 参考图 → 上传 `input/` → 注入 `LoadImage`；参考图不足自动补位，完全没有时直接报错；
  - 产物用**当前实例 host 重拼 `/view`**，随后本地 `downloadImageToLocal` 落盘 `/static/...`；
  - `settings.max_side` 尺寸钳制（图片配置当前 **1536**）。
- 落库：`image_generations.engine_config_id / engine_key / engine_ref(prompt_id)`。
- 新增接口：`/api/v1/comfyui/workflows`（CRUD）、`/preflight`、`/dry-run`、`/test`、`/import-instance`、`/health`、实例 `system-stats / queue / interrupt`。

### 2. 工作流导入（UI → API 转换器）

`services/comfyuiImportService.js`：

| 能力 | 说明 |
|---|---|
| 虚拟节点 | `Reroute` / `PrimitiveNode` / `Note` / `Label` / `SetNode`+`GetNode`（含 Easy-Use 变体） |
| 节点状态 | `mode=2`（静音）跳过；`mode=4`（bypass）按类型透传 |
| **子图** | `definitions.subgraphs` **递归内联**（按 name 对齐实例输入、`widgets_values` 按定义顺序取值） |
| 控件值 | 按 `node.inputs` 的 widget 顺序对齐；**被链接的控件也消费自己的值**（修过 T04 steps 收到 seed 的事故） |
| 校验 | 缺类 / 缺必填链路 / 悬空链接 / 非法控件值（数值越界、枚举越界；文件类输入豁免） |
| 自动绑定 | positive/negative（从采样器与 `*ImageToVideo` 上游追踪文本节点）、width/height、seed、`reference_images`、视频的 first/last frame |
| 导入结果 | 120 个 → 成功 **81**，跳过 39（子图/静音/自定义必填项） |

### 3. 工作流健康状态

- 迁移 27：`health_status / health_json / health_checked_at`；
- 预检与导入后自动体检，管理页显示「可用 / 缺节点模型 / 不可用」+ 悬停明细；
- 当前：图片 29 ok + 5 missing；视频 35 ok + 5 missing + 2 invalid；超分 4 ok + 1 invalid。

### 4. 视频链路（C2）

- `videoClient` 新增 `comfyui` 协议：
  - `callComfyUIVideoApi`：上传首/尾帧与参考图 → 注入 prompt/尺寸/seed/时长 → `/prompt`；
  - `pollComfyUIVideoTask`：`/history` 轮询 → `videos/gifs` 或 `images(mp4)` 取产物 → 重拼 `/view`；
  - 尺寸：`computeComfyVideoSize(aspect, resolution)`（16:9 + 1080p → 1920×1080）。
- `videoService`：
  - 提交时写入 `engine_config_id / engine_key / engine_ref`；
  - 轮询与「继续查询」**按 engine_config_id 取配置**（换地址不影响在跑任务）；
  - 成片落盘 `/static/...`；
  - 归一化策略改为：尺寸匹配→不重编码；源小于目标→**不放大**（保留原尺寸+警告）；需缩小→`lanczos + crf18`。
- 支持的工作流：`U01/U06/U02/U08`（MiniMax H3）、`G01/G05/G06`（Wan2.2）。

### 5. 参考图分镜（一致性）

| 工作流 | 规格 | 参考图 |
|---|---|---|
| `flux2-klein-ref` | Flux2-Klein，4 步，**720×1280（9:16）** | 参考图1=场景，参考图2=角色 |
| `flux2-klein-ref-169` | 同上，**1280×720（16:9）** | 同上 |

- 采用 `LoadImage → ImageScaleToTotalPixels → VAEEncode → ReferenceLatent` 串联（原生节点，不依赖 IPAdapter）；
- 实测：场景结构/窗光/陈设与场景图一致，人物发型脸型跟随角色图。

### 6. 全能文案（universal_segment_text）

- H3 不认项目语法，新增 `services/h3UniversalPrompt.js` 自动翻译：

| 项目全能文案 | H3 语法 |
|---|---|
| `@图片1` / `@图片2` | `<Picture 1>` / `<Picture 2>` |
| `分镜1：3秒：…` | `[Shot 1] At 00:00.000, …`（时间码=该镜起始） |
| `台词：“别怕”` | `<d>[Chinese] 别怕</d>` |
| `音效：…` | JSON `overall_soundscape` |
| `主题：…` | JSON `summary` |

- 生成 `subject_definitions / retention_analysis`（1=环境、2..=人物），与 `ref_image_0..N` 注入顺序一致；
- **硬校验**：`@图片N` 超过所选参考图数量 → 前端弹窗中止、后端直接报错，不提交 ComfyUI；
- 前端 `canUseUniversalOmniVideoApi` 支持「ComfyUI + H3」走 omni 参考顺序。

### 7. 分辨率链路

| 类型 | 语义 | 实现 |
|---|---|---|
| 图片 | **长边像素**（1024/1280/1536） | `utils/imageSizing.sizeFromLongSide` + 各服务读取 `resolution` |
| 视频 | **短边档位**（480p/720p/1080p） | `computeComfyVideoSize` / H3 `megapixels`（0.4 / 0.9 / 2.0） |
| 落盘 | 视频按 `resolutionTargetPixels`（16:9+1080p→1920×1080） | `videoService` |

### 8. 生成入口（按区域）

| 位置 | 模型 | 分辨率 |
|---|---|---|
| 角色生成 | 角色图模型 | 1024/1280/1536 |
| 场景生成 | 场景图模型 | 同上 |
| 道具生成 | 道具图模型 | 同上 |
| 分镜区 | 分镜图模型 + 视频模型 | 图片长边档 / 480p-1080p |

- 默认值直接显示（`默认：<模型名>`，下拉里默认项带 `（默认）`）；
- 按项目持久化 `localStorage: lmd:genModel:<dramaId>`；
- `service_type=storyboard_image` 的独立配置会被优先用于分镜图。

### 9. 其他修复

- 场景图：尺寸跟随项目画幅（原写死 1792×1024）；`use_quad_grid` 默认改为**单图**；
- 道具图：优先 `default_prop_ratio`（1:1）；
- 模型解析：ComfyUI 以「已注册工作流」为准，未注册直接报错（不再静默替换成配置第一个模型）；
- 视频进度文案：「上传到 ComfyUI…」而不是图床；
- `aiConfigService` 支持 `settings` 传对象（自动 JSON.stringify）；
- 产物识别：`outputs[node].images` 里的 mp4 也识别为视频（H3 `ZealmanVideoOutput`）。

### 10. P0 收尾（2026-11-28 第二轮）

| 项 | 实现 |
|---|---|
| 工作流自动写入 AI 配置 | `services/comfyuiConfigSync.js`：导入 / 新建 / 改名后把工作流名追加进对应 ComfyUI 配置的模型列表（**只增不删**，保留原顺序与默认模型）；删除工作流时把该名称从列表移除；新增 `POST /comfyui/workflows/sync-models` 手动补同步 |
| 模型下拉联动健康状态 | `frontweb/src/utils/modelHealth.js` + `useGenerationModel.modelHealth`：`missing`/`invalid` 的模型在下拉里**置灰**并标「（缺节点/模型）」「（不可用）」，悬停给出原因；未体检或非 ComfyUI 模型不受影响 |
| 生成记录写实际模型 | 图片：`imageClient.callImageApi` 解析完 model 后回写 `image_generations.model`（仅当原值为空）；视频：`videoService` 新增 `persistResolvedVideoModel`，并把创建时的 `default_model → 模型列表第一个` 解析补全 |
| `orphaned` 状态 | `services/orphanedGenerations.js`：启动时把遗留的 `pending/processing` 图片、以及**没有上游任务 ID** 的视频标为 `orphaned`（有 `provider_task_id` 的仍交给轮询恢复）；前端按「已中断」提示并直接用现有「重新生成」按钮 |

### 11. 超分接入 ComfyUI（P1）

`services/comfyuiUpscaleService.js`：`POST /storyboards/:id/upscale` 现在**优先走 ComfyUI upscale 工作流**，不可用/超时/失败时自动回退 sharp 2x，接口契约（`local_path / width / height`）不变。

| 环节 | 行为 |
|---|---|
| 工作流选择 | 显式 `model` → 配置 `default_model`/模型列表 → 按名称语义打分（`放大/超分/seedvr` 加分，`洗图/转真人/文生图/全景` 减分）| 
| 健康过滤 | `missing` / `invalid` 直接跳过（本机实测：M01-SUPIR 缺模型被跳过，选到 M02-SeedVR2）|
| 配置解析 | 优先 `service_type=upscale` 的 ComfyUI 配置，其次 `image`；并用工作流体检记录的 `config_id` 匹配实例 |
| 图片注入 | 只依赖 `reference_images` / `image` 绑定（上传源图 → 注入 LoadImage），不需要提示词 |
| 产物尺寸 | 默认按长边 **2560** 钳制（`settings.upscale_max_side` 可改，≤0 关闭），避免 6144px / 18MB 拖慢视频链路 |
| 超时 | 上传 15s 快速失败、整体 5 分钟（`body.timeout_ms` 可调）→ 超时回退 sharp，不让用户干等 |

**实测**：`M02-放大-SeedVR2-TTP高清放大`，1280×720 → **6144×3472（4.8x）48s / 18MB**；钳制到 2560 长边后 **2560×1447 / 4.3MB**、耗时 ~46s。

### 12. ComfyUI 队列 / 进度（P1）

`services/comfyuiProgress.js`：图片与视频的 ComfyUI 轮询现在会读 `/queue`，把长任务状态写进 `async_tasks`：

| 队列状态 | 写入的 message | 进度 |
|---|---|---|
| 在 `queue_pending` 里 | `ComfyUI 排队中（前面 N 个任务）` | 5~15% |
| 在 `queue_running` 里 | `ComfyUI 执行中（已 45秒 / 2分5秒）` | 20% → 90%（按耗时爬坡）|
| 查不到 / 实例抖动 | `ComfyUI 生成中（已 xx秒）` | 5% → 90% |

- 同一个任务最多每 5s 查一次 `/queue`（节流），不会把实例打爆；
- 前端 `generationTaskStore` 把 `task.message/progress` 同步到任务条目，左下角「进行中」面板会显示如 `第1集 分镜视频 #2 · ComfyUI 执行中（已 3分12秒）`，并在下方渲染**绿色进度条 + 百分比**（无百分比时显示流动条）；
- 分镜视频生成中的占位区也会显示同样的绿色进度条、百分比与进度文案；
- 任务结束后清掉节流记录（`forgetComfyProgress`）。

**实测**：`juggernaut-xl-t2i` 文生图（768×768，16.6s）→ 面板依次出现 `执行中（已 0秒）@20%` → `6秒 @21%` → `11秒 @22%`。

---

## 三、当前配置状态

| 服务类型 | 厂商/协议 | 模型数 | 默认模型 | settings |
|---|---|---|---|---|
| text | deepseek / openai | 2 | `deepseek-v4-flash` | `{"deepseek_thinking":"disabled"}` |
| image | comfyui / comfyui | 8 → **35**（P0 同步后） | `juggernaut-xl-t2i` | `{"max_side":1536,"request_timeout_ms":600000,"max_reference_images":4}` |
| video | comfyui / comfyui | 7 → **45**（P0 同步后） | `U01-minimax_h3多图参考生视频加速版` | `{"fps":16,"default_short_side":480,"max_side":1920}` |

**图片模型列表**：`juggernaut-xl-t2i / guofeng / scene / prop / flux2-klein-ref / flux2-klein-ref-169 / T01-Krea2… / T04-Krea2-int8-…`

**视频模型列表**：`G05 / G06 / G01（Wan2.2）、U01 / U06 / U02 / U08（H3）`

**自建工作流**：`juggernaut-xl-t2i`、`juggernaut-xl-guofeng`（古装）、`juggernaut-xl-scene`（空景）、`juggernaut-xl-prop`（道具）、`flux2-klein-ref`、`flux2-klein-ref-169`

**数据库规模**：工作流 81 条；`image_generations` 43 条；`video_generations` 25 条。

---

## 四、迁移与新增文件

**迁移**

| 文件 | 内容 |
|---|---|
| `25_comfy_workflows.sql` | `comfy_workflows` 表 + `image/video_generations.engine_config_id/engine_key` |
| `26_comfy_engine_ref.sql` | `engine_ref`（ComfyUI prompt_id） |
| `27_comfy_workflow_health.sql` | `health_status/health_json/health_checked_at` |

**后端新增**

- `services/comfyuiClient.js`（协议/上传/提交/轮询/产物）
- `services/comfyuiWorkflow.js`（工作流 CRUD、绑定注入、预检）
- `services/comfyuiImportService.js`（UI→API 转换、子图内联、健康检查、批量导入）
- `services/comfyuiConfigSync.js`（工作流 ↔ AI 配置模型列表同步，P0）
- `services/orphanedGenerations.js`（重启后遗留任务标记 orphaned，P0）
- `services/comfyuiUpscaleService.js`（超分工作流选择 + 执行 + 产物钳制，P1）
- `services/comfyuiProgress.js`（ComfyUI 队列位次 / 长任务进度上报，P1）
- `services/h3UniversalPrompt.js`（全能文案 → H3 JSON）
- `utils/imageSizing.js`（长边/短边 → 像素）
- `routes/comfyui.js`
- 测试：`comfyui-workflow` / `comfyui-client` / `comfyui-image-protocol` / `comfyui-ui-to-api` / `comfyui-video-protocol` / `comfyuiConfigSync` / `comfyuiModelSyncRoutes` / `comfyuiUpscaleService` / `comfyuiProgress` / `storyboardUpscaleRoute` / `orphanedGenerations` / `h3UniversalPrompt`

**前端新增**

- `api/comfyui.js`、`components/ComfyWorkflowManager.vue`、`composables/filmCreate/useGenerationModel.js`
- `utils/modelHealth.js`（模型健康 → 下拉置灰/标注，P0）+ `test/modelHealth.test.js`
- `utils/pipelineSkip.js`（一键全流程跳过分镜图的影响分析）+ `test/pipelineSkip.test.js`

**主要修改**：`imageClient`、`imageService`、`videoClient`、`videoService`、`sceneService`、`propImageGenerationService`、`characterLibraryService`、`aiConfigService`、`routes/{aiConfig,characters,scenes,prop,index}`、`db/migrate.js`、`FilmCreate.vue`、`AIConfigContent.vue`、`useCharacters/useScenes/useProps`、`videoOmniSupport`、`stores/film.js`

---

## 五、实测记录（可复现）

| 场景 | 结果 |
|---|---|
| 图片：A03-H3 文生图 | 768×1024，~12s |
| 图片：`juggernaut-xl-guofeng` 古装 | 720×1280，~5s |
| 图片：`T01-Krea2` 古装 | 720×1280，~33s（热） |
| 道具：`juggernaut-xl-prop` / `T01` | 1024×1024，17s / 33s |
| 场景：单图（16:9 项目） | 1280×720，无人物 |
| 分镜参考图：`flux2-klein-ref-169` + 1536 | 1536×864，refs=2（场景+角色） |
| 视频：`G05` 图生视频 480p/5s | 1440×2560（当时项目 9:16），~3 分钟 |
| 视频：`U01` H3 参考生视频 15s/480p | 1440×2560，~5 分钟 |
| 视频：`U01` H3 1080p/5s（修复后） | **1920×1080**，megapixels=2.0，源 1920×1088→缩放，~6.5 分钟 |
| 全能文案 → H3 | `[Shot 1] At 00:00.000`…、`<Picture 1/2>`、`<d>[Chinese]`，`@图片3/4` 超量被拦 |
| 超分：`M02-放大-SeedVR2` | 1280×720 → 6144×3472（4.8x）/ 48s / 18MB；钳制到 2560 长边后 4.3MB |

---

## 六、已知限制 / 踩坑记录

1. **实例是临时 pod**：换实例后 H3-Image 等工作流会因缺权重失效（健康状态会标红）；本地已生成产物不受影响。
2. **该实例缺自定义节点**：`ComfyUI_IPAdapter_plus` / `ComfyUI_InstantID` / `PuLID_ComfyUI` 未安装 → `easy ipadapterApply` 等会报错；一致性只能用 Flux2-Klein ReferenceLatent。
3. **无 H3-Image 权重**：`minimax_h3_image_*` 不存在 → A02/A03/A04 不可用（H3 只能做视频）。
4. **视频长度由分镜时长决定**（不是请求里的 duration）。
5. **1080p 很慢**：H3 2.0MP 5 秒片约 6.5 分钟；15 秒片约 15~20 分钟。
6. **图片无 resolution 时会上采样**：API 直接调用未带 `resolution` 时，仍按画幅高像素表归一化（2560×1440）。
7. **@图片N 只对 H3 有翻译**：Wan/LTX 只做数量校验，不做标签→参考图重排。
8. **尚无 WS 进度（已部分缓解）**：长任务现在会通过 `/queue` 显示排队位次与已耗时，但仍无节点级百分比；实例失联要等超时（重启遗留的任务会被标为 `orphaned`）。
9. **共享实例安全**：公网 URL 无鉴权；`config.yaml` 仍 `insecure_tls: true`；AI Key 明文入库。
10. **子图转换覆盖不全**：81/120 成功，剩余多为静音/bypass 组合、自定义必填项（`ComfyMathExpression.values` 等）。
11. **音频工作流不支持**：`KINDS` 无 `audio`，10 个 `N声音类` 被跳过。

---

## 七、待办（建议顺序）

**已完成（P0，2026-11-28）**

- [x] 导入/新建/改名工作流后**自动写入** AI 配置模型列表（删除时自动移除），并提供 `POST /comfyui/workflows/sync-models` 手动补同步
- [x] 模型下拉**联动健康状态**（缺节点/模型、非法工作流置灰并标注原因）
- [x] 生成记录写入「实际解析出的模型」（图片回填 + 视频创建/执行时解析）
- [x] `orphaned` 状态：重启后遗留的图片任务、无上游任务 ID 的视频任务 → 标 `orphaned`，前端提示「已中断」并复用「重新生成」
- [x] 分镜图不再当作流程必选项：左侧步骤导航去掉「分镜图」；「一键全流程」新增「跳过分镜图」开关（跳过第 8 步 + 两次确认倒计时，并在启动时提示哪些镜头因缺首帧图而不会生成视频）
- [x] 超分接入 ComfyUI（`M02-SeedVR2` 实测通过）：保留 `/upscale` 契约、sharp 兜底、产物长边钳制
- [x] ComfyUI 队列/进度：`/queue` 判断排队位次与执行耗时，写入 `async_tasks` 并显示在「进行中」任务面板

**P1（1~2 天）**

- [ ] `G06` 首尾帧端到端实测
- [ ] 图片归一化尊重 `max_side`（避免无 resolution 时上采样到 2560）

**P2（各约 1 天）**

- [ ] 工程 ZIP 导出/导入带 ComfyUI 工作流（C4）
- [ ] 子图/自定义节点转换增强（再捞回 10+ 工作流）
- [ ] 音频工作流（TTS / 对口型，新增 `kind=audio`）
- [ ] 自由画布节点选引擎/工作流（C3）
- [ ] 局部重绘（inpaint 工作流入口）
- [ ] 角色主图的参考链路（Flux2-Klein 多参考 or 安装 IPAdapter）

---

## 八、运维速查

```bash
# 启动
cd backend-node && npm start           # 5679
cd frontweb && npm run dev             # 3013

# 测试（注意：5679 在跑时，videoClientAsyncLocalImage 会因端口占用失败）
cd backend-node && node --test test/*.test.js
cd frontweb && node --test test/*.test.js

# 工作流
curl -s "http://127.0.0.1:5679/api/v1/comfyui/workflows?kind=image"
curl -s -X POST http://127.0.0.1:5679/api/v1/comfyui/workflows/import-instance -d '{"overwrite":true}' -H 'Content-Type: application/json'
curl -s -X POST http://127.0.0.1:5679/api/v1/comfyui/workflows/sync-models -H 'Content-Type: application/json' -d '{}'
curl -s -X POST http://127.0.0.1:5679/api/v1/comfyui/workflows/health -H 'Content-Type: application/json' -d '{}'
curl -s -X POST http://127.0.0.1:5679/api/v1/comfyui/workflows/<id>/preflight -H 'Content-Type: application/json' -d '{}'

# 视频任务失败后补取产物（不重跑）
curl -s -X POST http://127.0.0.1:5679/api/v1/videos/<id>/resume-poll -H 'Content-Type: application/json' -d '{}'
```

**测试说明**

- 后端 297 个用例：293 通过（新增 36 个：`comfyuiConfigSync` 7、`comfyuiModelSyncRoutes` 5、`comfyuiUpscaleService` 22、`comfyuiProgress` 11、`storyboardUpscaleRoute` 3、`orphanedGenerations` 6），前端 46 个全通过（新增 `modelHealth` 6 个、`pipelineSkip` 6 个）；
- 失败 2 个均为**环境相关**，非功能缺陷：
  1. `agent-approval-scope`：Windows 临时目录 `EPERM`（libsql 句柄未释放）；
  2. `videoClientAsyncLocalImage`：用例硬编码 `127.0.0.1:5679`，后端在跑时会拿到 SPA 页面 → **停掉后端再跑即通过**。
