const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const routes = require('../src/routes/productions');
const { ProductionError } = require('../src/services/production/errors');

const noopLog = { info() {}, warn() {}, error() {} };

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function baseService(overrides = {}) {
  return {
    createProduction: () => ({ id: 1, production_id: 1, status: 'running' }),
    listProductions: () => [{ id: 1, production_id: 1, status: 'running' }],
    getProduction: () => ({ id: 1, production_id: 1, status: 'running' }),
    startProduction: () => ({ id: 1, production_id: 1, status: 'running' }),
    approveStep: () => ({ id: 1, production_id: 1, status: 'running' }),
    rejectStep: () => ({ id: 1, production_id: 1, status: 'waiting_approval' }),
    ...overrides,
  };
}

describe('production routes', () => {
  it('creates, lists, gets, runs and approves through the service', () => {
    const calls = [];
    const service = baseService({
      createProduction: (_db, _log, body) => {
        calls.push(['create', body]);
        return { id: 7, production_id: 7, status: 'running' };
      },
      listProductions: () => [{ id: 7, production_id: 7, status: 'running' }],
      getProduction: () => ({ id: 7, production_id: 7, status: 'running' }),
      startProduction: (_db, _log, id) => {
        calls.push(['run', id]);
        return { id: 7, production_id: 7, status: 'running' };
      },
      approveStep: (_db, _log, id, stepKey, body) => {
        calls.push(['approve', id, stepKey, body]);
        return { id: 7, production_id: 7, status: 'running' };
      },
    });
    const handlers = routes({}, noopLog, service);

    const created = mockRes();
    handlers.create({ body: { premise: '梗概' } }, created);
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.success, true);
    assert.equal(created.body.data.id, 7);

    const listed = mockRes();
    handlers.list({ query: {} }, listed);
    assert.equal(listed.body.success, true);
    assert.equal(listed.body.data.items.length, 1);

    const got = mockRes();
    handlers.get({ params: { id: '7' } }, got);
    assert.equal(got.statusCode, 200);
    assert.equal(got.body.data.production_id, 7);

    const ran = mockRes();
    handlers.run({ params: { id: '7' } }, ran);
    assert.equal(ran.body.data.status, 'running');

    const approved = mockRes();
    handlers.approve({
      params: { id: '7', stepKey: 'script' },
      body: { expectedInputHash: 'h1', comment: '可以' },
    }, approved);
    assert.equal(approved.body.success, true);
    assert.deepEqual(calls, [
      ['create', { premise: '梗概' }],
      ['run', '7'],
      ['approve', '7', 'script', { expectedInputHash: 'h1', comment: '可以' }],
    ]);
  });

  it('maps ProductionError to its HTTP status and code', () => {
    const service = baseService({
      createProduction: () => { throw new ProductionError('BAD_REQUEST', '请提供故事梗概', 400); },
    });
    const handlers = routes({}, noopLog, service);
    const created = mockRes();
    handlers.create({ body: {} }, created);
    assert.equal(created.statusCode, 400);
    assert.equal(created.body.success, false);
    assert.equal(created.body.error.code, 'BAD_REQUEST');
    assert.match(created.body.error.message, /故事梗概/);
  });

  it('returns 404 when the production does not exist', () => {
    const service = baseService({ getProduction: () => null });
    const handlers = routes({}, noopLog, service);
    const got = mockRes();
    handlers.get({ params: { id: '999' } }, got);
    assert.equal(got.statusCode, 404);
    assert.equal(got.body.success, false);
  });
});
