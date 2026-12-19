// 场景：与 Go scene_handler + storyboard_composition 对齐
const imageClient = require('./imageClient');
const aiClient = require('./aiClient');
const promptI18n = require('./promptI18n');
const { mergeCfgStyleWithDrama, parseDramaMetadata } = require('../utils/dramaStyleMerge');
const { aspectRatioToSize } = require('./imageService');
const { detectStoryEra, getStoryEraGuidance } = require('../utils/storyEra');

/** SDXL 系（juggernaut 等）的 CLIP 读不懂中文 → 中文场景描述会被当成噪音（实测出了森林而不是旧公寓客厅） */
const SDXL_LIKE_MODEL = /(juggernaut|realvis|sdxl|pony|dreamshaper|epicrealism|majicmix|chilloutmix|jibmix|animagine)/i;

function hasChinese(text) {
  return /[一-鿿]/.test(String(text || ''));
}

/**
 * 场景提示词是中文、但选用的图片模型读不懂中文时，先让文本模型翻成英文。
 * 翻译失败就原样返回（宁可画错也不中断生成）。
 */
async function ensurePromptLanguageForModel(db, log, modelName, imagePrompt) {
  const p = String(imagePrompt || '');
  if (!hasChinese(p)) return p;
  // 解析实际会用的模型（前端没传时取图片配置的默认工作流）
  let effective = String(modelName || '').trim();
  if (!effective) {
    try {
      const c = imageClient.getDefaultImageConfig(db);
      const list = Array.isArray(c?.model) ? c.model : (c?.model ? [c.model] : []);
      effective = String(c?.default_model || list[0] || '');
    } catch (_) {}
  }
  // 中文原生友好的模型不翻译（Flux/Qwen/Z-Image/Krea 系都吃中文）
  const chineseCapable = /(flux|qwen|zimage|z-image|krea|h3|moss|anima|chatglm|doubao|seedream|nano-banana|gpt|dall)/i.test(effective);
  const needsEnglish = SDXL_LIKE_MODEL.test(effective) || (!chineseCapable && !effective);
  if (!needsEnglish) return p;
  try {
    const translated = await aiClient.generateText(
      db,
      log,
      'text',
      'Translate the following image generation prompt into natural English. Keep style words, aspect ratios and layout instructions unchanged. Output ONLY the translated prompt, no explanation:\n\n' + p,
      '',
      { temperature: 0.1, max_tokens: 4096 }
    );
    const out = String(translated || '').trim();
    // 允许少量残留中文标签（如「画风」），否则整段英文描述会被浪费、退回中文让 SDXL 读不懂。
    const residualChinese = (out.match(/[\u4e00-\u9fff]/g) || []).length;
    if (out && (residualChinese === 0 || residualChinese / out.length <= 0.02)) {
      log.info('[场景图] 提示词已翻译为英文（当前模型读不懂中文）', { model: effective, len: out.length });
      return out;
    }
    log.warn('[场景图] 英文翻译结果异常，继续用原文', { model: effective });
    return p;
  } catch (err) {
    log.warn('[场景图] 英文翻译失败，继续用原文', { error: err.message });
    return p;
  }
}

/** 场景图尺寸：固定 16:9（画幅约定：人物 / 道具 9:16，场景 16:9） */
const SCENE_IMAGE_ASPECT = '16:9';

function resolveSceneImageSize(dramaRow, cfg, resolution) {
  try {
    if (resolution) {
      const sized = require('../utils/imageSizing').sizeFromLongSide(SCENE_IMAGE_ASPECT, resolution);
      if (sized) return sized;
    }
    const size = aspectRatioToSize(SCENE_IMAGE_ASPECT);
    if (size) return size;
  } catch (_) {}
  return '2560x1440';
}

function applySceneStyleOverride(cfg, styleOverride) {
  const o = (styleOverride || '').toString().trim();
  if (!o) return cfg;
  return {
    ...cfg,
    style: {
      ...(cfg?.style || {}),
      default_style_zh: o,
      default_style_en: o,
      default_style: o,
    },
  };
}

