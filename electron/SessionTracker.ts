import { randomUUID } from 'crypto';
import type { ShownReply } from './services/realtime-reply/RealtimeReplyEngine';
import type { Meeting, MeetingActionCard } from '../shared/meetingEdits';
import type { DynamicAction } from './services/dynamic-actions/DynamicAction';
// SessionTracker.ts
// Manages session state, transcript arrays, context windows, and epoch compaction.
// Extracted from IntelligenceManager to decouple state management from LLM orchestration.

import { RecapLLM } from './llm';
import { isVerboseLogging } from './verboseLog';
import { TranscriptSegmentCoalescer, joinTranscriptText } from './TranscriptSegmentCoalescer';
import type { SpeakerVerificationMetadata } from './services/speaker/speakerVerificationTypes';
import type { TranscriptEmotionDegree, TranscriptEmotionSource } from '../shared/senseVoiceEmotion';
import { speakerIdentityPromptLabel, resolveSpeakerIdentity, SPEAKER_ATTRIBUTION_RULES } from '../shared/speakerIdentity';
import type { SpeakerIdentityCorrection } from '../shared/speakerIdentity';

export interface TranscriptSegment {
    segmentId?: string;
    sessionGeneration?: string;
    editRevision?: number;
    marker?: string;
    speaker: string;
    speakerId?: string;
    speakerLabel?: string;
    providerSpeakerId?: string;
    diarizationProvider?: 'doubao-auc' | 'qcloud';
    text: string;
    timestamp: number;
    /** Timestamp of this final or revision, independent of the first fragment's speech time. */
    finalizedAt?: number;
    final: boolean;
    confidence?: number;
    startTimestampMs?: number;
    endTimestampMs?: number;
    emotion?: string;
    emotionSource?: TranscriptEmotionSource;
    emotionDegree?: TranscriptEmotionDegree;
    emotionScore?: number;
    emotionDegreeScore?: number;
    speakerVerification?: SpeakerVerificationMetadata;
    speakerIdentityCorrection?: SpeakerIdentityCorrection;
    coalescedFromCount?: number;
    coalescedProvider?: 'post_stt' | 'local_vad';
    rawSegmentIds?: string[];
}

export interface SuggestionTrigger {
    context: string;
    lastQuestion: string;
    confidence: number;
}

// Context item matching Swift ContextManager structure
export interface ContextItem {
    segmentId?: string;
    role: 'interviewer' | 'user' | 'assistant';
    text: string;
    timestamp: number;
    speakerId?: string;
    providerSpeakerId?: string;
    diarizationProvider?: 'doubao-auc' | 'qcloud';
    rawSegmentIds?: string[];
    coalescedFromCount?: number;
    speakerLabel?: string;
    emotion?: string;
    emotionSource?: TranscriptEmotionSource;
    speakerVerification?: SpeakerVerificationMetadata;
    speakerIdentityCorrection?: SpeakerIdentityCorrection;
}

export type SpeakerVerificationSessionOverrideAction = 'force_me' | 'force_not_me' | 'force_unknown' | 'clear';

export type SpeakerVerificationSessionOverride = import('../shared/transcriptIpc').SpeakerVerificationSessionOverride;

export interface AssistantResponse {
    text: string;
    timestamp: number;
    questionContext: string;
}

export function isInternalTranscriptPrompt(text: string): boolean {
    const trimmed = text.trim();
    return trimmed.startsWith("You are a real-time interview assistant") ||
        trimmed.startsWith("You are a helper") || trimmed.startsWith("CONTEXT:");
}

export class SessionTracker {
    // Context management (mirrors Swift ContextManager)
    private contextItems: ContextItem[] = [];
    private readonly contextWindowDuration: number = 120; // 120 seconds
    private readonly maxContextItems: number = 500;

    // Last assistant message for follow-up mode
    private lastAssistantMessage: string | null = null;

    // Temporal RAG: Track all assistant responses in session for anti-repetition
    private assistantResponseHistory: AssistantResponse[] = [];

    // Meeting metadata
    private currentMeetingMetadata: {
        doNotPersist?: boolean;
        title?: string;
        calendarEventId?: string;
        source?: 'manual' | 'calendar';
    } | null = null;

    // Full Session Tracking (Persisted)
    private fullTranscript: TranscriptSegment[] = [];
    // Meeting lifetime, including compacted turns and aliases of merged finals.
    private readonly removedRevisions = new Map<string, number>();
    private readonly finalRevisions = new Map<string, number>();
    // Keep merged fragments and their canonical revision for late edits after compaction.
    private readonly mergedParts = new Map<string, { parts: Map<string, string>; segment: TranscriptSegment }>();
    private readonly wholeCopies = new Map<string, string[]>();
    private fullUsage: any[] = []; // UsageInteraction
    private readonly shownReplies = new Map<string, NonNullable<Meeting['usage']>[number]>();
    private shownCards = new Map<string, {
        timestamp: number;
        expiresAt: number;
        question: string;
        answer?: string;
        card: MeetingActionCard;
    }>();
    private sessionGeneration = randomUUID();

    getSessionGeneration(): string { return this.sessionGeneration; }

    private sessionStartTime: number = Date.now();
    private readonly transcriptCoalescer = new TranscriptSegmentCoalescer();

    // Rolling summarization: epoch summaries preserve early context when arrays are compacted
    private static readonly MAX_EPOCH_SUMMARIES = 5;
    private transcriptEpochSummaries: string[] = [];
    private isCompacting: boolean = false;

    // Track interim interviewer segment
    private lastInterimInterviewer: TranscriptSegment | null = null;
    // Track interim user (mic) segment — mirrored path so stop-meeting can
    // promote the user's last unfinalized utterance to final instead of
    // silently dropping it. See flushInterimTranscript().
    private lastInterimUser: TranscriptSegment | null = null;
    private speakerVerificationOverrides = new Map<string, 'force_me' | 'force_not_me' | 'force_unknown'>();
    private speakerVerificationOverrideAliases = new Map<string, string>();

    // Detected coding question from transcript or screenshot extraction
    private detectedCodingQuestion: string | null = null;
    private codingQuestionSource: 'screenshot' | 'transcript' | null = null;
    private codingQuestionSetAt: number | null = null;

