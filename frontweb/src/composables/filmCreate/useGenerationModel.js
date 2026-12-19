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
import { comfyuiAPI } from '@/api/comfyui'
import { imagesAPI } from '@/api/images'
import { imageEtaLabel } from '@/utils/imageEta'
import {
  buildModelHealthMap,
  isModelUnusable,
  modelOptionLabel,
  unusableModelHint,
} from '@/utils/modelHealth'
import { getStyleRecommendedWorkflows } from '@/constants/styleOptions'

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

/** ComfyUI 工作流健康状态：模型名 → ok/missing/invalid（用于下拉置灰与标注） */
export const modelHealth = ref({})

/** 上一次按风格预设自动应用推荐模型时对应的风格 value；用于保留用户随后手动改过的模型 */
export const recommendedModelStyle = ref('')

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

/** 图片耗时预估（模型 → { 长边: 秒 }），数据来自后端本机实测历史 */
export const imageEtaByModel = ref({})
/** 已请求过的 (模型|画幅|档位) 组合，避免下拉反复打接口 */
const imageEtaFetched = new Set()

/**
 * 批量拉取图片耗时预估（按模型去重，单模型一次请求拿全部档位）
 * @param {string[]} models 需要预估的模型名
 * @param {string} aspect 项目画幅，如 '16:9'
 * @param {boolean} force 忽略缓存重新拉（生成完成后可刷新）
 */
export async function refreshImageEta(models, aspect = '16:9', force = false) {
  const sizes = IMAGE_RESOLUTION_OPTIONS.map((o) => o.value)
  const ratio = String(aspect || '16:9').trim() || '16:9'
  const uniq = Array.from(new Set((Array.isArray(models) ? models : [models])
    .map((m) => String(m || '').trim())
    .filter(Boolean)))
  await Promise.all(uniq.map(async (model) => {
    const cacheKey = `${model}|${ratio}|${sizes.join(',')}`
    if (!force && imageEtaFetched.has(cacheKey)) return
    imageEtaFetched.add(cacheKey)
    try {
      const res = await imagesAPI.estimate({ model, aspect: ratio, sizes: sizes.join(',') })
      const map = {}
      for (const item of (res && res.items) || []) {
        if (item && Number(item.seconds) > 0) map[item.long_side] = Number(item.seconds)
      }
      imageEtaByModel.value = { ...imageEtaByModel.value, [model]: map }
    } catch (_) {
      // 预估失败（老后端 / 接口抖动）→ 不显示时间，不影响生成
      imageEtaFetched.delete(cacheKey)
    }
  }))
}

/** 图片分辨率下拉项文案：`1280 长边 ≈ 18 秒`（无实测数据时只显示档位） */
export function imageResolutionLabel(model, option) {
  const label = (option && option.label) || ''
  const map = imageEtaByModel.value[String(model || '').trim()]
  const seconds = map && option ? map[option.value] : 0
  return imageEtaLabel(label, seconds)
}

/** 监听「模型 / 画幅」变化，自动刷新图片耗时预估 */
export function bindImageEta(modelsRef, aspectRef) {
  let timer = null
  watch(
    [() => [modelsRef.character.value, modelsRef.scene.value, modelsRef.prop.value, modelsRef.storyboard.value, modelsRef.defaultImage.value, modelsRef.defaultStoryboard.value], () => aspectRef.value],
    () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        refreshImageEta(
          [modelsRef.character.value, modelsRef.scene.value, modelsRef.prop.value, modelsRef.storyboard.value, modelsRef.defaultImage.value, modelsRef.defaultStoryboard.value],
          aspectRef.value
        )
      }, 200)
    },
    { immediate: true }
  )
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
  await loadModelHealth()
}

