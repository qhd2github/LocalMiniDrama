import test from 'node:test'
import assert from 'node:assert/strict'

import {
  canUseUniversalOmniForSelectedModel,
  canUseUniversalOmniVideoApi,
  checkUniversalRefCount,
  extractUniversalRefIndexes,
  isSeedance2VideoModel,
  parseAiConfigSettings,
  videoModelNameFromAiConfig,
} from '../src/utils/videoOmniSupport.js'

test('videoModelNameFromAiConfig prefers default_model then first model', () => {
  assert.equal(videoModelNameFromAiConfig({ default_model: 'a' }), 'a')
  assert.equal(videoModelNameFromAiConfig({ model: ['b', 'c'] }), 'b')
  assert.equal(videoModelNameFromAiConfig({ model: 'd' }), 'd')
  assert.equal(videoModelNameFromAiConfig(null), '')
})

test('parseAiConfigSettings handles object, JSON string and invalid JSON', () => {
  assert.deepEqual(parseAiConfigSettings({ settings: { supports_universal_omni: true } }), {
    supports_universal_omni: true,
  })
  assert.deepEqual(parseAiConfigSettings({ settings: '{"supports_universal_omni":1}' }), {
    supports_universal_omni: 1,
  })
  assert.deepEqual(parseAiConfigSettings({ settings: 'not-json' }), {})
  assert.deepEqual(parseAiConfigSettings({}), {})
})

test('isSeedance2VideoModel recognizes 2.x official names and gateway aliases', () => {
  assert.equal(isSeedance2VideoModel('Doubao-Seedance-2.5 260628'), true)
  assert.equal(isSeedance2VideoModel('doubao-seedance-2-0-250528'), true)
  assert.equal(isSeedance2VideoModel('jimeng-video-seedance-2.0'), true)
  assert.equal(isSeedance2VideoModel('mingiz-sd2'), true)
  assert.equal(isSeedance2VideoModel(''), false)
})

test('ComfyUI + MiniMax H3 默认模型可走全能多图参考', () => {
  const base = { provider: 'comfyui', api_protocol: 'comfyui' }
  assert.equal(canUseUniversalOmniVideoApi({ ...base, default_model: 'U01-minimax_h3多图参考生视频加速版' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ ...base, model: ['U06-minimax_h3_多图参考生视频V9'] }), true)
  // 非 H3 的 ComfyUI 工作流（Wan）不走 omni 顺序
  assert.equal(canUseUniversalOmniVideoApi({ ...base, default_model: 'G05-图生视频-Wan2.2-LightX2V最强动态' }), false)
})

test('全能判定以本镜选中的模型为准，不看配置默认模型', () => {
  const cfg = {
    provider: 'comfyui',
    api_protocol: 'comfyui',
    default_model: 'G05-图生视频-Wan2.2-LightX2V最强动态',
  }
  // 下拉选了 H3 → 应走多图参考，不降级
  assert.equal(canUseUniversalOmniForSelectedModel(cfg, 'U01-minimax_h3多图参考生视频加速版'), true)
  // 选了 Wan → 应降级
  assert.equal(canUseUniversalOmniForSelectedModel(cfg, 'G05-图生视频-Wan2.2-LightX2V最强动态'), false)
  // 没选模型时回落到配置默认模型
  assert.equal(canUseUniversalOmniForSelectedModel({ ...cfg, default_model: 'U02-minimax_h3_图生视频' }, ''), true)
  assert.equal(canUseUniversalOmniForSelectedModel(null, 'U01-minimax_h3多图参考生视频加速版'), false)
})

test('isSeedance2VideoModel rejects 1.x models', () => {
  assert.equal(isSeedance2VideoModel('doubao-seedance-1-5-pro'), false)
  assert.equal(isSeedance2VideoModel('doubao-seedance-1-0-pro-keep'), false)
})

