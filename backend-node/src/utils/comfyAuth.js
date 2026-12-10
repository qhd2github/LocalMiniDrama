'use strict';

/**
 * ComfyUI 产物下载鉴权（图片/视频通用）
 *
 * 实例开启鉴权后 /view 需要 Authorization，缺头会 401 →
 * 产物无法落盘，库里只留远端 URL，前端显示不出来（历史踩坑）。
 *
 * 规则：按产物 URL 的 host 匹配已配置的 ComfyUI 实例，取该实例的 api_key 与自定义头。
 * 不匹配任何实例就不加头（普通图床/CDN 直链不受影响）。
 */
function authHeadersForUrl(db, url) {
  try {
    const host = new URL(String(url)).host;
    const comfy = require('../services/comfyuiClient');
    const rows = db.prepare(
      "SELECT base_url, api_key, settings FROM ai_service_configs WHERE provider = 'comfyui' AND deleted_at IS NULL"
    ).all();
    for (const r of rows) {
      let h = '';
      try { h = new URL(String(r.base_url || '')).host; } catch (_) {}
      if (!h || h !== host) continue;
      let headers = {};
      try {
        const st = r.settings ? (typeof r.settings === 'string' ? JSON.parse(r.settings) : r.settings) : null;
        if (st && st.headers && typeof st.headers === 'object') headers = { ...st.headers };
      } catch (_) {}
      Object.assign(headers, comfy.authHeaders(r.api_key));
      return Object.keys(headers).length ? headers : null;
    }
  } catch (_) {}
  return null;
}

module.exports = { authHeadersForUrl };
