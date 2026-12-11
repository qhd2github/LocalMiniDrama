'use strict';

/**
 * 背景音乐：风格描述 → ComfyUI 音频工作流
 */
function routes(db, log, cfg) {
  const musicService = require('../services/musicService');
  const response = require('../response');
  return {
    /** 可用音频工作流列表 */
    models: (req, res) => {
      try {
        response.success(res, { models: musicService.listModels(db) });
      } catch (err) {
        log.error('music models', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    list: (req, res) => {
      try {
        const items = musicService.list(db, {
          dramaId: req.query?.drama_id,
          episodeId: req.query?.episode_id,
        });
        response.success(res, { items });
      } catch (err) {
        log.error('music list', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    generate: (req, res) => {
      try {
        const body = req.body || {};
        const out = musicService.generate(db, log, cfg, {
          drama_id: body.drama_id,
          episode_id: body.episode_id,
          prompt: body.prompt,
          model: body.model,
        });
        if (!out.ok) return response.badRequest(res, out.error);
        response.success(res, { id: out.id, task_id: out.task_id, item: out.item });
      } catch (err) {
        log.error('music generate', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    remove: (req, res) => {
      try {
        const ok = musicService.deleteById(db, req.params.id);
        if (!ok) return response.notFound(res, '记录不存在');
        response.success(res, { ok: true });
      } catch (err) {
        log.error('music delete', { error: err.message });
        response.internalError(res, err.message);
      }
    },
  };
}

module.exports = routes;
