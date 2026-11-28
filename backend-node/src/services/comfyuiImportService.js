'use strict';

/**
 * 从 ComfyUI 实例导入「已保存的工作流」。
 *
 * ComfyUI 用户目录（/userdata?dir=workflows）里保存的是 **UI 格式**（nodes/links），
 * 而 /prompt 需要 **API 格式**（class_type + inputs），因此这里实现一个
 * 「graphToPrompt」等价转换：
 * - 虚拟节点：Reroute / PrimitiveNode / Note / MarkdownNote / Label / SetNode / GetNode
 * - 节点状态：mode=2（静音，视为不可用）、mode=4（bypass，按类型透传）
 * - 控件值：按 node.inputs（含 widget 标记）或 /object_info 的 spec 顺序对齐 widgets_values，
 *   并跳过 seed 的 control_after_generate 与上传控件的附加枚举值
 * - 子图（definitions.subgraphs / workflow>）暂不支持，直接跳过并给出原因
 *
 * 转换后做静态校验（类是否存在、必填输入是否齐全、链接是否悬空、模型文件是否在枚举里），
 * 只导入通过校验的工作流，并自动推断 positive/negative/width/height/seed 绑定与输出节点。
 */

const comfyClient = require('./comfyuiClient');
const workflowStore = require('./comfyuiWorkflow');

const VIRTUAL_TYPES = new Set([
  'Reroute',
  'PrimitiveNode',
  'Note',
  'MarkdownNote',
  'Label (rgthree)',
  'Fast Groups Bypasser (rgthree)',
  'Fast Groups Muter (rgthree)',
  'Fast Bypasser (rgthree)',
  'Fast Muter (rgthree)',
  'SetNode',
  'GetNode',
  'easy setNode',
  'easy getNode',
  'Bookmark (rgthree)',
  'Anything Everywhere',
  'Anything Everywhere?',
  'Anything Everywhere3',
]);
/** 只用于组织/显示、不参与执行的节点 */
const DISPLAY_ONLY = new Set(['Note', 'MarkdownNote', 'Label (rgthree)', 'Bookmark (rgthree)']);

const MODEL_INPUT_NAMES_ANALYZE = new Set([
  'ckpt_name', 'lora_name', 'unet_name', 'vae_name', 'control_net_name', 'upscale_model',
  'clip_name', 'clip_name1', 'clip_name2', 'style_model_name', 'clip_vision', 'sam_model_name',
]);
const CONTROL_VALUES = new Set(['fixed', 'increment', 'decrement', 'randomize', 'fixed(seed)']);
const UPLOAD_KINDS = new Set(['image', 'mask', 'video', 'audio', 'latent', 'image_mask']);
const SEED_NAMES = /^(seed|noise_seed)$/i;
/** 纯 UI 控件，API 不需要 */
const UI_ONLY_WIDGETS = new Set([
  'upload', 'preview', 'videopreview', 'audiopreview', 'audioUI', 'media_files', 'control_after_generate',
]);
/** object_info 里缺失但属于纯 UI/工具类的节点，可跳过（且其输出未被使用） */
const UTILITY_NODE_PATTERN = /(note|label|display|show|bookmark|mute|bypass|fast groups|repeater|reroute|any switch \(rgthree\))/i;

const IMAGE_LATENT_CLASSES = new Set([
  'EmptyLatentImage',
  'EmptySD3LatentImage',
  'EmptyFlux2LatentImage',
  'EmptyLatentImageSDXL',
  'EmptyLatentImageSD3',
]);
const SAMPLER_CLASSES = new Set(['KSampler', 'KSamplerAdvanced', 'SamplerCustomAdvanced', 'RandomNoise']);
const IMAGE_OUTPUT_CLASSES = new Set(['SaveImage', 'SaveAnimatedWEBP', 'SaveAnimatedPNG']);
const VIDEO_OUTPUT_CLASSES = new Set(['SaveVideo', 'VHS_VideoCombine', 'SaveWEBM', 'VHS_SaveVideo', 'SaveVideoUI']);
const UPSCALE_OUTPUT_HINT = /upscale|放大|超分/i;

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeLinks(links) {
  const map = new Map();
  for (const link of links || []) {
    if (Array.isArray(link)) {
      const [id, originId, originSlot, targetId, targetSlot] = link;
      map.set(String(id), { origin_id: originId, origin_slot: originSlot, target_id: targetId, target_slot: targetSlot });
    } else if (link && typeof link === 'object' && link.id != null) {
      map.set(String(link.id), {
        origin_id: link.origin_id,
        origin_slot: link.origin_slot,
        target_id: link.target_id,
        target_slot: link.target_slot,
      });
    }
  }
  return map;
}

function isWidgetSpec(spec) {
  if (!spec) return false;
  const t = spec[0];
  if (Array.isArray(t)) return true;
  if (typeof t !== 'string') return false;
  const upper = t.toUpperCase();
  if (['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO'].includes(upper)) return true;
  return /UPLOAD$/.test(upper);
}

function orderedSpecs(info) {
  if (!info || !info.input) return [];
  const out = [];
  for (const [name, spec] of Object.entries(info.input.required || {})) out.push({ name, spec, required: true });
  for (const [name, spec] of Object.entries(info.input.optional || {})) out.push({ name, spec, required: false });
  return out;
}

/**
 * UI 工作流 → API prompt。
 * @returns {{ ok: true, prompt: object, stats: object } | { ok: false, reason: string }}
 */
