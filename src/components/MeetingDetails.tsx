import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useResolvedTheme } from '../hooks/useResolvedTheme';
import { ArrowLeft, Search, Mail, Link, ChevronDown, Play, ArrowUp, Copy, Check, MoreHorizontal, Settings, ArrowRight, Sparkles, FolderOpen, FileText } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import MeetingChatOverlay from './MeetingChatOverlay';
import EditableTextBlock from './EditableTextBlock';
import NativelyLogo from './icon.png';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { SkillSummary } from '../types/electron';
import { resolveSpeakerIdentity } from '../../shared/speakerIdentity';
import {
    buildVisibleTranscriptRows,
    type MeetingTranscriptEntry,
} from '../../shared/transcriptVirtualization';
import type { Meeting, MeetingActionCard, MeetingSummaryRetryResult } from '../../shared/meetingEdits';
import { formatMeetingActionItem, hasManuallyEditedActions } from '../../shared/meetingActionItems';
import { useMeetingAutosave } from '../hooks/useMeetingAutosave';
import type { IdentityChoice } from './meeting/SpeakerIdentityMenu';
import { TranscriptVirtualList } from './meeting/TranscriptVirtualList';

const formatTime = (ms: number, withSeconds = false) => {
    const date = new Date(ms);
    if (withSeconds) {
        return [date.getHours(), date.getMinutes(), date.getSeconds()].map(value => String(value).padStart(2, '0')).join(':');
    }
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).toLowerCase();
};

const cardStatusLabels: Record<MeetingActionCard['status'], string> = {
    shown: '已展示 · 未采纳',
    expired: '已过期',
    dismissed: '已忽略',
    accepted: '已采纳',
    auto_generated: '已自动触发',
    completed: '已生成回答',
    generated_failed: '生成失败',
};

const cardContext = (card: MeetingActionCard) => [
    card.speakerText && `待确认身份的发言：${card.speakerText}`,
    card.whyNow,
    card.evidenceSummary && `“${card.evidenceSummary}”`,
    card.outputPromise,
].filter(Boolean).join('\n');

const formatDuration = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = ((ms % 60000) / 1000).toFixed(0);
    return `${minutes}:${Number(seconds) < 10 ? '0' : ''}${seconds}`;
};

