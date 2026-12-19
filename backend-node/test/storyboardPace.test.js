'use strict';

const test = require('node:test');
const assert = require('node:assert');
const pace = require('../src/utils/storyboardPace');

const make = (n, duration, shotType, action, dialogue = '') => ({
  shot_number: n,
  duration,
  shot_type: shotType,
  action,
  dialogue,
});

test('节奏档位解析：未知值回退紧凑', () => {
  assert.equal(pace.resolveProfile('fast').avg, 3.5);
  assert.equal(pace.resolveProfile('loose').avg, 5);
  assert.equal(pace.resolveProfile('').key, pace.DEFAULT_PACE);
  assert.equal(pace.resolveProfile('nonsense').key, pace.DEFAULT_PACE);
});

test('从 cfg 读档位（storyboard.pace 优先）', () => {
  assert.equal(pace.resolvePaceFromCfg({ storyboard: { pace: 'standard' } }).key, 'standard');
  assert.equal(pace.resolvePaceFromCfg({ app: { storyboard_pace: 'fast' } }).key, 'fast');
  assert.equal(pace.resolvePaceFromCfg({}).key, pace.DEFAULT_PACE);
});

test('节奏契约包含硬性规则与镜头数下限', () => {
  const text = pace.buildPaceContract(pace.resolveProfile('tight'), 90);
  assert.match(text, /平均每镜 ≈ 4.5 秒/);
  assert.match(text, /禁止把所有镜头都写成同一个时长/);
  assert.match(text, /同一景别禁止连续出现 2 次/);
  assert.match(text, /含对白镜/);
  assert.match(text, /≥ 20 个/); // 90s / 4.5s
});

test('节奏体检：识别拖沓/连续同景别/缺特写', () => {
  const report = pace.analyzeRhythm([
    make(1, 15, '中景', 'a'),
    make(2, 15, '中景', 'b'),
    make(3, 15, '中景', 'c'),
    make(4, 15, '中景', 'd'),
  ]);
  assert.equal(report.count, 4);
  assert.equal(report.avg_seconds, 15);
  assert.ok(report.warnings.some((w) => w.includes('偏拖')));
  assert.ok(report.warnings.some((w) => w.includes('连续同景别')));
  assert.ok(report.warnings.some((w) => w.includes('近景/特写')));
  assert.ok(report.warnings.some((w) => w.includes('没有远景')));
});

test('超长镜头按动作分句拆分，并把平均时长压下来', () => {
  const shots = [
    make(1, 15, '中景', '林薇从椅子上弹起，顺手把帆布包拉链拉开，抽出草图拍在桌上，满桌人僵住。'),
    make(2, 15, '近景', '张明扫过图纸，脸色一沉，双手向外一扯把纸撕开。'),
  ];
  const out = pace.normalizeRhythm(shots, { pace: 'tight' });
  assert.ok(out.splitCount >= 2);
  assert.ok(out.shots.length > shots.length);
  assert.ok(out.after.avg_seconds < out.before.avg_seconds);
  // 镜号重排为连续 1..N
  assert.deepEqual(out.shots.map((s) => s.shot_number), out.shots.map((_, i) => i + 1));
});

test('内容足够时，拆分后每个镜头都不超过 5 秒', () => {
  const rich = '她推门进来，把包扔在沙发上，走到窗边拉开窗帘，回头看了一眼空荡的房间，手指在窗框上停了一秒，然后低头笑了一下。';
  const shots = [make(1, 15, '中景', rich)];
  const out = pace.normalizeRhythm(shots, { pace: 'tight', maxShotSeconds: 5 });
  assert.ok(out.splitCount >= 2);
  assert.ok(out.shots.every((s) => Number(s.duration) <= 5), out.shots.map((s) => s.duration).join(','));
});

test('体检会报「超过单镜上限」与「未使用镜头类型」', () => {
  const report = pace.analyzeRhythm([make(1, 9, '中景', '她走进屋，坐下。')], { maxShotSeconds: 5 });
  assert.equal(report.over_max_shots, 1);
  assert.equal(report.max_shot_seconds, 5);
  assert.ok(report.warnings.some((w) => w.includes('超过单镜上限')));
  const typed = pace.analyzeRhythm([make(1, 3, '近景', '反应镜头：他喉结动了一下。')], { maxShotSeconds: 5 });
  assert.equal(typed.typed_shots, 1);
});

test('有对白的镜头不拆（避免截断台词）', () => {
  const shots = [make(1, 15, '中景', '她站起来，走到窗边，回头看镜头。', '林薇："够了。"')];
  const out = pace.normalizeRhythm(shots, { pace: 'tight' });
  assert.equal(out.splitCount, 0);
  assert.equal(out.shots.length, 1);
});

test('有对白的镜头超过节奏上限不计入 over-max（对白优先读完）', () => {
  const report = pace.analyzeRhythm([
    make(1, 8, '中景', '她攥紧信纸。', '林薇："这句话必须完整说完。"'),
  ], { maxShotSeconds: 5 });
  assert.equal(report.over_max_shots, 0);
});

test('allowSplit=false 只体检不改数据', () => {
  const shots = [make(1, 15, '中景', '她站起来，走到窗边，回头看镜头。')];
  const out = pace.normalizeRhythm(shots, { pace: 'tight', allowSplit: false });
  assert.equal(out.splitCount, 0);
  assert.equal(out.shots.length, 1);
  assert.equal(out.after.avg_seconds, 15);
});

test('景别归一化覆盖中英写法', () => {
  assert.equal(pace.normalizeShotType('特写'), '特写');
  assert.equal(pace.normalizeShotType('extreme close-up'), '特写');
  assert.equal(pace.normalizeShotType('大远景'), '大远景');
  assert.equal(pace.normalizeShotType('wide shot'), '远景');
  assert.equal(pace.normalizeShotType('medium shot'), '中景');
});
