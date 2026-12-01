'use strict';

/**
 * 「全能片段文案」→ MiniMax H3 提示词（按官方 base-en / ref-en 规范）。
 *
 * 两种输出：
 * - toH3FieldsPrompt: T2VA / I2VA / FL2VA / L2VA → 对齐说明（可选）+ 三字段
 *   （integrated_multimodal_description / overall_soundscape / non_diegetic_music）
 * - toH3PromptJson:  Ref2VA → 六段式（subject_definitions / summary / retention_analysis /
 *   detailed_description / overall_soundscape / non_diegetic_music）
 *
 * 规范要点（官方 skills/h3-prompt-writing）：
 * - 引用标签 <Subject N> / <Picture N> / <Video N> / <Audio N>，跨段保持一致
 * - 第一镜不写时间戳；后续镜头 `[Shot N] At MM:SS.mmm,`，时间严格递增且落在时长内
 * - 运镜写成英语自然句：类型 + 幅度 + 速度（幅度/速度可省）
 * - 说话人固定 ID (S1)(S2)；对白放 <d>[Language] …</d>，身份与表演写在 <d> 外
 * - 画外音必须用 says in an off-screen voiceover，并声明画内角色双唇闭合
 * - 无对白的空镜：不出现说话人，并在 overall_soundscape 写 No voices
 * - overall_soundscape 1–4 句英文（环境声/动作声/非语言人声），不重复对白与配乐
 * - non_diegetic_music 1–3 句英文（配器/速度/节奏/力度），无配乐写 N/A
 * - Ref2VA 的 summary 以方括号任务类型开头，如 [reference generation]
 * - Ref2VA 的风格句写在 [Shot 1] 之前
 */

const SHOT_LINE_RE = /^\s*(?:分镜|镜头|镜号|镜)\s*([0-9零一二三四五六七八九十百]+)\s*[:：]\s*(?:([0-9]+(?:\.[0-9]+)?)\s*秒|([0-9]+(?:\.[0-9]+)?)\s*s(?:ec)?)?\s*[:：]?\s*([\s\S]*)$/i;
const SHOT_BRACKET_RE = /\[Shot\s*(\d+)\]\s*(?:At\s*([0-9:.]+))?[,\s]*([\s\S]*)/i;
const DIALOGUE_RE = /(?:台词|对白|旁白|独白|画外音)\s*[:：]\s*([\s\S]+)$/;
const SOUNDSCAPE_RE = /^\s*(?:音效|环境音|声音设计)\s*[:：]\s*([\s\S]+)$/;
const BGM_RE = /^\s*(?:配乐|背景音乐|音乐)\s*[:：]\s*([\s\S]+)$/;
const STYLE_LINE_RE = /^\s*(?:画面风格和类型|风格|画风)\s*[:：]\s*([\s\S]+)$/;
const TASK_LINE_RE = /^\s*(?:主题|摘要|概要|一句话)\s*[:：]\s*([\s\S]+)$/;

const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 中文风格词 → 英文（官方示例用 "live-action, cinematic" 这类风格词） */
const STYLE_WORDS_EN = [
  [/真人写实|实拍/, 'live-action'],
  [/电影风格|电影感/, 'cinematic'],
  [/高清画质|高清/, 'high-definition'],
  [/中国历史古装剧|古装剧|古装/, 'Chinese historical period drama'],
  [/唐宋/, 'Tang-Song dynasty'],
  [/暖调|暖色/, 'warm color grading'],
  [/冷调|冷色/, 'cool color grading'],
  [/动漫|二次元/, '2D-animated'],
  [/3D|三维/, '3D CG'],
];

