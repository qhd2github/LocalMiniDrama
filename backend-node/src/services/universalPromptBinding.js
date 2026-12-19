'use strict';

/**
 * 全能提示词 @图片N 绑定校验。
 *
 * 背景：IMAGE_SLOT_MAP（衔接首帧 → 场景 → 角色 → 道具）是按生成提示词那一刻的
 * 场景/角色/道具状态推导的；之后只要增删或调整了角色/场景/道具，@图片N 的编号
 * 就会整体漂移，而提示词正文还是旧的。这里做三件事：
 *   1. 保存生成/润色时的槽位快照，供之后判断绑定是否过期；
 *   2. 校验「环境参考 @图片N / 人物从 @图片N 起 / 上一镜末帧 @图片N」是否指向正确槽位；
 *   3. 校验「@图片N + 已知人名/道具名」的紧邻搭配，抓出角色互换、场景当人物等错误。
 */

const SNAPSHOT_VERSION = 1;

function slotsToSnapshot(slots) {
  return {
    v: SNAPSHOT_VERSION,
    saved_at: new Date().toISOString(),
    slots: (Array.isArray(slots) ? slots : []).map((s) => ({
      num: Number(s.num) || 0,
      tag: String(s.tag || ''),
      kind: String(s.kind || ''),
      name: String(s.summary || ''),
      key: String(s.refKey || s.kind || ''),
    })),
  };
}

function slotsSignature(slots) {
  return (Array.isArray(slots) ? slots : [])
    .map((s) => {
      const kind = String(s.kind || '');
      // 「上一镜画面」只是同一 bridge 槽位的语义升级：改摘要不算 @图片N 重排。
      // 忽略该槽位的名称，旧快照才能继续通过数量/顺序校验。
      const name = kind === '衔接首帧' ? '' : String(s.name || s.summary || '');
      return `${s.tag || `@图片${s.num || ''}`}|${kind}|${s.key || s.refKey || ''}|${name}`;
    })
    .join('\n');
}

