import { normalizeMeetingActionItems } from '../shared/meetingActionItems';
// MeetingPersistence.ts
// Handles meeting lifecycle: stop, save, and recovery.
// Extracted from IntelligenceManager to decouple DB operations from LLM orchestration.

import { SessionTracker, TranscriptSegment } from './SessionTracker';
import { LLMHelper } from './LLMHelper';
import { DatabaseManager, Meeting, type PostCallInputs } from './db/DatabaseManager';
import type { MeetingSummaryRetryResult } from '../shared/meetingEdits';
import { GROQ_TITLE_PROMPT, GROQ_SUMMARY_JSON_PROMPT } from './llm';
import { QCLOUD_MEETING_TITLE_OUTPUT_TOKENS } from './llm/QCloudLlmConstants';
import { buildPostCallEnhancements, type PostCallEnhancements } from './services/post-call/PostCallWorkflow';
import { generateFullTranscriptSummary, type PostCallSummaryData } from './services/post-call/PostCallSummaryGenerator';
import { generatePostCallLlmEnhancements } from './services/post-call/PostCallLlmEnhancements';
import { buildDynamicActionArtifacts } from './services/dynamic-actions/DynamicActionArtifacts';
import { telemetryService } from './services/telemetry/TelemetryService';
import type { ProviderDataScopePolicy } from './llm/ProviderRouter';
import { redactForLog } from './utils/redactForLog';
import { resolveEffectiveSpeaker, speakerIdentityPromptLabel } from '../shared/speakerIdentity';
const crypto = require('crypto');

const DEFAULT_MEETING_TITLE = '会议纪要';
const MAX_MEETING_TITLE_CHARS = 32;

function looksLikeSummaryBody(text: string): boolean {
    return /(^|\n)\s*#{1,6}\s|\n\s*(?:[-*]|\d+\.|[一二三四五六七八九十]+[、.])\s|关键行动项|后续里程碑|核心需求拆解|行动项|会议就到这里|感谢各位|输出《|准确率≥|####/i.test(text);
}

