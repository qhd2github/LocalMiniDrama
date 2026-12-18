const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  validateStoryboards,
  parseDialogueEntries,
  fingerprintStoryboards,
} = require('../src/services/production/storyboardValidation');

function createTestDb() {
  const db = new Database(':memory:');
  for (const file of [
    '01_init.sql',
    '14_storyboard_segments_and_model_map.sql',
    '15_storyboard_angle_structured.sql',
    '18_storyboard_narration.sql',
    '19_storyboard_universal_mode.sql',
  ]) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
  }
  // 真实库由 migrate.js 的 ensureColumns 补上这一列；测试库这里补最小必需列。
  db.exec(`
    ALTER TABLE storyboards ADD COLUMN result TEXT;
    ALTER TABLE storyboards ADD COLUMN layout_description TEXT;
    ALTER TABLE storyboards ADD COLUMN emotion TEXT;
    ALTER TABLE storyboards ADD COLUMN emotion_intensity INTEGER;
  `);
  return db;
}

const assets = {
  characters: [
    { id: 1, name: '沈砚' },
    { id: 2, name: '赵屠' },
  ],
  scenes: [{ id: 10, location: '破庙正殿', time: '夜' }],
  props: [{ id: 100, name: '朱砂密信' }],
};

function shot(number, overrides = {}) {
  return {
    id: number,
    storyboard_number: number,
    duration: 5,
    action: '沈砚推门。',
    dialogue: '',
    narration: '',
    image_prompt: '图片提示词',
    video_prompt: '视频提示词',
    characters: [{ id: 1, name: '沈砚' }],
    scene_id: 10,
    prop_ids: [],
    location: '破庙正殿',
    creation_mode: 'classic',
    ...overrides,
  };
}

