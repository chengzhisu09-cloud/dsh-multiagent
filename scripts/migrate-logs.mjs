import { readFile, writeFile, mkdir, copyFile, access, appendFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { createStore } from '../lib/store.js';

const GLOBAL = 'D:\\work-0\\工程日志\\log.jsonl';
const LOG_DIR = 'D:\\work-0\\工程日志\\projects';
const APPLY = process.argv.includes('--apply');
const STAMP = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
const BACKUP_DIR = join(LOG_DIR, '_backup-' + STAMP);
const SYNTHETIC = {
  '跨越终焉': { id: 'prj_oldbridge', logPath: join(LOG_DIR, '跨越终焉-prj_oldbridge.jsonl') },
  '外部调研': { id: 'prj_research', logPath: join(LOG_DIR, '外部调研-prj_research.jsonl') },
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
const canonical = (entry) => hash(JSON.stringify({
  ts: entry.ts, project: entry.project, type: entry.type,
  summary: entry.summary, refs: entry.refs || [], actor: entry.actor || '',
}));
const safe = (name) => String(name || 'project').replace(/[^\w\u4e00-\u9fa5.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'project';

async function exists(path) { try { await access(path); return true; } catch { return false; } }
async function readLines(path) {
  if (!(await exists(path))) return [];
  const text = await readFile(path, 'utf8');
  return text.split(/\r?\n/).filter(Boolean);
}
function parseLine(line) { try { return JSON.parse(line); } catch { return null; } }

const store = createStore();
const summary = await store.summary();
const projectPaths = new Map();
for (const p of summary.projects) {
  if (p.logPath) projectPaths.set(p.name, { id: p.id, logPath: p.logPath });
}
for (const [name, value] of Object.entries(SYNTHETIC)) if (!projectPaths.has(name)) projectPaths.set(name, value);

const sourceLines = await readLines(GLOBAL);
const groups = new Map();
for (const line of sourceLines) {
  const entry = parseLine(line);
  if (!entry || !entry.project) continue;
  if (!groups.has(entry.project)) groups.set(entry.project, []);
  groups.get(entry.project).push(entry);
}

const plan = [];
for (const [project, entries] of groups) {
  const target = projectPaths.get(project) || { id: 'prj_' + hash(project).slice(0, 8), logPath: join(LOG_DIR, safe(project) + '-prj_' + hash(project).slice(0, 8) + '.jsonl') };
  const existing = await readLines(target.logPath);
  const keys = new Set();
  for (const line of existing) { const e = parseLine(line); if (e) keys.add(canonical(e)); }
  const add = entries.filter((e) => !keys.has(canonical(e)));
  plan.push({ project, target, sourceCount: entries.length, existing: existing.length, add: add.length, entries: add });
}

const totalSource = [...groups.values()].reduce((n, list) => n + list.length, 0);
console.log(JSON.stringify({ apply: APPLY, source: GLOBAL, sourceLines: sourceLines.length, valid: totalSource, groups: plan.map((p) => ({ project: p.project, logPath: p.target.logPath, source: p.sourceCount, existing: p.existing, add: p.add })) }, null, 2));
if (!APPLY) process.exit(0);

await mkdir(BACKUP_DIR, { recursive: true });
await copyFile(GLOBAL, join(BACKUP_DIR, 'log.jsonl'));
const beforeGlobal = hash(await readFile(GLOBAL, 'utf8'));
const report = [];
for (const p of plan) {
  if (await exists(p.target.logPath)) await copyFile(p.target.logPath, join(BACKUP_DIR, safe(p.project) + '.jsonl'));
  await mkdir(dirname(p.target.logPath), { recursive: true });
  if (!(await exists(p.target.logPath))) {
    await appendFile(p.target.logPath, JSON.stringify({ ts: new Date().toISOString(), projectId: p.target.id, project: p.project, kind: 'project.log.header', summary: '独立工程日志建立；本项目只写这一份。' }) + '\n', 'utf8');
  }
  for (const entry of p.entries) {
    const sourceHash = canonical(entry);
    await appendFile(p.target.logPath, JSON.stringify({ ...entry, _migration: { source: GLOBAL, sourceHash, migratedAt: new Date().toISOString() } }) + '\n', 'utf8');
  }
  report.push({ project: p.project, logPath: p.target.logPath, migrated: p.entries.length, source: p.sourceCount });
}
const afterGlobal = hash(await readFile(GLOBAL, 'utf8'));
const reportPath = join(LOG_DIR, 'MIGRATION-' + STAMP + '.md');
const reportText = ['# 工程日志转移报告', '', '- 时间：' + new Date().toISOString(), '- 源：' + GLOBAL, '- 源文件哈希前：' + beforeGlobal, '- 源文件哈希后：' + afterGlobal, '- 源文件保留，不删除；目标为逐工程唯一日志。', '', '| 工程 | 目标日志 | 源条目 | 迁移条目 |', '|---|---|---:|---:|', ...report.map((r) => '| ' + r.project + ' | ' + r.logPath + ' | ' + r.source + ' | ' + r.migrated + ' |'), ''].join('\n');
await writeFile(reportPath, reportText, 'utf8');
console.log(JSON.stringify({ ok: true, backup: BACKUP_DIR, globalUnchanged: beforeGlobal === afterGlobal, reportPath, report }, null, 2));
