# AI 快捷辅助审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。仅更新审查文档，未修改功能或测试代码。

## 已核对的行为

[快捷按钮](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L4743-L4795)提供「该说什么？」「澄清」「回顾或头脑风暴」「问 AI」。回顾与头脑风暴共用按钮。跟进提问可以走输入框，未见独立的跟进按钮。

## 重复点击同一快捷操作时，流式结果可能混入同一条消息

[回顾](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2271-L2290)和[澄清](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2375-L2388)用意图标识流式片段，完成时按最后一条消息的意图更新。[请求入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2629-L2668)共享处理状态。若两次回顾重叠，旧请求可能提前结束新请求的加载状态。复测确认主进程会中止旧流，但界面仍可能短暂拼接两次输出。

**建议**　让同一操作在执行期间拒绝重复触发，或让每个片段和完成事件携带请求 ID，按请求更新消息。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/StreamingTokenQueue.test.mjs
```

2 项通过，0 项失败，0 项跳过。覆盖流式意图切换，未模拟并发 IPC。这些测试未直接验证上述发现。

## 2026-12-16 逐项验证

**通过 2 项，未通过 2 项。** 按基线 `9917bc4b` 进行本地隔离测试。界面使用 Vite 开发服务器和 Playwright Chromium，Electron IPC 由测试脚本模拟。主进程加载 IntelligenceEngine 源码，以可暂停的异步生成器替代模型。悬浮窗按主进程事件顺序回放，快捷键通过 preload 回调注入。未使用物理麦克风或系统级按键。

勾选表示已执行，结论以每项标注为准。

- [x] **1 · 未通过 · 回顾并发**

  延迟第一次回顾的最后一段，再用快捷键触发第二次。应只执行一次，或分别显示两条完整结果。

  首次输出 Alpha 后触发第二次回顾。两次都进入生成器，旧请求被中止，只有第二次发出完成事件。界面先显示 AlphaBetaEnd，最终修正为 BetaEnd。混入只发生在流式阶段，未观察到最终文本混合。

- [x] **2 · 未通过 · 澄清与回顾重叠**

  先澄清再回顾，让澄清先完成。回顾结束前应仍显示处理中。

  新回顾使旧澄清返回 aborted。回放取消错误时，回顾尚未结束，加载动画从 3 个圆点变为 0。单独注入澄清正常完成事件也得到相同结果。应按当前请求决定何时结束加载。

- [x] **3 · 通过 · 快捷按钮切换**

  切换回顾和头脑风暴设置，确认按钮文字、点击与快捷键触发的功能一致。

  从回顾切换到头脑风暴后按钮名称同步变化。每种状态各点击一次并触发一次 dynamicAction4，依次记录两次 generateRecap、两次 generateBrainstorm。

- [x] **4 · 通过 · 语音后文字追问**

  用「问 AI」录音后停止，再输入文字追问。核对两轮内容和顺序，无重复提交。

  点击问 AI，注入一段麦克风定稿并停止，回放首轮回答后输入文字并回车。两轮各有一次检索预查和一次流式聊天调用，界面按语音、回答、文字排序，无重复提交。
