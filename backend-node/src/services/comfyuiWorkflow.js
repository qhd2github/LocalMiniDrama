'use strict';

/**
 * ComfyUI 工作流：模板解析、字段绑定、参数注入、能力预检。
 *
 * 设计要点（见 docs/plans/2026-11-27-comfyui-integration.md）：
 * - 绑定（bindings）为显式映射：字段 → { node, input }，数组型字段（参考图）为 [{node,input}...]
 * - 未绑定的字段一律忽略，不做任何猜测；bindings 为空时才回退到「节点标题约定」注入
 * - 本模块不保存任何地址（host），只处理 workflow JSON 本身（P1 地址无关）
 */

const fs = require('fs');
const path = require('path');

const KINDS = ['image', 'video', 'upscale', 'inpaint', 'audio'];

/** 可绑定字段 → 中文名（前端展示 / 校验用） */
const BINDING_FIELDS = {
  positive: '正向提示词',
  negative: '负向提示词',
  width: '宽度',
  height: '高度',
  batch_size: '批次数量',
  seed: '随机种子',
  steps: '采样步数',
  cfg: 'CFG',
  denoise: '重绘幅度',
  fps: '帧率',
  duration: '时长（秒）',
  seconds: '时长（秒，H3 参考节点）',
  megapixels: '目标百万像素（H3 参考节点，如 2.0 = 1080p）',
  aspect_ratio: '画幅字符串（H3 参考节点，如 9:16 (Portrait Widescreen)）',
  first_frame: '首帧图',
  last_frame: '尾帧图',
  reference_images: '参考图（可多张，按顺序）',
  reference_videos: '参考视频（可多段，按顺序，H3 的 ref_video_N）',
  image: '输入图',
  mask: '遮罩图',
  local_prompts: '多镜头提示词',
  global_prompt: '全局提示词',
};

const ARRAY_FIELDS = new Set(['reference_images', 'reference_videos']);

/** 数值型字段：注入前转 Number，非法值直接忽略 */
const NUMERIC_FIELDS = new Set([
  'width', 'height', 'batch_size', 'seed', 'steps', 'cfg', 'denoise', 'fps', 'duration', 'seconds', 'megapixels',
]);

