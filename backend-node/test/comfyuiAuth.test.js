'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const comfy = require('../src/services/comfyuiClient');

describe('ComfyUI 鉴权头（新版实例支持 Token 与 用户名:密码）', () => {
  it('纯 token → Bearer', () => {
    assert.deepEqual(comfy.authHeaders('comfyui-abc'), { Authorization: 'Bearer comfyui-abc' });
    assert.deepEqual(comfy.authHeaders('abc123'), { Authorization: 'Bearer abc123' });
  });

  it('用户名:密码 → Basic base64', () => {
    assert.deepEqual(comfy.authHeaders('admin:123456'), {
      Authorization: 'Basic ' + Buffer.from('admin:123456', 'utf8').toString('base64'),
    });
  });

  it('已带 Bearer/Basic 前缀时归一化，不叠加', () => {
    assert.deepEqual(comfy.authHeaders('bearer xyz'), { Authorization: 'Bearer xyz' });
    assert.deepEqual(comfy.authHeaders('Basic abc'), { Authorization: 'Basic abc' });
  });

  it('空值不加头；自定义 settings.headers 仍保留', () => {
    assert.deepEqual(comfy.authHeaders(''), {});
    assert.deepEqual(comfy.authHeaders(null), {});
    const h = comfy.buildHeaders({ api_key: 'u:p' }, { method: 'GET' }, { headers: { 'X-Extra': '1' } });
    assert.equal(h['X-Extra'], '1');
    assert.equal(h.Authorization, 'Basic ' + Buffer.from('u:p').toString('base64'));
  });
});

describe('ComfyUI 产物下载鉴权（开鉴权后 /view 需要 Authorization）', () => {
  it('downloadBufferViaNodeHttp 把 extraHeaders 合并进请求头', () => {
    const svc = require('../src/services/uploadService');
    // 通过本地 HTTP 服务验证头真的发出去了
    const http = require('node:http');
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.headers.authorization !== 'Basic dTpw') {
          res.statusCode = 401; res.end('no'); return;
        }
        res.setHeader('content-type', 'image/png');
        res.end(Buffer.from([137, 80, 78, 71]));
      });
      server.listen(0, '127.0.0.1', async () => {
        const port = server.address().port;
        const url = `http://127.0.0.1:${port}/view?filename=a.png`;
        try {
          const noAuth = await svc.downloadBufferViaNodeHttp(url, 5000, 0, null).then(() => 'ok').catch((e) => e.message);
          assert.equal(noAuth, 'HTTP 401', '不带凭据应 401');
          const withAuth = await svc.downloadBufferViaNodeHttp(url, 5000, 0, comfy.authHeaders('u:p'));
          assert.equal(withAuth.buffer.length, 4, '带凭据应拿到内容');
          server.close();
          resolve();
        } catch (e) { server.close(); reject(e); }
      });
    });
  });
});
