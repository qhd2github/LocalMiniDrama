-- 自动制片流水线：制片单与步骤状态
CREATE TABLE IF NOT EXISTS productions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drama_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  premise TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  current_step TEXT,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS production_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  production_id INTEGER NOT NULL,
  episode_id INTEGER,
  step_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  approval TEXT NOT NULL DEFAULT 'auto',
  approval_comment TEXT,
  approved_at TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  input_hash TEXT,
  artifact_json TEXT,
  task_id TEXT,
  error_msg TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  deleted_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_production_steps_unique ON production_steps (production_id, COALESCE(episode_id, 0), step_key);
CREATE INDEX IF NOT EXISTS idx_production_steps_production ON production_steps (production_id);
CREATE INDEX IF NOT EXISTS idx_productions_drama ON productions (drama_id);
