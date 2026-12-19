# 分镜视频自动质检与迭代优化（runbook）

> 适用：《亡羊补牢》episode 11（drama_id=7，episode_id=11），镜头 #6–#32（#21 已删除）。
> 状态文件：`.dsh/automation/video-qa/state.json`
> 辅助脚本：`backend-node/scripts/video-qa.js`、`backend-node/scripts/video-qa-audio.py`
> 触发方式：**手动**（自动化任务页点 **Run now**，或本会话直接说「继续视频质检」）。不要在未要求时开启定时触发。

## 1. 目标与硬规则

1. 每次运行只处理 `state.currentShotNumber` 指向的**一个分镜**。用户指定了镜头编号时，先切换目标：
   ```powershell
   node backend-node/scripts/video-qa.js select --number 6
   ```
   通过后把 `currentShotNumber` 推进到 `state.queue` 的下一个镜号并结束本轮；不要在同一个
   run 里顺手生成下一镜（避免无人值守时连续烧钱）。用户明确说「连续跑」时除外。
2. 质检目标：**提示词 ↔ 视频一致，无明显错误**。重点看人物、道具、场景、动作/结果、镜头时长、
   画外音/对白、音效、配乐。
3. 不通过必须定位原因：优先修**提示词生成逻辑**（代码 + 测试），其次修**本镜文案**，最后才动
   参考图/资产。修完必须重新生成、重新质检。单镜最多 3 次生成尝试；仍失败则把 `state.status`
   置为 `blocked`，把原因写清楚并汇报，不要继续下一镜。
4. **每次重新生成视频（不管通过与否）完成后，必须立刻重新提取这一镜的尾帧，绑定到下一镜的布局
   参考**。这是硬规则：
   - 用 `submit --wait` 或 `wait` 会自动执行（见第 3 节）；
   - 若用其他方式等待完成，完成后必须手动 `link-tail --storyboard <本镜 storyboard id>`；
   - 通过 `link-tail` 后确认下一镜的 `first_frame_image_id` 已更新，新尾帧不带黑边。
   - 当前镜未通过质检时，也不能生成下一镜；尾帧照样先刷新，下次重新生成后再刷新一次。
5. 视频通过质检后才允许推进。第 4 节给出把结果写回 state 的方式。

## 2. 环境与文件

- 后端：`http://localhost:5679`（健康检查 `GET /health`），前端：`http://localhost:3013`。
- 代码改动后需要重启后端才生效（`npm run dev` 不 watch）：
  ```powershell
  # 找到 5679 的 PID
  netstat -ano | Select-String ':5679\s+.*LISTENING'
  taskkill /PID <pid> /F
  cd backend-node; npm run dev   # 作为后台 job 启动
  ```
  启动后确认 `GET /health` 返回 `{"status":"ok",...}`。重启前后不要有正在处理中的视频生成；
  如果有，等它完成或稍后 `wait`/`resume-poll`，否则任务会卡在 processing。
- 数据库：`backend-node/data/drama_generator.db`；storage 根：`backend-node/data/storage`。
- 视觉模型未配置（只有文本模型），所以画面质检由 agent 用 `ffmpeg_storyboard`/`ffmpeg_frames`
  抽帧后 `read_image` 查看；声音用 `video-qa-audio.py`（ffmpeg 频谱 + 本地 Whisper
  `.tmp-inspect/whisper-base`，可通过 `VIDEO_QA_WHISPER_MODEL` 覆盖）。
- 自动化状态：`.dsh/automation/video-qa/state.json`，关键字段：
  `currentShotNumber/currentStoryboardId/queue/shots[number]`（`status/attempts/history/lastVerdict`）、
  `maxAttemptsPerShot=3`、`status`（idle/running/blocked/completed）。
- 产物和审计：`.dsh/qa/`（提示词前后对比、帧/频谱、ASR 结果、提交结果）。

## 3. 每一镜的标准流程

把 `<SB>` 换成这一镜的 storyboard id，`<N>` 换成镜号。先读 state 确认当前镜头和是否已有
`processing` 视频。

### 3.1 读现状

```powershell
node backend-node/scripts/video-qa.js state --storyboard <SB>
node backend-node/scripts/video-qa.js packet --storyboard <SB> > .dsh/qa/packet_<SB>.json
```
> PowerShell 的 `>` 可能写 UTF-16；读取时注意编码。更稳的是用
> `cmd /c "node backend-node\scripts\video-qa.js packet --storyboard <SB> > .dsh\qa\packet_<SB>.json"`，
> 或直接看终端输出。

