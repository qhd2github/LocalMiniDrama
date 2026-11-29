import test from 'node:test'
import assert from 'node:assert/strict'

import { imageEtaLabel } from '../src/utils/imageEta.js'

test('秒级文案', () => {
  assert.equal(imageEtaLabel('1024 长边', 18), '1024 长边 ≈ 18 秒')
  assert.equal(imageEtaLabel('1536 长边', 47), '1536 长边 ≈ 47 秒')
})

test('分钟级文案（10 分以上取整，以下保留 0.5）', () => {
  assert.equal(imageEtaLabel('1280 长边', 90), '1280 长边 ≈ 1.5 分')
  assert.equal(imageEtaLabel('1280 长边', 720), '1280 长边 ≈ 12 分')
})

test('无预估数据时只显示档位', () => {
  assert.equal(imageEtaLabel('1280 长边', 0), '1280 长边')
  assert.equal(imageEtaLabel('1280 长边', null), '1280 长边')
  assert.equal(imageEtaLabel('1280 长边', undefined), '1280 长边')
})

test('空 label / 非法秒数不崩', () => {
  assert.equal(imageEtaLabel('', 0), '')
  assert.equal(imageEtaLabel('', 12), '≈ 12 秒')
  assert.equal(imageEtaLabel('1024', -5), '1024')
})
