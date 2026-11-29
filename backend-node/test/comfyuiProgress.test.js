const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const comfy = require('../src/services/comfyuiClient');
const progress = require('../src/services/comfyuiProgress');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };
const originalGetQueue = comfy.getQueue;

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE async_tasks (
      id           TEXT PRIMARY KEY,
      type         TEXT,
      status       TEXT,
      progress     INTEGER DEFAULT 0,
      message      TEXT,
      error        TEXT,
      result       TEXT,
      resource_id  TEXT,
      created_at   TEXT,
      updated_at   TEXT,
      completed_at TEXT,
      deleted_at   TEXT
    );
  `);
  db.prepare(
    "INSERT INTO async_tasks (id, type, status, progress, message, created_at, updated_at) VALUES ('t1', 'video_generation', 'processing', 0, '', 'now', 'now')"
  ).run();
  return db;
}

function taskRow(db) {
  return db.prepare("SELECT status, progress, message FROM async_tasks WHERE id = 't1'").get();
}

describe('comfyuiProgress.queuePosition', () => {
  it('识别正在执行的任务', () => {
    const queue = { raw: { running: [[1, 'pid-1', {}, {}, []]], pending: [] } };
    assert.deepEqual(progress.queuePosition(queue, 'pid-1'), { state: 'running', ahead: 0 });
  });

  it('识别排队位置（前面有几个）', () => {
    const queue = {
      raw: {
        running: [[1, 'other', {}, {}, []]],
        pending: [[2, 'a', {}, {}, []], [3, 'b', {}, {}, []], [4, 'pid-2', {}, {}, []]],
      },
    };
    const out = progress.queuePosition(queue, 'pid-2');
    assert.equal(out.state, 'pending');
    assert.equal(out.ahead, 2);
    assert.equal(out.position, 3);
    assert.equal(out.pendingTotal, 3);
  });

  it('队列里找不到时返回 unknown', () => {
    assert.equal(progress.queuePosition({ raw: { running: [], pending: [] } }, 'nope').state, 'unknown');
    assert.equal(progress.queuePosition(null, 'x').state, 'unknown');
    assert.equal(progress.queuePosition({ raw: {} }, '').state, 'unknown');
  });
});

describe('comfyuiProgress 文案与进度估算', () => {
  it('排队中提示前面还有几个任务', () => {
    assert.equal(progress.messageFor({ state: 'pending', ahead: 3 }, 0), 'ComfyUI 排队中（前面 3 个任务）');
    assert.equal(progress.messageFor({ state: 'pending', ahead: 0 }, 0), 'ComfyUI 排队中');
  });

  it('执行中提示已耗时（秒/分秒）', () => {
    assert.equal(progress.messageFor({ state: 'running' }, 45000), 'ComfyUI 执行中（已 45秒）');
    assert.equal(progress.messageFor({ state: 'running' }, 125000), 'ComfyUI 执行中（已 2分5秒）');
  });

  it('排队中不报百分比（哨兵 -1 → 前端隐藏进度条）', () => {
    assert.equal(progress.QUEUED_PROGRESS, -1);
    assert.equal(progress.progressFor({ state: 'pending', ahead: 0 }, 0), -1);
    assert.equal(progress.progressFor({ state: 'pending', ahead: 8 }, 300000), -1);
  });

  it('执行中进度随耗时爬坡且有上限', () => {
    assert.equal(progress.progressFor({ state: 'running' }, 0), 20);
    assert.equal(progress.progressFor({ state: 'running' }, 400000), 90);
    assert.equal(progress.progressFor({ state: 'unknown' }, 0), 5);
  });
});

describe('comfyuiProgress.reportComfyPromptProgress', () => {
  let db;
  beforeEach(() => {
    db = createDb();
  });
  afterEach(() => {
    comfy.getQueue = originalGetQueue;
    progress.forgetComfyProgress('t1');
  });

  it('把「排队中」写入 async_tasks', async () => {
    comfy.getQueue = async () => ({ raw: { running: [], pending: [[1, 'a', {}, {}, []], [2, 'pid-1', {}, {}, []]] } });
    const out = await progress.reportComfyPromptProgress(db, noopLog, {
      taskId: 't1',
      promptId: 'pid-1',
      config: {},
      elapsedMs: 0,
    });
    assert.equal(out.state, 'pending');
    const row = taskRow(db);
    assert.equal(row.status, 'processing');
    assert.equal(row.message, 'ComfyUI 排队中（前面 1 个任务）');
    // 排队中写哨兵 -1：前端不画进度条，只显示「排队中（前面 N 个）」
    assert.equal(row.progress, progress.QUEUED_PROGRESS);
  });

  it('把「执行中」写入 async_tasks', async () => {
    comfy.getQueue = async () => ({ raw: { running: [[1, 'pid-1', {}, {}, []]], pending: [] } });
    await progress.reportComfyPromptProgress(db, noopLog, {
      taskId: 't1',
      promptId: 'pid-1',
      config: {},
      elapsedMs: 60000,
    });
    const row = taskRow(db);
    assert.equal(row.message, 'ComfyUI 执行中（已 1分0秒）');
    assert.equal(row.progress, 32);
  });

  it('5 秒内重复调用被节流（force 可绕过）', async () => {
    comfy.getQueue = async () => ({ raw: { running: [[1, 'pid-1', {}, {}, []]], pending: [] } });
    const first = await progress.reportComfyPromptProgress(db, noopLog, { taskId: 't1', promptId: 'pid-1', config: {} });
    const second = await progress.reportComfyPromptProgress(db, noopLog, { taskId: 't1', promptId: 'pid-1', config: {} });
    const forced = await progress.reportComfyPromptProgress(db, noopLog, {
      taskId: 't1',
      promptId: 'pid-1',
      config: {},
      force: true,
    });
    assert.ok(first);
    assert.equal(second, null);
    assert.ok(forced);
  });

  it('实例查询失败时退回时间估算，不抛错', async () => {
    comfy.getQueue = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const out = await progress.reportComfyPromptProgress(db, noopLog, {
      taskId: 't1',
      promptId: 'pid-1',
      config: {},
      elapsedMs: 30000,
    });
    assert.equal(out.state, 'unknown');
    const row = taskRow(db);
    assert.equal(row.message, 'ComfyUI 生成中（已 30秒）');
  });

  it('没有 taskId 时直接跳过', async () => {
    assert.equal(await progress.reportComfyPromptProgress(db, noopLog, { promptId: 'pid-1' }), null);
  });
});

describe('comfyuiProgress WebSocket 节点级百分比', () => {
  let db;
  beforeEach(() => {
    db = createDb();
    progress.forgetComfyProgress('t1');
  });
  afterEach(() => {
    comfy.getQueue = originalGetQueue;
    progress.forgetComfyProgress('t1');
  });

  it('reportComfyPromptPercent 写入百分比与文案', () => {
    const out = progress.reportComfyPromptPercent(db, noopLog, { taskId: 't1', percent: 42, elapsedMs: 60000 });
    assert.equal(out.percent, 42);
    assert.equal(out.message, 'ComfyUI 执行中 42%（已 1分0秒）');
    const row = taskRow(db);
    assert.equal(row.progress, 42);
    assert.match(row.message, /42%/);
  });

  it('百分比单调递增（回退的消息被忽略）', () => {
    progress.reportComfyPromptPercent(db, noopLog, { taskId: 't1', percent: 60 });
    const lower = progress.reportComfyPromptPercent(db, noopLog, { taskId: 't1', percent: 40, force: true });
    assert.equal(lower, null);
    assert.equal(taskRow(db).progress, 60);
  });

  it('1.2 秒内重复写入被节流', () => {
    const first = progress.reportComfyPromptPercent(db, noopLog, { taskId: 't1', percent: 10 });
    const second = progress.reportComfyPromptPercent(db, noopLog, { taskId: 't1', percent: 20 });
    assert.ok(first);
    assert.equal(second, null);
    assert.equal(progress.promptPercentOf('t1'), 20, '百分比缓存仍然更新');
  });

  it('/queue 轮询会把 WS 百分比合并进 message 和 progress', async () => {
    comfy.getQueue = async () => ({ raw: { running: [[1, 'pid-1', {}, {}, []]], pending: [] } });
    progress.reportComfyPromptPercent(db, noopLog, { taskId: 't1', percent: 66, elapsedMs: 30000 });
    const out = await progress.reportComfyPromptProgress(db, noopLog, {
      taskId: 't1',
      promptId: 'pid-1',
      config: {},
      elapsedMs: 30000,
      force: true,
    });
    assert.equal(out.progress, 66);
    assert.match(out.message, /66%/);
  });

  it('watchPromptProgress 缺参数时 no-op', () => {
    assert.equal(progress.watchPromptProgress(db, noopLog, { config: {}, promptId: 'p' }).supported, false);
    assert.equal(progress.watchPromptProgress(db, noopLog, {}).supported, false);
  });
});
