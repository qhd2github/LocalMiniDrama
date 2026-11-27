const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../src/services/comfyuiImportService');

const OBJECT_INFO = {
  CheckpointLoaderSimple: { input: { required: { ckpt_name: [['model.safetensors'], {}] } } },
  CLIPTextEncode: { input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP', {}] } } },
  EmptyLatentImage: {
    input: { required: { width: ['INT', { default: 512 }], height: ['INT', { default: 512 }], batch_size: ['INT', { default: 1 }] } },
  },
  KSampler: {
    input: {
      required: {
        model: ['MODEL', {}],
        seed: ['INT', { default: 0 }],
        steps: ['INT', { default: 20 }],
        cfg: ['FLOAT', { default: 7 }],
        sampler_name: [['euler', 'dpmpp_2m'], {}],
        scheduler: [['normal', 'karras'], {}],
        positive: ['CONDITIONING', {}],
        negative: ['CONDITIONING', {}],
        latent_image: ['LATENT', {}],
        denoise: ['FLOAT', { default: 1 }],
      },
    },
  },
  VAEDecode: { input: { required: { samples: ['LATENT', {}], vae: ['VAE', {}] } } },
  SaveImage: { input: { required: { images: ['IMAGE', {}], filename_prefix: ['STRING', {}] } } },
  LoadImage: {
    input: {
      required: { image: [['a.png'], { image_upload: true }] },
      optional: { upload: ['IMAGEUPLOAD', {}] },
    },
  },
  ImageScale: {
    input: {
      required: {
        image: ['IMAGE', {}],
        upscale_method: [['nearest-exact', 'bilinear'], {}],
        width: ['INT', {}],
        height: ['INT', {}],
        crop: [['disabled', 'center'], {}],
      },
    },
  },
};

function node(id, type, extra = {}) {
  return { id, type, mode: 0, inputs: [], outputs: [], widgets_values: [], ...extra };
}

function buildWorkflow() {
  return {
    last_node_id: 20,
    nodes: [
      node(1, 'CheckpointLoaderSimple', {
        inputs: [{ name: 'ckpt_name', type: 'COMBO', widget: { name: 'ckpt_name' }, link: null }],
        outputs: [{ name: 'MODEL', type: 'MODEL', links: [1] }, { name: 'CLIP', type: 'CLIP', links: [2] }, { name: 'VAE', type: 'VAE', links: [3] }],
        widgets_values: ['model.safetensors'],
      }),
      node(2, 'CLIPTextEncode', {
        _meta: undefined,
        title: 'Positive',
        inputs: [
          { name: 'text', type: 'STRING', widget: { name: 'text' }, link: null },
          { name: 'clip', type: 'CLIP', link: 2 },
        ],
        outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [4] }],
        widgets_values: ['a cat on a roof'],
      }),
      node(3, 'CLIPTextEncode', {
        title: 'Negative',
        inputs: [
          { name: 'text', type: 'STRING', widget: { name: 'text' }, link: null },
          { name: 'clip', type: 'CLIP', link: 5 },
        ],
        outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [6] }],
        widgets_values: ['low quality, blurry'],
      }),
      node(4, 'KSampler', {
        inputs: [
          { name: 'model', type: 'MODEL', link: 1 },
          { name: 'positive', type: 'CONDITIONING', link: 4 },
          { name: 'negative', type: 'CONDITIONING', link: 6 },
          { name: 'latent_image', type: 'LATENT', link: 7 },
          { name: 'seed', type: 'INT', widget: { name: 'seed' }, link: null },
          { name: 'steps', type: 'INT', widget: { name: 'steps' }, link: null },
          { name: 'cfg', type: 'FLOAT', widget: { name: 'cfg' }, link: null },
          { name: 'sampler_name', type: 'COMBO', widget: { name: 'sampler_name' }, link: null },
          { name: 'scheduler', type: 'COMBO', widget: { name: 'scheduler' }, link: null },
          { name: 'denoise', type: 'FLOAT', widget: { name: 'denoise' }, link: null },
        ],
        outputs: [{ name: 'LATENT', type: 'LATENT', links: [8] }],
        // 新前端：seed 后面多存一个 control_after_generate 值
        widgets_values: [12345, 'randomize', 20, 7, 'euler', 'normal', 1],
      }),
      node(5, 'EmptyLatentImage', {
        inputs: [
          { name: 'width', type: 'INT', widget: { name: 'width' }, link: 9 },
          { name: 'height', type: 'INT', widget: { name: 'height' }, link: null },
          { name: 'batch_size', type: 'INT', widget: { name: 'batch_size' }, link: null },
        ],
        outputs: [{ name: 'LATENT', type: 'LATENT', links: [10] }],
        widgets_values: [768, 512, 1],
      }),
      node(6, 'VAEDecode', {
        inputs: [
          { name: 'samples', type: 'LATENT', link: 8 },
          { name: 'vae', type: 'VAE', link: 3 },
        ],
        outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [11] }],
        widgets_values: [],
      }),
      // 被 bypass 的缩放节点：images 应当透传到 VAEDecode 的输出
      node(7, 'ImageScale', {
        mode: 4,
        inputs: [
          { name: 'image', type: 'IMAGE', link: 11 },
          { name: 'upscale_method', type: 'COMBO', widget: { name: 'upscale_method' }, link: null },
          { name: 'width', type: 'INT', widget: { name: 'width' }, link: null },
          { name: 'height', type: 'INT', widget: { name: 'height' }, link: null },
          { name: 'crop', type: 'COMBO', widget: { name: 'crop' }, link: null },
        ],
        outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [12] }],
        widgets_values: ['nearest-exact', 256, 256, 'disabled'],
      }),
      node(8, 'SaveImage', {
        inputs: [
          { name: 'images', type: 'IMAGE', link: 12 },
          { name: 'filename_prefix', type: 'STRING', widget: { name: 'filename_prefix' }, link: null },
        ],
        widgets_values: ['lmd'],
      }),
      // Reroute / PrimitiveNode / Set / Get
      node(9, 'Reroute', { inputs: [{ name: '', type: '*', link: 10 }], outputs: [{ name: '', type: 'LATENT', links: [7] }], widgets_values: [] }),
      node(10, 'PrimitiveNode', { outputs: [{ name: 'INT', type: 'INT', links: [9] }], widgets_values: [1024] }),
      node(11, 'SetNode', { inputs: [{ name: '', type: '*', link: 10 }], widgets_values: ['LATENT_VAR'] }),
      node(12, 'GetNode', { outputs: [{ name: '*', type: 'LATENT', links: [7] }], widgets_values: ['LATENT_VAR'] }),
      node(13, 'Note', { widgets_values: ['说明文字'] }),
    ],
    // [linkId, originNode, originSlot, targetNode, targetSlot, type]
    links: [
      [1, 1, 0, 4, 0, 'MODEL'],
      [2, 1, 1, 2, 1, 'CLIP'],
      [3, 1, 2, 6, 1, 'VAE'],
      [4, 2, 0, 4, 1, 'CONDITIONING'],
      [5, 1, 1, 3, 1, 'CLIP'],
      [6, 3, 0, 4, 2, 'CONDITIONING'],
      [7, 12, 0, 4, 3, 'LATENT'],
      [8, 4, 0, 6, 0, 'LATENT'],
      [9, 10, 0, 5, 0, 'INT'],
      [10, 5, 0, 11, 0, 'LATENT'],
      [11, 6, 0, 7, 0, 'IMAGE'],
      [12, 7, 0, 8, 0, 'IMAGE'],
    ],
  };
}

