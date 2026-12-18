/**
 * 场次/镜组级「重新生成镜头表」。
 *
 * 只把当前镜组对应的剧本片段送给模型，不发送整集剧本；生成结果替换该镜组原有镜头，
 * 其他场次/镜组及已生成媒体保持不动。每个镜组的旧镜头软删，新镜头按原位置重新编号。
 *
 * 这里只负责「镜头表」。图片/视频由前端沿用现有单镜生成链路继续重做。
 */
const loadConfig = require('../config').loadConfig;
const settingsService = require('./settingsService');
const promptI18n = require('./promptI18n');
const aiClient = require('./aiClient');
const taskService = require('./taskService');
const parser = require('./episodeSceneParser');
const { safeParseAIJSON, extractFirstArray } = require('../utils/safeJson');
const { resolvedStreamStyleFromDrama } = require('../utils/dramaStyleMerge');
const { syncStoryboardCharacters } = require('./imageService');
const episodeStoryboardService = require('./episodeStoryboardService');
const sceneDefaults = require('../utils/storyboardSceneDefaults');

const MAX_TOKENS = 16384;

function nowIso() {
  return new Date().toISOString();
}

function parseJson(value, fallback = null) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch (_) {
    return fallback;
  }
}

function asStringArray(value) {
  const parsed = parseJson(value, value);
  if (Array.isArray(parsed)) return parsed.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  if (typeof parsed === 'string' && parsed.trim()) {
    return parsed.split(/[、,，;；/\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

function asNumberArray(value) {
  const parsed = parseJson(value, value);
  if (!Array.isArray(parsed)) return [];
  return parsed.map((x) => Number(x)).filter((n) => Number.isFinite(n));
}

function uniq(list) {
  return [...new Set((list || []).filter((x) => x != null && String(x).trim() !== ''))];
}

function escapeJsonString(s) {
  return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

function loadGroupScope(db, episodeId, sceneId, groupIndex) {
  const episode = db.prepare(
    'SELECT id, drama_id, episode_number, title, script_content, description FROM episodes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(episodeId));
  if (!episode) throw new Error('剧集不存在或无权限访问');

  const scene = db.prepare(
    'SELECT * FROM episode_scenes WHERE id = ? AND episode_id = ? AND deleted_at IS NULL'
  ).get(Number(sceneId), Number(episodeId));
  if (!scene) throw new Error('场次不存在或不属于当前集');

  const plan = parseJson(scene.plan_json, {}) || {};
  const groups = Array.isArray(plan.groups) ? plan.groups : [];
  const group = groups.find((g) => Number(g.group_index) === Number(groupIndex));
  if (!group) throw new Error('镜组不存在，请重新拆场');

  const lines = parser.normalizeScript(episode.script_content || episode.description || '').split('\n');
  const startLine = Number(group.source_start_line || scene.source_start_line || 0);
  const endLine = Number(group.source_end_line || scene.source_end_line || 0);
  if (!startLine || !endLine || endLine < startLine || startLine > lines.length) {
    throw new Error('该镜组的剧本行范围缺失，无法按片段重新拆镜');
  }
  const excerpt = episodeStoryboardService.stripStoryboardMeta(
    lines.slice(startLine - 1, Math.min(endLine, lines.length)).join('\n')
  ).trim();
  if (!excerpt) throw new Error('该镜组对应的剧本片段为空');

  const targetRows = db.prepare(
    `SELECT id, storyboard_number, scene_id, creation_mode
     FROM storyboards
     WHERE episode_id = ? AND deleted_at IS NULL
       AND episode_scene_id = ? AND shot_group_index = ?
     ORDER BY storyboard_number ASC, id ASC`
  ).all(Number(episodeId), Number(scene.id), Number(groupIndex));

  return {
    episode,
    scene,
    group,
    groupIndex: Number(group.group_index),
    plan,
    excerpt,
    startLine,
    endLine,
    targetRows,
  };
}

function resolveCharactersForPrompt(db, dramaId, scope) {
  const groupNames = asStringArray(scope.group.characters);
  const sceneNames = asStringArray(scope.scene.characters);
  const targetNames = [];
  for (const row of scope.targetRows || []) {
    const sbRow = db.prepare('SELECT characters FROM storyboards WHERE id = ? AND deleted_at IS NULL').get(Number(row.id));
    if (!sbRow) continue;
    const ids = asNumberArray(sbRow.characters);
    for (const id of ids) {
      const c = db.prepare('SELECT name FROM characters WHERE id = ? AND deleted_at IS NULL').get(id);
      if (c?.name) targetNames.push(String(c.name));
    }
  }
  const wanted = uniq(groupNames.length ? groupNames : (targetNames.length ? targetNames : sceneNames));
  if (wanted.length) {
    const placeholders = wanted.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT id, name FROM characters WHERE drama_id = ? AND deleted_at IS NULL AND name IN (${placeholders})
       ORDER BY sort_order ASC, name ASC`
    ).all(Number(dramaId), ...wanted);
    if (rows.length) return rows;
  }
  return db.prepare(
    'SELECT id, name FROM characters WHERE drama_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, name ASC'
  ).all(Number(dramaId));
}

function resolveScenesForPrompt(db, dramaId, episodeId, scope) {
  const all = episodeStoryboardService.listStoryboardScenes(db, dramaId, episodeId);
  if (!all.length) return [];
  const used = uniq((scope.targetRows || []).map((r) => Number(r.scene_id)).filter((n) => Number.isFinite(n)));
  let allowedIds = used;
  if (!allowedIds.length) {
    allowedIds = asNumberArray(scope.scene.visual_scene_ids);
  }
  if (allowedIds.length) {
    const set = new Set(allowedIds);
    const filtered = all.filter((s) => set.has(Number(s.id)));
    if (filtered.length) return filtered;
  }
  return all;
}

function resolvePropsForPrompt(db, dramaId, scope) {
  const all = db.prepare(
    'SELECT id, name, type FROM props WHERE drama_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(Number(dramaId));
  if (!all.length) return [];
  let propIds = [];
  for (const row of scope.targetRows || []) {
    const links = db.prepare('SELECT prop_id FROM storyboard_props WHERE storyboard_id = ?').all(Number(row.id));
    propIds.push(...links.map((l) => Number(l.prop_id)).filter((n) => Number.isFinite(n)));
  }
  propIds = uniq(propIds);
  if (!propIds.length) propIds = uniq(asNumberArray(scope.scene.prop_ids));
  if (propIds.length) {
    const set = new Set(propIds);
    const filtered = all.filter((p) => set.has(Number(p.id)));
    if (filtered.length) return filtered;
  }
  return all;
}

function groupOrderKey(sceneNo, groupIndex) {
  return [Number(sceneNo) || 0, Number(groupIndex) || 0];
}

function findNeighborContext(db, episodeId, sceneId, groupIndex) {
  const scenes = db.prepare(
    'SELECT * FROM episode_scenes WHERE episode_id = ? AND deleted_at IS NULL ORDER BY scene_no ASC, id ASC'
  ).all(Number(episodeId));
  const flat = [];
  for (const scene of scenes) {
    const plan = parseJson(scene.plan_json, {}) || {};
    for (const group of (Array.isArray(plan.groups) ? plan.groups : [])) {
      flat.push({
        sceneId: Number(scene.id),
        sceneNo: Number(scene.scene_no) || 0,
        groupIndex: Number(group.group_index) || 0,
        groupTitle: group.title || '',
      });
    }
  }
  flat.sort((a, b) => {
    const [as, ag] = groupOrderKey(a.sceneNo, a.groupIndex);
    const [bs, bg] = groupOrderKey(b.sceneNo, b.groupIndex);
    return as - bs || ag - bg;
  });
  const selfIndex = flat.findIndex((x) => x.sceneId === Number(sceneId) && x.groupIndex === Number(groupIndex));

  const findShot = (groupEntry, direction) => {
    if (!groupEntry) return null;
    return db.prepare(
      `SELECT title, action, result FROM storyboards
       WHERE episode_id = ? AND deleted_at IS NULL
         AND episode_scene_id = ? AND shot_group_index = ?
       ORDER BY storyboard_number ${direction === 'prev' ? 'DESC' : 'ASC'}, id ${direction === 'prev' ? 'DESC' : 'ASC'}
       LIMIT 1`
    ).get(Number(episodeId), groupEntry.sceneId, groupEntry.groupIndex);
  };

  let prev = null;
  for (let i = selfIndex - 1; i >= 0; i--) {
    const shot = findShot(flat[i], 'prev');
    if (shot) {
      prev = { group: flat[i], shot };
      break;
    }
  }
  let next = null;
  for (let i = selfIndex + 1; i < flat.length; i++) {
    const shot = findShot(flat[i], 'next');
    if (shot) {
      next = { group: flat[i], shot };
      break;
    }
  }
  return { prev, next };
}

function buildPrompt(db, log, scope, options = {}) {
  let cfg = loadConfig();
  try {
    const paceName = settingsService.getGlobalSetting(db, 'storyboard_pace', cfg?.storyboard?.pace || 'tight');
    const maxShot = settingsService.getGlobalSetting(db, 'storyboard_max_shot_seconds', cfg?.storyboard?.max_shot_seconds || 5);
    cfg = { ...cfg, __storyboardPace: paceName, __storyboardMaxShot: Number(maxShot) || 5 };
  } catch (_) {}

  const episode = scope.episode;
  const drama = db.prepare('SELECT style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(Number(episode.drama_id));
  const meta = parseJson(drama?.metadata, {}) || {};
  const style = resolvedStreamStyleFromDrama('', drama);
  const wantUniversalOmni = meta.storyboard_universal_omni === true;
  const wantNarration = meta.storyboard_include_narration === true;
  const isEn = promptI18n.isEnglish(cfg);
  const imageRatio = meta.aspect_ratio || cfg?.style?.default_video_ratio || '16:9';
  const characters = resolveCharactersForPrompt(db, episode.drama_id, scope);
  const scenes = resolveScenesForPrompt(db, episode.drama_id, episode.id, scope);
  const props = resolvePropsForPrompt(db, episode.drama_id, scope);

  const characterList = characters.length
    ? '[' + characters.map((c) => `{"id": ${c.id}, "name": "${escapeJsonString(c.name)}"}`).join(', ') + ']'
    : '无角色';
  const sceneList = scenes.length
    ? '[' + scenes.map((s) => `{"id": ${s.id}, "location": "${escapeJsonString(s.location)}", "time": "${escapeJsonString(s.time)}"}`).join(', ') + ']'
    : '无场景';
  const propList = props.length
    ? '[' + props.map((p) => `{"id": ${p.id}, "name": "${escapeJsonString(p.name)}"${p.type ? `, "type": "${escapeJsonString(p.type)}"` : ''}}`).join(', ') + ']'
    : '无道具';

  const scriptLabel = promptI18n.formatUserPrompt(cfg, 'script_content_label');
  const taskLabel = promptI18n.formatUserPrompt(cfg, 'task_label');
  const taskInstruction = promptI18n.formatUserPrompt(cfg, 'task_instruction');
  const charListLabel = promptI18n.formatUserPrompt(cfg, 'character_list_label');
  const charConstraint = promptI18n.formatUserPrompt(cfg, 'character_constraint');
  const sceneListLabel = promptI18n.formatUserPrompt(cfg, 'scene_list_label');
  const sceneConstraint = promptI18n.formatUserPrompt(cfg, 'scene_constraint');
  const propListLabel = promptI18n.formatUserPrompt(cfg, 'prop_list_label');
  const propConstraint = promptI18n.formatUserPrompt(cfg, 'prop_constraint');
  const suffix = promptI18n.getStoryboardUserPromptSuffix(cfg, null, { universalOmni: wantUniversalOmni });

  const sceneNo = scope.scene.scene_no ?? '';
  const groupNo = Number(scope.group.group_index) + 1;
  const sceneTitle = scope.scene.title || scope.scene.location || '';
  const groupTitle = scope.group.title || '';
  const scopeNote = isEn
    ? `[SCOPED REGENERATION — ONLY THIS SEGMENT]
This is the SCENE ${sceneNo} / GROUP ${groupNo}${groupTitle ? ` “${groupTitle}”` : ''} only (${sceneTitle}${scope.scene.location ? ` · ${scope.scene.location}` : ''}${scope.scene.time ? ` · ${scope.scene.time}` : ''}).
The script excerpt above is the entire scope for this regeneration. Do not use story content, characters or shots outside it. Redo the storyboard shots from scratch. Shot numbers are temporary; the system reassigns final numbers.`
    : `【局部重做——只处理本段】
本次只重做第 ${sceneNo} 场 · 镜组 ${groupNo}${groupTitle ? `「${groupTitle}」` : ''}（${sceneTitle}${scope.scene.location ? ` · ${scope.scene.location}` : ''}${scope.scene.time ? ` · ${scope.scene.time}` : ''}）。
上面的剧本片段就是本组要覆盖的全部内容，严禁使用片段之外的角色、剧情或镜头，也不要沿用到其他场次。请从零重新拆成镜头表；镜号从 1 开始连续即可，最终入库时系统会统一重排。`;

  const neighbor = findNeighborContext(db, episode.id, scope.scene.id, scope.groupIndex);
  const contextLines = [];
  if (neighbor.prev) {
    const shot = neighbor.prev.shot;
    const text = `${neighbor.prev.group.groupTitle || '上一组'} / ${shot.title || ''}：${[shot.action, shot.result].filter(Boolean).join('；')}`;
    contextLines.push(isEn
      ? `[Previous group's last shot — continuity reference only, do not repeat it in this scope] ${text.slice(0, 260)}`
      : `【上一组最后一镜（仅供衔接参考，不要写进本段）】${text.slice(0, 260)}`);
  }
  if (neighbor.next) {
    const shot = neighbor.next.shot;
    const text = `${neighbor.next.group.groupTitle || '下一组'} / ${shot.title || ''}：${shot.action || ''}`;
    contextLines.push(isEn
      ? `[Next group's first shot — continuity reference only, do not write it into this scope] ${text.slice(0, 260)}`
      : `【下一组第一镜（仅供衔接参考，不要提前写进本段）】${text.slice(0, 260)}`);
  }

  const scopeSystemBlock = isEn
    ? '\n\n[HIGHEST PRIORITY — SCOPED REGENERATION]\nOnly the script excerpt supplied by the user is in scope. Generate a complete shot list for that excerpt and nothing else. Never invent or include events, characters or shots from outside the excerpt. The system will replace this group\'s old shots and reassign final shot numbers.'
    : '\n\n【最高优先级——局部重做】\n你只能处理用户提供的这一段剧本，为该片段生成完整镜头表，不得出现片段以外的剧情、人物或镜头。系统会用本次结果替换本镜组原有镜头并重新编号。';

  let systemPrompt = promptI18n.getStoryboardSystemPrompt(cfg, { universalOmni: wantUniversalOmni });
  systemPrompt += scopeSystemBlock;
  if (wantNarration) systemPrompt += promptI18n.getStoryboardNarrationExtraInstructions(cfg);
  if (wantUniversalOmni) systemPrompt += promptI18n.getStoryboardUniversalOmniModeSuffix(cfg);

  const userPrompt = [
    scriptLabel,
    scope.excerpt,
    '',
    scopeNote,
    contextLines.length ? '' : null,
    ...contextLines,
    '',
    taskLabel,
    taskInstruction,
    '',
    charListLabel,
    characterList,
    '',
    charConstraint,
    '',
    sceneListLabel,
    sceneList,
    '',
    sceneConstraint,
    '',
    propListLabel,
    propList,
    '',
    propConstraint,
    suffix,
  ].filter((x) => x !== null && x !== undefined).join('\n');

  return {
    cfg,
    style,
    imageRatio,
    wantUniversalOmni,
    wantNarration,
    userPrompt,
    systemPrompt,
    episode,
    scene: scope.scene,
    group: scope.group,
  };
}

function buildCharacterAppearanceMap(db, dramaId) {
  const rows = db.prepare(
    'SELECT id, name, appearance FROM characters WHERE drama_id = ? AND deleted_at IS NULL ORDER BY name ASC'
  ).all(Number(dramaId));
  const map = {};
  for (const c of rows) {
    const appearance = String(c.appearance || '').trim();
    if (!appearance) continue;
    const line = c.name ? `「${c.name}」${appearance}` : appearance;
    map[String(c.id)] = line;
    if (c.name) map['name:' + String(c.name).trim()] = line;
  }
  return map;
}

async function processRegeneration(db, log, taskId, episodeId, sceneId, groupIndex, options = {}) {
  const startedAt = nowIso();
  try {
    const scope = loadGroupScope(db, episodeId, sceneId, groupIndex);
    const promptData = buildPrompt(db, log, scope, options);
    const episode = promptData.episode;

    taskService.updateTaskStatus(db, taskId, 'processing', 5, '正在读取本镜组剧本...');

    const text = await aiClient.generateText(db, log, 'text', promptData.userPrompt, promptData.systemPrompt, {
      scene_key: 'storyboard_extraction',
      model: options.model || undefined,
      temperature: 0.7,
      max_tokens: MAX_TOKENS,
    });
    taskService.updateTaskStatus(db, taskId, 'processing', 50, '镜头表生成完成，正在解析...');

    let parsedShots = [];
    const parseMeta = {};
    try {
      const parsed = safeParseAIJSON(text, null, log, parseMeta);
      parsedShots = extractFirstArray(parsed) || [];
    } catch (e) {
      throw new Error('解析镜头表失败：' + (e.message || e));
    }
    if (!Array.isArray(parsedShots) || parsedShots.length === 0) {
      throw new Error('AI 未返回任何镜头，已保留原镜头');
    }
    if (parseMeta.truncated) {
      throw new Error('AI 镜头表输出被截断，已保留原镜头，请重试');
    }
    parsedShots = parsedShots.filter((x) => x && typeof x === 'object');
    if (!parsedShots.length) throw new Error('AI 未返回有效镜头，已保留原镜头');

    taskService.updateTaskStatus(db, taskId, 'processing', 70, '正在替换镜组镜头...');
    const saveCfg = {
      ...promptData.cfg,
      style: {
        ...(promptData.cfg?.style || {}),
        default_video_ratio: promptData.imageRatio,
        default_image_ratio: promptData.imageRatio,
      },
    };
    const deriveOpts = {
      universalOmni: promptData.wantUniversalOmni,
      targetClipDuration: null,
      characterAppearances: buildCharacterAppearanceMap(db, episode.drama_id),
    };

    const saved = [];
    const tx = db.transaction(() => {
      const oldRows = db.prepare(
        `SELECT id, storyboard_number FROM storyboards
         WHERE episode_id = ? AND deleted_at IS NULL AND episode_scene_id = ? AND shot_group_index = ?
         ORDER BY storyboard_number ASC, id ASC`
      ).all(Number(episodeId), Number(sceneId), Number(groupIndex));
      const firstOldNumber = oldRows.length ? Number(oldRows[0].storyboard_number) : null;
      const maxRow = db.prepare(
        'SELECT MAX(storyboard_number) AS m FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL'
      ).get(Number(episodeId));
      const tempBase = Math.max(0, Number(maxRow?.m) || 0) + 1;

      // 临时镜号抬高：让新行先安全落库，随后再按原位置统一重排。
      const tempShots = parsedShots.map((shot, i) => ({
        ...shot,
        shot_number: tempBase + i,
        storyboard_number: tempBase + i,
      }));

      // skipShotNumbers 传非 null，saveStoryboards 不会删除全部分镜。
      const inserted = episodeStoryboardService.saveStoryboards(
        db, log, episodeId, tempShots, saveCfg, promptData.style, new Set(), deriveOpts
      );
      saved.push(...inserted);
      const newIds = inserted.map((x) => Number(x.id)).filter((n) => Number.isFinite(n));
      const now = nowIso();

      // 旧镜组镜头软删；保留场次/镜组定义。
      if (oldRows.length) {
        const delStmt = db.prepare('UPDATE storyboards SET deleted_at = ?, updated_at = ? WHERE id = ?');
        for (const row of oldRows) delStmt.run(now, now, Number(row.id));
      }

      // 新镜头补场次/镜组归属，并让 segment 字段与镜组对齐。
      const groupTitle = String(scope.group.title || '').trim();
      const updNew = db.prepare(
        `UPDATE storyboards
         SET episode_scene_id = ?, shot_group_index = ?, shot_group_title = ?,
             segment_index = ?, segment_title = ?, updated_at = ?
         WHERE id = ?`
      );
      for (const row of inserted) {
        updNew.run(
          Number(sceneId),
          Number(groupIndex),
          groupTitle,
          Number(groupIndex),
          groupTitle,
          now,
          Number(row.id)
        );
      }

      // 其他有效分镜保持原有相对顺序，把新镜组插回旧镜组原来的位置。
      const newIdSet = new Set(newIds);
      const otherRows = db.prepare(
        `SELECT sb.id, sb.storyboard_number, sb.episode_scene_id, sb.shot_group_index, es.scene_no
         FROM storyboards sb
         LEFT JOIN episode_scenes es ON es.id = sb.episode_scene_id
         WHERE sb.episode_id = ? AND sb.deleted_at IS NULL
         ORDER BY sb.storyboard_number ASC, sb.id ASC`
      ).all(Number(episodeId)).filter((r) => !newIdSet.has(Number(r.id)));

      let insertAt = otherRows.length;
      if (firstOldNumber != null) {
        insertAt = otherRows.filter((r) => Number(r.storyboard_number) < firstOldNumber).length;
      } else {
        // 旧组镜头已不存在（例如先删除后重做）：按场次/镜组顺序找下一组的第一镜。
        const targetSceneNo = Number(scope.scene.scene_no) || 0;
        const targetGroupNo = Number(groupIndex) || 0;
        const anchor = otherRows.findIndex((r) => {
          const sn = Number(r.scene_no);
          const gi = r.shot_group_index != null ? Number(r.shot_group_index) : null;
          if (!Number.isFinite(sn) || gi == null) return false;
          return sn > targetSceneNo || (sn === targetSceneNo && gi > targetGroupNo);
        });
        if (anchor >= 0) insertAt = anchor;
      }

      const newRowsOrdered = newIds.map((id) => ({ id }));
      const finalRows = [
        ...otherRows.slice(0, insertAt),
        ...newRowsOrdered,
        ...otherRows.slice(insertAt),
      ];
      const numStmt = db.prepare('UPDATE storyboards SET storyboard_number = ?, updated_at = ? WHERE id = ?');
      finalRows.forEach((row, idx) => numStmt.run(idx + 1, now, Number(row.id)));
      // 本次新生成的镜头若成为场次第一镜，默认关闭「参考上一分镜画面」。
      sceneDefaults.applySceneFirstLinkDefaultForNewIds(
        db,
        Number(sceneId),
        new Set(newIds.map((n) => Number(n))),
        now
      );

      // 新镜组最后一镜的下一镜，其上一镜布局参考已过期；清掉，让后续自动重接。
      const nextAfterGroup = finalRows[insertAt + newRowsOrdered.length];
      if (nextAfterGroup) {
        db.prepare(
          'UPDATE storyboards SET first_frame_image_id = NULL, updated_at = ? WHERE id = ?'
        ).run(now, Number(nextAfterGroup.id));
      }

      // 把最终镜号写回返回值，便于任务结果展示。
      const finalNumberById = new Map(finalRows.map((r, idx) => [Number(r.id), idx + 1]));
      for (const row of saved) {
        if (row && row.id != null) row.storyboard_number = finalNumberById.get(Number(row.id)) ?? row.storyboard_number;
      }
    });
    tx();

    // 角色关联补全（按新镜头文字，同步 storyboard_characters）。
    for (const row of saved) {
      if (!row?.id) continue;
      try {
        syncStoryboardCharacters(db, log, Number(row.id));
      } catch (e) {
        log.warn('[镜组重做] 角色同步失败', { storyboard_id: row.id, error: e.message });
      }
    }

    taskService.updateTaskStatus(db, taskId, 'processing', 90, '正在更新本集时长...');
    const allRows = episodeStoryboardService.getStoryboardsForEpisode(db, episodeId);
    const groupRows = allRows.filter(
      (sb) => Number(sb.episode_scene_id) === Number(sceneId) && Number(sb.shot_group_index) === Number(groupIndex)
    );
    const totalDuration = allRows.reduce((sum, sb) => sum + (Number(sb.duration) || 0), 0);
    db.prepare('UPDATE episodes SET duration = ?, updated_at = ? WHERE id = ?').run(
      Math.ceil(totalDuration / 60),
      nowIso(),
      Number(episodeId)
    );
    log.info('[镜组重做] 镜头表替换完成', {
      task_id: taskId,
      episode_id: Number(episodeId),
      scene_id: Number(sceneId),
      group_index: Number(groupIndex),
      replaced: scope.targetRows.length,
      new_count: groupRows.length,
      started_at: startedAt,
    });
    taskService.updateTaskResult(db, taskId, {
      storyboards: groupRows,
      total: groupRows.length,
      total_duration: totalDuration,
      duration_minutes: Math.ceil(totalDuration / 60),
      scope: {
        episode_scene_id: Number(sceneId),
        shot_group_index: Number(groupIndex),
        shot_group_title: scope.group.title || '',
      },
      replaced_count: scope.targetRows.length,
      truncated: false,
    });
  } catch (err) {
    log.error('[镜组重做] 镜头表重做失败', { task_id: taskId, episode_id: episodeId, scene_id: sceneId, group_index: groupIndex, error: err.message });
    taskService.updateTaskError(db, taskId, err.message || '镜组镜头表重新生成失败');
  }
}

/**
 * 创建「按场次/镜组重新生成镜头表」异步任务。
 * 只生成镜头表；图片与视频由前端按新镜头继续重做。
 */
function regenerateSceneGroupStoryboards(db, log, episodeId, sceneId, groupIndex, options = {}) {
  const scope = loadGroupScope(db, episodeId, sceneId, groupIndex);
  const task = taskService.createTask(db, log, 'storyboard_generation', String(episodeId));
  log.info('[镜组重做] 任务已创建', {
    task_id: task.id,
    episode_id: Number(episodeId),
    scene_id: Number(sceneId),
    group_index: Number(groupIndex),
    group_title: scope.group.title || '',
    old_shot_count: scope.targetRows.length,
    script_lines: `${scope.startLine}-${scope.endLine}`,
  });
  setImmediate(() => {
    processRegeneration(db, log, task.id, episodeId, sceneId, groupIndex, options);
  });
  return { task_id: task.id, status: 'pending', message: '镜组镜头表重做任务已创建' };
}

module.exports = {
  regenerateSceneGroupStoryboards,
};
