// 与 Go PropService.GeneratePropImage + processPropImageGeneration 对齐：道具图片生成
const path = require('path');
const fs = require('fs');
const taskService = require('./taskService');
const imageClient = require('./imageClient');
const propService = require('./propService');
const uploadService = require('./uploadService');
const storageLayout = require('./storageLayout');
const { aspectRatioToSize } = require('./imageService');
const propPrompt = require('../utils/propPrompt');

function appendPrompt(base, extra) {
  const add = (extra || '').toString().trim();
  if (!add) return (base || '').toString().trim();
  const current = (base || '').toString().trim();
  if (!current) return add;
  const lowerCurrent = current.toLowerCase();
  const lowerAdd = add.toLowerCase();
  if (lowerCurrent.includes(lowerAdd)) return current;
  return current + ', ' + add;
}

/**
 * 四视图道具：分别生成「前 / 侧 / 背 / 顶」四张单视角图，再用 sharp 拼成 2×2。
 * 为什么不直接让模型画 2×2：实测本地 t2i 工作流基本不听版式指令（会出单图或 6 格），
 * 拼图是确定性的做法，4 次生成也更容易控制单物体与纯色底。
 */
const PROP_VIEW_PROMPTS = [
  { key: 'front', label: '前视', text: 'front view of the object, facing camera straight on' },
  { key: 'side', label: '侧视', text: 'side profile view of the object, 90 degrees' },
  { key: 'back', label: '背视', text: 'back view of the object, rear side facing camera' },
  { key: 'top', label: '顶视', text: 'top-down view of the object, looking straight down from above' },
];

/**
 * 正向版式后缀（与润色提示词同一套约定）：一张道具参考图要能同时看到正/侧/顶、
 * 占满画幅（太小细节全丢）、边缘锐利；写成正向短语，不用否定句。
 */
const PROP_FRAMING_SUFFIX = 'three-quarter top-down view showing the front, side and top of the object, object centered and filling most of the frame, fully in frame, edge-to-edge sharp detail';

