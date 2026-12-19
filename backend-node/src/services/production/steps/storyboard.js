const { sha256 } = require('../hash');
const {
  analyzeScript,
  fingerprintScript,
  listScriptEpisodes,
} = require('../scriptAnalysis');
const { fingerprintAssets, listEpisodeAssets } = require('./assets');
const {
  validateStoryboards,
  loadStoryboardRows,
  fingerprintStoryboards,
  normalizeCharacterRefs,
} = require('../storyboardValidation');

// 提示词/生成口径变化时递增，保证已有制片单会重新出分镜，而不是沿用旧提示词的结果。
const STORYBOARD_GENERATION_VERSION = 'mode-aware-cinematic-v1';

function round1(value) {
  return Math.round(Number(value) * 10) / 10;
}

function preview(text, length = 240) {
  const value = String(text || '');
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function parseTaskResult(task) {
  if (!task || task.result == null) return null;
  if (typeof task.result === 'object') return task.result;
  try {
    return JSON.parse(task.result);
  } catch (_) {
    return null;
  }
}

/**
 * 分镜生成参数统一在这里组装，同时用于 input_hash、实际生成和 artifact 展示。
 * 参数校验在 productionService.normalizeConfig 中完成；这里只做兜底。
 */
function buildStoryboardOptions(config = {}) {
  const storyboard = config.storyboard && typeof config.storyboard === 'object' ? config.storyboard : {};
  return {
    model: storyboard.model || (config.models && config.models.storyboard) || null,
    style: config.style || null,
    storyboard_count: storyboard.count ?? null,
    video_duration: storyboard.video_duration ?? config.target_duration_sec ?? null,
    aspect_ratio: config.aspect_ratio || '16:9',
    include_narration: storyboard.include_narration === true,
    universal_omni_storyboard: storyboard.universal_omni === true,
  };
}

function findEpisode(db, dramaId) {
  const episodes = listScriptEpisodes(db, dramaId);
  if (!episodes.length) return null;
  if (episodes.length > 1) throw new Error('当前阶段仅支持单集，检测到多个分集');
  return episodes[0];
}

function generationWarnings(task) {
  const result = parseTaskResult(task);
  if (!result) return [];
  if (!result.truncated && !result.error_message) return [];
  const warnings = [];
  if (result.truncated) {
    warnings.push({
      code: 'STORYBOARD_GENERATION_TRUNCATED',
      message: result.error_message
        ? `分镜生成被截断或连接中断，已保存部分分镜：${result.error_message}`
        : '分镜生成被截断，当前只有部分分镜；请确认是否需要缩小目标或重新生成',
    });
  }
  if (result.error_message && !result.truncated) {
    warnings.push({
      code: 'STORYBOARD_GENERATION_ERROR',
      message: `分镜生成返回了错误信息：${result.error_message}`,
    });
  }
  return warnings;
}

function characterSummaries(raw, assets) {
  const byId = new Map(assets.characters.map((item) => [Number(item.id), item]));
  const byName = new Map(assets.characters.map((item) => [String(item.name || '').trim(), item]));
  return normalizeCharacterRefs(raw).map((ref) => {
    const found = (ref.id != null ? byId.get(ref.id) : null)
      || (ref.name ? byName.get(String(ref.name).trim()) : null)
      || null;
    return {
      id: found ? found.id : ref.id,
      name: found ? found.name : ref.name,
      extracted: !!found,
    };
  });
}

function propSummaries(propIds, assets) {
  const byId = new Map(assets.props.map((item) => [Number(item.id), item]));
  return (Array.isArray(propIds) ? propIds : []).map((id) => {
    const found = byId.get(Number(id));
    return {
      id: Number(id),
      name: found ? found.name : null,
      extracted: !!found,
    };
  });
}

/**
 * 汇总当前分镜产物，作为分镜审批和漂移刷新时的 artifact。
 * 只读库，不触发任何模型或媒体生成。
 */
function buildStoryboardArtifact(ctx, options = {}) {
  const storyboardOptions = buildStoryboardOptions(ctx.config || {});
  let episode = null;
  try {
    episode = findEpisode(ctx.db, ctx.production.drama_id);
  } catch (err) {
    // 多集暂不支持；artifact 仍要让审批页能看到明确原因
    return {
      episode: null,
      task_id: options.taskId || ctx.step?.task_id || null,
      counts: { storyboards: 0, characters: 0, scenes: 0, props: 0 },
      total_duration_sec: 0,
      target_duration_sec: storyboardOptions.video_duration,
      generation: storyboardOptions,
      storyboards: [],
      warnings: [
        ...(options.extraWarnings || []),
        { code: 'STORYBOARD_UNSUPPORTED_EPISODES', message: err.message },
      ],
    };
  }

  if (!episode) {
    return {
      episode: null,
      task_id: options.taskId || ctx.step?.task_id || null,
      counts: { storyboards: 0, characters: 0, scenes: 0, props: 0 },
      total_duration_sec: 0,
      target_duration_sec: storyboardOptions.video_duration,
      generation: storyboardOptions,
      storyboards: [],
      warnings: [
        ...(options.extraWarnings || []),
        { code: 'STORYBOARD_NO_EPISODE', message: '当前没有可用剧集，无法汇总分镜' },
      ],
    };
  }

  const assets = listEpisodeAssets(ctx.db, episode.id);
  const rows = loadStoryboardRows(ctx.db, episode.id);
  const scriptAnalysis = analyzeScript(episode.script_content || '');
  const validation = validateStoryboards(rows, assets, {
    targetDurationSec: storyboardOptions.video_duration,
    targetShotCount: storyboardOptions.storyboard_count,
    scriptDialogueLines: scriptAnalysis.dialogue_lines,
  });
  const sceneById = new Map(assets.scenes.map((item) => [Number(item.id), item]));

  return {
    episode: {
      id: episode.id,
      episode_number: episode.episode_number,
      title: episode.title,
    },
    task_id: options.taskId || ctx.step?.task_id || null,
    counts: {
      storyboards: rows.length,
      characters: assets.characters.length,
      scenes: assets.scenes.length,
      props: assets.props.length,
    },
    target_duration_sec: storyboardOptions.video_duration,
    target_storyboard_count: storyboardOptions.storyboard_count,
    total_duration_sec: validation.total_duration_sec,
    duration_deviation_sec: validation.duration_deviation_sec,
    dialogue_coverage: validation.dialogue_coverage,
    generation: storyboardOptions,
    storyboards: rows.map((row) => {
      const scene = row.scene_id == null ? null : sceneById.get(Number(row.scene_id)) || null;
      return {
        id: row.id,
        storyboard_number: Number(row.storyboard_number) || 0,
        title: row.title || '',
        duration_sec: row.duration == null ? null : round1(row.duration),
        scene_id: row.scene_id == null ? null : Number(row.scene_id),
        scene_location: scene ? scene.location : null,
        location: row.location || '',
        time: row.time || '',
        characters: characterSummaries(row.characters, assets),
        props: propSummaries(row.prop_ids, assets),
        dialogue: row.dialogue || '',
        narration: row.narration || '',
        action: row.action || '',
        result: row.result || '',
        atmosphere: row.atmosphere || '',
        emotion: row.emotion || '',
        emotion_intensity: row.emotion_intensity == null ? null : Number(row.emotion_intensity),
        layout_description: row.layout_description || '',
        shot_type: row.shot_type || '',
        movement: row.movement || '',
        has_image_prompt: !!String(row.image_prompt || '').trim(),
        has_video_prompt: !!String(row.video_prompt || '').trim(),
        image_prompt_preview: preview(row.image_prompt),
        video_prompt_preview: preview(row.video_prompt),
        creation_mode: row.creation_mode === 'universal' ? 'universal' : 'classic',
      };
    }),
    warnings: [...(options.extraWarnings || []), ...validation.warnings],
  };
}

/**
 * 分镜步骤：依赖已提取并确认的资产，复用现有 episodeStoryboardService 生成分镜，
 * 等异步任务完成后读取 storyboards 并做确定性校验。
 */
function createStoryboardStep(deps = {}) {
  const generateStoryboard = deps.generateStoryboard || ((db, log, episodeId, options) =>
    require('../../dramaService').generateStoryboard(db, log, episodeId, options));

  return {
    key: 'storyboard',
    label: '分镜生成',
    gate: 'review',
    dependsOn: ['assets'],
    getInputHash(ctx) {
      const episode = findEpisode(ctx.db, ctx.production.drama_id);
      if (!episode) throw new Error('当前没有可用剧本，无法生成分镜');
      const scriptHash = fingerprintScript(ctx.db, ctx.production.drama_id);
      if (!scriptHash) throw new Error('当前没有可用剧本，无法生成分镜');
      const assetsHash = fingerprintAssets(ctx.db, episode.id);
      if (!assetsHash) throw new Error('当前没有可用资产，无法生成分镜');
      return sha256({
        generation_version: STORYBOARD_GENERATION_VERSION,
        script_hash: scriptHash,
        assets_hash: assetsHash,
        options: buildStoryboardOptions(ctx.config || {}),
      });
    },
    getOutputHash(ctx) {
      const episodes = listScriptEpisodes(ctx.db, ctx.production.drama_id);
      if (!episodes.length) return null;
      return fingerprintStoryboards(ctx.db, episodes[0].id);
    },
    buildArtifact(ctx) {
      return buildStoryboardArtifact(ctx);
    },
    async run(ctx) {
      const { db, log } = ctx;
      const episode = findEpisode(db, ctx.production.drama_id);
      if (!episode) throw new Error('当前没有可用剧本，无法生成分镜');
      if (!String(episode.script_content || '').trim()) throw new Error('剧本内容为空，无法生成分镜');

      const assets = listEpisodeAssets(db, episode.id);
      if (assets.characters.length === 0) {
        throw new Error('资产步骤没有提取到角色，请先重新运行或检查资产步骤');
      }
      if (assets.scenes.length === 0) {
        throw new Error('资产步骤没有提取到场景，请先重新运行或检查资产步骤');
      }

      const options = buildStoryboardOptions(ctx.config || {});
      const generated = await generateStoryboard(db, log, episode.id, options);
      const taskId = typeof generated === 'string' ? generated : generated && generated.task_id;
      if (!taskId) throw new Error('分镜生成任务创建失败');
      if (typeof ctx.setTaskId === 'function') ctx.setTaskId(taskId);
      const task = await ctx.waitForTask(taskId);

      const artifact = buildStoryboardArtifact(ctx, {
        taskId,
        extraWarnings: generationWarnings(task),
      });
      if (artifact.counts.storyboards === 0) {
        throw new Error('分镜生成完成，但没有保存任何分镜');
      }
      return artifact;
    },
  };
}

module.exports = {
  createStoryboardStep,
  buildStoryboardArtifact,
  buildStoryboardOptions,
  STORYBOARD_GENERATION_VERSION,
};
