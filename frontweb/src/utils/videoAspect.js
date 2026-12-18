/** 视频可覆盖画幅：'' = 跟随项目画幅 */
export const VIDEO_ASPECT_RATIO_VALUES = ['', '16:9', '9:16', '3:4', '1:1', '4:3', '21:9']

/** 规范化视频画幅设置；未知值按「跟随项目」处理 */
export function normalizeVideoAspectRatio(value) {
  const v = String(value || '').trim()
  return VIDEO_ASPECT_RATIO_VALUES.includes(v) ? v : ''
}

/** 视频实际使用的画幅：独立设置优先，空值跟随项目，最后兜底 16:9 */
export function resolveVideoAspectRatio(override, projectAspectRatio) {
  const own = normalizeVideoAspectRatio(override)
  if (own) return own
  const project = String(projectAspectRatio || '').trim()
  return /^\d+\s*[:：]\s*\d+$/.test(project) ? project.replace(/\s+/g, '').replace('：', ':') : '16:9'
}

/**
 * 分镜文案里的 =VideoRatio 可能是在旧画幅下生成的；
 * 视频提交前统一改成视频实际画幅，只改这一个技术标签，不动其它文案。
 */
export function applyVideoAspectRatioToPrompt(prompt, ratio) {
  const text = String(prompt || '')
  const target = String(ratio || '').trim().replace(/\s+/g, '').replace('：', ':')
  if (!text || !/^\d+:\d+$/.test(target)) return text
  return text.replace(/=\s*VideoRatio\s*[:：]\s*\d+\s*[:：]\s*\d+/gi, `=VideoRatio: ${target}`)
}
