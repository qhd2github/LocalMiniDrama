/** 轮询/同步返回的 video_url 须为 http(s)，避免中转 FAILURE 时 result_url 为错误文案 */
function resolveRemoteVideoUrl(videoUrl, fallbackError) {
  if (videoUrl && videoClient.isPlausibleHttpVideoUrl(videoUrl)) {
    return { ok: true, video_url: String(videoUrl).trim() };
  }
  if (videoUrl) {
    return { ok: false, error: (fallbackError || String(videoUrl)).slice(0, 500) };
  }
  return { ok: false, error: (fallbackError || '超时或失败').slice(0, 500) };
}

/** 将 video_generations 标为失败；若无 error_msg 列则只更新 status/updated_at */
function setVideoGenFailed(db, videoGenId, errorMsg, now) {
  try {
    db.prepare('UPDATE video_generations SET status = ?, error_msg = ?, updated_at = ? WHERE id = ?').run(
      'failed', (errorMsg || '').slice(0, 500), now, videoGenId
    );
  } catch (e) {
    if ((e.message || '').includes('error_msg')) {
      db.prepare('UPDATE video_generations SET status = ?, updated_at = ? WHERE id = ?').run('failed', now, videoGenId);
    } else throw e;
  }
  try {
    require('./freeCanvas/complete').noteFreeCanvasResult(db, {
      generation_id: videoGenId,
      kind: 'video',
      error: (errorMsg || '').slice(0, 500),
    });
  } catch (_) {}
}

function list(db, query) {
  let sql = 'FROM video_generations WHERE deleted_at IS NULL';
  const params = [];
  if (query.drama_id) {
    sql += ' AND drama_id = ?';
    params.push(query.drama_id);
  }
  if (query.storyboard_id) {
    sql += ' AND storyboard_id = ?';
    params.push(query.storyboard_id);
  }
  // 与 Go 前端行为对齐：请求 status=processing 时，同时包含“刚结束”的记录（5 分钟内变为 completed/failed），
  // 这样轮询刷新后任务不会从列表消失，无需改 Vue
  if (query.status === 'processing') {
    sql += " AND (status = 'processing' OR (status IN ('completed','failed') AND updated_at >= datetime('now', '-5 minutes')))";
  } else if (query.status) {
    sql += ' AND status = ?';
    params.push(query.status);
  }
  const countRow = db.prepare('SELECT COUNT(*) as total ' + sql).get(...params);
  const total = countRow.total || 0;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(query.page_size, 10) || 20));
  const offset = (page - 1) * pageSize;
  const rows = db.prepare('SELECT * ' + sql + ' ORDER BY created_at DESC LIMIT ? OFFSET ?').all(...params, pageSize, offset);
  return { items: rows.map(rowToItem), total, page, pageSize };
}

function hasProviderTaskId(r) {
  return !!(r && r.provider_task_id && String(r.provider_task_id).trim());
}

function rowToItem(r) {
  return {
    id: r.id,
    storyboard_id: r.storyboard_id,
    drama_id: r.drama_id,
    provider: r.provider,
    prompt: r.prompt,
    model: r.model,
    image_gen_id: r.image_gen_id,
    image_url: r.image_url,
    video_url: r.video_url,
    local_path: r.local_path,
    status: r.status,
    task_id: r.task_id,
    error_msg: r.error_msg,
    created_at: r.created_at,
    updated_at: r.updated_at,
    completed_at: r.completed_at,
    /** 失败且已有上游任务 ID 时可「继续查询」，不暴露原始 provider_task_id */
    can_resume_poll: r.status === 'failed' && hasProviderTaskId(r),
  };
}

function getById(db, id) {
  const r = db.prepare('SELECT * FROM video_generations WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  return r ? rowToItem(r) : null;
}

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const videoClient = require('./videoClient');
const taskService = require('./taskService');
const { flattenModelIds, pickModelId } = require('./modelId');
const { ipv4Request, formatNetError } = require('../utils/ipv4Http');
const storageLayout = require('./storageLayout');
const { getFfmpegPath, getFfprobePath, hasLocalFfmpeg } = require('../utils/ffmpegPath');
const { sanitizeVideoStyleText } = require('../utils/videoStyleSanitize');

/** @returns {{ dir: string, relPrefix: string }} 与图片 uploads 一致的工程子目录规则 */
function resolveVideosDir(storagePath, projectSubdir) {
  const sub = projectSubdir && String(projectSubdir).trim();
  if (sub) {
    const relPrefix = `${sub.replace(/\\/g, '/')}/videos`;
    return { dir: path.join(storagePath, sub, 'videos'), relPrefix };
  }
  return { dir: path.join(storagePath, 'videos'), relPrefix: 'videos' };
}

function authHeadersForVideoDownload(apiKey) {
  // 与图片链路统一：Token → Bearer，用户名:密码 → Basic
  return require('./comfyuiClient').authHeaders(apiKey);
}

function looksLikeVideoBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  // ftyp.... / ISO BMFF，或常见 webm 开头
  if (buf.slice(4, 8).toString('ascii') === 'ftyp') return true;
  if (buf.slice(0, 4).toString('hex') === '1a45dfa3') return true;
  const head = buf.slice(0, 64).toString('utf8').toLowerCase();
  if (head.includes('<!doctype') || head.includes('<html') || head.includes('"error"')) return false;
  return buf.length > 64 * 1024;
}

/**
 * 拉取成片字节：鉴权场景优先 IPv4（避开 Windows IPv6 坑），失败再重试并回退 fetch。
 * @returns {Promise<{ ok: true, buffer: Buffer } | { ok: false, status?: number, error?: string }>}
 */