/** 拉取 ComfyUI 工作流健康状态（缺节点/模型的工作流在下拉里置灰并标注） */
export async function loadModelHealth() {
  try {
    const [imgRes, vidRes] = await Promise.all([
      comfyuiAPI.listWorkflows('image').catch(() => null),
      comfyuiAPI.listWorkflows('video').catch(() => null),
    ])
    const items = [
      ...((imgRes && imgRes.items) || []),
      ...((vidRes && vidRes.items) || []),
    ]
    modelHealth.value = buildModelHealthMap(items)
  } catch (_) {
    /* 健康状态不可用时保持旧值，不阻断生成入口 */
  }
}

/** 下拉选项标签（默认标记 + 不可用原因） */
export function modelLabelFor(model, isDefault) {
  return modelOptionLabel(model, isDefault, modelHealth.value)
}

/** 模型是否不可用（缺节点/模型、工作流非法）→ 下拉置灰 */
export function isModelUnhealthy(model) {
  return isModelUnusable(modelHealth.value, model)
}

/** 当前选择/默认模型不可用时的提示文案 */
export function modelHealthHint(model) {
  return unusableModelHint(modelHealth.value, model)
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

function readSavedSelection(dramaId) {
  try {
    return JSON.parse(localStorage.getItem(storageKey(dramaId)) || '{}') || {}
  } catch (_) {
    return {}
  }
}

/** 读取当前项目的模型选择（需在 loadGenerationModelOptions 之后调用） */
export function loadGenerationModelSelection(dramaId) {
  let saved = {}
  saved = readSavedSelection(dramaId)
  recommendedModelStyle.value = String(saved.recommendedStyle || '')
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

function modelOptionsForField(key) {
  if (key === 'storyboardVideo') return videoModelOptions.value
  if (key === 'storyboardImage') return storyboardImageModelOptions.value
  return imageModelOptions.value
}

function persistGenerationModelSelection(dramaId) {
  try {
    const refs = MODEL_FIELD_REFS()
    const out = {}
    for (const [key, r] of Object.entries(refs)) out[key] = r.value
    out.recommendedStyle = recommendedModelStyle.value
    localStorage.setItem(storageKey(dramaId), JSON.stringify(out))
  } catch (_) {}
}

/**
 * 把某个风格的推荐工作流自动设为角色图、场景图、道具图、分镜图和视频模型。
 * 只处理当前已启用的模型；返回实际选中的 [{ key, model }]。
 */
export function applyRecommendedModelsForStyle(styleValue, dramaId) {
  const recommended = getStyleRecommendedWorkflows(styleValue)
  if (!recommended) return []
  const refs = MODEL_FIELD_REFS()
  const applied = []
  for (const key of ['character', 'scene', 'prop', 'storyboardImage', 'storyboardVideo']) {
    const model = recommended[key]
    const ref = refs[key]
    if (!model || !ref) continue
    const options = modelOptionsForField(key)
    if (options.length && !options.includes(model)) continue
    if (isModelUnhealthy(model)) continue
    ref.value = model
    applied.push({ key, model })
  }
  if (applied.length) {
    recommendedModelStyle.value = String(styleValue || '')
    persistGenerationModelSelection(dramaId)
  }
  return applied
}

/**
 * 项目首次打开/切换风格后使用：仅当项目的风格推荐还没有应用过时才应用。
 * 已应用后用户手动换的模型会保留，不会被刷新页面覆盖。
 */
export function ensureRecommendedModelsForStyle(styleValue, dramaId) {
  if (!getStyleRecommendedWorkflows(styleValue)) return []
  const saved = readSavedSelection(dramaId)
  if (String(saved.recommendedStyle || '') === String(styleValue || '')) return []
  return applyRecommendedModelsForStyle(styleValue, dramaId)
}

/** 绑定「按项目持久化 + dramaId 变化自动重载」 */
export function bindGenerationModelPersistence(dramaIdRef) {
  const refs = MODEL_FIELD_REFS()
  watch(
    () => dramaIdRef.value,
    (id) => loadGenerationModelSelection(id)
  )
  watch(
    [...Object.values(refs), recommendedModelStyle],
    () => {
      persistGenerationModelSelection(dramaIdRef.value)
    }
  )
}
