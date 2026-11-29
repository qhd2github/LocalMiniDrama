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

/**
 * http(s)://host → ws(s)://host/ws?clientId=...
 * 注意：ComfyUI 只把 execution_start/progress/executing 推给**提交时用的 client_id**，
 * 所以这里必须复用 submitPrompt 返回的 clientId，否则收不到任何进度事件。
 */
function wsUrlFor(config, clientId) {
  const base = String((config && config.base_url) || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  const wsBase = base.replace(/^http/i, 'ws');
  const id = String(clientId || '').trim() || ('lmd-' + Math.random().toString(36).slice(2, 10));
  return `${wsBase}/ws?clientId=${id}`;
}

/** 每个任务一个 tracker：记录已见节点的 value/max 与当前百分比（单调不回退） */
/**
 * 节点权重：采样最重，其次是解码/编码，加载与保存最轻。
 * 用权重把「节点级进度」换算成整条工作流的百分比，避免 12 步采样跑完仍显示 5%。
 */
const NODE_WEIGHTS = [
  [/(Sampler|KSampler|BasicGuider|SamplerCustom|CFGGuider)/i, 8],
  [/(VAEDecode|VAEEncode|Decode|Encode)/i, 2],
  [/(LatentUpscale|Upscale|ImageScale|Resize)/i, 1],
  [/(SaveImage|VideoOutput|VideoCombine|PreviewImage)/i, 1],
];

function weightOf(classType) {
  const t = String(classType || '');
  for (const [re, w] of NODE_WEIGHTS) if (re.test(t)) return w;
  return 1;
}

/** 节点类型 → 中文阶段名（用于进度文案） */
function stageOf(classType) {
  const t = String(classType || '');
  if (/Sampler|KSampler|Guider/i.test(t)) return '采样';
  if (/Upscale|ImageScale|Resize/i.test(t)) return '放大';
  if (/VAEDecode|Decode/i.test(t)) return '解码';
  if (/VAEEncode|Encode/i.test(t)) return '编码';
  if (/LoadImage|LoadVideo|Loader|CLIP|VAE|UNET/i.test(t)) return '加载';
  if (/SaveImage|VideoOutput|VideoCombine/i.test(t)) return '保存';
  return '';
}

function createTracker(nodeTypes) {
  const types = nodeTypes && typeof nodeTypes === 'object' ? nodeTypes : {};
  return { nodes: new Map(), percent: 0, lastNode: null, types, max: 0, value: 0, stage: '' };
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

  const types = tracker.types || {};
  const weightOfNode = (nodeId) => weightOf(types[String(nodeId)] || '');
  const stageOfNode = (nodeId) => stageOf(types[String(nodeId)] || '');

  let percent = null;
  if (type === 'progress_state' && data.nodes && typeof data.nodes === 'object') {
    // 新版 ComfyUI：一次性给出所有节点的 value/max/state → 按权重算整体进度
    // 分母 = 工作流全部节点权重（提交时记录的 nodeTypes）；消息里只出现部分节点，
    // 若按消息内节点求和，早段（只有 LoadImage + 采样器）会瞬间算成 50%+，体验上就是"一开跑就 95%"。
    const allIds = Object.keys(types);
    let totalWeight = 0;
    if (allIds.length) {
      for (const id of allIds) totalWeight += weightOf(id ? types[id] : '');
    }
    let doneWeight = 0;
    let running = null;
    for (const [nodeId, node] of Object.entries(data.nodes)) {
      const w = weightOfNode(nodeId);
      if (!allIds.length) totalWeight += w;
      const state = String((node && node.state) || '');
      const v = NUM(node && node.value);
      const m = NUM(node && node.max);
      const frac = m > 0 ? Math.min(1, v / m) : 0;
      if (state === 'finished') doneWeight += w;
      else if (state === 'running') {
        doneWeight += w * frac;
        running = { nodeId, value: v, max: m };
      } else if (!state && m > 0) {
        // 旧版本不带 state：按 value/max 近似（保持向后兼容）
        doneWeight += w * frac;
        if (v < m) running = running || { nodeId, value: v, max: m };
      }
    }
    if (totalWeight > 0 && doneWeight > 0) {
      percent = (doneWeight / totalWeight) * 100;
      tracker.stage = running ? stageOfNode(running.nodeId) : '';
      tracker.step = running && running.max > 0 ? { value: Math.round(running.value), max: Math.round(running.max) } : null;
      if (running) tracker.lastNode = running.nodeId;
    }
  } else if (type === 'progress') {
    // 旧版：只报当前节点步数 → 用「已完成节点的权重 + 当前节点按比例的权重」
    const nodeId = String(data.node == null ? '' : data.node);
    const v = NUM(data.value);
    const m = NUM(data.max);
    if (m > 0) {
      tracker.nodes.set(nodeId, { value: Math.min(v, m), max: m });
      if (nodeId) tracker.lastNode = nodeId;
      let done = 0;
      let total = 0;
      const allIds = Object.keys(types);
      for (const [id, it] of tracker.nodes.entries()) {
        done += weightOfNode(id) * (it.max > 0 ? it.value / it.max : 0);
      }
      if (allIds.length) {
        for (const id of allIds) total += weightOf(id ? types[id] : '');
      } else {
        for (const id of tracker.nodes.keys()) total += weightOfNode(id);
      }
      if (total > 0) percent = (done / total) * 100;
      tracker.stage = stageOfNode(nodeId);
      tracker.step = { value: v, max: m };
    }
  } else if (type === 'executing') {
    const nodeId = data.node == null ? '' : String(data.node);
    if (nodeId && nodeId !== 'null') {
      tracker.lastNode = nodeId;
      const st = stageOfNode(nodeId);
      if (st) tracker.stage = st;
    }
    return null;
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
  let clientId = String(opts.clientId || '').trim();
  let nodeTypes = opts.nodeTypes || null;
  if ((!clientId || !nodeTypes) && opts.resolveSubmitMeta !== false) {
    try {
      const meta = require('./comfyuiClient').getSubmitMeta(promptId);
      if (meta) {
        if (!clientId) clientId = meta.clientId;
        if (!nodeTypes) nodeTypes = meta.nodes;
      }
    } catch (_) {}
  }
  const url = wsUrlFor(config, clientId);
  if (!Impl || !url || !promptId) {
    if (log && typeof log.info === 'function') {
      log.info('[ComfyUI进度] 当前环境不支持 WebSocket，退回按耗时估算', { prompt_id: promptId || null });
    }
    return noop;
  }

  const tracker = createTracker(nodeTypes);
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
        opts.onPercent({
          percent,
          node: tracker.lastNode,
          type: msg.type,
          stage: tracker.stage || '',
          step: tracker.step || null,
        });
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
