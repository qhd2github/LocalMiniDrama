const { sha256 } = require('../hash');
const { fingerprintScript, listScriptEpisodes } = require('../scriptAnalysis');
const { validateExtractedAssets } = require('../assetValidation');

function listEpisodeAssets(db, episodeId) {
  const characters = db.prepare(
    `SELECT c.id, c.name, c.role, c.description, c.personality, c.appearance
     FROM characters c
     INNER JOIN episode_characters ec ON ec.character_id = c.id
     WHERE ec.episode_id = ? AND c.deleted_at IS NULL
     ORDER BY c.sort_order ASC, c.name ASC`
  ).all(Number(episodeId)).map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role || null,
    description: row.description ?? null,
    personality: row.personality ?? null,
    appearance: row.appearance ?? null,
  }));

  const scenes = db.prepare(
    `SELECT id, location, time, prompt
     FROM scenes
     WHERE episode_id = ? AND deleted_at IS NULL
     ORDER BY id ASC`
  ).all(Number(episodeId)).map((row) => ({
    id: row.id,
    location: row.location || '',
    time: row.time || '',
    prompt: row.prompt ?? null,
  }));

  const props = db.prepare(
    `SELECT id, name, type, description, prompt
     FROM props
     WHERE episode_id = ? AND deleted_at IS NULL
     ORDER BY id ASC`
  ).all(Number(episodeId)).map((row) => ({
    id: row.id,
    name: row.name || '',
    type: row.type || null,
    description: row.description ?? null,
    prompt: row.prompt ?? null,
  }));

  return { characters, scenes, props };
}

/**
 * 资产产出指纹：审批后若有人手工改了角色/场景/道具设定，资产审批和下游分镜都必须失效。
 * 角色/场景/道具的 id 是剧本引用键，因此指纹包含 id；内容字段全部参与指纹。
 */
function fingerprintAssets(db, episodeId) {
  const episode = db.prepare(
    'SELECT id, episode_number, title FROM episodes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(episodeId));
  if (!episode) return null;
  const assets = listEpisodeAssets(db, episodeId);
  return sha256({
    episode: {
      id: episode.id,
      episode_number: episode.episode_number,
      title: episode.title || '',
    },
    characters: assets.characters,
    scenes: assets.scenes,
    props: assets.props,
  });
}

/**
 * 汇总当前资产产物。run 和审批/漂移刷新共用，只读库。
 */
function buildAssetsArtifact(ctx, taskIdsOverride) {
  const episodes = listScriptEpisodes(ctx.db, ctx.production.drama_id);
  const episode = episodes[0] || null;
  if (!episode) {
    return {
      episode: null,
      task_ids: taskIdsOverride || ctx.step?.artifact?.task_ids || {},
      counts: { characters: 0, scenes: 0, props: 0 },
      characters: [],
      scenes: [],
      props: [],
      warnings: [{ code: 'ASSET_NO_EPISODE', message: '当前没有可用剧集，无法汇总资产' }],
    };
  }

  const assets = listEpisodeAssets(ctx.db, episode.id);
  const validation = validateExtractedAssets(episode.script_content || '', assets);

  return {
    episode: {
      id: episode.id,
      episode_number: episode.episode_number,
      title: episode.title,
    },
    task_ids: taskIdsOverride || ctx.step?.artifact?.task_ids || {},
    counts: {
      characters: assets.characters.length,
      scenes: assets.scenes.length,
      props: assets.props.length,
    },
    characters: assets.characters,
    scenes: assets.scenes,
    props: assets.props,
    warnings: validation.warnings,
  };
}

/**
 * 资产提取步骤：复用现有角色/场景/道具提取服务，按顺序发起异步任务并等待完成。
 * 完成后做一次映射校验，把缺失和可疑重复暴露给资产审批门。
 */
function createAssetsStep(deps = {}) {
  const extractCharacters = deps.extractCharacters || ((db, cfg, log, req) =>
    require('../../characterGenerationService').generateCharacters(db, cfg, log, req));
  const extractScenes = deps.extractScenes || ((db, cfg, log, episodeId) =>
    require('../../backgroundExtractionService').extractBackgroundsForEpisode(db, cfg, log, episodeId));
  const extractProps = deps.extractProps || ((db, log, episodeId, cfg) =>
    require('../../propExtractionService').extractPropsForEpisode(db, log, episodeId, cfg));
  const loadConfig = deps.loadConfig || (() => require('../../../config').loadConfig());

  return {
    key: 'assets',
    label: '角色/场景/道具提取',
    gate: 'review',
    dependsOn: ['script'],
    getInputHash(ctx) {
      const scriptHash = fingerprintScript(ctx.db, ctx.production.drama_id);
      if (!scriptHash) throw new Error('当前没有可用剧本，无法提取资产');
      return sha256({
        script_hash: scriptHash,
        style: ctx.config.style || null,
        genre: ctx.config.genre || null,
        aspect_ratio: ctx.config.aspect_ratio || null,
      });
    },
    getOutputHash(ctx) {
      const episodes = listScriptEpisodes(ctx.db, ctx.production.drama_id);
      if (!episodes.length) return null;
      return fingerprintAssets(ctx.db, episodes[0].id);
    },
    buildArtifact(ctx) {
      return buildAssetsArtifact(ctx);
    },
    async run(ctx) {
      const { db, log } = ctx;
      const episodes = listScriptEpisodes(db, ctx.production.drama_id);
      if (!episodes.length) throw new Error('没有可用剧本，无法提取资产');
      if (episodes.length > 1) throw new Error('当前阶段仅支持单集，检测到多个分集');

      const episode = episodes[0];
      const script = episode.script_content || '';
      if (!script.trim()) throw new Error('剧本内容为空，无法提取资产');

      const cfg = loadConfig();
      const taskIds = {};
      const startTask = async (kind, startFn) => {
        const taskId = startFn();
        if (!taskId) throw new Error(`${kind}任务创建失败`);
        taskIds[kind] = taskId;
        if (typeof ctx.setTaskId === 'function') ctx.setTaskId(taskId);
        await ctx.waitForTask(taskId);
      };

      // 先提取角色，再提取场景/道具；三类资产都要在分镜前就绪。
      await startTask('characters', () => extractCharacters(db, cfg, log, {
        drama_id: ctx.production.drama_id,
        episode_id: episode.id,
        outline: script,
      }));
      await startTask('scenes', () => extractScenes(db, cfg, log, episode.id));
      await startTask('props', () => extractProps(db, log, episode.id, cfg));

      return buildAssetsArtifact(ctx, taskIds);
    },
  };
}

module.exports = {
  createAssetsStep,
  listEpisodeAssets,
  fingerprintAssets,
  buildAssetsArtifact,
};
