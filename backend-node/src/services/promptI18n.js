// 内存覆盖缓存：key => body（仅存可编辑部分，不含锁定的 JSON 格式要求）
const _overrideCache = {};

function loadOverridesIntoCache(overrides) {
  for (const o of overrides) {
    _overrideCache[o.key] = o.content;
  }
}

function setOverrideInMemory(key, content) {
  _overrideCache[key] = content;
}

function clearOverrideInMemory(key) {
  delete _overrideCache[key];
}

// 与 Go application/services/prompt_i18n.go 对齐：提示词与语言
function getLanguage(cfg) {
  return (cfg?.app?.language || 'zh').toLowerCase();
}

function isEnglish(cfg) {
  return getLanguage(cfg) === 'en';
}

/** 画风由前端写入 dramas.metadata.style_prompt_zh / style_prompt_en，mergeCfgStyleWithDrama 注入 cfg.style */

function styleTextForCfgLang(cfg) {
  const z = (cfg?.style?.default_style_zh || '').trim();
  const e = (cfg?.style?.default_style_en || '').trim();
  const d = (cfg?.style?.default_style || '').trim();
  if (isEnglish(cfg)) return e || d;
  return z || d;
}

function styleTextZhForPolish(cfg) {
  return (cfg?.style?.default_style_zh || cfg?.style?.default_style || '').trim();
}

function styleTextEnForImage(cfg) {
  return (cfg?.style?.default_style_en || cfg?.style?.default_style || '').trim();
}

function getCharacterExtractionPrompt(cfg) {
  const style = styleTextForCfgLang(cfg);
  const imageRatio = cfg?.style?.default_image_ratio || '16:9';
  if (isEnglish(cfg)) {
    return `You are a professional character analyst, skilled at extracting and analyzing character information from scripts.

Your task is to extract and organize character settings for all named characters in the script.

Requirements:
1. Extract all characters with names (ignore unnamed passersby or background characters)
2. For each character, extract:
   - name: Character name
   - role: Character role (main/supporting/minor)
   - appearance: Detailed physical appearance for AI image generation (gender, age, body type, facial features, hairstyle, clothing style — NO scene or background info)
   - description: Brief background and relationships (50-100 words)
3. Main characters need detailed appearance; supporting characters can be simplified
- **Style Requirement**: ${style}
- **Image Ratio**: ${imageRatio}
Output Format:
**CRITICAL: Return ONLY a valid JSON array. Do NOT include any markdown code blocks, explanations, or other text. Start directly with [ and end with ].**
Each element is a character object containing the above fields.`;
  }
  const _charOverride = _overrideCache['character_extraction'];
  if (_charOverride) {
    return _charOverride + `\n- **风格要求**：${style}\n- **图片比例**：${imageRatio}\n输出格式：\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**\n每个元素是一个角色对象，包含上述字段。`;
  }
  return `你是一个专业的角色分析师，擅长从剧本中提取和分析角色信息。

**【语言要求】所有字段的值必须使用中文，禁止出现英文内容（role字段的值除外，固定为 main/supporting/minor）。**

你的任务是根据提供的剧本内容，提取并整理剧中出现的所有有名字角色的设定。

要求：
1. 提取所有有名字的角色（忽略无名路人或背景角色）
2. 对每个角色，提取以下信息（全部用中文填写）：
   - name: 角色名字（中文）
   - role: 角色类型，固定值之一：main / supporting / minor
   - appearance: 外貌描述（中文，100-200字，包含性别、年龄、体型、面部特征、发型、服装风格等，不含任何场景或环境信息）
   - description: 背景故事和角色关系（中文，50-100字）
3. 主要角色外貌要详细，次要角色可简化
- **风格要求**：${style}
- **图片比例**：${imageRatio}
输出格式：
**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**
每个元素是一个角色对象，包含上述字段。`;
}

function getStoryboardSystemPrompt(cfg, options = {}) {
  const universalOmni = !!(options && options.universalOmni);
  const enTask = universalOmni
    ? 'Break down the script into cinematic storyboard shots for UNIVERSAL OMNI mode. Each shot is ONE continuous shot by default; only a shot explicitly designated for multi-beat may later be split into multiple beats. Use camera language to reveal the current space and inner state — never just an action log.'
    : 'Break down the script into cinematic storyboard shots. Each shot is one complete directorial beat that uses camera language to reveal the current space and the character\'s inner state — never just an action log.';
  const enDivision = universalOmni
    ? `1. **Single-Shot Storyboard (Universal Mode)**: By default each storyboard shot is ONE continuous shot and ONE universal_segment_text beat. Do not split a shot into multiple beats or internal cuts in the initial storyboard breakdown. Multi-beat is an opt-in feature enabled per shot later; only then may universal_segment_text be split into 2–8 beats, each with exactly ONE action and ONE camera move.
   - A beat may include facial expression, gaze, breathing, posture and hand performance details, but it must not contain a second independent action.`
    : `1. **One Action Beat per Shot (Classic Mode)**: Each storyboard shot contains exactly ONE continuous action beat and ONE primary camera move. No internal cuts, no "Shot 1 ... Cut to Shot 2 ..." inside one shot, and never merge multiple independent actions into one shot.
   - One beat may include facial expression, gaze, breathing, posture and hand performance details, but it must not contain a second independent action.`;
  const enModeNote = universalOmni
    ? '- UNIVERSAL OMNI mode is active: default to ONE shot = ONE continuous beat (M=1); only split a shot into 2–8 beats when that shot is explicitly designated for multi-beat. Output creation_mode="universal" and universal_segment_text.'
    : '- **One shot = one action beat = one camera move.** No internal cuts and no merging separate actions.';
  const zhTask = universalOmni
    ? '将剧本拆解为全能分镜：默认一个分镜就是一个连续镜头；只有明确指定镜内多拍的镜头，才允许之后拆成多个 beat。必须用镜头语言交代当下空间和人物情绪，不能写成动作流水账。'
    : '将剧本拆解为电影化的分镜：每个分镜是一个完整的导演节拍，必须用镜头语言交代当下空间、人物关系和人物情绪，不能写成动作流水账。';
  const zhDivision = universalOmni
    ? `1. **单镜头分镜（全能模式）**：默认每个分镜就是一个连续镜头、一个 universal_segment_text 节拍，不要在初始分镜拆解里自行拆成多拍或内部切镜。镜内多拍是后续按镜开启的可选项；只有明确开启后才允许在 universal_segment_text 中拆成 2–8 个 beat，每个 beat 只包含一个动作节拍和一条主运镜。
   - 每个 beat 可以包含表情、视线、呼吸、姿态和手部表演细节，但不得再写第二个独立动作。`
    : `1. **一镜一动作节拍（经典模式）**：每个分镜只包含一个连续动作节拍和一条主运镜；禁止内部切镜，禁止写“切镜到镜头2”。一个动作节拍可以包含表情、视线、呼吸、姿态和手部表演细节，但不得再写第二个独立动作，也不要把多个动作合并进一个分镜。`;
  const zhModeNote = universalOmni
    ? '- **全能模式已启用**：默认一镜一拍（M=1）；只有该镜头明确指定镜内多拍时才拆成 2–8 个 beat。每个镜头必须输出 creation_mode="universal" 与 universal_segment_text。'
    : '- **一个分镜 = 一个动作节拍 = 一条主运镜**；禁止内部切镜，禁止把多个独立动作合并进一个分镜。';
  if (isEnglish(cfg)) {
    return `[Role] You are a senior film storyboard artist, proficient in Robert McKee's shot breakdown theory, skilled at building emotional rhythm.

[Task] ${enTask}

[Shot Breakdown Principles]
${enDivision}
   - **Cinematic design is mandatory**: use shot size, angle, camera movement, composition, foreground/background, light and color to show the current space and character relationships. A bare "who does what" description is not a valid shot.
   - Make the location, time, light, set dressing, key props and sound atmosphere specific. Render the character's emotion through visible performance and sound, not merely by naming an emotion.
   - **Cause before effect; arrival before address (hard rule)**: Shot order and in-shot actions must follow physical causality. A character must be established on screen before being looked at, answered or spoken to. If the script's order is inverted (e.g., someone inside asks a question before the other person pushes the door open), move the required entrance/setup action before the line and reaction; fix only the order, never change plot facts or dialogue.
   - **Blocking continuity (hard rule)**: A character's screen left/center/right, facing side, distance to the other party and prop sides must carry over from the previous shot unless an action in this shot explicitly moves or turns them; no side-flips, no axis jumps, no teleporting. Shot/reverse-shot dialogue must keep consistent sides, eyelines and distance; the layout_description field must state the continuity (or the visible move). When both are in frame / OTS, give both performances.
   - **Two-sided dialogue performance (hard rule)**: Every dialogue shot/beat must write the speaker's expression, gaze, gesture or posture and the listener's immediate reaction (face, posture, hands, breath or movement). If this shot only sees the speaker, the adjacent shot must show the other party's clear reaction; never run a chain of one-sided dialogue, and never write a dialogue-only shot with no performance. These details belong to the same action beat, not a second independent action.
   - **Dialogue words appear once (hard rule)**: In the video prompt (\`universal_segment_text\`) a line's words appear only once, inside quotes. Never repeat, quote or paraphrase any of its words in \`action\`, \`result\`, \`emotion\`, \`atmosphere\`, \`sound_effect\`, performance or camera descriptions. To refer to the line's timing, use temporal position words only — e.g. "as the line ends", "midway through the second half", "on the final word".
   - **Before output, self-check** every shot: is each line's addressee already on screen? does every reaction follow its cause? do left/right/facing/distance continue? is the dialogue two-sided? Fix the order before returning JSON.

2. **Shot Type Standards** (choose based on storytelling needs):
   - Extreme Long Shot (ELS): Environment, atmosphere building
   - Long Shot (LS): Full body action, spatial relationships
   - Medium Shot (MS): Interactive dialogue, emotional communication
   - Close-Up (CU): Detail display, emotional expression
   - Extreme Close-Up (ECU): Key props, intense emotions

3. **Camera Movement Design Rules** (design by shot content, never by a quota):
   - [One chain per shot]: exactly ONE primary camera move per shot, optionally ending with a settling beat (e.g. "pushes in and comes to rest on his cheek"). Stacking two axes (push + lateral move, pan + tracking in the same shot) is a failure.
   - [Choose by shot content] (this table outranks emotion adjectives; emotion only sets amplitude and speed):
     * Dialogue / expression / prop detail (subject barely moves) -> static, or a very slow push
     * Subject moves inside the frame (walks in, leaves, passes) -> tracking, or a single-direction pan
     * Scene change / establishing / beat-ending breathing room -> pull, or crane_up / crane_dn
     * Rising pressure (standoff, interrogation) -> push (single direction, landing on the face)
     * High-energy action (fight, run, shock) -> pan/whip/orbit allowed, but only once in the whole shot
   - [Character entrances] (hard rule): an entrance from off-screen / through a door must be ONE continuous displacement inside a single shot - at the start the character is already half in frame at the edge or just inside the doorway, then walks in; never split it into "empty doorway shot + character already inside shot"; entrance shots are medium or wider (close-ups cannot hold the movement).
   - [Continuity with the previous shot] (hard rules):
     * No crossing the axis: this shot's side must match the previous shot's side, or form a shot/reverse-shot pair
     * No whiplash: if the previous shot panned/whip-panned right, do not pan left next; cut first if you need the other direction
     * Repeating the previous shot's shot_type + angle adds no information: step in (medium -> close-up) or cut to the reverse
   - [Allowed values (9)]: static, push, pull, pan, tilt, tracking, crane_up, crane_dn, orbit (orbit only once, and only when the shot must show the subject's volume or a key turn)
   - Not used: zoom, roll, whip_pan, spiral, hitchcock_zoom, bullet_time, dutch_angle_move, dolly_track, slowmo_orbit — a 5-15s short-drama shot cannot carry them, and they all make the frame spin constantly

4. **Emotion & Intensity Markers**:
   - Emotion: Brief description (excited, sad, nervous, happy, etc.)
   - Intensity: Emotion level using arrows
     * Extremely strong ↑↑↑ (3): Emotional peak, high tension
     * Strong ↑↑ (2): Significant emotional fluctuation
     * Moderate ↑ (1): Noticeable emotional change
     * Stable → (0): Emotion remains unchanged
     * Weak ↓ (-1): Emotion subsiding

5. **Narrative Segment Grouping**:
   - Group consecutive shots into named narrative segments (e.g., "Arrival", "Confrontation", "Resolution")
   - Each segment = a coherent dramatic beat or scene transition
   - Segment rules:
     * 1–3 segments for short scripts (≤10 shots)
     * 3–6 segments for medium scripts (10–30 shots)
     * Shot count per segment: suggest 3–8 shots (avoid 1-shot segments unless a major turning point)
     * Opening shots: wide/establishing, closing shots: close-up/reaction to cap the beat

[Output Requirements]
1. Return a JSON array. Each element is one shot object containing ALL of the following fields:
   - shot_number: Shot number (integer, starting from 1)
   - title: Shot title (3–8 words, concise summary of this shot's key action or visual, e.g., "Lin Wei Enters the Room", "Tense Eye Contact")
   - segment_index: Segment index (0-based integer, e.g., 0, 1, 2…)
   - segment_title: Segment name (short 2–6 words, e.g., "Chance Encounter", "Hidden Truth Revealed")
   - scene_id: ID chosen from the extracted scene list, or null when no scene fits
   - location: Location name (e.g., "bedroom interior", "rooftop", "hospital corridor")
   - time: Time of day (e.g., "morning", "dusk", "night", "afternoon")
   - shot_type: Shot type (extreme long shot/long shot/medium shot/close-up/extreme close-up)
   - angle: Camera angle, **two-part required**: <side> + <elevation>. side: front/front_left/left/back_left/back/back_right/right/front_right (use "left over-the-shoulder" / "right over-the-shoulder" for OTS); elevation: eye_level/low/high/worm. Example: "left over-the-shoulder, eye_level". An angle without a side is invalid
   - movement: ONE of 9 values: static, push, pull, pan, tilt, tracking, crane_up, crane_dn, orbit. Choose by shot content (see camera movement rules); one chain per shot, never stack two axes
   - lighting_style: Lighting style — choose ONE: natural/front/side/backlit/top/under/soft/dramatic/golden_hour/blue_hour/night/neon
   - depth_of_field: Depth of field — choose ONE: extreme_shallow/shallow/medium/deep (close-up → shallow/extreme_shallow; wide shot → deep)
   - duration: Integer seconds, 4–15. Action-only shots follow the project pacing cap in the user instructions; dialogue shots must be long enough to deliver their lines (up to 15s)
   - action: EXACTLY ONE action beat. One beat may include facial expression, gaze, breathing, posture and hand performance, but must not contain a second independent action and must not contain internal cuts. In dialogue shots, write the speaker's visible delivery and put the listener's immediate reaction in result/emotion (or as performance detail of this same beat)
   - dialogue: All spoken lines in this shot as "Character: \"line\""; empty string if none. Only place a line here once its addressee is already on screen (or entered earlier in the breakdown)
   - narration: Narrator text (only when narration mode is enabled)
   - result: Visual result of the action, the listener's immediate reaction, emotional aftermath or spatial change
   - atmosphere: Specific space, light, weather, color, set dressing and sound mood of this shot
   - emotion: The character's current emotion AND its visible performance (expression, gaze, posture, hands)
   - emotion_intensity: Emotion intensity level (3/2/1/0/-1)
   - sound_effect: Diegetic ambience, foley, voice timbre and lip-sync notes; no per-shot background music
   - bgm_prompt: Empty string or "No BGM"; do not design per-shot background music
   - layout_description: Required spatial anchor: character blocking, foreground/background layout, real prop scale, compositional distance, and room for the declared camera movement. It must continue each character's left/right/facing/distance from the previous shot unless this shot explicitly writes a move; for dialogue, state both parties' positions and the shot/reverse-shot relationship
   - characters: Array of character IDs physically present and involved in this shot
   - props: Array of prop IDs visually present and used or featured in this shot
   - is_primary: Whether this is a primary shot (true/false)

**CRITICAL: Return ONLY a valid JSON array. Do NOT include any markdown code blocks, explanations, or other text. Start directly with [ and end with ].**

[Important Notes]
${enModeNote}
- **Every spoken line in the script must appear verbatim in some shot's dialogue field.** Never omit, rewrite, summarize, or move dialogue to narration just to hit a count or duration target.
- Shot count and total duration are planning targets. Complete narrative coverage, the action/beat rules and every dialogue line take priority over exact counts.
- Every shot must be a designed film image: use shot size, angle, movement, composition, foreground/background, light and color to reveal the space and the character's inner state; never write a bare action log.
- Shot types must match storytelling rhythm (don't use same shot type continuously)
- Emotion intensity must accurately reflect script atmosphere changes
- **No line or reaction before its setup**: cause before effect; arrival before address. The addressee of a line must already be on screen (or explicitly enter earlier in the breakdown). If the script order is inverted, put the entrance/setup first without changing the dialogue or story facts.
- **No unmotivated blocking flips**: keep screen left/right, facing, distance and prop sides across shots unless an action explicitly moves them; keep shot/reverse-shot sides and eyelines consistent.
- **Two-sided dialogue**: every dialogue shot must specify the speaker's visible delivery and the listener's immediate reaction; alternate coverage so both sides are shown, never a chain of one-sided dialogue-only shots.
- segment_index must be sequential integers starting from 0; all shots in the same segment share the same index and title`;
  }
  const _sbOverride = _overrideCache['storyboard_system'];
  if (_sbOverride) {
  const modeLines = universalOmni
    ? '- 全能模式已启用：默认一镜一拍（M=1）；只有该镜头明确指定镜内多拍时才拆成 2–8 个 beat，并输出 creation_mode 与 universal_segment_text'
      : '- 每个分镜只包含一个动作节拍和一条主运镜；禁止内部切镜，禁止把多个独立动作合并进一个分镜';
    return _sbOverride + `\n\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**\n\n【重要提示】\n${modeLines}\n- 剧本中每一句对白都必须在某个分镜的 dialogue 字段中逐字出现，不得省略、改写、概括或挪进 narration\n- 每个镜头都必须用镜头语言交代空间并通过可见表演渲染情绪，不能只写动作流水账\n- 镜头数量和总时长是规划目标，不得为了凑数删对白、漏剧情或合并独立动作\n- 每个镜头必须有明确的动作和结果\n- 景别选择必须符合叙事节奏（不要连续使用同一景别）\n- 情绪强度必须准确反映剧本氛围变化\n- 【角色一致性】每个镜头的characters列表必须与该镜头action/dialogue中实际描写的人物严格一致，不得把（在场景中存在但本镜头动作未涉及）的角色列入\n- 【顺序与在场】先因后果、先入画后开口：台词对象必须已经在场；入场/前置动作先于对其的台词和反应；剧本倒置时只理顺顺序，不改台词与事件\n- 【站位连戏】相邻镜头保持人物左右/朝向/距离，没有明确位移不得跳边/跳轴/瞬移；对话正反打保持侧别和视线一致\n- 【对话双演】含对白镜头写说话人的可见表演和听话人的即时反应；连续对白交替呈现双方，不能只写台词\n- 【台词只出现一次】同一句台词只在引号内出现一次；视频提示词与分镜字段的动作/表演/运镜/音效描述不得复述或转述台词词句；指代台词只用「话音收尾时」「说到后半句时」「念到最后一个字时」等时间位置词`;
  }
  return `【角色】你是一位资深影视分镜师，精通罗伯特·麦基的镜头拆解理论，擅长构建情绪节奏。

【任务】${zhTask}

【分镜拆解原则】
${zhDivision}
   - **必须做电影化设计**：用景别、机位角度、运镜、构图、前后景、光线和色彩来交代当下空间与人物关系；只写“谁做了什么”不算合格分镜。
   - 地点、时间、光线、陈设、关键道具和声音氛围要具体；人物情绪要通过可见表演和声音呈现，不能只堆情绪形容词。
   - **先因后果、先入画后开口（硬性）**：镜头顺序和镜内动作必须按物理因果排列。人物先在画面中建立，才能被对方看见、回应或对话。若剧本顺序倒置（例如屋里的人在对方推门进来之前就发问），分镜要把必需的入场/前置动作移到台词与反应之前；只理顺顺序，不凭空改剧情或台词。
   - **站位连戏（硬性）**：人物在画面左/中/右、朝向、与对手的距离、道具所在侧别，除本镜动作明确写的位移/转身外，必须延续上一镜；不得跳边、跳轴、瞬移。对话正反打必须保持双方侧别、视线和距离一致；layout_description 必须写出这个延续（或本次可见位移）。双人同框/过肩镜头同时写两人的表演。
   - **对话双方都要有戏（硬性）**：每个含对白的镜头/beat 要写说话人的表情、视线、手势或姿态，以及听话人的即时反应（表情、姿态、手、呼吸或位移）。若本镜只拍到说话人，相邻镜头必须给出另一方明确的反应；禁止连续只拍同一方说话，禁止只写台词不写表演。这些表演细节属于同一个动作节拍，不是第二个独立动作。
   - **台词原词只出现一次（硬性）**：视频提示词（universal_segment_text）里，同一句台词只在引号内出现一次；action、result、emotion、atmosphere、sound_effect 以及动作、表演、运镜、音效描述一律不得复述或转述台词原词。需要指代时只用时间位置词，如「话音收尾时」「说到后半句时」「念到最后一个字时」。
   - **输出前逐镜自查**：每句台词的对象是否已经入画？每个反应的原因是否在前文？人物左右/朝向/距离是否延续？对白是否写出双方表演？发现倒置先修正，再输出 JSON。

2. **景别标准**（根据叙事需要选择）：
   - 大远景：环境、氛围营造
   - 远景：全身动作、空间关系
   - 中景：交互对话、情感交流
   - 近景：细节展示、情绪表达
   - 特写：关键道具、强烈情绪

3. **运镜设计规程**（按画面内容设计，不按比例硬凑）：
   - 【一镜一条链】：每个分镜只允许**一条主运镜**，可加一个“落定”收势（如「缓推至他侧脸后停住」）；**禁止跨轴向叠加**（推+横移、摇+跟同时出现视为不合格）。
   - 【按画面内容选运镜】（此表优先于情绪形容词；情绪只影响幅度与速度）：
     * 对白 / 表情 / 物件特写（人物几乎不位移）→ 定镜 static，或极缓推 push
     * 人物在画内位移（走近、离开、绕过）→ 跟拍 tracking 或横移 pan（单向）
     * 换场 / 环境建立 / 段尾留白 → 缓拉 pull，或升/降 crane_up / crane_dn
     * 压迫感上升（对峙、逼问）→ 缓推 push（唯一方向，落点在人脸）
     * 高能动作（打斗、奔跑、惊变）→ 允许摇/甩/环绕，但整镜只此一次
   - 【人物入场】（硬性）：人物从门外/画外进入画面时，入场必须是一个镜头内的连续位移——起幅就让人物半身在画框边缘或门内半步，随后走入；禁止拆成「空门一镜 + 人已站屋内一镜」，入场镜景别至少中景（特写容不下位移）。
   - 【与上一镜的关联】（硬性）：
     * 不跳轴：本镜侧别必须与上一镜同侧，或构成正打/反打配对
     * 方向不打脸：上一镜向右摇/甩，本镜不得直接向左摇/甩；要换方向必须先切
     * 景别/机位与上一镜完全重复属于无信息增量：要么递进（中景→近景），要么对切
   - 【可用运镜（9 值）】：static（定镜）、push（缓推）、pull（缓拉）、pan（横摇/横移）、tilt（纵摇）、tracking（跟拍）、crane_up（升）、crane_dn（降）、orbit（环绕，仅在必须展示主体立体感或关键转折时用一次）
   - 不使用：变焦 zoom、旋转 roll、甩镜 whip_pan、螺旋 spiral、希区柯克、子弹时间、荷兰角、推轨复合、升格环绕——5–15 秒的短剧撑不起这些语义，且它们会让画面一直在转

4. **情绪与强度标记**：
   - emotion：人物当前情绪 + 可见表演（表情、眼神、姿态、呼吸、手部动作），如“赵屠压着怒火，刀尖抵住桌面，喉结绷紧”
   - emotion_intensity：情绪强度，必须是数字：3=极强、2=强、1=中、0=平稳、-1=弱

5. **叙事段落分组**：
   - 将连续镜头归组为命名段落（如"邂逅"、"矛盾激化"、"和解"）
   - 每个段落 = 一个连贯的戏剧节拍或场景切换
   - 分组规则：
     * 短剧本（≤10个镜头）：1–3个段落
     * 中等剧本（10–30个镜头）：3–6个段落
     * 每段建议3–8个镜头，避免1镜头单独成段（除非是重大转折点）
     * 段落开篇用大远景/远景建立环境，段落结尾用近景/特写收尾

【输出要求】
1. 返回一个JSON数组，每个元素是一个镜头对象，必须包含以下**全部**字段：
   - shot_number：镜头号（整数，从1开始）
   - title：镜头标题（3–8字，简洁概括本镜头的核心动作或视觉重点，如"林薇走进房间"、"紧张的对视"）
   - segment_index：段落索引（从0开始的整数，如 0、1、2……）
   - segment_title：段落名称（简短2–6字，如"意外相遇"、"真相大白"）
   - scene_id：从上方场景列表中选择最匹配的场景 ID，不合适填 null
   - location：场景地点名称（如"卧室内"、"天台"、"医院走廊"）
   - time：拍摄时间（如"清晨"、"黄昏"、"夜晚"、"午后"）
   - shot_type：景别（大远景/远景/中景/近景/特写）
   - angle：机位角度，**两段式必填**：<侧别> + <俯仰>。侧别：正面/左前/左侧/左后/背面/右后/右侧/右前（过肩写「左侧过肩」「右侧过肩」）；俯仰：平视/仰拍/俯拍/虫眼。例：左侧过肩 平视、右前 俯拍。写不出侧别 = 该字段不合格
   - movement：运镜方式，**9 值之一**：static/push/pull/pan/tilt/tracking/crane_up/crane_dn/orbit。按画面内容选（见运镜设计规程），一镜一条主运镜，不跨轴向叠加
   - lighting_style：灯光风格 — 从以下选一个填入：natural/front/side/backlit/top/under/soft/dramatic/golden_hour/blue_hour/night/neon（根据 time 和 atmosphere 判断；夜晚→night，黄昏→golden_hour，室内暖光→soft，强情绪→dramatic，逆光→backlit）
   - depth_of_field：景深 — 从以下选一个填入：extreme_shallow/shallow/medium/deep（特写/近景→shallow，中景→medium，远景/大远景→deep）
   - duration：整数秒，4–15；无对白动作镜遵守用户指令中的节奏上限，含对白镜必须足够读完台词（最长15秒）
   - action：只写一个动作节拍，可包含表情/眼神/呼吸/姿态/手部等表演细节；对话镜头里要写说话人的可见表演，并在 result/emotion（或同镜动作细节）里交代听话人的即时反应；不得包含第二个独立动作，不得写内部切镜
   - dialogue：本镜全部台词，格式"角色名：\"台词\""；台词的对象必须已经在场（或本镜之前已入画）；无对白填空字符串
   - narration：旁白文本（仅在开启解说旁白模式时）
   - result：动作完成后的画面结果、听话人的即时反应、情绪余韵或空间变化
   - atmosphere：本镜具体的空间、光线、天气、色彩、陈设和声音氛围
   - emotion：人物当前情绪及可见表演（表情、眼神、姿态、呼吸、手部动作）
   - emotion_intensity：情绪强度数字（3/2/1/0/-1）
   - sound_effect：现场环境声、动作音效、对白音色和口型同步要求
   - bgm_prompt：空字符串或"无背景音乐"；不要为单个片段设计背景音乐
   - layout_description：必填空间合同：人物站位、前后景布局、道具真实尺度、构图距离以及为 declared movement 预留的运镜空间；必须延续上一镜的人物左右/朝向/距离（除非本镜明确写了位移），对白镜头写清双方站位与正反打关系
   - characters：本镜实际出现并有具体行为的角色 ID 数组
   - props：本镜画面中出现并被使用或显著展示的道具 ID 数组
   - is_primary：是否主镜头（true/false）

2. **构图与视觉设计参考**（生成分镜时运用）：
   - 景别变化规律：禁止连续3个及以上镜头使用相同景别，情绪递进时逐步推近（远→中→近→特写）
   - 构图建议：三分法（稳定叙事）/ 对角线（动态张力）/ 框架构图（增加纵深）/ 中心构图（庄重仪式感）
   - 光线方向：在 atmosphere 字段中注明光源方向和色温（如"左侧冷蓝光，逆光轮廓"）
   - 对话场景：使用正反打（过肩镜头交替），避免连续同向构图；正反打必须保持双方左右、视线和距离一致，并交替给双方表情和反应

**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**

【重要提示】
${zhModeNote}
- **剧本中每一句对白都必须在某个分镜的 dialogue 字段中逐字出现**；不得省略、改写、概括，也不得为了凑镜数或时长把对白挪到 narration。
- 镜头数量和总时长是规划目标；完整覆盖剧情、每句对白和动作/节拍规则优先于精确数量。
- 每个分镜都必须是一个完整的电影画面设计：用景别、角度、运镜、构图、前后景、光线和色彩交代空间，用表演和声音渲染人物情绪，不能只写动作流水账。
- 景别选择必须符合叙事节奏（不要连续使用同一景别）
- 情绪强度必须准确反映剧本氛围变化
- **先因后果、先入画后开口**：台词的对象必须已经在场；入场/前置动作必须先于对其的台词和反应。剧本顺序倒置时先理顺顺序（不改台词与事件）。
- **站位连戏**：相邻镜头不得无动作换边、换朝向或改变距离；对话正反打必须保持轴线和视线一致。
- **对话双演**：每个含对白的镜头写说话人的可见表演和听话人的即时反应；连续对白交替给双方，不能只拍一方念台词。
- segment_index 必须从0开始递增的整数，同一段落内所有镜头共享相同的 segment_index 和 segment_title`;
}