    // Rolling buffer for multi-segment interviewer question detection
    private recentInterviewerBuffer: { segmentId?: string; text: string; timestamp: number }[] = [];
    private static readonly INTERVIEWER_BUFFER_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
    // Screenshot-detected question stays sticky for 3 min before transcript can override
    private static readonly SCREENSHOT_STALE_MS = 3 * 60 * 1000;

    // Reference to RecapLLM for epoch summarization (injected later)
    private recapLLM: RecapLLM | null = null;

    // ============================================
    // Configuration
    // ============================================

    public setRecapLLM(recapLLM: RecapLLM | null): void {
        this.recapLLM = recapLLM;
    }

    private persistenceBlocked = false;
    private keepOriginals = false;

    retainOriginals(): void { this.keepOriginals = true; }

    canPersistMeeting(retention: unknown): boolean {
        // Undefined uses the application's default. Never re-enable writing partway through a meeting.
        if (this.currentMeetingMetadata?.doNotPersist || (retention !== undefined &&
            retention !== 'forever' && retention !== '7d' && retention !== '30d')) this.persistenceBlocked = true;
        return !this.persistenceBlocked;
    }

    public setMeetingMetadata(metadata: any): void {
        if (metadata?.doNotPersist) this.persistenceBlocked = true;
        this.currentMeetingMetadata = metadata;
    }

    public getMeetingMetadata() {
        return this.currentMeetingMetadata;
    }

    public clearMeetingMetadata(): void {
        this.currentMeetingMetadata = null;
    }

    // ============================================
    // Coding Question Tracking
    // ============================================

    /**
     * Set the current coding question.
     * Priority rules (avoids stale Q1 blocking Q2 detection in multi-question interviews):
     *  - Screenshot → always stored immediately (explicit user action via Solve)
     *  - Transcript → stored if nothing is known yet, OR if existing question is also from
     *    transcript (newer detection = newer question), OR if screenshot question is stale
     *    (> 3 min old — user likely moved to the next question)
     */
    setCodingQuestion(question: string, source: 'screenshot' | 'transcript'): void {
        const now = Date.now();
        const trimmed = question.trim();
        if (!trimmed) return;

        if (this.detectedCodingQuestion === null) {
            // Nothing stored — accept any source
            this.detectedCodingQuestion = trimmed;
            this.codingQuestionSource = source;
            this.codingQuestionSetAt = now;
            console.log(`[SessionTracker] Coding question stored`, { source, length: trimmed.length });
            return;
        }

        if (source === 'screenshot') {
            // Screenshot always updates immediately (explicit user Solve action)
            this.detectedCodingQuestion = trimmed;
            this.codingQuestionSource = source;
            this.codingQuestionSetAt = now;
            console.log(`[SessionTracker] Coding question updated via screenshot`, { length: trimmed.length });
            return;
        }

        // source === 'transcript'
        const isStale = this.codingQuestionSetAt !== null
            && (now - this.codingQuestionSetAt) > SessionTracker.SCREENSHOT_STALE_MS;
        const canOverride = this.codingQuestionSource === 'transcript' || isStale;

        if (canOverride) {
            this.detectedCodingQuestion = trimmed;
            this.codingQuestionSource = source;
            this.codingQuestionSetAt = now;
            console.log(`[SessionTracker] Coding question updated via transcript`, { source: this.codingQuestionSource, stale: isStale, length: trimmed.length });
        } else {
            console.log(`[SessionTracker] Transcript question ignored — screenshot question is recent (< ${SessionTracker.SCREENSHOT_STALE_MS / 1000}s)`);
        }
    }

    getDetectedCodingQuestion(): { question: string | null; source: 'screenshot' | 'transcript' | null } {
        return { question: this.detectedCodingQuestion, source: this.codingQuestionSource };
    }

    clearCodingQuestion(): void {
        this.detectedCodingQuestion = null;
        this.codingQuestionSource = null;
        this.codingQuestionSetAt = null;
        this.recentInterviewerBuffer = [];
    }

    /**
     * Clear all mode-specific transient context.
     * Called when the user switches modes mid-meeting to prevent the old mode's
     * context (Interviewer Q's, JD context, assistant responses, etc.) from
     * bleeding into the new mode's responses.
     */
    clearSessionContext(): void {
        this.contextItems = [];
        this.detectedCodingQuestion = null;
        this.codingQuestionSource = null;
        this.codingQuestionSetAt = null;
        this.recentInterviewerBuffer = [];
        this.lastAssistantMessage = null;
        this.assistantResponseHistory = [];
        this.lastInterimInterviewer = null;
        this.lastInterimUser = null;
        console.log('[SessionTracker] Mode-specific session context cleared');
    }

    /**
     * Heuristic to decide if an interviewer statement looks like a coding question.
     * Requires ≥2 of the signal patterns and minimum length to avoid false positives
     * on casual conversation ("can you implement X?" → yes, "sounds good!" → no).
     */
    private looksLikeCodingQuestion(text: string): boolean {
        if (text.length < 50) return false;
        const patterns = [
            /\b(implement|write|code|solve|design|build|create)\b/i,
            /\b(given\s+(an?|the)\s+(array|string|list|tree|graph|matrix|number|integer|node|linked list|stack|queue|heap))\b/i,
            /\b(return|find\s+(all|the|a|any)|count|check\s+if|determine|calculate|maximize|minimize|sort)\b/i,
            /\b(function|method|algorithm|data structure|class)\b/i,
            /\b(O\(n\)|time complexity|space complexity|optimal|efficient|brute force)\b/i,
            /\b(two sum|three sum|binary search|dynamic programming|BFS|DFS|palindrome|anagram|substring|subarray|rotation)\b/i,
        ];
        const matchCount = patterns.filter(p => p.test(text)).length;
        return matchCount >= 2;
    }

    // ============================================
    // Context Management
    // ============================================

    // Keep fragment boundaries only when the unchanged neighbours identify one edited part.
    private reviseWholeCopy(parts: Map<string, string>, canonicalId: string, text: string): Map<string, string> {
        const entries = [...parts];
        for (const [i, [id]] of entries.entries()) {
            const before = entries.slice(0, i).map(([, value]) => value).reduce(joinTranscriptText, '');
            const after = entries.slice(i + 1).map(([, value]) => value).reduce(joinTranscriptText, '');
            if (!text.startsWith(before) || !text.endsWith(after)) continue;
            const replacement = text.slice(before.length, text.length - after.length).trim();
            if (replacement && joinTranscriptText(joinTranscriptText(before, replacement), after) === text) {
                return new Map(parts).set(id, replacement);
            }
        }
        // With no reliable split, keep the full correction as the canonical text.
        return new Map([[canonicalId, text]]);
    }

