'use strict';

const { sanitizeVideoStyleText } = require('../utils/videoStyleSanitize');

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

const NO_MUSIC_RE = /^(?:n\/a|none|na|无|无配乐|无音乐|没有配乐|不需要配乐)[。.!！\s]*$/i;

/** “无配乐”这类占位写法统一成空串，最终在 H3 的 non_diegetic_music 写成 N/A。 */
function normalizeMusicText(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  return NO_MUSIC_RE.test(s) ? '' : s;
}
const STYLE_LINE_RE = /^\s*(?:画面风格和类型|风格|画风)\s*[:：]\s*([\s\S]+)$/;
const TASK_LINE_RE = /^\s*(?:主题|摘要|概要|一句话)\s*[:：]\s*([\s\S]+)$/;

const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 场景时间 → 英文光线锚点（H3 不看分镜表的 time 列时，第二拍容易从夜变白天）。 */
function timeOfDayPhrase(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (/夜|晚/.test(s)) return 'night under cold moonlight';
  if (/黄昏|傍晚|夕/.test(s)) return 'dusk';
  if (/晨|早/.test(s)) return 'early morning';
  if (/午|白|日/.test(s)) return 'daytime';
  return s;
}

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
  [/定镜|固定|静止|定住|停住|落定|不动|钉住/, 'holds a static shot'],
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
const CONTINUOUS_SHOT_EN_MULTI =
  'Each shot is one continuous single-frame shot; do not imitate any grid, split-panel or collage layout of the reference image.';

/** 把正文里的中文元指令改写成英语（只影响规则句，不碰镜头描述） */
function translateMetaInstructions(text, opts = {}) {
  const src = String(text || '');
  const hadHint = CONTINUOUS_SHOT_HINT_RE.test(src);
  let out = src
    // 宫格/拼图相关整句（先处理，避免吃掉后面内插的英文句子）
    .replace(/[^。；;]*<(?:Picture|图片)\s*\d+>[^。；;]*(宫格|九宫格|拼图|分格|分屏|多画面)[^。；;]*[。；;]?/g, '')
    // 剩余的分屏/宫格禁止句
    .replace(/[^。；;]*?(禁止|不要|勿|不得)[^。；;]*(分屏|分格|宫格)[^。；;]*[。；;]?/g, '')
    // 单镜头/子分镜连续画幅（这些都是给生成模型看的元指令，不是画面内容）
    .replace(/(须|必须)?\s*单镜头(完整)?连续(完整)?(画幅|画面)[，、。；;]?/g, '')
    .replace(/每个子分镜\s*(保持)?\s*单一连续(画幅|画面)[，、。；;]?/g, '')
    // 仅提取…空间与光线语义这类尾巴
    .replace(/仅提取[^。；;]*(空间|光线)[^。；;]*[。；;]?/g, '')
    // 场景参考用途（放最后，避免被上面前缀匹配吃掉）
    .replace(
      /(环境|场景)[、，]?(光影|光线)[与和及]?[陈设布景]*[^。；;]{0,4}(定|定调|参考)\s*<(?:Picture|图片)\s*(\d+)>[。；;]?/g,
      (_m, _a, _b, _c, n) => `Use <Picture ${n}> only for the location, lighting and set dressing. `
    );
  // H3 的 subject_definitions 已逐张定义人物参考图；这句中文绑定元指令是生成端内部说明，
  // 与逐图人物定义重复，不再进入最终提示词。
  // 上一镜画面只作布局参考：Ref2VA 已在 subject_definitions 中说明，不在正文里重复中文元指令。
  out = out.replace(/<(?:Picture|图片)\s*\d+>\s*是上一镜[^。；;\n]*[。；;]?/g, '');
  out = out
    .replace(/(?:人物外貌与动作从|以对应人物参考图为准|CHARACTER_IMAGE_BINDING)[^。；;\n]*[。；;]?/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，、。；;\s]+/, '')
    .trim();
  if (hadHint) out = `${out} ${opts.multiShot ? CONTINUOUS_SHOT_EN_MULTI : CONTINUOUS_SHOT_EN}`.trim();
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
/**
 * 重映射文案里的 @图片N 序号（用于首尾帧模型：衔接首帧要变成 <Picture 1>，其余参考图顺延）。
 * @param {string} text
 * @param {(oldIndex:number)=>number} mapper
 */
