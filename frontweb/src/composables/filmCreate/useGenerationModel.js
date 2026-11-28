/**
 * 生成模型选择（按区域独立）：
 * - 角色 / 场景 / 道具 / 分镜图 / 分镜视频 各有一个选择器；
 * - 留空 = 用「AI 配置」里该类型的默认模型；
 * - 选择按项目存 localStorage（lmd:genModel:<dramaId>），刷新/切项目不串。
 *
 * 这里用模块级单例，便于 FilmCreate（UI）与 filmCreate/* 组合式函数（提交）共享同一份状态，
 * 避免给每个生成函数加参数、层层透传。
 */
import { ref, watch } from 'vue'
import { aiAPI } from '@/api/ai'

export const characterImageModel = ref('')
export const sceneImageModel = ref('')
export const propImageModel = ref('')
export const storyboardImageModel = ref('')
export const storyboardVideoModel = ref('')

/** 图片分辨率档位 = 短边像素（1024 / 1280 / 1536） */
export const characterImageResolution = ref(1280)
export const sceneImageResolution = ref(1280)
export const propImageResolution = ref(1280)
export const storyboardImageResolution = ref(1280)
/** 视频分辨率档位（480p / 720p / 1080p） */
export const storyboardVideoResolution = ref('1080p')

export const IMAGE_RESOLUTION_OPTIONS = [
  { label: '1024 长边', value: 1024 },
  { label: '1280 长边', value: 1280 },
  { label: '1536 长边', value: 1536 },
]
export const VIDEO_RESOLUTION_OPTIONS = [
  { label: '480p', value: '480p' },
  { label: '720p', value: '720p' },
  { label: '1080p', value: '1080p' },
]

export const imageModelOptions = ref([])
export const videoModelOptions = ref([])

/** 各类型的「当前默认模型」（来自 AI 配置的 is_default 配置：default_model 优先，其次模型列表第一个） */
export const defaultImageModel = ref('')
export const defaultVideoModel = ref('')
/** 分镜图可能使用独立的 imageServiceType=storyboard_image 配置 */
export const defaultStoryboardImageModel = ref('')
export const storyboardImageModelOptions = ref([])

/** 从 AI 配置列表里摊平出可选模型（默认配置的模型排前） */
export function modelOptionsFromConfigs(configs) {
  const list = Array.isArray(configs) ? configs.filter((c) => c && c.is_active !== false) : []
  const ordered = [...list.filter((c) => c.is_default), ...list.filter((c) => !c.is_default)]
  const out = []
  for (const c of ordered) {
    const models = Array.isArray(c.model) ? c.model : c.model ? [c.model] : []
    for (const m of models) {
      const s = String(m || '').trim()
      if (s && !out.includes(s)) out.push(s)
    }
  }
  return out
}

/** 空选择 → undefined（让后端用配置默认模型） */
export function resolveSelectedModel(value) {
  const s = String(value || '').trim()
  return s || undefined
}

/** 从一组配置里取「默认模型」 */
export function pickDefaultModelFromConfigs(configs) {
  const list = Array.isArray(configs) ? configs.filter((c) => c && c.is_active !== false) : []
  const cfg = list.find((c) => c.is_default) || list[0]
  if (!cfg) return ''
  if (cfg.default_model) {
    const dm = String(cfg.default_model).trim()
    if (dm) return dm
  }
  const models = Array.isArray(cfg.model) ? cfg.model : cfg.model ? [cfg.model] : []
  const first = models.map((m) => String(m || '').trim()).find(Boolean)
  return first || ''
}

export async function loadGenerationModelOptions() {
  try {
    const [imgs, vids, sbImgs] = await Promise.all([
      aiAPI.list('image'),
      aiAPI.list('video'),
      aiAPI.list('storyboard_image').catch(() => []),
    ])
    imageModelOptions.value = modelOptionsFromConfigs(imgs)
    videoModelOptions.value = modelOptionsFromConfigs(vids)
    defaultImageModel.value = pickDefaultModelFromConfigs(imgs)
    defaultVideoModel.value = pickDefaultModelFromConfigs(vids)
    const sbOptions = modelOptionsFromConfigs(sbImgs)
    storyboardImageModelOptions.value = sbOptions.length
      ? Array.from(new Set([...modelOptionsFromConfigs(sbImgs), ...imageModelOptions.value]))
      : imageModelOptions.value
    defaultStoryboardImageModel.value = pickDefaultModelFromConfigs(sbImgs) || defaultImageModel.value
  } catch (_) {
    /* 保持旧选项，避免接口抖动时下拉清空 */
  }
}

const MODEL_FIELD_REFS = () => ({
  character: characterImageModel,
  scene: sceneImageModel,
  prop: propImageModel,
  storyboardImage: storyboardImageModel,
  storyboardVideo: storyboardVideoModel,
  characterResolution: characterImageResolution,
  sceneResolution: sceneImageResolution,
  propResolution: propImageResolution,
  storyboardImageResolution,
  storyboardVideoResolution,
})

function isValidSavedValue(key, value) {
  if (key.endsWith('Resolution')) {
    if (key === 'storyboardVideoResolution') return VIDEO_RESOLUTION_OPTIONS.some((o) => o.value === value)
    return IMAGE_RESOLUTION_OPTIONS.some((o) => o.value === Number(value))
  }
  return imageModelOptions.value.includes(value) || videoModelOptions.value.includes(value)
}

function storageKey(dramaId) {
  return `lmd:genModel:${dramaId || 0}`
}

/** 读取当前项目的模型选择（需在 loadGenerationModelOptions 之后调用） */
export function loadGenerationModelSelection(dramaId) {
  let saved = {}
  try {
    saved = JSON.parse(localStorage.getItem(storageKey(dramaId)) || '{}') || {}
  } catch (_) {
    saved = {}
  }
  for (const [key, r] of Object.entries(MODEL_FIELD_REFS())) {
    const v = saved[key]
    if (v === undefined || v === null || v === '') {
      if (key.endsWith('Resolution') && key !== 'storyboardVideoResolution') r.value = 1280
      else if (key === 'storyboardVideoResolution') r.value = '1080p'
      else r.value = ''
      continue
    }
    if (isValidSavedValue(key, v)) r.value = key.endsWith('Resolution') && key !== 'storyboardVideoResolution' ? Number(v) : v
  }
}

/** 绑定「按项目持久化 + dramaId 变化自动重载」 */
export function bindGenerationModelPersistence(dramaIdRef) {
  const refs = MODEL_FIELD_REFS()
  watch(
    () => dramaIdRef.value,
    (id) => loadGenerationModelSelection(id)
  )
  watch(
    Object.values(refs),
    () => {
      try {
        const out = {}
        for (const [key, r] of Object.entries(refs)) out[key] = r.value
        localStorage.setItem(storageKey(dramaIdRef.value), JSON.stringify(out))
      } catch (_) {}
    }
  )
}
