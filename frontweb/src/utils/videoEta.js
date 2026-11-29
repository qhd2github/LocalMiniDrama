/**
 * 分镜视频生成耗时预估（纯函数，便于单测）
 *
 * 标定来源：本地 ComfyUI · /history 的 execution_start→success 实测（单条、非并发）：
 * | 工作流类型 | 档位 | 时长 | 实测 |
 * |---|---|---|---|
 * | 单采 10 步（U01 加速版） | 480p | 15s | 425s |
 * | 单采 10 步（U01 加速版） | 720p | 15s | 547s |
 * | 单采 10 步（U01 加速版） | 1080p | 5s | 384s |
 * | 单采 10 步（U01 加速版） | 1080p | 15s | ~1780s（显存换页掉速） |
 * | **双采 latent 放大（U17）** | 720p | 5s | **535s** |
 * | Wan2.2（G05） | 480p | 15s | 165s |
 *
 * 模型：耗时 ≈ k × (百万像素 × 帧数)，帧数 ≈ 时长×24+1，k 按工作流类型标定
 * （双采要多跑一遍「latent 上采样 + 精修」，k 约为单采的 3.5 倍）。
 * 单采在 1080p 长镜头会撞显存边界，额外乘 1.7 惩罚（双采首采分辨率低，不吃这个惩罚）。
 */

/** 分辨率档位 → H3 采样百万像素（与后端 videoClient.h3MegapixelsForResolution 一致） */
export const VIDEO_RESOLUTION_MEGAPIXELS = { '480p': 0.4, '720p': 0.9, '1080p': 2.0, '2160p': 8.3 }

/**
 * 工作流类型的耗时系数（秒 / 百万像素·帧）
 * - single：单采（U01/U02/U03/U06、U08 等，20 步以内一次采样）
 * - double：latent 双采（U17/U24/U25/U30、名字带「双采/放大」），首采低分辨率 + latent 上采样 + 精修
 * - wan：Wan2.2 LightX2V 系列（比 H3 快得多）
 */
const PROFILES = [
  { key: 'double', match: /(双采|latent\s*放大|超双采|U17|U24|U25|U30)/i, secondsPerMpFrame: 4.9, vramPenalty: false },
  { key: 'wan', match: /(Wan2\.?2|G0[156]-)/i, secondsPerMpFrame: 1.1, vramPenalty: false },
  { key: 'single', match: /.*/, secondsPerMpFrame: 1.4, vramPenalty: true },
]

const VRAM_PRESSURE_MP_FRAMES = 500
const VRAM_PRESSURE_FACTOR = 1.7

/**
 * 按模型名判断工作流类型
 * @param {string} model 模型/工作流名，如 'U17-MiniMax-H3-latent放大双采8步'
 * @returns {{key:string, secondsPerMpFrame:number, vramPenalty:boolean}}
 */
export function detectVideoProfile(model) {
  const name = String(model || '')
  return PROFILES.find((p) => p.match.test(name)) || PROFILES[PROFILES.length - 1]
}

/**
 * 预估单条分镜视频的生成耗时（秒）。
 * @param {string} resolution 480p / 720p / 1080p
 * @param {number} durationSec 镜头时长（秒）
 * @param {string} [model] 模型名（决定双采/单采/Wan 系数）；不传按单采
 * @returns {number} 秒；无法预估返回 0
 */
export function estimateVideoSeconds(resolution, durationSec = 15, model = '') {
  const mp = VIDEO_RESOLUTION_MEGAPIXELS[String(resolution || '').toLowerCase().trim()]
  const dur = Number(durationSec)
  if (!mp || !Number.isFinite(dur) || dur <= 0) return 0
  const frames = dur * 24 + 1
  const mpFrames = mp * frames
  const profile = detectVideoProfile(model)
  const factor = profile.vramPenalty && mpFrames > VRAM_PRESSURE_MP_FRAMES ? VRAM_PRESSURE_FACTOR : 1
  return Math.round(mpFrames * profile.secondsPerMpFrame * factor)
}

/** 秒 → 简短文案：45 秒 / 3.5 分 / 29 分 */
export function formatVideoEta(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  if (!s) return ''
  if (s < 60) return `${s} 秒`
  const min = s / 60
  const rounded = min >= 10 ? Math.round(min) : Math.round(min * 2) / 2
  return `${rounded} 分`
}

/**
 * 分辨率下拉项文案：`720p ≈ 8 分`
 * @param {{label?:string,value:string}} option
 * @param {number} durationSec 估算所用镜头时长（默认 15 秒）
 * @param {string} [model] 模型名（双采会明显更慢）
 */
export function videoResolutionLabel(option, durationSec = 15, model = '') {
  const label = option && option.label ? option.label : ''
  const eta = formatVideoEta(estimateVideoSeconds(option && option.value, durationSec, model))
  return eta ? `${label} ≈ ${eta}` : label
}
