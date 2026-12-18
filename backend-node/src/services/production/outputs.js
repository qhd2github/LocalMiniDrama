const { sha256 } = require('./hash');

/**
 * 步骤产出内容指纹。步骤可以定义同步的 getOutputHash(ctx)；
 * 返回 null 表示“当前没有有效输出”，返回字符串或对象则作为指纹。
 */
function computeStepOutputHash(def, ctx) {
  if (!def || typeof def.getOutputHash !== 'function') {
    return { hasHook: false, hash: null };
  }
  const raw = def.getOutputHash(ctx);
  if (raw && typeof raw.then === 'function') {
    throw new Error('步骤的 getOutputHash 必须同步返回，不能返回 Promise');
  }
  if (raw == null) return { hasHook: true, hash: null };
  return { hasHook: true, hash: typeof raw === 'string' ? raw : sha256(raw) };
}

function buildStepArtifact(def, ctx) {
  if (!def || typeof def.buildArtifact !== 'function') {
    return { hasBuilder: false, artifact: undefined };
  }
  const artifact = def.buildArtifact(ctx);
  if (artifact && typeof artifact.then === 'function') {
    throw new Error('步骤的 buildArtifact 必须同步返回，不能返回 Promise');
  }
  return { hasBuilder: true, artifact };
}

module.exports = { computeStepOutputHash, buildStepArtifact };
