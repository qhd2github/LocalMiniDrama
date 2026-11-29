const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const comfy = require('../src/services/comfyuiClient');
const upscale = require('../src/services/comfyuiUpscaleService');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };

const UPSCALE_GRAPH = {
  15: { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
  100: { class_type: 'SaveImage', inputs: { images: ['15', 0] } },
};

const UPSCALE_BINDINGS = { reference_images: [{ node: '15', input: 'image' }] };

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
  `);
  return db;
}

function insertConfig(db, over = {}) {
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
      now,
      now
    );
  return Number(info.lastInsertRowid);
}

function insertWorkflow(db, over = {}) {
  const now = new Date().toISOString();
  const row = {
    name: 'M02-放大-SeedVR2',
    kind: 'upscale',
    workflow_json: JSON.stringify(UPSCALE_GRAPH),
    bindings: JSON.stringify(UPSCALE_BINDINGS),
    defaults: '{}',
    output_nodes: JSON.stringify(['100']),
    health_status: 'ok',
    health_json: null,
    ...over,
  };
  const info = db
    .prepare(
      `INSERT INTO comfy_workflows
         (name, kind, workflow_json, bindings, defaults, output_nodes, health_status, health_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.name,
      row.kind,
      row.workflow_json,
      row.bindings,
      row.defaults,
      row.output_nodes,
      row.health_status,
      row.health_json,
      now,
      now
    );
  return Number(info.lastInsertRowid);
}

describe('comfyuiUpscaleService.hasImageBinding', () => {
  it('识别 reference_images / image / 空绑定', () => {
    assert.equal(upscale.hasImageBinding({ bindings: JSON.stringify(UPSCALE_BINDINGS) }), true);
    assert.equal(upscale.hasImageBinding({ bindings: JSON.stringify({ image: { node: '1', input: 'image' } }) }), true);
    assert.equal(upscale.hasImageBinding({ bindings: JSON.stringify({ positive: { node: '1', input: 'text' } }) }), false);
    assert.equal(upscale.hasImageBinding({ bindings: '{}' }), false);
    assert.equal(upscale.hasImageBinding({ bindings: 'not json' }), false);
    assert.equal(upscale.hasImageBinding(null), false);
  });
});

describe('comfyuiUpscaleService.resolveUpscaleWorkflow', () => {
  let db;
  beforeEach(() => {
    db = createDb();
  });

  it('没有 upscale 工作流时返回 no_workflow', () => {
    const out = upscale.resolveUpscaleWorkflow(db);
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'no_workflow');
  });

  it('显式指定未注册的工作流时返回 unknown_workflow', () => {
    insertWorkflow(db, { name: 'M02-放大' });
    const out = upscale.resolveUpscaleWorkflow(db, '不存在的工作流');
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'unknown_workflow');
  });

  it('显式指定缺节点/模型的工作流时拒绝', () => {
    insertWorkflow(db, { name: 'M01-放大-SUPIR', health_status: 'invalid' });
    const out = upscale.resolveUpscaleWorkflow(db, 'M01-放大-SUPIR');
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'unhealthy_workflow');
    assert.match(out.error, /不可用/);
  });

  it('自动选择时跳过缺模型的，并优先「纯放大」而不是「洗图/转真人」', () => {
    insertWorkflow(db, { name: 'A08-洗图-Qwen二次元转真人高清放大', health_status: 'ok' });
    insertWorkflow(db, { name: 'B17-一键图片转360全景图', health_status: 'ok' });
    insertWorkflow(db, { name: 'M01-放大-SUPIR高清放大', health_status: 'missing' });
    insertWorkflow(db, { name: 'M02-放大-SeedVR2-TTP高清放大', health_status: 'ok' });
    const out = upscale.resolveUpscaleWorkflow(db);
    assert.equal(out.ok, true);
    assert.equal(out.row.name, 'M02-放大-SeedVR2-TTP高清放大');
  });

  it('全部不可用时返回 no_usable_workflow', () => {
    insertWorkflow(db, { name: 'M01-放大', health_status: 'invalid' });
    insertWorkflow(db, { name: 'M03-放大', health_status: 'missing' });
    const out = upscale.resolveUpscaleWorkflow(db);
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'no_usable_workflow');
  });

  it('只有「洗图」类时仍会选它（总比没有好）', () => {
    insertWorkflow(db, { name: 'A08-洗图-Qwen二次元转真人高清放大', health_status: 'ok' });
    const out = upscale.resolveUpscaleWorkflow(db);
    assert.equal(out.ok, true);
    assert.equal(out.row.name, 'A08-洗图-Qwen二次元转真人高清放大');
  });
});

describe('comfyuiUpscaleService.resolveUpscaleConfig', () => {
  let db;
  beforeEach(() => {
    db = createDb();
  });

  it('优先 service_type=upscale 的 ComfyUI 配置', () => {
    insertConfig(db, { service_type: 'image', name: '图片配置', is_default: 1 });
    const upId = insertConfig(db, { service_type: 'upscale', name: '超分配置', is_default: 0 });
    const cfg = upscale.resolveUpscaleConfig(db, {});
    assert.equal(cfg.id, upId);
  });

  it('用工作流体检时记录的 config_id 匹配实例', () => {
    insertConfig(db, { name: 'A', is_default: 1, base_url: 'http://a' });
    const second = insertConfig(db, { name: 'B', is_default: 0, base_url: 'http://b' });
    const cfg = upscale.resolveUpscaleConfig(db, {
      workflowRow: { health_json: JSON.stringify({ config_id: second }) },
    });
    assert.equal(cfg.id, second);
  });

  it('忽略非 ComfyUI 与停用配置', () => {
    insertConfig(db, { provider: 'openai', api_protocol: 'openai', name: 'OpenAI' });
    insertConfig(db, { name: '停用', is_active: 0 });
    insertConfig(db, { name: '可用', is_default: 1 });
    const cfg = upscale.resolveUpscaleConfig(db, {});
    assert.equal(cfg.name, '可用');
  });

  it('没有 ComfyUI 配置时返回 null', () => {
    insertConfig(db, { provider: 'openai', api_protocol: 'openai' });
    assert.equal(upscale.resolveUpscaleConfig(db, {}), null);
  });
});

