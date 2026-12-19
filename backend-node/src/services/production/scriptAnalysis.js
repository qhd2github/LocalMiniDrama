const { sha256 } = require('./hash');

const META_SPEAKERS = new Set([
  '旁白', '画外音', '字幕', 'narrator', 'narration', 'vo', 'voice over', 'voice-over', 'n/a',
]);

const META_CAST_VALUES = new Set(['', '谁', 'who', '无', 'none', 'n/a', '-', '—']);

const TARGET_DURATION_MIN_SEC = 90;
const TARGET_DURATION_MAX_SEC = 120;

function visibleLength(text) {
  return [...String(text || '').replace(/\s+/g, '')].length;
}

function cleanNamePart(value) {
  return String(value || '')
    .replace(/^[\s【\[(（]+|[\s】\])）]+$/g, '')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .trim();
}

function parseCastNames(text) {
  const cleaned = cleanNamePart(text);
  if (META_CAST_VALUES.has(cleaned.toLowerCase())) return [];
  return cleaned
    .split(/[、,，\s]+/)
    .map(cleanNamePart)
    .filter((name) => name && !META_CAST_VALUES.has(name.toLowerCase()));
}

function normalizeLocation(value) {
  return cleanNamePart(String(value || '')
    .replace(/^[·•|:：\s—–-]+/, '')
    .replace(/[·•|:：\s—–-]+$/, ''));
}

function parseSceneHeading(line) {
  let match = line.match(/^场\s*(\d+)\s*(.*)$/);
  if (!match) match = line.match(/^Scene\s+(\d+)\b\s*[:：.-]?\s*(.*)$/i);
  if (!match) return null;

  const number = Number(match[1]);
  const rest = String(match[2] || '').trim();
  const bracketParts = [...rest.matchAll(/【([^】]+)】/g)].map((m) => cleanNamePart(m[1])).filter(Boolean);
  const withoutBrackets = rest.replace(/【[^】]+】/g, ' ').trim();
  let time = '';
  let location = '';

  if (bracketParts.length > 0) {
    time = bracketParts[0];
    location = bracketParts.length > 1 ? bracketParts.slice(1).join(' ') : withoutBrackets;
  } else {
    const separatorMatch = rest.match(/^(.+?)\s*[·•|]\s*(.+)$/);
    if (separatorMatch) {
      time = cleanNamePart(separatorMatch[1]);
      location = cleanNamePart(separatorMatch[2]);
    } else {
      const hyphenMatch = rest.match(/^(.+?)\s+[—–-]\s+(.+)$/);
      if (hyphenMatch) {
        time = cleanNamePart(hyphenMatch[1]);
        location = cleanNamePart(hyphenMatch[2]);
      } else {
        location = rest;
      }
    }
  }

  return {
    number,
    rest,
    time: cleanNamePart(time),
    location: normalizeLocation(location || withoutBrackets || rest),
  };
}

function isHookLine(line) {
  return /^(?:钩子类型|Hook\s*type|Hook)\s*[：:]/i.test(line);
}

function isCastLine(line) {
  return /^(?:人物|Characters)\s*[：:]/i.test(line);
}

/**
 * 解析扩写得到的剧本正文，产出下游资产/分镜校验所需的结构化信息。
 * 只做确定性的文本结构检查，不做语义判断。
 */
