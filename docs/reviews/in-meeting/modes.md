# 场景化辅助模式审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。本次仅审查代码并运行已有定向测试，未修改功能代码。

## 已核对的行为

[模板清单](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/ModesManager.ts#L69-L77)包括通用、销售、FDE、招聘、团队会议、求职、技术面试和讲座。[切换活动模式](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/ModesManager.ts#L388-L405)按模式 ID 读取关键词，只有有效行为空时才使用模板默认值。

## 原地更换模板时可能沿用旧模式的意图词

[更新 IPC](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/ipcHandlers.ts#L5848-L5862)允许只传 templateType。[更新服务](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/ModesManager.ts#L368-L381)仅在显式提供 intentKeywords 时写入关键词。[数据库](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/db/DatabaseManager.ts#L2802-L2826)按原 ID 保留旧词。将已有销售模板改为讲座后，可能仍读出销售词。此路径与在两个独立模式之间切换不同，尚未确认设置界面是否开放原地更换模板。

**建议**　先明确是否允许修改已有模式的模板。若允许，迁移默认词并提示用户如何处理自定义词。若不允许，在更新入口拒绝该字段。

## 本地验证

```sh
node --test electron/services/__tests__/ModesSettingsSidebar.test.mjs
```

8 项通过，0 项失败，0 项跳过。覆盖模式初始化和设置入口，未覆盖保存后的分类与动作触发。这些测试未直接验证上述发现。

## 待验证清单

- [ ] 复制一份销售模式，只更新模板为讲座。重新读取模式并核对关键词与模板一致，或确认更新被明确拒绝。
- [ ] 在两份同模板模式中配置不同资料和意图词，来回切换并重启，核对各自配置独立。
- [ ] 逐一激活八种模板，核对名称、提示词及当前上下文。特别核对招聘方和求职者的回答视角。
- [ ] 在通用模式添加自定义意图词，验证识别、动作映射和卡片展示，再恢复默认并确认旧词失效。
