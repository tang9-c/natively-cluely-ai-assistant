# 屏幕理解审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。本次仅审查代码并运行已有定向测试，未修改功能代码。

## 已核对的行为

[截图入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/ipcHandlers.ts#L790-L808)签发与窗口关联的访问令牌。[附件队列](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L1795-L1804)按路径去重，只保留最近五张。[截图并处理](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L3830-L3851)通过临时引用处理状态更新的时序。

## 多图发送后，聊天记录无法核对本次附带的图片数量

[该说什么](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2510-L2563)和[头脑风暴](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2718-L2743)会传递全部附件令牌，但消息只保存第一张预览。[消息展示](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L490-L498)只标记「已附带截图」。用户难以回查附带数量。附带图片也不能证明模型实际使用了图片。

**建议**　在消息上记录本轮附件数，并分别显示附带数量和模型是否使用图片。不要在日志中写入图片、路径或令牌。

## 本地验证

```sh
node --test electron/services/__tests__/ScreenUnderstandingMode.test.mjs
```

3 项通过，0 项失败，0 项跳过。覆盖设置、界面和类型的视觉模式约定，未调用视觉服务。这些测试未直接验证上述发现。

## 待验证清单

- [ ] 按顺序添加六张不同测试图，再重复添加最后一张。只应保留第 2 至 6 张，删除一张后发送应只传四个令牌。
- [ ] 分别用区域截图和截图并处理，确认即时触发时附件不丢失，下一轮不复用旧图。
- [ ] 禁止截图数据范围后提问，确认模型请求不包含图片，界面解释限制原因。
- [ ] 使用无视觉能力的模型和可用视觉模型各试一次，核对实际请求与图片使用提示一致。
