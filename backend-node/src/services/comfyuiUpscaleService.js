'use strict';

/**
 * ComfyUI 超分（P1）
 *
 * 背景：分镜超分原先是纯 sharp 2x lanczos；库里已有可用的 upscale 工作流（如
 * `M02-放大-SeedVR2-TTP高清放大`），这里把它接上，同时保留 sharp 兜底与
 * `POST /storyboards/:id/upscale` 的返回契约（`local_path / width / height`）。
 *
 * 设计要点：
 * - 工作流选择：显式 `model` → 配置里的 `default_model / 模型列表` → 第一个 `health_status=ok`
 *   且带图片绑定的 upscale 工作流（缺节点/模型、非法工作流直接跳过）；
 * - 图片注入只依赖 `reference_images` / `image` 绑定（LoadImage），不需要提示词；
 * - 配置解析：优先 `service_type=upscale` 的 ComfyUI 配置，其次 `image`；
 *   并用工作流健康检查里记录的 `config_id` 优先匹配实例（多实例时不会跑错机器）。
 */

const fs = require('fs');
const path = require('path');
const comfy = require('./comfyuiClient');
const workflowStore = require('./comfyuiWorkflow');
const aiConfigService = require('./aiConfigService');

const COMFY_PROVIDERS = new Set(['comfyui', 'comfy']);
const UPSCALE_SERVICE_TYPES = ['upscale', 'image'];
const UNUSABLE_HEALTH = new Set(['missing', 'invalid']);
const DEFAULT_UPSCALE_TIMEOUT_MS = 300000; // 5 分钟：超过就回退 sharp，不让用户干等
/** 超分产物长边上限（默认 2560 ≈ 1280 源图的 2x）：不钳制时 SeedVR2 会输出 6144px / 18MB，后续视频链路太重 */
const DEFAULT_UPSCALE_MAX_SIDE = 2560;
/** 上传源图/探测实例的快超时：实例不可达时尽快回退，而不是等 10 分钟请求超时 */
const UPLOAD_TIMEOUT_MS = 15000;

/** 名称里像「纯放大」的信号 */
const UPSCALE_NAME_HINT = /(放大|超分|upscal|seedvr|esrgan|swinir|real-?esrgan|\b4x\b|\bx2\b)/i;
/** 名称里是「其它用途」的信号（洗图/转真人/全景/换脸…），避免默认选错 */
const NON_UPSCALE_NAME_HINT = /(洗图|转真人|文生图|全景|换脸|重绘|编辑|试衣|扩图|多角度|三视图)/i;

function isComfyConfig(config) {
  if (!config) return false;
  const provider = String(config.provider || '').toLowerCase();
  const protocol = String(config.api_protocol || '').toLowerCase();
  return COMFY_PROVIDERS.has(provider) || protocol === 'comfyui';
}

function parseJsonField(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return null;
  }
}

function loadSharp() {
  try {
    return require('sharp');
  } catch (_) {
    return null;
  }
}

/**
 * 超分产物过大时按长边钳制（默认 2560，可用 settings.upscale_max_side 覆盖），
 * 避免 6144px / 18MB 的图拖慢前端与后续视频上传。maxSide <= 0 时禁用钳制。
 * @returns {Promise<{buffer:Buffer, width:number|null, height:number|null, capped:boolean}>}
 */
async function capUpscaleBuffer(buffer, ext, maxSide) {
  const fallback = { buffer, width: null, height: null, capped: false };
  const limit = Number(maxSide) > 0 ? Number(maxSide) : 0;
  const sharp = loadSharp();
  if (!limit || !sharp || !buffer || !buffer.length) return fallback;
  try {
    const info = await sharp(buffer).metadata();
    const width = info.width || 0;
    const height = info.height || 0;
    const longSide = Math.max(width, height);
    if (!longSide) return fallback;
    if (longSide <= limit) return { buffer, width, height, capped: false };
    const scale = limit / longSide;
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    let pipeline = sharp(buffer).resize(w, h, { kernel: 'lanczos3' });
    const e = String(ext || '').toLowerCase();
    if (e === '.png') pipeline = pipeline.png({ compressionLevel: 6 });
    else if (e === '.webp') pipeline = pipeline.webp({ quality: 92 });
    else pipeline = pipeline.jpeg({ quality: 92 });
    const out = await pipeline.toBuffer();
    return { buffer: out, width: w, height: h, capped: true };
  } catch (_) {
    return fallback;
  }
}