function remapPictureIndexes(text, mapper) {
  const src = String(text || '');
  if (typeof mapper !== 'function') return src;
  // 两段式替换，避免 1→2、2→3 这类链式覆盖
  return src
    .replace(/@\s*图\s*片\s*(\d+)/g, (m, n) => {
      const from = Number(n);
      const to = Number(mapper(from));
      if (!Number.isFinite(to) || to < 1) return m;
      return `@图片\uE000${to}\uE000`;
    })
    .replace(/@\s*图\s*片\s*\uE000(\d+)\uE000/g, (m, n) => `@图片${n}`);
}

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

/**
 * H3 是音视频联合生成：提示词里只要出现「像台词的中文描述」就可能被音频通道念出来。
 * 无论文案自带的「音效：」行或英文重写结果是什么，都强制补上人声约束：
 * - 有对白：只念 <d> 里的台词，禁止旁白/念提示词
 * - 无对白：明确 No voices
 */
function withVoiceDirection(soundscape, hasDialogue) {
  let s = String(soundscape || '').trim();
  if (hasDialogue) {
    if (/\bNo voices\b/i.test(s)) s = s.replace(/\bNo voices[.!]?\s*/gi, '').trim();
    if (!/Only the listed dialogue is voiced/i.test(s)) {
      s = `${s ? s + ' ' : ''}Only the listed dialogue is voiced; no additional narration or voiceover.`;
    }
  } else {
    s = s.replace(/Only the listed dialogue is voiced[,;]?\s*no additional narration or voiceover\.?/gi, '').trim();
    if (!/\bNo voices\b/i.test(s)) s = `${s ? s + ' ' : ''}No voices.`;
  }
  return s;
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

/** 取同句内最近的人物引用作为说话人（道具/场景/衔接帧不能当说话人）；同一个人固定同一个 (Sx) */
function pickSpeaker(beforeText, ctx) {
  const s = String(beforeText || '');
  const roles = Array.isArray(ctx && ctx.roles) ? ctx.roles : [];
  const canon = (ctx && ctx.canon) || new Map();
  const isChar = (idx) => roles[idx - 1] === 'character' || (!roles.length && idx > 0);
  const refs = [...s.matchAll(/<(?:Picture|Subject)\s+(\d+)>/g)].map((m) => Number(m[1]));
  // 只认「人物」：句末如果提到道具/场景（"针尖在 <Picture 5> 上…说："），旧逻辑会把台词挂到道具上，模型只好当画外音念
  let idx = [...refs].reverse().find(isChar) || 0;
  if (!idx && roles.length) {
    const firstChar = roles.findIndex((r) => r === 'character');
    idx = firstChar >= 0 ? firstChar + 1 : 0;
  }
  if (idx > 0) {
    const cid = canon.get(idx) || idx;
    const key = `p${cid}`;
    if (!ctx.speakers.has(key)) ctx.speakers.set(key, ctx.speakers.size + 1);
    return `<Subject ${cid}> (S${ctx.speakers.get(key)})`;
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
  // 风格词里可能带「全身像 / 纯色背景」这类设定图指令，注入视频会导致场景被白底替换
  const zh = sanitizeVideoStyleText(String(styleRaw || '').trim());
  const en = sanitizeVideoStyleText(String(styleEn || '').trim());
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
    out.push(
      r === 'bridge' || r === 'keyframe'
        ? 'bridge'
        : r === 'environment' || r === 'scene'
          ? 'environment'
          : r === 'prop' || r === 'object'
            ? 'prop'
            : r
              ? 'character'
              : i === 0
                ? 'environment'
                : 'character',
    );
  }
  return out;
}

/**
 * 解析全能文案：风格行 / 音效行 / 配乐行 / 镜头行 / 其余正文
 * @returns {{styleRaw:string, soundscape:string, music:string, shots:{no:number,sec:number|null,text:string}[], extras:string[], hasDialogue:boolean}}
 */
function parseSegmentText(text, refCount, warnings) {
  let raw = replacePictureRefs(String(text || '').replace(/\r\n/g, '\n'), refCount, warnings);
  // 手工改文案时，音效/配乐经常被写在同一行的句尾（如「无对白。音效：… 配乐：…」）；
  // 必须在拆行前把它们分出来，否则会被当成分镜正文，H3 可能把提示文字念出来。
  raw = raw.replace(/([\s。；;！!？?])((?:背景音乐|环境音|声音设计|音效|配乐|音乐)\s*[:：])/g, '$1\n$2');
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
      out.music = normalizeMusicText(music[1]);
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
  const timePhrase = opts.timeOfDay ? timeOfDayPhrase(opts.timeOfDay) : '';
  const timeSentence = timePhrase ? `The scene is set at ${timePhrase}; keep that time of day and lighting consistent in every shot.` : '';
  const desc = [styleSentence, timeSentence, opts.emptyScene ? EMPTY_SCENE_EN : '', translateMetaInstructions(parsed.extras.join(' '), { multiShot: parsed.shots.length > 1 }), ...shotLines]
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const hasDialogue = shotLines.some((line) => /<d>[\s\S]*?<\/d>/.test(line));
  const soundscape = withVoiceDirection(
    parsed.soundscape || defaultSoundscape(hasDialogue, { outdoor: opts.outdoor }),
    hasDialogue
  );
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
  // 外观锚点：与 roles/names 同序；参考图是三视图时脸部像素极少，必须靠文字锁年龄/发色/胡须
  const appearance = Array.isArray(opts.refAppearance) ? opts.refAppearance : [];
  // 本镜明确画外的角色/道具（0-based 索引）：参考图仍随请求传入，但必须明确禁止渲染，
  // 否则空间合同写「画外」、参考图里有人，视频模型会把画外人物又拉进画面。
  const offscreenIndexes = new Set();
  for (const rawIdx of (Array.isArray(opts.offscreenIndexes) ? opts.offscreenIndexes : [])) {
    const idx = Number(rawIdx);
    if (Number.isFinite(idx) && idx >= 0 && idx < roles.length) offscreenIndexes.add(idx);
  }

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
  const timePhrase = opts.timeOfDay ? timeOfDayPhrase(opts.timeOfDay) : '';
  const timeSentence = timePhrase ? `The scene is set at ${timePhrase}; keep that time of day and lighting consistent in every shot.` : '';
  // 重复参考图（同一角色多张）映射到第一个 Subject 序号，避免说话人/定义指向后追加的那张
  const dupOf = new Array(roles.length).fill(0);
  {
    const firstByName = new Map();
    roles.forEach((role, i) => {
      if (role !== 'character') return;
      const key = String(names[i] || '').trim();
      if (!key) return;
      if (firstByName.has(key)) dupOf[i] = firstByName.get(key);
      else firstByName.set(key, i + 1);
    });
  }
  const speakerCanon = new Map();
  roles.forEach((r, i) => speakerCanon.set(i + 1, dupOf[i] || i + 1));
  const ctx = { speakers: new Map(), roles, canon: speakerCanon };
  let cursor = 0;
  const shotLines = parsed.shots.map((s, i) => {
    const line = buildShotLine(s, i, cursor, ctx);
    if (s.sec && s.sec > 0) cursor += s.sec;
    return line;
  });

  // 同一角色的多张参考图（如三视图 + 定妆照）：后一张写成「同一个人的另一张参考」，
  // 否则模型会当成两个人物（画成双胞胎）
  // subject_definitions：按角色给出官方措辞（人物 / 环境 / 道具）
  const subjectDefinitions = roles.map((role, i) => {
    const n = i + 1;
    const name = String(names[i] || '').trim();
    const who = name ? ` (${name})` : '';
    if (offscreenIndexes.has(i)) {
      const what = role === 'prop' ? 'object' : role === 'character' ? 'person' : 'reference';
      return `<Picture ${n}> is an OFF-SCREEN reference${who} for this shot: this ${what} is NOT visible in the frame - do not render it, do not place it in the composition, and do not let it change the blocking of the visible subjects. Use this picture only for continuity/appearance if the shot text explicitly says it enters the frame.`;
    }
    if (dupOf[i]) {
      return `<Picture ${n}> is another reference still of <Subject ${dupOf[i]}>${who} - the same person (same face, age, hair, build and costume), not an extra character.`;
    }
    if (role === 'bridge') {
      // 上一镜画面（优先成片末帧，否则分镜图）只作布局/站位/光影参考，不再硬锁首帧；
      // 仍声明人物外貌以角色参考图为准：上一镜可能已经把人物画错，不能镜子式继承。
      return `<Picture ${n}> is the previous shot's layout reference (the last frame of its video when available, otherwise its storyboard image): use it as the PRIMARY continuity reference for the set layout, lighting direction, camera side, subject blocking and where props stand. Do NOT freeze, copy or re-stage this frame; start the new shot naturally and continue the action. Never use this picture for a character's appearance; if any person in this frame differs from that character's reference picture (age, hair colour, facial hair, build), the reference picture wins - match the person to it. If this frame contains a person or a body part (for example a hand holding a prop), it belongs to the same listed character: never turn it into an additional person or a second copy of any character. If a later environment picture shows a movable prop in a different shape or place, this layout reference and the prop's own reference win. If screen-left/right positions in the shot text conflict with this frame, this frame's blocking wins unless the shot text explicitly describes a visible move that changes sides. Use only the lighting direction and color temperature from this frame; do not copy stylized golden glow, aura, lens flare or particle effects from it unless the shot text explicitly requires them.`;
    }
    if (role === 'environment') {
      return `<Subject ${n}> is the environment/location in <Picture ${n}>${who}: use it for architecture, fixed furnishings, materials, lighting and atmosphere. The environment must stay visible as the background of every shot, including the final frame: never replace it with a plain white, solid-color or studio backdrop and never fade it to white or black.${timeSentence ? ' ' + timeSentence : ''} This picture is NOT the source for movable props that have their own reference pictures: if it shows such a prop in a different form or place (for example a hanging bell when the prop reference is a ground-standing bell), ignore that copy completely; the prop reference wins for shape, material and colour, and the layout reference wins for where the prop stands.`;
    }
    if (role === 'prop') {
      return `<Subject ${n}> is the object in <Picture ${n}>${who}; keep its shape, material, colour and details consistent.`;
    }
    return `<Subject ${n}> is the person in <Picture ${n}>${who}; keep face, hairstyle, body shape and costume consistent.${appearance[i] ? ` Required physical traits (override the picture where it is too small to show them): ${appearance[i]}` : ''} The picture may be a multi-panel character sheet on a plain white background: take ONLY the person's appearance from it - never reproduce its panels, dividers, white backdrop, turnaround layout or extra views inside the video.`;
  });

  // retention_analysis：按该 Subject 实际出现在哪些镜头给出分镜列表 + 关系标记（重复参考图不重复列）
  const retentionAnalysis = roles.map((role, i) => {
    if (dupOf[i]) return '';
    const n = i + 1;
    if (offscreenIndexes.has(i)) {
      return `<Picture ${n}> (off-screen, not visible in this shot): weak_reference - do not render this subject in the frame; use it only if the shot text explicitly brings it into view.`;
    }
    const shotHits = shotLines
      .filter((line) => new RegExp(`<(?:Subject|Picture)\\s+${n}>`).test(line))
      .map((line) => (line.match(/^\[Shot (\d+)\]/) || [])[1])
      .filter(Boolean);
    const alwaysKeep = role === 'environment';
    const where = shotHits.length
      ? `appears in ${shotHits.map((s) => `[Shot ${s}]`).join(', ')}`
      : role === 'environment'
        ? 'always present as the background'
        : 'not referenced in the shot text';
    const marker = shotHits.length || alwaysKeep ? 'fully_preserved' : 'weak_reference';
    if (role === 'bridge') {
      return `<Picture ${n}> (layout reference): fully_preserved - the set layout, lighting direction, camera side, subject blocking and prop placement of <Picture ${n}> are used as the primary continuity reference; never copy the frame.`;
    }
    if (role === 'environment') {
      return `<Subject ${n}> (${where}): ${marker} - the location, architecture, furnishing and lighting of <Picture ${n}> are retained; props with their own reference pictures keep their own references.`;
    }
    if (role === 'prop') {
      return `<Subject ${n}> (${where}): ${marker} - the shape, material and colour of <Picture ${n}> are retained.`;
    }
    return `<Subject ${n}> (${where}): ${marker} - the identity, hairstyle and costume of <Picture ${n}> are retained.`;
  }).filter(Boolean);

  const durationSec = Number(opts.durationSec) > 0 ? Number(opts.durationSec) : 5;
  const taskType = opts.refUsage === 'keyframe' ? 'reference generation + keyframe completion' : 'reference generation';
  const roleLabel = (r) => (r === 'environment' ? 'environment' : r === 'prop' ? 'prop' : r === 'bridge' ? 'layout reference' : 'character');
  const subjectList = roles
    .map((r, i) => {
      if (dupOf[i]) return '';
      return r === 'bridge' ? `<Picture ${i + 1}> as the layout reference` : `<Subject ${i + 1}> as the ${roleLabel(r)}`;
    })
    .filter(Boolean)
    .join(', ');
  const dupNote = dupOf.some((x) => x > 0)
    ? ' Extra pictures of the same subjects are provided: they show the SAME person, never additional characters.'
    : '';
  const offscreenNote = offscreenIndexes.size
    ? ' Reference pictures labelled OFF-SCREEN are not visible in this shot: never render them in the frame and never let them change the blocking of the visible subjects.'
    : '';
  const summaryBase = `[${taskType}] The target video is a ${durationSec}-second clip composed of ${parsed.shots.length || 1} shot(s), generated from ${refCount} reference picture(s): ${subjectList}.${dupNote} Keep every subject consistent with its reference picture; no extra characters and no style drift.${timeSentence ? ' ' + timeSentence : ''} When a prop has its own reference picture, that prop reference wins for its shape, material and colour over any copy in an environment or layout picture, while the layout reference wins for where the prop stands. Show exactly one instance of each listed character: never duplicate or clone a character, even when continuing an action or when a prop is shown in the layout reference. Reference pictures that are character sheets / grids are references only: use them for appearance, never render their layout, panels or backdrop.${offscreenNote}`;
  // 有参考视频（上一镜整段）时：明确要求沿用参考视频的布景/道具/光线/人物，并从它的结尾继续，
  // 而不是按文案重新搭一遍场景（这是「参考图仍会有细节差异」的主要来源）。
  const summary = opts.hasRefVideo
    ? `${summaryBase} The reference video shows what happened immediately before this clip in the same space: keep its set, props, lighting, costumes and subject identity, and continue from its final moment instead of re-staging the scene.`
    : summaryBase;

  const styleSentence = buildStyleSentence(parsed.styleRaw, opts.styleEn);
  const environmentSentence = roles
    .map((role, i) => (role === 'environment' && !opts.emptyScene
      ? `The environment in <Picture ${i + 1}>${names[i] ? ` (${names[i]})` : ''} must stay visible behind the action for the entire clip, including the final frame; do not fade it to white, black, or replace it with a solid-color or studio backdrop.`
      : ''))
    .filter(Boolean)
    .join(' ');
  const offscreenLabels = Array.from(offscreenIndexes)
    .map((i) => names[i] ? String(names[i]) : `<Picture ${i + 1}>`)
    .filter(Boolean);
  const offscreenSentence = offscreenLabels.length
    ? `Keep the following off-screen references completely out of the frame in this shot: ${offscreenLabels.join(', ')}. They are continuity references only and must not be rendered or allowed to alter the blocking of the visible subjects.`
    : '';
  const description = [styleSentence, environmentSentence, offscreenSentence, timeSentence, opts.emptyScene ? EMPTY_SCENE_EN : '', translateMetaInstructions(parsed.extras.join(' '), { multiShot: parsed.shots.length > 1 }), ...shotLines]
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const hasDialogue = shotLines.some((line) => /<d>[\s\S]*?<\/d>/.test(line));
  const soundscape = withVoiceDirection(
    parsed.soundscape || defaultSoundscape(hasDialogue, { outdoor: opts.outdoor }),
    hasDialogue
  );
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
  withVoiceDirection,
  extractRefIndexes,
  timecode,
  replacePictureRefs,
  remapPictureIndexes,
  cnNumber,
  buildStyleSentence,
  timecodeShort,
  looksOutdoor,
  EMPTY_SCENE_EN,
  translateMetaInstructions,
  buildCameraSentence,
};