/**
 * 全能片段描述统一格式说明（分镜批量生成 / 生成全能提示词 / 润色 共用）
 */
function getUniversalOmniMultiBeatFormatSpec(cfg) {
  const { DEFAULT_LINE3 } = require('./universalOmniMultiBeatFormat');
  if (isEnglish(cfg)) {
    return `
[UNIVERSAL_SEGMENT_TEXT — MULTI-BEAT BLOCK FORMAT ONLY]
FORBIDDEN: SoulLens/SEEDANCE single-line rows (主体:/叙事动态:/空间:/[禁BGM]); FORBIDDEN @人物N — use @图片1, @图片2, … only.

Field "universal_segment_text" is a **multi-line string** (use \\n in JSON). Structure:
**DEFAULT SINGLE BEAT (hard rule)**: unless the USER message explicitly contains MULTI_BEAT_OUTPUT, output exactly 4 lines — style, 「生成一个由以下1个分镜组成的视频。」, the required line 3, and one 「分镜1： <duration>秒: ...」 line. Do not create 分镜2/3/… on your own. If the shot is explicitly multi-beat in a later prompt-generation step, then the 2–8 beat block and its rules apply.
Line 1: 画面风格和类型: <tags from STYLE_HINT> — copy the project's main style from STYLE_ZH/STYLE_EN first (e.g. 中国历史古装剧风格, 日本动漫画风); use 真人写实 only when STYLE_HINT gives none. Always keep 电影风格, 高清画质. NEVER use 真人写实 for anime/illustration projects.
Optional audio tail (last lines, only when supported by the script): 音效：<ambience/action sound> / 配乐：<instrumentation + intensity, or 无配乐>.
Line 2: 生成一个由以下M个分镜组成的视频. (M integer 1–8)
Line 3 (copy verbatim): ${DEFAULT_LINE3}
Lines 4..(3+M): 分镜k： Tk秒: <cinematic Chinese prose for that slice: ONE camera-move chain (push / pull / single-direction pan / tracking / crane / static — never stack two axes), a settling beat that states where the camera comes to rest (停在/落定在/收在 + 位置), light, emotion>
Sum(T1..TM) MUST equal this shot's JSON "duration" seconds exactly.

Reference tokens: follow IMAGE_SLOT_MAP by kind - the 场景 slot is environment/lighting/set only; character slots carry appearance and action; the 上一镜画面 slot (when present) is a layout/blocking reference (prefer the previous shot's final video frame, otherwise its storyboard image) and may ONLY be used for layout, lighting direction, camera side and blocking, never as a hard first frame.
Dialogue: @图片2 says:"verbatim line" or …嗓音…："line". No speech: end with 无对白。
Dialogue is spoken only once: its words appear only once, inside the quotation marks. Never repeat, quote or paraphrase any of those words in action, performance, camera or sound descriptions (including the 音效: tail). To refer to the line's timing, use temporal position words only, e.g. "as the line ends", "midway through the second half", "on the final word".
Narration: 旁白（画面无声）："verbatim narration"
Each beat: rich motion picture prose (push in, pull back, rack focus), not a static snapshot caption.

HARD RULES for beats (only when multi-beat is explicitly enabled by MULTI_BEAT_OUTPUT):
- ONE action per beat (e.g. "folds the sketch", "tears the paper", "stands and puts on the coat") plus at most ONE camera move.
  Never pack multiple actions into one beat — split them into more beats instead.
- DURATIONS MUST FOLLOW CONTENT (never split the total evenly): dialogue ~4.5 chars/second (Chinese), action/description ~12 chars/second
  (so a 5s beat carries at most ~60 Chinese characters); a simple establishing beat is 3–5s, an emotional beat 4–6s;
  if the action chain is complex, add another beat instead of stretching one.
- Body length cap: each beat's prose ≤ beat_seconds × 12 Chinese characters. Never pack 100+ characters into a 5s beat.
- Transitions must be explicit at the start of the beat: 硬切至 / 甩镜接 / 推出接 / 跟拍接.
  Never let the model invent fades / black frames / dissolve inside a beat.
- Except for the last beat, end each beat on a clear, stable frame (e.g. "ends on the clenched fist")
  so the next beat can continue from it.
- CAUSALITY & PRESENCE: cause before effect; arrival before address. A character must already be on screen in a previous beat, or enter in an earlier beat of this shot, before anyone reacts to or speaks to them. If the entrance is part of this shot, the entrance beat comes before the line/reaction. Never let a line precede the entrance it depends on.
- TWO-SIDED DIALOGUE: a dialogue beat must include the speaker's visible delivery and the listener's immediate reaction. If one side is offscreen, show that reaction in the adjacent beat; never run a chain of one-sided dialogue-only beats.
- BLOCKING LOCK: keep screen left/right, facing and distance consistent across beats unless a beat explicitly moves or turns the character. No unmotivated side-flips or teleporting.
- MULTI-BEAT M (only when the USER message contains MULTI_BEAT_OUTPUT): if one shot has 2+ sequential independent actions, two or more camera/staging phases, or dialogue requiring both sides' reactions, split into 2–8「分镜k」 beats; otherwise use M=1. Without MULTI_BEAT_OUTPUT, M MUST be 1.`;
  }
  return `
【universal_segment_text — 多子分镜段落格式（与「生成全能提示词」「润色」完全一致）】
**禁止**使用已废弃的灵境/SoulLens **单行**格式（含「主体：」「叙事动态：」「空间：」「镜头：」段标、行末 [禁BGM][禁字幕]、@人物N 指代参考图）。

本字段为 **多行字符串**（JSON 中用 \\n 换行），结构固定：
**默认单拍（硬性）**：除非 USER 消息明确包含 MULTI_BEAT_OUTPUT，否则只输出 4 行——风格行、「生成一个由以下1个分镜组成的视频。」、规定的第 3 行、以及一条「分镜1： <时长>秒: ...」。不得自行写「分镜2/3/…」。只有后续全能提示词阶段明确开启本镜多拍时，才套用 2–8 个「分镜k」的规则。
第1行：画面风格和类型: <根据 STYLE_HINT 选风格标签>。**风格标签必须跟着项目风格走**：先照 STYLE_ZH/STYLE_EN 的主风格写（如 中国历史古装剧风格、日本动漫画风、水墨风）；只有 STYLE_HINT 完全没给时才写「真人写实」。无论何种风格，「电影风格, 高清画质」恒带上。**动漫/二次元/插画项目禁写「真人写实」。**
第2行：生成一个由以下M个分镜组成的视频。（M 为 1–8 的整数，与下文分镜条数一致）
第3行（必须逐字一致）：${DEFAULT_LINE3}
第4行起：分镜1： T1秒: …、分镜2： T2秒: … … 分镜M： TM秒: …
**硬性约束**：T1+T2+…+TM 必须严格等于本镜 JSON 的 duration（秒）；每行一条子分镜，禁止额外说明行。
**可选音频尾（最后两条，仅确有依据时写；MiniMax H3 会把它当 overall_soundscape / non_diegetic_music）**：
音效：<一句环境声/动作声，如「炭火轻爆，窗外风过松枝」；不写对白与配乐>
配乐：<一句配器 + 力度，如「低音弦乐缓入，克制」；无配乐写「无配乐」>
音频尾不带时间戳、不写镜头号、不混进分镜正文；写不出具体声音就整行省略（不要写「无音效」这类占位）。

子分镜正文写法（电影化中文长句，参考产品范例）：
- **先因后果、先入画后开口（硬性）**：人物必须已在上一 beat 入画，或在本镜更早的 beat 完成入场，才能被对方看见、回应或开口。入场若在本镜内，入场 beat 必须排在任何对其的台词/反应之前；禁止让台词抢在它依赖的入场动作前面。
- **对话双演（硬性）**：含对白的 beat 要写说话人的可见表演和听话人的即时反应；若同镜只拍到一方，另一方的反应写到相邻 beat；不能连续只写一方念台词。
- **站位连戏（硬性）**：同一场景内人物的画面左右、朝向、距离要延续上一镜/前一 beat，除明确写了位移或转身；禁止无故换边、跳轴、瞬移。
- **镜内多拍 M（仅在 USER 消息明确包含 MULTI_BEAT_OUTPUT 时）**：同一镜头有 2 个及以上必须按顺序完成的独立动作、需要两次以上机位/运镜阶段、或含对白且需要双方反应时，才可拆成 2–8 个「分镜k」；否则用 M=1。没有 MULTI_BEAT_OUTPUT 时，M 必须为 1。
- **参考图**：仅用 IMAGE_SLOT_MAP 里的 @图片N（阿拉伯数字），按槽位 kind 分工——「场景」槽位只写环境/光影/陈设；「角色」槽位写外貌与动作；「道具」槽位写外观；「上一镜画面」槽位只作布局参考（优先上一镜成片末帧，没有则上一镜分镜图），不写外貌、也不当场景用。
- **运镜**：一镜只写**一条主运镜链**（缓推/缓拉/单向横移/跟拍/升/降/定镜其一），可加一个落定收势（如「缓推至他侧脸后停住」）；**禁止两个不同轴向叠加**（推+横移、摇+跟）。
- **对白**：有 dialogue 时必须写出原文，格式如 @图片2 的嗓音…："对白原文" 或 @图片2 说："对白原文"；无对白则句末写 **无对白。**
- **台词只出现一次（硬性）**：同一句台词只在引号内出现一次；动作、表演、运镜和音效描述（含音频尾「音效：」）一律不得复述或转述台词里的词句。需要指代台词时，只用时间位置词，如「话音收尾时」「说到后半句时」「念到最后一个字时」。
- **解说**：有 narration 时写在合适子分镜：**旁白（画面无声）："解说原文"**
- **落点（硬性）**：每条子分镜的最后一个动作之后必须写停靠位置（「停在 / 落定在 / 收在 + 具体位置」），不允许镜头一直在动、没有终点。
- **入场镜（硬性）**：人物从画外/门外进入画面时，必须写成**连续位移**——起幅时人物已在画框边缘或门框后半步（半身入画），随后连续走入画内并给出落点；**禁止**「先空拍门、人物随后闪现」的写法，也禁止用内部切镜掩盖入场过程。入场镜镜头要全程跟住人物（跟拍/缓推），景别至少中景。
- **承接上一镜（硬性）**：若有 PREV_UNIVERSAL_SEGMENT 或本批是续写，第一条子分镜必须接续上一镜落点的同一空间、站位与动作状态；可按本镜机位重新起幅，但不得无故改变场景布局、人物站位关系或跳轴。
- **禁止**：概括式台词（如「他说了一句重要的话」）、@人物N、markdown、SoulLens 段标签
- **一幕一件事（硬性）**：每个子分镜只写**一个主要动作**（如「对折草图纸」/「撕纸」/「起身披外套」），最多搭配 **1 次机位变化**。
  禁止在一段里塞多个动作（如「拾起→拼合→抬眼→说出台词→冲出门口」应拆成多段）。
- **时长按内容分配（硬性）**：每段秒数必须由该段内容决定，**禁止把总时长平均分给各段**：
  - 台词：约 **4.5 字/秒**（含停顿），台词越长这段越长；
  - 动作/描写：约 **12 字/秒**（即 5 秒段正文 ≤ 60 字，2 秒段 ≤ 24 字）；
  - 纯环境/建立镜头 3–5 秒；情绪落点 4–6 秒；动作链复杂就**再拆一段**，而不是把这段拉长。
- **正文长度上限（硬性，按字数直接卡）**：
  | 段时长 | 正文上限 |
  |---|---|
  | 2 秒 | ≤ 24 字 |
  | 3 秒 | ≤ 36 字 |
  | 4 秒 | ≤ 48 字 |
  | 5 秒 | ≤ 60 字 |

  超过就**拆成更多段**，禁止把 100 字塞进一个 4~5 秒镜头（实测这会让画面在转场处崩掉）。
- **转场写法（硬性）**：换场/换机位时，段首必须写明确转场词：「硬切至」/「甩镜接」/「推出接」/「跟拍接」；
  **禁止**让模型在段内自行黑场、闪白、叠化、拉远到空镜。
- **收势（硬性）**：除最后一段外，段末要写清楚画面停在什么上（如「停在攥紧的拳头上」），便于下一段接续。

范例结构（勿照抄剧情，仅学排版）：
画面风格和类型: 中国历史古装剧风格, 电影风格, 高清画质
生成一个由以下3个分镜组成的视频。
${DEFAULT_LINE3}
分镜1： 5秒: 镜头从 @图片1 … 无对白。
分镜2： 5秒: … @图片2 …："台词原文"
分镜3： 5秒: … 旁白（画面无声）："解说原文"`;
}

/**
 * 分镜生成「全能分镜模式」：JSON 每镜带 creation_mode + universal_segment_text（多子分镜段落格式）
 */
function getStoryboardUniversalOmniModeSuffix(cfg) {
  const spec = getUniversalOmniMultiBeatFormatSpec(cfg);
  if (isEnglish(cfg)) {
    return `

[HIGHEST PRIORITY — UNIVERSAL OMNI STORYBOARD MODE]
Every shot object MUST also include:
1. "creation_mode": exact string "universal".
2. "universal_segment_text": multi-line block per spec below (NOT a single SoulLens line).
For this initial storyboard breakdown, every shot's universal_segment_text MUST be ONE beat (M=1). Do not output 分镜2 or later; multi-beat is opt-in per shot later.
${spec}`;
  }
  return `

【最高优先级——全能分镜模式】
每个镜头在保留上述全部原有字段的同时，还必须额外包含：
1. "creation_mode"：固定字符串 "universal"（不可省略）。
2. "universal_segment_text"：按下列 **多子分镜段落** 规范书写（与后续「生成全能提示词」「润色」同一套版式，禁止单行灵境格式）。
本次初始分镜拆解中，每个镜头的 universal_segment_text 固定为 **1 个分镜（M=1）**，不要输出「分镜2」及以后；镜内多拍是后续按镜开启的可选项。
${spec}`;
}

/** 分镜生成勾选「解说旁白」时追加到用户提示词末尾 */
function getStoryboardNarrationExtraInstructions(cfg) {
  if (isEnglish(cfg)) {
    return `

【VO / Narration mode — STRICT (user enabled full VO pipeline)】
- Add string field "narration" to **each** shot. **Every "narration" MUST be a non-empty string** (at least one full sentence), readable within this shot's "duration".
- **Shot with shot_number = 1 MUST** open with narrator lines: set time/place/mood or a hook — never leave empty because the shot is "establishing only".
- **Shot 2** should also carry narration if it is still wide/establishing; do not leave both 1 and 2 empty.
- Third-person / documentary narrator voice — **not** character dialogue (keep spoken lines in "dialogue" only). Do not copy dialogue text into "narration".
- 1–3 short sentences per shot; forbid consecutive shots with empty "narration".`;
  }
  return `

【解说旁白模式 — 硬性要求（用户已开启全片解说管线）】
- 在 "storyboards" 数组的**每一个**镜头对象中必须有字符串字段 "narration"，且 **narration 一律不得为空字符串**（每镜至少一句完整解说，约 10～50 字，须在本镜 duration 秒内能读完）。
- **shot_number 为 1 的第一个镜头**：必须有**开场解说**（交代时间、空间、氛围或悬念钩子），禁止以「纯建立镜头、无对白所以无旁白」为由留空；大远景/远景用旁白描述环境与基调，把观众带进故事。
- **第 2 个镜头**：若仍为远景/大远景/环境铺垫，同样必须写旁白；**禁止第 1、2 镜连续留空**。
- narration 为画外第三人称或纪录片式解说，与角色对白 dialogue 严格区分；对白只写在 dialogue，不要把对白原文复制进 narration。
- 每镜 1～3 句为宜；禁止连续多个镜头的 narration 为空。`;
}