    /**
     * Add a transcript segment to context.
     * Only stores FINAL transcripts.
     * Returns { role, isRefinementCandidate } so the engine can decide whether to trigger follow-up.
     */
    addTranscript(segment: TranscriptSegment, onRemoved?: (id: string, revision: number) => void): { role: 'interviewer' | 'user' | 'assistant'; segment: TranscriptSegment; mergedIntoPrevious?: boolean; historical?: boolean } | null {
        if (!segment.final) return null;

        const legacyKey = SessionTracker.speakerVerificationSegmentKey({ speaker: segment.speaker, timestamp: segment.timestamp, text: segment.text });
        segment.segmentId ??= randomUUID();
        segment.sessionGeneration = this.sessionGeneration;
        const incomingSegmentKey = segment.segmentId;
        const role = this.mapSpeakerToRole(segment.speaker);
        const text = segment.text.trim();

        if (!text) return null;

        const revision = segment.editRevision ?? 0;
        const known = this.finalRevisions.get(incomingSegmentKey);
        if (known !== undefined && revision <= known) return null;
        let copy = this.wholeCopies.get(incomingSegmentKey);
        const canonicalId = this.resolveSpeakerVerificationOverrideKey(incomingSegmentKey);
        const merged = this.mergedParts.get(canonicalId);
        if (known !== undefined && this.isDetachedFragment(incomingSegmentKey, canonicalId)) return null;
        if (isInternalTranscriptPrompt(text)) {
            this.finalRevisions.set(incomingSegmentKey, revision);
            if (known !== undefined) {
                const id = canonicalId;
                // Raw fragments have independent counters. R2 sees only the canonical turn.
                const previous = merged?.segment ?? this.fullTranscript.find(item => item.segmentId === id);
                const removedRevision = (previous?.editRevision ?? this.removedRevisions.get(id) ?? 0) + 1;
                this.removedRevisions.set(id, removedRevision);
                this.fullTranscript = this.fullTranscript.filter(item => item.segmentId !== id);
                this.contextItems = this.contextItems.filter(item => item.segmentId !== id);
                const removed = this.recentInterviewerBuffer.filter(item =>
                    item.segmentId && this.resolveSpeakerVerificationOverrideKey(item.segmentId) === id);
                if (this.codingQuestionSource === 'transcript' &&
                    removed.some(item => this.detectedCodingQuestion?.includes(item.text))) {
                    this.clearCodingQuestion();
                } else {
                    this.recentInterviewerBuffer = this.recentInterviewerBuffer.filter(item => !removed.includes(item));
                }
                for (const rawId of previous?.rawSegmentIds ?? []) this.wholeCopies.delete(rawId);
                this.mergedParts.delete(id);
                onRemoved?.(id, removedRevision);
            }
            return null;
        }
        const tail = this.fullTranscript.at(-1);
        const lastItem = this.contextItems.at(-1);
        const wholeCopy = known === undefined && tail?.segmentId && segment.rawSegmentIds?.includes(tail.segmentId) &&
            tail.speakerId === segment.speakerId && tail.providerSpeakerId === segment.providerSpeakerId &&
            tail.speaker === segment.speaker && Math.abs(tail.timestamp - segment.timestamp) < 500 &&
            tail.text.trim() === text;
        // A raw ID can belong to only one turn. Allow explicitly linked retransmissions.
        if (segment.rawSegmentIds?.length) {
            const owner = wholeCopy && tail?.segmentId ? tail.segmentId : canonicalId;
            const parts = merged?.parts;
            if (known !== undefined && parts) {
                const ids = segment.rawSegmentIds;
                const single = ids.length === 1 && ids[0] === incomingSegmentKey && parts.has(incomingSegmentKey);
                if (copy) {
                    // Explicit IDs describe this revision. A copy can extend to a
                    // longer prefix but must not skip or repeat a fragment.
                    const covered = ids.filter(id => parts.has(id));
                    if (covered.length < copy.length || ids.some(id => !this.finalRevisions.has(id))) return null;
                    copy = covered;
                } else if (!single && (incomingSegmentKey !== owner || ![...parts.keys()].every(id => ids.includes(id)))) {
                    return null;
                }
            }
            if (segment.rawSegmentIds.some(id => this.finalRevisions.has(id) &&
                this.resolveSpeakerVerificationOverrideKey(id) !== owner)) return null;
            for (const id of segment.rawSegmentIds) {
                if (id === incomingSegmentKey || this.finalRevisions.has(id)) continue;
                // No fragment boundaries: only the whole turn can be revised.
                this.finalRevisions.set(id, Infinity);
                this.speakerVerificationOverrideAliases.set(id, owner);
            }
        }

        this.speakerVerificationOverrideAliases.set(legacyKey, incomingSegmentKey);

        const contextItem: ContextItem = {
            role, segmentId: segment.segmentId, text, timestamp: segment.timestamp,
            speakerId: segment.speakerId, providerSpeakerId: segment.providerSpeakerId,
            diarizationProvider: segment.diarizationProvider, rawSegmentIds: segment.rawSegmentIds,
            coalescedFromCount: segment.coalescedFromCount, speakerLabel: segment.speakerLabel,
            emotion: segment.emotion, emotionSource: segment.emotionSource,
            speakerVerification: segment.speakerVerification,
            speakerIdentityCorrection: segment.speakerIdentityCorrection,
        };
        if (known !== undefined) {
            const index = this.fullTranscript.findIndex(item => item.segmentId === canonicalId);
            const contextIndex = this.contextItems.findIndex(item => item.segmentId === canonicalId);
            const previous = this.fullTranscript[index] ?? merged?.segment;
            if (merged && previous) {
                const { parts } = merged;
                if (copy) {
                    const entries = [...parts];
                    if (!copy.every((id, i) => entries[i]?.[0] === id)) return null;
                    const prefix = new Map(entries.slice(0, copy.length));
                    const revised = this.reviseWholeCopy(prefix, canonicalId, text);
                    this.wholeCopies.set(incomingSegmentKey, [...revised.keys()]);
                    merged.parts = new Map([...revised, ...entries.slice(copy.length)]);
                } else if ((segment.rawSegmentIds?.length ?? 0) > 1) {
                    merged.parts = this.reviseWholeCopy(parts, canonicalId, text);
                } else if (parts.has(incomingSegmentKey)) {
                    parts.set(incomingSegmentKey, text);
                } else {
                    return null;
                }
                segment = {
                    ...previous,
                    text: [...merged.parts.values()].reduce(joinTranscriptText),
                    editRevision: (previous.editRevision ?? 0) + 1,
                };
                merged.segment = segment;
            } else if (previous) {
                segment.segmentId = canonicalId;
                segment.timestamp = previous.timestamp;
                segment.editRevision = Math.max(revision, (previous.editRevision ?? 0) + 1);
                segment.rawSegmentIds ??= previous.rawSegmentIds;
                segment.speakerIdentityCorrection ??= previous.speakerIdentityCorrection;
            } else if (canonicalId !== incomingSegmentKey) {
                return null;
            } else {
                const removed = this.removedRevisions.get(canonicalId);
                if (removed !== undefined) {
                    segment.editRevision = Math.max(revision, removed + 1);
                    this.removedRevisions.delete(canonicalId);
                }
            }
            this.finalRevisions.set(incomingSegmentKey, revision);
            if (index >= 0) this.fullTranscript[index] = segment;
            else {
                const next = this.fullTranscript.findIndex(item => item.timestamp > segment.timestamp);
                this.fullTranscript.splice(next < 0 ? this.fullTranscript.length : next, 0, segment);
            }
            if (contextIndex >= 0) {
                this.contextItems[contextIndex] = {...contextItem, segmentId:canonicalId,
                    text:segment.text, timestamp:segment.timestamp, rawSegmentIds:segment.rawSegmentIds,
                    coalescedFromCount:segment.coalescedFromCount,
                    speakerIdentityCorrection:segment.speakerIdentityCorrection};
            }
            return {role, segment, historical: true};
        }

        this.finalRevisions.set(incomingSegmentKey, revision);
        if (wholeCopy && tail?.segmentId) {
            // A retransmission owns the prefix present now, not future fragments.
            const parts = this.mergedParts.get(tail.segmentId)?.parts;
            this.wholeCopies.set(incomingSegmentKey, parts ? [...parts.keys()] : [tail.segmentId]);
            this.remapSpeakerVerificationOverrideKey(incomingSegmentKey, tail.segmentId);
            tail.rawSegmentIds = Array.from(new Set([
                ...(tail.rawSegmentIds ?? []), tail.segmentId,
                ...(segment.rawSegmentIds ?? []), incomingSegmentKey,
            ]));
            return null;
        }

        if (tail && segment.timestamp < tail.timestamp) {
            const index = this.fullTranscript.findIndex(item => item.timestamp > segment.timestamp);
            this.fullTranscript.splice(index, 0, segment);
            const near = this.contextItems.findIndex(item => item.timestamp > segment.timestamp);
            if (near >= 0) this.contextItems.splice(near,0,contextItem);
            this.evictOldEntries();
            return {role, segment, historical:true};
        }

        // Only new, non-duplicate finals can extend the previous utterance.
        {
            const previous = this.fullTranscript[this.fullTranscript.length - 1];
            const previousSegmentKey = previous ? SessionTracker.speakerVerificationSegmentKey(previous) : null;
            const parts = previous?.segmentId ? this.mergedParts.get(previous.segmentId)?.parts : undefined;
            // Automatic merge revisions must not stop a third contiguous raw fragment.
            const mergeBase = previous && parts && previous.editRevision === parts.size - 1
                ? {...previous, editRevision: 0} : previous;
            const merged = this.transcriptCoalescer.tryMerge(mergeBase, segment);
            if (merged.merged) {
                const mergedSegment = merged.segment;
                if (previous?.segmentId) {
                    const fragments = parts ?? new Map([[previous.segmentId, previous.text]]);
                    fragments.set(incomingSegmentKey, text);
                    this.mergedParts.set(previous.segmentId, { parts: fragments, segment: mergedSegment });
                    mergedSegment.editRevision = (previous.editRevision ?? 0) + 1;
                }
                const mergedSegmentKey = SessionTracker.speakerVerificationSegmentKey(mergedSegment);
                this.remapSpeakerVerificationOverrideKey(previousSegmentKey, mergedSegmentKey);
                this.remapSpeakerVerificationOverrideKey(incomingSegmentKey, mergedSegmentKey);
                this.fullTranscript[this.fullTranscript.length - 1] = mergedSegment;
                if (lastItem && lastItem.role === role) {
                    lastItem.text = mergedSegment.text;
                    lastItem.timestamp = mergedSegment.timestamp;
                    lastItem.speakerId = mergedSegment.speakerId;
                    lastItem.speakerLabel = mergedSegment.speakerLabel;
                    lastItem.emotion = mergedSegment.emotion;
                    lastItem.emotionSource = mergedSegment.emotionSource;
                    lastItem.speakerVerification = mergedSegment.speakerVerification;
                    lastItem.speakerIdentityCorrection = mergedSegment.speakerIdentityCorrection;
                    lastItem.rawSegmentIds = mergedSegment.rawSegmentIds;
                    lastItem.coalescedFromCount = mergedSegment.coalescedFromCount;
                }

                this.evictOldEntries();
                void this.compactTranscriptIfNeeded().catch(e =>
                    console.warn('[SessionTracker] compactTranscript error (non-fatal):', e)
                );
                return { role, segment: mergedSegment, mergedIntoPrevious: true };
            }

            this.contextItems.push(contextItem);
            this.evictOldEntries();

            this.fullTranscript.push(segment);
            // Compact transcript with summarization instead of losing early context
            // Fire-and-forget: sync context; errors are caught internally
            void this.compactTranscriptIfNeeded().catch(e =>
                console.warn('[SessionTracker] compactTranscript error (non-fatal):', e)
            );
        }

        return { role, segment };
    }

