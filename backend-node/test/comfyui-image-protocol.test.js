const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const imageClient = require('../src/services/imageClient');

const log = { info() {}, warn() {}, error() {} };

const WORKFLOW = {
  3: { class_type: 'KSampler', inputs: { seed: 0, steps: 20, cfg: 7, denoise: 1 } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  9: { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
};

const BINDINGS = {
  positive: { node: '6', input: 'text' },
  negative: { node: '7', input: 'text' },
  width: { node: '5', input: 'width' },
  height: { node: '5', input: 'height' },
  seed: { node: '3', input: 'seed' },
};

function createDb({ workflowName = 'sdxl-basic' } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE ai_service_configs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      service_type   TEXT NOT NULL,
      provider       TEXT DEFAULT '',
      api_protocol   TEXT DEFAULT '',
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
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      kind          TEXT NOT NULL DEFAULT 'image',
      workflow_json TEXT NOT NULL,
      bindings      TEXT NOT NULL DEFAULT '{}',
      defaults      TEXT NOT NULL DEFAULT '{}',
      instance_ids  TEXT,
      output_nodes  TEXT,
      requires      TEXT,
      notes         TEXT,
      created_at    TEXT NOT NULL DEFAULT '',
      updated_at    TEXT NOT NULL DEFAULT '',
      deleted_at    TEXT
    );
  `);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO ai_service_configs
       (service_type, provider, api_protocol, name, base_url, api_key, model, is_default, is_active, settings, created_at, updated_at)
     VALUES ('image', 'comfyui', 'comfyui', '本地 ComfyUI', 'http://comfy.test:8188', '', ?, 1, 1, '{}', ?, ?)`
  ).run(JSON.stringify([workflowName]), now, now);
  db.prepare(
    `INSERT INTO comfy_workflows (name, kind, workflow_json, bindings, defaults, output_nodes, created_at, updated_at)
     VALUES (?, 'image', ?, ?, '{}', '["9"]', ?, ?)`
  ).run(workflowName, JSON.stringify(WORKFLOW), JSON.stringify(BINDINGS), now, now);
  return db;
}

function makeFetch({ history = 'completed' } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ url: String(url), method: (init.method || 'GET').toUpperCase(), body: init.body });
    if (u.pathname === '/prompt') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ prompt_id: 'p-1', number: 1 }),
      };
    }
    if (u.pathname === '/history/p-1') {
      const body =
        history === 'completed'
          ? {
              'p-1': {
                status: { completed: true, status_str: 'success', messages: [] },
                outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
              },
            }
          : {
              'p-1': {
                status: {
                  completed: false,
                  messages: [['execution_error', { node_type: 'KSampler', exception_message: 'CUDA out of memory' }]],
                },
              },
            };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }
    throw new Error('unexpected request: ' + u.pathname);
  };
  impl.calls = calls;
  return impl;
}

function submittedPrompt(fetchImpl) {
  const call = fetchImpl.calls.find((c) => c.method === 'POST' && c.url.endsWith('/prompt'));
  assert.ok(call, '应提交过 /prompt');
  return JSON.parse(call.body).prompt;
}

describe('imageClient comfyui protocol', () => {
  it('infers comfyui protocol from provider', () => {
    assert.equal(imageClient.inferProtocol('comfyui', 'sdxl-basic'), 'comfyui');
    assert.equal(imageClient.inferProtocol('comfy', 'sdxl-basic'), 'comfyui');
    assert.equal(imageClient.inferProtocol('openai', 'dall-e-3'), 'openai');
  });

  it('generates an image through a registered workflow and returns a re-hosted /view url', async () => {
    const db = createDb();
    const fetchImpl = makeFetch();
    const out = await imageClient.callImageApi(db, log, {
      prompt: 'a cat on a roof',
      model: 'sdxl-basic',
      size: '1024x768',
      preferred_provider: 'comfyui',
      imageServiceType: 'image',
      image_gen_id: 7,
      fetchImpl,
      comfy_poll_interval_ms: 1,
    });

    assert.equal(out.error, undefined);
    assert.equal(out.image_url, 'http://comfy.test:8188/view?filename=out.png&subfolder=&type=output');
    assert.equal(out.engine.key, 'comfyui');
    assert.equal(out.engine.config_id, 1);
    assert.equal(out.engine.prompt_id, 'p-1');

    const prompt = submittedPrompt(fetchImpl);
    assert.equal(prompt['6'].inputs.text, 'a cat on a roof');
    assert.equal(prompt['5'].inputs.width, 1024);
    assert.equal(prompt['5'].inputs.height, 768);
    assert.equal(prompt['5'].inputs.batch_size, 1);
    assert.equal(typeof prompt['3'].inputs.seed, 'number');
    assert.deepEqual(prompt['9'].inputs.images, ['8', 0], '未绑定的节点保持原值');
  });

  it('caps the injected size with settings.max_side while keeping the aspect ratio', async () => {
    const db = createDb();
    db.prepare("UPDATE ai_service_configs SET settings = ?").run(JSON.stringify({ max_side: 1280 }));
    const fetchImpl = makeFetch();
    await imageClient.callImageApi(db, log, {
      prompt: 'x',
      model: 'sdxl-basic',
      size: '2560x1440',
      preferred_provider: 'comfyui',
      imageServiceType: 'image',
      image_gen_id: 11,
      fetchImpl,
      comfy_poll_interval_ms: 1,
    });
    const prompt = submittedPrompt(fetchImpl);
    assert.equal(prompt['5'].inputs.width, 1280);
    assert.equal(prompt['5'].inputs.height, 720);
  });

  it('returns a readable error when the workflow is not registered', async () => {
    const db = createDb({ workflowName: 'registered-other' });
    // 配置里声明了该模型名，但 comfy_workflows 中没有对应工作流
    db.prepare('UPDATE ai_service_configs SET model = ?').run(JSON.stringify(['missing-workflow']));
    const out = await imageClient.callImageApi(db, log, {
      prompt: 'x',
      model: 'missing-workflow',
      preferred_provider: 'comfyui',
      imageServiceType: 'image',
      fetchImpl: makeFetch(),
    });
    assert.match(out.error, /未注册/);
  });

  it('surfaces ComfyUI execution errors as generation errors', async () => {
    const db = createDb();
    const out = await imageClient.callImageApi(db, log, {
      prompt: 'x',
      model: 'sdxl-basic',
      preferred_provider: 'comfyui',
      imageServiceType: 'image',
      image_gen_id: 8,
      fetchImpl: makeFetch({ history: 'error' }),
      comfy_poll_interval_ms: 1,
    });
    assert.match(out.error, /CUDA out of memory/);
  });

  it('honours api_protocol=comfyui even when provider is a custom name', async () => {
    const db = createDb();
    db.prepare("UPDATE ai_service_configs SET provider = 'my-local-box'").run();
    const out = await imageClient.callImageApi(db, log, {
      prompt: 'x',
      model: 'sdxl-basic',
      imageServiceType: 'image',
      image_gen_id: 9,
      fetchImpl: makeFetch(),
      comfy_poll_interval_ms: 1,
    });
    assert.equal(out.error, undefined);
    assert.equal(out.engine.key, 'comfyui');
  });
});
