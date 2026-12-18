const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const mergedPP = require('../src/services/mergedEpisodePostProcess');
const { hasLocalFfmpeg, getFfmpegPath, getFfprobePath } = require('../src/utils/ffmpegPath');

describe('自动字幕：对白解析', () => {
  it('去掉「角色：」前缀和包裹引号', () => {
    assert.deepEqual(mergedPP.extractDialogueSubtitleSegments('阿溜：背不走？砸！'), ['背不走？砸！']);
    assert.deepEqual(mergedPP.extractDialogueSubtitleSegments('樊娴都：“刘縯！”'), ['刘縯！']);
    assert.deepEqual(mergedPP.extractDialogueSubtitleSegments('樊娴都："你天天看蚂蚁？" 刘文叔："嗯。还看谷子。"'), [
      '你天天看蚂蚁？',
      '嗯。还看谷子。',
    ]);
  });

  it('时间文案「12:30」不会被当成角色前缀截掉', () => {
    assert.deepEqual(mergedPP.extractDialogueSubtitleSegments('12:30 记得吃饭'), ['12:30 记得吃饭']);
  });

  it('没有对白时返回空数组', () => {
    assert.deepEqual(mergedPP.extractDialogueSubtitleSegments(''), []);
    assert.deepEqual(mergedPP.extractDialogueSubtitleSegments(null), []);
  });
});

describe('自动字幕：分句与时间轴', () => {
  it('长台词按标点拆成多条，不丢字', () => {
    const text = '刘钦：“我娶你那会儿，不过是个小小县令。你爹把女儿嫁给我，图的是刘家那点血脉。”';
    const segs = mergedPP.extractDialogueSubtitleSegments(text);
    const chunks = mergedPP.splitSubtitleChunks(segs[0], 18);
    assert.ok(chunks.length >= 2);
    assert.equal(chunks.join(''), segs[0]);
    assert.ok(chunks.every((c) => Array.from(c).length <= 18));
  });

  it('有对白时用对白，没有对白才回退到解说旁白', () => {
    const dlgCues = mergedPP.buildSceneSubtitleCues({
      dialogue: '阿溜：总算安全了。',
      narration: '他躲在钟后',
      startMs: 1000,
      durationMs: 5000,
    });
    assert.equal(dlgCues.length, 1);
    assert.equal(dlgCues[0].text, '总算安全了。');
    assert.equal(dlgCues[0].startMs, 1000);
    assert.equal(dlgCues[0].endMs, 6000);

    const narrCues = mergedPP.buildSceneSubtitleCues({
      dialogue: '',
      narration: '他躲在钟后，松了一口气。',
      startMs: 0,
      durationMs: 3000,
    });
    assert.equal(narrCues.length, 1);
    assert.equal(narrCues[0].text, '他躲在钟后，松了一口气。');
    assert.equal(narrCues[0].endMs, 3000);
  });

  it('多句台词在分镜时长内顺序铺开，不重叠', () => {
    const cues = mergedPP.buildSceneSubtitleCues({
      dialogue: '樊娴都："你天天看蚂蚁？" 刘文叔："嗯。还看谷子。"',
      startMs: 2000,
      durationMs: 4000,
    });
    assert.equal(cues.length, 2);
    assert.equal(cues[0].startMs, 2000);
    assert.equal(cues[0].endMs, cues[1].startMs);
    assert.equal(cues[1].endMs, 6000);
    assert.equal(cues[0].text, '你天天看蚂蚁？');
    assert.equal(cues[1].text, '嗯。还看谷子。');
  });

  it('多拍片段：第 2 拍才说话时，字幕等到第 2 拍再出现', () => {
    const universalText = [
      '画面风格和类型: 卡通化3D动画电影风格',
      '生成一个由以下2个分镜组成的视频。',
      '分镜1： 2秒: 阿溜抬手拍钟，无对白。',
      '分镜2： 3秒: 阿溜尖细嗓音说："背不走？砸！"镜头推近。',
      '音效：拍钟闷响',
    ].join('\n');
    const cues = mergedPP.buildSceneSubtitleCues({
      dialogue: '阿溜：背不走？砸！',
      universalText,
      startMs: 16000,
      durationMs: 5000,
    });
    assert.equal(cues.length, 1);
    assert.equal(cues[0].text, '背不走？砸！');
    assert.equal(cues[0].startMs, 18000);
    assert.equal(cues[0].endMs, 21000);
  });

  it('多拍片段：按实际片段时长等比缩放子分镜时间', () => {
    const universalText = '分镜1： 2秒: 拍钟，无对白。 分镜2： 3秒: 说道："背不走？砸！" 音效：闷响';
    const beats = mergedPP.parseSubShotBeats(universalText);
    assert.equal(beats.length, 2);
    assert.deepEqual(beats.map((b) => b.durationSec), [2, 3]);
    const cues = mergedPP.buildSceneSubtitleCues({
      dialogue: '阿溜：背不走？砸！',
      universalText,
      startMs: 0,
      durationMs: 6000,
    });
    // 计划总长 5 秒、实际 6 秒 → 第 2 拍从 2.4 秒开始
    assert.equal(cues[0].startMs, 2400);
    assert.equal(cues[0].endMs, 6000);
  });

  it('多拍片段：跨拍的台词分别落在各自子分镜时间段内', () => {
    const universalText = [
      '分镜1： 2秒: 沉吟，无对白。',
      '分镜2： 2秒: 刘钦说："刘縯性子太刚，文叔心思太细。"',
      '分镜3： 1秒: 刘钦画外续道："你多看着点——别让刚的折了，别让细的碎了。"',
    ].join('\n');
    const cues = mergedPP.buildSceneSubtitleCues({
      dialogue: '刘钦："刘縯性子太刚，文叔心思太细。你多看着点——别让刚的折了，别让细的碎了。"',
      universalText,
      startMs: 0,
      durationMs: 5000,
    });
    assert.equal(cues[0].text, '刘縯性子太刚，文叔心思太细。');
    assert.equal(cues[0].startMs, 2000);
    assert.equal(cues[0].endMs, 4000);
    assert.ok(cues.slice(1).every((c) => c.startMs >= 4000));
    assert.equal(cues[cues.length - 1].endMs, 5000);
  });

  it('对白在子分镜文案里匹配不到时，回退到按整段时长铺开', () => {
    const cues = mergedPP.buildSceneSubtitleCues({
      dialogue: '阿溜：背不走？砸！',
      universalText: '分镜1： 2秒: 院子里空无一物。 分镜2： 3秒: 月亮升起。',
      startMs: 1000,
      durationMs: 5000,
    });
    assert.equal(cues.length, 1);
    assert.equal(cues[0].startMs, 1000);
    assert.equal(cues[0].endMs, 6000);
  });
});

