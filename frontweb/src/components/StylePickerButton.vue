<template>
  <div class="style-picker-wrap">
    <!-- 触发按钮，外观与 el-select 一致 -->
    <div
      class="style-picker-trigger"
      :class="{ 'has-value': !!modelValue }"
      @click="visible = true"
    >
      <template v-if="displayLabel">
        <span class="spt-swatch" :style="triggerSwatchStyle" />
        <span class="spt-label">{{ displayLabel }}</span>
      </template>
      <span v-else class="spt-placeholder">{{ placeholder }}</span>
      <el-icon class="spt-arrow"><ArrowDown /></el-icon>
      <span v-if="modelValue" class="spt-clear" @click.stop="clearSelection">
        <el-icon><CircleClose /></el-icon>
      </span>
    </div>

    <!-- 选择弹窗：只展示两个制作主风格 -->
    <el-dialog
      v-model="visible"
      title="选择画面风格"
      width="90vw"
      style="max-width: 920px"
      class="style-picker-dialog"
      :append-to-body="true"
      destroy-on-close
    >
      <div class="spd-intro">
        已精简为两种制作风格。选择后可在页面查看并修改具体提示词，同时自动选择推荐工作流和模型。
      </div>

      <div class="spd-body">
        <div class="spd-grid">
          <div
            v-for="opt in pickerOptions"
            :key="opt.value"
            class="spd-item"
            :class="{ 'is-active': modelValue === opt.value }"
            @click="select(opt)"
          >
            <div class="spd-thumb" :style="thumbStyle(opt)">
              <img
                v-if="opt.thumb"
                :src="opt.thumb"
                :alt="opt.label"
                loading="lazy"
                @error="(e) => e.target.style.display = 'none'"
              />
              <span v-if="!opt.thumb" class="spd-thumb-text">{{ opt.label.slice(0, 2) }}</span>
            </div>
            <div class="spd-item-body">
              <div class="spd-name">{{ opt.label }}</div>
              <div class="spd-desc">{{ opt.description }}</div>
            </div>
            <div v-if="modelValue === opt.value" class="spd-check">✓</div>
          </div>
        </div>

        <div v-if="isLegacySelection" class="spd-legacy-hint">
          当前项目使用的是旧风格「{{ displayLabel }}」。建议从上方改选两种新风格之一，以自动应用对应的推荐模型。
        </div>
      </div>

      <template #footer>
        <el-button @click="clearAndClose">清除选择</el-button>
        <el-button type="primary" @click="visible = false">完成</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'
import { ArrowDown, CircleClose } from '@element-plus/icons-vue'
import {
  CUSTOM_STYLE_VALUE,
  featuredStyleOptions,
  findStyleOption,
  getStyleLabel,
} from '@/constants/styleOptions'

const props = defineProps({
  modelValue: { type: String, default: '' },
  customPrompt: { type: String, default: '' },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '图片/视频风格' },
})

const emit = defineEmits(['update:modelValue', 'update:customPrompt', 'change'])

const visible = ref(false)

/** 无论父组件传入什么，这里始终只展示已配置的两个主风格。 */
const pickerOptions = computed(() => {
  const allowed = new Set(featuredStyleOptions.map((o) => o.value))
  const fromProps = (props.options || [])
    .flatMap((g) => (Array.isArray(g?.options) ? g.options : []))
    .filter((o) => allowed.has(o.value))
  return fromProps.length ? fromProps : featuredStyleOptions
})

const selectedOption = computed(() => findStyleOption(props.modelValue) || null)
const displayLabel = computed(() => getStyleLabel(props.modelValue) || selectedOption.value?.label || '')
const isLegacySelection = computed(() => !!props.modelValue
  && !featuredStyleOptions.some((o) => o.value === props.modelValue))

const triggerSwatchStyle = computed(() => ({
  background: selectedOption.value?.color || 'linear-gradient(135deg,#64748b,#94a3b8)',
}))

function thumbStyle(opt) {
  if (opt.thumb) return {}
  return { background: opt.color || 'linear-gradient(135deg,#667eea,#764ba2)' }
}

function select(opt) {
  emit('update:modelValue', opt.value)
  emit('change', opt.value)
  visible.value = false
}

function clearSelection() {
  emit('update:modelValue', '')
  emit('update:customPrompt', '')
  emit('change', '')
}

function clearAndClose() {
  clearSelection()
  visible.value = false
}
</script>

<style scoped>
.style-picker-wrap {
  display: inline-block;
}
.style-picker-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  background: var(--el-fill-color-blank);
  cursor: pointer;
  font-size: 13px;
  color: var(--el-text-color-placeholder);
  user-select: none;
  min-width: 170px;
  max-width: 230px;
  transition: border-color 0.2s;
  position: relative;
}
.style-picker-trigger:hover {
  border-color: var(--el-color-primary);
}
.style-picker-trigger.has-value {
  color: var(--el-text-color-primary);
}
.spt-swatch {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  flex-shrink: 0;
}
.spt-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.spt-placeholder {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.spt-arrow {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  flex-shrink: 0;
}
.spt-clear {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--el-text-color-placeholder);
  display: flex;
  align-items: center;
}
.spt-clear:hover {
  color: var(--el-color-primary);
}

/* 弹窗内部 */
.spd-intro {
  margin-bottom: 14px;
  padding: 9px 12px;
  border-radius: 6px;
  background: var(--el-color-primary-light-9);
  color: var(--el-text-color-regular);
  font-size: 13px;
  line-height: 20px;
}
.spd-body {
  max-height: 65vh;
  overflow-y: auto;
  padding-right: 2px;
}
.spd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.spd-item {
  cursor: pointer;
  display: flex;
  align-items: stretch;
  min-height: 132px;
  border-radius: 10px;
  overflow: hidden;
  border: 2px solid var(--el-border-color-lighter);
  transition: border-color 0.15s, transform 0.1s, box-shadow 0.15s;
  position: relative;
  background: var(--el-fill-color-light);
}
.spd-item:hover {
  border-color: var(--el-color-primary-light-5);
  transform: translateY(-1px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.08);
}
.spd-item.is-active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.spd-thumb {
  width: 112px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  position: relative;
}
.spd-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.spd-thumb-text {
  font-size: 28px;
  font-weight: 800;
  color: rgba(255, 255, 255, 0.9);
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  letter-spacing: 1px;
}
.spd-item-body {
  flex: 1;
  min-width: 0;
  padding: 15px 14px;
}
.spd-name {
  font-size: 16px;
  font-weight: 600;
  line-height: 24px;
  color: var(--el-text-color-primary);
  padding-right: 18px;
}
.spd-desc {
  margin-top: 6px;
  font-size: 12px;
  line-height: 19px;
  color: var(--el-text-color-secondary);
}
.spd-check {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
}
.spd-legacy-hint {
  margin-top: 12px;
  padding: 8px 10px;
  border: 1px dashed var(--el-color-warning);
  border-radius: 6px;
  color: var(--el-color-warning-dark-2);
  font-size: 12px;
  line-height: 19px;
}
@media (max-width: 720px) {
  .spd-grid {
    grid-template-columns: 1fr;
  }
}
</style>

<style>
.style-picker-dialog .el-dialog__body {
  padding: 16px 24px 8px;
}
</style>
