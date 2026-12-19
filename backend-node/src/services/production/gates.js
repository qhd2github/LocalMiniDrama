/**
 * 步骤审批门：config.gates[stepKey] 覆盖步骤默认值。
 * 只有显式配置为 review 才需要人工确认，其余一律自动通过。
 */
function resolveGateMode(config, stepDef) {
  const gates = config && typeof config.gates === 'object' && config.gates ? config.gates : {};
  const configured = gates[stepDef.key];
  const mode = configured == null ? (stepDef.gate || 'auto') : configured;
  return mode === 'review' ? 'review' : 'auto';
}

module.exports = { resolveGateMode };
