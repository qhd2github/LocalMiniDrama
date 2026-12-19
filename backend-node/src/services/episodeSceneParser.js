/**
 * 叙事场次（Scene）解析工具。
 *
 * 定义：场次 = 一个地点 + 一段连续时间 + 连续动作。
 * 注意：这里解析的是“剧本场次”，不是 scenes 表里的“地点/场景参考图”。
 *
 * 本文件只做纯函数解析，不访问数据库、不调用 AI，方便单测。
 */

const TIME_WORDS = [
  '白天', '深夜', '凌晨', '清晨', '早晨', '上午', '下午', '傍晚', '黄昏',
  '夜晚', '日间', '夜间', '黎明', '日', '夜', '晨', '昏', '晚', '早', '午',
];
const INTERIOR_WORDS = ['内外景', '内景', '外景', '内外', '内', '外'];

const TIME_SET = new Set(TIME_WORDS);
const INTERIOR_SET = new Set(INTERIOR_WORDS);
const TIME_SCAN_RE = /(白天|深夜|凌晨|清晨|早晨|上午|下午|傍晚|黄昏|夜晚|日间|夜间|黎明|日|夜|晨|昏|晚|早|午)/;

const HEADING_RE = /^\s*(?:场\s*([0-9０-９]+|[零〇一二两三四五六七八九十百]+)|第\s*([0-9０-９]+|[零〇一二两三四五六七八九十百]+)\s*场|SCENE\s+([0-9０-９]+))(?:\s*[、.．:：\-—])?\s*(.*)$/i;

const TIME_JUMP_RE = /(片刻后|过了一会儿|不久后|稍后|半晌后|半个时辰后|一炷香后|次日|翌日|第二天|第二天清早|当夜|入夜后|夜深后|时间一转|时间跳转|若干年后|转眼间|转眼到了)/;

function normalizeScript(script) {
  return String(script == null ? '' : script)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
}

function toHalfWidthDigits(s) {
  return String(s || '').replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function chineseNumberToInt(text) {
  const s = toHalfWidthDigits(text).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const digits = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
    六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (!/^[零〇一二两三四五六七八九十百]+$/.test(s)) return null;
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (Object.prototype.hasOwnProperty.call(digits, ch)) {
      current = digits[ch];
    } else if (ch === '十') {
      if (current === 0) current = 1;
      total += current * 10;
      current = 0;
    } else if (ch === '百') {
      if (current === 0) current = 1;
      total += current * 100;
      current = 0;
    }
  }
  const result = total + current;
  return result > 0 ? result : null;
}

