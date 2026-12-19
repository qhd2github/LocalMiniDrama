const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const service = require('../src/services/productionService');
const taskService = require('../src/services/taskService');
const { createAssetsStep } = require('../src/services/production/steps/assets');
const { validateExtractedAssets } = require('../src/services/production/assetValidation');

const noopLog = { info() {}, warn() {}, error() {} };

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
  for (const file of ['01_init.sql', '03_add_props_episode_id.sql', '30_productions.sql', '31_production_output_hash.sql']) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
  }
  return db;
}

async function waitFor(getter, timeoutMs = 1500) {
  const startedAt = Date.now();
  while (true) {
    const value = getter();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function completedTask(db, type, resourceId, result) {
  const task = taskService.createTask(db, noopLog, type, String(resourceId));
  taskService.updateTaskResult(db, task.id, result);
  return task.id;
}

describe('asset validation', () => {
  it('reports missing speakers and scene location overlap without failing extraction', () => {
    const result = validateExtractedAssets(sampleScript(), {
      characters: [{ name: '沈砚' }, { name: '赵屠' }],
      scenes: [{ location: '破庙', time: '夜' }, { location: '破庙地窖', time: '夜' }],
      props: [],
    });
    const codes = result.warnings.map((item) => item.code);
    assert.ok(codes.includes('ASSET_MISSING_CHARACTER'));
    assert.deepEqual(result.missing_characters, ['伙计']);
    assert.ok(codes.includes('ASSET_SCENE_LOCATION_OVERLAP'));
    assert.equal(codes.includes('ASSET_MISSING_SCENE'), false);
  });

  it('reports a scene heading that has no matching extracted scene', () => {
    const result = validateExtractedAssets(sampleScript(), {
      characters: [{ name: '沈砚' }, { name: '赵屠' }, { name: '伙计' }],
      scenes: [{ location: '破庙', time: '夜' }],
      props: [],
    });
    assert.ok(result.warnings.some((item) => item.code === 'ASSET_MISSING_SCENE' && item.locations.includes('破庙地窖')));
  });

  it('reports exact duplicate scene assets separately from prefix-overlap hints', () => {
    const result = validateExtractedAssets([
      '场1 【夜】·破庙',
      '场2 【夜】·破庙',
      '△ 沈砚推门。',
    ].join('\n'), {
      characters: [{ id: 1, name: '沈砚' }],
      scenes: [
        { id: 10, location: '破庙', time: '夜' },
        { id: 11, location: '破庙', time: '夜' },
      ],
      props: [],
    });
    const warning = result.warnings.find((item) => item.code === 'ASSET_DUPLICATE_SCENE');
    assert.ok(warning);
    assert.deepEqual(warning.scene_ids, [10, 11]);
    assert.equal(result.duplicate_scenes.length, 1);
  });
});

describe('assets production step', () => {
  it('extracts characters, scenes and props with the current script, then waits for asset review', async () => {
    const db = createTestDb();
    const calls = [];
    const scriptText = sampleScript();

    const scriptStep = {
      key: 'script',
      label: '假剧本步骤',
      gate: 'auto',
      async run(ctx) {
        const now = new Date().toISOString();
        ctx.db.prepare(
          `INSERT INTO episodes (drama_id, episode_number, title, script_content, status, created_at, updated_at)
           VALUES (?, 1, '第一集', ?, 'draft', ?, ?)`
        ).run(ctx.production.drama_id, scriptText, now, now);
        return { episode_count: 1 };
      },
    };

    const fakeExtractCharacters = (dbForStep, cfg, log, req) => {
      calls.push({ kind: 'characters', outline: req.outline, episodeId: req.episode_id });
      const now = new Date().toISOString();
      const ids = [];
      for (const [name, role] of [['沈砚', 'main'], ['赵屠', 'supporting']]) {
        const info = dbForStep.prepare(
          'INSERT INTO characters (drama_id, name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
        ).run(req.drama_id, name, role, now, now);
        dbForStep.prepare(
          'INSERT OR IGNORE INTO episode_characters (episode_id, character_id) VALUES (?, ?)'
        ).run(req.episode_id, info.lastInsertRowid);
        ids.push(info.lastInsertRowid);
      }
      return completedTask(dbForStep, 'character_generation', req.drama_id, {
        characters: ids.map((id) => ({ id })),
        count: ids.length,
      });
    };

    const fakeExtractScenes = (dbForStep, cfg, log, episodeId) => {
      calls.push({ kind: 'scenes', episodeId });
      const now = new Date().toISOString();
      const dramaId = dbForStep.prepare('SELECT drama_id FROM episodes WHERE id = ?').get(episodeId).drama_id;
      for (const [location, time] of [['破庙', '夜'], ['破庙地窖', '夜']]) {
        dbForStep.prepare(
          `INSERT INTO scenes (drama_id, episode_id, location, time, prompt, storyboard_count, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', 0, 'pending', ?, ?)`
        ).run(dramaId, episodeId, location, time, now, now);
      }
      return completedTask(dbForStep, 'background_extraction', episodeId, { count: 2 });
    };

    const fakeExtractProps = (dbForStep, log, episodeId) => {
      calls.push({ kind: 'props', episodeId });
      const now = new Date().toISOString();
      const dramaId = dbForStep.prepare('SELECT drama_id FROM episodes WHERE id = ?').get(episodeId).drama_id;
      for (const [name, type] of [['朱砂密信', '关键证物'], ['铁烛台', '武器']]) {
        dbForStep.prepare(
          `INSERT INTO props (drama_id, episode_id, name, type, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', ?, ?)`
        ).run(dramaId, episodeId, name, type, now, now);
      }
      return completedTask(dbForStep, 'prop_extraction', episodeId, { count: 2 });
    };

    const assetsStep = createAssetsStep({
      extractCharacters: fakeExtractCharacters,
      extractScenes: fakeExtractScenes,
      extractProps: fakeExtractProps,
      loadConfig: () => ({ app: { language: 'zh' }, style: {} }),
    });
    const registry = [scriptStep, assetsStep];

    const created = service.createProduction(
      db,
      noopLog,
      { title: '资产步骤测试', premise: '一个测试梗概' },
      { registry }
    );

    const waiting = await waitFor(() => {
      const current = service.getProduction(db, created.id, registry);
      return current.status === 'waiting_approval' ? current : null;
    });
    const scriptView = waiting.steps.find((step) => step.step_key === 'script');
    const assetView = waiting.steps.find((step) => step.step_key === 'assets');
    assert.equal(scriptView.status, 'succeeded');
    assert.equal(assetView.status, 'succeeded');
    assert.equal(assetView.approval, 'pending');
    assert.equal(assetView.approval_required, true);
    assert.equal(assetView.awaiting_approval, true);
    assert.equal(typeof assetView.output_hash, 'string');
    assert.equal(assetView.artifact.counts.characters, 2);
    assert.equal(assetView.artifact.counts.scenes, 2);
    assert.equal(assetView.artifact.counts.props, 2);
    assert.ok(assetView.artifact.warnings.some((item) => item.code === 'ASSET_MISSING_CHARACTER'));
    assert.ok(assetView.artifact.warnings.some((item) => item.code === 'ASSET_SCENE_LOCATION_OVERLAP'));

    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map((call) => call.kind), ['characters', 'scenes', 'props']);
    assert.equal(calls[0].outline, scriptText);

    // 输入指纹应跟随剧本变化
    const episodeId = calls[0].episodeId;
    const assetsCtx = {
      db,
      production: { id: created.id, drama_id: waiting.drama_id },
      config: waiting.config,
      step: { id: 1 },
    };
    const inputHashBefore = assetsStep.getInputHash(assetsCtx);
    db.prepare('UPDATE episodes SET script_content = ? WHERE id = ?').run(scriptText + '\n新增一行', episodeId);
    const inputHashAfter = assetsStep.getInputHash(assetsCtx);
    assert.notEqual(inputHashBefore, inputHashAfter);

    // 资产审批后手工改设定也必须能被漂移检测发现
    const outputHashBefore = assetsStep.getOutputHash(assetsCtx);
    assert.equal(outputHashBefore, assetView.output_hash);
    const character = db.prepare(
      'SELECT id FROM characters WHERE drama_id = ? ORDER BY id ASC LIMIT 1'
    ).get(created.drama_id);
    db.prepare('UPDATE characters SET appearance = ? WHERE id = ?').run('被手工修改的造型', character.id);
    const outputHashAfter = assetsStep.getOutputHash(assetsCtx);
    assert.notEqual(outputHashAfter, outputHashBefore);
    const refreshed = assetsStep.buildArtifact(assetsCtx);
    assert.ok(refreshed.characters.some((item) => item.appearance === '被手工修改的造型'));
  });
});
