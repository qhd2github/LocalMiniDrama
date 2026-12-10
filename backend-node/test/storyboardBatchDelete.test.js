'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const storyboardService = require('../src/services/storyboardService');
const storyboardRoutes = require('../src/routes/storyboards');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };

function makeRes() {
  return {
    statusCode: null,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.payload = body; return this; },
  };
}

function call(body, deletedIds = []) {
  const original = storyboardService.deleteStoryboard;
  storyboardService.deleteStoryboard = (_db, _log, id) => {
    if (deletedIds.includes(Number(id))) return false;
    return true;
  };
  try {
    const routes = storyboardRoutes({ prepare: () => ({ get: () => null }) }, noopLog);
    const res = makeRes();
    routes.batchDelete({ body }, res);
    return res;
  } finally {
    storyboardService.deleteStoryboard = original;
  }
}

test('batchDelete：去重、过滤非法 id，并返回删除条数', () => {
  const res = call({ ids: [1, 2, 2, '3', 'x', null, -5] }, [2]);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.success, true);
  assert.deepEqual(res.payload.data, { requested: 3, deleted: 2 });
});

test('batchDelete：空 / 超过 500 条直接拒绝', () => {
  assert.equal(call({ ids: [] }).statusCode, 400);
  assert.equal(call({}).statusCode, 400);
  assert.equal(call({ ids: Array.from({ length: 501 }, (_, i) => i + 1) }).statusCode, 400);
});
