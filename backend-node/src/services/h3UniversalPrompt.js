'use strict';

/**
 * 「全能片段文案」→ MiniMax H3 结构化提示词。
 *
 * 项目里的全能模式（Seedance / 可灵 Omni 风格）用：
 *   - `@图片1` / `@图片2` 指参考图
 *   - `由以下 M 个分镜…` + `分镜1：3秒：…` 行
 *   - 台词直接写在文本里
 * H3 参考节点（ZealmanH3PickReferenceMedia.prompt）要的是 JSON：
 *   { subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music }
 * 其中参考图用 `<Picture N>` / `<Subject N>`，镜头时间轴用 `[Shot N] At 00:03.000`，对白用 `<d>[Chinese] …</d>`。
 */

const SHOT_LINE_RE = /^\s*(?:分镜|镜头|镜号|镜)\s*([0-9零一二三四五六七八九十百]+)\s*[:：]\s*(?:([0-9]+(?:\.[0-9]+)?)\s*秒|([0-9]+(?:\.[0-9]+)?)\s*s(?:ec)?)?\s*[:：]?\s*([\s\S]*)$/i;
const SHOT_BRACKET_RE = /\[Shot\s*(\d+)\]\s*(?:At\s*([0-9:.]+))?[,\s]*([\s\S]*)/i;
const DIALOGUE_RE = /(?:台词|对白|旁白|独白|画外音)\s*[:：]\s*([\s\S]+)$/;
const SOUNDSCAPE_RE = /^\s*(?:音效|环境音|声音设计|配乐)\s*[:：]\s*([\s\S]+)$/;

const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function cnNumber(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  if (s.length === 2 && s[0] === '十') return 10 + (CN_DIGITS[s[1]] || 0);
  if (s.length === 2 && s[1] === '十') return (CN_DIGITS[s[0]] || 0) * 10;
  if (s.length === 3 && s[1] === '十') return (CN_DIGITS[s[0]] || 0) * 10 + (CN_DIGITS[s[2]] || 0);
  return CN_DIGITS[s] != null ? CN_DIGITS[s] : null;
}

/** 00:03.000 形式的绝对时间码 */
function timecode(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) * 1000) / 1000);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

/** 解析 @图片N → <Picture N>（N 超出参考图数量时保留原文并给出警告） */
function replacePictureRefs(text, refCount, warnings) {
  return String(text || '').replace(/@\s*图\s*片\s*(\d+)/g, (m, n) => {
    const idx = Number(n);
    if (Number.isFinite(idx) && idx >= 1 && (refCount <= 0 || idx <= refCount)) return `<Picture ${idx}>`;
    warnings.push(`@图片${n} 超出参考图数量（共 ${refCount} 张），已保留原文`);
    return m;
  });
}

/**
 * 去掉「装饰性引号」：贴纸文字、拟声词（"旧物"、"啪"、"咔"）不是台词。
 * H3 是音视频联合生成，正文里带引号的短片段很容易被当成台词念出来/对口型。
 * 只有当引号前 12 个字内出现「说/道/喊/问/答/嗓音/台词/对白/念」时才保留（那是真台词）。
 */