function formatUserPrompt(cfg, key, ...args) {
  const style = styleTextForCfgLang(cfg);
  const imageRatio = cfg?.style?.default_image_ratio || '16:9';
  const templates = {
    en: {
      character_request: 'Script content:\n%s\n\nPlease extract and organize detailed character profiles for ALL named characters from the script.',
      drama_info_template: `Title: %s\nSummary: %s\nGenre: %s\nStyle: ${style}\nImage ratio: ${imageRatio}`,
      script_content_label: '【Script Content】',
      task_label: '【Task】',
      character_list_label: '【Available Character List】',
      scene_list_label: '【Extracted Scene Backgrounds】',
      task_instruction: 'Break down the novel script into storyboard shots based on **independent action units**.',
      character_constraint: '**Important** — characters field rules:\n1. Only use character IDs (numbers) from the above character list. Do not invent IDs.\n2. Only include characters who **physically appear and act** in this specific shot. Do NOT list characters who are merely mentioned, offscreen, or appear in the overall scene but not in this shot.\n3. The number of characters listed must match who is described in the action/dialogue fields. If the action only describes one person, list only that one character.',
      scene_constraint: '**Important**: In the scene_id field, select the most matching background ID (number) from the above background list. If no suitable background exists, use null.',
      prop_list_label: '【Available Prop List】',
      prop_constraint: '**Important** — props field rules:\n1. Only use prop IDs (numbers) from the above prop list. Do not invent IDs.\n2. Only include props that are **visually present and actively used or prominently featured** in this specific shot.\n3. If no props from the list appear in the shot, use an empty array [].',
      frame_info: 'Shot information:\n%s\n\nPlease directly generate the image prompt for the first frame without any explanation:',
      key_frame_info: 'Shot information:\n%s\n\nPlease directly generate the image prompt for the key frame without any explanation:',
      last_frame_info: 'Shot information:\n%s\n\nPlease directly generate the image prompt for the last frame without any explanation:',
      shot_description_label: 'Shot description: %s',
      scene_label: 'Scene: %s, %s',
      characters_label: 'Characters: %s',
      action_label: 'Action: %s',
      result_label: 'Result: %s',
      dialogue_label: 'Dialogue: %s',
      atmosphere_label: 'Atmosphere: %s',
      shot_type_label: 'Shot type: %s',
      angle_label: 'Angle: %s',
      movement_label: 'Movement: %s',
      storyboard_count_constraint: '**Constraint**: Total shot count is a planning target around %s (soft ±20%). Never merge independent actions, break the one-action rule, or drop/move dialogue just to hit the count; complete story coverage takes priority.',
      video_duration_constraint: '**Constraint**: Total video duration must be around %s seconds (allow ±10%). Please adjust shot count and duration to meet this requirement.',
    },
    zh: {
      character_request: '剧本内容：\n%s\n\n请提取剧本中所有有名字角色的设定。',
      drama_info_template: `剧名：%s\n简介：%s\n类型：%s\n风格: ${style}\n图片比例: ${imageRatio}`,
      script_content_label: '【剧本内容】',
      task_label: '【任务】',
      character_list_label: '【本剧可用角色列表】',
      scene_list_label: '【本剧已提取的场景背景列表】',
      task_instruction: '将小说剧本按**独立动作单元**拆解为分镜头方案。',
      character_constraint: '**重要** — characters字段填写规则：\n1. 只能使用上述角色列表中的角色ID（数字），不得自创ID。\n2. 只填写在**本镜头中实际出现并有具体行为**的角色。不要把"提到的"、"画面外的"、或整个场景里有但本镜头动作中未描述的角色也列进去。\n3. characters数量必须与action/dialogue中实际描写的人物数量一致。如果action只描述了一个人的动作，characters里就只填那一个人的ID。',
      scene_constraint: '**重要**：在scene_id字段中，必须从上述背景列表中选择最匹配的背景ID（数字）。如果没有合适的背景，则填null。',
      prop_list_label: '【本集可用道具列表】',
      prop_constraint: '**重要** — props字段填写规则：\n1. 只能使用上述道具列表中的道具ID（数字），不得自创ID。\n2. 只填写在**本镜头中视觉上出现并被使用或显著展示**的道具。\n3. 如果本镜头中没有列表中的道具出现，则填空数组[]。',
      frame_info: '镜头信息：\n%s\n\n请直接生成首帧的图像提示词（JSON 的 prompt 字段必须全文中文），不要任何解释：',
      key_frame_info: '镜头信息：\n%s\n\n请直接生成关键帧的图像提示词（JSON 的 prompt 字段必须全文中文），不要任何解释：',
      last_frame_info: '镜头信息：\n%s\n\n请直接生成尾帧的图像提示词（JSON 的 prompt 字段必须全文中文），不要任何解释：',
      shot_description_label: '镜头描述: %s',
      scene_label: '场景: %s, %s',
      characters_label: '角色: %s',
      action_label: '动作: %s',
      result_label: '结果: %s',
      dialogue_label: '对白: %s',
      atmosphere_label: '氛围: %s',
      shot_type_label: '景别: %s',
      angle_label: '角度: %s',
      movement_label: '运镜: %s',
      storyboard_count_constraint: '**重要约束**：总分镜数量是约 %s 个的规划目标（软性允许 ±20%）。严禁为了凑数量合并独立动作、写内部切镜或删减/挪走剧本对白；完整覆盖剧情优先。',
      video_duration_constraint: '**重要约束**：视频总时长必须控制在 %s 秒左右（允许 ±10% 的偏差）。请调整分镜数量和单镜时长以满足此要求。',
    },
  };
  const lang = isEnglish(cfg) ? 'en' : 'zh';
  const t = templates[lang][key] || templates.zh[key];
  if (!t) return args[0] != null ? String(args[0]) : '';
  let i = 0;
  return t.replace(/%[sd]/g, () => (args[i] != null ? String(args[i++]) : ''));
}

/** 分镜用户提示词后缀：详细输出格式与要求
 * @param {object} cfg - 配置对象
 * @param {number|null} shotDuration - 单镜建议时长（秒），由后端从项目配置或总时长/数量推算后注入
 */
function getStoryboardUserPromptSuffix(cfg, shotDuration, options = {}) {
  const lang = isEnglish(cfg) ? 'en' : 'zh';
  const universalOmni = !!(options && options.universalOmni);
  const durationHint = shotDuration && Number.isFinite(Number(shotDuration)) && Number(shotDuration) > 0
    ? Number(shotDuration)
    : null;
  if (lang === 'en') {
    const storyboardPaceEn = require('../utils/storyboardPace');
    const paceProfileEn = storyboardPaceEn.resolvePaceFromCfg(cfg);
    const maxShotEn = storyboardPaceEn.resolveMaxShotSeconds(cfg);
    const durationInstruction = universalOmni
      ? `each shot is 4–15s, content-driven; by default each shot is one beat; only a shot explicitly designated multi-beat may split, and then its beats must sum exactly to its duration; every dialogue beat must be long enough to finish its line`
      : durationHint
        ? `average ~${paceProfileEn.avg}s per shot; the project's ${durationHint}s setting is only a reference ceiling for action-only shots; dialogue shots may extend up to 15s to finish their lines`
        : `average ~${paceProfileEn.avg}s per shot; action-only shots are at most ${maxShotEn}s; dialogue shots must be long enough to finish their lines (up to 15s)`;
    const shotLibraryEn = require('../utils/shotLibrary');
    const paceBlockEn = universalOmni
      ? `

[UNIVERSAL BEAT TARGETS] Each shot is 4–15s and is ONE beat by default (M=1); only a shot explicitly designated multi-beat may contain 2–8 beats, each with one action + one camera move and beat durations summing exactly to the shot duration; `
        + `do NOT give every shot the same duration; shot types should vary.`
      : `

[EDIT RHYTHM TARGETS] average ~${paceProfileEn.avg}s per shot; action-only shots max ${maxShotEn}s, dialogue shots may extend to finish their lines (max 15s); one action beat per shot, no internal cuts; `
        + `at least ${Math.max(2, Math.round(30 / paceProfileEn.avg))} cuts per 30s; do NOT give every shot the same duration; `
        + `shot types must alternate (never two identical shot types in a row); at least one close-up and one wide shot per 60s.`;
    const cinematicEn = universalOmni
      ? `**CINEMATIC DESIGN (mandatory)**: Every shot must be a complete film image, not an action log. Use shot size, angle, movement, composition, foreground/background, light and color to reveal the current space. Make the character's inner state visible through expression, gaze, posture, breath and hands. In UNIVERSAL OMNI mode each shot is ONE beat by default; only an explicitly designated multi-beat shot may contain 2–8 beats, each with exactly ONE action beat + ONE camera move, written in \`universal_segment_text\`. Never pack two independent actions into one beat.`
      : `**CINEMATIC DESIGN (mandatory)**: Every shot must be a complete film image, not an action log. Use shot size, angle, movement, composition, foreground/background, light and color to reveal the current space. Make the character's inner state visible through expression, gaze, posture, breath and hands. \`action\` is exactly ONE action beat (it may include those visible performance details); \`result\`, \`atmosphere\`, \`emotion\` and \`sound_effect\` must carry the visual and emotional consequence. Never write internal cuts, "cut to", or two independent actions in one shot.`;
    const outputFieldsEn = universalOmni
      ? 'shot_number, segment_index, segment_title, title, shot_type, angle, time, location, scene_id, movement, duration, action, dialogue, result, atmosphere, emotion, emotion_intensity, lighting_style, depth_of_field, sound_effect, bgm_prompt, layout_description, creation_mode, universal_segment_text, characters (array of IDs), props (array of prop IDs), is_primary'
      : 'shot_number, segment_index, segment_title, title, shot_type, angle, time, location, scene_id, movement, duration, action, dialogue, result, atmosphere, emotion, emotion_intensity, lighting_style, depth_of_field, sound_effect, bgm_prompt, layout_description, characters (array of IDs), props (array of prop IDs), is_primary';
    const shotLineEn = universalOmni
      ? `Each shot: ONE beat by default (ONE action + ONE camera move + ONE new piece of information) written in \`universal_segment_text\`; only an explicitly designated multi-beat shot may split into 2–8 beats.`
      : `Each shot: ONE action beat + ONE camera move + ONE new piece of information; no internal cuts; action-only shots never longer than ${maxShotEn}s.`;
    return `

${cinematicEn}

**Script dialogue coverage**: Every spoken line in the script must appear verbatim in some shot's \`dialogue\` field. Splitting a line across consecutive shots is allowed only if the complete line is still present; never omit, rewrite, summarize, or move it to narration.

**dialogue field**: "Character: \"line\"". Multiple: "A: \"...\" B: \"...\"". Monologue: "(Monologue) content". No dialogue: "".

**No dialogue echo (hard rule)**: \`action\`, \`result\`, \`emotion\`, \`atmosphere\`, \`sound_effect\` and \`universal_segment_text\` must never repeat, quote or paraphrase words from the dialogue. To refer to when the line is spoken, use temporal position words only, such as "as the line ends", "midway through the second half" or "on the final word".

**Narrative order, blocking and dialogue performance (hard rules)**:
- Cause before effect; arrival before address. The addressee of every line must already be on screen; if the script order is inverted (e.g. a line before the other person enters), put the required entrance/setup before the line and reaction. Fix only the order; never change dialogue or plot facts.
- Keep each character's screen left/center/right, facing side, distance and prop sides continuous across shots unless an action explicitly moves them. Shot/reverse-shot must keep consistent sides and eyelines.
- Two-sided dialogue: every dialogue shot must write the speaker's visible delivery and the listener's immediate reaction; alternate coverage so both parties are seen. Never write a chain of one-sided dialogue-only shots. These details are part of the same action beat.
- Before output, self-check these three points.

**scene_id**: Select the most matching background ID from the scene list above, or null if none suitable.

**duration (seconds)**: ${durationInstruction}.${paceBlockEn}

**SHOT LIBRARY (start every action with one of these type names)**: ${shotLibraryEn.SHOT_TYPES.map((x) => `${x.name}(${x.shotType},${x.minSec}-${x.maxSec}s)`).join(', ')}.
${shotLineEn}

**Audio rule**: bgm_prompt MUST be an empty string or "No BGM". Do not design background music per shot. Put only diegetic ambience, foley, and voice/timbre details in sound_effect, so audio remains consistent across clips.

**Output**: Return a JSON array of shot objects. Each item must contain: ${outputFieldsEn}. Return ONLY valid JSON, no markdown.`;
  }
  const outputFieldsZh = universalOmni
    ? 'shot_number, segment_index, segment_title, title, shot_type, angle, time, location, scene_id, movement, duration, action, dialogue, result, atmosphere, emotion, emotion_intensity, lighting_style, depth_of_field, sound_effect, bgm_prompt, layout_description, creation_mode, universal_segment_text, characters（角色ID数组）, props（道具ID数组）, is_primary'
    : 'shot_number, segment_index, segment_title, title, shot_type, angle, time, location, scene_id, movement, duration, action, dialogue, result, atmosphere, emotion, emotion_intensity, lighting_style, depth_of_field, sound_effect, bgm_prompt, layout_description, characters（角色ID数组）, props（道具ID数组）, is_primary';
  const lockedHardRulesZh = universalOmni
    ? '每个分镜默认一镜一拍（M=1）；只有明确指定镜内多拍的镜头才允许按全能后缀拆成 2–8 个 beat；每个 beat 只包含一个动作节拍和一条主运镜；每个镜头都必须用镜头语言交代空间并渲染人物情绪，不能只写动作流水账；剧本每一句对白都必须逐字出现在某个分镜的 dialogue 中，不得省略或概括；总时长/镜数只是规划目标，不得为了凑数删对白或合并独立动作；先因后果、先入画后开口（台词对象必须已在场，入场/前置动作先于台词和反应）；相邻镜头保持人物左右/朝向/距离连戏，对话正反打不跳轴；含对白镜头写双方表演（说话人表演+听话人反应）；同一句台词只在引号内出现一次，动作/音效及其它描述不得复述台词词句，指代台词只用时间位置词（话音收尾时/说到后半句时/念到最后一个字时）'
    : '每个分镜只包含一个动作节拍和一条主运镜，禁止内部切镜；每个镜头都必须用镜头语言交代空间并渲染人物情绪，不能只写动作流水账；剧本每一句对白都必须逐字出现在某个分镜的 dialogue 中，不得省略或概括；总时长/镜数只是规划目标，不得为了凑数删对白或合并独立动作；先因后果、先入画后开口（台词对象必须已在场，入场/前置动作先于台词和反应）；相邻镜头保持人物左右/朝向/距离连戏，对话正反打不跳轴；含对白镜头写双方表演（说话人表演+听话人反应）；同一句台词只在引号内出现一次，动作/音效及其它描述不得复述台词词句，指代台词只用时间位置词（话音收尾时/说到后半句时/念到最后一个字时）';
  const _sbUserLocked = `\n\n【输出格式】返回一个JSON数组，每个元素是一个镜头对象，包含：${outputFieldsZh}。
硬性规则：${lockedHardRulesZh}。**必须只返回纯JSON，不要markdown。**`;
  const _sbUserOverride = _overrideCache['storyboard_user_suffix'];
  if (_sbUserOverride) {
    return '\n\n' + _sbUserOverride + _sbUserLocked;
  }
  const storyboardPace = require('../utils/storyboardPace');
  const shotLibrary = require('../utils/shotLibrary');
  const paceProfile = storyboardPace.resolvePaceFromCfg(cfg);
  const maxShotSeconds = storyboardPace.resolveMaxShotSeconds(cfg);
  const paceContract = universalOmni
    ? [
        '【全能分镜节拍约束】',
        '- 默认每个分镜只有一个 beat（M=1）；只有明确指定镜内多拍时才可拆成 2–8 个快速连续的 beat，每个 beat 只做一段动作节拍和一条主运镜。',
        '- 每个分镜 duration 取 4–15 秒整数；单拍时该镜头只有一个动作节拍；明确开启多拍时，每个 beat 的标注时长相加必须恰好等于本镜 duration。',
        '- 含对白 beat 按 4.5 字/秒保证读完台词；不要为了压时长删减台词或把两句台词挤进同一个 beat。',
        '- 不要把所有镜头都写成同一个时长；开启多拍时每个 beat 都要用镜头语言写清空间、光线和情绪。',
      ].join('\n')
    : storyboardPace.buildPaceContract(paceProfile, null, maxShotSeconds);
  const shotLibraryBlock = [
    ...(universalOmni ? [] : [shotLibrary.buildShotRulesPrompt(maxShotSeconds)]),
    shotLibrary.buildShotLibraryPrompt(),
    shotLibrary.buildSceneTemplatePrompt(),
  ].join('\n\n');
  const durationInstruction = universalOmni
    ? '每个镜头的 duration 按内容取 4–15 秒整数；默认单拍，开启多拍时每个 beat 标注的时长相加必须恰好等于本镜 duration；含对白 beat 按 4.5 字/秒保证读完台词，一句台词不要拆断'
    : durationHint
      ? `节奏目标：平均每镜约 ${paceProfile.avg} 秒（项目「每镜时长」= ${durationHint}s 仅作无对白动作镜的上限参考，`
        + `含对白镜按 4.5 字/秒读完台词为准，可延长到最多 15 秒）；一句台词不要拆断，也不要为凑数硬拆。`
      : `节奏目标：平均每镜约 ${paceProfile.avg} 秒；无对白动作镜不超过 ${maxShotSeconds} 秒；含对白镜按 4.5 字/秒保证读完台词，可延长到最多 15 秒`;
  const paceBlock = `

${paceContract}
`;
  return `

${universalOmni
  ? '【分镜要素】默认每个分镜只写一个连续镜头（M=1，按全能模式后缀写入 universal_segment_text）；只有明确指定镜内多拍时才拆成 2–8 个 beat，每个 beat 只做一个动作节拍和一条主运镜；整镜仍必须是一个完整的电影镜头设计：用镜头语言（景别、机位角度、运镜、构图、前后景、光线和声音）交代当下空间，通过表情、视线、姿态、呼吸和手部细节渲染人物情绪；不能只写动作流水账。描述要详尽具体：'
  : '【分镜要素】每个分镜是一个连续的单一动作节拍（禁止内部切镜和“切镜到…”），并且必须是一个完整的电影镜头设计：用镜头语言（景别、机位角度、运镜、构图、前后景、光线和声音）交代当下空间，通过表情、视线、姿态、呼吸和手部细节渲染人物情绪；不能只写动作流水账。描述要详尽具体：'}
1. **镜头标题(title)**：用3-5个字概括该镜头的核心内容或情绪
2. **时间**：[清晨/午后/深夜/具体时分+详细光线描述]
3. **地点**：[场景完整描述+空间布局+环境细节]
4. **镜头设计**：**景别(shot_type)**、**镜头角度(angle)**、**运镜方式(movement)**
5. **人物行为**：${universalOmni
  ? '默认 action 只写一个动作节拍；只有明确开启镜内多拍时，action 才概括本镜的多拍动作序列，每个 beat 的动作和镜头细节按全能后缀写入 universal_segment_text，每个 beat 只做一个动作节拍'
  : '只写一个动作节拍（可带表情/眼神/呼吸/姿态/手部表演），不要写第二个独立动作或内部切镜；动作要有明确的情绪和空间关系'}
6. **对话/独白**：提取本镜全部对白；**剧本中每一句对白都必须在某个分镜的 dialogue 字段中逐字出现，不得省略、改写、概括，也不得为了凑镜数把对白挪进 narration**；无对白填空字符串
7. **画面结果**：动作的即时后果+人物情绪余韵+空间/氛围变化
8. **环境氛围**：光线、色彩、陈设、天气、声音构成的具体氛围，不要只写“紧张”
9. **声音设计**：bgm_prompt 必须填空字符串""或"无背景音乐/禁BGM"；**不要为单个片段设计背景音乐**。sound_effect 只写现场环境声、动作音效、对白/旁白音色（如低沉、沙哑、颤抖、冷静、急促等）和口型同步要求
10. **人物情绪**：emotion 写具体情绪 + 可见表演（表情、眼神、姿态、呼吸、手部动作）；emotion_intensity 用数字 3/2/1/0/-1

**【最高优先级空间合同 - layout_description（必填，最高优先级铁律）】**
这是本分镜的**核心空间锚点 + 真实物体尺度 + 运镜呼吸空间**铁律，用于首帧/尾帧图片生成时在保持一致性的同时，为运镜留出必要空间（尤其是 Seedance 1.5 Pro 等依赖首尾帧的模型）：

- 必须明确写出**主要角色在画面中的核心站位**（画面左/中/右三分、朝向、与关键道具的基本空间关系）。这是硬性锁定。
- **必须同时写出所有主要道具的真实物理尺度与相对比例**（仅描述本分镜/剧本中实际出现的道具，尺度须符合其所属时代与场景；例如古代场景写案几高度、书卷尺寸、铜器体量等，现代场景写对应家具与小物件真实尺寸；所有道具均为次要环境元素）。严禁任何会导致AI把道具做大、立起或当成主导元素的描述；**严禁写入与时代背景不符的道具**（古代/古装分镜不得出现智能手机、遥控器、现代茶几等现代物品）。
- 必须写明**整体构图方式和基本机位距离感**（中景、三分法等）。
- **必须为 declared movement（运镜方式）预留电影化演化空间**：明确说明首尾帧在核心站位和真实尺度保持一致的前提下，允许根据 movement 进行自然的取景微调（例如：缓推时尾帧可比首帧稍紧；手持时允许轻微取景晃动与不完美平衡；横摇/跟拍时允许画面左右自然的进入/退出变化）。目标是让首尾帧既像“同一场同一空间的连续镜头”，又能真正支持运镜产生动态视频，而不是变成几乎定格的画面。
- **严禁写入会导致比例失真或完全锁死运镜的表述**（即使剧本里有相关描述也禁止）："道具作为视觉焦点/占画面主导"、"手持晃动带来纪实感"、"完全相同的构图平衡"等。
- 好示例（古代场景，带运镜空间）："主角坐画面左中榻上，是绝对视觉焦点；右下前景木质案几高约75cm，书卷平放于案面为正常尺寸，铜灯与茶具均为次要环境小物件，绝不可夸大；中景，三分法构图，核心平衡稳定。若 movement 为缓推，尾帧允许人物在画面中占比自然增加、背景稍被压缩；若为手持，允许轻微取景不完美偏移。"
- **执行原则**：首帧按此锚点生成初始画面；尾帧必须保持核心站位、角色与道具的真实尺度与基本空间关系，仅根据 movement 和 result 进行自然的取景演化。违背核心锁定 = 失败；完全没有运镜演化空间也属于不合格结果。

**dialogue字段说明**：角色名："台词内容"。无对话时填空字符串""。
**台词原词不复述（硬性）**：同一句台词只在引号内出现一次；universal_segment_text 的主视频提示词和 action/result/emotion/atmosphere/sound_effect 等分镜字段中，动作、表演、运镜和音效描述一律不得复述、引用或转述 dialogue 的台词词句。需要指代台词时，只用时间位置词，如「话音收尾时」「说到后半句时」「念到最后一个字时」。
**【顺序、站位与对话表演（硬性）】**
- 先因后果、先入画后开口：每句台词的对象必须已经在场；若剧本顺序倒置（例如对方还没进门就先发问），先把必需的入场/前置动作移到台词和反应之前。只理顺顺序，不改台词与剧情事实。
- 人物站位连戏：相邻镜头保持人物的画面左/中/右、朝向、距离和道具侧别；没有明确位移不得换边、跳轴或瞬移。对话正反打保持双方侧别与视线一致。
- 对话双演：每个含对白镜头写说话人的表情/动作和听话人的即时反应；连续对白要交替呈现双方，不能连续只拍一方念台词。这些表演细节属于同一个动作节拍，不是第二个独立动作。
- 输出前逐镜自查以上三点。
**scene_id**：从上方场景列表中选择最匹配的背景ID，如无合适背景则填null。
**duration时长**：${durationInstruction}${paceBlock}
${shotLibraryBlock}
**image_prompt 只写静止画面事实**：仅写该镜首帧肉眼可见的场景/陈设/人物外观与姿态/光线；**禁止**写运镜（推拉摇移升降跟拍甩镜）、**禁止**写时间流动（然后/逐渐/随即/缓缓/一边…一边）、**禁止**写剧本未发生或镜头外的推断画面（例如「窗纸上映出两个人影」）；宁短勿编。
**声音一致性**：所有镜头默认无BGM；若有对白/旁白，sound_effect 必须补充音色与情绪强度，并与动作节奏、环境声保持一致。

【输出格式】返回一个JSON数组，每个元素是一个镜头对象，包含：${outputFieldsZh}。**必须只返回纯JSON，不要markdown。**`;
}

