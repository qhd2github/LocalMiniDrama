'use strict';

/**
 * ComfyUI 工作流管理 / 实例探针（C1）
 * 所有接口都在 /api/v1/comfyui 下，见 docs/plans/2026-11-27-comfyui-integration.md 5.3
 */

const response = require('../response');
const aiConfigService = require('../services/aiConfigService');
const workflowStore = require('../services/comfyuiWorkflow');
const comfyClient = require('../services/comfyuiClient');
const configSync = require('../services/comfyuiConfigSync');

const COMFY_PROVIDERS = new Set(['comfyui', 'comfy']);
const SERVICE_TYPES_BY_KIND = {
  image: ['image', 'storyboard_image'],
  video: ['video'],
  upscale: ['upscale', 'image'],
  inpaint: ['image'],
};

function isComfyConfig(config) {
  if (!config) return false;
  const provider = String(config.provider || '').toLowerCase();
  const protocol = String(config.api_protocol || '').toLowerCase();
  return COMFY_PROVIDERS.has(provider) || protocol === 'comfyui';
}

function routes(db, log) {
  function listComfyConfigs(kind = 'image') {
    const types = SERVICE_TYPES_BY_KIND[kind] || SERVICE_TYPES_BY_KIND.image;
    const all = [];
    for (const type of types) {
      for (const cfg of aiConfigService.listConfigs(db, type)) {
        if (cfg.is_active && isComfyConfig(cfg)) all.push(cfg);
      }
    }
    // 去重（同一配置可能出现在多个 service_type 查询里）
    const seen = new Set();
    return all.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  }

  function pickConfig(configId, kind = 'image') {
    if (configId != null && String(configId).trim() !== '') {
      const cfg = aiConfigService.getConfig(db, Number(configId));
      return cfg && isComfyConfig(cfg) ? cfg : null;
    }
    const list = listComfyConfigs(kind);
    return list.find((c) => c.is_default) || list[0] || null;
  }

  function requireConfig(req, res, kind) {
    const cfg = pickConfig(req.body?.config_id ?? req.query?.config_id, kind);
    if (!cfg) {
      response.badRequest(res, '没有可用的 ComfyUI 配置。请先在「AI 配置」中添加 provider/comfyui、接口规范 comfyui 的图片或视频配置');
      return null;
    }
    return cfg;
  }

  /** 工作流 JSON 里声明的实例限制（instance_ids）是否允许当前配置 */
  function instanceAllowed(workflow, config) {
    const ids = workflow && workflow.instanceIds;
    if (!Array.isArray(ids) || ids.length === 0) return true;
    return ids.map(String).includes(String(config.id));
  }

  function loadWorkflowOr404(req, res) {
    const id = Number(req.params.id);
    const item = workflowStore.getWorkflow(db, id);
    if (!item) {
      response.notFound(res, '工作流不存在');
      return null;
    }
    return item;
  }

  return {
    listWorkflows: (req, res) => {
      try {
        const kind = String(req.query?.kind || '').trim();
        const withJson = String(req.query?.include_workflow || '') === '1';
        const items = workflowStore.listWorkflows(db, { kind, withJson });
        response.success(res, {
          items,
          kinds: workflowStore.KINDS,
          binding_fields: workflowStore.BINDING_FIELDS,
          configs: listComfyConfigs(kind === 'video' ? 'video' : 'image').map((c) => ({
            id: c.id,
            name: c.name,
            service_type: c.service_type,
            base_url: c.base_url,
            is_default: c.is_default,
          })),
        });
      } catch (err) {
        log.error('comfyui listWorkflows', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    getWorkflow: (req, res) => {
      const item = loadWorkflowOr404(req, res);
      if (!item) return;
      response.success(res, item);
    },

    createWorkflow: (req, res) => {
      try {
        const result = workflowStore.createWorkflow(db, req.body || {});
        if (!result.ok) return response.badRequest(res, result.error);
        // 新注册的工作流立即写进 AI 配置的模型列表，否则下拉里看不到
        const modelSync = configSync.syncWorkflowModelsToConfigs(db, log, {
          kinds: [String(req.body?.kind || 'image').toLowerCase()],
        });
        log.info('comfyui workflow created', { id: result.id, name: req.body?.name, kind: req.body?.kind });
        response.created(res, { ...workflowStore.getWorkflow(db, result.id), model_sync: modelSync });
      } catch (err) {
        log.error('comfyui createWorkflow', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    updateWorkflow: (req, res) => {
      try {
        const before = workflowStore.getWorkflow(db, req.params.id);
        const result = workflowStore.updateWorkflow(db, req.params.id, req.body || {});
        if (!result.ok) return response.badRequest(res, result.error);
        const after = workflowStore.getWorkflow(db, result.id);
        // 改名：旧名从配置里移除，新名补进列表
        let renameSync = null;
        if (before && after && before.name !== after.name) {
          renameSync = configSync.removeWorkflowModelFromConfigs(db, log, before.name);
        }
        const modelSync = configSync.syncWorkflowModelsToConfigs(db, log, {
          kinds: [String(after?.kind || 'image').toLowerCase()],
        });
        response.success(res, { ...after, model_sync: modelSync, rename_sync: renameSync });
      } catch (err) {
        log.error('comfyui updateWorkflow', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    deleteWorkflow: (req, res) => {
      try {
        const before = workflowStore.getWorkflow(db, req.params.id);
        const ok = workflowStore.deleteWorkflow(db, req.params.id);
        if (!ok) return response.notFound(res, '工作流不存在');
        // 已删除的工作流名会永远生成失败，从配置模型列表里一并移除
        const modelSync = before ? configSync.removeWorkflowModelFromConfigs(db, log, before.name) : null;
        response.success(res, { id: Number(req.params.id), model_sync: modelSync });
      } catch (err) {
        log.error('comfyui deleteWorkflow', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    /** 用 /object_info 校验节点与模型 */
    preflight: async (req, res) => {
      const item = loadWorkflowOr404(req, res);
      if (!item) return;
      const cfg = requireConfig(req, res, item.kind);
      if (!cfg) return;
      if (!instanceAllowed(item, cfg)) {
        return response.badRequest(res, `工作流「${item.name}」未授权在配置「${cfg.name}」上运行（instance_ids 限制）`);
      }
      try {
        const parsed = workflowStore.parseRow(db.prepare('SELECT * FROM comfy_workflows WHERE id = ?').get(item.id));
        const info = await comfyClient.objectInfo(cfg, { noCache: req.body?.no_cache === true });
        const result = workflowStore.preflight(parsed, info);
        const status = !result.ok
          ? (result.missingClasses.length || result.missingModels.length ? 'missing' : 'invalid')
          : 'ok';
        workflowStore.setWorkflowHealth(db, item.id, status, {
          config_id: cfg.id,
          config_name: cfg.name,
          base_url: cfg.base_url,
          missingClasses: result.missingClasses,
          missingModels: result.missingModels,
        });
        response.success(res, {
          ...result,
          config: { id: cfg.id, name: cfg.name, base_url: cfg.base_url },
          health_status: status,
        });
      } catch (err) {
        log.error('comfyui preflight', { error: err.message, kind: err.kind });
        response.badRequest(res, err.message);
      }
    },

    /** 一键接入：给定 ComfyUI 地址 → 创建/更新 image/video/upscale 配置 → 导入实例工作流（同名覆盖） */
    provision: async (req, res) => {
      const body = req.body || {};
      const baseUrl = String(body.base_url || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(baseUrl)) {
        return response.badRequest(res, '请填写以 http:// 或 https:// 开头的 ComfyUI 地址');
      }
      try {
        const { loadConfig } = require('../config');
        if (aiConfigService.getVendorLockStatus(loadConfig()).enabled) {
          return response.badRequest(res, '当前为厂商锁定模式，不允许新增配置');
        }
      } catch (_) {}
      const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : undefined;
      const namePrefix = String(body.name || '').trim() || 'ComfyUI';

      // 1) 先探活，地址错了不要留下半套配置
      try {
        await comfyClient.systemStats({ base_url: baseUrl, api_key: apiKey || '' });
      } catch (err) {
        const hint = /40[13]/.test(String(err.message || ''))
          ? '；若该实例已开启鉴权，请在「鉴权凭据」填 API Token 或 用户名:密码'
          : '';
        return response.badRequest(res, `连不上 ComfyUI（${baseUrl}）：${err.message}${hint}`);
      }

      // 2) 三条配置：已存在同类型 ComfyUI 配置就改 base_url，否则新建
      const specs = [
        { service_type: 'image', name: `${namePrefix} 图像` },
        { service_type: 'video', name: `${namePrefix} 视频` },
        { service_type: 'upscale', name: `${namePrefix} 超分` },
      ];
      const configs = [];
      try {
        for (const spec of specs) {
          const existing = listComfyConfigs(spec.service_type).find((c) => c.service_type === spec.service_type);
          if (existing) {
            const patch = { base_url: baseUrl, is_default: true };
            if (apiKey !== undefined) patch.api_key = apiKey;
            const updated = aiConfigService.updateConfig(db, log, existing.id, patch);
            configs.push({ id: updated.id, service_type: spec.service_type, name: updated.name, action: 'updated' });
          } else {
            const created = aiConfigService.createConfig(db, log, {
              service_type: spec.service_type,
              provider: 'comfyui',
              api_protocol: 'comfyui',
              name: spec.name,
              base_url: baseUrl,
              api_key: apiKey || '',
              model: [],
              is_default: true,
            });
            configs.push({ id: created.id, service_type: spec.service_type, name: created.name, action: 'created' });
          }
        }
      } catch (err) {
        log.error('comfyui provision config', { error: err.message });
        return response.internalError(res, `写入 AI 配置失败：${err.message}`);
      }
      log.info('comfyui provision configs', { base_url: baseUrl, configs: configs.map((c) => `${c.service_type}:${c.action}`) });

      // 3) 导入该实例已保存的工作流（默认覆盖同名）
      const imageCfg = configs.find((c) => c.service_type === 'image');
      const cfgRow = aiConfigService.getConfig(db, imageCfg.id);
      let report = null;
      try {
        const svc = require('../services/comfyuiImportService');
        report = await svc.importFromInstance(db, log, cfgRow, { overwrite: body.overwrite !== false });
      } catch (err) {
        log.error('comfyui provision import', { error: err.message, kind: err.kind });
        return response.badRequest(res, `AI 配置已写入，但导入工作流失败：${err.message}`);
      }
      const modelSync = configSync.syncWorkflowModelsToConfigs(db, log, {
        kinds: ['image', 'video', 'upscale', 'inpaint', 'audio'],
      });
      response.success(res, {
        base_url: baseUrl,
        configs,
        imported: report.imported.length,
        updated: report.updated.length,
        skipped: report.skipped.length,
        total: report.total,
        skipped_detail: report.skipped.slice(0, 20),
        health: report.health && typeof report.health === 'object'
          ? { ok: report.health.ok, missing: report.health.missing, invalid: report.health.invalid }
          : report.health,
        models_added: modelSync.added,
      });
    },

    /** 只构建注入后的 prompt JSON，不提交（调试绑定用） */
    dryRun: (req, res) => {
      try {
        const item = loadWorkflowOr404(req, res);
        if (!item) return;
        const parsed = workflowStore.parseRow(
          db.prepare('SELECT * FROM comfy_workflows WHERE id = ?').get(item.id)
        );
        const body = req.body || {};
        const built = workflowStore.buildPrompt(parsed, {
          positive: body.prompt ?? body.positive,
          negative: body.negative_prompt ?? body.negative,
          width: body.width,
          height: body.height,
          batch_size: body.batch_size,
          seed: body.seed,
          steps: body.steps,
          cfg: body.cfg,
          denoise: body.denoise,
          fps: body.fps,
          duration: body.duration,
          first_frame: body.first_frame,
          last_frame: body.last_frame,
          image: body.image,
          mask: body.mask,
          reference_images: body.reference_images,
          local_prompts: body.local_prompts,
          global_prompt: body.global_prompt,
        });
        if (!built.ok) return response.badRequest(res, built.error);
        response.success(res, { prompt: built.prompt, applied: built.applied, legacy: built.legacy });
      } catch (err) {
        log.error('comfyui dryRun', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    /**
     * 真实试跑：复用图片生成链路（会写 image_generations 并返回 task_id），
     * 产物与正式生成一致走本地 /static。
     */
    testRun: (req, res) => {
      try {
        const item = loadWorkflowOr404(req, res);
        if (!item) return;
        if (item.kind !== 'image') {
          return response.badRequest(res, 'C1 阶段仅支持 image 类型工作流试跑');
        }
        const cfg = requireConfig(req, res, 'image');
        if (!cfg) return;
        if (!instanceAllowed(item, cfg)) {
          return response.badRequest(res, `工作流「${item.name}」未授权在配置「${cfg.name}」上运行`);
        }
        const body = req.body || {};
        const prompt = String(body.prompt || body.positive || 'a test image, masterpiece, best quality').trim();
        const imageService = require('../services/imageService');
        const created = imageService.create(db, log, {
          drama_id: 0,
          prompt,
          negative_prompt: body.negative_prompt || body.negative || '',
          model: item.name,
          provider: 'comfyui',
          size: body.size || null,
          aspect_ratio: body.aspect_ratio || null,
        });
        response.success(res, {
          task_id: created.task_id,
          id: created.id,
          status: created.status,
          model: item.name,
          config_id: cfg.id,
        });
      } catch (err) {
        log.error('comfyui testRun', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    /** 批量刷新工作流健康状态（节点/模型是否齐全），结果写回列表 */
    checkHealth: async (req, res) => {
      const cfg = requireConfig(req, res, 'image');
      if (!cfg) return;
      try {
        const svc = require('../services/comfyuiImportService');
        const summary = await svc.checkHealth(db, cfg, {
          ids: Array.isArray(req.body?.ids) ? req.body.ids : undefined,
          noCache: req.body?.no_cache === true,
        });
        response.success(res, summary);
      } catch (err) {
        log.error('comfyui checkHealth', { error: err.message, kind: err.kind });
        response.badRequest(res, err.message || '健康检查失败');
      }
    },

    /** 从 ComfyUI 用户目录（/userdata?dir=workflows）批量导入已保存的工作流 */
    importInstance: async (req, res) => {
      const cfg = requireConfig(req, res, 'image');
      if (!cfg) return;
      try {
        const svc = require('../services/comfyuiImportService');
        const report = await svc.importFromInstance(db, log, cfg, {
          overwrite: req.body?.overwrite === true,
          only: req.body?.only,
          limit: req.body?.limit,
        });
        // 导入后把工作流名同步进 AI 配置，否则新工作流在模型下拉里看不到
        const modelSync = configSync.syncWorkflowModelsToConfigs(db, log, {
          kinds: ['image', 'video', 'upscale', 'inpaint', 'audio'],
        });
        response.success(res, { ...report, model_sync: modelSync });
      } catch (err) {
        log.error('comfyui importInstance', { error: err.message, kind: err.kind });
        response.badRequest(res, err.message || '导入失败');
      }
    },

    /** 手动把已注册工作流同步进 AI 配置模型列表（只增不删） */
    syncModels: (req, res) => {
      try {
        const kinds = Array.isArray(req.body?.kinds) ? req.body.kinds : undefined;
        const report = configSync.syncWorkflowModelsToConfigs(db, log, { kinds });
        response.success(res, report);
      } catch (err) {
        log.error('comfyui syncModels', { error: err.message });
        response.internalError(res, err.message);
      }
    },

    systemStats: async (req, res) => {
      const cfg = requireConfig(req, res, String(req.query?.kind || 'image'));
      if (!cfg) return;
      try {
        const stats = await comfyClient.systemStats(cfg);
        response.success(res, { config: { id: cfg.id, name: cfg.name, base_url: cfg.base_url }, ...stats });
      } catch (err) {
        log.warn('comfyui systemStats', { error: err.message, kind: err.kind });
        response.badRequest(res, err.message);
      }
    },

    queue: async (req, res) => {
      const cfg = requireConfig(req, res, String(req.query?.kind || 'image'));
      if (!cfg) return;
      try {
        const q = await comfyClient.getQueue(cfg);
        response.success(res, { config: { id: cfg.id, base_url: cfg.base_url }, running: q.running, pending: q.pending });
      } catch (err) {
        log.warn('comfyui queue', { error: err.message, kind: err.kind });
        response.badRequest(res, err.message);
      }
    },

    interrupt: async (req, res) => {
      const cfg = requireConfig(req, res, String(req.body?.kind || 'image'));
      if (!cfg) return;
      const promptId = req.body?.prompt_id;
      if (!promptId) return response.badRequest(res, 'prompt_id 必填');
      try {
        const result = await comfyClient.cancelPrompt(cfg, promptId);
        response.success(res, result);
      } catch (err) {
        log.warn('comfyui interrupt', { error: err.message, kind: err.kind });
        response.badRequest(res, err.message);
      }
    },
  };
}

module.exports = routes;
