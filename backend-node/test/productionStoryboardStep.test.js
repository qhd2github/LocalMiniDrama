const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { createStoryboardStep } = require('../src/services/production/steps/storyboard');
const { waitForTask } = require('../src/services/production/waitForTask');
const taskService = require('../src/services/taskService');

const noopLog = { info() {}, warn() {}, error() {} };
const DRAMA_ID = 42;

function createTestDb() {
  const db = new Database(':memory:');
  for (const file of [
    '01_init.sql',
    '03_add_props_episode_id.sql',
    '14_storyboard_segments_and_model_map.sql',
    '15_storyboard_angle_structured.sql',
    '18_storyboard_narration.sql',
    '19_storyboard_universal_mode.sql',
    '30_productions.sql',
    '31_production_output_hash.sql',
  ]) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
  }
  // 真实库由 migrate.js 的 ensureColumns 补齐；这里补分镜步骤读取的最小列。
  db.exec(`
    ALTER TABLE storyboards ADD COLUMN result TEXT;
    ALTER TABLE storyboards ADD COLUMN layout_description TEXT;
    ALTER TABLE storyboards ADD COLUMN emotion TEXT;
    ALTER TABLE storyboards ADD COLUMN emotion_intensity INTEGER;
  `);
  return db;
}

function seedEpisode(db, script = '场1 【夜】·破庙正殿\n人物：沈砚、赵屠\n△ 沈砚推门。\n沈砚：快走。\n钩子类型：身份') {
  const now = new Date().toISOString();
  const episode = db.prepare(
    `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
     VALUES (?, 1, '第一集', ?, 'draft', ?, ?)`
  ).run(DRAMA_ID, script, now, now);
  const episodeId = Number(episode.lastInsertRowid);

  const characters = {};
  for (const [name, role, appearance] of [
    ['沈砚', 'main', '青衫书生'],
    ['赵屠', 'supporting', '满脸横肉'],
  ]) {
    const info = db.prepare(
      `INSERT INTO characters (drama_id, name, role, appearance, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(DRAMA_ID, name, role, appearance, now, now);
    const id = Number(info.lastInsertRowid);
    characters[name] = id;
    db.prepare('INSERT OR IGNORE INTO episode_characters (episode_id, character_id) VALUES (?, ?)')
      .run(episodeId, id);
  }

  const scene = db.prepare(
    `INSERT INTO scenes (drama_id, episode_id, location, time, prompt, created_at, updated_at)
     VALUES (?, ?, '破庙正殿', '夜', '', ?, ?)`
  ).run(DRAMA_ID, episodeId, now, now);
  const prop = db.prepare(
    `INSERT INTO props (drama_id, episode_id, name, type, description, created_at, updated_at)
     VALUES (?, ?, '朱砂密信', '关键道具', '', ?, ?)`
  ).run(DRAMA_ID, episodeId, now, now);

  return {
    episodeId,
    characters,
    sceneId: Number(scene.lastInsertRowid),
    propId: Number(prop.lastInsertRowid),
  };
}

function insertStoryboard(db, seed, fields = {}) {
  const now = new Date().toISOString();
  const info = db.prepare(
    `INSERT INTO storyboards
       (episode_id, scene_id, storyboard_number, title, location, time, duration, dialogue,
        narration, action, image_prompt, video_prompt, characters, creation_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    seed.episodeId,
    fields.scene_id ?? seed.sceneId,
    fields.storyboard_number ?? 1,
    fields.title ?? '推门',
    fields.location ?? '破庙正殿',
    fields.time ?? '夜',
    fields.duration ?? 5,
    fields.dialogue ?? null,
    fields.narration ?? null,
    fields.action ?? '沈砚推门。',
    fields.image_prompt ?? '图片提示词',
    fields.video_prompt ?? '视频提示词',
    fields.characters ?? JSON.stringify([{ id: seed.characters['沈砚'], name: '沈砚' }]),
    fields.creation_mode ?? 'classic',
    now,
    now
  );
  return Number(info.lastInsertRowid);
}

function completedTask(db, episodeId, result) {
  const task = taskService.createTask(db, noopLog, 'storyboard_generation', String(episodeId));
  taskService.updateTaskResult(db, task.id, result);
  return task.id;
}

function baseContext(db, overrides = {}) {
  return {
    db,
    log: noopLog,
    production: { id: 1, drama_id: DRAMA_ID },
    config: {
      style: 'historical',
      genre: 'drama',
      aspect_ratio: '16:9',
      target_duration_sec: null,
      storyboard: {
        model: 'storyboard-model',
        count: 2,
        video_duration: 90,
        include_narration: false,
        universal_omni: false,
      },
    },
    step: { id: 1 },
    waitForTask(taskId) {
      return waitForTask(db, taskId, { intervalMs: 1, timeoutMs: 500 });
    },
    ...overrides,
  };
}

describe('storyboard production step', () => {
  it('generates storyboards with configured options and summarizes the validated result', async () => {
    const db = createTestDb();
    const seed = seedEpisode(db);
    let captured = null;
    let recordedTaskId = null;
    let waitedTaskId = null;
    const fakeGenerate = (dbForStep, _log, episodeId, options) => {
      captured = { episodeId, options };
      const firstId = insertStoryboard(dbForStep, seed, {
        storyboard_number: 1,
        dialogue: null,
        action: '沈砚推门。',
        characters: JSON.stringify([{ id: seed.characters['沈砚'] }, { id: seed.characters['赵屠'], name: '赵屠' }]),
      });
      insertStoryboard(dbForStep, seed, {
        storyboard_number: 2,
        title: '快走',
        duration: 4,
        action: '',
        dialogue: '沈砚：快走。',
        characters: JSON.stringify([{ id: seed.characters['沈砚'], name: '沈砚' }]),
      });
      dbForStep.prepare('INSERT INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)')
        .run(firstId, seed.propId);
      return { task_id: completedTask(dbForStep, episodeId, { total: 2, truncated: false }) };
    };
    const step = createStoryboardStep({ generateStoryboard: fakeGenerate });
    const ctx = baseContext(db, {
      setTaskId(taskId) { recordedTaskId = taskId; },
      waitForTask(taskId) {
        waitedTaskId = taskId;
        return waitForTask(db, taskId, { intervalMs: 1, timeoutMs: 500 });
      },
    });

    const artifact = await step.run(ctx);

    assert.equal(step.key, 'storyboard');
    assert.equal(step.gate, 'review');
    assert.deepEqual(step.dependsOn, ['assets']);
    assert.equal(captured.episodeId, seed.episodeId);
    assert.deepEqual(captured.options, {
      model: 'storyboard-model',
      style: 'historical',
      storyboard_count: 2,
      video_duration: 90,
      aspect_ratio: '16:9',
      include_narration: false,
      universal_omni_storyboard: false,
    });
    assert.equal(recordedTaskId, waitedTaskId);
    assert.equal(artifact.task_id, recordedTaskId);
    assert.equal(artifact.counts.storyboards, 2);
    assert.equal(artifact.counts.characters, 2);
    assert.equal(artifact.counts.scenes, 1);
    assert.equal(artifact.counts.props, 1);
    assert.equal(artifact.total_duration_sec, 9);
    assert.equal(artifact.target_duration_sec, 90);
    assert.equal(artifact.target_storyboard_count, 2);
    assert.deepEqual(artifact.dialogue_coverage, {
      total: 1,
      matched: 1,
      missing_dialogue: [],
    });
    assert.equal(artifact.storyboards[0].characters[0].name, '沈砚');
    assert.equal(artifact.storyboards[0].characters[1].name, '赵屠');
    assert.equal(artifact.storyboards[0].props[0].name, '朱砂密信');
    assert.equal(artifact.storyboards[1].dialogue, '沈砚：快走。');
    assert.equal(artifact.storyboards[0].has_image_prompt, true);
    // 90 秒目标下，9 秒计划总时长应触发总时长偏差告警；结构与资产引用没有告警。
    assert.deepEqual(artifact.warnings.map((item) => item.code), ['STORYBOARD_TOTAL_DURATION_DEVIATION']);
  });

  it('refuses to generate storyboards before required assets exist', async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
       VALUES (?, 1, '第一集', '场1 【夜】·破庙正殿\n沈砚：快走。', 'draft', ?, ?)`
    ).run(DRAMA_ID, now, now);
    let generateCalls = 0;
    const step = createStoryboardStep({
      generateStoryboard: () => {
        generateCalls += 1;
        return { task_id: 'should-not-run' };
      },
    });

    await assert.rejects(step.run(baseContext(db)), /没有提取到角色/);
    assert.equal(generateCalls, 0);
  });

  it('fails when the storyboard task completes without saving any shot', async () => {
    const db = createTestDb();
    const seed = seedEpisode(db);
    const step = createStoryboardStep({
      generateStoryboard: (dbForStep, _log, episodeId) => ({
        task_id: completedTask(dbForStep, episodeId, { total: 0 }),
      }),
    });
    assert.ok(seed.episodeId > 0);

    await assert.rejects(step.run(baseContext(db)), /没有保存任何分镜/);
  });

  it('changes its input hash with the script, assets and generation options', async () => {
    const db = createTestDb();
    const seed = seedEpisode(db);
    const step = createStoryboardStep({ generateStoryboard: () => { throw new Error('not called'); } });
    const ctx = baseContext(db);

    const hashBase = await step.getInputHash(ctx);
    assert.equal(typeof hashBase, 'string');
    assert.equal(hashBase.length, 64);

    db.prepare('UPDATE characters SET appearance = ? WHERE id = ?').run('改穿黑衣', seed.characters['沈砚']);
    const hashAssets = await step.getInputHash(ctx);
    assert.notEqual(hashAssets, hashBase);

    const ctxWithNarration = baseContext(db, {
      config: {
        ...ctx.config,
        storyboard: { ...ctx.config.storyboard, include_narration: true },
      },
    });
    const hashNarration = await step.getInputHash(ctxWithNarration);
    assert.notEqual(hashNarration, hashAssets);

    const hashBeforeScript = await step.getInputHash(ctx);
    db.prepare('UPDATE episodes SET script_content = ? WHERE id = ?')
      .run('场1 【夜】·破庙正殿\n人物：沈砚、赵屠\n△ 沈砚推门。\n赵屠：站住。\n钩子类型：身份', seed.episodeId);
    const hashScript = await step.getInputHash(ctx);
    assert.notEqual(hashScript, hashBeforeScript);
  });

  it('exposes a storyboard output fingerprint that changes when shot content changes', async () => {
    const db = createTestDb();
    const seed = seedEpisode(db);
    const firstId = insertStoryboard(db, seed, { storyboard_number: 1, dialogue: '沈砚：快走。' });
    const secondId = insertStoryboard(db, seed, {
      storyboard_number: 2,
      title: '回头',
      duration: 4,
      action: '',
      dialogue: '赵屠：谁敢？',
      characters: JSON.stringify([{ id: seed.characters['赵屠'], name: '赵屠' }]),
    });
    const step = createStoryboardStep({ generateStoryboard: () => { throw new Error('not called'); } });
    const ctx = baseContext(db);

    const first = step.getOutputHash(ctx);
    assert.equal(typeof first, 'string');
    assert.equal(first.length, 64);
    const artifact = step.buildArtifact(ctx);
    assert.equal(artifact.counts.storyboards, 2);
    assert.match(artifact.storyboards[0].image_prompt_preview, /图片提示词/);

    db.prepare('UPDATE storyboards SET dialogue = ? WHERE id = ?').run('沈砚：别出声。', firstId);
    const edited = step.getOutputHash(ctx);
    assert.notEqual(edited, first);
    assert.equal(step.buildArtifact(ctx).storyboards[0].dialogue, '沈砚：别出声。');

    db.prepare('UPDATE storyboards SET deleted_at = ? WHERE id IN (?, ?)')
      .run(new Date().toISOString(), firstId, secondId);
    assert.equal(step.getOutputHash(ctx), null);
  });
});