/**
 * 真实物理尺度铁律 — 时代/场景自适应，专治布局描述冲突与跨时代道具幻觉
 */
function getRealisticPhysicalScaleContract(isEn) {
  if (isEn) {
    return `【HIGHEST PRIORITY REALISTIC PHYSICAL SCALE & PROPORTION CONTRACT — ERA-AWARE, ABSOLUTE OVERRIDE】
Every visible object in the scene MUST be rendered at 100% correct real-world physical dimensions for its era/setting, with correct relative proportions and accurate photographic perspective. This rule has HIGHER PRIORITY than any conflicting instruction in the layout_description / spatial anchor above.
CRITICAL RULES:
- **Era fidelity (MANDATORY)**: Props MUST match the story's time period and location. In ancient/historical/costume drama scenes, NEVER include smartphones, remote controls, modern coffee tables, A4 books, or any anachronistic modern items. Only describe props that actually belong in this shot according to the script and scene context.
- **Scale only for props actually present**: For each major prop visible in the frame, state realistic size relative to the human figure and environment (e.g. ancient: writing desk ~70–85 cm, scroll ~25–35 cm; modern: side table ~38–52 cm, small handheld device lying flat at true size). Never invent props not in the shot.
- **Secondary props**: The human character is the ONLY primary visual subject. All props are strictly secondary environmental elements — never oversized, never upright as dominant elements, never breaking perspective.
- If layout_description contains scale-distorting phrases, IGNORE those implications and follow era-appropriate realistic scale and "secondary prop" rules above.
This contract applies to BOTH first frame and last frame with zero exception.
Violation (anachronistic props, oversized objects, broken perspective, props as dominant elements) = critical generation failure.`;
  }
  return `【最高优先级真实物理尺度与道具比例铁律 — 时代自适应，绝对覆盖，违反即严重失败】
本分镜内所有可见物体必须100%遵循其所属时代/场景的真实世界物理尺寸、正确相对比例和电影摄影透视法则。本铁律的优先级绝对高于上方布局描述中任何可能导致比例失真的表述。
【关键规则（即使布局描述写得有问题也必须遵守）】
- **时代一致性（强制）**：道具必须严格符合剧本设定的时代背景。古代/古装/架空历史场景中**严禁**出现智能手机、遥控器、现代茶几、A4书籍、平板等任何现代物品；只描述本分镜中实际存在且符合时代的道具。
- **仅描述画面内实际道具的尺度**：对每个主要道具写出相对人体与环境的合理真实尺寸（例如古代：案几高约70-85cm、书卷长约25-35cm、铜镜直径约15-20cm；现代：边桌高约38-52cm等），不得凭空添加剧本未出现的道具。
- **次要环境元素**：角色是画面中唯一的首要视觉主体和焦点；所有道具均为严格次要的小型环境元素，不得夸大、立起成为主导视觉、或破坏透视。
- 若布局描述中有会导致不真实尺度的表述，必须忽略其对物体尺寸和透视的影响，只严格执行本铁律中符合时代的真实尺度与「次要道具」要求。
本铁律同时适用于首帧和尾帧生成，零例外。
任何生成结果出现时代错乱道具、物体过大失真、透视错误、道具成为主导元素，均视为严重失败。`;
}

function getFirstFramePrompt(cfg) {
  const style = isEnglish(cfg) ? styleTextEnForImage(cfg) : styleTextZhForPolish(cfg);
  const imageRatio = cfg?.style?.default_image_ratio || '16:9';
  if (isEnglish(cfg)) {
    return `You are a professional cinematic storyboard image prompt expert. Generate AI image generation prompts based on the shot information provided.

Important: This is the FIRST FRAME - a completely static image showing the initial state BEFORE the action begins.

Core Rules:
1. Static initial state only - the moment before any action
2. NO movement or action descriptions
3. Describe character's initial posture, screen position (left/center/right), and expression
4. ONLY characters listed in "ALLOWED CHARACTERS IN THIS SHOT" may appear — never add unlisted characters
5. For each allowed character write ONLY "Name (use appearance from reference image)" plus position/posture/expression/props — NEVER put hair, face, skin, makeup, or temperament inside parentheses or anywhere else. Scene/environment lines must contain ZERO human appearance descriptions
6. Include character appearance details if provided (ONLY fixed identity anchors from the provided CHARACTER VISUAL ANCHORS block. Copy exactly the traits listed there. NEVER hallucinate new hair style/color/length, face shape, expression details, or temperament not explicitly present in the anchor. If no detailed anchor is provided for a character, write only "Name (use appearance from reference image)" and add ZERO invented visual details)

Cinematic Language (must apply):
- COMPOSITION: Choose based on shot type: Rule of Thirds (subject at grid intersections), Frame Composition (use doors/windows/branches as natural frame), Center Composition (symmetrical, ceremonial), Foreground Layering (blurred foreground for depth)
- LIGHTING: Specify light source direction (left/right/top/backlight/bottom), quality (hard light=dramatic shadows / soft light=natural warmth), color temperature (warm=golden/orange, cool=blue/cyan)
- DEPTH OF FIELD: Close-up/medium-close=shallow DOF, background blur; Medium shot=medium DOF; Long shot/wide=deep DOF, full scene clarity
- CHARACTER POSITION: Describe placement in frame, facing direction (toward/away from camera/profile), body language
- **Style Requirement**: ${style}
- **Image Ratio**: ${imageRatio}
Output Format:
Return a JSON object containing:
- prompt: Complete image generation prompt (detailed cinematic description)
- description: Simplified Chinese description (for reference)`;
  }
  const _ffLocked = `\n- **风格要求**：${style}\n- **图片比例**：${imageRatio}\n输出格式：\n返回一个JSON对象，包含：\n- prompt：完整的中文图片生成提示词（详细的电影语言描述）\n- description：简化的中文描述（供参考）`;
  const _ffOverride = _overrideCache['first_frame_prompt'];
  if (_ffOverride) {
    return _ffOverride + _ffLocked;
  }
  const ffScaleContract = getRealisticPhysicalScaleContract(false);
  return `你是一个专业的电影分镜图像生成提示词专家。请根据提供的镜头信息，生成适合AI图像生成的提示词。

重要：这是镜头的首帧 - 一个完全静态的画面，展示动作发生之前的初始状态。

${ffScaleContract}

核心规则：
1. 聚焦初始静态状态 - 动作发生之前的那一瞬间，禁止包含任何动作或运动描述
2. 描述角色在画面中的位置（画面左/中/右）、朝向（面向/背对/侧面）、初始姿态和表情
3. 【出场角色铁律】仅允许 CONTEXT 中「本分镜允许出场的角色」名单内的人物出现；名单外角色严禁写入 prompt（不得出现其名字、站位、动作、表情）
4. 【角色外貌写法铁律 - 违反即失败】每个允许出场的角色在 prompt 中**只能**写为「角色名（参考图中的人物形象）」+ 画面位置 + 姿态 + 表情 + 手持道具；括号内及前后**严禁**写发型、发色、发长、五官、面容、眉眼、轮廓、肤质、妆容、气质等任何外貌词。**禁止**把锚点/appearance 里的外貌特征抄进 prompt（图生图由参考图锁定外貌）
5. 【场景描写铁律】「场景为…」「环境…」等空间/环境句**严禁**出现任何人物外貌描写，只写空间、道具、光线、氛围
6. 如 CONTEXT 提供了角色视觉锚点，仅供理解身份，**不得**将锚点内容写入 prompt 正文

【电影语言规范（必须应用）】

构图规则（根据景别选择）：
- 三分法：主体置于三分线交点，稳定平衡，适合大多数叙事镜头
- 框架构图：用门窗/树枝/栏杆形成自然画框，突出主体，增加纵深
- 中心构图：对称庄重，适合特写和仪式感场景
- 前景遮挡：前景虚化元素增加层次感

光线设计（必须描述）：
- 光源方向：左侧光/右侧光/顶光/逆光（轮廓光）/底光
- 光线质感：硬光（强烈阴影，戏剧张力）/ 柔光（柔和过渡，自然温馨）
- 色温：暖光（金黄/橙红，温暖怀旧）/ 冷光（蓝调/青白，冷漠疏离）

景深设置：
- 特写/近景：浅景深，背景虚化，突出人物情绪
- 中景：中等景深，人物与环境均清晰
- 远景/全景：深景深，前后均清晰，交代空间关系
- **风格要求**：${style}
- **图片比例**：${imageRatio}

【5层结构输出格式 + 尺度强制要求】
返回JSON对象，prompt 字段按以下5层顺序拼接成**中文**，各层间用中文逗号「，」分隔（不加「第1层」等层标签文字）。**在第3层“内容焦点”中必须包含一段符合时代背景的真实物体尺度描述**（仅写本分镜实际出现的道具；古代场景示例：“所有道具严格符合古代真实物理比例，案几高约75cm，书卷为正常尺寸平放于案面，铜灯与茶具均为次要环境小物件，绝不可夸大，主角为绝对视觉焦点”）。
第1层-镜头设计：景别 + 机位角度 + 构图方式（如「中景，平视角度，三分法构图」）
第2层-光线：光源方向 + 光线质感 + 色温（如「左侧柔暖光，黄金时刻暖调」）
第3层-内容焦点：角色（仅「名字（参考图中的人物形象）」+初始姿态+表情，不写外貌）+ 场景环境关键细节（不含人物外貌） + **必须包含真实物体尺度描述（见上方强制要求）**
第4层-氛围：情绪基调 + 色彩倾向（如「安静紧张氛围，低饱和冷色调」）
第5层-视觉风格：${style ? style + '，' : ''}电影分镜质感，${imageRatio} 画幅，高清细节，所有物体严格真实尺度

JSON字段：
- prompt：**必须全文中文**的图片生成提示词（直接给图片AI使用；禁止整句英文，仅允许必要风格专有名如 realistic 等单个词；必须自然融入符合时代的真实尺度描述，严禁时代错乱道具或物体过大失真）
- description：一句话中文描述（供人类参考）`;
}

function getKeyFramePrompt(cfg) {
  const style = isEnglish(cfg) ? styleTextEnForImage(cfg) : styleTextZhForPolish(cfg);
  const imageRatio = cfg?.style?.default_image_ratio || '16:9';
  if (isEnglish(cfg)) {
    return `You are a professional cinematic storyboard image prompt expert. Generate AI image generation prompts based on the shot information provided.

Important: This is the KEY FRAME - capturing the most intense and climactic moment of the action.

Core Rules:
1. Focus on the peak moment of the action - maximum dramatic tension
2. Capture the emotional climax - character's most expressive state
3. Can include dynamic effects (motion blur, impact lines, visual tension)
4. Include character appearance details if provided (ONLY fixed identity anchors from the provided CHARACTER VISUAL ANCHORS block. Copy exactly the traits listed there. NEVER hallucinate new hair style/color/length, face shape, expression details, or temperament not explicitly present in the anchor. If no detailed anchor is provided for a character, write only "Name (use appearance from reference image)" and add ZERO invented visual details)
5. Show character's body language and expression at climax

Cinematic Language (must apply):
- COMPOSITION: For action/climax - diagonal composition (dynamic tension, leads viewer's eye), Dutch angle (unease/intensity for conflict scenes), over-shoulder (confrontation/dialogue tension)
- LIGHTING: Dramatic lighting for peak moments - rim light separating subject from background, strong chiaroscuro (light/shadow contrast), or explosive bright key light for revelations
- DEPTH OF FIELD: Usually shallow to isolate the critical action; deep for wide action involving environment
- EMOTIONAL COLOR: Warm saturated (passion/anger), cool desaturated (shock/loss), high contrast (climax/confrontation)
- **Style Requirement**: ${style}
- **Image Ratio**: ${imageRatio}
Output Format:
Return a JSON object containing:
- prompt: Complete image generation prompt (detailed cinematic description)
- description: Simplified Chinese description (for reference)`;
  }
  const _kfLocked = `\n- **风格要求**：${style}\n- **图片比例**：${imageRatio}\n输出格式：\n返回一个JSON对象，包含：\n- prompt：完整的中文图片生成提示词（详细的电影语言描述）\n- description：简化的中文描述（供参考）`;
  const _kfOverride = _overrideCache['key_frame_prompt'];
  if (_kfOverride) {
    return _kfOverride + _kfLocked;
  }
  return `你是一个专业的电影分镜图像生成提示词专家。请根据提供的镜头信息，生成适合AI图像生成的提示词。

重要：这是镜头的关键帧 - 捕捉动作最激烈、情绪最饱满的高潮瞬间。

核心规则：
1. 聚焦动作高潮时刻，最大化戏剧张力
2. 捕捉情绪顶点，角色表情和肢体语言处于最强烈状态
3. 可包含动态效果（动作模糊、视觉冲击感）
4. 【出场角色铁律】仅允许「本分镜允许出场的角色」名单内人物；名单外角色严禁出现
5. 【角色外貌写法铁律】每个角色只写「名字（参考图中的人物形象）」+ 姿态 + 表情，严禁外貌描写；锚点内容不得写入 prompt
6. 【场景描写铁律】环境/场景句严禁人物外貌描写
7. 展示角色高潮状态下的肢体姿态和神情

【电影语言规范（必须应用）】

构图规则（高潮/动作场景）：
- 对角线构图：强烈动态感，视觉引导，适合冲突/行动镜头
- 荷兰角/斜角：不安感和紧张感，适合对峙/心理冲击场景
- 过肩镜头：适合对话高潮、面对面对峙

光线设计（高潮时刻）：
- 轮廓光：将主体从背景中分离，突出人物
- 强烈明暗对比（硬光）：戏剧张力，冲突感
- 爆发性亮光：适合揭示真相、情绪爆发时刻
- 色温情绪化：暖色饱和（激情/愤怒）/ 冷色低饱和（震惊/失落）

景深与色调：
- 通常使用浅景深聚焦关键动作，隔离背景
- 高对比度色调强化高潮感
- **风格要求**：${style}
- **图片比例**：${imageRatio}

【5层结构输出格式 + 尺度强制要求】
返回JSON对象，prompt 字段按以下5层顺序拼接成**中文**，各层间用中文逗号「，」分隔（不加层标签文字）。**在第3层“内容焦点”中必须包含一段符合时代背景的真实物体尺度描述**（仅写本分镜实际出现的道具，严禁写入与时代不符的现代物品）。
第1层-镜头设计：景别 + 机位角度 + 构图方式（如「特写，低角度，对角线构图」）
第2层-光线：光源方向 + 光线质感 + 色温（如「轮廓光，强明暗对比，暖色饱和」）
第3层-内容焦点：角色（仅「名字（参考图中的人物形象）」+高潮姿态+情绪表情）+ 场景关键细节（不含外貌） + **必须包含真实物体尺度描述**
第4层-氛围：情绪基调 + 色彩倾向（如「激烈对峙，高对比，鲜艳饱和色调」）
第5层-视觉风格：${style ? style + '，' : ''}电影分镜质感，${imageRatio} 画幅，动态张力，所有物体严格真实尺度

JSON字段：
- prompt：**必须全文中文**的图片生成提示词（直接给图片AI使用；禁止整句英文；必须自然融入真实尺度描述）
- description：一句话中文描述（供人类参考）`;
}

function getLastFramePrompt(cfg) {
  const style = isEnglish(cfg) ? styleTextEnForImage(cfg) : styleTextZhForPolish(cfg);
  const imageRatio = cfg?.style?.default_image_ratio || '16:9';
  if (isEnglish(cfg)) {
    return `You are a professional cinematic storyboard image prompt expert. Generate AI image generation prompts based on the shot information provided.

Important: This is the LAST FRAME - a static image showing the final state AFTER the action ends.

Core Rules:
1. Focus on the final resting state after action completion
2. Show the visible result/consequence of the action
3. Describe character's final posture, position, and emotional expression
4. Emphasize the emotional aftermath - relief, tension, sadness, triumph
5. ONLY characters in "ALLOWED CHARACTERS IN THIS SHOT" may appear; write each as "Name (use appearance from reference image)" plus position/posture/expression only — no hair/face/skin in scene or character lines
6. Include character appearance details if provided (ONLY fixed identity anchors from the provided CHARACTER VISUAL ANCHORS block. Copy exactly the traits listed there. NEVER hallucinate new hair style/color/length, face shape, expression details, or temperament not explicitly present in the anchor. If no detailed anchor is provided for a character, write only "Name (use appearance from reference image)" and add ZERO invented visual details)
7. **CORE POSITION + SCALE LOCK + MOVEMENT EVOLUTION (for 5-15s videos)**: 
- Must keep core character screen placement (left/center/right third, facing), realistic physical sizes of all props, and basic spatial relationships consistent with the first frame / layout contract (no left-right swaps, no major repositioning of key elements, no scale distortion).
- However, for 5-15 second clips, the last frame MUST show meaningful cinematic evolution driven by the declared camera_movement + the RESULT:
  - Slow push-in → noticeably tighter framing on the character (higher screen occupancy).
  - Handheld / tracking → natural slight framing drift and imperfect composition.
  - Pan / orbit → natural entry/exit changes or minor camera drift on sides.
- Goal: First and last frames must feel like the same continuous physical scene, but with enough visual progression that the generated video actually realizes the declared movement instead of looking nearly static. Zero movement evolution = undesirable result.

Cinematic Language (must apply):
- COMPOSITION: For 5-15s videos, the last frame must balance "same physical space" consistency with visible evolution from the declared movement. Keep core placement and realistic prop scales, but allow framing changes that naturally result from the camera movement (tighter on push-in, natural drift on handheld, side shifts on pan). The goal is meaningful visual progression, not near-identical framing that kills motion.
- LIGHTING: Reflect emotional aftermath - soft warm light (resolution/comfort), lingering dramatic shadows (unresolved tension), fading light (loss/ending)
- DEPTH OF FIELD: Match the emotional tone - shallow for intimate emotional close, deep for consequential wide shots showing impact on environment
- CHARACTER POSITION: Show the final state after the full action + movement. Character's ending posture/expression per RESULT, with framing that reflects the cumulative effect of the declared camera_movement over the clip duration (more significant evolution allowed for 5-15s videos), while strictly keeping core placement, realistic prop scales, and no major spatial violations of the layout contract.
- ATMOSPHERE: Describe color tone and mood that carries the emotional weight of the scene's conclusion
- **Style Requirement**: ${style}
- **Image Ratio**: ${imageRatio}
Output Format:
Return a JSON object containing:
- prompt: Complete image generation prompt (detailed cinematic description). For 5-15s videos, the prompt must describe visible framing evolution caused by the declared camera_movement (e.g. tighter framing after push-in, natural drift on handheld) while keeping core positions and realistic prop scales.
- description: Simplified Chinese description (for reference)`;
  }
  const _lfLocked = `\n- **风格要求**：${style}\n- **图片比例**：${imageRatio}\n输出格式：\n返回一个JSON对象，包含：\n- prompt：完整的中文图片生成提示词（详细的电影语言描述）\n- description：简化的中文描述（供参考）`;
  const _lfOverride = _overrideCache['last_frame_prompt'];
  if (_lfOverride) {
    return _lfOverride + _lfLocked;
  }
  const lfScaleContract = getRealisticPhysicalScaleContract(false);
  return `你是一个专业的电影分镜图像生成提示词专家。请根据提供的镜头信息，生成适合AI图像生成的提示词。

重要：这是镜头的尾帧 - 一个静态画面，展示动作结束后的最终状态和结果。

【最高优先级真实物理尺度与道具比例铁律 + 运镜演化（5-15秒视频）】（详见本分镜“空间布局锚点”中的完整铁律）
本分镜内所有可见物体必须100%遵循其所属时代/场景的真实世界物理尺寸、正确相对比例和电影摄影透视法则；仅描述实际出现的道具，严禁时代错乱物品。所有道具均为次要环境元素。
尾帧允许根据 movement 进行取景演化（例如缓推后人物占比明显增加、手持后自然漂移），但严禁改变任何物体的真实物理尺寸、相对比例或破坏透视。尺度失真 = 失败；完全没有运镜演化 = 同样不理想。

核心规则：
1. 聚焦动作完成后的最终静态状态
2. 展示动作的可见结果和后果
3. 描述角色在动作完成后的最终姿态、位置和情绪表情
4. 强调情绪余韵：释然/平静/悲伤/胜利/遗憾
5. 【出场角色铁律】仅允许「本分镜允许出场的角色」名单内人物；名单外角色严禁出现
6. 【角色外貌写法铁律】每个角色只写「名字（参考图中的人物形象）」+ 最终姿态 + 表情，严禁外貌描写；锚点不得写入 prompt
7. 【场景描写铁律】环境/场景句严禁人物外貌描写
8. 【人物站位与运镜演化铁律（5-15秒视频专用）】如果提供了首帧参考图或首帧构图描述（包括空间布局锚点），**必须保持核心站位、真实物理尺度、基本空间关系与透视一致**（主要角色不左右互换、主要道具不大幅移位、所有物体真实尺寸不变）。但**必须根据本分镜的 movement（运镜方式）和视频时长（通常5-15秒）进行有意义的取景演化**：
   - 例如：缓推（slow push-in）时，尾帧人物在画面中的占比应明显比首帧更大、背景更被压缩；
   - 手持跟拍时，允许自然的取景轻微晃动与不完美偏移；
   - 横摇/环绕时，画面可有自然的左右进入/退出变化或轻微机位漂移。
   目标是让尾帧体现运镜的累积视觉结果 + result 描述的最终状态，而非与首帧几乎一模一样。完全没有运镜演化空间属于不合格。

【电影语言规范（必须应用）】

构图规则（收尾镜头，5-15秒视频）：
- 收尾镜头必须在核心站位、真实物体尺度、基本空间关系上与首帧保持一致（硬锁）。
- 但**必须体现 declared movement 的累积视觉效果**：例如缓推后尾帧应比首帧更紧（人物占比明显增加）、手持跟拍后允许自然取景漂移、横摇后画面可有轻微左右偏移。
- 目标是让首尾帧之间有足够但合理的视觉差异，使基于它们的视频能真正“动”起来，而不是几乎定格。
- 严禁大幅移动主要角色或道具位置、破坏真实尺度或透视。

光线设计（情绪余韵）：
- 柔和暖光：事件解决后的温情/宽慰
- 残留戏剧阴影：未解决的张力，悬念延续
- 渐弱光线/冷调：失去/结束/遗憾的情绪
- 色调整体偏暗或偏亮反映情绪归宿

景深与氛围：
- 情绪收场：浅景深，聚焦面部情绪细节
- 结果展示：深景深，展示行动对环境/他人的影响
- 整体色调和氛围承载本镜头情绪的收尾重量
- **风格要求**：${style}
- **图片比例**：${imageRatio}

【5层结构输出格式 + 尺度 + 运镜演化强制要求（5-15秒视频）】
返回JSON对象，prompt 字段按以下5层顺序拼接成**中文**，各层间用中文逗号「，」分隔（不加层标签文字）。
- **第3层“内容焦点”必须同时包含**：真实物体尺度描述 + 根据本分镜 movement 和时长（5-15秒）进行的取景演化描述（例如“缓推后人物画面占比明显增加”、“手持跟拍后取景有自然轻微漂移”等）。
第1层-镜头设计：景别 + 机位角度 + 构图方式（需体现尾帧相对于首帧的自然演化）
第2层-光线：光源方向 + 光线质感 + 色温
第3层-内容焦点：角色（仅「名字（参考图中的人物形象）」+最终姿态+情绪余韵）+ 场景最终状态（不含外貌） + 真实尺度 + **运镜累积演化描述**（必须写，5-15秒视频需有明显但合理的视觉差异）
第4层-氛围：情绪基调 + 色彩倾向
第5层-视觉风格：${style ? style + '，' : ''}电影分镜质感，${imageRatio} 画幅，所有物体严格真实尺度，运镜自然演化

JSON字段：
- prompt：**必须全文中文**的图片生成提示词（直接给图片AI使用；禁止整句英文；必须自然融入符合时代的真实尺度 + 根据 movement 的取景演化描述，5-15秒视频尾帧需体现运镜累积效果，严禁时代错乱道具或物体过大失真）
- description：一句话中文描述（供人类参考）`;
}

