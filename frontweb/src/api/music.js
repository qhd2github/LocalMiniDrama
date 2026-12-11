import request from '@/utils/request'

export const musicAPI = {
  /** 可用音频工作流（kind=audio） */
  models() {
    return request.get('/music/models')
  },
  list(params) {
    return request.get('/music', { params: params || {} })
  },
  /** body: { drama_id, episode_id, prompt, model } */
  generate(body) {
    return request.post('/music/generate', body)
  },
  remove(id) {
    return request.delete(`/music/${id}`)
  },
}
