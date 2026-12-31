# 刺桐说社群官网项目

Jekyll 4.4 静态站点：源码在 `main`，发布产物在 `deploy`，由阿里云 ESA 从 `deploy` 构建并托管。
本仓库不存放任何明文密钥或凭据；本地环境变量文件（`.env` / `.env.*`）已被 `.gitignore` 忽略。

站点结构：`/` 为品牌落地页（新设计，独立 `index.html`），`/blog/` 为文章列表（原根 `index.html` 迁移，分页 `paginate_path: /blog/page:num/`），文章详情 URL 保持不变；`/about/` 保留为社群详情与嘉宾阵容页。落地页的 logo 与二维码已本地化到 `img/`，不再依赖外部 CDN。

## 1. 环境与依赖

- Ruby / Node 版本以 `mise.toml` 与 `.github/workflows/build.yml` 为准（Ruby 3.3.x、Node 22）。
- `bundle install`、`npm ci`（锁定文件 `Gemfile.lock`、`package-lock.json`）。
- 本地发布另需 PowerShell、`aliyun` CLI 并配置好对应账号凭据；`scripts/build-responsive-images.mjs` 额外依赖 `sharp`（本地一次性工具，不写入 `package.json`）。

## 2. 本地构建与预览

```bash
bundle install
npm ci
JEKYLL_ENV=production bundle exec jekyll build
node scripts/segment-cjk-for-pagefind.mjs _site .jekyll-cache/pagefind-src
npx --no-install pagefind --site .jekyll-cache/pagefind-src --output-path _site/pagefind
node scripts/prune-pagefind-assets.mjs _site/pagefind
node scripts/assert-site.mjs _site
```

本地预览（不压缩、不含 Pagefind 索引）：

```bash
bundle exec jekyll serve
```

## 3. 测试与产物断言

```bash
npm test                              # node:test，覆盖 scripts/*.mjs 与注入面消毒
ruby test/plugins_test.rb             # Ruby 标准库 minitest，覆盖 _plugins/*.rb
node scripts/assert-site.mjs _site    # CI 与发布脚本共用的产物断言
```

`scripts/assert-site.mjs` 同时校验：核心产物存在、禁止路径不存在（含 `_site/docs`、`_site/Docs`）、
Pagefind 版本与 `package.json` 一致、索引页数与 `_posts` 文章数一致、
`_site` 中外部脚本来源均在 `security-headers.conf` 的 CSP 白名单内。

## 4. 发布链路

```text
main（源码） -> CI 构建/测试/产物断言 -> deploy 分支（仅 _site + esa.jsonc） -> ESA -> production
```

- **受控 CI（首选）**：推送到 `main` 触发 `.github/workflows/build.yml`；`build` job 只读权限负责测试与构建，`deploy` job 在 `production` 受保护环境下凭环境 secrets 同步产物、做配额守卫并确认上线版本。
- **本地兜底**：在干净的 `main` 工作区执行 `./scripts/build-deploy.ps1 -Message "提交说明"`；`-NoPush` 仅本地构建与提交、不推送也不清理 ESA 版本。
- 两种路径共用 `scripts/assert-site.mjs`（产物断言）与 `scripts/esa-deploy-guard.mjs`（配额守卫、上线确认）。
- 配额与静默失败告警演练（离线、无需 ESA 凭据）：`node scripts/esa-deploy-guard.mjs drill`。

## 5. 环境变量（禁止入库）

| 变量 | 用途 |
| --- | --- |
| `JEKYLL_ENV` | `production` 时启用 `jekyll-minifier` 压缩 |
| `WECHAT_MP_APPID` / `WECHAT_MP_APPSECRET` | `scripts/wechat-draft.mjs` 抓取公众号草稿，读取环境变量，占位符 `__FILL_ME__` 会拦截 |
| `ALIYUN_ACCESS_KEY_ID` / `ALIYUN_ACCESS_KEY_SECRET` | ESA 配额守卫与上线确认，受控 CI 中来自环境 secrets，本地来自 `aliyun` CLI 配置 |
| `ESA_ROUTINE_NAME` | ESA routine 名，默认取 `esa.jsonc` 的 `name` |

## 6. 回滚入口

完整运维手册在仓库内 `docs/ROLLBACK.md`（已通过 `_config.yml exclude` 与产物断言阻断进入 `_site`）。
入口摘要：先定位 `deploy` 分支与 ESA 两侧上一版，再按手册第 3 节选择 ESA 版本回退 / `deploy` 分支 revert / 源码 revert。
`deploy` 分支只 revert，禁止 force push 与 `reset --hard`。

## 7. 需要保留的不变量

- 凭据只走环境变量或 CI 环境 secrets，不写入源码、配置、日志与 URL 错误消息。
- `_site` 只提交到 `deploy` 分支，不提交进 `main`；运维文档与工具配置不得进入 `_site`。
- 前端自托管 jQuery / Bootstrap / Font Awesome，避免 CDN 可用性与供应链风险；外部脚本须有 SRI 或处于 CSP 白名单。
- 第三方 action 固定 40 位 commit SHA；新增依赖需同步复核锁文件与最小 `permissions`。
- Service Worker 采用版本化缓存与白名单，HTML 为 network-first、静态资源为 SWR。

## 8. 安全上报

见 `SECURITY.md`。
