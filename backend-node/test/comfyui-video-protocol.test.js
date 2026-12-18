const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const sharp = require('sharp');
const videoClient = require('../src/services/videoClient');
const videoService = require('../src/services/videoService');

const log = { info() {}, warn() {}, error() {} };

const WORKFLOW = {
  4: { class_type: 'UNETLoader', inputs: { unet_name: 'wan.safetensors' } },
  42: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['4', 0] } },
  45: { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
  47: { class_type: 'LoadImage', inputs: { image: 'placeholder2.png' } },
  60: { class_type: 'EmptyLatentVideo', inputs: { width: 832, height: 480, length: 81, batch_size: 1 } },
  57: { class_type: 'KSampler', inputs: { seed: 0, steps: 20, cfg: 6, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['4', 0], positive: ['42', 0], negative: ['42', 0], latent_image: ['60', 0] } },
  9: { class_type: 'SaveVideo', inputs: { video: ['57', 0], filename_prefix: 'lmd' } },
};

const BINDINGS = {
  positive: { node: '42', input: 'text' },
  first_frame: { node: '45', input: 'image' },
  last_frame: { node: '47', input: 'image' },
  width: { node: '60', input: 'width' },
  height: { node: '60', input: 'height' },
  seed: { node: '57', input: 'seed' },
};

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE ai_service_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, service_type TEXT, provider TEXT, api_protocol TEXT,
      name TEXT, base_url TEXT, api_key TEXT, model TEXT, default_model TEXT, endpoint TEXT,
      query_endpoint TEXT, priority INTEGER DEFAULT 0, is_default INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1, settings TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE comfy_workflows (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, kind TEXT, workflow_json TEXT,
      bindings TEXT, defaults TEXT, instance_ids TEXT, output_nodes TEXT, requires TEXT, notes TEXT,
      created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE video_generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, model TEXT, status TEXT, local_path TEXT, video_url TEXT
    );
  `);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO ai_service_configs (service_type, provider, api_protocol, name, base_url, api_key, model, is_default, is_active, settings, created_at, updated_at)
     VALUES ('video','comfyui','comfyui','ComfyUI 视频','http://comfy.test:8188','',?,1,1,'{"fps":16}',?,?)`
  ).run(JSON.stringify(['wan-i2v']), now, now);
  db.prepare(
    `INSERT INTO comfy_workflows (name, kind, workflow_json, bindings, defaults, output_nodes, created_at, updated_at)
     VALUES ('wan-i2v','video',?,?,'{}','["9"]',?,?)`
  ).run(JSON.stringify(WORKFLOW), JSON.stringify(BINDINGS), now, now);
  db.prepare('INSERT INTO video_generations (model, status) VALUES (?, ?)').run('wan-i2v', 'processing');
  return db;
}

function makeFetch() {
  const calls = [];
  const impl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url: String(url), method, body: init.body });
    if (method === 'POST' && u.pathname === '/upload/image') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ name: 'uploaded.png', subfolder: '', type: 'input' }) };
    }
    if (method === 'POST' && u.pathname === '/prompt') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ prompt_id: 'p-vid-1' }) };
    }
    if (method === 'GET' && u.pathname === '/history/p-vid-1') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            'p-vid-1': {
              status: { completed: true, status_str: 'success', messages: [] },
              outputs: { 9: { gifs: [{ filename: 'out.mp4', subfolder: '', type: 'output' }] } },
            },
          }),
      };
    }
    throw new Error('unexpected request: ' + method + ' ' + u.pathname);
  };
  impl.calls = calls;
  return impl;
}