describe('comfyuiUpscaleService.upscaleFileWithComfyUI', () => {
  let db;
  let tmpDir;
  let srcFile;
  const original = {};
  const stubs = {};

  beforeEach(() => {
    db = createDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmd-upscale-'));
    srcFile = path.join(tmpDir, 'src.png');
    fs.writeFileSync(srcFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    insertConfig(db, { name: '实例', is_default: 1 });
    insertWorkflow(db, {});

    for (const fn of ['uploadImage', 'submitPrompt', 'waitForPrompt', 'collectOutputFiles', 'downloadOutput', 'viewUrl']) {
      original[fn] = comfy[fn];
    }
    stubs.uploadImage = async () => ({ name: 'uploaded.png', subfolder: '', type: 'input' });
    stubs.submitPrompt = async () => ({ prompt_id: 'pid-1' });
    stubs.waitForPrompt = async () => ({ outputs: { 100: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } });
    stubs.collectOutputFiles = () => [{ filename: 'out.png', subfolder: '', type: 'output', node_id: '100', output_key: 'images' }];
    stubs.downloadOutput = async () => ({ buffer: Buffer.from('HD'), contentType: 'image/png', filename: 'out.png', url: 'x' });
    stubs.viewUrl = () => 'http://instance/view?filename=out.png';
    Object.assign(comfy, stubs);
  });

  afterEach(() => {
    Object.assign(comfy, original);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  it('上传源图 → 注入 LoadImage → 提交 → 下载产物', async () => {
    let submittedPrompt = null;
    comfy.submitPrompt = async (config, prompt) => {
      submittedPrompt = prompt;
      return { prompt_id: 'pid-1' };
    };

    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: srcFile, model: 'M02-放大-SeedVR2' });

    assert.equal(out.ok, true, out.error);
    assert.equal(out.buffer.toString(), 'HD');
    assert.equal(out.workflow, 'M02-放大-SeedVR2');
    assert.equal(out.promptId, 'pid-1');
    assert.equal(out.config.name, '实例');
    assert.equal(submittedPrompt['15'].inputs.image, 'uploaded.png');
  });

  it('源图不存在时返回 missing_source', async () => {
    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: path.join(tmpDir, 'nope.png') });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'missing_source');
  });

  it('工作流没有图片绑定时拒绝并说明原因', async () => {
    db.prepare("UPDATE comfy_workflows SET bindings = '{}'").run();
    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: srcFile, model: 'M02-放大-SeedVR2' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'no_image_binding');
    assert.match(out.error, /image \/ reference_images/);
  });

  it('上传失败时返回 upload_failed', async () => {
    comfy.uploadImage = async () => {
      throw new Error('连接被拒绝');
    };
    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: srcFile, model: 'M02-放大-SeedVR2' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'upload_failed');
    assert.match(out.error, /连接被拒绝/);
  });

  it('没有可用配置时返回 no_config', async () => {
    db.prepare('DELETE FROM ai_service_configs').run();
    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: srcFile, model: 'M02-放大-SeedVR2' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'no_config');
  });

  it('工作流没有产物时返回 no_output', async () => {
    comfy.collectOutputFiles = () => [];
    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: srcFile, model: 'M02-放大-SeedVR2' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'no_output');
  });

  it('ComfyUI 执行报错时透传错误信息', async () => {
    comfy.waitForPrompt = async () => {
      const err = new Error('CUDA out of memory');
      err.kind = 'execution_error';
      throw err;
    };
    const out = await upscale.upscaleFileWithComfyUI(db, noopLog, { absPath: srcFile, model: 'M02-放大-SeedVR2' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'execution_error');
    assert.match(out.error, /CUDA out of memory/);
  });
});

describe('comfyuiUpscaleService.capUpscaleBuffer', () => {
  const sharp = require('sharp');

  async function makePng(width, height) {
    return sharp({ create: { width, height, channels: 3, background: { r: 10, g: 20, b: 30 } } })
      .png()
      .toBuffer();
  }

  it('超过长边上限时等比缩小', async () => {
    const src = await makePng(600, 300);
    const out = await upscale.capUpscaleBuffer(src, '.png', 200);
    assert.equal(out.capped, true);
    assert.equal(out.width, 200);
    assert.equal(out.height, 100);
    const meta = await sharp(out.buffer).metadata();
    assert.equal(meta.width, 200);
    assert.equal(meta.height, 100);
  });

  it('未超过上限时原样返回', async () => {
    const src = await makePng(120, 80);
    const out = await upscale.capUpscaleBuffer(src, '.png', 200);
    assert.equal(out.capped, false);
    assert.equal(out.buffer, src);
    assert.equal(out.width, 120);
    assert.equal(out.height, 80);
  });

  it('maxSide<=0 时不钳制', async () => {
    const src = await makePng(600, 300);
    const out = await upscale.capUpscaleBuffer(src, '.png', 0);
    assert.equal(out.capped, false);
    assert.equal(out.buffer, src);
  });

  it('非法 buffer 不抛错', async () => {
    const out = await upscale.capUpscaleBuffer(Buffer.from('not-an-image'), '.png', 200);
    assert.equal(out.capped, false);
    assert.equal(out.width, null);
  });
});
