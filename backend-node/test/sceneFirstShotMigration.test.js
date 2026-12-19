const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

test('迁移 34：每个场次第一镜关闭参考上一分镜画面，其余镜头不变', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE episode_scenes (
      id INTEGER PRIMARY KEY,
      deleted_at TEXT
    );
    CREATE TABLE storyboards (
      id INTEGER PRIMARY KEY,
      episode_id INTEGER,
      episode_scene_id INTEGER,
      storyboard_number INTEGER,
      link_tail_prev INTEGER,
      deleted_at TEXT
    );
    INSERT INTO episode_scenes (id, deleted_at) VALUES (7, NULL), (8, NULL);
    INSERT INTO storyboards (id, episode_id, episode_scene_id, storyboard_number, link_tail_prev, deleted_at)
    VALUES
      (1, 1, 7, 1, 1, NULL),
      (2, 1, 7, 2, 1, NULL),
      (3, 1, 8, 1, 1, NULL),
      (4, 1, 8, 2, 1, NULL),
      (5, 1, NULL, 1, 1, NULL);
  `);
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '34_scene_first_shot_link_default.sql'),
    'utf8'
  );
  db.exec(sql);
  const rows = db.prepare('SELECT id, link_tail_prev FROM storyboards ORDER BY id').all();
  assert.deepEqual(rows.map((r) => Number(r.link_tail_prev)), [0, 1, 0, 1, 1]);

  // 用户手动把场次首镜重新打开后，重启/重跑迁移不能再把它关掉（有一次性标记）。
  db.prepare('UPDATE storyboards SET link_tail_prev = 1 WHERE id = 1').run();
  db.exec(sql);
  const afterRestart = db.prepare('SELECT link_tail_prev FROM storyboards WHERE id = 1').get();
  assert.equal(Number(afterRestart.link_tail_prev), 1);
  db.close();
});