`packet` 包含：提示词（`universalSegmentText`/`promptSubmitted`）、H3 英文稿
（`h3PromptEnglish`）、参考槽位与参考图顺序（`refs`，`@图片N` 必须和它对应）、
`prevStoryboard/nextStoryboard`、`bridge`（上一镜尾帧布局参考）、最新视频记录。
先确认：
- 参考图槽位顺序：bridge（若 `linkTailPrev=1`）→ 场景 → 角色（造型优先）→ 道具 → 角色额外图；
- `first_frame_image_id` 是否来自**上一镜当前最新成片**的末帧（不是旧的/失败的成片）；
- 是否有 `processing` 视频：有就先 `wait`，不要重复提交。

### 3.2 检查提示词（生成前）

看 `universalSegmentText` 和 `h3PromptEnglish`，逐项确认：

1. 第 1–3 行模板完整（画面风格、分镜数、@图片1 布局参考/环境/人物绑定说明）。
2. `分镜N： T秒:` 的秒数之和必须等于本镜 `duration`；没有把总时长平均分而牺牲动作。
3. 每个 `@图片N` 都指向正确对象，人数/道具数量正确；动作和 `result` 是**可拍到的具体动作**，
   不是抽象的「声浪/气氛」；最后一个姿势要写清楚（H3 会停在最后一个状态）。
4. 无对白镜头写「无对白」；有对白时必须保留原文并让 H3 包成 `<d>[Chinese] ...</d>`。
5. 有 `配乐：` 行且不是「无配乐」→ H3 的 `non_diegetic_music` 不能是 `N/A`；
   「无配乐」必须变成 `N/A`；音效行不能进分镜正文。
   音效/配乐最好单独成行；即使被写在同一行句尾（如「无对白。音效：… 配乐：…」），
   `h3UniversalPrompt.parseSegmentText` 现在也会先拆出来，避免 H3 把提示文字念出来。
6. 场景图里有和独立道具冲突的物件时（例如场景图是吊钟、道具参考是落地大钟），文案要明确
   「同一口 @图片N 大钟仍在原地，不要换成木架吊钟」；H3 规则里已有「道具参考优先于场景图」。
7. 水印/字幕/提示词文字不能进入画面；`无对白` 时 H3 的 `overall_soundscape` 必须有 `No voices.`
   且正文不能出现中文提示描述（英文稿里 `<d>` 外无中文）。
8. 人物重复/多画人：文案写「画面里只有 @图片X 一个人」；H3 的 summary 已有「每个角色只出现一次」。
   若上一镜尾帧里有人物身体局部，bridge 规则会把它归到同一角色，不能看成第二人。
   **重要**：`h3_prompt_override` 存在时，生成直接使用覆盖内容，不会用最新 UST 自动转换。
   改完 UST 必须同步改/清除覆盖（`{"h3_prompt_override": null}`），否则视频会和当前提示词
   对不上。2026-12-17 第6镜就出现过一次：用户改了 UST 为“后仰/轻颤”，覆盖里仍是旧的
   “拍扁薄饼”，188 实际按旧覆盖生成，必须发现并纠正。
9. H3 缓存是否新鲜：`h3PromptEnglish` 的时间/内容和当前文案一致；不放心时
   ```powershell
   node backend-node/scripts/video-qa.js clear-h3 --storyboard <SB>
   node backend-node/scripts/video-qa.js update-prompt --storyboard <SB> --file .dsh/qa/<同文案>.json
   ```
   等几秒后再看 `state`/`packet`，确认 `MUSIC` 不是 N/A、规则生效。
10. 改了生成逻辑（`h3UniversalPrompt.js`/`videoClient.js` 等）后：先跑相关测试、重启后端，再清缓存重建。
    ```powershell
    cd backend-node
    node --test --test-isolation=none test/h3UniversalPrompt.test.js test/universalSegmentPromptQuality.test.js test/h3-prompt-format.test.js test/h3SubjectRefRepair.test.js
    ```
    沙箱里 `node --test` 默认会 spawn EPERM，用 `--test-isolation=none`。

### 3.3 判断“最新视频是否是在当前文案下生成的”

