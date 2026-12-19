const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { createScriptStep } = require('../src/services/production/steps/script');
const { waitForTask } = require('../src/services/production/waitForTask');
const taskService = require('../src/services/taskService');

const noopLog = { info() {}, warn() {}, error() {} };

function createTestDb() {
  const db = new Database(':memory:');
  for (const file of ['01_init.sql', '30_productions.sql', '31_production_output_hash.sql']) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
  }
  return db;
}

function baseContext(db, overrides = {}) {
  return {
    db,
    log: noopLog,
    production: { id: 1, drama_id: 42, premise: '一个关于测试的故事梗概' },
    config: { episode_count: 1, genre: 'drama', style: 'historical' },
    step: { id: 1 },
    ...overrides,
  };
}

describe('script production step', () => {
  it('starts story generation with the production config, waits, and summarizes episodes', async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`
    ).run(42, 1, '第一集', '雨夜里，主角发现了一封信。', now, now);

    let capturedReq = null;
    const fakeStoryService = {
      startStoryGeneration(_db, _log, req) {
        capturedReq = req;
        return 'task-script-1';
      },
    };
    const step = createScriptStep({ storyGenerationService: fakeStoryService });
    let recordedTask = null;
    let waitedTask = null;
    const ctx = baseContext(db, {
      setTaskId(taskId) { recordedTask = taskId; },
      waitForTask: async (taskId) => {
        waitedTask = taskId;
        return { status: 'completed' };
      },
    });

    const artifact = await step.run(ctx);

    assert.equal(step.key, 'script');
    assert.equal(step.gate, 'review');
    assert.equal(capturedReq.drama_id, 42);
    assert.equal(capturedReq.premise, '一个关于测试的故事梗概');
    assert.equal(capturedReq.style, 'historical');
    assert.equal(capturedReq.drama_style, 'historical');
    assert.equal(capturedReq.genre, 'drama');
    assert.equal(capturedReq.episode_count, 1);
    assert.equal(recordedTask, 'task-script-1');
    assert.equal(waitedTask, 'task-script-1');
    assert.equal(artifact.task_id, 'task-script-1');
    assert.equal(artifact.episode_count, 1);
    assert.equal(artifact.episodes.length, 1);
    assert.equal(artifact.episodes[0].episode_number, 1);
    assert.equal(artifact.episodes[0].title, '第一集');
    assert.equal(artifact.episodes[0].script_chars, '雨夜里，主角发现了一封信。'.length);
    assert.match(artifact.episodes[0].script_preview, /雨夜/);
  });

  it('propagates the task failure with its message', async () => {
    const db = createTestDb();
    const fakeStoryService = {
      startStoryGeneration() { return 'task-failed'; },
    };
    const step = createScriptStep({ storyGenerationService: fakeStoryService });
    const ctx = baseContext(db, {
      waitForTask: async () => { throw new Error('模型调用失败'); },
    });

    await assert.rejects(step.run(ctx), /模型调用失败/);
  });

  it('removes U+FFFD replacement characters from the saved script', async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`
    ).run(42, 1, '第一集', '场1 【夜】\uFFFD\uFFFD破庙', now, now);

    const step = createScriptStep({
      storyGenerationService: { startStoryGeneration() { return 'task-clean'; } },
    });
    const ctx = baseContext(db, { waitForTask: async () => ({ status: 'completed' }) });
    const artifact = await step.run(ctx);

    const row = db.prepare('SELECT script_content FROM episodes WHERE drama_id = 42').get();
    assert.equal(row.script_content, '场1 【夜】破庙');
    assert.equal(artifact.episodes[0].script_preview, '场1 【夜】破庙');
  });

  it('changes its input hash when the premise or config changes', async () => {
    const db = createTestDb();
    const step = createScriptStep({
      storyGenerationService: { startStoryGeneration() { return 'task'; } },
    });
    const hashBase = await step.getInputHash(baseContext(db));
    const hashSame = await step.getInputHash(baseContext(db));
    const hashOtherPremise = await step.getInputHash(baseContext(db, {
      production: { id: 1, drama_id: 42, premise: '另一个故事梗概' },
    }));
    const hashOtherStyle = await step.getInputHash(baseContext(db, {
      config: { episode_count: 1, genre: 'drama', style: 'gufeng 3d' },
    }));

    assert.equal(hashBase, hashSame);
    assert.notEqual(hashBase, hashOtherPremise);
    assert.notEqual(hashBase, hashOtherStyle);
  });

  it('exposes an output fingerprint and a refreshable artifact from current episodes', async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`
    ).run(42, 1, '第一集', '场1 【夜】·破庙\n人物：沈砚\n△ 沈砚抬头。\n沈砚：谁？\n钩子类型：身份', now, now);

    const step = createScriptStep({
      storyGenerationService: { startStoryGeneration() { return 'task'; } },
    });
    const ctx = baseContext(db);
    const firstHash = step.getOutputHash(ctx);
    assert.equal(typeof firstHash, 'string');
    assert.equal(firstHash.length, 64);

    const firstArtifact = step.buildArtifact(ctx);
    assert.equal(firstArtifact.episode_count, 1);
    assert.ok(firstArtifact.estimated_duration_sec > 0);
    assert.match(firstArtifact.episodes[0].script_preview, /场1/);
    assert.ok(Array.isArray(firstArtifact.warnings));

    db.prepare('UPDATE episodes SET script_content = ? WHERE drama_id = ?')
      .run('场1 【夜】·破庙\n人物：沈砚\n△ 沈砚抬头。\n沈砚：谁在那里？\n钩子类型：身份', 42);
    const secondHash = step.getOutputHash(ctx);
    assert.notEqual(firstHash, secondHash);
    assert.notEqual(step.buildArtifact(ctx).episodes[0].script_chars, firstArtifact.episodes[0].script_chars);

    const emptyDb = createTestDb();
    assert.equal(step.getOutputHash(baseContext(emptyDb)), null);
  });
});

describe('waitForTask', () => {
  it('returns a completed task immediately', async () => {
    const db = createTestDb();
    const task = taskService.createTask(db, noopLog, 'test_task', 'r1');
    taskService.updateTaskResult(db, task.id, { ok: true });
    const result = await waitForTask(db, task.id, { intervalMs: 1, timeoutMs: 200 });
    assert.equal(result.status, 'completed');
    assert.equal(result.result, '{"ok":true}');
  });

  it('polls until a task completes', async () => {
    const db = createTestDb();
    const task = taskService.createTask(db, noopLog, 'test_task', 'r2');
    setTimeout(() => taskService.updateTaskResult(db, task.id, { done: true }), 15);
    const result = await waitForTask(db, task.id, { intervalMs: 5, timeoutMs: 500 });
    assert.equal(result.status, 'completed');
  });

  it('throws the task error for a failed task', async () => {
    const db = createTestDb();
    const task = taskService.createTask(db, noopLog, 'test_task', 'r3');
    taskService.updateTaskError(db, task.id, '上游失败');
    await assert.rejects(
      waitForTask(db, task.id, { intervalMs: 1, timeoutMs: 200 }),
      /上游失败/
    );
  });

  it('times out when a task never finishes', async () => {
    const db = createTestDb();
    const task = taskService.createTask(db, noopLog, 'test_task', 'r4');
    await assert.rejects(
      waitForTask(db, task.id, { intervalMs: 5, timeoutMs: 20 }),
      /超时/
    );
  });
});
