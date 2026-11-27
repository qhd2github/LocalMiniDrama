const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const comfy = require('../src/services/comfyuiClient');

const CFG = { id: 1, base_url: 'http://comfy.test:8188/', api_key: '', settings: '{}' };

function makeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url: String(url), method, init });
    const handler = routes[`${method} ${u.pathname}`] || routes[u.pathname];
    if (!handler) throw new Error('unexpected request: ' + method + ' ' + u.pathname);
    const out = (await handler({ url: u, init, searchParams: u.searchParams })) || {};
    const body = out.body;
    return {
      ok: (out.status ?? 200) >= 200 && (out.status ?? 200) < 300,
      status: out.status ?? 200,
      headers: { get: (k) => (out.headers || {})[String(k).toLowerCase()] || '' },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? '')),
      arrayBuffer: async () => out.buffer || Buffer.alloc(0),
    };
  };
  impl.calls = calls;
  return impl;
}

describe('comfyuiClient base url', () => {
  it('strips trailing slash and a mistaken /v1 suffix', () => {
    assert.equal(comfy.normalizeBaseUrl({ base_url: 'http://127.0.0.1:8188/' }), 'http://127.0.0.1:8188');
    assert.equal(comfy.normalizeBaseUrl({ base_url: 'http://127.0.0.1:8188/v1' }), 'http://127.0.0.1:8188');
  });

  it('rejects empty or non-http base_url', () => {
    assert.throws(() => comfy.normalizeBaseUrl({}), (e) => e.kind === 'invalid_config');
    assert.throws(
      () => comfy.normalizeBaseUrl({ base_url: 'comfy.test:8188' }),
      (e) => e.kind === 'invalid_config'
    );
  });

  it('parses settings from string or object', () => {
    assert.deepEqual(comfy.parseSettings({ settings: '{"concurrency":1}' }), { concurrency: 1 });
    assert.deepEqual(comfy.parseSettings({ settings: { use_ws: true } }), { use_ws: true });
    assert.deepEqual(comfy.parseSettings({ settings: 'not json' }), {});
  });
});

describe('comfyuiClient /view url (P4 地址无关)', () => {
  it('rebuilds the URL with the configured host instead of the returned host', () => {
    const url = comfy.viewUrl(CFG, {
      filename: 'out.png',
      subfolder: '',
      type: 'output',
    });
    assert.equal(url, 'http://comfy.test:8188/view?filename=out.png&subfolder=&type=output');
  });

  it('parses an absolute /view url from another host and re-hosts it', () => {
    const parsed = comfy.parseViewFile('http://backend-b:8000/view?filename=a.mp4&subfolder=clips&type=output');
    assert.deepEqual(parsed, { filename: 'a.mp4', subfolder: 'clips', type: 'output' });
    const url = comfy.viewUrl(CFG, 'http://backend-b:8000/view?filename=a.mp4&subfolder=clips&type=output');
    assert.equal(url, 'http://comfy.test:8188/view?filename=a.mp4&subfolder=clips&type=output');
  });

  it('returns null for values without filename', () => {
    assert.equal(comfy.parseViewFile('http://x/view?foo=1'), null);
    assert.equal(comfy.parseViewFile(null), null);
  });
});

describe('comfyuiClient history parsing', () => {
  const entry = {
    status: { completed: true, status_str: 'success', messages: [] },
    outputs: {
      9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] },
      10: { gifs: [{ filename: 'clip.mp4', subfolder: 'v', type: 'output' }] },
    },
  };

  it('collects image outputs in node order', () => {
    const files = comfy.collectOutputFiles(entry, { kind: 'image' });
    assert.equal(files.length, 1);
    assert.equal(files[0].filename, 'out.png');
    assert.equal(files[0].node_id, '9');
  });

  it('collects video outputs from videos/gifs keys', () => {
    const files = comfy.collectOutputFiles(entry, { kind: 'video' });
    assert.equal(files.length, 1);
    assert.equal(files[0].filename, 'clip.mp4');
  });

  it('respects output_nodes whitelist', () => {
    const files = comfy.collectOutputFiles(entry, { kind: 'video', outputNodes: ['9'] });
    assert.equal(files.length, 0);
  });

  it('detects success / pending / error and reads the execution error message', () => {
    assert.equal(comfy.completionStatus(entry), 'success');
    assert.equal(comfy.completionStatus(null), 'pending');
    assert.equal(comfy.completionStatus({ status: { completed: false } }), 'pending');
    const failed = {
      status: {
        completed: false,
        messages: [['execution_error', { node_type: 'KSampler', exception_message: 'CUDA out of memory' }]],
      },
    };
    assert.equal(comfy.completionStatus(failed), 'error');
    assert.match(comfy.executionErrorMessage(failed), /CUDA out of memory/);
  });
});