test('Seedance 2.x on classic volcengine protocol is omni-capable (issue #49)', () => {
  const cfg = {
    provider: 'volcengine',
    api_protocol: 'volcengine',
    model: ['doubao-seedance-2.5-260628'],
    default_model: 'doubao-seedance-2.5-260628',
  }
  assert.equal(canUseUniversalOmniVideoApi(cfg), true)
})

test('kling_omni / volcengine_omni / agnes / cheap_seedance2 stay omni-capable', () => {
  assert.equal(canUseUniversalOmniVideoApi({ api_protocol: 'kling_omni' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ api_protocol: 'volcengine_omni' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'agnes', model: 'agnes-video-v2.0' }), true)
  assert.equal(
    canUseUniversalOmniVideoApi({ provider: 'cheap_seedance2', model: 'wb-seedance-2-fast' }),
    true
  )
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'openai', model: 'yk-seedance-mini' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'openai', model: 'mb-minimax-h3-f-fast-480p' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'openai', model: 'doubao-seedance-2-0-mini-480p' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'openai', model: 'seedance2.5-full-480p' }), true)
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'openai', model: 'mb-seedance2.5-480p' }), true)
})

test('explicit supports_universal_omni setting still enables omni', () => {
  const cfg = { provider: 'openai', model: 'sora-2', settings: '{"supports_universal_omni":true}' }
  assert.equal(canUseUniversalOmniVideoApi(cfg), true)
})

test('non omni-capable models without opt-in are rejected', () => {
  assert.equal(canUseUniversalOmniVideoApi({ provider: 'openai', model: 'sora-2' }), false)
  assert.equal(
    canUseUniversalOmniVideoApi({
      provider: 'volcengine',
      api_protocol: 'volcengine',
      model: 'doubao-seedance-1-5-pro',
    }),
    false
  )
  assert.equal(canUseUniversalOmniVideoApi(null), false)
})

test('@图片N 引用数量与参考图槽位不一致时应阻止生成', () => {
  assert.deepEqual(extractUniversalRefIndexes('@图片1 场景，@图片3 铅笔，@图片1 重复'), [1, 3])
  const ok = checkUniversalRefCount('@图片1 与 @图片2', 2)
  assert.equal(ok.ok, true)
  const bad = checkUniversalRefCount('@图片1 场景，@图片3 铅笔', 2)
  assert.equal(bad.ok, false)
  assert.match(bad.error, /@图片3/)
  assert.match(bad.error, /只提交了 2 张参考图/)
  // 报错要列出实际槽位，用户才知道 @图片3 该是什么
  const withLabels = checkUniversalRefCount('@图片3 铅笔', 2, ['上一镜画面「布局参考」', '场景「院子」'])
  assert.equal(withLabels.ok, false)
  assert.match(withLabels.error, /@图片1=上一镜画面「布局参考」/)
  assert.match(withLabels.error, /@图片2=场景「院子」/)
  assert.match(withLabels.error, /打开「参考上一分镜画面」/)
  // 没有任何 @图片N 时不拦截
  assert.equal(checkUniversalRefCount('普通文案', 0).ok, true)
  // 但全能格式的文案完全没有 @图片N 必须拦截（复制丢 chip 后不能静默提交）
  const universalWithoutRefs = [
    '画面风格和类型: 真人写实',
    '生成一个由以下1个分镜组成的视频。',
    '分镜1： 4秒: 她看向门口。无对白。',
  ].join('\n')
  const emptyWithSlots = checkUniversalRefCount(universalWithoutRefs, 2, ['场景「柴房」', '角色「柳氏」'])
  assert.equal(emptyWithSlots.ok, false)
  assert.match(emptyWithSlots.error, /没有引用任何 @图片N/)
  assert.match(emptyWithSlots.error, /@图片1=场景「柴房」/)
  // 经典视频提示词兜底（不是全能片段格式）不带 @图片N 是合法的
  assert.equal(checkUniversalRefCount('场景：柴房。镜头标题：推门而入。', 2).ok, true)
})
