const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const svc = require('../src/services/episodeStoryboardService');

const noopLog = { info() {}, warn() {}, error() {} };

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE dramas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT, style TEXT, metadata TEXT, deleted_at TEXT
    );
    CREATE TABLE episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      drama_id INTEGER, title TEXT, script_content TEXT, description TEXT, deleted_at TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE storyboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      episode_id INTEGER, scene_id INTEGER, storyboard_number INTEGER,
      title TEXT, description TEXT, location TEXT, time TEXT, duration INTEGER,
      dialogue TEXT, narration TEXT, action TEXT, result TEXT, atmosphere TEXT,
      emotion TEXT, emotion_intensity INTEGER, layout_description TEXT,
      image_prompt TEXT, video_prompt TEXT, characters TEXT,
      shot_type TEXT, angle TEXT, angle_h TEXT, angle_v TEXT, angle_s TEXT,
      movement TEXT, lighting_style TEXT, depth_of_field TEXT,
      segment_index INTEGER, segment_title TEXT, creation_mode TEXT,
      universal_segment_text TEXT, link_tail_prev INTEGER DEFAULT 1, status TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      drama_id INTEGER, name TEXT, role TEXT, description TEXT, personality TEXT,
      appearance TEXT, image_url TEXT, local_path TEXT, sort_order INTEGER,
      created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE storyboard_characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storyboard_id INTEGER, character_id INTEGER
    );
    CREATE TABLE storyboard_props (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storyboard_id INTEGER, prop_id INTEGER
    );
  `);
  const now = new Date().toISOString();
  db.prepare('INSERT INTO dramas (id, title, style) VALUES (1, ?, ?)').run('测试剧', '写实');
  db.prepare('INSERT INTO episodes (id, drama_id, title, script_content, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)')
    .run('第一集', '场1 【夜】·破庙\n人物：沈砚\n△ 沈砚攥紧信纸。\n沈砚：别出声。\n钩子类型：身份', now, now);
  return db;
}

describe('storyboard cinematic fields', () => {
  it('persists layout_description, emotion and emotion_intensity through save/read', () => {
    const db = createTestDb();
    const layout = '沈砚位于画面左中，手中信纸为正常尺寸，中景，三分法构图；若缓推，尾帧人物占比自然增加。';
    svc.saveStoryboards(
      db,
      noopLog,
      1,
      [{
        shot_number: 1,
        title: '攥信',
        location: '破庙正殿',
        action: '沈砚攥紧信纸，指节发白。',
        result: '信纸皱起，烛光在他眼底发颤。',
        atmosphere: '残烛暖黄，门外雨声压低，空气潮湿。',
        emotion: '压抑的愤怒与恐惧',
        emotion_intensity: 2,
        layout_description: layout,
      }],
      { style: { default_style: '写实', default_video_ratio: '16:9' } },
      '写实',
      null
    );

    const row = db.prepare(
      'SELECT layout_description, emotion, emotion_intensity, link_tail_prev FROM storyboards WHERE episode_id = 1 AND deleted_at IS NULL'
    ).get();
    assert.equal(row.layout_description, layout);
    assert.equal(row.emotion, '压抑的愤怒与恐惧');
    assert.equal(row.emotion_intensity, 2);
    assert.equal(Number(row.link_tail_prev), 1, '新建分镜默认开启参考上一分镜画面');

    const list = svc.getStoryboardsForEpisode(db, 1);
    assert.equal(list.length, 1);
    assert.equal(list[0].layout_description, layout);
    assert.equal(list[0].emotion, '压抑的愤怒与恐惧');
    assert.equal(list[0].emotion_intensity, 2);
  });

  it('extracts the cinematic fields from the AI shot object', () => {
    const derived = svc.deriveStoryboardFieldsFromAi({
      title: '攥信',
      action: '沈砚攥紧信纸。',
      layout_description: '左中站位，中景，三分法。',
      emotion: '压抑',
      emotion_intensity: 2,
    }, '写实', '16:9');
    assert.equal(derived.layoutDescription, '左中站位，中景，三分法。');
    assert.equal(derived.emotion, '压抑');
    assert.equal(derived.emotionIntensity, 2);
  });

  it('strips the hook metadata line before sending the script to the storyboard model', () => {
    const cleaned = svc.stripStoryboardMeta('场1 【夜】·破庙\n人物：沈砚\n△ 沈砚攥紧信纸。\n沈砚：别出声。\n钩子类型：身份');
    assert.doesNotMatch(cleaned, /钩子类型/);
    assert.match(cleaned, /沈砚：别出声。/);
  });
});
