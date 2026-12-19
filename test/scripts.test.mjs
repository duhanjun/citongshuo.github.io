import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { assertSite } from '../scripts/assert-site.mjs';
import { planRetention, isProductionUpdated } from '../scripts/esa-deploy-guard.mjs';
import { apiError, withToken, main } from '../scripts/wechat-draft.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-site-'));
  const site = path.join(root, '_site');
  fs.mkdirSync(path.join(root, '_posts'), { recursive: true });
  fs.writeFileSync(path.join(root, '_posts/2026-01-01-sample.md'), '---\ntitle: sample\n---\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    devDependencies: { pagefind: '1.5.2' },
  }));
  fs.copyFileSync(path.join(ROOT, 'security-headers.conf'), path.join(root, 'security-headers.conf'));
  fs.mkdirSync(path.join(site, 'pagefind'), { recursive: true });
  fs.writeFileSync(path.join(site, 'index.html'), '<html><body>ok</body></html>');
  fs.writeFileSync(path.join(site, 'sitemap.xml'), '<urlset/>');
  fs.writeFileSync(path.join(site, 'pagefind/pagefind-entry.json'), JSON.stringify({
    version: '1.5.2',
    languages: { 'zh-cn': { page_count: 1 } },
  }));
  return { root, site };
}

