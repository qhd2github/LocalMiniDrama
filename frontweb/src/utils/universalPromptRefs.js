/**
 * 全能提示词参考图编号修复。
 *
 * 分镜生成时写的 universal_segment_text 可能还没有「上一镜画面」槽位；
 * 之后自动补上布局参考图后，@图片N 整体后移一位，需要同步把文案里的编号也后移。
 * 这里只做确定性的「补上衔接首帧后 +1」修复，不改写文案内容。
 */

function slotKind(slot) {
  return String(slot?.kind || '')
}

function slotNumber(slot) {
  const n = Number(slot?.index ?? slot?.num)
  return Number.isFinite(n) ? n : null
}

function findSlot(slots, kind) {
  const target = Array.isArray(slots) ? slots : []
  return target.find((s) => slotKind(s) === kind) || null
}

function isBridgeSlot(slot) {
  return slotKind(slot) === 'bridge' || slotKind(slot) === '衔接首帧'
}

function isSceneSlot(slot) {
  return slotKind(slot) === 'scene' || slotKind(slot) === '场景'
}

function isCharacterSlot(slot) {
  return slotKind(slot) === 'character' || slotKind(slot) === '角色'
}

/**
 * 探测：当前文案是不是在「还没有布局参考图」时生成的。
 * 返回 1 表示所有 @图片N 都需要 +1；0 表示当前编号看起来已对齐；null 表示无法判断。
 *
 * @param {Array<{index?:number,num?:number,kind?:string}>} slots
 * @param {string} text
 * @returns {0|1|null}
 */
export function detectBridgeReferenceShift(slots, text) {
  const list = Array.isArray(slots) ? slots : []
  const src = String(text || '')
  if (!src || !list.some(isBridgeSlot)) return 0

  const scene = findSlot(list, 'scene') || list.find(isSceneSlot) || null
  if (scene) {
    const sceneNum = slotNumber(scene)
    const m = src.match(/环境[^\n。；;]*?参考\s*@\s*图\s*片\s*(\d+)/)
    if (sceneNum != null && m) {
      const diff = sceneNum - Number(m[1])
      if (diff === 1) return 1
      if (diff === 0) return 0
      return null
    }
  }

  const character = list.find(isCharacterSlot) || null
  if (character) {
    const charNum = slotNumber(character)
    const m = src.match(/人物[^\n。；;]*?从\s*@\s*图\s*片\s*(\d+)\s*起/)
    if (charNum != null && m) {
      const diff = charNum - Number(m[1])
      if (diff === 1) return 1
      if (diff === 0) return 0
      return null
    }
  }

  return null
}

/**
 * 把所有 `@图片N` 的编号整体平移（保留 @图片N 格式）。
 * @param {string} text
 * @param {number} offset
 * @returns {string}
 */
export function shiftImageReferences(text, offset) {
  const src = String(text || '')
  const delta = Number(offset) || 0
  if (!src || !delta) return src
  let invalid = false
  const out = src.replace(/@\s*图\s*片\s*(\d+)/g, (match, num) => {
    const next = Number(num) + delta
    if (!Number.isFinite(next) || next < 1) {
      invalid = true
      return match
    }
    return `@图片${next}`
  })
  return invalid ? src : out
}
