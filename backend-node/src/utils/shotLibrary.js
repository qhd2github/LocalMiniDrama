'use strict';

/**
 * 短剧镜头类型库 + 场景成套模板
 *
 * 背景：当前分镜全是「中景/近景」来回、每镜 15s，观感平淡。
 * 这里给出 12 种镜头类型与 6 套场景序列，直接注入分镜生成提示词，
 * 让 LLM 有"镜头词汇表"可用，而不是只会写中景。
 *
 * 原则：一个 beat = 一个动作 + 一次运镜 + 一个信息增量，时长尽量 ≤5 秒。
 */

/** 镜头类型：key 同时用作 action 前缀（便于自检统计） */
const SHOT_TYPES = [
  {
    key: 'hook_closeup',
    name: '钩子特写',
    shotType: '特写',
    minSec: 1.5,
    maxSec: 3,
    purpose: '前 3 秒抓人，先把结果/冲突怼到脸上',
    template: '硬切至：她攥紧的手指在抖，指甲泛白。',
    useWhen: '开场、集尾、情绪爆点',
  },
  {
    key: 'establishing',
    name: '建立镜头',
    shotType: '远景',
    minSec: 3,
    maxSec: 5,
    purpose: '交代空间、时间与人物孤立感',
    template: '缓推：深夜空荡的餐厅，只剩一盏吊灯亮着。',
    useWhen: '换场、闪回进入、情绪沉淀前',
  },
  {
    key: 'ots_a',
    name: '过肩正打',
    shotType: '中景',
    minSec: 2,
    maxSec: 3,
    purpose: '对话压迫感：越过 A 的肩膀看 B',
    template: '过肩：越过他的肩膀看她的脸，她没躲。',
    useWhen: '对话、对峙、质问',
  },
  {
    key: 'ots_b',
    name: '过肩反打',
    shotType: '中景',
    minSec: 2,
    maxSec: 3,
    purpose: '回应/逼近：反方向的过肩',
    template: '反打：她的视线下移半寸，避开他的眼睛。',
    useWhen: '对话回击、心虚、隐忍',
  },
  {
    key: 'reaction',
    name: '反应镜头',
    shotType: '近景',
    minSec: 1.5,
    maxSec: 2.5,
    purpose: '让观众读情绪，不用台词',
    template: '切至：他喉结动了一下，笑意没了。',
    useWhen: '每 2~3 句台词之间、被打脸前',
  },
  {
    key: 'insert',
    name: '插入镜头',
    shotType: '特写',
    minSec: 1,
    maxSec: 2.5,
    purpose: '强调关键信息（道具/手/文字/门缝）',
    template: '插入：桌面上的草图被手指压出折痕。',
    useWhen: '证据、反转铺垫、动作转折',
  },
  {
    key: 'pov',
    name: '主观视角',
    shotType: '中景',
    minSec: 2,
    maxSec: 3,
    purpose: '代入角色视角，制造不安',
    template: '主观：模糊的人影在门口闪过，她看不清脸。',
    useWhen: '悬疑、跟踪、偷看',
  },
  {
    key: 'push_in',
    name: '情绪推近',
    shotType: '近景',
    minSec: 3,
    maxSec: 5,
    purpose: '情绪顶峰：景别递进到特写',
    template: '缓推至眼部特写：她眼眶红了，却没掉泪。',
    useWhen: '情绪高潮、台词说重点前',
  },
  {
    key: 'tracking',
    name: '跟拍',
    shotType: '中景',
    minSec: 3,
    maxSec: 5,
    purpose: '连续空间里的紧迫感',
    template: '跟拍：她快步穿过走廊，镜头贴在她侧后方。',
    useWhen: '追逐、赶时间、离场',
  },
  {
    key: 'whip',
    name: '甩镜接',
    shotType: '中景',
    minSec: 0.5,
    maxSec: 1.5,
    purpose: '换场/打断，靠运动模糊藏接点',
    template: '甩镜接：画面横向糊成一片，落到新的场景。',
    useWhen: '转场、节奏提速',
  },
  {
    key: 'empty',
    name: '空镜留白',
    shotType: '远景',
    minSec: 2,
    maxSec: 4,
    purpose: '情绪沉淀、时间流逝',
    template: '静止：桌上的汤已经凉了，热气不再冒。',
    useWhen: '反转后的静止、情绪收尾',
  },
  {
    key: 'cliffhanger',
    name: '悬念收尾',
    shotType: '特写',
    minSec: 2,
    maxSec: 3,
    purpose: '卡点：停在未完成的动作上',
    template: '停在：门缝里透进一道光，她的手指停在门把上。',
    useWhen: '集尾、段落结尾',
  },
];

