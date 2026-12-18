const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const service = require('../src/services/productionService');
const runner = require('../src/services/production/runner');
const { ProductionError } = require('../src/services/production/errors');

const noopLog = { info() {}, warn() {}, error() {} };

function createTestDb() {
  const db = new Database(':memory:');
  for (const file of ['01_init.sql', '30_productions.sql', '31_production_output_hash.sql']) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
  }
  return db;
}

function makeStep(key, options = {}) {
  return {
    key,
    label: options.label || key,
    gate: options.gate || 'auto',
    ...(options.getInputHash ? { getInputHash: options.getInputHash } : {}),
    ...(options.getOutputHash ? { getOutputHash: options.getOutputHash } : {}),
    ...(options.buildArtifact ? { buildArtifact: options.buildArtifact } : {}),
    run: options.run || (async () => ({ ok: true })),
  };
}

async function waitFor(getter, timeoutMs = 1500) {
  const startedAt = Date.now();
  while (true) {
    const value = getter();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('productionService', () => {
  it('creates a production from a premise and stops for review after the script step', async () => {
    const db = createTestDb();
    const calls = [];
    const registry = [
      makeStep('script', {
        gate: 'review',
        getInputHash: async () => 'hash-1',
        run: async () => {
          calls.push('script');
          return { episode_count: 1 };
        },
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { title: '测试短剧', premise: '一个人物在雨夜发现秘密。', auto_start: false },
      { registry }
    );
    assert.equal(created.status, 'draft');
    assert.equal(created.steps.length, 1);
    assert.equal(created.steps[0].step_key, 'script');
    assert.equal(created.drama_id > 0, true);

    service.startProduction(db, noopLog, created.id, { registry });
    const waiting = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'waiting_approval' ? current : null;
    });

    const step = waiting.steps[0];
    assert.equal(step.status, 'succeeded');
    assert.equal(step.approval, 'pending');
    assert.equal(step.approval_required, true);
    assert.equal(step.awaiting_approval, true);
    assert.equal(step.attempt, 1);
    assert.equal(step.input_hash, 'hash-1');
    assert.deepEqual(step.artifact, { episode_count: 1 });
    assert.deepEqual(calls, ['script']);

    assert.throws(
      () => service.approveStep(
        db,
        noopLog,
        created.id,
        'script',
        { expectedInputHash: 'wrong-hash' },
        { registry }
      ),
      (err) => err instanceof ProductionError && err.status === 409
    );

    service.approveStep(db, noopLog, created.id, 'script', { expectedInputHash: 'hash-1' }, { registry });
    const completed = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'completed' ? current : null;
    });
    assert.equal(completed.steps[0].approval, 'approved');
    assert.deepEqual(calls, ['script']);
  });

  it('stops on a failed step and retries only that step on the next run', async () => {
    const db = createTestDb();
    let failSecond = true;
    const runCounts = { one: 0, two: 0 };
    const registry = [
      makeStep('one', {
        run: async () => {
          runCounts.one += 1;
          return { value: 1 };
        },
      }),
      makeStep('two', {
        run: async () => {
          runCounts.two += 1;
          if (failSecond) throw new Error('第二步失败');
          return { value: 2 };
        },
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { premise: '一个测试梗概', auto_start: false },
      { registry }
    );
    service.startProduction(db, noopLog, created.id, { registry });
    const failed = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'failed' ? current : null;
    });

    assert.equal(failed.steps[0].status, 'succeeded');
    assert.equal(failed.steps[1].status, 'failed');
    assert.match(failed.steps[1].error_msg, /第二步失败/);
    assert.deepEqual(runCounts, { one: 1, two: 1 });

    failSecond = false;
    service.startProduction(db, noopLog, created.id, { registry });
    const completed = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'completed' ? current : null;
    });

    assert.deepEqual(runCounts, { one: 1, two: 2 });
    assert.equal(completed.steps[0].attempt, 1);
    assert.equal(completed.steps[1].attempt, 2);
    assert.deepEqual(completed.steps[1].artifact, { value: 2 });
  });

  it('invalidates a succeeded step and reruns it when its input hash changes', async () => {
    const db = createTestDb();
    let version = 'v1';
    let runCount = 0;
    const registry = [
      makeStep('one', {
        gate: 'auto',
        getInputHash: async () => version,
        run: async () => {
          runCount += 1;
          return { version };
        },
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { premise: '输入会变化', auto_start: false },
      { registry }
    );
    await runner.runProduction(db, noopLog, created.id, { registry });
    let current = service.getProduction(db, created.id, registry);
    assert.equal(current.status, 'completed');
    assert.equal(current.steps[0].input_hash, 'v1');
    assert.equal(current.steps[0].attempt, 1);

    version = 'v2';
    await runner.runProduction(db, noopLog, created.id, { registry });
    current = service.getProduction(db, created.id, registry);
    assert.equal(current.status, 'completed');
    assert.equal(current.steps[0].input_hash, 'v2');
    assert.equal(current.steps[0].attempt, 2);
    assert.equal(runCount, 2);
  });

  it('lets a completed production be re-evaluated without rerunning unchanged steps', async () => {
    const db = createTestDb();
    let runCount = 0;
    const registry = [
      makeStep('one', {
        run: async () => {
          runCount += 1;
          return { ok: true };
        },
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { premise: '完成后再次检查', auto_start: false },
      { registry }
    );
    await runner.runProduction(db, noopLog, created.id, { registry });
    let current = service.getProduction(db, created.id, registry);
    assert.equal(current.status, 'completed');

    service.startProduction(db, noopLog, created.id, { registry });
    current = await waitFor(() => {
      const view = service.getProduction(db, created.id, registry);
      return view.status === 'completed' ? view : null;
    });
    assert.equal(current.status, 'completed');
    assert.equal(runCount, 1);
  });

  it('resets an interrupted running step and resumes the production on startup recovery', async () => {
    const db = createTestDb();
    let runCount = 0;
    const registry = [
      makeStep('one', {
        run: async () => {
          runCount += 1;
          return { resumed: true };
        },
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { premise: '重启恢复测试', auto_start: false },
      { registry }
    );
    db.prepare("UPDATE productions SET status = 'running' WHERE id = ?").run(created.id);
    db.prepare("UPDATE production_steps SET status = 'running', attempt = 1 WHERE production_id = ?").run(created.id);

    const recovered = service.recoverOnStartup(db, noopLog, { registry });
    assert.equal(recovered.resumed_productions, 1);
    assert.equal(recovered.reset_steps, 1);

    const completed = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'completed' ? current : null;
    });
    assert.equal(runCount, 1);
    assert.equal(completed.steps[0].attempt, 2);
    assert.deepEqual(completed.steps[0].artifact, { resumed: true });
  });

  it('invalidates an approved step when its stored output changes and re-approval refreshes the artifact', async () => {
    const db = createTestDb();
    let content = 'v1';
    let runCount = 0;
    const registry = [
      makeStep('script', {
        gate: 'review',
        getInputHash: async () => 'stable-input',
        getOutputHash: () => content,
        buildArtifact: () => ({ content }),
        run: async () => {
          runCount += 1;
          return { content };
        },
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { premise: '输出漂移测试', auto_start: false },
      { registry }
    );
    service.startProduction(db, noopLog, created.id, { registry });
    const waiting = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'waiting_approval' ? current : null;
    });
    assert.equal(waiting.steps[0].artifact.content, 'v1');
    assert.equal(waiting.steps[0].output_hash, 'v1');

    service.approveStep(db, noopLog, created.id, 'script', { expectedInputHash: 'stable-input' }, { registry });
    const completed = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'completed' ? current : null;
    });
    assert.equal(completed.has_drift, false);
    assert.equal(completed.steps[0].output_hash, 'v1');

    content = 'v2';
    const drifted = service.getProduction(db, created.id, registry);
    assert.equal(drifted.status, 'completed');
    assert.equal(drifted.has_drift, true);
    assert.equal(drifted.steps[0].output_drift, true);
    assert.equal(drifted.steps[0].approval, 'approved');
    assert.equal(drifted.steps[0].approval_stale, true);
    assert.equal(drifted.steps[0].awaiting_approval, true);

    service.startProduction(db, noopLog, created.id, { registry });
    const waitingAgain = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'waiting_approval' ? current : null;
    });
    assert.equal(runCount, 1);
    assert.equal(waitingAgain.steps[0].approval, 'pending');
    assert.equal(waitingAgain.steps[0].output_hash, 'v2');
    assert.deepEqual(waitingAgain.steps[0].artifact, { content: 'v2' });

    service.approveStep(db, noopLog, created.id, 'script', { expectedInputHash: 'stable-input' }, { registry });
    const reapproved = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'completed' ? current : null;
    });
    assert.equal(runCount, 1);
    assert.equal(reapproved.has_drift, false);
    assert.equal(reapproved.steps[0].output_hash, 'v2');
  });

  it('binds approval to the current output when content changes before approval', async () => {
    const db = createTestDb();
    let content = 'v1';
    const registry = [
      makeStep('script', {
        gate: 'review',
        getInputHash: async () => 'stable-input',
        getOutputHash: () => content,
        buildArtifact: () => ({ content }),
        run: async () => ({ content }),
      }),
    ];

    const created = service.createProduction(
      db,
      noopLog,
      { premise: '审批前编辑剧本', auto_start: false },
      { registry }
    );
    service.startProduction(db, noopLog, created.id, { registry });
    const waiting = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'waiting_approval' ? current : null;
    });
    assert.equal(waiting.steps[0].output_hash, 'v1');

    content = 'v2-edited-before-approval';
    const drifted = service.getProduction(db, created.id, registry);
    assert.equal(drifted.steps[0].output_drift, true);

    service.approveStep(db, noopLog, created.id, 'script', { expectedInputHash: 'stable-input' }, { registry });
    const completed = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'completed' ? current : null;
    });
    assert.equal(completed.has_drift, false);
    assert.equal(completed.steps[0].output_hash, content);
    assert.deepEqual(completed.steps[0].artifact, { content });
  });

  it('validates the premise and the single-episode scope', () => {
    const db = createTestDb();
    assert.throws(
      () => service.createProduction(db, noopLog, { config: {} }, { registry: [] }),
      (err) => err instanceof ProductionError && err.code === 'BAD_REQUEST'
    );
    assert.throws(
      () => service.createProduction(db, noopLog, {
        premise: '梗概',
        config: { episode_count: 2 },
        auto_start: false,
      }, { registry: [] }),
      (err) => err instanceof ProductionError && /单集/.test(err.message)
    );
    assert.throws(
      () => service.createProduction(db, noopLog, {
        premise: '梗概',
        config: { gates: { script: 'manual' } },
        auto_start: false,
      }, { registry: [] }),
      (err) => err instanceof ProductionError && /auto 或 review/.test(err.message)
    );
  });

  it('registers script, assets then storyboard with review gates by default', () => {
    const db = createTestDb();
    const created = service.createProduction(
      db,
      noopLog,
      { premise: '默认步骤检查', auto_start: false }
    );
    assert.deepEqual(created.steps.map((step) => step.step_key), ['script', 'assets', 'storyboard']);
    assert.equal(created.steps[0].approval_required, true);
    assert.equal(created.steps[1].approval_required, true);
    assert.equal(created.steps[2].approval_required, true);
  });

  it('normalizes storyboard generation options from config', () => {
    const db = createTestDb();
    const created = service.createProduction(
      db,
      noopLog,
      {
        premise: '分镜参数测试',
        auto_start: false,
        config: {
          target_duration_sec: 100,
          style: 'historical',
          models: { storyboard: 'fallback-model' },
          storyboard: {
            count: 24,
            include_narration: true,
            universal_omni: true,
          },
        },
      }
    );
    assert.deepEqual(created.config.storyboard, {
      count: 24,
      video_duration: 100,
      include_narration: true,
      universal_omni: true,
      model: 'fallback-model',
    });

    assert.throws(
      () => service.createProduction(db, noopLog, {
        premise: '非法分镜参数',
        auto_start: false,
        config: { storyboard: { count: 0 } },
      }),
      (err) => err instanceof ProductionError && err.status === 400
    );
    assert.throws(
      () => service.createProduction(db, noopLog, {
        premise: '非法分镜参数',
        auto_start: false,
        config: { storyboard: { include_narration: 'maybe' } },
      }),
      (err) => err instanceof ProductionError && err.status === 400
    );
  });
});
