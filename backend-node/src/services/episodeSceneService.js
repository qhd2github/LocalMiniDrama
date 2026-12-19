const parser = require('./episodeSceneParser');

function nowIso() {
  return new Date().toISOString();
}

function safeJsonParse(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch (_) {
    return fallback;
  }
}

function toJson(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch (_) {
    return null;
  }
}

function asArray(value) {
  const parsed = safeJsonParse(value, value);
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed === 'string' && parsed.trim()) {
    return parsed.split(/[、,，;；/\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

function getEpisode(db, episodeId) {
  return db.prepare(
    'SELECT id, drama_id, episode_number, title, script_content, description FROM episodes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(episodeId));
}

function resolveCharacterIds(db, dramaId, names) {
  const wanted = new Set((names || []).map((x) => String(x || '').trim()).filter(Boolean));
  if (!wanted.size) return [];
  const rows = db.prepare(
    'SELECT id, name FROM characters WHERE drama_id = ? AND deleted_at IS NULL'
  ).all(Number(dramaId));
  return rows
    .filter((r) => wanted.has(String(r.name || '').trim()))
    .map((r) => Number(r.id));
}

function extractJsonText(raw) {
  let text = String(raw == null ? '' : raw).trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!text) return null;
  const firstBrace = text.indexOf('{');
  const firstBracket = text.indexOf('[');
  const starts = [firstBrace, firstBracket].filter((n) => n >= 0);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const endObj = text.lastIndexOf('}');
  const endArr = text.lastIndexOf(']');
  const end = Math.max(endObj, endArr);
  if (end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch (_) {
    return null;
  }
}

async function aiSplitScenes(db, log, episode, script) {
  const aiClient = require('./aiClient');
  const lines = parser.normalizeScript(script).split('\n');
  const numbered = lines
    .map((line, i) => `${String(i + 1).padStart(4, ' ')}| ${line}`)
    .join('\n');
  const systemPrompt = [
    '你是短剧剧本场次拆解助手。',
    '只按“地点 + 连续时间 + 动作连续性”拆场，不按戏剧节拍拆场。',
    '一个场次 = 同一地点、同一段连续时间内的连续动作。',
    '相邻段落如果地点相同、时间相同、动作连续，应合并为同一场；明确发生时间跳跃、地点变化或转场时才拆开。',
    '输出严格 JSON，不要 markdown、不要解释：',
    '{"scenes":[{"scene_no":1,"title":"短标题","location":"地点","time":"日/夜","characters":["人物名"],"start_line":1,"end_line":12,"summary":"一句话"}]}',
    'start_line / end_line 是带行号剧本的行号（从 1 开始），必须覆盖全部非空行，且按顺序、不重叠。',
  ].join('\n');
  const userPrompt = [
    `剧集标题：${episode.title || `第${episode.episode_number || ''}集`}`,
    '带行号剧本：',
    numbered,
    '只返回 JSON。',
  ].join('\n');
  const raw = await aiClient.generateText(db, log, 'text', userPrompt, systemPrompt, {
    scene_key: 'storyboard_gen',
    max_tokens: 2000,
    temperature: 0.1,
  });
  const json = extractJsonText(raw);
  if (!json) throw new Error('AI 返回不是有效 JSON');
  const checked = parser.normalizeAiSceneResult(json, script);
  if (!checked.ok) throw new Error(checked.error || 'AI 拆场结果校验失败');
  return checked.scenes;
}

/**
 * 把 AI 拆场结果组装成叙事场次。
 * AI 原始结果每场都可能有独立标题；启用同地点同时间合并后，合并场用首个来源场的标题，
 * 避免像以前那样按合并后的下标去取标题，导致后续场的标题错位。
 */
function buildAiNarrativeScenes(aiRaw, mergeSamePlaceTime = true) {
  const rawList = Array.isArray(aiRaw) ? aiRaw : [];
  const scenes = parser.buildNarrativeScenes(rawList, { mergeSamePlaceTime });
  const titleBySource = new Map();
  for (const raw of rawList) {
    const sceneNo = Number(raw?.scene_no);
    const title = String(raw?.title || '').trim();
    if (Number.isFinite(sceneNo) && title && !titleBySource.has(sceneNo)) {
      titleBySource.set(sceneNo, title);
    }
  }
  return scenes.map((scene) => {
    const firstSourceNo = Number(scene.source_scene_numbers?.[0]);
    return {
      ...scene,
      title: titleBySource.get(firstSourceNo) || scene.title,
    };
  });
}

function buildSceneInsertRow(db, episode, scene, mode, mergeSamePlaceTime) {
  const characterIds = resolveCharacterIds(db, episode.drama_id, scene.characters);
  const plan = {
    version: 1,
    parse_mode: mode,
    merge_same_place_time: mergeSamePlaceTime,
    groups: (scene.groups || []).map((g) => ({
      group_index: Number(g.group_index) || 0,
      title: g.title || '',
      source_scene_numbers: Array.isArray(g.source_scene_numbers) ? g.source_scene_numbers : [],
      source_start_line: g.source_start_line ?? null,
      source_end_line: g.source_end_line ?? null,
      characters: Array.isArray(g.characters) ? g.characters : [],
      summary: g.summary || '',
    })),
  };
  return {
    episode_id: Number(episode.id),
    scene_no: Number(scene.scene_no) || 1,
    title: scene.title || '',
    location: scene.location || '',
    time: scene.time || '',
    characters: toJson(scene.characters || []),
    character_ids: toJson(characterIds),
    props: '[]',
    prop_ids: '[]',
    summary: scene.summary || '',
    source_scene_numbers: toJson(scene.source_scene_numbers || []),
    source_start_line: scene.source_start_line ?? null,
    source_end_line: scene.source_end_line ?? null,
    visual_scene_ids: '[]',
    start_state: scene.start_state || '',
    end_state: scene.end_state || '',
    plan_json: toJson(plan),
    status: 'parsed',
  };
}

function insertScenes(db, episode, scenes, mode, mergeSamePlaceTime) {
  const insert = db.prepare(`
    INSERT INTO episode_scenes (
      episode_id, scene_no, title, location, time, characters, character_ids,
      props, prop_ids, summary, source_scene_numbers, source_start_line, source_end_line,
      visual_scene_ids, start_state, end_state, plan_json, status, created_at, updated_at
    ) VALUES (
      @episode_id, @scene_no, @title, @location, @time, @characters, @character_ids,
      @props, @prop_ids, @summary, @source_scene_numbers, @source_start_line, @source_end_line,
      @visual_scene_ids, @start_state, @end_state, @plan_json, @status, @created_at, @updated_at
    )
  `);
  const now = nowIso();
  const ids = [];
  const tx = db.transaction(() => {
    for (const scene of scenes) {
      const row = buildSceneInsertRow(db, episode, scene, mode, mergeSamePlaceTime);
      const info = insert.run({ ...row, created_at: now, updated_at: now });
      ids.push(Number(info.lastInsertRowid));
    }
  });
  tx();
  return ids;
}

/**
 * 拆场（幂等：已有场次时不覆盖，直接返回现有场次）。
 * - 有剧本场号：确定性解析（不消耗 AI）
 * - 无场号：调用文本模型拆场；失败则退回“整集一场”
 * @param {object} db
 * @param {object} log
 * @param {number|string} episodeId
 * @param {{ merge_same_place_time?: boolean }} [options]
 */
async function parseScenes(db, log, episodeId, options = {}) {
  const episode = getEpisode(db, episodeId);
  if (!episode) throw new Error('剧集不存在或无权限访问');
  const script = parser.normalizeScript(episode.script_content || episode.description || '');
  if (!script.trim()) throw new Error('剧本内容为空，无法拆场');

  const existing = db.prepare(
    'SELECT id FROM episode_scenes WHERE episode_id = ? AND deleted_at IS NULL ORDER BY scene_no, id'
  ).all(Number(episode.id));
  if (existing.length) {
    if (!options.force) {
      const current = listScenes(db, episode.id);
      return {
        ...current,
        created: false,
        parse_mode: current.scenes[0]?.parse_mode || null,
        message: '本集已拆场，未覆盖现有场次',
      };
    }
    // 已有分镜归入场次时不能重拆，避免把分镜挂到已删除的场次上。
    const assigned = db.prepare(
      `SELECT COUNT(*) AS n FROM storyboards
       WHERE episode_id = ? AND deleted_at IS NULL
         AND episode_scene_id IN (SELECT id FROM episode_scenes WHERE episode_id = ? AND deleted_at IS NULL)`
    ).get(Number(episode.id), Number(episode.id)).n;
    if (assigned > 0) {
      throw new Error('本集已有分镜归入场次，不能重新拆场');
    }
    db.prepare('DELETE FROM episode_scenes WHERE episode_id = ?').run(Number(episode.id));
  }

  const mergeSamePlaceTime = options.merge_same_place_time !== false;
  const rawSceneList = parser.parseHeadingScript(script);
  let scenes = [];
  let mode = 'headings';
  let warnings = [];
  if (rawSceneList.length) {
    scenes = parser.buildNarrativeScenes(rawSceneList, { mergeSamePlaceTime });
  } else {
    mode = 'ai';
    try {
      const aiRaw = await aiSplitScenes(db, log, episode, script);
      scenes = buildAiNarrativeScenes(aiRaw, mergeSamePlaceTime);
      mode = 'ai';
    } catch (err) {
      if (log && typeof log.warn === 'function') {
        log.warn('[场次] AI 拆场失败，回退整集一场', { episode_id: episode.id, error: err.message });
      }
      mode = 'single';
      warnings.push(`AI 拆场失败，已先按整集 1 场处理：${err.message}`);
      scenes = [parser.buildSingleFallbackScene(script, episode.title || `第${episode.episode_number || ''}集`)];
      // 单场兜底也要有场号。
      scenes[0].scene_no = 1;
    }
  }

  // 标题：一个场次时优先用剧集标题；多场次时用地点/时间区分。
  if (scenes.length === 1) {
    const one = scenes[0];
    one.title = episode.title || one.title || one.location || '场次 1';
    if (!one.title) one.title = '场次 1';
  } else {
    for (const scene of scenes) {
      if (!scene.title || /^场次\s*\d+$/.test(scene.title)) {
        scene.title = [scene.location, scene.time].filter(Boolean).join('·') || scene.title || '未命名场次';
      }
    }
  }

  // 统一成 1..N 的场号，避免模型/原场号跳号。
  scenes = scenes.map((s, idx) => ({ ...s, scene_no: idx + 1 }));

  const ids = insertScenes(db, episode, scenes, mode, mergeSamePlaceTime);
  const result = listScenes(db, episode.id);
  return {
    ...result,
    created: true,
    created_ids: ids,
    parse_mode: mode,
    warnings,
    message: mode === 'headings'
      ? `已按剧本场号拆成 ${result.scenes.length} 个场次`
      : (mode === 'ai'
        ? `已由 AI 拆成 ${result.scenes.length} 个场次`
        : `未识别到场号或 AI 拆场失败，已按整集 1 场处理${warnings.length ? '：' + warnings[0] : ''}`),
  };
}

function listScenes(db, episodeId) {
  const sceneRows = db.prepare(
    'SELECT * FROM episode_scenes WHERE episode_id = ? AND deleted_at IS NULL ORDER BY scene_no ASC, id ASC'
  ).all(Number(episodeId));
  const storyboardRows = db.prepare(
    'SELECT id, storyboard_number, duration, episode_scene_id, shot_group_index, shot_group_title FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC, id ASC'
  ).all(Number(episodeId));
  const sceneIds = new Set(sceneRows.map((s) => Number(s.id)));
  const statsByKey = new Map();
  let unassigned = 0;
  for (const sb of storyboardRows) {
    const sid = sb.episode_scene_id != null ? Number(sb.episode_scene_id) : null;
    if (!sid || !sceneIds.has(sid) || sb.shot_group_index == null) {
      unassigned += 1;
      continue;
    }
    const key = `${sid}:${Number(sb.shot_group_index)}`;
    const prev = statsByKey.get(key) || {
      shot_count: 0, duration: 0, first_shot_number: null, last_shot_number: null,
      shot_group_title: '',
    };
    prev.shot_count += 1;
    prev.duration += Number(sb.duration) || 0;
    const num = sb.storyboard_number != null ? Number(sb.storyboard_number) : null;
    if (num != null) {
      prev.first_shot_number = prev.first_shot_number == null ? num : Math.min(prev.first_shot_number, num);
      prev.last_shot_number = prev.last_shot_number == null ? num : Math.max(prev.last_shot_number, num);
    }
    if (!prev.shot_group_title && sb.shot_group_title) prev.shot_group_title = String(sb.shot_group_title);
    statsByKey.set(key, prev);
  }

  const scenes = sceneRows.map((row) => {
    const plan = safeJsonParse(row.plan_json, {}) || {};
    const planGroups = Array.isArray(plan.groups) ? plan.groups : [];
    const groupMap = new Map();
    for (const g of planGroups) {
      const gi = Number(g.group_index);
      if (!Number.isFinite(gi)) continue;
      groupMap.set(gi, {
        group_index: gi,
        title: g.title || '',
        source_scene_numbers: Array.isArray(g.source_scene_numbers) ? g.source_scene_numbers : [],
        source_start_line: g.source_start_line ?? null,
        source_end_line: g.source_end_line ?? null,
        characters: Array.isArray(g.characters) ? g.characters : [],
        shot_count: 0,
        total_duration: 0,
        first_shot_number: null,
        last_shot_number: null,
      });
    }
    // 没有 plan_json 组时，从分镜字段推导组。
    for (const [key, stats] of statsByKey.entries()) {
      const [sidStr, giStr] = key.split(':');
      if (Number(sidStr) !== Number(row.id)) continue;
      const gi = Number(giStr);
      const existingGroup = groupMap.get(gi) || {
        group_index: gi,
        title: stats.shot_group_title || `镜组 ${gi + 1}`,
        source_scene_numbers: [],
        source_start_line: null,
        source_end_line: null,
        characters: [],
      };
      existingGroup.title = existingGroup.title || stats.shot_group_title || `镜组 ${gi + 1}`;
      existingGroup.shot_count = stats.shot_count;
      existingGroup.total_duration = stats.duration;
      existingGroup.first_shot_number = stats.first_shot_number;
      existingGroup.last_shot_number = stats.last_shot_number;
      groupMap.set(gi, existingGroup);
    }
    const groups = [...groupMap.values()]
      .sort((a, b) => Number(a.group_index) - Number(b.group_index))
      .map((g) => ({ ...g, title: g.title || `镜组 ${Number(g.group_index) + 1}` }));

    return {
      id: row.id,
      episode_id: row.episode_id,
      scene_no: row.scene_no,
      title: row.title || '',
      location: row.location || '',
      time: row.time || '',
      characters: asArray(row.characters),
      character_ids: asArray(row.character_ids).map((n) => Number(n)).filter((n) => Number.isFinite(n)),
      props: asArray(row.props),
      prop_ids: asArray(row.prop_ids).map((n) => Number(n)).filter((n) => Number.isFinite(n)),
      summary: row.summary || '',
      source_scene_numbers: asArray(row.source_scene_numbers).map((n) => Number(n)).filter((n) => Number.isFinite(n)),
      source_start_line: row.source_start_line ?? null,
      source_end_line: row.source_end_line ?? null,
      visual_scene_ids: asArray(row.visual_scene_ids).map((n) => Number(n)).filter((n) => Number.isFinite(n)),
      start_state: row.start_state || '',
      end_state: row.end_state || '',
      status: row.status || 'parsed',
      parse_mode: plan.parse_mode || null,
      merge_same_place_time: plan.merge_same_place_time !== false,
      groups,
      group_count: groups.length,
      shot_count: groups.reduce((sum, g) => sum + (Number(g.shot_count) || 0), 0),
      total_duration: groups.reduce((sum, g) => sum + (Number(g.total_duration) || 0), 0),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });

  return {
    scenes,
    unassigned_storyboard_count: unassigned,
    storyboard_total: storyboardRows.length,
  };
}

function updateScene(db, id, req = {}) {
  const row = db.prepare('SELECT * FROM episode_scenes WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!row) return null;
  const allowed = [
    'title', 'location', 'time', 'summary', 'start_state', 'end_state',
    'status', 'characters', 'character_ids', 'props', 'prop_ids', 'visual_scene_ids',
  ];
  const jsonFields = new Set(['characters', 'character_ids', 'props', 'prop_ids', 'visual_scene_ids']);
  const updates = [];
  const params = [];
  for (const key of allowed) {
    if (req[key] === undefined) continue;
    updates.push(`${key} = ?`);
    params.push(jsonFields.has(key) ? toJson(req[key]) : req[key]);
  }
  if (!updates.length) {
    const current = listScenes(db, row.episode_id).scenes.find((s) => Number(s.id) === Number(row.id)) || null;
    return current;
  }
  params.push(nowIso(), Number(id));
  db.prepare(`UPDATE episode_scenes SET ${updates.join(', ')}, updated_at = ? WHERE id = ?`).run(...params);
  return listScenes(db, row.episode_id).scenes.find((s) => Number(s.id) === Number(row.id)) || null;
}

module.exports = {
  parseScenes,
  listScenes,
  updateScene,
  buildAiNarrativeScenes,
};
