'use strict';

/**
 * 角色造型（character_looks）
 *
 * 背景：短剧里同一个人在不同集数换装。`identity_anchors` 已经刻意剥离服装（只锁脸/发型/肤色/辨识标记），
 * 服装交给「造型」这一层，所以这里存的是**每套造型的服装文本 + 造型参考图**。
 *
 * 选择规则（resolveForCharacterEpisode）：
 * 1. 本集造型（episode_id = 目标集），优先 is_default=1，其次最新；
 * 2. 否则全剧默认造型（episode_id IS NULL），同样优先 is_default；
 * 3. 都没有 → 返回 null，调用方回退角色主图 / appearance。
 *
 * 参考图优先级：造型图（本表 image_url / local_path）> 角色主图。
 * 提示词侧：costume_text 作为 `Look:` 行注入角色上下文（可写服装、妆造、体型/身体状态变化，如怀孕、受伤），
 * 不影响 identity_anchors 锁定的脸部身份特征。
 */

const COLUMNS = `id, character_id, episode_id, name, costume_text, image_url, is_default, created_at, updated_at`;

function nowIso() {
  return new Date().toISOString();
}

function normalizeEpisodeId(v) {
  if (v === null || v === undefined || v === '' || v === 'null' || v === 'undefined') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 造型图路径归一化：
 * - http(s) / 已带 /static 或 /api 前缀 → 原样
 * - 存储相对路径（projects/.../x.png）→ 补 /static/ 前缀
 * 原因：角色主图在 characters 里有 image_url(/static/…) 与 local_path(projects/…) 两份，
 * 造型只有一个字段，若原样存 local_path 形式，前端 <img> 与视频参考图都会 404。
 */
function normalizeImagePath(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/static/') || s.startsWith('/api/')) return s;
  return '/static/' + s.replace(/^\/+/, '');
}

function toItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    character_id: row.character_id,
    episode_id: row.episode_id == null ? null : Number(row.episode_id),
    name: row.name || '',
    costume_text: row.costume_text || '',
    image_url: normalizeImagePath(row.image_url) || '',
    is_default: Number(row.is_default) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function listByCharacter(db, characterId) {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM character_looks
        WHERE character_id = ? AND deleted_at IS NULL
        ORDER BY (episode_id IS NULL), episode_id, id`
    )
    .all(Number(characterId));
  return rows.map(toItem);
}

function getById(db, id) {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM character_looks WHERE id = ? AND deleted_at IS NULL`)
    .get(Number(id));
  return toItem(row);
}

function create(db, characterId, input = {}) {
  const cid = Number(characterId);
  if (!Number.isFinite(cid) || cid <= 0) return { ok: false, error: '角色 id 无效' };
  const now = nowIso();
  const episodeId = normalizeEpisodeId(input.episode_id);
  const isDefault = input.is_default ? 1 : 0;
  const info = db
    .prepare(
      `INSERT INTO character_looks
         (character_id, episode_id, name, costume_text, image_url, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      cid,
      episodeId,
      String(input.name || '').trim(),
      String(input.costume_text || '').trim(),
      normalizeImagePath(input.image_url),
      isDefault,
      now,
      now
    );
  const id = Number(info.lastInsertRowid);
  if (isDefault) clearOtherDefaults(db, cid, episodeId, id);
  return { ok: true, look: getById(db, id) };
}

function update(db, id, input = {}) {
  const look = getById(db, id);
  if (!look) return { ok: false, error: '造型不存在' };
  const sets = [];
  const params = [];
  if (input.name !== undefined) {
    sets.push('name = ?');
    params.push(String(input.name || '').trim());
  }
  if (input.costume_text !== undefined) {
    sets.push('costume_text = ?');
    params.push(String(input.costume_text || '').trim());
  }
  if (input.image_url !== undefined) {
    sets.push('image_url = ?');
    params.push(normalizeImagePath(input.image_url));
  }
  if (input.episode_id !== undefined) {
    sets.push('episode_id = ?');
    params.push(normalizeEpisodeId(input.episode_id));
  }
  if (input.is_default !== undefined) {
    sets.push('is_default = ?');
    params.push(input.is_default ? 1 : 0);
  }
  if (!sets.length) return { ok: true, look };
  sets.push('updated_at = ?');
  params.push(nowIso(), Number(id));
  db.prepare(`UPDATE character_looks SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  const next = getById(db, id);
  if (next && next.is_default) clearOtherDefaults(db, next.character_id, next.episode_id, next.id);
  return { ok: true, look: next };
}

function remove(db, id) {
  const look = getById(db, id);
  if (!look) return { ok: false, error: '造型不存在' };
  db.prepare('UPDATE character_looks SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), Number(id));
  return { ok: true };
}

/** 同一个 (character, episode) 只保留一个默认造型 */
function clearOtherDefaults(db, characterId, episodeId, keepId) {
  db.prepare(
    `UPDATE character_looks SET is_default = 0, updated_at = ?
      WHERE character_id = ? AND deleted_at IS NULL AND id <> ?
        AND (episode_id IS ? )`
  ).run(nowIso(), Number(characterId), Number(keepId), episodeId == null ? null : Number(episodeId));
}

/**
 * 旧数据兼容：characters.stages 里若存了 JSON 数组，且该角色还没有造型记录 → 迁移成造型。
 * 兼容两种历史格式：[{episode_range:[1,5], appearance:'...'}] / [{name, description}]
 */
function ensureLooksFromStages(db, characterRow) {
  if (!characterRow || !characterRow.id || !characterRow.stages) return 0;
  const exists = db
    .prepare('SELECT COUNT(*) c FROM character_looks WHERE character_id = ? AND deleted_at IS NULL')
    .get(Number(characterRow.id)).c;
  if (exists > 0) return 0;
  let parsed;
  try {
    parsed = typeof characterRow.stages === 'string' ? JSON.parse(characterRow.stages) : characterRow.stages;
  } catch (_) {
    return 0;
  }
  if (!Array.isArray(parsed) || !parsed.length) return 0;
  let created = 0;
  parsed.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const costume = String(item.appearance || item.costume_text || item.description || '').trim();
    if (!costume) return;
    const range = Array.isArray(item.episode_range) ? item.episode_range : null;
    const name = String(item.name || (range ? `第${range[0]}-${range[1]}集造型` : `造型 ${index + 1}`)).trim();
    const res = create(db, characterRow.id, {
      name,
      costume_text: costume,
      is_default: index === 0,
      episode_id: null,
    });
    if (res.ok) created += 1;
  });
  return created;
}

