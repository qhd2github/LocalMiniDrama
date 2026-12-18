'use strict';

/**
 * 分镜「节奏」策略
 *
 * 现状问题（实测本项目 6 个分镜）：
 *   - 6 个镜头全是 15s，90s 只切 6 刀（平均 15s/镜头）→ 观感平淡；
 *   - 景别只在中景/近景之间来回，没有特写/远景做对比；
 *   - 原因：项目「每镜时长」被写成 15，AI 就按 15s 一个画面铺满，缺少剪辑节奏。
 *
 * 这里的策略：用「平均镜头时长 + 每 30 秒切点数 + 景别阶梯」约束节奏，
 * 并在生成后做一次体检（必要时把明显超长的镜头按动作分句拆成两镜）。
 */

// max = 单镜硬上限；avg = 目标平均；cutsPer30s = 每 30 秒切点数
// 短剧默认「单镜 ≤5 秒 + 单一动作」，所以 max 统一压到 5
const PROFILES = {
  loose: { key: 'loose', label: '从容', avg: 5, max: 5, min: 3, cutsPer30s: 4 },
  standard: { key: 'standard', label: '标准', avg: 5, max: 5, min: 2.5, cutsPer30s: 5 },
  tight: { key: 'tight', label: '紧凑', avg: 4.5, max: 5, min: 2, cutsPer30s: 6 },
  fast: { key: 'fast', label: '极快', avg: 3.5, max: 5, min: 1.5, cutsPer30s: 8 },
};

/** 单镜硬上限（秒）：短剧一个 beat 只做一个动作，超过就拆 */
const DEFAULT_MAX_SHOT_SECONDS = 5;

const DEFAULT_PACE = 'tight';

function resolveProfile(name) {
  const key = String(name || '').trim().toLowerCase();
  return PROFILES[key] || PROFILES[DEFAULT_PACE];
}

/** 从 cfg 里读节奏档位：storyboard.pace / app.storyboard_pace，缺省紧凑 */
function resolvePaceFromCfg(cfg) {
  // __storyboardPace 由服务层从「全局设置」注入，优先级最高
  const raw = cfg?.__storyboardPace ?? cfg?.storyboard?.pace ?? cfg?.app?.storyboard_pace ?? '';
  return resolveProfile(raw);
}

/** 单镜硬上限：cfg.__storyboardMaxShot → storyboard.max_shot_seconds → 5 */
function resolveMaxShotSeconds(cfg) {
  const raw = cfg?.__storyboardMaxShot ?? cfg?.storyboard?.max_shot_seconds;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_SHOT_SECONDS;
}

/**
 * 节奏契约文本（注入分镜生成提示词）
 * @param {object} profile resolveProfile() 结果
 * @param {number} [totalSeconds] 本集目标总时长
 */
function buildPaceContract(profile, totalSeconds, maxShotSeconds) {
  const p = profile || PROFILES[DEFAULT_PACE];
  const hardMax = Number(maxShotSeconds) > 0 ? Number(maxShotSeconds) : DEFAULT_MAX_SHOT_SECONDS;
  const total = Number(totalSeconds) > 0 ? Number(totalSeconds) : 0;
  const lines = [
    `【剪辑节奏契约（硬性，优先级高于"每镜时长"）】`,
    `- 平均每镜 ≈ ${p.avg} 秒；无对白动作镜最短 ${Math.min(p.min, hardMax)} 秒、**最长 ${hardMax} 秒**；含对白镜以 4.5 字/秒读完台词为准，最长 15 秒（一句台词不要拆断）。`,
    `- 每 30 秒至少 ${p.cutsPer30s} 个切点（即平均不超过 ${(30 / p.cutsPer30s).toFixed(1)} 秒切一次）。`,
    `- **禁止把所有镜头都写成同一个时长**；对话密集处 2~4 秒正反打快切，情绪落点用一个 ${Math.max(3, hardMax - 1)}~${hardMax} 秒的镜头压住。`,
    `- **景别必须有阶梯与对比**：建立/转场用远景或大远景，交互用中景，情绪与细节必须用近景或特写；同一景别禁止连续出现 2 次。`,
    `- **每 60 秒至少出现 1 个特写（关键道具/眼神/手部）+ 1 个远景（交代空间或人物孤立感）**。`,
    `- 对话场景优先「正反打 / 过肩」；动作转折处插入 1 个短促插入镜头（手、脚步、门缝、纸片等）。`,
    `- **每一镜必须有信息增量**（新动作、新信息或情绪反转）；同一件事不要拆成两个只换景别的镜头。`,
  ];
  if (total > 0) {
    const minShots = Math.max(2, Math.ceil(total / p.avg));
    lines.push(`- 本段总时长约 ${total} 秒，因此镜头数应 **≥ ${minShots} 个**（当前写法若少于该数量说明节奏太拖）。`);
  }
  return lines.join('\n');
}

