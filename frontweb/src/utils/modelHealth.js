/**
 * ComfyUI 工作流健康状态 → 生成入口「模型」下拉的可用性提示（P0）
 *
 * 后端 `comfy_workflows.health_status` 取值：
 *   ok      → 节点与模型都齐（可用）
 *   missing → 缺自定义节点或权重文件（一定跑不起来）
 *   invalid → 工作流本身非法 / 必填项缺失
 *   unknown → 尚未体检（不阻止选择）
 *   空      → 不是 ComfyUI 注册工作流（本地模型名等），按可用处理，避免误伤其他引擎
 */

const UNUSABLE_STATUSES = new Set(['missing', 'invalid']);

/** @returns {Record<string, string>} 模型名 → health_status */
export function buildModelHealthMap(workflows) {
  const out = {}
  const list = Array.isArray(workflows) ? workflows : []
  for (const wf of list) {
    const name = String(wf?.name || '').trim()
    const status = String(wf?.health_status || '').trim().toLowerCase()
    if (!name || !status) continue
    out[name] = status
  }
  return out
}

export function modelHealthStatus(healthMap, model) {
  const name = String(model || '').trim()
  if (!name || !healthMap) return ''
  return healthMap[name] || ''
}

/** 缺节点/模型、工作流非法 → 不能选；未体检或非 ComfyUI 模型 → 可以选 */
export function isModelUnusable(healthMap, model) {
  return UNUSABLE_STATUSES.has(modelHealthStatus(healthMap, model))
}

export function modelHealthTag(status) {
  const s = String(status || '').trim().toLowerCase()
  if (s === 'missing') return '缺节点/模型'
  if (s === 'invalid') return '不可用'
  return ''
}

/** 下拉标签：默认模型加（默认），不可用的模型追加原因 */
export function modelOptionLabel(model, isDefault, healthMap) {
  const name = String(model == null ? '' : model)
  const tag = modelHealthTag(modelHealthStatus(healthMap, name))
  const suffix = tag ? `（${tag}）` : ''
  return `${name}${isDefault ? '（默认）' : ''}${suffix}`
}

/** 当前选择（或默认模型）不可用时的提示文案 */
export function unusableModelHint(healthMap, model) {
  const status = modelHealthStatus(healthMap, model)
  const tag = modelHealthTag(status)
  if (!tag) return ''
  return `模型「${model}」${tag}，生成会失败，请先在「AI 配置 → ComfyUI 工作流」体检或换模型`
}