const cleanMarkdown = (content: string) => {
    if (!content) return '';
    // Ensure code blocks are on new lines to fix rendering issues
    return content.replace(/([^\n])```/g, '$1\n\n```');
};

const formatTranscriptForSkill = (transcript?: Meeting['transcript']) => {
    return (transcript || [])
        .filter(entry => entry.text?.trim() && !['system', 'ai', 'assistant', 'model'].includes(entry.speaker?.toLowerCase()))
        .map(t => {
            const speaker = resolveSpeakerIdentity(t).label;
            return `[${formatTime(t.timestamp, true)}] ${speaker}: ${t.text}`;
        })
        .join('\n');
};

const parentPathOf = (filePath: string) => {
    const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    return index > 0 ? filePath.slice(0, index) : filePath;
};

interface MeetingDetailsProps {
    meeting: Meeting;
    onBack: () => void;
    onOpenSettings: () => void;
}

const LEGACY_ENGLISH_FOLLOW_UP_PATTERN = /\b(?:Hi,|Hi team,|Thanks for the conversation today\.|Next steps:|Decisions:|Blockers:|Best,|I will follow up if anything else is needed\.)\b/i;
const LEGACY_ENGLISH_COACHING_PATTERN = /\b(?:Objection may need|conversation included|Next step was not explicit|Consider ending|captured|follow-up|needs follow-up|Confirm|Review these moments)\b/i;

const getVisibleCoachingInsights = (summary?: Meeting['detailedSummary']) => {
    return (summary?.coachingInsights || []).filter(insight => {
        const text = `${insight.title || ''}\n${insight.detail || ''}`.trim();
        if (!text) return false;
        return !LEGACY_ENGLISH_COACHING_PATTERN.test(text);
    });
};

const getVisibleFollowUpDraft = (summary?: Meeting['detailedSummary']) => {
    const draft = summary?.followUpDraft?.trim() || '';
    if (!draft) return '';
    return LEGACY_ENGLISH_FOLLOW_UP_PATTERN.test(draft) ? '' : draft;
};

const SUMMARY_RETRY_ERRORS: Record<Extract<MeetingSummaryRetryResult, { ok: false }>['error'], string> = {
    invalid_input: '无法识别这场会议。',
    not_found: '找不到这场会议。',
    not_retryable: '摘要状态已变化，请重新打开会议详情。',
    transcript_too_short: '已保存的转录内容不足，无法生成摘要。',
    in_progress: '这场会议的摘要正在重新生成。',
    transcript_changed: '转录已修改，请使用最新转录重新生成。',
    generation_failed: '摘要仍未生成，请稍后重试。',
    save_failed: '摘要未能保存，请重试。',
};

export interface MeetingDetailsHandle { flush: () => Promise<boolean> }
const MeetingDetails = React.forwardRef<MeetingDetailsHandle, MeetingDetailsProps>(({ meeting: initialMeeting }, ref) => {
    const isLight = useResolvedTheme() === 'light';
    const { meeting, status: saveStatus, controller } = useMeetingAutosave(initialMeeting);
    useImperativeHandle(ref, () => ({ flush: controller.flush }), [controller]);
    const [summaryRetryPending, setSummaryRetryPending] = useState(false);
    const [summaryRetryError, setSummaryRetryError] = useState('');
    const summaryRetryBusy = useRef(false);
    const retrySummary = async () => {
        if (summaryRetryBusy.current) return;
        summaryRetryBusy.current = true;
        setSummaryRetryError('');
        try {
            if (!await controller.flush()) return;
            setSummaryRetryPending(true);
            const result = await window.electronAPI.retryMeetingSummary(controller.snapshot().meeting.id);
            if (!result.ok) setSummaryRetryError(SUMMARY_RETRY_ERRORS[result.error]);
        } catch {
            setSummaryRetryError('暂时无法重新生成摘要，请稍后重试。');
        } finally {
            summaryRetryBusy.current = false;
            setSummaryRetryPending(false);
        }
    };
    const [identitySaving, setIdentitySaving] = useState(false);
    const [identityStatus, setIdentityStatus] = useState('');
    const identitySavePending = useRef(false);
    const updateIdentity = async (segmentIds: string[], identity: IdentityChoice): Promise<boolean> => {
        if (identitySavePending.current) return false;
        identitySavePending.current = true; setIdentitySaving(true);
        const ok = await controller.operation({ type: 'identity', segmentIds, identity });
        setIdentityStatus(ok ? '' : '身份保存失败，所选片段已保留，请重试。');
        identitySavePending.current = false; setIdentitySaving(false);
        return ok;
    };
    const [activeTab, setActiveTab] = useState<'summary' | 'transcript' | 'usage'>('summary');
    const [query, setQuery] = useState('');
    const [isCopied, setIsCopied] = useState(false);
    const [shareMenuOpen, setShareMenuOpen] = useState(false);
    const [sharePending, setSharePending] = useState(false);
    const [shareStatus, setShareStatus] = useState('');
    const shareBusy = useRef(false);
    const shareRef = useRef<HTMLDivElement>(null);
    const shareTriggerRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!shareMenuOpen) return;
        const outside = (event: PointerEvent) => { if (!shareRef.current?.contains(event.target as Node)) setShareMenuOpen(false); };
        const key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { setShareMenuOpen(false); shareTriggerRef.current?.focus(); }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                const items = Array.from(shareRef.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') || []);
                if (!items.length) return;
                event.preventDefault();
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                items[next]?.focus();
            }
        };
        document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key);
        return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
    }, [shareMenuOpen]);
    const handleShare = async (action: 'copy' | 'word') => {
        if (shareBusy.current) return;
        shareBusy.current = true; setSharePending(true); setShareStatus(''); setShareMenuOpen(false);
        try {
            if (!await controller.flush()) return;
            const saved = controller.snapshot().meeting;
            const revision = saved.editState?.meetingRevision ?? 0;
            const result = action === 'copy'
                ? await window.electronAPI.copyMeetingMinutes(saved.id, revision)
                : await window.electronAPI.exportMeetingDocx(saved.id, { profile: 'minutes', expectedRevision: revision });
            if (result.success) setShareStatus(action === 'copy' ? '已复制' : '已导出');
            else if (result.error === 'conflict') {
                const latest = await window.electronAPI.getMeetingDetails(saved.id);
                if (latest) controller.refresh(latest);
                setShareStatus('记录已变化，已同步最新内容，请重试。');
            } else if (!('cancelled' in result && result.cancelled)) {
                setShareStatus(result.error === 'summary_not_ready' ? '会议纪要尚未生成完成。' : action === 'copy' ? '复制失败，请重试' : '导出失败，请重试');
            }
        } catch { setShareStatus(action === 'copy' ? '复制失败，请重试' : '导出失败，请重试'); }
        finally { shareBusy.current = false; setSharePending(false); }
    };
    const [followUpCopyStatus, setFollowUpCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
    const [isChatOpen, setIsChatOpen] = useState(false);
    const [submittedQuery, setSubmittedQuery] = useState('');
    const [submittedQueryNonce, setSubmittedQueryNonce] = useState(0);
    const [skills, setSkills] = useState<SkillSummary[]>([]);
    const [skillsMenuOpen, setSkillsMenuOpen] = useState(false);
    const [skillsLoading, setSkillsLoading] = useState(false);
    const [runningSkillId, setRunningSkillId] = useState<string | null>(null);
    const [skillExportStatus, setSkillExportStatus] = useState<{ message: string; filePath?: string; error?: boolean } | null>(null);
    const skillsMenuRef = useRef<HTMLDivElement | null>(null);
    const skillsTriggerRef = useRef<HTMLButtonElement | null>(null);
    const visibleTranscriptRows = useMemo(
        () => buildVisibleTranscriptRows(meeting.transcript),
        [meeting.transcript],
    );
    const canRunTranscriptSkill = activeTab === 'transcript' && visibleTranscriptRows.some(row => row.entry.text?.trim());
    const visibleCoachingInsights = getVisibleCoachingInsights(meeting.detailedSummary);
    const visibleFollowUpDraft = getVisibleFollowUpDraft(meeting.detailedSummary);
    const followUpDraftNotice = hasManuallyEditedActions(meeting.editState) ? '（行动项已修改，草稿未自动更新）' : '';

    useEffect(() => {
        setFollowUpCopyStatus('idle');
    }, [visibleFollowUpDraft]);

    useEffect(() => {
        if (followUpCopyStatus !== 'copied') return;
        const timer = setTimeout(() => setFollowUpCopyStatus('idle'), 2000);
        return () => clearTimeout(timer);
    }, [followUpCopyStatus]);

    const handleCopyFollowUpDraft = async () => {
        if (!await controller.flush()) return;
        try {
            await navigator.clipboard.writeText(getVisibleFollowUpDraft(controller.snapshot().meeting.detailedSummary));
            setFollowUpCopyStatus('copied');
        } catch {
            setFollowUpCopyStatus('error');
        }
    };

    const loadTranscriptSkills = async () => {
        if (typeof window.electronAPI?.skillsRefresh !== 'function') {
            setSkillExportStatus({ message: '技能桥接不可用，请重启应用后重试。', error: true });
            return;
        }

        setSkillsLoading(true);
        try {
            const list = await window.electronAPI.skillsRefresh();
            setSkills(Array.isArray(list) ? list : []);
        } catch (error: any) {
            setSkillExportStatus({ message: error?.message || '无法刷新技能。', error: true });
        } finally {
            setSkillsLoading(false);
        }
    };

    useEffect(() => {
        if (skillsMenuOpen && skills.length === 0) {
            void loadTranscriptSkills();
        }
    }, [skillsMenuOpen]);

    useEffect(() => {
        if (!skillsMenuOpen) return;
        const closeOnOutsidePointer = (event: PointerEvent) => {
            if (!skillsMenuRef.current?.contains(event.target as Node)) setSkillsMenuOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            setSkillsMenuOpen(false);
            skillsTriggerRef.current?.focus();
        };
        document.addEventListener('pointerdown', closeOnOutsidePointer);
        document.addEventListener('keydown', closeOnEscape);
        return () => {
            document.removeEventListener('pointerdown', closeOnOutsidePointer);
            document.removeEventListener('keydown', closeOnEscape);
        };
    }, [skillsMenuOpen]);

    const handleSubmitQuestion = () => {
        if (query.trim()) {
            setSubmittedQuery(query);
            setSubmittedQueryNonce((prev) => prev + 1);
            if (!isChatOpen) {
                setIsChatOpen(true);
            }
            setQuery('');
        }
    };

    const handleInputKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && query.trim()) {
            e.preventDefault();
            handleSubmitQuestion();
        }
    };

    const handleCopy = async () => {
        if (!await controller.flush()) return;
        const meeting = controller.snapshot().meeting;
        let textToCopy = '';
        if (activeTab === 'transcript' && meeting.transcript) {
            textToCopy = meeting.transcript.map(t => {
                const speaker = resolveSpeakerIdentity(t).label;
                return `[${formatTime(t.timestamp)}] ${speaker}: ${t.text}`;
            }).join('\n');
        } else if (activeTab === 'usage' && meeting.usage) {
            textToCopy = meeting.usage.map(u => u.card
                ? [`[${formatTime(u.timestamp)}] 会议辅助 · ${cardStatusLabels[u.card.status]}`, u.question, cardContext(u.card), u.answer].filter(Boolean).join('\n')
                : `问：${u.question || ''}\n答：${u.answer || ''}`).join('\n\n');
        }

        if (!textToCopy) return;

        try {
            await navigator.clipboard.writeText(textToCopy);
            setIsCopied(true);
            setTimeout(() => setIsCopied(false), 2000);
        } catch (err) {
            console.error('Failed to copy content:', err);
        }
    };

    const handleRunTranscriptSkill = async (skill: SkillSummary) => {
        if (!await controller.flush()) return;
        const meeting = controller.snapshot().meeting;
        if (typeof window.electronAPI?.transcriptSkillRun !== 'function') {
            setSkillExportStatus({ message: '技能导出桥接不可用，请重启应用后重试。', error: true });
            return;
        }

        const transcriptMarkdown = formatTranscriptForSkill(meeting.transcript);
        if (!transcriptMarkdown) {
            setSkillExportStatus({ message: '没有可用的转录内容。', error: true });
            return;
        }
        setRunningSkillId(skill.id);
        setSkillExportStatus({ message: `正在使用“${skill.name}”处理转录...` });
        try {
            const result = await window.electronAPI.transcriptSkillRun({
                skillId: skill.id,
                meetingId: meeting.id,
                meetingTitle: meeting.title,
                transcriptMarkdown,
            });

            if (!result?.success || !result.filePath) {
                setSkillExportStatus({ message: result?.error || '生成 Markdown 文件失败。', error: true });
                return;
            }

            setSkillExportStatus({ message: '已生成 Markdown 文件。', filePath: result.filePath });
            setSkillsMenuOpen(false);
        } catch (error: any) {
            setSkillExportStatus({ message: error?.message || '生成 Markdown 文件失败。', error: true });
        } finally {
            setRunningSkillId(null);
        }
    };

    const openExportPath = async (targetPath: string) => {
        if (typeof window.electronAPI?.openPath !== 'function') {
            setSkillExportStatus({ message: '打开文件桥接不可用，请重启应用后重试。', error: true });
            return;
        }
        const result = await window.electronAPI.openPath(targetPath);
        if (!result?.success) {
            setSkillExportStatus({ message: result?.error || '无法打开路径。', error: true });
        }
    };

    const textEditor = (label: string, value: string, change: (text: string) => void, multiline = true, onEditingChange?: (editing: boolean) => void) => (
        <EditableTextBlock key={label} ariaLabel={label} initialValue={value} onDraftChange={change}
            onSave={controller.flush} onFlush={controller.flush} multiline={multiline} onEditingChange={onEditingChange}
            className="text-sm text-text-secondary leading-relaxed px-2 py-1 rounded-sm" placeholder={label.includes('负责人') || label.includes('期限') ? '待确认' : '点击填写...'} />
    );
    const updateList = (field: 'keyPoints' | 'decisions' | 'openQuestions', index: number, text: string) => {
        const items = [...(controller.snapshot().meeting.detailedSummary?.[field] || [])];
        items[index] = text; controller.patch({ [field]: items });
    };
    const updateAction = (id: string, patch: { text?: string; owner?: string; deadline?: string }) => {
        const items = controller.snapshot().meeting.detailedSummary?.actionItemsStructured || [];
        controller.patch({ actionItemsStructured: items.map(item => item.id === id ? { ...item, ...patch } : item) });
    };
    const updateSection = (index: number, bullet: number | null, text: string) => {
        const sections = (controller.snapshot().meeting.detailedSummary?.sections || []).map(section => ({ ...section, bullets: [...section.bullets] }));
        if (bullet === null) sections[index].title = text; else sections[index].bullets[bullet] = text;
        controller.patch({ sections });
    };

    return (
        <div className="h-full w-full flex flex-col bg-bg-secondary text-text-secondary font-sans overflow-hidden">
            {/* Main Content */}
            <main className="flex-1 overflow-y-auto custom-scrollbar">
                <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.1, duration: 0.3 }}
                    className="max-w-4xl mx-auto px-8 py-8 pb-32" // Added pb-32 for floating footer clearance
                >
                    {/* Meta Info & Actions Row */}
                    <div className="flex items-start justify-between mb-6">
                        <div className="w-full pr-4">
                            {/* Date formatting could be improved to use meeting.date if it's an ISO string */}
                            <div className="text-xs text-text-tertiary font-medium mb-1">
                                {new Date(meeting.date).toLocaleDateString('zh-CN', { weekday: 'long', month: 'short', day: 'numeric' })}
                            </div>

                            {/* Editable Title */}
                            <EditableTextBlock
                                initialValue={meeting.title}
                                ariaLabel="会议标题" onSave={controller.flush} onFlush={controller.flush} onDraftChange={title => controller.patch({ title })}
                                tagName="h1"
                                className="text-3xl font-bold text-text-primary tracking-tight -ml-2 px-2 py-1 rounded-md transition-colors"
                                multiline={false}
                            />
                        </div>

                        {/* Moved Actions: Follow-up & Share (REMOVED per user request) */}
                        {/* <div className="flex items-center gap-2 mt-1"> ... </div> */}
                    </div>

                    <div role="status" aria-live="polite" className="mb-3 text-xs text-text-tertiary">
                        {saveStatus === 'pending' ? '有未保存修改' : saveStatus === 'saving' ? '正在保存...' : saveStatus === 'saved' ? '已保存' : saveStatus === 'invalid' ? '内容无效，请保留有效转录或填写具体行动项。删除行动项请使用删除。' : saveStatus === 'error' ? '保存失败，输入已保留。请重试后再离开或复制导出。' : saveStatus === 'conflict' ? '记录已变化，输入已保留。请选择重新加载或保留本次修改。' : ''}
                        {saveStatus === 'error' && <button className="ml-2 underline" onClick={async () => { if (await controller.retry()) setIdentityStatus(''); }}>重试保存</button>}
                        {saveStatus === 'conflict' && <>
                            <button className="ml-2 underline" onClick={() => void controller.reload()}>重新加载</button>
                            <button className="ml-2 underline" onClick={() => void controller.keepLocal()}>保留本次修改</button>
                        </>}
                    </div>
                    {/* Tabs */}
                    {/* Designing Tabs to match reference 1:1 (Dark Pill Container) */}
                    <div className="flex items-center justify-between mb-8">
                        <div className={`p-1 rounded-xl inline-flex items-center gap-0.5 ${isLight ? 'bg-[#E5E5EA] border border-black/[0.04]' : 'bg-[#121214] border border-white/[0.08]'}`}>
                            {[
                                { key: 'summary', label: '摘要' },
                                { key: 'transcript', label: '转录' },
                                { key: 'usage', label: 'AI 辅助记录' },
                            ].map(({ key: tab, label }) => (
                                <button
                                    key={tab}
                                    onClick={async () => { if (await controller.flush()) setActiveTab(tab as any); }}
                                    className={`
                                        relative px-3 py-1 text-[13px] font-medium rounded-lg transition-all duration-200 z-10
                                        ${activeTab === tab ? (isLight ? 'text-black' : 'text-[#E9E9E9]') : `${isLight ? 'text-text-secondary' : 'text-text-tertiary'} hover:text-text-primary`}
                                    `}
                                >
                                    {activeTab === tab && (
                                        <motion.div
                                            layoutId="activeTabBackground"
                                            className={`absolute inset-0 rounded-lg -z-10 shadow-sm ${isLight ? 'bg-white' : 'bg-[#3A3A3C]'}`}
                                            initial={false}
                                            transition={{ type: "spring", stiffness: 400, damping: 30 }}
                                        />
                                    )}
                                    {label}
                                </button>
                            ))}
                        </div>

                        <div className="relative flex items-center gap-3">
                            {canRunTranscriptSkill && (
                                <div ref={skillsMenuRef} className="relative">
                                    <button
                                        ref={skillsTriggerRef}
                                        aria-expanded={skillsMenuOpen}
                                        aria-controls="transcript-skills-menu"
                                        aria-haspopup="menu"
                                        onClick={() => setSkillsMenuOpen((open) => !open)}
                                        className="flex items-center gap-1.5 text-xs font-medium text-text-secondary hover:text-text-primary transition-colors"
                                    >
                                        <Sparkles size={14} />
                                        用技能处理
                                        <ChevronDown size={13} className={skillsMenuOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
                                    </button>

                                    {skillsMenuOpen && (
                                        <div id="transcript-skills-menu" role="menu" className={`absolute right-0 top-7 z-50 w-64 rounded-lg border shadow-xl overflow-hidden ${isLight ? 'bg-white border-black/[0.08]' : 'bg-[#1C1C1E] border-white/[0.10]'}`}>
                                            <div className="px-3 py-2 border-b border-border-subtle">
                                                <p className="text-xs font-semibold text-text-primary">选择技能</p>
                                                <p className="mt-0.5 text-[11px] leading-snug text-text-tertiary">将完整转录交给所选技能，生成 Markdown 文件。</p>
                                            </div>

                                            <div className="max-h-64 overflow-y-auto py-1">
                                                {skillsLoading && (
                                                    <p className="px-3 py-2 text-xs text-text-tertiary">正在加载技能...</p>
                                                )}
                                                {!skillsLoading && skills.length === 0 && (
                                                    <p className="px-3 py-2 text-xs text-text-tertiary">还没有可用技能</p>
                                                )}
                                                {!skillsLoading && skills.map((skill) => (
                                                    <button
                                                        key={skill.id}
                                                        onClick={() => handleRunTranscriptSkill(skill)}
                                                        disabled={Boolean(runningSkillId)}
                                                        className="w-full px-3 py-2 text-left hover:bg-bg-item-active/70 disabled:opacity-60 transition-colors"
                                                    >
                                                        <span className="flex items-center gap-2 text-xs font-medium text-text-primary">
                                                            <FileText size={13} />
                                                            <span className="truncate">{skill.name}</span>
                                                        </span>
                                                        {skill.description && (
                                                            <span className="mt-0.5 block truncate pl-5 text-[11px] text-text-tertiary">{skill.description}</span>
                                                        )}
                                                    </button>
                                                ))}
                                            </div>

                                            <div className="grid grid-cols-2 gap-1 border-t border-border-subtle p-1">
                                                <button
                                                    onClick={loadTranscriptSkills}
                                                    className="rounded-md px-2 py-1.5 text-xs text-text-secondary hover:bg-bg-item-active hover:text-text-primary"
                                                >
                                                    刷新技能
                                                </button>
                                                <button
                                                    onClick={() => window.electronAPI?.skillsOpenFolder?.()}
                                                    className="rounded-md px-2 py-1.5 text-xs text-text-secondary hover:bg-bg-item-active hover:text-text-primary inline-flex items-center justify-center gap-1"
                                                >
                                                    <FolderOpen size={12} />
                                                    技能文件夹
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {activeTab === 'summary' ? <div ref={shareRef} className="relative">
                                <button ref={shareTriggerRef} type="button" aria-haspopup="menu" aria-expanded={shareMenuOpen} disabled={sharePending}
                                    onClick={() => setShareMenuOpen(open => !open)}
                                    className="flex items-center gap-2 text-xs font-medium text-text-secondary hover:text-text-primary disabled:opacity-60">
                                    分享纪要 <ChevronDown size={14} />
                                </button>
                                {shareMenuOpen && <div role="menu" aria-label="分享纪要" className={`absolute right-0 top-7 z-50 w-40 rounded-lg border p-1 shadow-xl ${isLight ? 'bg-white border-black/10' : 'bg-[#1C1C1E] border-white/10'}`}>
                                    <button role="menuitem" autoFocus type="button" onClick={() => void handleShare('copy')} className="block w-full rounded px-3 py-2 text-left text-xs font-semibold text-text-primary hover:bg-bg-item-active focus-visible:outline">复制纪要</button>
                                    <button role="menuitem" type="button" onClick={() => void handleShare('word')} className="block w-full rounded px-3 py-2 text-left text-xs text-text-secondary hover:bg-bg-item-active focus-visible:outline">导出 Word</button>
                                </div>}
                            </div> : <button
                                onClick={handleCopy}
                                className="flex items-center gap-2 text-xs font-medium text-text-secondary hover:text-text-primary transition-colors"
                            >
                                {isCopied ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                                {isCopied ? '已复制' : activeTab === 'transcript' ? '复制完整转录' : '复制 AI 辅助记录'}
                            </button>}
                        </div>
                    </div>

                    {shareStatus && <p role="status" className="-mt-5 mb-6 text-right text-xs text-text-secondary">{shareStatus}</p>}

                    {skillExportStatus && (
                        <div className={`-mt-5 mb-6 flex flex-wrap items-center justify-end gap-2 text-xs ${skillExportStatus.error ? 'text-red-500' : 'text-text-tertiary'}`}>
                            <span>{skillExportStatus.message}</span>
                            {skillExportStatus.filePath && (
                                <>
                                    <button
                                        onClick={() => openExportPath(skillExportStatus.filePath!)}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-secondary px-2 py-1 font-medium text-text-secondary transition-colors hover:bg-bg-item-active hover:text-text-primary"
                                    >
                                        <FileText size={12} />
                                        打开文件
                                    </button>
                                    <button
                                        onClick={() => openExportPath(parentPathOf(skillExportStatus.filePath!))}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-secondary px-2 py-1 font-medium text-text-secondary transition-colors hover:bg-bg-item-active hover:text-text-primary"
                                    >
                                        <FolderOpen size={12} />
                                        打开文件夹
                                    </button>
                                </>
                            )}
                        </div>
                    )}

                    {/* Tab Content */}
                    <div className="space-y-8">
                        {/* Using standard divs for content, framer motion for layout */}
                        {activeTab === 'summary' && (
                            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                                {meeting.detailedSummary?.generationStatus === 'failed' && (
                                    <div className="rounded-lg border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning">
                                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                            <p>云端摘要暂时生成失败，会议转录已保存。</p>
                                            {meeting.isProcessed && (
                                                <button type="button" onClick={() => void retrySummary()} disabled={summaryRetryPending}
                                                    className="rounded-md border border-status-warning-border px-2 py-1 font-medium hover:underline disabled:opacity-60">
                                                    {summaryRetryPending ? '正在重新生成…' : '重新生成摘要'}
                                                </button>
                                            )}
                                        </div>
                                        <p role="status" className={summaryRetryError ? 'mt-2' : 'sr-only'}>
                                            {summaryRetryPending ? '正在重新生成摘要' : summaryRetryError}
                                        </p>
                                    </div>
                                )}

                                <div className="mb-6 pb-6 border-b border-border-subtle prose prose-sm max-w-none">
                                    <EditableTextBlock ariaLabel="摘要正文" initialValue={meeting.detailedSummary?.overview || ''}
                                        onSave={controller.flush} onFlush={controller.flush}
                                        onDraftChange={overview => controller.patch({ overview })}
                                        renderValue={value => <ReactMarkdown remarkPlugins={[remarkGfm]}>{value}</ReactMarkdown>}
                                        placeholder="点击填写摘要..." />
                                </div>
                                <section className="mb-8" aria-label="行动项清单">
                                    <div className="flex items-center justify-between mb-4">
                                        {textEditor('行动项标题', meeting.detailedSummary?.actionItemsTitle ?? '行动项', actionItemsTitle => controller.patch({ actionItemsTitle }), false)}
                                        <button onClick={() => controller.patch({ actionItemsStructured: [...(controller.snapshot().meeting.detailedSummary?.actionItemsStructured || []), { id: crypto.randomUUID(), text: '新行动项' }] })} className="text-xs text-text-tertiary hover:text-text-primary">添加行动项</button>
                                    </div>
                                    <ul className="space-y-3">
                                        {meeting.detailedSummary?.actionItemsStructured?.map((item, index) => (
                                            <li key={item.id} className="flex items-start gap-2 group">
                                                <div className="flex-1 min-w-0">
                                                    {textEditor(`行动项 ${index + 1} 内容`, item.text, text => updateAction(item.id, { text }))}
                                                    <div className="flex gap-4 text-xs text-text-tertiary">
                                                        <div>负责人{textEditor(`行动项 ${index + 1} 负责人`, item.owner || '', owner => updateAction(item.id, { owner }), false)}</div>
                                                        <div>期限{textEditor(`行动项 ${index + 1} 期限`, item.deadline || '', deadline => updateAction(item.id, { deadline }), false)}</div>
                                                    </div>
                                                </div>
                                                <button aria-label={`删除行动项 ${index + 1}`} className="text-xs text-text-tertiary hover:text-text-primary" onClick={() => controller.patch({ actionItemsStructured: (controller.snapshot().meeting.detailedSummary?.actionItemsStructured || []).filter(action => action.id !== item.id) })}>删除</button>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                                {(['keyPoints', 'decisions', 'openQuestions'] as const).map(field => (
                                    (meeting.detailedSummary?.[field]?.length || 0) > 0 && <section key={field} className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{field === 'keyPoints' ? textEditor('要点标题', meeting.detailedSummary?.keyPointsTitle ?? '要点', keyPointsTitle => controller.patch({ keyPointsTitle }), false) : field === 'decisions' ? '决策项' : '待确认事项'}</h2>
                                        <ul className="space-y-3">{meeting.detailedSummary?.[field]?.map((item, index) => (
                                            <li key={index}>{textEditor(`${field === 'keyPoints' ? '要点' : field === 'decisions' ? '决策' : '待确认事项'} ${index + 1}`, item, text => updateList(field, index, text))}</li>
                                        ))}</ul>
                                    </section>
                                ))}

                                {/* Phase 7 — Coaching insights (mode-specific opportunities). */}
                                {visibleCoachingInsights.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">辅导</h2>
                                        <ul className="space-y-3">
                                            {visibleCoachingInsights.map(insight => {
                                                const tone = insight.severity === 'warning'
                                                    ? 'border-amber-400/40 bg-amber-500/5'
                                                    : insight.severity === 'opportunity'
                                                        ? 'border-blue-400/40 bg-blue-500/5'
                                                        : 'border-text-tertiary/30 bg-transparent';
                                                return (
                                                    <li key={insight.id} className={`p-3 rounded-[10px] border ${tone}`}>
                                                        <p className="text-sm font-semibold text-text-primary">{insight.title}</p>
                                                        <p className="text-[12.5px] text-text-secondary mt-1 leading-relaxed">{insight.detail}</p>
                                                        {insight.evidence && (
                                                            <p className="text-[11px] text-text-tertiary mt-1.5 italic">"{insight.evidence}"</p>
                                                        )}
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    </section>
                                )}

                                {/* Phase 7 — Follow-up email draft. Selectable + copy-friendly. */}
                                {visibleFollowUpDraft && (
                                    <section className="mb-8">
                                        <div className="flex items-center justify-between mb-3">
                                            <h2 className="text-lg font-semibold text-text-primary">跟进草稿<span className="ml-2 text-xs font-normal text-text-tertiary">{followUpDraftNotice}</span></h2>
                                            <button
                                                type="button"
                                                onClick={handleCopyFollowUpDraft}
                                                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md bg-bg-tertiary hover:bg-bg-item-active text-text-secondary hover:text-text-primary border border-border-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                                            >
                                                {followUpCopyStatus === 'copied' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                                                {followUpCopyStatus === 'copied' ? '已复制' : '复制草稿'}
                                            </button>
                                        </div>
                                        {followUpCopyStatus === 'error' && (
                                            <p role="status" className="text-xs text-red-500 mb-3">复制失败，请重试或选中草稿手动复制。</p>
                                        )}
                                        <pre className="text-[12.5px] text-text-secondary leading-relaxed whitespace-pre-wrap font-sans select-text cursor-text p-3 rounded-[10px] border border-white/10 bg-white/[0.02]">{visibleFollowUpDraft}</pre>
                                    </section>
                                )}

                                {/* Mode-specific sections (when active mode has a notes template) */}
                                {meeting.detailedSummary?.sections && meeting.detailedSummary.sections.length > 0 && (
                                    <div className="space-y-8">
                                        {meeting.detailedSummary.sections.map((section, si) => (
                                            section.bullets.length > 0 && (
                                                <section key={si}>
                                                    <div className="flex items-center justify-between mb-4">
                                                        <h2 className="text-lg font-semibold text-text-primary">{textEditor(`分区 ${si + 1} 标题`, section.title, text => updateSection(si, null, text), false, controller.setSectionTitleEditing)}</h2>
                                                    </div>
                                                    <ul className="space-y-3">
                                                        {section.bullets.map((bullet, bi) => (
                                                            <li key={bi} className="flex items-start gap-3 group">
                                                                <div className="mt-2 w-1.5 h-1.5 rounded-full bg-text-secondary shrink-0" />
                                                                {textEditor(`分区 ${si + 1} 结论 ${bi + 1}`, bullet, text => updateSection(si, bi, text))}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </section>
                                            )
                                        ))}
                                    </div>
                                )}
                            </motion.div>
                        )}

                        {activeTab === 'transcript' && (
                            <motion.section initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                                {meeting.isProcessed && (meeting.editState?.transcriptRevision ?? 0) > (meeting.editState?.summarySourceRevision ?? 0) && <p role="status" className="mb-3 text-xs text-text-tertiary">记录已修改，摘要可能需要调整。</p>}
                                {identityStatus && <p role="status" className="mb-3 text-xs text-text-secondary">{identityStatus}</p>}
                                {meeting.transcript?.some(entry => resolveSpeakerIdentity(entry).source === 'unknown') && <p className="mb-3 text-xs text-text-tertiary">音源不代表人物身份；旧版本曾按音源标注。可点击身份标签纠正。</p>}
                                <TranscriptVirtualList
                                    meetingId={meeting.id}
                                    rows={visibleTranscriptRows}
                                    formatTime={formatTime}
                                    onIdentityChange={updateIdentity}
                                    onTextChange={controller.text}
                                    onTextBlur={() => { void controller.flush(); }}
                                    saving={identitySaving}
                                />
                            </motion.section>
                        )}

                        {activeTab === 'usage' && (
                            <motion.section initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-8 pb-10">
                                {meeting.usage?.map((interaction, i) => (
                                    <div key={i} className="space-y-4">
                                        {interaction.card ? (
                                            <div className="rounded-xl border border-border-subtle bg-bg-input px-4 py-3 space-y-2 break-words">
                                                <div className="flex items-center gap-2 text-xs text-text-tertiary">
                                                    <Sparkles className="w-3.5 h-3.5" />
                                                    会议辅助 · {cardStatusLabels[interaction.card.status]}
                                                    <span className="ml-auto tabular-nums">{formatTime(interaction.timestamp)}</span>
                                                </div>
                                                <p className="text-[15px] font-medium text-text-primary">{interaction.question}</p>
                                                <p className="whitespace-pre-wrap text-sm leading-relaxed text-text-secondary">{cardContext(interaction.card)}</p>
                                            </div>
                                        ) : interaction.question && (
                                            <div className="flex justify-end">
                                                <div className="bg-accent-primary text-white px-5 py-2.5 rounded-2xl rounded-tr-sm max-w-[80%] text-[15px] leading-relaxed shadow-sm">
                                                    {interaction.question}
                                                </div>
                                            </div>
                                        )}

                                        {/* AI Answer */}
                                        {interaction.answer && (
                                            <div className="flex items-start gap-4">
                                                <div className="mt-1 w-6 h-6 rounded-full bg-bg-input flex items-center justify-center border border-border-subtle shrink-0">
                                                    <img src={NativelyLogo} alt="AI" className="w-4 h-4 opacity-50 object-contain force-black-icon" />
                                                </div>
                                                <div>
                                                    {!interaction.card && <div className="text-[11px] text-text-tertiary mb-1.5 font-medium">{formatTime(interaction.timestamp)}</div>}
                                                    <div className="text-text-secondary text-[15px] leading-relaxed max-w-none">
                                                        <ReactMarkdown
                                                            remarkPlugins={[remarkGfm]}
                                                            components={{
                                                                h1: ({ node, ...props }) => <p className="text-[15px] text-text-secondary font-normal leading-relaxed mb-2 whitespace-pre-wrap" {...props} />,
                                                                h2: ({ node, ...props }) => <p className="text-[15px] text-text-secondary font-normal leading-relaxed mb-2 whitespace-pre-wrap" {...props} />,
                                                                h3: ({ node, ...props }) => <p className="text-[15px] text-text-secondary font-normal leading-relaxed mb-2 whitespace-pre-wrap" {...props} />,
                                                                p: ({ node, ...props }) => <p className="text-[15px] text-text-secondary font-normal leading-relaxed mb-2 whitespace-pre-wrap" {...props} />,
                                                                ul: ({ node, ...props }) => <ul className="list-disc ml-4 mb-2 space-y-1" {...props} />,
                                                                ol: ({ node, ...props }) => <ol className="list-decimal ml-4 mb-2 space-y-1" {...props} />,
                                                                li: ({ node, ...props }) => <li className="text-[15px] text-text-secondary font-normal" {...props} />,
                                                                strong: ({ node, ...props }) => <span className="font-normal text-text-secondary" {...props} />,
                                                                del: ({ node, ...props }) => <span {...props} />,
                                                                a: ({ node, ...props }: any) => <a className="text-blue-500 hover:underline" {...props} />,
                                                                pre: ({ children }: any) => <div className="not-prose mb-4">{children}</div>,
                                                                code: ({ node, inline, className, children, ...props }: any) => {
                                                                    const match = /language-(\w+)/.exec(className || '');
                                                                    const isInline = inline ?? false;
                                                                    const lang = match ? match[1] : '';

                                                                    return !isInline ? (
                                                                        <div className="my-3 rounded-xl overflow-hidden border border-white/[0.08] shadow-lg bg-zinc-800/60 backdrop-blur-md">
                                                                            <div className="bg-white/[0.04] px-3 py-1.5 border-b border-white/[0.08]">
                                                                                <span className="text-[10px] uppercase tracking-widest font-semibold text-white/40 font-mono">
                                                                                    {lang || 'CODE'}
                                                                                </span>
                                                                            </div>
                                                                            <div className="bg-transparent">
                                                                                <SyntaxHighlighter
                                                                                    language={lang || 'text'}
                                                                                    style={vscDarkPlus}
                                                                                    customStyle={{
                                                                                        margin: 0,
                                                                                        borderRadius: 0,
                                                                                        fontSize: '13px',
                                                                                        lineHeight: '1.6',
                                                                                        background: 'transparent',
                                                                                        padding: '16px',
                                                                                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
                                                                                    }}
                                                                                    wrapLongLines={true}
                                                                                    showLineNumbers={true}
                                                                                    lineNumberStyle={{ minWidth: '2.5em', paddingRight: '1.2em', color: 'rgba(255,255,255,0.2)', textAlign: 'right', fontSize: '11px' }}
                                                                                    {...props}
                                                                                >
                                                                                    {String(children).replace(/\n$/, '')}
                                                                                </SyntaxHighlighter>
                                                                            </div>
                                                                        </div>
                                                                    ) : (
                                                                        <code className="bg-bg-tertiary px-1.5 py-0.5 rounded text-[13px] font-mono text-text-primary border border-border-subtle whitespace-pre-wrap" {...props}>
                                                                            {children}
                                                                        </code>
                                                                    );
                                                                }
                                                            }}
                                                        >
                                                            {cleanMarkdown(interaction.answer || '')}
                                                        </ReactMarkdown>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                ))}
                                {!meeting.usage?.length && <p className="text-text-tertiary">本次会议没有记录到 AI 建议或问答。</p>}
                            </motion.section>
                        )}
                    </div>
                </motion.div>
            </main>

            {/* Floating Footer (Ask Bar) */}
            <div className={`absolute bottom-0 left-0 right-0 p-6 flex justify-center pointer-events-none ${isChatOpen ? 'z-50' : 'z-20'}`}>
                <div className="w-full max-w-[440px] relative group pointer-events-auto">
                    {/* Dark Glass Effect Input (Matching Reference) */}
                    <input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={handleInputKeyDown}
                        placeholder="询问本次会议..."
                        className="w-full pl-5 pr-12 py-3 bg-transparent backdrop-blur-[24px] backdrop-saturate-[140%] shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-white/20 rounded-full text-sm text-text-primary placeholder-text-tertiary/70 focus:outline-none transition-shadow duration-200"
                    />
                    <button
                        onClick={handleSubmitQuestion}
                        className={`absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full transition-all duration-200 border border-white/5 ${query.trim() ? 'bg-text-primary text-bg-primary hover:scale-105' : 'bg-bg-item-active text-text-primary hover:bg-bg-item-hover'
                            }`}
                    >
                        <ArrowUp size={16} className="transform rotate-45" />
                    </button>
                </div>
            </div>

            {/* Chat Overlay */}
            <MeetingChatOverlay
                isOpen={isChatOpen}
                onClose={() => {
                    setIsChatOpen(false);
                    setQuery('');
                    setSubmittedQuery('');
                    setSubmittedQueryNonce(0);
                }}
                meetingContext={{
                    id: meeting.id,  // Required for RAG queries
                    title: meeting.title,
                    summary: meeting.detailedSummary?.overview,
                    keyPoints: meeting.detailedSummary?.keyPoints,
                    actionItems: meeting.detailedSummary?.actionItemsStructured?.map(formatMeetingActionItem),
                    transcript: meeting.transcript
                }}
                initialQuery={submittedQuery}
                queryNonce={submittedQueryNonce}
                onNewQuery={(newQuery) => {
                    setSubmittedQuery(newQuery);
                    setSubmittedQueryNonce((prev) => prev + 1);
                }}
            />
        </div>
    );
});

export default MeetingDetails;