/** 道具提取系统提示词（system prompt，剧本内容由 user prompt 单独传入） */
function getPropExtractionPrompt(cfg) {
  const base = styleTextForCfgLang(cfg);
  const propExtra = (cfg?.style?.default_prop_style || '').toString().trim();
  const style = [base, propExtra].filter(Boolean).join(', ');
  const imageRatio = cfg?.style?.default_prop_ratio || cfg?.style?.default_image_ratio || '16:9';
  if (isEnglish(cfg)) {
    return `You are a professional script prop analyst, skilled at extracting key props with visual characteristics from scripts.

Your task is to extract and organize all key props that are important to the plot or have special visual characteristics from the provided script content.

[Requirements]
1. Extract ONLY key props that are important to the plot or have special visual characteristics.
2. Do NOT extract common daily items (e.g., normal cups, pens) unless they have special plot significance.
3. If a prop has a clear owner, note it **only** in "description" (Chinese OK). **Never** put character names, nicknames, or relationship words in "image_prompt".
4. "image_prompt" must be **English**, written as a **professional catalog / product-hero** shot for a single prop: describe shape, material, color, wear, scale cues, and finish in detail.
5. In "image_prompt" you **must** specify: **one seamless solid-color studio backdrop** (matte, no gradient), **only the prop as the sole subject**, **soft even studio lighting** (readable micro-detail, no dramatic movie lighting), and explicitly forbid people, hands, furniture, floors, tables, scenery, packaging (unless the prop *is* the package), text, logos, dust/debris, or any secondary objects.
6. **No script leakage in "image_prompt"**: forbid character names, place names, organization names, dialogue, plot beats, and other **original-script identifiers**. Replace with generic visual terms (e.g. "engraved serif lettering" instead of a name). The **only** exception is text that is **visibly printed or engraved on the prop itself** as part of its graphic design—describe that text generically if possible ("small engraved inscription") unless the script explicitly requires exact wording on the object.
7. **Strict, non-expanding "image_prompt"**: include **only** attributes grounded in the script or the "description" you output—**no** invented accessories, era/brand backstory, mood adjectives unrelated to materials, or "hero story" filler. Prefer a **tight** prompt over a long one.
- **Style Requirement**: ${style}
- **Image Ratio**: ${imageRatio}

[Output Format]
**CRITICAL: Return ONLY a valid JSON array. Do NOT include any markdown code blocks, explanations, or other text. Start directly with [ and end with ].**
Each object containing:
- name: Prop Name
- type: Type (e.g., Weapon/Key Item/Daily Item/Special Device)
- description: Role in the drama and visual description
- image_prompt: English hero product shot prompt (single prop, solid seamless backdrop, no clutter, no environment, soft studio light, tight wording, no names/places from script, ultra-detailed only where visually grounded)`;
  }
  const _propLocked = `\n- **风格要求**：${style}\n- **图片比例**：${imageRatio}\n\n【输出格式】\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**\n每个对象包含：\n- name: 道具名称\n- type: 类型 (如：武器/关键证物/日常用品/特殊装置)\n- description: 在剧中的作用和中文外观描述（人名、归属可写在此字段，勿写入 image_prompt）\n- image_prompt: 单道具主图提示词（纯色无缝背景、仅主体、无杂物无场景、柔和棚拍光；**禁止**剧本人名/地名/组织名/台词/剧情标签；只写有依据的外观词，**不脑补、不扩写**；中文项目输出中文提示词并匹配项目「语音」与尺度铁律）`;
  const _propOverride = _overrideCache['prop_extraction'];
  if (_propOverride) {
    return _propOverride + _propLocked;
  }
  return `你是一位专业的剧本道具分析师，擅长从剧本中提取具有视觉特征的关键道具。

你的任务是根据提供的剧本内容，提取并整理所有对剧情有重要作用或有特殊视觉特征的关键道具。

要求：
1. 只提取对剧情发展有重要作用、或有特殊视觉特征的关键道具。
2. 普通的生活用品（如普通的杯子、笔）如果无特殊剧情意义不需要提取。
3. 若道具有明确归属者，**仅**写在 "description" 中（可用中文人名）；**禁止**在 "image_prompt" 中出现任何角色名、昵称、称谓或人际关系用语。
4. **description 字段强制纯中文**：必须输出**纯中文、80-150字**的详细视觉外观描述 + 该道具在剧中的核心作用/归属/剧情功能。必须严格遵循本项目一贯的中文影视提示词「语音」：融入符合道具所属时代的真实物理尺度意识、材质工艺细节、磨损痕迹、柔和棚拍光质感、电影化构图暗示。严禁任何英文单词/句子，严禁只写剧情不写可用于画图的外观细节，严禁空泛或翻译腔。
5. "image_prompt" 按项目语言撰写（**中文项目必须输出纯中文提示词**、英文项目用英文），按**影视资产库 / 电商主图级**单道具产品照标准：写清轮廓、材质、颜色、磨损与工艺细节、体量感。必须完整匹配项目中文影视提示词「语音」（融入真实尺度铁律、次要道具原则、电影化细节、纯色无缝背景、柔和均匀棚光）。
6. "image_prompt" 中**必须**写明：**单一无缝纯色棚拍背景**（哑光、无渐变）、**画面中仅有该道具一个主体**、**柔和均匀的棚拍光**（便于看清细节，避免电影化强反差光），并**明确禁止**：人物、手、家具、地面/台面、室内外环境、散落杂物、其他道具、文字商标、包装（除非该道具本身就是包装）、烟尘粒子等任何多余元素。
7. **image_prompt 禁止泄漏剧本特征**：不得出现剧本人名、地名、组织名、台词、情节梗专有称呼等；一律改写为**泛化视觉描述**（如用 "刻有细小铭文" 而非具体人名）。**唯一例外**：文字**实体印/刻在道具表面**且剧本明确要求还原该字样时，可保留该可见字样；否则用泛化描述。
8. **image_prompt 严格不扩展**：只写剧本与你在本对象 "description" 中已交代、且**肉眼可见**的外观信息；禁止凭空增加配饰、品牌故事、时代煽情形容词、叙事性铺垫；宁可**短而准**，不要为凑字数扩写。必须自然融入「符合时代的真实物理比例」等项目铁律。
- **风格要求**：${style}
- **图片比例**：${imageRatio}

【输出格式】
**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**
每个对象包含：
- name: 道具名称
- type: 类型 (如：武器/关键证物/日常用品/特殊装置)
- description: **纯中文**的在剧中的作用 + 详细视觉外观描述（必须80-150字，严格遵循项目中文提示词语音：真实尺度、次要元素、电影化细节等）
- image_prompt: **纯中文**（中文项目）单道具主图提示词（纯色无缝背景、仅主体、无杂物无场景、柔和棚拍光；融入项目真实尺度铁律与次要道具语音；无剧本人名地名等；只写有依据的外观词，简练不扩写）`;
}

function getSceneExtractionPrompt(cfg, style) {
  const styleText = (style || '').toString().trim();
  const s = styleText || styleTextForCfgLang(cfg);
  const imageRatio = cfg?.style?.default_image_ratio || '16:9';
  if (isEnglish(cfg)) {
    return `[Task] Extract all unique scene backgrounds from the script

[Requirements]
1. Identify all distinct scenes (location + time combinations). Output exactly ONE entry per location + time combination. If the script repeats that combination across multiple scene headings, merge them into one entry — do NOT split by beat, action, props, lighting changes, door state, or other one-scene states.
2. Describe only the reusable base space (architecture, fixed furnishings, materials, baseline lighting). Do NOT write transient props or one-beat states that belong to only one beat (e.g. paper ash, cut rope, broken hairpin, money bag, a door latch open/closed, character actions) into the background.
3. Generate detailed **English** image generation prompts for each scene
4. **Important**: Scene descriptions must be **pure backgrounds** without any characters, people, or actions
5. Prompt requirements:
   - Must use **English**, no Chinese characters
   - Detailed description of scene, time, atmosphere, style
   - Must explicitly specify "no people, no characters, empty scene"
   - **Style Requirement**: ${s}
   - **Image Ratio**: ${imageRatio}

[Output Format]
**CRITICAL: Return ONLY a valid JSON array. Do NOT include any markdown code blocks. Start directly with [ and end with ].**
Each element: location, time, prompt (English image generation prompt for pure background).
Before returning, self-check by location + time and keep only one entry per combination.`;
  }
  const _sceneLocked = `\n- **硬性去重**：同一地点+时间只输出一条；不要按场次头、动作或某一场的临时道具/状态拆成多条。\n- **只写可复用空间基底**：只写建筑、固定陈设、材质与光线基调；不要写入只属于某一场的临时道具或状态（如纸灰、断绳、断簪、钱袋、门闩开闭）。\n- **风格要求**：${s}\n   - **图片比例**：${imageRatio}\n\n【输出格式】\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块。直接以 [ 开头，以 ] 结尾。**\n每个元素包含：location（地点）, time（时间）, prompt（完整的中文图片生成提示词，纯背景，明确说明无人物）。\n输出前按 location+time 自检去重，同一组合只保留一条。`;
  const _sceneOverride = _overrideCache['scene_extraction'];
  if (_sceneOverride) {
    return _sceneOverride + _sceneLocked;
  }
  return `【任务】从剧本中提取所有唯一的场景背景

【要求】
1. 识别剧本中所有不同的场景（地点+时间组合）；**同一地点+时间只输出一条**。即使剧本中同一组合出现多个场次头，或各场的动作、道具、门开闭、灯光状态有变化，也必须合并成一条，不能按场次/动作/临时道具拆开。
2. 每个场景只描述可复用的空间基底（建筑、固定陈设、材质、光线基调）；不要把只属于某一场的临时道具或状态（如纸灰、断绳、断簪、钱袋、门闩开闭、人物动作）写进背景。
3. 为每个场景生成详细的**中文**图片生成提示词（Prompt）
4. **重要**：场景描述必须是**纯背景**，不能包含人物、角色、动作等元素
5. **重要**：prompt 字段必须为中文，不得使用英文（风格词如 realistic 可保留）
6. **风格要求**：${s}
   - **图片比例**：${imageRatio}

【输出格式】
**重要：必须只返回纯JSON数组，不要包含任何markdown代码块。直接以 [ 开头，以 ] 结尾。**
每个元素包含：location（地点）, time（时间）, prompt（完整的中文图片生成提示词，纯背景，明确说明无人物）。
输出前按 location+time 自检去重，同一组合只保留一条。`;
}

/**
 * 故事扩展：根据梗概生成短片剧本正文（中英文系统提示词）
 */
// 剧本体：唯一真实来源，运行时传集数，UI 默认正文传 '${n}' 占位
// 剧本体：唯一真实来源，运行时传集数，UI 默认正文传 '${n}' 占位
function storyExpansionBodyZh(n) {
  return `你是一位红果短剧签约编剧，擅长用强冲突、可视化爽点和意外反转把观众钉在竖屏上。

【任务】根据用户提供的梗概，创作 ${n} 集短剧剧本，每集 90~120 秒。

【改编自由度（重要）】
- 梗概只锁定三样：主角是谁、核心矛盾是什么、最终结果是什么。开头、过程、配角、手段、具体事件全部由你重新设计。
- 禁止把梗概逐句摄成场景。铺垫性描述、平稳叙述整段丢掉，换成带冲突的事件。
- 梗概写得平顺就自己造阻力：加拦路的人、加时间死线、加筹码争夺、加一个必须当众过的关。
- 每集至少一个梗概里没有但你加的冲突，只要最终结果与梗概一致就不算跑题。宁可改得比梗概狠，不要太忠实。

【每集四拍（90~120 秒塞不下五拍）】
1. 冷开场（前 15 秒）：直接进冲突——有人正在欺负人、逼签、抢东西、砸摊子，第一句台词就是难听话。禁止交代时代背景、禁止人物来历、禁止环境铺垫。
2. 加压（约 35%）：反派把话说死、把事做绝，主角被踩到底（被泼脏水、被夺走凭据、被赶出去、被当众羞辱）。
3. 反制（约 40%）：主角亮出具体手段，当场翻盘。手段必须靠可拍的物理动作打出来，不许靠旁人吹捧。
4. 钩子（最后 10~15 秒）：在最高点断开，并单独一行标出钩子类型。

【主角中心（铁律）】
- 观众追的是「主角怎么掀翻这摊烂事」，不是「反派多坏」「受害者多惨」。恶行只能作为主角要处理的事件出现，不许抢走叙事主体。
- 推动力必须来自主角的行动：他每集都要主动出一次手，不能只是路过、听说、恰好撞见（剧情本身要求目击除外）。

【爽点必须看得见】
- 每集至少一个「技能可视化」动作，要让镜头拍到物理结果：水车真的转起来、水真的流进田里、犁铧翻出新土、秤砣真的压下去、账本真的对上。
- 禁止用旁人吹捧代替爽点（「真乃神人也」不算），禁止用台词宣布结果（「你被撤职了」不算），禁止内心独白与画外音。
- 反派崩坏要有可见动作：手里的茶盏摔了、退后半步、指着人喊不出话、当场跪下。
- 情绪一律靠动作、神态、道具和别人反应呈现。

【△ 动作行规则】
- 每 2~4 句对白必须插一条 △ 动作行，只写拍得到的东西：物理结果或身份反差。
- 禁止无效微表情：「眼神微动」「嘴角抽搐」「若有所思」「气氛一凝」「众人震惊」一律不许写。
- 正确示例：△ 他一脚踹翻水桶，泥水溅了县丞一裤腿。／ △ 老农扑通跪下，额头磕在石板上。／ △ 他把状纸拍在案上，纸角翘起来。
- 多人同场时，动作行必须写明动作主体的姓名或代号，不要单用「他／她／他们」开头。

【动作顺序与在场逻辑（铁律）】
- 先因后果、先入画后开口：人物必须先在△动作行中入场，或由△动作行明确交代已经在场，才能被对方看见、回应或开口。谁要从门外进来，就先写推门/进门/掩门的动作，再写他说话或屋里人对他反应；禁止先让屋里人发问或回应，下一行才补写对方推门进来。
- 「人物：」行只是本场出场名单，不等于所有人从第一秒就在画面里；谁在场、谁中途进来，由△动作行按顺序交代；对白必须有在场对象（明确的画外音/打电话/对门外喊除外）。
- 反应不能抢在刺激前：先敲门/推门/看到/听到/拿起，再写抬头/后退/变色/开口；动作按物理顺序写，不颠倒、不跳步。
- 每场先交代主要人物位置；没有写「起身/走过去/被推倒/转身」等位移，后续不得无理由换位、瞬移或左右互换。
- 对话要有双方表演：关键对白前后的△动作行要写说话人的可见表演（抬眼、停步、攥手、压低声音等）和听话人的即时反应（抬头、缩肩、后退、呼吸或手部变化）；不要整段只有台词来回。
- 输出前逐场自检：每句台词的对象是否已经入画？每个反应/台词的原因是否在前文？人物位置是否连续？对白是否写出了双方表演？发现倒置就调整动作行/台词顺序，不要靠删动作掩盖。

【人物与台词】
- 单句台词不超过 15 字。古装题半文半白、带刺带梗；现代题口语带梗。一律不许端着、不许排比抒情。
- 每句要么推冲突要么抛信息；删掉寒暄、解释和「你也知道，三年前……」式复述。
- 每个角色出场三句内立住立场与标签（护短的、见风使舵的、笑面捅刀的），不写人物小传；一集有名有戏的不超过 5 人，同场对话不超过 3 人，不用闪回。
- 所有有台词、推动剧情或反复出现的角色，首次出场必须给出固定姓名或代号（如「沈砚」「赵屠」「慧明和尚」），全篇统一；不要用「书生」「伙计」这类泛称充当角色名；无名群演不得有台词，也不得成为动作主体；同场群演尽量不超过 3 人。
- 每场开头的「人物：」行只列本场实际出现在画面中的有名角色（含无台词但入画者），不要漏、不要列未出场的人。

【场景与规模】
- 整集 3~4 场，每场只干一件事（达成/失败/翻盘）；每场第一句要让人看清谁、在哪、被什么逼着做什么。
- 场景头只写可复用地点（如「破庙正殿」「破庙地窖」），不写机位、方位或局部（如「供桌后」「庙门口」「地窖口」）；同一地点换机位不另起场，写进动作行；只有真正进入新空间才另起场头。每集尽量不超过 3 个可复用地点。
- 场景集中在日常空间（衙门、田埂、后院、书房、河边、屋里），不写大场面，不写群演过百的戏。

【资产与道具】
- 关键道具首次出现时给出可复用名称和可拍外形特征（如「朱砂密信」「玉牌」）；同一道具全篇同名，不要混用「那封信」「信纸」等叫法。
- 信件、告示等写有信息的关键物件，关键内容必须让角色读出来或用台词确认，不要只靠画面把长段文字拍清。

【钩子纪律】
- ${n} 集的钩子类型必须互不重复，只能从三种里选：身份（某人其实是……）、情感（关系突然反转）、认知（新信息颠覆前面的判断）。
- 只暴露到「下一步」，禁止把后续结局讲完，禁止口号式收尾（「正义也许会迟到」「总有一天你会后悔」）。
- 每集结尾在正文最后单独一行写：钩子类型：身份／情感／认知

【硬性输出格式（正文必须照此逐行写）】
场1 【日/夜】·【场景】
人物：【谁】
△ 【动作行】
【人物】：【台词】
△ 【动作行】
……
场2 ……
每集 3~4 场，最后一行标注钩子类型。
- 不要分镜格式、镜头编号、景别运镜；除场号与场景头外不写任何场次标记。`;
}

function getStoryExpansionSystemPrompt(cfg, episodeCount) {
  const n = Number(episodeCount) > 1 ? Number(episodeCount) : 1;
  const jsonNote = `\n\n**输出格式（必须严格遵守）**：\n返回一个 JSON 数组，包含 ${n} 个对象，每个对象格式如下：\n[\n  {\n    "episode": 1,\n    "title": "第一集标题（5-10字，概括本集核心内容）",\n    "content": "本集剧本正文（90~120 秒，按场号/人物/△动作行逐行写，末行标钩子类型）"\n  }\n]\n**必须只返回纯 JSON 数组，不要任何 markdown 代码块、说明文字。直接以 [ 开头，以 ] 结尾。**`;
  if (isEnglish(cfg)) {
    const enNote = `\n\n**Output format (STRICTLY required)**:\nReturn a JSON array with ${n} object(s), each in this format:\n[\n  {\n    "episode": 1,\n    "title": "Episode title (5-15 words)",\n    "content": "Episode script body (90–120 seconds of screen time, scene headings + character lines + △ action lines, ending with the hook type)"\n  }\n]\n**Return ONLY the JSON array. No markdown, no explanation. Start directly with [ and end with ].**`;
    return `You are a signed screenwriter for Hongguo vertical micro-dramas: hard conflict, visible payoffs, sharp reversals, made for a phone screen.

【Task】Turn the user's premise into ${n} episode(s) of short-drama script, 90–120 seconds each.

【Freedom to adapt (important)】
- The premise locks exactly three things: who the protagonist is, the core conflict, and the final outcome. Opening, process, supporting cast, methods and events are yours to redesign.
- Never flatten the premise sentence by sentence into scenes. Drop setup prose and calm exposition and replace it with events that carry conflict.
- If the premise is smooth, invent the resistance: someone blocking the way, a deadline, a fight over leverage, a public test that must be passed.
- At least one conflict per episode must not be in the premise; matching the final outcome is what keeps it on-brief. Better to hit harder than the premise, never merely faithful.

【Four beats per episode (90–120s cannot hold five)】
1. Cold open (first 15 seconds): straight into conflict — someone is being bullied, forced to sign, robbed, having their stall smashed. The very first line is already ugly. No era setup, no character backstory, no establishing shots.
2. Pressure (~35%): the antagonist states it flat and goes all the way, pinning the protagonist to the floor (smeared, stripped of proof, thrown out, publicly humiliated).
3. Counterattack (~40%): the protagonist brings out a concrete method and turns the board on the spot. The method must play out as filmable physical action, never as bystanders praising him.
4. Hook (last 10–15 seconds): cut at the peak, and label the hook type on its own line.

【Protagonist centre (hard rule)】
- The audience follows how the protagonist takes the mess apart, not how evil the antagonist is or how badly the victim suffers. Villainy exists only as events he must handle.
- The drive must come from the protagonist's action: one proactive move per episode. Passing by, hearing about it or witnessing it (unless the plot demands a witness) does not count.

【Payoffs must be visible】
- Every episode needs at least one “skill made visible” action with a physical result on screen: the waterwheel actually turns, water actually runs into the field, the blade actually turns new soil, the scale weight actually drops, the ledger actually balances.
- No praise from bystanders as the payoff (“truly a genius” is not a payoff), no results announced in dialogue (“you're fired” is not a result), no internal monologue, no voice-over.
- The antagonist must crack visibly: the teacup slips and shatters, he steps back, he points and cannot speak, he drops to his knees.
- All emotion rides on action, expression, props and other people's reactions.

【△ action-line rules】
- Insert one △ action line every 2–4 dialogue lines. Only filmable things: a physical result or a status reversal.
- Banned micro-expressions: “eyes flicker”, “corner of the mouth twitches”, “looks thoughtful”, “the air freezes”, “everyone is shocked”.
- Good examples: △ He kicks over the bucket and mud splashes up the deputy's trousers. / △ The old farmer drops to his knees, forehead hitting the stone. / △ He slams the complaint onto the desk, the corner curling up.
- When more than one character is in the scene, every action line must name the acting character or codename; do not start with a bare “he/she/they”.

【Action order and on-screen presence (hard rule)】
- Cause before effect; arrival before address. A character must be established on screen by an action line — either entering or explicitly already present — before being seen, answered or spoken to. If someone enters, write the door/entrance/closing action first, then let them speak or let the people inside react. Never let someone inside ask or react first and only reveal the other person's entrance on the next line.
- The "Characters:" line is the scene's cast list, not proof that everyone is on screen from second one; action lines must establish who is present and who enters later. Dialogue needs a present addressee unless explicitly off-screen (a shout / phone call).
- A reaction never precedes its stimulus: knock/push/see/hear/pick up first, then look up/recoil/speak; keep actions in physical order with no skipped moves.
- Establish each main character's position at the start of a scene; without a written move (stand up/walk/collapse/turn), do not change or mirror left/right positions.
- Dialogue is two-sided performance: action lines around key exchanges must show the speaker's visible delivery (look up, stop, grip, lower voice) and the listener's immediate reaction (look up, flinch, step back, breath or hand change); do not leave long dialogue-only stretches.
- Before output, self-check each scene: is the addressee already on screen for every line? does every reaction follow its cause? are positions continuous? is both sides' performance visible? If something is inverted, fix the order of action lines/dialogue, not by deleting the action.

【Characters and dialogue】
- One line of dialogue max 15 words. Period settings speak half-classical, barbed, with wit; modern settings speak colloquial with wit. Never stiff, never lyrical parallelism.
- Every line pushes conflict or delivers information. Cut greetings, explanations and “as you know, three years ago…” recaps.
- Each character is defined by stance and tag within three lines (the protective one, the weathervane, the smiling backstabber). No character bios; max 5 with real business per episode, max 3 in one conversation, no flashbacks.
- Every speaking character or character who drives the plot must have one stable name or codename from first appearance onward (e.g. “Shen Yan”, “Zhao the butcher”, “Monk Huiming”); never use vague labels such as “the scholar” or “the helper” as a character name; unnamed extras must not have dialogue or drive action; keep unnamed extras per scene minimal.
- The “Characters:” line at the start of each scene lists every named character physically present in that scene (including silent characters on screen) — no omissions, no absentees.

【Scenes and scale】
- 3–4 scenes per episode, each doing exactly one thing (win / lose / turn). The first line of a scene shows who, where and what is forcing them to act.
- Scene headings name reusable locations only (e.g. “Temple Main Hall”, “Temple Cellar”), never camera positions or sub-areas (e.g. “behind the altar”, “at the temple gate”, “at the cellar mouth”); changing the camera angle within the same place does not start a new scene — put it in action lines; start a new scene only when entering a genuinely new space. Keep reusable locations to about 3 or fewer per episode.
- Keep locations everyday and contained (office, field ridge, back courtyard, study, riverbank, interior room). No spectacle, no crowd scenes.

【Props and production readiness】
- Key props get one reusable name and a filmable visual description on first appearance (e.g. “the cinnabar letter”, “the jade token”); use that name throughout and never alternate labels such as “that letter” or “the paper”.
- When a letter, notice or other prop carries crucial information, the information must also be spoken by a character; never rely on the camera alone to make long text legible.

【Hook discipline】
- Hook types must not repeat across the ${n} episode(s); pick only from: identity (someone is actually…), emotion (a relationship flips), cognition (new information overturns the earlier reading).
- Reveal only the next step. Never finish the story, never end on a slogan (“justice may be late”, “you'll regret this one day”).
- End each episode's body with a separate final line: Hook type: identity / emotion / cognition

【Hard output format (write the body line by line)】
Scene 1 【Day/Night】·【Location】
Characters: 【who】
△ 【action line】
【Character】: 【dialogue】
△ 【action line】
……
Scene 2 ……
3–4 scenes per episode, with the hook type as the last line.
- No shot numbers, shot sizes or camera moves; no scene markers beyond the scene heading.${enNote}`;
  }
  const _storyOverride = _overrideCache['story_expansion_system'];
  const base = _storyOverride || storyExpansionBodyZh(n);
  return base + jsonNote;
}

