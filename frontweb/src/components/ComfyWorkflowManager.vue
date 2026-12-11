<template>
  <div class="comfy-manager">
    <el-alert
      type="info"
      :closable="false"
      show-icon
      class="comfy-intro"
      title="ComfyUI 工作流 = 模型"
    >
      <template #default>
        把 ComfyUI 里「Save (API Format)」导出的工作流 JSON 上传到这里，并为 prompt / 宽高 / 参考图等字段绑定节点。
        之后在 AI 配置里（接口规范选「ComfyUI 原生」）把工作流名填进模型列表，即可用它生成分镜图。
      </template>
    </el-alert>

    <div class="toolbar">
      <el-select v-model="kindFilter" clearable placeholder="全部类型" style="width: 140px" @change="load">
        <el-option v-for="k in kinds" :key="k" :label="kindLabel(k)" :value="k" />
      </el-select>
      <el-button :icon="Refresh" @click="load">刷新</el-button>
      <el-button type="primary" :icon="Plus" @click="openCreate">新建工作流</el-button>
      <el-button :icon="Download" :loading="importing" @click="onImportFromInstance">从实例导入</el-button>
      <el-button :icon="CircleCheck" :loading="healthChecking" @click="onCheckHealth">刷新健康状态</el-button>
      <span v-if="configs.length" class="instance-hint">
        实例：{{ configs.map((c) => c.name || c.base_url).join('、') }}
      </span>
      <span v-else class="instance-hint warn">
        尚未配置 ComfyUI 实例：到「AI 配置」新增配置，接口规范选「ComfyUI 原生」
      </span>
    </div>

    <el-table v-loading="loading" :data="items" stripe empty-text="还没有 ComfyUI 工作流">
      <el-table-column prop="name" label="工作流名（= 模型名）" min-width="170" show-overflow-tooltip />
      <el-table-column label="类型" width="96">
        <template #default="{ row }">
          <el-tag size="small">{{ kindLabel(row.kind) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="绑定" width="90">
        <template #default="{ row }">{{ Object.keys(row.bindings || {}).length }} 项</template>
      </el-table-column>
      <el-table-column prop="notes" label="备注" min-width="120" show-overflow-tooltip />
      <el-table-column label="状态" width="110">
        <template #default="{ row }">
          <el-tooltip v-if="row.health_status" placement="top" :show-arrow="false">
            <template #content>
              <div class="health-tip">
                <div>实例：{{ row.health?.config_name || row.health?.config_id || '—' }}</div>
                <div v-if="row.health?.missingClasses?.length">缺节点：{{ row.health.missingClasses.join(', ') }}</div>
                <div v-if="row.health?.missingModels?.length">缺模型：{{ row.health.missingModels.map((m) => m.value || m).join(', ') }}</div>
                <div v-if="row.health?.error">错误：{{ row.health.error }}</div>
                <div v-if="row.health?.missingRequired?.length">缺必填：{{ row.health.missingRequired.slice(0, 4).join(', ') }}</div>
                <div v-if="row.health_checked_at">检查时间：{{ formatTime(row.health_checked_at) }}</div>
              </div>
            </template>
            <el-tag size="small" :type="healthTagType(row.health_status)">
              {{ healthLabel(row.health_status) }}
            </el-tag>
          </el-tooltip>
          <el-tag v-else size="small" type="info">未检查</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="updated_at" label="更新时间" width="180">
        <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="320" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" size="small" @click="openPreflight(row)">预检</el-button>
          <el-button link type="primary" size="small" @click="openDryRun(row)">预览注入</el-button>
          <el-button v-if="row.kind === 'image'" link type="success" size="small" @click="openTest(row)">试跑</el-button>
          <el-button link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
          <el-button link type="danger" size="small" @click="onDelete(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <!-- 新建 / 编辑 -->
    <el-dialog
      v-model="dialogVisible"
      :title="editingId ? '编辑工作流' : '新建工作流'"
      width="920px"
      top="6vh"
      :close-on-click-modal="false"
    >
      <el-form label-width="96px">
        <el-form-item label="名称" required>
          <el-input v-model="form.name" placeholder="如 sdxl-basic（生成时作为模型名）" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="form.kind" style="width: 100%">
            <el-option v-for="k in kinds" :key="k" :label="kindLabel(k)" :value="k" />
          </el-select>
        </el-form-item>
        <el-form-item label="工作流 JSON">
          <div class="json-block">
            <div class="json-actions">
              <el-button size="small" @click="pickFile">导入 JSON 文件</el-button>
              <input ref="fileRef" type="file" accept=".json,application/json" hidden @change="onFile" />
              <span class="field-tip">需为 ComfyUI「Save (API Format)」导出（节点带 class_type）</span>
            </div>
            <el-input
              v-model="form.workflowText"
              type="textarea"
              :rows="8"
              spellcheck="false"
              placeholder='{ "3": { "class_type": "KSampler", "inputs": { "seed": 0 } } }'
            />
          </div>
        </el-form-item>
        <el-form-item label="字段绑定">
          <div class="bindings">
            <div class="binding-head">
              <span>字段</span>
              <span>节点 ID</span>
              <span>输入名</span>
              <span />
            </div>
            <div v-for="(row, i) in bindingRows" :key="i" class="binding-row">
              <el-select v-model="row.field" size="small" filterable>
                <el-option
                  v-for="(label, key) in bindingFields"
                  :key="key"
                  :label="`${key} · ${label}`"
                  :value="key"
                />
              </el-select>
              <el-input v-model="row.node" size="small" placeholder="如 6" />
              <el-input v-model="row.input" size="small" :placeholder="defaultInputFor(row.field)" />
              <el-button link type="danger" size="small" @click="bindingRows.splice(i, 1)">删除</el-button>
            </div>
            <el-button size="small" plain @click="addBindingRow">+ 添加绑定</el-button>
            <p class="field-tip">
              留空绑定时会回退到「节点标题约定」：Positive / Negative / Width / Height / Duration / FPS /
              Reference Image N。参考图绑定可添加多行，按顺序注入。
            </p>
          </div>
        </el-form-item>
        <el-form-item label="默认参数">
          <el-input
            v-model="form.defaultsText"
            type="textarea"
            :rows="3"
            spellcheck="false"
            placeholder='{ "width": 1024, "height": 1024, "steps": 28 }'
          />
        </el-form-item>
        <el-form-item label="输出节点">
          <el-input v-model="form.outputNodesText" placeholder="可选，如 9 或 9,10（留空自动扫描 outputs）" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.notes" placeholder="可选" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <!-- 从实例导入结果 -->
    <el-dialog v-model="importReportVisible" title="从 ComfyUI 实例导入" width="760px">
      <template v-if="importReport">
        <el-alert
          :type="importReport.skipped?.length ? 'warning' : 'success'"
          :closable="false"
          show-icon
          :title="`共 ${importReport.total} 个：新增 ${importReport.imported?.length || 0}，更新 ${importReport.updated?.length || 0}，跳过 ${importReport.skipped?.length || 0}`"
        />
        <div class="import-body">
          <div v-if="importReport.imported?.length" class="import-block">
            <b>已导入</b>
            <div class="import-list">
              <span v-for="it in importReport.imported" :key="it.path" class="import-chip">
                {{ it.name }} <em>{{ it.kind }}</em>
              </span>
            </div>
          </div>
          <div v-if="importReport.skipped?.length" class="import-block">
            <b>跳过原因（前 30 条）</b>
            <ul class="import-skipped">
              <li v-for="it in importReport.skipped.slice(0, 30)" :key="it.path">
                <span class="skip-name">{{ it.name }}</span> — {{ it.reason }}
              </li>
            </ul>
          </div>
        </div>
      </template>
      <template #footer>
        <el-button @click="importReportVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 预检 -->
    <el-dialog v-model="preflightVisible" title="预检结果" width="680px">
      <p v-if="preflightLoading">正在读取 /object_info…</p>
      <template v-else-if="preflight">
        <el-alert
          :type="preflight.ok ? 'success' : 'error'"
          :title="preflight.ok ? '节点与模型齐全，可以生成' : '存在缺失项'"
          :closable="false"
          show-icon
        />
        <p v-if="preflight.config" class="field-tip">实例：{{ preflight.config.name }}（{{ preflight.config.base_url }}）</p>
        <div v-if="preflight.missingClasses?.length" class="issue">
          <b>缺少节点类型：</b>{{ preflight.missingClasses.join('、') }}
        </div>
        <div v-if="preflight.missingModels?.length" class="issue">
          <b>缺少模型文件：</b>
          <span v-for="(m, i) in preflight.missingModels" :key="i">
            {{ m.value }}（节点 {{ m.node }} · {{ m.input }}）{{ i < preflight.missingModels.length - 1 ? '、' : '' }}
          </span>
        </div>
        <div v-if="preflight.legacy_bindings" class="issue">
          <b>提示：</b>该工作流未配置字段绑定，将按节点标题约定注入参数。
        </div>
        <p v-if="preflight.classes?.length" class="field-tip">已识别节点：{{ preflight.classes.join('、') }}</p>
      </template>
      <el-alert v-else type="error" :title="preflightError || '预检失败'" :closable="false" show-icon />
    </el-dialog>

    <!-- 预览注入 -->
    <el-dialog v-model="dryRunVisible" title="注入后的工作流 JSON" width="720px">
      <el-input v-model="dryRunParams" type="textarea" :rows="2" class="dry-params" />
      <el-button size="small" :loading="dryRunLoading" style="margin: 8px 0" @click="runDryRun">用上面的提示词重新预览</el-button>
      <pre class="code-block">{{ dryRunJson }}</pre>
    </el-dialog>

    <!-- 试跑 -->
    <el-dialog v-model="testVisible" title="试跑工作流" width="620px">
      <el-form label-width="80px">
        <el-form-item label="提示词">
          <el-input v-model="testForm.prompt" type="textarea" :rows="3" />
        </el-form-item>
        <el-form-item label="负向">
          <el-input v-model="testForm.negative_prompt" placeholder="可选" />
        </el-form-item>
        <el-form-item label="尺寸">
          <el-input v-model="testForm.size" placeholder="如 1024x1024（留空用工作流默认）" />
        </el-form-item>
      </el-form>
      <div v-if="testState" class="test-state">
        <el-tag :type="testState === 'completed' ? 'success' : testState === 'failed' ? 'danger' : 'warning'">
          {{ testState }}
        </el-tag>
        <span class="field-tip">{{ testMessage }}</span>
      </div>
      <div v-if="testImageUrl" class="test-result">
        <img :src="testImageUrl" alt="试跑结果" />
      </div>
      <template #footer>
        <el-button @click="testVisible = false">关闭</el-button>
        <el-button type="primary" :loading="testing" @click="runTest">开始试跑</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Refresh, Download, CircleCheck } from '@element-plus/icons-vue'
import { comfyuiAPI } from '@/api/comfyui'
import { taskAPI } from '@/api/task'

const KIND_LABELS = {
  image: '图片',
  video: '视频',
  upscale: '超分',
  inpaint: '局部重绘',
  audio: '音频（背景音乐）'
}

const loading = ref(false)
const items = ref([])
const configs = ref([])
const kinds = ref(['image', 'video', 'upscale', 'inpaint', 'audio'])
const bindingFields = ref({})
const kindFilter = ref('')
const importing = ref(false)
const healthChecking = ref(false)
const importReport = ref(null)
const importReportVisible = ref(false)

const dialogVisible = ref(false)
const editingId = ref(null)
const saving = ref(false)
const fileRef = ref(null)
const bindingRows = ref([])
const form = ref(emptyForm())

const preflightVisible = ref(false)
const preflightLoading = ref(false)
const preflight = ref(null)
const preflightError = ref('')

const dryRunVisible = ref(false)
const dryRunLoading = ref(false)
const dryRunJson = ref('')
const dryRunParams = ref('{"prompt":"a cat on a roof","width":1024,"height":1024}')
const dryRunWorkflowId = ref(null)

const testVisible = ref(false)
const testing = ref(false)
const testWorkflow = ref(null)
const testForm = ref({ prompt: 'a cat on a roof, masterpiece, best quality', negative_prompt: '', size: '1024x1024' })
const testState = ref('')
const testMessage = ref('')
const testImageUrl = ref('')

const FIELD_DEFAULT_INPUT = {
  positive: 'text',
  negative: 'text',
  width: 'width',
  height: 'height',
  batch_size: 'batch_size',
  seed: 'seed',
  steps: 'steps',
  cfg: 'cfg',
  denoise: 'denoise',
  fps: 'fps',
  duration: 'value',
  first_frame: 'image',
  last_frame: 'image',
  reference_images: 'image',
  image: 'image',
  mask: 'mask',
  local_prompts: 'local_prompts',
  global_prompt: 'global_prompt'
}

function emptyForm() {
  return {
    name: '',
    kind: 'image',
    workflowText: '',
    defaultsText: '',
    outputNodesText: '',
    notes: ''
  }
}

const HEALTH_LABEL = { ok: '可用', missing: '缺节点/模型', invalid: '不可用' }
const HEALTH_TAG_TYPE = { ok: 'success', missing: 'warning', invalid: 'danger' }

function healthLabel(status) {
  return HEALTH_LABEL[status] || status
}

function healthTagType(status) {
  return HEALTH_TAG_TYPE[status] || 'info'
}

async function onCheckHealth() {
  healthChecking.value = true
  try {
    const summary = await comfyuiAPI.checkHealth({})
    ElMessage.success(`检查完成：可用 ${summary.ok}，缺节点/模型 ${summary.missing}，不可用 ${summary.invalid}`)
    await load()
  } catch (e) {
    ElMessage.error(e.message || '健康检查失败')
  } finally {
    healthChecking.value = false
  }
}

function kindLabel(kind) {
  return KIND_LABELS[kind] || kind
}

function formatTime(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', { hour12: false })
}

function defaultInputFor(field) {
  return FIELD_DEFAULT_INPUT[field] || 'text'
}

function bindingsToRows(bindings) {
  const rows = []
  for (const [field, spec] of Object.entries(bindings || {})) {
    const list = Array.isArray(spec) ? spec : [spec]
    for (const target of list) {
      if (!target) continue
      rows.push({ field, node: String(target.node ?? ''), input: target.input || '' })
    }
  }
  return rows
}

function rowsToBindings(rows) {
  const out = {}
  for (const row of rows) {
    if (!row.field || row.node === '' || row.node == null) continue
    const target = { node: String(row.node), input: row.input || defaultInputFor(row.field) }
    if (row.field === 'reference_images') {
      out.reference_images = out.reference_images || []
      out.reference_images.push(target)
    } else {
      out[row.field] = target
    }
  }
  return out
}

function parseJsonInput(text, label, { required = false } = {}) {
  const raw = String(text || '').trim()
  if (!raw) {
    if (required) throw new Error(label + '不能为空')
    return null
  }
  try {
    return JSON.parse(raw)
  } catch (e) {
    throw new Error(label + '不是合法 JSON：' + e.message)
  }
}

async function load() {
  loading.value = true
  try {
    const data = await comfyuiAPI.listWorkflows(kindFilter.value)
    items.value = data?.items || []
    if (Array.isArray(data?.kinds) && data.kinds.length) kinds.value = data.kinds
    if (data?.binding_fields) bindingFields.value = data.binding_fields
    configs.value = data?.configs || []
  } catch (e) {
    ElMessage.error(e.message || '加载工作流失败')
  } finally {
    loading.value = false
  }
}

async function onImportFromInstance() {
  if (!configs.value.length) {
    ElMessage.warning('请先在「AI 配置」里添加 ComfyUI 实例')
    return
  }
  try {
    await ElMessageBox.confirm(
      '将读取该实例 /userdata?dir=workflows 下保存的所有工作流，把 UI 格式转为 API 格式后导入；转换或校验不通过的会自动跳过。同名工作流默认不覆盖。',
      '从实例导入工作流',
      { type: 'info', confirmButtonText: '开始导入' }
    )
  } catch (_) {
    return
  }
  importing.value = true
  try {
    const report = await comfyuiAPI.importFromInstance({ overwrite: false })
    importReport.value = report
    importReportVisible.value = true
    await load()
  } catch (e) {
    ElMessage.error(e.message || '导入失败')
  } finally {
    importing.value = false
  }
}

function openCreate() {
  editingId.value = null
  form.value = emptyForm()
  bindingRows.value = []
  dialogVisible.value = true
}

async function openEdit(row) {
  editingId.value = row.id
  try {
    const detail = await comfyuiAPI.getWorkflow(row.id)
    form.value = {
      name: detail.name || '',
      kind: detail.kind || 'image',
      workflowText: JSON.stringify(detail.workflow || {}, null, 2),
      defaultsText: detail.defaults && Object.keys(detail.defaults).length ? JSON.stringify(detail.defaults, null, 2) : '',
      outputNodesText: Array.isArray(detail.output_nodes) ? detail.output_nodes.join(',') : '',
      notes: detail.notes || ''
    }
    bindingRows.value = bindingsToRows(detail.bindings)
  } catch (e) {
    ElMessage.error(e.message || '读取工作流失败')
    return
  }
  dialogVisible.value = true
}

function addBindingRow() {
  bindingRows.value.push({ field: 'positive', node: '', input: 'text' })
}

function pickFile() {
  fileRef.value?.click()
}

function onFile(event) {
  const file = event.target?.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    const text = String(reader.result || '')
    try {
      const parsed = JSON.parse(text)
      form.value.workflowText = JSON.stringify(parsed, null, 2)
      if (!form.value.name) form.value.name = file.name.replace(/\.json$/i, '')
      ElMessage.success('已导入：' + file.name)
    } catch (e) {
      ElMessage.error('JSON 解析失败：' + e.message)
    }
  }
  reader.readAsText(file)
  event.target.value = ''
}

