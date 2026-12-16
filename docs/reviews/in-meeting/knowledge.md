# 知识库辅助审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。本次仅审查代码并运行已有定向测试，未修改功能代码。

## 已核对的行为

[资料检索入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L138-L155)先筛选来源。[筛选条件](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L270-L285)包括范围、模式、场景、会议、发言人和时间。结果去重后再按条数及文本预算选取。

## 检索上限为零时仍可能返回一条资料

[调用处](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L221)使用空值合并，因此显式传入的零会保留。[预算循环](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/knowledge/MaterialRagRetriever.ts#L409-L419)先加入候选，再检查是否达到上限。若存在预算内候选，topK 为 0 时仍会选中第一条。尚未确认生产入口会传零，也没有证据表明该行为绕过了来源权限。

**建议**　明确零值语义。若零表示关闭检索，在加入候选前返回空列表。若只允许正整数，在入口拒绝无效值。

## 本地验证

```sh
node --test electron/services/__tests__/materialRagUnification.contract.test.mjs electron/services/__tests__/MaterialRagRetriever.weighted.test.mjs
```

10 项通过，0 项失败，0 项跳过。覆盖共享检索入口与排序。排序测试读取已有 dist-electron，未验证产物与基线一致。这些测试未直接验证上述发现。

## 待验证清单

- [ ] 准备两条相关且预算充足的资料，分别传入 0、1、2，确认返回数量符合约定。
- [ ] 给两种模式放入带不同标记的相似资料，只选择其中一种，核对引用来源和正文均无另一模式的标记。
- [ ] 让第一条超过预算、第二条可容纳，应跳过第一条并保留第二条。
- [ ] 关闭参考文件授权并提问，确认模型请求不含资料正文。模拟向量不可用，核对降级检索仍遵守来源范围。
