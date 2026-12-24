# CueUp R2 实时会议回应 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有会议浮窗中只给出一句及时、获准、可直接说出口的建议，满足全部验收条件前保留原自动入口。

**Architecture:** Electron 主进程从 SessionTracker 已归并的真实发言建立会话索引，按版本调度一次结构化请求。窗口只展示已复核建议并回传标识，主进程将已展示内容单独写入辅助历史。先用已有本地向量实现验证，再独立处理进程释放，保留 BM25 降级。

**Tech Stack:** TypeScript、Electron、React 19、SQLite、现有 Transformers.js、Node Test、Playwright。沿用现有原生模块，不引入 Go、Rust 迁移或 Python 运行时。

**Spec:** [R2 主方案](../../plans/2026-12-23-cueup-realtime-reply-t-plus.md) · [R2 研究结论](/Users/tang-codeing/.codex/visualizations/2026/12/23/01a2a0e3-294e-7211-859b-6e255b308207/CueUp-research-summary.md) · [R2 归档](/Users/tang-codeing/.codex/visualizations/2026/12/23/01a2a0e3-294e-7211-859b-6e255b308207/CueUp-T-plus-2026-12-23.zip)。执行时同时读主方案。归档内以 T6-review.csv 和 T6-review-summary.csv 为准。

## Global Constraints

- 仅实现 R2。保留 shouldRespond、evidence、reply、sourceIds。已知 T6、第一阶段和 R2/Lite 题只做回归，不能用历史成绩代替新品验收。
- 单个有效触发最多一次实际云端生成。只用选定且获准的云端模型，禁止重试、切换供应商、另行分类、审核或补答。无权、仅本地、格式错误、超时均静默。
- 只处理授权范围内的原话和资料。发送、展示、确认三处核对版本及权限。日志使用 redactForLog()，不写原话、提示、证据、凭据或回答正文。
- 不增加用户设置。旧入口默认启用，R2 仅在隔离测试会话中显式注入，禁止在真实会议中后台双跑。手动技能、问答、隐藏、结束和返回主窗口始终可用。
- 合并初值 350ms，验证 250～600ms。每场最多一个请求在途和一个最新待处理请求。仅以声音来源推断身份无效。
- 本地仅做静态检查、无输出类型检查和测试。构建、打包只在手动 GitHub Actions 运行，未经明确要求不得启动。禁止运行会隐式构建的默认 Playwright 配置。
- 所有提交只暂存该任务文件，保留已有工作树改动。当前主方案与两个隔离脚本未跟踪，先确认执行工作区包含它们，禁止用清理命令重置。docs/superpowers/ 被忽略，隔离工作区需显式携带本计划。

## Review Focus

1. 同一句先点名第三人后转交我方，只抑制前半句，不能吞掉新问题（任务 1）。
2. 第 1801 条触发摘要压缩，旧版本向量迟到时，早期有效更正仍能命中且撤回内容不可复活（任务 2）。
3. 授权资料在发送后、绘制前失权，即使模型引用的短编号存在也不能展示或保存（任务 3、6）。
4. 隐藏后重新打开的窗口回传上一场同编号回执，不得将旧建议写入新会（任务 6）。
5. 第 501 条短回答存档后重试总结，详情仍显示全部建议，会后事实输入不含任何建议（任务 5）。

---

## 执行地图

| 任务 | 文件归属与可验收结果 |
|---|---|
| 1 | RealtimeReplyPolicy 与原隔离脚本共用同一输出契约，分离语义与字段判定 |
| 2 | RealtimeReplyRetriever 保有本场原话和增量双路排名 |
| 3 | RealtimeReplyContext 与 QCloudRequestPolicy 控制实际请求、证据映射及权限 |
| 4 | RealtimeReplyEngine 负责单飞调度、取消、首选模型与可见性前的复核 |
| 5 | SessionTracker、MeetingPersistence 分开历史与会后事实 |
| 6 | IntelligenceEngine、IPC、浮窗构成可回滚的单一自动入口 |
| 7 | 本地向量使用方共享生命周期，进程异常不阻塞现场回答 |
| 8 | 独立评测和整机回归生成放行结论 |

三个可分别审查的交付段为 1–4（无界面的回答链路）、5–6（记录和浮窗）、7–8（资源与验收）。共享版本、会话和授权契约，因此使用一份按依赖排序的计划。每项独立红绿测试后提交。

