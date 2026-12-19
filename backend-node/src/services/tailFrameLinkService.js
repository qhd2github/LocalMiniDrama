const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getFfmpegPath, hasLocalFfmpeg } = require('../utils/ffmpegPath');
let sharp;
try { sharp = require('sharp'); } catch (_) { sharp = null; }

/**
 * 末帧参考图可能带着视频两侧的黑边（例如成片后半段被模型/旧归一化加了边）。
 * 带黑边的尾帧会被下一镜继续当布局参考，把黑边一路传下去；
 * 这里按“纯黑列/行”裁掉四周黑边，再 cover 回原尺寸，得到干净的同尺寸参考图。
 * @returns {Promise<{left:number,right:number,top:number,bottom:number}|null>}
 */
async function cropBlackBarsFromImage(absPath) {
  if (!sharp) return null;
  try {
    const meta = await sharp(absPath).metadata();
    const W = Number(meta.width) || 0;
    const H = Number(meta.height) || 0;
    if (!W || !H) return null;
    const { data, info } = await sharp(absPath).greyscale().raw().toBuffer({ resolveWithObject: true });
    const iw = info.width;
    const ih = info.height;
    const colMean = new Array(iw).fill(0);
    const rowMean = new Array(ih).fill(0);
    for (let y = 0; y < ih; y += 1) {
      let rowAcc = 0;
      const line = y * iw;
      for (let x = 0; x < iw; x += 1) {
        const v = data[line + x];
        colMean[x] += v;
        rowAcc += v;
      }
      rowMean[y] = rowAcc / iw;
    }
    for (let x = 0; x < iw; x += 1) colMean[x] /= ih;
    const BLACK = 2.5;
    const maxX = Math.floor(iw * 0.15);
    const maxY = Math.floor(ih * 0.15);
    let left = 0;
    while (left < maxX && colMean[left] <= BLACK) left += 1;
    let right = 0;
    while (right < maxX && colMean[iw - 1 - right] <= BLACK) right += 1;
    let top = 0;
    while (top < maxY && rowMean[top] <= BLACK) top += 1;
    let bottom = 0;
    while (bottom < maxY && rowMean[ih - 1 - bottom] <= BLACK) bottom += 1;
    if (!left && !right && !top && !bottom) return null;
    const cropW = iw - left - right;
    const cropH = ih - top - bottom;
    if (cropW < 64 || cropH < 64) return null;
    const tmp = `${absPath}.crop-${Date.now()}.jpg`;
    await sharp(absPath)
      .extract({ left, top, width: cropW, height: cropH })
      .resize(W, H, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 95 })
      .toFile(tmp);
    // Windows 上 copyFile 覆盖 sharp 刚读过的原图会报 UNKNOWN；改名替换并重试更稳
    let replaced = false;
    for (let attempt = 1; attempt <= 4 && !replaced; attempt += 1) {
      try {
        fs.renameSync(tmp, absPath);
        replaced = true;
      } catch (e) {
        if (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') throw e;
        spawnSync(process.platform === 'win32' ? 'cmd' : 'sh', process.platform === 'win32' ? ['/c', 'timeout', '/t', '1', '/nobreak', '>nul'] : ['-c', 'sleep 1'], { encoding: 'utf8' });
      }
    }
    if (!replaced) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      return null;
    }
    return { left, right, top, bottom };
  } catch (_) {
    return null;
  }
}

/**
 * 上一镜布局参考服务：
 * 优先取当前分镜主视频的最后一帧；没有成片（或提取失败）时，回退到调用方传入的上一镜分镜图。
 * 结果写入下一个分镜的 first_frame_image_id，仅用于布局/站位/光影参考，不覆盖本镜主图字段。
 */
