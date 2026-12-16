# AI 快捷辅助审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。本次仅审查代码并运行已有定向测试，未修改功能代码。

## 已核对的行为

[快捷按钮](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L4743-L4795)提供「该说什么？」「澄清」「回顾或头脑风暴」「问 AI」。回顾与头脑风暴共用按钮。跟进提问可以走输入框，未见独立的跟进按钮。

## 重复点击同一快捷操作时，流式结果可能混入同一条消息

[回顾](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2271-L2290)和[澄清](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2375-L2388)用意图标识流式片段，完成时按最后一条消息的意图更新。[请求入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2629-L2668)共享处理状态。若两次回顾重叠，旧请求可能提前结束新请求的加载状态。尚未确认主进程是否会在所有路径上阻止重叠。

**建议**　让同一操作在执行期间拒绝重复触发，或让每个片段和完成事件携带请求 ID，按请求更新消息。

## 本地验证

```sh
node --test electron/services/__tests__/StreamingTokenQueue.test.mjs
```

2 项通过，0 项失败，0 项跳过。覆盖流式意图切换，未模拟并发 IPC。这些测试未直接验证上述发现。

## 待验证清单

- [ ] 延迟第一次回顾的最后一段，再用快捷键触发第二次。应只执行一次，或分别显示两条完整结果。
- [ ] 先澄清再回顾，让澄清先完成。回顾结束前应仍显示处理中。
- [ ] 切换回顾和头脑风暴设置，确认按钮文字、点击与快捷键触发的功能一致。
- [ ] 用「问 AI」录音后停止，再输入文字追问。核对两轮内容和顺序，无重复提交。