function convertUiWorkflow(uiWorkflow, objectInfo) {
  if (!uiWorkflow || !Array.isArray(uiWorkflow.nodes)) {
    return { ok: false, reason: '不是 UI 格式工作流（缺少 nodes 数组）' };
  }
  // 子图定义（ComfyUI 新版 definitions.subgraphs）：按 id 索引，支持嵌套
  const defs = new Map();
  for (const sg of (uiWorkflow.definitions && uiWorkflow.definitions.subgraphs) || []) {
    if (sg && sg.id) defs.set(String(sg.id), sg);
  }

  const normalizeLinkList = (links) => {
    const map = new Map();
    for (const link of links || []) {
      if (Array.isArray(link)) {
        const [id, originId, originSlot, targetId, targetSlot] = link;
        map.set(String(id), { id, origin_id: originId, origin_slot: originSlot, target_id: targetId, target_slot: targetSlot });
      } else if (link && typeof link === 'object' && link.id != null) {
        map.set(String(link.id), {
          id: link.id,
          origin_id: link.origin_id,
          origin_slot: link.origin_slot,
          target_id: link.target_id,
          target_slot: link.target_slot,
          type: link.type,
        });
      }
    }
    return map;
  };

  const warnings = [];
  const problems = [];

  // ── 作用域：顶层 + 每个子图实例（含嵌套）──
  const scopes = [];
  const buildScope = (graph, prefix, instanceNode, parentScope) => {
    const scope = {
      graph,
      nodes: Array.isArray(graph.nodes) ? graph.nodes : [],
      linkById: normalizeLinkList(graph.links),
      byId: new Map(),
      setMap: new Map(),
      childScopes: new Map(),
      prefix: prefix || '',
      instance: instanceNode || null,
      parentScope: parentScope || null,
      defInputs: Array.isArray(graph.inputs) ? graph.inputs : [],
      inputProxyId: graph.inputNode && graph.inputNode.id != null ? String(graph.inputNode.id) : null,
      outputProxyId: graph.outputNode && graph.outputNode.id != null ? String(graph.outputNode.id) : null,
    };
    for (const n of scope.nodes) {
      if (!n || n.id == null) continue;
      scope.byId.set(String(n.id), n);
      if (n.type === 'SetNode' || n.type === 'easy setNode') {
        const name = Array.isArray(n.widgets_values) ? n.widgets_values[0] : null;
        if (name != null) scope.setMap.set(String(name), n);
      }
    }
    scopes.push(scope);
    for (const n of scope.nodes) {
      if (n && n.id != null && defs.has(String(n.type))) {
        scope.childScopes.set(String(n.id), buildScope(defs.get(String(n.type)), `${scope.prefix}${n.id}:`, n, scope));
      }
    }
    return scope;
  };
  buildScope(uiWorkflow, '', null, null);

  /**
   * 子图实例某个输入槽的「字面量」值。
   * 关键：实例的 widgets_values 是**按子图定义 inputs 顺序**排列的（不是按实例 inputs 顺序），
   * 所以直接用 slot 索引；实例 inputs 只包含被提升/连接的那部分输入。
   */
  const instanceInputLiteral = (scope, slot) => {
    const inst = scope.instance;
    if (!inst) return undefined;
    const values = Array.isArray(inst.widgets_values) ? inst.widgets_values : null;
    if (!values) return undefined;
    if (values.length >= (scope.defInputs.length || 0)) return values[slot];
    // 老格式兜底：按实例 inputs 里的 widget 计数
    const inputs = Array.isArray(inst.inputs) ? inst.inputs : [];
    let widgetIdx = 0;
    for (let i = 0; i < slot && i < inputs.length; i += 1) {
      if (inputs[i] && inputs[i].widget) widgetIdx += 1;
    }
    return values[widgetIdx];
  };

  const resolveLink = (scope, linkId, depth = 0) => {
    if (depth > 40) return { kind: 'error', reason: '链接解析层数过深（可能存在环路）' };
    const link = scope.linkById.get(String(linkId));
    if (!link) return { kind: 'error', reason: `链接 ${linkId} 不存在` };
    return resolveOutput(scope, link.origin_id, link.origin_slot, depth + 1);
  };

  const resolveOutput = (scope, nodeId, slot, depth = 0) => {
    if (depth > 40) return { kind: 'error', reason: '链接解析层数过深' };
    const idStr = String(nodeId);

    // 子图输入代理：映射到实例对应输入（外连线或字面量）
    if (scope.inputProxyId != null && idStr === scope.inputProxyId) {
      const inst = scope.instance;
      if (!inst) return { kind: 'error', reason: '顶层出现子图输入代理' };
      const defInput = scope.defInputs[slot] || null;
      const instInputs = Array.isArray(inst.inputs) ? inst.inputs : [];
      // 注意：实例 inputs 的顺序与子图定义 inputs 顺序可能不同，按 name 匹配
      const byName = defInput && defInput.name != null
        ? instInputs.find((i) => i && i.name === defInput.name && (defInput.type == null || i.type === defInput.type))
        : null;
      const inp = byName || instInputs[slot];
      if (inp && inp.link != null) return resolveLink(scope.parentScope, inp.link, depth + 1);
      return { kind: 'value', value: instanceInputLiteral(scope, slot) };
    }
    if (scope.outputProxyId != null && idStr === scope.outputProxyId) {
      return { kind: 'error', reason: '子图输出代理不应被直接引用' };
    }

    const node = scope.byId.get(idStr);
    if (!node) return { kind: 'error', reason: `节点 ${nodeId} 不存在` };
    const type = node.type;

    // 嵌套子图实例：从子图输出代理回溯到内部产出节点
    if (defs.has(String(type))) {
      const child = scope.childScopes.get(idStr);
      const def = defs.get(String(type));
      const outProxy = def.outputNode && def.outputNode.id != null ? String(def.outputNode.id) : null;
      if (!child || outProxy == null) return { kind: 'error', reason: `子图 ${type} 缺少输出定义` };
      let producer = null;
      for (const link of child.linkById.values()) {
        if (String(link.target_id) === outProxy && Number(link.target_slot) === Number(slot)) {
          producer = link;
          break;
        }
      }
      if (!producer) return { kind: 'error', reason: `子图 ${type} 的输出 ${slot} 未连接` };
      return resolveOutput(child, producer.origin_id, producer.origin_slot, depth + 1);
    }

    if (DISPLAY_ONLY.has(type)) return { kind: 'error', reason: `节点 ${nodeId}(${type}) 不产生输出` };
    if (type === 'Reroute') {
      const linkId = node.inputs && node.inputs[0] && node.inputs[0].link;
      if (linkId == null) return { kind: 'error', reason: `Reroute ${nodeId} 没有输入` };
      return resolveLink(scope, linkId, depth + 1);
    }
    if (type === 'GetNode' || type === 'easy getNode') {
      const varName = Array.isArray(node.widgets_values) ? node.widgets_values[0] : null;
      const setNode = varName == null ? null : scope.setMap.get(String(varName));
      if (!setNode) return { kind: 'error', reason: `GetNode 引用了未定义的变量「${varName}」` };
      const linkId = setNode.inputs && setNode.inputs[0] && setNode.inputs[0].link;
      if (linkId == null) return { kind: 'error', reason: `SetNode「${varName}」没有输入` };
      return resolveLink(scope, linkId, depth + 1);
    }
    if (type === 'PrimitiveNode') {
      const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
      return values.length > 0 ? { kind: 'value', value: values[0] } : { kind: 'error', reason: `PrimitiveNode ${nodeId} 没有值` };
    }
    if (node.mode === 2) return { kind: 'error', reason: `节点 ${nodeId}(${type}) 被静音` };
    if (VIRTUAL_TYPES.has(type)) return { kind: 'omit', reason: `节点 ${nodeId}(${type}) 不产生可用输出` };
    if (node.mode === 4) {
      const wanted = node.outputs && node.outputs[slot] ? node.outputs[slot].type : null;
      const inputs = Array.isArray(node.inputs) ? node.inputs : [];
      let picked = inputs[slot] && inputs[slot].type === wanted ? inputs[slot] : null;
      if (!picked) picked = inputs.find((i) => i && i.type === wanted && i.link != null) || null;
      if (!picked || picked.link == null) return { kind: 'omit', reason: `bypass 节点 ${nodeId}(${type}) 无可透传输入` };
      return resolveLink(scope, picked.link, depth + 1);
    }
    return { kind: 'ref', ref: [`${scope.prefix}${idStr}`, slot] };
  };

  // ── 逐作用域输出节点 ──
  const prompt = {};
  let widgetDrift = 0;
  for (const scope of scopes) {
    for (const node of scope.nodes) {
      if (!node || !node.type) continue;
      const idStr = String(node.id);
      if (scope.inputProxyId != null && idStr === scope.inputProxyId) continue;
      if (scope.outputProxyId != null && idStr === scope.outputProxyId) continue;
      const type = node.type;
      if (defs.has(String(type))) continue; // 子图实例：由内部作用域展开
      if (DISPLAY_ONLY.has(type)) continue;
      if (type === 'Reroute' || type === 'PrimitiveNode' || type === 'SetNode' || type === 'GetNode') continue;
      if (type === 'easy setNode' || type === 'easy getNode') continue;
      if (/repeater/i.test(type)) continue;
      if (type === 'Fast Groups Bypasser (rgthree)' || type === 'Fast Groups Muter (rgthree)') continue;
      if (VIRTUAL_TYPES.has(type)) continue;
      if (node.mode === 2 || node.mode === 4) continue;

      const info = objectInfo[type];
      if (!info) {
        const hasUsedOutput = (node.outputs || []).some((o) => Array.isArray(o.links) && o.links.length > 0);
        if (/repeater/i.test(String(type)) || (!hasUsedOutput && UTILITY_NODE_PATTERN.test(String(type)))) {
          warnings.push(`跳过工具类节点 ${node.id}(${type})`);
          continue;
        }
        problems.push(`缺少节点类型 ${type}（节点 ${scope.prefix}${node.id}）`);
        continue;
      }

      const specByName = new Map(orderedSpecs(info).map((s) => [s.name, s]));
      const gaps = [];
      const inputs = {};
      const nodeInputs = Array.isArray(node.inputs) ? node.inputs : [];
      const widgetInputs = nodeInputs.filter((i) => i && i.widget);
      const linkInputs = new Map();
      for (const i of nodeInputs) {
        if (i && i.name != null && i.link != null) linkInputs.set(i.name, i);
      }
      const values = node.widgets_values;
      const valueArr = Array.isArray(values) ? values : null;
      const valueObj = values && !Array.isArray(values) && typeof values === 'object' ? values : null;
      let wi = 0;
      const consumeNext = () => {
        if (!valueArr) return undefined;
        const v = valueArr[wi];
        wi += 1;
        return v;
      };
      const recordWidget = (name, value) => {
        if (value !== undefined) {
          inputs[name] = value;
          return true;
        }
        const spec = specByName.get(name);
        const def = spec && spec[1] ? spec[1].default : undefined;
        if (def !== undefined) {
          inputs[name] = def;
          return true;
        }
        const specType = spec ? String(spec[0] || '').toUpperCase() : '';
        if (/UPLOAD$/.test(specType) || UI_ONLY_WIDGETS.has(name)) return false;
        const options = spec && Array.isArray(spec[0]) ? spec[0] : null;
        const isModelFile = MODEL_INPUT_NAMES_ANALYZE.has(name);
        if (options && options.length > 0 && !isModelFile) {
          inputs[name] = options[0];
          gaps.push(name);
          return true;
        }
        gaps.push(name);
        return false;
      };

      // 1) 链接型输入（含穿过子图代理的）
      for (const [name, input] of linkInputs) {
        const resolved = resolveLink(scope, input.link);
        if (resolved.kind === 'ref') inputs[name] = resolved.ref;
        else if (resolved.kind === 'value') inputs[name] = resolved.value;
        else if (resolved.kind === 'omit') {
          const spec = specByName.get(name);
          const optional = !spec || !spec.required || (spec[1] && spec[1].default !== undefined);
          if (!optional) problems.push(`节点 ${scope.prefix}${node.id}(${type}) 输入 ${name}: ${resolved.reason}`);
          else warnings.push(`节点 ${scope.prefix}${node.id}(${type}) 输入 ${name} 已省略（${resolved.reason}）`);
        } else problems.push(`节点 ${scope.prefix}${node.id}(${type}) 输入 ${name}: ${resolved.reason}`);
      }

      // 2) 控件值
      if (valueObj) {
        for (const [name, v] of Object.entries(valueObj)) inputs[name] = v;
      } else if (widgetInputs.length > 0) {
        for (let idx = 0; idx < widgetInputs.length; idx += 1) {
          const input = widgetInputs[idx];
          const linked = linkInputs.has(input.name);
          const remainingWidgets = widgetInputs.length - idx;
          const remainingValues = valueArr.length - wi;
          const shouldConsume = !linked || remainingValues >= remainingWidgets;
          const v = shouldConsume ? consumeNext() : undefined;
          if (linked) {
            // 被转为输入的控件：值不写入（链接优先），但仍要消费，避免后续控件错位
            if (SEED_NAMES.test(input.name) && CONTROL_VALUES.has(valueArr[wi])) wi += 1;
            continue;
          }
          recordWidget(input.name, v);
          if (SEED_NAMES.test(input.name) && CONTROL_VALUES.has(valueArr[wi])) wi += 1;
        }
      } else {
        for (const { name, spec, required } of orderedSpecs(info)) {
          if (linkInputs.has(name)) continue;
          if (isWidgetSpec(spec)) {
            recordWidget(name, consumeNext());
            if (SEED_NAMES.test(name) && CONTROL_VALUES.has(valueArr[wi])) wi += 1;
            if (UPLOAD_KINDS.has(valueArr[wi])) wi += 1;
          } else if (required) {
            warnings.push(`节点 ${scope.prefix}${node.id}(${type}) 必填输入 ${name} 未连接`);
          }
        }
      }

      if (gaps.length > 0) {
        warnings.push(`节点 ${scope.prefix}${node.id}(${type}) 未取到控件值：${gaps.slice(0, 4).join(', ')}`);
      }
      if (valueArr && wi < valueArr.length) widgetDrift += 1;

      const entry = { class_type: type, inputs };
      if (node.title) entry._meta = { title: String(node.title) };
      prompt[`${scope.prefix}${node.id}`] = entry;
    }
  }

  if (Object.keys(prompt).length === 0) return { ok: false, reason: '转换后没有任何可执行节点' };
  if (problems.length > 0) return { ok: false, reason: problems.slice(0, 4).join('；') };

  return {
    ok: true,
    prompt,
    stats: {
      nodes: Object.keys(prompt).length,
      widgets_drift: widgetDrift,
      subgraphs: Math.max(0, scopes.length - 1),
      warnings,
    },
  };
}

