# dsh-multiagent 四层架构整合工程书

> 文档状态：架构与落地规格（Phase 0 已完成止血与三仓隔离验证；Phase 1~4 待按本规格施工）  
> 目标仓库：`D:\work-0\dsh-multiagent`（含变体同步至 `multiagent-codex` / `multiagent-agy`）+ `D:\work-0\vscode-mcp`  
> 禁碰红线：未获明确授权前，**绝不读写** `agent.cordis.yml`、`views.json`、`memory.db`；不碰 `D:\work-0\新桥` 业务源码。

---

## 0. 一页纸结论

### 0.1 这份工程书要干什么

1. **打通「按工程分开」横切隔离**：把目前只停留在前端 UI 展示层（`lib/ui-client.js:1508-1513`）的 `projectId` 隔离，下沉贯彻到 **L1 召回**（`store.js:1338-1353`）、**L3 上下文拼装**（`providers.js:220-236, 337-339`）、**L2/L4 Shadow 观测**（`index.js:98-117`）与 **L3 块索引键** `(project_id, block_type, block_id, hash, heat)`。
2. **整合四层架构（L1 匹配 → L2 决策 → L3 上下文 → L4 学习）与三类已筛选机制**：
   - **Engram 迁移**：只取 **NFKC + 空白/大小写归一化 + 20 组工程同义词微表 + 精确路径优先**，落到 `recallTerms`（`store.js:92-115`）与 `routeTask`（`router.js:304-462`）。
   - **JEV 迁移**：只取 **封闭选项置信度（`high | medium | low`）+ 信号透传 + 阈值分支闸**（`router.js:450-462` + `index.js:98-117`）；`autoRouteEnabled` 默认仍锁 `false`。
   - **MFlashKV & DSpark 迁移**：以 **同轮共享底座（O(N)→O(1)）+ 串行增量 1 条 + 消费前 `mtimeMs:size` 校验** 改造 L3（`providers.js:204-362`、`index.js:362-629`）；以 **4 入口 Shadow 补盲 + 保留 `FROZEN_84_ROUNDS` 底盘 + RAR 分歧硬例追加** 改造 L4（`index.js:783-810, 1088-1100`、`router.test.mjs:1356-1404`）。
3. **补齐协同面板硬权限闸（`writePolicy` Capability Lease 协议）**：解决 `知识库/协同面板/03-合并后的协同契约.md:38` 自承缺口，通过 `dsh-multiagent` 签发短期 HMAC 租约 → `mcp-bridge.mjs` 透传 → `extension.js:2015-2081` 强制校验，使 `read_only` 与红线三件套写请求被硬件级 `403` 拒止。
4. **执行 8 项严格剪枝与存量债清尾**：清除 `新桥-prj_xinqiao.jsonl` 测试污染行、`state.json` 5 个测试残余工程与仓内冗余 `.bak-*`，同时砍掉高复杂度/负 ROI 的伪映射。

### 0.2 这份工程书明确不干什么

- **不**把 `router.js`（462 行）规则引擎替换成滚动 XOR 查表或静态哈希表（会丢否定语境剥离与 `0 fsReadViolations` 红线）。
- **不**在 `store.js`（`recallTerms` / `rankRecall`）引入素数分段哈希表（无神经网络 `wkv/gate` 稀释桶内碰撞，JS 精确 Map + `recallTfCache` 已在 200 条消息下实测 6 ms）。
- **不**用 `route-shadow.jsonl` 历史去「预热」下一轮路由（跨轮用户意图不连续，必然造成读写权限串线）。
- **不**为 27 篇 / 58.9 KB 的 Obsidian 知识库建立重型异步块预取队列或后台索引线程（改为 ≤ 3 KB 静态 Pinned 索引卡）。
- **不**在本次改造中修改 `lib/ui-client.js`（2,372 行）和 `lib/dsh-lead.js`（219 行，仅作 L5 执行层消费 L3 结果）。
- **不**在未获单独明确授权前读写 `memory.db`（868 条 `project` 轨内部结构暂标 `[待定]`）。

### 0.3 预期收益量化（实测基线 vs 改造后目标）

| 指标 | 现状基线（实测） | 改造后目标 | 节省/收益与算式 |
|---|---|---|---|
| `工程日志/projects/` 垃圾文件数 | 4,350 文件（Phase 0 前） | **8 个真实工程文件** | **-99.82%**（Phase 0 已实测清走 4,342 个，降 99.82%） |
| `新桥-prj_xinqiao.jsonl` 体积 | 4,077 行 / 744,172 B | **估算 ~70 行 / ~25 KB** | **估算 -98.3% 行数 / -96.6% 字节**（实测仅 ~70 行非单测，算式：`1 - 70/4077 = 98.28%`） |
| 召回池跨工程噪音比（以 `prj_xinqiao` 视图为例） | `200/239`（83.7% 已标消息属他工程；含无归属 52 条共 `252/291 = 86.6%`） | **0%**（严格 `m.projectId === projectId`） | **跨工程误召回 -100%**；估算省 token：`N_agents × k_cross × (recallMsgChars / 2.5)`，取 `N=4, k=3, 600字` ≈ **2,880 tokens/轮（估算）** |
| N 成员同轮 L3 底座处理次数 | `O(N)`（每成员全跑过滤/裁剪/拼接） | **1 次共享底座 + O(N) 轻装配** | 历史裁剪与底座准备降 **`(N-1)/N`**（`N=4` 时 **-75%**，估算节省同轮主机 CPU 与重复对象分配） |
| Shadow 入口覆盖率 & `projectId` 覆盖率 | `2/4` 入口、`0/27`（0%）带 `projectId` | **`4/4` 入口、100% 带 `projectId`** | 消除 `orchestrate` 与 `multiagent_dispatch` 两个采集盲区 |
| 未授权写 / 红线文件写入拦截率 | **0%**（靠 prompt 约束） | **100%**（`extension.js` 返回 HTTP `403`） | 估算开销 `< 0.5 ms/次`（内存 HMAC 验签 + 路径前缀比对，估算） |

### 0.4 预期风险总览

核心风险集中在 4 处：① `projectId` 过滤启用后，52 条无 `projectId` 的早期历史消息在单工程视图下默认不可被召回（需靠 `includeGlobal` 显式回退）；② L3 共享底座若误把 `canWrite` 或 `self-history-skip` 写进共享对象会导致成员间越权或角色串词；③ `vscode-mcp` Lease 切到 `enforce` 后，未携带租约的外部手工脚本会被 403 拦截（需先经 `audit` 模式灰度）；④ 裸跑 `node --test` 未带 `--import ./test/_log-isolation.mjs` 仍可能漏写生产日志目录（需代码层防呆兜底）。详见第 8 章。

---

## 1. 现状基线

### 1.1 代码规模（2026-12-11 实测）

