# dsh-multiagent · 多 Agent 作战会议室

> 把多个 AI agent 编排进同一个讨论室，让它们互相看得见、能反驳、能被审计。

一个运行在 **[DeepSeek Harness (DSH)](https://github.com/deepseek-ai)** 上的本地协同面板插件。
不是"多开几个聊天窗口"，而是给一组 agent 一套**议事规则 + 验收纪律 + 防作弊机制**。

```
你在面板上说一句
   ↓
被派发的 agent 依次入场，各自读同一份上下文
   ↓
串行讨论 / 并行编排，带锁、带硬停止、带超时
   ↓
宿主事后审计：谁声称干了活、到底干没干
   ↓
结论汇总，需要你拍板的浮到最上面
```

---

## 基于 DeepSeek Harness

**本项目是 DSH 的 cordis 插件，不能脱离 DSH 独立运行。**

| 依赖 | 要求 | 说明 |
|---|---|---|
| **DSH** | `>= 0.2.0-rc.1` | 宿主。插件通过 cordis 加载，复用 DSH 的 `webServer` / `tools` / session |
| `@deepseek-ai/cordis` | `^ 4.0.4` | 插件框架（peer dependency） |
| Node.js | `>= 20` | 宿主自带的运行时即可 |

**它利用了 DSH 的哪些能力**：

- `webServer.register()` — 挂载 `/dsh-multiagent/*` 的 HTTP API 与面板
- `ctx.tools` — 与 DSH 的工具系统共存（不抢占）
- **DSH session** — `kind: 'dsh'` 的 agent 就是当前 DSH 主会话本身，不是另一个 LLM 调用
- **cordis 热加载** — 客户端插件改动可热更新，host 改动需重启 DSH

> 换句话说：**DSH 提供"一个 agent 怎么思考"，本项目提供"一堆 agent 怎么开会"。**

---

## 可接入的模型

四条通道，同一张桌上可以混着坐。

### 一、DSH 本体（`kind: 'dsh'`）

| provider | 说明 |
|---|---|
| `dsh` | **当前 DSH 主会话**。会议室里的"领队"通常就是它 —— 它有完整的工具、能看到真实文件、能做验收 |

这是**唯一不需要额外配置、不需要 API key 的通道**。装了 DSH 就能用。

### 二、CLI Agent（`kind: 'cli'`，子进程调用）

| provider | 命令 | 模型 | 文件工具 |
|---|---|---|---|
| `antigravity` | `agy`（[Antigravity CLI](https://antigravity.google)） | `gemini-4-neon-*` / `gemini-4-carbon-*` / `gemini-4-hydrogen-*` / `gemini-4-argon-*` / `gemini-pro-orchestrator-*` / `claude-opus-5-5-*` / `claude-sonnet-5-5-*` | ✅ 有 |
| `codex` | `codex exec`（[OpenAI Codex CLI](https://github.com/openai/codex)） | 由 `~/.codex/config.toml` 决定（可接任意 OpenAI 兼容端点） | ✅ 有 |
| `gemini_web` | 自建 `gemini-web.mjs`（**Edge CDP 驱动网页版**） | Gemini 网页版当前档位（含 Pro 账号） | ❌ 无 |

> `gemini_web` 是为了解决下面第四节那个「桌面客户端封死调试口」的问题才做的 ——
> 详见 [四、桌面 / 网页客户端](#四桌面--网页客户端kind-app--web人工桥接)。

**`agy` 的档位可以直接在面板顶栏的下拉里切换**，21+ 档。模型 id 从 `agy models` 读，新增的档位不用改代码 —— 下拉旁有自定义输入框。

### 三、API（`kind: 'api'`，HTTP 直连）

| provider | 端点 | 环境变量 | 默认模型 |
|---|---|---|---|
| `qwen` | `dashscope.aliyuncs.com/compatible-mode/v1` | `QWEN_API_KEY` / `QWEN_MODEL` | `qwen-flash` |
| `glm` | `open.bigmodel.cn/api/paas/v4` | `GLM_API_KEY` / `GLM_MODEL` | `glm-4.5-air` |
| `kimi` | `api.moonshot.cn/v1` | `KIMI_API_KEY` / `KIMI_MODEL` | `kimi-k3` |
| `gemini_api` | `generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY` / `GEMINI_MODEL` | `gemini-2.5-flash` |

**全部走 OpenAI 兼容格式** —— 想接别的厂商（DeepSeek 官方 / OpenRouter / 本地 Ollama / vLLM），只要 `baseUrl` 兼容，改一条配置就行。

**注意**：API 类 agent **没有任何文件工具**。这不是缺陷，是事实 —— 所以它们的提示词里会明确写「你看不到任何文件，拿不准就标注为推断」，而不是让它们编。

### 四、桌面 / 网页客户端（`kind: 'app'` / `'web'`）

这类 provider 的**默认**状态是 `bridge` —— 不自动执行，需要人看一眼再把答案贴回来。
**但其中有两个已经被我们打通了自动化，现在只有 `muse` 还真的需要人工。**

| provider | 能不能自动化 | 说明 |
|---|---|---|
| `gemini` | ❌ 走不通 | 桌面客户端（Electron）。它在 `app.asar` 里**硬编码了 18 项调试参数黑名单**（`remote-debugging-port` / `inspect` / `proxy-server` / `disable-web-security` / `load-extension` …），命中就 `refusing to start`。CDP、Playwright、CLI-Anything 三条路全被封死 |
| `gemini_web` | ✅ **已打通** | **不上桌面客户端，改走 Edge CDP 驱动网页版**。用独立 profile 原生登录一次，之后 `gemini-web.mjs` 一次调用约 13 秒拿回答案。见下方 |
| `muse` | ⚠ 人工 | Meta Muse 网页版，暂未做自动化 |

**所以我们不是"接受人工搬运"，是换了一条路绕过去。**

#### Gemini 的三条死路与我们走的第四条

```
① 桌面客户端            app.asar 里 18 项调试参数黑名单，CDP/Playwright 全封   ❌
② gemini CLI v0.70     个人 OAuth 已停服：This client is no longer supported  ❌
③ AI Studio API key    需要海外银行卡                                    ❌
④ Edge CDP 驱动网页版   独立 profile 原生登录一次，之后全自动                 ✅
```

**为什么第 4 条能过**：Edge 127+ 有 App-Bound Encryption，把 cookie 密钥绑到 profile 路径 ——
所以**复制别人的 profile 解不开**（我们试过，480KB cookies 复制过去照样未登录）。
必须在**专用目录里原生登录一次**（`--user-data-dir=D:\<你的目录>`），那个 profile 从此长期有效。

```bash
# 一次
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" \
  --user-data-dir=D:\edge-gemini-profile \
  --remote-debugging-port=9333 \
  https://gemini.google.com/app
# ↑ 在这个窗口手动登录一次，之后：

# 每次
node gemini-web.mjs --check          # 0.2s 查登录态（退出码 2 = 未登录）
node gemini-web.mjs "你的问题"        # 约 13s 拿回答案
echo 长文本 | node gemini-web.mjs --stdin --json
```

**为什么做成脚本而不是让 agent 用浏览器工具一步步点**：

```
浏览器工具逐步操作   35 次工具调用 / 17 分钟 / 4 笔模型请求 / ¥1.0009
脚本一次跑完          1 次工具调用 / 12.9 秒 / 1 笔模型请求 / 约 1/4 成本
```

CDP 交互全在脚本内部用 WebSocket 完成，**不经过模型**，所以上下文只重发一次。
**这就是「高效替代人工搬运」的具体做法** —— 不是省了那一下粘贴，是把整条链路搬出了模型上下文。

---

## 核心特性

### 假跑审计（本项目的立身之本）

LLM 最常见的失败不是"答错",是**声称做了没做的事**。本项目的做法是在宿主侧做事后对账 —— **零额外 token**：

| 标记 | 触发条件 |
|---|---|
| `claim_without_diff` | 声称「已修改 X」,但工作区指纹前后没变化 |
| `no_tool_claim_read` | 无文件工具的 agent 声称「我读过 / 我核实过某个路径」 |
| `missing_cited_path` | 引用了不存在的路径（`existsSync` 失败） |

命中后在消息末尾追加 `[宿主审计警告] …`,并写进 `message.audit` 字段。

```
agent 输出：已修改 lib/store.js，加了 capabilities 字段

[宿主审计警告] claim_without_diff — 声称已修改文件，但工作区指纹前后未变化
```

> **使用前提**：调 `/api/room/send` 时**必须带 `projectId`**（且项目有 `path`），否则算不出指纹，审计没有判断依据。

### 死循环双层检测

只有整体 timeout 兜底是不够的 —— 它要等满 15 分钟才报错。所以分两层：

**编排层（抓跨轮的原地打转）**

```js
key = sha256(agentId | projectId | phaseId | normalize(userText))
// 注意：不能 hash 完整 prompt —— 历史每轮都在变，永远不重复
```

同一 key 在 120 秒内触发 3 次，且期间**工作区指纹未变化** → 直接返回 `status: 'loop_broken'`，不启动 provider。
工作区有变化就清零计数 —— 合法重试（改完代码重测）不会被误杀。

**Provider 层（抓单次流式死循环）**

```
stdout 同一规范化行 30 秒内出现 ≥15 次 且 净增字符 <100
  → killTree(child)，返回 loop_broken
```

会忽略短行和 `PASS` / 进度条，所以测试刷屏不会误伤。

### 「需要你」分区

借自 [Alma](https://alma.now) 的设计。消息分三类，**等你拍板的浮到最上面**：

```
Working      正在跑
Done         跑完了
Needs You    等你 —— 顶栏一个角标显示数量
```

判定规则（`needsYou` 命中任一）：

```
status === 'failed'       失败要人看
status === 'stopped'      被人手动停的
status === 'loop_broken'  死循环被拦的
status === 'pending'      桥接消息，等人工回填
audit.flags 非空          宿主审计标了假跑
```

**点角标 → 自动切到会议室 → 只筛这些消息 → 滚到第一条**。

### 语义检索（零依赖）

取代"只看最近 6 条"的硬截断 —— 项目一长，前面重要的结论就掉了。

```
字符级 n-gram（中文 2-3 gram + 英文单词）
  + TF-IDF
  + 余弦相似度
  → top-K（默认 8）且相似度 ≥ 0.05
  → 与"最近 N 条"去重合并
```

**实测：200 条历史里埋 3 条相关的，3 条全部命中 top-3，耗时 6ms。**

**没有引入任何 npm 包** —— 不调网络、不调模型、纯本地计算。
默认关闭（`room.semanticRecall: false`），开了才生效。

### 剪枝

每轮每个 agent 都要重发一遍历史，重复成本是 agent 数 × 条数 × 字数。所以：

| 剪什么 | 省多少 |
|---|---|
| `userText` 在同一 prompt 里被发两遍 | **100% 重复提问** |
| 过滤系统播报与自动总结 + `contextLimit` 6→4 | 历史 token **-40~60%** |
| 按 capability 裁静态协议头（无写权限跳过 riskPreamble） | 无写工具 agent **-35%** |
| 串行队列去掉每个 agent 前的全量快照 | `structuredClone` **5→1 次** |
| 非桥接消息不持久化完整 prompt | `state.json` **-70~75%** |

### 其他

- **按工程隔离** — 消息带 `projectId`，面板顶部工程选择器切换只看对应工程；「全部项目」看全部
- **锁与硬停止** — 串行中再发 → 409；`/stop` 杀整棵进程树；坏 JSON 不击穿锁
- **超时分层** — agy 15 分钟 / codex 10 分钟 / 其余 5 分钟（原来一律 5 分钟，agy 天天被杀）
- **Tool Model** — 工具/轻活可以单独配一个便宜模型，不必全交给主模型

---

## 快速开始

### 1. 前提

已装 **DSH**（DeepSeek Harness），且知道它的 profile 目录（通常是 `~/.dsh/profiles/desktop`）。

### 2. 装插件

```bash
# 方式 A：从 GitHub 目录装（推荐）
git clone https://github.com/chengzhisu09-cloud/dsh-multiagent.git
dsh plugin --profile desktop add <克隆下来的绝对路径>

# 方式 B：打 tarball 再装（网络不稳时更可靠）
tar -czf dsh-multiagent.tgz -C <上级目录> dsh-multiagent
dsh plugin --profile desktop add ./dsh-multiagent.tgz
```

> **注意**：`files` 字段只包含 `lib` / `scripts` / `cordis.patch.yml` / `README.md`，
> 但**不能裁剪** —— 打包时整个目录一起，因为运行时还要读这些文件。

### 3. 重启 DSH

host 代码（`lib/index.js` 等）**必须重启 DSH 才生效**。
客户端（`lib/ui-client.js`）改动可以热更新。

### 4. 配 agent

打开面板 → 会议室 → 顶栏「＋」新建工程（填名称 + 绝对路径）。
然后：

```bash
# API 类：设环境变量
export QWEN_API_KEY=...      # 或 GLM / KIMI / GEMINI
# 注意：环境变量要在 DSH 进程的环境里，不是在普通 shell 里

# CLI 类：确认命令可用
agy models          # Antigravity
codex --version     # Codex
```

**没配的 agent 状态是 `unconfigured`，不会拖慢其他人。**

---

## 架构

```
┌─────────────────────────────────────────────┐
│  DSH GUI                                    │
│  └─ dsh-multiagent 面板（Shadow DOM）        │
│       └─ GET /dsh-multiagent/api/state      │
└──────────────────┬──────────────────────────┘
                   │
┌──────────────────▼──────────────────────────┐
│  lib/index.js       host 路由 + 编排         │
│    ├─ 串行锁 / 硬停止 / 超时分层              │
│    ├─ turnLoopDetector（编排层防循环）        │
│    └─ auditAgentReply（假跑审计）             │
├─────────────────────────────────────────────┤
│  lib/providers.js   模型调用层                │
│    ├─ kind: dsh   → DSH session             │
│    ├─ kind: api   → OpenAI 兼容 HTTP         │
│    ├─ kind: cli   → spawn 子进程             │
│    └─ kind: app   → bridge（人工）            │
├─────────────────────────────────────────────┤
│  lib/store.js       状态与持久化              │
│    ├─ state.json（原子写 + 重试）             │
│    ├─ roomAttention（Needs You 判定）         │
│    ├─ recallMessages（语义检索）              │
│    └─ capabilities / toolModel 配置          │
└─────────────────────────────────────────────┘
```

**关键数据**

```
~/.dsh/multiagent/state.json       状态主文件
~/.dsh/multiagent/events.jsonl     事件日志
<项目path>/../工程日志/projects/   每个工程的 jsonl
```

---

## API

前缀 `/dsh-multiagent`，全部 JSON。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state` | 全量状态（面板只调这个） |
| GET | `/api/room` | 会议室快照 |
| POST | `/api/room/send` | 发消息并派发（`{text, agentIds, projectId, riskAccepted}`） |
| POST | `/api/room/orchestrate` | 自动多轮讨论 |
| POST | `/api/room/orchestrate/stop` | 硬停止（杀整棵进程树） |
| POST | `/api/project` | 新建/更新工程（`status: 'archived'` 可归档） |
| POST | `/api/phase` | 新建阶段 |
| POST | `/api/agent` | 新建/更新 agent（**全量覆盖**，必须带原字段） |
| POST | `/api/task/dispatch` | 派任务（需 `riskAccepted: true`） |

**返回约定**：`{ ok: boolean, ... }`；错误时 `{ ok: false, error: string }`。

**真实退出码**（`gemini-web` 通道）：`0` 成功 / `1` 参数错 / `2` 未登录 / `3` 超时 / `4` 页面报错 / `5` 传输层 / `6` DOM 失效。

---

## 已知局限

写在最前面，免得你踩坑时以为是自己的问题。

- **假跑审计只覆盖 `project.path` 那一个目录**。如果 agent 被派去改别的目录（副本、临时工作区），跨目录的改动审计看不到，会误报 `claim_without_diff`。
- **`missing_cited_path` 只认绝对路径**。相对路径引用抓不到。
- **API 类 agent 天生没有工具**。它们的"核实"只能是推断，提示词里已经强制要求标注。
- **`kind: 'app'` / `'web'` 的 agent 是人工桥接**，不会自动执行。
- **DSH host 改动必须重启**。别问为什么改了没生效 —— 先跑 `precheck`（见下）。
- **前端 UI 依赖 DSH GUI 的 token**，本地脚本进不去，只能验 API。

### 自检

项目自带一套验收前置检查，改完代码**必须**先跑：

```bash
node scripts/precheck.mjs
```

它会检查：进程是否加载了最新代码、四个模块能否真实 `import`（这比 `node --check` 可靠，能抓 `ReferenceError`）、串行锁实现、硬停止接线、前端无孤儿引用。

**只有 19/19 全过，跑验收的结论才可信。**

---

## 开发

```bash
npm run check     # 语法检查（5 个文件）
npm test          # 单测（13 个）
```

改代码的纪律：

1. 每处改动加 `MARK:xxx` 注释说明**为什么**（不是改了什么）
2. 改完 `node --check` + 真实 `import` + 单测
3. host 改动跑 `precheck`
4. 改动前备份到 `.backups/`（已 gitignore）

---

## 借鉴与替代

这个项目的起点不是凭空设计的。最初要解决的问题是「一堆 agent 在同一台机器上怎么协作」，答案是从下面几个项目里学来的。**但学完之后在成本上做了系统性优化** —— 那一节在后面。

### 借鉴了什么

#### [GrokBot](https://github.com/reichenbach/grokbot-agent-bots) — 派活与审批门

> 「Give Grok Bot a crew of coding-agent teammates that work on your own machines, **with you as the approval gate**.」

| 它的设计 | 我们的对应实现 |
|---|---|
| 主 bot 派活，每个 agent bot 建分支、跑活、互相 review | 会议室的 `agt_lead` + 成员，串行/并行编排 |
| **Nothing is pushed, merged or posted without your OK** | `riskAccepted: true` 是派发的硬门槛；`[[PROPOSAL]]` 进人工确认队列 |
| **typed handoffs**（[参考架构](https://github.com/tiagovilasboas/grok-bot-architecture)） | `store.handoffs` + `/api/handoff`，交接要带类型与状态 |
| **persisted approval requests** | `store.proposals`（状态 `pending/approved/rejected`），不批准不生效 |
| 群聊本身也是 agent，`AGENT` / `ROOM` 两种类型，成员可返回 **`PASS`**（[架构分析](https://github.com/oceanz0312/grok-bot-analysis)） | 会议室成员表 + 每轮逐个编排；agent 可以选择简短回应或不接话 |

**这一条是地基** —— 「人在环上、AI 干活但不擅自上线」是我们整个审批链的原型。

#### [Orca](https://github.com/stablyai/orca) — Needs You 分区

> 「Amber question mark — waiting on you (permission / needs input); sidebar **"Needs You" counts** use the same glyph」
> 「Needs You cards tint amber; Done cards tint green」

| 它的设计 | 我们的对应实现 |
|---|---|
| 会话分 **Working / Done / Needs You** | `store.roomAttention()` 三分区 |
| `needs_input` 事件（agent 撞权限就发） | 五条判定：`failed` / `stopped` / `loop_broken` / `pending` / `audit.flags` 非空 |
| 顶栏 Needs You 计数 | `#needs-you-badge` 角标，>0 才显示 |
| 点进去看 pending question 摘要 | 点角标 → 自动筛选 + 滚到第一条待处理 |

`roomAttention` 这条**直接照搬了它的状态语义** —— 不用你盯着 agent 跑，得你先看的自动浮上来。

#### [Clawdbot](https://github.com/clawdbot/clawdbot) — 本地自托管

> 「MIT 协议开源，你在自己的设备上跑：Mac、Linux、Windows、甚至 VPS」

| 它的设计 | 我们的对应实现 |
|---|---|
| 本地优先，数据不出机 | 状态在 `~/.dsh/multiagent/state.json`，无云依赖 |
| MIT 协议 | 本项目也是 MIT |
| agent 有本机权限 | CLI 类 agent（agy / codex）能真读工程、真改文件 |

#### 另外两个

- **[Alma](https://alma.now)**（yetone） — **Tool Model 独立配置**（工具调用走便宜模型）的思路来源
- **[CLI-Anything](https://github.com/HKUDS/CLI-Anything)**（HKUDS） — SKILL.md 规范与 7 阶段方法论

---

### 高效替代：钱花在哪，省在哪

上面那些项目解决的是「能不能协作」，我们额外解决了「协作得起的吗」。

**一句话**：**每轮每个 agent 都要重发一遍历史，所以 agent 数 × 轮数 × 上下文长度 = 你真正在付的钱。**

围绕这条做的优化：

| 优化 | 怎么做的 | 省多少 |
|---|---|---|
| **消除重复提问** | `userText` 原来在同一 prompt 里出现两次（写进 messages 后又拼进「最近讨论」和「用户刚说」），传 `currentUserMsgId` 过滤 | **100% 重复提问** |
| **历史窗口收紧** | 过滤系统播报与自动阶段总结 + `contextLimit` 6→4 | 历史 token **-40~60%** |
| **按能力裁协议头** | 无写权限的 agent 不喂 riskPreamble（260 字）、不喂 `[[PROPOSAL]]` 模板 | 无写工具 agent **-35%** |
| **语义检索替代堆历史** | 零依赖 n-gram + TF-IDF + 余弦，只取 top-8 相关 | **不用 embedding API，省一次调用**；6ms、不调网络 |
| **Tool Model 分流** | 工具/轻活走便宜模型，主推理才用贵模型 | 简单操作的成本降到主模型的几分之一 |
| **假跑审计 0 token** | 宿主算工作区指纹、`existsSync` 查路径，不调模型 | **0 额外 token** |
| **死循环检测 0 token** | 编排层 hash 判重 + provider 层 stdout 重复行 | **0 额外 token**，且比等满超时快 15 分钟 |
| **超时分层** | agy 15 分钟 / codex 10 分钟，不再一刀切 5 分钟 | 不再「干一半被杀 + 重跑」双重烧钱 |
| **串行队列去重快照** | 每跑一个 agent 前不再全量 `structuredClone` | `roomSnapshot` **5→1 次** |
| **状态不存大 prompt** | 非桥接消息只存 `promptHash` + 字节数 | `state.json` **-70~75%**，每次落盘更快 |

**一个实测对照**（同一件事，两种做法）：

```
浏览器工具逐步操作   35 次工具调用 / 17 分钟 / 4 笔模型请求 / ¥1.0009 / 4186 万 tokens
封装成脚本一次跑      1 次工具调用 / 12.9 秒 / 1 笔模型请求 / 约 1/4 成本
```

**省的不是「工具调用次数」，是「模型请求轮数」** —— 每次工具调用都是一次独立模型请求，都会重发整个上下文。把「需要模型在环上一步步点」的活封装成脚本，让脚本自己跑完，token 就降下来了。

**另外两条看不见的省钱**：

- **假跑被抓 → 不用返工**。声称改完实际没改是最贵的失败 —— 你以为完事了，其实要重来一遍。
- **死循环被拦 → 不用等满超时**。原来是 15 分钟白烧，现在第 3 次重复就断。

---

## 致谢

---

## License

[MIT](./LICENSE)