/**
 * 静态校验已转换的 prompt。
 * @returns {{ ok: boolean, missingClasses: string[], missingModels: object[], badLinks: string[], missingRequired: string[] }}
 */
function analyzePrompt(prompt, objectInfo) {
  const missingClasses = [];
  const missingModels = [];
  const badLinks = [];
  const missingRequired = [];
  const invalidValues = [];
  for (const [nodeId, node] of Object.entries(prompt || {})) {
    const info = objectInfo[node.class_type];
    if (!info) {
      missingClasses.push(`${nodeId}:${node.class_type}`);
      continue;
    }
    const inputs = node.inputs || {};
    for (const [name, value] of Object.entries(inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number') {
        if (!prompt[value[0]]) badLinks.push(`${nodeId}.${name} → ${value[0]}`);
      }
    }
    for (const { name, spec, required } of orderedSpecs(info)) {
      const v = inputs[name];
      if (v !== undefined && !(Array.isArray(v) && v.length === 2 && typeof v[0] === 'string')) {
        const t = spec && spec[0];
        if (t === 'INT' || t === 'FLOAT') {
          const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
          const opts = (spec && spec[1]) || {};
          if (!Number.isFinite(num)) invalidValues.push(`${nodeId}.${name}=${JSON.stringify(v)}（需数值）`);
          else if (opts.min != null && num < opts.min) invalidValues.push(`${nodeId}.${name}=${num} < min ${opts.min}`);
          else if (opts.max != null && num > opts.max) invalidValues.push(`${nodeId}.${name}=${num} > max ${opts.max}`);
        } else if (Array.isArray(t) && typeof v === 'string' && t.length > 0 && !t.includes(v)) {
          // 组合框取值不在枚举内（控件错位的典型症状）。
          // 文件类输入（图片/视频/音频/模型）可能来自粘贴或运行时，object_info 里看不到，不能当错误。
          const fileish =
            MODEL_INPUT_NAMES_ANALYZE.has(name) ||
            /^(image|images|video|videos|audio|audios|mask|masks|file|video_vae|audio_vae|mmproj|upscaler_model)$/i.test(name) ||
            /_(file|path|vae|model)$/i.test(name);
          if (!fileish) invalidValues.push(`${nodeId}.${name}=${v}（不在可选项内）`);
        }
      }
      if (inputs[name] === undefined) {
        if (required && !isWidgetSpec(spec)) missingRequired.push(`${nodeId}.${name}(${node.class_type})`);
        else if (required && isWidgetSpec(spec) && (!spec[1] || spec[1].default === undefined) && !UI_ONLY_WIDGETS.has(name)) {
          missingRequired.push(`${nodeId}.${name}(${node.class_type})`);
        }
        continue;
      }
      const options = Array.isArray(spec[0]) ? spec[0] : null;
      if (options && typeof inputs[name] === 'string' && options.length > 0 && !options.includes(inputs[name])) {
        missingModels.push({ node: nodeId, class_type: node.class_type, input: name, value: inputs[name] });
      }
    }
  }
  return {
    ok:
      missingClasses.length === 0 &&
      badLinks.length === 0 &&
      missingRequired.length === 0 &&
      invalidValues.length === 0,
    missingClasses,
    missingModels,
    badLinks,
    missingRequired,
    invalidValues,
  };
}

