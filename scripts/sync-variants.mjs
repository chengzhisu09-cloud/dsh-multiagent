#!/usr/bin/env node
// MARK:sync-variants — 主仓改动自动同步到变体仓（multiagent-codex / multiagent-agy）：
// 归一化 LF 三方合并（git merge-file）+ 保留变体原 EOL（CRLF/LF）+ 保护变体差异字段 + 三仓 check/test 自动验收 + 失败全量回滚。
import { readFile, writeFile, unlink, mkdtemp, rm, readdir, access, mkdir } from 'node:fs/promises';
import { join, resolve, dirname, relative } from 'node:path';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const MAIN_ONLY_EXACT = new Set([
  'lib/dsh-lead.js',
  '.project-context.md',
  'package.json',
  'cordis.patch.yml',
  'test/sync-variants.test.mjs',
]);

export const MAIN_ONLY_PREFIXES = ['scripts/'];

export function toPosix(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isMainOnlyFile(relPath) {
  const norm = toPosix(relPath);
  if (MAIN_ONLY_EXACT.has(norm)) return true;
  return MAIN_ONLY_PREFIXES.some((prefix) => norm.startsWith(prefix));
}

export function detectEol(text) {
  return String(text).includes('\r\n') ? '\r\n' : '\n';
}

export function normalizeLf(text) {
  return String(text).replace(/\r\n/g, '\n');
}

export function applyEol(lfText, eol) {
  const norm = normalizeLf(lfText);
  return eol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
}

export function parseArgs(argv, defaults = {}) {
  const defaultMain = defaults.mainDir || resolve(__dirname, '..');
  const defaultVariants = defaults.variantDirs || [
    resolve(defaultMain, '..', 'multiagent-codex'),
    resolve(defaultMain, '..', 'multiagent-agy'),
  ];
  const opts = {
    files: [],
    base: 'HEAD',
    to: 'WORKTREE',
    mainDir: defaultMain,
    variantDirs: defaultVariants,
    dryRun: false,
    allowDirty: false,
    skipVerify: false,
    help: false,
  };
  let variantsExplicit = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '-n') opts.dryRun = true;
    else if (a === '--allow-dirty') opts.allowDirty = true;
    else if (a === '--skip-verify') opts.skipVerify = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--files' && argv[i + 1]) {
      opts.files.push(...argv[++i].split(',').map((s) => toPosix(s.trim())).filter(Boolean));
    } else if (a.startsWith('--files=')) {
      opts.files.push(...a.slice(8).split(',').map((s) => toPosix(s.trim())).filter(Boolean));
    } else if (a === '--base' && argv[i + 1]) {
      opts.base = argv[++i];
    } else if (a.startsWith('--base=')) {
      opts.base = a.slice(7);
    } else if (a === '--to' && argv[i + 1]) {
      opts.to = argv[++i];
    } else if (a.startsWith('--to=')) {
      opts.to = a.slice(5);
    } else if (a === '--main' && argv[i + 1]) {
      opts.mainDir = resolve(argv[++i]);
      if (!variantsExplicit) {
        opts.variantDirs = [
          resolve(opts.mainDir, '..', 'multiagent-codex'),
          resolve(opts.mainDir, '..', 'multiagent-agy'),
        ];
      }
    } else if (a.startsWith('--main=')) {
      opts.mainDir = resolve(a.slice(7));
      if (!variantsExplicit) {
        opts.variantDirs = [
          resolve(opts.mainDir, '..', 'multiagent-codex'),
          resolve(opts.mainDir, '..', 'multiagent-agy'),
        ];
      }
    } else if (a === '--variants' && argv[i + 1]) {
      variantsExplicit = true;
      opts.variantDirs = argv[++i].split(',').map((s) => s.trim()).filter(Boolean).map((p) => resolve(p));
    } else if (a.startsWith('--variants=')) {
      variantsExplicit = true;
      opts.variantDirs = a.slice(11).split(',').map((s) => s.trim()).filter(Boolean).map((p) => resolve(p));
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  opts.files = [...new Set(opts.files)];
  return opts;
}