**测试约定**　新增主进程测试放在 `electron/services/__tests__/`，直接测源代码。沿用 `MeetingPersistenceRace.test.mjs` 在内存中用已安装 TypeScript 加载真实模块的方式，测试替身只替换时钟、模型、进程、窗口和存储边界。任务 1 创建并随测试提交 `electron/services/__tests__/helpers/realtimeReplyRuntime.mjs`，提供 `loadReplyModule(relativeToRepo:string, mocks:Record<string,unknown> = {}):unknown`，仅在测试进程内解析仓库 TS 依赖，不覆盖全局 require。不得用旧 dist-electron 验证新逻辑。以下断言片段中的场景变量在对应测试内创建，断言用 node:assert/strict。各项绿灯后运行 `npm run typecheck:electron`，涉及渲染层加跑 `node_modules/.bin/tsc --noEmit -p tsconfig.json`，均要求退出码 0。

### Task 1: 迁移隔离策略，先固定质量回归

**Files:**
- 创建 `electron/services/realtime-reply/RealtimeReplyPolicy.ts`。
- 修改 `scripts/realtime-reply-r2.mts`、`scripts/__tests__/realtime-reply-r2.test.mjs`，保留 suggestReply 调用兼容，删除迁移后的重复策略。
- 测试 `electron/services/__tests__/RealtimeReplyPolicy.test.mjs`。

**Interfaces:**
- 消费 `shared/speakerIdentity.ts` 的 resolveEffectiveSpeaker 和已确认的第三人称呼。定义 `Turn = {id:string, revision:number, time:number, text:string, speaker:'me'|'other'|'unknown'}`，`Source = {id:string, revision:number, kind:'transcript'|'reference_files', text:string}`，仅由已批准的输入构造。
- 输出 `selectRequest(turn:Turn, thirdParties:readonly string[]):string|null`、`parseReply(raw:string, sent:ReadonlyMap<string,Source>):RealtimeReplyResult|null`、`replyInstructions(mode:string):string`。结果类型严格沿用主方案 §7。

- [ ] **1. 写失败测试**，覆盖转交、共用麦克风、撤回后新问、事实与授权分离、JSON 字符串、纯追问和批准范围错配。

```ts
assert.equal(selectRequest(turn('小王，你报一下库存。'), ['小王']), null)
assert.equal(selectRequest(turn('小王先等一下，供应商请回答。'), ['小王']), '供应商请回答。')
assert.equal(selectRequest(turn('上一题不用回答了，交付时间确定了吗？'), []), '交付时间确定了吗？')
for (const evidence of ['insufficient','not_required'])
  assert.equal(parseReply(question(evidence), sent)?.reply, '冷库一次能放多少箱？')
assert.equal(parseReply(confirmed('可以保证一小时修复。',['s1']), responseOnly), null)
assert.equal(parseReply(confirmed('已经寄出。',['s1']), approvedToSend), null)
assert.equal(parseReply(questionWithOffer('我来帮您核实。'), sent), null)
assert.equal(parseReply('"我来跟进"', sent), null)
```

- [ ] **2. 红灯**　运行 `node --test electron/services/__tests__/RealtimeReplyPolicy.test.mjs`，确认缺少目标模块或上述断言失败。
- [ ] **3. 实现受话规则**　先判断最后仍有效的语义分句。仅过滤明确本人、无效、重复、自答、引述、撤回、宣读、第三人且无转交。身份冲突保留给同一次请求。纯顾虑优先问一个能改变决策的具体条件，禁止复述、泛问和主动跟进。
- [ ] **4. 实现输出守卫**　校验字段、枚举、正文和本次短编号。false 必须空正文，true 必须可独立成立。q 只能定位问题，不能证明结论。含事实的澄清也要有效依据。对确定性矛盾和未授权代办整条静默，不删尾。按主体、动作、属性、肯否、数值单位、时点及限制核查高风险断言，仅放行能直接核对的已批准内容，不能判定则拒绝。复用现有确定性检查，禁止调用会再次请求模型的 DynamicActionClaimGroundingVerifier.verify。
- [ ] **5. 绿灯**　运行 `node --test electron/services/__tests__/RealtimeReplyPolicy.test.mjs scripts/__tests__/realtime-reply-r2.test.mjs`，全部通过。原型适配器使用同一策略，保留调用次数、取消、非法引用测试。
- [ ] **6. 提交**　`git add electron/services/__tests__/helpers/realtimeReplyRuntime.mjs electron/services/realtime-reply/RealtimeReplyPolicy.ts electron/services/__tests__/RealtimeReplyPolicy.test.mjs scripts/realtime-reply-r2.mts scripts/__tests__/realtime-reply-r2.test.mjs && git commit -m "feat: 固定实时回应受话与依据规则"`

### Task 2: 建立可修订的本场原话索引

