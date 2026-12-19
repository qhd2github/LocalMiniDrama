-- 叙事场次（场次 → 镜组 → 镜头）
-- 注意：这里的 episode_scenes 是“剧本场次”，与 scenes 表（地点/场景参考图）不是同一概念。
CREATE TABLE IF NOT EXISTS episode_scenes (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id           INTEGER NOT NULL,
  scene_no             INTEGER NOT NULL DEFAULT 1,
  title                TEXT,
  location             TEXT,
  time                 TEXT,
  characters           TEXT,
  character_ids        TEXT,
  props                TEXT,
  prop_ids             TEXT,
  summary              TEXT,
  source_scene_numbers TEXT,
  source_start_line    INTEGER,
  source_end_line      INTEGER,
  visual_scene_ids     TEXT,
  start_state          TEXT,
  end_state            TEXT,
  plan_json            TEXT,
  status               TEXT DEFAULT 'parsed',
  created_at           TEXT NOT NULL DEFAULT '',
  updated_at           TEXT NOT NULL DEFAULT '',
  deleted_at           TEXT
);

CREATE INDEX IF NOT EXISTS idx_episode_scenes_episode ON episode_scenes(episode_id);

-- storyboards 加上场次与镜组归属（镜组只是生成批次，不重置连戏）
ALTER TABLE storyboards ADD COLUMN episode_scene_id INTEGER;
ALTER TABLE storyboards ADD COLUMN shot_group_index INTEGER;
ALTER TABLE storyboards ADD COLUMN shot_group_title TEXT;

CREATE INDEX IF NOT EXISTS idx_storyboards_episode_scene ON storyboards(episode_scene_id);