const QUOTE_RE = /["“]([^"”\n]{1,8})["”]/g;
const SPEAK_BEFORE_RE = /(?:说|道|喊|问|答|骂|吼|念|嘟囔|低语|嗓音|台词|对白|旁白)\s*[:：]?\s*$/;

function stripDecorativeQuotes(text) {
  return String(text || '').replace(QUOTE_RE, (m, inner, offset, whole) => {
    const before = String(whole).slice(Math.max(0, offset - 14), offset);
    if (SPEAK_BEFORE_RE.test(before)) return m; // 真台词，保留
    return inner; // 装饰性引号 → 去掉引号
  });
}

/**
 * 音频约束：没有对白时必须明确「不要人声」，否则 H3 会自己加点说话/念白。
 */
function defaultSoundscape(hasDialogue) {
  return hasDialogue
    ? '仅保留台词人声与现场环境声、动作音效；不要旁白、不要额外配音、不要念出画面文字'
    : '仅保留现场环境声与动作音效（Foley）；不要人声、不要旁白、不要念白、不要念出画面中的任何文字';
}

const INLINE_SPEAK_RE = /((?:说|道|问|答|喊|吼|念|低语|嘟囔|嗓音|骂道|问道|喊道)\s*[:：]?\s*)["“]([^"”]{1,200})["”]/g;

/** 行内台词（他低声说："…"）→ 包成 <d>[Chinese] …</d>，H3 才知道这句要念出来 */
function wrapInlineDialogue(line) {
  const text = String(line || '');
  if (!INLINE_SPEAK_RE.test(text)) return text;
  INLINE_SPEAK_RE.lastIndex = 0;
  return text.replace(INLINE_SPEAK_RE, (m, prefix, inner) => {
    const raw = String(inner || '').trim();
    if (!raw) return m;
    return `${prefix}<d>[Chinese] ${raw}</d>`;
  });
}

function wrapDialogue(line) {
  const m = String(line).match(DIALOGUE_RE);
  if (!m) return line;
  const raw = m[1].trim().replace(/^["“'”]([\s\S]*?)["”"”']$/, '$1').trim();
  if (!raw) return line;
  return `<d>[Chinese] ${raw}</d>`;
}

/**
 * @param {string} text 全能片段文案
 * @param {{ refCount?: number, refRoles?: string[] }} [opts] refRoles: environment | character | prop
 * @returns {{ ok: boolean, promptJson?: string, summary?: string, shots?: number, warnings: string[], error?: string }}
 */
function toH3PromptJson(text, opts = {}) {
  const warnings = [];
  const raw = String(text || '').trim();
  if (!raw) return { ok: false, error: '全能文案为空', warnings };
  const refCount = Number(opts.refCount) > 0 ? Number(opts.refCount) : 0;
  const roles = Array.isArray(opts.refRoles) && opts.refRoles.length
    ? opts.refRoles
    : Array.from({ length: refCount }, (_, i) => (i === 0 ? 'environment' : 'character'));

  // 1) 参考图记号：引用的 N 超过实际参考图数量 → 直接报错（不生成）
  const indexes = Array.from(raw.matchAll(/@\s*图\s*片\s*(\d+)/g)).map((m) => Number(m[1]));
  const maxIndex = indexes.length ? Math.max(...indexes) : 0;
  if (maxIndex > refCount) {
    const missing = Array.from(new Set(indexes.filter((n) => n > refCount))).sort((a, b) => a - b);
    return {
      ok: false,
      error: `全能文案引用了 ${missing.map((n) => '@图片' + n).join('、')}，但当前只有 ${refCount} 张参考图。请补齐场景/角色/道具图片，或修改全能文案后再生成。`,
      maxIndex,
      refCount,
      warnings,
    };
  }
  let body = replacePictureRefs(raw.replace(/\r\n/g, '\n'), refCount, warnings);

  // 2) 镜头行 → [Shot N] At 00:0X.000
  const lines = body.split('\n');
  const out = [];
  let shotIndex = 0;
  let cursorSec = 0;
  let soundscape = '';
  let hasShot = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push('');
      continue;
    }
    const sound = trimmed.match(SOUNDSCAPE_RE);
    if (sound) {
      soundscape = sound[1].trim();
      continue;
    }
    let shotNo = null;
    let durSec = null;
    let content = '';
    const m1 = trimmed.match(SHOT_LINE_RE);
    const m2 = trimmed.match(SHOT_BRACKET_RE);
    if (m1) {
      shotNo = cnNumber(m1[1]);
      durSec = m1[2] || m1[3] ? Number(m1[2] || m1[3]) : null;
      content = (m1[4] || '').trim();
    } else if (m2) {
      shotNo = Number(m2[1]);
      if (m2[2] && /:/.test(m2[2])) {
        const [mm, ss] = m2[2].split(':');
        durSec = null;
        cursorSec = Number(mm) * 60 + Number(ss);
      }
      content = (m2[3] || '').trim();
    }
    if (shotNo != null) {
      hasShot = true;
      shotIndex = Number.isFinite(shotNo) && shotNo > 0 ? shotNo : shotIndex + 1;
      // 时间码是「该镜头的起始时间」：先标注，再累加时长
      const head = `[Shot ${shotIndex}] At ${timecode(cursorSec)}`;
      if (durSec && durSec > 0) cursorSec += durSec;
      const textPart = wrapDialogue(wrapInlineDialogue(stripDecorativeQuotes(content)));
      out.push(`${head}${textPart ? `, ${textPart}` : ''}`);
      continue;
    }
    out.push(wrapDialogue(wrapInlineDialogue(stripDecorativeQuotes(trimmed))));
  }
  body = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  // 3) summary：优先取「主题/摘要/概要」行，否则取首个非镜头行
  const summaryLine =
    lines.map((l) => l.trim()).find((l) => /^(?:主题|摘要|概要|一句话)\s*[:：]/.test(l)) ||
    lines.map((l) => l.trim()).find((l) => l && !SHOT_LINE_RE.test(l) && !SOUNDSCAPE_RE.test(l)) ||
    raw.slice(0, 120);
  const summary = replacePictureRefs(
    summaryLine.replace(/^(?:主题|摘要|概要|一句话)\s*[:：]\s*/, ''),
    refCount,
    warnings
  ).slice(0, 300);

  // 4) 参考图/主体定义
  const subjectDefinitions = roles.slice(0, refCount || roles.length).map((role, i) => {
    const n = i + 1;
    if (role === 'environment') {
      return `<Subject ${n}> is the environment/location in <Picture ${n}>; keep its architecture, furnishing, props, lighting and atmosphere consistent.`;
    }
    if (role === 'prop') {
      return `<Subject ${n}> is the object/prop in <Picture ${n}>; keep its shape, material, color and details consistent.`;
    }
    return `<Subject ${n}> is the person in <Picture ${n}>; keep face, hairstyle, body shape and costume consistent with the reference picture.`;
  });

  const retentionAnalysis = subjectDefinitions.map((def, i) => {
    const n = i + 1;
    const role = roles[i] || 'character';
    return `<Subject ${n}> (${role}): fully_preserved - ${def.replace(/^<Subject \d+> /, '')}`;
  });

  const json = {
    subject_definitions: subjectDefinitions,
    summary,
    retention_analysis: retentionAnalysis,
    detailed_description: body,
    overall_soundscape: soundscape || defaultSoundscape(/<d>/.test(body)),
    non_diegetic_music: 'N/A',
  };
  return {
    ok: true,
    promptJson: JSON.stringify(json),
    summary,
    shots: shotIndex,
    hasShot,
    warnings,
  };
}

/** 提取全能文案里引用的参考图序号（去重升序） */
function extractRefIndexes(text) {
  const idx = Array.from(String(text || '').matchAll(/@\s*图\s*片\s*(\d+)/g)).map((m) => Number(m[1]));
  return Array.from(new Set(idx.filter((n) => Number.isFinite(n) && n > 0))).sort((a, b) => a - b);
}

module.exports = {
  toH3PromptJson,
  stripDecorativeQuotes,
  wrapInlineDialogue,
  defaultSoundscape,
  extractRefIndexes,
  timecode,
  replacePictureRefs,
  cnNumber,
};
