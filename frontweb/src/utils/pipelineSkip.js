/**
 * 一键全流程「跳过分镜图」的影响分析。
 *
 * 分镜图不是必经步骤，但分镜视频对图片的依赖不一样：
 * - 全能模式（universal / omni）：视频只用参考图（角色 / 场景），不需要分镜图；
 * - 经典模式：必须有首帧图（分镜图或 composed_image），没有图就没法提交视频。
 *
 * 这里只做纯计算，便于单测；调用方负责把 isUniversal / hasFrameImage 传进来。
 */

/**
 * @param {Array} boards 分镜列表
 * @param {{isUniversal?: (sb:any)=>boolean, hasFrameImage?: (sb:any)=>boolean}} predicators
 * @returns {{total:number, universal:number, classicWithImage:number, classicWithoutImage:number, canGenerateVideo:number, blocked:number}}
 */
export function analyzeSkipStoryboardImage(boards, { isUniversal, hasFrameImage } = {}) {
  const list = Array.isArray(boards) ? boards : []
  const universalOf = typeof isUniversal === 'function' ? isUniversal : () => false
  const hasImageOf = typeof hasFrameImage === 'function' ? hasFrameImage : () => false
  let universal = 0
  let classicWithImage = 0
  let classicWithoutImage = 0
  for (const sb of list) {
    if (universalOf(sb)) universal += 1
    else if (hasImageOf(sb)) classicWithImage += 1
    else classicWithoutImage += 1
  }
  return {
    total: list.length,
    universal,
    classicWithImage,
    classicWithoutImage,
    canGenerateVideo: universal + classicWithImage,
    blocked: classicWithoutImage,
  }
}

/** 跳过分镜图后会被跳过的镜头提示；无需提示时返回空串 */
export function skipStoryboardImageWarning(impact) {
  const blocked = Number(impact && impact.blocked) || 0
  if (blocked <= 0) return ''
  return `${blocked} 个分镜没有首帧图且不是全能模式，跳过分镜图后这些镜头不会生成视频`
}

/** 流水线步骤状态文案 */
export function skipStoryboardImageStepText(impact) {
  const total = Number(impact && impact.total) || 0
  const can = Number(impact && impact.canGenerateVideo) || 0
  return `已跳过分镜图（可生成视频的分镜：${can}/${total}）`
}
