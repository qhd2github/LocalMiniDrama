import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeVideoAspectRatio,
  resolveVideoAspectRatio,
  applyVideoAspectRatioToPrompt,
} from '../src/utils/videoAspect.js'

test('normalizeVideoAspectRatio accepts supported ratios and treats invalid/empty as follow-project', () => {
  assert.equal(normalizeVideoAspectRatio('9:16'), '9:16')
  assert.equal(normalizeVideoAspectRatio(' 16:9 '), '16:9')
  assert.equal(normalizeVideoAspectRatio(''), '')
  assert.equal(normalizeVideoAspectRatio('follow'), '')
})

test('resolveVideoAspectRatio prefers video override, else follows project', () => {
  assert.equal(resolveVideoAspectRatio('9:16', '16:9'), '9:16')
  assert.equal(resolveVideoAspectRatio('', '16:9'), '16:9')
  assert.equal(resolveVideoAspectRatio('', ''), '16:9')
  assert.equal(resolveVideoAspectRatio('', '4：3'), '4:3')
})

test('applyVideoAspectRatioToPrompt rewrites only VideoRatio tags', () => {
  const src = '场景：柴房。=VideoRatio: 16:9。运镜：push'
  assert.equal(applyVideoAspectRatioToPrompt(src, '9:16'), '场景：柴房。=VideoRatio: 9:16。运镜：push')
  assert.equal(applyVideoAspectRatioToPrompt('=VideoRatio：16:9', '9:16'), '=VideoRatio: 9:16')
  assert.equal(applyVideoAspectRatioToPrompt('没有画幅标签的文案', '9:16'), '没有画幅标签的文案')
  assert.equal(applyVideoAspectRatioToPrompt('', '9:16'), '')
})