- 若最新 `completed` 视频是在最近一次修改文案/参考图/H3 规则之前生成的 → 必须重新生成。
- 若已有 `processing` 视频 → `wait --storyboard <SB> --video-id <id>`，不要重复提交；等完再质检。
- 否则直接生成并等待：
  ```powershell
  node backend-node/scripts/video-qa.js submit --storyboard <SB> --wait --timeout-sec 900
  ```
  - 成功完成后 helper **自动**重新抽尾帧并绑定下一镜（`linkTail` 字段），失败会写明原因。
  - 只想等已有任务：`node backend-node/scripts/video-qa.js wait --storyboard <SB> [--video-id <id>]`。
  - 不想自动抽尾帧时加 `--no-link-tail`，但按本 runbook 的硬规则不要加。
  - 手动抽尾帧：`node backend-node/scripts/video-qa.js link-tail --storyboard <SB>`。
- Helper 的请求与前端「每镜一生成、衔接上一镜尾帧」一致；生成前确认 `bridge` 是上一镜最新成片的末帧。

### 3.4 检查新视频（画面 + 声音）

**画面**
- 抽帧总览（DSH 工具）：`ffmpeg_storyboard` 对视频输出 12 格（或 `ffmpeg_frames` 按时间点抽单帧），
  再用 `read_image` 查看。重点检查：
  - 镜头切点是否与 `[Shot N] At 00:0X.000` 一致（各 beat 秒数）；
  - 人物身份/数量（不能多画/少画/串脸）、服装；
  - 道具形状/材质/数量/位置，场景是否与 @图片2 一致（尤其上一镜的落地大钟不能被换成场景图吊钟）；
  - 每个 beat 的动作、结果、最后姿势是否都出现（如「拍扁的薄饼贴钟」「瓦片弹起落回」「大黄竖耳」）；
  - 构图/景别/运镜是否符合；黑边、条幅、分屏、参考图拼图、白底/纯色背景是否有；
  - 画面里是否有不应出现的文字/字幕/水印。
- 必做：`ffmpeg_probe` 看时长、分辨率、帧率、是否有音轨。标准是 1280x720、24fps、时长与分镜一致、
  无黑边。
- 与上一镜尾帧/首帧对比：第一帧是否接得上（用 `read_image` 看 `bridge` 和视频第 0 帧）。

**声音**
```powershell
python backend-node/scripts/video-qa-audio.py --video "<abs-path-to-new-mp4>" --outdir .dsh/qa/audio_<id>
```
读 `audio-qa.json` + 看 `spectrogram.png`：
- ASR：无对白镜头不应出现可辨识台词/提示词朗读（Whisper 对纯音乐可能出现「字幕制作作曲」这类幻听，
  需结合提示词、频谱和口型判断；不能只凭 ASR 一句话定性）；有对白镜头核对台词内容/时间点。
- 响度：`volume.meanDb/maxDb` 不应静音/削波（例如 max > 0 dB 明显异常）；RMS 时间线能看出
  钟声、瓦片、音乐的大致位置。
- 音效：钟声是否在锤击时刻、瓦片声是否在第二拍；配乐是否存在（若提示词要求了配乐）。
- 有音频流且时长≈视频时长；音频异常要按生成问题记录并重来。

**保存证据**：把新视频 id、抽帧图、音频报告路径、缺陷/通过结论记到 `.dsh/qa/` 与 state 的
`shots[number].history`。

### 3.5 不通过 → 定位与修复

按原因归类处理（从小改动到大改动）：

