'use strict';

/**
 * 分镜视频「按幕拆分」生成
 *
 * 背景：一条 15s 里塞 3 幕时，第二次转场附近画面会崩。
 * 实测（6 条 15s 成片，逐秒 Laplacian 方差）：
 *   - 分镜切换点与最后 1~2 秒最软，锐度掉到平均值的 1/3~1/5，亮度不掉（不是淡出）；
 *   - 双采工作流第二遍采样只有 8 步，放大 1.5× 后细节补不回来。
 *
 * 做法：每一幕单独生成一条单镜头（默认 5s 左右），
 * 「上一段的尾帧 → 下一段的首帧」保证接续，最后用 ffmpeg 拼回一条。
 *
 * 同时做提示词收紧：
 *   - 每一幕只允许一个主要动作、机位变化 ≤1 次；
 *   - 禁止在段内自行切镜/黑场/转场（转场交给拼接）；
 *   - 非末段要求「收势停稳」，方便下一段接。
 */

const path = require('path');
const fs = require('fs');

const BEAT_RE = /^分镜\s*(\d+)\s*[:：]\s*(\d+(?:\.\d+)?)\s*秒\s*[:：]?\s*([\s\S]*)$/;

/** 解析 universal_segment_text（「分镜k： Tk秒: 正文」一块一块） */
function parseUniversalBeats(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return { beats: [], styleLine: '', envLine: '' };
  const lines = raw.split('\n');
  let styleLine = '';
  let envLine = '';
  const beats = [];
  let current = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const m = t.match(BEAT_RE);
    if (m) {
      if (current) beats.push(current);
      current = {
        index: Number(m[1]) || beats.length + 1,
        seconds: Number(m[2]) > 0 ? Number(m[2]) : 5,
        text: (m[3] || '').trim(),
      };
      continue;
    }
    // 音频尾（音效/配乐）只给 H3 的音频字段用，不能并进分镜正文
    if (/^(音效|环境音|声音设计|配乐|背景音乐|音乐)\s*[:：]/.test(t)) continue;
    if (current) {
      current.text = current.text ? `${current.text}\n${t}` : t;
      continue;
    }
    if (/^画面风格|^Art style/i.test(t)) {
      styleLine = t;
      continue;
    }
    // 「生成一个由以下N个分镜组成的视频。」只说明整段结构，拆成单幕后无意义
    if (/^生成一个由/.test(t)) continue;
    envLine = envLine ? `${envLine}\n${t}` : t; // 「生成一个由以下…」「环境、光影…参考 @图片1」
  }
  if (current) beats.push(current);
  return { beats, styleLine, envLine };
}

/**
 * 单幕提示词：只做一件事 + 显式禁止自行切镜（转场由拼接完成）
 * @param {{styleLine?:string, envLine?:string, beat:object, index:number, total:number}} p
 */
function buildBeatPrompt({ styleLine, envLine, beat, index, total }) {
  const out = [];
  if (styleLine) out.push(styleLine);
  // 「生成一个由以下N个分镜组成的视频」这类整段说明要丢掉：这里只出单镜头
  const envOnly = String(envLine || '')
    .split('\n')
    .filter((l) => l.trim() && !/^生成一个由/.test(l.trim()))
    .join('\n');
  out.push(`生成一个单镜头、${beat.seconds} 秒的视频（第 ${index}/${total} 幕）。`);
  // 装饰性引号（贴纸文字/拟声词）会被音视频模型当成台词念出来 → 先去掉
  const beatText = require('./h3UniversalPrompt').stripDecorativeQuotes(beat.text);
  out.push(`分镜${index}/${total}：${beat.seconds}秒: ${beatText}`);
  if (envOnly) out.push(envOnly);
  out.push(
    '本镜头约束：单镜头连续画面，只完成上面这一个主要动作；机位变化不超过 1 次；'
      + '禁止分屏、宫格、拼图、字幕、黑场、闪白；不要在本镜头内切换场景或人物。'
  );
  // 音频约束：H3 是音视频联合生成，不写清楚它会自己加人声/念白（实测「无对白」也照样出声）
  const hasDialogue = /[:：]\s*["“][^"”]{2,}["”]/.test(beat.text) || /说[：:]\s*["“]/.test(beat.text);
  out.push(
    hasDialogue
      ? '音频：只保留台词人声与现场环境声、动作音效；不要旁白、不要额外配音、不要念出画面里的文字。'
      : '音频：仅保留现场环境声与动作音效（Foley）；不要人声、不要旁白、不要念白、不要念出画面中的任何文字。'
  );
  if (index > 1) {
    out.push('接续要求：起始画面延续上一镜头的空间、光线、人物站位与服装，不要重新构图。');
  }
  if (index < total) {
    out.push('收束要求：镜头结束时画面稳定，动作停在自然收势处，便于下一镜头接上。');
  } else {
    out.push('收束要求：这是本段最后一幕，动作自然收束，不要额外加结尾空镜或淡出。');
  }
  return out.join('\n');
}