/** ComfyUI 里代表「模型文件名」的输入名，用于预检 */
const MODEL_INPUT_NAMES = new Set([
  'ckpt_name', 'lora_name', 'unet_name', 'vae_name', 'control_net_name',
  'upscale_model', 'clip_name', 'clip_name1', 'clip_name2', 'style_model_name',
  'clip_vision', 'model_name', 'gligen_name', 'sam_model_name',
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function parseJsonField(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    const out = JSON.parse(raw);
    return out == null ? fallback : out;
  } catch (_) {
    return fallback;
  }
}

function toDbJson(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch (_) {
    return null;
  }
}

// ─────────────────────────────── 工作流 JSON 校验 ───────────────────────────────

/**
 * 校验并归一化工作流 JSON（ComfyUI「Save (API Format)」导出的节点图）。
 * @returns {{ ok: true, workflow: object } | { ok: false, error: string }}
 */
function validateWorkflowJson(raw) {
  let workflow = raw;
  if (typeof raw === 'string') {
    try {
      workflow = JSON.parse(raw);
    } catch (e) {
      return { ok: false, error: '工作流 JSON 解析失败: ' + e.message };
    }
  }
  if (!isPlainObject(workflow)) return { ok: false, error: '工作流必须是 JSON 对象' };
  // 兼容被包了一层 { prompt: {...} } 的导出
  if (isPlainObject(workflow.prompt) && !workflow.prompt.class_type) {
    const inner = workflow.prompt;
    const looksLikeGraph = Object.values(inner).some((n) => isPlainObject(n) && n.class_type);
    if (looksLikeGraph) workflow = inner;
  }
  const entries = Object.entries(workflow);
  if (entries.length === 0) return { ok: false, error: '工作流没有任何节点' };
  const invalid = entries.filter(([, n]) => !isPlainObject(n) || typeof n.class_type !== 'string');
  if (invalid.length > 0) {
    return {
      ok: false,
      error:
        '工作流节点缺少 class_type（请用 ComfyUI「Save (API Format)」导出，而不是普通 Save）: ' +
        invalid.slice(0, 3).map(([id]) => id).join(', '),
    };
  }
  return { ok: true, workflow };
}

// ─────────────────────────────── 绑定与注入 ───────────────────────────────

function normalizeTarget(entry, field) {
  if (entry == null) return [];
  if (Array.isArray(entry)) return entry.filter(Boolean);
  if (!isPlainObject(entry)) return [];
  if (ARRAY_FIELDS.has(field)) return [entry];
  return [entry];
}

function coerceValue(field, value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!NUMERIC_FIELDS.has(field)) return value;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * 按显式绑定注入参数。
 * @param {object} workflow 工作流节点图
 * @param {object} bindings 字段 → {node,input} | [{node,input}]
 * @param {object} params 参数值
 * @returns {{ prompt: object, applied: Array, missing: string[] }}
 */
function applyBindings(workflow, bindings, params) {
  const prompt = clone(workflow);
  const applied = [];
  const missing = [];
  for (const [field, spec] of Object.entries(bindings || {})) {
    if (!(field in BINDING_FIELDS)) continue;
    const rawValue = params ? params[field] : undefined;
    if (rawValue === undefined || rawValue === null || rawValue === '') continue;
    // 参考图为数组：按绑定顺序逐个注入，多余的图片忽略
    const targets = normalizeTarget(spec, field);
    if (targets.length === 0) continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    targets.forEach((target, index) => {
      if (!isPlainObject(target) || target.node == null) return;
      const nodeId = String(target.node);
      const input = target.input || 'text';
      const node = prompt[nodeId];
      if (!isPlainObject(node)) {
        missing.push(`${field} → 节点 ${nodeId}`);
        return;
      }
      const value = coerceValue(field, Array.isArray(rawValue) ? values[index] : rawValue);
      if (value === undefined) return;
      if (!isPlainObject(node.inputs)) node.inputs = {};
      node.inputs[input] = value;
      applied.push({ field, node: nodeId, input, value });
    });
  }
  return { prompt, applied, missing };
}

/**
 * 尺寸强制注入：有些工作流把 latent 宽高接到了 ResolutionSelector / 数值节点上，
 * 此时请求里的 size 完全被忽略（实测 T01-Krea2：请求 1280x720，出图 1536x2728 竖图）。
 * 只覆盖「宽高来源是分辨率/数值节点」的情况；宽高来自 GetImageSize 这类图像尺寸节点的
 * （如 D19 换装，输出画幅 = 参考图画幅）保持原样，避免破坏参考图 latent。
 */
const SIZE_SOURCE_LIKE = /ResolutionSelector|Primitive|IntNode|FloatNode|Int$|Float$/i;

function forceLatentSize(prompt, width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { prompt, applied: [] };
  const out = clone(prompt);
  const applied = [];
  for (const [nodeId, node] of Object.entries(out)) {
    if (!isPlainObject(node)) continue;
    if (!LATENT_CLASSES.has(String(node.class_type || ''))) continue;
    const inputs = isPlainObject(node.inputs) ? node.inputs : (node.inputs = {});
    const srcW = inputs.width;
    const srcH = inputs.height;
    const isLink = Array.isArray(srcW) || Array.isArray(srcH);
    if (isLink) {
      const srcId = Array.isArray(srcW) ? String(srcW[0]) : (Array.isArray(srcH) ? String(srcH[0]) : '');
      const srcNode = out[srcId];
      const cls = srcNode ? String(srcNode.class_type || '') : '';
      if (!SIZE_SOURCE_LIKE.test(cls)) continue; // 来源是图像尺寸（GetImageSize 等）→ 不动
      inputs.width = w;
      inputs.height = h;
      applied.push({ field: 'size', node: nodeId, input: 'width/height', value: `${w}x${h}` });
      continue;
    }
    if (srcW == null && srcH == null) continue;
    inputs.width = w;
    inputs.height = h;
    applied.push({ field: 'size', node: nodeId, input: 'width/height', value: `${w}x${h}` });
  }
  return { prompt: out, applied };
}

function titleOf(node) {
  const meta = node && node._meta;
  if (isPlainObject(meta)) return String(meta.title || meta.name || '');
  return '';
}

const LATENT_CLASSES = new Set([
  'EmptyLatentImage', 'EmptySD3LatentImage', 'EmptyFlux2LatentImage', 'EmptyLatentImageSDXL', 'EmptyLatentImageSD3',
]);

/**
 * 节点标题约定注入（与 comfyui-openai-api 代理规则对齐），仅在 bindings 为空时作为兜底。
 */
function injectLegacyTitles(workflow, params) {
  const prompt = clone(workflow);
  const applied = [];
  const missing = [];
  const refs = Array.isArray(params && params.reference_images)
    ? params.reference_images.filter(Boolean)
    : [];
  const setInput = (nodeId, node, input, field, value) => {
    if (value === undefined || value === '') return;
    if (!isPlainObject(node.inputs)) node.inputs = {};
    node.inputs[input] = value;
    applied.push({ field, node: nodeId, input, value, legacy: true });
  };

  for (const [nodeId, node] of Object.entries(prompt)) {
    if (!isPlainObject(node)) continue;
    const cls = String(node.class_type || '');
    const title = titleOf(node);
    const inputs = isPlainObject(node.inputs) ? node.inputs : {};

    // 文本：CLIPTextEncode 标题含 Positive / Negative
    if (/encode|text/i.test(cls) && 'text' in inputs) {
      if (/positive/i.test(title)) setInput(nodeId, node, 'text', 'positive', params.positive);
      else if (/negative/i.test(title)) setInput(nodeId, node, 'text', 'negative', params.negative);
      continue;
    }

    // 空 latent：宽高与批次
    if (LATENT_CLASSES.has(cls)) {
      setInput(nodeId, node, 'width', 'width', coerceValue('width', params.width));
      setInput(nodeId, node, 'height', 'height', coerceValue('height', params.height));
      setInput(nodeId, node, 'batch_size', 'batch_size', coerceValue('batch_size', params.batch_size));
      continue;
    }

    // LoadImage：Reference Image N / 首帧 / 尾帧
    if (cls === 'LoadImage') {
      const refMatch = title.match(/reference\s*image\s*(\d+)/i);
      if (refMatch) {
        const idx = Number(refMatch[1]) - 1;
        if (refs[idx]) setInput(nodeId, node, 'image', 'reference_images', refs[idx]);
        else if (refs.length > 0) missing.push(`${title}（参考图不足）`);
        continue;
      }
      if (/first\s*frame|首帧/i.test(title) && params.first_frame) {
        setInput(nodeId, node, 'image', 'first_frame', params.first_frame);
        continue;
      }
      if (/last\s*frame|尾帧/i.test(title) && params.last_frame) {
        setInput(nodeId, node, 'image', 'last_frame', params.last_frame);
        continue;
      }
      continue;
    }

    // 数值原语：标题 Width / Height / Duration / FPS
    if (/primitive|int|float/i.test(cls)) {
      for (const [field, re] of Object.entries({
        width: /^width$/i,
        height: /^height$/i,
        duration: /^(duration|seconds)$/i,
        fps: /^fps$/i,
        batch_size: /^(batch|batch_size)$/i,
      })) {
        if (re.test(title)) {
          setInput(nodeId, node, 'value' in inputs ? 'value' : Object.keys(inputs)[0], field, coerceValue(field, params[field]));
        }
      }
      continue;
    }

    // 采样器：种子
    if (/ksampler|randomnoise/i.test(cls)) {
      const key = 'noise_seed' in inputs ? 'noise_seed' : ('seed' in inputs ? 'seed' : null);
      if (key) setInput(nodeId, node, key, 'seed', coerceValue('seed', params.seed));
      if ('steps' in inputs) setInput(nodeId, node, 'steps', 'steps', coerceValue('steps', params.steps));
      if ('cfg' in inputs) setInput(nodeId, node, 'cfg', 'cfg', coerceValue('cfg', params.cfg));
      if ('denoise' in inputs) setInput(nodeId, node, 'denoise', 'denoise', coerceValue('denoise', params.denoise));
      if ('fps' in inputs) setInput(nodeId, node, 'fps', 'fps', coerceValue('fps', params.fps));
    }
  }
  return { prompt, applied, missing };
}

function stripEmpty(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null || v === '') continue;
    out[k] = v;
  }
  return out;
}

