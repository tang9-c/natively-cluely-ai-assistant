# 智能动态提醒审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。以下初审记录描述基线行为。

## 修复和复测摘要

修复前通过 3 项，未通过 1 项。修复后 **4 项全部通过**。

渲染和键盘共用可见卡片列表。Tab 跳过待确认、正在生成、已取消或过期的卡片。没有可执行项时保留默认焦点移动。

[回归用例](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/codex/review-meeting-actions/tests/e2e/overlay-actions.spec.ts)新增 1 项。该文件单独执行和四组悬浮窗用例一起执行均通过。

## 初审时核对的行为

[卡片队列](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L263-L291)按优先级和时间排序，最多缓存可见上限的两倍。[接受逻辑](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L155-L190)按 ID 防重，接受成功后才发起生成。会话重置和模式切换会[清空卡片](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L360-L366)。

## Tab 可能选中可见区域之外的动作卡片

[渲染](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L483)先截取前三张卡片，[Tab 处理](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/dynamic-actions/DynamicActionBar.tsx#L428-L445)先过滤待确认发言人的卡片再截取。若前三张都待确认、第四张可执行，Tab 会尝试接受未显示的第四张。该结论来自给定队列的静态推演，实际会议产生该组合的频率未知。

**建议**　键盘和渲染共用同一份可见列表，再从中找可执行项。没有候选时保留浏览器默认焦点行为。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/DynamicActionUiBridge.contract.test.mjs
```

5 项通过，0 项失败，0 项跳过。覆盖销售场景及界面订阅。部分用例读取已有 dist-electron，未验证产物与基线一致。这些测试未直接验证上述发现。

## 2026-12-16 修复后逐项复测

通过 Vite 开发服务器运行悬浮窗，使用 Playwright Chromium 模拟 Electron IPC。通过悬浮窗订阅推送合成卡片，记录实际 DOM、焦点、接受及生成调用。主进程接受接口设为成功，验证范围止于界面发出的请求。

- [x] **1 · 通过 · 隐藏卡片与 Tab**

  构造三张待确认卡和一张普通卡，按 Tab 应无接受请求，焦点正常移动。

  **修复前**　卡片 1 至 3 均待身份确认，卡片 4 可执行。DOM 只有前三张。按 Tab 后记录到接受 4 及生成请求，焦点停在 BODY。可见范围外的操作被触发。

  **复测**　前三张均待确认、第四张可执行时，DOM 仅有 3 张。按 Tab 后接受和生成调用均为 0，焦点从页面移至按钮。

- [x] **2 · 通过 · 第二张及输入框**

  把普通卡提升到第二位，按 Tab 只接受这一张。在文本框按 Tab 不应触发卡片。

  **复测**　单独构造普通卡排在第二位的队列。输入框内按 Tab，焦点移到按钮且接受次数为 0。移出输入框按 Tab，仅接受卡片 2 一次。

- [x] **3 · 通过 · 手动接受及取消**

  在半自动倒计时结束前点击同一卡片，确认只生成一次。取消后等待倒计时结束，应无请求。

  **复测**　两张卡均显示 5 秒倒计时，约 3.3 秒时手动接受第一张并忽略第二张。再等 2.6 秒，只记录一次手动生成，第二张只有忽略调用，没有自动生成。

- [x] **4 · 通过 · 切换模式和会话重置**

  在倒计时期间切换模式或结束会议，确认旧卡片和定时器均已清除。

  **复测**　分别在倒计时期间推送 ModeChanged 和 SessionReset，每次等待 5.4 秒。两次可见卡数均从 1 降到 0，无延迟接受或生成调用。