| 现象 | 判断 | 处理 |
| --- | --- | --- |
| 提示词本身写错/抽象/漏了结果/秒数不符 | 文案问题 | 用 `update-prompt --file <json>` 只改 `universal_segment_text`（或 `h3_prompt_override`）；保持模板头、`@图片N`、秒数和总时长。改完刷新 H3 缓存并重新生成 |
| H3 英文稿丢了细节/配乐/规则，或缓存过期 | **提示词生成逻辑**问题 | 修 `backend-node/src/services/videoClient.js`（`rewriteH3BodyEnglish`/`assembleH3Prompt`/`resolveH3EnglishSubmitted`/`refreshH3EnglishCache`）或 `h3UniversalPrompt.js`；加回归测试；重启后端；clear-h3 后重建缓存 |
| 同一角色画了两个 | H3 规则 + 文案 | 确认 summary 的「每个角色只出现一次」在；文案加「画面里只有 @图片X 一个人，不要出现第二个…」；检查 bridge 图里是否有额外人物/肢体的歧义 |
| 场景图与道具冲突（吊钟 vs 落地大钟） | 参考资产/规则 | H3 已有「道具参考优先」；文案写「同一口 @图片X 大钟仍在原地，不要换成木架吊钟」；若仍反复出现，考虑重新生成不含该道具的场景参考图（需要用户同意，可能另计费用） |
| 上一镜/下一镜接不上、站位跳 | 尾帧参考 | `link-tail --storyboard <上一镜id>` 重抽；确认上一镜成片是最新的、尾帧没有黑边；不要再加 `--no-link-tail` |
| 白底/纯色背景 | 画风设定图词进入视频 | 检查戏剧 `metadata.style_prompt_*` 里是否含「全身像/纯色背景/白底」；`sanitizeVideoStyleText` 会拦；修项目画风文本 |
| 黑边/分辨率不一致 | 视频规格 | `ffmpeg_probe` 看是否 1280x720；`videoService` 已做归一化；尾帧由 `tailFrameLinkService` 裁边；确认实际文件 |
| 画面读提示词/多出旁白 | 英文稿混入中文或音效行进了正文 | 看 H3 英文稿 `<d>` 外有无中文/提示文本；`No voices` 是否存在；必要时清缓存重写；参考 `h3SubjectRefRepair` 标签规范 |
| 时长不对/切镜点错 | 秒数或 H3 时间戳 | 文案秒数之和 = duration；重新生成 H3 cache，检查 `[Shot N] At` |
| 参考图被拼进视频 | H3 规则 | summary/subject_definitions 已有禁止复刻分格；确认用的是 H3 参考生成模式且工作流没有把角色设定图当首帧 |

改完必须重新生成并在 state 里记录，**不要只改提示词就宣布通过**。

### 3.6 通过或达到上限

- 最多 `state.maxAttemptsPerShot`（3）次生成尝试/镜。超过仍不通过：`state.status='blocked'`，
  `shots[number].status='blocked'`，把缺陷、已尝试修复、需要用户决策的点（如换参考图/花费用）
  写进 state 和最终汇报；不要推进到下一镜。
- 通过后：`shots[number].status='passed'`、`lastVerdict='pass'`；`currentShotNumber` 推进到
  `state.queue` 下一个镜号，`currentStoryboardId` 同步；`state.status='idle'`。
  若 queue 已走完，`state.status='completed'`。
- 每次运行结束在汇报里写清：镜号、videoGenId、结论、缺陷与修复、尾帧是否重新绑定（下一镜 id）。

状态更新可以用 Node 一行脚本（示例，按实际结果改字段）：
```powershell
node -e "const fs=require('fs');const p='.dsh/automation/video-qa/state.json';const s=JSON.parse(fs.readFileSync(p,'utf8'));const n=String(s.currentShotNumber);const sh=s.shots[n];sh.history=sh.history||[];sh.history.push({at:new Date().toISOString(),videoGenId:184,verdict:'fail',defects:['第二拍把落地大钟换成吊钟'],fixes:['H3 道具参考优先 + 文案写明同一口大钟']});sh.lastVideoGenId=184;sh.lastVerdict='fail';sh.attempts=(sh.attempts||0)+1;sh.status='failed';s.updatedAt=new Date().toISOString();fs.writeFileSync(p,JSON.stringify(s,null,2)+'\n','utf8');"
```
通过后推进镜号时，同样要更新 `currentShotNumber/currentStoryboardId/status`，并把 `queue` 里已存在
的下一镜 `shots` 记录保持/创建。

## 4. 快捷命令表

```powershell
# 目标与状态
node backend-node/scripts/video-qa.js select --number <N>      # 用户指定镜头编号
node backend-node/scripts/video-qa.js state --storyboard <SB>
node backend-node/scripts/video-qa.js packet --storyboard <SB>            # 输出为 JSON 文本
node backend-node/scripts/video-qa.js prepare --storyboard <SB>         # 提交请求体预览
# 提示词
node backend-node/scripts/video-qa.js update-prompt --storyboard <SB> --file .dsh/qa/fix.json
node backend-node/scripts/video-qa.js clear-h3 --storyboard <SB>
# 生成 / 等待（成功自动抽尾帧绑定下一镜）
node backend-node/scripts/video-qa.js submit --storyboard <SB> --wait --timeout-sec 900
node backend-node/scripts/video-qa.js wait --storyboard <SB> [--video-id <id>]
node backend-node/scripts/video-qa.js link-tail --storyboard <SB>       # 显式重抽尾帧
# 音频
python backend-node/scripts/video-qa-audio.py --video "<abs mp4>" --outdir .dsh/qa/audio_<id>
# 健康检查
curl.exe -s http://localhost:5679/health
```

