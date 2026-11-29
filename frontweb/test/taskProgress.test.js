import test from 'node:test'
import assert from 'node:assert/strict'

import { taskProgressPercent, isQueuedProgress, QUEUED_PROGRESS } from '../src/utils/taskProgress.js'

test('排队中（-1）返回 null → 不画进度条', () => {
  assert.equal(QUEUED_PROGRESS, -1)
  assert.equal(taskProgressPercent(-1), null)
  assert.equal(isQueuedProgress(-1), true)
})

test('0 表示「在跑但没百分比」→ 0（画流动条）', () => {
  assert.equal(taskProgressPercent(0), 0)
  assert.equal(isQueuedProgress(0), false)
})

test('正常百分比取整并钳制到 0~100', () => {
  assert.equal(taskProgressPercent(42.4), 42)
  assert.equal(taskProgressPercent(42.6), 43)
  assert.equal(taskProgressPercent(150), 100)
})

test('null / undefined / NaN / 字符串 → null', () => {
  assert.equal(taskProgressPercent(null), null)
  assert.equal(taskProgressPercent(undefined), null)
  assert.equal(taskProgressPercent(NaN), null)
  assert.equal(taskProgressPercent('50'), null)
})