    /**
     * Add assistant-generated message to context
     */
    addAssistantMessage(text: string): void {
        console.log(`[SessionTracker] addAssistantMessage called`, { length: text.length });

        // Natively-style filtering
        if (!text) return;

        const cleanText = text.trim();
        if (cleanText.length < 10) {
            console.warn(`[SessionTracker] Ignored short message (<10 chars)`);
            return;
        }

        if (cleanText.includes("I'm not sure") || cleanText.includes("I can't answer")) {
            console.warn(`[SessionTracker] Ignored fallback message`);
            return;
        }

        this.contextItems.push({
            role: 'assistant',
            text: cleanText,
            timestamp: Date.now()
        });

        // Also add to fullTranscript so it persists in the session history (and summaries)
        this.fullTranscript.push({
            speaker: 'assistant',
            text: cleanText,
            timestamp: Date.now(),
            final: true,
            confidence: 1.0
        });

        // Compact transcript with summarization instead of losing early context
        // Fire-and-forget: sync context; errors are caught internally
        void this.compactTranscriptIfNeeded().catch(e =>
            console.warn('[SessionTracker] compactTranscript error (non-fatal):', e)
        );

        this.lastAssistantMessage = cleanText;

        // Temporal RAG: Track response history for anti-repetition
        this.assistantResponseHistory.push({
            text: cleanText,
            timestamp: Date.now(),
            questionContext: this.getLastInterviewerTurn() || 'unknown'
        });

        // Keep history bounded (last 10 responses)
        if (this.assistantResponseHistory.length > 10) {
            this.assistantResponseHistory = this.assistantResponseHistory.slice(-10);
        }

        console.log(`[SessionTracker] lastAssistantMessage updated, history size: ${this.assistantResponseHistory.length}`);
        this.evictOldEntries();
    }

