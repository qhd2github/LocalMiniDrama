const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const configSync = require('../src/services/comfyuiConfigSync');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE ai_service_configs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      service_type   TEXT NOT NULL,
      provider       TEXT DEFAULT '',
      api_protocol   TEXT,
      name           TEXT DEFAULT '',
      base_url       TEXT DEFAULT '',
      api_key        TEXT,
      model          TEXT,
      default_model  TEXT,
      endpoint       TEXT,
      query_endpoint TEXT,
      priority       INTEGER DEFAULT 0,
      is_default     INTEGER DEFAULT 0,
      is_active      INTEGER DEFAULT 1,
      settings       TEXT,
      created_at     TEXT,
      updated_at     TEXT,
      deleted_at     TEXT
    );
    CREATE TABLE comfy_workflows (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      kind       TEXT NOT NULL DEFAULT 'image',
      deleted_at TEXT
    );
  `);
  return db;
}

function insertConfig(db, over) {
  const now = new Date().toISOString();
  const row = {
    service_type: 'image',
    provider: 'comfyui',
    api_protocol: 'comfyui',
    name: 'ComfyUI',
    base_url: 'http://127.0.0.1:8188',
    model: JSON.stringify([]),
    default_model: null,
    is_default: 1,
    is_active: 1,
    created_at: now,
    updated_at: now,
    ...over,
  };
  const info = db
    .prepare(
      `INSERT INTO ai_service_configs
         (service_type, provider, api_protocol, name, base_url, model, default_model, is_default, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.service_type,
      row.provider,
      row.api_protocol,
      row.name,
      row.base_url,
      row.model,
      row.default_model,
      row.is_default,
      row.is_active,
      row.created_at,
      row.updated_at
    );
  return Number(info.lastInsertRowid);
}

function insertWorkflow(db, name, kind = 'image') {
  db.prepare('INSERT INTO comfy_workflows (name, kind) VALUES (?, ?)').run(name, kind);
}

function modelsOf(db, id) {
  const row = db.prepare('SELECT model, default_model FROM ai_service_configs WHERE id = ?').get(id);
  return { models: JSON.parse(row.model || '[]'), defaultModel: row.default_model };
}

describe('comfyuiConfigSync.syncWorkflowModelsToConfigs', () => {
  let db;
  beforeEach(() => {
    db = createDb();
  });

  it('把已注册工作流追加到对应 ComfyUI 配置，保留原顺序与默认模型', () => {
    const id = insertConfig(db, {
      model: JSON.stringify(['legacy-model']),
      default_model: 'legacy-model',
    });
    insertWorkflow(db, 'juggernaut-xl-t2i');
    insertWorkflow(db, 'flux2-klein-ref');

    const report = configSync.syncWorkflowModelsToConfigs(db, noopLog, { kinds: ['image'] });

    assert.equal(report.added, 2);
    const { models, defaultModel } = modelsOf(db, id);
    assert.deepEqual(models, ['legacy-model', 'juggernaut-xl-t2i', 'flux2-klein-ref']);
    assert.equal(defaultModel, 'legacy-model', '默认模型不应被同步改动');
  });

  it('重复同步是幂等的（不产生重复项）', () => {
    const id = insertConfig(db, { model: JSON.stringify([]) });
    insertWorkflow(db, 'a1');
    configSync.syncWorkflowModelsToConfigs(db, noopLog, { kinds: ['image'] });
    const second = configSync.syncWorkflowModelsToConfigs(db, noopLog, { kinds: ['image'] });
    assert.equal(second.added, 0);
    assert.deepEqual(modelsOf(db, id).models, ['a1']);
  });

  it('video 工作流不会写进 image 配置，kind 与 service_type 严格对应', () => {
    const imageId = insertConfig(db, { service_type: 'image', model: JSON.stringify([]) });
    const videoId = insertConfig(db, { service_type: 'video', name: 'ComfyUI 视频', model: JSON.stringify([]) });
    insertWorkflow(db, 'G05-图生视频', 'video');

    const report = configSync.syncWorkflowModelsToConfigs(db, noopLog, { kinds: ['image', 'video'] });

    assert.equal(report.added, 1);
    assert.deepEqual(modelsOf(db, imageId).models, []);
    assert.deepEqual(modelsOf(db, videoId).models, ['G05-图生视频']);
  });

  it('同步到 storyboard_image 配置，但跳过非 ComfyUI 配置与停用配置', () => {
    const sbId = insertConfig(db, { service_type: 'storyboard_image', model: JSON.stringify([]) });
    const openaiId = insertConfig(db, {
      service_type: 'image',
      provider: 'openai',
      api_protocol: 'openai',
      name: 'OpenAI',
      model: JSON.stringify(['dall-e-3']),
    });
    const inactiveId = insertConfig(db, { name: '停用', is_active: 0, model: JSON.stringify([]) });
    insertWorkflow(db, 'flux2-klein-ref-169');

    configSync.syncWorkflowModelsToConfigs(db, noopLog, { kinds: ['image'] });

    assert.deepEqual(modelsOf(db, sbId).models, ['flux2-klein-ref-169']);
    assert.deepEqual(modelsOf(db, openaiId).models, ['dall-e-3']);
    assert.deepEqual(modelsOf(db, inactiveId).models, []);
  });

  it('没有工作流时不做任何写入', () => {
    const id = insertConfig(db, { model: JSON.stringify(['keep-me']) });
    const report = configSync.syncWorkflowModelsToConfigs(db, noopLog, { kinds: ['image'] });
    assert.equal(report.added, 0);
    assert.deepEqual(modelsOf(db, id).models, ['keep-me']);
  });
});

describe('comfyuiConfigSync.removeWorkflowModelFromConfigs', () => {
  let db;
  beforeEach(() => {
    db = createDb();
  });

  it('删除工作流时把名称从所有 ComfyUI 配置里移除', () => {
    const imageId = insertConfig(db, { model: JSON.stringify(['keep', 'gone']), default_model: 'keep' });
    const videoId = insertConfig(db, {
      service_type: 'video',
      name: '视频',
      model: JSON.stringify(['gone', 'keep-v']),
    });
    insertWorkflow(db, 'gone');

    const report = configSync.removeWorkflowModelFromConfigs(db, noopLog, 'gone');

    assert.equal(report.removed, 2);
    assert.deepEqual(modelsOf(db, imageId).models, ['keep']);
    assert.deepEqual(modelsOf(db, videoId).models, ['keep-v']);
  });

  it('名称不存在时不写入', () => {
    const id = insertConfig(db, { model: JSON.stringify(['a']) });
    const report = configSync.removeWorkflowModelFromConfigs(db, noopLog, 'nope');
    assert.equal(report.removed, 0);
    assert.deepEqual(modelsOf(db, id).models, ['a']);
  });
});
