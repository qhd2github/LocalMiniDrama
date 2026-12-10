'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pinH3ImageMaxSide } = require('../src/services/videoClient');

const SIDES = ['auto', '512', '1024', '1280', '2048'];

test('image_max_side=auto 的 H3 参考节点按目标长边固定（避免二次缩放导致首帧闪烁）', () => {
  const wf = {
    a: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { image_max_side: 'auto', fps: 24 } },
    b: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { image_max_side: '512' } },
    c: { class_type: 'CLIPTextEncode', inputs: { image_max_side: 'auto' } },
    d: { class_type: 'ZealmanH3PickReferenceMedia', inputs: {} },
  };
  const n = pinH3ImageMaxSide(wf, 1280, SIDES);
  assert.equal(n, 1);
  assert.equal(wf.a.inputs.image_max_side, '1280', 'auto → 目标长边');
  assert.equal(wf.b.inputs.image_max_side, '512', '显式设置不动');
  assert.equal(wf.c.inputs.image_max_side, 'auto', '非参考节点不动');
  assert.deepEqual(wf.d.inputs, {}, '没有该输入的节点不动');
});

test('长边不在枚举里时取最近的合法档位（480p 的 848 → 1024）', () => {
  const wf = { a: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { image_max_side: 'auto' } } };
  assert.equal(pinH3ImageMaxSide(wf, 848, SIDES), 1);
  assert.equal(wf.a.inputs.image_max_side, '1024');
  // 超过所有档位 → 取最大档
  const wf2 = { a: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { image_max_side: 'auto' } } };
  pinH3ImageMaxSide(wf2, 4096, SIDES);
  assert.equal(wf2.a.inputs.image_max_side, '2048');
});

test('拿不到枚举时不改（auto 一定合法，乱写数字会被 ComfyUI 判 Value not in list）', () => {
  const wf = { a: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { image_max_side: 'auto' } } };
  assert.equal(pinH3ImageMaxSide(wf, 848, null), 0);
  assert.equal(wf.a.inputs.image_max_side, 'auto');
});

test('非法长边时不动任何节点', () => {
  const wf = { a: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { image_max_side: 'auto' } } };
  assert.equal(pinH3ImageMaxSide(wf, 0, SIDES), 0);
  assert.equal(pinH3ImageMaxSide(wf, NaN, SIDES), 0);
  assert.equal(wf.a.inputs.image_max_side, 'auto');
});