function analyzeScript(scriptText, options = {}) {
  const text = String(scriptText || '');
  const minDurationSec = options.minDurationSec ?? TARGET_DURATION_MIN_SEC;
  const maxDurationSec = options.maxDurationSec ?? TARGET_DURATION_MAX_SEC;
  const warnings = [];
  const scenes = [];
  let current = null;
  let hookType = null;
  let actionCharsTotal = 0;
  let actionLinesTotal = 0;
  let dialogueCharsTotal = 0;
  let dialogueLinesTotal = 0;
  let unparsedDialogueLineCount = 0;
  const dialogueLines = [];
  const allCastNames = new Set();
  const allSpeakers = new Set();

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const heading = parseSceneHeading(line);
    if (heading) {
      current = {
        number: heading.number,
        heading: line,
        time: heading.time,
        location: heading.location,
        cast: [],
        hasCastLine: false,
        speakers: [],
        _speakerSet: new Set(),
        dialogueChars: 0,
        dialogueLines: 0,
        actionChars: 0,
        actionLines: 0,
      };
      scenes.push(current);
      continue;
    }

    if (isCastLine(line)) {
      if (!current) continue;
      const castText = line.replace(/^(?:人物|Characters)\s*[：:]/i, '');
      const names = parseCastNames(castText);
      current.hasCastLine = true;
      current.cast = names;
      for (const name of names) allCastNames.add(name);
      continue;
    }

    if (isHookLine(line)) {
      const match = line.match(/^(?:钩子类型|Hook\s*type|Hook)\s*[：:]\s*(.+)$/i);
      hookType = match ? cleanNamePart(match[1]) : '';
      continue;
    }

    if (/^[△▲]/.test(line)) {
      const actionText = line.replace(/^[△▲]\s*/, '');
      const chars = visibleLength(actionText);
      actionCharsTotal += chars;
      actionLinesTotal += 1;
      if (current) {
        current.actionChars += chars;
        current.actionLines += 1;
      }
      continue;
    }

    // 角色：台词（中文/英文都适用）
    const dialogue = line.match(/^([^：:\s△▲].{0,30}?)[：:]\s*(.+)$/);
    if (dialogue) {
      const speaker = cleanNamePart(dialogue[1]);
      const content = dialogue[2].trim();
      if (!speaker || !content) continue;
      if (META_SPEAKERS.has(speaker.toLowerCase())) continue;
      allSpeakers.add(speaker);
      dialogueLines.push({
        scene_number: current ? current.number : null,
        speaker,
        text: content,
      });
      const chars = visibleLength(content.replace(/^["“”'‘’]+|["“”'‘’]+$/g, ''));
      dialogueCharsTotal += chars;
      dialogueLinesTotal += 1;
      if (current) {
        if (!current._speakerSet.has(speaker)) {
          current._speakerSet.add(speaker);
          current.speakers.push(speaker);
        }
        current.dialogueChars += chars;
        current.dialogueLines += 1;
      }
      continue;
    }

    // 可能是漏写的台词；统计为无法解析，避免静默丢掉篇幅
    if (!/^(场|Scene)\b/i.test(line)) unparsedDialogueLineCount += 1;
  }

  for (const scene of scenes) {
    delete scene._speakerSet;
    if (scene.hasCastLine) {
      const missingSpeakers = scene.speakers.filter((speaker) => !scene.cast.includes(speaker));
      if (missingSpeakers.length > 0) {
        warnings.push({
          code: 'SCRIPT_CAST_MISSING_SPEAKER',
          message: `场${scene.number}的「人物」行未列出说话人：${missingSpeakers.join('、')}`,
          scene_number: scene.number,
          speakers: missingSpeakers,
        });
      }
    } else if (scene.dialogueLines > 0 || scene.actionLines > 0) {
      warnings.push({
        code: 'SCRIPT_CAST_LINE_MISSING',
        message: `场${scene.number}缺少「人物」行`,
        scene_number: scene.number,
      });
    }
  }

  if (!hookType) {
    warnings.push({ code: 'SCRIPT_HOOK_MISSING', message: '剧本末尾缺少「钩子类型：身份/情感/认知」' });
  }
  if (scenes.length === 0) {
    warnings.push({ code: 'SCRIPT_NO_SCENES', message: '剧本中没有解析到「场N」场次头' });
  }

  const estimatedDurationSec = Math.round(
    ((dialogueCharsTotal / 4.5) + (actionCharsTotal / 12)) * 10
  ) / 10;
  if (estimatedDurationSec > 0 && (estimatedDurationSec < minDurationSec || estimatedDurationSec > maxDurationSec)) {
    warnings.push({
      code: 'SCRIPT_DURATION_OUT_OF_RANGE',
      message: `按对白约 4.5 字/秒、动作约 12 字/秒估算，本集约 ${estimatedDurationSec} 秒，超出 ${minDurationSec}–${maxDurationSec} 秒目标区间`,
      estimated_duration_sec: estimatedDurationSec,
    });
  }

  return {
    scenes: scenes.map((scene) => ({
      number: scene.number,
      heading: scene.heading,
      time: scene.time,
      location: scene.location,
      cast: scene.cast,
      speakers: scene.speakers,
      has_cast_line: scene.hasCastLine,
      dialogue_chars: scene.dialogueChars,
      dialogue_lines: scene.dialogueLines,
      action_chars: scene.actionChars,
      action_lines: scene.actionLines,
    })),
    hook_type: hookType,
    speakers: [...allSpeakers],
    dialogue_lines: dialogueLines,
    cast_names: [...allCastNames],
    required_character_names: [...new Set([...allCastNames, ...allSpeakers])],
    stats: {
      scenes: scenes.length,
      action_lines: actionLinesTotal,
      action_chars: actionCharsTotal,
      dialogue_lines: dialogueLinesTotal,
      dialogue_chars: dialogueCharsTotal,
      total_chars: text.length,
      estimated_duration_sec: estimatedDurationSec,
      unparsed_lines: unparsedDialogueLineCount,
    },
    warnings,
  };
}

function listScriptEpisodes(db, dramaId) {
  return db.prepare(
    `SELECT id, episode_number, title, script_content
     FROM episodes
     WHERE drama_id = ? AND deleted_at IS NULL
     ORDER BY episode_number ASC, id ASC`
  ).all(Number(dramaId)).map((row) => ({
    ...row,
    script_content: row.script_content ?? '',
  }));
}

/**
 * 剧本输出指纹：只包含会进入下游的剧本内容与集信息，不含 updated_at 之类噪声。
 * 没有分集时返回 null（由调用方决定是冲突还是未生成）。
 */
function fingerprintScript(db, dramaId) {
  const episodes = listScriptEpisodes(db, dramaId);
  if (!episodes.length) return null;
  return sha256(episodes.map((ep) => [ep.id, ep.episode_number, ep.title || '', ep.script_content]));
}

module.exports = {
  analyzeScript,
  fingerprintScript,
  listScriptEpisodes,
  parseSceneHeading,
  parseCastNames,
  META_SPEAKERS,
};
