-- ComfyUI 引擎接入（C1）：
-- 1) 工作流模板表：workflow JSON + 字段绑定，地址与工作流解耦
-- 2) 任务归属列：提交时固化实例配置，切换 ComfyUI 地址不影响在跑任务

CREATE TABLE IF NOT EXISTS comfy_workflows (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'image',
  workflow_json TEXT NOT NULL,
  bindings      TEXT NOT NULL DEFAULT '{}',
  defaults      TEXT NOT NULL DEFAULT '{}',
  instance_ids  TEXT,
  output_nodes  TEXT,
  requires      TEXT,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT '',
  updated_at    TEXT NOT NULL DEFAULT '',
  deleted_at    TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_comfy_workflows_name
  ON comfy_workflows(name) WHERE deleted_at IS NULL;

ALTER TABLE image_generations ADD COLUMN engine_config_id INTEGER;

ALTER TABLE image_generations ADD COLUMN engine_key TEXT;

ALTER TABLE video_generations ADD COLUMN engine_config_id INTEGER;

ALTER TABLE video_generations ADD COLUMN engine_key TEXT;
