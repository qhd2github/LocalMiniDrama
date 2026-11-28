-- ComfyUI 工作流健康状态：导入/切换实例后做一次预检，把结果缓存到表里，
-- 让工作流列表能直接显示「可用 / 缺节点 / 缺模型」，不用逐个手动预检。

ALTER TABLE comfy_workflows ADD COLUMN health_status TEXT;

ALTER TABLE comfy_workflows ADD COLUMN health_json TEXT;

ALTER TABLE comfy_workflows ADD COLUMN health_checked_at TEXT;
