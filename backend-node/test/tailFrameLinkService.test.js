const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const tailFrameLink = require('../src/services/tailFrameLinkService');

const log = { info() {}, warn() {}, error() {} };

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE storyboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      episode_id INTEGER,
      storyboard_number INTEGER,
      video_url TEXT,
      local_path TEXT,
      image_url TEXT,
      first_frame_image_id INTEGER,
      updated_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE video_generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storyboard_id INTEGER,
      local_path TEXT,
      video_url TEXT,
      status TEXT,
      deleted_at TEXT,
      created_at TEXT
    );
    CREATE TABLE image_generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      drama_id INTEGER,
      episode_id INTEGER,
      storyboard_id INTEGER,
      prompt TEXT,
      provider TEXT,
      model TEXT,
      frame_type TEXT,
      status TEXT,
      image_url TEXT,
      local_path TEXT,
      width INTEGER,
      height INTEGER,
      created_at TEXT,
      updated_at TEXT,
      completed_at TEXT
    );
  `);
  db.prepare(
    `INSERT INTO storyboards (id, episode_id, storyboard_number, video_url, local_path, image_url, first_frame_image_id)
     VALUES (1, 5, 1, NULL, NULL, 'media/current-main.png', NULL)`
  ).run();
  db.prepare(
    `INSERT INTO storyboards (id, episode_id, storyboard_number, video_url, local_path, image_url, first_frame_image_id)
     VALUES (2, 5, 2, NULL, NULL, 'media/next-main.png', NULL)`
  ).run();
  return db;
}

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
  return res;
}

test('没有成片时使用上一镜分镜图作为布局参考，不覆盖下一镜主图', async () => {
  const db = createDb();
  const handler = tailFrameLink(db, {}, log).linkTailFrame;
  const res = makeRes();
  await handler({
    params: { id: '1' },
    body: {
      drama_id: 7,
      fallback_image_url: 'http://127.0.0.1:3013/static/media/current-main.png',
      fallback_local_path: 'media/current-main.png',
    },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.source, 'storyboard');
  assert.equal(res.body.message, '已使用上一镜分镜图作为布局参考');

  const next = db.prepare('SELECT * FROM storyboards WHERE id = 2').get();
  assert.equal(Number(next.first_frame_image_id), Number(res.body.new_first_frame_image_id));
  assert.equal(next.image_url, 'media/next-main.png', '不能把参考图写成本镜主图');
  assert.equal(next.local_path, null);

  const ref = db.prepare('SELECT * FROM image_generations WHERE id = ?').get(Number(res.body.new_first_frame_image_id));
  assert.equal(ref.storyboard_id, 2);
  assert.equal(ref.frame_type, 'prev_layout_ref');
  assert.equal(ref.provider, 'tail-frame');
  assert.equal(ref.model, 'storyboard-fallback');
  assert.match(ref.prompt, /上一镜布局参考/);
  assert.match(ref.prompt, /分镜图/);
  assert.equal(ref.image_url, 'http://127.0.0.1:3013/static/media/current-main.png');
  assert.equal(ref.local_path, 'media/current-main.png');
  db.close();
});

test('没有成片也没有上一镜分镜图时返回明确错误，不写布局参考', async () => {
  const db = createDb();
  const handler = tailFrameLink(db, {}, log).linkTailFrame;
  const res = makeRes();
  await handler({ params: { id: '1' }, body: { drama_id: 7 } }, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /没有可用的本地视频/);
  const next = db.prepare('SELECT first_frame_image_id FROM storyboards WHERE id = 2').get();
  assert.equal(next.first_frame_image_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM image_generations').get().n, 0);
  db.close();
});
