const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const parser = require('../src/services/episodeSceneParser');

const SCRIPT = `场1 【夜】·范家破院
人物：阿溜、大黄

△ 阿溜溜进院子，盯上大钟。
阿溜：背不走？砸！

场2 【夜】·范家破院
人物：阿溜、大黄、更夫

△ 阿溜想砸钟，但双手捂着耳朵，拿不了锤。

场3 【夜】·范家破院
人物：阿溜、大黄、更夫

△ 大钟落地，把阿溜扣在里面。
阿溜：总算安全了。
`;

describe('叙事场次解析', () => {
  it('解析剧本场号、地点、时间与人物', () => {
    const raw = parser.parseHeadingScript(SCRIPT);
    assert.equal(raw.length, 3);
    assert.deepEqual(raw.map((s) => s.scene_no), [1, 2, 3]);
    assert.deepEqual(raw.map((s) => s.location), ['范家破院', '范家破院', '范家破院']);
    assert.deepEqual(raw.map((s) => s.time), ['夜', '夜', '夜']);
    assert.deepEqual(raw[0].characters, ['阿溜', '大黄']);
    assert.equal(raw[0].start_line, 1);
    assert.equal(raw[2].end_line, 17);
  });

  it('支持【日】·【地点】格式和中文场号', () => {
    assert.deepEqual(parser.parseSceneMeta('【日】·【月面环形山废弃基地】'), {
      time: '日',
      location: '月面环形山废弃基地',
      raw: '【日】·【月面环形山废弃基地】',
    });
    const parsed = parser.parseSceneHeadingLine('第一场 【夜】·破庙正殿');
    assert.equal(parsed.sceneNo, 1);
    assert.equal(parsed.time, '夜');
    assert.equal(parsed.location, '破庙正殿');
    const parsed2 = parser.parseSceneHeadingLine('第2场 夜 内 县衙后宅');
    assert.equal(parsed2.sceneNo, 2);
    assert.equal(parsed2.time, '夜');
    assert.equal(parsed2.location, '县衙后宅');
  });

  it('同地点同时间连续场合并成一个叙事场次，并保留原场号为镜组', () => {
    const raw = parser.parseHeadingScript(SCRIPT);
    const scenes = parser.buildNarrativeScenes(raw, { mergeSamePlaceTime: true });
    assert.equal(scenes.length, 1);
    assert.deepEqual(scenes[0].source_scene_numbers, [1, 2, 3]);
    assert.deepEqual(scenes[0].characters, ['阿溜', '大黄', '更夫']);
    assert.equal(scenes[0].groups.length, 3);
    assert.deepEqual(scenes[0].groups.map((g) => g.group_index), [0, 1, 2]);
    assert.deepEqual(scenes[0].groups.map((g) => g.source_scene_numbers), [[1], [2], [3]]);
    assert.equal(scenes[0].groups[1].title, '原场2');
  });

  it('关闭合并时按原场号保留三场', () => {
    const raw = parser.parseHeadingScript(SCRIPT);
    const scenes = parser.buildNarrativeScenes(raw, { mergeSamePlaceTime: false });
    assert.equal(scenes.length, 3);
    assert.deepEqual(scenes.map((s) => s.groups.length), [1, 1, 1]);
  });

  it('下一场开头出现明确时间跳转词时不再合并', () => {
    const script = `场1 【夜】·范家破院
人物：阿溜
△ 阿溜溜进院子。
场2 【夜】·范家破院
人物：阿溜
△ 片刻后，阿溜又回到院子里。
`;
    const raw = parser.parseHeadingScript(script);
    const scenes = parser.buildNarrativeScenes(raw, { mergeSamePlaceTime: true });
    assert.equal(scenes.length, 2);
  });

  it('无场号时校验 AI 拆场结果的行覆盖', () => {
    const script = `第一段。
第二段。
第三段。`;
    const ok = parser.normalizeAiSceneResult({
      scenes: [
        { scene_no: 1, title: '甲', location: '院内', time: '夜', characters: ['阿溜'], start_line: 1, end_line: 2 },
        { scene_no: 2, title: '乙', location: '院外', time: '夜', characters: [], start_line: 3, end_line: 3 },
      ],
    }, script);
    assert.equal(ok.ok, true);
    assert.equal(ok.scenes.length, 2);
    assert.equal(ok.scenes[0].content, '第一段。\n第二段。');

    const missing = parser.normalizeAiSceneResult({
      scenes: [
        { scene_no: 1, title: '甲', location: '院内', time: '夜', start_line: 1, end_line: 1 },
      ],
    }, script);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /遗漏/);

    const overlap = parser.normalizeAiSceneResult({
      scenes: [
        { start_line: 1, end_line: 2 },
        { start_line: 2, end_line: 3 },
      ],
    }, script);
    assert.equal(overlap.ok, false);
    assert.match(overlap.error, /重叠/);
  });

  it('无场号兜底可以生成整集一场', () => {
    const scene = parser.buildSingleFallbackScene('人物：阿溜\n阿溜：走。', '测试集');
    assert.equal(scene.scene_no, 1);
    assert.equal(scene.title, '测试集');
    assert.deepEqual(scene.characters, ['阿溜']);
    assert.equal(scene.groups.length, 1);
  });
});
