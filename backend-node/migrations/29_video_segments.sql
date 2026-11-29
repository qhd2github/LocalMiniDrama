-- 分镜视频「按幕拆分」：一条 15s 里塞多幕时第二次转场附近会崩，
-- 改成每幕单独生成（尾帧→下段首帧承接），最后 ffmpeg 拼接。
-- 分段记录的 storyboard_id 留空（避免逐段覆盖分镜成片），用下面两列关联分镜。

ALTER TABLE video_generations ADD COLUMN segment_storyboard_id INTEGER;
ALTER TABLE video_generations ADD COLUMN segment_index INTEGER;

CREATE INDEX IF NOT EXISTS idx_video_gen_segment ON video_generations (segment_storyboard_id, segment_index);
