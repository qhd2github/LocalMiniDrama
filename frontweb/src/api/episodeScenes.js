import request from '@/utils/request'

export const episodeScenesAPI = {
  /** 获取本集叙事场次（含镜组与分镜计数） */
  list(episodeId) {
    return request.get(`/episodes/${episodeId}/scenes`)
  },
  /** 按“先场景、后镜头”原则拆场：优先剧本场号；无场号时调用文本模型 */
  parse(episodeId, body = {}) {
    return request.post(`/episodes/${episodeId}/scenes/parse`, body)
  },
  /** 更新场次元信息（标题/地点/时间/状态等） */
  update(sceneId, body = {}) {
    return request.put(`/episode-scenes/${sceneId}`, body)
  },
  /**
   * 重新生成某场次、某镜组的镜头表（只重做镜头表，不直接生成图片/视频）。
   * @param {number|string} episodeId
   * @param {number|string} sceneId
   * @param {number|string} groupIndex 0-based 镜组序号
   */
  regenerateGroup(episodeId, sceneId, groupIndex, body = {}) {
    return request.post(`/episodes/${episodeId}/scenes/${sceneId}/groups/${groupIndex}/regenerate`, body || {})
  },
}
