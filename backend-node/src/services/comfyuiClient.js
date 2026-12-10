'use strict';

/**
 * ComfyUI 原生协议客户端（C1）。
 *
 * 覆盖：/system_stats、/object_info、/upload/image、/prompt、/history、/queue、/view
 * 设计约束：
 * - base_url 只在这里使用；任何返回值都不携带 host（P1 地址无关）
 * - 所有产物 URL 一律用当前实例 host 重拼（P4）
 * - 错误分类化，便于上层给出可读提示（G7）
 */

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 1000;
const OBJECT_INFO_TTL_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 5000;

class ComfyUIError extends Error {
  /**
   * @param {string} message
   * @param {'invalid_config'|'unreachable'|'unauthorized'|'http_error'|'invalid_response'|'missing_node'|'missing_model'|'execution_error'|'queue_timeout'} kind
   * @param {object} [details]
   */
  constructor(message, kind = 'http_error', details = {}) {
    super(message);
    this.name = 'ComfyUIError';
    this.kind = kind;
    this.details = details || {};
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseSettings(config) {
  const raw = config && config.settings;
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const out = JSON.parse(raw);
    return out && typeof out === 'object' ? out : {};
  } catch (_) {
    return {};
  }
}

/** 归一化 base_url：去尾斜杠；容忍误填的 OpenAI 风格 /v1 */
function normalizeBaseUrl(config) {
  const raw = String((config && config.base_url) || '').trim();
  if (!raw) throw new ComfyUIError('ComfyUI 地址未填写（AI 配置 → base_url）', 'invalid_config');
  let base = raw.replace(/\/+$/, '');
  if (/\/v1$/i.test(base)) base = base.slice(0, -3).replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new ComfyUIError('ComfyUI 地址需以 http:// 或 https:// 开头', 'invalid_config');
  return base;
}

function resolveTimeout(config, opts) {
  const settings = parseSettings(config);
  const fromOpts = Number(opts && opts.timeoutMs);
  if (Number.isFinite(fromOpts) && fromOpts > 0) return fromOpts;
  const fromSettings = Number(settings.request_timeout_ms);
  if (Number.isFinite(fromSettings) && fromSettings > 0) return fromSettings;
  return DEFAULT_TIMEOUT_MS;
}

/**
 * 鉴权凭据 → Authorization 头。
 * ComfyUI 新版/插件（ComfyUI-Login、MSS-Login 等）常见两种：
 * - API Token → `Bearer <token>`
 * - 用户名密码 → `Basic base64(user:pass)`（填成 `user:pass` 即可）
 * 两种都传：先写 Basic 再按需覆盖，避免用户纠结填哪种。
 */
function authHeaders(apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) return {};
  if (/^bearer\s+/i.test(key)) return { Authorization: key.replace(/^bearer\s+/i, 'Bearer ') };
  if (/^basic\s+/i.test(key)) return { Authorization: key.replace(/^basic\s+/i, 'Basic ') };
  if (key.includes(':')) return { Authorization: 'Basic ' + Buffer.from(key, 'utf8').toString('base64') };
  return { Authorization: 'Bearer ' + key };
}