主仓 `D:\work-0\dsh-multiagent\lib\` 共 **7 个活跃文件**，逐行实测如下（按 1-based 非空尾行计数合计 **7,479 行**，不含 UI 6 文件 **5,107 行**；按 `split(/\r?\n/)` 计尾换行合计 **7,486 行 / 5,113 行**；Phase 0 删 `store.js:227` 与 `515` 前基线为 **7,482 行 / 5,109 行**）：

| 文件 | 行数（1-based / split） | 字节数 | 当前职责与四层归属 |
|---|---:|---:|---|
| `lib/dsh-lead.js` | 219 / 220 | 10,390 B | DSH Web API 会话执行器（带 `workspaceCwd` 切换隔离）→ **L5 执行层** |
| `lib/index.js` | 1,133 / 1,134 | 69,418 B | 插件入口、HTTP/MCP 路由、圆桌编排、Shadow 接线 → **L2/L3/L4 编排枢纽** |
| `lib/providers.js` | 1,159 / 1,160 | 63,459 B | `buildRoomPrompt` / `buildLeadPrompt`、CLI/API 调用、假跑审计、指纹 → **L3 核心 + L5** |
| `lib/room-ops.js` | 279 / 280 | 11,565 B | `createRoomLock`、`handleRoomReply`、`stopRoomRun`、`createTaskExecutor(maxConcurrent=2)` → **L5/锁** |
| `lib/router.js` | 462 / 463 | 18,764 B | 纯函数 4 维 10 规则（`R0-R9`）任务路由器 → **L1+L2** |
| `lib/store.js` | 1,855 / 1,856 | 99,485 B | 原子 `mutate(`、`recallTerms`/`rankRecall`、`handoffs`、工程日志 → **L1+L3+存储** |
| `lib/ui-client.js` | 2,372 / 2,373 | 132,923 B | Shadow DOM 面板、`filterMsgsByProject`、15s 按需轮询 → **UI 展示层（本次 0 改动）** |
| **主仓小计** | **7,479 / 7,486** | **406,004 B** | 不含 UI 6 文件：**5,107 / 5,113 行** |

变体与跨仓基线：
- `D:\work-0\multiagent-codex\lib\`：6 文件（无 `dsh-lead.js`），split 合计 **7,274 行**（不含 UI **4,894 行**），CRLF 保留；
- `D:\work-0\multiagent-agy\lib\`：6 文件（无 `dsh-lead.js`），split 合计 **7,274 行**（不含 UI **4,894 行**），CRLF 保留；
- `D:\work-0\dsh-multiagent-4n\lib\`：5 文件（旧实验分支，无 `room-ops.js` / `router.js`，无 `test/_log-isolation.mjs`），合计 **5,165 行**；
- `D:\work-0\vscode-mcp\`：v`0.4.0`，`extension.js` **2,291 行（84,580 B）**、`mcp-bridge.mjs` **380 行（21,373 B）**；
- 自动化测试基线：`test/store.test.mjs` **41 条**、`test/router.test.mjs` **6 条**（含 `FROZEN_84_ROUNDS` 84 轮重放：`primaryMatch 46.4%`、`pairMatch 61.9%`、`fsReadViolations 0`、`forbidWriteViolations 0`、`fallback <= 15%`）、`test/sync-variants.test.mjs` **2 条**，全仓 **49 条**。

### 1.2 六个数据源规模（实测）

| 数据源 | 位置与实测规模 | 现状与核心断层 |
|---|---|---|
| **1. 工程日志** | `CURRENT.md`（`2,643 B`，更新停在 `2026-11-24`）；`log.jsonl`（`209` 条 / `190,147 B` / `12` 工程）；`projects/`（**8 个**真实 `.jsonl`，另 `MIGRATION-20261121T114159.md` 与 `_backup-20261121T114159`） | Phase 0 已将 4,342 个测试垃圾移入 `_junk-backup-2026-12-10/`；**残余债**：`新桥-prj_xinqiao.jsonl` 被历次未隔离测试撑到 **4,077 行 / 744,172 B**（含 `proposal.decide:434`、`handoff.update:824`、`change:1031` 等 ~4,000 行测试记录）；`lab-2026` 在 `log.jsonl` 有 63 条但 `projects/` 无对应文件 |
| **2. 记忆四轨** | `key`（几十条）/ `project`（用户口径 868 条）/ `daily` / `user` | `memory.db` 受红线保护未读取；内部表结构与分片迁移细则 **`[待定]`** |
| **3. Obsidian 知识库** | `D:\work-0\知识库\`：27 篇 Markdown，共 **60,273 B（58.9 KB）**，最新 mtime `2026-12-05` | 27/27 带 frontmatter 与 tag，9 篇含 `[[双链]]`；但停更在 `2026-12-05`，缺 `新桥` 与 `外骨骼概念-脉联` 目录，且 `协同面板/01` 存在事实过期 |
| **4. `vscode-mcp` 桥** | `D:\work-0\vscode-mcp\` v`0.4.0`，动态本地端口（某实例曾见 `42060`），`x-token` 每次激活随机生成 | 已具 `read_file {fromSelection, fromGrep}`、`grep {toFile, filesOnly, perFile}`、`apply_patch {dryRun, edits}`、`open_diff`、`diagnostics`、`stats`；**缺口**：无调用方身份识别，不校验 `writePolicy` |
| **5. 运行态与会议状态** | `~/.dsh/multiagent/state.json`（**975,368 B**）：10 工程（5 真实 + 5 测试残余）、19 agent、21 task、14 run、10 proposal、25 summary、0 handoff；`rooms[0].messages` **291 条**（平均 1,383 字符，239 条带 `projectId`，覆盖率 **82.1%**）；`route-shadow.jsonl` **27 条**（`room.send` 26 + `task.dispatch` 1，规则分布 `R7:9, R0:5, R6:5, R8:4, R1:3, R9:1`，`projectId` 覆盖率 **0%**）；`events.jsonl` **606 行（49,432 B）** | 后端 `recallMessages`（`store.js:1338`）、`buildRoomPrompt`（`providers.js:220`）、`buildLeadPrompt`（`providers.js:337`）**完全不过滤 `projectId`**；Shadow 漏接 `/api/room/orchestrate` 与 `multiagent_dispatch` |
| **6. 会议编排机制** | `serial`（`index.js:453`）、`parallel`（`index.js:505-629`）、`orchestrate`（`index.js:362-449`）、`taskExecutor`（`room-ops.js:125-279`） | 并行与自动讨论每成员各自调 `buildRoomPrompt`/`buildLeadPrompt`，同批历史被重复过滤与裁剪 N 次；串行每步经 `roomMessagesTail()` 重剪全窗 |

### 1.3 已知问题与已验证的修复（含 Phase 0 已完成项）

- **Phase 0 已验证完成项**：
  1. 新增 `test/_log-isolation.mjs`（15 行，Node 24 `--import` 预加载在静态 ESM import 前抢先将 `DSH_MULTIAGENT_LOG_DIR` 指向临时目录并在退出时清理）；
  2. 修改 `package.json:35`（`test` 脚本）与 `scripts/sync-variants.mjs:422-431`（`verifyRepo`）均带上 `--import ./test/_log-isolation.mjs`；
  3. 清理 `D:\work-0\工程日志\projects\` 中 **4,342 个**测试垃圾文件至 `D:\work-0\工程日志\_junk-backup-2026-12-10/`，`projects/` 从 4,350 降至 **8 个**；
  4. 删除 `store.js:227` 中 `antigravity` 默认 `workdir`（`'D:\\work-0'`）及 `store.js:514-518` 中迁移 `v4` 的硬补；
  5. 通过 `scripts/sync-variants.mjs` 在 `dsh-multiagent`、`multiagent-codex`、`multiagent-agy` 三仓跑通 `store.test.mjs` **41/41**，隔离实测零污染。
- **前期已验证核心修复（保留为底座）**：`readBody` UTF-8 Buffer 拼接（`index.js:49`）、`createRoomLock` 单一状态机（`room-ops.js:7-64`）、`write-coalesce-turn` 单次原子提交（`store.js:1416-1463`）、`audit-multi-base` 多目录假跑审计（`providers.js:918, 1008`）、`idle-timeout` 空闲超时+硬上限（`providers.js:381, 838`、`dsh-lead.js:123`）、`truncateHeadTail` 按整行 60/40 截断（`providers.js:13-99`）、`rankRecall` 零依赖 TF-IDF（`store.js:120-168`）、`poll-smart-lifecycle` 15s 按需轮询（`ui-client.js:1237-1271`）。
- **尚待解决的 5 个核心真问题**：① 后端检索与历史窗不过滤 `projectId` 导致跨工程串词；② 2 处 Shadow 盲区 + 0% `projectId` + 无置信度分档；③ N 成员同轮 L3 重复处理历史 `O(N)` 遍 + 缺通道 B 校验；④ `vscode-mcp` 无 `writePolicy` 强校验（桥不认识调用方）；⑤ `新桥-prj_xinqiao.jsonl`（4,077 行）与 `state.json`（5 个测试工程）及文档过期未清理。

---

## 2. 目标架构

```text
+======================================================================================+
|                         横切维度 A: projectId 工程隔离闭环                            |
|   [请求 projectId] -> L1 过滤 -> L2 Shadow 标定 -> L3 块索引键/历史过滤 -> L4 分盘   |
+======================================================================================+
|  入口层 (lib/index.js)                                                               |
|   ├─ /api/room/send (serial/parallel)  ├─ /api/room/orchestrate                      |
|   ├─ /api/task/dispatch                └─ MCP: multiagent_dispatch                   |
+----------------------------+-------------------------------+-------------------------+
                             |                               |
                             v                               v
+----------------------------------------+    +----------------------------------------+
| L1 匹配层 (store.js + router.js)       |    | L2 决策层 (router.js + index.js)       |
| - recallTerms: NFKC + 同义词微表(<=25) |--->| - 封闭选项置信度: high / medium / low  |
| - routeTask: 关键词/路径/否定剥离      |    | - signals[] 明细 + calibrated:false    |
| - 严格 projectId 前置过滤              |    | - autoRoute 闸(默认关; low 必转 lead)  |
+----------------------------+-----------+    +--------------------+-------------------+
                             |                                     |
                             | (roleKey + projectId + recalled)    | (routeShadow 全量4入口)
                             v                                     v
+----------------------------------------+    +----------------------------------------+
| L3 上下文层 (providers.js + store.js)  |    | L4 学习层 (store.js + test/scripts)    |
| [O(N)->O(1) 共享底座]                  |    | - route-shadow.jsonl (4入口+projectId) |
| - 1次过滤/Pinned卡(<3KB)/消息预裁剪    |    | - RAR 锚点抽取 -> HARD_CASES 回归集    |
| - 按 role/cap/self-skip 轻装配         |    | - 保留 FROZEN_84_ROUNDS 作基线底盘     |
| - 串行仅增量 1 条; 并行共享底座        |    | - 人工标签 >=100 条前不启用自动校准    |
| [分层块源 & 双通道]                    |    +----------------------------------------+
| - Pinned: .project-context + KB摘要卡  |
| - Warm: recallTfCache (按projectId)    |
| - Cold/Live: 通道A(fs) vs 通道B(mcp)   |
| - 消费前验证: mtimeMs:size / afterByDir|
+----------------------------+-----------+
                             |
                             v
+======================================================================================+
|              横切维度 B: capability & writePolicy Capability Lease 权限闸            |
|  createHandoff/dispatchTask 签发 HMAC Lease -> mcp-bridge.mjs 透传 x-mcp-lease ->    |
|  vscode-mcp/extension.js handleCall() 强校验 (read_only/白名单/红线三件套 -> 403)   |
+======================================================================================+
                             |
                             v
+--------------------------------------------------------------------------------------+
| L5 执行与审计层 (dsh-lead.js / providers.js / room-ops.js / vscode-mcp)              |
| - askDshLead / runProvider / runApiProvider / createTaskExecutor(max=2)              |
| - auditAgentReply(多目录指纹) + .vscode-mcp.log(含 leaseId/verdict) + projectLog     |
+--------------------------------------------------------------------------------------+
```

### 顺序依赖与降级总原则

- **请求链顺序**：入口鉴权/占锁（`roomLock`） → **L1+L2** 仅执行一次（单次调度耗时 < 0.2 ms，结果写 Shadow） → **L3** 构建共享底座（`prepareSharedRoomBase`）+ 按 `roleKey` 复用召回（`recallForRoom`） → **L5** 携带 `Capability Lease` 执行 → **L4** 异步记录结果（绝不阻塞主请求）。
- **单层降级**：L1 同义词报错 → 退回原生 `recallTerms`；L2 置信度低或开关关闭 → 回落 `autoMemberIds`（`autoRouteEnabled=false`）；L3 共享底座或召回失败 → `providers.js` 退回无召回直裁历史；通道 B（`vscode-mcp`）离线 → 只读退回通道 A（`fs`），写工具拒绝越级降级；L4 写 Shadow 失败 → 仅记 `ctx.logger.warn`（`index.js:115`）。

---

## 3. 每层详细设计

### 3.1 L1 匹配层

1. **职责**：提供确定性、零外包依赖的词法归一与双轨匹配：① 检索分词与精确路径加权（`store.js`）；② 路由特征信号提取（`router.js`）。
2. **输入 / 输出**：
   - 检索侧输入：`raw: string`、`messages: RoomMessage[]`、`{ query, projectId, includeGlobal = false, limit = 5, minScore = 0.05 }`；输出：`Map<term, count>` 及 `[{ ...slimMsg, score }]`。
   - 路由侧输入：`(text: string, ctx)`；输出：`{ dims, matchedSignals: string[] }`。
3. **改动落点（文件:行号）**：
   - `lib/store.js:87-115`（`recallTerms`）：
     1. 对 `indexed` 先执行 `.normalize('NFKC')`、空白折叠 `\s+ -> ' '`、保留私用符号安全边界；
     2. 增设轻量工程同义词规范映射 `RECALL_SYNONYMS`（严格上限 **≤ 25 组**，如 `单测/单元测试/测试 -> test`、`桥/编辑器桥/vscode-mcp -> vscodemcp`、`假跑/幻觉审计 -> hostaudit`、`会议室/圆桌 -> room`），仅对命中全词或 CJK 2~4 字片追加规范词项；
     3. 增设 **精确路径/文件名加权信号**：从 `RECALL_WORD` 命中的含 `.` / `/` / `_` 标识符（如 `store.js`、`route-shadow.jsonl`、`prj_xinqiao`）以固定权重倍数（`×2` 计入 `tf`）优先于普通模糊 n-gram。
   - `lib/store.js:1338-1353`（`recallMessages`）：
     - 签名新增 `{ projectId = '', includeGlobal = false }`；
     - 在 `pool` 过滤条件（L1344-1345）增加：当 `projectId` 非空时，要求 `m.projectId === projectId || (includeGlobal && !m.projectId)`；同时修改 `recallTfCache` 命中仍按 `m.id`（因为缓存的是单条消息切词 `tf`，与项目无关，但 `idf` 必须仅基于过滤后的 `pool` 现算，天然实现工程内词频隔离）。
   - `lib/router.js:304-424`（`routeTask`）：
     - 保留全部现有关键词表与否定句剥离正则（L209-215）；收集命中特征明细数组 `signals`（例如 `'firstline:write'`、`'forbid_write'`、`'path:multi'`、`'explicit_read'`、`'conflict'`、`'fallback:r0'`）供 L2 判定置信度。
4. **开关与默认值**：
   - `room.l1NormalizeEnabled`：默认 `true`（在 `defaultRoom` `store.js:243` 及 `ensureStructure` `store.js:390` 补齐，`updateRoomSettings` `store.js:1649` 可热切）；
   - `room.projectScopedRecall`：默认 `true`（`false` 时退回全池混查行为以兼容特殊调试）。
5. **降级路径**：`l1NormalizeEnabled === false` 时跳过 `NFKC` 与 `RECALL_SYNONYMS`，行为退回改前；同义词表解析异常直接捕获并仅用原文词项。
6. **验收判据**：
   - `node --import ./test/_log-isolation.mjs --test test/store.test.mjs test/router.test.mjs` 全绿；
   - 新增隔离单测：构造 `prj_A`（含唯一词 `X_ALPHA`）与 `prj_B`（含唯一词 `X_ALPHA`），传 `projectId: 'prj_A'` 调用 `recallMessages` 命中 `prj_B` 消息数 **`=== 0`**；
   - 性能实测：300 条消息池下 `rankRecall` 耗时 `< 10 ms`（基线 200 条为 6 ms）。

---

### 3.2 L2 决策层

1. **职责**：将 `router.js` 规则输出从「无置信度硬猜」升级为 JEV 式的**封闭选项 + 显式置信度分档 + 信号与阈值分支**，并补全全部 4 个入口的 Shadow 观测。
2. **输入 / 输出**：
   - `routeTask(text, ctx)` 新增返回字段：
     - `confidence: 'high' | 'medium' | 'low'`（封闭 3 档枚举）
     - `signals: string[]`（来自 L1 的客观命中证据）
     - `calibrated: false`（未完成人工真值拟合前强制为 `false`，禁止伪造概率浮点数）
3. **改动落点（文件:行号）**：
   - `lib/router.js:426-462`（`routeTask` 返回与冲突分支）：
     - **确定性分档规则**：
       - `low`：`!raw`（L310） || `conflict === true`（L427） || `rule === 'R0'`（L439） || 仅有 `hasAnyPath` 兜底且无 `readSignals`/`writeSignals`/`probe`/`ops`/`copy`；
       - `high`：非 `low` 且首行直接命中强指令（`isProbeSignal` || `isDocWriteNoCode` || `redline` || `hasWriteOnFirst` || `hasReadSignalOnFirst` || 首行 `ops`/`copy`）；
       - `medium`：其余通过正文 `headText` 推断命中的样本。
   - `lib/index.js:98-117`（`recordRouteShadow`）与 `lib/store.js:1631-1646`（`appendRouteShadow`）：
     - 增加持久化字段：`projectId: asText(entry.projectId, 80)`、`confidence: asText(entry.confidence, 16)`、`signals: Array.isArray(entry.signals) ? entry.signals.slice(0, 12) : []`、`calibrated: Boolean(entry.calibrated)`。
   - **Shadow 补盲 2 处缺失入口**：
     - `lib/index.js:803-809`（`/api/room/orchestrate` 在 `appendRoomMessage` L803 之后、返回 `202` 之前）调用 `await recordRouteShadow({ entry: 'room.orchestrate', projectId: project?.id || '', text: userText, routeCtx: { project, autoMemberIds: room.room.autoMemberIds }, actual: hasManual ? 'manual' : memberIds, logger: ctx.logger })`；
     - `lib/index.js:1096-1098`（MCP `multiagent_dispatch` 在 `store.dispatchTask(args)` L1096 之后）补充 `await recordRouteShadow({ entry: 'multiagent_dispatch', projectId: dispatched.project?.id || '', text: taskText, routeCtx: { project: dispatched.project || null, autoMemberIds: roomSnap?.room?.autoMemberIds }, actual: args.agentId ? 'manual' : [dispatched.agent.id], logger: ctx.logger })`；
     - 同步补齐已有两处：`lib/index.js:660-665`（`/api/task/dispatch`）与 `lib/index.js:853-858`（`/api/room/send`）传入 `projectId: dispatched.project?.id || ''` 与 `projectId: project?.id || ''`。
   - **自动接管阈值闸**（预留接线点：`lib/index.js:836` 与 `lib/index.js:801`）：
     - 仅当 `room.autoRouteEnabled === true` 且用户未手工指定 `agentIds` 时触发：若 `routed.confidence === 'high' && !routed.needsClarify`，采用 `routed.suggested`；若 `routed.confidence === 'low' || routed.needsClarify`，强制单推 `['agt_lead']`（不擅自拉起 `fsWrite` 成员）；`medium` 保持保守回落 `room.autoMemberIds`。
4. **开关与默认值**：`room.autoRouteEnabled`（`store.js:255, 419`）在 Phase 1~3 **锁定默认 `false`**，仅写 Shadow 不改派发。
5. **降级路径**：`recordRouteShadow` 内部全包 `try/catch`（`index.js:111-116`），失败仅打 `warn` 日志；L2 分档逻辑不影响 `dims`/`rule`/`suggested` 现有计算。
6. **验收判据**：
   - `test/router.test.mjs:1356` 84 轮重放 `primaryMatch`（46.4%）、`pairMatch`（61.9%）、`fsReadViolations`（0）、`forbidWriteViolations`（0）零退化；
   - `conflict` 与 `R0` 样本 100% 标为 `confidence: 'low'`；
   - `router.test.mjs:1406` 扩充测试后，4 个入口（`room.send` / `room.orchestrate` / `task.dispatch` / `multiagent_dispatch`）落盘 `route-shadow.jsonl` 覆盖率 **100%**，`projectId` 与 `confidence` 字段存在率 **100%**。

---

### 3.3 L3 上下文层（核心详设）

#### 3.3.1 工程隔离历史窗过滤

- **现状问题**：`providers.js:220-225`（`buildRoomPrompt`）与 `providers.js:337-339`（`buildLeadPrompt`）接收全量 `history`，从未比对 `project.id`，导致切换工程后前 4 条历史仍混入其他工程消息（`state.json` 实测 `prj_6ff8611b` 占 177 条、`prj_xinqiao` 仅 39 条）。
- **改动落点**：
  - `lib/providers.js:220-225`（`buildRoomPrompt`）与 `lib/providers.js:337-339`（`buildLeadPrompt`）：当 `project?.id` 非空时，在 `filter` 中优先过滤 `m.projectId === project.id`（若 `room?.includeGlobalHistory === true` 才额外放行 `!m.projectId`）。
  - `lib/index.js:347-360`（`recallForRoom`）：签名增加 `projectId = ''` 参数，透传给 `store.recallMessages({ ..., projectId })`；所有调用处（`index.js:401`、`index.js:878`）传入 `project?.id || ''`。
  - **重要边界**：`buildRoomPrompt` / `buildLeadPrompt` 在 `project === null`（即面板「全部项目」视图）下**保持不过滤**，与 UI `filterMsgsByProject`（`ui-client.js:1508-1513`）完全对齐。

#### 3.3.2 共享上下文底座（解决 `O(N) → O(1)` 重复计算）

- **现状问题**：`orchestrateRoom`（`index.js:377-414`）与 `prepareParallelMembers`（`index.js:505-548` → `prepareMember` `index.js:861-906`）在召集 `N` 个成员时，各自重跑 `history` 过滤、`truncateHeadTail`、`riskPreamble(project)` 和 `buildRoomPrompt`。
- **新增共享底座函数**（落点：`lib/providers.js:204` 之前新增 `export function prepareSharedRoomBase(...)`）：
  ```js
  // 伪契约（仅标注接口形状，具体实现在 Phase 2 落地）
  prepareSharedRoomBase({ project, phase, room, history, userText, currentUserMsgId, round, totalRounds, pinnedCard })
  -> {
    projectId,
    headerCommon,       // 仅含不可变项目/阶段/规则头（不含 role/capabilities/riskPreamble）
    riskHeader,         // riskPreamble(project)，仅对 canWrite 成员按需拼接
    histArr,            // 已完成 projectId + system + summaryId + currentUserMsgId 过滤的消息列表
    clippedCache,       // Map<`${msgId}:${limit}`, string> 缓存 truncateHeadTail(m.text, limit) 结果
    pinnedBlock,        // Pinned 知识卡文本（<= 3 KB，可为空）
    userBlock,          // 本轮 userText + 尾部静态收口约束
  }
  ```
- **按模式执行流程**：
  1. **并行（`index.js:505-548` `prepareParallelMembers`）与自动多轮每轮首部（`index.js:372-376` `orchestrateRoom`）**：
     - 进入 `for (const agentId of memberIds)` 前调用 **1 次** `prepareSharedRoomBase(...)`；
     - `for` 循环内各成员只做 **O(1)** 差异装配：
       - `self-history-skip`（仅跳过自己非最后一条，O(L) 索引，L ≤ 20）；
       - 查 `clippedCache`（未命中仅在 `isMentionedToMe(m)` 放宽到 `mentionMsgChars` 时补算 1 次并回填缓存）；
       - 按 `roleKey = isHost ? 'lead' : (agent.role || provider?.role || '')` 查 `recallByRole` Map（同 role 成员直接复用 `recalled` 数组及格式化片段）；
       - 按 `providerHasCap(provider, 'fsWrite')` 决定是否前置 `base.riskHeader`。
  2. **串行模式（`index.js:453-502` `startSerialSend`）**：
     - 进入 `startSerialSend` 时建 `base`；
     - 每跑完 1 个成员，从 `store.roomMessagesTail()` 只取最新多出的 `deltaMsgs`（通常 **1 条**）增量追加进 `base.histArr` 与 `base.clippedCache`，而不全量重算前 `histLimit - 1` 条。
- **量化估算**：
  - 每次 `truncateHeadTail`（平均消息长 1,383 字符）在 4 成员 × 4 条历史窗口下从 `4 × 4 = 16` 次裁剪降至 **`4` 次**（**-75%**）；
  - 当有 2 个成员同 `role`（如 `agt_qwen` 与 `agt_kimi` 均为 `researcher`，或 `agt_antigravity` 与 `agt_glm` 均为 `architect`）时，`recallForRoom` 查询次数从 `N` 降至 `uniqueRoles`（实测可省 1~2 次 300 条池扫描）。

#### 3.3.3 块索引结构、分层存储与双通道选择（MFlashKV 核心映射）

- **全局块索引键（强隔离）**：
  ```text
  blockKey = `${project_id}:${block_type}:${block_id}:${hash}:${heat}`
  ```
  - `project_id`：绑定工程 id（全局跨工程块仅允许 `'__global__'` 且只放元索引，禁止放正文）；
  - `block_type`：`'pinned_card' | 'room_msg' | 'code_slice' | 'eng_log_tail'`；
  - `block_id`：文件路径 / 消息 id / 知识卡名；
  - `hash`：内容或元指纹（`sha256[:12]` 或 `mtimeMs:size`）；
  - `heat`：`'hot' | 'warm' | 'cold'`。

- **四层数据源的分层映射与预算**：

| 块类型 (`block_type`) | 热度 (`heat`) | 数据源 | 加载通道与预算上限 | 消费前验证 / 失效条件 |
|---|---|---|---|---|
| `pinned_card` | `hot` | `.project-context.md` + `D:\work-0\知识库\` 静态生成卡 | **通道 A**（本地 `fs`）；单工程卡硬上限 **≤ 3 KB**（`.project-context.md` `store.js:1799` 占 ≤ 2 KB + KB 索引卡 ≤ 1 KB） | 进程内按 `path` 缓存 `{ mtimeMs, size, text }`；读取前先 `stat()`，mtime/size 变了才重读 |
| `room_msg` | `warm` | `state.json` `rooms[0].messages`（上限 300 条） | **通道 A**（内存 `store` `recallTfCache` `store.js:1337`）；recent 4 条 × 3000 字 + recalled 5 条 × 600 字 | `m.text` 变化则单条重算 `tf`；超过 300 条滑出池时清缓存（`store.js:1346-1349`） |
| `code_slice` | `warm/cold` | 工程源码与编辑器缓冲区 | **双通道自动选**：若 `project.path/.vscode-mcp.json` 存在且端口可达 → **通道 B**（`vscode-mcp`：`read_file {fromSelection/fromGrep/start-end}`, `maxBytes=65536`）；否则 → **通道 A**（本地 `fs` / `read_file`） | **消费前强制验证**：记录块头 `{ path, mtimeMs, size, dirty }`；若串行 `afterByDir` 发生变化或 `stat.mtimeMs:size` 与记录不一致 → 标 `stale` 拒用旧片段并重取 |
| `eng_log_tail` | `cold` | `project.logPath`（单文件 jsonl） | **通道 A** 按需末尾 `tail`（最多最后 20 行 / ≤ 2 KB），**严禁 `readdir(LOG_ROOT)` 全目录扫描** | 以 `stat.size` 作为增量游标 |

- **双通道边界（通道 A vs 通道 B）**：
  - **通道 A（本地 `fs` / `store`）**：适合只读、离线批扫、`buildRoomPrompt` 同步拼装 Pinned 卡、以及未开 VS Code 时的无头跑批。缺陷：看不到编辑器未保存缓冲区与语言服务诊断。
  - **通道 B（`vscode-mcp` 桥）**：适合需要**活动选区（`fromSelection`）**、**精确行区间/批量 grep 回读（`fromGrep`）**、**TS/Pylance 实时诊断**、**可撤销 `WorkspaceEdit` 写入** 的执行期工具调用。
  - **预取策略（严格同轮、禁止跨轮）**：仅允许在 `orchestrateRoom` / `prepareParallelMembers` 启动当轮时，异步预热当前 `project.path/.project-context.md` 与本轮成员涉及的 `roleKey` 召回；严禁基于上轮用户文本预先加载下一轮文件或预判下一轮路由。

#### 3.3.4 开关、降级与验收判据

- **开关**：`room.sharedContextBaseEnabled`（默认 `true`）、`room.pinnedKbCardEnabled`（默认 `false`，待 Phase 2 生成静态索引卡后开启）。
- **降级**：`prepareSharedRoomBase` 或 `pinnedCard` 读取失败时静默返回空卡并回落 `providers.js:204` 原有直接拼装；通道 B 连接超时或未启动时读操作自动回退通道 A（写操作在 Lease `enforce` 模式下不降级放行，直接报错停住）。
- **验收判据**：
  1. `sharedContextBaseEnabled: true` 与 `false` 对单成员产出的 prompt 内容语义等价（仅 `clippedCache` 命中优化，无信息丢失、无越权漏出 `riskPreamble`）；
  2. 4 成员并行测试 `prepareParallelMembers` 调用 `truncateHeadTail` 次数对比基线下降 ≥ **60%**；
  3. 跨工程历史混入 `buildRoomPrompt` / `buildLeadPrompt` 测试：向 `history` 混入 `prj_B` 消息，在 `project = prj_A` 时输出 prompt 中 `prj_B` 文本出现次数 **`=== 0`**。

---

### 3.4 L4 学习层

1. **职责**：形成「4 入口全量 Shadow 采集 → 真实失败/分歧锚点采样（RAR） → 双盘回归测试」闭环，不自动篡改现网规则。
2. **输入 / 输出**：
   - 输入：`route-shadow.jsonl`、`events.jsonl`（`loop_broken` / `audit.flags`）与人工标定真值样本 `expectedAgents`。
   - 输出：`test/router.test.mjs` 新增 `HARD_CASES` 增量回归集 + 离线评估报告（由 `scripts/eval-shadow.mjs` 生成）。
3. **改动落点（文件:行号）**：
   - `lib/store.js:1631-1646`（`appendRouteShadow`）：结构兼容扩展 `{ projectId, confidence, signals, calibrated, outcome }`（`outcome` 可选由执行后审计/人工标注异步回填或保留字段位）；
   - `test/router.test.mjs:1404` 之后：新增 `HARD_CASES` 数组与单测（保留 `FROZEN_84_ROUNDS` `test/router.test.mjs:27` 绝对不动）；
   - `scripts/eval-shadow.mjs`（新建，`[待定]`，依赖人工标定队列攒满 ≥ 100 条真实样本）：离线读取 `~/.dsh/multiagent/route-shadow.jsonl`，按 `rule × confidence` 分组计算 `primaryMatch`、`fsReadViolation`、`forbidWriteViolation` 与建议人工复核队列（优先抽取 `confidence === 'low'`、`actual === 'manual'` 与 `suggested` 分歧位，以及后续 `audit.flags` 非空轮次——对应 DSpark RAR）。
4. **开关与默认值**：离线脚本独立执行，零运行时开关依赖；`router.js` 中的 `calibrated` 在统计样本 `< 100` 条前锁死 `false`。
5. **降级路径**：Shadow 写入失败仍保持仅 `warn`（`index.js:115`）；`eval-shadow.mjs` 未运行或无人工真值时，自动路由闸维持关闭，现网 0 风险。
6. **验收判据**：
   - `FROZEN_84_ROUNDS` + `HARD_CASES` 双盘同跑 100% 通过，且 84 轮指标无任何退化；
   - `route-shadow.jsonl` 4 入口与 `events.jsonl` 对应派发事件 1:1 对账零丢失。

---

## 4. 兼容性矩阵（四层 × 六数据源 × 三机制）

| 维度 | ① 工程日志 (`工程日志/`) | ② 记忆四轨 (`memory.db`) | ③ Obsidian 知识库 (`知识库/`) | ④ `vscode-mcp` 桥 (`extension.js`) | ⑤ 会议机制 (`serial/parallel/orch/task`) | ⑥ 按工程分开（横切） |
|---|---|---|---|---|---|---|
| **L1 匹配层** (`recallTerms`/`routeTask`) | **共存（不直扫冷目录）**：L1 禁止 `readdir(LOG_ROOT)`，只认 `project.logPath` | **`[待定]`**：红线禁读 `memory.db`；未来只接外围归档摘要，不让 868 条全量进 `rankRecall` | **共存（降维复用）**：不把 27 篇全文塞进 `recallTfCache`；仅匹配 Pinned 卡与标签 | **共存无冲突**：桥侧 `grep {filesOnly/perFile}` 与 L1 本地消息召回各走各池 | **需改造对齐**：`serial` 仅对新入库 1 条更新 `tf`；`parallel` 按 `roleKey` 去重召回 | **需改造（核心）**：`recallMessages` 必须先按 `projectId` 过滤消息池，再现算 `idf`（否则跨工程词频污染） |
| **L2 决策层** (`confidence`/`Shadow`) | **共存**：Shadow 仅写 `~/.dsh/multiagent/route-shadow.jsonl`，不写 `工程日志/` | **互斥/禁碰**：红线文件写操作一律在 `router.js:191-195` 触发 `R2` (`redline=true`) 并标 `low` 交主持拦截 | **共存**：文档写作/架构审查类任务由 `R3`/`R6` 分流，附 `signals` | **需改造联动**：L2 判定的 `io_mode` 需通过 `handoff.writePolicy` 下发成桥的 Capability Lease | **需改造补盲**：补齐 `/api/room/orchestrate`（`index.js:783`）与 `multiagent_dispatch`（`index.js:1088`）Shadow | **需改造（核心）**：`recordRouteShadow` 与 `appendRouteShadow` 必须强制带 `projectId`（当前 0%） |
| **L3 上下文层** (`sharedBase`/分块/校验) | **按需冷读**：只读 `project.logPath` 尾 ≤ 2 KB；严禁把 `新桥` 4,077 行脏历史直接注 prompt | **暂砍直连**：仅在外部注入已声明规则；不直接读 `memory.db` 拼进 `buildRoomPrompt` | **剪枝共存**：仅注 ≤ 3 KB 静态 Pinned 目录卡；正文由 agent 用工具按需读 | **需改造对齐**：`extension.js:2084` `enqueueCall` 全局 `rootDir` 串行化，L3 读片须传精确 `root` 参数防踩根，消费前比对 `mtimeMs:size` | **需改造（核心）**：`prepareParallelMembers` 与 `orchestrateRoom` 改为 1 次 `prepareSharedRoomBase`；`serial` 保留 `afterByDir` 仅作 `code_slice` 失效信号 | **需改造（核心）**：`buildRoomPrompt`、`buildLeadPrompt` 过滤 `history`；块索引 key 强制以 `project_id` 为第一主键 |
| **L4 学习层** (`Shadow`→`RAR`→回归) | **共存（零写冲突）**：只读 `events.jsonl` 与 `route-shadow.jsonl`，不改写工程日志 | **禁碰**：不把用户记忆内容当路由训练集；防止隐私/人格漂移 | **共存（离线对照）**：可作为文档过期巡检来源，不参与在线样本采集 | **可联动审计**：`.vscode-mcp.log` 的失败拒绝记录可反哺 RAR 高熵拒绝样本集 | **共存无冲突**：`roomLock` 与 `mutate` 写链均不与 `route-shadow.jsonl` 抢锁（独立 `appendFile`） | **需改造对齐**：按 `projectId` 分桶统计 Shadow 误路由率，防某单一大工程（如 0017 占 177 条）主导规则权重 |
| **三机制协同与冲突点** | **Engram**：仅归一化 `recallTerms` + 精确路径加权，**砍素数哈希**<br>**JEV**：`confidence` + 阈值门，**无 logit 校准**<br>**MFlashKV + DSpark**：同轮共享底座 + 消费前校验 + RAR，**砍跨轮预热** | — | — | **冲突点**：`extension.js:130` 模块级 `rootDir` 依赖 `enqueueCall`（L2085）串行保护，并发多 `projectId` 请求会排队而非并发；需 Lease 绑定 `rootPath` 双重校验 | **冲突点**：`mutate()`（`store.js:880`）严格串行且每次 `structuredClone` 全库；L3 共享底座必须在进入 `mutate` 前纯内存完成，不得在 `mutate` 回调内读盘 | **不变量**：任何机制均不得突破「会议室管讨论/决策、桥管代码读写/回退」边界 |

### 顺序依赖与关键冲突排雷

1. **串行链（`startSerialSend`）vs 增量指纹与 L3 底座**：`serial-fingerprint-reuse`（`index.js:181, 456`）缓存磁盘目录树指纹 `afterByDir`，L3 `clippedCache` 缓存消息文本截断结果——两者维度正交，**唯一的单向耦合点**是：当下一位成员检测到某目录的 `afterByDir` 较上一位发生变化时，仅触发对应 `code_slice` 块的失效重读，绝不互相修改缓存结构。
2. **`store.mutate()` 事务边界**：`store.js:880-893` 要求所有写操作包进单次 `structuredClone` 事务；`appendRouteShadow`（`store.js:1631`）刻意走独立 `appendFile` 不进 `mutate()` 队列，因此 L2/L4 落盘 **不会阻塞或抢占** `state.json` 写锁。

---

## 5. 剪枝清单（8 项裁决全展开）

| # | 剪枝对象 | 砍什么 / 留什么 | 为什么（实测依据） | 怎么砍（具体步骤/文件:行号） | 砍完影响谁 / 退路 |
|---|---|---|---|---|---|
| **①** | 工程日志 4,342 垃圾文件 + `新桥` 4,077 行脏数据 | **全砍垃圾文件**（Phase 0 已移走 4,342 个）；**补砍** `新桥-prj_xinqiao.jsonl` 内测试污染行与 `state.json` 5 个测试工程 | 垃圾占目录 99.8%；`新桥` 日志实测 4,077 行 / 744 KB 中 ~4,000 行为单测注入（如 `change:1031`、`proposal.decide:434`），严重虚胖并干扰人工回溯 | Phase 0 已新增 `test/_log-isolation.mjs` 并改 `package.json:35`、`sync-variants.mjs:422`；补运行一次性清洗脚本（先备份+SHA256）剥离 `新桥` 测试记录与 `state.json` 5 个测试工程 | 仅影响历史测试噪点；生产真实日志保留完整，备份在 `_junk-backup-2026-12-10/` 与清洗备份包中可随时恢复 |
| **②** | `memory` `project` 轨 868 条直连迁移 | **暂砍运行时直连读写**；只保留外围分层契约占位 | `memory.db` 属显式红线文件，未获单独授权不可读取，内部表结构/字段 `[待定]`；硬写迁移逻辑属盲改高危 | 不在 `dsh-multiagent` 或 `vscode-mcp` 增加任何访问 `memory.db` 的代码；在 `router.js:194` 与 `extension.js` 红线列表继续硬拒 | 不影响 `dsh-multiagent` 四层上线；后续获授权后再单开 `memory.db` 专项治理 |
| **③** | `lib/ui-client.js`（2,372 行） | **本次重构砍到 0 行改动** | UI 只负责渲染与 15s 轮询（`L1240`），`filterMsgsByProject`（`L1508`）已就绪；三仓（含 `multiagent-codex`/`agy`）DOM 无自动测试，动它极易引入 UI 回归 | 本工程书 Phase 0~4 全程不动 `ui-client.js`；注记一处可选远期债：`store.js:1713` `summary()` 仅裁最近 30 条，若单工程历史被他工程挤出 30 条需后续在后端按工程切片（不改 UI 代码） | 三仓 UI 零回归风险；面板体验在后端隔离后立即可感知改善 |
| **④** | `lib/dsh-lead.js`（219 行） | **0 改动**，归入 L5 执行层 | 已在 `ensureSession`（`L64-96`）实现 `workspaceCwd` 变更即销毁重建 session 防串上下文，且自带 `lead-idle-timeout`（`L123-209`） | 仅从 L3 接收按 `projectId` 过滤并共享裁剪后的 `buildLeadPrompt` 结果 | 主持执行链路零改动风险；继续保留 Codex fallback（`index.js:231`） |
| **⑤** | `recallTfCache` / `recallTerms` / `rankRecall` vs Engram 哈希 | **保留并升级现有三件套**，**坚决砍掉**「另起滚动 XOR + 素数分段哈希表」 | `store.js:92-168` 实测 200 条消息 6 ms；我们无神经 `wkv/gate` 稀释哈希碰撞，素数分段在 JS 里徒增碰撞与维护债且不如精确 `Map` | 直接在 `store.js:92-115` 接入 `NFKC` + ≤25 组同义词微表 + 精确路径加权；在 `store.js:1338-1353` 加 `projectId` 前置过滤 | 复用 `recallTfCache` 零重写成本；`semanticRecall:false` 时退回 100% 原样 |
| **⑥** | `serial-fingerprint-reuse` vs L3 块增量 | **正交保留，砍双向强耦合** | `index.js:181,456` 管磁盘树（防假跑审计），L3 管内存文本/块缓存；强合并会破坏 `providers.js:918` 审计纯度 | 保持两套缓存独立；仅在串行循环检测到 `afterByDir` 变更时单向触发相关 `code_slice` 缓存失效 | 假跑审计与死循环检测 `0` 破坏 |
| **⑦** | Obsidian 重型异步块预取引擎 | **彻底砍掉后台扫描/预取队列** | 全库共 27 篇 / 60,273 B（58.9 KB），且停更在 `2026-12-05`；造异步块引擎比正文还重 | 改用静态构建或按 `mtime` 懒刷新的 ≤ 3 KB Pinned 工程摘要卡进 L3；正文由有 `fsRead` 工具的 agent 按需 `read_file` | 零后台 常驻 I/O 与轮询开销 |
| **⑧** | 跨轮 Shadow 预热 + `workdir` 残留 + 仓内冗余 `.bak-*` | **全部砍掉** | ① 跨轮意图不连续，预热下轮路由会串权限；② `antigravity.workdir='D:\\work-0'` 导致跨仓误读与审计漏报；③ `lib/`(12) + `scripts/`(1) + `test/`(2) + `backup/`(6) 共 21 个静态备份文件污染搜索/grep | `workdir` 已在 Phase 0 从 `store.js:227, 515` 删除；跨轮预热不立项；用归档脚本迁走或清理仓内 15 个散落 `.bak-*`（保留 `.backups/` 或压缩后统一收口，先 `git status`/备份确认） | 消除跨工程权限串线与代码检索噪音 |

---

## 6. 实施阶段（Phase 0 ~ Phase 4）

### Phase 0：止血隔离与垃圾清理（✅ 大部已完成，余 2 项清尾）

- **已完成项**：`test/_log-isolation.mjs:1-20`、`package.json:35`、`scripts/sync-variants.mjs:422-431`、`store.js:227, 514-518` 删除 `antigravity` 默认 `workdir`、清理 4,342 个垃圾日志至 `D:\work-0\工程日志\_junk-backup-2026-12-10/`、三仓（`dsh-multiagent` / `multiagent-codex` / `multiagent-agy`）`store.test.mjs` 41/41 通过。
- **待补清尾（Phase 0-B）**：
  1. 在 `store.js:56` 增加运行期护栏：若检测到 `process.env.NODE_TEST_CONTEXT` 存在且未设置 `DSH_MULTIAGENT_LOG_DIR`，拒绝写真实 `D:\work-0\工程日志\projects\` 并自动落回 `os.tmpdir()`（防止有人裸跑 `node --test` 绕过 `--import` 再次污染）。
  2. 清洗 `新桥-prj_xinqiao.jsonl`（4,077 行测试污染）与 `state.json` 中 5 个测试工程，清理仓内 15 个零散 `.bak-*`。
- **验收标准**：裸跑 `node --test test/store.test.mjs`（不带 `--import`）后，真实 `D:\work-0\工程日志\projects\` 文件数与 `新桥-prj_xinqiao.jsonl` SHA256 **零变化**；三仓 `41/41 + 6/6 + 2/2` 全绿。
- **回滚方式**：`store.js:56` 恢复备份；`新桥-prj_xinqiao.jsonl` 与 `state.json` 由各自 `.bak-*` 覆盖恢复并校验 SHA256。

### Phase 1：工程隔离 + L1 匹配 + L2 置信度 + Shadow 补盲 + 文档同步

- **改动范围**：
  - `lib/store.js:87-115, 1338-1353, 1631-1646`（L1 归一+同义词+`projectId` 召回过滤、`appendRouteShadow` 字段扩充）；
  - `lib/router.js:304-462`（L2 `confidence` / `signals` / `calibrated: false`）；
  - `lib/providers.js:220-236, 337-339`（L3 历史窗口 `projectId` 过滤）；
  - `lib/index.js:98-117, 347-360, 660-665, 783-810, 853-858, 1088-1100`（`recallForRoom` 透传 `projectId` + 补齐 2 处 Shadow 盲区 + 4 入口带 `projectId`）；
  - 文档同步：`README.md:299-309` 与 `知识库/协同面板/01-会议室-dsh-multiagent.md:30, 37`。
- **验收标准**：
  1. 三仓 `sync-variants.mjs` 同步后 49/49 单测全绿（含新增跨工程召回零串线测试、4 入口 Shadow 覆盖测试）；
  2. `FROZEN_84_ROUNDS` 各项指标零退化（`primaryMatch >= 46.4%`, `fsReadViolations === 0`, `forbidWriteViolations === 0`）；
  3. 实测触发一次 `/api/room/send` 与 `/api/room/orchestrate`，`route-shadow.jsonl` 新增行 100% 含 `projectId` 与 `confidence`。
- **回滚方式**：`node scripts/sync-variants.mjs` 结合改动前 git commit 回退或单文件 `.bak` 还原三仓，重跑 49 条单测确认。

### Phase 2：L3 共享底座 + Pinned 卡 + 消费前校验

- **改动范围**：
  - `lib/providers.js:204-362` 抽离并接入 `prepareSharedRoomBase`；
  - `lib/index.js:372-414`（`orchestrateRoom`）、`index.js:453-502`（`startSerialSend` 增量 1 条）、`index.js:505-548`（`prepareParallelMembers`）；
  - `lib/store.js:1798-1832` 扩展 `readPinnedContext(project)`（`.project-context.md` ≤ 2 KB + 静态 KB 卡 ≤ 1 KB，带 `mtimeMs:size` 缓存与消费前验证）；
  - 通道 A/B 消费前 `mtimeMs:size` 验证助手（复用 `providers.js` / `store.js`）。
- **验收标准**：
  1. 对比 `sharedContextBaseEnabled: true/false` 对同一历史生成的单成员 prompt，关键语义字段与 `canWrite` 权限边界 100% 一致；
  2. 4 成员并行单测验证 `truncateHeadTail` 调用次数下降 ≥ 60%（16→4 次）；
  3. 篡改文件 `mtimeMs`/`size` 后，消费前校验 100% 识别 `stale` 并拒用旧块。
- **回滚方式**：通过 `room.sharedContextBaseEnabled: false` 与 `room.pinnedKbCardEnabled: false` 运行时热回退，零代码回滚即可恢复旧路径；必要时 git 回退 Phase 2 commit 并三仓同步。

### Phase 3：`vscode-mcp` Capability Lease 硬权限闸

- **改动范围**：
  - `D:\work-0\dsh-multiagent\lib\store.js:1145-1243`（`dispatchTask` / `createHandoff` 签发短期 Lease）与 `lib/providers.js:819`（`runProvider` 子进程环境变量注入 `DSH_MCP_LEASE`）；
  - `D:\work-0\vscode-mcp\mcp-bridge.mjs:27-39, 367-374`（读取 `DSH_MCP_LEASE` 或 `_lease`，注入 `x-mcp-lease` 请求头）；
  - `D:\work-0\vscode-mcp\extension.js:129-145, 401-416, 2015-2081, 2128-2157`（Lease 密钥管理、`enforceCapabilityLease` 校验、红线三件套写拒止、`audit()` 记 `leaseId`/`leaseVerdict`）。
- **灰度顺序**：**Phase 3A** 先以 `leaseMode: 'audit'` 上线验证（仅在 `.vscode-mcp.log` 记录判决不拦截） → 验证全流程 100% 命中合法 Lease 后，切 **Phase 3B** `leaseMode: 'enforce'`。
- **验收标准**：
  1. `D:\work-0\vscode-mcp\test-mcp.mjs` 与 `test-slim.mjs` 全过 + 新增 Lease 单测：
     - `read_only` Lease 调 `apply_patch`（`dryRun !== true`）→ HTTP `403 lease_read_only`；
     - 任何 Lease 调 `apply_patch` 写 `agent.cordis.yml` / `views.json` / `memory.db` → HTTP `403 redline_denied`；
     - 越界路径（不在 `allowedPaths`）→ HTTP `403 path_not_permitted`；
     - 过期或篡改签名 → HTTP `403 invalid_lease`；
  2. `.vscode-mcp.log` 每条调用记录均含 `leaseId` 与 `leaseVerdict`。
- **回滚方式**：在 `.vscode-mcp.json` 同目录配置或重启前将 `leaseMode` 切回 `'audit'` 或 `'off'`（热切换或重装上一版 `.vsix`）；`dsh-multiagent` 侧环境变量注入天然向后兼容。

### Phase 4：L4 离线标定与 RAR 硬例库（阻塞待条件）

- **前置阻塞条件**：现网 `route-shadow.jsonl` 仅 27 条且无人工真值标签，必须等 4 入口稳定运行并累积 **≥ 100 条人工标定样本**（含错误成本权重比：`错派 fsWrite` vs `漏派 fsRead`）。
- **改动范围**：新建 `scripts/eval-shadow.mjs`；扩充 `test/router.test.mjs:1404` 后的 `HARD_CASES`；按 `eval-shadow.mjs` 输出的实测精确率评估是否给 `router.js` 部分高确定性规则打开 `calibrated: true`。
- **验收标准**：双盘回归（84 轮基线 + RAR 硬例集）100% 通过，`fsReadViolations === 0`。
- **回滚方式**：锁定 `room.autoRouteEnabled: false` 且 `calibrated: false`。

---

## 7. 存量债处理

### 7.1 工程日志与生产 `state.json` 存量债

- **已清理项**：Phase 0 已将 `4,342` 个垃圾日志迁移至 `D:\work-0\工程日志\_junk-backup-2026-12-10/`，`projects/` 已清回 8 个工程文件。
- **待清理项 1 — `新桥-prj_xinqiao.jsonl`（4,077 行 / 744,172 B）**：
  - 实测污染特征：含 `phase.upsert`（439 条）、`agent_upgrade`（432 条）、`proposal.decide`（434 条）、`room.summary`（434 条）、`handoff.create`（412 条）、`handoff.update`（824 条）、`change`（1,031 条，含测试 `"提案1"`/`"提案2"`），远超真实讨论（`room.user:11`, `room.agent:24`, `engineering.change:2`, `_migration` 等约 70 行）。
  - 处置方案（需独立清理脚本，**先备份+SHA256**）：保留带 `_migration`、`engineering.change`、`log.migration.complete`、`room.lead.join`、`bugfix`、`project.log.header` 及非单测特征（如非空且非纯数字/测试占位标题 `"阶段1"/"提案1"/"G"` 等）的真实行，将被单测批量注入的 ~4,000 行归档到 `D:\work-0\工程日志\_junk-backup-2026-12-10\新桥-test-polluted-backup.jsonl`。
- **待清理项 2 — `state.json` 内 5 个测试残余工程**（`prj_dc7a82ed:测试工程-可删`、`prj_ed252143:guard-test-1796456794840`、`prj_15caa374:e2e-1796475876938`、`prj_cbb1587b:conc-1796475895472`、`prj_8c0460e1:shadow-1796514301732`）：
  - 处置：备份 `~/.dsh/multiagent/state.json` 后调用 `/api/project` 归档或离线脚本从 `projects[]` 与 `messages[]` 归档剥离这 5 个测试工程；`state.json` 中老 `state.json.bak-*` 使用现成 `scripts/clean-backups.mjs`（先 `--dry-run` 再执行）打包压缩。
- **待拍板项 — `lab-2026`（`log.jsonl` 有 63 条，`projects/` 无文件）与 `dsh-multiagent-4n`**：`[待定]` 待用户确认 `lab-2026` 归档为独立文件还是留在只读 `log.jsonl`；确认 `dsh-multiagent-4n` 试验分支废弃或同步 Phase 0 隔离补丁。

### 7.2 `memory.db` 868 条 `project` 轨的授权边界

- **红线硬约束**：当前未获读写 `memory.db` 的授权，**严禁打开或探查** `memory.db` 文件。
- **架构预留边界**：在未获授权前，仅在外围约定「`project` 轨不得全量注入系统提示，未来需按 `cwd/projectId` 分热温冷三层、单轮注入预算 ≤ 2 KB」的接口契约。
- **阻塞与 `[待定]`**：`memory.db` 表结构（SQLite schema）、字段名、868 条按项目的分布统计、以及是否允许写迁移脚本均标 **`[待定]`**（缺：用户明确授权指令 + 只读 schema 检查结果）。

### 7.3 文档过期存量债（实测核对清单）

| 文档与位置 | 过期原文 | 实测真相（2026-12-11） | 修复动作 |
|---|---|---|---|
| `知识库/协同面板/01-会议室-dsh-multiagent.md:30` | `test/store.test.mjs \| 8 条测试` | 实际为 **41 条**（全仓 49 条） | Phase 1 同步更新为 41 条（含 `router` 6 / `sync-variants` 2） |
| `知识库/协同面板/01-会议室-dsh-multiagent.md:37` | `已剪掉：Gemini / Antigravity / Muse —— provider 还在，但不进房间` | `antigravity`（`agy`）是主仓核心成员；`gemini_web`/`gemini_agent` 已在 `store.js:299-345` 启用 | 更新成员与通道实况 |
| `dsh-multiagent/README.md:299` | `假跑审计范围：只覆盖 project.path 对应目录` | `providers.js:918, 1008` 已实现 `collectWorkDirs` 多基准目录审计 | 更新为多目录审计说明 |
| `dsh-multiagent/README.md:308` | `node scripts/precheck.mjs`（19/19） | `scripts/` 下已无 `precheck.mjs`，现为 `package.json:34-35` 与 `sync-variants.mjs:381` | 改为真实校验命令 |
| `知识库/` 与 `工程日志/CURRENT.md` | `知识库` 停更 `2026-12-05`（缺 `新桥` 目录）；`CURRENT.md` 停在 `2026-11-24` | `新桥` 已有 `prj_xinqiao` 39 条消息与交接记录 | 建议单独批注补录（不抢当前阶段活） |

### 7.4 `writePolicy` Capability Lease 协议设计（解决「桥不认识调用方」）

#### 1. Lease 数据结构（JSON + HMAC-SHA256）

```json
{
  "leaseId": "lse_8f3a1c2d",
  "handoffId": "hof_xxxx",
  "taskId": "tsk_xxxx",
  "projectId": "prj_xxxx",
  "rootPath": "D:\\work-0\\dsh-multiagent",
  "agentId": "agt_codex",
  "role": "builder",
  "mode": "read_only | propose | write",
  "allowedPaths": ["lib/router.js", "test/router.test.mjs"],
  "deniedPaths": ["agent.cordis.yml", "views.json", "memory.db"],
  "issuedAt": 1796920000000,
  "expiresAt": 1796921800000,
  "nonce": "a1b2c3d4e5f6",
  "sig": "hmac_sha256_hex"
}
```

#### 2. 签名密钥与信任链（不外泄 `x-token`）

- 在 VS Code 扩展启动（`extension.js:2223` `activate`）生成 `token` 的同时，额外生成进程会签密钥 `leaseSecret = crypto.randomBytes(32).toString('hex')` 写入工作区受保护临时文件 `.vscode-mcp-lease.key`（权限仅当前 OS 用户可读，并加入 `ensureGitignore` `extension.js:2162` 忽略清单）。
- `dsh-multiagent` 本机服务端在派发子进程或创建 `handoff` 时读取目标 `project.path/.vscode-mcp-lease.key` 签发 `sig`；**`x-token` 只管端口认证，`x-mcp-lease` 只管能力租约**，两把钥匙解耦，防止旧客户端借 `x-token` 越权。
- 注：若用户配置由外置客户端（如独立 `agy` 进程）直接连桥，如何把每轮动态 `DSH_MCP_LEASE` 安全透传给常驻 MCP 进程（如 `agy mcp add` 复用的 stdio 长连接不会每次重启重读 env）需额外走 `_lease` 工具参数或短期租约文件机制——该细节在 **Phase 3 详设验证点 `[待定]`**（缺 `agy` 与 `codex` 对 MCP 长连接动态参数注入的实测验证）。

#### 3. 三端握手与校验矩阵

1. **签发（`dsh-multiagent`）**：
   - 落点：`store.js:1145`（`dispatchTask`）、`store.js:1211`（`createHandoff`）、`index.js:393`（`orchestrateRoom` 默认发 `mode: 'read_only'`）；
   - 高风险目录规则：凡命中红线文件名或 `store.js` 配置的高风险目录，强制追加进 `deniedPaths` 且除非人工批准升级 `handoff`，否则降为 `read_only`；
   - 通过 `providers.js:819`（`buildChildEnv`）写入 `DSH_MCP_LEASE`（Base64URL 编码的 JSON）。
2. **透传（`vscode-mcp/mcp-bridge.mjs`）**：
   - 落点：`mcp-bridge.mjs:27-39`（`callTool`）与 `L42-120`（`normalizeArgs`）；
   - 从 `args._lease || process.env.DSH_MCP_LEASE` 取出租约字符串，放入 HTTP Header `'x-mcp-lease'` 送往 `extension.js`，并从 `args` 中 `delete a._lease` 防止污染业务工具校验。
3. **强制校验（`vscode-mcp/extension.js`）**：
   - 落点：`extension.js:2015-2057`（`handleCall`，在 `pickRootDir` L253 之后、`fn(args)` L2055 之前）；
   - 校验逻辑：
     - **红线绝对拦截（无论任何模式与租约）**：若 `toolName === 'apply_patch'` 且目标相对路径 `basename` 命中 `['agent.cordis.yml', 'views.json', 'memory.db']` → 在 `enforce` 模式下直接抛 `ToolError('redline_denied', 403)`；
     - **写操作判定**：`IS_WRITE_CALL = (toolName === 'apply_patch' && args.dryRun !== true) || (toolName === 'run_task' && !isReadOnlyTask(args.name))`（`dryRun: true`、`read_file`、`grep`、`diagnostics`、`open_diff`、`roots`、`stats`、`ping` 均视为只读）；
     - **Lease 核验**：当 `leaseMode !== 'off'` 时校验 `x-mcp-lease` 签名（`timingSafeEqual`）、`Date.now() <= expiresAt`、`normPathForMatch(rootDir) === normPathForMatch(lease.rootPath)`：
       - 若为写操作且缺失 Lease → `403 lease_required`；
       - 若 `lease.mode !== 'write'`（如 `read_only` / `propose`）→ `403 lease_read_only`；
       - 若目标路径命中 `deniedPaths` → `403 path_denied`；
       - 若 `allowedPaths.length > 0` 且目标路径不匹配白名单前缀/精确路径 → `403 path_not_permitted`。
     - **审计联结**：`extension.js:401-416` `audit()` 追加 `{ leaseId, agentId, handoffId, leaseVerdict }` 到 `.vscode-mcp.log`。

---

## 8. 风险清单

| # | 风险项 | 触发条件 | 缓解措施 | 回滚方式与验证 |
|---|---|---|---|---|
| **1** | **`projectId` 过滤误伤无归属旧历史** | `state.json` 中 52 条早年无 `projectId` 的消息（占 17.9%）在切入某单工程后默认不可被 L1/L3 召回 | 保留 `room.includeGlobalHistory`（默认 `false`）与切换顶栏回「全部项目」即可见全部；重要旧结论可补标 `projectId` 或收进 `.project-context.md` | POST `/api/room` 设 `projectScopedRecall: false` 即刻回退混查 |
| **2** | **L3 共享底座跨成员权限/角色串线** | 并行/自动多轮共享 `prepareSharedRoomBase` 时误把 A 成员的 `canWrite` 或 `self-history-skip` 写进共享对象传给 B | 底座只放只读不可变切片并冻结（`Object.freeze` 顶层字段），`riskHeader` 与 `self-history-skip` 必须在循环内每成员现拼 | 将 `room.sharedContextBaseEnabled` 设为 `false` 立即退回 `buildRoomPrompt` 原路 |
| **3** | **Lease 切 `enforce` 后阻塞手工/常驻 MCP 调用** | 常驻启动的 `agy`/`codex` MCP stdio 进程未随每轮任务更新 `DSH_MCP_LEASE` env，或人工调试未带租约调 `apply_patch` | Phase 3A 先跑 `leaseMode: 'audit'` 观察真实调用方覆盖情况；支持 `_lease` 参数动态传递及仅针对未声明免检的外部调试提供显式开关 | 切 `leaseMode` 回 `'audit'` 或 `'off'` 并重启扩展；查 `.vscode-mcp.log` 核对 `leaseVerdict` |
| **4** | **裸跑 `node --test` 绕过隔离污染生产日志** | 开发者或外部脚本直接执行 `node --test test/store.test.mjs` 而漏带 `--import ./test/_log-isolation.mjs` | 在 Phase 0-B 于 `store.js:56` 增加 `process.env.NODE_TEST_CONTEXT` 检测护栏，未指定 `DSH_MULTIAGENT_LOG_DIR` 时自动重定向至 `os.tmpdir()` | 回归检查 `D:\work-0\工程日志\projects\` 文件数 `=== 8` 与 `新桥` SHA256 不变 |
| **5** | **`sync-variants.mjs` 跨仓同步损坏变体或 EOL** | 修改 `store.js`/`index.js`/`providers.js` 后手动复制覆盖变体，破坏 CRLF 或覆写变体专有 `hostAgentId`/`autoMemberIds` | 严禁手动拷贝；一切跨仓改动统一通过 `node scripts/sync-variants.mjs`（先 `--dry-run`，自动三方合并+保护校验+三仓 41/41 验证） | `sync-variants.mjs:591-605` 内置原子字节快照全量回滚 |
| **6** | **L4 假标定引发错误自动路由** | 在人工真值样本不足或未标错误成本前，把 `autoRouteEnabled` 改为 `true` 并按历史 `actual` 直接校准阈值 | 强制规定 `calibrated` 在人工标定 `< 100` 条前锁死 `false`；`autoRouteEnabled` 维持 `false`，且仅 `high` 置信才允许自动采用 | `POST /api/room` 置 `autoRouteEnabled: false`，立即回到 `autoMemberIds` 保守派发 |
| **7** | **误改 `新桥` 工程或红线文件** | 当前会议室绑定项目为 `新桥`，执行工单时未切换工作区路径 | 所有工单显式限定目录为 `D:\work-0\dsh-multiagent` 与 `D:\work-0\vscode-mcp`；执行前后核对 `git status` 与红线三件套哈希 | `git checkout` / `.bak` 还原 + 核对三件套 hash |
