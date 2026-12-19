#!/usr/bin/env node
/**
 * ESA 发布守卫：配额预检 / 回滚窗口告警 / 上线后生产版本号确认。
 *
 * 供 .github/workflows/build.yml（受控部署 job）与 scripts/build-deploy.ps1 共用，
 * 上线确认逻辑复用原 build-deploy.ps1:243-268 的 600s / 15s 轮询判据。
 *
 * 用法：
 *   node scripts/esa-deploy-guard.mjs precheck [--routine <name>] [--strict]
 *   node scripts/esa-deploy-guard.mjs confirm  [--routine <name>] [--before <version>]
 *   node scripts/esa-deploy-guard.mjs drill    # 离线演练配额告警，无需 aliyun 凭据
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const DEFAULT_TIMEOUT_SEC = 600;
const DEFAULT_INTERVAL_SEC = 15;
const MAX_VERSIONS = 5;   // ESA 免费版单 routine 最多保留 5 个代码版本
const MIN_ROLLBACK = 3;   // 目标：至少保留 3 个可回滚历史版本

function aliyunJson(args) {
  const out = execFileSync('aliyun', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(out);
}

function routineInfo(routine) {
  return (routine?.Envs || []).find((e) => e.Env === 'production')?.CodeVersion || null;
}

/**
 * 纯函数：在配额约束内规划保留版本与回滚窗口。
 * 保留：在用环境版本 + 最近 minRollback 个非在用历史版本；并为新构建留出 1 个配额槽位。
 */
export function planRetention(versions, envs, {
  maxVersions = MAX_VERSIONS,
  minRollback = MIN_ROLLBACK,
} = {}) {
  const sorted = [...versions].sort((a, b) => String(b.CreateTime).localeCompare(String(a.CreateTime)));
  const inUse = new Set((envs || []).map((e) => String(e.CodeVersion)).filter(Boolean));
  const candidates = sorted.filter((v) => !inUse.has(String(v.CodeVersion)));
  const warnings = [];

  let chosen = candidates.slice(0, minRollback);
  const capacity = Math.max(0, maxVersions - 1 - inUse.size);
  if (chosen.length > capacity) {
    warnings.push(`ESA 免费版配额（${maxVersions} 版）不足以同时保留 ${minRollback} 个回滚版本与 ${inUse.size} 个在用环境；`
      + '需依赖 deploy 分支 Git 历史归档回滚或提升配额，否则推送后可能出现「静默不更新」。');
    chosen = chosen.slice(0, capacity);
  }

  const keep = new Set([...inUse, ...chosen.map((v) => String(v.CodeVersion))]);
  const prod = routineInfo({ Envs: envs });
  const rollbackWindow = [...keep].filter((v) => v !== prod).length;
  if (rollbackWindow < minRollback) {
    warnings.push(`回滚窗口仅 ${rollbackWindow} 版（目标 >= ${minRollback} 版）：`
      + 'deploy 分支每次发布提交均可作为 Git 归档回滚入口（回滚手册 3.2 节），ESA 侧历史版本有限。');
  }

  const obsolete = sorted.filter((v) => !keep.has(String(v.CodeVersion)));
  return { keep, obsolete, rollbackWindow, quotaWarning: warnings.length ? warnings.join(' ') : null };
}

/** 纯函数：判断轮询中的生产版本号是否已切换 */
export function isProductionUpdated(routine, before) {
  const now = routineInfo(routine);
  return Boolean(now && before && now !== before);
}