/**
 * 由工作流行 + 参数构建可提交的 prompt。
 * @param {object} parsed parseRow() 结果
 * @param {object} params { positive, negative, width, height, seed, reference_images: [inputName], ... }
 * @param {{ allowLegacyFallback?: boolean }} [opts]
 */
function buildPrompt(parsed, params, opts = {}) {
  if (!parsed || !isPlainObject(parsed.workflow)) return { ok: false, error: '工作流 JSON 无效' };
  const merged = { ...stripEmpty(parsed.defaults), ...stripEmpty(params) };
  const hasBindings = isPlainObject(parsed.bindings) && Object.keys(parsed.bindings).length > 0;
  let result;
  if (hasBindings) {
    result = applyBindings(parsed.workflow, parsed.bindings, merged);
  } else if (opts.allowLegacyFallback !== false) {
    result = injectLegacyTitles(parsed.workflow, merged);
  } else {
    return { ok: false, error: '工作流未配置字段绑定（bindings），无法注入参数' };
  }
  if (result.missing.length > 0) {
    return { ok: false, error: '绑定指向的节点不存在: ' + result.missing.join('、') };
  }
  // 让请求里的 size 真正生效（工作流自带 ResolutionSelector 时尤其需要）
  const forced = forceLatentSize(result.prompt, merged.width, merged.height);
  result.prompt = forced.prompt;
  if (forced.applied.length) result.applied = [...(result.applied || []), ...forced.applied];
  return {
    ok: true,
    prompt: result.prompt,
    applied: result.applied,
    legacy: !hasBindings,
  };
}

