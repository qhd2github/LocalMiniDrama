const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const workflow = require('../src/services/comfyuiWorkflow');

const IMAGE_WORKFLOW = {
  3: { class_type: 'KSampler', inputs: { seed: 0, steps: 20, cfg: 7, denoise: 1, model: ['4', 0] } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', _meta: { title: 'Positive' }, inputs: { text: 'old positive' } },
  7: { class_type: 'CLIPTextEncode', _meta: { title: 'Negative' }, inputs: { text: 'old negative' } },
  9: { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' } },
};

const IMAGE_BINDINGS = {
  positive: { node: '6', input: 'text' },
  negative: { node: '7', input: 'text' },
  width: { node: '5', input: 'width' },
  height: { node: '5', input: 'height' },
  seed: { node: '3', input: 'seed' },
  reference_images: [{ node: '12', input: 'image' }],
};

function createWorkflowDb() {
  const db = new Database(':memory:');
  db.exec(`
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
    CREATE UNIQUE INDEX idx_comfy_workflows_name ON comfy_workflows(name) WHERE deleted_at IS NULL;
  `);
  return db;
}

describe('comfyuiWorkflow.validateWorkflowJson', () => {
  it('rejects a UI-format workflow without class_type', () => {
    const out = workflow.validateWorkflowJson({
      nodes: [{ id: 1, type: 'KSampler' }],
      links: [],
    });
    assert.equal(out.ok, false);
    assert.match(out.error, /class_type/);
  });

  it('accepts a wrapped { prompt: graph } export', () => {
    const out = workflow.validateWorkflowJson({ prompt: IMAGE_WORKFLOW, client_id: 'x' });
    assert.equal(out.ok, true);
    assert.ok(out.workflow['6'].class_type);
  });

  it('rejects broken JSON text', () => {
    const out = workflow.validateWorkflowJson('{not json');
    assert.equal(out.ok, false);
    assert.match(out.error, /解析失败/);
  });
});

describe('comfyuiWorkflow.applyBindings', () => {
  it('injects only bound fields and ignores everything else', () => {
    const out = workflow.applyBindings(IMAGE_WORKFLOW, IMAGE_BINDINGS, {
      positive: 'a cat',
      negative: 'blurry',
      width: '1024',
      height: 768,
      seed: '42',
      steps: 99, // 未绑定 → 忽略
    });
    assert.equal(out.prompt['6'].inputs.text, 'a cat');
    assert.equal(out.prompt['7'].inputs.text, 'blurry');
    assert.equal(out.prompt['5'].inputs.width, 1024);
    assert.equal(out.prompt['5'].inputs.height, 768);
    assert.equal(out.prompt['3'].inputs.seed, 42);
    assert.equal(out.prompt['3'].inputs.steps, 20, '未绑定字段不应被改动');
    assert.equal(out.missing.length, 0);
  });

  it('maps reference images in binding order and reports missing nodes', () => {
    const graph = {
      ...IMAGE_WORKFLOW,
      12: { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
      13: { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
    };
    const bindings = {
      reference_images: [
        { node: '12', input: 'image' },
        { node: '13', input: 'image' },
      ],
    };
    const out = workflow.applyBindings(graph, bindings, {
      reference_images: ['lmd_ref1.png', 'lmd_ref2.png'],
    });
    assert.equal(out.prompt['12'].inputs.image, 'lmd_ref1.png');
    assert.equal(out.prompt['13'].inputs.image, 'lmd_ref2.png');
    assert.equal(out.missing.length, 0);

    const missing = workflow.applyBindings(graph, { reference_images: [{ node: '99', input: 'image' }] }, {
      reference_images: ['a.png'],
    });
    assert.deepEqual(missing.missing, ['reference_images → 节点 99']);
  });

  it('does not mutate the source workflow', () => {
    const source = JSON.parse(JSON.stringify(IMAGE_WORKFLOW));
    workflow.applyBindings(IMAGE_WORKFLOW, IMAGE_BINDINGS, { positive: 'x' });
    assert.deepEqual(IMAGE_WORKFLOW, source);
  });
});

describe('comfyuiWorkflow.buildPrompt', () => {
  it('prefers explicit bindings over legacy titles', () => {
    const parsed = {
      workflow: IMAGE_WORKFLOW,
      bindings: IMAGE_BINDINGS,
      defaults: { width: 640 },
    };
    const built = workflow.buildPrompt(parsed, { positive: 'bound text' });
    assert.equal(built.ok, true);
    assert.equal(built.legacy, false);
    assert.equal(built.prompt['6'].inputs.text, 'bound text');
    assert.equal(built.prompt['5'].inputs.width, 640, 'defaults 参与注入');
  });

  it('falls back to legacy title injection when bindings are empty', () => {
    const parsed = { workflow: IMAGE_WORKFLOW, bindings: {}, defaults: {} };
    const built = workflow.buildPrompt(parsed, {
      positive: 'legacy positive',
      negative: 'legacy negative',
      width: 896,
      height: 1152,
      seed: 7,
      steps: 28,
      reference_images: ['ref1.png'],
    });
    assert.equal(built.ok, true);
    assert.equal(built.legacy, true);
    assert.equal(built.prompt['6'].inputs.text, 'legacy positive');
    assert.equal(built.prompt['7'].inputs.text, 'legacy negative');
    assert.equal(built.prompt['5'].inputs.width, 896);
    assert.equal(built.prompt['5'].inputs.height, 1152);
    assert.equal(built.prompt['3'].inputs.seed, 7);
    assert.equal(built.prompt['3'].inputs.steps, 28);
  });

  it('injects LoadImage by "Reference Image N" title', () => {
    const graph = {
      20: { class_type: 'LoadImage', _meta: { title: 'Reference Image 1' }, inputs: { image: 'placeholder.png' } },
      21: { class_type: 'LoadImage', _meta: { title: 'Reference Image 2' }, inputs: { image: 'placeholder.png' } },
    };
    const built = workflow.buildPrompt({ workflow: graph, bindings: {}, defaults: {} }, {
      reference_images: ['first.png', 'second.png'],
    });
    assert.equal(built.ok, true);
    assert.equal(built.prompt['20'].inputs.image, 'first.png');
    assert.equal(built.prompt['21'].inputs.image, 'second.png');
  });

  it('注入 H3 的 megapixels（分辨率档位）与 seconds/aspect_ratio', () => {
    const graph = {
      174: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { megapixels: 0.4, seconds: 5, aspect_ratio: '1:1 (Square)', prompt: '' } },
    };
    const built = workflow.buildPrompt(
      {
        workflow: graph,
        bindings: {
          megapixels: { node: '174', input: 'megapixels' },
          seconds: { node: '174', input: 'seconds' },
          aspect_ratio: { node: '174', input: 'aspect_ratio' },
        },
        defaults: {},
      },
      { megapixels: 2, seconds: 10, aspect_ratio: '16:9 (Widescreen)' }
    );
    assert.equal(built.ok, true, built.error);
    assert.equal(built.prompt['174'].inputs.megapixels, 2);
    assert.equal(built.prompt['174'].inputs.seconds, 10);
    assert.equal(built.prompt['174'].inputs.aspect_ratio, '16:9 (Widescreen)');
  });

  it('fails when bindings point to a non-existent node', () => {
    const built = workflow.buildPrompt(
      { workflow: IMAGE_WORKFLOW, bindings: { positive: { node: '999', input: 'text' } }, defaults: {} },
      { positive: 'x' }
    );
    assert.equal(built.ok, false);
    assert.match(built.error, /999/);
  });

  it('refuses to build silently without bindings when legacy fallback is disabled', () => {
    const built = workflow.buildPrompt(
      { workflow: IMAGE_WORKFLOW, bindings: {}, defaults: {} },
      { positive: 'x' },
      { allowLegacyFallback: false }
    );
    assert.equal(built.ok, false);
    assert.match(built.error, /bindings/);
  });
});

describe('comfyuiWorkflow.preflight', () => {
  const objectInfo = {
    KSampler: { input: { required: { seed: ['INT', {}] } } },
    CLIPTextEncode: { input: { required: { text: ['STRING', {}] } } },
    EmptyLatentImage: { input: { required: { width: ['INT', {}] } } },
    SaveImage: { input: { required: { images: ['IMAGE', {}] } } },
    CheckpointLoaderSimple: {
      input: { required: { ckpt_name: [['sd_xl_base_1.0.safetensors', 'sd15.safetensors'], {}] } },
    },
  };

  it('passes when all classes and models exist', () => {
    const out = workflow.preflight({ workflow: IMAGE_WORKFLOW, bindings: IMAGE_BINDINGS }, objectInfo);
    assert.equal(out.ok, true);
    assert.equal(out.missingClasses.length, 0);
    assert.equal(out.missingModels.length, 0);
    assert.equal(out.legacy_bindings, false);
    assert.ok(out.classes.includes('KSampler'));
  });

  it('detects a missing custom node class', () => {
    const graph = {
      ...IMAGE_WORKFLOW,
      30: { class_type: 'FaceDetailer', inputs: {} },
    };
    const out = workflow.preflight({ workflow: graph, bindings: {} }, objectInfo);
    assert.equal(out.ok, false);
    assert.deepEqual(out.missingClasses, ['FaceDetailer']);
  });

  it('detects a missing checkpoint', () => {
    const graph = {
      4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'missing.safetensors' } },
    };
    const out = workflow.preflight({ workflow: graph, bindings: {} }, objectInfo);
    assert.equal(out.ok, false);
    assert.equal(out.missingModels.length, 1);
    assert.equal(out.missingModels[0].value, 'missing.safetensors');
  });
});

describe('comfyuiWorkflow store', () => {
  it('creates, lists, updates and soft-deletes a workflow', () => {
    const db = createWorkflowDb();
    const created = workflow.createWorkflow(db, {
      name: 'sdxl-basic',
      kind: 'image',
      workflow: IMAGE_WORKFLOW,
      bindings: IMAGE_BINDINGS,
      defaults: { width: 1024, height: 1024 },
      output_nodes: ['9'],
      notes: 'test',
    });
    assert.equal(created.ok, true);

    const dup = workflow.createWorkflow(db, { name: 'sdxl-basic', kind: 'image', workflow: IMAGE_WORKFLOW });
    assert.equal(dup.ok, false);
    assert.match(dup.error, /已存在/);

    const list = workflow.listWorkflows(db, { kind: 'image' });
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'sdxl-basic');
    assert.equal(list[0].workflow, undefined, '默认列表不返回 workflow JSON');

    const withJson = workflow.listWorkflows(db, { kind: 'image', withJson: true });
    assert.ok(withJson[0].workflow['6'].class_type);

    const found = workflow.findWorkflowByName(db, 'sdxl-basic', 'image');
    assert.ok(found);
    const parsed = workflow.parseRow(found);
    assert.equal(parsed.bindings.width.node, '5');
    assert.deepEqual(parsed.outputNodes, ['9']);

    const updated = workflow.updateWorkflow(db, created.id, { defaults: { width: 768, height: 768 } });
    assert.equal(updated.ok, true);
    const afterUpdate = workflow.parseRow(workflow.findWorkflowByName(db, 'sdxl-basic', 'image'));
    assert.equal(afterUpdate.defaults.width, 768);

    assert.equal(workflow.deleteWorkflow(db, created.id), true);
    assert.equal(workflow.findWorkflowByName(db, 'sdxl-basic', 'image'), null);
    assert.equal(workflow.listWorkflows(db).length, 0);
  });

  it('接受 audio 类型（背景音乐工作流），拒绝真正非法的类型', () => {
    const db = createWorkflowDb();
    const ok = workflow.createWorkflow(db, { name: 'music-x', kind: 'audio', workflow: IMAGE_WORKFLOW });
    assert.equal(ok.ok, true, ok.error);
    const bad = workflow.createWorkflow(db, { name: 'x', kind: 'nope', workflow: IMAGE_WORKFLOW });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /kind/);
  });
});

describe('comfyuiWorkflow.readImageBuffer', () => {
  it('reads a data URL', async () => {
    const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const out = await workflow.readImageBuffer('data:image/png;base64,' + buf.toString('base64'));
    assert.deepEqual(out, buf);
  });

  it('reads a local file under the storage root', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmd-comfy-'));
    const rel = path.join('projects', '0001_test', 'ref.png');
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), Buffer.from('hello'));
    try {
      const out = await workflow.readImageBuffer(rel, { storage_local_path: dir });
      assert.equal(out.toString(), 'hello');
      const slashPrefixed = await workflow.readImageBuffer('./' + rel.replace(/\\/g, '/'), {
        storage_local_path: dir,
      });
      assert.equal(slashPrefixed.toString(), 'hello');
      const missingFile = await workflow.readImageBuffer('projects/none/missing.png', { storage_local_path: dir });
      assert.equal(missingFile, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('downloads a public URL through the injected fetch', async () => {
    const out = await workflow.readImageBuffer('https://cdn.example.com/a.png', {
      fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Buffer.from('remote') }),
    });
    assert.equal(out.toString(), 'remote');
  });
});
