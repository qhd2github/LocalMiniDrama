const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const routes = require('../src/routes/comfyui');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };

const GRAPH = {
  3: { class_type: 'KSampler', inputs: { seed: 0, steps: 20, cfg: 7, denoise: 1, model: ['4', 0] } },
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: 'positive' } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: 'negative' } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  9: { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
};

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
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      name             TEXT NOT NULL,
      kind             TEXT NOT NULL DEFAULT 'image',
      workflow_json    TEXT NOT NULL,
      bindings         TEXT NOT NULL DEFAULT '{}',
      defaults         TEXT NOT NULL DEFAULT '{}',
      instance_ids     TEXT,
      output_nodes     TEXT,
      requires         TEXT,
      notes            TEXT,
      health_status    TEXT,
      health_json      TEXT,
      health_checked_at TEXT,
      created_at       TEXT NOT NULL DEFAULT '',
      updated_at       TEXT NOT NULL DEFAULT '',
      deleted_at       TEXT
    );
    CREATE UNIQUE INDEX idx_comfy_workflows_name ON comfy_workflows(name) WHERE deleted_at IS NULL;
  `);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO ai_service_configs
       (service_type, provider, api_protocol, name, base_url, model, default_model, is_default, is_active, created_at, updated_at)
     VALUES ('image', 'comfyui', 'comfyui', '共享 ComfyUI', 'http://127.0.0.1:8188', '[]', NULL, 1, 1, ?, ?)`
  ).run(now, now);
  return db;
}

function makeRes() {
  return {
    statusCode: null,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.payload = body;
      return this;
    },
  };
}

function configModels(db) {
  const row = db.prepare("SELECT model FROM ai_service_configs WHERE service_type = 'image'").get();
  return JSON.parse(row.model || '[]');
}

describe('ComfyUI 工作流 CRUD 自动同步 AI 配置模型列表（P0）', () => {
  let db;
  let api;
  beforeEach(() => {
    db = createDb();
    api = routes(db, noopLog);
  });

  it('创建带 bindings 的工作流后，名称自动出现在 image 配置的模型列表里', () => {
    const res = makeRes();
    api.createWorkflow(
      {
        body: {
          name: 'juggernaut-xl-t2i',
          kind: 'image',
          workflow: GRAPH,
          bindings: {
            positive: { node: '6', input: 'text' },
            negative: { node: '7', input: 'text' },
            width: { node: '5', input: 'width' },
            height: { node: '5', input: 'height' },
            seed: { node: '3', input: 'seed' },
          },
        },
      },
      res
    );
    assert.equal(res.statusCode, 201, JSON.stringify(res.payload));
    assert.deepEqual(configModels(db), ['juggernaut-xl-t2i']);
    assert.equal(res.payload?.data?.model_sync?.added, 1);
  });

  it('同名工作流重复创建时只保留一份（同步幂等）', () => {
    const body = { name: 'wf-a', kind: 'image', workflow: GRAPH };
    api.createWorkflow({ body }, makeRes());
    api.createWorkflow({ body }, makeRes());
    assert.deepEqual(configModels(db), ['wf-a']);
  });

  it('删除工作流时把名称从模型列表移除', () => {
    const created = makeRes();
    api.createWorkflow({ body: { name: 'wf-del', kind: 'image', workflow: GRAPH } }, created);
    assert.deepEqual(configModels(db), ['wf-del']);
    const id = created.payload?.data?.id;

    const res = makeRes();
    api.deleteWorkflow({ params: { id: String(id) } }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(configModels(db), []);
    assert.equal(res.payload?.data?.model_sync?.removed, 1);
  });

  it('改名后旧名移除、新名补进列表', () => {
    const created = makeRes();
    api.createWorkflow({ body: { name: 'old-name', kind: 'image', workflow: GRAPH } }, created);
    const id = created.payload?.data?.id;

    const res = makeRes();
    api.updateWorkflow({ params: { id: String(id) }, body: { name: 'new-name' } }, res);

    assert.deepEqual(configModels(db), ['new-name']);
  });

  it('syncModels 接口可手动补同步', () => {
    const res = makeRes();
    api.syncModels({ body: {} }, res);
    assert.equal(res.payload?.data?.added, 0);
    assert.deepEqual(configModels(db), []);
  });
});
