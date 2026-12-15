const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const framePromptService = require('../src/services/framePromptService');
const imageService = require('../src/services/imageService');

const SCENE_PROMPT =
  '写实风格，16:9，南顿县衙后院的秋日午后场景，纯粹的背景，无人物。古老的庭院中有一棵大槐树，金黄的落叶铺满青砖地面，树下有木制廊柱和石阶，廊下挂着油灯，阳光斜照。';

describe('场景卡注入分镜提示词', () => {
  it('清掉「无人物/纯背景/画幅」这类与分镜冲突的措辞', () => {
    const card = framePromptService.sanitizeSceneCard(SCENE_PROMPT);
    assert.ok(!card.includes('无人物'), card);
    assert.ok(!card.includes('纯粹的背景'), card);
    assert.ok(!card.includes('16:9'), card);
    assert.match(card, /南顿县衙后院/);
    assert.match(card, /大槐树/);
    assert.equal(card.startsWith('，'), false);
  });

  it('空场景描述返回空串', () => {
    assert.equal(framePromptService.sanitizeSceneCard(null), '');
    assert.equal(framePromptService.sanitizeSceneCard('   '), '');
  });

  it('中文提示词里注入「场景视觉锚点」+ 场景卡原文', () => {
    const cfg = { app: { language: 'zh' } };
    const sb = { description: '陈平推开院门', angle_s: 'medium', shot_type: 'single' };
    const scene = { id: 5, location: '南顿县衙后院', time: '建平二年秋日午后', prompt: SCENE_PROMPT };
    const text = framePromptService.buildStoryboardContext(cfg, sb, scene, []);
    assert.match(text, /【场景视觉锚点/);
    assert.match(text, /大槐树/);
    assert.ok(!text.includes('无人物'), text);
  });

  it('英文提示词里注入 SCENE VISUAL ANCHOR', () => {
    const cfg = { app: { language: 'en' } };
    const sb = { description: 'Chen Ping pushes the gate open' };
    const scene = { id: 5, location: 'Courtyard', time: 'Autumn afternoon', prompt: SCENE_PROMPT };
    const text = framePromptService.buildStoryboardContext(cfg, sb, scene, []);
    assert.match(text, /SCENE VISUAL ANCHOR/);
  });

  it('场景没有描述时不多塞一段空锚点', () => {
    const cfg = { app: { language: 'zh' } };
    const text = framePromptService.buildStoryboardContext(cfg, {}, { location: '后院', time: '夜里' }, []);
    assert.ok(!text.includes('场景视觉锚点'), text);
  });
});

function createBoardDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE storyboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      episode_id INTEGER, scene_id INTEGER, storyboard_number INTEGER,
      angle_s TEXT, shot_type TEXT,
      last_frame_image_url TEXT, last_frame_local_path TEXT,
      deleted_at TEXT
    );
    CREATE TABLE image_generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storyboard_id INTEGER, frame_type TEXT, status TEXT,
      image_url TEXT, local_path TEXT
    );
  `);
  return db;
}

const addBoard = (db, row) =>
  db
    .prepare(
      `INSERT INTO storyboards (episode_id, scene_id, storyboard_number, angle_s, shot_type, last_frame_image_url, last_frame_local_path)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(row.episode_id ?? 1, row.scene_id ?? 1, row.n ?? 1, row.angle_s ?? 'front', row.shot_type ?? 'single', row.last_url ?? null, row.last_local ?? null)
    .lastInsertRowid;

describe('跨镜构图锁（上一镜尾帧 → 本镜首帧）', () => {
  it('同场景同机位：取上一镜尾帧', () => {
    const db = createBoardDb();
    addBoard(db, { n: 1, last_local: 'storyboards/sb1_last.png' });
    const cur = addBoard(db, { n: 2 });
    const lock = imageService.findPreviousShotLayoutLock(db, cur);
    assert.ok(lock);
    assert.equal(lock.ref, 'storyboards/sb1_last.png');
    assert.match(lock.label, /跨镜构图锁/);
  });

  it('机位不同（正反打）不锁', () => {
    const db = createBoardDb();
    addBoard(db, { n: 1, angle_s: 'front', last_local: 'storyboards/sb1_last.png' });
    const cur = addBoard(db, { n: 2, angle_s: 'back' });
    assert.equal(imageService.findPreviousShotLayoutLock(db, cur), null);
  });

  it('场景不同不锁', () => {
    const db = createBoardDb();
    addBoard(db, { n: 1, scene_id: 1, last_local: 'storyboards/sb1_last.png' });
    const cur = addBoard(db, { n: 2, scene_id: 2 });
    assert.equal(imageService.findPreviousShotLayoutLock(db, cur), null);
  });

  it('storyboards 上没有尾帧时回退到 image_generations 的 last', () => {
    const db = createBoardDb();
    const prev = addBoard(db, { n: 1 });
    db.prepare(
      "INSERT INTO image_generations (storyboard_id, frame_type, status, local_path) VALUES (?, 'last', 'completed', 'storyboards/sb1_gen_last.png')"
    ).run(prev);
    const cur = addBoard(db, { n: 2 });
    const lock = imageService.findPreviousShotLayoutLock(db, cur);
    assert.ok(lock);
    assert.equal(lock.ref, 'storyboards/sb1_gen_last.png');
  });

  it('没有上一镜时返回 null', () => {
    const db = createBoardDb();
    const cur = addBoard(db, { n: 1 });
    assert.equal(imageService.findPreviousShotLayoutLock(db, cur), null);
  });
});