    matchesPreview(segment: Pick<TranscriptSegment, 'speaker' | 'segmentId' | 'editRevision'>): boolean {
        const preview = segment.speaker === 'user' ? this.lastInterimUser : this.lastInterimInterviewer;
        return !!preview && (!preview.segmentId || !segment.segmentId ||
            (preview.segmentId === segment.segmentId && (preview.editRevision ?? 0) <= (segment.editRevision ?? 0)));
    }

    // Deletion or a whole-turn rewrite can discard the boundary of an old alias.
    private isDetachedFragment(id: string, owner: string): boolean {
        return owner !== id && !this.mergedParts.get(owner)?.parts.has(id) && !this.wholeCopies.has(id);
    }

    isStalePreview(id: string, revision = 0): boolean {
        if ((this.finalRevisions.get(id) ?? -1) >= revision) return true;
        if (this.isDetachedFragment(id, this.resolveSpeakerVerificationOverrideKey(id))) return true;
        const pending = this.lastInterimUser?.segmentId === id ? this.lastInterimUser : this.lastInterimInterviewer;
        return pending?.segmentId === id && (pending.editRevision ?? 0) > revision;
    }

    /**
     * Handle incoming transcript from native audio service
     */
    handleTranscript(segment: TranscriptSegment, onRemoved?: (id: string, revision: number) => void): { role: 'interviewer' | 'user' | 'assistant'; segment: TranscriptSegment; mergedIntoPrevious?: boolean; historical?: boolean } | null {
        if (!segment.final && segment.segmentId && this.isStalePreview(segment.segmentId, segment.editRevision)) return null;
        // Track interim segments for both interviewer AND user to prevent
        // data loss on stop — the interviewer path has always done this;
        // user (mic) previously only logged and dropped the last interim
        // segment on stop. Mirror the field so flushInterimTranscript() can
        // promote the user's last unfinalized utterance to final.
        if (segment.speaker === 'user') {
            if (isVerboseLogging() && (Math.random() < 0.05 || segment.final)) {
                console.log(`[SessionTracker] RX User Segment`, { final: segment.final, length: segment.text.length });
            }
            if (!segment.final) {
                this.lastInterimUser = segment;
            } else if (this.matchesPreview(segment)) {
                this.lastInterimUser = null;
            }
        }
        if (segment.speaker === 'interviewer') {
            if (isVerboseLogging() && (Math.random() < 0.05 || segment.final)) {
                console.log(`[SessionTracker] RX Interviewer Segment`, { final: segment.final, length: segment.text.length });
            }

            if (!segment.final) {
                this.lastInterimInterviewer = segment;
            } else {
                if (this.matchesPreview(segment)) this.lastInterimInterviewer = null;

                if (segment.segmentId && (this.finalRevisions.get(segment.segmentId) ?? -1) >= (segment.editRevision ?? 0)) {
                    return null;
                }
                const accepted = this.addTranscript(segment, onRemoved);
                if (!accepted) return null;
                // Add segment to rolling buffer and evict old entries
                this.recentInterviewerBuffer.push({ segmentId: segment.segmentId, text: segment.text, timestamp: segment.timestamp });
                const bufferCutoff = Date.now() - SessionTracker.INTERVIEWER_BUFFER_WINDOW_MS;
                this.recentInterviewerBuffer = this.recentInterviewerBuffer.filter(e => e.timestamp >= bufferCutoff);

                // Test single segment first; if no match, test accumulated recent turns
                // (interviewer may state a problem across multiple speech segments)
                if (this.looksLikeCodingQuestion(segment.text)) {
                    this.setCodingQuestion(segment.text, 'transcript');
                } else if (this.recentInterviewerBuffer.length > 1) {
                    const combinedText = this.recentInterviewerBuffer.map(e => e.text).join(' ');
                    if (this.looksLikeCodingQuestion(combinedText)) {
                        this.setCodingQuestion(combinedText, 'transcript');
                    }
                }
                return accepted;
            }
        }

        return this.addTranscript(segment, onRemoved);
    }

    // ============================================
    // Context Accessors
    // ============================================

    static speakerVerificationSegmentKey(input: { segmentId?: string; speaker?: string; timestamp?: number; text?: string }): string {
        return input.segmentId || `${input.speaker}:${input.timestamp}:${input.text?.slice(0, 32) ?? ''}`;
    }

    private resolveSpeakerVerificationOverrideKey(key: string): string {
        return this.speakerVerificationOverrideAliases.get(key) ?? key;
    }

