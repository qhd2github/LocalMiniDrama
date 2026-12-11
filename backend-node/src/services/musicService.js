'use strict';

/**
 * 背景音乐生成：用户输入风格描述 → 调 ComfyUI「音频」工作流 → 落盘到项目 music 目录。
 *
 * 与图片/视频链路的差异：这里不做参考图、不做画幅，只把风格描述注入工作流的
 * `positive` 绑定（部分音乐工作流还吃 duration/seed），产物按 kind='audio' 收集。
 */

const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');

const DEFAULTS = {
  timeoutMs: 10 * 60 * 1000,
  intervalMs: 2000,
};

const activeMusicJobs = new Set();

function resolveStoragePath(cfg) {
  const p = cfg?.storage?.local_path;
  return path.isAbsolute(p) ? p : path.join(process.cwd(), p || './data/storage');
}

/** 可用音乐工作流：kind='audio' 且 health_status='ok' */
function listModels(db) {
  try {
    return db
      .prepare(
        "SELECT name, health_status FROM comfy_workflows WHERE kind = 'audio' AND deleted_at IS NULL ORDER BY name"
      )
      .all()
      .map((r) => ({ name: r.name, health: r.health_status }));
  } catch (_) {
    return [];
  }
}

/** 取一个能用的 ComfyUI 配置：优先 audio → video → image 的默认项 */
function pickComfyConfig(db, cfg) {
  const aiConfigService = require('./aiConfigService');
  for (const type of ['audio', 'video', 'image']) {
    try {
      const list = aiConfigService.listConfigs(db, type) || [];
      const comfy = list.find((c) => String(c.provider || '').toLowerCase().includes('comfy') || String(c.api_protocol || '').toLowerCase() === 'comfyui');
      if (comfy) return aiConfigService.getConfig(db, comfy.id) || comfy;
    } catch (_) {}
  }
  return null;
}

function list(db, { dramaId = null, episodeId = null } = {}) {
  const where = ['deleted_at IS NULL'];
  const params = [];
  if (dramaId != null && Number.isFinite(Number(dramaId))) {
    where.push('drama_id = ?');
    params.push(Number(dramaId));
  }
  if (episodeId != null && Number.isFinite(Number(episodeId))) {
    where.push('(episode_id = ? OR episode_id IS NULL)');
    params.push(Number(episodeId));
  }
  return db
    .prepare(`SELECT * FROM music_generations WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 50`)
    .all(...params);
}

function getById(db, id) {
  return db.prepare('SELECT * FROM music_generations WHERE id = ? AND deleted_at IS NULL').get(Number(id));
}

