const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const storyboardRoutes = require('../src/routes/storyboards');
const upscaleService = require('../src/services/comfyuiUpscaleService');
const configModule = require('../src/config');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };
const originalLoadConfig = configModule.loadConfig;
const originalUpscale = upscaleService.upscaleFileWithComfyUI;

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

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE storyboards (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      local_path  TEXT,
      image_url   TEXT,
      updated_at  TEXT,
      deleted_at  TEXT
    );
    CREATE TABLE image_generations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      storyboard_id INTEGER,
      local_path    TEXT,
      status        TEXT,
      deleted_at    TEXT
    );
  `);
  return db;
}

describe('POST /storyboards/:id/upscale 走 ComfyUI 超分 + sharp 兜底', () => {
  let db;
  let tmpDir;
  beforeEach(() => {
    db = createDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmd-upscale-route-'));
    // 分镜图落在临时 storage 里，避免污染真实 data/storage
    fs.mkdirSync(path.join(tmpDir, 'projects', 'p1', 'images'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'projects', 'p1', 'images', 'sb.png'),
      Buffer.from('not-a-real-png') // sharp 解析失败时兜底会报错，ComfyUI 分支不经过 sharp
    );
    db.prepare('INSERT INTO storyboards (local_path) VALUES (?)').run('projects/p1/images/sb.png');
    configModule.loadConfig = () => ({ storage: { local_path: tmpDir, base_url: 'http://localhost:5679/static' } });
  });

  afterEach(() => {
    configModule.loadConfig = originalLoadConfig;
    upscaleService.upscaleFileWithComfyUI = originalUpscale;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  it('ComfyUI 超分成功时写入 *_hd 文件并返回 engine=comfyui', async () => {
    upscaleService.upscaleFileWithComfyUI = async () => ({
      ok: true,
      buffer: Buffer.from('HD-IMAGE'),
      workflow: 'M02-放大-SeedVR2-TTP高清放大',
      promptId: 'pid-1',
      config: { id: 2, name: 'ComfyShare' },
    });

    const api = storyboardRoutes(db, noopLog);
    const res = makeRes();
    await api.upscale({ params: { id: '1' }, body: {} }, res);

    assert.equal(res.statusCode, 200, JSON.stringify(res.payload));
    const data = res.payload.data;
    assert.equal(data.engine, 'comfyui');
    assert.equal(data.workflow, 'M02-放大-SeedVR2-TTP高清放大');
    assert.match(data.local_path, /_hd\.png$/);
    assert.equal(fs.readFileSync(path.join(tmpDir, data.local_path)).toString(), 'HD-IMAGE');
    const row = db.prepare('SELECT local_path FROM storyboards WHERE id = 1').get();
    assert.equal(row.local_path, data.local_path);
  });

  it('ComfyUI 不可用时回退 sharp，并在响应里给出 engine=sharp 与原因', async () => {
    upscaleService.upscaleFileWithComfyUI = async () => ({
      ok: false,
      kind: 'unhealthy_workflow',
      error: '超分工作流全部缺节点/模型',
    });
    // 放一张真实可解析的 PNG（1x1，用 sharp 现生成）
    const sharp = require('sharp');
    const pngPath = path.join(tmpDir, 'projects', 'p1', 'images', 'sb.png');
    await sharp({ create: { width: 1, height: 1, channels: 3, background: { r: 255, g: 255, b: 255 } } })
      .png()
      .toFile(pngPath);

    const api = storyboardRoutes(db, noopLog);
    const res = makeRes();
    await api.upscale({ params: { id: '1' }, body: {} }, res);

    assert.equal(res.statusCode, 200, JSON.stringify(res.payload));
    const data = res.payload.data;
    assert.equal(data.engine, 'sharp');
    assert.match(data.local_path, /_2x\.png$/);
    assert.equal(data.width, 2);
    assert.equal(data.height, 2);
    assert.match(String(data.fallback_error), /缺节点/);
  });

  it('分镜没有本地图片时返回 400', async () => {
    db.prepare('DELETE FROM storyboards').run();
    db.prepare('INSERT INTO storyboards (local_path) VALUES (?)').run(null);
    const api = storyboardRoutes(db, noopLog);
    const res = makeRes();
    await api.upscale({ params: { id: '2' }, body: {} }, res);
    assert.equal(res.statusCode, 400);
  });
});
