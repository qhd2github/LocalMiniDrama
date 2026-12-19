const crypto = require('crypto');

/**
 * 步骤输入指纹：对象按 JSON 序列化后取 sha256。
 * 调用方需要注意对象字段顺序稳定，否则相同内容会被误判为变化。
 */
function sha256(value) {
  const input = typeof value === 'string' ? value : JSON.stringify(value);
  return crypto.createHash('sha256').update(input || '').digest('hex');
}

module.exports = { sha256 };