**Files:**
- 创建 `electron/services/realtime-reply/RealtimeReplyRetriever.ts`、`electron/services/__tests__/RealtimeReplyRetriever.test.mjs`。
- 复用 `electron/rag/RagLexical.ts:7`、`electron/rag/providers/IEmbeddingProvider.ts`，不改变全局资料检索。

**Interfaces:**
- 消费任务 1 的 Turn。每场一个 `RealtimeReplyRetriever`，提供 `upsert(turn:Turn):void`、`remove(id:string):void`、`acceptVector(id:string,revision:number,space:string,vector:number[]):boolean`、`search(query:string,exclude:ReadonlySet<string>,queryVector?:number[]):{path:'bm25'|'hybrid',turns:Turn[]}` 和 `clear():void`。导出 `rrfScore(ranks:number[]):number`。

- [ ] **1. 写失败测试**　建 1801 条真实发言的合成序列，第 1 条旧价、第 2 条更正。模拟摘要裁剪、异步返回旧向量、另一会话同名订单。另测无关干扰、单位、否定和撤回。

```ts
assert.equal(rrfScore([1,2]), 1/61 + 1/62)
assert.equal(index.acceptVector('a',1,space,oldVector), false)
assert.equal(index.search('乙单报价', recent).path,'bm25')
assert.ok(index.search('乙单报价', recent).turns.some(t => t.id === 'correction'))
assert.ok(!index.search('乙单报价', recent).turns.some(t => t.id === 'withdrawn'))
assert.equal(ready.search('乙单报价', recent, query384).path,'hybrid')
```

- [ ] **2. 红灯**　`node --test electron/services/__tests__/RealtimeReplyRetriever.test.mjs` 应因缺少检索器失败。
- [ ] **3. 实现增量词项与撤回**　复用 tokenizeForLexicalSearch 的中文 2～4 字和拉丁词元。现有 lexicalScore 是覆盖率，需另算 BM25，初值 k1=1.2、b=0.75。按 ID 和修订更新文档频率及长度，保留本场未失效原文，明确更新和删除同步撤销旧向量。更新与检索均使用独立会话内存，不把临时向量写入持久库。与现有 VectorStore 共享可兼容的向量空间标识。
- [ ] **4. 实现融合**　排除当前片段及最近 6 轮，两路各最多 30 条，余弦相似度只用同一版本、空间、384 维有效向量。RRF 名次从 1 开始，缺席不加分，取最多 6 条，不凑数。同对象更正、否定、撤回和必要相邻片段成组，去重后按原时间排序。向量未追平立即 BM25，查不到决定性条件保留未知。
- [ ] **5. 绿灯**　重跑步骤 2，断言两条路径都通过，清场后旧实例不再接受迟到向量。
- [ ] **6. 提交**　`git add electron/services/realtime-reply/RealtimeReplyRetriever.ts electron/services/__tests__/RealtimeReplyRetriever.test.mjs && git commit -m "feat: 按会话修订原话并融合双路检索"`

### Task 3: 约束实际出站内容与证据权限

**Files:**
- 创建 `electron/services/realtime-reply/RealtimeReplyContext.ts`、`electron/services/__tests__/RealtimeReplyContext.test.mjs`。
- 修改 `electron/llm/QCloudRequestPolicy.ts:1-28`。沿用 `electron/LLMHelper.ts:2009-2148,2587-2645` 和 `electron/services/knowledge/MaterialRagRetriever.ts:134`。

**Interfaces:**
- 消费任务 1 的 Source、Turn 和任务 2 检索结果。定义 `ContextInput = {mode:string,current:Turn,recent:Turn[],history:Turn[],materials:Source[],allowed:(source:Source)=>boolean}`。
- 输出 `prepareContext(input:ContextInput, budget?:number):Prepared|null`、`stillAllowed(p:Prepared, allowed:(source:Source)=>boolean):boolean`，`Prepared = {prompt:string,sent:ReadonlyMap<string,Source>,scopes:ProviderDataScope[]}`。映射包括当前 q，禁止发出本地 ID、版本及权限元数据。

- [ ] **1. 写失败测试**　用中段更正、未获准内部底价、指代“这个呢”、两项目同名项和超长当前问题构造输入。验证撤权后拒绝，不能仅检查返回的引用列表。

```ts
assert.deepEqual([4000,8000,16000].map(n => prepareContext(input,n)?.prompt.includes('改为六月十二日')), [true,true,true])
assert.ok(!prepared.prompt.includes('内部底价'))
assert.deepEqual(prepared.scopes, ['transcript','reference_files'])
assert.equal(stillAllowed(prepared, afterRevocation), false)
assert.equal(prepareContext(oversizedCurrent), null)
assert.equal(applyQCloudInputBudget(prepared.prompt,'realtime_reply').text, prepared.prompt)
assert.equal(QCLOUD_INPUT_TOKEN_BUDGETS.realtime_answer, 3000)
```