/** 景别归一化：把各种写法收成 5 档，便于做节奏分析 */
function normalizeShotType(raw) {
  const s = String(raw || '');
  if (/大远景|extreme long/i.test(s)) return '大远景';
  if (/远景|全景|long shot|wide/i.test(s)) return '远景';
  if (/中景|medium/i.test(s)) return '中景';
  if (/近景|medium close/i.test(s)) return '近景';
  if (/特写|close-?up/i.test(s)) return '特写';
  return s ? s.slice(0, 4) : '';
}

/** 节奏体检：指标 + 告警（只读，不改数据） */
function analyzeRhythm(shots, opts = {}) {
  const maxShotSeconds = Number(opts.maxShotSeconds) > 0 ? Number(opts.maxShotSeconds) : DEFAULT_MAX_SHOT_SECONDS;
  const list = Array.isArray(shots) ? shots : [];
  const durations = list.map((s) => Number(s.duration) || 0).filter((d) => d > 0);
  const total = durations.reduce((a, b) => a + b, 0);
  const count = list.length;
  const avg = durations.length ? total / durations.length : 0;
  const types = list.map((s) => normalizeShotType(s.shot_type));
  let sameTypeRuns = 0;
  for (let i = 1; i < types.length; i += 1) if (types[i] && types[i] === types[i - 1]) sameTypeRuns += 1;
  const closeups = types.filter((t) => t === '特写' || t === '近景').length;
  const wides = types.filter((t) => t === '远景' || t === '大远景').length;
  const cutsPer30s = total > 0 ? (count / total) * 30 : 0;

  const overMax = list.filter((s) => {
    const dur = Number(s.duration) || 0;
    const hasDialogue = String(s.dialogue || '').trim().length > 0;
    return dur > maxShotSeconds && !hasDialogue;
  }).length;
  let typed = 0;
  try {
    const shotLibrary = require('./shotLibrary');
    typed = list.filter((sh) => shotLibrary.detectShotTypeName(sh.action)).length;
  } catch (_) {}

  const warnings = [];
  if (overMax > 0) warnings.push(`${overMax} 个镜头超过单镜上限 ${maxShotSeconds}s（应拆成单一动作的短镜）`);
  if (total > 0 && avg > maxShotSeconds) warnings.push(`平均 ${avg.toFixed(1)}s/镜头偏拖（建议 ≤${maxShotSeconds}s）`);
  if (count >= 3 && typed === 0) warnings.push('没有使用镜头类型（action 应以「反应镜头：」这类类型名开头）');
  if (sameTypeRuns > 0) warnings.push(`有 ${sameTypeRuns} 处连续同景别`);
  if (cutPer30Low(cutsPer30s)) warnings.push(`每 30 秒仅 ${cutsPer30s.toFixed(1)} 个切点`);
  if (total >= 60 && closeups === 0) warnings.push('没有近景/特写，缺少情绪落点');
  if (total >= 60 && wides === 0) warnings.push('没有远景，缺少空间交代');

  return {
    count,
    total_seconds: Math.round(total * 10) / 10,
    avg_seconds: Math.round(avg * 10) / 10,
    min_seconds: durations.length ? Math.min(...durations) : 0,
    max_seconds: durations.length ? Math.max(...durations) : 0,
    cuts_per_30s: Math.round(cutsPer30s * 10) / 10,
    shot_types: types,
    closeup_count: closeups,
    wide_count: wides,
    same_type_runs: sameTypeRuns,
    over_max_shots: overMax,
    typed_shots: typed,
    max_shot_seconds: maxShotSeconds,
    warnings,
  };
}

function cutPer30Low(cutsPer30s) {
  return Number(cutsPer30s) > 0 && Number(cutsPer30s) < 2;
}