`update-prompt` 的 JSON 只允许
`video_prompt`/`universal_segment_text`/`h3_prompt_override`/`polished_prompt` 四个字段；
必须 UTF-8（无 BOM 也可以）；写的是**完整新文案**，不是 diff。

## 5. 本项目的已知问题与已落地修复（2026-12-17）

1. **H3 把已请求的配乐丢掉**：英文化模型把 `配乐：低音弦乐…` 写成 `N/A`。
   - 已修 `videoClient.js`：`draftMusic` 传入英文化；`assembleH3Prompt` 用 `resolveH3Music`
     在 rewritten 为 N/A/空时回退到文案的 `non_diegetic_music`；英文化 prompt 明确禁止把
     `CURRENT_MUSIC` 改写成 N/A。
   - 同步修 `refreshH3EnglishCache`/`resolveH3EnglishSubmitted` 传递 `draftMusic`。
   - 测试：`universalSegmentPromptQuality.test.js` 新增「N/A 也不能丢配乐」case；
     `h3UniversalPrompt.test.js` 覆盖「配乐：无配乐 → N/A」。
2. **「无配乐」被原样塞给 H3**：`h3UniversalPrompt.js` 的 `parseSegmentText` 现在把
   `无配乐/none/N/A…` 统一成空，最终写 `N/A`。
3. **场景参考图里的道具覆盖独立道具参考**（本集场景图是吊钟，道具参考是落地大钟）：
   - `h3UniversalPrompt.js` 已把上一镜布局参考（`<Picture 1>`）写成**主连续性参考**（场景布局、
     光影方向、机位侧、人物站位、道具落位），不再只是“软参考”。
   - environment 定义明确：场景参考只用于建筑/固定陈设/材质/光线；**可移动道具若自己有参考图，
     场景图里那个不同形态/位置的版本必须忽略**；道具参考决定形状/材质/颜色，布局参考决定落位。
   - summary/retention 同步说明；每镜文案仍写「同一口大钟仍在原地，不要换成木架吊钟」。
   - 测试覆盖：`h3RefSlots.test.js`、`h3UniversalPrompt.test.js`。
4. **上一镜尾帧黑边**：`tailFrameLinkService.cropBlackBarsFromImage` 提取后裁黑边再写入下一镜；
   每次重新生成后都要 `link-tail`。
5. **角色被画成两个**：H3 summary 已有「每个角色只出现一次」；上一镜尾帧里人物/手部归属同一角色，
   不是第二人。必要时文案显式写「画面里只有 @图片X 一个人」。
6. **设定图词进入视频导致白底**：项目画风去掉「全身像，纯色背景」；`videoStyleSanitize` 过滤；
   H3 环境必须作为每拍背景。
7. **视频提示词被 H3 朗读/多旁白**：英文重写禁止 `<d>` 外中文、无对白写 `No voices.`；
   标签修复 `repairH3SubjectRefs` 把范围内 `<Subject N>` 规范回 `<Picture N>`。
8. **视频黑边/尺寸不一致**：`videoService` 归一化（偏差小 scale+crop，偏差大 pad）；`ffprobe`
   验收为 1280x720。
9. **分镜超额生成**：批量续写已按剧本末尾停止（与视频质检无关，但避免 queue 出现不存在的镜头）。
10. **2026-12-17 第6镜（id 519）质检案例（最终成片 video 188）**：
    - 旧提示词 2s+3s，第二拍把落地大钟换成场景图里的木架吊钟，第一拍没有「拍扁贴钟」，
      第二拍没有瓦片弹起；H3 配乐 N/A。
    - 一轮轮生成与用户手动改写：182/183/184/185/186/187/188/189/190。最终选用 **video 188**
      （夜晚光线一致、落地大钟保留、阿溜被震后退/抵钟发抖、无第二个阿溜），并把它设为
      第6镜主视频；189（第二拍跳白天、无后仰）和 190（无后仰踉跄）淘汰。
    - 最终当前 UST/覆盖为：两分拍 3s+2s + 夜晚冷白月光 + 砸钟后后仰踉跄/后背抵钟/勉强撑住轻颤；
      H3 覆盖里锁死「只能有 @图片5 落地大钟，不能出现场景图的木架吊钟」和「大黄全四足圆胖」。
    - 最终尾帧：从 188 重新抽取 `image 216`（media/images/tailframe_519_to_520_1797494845923.jpg，
      1280x720，无黑边），绑定第7镜（storyboard 520）；尾帧是抽帧后的新图，不是旧的 213/214/215。
    - 残余小项（不阻塞）：大黄仍略偏立耳柯基样（H3 对三视图犬参考还原有限）；屋脊瓦片动作在
      总览里不如文案明显；如要严格复刻大黄外观，需要重做犬的单图参考（需用户同意/图片费用）。
    - 当前自动化状态：`currentShotNumber=7, currentStoryboardId=520`，`shots["6"].status="passed"`。
      详细历史以 state 的 `shots["6"].history` 与 `.dsh/qa/` 为准。