// ─────────────────────────────── 预检 ───────────────────────────────

function collectWorkflowMeta(workflow) {
  const classes = new Set();
  const models = [];
  for (const [nodeId, node] of Object.entries(workflow || {})) {
    if (!isPlainObject(node)) continue;
    if (node.class_type) classes.add(String(node.class_type));
    const inputs = isPlainObject(node.inputs) ? node.inputs : {};
    for (const [input, value] of Object.entries(inputs)) {
      if (!MODEL_INPUT_NAMES.has(input)) continue;
      if (typeof value !== 'string' || !value) continue;
      models.push({ node: nodeId, class_type: String(node.class_type || ''), input, value });
    }
  }
  return { classes: [...classes].sort(), models };
}

/**
 * 用 /object_info 校验节点与模型可用性。
 * @param {object} parsed parseRow() 结果
 * @param {object} objectInfo ComfyUI /object_info 返回
 */
function preflight(parsed, objectInfo) {
  const meta = collectWorkflowMeta(parsed && parsed.workflow);
  const info = isPlainObject(objectInfo) ? objectInfo : {};
  const missingClasses = meta.classes.filter((c) => !info[c]);
  const missingModels = [];
  for (const m of meta.models) {
    const nodeInfo = info[m.class_type];
    if (!isPlainObject(nodeInfo)) continue;
    const spec =
      (nodeInfo.input && nodeInfo.input.required && nodeInfo.input.required[m.input]) ||
      (nodeInfo.input && nodeInfo.input.optional && nodeInfo.input.optional[m.input]);
    if (!Array.isArray(spec)) continue;
    const options = Array.isArray(spec[0]) ? spec[0] : null;
    if (!options) continue;
    if (!options.includes(m.value)) missingModels.push(m);
  }
  return {
    ok: missingClasses.length === 0 && missingModels.length === 0,
    classes: meta.classes,
    models: meta.models,
    missingClasses,
    missingModels,
    legacy_bindings: !(parsed && parsed.bindings && Object.keys(parsed.bindings).length > 0),
  };
}

// ─────────────────────────────── DB 存取 ───────────────────────────────

