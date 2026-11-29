-- 角色造型（同一角色的多套服装/妆造）
-- 用途：短剧里同一个人在不同集数换装。身份由 identity_anchors 锁定（已剥离服装），
-- 造型由本表提供「服装文本 + 造型参考图」，生成分镜图/视频参考图时按分镜所属剧集挑选。

CREATE TABLE IF NOT EXISTS character_looks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL,
  episode_id   INTEGER,                       -- NULL = 全剧默认造型
  name         TEXT NOT NULL DEFAULT '',      -- 如「第3集-红色礼服」
  costume_text TEXT NOT NULL DEFAULT '',      -- 服装/妆造描述（注入提示词的 Costume 行）
  image_url    TEXT,                          -- 造型参考图（本地相对路径或 http）
  is_default   INTEGER NOT NULL DEFAULT 0,    -- 同一 character+episode 内默认选中
  created_at   TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL DEFAULT '',
  deleted_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_character_looks_char ON character_looks (character_id, episode_id);