function compactMeetingTitle(text: string): string {
    return text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^[#>*\-\s]+/gm, '')
        .replace(/\*\*/g, '')
        .replace(/["'“”‘’`]/g, '')
        .replace(/\s+/g, ' ')
        .replace(/[。；;，,：:、\-\s]+$/g, '')
        .trim();
}

function fallbackTitleFromContext(context: string): string {
    const compact = compactMeetingTitle(context);
    if (!compact) return DEFAULT_MEETING_TITLE;

    const match = compact.match(/(?:围绕|关于|讨论|推进|确认|梳理)([^。；;，,]{2,24})/);
    if (match?.[1]) return compactMeetingTitle(match[1]).slice(0, MAX_MEETING_TITLE_CHARS) || DEFAULT_MEETING_TITLE;

    return compact.slice(0, MAX_MEETING_TITLE_CHARS) || DEFAULT_MEETING_TITLE;
}

function sanitizeGeneratedMeetingTitle(rawTitle: string | null | undefined, context: string): string {
    const raw = (rawTitle ?? '').trim();
    if (!raw) return fallbackTitleFromContext(context);

    if (looksLikeSummaryBody(raw)) return fallbackTitleFromContext(context);

    const firstUsefulLine = raw
        .split(/\r?\n/)
        .map(compactMeetingTitle)
        .find((line) => line.length > 0) ?? '';
    if (!firstUsefulLine) return fallbackTitleFromContext(context);

    const title = firstUsefulLine.slice(0, MAX_MEETING_TITLE_CHARS).trim();
    return title || fallbackTitleFromContext(context);
}

export class MeetingPersistence {
    private session: SessionTracker;
    private llmHelper: LLMHelper;
    private readonly summaryRetries = new Set<string>();

    constructor(session: SessionTracker, llmHelper: LLMHelper) {
        this.session = session;
        this.llmHelper = llmHelper;
    }

    /**
     * Stops the meeting immediately, snapshots data, and triggers background processing.
     * Returns immediately so UI can switch.
     */
    public async stopMeeting(): Promise<string | null> {
        console.log('[MeetingPersistence] Stopping meeting and queueing save...');

        // 0. Force-save any pending interim transcript
        this.session.flushInterimTranscript();

        // 1. Snapshot valid data BEFORE resetting
        const durationMs = Date.now() - this.session.getSessionStartTime();
        if (durationMs < 1000) {
            console.log("Meeting too short, ignoring.");
            this.session.reset();
            return null;
        }

        // Phase 9 — privacy gate: 'never' retention or per-meeting do-not-persist
        // skips persistence entirely. We still emit telemetry (sanitized) so
        // usage analytics work, but NO transcript / NO summary / NO DB row.
        let doNotPersist = false;
        try {
            const { SettingsManager } = require('./services/SettingsManager');
            const retention = SettingsManager.getInstance().get('meetingRetention');
            if (retention === 'never') doNotPersist = true;
            // Per-meeting toggle is read from SessionTracker meeting metadata
            // (e.g. set via the renderer "Do not persist this meeting" toggle).
            const meta = this.session.getMeetingMetadata?.();
            if (meta && (meta as any).doNotPersist === true) doNotPersist = true;
        } catch (err) {
            console.error('[MeetingPersistence] Failed to read retention settings, defaulting to discard for safety:', err);
            doNotPersist = true; // Fail-secure fallback
        }
        if (doNotPersist) {
            console.log('[MeetingPersistence] doNotPersist set — skipping save (no DB row, no summary).');
            try {
                const { telemetryService } = require('./services/telemetry/TelemetryService');
                telemetryService.track({
                    name: 'meeting_stop',
                    properties: { persisted: false, reason: 'do_not_persist', durationMs },
                });
            } catch { /* non-fatal */ }
            this.session.reset();
            return null;
        }

        const snapshot = {
            transcript: [...this.session.getFullTranscript()],
            usage: [...this.session.getFullUsage()],
            startTime: this.session.getSessionStartTime(),
            durationMs: durationMs,
        };

        // BUG-04 fix: snapshot metadata BEFORE reset() clears it so the
        // background processAndSaveMeeting worker receives the calendar info.
        const metadataSnapshot = this.session.getMeetingMetadata();

        // BUG-MODE-BLEEDING fix: snapshot the active mode BEFORE reset() so the
        // background processAndSaveMeeting worker uses the correct mode's note
        // sections even if the user switches modes before async processing completes.
        let modeSnapshot: PostCallInputs['mode'] = null;
        try {
            const { ModesManager } = require('./services/ModesManager');
            const activeMode = ModesManager.getInstance().getActiveMode();
            if (activeMode) {
                modeSnapshot = { id: activeMode.id, name: activeMode.name, templateType: activeMode.templateType };
                console.log(`[MeetingPersistence] Mode snapshot captured: "${activeMode.name}" (${activeMode.templateType})`);
            }
        } catch (modeErr: any) {
            console.warn('[MeetingPersistence] Failed to capture mode snapshot:', modeErr?.message);
        }

        const history = this.session.getFullUsage('history');
        // Retry a failed insert under the same ID until SessionTracker resets.
        const meetingId = history.some(item => item.metadata?.source === 'realtime_reply')
            ? this.session.getSessionGeneration() : crypto.randomUUID();

        // 4. Initial Save (Placeholder)
        const minutes = Math.floor(durationMs / 60000);
        const seconds = ((durationMs % 60000) / 1000).toFixed(0);
        const durationStr = `${minutes}:${Number(seconds) < 10 ? '0' : ''}${seconds}`;

        const placeholder: Meeting = {
            id: meetingId,
            title: "Processing...",
            date: new Date().toISOString(),
            duration: durationStr,
            summary: "Generating summary...",
            detailedSummary: { actionItems: [], keyPoints: [] },
            transcript: snapshot.transcript,
            usage: history,
            isProcessed: false,
            calendarEventId: metadataSnapshot?.calendarEventId,
            source: metadataSnapshot?.source ?? 'manual',
        };

        // The placeholder is the durable recovery copy. Never clear the only
        // in-memory transcript or start remote processing before this commits.
        DatabaseManager.getInstance().saveMeeting(placeholder, snapshot.startTime, durationMs, {
            mode: modeSnapshot,
            dynamicActionArtifacts: buildDynamicActionArtifacts({
                actions: buildDynamicActionArtifactActionsFromUsage(snapshot.usage),
                usage: snapshot.usage,
            }),
        });
        this.session.reset();

        try {
            const wins = require('electron').BrowserWindow.getAllWindows();
            wins.forEach((w: any) => w.webContents.send('meetings-updated'));
        } catch {
            console.error('[MeetingPersistence] Failed to notify windows after saving meeting');
        }

        this.processAndSaveMeeting(snapshot, meetingId, metadataSnapshot, modeSnapshot).catch(err => {
            console.error('[MeetingPersistence] Background processing failed:', err);
        });

        return meetingId;
    }

    /**
     * Heavy lifting: LLM Title, Summary, and DB Write
     */
    public async retryMeetingSummary(meetingId: string): Promise<MeetingSummaryRetryResult> {
        if (this.summaryRetries.has(meetingId)) return { ok: false, error: 'in_progress' };
        this.summaryRetries.add(meetingId);
        try {
            return await this.processAndSaveMeeting(null, meetingId);
        } catch (error) {
            console.error('[MeetingPersistence] Failed to retry summary:', redactForLog([error]));
            return { ok: false, error: 'save_failed' };
        } finally {
            this.summaryRetries.delete(meetingId);
        }
    }

    private async processAndSaveMeeting(
        data: { usage: any[]; durationMs: number } | null,
        meetingId: string,
        // BUG-04 fix: accept metadata snapshot so calendar info is not lost after session.reset()
        metadata?: { title?: string; calendarEventId?: string; source?: 'manual' | 'calendar' } | null,
        // BUG-MODE-BLEEDING fix: accept mode snapshot so async summary uses the mode that was
        // active when meeting stopped, not whatever mode is active when async processing runs.
        modeSnapshot?: PostCallInputs['mode']
    ): Promise<MeetingSummaryRetryResult> {
        const retry = data === null;
        const db = DatabaseManager.getInstance();
        const saved = db.getMeetingDetails(meetingId, { includePostCallInputs: true });
        if (!saved) return { ok: false, error: 'not_found' };
        if (retry && (!saved.isProcessed || saved.detailedSummary?.generationStatus !== 'failed')) {
            return { ok: false, error: 'not_retryable' };
        }
        if (saved.postCallInputs) modeSnapshot = saved.postCallInputs.mode;
        const sourceRevision = saved.editState?.transcriptRevision ?? 0;
        const latestTranscript = (saved.transcript ?? []) as TranscriptSegment[];
        const analysisTranscript = latestTranscript.map(segment => ({ ...segment, speaker: resolveEffectiveSpeaker(segment) }));
        const hasSummarizableTranscript = analysisTranscript.length > 2;
        if (retry && (!hasSummarizableTranscript || !analysisTranscript.some(segment => segment.text.trim()))) {
            return { ok: false, error: 'transcript_too_short' };
        }
        const context = analysisTranscript.map(segment => `[${speakerIdentityPromptLabel(segment)}]: ${segment.text}`).join('\n');
        const [savedMinutes, savedSeconds] = saved.duration.split(':').map(Number);
        const durationMs = data?.durationMs ?? ((savedMinutes || 0) * 60 + (savedSeconds || 0)) * 1000;
        // Local card previews may contain transcript excerpts. Keep them out of summary retries.
        const usage = (data?.usage ?? saved.usage ?? []).filter(item =>
            !item.card && item.metadata?.source !== 'realtime_reply');
        let title = retry ? saved.title : "Untitled Session";
        let titleGeneration: Promise<string> | null = null;
        let summaryData: PostCallSummaryData = { actionItems: [], keyPoints: [], decisions: [], openQuestions: [] };
        // Phase 6 — post_call_summary lifecycle telemetry. Wrapped in try/catch
        // around track calls so a telemetry sink fault never breaks persistence.
        const _postCallStart = Date.now();
        try {
            telemetryService.track({
                name: 'post_call_summary_started',
                modeId: modeSnapshot?.id,
                properties: {
                    modeTemplateType: modeSnapshot?.templateType,
                    transcriptSegmentCount: analysisTranscript.length,
                    durationMs,
                },
            });
        } catch { /* non-fatal */ }

        // Use passed-in metadata snapshot (NOT this.session.getMeetingMetadata() which is already cleared)
        let calendarEventId: string | undefined;
        let source: 'manual' | 'calendar' = 'manual';

        if (metadata) {
            if (metadata.title) title = metadata.title;
            if (metadata.calendarEventId) calendarEventId = metadata.calendarEventId;
            if (metadata.source) source = metadata.source;
        }

        try {
            // Generate Title (only if not set by calendar)
            if (!retry && hasSummarizableTranscript && !metadata?.title) {
                const titlePrompt = `为这次会议生成一个简洁的中文标题，长度为 3 到 8 个中文词。只输出标题文本，不要解释，不要引号，不要 markdown，不要包含任何中英文标点符号。`;
                const groqTitlePrompt = GROQ_TITLE_PROMPT;

                titleGeneration = this.llmHelper.generateMeetingSummary(
                        titlePrompt,
                        context.substring(0, 5000),
                        groqTitlePrompt,
                        { maxOutputTokens: QCLOUD_MEETING_TITLE_OUTPUT_TOKENS },
                    )
                    .then((generatedTitle) => sanitizeGeneratedMeetingTitle(generatedTitle, context))
                    .catch((error) => {
                        console.warn('[MeetingPersistence] Title generation failed; continuing with fallback title', {
                            errorName: error instanceof Error ? error.name : 'UnknownError',
                        });
                        return title;
                    });
            }

            // Load template note sections for the mode that was active when meeting stopped.
            // BUG-MODE-BLEEDING fix: use the snapshotted mode, not getActiveMode() which may
            // return a different mode if the user switched modes before async processing completed.
            let modeNoteSections: Array<{ title: string; description: string }> = [];
            let modeContextBlock = '';
            try {
                const { ModesManager, TEMPLATE_NOTE_SECTIONS } = require('./services/ModesManager');
                const modesMgr = ModesManager.getInstance();

                const targetModeId = modeSnapshot?.id
                    ?? (retry || saved.postCallInputs ? undefined : modesMgr.getActiveMode()?.id);
                if (!targetModeId) {
                    console.log('[MeetingPersistence] No mode active — using generic summary.');
                } else {
                    // Get the mode's templateType from snapshot or look it up
                    const templateType = modeSnapshot?.templateType ?? modesMgr.getModes().find((m: { id: string; templateType?: string }) => m.id === targetModeId)?.templateType;
                    const modeName = modeSnapshot?.name ?? modesMgr.getModes().find((m: { id: string; name?: string }) => m.id === targetModeId)?.name ?? 'Unknown';

                    // Prefer user's customized DB sections; fall back to canonical template
                    const dbSections: Array<{ title: string; description: string }> = modesMgr.getNoteSections(targetModeId);
                    modeNoteSections = dbSections.length > 0
                        ? dbSections
                        : (templateType ? (TEMPLATE_NOTE_SECTIONS[templateType as keyof typeof TEMPLATE_NOTE_SECTIONS] ?? []) : []);
                    console.log(`[MeetingPersistence] Summary mode: "${modeName}" (${templateType}), sections: ${modeNoteSections.length} (${dbSections.length > 0 ? 'custom DB' : 'canonical template'})`);

                    // Build the summary-safe mode context block.
                    // Phase 6 — never inject raw reference-file bodies into post-call summary
                    // prompts. Use ModesManager.buildSummarySafeModeContextBlock(), which keeps
                    // the mode's customContext (trusted, low-token) and only adds retrieved
                    // reference snippets. Honors the providerDataScopes policy:
                    //   - `post_call_summary === false` → no mode context at all
                    //   - `reference_files === false`   → customContext only, no retrieved snippets
                    if (modeSnapshot) {
                        let scopePolicy: ProviderDataScopePolicy | undefined = undefined;
                        try {
                            const { SettingsManager } = require('./services/SettingsManager');
                            scopePolicy = SettingsManager.getInstance().get('providerDataScopes');
                        } catch { /* non-fatal */ }
                        const summaryAllowed = scopePolicy?.post_call_summary !== false;
                        const referenceSnippetsAllowed = scopePolicy?.reference_files !== false;

                        if (summaryAllowed) {
                            const transcriptHint = context.substring(0, 4000);
                            modeContextBlock = modesMgr.buildSummarySafeModeContextBlock(modeSnapshot.id, {
                                query: 'meeting summary',
                                transcript: transcriptHint,
                                tokenBudget: 1200,
                                includeReferenceSnippets: referenceSnippetsAllowed,
                            }) || '';
                        } else {
                            console.warn('[ScopeFallback] post_call_summary denied for cloud; routing to Ollama');
                            modeContextBlock = '';
                        }
                    }
                }
            } catch (modeErr: any) {
                console.warn('[MeetingPersistence] Failed to load mode sections:', modeErr?.message);
            }

            // Generate Structured Summary
            if (hasSummarizableTranscript) {
                const baseRules = `规则：
- 音源通道不代表人物身份。未知身份或说话人编号发言中的“我来做”等承诺，负责人必须待确认，不得归给用户；原话明确提到姓名可按内容提取。
- 只基于会议中实际出现的信息总结，不编造未提到的事实、数字、结论、责任人或上下文。
- 对 ASR 转写中的口误、重复话术、语气词、停顿词和明显错别字，应结合上下文自动完成语义纠错和信息降噪。
- 对明显同音误识别、拼写错误和常见中英文术语识别错误可做语义纠正；金额、日期、比例、数量、公司名、人名、系统名、合同条款等高风险信息必须保持谨慎，只有上下文高度明确时才可规范化。
- 将同一主题下分散在不同时间点、不同发言中的信息进行语义合并，避免按时间顺序机械复述。
- 当观点、承诺、异议、决策或行动项依赖具体发言人时，应保留发言人、角色或可识别称谓；如果发言人不明确，不要猜测。
- 优先保留金额、比例、数量、日期、周期、截止时间、版本、系统名称、客户名称等硬性指标；不得自行补全缺失数值。
- 可以提炼会议中明确或高度确定的隐含行动项，但不能把泛泛的“后面看看”“再确认一下”“有机会聊”自动写成行动项。
- 行动项必须体现后续要完成的具体动作或交付物；单纯的问题、观点、背景同步或泛泛意向不得写入 actionItems，应放入 openQuestions、keyPoints 或对应分区。
- 行动项应尽量包含执行人、动作、交付物、时间点或验证方式；缺失关键信息时，放入待确认事项，而不是强行补全。
- 决策项必须是会议中已确认、已同意、已选定、已否定或已批准的事项；讨论中的建议、假设、倾向和待评估方案不得写成决策。
- 对仅用于同步背景、项目状态、行业信息或通知的内容，归入 keyPoints 或对应分区；不要强行生成行动项。
- 保留业务事实、客户诉求、约束条件、风险、异议、决策、行动项和待确认问题。
- 不解释或定义会议中提到的概念、系统、缩写或行业术语，除非会议中有人明确解释过。
- 不使用“会议涵盖了”“讨论了各种”“大家围绕”等空泛套话。
- 不提及转录、AI、模型或摘要生成过程。
- 不输出英文标题或英文模板句，除非会议原文中的专有名词必须保留。
- 语气像一位资深产品经理写给内部团队的会议笔记。

风格：
- 使用简体中文。
- 专业、严谨、客观、商业化，便于快速浏览。
- 每条 bullet 只表达一个具体事实、结论、风险或动作。
- bullet 要短，不使用子 bullet。
- 优先写具体信息，避免抽象概括。`;

                let groqSummaryPrompt: string;

                if (modeNoteSections.length > 0) {
                    console.log('[MeetingPersistence] Using mode-specific prompt with sections:', modeNoteSections.map(s => s.title));
                    groqSummaryPrompt = GROQ_SUMMARY_JSON_PROMPT;
                } else {
                    groqSummaryPrompt = GROQ_SUMMARY_JSON_PROMPT;
                }

                summaryData = await generateFullTranscriptSummary({
                    llmHelper: this.llmHelper,
                    transcript: analysisTranscript,
                    context,
                    modeTemplateType: modeSnapshot?.templateType,
                    modeNoteSections,
                    modeContextBlock,
                    baseRules,
                    groqSummaryPrompt,
                });
            } else {
                console.log("Transcript too short for summary generation.");
            }

            if (retry && summaryData.generationStatus !== 'success') return { ok: false, error: 'generation_failed' };
            const dynamicActionArtifacts = saved.postCallInputs?.dynamicActionArtifacts ?? buildDynamicActionArtifacts({
                actions: buildDynamicActionArtifactActionsFromUsage(usage),
                usage,
            });

            const deterministicPostCall = buildPostCallEnhancements({
                transcript: analysisTranscript,
                modeTemplateType: modeSnapshot?.templateType,
                summaryData,
                dynamicActionArtifacts,
            });
            if (retry && !saved.postCallInputs) {
                const previous = saved.detailedSummary as Partial<PostCallEnhancements> | undefined;
                for (const field of [
                    'acceptedActionItems', 'acceptedDecisionRecords', 'acceptedBlockerRecords',
                    'acceptedCapabilityFitRecords', 'acceptedFdeRecords', 'acceptedRecruitingRecords',
                ] as const) {
                    if (Array.isArray(previous?.[field])) {
                        Object.assign(deterministicPostCall, { [field]: previous[field] });
                    }
                }
            }
            const llmEnhancements = hasSummarizableTranscript
                ? await generatePostCallLlmEnhancements({
                    llmHelper: this.llmHelper,
                    transcript: analysisTranscript,
                    modeTemplateType: modeSnapshot?.templateType,
                    summaryData,
                    deterministicEnhancements: deterministicPostCall,
                })
                : { coachingInsights: [], followUpDraft: '' };

            summaryData = {
                ...summaryData,
                ...deterministicPostCall,
                ...llmEnhancements,
            };
            if (titleGeneration) title = await titleGeneration;
        } catch (e) {
            console.error('[MeetingPersistence] Error generating meeting metadata:', redactForLog([e]));
            if (retry) return { ok: false, error: 'generation_failed' };
            if (titleGeneration) title = await titleGeneration;
        }

        try {
            const minutes = Math.floor(durationMs / 60000);
            const seconds = ((durationMs % 60000) / 1000).toFixed(0);
            const durationStr = `${minutes}:${Number(seconds) < 10 ? '0' : ''}${seconds}`;

            const meetingData: Meeting = {
                id: meetingId,
                title: title,
                date: new Date().toISOString(),
                duration: durationStr,
                summary: retry ? saved.summary : "See detailed summary",
                detailedSummary: normalizeMeetingActionItems(retry ? { ...summaryData, sections: summaryData.sections ?? [] } : summaryData),
                transcript: latestTranscript,
                usage,
                calendarEventId: calendarEventId,
                source: source,
                isProcessed: true
            };

            if (!db.mergeGeneratedMeetingResult(meetingData, sourceRevision, retry)) {
                if (retry) {
                    const latest = db.getMeetingDetails(meetingId);
                    if (!latest) return { ok: false, error: 'not_found' };
                    if ((latest.editState?.transcriptRevision ?? 0) !== sourceRevision) {
                        return { ok: false, error: 'transcript_changed' };
                    }
                    if (latest.detailedSummary?.generationStatus !== 'failed') return { ok: false, error: 'not_retryable' };
                }
                return { ok: false, error: 'save_failed' };
            }

            // Metadata was already snapshotted before session.reset() — nothing to clear here.

            // Notify Frontend to refresh list
            try {
                const wins = require('electron').BrowserWindow.getAllWindows();
                wins.forEach((w: any) => w.webContents.send('meetings-updated'));
            } catch {
                console.error('[MeetingPersistence] Failed to notify windows after updating summary');
            }

            // Phase 6 — post_call_summary lifecycle (no transcript / no summary text).
            try {
                const enhancements = (summaryData as any) || {};
                const summaryGenerationFailed = summaryData.generationStatus === 'failed';
                telemetryService.track({
                    name: summaryGenerationFailed ? 'post_call_summary_failed' : 'post_call_summary_completed',
                    modeId: modeSnapshot?.id,
                    durationMs: Date.now() - _postCallStart,
                    properties: summaryGenerationFailed
                        ? {
                            modeTemplateType: modeSnapshot?.templateType,
                            failureStage: 'generation',
                        }
                        : {
                            modeTemplateType: modeSnapshot?.templateType,
                            actionItemCount: Array.isArray(enhancements.actionItemsStructured) ? enhancements.actionItemsStructured.length : 0,
                            coachingInsightCount: Array.isArray(enhancements.coachingInsights) ? enhancements.coachingInsights.length : 0,
                            sectionsCount: Array.isArray(enhancements.sections) ? enhancements.sections.length : 0,
                        },
                });
            } catch { /* non-fatal */ }
            return { ok: true };

        } catch (error) {
            console.error('[MeetingPersistence] Failed to save meeting:', redactForLog([error]));
            try {
                telemetryService.track({
                    name: 'post_call_summary_failed',
                    modeId: modeSnapshot?.id,
                    durationMs: Date.now() - _postCallStart,
                    properties: {
                        failureStage: 'persistence',
                        errorClass: (error as Error)?.constructor?.name ?? 'Unknown',
                    },
                });
            } catch { /* non-fatal */ }
            return { ok: false, error: 'save_failed' };
        }
    }

    /**
     * Recover meetings that were started but not fully processed (e.g. app crash)
     */
    public async recoverUnprocessedMeetings(): Promise<void> {
        console.log('[MeetingPersistence] Checking for unprocessed meetings...');
        const db = DatabaseManager.getInstance();
        const unprocessed = db.getUnprocessedMeetings();

        if (unprocessed.length === 0) {
            console.log('[MeetingPersistence] No unprocessed meetings found.');
            return;
        }

        console.log(`[MeetingPersistence] Found ${unprocessed.length} unprocessed meetings. recovering...`);

        for (const m of unprocessed) {
            try {
                const details = db.getMeetingDetails(m.id);
                if (!details) continue;

                console.log(`[MeetingPersistence] Recovering meeting ${m.id}...`);

                const parts = (details.duration || '0:00').split(':');
                // EC-07 fix: guard against malformed duration strings (e.g. corrupted DB row)
                const mins = parseInt(parts[0]) || 0;
                const secs = parseInt(parts[1]) || 0;
                const durationMs = ((mins * 60) + secs) * 1000;
                await this.processAndSaveMeeting({ usage: details.usage ?? [], durationMs }, m.id);
                console.log(`[MeetingPersistence] Recovered meeting ${m.id}`);

            } catch (e) {
                console.error(`[MeetingPersistence] Failed to recover meeting ${m.id}`, e);
            }
        }
    }
}

export function buildDynamicActionArtifactActionsFromUsage(usage: any[]): Array<{
    id: string;
    parentActionId?: string;
    sourceIntent?: string;
    modeTemplateType: string;
    type: string;
    productContract: { outputType: any };
    status: string;
    createdAt: number;
    latestTurn?: string;
    retrievalQuery?: string;
    triggerSource?: 'manual' | 'auto_countdown';
}> {
    const actionsById = new Map<string, {
        id: string;
        parentActionId?: string;
        sourceIntent?: string;
        modeTemplateType: string;
        type: string;
        productContract: { outputType: any };
        status: string;
        createdAt: number;
        latestTurn?: string;
        retrievalQuery?: string;
        triggerSource?: 'manual' | 'auto_countdown';
    }>();

    for (const item of usage) {
        const metadata = item?.metadata;
        if (!metadata || typeof metadata !== 'object') continue;

        if (metadata.source !== 'dynamic_action') continue;

        const actionId = typeof metadata.actionId === 'string' ? metadata.actionId.trim() : '';
        const modeTemplateType = typeof metadata.modeTemplateType === 'string' ? metadata.modeTemplateType.trim() : '';
        const actionType = typeof metadata.actionType === 'string'
            ? metadata.actionType.trim()
            : '';
        const outputType = typeof metadata.outputType === 'string' ? metadata.outputType.trim() : '';
        const parentActionId = typeof metadata.parentActionId === 'string' ? metadata.parentActionId.trim() : '';
        const sourceIntent = typeof metadata.sourceIntent === 'string' ? metadata.sourceIntent.trim() : '';
        const createdAt = typeof item?.timestamp === 'number' ? item.timestamp : 0;
        const generationStatus = normalizeDynamicActionGenerationStatus(item);
        const triggerSource = normalizeDynamicActionTriggerSource(metadata.triggerSource);

        if (!actionId || !actionType || !outputType) continue;

        const latestTurn =
            typeof metadata.latestTurn === 'string'
                ? metadata.latestTurn
                : typeof item?.question === 'string'
                    ? item.question
                    : undefined;
        const retrievalQuery =
            typeof metadata.retrievalQuery === 'string'
                ? metadata.retrievalQuery
                : typeof item?.question === 'string'
                    ? item.question
                    : undefined;
        const existing = actionsById.get(actionId);
        if (!existing) {
            actionsById.set(actionId, {
                id: actionId,
                ...(parentActionId ? { parentActionId } : {}),
                ...(sourceIntent ? { sourceIntent } : {}),
                modeTemplateType,
                type: actionType,
                productContract: { outputType },
                status: generationStatus,
                createdAt,
                latestTurn,
                retrievalQuery,
                ...(triggerSource ? { triggerSource } : {}),
            });
            continue;
        }

        if (dynamicActionStatusPriority(generationStatus) > dynamicActionStatusPriority(existing.status)) {
            existing.status = generationStatus;
        }
        if (!existing.modeTemplateType && modeTemplateType) existing.modeTemplateType = modeTemplateType;
        if (!existing.type && actionType) existing.type = actionType;
        if (!existing.parentActionId && parentActionId) existing.parentActionId = parentActionId;
        if (!existing.sourceIntent && sourceIntent) existing.sourceIntent = sourceIntent;
        if (!existing.productContract?.outputType && outputType) existing.productContract = { outputType };
        if ((!existing.createdAt || createdAt < existing.createdAt) && createdAt > 0) existing.createdAt = createdAt;
        if (!existing.latestTurn && latestTurn) existing.latestTurn = latestTurn;
        if (!existing.retrievalQuery && retrievalQuery) existing.retrievalQuery = retrievalQuery;
        if (!existing.triggerSource && triggerSource) existing.triggerSource = triggerSource;
    }

    return Array.from(actionsById.values());
}

function normalizeDynamicActionTriggerSource(value: unknown): 'manual' | 'auto_countdown' | undefined {
    return value === 'manual' || value === 'auto_countdown' ? value : undefined;
}

function normalizeDynamicActionGenerationStatus(item: any): 'accepted' | 'auto_generated' | 'generated_failed' | 'completed' {
    const status = typeof item?.metadata?.generationStatus === 'string'
        ? item.metadata.generationStatus.trim()
        : '';
    if (status === 'accepted' || status === 'auto_generated' || status === 'generated_failed' || status === 'completed') {
        return status;
    }
    const answer = item?.answer;
    if (typeof answer === 'string' && answer.trim()) return 'completed';
    if (Array.isArray(answer) && answer.some((part) => typeof part === 'string' && part.trim())) return 'completed';
    return 'accepted';
}

function dynamicActionStatusPriority(status: string): number {
    switch (status) {
        case 'completed':
            return 4;
        case 'generated_failed':
            return 3;
        case 'auto_generated':
            return 2;
        case 'accepted':
        default:
            return 1;
    }
}