const NEGATIVE_HINTS = /low quality|worst quality|blurry|watermark|bad anatomy|jpeg|nsfw|deformed|低质量|模糊|水印/i;

const isPromptRef = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number';
const TEXT_NODE_RE = /^CLIPTextEncode|TextEncode.+|Text ?Encode/i;

/** 从某个输入引用向上游找第一个「文本编码节点」（可跨 switch/combine 等中间节点） */
function traceUpstreamTextNode(prompt, ref, seen = new Set()) {
  if (!isPromptRef(ref)) return null;
  const id = ref[0];
  if (seen.has(id)) return null;
  seen.add(id);
  const node = prompt[id];
  if (!node) return null;
  if (TEXT_NODE_RE.test(node.class_type) && node.inputs && 'text' in node.inputs) return { nodeId: id };
  for (const v of Object.values(node.inputs || {})) {
    const found = traceUpstreamTextNode(prompt, v, seen);
    if (found) return found;
  }
  return null;
}

/** 从某个输入引用向上游找第一个 LoadImage 节点 */
function traceUpstreamLoadImage(prompt, ref, seen = new Set()) {
  if (!isPromptRef(ref)) return null;
  const id = ref[0];
  if (seen.has(id)) return null;
  seen.add(id);
  const node = prompt[id];
  if (!node) return null;
  if (node.class_type === 'LoadImage') return { nodeId: id, input: 'image' };
  for (const v of Object.values(node.inputs || {})) {
    const found = traceUpstreamLoadImage(prompt, v, seen);
    if (found) return found;
  }
  return null;
}

