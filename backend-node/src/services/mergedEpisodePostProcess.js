/**
 * 整集合并后的后处理：对白 TTS 轨、解说旁白轨+SRT、右下角文字水印（可组合）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getFfmpegPath, getFfprobePath } = require('../utils/ffmpegPath');

function ffprobeDurationSec(filePath) {
  const probe = getFfprobePath();
  const r = spawnSync(
    probe,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 }
  );
  if (r.status !== 0) return null;
  const d = parseFloat(String(r.stdout || '').trim());
  return Number.isFinite(d) && d > 0 ? d : null;
}

function formatSrtTimestamp(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const z = Math.floor(ms % 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)},${String(z).padStart(3, '0')}`;
}

/** 单条字幕最多显示的字数（中文） */
const SUBTITLE_MAX_CHARS = 18;

function stripOuterQuotes(text) {
  return String(text || '')
    .trim()
    .replace(/^[“"「『]+/, '')
    .replace(/[”"」』]+$/, '')
    .trim();
}

/**
 * 从分镜对白里提取要显示的台词（去掉「角色：」前缀和包裹引号）。
 * 同一行可能有多个「角色："台词"」片段，会逐个提取。
 */
function extractDialogueSubtitleSegments(dialogue) {
  const raw = String(dialogue || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return [];
  const segments = [];
  const quotedRe = /[^\s：:“”"「」『』]{1,12}\s*[：:]\s*(?:“([^”]*)”|"([^"]*)"|「([^」]*)」|『([^』]*)』)/g;
  let m;
  while ((m = quotedRe.exec(raw))) {
    const t = String(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (t) segments.push(t);
  }
  if (segments.length > 0) return segments;
  return raw
    .split(/\n+/)
    .map((line) => {
      let t = line.trim();
      if (!t) return '';
      // 只去掉行首的「角色：」，避免把「12:30」这类时间误判成角色
      t = t.replace(/^[\u4e00-\u9fa5A-Za-z·][\u4e00-\u9fa5A-Za-z0-9_·]{0,11}\s*[：:]\s*/, '');
      return stripOuterQuotes(t);
    })
    .filter(Boolean);
}

/** 按句末标点拆成句子（保留标点），用于把台词对应到多拍提示词里的子分镜 */
function splitSubtitleSentences(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const sentences = s.match(/[^。！？!?；;…]+[。！？!?；;…]*|[。！？!?；;…]+/g) || [s];
  return sentences.map((x) => x.trim()).filter(Boolean);
}

/** 按标点和长度把一段字幕文案切成适合屏幕阅读的短句 */
function splitSubtitleChunks(text, maxChars = SUBTITLE_MAX_CHARS) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const limit = Math.max(6, Number(maxChars) || SUBTITLE_MAX_CHARS);
  const sentences = splitSubtitleSentences(s);
  const chunks = [];
  const pushPiece = (piece) => {
    const p = String(piece || '').trim();
    if (p) chunks.push(p);
  };
  for (const sent of sentences) {
    let rest = sent.trim();
    while (rest) {
      const chars = Array.from(rest);
      if (chars.length <= limit) {
        pushPiece(rest);
        break;
      }
      let cut = limit;
      for (let i = Math.min(limit, chars.length) - 1; i >= Math.max(4, Math.floor(limit / 2)); i -= 1) {
        if (/[，,、：:\s]/.test(chars[i])) {
          cut = i + 1;
          break;
        }
      }
      pushPiece(chars.slice(0, cut).join(''));
      rest = chars.slice(cut).join('').trim();
    }
  }
  // 把相邻的过短片段合并，避免闪出两三个字的碎片
  const merged = [];
  for (const c of chunks) {
    const last = merged[merged.length - 1];
    if (last && Array.from(last).length + Array.from(c).length <= limit) {
      merged[merged.length - 1] = last + c;
    } else {
      merged.push(c);
    }
  }
  return merged;
}

/**
 * 解析全能分镜提示词里的子分镜（拍）：
 *   「分镜1： 2秒: …… 分镜2： 3秒: ……」（可能在同一行，也可能分行）
 * 返回 [{ index, durationSec, body }]。解析不到时返回 []，调用方回退到按整段时长铺开。
 */
function parseSubShotBeats(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return [];
  const re = /(?:^|\s)(?:分镜|镜头)\s*(\d+)\s*[：:]\s*/g;
  const marks = [];
  let m;
  while ((m = re.exec(src))) {
    marks.push({ index: Number(m[1]), matchStart: m.index, bodyStart: m.index + m[0].length });
  }
  if (marks.length === 0) return [];
  const beats = [];
  for (let i = 0; i < marks.length; i++) {
    const nextStart = i + 1 < marks.length ? marks[i + 1].matchStart : src.length;
    const afterHeader = src.slice(marks[i].bodyStart, nextStart);
    const dm = afterHeader.match(/^\s*(\d+(?:\.\d+)?)\s*(?:秒|s|sec(?:onds?)?)\s*[：:，,\-]?\s*/i);
    const durationSec = dm ? Number(dm[1]) : null;
    const body = (dm ? afterHeader.slice(dm[0].length) : afterHeader).trim();
    // 提示词尾部常有「音效：…」「配乐：…」，不能算进最后一个子分镜
    const cleanedBody = body
      .replace(/\n?\s*(?:音效|配乐)\s*[：:][\s\S]*$/, '')
      .trim();
    if (!cleanedBody) continue;
    beats.push({ index: marks[i].index, durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null, body: cleanedBody });
  }
  return beats;
}

function normalizeBeatMatchText(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function subtitleWeight(chunk) {
  const spoken = Array.from(String(chunk || '')).filter(
    (ch) => !/[，。！？!?；;：:、\s“”"「」『』…]/.test(ch)
  );
  return Math.max(1, spoken.length);
}

/** 按字数比例把若干字幕片段铺满 [startMs, startMs + durationMs] */
function distributeSubtitleCues(pieces, startMs, durationMs) {
  if (!Array.isArray(pieces) || pieces.length === 0) return [];
  const start = Math.max(0, Number(startMs) || 0);
  const duration = Math.max(200, Number(durationMs) || 0);
  const weights = pieces.map(subtitleWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return pieces.map((text, i) => {
    const from = start + Math.round((duration * acc) / total);
    acc += weights[i];
    const to = start + Math.round((duration * acc) / total);
    return { startMs: from, endMs: Math.max(from + 1, to), text };
  });
}

/**
 * 把台词句子对应到多拍提示词里的子分镜，再按子分镜的时间段出字幕。
 * 这样「一个片段里第 2 拍才说话」时，字幕会等到第 2 拍再出现。
 * 匹配不到任何子分镜时返回 null（调用方回退到整段铺开）。
 */
function buildBeatAlignedSubtitleCues({ sentences, beats, startMs, durationMs, maxChars = SUBTITLE_MAX_CHARS }) {
  if (!sentences.length || !beats.length) return null;
  const beatNorm = beats.map((b) => normalizeBeatMatchText(b.body));
  const assigned = new Array(sentences.length).fill(-1);
  let lastBeat = 0;
  let matchedCount = 0;
  for (let i = 0; i < sentences.length; i++) {
    const n = normalizeBeatMatchText(sentences[i]);
    if (!n) continue;
    let found = -1;
    // 同一句话可能在提示词里出现多次；优先从上一个命中位置往后找
    for (let b = lastBeat; b < beatNorm.length; b++) {
      if (beatNorm[b].includes(n)) { found = b; break; }
    }
    if (found < 0) {
      for (let b = 0; b < beatNorm.length; b++) {
        if (beatNorm[b].includes(n)) { found = b; break; }
      }
    }
    if (found >= 0) {
      assigned[i] = found;
      lastBeat = found;
      matchedCount += 1;
    }
  }
  if (matchedCount === 0) return null;
  // 没匹配上的句子跟随最近的上一个命中拍；开头未命中的跟随第一个命中拍
  const firstAssigned = assigned.find((a) => a >= 0);
  let carry = -1;
  for (let i = 0; i < assigned.length; i++) {
    if (assigned[i] >= 0) carry = assigned[i];
    else if (carry >= 0) assigned[i] = carry;
  }
  for (let i = 0; i < assigned.length; i++) {
    if (assigned[i] < 0) assigned[i] = firstAssigned ?? 0;
  }

  const actualMs = Math.max(200, Number(durationMs) || 0);
  const planned = beats.map((b) => (Number(b.durationSec) > 0 ? Number(b.durationSec) : null));
  const useEqual = planned.some((d) => d == null);
  const totalPlanned = useEqual ? beats.length : planned.reduce((a, b) => a + b, 0);
  const beatMs = beats.map((b, i) => (
    useEqual || !(totalPlanned > 0)
      ? actualMs / beats.length
      : (actualMs * planned[i]) / totalPlanned
  ));

  const groups = new Map();
  sentences.forEach((sentence, i) => {
    const b = assigned[i];
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push(sentence);
  });

  const cues = [];
  let cursorMs = Math.max(0, Number(startMs) || 0);
  for (let b = 0; b < beats.length; b++) {
    const beatStart = cursorMs;
    const beatDuration = beatMs[b];
    cursorMs += beatDuration;
    const list = groups.get(b);
    if (!list || list.length === 0) continue;
    // 同一拍内的短句合并成一条字幕（「背不走？砸！」不应拆成两条一闪而过）
    let mergedText = '';
    for (const sentence of list) {
      if (!mergedText) {
        mergedText = sentence;
      } else {
        const prev = mergedText[mergedText.length - 1] || '';
        const next = sentence[0] || '';
        const needSpace = /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next);
        mergedText += (needSpace ? ' ' : '') + sentence;
      }
    }
    const pieces = splitSubtitleChunks(mergedText, maxChars);
    cues.push(...distributeSubtitleCues(pieces, beatStart, beatDuration));
  }
  return cues;
}

/**
 * 一个分镜的字幕：有对白就用对白，没有对白才退回解说旁白。
 * 多拍片段（提示词里有「分镜1：2秒 / 分镜2：3秒」）会先把台词对到对应子分镜，
 * 再在该子分镜的时间段内按字数比例铺开；匹配不上时才铺满整个片段。
 */
function buildSceneSubtitleCues({ dialogue, narration, universalText, startMs, durationMs, maxChars = SUBTITLE_MAX_CHARS }) {
  const dialogueSegments = extractDialogueSubtitleSegments(dialogue);
  if (dialogueSegments.length > 0) {
    const beats = parseSubShotBeats(universalText);
    if (beats.length > 0) {
      const sentences = [];
      for (const seg of dialogueSegments) sentences.push(...splitSubtitleSentences(seg));
      const beatCues = buildBeatAlignedSubtitleCues({ sentences, beats, startMs, durationMs, maxChars });
      if (beatCues) return beatCues;
    }
    let pieces = [];
    for (const seg of dialogueSegments) pieces.push(...splitSubtitleChunks(seg, maxChars));
    return distributeSubtitleCues(pieces, startMs, durationMs);
  }
  return distributeSubtitleCues(splitSubtitleChunks(narration, maxChars), startMs, durationMs);
}

/** 把分镜的 video_url 映射回本地文件（用于读取片段真实时长，字幕时间轴才能和成片对齐） */
function resolveSceneLocalPath(videoUrl, storageRoot) {
  const raw = String(videoUrl || '').trim();
  if (!raw) return null;
  try {
    if (fs.existsSync(raw)) return raw;
  } catch (_) {}
  const m = raw.match(/\/static\/(.+?)(?:[?#].*)?$/);
  if (!m || !storageRoot) return null;
  let rel = m[1];
  try {
    rel = decodeURIComponent(rel);
  } catch (_) {}
  const abs = path.join(storageRoot, rel.replace(/\//g, path.sep));
  try {
    return fs.existsSync(abs) ? abs : null;
  } catch (_) {
    return null;
  }
}

/** 字幕字体：优先系统中文字体，缺失时交给 libass 回退 */
function getSubtitleFontName() {
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const candidates = [
      ['msyh.ttc', 'Microsoft YaHei'],
      ['msyhbd.ttc', 'Microsoft YaHei'],
      ['simhei.ttf', 'SimHei'],
      ['simsun.ttc', 'SimSun'],
    ];
    for (const [file, name] of candidates) {
      if (fs.existsSync(path.join(root, 'Fonts', file))) return name;
    }
    return 'Microsoft YaHei';
  }
  if (process.platform === 'darwin') return 'PingFang SC';
  return 'Noto Sans CJK SC';
}

function buildAtempoChain(factor) {
  if (!Number.isFinite(factor) || factor <= 0) return null;
  if (Math.abs(factor - 1) < 0.002) return null;
  const parts = [];
  let f = factor;
  while (f > 2.001) {
    parts.push('atempo=2');
    f /= 2;
  }
  while (f < 0.499) {
    parts.push('atempo=0.5');
    f /= 0.5;
  }
  parts.push(`atempo=${Math.min(2, Math.max(0.5, f))}`);
  return parts.join(',');
}

function escapeFfmpegPath(absPath) {
  let s = path.resolve(absPath).replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(s)) s = s.replace(/^([A-Za-z]):/, '$1\\:');
  return s.replace(/'/g, "\\'");
}

function runFfmpeg(args, log, tag) {
  const bin = getFfmpegPath();
  const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) {
    log.warn('merged post: ffmpeg spawn', { tag, error: r.error.message });
    return false;
  }
  if (r.status !== 0) {
    log.warn('merged post: ffmpeg failed', { tag, stderr: r.stderr?.slice(-1000) });
    return false;
  }
  return true;
}

function writeSilenceMp3(slotSec, outPath, log) {
  return runFfmpeg(
    ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(slotSec), '-c:a', 'libmp3lame', '-q:a', '6', outPath],
    log,
    'silence'
  );
}

function fitAudioToSlot(inputPath, slotSec, outPath, log) {
  const d = ffprobeDurationSec(inputPath);
  if (d == null || d <= 0.01) return false;
  const eps = 0.06;
  if (d > slotSec + eps) {
    const factor = d / slotSec;
    const chain = buildAtempoChain(factor);
    const af = chain || 'anull';
    return runFfmpeg(
      ['-y', '-i', inputPath, '-af', af, '-t', String(slotSec), '-c:a', 'libmp3lame', '-q:a', '4', outPath],
      log,
      'fit_speed'
    );
  }
  if (d < slotSec - eps) {
    const pad = slotSec - d;
    return runFfmpeg(
      ['-y', '-i', inputPath, '-af', `apad=pad_dur=${pad}`, '-t', String(slotSec), '-c:a', 'libmp3lame', '-q:a', '4', outPath],
      log,
      'fit_pad'
    );
  }
  try {
    fs.copyFileSync(inputPath, outPath);
    return true;
  } catch (_) {
    return runFfmpeg(
      ['-y', '-i', inputPath, '-t', String(slotSec), '-c:a', 'libmp3lame', '-q:a', '4', outPath],
      log,
      'fit_copy'
    );
  }
}

function concatMp3List(segmentPaths, outPath, log) {
  const listFile = path.join(path.dirname(outPath), `mix_concat_${Date.now()}.txt`);
  try {
    const lines = segmentPaths.map((p) => {
      const normalized = path.resolve(p).replace(/\\/g, '/');
      return `file '${normalized.replace(/'/g, "'\\''")}'`;
    });
    fs.writeFileSync(listFile, lines.join('\n'), 'utf8');
    return runFfmpeg(
      ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:a', 'libmp3lame', '-q:a', '4', outPath],
      log,
      'concat_mix'
    );
  } finally {
    try {
      if (fs.existsSync(listFile)) fs.unlinkSync(listFile);
    } catch (_) {}
  }
}

function alignAudioToVideoDuration(inMp3, videoDur, outPath, log) {
  const n = ffprobeDurationSec(inMp3);
  if (n == null || !Number.isFinite(videoDur) || videoDur <= 0.1) return false;
  const eps = 0.08;
  if (n > videoDur + eps) {
    const factor = n / videoDur;
    const chain = buildAtempoChain(factor);
    if (!chain) {
      try {
        fs.copyFileSync(inMp3, outPath);
        return true;
      } catch (_) {
        return false;
      }
    }
    return runFfmpeg(
      ['-y', '-i', inMp3, '-af', chain, '-t', String(videoDur), '-c:a', 'libmp3lame', '-q:a', '4', outPath],
      log,
      'align_speed'
    );
  }
  if (n < videoDur - eps) {
    const pad = videoDur - n;
    return runFfmpeg(
      ['-y', '-i', inMp3, '-af', `apad=pad_dur=${pad}`, '-t', String(videoDur), '-c:a', 'libmp3lame', '-q:a', '4', outPath],
      log,
      'align_pad'
    );
  }
  try {
    fs.copyFileSync(inMp3, outPath);
    return true;
  } catch (_) {
    return false;
  }
}

function amixTwoTracks(pathA, pathB, slotSec, outPath, log) {
  return runFfmpeg(
    [
      '-y', '-i', pathA, '-i', pathB,
      '-filter_complex', `[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
      '-map', '[aout]',
      '-t', String(slotSec),
      '-c:a', 'libmp3lame', '-q:a', '4',
      outPath,
    ],
    log,
    'amix_seg'
  );
}

function getDrawtextFontOption() {
  const candidates = [];
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    candidates.push(
      path.join(root, 'Fonts', 'msyh.ttc'),
      path.join(root, 'Fonts', 'msyhbd.ttc'),
      path.join(root, 'Fonts', 'simhei.ttf')
    );
  }
  candidates.push('/System/Library/Fonts/PingFang.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf');
  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      return `:fontfile='${escapeFfmpegPath(p)}'`;
    }
  }
  return '';
}

/**
 * @param {object} mergeOpts — burn_dialogue_audio, burn_narration_subtitles, watermark_text
 */
async function runMergedEpisodePostProcess(db, log, opts) {
  const { mergedAbsPath, storageRoot, scenes, episodeId, mergeOpts = {} } = opts;
  const wantDial = !!mergeOpts.burn_dialogue_audio;
  // burn_narration_subtitles 现在代表「自动生成字幕」：有对白用对白，没有对白再用解说旁白
  const wantSubs = !!mergeOpts.burn_narration_subtitles;
  const watermarkText = (mergeOpts.watermark_text && String(mergeOpts.watermark_text).trim())
    ? String(mergeOpts.watermark_text).trim().slice(0, 200)
    : '';

  if (!mergedAbsPath || !fs.existsSync(mergedAbsPath) || !Array.isArray(scenes) || scenes.length === 0) {
    return { ok: false, error: '无效合成参数' };
  }

  const sceneRows = scenes.map((sc) => {
    try {
      return db.prepare(
        'SELECT dialogue, narration, universal_segment_text, audio_local_path, narration_audio_local_path FROM storyboards WHERE id = ? AND deleted_at IS NULL'
      ).get(Number(sc.scene_id)) || {};
    } catch (_) {
      return {};
    }
  });
  const hasNarrationText = sceneRows.some((row) => row.narration && String(row.narration).trim());
  // 只有确实存在旁白文案时才生成/混入旁白 TTS；否则只烧字幕，保留视频自带音频
  const wantNarrAudio = wantSubs && hasNarrationText;
  const needAudio = wantDial || wantNarrAudio;
  if (!needAudio && !wantSubs && !watermarkText) {
    return { ok: false, error: 'NO_POST_OPTS' };
  }

  const videoDur = ffprobeDurationSec(mergedAbsPath);
  if (videoDur == null) {
    return { ok: false, error: '无法读取合成视频时长' };
  }

  // 成片是按每个片段的真实时长拼接的，字幕/音轨也必须用真实时长，否则会越到后面越不同步
  const sceneDurations = scenes.map((sc) => {
    const localPath = resolveSceneLocalPath(sc.video_url, storageRoot);
    const actual = localPath ? ffprobeDurationSec(localPath) : null;
    return Math.max(0.2, actual || Number(sc.duration) || 5);
  });

  const tempRoot = path.join(require('os').tmpdir(), 'drama-merged-post', String(episodeId || 0), String(Date.now()));
  fs.mkdirSync(tempRoot, { recursive: true });
  const ttsService = require('./ttsService');

  try {
    let alignedAudioPath = null;
    let srtPath = null;
    const srtLines = [];
    let srtIdx = 1;

    if (wantSubs) {
      let tMs = 0;
      for (let i = 0; i < scenes.length; i++) {
        const row = sceneRows[i] || {};
        const durMs = Math.round(sceneDurations[i] * 1000);
        const cues = buildSceneSubtitleCues({
          dialogue: row.dialogue,
          narration: row.narration,
          universalText: row.universal_segment_text,
          startMs: tMs,
          durationMs: durMs,
        });
        for (const cue of cues) {
          srtLines.push(
            String(srtIdx++),
            `${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}`,
            cue.text,
            ''
          );
        }
        tMs += durMs;
      }
    }

    if (needAudio) {
      const segmentFiles = [];

      for (let i = 0; i < scenes.length; i++) {
        const slotSec = sceneDurations[i];
        const row = sceneRows[i] || {};

        const narrText = (row?.narration && String(row.narration).trim()) ? String(row.narration).trim() : '';

        const diaFit = path.join(tempRoot, `dia_fit_${i}.mp3`);
        const narrFit = path.join(tempRoot, `narr_fit_${i}.mp3`);
        const segOut = path.join(tempRoot, `seg_mix_${i}.mp3`);

        if (wantDial) {
          const rel = row?.audio_local_path && String(row.audio_local_path).trim();
          const srcAbs = rel ? path.join(storageRoot, rel.replace(/\//g, path.sep)) : null;
          if (srcAbs && fs.existsSync(srcAbs)) {
            if (!fitAudioToSlot(srcAbs, slotSec, diaFit, log)) {
              return { ok: false, error: `对白配音时长对齐失败 #${i}` };
            }
          } else if (!writeSilenceMp3(slotSec, diaFit, log)) {
            return { ok: false, error: `对白静音片段失败 #${i}` };
          }
        }

        if (wantNarrAudio) {
          if (!narrText) {
            if (!writeSilenceMp3(slotSec, narrFit, log)) {
              return { ok: false, error: `旁白静音片段失败 #${i}` };
            }
          } else {
            const segRaw = path.join(tempRoot, `narr_raw_${i}.mp3`);
            let synth;
            try {
              synth = await ttsService.synthesize(db, log, {
                text: narrText,
                storyboard_id: null,
                storage_base: storageRoot,
              });
            } catch (e) {
              log.warn('merged post: narration TTS failed', { segment: i, error: e.message });
              return { ok: false, error: `解说旁白 TTS 失败：${e.message}` };
            }
            const narrAbs = path.join(storageRoot, synth.local_path.replace(/\//g, path.sep));
            if (!fs.existsSync(narrAbs)) {
              return { ok: false, error: `旁白 TTS 文件不存在` };
            }
            try {
              fs.copyFileSync(narrAbs, segRaw);
            } catch (_) {
              return { ok: false, error: '复制旁白 TTS 失败' };
            }
            if (!fitAudioToSlot(segRaw, slotSec, narrFit, log)) {
              return { ok: false, error: `旁白时长对齐失败 #${i}` };
            }
          }
        }

        if (wantDial && wantNarrAudio) {
          if (!amixTwoTracks(diaFit, narrFit, slotSec, segOut, log)) {
            return { ok: false, error: `对白与旁白混音失败 #${i}` };
          }
        } else if (wantDial) {
          try {
            fs.copyFileSync(diaFit, segOut);
          } catch (_) {
            return { ok: false, error: `对白片段复制失败 #${i}` };
          }
        } else if (wantNarrAudio) {
          try {
            fs.copyFileSync(narrFit, segOut);
          } catch (_) {
            return { ok: false, error: `旁白片段复制失败 #${i}` };
          }
        }

        segmentFiles.push(segOut);
      }

      const concatOut = path.join(tempRoot, 'full_mix.mp3');
      if (!concatMp3List(segmentFiles, concatOut, log)) {
        return { ok: false, error: '音轨拼接失败' };
      }

      alignedAudioPath = path.join(tempRoot, 'aligned_mix.mp3');
      if (!alignAudioToVideoDuration(concatOut, videoDur, alignedAudioPath, log)) {
        return { ok: false, error: '音轨与视频总时长对齐失败' };
      }
    }

    const baseName = path.basename(mergedAbsPath, path.extname(mergedAbsPath));
    if (wantSubs && srtLines.length > 0) {
      srtPath = path.join(path.dirname(mergedAbsPath), `${baseName}_subtitles.srt`);
      fs.writeFileSync(srtPath, `\uFEFF${srtLines.join('\n')}\n`, 'utf8');
      log.info('merged post: subtitles generated', {
        episode_id: episodeId,
        srt: path.basename(srtPath),
        cues: srtIdx - 1,
        audio_replaced: needAudio,
      });
    }
    if (wantSubs && srtLines.length === 0 && !needAudio && !watermarkText) {
      return { ok: false, error: '没有可生成字幕的对白或旁白文案' };
    }

    const outAbs = path.join(path.dirname(mergedAbsPath), `${baseName}_post.mp4`);

    const hasSubs = !!(srtPath && fs.existsSync(srtPath));
    const hasWm = !!watermarkText;

    const vfParts = [];
    if (hasSubs) {
      const subEsc = escapeFfmpegPath(srtPath);
      const fontName = getSubtitleFontName();
      const subStyle = `FontName=${fontName},FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=2,Shadow=1,Alignment=2,MarginV=24`;
      vfParts.push(`subtitles='${subEsc}':charenc=UTF-8:force_style='${subStyle}'`);
    }
    if (hasWm) {
      const wmFile = path.join(tempRoot, 'watermark.txt');
      fs.writeFileSync(wmFile, watermarkText, 'utf8');
      const wmEsc = escapeFfmpegPath(wmFile);
      const fontOpt = getDrawtextFontOption();
      vfParts.push(
        `drawtext=textfile='${wmEsc}':reload=1${fontOpt}:x=w-tw-16:y=h-th-16:fontsize=22:fontcolor=white@0.82:borderw=2:bordercolor=black@0.55`
      );
    }
    let filterComplex = '';
    if (vfParts.length === 1) {
      filterComplex = `[0:v]${vfParts[0]}[vout]`;
    } else if (vfParts.length === 2) {
      filterComplex = `[0:v]${vfParts[0]}[vx];[vx]${vfParts[1]}[vout]`;
    }

    if (needAudio) {
      if (!alignedAudioPath || !fs.existsSync(alignedAudioPath)) {
        return { ok: false, error: '内部错误：缺少对齐音轨' };
      }
      const args = ['-y', '-i', mergedAbsPath, '-i', alignedAudioPath];
      if (filterComplex) {
        args.push('-filter_complex', filterComplex, '-map', '[vout]', '-map', '1:a');
      } else {
        args.push('-map', '0:v', '-map', '1:a');
      }
      args.push(
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '23',
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', outAbs
      );
      if (!runFfmpeg(args, log, 'mux_av')) {
        return { ok: false, error: '烧录字幕/水印或混音失败（请确认 ffmpeg 含 libx264）' };
      }
    } else {
      if (!filterComplex) {
        return { ok: false, error: '内部错误：缺少字幕/水印滤镜链' };
      }
      const args = ['-y', '-i', mergedAbsPath, '-filter_complex', filterComplex, '-map', '[vout]'];
      if (ffprobeHasAudio(mergedAbsPath)) {
        args.push('-map', '0:a', '-c:a', 'copy');
      } else {
        args.push('-an');
      }
      args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-movflags', '+faststart', outAbs);
      if (!runFfmpeg(args, log, 'watermark_only')) {
        return { ok: false, error: '水印烧录失败' };
      }
    }

    if (!fs.existsSync(outAbs)) {
      return { ok: false, error: '输出文件未生成' };
    }

    const relFromRoot = path.relative(storageRoot, outAbs).replace(/\\/g, '/');

    try {
      if (fs.existsSync(mergedAbsPath) && outAbs !== mergedAbsPath) {
        fs.unlinkSync(mergedAbsPath);
      }
    } catch (e) {
      log.warn('merged post: could not remove intermediate', { error: e.message });
    }

    log.info('merged post: done', { episode_id: episodeId, video: relFromRoot });
    return { ok: true, relativePath: relFromRoot };
  } catch (e) {
    log.warn('merged post: exception', { error: e.message });
    return { ok: false, error: e.message || String(e) };
  } finally {
    try {
      for (const p of fs.readdirSync(tempRoot)) {
        try {
          fs.unlinkSync(path.join(tempRoot, p));
        } catch (_) {}
      }
      fs.rmdirSync(tempRoot);
    } catch (_) {}
  }
}

function ffprobeHasAudio(filePath) {
  const probe = getFfprobePath();
  const r = spawnSync(
    probe,
    ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', filePath],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 }
  );
  return r.status === 0 && String(r.stdout || '').trim().length > 0;
}

module.exports = {
  runMergedEpisodePostProcess,
  ffprobeDurationSec,
  extractDialogueSubtitleSegments,
  splitSubtitleSentences,
  splitSubtitleChunks,
  parseSubShotBeats,
  buildBeatAlignedSubtitleCues,
  buildSceneSubtitleCues,
};