/**
 * 单幕时长估算：
 *  - 台词按 ~4.5 字/秒（中文正常语速，含停顿）
 *  - 非台词描述按 ~12 字/秒（一个 5s 镜头塞 100+ 字描写是做不出来的）
 * 取两者较大值，并给最小 2 秒。
 */
const SPEECH_CHARS_PER_SEC = 4.5;
const PROSE_CHARS_PER_SEC = 12;
const MIN_BEAT_SECONDS = 2;
const MAX_BEAT_SECONDS = 5; // 短剧：一个 beat 只做一个动作，≤5 秒

function dialogueCharsOf(text) {
  const t = String(text || '');
  const quoted = t.match(/["“][^"”]{1,200}["”]/g) || [];
  return quoted.reduce((n, q) => n + Math.max(0, q.length - 2), 0);
}

/** 估算一幕需要多少秒（按台词与描写字数） */
function estimateBeatSeconds(text) {
  const t = String(text || '');
  const dlg = dialogueCharsOf(t);
  const prose = Math.max(0, t.length - dlg);
  const bySpeech = dlg / SPEECH_CHARS_PER_SEC;
  const byProse = prose / PROSE_CHARS_PER_SEC;
  const est = Math.max(bySpeech, byProse, MIN_BEAT_SECONDS);
  return Math.round(est * 2) / 2; // 0.5 秒步进
}

/** 去掉每幕开头那些「约束型」套话（buildBeatPrompt 会再补回去），它们不是内容 */
const BOILERPLATE_RE = /^单镜头[^；;。]{0,40}[；;，,]?\s*/;

function stripBoilerplate(text) {
  // 去掉拆句后残留在句首的标点（如「。手持跟拍…」）
  let t = String(text || '').replace(/^[。；;，,、\s]+/, '').trim();
  for (let i = 0; i < 3; i += 1) {
    const next = t.replace(BOILERPLATE_RE, '').trim();
    if (next === t) break;
    t = next;
  }
  return t;
}

/** 把一幕正文切成子句（优先句号/分号，再逗号） */
function clausesOf(text) {
  const bySentence = String(text || '')
    .split(/(?<=[。！？!?])\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  const out = [];
  for (const sentence of bySentence) {
    const parts = sentence.split(/(?<=[；;，,])\s*/).map((x) => x.trim()).filter(Boolean);
    if (parts.length <= 1) out.push(sentence);
    else out.push(...parts);
  }
  return out.filter(Boolean);
}

/**
 * 把一幕按字数预算装成若干段。
 * 预算来自 planBeats 算出的「每段目标字数」，保证每段装得进它分到的时长。
 */
function packBeat(beat, budgetChars) {
  const body = stripBoilerplate(beat.text);
  if (!body) return [beat];
  const budget = Math.max(24, Number(budgetChars) || 60);
  const clauses = clausesOf(body);
  const chunks = [];
  let cur = '';
  for (const clause of clauses) {
    if (cur && (cur.length + clause.length) > budget) {
      chunks.push(cur);
      cur = clause;
      continue;
    }
    cur = cur ? `${cur}${clause}` : clause;
  }
  if (cur) chunks.push(cur);
  // 末段过短（< 20 字）并回上一段，避免出现「14 字的空镜」
  while (chunks.length > 1 && chunks[chunks.length - 1].length < 20) {
    const tail = chunks.pop();
    chunks[chunks.length - 1] += tail;
  }
  if (chunks.length <= 1) return [{ ...beat, text: body }];
  return chunks.map((text) => ({ ...beat, text }));
}

/** 兼容旧调用：按 maxSeconds 折算字数预算 */
function splitOverlongBeats(beats, maxSeconds = MAX_BEAT_SECONDS) {
  const budget = Math.max(MIN_BEAT_SECONDS, Number(maxSeconds) || MAX_BEAT_SECONDS) * PROSE_CHARS_PER_SEC;
  const out = [];
  let splitCount = 0;
  for (const beat of Array.isArray(beats) ? beats : []) {
    const packed = packBeat(beat, budget);
    if (packed.length > 1) splitCount += packed.length - 1;
    out.push(...packed);
  }
  out.forEach((b, i) => {
    b.index = i + 1;
  });
  return { beats: out, splitCount };
}

/**
 * 按内容分配时长：以估算秒数为权重，缩放到 storyboard 总时长，
 * 每幕夹在 [MIN, MAX] 内，0.5 秒步进，余数补给最长的幕。
 */
function allocateBeatDurations(beats, totalSeconds) {
  const list = Array.isArray(beats) ? beats : [];
  if (!list.length) return [];
  const total = Number(totalSeconds) > 0 ? Number(totalSeconds) : list.reduce((a, b) => a + estimateBeatSeconds(b.text), 0);
  const weights = list.map((b) => estimateBeatSeconds(b.text));
  const sum = weights.reduce((a, b) => a + b, 0) || list.length;

  // 幕数不够填满总时长时（例如 2 幕要铺 15 秒），上限要放宽到平均值，否则成片会短于分镜时长
  const cap = Math.max(MAX_BEAT_SECONDS, total / Math.max(1, list.length));
  let out = weights.map((w) => {
    const raw = (total * w) / sum;
    const clamped = Math.min(cap, Math.max(MIN_BEAT_SECONDS, raw));
    return Math.round(clamped * 2) / 2;
  });

  // 夹取会导致总和偏离，按最大余量回填/回收
  for (let guard = 0; guard < 200; guard += 1) {
    const diff = Math.round((total - out.reduce((a, b) => a + b, 0)) * 2) / 2;
    if (Math.abs(diff) < 0.5) break;
    const step = diff > 0 ? 0.5 : -0.5;
    // 加时长选当前最短的（更接近内容需求）；减时长选最长的
    let idx = -1;
    if (step > 0) {
      let min = Infinity;
      out.forEach((v, i) => {
        if (v < cap && v < min) { min = v; idx = i; }
      });
    } else {
      let max = -Infinity;
      out.forEach((v, i) => {
        if (v > MIN_BEAT_SECONDS && v > max) { max = v; idx = i; }
      });
    }
    if (idx < 0) break;
    out[idx] = Math.round((out[idx] + step) * 2) / 2;
  }

  return list.map((b, i) => ({ ...b, seconds: out[i], estimated_seconds: weights[i] }));
}

/**
 * 全流程：按内容拆段 → 按内容分配总时长。
 * 目标：平均 ~4 秒一镜（15s → 4 幕左右），每段字数装得进它分到的秒数。
 */
function planBeats(beats, totalSeconds, opts = {}) {
  const list = (Array.isArray(beats) ? beats : []).map((b) => ({ ...b, text: stripBoilerplate(b.text) }));
  const total = Number(totalSeconds) > 0
    ? Number(totalSeconds)
    : list.reduce((a, b) => a + estimateBeatSeconds(b.text), 0) || 15;
  const totalChars = list.reduce((a, b) => a + String(b.text || '').length, 0);

  // 目标幕数：按时长算（默认 ~4 秒一镜），并限制上限，避免拆出一堆 2 秒碎镜（每条都要生成一次，很贵）
  const byDuration = Math.round(total / (Number(opts.targetBeatSeconds) > 0 ? Number(opts.targetBeatSeconds) : 4));
  const maxBeats = Number(opts.maxBeats) > 0 ? Number(opts.maxBeats) : 5;
  const targetBeats = Math.max(2, Math.min(maxBeats, byDuration));
  // 逐幕装箱；若装箱后幕数超过上限，就放大字数预算重装（最多迭代 3 次）
  let budgetChars = Math.max(24, Math.min(MAX_BEAT_SECONDS * PROSE_CHARS_PER_SEC, Math.ceil(totalChars / targetBeats)));
  let out = [];
  let splitCount = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    out = [];
    splitCount = 0;
    for (const beat of list) {
      const packed = packBeat(beat, budgetChars);
      if (packed.length > 1) splitCount += packed.length - 1;
      out.push(...packed);
    }
    if (out.length <= maxBeats) break;
    budgetChars = Math.ceil(budgetChars * 1.35);
  }
  out.forEach((b, i) => {
    b.index = i + 1;
  });

  const allocated = allocateBeatDurations(out, total);
  return { beats: allocated, splitCount, totalSeconds: allocated.reduce((a, b) => a + b.seconds, 0) };
}

function getFfmpegBin() {
  try {
    return require('../utils/ffmpegPath').getFfmpegPath();
  } catch (_) {
    return 'ffmpeg';
  }
}

function getStorageRoot() {
  const cfg = require('../config').loadConfig();
  const p = cfg.storage?.local_path || './data/storage';
  return path.isAbsolute(p) ? p : path.join(process.cwd(), p);
}

/** 取视频最后一帧（用于下一段首帧承接） */
function extractLastFrame(absVideoPath, outAbsPath, log) {
  try {
    const { spawnSync } = require('child_process');
    const r = spawnSync(
      getFfmpegBin(),
      ['-y', '-sseof', '-0.2', '-i', absVideoPath, '-frames:v', '1', '-q:v', '2', outAbsPath],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
    );
    if (r.status !== 0 || !fs.existsSync(outAbsPath)) {
      log.warn('[分段生视频] 取尾帧失败', { video: absVideoPath, stderr: String(r.stderr || '').slice(-300) });
      return null;
    }
    return outAbsPath;
  } catch (e) {
    log.warn('[分段生视频] 取尾帧异常', { error: e.message });
    return null;
  }
}

function absToRel(storageRoot, absPath) {
  return path.relative(storageRoot, absPath).split(path.sep).join('/');
}

function waitVideoGen(db, videoGenId, timeoutMs, log) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      let row = null;
      try {
        row = db
          .prepare('SELECT id, status, local_path, error_msg FROM video_generations WHERE id = ?')
          .get(Number(videoGenId));
      } catch (_) {}
      if (row && (row.status === 'completed' || row.status === 'failed')) return resolve(row);
      if (Date.now() - started > timeoutMs) {
        return resolve(row || { status: 'failed', error_msg: `分段生成超时（${Math.round(timeoutMs / 60000)} 分钟）` });
      }
      setTimeout(tick, 5000);
    };
    tick();
  });
}