describe('自动字幕：合成后处理', () => {
  it('只有对白时烧录字幕并保留原视频音频', { skip: !hasLocalFfmpeg() }, async () => {
    // 放在 backend-node/data 下：部分 Windows 沙箱会拒绝子进程向系统 Temp 目录写文件
    const dir = fs.mkdtempSync(path.join(__dirname, '..', 'data', 'tmp-subs-'));
    const storageRoot = path.join(dir, 'storage');
    const videosDir = path.join(storageRoot, 'videos');
    const mergedDir = path.join(storageRoot, 'merged');
    fs.mkdirSync(videosDir, { recursive: true });
    fs.mkdirSync(mergedDir, { recursive: true });

    const ffmpeg = getFfmpegPath();
    const ffprobe = getFfprobePath();
    const clipPath = path.join(videosDir, 'clip.mp4');
    const audioSrc = 'sine=frequency=440:duration=2';
    const make = spawnSync(ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x223344:s=640x360:d=2:r=24',
      '-f', 'lavfi', '-i', audioSrc,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      clipPath,
    ], { encoding: 'utf8' });
    assert.equal(make.status, 0, make.stderr);
    const mergedAbsPath = path.join(mergedDir, 'merged_test.mp4');
    fs.copyFileSync(clipPath, mergedAbsPath);

    const db = new Database(':memory:');
    db.exec(`CREATE TABLE storyboards (
      id INTEGER PRIMARY KEY, dialogue TEXT, narration TEXT, universal_segment_text TEXT,
      audio_local_path TEXT, narration_audio_local_path TEXT, deleted_at TEXT
    )`);
    db.prepare('INSERT INTO storyboards (id, dialogue, narration, universal_segment_text, deleted_at) VALUES (?, ?, ?, ?, NULL)').run(
      1,
      '阿溜：背不走？砸！',
      null,
      '分镜1： 1秒: 拍钟，无对白。\n分镜2： 1秒: 阿溜说："背不走？砸！"'
    );

    const log = { info() {}, warn() {}, error() {}, debug() {} };
    const res = await mergedPP.runMergedEpisodePostProcess(db, log, {
      mergedAbsPath,
      storageRoot,
      scenes: [{ scene_id: 1, video_url: '/static/videos/clip.mp4', duration: 5 }],
      episodeId: 99,
      mergeOpts: { burn_narration_subtitles: true },
    });
    db.close();

    assert.equal(res.ok, true, res.error);
    assert.ok(fs.existsSync(res.relativePath ? path.join(storageRoot, res.relativePath) : path.join(mergedDir, 'merged_test_post.mp4')));

    const srtPath = path.join(mergedDir, 'merged_test_subtitles.srt');
    assert.ok(fs.existsSync(srtPath));
    const srt = fs.readFileSync(srtPath, 'utf8');
    assert.match(srt, /背不走？砸！/);
    assert.doesNotMatch(srt, /阿溜：/);
    // 分镜时长用的是片段真实时长（2s），不是入库的计划时长（5s）；台词在第 2 拍 → 从 1s 开始
    assert.match(srt, /00:00:01,000 --> 00:00:02,000/);

    const outPath = path.join(mergedDir, 'merged_test_post.mp4');
    const probe = spawnSync(ffprobe, [
      '-v', 'error', '-show_entries', 'stream=index,codec_type', '-of', 'csv=p=0', outPath,
    ], { encoding: 'utf8' });
    const streams = String(probe.stdout || '').trim();
    assert.match(streams, /,audio/);
    assert.match(streams, /,video/);

    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
});
