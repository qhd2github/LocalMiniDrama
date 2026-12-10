'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const characterLibraryService = require('../src/services/characterLibraryService');

/** 造一个只有 comfy_workflows 的最小库，用于测试「首图该用哪个工作流」 */
function makeDb(workflows) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE comfy_workflows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT,
    workflow_json TEXT,
    bindings TEXT,
    deleted_at TEXT
  )`);
  const stmt = db.prepare('INSERT INTO comfy_workflows (name, kind, workflow_json, bindings) VALUES (?, ?, ?, ?)');
  for (const w of workflows) {
    stmt.run(w.name, 'image', '{}', w.bindings ? JSON.stringify(w.bindings) : '{}');
  }
  return db;
}

const REF_WORKFLOW = { name: 'D19-Flux2Klein9B超强一致换装', bindings: { reference_images: [{ node: '17', input: 'image' }, { node: '23', input: 'image' }] } };
const T2I_WORKFLOW = { name: 'T01-Krea2文生图超强写实质感', bindings: { positive: { node: '51', input: 'text' } } };
const SDXL_WORKFLOW = { name: 'juggernaut-xl-t2i', bindings: { positive: { node: '6', input: 'text' } } };

test('首图：用户选的就是纯文生图 → 直接用', () => {
  const db = makeDb([REF_WORKFLOW, T2I_WORKFLOW]);
  const picked = characterLibraryService.pickTextToImageWorkflow(db, T2I_WORKFLOW.name);
  assert.equal(picked, T2I_WORKFLOW.name);
  db.close();
});

test('首图：用户选的是换装（需要参考图）→ 自动换成纯文生图', () => {
  const db = makeDb([REF_WORKFLOW, T2I_WORKFLOW]);
  const picked = characterLibraryService.pickTextToImageWorkflow(db, REF_WORKFLOW.name);
  assert.equal(picked, T2I_WORKFLOW.name);
  db.close();
});

test('首图：优先 Krea2，没有则退 juggernaut', () => {
  const onlySdxl = makeDb([REF_WORKFLOW, SDXL_WORKFLOW]);
  assert.equal(characterLibraryService.pickTextToImageWorkflow(onlySdxl, ''), SDXL_WORKFLOW.name);
  onlySdxl.close();
});

test('首图：没有任何纯文生图工作流 → 返回 null（上层给出可读错误）', () => {
  const db = makeDb([REF_WORKFLOW]);
  assert.equal(characterLibraryService.pickTextToImageWorkflow(db, REF_WORKFLOW.name), null);
  db.close();
});

// ── 角色参考图固定工作流（2026-12-09）：参考图是全片一致性的源头，不允许换 ──
test('参考图：即使用户选了别的工作流，也固定用 T01', () => {
  const db = makeDb([REF_WORKFLOW, T2I_WORKFLOW, SDXL_WORKFLOW]);
  assert.equal(characterLibraryService.resolveCharacterReferenceWorkflow(db, SDXL_WORKFLOW.name), T2I_WORKFLOW.name);
  assert.equal(characterLibraryService.resolveCharacterReferenceWorkflow(db, REF_WORKFLOW.name), T2I_WORKFLOW.name);
  assert.equal(characterLibraryService.resolveCharacterReferenceWorkflow(db, undefined), T2I_WORKFLOW.name);
  db.close();
});

test('参考图：实例上没有 T01 时退回通用纯文生图', () => {
  const db = makeDb([REF_WORKFLOW, SDXL_WORKFLOW]);
  assert.equal(characterLibraryService.resolveCharacterReferenceWorkflow(db, undefined), SDXL_WORKFLOW.name);
  db.close();
});

test('定妆照描述：新单段描述可用，旧三视图分区描述被忽略', () => {
  const ok = '男性，四十岁，眉骨突出，狭长眼型，鼻梁挺直，深青官袍交领右衽。';
  assert.equal(characterLibraryService.pickReferenceDescription(ok), ok);
  assert.equal(characterLibraryService.pickReferenceDescription('【FRONT VIEW｜正面全身】\n深青官袍'), '');
  assert.equal(characterLibraryService.pickReferenceDescription(''), '');
  assert.equal(characterLibraryService.pickReferenceDescription(null), '');
});