describe('comfyui UI → API 转换', () => {
  it('解析 Get/Reroute/Primitive/bypass 并跳过 seed 控制值', () => {
    const out = svc.convertUiWorkflow(buildWorkflow(), OBJECT_INFO);
    assert.equal(out.ok, true, out.reason);
    const p = out.prompt;

    // 虚拟节点不进入 prompt
    assert.equal(p['9'], undefined);
    assert.equal(p['10'], undefined);
    assert.equal(p['11'], undefined);
    assert.equal(p['12'], undefined);
    assert.equal(p['13'], undefined);
    // bypass 节点不提交
    assert.equal(p['7'], undefined);

    // GetNode → SetNode → EmptyLatentImage
    assert.deepEqual(p['4'].inputs.latent_image, ['5', 0]);
    // PrimitiveNode → width
    assert.equal(p['5'].inputs.width, 1024);
    // seed 后多出的 'randomize' 被跳过
    assert.equal(p['4'].inputs.seed, 12345);
    assert.equal(p['4'].inputs.steps, 20);
    assert.equal(p['4'].inputs.cfg, 7);
    // bypass 透传：SaveImage.images 指回 VAEDecode
    assert.deepEqual(p['8'].inputs.images, ['6', 0]);
    // 节点标题保留（用于标题兜底注入）
    assert.equal(p['2']._meta.title, 'Positive');
  });

  it('控件被转为输入（seed 有 link）时仍消费其值，避免后续控件整体错位', () => {
    const wf = buildWorkflow();
    // 把 KSampler 的 seed 改成「由节点 20 的 PrimitiveNode 提供」
    const ks = wf.nodes.find((n) => n.id === 4);
    ks.inputs.find((i) => i.name === 'seed').link = 20;
    wf.links.push([20, 20, 0, 4, 4, 'INT']);
    wf.nodes.push(node(20, 'PrimitiveNode', { outputs: [{ name: 'INT', type: 'INT', links: [20] }], widgets_values: [999999] }));

    const out = svc.convertUiWorkflow(wf, OBJECT_INFO);
    assert.equal(out.ok, true, out.reason);
    const p = out.prompt;
    assert.equal(p['4'].inputs.seed, 999999, 'seed 应来自链接');
    assert.equal(p['4'].inputs.steps, 20, 'steps 不能被 seed 值顶掉');
    assert.equal(p['4'].inputs.cfg, 7);
    assert.equal(p['4'].inputs.sampler_name, 'euler');
    assert.equal(p['4'].inputs.scheduler, 'normal');
    assert.equal(p['4'].inputs.denoise, 1);
  });

  it('自动推断绑定与输出节点', () => {
    const out = svc.convertUiWorkflow(buildWorkflow(), OBJECT_INFO);
    const { bindings, outputs } = svc.suggestBindings(out.prompt);
    assert.deepEqual(bindings.positive, { node: '2', input: 'text' });
    assert.deepEqual(bindings.negative, { node: '3', input: 'text' });
    assert.deepEqual(bindings.width, { node: '5', input: 'width' });
    assert.deepEqual(bindings.seed, { node: '4', input: 'seed' });
    assert.deepEqual(outputs, ['8']);
  });

  it('未连接必填链路时静态校验失败', () => {
    const wf = buildWorkflow();
    // 断开 VAEDecode.vae（节点侧 link 置空，避免产生悬空链接）
    wf.links = wf.links.filter((l) => l[0] !== 3);
    wf.nodes.find((n) => n.id === 6).inputs.find((i) => i.name === 'vae').link = null;
    const out = svc.convertUiWorkflow(wf, OBJECT_INFO);
    assert.equal(out.ok, true, '转换本身仍应成功（缺链接只是校验问题）');
    const analysis = svc.analyzePrompt(out.prompt, OBJECT_INFO);
    assert.equal(analysis.ok, false);
    assert.ok(analysis.missingRequired.some((m) => m.includes('vae')));
  });

  it('含子图时明确跳过', () => {
    const wf = buildWorkflow();
    wf.definitions = { subgraphs: [{ id: 'sg-1', nodes: [] }] };
    const out = svc.convertUiWorkflow(wf, OBJECT_INFO);
    assert.equal(out.ok, false);
    assert.match(out.reason, /子图/);
  });

  it('UI 格式但缺少 class_type（API 格式误当 UI）会失败', () => {
    const out = svc.convertUiWorkflow({ '1': { class_type: 'KSampler', inputs: {} } }, OBJECT_INFO);
    assert.equal(out.ok, false);
  });
});
