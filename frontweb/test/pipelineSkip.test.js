import test from 'node:test'
import assert from 'node:assert/strict'

import {
  analyzeSkipStoryboardImage,
  skipStoryboardImageStepText,
  skipStoryboardImageWarning,
} from '../src/utils/pipelineSkip.js'

const boards = [
  { id: 1, universal: true, image: false },
  { id: 2, universal: false, image: true },
  { id: 3, universal: false, image: false },
  { id: 4, universal: false, image: false },
]

const opts = {
  isUniversal: (sb) => !!sb.universal,
  hasFrameImage: (sb) => !!sb.image,
}

test('统计全能模式 / 经典有图 / 经典无图 三类分镜', () => {
  assert.deepEqual(analyzeSkipStoryboardImage(boards, opts), {
    total: 4,
    universal: 1,
    classicWithImage: 1,
    classicWithoutImage: 2,
    canGenerateVideo: 2,
    blocked: 2,
  })
})

test('空列表 / 非数组输入返回全 0', () => {
  const zero = {
    total: 0,
    universal: 0,
    classicWithImage: 0,
    classicWithoutImage: 0,
    canGenerateVideo: 0,
    blocked: 0,
  }
  assert.deepEqual(analyzeSkipStoryboardImage([], opts), zero)
  assert.deepEqual(analyzeSkipStoryboardImage(null, opts), zero)
  assert.deepEqual(analyzeSkipStoryboardImage([{ id: 1 }], {}), {
    total: 1,
    universal: 0,
    classicWithImage: 0,
    classicWithoutImage: 1,
    canGenerateVideo: 0,
    blocked: 1,
  })
})

test('全能模式分镜不需要分镜图，不会被算作 blocked', () => {
  const out = analyzeSkipStoryboardImage([{ id: 1, universal: true, image: false }], opts)
  assert.equal(out.blocked, 0)
  assert.equal(out.canGenerateVideo, 1)
})

test('全部有图时不给提示', () => {
  const ok = analyzeSkipStoryboardImage(
    [{ id: 1, universal: false, image: true }],
    opts
  )
  assert.equal(skipStoryboardImageWarning(ok), '')
  assert.equal(skipStoryboardImageWarning(null), '')
})

test('存在无图分镜时给出数量提示', () => {
  const out = analyzeSkipStoryboardImage(boards, opts)
  assert.match(skipStoryboardImageWarning(out), /^2 个分镜没有首帧图/)
})

test('步骤文案带可生成视频的分镜数量', () => {
  const out = analyzeSkipStoryboardImage(boards, opts)
  assert.equal(skipStoryboardImageStepText(out), '已跳过分镜图（可生成视频的分镜：2/4）')
  assert.equal(skipStoryboardImageStepText(null), '已跳过分镜图（可生成视频的分镜：0/0）')
})
