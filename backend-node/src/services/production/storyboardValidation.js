const { sha256 } = require('./hash');

const MIN_SHOT_DURATION_SEC = 4;
const MAX_SHOT_DURATION_SEC = 15;
const DIALOGUE_CHARS_PER_SEC = 4.5;
const TARGET_DURATION_TOLERANCE_RATIO = 0.1;
const TARGET_COUNT_TOLERANCE_RATIO = 0.2;

const META_SPEAKERS = new Set([
  '旁白', '画外音', '字幕', 'narrator', 'narration', 'vo', 'voice over', 'voice-over', 'n/a',
]);

function round1(value) {
  return Math.round(Number(value) * 10) / 10;
}

function visibleLength(text) {
  return [...String(text || '').replace(/\s+/g, '')].length;
}

function stripQuotes(text) {
  return String(text || '').replace(/^["“”'‘’]+|["“”'‘’]+$/g, '');
}

/**
 * 对白覆盖比较用的归一化：去舞台提示、引号、空白和标点。
 * 只用于确认“剧本台词是否进了分镜”，不用于改写或展示。
 */
function normalizeSpokenText(text) {
  return String(text || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .toLowerCase();
}

function cleanName(value) {
  return String(value || '')
    .replace(/^[\s【\[(（]+|[\s】\])）]+$/g, '')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .trim();
}

function normalizeSpeaker(value) {
  return cleanName(String(value || '').replace(/\s*[（(][^）)]*[）)]\s*$/, ''));
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

/** 解析分镜里的角色引用（可能是 id、{id,name} 或姓名） */
function normalizeCharacterRefs(raw) {
  const list = Array.isArray(raw) ? raw : parseJsonArray(raw);
  const refs = [];
  for (const item of list) {
    if (item == null) continue;
    if (typeof item === 'object') {
      const idNum = Number(item.id);
      const name = cleanName(item.name);
      if (Number.isFinite(idNum) && idNum > 0) refs.push({ id: idNum, name: name || null });
      else if (name) refs.push({ id: null, name });
      continue;
    }
    const text = String(item).trim();
    if (/^\d+$/.test(text)) {
      refs.push({ id: Number(text), name: null });
    } else if (text) {
      refs.push({ id: null, name: cleanName(text) });
    }
  }
  return refs;
}

/**
 * 解析分镜对白。现有数据形如：
 * 柳氏（声音发颤）："你……要杀我？"
 * 旁白：……
 * 多行对白逐行解析；无说话人前缀的行接到上一条。
 */
function parseDialogueEntries(dialogue) {
  const lines = String(dialogue || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const entries = [];

  for (const line of lines) {
    const colonIndex = line.search(/[：:]/);
    if (colonIndex > 0) {
      const speaker = normalizeSpeaker(line.slice(0, colonIndex));
      const text = line.slice(colonIndex + 1).trim();
      if (speaker && text && speaker.length <= 40) {
        entries.push({ speaker, text });
        continue;
      }
    }
    if (entries.length > 0) {
      entries[entries.length - 1].text += line;
    } else {
      entries.push({ speaker: null, text: line });
    }
  }

  return entries.map((entry) => ({
    speaker: entry.speaker,
    text: entry.text,
    chars: visibleLength(stripQuotes(entry.text)),
  }));
}

function buildAssetMaps(assets) {
  const safeAssets = assets || {};
  const characters = Array.isArray(safeAssets.characters) ? safeAssets.characters : [];
  const scenes = Array.isArray(safeAssets.scenes) ? safeAssets.scenes : [];
  const props = Array.isArray(safeAssets.props) ? safeAssets.props : [];
  return {
    characters,
    scenes,
    props,
    characterById: new Map(characters.map((item) => [Number(item.id), item])),
    characterByName: new Map(characters.map((item) => [cleanName(item.name), item])),
    sceneById: new Map(scenes.map((item) => [Number(item.id), item])),
    propById: new Map(props.map((item) => [Number(item.id), item])),
  };
}

function sceneMatchesLocation(scene, location) {
  const a = cleanName(scene?.location);
  const b = cleanName(location);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

/**
 * 分镜确定性校验。只检查结构与资产引用，不判断剧情/审美的好坏；
 * 告警会显示在分镜审批页，供人决定是否让流程继续。
 */
function validateStoryboards(storyboards, assets, options = {}) {
  const list = Array.isArray(storyboards) ? storyboards : [];
  const maps = buildAssetMaps(assets);
  const minDurationSec = Number(options.minDurationSec) > 0 ? Number(options.minDurationSec) : MIN_SHOT_DURATION_SEC;
  const maxDurationSec = Number(options.maxDurationSec) > 0 ? Number(options.maxDurationSec) : MAX_SHOT_DURATION_SEC;
  const charsPerSec = Number(options.dialogueCharsPerSec) > 0 ? Number(options.dialogueCharsPerSec) : DIALOGUE_CHARS_PER_SEC;
  const targetDurationSec = Number(options.targetDurationSec) > 0 ? Number(options.targetDurationSec) : null;
  const targetShotCount = Number(options.targetShotCount) > 0 ? Math.floor(Number(options.targetShotCount)) : null;
  const scriptDialogueLines = Array.isArray(options.scriptDialogueLines)
    ? options.scriptDialogueLines
    : null;

  const warnings = [];
  const warn = (code, message, extra = {}) => warnings.push({ code, message, ...extra });
  const warnShot = (storyboard, code, message, extra = {}) => {
    warnings.push({
      code,
      message,
      storyboard_id: storyboard?.id ?? null,
      storyboard_number: Number(storyboard?.storyboard_number) || 0,
      ...extra,
    });
  };

  if (list.length === 0) {
    warn('STORYBOARD_EMPTY', '本集没有任何分镜，无法进入后续生成');
  }

  if (targetShotCount != null && list.length > 0) {
    const minCount = targetShotCount * (1 - TARGET_COUNT_TOLERANCE_RATIO);
    const maxCount = targetShotCount * (1 + TARGET_COUNT_TOLERANCE_RATIO);
    if (list.length < minCount || list.length > maxCount) {
      warn(
        'STORYBOARD_COUNT_DEVIATION',
        `目标约 ${targetShotCount} 个分镜（允许 ±${Math.round(TARGET_COUNT_TOLERANCE_RATIO * 100)}%），实际 ${list.length} 个`,
        { target_shot_count: targetShotCount, actual_shot_count: list.length }
      );
    }
  }

  const numberCounts = new Map();
  for (const sb of list) {
    const num = Number(sb.storyboard_number);
    if (!Number.isInteger(num) || num <= 0) {
      warnShot(sb, 'STORYBOARD_NUMBER_INVALID', '分镜缺少有效的镜号');
      continue;
    }
    numberCounts.set(num, (numberCounts.get(num) || 0) + 1);
  }
  const duplicated = [...numberCounts.entries()].filter(([, count]) => count > 1).map(([num]) => num);
  if (duplicated.length > 0) {
    warn('STORYBOARD_NUMBER_DUPLICATE', `存在重复镜号：${duplicated.join('、')}`, { numbers: duplicated });
  }
  const validNumbers = [...numberCounts.keys()].sort((a, b) => a - b);
  if (validNumbers.length > 0) {
    const maxNumber = validNumbers[validNumbers.length - 1];
    const missing = [];
    for (let i = 1; i <= maxNumber; i += 1) {
      if (!numberCounts.has(i)) missing.push(i);
    }
    if (missing.length > 0) {
      warn('STORYBOARD_NUMBER_GAP', `镜号不连续，缺少：${missing.join('、')}`, { missing });
    }
  }

  let totalDuration = 0;
  const storyboardDialogueParts = [];
  for (const sb of list) {
    const shotNo = Number(sb.storyboard_number) || 0;
    const duration = Number(sb.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      warnShot(sb, 'STORYBOARD_DURATION_INVALID', `分镜 ${shotNo} 缺少有效时长`);
    } else {
      totalDuration += duration;
      if (duration < minDurationSec || duration > maxDurationSec) {
        warnShot(
          sb,
          'STORYBOARD_DURATION_OUT_OF_RANGE',
          `分镜 ${shotNo} 时长为 ${duration} 秒，不在 ${minDurationSec}–${maxDurationSec} 秒范围内`,
          { duration_sec: duration, min_duration_sec: minDurationSec, max_duration_sec: maxDurationSec }
        );
      }
    }

    const action = String(sb.action || '').trim();
    const dialogue = String(sb.dialogue || '').trim();
    const narration = String(sb.narration || '').trim();
    if (!action && !dialogue && !narration) {
      warnShot(sb, 'STORYBOARD_CONTENT_EMPTY', `分镜 ${shotNo} 没有动作、对白或旁白`);
    }
    if (!String(sb.image_prompt || '').trim()) {
      warnShot(sb, 'STORYBOARD_IMAGE_PROMPT_MISSING', `分镜 ${shotNo} 缺少图片提示词`);
    }
    if (!String(sb.video_prompt || '').trim()) {
      warnShot(sb, 'STORYBOARD_VIDEO_PROMPT_MISSING', `分镜 ${shotNo} 缺少视频提示词`);
    }
    if (String(sb.creation_mode || 'classic') === 'universal' && !String(sb.universal_segment_text || '').trim()) {
      warnShot(sb, 'STORYBOARD_UNIVERSAL_TEXT_MISSING', `分镜 ${shotNo} 是全能模式但缺少 universal_segment_text`);
    }

    const charRefs = normalizeCharacterRefs(sb.characters);
    const shotCharacterNames = new Set();
    for (const ref of charRefs) {
      let character = null;
      if (ref.id != null) {
        character = maps.characterById.get(ref.id) || null;
        if (!character) {
          warnShot(sb, 'STORYBOARD_CHARACTER_REF_INVALID', `分镜 ${shotNo} 引用了不存在的角色 id=${ref.id}`, {
            character_id: ref.id,
          });
        }
      }
      if (ref.name) {
        const byName = maps.characterByName.get(ref.name) || null;
        if (!character && !byName) {
          warnShot(sb, 'STORYBOARD_CHARACTER_REF_INVALID', `分镜 ${shotNo} 引用了不存在的角色「${ref.name}」`, {
            character_name: ref.name,
          });
        }
        if (!character && byName) character = byName;
      }
      const name = cleanName(character?.name || ref.name);
      if (name) shotCharacterNames.add(name);
    }

    const dialogueEntries = parseDialogueEntries(dialogue);
    for (const entry of dialogueEntries) {
      storyboardDialogueParts.push(entry.text);
    }
    const seenSpeakers = new Set();
    for (const entry of dialogueEntries) {
      const speaker = cleanName(entry.speaker);
      if (!speaker || META_SPEAKERS.has(speaker.toLowerCase())) continue;
      if (seenSpeakers.has(speaker)) continue;
      seenSpeakers.add(speaker);
      if (!maps.characterByName.has(speaker)) {
        warnShot(sb, 'STORYBOARD_DIALOGUE_SPEAKER_NOT_EXTRACTED', `分镜 ${shotNo} 的说话人「${speaker}」没有提取为角色`, {
          speaker,
        });
      } else if (!shotCharacterNames.has(speaker)) {
        warnShot(sb, 'STORYBOARD_SPEAKER_NOT_IN_SHOT', `分镜 ${shotNo} 的说话人「${speaker}」未包含在本镜角色引用中`, {
          speaker,
        });
      }
    }

    const speechChars = dialogueEntries.reduce((sum, entry) => sum + entry.chars, 0)
      + visibleLength(stripQuotes(narration));
    const estimatedSpeechSec = round1(speechChars / charsPerSec);
    if (Number.isFinite(duration) && duration > 0 && estimatedSpeechSec > duration + 0.5) {
      warnShot(
        sb,
        'STORYBOARD_DIALOGUE_TOO_LONG',
        `分镜 ${shotNo} 的对白/旁白约 ${speechChars} 字，按 ${charsPerSec} 字/秒估算需 ${estimatedSpeechSec} 秒，超过本镜 ${duration} 秒`,
        { speech_chars: speechChars, estimated_speech_sec: estimatedSpeechSec, duration_sec: duration }
      );
    }

    const sceneId = Number(sb.scene_id);
    if (Number.isFinite(sceneId) && sceneId > 0) {
      if (!maps.sceneById.has(sceneId)) {
        warnShot(sb, 'STORYBOARD_SCENE_REF_INVALID', `分镜 ${shotNo} 引用了不存在的场景 id=${sceneId}`, {
          scene_id: sceneId,
        });
      }
    } else {
      const location = cleanName(sb.location);
      if (!location) {
        warnShot(sb, 'STORYBOARD_SCENE_MISSING', `分镜 ${shotNo} 没有场景引用`);
      } else {
        const matched = maps.scenes
          .filter((scene) => sceneMatchesLocation(scene, location))
          .sort((a, b) => cleanName(b.location).length - cleanName(a.location).length)[0];
        if (matched) {
          warnShot(
            sb,
            'STORYBOARD_SCENE_NOT_LINKED',
            `分镜 ${shotNo} 的地点「${location}」能匹配场景「${matched.location}」，但 scene_id 为空`,
            { location, matched_scene_id: matched.id, matched_location: matched.location || '' }
          );
        } else {
          warnShot(sb, 'STORYBOARD_SCENE_NOT_EXTRACTED', `分镜 ${shotNo} 的地点「${location}」没有匹配到已提取场景`, {
            location,
          });
        }
      }
    }

    const propRefs = Array.isArray(sb.prop_ids) ? sb.prop_ids : (Array.isArray(sb.props) ? sb.props : []);
    for (const item of propRefs) {
      const propId = Number(typeof item === 'object' && item != null ? item.id : item);
      if (!Number.isFinite(propId) || propId <= 0 || !maps.propById.has(propId)) {
        warnShot(sb, 'STORYBOARD_PROP_REF_INVALID', `分镜 ${shotNo} 引用了不存在的道具 id=${Number.isFinite(propId) ? propId : item}`, {
          prop_id: Number.isFinite(propId) ? propId : null,
        });
      }
    }
  }

  const roundedTotal = round1(totalDuration);
  let dialogueCoverage = null;
  if (scriptDialogueLines) {
    const haystack = normalizeSpokenText(storyboardDialogueParts.join('\n'));
    const nonEmptyLines = scriptDialogueLines.filter((line) => normalizeSpokenText(line && line.text));
    const missingDialogue = [];
    for (const line of nonEmptyLines) {
      const normalized = normalizeSpokenText(line.text);
      if (!normalized || haystack.includes(normalized)) continue;
      missingDialogue.push({
        scene_number: line.scene_number ?? null,
        speaker: line.speaker || null,
        text: line.text,
      });
    }
    dialogueCoverage = {
      total: nonEmptyLines.length,
      matched: nonEmptyLines.length - missingDialogue.length,
      missing_dialogue: missingDialogue,
    };
    if (missingDialogue.length > 0) {
      const preview = missingDialogue
        .slice(0, 3)
        .map((item) => `${item.speaker ? `${item.speaker}：` : ''}${item.text}`)
        .join('；');
      warn(
        'STORYBOARD_SCRIPT_DIALOGUE_MISSING',
        `剧本有 ${missingDialogue.length} 句对白没有在分镜 dialogue 中逐字出现：${preview}${missingDialogue.length > 3 ? ' 等' : ''}`,
        { missing_dialogue: missingDialogue }
      );
    }
  }

  let durationDeviationSec = null;
  if (targetDurationSec != null && list.length > 0) {
    durationDeviationSec = round1(roundedTotal - targetDurationSec);
    const tolerance = targetDurationSec * TARGET_DURATION_TOLERANCE_RATIO;
    if (Math.abs(durationDeviationSec) > tolerance) {
      warn(
        'STORYBOARD_TOTAL_DURATION_DEVIATION',
        `分镜计划总时长约 ${roundedTotal} 秒，与目标 ${targetDurationSec} 秒相差 ${durationDeviationSec} 秒（允许 ±${round1(tolerance)} 秒）`,
        { total_duration_sec: roundedTotal, target_duration_sec: targetDurationSec, deviation_sec: durationDeviationSec }
      );
    }
  }

  return {
    count: list.length,
    total_duration_sec: roundedTotal,
    target_duration_sec: targetDurationSec,
    target_storyboard_count: targetShotCount,
    duration_deviation_sec: durationDeviationSec,
    dialogue_coverage: dialogueCoverage,
    warnings,
  };
}

/**
 * 读取分镜原始行（保留重复镜号，便于校验）并附上 storyboard_props 关联。
 * 与 episodeStoryboardService.getStoryboardsForEpisode 不同，这里不做去重。
 */
function loadStoryboardRows(db, episodeId) {
  const rows = db.prepare(
    `SELECT id, episode_id, scene_id, storyboard_number, title, description, location, time,
            duration, dialogue, narration, action, result, atmosphere, emotion, emotion_intensity,
            layout_description, image_prompt, video_prompt,
            characters, shot_type, angle, angle_h, angle_v, angle_s, movement,
            segment_index, segment_title, creation_mode, universal_segment_text
     FROM storyboards
     WHERE episode_id = ? AND deleted_at IS NULL
     ORDER BY storyboard_number ASC, id ASC`
  ).all(Number(episodeId));
  if (rows.length === 0) return [];

  const propRows = db.prepare(
    `SELECT sp.storyboard_id, sp.prop_id
     FROM storyboard_props sp
     WHERE sp.storyboard_id IN (${rows.map(() => '?').join(',')})
     ORDER BY sp.storyboard_id ASC, sp.prop_id ASC`
  ).all(...rows.map((row) => row.id));
  const propsByStoryboard = new Map();
  for (const prop of propRows) {
    const sid = Number(prop.storyboard_id);
    if (!propsByStoryboard.has(sid)) propsByStoryboard.set(sid, []);
    propsByStoryboard.get(sid).push(Number(prop.prop_id));
  }

  return rows.map((row) => ({
    ...row,
    characters: parseJsonArray(row.characters),
    prop_ids: propsByStoryboard.get(Number(row.id)) || [],
  }));
}

/**
 * 分镜产出的内容指纹：编辑器里改台词、动作、景别、场景/角色/道具引用，
 * 审批都会失效；状态、封面图、视频 URL 等生成产物字段不参与。
 */
function fingerprintStoryboards(db, episodeId) {
  const episode = db.prepare(
    'SELECT id, episode_number, title FROM episodes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(episodeId));
  if (!episode) return null;
  const rows = loadStoryboardRows(db, episodeId);
  if (rows.length === 0) return null;

  return sha256({
    episode: {
      id: episode.id,
      episode_number: episode.episode_number,
      title: episode.title || '',
    },
    storyboards: rows.map((row) => ({
      storyboard_number: Number(row.storyboard_number) || 0,
      scene_id: row.scene_id == null ? null : Number(row.scene_id),
      title: row.title ?? '',
      description: row.description ?? '',
      location: row.location ?? '',
      time: row.time ?? '',
      duration: row.duration == null ? null : Number(row.duration),
      dialogue: row.dialogue ?? '',
      narration: row.narration ?? '',
      action: row.action ?? '',
      result: row.result ?? '',
      atmosphere: row.atmosphere ?? '',
      emotion: row.emotion ?? '',
      emotion_intensity: row.emotion_intensity == null ? null : Number(row.emotion_intensity),
      layout_description: row.layout_description ?? '',
      image_prompt: row.image_prompt ?? '',
      video_prompt: row.video_prompt ?? '',
      characters: row.characters,
      prop_ids: row.prop_ids,
      shot_type: row.shot_type ?? '',
      angle: row.angle ?? '',
      angle_h: row.angle_h ?? '',
      angle_v: row.angle_v ?? '',
      angle_s: row.angle_s ?? '',
      movement: row.movement ?? '',
      segment_index: row.segment_index == null ? 0 : Number(row.segment_index),
      segment_title: row.segment_title ?? '',
      creation_mode: row.creation_mode === 'universal' ? 'universal' : 'classic',
      universal_segment_text: row.universal_segment_text ?? '',
    })),
  });
}

module.exports = {
  MIN_SHOT_DURATION_SEC,
  MAX_SHOT_DURATION_SEC,
  DIALOGUE_CHARS_PER_SEC,
  validateStoryboards,
  parseDialogueEntries,
  normalizeSpokenText,
  normalizeCharacterRefs,
  loadStoryboardRows,
  fingerprintStoryboards,
};
