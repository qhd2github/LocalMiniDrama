/**
 * 规范化全能片段里「分镜k： X秒:」时长：单条时对齐总时长；多条时按比例缩放使秒数之和等于 totalSec。
 * @param {string} text
 * @param {string} durationLabel 展示用总时长（与 totalSec 一致，如 "15" 或 "5.5"）
 * @param {number} totalSec 本条数据库分镜/API 片段总秒数
 */
function normalizeUniversalSegmentShotDurations(text, durationLabel, totalSec) {
  if (!text || typeof text !== 'string' || !durationLabel) return text;
  const total = Number(totalSec);
  if (!Number.isFinite(total) || total <= 0) return text;

  const lines = text.split(/\r?\n/);
  /** @type {{ i: number, k: number, sec: number, rest: string }[]} */
  const hits = [];
  const headRe = /^\s*分镜(\d+)\s*[:：]\s*([\d.]+)\s*秒\s*[:：]\s*/i;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(headRe);
    if (!m) continue;
    const k = Number(m[1]);
    const sec = Number(m[2]);
    const rest = lines[i].slice(m[0].length);
    if (Number.isFinite(k) && k >= 1) hits.push({ i, k, sec: Number.isFinite(sec) && sec > 0 ? sec : 1, rest });
  }
  if (hits.length === 0) return text;

  hits.sort((a, b) => a.k - b.k || a.i - b.i);
  const uniq = [];
  const seenK = new Set();
  for (const h of hits) {
    if (seenK.has(h.k)) continue;
    seenK.add(h.k);
    uniq.push(h);
  }
  if (uniq.length === 0) return text;

  const fmt = (x) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 10) / 10));

  if (uniq.length === 1 && uniq[0].k === 1) {
    const { i } = uniq[0];
    lines[i] = lines[i].replace(headRe, `分镜1： ${durationLabel}秒: `);
    return lines.join('\n');
  }

  const weights = uniq.map((h) => Math.max(0.05, h.sec));
  const wsum = weights.reduce((a, b) => a + b, 0);
  let allocated = 0;
  const newSecs = uniq.map((_, idx) => {
    if (idx === uniq.length - 1) {
      const last = Math.round((total - allocated) * 10) / 10;
      return Math.max(0.1, last);
    }
    const raw = (total * weights[idx]) / wsum;
    const v = Math.max(0.1, Math.round(raw * 10) / 10);
    allocated += v;
    return v;
  });
  const sumMid = newSecs.slice(0, -1).reduce((a, b) => a + b, 0);
  newSecs[newSecs.length - 1] = Math.max(0.1, Math.round((total - sumMid) * 10) / 10);
  const sumAll = newSecs.reduce((a, b) => a + b, 0);
  if (sumAll > total + 0.05 || newSecs[newSecs.length - 1] < 0.09) {
    const each = Math.max(0.1, Math.round((total / uniq.length) * 10) / 10);
    for (let i = 0; i < uniq.length - 1; i++) newSecs[i] = each;
    newSecs[uniq.length - 1] = Math.max(0.1, Math.round((total - each * (uniq.length - 1)) * 10) / 10);
  }

  for (let j = 0; j < uniq.length; j++) {
    const { i, k } = uniq[j];
    const lab = fmt(newSecs[j]);
    lines[i] = lines[i].replace(headRe, `分镜${k}： ${lab}秒: `);
  }
  return lines.join('\n');
}


/** 中文正文字数预算（与提示词里的「约 12 字/秒」一致） */
const CHARS_PER_SECOND = 12;
/** 单条成片 API 的时长上限（H3/Seedance 通用 4–15 秒） */
const MAX_CLIP_SECONDS = 15;
const MIN_CLIP_SECONDS = 4;

/**
 * 解析「分镜k： X秒: 正文」，返回每拍的正文长度（去掉音效/配乐尾行）。
 * @returns {{ k: number, chars: number, lineIndex: number }[]}
 */
function parseUniversalBeatsForBudget(text) {
  const lines = String(text || '').split(new RegExp('\\r?\\n'));
  const headRe = new RegExp('^\\s*分镜(\\d+)\\s*[:：]\\s*([0-9.]+)\\s*秒\\s*[:：]\\s*(.*)$');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(headRe);
    if (!m) continue;
    out.push({ k: Number(m[1]) || out.length + 1, chars: String(m[3] || '').trim().length, lineIndex: i });
  }
  return out;
}

/**
 * 按文案字数推算这一整段需要多少秒：每拍 ceil(字数 / 12)，合计后夹在 4–15 秒。
 * 用途：文案写超了就把「时长」撑上去（不改一个字），避免 4 秒塞 96 字导致视频压缩/人物闪现。
 * @returns {{ neededSeconds: number, beats: {k:number, chars:number, seconds:number}[] } | null}
 */
function estimateUniversalSegmentSeconds(text) {
  const beats = parseUniversalBeatsForBudget(text);
  if (!beats.length) return null;
  const detailed = beats.map((b) => ({
    k: b.k,
    chars: b.chars,
    seconds: Math.max(2, Math.ceil(b.chars / CHARS_PER_SECOND)),
  }));
  const raw = detailed.reduce((sum, b) => sum + b.seconds, 0);
  const neededSeconds = Math.min(MAX_CLIP_SECONDS, Math.max(MIN_CLIP_SECONDS, raw));
  return { neededSeconds, beats: detailed };
}

module.exports = { normalizeUniversalSegmentShotDurations, estimateUniversalSegmentSeconds, parseUniversalBeatsForBudget, CHARS_PER_SECOND, MAX_CLIP_SECONDS };