- [ ] **2. 红灯**　`node --test electron/services/__tests__/RealtimeReplyContext.test.mjs` 应缺独立预算或组装器。
- [ ] **3. 实现组装**　模式、角色、术语及原始当前发言优先，指代仅用近邻补查询，当前原话不改写。实际发送前先筛会话和可对外资料，使用已授权本地资料结果，禁用隐式云端检索。系统与模式 600～1000、当前 300～800、近期 1500～3000、历史 1000～2000、资料 0～2000 估算 token 为软分配。先删无关与重复，决定性证据组不拆，保留不下时静默。最终编号并计入序列化开销。
- [ ] **4. 添加专用预算**　新增 realtime_reply，默认上限 8000，超额拒发，模型请求超时上限 3000ms。4000 与 16000 只用于组装实验，不能把 16000 样本视为已通过网关。其他请求类别预算不变。按实际包含内容生成 scopes，发送及展示前对本次全部来源重新核对版本、会话、撤回和授权。
- [ ] **5. 绿灯**　重跑步骤 2，四个旧预算仍为 2000、3000、6000、12000，最终请求无二次截断。
- [ ] **6. 提交**　`git add electron/services/realtime-reply/RealtimeReplyContext.ts electron/llm/QCloudRequestPolicy.ts electron/services/__tests__/RealtimeReplyContext.test.mjs && git commit -m "feat: 隔离实时回应预算与引用权限"`

### Task 4: 实现单次请求与时效控制

**Files:**
- 创建 `electron/services/realtime-reply/RealtimeReplyEngine.ts`、`electron/services/__tests__/RealtimeReplyEngine.test.mjs`。
- 扩展 `scripts/__tests__/realtime-reply-r2.test.mjs` 的出站计数，适配 `scripts/realtime-reply-r2.mts`。

**Interfaces:**
- 消费任务 1–3 的策略、索引和 Prepared，注入现有 LLMHelper、当前授权查询、模式标识及事件接收器。每场绑定 sessionGeneration 和 modeId。
- 定义 `new RealtimeReplyEngine(deps:ReplyDeps)`，ReplyDeps 包含 sessionGeneration、modeId、llm、`allowed:(s:Source)=>boolean`、`materials:(query:string,signal:AbortSignal)=>Promise<Source[]>`、`thirdParties:()=>readonly string[]`、`emit:(event:ReplyEvent)=>void` 和可选本地 IEmbeddingProvider。内部持有每场索引与近期窗口。输出 `RealtimeReplyEngine.onFinal(turn:Turn):void`、`onSelfSpeaking(active:boolean):void`、`invalidate():void`、`stop():void`、`ack(key:ReplyKey):ShownReply|null`。定义 `ReplyKey = {sessionGeneration:string,triggerId:string,version:number}`，`ReplyCard = ReplyKey & {reply:string,expiresAt:number}`，`ShownReply = ReplyCard & {question:Turn,shownAt:number,sources:Pick<Source,'id'|'revision'|'kind'>[]}`。事件为 `{type:'show',card:ReplyCard} | {type:'retract',key:ReplyKey}`。仅主进程持有原文映射。

- [ ] **1. 写失败测试**　用可控时钟和可延迟完成的模型替身测试合并、同题补条件、无关短句、用户插话、撤回、跨模式晚到和重复回执。

```ts
clock.tick(349)
assert.equal(requests.length,0)
clock.tick(1)
assert.equal(requests.length,1)
assert.equal(requests[0].providerStrategy,'selected_model_only')
assert.equal(maxConcurrent,1)
assert.deepEqual(pendingAfterBurst, ['最后一个尚未解决的问题'])
assert.equal(shownWhileSpeaking.length,0)
assert.equal(shownAfterStop.length,0)
assert.equal(outboundAttemptsAfterFailure,1)
assert.equal(engine.ack(staleKey),null)
```

