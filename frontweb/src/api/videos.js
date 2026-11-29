import request from '@/utils/request'

export const videosAPI = {
  list(params) {
    return request.get('/videos', { params: params || {} })
  },
  /** 创建单条分镜视频生成任务，body: { drama_id, storyboard_id, prompt, image_url?, model?, ... } */
  create(body) {
    return request.post('/videos', body)
  },
  /** 失败后复用已存上游 task 继续轮询，返回 video_generations 记录（含 task_id） */
  resumePoll(id) {
    return request.post(`/videos/${id}/resume-poll`)
  },
  /** 按幕拆分生成：每个子分镜单独出片（尾帧承接），后端串行执行并拼接 */
  segmented(storyboardId, body) {
    return request.post(`/videos/storyboard/${storyboardId}/segmented`, body || {})
  },
  /** 查询某分镜的分幕生成记录 */
  listSegments(storyboardId) {
    return request.get(`/videos/storyboard/${storyboardId}/segments`)
  },
}
