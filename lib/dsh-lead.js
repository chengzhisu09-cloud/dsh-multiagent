// DSH lead 的本地执行器：复用一个已验证的 DSH Web API 客户端。
// 目的：会议室里的“我”不是占位 pending，而是真正走 DSH session/prompt。
// 依赖一个本地 dsh-client.js（路径可用 DSH_LEAD_CLIENT 指定）；缺失时由 index.js 回退到 Codex 快速主持。

import { resolve } from 'node:path';

// MARK:opensource-config — 客户端路径可配置：优先环境变量，其次本机常见位置，都没有时由调用方回退。
const DEFAULT_CLIENT = process.env.DSH_LEAD_CLIENT
  || (process.env.USERPROFILE || process.env.HOME
    ? 'file:///' + [(process.env.USERPROFILE || process.env.HOME), 'dsh-client.js'].join('/').replace(/\\/g, '/')
    : '');
let modPromise = null;
let api = null;
let baseUrl = '';
let workspaceId = '';
let sessionId = '';
// MARK:workspace-cwd — 记住这个 workspace 是为哪个目录建的。
// 原来只判断 `if (!workspaceId)`，会议室从项目 A 切到 B 后，lead 会继续在 A 的
// workspace/session 里回答，造成串上下文。现在 cwd 一变就换 workspace。
let workspaceCwd = '';
let chain = Promise.resolve();
// MARK:dsh-web-url — GUI 端口每次重启都变，写死 3080 会让 lead 直接 "fetch failed"。
// 由 index.js 在 webServer 上下文可用时注入真实地址。
let baseUrlOverride = '';
// MARK:lead-abort — 记录当前正在执行的 AbortController，/stop 或插件 dispose 时可立刻中止，
// 不必白等 60s 超时。
let activeController = null;

export function setDshWebUrl(url) {
  const v = String(url || '').trim().replace(/\/+$/, '');
  if (v && v !== baseUrlOverride) { baseUrlOverride = v; baseUrl = ''; }
}

// MARK:lead-abort — 中止正在进行的 DSH lead 请求（用于 /stop 与插件卸载）。
export function abortActiveDshLead() {
  if (!activeController) return false;
  try { activeController.abort(new Error('stopped')); } catch {}
  return true;
}

async function loadClient() {
  // MARK:load-client-retry — 原来 modPromise 失败后永久缓存 rejected Promise，
  // 一次瞬时加载失败会让后续所有 lead 调用永远报错。失败时清掉缓存以便重试。
  if (!modPromise) {
    modPromise = import(process.env.DSH_CLIENT_MODULE || DEFAULT_CLIENT).catch((err) => {
      modPromise = null;
      throw err;
    });
  }
  return modPromise;
}

async function ensureApi(url) {
  if (api && baseUrl === url) return api;
  const mod = await loadClient();
  api = new mod.NodeApiClient(url, 30000, {});
  baseUrl = url;
  workspaceId = '';
  sessionId = '';
  workspaceCwd = '';
  return api;
}

async function ensureSession(a, cwd) {
  const mod = await loadClient();
  // MARK:workspace-dir-norm — 纯字符串比较会被大小写、相对段与尾斜杠差异误触发重建
  // （D:\work-0\a vs d:\work-0\a\ 是同一个目录）。统一 resolve + 小写后再比。
  const normalizedCwd = cwd ? resolve(String(cwd)) : '';
  const want = normalizedCwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  // MARK:workspace-cwd — 项目切换必须换 workspace。先把旧会话归档，再重建。
  if (workspaceId && workspaceCwd && workspaceCwd !== want) {
    try {
      if (sessionId) {
        await a.workspace.archiveSession({ sessionId }).catch(() => {});
        // MARK:workspace-forget — 旧 session 的事件监听也要断，否则 follow 仍挂在旧会话上
        try { a.events.forget?.(sessionId); } catch {}
      }
    } catch {}
    sessionId = '';
    workspaceId = '';
    workspaceCwd = '';
  }
  if (!workspaceId) {
    const w = mod.unwrap(await a.workspace.create({ path: normalizedCwd || cwd }), 'workspace.create');
    workspaceId = w.workspace?.workspaceId || w.workspaceId;
    workspaceCwd = want;
  }
  if (!workspaceId) throw new Error('DSH workspace create returned no id');
  if (!sessionId) {
    const s = mod.unwrap(await a.sessions.create({ workspaceId, agentPreset: 'minimal' }), 'session.create');
    sessionId = s.sessionId;
    if (!sessionId) throw new Error('DSH session create returned no id');
    a.events.follow(sessionId);
  }
  return sessionId;
}

function collectText(message) {
  let out = '';
  for (const block of message?.content ?? []) {
    if (block?.type === 'text' && typeof block.text === 'string') out += block.text;
  }
  return out;
}

function raceWithTimeout(promise, ms, label, signal) {
  let t = null;
  let onAbort = null;
  const guard = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(label + ' timeout')), ms);
    if (signal) {
      if (signal.aborted) { reject(new Error(label + ' aborted')); return; }
      onAbort = () => reject(new Error(label + ' aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  return Promise.race([promise, guard]).finally(() => {
    if (t) clearTimeout(t);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  });
}