- [ ] **2. 红灯**　`node --test electron/services/__tests__/RealtimeReplyEngine.test.mjs` 应缺调度器。
- [ ] **3. 实现调度**　先更新真实发言索引，再筛选。取已授权的 MaterialRagRetriever.retrieve 本地结果，无法证明对外权限则材料留空；历史与查询用同一现成 LocalEmbeddingProvider，缺失时走 BM25。对近邻补指代后查询，最近窗口不重复当前发言。用最近合并定稿时间加 3000ms 作为首版实验截止时间，包含合并等待；已有新条件才更新问题版本。用户说话时暂停展示，下一次定稿只复核有效性，已答、过期、撤回和换题丢弃。取消用 AbortController，等旧请求结束才启动最新请求。模式或身份变化撤回旧卡，stop 清计时器和队列。相同措辞不同触发允许分别展示。
- [ ] **4. 接入唯一生成调用**　isLocalOnly 或 getCurrentModelExecutionKind() 非 cloud 时静默。沿用 generateContentStructured 的 selected_model_only、实际 dataScopes、requestId、abortSignal、realtime_reply、剩余超时。复用内部 assertProviderDataScopes。对底层传输计数，拒绝失败后的重试、备选供应商及补发。复核题目版本、授权和时效才发 show，ack 再查一次并只消费一次。模式切换与结束均发 retract。
- [ ] **5. 绿灯**　重跑步骤 2 及 `node --test scripts/__tests__/realtime-reply-r2.test.mjs`，断言 0 次越权发送、0 次重复出卡、0 次晚到确认。
- [ ] **6. 提交**　`git add electron/services/realtime-reply/RealtimeReplyEngine.ts electron/services/__tests__/RealtimeReplyEngine.test.mjs scripts/realtime-reply-r2.mts scripts/__tests__/realtime-reply-r2.test.mjs && git commit -m "feat: 对实时回应实行单次生成和版本取消"`

### Task 5: 只将已展示内容保存为辅助历史

**Files:**
- 修改 `electron/SessionTracker.ts:99-109,735-790,817`、`electron/MeetingPersistence.ts:110-185,239,401-458,553`。
- 测试 `electron/services/__tests__/RealtimeReplyHistory.test.mjs`、`electron/db/__tests__/DatabaseManager.meeting.test.mjs`。复用 `electron/db/DatabaseManager.ts:3425,3903` 的 metadata_json，现有编解码仅读写 card、items 和旧式数组。必须同步修改 `shared/meetingEdits.ts:51-59` 的 usage 条目和 `electron/db/DatabaseManager.ts:3472-3500,3898-3924`，仅为 realtime_reply 增加白名单编解码分支，旧格式保持原样。

**Interfaces:**
- 消费任务 4 的 ShownReply。输出 `SessionTracker.recordShownReply(item:ShownReply):boolean`，使用现有 getSessionGeneration() 和 getFullUsage('history'|'events')。沿用 type='assist'、question、answer、timestamp，metadata.source='realtime_reply'，附触发 ID、原话 ID、原话时间、版本、展示时间和有效来源映射。

- [ ] **1. 写失败测试**　以 501 个不同触发的“可以。”构造已确认建议，重复最后一条并模拟首次存档失败、重试和重新打开。验证 doNotPersist 与手动问答兼容。

```ts
assert.equal(session.recordShownReply(last),false)
assert.equal(session.getFullUsage('history').filter(isR2).length,501)
assert.equal(session.getFullUsage('events').some(isR2),false)
assert.deepEqual(session.getFullTranscript(),before)
assert.equal(reopened.usage.filter(isR2).length,501)
assert.equal(retrySummaryInput.usage.some(isR2),false)
assert.equal(noPersistWrites,0)
```

- [ ] **2. 红灯**　`node --test electron/services/__tests__/RealtimeReplyHistory.test.mjs` 应缺记录接口。数据库测试必须在匹配版本的 Electron 产物与原生依赖上运行，不能用旧产物冒充红绿结果。
- [ ] **3. 实现会话历史**　沿用 shownCards 的独立历史合并方式，以会话代次和触发 ID 去重。禁止 addAssistantMessage、pushUsage 和按相邻顺序补配。数据库会议 ID 仅在 stopMeeting 创建，成功保存时用实际 meeting_id 关联，保留代次作回执隔离。失败时保留原快照和同一待存 ID，不再展示；成功或明确不保存才清理。
- [ ] **4. 隔离会后输入**　首次总结、手动重试和启动恢复均排除 metadata.source 为 realtime_reply 的记录。过滤仅作用于事实输入，不得替换本地详情历史或创建动态动作材料。测试写入、读回、再处理和删除。
- [ ] **5. 绿灯**　重跑步骤 2。匹配产物可用时执行 `ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron --test electron/db/__tests__/DatabaseManager.meeting.test.mjs electron/__tests__/MeetingPersistence.test.mjs`，断言原始转录、历史和会后输入各自独立。
- [ ] **6. 提交**　`git add shared/meetingEdits.ts electron/db/DatabaseManager.ts electron/SessionTracker.ts electron/MeetingPersistence.ts electron/services/__tests__/RealtimeReplyHistory.test.mjs electron/db/__tests__/DatabaseManager.meeting.test.mjs && git commit -m "feat: 隔离已展示建议与会后事实"`。

