# 知识库辅助审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。以下初审记录描述基线行为。

## 修复和复测摘要

修复前通过 3 项，未通过 1 项。修复后 **4 项全部通过**。

topK 为零或负数时在构建候选前返回空结果，不调用向量检索，也不标记降级。

[回归用例](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/codex/review-meeting-knowledge/electron/services/__tests__/MaterialRagRetriever.weighted.test.mjs)新增 1 项。使用 Electron Node 和临时加载器直接加载当前 TypeScript 源码，文件内 9 项测试全部通过。

## 初审时核对的行为

[资料检索入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L138-L155)先筛选来源。[筛选条件](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L270-L285)包括范围、模式、场景、会议、发言人和时间。结果去重后再按条数及文本预算选取。

## 检索上限为零时仍可能返回一条资料

[调用处](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L221)使用空值合并，因此显式传入的零会保留。[预算循环](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L409-L419)先加入候选，再检查是否达到上限。若存在预算内候选，topK 为 0 时仍会选中第一条。尚未确认生产入口会传零，也没有证据表明该行为绕过了来源权限。

**建议**　明确零值语义。若零表示关闭检索，在加入候选前返回空列表。若只允许正整数，在入口拒绝无效值。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/materialRagUnification.contract.test.mjs electron/services/__tests__/MaterialRagRetriever.weighted.test.mjs
```

10 项通过，0 项失败，0 项跳过。覆盖共享检索入口与排序。排序测试读取已有 dist-electron，未验证产物与基线一致。这些测试未直接验证上述发现。

## 2026-12-16 修复后逐项复测

直接运行 MaterialRagRetriever 源码。两条合成资料共享查询词 gear budget，分别包含独有标记。权限用例沿用 WhatToAnswerScopeDenial 测试，临时改为加载源码，检查模拟聊天入口。

- [x] **1 · 通过 · 返回数量上限**

  准备两条相关且预算充足的资料，分别传入 0、1、2，确认返回数量符合约定。

  **修复前**　预算充足时，topK 为 0、1、2 对应返回 1、1、2 条。按清单将 0 视为上限，第一组超限。未判定是否有生产入口传 0。

  **复测**　相同两条候选和充足预算下，topK 为 0、1、2 分别返回 0、1、2 条。额外检查负数上限也得到空列表和空上下文。

- [x] **2 · 通过 · 按模式隔离**

  给两种模式放入带不同标记的相似资料，只选择其中一种，核对引用来源和正文均无另一模式的标记。

  **复测**　分别按模式 A 和 B 过滤同一组候选。两次仅返回目标 sourceId，格式化上下文只包含对应独有标记，另一标记均不存在。

- [x] **3 · 通过 · 跳过超预算资料**

  让第一条超过预算、第二条可容纳，应跳过第一条并保留第二条。

  **复测**　将排名第一的 A 正文扩长，预算 4000 时返回 A、B。预算缩至 40 后只返回 B，未因 A 过长提前结束。

- [x] **4 · 通过 · 关闭授权和向量降级**

  关闭参考文件授权并提问，确认模型请求不含资料正文。模拟向量不可用，核对降级检索仍遵守来源范围。

  **复测**　关闭 reference_files 后，唯一一次模拟聊天调用的用户提示中均未发现上传资料和模式资料的标记。另令查询向量生成抛错，得到 hybrid_threw，限定 A 后只返回 A 且无 B 标记。
