# 实时语音转写审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。本次仅审查代码并运行已有定向测试，未修改功能代码。

## 已核对的行为

[转写事件处理](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2039-L2079)分别更新麦克风和系统音频状态。滚动区优先采用规范化文本与片段 ID，最多保留 120 段。[显示逻辑](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L637-L639)使用身份解析结果生成标签。

## 两路音频交替更新时，前一路的临时字幕会被移除

合并逻辑只保留已定稿且 ID 不冲突的旧片段。依次收到麦克风临时段 A、系统临时段 B 后，列表只剩 B。A 的定稿到达时又会移除尚未定稿的 B。这影响滚动显示，不能据此推断持久化记录丢失。另有旧定稿的三秒计时器可关闭新发言的活动指示。

**建议**　按声道和片段 ID 替换临时段，保留另一声道的更新。新发言开始时取消旧计时器。

## 本地验证

```sh
node --test electron/services/__tests__/NativeAudioDropAccounting.contract.test.mjs electron/services/__tests__/SpeakerIdentityResolution.test.mjs
```

11 项通过，0 项失败，0 项跳过。覆盖采集缓冲丢弃统计和身份解析。身份测试读取已有 dist-electron，未验证产物与基线一致。这些测试未直接验证上述发现。

## 待验证清单

- [ ] 交替注入 A 临时、B 临时、A 定稿、B 定稿。每路临时文本应保留至本路更新，最终各出现一次。
- [ ] 用相同规范 ID 更正定稿，再输入第 121 段，确认更正无重复且滚动区只保留最近 120 段。
- [ ] 定稿后一秒开始新发言并持续四秒，确认活动指示不会被旧定时器关闭。
- [ ] 断开并恢复系统音频，麦克风仍应正常更新。没有身份依据时不应把麦克风直接标为本人。
