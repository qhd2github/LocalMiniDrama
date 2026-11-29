'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const look = require('../src/services/characterLookService');

function createDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE character_looks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,
    episode_id INTEGER,
    name TEXT NOT NULL DEFAULT '',
    costume_text TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    deleted_at TEXT
  )`);
  db.exec(`CREATE TABLE characters (
    id INTEGER PRIMARY KEY,
    name TEXT,
    image_url TEXT,
    local_path TEXT,
    stages TEXT,
    deleted_at TEXT
  )`);
  db.exec(`CREATE TABLE storyboards (id INTEGER PRIMARY KEY, episode_id INTEGER, deleted_at TEXT)`);
  db.prepare("INSERT INTO characters (id, name, image_url, local_path) VALUES (7, '林薇', 'char/main.png', NULL)").run();
  return db;
}

test('创建 / 列出 / 更新 / 删除造型', () => {
  const db = createDb();
  const created = look.create(db, 7, { name: '第1集-白裙', costume_text: '白色连衣裙', is_default: true });
  assert.equal(created.ok, true);
  assert.equal(created.look.is_default, true);
  assert.equal(look.listByCharacter(db, 7).length, 1);

  const upd = look.update(db, created.look.id, { costume_text: '白色长裙 + 珍珠项链' });
  assert.equal(upd.ok, true);
  assert.match(upd.look.costume_text, /珍珠项链/);

  const del = look.remove(db, created.look.id);
  assert.equal(del.ok, true);
  assert.equal(look.listByCharacter(db, 7).length, 0);
});

test('本集造型优先于全剧默认造型', () => {
  const db = createDb();
  look.create(db, 7, { name: '全剧默认', costume_text: '默认西装', is_default: true, episode_id: null });
  look.create(db, 7, { name: '第2集', costume_text: '第2集红裙', episode_id: 2 });

  const ep2 = look.resolveForCharacterEpisode(db, 7, 2);
  assert.equal(ep2.costume_text, '第2集红裙');

  const ep5 = look.resolveForCharacterEpisode(db, 7, 5); // 本集没有 → 回退全剧默认
  assert.equal(ep5.costume_text, '默认西装');

  const noEpisode = look.resolveForCharacterEpisode(db, 7, null);
  assert.equal(noEpisode.costume_text, '默认西装');
});

test('参考图优先级：造型图 > 角色主图 > null', () => {
  const db = createDb();
  // 造型有图
  look.create(db, 7, { name: '有图造型', costume_text: '黑西装', is_default: true, image_url: 'look/a.png' });
  let r = look.resolveImageForCharacterEpisode(db, 7, 1);
  assert.equal(r.source, 'look');
  assert.equal(r.image, '/static/look/a.png');   // 相对路径会被归一化成可直接访问的 /static/…
  assert.equal(r.costume_text, '黑西装');

  // 造型无图 → 回退角色主图（仍带上服装文本）
  db.prepare('UPDATE character_looks SET image_url = NULL').run();
  r = look.resolveImageForCharacterEpisode(db, 7, 1);
  assert.equal(r.source, 'character');
  assert.equal(r.image, 'char/main.png');
  assert.equal(r.costume_text, '黑西装');

  // 无造型 + 无主图 → null
  db.prepare('UPDATE characters SET image_url = NULL, local_path = NULL').run();
  db.prepare('UPDATE character_looks SET deleted_at = ?').run('2026-01-01');
  r = look.resolveImageForCharacterEpisode(db, 7, 1);
  assert.equal(r.image, null);
  assert.equal(r.source, null);
});

test('同一 (角色, 集) 只保留一个默认造型', () => {
  const db = createDb();
  const a = look.create(db, 7, { name: 'A', costume_text: 'A', is_default: true, episode_id: 3 });
  const b = look.create(db, 7, { name: 'B', costume_text: 'B', is_default: true, episode_id: 3 });
  const items = look.listByCharacter(db, 7).filter((x) => x.id === a.look.id || x.id === b.look.id);
  assert.equal(items.filter((x) => x.is_default).length, 1);
  assert.equal(items.find((x) => x.is_default).id, b.look.id);
});

test('旧 stages JSON 自动迁移成造型', () => {
  const db = createDb();
  db.prepare('UPDATE characters SET stages = ? WHERE id = 7').run(
    JSON.stringify([
      { episode_range: [1, 5], appearance: '白衣少年' },
      { episode_range: [6, 10], appearance: '黑衣武者' },
    ])
  );
  const n = look.ensureLooksFromStages(db, db.prepare('SELECT id, stages FROM characters WHERE id = 7').get());
  assert.equal(n, 2);
  const items = look.listByCharacter(db, 7);
  assert.equal(items.length, 2);
  assert.match(items[0].name, /第1-5集/);
  assert.equal(items[0].is_default, true);
  assert.equal(items[1].is_default, false);
  // 已有造型时不再重复迁移
  assert.equal(look.ensureLooksFromStages(db, db.prepare('SELECT id, stages FROM characters WHERE id = 7').get()), 0);
});

test('规范化剧集 id（空串 / null / 非法 → 全剧默认）', () => {
  const db = createDb();
  for (const v of ['', null, undefined, 'null', 0, -3, 'abc']) {
    const out = look.create(db, 7, { name: String(v), costume_text: 'x', episode_id: v });
    assert.equal(out.look.episode_id, null, `episode_id=${String(v)}`);
  }
});

test('造型图路径归一化（相对存储路径 → /static/…）', () => {
  assert.equal(look.normalizeImagePath('projects/a/b.png'), '/static/projects/a/b.png');
  assert.equal(look.normalizeImagePath('/static/projects/a.png'), '/static/projects/a.png');
  assert.equal(look.normalizeImagePath('https://cdn.x/y.png'), 'https://cdn.x/y.png');
  assert.equal(look.normalizeImagePath(''), null);
  assert.equal(look.normalizeImagePath(null), null);
});