/** 推断 positive / negative / width / height / seed / 输出节点 */
function suggestBindings(prompt, opts = {}) {
  const bindings = {};
  const textCandidates = [];
  let latentNode = null;
  let seedNode = null;
  const outputs = [];
  const loadImages = [];

  const PROMPT_INPUT = /^(text|prompt|value|string|prompt_\d+|prompt_text)$/i;
  const NON_PROMPT_INPUT = /negative|neg_|filename|prefix|ckpt|unet|vae|lora|clip_name|scheduler|sampler|style|voice|name$/i;
  const isRef = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number';

  for (const [nodeId, node] of Object.entries(prompt)) {
    const cls = node.class_type;
    const inputs = node.inputs || {};
    const title = String(node._meta && node._meta.title ? node._meta.title : '');
    // 提示词候选：字符串型输入 + 看起来像提示词的内容
    for (const [name, value] of Object.entries(inputs)) {
      if (typeof value !== 'string' || value.length < 10) continue;
      if (!PROMPT_INPUT.test(name) || NON_PROMPT_INPUT.test(name)) continue;
      let score = Math.min(value.length / 300, 2);
      if (/encode|conditioning|prompt/i.test(cls)) score += 3;
      if (/^prompt$/i.test(name)) score += 2;
      if (/positive|正向/i.test(title)) score += 5;
      if (/negative|负向/i.test(title)) score -= 2;
      if (NEGATIVE_HINTS.test(value)) score -= 3;
      textCandidates.push({ nodeId, input: name, title, text: value, score });
    }
    if (/^EmptyLatent/.test(cls) && 'width' in inputs && 'height' in inputs) {
      // 宽高被上游节点连线（如 ResolutionSelector）时不要绑定，避免覆盖连线
      if (!latentNode && !isRef(inputs.width) && !isRef(inputs.height)) latentNode = { nodeId, inputs };
      continue;
    }
    if (SAMPLER_CLASSES.has(cls)) {
      const seedName = 'noise_seed' in inputs ? 'noise_seed' : 'seed' in inputs ? 'seed' : null;
      if (seedName && !seedNode && !isRef(inputs[seedName])) seedNode = { nodeId, input: seedName };
      continue;
    }
    if (cls === 'LoadImage') {
      loadImages.push({ nodeId, title, input: 'image' });
      continue;
    }
    if (IMAGE_OUTPUT_CLASSES.has(cls) || VIDEO_OUTPUT_CLASSES.has(cls)) {
      outputs.push({ nodeId, cls });
    }
  }

  // ① 先按「采样器 positive/negative 的上游文本编码节点」推断（最贴近真实生效位置）
  let tracedPositive = null;
  let tracedNegative = null;
  for (const [nodeId, node] of Object.entries(prompt)) {
    if (!/^(KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider)/.test(node.class_type)) continue;
    const inputs = node.inputs || {};
    if (!tracedPositive && isPromptRef(inputs.positive)) tracedPositive = traceUpstreamTextNode(prompt, inputs.positive);
    if (!tracedNegative && isPromptRef(inputs.negative)) tracedNegative = traceUpstreamTextNode(prompt, inputs.negative);
  }
  // 视频 i2v：也从 WanImageToVideo / *ImageToVideo 的 positive/negative 追一次
  for (const node of Object.values(prompt)) {
    if (!/ImageToVideo|VideoConditioning/i.test(node.class_type)) continue;
    const inputs = node.inputs || {};
    if (!tracedPositive && isPromptRef(inputs.positive)) tracedPositive = traceUpstreamTextNode(prompt, inputs.positive);
    if (!tracedNegative && isPromptRef(inputs.negative)) tracedNegative = traceUpstreamTextNode(prompt, inputs.negative);
  }

  textCandidates.sort((a, b) => b.score - a.score);
  const positive = tracedPositive || textCandidates[0] || null;
  const negative =
    tracedNegative ||
    textCandidates.find((c) => c !== positive && (/negative|负向/i.test(c.title) || NEGATIVE_HINTS.test(c.text))) ||
    null;

  if (positive) bindings.positive = { node: positive.nodeId, input: positive.input || 'text' };
  if (negative && (!positive || negative.nodeId !== positive.nodeId)) {
    bindings.negative = { node: negative.nodeId, input: negative.input || 'text' };
  }

  // 图片输入 → 视频工作流映射首/尾帧；图片工作流映射参考图
  const isVideoWorkflow = outputs.some((o) => VIDEO_OUTPUT_CLASSES.has(o.cls));
  if (loadImages.length > 0) {
    if (isVideoWorkflow) {
      // 优先从视频条件节点的帧输入追踪（比「第一个 LoadImage」可靠）
      const FRAME_KEYS = {
        first: /^(start_image|first_frame|first_image|image1|init_image|image)$/i,
        last: /^(end_image|last_frame|last_image|image2)$/i,
      };
      let tracedFirst = null;
      let tracedLast = null;
      for (const node of Object.values(prompt)) {
        const inputs = node.inputs || {};
        for (const [key, ref] of Object.entries(inputs)) {
          if (!isPromptRef(ref)) continue;
          if (!tracedFirst && FRAME_KEYS.first.test(key) && /Video|Conditioning|Sampler/i.test(node.class_type)) {
            tracedFirst = traceUpstreamLoadImage(prompt, ref);
          }
          if (!tracedLast && FRAME_KEYS.last.test(key) && /Video|Conditioning|Sampler/i.test(node.class_type)) {
            tracedLast = traceUpstreamLoadImage(prompt, ref);
          }
        }
      }
      if (tracedFirst) bindings.first_frame = { node: tracedFirst.nodeId, input: tracedFirst.input };
      if (tracedLast && (!tracedFirst || tracedLast.nodeId !== tracedFirst.nodeId)) {
        bindings.last_frame = { node: tracedLast.nodeId, input: tracedLast.input };
      }
      const first =
        loadImages.find((l) => /first|首帧|start|begin/i.test(l.title)) ||
        loadImages.find((l) => !/last|尾帧|end/i.test(l.title)) ||
        loadImages[0];
      if (first && !bindings.first_frame) bindings.first_frame = { node: first.nodeId, input: first.input };
      const lastByTitle = loadImages.find((l) => l !== first && /last|尾帧|end/i.test(l.title));
      // 标题缺失时按工作流名/文件名判断「首尾帧」类
      const hint = String(opts.hint || '');
      const lastByHint =
        !lastByTitle && loadImages.length >= 2 && /首尾|首帧.*尾帧|尾帧|first.?last|flf|i2v.?last/i.test(hint)
          ? loadImages.find((l) => l !== first) || null
          : null;
      const last = lastByTitle || lastByHint;
      if (last && !bindings.last_frame) bindings.last_frame = { node: last.nodeId, input: last.input };
      const rest = loadImages.filter((l) => l !== first && l !== last);
      if (rest.length > 0) {
        bindings.reference_images = rest.slice(0, 4).map((l) => ({ node: l.nodeId, input: l.input }));
      }
    } else {
      bindings.reference_images = loadImages.slice(0, 4).map((l) => ({ node: l.nodeId, input: l.input }));
    }
  }
  if (latentNode) {
    bindings.width = { node: latentNode.nodeId, input: 'width' };
    bindings.height = { node: latentNode.nodeId, input: 'height' };
  }
  if (seedNode) bindings.seed = { node: seedNode.nodeId, input: seedNode.input };
  const defaults = {};
  if (latentNode) {
    const w = toNumber(latentNode.inputs.width);
    const h = toNumber(latentNode.inputs.height);
    if (w) defaults.width = w;
    if (h) defaults.height = h;
  }
  return { bindings, defaults, outputs: outputs.map((o) => o.nodeId) };
}

