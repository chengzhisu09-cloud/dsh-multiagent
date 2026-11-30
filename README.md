# dsh-multiagent

把多个 AI agent 编排进同一个讨论室：互相看得见、能反驳、能被审计。它是运行在 DeepSeek Harness (DSH) 上的 cordis 插件，给一组 agent 一套议事规则、验收纪律和防作弊机制。不是「多开几个聊天窗口」，而是「一堆 agent 怎么开会」。

## 运行环境

| 依赖 | 版本 |
|---|---|
| DeepSeek Harness | >= 0.2.0-rc.1 |
| @deepseek-ai/cordis | ^4.0.4 |
| Node.js | >= 20 |

用了 DSH 的四处能力：`webServer.register()`（挂 API 与面板）、`ctx.tools`（与工具系统共存）、DSH session（`kind:'dsh'` 的 agent 就是当前主会话本身）、cordis 热加载。

## 可接入的模型

四类通道：

| 通道 | kind | provider | 怎么跑 | 文件工具 |
|---|---|---|---|---|
| DSH 本体 | `dsh` | dsh | 当前 DSH 主会话，能读真实文件、能做验收。唯一不需要配置、不需要 API key 的通道 | ✅ |
| CLI | `cli` | antigravity | `agy` 命令，模型 gemini-4-neon-\* / carbon-\* / hydrogen-\* / argon-\* / gemini-pro-orchestrator-\* / claude-opus-5-5-\* / claude-sonnet-5-5-\*，21+ 档在面板顶栏下拉切换 | ✅ |
| CLI | `cli` | codex | `codex exec`，模型由 `~/.codex/config.toml` 决定，可接任意 OpenAI 兼容端点 | ✅ |
| CLI | `cli` | gemini_web | 自建 `gemini-web.mjs`，通过 Edge CDP 驱动 Gemini 网页版（含 Pro 账号） | ❌ |
| API | `api` | qwen / glm / kimi / gemini_api | OpenAI 兼容 HTTP，见下表 | ❌ |
| 桌面/网页 | `app` / `web` | gemini / muse | 桥接，见下面说明 | ❌ |

API 通道全部走 OpenAI 兼容格式：

| provider | baseUrl | 环境变量 | 默认模型 |
|---|---|---|---|
| qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `QWEN_API_KEY` / `QWEN_MODEL` | qwen-flash |
| glm | `https://open.bigmodel.cn/api/paas/v4` | `GLM_API_KEY` / `GLM_MODEL` | glm-4.5-air |
| kimi | `https://api.moonshot.cn/v1` | `KIMI_API_KEY` / `KIMI_MODEL` | kimi-k3 |
| gemini_api | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY` / `GEMINI_MODEL` | gemini-2.5-flash |

想接别的厂商（DeepSeek 官方 / OpenRouter / 本地 Ollama / vLLM），只要 baseUrl 兼容，改一条配置即可。API 类 agent 没有文件工具，提示词会明确告知「你看不到任何文件，拿不准就标注为推断」。

桌面/网页通道：

| provider | 状态 |
|---|---|
| gemini | Gemini 桌面客户端（Electron），app.asar 里硬编码 18 项调试参数黑名单，桌面端自动化走不通；已由 gemini_web 替代，实际使用走 gemini_web |
| muse | Meta Muse 网页版，已接入面板，走自动通道 |

这类 provider 默认状态是 `bridge`。实际使用中 Gemini 走 `gemini_web`，Muse 走自动通道，都不需要人工回填。

## 核心特性

### 假跑审计

LLM 最常见的失败不是答错，是声称做了没做的事。这个项目在宿主侧做事后对账，零额外 token。命中后在消息末尾追加 `[宿主审计警告]`，并写进 `message.audit` 字段。

| 标记 | 含义 |
|---|---|
| `claim_without_diff` | 声称「已修改 X」但工作区指纹前后没变化 |
| `no_tool_claim_read` | 无文件工具的 agent 声称「我读过/核实过某个路径」 |
| `missing_cited_path` | 引用了不存在的路径（`existsSync` 失败） |

使用前提：调 `/api/room/send` 时必须带 `projectId`（且项目有 `path`），否则算不出指纹。

### 死循环双层检测

| 层 | 判定条件 | 动作 |
|---|---|---|
| 编排层 | key = `sha256(agentId\|projectId\|phaseId\|normalize(userText))`，同一 key 120 秒内 3 次且工作区指纹未变化 | 返回 `status: loop_broken`，不启动 provider；工作区有变化就清零计数，合法重试不会被误杀 |
| Provider 层 | stdout 同一规范化行 30 秒内出现 ≥15 次且净增字符 <100 | `killTree`，返回 `loop_broken`；忽略短行和 PASS/进度条 |

### 「需要你」分区

消息分三类：Working / Done / Needs You。等你拍板的浮到最上面，顶栏一个角标显示数量。判定规则（命中任一即进 Needs You）：status 为 `failed` / `stopped` / `loop_broken` / `pending`，或 `audit.flags` 非空。点角标 → 自动切到会议室 → 只筛这些消息 → 滚到第一条。

### 语义检索（零依赖）

解决「只看最近 6 条」硬截断丢上下文的问题。实现是字符级 n-gram（中文 2-3 gram + 英文单词）+ TF-IDF + 余弦相似度，取 top-K（默认 8）且相似度 ≥ 0.05，与「最近 N 条」去重合并。实测：200 条历史里埋 3 条相关的，3 条全部命中 top-3，耗时 6ms。没有引入任何 npm 包，不调网络、不调模型。默认关闭（`room.semanticRecall: false`）。

### 剪枝

| 手段 | 省多少 |
|---|---|
| 消除 userText 重复（传 `currentUserMsgId` 过滤） | 同一 prompt 原本出现两次，省 100% 重复提问 |
| 历史窗口（过滤系统播报与自动阶段总结，contextLimit 6→4） | 历史 token -40~60% |
| 按能力裁协议头（无写权限的 agent 不喂 riskPreamble） | 约 -35% |
| 语义检索替代堆历史 | 不用 embedding API，省一次调用 |
| Tool Model | 工具/轻活走便宜模型 |
| 假跑审计与死循环检测 | 0 额外 token |
| 超时分层（agy 15 分钟 / codex 10 分钟 / 其余 5 分钟） | 避免「干一半被杀 + 重跑」双重烧钱 |
| 串行队列去掉每个 agent 前的全量快照 | roomSnapshot 5→1 次 |
| 状态不存大 prompt（只存 promptHash + 字节数） | state.json -70~75% |

### 其他

| 特性 | 说明 |
|---|---|
| 按工程隔离 | 消息带 `projectId`，面板顶部工程选择器切换只看对应工程；「全部项目」看全部 |
| 锁与硬停止 | 串行中再发返回 409；`/stop` 杀整棵进程树；坏 JSON 不击穿锁 |
| 新建/归档工程 | 顶栏「＋」直达；归档后从列表隐藏，历史消息与日志保留 |

## 成本实测

同一件事，两种做法的对照：

| 做法 | 工具调用 | 耗时 | 模型请求 | 花费 | tokens |
|---|---|---|---|---|---|
| 浏览器工具逐步操作 | 35 次 | 17 分钟 | 4 笔 | ¥1.0009 | 4186 万 |
| 封装成脚本一次跑 | 1 次 | 12.9 秒 | 1 笔 | 约 1/4 | — |

核心结论：省的不是「工具调用次数」，是「模型请求轮数」。每次工具调用都是一次独立模型请求，都会重发整个上下文。

另外两条看不见的省钱：假跑被抓就不用返工；死循环被拦就不用等满超时。

## 快速开始

前提：已装 DSH，知道 profile 目录（通常 `~/.dsh/profiles/desktop`）。

```bash
### 1. 装插件
git clone <repo-url> && cd dsh-multiagent
dsh plugin --profile desktop add "$PWD"
> 也可以先打 tarball 再装