export function printHelp() {
  console.log(`用法:
  node scripts/sync-variants.mjs [选项]

选项:
  --files <a,b,...>     要同步的相对路径（逗号分隔，可重复；省略则自动取相对 --base 的改动）
  --base <ref>          主仓对比基线（默认 HEAD；同步已提交改动可传 HEAD~1）
  --to <ref>            主仓目标版本（默认 WORKTREE，即当前工作区）
  --main <dir>          主仓路径（默认本脚本上级目录）
  --variants <d1,d2>    变体仓路径（默认 ../multiagent-codex,../multiagent-agy）
  --dry-run, -n         演练模式：执行合并与保护校验，不写入磁盘
  --allow-dirty         允许变体目标文件已有未提交改动
  --skip-verify         跳过 node --check / node --test（仅调试用）
  --help, -h            显示帮助

示例:
  node scripts/sync-variants.mjs --files lib/store.js,lib/index.js --dry-run
  node scripts/sync-variants.mjs --files lib/providers.js
  node scripts/sync-variants.mjs --base HEAD~1 --files lib/store.js`);
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  try {
    const stdout = execFileSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, status: 0, stdout, stderr: '' };
  } catch (err) {
    if (allowFail) {
      return {
        ok: false,
        status: typeof err.status === 'number' ? err.status : 1,
        stdout: String(err.stdout || ''),
        stderr: String(err.stderr || err.message || ''),
      };
    }
    const detail = String(err.stderr || err.message || '').trim();
    throw new Error(`git -C ${repoDir} ${args.join(' ')} 失败: ${detail}`);
  }
}

function readGitBlob(repoDir, ref, posixPath) {
  const res = runGit(repoDir, ['show', `${ref}:${posixPath}`], { allowFail: true });
  return res.ok ? res.stdout : null;
}

async function readFileIfExists(fullPath) {
  try {
    return await readFile(fullPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function readBufferIfExists(fullPath) {
  try {
    return await readFile(fullPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

export function detectChangedFiles(mainDir, base = 'HEAD', to = 'WORKTREE') {
  const files = new Set();
  const diffArgs = to === 'WORKTREE'
    ? ['diff', '--name-only', base]
    : ['diff', '--name-only', base, to];
  const diffRes = runGit(mainDir, diffArgs);
  for (const line of diffRes.stdout.split(/\r?\n/)) {
    const p = toPosix(line.trim());
    if (p) files.add(p);
  }
  if (to === 'WORKTREE') {
    const untracked = runGit(mainDir, ['ls-files', '--others', '--exclude-standard']);
    for (const line of untracked.stdout.split(/\r?\n/)) {
      const p = toPosix(line.trim());
      if (p) files.add(p);
    }
  }
  const syncable = [];
  const skippedMainOnly = [];
  for (const f of [...files].sort()) {
    if (isMainOnlyFile(f)) skippedMainOnly.push(f);
    else if (f.startsWith('lib/') || f.startsWith('test/')) syncable.push(f);
  }
  return { syncable, skippedMainOnly };
}

function extractBlock(text, startPattern, endPattern) {
  const m = text.match(startPattern);
  if (!m) return '';
  const start = m.index;
  const rest = text.slice(start + m[0].length);
  const end = rest.match(endPattern);
  return end ? text.slice(start, start + m[0].length + end.index) : rest.slice(0, 4000);
}

export function extractStoreInvariants(lfText) {
  const inv = {};
  const hostFn = extractBlock(lfText, /export function getRoomHostId\s*\([^)]*\)\s*\{/, /\n\}/);
  const mHostFn = hostFn.match(/\|\|\s*'([^']+)'/);
  if (mHostFn) inv.getRoomHostIdFallback = mHostFn[1];

  const defRoom = extractBlock(lfText, /function defaultRoom\s*\(\)\s*\{/, /\n\}/);
  const mDefHost = defRoom.match(/hostAgentId:\s*'([^']+)'/);
  const mDefMembers = defRoom.match(/memberAgentIds:\s*(\[[^\]]*\])/);
  const mDefAuto = defRoom.match(/autoMemberIds:\s*(\[[^\]]*\])/);
  const mDefName = defRoom.match(/id:\s*'room_main',\s*name:\s*'([^']+)'/);
  if (mDefHost) inv.defaultRoomHost = mDefHost[1];
  if (mDefMembers) inv.defaultRoomMembers = mDefMembers[1];
  if (mDefAuto) inv.defaultRoomAutoMembers = mDefAuto[1];
  if (mDefName) inv.defaultRoomName = mDefName[1];

  const ensureFn = extractBlock(lfText, /function ensureStructure\s*\([^)]*\)\s*\{/, /\n\}/);
  const mEnsMembers = ensureFn.match(/room\.memberAgentIds\s*=\s*(\[[^\]]*\])/);
  const mEnsMemInc = ensureFn.match(/room\.memberAgentIds\.includes\('([^']+)'\)/);
  const mEnsHost = ensureFn.match(/room\.hostAgentId\s*=\s*'([^']+)'/);
  const mEnsAuto = ensureFn.match(/room\.autoMemberIds\s*=\s*(\[[^\]]*\])/);
  const mEnsAutoInc = ensureFn.match(/room\.autoMemberIds\.includes\('([^']+)'\)/);
  if (mEnsMembers) inv.ensureMemberFallback = mEnsMembers[1];
  if (mEnsMemInc) inv.ensureMemberIncludes = mEnsMemInc[1];
  if (mEnsHost) inv.ensureHostFallback = mEnsHost[1];
  if (mEnsAuto) inv.ensureAutoFallback = mEnsAuto[1];
  if (mEnsAutoInc) inv.ensureAutoIncludes = mEnsAutoInc[1];

  return inv;
}

