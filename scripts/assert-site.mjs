#!/usr/bin/env node
/**
 * 共享产物断言：CI (.github/workflows/build.yml) 与本地发布脚本 (scripts/build-deploy.ps1)
 * 共用同一判据，消除两处重复实现导致的漂移。
 *
 * 用法：node scripts/assert-site.mjs [siteDir]   （默认 _site）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED = ['index.html', 'sitemap.xml', 'pagefind/pagefind-entry.json'];
const FORBIDDEN = [
  '2026-11-03',
  'esa.jsonc',
  'docs',
  'Docs',
  'docs/ROLLBACK.md',
  'Docs/ROLLBACK.md',
  'README.md',
  'SECURITY.md',
  'security-headers.conf',
  'scripts',
];

function walkHtml(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkHtml(full));
    else if (ent.name.endsWith('.html')) out.push(full);
  }
  return out;
}

function cspScriptHosts(rootDir) {
  const conf = path.join(rootDir, 'security-headers.conf');
  if (!fs.existsSync(conf)) return new Set();
  const line = fs.readFileSync(conf, 'utf8').split(/\r?\n/)
    .find((l) => l.startsWith('Content-Security-Policy'));
  if (!line) return new Set();
  const directive = line.split(';').map((s) => s.trim())
    .find((s) => s.startsWith('script-src '));
  if (!directive) return new Set();
  return new Set(directive.split(/\s+/)
    .filter((s) => /^https:\/\/[^/]+$/.test(s))
    .map((s) => new URL(s).host.toLowerCase()));
}

export function assertSite(siteDir = '_site', rootDir = ROOT) {
  const errors = [];
  const base = path.isAbsolute(siteDir) ? siteDir : path.resolve(rootDir, siteDir);

  for (const rel of REQUIRED) {
    if (!fs.existsSync(path.join(base, rel))) errors.push(`缺少必需产物：${rel}`);
  }
  for (const rel of FORBIDDEN) {
    if (fs.existsSync(path.join(base, rel))) errors.push(`产物包含禁止路径：${rel}`);
  }

  const entryPath = path.join(base, 'pagefind/pagefind-entry.json');
  if (fs.existsSync(entryPath)) {
    let entry;
    try {
      entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    } catch (e) {
      errors.push(`pagefind-entry.json 解析失败：${e.message}`);
    }
    if (entry) {
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
      const expected = pkg.devDependencies?.pagefind;
      if (entry.version !== expected) {
        errors.push(`Pagefind 版本 ${entry.version} 与 package.json 固定的 ${expected} 不一致`);
      }
      const indexed = Object.values(entry.languages || {})
        .reduce((sum, lang) => sum + (Number(lang.page_count) || 0), 0);
      const postsDir = path.join(rootDir, '_posts');
      const posts = fs.existsSync(postsDir)
        ? fs.readdirSync(postsDir).filter((f) => f.endsWith('.md')).length
        : 0;
      if (indexed !== posts) {
        errors.push(`Pagefind 索引页数 ${indexed} 与文章数 ${posts} 不一致`);
      }
    }
  }

  // 外部脚本来源必须在 CSP 白名单内（SRI 无法离线计算时的第二道防线）
  const whitelist = cspScriptHosts(rootDir);
  const external = new Set();
  const scriptSrcRe = /<script\b[^>]*\bsrc\s*=\s*["'](?:https?:)?\/\/([^/"'\s?#]+)/gi;
  const jsAssignRe = /\.src\s*=\s*["']\/\/([^/"'\s?#]+)/g;
  for (const file of walkHtml(base)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(scriptSrcRe)) external.add(m[1].toLowerCase());
    for (const m of text.matchAll(jsAssignRe)) external.add(m[1].toLowerCase());
  }
  for (const host of external) {
    if (!whitelist.has(host)) {
      errors.push(`外部脚本来源 ${host} 不在 security-headers.conf 的 CSP script-src 白名单内`);
    }
  }

  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = assertSite(process.argv[2] || '_site', ROOT);
  if (errors.length) {
    for (const e of errors) console.error(`[assert-site] ${e}`);
    process.exit(1);
  }
  console.log('[assert-site] 产物断言通过。');
}
