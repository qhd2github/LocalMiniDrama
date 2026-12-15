const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const REPO = 'qhd2github/LocalMiniDrama';
const TAG = 'v1.2.14';
const OUT = path.join(process.cwd(), 'desktop', 'release-20261214');
const token = () => {
  const out = execSync('git credential fill', { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
  return (out.match(/^password=(.*)$/m) || [])[1].trim();
};
const api = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const req = https.request({ host: 'api.github.com', path: p, method, headers: { Authorization: `token ${token()}`, 'User-Agent': 'lmd', Accept: 'application/vnd.github+json', ...headers } }, (res) => {
    let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d }));
  });
  req.on('error', reject); if (body) req.write(body); req.end();
});
const BODY = `## 本次更新

### 新增：背景音乐（合成视频下方）
- 卡片内输入**风格描述**（如「紧张悬疑，弦乐持续低音，鼓点渐强」），选音频工作流即可生成
- 产物落盘到 \`projects/<项目>/music/\`，可在线播放、删除
- 音频元素支持**拖到剪映 / Premiere / 文件夹**（与视频同一套原生拖拽）

### ComfyUI 音频工作流
- \`comfy_workflows\` 新增 \`audio\` 类型，「工作流管理」下拉可直接标记
- 生成走通用链路：注入 \`positive\`/\`seed\` 绑定 → 提交 → 轮询 → 按 \`kind=audio\` 收产物
- 没装音频工作流时点生成会明确提示「还没有「音频」类型的工作流」

### 修复
- 上一版误删了拖拽助手函数（\`prefetchDragPath\`/\`onMediaDragStart\`/\`sbVideoLocalUrl\`），
  模板仍在引用导致拖拽失效 —— 已恢复

安装包：
- \`LocalMiniDrama Setup 1.2.14.exe\` — 安装版
- \`LocalMiniDrama 1.2.14.exe\` — 免安装版`;
(async () => {
  const rel = await api('POST', `/repos/${REPO}/releases`, JSON.stringify({ tag_name: TAG, name: 'v1.2.14 — 背景音乐生成', body: BODY, draft: false, prerelease: false }), { 'Content-Type': 'application/json' });
  if (rel.status !== 201) { console.log('创建失败', rel.status, rel.body.slice(0, 300)); process.exit(1); }
  const j = JSON.parse(rel.body);
  console.log('release:', j.html_url);
  for (const name of ['LocalMiniDrama Setup 1.2.14.exe', 'LocalMiniDrama 1.2.14.exe']) {
    const file = path.join(OUT, name);
    const size = fs.statSync(file).size;
    const u = new URL(j.upload_url.replace('{?name,label}', ''));
    u.searchParams.set('name', name);
    await new Promise((resolve, reject) => {
      const req = https.request({ host: u.host, path: u.pathname + u.search, method: 'POST', headers: { Authorization: `token ${token()}`, 'User-Agent': 'lmd', 'Content-Type': 'application/octet-stream', 'Content-Length': size } }, (res) => {
        let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) { console.log('✓', name, (size / 1048576).toFixed(0) + 'MB'); resolve(); }
          else { console.log('✗', name, res.statusCode, d.slice(0, 150)); reject(new Error('up')); }
        });
      });
      req.on('error', reject);
      fs.createReadStream(file).pipe(req);
    });
  }
  console.log('完成');
})();