export function extractUiInvariants(lfText) {
  const fallbacks = [];
  for (const line of lfText.split('\n')) {
    if (!/(hostAgentId|memberAgentIds)/.test(line)) continue;
    const m = line.match(/\|\|\s*'(agt_[a-z_]+)'/);
    if (m) fallbacks.push(m[1]);
  }
  return { hostFallbacks: fallbacks };
}

export function extractTestInvariants(lfText) {
  const inv = {
    hasDshLeadImport: /from\s+['"]\.\.\/lib\/dsh-lead\.js['"]/.test(lfText),
  };
  const mAuto = lfText.match(/assert\.deepEqual\(snap\.room\.autoMemberIds,\s*(\[[^\]]*\])\)/);
  const mHost = lfText.match(/assert\.equal\(snap\.room\.hostAgentId,\s*'([^']+)'\)/);
  const mLegacy = lfText.match(/assert\.equal\(legacySnap\.room\.hostAgentId,\s*'([^']+)'\)/);
  if (mAuto) inv.testDefaultAutoMembers = mAuto[1];
  if (mHost) inv.testDefaultHost = mHost[1];
  if (mLegacy) inv.testLegacyHost = mLegacy[1];
  return inv;
}

export function checkVariantInvariants(relPath, beforeLf, afterLf) {
  const norm = toPosix(relPath);
  const violations = [];
  if (beforeLf === null || afterLf === null) return violations;

  if (norm === 'lib/store.js') {
    const before = extractStoreInvariants(beforeLf);
    const after = extractStoreInvariants(afterLf);
    for (const [k, v] of Object.entries(before)) {
      if (after[k] !== v) {
        violations.push(`lib/store.js 变体保护项 ${k} 被篡改: 期望 ${v}，合并后为 ${after[k] ?? '(缺失)'}`);
      }
    }
  } else if (norm === 'lib/ui-client.js') {
    const before = extractUiInvariants(beforeLf);
    const after = extractUiInvariants(afterLf);
    if (before.hostFallbacks.join(',') !== after.hostFallbacks.join(',')) {
      violations.push(
        `lib/ui-client.js 变体主持兜底被篡改: 期望 [${before.hostFallbacks.join(', ')}]，合并后为 [${after.hostFallbacks.join(', ')}]`
      );
    }
  } else if (norm === 'test/store.test.mjs') {
    const before = extractTestInvariants(beforeLf);
    const after = extractTestInvariants(afterLf);
    if (!before.hasDshLeadImport && after.hasDshLeadImport) {
      violations.push(`test/store.test.mjs 向变体引入了不存在的 ../lib/dsh-lead.js 导入`);
    }
    for (const k of ['testDefaultAutoMembers', 'testDefaultHost', 'testLegacyHost']) {
      if (before[k] && after[k] !== before[k]) {
        violations.push(`test/store.test.mjs 变体断言 ${k} 被篡改: 期望 ${before[k]}，合并后为 ${after[k] ?? '(缺失)'}`);
      }
    }
  }
  return violations;
}


