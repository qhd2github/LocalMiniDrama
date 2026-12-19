const { createScriptStep } = require('./steps/script');
const { createAssetsStep } = require('./steps/assets');
const { createStoryboardStep } = require('./steps/storyboard');

/**
 * 步骤顺序即流水线顺序。新增环节只在这里追加一个工厂。
 * 每个工厂返回的步骤对象遵循同一契约：key / label / gate / getInputHash / run。
 */
const STEP_FACTORIES = [
  createScriptStep,
  createAssetsStep,
  createStoryboardStep,
];

function buildRegistry() {
  return STEP_FACTORIES.map((factory) => factory());
}

let defaultRegistry = null;

function getDefaultRegistry() {
  if (!defaultRegistry) defaultRegistry = buildRegistry();
  return defaultRegistry;
}

module.exports = { buildRegistry, getDefaultRegistry };
