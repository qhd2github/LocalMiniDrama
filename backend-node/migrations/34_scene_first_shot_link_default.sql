-- 每个叙事场次的第一镜默认关闭「参考上一分镜画面」。
-- 第一镜不引用上一场次的尾帧，避免跨场次误连戏；单个镜头仍可手动重新开启。
-- 这个目录里的 SQL 每次启动都会重跑，所以用 global_settings 记一次标记，避免以后每次重启覆盖用户手动开启。
CREATE TABLE IF NOT EXISTS global_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
UPDATE storyboards
SET link_tail_prev = 0
WHERE deleted_at IS NULL
  AND episode_scene_id IS NOT NULL
  AND episode_scene_id IN (SELECT id FROM episode_scenes WHERE deleted_at IS NULL)
  AND id = (
    SELECT s2.id
    FROM storyboards s2
    WHERE s2.deleted_at IS NULL
      AND s2.episode_id = storyboards.episode_id
      AND s2.episode_scene_id = storyboards.episode_scene_id
    ORDER BY s2.storyboard_number ASC, s2.id ASC
    LIMIT 1
  )
  AND NOT EXISTS (
    SELECT 1 FROM global_settings WHERE key = 'scene_first_shot_link_default_v1'
  );
INSERT OR IGNORE INTO global_settings (key, value, updated_at)
VALUES ('scene_first_shot_link_default_v1', '1', datetime('now'));