function readUniversalSlotSnapshot(db, sbId) {
  try {
    const row = db.prepare('SELECT universal_slot_snapshot FROM storyboards WHERE id = ?').get(Number(sbId));
    if (!row || !row.universal_slot_snapshot) return null;
    const parsed = JSON.parse(row.universal_slot_snapshot);
    return parsed && Array.isArray(parsed.slots) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeUniversalSlotSnapshot(db, sbId, slots) {
  try {
    const snap = slotsToSnapshot(slots);
    db.prepare('UPDATE storyboards SET universal_slot_snapshot = ? WHERE id = ?').run(JSON.stringify(snap), Number(sbId));
    return snap;
  } catch (_) {
    return null;
  }
}

/** 当前参考槽位（顺序与 IMAGE_SLOT_MAP / 视频提交参考图顺序一致） */
function getCurrentSlots(db, sbId) {
  try {
    const { buildUniversalSegmentUserPromptBundle } = require('./universalSegmentPromptBundle');
    const built = buildUniversalSegmentUserPromptBundle(db, sbId, { force_without_reference_images: true }, {});
    if (!built || !built.ok || !Array.isArray(built.slots)) return null;
    return built.slots;
  } catch (_) {
    return null;
  }
}

/** 收集本剧所有人物/道具名字，便于发现文案里把 @图片N 写成别的实体 */
function collectEntityNames(db, sbId, slots) {
  const names = new Set();
  for (const s of Array.isArray(slots) ? slots : []) {
    const nm = String(s.summary || '').trim();
    if ((s.kind === '角色' || s.kind === '道具') && nm.length >= 2) names.add(nm);
  }
  let dramaId = null;
  try {
    const row = db
      .prepare('SELECT e.drama_id AS drama_id FROM storyboards s JOIN episodes e ON e.id = s.episode_id WHERE s.id = ?')
      .get(Number(sbId));
    dramaId = Number(row?.drama_id);
  } catch (_) {}
  if (Number.isFinite(dramaId) && dramaId > 0) {
    try {
      for (const r of db.prepare('SELECT name FROM characters WHERE drama_id = ? AND deleted_at IS NULL').all(dramaId)) {
        const nm = String(r.name || '').trim();
        if (nm.length >= 2) names.add(nm);
      }
    } catch (_) {}
    try {
      for (const r of db.prepare('SELECT name FROM props WHERE drama_id = ?').all(dramaId)) {
        const nm = String(r.name || '').trim();
        if (nm.length >= 2) names.add(nm);
      }
    } catch (_) {}
  }
  return [...names].sort((a, b) => b.length - a.length);
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 纯函数校验（便于单测）。
 * @param {Array<{num:number,tag:string,kind:string,summary:string,refKey?:string}>} slots
 * @param {string} text 全能提示词
 * @param {{slots:Array}|null} savedSnapshot 生成提示词时保存的槽位快照
 * @param {{knownNames?:string[]}} [opts]
 */
function validateUniversalPromptText(slots, text, savedSnapshot, opts = {}) {
  const errors = [];
  const warnings = [];
  const src = String(text || '');
  const slotList = Array.isArray(slots) ? slots : [];
  if (!slotList.length) return { ok: true, errors, warnings };
  const byNum = new Map(slotList.map((s) => [Number(s.num), s]));
  const tagOf = (s) => s.tag || `@图片${s.num}`;

  const refs = [...src.matchAll(/@\s*图\s*片\s*(\d+)/g)].map((m) => Number(m[1]));
  if (refs.length === 0) {
    errors.push(
      `文案没有引用任何 @图片N，但当前有 ${slotList.length} 张参考图槽位（${slotList.map((s) => `${tagOf(s)}=${s.summary}`).join('、')}）。` +
      '参考图绑定可能被复制/编辑时丢失；请用「复制提示词」的 @图片N 版本，或重新生成/润色后再提交。'
    );
  }
  {
    const used = new Set(refs);
    const unused = slotList.filter((s) => !used.has(Number(s.num)));
    if (unused.length) {
      warnings.push(`有 ${unused.length} 个参考图槽位未被文案引用：${unused.map((s) => tagOf(s)).join('、')}`);
    }
  }
  const maxNum = refs.length ? Math.max(...refs) : 0;
  if (maxNum > slotList.length) {
    errors.push(`文案引用了 @图片${maxNum}，但当前只有 ${slotList.length} 张参考图`);
  }

  // 槽位在提示词生成之后被改过/重排过 → 编号已不可信
  if (savedSnapshot && Array.isArray(savedSnapshot.slots) && savedSnapshot.slots.length) {
    if (slotsSignature(savedSnapshot.slots) !== slotsSignature(slotList)) {
      errors.push(
        '生成该提示词后参考槽位已变化（场景/角色/道具的增删或顺序变更），@图片N 已不能保证对应原对象；请重新生成或润色全能提示词后再生成视频'
      );
    }
  }

  const charSlots = slotList.filter((s) => s.kind === '角色');
  const envSlots = slotList.filter((s) => s.kind === '场景');
  const bridgeSlots = slotList.filter((s) => s.kind === '衔接首帧');

  let m = src.match(/人物[^\n。；;]*?从\s*@\s*图\s*片\s*(\d+)\s*起/);
  if (m) {
    const idx = Number(m[1]);
    const got = byNum.get(idx);
    if (!charSlots.length) {
      errors.push(`文案写「人物从 @图片${idx} 起」，但当前没有角色参考图槽位`);
    } else if (got?.kind !== '角色' || idx !== charSlots[0].num) {
      errors.push(
        `文案写「人物从 @图片${idx} 起」，但角色槽位是 ${tagOf(charSlots[0])}「${charSlots[0].summary}」`
          + (got && got.kind !== '角色' ? `，而 @图片${idx} 是${got.kind}「${got.summary}」` : '')
      );
    }
  }

  m = src.match(/环境[^\n。；;]*?参考\s*@\s*图\s*片\s*(\d+)/);
  if (m) {
    const idx = Number(m[1]);
    const got = byNum.get(idx);
    if (!envSlots.length) {
      errors.push(`文案写「环境参考 @图片${idx}」，但当前没有场景参考图槽位`);
    } else if (idx !== envSlots[0].num) {
      errors.push(
        `文案写「环境参考 @图片${idx}」，但场景槽位是 ${tagOf(envSlots[0])}「${envSlots[0].summary}」`
          + (got && got.kind !== '场景' ? `，而 @图片${idx} 是${got.kind}「${got.summary}」` : '')
      );
    }
  }

  m = src.match(/@\s*图\s*片\s*(\d+)\s*是上一镜[^\n。；;]{0,24}(?:画面|(?:最后|末)一?帧)/);
  if (m) {
    const idx = Number(m[1]);
    if (!bridgeSlots.length) {
      errors.push(`文案把 @图片${idx} 当成上一镜画面，但当前没有上一镜画面槽位（参考上一分镜画面未开启，或本镜是第一镜）`);
    } else if (idx !== bridgeSlots[0].num) {
      errors.push(`文案把 @图片${idx} 当成上一镜画面，但上一镜画面槽位是 ${tagOf(bridgeSlots[0])}`);
    }
  }

  // @图片N 后紧跟的已知人物/道具名必须与该槽位一致
  const nameSet = new Set((opts.knownNames || []).map((x) => String(x || '').trim()).filter((x) => x.length >= 2));
  for (const s of slotList) {
    const nm = String(s.summary || '').trim();
    if ((s.kind === '角色' || s.kind === '道具') && nm.length >= 2) nameSet.add(nm);
  }
  const names = [...nameSet].sort((a, b) => b.length - a.length);
  if (names.length) {
    const re = new RegExp('@\\s*图\\s*片\\s*(\\d+)\\s*(?:的)?\\s*(' + names.map(escapeRegExp).join('|') + ')', 'g');
    for (const mm of src.matchAll(re)) {
      const idx = Number(mm[1]);
      const nm = mm[2];
      const slot = byNum.get(idx);
      if (!slot) continue;
      const slotName = String(slot.summary || '').trim();
      if (slot.kind === '角色' || slot.kind === '道具') {
        if (slotName !== nm) {
          errors.push(`@图片${idx} 是${slot.kind}「${slotName}」，但文案在它后面写了「${nm}」`);
        }
      } else if (slot.kind === '场景') {
        errors.push(`@图片${idx} 是场景「${slotName}」，不能当「${nm}」使用`);
      }
    }
  }

  return { ok: errors.length === 0, errors: [...new Set(errors)], warnings };
}

/**
 * 读取当前 DB 槽位 + 快照后校验。找不到槽位时放行（避免因构建失败误拦）。
 * @returns {{ok:boolean, errors:string[], warnings:string[]}}
 */
function validateUniversalPromptBindings(db, sbId, text, opts = {}) {
  const slots = getCurrentSlots(db, sbId);
  if (!slots) return { ok: true, errors: [], warnings: ['无法解析当前参考图槽位，跳过绑定校验'] };
  const saved = readUniversalSlotSnapshot(db, sbId);
  const knownNames = collectEntityNames(db, sbId, slots);
  const result = validateUniversalPromptText(slots, text, saved, { knownNames });
  // 老分镜没有快照：首次通过校验时把当前槽位固化为快照，后续槽位改动即可被检测到
  if (result.ok && !saved && opts.persistSnapshot) {
    writeUniversalSlotSnapshot(db, sbId, slots);
  }
  return result;
}

module.exports = {
  SNAPSHOT_VERSION,
  slotsToSnapshot,
  slotsSignature,
  readUniversalSlotSnapshot,
  writeUniversalSlotSnapshot,
  getCurrentSlots,
  collectEntityNames,
  validateUniversalPromptText,
  validateUniversalPromptBindings,
};
