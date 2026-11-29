/**
 * 图片生成耗时文案（纯函数，便于单测）
 *
 * 预估数据来自后端 `GET /images/estimate`：本机 `image_generations` 的
 * created_at→completed_at 实测中位数（同模型、同尺寸；无同尺寸样本时按像素比缩放）。
 * 前端只负责拼文案，不做任何估算。
 */

/**
 * 把耗时拼到分辨率档位后面：`1280 长边 ≈ 18 秒`
 * @param {string} label 档位文案，如 '1280 长边'
 * @param {number} seconds 预估秒数（0/空 → 不加后缀）
 */
export function imageEtaLabel(label, seconds) {
  const text = String(label || '')
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  if (!s) return text
  const eta = s < 60 ? `${s} 秒` : `${s >= 600 ? Math.round(s / 60) : Math.round((s / 60) * 2) / 2} 分`
  return text ? `${text} ≈ ${eta}` : `≈ ${eta}`
}
