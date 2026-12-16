# 屏幕理解审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。以下初审记录描述基线行为。

## 修复和复测摘要

修复前通过 3 项，未通过 1 项。修复后 **4 项全部通过**。

使用同步附件引用统一管理预览、删除、清空和发送。截图并处理复用相同入口，无需等待下一帧。聊天记录显示附图数量的改进建议不在本次修复范围内。

[回归用例](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/codex/review-meeting-screen/tests/e2e/overlay-screen.spec.ts)新增 1 项。该文件单独执行和四组悬浮窗用例一起执行均通过。

## 初审时核对的行为

[截图入口](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/ipcHandlers.ts#L790-L808)签发与窗口关联的访问令牌。[附件队列](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L1795-L1804)按路径去重，只保留最近五张。[截图并处理](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L3830-L3851)通过临时引用处理状态更新的时序。

## 多图发送后，聊天记录无法核对本次附带的图片数量

[该说什么](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2510-L2563)和[头脑风暴](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L2718-L2743)会传递全部附件令牌，但消息只保存第一张预览。[消息展示](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/src/components/NativelyInterface.tsx#L490-L498)只标记「已附带截图」。用户难以回查附带数量。附带图片也不能证明模型实际使用了图片。

**建议**　在消息上记录本轮附件数，并分别显示附带数量和模型是否使用图片。不要在日志中写入图片、路径或令牌。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/ScreenUnderstandingMode.test.mjs
```

3 项通过，0 项失败，0 项跳过。覆盖设置、界面和类型的视觉模式约定，未调用视觉服务。这些测试未直接验证上述发现。

## 2026-12-16 修复后逐项复测

通过 Vite 开发服务器运行悬浮窗，使用 Playwright Chromium 模拟 Electron IPC。用合成图和模拟文件令牌检查附件队列。独立运行 ScreenUnderstandingService、WhatToAnswerLLM 和 LLMHelper，将视觉调用和聊天发送替换为本地记录器，再回放状态给界面。未捕获真实桌面、连接外部模型或验证系统权限。

- [x] **1 · 通过 · 附件上限和删除**

  按顺序添加六张不同测试图，再重复添加最后一张。只应保留第 2 至 6 张，删除一张后发送应只传四个令牌。

  **复测**　依次添加 1 至 6 号图并重复添加 6，预览为 2、3、4、5、6。删除第二个预览后，本轮调用仅携带 2、4、5、6 四个令牌。聊天记录仍仅标记已附带截图。

- [x] **2 · 通过 · 区域截图的发送时序**

  分别用区域截图和截图并处理，确认即时触发时附件不丢失，下一轮不复用旧图。

  **修复前**　区域截图返回后正常点击发送，以及截图并处理，均只在本轮带图。另一次让区域截图 Promise 返回，紧接着在 React 提交前触发回答快捷键，首轮无图，下一轮反而带上旧图。此为受控竞态，实机发生频率未知。建议让区域截图与发送共享同步附件状态，并在发送时消费一次。

  **复测**　区域截图正常发送、截图返回后在 React 提交前立即触发快捷键、截图并处理三条路径，首轮均只携带对应图片，下一轮均为空。

- [x] **3 · 通过 · 禁用截图范围**

  禁止截图数据范围后提问，确认模型请求不包含图片，界面解释限制原因。

  **复测**　禁用 screenshots 且未启用本地回退，视觉调用 0 次，聊天发送 1 次且图片数为 0。屏幕服务返回 scope_blocked，悬浮窗显示「截图权限已禁用」。

- [x] **4 · 通过 · 视觉能力与提示**

  使用无视觉能力的模型和可用视觉模型各试一次，核对实际请求与图片使用提示一致。

  **复测**　无视觉提供方且当前模型不支持图片时，视觉和聊天发送均为 0，界面显示「未配置视觉服务」。启用模拟视觉提供方且模型支持图片后，视觉调用 1 次，聊天请求带 1 张图，界面显示「已使用视觉输入」。未覆盖提供方与当前模型能力不一致的组合。
