const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const wsProgress = require('../src/services/comfyuiWsProgress');

const noopLog = { info() {}, warn() {}, error() {}, debug() {} };

describe('comfyuiWsProgress.wsUrlFor', () => {
  it('http → ws，https → wss，并带 clientId', () => {
    const a = wsProgress.wsUrlFor({ base_url: 'http://127.0.0.1:8188' });
    assert.match(a, /^ws:\/\/127\.0\.0\.1:8188\/ws\?clientId=/);
    const b = wsProgress.wsUrlFor({ base_url: 'https://pod.compshare.cn/' });
    assert.match(b, /^wss:\/\/pod\.compshare\.cn\/ws\?clientId=/);
    assert.equal(wsProgress.wsUrlFor({}), '');
  });
});

describe('comfyuiWsProgress.applyWsMessage', () => {
  it('progress 事件换算为百分比', () => {
    const tracker = wsProgress.createTracker();
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'progress', data: { value: 5, max: 20, node: '3' } }, 'p1'), 25);
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'progress', data: { value: 10, max: 20, node: '3' } }, 'p1'), 50);
  });

  it('多节点时百分比单调不回退（第二个采样器从 0 开始也不会倒退）', () => {
    const tracker = wsProgress.createTracker();
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'progress', data: { value: 20, max: 20, node: 'a' } }, 'p1'), 95);
    // 第二个节点开始：总进度 21/40 = 52% < 95%，不能回退
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'progress', data: { value: 1, max: 20, node: 'b' } }, 'p1'), null);
    assert.equal(tracker.percent, 95);
  });

  it('progress_state 用全局 nodes 汇总（更准）', () => {
    const tracker = wsProgress.createTracker();
    const msg = {
      type: 'progress_state',
      data: { prompt_id: 'p1', nodes: { a: { value: 5, max: 10 }, b: { value: 0, max: 10 }, c: { value: 0, max: 0 } } },
    };
    assert.equal(wsProgress.applyWsMessage(tracker, msg, 'p1'), 25);
  });

  it('过滤其它 prompt_id 的消息', () => {
    const tracker = wsProgress.createTracker();
    const msg = { type: 'progress', data: { value: 5, max: 10, node: '3', prompt_id: 'other' } };
    assert.equal(wsProgress.applyWsMessage(tracker, msg, 'p1'), null);
  });

  it('execution_start 在首帧给 1%，结束事件不再涨', () => {
    const tracker = wsProgress.createTracker();
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'execution_start', data: { prompt_id: 'p1' } }, 'p1'), 1);
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'execution_success', data: { prompt_id: 'p1' } }, 'p1'), null);
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'execution_error', data: {} }, 'p1'), null);
  });

  it('无效消息返回 null', () => {
    const tracker = wsProgress.createTracker();
    assert.equal(wsProgress.applyWsMessage(tracker, null, 'p1'), null);
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'status' }, 'p1'), null);
    assert.equal(wsProgress.applyWsMessage(tracker, { type: 'progress', data: { value: 1, max: 0 } }, 'p1'), null);
  });
});

describe('comfyuiWsProgress.startPromptProgressWatch', () => {
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      this.closed = false;
      FakeWebSocket.instances.push(this);
    }
    on(event, fn) {
      this.listeners[event] = fn;
    }
    close() {
      this.closed = true;
    }
    emit(event, payload) {
      if (this.listeners[event]) this.listeners[event](payload);
    }
  }
  FakeWebSocket.instances = [];

  it('从 WS 消息里回调递增的百分比', () => {
    FakeWebSocket.instances = [];
    const seen = [];
    const watch = wsProgress.startPromptProgressWatch(
      { base_url: 'http://127.0.0.1:8188' },
      'p1',
      { onPercent: (p) => seen.push(p.percent), WebSocketImpl: FakeWebSocket, log: noopLog }
    );
    assert.equal(watch.supported, true);
    const ws = FakeWebSocket.instances[0];
    assert.match(ws.url, /\/ws\?clientId=/);
    ws.emit('message', JSON.stringify({ type: 'execution_start', data: { prompt_id: 'p1' } }));
    ws.emit('message', JSON.stringify({ type: 'progress', data: { value: 5, max: 20, node: '3', prompt_id: 'p1' } }));
    ws.emit('message', JSON.stringify({ type: 'progress', data: { value: 15, max: 20, node: '3', prompt_id: 'p1' } }));
    ws.emit('message', Buffer.from('binary-preview'));
    assert.deepEqual(seen, [1, 25, 75]);
    watch.stop();
    assert.equal(ws.closed, true);
  });

  it('execution_success 后自动关闭连接', () => {
    FakeWebSocket.instances = [];
    wsProgress.startPromptProgressWatch({ base_url: 'http://x' }, 'p2', {
      onPercent: () => {},
      WebSocketImpl: FakeWebSocket,
      log: noopLog,
    });
    const ws = FakeWebSocket.instances[0];
    ws.emit('message', JSON.stringify({ type: 'execution_success', data: { prompt_id: 'p2' } }));
    assert.equal(ws.closed, true);
  });

  it('运行环境不支持 WebSocket 时返回 supported=false 且不抛错', () => {
    const watch = wsProgress.startPromptProgressWatch({ base_url: 'http://x' }, 'p3', {
      WebSocketImpl: null,
      log: noopLog,
    });
    assert.equal(watch.supported, false);
    assert.doesNotThrow(() => watch.stop());
  });

  it('缺少 promptId 或 base_url 时也是 no-op', () => {
    assert.equal(wsProgress.startPromptProgressWatch({ base_url: 'http://x' }, '', { WebSocketImpl: FakeWebSocket }).supported, false);
    assert.equal(wsProgress.startPromptProgressWatch({}, 'p', { WebSocketImpl: FakeWebSocket }).supported, false);
  });
});