function buildHeaders(config, init, settings) {
  const headers = { ...(settings.headers && typeof settings.headers === 'object' ? settings.headers : {}) };
  Object.assign(headers, authHeaders(config && config.api_key));
  const hasBody = init && init.body != null;
  const bodyIsString = hasBody && typeof init.body === 'string';
  if (bodyIsString && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

function parseJsonSafe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/**
 * 统一 HTTP 调用。
 * @returns {Promise<{ status: number, ok: boolean, text: string, json: any, url: string }>}
 */
async function comfyFetch(config, endpointPath, init = {}, opts = {}) {
  const base = normalizeBaseUrl(config);
  const settings = parseSettings(config);
  const fetchImpl = (opts && opts.fetchImpl) || global.fetch;
  if (typeof fetchImpl !== 'function') throw new ComfyUIError('当前运行环境不支持 fetch', 'invalid_config');
  const url = base + endpointPath;
  const timeoutMs = resolveTimeout(config, opts);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, timeoutMs)) : null;
  const headers = buildHeaders(config, init, settings);
  let res;
  try {
    res = await fetchImpl(url, {
      ...init,
      headers: { ...headers, ...((init && init.headers) || {}) },
      signal: controller ? controller.signal : undefined,
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    const aborted = e && (e.name === 'AbortError' || /aborted/i.test(e.message || ''));
    throw new ComfyUIError(
      aborted ? `ComfyUI 请求超时（${timeoutMs}ms）: ${url}` : `无法连接 ComfyUI（${url}）: ${e.message}`,
      aborted ? 'queue_timeout' : 'unreachable',
      { url }
    );
  }
  let text = '';
  try {
    text = await res.text();
  } catch (_) {
    text = '';
  }
  if (timer) clearTimeout(timer);
  return { status: res.status || 0, ok: !!res.ok, text, json: parseJsonSafe(text), url };
}

function assertAuthorized(out) {
  if (out.status === 401 || out.status === 403) {
    throw new ComfyUIError('ComfyUI 鉴权失败（检查 API Key / 反向代理鉴权头）', 'unauthorized', { status: out.status });
  }
}

/**
 * 把响应体压成可读的一行：反代/WAF 的 404 页面是整页 HTML，直接抛给用户只会看到一堆标签。
 */
function summarizeErrorBody(text, status) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (/^\s*<(!doctype|html|head|body)/i.test(raw) || /<title>[^<]*<\/title>/i.test(raw)) {
    const title = (raw.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
    const hint =
      status === 404
        ? '返回 404 页面：实例地址可能已失效或 ComfyUI 未启动（请到「AI 配置 → 一键接入 ComfyUI」核对地址）'
        : status === 413
          ? '前置代理拒绝了大文件（413），请放开上传体积限制'
          : '返回的是 HTML 页面而不是 ComfyUI 接口响应';
    return `[${title ? title.trim() + ' · ' : ''}${hint}]`;
  }
  return raw.slice(0, 300);
}

function httpError(out, label) {
  const body = summarizeErrorBody(out.text, out.status);
  return new ComfyUIError(`${label}失败（HTTP ${out.status}）${body ? ' - ' + body : ''}`, 'http_error', {
    status: out.status,
    body,
  });
}

// ─────────────────────────────── 基础信息 ───────────────────────────────

function summarizeSystemStats(data) {
  const raw = data && typeof data === 'object' ? data : {};
  const system = raw.system && typeof raw.system === 'object' ? raw.system : {};
  const device = Array.isArray(raw.devices) && raw.devices[0] && typeof raw.devices[0] === 'object' ? raw.devices[0] : {};
  return {
    comfyui_version: system.comfyui_version || raw.comfyui_version || '',
    python_version: system.python_version || system.python_version_string || '',
    os: system.os || system.platform || '',
    device: device.name || device.type || '',
    vram_total: device.vram_total == null ? null : Number(device.vram_total),
    vram_free: device.vram_free == null ? null : Number(device.vram_free),
  };
}

async function systemStats(config, opts = {}) {
  const out = await comfyFetch(config, '/system_stats', { method: 'GET' }, { ...opts, timeoutMs: opts.timeoutMs || PROBE_TIMEOUT_MS });
  assertAuthorized(out);
  if (!out.ok) throw httpError(out, '读取 /system_stats');
  if (!out.json) throw new ComfyUIError('/system_stats 返回非 JSON（地址可能不是 ComfyUI）', 'invalid_response');
  return summarizeSystemStats(out.json);
}

const objectInfoCache = new Map();

async function objectInfo(config, opts = {}) {
  const key = normalizeBaseUrl(config);
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const ttl = Number.isFinite(Number(opts.ttlMs)) ? Number(opts.ttlMs) : OBJECT_INFO_TTL_MS;
  const hit = objectInfoCache.get(key);
  if (!opts.noCache && hit && hit.expires > now) return hit.data;
  const out = await comfyFetch(config, '/object_info', { method: 'GET' }, { timeoutMs: 60000, ...opts });
  assertAuthorized(out);
  if (!out.ok) throw httpError(out, '读取 /object_info');
  if (!out.json || typeof out.json !== 'object') {
    throw new ComfyUIError('/object_info 返回格式异常', 'invalid_response');
  }
  objectInfoCache.set(key, { expires: now + ttl, data: out.json });
  return out.json;
}

function clearObjectInfoCache(baseUrl) {
  if (baseUrl == null) {
    objectInfoCache.clear();
    return;
  }
  objectInfoCache.delete(String(baseUrl).replace(/\/+$/, ''));
}

// ─────────────────────────────── 上传 / 提交 / 轮询 ───────────────────────────────

async function uploadImage(config, { buffer, filename, mimeType } = {}, opts = {}) {
  if (!buffer || !buffer.length) throw new ComfyUIError('参考图为空，无法上传', 'invalid_config');
  if (typeof FormData !== 'function' || typeof Blob !== 'function') {
    throw new ComfyUIError('当前运行环境不支持 multipart 上传', 'invalid_config');
  }
  const name = String(filename || 'lmd_ref.png');
  const form = new FormData();
  form.append('image', new Blob([buffer], { type: mimeType || 'image/png' }), name);
  form.append('overwrite', 'true');
  const out = await comfyFetch(config, '/upload/image', { method: 'POST', body: form }, opts);
  assertAuthorized(out);
  if (!out.ok) throw httpError(out, '上传参考图');
  const data = out.json || {};
  if (!data.name) throw new ComfyUIError('上传参考图后未返回文件名', 'invalid_response');
  return { name: String(data.name), subfolder: String(data.subfolder || ''), type: String(data.type || 'input') };
}

function classifySubmitError(body, text) {
  const json = body && typeof body === 'object' ? body : null;
  const nodeErrors = json && json.node_errors && typeof json.node_errors === 'object' ? json.node_errors : null;
  const messages = [];
  if (nodeErrors) {
    for (const [nodeId, err] of Object.entries(nodeErrors)) {
      const list = err && Array.isArray(err.errors) ? err.errors : [];
      for (const item of list) {
        // ComfyUI 把「哪个输入、什么值、可选值是什么」放在 details 里，message 只是「Value not in list」
        const msg = String((item && item.message) || '').trim();
        const more = String((item && item.details) || '').trim();
        const detail = (msg && more && more !== msg ? `${msg}: ${more}` : msg || more).slice(0, 400);
        messages.push(`节点 ${nodeId}${err.class_type ? `(${err.class_type})` : ''}: ${detail}`);
      }
      if (list.length === 0 && err && err.class_type) messages.push(`节点 ${nodeId}(${err.class_type}) 校验失败`);
    }
  }
  const generic =
    (json && json.error && (json.error.message || json.error.type || json.error)) ||
    (json && (json.message || json.detail)) ||
    (text ? String(text).slice(0, 300) : '');
  // HTML（反代/WAF 页面）不直接展示
  const genericSafe = text ? summarizeErrorBody(text) : '';
  const message = messages.length > 0 ? messages.join('; ') : String(genericSafe || generic || '提交工作流失败');
  const kind = /not found|does not exist|missing|invalid class/i.test(message)
    ? 'missing_node'
    : /model|checkpoint|lora/i.test(message)
      ? 'missing_model'
      : 'http_error';
  return new ComfyUIError(message, kind, { body: json });
}

const SUBMIT_META_MAX = 80;
const submitMetaByPrompt = new Map();

function rememberSubmitMeta(promptId, clientId, prompt) {
  const nodes = {};
  for (const [id, node] of Object.entries(prompt || {})) {
    nodes[id] = String((node && node.class_type) || '');
  }
  submitMetaByPrompt.set(String(promptId), { clientId, nodes, at: Date.now() });
  if (submitMetaByPrompt.size > SUBMIT_META_MAX) {
    const oldest = [...submitMetaByPrompt.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) submitMetaByPrompt.delete(oldest[0]);
  }
}

/** 取提交时用的 clientId 与节点类型（供 WS 进度用） */
function getSubmitMeta(promptId) {
  const m = submitMetaByPrompt.get(String(promptId || ''));
  return m ? { clientId: m.clientId, nodes: m.nodes } : null;
}

function forgetSubmitMeta(promptId) {
  submitMetaByPrompt.delete(String(promptId || ''));
}

async function submitPrompt(config, prompt, opts = {}) {
  if (!prompt || typeof prompt !== 'object') throw new ComfyUIError('prompt 不能为空', 'invalid_config');
  const clientId = opts.clientId || 'lmd-' + Math.random().toString(36).slice(2, 10);
  const body = JSON.stringify({ prompt, client_id: clientId });
  const out = await comfyFetch(config, '/prompt', { method: 'POST', body }, opts);
  assertAuthorized(out);
  if (!out.ok) throw classifySubmitError(out.json, out.text);
  const promptId = out.json && out.json.prompt_id;
  if (!promptId) throw new ComfyUIError('ComfyUI 未返回 prompt_id', 'invalid_response', { body: out.json });
  // 记录 clientId 与节点类型：ComfyUI 只把执行事件推给「提交时用的 client_id」，
  // 进度条必须用同一个 id 连 /ws，否则永远收不到 progress 事件（之前的百分比一直不动就是这原因）。
  rememberSubmitMeta(String(promptId), clientId, prompt);
  return {
    prompt_id: String(promptId),
    client_id: clientId,
    number: out.json.number == null ? null : out.json.number,
    node_errors: out.json.node_errors || null,
  };
}

async function getHistory(config, promptId, opts = {}) {
  const id = String(promptId || '').trim();
  if (!id) throw new ComfyUIError('prompt_id 不能为空', 'invalid_config');
  const out = await comfyFetch(config, `/history/${encodeURIComponent(id)}`, { method: 'GET' }, opts);
  assertAuthorized(out);
  if (!out.ok) throw httpError(out, '查询生成结果');
  const data = out.json;
  if (!data || typeof data !== 'object') return null;
  if (data[id]) return data[id];
  const keys = Object.keys(data);
  if (keys.length === 1 && data[keys[0]]) return data[keys[0]];
  return null;
}

async function getQueue(config, opts = {}) {
  const out = await comfyFetch(config, '/queue', { method: 'GET' }, opts);
  assertAuthorized(out);
  if (!out.ok) throw httpError(out, '查询队列');
  const data = out.json || {};
  const running = Array.isArray(data.queue_running) ? data.queue_running : [];
  const pending = Array.isArray(data.queue_pending) ? data.queue_pending : [];
  return { running: running.length, pending: pending.length, raw: { running, pending } };
}

async function cancelPrompt(config, promptId, opts = {}) {
  const id = String(promptId || '').trim();
  if (!id) throw new ComfyUIError('prompt_id 不能为空', 'invalid_config');
  const results = { deleted: false, interrupted: false };
  const del = await comfyFetch(
    config,
    '/queue',
    { method: 'POST', body: JSON.stringify({ delete: [id] }) },
    opts
  );
  assertAuthorized(del);
  results.deleted = del.ok;
  try {
    const stop = await comfyFetch(config, '/interrupt', { method: 'POST', body: '{}' }, opts);
    results.interrupted = stop.ok;
  } catch (_) {
    /* 中断是 best-effort */
  }
  return results;
}

function completionStatus(entry) {
  if (!entry || typeof entry !== 'object') return 'pending';
  const status = entry.status && typeof entry.status === 'object' ? entry.status : {};
  const messages = Array.isArray(status.messages) ? status.messages : [];
  const failed = messages.some((m) => Array.isArray(m) && (m[0] === 'execution_error' || m[0] === 'execution_interrupted'));
  if (failed) return 'error';
  if (status.completed === true) return 'success';
  if (status.status_str && /success|completed/i.test(String(status.status_str))) return 'success';
  if (status.status_str && /error/i.test(String(status.status_str))) return 'error';
  if (entry.outputs && Object.keys(entry.outputs).length > 0 && !status.status_str) return 'success';
  return 'pending';
}

function executionErrorMessage(entry) {
  const messages = (entry && entry.status && Array.isArray(entry.status.messages)) ? entry.status.messages : [];
  for (const m of messages) {
    if (!Array.isArray(m) || m.length < 2) continue;
    const type = m[0];
    const payload = m[1] && typeof m[1] === 'object' ? m[1] : {};
    if (type === 'execution_error') {
      const node = payload.node_type ? `[${payload.node_type}] ` : '';
      return node + (payload.exception_message || payload.exception_type || 'ComfyUI 节点执行失败');
    }
    if (type === 'execution_interrupted') return 'ComfyUI 任务被中断';
  }
  return '';
}

async function waitForPrompt(config, promptId, opts = {}) {
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Number(opts.timeoutMs)
    : resolveTimeout(config, opts);
  const intervalMs = Number.isFinite(Number(opts.intervalMs)) && Number(opts.intervalMs) > 0
    ? Number(opts.intervalMs)
    : DEFAULT_POLL_INTERVAL_MS;
  const started = Date.now();
  for (;;) {
    const entry = await getHistory(config, promptId, { ...opts, timeoutMs: Math.min(30000, timeoutMs) });
    const state = completionStatus(entry);
    if (state === 'success') return entry;
    if (state === 'error') {
      throw new ComfyUIError(executionErrorMessage(entry) || 'ComfyUI 执行失败', 'execution_error', { entry });
    }
    const elapsed = Date.now() - started;
    if (elapsed > timeoutMs) {
      throw new ComfyUIError(`ComfyUI 生成超时（${Math.round(timeoutMs / 1000)}s），任务可能仍在队列中`, 'queue_timeout', {
        prompt_id: String(promptId),
      });
    }
    if (typeof opts.onTick === 'function') {
      try {
        opts.onTick({ elapsed, entry, prompt_id: String(promptId) });
      } catch (_) {
        /* ignore */
      }
    }
    await sleep(intervalMs);
  }
}

// ─────────────────────────────── 产物 ───────────────────────────────

const OUTPUT_KEYS_BY_KIND = {
  image: ['images', 'image'],
  video: ['videos', 'gifs', 'video'],
  audio: ['audio', 'audios'],
};

/**
 * 从 /history 条目里提取产物文件（不含 host，只有 filename/subfolder/type）。
 */
const VIDEO_FILE_EXT = /\.(mp4|webm|mov|mkv|m4v)$/i;

function collectOutputFiles(entry, { kind = 'image', outputNodes = null } = {}) {
  const outputs = entry && entry.outputs && typeof entry.outputs === 'object' ? entry.outputs : {};
  const nodeIds = Array.isArray(outputNodes) && outputNodes.length > 0
    ? outputNodes.map(String)
    : Object.keys(outputs);
  const wanted = OUTPUT_KEYS_BY_KIND[kind] || OUTPUT_KEYS_BY_KIND.image;
  // 视频工作流常见两种输出：videos/gifs 键，或 images 键里放 mp4（meta kind=video，如 ZealmanVideoOutput）
  const keys = kind === 'video'
    ? Array.from(new Set([...wanted, 'images']))
    : wanted;
  const files = [];
  for (const nodeId of nodeIds) {
    const output = outputs[nodeId];
    if (!output || typeof output !== 'object') continue;
    for (const key of keys) {
      const list = output[key];
      if (!Array.isArray(list)) continue;
      for (const file of list) {
        if (!file || !file.filename) continue;
        const filename = String(file.filename);
        const looksVideo = VIDEO_FILE_EXT.test(filename) || (file.metadata && String(file.metadata.kind) === 'video');
        // images 键按扩展名/meta 过滤，避免把静帧当视频；图片模式反向跳过视频文件
        if (key === 'images') {
          if (kind === 'video' && !looksVideo) continue;
          if (kind !== 'video' && looksVideo) continue;
        }
        files.push({
          filename,
          subfolder: String(file.subfolder || ''),
          type: String(file.type || 'output'),
          output_key: key,
          node_id: nodeId,
          animated: !!file.animated || (key === 'images' && looksVideo),
          metadata: file.metadata || null,
        });
      }
    }
  }
  return files;
}

/** 解析 /view URL 或 {filename,subfolder,type}，用于换地址后重拼（P4） */
function parseViewFile(input) {
  if (!input) return null;
  if (typeof input === 'string') {
    try {
      const u = new URL(input, 'http://comfy.local');
      const filename = u.searchParams.get('filename');
      if (!filename) return null;
      return {
        filename,
        subfolder: u.searchParams.get('subfolder') || '',
        type: u.searchParams.get('type') || 'output',
      };
    } catch (_) {
      return null;
    }
  }
  if (typeof input === 'object' && input.filename) {
    return {
      filename: String(input.filename),
      subfolder: String(input.subfolder || ''),
      type: String(input.type || 'output'),
    };
  }
  return null;
}

function viewUrl(config, file) {
  const parsed = parseViewFile(file);
  if (!parsed) throw new ComfyUIError('产物缺少 filename，无法拼装 /view 地址', 'invalid_response');
  const base = normalizeBaseUrl(config);
  const params = new URLSearchParams({
    filename: parsed.filename,
    subfolder: parsed.subfolder,
    type: parsed.type,
  });
  return `${base}/view?${params.toString()}`;
}

async function downloadOutput(config, file, opts = {}) {
  const parsed = parseViewFile(file);
  if (!parsed) throw new ComfyUIError('产物缺少 filename，无法下载', 'invalid_response');
  const url = viewUrl(config, parsed);
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') throw new ComfyUIError('当前运行环境不支持 fetch', 'invalid_config');
  const settings = parseSettings(config);
  const headers = { ...(settings.headers && typeof settings.headers === 'object' ? settings.headers : {}) };
  Object.assign(headers, authHeaders(config && config.api_key));
  const res = await fetchImpl(url, { method: 'GET', headers });
  if (!res || !res.ok) {
    throw new ComfyUIError(`下载 ComfyUI 产物失败（HTTP ${res ? res.status : '?'}）`, 'http_error', { url });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  const contentType = (res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || '';
  return { buffer, contentType, filename: parsed.filename, url };
}

module.exports = {
  authHeaders,
  buildHeaders,
  getSubmitMeta,
  forgetSubmitMeta,
  ComfyUIError,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_POLL_INTERVAL_MS,
  parseSettings,
  normalizeBaseUrl,
  comfyFetch,
  summarizeSystemStats,
  systemStats,
  objectInfo,
  clearObjectInfoCache,
  uploadImage,
  submitPrompt,
  getHistory,
  getQueue,
  cancelPrompt,
  completionStatus,
  executionErrorMessage,
  waitForPrompt,
  collectOutputFiles,
  parseViewFile,
  viewUrl,
  downloadOutput,
};
