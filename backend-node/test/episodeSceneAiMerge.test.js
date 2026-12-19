const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAiNarrativeScenes } = require('../src/services/episodeSceneService');

const AI_RAW = [
  {
    scene_no: 1, title: '街头起意', location: '晋国街头', time: '黄昏',
    characters: ['老贼'], start_line: 1, end_line: 7, summary: '街头起意。',
    content: '老贼在街头看见范家的箱子。',
  },
  {
    scene_no: 2, title: '旧宅发现大钟', location: '范氏旧宅', time: '黄昏',
    characters: ['老贼'], start_line: 9, end_line: 27, summary: '旧宅发现大钟。',
    content: '老贼溜进旧宅，发现青铜大钟。',
  },
  {
    scene_no: 3, title: '砸钟捂耳', location: '范氏旧宅', time: '黄昏',
    characters: ['老贼'], start_line: 29, end_line: 47, summary: '砸钟捂耳。',
    content: '老贼举锤砸钟，随后捂住耳朵继续砸。',
  },
  {
    scene_no: 4, title: '众人围观', location: '范氏旧宅门口', time: '黄昏',
    characters: ['老贼', '旁白'], start_line: 49, end_line: 63, summary: '众人围观。',
    content: '邻居和巡逻兵围在门口。',
  },
];

test('AI 拆场开启同地点同时间合并：第2、3场并为一个场次，标题不串位', () => {
  const scenes = buildAiNarrativeScenes(AI_RAW, true);
  assert.equal(scenes.length, 3);
  assert.deepEqual(scenes.map((s) => s.title), ['街头起意', '旧宅发现大钟', '众人围观']);
  assert.deepEqual(scenes[1].source_scene_numbers, [2, 3]);
  assert.deepEqual(scenes[1].groups.map((g) => g.title), ['旧宅发现大钟', '砸钟捂耳']);
  assert.deepEqual(scenes[1].groups.map((g) => g.group_index), [0, 1]);
  assert.equal(scenes[2].location, '范氏旧宅门口');
});

test('AI 拆场关闭合并时保持原场次数量', () => {
  const scenes = buildAiNarrativeScenes(AI_RAW, false);
  assert.equal(scenes.length, 4);
  assert.deepEqual(scenes.map((s) => s.title), ['街头起意', '旧宅发现大钟', '砸钟捂耳', '众人围观']);
});
