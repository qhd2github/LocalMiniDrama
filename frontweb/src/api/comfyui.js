import request from '@/utils/request'

/** ComfyUI 工作流管理与实例探针（见 docs/plans/2026-11-27-comfyui-integration.md） */
export const comfyuiAPI = {
  listWorkflows(kind) {
    return request.get('/comfyui/workflows', { params: kind ? { kind } : {} })
  },
  getWorkflow(id) {
    return request.get(`/comfyui/workflows/${id}`)
  },
  createWorkflow(body) {
    return request.post('/comfyui/workflows', body)
  },
  updateWorkflow(id, body) {
    return request.put(`/comfyui/workflows/${id}`, body)
  },
  deleteWorkflow(id) {
    return request.delete(`/comfyui/workflows/${id}`)
  },
  preflight(id, body) {
    return request.post(`/comfyui/workflows/${id}/preflight`, body || {})
  },
  dryRun(id, body) {
    return request.post(`/comfyui/workflows/${id}/dry-run`, body || {})
  },
  testRun(id, body) {
    return request.post(`/comfyui/workflows/${id}/test`, body || {})
  },
  /** 批量刷新工作流健康状态（节点/模型是否齐全） */
  checkHealth(body) {
    return request.post('/comfyui/workflows/health', body || {})
  },
  /** 从 ComfyUI 实例的 /userdata 批量导入已保存的工作流（UI 格式自动转 API 格式） */
  importFromInstance(body) {
    return request.post('/comfyui/workflows/import-instance', body || {})
  },
  /** 一键接入：按地址创建/更新图像·视频·超分配置并导入该实例的全部工作流（同名覆盖） */
  provision(body) {
    return request.post('/comfyui/provision', body || {})
  },
  systemStats(params) {
    return request.get('/comfyui/instances/system-stats', { params })
  },
  queue(params) {
    return request.get('/comfyui/instances/queue', { params })
  }
}