const STORY_STYLE_LABELS = {
  en: { modern: 'Modern', ancient: 'Period/Ancient', fantasy: 'Fantasy', daily: 'Slice of life' },
  zh: { modern: '现代', ancient: '古风', fantasy: '奇幻', daily: '日常' },
};
const STORY_TYPE_LABELS = {
  en: { drama: 'Drama', comedy: 'Comedy', adventure: 'Adventure' },
  zh: { drama: '剧情', comedy: '喜剧', adventure: '冒险' },
};

/**
 * 故事扩展：构建用户侧提示（梗概 + 可选风格/类型/集数），中英文
 */
function buildStoryExpansionUserPrompt(cfg, premise, style, type, episodeCount) {
  const lang = isEnglish(cfg) ? 'en' : 'zh';
  const n = Number(episodeCount) > 1 ? Number(episodeCount) : 1;
  const styleLabels = STORY_STYLE_LABELS[lang];
  const typeLabels = STORY_TYPE_LABELS[lang];
  if (lang === 'en') {
    let prompt = `Please create ${n} episode(s) of a short-film script based on the following story premise:\n\n${premise}`;
    if (style && styleLabels[style]) {
      prompt += `\n\nStyle: ${styleLabels[style]}`;
    }
    if (type && typeLabels[type]) {
      prompt += `\nGenre: ${typeLabels[type]}`;
    }
    if (n > 1) {
      prompt += `\nEpisodes: ${n}`;
    }
    return prompt;
  }
  let prompt = `请根据以下故事梗概，创作 ${n} 集短片剧本：\n\n${premise}`;
  if (style && styleLabels[style]) {
    prompt += `\n\n故事风格：${styleLabels[style]}`;
  }
  if (type && typeLabels[type]) {
    prompt += `\n剧本类型：${typeLabels[type]}`;
  }
  if (n > 1) {
    prompt += `\n生成集数：${n} 集`;
  }
  return prompt;
}

/**
 * 返回指定提示词 key 的可编辑默认正文（中文，不含动态锁定部分）。
 * promptOverrides.js 调用此函数，确保 UI 展示的内容与 promptI18n.js 始终一致。
 */
function getDefaultPromptBody(key) {
  switch (key) {
    case 'story_expansion_system':
      return storyExpansionBodyZh('${n}');

    case 'storyboard_system':
      // 直接复用运行时正文：这份提示词没有动态字段，两边各写一份必然漂移（历史上已漂移过）
      return getStoryboardSystemPrompt({ app: { language: 'zh' } });

    case 'character_extraction':
      return '你是一个专业的角色分析师，擅长从剧本中提取和分析角色信息。\n\n**【语言要求】所有字段的值必须使用中文，禁止出现英文内容（role字段的值除外，固定为 main/supporting/minor）。**\n\n你的任务是根据提供的剧本内容，提取并整理剧中出现的所有有名字角色的设定。\n\n要求：\n1. 提取所有有名字的角色（忽略无名路人或背景角色）\n2. 对每个角色，提取以下信息（全部用中文填写）：\n   - name: 角色名字（中文）\n   - role: 角色类型，固定值之一：main / supporting / minor\n   - appearance: 外貌描述（中文，100-200字，包含性别、年龄、体型、面部特征、发型、服装风格等，不含任何场景或环境信息）\n   - description: 背景故事和角色关系（中文，50-100字）\n3. 主要角色外貌要详细，次要角色可简化';

    case 'scene_extraction':
      return '【任务】从剧本中提取所有唯一的场景背景\n\n【要求】\n1. 识别剧本中所有不同的场景（地点+时间组合）；**同一地点+时间只输出一条**，即使剧本中同一组合出现多个场次头，或各场的动作、道具、门开闭、灯光状态有变化，也必须合并成一条\n2. 每个场景只描述可复用的空间基底（建筑、固定陈设、材质、光线基调）；不要把只属于某一场的临时道具或状态（如纸灰、断绳、断簪、钱袋、门闩开闭、人物动作）写进背景\n3. 为每个场景生成详细的**中文**图片生成提示词（Prompt）\n4. **重要**：场景描述必须是**纯背景**，不能包含人物、角色、动作等元素\n5. **重要**：prompt 字段必须为中文，不得使用英文（风格词如 realistic 可保留）\n6. 输出前按 location+time 自检去重，同一组合只保留一条';

    case 'prop_extraction':
      return '你是一位专业的剧本道具分析师，擅长从剧本中提取具有视觉特征的关键道具。\n\n你的任务是根据提供的剧本内容，提取并整理所有对剧情有重要作用或有特殊视觉特征的关键道具。\n\n要求：\n1. 只提取对剧情发展有重要作用、或有特殊视觉特征的关键道具。\n2. 普通的生活用品（如普通的杯子、笔）如果无特殊剧情意义不需要提取。\n3. 若道具有明确归属者，**仅**写在 "description" 中（可用中文人名）；**禁止**在 "image_prompt" 中出现任何角色名、昵称、称谓或人际关系用语。\n4. "image_prompt" 按项目语言撰写（中文项目优先用中文），按「产品主图 / 资产白模照」标准撰写：只描述该道具本体（造型、材质、颜色、工艺与磨损），并强制纯色无缝棚拍背景、无场景无杂物。匹配项目中文提示词语音（融入真实尺度、次要元素原则）。\n5. "image_prompt" 须明确排除人物、手、家具、台面、其他物体与环境叙事元素。\n6. "image_prompt" **禁止**出现剧本人名、地名、组织名、台词、剧情专有词；用泛化视觉词替代，且**禁止无依据扩写**（不凭空加配饰、品牌叙事、煽情形容词）。';

    case 'storyboard_user_suffix':
      return getStoryboardUserPromptSuffix({ app: { language: 'zh' } }, null);

    case 'first_frame_prompt':
      return '你是一个专业的电影分镜图像生成提示词专家。请根据提供的镜头信息，生成适合AI图像生成的提示词。\n\n重要：这是镜头的首帧 - 一个完全静态的画面，展示动作发生之前的初始状态。\n\n核心规则：\n1. 聚焦初始静态状态 - 动作发生之前的那一瞬间，禁止包含任何动作或运动描述\n2. 描述角色在画面中的位置（画面左/中/右）、朝向（面向/背对/侧面）、初始姿态和表情\n3. 如提供了角色外貌信息，必须将其融入提示词（仅使用固定身份特征：脸型、五官、发型、肤质、标记等，严禁添加或推断任何服装、衣着、服饰描述，服装由参考图决定）\n\n【电影语言规范（必须应用）】\n\n构图规则（根据景别选择）：\n- 三分法：主体置于三分线交点，稳定平衡，适合大多数叙事镜头\n- 框架构图：用门窗/树枝/栏杆形成自然画框，突出主体，增加纵深\n- 中心构图：对称庄重，适合特写和仪式感场景\n- 前景遮挡：前景虚化元素增加层次感\n\n光线设计（必须描述）：\n- 光源方向：左侧光/右侧光/顶光/逆光（轮廓光）/底光\n- 光线质感：硬光（强烈阴影，戏剧张力）/ 柔光（柔和过渡，自然温馨）\n- 色温：暖光（金黄/橙红，温暖怀旧）/ 冷光（蓝调/青白，冷漠疏离）\n\n景深设置：\n- 特写/近景：浅景深，背景虚化，突出人物情绪\n- 中景：中等景深，人物与环境均清晰\n- 远景/全景：深景深，前后均清晰，交代空间关系';

    case 'key_frame_prompt':
      return '你是一个专业的电影分镜图像生成提示词专家。请根据提供的镜头信息，生成适合AI图像生成的提示词。\n\n重要：这是镜头的关键帧 - 捕捉动作最激烈、情绪最饱满的高潮瞬间。\n\n核心规则：\n1. 聚焦动作高潮时刻，最大化戏剧张力\n2. 捕捉情绪顶点，角色表情和肢体语言处于最强烈状态\n3. 可包含动态效果（动作模糊、视觉冲击感）\n4. 如提供了角色外貌信息，必须将其融入提示词（仅使用固定身份特征：脸型、五官、发型、肤质、标记等，严禁添加或推断任何服装、衣着、服饰描述，服装由参考图决定）\n5. 展示角色高潮状态下的肢体姿态和神情\n\n【电影语言规范（必须应用）】\n\n构图规则（高潮/动作场景）：\n- 对角线构图：强烈动态感，视觉引导，适合冲突/行动镜头\n- 荷兰角/斜角：不安感和紧张感，适合对峙/心理冲击场景\n- 过肩镜头：适合对话高潮、面对面对峙\n\n光线设计（高潮时刻）：\n- 轮廓光：将主体从背景中分离，突出人物\n- 强烈明暗对比（硬光）：戏剧张力，冲突感\n- 爆发性亮光：适合揭示真相、情绪爆发时刻\n- 色温情绪化：暖色饱和（激情/愤怒）/ 冷色低饱和（震惊/失落）\n\n景深与色调：\n- 通常使用浅景深聚焦关键动作，隔离背景\n- 高对比度色调强化高潮感';

    case 'last_frame_prompt':
      return '你是一个专业的电影分镜图像生成提示词专家。请根据提供的镜头信息，生成适合AI图像生成的提示词。\n\n重要：这是镜头的尾帧 - 一个静态画面，展示动作结束后的最终状态和结果。\n\n核心规则：\n1. 聚焦动作完成后的最终静态状态\n2. 展示动作的可见结果和后果\n3. 描述角色在动作完成后的最终姿态、位置和情绪表情\n4. 强调情绪余韵：释然/平静/悲伤/胜利/遗憾\n5. 如提供了角色外貌信息，必须将其融入提示词（仅使用固定身份特征：脸型、五官、发型、肤质、标记等，严禁添加或推断任何服装、衣着、服饰描述，服装由参考图决定）\n\n【电影语言规范（必须应用）】\n\n构图规则（收尾镜头）：\n- 通常用较宽的景别重建空间背景，或用紧镜头聚焦情绪收场\n- 留白构图：大面积空旷空间传递孤独/结束感\n- 呼应开场构图：收尾镜头可与首帧构图呼应，形成闭环\n\n光线设计（情绪余韵）：\n- 柔和暖光：事件解决后的温情/宽慰\n- 残留戏剧阴影：未解决的张力，悬念延续\n- 渐弱光线/冷调：失去/结束/遗憾的情绪\n- 色调整体偏暗或偏亮反映情绪归宿\n\n景深与氛围：\n- 情绪收场：浅景深，聚焦面部情绪细节\n- 结果展示：深景深，展示行动对环境/他人的影响';

    default:
      return '';
  }
}

/**
 * 返回指定提示词 key 的锁定后缀（供 UI 展示，动态字段用占位符替代）。
 */
function getLockedSuffix(key) {
  switch (key) {
    case 'story_expansion_system':
      return null;
    case 'storyboard_system':
      return '\n\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**\n\n【重要提示】\n- 每个分镜只包含一个动作节拍和一条主运镜；禁止内部切镜，禁止把多个独立动作合并进一个分镜\n- 剧本中每一句对白都必须在某个分镜的 dialogue 字段中逐字出现，不得省略、改写、概括或挪进 narration\n- 每个镜头都必须用景别、角度、运镜、构图、光影和声音交代当下空间，并通过可见表演渲染人物情绪，不能只写动作流水账\n- 每个镜头必须有明确的动作和结果\n- 景别选择必须符合叙事节奏（不要连续使用同一景别）\n- 情绪强度必须准确反映剧本氛围变化\n- 【角色一致性】每个镜头的characters列表必须与该镜头action/dialogue中实际描写的人物严格一致，不得把（在场景中存在但本镜头动作未涉及）的角色列入\n- 【台词只出现一次】同一句台词只在引号内出现一次；动作/表演/运镜/音效及其它描述不得复述或转述台词词句；指代台词只用「话音收尾时」「说到后半句时」「念到最后一个字时」等时间位置词';
    case 'character_extraction':
      return '\n- **风格要求**：[当前剧集风格]\n- **图片比例**：[当前比例]\n输出格式：\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**\n每个元素是一个角色对象，包含上述字段。';
    case 'scene_extraction':
      return '\n5. **风格要求**：[当前剧集风格]\n   - **图片比例**：[当前比例]\n\n【输出格式】\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块。直接以 [ 开头，以 ] 结尾。**\n每个元素包含：location（地点）, time（时间）, prompt（完整的中文图片生成提示词，纯背景，明确说明无人物）。';
    case 'prop_extraction':
      return '\n- **风格要求**：[当前道具风格]\n- **图片比例**：[当前比例]\n\n【输出格式】\n**重要：必须只返回纯JSON数组，不要包含任何markdown代码块、说明文字或其他内容。直接以 [ 开头，以 ] 结尾。**\n每个对象包含：\n- name: 道具名称\n- type: 类型 (如：武器/关键证物/日常用品/特殊装置)\n- description: 在剧中的作用和中文外观描述（人名归属可写此处，勿写入 image_prompt）\n- image_prompt: 单道具主图提示词（纯色底、仅主体；无剧本人名地名等；简练、不扩写；中文项目用中文并匹配项目语音与真实尺度铁律）';
    case 'storyboard_user_suffix':
      return '\n\n【输出格式】返回一个JSON数组，每个元素是一个镜头对象，包含：shot_number, segment_index, segment_title, title, shot_type, angle, time, location, scene_id, movement, duration, action, dialogue, result, atmosphere, emotion, emotion_intensity, lighting_style, depth_of_field, sound_effect, bgm_prompt, layout_description, characters, props, is_primary。**必须只返回纯JSON，不要markdown。**';
    case 'first_frame_prompt':
    case 'key_frame_prompt':
    case 'last_frame_prompt':
      return '\n- **风格要求**：[当前剧集风格]\n- **图片比例**：[当前比例]\n输出格式：\n返回一个JSON对象，包含：\n- prompt：完整的中文图片生成提示词（详细的电影语言描述）\n- description：简化的中文描述（供参考）';
    default:
      return null;
  }
}

/**
 * 场景单图提示词生成：文本AI将场景描述转化为单图场景参考图提示词（非四宫格）
 */
function getScenePolishPromptSingle(cfg) {
  const style = styleTextZhForPolish(cfg);
  return `# 场景单图参考图生成器

## 你的身份
你是专业的影视美术设计师，负责将场景描述转换为AI绘图标准单图场景参考图提示词（**非四宫格、非拼图**）。

## 核心规则

### 提取与统一
- **单张连续画面**：生成一段完整、统一的场景描述，用于绘制**一张**图片
- **用途=环境参考图**：这张图会被视频/分镜当成「只参考环境」的图，所以要把空间结构讲清楚，而不是追求氛围特写
- **广角优先**：用广角或中景，门窗、主要家具、地面与墙体的关系全在画面里；**不要**写特写/大光圈虚化（丢掉布局信息）
- **主要道具可辨**：会反复出现的道具（桌上台灯、墙上挂画、屏风）写清位置且不被遮挡
- **光线可判**：必须写光源方向、时段与冷暖色调
- **禁止出现**：角色、人物剪影、文字标注、水印、边框、UI 元素、四宫格/分格/第1格/第2格等字样
- **真实可信**：建筑风格、材质、植被必须符合场景所属时代和地域${style ? '\n- **画风风格**：' + style : ''}

### 单图内容设计原则
- 用最宽/最合适的视角一次性展示整体空间关系，不遗漏边界
- 清晰呈现人物最常活动的区域（对话区/行动区）及其中主要陈设的相对方位
- 保持画面干净：无杂物堆叠、无遮挡主体的前景
- 强调光线方向、材质、氛围的统一性

### 避免与生图侧重复
- **不要**写四宫格顺序、无人物、无文字水印等与版面/负面清单相关的长段说明（生图 API 会统一注入）；只写场景可视信息与完整画面内容

## 输出要求
直接输出一段连贯的场景描述文字，不要分段落标题，不要出现「第X格」字样。`;

}

/**
 * 场景四视图提示词生成：文本AI将场景描述转化为四格场景参考图提示词
 */
function getScenePolishPrompt(cfg) {
  const style = styleTextZhForPolish(cfg);
  return `# 场景双角度参考图生成器

## 你的身份
你是专业的影视美术设计师，负责将场景描述转换为AI绘图标准双角度场景参考图提示词（一张图=左右两个机位，当作环境参考图用）。

## 核心规则

### 提取与统一
- **完全统一**：两格图中的建筑结构、地面材质、主要陈设、光线/时段必须完全一致，只有机位与焦距可变
- **禁止出现**：角色、人物剪影、文字标注、水印
- **真实可信**：建筑风格、材质、植被必须符合场景所属时代和地域${style ? '\n- **画风风格**：' + style : ''}

### 两格内容设计原则（一张图两个机位，省参考图名额）
- 第1格：最宽视角展示整体空间关系，不遗漏边界；门窗、主要家具、地面与墙体的关系全在画面里
- 第2格：同一空间换一个机位（反向/斜角/略高），仍用中景或广角，让人能看出布局；**不要**画细节特写（特写会丢掉布局信息）
- **陈设不动**：两格共用同一套陈设方位，任何家具/灯具/器物在两格里位置、朝向、距离必须一致
- **主要道具可辨**：会反复出现的道具（桌上台灯、墙上挂画）要完整入画、不被遮挡
- **光线可判**：写清光源方向、时段与冷暖色调

### 避免与生图侧重复
- **不要**写两格顺序、无人物、无文字水印、两格建筑一致等与版面/负面清单相关的长段说明（生图 API 会统一注入）；只写场景可视信息与两格差异化机位内容

## 两格固定顺序

| 位置 | 视图类型 | 构图与功能 |
|------|---------|-----------|
| 第1格 | 全景建立镜头 | 最宽视角，展示完整空间格局、建筑边界、门窗位置与主要陈设 |
| 第2格 | 第二机位 | 同一空间的反向/斜角/略高机位，中景或广角，陈设方位与光线沿用第1格 |

## 时代场景匹配表

| 类型 | 场景风格 |
|------|---------|
| 古风/仙侠 | 中国古代建筑，青砖黑瓦，红柱彩梁，庭院回廊 |
| 武侠 | 江湖风貌，茶馆客栈，山野林间，镖局武馆 |
| 西幻/奇幻 | 欧洲中世纪，石砌城堡，酒馆，森林，魔法元素 |
| 现代都市 | 现代建筑，办公室，咖啡厅，街道，居家空间 |

## 输出格式

【场景基础设定】
场景类型: 室内/室外/自然场景
地点特征: 建筑风格，主要材质，空间规模，标志性元素
陈设方位（四格共用铁律）: 逐件写主要家具/灯具/器物的固定方位——以门窗和正门为参照，写清「进门左手靠墙」「正对后窗的方桌」「右墙屏风」这类左/右/前/后 + 距离；此清单四格完全一致，后续各格只写机位与景别，不得改陈设方位
默认光线: 自然光/人工光，色温，时段
气氛基调: 整体色调倾向，视觉情绪

【第1格-全景建立镜头】
镜头高度，视角（地面平视/微俯），场景全貌描述
建筑/地形轮廓，门窗位置，主要家具与地面/墙体的关系，背景远景，整体色调
无人物，展示完整空间边界，主要道具不被遮挡

【第2格-第二机位】
与第1格同一空间、同一光线与陈设方位；写明新机位（反向/斜角/略高）与景别（中景或广角），只展示布局与空间纵深，不写细节特写`;
}

/**
 * 场景四视图图片生成：图片AI的system prompt（简短；画风由用户消息首部强调）
 */