function splitMetaTokens(value) {
  return String(value || '')
    .replace(/[／/]/g, ' ')
    .split(/\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function isTimeOnlyToken(token) {
  return TIME_SET.has(token);
}

function isInteriorOnlyToken(token) {
  return INTERIOR_SET.has(token);
}

/**
 * 解析场次标题行中除场号以外的部分。
 * 支持：
 *   场1 【夜】·范家破院
 *   场1 【日】·【月面环形山废弃基地】
 *   场1 夜 内 范家破院
 */
function parseSceneMeta(rest) {
  const raw = String(rest || '').trim();
  const bracketValues = [];
  const bracketRe = /【([^】]*)】/g;
  let m;
  while ((m = bracketRe.exec(raw)) !== null) {
    const v = String(m[1] || '').trim();
    if (v) bracketValues.push(v);
  }

  let time = '';
  let location = '';
  const leftovers = raw.replace(/【[^】]*】/g, ' ');

  // 方括号内：全部由时间/内外景词组成 → 当时间；其余当地点。
  for (const value of bracketValues) {
    const tokens = splitMetaTokens(value);
    if (!tokens.length) continue;
    if (!time && tokens.every((t) => isTimeOnlyToken(t) || isInteriorOnlyToken(t))) {
      const t = tokens.find((x) => isTimeOnlyToken(x));
      if (t) {
        time = t;
        continue;
      }
    }
    if (!location) location = value;
  }

  // 方括号外：分隔符拆成 token，识别时间 / 内外景 / 地点。
  const tokens = leftovers
    .replace(/[·・•—–\-：:|｜]/g, ' ')
    .split(/\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const locationParts = [];
  for (const token of tokens) {
    if (!time && isTimeOnlyToken(token)) {
      time = token;
      continue;
    }
    if (isInteriorOnlyToken(token)) continue;
    locationParts.push(token);
  }
  if (!location && locationParts.length) location = locationParts.join(' ');

  // 括号里没有时间、但地点里写了“夜/日”这种带斜线的组合时，再兜底识别一次。
  if (!time) {
    const found = raw.match(TIME_SCAN_RE);
    if (found) time = found[1];
  }

  return { time, location, raw: raw };
}

function parseSceneHeadingLine(line) {
  const m = HEADING_RE.exec(String(line || ''));
  if (!m) return null;
  const numberToken = m[1] || m[2] || m[3] || '';
  const sceneNo = chineseNumberToInt(numberToken);
  if (!Number.isFinite(sceneNo) || sceneNo <= 0) return null;
  const meta = parseSceneMeta(m[4] || '');
  return {
    sceneNo,
    time: meta.time,
    location: meta.location,
    rawRest: meta.raw,
  };
}

function extractCharactersFromContent(content) {
  const m = String(content || '').match(/^\s*(?:人物|角色)\s*[：:]\s*(.+)$/m);
  if (!m) return [];
  const line = String(m[1] || '')
    .replace(/（[^）]*）|\([^)]*\)/g, ' ')
    .replace(/[。；;]$/g, ' ');
  const names = line
    .split(/[、,，;；/]|\s+/)
    .map((x) => x.trim())
    .filter((x) => x && x.length <= 24 && !/^(?:等|众|众人|群演|路人)$/.test(x));
  return [...new Set(names)];
}

/**
 * 有场号时：按场号拆出原始场次。
 * 每场保留 start_line / end_line / content，后续再按地点+时间合并成叙事场次。
 */
function parseHeadingScript(script) {
  const normalized = normalizeScript(script);
  const lines = normalized.split('\n');
  const headings = [];
  for (let i = 0; i < lines.length; i++) {
    const h = parseSceneHeadingLine(lines[i]);
    if (h) {
      headings.push({ ...h, lineIndex: i });
    }
  }
  if (!headings.length) return [];

  return headings.map((h, idx) => {
    const endIndex = (idx + 1 < headings.length ? headings[idx + 1].lineIndex : lines.length) - 1;
    const content = lines.slice(h.lineIndex + 1, endIndex + 1).join('\n').trim();
    return {
      scene_no: h.sceneNo,
      title: `原场${h.sceneNo}`,
      location: h.location,
      time: h.time,
      characters: extractCharactersFromContent(content),
      start_line: h.lineIndex + 1,
      end_line: endIndex + 1,
      content,
      summary: '',
    };
  });
}

function firstNonEmptyLines(content, n = 3) {
  return String(content || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, n)
    .join(' ');
}

/** 相邻原始场次是否可以合并为同一个叙事场次（同地点 + 同时间 + 开头没有时间跳转词）。 */
function shouldMergeAdjacentScenes(prev, next) {
  if (!prev || !next) return false;
  if (!prev.location || !next.location) return false;
  if (prev.location !== next.location) return false;
  if (!prev.time || !next.time || prev.time !== next.time) return false;
  const head = firstNonEmptyLines(next.content, 3);
  if (TIME_JUMP_RE.test(head)) return false;
  return true;
}

function uniqStrings(list) {
  const out = [];
  const seen = new Set();
  for (const x of list || []) {
    const s = String(x == null ? '' : x).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * 把原始场次按规则合并成叙事场次，同时保留原始场号作为镜组边界。
 * @param {Array} rawScenes
 * @param {{ mergeSamePlaceTime?: boolean }} [options]
 */
function buildNarrativeScenes(rawScenes, options = {}) {
  const raw = Array.isArray(rawScenes) ? rawScenes.filter(Boolean) : [];
  if (!raw.length) return [];
  const merge = options.mergeSamePlaceTime !== false;

  const groupsOfRaw = [];
  if (!merge) {
    for (const scene of raw) groupsOfRaw.push([scene]);
  } else {
    for (const scene of raw) {
      const last = groupsOfRaw[groupsOfRaw.length - 1];
      if (last && shouldMergeAdjacentScenes(last[last.length - 1], scene)) {
        last.push(scene);
      } else {
        groupsOfRaw.push([scene]);
      }
    }
  }

  return groupsOfRaw.map((rawGroup, idx) => {
    const characters = uniqStrings(rawGroup.flatMap((r) => Array.isArray(r.characters) ? r.characters : []));
    const location = rawGroup.map((r) => r.location).find(Boolean) || '';
    const time = rawGroup.map((r) => r.time).find(Boolean) || '';
    const title = location ? location : `场次 ${idx + 1}`;
    return {
      scene_no: idx + 1,
      title,
      location,
      time,
      characters,
      source_scene_numbers: rawGroup.map((r) => r.scene_no).filter((n) => Number.isFinite(Number(n))).map(Number),
      source_start_line: Math.min(...rawGroup.map((r) => Number(r.start_line) || 0).filter((n) => n > 0)),
      source_end_line: Math.max(...rawGroup.map((r) => Number(r.end_line) || 0)),
      summary: rawGroup.map((r) => r.summary).filter(Boolean).join(' ').trim(),
      groups: rawGroup.map((r, groupIndex) => ({
        group_index: groupIndex,
        title: r.title || `原场${r.scene_no}`,
        source_scene_numbers: [Number(r.scene_no)],
        source_start_line: Number(r.start_line) || null,
        source_end_line: Number(r.end_line) || null,
        characters: Array.isArray(r.characters) ? r.characters : [],
        summary: r.summary || '',
      })),
      content: rawGroup.map((r) => r.content || '').join('\n'),
    };
  });
}

/** 从整段剧本内容中抽取人物行（兜底用）。 */
function extractCharactersFromScript(script) {
  return extractCharactersFromContent(normalizeScript(script));
}

function buildSingleFallbackScene(script, title = '') {
  const normalized = normalizeScript(script);
  const lines = normalized.split('\n');
  return {
    scene_no: 1,
    title: title || '本集',
    location: '',
    time: '',
    characters: extractCharactersFromScript(normalized),
    source_scene_numbers: [],
    source_start_line: 1,
    source_end_line: Math.max(1, lines.length),
    summary: '',
    groups: [{
      group_index: 0,
      title: '本集',
      source_scene_numbers: [],
      source_start_line: 1,
      source_end_line: Math.max(1, lines.length),
      characters: extractCharactersFromScript(normalized),
      summary: '',
    }],
    content: normalized,
    parse_mode: 'single',
  };
}

/**
 * 校验 AI 拆场结果：行号合法、顺序正确、无重叠、所有非空行都被覆盖。
 * @param {any} aiOutput - 模型解析后的对象/数组
 * @param {string} script
 * @returns {{ ok: boolean, scenes?: Array, error?: string }}
 */
function normalizeAiSceneResult(aiOutput, script) {
  const normalized = normalizeScript(script);
  const lines = normalized.split('\n');
  const list = Array.isArray(aiOutput)
    ? aiOutput
    : (aiOutput && Array.isArray(aiOutput.scenes) ? aiOutput.scenes : []);
  if (!list.length) return { ok: false, error: 'AI 未返回场次' };
  const scenes = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i] || {};
    const start = Number(item.start_line);
    const end = Number(item.end_line);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines.length) {
      return { ok: false, error: `AI 场次 ${i + 1} 行号非法` };
    }
    const content = lines.slice(start - 1, end).join('\n').trim();
    const chars = Array.isArray(item.characters)
      ? uniqStrings(item.characters)
      : (typeof item.characters === 'string' ? uniqStrings(item.characters.split(/[、,，;；/\s]+/)) : []);
    scenes.push({
      scene_no: i + 1,
      title: String(item.title || '').trim() || `场次 ${i + 1}`,
      location: String(item.location || '').trim(),
      time: String(item.time || '').trim(),
      characters: chars.length ? chars : extractCharactersFromContent(content),
      start_line: start,
      end_line: end,
      content,
      summary: String(item.summary || '').trim(),
    });
  }

  scenes.sort((a, b) => a.start_line - b.start_line);
  let prevEnd = 0;
  for (const scene of scenes) {
    if (scene.start_line <= prevEnd) {
      return { ok: false, error: `AI 场次范围重叠：第 ${scene.scene_no} 场` };
    }
    prevEnd = scene.end_line;
  }
  const covered = new Array(lines.length + 1).fill(false);
  for (const scene of scenes) {
    for (let n = scene.start_line; n <= scene.end_line; n++) covered[n] = true;
  }
  const uncovered = [];
  for (let n = 1; n <= lines.length; n++) {
    if (lines[n - 1].trim() && !covered[n]) uncovered.push(n);
  }
  if (uncovered.length) {
    return { ok: false, error: `AI 拆场遗漏了第 ${uncovered.slice(0, 5).join('、')} 行${uncovered.length > 5 ? ' 等' : ''}` };
  }
  return { ok: true, scenes };
}

module.exports = {
  TIME_WORDS,
  INTERIOR_WORDS,
  normalizeScript,
  chineseNumberToInt,
  parseSceneMeta,
  parseSceneHeadingLine,
  extractCharactersFromContent,
  extractCharactersFromScript,
  parseHeadingScript,
  buildNarrativeScenes,
  buildSingleFallbackScene,
  normalizeAiSceneResult,
  shouldMergeAdjacentScenes,
};