describe('videoClient ComfyUI 协议', () => {
  it('由 provider 推断 comfyui 协议', () => {
    assert.equal(videoClient.resolveVideoProtocol({ provider: 'comfyui' }), 'comfyui');
    assert.equal(videoClient.resolveVideoProtocol({ provider: 'comfy', api_protocol: 'comfyui' }), 'comfyui');
  });

  it('computeComfyVideoSize 按画幅/分辨率换算并 16 对齐', () => {
    assert.deepEqual(videoClient.computeComfyVideoSize('9:16', '480p', {}), { width: 480, height: 848 });
    assert.deepEqual(videoClient.computeComfyVideoSize('16:9', '480p', {}), { width: 848, height: 480 });
    assert.deepEqual(videoClient.computeComfyVideoSize('1:1', '720p', {}), { width: 720, height: 720 });
    // max_side 限制
    // max_side 限制的是长边（16:9 时长边是宽）
    const capped = videoClient.computeComfyVideoSize('16:9', '1080p', { max_side: 720 });
    assert.equal(capped.width, 720);
    assert.equal(capped.height, 400);
  });

  it('H3 参考图上传前按目标长边缩小并转 JPEG（不改原图）', async () => {
    const src = await sharp({
      create: { width: 600, height: 1000, channels: 3, background: { r: 120, g: 130, b: 140 } },
    }).png().toBuffer();
    const out = await videoClient.prepareComfyReferenceImageUpload(src, {
      ext: '.png',
      mimeType: 'image/png',
      maxLongSide: 500,
    });
    assert.equal(out.changed, true);
    assert.equal(out.ext, '.jpg');
    assert.equal(out.mimeType, 'image/jpeg');
    assert.notEqual(out.buffer, src);
    const meta = await sharp(out.buffer).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.equal(meta.width, 300);
    assert.equal(meta.height, 500);
    assert.ok(out.buffer.length < src.length);
  });

  it('H3 参考图不需要缩小/重编码时原样返回', async () => {
    const src = await sharp({
      create: { width: 40, height: 60, channels: 3, background: { r: 10, g: 20, b: 30 } },
    }).png().toBuffer();
    const out = await videoClient.prepareComfyReferenceImageUpload(src, {
      ext: '.png',
      mimeType: 'image/png',
      maxLongSide: 1280,
    });
    assert.equal(out.changed, false);
    assert.equal(out.buffer, src);
    assert.equal(out.ext, '.png');
    assert.equal(out.mimeType, 'image/png');
  });

  it('带透明通道的 H3 参考图缩小后仍保留 PNG/alpha', async () => {
    const src = await sharp({
      create: { width: 600, height: 1000, channels: 4, background: { r: 120, g: 130, b: 140, alpha: 0.5 } },
    }).png().toBuffer();
    const out = await videoClient.prepareComfyReferenceImageUpload(src, {
      ext: '.png',
      mimeType: 'image/png',
      maxLongSide: 500,
    });
    assert.equal(out.changed, true);
    assert.equal(out.ext, '.png');
    assert.equal(out.mimeType, 'image/png');
    const meta = await sharp(out.buffer).metadata();
    assert.equal(meta.format, 'png');
    assert.equal(meta.hasAlpha, true);
    assert.equal(meta.height, 500);
  });

  it('提交视频任务：上传首帧/尾帧并注入 prompt/尺寸/seed', async () => {
    const db = createDb();
    const fetchImpl = makeFetch();
    globalThis.fetch = fetchImpl;
    try {
      const out = await videoClient.callVideoApi(db, log, {
        prompt: 'the woman turns her head',
        model: 'wan-i2v',
        duration: 5,
        aspect_ratio: '9:16',
        resolution: '480p',
        first_frame_url: 'data:image/png;base64,' + Buffer.from('first').toString('base64'),
        last_frame_url: 'data:image/png;base64,' + Buffer.from('last').toString('base64'),
        video_gen_id: 1,
      });
      assert.equal(out.error, undefined);
      assert.equal(out.task_id, 'p-vid-1');
      assert.equal(out.engine.key, 'comfyui');
      assert.equal(out.engine.config_id, 1);

      const promptCall = fetchImpl.calls.find((c) => c.method === 'POST' && c.url.endsWith('/prompt'));
      const submitted = JSON.parse(promptCall.body).prompt;
      // 关键帧模式（首帧已上传）→ 官方三字段：对齐说明 + integrated_multimodal_description
      // 首帧 + 尾帧都上传 → FL2VA 对齐说明
      assert.match(submitted['42'].inputs.text, /^How the reference pictures align with the target video/);
      assert.match(submitted['42'].inputs.text, /integrated_multimodal_description: .*the woman turns her head/);
      assert.match(submitted['42'].inputs.text, /non_diegetic_music: N\/A/);
      assert.equal(submitted['45'].inputs.image, 'uploaded.png');
      assert.equal(submitted['47'].inputs.image, 'uploaded.png');
      assert.equal(submitted['60'].inputs.width, 480);
      assert.equal(submitted['60'].inputs.height, 848);
      assert.equal(typeof submitted['57'].inputs.seed, 'number');
      // 两张图各上传一次
      assert.equal(fetchImpl.calls.filter((c) => c.url.endsWith('/upload/image')).length, 2);
    } finally {
      delete globalThis.fetch;
    }
  });

  it('轮询 ComfyUI 视频任务并返回用实例 host 重拼的 /view 地址', async () => {
    const db = createDb();
    globalThis.fetch = makeFetch();
    try {
      const config = videoClient.getDefaultVideoConfig(db, 'wan-i2v');
      assert.ok(config);
      const out = await videoClient.pollVideoTask(db, log, 1, 'p-vid-1', config, 2, 10);
      assert.equal(out.error, undefined);
      assert.equal(out.video_url, 'http://comfy.test:8188/view?filename=out.mp4&subfolder=&type=output');
    } finally {
      delete globalThis.fetch;
    }
  });

  it('分辨率档位决定落盘像素（1080p → 1920×1080 / 1080×1920）', () => {
    assert.deepEqual(videoService.resolutionTargetPixels('16:9', '1080p'), { w: 1920, h: 1080 });
    assert.deepEqual(videoService.resolutionTargetPixels('9:16', '1080p'), { w: 1080, h: 1920 });
    assert.deepEqual(videoService.resolutionTargetPixels('1:1', '720p'), { w: 720, h: 720 });
    assert.deepEqual(videoService.resolutionTargetPixels('21:9', '1080p'), { w: 2520, h: 1080 });
    // 未选档位时回退到画幅高像素表
    assert.deepEqual(videoService.resolutionTargetPixels('16:9', null), { w: 2560, h: 1440 });
  });

  it('画幅归一化：轻微偏差裁切填满不产生黑边，偏差过大才加黑边', () => {
    // H3 按 32 对齐常输出 1280x736 / 1280x752，与 16:9 的目标只差 2%~4% → 裁切填满
    for (const [sw, sh] of [[1280, 736], [1280, 752], [1228, 720]]) {
      const out = videoService.buildNormalizeVideoFilter(sw, sh, 1280, 720);
      assert.equal(out.mode, 'crop', `${sw}x${sh} should crop-fill`);
      assert.match(out.vf, /force_original_aspect_ratio=increase/);
      assert.match(out.vf, /,crop=1280:720/);
      assert.doesNotMatch(out.vf, /\bpad=/);
    }
    // 完全不同的画幅（如 9:16 素材用在 16:9 项目里）→ 保留黑边，避免裁掉主体
    const far = videoService.buildNormalizeVideoFilter(720, 1280, 1280, 720);
    assert.equal(far.mode, 'pad');
    assert.match(far.vf, /\bpad=1280:720:/);
  });

  it('H3 megapixels 随分辨率档位变化', () => {
    assert.equal(videoClient.h3MegapixelsForResolution('1080p'), 2.0);
    assert.equal(videoClient.h3MegapixelsForResolution('720p'), 0.9);
    assert.equal(videoClient.h3MegapixelsForResolution('480p'), 0.4);
    assert.equal(videoClient.h3MegapixelsForResolution(''), undefined);
  });

  it('全能文案 @图片N 超出所选参考图数量时直接报错（不提交）', async () => {
    const db = createDb();
    const fetchImpl = makeFetch();
    globalThis.fetch = fetchImpl;
    try {
      const out = await videoClient.callVideoApi(db, log, {
        prompt: '分镜1：5秒：@图片1 是房间，@图片2 是角色，@图片3 是道具',
        model: 'wan-i2v',
        duration: 5,
        aspect_ratio: '9:16',
        first_frame_url: 'data:image/png;base64,' + Buffer.from('a').toString('base64'),
        video_gen_id: 9,
      });
      assert.match(out.error, /@图片2、@图片3|@图片3/);
      assert.match(out.error, /参考图/);
      // 不应提交 /prompt
      assert.equal(fetchImpl.calls.filter((c) => c.url.endsWith('/prompt')).length, 0);
    } finally {
      delete globalThis.fetch;
    }
  });

  it('H3 参考节点：结构化提示词与画幅映射', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const out = h3.toH3PromptJson('a woman draws by the window', {
      refCount: 2,
      refRoles: ['environment', 'character'],
      durationSec: 5,
    });
    const parsed = JSON.parse(out.promptJson);
    assert.match(parsed.subject_definitions, /<Subject 1> is the environment/);
    assert.match(parsed.subject_definitions, /<Subject 2> is the person/);
    assert.match(parsed.summary, /^\[reference generation\]/);
    assert.equal(parsed.non_diegetic_music, 'N/A');

    assert.equal(videoClient.h3AspectRatioLabel('9:16'), '9:16 (Portrait Widescreen)');
    assert.equal(videoClient.h3AspectRatioLabel('16:9'), '16:9 (Widescreen)');
    assert.equal(videoClient.h3AspectRatioLabel('1:1'), '1:1 (Square)');
    assert.equal(videoClient.h3AspectRatioLabel('unknown'), '9:16 (Portrait Widescreen)');
  });

  it('H3 输出（images 键里的 mp4）能被识别为视频产物', () => {
    const comfy = require('../src/services/comfyuiClient');
    const entry = {
      status: { completed: true, status_str: 'success', messages: [] },
      outputs: {
        92: {
          images: [{ filename: 'comfyui_00003_.mp4', subfolder: '', type: 'output', metadata: { kind: 'video' } }],
          animated: [true],
        },
      },
    };
    const videos = comfy.collectOutputFiles(entry, { kind: 'video' });
    assert.equal(videos.length, 1);
    assert.equal(videos[0].filename, 'comfyui_00003_.mp4');
    // 图片模式不应把 mp4 当静帧
    assert.equal(comfy.collectOutputFiles(entry, { kind: 'image' }).length, 0);
  });

  it('未注册的视频工作流给出可读错误', async () => {
    const db = createDb();
    const out = await videoClient.callVideoApi(db, log, {
      prompt: 'x',
      model: 'not-registered',
      video_gen_id: 2,
    });
    assert.match(out.error, /未注册/);
  });
});