async function askOnce(prompt, cwd, timeoutMs) {
  // MARK:lead-idle-timeout — budget 的语义从「从调用算起的总时长」改成「多久没进展才算卡」。
  // 原来 setTimeout(controller.abort, budget) 是死超时：lead 只要一直在出 assistant/message，
  // 到点照样被杀；反过来 stream 那步又单独套了一次 budget，从 await 那刻重新计时，
  // 于是「总时长」实际是两个 budget 叠着算，行为更难预期。
  // 现在只有「连续 idleBudget 毫秒没收到任何 assistant/message」才判卡死，
  // 另留 hardCap 兜底（至少 30 分钟）防无限跑。
  const idleBudget = Math.max(10000, Number(timeoutMs) || 60000);
  const hardCap = Math.max(1800000, idleBudget * 6);
  const startedAt = Date.now();
  const controller = new AbortController();
  activeController = controller;
  let lastProgressAt = startedAt;
  const timer = setInterval(() => {
    const nowMs = Date.now();
    if (nowMs - lastProgressAt > idleBudget) {
      controller.abort(new Error('idle timeout: ' + Math.round((nowMs - lastProgressAt) / 1000) + 's 没有收到任何 assistant/message'));
      return;
    }
    if (nowMs - startedAt > hardCap) {
      controller.abort(new Error('hard cap: 总时长 ' + Math.round((nowMs - startedAt) / 1000) + 's 超过 ' + Math.round(hardCap / 1000) + 's'));
    }
  }, 2000);
  let a = null;
  let sid = '';
  // MARK:askonce-full-try — 原来 loadClient/ensureApi/ensureSession 在 try 外且无超时：
  // 一旦 dsh-client 缺失或 DSH API 不可达，直接 throw 跳过 index.js 的 Codex 回退，
  // 或者 workspace.create 挂死把整条串行 chain 锁死。统一收进 try 并套预算。
  try {
    const url = baseUrlOverride || process.env.DSH_WEB_URL || 'http://127.0.0.1:3080';
    // 这三步是短请求，卡住就是真卡 —— 仍然按 idleBudget 兜底（不是空闲判据）。
    a = await raceWithTimeout(ensureApi(url), idleBudget, 'ensureApi', controller.signal);
    sid = await raceWithTimeout(ensureSession(a, cwd), idleBudget, 'ensureSession', controller.signal);
    let text = '';
    let endReason = null;
    // MARK:stream-no-unhandled — 原来 prompt 抛错时会跳过 await stream，若 mux 同时
    // 抛非 abort 错，stream 成为 UnhandledPromiseRejection 直接炸进程。这里挂空 catch
    // 兜底，同时把真实异常存到 streamErr 以便 await stream 时正常抛出。
    let streamErr = null;
    const stream = (async () => {
      for await (const env of a.events.mux({}, controller.signal)) {
        const frame = env?.payload;
        if (!frame || frame.type !== 'session/event' || frame.sessionId !== sid) continue;
        const event = frame.event;
        if (event?.type === 'assistant/message') {
          // 有产出 = 还活着，重置空闲计时。
          lastProgressAt = Date.now();
          text += collectText(event.data?.message);
        } else if (event?.type === 'turn/end') {
          endReason = event.data?.reason || null;
          return;
        }
      }
    })().catch((error) => {
      if (!controller.signal.aborted) streamErr = error;
    });
    // MARK:prompt-timeout — sessions.prompt 本身也可能挂住不返回。原来只有后面的
    // stream 那步带超时，一旦 prompt 卡死就永远进不了 race，hardTimer 根本没建立，
    // 会议室里的 lead 消息会一直停在「正在运行 DSH lead…」。两步都要有预算。
    // MARK:hard-timer-per-call — 每次调用自带 timer 并在落定时清理（删除原死变量 hardTimer）。
    const promptRes = await raceWithTimeout(
      a.sessions.prompt({ sessionId: sid, mode: 'queue', content: [{ type: 'text', text: prompt }] }),
      idleBudget, 'prompt', controller.signal,
    );
    if (promptRes && promptRes.ok === false) {
      throw new Error(String(promptRes.error?.message || promptRes.error || 'sessions.prompt failed'));
    }
    // MARK:lead-idle-timeout — stream 这步不再套 idleBudget：空闲判据已经在上面那个
    // interval 里按 assistant/message 做掉了，这里只兜「Promise 永远不落地」的极端情况。
    await raceWithTimeout(stream, hardCap, 'stream', controller.signal);
    if (streamErr) throw streamErr;
    if (!text.trim()) throw new Error('DSH lead returned empty text' + (endReason ? ' (' + JSON.stringify(endReason) + ')' : ''));
    return { ok: true, text: text.trim(), sessionId: sid };
  } catch (error) {
    // 超时/异常后不要继续复用可能仍在跑的会话；归档也限时防止服务端卡死拖住 chain。
    if (a && sid) {
      try { a.events.forget?.(sid); } catch {}
      try { await raceWithTimeout(a.workspace.archiveSession({ sessionId: sid }), 5000, 'archiveSession'); } catch {}
      if (sessionId === sid) sessionId = '';
    }
    return { ok: false, text: '', error: String(error?.message || error), sessionId: sid };
  } finally {
    clearInterval(timer);
    if (activeController === controller) activeController = null;
    try { controller.abort(); } catch {}
  }
}

export async function askDshLead({ prompt, cwd, timeoutMs = 60000 } = {}) {
  const run = () => askOnce(String(prompt || ''), cwd || process.cwd(), timeoutMs);
  const prev = chain;
  let release;
  chain = new Promise((resolve) => { release = resolve; });
  await prev;
  try { return await run(); }
  finally { release(); }
}