function parseRow(row) {
  if (!row) return null;
  const validated = validateWorkflowJson(row.workflow_json);
  if (!validated.ok) return null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind || 'image',
    workflow: validated.workflow,
    bindings: parseJsonField(row.bindings, {}),
    defaults: parseJsonField(row.defaults, {}),
    instanceIds: parseJsonField(row.instance_ids, null),
    outputNodes: parseJsonField(row.output_nodes, null),
    requires: parseJsonField(row.requires, null),
    notes: row.notes || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowToItem(row, { withJson = true } = {}) {
  const item = {
    id: row.id,
    name: row.name,
    kind: row.kind || 'image',
    bindings: parseJsonField(row.bindings, {}),
    defaults: parseJsonField(row.defaults, {}),
    instance_ids: parseJsonField(row.instance_ids, null),
    output_nodes: parseJsonField(row.output_nodes, null),
    notes: row.notes || '',
    health_status: row.health_status || null,
    health: parseJsonField(row.health_json, null),
    health_checked_at: row.health_checked_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (withJson) {
    const parsed = parseJsonField(row.workflow_json, null);
    item.workflow = parsed;
  }
  return item;
}

function listWorkflows(db, { kind = '', withJson = false } = {}) {
  const sql = kind
    ? 'SELECT * FROM comfy_workflows WHERE deleted_at IS NULL AND kind = ? ORDER BY id DESC'
    : 'SELECT * FROM comfy_workflows WHERE deleted_at IS NULL ORDER BY id DESC';
  const rows = kind ? db.prepare(sql).all(String(kind)) : db.prepare(sql).all();
  return rows.map((r) => rowToItem(r, { withJson }));
}

function getWorkflow(db, id) {
  const row = db.prepare('SELECT * FROM comfy_workflows WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  return row ? rowToItem(row, { withJson: true }) : null;
}

function findWorkflowByName(db, name, kind) {
  if (!name) return null;
  const sql = kind
    ? 'SELECT * FROM comfy_workflows WHERE name = ? AND kind = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1'
    : 'SELECT * FROM comfy_workflows WHERE name = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1';
  const params = kind ? [String(name), String(kind)] : [String(name)];
  return db.prepare(sql).get(...params) || null;
}

function normalizeName(name) {
  return String(name == null ? '' : name).trim();
}

function createWorkflow(db, input) {
  const name = normalizeName(input.name);
  if (!name) return { ok: false, error: '工作流名称必填' };
  if (name.length > 80) return { ok: false, error: '工作流名称不能超过 80 字符' };
  const kind = String(input.kind || 'image').toLowerCase();
  if (!KINDS.includes(kind)) return { ok: false, error: 'kind 只能是 ' + KINDS.join('/') };
  const validated = validateWorkflowJson(input.workflow_json ?? input.workflow);
  if (!validated.ok) return { ok: false, error: validated.error };
  if (findWorkflowByName(db, name)) return { ok: false, error: '工作流名称已存在: ' + name };
  const now = new Date().toISOString();
  try {
    const info = db
      .prepare(
        `INSERT INTO comfy_workflows
           (name, kind, workflow_json, bindings, defaults, instance_ids, output_nodes, requires, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name,
        kind,
        JSON.stringify(validated.workflow),
        JSON.stringify(input.bindings || {}),
        JSON.stringify(input.defaults || {}),
        toDbJson(input.instance_ids),
        toDbJson(input.output_nodes),
        toDbJson(input.requires),
        input.notes ? String(input.notes) : null,
        now,
        now
      );
    return { ok: true, id: Number(info.lastInsertRowid) };
  } catch (e) {
    if (/unique/i.test(e.message || '')) return { ok: false, error: '工作流名称已存在: ' + name };
    return { ok: false, error: e.message };
  }
}

function updateWorkflow(db, id, patch = {}) {
  const existing = db.prepare('SELECT * FROM comfy_workflows WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!existing) return { ok: false, error: '工作流不存在' };
  const sets = [];
  const params = [];
  if (patch.name != null) {
    const name = normalizeName(patch.name);
    if (!name) return { ok: false, error: '工作流名称不能为空' };
    const dup = findWorkflowByName(db, name);
    if (dup && Number(dup.id) !== Number(id)) return { ok: false, error: '工作流名称已存在: ' + name };
    sets.push('name = ?');
    params.push(name);
  }
  if (patch.kind != null) {
    const kind = String(patch.kind).toLowerCase();
    if (!KINDS.includes(kind)) return { ok: false, error: 'kind 只能是 ' + KINDS.join('/') };
    sets.push('kind = ?');
    params.push(kind);
  }
  if (patch.workflow_json != null || patch.workflow != null) {
    const validated = validateWorkflowJson(patch.workflow_json ?? patch.workflow);
    if (!validated.ok) return { ok: false, error: validated.error };
    sets.push('workflow_json = ?');
    params.push(JSON.stringify(validated.workflow));
  }
  for (const [field, column] of [['bindings', 'bindings'], ['defaults', 'defaults']]) {
    if (patch[field] !== undefined) {
      sets.push(column + ' = ?');
      params.push(JSON.stringify(patch[field] || {}));
    }
  }
  for (const [field, column] of [
    ['instance_ids', 'instance_ids'],
    ['output_nodes', 'output_nodes'],
    ['requires', 'requires'],
  ]) {
    if (patch[field] !== undefined) {
      sets.push(column + ' = ?');
      params.push(toDbJson(patch[field]));
    }
  }
  if (patch.notes !== undefined) {
    sets.push('notes = ?');
    params.push(patch.notes == null ? null : String(patch.notes));
  }
  if (sets.length === 0) return { ok: true, id: Number(id) };
  sets.push('updated_at = ?');
  params.push(new Date().toISOString());
  params.push(Number(id));
  db.prepare(`UPDATE comfy_workflows SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return { ok: true, id: Number(id) };
}

/**
 * 保存工作流健康状态（由预检/导入后批量检查写入）
 * @param {'ok'|'missing'|'invalid'|'unknown'} status
 * @param {object} detail { config_id, missingClasses, missingModels, invalidValues, missingRequired, error }
 */
function setWorkflowHealth(db, id, status, detail) {
  const now = new Date().toISOString();
  try {
    db.prepare(
      'UPDATE comfy_workflows SET health_status = ?, health_json = ?, health_checked_at = ?, updated_at = updated_at WHERE id = ? AND deleted_at IS NULL'
    ).run(String(status), JSON.stringify(detail || {}), now, Number(id));
    return true;
  } catch (_) {
    return false;
  }
}

function clearWorkflowHealth(db, ids) {
  const list = Array.isArray(ids) ? ids : null;
  if (!list) {
    db.prepare('UPDATE comfy_workflows SET health_status = NULL, health_json = NULL, health_checked_at = NULL WHERE deleted_at IS NULL').run();
    return;
  }
  const stmt = db.prepare('UPDATE comfy_workflows SET health_status = NULL, health_json = NULL, health_checked_at = NULL WHERE id = ?');
  for (const id of list) stmt.run(Number(id));
}

function deleteWorkflow(db, id) {
  const info = db
    .prepare('UPDATE comfy_workflows SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .run(new Date().toISOString(), new Date().toISOString(), Number(id));
  return info.changes > 0;
}

// ─────────────────────────────── 参考图读取 ───────────────────────────────

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
};

function guessMimeFromName(name) {
  return MIME_BY_EXT[path.extname(String(name || '')).toLowerCase()] || 'image/png';
}

/**
 * 把参考图引用（本地相对路径 / /static URL / data URL / 公网 URL）读成 Buffer。
 * 失败返回 null，由调用方决定跳过还是报错。
 */
async function readImageBuffer(ref, opts = {}) {
  const s = String(ref == null ? '' : ref).trim();
  if (!s) return null;
  const { storage_local_path: storageRoot, fetchImpl } = opts;
  if (s.startsWith('data:')) {
    const m = s.match(/^data:[^;]+;base64,([\s\S]+)$/);
    if (!m) return null;
    try {
      return Buffer.from(m[1].replace(/\s/g, ''), 'base64');
    } catch (_) {
      return null;
    }
  }
  let rel = null;
  if (/^https?:\/\//i.test(s)) {
    if (/localhost|127\.0\.0\.1/i.test(s)) {
      rel = s.split('/static/')[1] || null;
      // 兼容少了 /static/ 的地址（历史数据/写错的 URL）：把路径当 storage 相对路径再试一次
      if (!rel) {
        try {
          const u = new URL(s);
          rel = decodeURIComponent(u.pathname || '').replace(/^\/+/, '') || null;
        } catch (_) {
          rel = null;
        }
      }
    }
  } else {
    rel = s.replace(/^\/+/, '');
  }
  if (rel && storageRoot) {
    // 兼容前端直接给的 /static/xxx 或 /xxx：静态前缀不属于 storage 目录
    const candidates = [rel];
    if (/^static[\\/]/i.test(rel)) candidates.push(rel.replace(/^static[\\/]+/i, ''));
    for (const c of candidates) {
      try {
        const abs = path.join(storageRoot, c);
        if (fs.existsSync(abs)) return fs.readFileSync(abs);
      } catch (_) {
        /* fallthrough */
      }
    }
  }
  if (/^https?:\/\//i.test(s)) {
    const f = fetchImpl || global.fetch;
    if (typeof f !== 'function') return null;
    try {
      const res = await f(s);
      if (!res || !res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      // 地址写错时服务器会回 index.html（200），当成图片上传后 ComfyUI 报
      // "cannot identify image file"；这里直接判失败，让上层打可定位的告警。
      const head = buf.slice(0, 64).toString('utf8').trim().toLowerCase();
      if (head.startsWith('<!doctype') || head.startsWith('<html')) return null;
      return buf;
    } catch (_) {
      return null;
    }
  }
  return null;
}

module.exports = {
  KINDS,
  BINDING_FIELDS,
  MODEL_INPUT_NAMES,
  validateWorkflowJson,
  applyBindings,
  injectLegacyTitles,
  buildPrompt,
  collectWorkflowMeta,
  preflight,
  parseRow,
  rowToItem,
  listWorkflows,
  getWorkflow,
  findWorkflowByName,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
  setWorkflowHealth,
  clearWorkflowHealth,
  readImageBuffer,
  guessMimeFromName,
  parseJsonField,
};
