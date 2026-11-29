import test from 'node:test'
import assert from 'node:assert/strict'

import {
  estimateVideoSeconds,
  formatVideoEta,
  videoResolutionLabel,
  detectVideoProfile,
} from '../src/utils/videoEta.js'

const OPTIONS = [
  { label: '480p', value: '480p' },
  { label: '720p', value: '720p' },
  { label: '1080p', value: '1080p' },
]

test('480p/15s ≈ 3.5 分钟（实测 206s）', () => {
  const s = estimateVideoSeconds('480p', 15)
  assert.ok(s >= 180 && s <= 230, `got ${s}`)
})

test('720p/15s ≈ 7~8 分钟', () => {
  const s = estimateVideoSeconds('720p', 15)
  assert.ok(s >= 420 && s <= 520, `got ${s}`)
})

test('1080p/5s ≈ 6 分钟（实测 379s）', () => {
  const s = estimateVideoSeconds('1080p', 5)
  assert.ok(s >= 330 && s <= 400, `got ${s}`)
})

test('1080p/15s 触发显存惩罚 ≈ 30 分钟（实测 ~30min）', () => {
  const s = estimateVideoSeconds('1080p', 15)
  assert.ok(s >= 1500 && s <= 1900, `got ${s}`)
})

test('未知档位 / 非法时长返回 0', () => {
  assert.equal(estimateVideoSeconds('4k', 15), 0)
  assert.equal(estimateVideoSeconds('720p', 0), 0)
  assert.equal(estimateVideoSeconds('720p', null), 0)
})

test('时长翻倍 → 耗时约翻倍（未爆显存区间）', () => {
  const a = estimateVideoSeconds('480p', 5)
  const b = estimateVideoSeconds('480p', 10)
  assert.ok(b / a > 1.8 && b / a < 2.2, `${a} → ${b}`)
})

test('formatVideoEta 文案', () => {
  assert.equal(formatVideoEta(45), '45 秒')
  assert.equal(formatVideoEta(210), '3.5 分')
  assert.equal(formatVideoEta(1718), '29 分')
  assert.equal(formatVideoEta(0), '')
})

test('下拉项文案带预估时间', () => {
  const labels = OPTIONS.map((o) => videoResolutionLabel(o))
  assert.equal(labels.length, 3)
  assert.match(labels[0], /^480p ≈ /)
  assert.match(labels[1], /^720p ≈ /)
  assert.match(labels[2], /^1080p ≈ /)
})

// ── 工作流类型标定（2026-11-28 A/B 实测）─────────────────────────
const U17 = 'U17-MiniMax-H3-latent放大双采8步'
const U01 = 'U01-minimax_h3多图参考生视频加速版'
const G05 = 'G05-图生视频-Wan2.2-LightX2V最强动态'

test('按模型名识别工作流类型', () => {
  assert.equal(detectVideoProfile(U17).key, 'double')
  assert.equal(detectVideoProfile('U24-30秒直出MiniMaxH3双采图音参考生视频V2').key, 'double')
  assert.equal(detectVideoProfile('U30-Minimax-H3-Singularity超双采放大V2').key, 'double')
  assert.equal(detectVideoProfile(U01).key, 'single')
  assert.equal(detectVideoProfile('U02-minimax_h3_图生视频官方无加速版').key, 'single')
  assert.equal(detectVideoProfile(G05).key, 'wan')
  assert.equal(detectVideoProfile('').key, 'single')
})

test('双采实测标定：U17 720p/5s ≈ 535s（实测 535s）', () => {
  const s = estimateVideoSeconds('720p', 5, U17)
  assert.ok(s >= 480 && s <= 590, `got ${s}`)
})

test('双采外推：U17 720p/15s ≈ 27 分（实测外推 ~26.6 分）', () => {
  const s = estimateVideoSeconds('720p', 15, U17)
  assert.ok(s >= 1500 && s <= 1700, `got ${s}`)
  assert.equal(formatVideoEta(s), '27 分')
})

test('双采比单采慢约 3.5 倍（同档同长）', () => {
  const a = estimateVideoSeconds('720p', 10, U01)
  const b = estimateVideoSeconds('720p', 10, U17)
  assert.ok(b / a > 3 && b / a < 4, `single=${a} double=${b}`)
})

test('Wan2.2 标定：480p/15s ≈ 165s（实测 165s）', () => {
  const s = estimateVideoSeconds('480p', 15, G05)
  assert.ok(s >= 140 && s <= 190, `got ${s}`)
})

test('双采不吃显存惩罚（首采分辨率低）', () => {
  const single = estimateVideoSeconds('1080p', 15, U01)
  const double = estimateVideoSeconds('1080p', 15, U17)
  // 单采 1080p/15s 有 ×1.7 惩罚：1.4*722*1.7≈1718；双采：4.9*722≈3538（无额外惩罚）
  assert.ok(single < 1800, `single=${single}`)
  assert.ok(double > 3400 && double < 3700, `double=${double}`)
})

test('下拉文案随模型变化（双采显示更长耗时）', () => {
  const opt = { label: '720p', value: '720p' }
  const single = videoResolutionLabel(opt, 15, U01)
  const double = videoResolutionLabel(opt, 15, U17)
  assert.match(single, /^720p ≈ /)
  assert.match(double, /^720p ≈ /)
  assert.notEqual(single, double)
})