/** 工作流是否声明了图片输入绑定（reference_images / image） */
function hasImageBinding(row) {
  const bindings = parseJsonField(row && row.bindings);
  if (!bindings || typeof bindings !== 'object') return false;
  const refs = bindings.reference_images;
  if (Array.isArray(refs) && refs.length > 0) return true;
  if (refs && typeof refs === 'object' && refs.node != null) return true;
  return !!(bindings.image && typeof bindings.image === 'object' && bindings.image.node != null);
}

/** 候选 ComfyUI 配置（去重）：upscale 类型优先，其次 image */
function listUpscaleConfigs(db) {
  const seen = new Set();
  const out = [];
  for (const serviceType of UPSCALE_SERVICE_TYPES) {
    let configs = [];
    try {
      configs = aiConfigService.listConfigs(db, serviceType);
    } catch (_) {
      configs = [];
    }
    for (const cfg of configs) {
      if (!cfg || cfg.is_active === false) continue;
      if (seen.has(cfg.id)) continue;
      if (!isComfyConfig(cfg)) continue;
      seen.add(cfg.id);
      out.push(cfg);
    }
  }
  return out;
}

function listUpscaleWorkflows(db) {
  try {
    return db
      .prepare(
        `SELECT * FROM comfy_workflows WHERE kind = 'upscale' AND deleted_at IS NULL ORDER BY id`
      )
      .all();
  } catch (_) {
    return [];
  }
}

function isWorkflowUnusable(row) {
  return UNUSABLE_HEALTH.has(String((row && row.health_status) || '').toLowerCase());
}

/** 用户/配置显式列出过的超分工作流名（service_type=upscale 的配置才算，避免 image 配置的大列表干扰） */
function configPreferredNames(db) {
  const names = new Set();
  try {
    for (const cfg of aiConfigService.listConfigs(db, 'upscale')) {
      if (!cfg || !isComfyConfig(cfg)) continue;
      if (cfg.default_model) names.add(String(cfg.default_model));
      const list = Array.isArray(cfg.model) ? cfg.model : cfg.model ? [cfg.model] : [];
      for (const m of list) {
        const s = String(m == null ? '' : m).trim();
        if (s) names.add(s);
      }
    }
  } catch (_) {
    /* 没有 upscale 配置时忽略 */
  }
  return names;
}

/**
 * 自动选工作流时的打分（名字语义 + 健康 + 图片绑定 + 配置偏好），避免默认选到「洗图/转真人」类工作流。
 */
function scoreUpscaleWorkflow(row, preferredNames) {
  const name = String((row && row.name) || '');
  let score = 0;
  if (UPSCALE_NAME_HINT.test(name)) score += 4;
  if (NON_UPSCALE_NAME_HINT.test(name)) score -= 3;
  if (String((row && row.health_status) || '').toLowerCase() === 'ok') score += 2;
  if (hasImageBinding(row)) score += 2;
  if (preferredNames && preferredNames.has(name)) score += 5;
  return score;
}

/**
 * 选工作流。
 * @returns {{ok:true,row:object} | {ok:false,error:string,kind:string}}
 */
