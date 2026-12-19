/**
 * 全能分镜生视频的多图参考能力判定（前端侧，与后端 videoClient.shouldUseVolcOmniMultiReference 对齐）。
 * 从 views/FilmCreate.vue 抽离，便于 node --test 直接单测。
 */

export function videoModelNameFromAiConfig(cfg) {
  if (!cfg) return ''
  const dm = (cfg.default_model || '').toString().trim()
  if (dm) return dm
  const m = cfg.model
  if (Array.isArray(m) && m.length) return String(m[0]).trim()
  return String(m || '').trim()
}

/**
 * Seedance 2.x 家族模型名判定（与后端 videoClient.isSeedance2FamilyModel 对齐）。
 * 含官方 doubao-seedance-2-0-* / doubao-seedance-2.5-260628 / jimeng-video-seedance-2.0，
 * 以及中转别名 mingiz-sd2、*-sd2 等。
 */
export function isSeedance2VideoModel(modelName) {
  const m = String(modelName || '').toLowerCase().trim()
  if (!m) return false
  if (/seedance[-_]?2|seedance2/.test(m)) return true
  if (/2[-_]0[-_]/.test(m)) return true
  // 网关别名：mingiz-sd2、foo_sd2、sd2-bar
  if (/(^|[-_./])sd2($|[-_./])/.test(m)) return true
  return false
}

export function parseAiConfigSettings(cfg) {
  if (!cfg?.settings) return {}
  if (typeof cfg.settings === 'object') return cfg.settings
  try {
    const parsed = JSON.parse(cfg.settings)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (_) {
    return {}
  }
}

/**
 * 全能分镜 + 当前视频配置是否可走多图参考
 * （可灵 Omni、火山 Seedance 2.x / 全能、Agnes、低价 Seedance2、显式勾选等）。
 */
export function canUseUniversalOmniVideoApi(cfg) {
  if (!cfg) return false
  const proto = String(cfg.api_protocol || '').toLowerCase()
  const provider = String(cfg.provider || '').toLowerCase()
  const model = videoModelNameFromAiConfig(cfg).toLowerCase()
  if (proto === 'kling_omni') return true
  // 选了 volcengine_omni 即表示走多图参考；模型名可能是 996 等网关别名（如 mingiz-sd2），勿再按 seedance 字样拦截
  if (proto === 'volcengine_omni') return true
  if (proto === 'agnes' || provider === 'agnes' || /agnes-video/.test(model)) {
    return true
  }
  // ComfyUI + MiniMax H3 参考工作流：多图参考（后端注入 ref_image_0..N），同样按 omni 顺序发参考图
  if (proto === 'comfyui' && /(minimax|h3)/i.test(model)) return true
  // 低价 Seedance2（ohmybb）：厂商预设全部支持全能多图（2.5 最多 30 张，其余最多 9 张）
  if (provider === 'cheap_seedance2' || /^wb-seedance-2/.test(model) || /^yk-seedance/.test(model) || /^mb-minimax[-_]?h3/.test(model) || model === 'doubao-seedance-2-0-mini-480p' || model === 'seedance2.5-full-480p' || model === 'mb-seedance2.5-480p') return true
  // Seedance 2.x 家族（含 doubao-seedance-2.5-260628 等新版本）本身支持多图参考，
  // 配置常走标准「火山引擎」协议，不能再误判为不支持而降级（issue #49）
  if (isSeedance2VideoModel(model)) return true
  // AI 配置中显式勾选「确认支持全能模式」
  const s = parseAiConfigSettings(cfg)
  if (s.supports_universal_omni === true || s.supports_universal_omni === 1 || s.supports_universal_omni === 'true') {
    return true
  }
  return false
}

/**
 * 按「本镜实际选中的模型」判定多图参考能力：
 * 配置默认模型是 Wan、但下拉选了 H3 时不能误报降级；反之选了 Wan 也不能放过。
 */
export function canUseUniversalOmniForSelectedModel(cfg, selectedModel) {
  if (!cfg) return false
  const m = String(selectedModel || '').trim()
  return canUseUniversalOmniVideoApi(m ? { ...cfg, default_model: m } : cfg)
}

/** 提取全能文案里的 @图片N 序号（去重升序） */
export function extractUniversalRefIndexes(text) {
  const idx = Array.from(String(text || '').matchAll(/@\s*图\s*片\s*(\d+)/g)).map((m) => Number(m[1]))
  return Array.from(new Set(idx.filter((n) => Number.isFinite(n) && n > 0))).sort((a, b) => a - b)
}

/** 是否像「全能片段描述」格式（而不是经典 video_prompt 兜底） */
export function looksLikeUniversalSegmentText(text) {
  const s = String(text || '')
  return /(?:^|\n)\s*画面风格和类型\s*[:：]/.test(s)
    || /生成一个由以下\s*\d+\s*个分镜组成的视频/.test(s)
}

/**
 * 校验「全能文案引用的 @图片N」与「实际参考图槽位数量」是否匹配。
 * 不一致时返回错误文案，调用方应直接中止生成（不再静默降级）。
 */
export function checkUniversalRefCount(text, slotCount, slotLabels = null) {
  const indexes = extractUniversalRefIndexes(text)
  const slots = Math.max(0, Number(slotCount) || 0)
  if (indexes.length === 0) {
    // 只有确实是全能片段格式却没有 @图片N 时才拦；经典视频提示词兜底允许不带这组引用
    if (slots > 0 && looksLikeUniversalSegmentText(text)) {
      const labels = Array.isArray(slotLabels) ? slotLabels.filter(Boolean) : []
      const slotLines = labels.length
        ? labels.map((x, i) => `@图片${i + 1}=${x}`).join('、')
        : '（参考图槽位信息缺失）'
      return {
        ok: false,
        indexes,
        slots,
        error:
          `全能文案没有引用任何 @图片N，但本次有 ${slots} 张参考图：${slotLines}。\n` +
          '参考图绑定可能被复制/编辑时丢失；请用编辑区「复制提示词」的 @图片N 版本，或重新生成/润色全能提示词后再生成。',
      }
    }
    return { ok: true, indexes, slots }
  }
  const maxIndex = indexes[indexes.length - 1]
  if (maxIndex > slots) {
    const missing = indexes.filter((n) => n > slots).map((n) => `@图片${n}`)
    // 列出「本次实际提交了哪几张」，用户才知道 @图片3 到底该是什么
    const labels = Array.isArray(slotLabels) ? slotLabels.filter(Boolean) : []
    const slotLines = labels.length
      ? labels.map((x, i) => `@图片${i + 1}=${x}`).join('、')
      : '（无参考图）'
    return {
      ok: false,
      indexes,
      slots,
      error:
        `全能文案引用了 ${missing.join('、')}，但本次只提交了 ${slots} 张参考图：${slotLines}。\n` +
        '多出来的编号通常是：①「上一镜画面（布局参考）」——要在本镜控制栏打开「参考上一分镜画面」，且上一镜已有分镜图或成片；' +
        '② 某个角色/道具图没关联或没上图；③ 参考图数量超过工作流槽位被截断。\n' +
        '补齐对应图片，或把文案里多余的 @图片N 删掉/改成实际编号后再生成。',
    }
  }
  return { ok: true, indexes, slots }
}