function deleteById(db, id) {
  const now = new Date().toISOString();
  return db.prepare('UPDATE music_generations SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .run(now, now, Number(id)).changes > 0;
}

/** 音频落盘：projects/<proj>/music/mus_<id>_<rand>.<ext> */
function saveAudio(db, storagePath, dramaId, id, buffer, filename) {
  const storageLayout = require('./storageLayout');
  let relDir = 'library/music';
  try {
    const sub = storageLayout.getProjectStorageSubdir(db, dramaId);
    if (sub) relDir = String(sub).split(String.fromCharCode(92)).join('/') + '/music';
  } catch (_) {}
  const ext = (String(filename || '').match(/\.(mp3|wav|flac|ogg|m4a|aac)$/i) || [])[1] || 'mp3';
  const name = `mus_${id}_${randomUUID().slice(0, 8)}.${ext.toLowerCase()}`;
  const absDir = path.join(storagePath, relDir);
  fs.mkdirSync(absDir, { recursive: true });
  fs.writeFileSync(path.join(absDir, name), buffer);
  return { rel: `${relDir}/${name}`, ext };
}

/** 真实执行：提交 → 等产物 → 落盘 */
async function processMusic(db, log, id, cfg) {
  if (activeMusicJobs.has(id)) return;
  activeMusicJobs.add(id);
  const nowIso = () => new Date().toISOString();
  try {
    const row = getById(db, id);
    if (!row) return;
    const comfy = require('./comfyuiClient');
    const workflowStore = require('./comfyuiWorkflow');
    const taskService = require('./taskService');

    const config = pickComfyConfig(db, cfg);
    if (!config) throw new Error('没有可用的 ComfyUI 配置，请先在「AI 配置」接入');
    const modelName = row.model || (listModels(db)[0] || {}).name;
    if (!modelName) throw new Error('还没有「音频」类型的工作流，请先在 ComfyUI 工作流里导入并设为 audio 类型');
    const wfRow = workflowStore.findWorkflowByName(db, modelName, 'audio');
    if (!wfRow) throw new Error(`音频工作流「${modelName}」未注册（kind=audio）`);
    const parsed = workflowStore.parseRow(wfRow);
    if (!parsed) throw new Error(`工作流「${modelName}」的 JSON 无法解析`);

    const built = workflowStore.buildPrompt(parsed, {
      positive: row.prompt,
      negative: '',
      seed: Math.floor(Math.random() * 2147483647),
      batch_size: 1,
    });
    if (!built.ok) throw new Error(built.error || '工作流参数注入失败');

    log.info('[音乐] 提交 ComfyUI 音频工作流', { id, workflow: modelName, config_id: config.id });
    const submitted = await comfy.submitPrompt(config, built.prompt, {});
    const promptId = submitted.prompt_id;
    const entry = await comfy.waitForPrompt(config, promptId, {
      timeoutMs: DEFAULTS.timeoutMs,
      intervalMs: DEFAULTS.intervalMs,
      onTick: ({ elapsed }) => {
        if (elapsed > 0 && elapsed % 30000 < 2200) {
          log.info('[音乐] 等待产物', { id, elapsed_ms: elapsed, prompt_id: promptId });
        }
      },
    });
    const files = comfy.collectOutputFiles(entry, { kind: 'audio', outputNodes: parsed.outputNodes });
    if (files.length === 0) throw new Error('工作流没有返回音频产物（检查输出节点 / 是否 audio 工作流）');
    const file = files[0];
    const dl = await comfy.downloadOutput(config, file, {});

    return { ok: true, buffer: dl.buffer, filename: file.filename, promptId };
  } catch (err) {
    const msg = (err && err.message) || '音乐生成失败';
    log.warn('[音乐] 生成失败', { id, error: msg });
    db.prepare("UPDATE music_generations SET status='failed', error_msg=?, updated_at=? WHERE id=?")
      .run(msg, nowIso(), id);
    try {
      const row = getById(db, id);
      if (row?.task_id) require('./taskService').updateTaskError(db, row.task_id, msg);
    } catch (_) {}
    return { ok: false, error: msg };
  } finally {
    activeMusicJobs.delete(id);
  }
}

/** 对外：创建一条生成记录并后台执行 */
function generate(db, log, cfg, { drama_id, episode_id, prompt, model } = {}) {
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, error: '请先填写想要的音乐风格描述' };
  const taskService = require('./taskService');
  const now = new Date().toISOString();
  const task = taskService.createTask(db, log, 'music_generation', String(drama_id || ''));
  db.prepare(
    `INSERT INTO music_generations (drama_id, episode_id, prompt, model, status, task_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'processing', ?, ?, ?)`
  ).run(
    drama_id != null ? Number(drama_id) : null,
    episode_id != null ? Number(episode_id) : null,
    text,
    model ? String(model) : null,
    task.id,
    now,
    now
  );
  const id = db.prepare('SELECT last_insert_rowid() as id').get().id;

  setImmediate(() => {
    Promise.resolve()
      .then(() => processMusic(db, log, id, cfg))
      .then((out) => {
        if (!out || !out.ok) return;
        try {
          const storagePath = resolveStoragePath(cfg);
          const saved = saveAudio(db, storagePath, drama_id, id, out.buffer, out.filename);
          const url = '/static/' + saved.rel;
          db.prepare('UPDATE music_generations SET status=?, local_path=?, audio_url=?, updated_at=? WHERE id=?')
            .run('completed', saved.rel, url, new Date().toISOString(), id);
          const row = getById(db, id);
          if (row?.task_id) taskService.updateTaskStatus(db, row.task_id, 'completed', 100, '背景音乐已生成');
          log.info('[音乐] 完成', { id, local_path: saved.rel, bytes: out.buffer.length });
        } catch (e) {
          log.error('[音乐] 落盘失败', { id, error: e.message });
          db.prepare("UPDATE music_generations SET status='failed', error_msg=?, updated_at=? WHERE id=?")
            .run('音频落盘失败：' + e.message, new Date().toISOString(), id);
        }
      })
      .catch((err) => {
        log.error('[音乐] 未捕获异常', { id, error: err && err.message });
      });
  });

  return { ok: true, id, task_id: task.id, item: getById(db, id) };
}

module.exports = {
  listModels,
  list,
  getById,
  deleteById,
  generate,
  processMusic,
};