async function save() {
  let workflow
  let defaults = {}
  try {
    if (!form.value.name.trim()) throw new Error('请输入工作流名称')
    workflow = parseJsonInput(form.value.workflowText, '工作流 JSON', { required: true })
    const parsedDefaults = parseJsonInput(form.value.defaultsText, '默认参数')
    if (parsedDefaults) defaults = parsedDefaults
  } catch (e) {
    ElMessage.error(e.message)
    return
  }
  const outputNodes = String(form.value.outputNodesText || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const payload = {
    name: form.value.name.trim(),
    kind: form.value.kind,
    workflow,
    bindings: rowsToBindings(bindingRows.value),
    defaults,
    output_nodes: outputNodes.length ? outputNodes : null,
    notes: form.value.notes || ''
  }
  saving.value = true
  try {
    if (editingId.value) {
      await comfyuiAPI.updateWorkflow(editingId.value, payload)
      ElMessage.success('已保存')
    } else {
      await comfyuiAPI.createWorkflow(payload)
      ElMessage.success('已创建工作流')
    }
    dialogVisible.value = false
    await load()
  } catch (e) {
    ElMessage.error(e.message || '保存失败')
  } finally {
    saving.value = false
  }
}

async function onDelete(row) {
  try {
    await ElMessageBox.confirm(`删除工作流「${row.name}」？已生成的历史图片不受影响。`, '删除确认', {
      type: 'warning'
    })
  } catch (_) {
    return
  }
  try {
    await comfyuiAPI.deleteWorkflow(row.id)
    ElMessage.success('已删除')
    await load()
  } catch (e) {
    ElMessage.error(e.message || '删除失败')
  }
}

async function openPreflight(row) {
  preflightVisible.value = true
  preflightLoading.value = true
  preflight.value = null
  preflightError.value = ''
  try {
    preflight.value = await comfyuiAPI.preflight(row.id)
  } catch (e) {
    preflightError.value = e.message || '预检失败'
  } finally {
    preflightLoading.value = false
  }
}

async function runDryRun() {
  dryRunLoading.value = true
  try {
    let params = {}
    try {
      params = JSON.parse(dryRunParams.value || '{}')
    } catch (e) {
      throw new Error('参数不是合法 JSON：' + e.message)
    }
    const data = await comfyuiAPI.dryRun(dryRunWorkflowId.value, params)
    dryRunJson.value = JSON.stringify(data.prompt, null, 2)
  } catch (e) {
    dryRunJson.value = '预览失败：' + (e.message || '')
  } finally {
    dryRunLoading.value = false
  }
}

async function openDryRun(row) {
  dryRunWorkflowId.value = row.id
  dryRunVisible.value = true
  dryRunJson.value = ''
  await runDryRun()
}

async function openTest(row) {
  testWorkflow.value = row
  testVisible.value = true
  testState.value = ''
  testMessage.value = ''
  testImageUrl.value = ''
}

async function runTest() {
  testing.value = true
  testState.value = 'submitted'
  testMessage.value = ''
  testImageUrl.value = ''
  try {
    const data = await comfyuiAPI.testRun(testWorkflow.value.id, {
      prompt: testForm.value.prompt,
      negative_prompt: testForm.value.negative_prompt,
      size: testForm.value.size || null
    })
    testState.value = 'processing'
    testMessage.value = `task_id：${data.task_id}`
    await pollTestTask(data.task_id, 0)
  } catch (e) {
    testState.value = 'failed'
    testMessage.value = e.message || '试跑失败'
  } finally {
    testing.value = false
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pollTestTask(taskId, attempt) {
  const maxAttempts = 150
  if (attempt >= maxAttempts) {
    testState.value = 'failed'
    testMessage.value = '等待超时，请稍后在生成记录中查看'
    return
  }
  await sleep(2000)
  const task = await taskAPI.get(taskId)
  const status = task?.status
  if (status === 'completed') {
    testState.value = 'completed'
    const result = task.result || {}
    testImageUrl.value = result.image_url || result.local_path ? (result.image_url || '/static/' + String(result.local_path).replace(/^\//, '')) : ''
    testMessage.value = testImageUrl.value ? '生成成功（已保存到本地素材目录）' : '生成完成，但未返回图片地址'
    return
  }
  if (status === 'failed') {
    testState.value = 'failed'
    testMessage.value = task.error || task.message || '生成失败'
    return
  }
  testState.value = 'processing'
  testMessage.value = `${task?.message || '生成中'}（${attempt + 1}）`
  return pollTestTask(taskId, attempt + 1)
}

onMounted(load)
</script>

<style scoped>
.comfy-manager {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.comfy-intro :deep(.el-alert__content) {
  line-height: 1.6;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.instance-hint {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-secondary, #909399);
}
.instance-hint.warn {
  color: #e6a23c;
}
.json-block {
  width: 100%;
}
.json-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.bindings {
  width: 100%;
}
.binding-head,
.binding-row {
  display: grid;
  grid-template-columns: 1.4fr 0.7fr 0.9fr 60px;
  gap: 8px;
  align-items: center;
  margin-bottom: 6px;
}
.binding-head {
  font-size: 12px;
  color: var(--text-secondary, #909399);
}
.field-tip {
  font-size: 12px;
  color: var(--text-secondary, #909399);
  margin: 6px 0 0;
  line-height: 1.6;
}
.issue {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.8;
  color: #f56c6c;
}
.code-block {
  max-height: 420px;
  overflow: auto;
  background: rgba(0, 0, 0, 0.25);
  border-radius: 8px;
  padding: 12px;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.test-state {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.health-tip {
  line-height: 1.7;
  font-size: 12px;
  max-width: 420px;
  word-break: break-all;
}
.import-body {
  margin-top: 12px;
  max-height: 52vh;
  overflow: auto;
}
.import-block {
  margin-bottom: 14px;
  font-size: 13px;
}
.import-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.import-chip {
  padding: 2px 8px;
  border-radius: 10px;
  background: rgba(139, 92, 246, 0.16);
  border: 1px solid rgba(139, 92, 246, 0.3);
  font-size: 12px;
}
.import-chip em {
  font-style: normal;
  opacity: 0.65;
  margin-left: 4px;
}
.import-skipped {
  margin: 6px 0 0;
  padding-left: 18px;
  line-height: 1.7;
  font-size: 12px;
  color: var(--text-secondary, #909399);
}
.skip-name {
  color: #e6a23c;
}
.test-result img {
  max-width: 100%;
  border-radius: 8px;
  display: block;
}
</style>
