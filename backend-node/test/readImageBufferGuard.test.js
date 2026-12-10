'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readImageBuffer } = require('../src/services/comfyuiWorkflow');

const ROOT = 'data/storage';
const JPG = 'media/images/tailframe_258_to_259_1796696782030.jpg';

test('少写 /static/ 的本地地址也能读到文件（历史数据/写错的 URL）', async () => {
  const withStatic = await readImageBuffer(`http://localhost:3013/static/${JPG}`, { storage_local_path: ROOT });
  const withoutStatic = await readImageBuffer(`http://localhost:3013/${JPG}`, { storage_local_path: ROOT });
  assert.ok(withStatic && withStatic.length > 1000);
  assert.ok(withoutStatic && withoutStatic.length === withStatic.length);
});

test('地址错到返回 index.html 时判失败（不再把 HTML 当图片上传）', async () => {
  const buf = await readImageBuffer('http://localhost:3013/index.html', { storage_local_path: ROOT });
  assert.equal(buf, null);
});
