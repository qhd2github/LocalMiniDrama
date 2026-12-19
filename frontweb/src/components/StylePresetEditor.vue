<template>
  <div v-if="styleValue" class="style-preset-editor">
    <div class="spe-head">
      <span class="spe-swatch" :style="swatchStyle" />
      <div class="spe-head-text">
        <div class="spe-title">当前风格：{{ styleLabel }}</div>
        <div class="spe-desc">{{ styleDescription }}</div>
      </div>
    </div>

    <div class="spe-grid">
      <section class="spe-block">
        <div class="spe-block-title">风格提示词 <span>（可直接修改）</span></div>
        <div class="spe-hint spe-scope-hint">
          风格词会同时用于人物、道具和场景，请只写画风、光影、镜头与材质，不要写人物长相或身体部位；具体内容由各区域的提示词负责。
        </div>
        <div class="spe-field-label">中文提示词</div>
        <el-input
          v-model="zhProxy"
          type="textarea"
          :autosize="{ minRows: 2, maxRows: 5 }"
          maxlength="1500"
          show-word-limit
          @blur="emit('save')"
        />
        <div v-if="hasContentSpecificWords" class="spe-warning">
          检测到人物或五官相关描述，可能让道具、空景也生成人像。建议改为只描述画风和摄影质感。
        </div>
        <div class="spe-field-label">English Prompt（生图 / 视频模型优先使用）</div>
        <el-input
          v-model="enProxy"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 7 }"
          maxlength="2200"
          show-word-limit
          @blur="emit('save')"
        />
        <div class="spe-actions">
          <el-button size="small" @click="restoreDefaults">恢复推荐提示词</el-button>
          <el-button size="small" type="primary" @click="emit('save')">保存提示词</el-button>
          <span class="spe-hint">修改后会随项目保存，并用于后续提示词生成</span>
        </div>
      </section>

      <section v-if="recommendationRows.length" class="spe-block">
        <div class="spe-block-title">推荐工作流 <span>（已自动选择，可手动换）</span></div>
        <div class="spe-workflow-list">
          <div v-for="row in recommendationRows" :key="row.key" class="spe-workflow-row">
            <span class="spe-workflow-role">{{ row.label }}</span>
            <span class="spe-workflow-name" :title="row.model">{{ row.model }}</span>
            <el-tag size="small" :type="row.applied ? 'success' : 'info'" effect="plain">
              {{ row.applied ? '已选择' : '推荐' }}
            </el-tag>
          </div>
        </div>
        <div class="spe-actions">
          <el-button v-if="showReapply" size="small" @click="emit('reapply')">重新应用推荐模型</el-button>
          <span class="spe-hint">角色图、场景图、道具图、分镜图与视频模型分别对应上表</span>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick } from 'vue'
import {
  findStyleOption,
  getStyleDefaultPrompts,
  getStyleLabel,
  getStyleRecommendedWorkflows,
} from '@/constants/styleOptions'

const ROLE_LABELS = [
  { key: 'character', label: '角色图' },
  { key: 'scene', label: '场景图' },
  { key: 'prop', label: '道具图' },
  { key: 'storyboardImage', label: '分镜图' },
  { key: 'storyboardVideo', label: '视频' },
]

const props = defineProps({
  styleValue: { type: String, default: '' },
  promptZh: { type: String, default: '' },
  promptEn: { type: String, default: '' },
  selectedModels: { type: Object, default: () => ({}) },
  showReapply: { type: Boolean, default: true },
})

const emit = defineEmits(['update:promptZh', 'update:promptEn', 'save', 'reapply'])

const styleOption = computed(() => findStyleOption(props.styleValue))
const styleLabel = computed(() => getStyleLabel(props.styleValue) || '当前风格')
const styleDescription = computed(() => styleOption.value?.description
  || '这是已有项目的旧风格。你可以继续修改提示词，也可以点击上方风格按钮改选「真人电影感网剧」或「3D卡通电影」。')
const swatchStyle = computed(() => ({
  background: styleOption.value?.color || 'linear-gradient(135deg,#64748b,#94a3b8)',
}))

const zhProxy = computed({
  get: () => props.promptZh,
  set: (v) => emit('update:promptZh', v),
})

const hasContentSpecificWords = computed(() => /人物|角色|人脸|面部|眼睛|皮肤|毛发|人像|human face|people|person|character|eyes|skin|hair/i
  .test(`${props.promptZh || ''}\n${props.promptEn || ''}`))
const enProxy = computed({
  get: () => props.promptEn,
  set: (v) => emit('update:promptEn', v),
})

const recommendationRows = computed(() => {
  const recommended = getStyleRecommendedWorkflows(props.styleValue) || {}
  const selected = props.selectedModels || {}
  return ROLE_LABELS
    .filter(({ key }) => recommended[key])
    .map(({ key, label }) => ({
      key,
      label,
      model: recommended[key],
      applied: selected[key] === recommended[key],
    }))
})

async function restoreDefaults() {
  const defaults = getStyleDefaultPrompts(props.styleValue)
  emit('update:promptZh', defaults.zh)
  emit('update:promptEn', defaults.en)
  await nextTick()
  emit('save')
}
</script>

<style scoped>
.style-preset-editor {
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-light);
}
.spe-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 10px;
}
.spe-swatch {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  flex-shrink: 0;
}
.spe-head-text {
  min-width: 0;
}
.spe-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  line-height: 20px;
}
.spe-desc {
  margin-top: 2px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 18px;
}
.spe-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.9fr);
  gap: 18px;
}
.spe-block {
  min-width: 0;
}
.spe-block-title {
  margin-bottom: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.spe-block-title span {
  font-weight: 400;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.spe-field-label {
  margin: 7px 0 4px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.spe-scope-hint {
  margin-bottom: 4px;
  line-height: 18px;
}
.spe-warning {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning-dark-2);
  font-size: 12px;
  line-height: 18px;
}
.spe-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.spe-hint {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  line-height: 18px;
}
.spe-workflow-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.spe-workflow-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 7px;
  border-radius: 5px;
  background: var(--el-fill-color-blank);
  font-size: 12px;
  line-height: 20px;
}
.spe-workflow-role {
  width: 40px;
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}
.spe-workflow-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--el-text-color-primary);
}
@media (max-width: 900px) {
  .spe-grid {
    grid-template-columns: 1fr;
  }
}
</style>
