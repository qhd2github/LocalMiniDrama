-- 步骤产出内容指纹：用于审批后检测外部编辑/重新生成造成的漂移
ALTER TABLE production_steps ADD COLUMN output_hash TEXT;