// MARK:strip-main-only-test — 主仓 test/store.test.mjs 里有一段专门测 dsh-lead 缺模块 fallback
// （import askDshLead + 设 DSH_CLIENT_MODULE 到不存在的路径 + 断言 ok:false）。
// lib/dsh-lead.js 是主仓专有（MAIN_ONLY_EXACT），变体没有这个文件，所以同步时必须剥掉这一段，
// 否则变体加载测试时直接 ERR_MODULE_NOT_FOUND；靠 checkVariantInvariants 报错拦下来只是把问题推给人工。
// 剥离是精确的三处：① import 行 ② prevMod 到 finally 那段 ③ 测试标题里的尾巴。
export function stripMainOnlyTestParts(lfText) {
  if (typeof lfText !== 'string' || !lfText.includes('dsh-lead.js')) return lfText;
  let out = lfText;

  // ① 删 import 行
  out = out.replace(/^import\s*\{[^}]*askDshLead[^}]*\}\s*from\s*['"]\.\.\/lib\/dsh-lead\.js['"];\s*\n/gm, '');

  // ② 删 dsh-lead fallback 断言块：从 `const prevMod = process.env.DSH_CLIENT_MODULE;` 到它对应的 finally 结束
  out = out.replace(
    /\n[ \t]*\/\/[^\n]*dsh-lead[^\n]*\n[ \t]*const prevMod = process\.env\.DSH_CLIENT_MODULE;[\s\S]*?\n[ \t]*\}[ \t]*(?=\n[ \t]*\} finally)/,
    ''
  );
  // 兜底：没有前置注释的版本
  out = out.replace(
    /\n[ \t]*const prevMod = process\.env\.DSH_CLIENT_MODULE;[\s\S]*?\n[ \t]*\}[ \t]*(?=\n[ \t]*\} finally)/,
    ''
  );

  // ③ 测试标题去掉尾巴
  out = out.replace(/,?\s*and dsh-lead missing module fallback(?=['"])/g, '');

  return out;
}

// MARK:strip-main-only-lib — 变体的 lib/index.js 也 import 了主仓专有的 './dsh-lead.js'。
// 变体仓从来没有这个文件（git 历史为空），但变体的测试只 import store/providers/room-ops，
// 所以一直没暴露。新的 phase2 测试用子进程 import index.js，一加载就 ERR_MODULE_NOT_FOUND。
// 处理：把这个 import 换成三个 stub —— 变体本来就不接 DSH lead 通道，stub 成「不可用」是符合语义的。
export function stripMainOnlyLibParts(lfText) {
  if (typeof lfText !== 'string' || !lfText.includes('./dsh-lead.js')) return lfText;
  const re = /^import\s*\{[^}]*\}\s*from\s*['"]\.\/dsh-lead\.js['"];\s*\n/gm;
  if (!re.test(lfText)) return lfText;
  const stub = [
    "// [sync-variants] 变体没有 lib/dsh-lead.js（主仓专有）。这里用 stub 顶替，语义是「本变体不接 DSH lead 通道」。",
    "const askDshLead = async () => ({ ok: false, error: 'dsh-lead not available in this variant' });",
    "const setDshWebUrl = () => {};",
    "const abortActiveDshLead = () => false;",
    "",
  ].join('\n');
  return lfText.replace(re, stub);
}
export async function mergeThreeWay({ currentLf, baseLf, targetLf, labels = ['variant', 'base', 'main'] }) {
  if (baseLf === targetLf) {
    return { ok: true, action: 'noop', mergedLf: currentLf, conflicts: 0 };
  }
  // Added in main
  if (baseLf === null && targetLf !== null) {
    if (currentLf === null) return { ok: true, action: 'add', mergedLf: targetLf, conflicts: 0 };
    if (currentLf === targetLf) return { ok: true, action: 'noop', mergedLf: currentLf, conflicts: 0 };
    return { ok: false, action: 'conflict', conflicts: 1, preview: '主仓新增该文件，但变体已存在不同内容，拒绝覆盖。' };
  }
  // Deleted in main
  if (baseLf !== null && targetLf === null) {
    if (currentLf === null) return { ok: true, action: 'noop', mergedLf: null, conflicts: 0 };
    if (currentLf === baseLf) return { ok: true, action: 'delete', mergedLf: null, conflicts: 0 };
    return { ok: false, action: 'conflict', conflicts: 1, preview: '主仓删除该文件，但变体存在本地差异，拒绝删除。' };
  }
  // Modified in main, missing in variant
  if (currentLf === null) {
    return { ok: false, action: 'conflict', conflicts: 1, preview: '变体仓缺少该文件，无法三方合并。' };
  }

  const workDir = await mkdtemp(join(tmpdir(), 'sync-variants-'));
  try {
    const curPath = join(workDir, 'current');
    const basePath = join(workDir, 'base');
    const otherPath = join(workDir, 'other');
    await Promise.all([
      writeFile(curPath, currentLf, 'utf8'),
      writeFile(basePath, baseLf, 'utf8'),
      writeFile(otherPath, targetLf, 'utf8'),
    ]);
    try {
      const mergedLf = execFileSync(
        'git',
        ['merge-file', '-p', '-L', labels[0], '-L', labels[1], '-L', labels[2], curPath, basePath, otherPath],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      if (mergedLf === currentLf) {
        return { ok: true, action: 'noop', mergedLf, conflicts: 0 };
      }
      return { ok: true, action: 'update', mergedLf, conflicts: 0 };
    } catch (err) {
      const status = typeof err.status === 'number' ? err.status : -1;
      const out = String(err.stdout || '');
      if (status > 0) {
        const preview = extractConflictPreview(out);
        return { ok: false, action: 'conflict', conflicts: status, mergedLf: out, preview };
      }
      throw new Error(`git merge-file 执行失败: ${String(err.stderr || err.message || '').trim()}`);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

function extractConflictPreview(mergedText, maxLines = 24) {
  const lines = mergedText.split('\n');
  const out = [];
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('<<<<<<<')) inBlock = true;
    if (inBlock) {
      out.push(`L${i + 1}: ${l}`);
      if (out.length >= maxLines) { out.push('... (冲突片段过长已截断)'); break; }
    }
    if (l.startsWith('>>>>>>>')) inBlock = false;
  }
  return out.join('\n');
}

function countLineDelta(beforeLf, afterLf) {
  const b = beforeLf === null ? 0 : beforeLf.split('\n').length;
  const a = afterLf === null ? 0 : afterLf.split('\n').length;
  return { beforeLines: b, afterLines: a, delta: a - b };
}

export async function verifyRepo(repoDir, { isMain = false } = {}) {
  const repoName = repoDir.split(/[\\/]/).filter(Boolean).pop() || repoDir;
  const checkFiles = [];
  const libDir = join(repoDir, 'lib');
  const libEntries = await readdir(libDir).catch(() => []);
  for (const name of libEntries.sort()) {
    if (name.endsWith('.js') || name.endsWith('.mjs')) checkFiles.push(join('lib', name));
  }
  const testFile = 'test/store.test.mjs';
  if (await access(join(repoDir, testFile)).then(() => true, () => false)) {
    checkFiles.push(testFile);
  }
  if (isMain && await access(join(repoDir, 'scripts/sync-variants.mjs')).then(() => true, () => false)) {
    checkFiles.push('scripts/sync-variants.mjs');
  }

  for (const f of checkFiles) {
    try {
      execFileSync(process.execPath, ['--check', f], {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      return {
        repoName,
        repoDir,
        ok: false,
        stage: 'check',
        file: f,
        error: String(err.stderr || err.message || '').trim(),
      };
    }
  }

  let tapOut = '';
  let testOk = true;
  let testErr = '';
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  try {
        // MARK:sync-test-log-isolation — 这里跑 node --test 时也必须带 test/_log-isolation.mjs 预加载。
    // 否则 store.js 的 LOG_ROOT 会落到真实的 D:\work-0\工程日志\projects，
    // 每跑一次 sync 就往生产目录写几十个测试工程日志（历史累积 4342 个垃圾文件就是这么来的）。
    // MARK:iso-import-guard — 只有 test/_log-isolation.mjs 真实存在时才加 --import。
    // 原因：sync-variants.test.mjs 用的是临时 mini 仓 fixture，里面没有这个文件；
    // 无条件加 --import 会让 fixture 的测试直接失败，连带把「原子回滚」那条 e2e 测试搞挂。
    const isoFile = join(repoDir, 'test', '_log-isolation.mjs');
    const isoArgs = existsSync(isoFile) ? ['--import', './test/_log-isolation.mjs'] : [];
    tapOut = execFileSync(process.execPath, [...isoArgs, '--test', '--test-reporter=tap', testFile], {
      cwd: repoDir,
      env: cleanEnv,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    testOk = false;
    tapOut = String(err.stdout || '');
    testErr = String(err.stderr || err.message || '').trim();
  }

  const mTests = tapOut.match(/^#\s+tests\s+(\d+)/m);
  const mPass = tapOut.match(/^#\s+pass\s+(\d+)/m);
  const mFail = tapOut.match(/^#\s+fail\s+(\d+)/m);
  const total = mTests ? Number(mTests[1]) : 0;
  const pass = mPass ? Number(mPass[1]) : 0;
  const fail = mFail ? Number(mFail[1]) : (testOk ? 0 : 1);

  if (!testOk || fail > 0 || total === 0 || pass !== total) {
    const failedLines = tapOut.split(/\r?\n/).filter((l) => /^not ok\b/.test(l)).slice(0, 10).join('\n');
    return {
      repoName,
      repoDir,
      ok: false,
      stage: 'test',
      checkedCount: checkFiles.length,
      total,
      pass,
      fail,
      error: failedLines || testErr || `测试未全通过 (${pass}/${total})`,
    };
  }

  return { repoName, repoDir, ok: true, stage: 'done', checkedCount: checkFiles.length, total, pass, fail };
}

export async function runSync(opts, { log = console.log, errorLog = console.error } = {}) {
  const mainDir = resolve(opts.mainDir);
  const variantDirs = opts.variantDirs.map((d) => resolve(d));

  for (const dir of [mainDir, ...variantDirs]) {
    const exists = await access(dir).then(() => true, () => false);
    if (!exists) throw new Error(`仓库目录不存在: ${dir}`);
  }

  let targetFiles = opts.files;
  let skippedMainOnly = [];
  if (targetFiles.length === 0) {
    const detected = detectChangedFiles(mainDir, opts.base, opts.to);
    targetFiles = detected.syncable;
    skippedMainOnly = detected.skippedMainOnly;
  } else {
    const bad = targetFiles.filter((f) => isMainOnlyFile(f));
    if (bad.length > 0) {
      throw new Error(`以下为主仓专有文件，禁止同步到变体: ${bad.join(', ')}`);
    }
  }

  if (targetFiles.length === 0) {
    log(`[sync-variants] 无可同步改动（base=${opts.base}, to=${opts.to}）` +
      (skippedMainOnly.length ? `；已跳过主仓专有文件: ${skippedMainOnly.join(', ')}` : ''));
    return { ok: true, dryRun: opts.dryRun, operations: [], verifyResults: [] };
  }

  // Dirty check on variant target files before touching anything
  if (!opts.allowDirty) {
    for (const vDir of variantDirs) {
      const st = runGit(vDir, ['status', '--porcelain', '--', ...targetFiles], { allowFail: true });
      if (st.ok && st.stdout.trim()) {
        throw new Error(`变体仓 ${vDir} 的目标文件已有未提交改动，先清理或传 --allow-dirty:\n${st.stdout.trim()}`);
      }
    }
  }

  // Phase 1: Pure in-memory merge & variant invariant validation
  const operations = [];
  const fileSummary = [];
  const errors = [];

  for (const relPath of targetFiles) {
    const baseRaw = readGitBlob(mainDir, opts.base, relPath);
    const targetRaw = opts.to === 'WORKTREE'
      ? await readFileIfExists(join(mainDir, relPath))
      : readGitBlob(mainDir, opts.to, relPath);

    const baseLf = baseRaw === null ? null : normalizeLf(baseRaw);
    const targetLf = targetRaw === null ? null : normalizeLf(targetRaw);

    if (baseLf === targetLf) {
      fileSummary.push({ relPath, status: 'unchanged' });
      continue;
    }

    for (const vDir of variantDirs) {
      const vName = vDir.split(/[\\/]/).filter(Boolean).pop();
      const vFull = join(vDir, relPath);
      const curRaw = await readFileIfExists(vFull);
      const curEol = curRaw === null ? '\n' : detectEol(curRaw);
      const curLf = curRaw === null ? null : normalizeLf(curRaw);

      const merged = await mergeThreeWay({
        currentLf: curLf,
        baseLf,
        targetLf,
        labels: [vName, `base:${opts.base}`, `main:${opts.to}`],
      });

      if (!merged.ok) {
        errors.push(`[${vName}] ${relPath} 合并冲突 (${merged.conflicts} 处):\n${merged.preview || ''}`);
        continue;
      }

      if (merged.action === 'noop') {
        fileSummary.push({ relPath, variant: vName, status: 'already-synced', eol: curEol === '\r\n' ? 'CRLF' : 'LF' });
        continue;
      }

      // MARK:strip-before-check — 主仓专有段落必须在违规检查之前剥掉，否则会被误判成「向变体引入不存在的导入」。
      if (relPath === 'lib/index.js' && merged.mergedLf) {
        const s2 = stripMainOnlyLibParts(merged.mergedLf);
        if (s2 !== merged.mergedLf) { merged.mergedLf = s2; merged.strippedMainOnly = true; }
      }
      if (relPath === 'test/store.test.mjs' && merged.mergedLf) {
        const stripped = stripMainOnlyTestParts(merged.mergedLf);
        if (stripped !== merged.mergedLf) {
          merged.mergedLf = stripped;
          merged.strippedMainOnly = true;
        }
      }
      const violations = checkVariantInvariants(relPath, curLf, merged.mergedLf);
      if (violations.length > 0) {
        errors.push(`[${vName}] ${relPath} 触发变体保护红线:\n  - ${violations.join('\n  - ')}`);
        continue;
      }

      const finalText = merged.action === 'delete' ? null : applyEol(merged.mergedLf, curEol);
      const lineStats = countLineDelta(curLf, merged.mergedLf);
      operations.push({
        variantName: vName,
        variantDir: vDir,
        relPath,
        fullPath: vFull,
        action: merged.action,
        eolLabel: curEol === '\r\n' ? 'CRLF' : 'LF',
        finalText,
        lineStats,
      });
    }
  }

  if (errors.length > 0) {
    errorLog(`[sync-variants] 预检失败（未写入任何文件）：\n${errors.join('\n\n')}`);
    return { ok: false, dryRun: opts.dryRun, stage: 'plan', errors, operations: [], verifyResults: [] };
  }

  if (opts.dryRun) {
    log(`[sync-variants] --dry-run（仅模拟，未写盘）base=${opts.base} → to=${opts.to}`);
    if (skippedMainOnly.length) log(`  跳过主仓专有文件: ${skippedMainOnly.join(', ')}`);
    for (const s of fileSummary) {
      log(`  - ${s.variant ? `[${s.variant}] ` : ''}${s.relPath}: ${s.status}`);
    }
    for (const op of operations) {
      const sign = op.lineStats.delta >= 0 ? `+${op.lineStats.delta}` : `${op.lineStats.delta}`;
      log(`  - [${op.variantName}] ${op.relPath}: ${op.action} (${op.eolLabel}, 行数 ${op.lineStats.beforeLines}→${op.lineStats.afterLines}, ${sign}) [变体保护 OK]`);
    }
    log(`[sync-variants] --dry-run 通过：预计改动 ${operations.length} 处（0 冲突，0 保护越界）。`);
    return { ok: true, dryRun: true, operations, verifyResults: [] };
  }

  if (operations.length === 0) {
    log('[sync-variants] 所有变体均已最新，无需写入。');
    return { ok: true, dryRun: false, operations: [], verifyResults: [] };
  }

  // Phase 2: Snapshot exact raw bytes, then apply atomically with full rollback on error
  const snapshots = [];
  const rollbackAll = async () => {
    for (let i = snapshots.length - 1; i >= 0; i--) {
      const snap = snapshots[i];
      try {
        if (snap.existed) {
          await mkdir(dirname(snap.fullPath), { recursive: true });
          await writeFile(snap.fullPath, snap.buf);
        } else {
          await unlink(snap.fullPath).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
        }
      } catch (rbErr) {
        errorLog(`[sync-variants] 回滚异常 ${snap.fullPath}: ${rbErr?.message || rbErr}`);
      }
    }
  };

  try {
    for (const op of operations) {
      const buf = await readBufferIfExists(op.fullPath);
      snapshots.push({ fullPath: op.fullPath, existed: buf !== null, buf });
    }
    for (const op of operations) {
      if (op.action === 'delete') {
        await unlink(op.fullPath);
      } else {
        await mkdir(dirname(op.fullPath), { recursive: true });
        await writeFile(op.fullPath, op.finalText, 'utf8');
      }
    }
  } catch (applyErr) {
    await rollbackAll();
    errorLog(`[sync-variants] 写盘失败并已全量回滚: ${applyErr?.message || applyErr}`);
    return { ok: false, dryRun: false, stage: 'apply', rolledBack: true, errors: [String(applyErr?.message || applyErr)], operations, verifyResults: [] };
  }

  // Phase 3: Auto-verify across main + all variants
  const verifyResults = [];
  if (!opts.skipVerify) {
    const repos = [
      { dir: mainDir, isMain: true },
      ...variantDirs.map((dir) => ({ dir, isMain: false })),
    ];
    for (const r of repos) {
      verifyResults.push(await verifyRepo(r.dir, { isMain: r.isMain }));
    }

    const failed = verifyResults.filter((r) => !r.ok);
    const passCounts = [...new Set(verifyResults.filter((r) => r.ok).map((r) => r.pass))];
    const countMismatch = failed.length === 0 && passCounts.length > 1;

    if (failed.length > 0 || countMismatch) {
      await rollbackAll();
      const details = failed.map((r) => `  - [${r.repoName}] ${r.stage} 失败: ${r.error}`);
      if (countMismatch) {
        details.push(`  - 三仓通过测试数不一致: ${verifyResults.map((r) => `${r.repoName}=${r.pass}/${r.total}`).join(', ')}`);
      }
      errorLog(`[sync-variants] 验收失败，已将所有变体改动全量回滚：\n${details.join('\n')}`);
      return { ok: false, dryRun: false, stage: 'verify', rolledBack: true, errors: details, operations, verifyResults };
    }
  }

  log(`[sync-variants] 同步完成（base=${opts.base} → to=${opts.to}）：`);
  for (const op of operations) {
    const sign = op.lineStats.delta >= 0 ? `+${op.lineStats.delta}` : `${op.lineStats.delta}`;
    log(`  - [${op.variantName}] ${op.relPath}: ${op.action} (${op.eolLabel}, 行数 ${op.lineStats.beforeLines}→${op.lineStats.afterLines}, ${sign})`);
  }
  if (!opts.skipVerify) {
    log('[sync-variants] 三仓验收通过：');
    for (const r of verifyResults) {
      log(`  - [${r.repoName}] node --check (${r.checkedCount} 文件) OK | node --test ${r.pass}/${r.total} PASS`);
    }
  }
  return { ok: true, dryRun: false, operations, verifyResults };
}

const isDirectMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectMain) {
  (async () => {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) { printHelp(); return; }
    const res = await runSync(opts);
    if (!res.ok) process.exitCode = 1;
  })().catch((err) => {
    console.error('[sync-variants] 失败:', err?.message || err);
    process.exitCode = 1;
  });
}