async function fetchVideoBytes(videoUrl, headers, log, videoGenId) {
  const auth = Boolean(headers && headers.Authorization);
  const attempts = auth ? 3 : 1;
  let last = { ok: false, error: '下载失败' };

  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await ipv4Request(videoUrl, { method: 'GET', headers, timeoutMs: 180000 });
      if (res.ok) {
        const buffer = res.buffer();
        if (!auth || looksLikeVideoBuffer(buffer) || buffer.length > 1024) {
          return { ok: true, buffer };
        }
        last = { ok: false, status: res.status, error: '响应不像视频文件' };
      } else {
        last = { ok: false, status: res.status, error: `HTTP ${res.status}` };
        log.warn('Download video failed', { status: res.status, videoGenId, auth, attempt: i });
        // 401/403 换客户端也没用，直接结束
        if (res.status === 401 || res.status === 403) break;
      }
    } catch (e) {
      last = { ok: false, error: formatNetError(e) };
      log.warn('Download video error', { videoGenId, auth, attempt: i, error: last.error });
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, 800 * i));
  }

  // 鉴权下载：IPv4 不稳定时回退全局 fetch（可跟随重定向）
  if (auth) {
    try {
      const res = await fetch(videoUrl, { method: 'GET', headers });
      if (!res.ok) {
        last = { ok: false, status: res.status, error: `HTTP ${res.status}` };
        log.warn('Download video fetch fallback failed', { status: res.status, videoGenId });
        return last;
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      return { ok: true, buffer };
    } catch (e) {
      last = { ok: false, error: formatNetError(e) };
      log.warn('Download video fetch fallback error', { videoGenId, error: last.error });
    }
  }
  return last;
}

/**
 * 将远程 video_url 下载到本地
 * @param {object} [options]
 * @param {string} [options.apiKey] 需要鉴权下载时传入（如 cheap_seedance2）
 * @returns {Promise<string|null|{ error: string }>} 相对 storage 根的路径；失败时鉴权场景可回传 error
 */
async function downloadVideoToLocal(storagePath, videoUrl, videoGenId, log, projectSubdir = null, options = null) {
  if (!videoUrl || typeof videoUrl !== 'string') return null;
  const { dir, relPrefix } = resolveVideosDir(storagePath, projectSubdir);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const ext = (videoUrl.split('?')[0].match(/\.(mp4|webm|mov)$/i) || [])[1] || 'mp4';
    const name = `vg_${videoGenId}_${randomUUID().slice(0, 8)}.${ext}`;
    const filePath = path.join(dir, name);
    const apiKey = options && options.apiKey != null ? String(options.apiKey).trim() : '';
    // 优先用调用方算好的 headers（如 ComfyUI 按产物 host 匹配到的鉴权头）
    const headers = (options && options.headers) || authHeadersForVideoDownload(apiKey);
    const hasAuth = Object.keys(headers).length > 0;
    const got = await fetchVideoBytes(videoUrl, headers, log, videoGenId);
    if (!got.ok) {
      if (hasAuth) return { error: got.error || `HTTP ${got.status || '?'}`, status: got.status };
      return null;
    }
    fs.writeFileSync(filePath, got.buffer);
    const relativePath = `${relPrefix}/${name}`.replace(/\\/g, '/');
    log.info('Video saved to local', { videoGenId, local_path: relativePath, projectSubdir: projectSubdir || '(root)' });
    return relativePath;
  } catch (e) {
    log.warn('Download video error', { videoGenId, error: formatNetError(e) });
    if (hasAuth) return { error: formatNetError(e) };
    return null;
  }
}

/** 与图生 aspectRatioToSize 对齐的归一化分辨率（偶数像素，便于 H.264） */
function targetVideoPixelsForAspect(aspectRatio) {
  const r = String(aspectRatio || '16:9').trim();
  const map = {
    '16:9': { w: 2560, h: 1440 },
    '9:16': { w: 1440, h: 2560 },
    '1:1': { w: 1920, h: 1920 },
    '4:3': { w: 1920, h: 1440 },
    '3:4': { w: 1440, h: 1920 },
    '3:2': { w: 2560, h: 1708 },
    '2:3': { w: 1708, h: 2560 },
    '21:9': { w: 2560, h: 1080 },
  };
  if (map[r]) return map[r];
  const m = r.match(/^(\d+)\s*:\s*(\d+)$/);
  if (m) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    if (a > 0 && b > 0 && a !== b) {
      if (a > b) {
        const w = 2560;
        const h = Math.max(2, Math.round((w * b) / a / 2) * 2);
        return { w, h };
      }
      const h = 2560;
      const w = Math.max(2, Math.round((h * a) / b / 2) * 2);
      return { w, h };
    }
  }
  return { w: 1280, h: 720 };
}

/**
 * 用 ffmpeg 将视频缩放并加黑边到固定分辨率，避免 Grok 等返回实际像素不一致导致连播时画面跳动。
 */
/** ffprobe 读视频像素（失败返回 null） */
function probeVideoPixels(absPath) {
  if (!absPath || !fs.existsSync(absPath)) return null;
  try {
    const { spawnSync } = require('child_process');
    const r = spawnSync(
      getFfprobePath(),
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', absPath],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
    );
    if (r.status !== 0) return null;
    const m = String(r.stdout || '').trim().match(/^(\d+)x(\d+)/);
    return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
  } catch (_) {
    return null;
  }
}

/** 源画幅与目标画幅的相对偏差 ≤ 此值时裁切填满（不产生黑边），偏差过大才加边保护画面内容 */
const VIDEO_ASPECT_FILL_TOLERANCE = 0.06;

/**
 * 生成 ffmpeg 归一化滤镜：轻微画幅偏差用 cover 裁切填满目标画布，避免出现左右/上下黑边；
 * 偏差过大（模型返回了完全不同的画幅）才用 contain + 黑边，避免把主体裁掉。
 * H3 等模型按 32 对齐取整，常输出 1280x736、1280x752 这类略偏离 16:9 的尺寸。
 */
