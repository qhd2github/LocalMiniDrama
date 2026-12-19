/**
 * 全能片段（Omni / Seedance 多图参考）用户消息构建：供「生成」与「润色」共用。
 * @param {import('better-sqlite3').Database} db
 * @param {number} sbId
 * @param {object} reqBody 可选 duration、force_without_reference_images（为 true 时不校验场景/角色/道具是否已上图，仍构建提示词）
 * @param {{ universalSegmentOverride?: string | undefined }} opts 若传入则覆盖库中的 universal 写入 CURRENT_UNIVERSAL_SEGMENT
 * @returns {{ ok:true, userPrompt:string, durationLabel:string, durationSec:number, sbId:number, episodeId:number, storyboardNumber:number } | { ok:false, code:'not_found'|'bad_request', message:string }}
 */
function buildUniversalSegmentUserPromptBundle(db, sbId, reqBody, opts = {}) {
  const bodyIn = reqBody && typeof reqBody === 'object' ? reqBody : {};
  const forceWithoutReferenceImages = !!bodyIn.force_without_reference_images;
  const { getOffscreenSlotTags } = require('../utils/universalPromptRefRepair');

  const sb = db.prepare(
    `SELECT id, episode_id, storyboard_number, scene_id, title, description, location, time,
      action, dialogue, narration, result, atmosphere, layout_description,
      image_prompt, polished_prompt, video_prompt, universal_segment_text,
      shot_type, angle, angle_h, angle_v, angle_s, movement, lighting_style, depth_of_field,
      characters, local_path, duration, segment_index, segment_title, first_frame_image_id, link_tail_prev,
      creation_mode, allow_multi_beat
     FROM storyboards WHERE id = ? AND deleted_at IS NULL`
  ).get(sbId);
  if (!sb) return { ok: false, code: 'not_found', message: '分镜不存在' };

  let dramaId = null;
  let dramaRow = null;
  try {
    const epRow = db.prepare('SELECT drama_id FROM episodes WHERE id = ? AND deleted_at IS NULL').get(sb.episode_id);
    dramaId = epRow?.drama_id ?? null;
    if (dramaId) {
      dramaRow = db.prepare('SELECT title, genre, style, metadata FROM dramas WHERE id = ? AND deleted_at IS NULL').get(dramaId);
    }
  } catch (_) {}

  let styleZh = '';
  let styleEn = '';
  // 是否允许镜内多拍只由分镜自身的 allow_multi_beat 开关决定：默认单拍（M=1）。
  // 项目级的全能模式只决定是否输出 universal_segment_text，不再自动放开多拍。
  let targetVideoAspect = '16:9';
  try {
    const meta = dramaRow?.metadata
      ? (typeof dramaRow.metadata === 'string' ? JSON.parse(dramaRow.metadata) : dramaRow.metadata)
      : null;
    if (meta && typeof meta === 'object') {
      const aspectRaw = String(meta.video_aspect_ratio || meta.aspect_ratio || '').trim().replace(/：/g, ':');
      if (/^\d+:\d+$/.test(aspectRaw)) targetVideoAspect = aspectRaw;
    }
  } catch (_) {}
  const allowMultiBeat = Number(sb.allow_multi_beat) === 1;
  try {
    const loadConfig = require('../config').loadConfig;
    const { mergeCfgStyleWithDrama } = require('../utils/dramaStyleMerge');
    let cfg = loadConfig();
    cfg = mergeCfgStyleWithDrama(cfg, dramaRow || {});
    styleEn = (cfg?.style?.default_style_en || cfg?.style?.default_style || '').trim();
    styleZh = (cfg?.style?.default_style_zh || '').trim();
  } catch (_) {}

  const chunk = (k, v) => {
    const s = v != null && String(v).trim() ? String(v).trim() : '';
    return s ? `${k}: ${s}` : null;
  };

  const universalForLine =
    opts.universalSegmentOverride !== undefined ? opts.universalSegmentOverride : sb.universal_segment_text;

  // 前端会把「编辑区未保存的分镜字段」放在 field_overrides 里（buildUniversalSegmentFieldOverrides），
  // 以前这里完全没读，导致刚改完还没失焦保存的内容进不了生成结果。
  const fieldOverrides =
    bodyIn.field_overrides && typeof bodyIn.field_overrides === 'object' ? bodyIn.field_overrides : {};
  /** 优先用编辑区覆盖值，空值回落到库内字段 */
  const fv = (key) => {
    const ov = fieldOverrides[key];
    if (ov != null && String(ov).trim() !== '') return String(ov);
    return sb[key];
  };

  const lines = [
    chunk('TITLE', fv('title')),
    chunk('DESCRIPTION', fv('description')),
    chunk('LOCATION', fv('location')),
    chunk('TIME', fv('time')),
    chunk('ACTION', fv('action')),
    chunk('DIALOGUE', fv('dialogue')),
    chunk('NARRATION', fv('narration')),
    chunk('RESULT', fv('result')),
    chunk('ATMOSPHERE', fv('atmosphere')),
    chunk('IMAGE_PROMPT', sb.image_prompt),
    chunk('POLISHED_IMAGE_PROMPT', sb.polished_prompt),
    chunk('VIDEO_PROMPT', sb.video_prompt),
    chunk('SHOT_TYPE', fv('shot_type')),
    chunk('ANGLE', sb.angle),
    chunk('ANGLE_H', sb.angle_h),
    chunk('ANGLE_V', sb.angle_v),
    chunk('ANGLE_S', sb.angle_s),
    chunk('MOVEMENT', fv('movement')),
    chunk('LIGHTING', sb.lighting_style),
    chunk('DEPTH_OF_FIELD', sb.depth_of_field),
    chunk('CURRENT_UNIVERSAL_SEGMENT', universalForLine),
  ].filter(Boolean);

  const hasMediaRef = (row) =>
    row && (String(row.local_path || '').trim() !== '' || String(row.image_url || '').trim() !== '');

  let sceneRow = null;
  let sceneBlock = '';
  if (sb.scene_id) {
    try {
      sceneRow = db
        .prepare('SELECT location, time, prompt, image_url, local_path FROM scenes WHERE id = ? AND deleted_at IS NULL')
        .get(sb.scene_id);
      if (sceneRow) {
        const scBits = [
          chunk('SCENE_LOCATION', sceneRow.location),
          chunk('SCENE_TIME', sceneRow.time),
          chunk('SCENE_PROMPT', sceneRow.prompt),
          hasMediaRef(sceneRow) ? 'SCENE_HAS_REFERENCE_IMAGE: yes' : 'SCENE_HAS_REFERENCE_IMAGE: no',
        ].filter(Boolean);
        sceneBlock = scBits.join('\n');
      }
    } catch (_) {}
  }

  const charOrderEntries = [];
  const charKeySeen = new Set();
  const pushCharEntry = (key, nameHint) => {
    if (!key || charKeySeen.has(key)) return;
    charKeySeen.add(key);
    charOrderEntries.push({
      key,
      nameHint: nameHint != null && String(nameHint).trim() ? String(nameHint).trim() : '',
    });
  };
  /** 与前端 collectSbOmniReferenceAbsoluteUrls / 视频 API 参考图顺序一致：仅以分镜 characters JSON 的本剧角色顺序为准，避免再追加 storyboard_characters 导致槽位与界面 @图片N 错位。 */
  let charOrderFromDramaJson = false;
  try {
    if (sb.characters) {
      const parsed = JSON.parse(sb.characters);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const cid = typeof item === 'object' && item != null ? item.id : item;
          const idNum = Number(cid);
          if (!Number.isFinite(idNum)) continue;
          const nm =
            typeof item === 'object' && item != null && item.name != null ? String(item.name).trim() : '';
          pushCharEntry(`drama:${idNum}`, nm);
        }
        if (charOrderEntries.length > 0) charOrderFromDramaJson = true;
      }
    }
    if (!charOrderFromDramaJson) {
      const libLinks = db
        .prepare('SELECT character_id FROM storyboard_characters WHERE storyboard_id = ? ORDER BY id ASC')
        .all(sbId);
      for (const link of libLinks) {
        const lid = Number(link.character_id);
        if (!Number.isFinite(lid)) continue;
        pushCharEntry(`lib:${lid}`, '');
      }
    }
  } catch (_) {}

  const charNamesOrdered = [];
  const nameSeen = new Set();
  for (const ent of charOrderEntries) {
    let row = null;
    if (ent.key.startsWith('drama:')) {
      row = db.prepare('SELECT name FROM characters WHERE id = ? AND deleted_at IS NULL').get(Number(ent.key.slice(6)));
    } else if (ent.key.startsWith('lib:')) {
      row = db.prepare('SELECT name FROM character_libraries WHERE id = ? AND deleted_at IS NULL').get(Number(ent.key.slice(4)));
    }
    const nm = (row?.name || ent.nameHint || '').trim();
    if (nm && !nameSeen.has(nm)) {
      nameSeen.add(nm);
      charNamesOrdered.push(nm);
    }
  }
  const charNames = charNamesOrdered.join(', ');

  let propRows = [];
  try {
    propRows =
      db
        .prepare(
          `SELECT p.id, p.name, p.description, p.local_path, p.image_url FROM storyboard_props sp
         JOIN props p ON p.id = sp.prop_id AND p.deleted_at IS NULL
         WHERE sp.storyboard_id = ?
         ORDER BY sp.prop_id ASC`
        )
        .all(sbId) || [];
  } catch (_) {
    propRows = [];
  }
  const propNamesOrdered = [];
  const propSeen = new Set();
  for (const r of propRows) {
    const n = r?.name != null && String(r.name).trim() ? String(r.name).trim() : '';
    if (n && !propSeen.has(n)) {
      propSeen.add(n);
      propNamesOrdered.push(n);
    }
  }
  const propNames = propNamesOrdered;

  let prevDesc = '(first shot)';
  let nextDesc = '(last shot)';
  let prevUniversalSegment = '';
  let hasPrevStoryboard = false;
  if (sb.episode_id != null && sb.storyboard_number != null) {
    const prevShot = db
      .prepare(
        'SELECT action, location, time, universal_segment_text FROM storyboards WHERE episode_id = ? AND storyboard_number < ? AND deleted_at IS NULL ORDER BY storyboard_number DESC LIMIT 1'
      )
      .get(sb.episode_id, sb.storyboard_number);
    const nextShot = db
      .prepare(
        'SELECT action, location, time FROM storyboards WHERE episode_id = ? AND storyboard_number > ? AND deleted_at IS NULL ORDER BY storyboard_number ASC LIMIT 1'
      )
      .get(sb.episode_id, sb.storyboard_number);
    if (prevShot) {
      hasPrevStoryboard = true;
      prevDesc =
        (prevShot.action || [prevShot.location, prevShot.time].filter(Boolean).join(' ')).slice(0, 160).trim() ||
        '(first shot)';
      prevUniversalSegment = String(prevShot.universal_segment_text || '').trim().slice(0, 1200);
    }
    if (nextShot) {
      nextDesc =
        (nextShot.action || [nextShot.location, nextShot.time].filter(Boolean).join(' ')).slice(0, 160).trim() ||
        '(last shot)';
    }
  }

  const slots = [];
  const pushSlot = (kind, summary, refKey) => {
    const num = slots.length + 1;
    const brief = String(summary || '').trim() || kind;
    // refKey 是稳定的槽位身份（与具体图片 URL 无关）：用于校验「提示词生成后参考槽位是否被改动」。
    slots.push({ num, tag: `@图片${num}`, kind, summary: brief, refKey: refKey || kind });
  };
  // 上一镜画面（布局参考）：优先上一镜成片末帧，没有成片时取上一镜分镜图。
  // 排在最前（@图片1）：ref2va 里 Picture 1 权重最高，也不会被 max_reference_images 截断丢掉。
  // 槽位只看「开关 + 是否有上一镜」：实际参考图由 /storyboards/:id/link-tail-frame 在生成/提交前补齐，
  // 这样新建分镜默认勾选时也能先生成带 @图片1 的完整文案，不会因为视频还没生成就丢失槽位。
  // 关掉开关后旧记录仍留在库里，不能让它继续占 @图片1。
  let hasBridgeFrame = false;
  if (Number(sb.link_tail_prev) === 1 && hasPrevStoryboard) {
    pushSlot('衔接首帧', '布局参考（优先成片末帧，没有成片时取上一镜分镜图）', 'bridge');
    hasBridgeFrame = true;
  }
  if (sceneRow && hasMediaRef(sceneRow)) {
    pushSlot('场景', String(sceneRow.location || '').trim() || '场景环境', `scene:${sb.scene_id}`);
  }
  for (const ent of charOrderEntries) {
    let row = null;
    if (ent.key.startsWith('drama:')) {
      row = db
        .prepare('SELECT name, local_path, image_url FROM characters WHERE id = ? AND deleted_at IS NULL')
        .get(Number(ent.key.slice(6)));
    } else if (ent.key.startsWith('lib:')) {
      row = db
        .prepare('SELECT name, local_path, image_url FROM character_libraries WHERE id = ? AND deleted_at IS NULL')
        .get(Number(ent.key.slice(4)));
    }
    if (!hasMediaRef(row)) continue;
    const cn = String(row.name || ent.nameHint || '角色').trim();
    pushSlot('角色', cn, `character:${ent.key}`);
  }
  for (const pr of propRows) {
    if (!hasMediaRef(pr)) continue;
    pushSlot('道具', String(pr.name || '道具').trim(), `prop:${pr.id}`);
  }


  const charSlots = slots.filter((s) => s.kind === '角色');
  // 槽位顺序会随「衔接首帧」变化（衔接帧在最前），所以下面一律按 kind 取真实 @图片N，不再硬编码 @图片1/@图片2
  const slotOfKind = (kind) => slots.find((x) => x.kind === kind) || null;
  // 内部 kind 保留「衔接首帧」兼容旧快照/校验；给模型看的名称改为「上一镜画面」，
  // 避免模型继续把它当成硬首帧。
  const slotKindLabel = (kind) => (kind === '衔接首帧' ? '上一镜画面' : kind);
  const bridgeSlotForBind = slotOfKind('衔接首帧');
  const sceneSlotForBind = slotOfKind('场景');
  const sceneHint = sceneSlotForBind ? `${sceneSlotForBind.tag} 是场景/环境，只写环境光影陈设` : '当前没有场景槽位';
  const bridgeHint = bridgeSlotForBind ? `${bridgeSlotForBind.tag} 是上一镜画面（布局参考），只用于布局/站位/光影参考` : '';
  const charBindingBlock =
    charSlots.length > 0
      ? [
          `CHARACTER_IMAGE_BINDING（人物与下列 @图片N 一一对应；${sceneHint}${bridgeHint ? '；' + bridgeHint : ''}）:`,
          ...charSlots.map((s) => `「${s.summary}」→ ${s.tag}（外貌/动作绑定 ${s.tag} ，示例：${s.tag} 的侧脸）`),
        ].join('\n')
      : slots.length === 0 && forceWithoutReferenceImages
        ? [
            'CHARACTER_IMAGE_BINDING（无图强制模式）:',
            '- 尚无已解析的 @图片 槽位；ORDERED_CHARACTER_NAMES 仅用于剧情理解，禁止写成 @姓名 指代参考图。',
            '- 若输出中出现 @图片N，仅表示与将来补图顺序对齐的占位，勿将具体外貌绑定到错误序号。',
          ].join('\n')
        : [
            `CHARACTER_IMAGE_BINDING: 当前无「角色」参考槽位；${sceneHint}${bridgeHint ? '；' + bridgeHint : ''}，勿把人物外貌写到这些槽位上。`,
          ].join('\n');

  // 道具台账：让文案写出道具外观（服装台账已取消：服装一律交给参考图）
  const propTagByName = new Map(slots.filter((s) => s.kind === '道具').map((s) => [s.summary, s.tag]));
  const propDetailLines = [];
  for (const pr of propRows) {
    const nm = String(pr?.name || '').trim();
    const tag = propTagByName.get(nm);
    const desc = String(pr?.description || '').replace(/\s+/g, ' ').trim();
    if (!tag || !desc) continue;
    propDetailLines.push(`${tag}（${nm}）外观: ${desc.slice(0, 200)}`);
  }

  // 服装/外貌一律不写进文案：文字一旦与参考图（角色图/造型图）不一致，就会把人物生成成另一个人、或换了衣服。
  const wardrobeBlock = [
    'APPEARANCE_AND_COSTUME_RULE（硬性，优先级高于任何造型台账）:',
    '- 文案里禁止写人物外貌、发型、服装、配饰、妆容（例如「着灰褐色交领宽袖长袍」「低髻素银簪」一律不写）。',
    '- 人物形象与服装 **只由参考图 @图片N 决定**（角色图/造型图）；正文里用 @图片N 指代人物即可。',
    '- 唯一例外：剧本在同一集里明确换装/受伤/淋雨等外观变化时，用一句「他换上了 X」说明变化，其余情况保持沉默。',
    '- 不要写「穿着一如参考图」这类废话，也不要用服装词去指代人物身份。',
    '- 若 PREV_UNIVERSAL_SEGMENT 或任何台账里出现服装/外貌描述，一律忽略（那是旧版本）；服装只认参考图。',
  ].join('\n');
  const propDetailBlock = propDetailLines.length
    ? ['PROP_DETAIL（道具外观台账；用到该道具的子分镜必须写出这些外观细节）:', ...propDetailLines].join('\n')
    : '';
  // 空间合同：道具/家具/人物的画面位置。以前只给首尾帧图像用，全能文案与视频完全不知道，导致换片段道具就跑位。
  const layoutText = String(fv('layout_description') || '').replace(/\s+/g, ' ').trim();
  // 画外角色/道具不能强制入画。先从空间合同识别，再据此过滤必需参考槽位。
  const offscreenSlotTags = getOffscreenSlotTags(layoutText, slots);
  const isInFrameSlot = (s) => !offscreenSlotTags.has(s.tag);
  const requiredSceneSlots = slots.filter((s) => s.kind === '场景' && isInFrameSlot(s));
  const requiredCharacterSlots = slots.filter((s) => s.kind === '角色' && isInFrameSlot(s));
  const requiredPropSlots = slots.filter((s) => s.kind === '道具' && isInFrameSlot(s));
  const requiredRefBlock = (requiredSceneSlots.length || requiredCharacterSlots.length || requiredPropSlots.length)
    ? [
        'REQUIRED_REFERENCE_SLOTS（硬性校验；仅限本镜画面内的角色/道具。保存前若漏写会被自动补齐；不要让 H3 把画面内参考降级为 weak_reference）:',
        requiredSceneSlots.length
          ? `- 环境背景（全程保持可见，正文中应体现其空间光影）: ${requiredSceneSlots.map((s) => `${s.tag} = 「${s.summary}」`).join('；')}`
          : null,
        requiredCharacterSlots.length
          ? `- 角色（必须出现在某个「分镜k」正文中）: ${requiredCharacterSlots.map((s) => `${s.tag} = 「${s.summary}」`).join('；')}`
          : null,
        requiredPropSlots.length
          ? `- 道具（必须出现在某个「分镜k」正文中；上一镜已持有/LAYOUT_CONTRACT 写持有状态的必须继续写持有）: ${requiredPropSlots.map((s) => `${s.tag} = 「${s.summary}」`).join('；')}`
          : null,
      ].filter(Boolean).join('\n')
    : '';
  const prevUniversalBlock = prevUniversalSegment
    ? ['PREV_UNIVERSAL_SEGMENT（上一镜已提交给视频模型的全能文案；本镜必须从它结尾的画面状态接续）:', prevUniversalSegment].join('\n')
    : '';
  const offscreenSlots = slots.filter((s) => offscreenSlotTags.has(s.tag));
  const offscreenRefBlock = offscreenSlots.length
    ? [
        'OFFSCREEN_REFERENCES（本镜明确在画外；不得写进分镜正文，也不要在画面中出现）:',
        ...offscreenSlots.map((s) => `- ${s.tag} = ${s.kind}「${s.summary}」`),
        '- 这些参考图只用于理解接力状态与外观；不要因为它们在 IMAGE_SLOT_MAP 或参考图里，就把它们写进镜头或画进画面。',
        '- 如果续拍需要，必须在本镜正文里写出明确的入画动作后才能出现。',
      ].join('\n')
    : '';
  const layoutContractBlock = layoutText
    ? [
        'LAYOUT_CONTRACT（空间合同·下列道具/家具/人物在画面中的位置；若本镜有 @图片1 实际画面，则过时的左右站位以 @图片1 为准，见 BRIDGE_FRAME_OVERRIDE）:',
        layoutText.slice(0, 600),
      ].join('\n')
    : '';
  const bridgeLayoutOverrideBlock = hasBridgeFrame
    ? [
        'BRIDGE_FRAME_OVERRIDE（仅当有 @图片1 时生效，优先级高于过时的文字站位）:',
        '- @图片1 是实际交接画面：人物与主要道具的左/中/右、前后关系以它为准；LAYOUT_CONTRACT 与当前分镜字段中的旧站位只是参考。',
        '- 不要写与 @图片1 冲突的绝对左右站位；直接写「延续 @图片1 的站位」，除非本镜动作明确写出了可见的转身、走动或换位。',
        '- @图片1 只用于机位侧、构图、光影方向与站位；其中风格化的金光、光晕、镜头光斑或粒子效果不得继承，除非本镜正文明确要求。',
      ].join('\n')
    : '';
  const continuityRuleBlock = [
    'CONTINUITY_AND_WARDROBE_RULE（硬性要求）:',
    '- 位置：LAYOUT_CONTRACT 里写明的道具/家具/人物位置必须逐字沿用；但若本镜有 @图片1 实际交接画面，过时的文字左右站位以 @图片1 为准。同一集同一场景内，同一道具的位置不得改变（除非剧本要求移动，且必须在正文写出移动过程）。',
    '- 位置：文案里指道具时必须同时给出位置（如「你左前方地面、距榻沿一臂的灰陶炭盆」），禁止只写「炭盆」；不得使用「旁边 / 一类」这类模糊方位。',
    '- 承接：若 PREV_UNIVERSAL_SEGMENT 非空，第一个子分镜必须接续上一镜结尾的同一空间、同一站位与同一姿势；除非本镜 LOCATION 与上一镜不同，否则禁止「切至新场景」式开场。可按本镜机位重新起幅，但不得无故改变场景布局、人物站位关系或跳轴。',
    hasBridgeFrame
      ? '- 承接取景：本镜有「上一镜画面」布局参考图，只参考其场景陈设、光线方向、机位侧与人物站位；可以重新起幅或改变景别，但不要被上一镜构图锁死。'
      : '- 承接取景：本镜未启用「参考上一分镜画面」，第一条子分镜可重新取景，但仍要承接上一镜结尾的空间与站位。',
    '- 服装：一律不写（见 APPEARANCE_AND_COSTUME_RULE）；人物外观完全由参考图决定，文字里的任何服装描述都可能覆盖参考图造成换装。',
    '- 道具：子分镜出现道具时，按 PROP_DETAIL 写清外观（材质/颜色/新旧），并绑定对应 @图片N；不要用泛指词（如「手里的东西」）代替。',
    '- 上一镜已持有的道具、已完成的动作（如缝到一半的小衣裳）在本镜延续时必须继续持有/延续，不得凭空消失。',
    // 多子分镜（M>1）在一块时长里跳切，最容易出的两类错：人物凭空出现、道具方位前后矛盾
    '- 切镜连续性：同一片段内，若前一个子分镜画面里没有人，后一个子分镜不得直接切到「人物已经就位」的画面；必须在前一个子分镜末尾让人物入画（或整段保持同一子分镜，让人物在同一镜头内完成入场→就位）。',
    '- 道具方位唯一：同一道具在本片段里只允许在**首个提到它的子分镜**给出方位（左/右/前/后+距离），后续子分镜只写「同一炭盆」之类，不得改口；严禁前后子分镜方位矛盾（如镜头1写「左前方」、镜头2写「右后方」）。',
    '- 节拍上限：TOTAL_CLIP_SECONDS ≤ 4 时 M 必须为 1；≤ 6 时 M 不得超过 2；宁可少切、把动作放在同一镜头里完成。',
  ].join('\n');

  if (slots.length === 0 && !forceWithoutReferenceImages) {
    return {
      ok: false,
      code: 'bad_request',
      message: '请至少为场景、角色或道具上传一张参考图后再生成，以便对应 @图片1、@图片2 与 API 参考顺序一致',
    };
  }

  let imageSlotMapBlock;
  let line3Required;
  if (slots.length === 0) {
    imageSlotMapBlock = [
      'IMAGE_SLOT_MAP（无图强制模式：尚无已上传场景/角色/道具参考图；视频 API 当前无实际参考图槽位。若正文仍写 @图片N，仅表示与将来补图顺序对齐的占位，出片前须核对）:',
      '（解析结果：无已绑定图像的槽位 — 优先依据剧本与分镜字段写清运镜、节奏与情绪；可不使用 @图片N，或自 @图片1 起预留占位，勿编造与剧本矛盾的细节。）',
    ].join('\n');
    line3Required =
      '当前尚未上传参考图；以剧本与分镜字段书写整段内的运镜与时间轴；若写 @图片N 仅为后续补图预留占位，勿将具体人脸绑定到尚未确定序号的图片；勿编造与剧本矛盾的情节。';
  } else {
    imageSlotMapBlock = [
      'IMAGE_SLOT_MAP（全能模式提交视频时参考图顺序；正文仅可使用下列占位符，与 API 一致）:',
      ...slots.map((s) => `${s.tag} = ${slotKindLabel(s.kind)}「${s.summary}」`),
    ].join('\n');
    {
      const bridgeSlot = slotOfKind('衔接首帧');
      const sceneSlot = slotOfKind('场景');
      const firstChar = charSlots[0];
      const parts = [];
      if (bridgeSlot) {
        parts.push(`${bridgeSlot.tag} 是上一镜画面，仅作布局参考（优先取上一镜成片末帧，没有成片时取上一镜分镜图）：参考它的场景陈设、光影方向、机位侧与人物站位，不要复刻这一帧，也不要把它当人物外貌参考，本镜可以重新起幅，但空间与站位要接得上。`);
      }
      if (sceneSlot) {
        parts.push(`环境、光影与陈设定性参考 ${sceneSlot.tag}（若为宫格或多画面拼图，禁止成片复刻其分格或并列布局，仅提取空间关系、陈设与光线语义）。`);
      }
      if (firstChar) parts.push(`人物外貌与动作从 ${firstChar.tag} 起，以对应人物参考图为准。`);
      parts.push('每个子分镜保持单一连续画面，不得分屏或复刻参考图拼图。');
      line3Required = parts.join('');
    }
  }

  const charCount = charNamesOrdered.length;
  const propCount = propNames.length;

  let projectClipSec = 5;
  if (dramaRow?.metadata) {
    try {
      const m = typeof dramaRow.metadata === 'string' ? JSON.parse(dramaRow.metadata) : dramaRow.metadata;
      const v = Number(m?.video_clip_duration);
      if (Number.isFinite(v) && v > 0) projectClipSec = Math.min(120, Math.max(1, v));
    } catch (_) {}
  }
  const body = bodyIn;
  const bodyDurRaw = body.duration != null && body.duration !== '' ? Number(body.duration) : NaN;
  const sbDurRaw = sb.duration != null ? Number(sb.duration) : NaN;
  const durationSec = Number.isFinite(bodyDurRaw) && bodyDurRaw > 0
    ? Math.min(120, Math.max(1, bodyDurRaw))
    : Number.isFinite(sbDurRaw) && sbDurRaw > 0
      ? Math.min(120, Math.max(1, sbDurRaw))
      : projectClipSec;
  const durationLabel = Number.isInteger(durationSec) ? String(durationSec) : String(Math.round(durationSec * 10) / 10);

  const genreHint = (dramaRow?.genre && String(dramaRow.genre).trim()) || '';
  const dramaTitle = (dramaRow?.title && String(dramaRow.title).trim()) || '';
  const styleHintBlock = [
    `STYLE_HINT:`,
    chunk('DRAMA_TITLE', dramaTitle),
    chunk('DRAMA_GENRE', genreHint),
    chunk('STYLE_ZH', styleZh),
    chunk('STYLE_EN', styleEn),
  ]
    .filter(Boolean)
    .join('\n');

  const refContract = [
    'REFERENCE_RULE:',
    ...(slots.length === 0
      ? [
          '- 当前为无图强制模式：视频 API 尚无参考图；可不写 @图片N，若写则仅为补图前占位，出片前须与实际上传顺序一致。',
          '- 禁止用 @场景、@姓名、@道具名 等形式指代参考图；将来有图时须一律改为 @图片N（与 MAP 一致）。',
        ]
      : [
          '- 绑定到某张参考图时，只能写 IMAGE_SLOT_MAP 里列出的 @图片N（阿拉伯数字，如 @图片1、@图片2）。',
          '- 禁止用 @场景、@姓名、@林薇、@道具名 等形式指代参考图；需要指图时一律 @图片N。',
          '- 按 IMAGE_SLOT_MAP 的 kind 分工：「场景」槽位只写环境/光影/陈设；「角色」槽位写外貌与动作；「道具」槽位写外观；「上一镜画面」槽位只作布局/站位/光影参考，不写外貌，也不要把它当场景或角色。',
          '- 场景参考若为四宫格/九宫格等拼图：见 SCENE_REFERENCE_LAYOUT；成片须单镜头连续画面，禁止模仿拼图布局。',
        ]),
    '- 每个 @图片N 与后随的中/英文字之间保留一个半角空格（后处理也会修正，但模型应直接写对）。',
    '- 角色/道具参考图可能是多格设定图（正面/侧面/背面拼在白底上）：只取人物外观与服装，正文里禁止出现「分格/三视图/白底/侧面图」这类版面描述，也不要引导成片复刻参考图排版。',
    hasBridgeFrame
      ? `- 「上一镜画面」参考图（${(slotOfKind('衔接首帧') || {}).tag || ''}）只作布局、站位、光影与机位侧参考，不是本镜的硬首帧：不要复刻它的画面，也不要把参考图排版/宫格复刻进成片；可以重新起幅，但空间与人物站位要接得上。`
      : null,
    '- ORDERED_CHARACTER_NAMES 仅供理解剧情，不得当作图占位符。',
    `有图参考槽位数: ${slots.length}；绑定角色数(含无图): ${charCount}；绑定道具数(含无图): ${propCount}`,
  ].join('\n');

  const assetLine = `ORDERED_CHARACTER_NAMES（仅剧情理解）: ${charNames || 'none'}\nORDERED_PROP_NAMES: ${propNames.join(', ') || 'none'}`;

  if (lines.length === 0 && !sceneBlock && !charNames && !propNames.length) {
    return { ok: false, code: 'bad_request', message: '分镜中暂无可用信息，请先填写动作、对白、视频提示词或绑定场景/角色等' };
  }

  const hasSceneSlot = slots.some((s) => s.kind === '场景');
  const sceneLayoutBlock = hasSceneSlot
    ? [
        'SCENE_REFERENCE_LAYOUT（场景参考图可能是多宫格/多视角拼图，仅作内容与空间参考，成片禁止模仿拼图）:',
        '- 场景槽位（IMAGE_SLOT_MAP 中标为「场景」的那张）常见为四宫格、九宫格或带分割线的多视角场景图：只提取家具、装修、色调、空间关系与光影，不要在提示中引导模型生成「分屏、宫格、多画面并列、复刻参考图网格」。',
        '- 每一个「分镜k： Tk秒:」所在行的正文里都应点明：每个子分镜保持单一连续画面、无成片宫格分屏；参考拼图仅用于理解空间与光线。',
      ].join('\n')
    : '';
  const targetAspectBlock = [
    `TARGET_VIDEO_ASPECT: ${targetVideoAspect}`,
    'FRAME_ASPECT_RULE（成片画幅优先）: 成片将按 TARGET_VIDEO_ASPECT 输出。分镜图/参考图和 LAYOUT_CONTRACT 可能按项目横屏制作；写正文时按目标画幅取景。若目标是竖屏，保留人物左右关系与连戏，但用适合竖屏的景别、机位距离和构图，确保人物与道具在画面内，不要把 16:9 的横向间距原样照搬。不得改变对白、剧情和人物身份。',
  ].join('\n');

  let episodeScript = '';
  let episodeTableTitle = '';
  try {
    const ep = db.prepare('SELECT script_content, title FROM episodes WHERE id = ? AND deleted_at IS NULL').get(sb.episode_id);
    if (ep) {
      episodeTableTitle = (ep.title && String(ep.title).trim()) || '';
      episodeScript = ep.script_content != null ? String(ep.script_content) : '';
    }
  } catch (_) {}
  const SCRIPT_CAP = 20000;
  if (episodeScript.length > SCRIPT_CAP) {
    episodeScript = `${episodeScript.slice(0, SCRIPT_CAP)}\n...[EPISODE_SCRIPT_TRUNCATED]`;
  }

  const forcedM = allowMultiBeat ? null : 1;
  const actionClauseCount = String(sb.action || '')
    .split(/[，,。；;]/)
    .map((x) => x.trim())
    .filter(Boolean).length;
  const actionBeatHint = actionClauseCount >= 3 ? Math.ceil(actionClauseCount / 2) : 1;
  const durationBeatHint = Math.max(1, Math.round(durationSec / 5));
  const mHeuristic = forcedM || Math.min(8, Math.max(1, actionBeatHint, durationBeatHint));
  let shotPacingBlock = '';
  try {
    const all = db
      .prepare(
        'SELECT id, storyboard_number, segment_index, segment_title FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC'
      )
      .all(sb.episode_id);
    const ix = all.findIndex((r) => Number(r.id) === Number(sb.id));
    const totalShots = all.length || 1;
    const posTag =
      ix <= 0 ? 'first_in_episode' : ix === all.length - 1 ? 'last_in_episode' : 'middle_of_episode';
    const prevSeg = ix > 0 ? String(all[ix - 1].segment_title || '').trim() : '';
    const nextSeg = ix >= 0 && ix < all.length - 1 ? String(all[ix + 1].segment_title || '').trim() : '';
    const currSeg = String(sb.segment_title || '').trim();
    const segChange = ix > 0 && currSeg && prevSeg && currSeg !== prevSeg;
    shotPacingBlock = [
      'SHOT_PACING_AND_POSITION:',
      `TOTAL_CLIP_SECONDS: ${durationLabel}（本条数据库分镜 = 一次成片 API 的整段时长${forcedM ? '；单镜头，不再拆子分镜' : '；下文 M 个子分镜仅为同一时间轴内节拍拆分'}）`,
      forcedM
        ? 'M: 固定为 1（单镜头。本镜=一次生成的一整段，不允许再拆子分镜；要多个镜头请在分镜表里拆成多条）'
        : `M_HEURISTIC_ONLY: 约 ${mHeuristic}（动作摘要约 ${actionClauseCount} 个子句、时长 ${durationLabel}s；不得照抄为最终 M，须按独立动作/对白反应自决 1～8。动作多时必须拆成 2–8 拍，禁止为了省事写 M=1）`,
      `SHOT_ORDER: ${ix >= 0 ? ix + 1 : '?'} / ${totalShots}`,
      `SHOT_POSITION_TAG: ${posTag}`,
      chunk('SEGMENT_TITLE_PREV', prevSeg || null),
      chunk('SEGMENT_TITLE_CURRENT', currSeg || null),
      chunk('SEGMENT_TITLE_NEXT', nextSeg || null),
      segChange
        ? 'BOUNDARY_HINT: 段落标题相对上一镜已变化 → 前几秒侧重空间/情绪铺垫再入冲突。'
        : allowMultiBeat
          ? 'BOUNDARY_HINT: 同段落延续 → 可在同一成片片段内用 1–8 个子分镜节拍推进，必要时用切镜衔接；不要为了「怕跳切」而把多个独立动作硬塞进同一个 beat。'
          : 'BOUNDARY_HINT: 同段落延续 → 保持单镜头，靠运镜与动作推进，不要靠跳切换镜。',
    ].join('\n');
  } catch (_) {
    shotPacingBlock = [
      'SHOT_PACING_AND_POSITION:',
      `TOTAL_CLIP_SECONDS: ${durationLabel}`,
      forcedM ? 'M: 固定为 1' : `M_HEURISTIC_ONLY: 约 ${mHeuristic}（动作多时必须拆成 2–8 拍，禁止为了省事写 M=1）`,
    ].join('\n');
  }

  let neighborDetailBlock = '';
  try {
    const prevFull = db
      .prepare(
        `SELECT storyboard_number, title, segment_title, action, dialogue, narration, shot_type, movement, atmosphere
         FROM storyboards WHERE episode_id = ? AND storyboard_number < ? AND deleted_at IS NULL ORDER BY storyboard_number DESC LIMIT 1`
      )
      .get(sb.episode_id, sb.storyboard_number);
    const nextFull = db
      .prepare(
        `SELECT storyboard_number, title, segment_title, action, dialogue, narration, shot_type, movement, atmosphere
         FROM storyboards WHERE episode_id = ? AND storyboard_number > ? AND deleted_at IS NULL ORDER BY storyboard_number ASC LIMIT 1`
      )
      .get(sb.episode_id, sb.storyboard_number);
    const fmtN = (row, tag) => {
      if (!row) return `${tag}: (none)`;
      const bits = [
        `${tag}:`,
        chunk('N_NUM', row.storyboard_number),
        chunk('N_TITLE', row.title),
        chunk('N_SEGMENT', row.segment_title),
        chunk('N_ACTION', row.action),
        chunk('N_DIALOGUE', row.dialogue),
        chunk('N_NARRATION', row.narration),
        chunk('N_SHOT_TYPE', row.shot_type),
        chunk('N_MOVEMENT', row.movement),
        chunk('N_ATMOSPHERE', row.atmosphere),
      ].filter(Boolean);
      return bits.join('\n');
    };
    neighborDetailBlock = [fmtN(prevFull, 'NEIGHBOR_PREV_DETAIL'), '', fmtN(nextFull, 'NEIGHBOR_NEXT_DETAIL')].join('\n');
  } catch (_) {}

  // 单镜头正文预算：约 12 字/秒（实测 5 秒塞 250 字会让动作被跳过/画面在转场处崩掉）
  const singleShotBudget = require('./universalOmniMultiBeatFormat').universalSingleShotBudget(durationSec);
  const multiBeatContract = forcedM
    ? [
        'SINGLE_SHOT_OUTPUT（本镜固定单镜头，不拆子分镜）:',
        '- 总行数 = 4。',
        '- 第1行：「画面风格和类型:」…',
        '- 第2行：必须为「生成一个由以下1个分镜组成的视频。」',
        '- 第3行：必须逐字等于 LINE3_REQUIRED（见下）。',
        `- 第4行：以「分镜1： ${durationLabel}秒:」开头，正文控制在 **${singleShotBudget} 字以内**（约 12 字/秒 × ${durationLabel} 秒，含标点）。`,
        '- 一条连续镜头里只写 **一个主要动作**（可再加一个表情/情绪落点）+ **一条主运镜方向**（可写起幅/落点措辞，但不得再叠加另一种运镜，例如不能同时跟拍又缓推）；剩余的秒数以光影变化、呼吸、微表情填满。',
        '- 禁止把一条镜头写成“多动作小故事”（如 推门→入内→停在榻前→抬手又收回 = 4 个动作）；这类内容请在分镜表里拆成多条。',
        '- 禁止出现「分镜2」及以后的镜头；禁止跳切、切镜、一段内换空间或换机位。',
        '- 禁止额外说明行、markdown、英文小标题。',
      ].join('\n')
    : [
        'MULTI_BEAT_OUTPUT（一条成片 API 内的多节拍文案）:',
        '- 总行数 = 3 + M。M 为你选择的子分镜条数（时间轴节拍），整数 1～8。',
        '- 第1行：「画面风格和类型:」…',
        `- 第2行：必须为「生成一个由以下M个分镜组成的视频。」（将 M 替换为你的整数；与下文实际「分镜1…分镜M」条数一致）。`,
        '- 第3行：必须逐字等于 LINE3_REQUIRED（见下）。',
        '- 第4行到第(3+M)行：依次为「分镜1： T1秒:」「分镜2： T2秒:」…「分镜M： TM秒:」；每行冒号后先写秒数再写该子时段内的动态影像与运镜描写。',
        `- 约束：T1+T2+…+TM 必须严格等于 TOTAL_CLIP_SECONDS（数值与 ${durationLabel} 一致）；每个 Tk>0；子分镜序号连续无跳号。`,
        '- **M 按内容决定（硬性）**：禁止习惯性写 M=1。同一镜头里如有 2 个及以上必须按顺序完成的独立动作（如推门→挡光→血痕）、需要两次不同机位/运镜阶段，或含对白且需要双方反应，必须拆成 2–8 拍；真正一镜一动作且时长足够才用 M=1。',
        '- 每个 beat 只有一条主运镜方向；禁止把跟拍+缓推等不同轴向叠进同一个 beat。',
        '- 若 M=1：即仅一行「分镜1： TOTAL秒:」写满整段；若 M>1：每行只覆盖本子时段，前后行衔接成连续时间线，避免剧情跳跃或重复前一行已完成的动作。',
        '- 禁止额外说明行、markdown、英文小标题；禁止把「子分镜」写成多次独立成片 API。',
      ].join('\n');

  const userPrompt = [
    `TOTAL_CLIP_SECONDS: ${durationLabel}`,
    `DURATION_SECONDS: ${durationLabel}`,
    multiBeatContract,
    shotPacingBlock,
    neighborDetailBlock || null,
    'LINE3_REQUIRED（第3行必须与下面整句完全一致，含标点）:',
    line3Required,
    `EPISODE_SCRIPT:\n${episodeScript || '(本集剧本为空；仅凭分镜与邻镜推断节奏，勿编造大段新剧情)'}`,
    chunk('EPISODE_TABLE_TITLE', episodeTableTitle),
    imageSlotMapBlock,
    sceneLayoutBlock || null,
    targetAspectBlock,
    charBindingBlock,
    wardrobeBlock || null,
    propDetailBlock || null,
    requiredRefBlock || null,
    offscreenRefBlock || null,
    layoutContractBlock || null,
    bridgeLayoutOverrideBlock || null,
    prevUniversalBlock || null,
    continuityRuleBlock,
    styleHintBlock,
    refContract,
    assetLine,
    sceneBlock || null,
    `CONTEXT_PREV_SHORT: ${prevDesc}`,
    `CONTEXT_NEXT_SHORT: ${nextDesc}`,
    '--- STORYBOARD FIELDS ---',
    ...lines,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ok: true,
    userPrompt,
    slots,
    line3Required,
    multiBeatAllowed: allowMultiBeat,
    targetVideoAspect,
    actionClauseCount,
    durationLabel,
    durationSec,
    offscreenSlotTags: Array.from(offscreenSlotTags),
    sbId,
    episodeId: Number(sb.episode_id) || 0,
    storyboardNumber: Number(sb.storyboard_number) || 0,
  };
}

module.exports = { buildUniversalSegmentUserPromptBundle };