function routes(db, cfg, log) {
  return {
    linkTailFrame: async (req, res) => {
      try {
        const storyboardId = parseInt(req.params.id, 10);
        const body = req.body || {};
        const dramaId = body.drama_id;

        if (!storyboardId || !dramaId) {
          return res.status(400).json({ error: '缺少必要参数' });
        }

        // 1. 当前分镜 + 下一个分镜
        const currentSb = db
          .prepare('SELECT episode_id, storyboard_number FROM storyboards WHERE id = ? AND deleted_at IS NULL')
          .get(storyboardId);
        if (!currentSb) {
          return res.status(404).json({ error: '分镜不存在' });
        }
        const nextSb = db.prepare(`
          SELECT id, storyboard_number FROM storyboards
          WHERE episode_id = ? AND storyboard_number > ? AND deleted_at IS NULL
          ORDER BY storyboard_number ASC LIMIT 1
        `).get(currentSb.episode_id, currentSb.storyboard_number || 0);
        if (!nextSb) {
          return res.status(400).json({ error: '没有下一个分镜可供参考' });
        }

        const now = new Date().toISOString();
        const fallbackImageUrl = String(body.fallback_image_url || '').trim();
        const fallbackLocalPath = String(body.fallback_local_path || '').trim();
        const hasFallback = !!(fallbackImageUrl || fallbackLocalPath);

        const createLayoutRef = ({ imageUrl, localPath, prompt, model, width = null, height = null, source }) => {
          const insert = db.prepare(`
            INSERT INTO image_generations (
              drama_id, episode_id, storyboard_id, prompt, provider, model, frame_type, status,
              image_url, local_path, width, height,
              created_at, updated_at, completed_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'prev_layout_ref', ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          const info = insert.run(
            dramaId,
            currentSb.episode_id,
            nextSb.id,
            prompt,
            'tail-frame',
            model,
            'completed',
            imageUrl || null,
            localPath || null,
            width,
            height,
            now,
            now,
            now
          );
          const newImageId = info.lastInsertRowid;
          const nextSbCurrent = db
            .prepare('SELECT first_frame_image_id, image_url, local_path FROM storyboards WHERE id = ?')
            .get(nextSb.id);

          // 只绑「布局参考图」，绝不覆盖 storyboards.image_url / local_path：
          // 这两个字段代表「本镜主图 / 主视频路径」，合成整集时 getVideoUrlForStoryboard() 会优先读 local_path，
          // 被写成 jpg 后该段会被当成坏视频丢掉（曾导致成片少一段）。
          db.prepare(`
            UPDATE storyboards
            SET first_frame_image_id = ?, updated_at = ?
            WHERE id = ?
          `).run(newImageId, now, nextSb.id);

          log.info('[上一镜布局参考] 已写入', {
            from_storyboard: storyboardId,
            to_storyboard: nextSb.id,
            new_image_id: newImageId,
            source,
            prev_first_frame_id: nextSbCurrent?.first_frame_image_id,
          });
          return { newImageId, imageUrl: imageUrl || null, localPath: localPath || null, source };
        };

        const finishWithFallback = (reason, errorWhenMissing) => {
          if (!hasFallback) {
            res.status(400).json({ error: errorWhenMissing || '当前分镜没有可用视频或分镜图，无法生成上一镜布局参考' });
            return;
          }
          const saved = createLayoutRef({
            imageUrl: fallbackImageUrl || null,
            localPath: fallbackLocalPath || null,
            prompt: `上一镜布局参考：分镜 #${currentSb.storyboard_number ?? storyboardId} 分镜图（上一镜暂无成片）`,
            model: 'storyboard-fallback',
            source: 'storyboard',
          });
          log.info('[上一镜布局参考] 使用上一镜分镜图回退', {
            reason,
            from_storyboard: storyboardId,
            to_storyboard: nextSb.id,
          });
          res.json({
            success: true,
            message: '已使用上一镜分镜图作为布局参考',
            next_storyboard_id: nextSb.id,
            new_first_frame_image_id: saved.newImageId,
            image_url: saved.imageUrl,
            local_path: saved.localPath,
            source: 'storyboard',
          });
        };

        // 2. 取「当前主视频」的末帧：优先用 storyboard.video_url/local_path（界面播放/合成用的就是它），
        //    分镜上没有视频时才回退到最新完成的生成记录。
        //    旧实现一律取「最新生成」，于是界面显示 A、尾帧却来自 B，接上去对不上。
        const sbRow = db
          .prepare('SELECT video_url, local_path FROM storyboards WHERE id = ? AND deleted_at IS NULL')
          .get(storyboardId);
        const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;
        const pickByPath = (p) => {
          const s = String(p || '').trim();
          if (!s || !VIDEO_EXT_RE.test(s)) return null;
          const row = db.prepare(`
            SELECT id, local_path, video_url FROM video_generations
            WHERE storyboard_id = ? AND status = 'completed' AND deleted_at IS NULL
              AND (local_path = ? OR video_url = ?)
            ORDER BY created_at DESC LIMIT 1
          `).get(storyboardId, s, s);
          return row || null;
        };
        const sbMain =
          pickByPath(sbRow && sbRow.local_path) ||
          (sbRow
            ? db.prepare(`
                SELECT id, local_path, video_url FROM video_generations
                WHERE storyboard_id = ? AND status = 'completed' AND deleted_at IS NULL AND video_url = ?
                ORDER BY created_at DESC LIMIT 1
              `).get(storyboardId, String(sbRow.video_url || '').trim())
            : null);
        const video = (sbMain && sbMain.local_path)
          ? sbMain
          : db.prepare(`
              SELECT id, local_path, video_url FROM video_generations
              WHERE storyboard_id = ? AND status = 'completed' AND deleted_at IS NULL
              ORDER BY created_at DESC LIMIT 1
            `).get(storyboardId);

        if (!video || !video.local_path) {
          return finishWithFallback('no_video', '当前分镜没有可用的本地视频，且没有提供上一镜分镜图');
        }

        // 3. 检查 ffmpeg 是否可用
        if (!hasLocalFfmpeg()) {
          return finishWithFallback('no_ffmpeg', '服务器未安装 ffmpeg，无法提取视频帧');
        }

        const ffmpeg = getFfmpegPath();

        // 4. 构建视频文件绝对路径
        // local_path 通常是相对路径，如 media/videos/xxx.mp4
        const rawStorage = cfg?.storage?.local_path || './data/storage';
        const storageBase = path.isAbsolute(rawStorage)
          ? rawStorage
          : path.join(process.cwd(), rawStorage);
        const videoAbsPath = path.isAbsolute(video.local_path)
          ? video.local_path
          : path.join(storageBase, video.local_path.replace(/^\/+/, ''));

        if (!fs.existsSync(videoAbsPath)) {
          return finishWithFallback('missing_video_file', '视频文件不存在: ' + video.local_path);
        }

        // 5. 准备输出图片路径
        const timestamp = Date.now();
        const outputFileName = `tailframe_${storyboardId}_to_${nextSb.id}_${timestamp}.jpg`;
        const imagesDir = path.join(storageBase, 'media', 'images');
        if (!fs.existsSync(imagesDir)) {
          fs.mkdirSync(imagesDir, { recursive: true });
        }
        const outputAbsPath = path.join(imagesDir, outputFileName);
        const outputRelPath = `media/images/${outputFileName}`;

        // 6. 提取「真正的最后一帧」：
        // 旧实现用 `-sseof -1`（跳到末尾前 1 秒，再取 1 帧）→ 5 秒视频拿到的是 4 秒那一帧，
        // 下一镜首帧就跟上一镜结尾差了一秒（人物位置对不上）。现在先用 ffprobe 取真实时长，
        // 再定位到 dur-0.05s 取帧；探不到时长才退回 -sseof -0.3。
        log.info('[上一镜布局参考] 开始提取视频末帧', { from: video.local_path, to: outputRelPath });

        let videoDurationSec = 0;
        try {
          const { getFfprobePath } = require('../utils/ffmpegPath');
          const ffprobe = getFfprobePath && getFfprobePath();
          if (ffprobe) {
            const probeDur = spawnSync(ffprobe, [
              '-v', 'error',
              '-show_entries', 'format=duration',
              '-of', 'default=nw=1:nk=1',
              videoAbsPath,
            ], { encoding: 'utf8', timeout: 30000 });
            const parsedDur = Number(String(probeDur.stdout || '').trim());
            if (Number.isFinite(parsedDur) && parsedDur > 0) videoDurationSec = parsedDur;
          }
        } catch (_) { /* 探不到时长就走 -sseof 兜底 */ }

        const seekArgs = videoDurationSec > 0.2
          ? ['-ss', (Math.max(0, videoDurationSec - 0.05)).toFixed(3)]
          : ['-sseof', '-0.3'];
        const result = spawnSync(ffmpeg, [
          ...seekArgs,
          '-i', videoAbsPath,
          '-update', '1',
          '-q:v', '2',
          '-frames:v', '1',
          '-y',
          outputAbsPath,
        ], { encoding: 'utf8', timeout: 60000 });
        log.info('[上一镜布局参考] 取帧位置', { duration_sec: videoDurationSec || null, seek: seekArgs.join(' ') });

        if (result.error || result.status !== 0) {
          log.error('[上一镜布局参考] ffmpeg 失败', { stderr: result.stderr?.slice(-500) });
          return finishWithFallback('ffmpeg_failed', 'ffmpeg 提取帧失败: ' + (result.stderr || result.error?.message || '未知错误'));
        }

        if (!fs.existsSync(outputAbsPath)) {
          return finishWithFallback('frame_missing', '提取帧后文件未生成');
        }

        // 成片若自带左右/上下黑边，别把黑边一起传给下一镜的布局参考
        const croppedBars = await cropBlackBarsFromImage(outputAbsPath);
        if (croppedBars) {
          log.info('[上一镜布局参考] 已裁掉尾帧黑边', {
            from_storyboard: storyboardId,
            to_storyboard: nextSb.id,
            ...croppedBars,
          });
        }

        // 7. 获取图片尺寸（可选，用于记录）
        let width = null;
        let height = null;
        try {
          const { getFfprobePath } = require('../utils/ffmpegPath');
          const ffprobe = getFfprobePath && getFfprobePath();
          if (ffprobe) {
            const probe = spawnSync(ffprobe, [
              '-v', 'error', '-select_streams', 'v:0',
              '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0',
              outputAbsPath,
            ], { encoding: 'utf8' });
            if (probe.stdout) {
              const [w, h] = probe.stdout.trim().split('x');
              width = w ? parseInt(w, 10) : null;
              height = h ? parseInt(h, 10) : null;
            }
          }
        } catch (_) { /* 忽略尺寸探测错误 */ }

        // 8. 在 image_generations 表创建记录并绑定为下一镜的布局参考
        const filesBase = cfg?.files?.base_url || '';
        const imageUrl = filesBase ? `${filesBase.replace(/\/$/, '')}/${outputRelPath}` : null;
        const saved = createLayoutRef({
          imageUrl,
          localPath: outputRelPath,
          prompt: `上一镜布局参考：从分镜 #${currentSb.storyboard_number ?? storyboardId} 视频提取的最后一帧`,
          model: 'tail-frame-extract',
          width,
          height,
          source: 'video_tail',
        });

        res.json({
          success: true,
          message: '上一镜布局参考已更新（使用上一镜成片末帧）',
          next_storyboard_id: nextSb.id,
          new_first_frame_image_id: saved.newImageId,
          image_url: saved.imageUrl,
          local_path: saved.localPath,
          source: 'video_tail',
        });
      } catch (err) {
        log.error('storyboards link-tail-frame', { error: err.message, stack: err.stack });
        res.status(500).json({ error: err.message || '生成上一镜布局参考失败' });
      }
    },
  };
}

module.exports = routes;
module.exports.cropBlackBarsFromImage = cropBlackBarsFromImage;
