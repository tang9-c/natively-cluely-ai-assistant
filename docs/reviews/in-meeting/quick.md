# AI 快捷辅助审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。以下初审记录描述基线行为。

## 修复和复测摘要

修复前通过 2 项，未通过 2 项。修复后 **4 项全部通过**。

重复触发正在生成的同一种操作时只保留一个请求。切换回顾和澄清时，移除被中断的流式行，按请求对象判断谁可以结束加载，并忽略另一操作的迟到事件。

[回归用例](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/codex/review-meeting-quick/tests/e2e/overlay-quick.spec.ts)新增 2 项。该文件单独执行和四组悬浮窗用例一起执行均通过。

## 初审时核对的行为

[快捷按钮](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L4743-L4795)提供「该说什么？」「澄清」「回顾或头脑风暴」「问 AI」。回顾与头脑风暴共用按钮。跟进提问可以走输入框，未见独立的跟进按钮。

## 重复点击同一快捷操作时，流式结果可能混入同一条消息

[回顾](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2271-L2290)和[澄清](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2375-L2388)用意图标识流式片段，完成时按最后一条消息的意图更新。[请求入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2629-L2668)共享处理状态。若两次回顾重叠，旧请求可能提前结束新请求的加载状态。复测确认主进程会中止旧流，但界面仍可能短暂拼接两次输出。

**建议**　让同一操作在执行期间拒绝重复触发，或让每个片段和完成事件携带请求 ID，按请求更新消息。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/StreamingTokenQueue.test.mjs
```

2 项通过，0 项失败，0 项跳过。覆盖流式意图切换，未模拟并发 IPC。这些测试未直接验证上述发现。

## 2026-12-16 修复后逐项复测

通过 Vite 开发服务器运行悬浮窗，Playwright Chromium 模拟 Electron IPC。按主进程中止旧流的事件顺序回放，用可控的 Promise 延迟响应，未使用物理麦克风或系统级按键。

- [x] **1 · 通过 · 回顾并发**

  延迟第一次回顾的最后一段，再用快捷键触发第二次。应只执行一次，或分别显示两条完整结果。

  **修复前**　首次输出 Alpha 后触发第二次回顾。两次都进入生成器，旧请求被中止，只有第二次发出完成事件。界面先显示 AlphaBetaEnd，最终修正为 BetaEnd。混入只发生在流式阶段，未观察到最终文本混合。

  **复测**　点击回顾后延迟完成，首段显示后触发快捷键。只记录 1 次 generateRecap，最终只有一条完整的 AlphaEnd。

- [x] **2 · 通过 · 澄清与回顾重叠**

  先澄清再回顾，让澄清先完成。回顾结束前应仍显示处理中。

  **修复前**　新回顾使旧澄清返回 aborted。回放取消错误时，回顾尚未结束，加载动画从 3 个圆点变为 0。单独注入澄清正常完成事件也得到相同结果。应按当前请求决定何时结束加载。

  **复测**　先澄清再回顾，回放旧澄清的中止错误和迟到完成事件。回顾的加载圆点始终为 3 个，回顾完成后归零。回归测试还覆盖旧调用返回时的清理逻辑。

- [x] **3 · 通过 · 快捷按钮切换**

  切换回顾和头脑风暴设置，确认按钮文字、点击与快捷键触发的功能一致。

  **复测**　从回顾切换到头脑风暴后按钮名称同步变化。每种状态各点击一次并触发一次 dynamicAction4，依次记录两次 generateRecap、两次 generateBrainstorm。

- [x] **4 · 通过 · 语音后文字追问**

  用「问 AI」录音后停止，再输入文字追问。核对两轮内容和顺序，无重复提交。

  **复测**　点击问 AI，注入一段麦克风定稿并停止，回放首轮回答后输入文字并回车。两轮各有一次检索预查和一次流式聊天调用，界面按语音、回答、文字排序，无重复提交。