async function processPropImageGeneration(db, log, taskId, propId, opts) {
  taskService.updateTaskStatus(db, taskId, 'processing', 0, '正在生成图片...');

  const prop = propService.getById(db, propId);
  if (!prop) {
    taskService.updateTaskError(db, taskId, '道具不存在');
    return;
  }
  if (!prop.prompt || !String(prop.prompt).trim()) {
    taskService.updateTaskError(db, taskId, '道具没有图片提示词');
    return;
  }

  const loadConfig = require('../config').loadConfig;
  const { mergeCfgStyleWithDrama } = require('../utils/dramaStyleMerge');
  let cfg = loadConfig();
  if (prop.drama_id) {
    try {
      const dr = db.prepare('SELECT style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(prop.drama_id);
      cfg = mergeCfgStyleWithDrama(cfg, dr || {});
    } catch (_) {}
  }
  const styleOverride = (opts && opts.style) ? String(opts.style).trim() : '';
  const baseStyle = styleOverride || (cfg?.style?.default_style_en || cfg?.style?.default_style || '');
  let style = '';
  style = appendPrompt(style, baseStyle);
  if (!styleOverride) {
    style = appendPrompt(style, cfg?.style?.default_prop_style || '');
  }
  // 道具是「单体物件」，优先用道具专用画幅（drama.metadata.prop_ratio → config.style.default_prop_ratio，默认 1:1）；
  // 否则退回项目画幅，最后兜底 1920x1920（满足 ≥3,686,400 像素要求）。
  let imageSize = null;
  let dramaMeta = null;
  if (prop.drama_id) {
    try {
      const dramaRow = db.prepare('SELECT metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(prop.drama_id);
      if (dramaRow && dramaRow.metadata) {
        dramaMeta = typeof dramaRow.metadata === 'string' ? JSON.parse(dramaRow.metadata) : dramaRow.metadata;
      }
    } catch (_) {}
  }
  // 画幅约定：人物 / 道具 9:16，场景 16:9（不再跟随项目画幅或 1:1）
  const PROP_IMAGE_ASPECT = '9:16';
  const propRatio = PROP_IMAGE_ASPECT;
  if (propRatio) imageSize = aspectRatioToSize(propRatio);
  // 单物体 1280 长边已足够（旧默认 1920x1920 既慢又没明显收益）
  if (!imageSize) {
    imageSize = require('../utils/imageSizing').sizeFromLongSide(propRatio || '1:1', 1280) || '1280x1280';
  }
  // 前端给了分辨率档位时，按道具画幅等比换算（短边=档位）
  if (opts && opts.resolution) {
    const sized = require('../utils/imageSizing').sizeFromLongSide(propRatio || (dramaMeta && dramaMeta.aspect_ratio) || '1:1', opts.resolution);
    if (sized) imageSize = sized;
  }
  // 清洗正向提示词：旧数据里写着 `no people / no hands / no environment`，
  // 否定词进正向会被模型当正向词吃进去（道具图出现多余手/人物/杂物）。
  const cleanPropPrompt = propPrompt.sanitizePropPrompt(String(prop.prompt).trim());
  // 画风去重：prompt 末尾通常已带画风，没必要再追加一次
  const needStyle = style && !propPrompt.hasStyleTokens(cleanPropPrompt);
  const framedPrompt = appendPrompt(cleanPropPrompt, PROP_FRAMING_SUFFIX);
  const fullPrompt = needStyle ? appendPrompt(framedPrompt, style) : framedPrompt;
  // 与角色/场景一致：使用前端「图片生成模型」选择的 model；未传时用 YAML default_image_provider 兜底
  const model = (opts && opts.model) ? String(opts.model).trim() || null : null;
  const preferredProvider = !model && cfg?.ai?.default_image_provider ? cfg.ai.default_image_provider : null;
  const userNeg = propPrompt.mergePropNegative(
    imageClient.resolveAssetUserNegativeForApi(model, prop.negative_prompt),
    (opts && opts.extra_negative) || '',
    (opts && opts.drop_negative) || []
  );

  let result;
  try {
    result = await imageClient.callImageApi(db, log, {
      prompt: fullPrompt,
      size: imageSize,
      drama_id: prop.drama_id,
      model: model || undefined,
      preferred_provider: preferredProvider || undefined,
      user_negative_prompt: userNeg || undefined,
    });
  } catch (err) {
    const errMsg = '图片生成请求失败: ' + (err.message || '未知错误');
    log.error('Prop image API failed', { prop_id: propId, error: err.message });
    taskService.updateTaskError(db, taskId, errMsg);
    try {
      db.prepare('UPDATE props SET error_msg = ?, updated_at = ? WHERE id = ?').run(errMsg, new Date().toISOString(), propId);
    } catch (_) {}
    return;
  }

  if (result.error) {
    taskService.updateTaskError(db, taskId, result.error);
    try {
      db.prepare('UPDATE props SET error_msg = ?, updated_at = ? WHERE id = ?').run(result.error, new Date().toISOString(), propId);
    } catch (_) {}
    return;
  }
  if (!result.image_url) {
    const errMsg = '未返回图片地址';
    taskService.updateTaskError(db, taskId, errMsg);
    try {
      db.prepare('UPDATE props SET error_msg = ?, updated_at = ? WHERE id = ?').run(errMsg, new Date().toISOString(), propId);
    } catch (_) {}
    return;
  }

  taskService.updateTaskStatus(db, taskId, 'processing', 80, '正在保存图片...');

  let localPath = null;
  try {
    const storagePath = path.isAbsolute(cfg.storage?.local_path)
      ? cfg.storage.local_path
      : path.join(process.cwd(), cfg.storage?.local_path || './data/storage');
    const projectSubdir = storageLayout.getProjectStorageSubdir(db, prop.drama_id);
    localPath = await uploadService.downloadImageToLocal(
      storagePath,
      result.image_url,
      'props',
      log,
      'prop_' + propId,
      projectSubdir,
      require('../utils/comfyAuth').authHeadersForUrl(db, result.image_url)
    );
  } catch (_) {}

  const now = new Date().toISOString();
  // 旧图追加到 extra_images，与上传逻辑保持一致
  const oldProp = db.prepare('SELECT local_path, image_url, extra_images FROM props WHERE id = ?').get(propId);
  const oldPath = oldProp?.local_path || oldProp?.image_url || '';
  let extras = [];
  try { extras = oldProp?.extra_images ? JSON.parse(oldProp.extra_images) : []; } catch (_) {}
  if (!Array.isArray(extras)) extras = [];
  if (oldPath && !extras.includes(oldPath)) extras.push(oldPath);
  const extraJson = extras.length ? JSON.stringify(extras) : null;
  try {
    db.prepare(
      'UPDATE props SET image_url = ?, local_path = ?, extra_images = ?, updated_at = ? WHERE id = ?'
    ).run(result.image_url, localPath, extraJson, now, propId);
  } catch (e) {
    if ((e.message || '').includes('extra_images')) {
      db.prepare('UPDATE props SET image_url = ?, local_path = ?, updated_at = ? WHERE id = ?').run(result.image_url, localPath, now, propId);
    } else {
      throw e;
    }
  }

  taskService.updateTaskResult(db, taskId, {
    image_url: result.image_url,
    local_path: localPath,
    prop_id: propId,
  });
  log.info('Prop image generation completed', { prop_id: propId, image_url: result.image_url, local_path: localPath });
}

function generatePropImage(db, log, propId, opts) {
  const prop = propService.getById(db, propId);
  if (!prop) throw new Error('道具不存在');
  if (!prop.prompt || !String(prop.prompt).trim()) {
    throw new Error('道具没有图片提示词');
  }

  const task = taskService.createTask(db, log, 'prop_image_generation', String(propId));
  setImmediate(() => {
    processPropImageGeneration(db, log, task.id, propId, opts || {}).catch((err) => {
      log.error('processPropImageGeneration fatal', { error: err.message, task_id: task.id });
    });
  });
  return task.id;
}

module.exports = {
  generatePropImage,
  processPropImageGeneration,
};