    private remapSpeakerVerificationOverrideKey(fromKey: string | null, toKey: string): void {
        if (!fromKey || fromKey === toKey) return;
        this.speakerVerificationOverrideAliases.set(fromKey, toKey);
        const existingOverride = this.speakerVerificationOverrides.get(fromKey);
        if (existingOverride) {
            this.speakerVerificationOverrides.delete(fromKey);
            this.speakerVerificationOverrides.set(toKey, existingOverride);
        }
        for (const [alias, target] of this.speakerVerificationOverrideAliases.entries()) {
            if (target === fromKey) {
                this.speakerVerificationOverrideAliases.set(alias, toKey);
            }
        }
    }

    setSpeakerVerificationOverride(input: SpeakerVerificationSessionOverride): boolean {
        const action = input.action;
        if (action !== 'force_me' && action !== 'force_not_me' && action !== 'force_unknown' && action !== 'clear') {
            return false;
        }
        if (input.sessionGeneration !== undefined && input.sessionGeneration !== this.sessionGeneration) return false;
        if (input.segmentId !== undefined && (typeof input.segmentId !== 'string' || !input.segmentId
            || input.sessionGeneration !== this.sessionGeneration)) return false;
        if (!input.segmentId && (!input.text || !Number.isFinite(input.timestamp) || !input.speaker)) {
            return false;
        }

        const key = this.resolveSpeakerVerificationOverrideKey(SessionTracker.speakerVerificationSegmentKey(input));
        const exists = this.fullTranscript.some(segment => SessionTracker.speakerVerificationSegmentKey(segment) === key)
            || this.contextItems.some(item => SessionTracker.speakerVerificationSegmentKey({
                speaker: item.role,
                timestamp: item.timestamp,
                text: item.text,
            }) === key)
            || (!!this.lastInterimInterviewer && SessionTracker.speakerVerificationSegmentKey(this.lastInterimInterviewer) === key)
            || (!!this.lastInterimUser && SessionTracker.speakerVerificationSegmentKey(this.lastInterimUser) === key);
        if (!exists) {
            return false;
        }

        if (action === 'clear') {
            this.speakerVerificationOverrides.delete(key);
            this.updateSpeakerIdentityCorrection(key, undefined);
            return true;
        }

        this.speakerVerificationOverrides.set(key, action);
        this.updateSpeakerIdentityCorrection(key, {
            ...(action === 'force_unknown' ? {} : { isMe: action === 'force_me' }),
            identity: action === 'force_me' ? 'me' : action === 'force_not_me' ? 'other' : 'unknown',
            source: 'user',
            correctedAt: Date.now(),
        });
        return true;
    }

    private updateSpeakerIdentityCorrection(
        targetKey: string,
        correction: SpeakerIdentityCorrection | undefined,
    ): void {
        const update = <T extends TranscriptSegment | ContextItem>(segment: T): void => {
            const speaker = 'speaker' in segment ? segment.speaker : segment.role;
            const segmentKey = this.resolveSpeakerVerificationOverrideKey(SessionTracker.speakerVerificationSegmentKey({
                segmentId: segment.segmentId,
                speaker,
                timestamp: segment.timestamp,
                text: segment.text,
            }));
            if (segmentKey !== targetKey) return;
            if ('final' in segment) {
                segment.editRevision = (segment.editRevision ?? 0) + 1;
            }
            if (correction) {
                segment.speakerIdentityCorrection = correction;
            } else {
                delete segment.speakerIdentityCorrection;
            }
        };

        this.fullTranscript.forEach(update);
        this.contextItems.forEach(update);
        if (this.lastInterimInterviewer) update(this.lastInterimInterviewer);
        if (this.lastInterimUser) update(this.lastInterimUser);
    }

    applySpeakerVerificationOverride<T extends TranscriptSegment | ContextItem>(segment: T): T {
        const speaker = 'speaker' in segment ? segment.speaker : segment.role;
        const key = SessionTracker.speakerVerificationSegmentKey({
            segmentId: segment.segmentId,
            speaker,
            timestamp: segment.timestamp,
            text: segment.text,
        });
        const override = this.speakerVerificationOverrides.get(this.resolveSpeakerVerificationOverrideKey(key));
        if (!override) return segment;
        return { ...segment, speakerIdentityCorrection: {
            ...segment.speakerIdentityCorrection,
            identity: override === 'force_me' ? 'me' : override === 'force_not_me' ? 'other' : 'unknown',
            source: 'user', correctedAt: segment.speakerIdentityCorrection?.correctedAt ?? Date.now(),
        } };
    }

    clearSpeakerVerificationOverrides(): void {
        this.speakerVerificationOverrides.clear();
    }

    findEffectiveSpeakerVerificationSegment(input: { segmentId?: string; speaker?: string; timestamp?: number; text?: string }): TranscriptSegment | null {
        const key = this.resolveSpeakerVerificationOverrideKey(SessionTracker.speakerVerificationSegmentKey(input));
        const segment = this.fullTranscript.find(item => SessionTracker.speakerVerificationSegmentKey(item) === key)
            ?? (this.lastInterimInterviewer && SessionTracker.speakerVerificationSegmentKey(this.lastInterimInterviewer) === key
                ? this.lastInterimInterviewer
                : null)
            ?? (this.lastInterimUser && SessionTracker.speakerVerificationSegmentKey(this.lastInterimUser) === key
                ? this.lastInterimUser
                : null);
        return segment ? this.applySpeakerVerificationOverride(segment) : null;
    }

    /**
     * Get context items within the last N seconds
     */
    getContext(lastSeconds: number = 120): ContextItem[] {
        const cutoff = Date.now() - (lastSeconds * 1000);
        return this.contextItems
            .filter(item => item.timestamp >= cutoff)
            .map(item => this.applySpeakerVerificationOverride(item));
    }

    getLastAssistantMessage(): string | null {
        return this.lastAssistantMessage;
    }

    getAssistantResponseHistory(): AssistantResponse[] {
        return this.assistantResponseHistory;
    }

    getLastInterimInterviewer(): TranscriptSegment | null {
        return this.lastInterimInterviewer;
    }

    getLastInterimUser(): TranscriptSegment | null {
        return this.lastInterimUser;
    }

    /**
     * Get formatted context string for LLM prompts
     */
    getFormattedContext(lastSeconds: number = 120): string {
        const items = this.getContext(lastSeconds);
        const context = items.map(item => {
            const label = speakerIdentityPromptLabel(item);
            return `[${label}]: ${item.text}`;
        }).join('\n');
        return context ? `${context}\n\n${SPEAKER_ATTRIBUTION_RULES}` : '';
    }

