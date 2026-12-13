# dsh-multiagent 架构与机制总览（评审用）

> 2026-12-13 状态。Phase 0/1/2 已完成并推送三仓，Phase 3 收窄待做，Phase 4 阻塞。

## 一、四层架构

```
用户输入
  ↓
【L1 匹配层 · Engram】  对得上吗？
  归一化（NFKC + 同义词 + 精确路径优先）→ 精确 key
  落点：store.js recallTerms / router.js routeTask 的关键词匹配
  ↓
【L2 决策层 · JEV】     判得准吗？
  封闭选项 → 概率 + confidence(high/medium/low) + signals + calibrated:false
  落点：router.js:486 分档（isR0||pathFallback→low / firstLineStrong→high / 否则 medium）
  判定逻辑一行没改，只加字段
  ↓
【L3 上下文层 · MFlashKV】  带什么？
  分区：project_id
  分层：热（当前文件/被点名）/ 温（recall 近 N 条）/ 冷（按需）
  共享底座：prepareSharedRoomBase（N 成员算一次，各自复用 clippedCache）
  通道：A 直接 fs / B vscode 桥（消费前 mtimeMs:size 校验）
  落点：providers.js:251 prepareSharedRoomBase / store.js:1985 consumeVerifiedBlockSync
  ↓
【L4 学习层 · DSpark】   学得会吗？
  源：单点攻坚 finishRun 失败 / 并行分歧 / 串行失败重放
  输出：反哺 L1 关键词表 + L2 阈值
  状态：**阻塞**（需 ≥100 条人工标定，现网 Shadow 才 28 条）
```

## 二、横切维度：project_id

```
块索引的 key 必须是 (project_id, type, id, hash, heat)，不是 (type, id, hash, heat)
否则跨工程串线 —— 这正是之前 antigravity.workdir=D:\work-0 那条 bug 的同型问题

数据源共享同一个 project_id 空间：
  工程日志 projects/<name>-<id>.jsonl
  memory 的 project 轨
  Obsidian 的目录名
  会议消息的 projectId（现网 82% 覆盖）
```

## 三、三机制（执行层）

```
串行链    serial-fingerprint-reuse（上一成员 afterByDir 当下一成员 before）
          serial-tail-prune（只取尾部增量）
          serial-stop / serial-timeout / serial-lock-handoff

并行串流  MARK:parallel-stage-split 四阶段
          prepareMembers → launchParallel → settleParallel(Promise.allSettled) → finishParallel
          全程持 roomLock('parallel')

单点攻坚  room-ops.js:132 createTaskExecutor
          maxConcurrent=2 / 独立 queue / 不占 roomLock
          executeOne: agent存在校验 → adminStatus校验 → 状态冲突校验 → startRun → 执行 → finishRun
```

## 四、已完成（Phase 0/1/2）

```
Phase 0  止血
  工程日志 4350 → 8 个文件（-99.82%）
  测试隔离双保险：test/_log-isolation.mjs --import 预加载 + store.js:56 运行期护栏
  antigravity.workdir 三处硬编码清除（227 默认值 / 515 迁移 / 保留 333 的 gemini_agent）

Phase 1  工程隔离 + L1 + L2 + Shadow
  召回严格按 projectId 过滤（86.6% 噪音 → 0%）
  L2 加 confidence/signals/calibrated，判定逻辑不动
  Shadow 4 入口全覆盖（index.js:745/892/949/1216）

Phase 2  L3 共享底座
  3 成员 × 4 条历史：truncateHeadTail 12 次 → 4 次（降 67%）
  通道 A/B 消费前 mtimeMs:size 校验
  Pinned 卡（.project-context.md ≤2KB + KB 目录索引 ≤1KB）
```

**84 轮基线零退化**：`primaryMatch=39/84 (46.4%)` / `fsReadViolations=0` / `forbidWriteViolations=0` / `fallback=2/84`

## 五、Phase 3 现状与争议

```
原设想：给桥加 Capability Lease 硬闸（HMAC 签名 + x-mcp-lease + 403 拦截）

但实测发现两个前提都不成立：
  ① 桥根本没人用 —— .vscode-mcp.log 最后一条 2026-12-02，之后 11 天零调用
  ② 桥靠不住红线 —— 红线三件套在 qq-bridge（工作区外），extension.js 的 resolveInside 本就拒工作区外路径

真正的穿孔点是 providers.js 给 CLI 传的 --dangerously-* 参数。
**已修**：codex 改用 --approve-for-me（sandbox=workspace-write，写不到工作区外）
**待议**：agy 的 --dangerously-skip-permissions 要不要也收窄
```

## 六、请你们评审的问题

1. **这套四层架构有没有过度设计？** 哪些层可以合并或砍掉？
2. **三机制里有没有重复劳动？** 串行链的 fingerprint-reuse 和 L3 的块增量是不是一回事？
3. **L4 值不值得做？** 现网 Shadow 28 条，要 ≥100 条才有意义。如果永远攒不够，是不是该砍？
4. **P3 还该做什么？** 桥没人用的情况下，Lease 闸还有意义吗？
5. **哪些代码是死代码？** 请直接在仓库里找，不要猜。
6. **你最想剪掉的三样东西是什么？理由？**

## 七、约束

```
红线三件套不可碰：agent.cordis.yml / views.json / memory.db schema
改动必须可回滚
84 轮基线不能退化
```
