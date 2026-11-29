import request from '@/utils/request'

export const characterAPI = {
  get(characterId) {
    return request.get(`/characters/${characterId}`)
  },
  generateImage(characterId, model, style, resolution) {
    return request.post(`/characters/${characterId}/generate-image`, { model, style, resolution })
  },
  generatePrompt(characterId, model, style) {
    return request.post(`/characters/${characterId}/generate-prompt`, { model, style })
  },
  // ── 角色造型（character_looks）：同一角色按剧集切换服装 ──
  listLooks(characterId) {
    return request.get(`/characters/${characterId}/looks`)
  },
  createLook(characterId, data) {
    return request.post(`/characters/${characterId}/looks`, data || {})
  },
  updateLook(lookId, data) {
    return request.put(`/characters/looks/${lookId}`, data || {})
  },
  deleteLook(lookId) {
    return request.delete(`/characters/looks/${lookId}`)
  },
  /** 为造型生成一张参考图（单人正面、纯色背景） */
  generateLookImage(characterId, lookId, data) {
    return request.post(`/characters/${characterId}/looks/${lookId}/generate-image`, data || {})
  },
  /** 设定图生成完成后：裁出正面全身格作为造型图 */
  cropLookFrontPanel(lookId, data) {
    return request.post(`/characters/looks/${lookId}/crop-front-panel`, data || {}, { silent: true })
  },
  /** 批量拿某集各角色的当前造型（用于视频参考图按集换装） */
  batchLooks(characterIds, episodeId) {
    return request.get('/characters/looks/batch', {
      params: {
        character_ids: (characterIds || []).join(','),
        episode_id: episodeId ?? ''
      },
      silent: true
    })
  },
  batchGenerateImages(characterIds, model, style, resolution) {
    return request.post('/characters/batch-generate-images', {
      character_ids: characterIds.map(String),
      model,
      style,
      resolution
    })
  },
  update(characterId, data) {
    return request.put(`/characters/${characterId}`, data)
  },
  putImage(characterId, data) {
    return request.put(`/characters/${characterId}/image`, data)
  },
  putRefImage(characterId, refImagePath) {
    return request.put(`/characters/${characterId}/image`, { ref_image: refImagePath })
  },
  delete(characterId) {
    return request.delete(`/characters/${characterId}`)
  },
  addToLibrary(characterId, body) {
    return request.post(`/characters/${characterId}/add-to-library`, body || {})
  },
  addToMaterialLibrary(characterId) {
    return request.post(`/characters/${characterId}/add-to-material-library`, {})
  },
  addToTeamLibrary(characterId, body = {}) {
    return request.post(`/characters/${characterId}/add-to-team-library`, body)
  },
  extractFromImage(characterId) {
    return request.post(`/characters/${characterId}/extract-from-image`, {})
  },
  extractAnchors(characterId) {
    return request.post(`/characters/${characterId}/extract-anchors`, {})
  },
  sd2Certify(characterId) {
    return request.post(`/characters/${characterId}/sd2-certify`, {})
  },
  sd2CertifyRefresh(characterId) {
    return request.post(`/characters/${characterId}/sd2-certify/refresh`, {})
  },
  sd2VoiceUpload(characterId, file) {
    const form = new FormData()
    form.append('file', file)
    return request.post(`/characters/${characterId}/sd2-voice-upload`, form, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  sd2VoiceRefresh(characterId) {
    return request.post(`/characters/${characterId}/sd2-voice-refresh`, {})
  }
}
