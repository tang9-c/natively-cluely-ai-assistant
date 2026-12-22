# CueUp 能力与差距复核

2026-12-22 · 包版本 2.7.33 · [代码基线 d2bcd78e](https://github.com/tang9-c/natively-cluely-ai-assistant/commit/d2bcd78e6d5f88d0bc36174cd0e6f505a831a452)

CueUp 已把手动会前准备、会中辅助、会后整理和文件导出串起来。当前最需要验证的是用户能否在不同设备上完整保存一场会议、追溯回答依据、纠正身份并得到可信的会后记录。

[2026-05-15 原始审计](https://github.com/tang9-c/natively-cluely-ai-assistant/blob/c0e216eba5570998cfe1d05d9cf348d547b4a57e/comparisonreport.md)保留原问题编号、Top 50、伪代码和当时的测试建议，便于对照[历史修复日志](docs/engineering/NATIVELY_CLUELY_PARITY_FIX_LOG.md)。[竞品调研](cluelyresearch.md)提供需求背景。本次复核限于本仓库，没有重新测试 Cluely 或核验其当前套餐、延迟和定价，无法据此给产品排名。

## 已接入的能力和边界

下表中的“已接入”表示有对应的代码路径。测试证据和实际设备验收分开记录。点击各项可查看主要实现。

| 环节 | 已接入的路径 | 使用边界或待验证项 |
|---|---|---|
| [会前准备](src/components/meeting-preparation/MeetingPreparationPage.tsx) | 语音或文字描述，确认六项信息，选择模式和可选历史会议，生成问题并检查资料 | 启动会议时应用确认的模式，准备结果不会直接注入会中回答。尚无自动日历简报的完整证据 |
| [采集与转写](electron/audio/sttRegistry.ts) | 麦克风和系统音频进入所选转写服务，支持本地 Whisper、SenseVoice 和云端路径 | 各服务的预览、定稿、断网与设备切换行为需分别验证 |
| [专名纠正](electron/audio/sensevoice/LocalSenseVoiceSTT.ts) | SenseVoice 在发出预览和定稿时读取词表配置并替换文本 | 旧实例词表问题已在 `4a12ae91` 修复。替换发生在识别之后，仍需测真实音频中的误替换和漏改 |
| [说话人归属](shared/speakerIdentity.ts) | 人工纠正优先，单一片段的有效本人匹配可标 ME，提供商编号可区分发言人 | 音源和编号不能直接确定姓名。低质量、短句、多人重叠时要允许身份未确认 |
| [声纹验证](electron/services/speaker/SpeakerVerificationAnnotator.ts) | 本地注册、重录、暂停及删除。单次验证默认等待 200 毫秒，[共享进程](electron/services/speaker/SpeakerEmbeddingExtractor.ts)另有 30 秒无响应保护 | 超时仍要交付转录。[REST](electron/audio/RestSTT.ts)会排除声纹配置变更前的过期匹配。需实测误接受、误拒绝和覆盖率 |
| [模式与提醒](electron/services/dynamic-actions/DynamicActionEngine.ts) | 模式定义、意图分类、机会检测、[动作卡片](src/components/dynamic-actions/DynamicActionBar.tsx)、接受与忽略 | 检测成功、用户愿意接受和生成结果可直接使用是三种不同指标 |
| [资料检索](electron/services/ModeContextRetriever.ts) | 由模式限定来源，支持混合检索及词法降级，相关片段进入上下文 | 召回不保证内容正确或仍有效。需要检查模式切换、过期资料和权限收紧 |
| [招聘](docs/plans/2026-11-21-recruiting-experience-probe.md) | 候选人经历追问、通用复盘、五种岗位模板。招聘上下文排除已分类的旧评分卡、评分标准及练习题 | 未分类文件仍可检索。岗位模板从导出菜单选择，评分和录用意见由人填写 |
| [屏幕理解](electron/services/screen/ScreenUnderstandingService.ts) | 视觉输入可进入[回答路径](electron/llm/WhatToAnswerLLM.ts) | 取决于权限、数据范围和模型能力。真实页面识别质量及失败恢复仍需测量 |
| [公司研究](electron/services/research/CompanyResearchEngine.ts) | 按配置使用联网研究和缓存 | 研究入口可联网，不能推断每条会中回答都会获取最新资料 |
| [业务系统](electron/services/business-system/BusinessSystemContextService.ts) | 经配置的 MCP 服务可提供只读事实 | 不承诺审批、删除、修改或 CRM 与 ATS 双向同步 |
| [模型路由](electron/llm/ProviderRouter.ts) | 根据能力、可用性和允许的数据范围选择提供商 | 分别检查转录、截图、资料、历史及会后摘要的授权和降级 |
| [会议保存](electron/MeetingPersistence.ts) | 保存转录后异步生成标题及摘要，摘要读取已保存转录，按有效身份组织内容 | 首次写入成功与摘要完成需分别验证。重试不应覆盖手工编辑 |
| [会后使用](src/components/MeetingDetails.tsx) | 查看与编辑记录，回看 AI 辅助记录，复制、导出 [Word](electron/services/MeetingDocxExportService.ts) 或[技能 Markdown](electron/services/TranscriptSkillExportService.ts) | 草稿与文件仍由用户决定如何发送。未发现完整的 Slack、飞书、Teams 直接分发流程 |
| [历史搜索](electron/rag/RAGManager.ts) | [搜索入口](src/components/TopSearchPill.tsx)与会议检索服务已接入 | 编辑、重建索引和删除后的结果一致性需单独核验 |
| [诊断](electron/services/telemetry/TelemetryService.ts) | 本地事件、诊断和[质量指标](electron/services/eval/) | 不能据此承诺远程运营面板、组织权限或团队共享知识库 |
| [凭据](electron/services/CredentialsManager.ts) | 文件按受限权限写入明文 JSON | 未采用 safeStorage 静态加密。[SEC-01](AGENTS.md) 是已接受的非阻塞风险，不能将文件扩展名当作加密依据 |
| [交付](.github/workflows/) | macOS arm64、macOS x64、Windows x64 有独立构建流程及[包检查](scripts/verify-packaged-release.mjs)和[运行时检查](scripts/smoke-packaged-runtime.mjs) | 仅手动触发。历史包验收不能代替本提交的安装、升级及真实设备验证 |

## 如何判断一项差距

1. **已有入口，质量待测。** 以“我来跟进”为例，先查身份是否可靠，再核对是否形成正确的负责人、事项和期限。未提供日期时应明确缺口。仅记录卡片弹出无法回答这些问题。
2. **路径受配置限制。** 用户拒绝发送参考资料时，需检查会中回答、词法降级、会后摘要三条路径。检索不到资料与模型忽略了已命中的资料要分开排查。
3. **尚无完整交付路径。** 直接分发、组织共享和企业系统写回需要明确接收者、授权、确认、失败重试和去重。当前复制、只读查询和本地导出不能满足这些要求。是否立项另行决定。

## 复核证据与限制

- 2026-12-22 使用本地源码运行销售、FDE、团队和招聘动作场景、会前准备、SenseVoice 和说话人身份解析共七个测试文件，71 项通过。场景预期、模拟服务和受控音频不能衡量用户接受率或跨设备准确率。
- 招聘资料验证使用内存 SQLite 和合成标记，覆盖混合检索的输入、词法降级、会后模式切换及禁用资料。没有向外部模型发送样本。详见[回归用例](electron/services/__tests__/ModesManager.comprehensive.test.mjs)。
- [2.7.14 质量基线](docs/testing/quality-release-baseline-2.7.14.md)、[V2.8 本地验收](docs/testing/v2.8-trusted-meeting-acceptance.md)与[设备清单](docs/testing/v2.8-device-acceptance-checklist.md)提供历史记录。本轮没有重跑真实设备、长会议、付费模型或安装包验收。

后续按[产品质量与上下文路线图](docs/engineering/CONTEXT_SYSTEM_ROADMAP.md)确定样本、指标和复核顺序。
