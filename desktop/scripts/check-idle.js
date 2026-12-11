'use strict';

/**
 * 打包前守卫：还有生成任务在跑就不要打包。
 *
 * 为什么需要：打包会删/重建 desktop/backend-app 并写几百 MB 产物，
 * Windows 下会误触发正在运行的 `node --watch` 重启，
 * 直接把在跑的 LLM 流 / 视频轮询掐断（前端表现为 500 或"生成失败"）。
 *
 * 用法：node scripts/check-idle.js [--force]
 * 退出码 1 = 忙，别打包。
 */

const fs = require('fs');
const path = require('path');

const force = process.argv.includes('--force');
const repoRoot = path.join(__dirname, '..', '..');
const dbPath = path.join(repoRoot, 'backend-node', 'data', 'drama_generator.db');

if (!fs.existsSync(dbPath)) {
  console.log('[check-idle] 没有数据库（首次打包？），跳过检查');
  process.exit(0);
}

let Database;
try {
  Database = require('better-sqlite3');
} catch (_) {
  console.log('[check-idle] 找不到 better-sqlite3，跳过检查');
  process.exit(0);
}

let busy = { img: 0, vid: 0, tasks: 0 };
try {
  const db = new Database(dbPath, { readonly: true });
  busy = db
    .prepare(
      `SELECT
         (SELECT count(*) FROM image_generations WHERE status IN ('pending','processing')) img,
         (SELECT count(*) FROM video_generations WHERE status IN ('pending','processing')) vid,
         (SELECT count(*) FROM async_tasks WHERE status IN ('pending','processing')) tasks`
    )
    .get();
  db.close();
} catch (err) {
  console.log('[check-idle] 读数据库失败（可能被占用），跳过检查:', err.message);
  process.exit(0);
}

const total = (busy.img || 0) + (busy.vid || 0) + (busy.tasks || 0);
if (total === 0) {
  console.log('[check-idle] 没有在跑的任务，可以打包');
  process.exit(0);
}

const summary = `图片生成 ${busy.img || 0} / 视频生成 ${busy.vid || 0} / 后台任务 ${busy.tasks || 0}`;
if (force) {
  console.log(`[check-idle] ⚠️ 仍有任务在跑（${summary}），--force 已忽略，继续打包`);
  process.exit(0);
}
console.error(`[check-idle] ❌ 还有任务在跑：${summary}`);
console.error('[check-idle] 打包会触发 --watch 重启、掐断这些任务。');
console.error('[check-idle] 等它们跑完再打包；确实要打就加 --force。');
process.exit(1);
