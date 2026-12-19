const response = require('../response');
const productionService = require('../services/productionService');

function sendError(res, err) {
  if (err && err.name === 'ProductionError' && err.status) {
    return response.error(res, err.status, err.code || 'BAD_REQUEST', err.message, err.details);
  }
  return response.internalError(res, err && err.message);
}

function routes(db, log, service = productionService) {
  return {
    create(req, res) {
      try {
        const production = service.createProduction(db, log, req.body || {});
        response.created(res, production);
      } catch (err) {
        sendError(res, err);
      }
    },
    list(req, res) {
      try {
        const items = service.listProductions(db, req.query || {});
        response.success(res, { items });
      } catch (err) {
        sendError(res, err);
      }
    },
    get(req, res) {
      try {
        const production = service.getProduction(db, req.params.id);
        if (!production) return response.notFound(res, '制片单不存在');
        response.success(res, production);
      } catch (err) {
        sendError(res, err);
      }
    },
    run(req, res) {
      try {
        const production = service.startProduction(db, log, req.params.id);
        response.success(res, production);
      } catch (err) {
        sendError(res, err);
      }
    },
    approve(req, res) {
      try {
        const production = service.approveStep(db, log, req.params.id, req.params.stepKey, req.body || {});
        response.success(res, production);
      } catch (err) {
        sendError(res, err);
      }
    },
    reject(req, res) {
      try {
        const production = service.rejectStep(db, log, req.params.id, req.params.stepKey, req.body || {});
        response.success(res, production);
      } catch (err) {
        sendError(res, err);
      }
    },
  };
}

module.exports = routes;
