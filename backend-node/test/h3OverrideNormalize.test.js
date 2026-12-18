'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeH3OverrideText } = require('../src/services/videoClient');

test('H3 覆盖是六段可读文本时，提交前转成六段 JSON', () => {
  const readable = [
    'subject_definitions:',
    '<Picture 1> is the layout reference.',
    '<Subject 2> is the courtyard.',
    '',
    'summary:',
    '[reference generation] a 5-second clip.',
    '',
    'retention_analysis:',
    '<Picture 1> (layout reference): fully_preserved.',
    '',
    'detailed_description:',
    'A static shot.',
    'The bell stays in place.',
    '',
    'overall_soundscape:',
    'A bell rings out. No voices.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const out = normalizeH3OverrideText(readable);
  const json = JSON.parse(out);
  assert.deepEqual(Object.keys(json), [
    'subject_definitions',
    'summary',
    'retention_analysis',
    'detailed_description',
    'overall_soundscape',
    'non_diegetic_music',
  ]);
  assert.match(json.subject_definitions, /<Subject 2> is the courtyard\./);
  assert.match(json.detailed_description, /The bell stays in place\./);
  assert.equal(json.non_diegetic_music, 'N/A');
});

test('H3 覆盖已经是 JSON 时原样提交', () => {
  const json = JSON.stringify({ subject_definitions: 'x', summary: 'y' });
  assert.equal(normalizeH3OverrideText(json), json);
});

test('base 三字段可读覆盖也能转成 JSON', () => {
  const readable = [
    'integrated_multimodal_description: A static shot of the courtyard.',
    '',
    'overall_soundscape: Wind. No voices.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const json = JSON.parse(normalizeH3OverrideText(readable));
  assert.equal(json.integrated_multimodal_description, 'A static shot of the courtyard.');
  assert.equal(json.overall_soundscape, 'Wind. No voices.');
  assert.equal(json.non_diegetic_music, 'N/A');
});

test('空覆盖与无法解析的文本保持原样', () => {
  assert.equal(normalizeH3OverrideText(''), '');
  assert.equal(normalizeH3OverrideText('  '), '');
  assert.equal(normalizeH3OverrideText('not a structured prompt'), 'not a structured prompt');
});