    /**
     * Get the last interviewer turn
     */
    getLastInterviewerTurn(): string | null {
        const contextItems = this.contextItems.map(item => this.applySpeakerVerificationOverride(item));
        for (let i = contextItems.length - 1; i >= 0; i--) {
            if (contextItems[i].role !== 'assistant' && resolveSpeakerIdentity(contextItems[i]).identity !== 'me') {
                return contextItems[i].text;
            }
        }
        return null;
    }

    /**
     * Get full session context from accumulated transcript (User + Interviewer + Assistant)
     */
    getFullSessionContext(): string {
        const recentTranscript = this.getEffectiveFullTranscript().map(segment => {
            const role = this.mapSpeakerToRole(segment.speaker);
            const label = speakerIdentityPromptLabel(segment);
            return `[${label}]: ${segment.text}`;
        }).join('\n');

        // Prepend epoch summaries for full session context preservation
        if (this.transcriptEpochSummaries.length > 0) {
            const epochContext = this.transcriptEpochSummaries.join('\n---\n');
            return `[SESSION HISTORY - EARLIER DISCUSSION]\n${epochContext}\n\n[RECENT TRANSCRIPT]\n${recentTranscript}\n\n${SPEAKER_ATTRIBUTION_RULES}`;
        }

        return recentTranscript ? `${recentTranscript}\n\n${SPEAKER_ATTRIBUTION_RULES}` : '';
    }

    // ============================================
    // Session Data Accessors (for MeetingPersistence)
    // ============================================

    getFullTranscript(): TranscriptSegment[] {
        return this.fullTranscript;
    }

    getEffectiveFullTranscript(): TranscriptSegment[] {
        return this.fullTranscript.map(segment => this.applySpeakerVerificationOverride(segment));
    }

    getRuntimeCounts(): { fullSegments: number; effectiveSegments: number; epochSummaries: number; usageCount: number } {
        return {
            fullSegments: this.fullTranscript.length,
            effectiveSegments: this.getEffectiveFullTranscript().length,
            epochSummaries: this.transcriptEpochSummaries.length,
            usageCount: this.fullUsage.length,
        };
    }

    getEffectiveTranscriptTail(limit: number): TranscriptSegment[] {
        const normalizedLimit = Math.max(0, Math.floor(limit));
        if (normalizedLimit === 0) {
            return [];
        }

        return this.fullTranscript
            .slice(-normalizedLimit)
            .map(segment => this.applySpeakerVerificationOverride(segment));
    }

    recordShownReply(item: ShownReply): boolean {
        if (item.sessionGeneration !== this.sessionGeneration || this.shownReplies.has(item.triggerId)) return false;
        const { triggerId, sessionGeneration, version, question, shownAt, sources } = item;
        this.shownReplies.set(triggerId, {
            type: 'assist', question: question.text, answer: item.reply, timestamp: shownAt,
            metadata: {
                source: 'realtime_reply', triggerId, sessionGeneration, version, shownAt, sources,
                segmentId: question.id, revision: question.revision, originalTime: question.time,
            },
        });
        return true;
    }

    recordShownCard(action: DynamicAction): void {
        if (this.shownCards.has(action.id)) return;
        const { userAction, whyNow, evidenceSummary, outputPromise } = action.productContract;
        this.shownCards.set(action.id, {
            timestamp: Date.now(),
            expiresAt: action.expiresAt ?? action.createdAt + 60_000,
            question: userAction,
            card: { status: 'shown', whyNow, evidenceSummary, outputPromise, speakerText: action.speakerConfirmation?.text },
        });
    }

    dismissShownCard(actionId: string): void {
        const entry = this.shownCards.get(actionId);
        if (entry?.card.status === 'shown') entry.card.status = 'dismissed';
    }

    // Only the local history combines lifecycle events. Post-call processing needs the original events.
    getFullUsage(view: 'events' | 'history' = 'events'): any[] {
        if (view === 'events') return this.fullUsage;
        const history = this.fullUsage.filter(({ metadata }) =>
            metadata?.source !== 'dynamic_action' || !this.shownCards.has(metadata.actionId));
        const now = Date.now();
        for (const { expiresAt, card, ...entry } of this.shownCards.values()) {
            const status = card.status === 'shown' && expiresAt <= now ? 'expired' : card.status;
            history.push({ type: 'assist', ...entry, card: { ...card, status } });
        }
        history.push(...this.shownReplies.values());
        return history.sort((a, b) => a.timestamp - b.timestamp);
    }

    getSessionStartTime(): number {
        return this.sessionStartTime;
    }

    // ============================================
    // Usage Tracking
    // ============================================

    /**
     * Cap usage array with simple eviction (usage doesn't need summarization)
     */
    capUsageArray(): void {
        if (this.fullUsage.length > 500) {
            this.fullUsage = this.fullUsage.slice(-500);
        }
    }

    /**
     * Public method to log usage from external sources (e.g. IPC direct chat)
     */
    logUsage(type: string, question: string, answer: string): void {
        this.fullUsage.push({
            type,
            timestamp: Date.now(),
            question,
            answer
        });
    }

    pushUsage(entry: any): void {
        const metadata = entry.metadata;
        if (metadata?.source === 'dynamic_action') {
            const shown = this.shownCards.get(metadata.actionId);
            const status = metadata.generationStatus;
            if (shown && (status === 'accepted' || status === 'auto_generated' || status === 'generated_failed' || status === 'completed')) {
                shown.card.status = status;
                if (entry.answer) shown.answer = entry.answer;
            }
        }
        this.fullUsage.push(entry);
        this.capUsageArray();
    }

    // ============================================
    // Interim Transcript Flush
    // ============================================

    /**
     * Force-save any pending interim transcript (called on meeting stop)
     */
    flushInterimTranscript(): void {
        if (this.lastInterimInterviewer) {
            console.log('[SessionTracker] Force-saving pending interim interviewer transcript', { length: this.lastInterimInterviewer.text.length });
            const finalSegment = { ...this.lastInterimInterviewer, final: true };
            this.addTranscript(finalSegment);
            this.lastInterimInterviewer = null;
        }
        if (this.lastInterimUser) {
            console.log('[SessionTracker] Force-saving pending interim user transcript', { length: this.lastInterimUser.text.length });
            const finalSegment = { ...this.lastInterimUser, final: true };
            this.addTranscript(finalSegment);
            this.lastInterimUser = null;
        }
    }

