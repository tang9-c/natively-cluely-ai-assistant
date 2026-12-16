# 场景化辅助模式审查报告

审查基线为 [9917bc4b](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900)。以下初审记录描述基线行为。

## 修复和复测摘要

修复前通过 3 项，未通过 1 项。修复后 **4 项全部通过**。

更换模板时将未修改的默认意图词替换为新模板默认值。已有自定义词时，若没有明确提供替换词则拒绝切换，保留原配置。同模板编辑不重置关键词。

[回归用例](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/codex/review-meeting-modes/electron/services/__tests__/ModesManager.test.mjs)新增 2 项。使用 Electron Node 和临时加载器直接加载当前 TypeScript 源码，文件内 24 项测试全部通过。

## 初审时核对的行为

[模板清单](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/ModesManager.ts#L69-L77)包括通用、销售、FDE、招聘、团队会议、求职、技术面试和讲座。[切换活动模式](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/ModesManager.ts#L388-L405)按模式 ID 读取关键词，只有有效行为空时才使用模板默认值。

## 原地更换模板时可能沿用旧模式的意图词

[更新 IPC](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/ipcHandlers.ts#L5848-L5862)允许只传 templateType。[更新服务](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/services/ModesManager.ts#L368-L381)仅在显式提供 intentKeywords 时写入关键词。[数据库](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/9917bc4bacb69df76d7b840aeb6d2ac71b1f3900/electron/db/DatabaseManager.ts#L2802-L2826)按原 ID 保留旧词。将已有销售模板改为讲座后，可能仍读出销售词。此路径与在两个独立模式之间切换不同，尚未确认设置界面是否开放原地更换模板。

**建议**　先明确是否允许修改已有模式的模板。若允许，迁移默认词并提示用户如何处理自定义词。若不允许，在更新入口拒绝该字段。

## 初审时运行的已有测试

```sh
node --test electron/services/__tests__/ModesSettingsSidebar.test.mjs
```

8 项通过，0 项失败，0 项跳过。覆盖模式初始化和设置入口，未覆盖保存后的分类与动作触发。这些测试未直接验证上述发现。

## 2026-12-16 修复后逐项复测

使用项目数据库测试表结构和独立的临时 SQLite 文件。两个 Electron Node 进程先后打开同一文件。按模板核对注入模型的指令，未评估真实模型生成质量。

- [x] **1 · 通过 · 原地更换模板**

  复制一份销售模式，只更新模板为讲座。重新读取模式并核对关键词与模板一致，或确认更新被明确拒绝。

  **修复前**　创建销售测试副本，仅将 templateType 更新为 lecture。重新读取后模板已变为讲座，10 条销售意图完全保留，未换成讲座的 3 条默认意图。通过服务入口复现，未确认设置界面是否允许此操作。

  **复测**　测试副本从销售改为讲座后，重新读取仅有讲座的 3 条默认意图，原 10 条销售意图全部移除。另验证同模板编辑保留自定义词，跨模板未提供替换词时明确报错，显式提供后可切换。

- [x] **2 · 通过 · 同模板配置隔离**

  在两份同模板模式中配置不同资料和意图词，来回切换并重启，核对各自配置独立。

  **复测**　两个通用模式各设置独有关键词和参考文件。按 A、B、A 切换，结束进程后重新打开数据库并再次切换。6 次读取的活动名称、关键词、文件及上下文标记均与所选模式对应。

- [x] **3 · 通过 · 八种模板**

  逐一激活八种模板，核对名称、提示词及当前上下文。特别核对招聘方和求职者的回答视角。

  **复测**　逐一激活通用、销售、FDE、招聘、团队会议、求职、技术面试、讲座。8 个名称均匹配，提示词均非空且上下文包含当前标记。招聘提示要求从面试官观察者视角整理证据，求职提示要求用候选人第一人称回答。

- [x] **4 · 通过 · 自定义词到卡片**

  在通用模式添加自定义意图词，验证识别、动作映射和卡片展示，再恢复默认并确认旧词失效。

  **复测**　通用模式自定义词命中 mode_keyword，分类为 summary_probe，动作引擎产出 general_summarize。将该动作传入悬浮窗，显示 1 张卡片。恢复默认并清空前次卡片后，原句分类为 general，动作和卡片均为 0。
