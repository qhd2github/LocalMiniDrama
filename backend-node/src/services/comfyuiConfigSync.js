'use strict';

/**
 * ComfyUI 工作流 ↔ AI 配置模型列表同步（P0）
 *
 * 问题：`comfy_workflows` 里注册了工作流，但「AI 配置」的模型列表不会自动更新，
 * 导致新导入的工作流在「生成入口」的模型下拉里看不到。
 *
 * 规则：
 * - 只增不删（同步时）：保留用户原有的顺序与默认模型，仅在末尾追加缺失的工作流名；
 * - 删除工作流时：把该名称从对应配置的模型列表里移除（否则下拉里会留下永远失败的僵尸项）；
 * - kind → service_type 严格一对一，避免把 upscale 工作流塞进 image 下拉：
 *     image → image / storyboard_image，video → video，upscale → upscale，inpaint → inpaint。
 */

const aiConfigService = require('./aiConfigService');

const COMFY_PROVIDERS = new Set(['comfyui', 'comfy']);

const KIND_SERVICE_TYPES = {
  image: ['image', 'storyboard_image'],
  video: ['video'],
  upscale: ['upscale'],
  inpaint: ['inpaint'],
};

const ALL_KINDS = Object.keys(KIND_SERVICE_TYPES);

function isComfyConfig(config) {
  if (!config) return false;
  const provider = String(config.provider || '').toLowerCase();
  const protocol = String(config.api_protocol || '').toLowerCase();
  return COMFY_PROVIDERS.has(provider) || protocol === 'comfyui';
}

function modelListOf(config) {
  if (!config) return [];
  if (Array.isArray(config.model)) return config.model.map((m) => String(m == null ? '' : m)).filter(Boolean);
  const one = config.model == null ? '' : String(config.model).trim();
  return one ? [one] : [];
}

/** 某种 kind 下已注册的工作流名（按创建顺序） */
function workflowNamesOfKind(db, kind) {
  try {
    return db
      .prepare('SELECT name FROM comfy_workflows WHERE deleted_at IS NULL AND kind = ? ORDER BY id')
      .all(String(kind))
      .map((r) => String(r.name || '').trim())
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function listComfyConfigsOfType(db, serviceType) {
  return aiConfigService.listConfigs(db, serviceType).filter((c) => c.is_active !== false && isComfyConfig(c));
}

/**
 * 把已注册的 ComfyUI 工作流名追加到对应 AI 配置的模型列表。
 * @param {object} db
 * @param {object} log
 * @param {{kinds?: string[]}} [opts] 只同步指定 kind（默认全部）
 * @returns {{added: number, configs: Array<{config_id:number,config_name:string,service_type:string,kind:string,added:string[]}>}}
 */
function syncWorkflowModelsToConfigs(db, log, opts = {}) {
  const kinds = Array.isArray(opts.kinds) && opts.kinds.length
    ? opts.kinds.filter((k) => ALL_KINDS.includes(k))
    : ALL_KINDS;
  const report = { kinds, added: 0, configs: [] };
  for (const kind of kinds) {
    const names = workflowNamesOfKind(db, kind);
    if (names.length === 0) continue;
    for (const serviceType of KIND_SERVICE_TYPES[kind] || []) {
      for (const cfg of listComfyConfigsOfType(db, serviceType)) {
        const current = modelListOf(cfg);
        const existing = new Set(current);
        const missing = names.filter((n) => !existing.has(n));
        if (missing.length === 0) continue;
        const next = [...current, ...missing];
        aiConfigService.updateConfig(db, log, cfg.id, { model: next });
        report.added += missing.length;
        report.configs.push({
          config_id: cfg.id,
          config_name: cfg.name,
          service_type: serviceType,
          kind,
          added: missing,
        });
        if (log && typeof log.info === 'function') {
          log.info('[ComfyUI] 工作流已同步到 AI 配置模型列表', {
            config_id: cfg.id,
            config_name: cfg.name,
            service_type: serviceType,
            kind,
            added: missing.length,
          });
        }
      }
    }
  }
  return report;
}

/**
 * 工作流被删除后，把它的名称从所有 ComfyUI 配置的模型列表里移除。
 * @returns {{removed: number, configs: number[]}}
 */
function removeWorkflowModelFromConfigs(db, log, name) {
  const target = String(name || '').trim();
  const out = { removed: 0, configs: [] };
  if (!target) return out;
  const seen = new Set();
  for (const serviceType of new Set(Object.values(KIND_SERVICE_TYPES).flat())) {
    for (const cfg of listComfyConfigsOfType(db, serviceType)) {
      if (seen.has(cfg.id)) continue;
      seen.add(cfg.id);
      const current = modelListOf(cfg);
      if (!current.includes(target)) continue;
      const next = current.filter((m) => m !== target);
      aiConfigService.updateConfig(db, log, cfg.id, { model: next });
      out.removed += 1;
      out.configs.push(cfg.id);
      if (log && typeof log.info === 'function') {
        log.info('[ComfyUI] 工作流已从 AI 配置模型列表移除', {
          config_id: cfg.id,
          config_name: cfg.name,
          name: target,
        });
      }
    }
  }
  return out;
}

module.exports = {
  KIND_SERVICE_TYPES,
  isComfyConfig,
  syncWorkflowModelsToConfigs,
  removeWorkflowModelFromConfigs,
};
