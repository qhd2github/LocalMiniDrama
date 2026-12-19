// 与 Go StoryboardService.GenerateStoryboard + processStoryboardGeneration 对齐
const taskService = require('./taskService');
const aiClient = require('./aiClient');
const promptI18n = require('./promptI18n');
const { syncStoryboardCharacters } = require('./imageService');
const safeJson = require('../utils/safeJson');
const { safeParseAIJSON, extractJsonCandidate, repairTruncatedJsonArray, extractFirstArray } = safeJson;
const loadConfig = require('../config').loadConfig;
const angleService = require('./angleService');

/**
 * 分镜专用 generateText 包装：
 * 1. 默认携带 max_tokens:16384，让模型输出更长，减少截断续写次数。
 * 2. 若 API 因 max_tokens 超上限报参数错误，由 aiClient 统一降级重试
 *    （有上限值则按上限重试，否则去掉 max_tokens），此处的包装不再需要自己处理。
 * 3. 所有尝试均记录日志。
 */
const DEFAULT_STORYBOARD_MAX_TOKENS = 16384;

/** 统一镜号（AI 可能返回字符串 "1"，须与 Set 去重键一致） */
function normalizeStoryboardShotNumber(rawOrSb) {
  const raw =
    rawOrSb != null && typeof rawOrSb === 'object'
      ? rawOrSb.shot_number ?? rawOrSb.storyboard_number
      : rawOrSb;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 同集相同 storyboard_number 多行时保留 id 最大的一条（通常为最新入库） */
function dedupeStoryboardRowsByNumber(rows) {
  const byNum = new Map();
  const extras = [];
  for (const r of rows || []) {
    const num = normalizeStoryboardShotNumber(r.storyboard_number ?? r);
    if (num > 0) {
      const prev = byNum.get(num);
      if (!prev || Number(r.id) > Number(prev.id)) byNum.set(num, r);
    } else {
      extras.push(r);
    }
  }
  return [...byNum.values(), ...extras].sort(
    (a, b) =>
      normalizeStoryboardShotNumber(a.storyboard_number) - normalizeStoryboardShotNumber(b.storyboard_number) ||
      Number(a.id) - Number(b.id)
  );
}

async function generateTextForStoryboard(db, log, userPrompt, systemPrompt, options = {}) {
  const { model, streamCallback, temperature = 0.7 } = options;

  // max_tokens 超厂商上限时的降级重试由 aiClient.generateText 内部统一处理
  log.info('Storyboard generateText', { model: model || '(default)', max_tokens: DEFAULT_STORYBOARD_MAX_TOKENS });
  return aiClient.generateText(db, log, 'text', userPrompt, systemPrompt, {
    scene_key: 'storyboard_extraction',
    model: model || undefined,
    temperature,
    max_tokens: DEFAULT_STORYBOARD_MAX_TOKENS,
    streamCallback,
  });
}

function rowToScene(r) {
  if (!r) return null;
  return {
    id: r.id,
    drama_id: r.drama_id,
    location: r.location,
    time: r.time,
    prompt: r.prompt,
    storyboard_count: r.storyboard_count ?? 1,
    image_url: r.image_url,
    local_path: r.local_path,
    status: r.status || 'pending',
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** 规范为数字秒：前端左侧用 {{ shot.duration }}s，右侧用 Math.round(duration)；避免 "5s" 导致 5ss，或非数字导致 NaN */
function normalizeDuration(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  const s = String(v).trim().replace(/s$/i, '');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

const _SB_PROMPT_LOG_CHUNK = 14000;

/**
 * 调试：完整打印分镜 system / user 提示词（可能很长，按块写入日志）。
 * 启动后端前设置环境变量：DEBUG_STORYBOARD_PROMPTS=1
 */
function logDebugStoryboardPrompts(log, tag, userPrompt, systemPrompt) {
  const on = String(process.env.DEBUG_STORYBOARD_PROMPTS || '').trim();
  if (on !== '1' && on.toLowerCase() !== 'true') return;
  const sp = systemPrompt != null ? String(systemPrompt) : '';
  const up = userPrompt != null ? String(userPrompt) : '';
  log.info(`[StoryboardPrompt:${tag}] system_prompt_bytes=${sp.length} user_prompt_bytes=${up.length}`);
  for (let i = 0; i < sp.length; i += _SB_PROMPT_LOG_CHUNK) {
    log.info(`[StoryboardPrompt:${tag}] system_part_${Math.floor(i / _SB_PROMPT_LOG_CHUNK) + 1}\n${sp.slice(i, i + _SB_PROMPT_LOG_CHUNK)}`);
  }
  for (let i = 0; i < up.length; i += _SB_PROMPT_LOG_CHUNK) {
    log.info(`[StoryboardPrompt:${tag}] user_part_${Math.floor(i / _SB_PROMPT_LOG_CHUNK) + 1}\n${up.slice(i, i + _SB_PROMPT_LOG_CHUNK)}`);
  }
}

/** 将 lighting_style 枚举转为中文布光提示（兜底用） */
function lightingStyleHintZh(code) {
  const m = {
    natural: '自然窗光或环境散射光',
    front: '正面柔光面部受光均匀',
    side: '侧光约45°勾勒轮廓',
    backlit: '逆光轮廓光发丝边缘发亮',
    top: '顶光压暗眼窝',
    under: '底光或脚光非常规氛围',
    soft: '软光低反差过渡柔和',
    dramatic: '戏剧高反差主辅分明',
    golden_hour: '金色时刻暖斜阳',
    blue_hour: '蓝调时刻冷环境光',
    night: '夜景人工点光源',
    neon: '霓虹混合色温',
  };
  return m[String(code || '').trim()] || '主光方向明确侧光或窗光';
}

/** 按时长与已有运镜字段拼灵境式「运镜链」（至少两步，强调摄影机在动） */
function buildCameraMotionChain(movement, shotType, durationSec) {
  const dur = Math.max(1, Number(durationSec) || 5);
  const mv = String(movement || '').trim();
  const st = String(shotType || '').trim();
  const parts = [];
  if (dur >= 12) {
    parts.push('定镜约1秒建立空间');
    if (/跟|追随|尾随/.test(mv)) parts.push('侧后方跟拍主体位移');
    else if (/摇/.test(mv)) parts.push(`${mv || '轻摇'}拓展画幅信息`);
    else parts.push('缓推轨贴近动作核心');
    parts.push('横移从前景遮挡或门框一侧滑出拓宽视野带出纵深与环境细节');
  } else if (dur >= 8) {
    parts.push('定镜');
    parts.push(mv && !/^固定|^定镜/.test(mv) ? mv : '缓推轨由远及近');
    parts.push('微横移或轻摇让背景纵深与环境细节可读');
  } else if (dur >= 5) {
    parts.push('定镜起幅');
    parts.push(mv || '缓推轨或短跟拍强化动线');
  } else {
    parts.push(mv || '短跟拍或微推');
  }
  if ((st.includes('远') || st.includes('全景')) && !parts.some((p) => /推|移|跟|摇/.test(p))) {
    parts.push('缓推轨向事件中心');
  }
  const chain = [...new Set(parts)].filter(Boolean).join('，');
  return chain || '定镜，缓推轨';
}

/** 全能分镜：模型未返回 universal_segment_text 时的灵境式高密度单行（视频时间轴 + 运镜链） */
function buildFallbackUniversalSeedanceLine(sb, d, styleHint) {
  const act = (d.action || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const res = (d.result || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const emo = (d.emotion || sb.emotion || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  const atm = (sb.atmosphere || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const shotBits = [d.shotType, d.angle].filter(Boolean).join('，').trim();
  const loc = [sb.location, sb.time].filter(Boolean).join('，').trim() || '叙事空间';
  const dur = Math.max(1, Number(d.durationSec) || normalizeDuration(sb.duration) || 5);
  const lightZh = lightingStyleHintZh(d.lightingStyle);
  const dof = d.depthOfField === 'extreme_shallow' ? '浅景深前景虚化明显' : d.depthOfField === 'shallow' ? '浅景深背景柔化' : d.depthOfField === 'deep' ? '深焦前后景均清晰' : d.depthOfField === 'medium' ? '景深适中' : '景深随景别可感';
  const shotNum = Math.max(1, Number(d.shotNumber) || 1);
  const link = shotNum <= 1 ? '开篇情绪奠基' : '延续上一镜动势与视线';
  const motionCore =
    act ||
    '在镜内时长里完成一段可感知的动作阶段变化，含走位或身体重心的转移，避免单姿势摆拍';
  const emoParen = emo ? `（${emo}）` : '（专注投入）';
  const fg = atm ? `${atm.slice(0, 42)}与主体相关的虚化层次` : '与动作相关的近景细节或桌面器物';
  const mg = act ? '主体动作与表情核心区' : '主体占据画面叙事中心';
  const bg = loc ? `${loc}的环境延展与氛围层次` : '环境纵深与空间气氛';
  const lightBlock = `[${lightZh}；结合${loc}，建议色温具象化如4500K-5600K区间择一；明暗比约2:1至3:1；${dof}]`;
  const camChain = buildCameraMotionChain(d.movement, d.shotType, dur);
  const narrDyn = `约${dur}秒内——在${loc}，@人物1${act ? `先后：${act}` : '持续推进戏内动作'}，${res ? `阶段收束为：${res}` : '动作与视线随时间有阶段推进'}；镜头以「${camChain}」配合人物动线，读出空间纵深与时间流逝`;
  const lensBlock = `运镜链：${camChain}；景别机位：${shotBits || '中景，平视'}，三分法或对角线择一（结尾动势：[${res || '视线或身体动线指向下一个节拍，动势渐收可衔接下镜'}]）`;
  const sfx = `环境层-[与${loc}一致的环境声底与远处细节] 动作层-[与动作同步的物理接触声] 情绪层-[无旋律仅以空间混响与材质细微声烘托情绪张力]`;
  const styleTail = (styleHint && String(styleHint).trim()) || '电影感叙事光色';
  const dia = (d.dialogue || '').trim().replace(/"/g, "'");
  let line = `主体：@人物1${emoParen}[朝向：依轴线面向戏中对象或画左/画右择一并保持统一] 正在 ${motionCore}（与上镜衔接：${link}） 叙事动态：${narrDyn} 空间：前景-[${fg}] 中景-[${mg}] 背景-[${bg}] 光影：${lightBlock} 镜头：${lensBlock}`;
  if (dia) line += ` 台词：第1秒 @人物1："${dia.slice(0, 120)}"`;
  line += ` 音效：${sfx} ${styleTail} [禁BGM][禁字幕]`;
  return line.replace(/\r?\n/g, ' ');
}

function getStoryboardsForEpisode(db, episodeId) {
  const rows = dedupeStoryboardRowsByNumber(
    db.prepare(
      'SELECT * FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC, id ASC'
    ).all(episodeId)
  );
  return rows.map((r) => {
    let background = null;
    if (r.scene_id != null) {
      const sceneRow = db.prepare('SELECT * FROM scenes WHERE id = ? AND deleted_at IS NULL').get(r.scene_id);
      if (sceneRow) background = rowToScene(sceneRow);
    }
    return {
      id: r.id,
      episode_id: r.episode_id,
      scene_id: r.scene_id,
      storyboard_number: r.storyboard_number,
      title: r.title,
      description: r.description,
      location: r.location,
      time: r.time,
      duration: normalizeDuration(r.duration),
      dialogue: r.dialogue,
      narration: r.narration ?? null,
      action: r.action,
      result: r.result,
      atmosphere: r.atmosphere,
      emotion: r.emotion ?? null,
      emotion_intensity: r.emotion_intensity ?? null,
      layout_description: r.layout_description ?? null,
      image_prompt: r.image_prompt,
      video_prompt: r.video_prompt,
      shot_type: r.shot_type,
      angle: r.angle,
      angle_h: r.angle_h ?? null,
      angle_v: r.angle_v ?? null,
      angle_s: r.angle_s ?? null,
      movement: r.movement,
      segment_index: r.segment_index ?? 0,
      segment_title: r.segment_title ?? null,
      episode_scene_id: r.episode_scene_id != null ? Number(r.episode_scene_id) : null,
      shot_group_index: r.shot_group_index != null ? Number(r.shot_group_index) : null,
      shot_group_title: r.shot_group_title ?? null,
      creation_mode: r.creation_mode === 'universal' ? 'universal' : 'classic',
      link_tail_prev: Number(r.link_tail_prev) === 1 ? 1 : 0,
      allow_multi_beat: Number(r.allow_multi_beat) === 1 ? 1 : 0,
      universal_segment_text: r.universal_segment_text ?? null,
      characters: (() => {
        if (!r.characters) return [];
        if (typeof r.characters !== 'string') return Array.isArray(r.characters) ? r.characters : [];
        try { return JSON.parse(r.characters); } catch (_) { return []; }
      })(),
      composed_image: r.composed_image,
      video_url: r.video_url,
      audio_local_path: r.audio_local_path ?? null,
      narration_audio_local_path: r.narration_audio_local_path ?? null,
      status: r.status || 'pending',
      created_at: r.created_at,
      updated_at: r.updated_at,
      background,
    };
  });
}

function extractInitialPose(action) {
  if (!action || typeof action !== 'string') return '';
  const processWords = [
    '然后', '接着', '接下来', '随后', '紧接着',
    '向下', '向上', '向前', '向后', '向左', '向右',
    '开始', '继续', '逐渐', '慢慢', '快速', '突然', '猛然',
  ];
  let result = action;
  for (const word of processWords) {
    const idx = result.indexOf(word);
    if (idx > 0) {
      result = result.slice(0, idx);
      break;
    }
  }
  return result.replace(/[，。,.]\s*$/, '').trim();
}

/**
 * 图片提示词只能写「静止画面里能看到的事实」：
 * 分镜 action 里常带运镜/时间流动（建立镜头：镜头从…下降，掠过…），这些东西进图片提示词会误导出图。
 */
function stripMotionFromAction(action) {
  let t = String(action || '').trim();
  if (!t) return '';
  // 去掉「建立镜头：」「跟拍：」这类前缀标签
  t = t.replace(/^[^：:]{0,8}(镜头|机位)\s*[:：]\s*/, '');
  // 「镜头…」整句通常是运镜，直接丢弃这一段
  t = t.replace(/镜头[^。；;]*[。；;]?/g, '');
  // 运镜/时间流动词
  t = t
    .replace(/(缓缓|慢慢|逐渐|随即|接着|然后|随后|顺势|继续)/g, '')
    .replace(/(推近|推进|推镜|拉远|拉开|横摇|摇镜|横移|平移|跟拍|跟随|环绕|升降|升镜|降镜|下摇|上摇|仰拍|俯拍|甩镜|变焦|切镜|硬切|淡入|淡出|升起|下降|下压|掠过|扫过|滑过)/g, '')
    .replace(/[，,、]{2,}/g, '，')
    .replace(/^[，,、。；;\s]+/, '')
    .trim();
  return t;
}

function generateImagePrompt(sb, style) {
  const parts = [];
  // 场景位置与时间
  if (sb.location) {
    let locationDesc = sb.location;
    if (sb.time) locationDesc += '，' + sb.time;
    parts.push(locationDesc);
  }
  // 镜头视角：优先结构化三元组（中文标签），降级到旧文本
  if (sb.angle_h && sb.angle_v && sb.angle_s) {
    parts.push(angleService.toChineseLabel(sb.angle_h, sb.angle_v, sb.angle_s));
  } else if (sb.angle || sb.shot_type) {
    const { h, v, s } = angleService.parseFromLegacyText(sb.angle || '', sb.shot_type || '');
    parts.push(angleService.toChineseLabel(h, v, s));
  }
  // 画面动作（只取静止画面能看到的起始状态，剥掉运镜与时间流动）
  if (sb.action) {
    const initialPose = stripMotionFromAction(extractInitialPose(sb.action));
    if (initialPose) parts.push(initialPose);
  }
  // 情绪
  if (sb.emotion) parts.push(sb.emotion);
  // 风格（英文 prompt token，保持英文以兼容图片 AI）
  const styleText = style && String(style).trim();
  if (styleText) parts.push(styleText);
  parts.push('首帧静止画面');
  return parts.join('，');
}

function generateVideoPrompt(sb, style, videoRatio) {
  const parts = [];
  // 场景与标题
  if (sb.scene_description) {
    parts.push('场景：' + sb.scene_description);
  } else if (sb.location) {
    const scene = sb.time ? sb.location + '，' + sb.time : sb.location;
    parts.push('场景：' + scene);
  }
  if (sb.title) parts.push('镜头标题：' + sb.title);
  // 视频提示词不写人物外貌/衣着：人物已由参考图锁定，文字描述会跟参考图打架（换人/换装）
  // 动作与对白（核心叙事）
  if (sb.action) parts.push('动作：' + sb.action);
  if (sb.dialogue) parts.push('对话：' + sb.dialogue);
  if (sb.narration) parts.push('解说旁白：' + sb.narration);
  if (sb.result) parts.push('结果：' + sb.result);
  // 镜头与运镜
  const shotType = sb.shot_type || sb.camera_shot_type;
  if (shotType) parts.push('景别：' + shotType);
  // 结构化视角：中文标签 + 英文描述（兼顾中英文视频模型）
  if (sb.angle_h && sb.angle_v && sb.angle_s) {
    const chLabel = angleService.toChineseLabel(sb.angle_h, sb.angle_v, sb.angle_s);
    const angleFragment = angleService.toPromptFragment(sb.angle_h, sb.angle_v, sb.angle_s);
    parts.push(`镜头角度：${chLabel}（${angleFragment}）`);
  } else {
    const angle = sb.angle ?? sb.camera_angle;
    if (angle) parts.push('镜头角度：' + angle);
  }
  const movement = sb.movement ?? sb.camera_movement;
  if (movement) parts.push('运镜：' + movement);
  // 氛围与情绪
  if (sb.atmosphere) parts.push('氛围：' + sb.atmosphere);
  if (sb.emotion) parts.push('情绪：' + sb.emotion);
  if (sb.emotion_intensity != null && sb.emotion_intensity !== '') {
    parts.push('情绪强度：' + String(sb.emotion_intensity));
  }
  // 声音
  if (sb.bgm_prompt) parts.push('配乐：' + sb.bgm_prompt);
  if (sb.sound_effect) parts.push('音效：' + sb.sound_effect);
  // 时长
  const durationSec = normalizeDuration(sb.duration) || 5;
  parts.push('时长：' + durationSec + '秒');
  // 风格（英文 token 保持英文以兼容视频 AI）与画面比例
  if (style) parts.push('风格：' + style);
  if (videoRatio) parts.push('=VideoRatio: ' + videoRatio);
  return parts.length ? parts.join('。') : '视频场景';
}

/**
 * 从 AI 分镜的 characters 字段提取角色造型文本（#38）。
 * @param {Array} sbCharacters AI 返回的角色列表，元素为 {id,name} / id / name
 * @param {Object<string,string>} [appearanceMap] id 或 `name:姓名` → 「姓名」造型 的映射
 * @returns {string} 每行一个角色的造型文本；无可用信息时返回空串
 */
function buildCharacterAppearancesFromAiCharacters(sbCharacters, appearanceMap) {
  if (!appearanceMap || !Array.isArray(sbCharacters) || sbCharacters.length === 0) return '';
  const lines = [];
  const seen = new Set();
  for (const item of sbCharacters) {
    let line = null;
    if (item != null && typeof item === 'object') {
      line = (item.id != null ? appearanceMap[String(item.id)] : null)
        || (item.name ? appearanceMap['name:' + String(item.name).trim()] : null);
    } else if (item != null) {
      const key = String(item).trim();
      line = appearanceMap[key] || appearanceMap['name:' + key];
    }
    if (line && !seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines.join('\n');
}

/**
 * 本剧角色造型映射（#38）：id / `name:姓名` → 「姓名」造型。
 * AI 分镜只带角色 id 与姓名，须在入库前把外貌补进视频提示词，
 * 否则视频模型无从获知人物形象，每次生成结果随机。
 */
function buildDramaCharacterAppearanceMap(characters) {
  const map = {};
  for (const c of characters || []) {
    const appearance = String(c.appearance || '').trim();
    if (!appearance) continue;
    const line = c.name ? `「${c.name}」${appearance}` : appearance;
    map[String(c.id)] = line;
    if (c.name) map['name:' + String(c.name).trim()] = line;
  }
  return map;
}

/**
 * 从 AI 输出的单个分镜对象计算入库字段（INSERT/UPDATE 共用）。
 * 会就地写入 sb.location / sb.time（由 scene_description 拆分）。
 */
function deriveStoryboardFieldsFromAi(sb, style, videoRatio, opts = {}) {
  const universalOmni = !!opts.universalOmni;
  const angleValFn = (x) => x.angle ?? x.camera_angle ?? null;
  const shotNumber = normalizeStoryboardShotNumber(sb);
  const title = sb.title ?? '';
  const shotType = sb.shot_type ?? '';
  const movement = sb.movement ?? sb.camera_movement ?? '';
  const angle = angleValFn(sb);
  const action = sb.action ?? '';
  const dialogue = sb.dialogue ?? '';
  const narration = sb.narration ?? '';
  const result = sb.result ?? '';
  const emotion = sb.emotion ?? '';
  const emotionIntensityRaw = sb.emotion_intensity;
  const emotionIntensity =
    emotionIntensityRaw != null && emotionIntensityRaw !== '' && Number.isFinite(Number(emotionIntensityRaw))
      ? Number(emotionIntensityRaw)
      : null;
  const layoutDescription = sb.layout_description != null ? String(sb.layout_description).trim() : '';
  const segmentIndex = sb.segment_index != null ? Number(sb.segment_index) : 0;
  const segmentTitle = sb.segment_title ?? null;
  const lightingStyle = sb.lighting_style ?? null;
  const depthOfField = sb.depth_of_field ?? null;
  let durationSec = normalizeDuration(sb.duration) || 5;
  // 时长由内容决定（不再按项目「每段秒数」强行撑高）；H3 官方支持 4–15 秒，超出向下夹取
  durationSec = Math.min(15, Math.max(4, Math.round(durationSec)));
  sb.duration = durationSec;
  if (!sb.location && sb.scene_description) {
    const sceneDesc = String(sb.scene_description).trim();
    const sepIdx = sceneDesc.search(/[，,、]/);
    if (sepIdx > 0) {
      sb.location = sceneDesc.slice(0, sepIdx).trim();
      if (!sb.time) sb.time = sceneDesc.slice(sepIdx + 1).trim();
    } else {
      sb.location = sceneDesc;
    }
  }
  const { h: angleH, v: angleV, s: angleS } = (angle || shotType)
    ? angleService.parseFromLegacyText(angle || '', shotType || '')
    : { h: null, v: null, s: null };
  const description = `【镜头类型】${shotType}
【运镜】${movement}
【动作】${action}
【对话】${dialogue}
【解说】${narration}
【结果】${result}
【情绪】${emotion}`;
  const sbWithAngles = { ...sb, angle_h: angleH, angle_v: angleV, angle_s: angleS };
  const imagePrompt = generateImagePrompt(sbWithAngles, style);
  // 视频提示词不带人物外貌/衣着（交给参考图），避免与参考图冲突
  const videoPrompt = generateVideoPrompt(sbWithAngles, style, videoRatio);
  const sceneId = sb.scene_id != null ? Number(sb.scene_id) : null;
  const charactersJson = Array.isArray(sb.characters) ? JSON.stringify(sb.characters) : (sb.characters ? JSON.stringify([].concat(sb.characters)) : '[]');
  const propIds = Array.isArray(sb.props) ? sb.props.map(Number).filter(Number.isFinite) : [];
  let universalSegmentText = '';
  if (sb.universal_segment_text != null && String(sb.universal_segment_text).trim()) {
    // 多子分镜段落格式依赖换行（H3 转换按行解析「分镜k： T秒:」/「音效：」/「配乐：」）。
    // 以前这里把换行压成空格，会让 H3 解析退化成一个镜头都识别不到，整段描述丢失。
    universalSegmentText = require('./universalOmniMultiBeatFormat').normalizeUniversalSegmentTextNewlines(
      sb.universal_segment_text
    );
  }
  if (universalOmni && !universalSegmentText) {
    // 兜底也必须遵守现行多子分镜段落格式（旧的 SoulLens 单行 @人物N 已废弃，H3 无法解析）
    universalSegmentText = require('./universalOmniMultiBeatFormat').buildFallbackUniversalMultiBeatText(
      sb,
      {
        durationSec,
        action,
        dialogue,
        result,
      },
      style
    );
  }
  const creationMode = universalOmni ? 'universal' : 'classic';
  if (!universalOmni) universalSegmentText = null;
  return {
    shotNumber,
    title,
    shotType,
    movement,
    angle,
    action,
    dialogue,
    narration,
    result,
    emotion,
    emotionIntensity,
    layoutDescription,
    segmentIndex,
    segmentTitle,
    lightingStyle,
    depthOfField,
    description,
    imagePrompt,
    videoPrompt,
    sceneId,
    charactersJson,
    angleH,
    angleV,
    angleS,
    propIds,
    creationMode,
    universalSegmentText,
  };
}

/** 用最终解析的分镜对象覆盖已存在的行（修正流式增量先入库时缺 narration 等字段的问题） */
function updateStoryboardRowFromDerived(db, existingId, episodeIdNum, d, sb, now) {
  db.prepare(
    `UPDATE storyboards SET
      scene_id = ?, title = ?, description = ?, location = ?, time = ?, duration = ?,
      dialogue = ?, narration = ?, action = ?, result = ?, atmosphere = ?, emotion = ?, emotion_intensity = ?, layout_description = ?,
      image_prompt = ?, video_prompt = ?, characters = ?,
      shot_type = ?, angle = ?, angle_h = ?, angle_v = ?, angle_s = ?, movement = ?,
      lighting_style = ?, depth_of_field = ?, segment_index = ?, segment_title = ?,
      creation_mode = ?, universal_segment_text = ?,
      updated_at = ?
     WHERE id = ? AND episode_id = ? AND deleted_at IS NULL`
  ).run(
    d.sceneId,
    d.title || null,
    d.description,
    sb.location ?? null,
    sb.time ?? null,
    sb.duration ?? 5,
    d.dialogue || null,
    d.narration || null,
    d.action || null,
    d.result || null,
    sb.atmosphere ?? null,
    d.emotion || null,
    d.emotionIntensity,
    d.layoutDescription || null,
    d.imagePrompt,
    d.videoPrompt,
    d.charactersJson,
    d.shotType || null,
    d.angle,
    d.angleH,
    d.angleV,
    d.angleS,
    d.movement || null,
    d.lightingStyle,
    d.depthOfField,
    d.segmentIndex,
    d.segmentTitle,
    d.creationMode || 'classic',
    d.universalSegmentText != null ? d.universalSegmentText : null,
    now,
    existingId,
    episodeIdNum
  );
  try {
    db.prepare('DELETE FROM storyboard_props WHERE storyboard_id = ?').run(existingId);
    if (d.propIds.length > 0) {
      const insProp = db.prepare('INSERT OR IGNORE INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)');
      for (const pid of d.propIds) insProp.run(existingId, pid);
    }
  } catch (_) {}
}

/**
 * 将单个分镜对象插入 DB，供增量流式保存使用。
 * 返回插入后的 id，出错则返回 null（不抛异常）。
 */
function insertOneStoryboard(db, episodeIdNum, sb, style, videoRatio, now, deriveOpts = {}) {
  const d = deriveStoryboardFieldsFromAi(sb, style, videoRatio, deriveOpts);
  const shotNumber = d.shotNumber;
  try {
    db.prepare(
      `INSERT INTO storyboards (episode_id, scene_id, storyboard_number, title, description, location, time, duration, dialogue, narration, action, result, atmosphere, emotion, emotion_intensity, layout_description, image_prompt, video_prompt, characters, shot_type, angle, angle_h, angle_v, angle_s, movement, lighting_style, depth_of_field, segment_index, segment_title, creation_mode, universal_segment_text, link_tail_prev, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).run(
      episodeIdNum, d.sceneId, shotNumber, d.title || null, d.description,
      sb.location ?? null, sb.time ?? null, sb.duration ?? 5,
      d.dialogue || null, d.narration || null, d.action || null, d.result || null, sb.atmosphere ?? null,
      d.emotion || null, d.emotionIntensity, d.layoutDescription || null,
      d.imagePrompt, d.videoPrompt, d.charactersJson,
      d.shotType || null, d.angle, d.angleH, d.angleV, d.angleS,
      d.movement || null, d.lightingStyle, d.depthOfField, d.segmentIndex, d.segmentTitle,
      d.creationMode || 'classic',
      d.universalSegmentText != null ? d.universalSegmentText : null,
      1,
      now, now
    );
    const newId = db.prepare('SELECT last_insert_rowid() as id').get().id;
    if (d.propIds.length > 0) {
      try {
        const insProp = db.prepare('INSERT OR IGNORE INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)');
        for (const pid of d.propIds) insProp.run(newId, pid);
      } catch (_) {}
    }
    return newId;
  } catch (_) {
    return null;
  }
}

/**
 * 在流式输出过程中，从已积累的文本尝试解析并保存尚未保存的分镜。
 * savedNums：已保存的 storyboard_number Set，用于去重。
 */
function tryIncrementalSave(db, log, episodeIdNum, accumulated, savedNums, style, videoRatio, deriveOpts = {}) {
  try {
    let cleaned = accumulated.trim()
      .replace(/^```json\s*/gm, '').replace(/^```\s*/gm, '').replace(/```\s*$/gm, '').trim();
    // 转义字符串字段里的原始换行符，防止 JSON.parse 报 "Unterminated string"
    cleaned = safeJson.escapeNewlinesInStrings(cleaned);
    let candidate = extractJsonCandidate(cleaned);
    if (!candidate) return;

    // 如果 AI 将数组包在对象里（如 doubao 的 {"storyboards":[...]}），提取内部数组
    const innerArray = safeJson.extractWrappedArrayStr(candidate);
    const arrayCandidate = innerArray || candidate;

    // 策略A：截断修复（找到已完整闭合的顶层元素）
    let parsed = null;
    const repaired = repairTruncatedJsonArray(arrayCandidate);
    if (repaired) {
      try { parsed = JSON.parse(repaired); } catch (_) {}
      // 策略B：截断修复 + jsonrepair
      if (!parsed && safeJson._jsonrepair) {
        try { parsed = JSON.parse(safeJson._jsonrepair(repaired)); } catch (_) {}
      }
    }
    // 策略C：直接 jsonrepair 整体修复
    if (!parsed && safeJson._jsonrepair) {
      try { parsed = JSON.parse(safeJson._jsonrepair(arrayCandidate)); } catch (_) {}
    }
    if (!parsed) return;
    const items = Array.isArray(parsed) ? parsed : extractFirstArray(parsed);
    if (!items || items.length === 0) return;
    const now = new Date().toISOString();
    let newCount = 0;
    for (const sb of items) {
      const shotNumber = normalizeStoryboardShotNumber(sb);
      if (shotNumber > 0 && savedNums.has(shotNumber)) continue;
      const id = insertOneStoryboard(db, episodeIdNum, sb, style, videoRatio, now, deriveOpts);
      if (id !== null) {
        savedNums.add(shotNumber);
        newCount++;
      }
    }
    if (newCount > 0) {
      log.info('Storyboard incremental save', { episode_id: episodeIdNum, new_count: newCount, total_saved: savedNums.size });
    }
  } catch (_) { /* 流式解析错误静默忽略，等待最终完整解析 */ }
}

/**
 * @param {Set|null} skipShotNumbers - 已通过增量流式保存的 storyboard_number 集合，跳过重复插入
 */
function saveStoryboards(db, log, episodeId, storyboards, cfg, styleOverride, skipShotNumbers = null, deriveOpts = {}) {
  const episodeIdNum = Number(episodeId);
  if (storyboards.length === 0) {
    throw new Error('AI生成分镜失败：返回的分镜数量为0');
  }
  const style = (styleOverride && String(styleOverride).trim()) || cfg?.style?.default_style || '';
  const videoRatio = cfg?.style?.default_video_ratio || '16:9';
  const now = new Date().toISOString();

  // 仅在非增量模式下才删除旧数据（增量模式时已在流式开始前删除）
  if (skipShotNumbers === null) {
    const existing = db.prepare('SELECT id FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL').all(episodeIdNum);
    if (existing.length > 0) {
      db.prepare('UPDATE storyboards SET deleted_at = ? WHERE episode_id = ?').run(now, episodeIdNum);
    }
  }

  const saved = [];
  const processedInSave = new Set();
  for (const sb of storyboards) {
    const shotNumber = normalizeStoryboardShotNumber(sb);
    if (shotNumber > 0 && processedInSave.has(shotNumber)) {
      log.warn('Duplicate storyboard_number in final AI batch, skipping extra row', {
        episode_id: episodeIdNum,
        storyboard_number: shotNumber,
      });
      continue;
    }

    // 已由增量流式保存过的分镜：必须用**最终完整 JSON** 再 UPDATE 一行（否则首镜常在流式阶段缺 narration 等字段且永不修正）
    if (skipShotNumbers && skipShotNumbers.has(shotNumber)) {
      const existing = db.prepare(
        'SELECT * FROM storyboards WHERE episode_id = ? AND storyboard_number = ? AND deleted_at IS NULL'
      ).get(episodeIdNum, shotNumber);
      if (existing) {
        const d = deriveStoryboardFieldsFromAi(sb, style, videoRatio, deriveOpts);
        updateStoryboardRowFromDerived(db, existing.id, episodeIdNum, d, sb, now);
        log.info('Storyboard merged from final parse after incremental save', {
          episode_id: episodeIdNum,
          storyboard_id: existing.id,
          storyboard_number: shotNumber,
        });
        const refreshed = db.prepare(
          'SELECT * FROM storyboards WHERE id = ? AND deleted_at IS NULL'
        ).get(existing.id);
        let propIds = [];
        try {
          const propLinks = db.prepare('SELECT prop_id FROM storyboard_props WHERE storyboard_id = ?').all(refreshed.id);
          propIds = propLinks.map((p) => p.prop_id);
        } catch (_) {}
        saved.push({
          id: refreshed.id,
          episode_id: episodeIdNum,
          scene_id: refreshed.scene_id,
          storyboard_number: shotNumber,
          title: refreshed.title,
          description: refreshed.description,
          location: refreshed.location,
          time: refreshed.time,
          duration: refreshed.duration,
          dialogue: refreshed.dialogue,
          narration: refreshed.narration ?? null,
          action: refreshed.action,
          result: refreshed.result,
          atmosphere: refreshed.atmosphere,
          emotion: refreshed.emotion ?? null,
          emotion_intensity: refreshed.emotion_intensity ?? null,
          layout_description: refreshed.layout_description ?? null,
          image_prompt: refreshed.image_prompt,
          video_prompt: refreshed.video_prompt,
          shot_type: refreshed.shot_type,
          angle: refreshed.angle,
          movement: refreshed.movement,
          segment_index: refreshed.segment_index ?? 0,
          segment_title: refreshed.segment_title ?? null,
          creation_mode: refreshed.creation_mode === 'universal' ? 'universal' : 'classic',
          link_tail_prev: Number(refreshed.link_tail_prev) === 1 ? 1 : 0,
          allow_multi_beat: Number(refreshed.allow_multi_beat) === 1 ? 1 : 0,
          universal_segment_text: refreshed.universal_segment_text ?? null,
          characters: (() => { try { return JSON.parse(refreshed.characters || '[]'); } catch (_) { return []; } })(),
          prop_ids: propIds,
          status: refreshed.status,
          created_at: refreshed.created_at,
          updated_at: refreshed.updated_at,
        });
        if (shotNumber > 0) processedInSave.add(shotNumber);
        continue;
      }
      // 流式阶段已登记镜号但库中无行（竞态/异常）：不再 INSERT 重复行
      if (shotNumber > 0) {
        log.warn('Incremental shot missing in DB at final save, skipping insert', {
          episode_id: episodeIdNum,
          storyboard_number: shotNumber,
        });
        continue;
      }
    }

    const d = deriveStoryboardFieldsFromAi(sb, style, videoRatio, deriveOpts);

    try {
      db.prepare(
        `INSERT INTO storyboards (episode_id, scene_id, storyboard_number, title, description, location, time, duration, dialogue, narration, action, result, atmosphere, emotion, emotion_intensity, layout_description, image_prompt, video_prompt, characters, shot_type, angle, angle_h, angle_v, angle_s, movement, lighting_style, depth_of_field, segment_index, segment_title, creation_mode, universal_segment_text, link_tail_prev, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
      ).run(
        episodeIdNum, d.sceneId, shotNumber, d.title || null, d.description,
        sb.location ?? null, sb.time ?? null, sb.duration ?? 5,
        d.dialogue || null, d.narration || null, d.action || null, d.result || null, sb.atmosphere ?? null,
        d.emotion || null, d.emotionIntensity, d.layoutDescription || null,
        d.imagePrompt, d.videoPrompt, d.charactersJson,
        d.shotType || null, d.angle, d.angleH, d.angleV, d.angleS,
        d.movement || null, d.lightingStyle, d.depthOfField, d.segmentIndex, d.segmentTitle,
        d.creationMode || 'classic',
        d.universalSegmentText != null ? d.universalSegmentText : null,
        1,
        now, now
      );
    } catch (e) {
      if ((e.message || '').includes('shot_type') || (e.message || '').includes('angle') || (e.message || '').includes('movement') || (e.message || '').includes('result') || (e.message || '').includes('segment') || (e.message || '').includes('narration')) {
        db.prepare(
          `INSERT INTO storyboards (episode_id, scene_id, storyboard_number, title, description, location, time, duration, dialogue, action, atmosphere, image_prompt, video_prompt, characters, creation_mode, universal_segment_text, link_tail_prev, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        ).run(
          episodeIdNum, d.sceneId, shotNumber, d.title || null, d.description,
          sb.location ?? null, sb.time ?? null, sb.duration ?? 5,
          d.dialogue || null, d.action || null, sb.atmosphere ?? null,
          d.imagePrompt, d.videoPrompt, d.charactersJson,
          d.creationMode || 'classic',
          d.universalSegmentText != null ? d.universalSegmentText : null,
          1,
          now, now
        );
      } else {
        throw e;
      }
    }
    const id = db.prepare('SELECT last_insert_rowid() as id').get().id;
    if (d.propIds.length > 0) {
      try {
        const insProp = db.prepare('INSERT OR IGNORE INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)');
        for (const pid of d.propIds) insProp.run(id, pid);
      } catch (_) {}
    }
    saved.push({
      id,
      episode_id: episodeIdNum,
      scene_id: d.sceneId,
      storyboard_number: shotNumber,
      title: d.title || null,
      description: d.description,
      location: sb.location ?? null,
      time: sb.time ?? null,
      duration: sb.duration ?? 5,
      dialogue: d.dialogue || null,
      narration: d.narration || null,
      action: d.action || null,
      result: d.result || null,
      atmosphere: sb.atmosphere ?? null,
      emotion: d.emotion || null,
      emotion_intensity: d.emotionIntensity,
      layout_description: d.layoutDescription || null,
      image_prompt: d.imagePrompt,
      video_prompt: d.videoPrompt,
      shot_type: d.shotType || null,
      angle: d.angle,
      movement: d.movement || null,
      segment_index: d.segmentIndex,
      segment_title: d.segmentTitle,
      creation_mode: d.creationMode || 'classic',
      universal_segment_text: d.universalSegmentText != null ? d.universalSegmentText : null,
      characters: Array.isArray(sb.characters) ? sb.characters : [],
      prop_ids: d.propIds,
      status: 'pending',
      created_at: now,
      updated_at: now,
    });
    if (shotNumber > 0) processedInSave.add(shotNumber);
  }
  log.info('Storyboards saved', { episode_id: episodeId, count: saved.length });
  return saved;
}

/**
 * 构建续写 prompt：当首次响应被截断时，携带已生成分镜完整列表 + 末尾详情作为上下文，
 * 请求 AI 从 lastShotNum+1 继续生成剩余分镜。
 * 关键：必须把所有已生成分镜的 shot_number + segment_title + title 全部列出，
 * 防止 AI 因不知道哪些情节已覆盖而重复生成相同内容。
 */
function buildContinuationPrompt(originalUserPrompt, alreadySaved, lastShotNum, attempt, includeNarration, universalOmni = false) {
  const narrLine = includeNarration
    ? '\n- 每条新增分镜必须含非空字符串 narration（至少一句解说，与首次任务一致；禁止留空）'
    : '';
  const uniLine = universalOmni
    ? '\n- 每条新增分镜必须含 creation_mode:"universal" 与非空 universal_segment_text（单行：须含「叙事动态」时间线+「镜头」运镜链至少两步如定镜/缓推轨/横移从遮挡后滑出；按 duration 秒写视频动势，禁止静帧式描写；与首轮要求一致）'
    : '';
  // 全量已生成分镜摘要（每行一个，仅 shot_number + segment + title）
  const allSummary = alreadySaved.map((sb) => {
    const num = sb.shot_number ?? sb.storyboard_number ?? 0;
    const seg = (sb.segment_title || '').replace(/"/g, '\\"');
    const title = (sb.title || '').replace(/"/g, '\\"');
    return `  ${num}. [${seg}] ${title}`;
  }).join('\n');

  // 末尾 5 个分镜的详细内容（供衔接用）
  const lastCtx = alreadySaved.slice(-5).map((sb) => {
    const num = sb.shot_number ?? sb.storyboard_number ?? 0;
    const title = (sb.title || '').replace(/"/g, '\\"');
    const loc = (sb.location || '').replace(/"/g, '\\"');
    const action = (sb.action || '').slice(0, 120).replace(/"/g, '\\"');
    return `  {"shot_number": ${num}, "title": "${title}", "location": "${loc}", "action": "${action}"}`;
  }).join(',\n');

  return `[续写指令 - 第${attempt}次续写]
之前的分镜生成因长度限制在 shot_number ${lastShotNum} 处中断，已生成 ${alreadySaved.length} 个分镜。

━━━ 已生成分镜完整列表（绝对不能重复以下内容）━━━
${allSummary}
━━━ 列表结束 ━━━

以上所有情节均已覆盖，请勿重复。末尾几个分镜详情供衔接参考：
[
${lastCtx}
]

请从 shot_number ${lastShotNum + 1} 继续生成剩余分镜，直至剧本全部场景覆盖完毕。
要求：
- 仅返回新增分镜（JSON数组），shot_number 从 ${lastShotNum + 1} 开始递增
- 格式与之前完全相同，字段保持一致${narrLine}${uniLine}
- 严禁重复已生成列表中的任何情节或场景
- 不要输出任何解释文字，直接输出 JSON

原始剧本与任务说明：
${originalUserPrompt}`;
}

async function processStoryboardGeneration(db, log, cfg, taskId, episodeId, model, style, userPrompt, systemPrompt, includeNarration, universalOmni, targetClipDurationSec = null, batchOpts = null) {
  // 分批续写：batchSize>0 且已有分镜时只追加 N 条（不删旧数据、不重编号已有镜）
  const batchSize = Number(batchOpts && batchOpts.batchSize) > 0 ? Math.floor(Number(batchOpts.batchSize)) : 0;
  const appendFrom = Number(batchOpts && batchOpts.appendFrom) > 0 ? Math.floor(Number(batchOpts.appendFrom)) : 0;
  const appendMode = batchSize > 0;
  // 增量保存状态放在 try 外，catch 里可用于部分恢复
  const episodeIdNum = Number(episodeId);
  const streamSavedNums = new Set();
  const streamStyle = (style && String(style).trim()) || cfg?.style?.default_style || '';
  const streamVideoRatio = cfg?.style?.default_video_ratio || '16:9';
  // 角色造型映射（#38）：流式增量入库同样需要，否则视频提示词丢失人物外貌
  const streamEpisode = db.prepare('SELECT drama_id FROM episodes WHERE id = ? AND deleted_at IS NULL').get(episodeIdNum);
  const characterAppearances = streamEpisode?.drama_id
    ? buildDramaCharacterAppearanceMap(
        db.prepare('SELECT id, name, appearance FROM characters WHERE drama_id = ? AND deleted_at IS NULL ORDER BY name ASC').all(streamEpisode.drama_id)
      )
    : {};
  const deriveOpts = {
    universalOmni: !!universalOmni,
    targetClipDuration: targetClipDurationSec != null && Number(targetClipDurationSec) > 0 ? Number(targetClipDurationSec) : null,
    characterAppearances,
  };
  let streamThrottle = 0;

  try {
    taskService.updateTaskStatus(db, taskId, 'processing', 10, '开始生成分镜头...');
    log.info('Processing storyboard generation', { task_id: taskId, episode_id: episodeId });

    // 分批追加：先确认剧本结尾是否已经覆盖。模型在主提示里即使被要求凑满 N 条，
    // 也容易在剧本写完后继续编戏；已覆盖就直接按 batch_empty 结束，不调用主生成模型。
    if (appendMode) {
      let existingRowsForCheck = [];
      try {
        existingRowsForCheck = db.prepare(
          'SELECT storyboard_number, title, action, dialogue FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC'
        ).all(episodeIdNum);
      } catch (_) {}
      const coveredRes = await checkScriptAlreadyCovered(db, log, {
        scriptContent: batchOpts && batchOpts.scriptContent,
        existingRows: existingRowsForCheck,
        model: model || undefined,
      });
      if (coveredRes.covered) {
        log.info('Batch storyboard: script end already covered, skip generation', {
          task_id: taskId, episode_id: episodeIdNum, existing: existingRowsForCheck.length, reason: coveredRes.reason,
        });
        const existingBoards = getStoryboardsForEpisode(db, episodeIdNum);
        const existingTotal = existingBoards.reduce((sum, sb) => sum + (Number(sb.duration) || 0), 0);
        taskService.updateTaskResult(db, taskId, {
          storyboards: existingBoards,
          total: existingBoards.length,
          total_duration: existingTotal,
          duration_minutes: Math.ceil((existingTotal + 59) / 60),
          batch_empty: true,
          message: '剧本内容已全部覆盖，没有新的分镜可生成',
        });
        return;
      }
    }

    log.info('Storyboard prompt preview', {
      user_prompt_len: userPrompt ? userPrompt.length : 0,
      system_prompt_len: systemPrompt ? systemPrompt.length : 0,
      user_prompt_head: userPrompt ? userPrompt.slice(0, 200) : '',
    });
    logDebugStoryboardPrompts(log, `task-${taskId}-initial`, userPrompt, systemPrompt);

    // 提前删除旧分镜，为增量流式保存腾出位置（分批追加模式保留已有分镜）
    if (!appendMode) {
      const deleteNow = new Date().toISOString();
      db.prepare('UPDATE storyboards SET deleted_at = ? WHERE episode_id = ? AND deleted_at IS NULL').run(deleteNow, episodeIdNum);
    }

    // 不使用 json_mode：response_format:json_object 要求返回 JSON 对象而非数组，会导致模型包装成
    // {"storyboards":[...]} 或产生乱码 key，改由 extractFirstArray 统一处理任意包装格式。
    const text = await generateTextForStoryboard(db, log, userPrompt, systemPrompt, {
      model: model || undefined,
      // 每积累约 400 字符触发一次增量解析，尝试提前保存已完成的分镜
      // 分批追加模式不做增量落库：半成品行会插进已有分镜序列里，得不偿失
      streamCallback: appendMode
        ? undefined
        : (accumulated) => {
          if (accumulated.length - streamThrottle < 400) return;
          streamThrottle = accumulated.length;
          tryIncrementalSave(db, log, episodeIdNum, accumulated, streamSavedNums, streamStyle, streamVideoRatio, deriveOpts);
          // 同步更新任务进度（根据已保存分镜数量）
          if (streamSavedNums.size > 0) {
            taskService.updateTaskStatus(db, taskId, 'processing', 30,
              `已解析 ${streamSavedNums.size} 个分镜，生成中...`);
          }
        },
    });

    taskService.updateTaskStatus(db, taskId, 'processing', 50, '分镜头生成完成，正在解析结果...');

    log.info('AI raw response received', {
      task_id: taskId,
      text_type: typeof text,
      text_length: text ? String(text).length : 0,
      text_preview: text ? String(text).slice(0, 2000) : '(empty)',
    });

    let storyboards = [];
    const parseMeta = {};
    try {
      const parsed = safeParseAIJSON(text, null, log, parseMeta);
      storyboards = extractFirstArray(parsed) || [];
    } catch (e) {
      log.error('Parse storyboard JSON failed', {
        error: e.message,
        task_id: taskId,
        text_type: typeof text,
        text_length: text ? String(text).length : 0,
        raw_text: text ? String(text).slice(0, 2000) : '(empty)',
      });

      // 解析失败时，若流式增量保存已有部分分镜，视为截断的部分成功
      if (streamSavedNums.size > 0) {
        const partialBoards = getStoryboardsForEpisode(db, episodeIdNum);
        if (partialBoards.length > 0) {
          const totalDuration = partialBoards.reduce((s, sb) => s + (Number(sb.duration) || 0), 0);
          log.warn('Parse failed but partial storyboards already saved incrementally, treating as truncated success', {
            task_id: taskId, recovered_count: partialBoards.length, parse_error: e.message,
          });
          taskService.updateTaskResult(db, taskId, {
            storyboards: partialBoards,
            total: partialBoards.length,
            total_duration: totalDuration,
            duration_minutes: Math.ceil((totalDuration + 59) / 60),
            truncated: true,
            error_message: `AI输出含JSON格式缺陷（${e.message}），已恢复 ${partialBoards.length} 个分镜`,
          });
          return;
        }
      }

      taskService.updateTaskError(db, taskId, '解析分镜头结果失败: ' + (e.message || ''));
      return;
    }

    if (storyboards.length === 0) {
      if (appendMode) {
        // 分批追加：模型判断剧本已无新内容 → 不是失败，提示用户已覆盖完
        log.info('Batch storyboard: no new shots (script covered)', { task_id: taskId, episode_id: episodeId, from: appendFrom });
        const existingBoards = getStoryboardsForEpisode(db, episodeIdNum);
        const existingTotal = existingBoards.reduce((sum, sb) => sum + (Number(sb.duration) || 0), 0);
        taskService.updateTaskResult(db, taskId, {
          storyboards: existingBoards,
          total: existingBoards.length,
          total_duration: existingTotal,
          duration_minutes: Math.ceil((existingTotal + 59) / 60),
          batch_empty: true,
          message: '剧本内容已全部覆盖，没有新的分镜可生成',
        });
        return;
      }
      // 最终解析为空，但流式已保存了内容，同样回退使用增量结果
      if (streamSavedNums.size > 0) {
        const partialBoards = getStoryboardsForEpisode(db, episodeIdNum);
        if (partialBoards.length > 0) {
          const totalDuration = partialBoards.reduce((s, sb) => s + (Number(sb.duration) || 0), 0);
          log.warn('Final parse returned 0 items but incremental saves exist, using those', {
            task_id: taskId, recovered_count: partialBoards.length,
          });
          taskService.updateTaskResult(db, taskId, {
            storyboards: partialBoards,
            total: partialBoards.length,
            total_duration: totalDuration,
            duration_minutes: Math.ceil((totalDuration + 59) / 60),
            truncated: true,
          });
          return;
        }
      }
      log.error('AI returned 0 storyboards', { task_id: taskId });
      taskService.updateTaskError(db, taskId, 'AI生成分镜失败：返回的分镜数量为0');
      return;
    }

    let batchCompressed = false;
    if (appendMode) {
      const before = storyboards.length;
      storyboards = applyBatchNumbering(storyboards, appendFrom, batchSize);
      // 压缩检测：一小批分镜却横跨很多幕 → 说明模型在概括剧情（用户会看到"少了很多剧情"）
      const segCount = new Set(storyboards.map((x) => Number(x.segment_index ?? 0))).size;
      batchCompressed = storyboards.length > 0 && segCount >= Math.max(2, Math.ceil(storyboards.length / 2));
      if (batchCompressed) {
        log.warn('Batch storyboard: looks compressed (too many 幕 per shot)', {
          task_id: taskId, episode_id: episodeId, shots: storyboards.length, segments: segCount,
        });
      }
      log.info('Batch storyboard: appended batch prepared', {
        task_id: taskId, episode_id: episodeId, start_no: appendFrom + 1,
        got: before, kept: storyboards.length, segments: segCount, compressed: batchCompressed,
      });
    }

    if (parseMeta.truncated) {
      log.warn('Storyboard JSON was truncated by AI (max_tokens limit), will attempt continuation', {
        task_id: taskId, episode_id: episodeId,
        rescued_count: storyboards.length,
        raw_text_length: text ? String(text).length : 0,
      });
    }
    log.info('Storyboard initial parse', { task_id: taskId, episode_id: episodeId, count: storyboards.length, truncated: parseMeta.truncated || false });

    // ── 自动续写：若 AI 输出被截断，最多续写 3 次直到完整 ──────────────────
    const MAX_CONTINUATION = 3;
    let contAttempt = 0;
    while (!appendMode && parseMeta.truncated && storyboards.length > 0 && contAttempt < MAX_CONTINUATION) {
      contAttempt++;
      const lastShot = Math.max(...storyboards.map(s => Number(s.shot_number ?? s.storyboard_number) || 0));
      log.info('Storyboard continuation start', { task_id: taskId, attempt: contAttempt, last_shot: lastShot, current_count: storyboards.length });
      taskService.updateTaskStatus(db, taskId, 'processing', 50 + contAttempt * 5,
        `已生成 ${storyboards.length} 个分镜，正在续写剩余部分（第${contAttempt}次）...`);

      const contPrompt = buildContinuationPrompt(userPrompt, storyboards, lastShot, contAttempt, !!includeNarration, !!universalOmni);
      logDebugStoryboardPrompts(log, `task-${taskId}-continuation-${contAttempt}`, contPrompt, systemPrompt);
      streamThrottle = 0; // 重置节流，让续写段落也能增量保存

      // 等待 3 秒后再发续写请求：避免流式请求刚结束服务端连接未释放导致 "socket hang up"
      await new Promise(r => setTimeout(r, 3000));

      let contText;
      try {
        contText = await generateTextForStoryboard(db, log, contPrompt, systemPrompt, {
          model: model || undefined,
          streamCallback: (accumulated) => {
            if (accumulated.length - streamThrottle < 400) return;
            streamThrottle = accumulated.length;
            tryIncrementalSave(db, log, episodeIdNum, accumulated, streamSavedNums, streamStyle, streamVideoRatio, deriveOpts);
          },
        });
      } catch (e) {
        log.warn('Continuation request failed', { task_id: taskId, attempt: contAttempt, error: e.message });
        break;
      }

      const contMeta = {};
      let contItems = [];
      try {
        const contParsed = safeParseAIJSON(contText, null, log, contMeta);
        contItems = extractFirstArray(contParsed) || [];
      } catch (e) {
        log.warn('Continuation parse failed', { task_id: taskId, attempt: contAttempt, error: e.message });
        break;
      }

      if (contItems.length === 0) {
        log.warn('Continuation returned 0 items', { task_id: taskId, attempt: contAttempt });
        break;
      }

      // 按 shot_number 去重，防止 AI 重复已生成的分镜
      const existingNums = new Set(storyboards.map((s) => normalizeStoryboardShotNumber(s)));
      const newItems = contItems.filter((s) => !existingNums.has(normalizeStoryboardShotNumber(s)));
      if (newItems.length === 0) {
        log.warn('Continuation returned only duplicate items', { task_id: taskId, attempt: contAttempt });
        break;
      }

      storyboards = [...storyboards, ...newItems];
      parseMeta.truncated = contMeta.truncated || false;
      log.info('Storyboard continuation done', {
        task_id: taskId, attempt: contAttempt,
        new_items: newItems.length, total_count: storyboards.length, still_truncated: parseMeta.truncated,
      });
    }
    // ── 续写结束 ────────────────────────────────────────────────────────────

    const totalDuration = storyboards.reduce((sum, sb) => sum + (Number(sb.duration) || 0), 0);
    if (parseMeta.truncated) {
      log.warn('Storyboard still truncated after max continuations', {
        task_id: taskId, final_count: storyboards.length, continuation_attempts: contAttempt,
      });
    }
    log.info('Storyboard generated', { task_id: taskId, episode_id: episodeId, count: storyboards.length, total_duration_seconds: totalDuration, truncated: parseMeta.truncated || false, continuation_attempts: contAttempt });

    taskService.updateTaskStatus(db, taskId, 'processing', 70, '正在保存分镜头...');

    // ── 节奏体检 / 超长镜头拆分 ─────────────────────────────────────────────
    // 实测问题：6 个分镜全是 15s，90s 只切 6 刀 → 观感平淡。
    // 这里按「节奏契约」把明显超长的镜头按动作分句拆开；有增量的场景不拆（镜号已落库，拆了会错位）。
    try {
      const storyboardPace = require('../utils/storyboardPace');
      const profile = storyboardPace.resolvePaceFromCfg(cfg);
      const universalMode = universalOmni === true || universalOmni === 1 || String(universalOmni || '').toLowerCase() === 'true';
      const allowSplit = !universalMode && !appendMode && !(streamSavedNums && streamSavedNums.size > 0);
      const rhythm = storyboardPace.normalizeRhythm(storyboards, {
        pace: profile,
        allowSplit,
        maxShotSeconds: universalMode ? 15 : storyboardPace.resolveMaxShotSeconds(cfg),
      });
      storyboards = rhythm.shots;
      log.info('[分镜节奏] 体检完成', { task_id: taskId, episode_id: episodeId, allow_split: allowSplit, ...rhythm.report });
      if (rhythm.report.warnings && rhythm.report.warnings.length) {
        log.warn('[分镜节奏] 节奏告警', { task_id: taskId, episode_id: episodeId, warnings: rhythm.report.warnings });
      }
    } catch (e) {
      log.warn('[分镜节奏] 归一化失败（沿用原分镜）', { error: e.message });
    }

    // 传入 streamSavedNums：已增量保存的项目直接从 DB 读取，跳过重复 INSERT
    const saved = saveStoryboards(db, log, episodeId, storyboards, cfg, style, streamSavedNums, deriveOpts);

    // ── 分镜角色补全（字符串匹配，无 AI，极快）──────────────────────────────────
    taskService.updateTaskStatus(db, taskId, 'processing', 75, '正在校验分镜角色关联...');
    let totalCharAdded = 0;
    for (const sb of saved) {
      if (!sb?.id) continue;
      const { added } = syncStoryboardCharacters(db, log, sb.id);
      totalCharAdded += added.length;
    }
    if (totalCharAdded > 0) {
      log.info('[分镜] 角色补全完成', { episode_id: episodeId, total_added: totalCharAdded });
    }

    taskService.updateTaskStatus(db, taskId, 'processing', 90, '正在更新剧集时长...');

    // 本批在保存时会对时长做 4–15 秒夹取，且分批追加只写增量；
    // 任务结果必须以真正落库的整集时长为事实源，不能用解析阶段（未夹取）的 totalDuration。
    let episodeTotalDuration = totalDuration;
    try {
      const storedBoards = getStoryboardsForEpisode(db, episodeIdNum);
      if (storedBoards.length > 0) {
        episodeTotalDuration = storedBoards.reduce((sum, sb) => sum + (Number(sb.duration) || 0), 0);
      }
    } catch (_) {}
    const batchTotalDuration = saved.reduce((sum, sb) => sum + (Number(sb.duration) || 0), 0);
    const durationMinutes = Math.ceil((episodeTotalDuration + 59) / 60);
    db.prepare('UPDATE episodes SET duration = ?, updated_at = ? WHERE id = ?').run(durationMinutes, new Date().toISOString(), Number(episodeId));
    log.info('Episode duration updated', { episode_id: episodeId, duration_seconds: episodeTotalDuration, duration_minutes: durationMinutes });

    const resultData = {
      storyboards: saved,
      total: saved.length,
      total_duration: episodeTotalDuration,
      batch_total_duration: batchTotalDuration,
      duration_minutes: durationMinutes,
      truncated: parseMeta.truncated || false,
      batch_appended: appendMode ? saved.length : 0,
      batch_compressed: batchCompressed,
    };
    taskService.updateTaskResult(db, taskId, resultData);
    log.info('Storyboard generation completed', { task_id: taskId, episode_id: episodeId });
  } catch (err) {
    log.error('Storyboard generation failed', { error: err.message, task_id: taskId });

    // 若连接中断（ECONNRESET 等）但已通过增量流式保存了部分分镜，视为部分成功而非彻底失败
    if (streamSavedNums.size > 0) {
      try {
        const partialBoards = getStoryboardsForEpisode(db, episodeIdNum);
        if (partialBoards.length > 0) {
          const totalDuration = partialBoards.reduce((s, sb) => s + (Number(sb.duration) || 0), 0);
          log.warn('Partial storyboards recovered after error, treating as truncated success', {
            task_id: taskId, recovered_count: partialBoards.length, error: err.message,
          });
          taskService.updateTaskResult(db, taskId, {
            storyboards: partialBoards,
            total: partialBoards.length,
            total_duration: totalDuration,
            duration_minutes: Math.ceil((totalDuration + 59) / 60),
            truncated: true,
            error_message: `连接中断（${err.message}），已恢复 ${partialBoards.length} 个分镜`,
          });
          return;
        }
      } catch (_) {}
    }

    taskService.updateTaskError(db, taskId, (err.message || '生成分镜头失败'));
  }
}

/**
 * 分批追加：把模型返回的镜头截到 N 条，并按「已有最大镜号 + 1」连续重编号
 * （模型偶尔忽略镜号要求，从 1 开始编；不重编号会把旧分镜挤出序列）
 */
function applyBatchNumbering(shots, appendFrom, batchSize) {
  const n = Math.max(0, Math.floor(Number(batchSize) || 0));
  const out = (Array.isArray(shots) ? shots : []).slice(0, n);
  const startNo = Math.max(0, Math.floor(Number(appendFrom) || 0)) + 1;
  out.forEach((sb, i) => {
    sb.storyboard_number = startNo + i;
    sb.shot_number = startNo + i;
  });
  return out;
}

/**
 * 从全能文案里捞「运镜落点」：停在 / 停住 / 落定在 / 收在 / 定格在 之后到句末。
 * 捞不到就退回末句最后 30 字（宁可粗糙，也不要让下一批没有锚点）。
 */
function extractCameraLanding(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const m = t.match(/(?:停在|停住|落定在|落在|收在|定格在)([^。；;\n]{2,40})/);
  if (m) return m[1].trim();
  const sentences = t.split(/[。；;\n]/).map((x) => x.trim()).filter(Boolean);
  const last = sentences.length ? sentences[sentences.length - 1] : t;
  return last.slice(-30);
}

/** 分批追加的提示词块：已有分镜摘要 + 本批约束（最多写接下来的 N 条，剧本写完就停） */
function buildBatchContinueBlock({ rows, batchN, appendFrom, includeNarration, scriptTail }) {
  const n = Math.max(0, Math.floor(Number(batchN) || 0));
  if (n <= 0) return '';
  const list = Array.isArray(rows) ? rows : [];
  const tail = list.slice(-10).map((r) => {
    const segNo = Number(r.segment_index ?? 0) + 1;
    const bits = [
      `#${r.storyboard_number}`,
      r.segment_title ? `幕：第${segNo}幕「${String(r.segment_title).trim()}」` : '',
      r.title ? `标题：${String(r.title).trim()}` : '',
      r.action ? `动作：${String(r.action).replace(/\s+/g, ' ').trim().slice(0, 120)}` : '',
      r.dialogue ? `台词：${String(r.dialogue).replace(/\s+/g, ' ').trim().slice(0, 80)}` : '',
    ].filter(Boolean);
    return bits.join('｜');
  });
  const last = list.length ? list[list.length - 1] : null;
  const curSegNo = last ? Number(last.segment_index ?? 0) + 1 : 1;
  const curSegTitle = last && last.segment_title ? String(last.segment_title).trim() : '';
  const from = Math.max(0, Math.floor(Number(appendFrom) || 0));
  return [
    '',
    list.length
      ? [`EXISTING_STORYBOARDS（本集已生成 ${list.length} 条，按时间线覆盖剧本到这里）:`, ...tail].join('\n')
      : 'EXISTING_STORYBOARDS: (本集还没有分镜，从剧本开头开始)',
    '',
    'SCRIPT_TAIL（剧本最后内容，仅用于判断是否已写到结尾，不是额外剧情）:',
    String(scriptTail || '').trim(),
    '',
    'BATCH_CONTINUE（最高优先级）:',
    `- 最多输出接下来的 ${n} 条分镜。${n} 是上限不是目标：剩余剧本不足 ${n} 条就少写，绝不凑数。`,
    `- 镜号从 ${from + 1} 开始连续递增（storyboard_number 字段）；只编实际写出的条数。`,
    `- 若剧本的所有事件/对白都已被 EXISTING_STORYBOARDS（含更早的镜头）覆盖，或剩余内容不足以写成新镜头，必须直接输出空数组 []（不要凑满 ${n} 条、不要续写或重复）。`,
    '- 只允许改写剧本中真正写出的内容：禁止编造剧本里没有的台词、动作、角色、后续剧情；不要在原文之外自行接戏。',
    '- 判断是否已写到结尾：如果 EXISTING_STORYBOARDS 的最后动作/台词已经到达或越过 SCRIPT_TAIL 里的事件，本批就是 []。',
    '- 以剧本原文为准，EXISTING_STORYBOARDS 只用来确认进度：若已有分镜本身已经越过剧本结尾（存在剧本没有的剧情），也直接输出 []，不要沿着已有分镜继续编。',
    '- 从 EXISTING_STORYBOARDS 最后一个动作之后继续写，禁止重复已有动作/台词/剧情；同一场戏可以继续展开，但不要重写已发生的事。',
    last
      ? `- 本批从第 ${curSegNo} 幕${curSegTitle ? `「${curSegTitle}」` : ''}里最后一条动作之后继续（先留在这一幕）。`
      : '- 本批从剧本开头（第 1 幕）开始。',
    last
      ? [
          'PREV_SHOT_ANCHOR（上一镜的机位与落点，本批第一条必须接着它，不许跳轴）:',
          `movement: ${last.movement || '(未记录)'}`,
          `angle_h: ${String(last.angle_h || '(未记录)')}`,
          `shot_type: ${last.shot_type || '(未记录)'}`,
          `landing: ${extractCameraLanding(last.universal_segment_text) || '(未记录，按上一镜动作末态承接)'}`,
        ].join('\n')
      : '',
    last
      ? '- 本批第 1 条：起幅接 PREV_SHOT_ANCHOR.landing，侧别与 angle_h 同侧（或构成正打/反打配对），不要重新取景。'
      : '',

    '- 粒度：同一场景内**每个独立动作、每句对白各自单独成镜**（一动作一镜头），不要用一句话概括整段戏；只拆剧本原有的动作与对白，不要为了凑镜数新增动作。',
    `- 不许跨幕求快：这一幕在剧本里还没写到换场的节点，就不要开新幕；${n} 条不足以写完这一幕（且这一幕在剧本里还有未覆盖内容）时，本批只写这一幕，下一批接着写。`,
    '- 新开一幕（segment_index +1）时该幕至少给 2–3 条分镜，禁止 1 条就跳到下一幕。',
    '- 剧情完整优先：严禁用「若干日后」「另一边」「切至」之类跳跃略过中间剧情；剧本这一段的事件与对白都要落成分镜。',
    `- 不足 ${n} 条属于正常：宁可少于 ${n} 条，也绝不能为凑条数压缩、拖长或编造剧情。`,
    '- 若剧本内容已全部覆盖、没有新剧情可写，输出空数组 []（不要硬凑、不要重复已有镜头）。',
    `- 每条仍按系统规则填齐字段${includeNarration ? '（含 narration）' : ''}；本批是追加，不是重写全片。`,
  ].join('\n');
}

/**
 * 分批追加前的硬校验：用轻量文本判断「已生成分镜是否已把剧本写到结尾」。
 * 主生成提示里即使要求凑满 N 条，模型也容易在剧本写完后继续编戏；这里在追加前先确认，
 * 已覆盖就直接返回 batch_empty，不再调用主生成模型。
 * @returns {Promise<{covered:boolean, reason?:string, skipped?:boolean, error?:string}>}
 */
async function checkScriptAlreadyCovered(db, log, { scriptContent, existingRows, model }) {
  const script = String(scriptContent || '').trim();
  const rows = Array.isArray(existingRows) ? existingRows : [];
  if (!script || rows.length === 0) return { covered: false, skipped: true };
  try {
    const lines = rows.slice(-80).map((r) => {
      const act = String(r.action || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const dia = String(r.dialogue || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const ttl = String(r.title || '').trim();
      return `#${r.storyboard_number}${ttl ? ` ${ttl}` : ''}｜动作：${act}${dia ? `｜台词：${dia}` : ''}`;
    });
    const system = '你是短剧分镜进度校对员。你的唯一任务是判断“已生成分镜”是否已经把剧本写到结尾。只输出严格 JSON，不要输出其它文字。';
    const user = [
      'TASK: 对比【剧本原文】与【已生成分镜】，判断剧本的结尾是否已经被已生成分镜覆盖。',
      '判断规则：',
      '- 允许同义改写，不要求逐字一致。',
      '- 只要已生成分镜中已经出现剧本最后的事件、最后一句台词或结尾画面（或已写到结尾之后），covered=true。',
      '- 已生成分镜里多出来的、剧本没有的剧情不代表未覆盖，一律以剧本原文为准。',
      '- 若剧本最后的事件/结尾在已生成分镜里还没有出现（还有剧本内容没写到），covered=false。',
      '- 只做判断，不要续写或创作新分镜。',
      '',
      '【剧本原文】',
      script,
      '',
      '【已生成分镜（按时间顺序，最多最近 80 条）】',
      lines.join('\n'),
      '',
      '输出 JSON：{"covered":true 或 false,"reason":"一句话理由"}',
    ].join('\n');
    const raw = await aiClient.generateText(db, log, 'text', user, system, {
      scene_key: 'storyboard_extraction',
      model: model || undefined,
      temperature: 0,
      max_tokens: 400,
    });
    let parsed = null;
    try {
      parsed = safeParseAIJSON(String(raw || ''), null, log, {});
    } catch (_) {}
    if (Array.isArray(parsed)) parsed = parsed[0] || {};
    const covered = !!(parsed && (parsed.covered === true || parsed.covered === 'true'));
    return { covered, reason: String((parsed && parsed.reason) || '').trim() };
  } catch (e) {
    log.warn('[分镜分批] 剧本覆盖校验失败，继续按原流程生成', { error: e.message });
    return { covered: false, skipped: true, error: e.message };
  }
}

/**
 * 剧本末尾的「钩子类型：身份」是扩写阶段的元信息，不属于拍摄内容。
 * 分镜提示词不应把它当成对白/画面指令；仅在送给模型前剥离，不改库里的剧本。
 */
function stripStoryboardMeta(script) {
  return String(script || '')
    .split(/\r?\n/)
    .filter((line) => !/^(?:钩子类型|Hook\s*type|Hook)\s*[：:]/i.test(line.trim()))
    .join('\n')
    .trim();
}

/**
 * 分镜生成可用的场景：只取当前集 + 未绑定集的共享场景。
 * 已软删的集、其它集的同名旧场景不得进入候选，否则 AI 会选到错误的环境参考。
 */
function listStoryboardScenes(db, dramaId, episodeId) {
  return db.prepare(
    `SELECT id, location, time FROM scenes
     WHERE drama_id = ? AND deleted_at IS NULL AND (episode_id = ? OR episode_id IS NULL)
     ORDER BY CASE WHEN episode_id = ? THEN 0 ELSE 1 END, location ASC, time ASC`
  ).all(Number(dramaId), Number(episodeId), Number(episodeId));
}

function generateStoryboard(db, log, episodeId, model, style, storyboardCount, videoDuration, aspectRatio, includeNarration, universalOmni, batchSize = 0) {
  let cfg = loadConfig(); // let：稍后会注入 __storyboardPace
  // 全局分镜节奏必须在组装用户提示词之前注入，否则提示词用默认档位、后处理用设置值。
  try {
    const paceName = require('./settingsService').getGlobalSetting(
      db,
      'storyboard_pace',
      cfg?.storyboard?.pace || 'tight'
    );
    const maxShot = require('./settingsService').getGlobalSetting(
      db,
      'storyboard_max_shot_seconds',
      cfg?.storyboard?.max_shot_seconds || 5
    );
    cfg = { ...cfg, __storyboardPace: paceName, __storyboardMaxShot: Number(maxShot) || 5 };
  } catch (_) {}
  const wantUniversalOmni =
    universalOmni === true ||
    universalOmni === 1 ||
    String(universalOmni || '').toLowerCase() === 'true';
  const episode = db.prepare(
    'SELECT id, script_content, description, drama_id FROM episodes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(episodeId));
  if (!episode) {
    throw new Error('剧集不存在或无权限访问');
  }

  // 获取剧集风格和比例（如果未指定，则从 drama metadata / style 中获取完整提示词）
  const drama = db.prepare('SELECT style, metadata FROM dramas WHERE id = ?').get(episode.drama_id);
  const { resolvedStreamStyleFromDrama } = require('../utils/dramaStyleMerge');
  const finalStyle = resolvedStreamStyleFromDrama(style, drama);

  // 图片比例 + 每镜时长：优先用传入值，再从 drama.metadata 读，最后兜底全局配置
  let dramaAspectRatio = null;
  let videoClipDuration = null;
  try {
    if (drama && drama.metadata) {
      const meta = typeof drama.metadata === 'string' ? JSON.parse(drama.metadata) : drama.metadata;
      if (meta && meta.aspect_ratio) dramaAspectRatio = meta.aspect_ratio;
      if (meta && meta.video_clip_duration) videoClipDuration = Number(meta.video_clip_duration) || null;
    }
  } catch (_) {}
  const imageRatio = aspectRatio || dramaAspectRatio || cfg?.style?.default_video_ratio || '16:9';

  // 计算单镜建议时长（秒）：
  // 项目 metadata 中的 video_clip_duration（如 15 秒/段）优先于「总时长÷镜数」，
  // 否则前端同时传总时长+镜数时会把每镜压成过短（与「每段秒数」配置矛盾）。
  // 无项目配置时再使用总时长÷镜数；再否则 null。
  let effectiveShotDuration = null;
  const impliedFromTotal =
    videoDuration && storyboardCount
      ? Math.round(Number(videoDuration) / Number(storyboardCount))
      : null;
  if (videoClipDuration && Number(videoClipDuration) > 0) {
    effectiveShotDuration = Number(videoClipDuration);
  } else if (impliedFromTotal && impliedFromTotal > 0) {
    effectiveShotDuration = impliedFromTotal;
  } else {
    effectiveShotDuration = null;
  }

  let scriptContent = (episode.script_content && String(episode.script_content).trim())
    ? String(episode.script_content)
    : (episode.description && String(episode.description).trim())
      ? String(episode.description)
      : '';
  if (!scriptContent) {
    throw new Error('剧本内容为空，请先生成剧集内容');
  }
  scriptContent = stripStoryboardMeta(scriptContent);

  // ── 分批追加（每次 N 条）─────────────────────────────────────────────
  // 长剧本一次性生成容易超长截断/质量下滑；batchSize>0 时只生成接下来的 N 条并追加到已有分镜之后。
  const batchN = Number(batchSize) > 0 ? Math.min(50, Math.floor(Number(batchSize))) : 0;
  let appendFrom = 0;
  let batchExistingRows = [];
  if (batchN > 0) {
    batchExistingRows = db
      .prepare(
        'SELECT storyboard_number, segment_index, segment_title, title, action, dialogue, movement, angle_h, shot_type, universal_segment_text FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC'
      )
      .all(Number(episodeId));
    appendFrom = batchExistingRows.reduce((m, r) => Math.max(m, Number(r.storyboard_number) || 0), 0);
  }
  // 分批模式忽略「分镜数量」约束：那个约束会要求「合并连续动作凑够条数」，
  // 模型会把剩下整段剧本压缩成 5 条 → 剧情被跳过、直接跳到后面的幕。
  // 本批条数只由 BATCH_CONTINUE 负责（"只写接下来的 N 条"），剧情完整优先。
  const promptCount = batchN > 0 ? null : storyboardCount;

  const characters = db.prepare(
    'SELECT id, name FROM characters WHERE drama_id = ? AND deleted_at IS NULL ORDER BY name ASC'
  ).all(episode.drama_id);
  let characterList = '无角色';
  if (characters.length > 0) {
    characterList = '[' + characters.map((c) => `{"id": ${c.id}, "name": "${(c.name || '').replace(/"/g, '\\"')}"}`).join(', ') + ']';
  }

  // 只给分镜 AI 当前集的场景（+ 未绑定集的共享场景），不能把已删集/其它集的旧场景塞进来；
  // 否则模型会选中别的集（甚至已软删集）里名字更像的场景，导致 @图片1 环境参考错位。
  const scenes = listStoryboardScenes(db, episode.drama_id, episodeId);
  let sceneList = '无场景';
  if (scenes.length > 0) {
    sceneList = '[' + scenes.map((s) => `{"id": ${s.id}, "location": "${(s.location || '').replace(/"/g, '\\"')}", "time": "${(s.time || '').replace(/"/g, '\\"')}"}`).join(', ') + ']';
  }

  const props = db.prepare(
    'SELECT id, name, type FROM props WHERE drama_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(episode.drama_id);
  let propList = '无道具';
  if (props.length > 0) {
    propList = '[' + props.map((p) => `{"id": ${p.id}, "name": "${(p.name || '').replace(/"/g, '\\"')}"${p.type ? `, "type": "${p.type.replace(/"/g, '\\"')}"` : ''}}`).join(', ') + ']';
  }

  const scriptLabel = promptI18n.formatUserPrompt(cfg, 'script_content_label');
  const taskLabel = promptI18n.formatUserPrompt(cfg, 'task_label');
  const taskInstruction = promptI18n.formatUserPrompt(cfg, 'task_instruction');
  
  // 处理分镜数量和时长约束
  let extraConstraint = '';
  // 宽松判断：只要有值（包括字符串形式的数字），就尝试转换并添加约束
  if (promptCount) {
    const countVal = Number(promptCount);
    if (Number.isFinite(countVal) && countVal > 0) {
      const countLabel = promptI18n.formatUserPrompt(cfg, 'storyboard_count_constraint', countVal);
      if (countLabel) extraConstraint += `\n${countLabel}`;
    }
  }
  if (videoDuration) {
    const durationVal = Number(videoDuration);
    if (Number.isFinite(durationVal) && durationVal > 0) {
      const durationLabel = promptI18n.formatUserPrompt(cfg, 'video_duration_constraint', durationVal);
      if (durationLabel) extraConstraint += `\n${durationLabel}`;
    }
  }
  // 每镜时长：由内容自估（不按项目固定「每段秒数」也不按总时长÷镜数机械凑）
  if (promptCount || videoDuration) {
    const isEn = promptI18n.isEnglish(cfg);
    const maxShotHint = require('../utils/storyboardPace').resolveMaxShotSeconds(cfg);
    const totalHint =
      videoDuration && Number(videoDuration) > 0 ? `总时长约 ${Number(videoDuration)} 秒` : '无总时长约束';
    if (isEn) {
      extraConstraint += wantUniversalOmni
        ? `
Each shot's "duration" is 4-15 seconds, estimated from its own content. In UNIVERSAL OMNI mode each shot may contain 1-8 beats; the beats' durations must sum exactly to the shot's duration; every dialogue beat must be long enough to finish its line at ~4.5 chars/sec. Never drop dialogue, merge independent actions or squeeze two actions into one beat. (${totalHint}, target ${promptCount || 'auto'} shots — planning hints only.)`
        : `
Each shot's "duration" must be estimated from its own content (dialogue length + action complexity + emotional beat), not from a fixed per-shot target: integer 4-15 seconds. Action-only shots obey the pacing cap (${maxShotHint}s); dialogue shots must be long enough to finish their lines at ~4.5 chars/sec (up to 15s). Never compress, merge or drop dialogue just to hit a shot count or total duration. (${totalHint}, target ${promptCount || 'auto'} shots — planning hints only.)`;
    } else {
      extraConstraint += wantUniversalOmni
        ? `
每个镜头的 **duration** 按内容取 4–15 秒整数（对白字数 + 动作复杂度 + 情绪节拍）。全能模式下每个镜头可包含 1–8 个 beat，各 beat 的标注时长相加必须恰好等于本镜 duration；每个含对白 beat 按 4.5 字/秒保证读完台词；不要把两个独立动作塞进一个 beat，也不要为了凑镜数或总时长删减台词、打乱 beat。（${totalHint}、目标约 ${promptCount || '自动'} 个镜头，仅作整体规划参考。）`
        : `
每个镜头的 **duration 按该镜内容自估**（对白字数 + 动作复杂度 + 情绪节拍），不要按固定「每段秒数」、也不要机械凑「总时长÷镜数」：取值 4–15 秒整数；无对白动作镜遵守节奏上限（${maxShotHint} 秒），含对白镜按 4.5 字/秒保证读完台词（最长 15 秒）。不要为了凑镜数或总时长压缩、合并或删减对白。（${totalHint}、目标约 ${promptCount || '自动'} 个镜头，仅作整体规划参考。）`;
    }
  }

  log.info('Storyboard generation params', {
    storyboard_count: storyboardCount,
    video_duration: videoDuration,
    video_clip_duration: videoClipDuration,
    effective_shot_duration: effectiveShotDuration,
  });

  const charListLabel = promptI18n.formatUserPrompt(cfg, 'character_list_label');
  const charConstraint = promptI18n.formatUserPrompt(cfg, 'character_constraint');
  const sceneListLabel = promptI18n.formatUserPrompt(cfg, 'scene_list_label');
  const sceneConstraint = promptI18n.formatUserPrompt(cfg, 'scene_constraint');
  const propListLabel = promptI18n.formatUserPrompt(cfg, 'prop_list_label');
  const propConstraint = promptI18n.formatUserPrompt(cfg, 'prop_constraint');
  // 每镜时长已改为按内容自估，不再把项目「每段秒数」注入为单镜目标
  const suffix = promptI18n.getStoryboardUserPromptSuffix(cfg, null, { universalOmni: wantUniversalOmni });

  let userPrompt =
    `${scriptLabel}\n${scriptContent}\n\n${taskLabel}\n${taskInstruction}${extraConstraint}\n\n${charListLabel}\n${characterList}\n\n${charConstraint}\n\n${sceneListLabel}\n${sceneList}\n\n${sceneConstraint}\n\n${propListLabel}\n${propList}\n\n${propConstraint}\n\n${suffix}`;

  // 分批追加：本批的条数拼接进提示词（故事板数量约束已在上面按 batchN 覆盖）
  if (batchN > 0) {
    userPrompt += buildBatchContinueBlock({
      rows: batchExistingRows,
      batchN,
      appendFrom,
      includeNarration,
      scriptTail: scriptContent.slice(-400),
    });
  }

  const wantNarration = includeNarration === true || includeNarration === 1 || String(includeNarration).toLowerCase() === 'true';
  if (wantNarration) {
    userPrompt += promptI18n.getStoryboardNarrationExtraInstructions(cfg);
  }

  let systemPrompt = promptI18n.getStoryboardSystemPrompt(cfg, { universalOmni: wantUniversalOmni });

  // 当用户指定了分镜数量时，在系统提示词后追加最高优先级覆盖指令，
  // 使"目标数量"优先于默认的"一动作一镜头、禁止合并"原则
  if (batchN > 0) {
    const isEn = systemPrompt.includes('[Role]');
    if (isEn) {
      systemPrompt += `

[HIGHEST PRIORITY — BATCH CONTINUATION (do NOT rewrite the whole episode)]
This request is ONE batch: write at most ${batchN} NEW shots that continue right after the shots listed in EXISTING_STORYBOARDS. ${batchN} is an upper bound, NOT a target: if the script has fewer shots left (or none), write fewer or output [].
- NEVER invent events, actions, dialogue or characters that are not in the script. If the script's ending is already covered by EXISTING_STORYBOARDS, output [].
- The "one action = one shot, no merging" rule STILL APPLIES: never merge, skip or summarise plot just to hit ${batchN} shots.
- Never jump forward in time/space with lines like "days later", "meanwhile", "cut to ..." to skip the middle of the script.
- Every event and line of dialogue in the covered stretch of the script must become a shot; NEVER stretch, pad or fabricate content to reach ${batchN} shots.`;
    } else {
      systemPrompt += `

【最高优先级——分批续写（不是重写全片）】
本次最多只写「接在 EXISTING_STORYBOARDS 之后」的 ${batchN} 条新分镜。${batchN} 是上限不是指标：剧本剩余内容不足则少写，写完则输出空数组 []。
- 严禁编造剧本原文没有的台词、动作、角色或后续剧情；如果剧本已在 EXISTING_STORYBOARDS 写到结尾，本批输出 []。
- 「一动作一镜头、禁止合并」原则照常生效：严禁为了凑够 ${batchN} 条而合并、跳过或概括剧情。
- 严禁用「若干日后」「转眼到了…」「另一边，…」「切至…」这类时间/空间跳跃去略过中间剧情。
- 剧本这一段里的事件与对白都必须落成分镜；绝不允许为了凑满 ${batchN} 条而注水、拖长或编造剧情。`;
    }
  }
  if (wantNarration) {
    const isEn = systemPrompt.includes('[Role]');
    if (isEn) {
      systemPrompt += `\n\n[HIGHEST PRIORITY — NARRATION / VO MODE]
The user enabled narrator voice-over for the whole episode. Every shot object MUST include non-empty "narration" (≥1 sentence). Shot 1 MUST have an opening VO hook (time/place/mood). Shots 1 and 2 MUST NOT both have empty narration. Empty "narration" is NOT allowed in this mode.`;
    } else {
      systemPrompt += `\n\n【最高优先级——解说旁白已开启】
用户已开启全片解说：每个分镜的 narration 必须为非空字符串（至少一句）。第 1 镜必须有开场解说。第 1、2 镜禁止同时留空 narration。本模式下不允许 narration 为空。`;
    }
  }

  if (wantUniversalOmni) {
    systemPrompt += promptI18n.getStoryboardUniversalOmniModeSuffix(cfg);
  }

  const task = taskService.createTask(db, log, 'storyboard_generation', String(episodeId));
  log.info('Generating storyboard asynchronously', {
    task_id: task.id,
    episode_id: episodeId,
    drama_id: episode.drama_id,
    script_length: scriptContent.length,
    character_count: characters.length,
    scene_count: scenes.length,
    storyboard_count: storyboardCount,
    video_duration: videoDuration,
    universal_omni_storyboard: wantUniversalOmni,
  });

  setImmediate(() => {
    // 传入 imageRatio 同时覆盖 default_video_ratio 和 default_image_ratio，
    // 确保分镜图/视频提示词、场景提取提示词都使用项目设定的比例
    const runCfg = { ...cfg, style: { ...(cfg?.style || {}), default_video_ratio: imageRatio, default_image_ratio: imageRatio } };
    // 如果 model 为 null，则传 undefined，让 generateText 内部去兜底找默认配置
    const clipSec =
      videoClipDuration && Number(videoClipDuration) > 0 ? Number(videoClipDuration) : null;
    processStoryboardGeneration(
      db,
      log,
      runCfg,
      task.id,
      String(episodeId),
      model || undefined,
      finalStyle,
      userPrompt,
      systemPrompt,
      wantNarration,
      wantUniversalOmni,
      clipSec,
      { batchSize: batchN, appendFrom, scriptContent }
    );
  });

  return { task_id: task.id, status: 'pending', message: '分镜生成任务已创建，正在后台处理...' };
}


/**
 * 分镜绑定角色的 id 列表（#38）。
 * 权威顺序与 universalSegmentPromptBundle 一致：storyboards.characters JSON → storyboard_characters 关联表。
 */
function loadStoryboardCharacterIds(db, storyboardId) {
  const sid = Number(storyboardId);
  if (!Number.isFinite(sid) || sid <= 0) return [];
  const ids = [];
  let usedExplicit = false;
  try {
    const sbRow = db.prepare('SELECT characters FROM storyboards WHERE id = ? AND deleted_at IS NULL').get(sid);
    if (sbRow && sbRow.characters != null && String(sbRow.characters).trim() !== '') {
      const parsed = JSON.parse(sbRow.characters);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item != null && typeof item === 'object' && item.id != null) ids.push(Number(item.id));
          else if (typeof item === 'number' || (typeof item === 'string' && /^\d+$/.test(item))) ids.push(Number(item));
        }
        usedExplicit = ids.length > 0;
      }
    }
  } catch (_) {}
  if (!usedExplicit) {
    try {
      const links = db.prepare('SELECT character_id FROM storyboard_characters WHERE storyboard_id = ? ORDER BY id ASC').all(sid);
      for (const link of links) ids.push(Number(link.character_id));
    } catch (_) {}
  }
  return [...new Set(ids.filter((n) => Number.isFinite(n) && n > 0))];
}

/** 按 id 列表读取角色造型：本剧 characters 优先，缺失时回退角色库 character_libraries */
function loadCharacterAppearanceRows(db, ids) {
  const uniq = [...new Set((ids || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (uniq.length === 0) return [];
  const placeholders = uniq.map(() => '?').join(',');
  let rows = [];
  try {
    rows = db.prepare(
      `SELECT id, name, appearance FROM characters WHERE id IN (${placeholders}) AND deleted_at IS NULL`
    ).all(...uniq);
  } catch (_) {
    rows = [];
  }
  if (rows.length === 0) {
    try {
      rows = db.prepare(
        `SELECT id, name, description AS appearance FROM character_libraries WHERE id IN (${placeholders}) AND deleted_at IS NULL`
      ).all(...uniq);
    } catch (_) {
      rows = [];
    }
  }
  return rows;
}

/**
 * 分镜角色造型文本（#38）：每行一个角色，无造型信息的角色跳过。
 * 供视频提示词注入，修复「主角已指定造型但每次生成视频形象随机」。
 */
function buildCharacterAppearanceText(db, storyboardId) {
  const rows = loadCharacterAppearanceRows(db, loadStoryboardCharacterIds(db, storyboardId));
  const lines = [];
  const seen = new Set();
  for (const r of rows) {
    const appearance = String(r.appearance || '').trim();
    if (!appearance) continue;
    const name = String(r.name || '').trim();
    const key = name || `#${r.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(name ? `「${name}」${appearance}` : appearance);
  }
  return lines.join('\n');
}

function rebuildVideoPromptForStoryboard(db, log, storyboardId) {
  const sbId = Number(storyboardId);
  if (!Number.isFinite(sbId) || sbId <= 0) return null;

  const row = db.prepare(
    `SELECT s.*, e.drama_id
     FROM storyboards s
     JOIN episodes e ON e.id = s.episode_id AND e.deleted_at IS NULL
     WHERE s.id = ? AND s.deleted_at IS NULL`
  ).get(sbId);
  if (!row) return null;

  const loadConfig = require('../config').loadConfig;
  const cfg = loadConfig();
  const drama = row.drama_id
    ? db.prepare('SELECT style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(row.drama_id)
    : null;
  const { resolvedStreamStyleFromDrama } = require('../utils/dramaStyleMerge');
  const finalStyle = resolvedStreamStyleFromDrama('', drama) || cfg?.style?.default_style || '';

  let dramaAspectRatio = null;
  try {
    if (drama?.metadata) {
      const meta = typeof drama.metadata === 'string' ? JSON.parse(drama.metadata) : drama.metadata;
      if (meta?.aspect_ratio) dramaAspectRatio = meta.aspect_ratio;
    }
  } catch (_) {}

  const videoRatio = dramaAspectRatio || cfg?.style?.default_video_ratio || '16:9';

  const videoPrompt = generateVideoPrompt(row, finalStyle, videoRatio);
  const now = new Date().toISOString();
  db.prepare('UPDATE storyboards SET video_prompt = ?, updated_at = ? WHERE id = ?').run(videoPrompt, now, sbId);

  if (log?.info) {
    log.info('[分镜] 已按最新规则重建 video_prompt', {
      id: sbId,
      len: videoPrompt.length,
    });
  }

  const storyboardService = require('./storyboardService');
  return storyboardService.getStoryboardById(db, sbId);
}

function copyStoryboardAssetLinks(db, fromSbId, toSbId) {
  const from = Number(fromSbId);
  const to = Number(toSbId);
  const now = new Date().toISOString();
  try {
    const chars = db.prepare('SELECT character_id FROM storyboard_characters WHERE storyboard_id = ?').all(from);
    const insC = db.prepare(
      'INSERT OR IGNORE INTO storyboard_characters (storyboard_id, character_id, created_at) VALUES (?, ?, ?)'
    );
    for (const c of chars) insC.run(to, c.character_id, now);
  } catch (_) {}
  try {
    const props = db.prepare('SELECT prop_id FROM storyboard_props WHERE storyboard_id = ?').all(from);
    const insP = db.prepare('INSERT OR IGNORE INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)');
    for (const p of props) insP.run(to, p.prop_id);
  } catch (_) {}
}

function durationForSplitSegment(type, text) {
  const w = charSpeechWeight(text);
  if (type === 'narration') return Math.min(12, Math.max(6, Math.round(w + 2)));
  return Math.min(10, Math.max(5, Math.round(w)));
}

function buildSplitPlansFromStoryboard(row) {
  const dialogueEntries = parseDialogueToEntries(row.dialogue);
  const narrationText = row.narration != null ? String(row.narration).trim() : '';
  const segmentCount = dialogueEntries.length + (narrationText ? 1 : 0);
  if (segmentCount < 2) {
    throw new Error('当前分镜仅有一段对白或旁白，无需拆镜');
  }
  if (dialogueEntries.length === 0 && narrationText) {
    throw new Error('仅有旁白无法按对白拆镜');
  }

  const allSpeakers = dialogueEntries.map((d) => d.speaker).filter(Boolean);
  const plans = [];

  for (const { speaker, text } of dialogueEntries) {
    const who = speaker || '角色';
    const others = allSpeakers.filter((n) => n && n !== who);
    const closed = others.length ? others.join('、') : '对方';
    const isReporter = /记者/.test(who) || who === '小雅';
    plans.push({
      type: 'dialogue',
      speaker: who,
      dialogue: `${who}：${text}`,
      narration: null,
      title: `${(row.title || '分镜').trim()}·${who}对白`,
      duration: durationForSplitSegment('dialogue', text),
      action: isReporter
        ? `采访场景，${who}面向对方发问，仅${who}开口说话，${closed}闭口聆听无口型。`
        : `镜头聚焦${who}，仅${who}开口对口型说话，${closed}全程闭口无口型。`,
      result: isReporter ? `${closed}保持静默聆听。` : `${who}完成台词，情绪鲜明。`,
      shot_type: isReporter ? row.shot_type || '中景' : '近景',
      movement: isReporter ? row.movement || '固定' : '推镜',
    });
  }

  if (narrationText) {
    const focus =
      inferPrimaryOnScreenCharacter(
        { action: row.action, result: row.result, title: row.title, dialogue: row.dialogue },
        allSpeakers
      ) || allSpeakers[allSpeakers.length - 1] || '角色';
    plans.push({
      type: 'narration',
      speaker: null,
      dialogue: null,
      narration: narrationText,
      title: `${(row.title || '分镜').trim()}·画外旁白`,
      duration: durationForSplitSegment('narration', narrationText),
      action: `${focus}在画面中保持静止，双唇闭合，无口型，听画外纪录片旁白。`,
      result: `${focus}表情维持强硬自信，无唇动。`,
      shot_type: '近景',
      movement: row.movement || '固定',
    });
  }

  return plans;
}

function persistSplitStoryboardRow(db, episodeId, storyboardNumber, baseRow, plan, now) {
  const info = db.prepare(
    `INSERT INTO storyboards (
      episode_id, scene_id, storyboard_number, title, description, layout_description,
      location, time, duration, dialogue, narration, action, result, atmosphere,
      image_prompt, characters, shot_type, angle, angle_h, angle_v, angle_s,
      movement, lighting_style, depth_of_field, segment_index, segment_title,
      creation_mode, universal_segment_text, link_tail_prev, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(
    episodeId,
    baseRow.scene_id ?? null,
    storyboardNumber,
    plan.title,
    baseRow.description ?? null,
    baseRow.layout_description ?? null,
    baseRow.location ?? null,
    baseRow.time ?? null,
    plan.duration,
    plan.dialogue,
    plan.narration,
    plan.action,
    plan.result,
    baseRow.atmosphere ?? null,
    baseRow.image_prompt ?? null,
    baseRow.characters ?? null,
    plan.shot_type ?? baseRow.shot_type ?? null,
    baseRow.angle ?? null,
    baseRow.angle_h ?? null,
    baseRow.angle_v ?? null,
    baseRow.angle_s ?? null,
    plan.movement ?? baseRow.movement ?? null,
    baseRow.lighting_style ?? null,
    baseRow.depth_of_field ?? null,
    baseRow.segment_index ?? null,
    baseRow.segment_title ?? null,
    baseRow.creation_mode === 'universal' ? 'universal' : 'classic',
    null,
    1,
    now,
    now
  );
  return info.lastInsertRowid;
}

function updateStoryboardAsSplitSegment(db, sbId, baseRow, plan, now) {
  db.prepare(
    `UPDATE storyboards SET
      title = ?, duration = ?, dialogue = ?, narration = ?, action = ?, result = ?,
      shot_type = ?, movement = ?, universal_segment_text = NULL,
      video_prompt = NULL, video_url = NULL, audio_local_path = NULL,
      narration_audio_local_path = NULL, status = 'pending', updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`
  ).run(
    plan.title,
    plan.duration,
    plan.dialogue,
    plan.narration,
    plan.action,
    plan.result,
    plan.shot_type ?? baseRow.shot_type ?? null,
    plan.movement ?? baseRow.movement ?? null,
    now,
    sbId
  );
}

/**
 * 按对白/旁白拆成多条分镜（每条仅一人说话或仅旁白），解决多角色同镜串音。
 * @returns {{ source_id, storyboard_ids, created_count, plans_summary }}
 */
function splitStoryboardByAudio(db, log, storyboardId) {
  const sbId = Number(storyboardId);
  if (!Number.isFinite(sbId) || sbId <= 0) throw new Error('无效的分镜 id');

  const row = db
    .prepare('SELECT * FROM storyboards WHERE id = ? AND deleted_at IS NULL')
    .get(sbId);
  if (!row) throw new Error('分镜不存在');

  const plans = buildSplitPlansFromStoryboard(row);
  const extraCount = plans.length - 1;
  const now = new Date().toISOString();
  const episodeId = row.episode_id;
  const baseNumber = Number(row.storyboard_number) || 0;

  if (extraCount > 0) {
    db.prepare(
      `UPDATE storyboards SET storyboard_number = storyboard_number + ?, updated_at = ?
       WHERE episode_id = ? AND storyboard_number > ? AND deleted_at IS NULL`
    ).run(extraCount, now, episodeId, baseNumber);
  }

  const storyboardIds = [];
  updateStoryboardAsSplitSegment(db, sbId, row, plans[0], now);
  storyboardIds.push(sbId);

  for (let i = 1; i < plans.length; i++) {
    const newNum = baseNumber + i;
    const newId = persistSplitStoryboardRow(db, episodeId, newNum, row, plans[i], now);
    copyStoryboardAssetLinks(db, sbId, newId);
    storyboardIds.push(newId);
  }

  for (const id of storyboardIds) {
    rebuildVideoPromptForStoryboard(db, log, id);
  }

  const summary = plans.map((p) => `${p.duration}s ${p.title}`).join('；');
  if (log?.info) {
    log.info('[分镜] 按对白拆镜完成', { source_id: sbId, storyboard_ids: storyboardIds, plans: summary });
  }

  const storyboardService = require('./storyboardService');
  return {
    source_id: sbId,
    storyboard_ids: storyboardIds,
    created_count: extraCount,
    plans_summary: summary,
    storyboards: storyboardIds.map((id) => storyboardService.getStoryboardById(db, id)),
  };
}

module.exports = {
  normalizeStoryboardShotNumber,
  dedupeStoryboardRowsByNumber,
  getStoryboardsForEpisode,
  generateStoryboard,
  listStoryboardScenes,
  applyBatchNumbering,
  buildBatchContinueBlock,
  checkScriptAlreadyCovered,
  extractCameraLanding,
  /** 与分镜入库时一致的「视频提示词」拼装（供经典模式润色等复用） */
  composeStoryboardVideoPrompt: generateVideoPrompt,
  composeStoryboardImagePrompt: generateImagePrompt,
  /** AI 分镜对象的入库字段计算（含角色造型注入，供测试与复用） */
  deriveStoryboardFieldsFromAi,
  /** 批量入库（与后台任务同一 deriveOpts 通道，供测试与复用） */
  saveStoryboards,
  /** 分镜提示词前清理剧本元信息（如“钩子类型：”） */
  stripStoryboardMeta,
  rebuildVideoPromptForStoryboard,
  splitStoryboardByAudio,
};
