'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { getFfmpegPath, getFfprobePath, hasLocalFfmpeg } = require('../src/utils/ffmpegPath');

/**
 * 回归：旧实现用 `-sseof -1`（末尾前 1 秒那帧）→ 5 秒视频拿到 4 秒的画面。
 * 新实现先 ffprobe 取时长，再定位到 dur-0.05 取帧。
 * 这里用一段 2 秒渐变视频验证：取到的应是「接近末尾」的那一帧。
 */
test('尾帧提取取的是末尾帧（不是末尾前 1 秒）', { skip: !hasLocalFfmpeg() }, async () => {
  const ffmpeg = getFfmpegPath();
  const ffprobe = getFfprobePath();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-'));
  const video = path.join(dir, 'v.mp4');

  // 2 秒纯色渐变（白→黑），末帧应接近全黑
  const make = spawnSync(ffmpeg, [
    '-f', 'lavfi', '-i', 'color=c=white:s=160x120:d=2',
    '-vf', 'geq=lum=255*(1-T/2):cb=128:cr=128',
    '-pix_fmt', 'yuv420p', '-y', video,
  ], { encoding: 'utf8' });
  assert.equal(make.status, 0, make.stderr && make.stderr.slice(-300));

  const probe = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', video], { encoding: 'utf8' });
  const dur = Number(String(probe.stdout || '').trim());
  assert.ok(dur > 1.8 && dur <= 2.2, `probe duration ${dur}`);

  const frameAt = (seek) => {
    const out = path.join(dir, `f_${seek}.jpg`);
    const r = spawnSync(ffmpeg, ['-ss', String(seek), '-i', video, '-update', '1', '-q:v', '2', '-frames:v', '1', '-y', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr && r.stderr.slice(-300));
    // 用 ffmpeg 统计平均亮度（黑接近 0）
    const sig = spawnSync(ffmpeg, ['-i', out, '-vf', 'signalstats,metadata=print', '-f', 'null', '-'], { encoding: 'utf8' });
    const m = String(sig.stderr || '').match(/lavfi\.signalstats\.YAVG=([\d.]+)/);
    return m ? Number(m[1]) : NaN;
  };

  const oldSeek = frameAt(Math.max(0, dur - 1));   // 旧逻辑：末尾前 1 秒
  const newSeek = frameAt(Math.max(0, dur - 0.05)); // 新逻辑：末尾
  assert.ok(newSeek < oldSeek, `末尾帧应更暗：old=${oldSeek} new=${newSeek}`);
});
