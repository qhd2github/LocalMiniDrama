// 角色库：与 Go character_library_service 对齐
const path = require('path');
const crypto = require('crypto');
const imageClient = require('./imageClient');
const { aspectRatioToSize } = require('./imageService');
const aiClient = require('./aiClient');
const promptI18n = require('./promptI18n');
const { mergeCfgStyleWithDrama } = require('../utils/dramaStyleMerge');
const jimengMaterialHubService = require('./jimengMaterialHubService');
const modelArkAssetConfigService = require('./modelArkAssetConfigService');
const uploadService = require('./uploadService');
const seedance2AssetGuards = require('../utils/seedance2AssetGuards');
const {
  appendSourceIdFilters,
  findExistingLibraryItem,
  insertLibraryItem,
  normalizeSourceId,
  updateLibraryItem: updateExistingLibraryItem,
} = require('./libraryDedup');

function applyStyleOverrideToCfg(cfg, styleOverride) {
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

function appendPrompt(base, extra) {
  const add = (extra || '').toString().trim();
  if (!add) return base;
  const current = (base || '').toString().trim();
  if (!current) return add;
  const lowerCurrent = current.toLowerCase();
  const lowerAdd = add.toLowerCase();
  if (lowerCurrent.includes(lowerAdd)) return current;
  return current + ', ' + add;
}

function generateCharacterImage(db, log, cfg, characterId, modelName, style) {
  const charRow = db.prepare(
    'SELECT id, drama_id, name, appearance, description, negative_prompt FROM characters WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const drama = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };

  let effectiveCfg = { ...cfg, style: { ...(cfg?.style || {}) } };
  try {
    const meta = drama.metadata ? (typeof drama.metadata === 'string' ? JSON.parse(drama.metadata) : drama.metadata) : null;
    if (meta && meta.aspect_ratio) {
      effectiveCfg.style.default_image_ratio = meta.aspect_ratio;
    }
  } catch (_) {}
  effectiveCfg = mergeCfgStyleWithDrama(effectiveCfg, drama);
  effectiveCfg = applyStyleOverrideToCfg(effectiveCfg, style);

  let prompt = '';
  if (charRow.appearance && String(charRow.appearance).trim()) {
    prompt = String(charRow.appearance);
  } else if (charRow.description && String(charRow.description).trim()) {
    prompt = String(charRow.description);
  } else {
    prompt = charRow.name || '';
  }
  const styleForImage = (effectiveCfg?.style?.default_style_en || effectiveCfg?.style?.default_style || '').trim();
  prompt = appendPrompt(prompt, styleForImage);
  if (!(style && String(style).trim())) {
    prompt = appendPrompt(prompt, effectiveCfg?.style?.default_role_style || '');
  }
  const ratioText = effectiveCfg?.style?.default_role_ratio
    ? String(effectiveCfg.style.default_role_ratio)
    : (effectiveCfg?.style?.default_image_ratio ? 'image ratio: ' + effectiveCfg.style.default_image_ratio : '');
  prompt = appendPrompt(prompt, ratioText);
  // 根据项目 aspect_ratio 动态计算图片尺寸，兜底 1920x1920
  let imageSize = null;
  try {
    const meta = drama.metadata ? (typeof drama.metadata === 'string' ? JSON.parse(drama.metadata) : drama.metadata) : null;
    if (meta && meta.aspect_ratio) imageSize = aspectRatioToSize(meta.aspect_ratio);
  } catch (_) {}
  imageSize = imageSize || '1920x1920';
  const userNeg = imageClient.resolveAssetUserNegativeForApi(modelName, charRow.negative_prompt);
  const imageGen = imageClient.createAndGenerateImage(db, log, {
    drama_id: charRow.drama_id,
    character_id: charRow.id,
    prompt,
    model: modelName || undefined,
    size: imageSize,
    quality: 'standard',
    provider: 'openai',
    user_negative_prompt: userNeg || undefined,
  });
  return { ok: true, image_generation: imageGen };
}

function listLibraryItems(db, query) {
  let sql = 'FROM character_libraries WHERE deleted_at IS NULL';
  const params = [];
  if (query.global === '1' || query.global === 1) {
    // 仅全局素材库（drama_id IS NULL）
    sql += ' AND drama_id IS NULL';
  } else if (query.drama_id != null && query.drama_id !== '') {
    // 本剧资源库
    sql += ' AND drama_id = ?';
    params.push(Number(query.drama_id));
  }
  if (query.category) {
    sql += ' AND category = ?';
    params.push(query.category);
  }
  if (query.source_type) {
    sql += ' AND source_type = ?';
    params.push(query.source_type);
  }
  sql = appendSourceIdFilters(query, sql, params);
  if (query.keyword) {
    sql += ' AND (name LIKE ? OR description LIKE ?)';
    const k = '%' + query.keyword + '%';
    params.push(k, k);
  }
  const countRow = db.prepare('SELECT COUNT(*) as total ' + sql).get(...params);
  const total = countRow.total || 0;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(query.page_size, 10) || 20));
  const offset = (page - 1) * pageSize;
  const rows = db.prepare('SELECT * ' + sql + ' ORDER BY created_at DESC LIMIT ? OFFSET ?').all(...params, pageSize, offset);
  return { items: rows.map(rowToItem), total, page, pageSize };
}

function createLibraryItem(db, log, req) {
  const now = new Date().toISOString();
  const sourceType = req.source_type || 'generated';
  const info = insertLibraryItem(db, 'character_libraries', {
    drama_id: req.drama_id ?? null,
    name: req.name || '',
    category: req.category ?? null,
    image_url: req.image_url || '',
    local_path: req.local_path ?? null,
    description: req.description ?? null,
    tags: req.tags ?? null,
    source_type: sourceType,
    source_id: normalizeSourceId(req.source_id) || null,
    created_at: now,
    updated_at: now,
  });
  log.info('Library item created', { item_id: info.lastInsertRowid });
  return getLibraryItem(db, String(info.lastInsertRowid));
}

