<template>
  <div class="episode-scenes-panel">
    <div class="esp-head">
      <div class="esp-heading">
        <span class="esp-title">场次</span>
        <span class="esp-sub">先拆场，再拆镜头；镜组是场内的生成批次，不重置连戏</span>
      </div>
      <div class="esp-actions">
        <template v-if="scenes.length">
          <el-tag size="small" type="success" effect="plain">
            已拆场 {{ scenes.length }} 场
          </el-tag>
          <el-button
            v-if="canReparse"
            size="small"
            text
            type="primary"
            :loading="parsing"
            :disabled="disabled || parsing || loading || busy"
            @click="$emit('parse')"
          >
            重新拆场
          </el-button>
        </template>
        <el-button
          v-else
          size="small"
          type="primary"
          plain
          :loading="parsing"
          :disabled="disabled || parsing || loading || busy"
          @click="$emit('parse')"
        >
          拆场
        </el-button>
      </div>
    </div>

    <div v-if="loading" class="esp-empty">加载场次中…</div>

    <div v-else-if="scenes.length" class="esp-scenes">
      <div v-for="scene in scenes" :key="scene.id" class="esp-scene">
        <div class="esp-scene-head">
          <span class="esp-scene-badge">场次 {{ scene.scene_no }}</span>
          <span class="esp-scene-title">{{ scene.title || scene.location || '未命名场次' }}</span>
          <span v-if="scene.location || scene.time" class="esp-scene-meta">
            {{ [scene.location, scene.time].filter(Boolean).join(' · ') }}
          </span>
          <span class="esp-scene-stats">{{ scene.group_count || 0 }} 镜组 / {{ scene.shot_count || 0 }} 镜</span>
          <span class="esp-scene-actions">
            <el-button
              class="esp-icon-btn"
              size="small"
              text
              :loading="isRegenerating(sceneKey(scene))"
              :disabled="busy || disabled"
              title="重新生成本场镜头表并重新润色全能提示词（不自动生成图片和视频）"
              aria-label="重新生成本场"
              @click.stop="$emit('regenerate-scene', scene)"
            >
              <el-icon v-if="!isRegenerating(sceneKey(scene))"><Refresh /></el-icon>
            </el-button>
            <el-button
              class="esp-icon-btn"
              size="small"
              text
              type="danger"
              :disabled="busy || disabled || !scene.shot_count"
              title="删除本场全部镜头（保留场次和镜组定义）"
              aria-label="删除本场全部镜头"
              @click.stop="$emit('delete-scene', scene)"
            >
              <el-icon><Delete /></el-icon>
            </el-button>
          </span>
        </div>
        <div v-if="scene.groups && scene.groups.length" class="esp-groups">
          <span
            v-for="group in scene.groups"
            :key="scene.id + '-' + group.group_index"
            class="esp-group-chip"
          >
            <span class="esp-group-name">镜组 {{ Number(group.group_index) + 1 }}</span>
            <span class="esp-group-title">{{ group.title || '未命名镜组' }}</span>
            <span class="esp-group-count">{{ group.shot_count || 0 }} 镜</span>
            <span class="esp-group-actions">
              <el-button
                class="esp-icon-btn esp-group-btn"
                size="small"
                text
                :loading="isRegenerating(groupKey(scene, group))"
                :disabled="busy || disabled"
                title="重新生成该镜组镜头表并重新润色全能提示词（不自动生成图片和视频）"
                aria-label="重新生成该镜组"
                @click.stop="$emit('regenerate-group', scene, group)"
              >
                <el-icon v-if="!isRegenerating(groupKey(scene, group))"><Refresh /></el-icon>
              </el-button>
              <el-button
                class="esp-icon-btn esp-group-btn"
                size="small"
                text
                type="danger"
                :disabled="busy || disabled || !group.shot_count"
                title="删除该镜组镜头（保留场次和镜组定义）"
                aria-label="删除该镜组镜头"
                @click.stop="$emit('delete-group', scene, group)"
              >
                <el-icon><Delete /></el-icon>
              </el-button>
            </span>
          </span>
        </div>
      </div>
      <div v-if="unassignedCount > 0" class="esp-warning">
        还有 {{ unassignedCount }} 个已生成分镜未归入场次/镜组；后续按场次重新生成分镜后会自动归组。
      </div>
      <div v-if="parseModeHint" class="esp-warning esp-warning--muted">{{ parseModeHint }}</div>
    </div>

    <div v-else class="esp-empty">
      尚未拆场。拆场后先确认“场次 → 镜组”，再生成分镜。
    </div>
  </div>
</template>

<script setup>
import { Refresh, Delete } from '@element-plus/icons-vue'

const props = defineProps({
  scenes: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  parsing: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  canReparse: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  regeneratingKey: { type: String, default: '' },
  unassignedCount: { type: Number, default: 0 },
  parseModeHint: { type: String, default: '' },
})
defineEmits(['parse', 'regenerate-scene', 'delete-scene', 'regenerate-group', 'delete-group'])

function sceneKey(scene) {
  return `scene:${scene.id}`
}
function groupKey(scene, group) {
  return `group:${scene.id}:${group.group_index}`
}
function isRegenerating(key) {
  return !!props.regeneratingKey && props.regeneratingKey === key
}
</script>

<style scoped>
.episode-scenes-panel {
  margin: 12px 0 16px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  background: var(--el-fill-color-light);
}
.esp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.esp-heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.esp-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  letter-spacing: 0.04em;
}
.esp-sub {
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}
.esp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.esp-empty {
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}
.esp-scenes {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.esp-scene {
  padding: 9px 11px;
  border-left: 3px solid rgba(20, 184, 166, 0.65);
  border-radius: 2px 10px 10px 2px;
  background: linear-gradient(90deg, rgba(20, 184, 166, 0.08), transparent 80%);
}
.esp-scene-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.esp-scene-badge {
  padding: 1px 8px;
  border-radius: 20px;
  font-size: 11px;
  font-weight: 600;
  color: #0f766e;
  background: rgba(20, 184, 166, 0.14);
  white-space: nowrap;
}
.esp-scene-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.esp-scene-meta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.esp-scene-stats {
  margin-left: auto;
  font-size: 11px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}
.esp-scene-actions {
  display: inline-flex;
  align-items: center;
  gap: 0;
}
.esp-group-actions {
  display: inline-flex;
  align-items: center;
  gap: 0;
  margin-left: 2px;
  padding-left: 3px;
  border-left: 1px solid var(--el-border-color-lighter);
}
.esp-icon-btn {
  padding: 0 3px;
  height: auto;
  min-height: 20px;
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.esp-icon-btn:hover {
  color: var(--el-color-primary);
}
.esp-group-btn {
  font-size: 12px;
}
.esp-groups {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.esp-group-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-bg-color);
  font-size: 11px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
}
.esp-group-name {
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.esp-group-title {
  color: var(--el-text-color-regular);
}
.esp-group-count {
  color: var(--el-text-color-secondary);
}
.esp-warning {
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  color: #b45309;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.25);
}
.esp-warning--muted {
  color: var(--el-text-color-secondary);
  background: transparent;
  border-color: var(--el-border-color-lighter);
}
html.light .esp-scene-badge {
  color: #0f766e;
}
</style>