function resolveUpscaleWorkflow(db, preferredModel) {
  const rows = listUpscaleWorkflows(db);
  if (rows.length === 0) {
    return {
      ok: false,
      kind: 'no_workflow',
      error: '没有 kind=upscale 的工作流，请先在「AI 配置 → ComfyUI 工作流」导入或手动上传',
    };
  }

  const wanted = String(preferredModel || '').trim();
  if (wanted) {
    const hit = rows.find((r) => String(r.name) === wanted);
    if (!hit) {
      return { ok: false, kind: 'unknown_workflow', error: `超分工作流「${wanted}」未注册` };
    }
    if (isWorkflowUnusable(hit)) {
      return {
        ok: false,
        kind: 'unhealthy_workflow',
        error: `超分工作流「${wanted}」${String(hit.health_status) === 'missing' ? '缺节点/模型' : '不可用'}，请先预检或换工作流`,
      };
    }
    return { ok: true, row: hit };
  }

  const usable = rows.filter((r) => !isWorkflowUnusable(r));
  if (usable.length === 0) {
    return { ok: false, kind: 'no_usable_workflow', error: '超分工作流全部缺节点/模型，请先在 ComfyUI 里补齐权重' };
  }
  // 优先：带图片绑定（否则无法注入源图）+ 名字像纯放大 + 健康 + 配置里显式列出
  const preferredNames = configPreferredNames(db);
  const bound = usable.filter(hasImageBinding);
  const candidates = bound.length > 0 ? bound : usable;
  let picked = candidates[0];
  let bestScore = -Infinity;
  for (const row of candidates) {
    const score = scoreUpscaleWorkflow(row, preferredNames);
    if (score > bestScore) {
      bestScore = score;
      picked = row;
    }
  }
  return { ok: true, row: picked };
}

/**
 * 选配置：显式 configId → 工作流体检时记录的实例 → 默认配置 → 第一个。
 */
function resolveUpscaleConfig(db, { configId, workflowRow } = {}) {
  const list = listUpscaleConfigs(db);
  if (list.length === 0) return null;
  if (configId != null && String(configId).trim() !== '') {
    const hit = list.find((c) => Number(c.id) === Number(configId));
    if (hit) return hit;
  }
  const health = parseJsonField(workflowRow && workflowRow.health_json);
  const healthConfigId = health && health.config_id != null ? Number(health.config_id) : null;
  if (healthConfigId != null) {
    const hit = list.find((c) => Number(c.id) === healthConfigId);
    if (hit) return hit;
  }
  // 专用 upscale 配置比 image 配置更贴近意图：先按 is_default，再取第一个，最后才回退 image
  const upscaleTyped = list.filter((c) => c.service_type === 'upscale');
  const imageTyped = list.filter((c) => c.service_type !== 'upscale');
  return (
    upscaleTyped.find((c) => c.is_default) ||
    upscaleTyped[0] ||
    imageTyped.find((c) => c.is_default) ||
    imageTyped[0] ||
    null
  );
}

/**
 * 用 ComfyUI 超分工作流放大一张本地图片（不落盘，直接返回内存 buffer）。
 *
 * @param {object} db
 * @param {object} log
 * @param {{absPath:string, model?:string, configId?:number, timeoutMs?:number, fetchImpl?:Function}} opts
 * @returns {Promise<{ok:true, buffer:Buffer, fileName:string, workflow:string, promptId:string,
 *                    config:{id:number,name:string}, view_url:string} |
 *                   {ok:false, error:string, kind?:string}>}
 */
