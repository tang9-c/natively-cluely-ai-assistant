# 实时语音转写审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。以下初审记录描述基线行为。

## 修复和复测摘要

修复前通过 2 项，未通过 2 项。修复后 **4 项全部通过**。

临时字幕只替换同声道的上一条，定稿按规范片段 ID 去重。发言指示直接由未定稿片段决定，移除了旧定稿的延迟关闭计时器。

[回归用例](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/codex/review-meeting-transcript/tests/e2e/overlay-transcript.spec.ts)新增 2 项。该文件单独执行和四组悬浮窗用例一起执行均通过。

## 初审时核对的行为

[转写事件处理](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2039-L2079)分别更新麦克风和系统音频状态。滚动区优先采用规范化文本与片段 ID，最多保留 120 段。[显示逻辑](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L637-L639)使用身份解析结果生成标签。

## 两路音频交替更新时，前一路的临时字幕会被移除

合并逻辑只保留已定稿且 ID 不冲突的旧片段。依次收到麦克风临时段 A、系统临时段 B 后，列表只剩 B。A 的定稿到达时又会移除尚未定稿的 B。这影响滚动显示，不能据此推断持久化记录丢失。另有旧定稿的三秒计时器可关闭新发言的活动指示。

**建议**　按声道和片段 ID 替换临时段，保留另一声道的更新。新发言开始时取消旧计时器。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/NativeAudioDropAccounting.contract.test.mjs electron/services/__tests__/SpeakerIdentityResolution.test.mjs
```

11 项通过，0 项失败，0 项跳过。覆盖采集缓冲丢弃统计和身份解析。身份测试读取已有 dist-electron，未验证产物与基线一致。这些测试未直接验证上述发现。

## 2026-12-16 修复后逐项复测

通过 Vite 开发服务器运行悬浮窗，使用 Playwright Chromium 模拟 Electron IPC。向悬浮窗注入双声道转写批次和连接状态，读取滚动字幕 DOM 与活动指示。使用真实计时器，未拔插音频硬件或调用语音识别服务。

- [x] **1 · 通过 · 双声道临时字幕**

  交替注入 A 临时、B 临时、A 定稿、B 定稿。每路临时文本应保留至本路更新，最终各出现一次。

  **修复前**　依次注入 A 临时、B 临时、A 定稿、B 定稿。四次滚动区内容依次为 A、B、A、A+B，第二步丢失 A 临时段，第三步丢失 B 临时段。最终定稿各一次，未检查持久化。

  **复测**　按 A 临时、B 临时、A 定稿、B 定稿顺序回放。第二步起两路均可见，第三步 B 临时段仍在，最终 A 和 B 的定稿各出现一次。

- [x] **2 · 通过 · 更正及容量**

  用相同规范 ID 更正定稿，再输入第 121 段，确认更正无重复且滚动区只保留最近 120 段。

  **复测**　跨声道更正相同规范 ID 后旧文本消失。追加到第 121 段时，滚动区保留更正文本和 R002 至 R120，共 120 段。

- [x] **3 · 通过 · 发言活动指示**

  定稿后一秒开始新发言并持续四秒，确认活动指示不会被旧定时器关闭。

  **修复前**　等待旧计时器结束后发送定稿，1 秒后开始新临时段且 4 秒内不发送新定稿。活动指示起初存在，2.5 秒后已消失，4 秒时仍未恢复。

  **复测**　旧句定稿后 1 秒启动新发言，开始、2.5 秒和 4 秒时均有活动指示，未被旧定稿关闭。

- [x] **4 · 通过 · 声道恢复与身份**

  断开并恢复系统音频，麦克风仍应正常更新。没有身份依据时不应把麦克风直接标为本人。

  **复测**　把系统声道从已连接切为重连中，再恢复连接。在重连期间和恢复后分别发送麦克风定稿，两段均保留且均标为「身份未确认」。