/** 中文运镜 → 官方英语运镜句（类型 + 幅度 + 速度，幅度/速度按需） */
const CAMERA_PHRASES = [
  // 方向未明确的不要猜左右（猜错会与正文自相矛盾）
  [/甩镜|急摇/, 'pans at fast speed'],
  [/推近|推进|推镜|缓推|急推|前推|推上/, 'pushes in with small amplitude at slow speed'],
  [/拉远|拉开|后拉|拉镜|退后/, 'pulls out with small amplitude at slow speed'],
  [/横摇|摇镜|横移|平移/, 'pans horizontally at slow speed'],
  [/跟拍|跟随|跟镜|随行|跟着|追随|跟进/, 'tracks the moving subject'],
  [/环绕|绕拍|绕行/, 'arcs around the subject at slow speed'],
  [/下沉|下压|下降|降镜|压下去/, 'pedestals down at slow speed'],
  [/升高|升起|上升|升镜|抬升/, 'pedestals up at slow speed'],
  [/仰拍|上摇|仰角/, 'tilts up slowly'],
  [/俯拍|俯视|下摇|俯角/, 'tilts down slowly'],
  [/固定|静止|定住|不动|钉住/, 'holds a static shot'],
  [/变焦|拉焦|推焦/, 'zooms in'],
  [/手持|晃动|抖/, 'shakes slightly'],
];

/**
 * 中文元指令 → 官方英语描述（这些句子是给模型看的规则，混在正文里会被当成画面内容）。
 * 例：「若 @图片1 为宫格…禁止成片复刻其分格」→ one continuous single-frame shot; do not imitate any grid…
 */
const CONTINUOUS_SHOT_HINT_RE = /宫格|九宫格|拼图|分格|分屏|多画面|单镜头(完整)?连续/;
const CONTINUOUS_SHOT_EN =
  'Deliver one continuous single-frame shot; do not imitate any grid, split-panel or collage layout of the reference image.';

/** 把正文里的中文元指令改写成英语（只影响规则句，不碰镜头描述） */
function translateMetaInstructions(text) {
  const src = String(text || '');
  const hadHint = CONTINUOUS_SHOT_HINT_RE.test(src);
  let out = src
    // 宫格/拼图相关整句（先处理，避免吃掉后面内插的英文句子）
    .replace(/[^。；;]*<(?:Picture|图片)\s*\d+>[^。；;]*(宫格|九宫格|拼图|分格|分屏|多画面)[^。；;]*[。；;]?/g, '')
    // 剩余的分屏/宫格禁止句
    .replace(/[^。；;]*?(禁止|不要|勿)[^。；;]*(分屏|分格|宫格)[^。；;]*[。；;]?/g, '')
    // 单镜头连续画幅
    .replace(/(须|必须)?\s*单镜头(完整)?连续(完整)?(画幅|画面)[，、。；;]?/g, '')
    // 仅提取…空间与光线语义这类尾巴
    .replace(/仅提取[^。；;]*(空间|光线)[^。；;]*[。；;]?/g, '')
    // 场景参考用途（放最后，避免被上面前缀匹配吃掉）
    .replace(
      /(环境|场景)[、，]?(光影|光线)[与和及]?[陈设布景]*[^。；;]{0,4}(定|定调|参考)\s*<(?:Picture|图片)\s*(\d+)>[。；;]?/g,
      (_m, _a, _b, _c, n) => `Use <Picture ${n}> only for the location, lighting and set dressing. `
    );
  out = out.replace(/\s{2,}/g, ' ').replace(/^[，、。；;\s]+/, '').trim();
  if (hadHint) out = `${out} ${CONTINUOUS_SHOT_EN}`.trim();
  return out;
}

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

/** 00:03.500 形式（镜头切换时间戳：MM:SS.mmm） */
function timecode(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) * 1000) / 1000);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

/** 对齐说明里的 S.SS（两位小数） */
function timecodeShort(seconds) {
  return (Math.round(Math.max(0, Number(seconds) || 0) * 100) / 100).toFixed(2);
}

/** 解析 @图片N → <Picture N>；超范围保留原文并告警 */
function replacePictureRefs(text, refCount, warnings) {
  return String(text || '').replace(/@\s*图\s*片\s*(\d+)/g, (m, n) => {
    const idx = Number(n);
    if (Number.isFinite(idx) && idx >= 1 && (refCount <= 0 || idx <= refCount)) return `<Picture ${idx}>`;
    warnings.push(`@图片${n} 超出参考图数量（共 ${refCount} 张），已保留原文`);
    return m;
  });
}