    // ============================================
    // Reset
    // ============================================

    reset(): void {
        this.keepOriginals = false;
        this.isCompacting = false;
        this.persistenceBlocked = false;
        this.clearMeetingMetadata();
        this.sessionGeneration = randomUUID();
        this.contextItems = [];
        this.fullTranscript = [];
        this.finalRevisions.clear();
        this.removedRevisions.clear();
        this.mergedParts.clear();
        this.wholeCopies.clear();
        this.fullUsage = [];
        this.shownCards.clear();
        this.shownReplies.clear();
        this.transcriptEpochSummaries = [];
        this.sessionStartTime = Date.now();
        this.lastAssistantMessage = null;
        this.assistantResponseHistory = [];
        this.lastInterimInterviewer = null;
        this.lastInterimUser = null;
        this.clearSpeakerVerificationOverrides();
        this.speakerVerificationOverrideAliases.clear();
        this.detectedCodingQuestion = null;
        this.codingQuestionSource = null;
        this.codingQuestionSetAt = null;
        this.recentInterviewerBuffer = [];
    }

    // ============================================
    // Private Helpers
    // ============================================

    mapSpeakerToRole(speaker: string): 'interviewer' | 'user' | 'assistant' {
        if (speaker === 'user') return 'user';
        if (speaker === 'assistant') return 'assistant';
        return 'interviewer'; // system audio = interviewer
    }

    private evictOldEntries(): void {
        const cutoff = Date.now() - (this.contextWindowDuration * 1000);
        this.contextItems = this.contextItems.filter(item => item.timestamp >= cutoff);

        // Safety limit
        if (this.contextItems.length > this.maxContextItems) {
            this.contextItems = this.contextItems.slice(-this.maxContextItems);
        }
    }

    /**
     * Compact transcript buffer by summarizing oldest entries into an epoch summary.
     * Called instead of raw slice() to preserve early meeting context.
     */
    private async compactTranscriptIfNeeded(): Promise<void> {
        if (this.keepOriginals || this.fullTranscript.length <= 1800 || this.isCompacting) return;
        const generation = this.sessionGeneration;

        this.isCompacting = true;
        try {
            // Take the oldest 500 entries to summarize
            const summarizeCount = 500;
            const oldEntries = this.fullTranscript.slice(0, summarizeCount);
            const summarized = new Map(oldEntries.map(item => [item, item.editRevision]));
            const summaryInput = oldEntries.map(seg => {
                const role = this.mapSpeakerToRole(seg.speaker);
                const label = speakerIdentityPromptLabel(seg);
                return `[${label}]: ${seg.text}`;
            }).join('\n');

            // Fire-and-forget LLM summarization (non-blocking)
            if (this.recapLLM) {
                try {
                    const epochSummary = await this.recapLLM.generate(
                        `Summarize this conversation segment into 3-5 concise bullet points preserving key topics, decisions, and questions:\n\n${summaryInput}`
                    );
                    if (generation !== this.sessionGeneration || this.keepOriginals) return;
                    if (epochSummary && epochSummary.trim().length > 0) {
                        this.transcriptEpochSummaries.push(epochSummary.trim());
                        console.log(`[SessionTracker] Epoch summary created (${this.transcriptEpochSummaries.length} total)`);
                    } else {
                        // Empty LLM response — store a basic marker so context is not lost
                        const marker = `[Earlier discussion: ${oldEntries.length} segments summarized without transcript snippets.]`;
                        this.transcriptEpochSummaries.push(marker);
                    }
                } catch (e) {
                    if (generation !== this.sessionGeneration || this.keepOriginals) return;
                    // If summarization fails, store a simple marker
                    const fallback = `[Earlier discussion: ${oldEntries.length} segments summarized without transcript snippets.]`;
                    this.transcriptEpochSummaries.push(fallback);
                    console.warn('[SessionTracker] Epoch summarization failed, using fallback marker');
                }
            } else {
                // BUG-03 fix: recapLLM not yet available — store a plain marker
                // so early context is not silently discarded with no record in
                // transcriptEpochSummaries.
                // BUG-03 hardening: the previous marker only carried a segment
                // count, dropping the actual text. Now we preserve a bounded
                // inline digest (first 3 + last 3 segments, each truncated to
                // 120 chars) so getFullSessionContext() still has something
                // usable for the post-call summary, while staying well under
                // any reasonable token budget.
                const headTailCount = 3;
                const perSegmentCharCap = 120;
                const formatSegment = (seg: TranscriptSegment): string => {
                    const role = this.mapSpeakerToRole(seg.speaker);
                    const label = speakerIdentityPromptLabel(seg);
                    const trimmed = (seg.text || '').trim();
                    const clipped = trimmed.length > perSegmentCharCap
                        ? `${trimmed.slice(0, perSegmentCharCap)}…`
                        : trimmed;
                    return `[${label}]: ${clipped}`;
                };
                const headEntries = oldEntries.slice(0, headTailCount).map(formatSegment);
                const tailEntries = oldEntries.length > headTailCount
                    ? oldEntries.slice(-headTailCount).map(formatSegment)
                    : [];
                const digestLines = [
                    ...headEntries,
                    ...(tailEntries.length ? ['…'] : []),
                    ...tailEntries,
                ];
                const digest = digestLines.join(' | ');
                const marker = `[Earlier discussion (no LLM, ${oldEntries.length} segments): ${digest}]`;
                this.transcriptEpochSummaries.push(marker);
                console.warn('[SessionTracker] recapLLM not available — storing plain epoch marker with inline digest');
            }

            // Cap epoch summaries to prevent LLM context window overflow
            if (this.transcriptEpochSummaries.length > SessionTracker.MAX_EPOCH_SUMMARIES) {
                this.transcriptEpochSummaries = this.transcriptEpochSummaries.slice(-SessionTracker.MAX_EPOCH_SUMMARIES);
            }

            // An edit can replace a row or change its identity while the summary is pending.
            this.fullTranscript = this.fullTranscript.filter(item =>
                !summarized.has(item) || summarized.get(item) !== item.editRevision
            );
        } finally {
            if (generation === this.sessionGeneration) this.isCompacting = false;
        }
    }
}