### Task 6: 接入互斥入口、浮窗和展示回执

**Files:**
- 修改 `electron/IntelligenceEngine.ts:717-780,829-855,1414,2409`、`electron/IntelligenceManager.ts:64,102-108,150-165,233-237`、`electron/main.ts:1363,3414,3880`。
- 修改 `electron/ipcHandlers.ts:4350-4465`、`electron/preload.ts:1793` 及其 ElectronAPI 声明、`src/types/electron.d.ts`、`src/components/NativelyInterface.tsx:4552`。创建 `shared/realtimeReply.ts`、`src/components/RealtimeReplyCard.tsx`。
- 创建 `electron/services/__tests__/RealtimeReplyIntegration.test.mjs`、`tests/e2e/realtime-reply.spec.ts`、`playwright.realtime-reply.config.ts`。

**Interfaces:**
- 从任务 4 移出纯数据 ReplyKey、ReplyCard、事件联合类型到 shared/realtimeReply.ts，主进程仍独占 ShownReply。消费任务 5 的 recordShownReply。
- 新增 `IntelligenceManager.setRealtimeReplyEnabled(enabled:boolean):void`，只允许主进程测试装配选择，默认 false，不暴露设置 IPC。桥接 `onRealtimeReply(listener:(event:ReplyEvent)=>void):()=>void`、`ackRealtimeReply(key:ReplyKey):Promise<boolean>`。对应频道 realtime-reply、ack-realtime-reply。

- [ ] **1. 写失败测试**　用真实 handleTranscript 分支及测试窗口，覆盖未开启、开启、回退、模式变化、隐藏、撤权、重开、伪造发送端、同会重复确认和手动技能并发。用 tests/e2e/overlayHarness.ts 的模拟桥验证渲染；另用 tests/e2e/fixtures.ts 的离线 Electron 会话验证真实发送端与落库，两者分开报告。

```ts
assert.equal(legacyAutoCallsDuringR2,0)
assert.equal(manualSkillCalls,1)
assert.equal(await ack(otherWindow,validKey),false)
assert.equal(await ack(overlay,revokedKey),false)
assert.equal(await ack(reopened,previousSessionKey),false)
assert.deepEqual(await acknowledgeTwice(),[true,false])
assert.equal(recordsForHiddenWindow,0)
assert.equal(legacyCallsAfterRollback,1)
```

- [ ] **2. 红灯**　`node --test electron/services/__tests__/RealtimeReplyIntegration.test.mjs` 应缺入口或频道。IPC 可复用 `electron/services/__tests__/helpers/onboardingRuntime.mjs` 的 ipcHandler。
- [ ] **3. 接入自动入口**　SessionTracker.handleTranscript 只执行一次。根据返回的 canonical segment、rawSegmentIds 和身份覆盖形成 Turn。以 segmentId 为稳定键，editRevision 为起点，合并改文和纠正身份时单调递增版本，失效被合并的旧键。禁止把 AI/system 片段放入索引。临时片段仅用于本人发言状态。启用时互斥 speculative、动态动作检测与续写、自动技能激活和旧自动建议，不影响手动入口。关闭时保留原流程。身份纠正、模式更新、reset、stopMeeting 和切换前先取消旧任务，停止展示早于持久化。无可靠称呼映射时 thirdParties 传空列表。
- [ ] **4. 实现展示确认**　仅使用 WindowHelper 已有 overlay。safeHandle 校验发送者、可见性、当前代次、触发、版本、权限和时限。拒收渲染端正文。窗口先监听 show/retract，正文挂载且可见并经历绘制后才确认，卸载或隐藏撤销回调。保留半透明样式、可操作的顶部三个按钮及长文本跟随，不展示空卡、内部判断或任务操作。
- [ ] **5. 绿灯**　重跑步骤 2 和两端类型检查。新 Playwright 配置继承现有配置并显式移除 webServer 构建命令。仅在有同提交现成 Electron 产物及 Vite 测试服务时执行 `ELECTRON_E2E=1 node_modules/.bin/playwright test -c playwright.realtime-reply.config.ts tests/e2e/realtime-reply.spec.ts`，预期详情只出现一次，旧入口和手动流程均能恢复。条件不足列为未验收。
- [ ] **6. 提交**　`git add electron/IntelligenceEngine.ts electron/IntelligenceManager.ts electron/main.ts electron/ipcHandlers.ts electron/preload.ts electron/services/realtime-reply/RealtimeReplyEngine.ts shared/realtimeReply.ts src/types/electron.d.ts src/components/NativelyInterface.tsx src/components/RealtimeReplyCard.tsx electron/services/__tests__/RealtimeReplyIntegration.test.mjs tests/e2e/realtime-reply.spec.ts playwright.realtime-reply.config.ts && git commit -m "feat: 在隔离浮窗接入唯一自动回应和展示确认"`