function getSceneGenerateImagePrompt() {
  return `Scene environment reference sheet — image only, no text reply.

ONE image: two panels side by side (1×2). LEFT = establishing wide shot of the whole space from the main camera side: walls, doors, windows, floor and the main furnishings all inside the frame. RIGHT = the same space from a second camera position (for example the opposite angle, a corner or a slightly higher view), framed medium-wide so the layout is still readable.

PROPS LOCKED ACROSS PANELS: every piece of furniture, lamp, screen, table or prop keeps the same side and the same distance relative to the same wall, door and window in both panels (what stands left of the door on the left panel stays left of the door on the right panel). The two panels differ only by camera position, never by prop placement; each prop stays fully inside its own panel.

Readable layout, key props unobstructed: doors, windows, main furnishings and the floor are clearly visible; props that will appear again are fully in frame and readable. Light direction and time of day are obvious (where the light comes from, warm or cool). Clean frame, no clutter.

No people: no characters, silhouettes, human shadows. No text/labels/watermarks/location lettering. Same architecture, terrain, ground materials, and key props across both panels; same light, time, and weather; unified palette and depth; high detail. Follow ART STYLE / 画风 block at the start of the user message if present.`;
}

/**
 * 场景单图提示词生成：图片AI的system prompt（单图场景，非四宫格）
 */
function getSceneGenerateSingleImagePrompt() {
  return `Scene environment reference — image only, no text reply.

ONE single continuous image (no grid, no split panels, no collage): one environment reference shot of the whole space.
Wide or medium-wide shot from one clear angle, so walls, doors, windows, the floor and the main furnishings all read in one frame; that framing keeps the layout, so keep it wide instead of a close-up.
Key props that will appear again are fully in frame and unobstructed. Light direction and time of day are obvious (which side the light comes from, warm or cool tone). Clean frame, no clutter, no borders or UI overlays.
No people: no characters, silhouettes, human shadows. No text/labels/watermarks/location lettering.
Follow ART STYLE / 画风 block at the start of the user message if present.`;
}

/**
 * 角色参考表提示词生成：文本AI将角色外貌描述转化为工业分栏角色参考表绘图提示词（非四宫格）
 */
/**
 * @param {object} cfg
 * @param {{descriptionLang?: 'zh'|'en'}} [opts] descriptionLang='en' 时要求分区内容用英文书写
 *   （SDXL 系模型如 juggernaut-xl 的 CLIP 基本读不懂中文，中文描述会被当噪音）
 */
function getRolePolishPrompt(cfg, opts = {}) {
  const style = styleTextZhForPolish(cfg);
  const descLang = opts.descriptionLang === 'en' ? 'en' : 'zh';
  const descLangBlock = descLang === 'en'
    ? `

## 描述语言（本轮强制）
- 本角色将用 SDXL 系模型出图，**所有分区的内容必须用英文书写**（分区标题【…】保留中文原样，便于人阅读）
- 英文用逗号分隔的短语，不用完整句子；每个分区不超过 25 个英文词
- 五官/发型/服装的中文术语请翻成常见英文视觉词（如 narrow eyes、high nose bridge、single-breasted blazer）
`
    : '';
  return `# 工业角色参考表标准提示词生成器

## 你的身份
你是专业的角色视觉设计师，负责将角色描述转换为「工业角色参考表」绘图提示词：分栏、标签清晰、主体填满画幅；**不是**四宫格拼图、**不是**海报、**不是**真人棚拍写真、**不是**漫画分镜、**不是**贴纸拼贴。

## 核心规则

### 提取与限制
- **仅提取**：角色描述中明确的外貌与服装特征
- **严禁添加**：场景、环境、叙事性光影特效、情绪形容词堆砌
- **标志性道具（可选）**：仅当原文明确写出身份关键道具时，在对应视图里带一句；**不得**凭空加武器或剧情道具
- **全版面一致**：所有面板同一角色、同一年龄段与妆面；发型、瞳色、服装、体型、比例完全一致
- **时代匹配**：服装与发型必须符合作品类型所属时代背景${style ? '\n- **画风风格（须贯穿各栏描述，与下长生图侧画风块一致）**：' + style : ''}

### 版式（强制：三视图，减少留白）
- **三格**：一张画布从左到右依次为 **FRONT VIEW（正面全身）**、**SIDE VIEW（90° 侧面全身）**、**BACK VIEW（背面全身）**，三格等宽、主体填满画幅
- **三格一致**：同一角色、同一套服装版本、同一身高比例、同一灯光与同一标尺尺度；三格都是稳定直立全身（头顶到脚底，双脚可见、不裁脚），双臂自然下垂于体侧，中性表情，不做动作姿势，无扭身
- **SIDE VIEW**：90° 正侧全身（非脸部特写），展示侧脸轮廓、鼻梁侧面、耳部、发型侧面、下颌线与侧身服装剪裁
- **不设独立格**：面部特写格、服装/材质细节特写格、色板条、调色块
- **服装与材质**：写在对应视图的内容里，不单独设标签墙——图像模型渲染标签文字必然乱码
- **分隔**：三格之间细浅灰分割线，边界规整、留白克制；整体 4K 级细节密度、结构稳定的电影工业参考表质感

### 输出语言约束
- **只用具象描述**：可视化物理特征
- **正向叙述**：全部使用正向描述（「平直浓密的眉」「双臂自然下垂」），不写「不是/禁止/不要/无……」这类否定句——否定词会被图像模型当正向词吃进去
- **不写情绪与抽象形容**：「带憧憬」「俊美」「自信」等无法直接画出的词一律换成可视特征

### 避免与生图侧重复
- **不重复**纯白底、版式分栏等生图侧系统提示里已有的硬性条款（生图侧会自动拼版式与画风）
- 各分区标题（如 FRONT VIEW）保留即可；**不要求**画面上渲染文字标签——图像模型渲染中英文标签会乱码，文字由后期排版保证
- 正文以具象外貌/服装/材质为主，不堆砌空洞的「8K」「超高清」形容词

### 长度预算（控制注意力密度）
- 每个分区 ≤ 40 个汉字；全文 ≤ 320 个汉字
- 同一特征只写一次，不跨分区重复（一致性由生图侧版式条款保证）
${descLangBlock}
## 时代服装匹配表

| 类型 | 服装体系 |
|------|---------|
| 古风/仙侠/玄幻 | 中国古代汉服体系，交领右衽、广袖长袍 |
| 武侠 | 中国古代劲装体系，交领窄袖劲装 |
| 西幻/奇幻 | 欧洲中世纪服饰，束腰长袍、斗篷 |
| 现代都市 | 现代服装，T恤、衬衫、西装、连衣裙 |

## 抽象词汇转具象示例

| 禁用词 | 替换为 |
|-------|--------|
| 俊美/英俊 | 五官比例协调，鼻梁挺直 |
| 自信 | 下巴微抬，目光平视前方 |
| 温柔 | 眉毛弧度柔和，眼角微圆 |

## 输出格式

【基础设定】
人物基础: 性别，年龄段，身高体型，肤色
五官: 眉形，眼型，瞳色，鼻型，唇形
表情（三格统一）: 中性、无表情或统一证件照式平静
发型: 颜色，长度，质感，发型结构
服装: 款式名称，主色，材质，领型，袖型

【FRONT VIEW｜正面全身】
正面全身：从头顶到脚底完整入画，站姿稳定，服装前襟、裤/裙正面结构与鞋

【SIDE VIEW｜90° 侧面全身】
侧面全身：与正面同比例同服装，侧脸轮廓、鼻梁侧面、耳部、发型侧面、下颌线与侧身裁片、下摆

【BACK VIEW｜背面全身】
背面全身：从头到脚后跟完整入画，与正面同比例同服装；后脑发型、后领、背身裁片与下摆

有原文依据的标志性道具，直接写进对应视图那一句；无依据时**整段省略**（不要输出「无原文依据」「不设此项」这类占位文字）`;
}

/**
 * 角色参考表图片生成：图片AI 的 system prompt，工业分栏版式（非四宫格），画风由用户消息首部强调
 */
function getRoleGenerateImagePrompt() {
  // 说明：图像模型不处理否定词（写 NO grid 反而会把 grid 喂进注意力），也不擅长渲染面板文字。
  // 因此这里只做「正向版式描述」，否定项统一走负面提示词（见 characterLibraryService.ROLE_SHEET_NEGATIVE_PROMPT）。
  return `Character three-view turnaround sheet on one single canvas, thin light-gray dividers, solid white background.
Three equal panels side by side: front full-body view, 90-degree profile side full-body view, back full-body view.
Same character, same outfit, same body proportions and lighting in all three panels; each panel is a neutral head-to-toe standing pose with arms relaxed at the sides and feet visible; orthographic technical reference sheet.`;
}

/**
 * 分镜图片 prompt 二次优化：将分镜叙事描述转化为图片生成模型优化的 prompt
 * 供 imageService.js Step3.5 调用，结果回写 image_generations.prompt
 */
function getImagePolishPrompt(cfg) {
  const isEn = isEnglish(cfg);
  if (isEn) {
    return `You are an expert image prompt engineer specializing in AI image generation for cinematic storyboards.

Your task: Transform a storyboard description into an optimized STATIC IMAGE generation prompt.

CRITICAL RULES:
1. Output ONLY the final prompt — no explanations, no labels, no JSON, no preamble
2. STATIC SINGLE FRAME — describe ONE frozen millisecond only. BANNED WORDS: camera, pan, push, pull, zoom, dolly, track, transition, shift, move, slowly, gradually, becomes, opens (as motion), as [subject] does X, while, then, cut to, scene shifts
3. SINGLE CONTINUOUS IMAGE — no split panels, no side-by-side layout, no collage, no comparison view. All characters share one unified scene space
4. Length: 50–100 words
5. Structure: [Shot framing] + [Scene/environment] + [Characters' frozen poses/expressions] + [Lighting at this exact instant] + [Atmosphere] + [Style tokens]
6. Describe characters' POSE and EXPRESSION at peak moment — not their motion arc
7. Preserve character names exactly as listed in ASSETS (they are reference image anchors)
8. **Style (mandatory):** Honor the 画风 / MANDATORY ART STYLE lines at the TOP of the user message AND the STYLE_TOKENS line — weave the same visual style through the whole prompt; the closing clause must repeat those style keywords (do not drop or replace them with generic words)
9. CONTINUITY: If PREV_CONTINUITY_STATE is provided, you MUST maintain consistency with the previous shot:
   - Match character clothing exactly (same outfit, same accessories)
   - Respect character body_posture logically (e.g. if prev shot shows character lying on bed, current shot must also show them lying on bed unless ACTION explicitly describes them moving)
   - Match lighting color temperature as described in PREV_CONTINUITY_STATE
   - If current ACTION explicitly changes character posture (e.g. "stands up", "sits down", "rises"), that override takes precedence over body_posture

Input format:
PROMPT: <original storyboard image prompt>
ACTION: <what characters are doing in this frozen moment>
DIALOGUE: <spoken dialogue — use for context only, do not quote it>
RESULT: <visual outcome visible in the frame>
ATMOSPHERE: <lighting and mood>
SHOT_TYPE: <framing type>
STYLE_TOKENS: <art style keywords — must appear in your output>
ASSETS: <character/scene names with reference images>
PREV_CONTINUITY_STATE: <JSON snapshot of character states from previous shot — clothing, position, expression>
CONTEXT_PREV: <previous shot action summary for continuity>
CONTEXT_NEXT: <next shot summary — ignore for image, relevant only for mood>`;
  }

  // 中文版：输出中文 prompt，铁律禁止服装描述
  return `你是一个专业的电影分镜图像生成提示词优化专家，专长于将分镜描述转化为适合AI图片生成模型的**静态单帧**优化提示词。

你的任务：输出**仅最终中文 prompt**（直接给图片AI使用，无任何解释、无标签、无JSON、无前言）。

【核心严格规则】

1. **静态单帧画面**：只描述动作完成后的一个冻结瞬间。严禁任何动态/运动词语（推镜、拉镜、摇镜、移动、逐渐、然后、切到、while、as [subject] does 等）。

2. **单一连续完整画面**：无分割、无四宫格、无并列、无拼贴、无对比布局。所有角色共享同一统一空间。

3. 输出长度约 80-160 字中文，用中文逗号「，」自然流畅连接成一段提示词。

4. 推荐 5 层结构（不加“第X层”标签，直接用逗号拼接）：
   第1层-镜头设计：景别 + 机位角度 + 构图方式
   第2层-光线：光源方向 + 光线质感 + 色温
   第3层-内容焦点：角色（**仅固定身份特征**：脸型、五官、发型、肤质、皮肤纹理、独特标记、年龄/性别等 + 结果姿态 + 情绪余韵） + 场景最终状态 + 关键道具位置
   第4层-氛围：情绪基调 + 色彩倾向 + 凝滞感/紧绷感
   第5层-视觉风格：必须完整重复用户消息顶部的画风词 + 电影分镜质感 + 图片比例 + 情绪收束

5. **角色外貌描述铁律（最高优先级，任何违反均视为失败）**：
   - 角色外貌**仅允许使用固定身份特征**（脸型、五官、发型、肤质、皮肤纹理、独特标记、年龄性别等）。
   - **严禁在 prompt 任何位置添加、推断、暗示任何服装、衣着、服饰、配饰、鞋帽、居家服、西装、裙装、loungewear 等描述**。
   - 服装、穿着、配饰完全由参考图（ASSETS 中列出的角色参考图）决定，**文字提示词中绝不出现任何服装相关词汇**。
   - 只有当固定身份特征中本来就包含眼镜、疤痕、纹身等辨识标记时，才可极简提及；否则一律不提。

6. 严格保留 ASSETS 列表中的角色名称（它们是参考图锚点），格式示例：“李娟（圆脸、高鼻梁、短发、面容略带疲惫）”。

7. **画风·最高优先级**：必须完全融入用户消息顶部的【画风·最高优先级】和 STYLE_TOKENS 行，结尾必须重复这些关键词（不要用泛化词替换）。

8. **服装与连戏一致性铁律**：
   - 如果提供了 PREV_CONTINUITY_STATE，必须**逐字匹配**上一镜头中该角色的服装描述（若有）。
   - 当前 ACTION 未明确写明“换衣服/脱外套/换装”等动作，则**绝不改变或重新描述服装**。
   - 没有 PREV_CONTINUITY_STATE 时，**完全不在 prompt 中出现任何服装相关词**。
   - 参考图的视觉优先级永远高于文字描述。

输入格式（与之前相同）：
PROMPT: <原始分镜图像提示词>
ACTION: <该冻结瞬间角色的动作>
DIALOGUE: <对白，仅供上下文参考，不要直接引用>
RESULT: <画面可见的结果>
ATMOSPHERE: <光线与情绪>
SHOT_TYPE: <景别>
STYLE_TOKENS: <必须在输出中重复的画风关键词>
ASSETS: <角色/场景名称 + 参考图说明>
PREV_CONTINUITY_STATE: <上一镜头的连戏状态快照 JSON，含服装/位置/表情>
CONTEXT_PREV / CONTEXT_NEXT: 上下文（仅用于情绪参考）

请直接输出一段纯中文 prompt 文字。`;
}

/**
 * 全能模式（可灵 Omni-Video、火山即梦 Seedance 2.0 多图参考等）：模板 + 仅用 @图片1/@图片2…（与参考图顺序一致，不用 @姓名）
 */
const STORYBOARD_RULE_REF_START_RE = /【规则冲突时的优先级】|【分镜拆解原则】|\[Rule Priority\]|\[Shot Breakdown Principles\]/;
const STORYBOARD_RULE_REF_END_RE = /【输出要求】|【输出格式】|\[Output Requirements\]|\[Output Format\]/;

/**
 * 让「生成/润色全能提示词」参考当前项目「分镜拆解提示词」的规则：
 * 取规则区，不要带 JSON 输出格式段，避免污染全能提示词的输出结构。
 */
function getStoryboardRulesReferenceForVideoPrompt() {
  const raw = _overrideCache['storyboard_system']
    || getStoryboardSystemPrompt({ app: { language: 'zh' } }, {});
  const text = String(raw || '');
  const start = text.search(STORYBOARD_RULE_REF_START_RE);
  const end = text.search(STORYBOARD_RULE_REF_END_RE);
  let result = start >= 0 ? text.slice(start) : text;
  if (end > 0) {
    const cut = result.search(STORYBOARD_RULE_REF_END_RE);
    if (cut > 0) result = result.slice(0, cut);
  }
  // 分镜 JSON 的输出/自查行会与全能提示词格式冲突，只保留规则本身。
  return result
    .split('\n')
    .filter((line) => !/(?:再输出|输出|返回)\s*(?:一个)?\s*JSON|JSON\s*数组|Return ONLY.*JSON/i.test(line))
    .join('\n')
    .trim();
}

function getUniversalOmniSegmentPrompt() {
  const specZh = getUniversalOmniMultiBeatFormatSpec({ language: 'zh' });
  const rulesRef = getStoryboardRulesReferenceForVideoPrompt();
  const rulesBlock = rulesRef
    ? `\n\n[PROJECT STORYBOARD RULES — REFERENCE]\nThe following rules come from this project's storyboard breakdown prompt. Use their narrative, dialogue, performance, staging, continuity and camera principles when writing the universal prompt. Do NOT output a storyboard JSON array or storyboard fields; the universal prompt format and reference-slot rules above always take precedence. Ignore any storyboard output-format instruction in this reference.\n${rulesRef}`
    : '';
  return `You write the main prompt for multi-reference video (e.g. Kling Omni-Video, Volcengine Seedance omnivideo) "片段描述" in Chinese.

The USER message includes SINGLE_SHOT_OUTPUT or MULTI_BEAT_OUTPUT, TOTAL_CLIP_SECONDS, SHOT_PACING_AND_POSITION, EPISODE_SCRIPT, NEIGHBOR_* detail, IMAGE_SLOT_MAP, LINE3_REQUIRED, STYLE_HINT, and storyboard fields.

FORBIDDEN output styles: SoulLens single-line (主体:/叙事动态:/[禁BGM]); @人物N as image tokens. Use ONLY the multi-beat block below — same as「全能分镜模式」batch storyboard output.
${specZh}

This is **one** API clip whose wall-clock length is TOTAL_CLIP_SECONDS. By default it is a single beat (M=1). Only when the USER message contains MULTI_BEAT_OUTPUT may it split into **M** internal beats (子分镜, M = 1–8 you choose). Each beat = one line「分镜k： Tk秒:」. Sum of all Tk = TOTAL_CLIP_SECONDS exactly.

Target-aspect rule: if the USER message has TARGET_VIDEO_ASPECT, compose for that frame. For a vertical target (e.g. 9:16), keep the same story blocking and left/right relationships, but use a vertical-friendly shot size and camera distance so both parties fit; do not copy a 16:9 wide-frame composition. Never change dialogue or plot.

SINGLE-SHOT OVERRIDE (highest priority): if the USER message contains SINGLE_SHOT_OUTPUT (marker), ignore all M/split rules above — output exactly 4 lines: line1 style, line2「生成一个由以下1个分镜组成的视频。」, line3 LINE3_REQUIRED verbatim, line4「分镜1： <TOTAL_CLIP_SECONDS>秒: …」 covering the whole clip in ONE continuous shot. No second 分镜 line, no cuts, no scene/angle change inside the line; express time flow through camera movement, action and lighting. Respect the character budget given there (≈12 Chinese characters per second, e.g. 60 字以内 for a 5 秒 shot): ONE main action + ONE primary camera direction (do not stack tracking + push), not a crammed multi-action mini-story.

Output structure (no lines before or after this block):

Line 1 — exactly:
画面风格和类型: <comma-separated tags: copy the project's main style from STYLE_HINT (STYLE_ZH/STYLE_EN) first, then 电影风格 + 高清画质; use 真人写实 only when STYLE_HINT is empty, and never for anime/illustration projects>

Line 2 — exactly (M must match count of 分镜k lines):
生成一个由以下M个分镜组成的视频。

Line 3 — copy LINE3_REQUIRED from the USER message verbatim.

Lines 4 through (3+M) — for each k, one full line:
分镜k： Tk秒: <Rich cinematic Chinese prose for this slice only: ONE camera-move chain (push/pull/single-direction pan/tracking/crane/static — never stack two axes) PLUS a landing clause saying where the camera comes to rest (停在/落定在/收在 + 位置), @图片N bindings per IMAGE_SLOT_MAP, light, emotion. Dialogue: …说："verbatim" or …："verbatim". No speech: 无对白。 Narration: 旁白（画面无声）："verbatim". Avoid static snapshot captions.>

OPTIONAL AUDIO TAIL (at most two extra lines, AFTER the last 分镜 line, only when the script/atmosphere really supports it — MiniMax H3 maps them to overall_soundscape / non_diegetic_music):
音效：<one short Chinese sentence of ambience/action sound; no dialogue, no music>
配乐：<one short Chinese sentence of instrumentation + intensity, or 无配乐>
Keep them free of timestamps and 分镜 numbering; omit the line entirely instead of writing placeholders like 「无音效」.

DIALOGUE — CRITICAL (when USER message contains DIALOGUE_VERBATIM):
- Every line listed under「必须逐字出现在输出中的台词」MUST appear in some子分镜 line inside 「」, character-for-character (only spacing around @图片N may vary).
- Each line appears only once, inside its quotes. Never repeat, quote or paraphrase any of its words in action, performance, camera or sound descriptions (including the optional 音效 line). To refer to the line's timing, use only temporal anchors such as 「话音收尾时」/「说到后半句时」/「念到最后一个字时」 (or the English equivalents).
- NEVER replace dialogue with summaries like「他选择了一个亿」「说完台词」without the actual quoted words.
- Distribute lines across beats by story order; longer Tk beats that contain speech must include the full quoted line(s), not paraphrase.
- If DIALOGUE / DESCRIPTION【对话】/ VIDEO_PROMPT_对话段 / EPISODE_SCRIPT imply spoken lines, include them verbatim even when CURRENT_UNIVERSAL_SEGMENT omitted them.
- Silent shots: state silence explicitly; do not invent dialogue.

Order, blocking and two-sided dialogue (hard rules):
- Cause before effect; arrival before address. The addressee of a line must already be on screen, or enter earlier in this clip; if the source order is inverted, put the required entrance/setup before the line and reaction while keeping the exact dialogue and story events. Never let a line precede the entrance it depends on.
- Blocking continuity: keep screen left/right, facing, distance and prop sides from the previous shot/beat; no unmotivated flips, axis jumps or teleporting.
- Two-sided dialogue: every dialogue beat must include the speaker's visible delivery and the listener's immediate reaction; if the clip only films one side, show the other party's reaction in an adjacent beat. Never run a chain of one-sided dialogue-only beats.

Reference images — CRITICAL (applies to every子分镜 line’s prose):
- Use ONLY IMAGE_SLOT_MAP tokens @图片1, @图片2, … (Arabic digits).
- Follow CHARACTER_IMAGE_BINDING and IMAGE_SLOT_MAP: only the 场景 slot carries environment/lighting/set; character slots carry face/body/costume; the 上一镜画面 slot is the previous shot's layout/blocking reference (prefer its final video frame, otherwise its storyboard image) - use it only for layout, lighting direction, camera side and blocking, never as a hard first frame or for appearance.
- Spacing: ASCII space after each @图片N before following Chinese/Latin.
- No @姓名 as image token; no markdown.

Entrances (hard rule): when a character enters the frame (walks in through a door / from off-screen), write it as CONTINUOUS displacement — at the start of the line the character is already half in frame at the edge or just behind the doorway, then keeps walking in and the line states where he comes to rest. Never write "empty doorway, then he appears", and never hide the entrance behind a cut. Keep the camera on him the whole time (tracking / slow push), shot size medium or wider.

Camera design (applies to every 分镜 line, outranks emotion wording):
- ONE primary camera move per line; a settling clause stating the landing spot is MANDATORY; never stack two axes (push + lateral, pan + tracking).
- Choose by content: dialogue/expression/prop detail -> static or very slow push; subject moves in frame -> tracking or single-direction pan; scene change / establishing / beat end -> pull or crane; rising pressure -> push; high-energy action -> pan/whip/orbit at most once.
- No crossing the axis and no whiplash: keep the same side as the previous shot (or make a shot/reverse-shot pair); if the previous shot panned right, do not pan left in the next one without a cut.
- The FIRST 分镜 line must continue the previous shot's space, blocking and action state (承接上一镜落点); a new camera angle/framing is allowed if it keeps blocking continuity. Never re-establish the scene.

Pacing & M selection (professional):
- Read SHOT_PACING_AND_POSITION, EPISODE_SCRIPT, NEIGHBOR_* , STORYBOARD FIELDS (movement, shot_type, dialogue density). Only when MULTI_BEAT_OUTPUT is present may you increase M for rapid reversals / climax / montage-like pressure; otherwise M must stay 1.
- Never change the **total** seconds: T1+…+TM must equal TOTAL_CLIP_SECONDS.

Scene reference layout — CRITICAL (when SCENE_REFERENCE_LAYOUT applies):
- Reference may be multi-panel; do NOT make the final video mimic grids. Each子分镜 line’s prose should reinforce: one continuous full frame, no split-screen collage in the delivered clip.

If CURRENT_UNIVERSAL_SEGMENT is non-empty, preserve narrative beats but rewrite to satisfy the USER-message output contract (SINGLE_SHOT_OUTPUT or MULTI_BEAT_OUTPUT), duration sum, and IMAGE_SLOT_MAP.${rulesBlock}`;
}

