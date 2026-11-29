import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildModelHealthMap,
  isModelUnusable,
  modelHealthStatus,
  modelHealthTag,
  modelOptionLabel,
  unusableModelHint,
} from '../src/utils/modelHealth.js'

const workflows = [
  { name: 'juggernaut-xl-t2i', health_status: 'ok' },
  { name: 'T01-Krea2', health_status: 'missing' },
  { name: 'broken-wf', health_status: 'INVALID' },
  { name: 'untested', health_status: null },
  { name: '', health_status: 'ok' },
]

test('buildModelHealthMap 只收有名称且有状态的条目', () => {
  assert.deepEqual(buildModelHealthMap(workflows), {
    'juggernaut-xl-t2i': 'ok',
    'T01-Krea2': 'missing',
    'broken-wf': 'invalid',
  })
  assert.deepEqual(buildModelHealthMap(null), {})
})

test('modelHealthStatus 对未知模型返回空串', () => {
  const map = buildModelHealthMap(workflows)
  assert.equal(modelHealthStatus(map, 'juggernaut-xl-t2i'), 'ok')
  assert.equal(modelHealthStatus(map, 'gpt-image-1'), '')
  assert.equal(modelHealthStatus(map, ''), '')
  assert.equal(modelHealthStatus(null, 'juggernaut-xl-t2i'), '')
})

test('isModelUnusable 只拦 missing/invalid，不误伤其他引擎模型与未体检工作流', () => {
  const map = buildModelHealthMap(workflows)
  assert.equal(isModelUnusable(map, 'T01-Krea2'), true)
  assert.equal(isModelUnusable(map, 'broken-wf'), true)
  assert.equal(isModelUnusable(map, 'juggernaut-xl-t2i'), false)
  assert.equal(isModelUnusable(map, 'untested'), false)
  assert.equal(isModelUnusable(map, 'gpt-image-1'), false)
})

test('modelHealthTag 生成中文原因', () => {
  assert.equal(modelHealthTag('missing'), '缺节点/模型')
  assert.equal(modelHealthTag('invalid'), '不可用')
  assert.equal(modelHealthTag('ok'), '')
  assert.equal(modelHealthTag(''), '')
})

test('modelOptionLabel 组合默认标记与不可用原因', () => {
  const map = buildModelHealthMap(workflows)
  assert.equal(modelOptionLabel('juggernaut-xl-t2i', true, map), 'juggernaut-xl-t2i（默认）')
  assert.equal(modelOptionLabel('T01-Krea2', false, map), 'T01-Krea2（缺节点/模型）')
  assert.equal(modelOptionLabel('T01-Krea2', true, map), 'T01-Krea2（默认）（缺节点/模型）')
  assert.equal(modelOptionLabel('gpt-image-1', false, map), 'gpt-image-1')
})

test('unusableModelHint 仅对不可用模型给出提示', () => {
  const map = buildModelHealthMap(workflows)
  assert.match(unusableModelHint(map, 'T01-Krea2'), /缺节点\/模型/)
  assert.equal(unusableModelHint(map, 'juggernaut-xl-t2i'), '')
  assert.equal(unusableModelHint(map, 'gpt-image-1'), '')
})
