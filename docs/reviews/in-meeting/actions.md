# 智能动态提醒审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。本次仅审查代码并运行已有定向测试，未修改功能代码。

## 已核对的行为

[卡片队列](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L263-L291)按优先级和时间排序，最多缓存可见上限的两倍。[接受逻辑](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L155-L190)按 ID 防重，接受成功后才发起生成。会话重置和模式切换会[清空卡片](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L360-L366)。

## Tab 可能选中可见区域之外的动作卡片

[渲染](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L483)先截取前三张卡片，[Tab 处理](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L428-L445)先过滤待确认发言人的卡片再截取。若前三张都待确认、第四张可执行，Tab 会尝试接受未显示的第四张。该结论来自给定队列的静态推演，实际会议产生该组合的频率未知。

**建议**　键盘和渲染共用同一份可见列表，再从中找可执行项。没有候选时保留浏览器默认焦点行为。

## 本地验证

```sh
node --test electron/services/__tests__/DynamicActionUiBridge.contract.test.mjs
```

5 项通过，0 项失败，0 项跳过。覆盖销售场景及界面订阅。部分用例读取已有 dist-electron，未验证产物与基线一致。这些测试未直接验证上述发现。

## 待验证清单

- [ ] 构造三张待确认卡和一张普通卡，按 Tab 应无接受请求，焦点正常移动。
- [ ] 把普通卡提升到第二位，按 Tab 只接受这一张。在文本框按 Tab 不应触发卡片。
- [ ] 在半自动倒计时结束前点击同一卡片，确认只生成一次。取消后等待倒计时结束，应无请求。
- [ ] 在倒计时期间切换模式或结束会议，确认旧卡片和定时器均已清除。
