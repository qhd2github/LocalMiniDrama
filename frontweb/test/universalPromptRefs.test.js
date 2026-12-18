import test from 'node:test'
import assert from 'node:assert/strict'

import {
  detectBridgeReferenceShift,
  shiftImageReferences,
} from '../src/utils/universalPromptRefs.js'

const withBridge = [
  { index: 1, kind: 'bridge', name: '布局参考' },
  { index: 2, kind: 'scene', name: '晋国街头' },
  { index: 3, kind: 'character', name: '老贼' },
]

test('补上上一镜布局参考后，旧的 @图片1 文案需要整体后移一位', () => {
  const oldText = [
    '画面风格和类型: 中国历史古装剧风格, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '环境、光影与陈设定性参考 @图片1。若 @图片1 为宫格或多画面拼图，禁止成片复刻其分格。',
    '分镜1： 4秒: 跟拍接，中景，几名抬着木箱的人自画面左侧半身入画。无对白。',
  ].join('\n')
  assert.equal(detectBridgeReferenceShift(withBridge, oldText), 1)
  const next = shiftImageReferences(oldText, 1)
  assert.match(next, /环境、光影与陈设定性参考 @图片2。/)
  assert.match(next, /若 @图片2 为宫格/)
  assert.doesNotMatch(next, /@图片1/)
})

test('已按布局参考排好序的 @图片2 文案不应再次漂移', () => {
  const goodText = '环境、光影与陈设定性参考 @图片2。\n分镜1：定镜。'
  assert.equal(detectBridgeReferenceShift(withBridge, goodText), 0)
  assert.equal(shiftImageReferences(goodText, 0), goodText)
})

test('没有布局参考槽位时不做后移', () => {
  const noBridge = [
    { index: 1, kind: 'scene', name: '晋国街头' },
    { index: 2, kind: 'character', name: '老贼' },
  ]
  assert.equal(detectBridgeReferenceShift(noBridge, '环境、光影与陈设参考 @图片1。'), 0)
})

test('没有环境参考时，用人物参考位置识别同样的 +1 漂移', () => {
  const text = '人物从 @图片2 起进入画面；角色 @图片2 的老贼蹲在墙根。'
  assert.equal(detectBridgeReferenceShift(withBridge, text), 1)
  const next = shiftImageReferences(text, 1)
  assert.match(next, /人物从 @图片3 起/)
  assert.match(next, /@图片3 的老贼/)
})

test('编号与槽位不是简单差一位时不瞎改', () => {
  const text = '环境、光影与陈设参考 @图片3。'
  assert.equal(detectBridgeReferenceShift(withBridge, text), null)
})