11. **场景图与道具持续冲突时的兜底（单镜 H3 覆盖）**：
    - 若加强通用规则后视频仍被场景图里的吊钟带偏，可在单镜设置 `h3_prompt_override`（Ref2VA 六段
      JSON 字符串）。在 `subject_definitions` / `summary` / `detailed_description` 明确：
      「场景图里的吊钟和木架不存在；本视频唯一的大钟是 @图片5 的落地大钟」；同时用外观锚点锁住
      角色（例如大黄保持圆滚滚短胖金毛垂耳小狗，只是耳朵受惊竖起）。
    - 写入方式：`node backend-node/scripts/video-qa.js update-prompt --storyboard <SB> --file <json>`
      （JSON 文件里放 `{"h3_prompt_override":"<六段JSON字符串>"}`）。提交日志应出现
      「使用手工覆盖的 H3 提示词」。前端 H3 对话框保存的是六段可读文本；2026-12-17 起
      `videoClient.normalizeH3OverrideText` 会在提交前把可读六段/三字段文本转成 JSON，
      两种来源都可用（JSON 更明确）。不要只改可读文本却以为模型收到的是 JSON：先看提交日志。
    - 覆盖是临时兜底；根治应重新生成不含冲突道具的场景参考图（需用户同意，可能产生图片生成费用）。
12. **单镜连续镜头折中方案**：
    - 若同一镜内切点（如第1拍砸钟、第2拍瓦片+狗）反复把落地大钟换成场景图的吊钟，可把该镜
      文案改成一个连续定镜，用「0-2秒：… 2-5秒：…」写在一段里（总时长仍等于 duration），
      配合强 H3 覆盖；这样模型没有切点可“重新搭景”，实测第6镜能稳定保留落地大钟。
    - 代价：不再是多个 `[Shot N]`，H3 的 summary 会变成 1 shot；仍要检查动作时间段、人物/道具/
      场景和声音。若用户要求分镜节拍必须硬切，就不要用折中方案。
    - 注意保留文案风格/参考绑定信息；若 UST 没有 `画面风格和类型:`、没有分镜行，H3 会按
      单镜头处理（`summary` 1 shot），项目风格仍从 drama 风格带入。
13. **H3 跳跃时间/光线（第二拍从夜变白天）**：
    - 2026-12-17 修：`videoClient.resolveH3RefContext` 现在带出 storyboard/scene 的 `time`，
      经 `timeOfDay` 传给 `h3UniversalPrompt`；夜→`night under cold moonlight`，并写入
      environment 定义、summary 和 detailed_description。新建/刷新 H3 缓存后才生效；
      旧缓存会按 canonical 变更自动重建。第7镜预览已验证含 night。
    - 若手工覆盖（h3_prompt_override）存在，时间注入不会进覆盖；覆盖文本也要同步写清时间。

## 6. 注意

- 不要再主动删分镜。历史删除审计在 `.dsh/deleted_storyboards_20261217.json`。
- 不要改 `frontweb` 里与本次质检无关的功能；只改提示词生成/质检相关逻辑，并配测试。
- 每次生成都会产生费用；避免在已有 completed 且匹配当前文案的视频上重复提交。
- 画面质检不要跳过抽帧/看参考图，声音质检不要跳过音频报告。
- 如果用户在 UI 里同时改了本镜文案/正在生成：先刷新 state/DB 看最新 `processing`/`completed`，
  不要覆盖用户的编辑；以最新成片和最新文案为准继续质检。
