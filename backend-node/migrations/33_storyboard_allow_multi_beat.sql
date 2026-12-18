-- 每镜是否允许拆成多个子分镜（M>1）。
-- 默认 0：一个镜头只生成一条连续镜头；只有逐镜开启后才允许拆 2–8 个子分镜。
ALTER TABLE storyboards ADD COLUMN allow_multi_beat INTEGER DEFAULT 0;

-- 保留现有已经是多拍形态的提示词：已有「分镜2」的旧镜头默认开启多拍。
UPDATE storyboards
SET allow_multi_beat = 1
WHERE deleted_at IS NULL
  AND (instr(universal_segment_text, '分镜2') > 0 OR instr(universal_segment_text, '分镜 2') > 0);
