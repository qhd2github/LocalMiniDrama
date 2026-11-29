import request from '@/utils/request'

export const imagesAPI = {
  list(params) {
    return request.get('/images', { params: params || {} })
  },
  get(id) {
    return request.get(`/images/${id}`)
  },
  create(data) {
    return request.post('/images', data)
  },
  upload(data) {
    return request.post('/images/upload', data)
  },
  /** 生成耗时预估（按模型 + 长边档位，基于本机历史实测中位数）；可选请求：失败静默降级，不弹提示 */
  estimate(params) {
    return request.get('/images/estimate', { params: params || {}, silent: true })
  },
  delete(id) {
    return request.delete(`/images/${id}`)
  }
}
