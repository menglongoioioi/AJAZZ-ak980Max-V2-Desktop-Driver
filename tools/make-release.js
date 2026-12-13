#!/usr/bin/env node
/**
 * 用 GitHub API 建 Release 并上传附件（不需要 gh CLI）。
 *
 *   node tools/make-release.js <token> <tag> <zip路径> [标题]
 *
 * 例：
 *   node tools/make-release.js ghp_xxx v1.1.0 ../dist/AK980MAX-Driver-v1.1.0-win-x64.zip
 *
 * token 需要 repo 权限；用完请到 Settings → Developer settings 删除。
 */
const fs = require('fs');
const path = require('path');

const [token, tag, zipPath, titleArg] = process.argv.slice(2);
if (!token || !tag || !zipPath) {
  console.error('usage: node tools/make-release.js <token> <tag> <zip> [title]');
  process.exit(1);
}
if (!fs.existsSync(zipPath)) {
  console.error('zip not found:', zipPath);
  process.exit(1);
}

// 从 package.json 的 repository 字段取 owner/repo
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const repoUrl = typeof pkg.repository === 'string'
  ? pkg.repository
  : (pkg.repository && pkg.repository.url) || '';
const m = repoUrl.match(/github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/);
if (!m) {
  console.error('package.json 缺少 repository 字段（owner/repo）');
  process.exit(1);
}
const owner = m[1];
const repo = m[2].replace(/\.git$/, '');

const H = {
  Authorization: 'Bearer ' + token,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'make-release',
  'X-GitHub-Api-Version': '2022-11-28'
};
const API = `https://api.github.com/repos/${owner}/${repo}`;

async function main() {
  let release;
  const exist = await fetch(`${API}/releases/tags/${tag}`, { headers: H });
  if (exist.status === 200) {
    release = await exist.json();
    console.log('release 已存在:', release.html_url);
  } else {
    const bodyPath = path.join(__dirname, '..', 'docs', `release-${tag}.md`);
    const body = fs.existsSync(bodyPath)
      ? fs.readFileSync(bodyPath, 'utf8')
      : `## ${tag}\n\n详见仓库 README。`;

    const res = await fetch(`${API}/releases`, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, H),
      body: JSON.stringify({
        tag_name: tag,
        target_commitish: 'main',
        name: titleArg || tag,
        body,
        draft: false,
        prerelease: false
      })
    });
    const text = await res.text();
    if (!res.ok) throw new Error('create release failed ' + res.status + ' ' + text.slice(0, 400));
    release = JSON.parse(text);
    console.log('release 已创建:', release.html_url);
  }

  const size = fs.statSync(zipPath).size;
  const name = path.basename(zipPath);
  console.log(`上传 ${name}（${(size / 1048576).toFixed(1)} MB）…`);

  const t0 = Date.now();
  const up = await fetch(
    `https://uploads.github.com/repos/${owner}/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
    {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/zip', 'Content-Length': String(size) }, H),
      body: fs.createReadStream(zipPath),
      duplex: 'half'
    }
  );
  const upText = await up.text();
  if (!up.ok) throw new Error('upload failed ' + up.status + ' ' + upText.slice(0, 400));
  const asset = JSON.parse(upText);
  console.log(`完成，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log('下载地址:', asset.browser_download_url);
}

main().catch((e) => {
  console.error('ERROR', e.message);
  process.exit(1);
});
