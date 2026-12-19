const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { analyzeScript, fingerprintScript, parseSceneHeading } = require('../src/services/production/scriptAnalysis');

function sampleScript() {
  return [
    '场1 【夜】·破庙',
    '人物：沈砚、赵屠',
    '△ 赵屠一脚踹开庙门。',
    '赵屠：这庙我占了，滚。',
    '伙计：饼也归我们。',
    '',
    '场2 【夜】·破庙地窖',
    '人物：沈砚',
    '△ 沈砚点亮残烛。',
    '沈砚：谁在下面？',
    '钩子类型：身份',
  ].join('\n');
}

function createTestDb() {
  const db = new Database(':memory:');
  for (const file of ['01_init.sql', '30_productions.sql', '31_production_output_hash.sql']) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
  }
  return db;
}

describe('script analysis', () => {
  it('extracts scenes, speakers, cast names, hook type and duration estimation', () => {
    const analysis = analyzeScript(sampleScript());

    assert.equal(analysis.stats.scenes, 2);
    assert.equal(analysis.scenes[0].location, '破庙');
    assert.equal(analysis.scenes[0].time, '夜');
    assert.ok(analysis.scenes[0].cast.includes('沈砚'));
    assert.ok(analysis.scenes[0].cast.includes('赵屠'));
    assert.ok(analysis.scenes[0].speakers.includes('伙计'));
    assert.equal(analysis.hook_type, '身份');
    assert.ok(analysis.required_character_names.includes('伙计'));
    assert.deepEqual(analysis.dialogue_lines.map((item) => item.text), [
      '这庙我占了，滚。',
      '饼也归我们。',
      '谁在下面？',
    ]);
    assert.equal(analysis.stats.dialogue_chars, '这庙我占了，滚。饼也归我们。谁在下面？'.length);
    assert.ok(analysis.stats.action_chars > 0);
    assert.ok(analysis.stats.estimated_duration_sec > 0);
  });

  it('warns when a speaking character is missing from the scene cast line and when the script is too short', () => {
    const analysis = analyzeScript(sampleScript());
    const codes = analysis.warnings.map((item) => item.code);
    assert.ok(codes.includes('SCRIPT_CAST_MISSING_SPEAKER'));
    assert.ok(codes.includes('SCRIPT_DURATION_OUT_OF_RANGE'));
    assert.equal(analysis.warnings.find((item) => item.code === 'SCRIPT_CAST_MISSING_SPEAKER').scene_number, 1);
    assert.deepEqual(
      analysis.warnings.find((item) => item.code === 'SCRIPT_CAST_MISSING_SPEAKER').speakers,
      ['伙计']
    );
  });

  it('parses Chinese and English scene headings', () => {
    assert.deepEqual(
      { ...parseSceneHeading('场2 【夜】·破庙地窖'), rest: undefined },
      { number: 2, rest: undefined, time: '夜', location: '破庙地窖' }
    );
    assert.deepEqual(
      { ...parseSceneHeading('Scene 3 Night · Temple Cellar'), rest: undefined },
      { number: 3, rest: undefined, time: 'Night', location: 'Temple Cellar' }
    );
  });

  it('splits space-separated cast names from the expansion prompt', () => {
    const analysis = analyzeScript([
      '场1 【夜】·破庙正殿',
      '人物：沈砚 赵屠',
      '赵屠：滚出去。',
      '沈砚：躲雨。',
    ].join('\n'));
    assert.deepEqual(analysis.scenes[0].cast, ['沈砚', '赵屠']);
    assert.ok(analysis.required_character_names.includes('赵屠'));
    assert.ok(analysis.required_character_names.includes('沈砚'));
  });

  it('fingerprints episode scripts and changes when the script changes', () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`
    ).run(9, 1, '第一集', sampleScript(), now, now);

    const first = fingerprintScript(db, 9);
    assert.equal(typeof first, 'string');
    assert.equal(first.length, 64);

    db.prepare("UPDATE episodes SET script_content = ? WHERE drama_id = 9").run(sampleScript() + '\n新增一行');
    const second = fingerprintScript(db, 9);
    assert.notEqual(first, second);
    assert.equal(fingerprintScript(db, 999), null);
  });
});