test('assert-site 在干净产物上通过，并在运维文档泄露时失败', () => {
  const { root, site } = makeFixture();
  try {
    assert.deepEqual(assertSite(site, root), []);
    fs.mkdirSync(path.join(site, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(site, 'docs/ROLLBACK.md'), 'ops');
    const errors = assertSite(site, root);
    assert.ok(errors.some((e) => e.includes('_site/docs') || e === '产物包含禁止路径：docs'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('assert-site 拦截不在 CSP 白名单的外部脚本来源', () => {
  const { root, site } = makeFixture();
  try {
    fs.writeFileSync(path.join(site, 'index.html'),
      '<script src="https://evil.example.net/tracker.js"></script>');
    const errors = assertSite(site, root);
    assert.ok(errors.some((e) => e.includes('evil.example.net')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wechat-draft 凭据不进错误消息，错误输出仅含 errcode/errmsg 摘要', () => {
  const err = apiError('拉取草稿列表', { errcode: 40001, errmsg: 'invalid credential', extra: 'SECRET' });
  assert.match(err.message, /errcode=40001/);
  assert.match(err.message, /errmsg=invalid credential/);
  assert.doesNotMatch(err.message, /SECRET|JSON|extra/);
  const url = withToken('draft/batchget', 'TOKEN_SHOULD_NOT_LEAK');
  assert.ok(url.includes('access_token=TOKEN_SHOULD_NOT_LEAK'));
  assert.doesNotMatch(err.message, /TOKEN_SHOULD_NOT_LEAK/);
});

test('wechat-draft --list 与 --dry-run 可离线复跑（mock fetch）', async () => {
  const prevAppid = process.env.WECHAT_MP_APPID;
  const prevSecret = process.env.WECHAT_MP_APPSECRET;
  const prevFetch = globalThis.fetch;
  const prevLog = console.log;
  const logs = [];
  const TOKEN = 'MOCK_SECRET_TOKEN_999';
  process.env.WECHAT_MP_APPID = 'MOCK_APPID';
  process.env.WECHAT_MP_APPSECRET = 'MOCK_APPSECRET';
  console.log = (...args) => logs.push(args.join(' '));
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const body = u.pathname.endsWith('/stable_token')
      ? { access_token: TOKEN }
      : {
          item: [{
            media_id: 'MOCK_MEDIA_ID',
            update_time: 1_700_000_000,
            content: {
              news_item: [{ title: '测试草稿', digest: '摘要', content: '<p>正文内容</p>' }],
            },
          }],
        };
    return { ok: true, json: async () => body };
  };
  try {
    await main(['--list']);
    await main(['--fetch', '测试草稿', '--dry-run']);
    const output = logs.join('\n');
    assert.match(output, /共 1 条草稿/);
    assert.match(output, /dry-run/);
    assert.match(output, /正文内容/);
    assert.doesNotMatch(output, new RegExp(TOKEN));
  } finally {
    globalThis.fetch = prevFetch;
    console.log = prevLog;
    if (prevAppid === undefined) delete process.env.WECHAT_MP_APPID;
    else process.env.WECHAT_MP_APPID = prevAppid;
    if (prevSecret === undefined) delete process.env.WECHAT_MP_APPSECRET;
    else process.env.WECHAT_MP_APPSECRET = prevSecret;
  }
});

test('esa-deploy-guard 规划回滚窗口并触发配额告警', () => {
  const versions = Array.from({ length: 5 }, (_, i) => ({
    CodeVersion: `v${i + 1}`,
    CreateTime: `2026-12-0${i + 1}T00:00:00Z`,
  }));
  const envs = [{ Env: 'production', CodeVersion: 'v5' }];
  const plan = planRetention(versions, envs);
  assert.ok(plan.rollbackWindow >= 3, `回滚窗口应 >=3，实际 ${plan.rollbackWindow}`);
  assert.ok(plan.obsolete.length >= 1);

  const tight = planRetention(versions.slice(0, 4), [
    { Env: 'production', CodeVersion: 'v3' },
    { Env: 'staging', CodeVersion: 'v2' },
  ], { maxVersions: 3, minRollback: 3 });
  assert.ok(tight.quotaWarning, '配额不足时应触发告警');
  assert.equal(isProductionUpdated({ Envs: [{ Env: 'production', CodeVersion: 'v6' }] }, 'v5'), true);
  assert.equal(isProductionUpdated({ Envs: [{ Env: 'production', CodeVersion: 'v5' }] }, 'v5'), false);
});

test('前端注入面静态不变量', () => {
  const snackbar = fs.readFileSync(path.join(ROOT, 'js/snackbar.js'), 'utf8');
  assert.doesNotMatch(snackbar, /actionButton\.innerHTML/);
  assert.match(snackbar, /actionButton\.textContent/);
  const footer = fs.readFileSync(path.join(ROOT, '_includes/footer.html'), 'utf8');
  assert.doesNotMatch(footer, /e\.innerHTML\s*=\s*input/);
  assert.doesNotMatch(footer, /\$\('<a href="'/);
  const archive = fs.readFileSync(path.join(ROOT, 'js/archive.js'), 'utf8');
  assert.doesNotMatch(archive, /\[data-encode="'\s*\+/);
  assert.match(archive, /encodeURIComponent\(_tag\)/);
  // 模板属性插值统一转义
  for (const tpl of [
    '_includes/featured-tags.html', '_includes/intro-header.html',
    '_layouts/keynote.html', '_layouts/post.html', 'archive.html',
  ]) {
    const text = fs.readFileSync(path.join(ROOT, tpl), 'utf8');
    const titleAttrs = text.match(/title="\{\{[^}]*\}\}"/g) || [];
    for (const attr of titleAttrs) assert.match(attr, /\|\s*escape/, `${tpl}: ${attr}`);
  }
});

test('assert-site 同时拦截 _site/docs 与 _site/Docs 回滚手册', () => {
  const { root, site } = makeFixture();
  try {
    for (const dir of ['docs', 'Docs']) {
      fs.mkdirSync(path.join(site, dir), { recursive: true });
      fs.writeFileSync(path.join(site, dir, 'ROLLBACK.md'), 'ops');
      assert.ok(assertSite(site, root).some((e) => e.includes(dir)));
      fs.rmSync(path.join(site, dir), { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prune-pagefind-assets 裁剪未使用资产并保留 UI 资产', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-pagefind-'));
  try {
    for (const name of ['pagefind-ui.js', 'pagefind-component-ui.js', 'pagefind-highlight.js']) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/prune-pagefind-assets.mjs'), dir]);
    assert.ok(fs.existsSync(path.join(dir, 'pagefind-ui.js')));
    assert.ok(!fs.existsSync(path.join(dir, 'pagefind-component-ui.js')));
    assert.ok(!fs.existsSync(path.join(dir, 'pagefind-highlight.js')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('segment-cjk-for-pagefind 仅对正文 CJK 插入零宽空格', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-seg-'));
  try {
    const src = path.join(root, 'src');
    const out = path.join(root, 'out');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'post.html'),
      '<html><head><title>估值赛道</title></head><body><h1 data-pagefind-meta="title">估值赛道</h1><p>估值赛道</p></body></html>');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/segment-cjk-for-pagefind.mjs'), src, out]);
    const html = fs.readFileSync(path.join(out, 'post.html'), 'utf8');
    assert.match(html, /<title>估值赛道<\/title>/);
    assert.match(html, /<h1 data-pagefind-meta="title">估值赛道<\/h1>/);
    assert.match(html, /<p>估​值​赛​道<\/p>/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('build-responsive-images 静态不变量（sharp 未安装，生成行为未实测）', () => {
  const text = fs.readFileSync(path.join(ROOT, 'scripts/build-responsive-images.mjs'), 'utf8');
  assert.match(text, /size >= stat\.size/); // 体积下限：生成物 ≥ 源图则丢弃
  assert.match(text, /withoutEnlargement: true/); // 不放大插值
});