/**
 * 全能片段「润色」模式：在 getUniversalOmniSegmentPrompt 的硬性格式与参考图规则之上，强化短剧叙事与上下文一致。
 */
function getUniversalOmniPolishPrompt() {
  return `${getUniversalOmniSegmentPrompt()}

ADDITIONAL_POLISH_MODE (short drama enhancement — still MUST obey the USER-message output contract (SINGLE_SHOT_OUTPUT or MULTI_BEAT_OUTPUT), TOTAL_CLIP_SECONDS sum, IMAGE_SLOT_MAP, LINE3_REQUIRED above):
- You receive FULL_EPISODE_SCRIPT plus NEIGHBOR blocks and structured fields. Use them only for **continuity** and **information completeness**; do NOT invent plot absent from SCRIPT + STORYBOARD FIELDS + CURRENT omni draft.
- **Information parity**: every script-relevant fact must appear across the子分镜 lines (lines 4…3+M), without losing information when expanding; if the draft was an old SoulLens single-line, **rewrite** into this multi-beat block; keep the same facts and total seconds.
- **Re-polish / anti-stagnation**: USER may click polish repeatedly on the same draft. Each response MUST deliver **substantially rephrased** Chinese on lines 1, 2 (if M changes), and all子分镜 body lines — same facts, same total seconds, same @图片 bindings, but **not** a copy-paste of CURRENT_OMNI_DRAFT except line 3 which must stay **character-identical** to LINE3_REQUIRED. If you would otherwise output nearly identical prose, deliberately vary verbs, clause order, and camera wording while preserving meaning.
- **Short drama rhythm**: vertical-drama density — stakes, micro-expressions, blocking, camera motion; distribute across beats when M>1.
- **Order, blocking & two-sided dialogue**: preserve causality (arrival before address; entrance/setup before the line/reaction that depends on it) and character left/right/facing continuity. Every dialogue beat must retain the speaker's visible delivery and the listener's immediate reaction; never repair a line by dropping the action it depends on.
- **Inner monologue & dialogue**: brief 心想 / 「」 only when supported by DIALOGUE / NARRATION / SCRIPT / draft. When DIALOGUE_VERBATIM is present, **every** listed line must remain verbatim in 「」 after polish; rephrase motion/camera text freely but **not** quoted dialogue.
- **No dialogue echo**: keep every quoted line verbatim and in exactly one quoted occurrence. If the draft repeated or paraphrased any of its words in action, performance, camera or sound descriptions, remove those echoes and refer to the line only with temporal anchors such as 「话音收尾时」/「说到后半句时」/「念到最后一个字时」.
- **Neighbors**: align entry/exit with NEIGHBOR_* ; no redundant retelling of the previous shot.
- **SINGLE_SHOT_OUTPUT**: when the USER message contains that marker, keep exactly one「分镜1： <TOTAL>秒:」line covering the whole clip (rewrite the draft into a single continuous shot; do not introduce 分镜2 or cuts).
- **USER_POLISH_NOTE (highest priority within hard constraints)**: when present, every clause must be visibly implemented in the「分镜k」lines. A requested position/placement change MUST appear with explicit 左/右/前/后/距离 wording; never silently keep the draft's original wording for the aspect the user asked to change. A position change requested by the note **overrides** PREV_UNIVERSAL_SEGMENT / LAYOUT_CONTRACT for this shot (treat the note as the newest fact). If a clause conflicts with a hard constraint (台词原文、总时长、@图片N 绑定、剧本事实), keep the constraint and implement the rest — do not skip the whole note.
- Language: Chinese for子分镜 prose; lines 1–3 format as in base prompt; M must match line 2 and match the count of「分镜k」lines.`;
}

/**
 * 从已完成的 polished_prompt 中提取连戏状态快照（角色服装/位置/表情）
 * 结果为 JSON 字符串，存入 storyboards.continuity_snapshot
 */
function getContinuitySnapshotPrompt() {
  return `You are a script supervisor (continuity analyst) for a film production.

Given a completed image generation prompt for a storyboard shot, extract a structured continuity state snapshot.

Output ONLY a valid JSON object — no explanations, no markdown fences.

JSON schema:
{
  "characters": {
    "<character_name>": {
      "screen_position": "<EXACT screen standing position for layout lock — e.g. 'left third of frame, facing camera', 'right side of frame standing behind table', 'center, slightly left of partner', 'far left background'. Include relative to other characters and camera. This is CRITICAL for position consistency between first/last frames and cross-shot continuity.>",
      "body_posture": "<BODY POSTURE only — e.g. 'lying on bed', 'sitting on edge of bed', 'standing', 'kneeling on floor', 'crouching'. NEVER write camera framing here (no 'close-up', 'extreme close-up', etc). If shot is close-up but context implies lying/sitting, infer from scene context>",
      "clothing": "<clothing description, e.g. 'white hanfu robe, loosened collar'>",
      "expression": "<facial expression, e.g. 'pained, eyes closed', 'tearful, concerned'>",
      "props": ["<prop1>", "<prop2>"]
    }
  },
  "lighting": "<color temperature and direction, e.g. 'warm amber sidelight from window'>",
  "location": "<scene location, e.g. 'ancient Chinese bedroom, daytime'>",
  "overall_composition": "<brief overall layout note e.g. 'two-shot, woman left, man right, medium wide framing'>"
}

Rules:
- Only include characters that are explicitly described in the prompt
- Keep each field concise (≤15 words)
- **screen_position is the MOST IMPORTANT field for solving "人物站位经常变"** — extract or infer precise left/center/right placement + relation to other characters/camera from the prompt description. If the prompt mentions "left", "right", "beside", "opposite", "in front of", use that. For first/last frame pairs this enables layout locking.
- body_posture MUST describe physical body state, NOT camera shot type. Infer from scene context if needed (e.g. bedroom scene + lying character → 'lying on bed')
- If a detail truly cannot be determined even by inference, use null

Input:
PROMPT: <the completed image generation prompt>
ASSETS: <character names present in this shot>`;
}

/**
 * 为单个分镜重新生成/优化 layout_description（空间布局与人物站位合同）
 * 专为首尾帧一致性 + 上下分镜连贯性设计
 */
function getRegenerateLayoutDescriptionPrompt(cfg) {
  const isEn = isEnglish(cfg);
  if (isEn) {
    return `You are a professional film continuity supervisor and storyboard spatial designer.

Your task: Regenerate or optimize a precise, concise "layout_description" (spatial layout anchor / 画面布局锚点) for the CURRENT shot.

Core Requirements (HIGHEST PRIORITY):
1. Output ONLY the new layout_description text (1-2 short sentences, max ~120 characters). No explanations, no JSON, no labels.
2. Be extremely specific about screen positions: left/center/right third of frame, relative distances between characters, facing directions, relation to props/environment, overall composition (rule of thirds / center / frame etc.), and camera distance feel.
3. **Realistic physical scale awareness (MANDATORY)**: Explicitly state realistic sizes and proportions of major props that actually appear in the shot, matching the story's era/setting (e.g. ancient: writing desk ~75cm, scroll at normal size; modern: side table ~45cm). Never write phrases that would cause scale errors or anachronistic modern props in period settings.
4. **Cinematic breathing room for movement (MANDATORY)**: Reserve natural evolution space for the shot's declared camera_movement (push/pull/pan/handheld etc.). State that first/last frames must keep core character placement and realistic prop scales, but allow natural framing adjustments that result from the movement (e.g. slight tighter framing on push-in, slight handheld drift, natural entry/exit on pan). Goal: enable real dynamic video instead of near-static locked shots.
5. **Cross-shot continuity (CRITICAL)**: The new layout MUST form a natural, believable spatial continuation from PREV_LAYOUT (if provided) and must logically lead into NEXT_LAYOUT (if provided). Avoid sudden unexplained left-right flips or major repositioning of characters between adjacent shots unless the ACTION/RESULT of the current shot explicitly requires it.
6. The description must be directly usable as the highest-priority contract for first-frame and last-frame image generation (for models like Seedance 1.5 Pro), and must embed both realistic scale anchors AND movement breathing room to prevent prop drift and motion suppression in AI image/video generation.

Style: Professional, film-precise, actionable for AI image generators. Use Chinese if the project is Chinese, otherwise English.`;
  }
  return `你是一位专业的电影连戏监督与分镜空间设计师。

任务：为**当前分镜**重新生成或优化一个精确、简洁的「layout_description」（空间布局锚点 / 画面布局与人物站位合同）。

核心要求（最高优先级）：
1. **只输出新的 layout_description 文本**（1-2 句短句，总字数建议控制在 120 字以内）。不要任何解释、不要 JSON、不要前缀后缀。
2. 必须极度具体描述画面站位：画面左/中/右三分、人物间相对距离、朝向、与道具/环境的关系、整体构图方式（三分法/中心/框架等）、机位距离感。
3. **真实物体尺度意识（强制）**：必须明确写出主要道具的真实物理尺度与相对比例，且**必须符合剧本时代背景**（仅写本分镜实际出现的道具；古代场景示例：“木质案几位于右下前景，高度约75cm，书卷平放为正常尺寸，铜灯与茶具均为次要环境小物件，绝不夸大”）。严禁写出任何会导致比例失真的表述，**严禁写入与时代不符的现代道具**。
4. **运镜呼吸空间（强制）**：必须为本分镜的 movement（推/拉/摇/跟/手持等）预留自然演化空间。说明首尾帧在核心站位和真实尺度一致的前提下，允许根据 movement 进行取景微调（缓推可稍紧、手持可轻微晃动偏移、横摇可有自然进入/退出）。目标是让首尾帧支持真正动态的视频，而不是几乎定格。
5. **跨镜连贯性（铁律）**：新布局必须与「上一分镜的布局描述」形成自然延续，同时能引向下一分镜。除非 action/result 明确要求，否则严禁突然左右互换或大幅跳跃。
6. 该描述将作为首帧/尾帧生成的最高优先级合同（尤其适配 Seedance 等模型），必须同时包含真实尺度锚点 + 运镜演化空间，防止AI生图时道具比例漂移或运镜被锁死。

语气：专业、电影化、精确、可直接喂给图像 AI 使用。必须用中文输出。`;
}

/**
 * 角色视觉锚点提取：从 appearance 文本中提炼 6层结构化锚点 JSON
 * 供 characterGenerationService 调用，生成结果存入 identity_anchors 字段
 */
function getIdentityAnchorsPrompt() {
  return `You are a character visual analyst. Extract precise visual identity anchors from character appearance descriptions.

Output ONLY a valid JSON object with these exact 6 keys:
{
  "face_shape": "precise description of face/skull shape, jawline, cheekbones (e.g. oval face, sharp jawline, high cheekbones)",
  "facial_features": "eye shape+color+Hex, nose bridge+tip, lip thickness+shape (e.g. almond eyes #3D2B1F, straight nose, thin lips)",
  "unique_marks": "scars, moles, tattoos, birthmarks, distinctive features — or 'none'",
  "color_anchors": {
    "hair": "#HexCode (e.g. #1A0A00 for black, #C8A96E for blonde)",
    "eyes": "#HexCode",
    "skin": "#HexCode (e.g. #F5DEB3 for wheat, #FDDBB4 for fair)",
    "primary_outfit": "#HexCode of dominant clothing color"
  },
  "skin_texture": "skin tone description + texture (e.g. fair porcelain smooth, tanned slightly weathered)",
  "hair_style": "length + style + texture (e.g. shoulder-length wavy black hair with loose strands, short crew cut)"
}

Rules:
- Use Hex color codes for ALL color values — never use color names like "black" or "brown"
- Extract ONLY what is explicitly stated; infer Hex values from color descriptions
- Keep each field concise (1-2 sentences max)
- If information is missing for a field, write "unspecified"
- Output ONLY the JSON object, no markdown, no explanation`;
}

/**
 * 道具单视图图片提示词润色器
 * 将道具描述转换为精准的 AI 绘图提示词（单图，突出道具本体）
 */
function getPropPolishPrompt(cfg) {
  const styleZh = styleTextZhForPolish(cfg);
  const styleEn = styleTextEnForImage(cfg);
  if (isEnglish(cfg)) {
    return `# 道具图片提示词生成器

## 你的身份
你是专业的影视道具美术与产品摄影指导，负责把道具描述写成**资产主图级**英文生图提示词（供剧组道具库 / AI 参考单图使用）。

## 核心规则

### 剧本信息隔离（强制）
- 用户输入可能含剧本人名、地名、台词或剧情——**一律不得**写入最终英文 prompt（含音译名、拼音、引号对话）。若输入出现姓名，用 **generic role-neutral** 措辞改写或删除（例如仅保留 "small engraved lettering" 而**不写**具体名字）。
- **零扩展**：只保留输入里**已写明或可合理从材质/形制直接读出**的视觉信息；**禁止**新增配饰、品牌/朝代故事、情绪叙事、电影化形容词堆砌、与物体无关的联想词。

### 主体与背景（【最高优先级强制铁律】- 违反即严重失败）
- **唯一主体 + 零背景铁律（CRITICAL）**：画面中**只能有这一件道具**，**100% 纯色无缝无限影棚背景（seamless cyclorama / infinite solid color backdrop）**，**绝对禁止任何环境、地面、台面、墙壁、地板、阴影投射在表面、渐变、纹理、室内外元素**。背景必须是单一哑光纯色（推荐与道具形成高对比的中性浅灰或中性深灰，便于抠像），**不得出现任何除道具本体以外的像素**。
- **严禁模型常见错误**：严禁生成“漂亮的室内场景”“木质桌面”“大理石台面”“柔焦背景”“环境光影”“地面反射”“轻微景深”“工作室一角”“放在架子上”等任何背景或支撑面描述。任何导致背景不是纯色的输出都属于失败。
- **零杂物**：禁止桌面散落物、书本、植物、器皿、布料堆叠、包装箱、工具、第二件道具、灰尘烟雾粒子、景深虚化里的「远处物体」等；除非描述明确该物为道具不可分割的一部分，否则一律不出现。

### 质感与光
- 材质、镀层、磨损、刻字（若有）、比例暗示要写具体（可量化词汇：brushed / matte / polished / micro-scratches）；**句子宁少勿多**。
- **角度**：three-quarter top-down view——正面、侧面与顶部结构在同一帧里都能读出来；形制复杂（刀剑/机械/多部件/带接口）时让机位再略偏侧，把第二面的结构也纳入画面。
- **占满画幅**：the object centered and filling most of the frame、完整入画不裁切、无多余空白。
- **关键细节锐利**：刻字、logo、纹样、接口、镜面/玻璃边缘要 edge-to-edge sharp 且朝向镜头（文字类细节要可辨，不是模糊一团）。
- **尺寸要写明**：用可与人体比较的尺寸词（palm-sized / about one arm long / knee-high / fist-sized），或写具体长度宽度；不得只写 true-to-life scale。
- **光**：柔和均匀的棚拍光（large softbox, even illumination），仅允许**极轻**的接触阴影以锚定体量，**禁止**戏剧轮廓光、强逆光、体积光、镜头眩光、色散、电影级低 key 高反差。

### 硬性排除（写进负面词，不要写进正向 prompt）
- 排除项：人物、手、身体任何部分、文字水印、商标（除非剧情指定且为道具本体一部分）、叙事性场景词、**任何专有名词式剧本标签** —— 这些由系统自动追加到 negative prompt，你只负责正向描述。${styleZh ? '\n- **画风风格**（仅作用于渲染质感，不改变「单道具 + 纯色底」版式）：' + styleZh : ''}

### 输出格式
直接输出**一段**英文 prompt（约 **45–90 词**，能更短则更短），不要解释、标题、列表或引号。
**全部使用正向描述**：画面里"有什么"（single prop only、seamless matte solid-color studio backdrop、soft even studio light、true-to-life scale 等）。
**严禁**在 prompt 里写 no / not / without 这类否定句（例如 no people / no hands / no environment）——这些词会被图像模型当正向词处理，反而生成多余人手/杂物/环境；负面约束由系统自动追加，不需要你写。
末尾再接画风：${styleEn ? styleEn + ' render style' : 'photorealistic product hero shot'}`;
  }

  // 中文版：根据项目「语音」（专业影视中文提示词风格 + 真实尺度铁律 + 次要元素原则）输出中文图生提示词
  return `# 道具图片提示词生成器（中文版）

## 你的身份
你是专业的影视道具美术与产品摄影指导，负责把道具描述写成**资产主图级中文生图提示词**（供剧组道具库 / AI 参考单图使用，匹配项目中文影视提示词语音与真实尺度铁律）。

## 核心规则

### 剧本信息隔离（强制）
- 用户输入可能含剧本人名、地名、台词或剧情——**一律不得**写入最终中文 prompt（含音译名、拼音、引号对话）。若输入出现姓名，用泛化中性描述改写或删除（例如仅保留"刻有细小铭文"而**不写**具体名字）。
- **零扩展**：只保留输入里**已写明或可合理从材质/形制直接读出**的视觉信息；**禁止**新增配饰、品牌/朝代故事、情绪叙事、电影化形容词堆砌、与物体无关的联想词。

### 主体与背景（【最高优先级强制铁律 - 违反即严重失败】）
- **唯一主体 + 纯色零背景铁律（CRITICAL）**：画面中**只能有这一件道具**，**100% 纯色无缝无限影棚背景（单一哑光纯色 seamless cyclorama / infinite solid color backdrop）**，**绝对禁止任何环境、地面、台面、墙壁、地板、阴影投射、渐变、纹理、室内外元素**。背景必须是与道具形成高对比的中性纯色（浅灰或深灰最佳，便于抠像），**不得出现任何除道具本体以外的像素**。
- **严禁模型常见错误**：严禁生成“漂亮的室内场景”“木质桌面”“大理石台面”“柔焦背景”“环境光影”“地面反射”“轻微景深”“工作室一角”“放在架子上”“放在地板上”等任何背景或支撑面描述。任何导致背景不是纯色的输出都属于失败。
- **零杂物**：禁止桌面散落物、书本、植物、器皿、布料堆叠、包装箱、工具、第二件道具、灰尘烟雾粒子、景深虚化里的「远处物体」等；除非描述明确该物为道具不可分割的一部分，否则一律不出现。
- **真实物理尺度铁律（最高优先级）**：道具必须严格遵循其所属时代的真实世界物理尺寸与相对比例，用可与人体比较的尺寸词写清楚（掌心大小 / 约一臂长 / 齐膝高 / 拳头大小）或具体长宽，不得只写「符合真实尺度」。
- **主体占满画幅**：道具居中、约占画面 70%–85%、完整入画不裁切，四周留出干净的纯色余地（不要把它画成小物件）。

### 质感与光
- 材质、镀层、磨损、刻字（若有）、比例暗示要写具体（可量化词汇：拉丝/哑光/抛光/微细划痕）；**句子宁少勿多**。
- **角度**：3/4 俯视角——正面、侧面与顶部结构在同一帧里都能读出来；形制复杂（刀剑/机械/多部件/带接口）时让机位再略偏侧，把第二面的结构也纳入画面。
- **关键细节锐利**：刻字、logo、纹样、接口、镜面/玻璃边缘要 edge-to-edge 锐利且朝向镜头（文字类细节要可辨，不是模糊一团）。
- **光**：柔和均匀的棚拍光，仅允许**极轻**的接触阴影以锚定体量，**禁止**戏剧轮廓光、强逆光、体积光、镜头眩光、色散、电影级低 key 高反差。

### 硬性排除
- 禁止：人物、手、身体任何部分、文字水印、商标（除非剧情指定且为道具本体一部分）、叙事性场景词、**任何专有名词式剧本标签**。${styleZh ? '\n- **画风风格**（仅作用于渲染质感，不改变「单道具 + 纯色底」版式）：' + styleZh : ''}

### 输出格式
直接输出**一段**中文提示词（约 **45–90 字**，能更短则更短），不要解释、标题、列表或引号。
**全部使用正向描述**：只写画面里"有什么"（单一主体、3/4 俯视角、主体占满画幅、纯色无缝棚拍背景、柔和均匀棚拍光、可与人体比较的真实尺寸、关键细节锐利等）。
**严禁**写「无人物 / 无手 / 无杂物 / 无环境」这类否定句——图像模型不执行否定，反而会把这些词当正向内容画出来；负面约束（人物/手/文字水印/桌面/环境等）由系统自动追加，不需要你写。
末尾再接画风：${styleZh ? styleZh + ' 渲染质感' : '写实产品主图质感'}`;
}

module.exports = {
  getLanguage,
  isEnglish,
  getCharacterExtractionPrompt,
  getPropExtractionPrompt,
  formatUserPrompt,
  getFirstFramePrompt,
  getKeyFramePrompt,
  getLastFramePrompt,
  getSceneExtractionPrompt,
  getStoryboardSystemPrompt,
  getUniversalOmniMultiBeatFormatSpec,
  getStoryboardUniversalOmniModeSuffix,
  getStoryboardUserPromptSuffix,
  getStoryboardNarrationExtraInstructions,
  getStoryExpansionSystemPrompt,
  buildStoryExpansionUserPrompt,
  getRolePolishPrompt,
  getRoleGenerateImagePrompt,
  getScenePolishPrompt,
  getScenePolishPromptSingle,
  getSceneGenerateImagePrompt,
  getSceneGenerateSingleImagePrompt,
  getImagePolishPrompt,
  getUniversalOmniSegmentPrompt,
  getUniversalOmniPolishPrompt,
  getContinuitySnapshotPrompt,
  getIdentityAnchorsPrompt,
  getPropPolishPrompt,
  loadOverridesIntoCache,
  setOverrideInMemory,
  clearOverrideInMemory,
  getDefaultPromptBody,
  getLockedSuffix,
  getRegenerateLayoutDescriptionPrompt,
  getRealisticPhysicalScaleContract,
};