/** 按动作分句找切分点（返回两段文本，找不到返回 null） */
function splitActionClauses(action) {
  const text = String(action || '').trim();
  if (!text) return null;
  const parts = text.split(/(?<=[，,；;。])\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  // 在中间附近找切点，保证两段都够长
  let best = null;
  let bestScore = Infinity;
  for (let i = 1; i < parts.length; i += 1) {
    const a = parts.slice(0, i).join('');
    const b = parts.slice(i).join('');
    if (a.length < 6 || b.length < 6) continue;
    const score = Math.abs(a.length - b.length);
    if (score < bestScore) {
      bestScore = score;
      best = { first: a, second: b };
    }
  }
  return best;
}

/**
 * 把明显超长的镜头按动作分句拆成两镜（有对白的镜头不拆，避免把台词截断）
 * @returns {{shots: Array, splitCount: number}}
 */
function splitOverlongShots(shots, maxSeconds) {
  const limit = Number(maxSeconds) > 0 ? Number(maxSeconds) : PROFILES[DEFAULT_PACE].max;
  const minShot = PROFILES[DEFAULT_PACE].min;
  const out = [];
  let splitCount = 0;
  for (const shot of Array.isArray(shots) ? shots : []) {
    const dur = Number(shot.duration) || 0;
    const hasDialogue = String(shot.dialogue || '').trim().length > 0;
    if (dur <= limit || hasDialogue) {
      out.push(shot);
      continue;
    }
    const split = splitActionClauses(shot.action);
    if (!split) {
      out.push(shot);
      continue;
    }
    const ratio = split.first.length / (split.first.length + split.second.length);
    let firstDur = Math.round(dur * ratio * 10) / 10;
    if (firstDur < minShot) firstDur = minShot;
    if (dur - firstDur < minShot) firstDur = dur - minShot;
    const secondDur = Math.round((dur - firstDur) * 10) / 10;
    splitCount += 1;
    out.push({
      ...shot,
      duration: firstDur,
      action: split.first,
      result: shot.result ? `${String(shot.result).slice(0, 40)}（动作前半段）` : '',
      is_primary: shot.is_primary,
    });
    out.push({
      ...shot,
      shot_number: null, // 稍后统一重排
      storyboard_number: null,
      duration: secondDur,
      action: split.second,
      is_primary: 0,
    });
  }
  // 重排镜号（保持顺序）
  out.forEach((s, i) => {
    s.shot_number = i + 1;
    if ('storyboard_number' in s) s.storyboard_number = i + 1;
  });
  return { shots: out, splitCount };
}

/**
 * 节奏归一化：超长镜头按分句拆 + 返回体检报告
 * @param {Array} shots
 * @param {{pace?:string|object, allowSplit?:boolean}} opts
 */
function normalizeRhythm(shots, opts = {}) {
  const profile = typeof opts.pace === 'object' && opts.pace ? opts.pace : resolveProfile(opts.pace);
  const maxShotSeconds = Number(opts.maxShotSeconds) > 0 ? Number(opts.maxShotSeconds) : DEFAULT_MAX_SHOT_SECONDS;
  const before = analyzeRhythm(shots, { maxShotSeconds });
  let next = shots;
  let splitCount = 0;
  if (opts.allowSplit !== false) {
    // 反复拆，直到没有镜头超过上限（或拆不动了）
    let cur = shots;
    for (let round = 0; round < 3; round += 1) {
      const res = splitOverlongShots(cur, maxShotSeconds);
      splitCount += res.splitCount;
      cur = res.shots;
      if (res.splitCount === 0) break;
    }
    next = cur;
  }
  const after = analyzeRhythm(next, { maxShotSeconds });
  return {
    shots: next,
    splitCount,
    before,
    after,
    report: {
      pace: profile.key,
      split_count: splitCount,
      before_avg: before.avg_seconds,
      after_avg: after.avg_seconds,
      after_count: after.count,
      cuts_per_30s: after.cuts_per_30s,
      warnings: after.warnings,
    },
  };
}

module.exports = {
  PROFILES,
  DEFAULT_PACE,
  resolveProfile,
  resolvePaceFromCfg,
  resolveMaxShotSeconds,
  DEFAULT_MAX_SHOT_SECONDS,
  buildPaceContract,
  normalizeShotType,
  analyzeRhythm,
  splitActionClauses,
  splitOverlongShots,
  normalizeRhythm,
};