### 2. 重启 DSH（host 代码必须重启才生效；客户端可热更新）
```

然后配 agent：打开面板 → 会议室 → 顶栏「＋」新建工程 → 设环境变量（`QWEN_API_KEY` 等）。CLI 类确认命令可用：

```bash
agy models
codex --version
```

没配的 agent 状态是 `unconfigured`，不会拖慢其他人。

## 架构

| 文件 | 职责 |
|---|---|
| `lib/index.js` | host 路由 + 编排（串行锁 / 硬停止 / 超时分层 / turnLoopDetector / auditAgentReply） |
| `lib/providers.js` | 模型调用层（kind: dsh / api / cli / app 四条分支） |
| `lib/store.js` | 状态与持久化（state.json 原子写 + 重试、roomAttention、recallMessages、capabilities / toolModel 配置） |
| `lib/ui-client.js` | 面板（Shadow DOM） |

数据落点：`~/.dsh/multiagent/state.json`、`events.jsonl`、`<项目>/../工程日志/projects/`。

## API

前缀 `/dsh-multiagent`，全部 JSON。返回约定 `{ ok: boolean, ... }`；错误时 `{ ok: false, error: string }`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state` | 全量状态（面板只调这个） |
| GET | `/api/room` | 会议室快照 |
| POST | `/api/room/send` | 发消息并派发（`{text, agentIds, projectId, riskAccepted}`） |
| POST | `/api/room/orchestrate` | 自动多轮讨论 |
| POST | `/api/room/orchestrate/stop` | 硬停止（杀整棵进程树） |
| POST | `/api/project` | 新建/更新工程（`status:'archived'` 可归档） |
| POST | `/api/phase` | 新建阶段 |
| POST | `/api/agent` | 新建/更新 agent（全量覆盖，必须带原字段） |
| POST | `/api/task/dispatch` | 派任务（需 `riskAccepted: true`） |

```bash
curl -X POST "$DSH_HOST/dsh-multiagent/api/room/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"核对一下 README 里的版本号","agentIds":["dsh"],"projectId":"proj_xxx","riskAccepted":true}'
```

## 已知局限

| 局限 | 说明 |
|---|---|
| 假跑审计覆盖范围 | 只覆盖 `project.path` 那一个目录，跨目录的改动看不到 |
| `missing_cited_path` | 只认绝对路径 |
| API 类 agent | 天生没有工具 |
| host 改动 | 必须重启 DSH 才生效 |
| 前端自检 | UI 依赖 DSH GUI 的 token，本地脚本进不去，只能验 API |

自检脚本，19/19 全过才算数：

```bash
node scripts/precheck.mjs
```

## 借鉴来源

| 项目 | 借了什么 |
|---|---|
| GrokBot（reichenbach/grokbot-agent-bots） | 审批门（you as the approval gate）、typed handoffs、persisted approval requests、PASS 沉默机制 |
| Orca（stablyai/orca） | Needs You 三分区、amber/green 状态色、needs_input 事件 |
| Clawdbot（clawdbot/clawdbot） | 本地自托管 + MIT |
| Alma（alma.now，yetone） | Tool Model 独立配置 |
| CLI-Anything（HKUDS） | SKILL.md 规范与 7 阶段方法论 |

## License

MIT