describe('storyboard validation', () => {
  it('accepts a clean set of shots with existing asset references', () => {
    const result = validateStoryboards([
      shot(1),
      shot(2, {
        action: '',
        dialogue: '沈砚：快走。',
        characters: [{ id: 1 }, { id: 2, name: '赵屠' }],
      }),
    ], assets);

    assert.deepEqual(result.warnings, []);
    assert.equal(result.count, 2);
    assert.equal(result.total_duration_sec, 10);
    assert.equal(result.duration_deviation_sec, null);
  });

  it('parses speaker labels with parenthetical mood and multi-line dialogue', () => {
    const entries = parseDialogueEntries('柳氏（声音发颤）："你……要杀我？"\n沈砚：放了她。');
    assert.equal(entries.length, 2);
    assert.equal(entries[0].speaker, '柳氏');
    assert.match(entries[0].text, /你……要杀我/);
    assert.equal(entries[1].speaker, '沈砚');
    assert.equal(entries[1].text, '放了她。');
  });

  it('reports structural, duration, prompt and asset-reference warnings', () => {
    const result = validateStoryboards([
      shot(1, {
        duration: 20,
        dialogue: `老和尚：${'啊'.repeat(40)}`,
        characters: [{ id: 99, name: '无名' }, { id: 2, name: '赵屠' }],
        scene_id: 999,
        prop_ids: [999],
        image_prompt: '',
        video_prompt: '',
      }),
      shot(3, {
        duration: 4,
        dialogue: `沈砚：${'长'.repeat(30)}`,
        characters: [{ id: 2, name: '赵屠' }],
        scene_id: null,
        location: '破庙正殿',
      }),
      shot(4, {
        action: '',
        dialogue: '',
        narration: '',
        characters: [],
        scene_id: 10,
        creation_mode: 'universal',
        universal_segment_text: '',
      }),
    ], assets, { targetDurationSec: 90 });

    const codes = new Set(result.warnings.map((item) => item.code));
    for (const code of [
      'STORYBOARD_DURATION_OUT_OF_RANGE',
      'STORYBOARD_IMAGE_PROMPT_MISSING',
      'STORYBOARD_VIDEO_PROMPT_MISSING',
      'STORYBOARD_CHARACTER_REF_INVALID',
      'STORYBOARD_DIALOGUE_SPEAKER_NOT_EXTRACTED',
      'STORYBOARD_PROP_REF_INVALID',
      'STORYBOARD_SCENE_REF_INVALID',
      'STORYBOARD_NUMBER_GAP',
      'STORYBOARD_SPEAKER_NOT_IN_SHOT',
      'STORYBOARD_DIALOGUE_TOO_LONG',
      'STORYBOARD_SCENE_NOT_LINKED',
      'STORYBOARD_CONTENT_EMPTY',
      'STORYBOARD_UNIVERSAL_TEXT_MISSING',
      'STORYBOARD_TOTAL_DURATION_DEVIATION',
    ]) {
      assert.ok(codes.has(code), `缺少告警 ${code}`);
    }
    assert.equal(result.total_duration_sec, 29);
    assert.equal(result.duration_deviation_sec, -61);
  });

  it('reports duplicate or missing shot numbers and empty storyboard sets', () => {
    const duplicate = validateStoryboards([shot(1), shot(1)], assets);
    assert.ok(duplicate.warnings.some((item) => item.code === 'STORYBOARD_NUMBER_DUPLICATE'));
    const empty = validateStoryboards([], assets);
    assert.ok(empty.warnings.some((item) => item.code === 'STORYBOARD_EMPTY'));
  });

  it('warns when script dialogue is missing or the shot count leaves the soft target', () => {
    const result = validateStoryboards([
      shot(1, { dialogue: '沈砚：快走。' }),
      shot(2),
    ], assets, {
      targetShotCount: 1,
      scriptDialogueLines: [
        { scene_number: 1, speaker: '沈砚', text: '快走。' },
        { scene_number: 1, speaker: '赵屠', text: '你敢烧？' },
      ],
    });

    assert.ok(result.warnings.some((item) => item.code === 'STORYBOARD_COUNT_DEVIATION'));
    const missing = result.warnings.find((item) => item.code === 'STORYBOARD_SCRIPT_DIALOGUE_MISSING');
    assert.ok(missing);
    assert.deepEqual(missing.missing_dialogue.map((item) => item.text), ['你敢烧？']);
    assert.deepEqual(result.dialogue_coverage, {
      total: 2,
      matched: 1,
      missing_dialogue: [{ scene_number: 1, speaker: '赵屠', text: '你敢烧？' }],
    });
  });

  it('keeps the target shot count soft within ±20%', () => {
    const rows = Array.from({ length: 20 }, (_, index) => shot(index + 1));
    const result = validateStoryboards(rows, assets, { targetShotCount: 18 });
    assert.equal(result.warnings.some((item) => item.code === 'STORYBOARD_COUNT_DEVIATION'), false);
  });

  it('uses the same ±10% total-duration tolerance as the generation prompt', () => {
    const rows = Array.from({ length: 5 }, (_, index) => shot(index + 1, { duration: 15 }));
    const result = validateStoryboards(rows, assets, { targetDurationSec: 90 });
    assert.equal(result.total_duration_sec, 75);
    assert.ok(result.warnings.some((item) => item.code === 'STORYBOARD_TOTAL_DURATION_DEVIATION'));
  });

  it('distinguishes an unlinked scene from a scene that was never extracted', () => {
    const notLinked = validateStoryboards([shot(1, { scene_id: null, location: '破庙正殿' })], assets);
    assert.ok(notLinked.warnings.some((item) => item.code === 'STORYBOARD_SCENE_NOT_LINKED'));

    const notExtracted = validateStoryboards([shot(1, { scene_id: null, location: '河岸渡口' })], assets);
    assert.ok(notExtracted.warnings.some((item) => item.code === 'STORYBOARD_SCENE_NOT_EXTRACTED'));

    const missing = validateStoryboards([shot(1, { scene_id: null, location: '' })], assets);
    assert.ok(missing.warnings.some((item) => item.code === 'STORYBOARD_SCENE_MISSING'));
  });

  it('fingerprints storyboard content and references without media/status fields', () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`
    ).run(42, 1, '第一集', '场1 【夜】破庙正殿', now, now);
    const episodeId = db.prepare('SELECT id FROM episodes WHERE drama_id = 42').get().id;
    const info = db.prepare(
      `INSERT INTO storyboards
         (episode_id, scene_id, storyboard_number, title, location, time, duration, dialogue,
          narration, action, result, atmosphere, image_prompt, video_prompt, characters,
          segment_index, creation_mode, universal_segment_text, status, created_at, updated_at)
       VALUES (?, 10, 1, '推门', '破庙正殿', '夜', 5, '沈砚：快走。', NULL, '沈砚推门。',
               NULL, NULL, '图片提示词', '视频提示词', '[1]', 0, 'classic', NULL, 'pending', ?, ?)`
    ).run(episodeId, now, now);

    const first = fingerprintStoryboards(db, episodeId);
    assert.equal(typeof first, 'string');
    assert.equal(first.length, 64);

    db.prepare('UPDATE storyboards SET dialogue = ? WHERE id = ?').run('沈砚：别出声。', info.lastInsertRowid);
    const second = fingerprintStoryboards(db, episodeId);
    assert.notEqual(first, second);

    db.prepare('INSERT INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)').run(info.lastInsertRowid, 100);
    const withProp = fingerprintStoryboards(db, episodeId);
    assert.notEqual(second, withProp);

    db.prepare('UPDATE storyboards SET status = ?, video_url = ? WHERE id = ?')
      .run('completed', 'http://example.test/video.mp4', info.lastInsertRowid);
    assert.equal(fingerprintStoryboards(db, episodeId), withProp);

    db.prepare('UPDATE storyboards SET deleted_at = ? WHERE id = ?').run(now, info.lastInsertRowid);
    assert.equal(fingerprintStoryboards(db, episodeId), null);
  });
});
