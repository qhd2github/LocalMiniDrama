const test = require('node:test');
const assert = require('node:assert/strict');
const { repairH3SubjectRefs } = require('../src/services/videoClient');
const h3 = require('../src/services/h3UniversalPrompt');

const defs = [
  "<Picture 1> is the previous shot's layout reference (the last frame of its video when available).",
  '<Subject 2> is the environment/location in <Picture 2> (范家破院).',
  '<Subject 3> is the person in <Picture 3> (阿溜).',
  '<Subject 4> is the object in <Picture 4> (大木锤).',
].join('\n');

test('英文化把参考图写成 <Subject N> 时规范回 <Picture N>，不因标签写法回退中文', () => {
  const draft = '[Shot 1] <Subject 3> (S1) says, <d>[Chinese] 背不走？砸！</d> while <Picture 4> is beside <Picture 2>.';
  const rewritten = '[Shot 1] <Subject 3> (S1) says, <d>[Chinese] 背不走？砸！</d> while <Subject 4> is beside <Picture 2>.';
  const res = repairH3SubjectRefs(draft, rewritten, { subjectDefinitions: defs });
  assert.equal(res.bad.length, 0);
  assert.match(res.body, /<Subject 3> \(S1\) says/);
  assert.match(res.body, /<Picture 4> is beside <Picture 2>/);
  assert.equal(res.repaired, 1);
});

test('<Subject N> from <Picture M> 仍然修回 <Picture M>', () => {
  const draft = '[Shot 1] plain body with <Picture 2>.';
  const rewritten = '[Shot 1] <Subject 5> from <Picture 5> walks in.';
  const res = repairH3SubjectRefs(draft, rewritten, { subjectDefinitions: defs });
  assert.equal(res.bad.length, 0);
  assert.match(res.body, /<Picture 5> walks in/);
  assert.equal(res.repaired, 1);
});

test('超出参考图范围的 <Subject N> 仍判失败（不能瞎猜图片）', () => {
  const draft = '[Shot 1] plain body with <Picture 2>.';
  const rewritten = '[Shot 1] <Subject 9> appears.';
  const res = repairH3SubjectRefs(draft, rewritten, { subjectDefinitions: defs });
  assert.deepEqual(res.bad, ['9']);
  assert.match(res.body, /<Subject 9> appears/);
  assert.equal(res.repaired, 0);
});

test('没有 subject_definitions 时不放行未授权的 <Subject N>', () => {
  const res = repairH3SubjectRefs('nothing here', '<Subject 2> appears.');
  assert.deepEqual(res.bad, ['2']);
});

test('无对白时必须 No voices，即使音效文案误带了「只念台词」约束也要纠正', () => {
  const out = h3.withVoiceDirection(
    'Only the listed dialogue is voiced; no additional narration or voiceover. A door creaks.',
    false
  );
  assert.match(out, /A door creaks\./);
  assert.match(out, /No voices\./);
  assert.doesNotMatch(out, /Only the listed dialogue is voiced/);
});

test('有对白时移除 No voices 并强制「只念台词」约束', () => {
  const out = h3.withVoiceDirection('Wind in the trees. No voices.', true);
  assert.match(out, /Wind in the trees\./);
  assert.doesNotMatch(out, /No voices/);
  assert.match(out, /Only the listed dialogue is voiced; no additional narration or voiceover\./);
});