function kindFromPath(relPath, prompt) {
  const folder = String(relPath).split('/')[0] || '';
  const classes = new Set(Object.values(prompt || {}).map((n) => n.class_type));
  const hasVideoOut = [...classes].some((c) => VIDEO_OUTPUT_CLASSES.has(c));
  if (hasVideoOut) return 'video';
  if (/视频|video/i.test(relPath)) return 'video';
  const videoClasses = [...classes].some((c) => /^(VHS_|LTXV|WanImage|Wan2|RIFE|SVD|HunyuanVideo|Scail)/i.test(c));
  if (videoClasses) return 'video';
  if (/^N声音类/.test(folder)) return 'audio';
  // 有文生图 latent → 图片生成（即使内含放大步骤）
  if ([...classes].some((c) => /^EmptyLatent/.test(c))) return 'image';
  const hasUpscale = [...classes].some((c) => /Upscale/i.test(c));
  if (/^M超分类/.test(folder) || UPSCALE_OUTPUT_HINT.test(relPath) || hasUpscale) return 'upscale';
  if (/^B视频类/.test(folder) || /^U视频/.test(folder)) return 'video';
  return 'image';
}

function nameFromPath(relPath) {
  const base = String(relPath).split('/').pop() || relPath;
  return base.replace(/\.json$/i, '').trim();
}