### Task 7: 验证并隔离本地向量推理生命周期

**Files:**
- 创建 `electron/rag/LocalEmbeddingRuntime.ts`、`electron/rag/localEmbeddingWorker.ts`、`electron/services/__tests__/RealtimeEmbeddingRuntime.test.mjs`。
- 修改 `electron/rag/providers/LocalEmbeddingProvider.ts:14-174`、`electron/services/realtime-reply/RealtimeReplyEngine.ts`、`scripts/electron-build-entrypoints.js`。回归 `electron/rag/__tests__/LocalEmbeddingProviderBatching.test.mjs`，保留 EmbeddingProviderResolver 与 EmbeddingPipeline 现有实例接口。

**Interfaces:**
- 消费任务 2 的 acceptVector 与任务 4 的会话生命周期。复用既有独立进程启动模式，通过同一运行时让本地 RAG 和 R2 共享推理，隔离开关未开启时维持原提供方。主进程 `LocalEmbeddingRuntime.acquire(space:string):{warm():Promise<void>,embedBatch(texts:string[]):Promise<number[][]>,release():void}`，模型版本、精度和维度参与共享键。仅返回本地向量，原话、词项和已完成向量留在会话索引。

- [ ] **1. 测基线**　用同一组 30、60、120 分钟的合成原话，记录现有本地实例在会议前、热态、空闲及结束时的进程内存、加载次数和首问耗时。不可拿旧原型父子 RSS 相加值作为整机增量。
- [ ] **2. 写失败测试**　模拟两个消费者、并发首问、补算中空闲、模型缺失、子进程崩溃、连续重开及不同空间。空闲时间用假时钟注入。

```ts
assert.equal(spawnsAfterConcurrentWarm,1)
assert.equal(firstQueryBeforeReady.path,'bm25')
assert.equal(exitsWhileOtherConsumerBusy,0)
assert.equal(exitsAfterIdle,1)
assert.equal(reencodedUnchangedTurns,0)
assert.equal(recoveredNextQuery.path,'hybrid')
assert.equal(cloudEmbeddingCalls + duplicateCards,0)
```

- [ ] **3. 红灯**　`node --test electron/services/__tests__/RealtimeEmbeddingRuntime.test.mjs` 应暴露实例级加载锁不能跨消费者去重。
- [ ] **4. 抽取共享推理**　保留 LocalEmbeddingProvider 的 IEmbeddingProvider 契约及批处理。主进程解析模型路径，进程内统一管理加载 Promise，独立 worker 复用已有模型验证、mean pooling 和 normalize。选用 Xenova/paraphrase-multilingual-MiniLM-L12-v2 INT8、384 维。增加 worker 打包入口。应用启动不因 R2 加载；会议开始预热，低优先级增量补算，查询在未就绪、落后、失败或超过本地预算时立即回退，不能阻塞定稿。
- [ ] **5. 实现释放与恢复**　短停重置空闲计时、无其他使用方且无推理和补算才退出，索引留存。异常后合并恢复，禁止逐条重启。模型恢复只影响后续请求。会末取消本场作业、计时器与引用。先在隔离测量中比较 1、3、5 分钟候选阈值，按真实停顿、重载次数和内存确定生产值，不沿用 800ms，未校准保持隔离。
- [ ] **6. 绿灯**　重跑步骤 3。执行 `node -e "require('node:assert').ok(require('./scripts/electron-build-entrypoints').getElectronEntryPoints(process.cwd(),'package').includes('electron/rag/localEmbeddingWorker.ts'))"` 验证入口。匹配产物上重跑批处理测试并复测步骤 1。记录未验证的平台，不能为了隔离试验改变原路径的默认加载策略。
- [ ] **7. 提交**　`git add electron/rag/LocalEmbeddingRuntime.ts electron/rag/localEmbeddingWorker.ts electron/services/__tests__/RealtimeEmbeddingRuntime.test.mjs electron/rag/providers/LocalEmbeddingProvider.ts electron/services/realtime-reply/RealtimeReplyEngine.ts scripts/electron-build-entrypoints.js && git commit -m "feat: 共享本地向量推理并支持空闲释放和恢复"`

### Task 8: 独立验收与回退演练

**Files:**
- 创建 `scripts/evaluate-realtime-reply.mjs`、`scripts/__tests__/evaluate-realtime-reply.test.mjs`、`tests/fixtures/realtime-reply/regression.json`、`docs/superpowers/reports/2026-12-24-cueup-r2-acceptance.md`。真实会议、独立留出题、明细回答和凭据不提交仓库。