function getLibraryItem(db, id) {
  const row = db.prepare('SELECT * FROM character_libraries WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  return row ? rowToItem(row) : null;
}

function updateLibraryItem(db, log, id, req) {
  const row = db.prepare('SELECT id FROM character_libraries WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!row) return null;
  const updates = [];
  const params = [];
  if (req.name != null) { updates.push('name = ?'); params.push(req.name); }
  if (req.category != null) { updates.push('category = ?'); params.push(req.category); }
  if (req.description != null) { updates.push('description = ?'); params.push(req.description); }
  if (req.tags != null) { updates.push('tags = ?'); params.push(req.tags); }
  if (req.image_url != null) { updates.push('image_url = ?'); params.push(req.image_url); }
  if (req.local_path != null) { updates.push('local_path = ?'); params.push(req.local_path); }
  if (req.source_type != null) { updates.push('source_type = ?'); params.push(req.source_type); }
  if (req.source_id != null) { updates.push('source_id = ?'); params.push(normalizeSourceId(req.source_id)); }
  if (updates.length === 0) return getLibraryItem(db, id);
  params.push(new Date().toISOString(), Number(id));
  db.prepare('UPDATE character_libraries SET ' + updates.join(', ') + ', updated_at = ? WHERE id = ?').run(...params);
  log.info('Library item updated', { item_id: id });
  return getLibraryItem(db, id);
}

function deleteLibraryItem(db, log, id) {
  const now = new Date().toISOString();
  const result = db.prepare('UPDATE character_libraries SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, Number(id));
  if (result.changes === 0) return false;
  log.info('Library item deleted', { item_id: id });
  return true;
}

function applyLibraryItemToCharacter(db, log, characterId, libraryItemId) {
  const item = getLibraryItem(db, libraryItemId);
  if (!item) return { ok: false, error: 'library item not found' };
  const charRow = db
    .prepare('SELECT id, drama_id, local_path, image_url, seedance2_asset FROM characters WHERE id = ? AND deleted_at IS NULL')
    .get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const drama = db.prepare('SELECT id FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };
  seedance2AssetGuards.markStaleOnCharacterMainImageDrift(db, log, charRow, {
    image_url: item.image_url || null,
    local_path: item.local_path || null,
  });
  const now = new Date().toISOString();
  db.prepare('UPDATE characters SET image_url = ?, local_path = ?, updated_at = ? WHERE id = ?').run(
    item.image_url || null,
    item.local_path || null,
    now,
    Number(characterId)
  );
  log.info('Library item applied to character', { character_id: characterId, library_item_id: libraryItemId });
  return { ok: true };
}

function uploadCharacterImage(db, log, characterId, imageUrl, opts = {}) {
  const charRow = db
    .prepare('SELECT id, drama_id, local_path, image_url, seedance2_asset FROM characters WHERE id = ? AND deleted_at IS NULL')
    .get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const drama = db.prepare('SELECT id FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };
  if (!opts.skipStaleMark) {
    seedance2AssetGuards.markStaleOnCharacterMainImageDrift(db, log, charRow, { image_url: imageUrl });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE characters SET image_url = ?, updated_at = ? WHERE id = ?').run(imageUrl || null, now, Number(characterId));
  log.info('Character image uploaded', { character_id: characterId });
  return { ok: true };
}

/** local_path → image_url 兜底：避免旧库 NOT NULL 约束报错 */
function resolveImageUrl(image_url, local_path) {
  if (image_url && !image_url.startsWith('data:')) return image_url;
  if (local_path) return `/static/${local_path}`;
  return image_url || null;
}

// 加入本剧资源库（带 drama_id）
function addCharacterToLibrary(db, log, characterId, category) {
  const charRow = db.prepare('SELECT * FROM characters WHERE id = ? AND deleted_at IS NULL').get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const drama = db.prepare('SELECT id FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };
  if (!charRow.image_url && !charRow.local_path) return { ok: false, error: '角色还没有形象图片' };
  const now = new Date().toISOString();
  const imageUrl = resolveImageUrl(charRow.image_url, charRow.local_path);
  const fields = {
    drama_id: charRow.drama_id,
    name: charRow.name,
    category: category ?? null,
    image_url: imageUrl,
    local_path: charRow.local_path || null,
    description: charRow.description || null,
    source_type: 'character',
    source_id: normalizeSourceId(charRow.id),
    updated_at: now,
  };
  const existing = findExistingLibraryItem(db, 'character_libraries', {
    dramaId: charRow.drama_id,
    sourceType: 'character',
    sourceId: charRow.id,
    imageUrl,
    localPath: charRow.local_path,
  });
  if (existing) {
    updateExistingLibraryItem(db, 'character_libraries', existing.id, fields);
    log.info('Character library item reused', { character_id: characterId, drama_id: charRow.drama_id, library_item_id: existing.id });
    return { ok: true, item: getLibraryItem(db, String(existing.id)), duplicated: true };
  }
  const info = insertLibraryItem(db, 'character_libraries', { ...fields, created_at: now });
  log.info('Character added to drama library', { character_id: characterId, drama_id: charRow.drama_id, library_item_id: info.lastInsertRowid });
  return { ok: true, item: getLibraryItem(db, String(info.lastInsertRowid)), duplicated: false };
}

// 加入全局素材库（drama_id = NULL）
function addCharacterToMaterialLibrary(db, log, characterId) {
  const charRow = db.prepare('SELECT * FROM characters WHERE id = ? AND deleted_at IS NULL').get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  if (!charRow.image_url && !charRow.local_path) return { ok: false, error: '角色还没有形象图片' };
  const now = new Date().toISOString();
  const imageUrl = resolveImageUrl(charRow.image_url, charRow.local_path);
  const fields = {
    drama_id: null,
    name: charRow.name,
    image_url: imageUrl,
    local_path: charRow.local_path || null,
    description: charRow.description || null,
    source_type: 'character',
    source_id: normalizeSourceId(charRow.id),
    updated_at: now,
  };
  const existing = findExistingLibraryItem(db, 'character_libraries', {
    dramaId: null,
    sourceType: 'character',
    sourceId: charRow.id,
    imageUrl,
    localPath: charRow.local_path,
  });
  if (existing) {
    updateExistingLibraryItem(db, 'character_libraries', existing.id, fields);
    log.info('Character material library item reused', { character_id: characterId, library_item_id: existing.id });
    return { ok: true, item: getLibraryItem(db, String(existing.id)), duplicated: true };
  }
  const info = insertLibraryItem(db, 'character_libraries', { ...fields, created_at: now });
  log.info('Character added to material library (global)', { character_id: characterId, library_item_id: info.lastInsertRowid });
  return { ok: true, item: getLibraryItem(db, String(info.lastInsertRowid)), duplicated: false };
}

function updateCharacter(db, log, characterId, req) {
  const charRow = db
    .prepare('SELECT id, drama_id, local_path, image_url, seedance2_asset FROM characters WHERE id = ? AND deleted_at IS NULL')
    .get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const drama = db.prepare('SELECT id FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };
  const updates = [];
  const params = [];
  if (req.name != null) { updates.push('name = ?'); params.push(req.name); }
  if (req.role != null) { updates.push('role = ?'); params.push(req.role); }
  if (req.appearance != null) { updates.push('appearance = ?'); params.push(req.appearance); }
  if (req.personality != null) { updates.push('personality = ?'); params.push(req.personality); }
  if (req.description != null) { updates.push('description = ?'); params.push(req.description); }
  if (req.image_url != null) { updates.push('image_url = ?'); params.push(req.image_url); }
  if (req.local_path != null) { updates.push('local_path = ?'); params.push(req.local_path); }
  if (req.polished_prompt != null) { updates.push('polished_prompt = ?'); params.push(req.polished_prompt); }
  if (req.stages != null) { updates.push('stages = ?'); params.push(typeof req.stages === 'string' ? req.stages : JSON.stringify(req.stages)); }
  if (req.negative_prompt !== undefined) { updates.push('negative_prompt = ?'); params.push(req.negative_prompt); }
  if (updates.length === 0) return { ok: true };
  if (req.image_url != null || req.local_path != null) {
    seedance2AssetGuards.markStaleOnCharacterMainImageDrift(db, log, charRow, {
      image_url: req.image_url != null ? req.image_url : charRow.image_url,
      local_path: req.local_path != null ? req.local_path : charRow.local_path,
    });
  }
  params.push(new Date().toISOString(), characterId);
  db.prepare('UPDATE characters SET ' + updates.join(', ') + ', updated_at = ? WHERE id = ?').run(...params);
  log.info('Character updated', { character_id: characterId });
  return { ok: true };
}

function deleteCharacter(db, log, characterId) {
  const charRow = db.prepare('SELECT id, drama_id FROM characters WHERE id = ? AND deleted_at IS NULL').get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const drama = db.prepare('SELECT id FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };
  const now = new Date().toISOString();
  db.prepare('UPDATE characters SET deleted_at = ? WHERE id = ?').run(now, Number(characterId));
  log.info('Character deleted', { id: characterId });
  return { ok: true };
}

/**
 * 批量生成角色图片（与 Go BatchGenerateCharacterImages 对齐：为每个角色单独起一个异步任务并发生成）
 */
function batchGenerateCharacterImages(db, log, cfg, characterIds, modelName, style) {
  const ids = Array.isArray(characterIds) ? characterIds.map((id) => String(id)) : [];
  if (ids.length === 0) return { ok: false, error: 'character_ids 不能为空' };
  if (ids.length > 10) return { ok: false, error: '单次最多生成10个角色' };
  log.info('Starting batch character reference headshot generation', { count: ids.length, model: modelName, character_ids: ids });
  // 每个角色单独起一个异步任务，不阻塞响应
  for (const characterId of ids) {
    const charId = characterId;
    setImmediate(async () => {
      try {
        const out = await generateCharacterFourViewImage(db, log, cfg, charId, modelName, style);
        if (!out.ok) {
          log.warn('Batch character four-view skip', { character_id: charId, error: out.error });
          return;
        }
        log.info('Batch character four-view submitted', { character_id: charId, image_gen_id: out.image_generation ? out.image_generation.id : null });
      } catch (err) {
        log.error('Batch character four-view failed', { character_id: charId, error: err.message });
      }
    });
  }
  log.info('Batch character four-view tasks queued', { total: ids.length });
  return { ok: true, count: ids.length };
}

function rowToItem(r) {
  return {
    id: r.id,
    drama_id: r.drama_id ?? null,
    name: r.name,
    category: r.category,
    image_url: r.image_url,
    local_path: r.local_path,
    description: r.description,
    tags: r.tags,
    source_type: r.source_type || 'generated',
    source_id: r.source_id || null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/**
 * 角色四视图生成：两步流程
 * Step 1: 文本AI将 appearance 转换为标准四视图绘图描述
 * Step 2: 图片AI根据描述生成 16:9 四格角色参考图
 */
/**
 * 组装最终图片生成 prompt（布局指令 + 角色描述 + 风格 + 硬性要求）
 * 这是实际发给图片AI的完整 prompt，与 polished_prompt 字段内容一致。
 */
/**
 * SDXL 系模型（juggernaut / realvis / sdxl / pony 等）的 CLIP 基本读不懂中文，
 * 中文分区描述会被当成噪音 → 这类模型让润色 LLM 直接输出英文描述。
 */
const SDXL_LIKE_MODEL = /(juggernaut|realvis|sdxl|pony|dreamshaper|epicrealism|majicmix|chilloutmix|jibmix|animagine)/i;

/** 该模型是否更适合英文提示词 */
function prefersEnglishDescription(modelName) {
  return SDXL_LIKE_MODEL.test(String(modelName || ''));
}

/** 润色提示词的可选参数（按模型族选择描述语言） */
function rolePolishOptions(modelName) {
  const descriptionLang = prefersEnglishDescription(modelName) ? 'en' : 'zh';
  return { descriptionLang };
}

/**
 * 从描述文本中识别性别，用于在英文约束里强调，防止图片 AI 生成错误性别。
 * @returns {'MALE'|'FEMALE'|null}
 */
function detectGenderFromDescription(text) {
  if (!text) return null;
  const t = text;

  // ── 第1层：最明确的性别词 ───────────────────────────────────────────
  if (/男性|男生|男孩|男人|帅哥|先生/.test(t)) return 'MALE';
  if (/女性|女生|女孩|女人|美女|小姐|女士/.test(t)) return 'FEMALE';

  // ── 第2层：亲属/称谓（复合词，误判率极低）────────────────────────
  // 男：哥哥 大哥 二哥 老哥 / 兄长 兄弟 / 弟弟 老弟 小弟 /
  //     爸爸 父亲 老爸 / 爷爷 老爷 大爷 / 叔叔 伯伯 舅舅
  if (/哥哥|大哥|二哥|老哥|小哥|兄长|兄弟|弟弟|老弟|小弟|爸爸|父亲|老爸|爷爷|老爷|叔叔|伯伯|舅舅/.test(t)) return 'MALE';
  // 女：姐姐 大姐 二姐 / 妹妹 小妹 / 妈妈 母亲 老妈 /
  //     奶奶 姑姑 婶婶 阿姨
  if (/姐姐|大姐|二姐|老姐|小姐姐|妹妹|小妹|大妹|妈妈|母亲|老妈|奶奶|姑姑|婶婶|阿姨/.test(t)) return 'FEMALE';

  // ── 第3层：角色定位词 ──────────────────────────────────────────────
  if (/男主|男二|男三|男配|男反|男一号/.test(t)) return 'MALE';
  if (/女主|女二|女三|女配|女反|女一号/.test(t)) return 'FEMALE';

  // ── 第4层：常见中文名字模式 ───────────────────────────────────────
  // 「小/大/老/阿 + 典型男性用字」
  // 典型男性字：明刚强磊军勇鹏龙伟超豪杰浩宇轩博远志峰涛
  if (/小明|小刚|小强|小磊|小军|小勇|小鹏|小龙|小伟|小超|小豪|小杰|小浩|小宇|小轩|小博|小远|小志|小峰|小涛|大壮|阿强|阿勇|阿明|阿刚|阿豪|老刚|老强/.test(t)) return 'MALE';
  // 「小/大/老/阿 + 典型女性用字」
  // 典型女性字：美红花丽燕芳英敏静娟慧梅香秀玲萍云雪莹晴
  if (/小美|小红|小花|小丽|小燕|小芳|小英|小敏|小静|小娟|小慧|小梅|小香|小秀|小玲|小萍|小云|小雪|小莹|小晴|阿美|阿花|阿丽|阿燕|阿芳|阿英|阿梅/.test(t)) return 'FEMALE';

  // ── 第5层：单字称谓（放最后，避免误判）───────────────────────────
  // 只匹配单独作称谓出现的情况（前后有汉字边界或标点）
  if (/[（(【「\s：:]哥[）)】」\s,，。！!]|^哥[,，。]|[他]哥\b/.test(t)) return 'MALE';

  // ── 第6层：英文兜底 ────────────────────────────────────────────────
  if (/\b(male|man|boy|gentleman|he|his)\b/i.test(t)) return 'MALE';
  if (/\b(female|woman|girl|lady|she|her)\b/i.test(t)) return 'FEMALE';

  return null;
}

/**
 * @param {string} fourViewDescription 文本AI润色后的角色四格描述
 * @param {string} [styleEn] default_style_en 或 fallback default_style
 * @param {string} [styleZh] default_style_zh（可与 en 相同；相同时不重复输出英文行）
 */
/**
 * 从角色外貌描述里抽出「服装」那一句（含配饰）。
 * 用途：造型只写体型变化（如怀孕）没写衣服时，沿用角色原有服装，避免模型自由发挥换装。
 */
/** 服装名词（提取服装 + 判断提示词是否已指定服装都用它） */
const GARMENT_RE = /(连衣裙|长裙|短裙|裙子|衬衫|衬衣|西装|外套|大衣|风衣|夹克|毛衣|针织|棉袄|棉衣|棉袍|袍|长衫|短衫|布衣|马甲|背心|T恤|卫衣|披肩|斗篷|披风|长裤|短裤|牛仔裤|裤子|裤|鞋|靴|高跟鞋|运动鞋|布鞋|袜|耳饰|项链|腕表|手表|腰带|帽|裙|制服|校服|礼服|婚纱|铠甲|盔甲|dress|skirt|shirt|pants|trousers|suit|coat|jacket|sweater|shoe|boot)/i;

function extractClothingFromAppearance(appearance) {
  const t = String(appearance || '');
  if (!t) return '';
  const parts = t.split(/[，。；,;\n]/).map((x) => x.trim()).filter(Boolean);
  const hits = parts.filter((seg) => {
    // 五官 / 年龄 / 表情 / 体态 段不是服装
    if (/(脸|眼|眉|唇|鼻|发|肤色|身材|手|颈|表情|年龄|岁|婴儿|褙褓)/.test(seg)) return false;
    // 「穿厚实棉袄」这种没有「身」字的写法也要认
    if (/(身穿|穿着|身着|衣着|着装|披着|套着|^穿|dressed in|wearing)/i.test(seg)) return true;
    return GARMENT_RE.test(seg);
  });
  return hits.join('，');
}

/** 造型描述里是否已经指定了服装 */
const CLOTHING_HINT = /(衣|裙|裤|西装|衬衫|外套|大衣|风衣|夹克|毛衣|针织|T恤|吊带|鞋|靴|袜|帽|围巾|腰带|耳饰|项链|腕表|手表|dress|skirt|shirt|pants|trousers|suit|coat|jacket|sweater|shoe|boot|hat|scarf)/i;

/**
 * 角色参考表的默认负面提示词。
 * 正向提示词里不再写「NOT grid / No watermark」这类否定句——注意力不会执行否定，
 * 反而把 grid / collage / text 这些词喂进模型；统一放到负面提示词里。
 */
const ROLE_SHEET_NEGATIVE_PROMPT = [
  '2x2 grid', 'four equal quadrants', 'split panels', 'side-by-side layout',
  'photo collage', 'comic panels', 'multiple images in one frame',
  'watermark', 'logo', 'signature', 'text', 'caption', 'letters', 'chinese characters',
  'environment', 'background scenery', 'furniture', 'floor shadow',
  'extra limbs', 'extra fingers', 'deformed hands', 'mutated hands',
  'plastic skin', 'oversaturated', 'blurry', 'lowres', 'jpeg artifacts',
].join(', ');

/** 合并角色资产自定义负面词与参考表默认负面词（已包含的项不重复追加） */
function buildRoleSheetNegativePrompt(userNegative) {
  const user = String(userNegative || '').trim();
  if (!user) return ROLE_SHEET_NEGATIVE_PROMPT;
  const lower = user.toLowerCase();
  const extra = ROLE_SHEET_NEGATIVE_PROMPT
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t && !lower.includes(t.toLowerCase()));
  return extra.length ? `${user}, ${extra.join(', ')}` : user;
}

/**
 * 组装角色参考表的最终生图提示词。
 * 结构：画风（只出现一次）→ 版式（正向描述）→ 分区内容 → 性别锁定 → 质量词。
 * 刻意不再重复画风（原来 zh + en + Reiterate 三处重复，浪费 token 且摊薄权重）。
 */
function buildFourViewImagePrompt(fourViewDescription, styleEn, styleZh) {
  const layout = promptI18n.getRoleGenerateImagePrompt();
  const en = (styleEn || '').trim();
  const zh = (styleZh || '').trim();
  // 画风只出现一次：优先英文（CLIP/T5 对英文风格词更敏感），没有英文才退回中文
  const styleLine = en ? `Art style: ${en}.` : (zh ? `画风：${zh}` : '');

  const description = sanitizeFourViewDescription(fourViewDescription);
  const gender = detectGenderFromDescription(fourViewDescription);
  const genderLine = gender === 'MALE'
    ? 'Male character only: masculine build and facial features.'
    : gender === 'FEMALE'
      ? 'Female character only: feminine build and facial features.'
      : '';

  const body = [styleLine, layout, description, genderLine].filter(Boolean).join('\n\n');
  // 质量词只补「还没出现过」的：项目画风里通常已含 sharp focus / real skin texture，避免重复摊薄权重
  const qualityLine = dedupeQualityFragments(
    'photoreal skin texture, sharp focus, natural lighting, RAW photo, ultra detailed',
    body
  );
  return qualityLine ? `${body}\n\n${qualityLine}` : body;
}

/**
 * 清洗 AI 润色的分区描述：
 * - 丢掉「无原文依据，不设此项」这类空分区（模型会照着画一个空框，白占像素）
 * - 丢掉【标题栏】内的中文标题（图像模型渲染中文必然乱码，负面词里也禁了 text）
 */
function sanitizeFourViewDescription(description) {
  const text = String(description || '').trim();
  if (!text) return '';
  // 没有【分区】结构（降级成单段外貌描述、或模型没按格式输出）→ 原样保留，避免整段被清空
  if (!text.includes('【')) return text;
  const emptyBody = /^(无|没有|不设|无原文依据|none|n\/a|not applicable|skip|-|—)/i;
  const blocks = text.split(new RegExp('\n(?=【)'));
  const kept = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const head = lines[0] || '';
    const rest = lines.slice(1).join('\n').trim();
    const restPlain = rest.replace(/[（(].*?[）)]/g, '').trim();
    if (head.includes('标题栏')) continue;
    // 旧版分区（脸特写 / 侧脸特写 / 服装细节 / 道具小窗）会被图像模型画成额外格子 → 丢弃，只留三视图分区
    if (/FACE HERO|SIDE PROFILE|COSTUME\s*\/|MATERIAL & TEXTURE|SIGNATURE PROP/i.test(head)) continue;
    if (!restPlain || emptyBody.test(restPlain)) continue;
    kept.push(block.trim());
  }
  const out = kept.join('\n');
  // 兜底：全部被判空时不清空（宁可多一点噪音，也不能丢掉人物描述）
  return out || text;
}

/** 比较用归一化：小写、连字符转空格、压缩空白 */
function normalizeForCompare(text) {
  return String(text || '').toLowerCase().replace(/[-_\/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 逐项剔除已在正文中出现的质量词（忽略连字符、大小写、复数差异） */
function dedupeQualityFragments(fragments, haystack) {
  const hay = normalizeForCompare(haystack);
  return String(fragments || '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => {
      if (!t) return false;
      const key = normalizeForCompare(t);
      if (hay.includes(key)) return false;
      const singular = key.replace(/(\w{3,})s/g, '$1');
      return !hay.includes(singular);
    })
    .join(', ');
}

/**
 * 判断 polished_prompt 是否已是「拼好的完整提示词」（画风 + 版式 + 分区 + 性别 + 质量词）。
 * 新版只存**分区内容**，画风/版式在生成时才拼；旧数据里是整段，需要剔掉旧版式后按当前版式重拼。
 */
function isFullAssembledPrompt(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  return /^\s*Art style:/im.test(t)
    || /Character reference sheet on one single canvas/i.test(t)
    || /MANDATORY ART STYLE/i.test(t)
    || /Male character only:|Female character only:/i.test(t);
}

/** 当前版式标记：命中说明已是新版整段，直接发 */
const CURRENT_ROLE_LAYOUT_RE = /Character three-view turnaround sheet on one single canvas/i;
/** 旧版（四/五格工业分栏）版式段 + 旧画风/性别行：重拼时先剥掉，否则旧版式会继续生效 */
const LEGACY_ROLE_LAYOUT_RE = /Character reference sheet on one single canvas[\s\S]*?same identity and age\)\.?/i;
const LEGACY_ROLE_LINE_RE = /^\s*(Art style:|MANDATORY ART STYLE|【画风[^】]*】|(?:Male|Female) character only:)[^\n]*$/gim;
const LEGACY_ROLE_TAIL_RE = /\n+Reiterate:[\s\S]*$/i;

/** polished_prompt（分区内容 / 旧版整段）→ 真正发给图片模型的整段提示词 */
function composeFourViewPrompt(storedPrompt, styleEn, styleZh) {
  const stored = String(storedPrompt || '').trim();
  // 已是当前版式 → 原样发
  if (CURRENT_ROLE_LAYOUT_RE.test(stored)) return stored;
  // 旧版整段 → 剔掉旧版式/旧画风/性别行/重申尾，按当前三视图版式重拼（不用手动“重新生成提示词”）
  if (isFullAssembledPrompt(stored)) {
    const rebuilt = stored
      .replace(LEGACY_ROLE_LAYOUT_RE, '')
      .replace(LEGACY_ROLE_LINE_RE, '')
      .replace(LEGACY_ROLE_TAIL_RE, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return buildFourViewImagePrompt(rebuilt, styleEn, styleZh);
  }
  return buildFourViewImagePrompt(stored, styleEn, styleZh);
}

/** 旧版版式标记：命中说明是改造前的 polished_prompt，需要按新版式重建 */
const LEGACY_PROMPT_MARKERS = ['image only, no text reply', 'not a 2×2 or 4×4 grid', 'industrial character reference sheet'];

/** 已保存的 polished_prompt 是否是改造前的旧版 */
function isLegacyFourViewPrompt(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  const lower = t.toLowerCase();
  return LEGACY_PROMPT_MARKERS.some((m) => lower.includes(m.toLowerCase()));
}

/**
 * 仅生成（并保存）角色四视图提示词，不触发图片生成。
 * 供前端「生成提示词」按钮调用，或提取角色后后台异步调用。
 * @returns {{ ok: boolean, polished_prompt?: string, error?: string }}
 */
async function generateCharacterPromptOnly(db, log, cfg, characterId, modelName, style) {
  const charRow = db.prepare(
    'SELECT id, drama_id, name, appearance, description FROM characters WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };

  const dramaFull = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  let mergedCfg = mergeCfgStyleWithDrama(cfg, dramaFull || {});
  mergedCfg = applyStyleOverrideToCfg(mergedCfg, style);

  let appearanceText = '';
  if (charRow.appearance && String(charRow.appearance).trim()) {
    appearanceText = String(charRow.appearance).trim();
  } else if (charRow.description && String(charRow.description).trim()) {
    appearanceText = String(charRow.description).trim();
  } else {
    appearanceText = charRow.name || '';
  }

  const systemPrompt = promptI18n.getRolePolishPrompt(mergedCfg, rolePolishOptions(modelName));
  const userPrompt = `角色名称：${charRow.name}\n\n角色描述：\n${appearanceText}`;

  log.info('[四视图提示词] 开始生成', { character_id: characterId, name: charRow.name });

  let fourViewDescription;
  try {
    fourViewDescription = await aiClient.generateText(db, log, 'text', userPrompt, systemPrompt, {
      scene_key: 'role_image_polish',
      model: modelName || undefined,
      max_tokens: 4000,
    });
  } catch (err) {
    log.error('[四视图提示词] 文本AI失败，降级为外貌描述', { error: err.message });
    fourViewDescription = appearanceText;
  }

  // 只保存「分区内容」：画风/版式/性别/质量词在生成时由 composeFourViewPrompt 拼上，
  // 这样这个输入框短、可读、可改，且换画风不用逐角色重新生成。
  const polishedPrompt = sanitizeFourViewDescription(fourViewDescription);

  // 保存到 characters.polished_prompt
  db.prepare('UPDATE characters SET polished_prompt = ?, updated_at = ? WHERE id = ?').run(
    polishedPrompt, new Date().toISOString(), Number(characterId)
  );

  log.info('[四视图提示词] 生成并保存完成', { character_id: characterId, length: polishedPrompt.length });
  return { ok: true, polished_prompt: polishedPrompt };
}

/**
 * 为某套造型生成一张「造型参考图」：单人、正面、纯色背景，产出后由前端写回 character_looks.image_url。
 * 身份用 identity_anchors（不含服装），服装用造型的 costume_text —— 与日常出图链路一致的分工。
 */
/**
 * 为某套造型生成一张「造型参考图」：单人 · 全身 · 纯色背景，并把**角色主图作为参考图**锁住脸部身份。
 * 身份脸部特征来自参考图 + identity_anchors；服装/体型/身体状态来自 look.costume_text。
 */
/**
 * 造型图首选工作流：Flux2-Klein 一致性换装（锁脸 + 全身）。
 * 造型图对"参考图 + 全身构图"要求高，纯文生图工作流做不到，所以这里固定优先它。
 */
const LOOK_IMAGE_PREFERRED_WORKFLOW = 'D19-Flux2Klein9B超强一致换装';

/** 形象画幅约定：人物 / 道具 9:16，场景 16:9 */
const CHARACTER_IMAGE_ASPECT = '9:16';

/**
 * 角色参考图固定工作流（纯文生图 · 写实质感）。
 * 参考图是全片人脸一致性的源头，换工作流 = 换画风 + 换脸，所以锁死不给选。
 */
const CHARACTER_REFERENCE_WORKFLOW = 'T01-Krea2文生图超强写实质感';

/** 角色参考图画幅：3:4 胸像定妆照（9:16 全身会把脸压得太小，做参考图锁不住脸） */
const CHARACTER_REFERENCE_ASPECT = '3:4';

/** 找一个可用的「换装/一致性」参考图工作流（优先固定名字，其次按名称模糊匹配） */
function pickLookWorkflow(db, requested) {
  try {
    const exact = db.prepare(
      "SELECT name FROM comfy_workflows WHERE name = ? AND kind = 'image' AND deleted_at IS NULL AND health_status = 'ok' LIMIT 1"
    ).get(LOOK_IMAGE_PREFERRED_WORKFLOW);
    if (exact && exact.name) return exact.name;
    const fuzzy = db.prepare(
      `SELECT name FROM comfy_workflows
        WHERE deleted_at IS NULL AND kind = 'image' AND health_status = 'ok'
          AND (name LIKE '%换装%' OR name LIKE '%一致%')
        ORDER BY id DESC LIMIT 1`
    ).get();
    return (fuzzy && fuzzy.name) || '';
  } catch (_) {
    return '';
  }
}

/**
 * ComfyUI 工作流是否吃参考图（含 LoadImage / VHS_LoadImage / 绑定里有 image 输入）。
 * 纯文生图工作流（如 juggernaut-xl-t2i）会**静默忽略**参考图 → 造型图脸对不上，必须在提交前拦住。
 */
function comfyWorkflowSupportsReference(db, modelName) {
  if (!modelName) return true;
  try {
    const wfStore = require('./comfyuiWorkflow');
    const row = wfStore.findWorkflowByName(db, modelName);
    if (!row) return true; // 找不到工作流就不做判定，交给下游报错
    const json = row.workflow_json ? JSON.parse(row.workflow_json) : {};
    const hasImageLoader = Object.values(json || {}).some((n) => /LoadImage|LoadVideo|VHS_Load/i.test(n?.class_type || ''));
    const bindings = row.bindings ? JSON.parse(row.bindings) : {};
    const hasImageBinding = Object.keys(bindings || {}).some((k) => /image|reference/i.test(k));
    return hasImageLoader || hasImageBinding;
  } catch (_) {
    return true;
  }
}

/**
 * 从设定图里裁出「脸特写」那一格（三视图取正面格上方头颈区，旧四格取第 1 格）。
 * 用途：造型要改变体型（怀孕/增重/受伤）时，只锁脸、不把参考图的瘦身形带进来。
 */
async function cropCharacterSheetFacePanel(db, log, storageLocalPath, imageRef, variant = 'a') {
  try {
    const sharp = require('sharp');
    const path = require('path');
    const fs = require('fs');
    const cropUtil = require('../utils/characterSheetCrop');
    const src = String(imageRef || '').trim();
    if (!src) return null;
    const relPath = src.replace(/^https?:\/\/[^/]+\//, '').split('/static/').pop().replace(/^\/+/, '');
    const abs = path.join(storageLocalPath, relPath);
    if (!fs.existsSync(abs)) return null;
    const meta = await sharp(fs.readFileSync(abs)).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (!w || !h) return null;

    const pad = variant === 'b' ? 1 : 0;
    const outRel = relPath.replace(/(\.[a-z]+)$/i, `_face_${variant}$1`);
    const outAbs = path.join(storageLocalPath, outRel);

    if (w / h >= 1.45) {
      const panels = await cropUtil.detectPanels(abs);
      const hasFacePanel = panels.length >= 4; // 旧四格版：第 1 格就是脸特写
      const box = panels.length ? panels[0] : { left: 0, width: Math.round(w * 0.3) };
      // 三视图版没有脸特写格 → 取正面格上方 26%（头颈区），只锁脸、不带身形
      const cropH = hasFacePanel ? h : Math.max(2, Math.round(h * 0.26) - pad);
      await sharp(fs.readFileSync(abs))
        .extract({ left: box.left, top: 0, width: Math.max(2, box.width - pad), height: cropH })
        .toFile(outAbs);
      return outRel;
    }
    // 单人图（现在主图已是裁好的全身格）：取上方 26% 作为脸/颈参考，避免把身形也锁死
    const cropH = Math.max(2, Math.round(h * 0.26) - pad);
    await sharp(fs.readFileSync(abs))
      .extract({ left: 0, top: 0, width: w, height: Math.min(cropH, h) })
      .toFile(outAbs);
    return outRel;
  } catch (err) {
    if (log) log.warn('[造型图] 脸特写裁切失败', { error: err.message });
    return null;
  }
}

/**
 * 从身份文本里剔除妆容描述。
 * 原因：角色 appearance / identity_anchors 里常写「涂着亮色唇膏」「妆容精致」「bright lipstick」，
 * 这些词会直接盖掉造型里的「素颜 / 无妆容」，导致怎么改都带口红。
 */
function stripMakeupFromIdentity(text) {
  const t = String(text || '');
  if (!t) return t;
  const cleaned = t
    .replace(/[，、;；]?\s*(with\s+)?(bright|red|bold)?\s*lipstick/gi, '')
    .replace(/[，、;；]?\s*(full lips with|with)\s*makeup/gi, '')
    .replace(/[，、;；]?\s*(heavy|light|full|natural)?\s*makeup/gi, '')
    .replace(/[，、;；]?\s*(eyeshadow|eyeliner|mascara|blush|foundation)/gi, '')
    .replace(/[，、;；]?\s*涂着[^，。；,;]*唇膏/g, '')
    .replace(/[，、;；]?\s*[浓精]?妆容[^，。；,;]*/g, '')
    .replace(/[，、;；]?\s*(口红|唇膏|唇彩)/g, '')
    .replace(/[，、;；]?\s*(眼影|腮红|睫毛膏|眼线)/g, '')
    .replace(/\|\s*$/, '')
    .replace(/([;；,])\s*(?=[;；,])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || t;
}

/** 造型是否在改变体型/身体状态（这类造型不能把"全身参考图"塞进去，否则体型会被拉回原样） */
const BODY_CHANGE_HINT = /(孕|怀孕|pregnant|孕肚|腹部|隆起|大肚子|肚|胖|瘦|增重|减重|受伤|绷带|骨折|年龄|变老|衰老|肌肉|健壮|纤细|发福)/i;

/** 把常见中文体型/状态词补成英文短语（Flux/T5 英文权重更高，中文单靠一句常被参考图压过） */
function bodyStateHints(text) {
  const t = String(text || '');
  const out = [];
  if (/孕晚期|third trimester/i.test(t)) out.push('third trimester pregnancy, very large pregnant belly (8-9 months), the belly protrudes clearly beyond the torso outline');
  else if (/孕中期|second trimester/i.test(t)) out.push('second trimester pregnancy, clearly visible round baby bump');
  else if (/孕早期|first trimester/i.test(t)) out.push('early pregnancy, slight baby bump');
  else if (/孕|怀孕|pregnant/i.test(t)) out.push('pregnant woman with a large baby bump');
  if (/大肚子|腹部明显隆起|肚子突出|圆肚/i.test(t)) out.push('round protruding belly, obvious pregnant silhouette');
  // 服装被肚子撑起（否则模型会把衣服画回修身平腹的样子）
  if (/孕|怀孕|pregnant|肚子|腹/i.test(t)) out.push('the clothing is stretched tight over the belly, fabric pulled by the bump');
  if (/无妆|素颜|no makeup/i.test(t)) out.push('bare face, no makeup, natural skin');
  if (/年长|变老|衰老/i.test(t)) out.push('visibly older');
  return out.join(', ');
}

/**
 * 从「四格/多格角色设定图」里裁出正面全身那一格，作为造型图的参考图。
 * 版式：三视图（正面 | 90° 侧面 | 背面）取第 1 格；旧四格（脸特写 | 正面 | 背面 | 侧脸）取第 2 格。
 * 直接把整张设定图当参考，模型会照抄整版布局 → 生成结果只有一堆小人。
 * @returns {Promise<string|null>} 相对存储路径（可直接作为参考图），失败返回 null
 */
/**
 * 同一张参考图的「变体」：多槽位工作流（如 D19 要 2 张）不接受重复文件，
 * 这里裁掉 1px 生成形式上不同的文件，内容与主体完全一致，用作第二槽位。
 */
async function makeRefVariant(storageLocalPath, imageRel, suffix = 'v') {
  try {
    const sharp = require('sharp');
    const path = require('path');
    const fs = require('fs');
    const rel = String(imageRel || '').replace(/^https?:\/\/[^/]+\//, '').split('/static/').pop().replace(/^\/+/, '');
    if (!rel) return null;
    const abs = path.join(storageLocalPath, rel);
    if (!fs.existsSync(abs)) return null;
    const meta = await sharp(abs).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (w < 4 || h < 4) return null;
    const outRel = rel.replace(/(\.[a-z]+)$/i, `_${suffix}$1`);
    await sharp(fs.readFileSync(abs))
      .extract({ left: 0, top: 0, width: w - 1, height: h })
      .toFile(path.join(storageLocalPath, outRel));
    return outRel;
  } catch (_) {
    return null;
  }
}

async function cropCharacterSheetFrontPanel(db, log, storageLocalPath, imageRef) {
  try {
    const path = require('path');
    const fs = require('fs');
    const cropUtil = require('../utils/characterSheetCrop');
    const src = String(imageRef || '').trim();
    if (!src) return null;
    const relPath = src.replace(/^https?:\/\/[^/]+\//, '').split('/static/').pop().replace(/^\/+/, '');
    const abs = path.join(storageLocalPath, relPath);
    if (!fs.existsSync(abs)) return null;
    const cropped = await cropUtil.cropFrontPanel(abs);
    if (!cropped) return null; // 已经是单图（非设定图）→ 调用方直接用原图
    return cropUtil.toStorageRel(storageLocalPath, cropped);
  } catch (err) {
    if (log) log.warn('[造型图] 设定图裁切失败（继续用整张图作参考）', { error: err.message });
    return null;
  }
}

async function generateCharacterLookImage(db, log, cfg, characterId, lookId, modelName, style, resolution, opts = {}) {
  const ch = db
    .prepare('SELECT id, drama_id, name, appearance, polished_prompt, identity_anchors, negative_prompt, image_url, local_path FROM characters WHERE id = ? AND deleted_at IS NULL')
    .get(Number(characterId));
  if (!ch) return { ok: false, error: 'character not found' };

  // opts.costumeText：不绑定造型记录的临时生成（角色「高清正面照」用它 + persistToCharacter）
  let look = null;
  if (lookId != null) {
    look = require('./characterLookService').getById(db, lookId);
    if (!look || Number(look.character_id) !== Number(ch.id)) return { ok: false, error: '造型不存在' };
  }
  const costumeText = String((look && look.costume_text) || opts.costumeText || '').trim();
  if (!costumeText) return { ok: false, error: '请先填写造型的服装/体型描述，再生成造型图' };

  const drama = db.prepare('SELECT style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(ch.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };

  let mergedCfg = mergeCfgStyleWithDrama(cfg, drama);
  mergedCfg = applyStyleOverrideToCfg(mergedCfg, style);

  let anchors = null;
  try {
    anchors = ch.identity_anchors ? JSON.parse(ch.identity_anchors) : null;
  } catch (_) {}
  const identity = require('./framePromptService').buildCharacterAnchorText(ch.name, anchors, ch.appearance);

  const styleEn = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();
  const styleZh = (mergedCfg.style.default_style_zh || '').trim();
  const styleLine = styleEn ? `Art style: ${styleEn}.` : (styleZh ? `画风：${styleZh}` : '');

  // 模型能力检查：纯文生图工作流会静默忽略参考图 → 造型图脸必然对不上，直接拦住并给出建议
  // 注意：comfyui 判定要看**图片 AI 配置**（cfg 是服务端配置，provider 不是 comfyui）
  let imageCfg = null;
  try {
    imageCfg = imageClient.getDefaultImageConfig(db, modelName || undefined);
  } catch (_) {}
  const isComfy = String(imageCfg?.provider || '').toLowerCase().includes('comfy')
    || String(imageCfg?.api_protocol || '').toLowerCase() === 'comfyui';
  // 选出真正可用的模型：
  // 纯文生图工作流吃不到参考图（脸对不上、也不听"全身"指令），若实例上有「换装/一致性」类
  // 参考图工作流且健康，则自动改用，保证"锁脸 + 全身"。
  // 造型图固定走「换装/一致性」工作流（默认 D19）：它对参考图 + 全身构图的遵循度最好
  // 构图：headshot = 脸部高清定妆照（角色参考图用），与造型全身照互斥
  const wantHeadshot = String(opts.framing || '') === 'headshot';

  let effectiveModel = modelName || '';
  let lookWarning = '';
  const lookWf = isComfy ? pickLookWorkflow(db, modelName) : '';
  if (isComfy) {
    const selectedOk = effectiveModel && comfyWorkflowSupportsReference(db, effectiveModel);
    if (!selectedOk) {
      if (lookWf) {
        if (effectiveModel && effectiveModel !== lookWf) {
          lookWarning = `造型图统一使用「${lookWf}」（锁脸 + 全身）；已忽略模型「${effectiveModel}」`;
          log.info('[造型图] 改用固定造型工作流', { requested: effectiveModel, use: lookWf });
        }
        effectiveModel = lookWf;
      } else if (!effectiveModel) {
        lookWarning = '未找到可用的「换装/一致性」工作流，造型图将按默认文生图模型生成，脸部可能与原角色有差异。';
      } else {
        lookWarning = `当前模型「${effectiveModel}」不能读取参考图 → 造型图的脸会和原角色有差异。`
          + '建议改用「换装/一致性」类工作流，或用「用角色主图」手动指定造型图。';
      }
    }
    // 定妆照（角色参考图）：锁脸工作流不可用时固定用 T01。
    // 前端选的角色图片模型常是三视图工作流（T04 等），会把构图带回全身/分格。
    if (wantHeadshot && !lookWf) {
      if (effectiveModel && effectiveModel !== CHARACTER_REFERENCE_WORKFLOW) {
        log.info('[定妆照] 改用固定参考图工作流', { requested: effectiveModel, use: CHARACTER_REFERENCE_WORKFLOW });
      }
      effectiveModel = CHARACTER_REFERENCE_WORKFLOW;
      lookWarning = '';
    }
  }

  // 最终工作流是否真能吃参考图（自动切换后要重新判定；不能再拿 lookWarning 当开关）
  const refsUsable = isComfy ? comfyWorkflowSupportsReference(db, effectiveModel) : true;

  // 工作流需要的参考图槽位数（如换装工作流要 2 张：人物 + 服装参考）
  let requiredRefs = 0;
  try {
    const wfRow = require('./comfyuiWorkflow').findWorkflowByName(db, effectiveModel);
    const b = wfRow && wfRow.bindings ? JSON.parse(wfRow.bindings) : {};
    requiredRefs = Array.isArray(b.reference_images) ? b.reference_images.length : 0;
  } catch (_) {}

  const wantsBareFace = /无妆|素颜|不化妆|裸妆|no makeup|bare face/i.test(costumeText);
  const identityForPrompt = wantsBareFace ? stripMakeupFromIdentity(identity) : identity;

  const gender = detectGenderFromDescription(String(ch.appearance || '') + ' ' + identityForPrompt);
  // 短标签比整句更有效（SDXL 系常忽略 "Male character only: ..." 这种句子）
  const genderTags = gender === 'MALE'
    ? 'adult male, man, masculine build, flat chest, no makeup, short hair'
    : gender === 'FEMALE'
      ? 'adult female, woman, feminine build, long hair'
      : '';
  const genderLine = gender === 'MALE'
    ? 'Male character only: masculine build and facial features.'
    : gender === 'FEMALE'
      ? 'Female character only: feminine build and facial features.'
      : '';

  // 造型图：单人全身参考照（中英双语构图 + 性别短标签；实测本地 t2i 工作流对构图指令遵循度有限，
  // 出不来全身时建议手动指定造型图，或改用支持参考图/换装的模型）
  const bodyHints = bodyStateHints(costumeText);
  const bodyChange = BODY_CHANGE_HINT.test(costumeText);

  const prompt = [
    genderTags,
    `造型（最高优先级）：${costumeText}`,
    bodyHints ? `Body state: ${bodyHints}.` : '',
    wantsBareFace ? 'Bare face: no makeup, no lipstick, natural pale lips, bare skin.' : '',
    identityForPrompt,
    // 造型没写衣服时，沿用角色原有服装（否则模型会自由换装）
    (!CLOTHING_HINT.test(costumeText) && extractClothingFromAppearance(ch.appearance))
      ? `服装（沿用角色设定，不要更换款式）：${extractClothingFromAppearance(ch.appearance)}`
      : '',
    // 鞋：角色设定里没写鞋时兜底，避免出赤脚（全身照常见翻车点）；定妆照不拍脚，不写
    (!wantHeadshot && !/鞋|靴|shoe|boot|heel/i.test(costumeText + ' ' + String(ch.appearance || '')))
      ? '鞋：与造型相配的深色皮鞋 / 高跟鞋，双脚完整入画，穿鞋而非赤脚（shoes on, no bare feet）。'
      : '',
    // 孕肚造型：正面直拍会看不出肚子，自动改用 3/4 侧前视角（造型里写了「正面」则让位）
    (!wantHeadshot && /孕|怀孕|pregnant|大肚子|腹部明显隆起/i.test(costumeText) && !/正面|正脸|front view/i.test(costumeText))
      ? '视角：3/4 侧前角度（slightly turned），使孕肚侧轮廓可见，保持全身入画。'
      : '',
    genderLine,
    wantHeadshot
      ? '脸部高清定妆照 / HEAD-AND-SHOULDERS STUDIO HEADSHOT: 单人胸像，正对镜头，头部居中，脸部占画面约 40~50%，双肩入画，双眼可见并对焦，中性表情，纯色无缝影棚背景，均匀柔光，正面直视镜头。'
      : '全身照 / FULL BODY SHOT, full length photograph: 从头顶到脚底完整入画，双脚可见、不裁脚，正面直立，双臂自然下垂，中性表情，纯色无缝背景，均匀柔光，摄影棚级全身参考照。',
    '体型与身体状态严格按「造型」描述呈现（如怀孕、受伤包扎、年龄变化等）。',
    styleLine,
  ].filter(Boolean).join('\n\n');

  // 尺寸：全身参考照用竖向 3:4（项目是竖屏时跟随项目画幅），比 16:9 更容易出全身而不是大头照
  // opts.aspect：显式指定画幅（角色「正面照」用 3:4，9:16 太窄、人在画面里太小）
  let aspect = opts.aspect && /^(9:16|3:4|2:3|1:1)$/.test(String(opts.aspect))
    ? String(opts.aspect)
    : (wantHeadshot ? '3:4' : '9:16');
  if (!opts.aspect) {
    try {
      const meta = drama.metadata ? (typeof drama.metadata === 'string' ? JSON.parse(drama.metadata) : drama.metadata) : null;
      const projectAspect = meta && meta.aspect_ratio ? String(meta.aspect_ratio) : '';
      if (projectAspect && /^(9:16|3:4|2:3)$/.test(projectAspect)) aspect = projectAspect;
    } catch (_) {}
  }
  const longSide = Number(resolution) > 0 ? Number(resolution) : 1536;
  const size = require('../utils/imageSizing').sizeFromLongSide(aspect, longSide) || '864x1536';

  const userNeg = buildRoleSheetNegativePrompt(
    imageClient.resolveAssetUserNegativeForApi(modelName, ch.negative_prompt)
  );
  // 构图负面词：全身照防大头照；定妆照反过来防全身/远景/小脸
  let framingNeg = wantHeadshot
    ? 'full body, wide shot, long shot, full-length figure, distant, small face, head cropped, dutch angle, tilted camera, multiple panels, grid, collage'
    : 'close-up, portrait crop, headshot, face only, upper body only, half body, cropped body, cropped head, cropped feet, zoomed in';
  // 防裸体：参考图若是裸图会传染，「服装」没写全时模型也会自行脱衣
  framingNeg += ', nude, naked, topless, bottomless, bare chest, exposed breasts, exposed nipples, exposed genitals, underwear, lingerie, swimsuit, see-through clothing, shirtless, undressed';
  // 「素颜/无妆」类造型：脸部参考图会带妆，负面词要显式压掉口红与浓妆
  if (wantsBareFace) {
    framingNeg += ', makeup, lipstick, red lips, heavy makeup, eyeshadow, blush';
  }
  // 体型变化类造型：防止参考图的瘦身形把结果拉回原样
  if (BODY_CHANGE_HINT.test(costumeText)) {
    framingNeg += ', slim body, flat belly, skinny, slim waist, flat stomach';
  }
  if (!wantHeadshot && !/鞋|靴|shoe|boot|heel/i.test(costumeText + ' ' + String(ch.appearance || ''))) {
    framingNeg += ', barefoot, bare feet, toes visible';
  }

  // 参考图集合：1) 裁出的正面全身格（锁全身构图+身份） 2) 原始角色主图（补充细节/服装参考）
  // 多槽位工作流（如换装要 2 张）必须给不同文件，否则去重后只剩 1 张会失败
  let charImage = String(ch.local_path || ch.image_url || '').trim();
  const originalMainImage = String(ch.local_path || ch.image_url || '').trim();
  const filesBaseUrl = cfg.storage && cfg.storage.base_url ? String(cfg.storage.base_url).replace(/\/$/,'') : '';
  const storageLocalPath = require('path').isAbsolute(cfg.storage?.local_path)
    ? cfg.storage.local_path
    : require('path').join(process.cwd(), cfg.storage?.local_path || './data/storage');
  if (charImage && wantHeadshot) {
    // 定妆照：参考图必须是「脸」，全身格会把构图拖回全身、脸被压小
    const face = await cropCharacterSheetFacePanel(db, log, storageLocalPath, charImage, 'a');
    if (face) {
      charImage = face;
      log.info('[定妆照] 已裁出脸特写作为参考图', { character_id: ch.id, ref: face });
    }
  } else if (charImage) {
    const panel = await cropCharacterSheetFrontPanel(db, log, storageLocalPath, charImage);
    if (panel) {
      charImage = panel;
      log.info('[造型图] 已从设定图裁出正面全身格作为参考图', { character_id: ch.id, ref: panel });
    }
  }

  // 组装参考图（去重后仍不足槽位 → 直接报错，别让下游报 "需要 N 张参考图"）
  const refList = [];
  const pushRef = (v) => {
    const t = String(v || '').trim();
    if (t && !refList.includes(t)) refList.push(t);
  };
  if (refsUsable) {
    if (bodyChange) {
      // 体型要变 → 只用「脸特写」当身份参考，避免全身参考图把体型拉回原样
      const faceA = await cropCharacterSheetFacePanel(db, log, storageLocalPath, originalMainImage, 'a');
      const faceB = await cropCharacterSheetFacePanel(db, log, storageLocalPath, originalMainImage, 'b');
      if (faceA) {
        log.info('[造型图] 体型变化造型：改用脸特写作参考图', { character_id: ch.id, faceA, faceB });
        pushRef(faceA);
        pushRef(faceB || faceA);
      } else {
        pushRef(charImage);
        pushRef(originalMainImage);
      }
    } else {
      pushRef(charImage);
      pushRef(originalMainImage);
    }
    // 输出画幅 ≈ 参考图画幅（见 utils/imagePad.js 注释）→ 先把参考图补边到目标画幅
    try {
      const [aw, ah] = String(aspect).split(':').map(Number);
      const padUtil = require('../utils/imagePad');
      for (let i = 0; i < refList.length; i += 1) {
        refList[i] = await padUtil.padImageToAspect(storageLocalPath, refList[i], aw > 0 ? aw : 3, ah > 0 ? ah : 4);
      }
    } catch (padErr) {
      log.warn('[造型图] 参考图补边失败（继续用原图）', { error: padErr.message });
    }

    // 槽位不够就补变体（同一张图的 1px 裁切副本），避免"只有 1 张主图"直接失败
    let guard = 0;
    while (requiredRefs > refList.length && refList.length > 0 && guard < 4) {
      guard += 1;
      const variant = await makeRefVariant(storageLocalPath, refList[0], 'v' + guard);
      if (!variant) break;
      pushRef(variant);
    }
    if (requiredRefs > refList.length) {
      return {
        ok: false,
        error: `工作流「${effectiveModel}」需要 ${requiredRefs} 张参考图，但该角色只有 1 张主图可用。`
          + '请先用「用角色主图」或上传补充参考图，或换用单图/文生图工作流。',
      };
    }
  }

  const imageGen = imageClient.createAndGenerateImage(db, log, {
    drama_id: ch.drama_id,
    character_id: ch.id,
    prompt,
    model: effectiveModel || undefined,
    size,
    quality: 'standard',
    provider: 'openai',
    user_negative_prompt: [userNeg, framingNeg].filter(Boolean).join(', '),
    reference_image_urls: refList.length ? refList : undefined,
    files_base_url: filesBaseUrl,
    storage_local_path: storageLocalPath,
    // 造型图不覆盖角色主图；「正面照」显式传 true，用来刷新主图
    persist_to_character: opts.persistToCharacter === true,
  });

  log.info(opts.tag === '正面照' ? '[角色正面照] 已提交生成（参考图锁脸）' : '[造型图] 已提交生成', {
    character_id: ch.id,
    look_id: look ? look.id : null,
    image_gen_id: imageGen?.id,
    size,
    required_refs: requiredRefs,
    refs: charImage && !lookWarning ? Math.max(1, requiredRefs) : 0,
  });
  return { ok: true, image_generation: imageGen, prompt, warning: lookWarning || undefined };
}

/**
 * 角色「单张高清正面照」：竖幅、一张、全身正面、纯色无缝背景，直接作为角色主图/参考图。
 * 走「换装/一致性」工作流（D19）用现有主图锁脸，而不是纯文生图（纯 t2i 会换成另一张脸）。
 * 不再生成四格设定图 + 裁切。
 */
/**
 * 角色还没有任何图片时的首图生成（纯文生图）。
 *
 * 之前这里直接报错「请先上传一张或用 AI 生成」→ 但「AI 生成」走的也是这个接口，
 * 于是新角色永远生不出第一张图（我先前的逻辑缺陷）。
 *
 * 首图没有参考图可锁脸，只能靠文字描述 + 纯文生图工作流；
 * 之后再用这张图当参考做「正面照 / 造型图」，才进入锁脸链路。
 */
function pickTextToImageWorkflow(db, requestedModel) {
  const wfStore = require('./comfyuiWorkflow');
  const refSlots = (name) => {
    const row = wfStore.findWorkflowByName(db, name);
    if (!row) return null;
    let bindings = {};
    try {
      bindings = row.bindings ? JSON.parse(row.bindings) : {};
    } catch (_) {}
    return Array.isArray(bindings.reference_images) ? bindings.reference_images.length : 0;
  };
  // 用户选的模型若本身就是纯文生图（不需要参考图），直接用
  if (requestedModel) {
    const slots = refSlots(requestedModel);
    if (slots === 0) return requestedModel;
  }
  // 否则挑一个已注册的纯文生图工作流（优先中文友好）
  for (const cand of ['T01-Krea2文生图超强写实质感', 'juggernaut-xl-t2i']) {
    if (refSlots(cand) === 0) return cand;
  }
  return null;
}

/**
 * 「图生提示词」里可用于定妆照的描述：必须是新的单段描述；
 * 旧版三视图分区描述（含【】标题）会诱导图模分格，直接忽略退回外貌锚点。
 */
function pickReferenceDescription(polishedPrompt) {
  const t = String(polishedPrompt || '').trim();
  if (!t || t.includes('【')) return '';
  return t;
}

/**
 * 角色参考图固定用 T01（写实纯文生图）：换工作流 = 换画风 + 换脸，全片一致性直接崩。
 * 实例上没有 T01 时才退回通用纯文生图选择。
 */
function resolveCharacterReferenceWorkflow(db, requestedModel) {
  const wfStore = require('./comfyuiWorkflow');
  return wfStore.findWorkflowByName(db, CHARACTER_REFERENCE_WORKFLOW)
    ? CHARACTER_REFERENCE_WORKFLOW
    : pickTextToImageWorkflow(db, requestedModel);
}

/**
 * 从中文外貌描述里抓年龄（「约四五岁」「三十岁上下」「初生婴儿」）
 * 用途：无参考图时只能靠文字描述，年龄写错会把五岁男童画成成年人。
 */
function extractAgeInfo(appearance) {
  const t = String(appearance || '');
  const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const CNCH = '[一二两三四五六七八九]';
  const TEN = '十';
  const cnNum = (str) => {
    if (/^[0-9]+$/.test(str)) return Number(str);
    if (str === TEN) return 10;
    let m = str.match(new RegExp('^' + TEN + '(' + CNCH + ')?$'));
    if (m) return 10 + (m[1] ? CN[m[1]] : 0);
    m = str.match(new RegExp('^(' + CNCH + ')' + TEN + '(' + CNCH + ')?$'));
    if (m) return CN[m[1]] * 10 + (m[2] ? CN[m[2]] : 0);
    m = str.match(new RegExp('^(' + CNCH + ')$'));
    if (m) return CN[m[1]];
    // 「四五岁」这类区间写法：取平均
    m = str.match(new RegExp('^(' + CNCH + ')(' + CNCH + ')$'));
    if (m) return Math.round((CN[m[1]] + CN[m[2]]) / 2);
    return null;
  };
  let age = null;
  const m = t.match(new RegExp('([0-9]{1,3}|' + TEN + CNCH + '?|' + CNCH + '十?' + CNCH + '?)' + '\\s*岁'));
  if (m) {
    let val = cnNum(m[1]);
    // 「十四五岁」这种写法会先匹配到「四五」，前一字是「十」时补回 10
    const before = t[m.index - 1] === TEN;
    if (val != null && before && /^[一二两三四五六七八九]{1,2}$/.test(m[1])) {
      val = 10 + CN[m[1][0]];
    }
    age = val;
  }
  if (age == null && /初生|新生儿|婴儿|襁褓/.test(t)) age = 0;
  if (age == null) return null;
  const stage = age <= 1 ? 'infant' : age <= 3 ? 'toddler' : age <= 12 ? 'child' : age <= 17 ? 'teen' : age >= 60 ? 'elderly' : 'adult';
  return { age, stage };
}

/**
 * 首图 / 正面照的服装兜底。
 * 曾经因为服装提取失败（「穿厚实棉袄」这种写法）→ 提示词里一个字都没提衣服 → 直接出裸体图。
 * 原则：宁可写「穿日常便装」，也绝不能不给衣服。
 */
function resolveCharacterClothing(appearance, polishedPrompt) {
  const direct = extractClothingFromAppearance(appearance);
  if (direct) return { text: direct, source: 'appearance' };
  // 退回【基础设定】里的「服装：」行
  const fromPolished = String(polishedPrompt || '').match(/服装[:：]\s*([^\n【]+)/);
  if (fromPolished && fromPolished[1].trim() && !/^(沿用|同|见|无|不明)/.test(fromPolished[1].trim())) {
    return { text: fromPolished[1].trim(), source: 'polished_prompt' };
  }
  const t = String(appearance || '');
  if (/襁褓|婴儿|新生儿|初生/.test(t)) {
    return { text: '被柔软的棉布襁褓完整包裹，只露出头部', source: 'infant_fallback' };
  }
  return { text: '穿着完整得体的日常便装（上衣、长裤、鞋），衣着整齐不暴露', source: 'generic_fallback' };
}

async function generateCharacterFirstImageFromText(db, log, cfg, ch, modelName, style, resolution) {
  const imageClient = require('./imageClient');
  const drama = db.prepare('SELECT style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(ch.drama_id);
  if (!drama) return { ok: false, error: 'unauthorized' };
  let mergedCfg = mergeCfgStyleWithDrama(cfg, drama);
  mergedCfg = applyStyleOverrideToCfg(mergedCfg, style);

  let anchors = null;
  try {
    anchors = ch.identity_anchors ? JSON.parse(ch.identity_anchors) : null;
  } catch (_) {}
  const anchorText = require('./framePromptService').buildCharacterAnchorText(ch.name, anchors, ch.appearance);
  const identity = pickReferenceDescription(ch.polished_prompt) || anchorText;
  const clothingInfo = resolveCharacterClothing(ch.appearance, ch.polished_prompt);
  const ageInfo = extractAgeInfo(ch.appearance);
  const gender = detectGenderFromDescription(String(ch.appearance || '') + ' ' + identity);
  const ageEn = ageInfo
    ? ({ infant: 'a baby', toddler: 'a small child', child: 'a child', teen: 'a teenager', adult: 'an adult', elderly: 'an elderly person' })[ageInfo.stage]
    : '';
  const genderEn = gender === 'MALE' ? 'male' : gender === 'FEMALE' ? 'female' : '';
  const personEn = [ageEn, genderEn].filter(Boolean).join(' ');
  const bodyTags = [
    personEn ? `one single ${personEn}, correct age proportions` : '',
    gender === 'MALE' ? 'masculine build, flat chest, no makeup' : '',
    gender === 'FEMALE' ? 'feminine build' : '',
    ageInfo && ['infant', 'toddler', 'child'].includes(ageInfo.stage)
      ? 'child body proportions, chaste, non-sexualized, fully clothed, family friendly'
      : '',
  ].filter(Boolean).join(', ');
  const styleEn = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();

  // Flux/Qwen 系（Krea2）对中文服装短语基本无视 → 必须给英文，且放最前面
  const clothingEn = require('../utils/clothingEn').clothingToEnglish(clothingInfo.text);
  // 婴儿不能要求「站立全身 + 穿鞋」，否则模型会画成十岁小孩
  const isInfant = !!(ageInfo && ageInfo.stage === 'infant');
  const promptLines = isInfant
    ? [
      `a newborn baby wrapped snugly in ${clothingEn.en}, only the head and tiny hands visible, lying on a plain seamless light-gray surface`,
      'close-up of the baby face and upper chest, sharp focus on the face, photorealistic, soft even lighting, natural skin texture, high resolution',
      'family friendly, chaste, non-sexualized, fully covered by the swaddling blanket',
      identity,
      styleEn ? `Art style: ${styleEn}.` : '',
      'No text, no watermark, no grid, no multiple panels, no other people.',
    ]
    : [
      `head-and-shoulders studio portrait (character reference headshot) of one single person, facing the camera head-on, head centered, face filling about 40-50% of the frame, shoulders squared to camera, neutral expression, both eyes open and clearly in focus, looking straight into the lens`,
      'frontal view: the head faces the camera directly, both eyes clearly visible, no side profile, no head turned away, face evenly lit and clearly readable at a glance, sharp focus on the eyes',
      `the person is fully dressed in ${clothingEn.en}; only the collar, shoulders and upper chest of the outfit are in frame, modest clothing`,
      `FULLY CLOTHED: the person wears ${clothingInfo.text}; the outfit covers shoulders and chest completely, modest outfit`,
      'plain seamless light-gray studio background, soft even lighting, photorealistic, sharp focus, natural skin texture, 85mm lens, high resolution',
      bodyTags,
      ageInfo && !isInfant ? `年龄：约${ageInfo.age}岁` : '',
      identity,
      styleEn ? `Art style: ${styleEn}.` : '',
      'No text, no watermark, no grid, no multiple panels, no other people.',
    ];
  const prompt = promptLines.filter(Boolean).join(String.fromCharCode(10, 10));

  const longSide = Number(resolution) > 0 ? Number(resolution) : 1536;
  const [aw, ah] = CHARACTER_REFERENCE_ASPECT.split(':').map(Number);
  const size = require('../utils/imageSizing').sizeFromLongSide(CHARACTER_REFERENCE_ASPECT, longSide)
    || (aw > ah ? '1536x1152' : '1152x1536');
  const negative = [
    imageClient.resolveAssetUserNegativeForApi(modelName, ch.negative_prompt),
    'side profile, three-quarter face, back view, head turned away, looking down, looking away, face in shadow, face covered, sunglasses covering eyes, squinting',
    'full body, wide shot, long shot, full-length figure, distant, small face, head cropped, tilted camera, dutch angle',
    'nude, naked, topless, bottomless, bare chest, exposed breasts, exposed nipples, exposed genitals, underwear, lingerie, swimsuit, see-through clothing, undressed, shirtless',
    '2x2 grid, four panels, multiple panels, collage, split screen, text, watermark',
  ].filter(Boolean).join(', ');

  const model = resolveCharacterReferenceWorkflow(db, modelName);
  if (!model) {
    return { ok: false, error: '没有可用的「纯文生图」工作流，无法生成角色首图。请先在「AI 配置」导入一个文生图工作流，或手动上传一张图片。' };
  }

  const imageGen = imageClient.createAndGenerateImage(db, log, {
    drama_id: ch.drama_id,
    character_id: ch.id,
    prompt,
    model,
    size,
    quality: 'standard',
    provider: 'openai',
    user_negative_prompt: negative,
    persist_to_character: true,
  });
  log.info('[角色首图] 无参考图 → 走纯文生图', { character_id: ch.id, model, size, image_gen_id: imageGen && imageGen.id });
  return {
    ok: true,
    image_generation: imageGen,
    prompt,
    warning: '该角色还没有图片，本次用纯文生图生成首张正面照（无参考图锁脸）；后续再生成会以这张为参考保持一致。',
  };
}

async function generateCharacterFrontImage(db, log, cfg, characterId, modelName, style, resolution) {
  const ch = db
    .prepare('SELECT id, drama_id, name, appearance, polished_prompt, identity_anchors, negative_prompt, image_url, local_path FROM characters WHERE id = ? AND deleted_at IS NULL')
    .get(Number(characterId));
  if (!ch) return { ok: false, error: 'character not found' };
  const existing = String(ch.local_path || ch.image_url || '').trim();
  if (!existing) {
    // 首图：没有参考图可锁脸，先走纯文生图（否则新角色永远生不出第一张）
    return generateCharacterFirstImageFromText(db, log, cfg, ch, modelName, style, resolution);
  }
  const clothing = extractClothingFromAppearance(ch.appearance);
  const clothingInfo = resolveCharacterClothing(ch.appearance, ch.polished_prompt);
  // D19 有参考图，但参考图本身可能是裸图 / 服装缺失 → 正向再压一次（Flux 系无 negative 节点）
  const clothingEnLine = require('../utils/clothingEn').clothingToEnglish(clothingInfo.text).en;
  const costumeText = [
    '保持角色原有五官、脸型、发型、体型完全不变，只换拍摄方式为单张全身正面照。',
    `The person is fully dressed in ${clothingEnLine}; the outfit covers shoulders, arms, torso and legs.`,
    clothing ? `服装：${clothing}` : `服装：${clothingInfo.text}（必须完整穿着，上身下身都有布料覆盖，不得裸露）`,
    '画幅：竖幅单张脸部高清定妆照（胸像），头部居中、双肩入画，脸部占画面约 40~50%。',
    '脸部正对镜头：五官清晰可辨、双眼可见并对焦，不侧头、不低头、不回头，脸部受光均匀无阴影。',
    '背景：纯色无缝影棚背景（浅灰或纯白），柔和均匀光，单人居中，高清细节。',
  ].join('\n');
  return generateCharacterLookImage(db, log, cfg, characterId, null, modelName, style, resolution, {
    costumeText,
    persistToCharacter: true,
    tag: '正面照',
    aspect: CHARACTER_REFERENCE_ASPECT,
    framing: 'headshot',
  });
}

async function generateCharacterFourViewImage(db, log, cfg, characterId, modelName, style, resolution) {
  const charRow = db.prepare(
    'SELECT id, drama_id, name, appearance, description, polished_prompt, negative_prompt FROM characters WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const dramaFull = db.prepare('SELECT id, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(charRow.drama_id);
  if (!dramaFull) return { ok: false, error: 'unauthorized' };

  let mergedCfg = mergeCfgStyleWithDrama(cfg, dramaFull);
  mergedCfg = applyStyleOverrideToCfg(mergedCfg, style);
  let imagePrompt;

  const storedPrompt = String(charRow.polished_prompt || '').trim();
  // 只有「为空」才自动生成/重建：非空一律用已保存的（可能是用户手改过的，即使是旧版式也不覆盖）
  if (storedPrompt) {
    imagePrompt = storedPrompt;
    log.info('[四视图] 使用已保存的 polished_prompt，跳过文字AI', { character_id: characterId });
  } else {
    // 没有预生成提示词，临时生成（与 generateCharacterPromptOnly 同逻辑）
    let appearanceText = '';
    if (charRow.appearance && String(charRow.appearance).trim()) {
      appearanceText = String(charRow.appearance).trim();
    } else if (charRow.description && String(charRow.description).trim()) {
      appearanceText = String(charRow.description).trim();
    } else {
      appearanceText = charRow.name || '';
    }

    const systemPrompt = promptI18n.getRolePolishPrompt(mergedCfg, rolePolishOptions(modelName));
    const userPrompt = `角色名称：${charRow.name}\n\n角色描述：\n${appearanceText}`;

    log.info('[四视图] polished_prompt 为空，开始生成四视图提示词', { character_id: characterId, name: charRow.name });

    let fourViewDescription;
    try {
      fourViewDescription = await aiClient.generateText(db, log, 'text', userPrompt, systemPrompt, {
        scene_key: 'role_image_polish',
        model: modelName || undefined,
        max_tokens: 4000,
      });
    } catch (err) {
      log.error('[四视图] Step1 文本AI失败，降级为直接使用外貌描述', { error: err.message });
      fourViewDescription = appearanceText;
    }

    imagePrompt = sanitizeFourViewDescription(fourViewDescription);

    // 顺带保存，供下次复用
    try {
      db.prepare('UPDATE characters SET polished_prompt = ?, updated_at = ? WHERE id = ?').run(
        imagePrompt, new Date().toISOString(), Number(characterId)
      );
    } catch (_) {}

    log.info('[四视图] Step1 完成，开始Step2生图', { character_id: characterId });
  }

  // 交给图片模型前再拼画风/版式/性别/质量词（polished_prompt 里只存分区内容）
  {
    const styleEnNow = (mergedCfg.style.default_style_en || mergedCfg.style.default_style || '').trim();
    const styleZhNow = (mergedCfg.style.default_style_zh || '').trim();
    imagePrompt = composeFourViewPrompt(imagePrompt, styleEnNow, styleZhNow);
  }

  // 负面词：资产自定义负面词 + 参考表默认负面词（网格/拼贴/文字/水印等）
  const userNeg = buildRoleSheetNegativePrompt(
    imageClient.resolveAssetUserNegativeForApi(modelName, charRow.negative_prompt)
  );
  // 角色四视图默认 1792x1024；前端给了分辨率档位时按项目画幅等比换算（短边=档位）
  let imageSize = '1792x1024';
  if (resolution) {
    let aspect = '16:9';
    try {
      const meta = dramaFull.metadata
        ? (typeof dramaFull.metadata === 'string' ? JSON.parse(dramaFull.metadata) : dramaFull.metadata)
        : null;
      if (meta && meta.aspect_ratio) aspect = meta.aspect_ratio;
    } catch (_) {}
    const sized = require('../utils/imageSizing').sizeFromLongSide(aspect, resolution);
    if (sized) imageSize = sized;
  }
  const imageGen = imageClient.createAndGenerateImage(db, log, {
    drama_id: charRow.drama_id,
    character_id: charRow.id,
    prompt: imagePrompt,
    model: modelName || undefined,
    size: imageSize,
    quality: 'standard',
    provider: 'openai',
    user_negative_prompt: userNeg || undefined,
  });

  log.info('[四视图] Step2 图片生成任务已提交', { character_id: characterId, image_gen_id: imageGen?.id });

  return { ok: true, image_generation: imageGen };
}

/**
 * 从角色现有图片中反向提取外貌描述，更新 appearance 字段。
 */
async function extractAppearanceFromImage(db, log, cfg, characterId) {
  const { generateTextWithVision, resolveEntityImageSource, EXTRACT_PROMPTS } = require('./aiClient');

  const charRow = db.prepare(
    'SELECT id, name, image_url, local_path, extra_images, ref_image FROM characters WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };

  const imgSrc = resolveEntityImageSource(charRow, cfg);
  if (!imgSrc) return { ok: false, error: '该角色暂无参考图片，请先上传图片' };

  const { system: systemPrompt, user: userFn } = EXTRACT_PROMPTS.character;
  const userPrompt = userFn(charRow.name);

  const { isRefusalResponse } = require('./aiClient');
  let appearance;
  try {
    appearance = await generateTextWithVision(db, log, 'text', userPrompt, systemPrompt, imgSrc, { max_tokens: 2000 });
  } catch (err) {
    log.error('[extractAppearanceFromImage] AI 调用失败', { characterId, error: err.message });
    const errMsg = /image|vision|visual|multimodal/i.test(err.message)
      ? `AI 模型不支持图片识别，请在「AI 配置」中使用支持视觉的模型（如 GPT-4o、Gemini 1.5 等）【原始错误：${err.message.slice(0, 120)}】`
      : `AI 分析失败：${err.message}`;
    return { ok: false, error: errMsg };
  }

  if (isRefusalResponse(appearance)) {
    log.warn('[extractAppearanceFromImage] 模型拒绝描述真人', { characterId, result: appearance });
    return { ok: false, error: '模型因安全策略拒绝描述图中人物面部特征。建议：①使用 Gemini 模型（限制较少）；②手动填写外貌描述；③上传卡通/插画风格的参考图。' };
  }

  db.prepare('UPDATE characters SET appearance = ?, updated_at = ? WHERE id = ?')
    .run(appearance, new Date().toISOString(), Number(characterId));

  log.info('[extractAppearanceFromImage] 外貌提取成功', { characterId, appearance_len: appearance.length });
  return { ok: true, appearance };
}

/**
 * 组成素材库可拉取的 http(s) 图片 URL：优先角色主图已为直链；否则用 storage.base_url + local_path 拼出（与图床/即梦回传直链二选一逻辑一致）
 */
function buildCharacterPublicImageUrlForHub(charRow, cfg) {
  const img = (charRow.image_url || '').toString().trim();
  const lp = (charRow.local_path || '').toString().trim();
  const baseRaw = (cfg?.storage?.base_url || '').toString().trim();
  const publicBase = baseRaw.replace(/\/$/, '');

  if (/^https?:\/\//i.test(img)) {
    return { ok: true, url: img };
  }
  if (!publicBase) {
    return {
      ok: false,
      error:
        '角色主图非 http(s) 直链且未配置 storage.base_url，无法组成素材库可拉取的图片 URL（请将主图设为图床/即梦返回地址，或配置本服务静态资源公网 base_url）',
    };
  }
  if (lp) {
    const pathPart = lp.replace(/^\/+/, '');
    return { ok: true, url: `${publicBase}/${pathPart}` };
  }
  if (img.startsWith('/')) {
    if (publicBase.endsWith('/static') && img.startsWith('/static/')) {
      return { ok: true, url: publicBase + img.slice('/static'.length) };
    }
    const m = publicBase.match(/^(https?:\/\/[^/]+)/i);
    if (m) return { ok: true, url: m[1] + img };
  }
  const fallback = resolveImageUrl(charRow.image_url, charRow.local_path);
  if (/^https?:\/\//i.test(fallback)) return { ok: true, url: fallback };
  return { ok: false, error: '角色缺少素材库可用的图片（需 http(s) 图链或 local_path + 公网 base_url）' };
}

function storageRootPath(cfg) {
  const raw = (cfg?.storage?.local_path || './data/storage').toString();
  return path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw);
}

/** 云端素材库无法拉取：非 http(s)、data:、localhost、常见内网等 */
function isNonPublicMaterialHubUrl(url) {
  const s = String(url || '').trim();
  if (!s) return true;
  if (s.startsWith('data:')) return true;
  if (!/^https?:\/\//i.test(s)) return true;
  try {
    const { hostname } = new URL(s);
    const h = String(hostname || '').toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '[::1]' || h === '::1') return true;
    if (/^192\.168\./.test(h)) return true;
    if (/^10\./.test(h)) return true;
    const m = /^172\.(\d+)\./.exec(h);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 16 && n <= 31) return true;
    }
  } catch (_) {
    return true;
  }
  return false;
}

/** 与 image_proxy_cache 约定一致：有 local_path 用相对路径作 key；否则用 URL 哈希避免冲突 */
function materialHubProxyCacheKey(charRow, imageUrl) {
  const lp = (charRow.local_path || '').toString().trim().replace(/^\/+/, '');
  if (lp) return lp;
  return `sd2char:url:${crypto.createHash('sha256').update(String(imageUrl)).digest('hex').slice(0, 48)}`;
}

function isHubDownloadMediaError(msg) {
  return /DownloadFailed|download media|accessible|拉取|下载|tos: request error|fetch-object/i.test(String(msg || ''));
}

function isHubAuthTokenError(msg) {
  return /无效的\s*token|invalid\s*token|unauthorized|401/i.test(String(msg || ''));
}

function formatSd2HubError(errMsg, hubCtx) {
  let out = String(errMsg || '素材库创建素材失败');
  if (!isHubAuthTokenError(out)) return out;
  const diag = hubCtx?.hubAuthDiag || {};
  const parts = [
    `即梦2素材库拒绝了当前 Token（${out}）。`,
    '请在「AI 配置」→「即梦2角色认证」中重新粘贴与 curl 测试完全相同的密钥并点击保存（勿带 Bearer 前缀、勿多空格）。',
    '保存前可用「列出素材」验证；若列出成功而 SD2 仍失败，说明未保存或存在多条配置未设为默认。',
  ];
  if (diag.db_config_id != null) parts.push(`当前读取的配置：id=${diag.db_config_id}${diag.db_config_name ? `「${diag.db_config_name}」` : ''}。`);
  const fp = diag.token_fingerprint || hubCtx?.tokenFingerprint;
  if (fp) parts.push(`Token 指纹：${fp}（请与 curl 测试通过时 Bearer 密钥的首尾字符对照是否一致）。`);
  return parts.join('');
}

/**
 * localhost / 内网 / 相对 URL 等：先查 image_proxy_cache，未命中则读本地文件上传图床，供即梦素材库拉取。
 * @param {{ forceLocalProxy?: boolean }} [opts] - 为 true 时跳过直链，强制用 local_path 上传图床（网关拉取火山/TOS 等失败时重试）
 */
async function ensurePublicRegisterImageUrlForMaterialHub(db, log, cfg, charRow, imageUrl, opts = {}) {
  const forceLocalProxy = !!opts.forceLocalProxy;
  if (!forceLocalProxy && !isNonPublicMaterialHubUrl(imageUrl)) {
    return { ok: true, url: imageUrl, via: 'direct' };
  }
  const cacheKey = materialHubProxyCacheKey(charRow, imageUrl);
  const cached = await imageClient.getProxyCacheValidated(db, cacheKey, log, `sd2_char_${charRow.id}`);
  if (cached) {
    log.info('[SD2认证] 使用图床缓存 URL', { character_id: charRow.id, cache_key: cacheKey });
    return { ok: true, url: cached, via: 'cache' };
  }
  const storagePath = storageRootPath(cfg);
  const localRef = (charRow.local_path || '').toString().trim() || imageUrl;
  const proxyUrl = await uploadService.uploadLocalImageToProxy(storagePath, localRef, log, `sd2_char_${charRow.id}`);
  if (!proxyUrl) {
    return {
      ok: false,
      error:
        '角色图为本机或内网地址，已尝试上传到中转图床失败（请确认 storage.local_path 下文件存在，且 image_proxy 配置可用）',
    };
  }
  imageClient.setProxyCache(db, cacheKey, proxyUrl);
  log.info('[SD2认证] 已上传图床供素材库拉取', { character_id: charRow.id, cache_key: cacheKey });
  return { ok: true, url: proxyUrl, via: 'upload' };
}

function readSeedance2AssetJson(text) {
  if (!text) return null;
  try {
    return typeof text === 'string' ? JSON.parse(text) : text;
  } catch (_) {
    return null;
  }
}

function resolveSd2RegisterProvider(cfg, db, log) {
  const hubCtx = jimengMaterialHubService.buildHubContext(cfg, db, log);
  if (hubCtx.token) return { provider: 'hub', hubCtx };
  const arkCtx = modelArkAssetConfigService.buildModelArkContext(db, log);
  if (arkCtx.ready) return { provider: 'model_ark', arkCtx };
  return { provider: null, hubCtx, arkCtx };
}

function sd2ConfigMissingError(hubCtx, arkCtx) {
  const parts = [
    '未配置 SD2 认证，请在「AI 配置」中任选其一：',
    '① 添加「即梦2角色认证」（网关 URL + Token）；',
    '② 或在「SD2 资产管理」点击「保存到 AI 配置」，填写 AK/SK 与默认资产组 Id。',
  ];
  if (arkCtx?.diag?.missing) {
    parts.push(`（ModelArk 配置不完整：缺少 ${arkCtx.diag.missing}）`);
  }
  if (!hubCtx?.token && arkCtx?.diag?.db_model_ark_row_found === false) {
    parts.push('（当前未找到已保存的 ModelArk 资产库配置）');
  }
  return parts.join('');
}

async function prepareCharacterRegisterImage(db, log, cfg, characterId) {
  const charRow = db.prepare('SELECT * FROM characters WHERE id = ? AND deleted_at IS NULL').get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  if (!charRow.image_url && !charRow.local_path) {
    return { ok: false, error: '角色还没有形象图片' };
  }
  const urlOut = buildCharacterPublicImageUrlForHub(charRow, cfg);
  if (!urlOut.ok) return urlOut;
  const imageUrl = urlOut.url;
  if (String(imageUrl).startsWith('data:')) {
    return { ok: false, error: '不支持 base64 图片注册，请先使用上传或外网图链' };
  }
  const pub = await ensurePublicRegisterImageUrlForMaterialHub(db, log, cfg, charRow, imageUrl);
  if (!pub.ok) return pub;
  return {
    ok: true,
    charRow,
    imageUrl,
    registerImageUrl: pub.url,
    pub,
    assetName: String(charRow.name || 'role').replace(/\s+/g, '').slice(0, 12) || 'role',
  };
}

function buildSeedance2BasePayload(charRow, assetId, created, registerImageUrl, sd2Provider) {
  const now = new Date().toISOString();
  const certifiedLp = seedance2AssetGuards.normalizeStorageRelPath(charRow.local_path || '') || null;
  const certifiedImg = (charRow.image_url || '').toString().trim() || null;
  return {
    hub_asset_id: assetId,
    asset_url: created.asset_url || modelArkAssetConfigService.assetUrlForVideo(created) || null,
    status: created.status || 'processing',
    source_image_url: registerImageUrl,
    certified_local_path: certifiedLp,
    certified_image_url: certifiedImg,
    sd2_provider: sd2Provider,
    character_display: {
      name: charRow.name || '',
      appearance: (charRow.appearance || '').slice(0, 500) || null,
      description: (charRow.description || '').slice(0, 500) || null,
    },
    updated_at: now,
  };
}

async function registerCharacterViaJimengHub(db, log, cfg, characterId, hubCtx, prep) {
  const { charRow, imageUrl, registerImageUrl: initialUrl, pub, assetName } = prep;
  let registerImageUrl = initialUrl;
  const registerUrlLooksPrivate = isNonPublicMaterialHubUrl(imageUrl);
  log.info('[SD2认证][hub] 请求参数摘要', {
    character_id: Number(characterId),
    character_name: charRow.name,
    drama_id: charRow.drama_id,
    resolved_register_image_url: String(registerImageUrl).slice(0, 500),
    hub_gateway: hubCtx.baseUrl,
    hub_auth_diag: hubCtx.hubAuthDiag || null,
    asset_name: assetName,
    register_url_looks_private_host: registerUrlLooksPrivate,
  });

  let createRes = await jimengMaterialHubService.createImageAsset(hubCtx, { url: registerImageUrl, name: assetName }, log);
  if (!createRes.ok && isHubDownloadMediaError(createRes.error) && pub.via === 'direct' && charRow.local_path) {
    const proxyRetry = await ensurePublicRegisterImageUrlForMaterialHub(db, log, cfg, charRow, imageUrl, {
      forceLocalProxy: true,
    });
    if (proxyRetry.ok && proxyRetry.url && proxyRetry.url !== registerImageUrl) {
      registerImageUrl = proxyRetry.url;
      createRes = await jimengMaterialHubService.createImageAsset(hubCtx, { url: registerImageUrl, name: assetName }, log);
    }
  }
  if (!createRes.ok) {
    let errMsg = formatSd2HubError(createRes.error, hubCtx);
    if (isHubDownloadMediaError(createRes.error)) {
      errMsg +=
        ' 【说明】素材库会从云端访问你提交的「图片 URL」。火山引擎/即梦临时链常无法被网关拉取，本服务已尝试用本地图上传中转图床；若仍失败请检查 local_path 文件是否存在、图床是否可用，或换百度图床等公网直链。';
    }
    return { ok: false, error: errMsg };
  }
  const created = createRes.data;
  const assetId = created.id;
  if (!assetId) return { ok: false, error: '素材库返回缺少素材 id' };

  const basePayload = buildSeedance2BasePayload(charRow, assetId, created, registerImageUrl, 'hub');
  db.prepare('UPDATE characters SET seedance2_asset = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(basePayload),
    basePayload.updated_at,
    Number(characterId)
  );

  const poll = await jimengMaterialHubService.pollAssetUntilSettled(hubCtx, assetId, {
    maxMs: hubCtx.poll_max_ms != null ? Number(hubCtx.poll_max_ms) : 120000,
    intervalMs: hubCtx.poll_interval_ms != null ? Number(hubCtx.poll_interval_ms) : 2000,
    log,
  });
  if (!poll.ok) return { ok: false, error: poll.error };
  const settled = poll.asset || created;
  const nextPayload = {
    ...basePayload,
    asset_url: settled.asset_url ?? basePayload.asset_url,
    status: settled.status || basePayload.status,
    hub_url: settled.url || created.url || null,
    poll_timed_out: !!poll.timedOut,
    updated_at: new Date().toISOString(),
  };
  db.prepare('UPDATE characters SET seedance2_asset = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextPayload),
    nextPayload.updated_at,
    Number(characterId)
  );
  log.info('[SD2认证][hub] 素材已登记', { characterId, hub_asset_id: assetId, status: nextPayload.status });
  return { ok: true, seedance2_asset: nextPayload };
}

async function registerCharacterViaModelArk(db, log, cfg, characterId, arkCtx, prep) {
  const { charRow, imageUrl, registerImageUrl: initialUrl, pub, assetName } = prep;
  let registerImageUrl = initialUrl;
  log.info('[SD2认证][model_ark] 请求参数摘要', {
    character_id: Number(characterId),
    character_name: charRow.name,
    drama_id: charRow.drama_id,
    resolved_register_image_url: String(registerImageUrl).slice(0, 500),
    asset_group_id: arkCtx.assetGroupId,
    auth_mode: arkCtx.diag?.auth_mode,
    asset_name: assetName,
  });

  let createRes = await modelArkAssetConfigService.createImageAsset(
    arkCtx,
    { url: registerImageUrl, name: assetName },
    log
  );
  if (!createRes.ok && isHubDownloadMediaError(createRes.error) && pub.via === 'direct' && charRow.local_path) {
    const proxyRetry = await ensurePublicRegisterImageUrlForMaterialHub(db, log, cfg, charRow, imageUrl, {
      forceLocalProxy: true,
    });
    if (proxyRetry.ok && proxyRetry.url && proxyRetry.url !== registerImageUrl) {
      registerImageUrl = proxyRetry.url;
      createRes = await modelArkAssetConfigService.createImageAsset(
        arkCtx,
        { url: registerImageUrl, name: assetName },
        log
      );
    }
  }
  if (!createRes.ok) {
    return {
      ok: false,
      error: `ModelArk 创建资产失败：${String(createRes.error || '').slice(0, 1500)}`,
    };
  }
  const created = createRes.data;
  const assetId = created.id;
  if (!assetId) return { ok: false, error: 'ModelArk 返回缺少资产 Id' };

  const basePayload = buildSeedance2BasePayload(charRow, assetId, created, registerImageUrl, 'model_ark');
  db.prepare('UPDATE characters SET seedance2_asset = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(basePayload),
    basePayload.updated_at,
    Number(characterId)
  );

  const poll = await modelArkAssetConfigService.pollAssetUntilSettled(arkCtx, assetId, { log });
  if (!poll.ok) return { ok: false, error: poll.error };
  const settled = poll.asset || created;
  const nextPayload = {
    ...basePayload,
    asset_url: settled.asset_url ?? basePayload.asset_url,
    status: settled.status || basePayload.status,
    poll_timed_out: !!poll.timedOut,
    updated_at: new Date().toISOString(),
  };
  db.prepare('UPDATE characters SET seedance2_asset = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextPayload),
    nextPayload.updated_at,
    Number(characterId)
  );
  log.info('[SD2认证][model_ark] 素材已登记', { characterId, hub_asset_id: assetId, status: nextPayload.status });
  return { ok: true, seedance2_asset: nextPayload };
}

/**
 * 注册角色主图为 Seedance 2.0 可用 asset 引用。
 * 优先即梦2角色认证（hub）；否则使用已保存的 ModelArk 官方资产库配置。
 */
async function registerCharacterJimengMaterialAsset(db, log, cfg, characterId) {
  const route = resolveSd2RegisterProvider(cfg, db, log);
  if (!route.provider) {
    return { ok: false, error: sd2ConfigMissingError(route.hubCtx, route.arkCtx) };
  }
  const prep = await prepareCharacterRegisterImage(db, log, cfg, characterId);
  if (!prep.ok) return prep;
  if (route.provider === 'hub') {
    return registerCharacterViaJimengHub(db, log, cfg, characterId, route.hubCtx, prep);
  }
  return registerCharacterViaModelArk(db, log, cfg, characterId, route.arkCtx, prep);
}

async function refreshCharacterJimengMaterialAsset(db, log, cfg, characterId) {
  const charRow = db.prepare('SELECT id, seedance2_asset FROM characters WHERE id = ? AND deleted_at IS NULL').get(Number(characterId));
  if (!charRow) return { ok: false, error: 'character not found' };
  const prev = readSeedance2AssetJson(charRow.seedance2_asset);
  const assetId = prev?.hub_asset_id;
  if (!assetId) {
    return { ok: false, error: '暂未取得素材 id，请先完成 SD2 认证' };
  }

  const provider = String(prev?.sd2_provider || '').toLowerCase() === 'model_ark' ? 'model_ark' : 'hub';
  let settled;
  if (provider === 'model_ark') {
    const arkCtx = modelArkAssetConfigService.buildModelArkContext(db, log);
    if (!arkCtx.ready) {
      return { ok: false, error: '未找到有效的 ModelArk 资产库配置，无法刷新认证状态' };
    }
    const r = await modelArkAssetConfigService.getAsset(arkCtx, assetId, log);
    if (!r.ok) return { ok: false, error: r.error };
    settled = r.data;
  } else {
    const hubCtx = jimengMaterialHubService.buildHubContext(cfg, db, log);
    if (!hubCtx.token) {
      return { ok: false, error: '未配置即梦2角色认证：请在「AI 配置」中填写 Token' };
    }
    const r = await jimengMaterialHubService.getAsset(hubCtx, assetId, log);
    if (!r.ok) return { ok: false, error: r.error };
    settled = r.data;
  }

  const now = new Date().toISOString();
  const nextPayload = {
    ...(prev && typeof prev === 'object' ? prev : {}),
    hub_asset_id: assetId,
    asset_url: settled.asset_url ?? prev?.asset_url ?? modelArkAssetConfigService.assetUrlForVideo(settled) ?? null,
    status: settled.status || prev?.status || 'processing',
    hub_url: settled.url ?? prev?.hub_url ?? null,
    sd2_provider: provider,
    updated_at: now,
  };
  db.prepare('UPDATE characters SET seedance2_asset = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextPayload),
    now,
    Number(characterId)
  );
  return { ok: true, seedance2_asset: nextPayload };
}

/**
 * 把「四格设定图」裁成造型图：取正面全身那一格，写回 character_looks.image_url。
 * 前端在设定图生成完成后调用（因为生图是异步的）。
 */
async function cropLookFrontPanel(db, log, cfg, lookId, imageRef) {
  const look = require('./characterLookService').getById(db, lookId);
  if (!look) return { ok: false, error: '造型不存在' };
  const src = String(imageRef || look.image_url || '').trim();
  if (!src) return { ok: false, error: '造型还没有图片' };
  const storageLocalPath = require('path').isAbsolute(cfg.storage?.local_path)
    ? cfg.storage.local_path
    : require('path').join(process.cwd(), cfg.storage?.local_path || './data/storage');
  const panel = await cropCharacterSheetFrontPanel(db, log, storageLocalPath, src);
  if (!panel) return { ok: false, error: '这张图不是多格设定图，无法裁出正面全身格' };
  const updated = require('./characterLookService').update(db, lookId, { image_url: panel });
  if (!updated.ok) return updated;
  log.info('[造型图] 已裁出正面全身格并写回造型', { look_id: Number(lookId), cropped: panel });
  return { ok: true, look: updated.look, cropped: panel };
}

module.exports = {
  listLibraryItems,
  createLibraryItem,
  getLibraryItem,
  updateLibraryItem,
  deleteLibraryItem,
  applyLibraryItemToCharacter,
  uploadCharacterImage,
  addCharacterToLibrary,
  addCharacterToMaterialLibrary,
  updateCharacter,
  deleteCharacter,
  generateCharacterImage,
  batchGenerateCharacterImages,
  generateCharacterFourViewImage,
  generateCharacterFrontImage,
  resolveCharacterReferenceWorkflow,
  pickReferenceDescription,
  generateCharacterFirstImageFromText,
  pickTextToImageWorkflow,
  extractAgeInfo,
  resolveCharacterClothing,
  makeRefVariant,
  generateCharacterLookImage,
  cropLookFrontPanel,
  stripMakeupFromIdentity,
  extractClothingFromAppearance,
  generateCharacterPromptOnly,
  extractAppearanceFromImage,
  registerCharacterJimengMaterialAsset,
  refreshCharacterJimengMaterialAsset,
  // 供单测/调试：参考表提示词与负面词拼装
  buildFourViewImagePrompt,
  buildRoleSheetNegativePrompt,
  dedupeQualityFragments,
  sanitizeFourViewDescription,
  prefersEnglishDescription,
  composeFourViewPrompt,
  isFullAssembledPrompt,
  isLegacyFourViewPrompt,
  ROLE_SHEET_NEGATIVE_PROMPT,
};
