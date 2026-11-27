-- ComfyUI 引擎接入（C1 补丁）：记录上游任务 id（comfyui prompt_id），
-- 便于「这张图是哪个工作流 / 哪台实例 / ComfyUI 里哪个任务」三方对齐。

ALTER TABLE image_generations ADD COLUMN engine_ref TEXT;

ALTER TABLE video_generations ADD COLUMN engine_ref TEXT;
