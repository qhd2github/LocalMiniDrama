const { sha256 } = require('../hash');
const {
  analyzeScript,
  fingerprintScript,
  listScriptEpisodes,
} = require('../scriptAnalysis');

/**
 * 模型偶尔会在文本中输出 U+FFFD 替换字符（例如场景标题里的分隔符）。
 * 这类字符不是有效中文内容，留在剧本里会被后续分镜提示词原样带下去，因此在入库后清掉。
 */
function stripReplacementChars(db, log, dramaId) {
  const rows = db.prepare(
    'SELECT id, script_content FROM episodes WHERE drama_id = ? AND deleted_at IS NULL'
  ).all(dramaId);
  let cleaned = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    const content = row.script_content;
    if (typeof content !== 'string' || !content.includes('\uFFFD')) continue;
    const next = content.replace(/\uFFFD+/g, '');
    if (next === content) continue;
    db.prepare('UPDATE episodes SET script_content = ?, updated_at = ? WHERE id = ?').run(next, now, row.id);
    cleaned += 1;
  }
  if (cleaned > 0 && log && typeof log.warn === 'function') {
    log.warn('Script text cleaned (removed U+FFFD)', { drama_id: dramaId, episodes: cleaned });
  }
  return cleaned;
}

/**
 * 汇总当前剧本产物：既作为 run 的返回值，也用于审批/漂移检测时刷新 artifact。
 * 只做读取与确定性分析，不写库。
 */
function buildScriptArtifact(ctx, taskIdOverride) {
  const episodes = listScriptEpisodes(ctx.db, ctx.production.drama_id);
  const warnings = [];
  const summaries = [];
  let totalDurationSec = 0;

  for (const episode of episodes) {
    const analysis = analyzeScript(episode.script_content);
    totalDurationSec += analysis.stats.estimated_duration_sec;
    for (const warning of analysis.warnings) {
      warnings.push({ ...warning, episode_number: episode.episode_number });
    }
    summaries.push({
      id: episode.id,
      episode_number: episode.episode_number,
      title: episode.title,
      script_chars: [...(episode.script_content || '')].length,
      script_preview: (episode.script_content || '').slice(0, 160),
      estimated_duration_sec: analysis.stats.estimated_duration_sec,
      hook_type: analysis.hook_type,
      scene_count: analysis.stats.scenes,
      dialogue_chars: analysis.stats.dialogue_chars,
      action_chars: analysis.stats.action_chars,
    });
  }

  return {
    task_id: taskIdOverride || ctx.step?.task_id || null,
    episode_count: episodes.length,
    estimated_duration_sec: Math.round(totalDurationSec * 10) / 10,
    hook_type: summaries.length === 1 ? summaries[0].hook_type : null,
    warnings,
    episodes: summaries,
  };
}

/**
 * 梗概 → 单集剧本。复用现有 storyGenerationService 的异步任务与落库逻辑，
 * 只负责发起、等待、汇总产物，不重复写提示词或持久化逻辑。
 */
function createScriptStep(deps = {}) {
  const storyService = deps.storyGenerationService || require('../../storyGenerationService');

  return {
    key: 'script',
    label: '梗概 → 剧本',
    gate: 'review',
    async getInputHash(ctx) {
      return sha256({
        premise: ctx.production.premise || '',
        style: ctx.config.style || null,
        genre: ctx.config.genre || null,
        episode_count: Number(ctx.config.episode_count) || 1,
      });
    },
    getOutputHash(ctx) {
      return fingerprintScript(ctx.db, ctx.production.drama_id);
    },
    buildArtifact(ctx) {
      return buildScriptArtifact(ctx);
    },
    async run(ctx) {
      const config = ctx.config || {};
      const episodeCount = Number(config.episode_count) || 1;
      const req = {
        drama_id: ctx.production.drama_id,
        premise: ctx.production.premise,
        style: config.style || undefined,
        drama_style: config.style || undefined,
        genre: config.genre || undefined,
        episode_count: episodeCount,
      };

      const taskId = storyService.startStoryGeneration(ctx.db, ctx.log, req);
      if (!taskId) throw new Error('剧本生成任务创建失败');
      if (typeof ctx.setTaskId === 'function') ctx.setTaskId(taskId);
      await ctx.waitForTask(taskId);
      stripReplacementChars(ctx.db, ctx.log, ctx.production.drama_id);
      const artifact = buildScriptArtifact(ctx, taskId);
      if (artifact.episode_count === 0) throw new Error('剧本生成完成，但没有保存任何分集');
      return artifact;
    },
  };
}

module.exports = { createScriptStep, stripReplacementChars, buildScriptArtifact };