/** 场景成套模板：按顺序给出镜头类型序列 */
const SCENE_TEMPLATES = [
  {
    key: 'dialogue_standoff',
    name: '对话对峙',
    sequence: ['establishing', 'ots_a', 'ots_b', 'reaction', 'insert', 'push_in'],
    note: '永远不要连续两个同景别；每 2~3 句台词插一个反应镜头',
  },
  {
    key: 'comeback',
    name: '打脸反转',
    sequence: ['insert', 'reaction', 'establishing', 'reaction', 'push_in'],
    note: '反转前必须有一个「全场静止 + 声音停掉」的镜头，落差才成立',
  },
  {
    key: 'chase',
    name: '追逐压迫',
    sequence: ['tracking', 'pov', 'insert', 'whip', 'empty'],
    note: '切点间隔从 3s 缩到 1s，越切越碎',
  },
  {
    key: 'breakdown',
    name: '情绪崩溃',
    sequence: ['establishing', 'reaction', 'push_in', 'cliffhanger'],
    note: '靠景别递进 + 停顿，不靠台词',
  },
  {
    key: 'flashback',
    name: '闪回回忆',
    sequence: ['whip', 'establishing', 'insert', 'whip'],
    note: '进出闪回都要有物理接点（同一只手/同一扇门）',
  },
  {
    key: 'episode_hook',
    name: '集尾钩子',
    sequence: ['insert', 'reaction', 'cliffhanger'],
    note: '停在未完成动作上',
  },
];

const SHOT_TYPE_BY_KEY = new Map(SHOT_TYPES.map((s) => [s.key, s]));
const SHOT_TYPE_BY_NAME = new Map(SHOT_TYPES.map((s) => [s.name, s]));

function getShotType(keyOrName) {
  const k = String(keyOrName || '').trim();
  return SHOT_TYPE_BY_KEY.get(k) || SHOT_TYPE_BY_NAME.get(k) || null;
}

function getSceneTemplate(keyOrName) {
  const k = String(keyOrName || '').trim();
  return SCENE_TEMPLATES.find((t) => t.key === k || t.name === k) || null;
}

/**
 * 紧凑版镜头库提示词（注入分镜生成提示词；控制长度，别把 prompt 撑爆）
 */
function buildShotLibraryPrompt() {
  const lines = SHOT_TYPES.map(
    (s) => `- ${s.name}（${s.shotType}，${s.minSec}~${s.maxSec}s）：${s.purpose}　例：「${s.template}」`
  );
  return [
    '【镜头类型库（写 action 时必须以类型名开头，如「反应镜头：他喉结动了一下」）】',
    ...lines,
  ].join('\n');
}

/** 场景模板提示词：给 LLM 参考的成套镜头序列 */
function buildSceneTemplatePrompt() {
  const lines = SCENE_TEMPLATES.map((t) => `- ${t.name}：${t.sequence.join(' → ')}　（${t.note}）`);
  return ['【场景成套镜头序列（按场景性质套用，可裁剪）】', ...lines].join('\n');
}

/** 单镜时长与单一动作的硬约束文本 */
function buildShotRulesPrompt(maxShotSeconds = 5) {
  const max = Number(maxShotSeconds) > 0 ? Number(maxShotSeconds) : 5;
  return [
    '【镜头硬约束】',
    `- 单个分镜（一个 beat）只包含**一个动作节拍**；无对白动作镜 **≤ ${max} 秒**，含对白镜按 4.5 字/秒保证读完台词，可超过 ${max} 秒但最长 15 秒；动作多于一个才拆镜，不要把一句台词拆断。`,
    '- 一个 beat = 一个动作 + 一次运镜 + 一个信息增量；写不出"新增了什么信息"就删掉或合并。',
    '- 分镜不是动作清单：每一镜都要用景别、角度、运镜、构图、光影和前后景交代空间，并通过表情、视线、呼吸、姿态和手部细节渲染人物情绪。',
    '- 对话戏：每 2~3 句台词之间必须有 1 个反应镜头（哪怕沉默）。',
    '- 前 3 秒必须是最强画面（结果/冲突/特写），不要用走路、开门、看手机做开场。',
  ].join('\n');
}

/** 从 action 文本里认出用的哪种镜头（自检用；认不出返回 null） */
function detectShotTypeName(action) {
  const text = String(action || '');
  for (const s of SHOT_TYPES) {
    if (text.includes(s.name)) return s.name;
  }
  return null;
}

module.exports = {
  SHOT_TYPES,
  SCENE_TEMPLATES,
  getShotType,
  getSceneTemplate,
  buildShotLibraryPrompt,
  buildSceneTemplatePrompt,
  buildShotRulesPrompt,
  detectShotTypeName,
};
