const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const orphaned = require('../src/services/orphanedGenerations');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE image_generations (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      model      TEXT,
      status     TEXT,
      task_id    TEXT,
      error_msg  TEXT,
      created_at TEXT,
      updated_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE video_generations (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      model             TEXT,
      status            TEXT,
      task_id           TEXT,
      provider_task_id  TEXT,
      error_msg         TEXT,
      created_at        TEXT,
      updated_at        TEXT,
      deleted_at        TEXT
    );
  `);
  return db;
}

function insertImage(db, status, errorMsg = null) {
  const now = new Date().toISOString();
  const info = db
    .prepare('INSERT INTO image_generations (status, error_msg, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(status, errorMsg, now, now);
  return Number(info.lastInsertRowid);
}

function insertVideo(db, status, providerTaskId, errorMsg = null) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      'INSERT INTO video_generations (status, provider_task_id, error_msg, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(status, providerTaskId, errorMsg, now, now);
  return Number(info.lastInsertRowid);
}

function imageRow(db, id) {
  return db.prepare('SELECT status, error_msg FROM image_generations WHERE id = ?').get(id);
}

function videoRow(db, id) {
  return db.prepare('SELECT status, error_msg FROM video_generations WHERE id = ?').get(id);
}

describe('orphanedGenerations.markOrphanedGenerationsOnStartup', () => {
  let db;
  beforeEach(() => {
    db = createDb();
  });

  it('把重启后遗留的 pending/processing 图片标记为 orphaned 并写入原因', () => {
    const pending = insertImage(db, 'pending');
    const processing = insertImage(db, 'processing');

    const out = orphaned.markOrphanedGenerationsOnStartup(db, noopLog);

    assert.equal(out.images, 2);
    assert.equal(imageRow(db, pending).status, 'orphaned');
    assert.equal(imageRow(db, processing).status, 'orphaned');
    assert.equal(imageRow(db, pending).error_msg, orphaned.ORPHANED_IMAGE_MSG);
  });

  it('已完成的图片记录不受影响', () => {
    const completed = insertImage(db, 'completed');
    const failed = insertImage(db, 'failed', '上游报错');

    orphaned.markOrphanedGenerationsOnStartup(db, noopLog);

    assert.equal(imageRow(db, completed).status, 'completed');
    assert.equal(imageRow(db, failed).status, 'failed');
    assert.equal(imageRow(db, failed).error_msg, '上游报错');
  });

  it('保留已有的错误信息，不覆盖成重启提示', () => {
    const id = insertImage(db, 'processing', '已有错误信息');
    orphaned.markOrphanedGenerationsOnStartup(db, noopLog);
    assert.equal(imageRow(db, id).status, 'orphaned');
    assert.equal(imageRow(db, id).error_msg, '已有错误信息');
  });

  it('没有上游任务 ID 的视频标记为 orphaned，有上游任务 ID 的留给轮询恢复', () => {
    const noTask = insertVideo(db, 'processing', null);
    const resumable = insertVideo(db, 'processing', 'upstream-task-1');
    const pendingNoTask = insertVideo(db, 'pending', '   ');

    const out = orphaned.markOrphanedGenerationsOnStartup(db, noopLog);

    assert.equal(out.videos, 2);
    assert.equal(videoRow(db, noTask).status, 'orphaned');
    assert.equal(videoRow(db, pendingNoTask).status, 'orphaned');
    assert.equal(videoRow(db, resumable).status, 'processing');
    assert.equal(videoRow(db, resumable).error_msg, null);
  });

  it('已删除的记录不参与清理，重复调用是幂等的', () => {
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO image_generations (status, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?)'
    ).run('pending', now, now, now);
    const id = insertImage(db, 'pending');

    orphaned.markOrphanedGenerationsOnStartup(db, noopLog);
    const second = orphaned.markOrphanedGenerationsOnStartup(db, noopLog);

    assert.equal(second.images, 0);
    assert.equal(second.videos, 0);
    assert.equal(imageRow(db, id).status, 'orphaned');
  });

  it('isOrphanedStatus 只认 orphaned', () => {
    assert.equal(orphaned.isOrphanedStatus('orphaned'), true);
    assert.equal(orphaned.isOrphanedStatus('ORPHANED'), true);
    assert.equal(orphaned.isOrphanedStatus('failed'), false);
    assert.equal(orphaned.isOrphanedStatus(null), false);
  });
});