/** 解析某角色在某集的造型（见文件头部的选择规则） */
function resolveForCharacterEpisode(db, characterId, episodeId) {
  const cid = Number(characterId);
  if (!Number.isFinite(cid) || cid <= 0) return null;
  const epId = normalizeEpisodeId(episodeId);
  if (epId != null) {
    const row = db
      .prepare(
        `SELECT ${COLUMNS} FROM character_looks
          WHERE character_id = ? AND episode_id = ? AND deleted_at IS NULL
          ORDER BY is_default DESC, id DESC LIMIT 1`
      )
      .get(cid, epId);
    if (row) return toItem(row);
  }
  const fallback = db
    .prepare(
      `SELECT ${COLUMNS} FROM character_looks
        WHERE character_id = ? AND episode_id IS NULL AND deleted_at IS NULL
        ORDER BY is_default DESC, id DESC LIMIT 1`
    )
    .get(cid);
  return toItem(fallback);
}

/**
 * 某角色在某集应该用哪张参考图（造型图优先，回退角色主图）。
 * @returns {{image:string|null, source:'look'|'character'|null, look:object|null, costume_text:string}}
 */
function resolveImageForCharacterEpisode(db, characterId, episodeId) {
  const look = resolveForCharacterEpisode(db, characterId, episodeId);
  const lookImage = look && look.image_url ? String(look.image_url).trim() : '';
  if (lookImage) {
    return { image: lookImage, source: 'look', look, costume_text: look.costume_text || '' };
  }
  const ch = db
    .prepare('SELECT image_url, local_path FROM characters WHERE id = ? AND deleted_at IS NULL')
    .get(Number(characterId));
  const charImage = ch ? String(ch.local_path || ch.image_url || '').trim() : '';
  return {
    image: charImage || null,
    source: charImage ? 'character' : null,
    look,
    costume_text: (look && look.costume_text) || '',
  };
}

/** 批量：某集下多个角色的造型（供前端一次性拿全，避免 N 次请求） */
function resolveManyForEpisode(db, characterIds, episodeId) {
  const out = {};
  for (const id of Array.isArray(characterIds) ? characterIds : []) {
    const look = resolveForCharacterEpisode(db, id, episodeId);
    if (look) out[Number(id)] = look;
  }
  return out;
}

/** 分镜所属剧集（供 imageService / framePromptService 解析造型） */
function episodeIdOfStoryboard(db, storyboardId) {
  const row = db
    .prepare('SELECT episode_id FROM storyboards WHERE id = ? AND deleted_at IS NULL')
    .get(Number(storyboardId));
  return row && row.episode_id != null ? Number(row.episode_id) : null;
}

module.exports = {
  normalizeImagePath,
  listByCharacter,
  getById,
  create,
  update,
  remove,
  ensureLooksFromStages,
  resolveForCharacterEpisode,
  resolveImageForCharacterEpisode,
  resolveManyForEpisode,
  episodeIdOfStoryboard,
};
