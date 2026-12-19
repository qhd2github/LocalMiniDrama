const response = require('../response');
const episodeSceneService = require('../services/episodeSceneService');
const sceneGroupRegenerationService = require('../services/sceneGroupRegenerationService');

function list(db, log) {
  return (req, res) => {
    try {
      const result = episodeSceneService.listScenes(db, req.params.episode_id);
      response.success(res, result);
    } catch (err) {
      log.error('episode scenes list', { error: err.message, episode_id: req.params.episode_id });
      response.internalError(res, err.message || '获取场次失败');
    }
  };
}

function parse(db, log) {
  return async (req, res) => {
    try {
      const result = await episodeSceneService.parseScenes(
        db,
        log,
        req.params.episode_id,
        req.body || {}
      );
      response.success(res, result);
    } catch (err) {
      log.error('episode scenes parse', { error: err.message, episode_id: req.params.episode_id });
      response.badRequest(res, err.message || '拆场失败');
    }
  };
}

function update(db, log) {
  return (req, res) => {
    try {
      const scene = episodeSceneService.updateScene(db, req.params.id, req.body || {});
      if (!scene) return response.notFound(res, '场次不存在');
      response.success(res, scene);
    } catch (err) {
      log.error('episode scene update', { error: err.message, id: req.params.id });
      response.internalError(res, err.message || '更新场次失败');
    }
  };
}

function regenerateGroup(db, log) {
  return (req, res) => {
    try {
      const out = sceneGroupRegenerationService.regenerateSceneGroupStoryboards(
        db,
        log,
        req.params.episode_id,
        req.params.scene_id,
        req.params.group_index,
        req.body || {}
      );
      response.success(res, out);
    } catch (err) {
      log.error('episode scene group regenerate', {
        error: err.message,
        episode_id: req.params.episode_id,
        scene_id: req.params.scene_id,
        group_index: req.params.group_index,
      });
      response.badRequest(res, err.message || '镜组镜头表重做失败');
    }
  };
}

module.exports = function episodeSceneRoutes(db, log) {
  return {
    list: list(db, log),
    parse: parse(db, log),
    update: update(db, log),
    regenerateGroup: regenerateGroup(db, log),
  };
};