describe('comfyuiClient submit / poll', () => {
  it('submits a prompt and returns prompt_id', async () => {
    let submittedBody = null;
    const fetchImpl = makeFetch({
      'POST /prompt': ({ init }) => {
        submittedBody = JSON.parse(init.body);
        return { status: 200, body: { prompt_id: 'p-1', number: 3 } };
      },
    });
    const out = await comfy.submitPrompt(CFG, { '1': { class_type: 'x', inputs: {} } }, { fetchImpl });
    assert.equal(out.prompt_id, 'p-1');
    assert.equal(out.number, 3);
    assert.ok(submittedBody.prompt['1']);
    assert.ok(submittedBody.client_id, 'client_id 必填');
  });

  it('classifies a node validation failure as missing_node', async () => {
    const fetchImpl = makeFetch({
      'POST /prompt': () => ({
        status: 400,
        body: {
          error: { message: 'Prompt outputs failed validation' },
          node_errors: { '30': { class_type: 'FaceDetailer', errors: [{ message: 'Node type FaceDetailer not found' }] } },
        },
      }),
    });
    await assert.rejects(
      () => comfy.submitPrompt(CFG, { '1': { class_type: 'x', inputs: {} } }, { fetchImpl }),
      (e) => {
        assert.equal(e.kind, 'missing_node');
        assert.match(e.message, /FaceDetailer/);
        return true;
      }
    );
  });

  it('unwraps a single-key history response', async () => {
    const fetchImpl = makeFetch({
      'GET /history/p-1': () => ({ status: 200, body: { 'p-1': { outputs: {}, status: {} } } }),
    });
    const entry = await comfy.getHistory(CFG, 'p-1', { fetchImpl });
    assert.ok(entry);
    assert.deepEqual(entry.outputs, {});
  });

  it('polls until completed', async () => {
    let n = 0;
    const fetchImpl = makeFetch({
      'GET /history/p-2': () => {
        n += 1;
        if (n < 2) return { status: 200, body: { 'p-2': { status: { completed: false } } } };
        return {
          status: 200,
          body: { 'p-2': { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png' }] } } } },
        };
      },
    });
    let ticks = 0;
    const entry = await comfy.waitForPrompt(CFG, 'p-2', {
      fetchImpl,
      timeoutMs: 5000,
      intervalMs: 1,
      onTick: () => {
        ticks += 1;
      },
    });
    assert.ok(entry.outputs['9']);
    assert.equal(ticks, 1);
    assert.equal(n, 2);
  });

  it('throws execution_error with the node message', async () => {
    const fetchImpl = makeFetch({
      'GET /history/p-3': () => ({
        status: 200,
        body: {
          'p-3': {
            status: { completed: false, messages: [['execution_error', { node_type: 'VAEDecode', exception_message: 'bad latent' }]] },
          },
        },
      }),
    });
    await assert.rejects(
      () => comfy.waitForPrompt(CFG, 'p-3', { fetchImpl, timeoutMs: 5000, intervalMs: 1 }),
      (e) => {
        assert.equal(e.kind, 'execution_error');
        assert.match(e.message, /VAEDecode/);
        return true;
      }
    );
  });

  it('times out with queue_timeout', async () => {
    const fetchImpl = makeFetch({
      'GET /history/p-4': () => ({ status: 200, body: { 'p-4': { status: { completed: false } } } }),
    });
    await assert.rejects(
      () => comfy.waitForPrompt(CFG, 'p-4', { fetchImpl, timeoutMs: 20, intervalMs: 5 }),
      (e) => e.kind === 'queue_timeout'
    );
  });

  it('reports an unreachable instance instead of hanging', async () => {
    const fetchImpl = async () => {
      const e = new Error('connect ECONNREFUSED');
      throw e;
    };
    await assert.rejects(
      () => comfy.getQueue(CFG, { fetchImpl }),
      (e) => {
        assert.equal(e.kind, 'unreachable');
        assert.match(e.message, /无法连接 ComfyUI/);
        return true;
      }
    );
  });
});

describe('comfyuiClient upload / system stats', () => {
  it('uploads a reference image as multipart with auth header', async () => {
    let captured = null;
    const fetchImpl = makeFetch({
      'POST /upload/image': ({ init }) => {
        captured = init;
        return { status: 200, body: { name: 'lmd_ref0.png', subfolder: '', type: 'input' } };
      },
    });
    const out = await comfy.uploadImage(
      { base_url: 'http://comfy.test:8188', api_key: 'secret' },
      { buffer: Buffer.from('png'), filename: 'lmd_ref0.png', mimeType: 'image/png' },
      { fetchImpl }
    );
    assert.equal(out.name, 'lmd_ref0.png');
    assert.equal(out.type, 'input');
    assert.ok(captured.body instanceof FormData, '必须使用 multipart/form-data');
    assert.equal(captured.body.get('overwrite'), 'true');
    assert.equal(captured.headers.Authorization, 'Bearer secret');
  });

  it('summarizes /system_stats', async () => {
    const fetchImpl = makeFetch({
      'GET /system_stats': () => ({
        status: 200,
        body: {
          system: { comfyui_version: '0.3.40', python_version: '3.11.9', os: 'nt' },
          devices: [{ name: 'cuda:0 NVIDIA RTX 4090', vram_total: 25757220864, vram_free: 20000000000 }],
        },
      }),
    });
    const stats = await comfy.systemStats(CFG, { fetchImpl });
    assert.equal(stats.comfyui_version, '0.3.40');
    assert.match(stats.device, /4090/);
    assert.equal(stats.vram_total, 25757220864);
  });

  it('raises unauthorized on 401', async () => {
    const fetchImpl = makeFetch({ 'GET /system_stats': () => ({ status: 401, body: 'no' }) });
    await assert.rejects(() => comfy.systemStats(CFG, { fetchImpl }), (e) => e.kind === 'unauthorized');
  });

  it('downloads output through /view', async () => {
    const fetchImpl = makeFetch({
      'GET /view': () => ({ status: 200, buffer: Buffer.from('mp4'), headers: { 'content-type': 'video/mp4' } }),
    });
    const out = await comfy.downloadOutput(CFG, { filename: 'a.mp4', subfolder: '', type: 'output' }, { fetchImpl });
    assert.equal(out.buffer.toString(), 'mp4');
    assert.equal(out.contentType, 'video/mp4');
    assert.match(out.url, /^http:\/\/comfy\.test:8188\/view\?/);
  });
});