/**
 * 批量检查工作流健康状态（节点/模型是否齐全），结果写回 comfy_workflows。
 * @param {object} db
 * @param {object} config ai_service_configs 行
 * @param {{ ids?: number[], objectInfo?: object, noCache?: boolean, limit?: number }} [opts]
 */
async function checkHealth(db, config, opts = {}) {
  const objectInfo = opts.objectInfo || (await comfyClient.objectInfo(config, { noCache: opts.noCache === true, timeoutMs: 180000 }));
  const ids = Array.isArray(opts.ids) && opts.ids.length > 0 ? opts.ids.map(Number) : null;
  const rows = ids
    ? db.prepare(`SELECT * FROM comfy_workflows WHERE deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).all(...ids)
    : db.prepare('SELECT * FROM comfy_workflows WHERE deleted_at IS NULL ORDER BY id').all();
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 0;
  const list = limit ? rows.slice(0, limit) : rows;

  const summary = { checked: 0, ok: 0, missing: 0, invalid: 0, details: [] };
  for (const row of list) {
    const prompt = workflowStore.parseJsonField(row.workflow_json, null);
    if (!prompt || typeof prompt !== 'object') {
      workflowStore.setWorkflowHealth(db, row.id, 'invalid', { config_id: config.id, error: '工作流 JSON 无法解析' });
      summary.invalid += 1;
      summary.checked += 1;
      summary.details.push({ id: row.id, name: row.name, status: 'invalid', error: '工作流 JSON 无法解析' });
      continue;
    }
    const analysis = analyzePrompt(prompt, objectInfo);
    let status = 'ok';
    if (!analysis.ok) status = 'invalid';
    if (analysis.missingClasses.length > 0 || analysis.missingModels.length > 0) status = 'missing';
    if (status === 'ok') summary.ok += 1;
    else if (status === 'missing') summary.missing += 1;
    else summary.invalid += 1;
    summary.checked += 1;
    const detail = {
      config_id: config.id,
      config_name: config.name || '',
      base_url: config.base_url || '',
      missingClasses: analysis.missingClasses,
      missingModels: analysis.missingModels,
      missingRequired: analysis.missingRequired,
      invalidValues: analysis.invalidValues,
    };
    workflowStore.setWorkflowHealth(db, row.id, status, detail);
    if (status !== 'ok') {
      summary.details.push({ id: row.id, name: row.name, status, missingClasses: analysis.missingClasses, missingModels: analysis.missingModels.map((m) => m.value) });
    }
  }
  return summary;
}

async function listInstanceWorkflows(config, opts = {}) {
  const out = await comfyClient.comfyFetch(
    config,
    '/userdata?dir=workflows&recurse=true&full_info=true&split=false',
    { method: 'GET' },
    { timeoutMs: 60000, ...opts }
  );
  if (!out.ok) {
    throw new comfyClient.ComfyUIError(`读取工作流列表失败（HTTP ${out.status}）`, 'http_error');
  }
  const list = Array.isArray(out.json) ? out.json : [];
  return list
    .filter((f) => f && typeof f.path === 'string' && /\.json$/i.test(f.path))
    .map((f) => ({ path: f.path, size: f.size || 0, modified: f.modified || 0 }));
}

async function fetchInstanceWorkflow(config, relPath, opts = {}) {
  const out = await comfyClient.comfyFetch(
    config,
    '/userdata/' + encodeURIComponent('workflows/' + relPath),
    { method: 'GET' },
    { timeoutMs: 120000, ...opts }
  );
  if (!out.ok) throw new comfyClient.ComfyUIError(`读取 ${relPath} 失败（HTTP ${out.status}）`, 'http_error');
  if (!out.json) throw new comfyClient.ComfyUIError(`${relPath} 不是合法 JSON`, 'invalid_response');
  return out.json;
}

/**
 * 从实例导入工作流（同步执行）。
 * @param {object} db
 * @param {object} log
 * @param {object} config ai_service_configs 行
 * @param {{ overwrite?: boolean, only?: string, limit?: number }} [opts]
 */
async function importFromInstance(db, log, config, opts = {}) {
  const overwrite = opts.overwrite === true;
  const only = opts.only ? String(opts.only) : '';
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 0;

  const objectInfo = await comfyClient.objectInfo(config, { timeoutMs: 120000 });
  let files = await listInstanceWorkflows(config);
  if (only) files = files.filter((f) => f.path.includes(only));
  if (limit) files = files.slice(0, limit);

  const report = {
    total: files.length,
    imported: [],
    updated: [],
    skipped: [],
    warnings: [],
  };
  // 同名文件（不同目录）才需要加目录前缀，其余直接用文件名，便于稳定覆盖
  const baseCount = new Map();
  for (const f of files) {
    const b = nameFromPath(f.path);
    baseCount.set(b, (baseCount.get(b) || 0) + 1);
  }

  for (const file of files) {
    const name = nameFromPath(file.path);
    try {
      const ui = await fetchInstanceWorkflow(config, file.path);
      const converted = convertUiWorkflow(ui, objectInfo);
      if (!converted.ok) {
        report.skipped.push({ path: file.path, name, reason: converted.reason });
        continue;
      }
      const analysis = analyzePrompt(converted.prompt, objectInfo);
      if (!analysis.ok) {
        const reasonParts = [];
        if (analysis.missingClasses.length) reasonParts.push('缺节点 ' + analysis.missingClasses.slice(0, 3).join(', '));
        if (analysis.missingRequired.length) reasonParts.push('缺必填 ' + analysis.missingRequired.slice(0, 3).join(', '));
        if (analysis.badLinks.length) reasonParts.push('悬空链接 ' + analysis.badLinks.slice(0, 3).join(', '));
        if (analysis.invalidValues.length) reasonParts.push('控件值异常 ' + analysis.invalidValues.slice(0, 3).join('; '));
        report.skipped.push({ path: file.path, name, reason: reasonParts.join('；') || '静态校验未通过' });
        continue;
      }
      const kind = kindFromPath(file.path, converted.prompt);
      if (!workflowStore.KINDS.includes(kind)) {
        report.skipped.push({ path: file.path, name, reason: `类型 ${kind} 暂不支持（项目仅支持 ${workflowStore.KINDS.join('/')}）` });
        continue;
      }
      const { bindings, defaults, outputs } = suggestBindings(converted.prompt, { hint: file.path });
      const folder = String(file.path).split('/')[0] || '';
      const finalName = baseCount.get(name) > 1 ? `${folder}-${name}` : name;

      const existing = workflowStore.findWorkflowByName(db, finalName);
      if (existing && !overwrite) {
        report.skipped.push({ path: file.path, name: finalName, reason: '同名工作流已存在（可用 overwrite=true 覆盖）' });
        continue;
      }
      const payload = {
        name: finalName,
        kind,
        workflow: converted.prompt,
        bindings,
        defaults,
        output_nodes: outputs.length ? outputs : null,
        notes: `从 ${config.base_url} 导入：${file.path}`,
        requires: {
          classes: Object.values(converted.prompt).map((n) => n.class_type).filter((v, i, a) => a.indexOf(v) === i),
        },
      };
      if (existing && overwrite) {
        const res = workflowStore.updateWorkflow(db, existing.id, payload);
        if (!res.ok) {
          report.skipped.push({ path: file.path, name: finalName, reason: res.error });
          continue;
        }
        report.updated.push({ path: file.path, name: finalName, kind, nodes: converted.stats.nodes });
      } else {
        const res = workflowStore.createWorkflow(db, payload);
        if (!res.ok) {
          report.skipped.push({ path: file.path, name: finalName, reason: res.error });
          continue;
        }
        report.imported.push({ path: file.path, name: finalName, kind, nodes: converted.stats.nodes, id: res.id });
      }
      if (analysis.missingModels.length) {
        report.warnings.push({
          name: finalName,
          missingModels: analysis.missingModels.slice(0, 5),
        });
      }
      if (converted.stats.widgets_drift > 0) {
        report.warnings.push({
          name: finalName,
          note: `${converted.stats.widgets_drift} 个节点的控件值数量与节点定义不完全对齐，建议先「预览注入」确认`,
        });
      }
    } catch (e) {
      report.skipped.push({ path: file.path, name, reason: e.message || '导入失败' });
    }
  }

  // 导入后自动体检（复用同一份 object_info，避免再拉 30MB）
  if (opts.skipHealth !== true) {
    try {
      const health = await checkHealth(db, config, { objectInfo });
      report.health = health;
    } catch (e) {
      report.health = { error: e.message };
    }
  }

  log.info('comfyui import finished', {
    total: report.total,
    imported: report.imported.length,
    updated: report.updated.length,
    skipped: report.skipped.length,
    health: report.health ? { ok: report.health.ok, missing: report.health.missing, invalid: report.health.invalid } : null,
  });
  return report;
}


module.exports = {
  convertUiWorkflow,
  analyzePrompt,
  suggestBindings,
  kindFromPath,
  nameFromPath,
  listInstanceWorkflows,
  fetchInstanceWorkflow,
  importFromInstance,
  checkHealth,
};