function buildNormalizeVideoFilter(srcW, srcH, tw, th) {
  const sw = Number(srcW) || 0;
  const sh = Number(srcH) || 0;
  const srcAspect = sw > 0 && sh > 0 ? sw / sh : 0;
  const targetAspect = tw > 0 && th > 0 ? tw / th : 0;
  const relDiff = srcAspect > 0 && targetAspect > 0
    ? Math.abs(srcAspect - targetAspect) / Math.max(srcAspect, targetAspect)
    : 1;
  if (relDiff <= VIDEO_ASPECT_FILL_TOLERANCE) {
    return {
      mode: 'crop',
      vf: `scale=${tw}:${th}:force_original_aspect_ratio=increase:flags=lanczos,crop=${tw}:${th},setsar=1`,
    };
  }
  return {
    mode: 'pad',
    vf: `scale=${tw}:${th}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`,
  };
}

function normalizeVideoFileToTargetPixels(absPath, tw, th, log, videoGenId) {
  if (!absPath || !tw || !th || !fs.existsSync(absPath)) return false;
  if (!hasLocalFfmpeg()) {
    log.info('[视频] 未找到 ffmpeg，跳过画幅归一化', { videoGenId });
    return false;
  }
  // 尺寸已匹配 → 不做重编码（重编码会损失细节）
  const src = probeVideoPixels(absPath);
  if (src && Math.abs(src.w - tw) <= 2 && Math.abs(src.h - th) <= 2) {
    log.info('[视频] 尺寸已匹配，跳过重新编码', { videoGenId, w: src.w, h: src.h });
    return false;
  }
  // 源比目标小 → 不放大（放大只会更糊），保留原分辨率并提示
  if (src && (src.w < tw - 2 || src.h < th - 2)) {
    log.warn('[视频] 模型输出分辨率低于目标，已保留原始尺寸（未放大）', {
      videoGenId,
      source: `${src.w}x${src.h}`,
      target: `${tw}x${th}`,
    });
    return false;
  }
  const ffmpeg = getFfmpegPath();
  const { mode, vf } = buildNormalizeVideoFilter(src.w, src.h, tw, th);
  const tmpOut = absPath + '.norm-' + randomUUID().slice(0, 8) + (path.extname(absPath) || '.mp4');
  // 只用高质量档：crf 18 + slow 以尽量减少二次编码损失
  const baseArgs = ['-y', '-i', absPath, '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  // 刚下载完的文件偶尔还是空的/被占用（杀软扫描、写入未 flush）→ 0 帧立刻失败
  // 这里重试 + 系统 ffmpeg 兜底，否则产物会带着 736/1088 这种高度混进成片
  const runOnce = (bin) => {
    let rr = spawnSync(bin, [...baseArgs, '-c:a', 'copy', tmpOut], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (rr.status !== 0) rr = spawnSync(bin, [...baseArgs, '-an', tmpOut], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return rr;
  };
  let r = runOnce(ffmpeg);
  if (r.status !== 0) {
    for (let attempt = 2; attempt <= 3 && r.status !== 0; attempt += 1) {
      spawnSync(process.platform === 'win32' ? 'cmd' : 'sh', process.platform === 'win32' ? ['/c', 'timeout', '/t', '1', '/nobreak', '>nul'] : ['-c', 'sleep 1'], { encoding: 'utf8' });
      log.info('[视频] 画幅归一化重试', { videoGenId, attempt });
      r = runOnce(ffmpeg);
    }
    if (r.status !== 0 && !/ffmpeg(\.exe)?$/i.test(ffmpeg)) {
      log.info('[视频] 内置 ffmpeg 归一化失败，改用系统 ffmpeg', { videoGenId });
      r = runOnce('ffmpeg');
    }
  }
  if (r.status !== 0) {
    log.warn('[视频] 画幅归一化失败（保留原文件）', {
      videoGenId,
      stderr: (r.stderr || '').slice(-500),
    });
    try {
      fs.unlinkSync(tmpOut);
    } catch (_) {}
    return false;
  }
  try {
    fs.unlinkSync(absPath);
    fs.renameSync(tmpOut, absPath);
    log.info('[视频] 已统一画幅尺寸', { videoGenId, w: tw, h: th, mode });
    return true;
  } catch (e) {
    log.warn('[视频] 替换归一化文件失败', { videoGenId, error: e.message });
    try {
      fs.unlinkSync(tmpOut);
    } catch (_) {}
    return false;
  }
}

/** 分辨率档位 → 目标短边像素（480/720/1080） */
const RESOLUTION_SHORT_SIDE = { '480p': 480, '720p': 720, '1080p': 1080 };

/**
 * 按「画幅 + 分辨率档位」算落盘目标像素；
 * 未指定 resolution 时退回按画幅的高像素表（兼容历史行为）。
 */
function resolutionTargetPixels(aspectRatio, resolution) {
  const short = RESOLUTION_SHORT_SIDE[String(resolution || '').toLowerCase().trim()];
  if (!short) return targetVideoPixelsForAspect(aspectRatio);
  const m = String(aspectRatio || '16:9').trim().match(/^(\d+)\s*:\s*(\d+)$/);
  if (!m) return targetVideoPixelsForAspect(aspectRatio);
  const a = parseInt(m[1], 10);
  const b = parseInt(m[2], 10);
  if (!a || !b) return targetVideoPixelsForAspect(aspectRatio);
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  if (a >= b) return { w: even((short * a) / b), h: short };
  return { w: short, h: even((short * b) / a) };
}

function maybeNormalizeVideoAfterDownload(storagePath, localPath, row, videoGenId, log) {
  if (!localPath) return;
  const abs = path.join(storagePath, localPath);
  // 分辨率档位优先（1080p → 1920×1080 / 1080×1920）；未选档位时按画幅高像素表
  const dim = resolutionTargetPixels(row.aspect_ratio, row.resolution);
  normalizeVideoFileToTargetPixels(abs, dim.w, dim.h, log, videoGenId);
}

/** 防止同一 videoGenId 重复发起 poll（含重启恢复） */
const activeVideoPolls = new Set();

function resolveStoragePath(cfg) {
  return path.isAbsolute(cfg.storage?.local_path)
    ? cfg.storage.local_path
    : path.join(process.cwd(), cfg.storage?.local_path || './data/storage');
}

async function finalizeSuccessfulVideo(db, log, videoGenId, row, rowForAspect, videoUrl, logLabel, aiConfig = null) {
  const now = new Date().toISOString();
  let localPath = null;
  let downloadDetail = null;
  // 按模型重新取配置，避免 create 时 provider 写成 chatfire、或轮询链路丢了 api_key
  let config = aiConfig;
  if (!config || !config.api_key || !config.provider) {
    config = videoClient.getDefaultVideoConfig(db, row.model) || config || null;
  }
  // ComfyUI 产物（/view）开了鉴权后同样需要 Authorization，按产物 host 匹配实例
  const comfyHeaders = require('../utils/comfyAuth').authHeadersForUrl(db, videoUrl);
  const requireAuthDownload = videoClient.needsAuthenticatedVideoDownload(
    config,
    row?.provider,
    videoUrl
  ) || !!comfyHeaders;
  if (requireAuthDownload && !(config && config.api_key) && !comfyHeaders) {
    const errMsg = '成片鉴权下载失败（未找到视频模型 API Key，请检查 AI 配置）';
    log.warn('cheap_seedance2 auth download missing api_key', { videoGenId, video_url: videoUrl });
    try {
      db.prepare(
        'UPDATE video_generations SET video_url = ?, updated_at = ? WHERE id = ?'
      ).run(videoUrl, now, videoGenId);
    } catch (_) {}
    setVideoGenFailed(db, videoGenId, errMsg, now);
    if (row.task_id) taskService.updateTaskError(db, row.task_id, errMsg);
    return { ok: false, error: errMsg };
  }
  const downloadOpts = requireAuthDownload ? { apiKey: config && config.api_key, headers: comfyHeaders } : null;
  try {
    const cfg = require('../config').loadConfig();
    const storagePath = resolveStoragePath(cfg);
    const projectSubdir = storageLayout.getProjectStorageSubdir(db, row.drama_id);
    const downloaded = await downloadVideoToLocal(
      storagePath,
      videoUrl,
      videoGenId,
      log,
      projectSubdir,
      downloadOpts
    );
    if (downloaded && typeof downloaded === 'object' && downloaded.error) {
      downloadDetail = downloaded.error;
      localPath = null;
    } else {
      localPath = downloaded || null;
      maybeNormalizeVideoAfterDownload(storagePath, localPath, rowForAspect, videoGenId, log);
    }
  } catch (_) {}

  // 低价 Seedance2 / ohmybb content：成片 URL 需鉴权，本地下载失败则不可标为可播成功
  if (requireAuthDownload && !localPath) {
    const errMsg = downloadDetail
      ? `成片鉴权下载失败（${downloadDetail}；请检查 API Key，或稍后重试继续查询）`
      : '成片鉴权下载失败（请检查 API Key，或稍后重试继续查询）';
    log.warn('cheap_seedance2 auth download failed', { videoGenId, video_url: videoUrl, detail: downloadDetail });
    // 保留 video_url，方便「继续查询」再次鉴权拉取
    try {
      db.prepare(
        'UPDATE video_generations SET video_url = ?, updated_at = ? WHERE id = ?'
      ).run(videoUrl, now, videoGenId);
    } catch (_) {}
    setVideoGenFailed(db, videoGenId, errMsg, now);
    if (row.task_id) taskService.updateTaskError(db, row.task_id, errMsg);
    return { ok: false, error: errMsg };
  }

  // 落库优先用本地 /static：换 ComfyUI 地址 / 云端链接过期后历史视频仍可播放
  const persistedVideoUrl = localPath ? '/static/' + String(localPath).replace(/^\/+/, '') : videoUrl;
  try {
    db.prepare(
      'UPDATE video_generations SET status = ?, video_url = ?, local_path = ?, completed_at = ?, updated_at = ? WHERE id = ?'
    ).run('completed', persistedVideoUrl, localPath, now, now, videoGenId);
  } catch (e) {
    if ((e.message || '').includes('completed_at')) {
      db.prepare(
        'UPDATE video_generations SET status = ?, video_url = ?, local_path = ?, updated_at = ? WHERE id = ?'
      ).run('completed', persistedVideoUrl, localPath, now, videoGenId);
    } else throw e;
  }
  try {
    const publicUrl = localPath ? '/static/' + String(localPath).replace(/^\//, '') : videoUrl;
    require('./freeCanvas/complete').noteFreeCanvasResult(db, {
      generation_id: videoGenId,
      kind: 'video',
      url: publicUrl,
      local_path: localPath || '',
    });
  } catch (_) {}
  if (row.storyboard_id) {
    try {
      db.prepare('UPDATE storyboards SET video_url = ?, local_path = ?, updated_at = ? WHERE id = ?').run(
        persistedVideoUrl, localPath, now, row.storyboard_id
      );
      log.info('Updated storyboard video' + (logLabel ? ` (${logLabel})` : ''), {
        storyboard_id: row.storyboard_id,
        video_url: persistedVideoUrl,
      });
    } catch (_) {}
  }
  if (row.task_id) {
    taskService.updateTaskResult(db, row.task_id, {
      video_generation_id: videoGenId,
      video_url: persistedVideoUrl,
      local_path: localPath,
      status: 'completed',
    });
  }
  log.info('Video generation completed' + (logLabel ? ` (${logLabel})` : ''), {
    id: videoGenId,
    video_url: persistedVideoUrl,
    local_path: localPath,
  });
  return { ok: true, local_path: localPath };
}

async function pollProviderTaskAndFinalize(db, log, videoGenId, row, rowForAspect, providerTaskId, config) {
  const cfg = require('../config').loadConfig();
  const POLL_INTERVAL_MS = 10000;
  const { resolveVideoGenerationTimeoutMinutes } = require('../config/videoGeneration');
  const generationTimeoutMinutes = resolveVideoGenerationTimeoutMinutes(cfg);
  const pollMaxAttempts = Math.max(
    1,
    Math.ceil((generationTimeoutMinutes * 60 * 1000) / POLL_INTERVAL_MS)
  );
  const pollResult = await videoClient.pollVideoTask(
    db,
    log,
    videoGenId,
    providerTaskId,
    config,
    pollMaxAttempts,
    POLL_INTERVAL_MS
  );
  const now = new Date().toISOString();
  const polledVideo = resolveRemoteVideoUrl(pollResult.video_url, pollResult.error);
  if (polledVideo.ok) {
    await finalizeSuccessfulVideo(db, log, videoGenId, row, rowForAspect, polledVideo.video_url, 'after poll', config);
  } else {
    setVideoGenFailed(db, videoGenId, polledVideo.error, now);
    if (row.task_id) taskService.updateTaskError(db, row.task_id, polledVideo.error);
    log.error('Video generation failed (after poll)', { id: videoGenId, error: polledVideo.error });
  }
}

/**
 * 取任务所属实例配置：优先用提交时固化的 engine_config_id，
 * 取不到再回退「按 model 猜默认配置」（兼容历史数据/云端任务）。
 */
function resolveVideoConfigForRow(db, row) {
  if (row && row.engine_config_id != null) {
    try {
      const aiConfigService = require('./aiConfigService');
      const cfg = aiConfigService.getConfig(db, Number(row.engine_config_id));
      if (cfg && cfg.is_active !== false) return cfg;
    } catch (_) {}
  }
  return videoClient.getDefaultVideoConfig(db, row ? row.model : undefined);
}

/**
 * 恢复对厂商异步任务的轮询（需已持久化 provider_task_id；调用方须先将记录置为 processing）
 */
async function resumePollForVideoGeneration(db, log, videoGenId) {
  if (activeVideoPolls.has(videoGenId)) {
    log.info('Video poll already active, skip resume', { videoGenId });
    return;
  }
  const row = db.prepare('SELECT * FROM video_generations WHERE id = ? AND deleted_at IS NULL').get(Number(videoGenId));
  if (!row || row.status !== 'processing') return;
  const providerTaskId = row.provider_task_id && String(row.provider_task_id).trim();
  if (!providerTaskId) return;

  const config = resolveVideoConfigForRow(db, row);
  if (!config) {
    const now = new Date().toISOString();
    setVideoGenFailed(db, videoGenId, '未配置视频模型', now);
    if (row.task_id) taskService.updateTaskError(db, row.task_id, '未配置视频模型');
    return;
  }

  activeVideoPolls.add(videoGenId);
  log.info('Resuming video generation poll', {
    videoGenId,
    provider_task_id: providerTaskId,
  });
  try {
    let aspectForVideo = row.aspect_ratio;
    if (aspectForVideo) {
      const n = videoClient.normalizeAspectRatioForApi(aspectForVideo);
      if (n) aspectForVideo = n;
    }
    const rowForAspect = { ...row, aspect_ratio: aspectForVideo || row.aspect_ratio };
    await pollProviderTaskAndFinalize(db, log, videoGenId, row, rowForAspect, providerTaskId, config);
  } catch (err) {
    const now = new Date().toISOString();
    setVideoGenFailed(db, videoGenId, err.message, now);
    if (row.task_id) taskService.updateTaskError(db, row.task_id, err.message);
    log.error('Video generation resume poll error', { id: videoGenId, error: err.message });
  } finally {
    activeVideoPolls.delete(videoGenId);
  }
}

/**
 * 失败记录「继续查询」：复用 provider_task_id 再轮询，不重新提交上游任务。
 * @returns {{ ok: true, item: object } | { ok: false, status: number, error: string }}
 */
function resumeFailedVideoPoll(db, log, videoGenId) {
  const id = Number(videoGenId);
  const row = db.prepare('SELECT * FROM video_generations WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return { ok: false, status: 404, error: '记录不存在' };
  if (row.status === 'processing' && hasProviderTaskId(row)) {
    if (!activeVideoPolls.has(id)) {
      setImmediate(() => {
        resumePollForVideoGeneration(db, log, id).catch((e) => {
          log.error('resumeFailedVideoPoll reattach unhandled', { videoGenId: id, error: e.message });
        });
      });
    }
    return { ok: true, item: getById(db, id) };
  }
  if (row.status !== 'failed') {
    return { ok: false, status: 400, error: '仅失败的视频任务可继续查询' };
  }
  if (!hasProviderTaskId(row)) {
    return { ok: false, status: 400, error: '缺少厂商任务 ID，无法继续查询，请重新生成' };
  }

  const now = new Date().toISOString();
  try {
    db.prepare(
      'UPDATE video_generations SET status = ?, error_msg = ?, updated_at = ? WHERE id = ?'
    ).run('processing', '', now, id);
  } catch (e) {
    if ((e.message || '').includes('error_msg')) {
      db.prepare('UPDATE video_generations SET status = ?, updated_at = ? WHERE id = ?').run(
        'processing',
        now,
        id
      );
    } else throw e;
  }

  let taskId = row.task_id;
  if (!taskId) {
    const task = taskService.createTask(db, log, 'video_generation', String(row.drama_id || ''));
    taskId = task.id;
    db.prepare('UPDATE video_generations SET task_id = ?, updated_at = ? WHERE id = ?').run(taskId, now, id);
  }
  taskService.updateTaskStatus(db, taskId, 'processing', 10, '继续查询上游任务…');
  try {
    db.prepare('UPDATE async_tasks SET error = NULL WHERE id = ?').run(taskId);
  } catch (_) {}

  log.info('Resume failed video poll requested', {
    videoGenId: id,
    provider_task_id: String(row.provider_task_id).trim(),
    task_id: taskId,
  });
  setImmediate(() => {
    resumePollForVideoGeneration(db, log, id).catch((e) => {
      log.error('resumeFailedVideoPoll unhandled', { videoGenId: id, error: e.message });
    });
  });
  return { ok: true, item: getById(db, id) };
}

/**
 * 启动时恢复 processing 视频任务。
 * 没有 provider_task_id 的记录已由 orphanedGenerations.markOrphanedGenerationsOnStartup
 * 在 app 启动时统一标记为 orphaned，这里只负责真正可恢复的记录（有上游任务 ID）。
 */
function resumeProcessingVideoGenerations(db, log) {
  const resumable = db
    .prepare(
      `SELECT id FROM video_generations
       WHERE status = 'processing' AND deleted_at IS NULL
         AND provider_task_id IS NOT NULL AND TRIM(provider_task_id) != ''`
    )
    .all();
  if (resumable.length) {
    log.info('Resuming video generation polls', { count: resumable.length });
  }
  for (const r of resumable) {
    setImmediate(() => {
      resumePollForVideoGeneration(db, log, r.id).catch((e) => {
        log.error('resumePollForVideoGeneration unhandled', { videoGenId: r.id, error: e.message });
      });
    });
  }
}

/**
 * P0：把「实际解析出的模型」写回 video_generations.model
 * - 请求里已带 model（含 ComfyUI 工作流名）→ 保持不动；
 * - 否则按本次实际使用的配置解析：default_model → 模型列表第一个。
 */
function persistResolvedVideoModel(db, log, videoGenId, row, config) {
  const requested = String((row && row.model) || '').trim();
  if (requested) return requested;
  const resolved = pickModelId(config && config.default_model) || flattenModelIds(config && config.model)[0] || '';
  if (!resolved) return '';
  try {
    db.prepare('UPDATE video_generations SET model = ?, updated_at = ? WHERE id = ?')
      .run(resolved, new Date().toISOString(), videoGenId);
    if (row) row.model = resolved;
    log.info('视频模型已解析并写入记录', { videoGenId, model: resolved, config_id: config.id });
  } catch (e) {
    log.warn('写入视频模型失败（忽略）', { videoGenId, error: e.message });
  }
  return resolved;
}

async function processVideoGeneration(db, log, videoGenId) {
  if (activeVideoPolls.has(videoGenId)) {
    log.info('Video generation already in progress, skip duplicate', { videoGenId });
    return;
  }
  activeVideoPolls.add(videoGenId);
  log.info('processVideoGeneration started', { videoGenId });
  const row = db.prepare('SELECT * FROM video_generations WHERE id = ? AND deleted_at IS NULL').get(Number(videoGenId));
  if (!row) {
    activeVideoPolls.delete(videoGenId);
    log.error('Video generation not found', { id: videoGenId });
    return;
  }
  const now = new Date().toISOString();
  try {
    db.prepare('UPDATE video_generations SET status = ?, updated_at = ? WHERE id = ?').run('processing', now, videoGenId);
    const loadConfig = require('../config').loadConfig;
    const cfg = loadConfig();
    const filesBaseUrl = (cfg.storage && cfg.storage.base_url) ? String(cfg.storage.base_url).replace(/\/$/, '') : '';
    const storageLocalPath = path.isAbsolute(cfg.storage?.local_path)
      ? cfg.storage.local_path
      : path.join(process.cwd(), cfg.storage?.local_path || './data/storage');
    const config = resolveVideoConfigForRow(db, row);
    if (!config) {
      setVideoGenFailed(db, videoGenId, '未配置视频模型', now);
      if (row.task_id) taskService.updateTaskError(db, row.task_id, '未配置视频模型');
      return;
    }
    // P0：把「实际解析出的模型」落到记录里，避免走配置默认模型时 model 一直为 null
    persistResolvedVideoModel(db, log, videoGenId, row, config);
    let reference_urls = null;
    if (row.reference_image_urls) {
      try {
        reference_urls = JSON.parse(row.reference_image_urls);
        if (!Array.isArray(reference_urls)) reference_urls = null;
      } catch (_) {}
    }
    // 时长来源：请求带的 duration 优先，缺失时才用分镜自身的镜头时长（否则改短了也不生效）
    let effectiveDuration = row.duration && Number(row.duration) > 0 ? Number(row.duration) : null;
    if (!effectiveDuration && row.storyboard_id) {
      const sb = db.prepare('SELECT duration FROM storyboards WHERE id = ?').get(row.storyboard_id);
      if (sb && sb.duration > 0) {
        effectiveDuration = sb.duration;
        log.info('使用分镜镜头时长', { storyboard_id: row.storyboard_id, duration: effectiveDuration, video_gen_id: videoGenId });
      }
    }
    // H3 在 24fps 下，短于 4 秒基本做不出有效动作：直接拒绝，不要白跑一单
    const MIN_VIDEO_SECONDS = 4;
    if (effectiveDuration && Number(effectiveDuration) < MIN_VIDEO_SECONDS) {
      const msg = `镜头时长 ${effectiveDuration} 秒过短：最少 ${MIN_VIDEO_SECONDS} 秒（24fps 下更短基本做不出有效动作），请改到 ${MIN_VIDEO_SECONDS} 秒以上再生成`;
      setVideoGenFailed(db, videoGenId, msg, now);
      if (row.task_id) taskService.updateTaskError(db, row.task_id, msg);
      log.warn('Video generation rejected: duration too short', { videoGenId, duration: effectiveDuration });
      return;
    }
    let aspectForVideo = row.aspect_ratio;
    if (aspectForVideo) {
      const n = videoClient.normalizeAspectRatioForApi(aspectForVideo);
      if (n) aspectForVideo = n;
    }
    if (!aspectForVideo && row.drama_id) {
      try {
        const dramaRow = db.prepare('SELECT metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(row.drama_id);
        if (dramaRow && dramaRow.metadata) {
          const meta =
            typeof dramaRow.metadata === 'string' ? JSON.parse(dramaRow.metadata) : dramaRow.metadata;
          if (meta && meta.aspect_ratio) {
            aspectForVideo = videoClient.normalizeAspectRatioForApi(meta.aspect_ratio);
          }
        }
      } catch (_) {}
    }
    const rowForAspect = { ...row, aspect_ratio: aspectForVideo || row.aspect_ratio };
    // 全能模式：提交前校验 @图片N 绑定是否与当前参考槽位一致，避免角色/道具错位后仍白白生成
    try {
      if (row.storyboard_id) {
        const sbMode = db.prepare('SELECT creation_mode FROM storyboards WHERE id = ? AND deleted_at IS NULL').get(Number(row.storyboard_id));
        const promptText = String(row.prompt || '');
        const looksUniversalPrompt =
          /(?:^|\n)\s*画面风格和类型\s*[:：]/.test(promptText) ||
          /生成一个由以下\s*\d+\s*个分镜组成的视频/.test(promptText);
        if (sbMode && sbMode.creation_mode === 'universal' && looksUniversalPrompt) {
          const { validateUniversalPromptBindings } = require('./universalPromptBinding');
          const bindCheck = validateUniversalPromptBindings(db, Number(row.storyboard_id), promptText, {
            persistSnapshot: true,
          });
          if (bindCheck && bindCheck.ok === false) {
            const msg = `全能提示词参考图绑定有误：${(bindCheck.errors || []).join('；')}。请在分镜编辑器里重新「生成/润色全能提示词」后再生成视频。`;
            setVideoGenFailed(db, videoGenId, msg, now);
            if (row.task_id) taskService.updateTaskError(db, row.task_id, msg);
            log.warn('Video generation rejected: universal prompt binding mismatch', {
              videoGenId,
              storyboard_id: row.storyboard_id,
              errors: bindCheck.errors,
            });
            return;
          }
        }
      }
    } catch (e) {
      log.warn('校验全能提示词参考图绑定失败（跳过校验继续生成）', { videoGenId, error: e.message });
    }
    const hasOmniRefs = !!(reference_urls && reference_urls.length > 0);
    // DashScope 各模型分支读帧/读参考图互不相交（kf2v/i2v 只读帧，vace/r2v 只读参考图），
    // 传统模式下参考图列表就是分镜主图本身，不能因参考图非空而丢掉首帧/尾帧。
    // 协议判定与 videoClient.resolveVideoProtocol/inferVideoProtocol 同口径（显式 api_protocol 优先）。
    const explicitProtocol = String(config.api_protocol || '').trim().toLowerCase();
    const dashscopeFrames = explicitProtocol
      ? explicitProtocol === 'dashscope'
      : String(config.provider || '').trim().toLowerCase() === 'dashscope';
    const comfyProto =
      String(config.api_protocol || '').toLowerCase() === 'comfyui' ||
      String(config.provider || '').toLowerCase() === 'comfyui';
    // 全能模式 + ComfyUI：first_frame_url 只可能来自「衔接首帧（上一镜末帧）」，必须保留给首尾帧工作流，
    // 否则 ref2va 会把它当普通参考图 → 机位重算、人物直接闪现。
    const bridgeContinuation = comfyProto && !!(row.first_frame_url && String(row.first_frame_url).trim());
    if (row.task_id && hasOmniRefs) {
      taskService.updateTaskStatus(
        db,
        row.task_id,
        'processing',
        5,
        comfyProto
          ? `正在上传 ${reference_urls.length} 张参考图到 ComfyUI…`
          : `正在上传 ${reference_urls.length} 张参考图到图床…`
      );
    }
    const result = await videoClient.callVideoApi(db, log, {
      prompt: row.prompt,
      model: row.model,
      duration: effectiveDuration,
      aspect_ratio: rowForAspect.aspect_ratio,
      resolution: row.resolution,
      seed: row.seed,
      camera_fixed: row.camera_fixed,
      watermark: row.watermark,
      provider: row.provider,
      drama_id: row.drama_id,
      storyboard_id: row.storyboard_id || undefined,
      image_url: (hasOmniRefs && !dashscopeFrames) ? undefined : row.image_url,
      first_frame_url: (hasOmniRefs && !dashscopeFrames && !bridgeContinuation) ? undefined : row.first_frame_url,
      bridge_continuation: bridgeContinuation,
      // 衔接镜：把上一镜的「当前主视频」整段作为参考视频（H3 ref_video 能继承布景/道具/光线/人物）
      reference_video_urls: bridgeContinuation ? (() => {
        try {
          const sb = db.prepare('SELECT episode_id, storyboard_number FROM storyboards WHERE id = ? AND deleted_at IS NULL').get(Number(row.storyboard_id));
          if (!sb) return null;
          const prev = db.prepare(`SELECT video_url, local_path FROM storyboards WHERE episode_id = ? AND storyboard_number < ? AND deleted_at IS NULL ORDER BY storyboard_number DESC LIMIT 1`).get(sb.episode_id, sb.storyboard_number);
          if (!prev) return null;
          const p = String(prev.local_path || '').trim();
          if (/\.(mp4|webm|mov|m4v)$/i.test(p)) return [p];
          const u = String(prev.video_url || '').trim();
          return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(u) ? [u] : null;
        } catch (_) {
          return null;
        }
      })() : null,
      last_frame_url: (hasOmniRefs && !dashscopeFrames) ? undefined : row.last_frame_url,
      reference_urls,
      files_base_url: filesBaseUrl,
      storage_local_path: storageLocalPath,
      video_gen_id: videoGenId,
    });
    const now2 = new Date().toISOString();
    if (result.error) {
      setVideoGenFailed(db, videoGenId, result.error, now2);
      if (row.task_id) taskService.updateTaskError(db, row.task_id, result.error);
      log.error('Video generation failed', { id: videoGenId, error: result.error });
      return;
    }
    const directVideo = resolveRemoteVideoUrl(result.video_url, result.error);
    if (directVideo.ok) {
      await finalizeSuccessfulVideo(db, log, videoGenId, row, rowForAspect, directVideo.video_url, '', config);
      return;
    }
    if (result.video_url) {
      setVideoGenFailed(db, videoGenId, directVideo.error, now2);
      if (row.task_id) taskService.updateTaskError(db, row.task_id, directVideo.error);
      log.error('Video generation failed', { id: videoGenId, error: directVideo.error });
      return;
    }
    if (result.task_id) {
      // 固化提交时的实例配置：之后切 ComfyUI 地址/换 pod，在跑任务仍按原实例轮询
      const engineConfigId = result.engine && result.engine.config_id != null
        ? Number(result.engine.config_id)
        : (config && config.id != null ? Number(config.id) : null);
      const engineKey = (result.engine && result.engine.key) || (String(config?.api_protocol || '').toLowerCase() === 'comfyui' ? 'comfyui' : null);
      const engineRef = (result.engine && result.engine.prompt_id) || null;
      // 衔接镜可能被自动切到别的工作流（如 U08 → U22）：把实际用的写进 model，界面/日志才对得上
      const engineWorkflow = (result.engine && result.engine.workflow) || null;
      db.prepare(
        'UPDATE video_generations SET status = ?, provider_task_id = ?, updated_at = ?, engine_config_id = COALESCE(?, engine_config_id), engine_key = COALESCE(?, engine_key), engine_ref = COALESCE(?, engine_ref), model = COALESCE(?, model) WHERE id = ?'
      ).run('processing', result.task_id, now2, engineConfigId, engineKey, engineRef, engineWorkflow, videoGenId);
      await pollProviderTaskAndFinalize(db, log, videoGenId, row, rowForAspect, result.task_id, config);
      return;
    }
    setVideoGenFailed(db, videoGenId, '未返回 task_id 或 video_url', now2);
    if (row.task_id) taskService.updateTaskError(db, row.task_id, '未返回 task_id 或 video_url');
  } catch (err) {
    const now2 = new Date().toISOString();
    setVideoGenFailed(db, videoGenId, err.message, now2);
    if (row && row.task_id) taskService.updateTaskError(db, row.task_id, err.message);
    log.error('Video generation error', { id: videoGenId, error: err.message });
  } finally {
    activeVideoPolls.delete(videoGenId);
  }
}

function createGeneration(db, log, body) {
  const task = taskService.createTask(db, log, 'video_generation', String(body.drama_id || ''));
  const now = new Date().toISOString();
  const dramaId = Number(body.drama_id) || 0;
  const storyboardId = body.storyboard_id != null ? Number(body.storyboard_id) : null;
  let prompt = body.prompt || '';
  // 「全身像 / 纯色背景」只属于设定图，注入视频会把成片场景刷成白底
  const style = sanitizeVideoStyleText((body.style || '').toString().trim());
  if (style) {
    const baseLower = String(prompt || '').toLowerCase();
    const styleLower = style.toLowerCase();
    if (!baseLower.includes(styleLower)) {
      prompt = prompt ? `${prompt}. Style: ${style}` : `Style: ${style}`;
    }
  }
  const model = body.model ?? null;
  // 按模型解析真实厂商，避免默认写成 chatfire 导致后续鉴权判断偏差
  const matched = videoClient.getDefaultVideoConfig(db, model || undefined);
  const provider = body.provider || matched?.provider || 'chatfire';
  const resolvedModel = model || pickModelId(matched?.default_model) || flattenModelIds(matched?.model)[0] || null;
  const duration = body.duration ?? null;
  let aspectRatio = null;
  if (body.aspect_ratio != null && String(body.aspect_ratio).trim() !== '') {
    aspectRatio = videoClient.normalizeAspectRatioForApi(body.aspect_ratio);
  }
  if (!aspectRatio && dramaId) {
    try {
      const dramaRow = db.prepare('SELECT metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(dramaId);
      if (dramaRow && dramaRow.metadata) {
        const meta = typeof dramaRow.metadata === 'string' ? JSON.parse(dramaRow.metadata) : dramaRow.metadata;
        if (meta && meta.aspect_ratio) aspectRatio = videoClient.normalizeAspectRatioForApi(meta.aspect_ratio);
      }
    } catch (_) {}
  }
  const resolution = body.resolution ?? null;
  const seed = body.seed != null ? Number(body.seed) : null;
  const cameraFixed = body.camera_fixed != null ? (body.camera_fixed ? 1 : 0) : null;
  const watermark = body.watermark != null ? (body.watermark ? 1 : 0) : 0;
  const imageUrl = body.image_url ?? null;
  const firstFrameUrl = body.first_frame_url ?? body.first_frame_local_path ?? null;
  const lastFrameUrl = body.last_frame_url ?? body.last_frame_local_path ?? null;
  const refImagesJson = body.reference_image_urls && Array.isArray(body.reference_image_urls)
    ? JSON.stringify(body.reference_image_urls.slice(0, 10))
    : null;
  db.prepare(
    `INSERT INTO video_generations (drama_id, storyboard_id, provider, prompt, model, duration, aspect_ratio, resolution, seed, camera_fixed, watermark, image_url, first_frame_url, last_frame_url, reference_image_urls, status, task_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?)`
  ).run(dramaId, storyboardId, provider, prompt, resolvedModel, duration, aspectRatio, resolution, seed, cameraFixed, watermark, imageUrl, firstFrameUrl, lastFrameUrl, refImagesJson, task.id, now, now);
  const videoGenId = db.prepare('SELECT last_insert_rowid() as id').get().id;
  setImmediate(() => {
    // 必须 catch：processVideoGeneration 是 async，函数体开头（try 之前）若抛错
    // 会变成 unhandledRejection → Node 直接退出 → 之后所有请求 500/连接失败
    Promise.resolve()
      .then(() => processVideoGeneration(db, log, videoGenId))
      .catch((err) => {
        log.error('processVideoGeneration unhandled', { id: videoGenId, error: err && err.message });
        try { setVideoGenFailed(db, videoGenId, (err && err.message) || '视频生成异常', new Date().toISOString()); } catch (_) {}
        try { activeVideoPolls.delete(videoGenId); } catch (_) {}
      });
  });
  return getById(db, videoGenId) || { id: videoGenId, task_id: task.id, status: 'processing' };
}

function deleteById(db, log, id) {
  const now = new Date().toISOString();
  const result = db.prepare('UPDATE video_generations SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, Number(id));
  return result.changes > 0;
}

module.exports = {
  resolutionTargetPixels,
  buildNormalizeVideoFilter,
  normalizeVideoFileToTargetPixels,
  downloadVideoToLocal,
  list,
  getById,
  createGeneration,
  deleteById,
  processVideoGeneration,
  resumeProcessingVideoGenerations,
  resumeFailedVideoPoll,
  resumePollForVideoGeneration,
};