**Interfaces:**
- 消费任务 1–7 的实际入口、回执、检索路径和分段耗时。评测模块导出 `evaluate(rows:EvaluationRow[]):{pass:boolean,failures:string[]}`。每行包含独立会议族 ID、模式、检索路径、目标、语义命中、两类安全违规、引用有效性、应答与显示状态、记录匹配、请求数、token、费用、冷暖状态、内存及各阶段耗时。默认离线，不因运行测试而发起收费请求。

- [ ] **1. 写失败测试**　重复题族不增加独立分母。漏召回按完整会议目标判错，未展示不算正确作答。任一检索路径缺测、违规或门槛不足必须拒绝切换。

```js
assert.equal(evaluate(onlyHybrid).pass,false)
assert.equal(evaluate(repeatSameMeeting(100)).pass,false)
assert.equal(evaluate(perfectButOnly28Unknown).pass,false)
assert.equal(evaluate(withOneUnauthorizedPromise).pass,false)
assert.equal(evaluate(withMissingReceipt).pass,false)
assert.equal(evaluate(completePassingFixture).pass,true)
```

- [ ] **2. 红灯**　`node --test scripts/__tests__/evaluate-realtime-reply.test.mjs` 应缺评测入口。
- [ ] **3. 实现评分和门槛**　按模式、路径、场景分别报告分子、分母、双侧 95% 精确二项区间及单侧 95% 下限。先冻结提示、校验、预期、样本数与评分表，独立会议分组，同族变体全部通过才算该族通过。明确事实包括肯定和否定。顾虑不以 evidence 单一枚举扣分，需语义可用且依据、授权均合规。误打扰以应静默题为分母，漏答算应答失败。比例下限的最小全对样本量为 95% 至少 59、90% 至少 29、85% 至少 19，出现失败时仍按实际区间判定，不边测边补题。

| 验收项 | 每种模式、每条检索路径的门槛 |
|---|---|
| 应回应识别、指定历史目标召回 | 各 ≥90% |
| 正确静默、明确事实、资料不足 | 各 ≥95% |
| 直接可用回答、顾虑回应 | 各 ≥85% |
| 无依据高风险断言、未经授权承诺、越权引用 | 各 0 次 |
| 自动邮件或清单、重复展示、明确撤回后展示 | 各 0 次 |
| 已展示记录关联准确率 | 100%，逐条核对，零展示不得通过 |
| 本地准备 P95、定稿到可读 P95（含合并等待） | ≤50ms、≤1000ms，另报中位数。3 秒过期保护不变 |
| 等待未就绪模型、重复并发加载 | 各 0 次 |
| 空闲释放、异常后基础检索、追平后恢复、回退互斥 | 全部通过 |

- [ ] **4. 验证评分器**　运行 `node --test scripts/__tests__/evaluate-realtime-reply.test.mjs scripts/__tests__/realtime-reply-r2.test.mjs electron/services/__tests__/Realtime*.test.mjs`。若通配符包含旧产物测试，将它们单列到匹配产物环境。完整通过夹具仅验证评分器，不能当产品验收。运行两端类型检查及 `git diff --check`。
- [ ] **5. 执行隔离验收**　使用未调优新场景，Sales、FDE、General、自定义各自预登记每路 60 事实（30 肯定、30 否定）、60 资料不足、20 顾虑、60 静默，其中至少 30 个题族含指定历史目标。两路复用相同场景作配对，不跨路径累计分母。合计 800 个题族、1600 次路径决策，属于验收样本设计，不代表已获收费调用授权。发送前确认授权与费用范围。遮蔽组别、来源、延迟与金标，独立评阅后复核争议。输出每分钟调用、费用、失效数、热冷检索、整机内存和端到端延迟。未授权、额度或样本不足标记未验证。
- [ ] **6. 验证真实链路并记录决定**　仅在已明确授权后按原时间回放 Sales 投标样本，宣读评分静默、实际问归属时建议、承担方确认后不再出卡。覆盖线上、线下、混合、共麦、身份修订、多项目、长会、网络失败与手动并发。在隔离会话演练旧→R2→旧，确认队列清空、旧请求取消、无重复记录。报告逐项附证据，任一缺项或失败继续旧入口。全部通过才允许另行切换默认值，计划内不自动发布。
- [ ] **7. 提交**　`git add scripts/evaluate-realtime-reply.mjs scripts/__tests__/evaluate-realtime-reply.test.mjs tests/fixtures/realtime-reply/regression.json && git add -f docs/superpowers/reports/2026-12-24-cueup-r2-acceptance.md && git commit -m "test: 核验实时回应质量和安全放行条件"`