/**
 * 启动「按幕拆分」生成（后台串行执行；返回 task_id 供前端轮询）
 * @returns {Promise<{ok:boolean, error?:string, task_id?:string, beats?:Array}>}
 */
async function startSegmentedVideo(db, log, storyboardId, opts = {}) {
  const videoService = require('./videoService');
  const taskService = require('./taskService');
  const sbId = Number(storyboardId);
  const sb = db
    .prepare(
      'SELECT id, episode_id, storyboard_number, duration, creation_mode, universal_segment_text, video_prompt, dialogue FROM storyboards WHERE id = ? AND deleted_at IS NULL'
    )
    .get(sbId);
  if (!sb) return { ok: false, error: 'storyboard not found' };
  // storyboards 表没有 drama_id：从所属剧集反查
  let dramaId = null;
  if (sb.episode_id != null) {
    try {
      const ep = db.prepare('SELECT drama_id FROM episodes WHERE id = ?').get(Number(sb.episode_id));
      if (ep && ep.drama_id != null) dramaId = Number(ep.drama_id);
    } catch (_) {}
  }

  const parsed = parseUniversalBeats(sb.universal_segment_text || '');
  const rawBeats = parsed.beats.length ? parsed.beats : parseUniversalBeats(sb.video_prompt || '').beats;
  if (rawBeats.length < 2) {
    return { ok: false, error: '该分镜只有一幕，不需要拆分（直接生成整条即可）' };
  }

  // 时长按内容分配（台词字数/描写字数），并把装不下的超长幕再拆开
  const planned = planBeats(
    rawBeats,
    Number(sb.duration) > 0 ? Number(sb.duration) : rawBeats.reduce((a, b) => a + b.seconds, 0),
    { targetBeatSeconds: opts.target_beat_seconds, maxBeats: opts.max_beats }
  );
  const plannedBeats = planned.beats;
  const total = plannedBeats.length;
  const totalSeconds = planned.totalSeconds;

  const task = taskService.createTask(db, log, 'video_segments', `storyboard_${sbId}`);
  const taskId = task.id;

  const storageRoot = getStorageRoot();
  let projectSubdir = '';
  try {
    projectSubdir = require('./storageLayout').getProjectStorageSubdir(db, dramaId) || '';
  } catch (_) {}
  const outDir = path.join(storageRoot, projectSubdir, 'videos');
  try {
    fs.mkdirSync(outDir, { recursive: true });
  } catch (_) {}

  const refs = Array.isArray(opts.reference_image_urls) ? opts.reference_image_urls : null;
  const baseImage = opts.first_frame_url || opts.image_url || null;

  taskService.updateTaskStatus(
    db,
    taskId,
    'processing',
    0,
    `按幕拆分：共 ${total} 幕（${plannedBeats.map((b) => b.seconds + 's').join(' + ')}），正在生成第 1 幕`
  );

  // 后台串行执行：每一幕都要等上一幕尾帧出来
  setImmediate(async () => {
    const clips = [];
    let failure = null;
    try {
      for (let i = 0; i < plannedBeats.length; i += 1) {
        const beat = plannedBeats[i];
        const prompt = buildBeatPrompt({
          styleLine: parsed.styleLine,
          envLine: parsed.envLine,
          beat,
          index: i + 1,
          total,
        });
        const firstFrame = i === 0 ? baseImage : clips[i - 1].lastFrameRel || baseImage;
        let item;
        try {
          item = videoService.createGeneration(db, log, {
            drama_id: dramaId,
            // storyboard_id 置空：避免每一幕都覆盖分镜成片（最后由拼接结果统一写入）
            storyboard_id: null,
            prompt,
            model: opts.model || null,
            duration: Math.max(1, Math.round(beat.seconds)),
            aspect_ratio: opts.aspect_ratio || null,
            resolution: opts.resolution || null,
            seed: opts.seed != null ? Number(opts.seed) : null,
            image_url: firstFrame,
            first_frame_url: firstFrame,
            reference_image_urls: refs || undefined,
          });
        } catch (e) {
          failure = `第 ${i + 1} 幕提交失败：${e.message}`;
          break;
        }
        const videoGenId = Number(item && item.id);
        try {
          db.prepare('UPDATE video_generations SET segment_storyboard_id = ?, segment_index = ? WHERE id = ?').run(
            sbId,
            i + 1,
            videoGenId
          );
        } catch (_) {
          /* 旧库无该列时忽略 */
        }
        taskService.updateTaskStatus(
          db,
          taskId,
          'processing',
          Math.round(((i + 0.1) / total) * 95),
          `第 ${i + 1}/${total} 幕生成中（${beat.seconds}s）`
        );
        const row = await waitVideoGen(db, videoGenId, Number(opts.timeout_ms) || 40 * 60 * 1000, log);
        if (!row || row.status !== 'completed' || !row.local_path) {
          failure = `第 ${i + 1} 幕生成失败：${(row && row.error_msg) || '无输出'}`;
          break;
        }
        const absVideo = path.join(storageRoot, row.local_path);
        const lastFrameAbs = path.join(outDir, `seg_${sbId}_${i + 1}_tail_${Date.now()}.jpg`);
        extractLastFrame(absVideo, lastFrameAbs, log);
        clips.push({
          videoGenId,
          absVideo,
          lastFrameRel: fs.existsSync(lastFrameAbs) ? absToRel(storageRoot, lastFrameAbs) : null,
        });
        taskService.updateTaskStatus(
          db,
          taskId,
          'processing',
          Math.round(((i + 1) / total) * 95),
          `第 ${i + 1}/${total} 幕完成`
        );
      }

      if (failure) {
        taskService.updateTaskError(db, taskId, failure);
        log.error('[分段生视频] 失败', { storyboard_id: sbId, error: failure });
        return;
      }

      // 拼接
      const mergedAbs = path.join(outDir, `vg_sb${sbId}_seg_${Date.now()}.mp4`);
      const mergeService = require('./videoMergeService');
      const okMerge = mergeService.runFfmpegConcat(clips.map((c) => c.absVideo), mergedAbs, log);
      if (!okMerge || !fs.existsSync(mergedAbs)) {
        const msg = '分幕拼接失败（ffmpeg concat）';
        taskService.updateTaskError(db, taskId, msg);
        log.error('[分段生视频] 拼接失败', { storyboard_id: sbId });
        return;
      }
      const mergedRel = absToRel(storageRoot, mergedAbs);
      const now = new Date().toISOString();
      const publicUrl = `/static/${mergedRel}`;
      // 写一条成片记录（storyboard_id 指向分镜）+ 更新分镜字段
      let finalGenId = null;
      try {
        db.prepare(
          `INSERT INTO video_generations
             (drama_id, storyboard_id, provider, prompt, model, duration, aspect_ratio, resolution, image_url,
              reference_image_urls, video_url, local_path, status, completed_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`
        ).run(
          dramaId,
          sbId,
          opts.provider || 'comfyui',
          `【按幕拆分 ${total} 幕拼接】${plannedBeats.map((b) => `${b.seconds}s:${b.text}`).join(' / ').slice(0, 2000)}`,
          opts.model || null,
          totalSeconds,
          opts.aspect_ratio || null,
          opts.resolution || null,
          baseImage,
          refs ? JSON.stringify(refs) : null,
          publicUrl,
          mergedRel,
          now,
          now,
          now
        );
        finalGenId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
      } catch (e) {
        log.warn('[分段生视频] 写成片记录失败（继续更新分镜）', { error: e.message });
      }
      try {
        db.prepare('UPDATE storyboards SET video_url = ?, local_path = ?, updated_at = ? WHERE id = ?').run(
          publicUrl,
          mergedRel,
          now,
          sbId
        );
      } catch (_) {}
      taskService.updateTaskResult(db, taskId, {
        video_generation_id: finalGenId,
        video_url: publicUrl,
        local_path: mergedRel,
        segments: clips.length,
        beats: plannedBeats.map((b) => ({ index: b.index, seconds: b.seconds })),
        status: 'completed',
      });
      log.info('[分段生视频] 完成', {
        storyboard_id: sbId,
        segments: clips.length,
        total_seconds: totalSeconds,
        beats: plannedBeats.map((b) => b.seconds),
        local_path: mergedRel,
      });
    } catch (e) {
      taskService.updateTaskError(db, taskId, e.message);
      log.error('[分段生视频] 异常', { storyboard_id: sbId, error: e.message });
    }
  });

  return { ok: true, task_id: taskId, beats: plannedBeats, split_count: planned.splitCount, total_seconds: totalSeconds };
}

/** 查询某分镜的分幕记录（供前端展示进度） */
function listSegments(db, storyboardId) {
  try {
    return db
      .prepare(
        `SELECT id, segment_index, duration, status, local_path, video_url, error_msg, created_at
           FROM video_generations
          WHERE segment_storyboard_id = ? AND deleted_at IS NULL
          ORDER BY segment_index ASC, id ASC`
      )
      .all(Number(storyboardId));
  } catch (_) {
    return [];
  }
}

module.exports = {
  parseUniversalBeats,
  buildBeatPrompt,
  estimateBeatSeconds,
  stripBoilerplate,
  clausesOf,
  packBeat,
  splitOverlongBeats,
  allocateBeatDurations,
  planBeats,
  startSegmentedVideo,
  listSegments,
};