/** 保存的 polished 提示词是否仍是当前画风；用户换风格/改风格词后旧缓存必须作废 */
function cachedScenePromptMatchesStyle(cachedPrompt, mergedCfg) {
  const cached = String(cachedPrompt || '')
  if (!cached) return false
  const zh = String(mergedCfg?.style?.default_style_zh || '').trim()
  const en = String(mergedCfg?.style?.default_style_en || mergedCfg?.style?.default_style || '').trim()
  if (!zh && !en) return true
  if (zh && !cached.includes(zh)) return false
  if (en && en !== zh && !cached.includes(en)) return false
  return true
}

/** 从场景所属集剧本判断故事时代，生成古代建筑/现代建筑的时代锁定提示（缺失时返回空串） */
function getSceneEraHint(db, sceneRow, dramaFull) {
  try {
    const ep = db.prepare('SELECT script_content FROM episodes WHERE id = ? AND deleted_at IS NULL')
      .get(Number(sceneRow?.episode_id))
    const meta = parseDramaMetadata(dramaFull)
    const era = detectStoryEra(ep?.script_content || '', {
      storyStyle: meta.story_style,
      metadata: meta,
    })
    return getStoryEraGuidance(era, 'zh')
  } catch (_) {
    return ''
  }
}
function updateScene(db, log, sceneId, req) {
  const row = db.prepare('SELECT id FROM scenes WHERE id = ? AND deleted_at IS NULL').get(Number(sceneId));
  if (!row) return { ok: false, error: 'scene not found' };
  const updates = [];
  const params = [];
  if (req.location != null) { updates.push('location = ?'); params.push(req.location); }
  if (req.time != null) { updates.push('time = ?'); params.push(req.time); }
  if (req.prompt != null) { updates.push('prompt = ?'); params.push(req.prompt); }
  if (req.polished_prompt != null) { updates.push('polished_prompt = ?'); params.push(req.polished_prompt); }
  if (req.polished_prompt_single != null) { updates.push('polished_prompt_single = ?'); params.push(req.polished_prompt_single); }
  if (req.image_url != null) { updates.push('image_url = ?'); params.push(req.image_url); }
  if (req.local_path !== undefined) { updates.push('local_path = ?'); params.push(req.local_path); }
  if (req.extra_images !== undefined) { updates.push('extra_images = ?'); params.push(req.extra_images ?? null); }
  if (req.ref_image !== undefined) { updates.push('ref_image = ?'); params.push(req.ref_image ?? null); }
  if (updates.length === 0) return { ok: true };
  params.push(new Date().toISOString(), sceneId);
  db.prepare('UPDATE scenes SET ' + updates.join(', ') + ', updated_at = ? WHERE id = ?').run(...params);
  log.info('Scene updated', { scene_id: sceneId });
  return { ok: true };
}

function updateScenePrompt(db, log, sceneId, req) {
  const row = db.prepare('SELECT id FROM scenes WHERE id = ? AND deleted_at IS NULL').get(Number(sceneId));
  if (!row) return { ok: false, error: 'scene not found' };
  const prompt = req.prompt != null ? req.prompt : '';
  db.prepare('UPDATE scenes SET prompt = ?, updated_at = ? WHERE id = ?').run(prompt, new Date().toISOString(), Number(sceneId));
  log.info('Scene prompt updated', { scene_id: sceneId });
  return { ok: true };
}