/**
 * 去掉装饰性引号（贴纸文字/拟声词），真台词保留引号。
 * H3 是音视频联合生成，引号短片段很容易被当成台词念出来。
 */
const QUOTE_RE = /["“]([^"”\n]{1,8})["”]/g;
const SPEAK_BEFORE_RE = /(?:说|道|喊|问|答|骂|吼|念|嘟囔|低语|嗓音|台词|对白|旁白|voiceover|says)\s*[:：]?\s*$/;

function stripDecorativeQuotes(text) {
  return String(text || '').replace(QUOTE_RE, (m, inner, offset, whole) => {
    const before = String(whole).slice(Math.max(0, offset - 14), offset);
    if (SPEAK_BEFORE_RE.test(before)) return m;
    return inner;
  });
}

/** 无对白时明确「不要人声」，否则 H3 会自己念白（对应官方 No voices 要求） */
function defaultSoundscape(hasDialogue, opts = {}) {
  const base = opts.outdoor ? 'Light outdoor ambience' : 'Natural room ambience';
  return hasDialogue
    ? `${base} with subtle physical action sounds continues throughout. Only the listed dialogue is voiced; no additional narration or voiceover.`
    : `${base} and soft physical action sounds continue throughout the clip. No voices.`;
}

/** 空镜硬约束：模型会自行往空场景里塞人，必须显式禁止 */
const EMPTY_SCENE_EN =
  'No people appear anywhere in this video; the location is filmed completely empty and no human figure, silhouette or reflection of a person enters the frame.';

/** 室外场景关键词（决定默认环境声用 outdoor 还是 room ambience） */
function looksOutdoor(location) {
  return /院|庭|街|巷|山|林|路|桥|门|墙|外|野|河|湖|田|场|渡|关|城楼|廊/.test(String(location || ''));
}

const SPEAK_WORDS = '说|说道|道|问|答道|答|喊|吼|念|低语|嘟囔|嗓音|骂道|问道|喊道|笑着说|低声道';
const INLINE_SPEAK_RE = new RegExp(
  `(?:${SPEAK_WORDS})([^"“”\\n]{0,16})["“]([^"”]{1,200})["”]`,
  'g'
);

/** 中文表演方式词 → 英文 delivery（写在 <d> 外） */
const TONE_WORDS_EN = [
  [/温和/, 'warm'],
  [/带笑|含笑/, 'smiling'],
  [/带嗔|嗔/, 'lightly chiding'],
  [/平缓|平稳/, 'even'],
  [/沙哑/, 'hoarse'],
  [/低沉/, 'low'],
  [/冷淡|冷冷/, 'cold'],
  [/急促/, 'hurried'],
  [/轻声|小声|低语/, 'soft'],
  [/淡淡/, 'flat'],
  [/厉声|压着嗓子/, 'low and firm'],
];

function tonePhrase(zh) {
  const hits = [];
  for (const [re, en] of TONE_WORDS_EN) if (re.test(String(zh || ''))) hits.push(en);
  if (!hits.length) return '';
  return ` with a ${hits.join(', ')} tone`;
}

/**
 * 行内台词 → 「<Subject k> (Sx) says<delivery>, <d>[Chinese] …</d>」
 * 说话人取同句内最近出现的 <Picture N> / <Subject N>；找不到时用稳定的 voice 描述 + (Sx)
 */
function wrapInlineDialogue(line, ctx) {
  const text = String(line || '');
  let out = '';
  let last = 0;
  INLINE_SPEAK_RE.lastIndex = 0;
  let m;
  while ((m = INLINE_SPEAK_RE.exec(text)) !== null) {
    const [whole, manner, inner] = m;
    const raw = String(inner || '').trim();
    if (!raw) continue;
    const start = m.index;
    const before = text.slice(0, start);
    const speaker = pickSpeaker(before, ctx);
    // 说话人标签前的 <Picture N> 是重复的，去掉（保留 <Subject N> (Sx)）
    let pre = text.slice(last, start);
    const sub = speaker.match(/^<Subject (\d+)>/);
    if (sub) pre = pre.replace(new RegExp(`<(?:Picture|Subject) ${sub[1]}>\\s*$`), '');
    out += pre + `${speaker} says${tonePhrase(manner)}, <d>[Chinese] ${raw}</d>`;
    last = start + whole.length;
  }
  return out + text.slice(last);
}

/** 取同句内最近的引用标签作为说话人；同一个人固定同一个 (Sx) */
function pickSpeaker(beforeText, ctx) {
  const s = String(beforeText || '');
  const m = [...s.matchAll(/<(?:Picture|Subject)\s+(\d+)>/g)].pop();
  if (m) {
    const idx = Number(m[1]);
    const key = `p${idx}`;
    if (!ctx.speakers.has(key)) ctx.speakers.set(key, ctx.speakers.size + 1);
    return `<Subject ${idx}> (S${ctx.speakers.get(key)})`;
  }
  const key = 'unknown';
  if (!ctx.speakers.has(key)) ctx.speakers.set(key, ctx.speakers.size + 1);
  return `The speaker (S${ctx.speakers.get(key)})`;
}

function wrapDialogue(line, ctx) {
  const m = String(line).match(DIALOGUE_RE);
  if (!m) return line;
  const raw = m[1].trim().replace(/^["“'”]([\s\S]*?)["”"”']$/, '$1').trim();
  if (!raw) return line;
  const key = 'narration';
  if (!ctx.speakers.has(key)) ctx.speakers.set(key, ctx.speakers.size + 1);
  const id = `S${ctx.speakers.get(key)}`;
  const isVoiceover = /旁白|画外音|独白/.test(line);
  return isVoiceover
    ? `The narrator (${id}) says in an off-screen voiceover: <d>[Chinese] ${raw}</d> while all on-screen characters keep their lips completely closed.`
    : `<d>[Chinese] ${raw}</d>`;
}

/** 从「画面风格和类型: …」提取英文风格句 */
function buildStyleSentence(styleRaw, styleEn) {
  const zh = String(styleRaw || '').trim();
  const en = String(styleEn || '').trim();
  if (en) return `The target video is in a ${en.replace(/[.。]$/, '')} style.`;
  const hits = [];
  for (const [re, word] of STYLE_WORDS_EN) if (re.test(zh)) hits.push(word);
  const phrase = hits.length ? hits.slice(0, 3).join(', ') : 'live-action, cinematic';
  return `The target video is in a ${phrase} style.`;
}

/** 中文场景里的运镜关键词 → 官方英语运镜句（避免重复叠加） */
function buildCameraSentence(text) {
  const s = String(text || '');
  for (const [re, phrase] of CAMERA_PHRASES) {
    if (re.test(s)) return `The camera ${phrase}.`;
  }
  return '';
}

function normalizeRoles(roles, refCount) {
  const out = [];
  for (let i = 0; i < Math.max(0, refCount || 0); i += 1) {
    const r = String((roles && roles[i]) || '').toLowerCase();
    out.push(r === 'environment' || r === 'scene' ? 'environment' : r === 'prop' || r === 'object' ? 'prop' : r ? 'character' : i === 0 ? 'environment' : 'character');
  }
  return out;
}

/**
 * 解析全能文案：风格行 / 音效行 / 配乐行 / 镜头行 / 其余正文
 * @returns {{styleRaw:string, soundscape:string, music:string, shots:{no:number,sec:number|null,text:string}[], extras:string[], hasDialogue:boolean}}
 */
function parseSegmentText(text, refCount, warnings) {
  const raw = replacePictureRefs(String(text || '').replace(/\r\n/g, '\n'), refCount, warnings);
  const out = { styleRaw: '', soundscape: '', music: '', shots: [], extras: [], hasDialogue: false };
  const lines = raw.split('\n');
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const style = t.match(STYLE_LINE_RE);
    if (style) {
      out.styleRaw = style[1].trim();
      continue;
    }
    const sound = t.match(SOUNDSCAPE_RE);
    if (sound) {
      out.soundscape = sound[1].trim();
      continue;
    }
    const music = t.match(BGM_RE);
    if (music) {
      out.music = music[1].trim();
      continue;
    }
    const m1 = t.match(SHOT_LINE_RE);
    const m2 = t.match(SHOT_BRACKET_RE);
    if (m1) {
      const no = cnNumber(m1[1]);
      const sec = m1[2] || m1[3] ? Number(m1[2] || m1[3]) : null;
      out.shots.push({ no: Number.isFinite(no) && no > 0 ? no : out.shots.length + 1, sec, text: (m1[4] || '').trim() });
      continue;
    }
    if (m2) {
      const sec = m2[2] && /:/.test(m2[2]) ? Number(m2[2].split(':')[0]) * 60 + Number(m2[2].split(':')[1]) : null;
      out.shots.push({ no: Number(m2[1]) || out.shots.length + 1, sec, text: (m2[3] || '').trim() });
      continue;
    }
    if (TASK_LINE_RE.test(t)) {
      out.extras.push(t.replace(TASK_LINE_RE, '$1').trim());
      continue;
    }
    out.extras.push(t);
  }
  INLINE_SPEAK_RE.lastIndex = 0;
  const inlineSpoken = INLINE_SPEAK_RE.test(raw);
  INLINE_SPEAK_RE.lastIndex = 0;
  out.hasDialogue = inlineSpoken || /(?:台词|对白|旁白|独白|画外音)\s*[:：]/.test(raw);
  // 模板行不是内容，不要进 detailed_description
  out.extras = out.extras.filter((l) => !/^生成一个由以下\s*\d*\s*个分镜组成的视频/.test(l) && !/^本片段以首张参考图/.test(l));
  // 无镜头行（自由文本/旧提示词）时合成一个镜头，避免 detailed_description 里没有 [Shot 1]
  if (!out.shots.length && out.extras.length) {
    out.shots.push({ no: 1, sec: null, text: out.extras.splice(0).join(' ').trim() });
  }
  return out;
}

/** 单行镜头正文 → [Shot k] 行（第一镜无时间戳，后续递增；含说话人/对白/运镜） */
function buildShotLine(shot, index, cursor, ctx) {
  const head = index === 0 ? `[Shot ${shot.no}]` : `[Shot ${shot.no}] At ${timecode(cursor)},`;
  // 台词先包 <d>（否则引号会被当装饰性引号拆掉），再去装饰性引号
  const cleaned = wrapDialogue(wrapInlineDialogue(shot.text, ctx), ctx).replace(/无对白[。.]?/g, '').trim();
  let body = stripDecorativeQuotes(cleaned);
  const cam = buildCameraSentence(shot.text);
  if (cam && !/The camera /.test(body)) body = `${body} ${cam}`.trim();
  return `${head} ${body}`.trim();
}

/**
 * T2VA / I2VA / FL2VA / L2VA：对齐说明（按模式）+ 三字段
 * @param {string} text 全能文案
 * @param {{durationSec?:number, mode?:'T2VA'|'I2VA'|'FL2VA'|'L2VA', styleEn?:string, pictureCount?:number}} opts
 */
function toH3FieldsPrompt(text, opts = {}) {
  const warnings = [];
  const mode = String(opts.mode || 'T2VA').toUpperCase();
  const durationSec = Number(opts.durationSec) > 0 ? Number(opts.durationSec) : 5;
  const parsed = parseSegmentText(text, Number(opts.pictureCount) || 0, warnings);
  const ctx = { speakers: new Map() };
  let cursor = 0;
  const shotLines = parsed.shots.map((s, i) => {
    const line = buildShotLine(s, i, cursor, ctx);
    if (s.sec && s.sec > 0) cursor += s.sec;
    return line;
  });
  const lastShotNo = parsed.shots.length || 1;
  const dur = timecodeShort(durationSec);
  let align = '';
  if (mode === 'I2VA') {
    align = 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.';
  } else if (mode === 'FL2VA') {
    align = `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from [Shot ${lastShotNo}]) aligns with the ${dur}-second mark of the target video.`;
  } else if (mode === 'L2VA') {
    align = `How the reference pictures align with the target video — <Picture 1> (from [Shot ${lastShotNo}]) aligns with the ${dur}-second mark of the target video.`;
  }
  const styleSentence = buildStyleSentence(parsed.styleRaw, opts.styleEn);
  const desc = [styleSentence, opts.emptyScene ? EMPTY_SCENE_EN : '', translateMetaInstructions(parsed.extras.join(' ')), ...shotLines]
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const soundscape = parsed.soundscape || defaultSoundscape(parsed.hasDialogue, { outdoor: opts.outdoor });
  const music = parsed.music || 'N/A';
  const prompt = [
    align || null,
    // 官方要求：对齐说明后空一行再进三字段
    align ? '' : null,
    `integrated_multimodal_description: ${desc}`,
    '',
    `overall_soundscape: ${soundscape}`,
    '',
    `non_diegetic_music: ${music}`,
  ]
    .filter((x) => x !== null)
    .join('\n');
  return { ok: true, mode, prompt, warnings, shots: parsed.shots.length, hasDialogue: parsed.hasDialogue };
}

/**
 * Ref2VA 六段式
 * @param {string} text 全能文案
 * @param {{refCount?:number, refRoles?:string[], refNames?:string[], styleEn?:string, durationSec?:number, refUsage?:'guidance'|'keyframe'}} opts
 */
function toH3PromptJson(text, opts = {}) {
  const warnings = [];
  const raw = String(text || '').trim();
  if (!raw) return { ok: false, error: '全能文案为空', warnings };
  const refCount = Number(opts.refCount) > 0 ? Number(opts.refCount) : 0;
  const roles = normalizeRoles(opts.refRoles, refCount || (opts.refRoles || []).length);
  const names = Array.isArray(opts.refNames) ? opts.refNames : [];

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

  const parsed = parseSegmentText(raw, refCount, warnings);
  const ctx = { speakers: new Map() };
  let cursor = 0;
  const shotLines = parsed.shots.map((s, i) => {
    const line = buildShotLine(s, i, cursor, ctx);
    if (s.sec && s.sec > 0) cursor += s.sec;
    return line;
  });

  // subject_definitions：按角色给出官方措辞（人物 / 环境 / 道具）
  const subjectDefinitions = roles.map((role, i) => {
    const n = i + 1;
    const name = String(names[i] || '').trim();
    const who = name ? ` (${name})` : '';
    if (role === 'environment') {
      return `<Subject ${n}> is the environment/location in <Picture ${n}>${who}, including its architecture, furnishing, props, lighting and atmosphere.`;
    }
    if (role === 'prop') {
      return `<Subject ${n}> is the object in <Picture ${n}>${who}; keep its shape, material, colour and details consistent.`;
    }
    return `<Subject ${n}> is the person in <Picture ${n}>${who}; keep face, hairstyle, body shape and costume consistent.`;
  });

  // retention_analysis：按该 Subject 实际出现在哪些镜头给出分镜列表 + 关系标记
  const retentionAnalysis = roles.map((role, i) => {
    const n = i + 1;
    const shotHits = shotLines
      .filter((line) => new RegExp(`<(?:Subject|Picture)\\s+${n}>`).test(line))
      .map((line) => (line.match(/^\[Shot (\d+)\]/) || [])[1])
      .filter(Boolean);
    const where = shotHits.length ? `appears in ${shotHits.map((s) => `[Shot ${s}]`).join(', ')}` : 'not referenced in the shot text';
    const marker = shotHits.length ? 'fully_preserved' : 'weak_reference';
    if (role === 'environment') {
      return `<Subject ${n}> (${where}): ${marker} - the location, furnishing, props and lighting of <Picture ${n}> are retained.`;
    }
    if (role === 'prop') {
      return `<Subject ${n}> (${where}): ${marker} - the shape, material and colour of <Picture ${n}> are retained.`;
    }
    return `<Subject ${n}> (${where}): ${marker} - the identity, hairstyle and costume of <Picture ${n}> are retained.`;
  });

  const durationSec = Number(opts.durationSec) > 0 ? Number(opts.durationSec) : 5;
  const taskType = opts.refUsage === 'keyframe' ? 'reference generation + keyframe completion' : 'reference generation';
  const roleLabel = (r) => (r === 'environment' ? 'environment' : r === 'prop' ? 'prop' : 'character');
  const summary = `[${taskType}] The target video is a ${durationSec}-second clip composed of ${parsed.shots.length || 1} shot(s), generated from ${refCount} reference picture(s): ${roles
    .map((r, i) => `<Subject ${i + 1}> as the ${roleLabel(r)}`)
    .join(', ')}. Keep every subject consistent with its reference picture; no extra characters and no style drift.`;

  const styleSentence = buildStyleSentence(parsed.styleRaw, opts.styleEn);
  const description = [styleSentence, opts.emptyScene ? EMPTY_SCENE_EN : '', translateMetaInstructions(parsed.extras.join(' ')), ...shotLines]
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const soundscape = parsed.soundscape || defaultSoundscape(parsed.hasDialogue, { outdoor: opts.outdoor });
  const music = parsed.music || 'N/A';

  const json = {
    subject_definitions: subjectDefinitions.join('\n'),
    summary,
    retention_analysis: retentionAnalysis.join('\n'),
    detailed_description: description,
    overall_soundscape: soundscape,
    non_diegetic_music: music,
  };
  return {
    ok: true,
    mode: 'Ref2VA',
    promptJson: JSON.stringify(json),
    promptText: formatRef2vaText(json),
    summary,
    shots: parsed.shots.length,
    hasDialogue: parsed.hasDialogue,
    warnings,
  };
}

/** 六段式的人类可读文本（预览/手工编辑用，顺序即官方顺序） */
function formatRef2vaText(json) {
  return [
    'subject_definitions:',
    json.subject_definitions,
    '',
    'summary:',
    json.summary,
    '',
    'retention_analysis:',
    json.retention_analysis,
    '',
    'detailed_description:',
    json.detailed_description,
    '',
    'overall_soundscape:',
    json.overall_soundscape,
    '',
    'non_diegetic_music:',
    json.non_diegetic_music,
  ].join('\n');
}

/** 依据关键帧与参考图数量判定 H3 模式 */
function h3ModeFor({ hasFirstFrame, hasLastFrame, refCount } = {}) {
  const refs = Number(refCount) || 0;
  if (refs > 0) return 'Ref2VA';
  if (hasFirstFrame && hasLastFrame) return 'FL2VA';
  if (hasFirstFrame) return 'I2VA';
  if (hasLastFrame) return 'L2VA';
  return 'T2VA';
}

/** 提取全能文案里引用的参考图序号（去重升序） */
function extractRefIndexes(text) {
  const idx = Array.from(String(text || '').matchAll(/@\s*图\s*片\s*(\d+)/g)).map((m) => Number(m[1]));
  return Array.from(new Set(idx.filter((n) => Number.isFinite(n) && n > 0))).sort((a, b) => a - b);
}

module.exports = {
  toH3PromptJson,
  toH3FieldsPrompt,
  h3ModeFor,
  formatRef2vaText,
  stripDecorativeQuotes,
  wrapInlineDialogue,
  defaultSoundscape,
  extractRefIndexes,
  timecode,
  replacePictureRefs,
  cnNumber,
  buildStyleSentence,
  timecodeShort,
  looksOutdoor,
  EMPTY_SCENE_EN,
  translateMetaInstructions,
};
