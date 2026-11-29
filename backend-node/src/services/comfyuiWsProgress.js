'use strict';

/**
 * ComfyUI WebSocket 节点级进度（比时间爬坡准）
 *
 * ComfyUI 的 `/ws` 会广播执行事件（按 prompt_id 区分，clientId 只影响预览图分发）：
 * - `progress`        { value, max, node, prompt_id }      ← 旧版逐步进度
 * - `progress_state`  { nodes: { id: { value, max } } }    ← 新版全局进度（0.3.30+）
 * - `execution_start` / `executing` / `execution_success` / `execution_error`
 *
 * 这里只负责「把事件换算成 0~100 的百分比」，写库与节流在 `comfyuiProgress` 里做。
 *
 * 兼容性：优先用 Node 22+ 的全局 WebSocket；否则尝试 `ws` 包；都没有时返回 no-op，
 * 调用方自动退回「按耗时估算」，不影响生成。
 */

const NUM = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const MAX_PERCENT = 95; // 成功前封顶，避免提前显示 100%

function clampPercent(value) {
  const n = Math.round(NUM(value));
  if (n < 0) return 0;
  if (n > MAX_PERCENT) return MAX_PERCENT;
  return n;
}

function getWebSocketImpl() {
  if (typeof WebSocket === 'function') return WebSocket;
  try {
    // 可选依赖：没装时退回时间估算
    // eslint-disable-next-line global-require
    return require('ws');
  } catch (_) {
    return null;
  }
}

/** http(s)://host → ws(s)://host/ws?clientId=... */
function wsUrlFor(config) {
  const base = String((config && config.base_url) || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  const wsBase = base.replace(/^http/i, 'ws');
  const clientId = 'lmd-' + Math.random().toString(36).slice(2, 10);
  return `${wsBase}/ws?clientId=${clientId}`;
}

/** 每个任务一个 tracker：记录已见节点的 value/max 与当前百分比（单调不回退） */
function createTracker() {
  return { nodes: new Map(), percent: 0, lastNode: null };
}

/**
 * 把一条 WS 消息换算成百分比（不修改调用方以外的任何状态）。
 * @returns {number|null} 新的百分比；与当前相同或无关消息返回 null
 */
function applyWsMessage(tracker, msg, promptId) {
  if (!tracker || !msg || typeof msg !== 'object') return null;
  const type = String(msg.type || '');
  const data = msg.data && typeof msg.data === 'object' ? msg.data : {};
  const pid = data.prompt_id != null ? data.prompt_id : msg.prompt_id;
  if (pid != null && promptId != null && String(pid) !== String(promptId)) return null;

  let percent = null;
  if (type === 'progress_state' && data.nodes && typeof data.nodes === 'object') {
    let value = 0;
    let max = 0;
    for (const node of Object.values(data.nodes)) {
      const v = NUM(node && node.value);
      const m = NUM(node && node.max);
      if (m > 0) {
        value += Math.min(v, m);
        max += m;
      }
    }
    if (max > 0) percent = (value / max) * 100;
  } else if (type === 'progress') {
    const v = NUM(data.value);
    const m = NUM(data.max);
    const node = String(data.node == null ? '' : data.node);
    if (m > 0) {
      tracker.nodes.set(node, { value: Math.min(v, m), max: m });
      if (node) tracker.lastNode = node;
      let value = 0;
      let total = 0;
      for (const it of tracker.nodes.values()) {
        value += it.value;
        total += it.max;
      }
      if (total > 0) percent = (value / total) * 100;
    }
  } else if (type === 'execution_start') {
    return tracker.percent > 0 ? null : 1;
  } else if (type === 'execution_error' || type === 'execution_interrupted' || type === 'execution_success') {
    return null;
  }

  if (percent == null) return null;
  const next = Math.max(tracker.percent, clampPercent(percent));
  if (next <= tracker.percent) return null;
  tracker.percent = next;
  return next;
}

/**
 * 监听某个 prompt 的执行进度（best-effort，不影响主流程）。
 *
 * @param {object} config AI 配置（需 base_url / api_key / settings）
 * @param {string} promptId
 * @param {{onPercent?:Function, log?:object, timeoutMs?:number, WebSocketImpl?:Function}} opts
 * @returns {{ stop: Function, supported: boolean }}
 */
function startPromptProgressWatch(config, promptId, opts = {}) {
  const log = opts.log || null;
  const Impl = opts.WebSocketImpl !== undefined ? opts.WebSocketImpl : getWebSocketImpl();
  const noop = { stop() {}, supported: false };
  const url = wsUrlFor(config);
  if (!Impl || !url || !promptId) {
    if (log && typeof log.info === 'function') {
      log.info('[ComfyUI进度] 当前环境不支持 WebSocket，退回按耗时估算', { prompt_id: promptId || null });
    }
    return noop;
  }

  const tracker = createTracker();
  let stopped = false;
  let ws = null;
  let timer = null;

  const cleanup = () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      if (ws && typeof ws.close === 'function') ws.close();
    } catch (_) {}
    ws = null;
  };

  const handleRaw = (raw) => {
    if (stopped) return;
    let text = raw;
    if (typeof raw !== 'string') {
      // ws 包给的是 Buffer；二进制帧是预览图，直接忽略
      if (raw && raw.data !== undefined) text = raw.data; // 某些实现的 event 包装
      if (typeof text !== 'string') {
        try {
          text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        } catch (_) {
          return;
        }
      }
    }
    if (!text || text[0] !== '{') return; // 二进制预览帧
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (_) {
      return;
    }
    const percent = applyWsMessage(tracker, msg, promptId);
    if (percent != null && typeof opts.onPercent === 'function') {
      try {
        opts.onPercent({ percent, node: tracker.lastNode, type: msg.type });
      } catch (_) {}
    }
    const type = String((msg && msg.type) || '');
    if (type === 'execution_success' || type === 'execution_error' || type === 'execution_interrupted') {
      cleanup();
    }
  };

  try {
    ws = new Impl(url);
  } catch (e) {
    if (log && typeof log.warn === 'function') log.warn('[ComfyUI进度] WebSocket 连接失败', { error: e.message });
    return noop;
  }

  if (typeof ws.on === 'function') {
    ws.on('message', handleRaw);
    ws.on('error', () => cleanup());
    ws.on('close', () => cleanup());
  } else if (typeof ws.addEventListener === 'function') {
    ws.addEventListener('message', (evt) => handleRaw(evt && evt.data !== undefined ? evt.data : evt));
    ws.addEventListener('error', () => cleanup());
    ws.addEventListener('close', () => cleanup());
  }

  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 30 * 60 * 1000;
  timer = setTimeout(cleanup, timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();

  return { stop: cleanup, supported: true };
}

module.exports = {
  MAX_PERCENT,
  clampPercent,
  getWebSocketImpl,
  wsUrlFor,
  createTracker,
  applyWsMessage,
  startPromptProgressWatch,
};