function deleteScene(db, log, sceneId) {
  const now = new Date().toISOString();
  const result = db.prepare('UPDATE scenes SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, Number(sceneId));
  if (result.changes === 0) return { ok: false, error: 'scene not found' };
  log.info('Scene deleted', { scene_id: sceneId });
  return { ok: true };
}

function createScene(db, log, dramaId, req) {
  const now = new Date().toISOString();
  const episodeId = req.episode_id != null ? Number(req.episode_id) : null;
  try {
    const info = db.prepare(
      `INSERT INTO scenes (drama_id, episode_id, location, time, prompt, image_url, local_path, storyboard_count, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`
    ).run(
      Number(dramaId),
      episodeId,
      req.location || '',
      req.time || '',
      req.prompt || '',
      req.image_url ?? null,
      req.local_path ?? null,
      now,
      now
    );
    log.info('Scene created', { scene_id: info.lastInsertRowid, drama_id: dramaId, episode_id: episodeId });
    return getSceneById(db, info.lastInsertRowid);
  } catch (e) {
    // 老库可能没有 episode_id 列，降级为不含 episode_id 的 INSERT
    if ((e.message || '').includes('episode_id')) {
      const info = db.prepare(
        `INSERT INTO scenes (drama_id, location, time, prompt, image_url, local_path, storyboard_count, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`
      ).run(Number(dramaId), req.location || '', req.time || '', req.prompt || '', req.image_url ?? null, req.local_path ?? null, now, now);
      return getSceneById(db, info.lastInsertRowid);
    }
    throw e;
  }
}

function createSceneForEpisode(db, log, dramaId, episodeId, req) {
  return createScene(db, log, dramaId, { ...req, episode_id: episodeId });
}

function deleteScenesByEpisodeId(db, log, episodeId) {
  const now = new Date().toISOString();
  try {
    const result = db.prepare('UPDATE scenes SET deleted_at = ? WHERE episode_id = ? AND deleted_at IS NULL').run(now, Number(episodeId));
    log.info('Scenes deleted by episode', { episode_id: episodeId, count: result.changes });
    return result.changes;
  } catch (e) {
    if ((e.message || '').includes('episode_id')) return 0;
    throw e;
  }
}

function listByDramaId(db, dramaId) {
  const rows = db.prepare(
    'SELECT * FROM scenes WHERE drama_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(Number(dramaId));
  return rows.map((row) => ({
    id: row.id,
    drama_id: row.drama_id,
    episode_id: row.episode_id,
    location: row.location,
    time: row.time,
    prompt: row.prompt,
    polished_prompt: row.polished_prompt || null,
    polished_prompt_single: row.polished_prompt_single || null,
    description: row.description || null,
    image_url: row.image_url,
    local_path: row.local_path,
    extra_images: row.extra_images || null,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

function getSceneById(db, id) {
  const row = db.prepare('SELECT * FROM scenes WHERE id = ? AND deleted_at IS NULL').get(id);
  return row ? {
    id: row.id,
    drama_id: row.drama_id,
    location: row.location,
    time: row.time,
    prompt: row.prompt,
    polished_prompt: row.polished_prompt || null,
    polished_prompt_single: row.polished_prompt_single || null,
    image_url: row.image_url,
    local_path: row.local_path,
    extra_images: row.extra_images || null,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  } : null;
}

/**
 * 旧版四宫格版式（没锁陈设方位 → 道具在各格之间错位）→ 生成时换成新版版式。
 * 只改内存里的提示词，不动用户库里存的原文（他可能手改过）。
 */
/** 旧版（2×2 四宫格）版式块：带标题行的完整段 */
const SCENE_LAYOUT_BLOCK_RE = /Scene environment reference sheet — image only, no text reply\.[\s\S]*?Follow ART STYLE[^\n]*?if present\./;
/** 用户手改过、把标题行删掉的旧版式块 */
const SCENE_LAYOUT_BODY_RE = /ONE image: 2×2 grid\.[\s\S]*?Follow ART STYLE[^\n]*?if present\./;
/** 旧四格分区：第2格焦点 / 第3格细节特写在双角度版式里没有对应格 */
const LEGACY_SCENE_SECTION_RE = /【第[23]格[^】]*】[\s\S]*?(?=\n\s*【|\n\s*---|\s*$)/g;
const LEGACY_SCENE_MARK_RE = /ONE image: 2×2 grid\.|【第[23]格-(主体焦点区域|环境特征细节)】|【第4格-[^】]*】/;

function upgradeLegacySceneLayout(imagePrompt) {
  const text = String(imagePrompt || '');
  if (!LEGACY_SCENE_MARK_RE.test(text)) return text;
  const withNewLayout = text.replace(SCENE_LAYOUT_BLOCK_RE, () => promptI18n.getSceneGenerateImagePrompt());
  const upgraded = withNewLayout === text
    ? text.replace(SCENE_LAYOUT_BODY_RE, () => promptI18n.getSceneGenerateImagePrompt())
    : withNewLayout;
  return upgraded
    .replace(LEGACY_SCENE_SECTION_RE, '')
    .replace(/【第4格[^】]*】/g, '【第2格-第二机位】')
    .replace(/四格统一/g, '两格统一')
    .replace(/\(all 4 panels\)/g, '(both panels)')
    .replace(/\n{3,}/g, '\n\n');
}

/**
 * 将文字AI的四视图描述 + 布局指令 + 风格 合并为完整的图片AI提示词
 * 与角色的 buildFourViewImagePrompt 对应（画风置顶 + 尾部重申）
 */
function buildSceneFourViewImagePrompt(fourViewDescription, styleEn, styleZh) {
  const imageLayoutInstruction = promptI18n.getSceneGenerateImagePrompt();
  const zh = (styleZh || '').trim();
  const en = (styleEn || '').trim();

  const styleLines = [];
  if (zh) styleLines.push(`【画风·最高优先级】两格统一：${zh}`);
  if (en && en !== zh) styleLines.push(`MANDATORY ART STYLE (both panels): ${en}.`);
  else if (en && !zh) styleLines.push(`MANDATORY ART STYLE (both panels): ${en}.`);
  const styleHeader = styleLines.length ? `${styleLines.join('\n')}\n\n` : '';

  const tailParts = [];
  if (zh || en) tailParts.push(`Reiterate: same art style as above (${en || zh}). No people, no text.`);
  const tail = tailParts.length ? `\n\n---\n\n${tailParts.join(' ')}` : '';

  return `${styleHeader}${imageLayoutInstruction}\n\n---\n\n${fourViewDescription}${tail}`;
}

/**
 * 将文字AI的单图场景描述 + 布局指令 + 风格 合并为完整的图片AI提示词
 */
function buildSceneSingleImagePrompt(description, styleEn, styleZh) {
  const imageLayoutInstruction = promptI18n.getSceneGenerateSingleImagePrompt();
  const zh = (styleZh || '').trim();
  const en = (styleEn || '').trim();

  const styleLines = [];
  if (zh) styleLines.push(`【画风·最高优先级】${zh}`);
  if (en && en !== zh) styleLines.push(`MANDATORY ART STYLE: ${en}.`);
  else if (en && !zh) styleLines.push(`MANDATORY ART STYLE: ${en}.`);
  const styleHeader = styleLines.length ? `${styleLines.join('\n')}\n\n` : '';

  const tailParts = [];
  if (zh || en) tailParts.push(`Reiterate: same art style as above (${en || zh}). No people, no text.`);
  const tail = tailParts.length ? `\n\n---\n\n${tailParts.join(' ')}` : '';

  return `${styleHeader}${imageLayoutInstruction}\n\n---\n\n${description}${tail}`;
}

/**
 * 仅生成（并保存）场景四视图完整图片提示词到 scenes.polished_prompt，不触发图片生成。
 * 与角色的 generateCharacterPromptOnly 对应：
 *   Step 1: 文字AI将 location/time/prompt(原始描述) → fourViewDescription
 *   Step 2: 拼接布局指令 + fourViewDescription + 硬性要求 → polished_prompt（完整英文图片提示词）
 * 供「提取场景后异步预生成」和「重新生成提示词」按钮调用。
 */
async function generateScenePromptOnly(db, log, cfg, sceneId, modelName, style) {
  const sceneRow = db.prepare(
    'SELECT id, drama_id, episode_id, location, time, prompt FROM scenes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(sceneId));
  if (!sceneRow) return { ok: false, error: 'scene not found' };

  const dramaFull = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(sceneRow.drama_id);
  let mergedCfg = mergeCfgStyleWithDrama(cfg, dramaFull || {});
  mergedCfg = applySceneStyleOverride(mergedCfg, style);
  const eraHint = getSceneEraHint(db, sceneRow, dramaFull || {});

  const location = (sceneRow.location || '').trim();
  const time = (sceneRow.time || '').trim();
  const rawPrompt = (sceneRow.prompt || '').trim();
  const fourViewCfg = mergedCfg;

  // 构建文字AI输入（location + time + 原始描述）
  const sceneDesc = [
    location ? `场景地点：${location}` : '',
    time ? `时间/时段：${time}` : '',
    rawPrompt ? `场景描述：${rawPrompt}` : '',
  ].filter(Boolean).join('\n') || location || '未知场景';

  const systemPrompt = [promptI18n.getScenePolishPrompt(fourViewCfg), eraHint].filter(Boolean).join('\n\n');
  const userPrompt = `请根据以下场景信息，生成四格场景参考图的提示词：\n\n${sceneDesc}`;

  log.info('[场景提示词] Step1 开始生成四视图描述', { scene_id: sceneId, location, time });

  let fourViewDescription;
  try {
    fourViewDescription = await aiClient.generateText(db, log, 'text', userPrompt, systemPrompt, {
      model: modelName || undefined,
      max_tokens: 4000,
    });
  } catch (err) {
    log.error('[场景提示词] 文字AI失败', { error: err.message });
    return { ok: false, error: err.message };
  }

  if (!fourViewDescription || !fourViewDescription.trim()) {
    return { ok: false, error: 'AI返回内容为空' };
  }

  const styleEn = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();
  const styleZh = (mergedCfg.style.default_style_zh || '').trim();
  const polishedPrompt = [eraHint, buildSceneFourViewImagePrompt(fourViewDescription.trim(), styleEn, styleZh)]
    .filter(Boolean).join('\n\n');

  db.prepare('UPDATE scenes SET polished_prompt = ?, updated_at = ? WHERE id = ?').run(
    polishedPrompt, new Date().toISOString(), Number(sceneId)
  );
  log.info('[场景提示词] 生成并保存完成', { scene_id: sceneId, length: polishedPrompt.length });
  return { ok: true, polished_prompt: polishedPrompt };
}

/**
 * 仅生成（并保存）场景单图完整图片提示词到 scenes.polished_prompt_single，不触发图片生成。
 * 与 generateScenePromptOnly 对应（四视图版本）。
 */
async function generateSceneSinglePromptOnly(db, log, cfg, sceneId, modelName, style) {
  const sceneRow = db.prepare(
    'SELECT id, drama_id, episode_id, location, time, prompt FROM scenes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(sceneId));
  if (!sceneRow) return { ok: false, error: 'scene not found' };

  const dramaFull = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(sceneRow.drama_id);
  let mergedCfg = mergeCfgStyleWithDrama(cfg, dramaFull || {});
  mergedCfg = applySceneStyleOverride(mergedCfg, style);
  const eraHint = getSceneEraHint(db, sceneRow, dramaFull || {});

  const location = (sceneRow.location || '').trim();
  const time = (sceneRow.time || '').trim();
  const rawPrompt = (sceneRow.prompt || '').trim();

  const sceneDesc = [
    location ? `场景地点：${location}` : '',
    time ? `时间/时段：${time}` : '',
    rawPrompt ? `场景描述：${rawPrompt}` : '',
  ].filter(Boolean).join('\n') || location || '未知场景';

  const systemPrompt = [promptI18n.getScenePolishPromptSingle(mergedCfg), eraHint].filter(Boolean).join('\n\n');
  const userPrompt = `请根据以下场景信息，生成单图场景参考图的提示词：\n\n${sceneDesc}`;

  log.info('[场景单图提示词] Step1 开始生成单图描述', { scene_id: sceneId, location, time });

  let singleViewDescription;
  try {
    singleViewDescription = await aiClient.generateText(db, log, 'text', userPrompt, systemPrompt, {
      model: modelName || undefined,
      max_tokens: 4000,
    });
  } catch (err) {
    log.error('[场景单图提示词] 文字AI失败', { error: err.message });
    return { ok: false, error: err.message };
  }

  if (!singleViewDescription || !singleViewDescription.trim()) {
    return { ok: false, error: 'AI返回内容为空' };
  }

  const styleEn = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();
  const styleZh = (mergedCfg.style.default_style_zh || '').trim();
  const polishedPrompt = [eraHint, buildSceneSingleImagePrompt(singleViewDescription.trim(), styleEn, styleZh)]
    .filter(Boolean).join('\n\n');

  db.prepare('UPDATE scenes SET polished_prompt_single = ?, updated_at = ? WHERE id = ?').run(
    polishedPrompt, new Date().toISOString(), Number(sceneId)
  );
  log.info('[场景单图提示词] 生成并保存完成', { scene_id: sceneId, length: polishedPrompt.length });
  return { ok: true, polished_prompt_single: polishedPrompt };
}

/**
 * 场景四视图生成：两步流程
 * Step 1: 文本AI将 location/time/prompt 转换为四格场景参考图描述
 * Step 2: 图片AI根据描述生成 16:9 四格场景参考图
 * 如果已有 polished_prompt（预生成的完整提示词），直接使用，跳过 Step 1
 */
async function generateSceneFourViewImage(db, log, cfg, sceneId, modelName, style, resolution) {
  const sceneRow = db.prepare(
    'SELECT id, drama_id, episode_id, location, time, prompt, polished_prompt FROM scenes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(sceneId));
  if (!sceneRow) return { ok: false, error: 'scene not found' };
  const dramaFull = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(sceneRow.drama_id);
  if (!dramaFull) return { ok: false, error: 'unauthorized' };

  let mergedCfg = mergeCfgStyleWithDrama(cfg, dramaFull);
  mergedCfg = applySceneStyleOverride(mergedCfg, style);
  const eraHint = getSceneEraHint(db, sceneRow, dramaFull);
  let imagePrompt;

  const cachedFourView = String(sceneRow.polished_prompt || '').trim()
  if (cachedFourView && cachedScenePromptMatchesStyle(cachedFourView, mergedCfg)) {
    imagePrompt = String(sceneRow.polished_prompt).trim();
    log.info('[场景四视图] 使用已保存的 polished_prompt，跳过文字AI', { scene_id: sceneId });
  } else {
    if (cachedFourView) {
      log.info('[场景四视图] 画风已变化，重新生成缓存提示词', { scene_id: sceneId });
    }
    const location = (sceneRow.location || '').toString().trim();
    const time = (sceneRow.time || '').toString().trim();
    const rawPrompt = (sceneRow.prompt || '').toString().trim();
    const sceneDesc = [
      location ? `场景地点：${location}` : '',
      time ? `时间/时段：${time}` : '',
      rawPrompt ? `场景描述：${rawPrompt}` : '',
    ].filter(Boolean).join('\n');
    const inputText = sceneDesc || (location || '未知场景');

    const systemPrompt = [promptI18n.getScenePolishPrompt(mergedCfg), eraHint].filter(Boolean).join('\n\n');
    const userMsg = `请根据以下场景信息，生成四格场景参考图的提示词：\n\n${inputText}`;

    log.info('[场景四视图] Step1 开始生成提示词', { scene_id: sceneId, location, time });

    let fourViewDescription;
    try {
      fourViewDescription = await aiClient.generateText(db, log, 'text', userMsg, systemPrompt, {
        model: modelName || undefined,
        max_tokens: 4000,
      });
    } catch (err) {
      log.error('[场景四视图] Step1 文本AI失败，降级为直接使用场景描述', { error: err.message });
      fourViewDescription = inputText;
    }

    const styleEn = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();
    const styleZh = (mergedCfg.style.default_style_zh || '').trim();
    imagePrompt = buildSceneFourViewImagePrompt(fourViewDescription, styleEn, styleZh);

    // 顺带保存，供下次复用
    try {
      db.prepare('UPDATE scenes SET polished_prompt = ?, updated_at = ? WHERE id = ?').run(
        imagePrompt, new Date().toISOString(), Number(sceneId)
      );
    } catch (_) {}

    log.info('[场景四视图] Step1 完成，开始Step2生图', { scene_id: sceneId });
  }

  imagePrompt = upgradeLegacySceneLayout(imagePrompt);
  if (eraHint && !imagePrompt.includes(eraHint)) imagePrompt = `${eraHint}\n\n${imagePrompt}`;
  imagePrompt = await ensurePromptLanguageForModel(db, log, modelName, imagePrompt);

  const imageGen = imageClient.createAndGenerateImage(db, log, {
    drama_id: sceneRow.drama_id,
    scene_id: sceneId,
    prompt: imagePrompt,
    model: modelName || undefined,
    size: resolveSceneImageSize(dramaFull, mergedCfg, resolution),
    quality: 'standard',
    provider: 'openai',
  });

  log.info('[场景四视图] Step2 图片生成任务已提交', { scene_id: sceneId, image_gen_id: imageGen?.id });

  return { ok: true, image_generation: imageGen };
}

/**
 * 场景单图生成：两步流程
 * Step 1: 文本AI将 location/time/prompt 转换为单图场景描述
 * Step 2: 图片AI根据描述生成单张场景参考图
 */
async function generateSceneSingleImage(db, log, cfg, sceneId, modelName, style, resolution) {
  const sceneRow = db.prepare(
    'SELECT id, drama_id, episode_id, location, time, prompt, polished_prompt, polished_prompt_single FROM scenes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(sceneId));
  if (!sceneRow) return { ok: false, error: 'scene not found' };
  const dramaFull = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(sceneRow.drama_id);
  if (!dramaFull) return { ok: false, error: 'unauthorized' };

  let mergedCfg = mergeCfgStyleWithDrama(cfg, dramaFull);
  mergedCfg = applySceneStyleOverride(mergedCfg, style);
  const eraHint = getSceneEraHint(db, sceneRow, dramaFull);
  let imagePrompt;

  // 注意：单图模式只检查 polished_prompt_single，即使 polished_prompt（四宫格）有值也不复用
  // 这样可以兼容老数据（老数据 polished_prompt 是四宫格内容，不能用于单图）
  const cachedSingle = String(sceneRow.polished_prompt_single || '').trim()
  if (cachedSingle && cachedScenePromptMatchesStyle(cachedSingle, mergedCfg)) {
    imagePrompt = String(sceneRow.polished_prompt_single).trim();
    log.info('[场景单图] 使用已保存的 polished_prompt_single，跳过文字AI', { scene_id: sceneId });
  } else {
    if (cachedSingle) {
      log.info('[场景单图] 画风已变化，重新生成缓存提示词', { scene_id: sceneId });
    }
    const location = (sceneRow.location || '').toString().trim();
    const time = (sceneRow.time || '').toString().trim();
    const rawPrompt = (sceneRow.prompt || '').toString().trim();
    const sceneDesc = [
      location ? `场景地点：${location}` : '',
      time ? `时间/时段：${time}` : '',
      rawPrompt ? `场景描述：${rawPrompt}` : '',
    ].filter(Boolean).join('\n');
    const inputText = sceneDesc || (location || '未知场景');

    const systemPrompt = [promptI18n.getScenePolishPromptSingle(mergedCfg), eraHint].filter(Boolean).join('\n\n');
    const userMsg = `请根据以下场景信息，生成单图场景参考图的提示词：\n\n${inputText}`;

    log.info('[场景单图] Step1 开始生成提示词', { scene_id: sceneId, location, time });

    let singleViewDescription;
    try {
      singleViewDescription = await aiClient.generateText(db, log, 'text', userMsg, systemPrompt, {
        model: modelName || undefined,
        max_tokens: 4000,
      });
    } catch (err) {
      log.error('[场景单图] Step1 文本AI失败，降级为直接使用场景描述', { error: err.message });
      singleViewDescription = inputText;
    }

    const styleEn = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();
    const styleZh = (mergedCfg.style.default_style_zh || '').trim();
    imagePrompt = buildSceneSingleImagePrompt(singleViewDescription, styleEn, styleZh);

    try {
      db.prepare('UPDATE scenes SET polished_prompt_single = ?, updated_at = ? WHERE id = ?').run(
        imagePrompt, new Date().toISOString(), Number(sceneId)
      );
    } catch (_) {}

    log.info('[场景单图] Step1 完成，开始Step2生图', { scene_id: sceneId });
  }

  if (eraHint && !imagePrompt.includes(eraHint)) imagePrompt = `${eraHint}\n\n${imagePrompt}`;
  imagePrompt = await ensurePromptLanguageForModel(db, log, modelName, imagePrompt);

  const imageGen = imageClient.createAndGenerateImage(db, log, {
    drama_id: sceneRow.drama_id,
    scene_id: sceneId,
    prompt: imagePrompt,
    model: modelName || undefined,
    size: resolveSceneImageSize(dramaFull, mergedCfg, resolution),
    quality: 'standard',
    provider: 'openai',
  });

  log.info('[场景单图] Step2 图片生成任务已提交', { scene_id: sceneId, image_gen_id: imageGen?.id });

  return { ok: true, image_generation: imageGen };
}

/**
 * 从场景现有图片中反向提取场景描述，更新 prompt 字段。
 */
async function extractSceneFromImage(db, log, cfg, sceneId) {
  const { generateTextWithVision, resolveEntityImageSource, EXTRACT_PROMPTS } = require('./aiClient');

  const sceneRow = db.prepare(
    'SELECT id, location, time, image_url, local_path, extra_images, ref_image FROM scenes WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(sceneId));
  if (!sceneRow) return { ok: false, error: 'scene not found' };

  const imgSrc = resolveEntityImageSource(sceneRow, cfg);
  if (!imgSrc) return { ok: false, error: '该场景暂无参考图片，请先上传图片' };

  const locationLabel = [sceneRow.location, sceneRow.time].filter(Boolean).join(' · ') || '场景';
  const { system: systemPrompt, user: userFn } = EXTRACT_PROMPTS.scene;
  const userPrompt = userFn(locationLabel);

  let prompt;
  try {
    prompt = await generateTextWithVision(db, log, 'text', userPrompt, systemPrompt, imgSrc, { max_tokens: 2000 });
  } catch (err) {
    log.error('[extractSceneFromImage] AI 调用失败', { sceneId, error: err.message });
    const errMsg = /image|vision|visual|multimodal/i.test(err.message)
      ? `AI 模型不支持图片识别，请在「AI 配置」中使用支持视觉的模型（如 GPT-4o、Gemini 1.5 等）【原始错误：${err.message.slice(0, 120)}】`
      : `AI 分析失败：${err.message}`;
    return { ok: false, error: errMsg };
  }

  db.prepare('UPDATE scenes SET prompt = ?, updated_at = ? WHERE id = ?')
    .run(prompt, new Date().toISOString(), Number(sceneId));

  log.info('[extractSceneFromImage] 场景描述提取成功', { sceneId, prompt_len: prompt.length });
  return { ok: true, prompt };
}

module.exports = {
  updateScene,
  updateScenePrompt,
  deleteScene,
  createScene,
  createSceneForEpisode,
  deleteScenesByEpisodeId,
  listByDramaId,
  getSceneById,
  generateSceneFourViewImage,
  upgradeLegacySceneLayout,
  buildSceneFourViewImagePrompt,
  generateSceneSingleImage,
  generateScenePromptOnly,
  generateSceneSinglePromptOnly,
  extractSceneFromImage,
};
