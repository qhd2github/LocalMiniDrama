const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { listStoryboardScenes } = require('../src/services/episodeStoryboardService');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE scenes (
    id INTEGER PRIMARY KEY, drama_id INTEGER, episode_id INTEGER,
    location TEXT, time TEXT, deleted_at TEXT
  )`);
  const ins = db.prepare('INSERT INTO scenes (id, drama_id, episode_id, location, time, deleted_at) VALUES (?, ?, ?, ?, ?, ?)');
  ins.run(35, 3, 6, '新野·阴家后院枣树下', '清晨', null);
  ins.run(36, 3, 7, '阴家·柴房', '入夜', null);
  ins.run(42, 3, 5, '阴家柴房', '夜', null);
  ins.run(43, 3, 5, '旧柴房', '夜', '2026-12-15T09:00:00.000Z');
  ins.run(44, 3, null, '庭院共享场景', '夜', null);
  return db;
}

describe('storyboard scene scope', () => {
  it('only offers current-episode scenes plus shared scenes', () => {
    const db = makeDb();
    const rows = listStoryboardScenes(db, 3, 5);
    assert.deepEqual(rows.map((r) => r.id), [42, 44]);
    assert.ok(rows.every((r) => r.id !== 36 && r.id !== 35 && r.id !== 43));
    db.close();
  });

  it('falls back to shared scenes when the current episode has none', () => {
    const db = makeDb();
    const rows = listStoryboardScenes(db, 3, 999);
    assert.deepEqual(rows.map((r) => r.id), [44]);
    db.close();
  });
});