function exportEnv(key, value) {
  if (process.env.GITHUB_ENV && value) {
    fs.appendFileSync(process.env.GITHUB_ENV, `${key}=${value}\n`);
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}

function precheck(args) {
  const routineName = args.routine || process.env.ESA_ROUTINE_NAME || 'citongshuo';
  const routine = aliyunJson(['esa', 'GetRoutine', '--Name', routineName]);
  const versions = aliyunJson(['esa', 'ListRoutineCodeVersions', '--Name', routineName]).CodeVersions || [];
  const envs = routine.Envs || [];
  const before = routineInfo(routine);
  exportEnv('ESA_PROD_VERSION_BEFORE', before);
  // 供本地 build-deploy.ps1 解析推送前生产版本号（CI 侧走 GITHUB_ENV）
  if (before) console.log(`[precheck] ESA_PROD_VERSION_BEFORE=${before}`);

  const plan = planRetention(versions, envs);
  console.log(`[precheck] 共 ${versions.length} 个代码版本，保留 ${plan.keep.size} 个，可回滚 ${plan.rollbackWindow} 版，清理 ${plan.obsolete.length} 个。`);
  if (plan.quotaWarning) {
    console.error(`[QUOTA ALERT] ${plan.quotaWarning}`);
    if (args.strict) process.exit(1);
  }
  // 仅清理既非在用、也不在保留窗口内的旧版本
  for (const v of plan.obsolete) {
    execFileSync('aliyun', ['esa', 'DeleteRoutineCodeVersion', '--Name', routineName, '--CodeVersion', v.CodeVersion], { stdio: 'ignore' });
    console.log(`[precheck] 已清理旧版本 ${v.CodeVersion}`);
  }
}

function confirm(args) {
  const routineName = args.routine || process.env.ESA_ROUTINE_NAME || 'citongshuo';
  const before = args.before || process.env.ESA_PROD_VERSION_BEFORE;
  if (!before) {
    console.error('[confirm] 缺少推送前生产版本号（--before 或 ESA_PROD_VERSION_BEFORE），无法判定是否上线。');
    process.exit(1);
  }
  const timeoutSec = Number(args.timeout) || DEFAULT_TIMEOUT_SEC;
  const intervalSec = Number(args.interval) || DEFAULT_INTERVAL_SEC;
  const deadline = Date.now() + timeoutSec * 1000;
  let now = null;
  while (Date.now() < deadline) {
    // 复用 build-deploy.ps1:243-268 的等待节奏（默认 15s 轮询一次）
    if (now === null) {
      try {
        const routine = aliyunJson(['esa', 'GetRoutine', '--Name', routineName]);
        if (isProductionUpdated(routine, before)) now = routineInfo(routine);
      } catch { /* 网络抖动不中断轮询 */ }
    }
    if (now) break;
    execFileSync(process.execPath, ['-e', `setTimeout(() => {}, ${intervalSec * 1000})`]);
  }
  if (now) {
    exportEnv('ESA_PROD_VERSION_NOW', now);
    console.log(`[confirm] 已上线，生产版本 ${now}（上一版 ${before}）`);
    return;
  }
  console.error(`[SILENT FAILURE ALERT] 等待 ${timeoutSec} 秒仍未出现新生产版本（上一版 ${before}），ESA 构建可能静默失败。`);
  console.error('[SILENT FAILURE ALERT] 常见原因：配额已满 / production 未绑定 deploy / esa.jsonc 配置有误。');
  console.error(`[SILENT FAILURE ALERT] 排查：aliyun esa GetRoutine --Name ${routineName}`);
  process.exit(1);
}

function drill() {
  // 离线演练：模拟 5 个版本占满 ESA 免费版配额、2 个环境在用，需清理旧版才能留出构建槽位
  const versions = [
    { CodeVersion: 'v5', CreateTime: '2026-12-16T10:00:00Z' },
    { CodeVersion: 'v4', CreateTime: '2026-12-15T10:00:00Z' },
    { CodeVersion: 'v3', CreateTime: '2026-12-14T10:00:00Z' },
    { CodeVersion: 'v2', CreateTime: '2026-12-13T10:00:00Z' },
    { CodeVersion: 'v1', CreateTime: '2026-12-12T10:00:00Z' },
  ];
  const envs = [
    { Env: 'production', CodeVersion: 'v4' },
    { Env: 'staging', CodeVersion: 'v3' },
  ];
  const plan = planRetention(versions, envs);
  if (plan.quotaWarning) {
    console.log('[DRILL][QUOTA ALERT] 配额告警可触发：' + plan.quotaWarning);
    console.log(`[DRILL] 保留 ${[...plan.keep].join(',')}；清理 ${plan.obsolete.map((v) => v.CodeVersion).join(',') || '无'}`);
  } else {
    console.error('[DRILL] 未触发配额告警，演练失败。');
    process.exit(1);
  }
}

// 仅作为 CLI 直接执行时分发命令；被单测 import 时不打印用法也不退出进程
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  const args = parseArgs(process.argv.slice(3));
  if (cmd === 'precheck') precheck(args);
  else if (cmd === 'confirm') confirm(args);
  else if (cmd === 'drill') drill();
  else {
    console.error('用法：node scripts/esa-deploy-guard.mjs precheck|confirm|drill [选项]');
    process.exit(1);
  }
}