async function upscaleFileWithComfyUI(db, log, opts = {}) {
  const { absPath, model, configId, timeoutMs, fetchImpl } = opts;
  const logInfo = (m, extra) => {
    if (log && typeof log.info === 'function') log.info(m, extra);
  };
  const logWarn = (m, extra) => {
    if (log && typeof log.warn === 'function') log.warn(m, extra);
  };

  if (!absPath || typeof absPath !== 'string' || !fs.existsSync(absPath)) {
    return { ok: false, kind: 'missing_source', error: '源图片不存在' };
  }

  const wf = resolveUpscaleWorkflow(db, model);
  if (!wf.ok) return { ok: false, kind: wf.kind, error: wf.error };
  const row = wf.row;

  const config = resolveUpscaleConfig(db, { configId, workflowRow: row });
  if (!config) {
    return { ok: false, kind: 'no_config', error: '没有可用的 ComfyUI 配置（provider/api_protocol = comfyui）' };
  }

  const parsed = workflowStore.parseRow(row);
  if (!parsed) {
    return { ok: false, kind: 'invalid_workflow', error: `超分工作流「${row.name}」JSON 无法解析` };
  }
  const instanceIds = Array.isArray(parsed.instanceIds) ? parsed.instanceIds.map(String) : [];
  if (instanceIds.length > 0 && !instanceIds.includes(String(config.id))) {
    return {
      ok: false,
      kind: 'instance_not_allowed',
      error: `超分工作流「${row.name}」未授权在配置「${config.name}」上运行（instance_ids 限制）`,
    };
  }
  if (!hasImageBinding(row)) {
    return {
      ok: false,
      kind: 'no_image_binding',
      error: `超分工作流「${row.name}」没有绑定 image / reference_images，无法注入待放大的图片`,
    };
  }

  const ext = (path.extname(absPath) || '.png').toLowerCase();
  let uploaded;
  try {
    const buffer = fs.readFileSync(absPath);
    uploaded = await comfy.uploadImage(
      config,
      {
        buffer,
        filename: `lmd_upscale_${Date.now()}${ext}`,
        mimeType: workflowStore.guessMimeFromName(ext),
      },
      { fetchImpl, timeoutMs: UPLOAD_TIMEOUT_MS }
    );
  } catch (err) {
    return { ok: false, kind: err.kind || 'upload_failed', error: `上传待放大图片失败：${err.message}` };
  }

  // 同时给 reference_images 与 image，两种绑定写法的工作流都能吃到源图
  const built = workflowStore.buildPrompt(parsed, {
    reference_images: [uploaded.name],
    image: uploaded.name,
  });
  if (!built.ok) {
    return { ok: false, kind: 'build_failed', error: built.error };
  }

  let promptId;
  try {
    logInfo('[超分] 提交 ComfyUI 超分工作流', {
      workflow: row.name,
      config_id: config.id,
      source: path.basename(absPath),
    });
    const submitted = await comfy.submitPrompt(config, built.prompt, { fetchImpl, timeoutMs: UPLOAD_TIMEOUT_MS });
    promptId = submitted.prompt_id;
    const entry = await comfy.waitForPrompt(config, promptId, {
      timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_UPSCALE_TIMEOUT_MS,
      intervalMs: 2000,
      fetchImpl,
      onTick: ({ elapsed }) => {
        if (elapsed > 0 && elapsed % 30000 < 2200) {
          logInfo('[超分] 等待 ComfyUI 产物', { workflow: row.name, elapsed_ms: elapsed, prompt_id: promptId });
        }
      },
    });
    const files = comfy.collectOutputFiles(entry, {
      kind: 'image',
      outputNodes: parsed.outputNodes,
    });
    if (files.length === 0) {
      logWarn('[超分] 工作流没有图片产物', { workflow: row.name, prompt_id: promptId });
      return { ok: false, kind: 'no_output', error: '超分工作流没有返回图片产物（检查输出节点绑定）' };
    }
    const file = files[0];
    const dl = await comfy.downloadOutput(config, file, { fetchImpl });
    const settings = comfy.parseSettings(config);
    const maxSide = settings.upscale_max_side != null ? Number(settings.upscale_max_side) : DEFAULT_UPSCALE_MAX_SIDE;
    const capped = await capUpscaleBuffer(dl.buffer, ext, maxSide);
    logInfo('[超分] ComfyUI 超分完成', {
      workflow: row.name,
      prompt_id: promptId,
      bytes: capped.buffer.length,
      raw_bytes: dl.buffer.length,
      size: capped.width && capped.height ? `${capped.width}x${capped.height}` : null,
      capped: capped.capped,
      file: file.filename,
    });
    return {
      ok: true,
      buffer: capped.buffer,
      width: capped.width,
      height: capped.height,
      capped: capped.capped,
      fileName: file.filename,
      workflow: row.name,
      promptId,
      config: { id: config.id, name: config.name },
      view_url: comfy.viewUrl(config, file),
    };
  } catch (err) {
    logWarn('[超分] ComfyUI 超分失败', {
      workflow: row.name,
      prompt_id: promptId || null,
      kind: err.kind,
      error: err.message,
    });
    return { ok: false, kind: err.kind || 'upscale_failed', error: err.message };
  }
}

module.exports = {
  DEFAULT_UPSCALE_TIMEOUT_MS,
  DEFAULT_UPSCALE_MAX_SIDE,
  UPLOAD_TIMEOUT_MS,
  isComfyConfig,
  hasImageBinding,
  capUpscaleBuffer,
  listUpscaleConfigs,
  listUpscaleWorkflows,
  resolveUpscaleConfig,
  resolveUpscaleWorkflow,
  scoreUpscaleWorkflow,
  upscaleFileWithComfyUI,
};
