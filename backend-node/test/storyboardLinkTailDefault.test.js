const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const svc = require('../src/services/storyboardService');

const log = { info() {}, warn() {}, error() {} };

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE storyboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      episode_id INTEGER,
      scene_id INTEGER,
      storyboard_number INTEGER,
      title TEXT,
      description TEXT,
      location TEXT,
      time TEXT,
      duration INTEGER,
      dialogue TEXT,
      narration TEXT,
      action TEXT,
      result TEXT,
      atmosphere TEXT,
      image_prompt TEXT,
      polished_prompt TEXT,
      video_prompt TEXT,
      universal_segment_text TEXT,
      segment_index INTEGER,
      segment_title TEXT,
      episode_scene_id INTEGER,
      shot_group_index INTEGER,
      shot_group_title TEXT,
      link_tail_prev INTEGER DEFAULT 0,
      status TEXT,
      created_at TEXT,
      updated_at TEXT,
      deleted_at TEXT
    );
  `);
  return db;
}

test('手动新建分镜默认参考上一分镜画面，显式传 0 时保持关闭', () => {
  const db = createDb();
  const a = svc.createStoryboard(db, log, { episode_id: 1, storyboard_number: 1, title: '默认开启' });
  const rowA = db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(a.id);
  assert.equal(Number(rowA.link_tail_prev), 1);

  const b = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 2,
    title: '显式关闭',
    link_tail_prev: 0,
  });
  const rowB = db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(b.id);
  assert.equal(Number(rowB.link_tail_prev), 0);
  db.close();
});

test('在分镜前插入新分镜默认参考上一分镜画面', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, { episode_id: 1, storyboard_number: 1, title: '第一镜', link_tail_prev: 0 });
  svc.insertBeforeStoryboard(db, log, first.id);
  const inserted = db.prepare('SELECT link_tail_prev FROM storyboards WHERE id <> ? ORDER BY storyboard_number ASC').get(first.id);
  assert.ok(inserted);
  assert.equal(Number(inserted.link_tail_prev), 1);
  db.close();
});

test('场次第一镜默认关闭参考上一分镜画面，后续镜头仍默认开启', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 1,
    title: '场次首镜',
    episode_scene_id: 7,
  });
  const second = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 2,
    title: '场次第二镜',
    episode_scene_id: 7,
  });
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(first.id).link_tail_prev), 0);
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(second.id).link_tail_prev), 1);
  db.close();
});

test('场次首镜显式传 1 时尊重调用方，不被默认值覆盖', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 1,
    title: '显式开启的首镜',
    episode_scene_id: 7,
    link_tail_prev: 1,
  });
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(first.id).link_tail_prev), 1);
  db.close();
});

test('在分镜前插入时，只有新镜头成为场次首镜才默认关闭', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 1,
    title: '首镜',
    episode_scene_id: 7,
  });
  const beforeFirst = svc.insertBeforeStoryboard(db, log, first.id);
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(beforeFirst.id).link_tail_prev), 0);

  const second = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 3,
    title: '第二镜',
    episode_scene_id: 7,
  });
  const beforeSecond = svc.insertBeforeStoryboard(db, log, second.id);
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(beforeSecond.id).link_tail_prev), 1);
  db.close();
});

test('删除场次首镜后，新的场次首镜默认关闭', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 1,
    title: '首镜',
    episode_scene_id: 7,
  });
  const second = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 2,
    title: '第二镜',
    episode_scene_id: 7,
  });
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(second.id).link_tail_prev), 1);
  svc.deleteStoryboard(db, log, first.id);
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(second.id).link_tail_prev), 0);
  db.close();
});

test('把镜头挂到场次后，若成为场次首镜则默认关闭参考开关', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 1,
    title: '待归场次的首镜',
  });
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(first.id).link_tail_prev), 1);
  svc.updateStoryboard(db, log, first.id, { episode_scene_id: 7 });
  assert.equal(Number(db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = ?').get(first.id).link_tail_prev), 0);
  db.close();
});

test('新建和插入分镜时会保留场次/镜组归属', () => {
  const db = createDb();
  const first = svc.createStoryboard(db, log, {
    episode_id: 1,
    storyboard_number: 1,
    title: '组内镜头',
    episode_scene_id: 7,
    shot_group_index: 2,
    shot_group_title: '断架扣钟',
  });
  assert.equal(first.episode_scene_id, 7);
  assert.equal(first.shot_group_index, 2);
  assert.equal(first.shot_group_title, '断架扣钟');

  const inserted = svc.insertBeforeStoryboard(db, log, first.id);
  const row = db.prepare(
    'SELECT episode_scene_id, shot_group_index, shot_group_title FROM storyboards WHERE id = ?'
  ).get(inserted.id);
  assert.equal(row.episode_scene_id, 7);
  assert.equal(row.shot_group_index, 2);
  assert.equal(row.shot_group_title, '断架扣钟');
  db.close();
});
