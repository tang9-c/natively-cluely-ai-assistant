import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import packageJson from '../../package.json';
import {
    X, Mic, Speaker, Monitor, Keyboard, User, LifeBuoy, LogOut, Upload,
    ArrowUp, ArrowDown, ArrowLeft, ArrowRight,
    Camera, RotateCcw, Eye, Layout, MessageSquare, Crop,
    ChevronDown, ChevronUp, Check, BadgeCheck, Power, Palette, Sun, Moon, RefreshCw, Info, Globe, FlaskConical, Terminal, Settings, ExternalLink, Trash2,
    Sparkles, Pencil, Briefcase, Building2, Search, LibraryBig, MapPin, CheckCircle, HelpCircle, Zap, SlidersHorizontal, PointerOff,
    Star, AlertCircle, Gift, Cpu, Shield, Download, Cloud
} from 'lucide-react';
import { analytics } from '../lib/analytics/analytics.service';
import { AboutSection } from './AboutSection';
import { HelpSettings } from './settings/HelpSettings';
import { shouldShowHelpScrollHint } from './settings/helpScrollHint';
import { AIProvidersSettings } from './settings/AIProvidersSettings';
import { NativelyApiSettings } from './settings/NativelyApiSettings';
import { SkillsSettings } from './settings/SkillsSettings';
import { ResearchTabBody } from './settings/ResearchTabBody';
import { SpeakerVerificationSettings } from './settings/SpeakerVerificationSettings';
import { StorageManagement } from './settings/StorageManagement';
import { LocalWhisperModelPanel } from './LocalWhisperModelPanel';
import { LocalSenseVoiceModelPanel } from './LocalSenseVoiceModelPanel';
import { motion, AnimatePresence } from 'framer-motion';
import { useShortcuts } from '../hooks/useShortcuts';
import { isMac } from '../utils/platformUtils';
import { useResolvedTheme } from '../hooks/useResolvedTheme';
import {
    clampOverlayOpacity,
    getOverlayAppearance,
    OVERLAY_OPACITY_DEFAULT,
    OVERLAY_OPACITY_MIN,
    getDefaultOverlayOpacity,
} from '../lib/overlayAppearance';
import { getMeetingInterfaceTheme, setMeetingInterfaceTheme, type MeetingInterfaceTheme } from '../lib/meetingInterfaceTheme';
import { KeyRecorder } from './ui/KeyRecorder';
import icon from './icon.png';
import { formatLanguageLabel, getAiProviderLabel, getSpeechProviderLabel, getAudioDeviceOptions, getMeetingRetentionLabel } from '../utils/settingsDisplay';

// ---------------------------------------------------------------------------
// StarRating — renders filled/empty stars for culture ratings


// ---------------------------------------------------------------------------
// MockupNativelyInterface — fake in-meeting widget for the opacity preview
// ---------------------------------------------------------------------------
const MockupNativelyInterface = ({ opacity }: { opacity: number }) => {
    const resolvedTheme = useResolvedTheme();
    const appearance = useMemo(
        () => getOverlayAppearance(opacity, resolvedTheme),
        [opacity, resolvedTheme]
    );

    return (
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none select-none bg-transparent">
                {/* NativelyInterface Widget — opacity controlled by the slider */}
                <div
                    id="mockup-natively-interface"
                    className="flex flex-col items-center pointer-events-none -mt-56"
                >
                    {/* TopPill Replica */}
                    <div className="flex justify-center mb-2 select-none z-50">
                        <div className="flex items-center gap-2 rounded-full overlay-pill-surface backdrop-blur-md pl-1.5 pr-1.5 py-1.5" style={appearance.pillStyle}>
                            <div className="w-8 h-8 rounded-full flex items-center justify-center overflow-hidden overlay-icon-surface" style={appearance.iconStyle}>
                                <img
                                    src={icon}
                                    alt="CueUp"
                                    className="w-[24px] h-[24px] object-contain opacity-95 scale-105 force-black-icon"
                                    draggable="false"
                                />
                            </div>
                            <div className="flex items-center gap-2 px-4 py-1.5 rounded-full text-[12px] font-medium border overlay-chip-surface overlay-text-interactive" style={appearance.chipStyle}>
                                <ChevronUp className="w-3.5 h-3.5 opacity-70" />
                                <span className="opacity-80 tracking-wide">隐藏</span>
                            </div>
                            <div className="w-8 h-8 rounded-full flex items-center justify-center overlay-icon-surface overlay-text-primary" style={appearance.iconStyle}>
                                <div className="w-3.5 h-3.5 rounded-[3px] bg-red-400 opacity-80" />
                            </div>
                        </div>
                    </div>

                    {/* Main Interface Window Replica */}
                    <div className="relative w-[600px] max-w-full overlay-shell-surface overlay-shell-backdrop overlay-text-primary backdrop-blur-2xl border rounded-[24px] overflow-hidden flex flex-col pt-2 pb-3" style={appearance.shellStyle}>

                        {/* Rolling Transcript Bar */}
                        <div className="w-full flex justify-center py-2 px-4 border-b mb-1 overlay-transcript-surface" style={appearance.transcriptStyle}>
                            <p className="text-[13px] truncate max-w-[90%] font-medium overlay-text-primary">
                                <span className={`${resolvedTheme === 'light' ? 'text-blue-700' : 'text-blue-400'} mr-2 font-semibold`}>面试官</span>
                                <span className="opacity-95">你会如何优化当前算法？</span>
                            </p>
                        </div>

                        {/* Chat History Mock */}
                        <div className="flex-1 overflow-y-auto px-4 py-2 space-y-3">
                            <div className="flex justify-start">
                                <div className="max-w-[85%] px-4 py-3 text-[14px] leading-relaxed font-normal overlay-text-primary">
                                    <span className="font-semibold text-emerald-500 block mb-1">建议</span>
                                    可以用哈希表缓存中间结果，把时间复杂度从 O(n²) 降到 O(n)。
                                </div>
                            </div>
                        </div>

                        {/* Quick Actions */}
                        <div className="flex flex-nowrap justify-center items-center gap-1.5 px-4 pb-3 pt-3">
                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border shrink-0 overlay-chip-surface overlay-text-interactive" style={appearance.chipStyle}>
                                <Pencil className="w-3 h-3 opacity-70" /> 该说什么？
                            </div>
                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border shrink-0 overlay-chip-surface overlay-text-interactive" style={appearance.chipStyle}>
                                <MessageSquare className="w-3 h-3 opacity-70" /> 澄清
                            </div>
                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border shrink-0 overlay-chip-surface overlay-text-interactive" style={appearance.chipStyle}>
                                <RefreshCw className="w-3 h-3 opacity-70" /> 复盘
                            </div>
                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border shrink-0 overlay-chip-surface overlay-text-interactive" style={appearance.chipStyle}>
                                <HelpCircle className="w-3 h-3 opacity-70" /> 跟进问题
                            </div>
                            <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium min-w-[74px] shrink-0 border overlay-chip-surface overlay-text-interactive" style={appearance.chipStyle}>
                                <Zap className="w-3 h-3 opacity-70" /> 问 AI
                            </div>
                        </div>

                        {/* Input Area */}
                        <div className="px-3">
                            <div className="relative group">
                                <div className="w-full border rounded-xl pl-3 pr-10 py-2.5 h-[38px] flex items-center overlay-input-surface" style={appearance.inputStyle}>
                                    <span className="text-[13px] overlay-text-muted">询问屏幕或对话中的任何内容</span>
                                </div>
                            </div>

                            {/* Bottom Row */}
                            <div className="flex items-center justify-between mt-3 px-0.5">
                                <div className="flex items-center gap-1.5">
                                    <div className="flex items-center gap-2 px-3 py-1.5 border rounded-lg text-xs font-medium w-[140px] overlay-control-surface overlay-text-interactive" style={appearance.controlStyle}>
                                        <span className="truncate min-w-0 flex-1">Gemini 3 Flash</span>
                                        <ChevronDown size={14} className="shrink-0" />
                                    </div>
                                    <div className="w-px h-3 mx-1" style={appearance.dividerStyle} />
                                    <div className="w-7 h-7 flex items-center justify-center rounded-lg overlay-icon-surface overlay-text-muted" style={appearance.iconStyle}>
                                        <SlidersHorizontal className="w-3.5 h-3.5" />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
        </div>
    );
};

interface CustomSelectProps {
    label: string;
    icon: React.ReactNode;
    value: string;
    options: MediaDeviceInfo[];
    onChange: (value: string) => void;
    placeholder?: string;
}

const CustomSelect: React.FC<CustomSelectProps> = ({ label, icon, value, options, onChange, placeholder = "Select device" }) => {
    const [isOpen, setIsOpen] = useState(false);
    const containerRef = React.useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const selectedLabel = options.find(o => o.deviceId === value)?.label || placeholder;

    return (
        <div className="bg-bg-card rounded-xl p-4 border border-border-subtle" ref={containerRef}>
            {label && (
                <div className="flex items-center gap-2 mb-3">
                    <span className="text-text-secondary">{icon}</span>
                    <label className="text-xs font-medium text-text-primary uppercase tracking-wide">{label}</label>
                </div>
            )}

            <div className="relative">
                <button
                    onClick={() => setIsOpen(!isOpen)}
                    className="w-full bg-bg-input border border-border-subtle rounded-lg px-3 py-2.5 text-sm text-text-primary flex items-center justify-between hover:bg-bg-elevated transition-colors"
                >
                    <span className="truncate pr-4">{selectedLabel}</span>
                    <ChevronDown size={14} className={`text-text-secondary transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                </button>

                {isOpen && (
                    <div className="absolute top-full left-0 w-full mt-1 bg-bg-elevated border border-border-subtle rounded-lg shadow-xl z-50 max-h-48 overflow-y-auto animated fadeIn">
                        <div className="p-1 space-y-0.5">
                            {options.map((device) => (
                                <button
                                    key={device.deviceId}
                                    onClick={() => {
                                        onChange(device.deviceId);
                                        setIsOpen(false);
                                    }}
                                    className={`w-full text-left px-3 py-2 text-sm rounded-md flex items-center justify-between group transition-colors ${value === device.deviceId ? 'bg-bg-input hover:bg-bg-elevated text-text-primary' : 'text-text-secondary hover:bg-bg-input hover:text-text-primary'}`}
                                >
                                    <span className="truncate">{device.label || `Device ${device.deviceId.slice(0, 5)}...`}</span>
                                    {value === device.deviceId && <Check size={14} className="text-accent-primary" />}
                                </button>
                            ))}
                            {options.length === 0 && (
                                <div className="px-3 py-2 text-sm text-gray-500 italic">未找到设备</div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

interface ProviderOption {
    id: string;
    label: string;
    badge?: string | null;
    recommended?: boolean;
    desc: string;
    color: string;
    icon: React.ReactNode;
}

interface ProviderSelectProps {
    value: string;
    options: ProviderOption[];
    onChange: (value: string) => void;
}

const getProviderBadgeColor = (badge?: string | null, fallback?: string): string | undefined => {
    if (badge === 'Saved' || badge === '已保存') return 'green';
    return fallback;
};



const ProviderSelect: React.FC<ProviderSelectProps> = ({ value, options, onChange }) => {
    const isLight = useResolvedTheme() === 'light';
    const [isOpen, setIsOpen] = useState(false);
    const containerRef = React.useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const visibleOptions: ProviderOption[] = options.some(option => option.id === value) || !value || value === 'none' ? options : [{ id: value, label: getSpeechProviderLabel(value), desc: '沿用已保存的语音配置', color: 'gray', icon: <Mic size={14} /> }, ...options];
    const selected = visibleOptions.find(option => option.id === value);

    const getBadgeStyle = (color?: string) => {
        switch (color) {
            case 'blue': return 'bg-blue-500/10 text-blue-500 border-blue-500/20';
            case 'orange': return 'bg-orange-500/10 text-orange-500 border-orange-500/20';
            case 'purple': return 'bg-purple-500/10 text-purple-500 border-purple-500/20';
            case 'teal': return 'bg-teal-500/10 text-teal-500 border-teal-500/20';
            case 'cyan': return 'bg-cyan-500/10 text-cyan-500 border-cyan-500/20';
            case 'indigo': return 'bg-indigo-500/10 text-indigo-500 border-indigo-500/20';
            case 'green': return 'bg-green-500/10 text-green-500 border-green-500/20';
            default: return 'bg-gray-500/10 text-gray-500 border-gray-500/20';
        }
    };

    const getIconStyle = (color?: string, isSelectedItem: boolean = false) => {
        if (isSelectedItem) return 'bg-accent-primary text-white shadow-sm';
        // For unselected items in list or trigger
        switch (color) {
            case 'blue': return 'bg-blue-500/10 text-blue-600';
            case 'orange': return 'bg-orange-500/10 text-orange-600';
            case 'purple': return 'bg-purple-500/10 text-purple-600';
            case 'teal': return 'bg-teal-500/10 text-teal-600';
            case 'cyan': return 'bg-cyan-500/10 text-cyan-600';
            case 'indigo': return 'bg-indigo-500/10 text-indigo-600';
            case 'green': return 'bg-green-500/10 text-green-600';
            default: return 'bg-gray-500/10 text-gray-600';
        }
    };

    return (
        <div ref={containerRef} className="relative z-20 font-sans">
            <button
                onClick={() => setIsOpen(!isOpen)}
                className={`w-full group bg-bg-input border border-border-subtle hover:border-border-muted shadow-sm rounded-xl p-2.5 pr-3.5 flex items-center justify-between transition-all duration-200 outline-none focus:ring-2 focus:ring-accent-primary/20 ${isOpen ? 'ring-2 ring-accent-primary/20 border-accent-primary/50' : 'hover:shadow-md'}`}
            >
                {selected ? (
                    <div className="flex items-center gap-3 overflow-hidden">
                        <div className={`w-9 h-9 rounded-[10px] flex items-center justify-center shrink-0 transition-all duration-300 ${getIconStyle(selected.color)}`}>
                            {selected.icon}
                        </div>
                        <div className="min-w-0 flex-1 text-left">
                            <div className="flex items-center gap-2">
                                <span className="text-[13px] font-semibold text-text-primary truncate leading-tight">{selected.label}</span>
                                {selected.badge && <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wide ml-2 ${getBadgeStyle(getProviderBadgeColor(selected.badge, selected.color))}`}>{selected.badge}</span>}
                                {selected.recommended && <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wide ml-2 ${getBadgeStyle(selected.color)}`}>推荐</span>}
                            </div>
                            {/* Short description for trigger */}
                            <span className="text-[11px] text-text-tertiary truncate block leading-tight mt-0.5">{selected.desc}</span>
                        </div>
                    </div>
                ) : <span className="text-text-secondary px-2 text-sm">选择提供商</span>}
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-text-tertiary transition-transform duration-300 group-hover:bg-bg-input ${isOpen ? 'rotate-180 bg-bg-input text-text-primary' : ''}`}>
                    <ChevronDown size={14} strokeWidth={2.5} />
                </div>
            </button>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: 4, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 4, scale: 0.98 }}
                        transition={{ duration: 0.15, ease: "easeOut" }}
                        className={`absolute top-full left-0 w-full mt-2 backdrop-blur-xl rounded-xl shadow-2xl overflow-hidden ring-1 ring-black/5 ${isLight ? 'bg-bg-elevated border border-border-subtle' : 'bg-bg-elevated/90 border border-white/5'}`}
                    >
                        <div className="max-h-[320px] overflow-y-auto p-1.5 space-y-0.5 custom-scrollbar">
                            {visibleOptions.map(option => {
                                const isSelected = value === option.id;
                                return (
                                    <button
                                        key={option.id}
                                        onClick={() => { onChange(option.id); setIsOpen(false); }}
                                        className={`w-full rounded-[10px] p-2 flex items-center gap-3 transition-all duration-200 group relative ${isSelected ? (isLight ? 'bg-bg-item-active shadow-inner' : 'bg-white/10 shadow-inner') : (isLight ? 'hover:bg-bg-item-surface' : 'hover:bg-white/5')}`}
                                    >
                                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-transform duration-200 ${isSelected ? 'scale-100' : 'scale-95 group-hover:scale-100'} ${getIconStyle(option.color, false)}`}>
                                            {option.icon}
                                        </div>
                                        <div className="flex-1 min-w-0 text-left">
                                            <div className="flex items-center justify-between mb-0.5">
                                                <div className="flex items-center gap-2">
                                                    <span className={`text-[13px] font-medium transition-colors ${isSelected && !isLight ? 'text-white' : 'text-text-primary'}`}>{option.label}</span>
                                                    {option.badge && <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wide ${getBadgeStyle(getProviderBadgeColor(option.badge, option.color))}`}>{option.badge}</span>}
                                                    {option.recommended && <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wide ${getBadgeStyle(option.color)}`}>推荐</span>}
                                                </div>
                                                {isSelected && <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }}><Check size={14} className="text-accent-primary" strokeWidth={3} /></motion.div>}
                                            </div>
                                            <span className={`text-[11px] block truncate transition-colors ${isSelected && !isLight ? 'text-white/70' : 'text-text-tertiary'}`}>{option.desc}</span>
                                        </div>
                                        {/* Hover Indicator */}
                                        {!isSelected && <div className="absolute inset-0 rounded-[10px] ring-1 ring-inset ring-transparent group-hover:ring-border-subtle pointer-events-none" />}
                                    </button>
                                );
                            })}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

interface SettingsOverlayProps {
    isOpen: boolean;
    onClose: () => void;
    initialTab?: string;
}

type SettingsTab =
    | 'general'
    | 'natively-api'
    | 'ai-providers'
    | 'knowledge'
    | 'skills'
    | 'speaker-verification'
    | 'audio'
    | 'keybinds'
    | 'help'
    | 'about';

const SETTINGS_TABS = new Set<SettingsTab>([
    'general',
    'natively-api',
    'ai-providers',
    'knowledge',
    'skills',
    'speaker-verification',
    'audio',
    'keybinds',
    'help',
    'about',
]);

const normalizeSettingsTab = (tab: string): SettingsTab => {
    if (tab === 'research') return 'knowledge';
    return SETTINGS_TABS.has(tab as SettingsTab) ? tab as SettingsTab : 'general';
};

type SttLanguageCompatibility = {
    requestedLanguageKey: string;
    effectiveLanguageKey: string;
    willHonorSelection: boolean;
    reasonCode: 'AUTO_NORMALIZED_TO_ENGLISH' | 'MODEL_ENGLISH_ONLY' | 'PROVIDER_LANGUAGE_UNSUPPORTED' | 'SUPPORTED';
    message: string;
};

const screenRecordingFallbackReasons = new Set([
    'screen-recording-permission-denied',
    'screen-recording-stale-grant',
]);

const SettingsOverlay: React.FC<SettingsOverlayProps> = ({ isOpen, onClose, initialTab = 'general' }) => {
    const isLight = useResolvedTheme() === 'light';
    const [activeTab, setActiveTab] = useState<SettingsTab>(normalizeSettingsTab(initialTab));
    const settingsContentRef = useRef<HTMLDivElement>(null);
    const [showHelpScrollHint, setShowHelpScrollHint] = useState(false);

    const syncHelpScrollHint = useCallback(() => {
        const container = settingsContentRef.current;
        setShowHelpScrollHint(
            activeTab === 'help'
            && container !== null
            && shouldShowHelpScrollHint(container),
        );
    }, [activeTab]);

    // Sync active tab when modal opens
    useEffect(() => {
        if (isOpen && initialTab) {
            setActiveTab(normalizeSettingsTab(initialTab));
        }
    }, [isOpen, initialTab]);

    useEffect(() => {
        const container = settingsContentRef.current;
        if (!isOpen || !container || activeTab !== 'help') {
            setShowHelpScrollHint(false);
            return;
        }

        syncHelpScrollHint();
        const observer = new ResizeObserver(syncHelpScrollHint);
        observer.observe(container);
        const helpContent = container.querySelector('[data-help-scroll-content]');
        if (helpContent) {
            observer.observe(helpContent);
        }

        return () => observer.disconnect();
    }, [activeTab, isOpen, syncHelpScrollHint]);

    const { shortcuts, updateShortcut, resetShortcuts } = useShortcuts();
    const [isMousePassthrough, setIsMousePassthrough] = useState(false);
    const [openOnLogin, setOpenOnLogin] = useState(false);
    const [themeMode, setThemeMode] = useState<'system' | 'light' | 'dark'>('system');
    const [isThemeDropdownOpen, setIsThemeDropdownOpen] = useState(false);
    const [isAiLangDropdownOpen, setIsAiLangDropdownOpen] = useState(false);
    const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'available' | 'uptodate' | 'error'>('idle');
    const themeDropdownRef = React.useRef<HTMLDivElement>(null);
    const aiLangDropdownRef = React.useRef<HTMLDivElement>(null);
    const [meetingInterfaceTheme, setMeetingInterfaceThemeState] = useState<MeetingInterfaceTheme>(getMeetingInterfaceTheme);
    const [isInterfaceThemeDropdownOpen, setIsInterfaceThemeDropdownOpen] = useState(false);
    const interfaceThemeDropdownRef = React.useRef<HTMLDivElement>(null);


    const [verboseLogging, setVerboseLogging] = useState(false);
    const [meetingRetention, setMeetingRetention] = useState<'forever' | '7d' | '30d' | 'never'>('forever');
    const [showVerboseToast, setShowVerboseToast] = useState(false);
    const [qaReportToast, setQaReportToast] = useState<'success' | 'error' | null>(null);
    const [isExportingQaReport, setIsExportingQaReport] = useState(false);
    const verboseToastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    // Close dropdown when clicking outside
    // Sync with global state changes
    useEffect(() => {
        if (isOpen) {


            // Fetch true initial state from main process
            window.electronAPI?.getOverlayMousePassthrough?.().then(setIsMousePassthrough).catch(() => { });
            window.electronAPI?.getVerboseLogging?.().then(setVerboseLogging).catch(() => { });
            window.electronAPI?.getMeetingRetention?.().then(setMeetingRetention).catch(() => { });
        }
    }, [isOpen]);

    useEffect(() => {
        if (!showVerboseToast) return;
        verboseToastTimerRef.current = setTimeout(() => setShowVerboseToast(false), 5200);
        return () => {
            if (verboseToastTimerRef.current) clearTimeout(verboseToastTimerRef.current);
        };
    }, [showVerboseToast]);

    const handleExportQaReport = async () => {
        if (isExportingQaReport) return;
        setIsExportingQaReport(true);
        setQaReportToast(null);
        try {
            const result = await window.electronAPI?.exportQaReport?.();
            if (result?.cancelled) return;
            setQaReportToast(result?.success ? 'success' : 'error');
        } catch {
            setQaReportToast('error');
        } finally {
            setIsExportingQaReport(false);
            window.setTimeout(() => setQaReportToast(null), 4200);
        }
    };



    useEffect(() => {
        if (window.electronAPI?.onMeetingRetentionChanged) {
            const unsubscribe = window.electronAPI.onMeetingRetentionChanged(setMeetingRetention);
            return () => unsubscribe();
        }
    }, []);

    useEffect(() => {
        if (window.electronAPI?.onOverlayMousePassthroughChanged) {
            const unsubscribe = window.electronAPI.onOverlayMousePassthroughChanged((enabled: boolean) => {
                setIsMousePassthrough(enabled);
            });
            return () => unsubscribe();
        }
    }, []);

    useEffect(() => {
        if (window.electronAPI?.onSttLanguageAutoDetected) {
            const unsubscribe = window.electronAPI.onSttLanguageAutoDetected((bcp47: string) => {
                setAutoDetectedLanguage(bcp47);
            });
            return () => unsubscribe();
        }
    }, []);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (themeDropdownRef.current && !themeDropdownRef.current.contains(event.target as Node)) {
                setIsThemeDropdownOpen(false);
            }
            if (aiLangDropdownRef.current && !aiLangDropdownRef.current.contains(event.target as Node)) {
                setIsAiLangDropdownOpen(false);
            }
            if (interfaceThemeDropdownRef.current && !interfaceThemeDropdownRef.current.contains(event.target as Node)) {
                setIsInterfaceThemeDropdownOpen(false);
            }
        };

        if (isThemeDropdownOpen || isAiLangDropdownOpen || isInterfaceThemeDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isThemeDropdownOpen, isAiLangDropdownOpen, isInterfaceThemeDropdownOpen]);

    const [showTranscript, setShowTranscript] = useState(() => {
        const stored = localStorage.getItem('natively_interviewer_transcript');
        return stored !== 'false';
    });

    const [autoScroll, setAutoScroll] = useState(() => {
        const stored = localStorage.getItem('natively_auto_scroll');
        return stored === 'true';
    });

    // Recognition Language
    const [recognitionLanguage, setRecognitionLanguage] = useState('');
    const [selectedSttGroup, setSelectedSttGroup] = useState('');
    const [availableLanguages, setAvailableLanguages] = useState<Record<string, any>>({});
    const [autoDetectedLanguage, setAutoDetectedLanguage] = useState<string | null>(null);
    const [sttLanguageCompatibility, setSttLanguageCompatibility] = useState<SttLanguageCompatibility | null>(null);

    // AI Response Language
    const [aiResponseLanguage, setAiResponseLanguage] = useState('English');
    const [availableAiLanguages, setAvailableAiLanguages] = useState<any[]>([]);

    // Overlay Opacity state
    const [overlayOpacity, setOverlayOpacity] = useState<number>(() => {
        const stored = localStorage.getItem('natively_overlay_opacity');
        const parsed = stored ? parseFloat(stored) : NaN;
        // Treat missing value or the old default (0.65) as "not user-set"
        const isUserSet = Number.isFinite(parsed) && parsed !== OVERLAY_OPACITY_DEFAULT;
        return isUserSet ? clampOverlayOpacity(parsed) : getDefaultOverlayOpacity();
    });

    // When the theme changes and the user hasn't saved a custom value, reset to theme-aware default
    const resolvedTheme = useResolvedTheme();
    useEffect(() => {
        const stored = localStorage.getItem('natively_overlay_opacity');
        const parsed = stored ? parseFloat(stored) : NaN;
        const isUserSet = Number.isFinite(parsed) && parsed !== OVERLAY_OPACITY_DEFAULT;
        if (!isUserSet) {
            setOverlayOpacity(getDefaultOverlayOpacity());
        }
    }, [resolvedTheme]);


    // Live preview state — true while the user is holding down the slider
    const [isPreviewingOpacity, setIsPreviewingOpacity] = useState(false);
    const [previewOverlayOpacity, setPreviewOverlayOpacity] = useState(overlayOpacity);

    // Ref to hold the latest opacity value without triggering renders during drag
    const latestOpacityRef = React.useRef(overlayOpacity);

    const handleOpacityChange = (val: number) => {
        // DOM-direct updates for 0-lag 60fps drag (bypasses React reconciliation)
        const percentText = `${Math.round(val * 100)}%`;
        document.querySelectorAll('.opacity-percent-label').forEach(el => el.textContent = percentText);
        setPreviewOverlayOpacity(val);
        latestOpacityRef.current = val;

        // Broadcast IPC in real-time so actual meeting overlay tracks slider instantly
        // (safe to do at 60fps, does not trigger React renders)
        window.electronAPI?.setOverlayOpacity?.(val);
    };

    // Bug fix #3: keep latestOpacityRef in sync when overlayOpacity changes outside of a drag
    // (e.g. on first mount, or if another part of code updates it)
    useEffect(() => {
        latestOpacityRef.current = overlayOpacity;
        setPreviewOverlayOpacity(overlayOpacity);
    }, [overlayOpacity]);

    // Bug fix #3 (close-during-drag): if the overlay closes while the user is still dragging,
    // restore all DOM state so nothing is left in a broken state.
    useEffect(() => {
        if (!isOpen && isPreviewingOpacity) {
            stopPreviewingOpacity();
        }
    }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

    const startPreviewingOpacity = () => {
        // Bug fix #5: guard against rapid repeated calls (double pointerDown / touch events)
        if (isPreviewingOpacity) return;

        // Direct DOM mutation for sub-millisecond instant hide (bypassing slow React tree diffs)
        document.body.classList.add('disable-transitions');

        const backdrop = document.getElementById('settings-backdrop');
        const wrapper = document.getElementById('settings-panel-wrapper');
        const panel = document.getElementById('settings-panel');
        const card = document.getElementById('opacity-slider-card');
        const mockup = document.getElementById('settings-mockup-wrapper');
        const launcher = document.getElementById('launcher-container');

        if (backdrop) {
            backdrop.style.backgroundColor = 'transparent';
            backdrop.style.backdropFilter = 'none';
            backdrop.style.transition = 'none';
        }
        if (wrapper) {
            wrapper.style.backgroundColor = 'transparent';
            wrapper.style.border = 'none';
            wrapper.style.boxShadow = 'none';
        }
        if (panel) {
            panel.style.visibility = 'hidden';
        }
        if (launcher) {
            launcher.style.visibility = 'hidden';
        }

        if (card) {
            card.style.visibility = 'visible';
            card.style.position = 'relative';
            card.style.zIndex = '9999';
        }
        if (mockup) {
            mockup.style.opacity = '1';
        }

        setPreviewOverlayOpacity(latestOpacityRef.current);
        setIsPreviewingOpacity(true);
    };

    const stopPreviewingOpacity = () => {
        // Direct DOM restoration
        document.body.classList.remove('disable-transitions');
        const backdrop = document.getElementById('settings-backdrop');
        const wrapper = document.getElementById('settings-panel-wrapper');
        const panel = document.getElementById('settings-panel');
        const card = document.getElementById('opacity-slider-card');
        const mockup = document.getElementById('settings-mockup-wrapper');
        const launcher = document.getElementById('launcher-container');

        if (backdrop) {
            backdrop.style.backgroundColor = '';
            backdrop.style.backdropFilter = '';
            backdrop.style.transition = '';
        }
        if (wrapper) {
            wrapper.style.backgroundColor = '';
            wrapper.style.border = '';
            wrapper.style.boxShadow = '';
        }
        if (panel) {
            panel.style.visibility = '';
        }
        if (launcher) {
            launcher.style.visibility = '';
        }

        if (card) {
            card.style.visibility = '';
            card.style.position = '';
            card.style.zIndex = '';
        }
        if (mockup) {
            // Bug fix #4: restore mockup to hidden (opacity 0) rather than leaving it visible
            mockup.style.opacity = '0';
        }

        setIsPreviewingOpacity(false);
        // Sync final dragged value back to React state (persists to localStorage + IPC via useEffect)
        setOverlayOpacity(latestOpacityRef.current);
        setPreviewOverlayOpacity(latestOpacityRef.current);
    };

    useEffect(() => {
        // Only persist to localStorage here. IPC is handled real-time in handleOpacityChange
        // to avoid a redundant extra call 150ms after every drag ends.
        const timeoutId = setTimeout(() => {
            localStorage.setItem('natively_overlay_opacity', String(overlayOpacity));
        }, 150);
        return () => clearTimeout(timeoutId);
    }, [overlayOpacity]);

    useEffect(() => {
        const loadLanguages = async () => {
            if (window.electronAPI?.getRecognitionLanguages) {
                const langs = await window.electronAPI.getRecognitionLanguages();
                setAvailableLanguages(langs);

                // Load stored preference or auto-detect
                const storedStt = await window.electronAPI.getSttLanguage();
                let currentLangKey = storedStt;

                if (!currentLangKey) {
                    const systemLocale = navigator.language;
                    // Try to find exact match or primary match
                    const match = Object.entries(langs).find(([_, config]: [string, any]) =>
                        config.bcp47 === systemLocale ||
                        config.iso639 === systemLocale ||
                        (config.alternates && config.alternates.includes(systemLocale))
                    );

                    currentLangKey = match ? match[0] : 'english-us';

                    // Save the auto-detected default
                    if (window.electronAPI?.setRecognitionLanguage) {
                        window.electronAPI.setRecognitionLanguage(currentLangKey);
                    }
                }

                setRecognitionLanguage(currentLangKey);

                // Initialize Group based on current language
                if (langs[currentLangKey]) {
                    setSelectedSttGroup(langs[currentLangKey].group);
                } else {
                    setSelectedSttGroup('English');
                }
            }

            if (window.electronAPI?.getAiResponseLanguages) {
                const aiLangs = await window.electronAPI.getAiResponseLanguages();
                // Sort: Auto first, English second, then alphabetical
                const sortedAiLangs = [...aiLangs].sort((a, b) => {
                    if (a.code === 'auto') return -1;
                    if (b.code === 'auto') return 1;
                    if (a.label === 'English') return -1;
                    if (b.label === 'English') return 1;
                    return a.label.localeCompare(b.label);
                });
                setAvailableAiLanguages(sortedAiLangs);

                const storedAi = await window.electronAPI.getAiResponseLanguage();
                setAiResponseLanguage(storedAi || 'auto');
            }
        };
        loadLanguages();
    }, []);

    const refreshSttLanguageCompatibility = useCallback(async () => {
        if (!window.electronAPI?.getSttLanguageCompatibility) return;
        try {
            const compatibility = await window.electronAPI.getSttLanguageCompatibility();
            setSttLanguageCompatibility(compatibility);
        } catch (error) {
            console.error('[Settings] Failed to load STT language compatibility:', error);
        }
    }, []);

    useEffect(() => {
        if (isOpen) {
            refreshSttLanguageCompatibility();
        }
    }, [isOpen, refreshSttLanguageCompatibility]);

    const handleLanguageChange = async (key: string) => {
        setRecognitionLanguage(key);
        setAutoDetectedLanguage(null);  // always reset — new session may detect a different language
        if (availableLanguages[key]) {
            setSelectedSttGroup(availableLanguages[key].group);
        }
        if (window.electronAPI?.setRecognitionLanguage) {
            await window.electronAPI.setRecognitionLanguage(key);
        }
        await refreshSttLanguageCompatibility();
    };

    const handleGroupChange = (group: string) => {
        setSelectedSttGroup(group);
        // Find default variant for this group (first one)
        const firstVariant = Object.entries(availableLanguages).find(([_, lang]) => lang.group === group);
        if (firstVariant) {
            handleLanguageChange(firstVariant[0]);
        }
    };

    // Helper to get unique groups
    const languageGroups = Array.from(new Set(Object.values(availableLanguages).map((l: any) => l.group)))
        .sort((a, b) => {
            if (a === 'Auto') return -1;
            if (b === 'Auto') return 1;
            if (a === 'English') return -1;
            if (b === 'English') return 1;
            return a.localeCompare(b);
        });

    // Helper to get variants for current group
    const currentGroupVariants = Object.entries(availableLanguages)

        .filter(([_, lang]) => lang.group === selectedSttGroup)
        .map(([key, lang]) => ({
            deviceId: key,
            label: formatLanguageLabel(lang.label),
            kind: 'audioinput' as MediaDeviceKind,
            groupId: '',
            toJSON: () => ({})
        }));

    const handleAiLanguageChange = async (key: string) => {
        if (!key) return;
        const previous = aiResponseLanguage;
        setAiResponseLanguage(key); // Optimistic update
        try {
            if (window.electronAPI?.setAiResponseLanguage) {
                const result = await window.electronAPI.setAiResponseLanguage(key);
                if (result && !result.success) {
                    // Rollback on explicit failure
                    setAiResponseLanguage(previous);
                    console.error('[Settings] Failed to set AI response language:', result.error);
                }
            }
        } catch (err) {
            // Rollback on exception
            setAiResponseLanguage(previous);
            console.error('[Settings] Exception setting AI response language:', err);
        }
    };


    // Sync transcript setting
    useEffect(() => {
        const handleStorage = () => {
            const stored = localStorage.getItem('natively_interviewer_transcript');
            setShowTranscript(stored !== 'false');
        };
        window.addEventListener('storage', handleStorage);
        return () => window.removeEventListener('storage', handleStorage);
    }, []);

    // Sync auto-scroll setting
    useEffect(() => {
        const handleStorage = () => {
            const stored = localStorage.getItem('natively_auto_scroll');
            setAutoScroll(stored === 'true');
        };
        window.addEventListener('storage', handleStorage);
        return () => window.removeEventListener('storage', handleStorage);
    }, []);

    useEffect(() => {
        const handleStorage = () => {
            setMeetingInterfaceThemeState(getMeetingInterfaceTheme());
        };
        window.addEventListener('storage', handleStorage);
        return () => window.removeEventListener('storage', handleStorage);
    }, []);

    // Theme Handlers
    const handleSetTheme = async (mode: 'system' | 'light' | 'dark') => {
        setThemeMode(mode);
        if (window.electronAPI?.setThemeMode) {
            await window.electronAPI.setThemeMode(mode);
        }
    };

    // Audio Settings
    const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
    const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
    const [selectedInput, setSelectedInput] = useState('');
    const [selectedOutput, setSelectedOutput] = useState('');
    const [micLevel, setMicLevel] = useState(0);
    const [useExperimentalSck, setUseExperimentalSck] = useState(false);
    const toggleExperimentalSck = () => {
        const newState = !useExperimentalSck;
        setUseExperimentalSck(newState);
        window.localStorage.setItem('useExperimentalSckBackend', newState ? 'true' : 'false');
    };
    // Most-recent device fallback notice. Populated by main process via
    // 'device-selection-applied' IPC when the saved device couldn't be opened
    // and the audio pipeline silently fell back to the system default.
    const [deviceFallbackNotice, setDeviceFallbackNotice] = useState<{
        kind: 'input' | 'output';
        requested: string | null;
        actual: string | null;
        reason?: string;
    } | null>(null);
    const isKnownScreenRecordingFallback = Boolean(
        deviceFallbackNotice?.kind === 'output' &&
        deviceFallbackNotice.reason &&
        screenRecordingFallbackReasons.has(deviceFallbackNotice.reason),
    );
    const canRepairScreenTcc = isKnownScreenRecordingFallback && deviceFallbackNotice?.reason === 'screen-recording-stale-grant';
    const [isRepairingScreenTcc, setIsRepairingScreenTcc] = useState(false);
    const handleRepairScreenTcc = useCallback(async () => {
        if (isRepairingScreenTcc) return;
        setIsRepairingScreenTcc(true);
        try {
            const result = await window.electronAPI?.repairTccPermission?.('screen');
            if (!result?.success && !result?.requiresRestart) {
                window.alert(result?.error || '权限缓存修复失败，请手动在系统设置中重新授予权限。');
                return;
            }

            const shouldRestart = window.confirm(`${result.error ? result.error + '\n' : '权限缓存已清理。'}立即重启 CueUp 吗？重启后请开始会议，并按系统提示重新授权。`);
            if (shouldRestart) {
                await window.electronAPI?.restartAfterTccRepair?.();
            } else {
                window.alert(`${result.error || '权限缓存已清理。'}请手动重启 CueUp，然后开始会议以重新授权。`);
            }
        } finally {
            setIsRepairingScreenTcc(false);
        }
    }, [isRepairingScreenTcc]);

    // STT Provider settings
    const [sttProvider, setSttProvider] = useState<'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt' | 'natively' | 'local-whisper' | 'local-sensevoice'>('none');
    const [groqSttModel, setGroqSttModel] = useState('whisper-large-v3-turbo');
    const [sttGroqKey, setSttGroqKey] = useState('');
    const [sttOpenaiKey, setSttOpenaiKey] = useState('');
    const [sttDeepgramKey, setSttDeepgramKey] = useState('');
    const [sttElevenLabsKey, setSttElevenLabsKey] = useState('');
    const [sttAzureKey, setSttAzureKey] = useState('');
    const [sttAzureRegion, setSttAzureRegion] = useState('eastus');
    const [sttIbmKey, setSttIbmKey] = useState('');
    const [sttOpenaiBaseUrl, setSttOpenaiBaseUrl] = useState('');
    const [sttTestStatus, setSttTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
    const [sttTestError, setSttTestError] = useState('');
    const [sttTestOnlyVerified, setSttTestOnlyVerified] = useState(false);
    const [sttSaving, setSttSaving] = useState(false);
    const [sttSaved, setSttSaved] = useState(false);
    const [speakerSeparationMode, setSpeakerSeparationMode] = useState<'auto' | 'off'>('auto');
    const [googleServiceAccountPath, setGoogleServiceAccountPath] = useState<string | null>(null);
    const [hasStoredSttGroqKey, setHasStoredSttGroqKey] = useState(false);
    const [hasStoredSttOpenaiKey, setHasStoredSttOpenaiKey] = useState(false);
    const [hasStoredDeepgramKey, setHasStoredDeepgramKey] = useState(false);
    const [hasStoredElevenLabsKey, setHasStoredElevenLabsKey] = useState(false);
    const [hasStoredAzureKey, setHasStoredAzureKey] = useState(false);
    const [hasStoredIbmWatsonKey, setHasStoredIbmWatsonKey] = useState(false);
    const [sttSonioxKey, setSttSonioxKey] = useState('');
    const [hasStoredSonioxKey, setHasStoredSonioxKey] = useState(false);
    const [sttDoubaoKey, setSttDoubaoKey] = useState('');
    const [hasStoredDoubaoKey, setHasStoredDoubaoKey] = useState(false);
    const [hasStoredNativelyKey, setHasStoredNativelyKey] = useState(false);
    const [isSttDropdownOpen, setIsSttDropdownOpen] = useState(false);
    const sttDropdownRef = React.useRef<HTMLDivElement>(null);
    const normalizeVisibleSttProvider = (
        provider?: string,
        hasQCloudKey = false,
    ): 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt' | 'natively' | 'local-whisper' | 'local-sensevoice' => {
        if (provider === 'natively') {
            return hasQCloudKey ? 'qcloud-stt' : 'local-sensevoice';
        }
        if (provider === 'qcloud-stt') return hasQCloudKey ? 'qcloud-stt' : 'local-sensevoice';
        if (
            provider === 'none'
            || provider === 'google'
            || provider === 'groq'
            || provider === 'openai'
            || provider === 'deepgram'
            || provider === 'elevenlabs'
            || provider === 'azure'
            || provider === 'ibmwatson'
            || provider === 'soniox'
            || provider === 'doubao'
            || provider === 'doubao-auc'
            || provider === 'local-whisper'
            || provider === 'local-sensevoice'
        ) {
            return provider === 'doubao' ? 'doubao-auc' : provider;
        }
        return 'doubao-auc';
    };

    // Close STT dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (sttDropdownRef.current && !sttDropdownRef.current.contains(event.target as Node)) {
                setIsSttDropdownOpen(false);
            }
        };
        if (isSttDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [isSttDropdownOpen]);

    // Load STT settings on mount
    useEffect(() => {
        const loadSttSettings = async () => {
            try {
                // @ts-ignore
                const creds = await window.electronAPI?.getStoredCredentials?.();
                if (creds) {
                    const hasQCloudKey = Boolean(creds.hasNativelyKey);
                    setHasStoredNativelyKey(hasQCloudKey);
                    setSttProvider(normalizeVisibleSttProvider(creds.sttProvider, hasQCloudKey));
                    if (creds.groqSttModel) setGroqSttModel(creds.groqSttModel);
                    setGoogleServiceAccountPath(creds.googleServiceAccountPath);
                    setHasStoredSttGroqKey(creds.hasSttGroqKey);
                    setHasStoredSttOpenaiKey(creds.hasSttOpenaiKey);
                    setHasStoredDeepgramKey(creds.hasDeepgramKey);
                    setHasStoredElevenLabsKey(creds.hasElevenLabsKey);
                    setHasStoredAzureKey(creds.hasAzureKey);
                    if (creds.azureRegion) setSttAzureRegion(creds.azureRegion);
                    setHasStoredIbmWatsonKey(creds.hasIbmWatsonKey);
                    setHasStoredSonioxKey(creds.hasSonioxKey || false);
                    setHasStoredDoubaoKey(creds.hasSttDoubaoKey || creds.hasDoubaoSttKey || false);

                    // Populate key fields so switching providers doesn't make saved keys appear gone
                    if (creds.sttGroqKey) setSttGroqKey(creds.sttGroqKey);
                    if (creds.sttOpenaiKey) setSttOpenaiKey(creds.sttOpenaiKey);
                    if (creds.sttDeepgramKey) setSttDeepgramKey(creds.sttDeepgramKey);
                    if (creds.sttElevenLabsKey) setSttElevenLabsKey(creds.sttElevenLabsKey);
                    if (creds.sttAzureKey) setSttAzureKey(creds.sttAzureKey);
                    if (creds.sttIbmKey) setSttIbmKey(creds.sttIbmKey);
                    if (creds.sttSonioxKey) setSttSonioxKey(creds.sttSonioxKey);
                    if (creds.sttDoubaoKey) setSttDoubaoKey(creds.sttDoubaoKey);
                    if (typeof creds.openAiSttBaseUrl === 'string') setSttOpenaiBaseUrl(creds.openAiSttBaseUrl);
                }
                const mode = await window.electronAPI?.getSpeakerSeparationMode?.();
                if (mode === 'auto' || mode === 'off') setSpeakerSeparationMode(mode);
                await refreshSttLanguageCompatibility();
            } catch (e) {
                console.error('Failed to load STT settings:', e);
            }
        };
        if (isOpen) loadSttSettings();
    }, [isOpen, refreshSttLanguageCompatibility]);

    // PR #173: Live-reload settings whenever the backend broadcasts a credentials change
    // (e.g., when the user saves an STT key in a different window, or main fires it after
    // a provider migration).
    useEffect(() => {
        if (!window.electronAPI?.onCredentialsChanged) return;
        const unsubscribe = window.electronAPI.onCredentialsChanged(() => {
            if (isOpen) {
                // Re-fetch credentials silently — purely additive, no state reset
                window.electronAPI?.getStoredCredentials?.().then((creds: any) => {
                    if (!creds) return;
                    const hasQCloudKey = Boolean(creds.hasNativelyKey);
                    setHasStoredNativelyKey(hasQCloudKey);
                    setSttProvider(normalizeVisibleSttProvider(creds.sttProvider, hasQCloudKey));
                    if (creds.groqSttModel) setGroqSttModel(creds.groqSttModel);
                    setHasStoredSttGroqKey(creds.hasSttGroqKey);
                    setHasStoredSttOpenaiKey(creds.hasSttOpenaiKey);
                    setHasStoredDeepgramKey(creds.hasDeepgramKey);
                    setHasStoredElevenLabsKey(creds.hasElevenLabsKey);
                    setHasStoredAzureKey(creds.hasAzureKey);
                    if (creds.azureRegion) setSttAzureRegion(creds.azureRegion);
                    setHasStoredIbmWatsonKey(creds.hasIbmWatsonKey);
                    setHasStoredSonioxKey(creds.hasSonioxKey || false);
                    setHasStoredDoubaoKey(creds.hasSttDoubaoKey || creds.hasDoubaoSttKey || false);
                    // Mirror the initial-load behavior: repopulate the masked key values so
                    // a save in one window shows the new masked key in the input of this
                    // window. Skips empty values to avoid clobbering a value the user is
                    // currently editing.
                    if (creds.sttGroqKey) setSttGroqKey(creds.sttGroqKey);
                    if (creds.sttOpenaiKey) setSttOpenaiKey(creds.sttOpenaiKey);
                    if (creds.sttDeepgramKey) setSttDeepgramKey(creds.sttDeepgramKey);
                    if (creds.sttElevenLabsKey) setSttElevenLabsKey(creds.sttElevenLabsKey);
                    if (creds.sttAzureKey) setSttAzureKey(creds.sttAzureKey);
                    if (creds.sttIbmKey) setSttIbmKey(creds.sttIbmKey);
                    if (creds.sttSonioxKey) setSttSonioxKey(creds.sttSonioxKey);
                    if (creds.sttDoubaoKey) setSttDoubaoKey(creds.sttDoubaoKey);
                    if (typeof creds.openAiSttBaseUrl === 'string') setSttOpenaiBaseUrl(creds.openAiSttBaseUrl);
                }).catch(() => { /* silently ignore */ });
                window.electronAPI?.getSpeakerSeparationMode?.()
                    .then((mode) => {
                        if (mode === 'auto' || mode === 'off') setSpeakerSeparationMode(mode);
                    })
                    .catch(() => { /* silently ignore */ });
                refreshSttLanguageCompatibility().catch(() => { /* silently ignore */ });
            }
        });
        return () => unsubscribe();
    }, [isOpen, refreshSttLanguageCompatibility]); // isOpen is checked inside the callback

    const handleSttProviderChange = async (provider: 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt' | 'natively' | 'local-whisper' | 'local-sensevoice') => {
        provider = provider === 'doubao' ? 'doubao-auc' : provider;
        setSttProvider(provider);
        setIsSttDropdownOpen(false);
        setSttTestStatus('idle');
        setSttTestError('');
        setSttTestOnlyVerified(false);
        try {
            // @ts-ignore
            await window.electronAPI?.setSttProvider?.(provider);
            await refreshSttLanguageCompatibility();
        } catch (e) {
            console.error('Failed to set STT provider:', e);
        }
    };

    const handleSpeakerSeparationModeChange = async (mode: 'auto' | 'off') => {
        setSpeakerSeparationMode(mode);
        try {
            const result = await window.electronAPI?.setSpeakerSeparationMode?.(mode);
            if (result && !result.success) {
                console.error('Failed to set speaker separation mode:', result.error);
            }
        } catch (e) {
            console.error('Failed to set speaker separation mode:', e);
        }
    };

    const speakerSeparationSupported =
        (sttProvider === 'doubao-auc' || sttProvider === 'qcloud-stt') &&
        (recognitionLanguage === 'auto' || recognitionLanguage === '' || recognitionLanguage === 'chinese' || /^zh[-_]/i.test(recognitionLanguage));
    const speakerSeparationStatus: 'off' | 'on' | 'unavailable' =
        speakerSeparationMode === 'off'
            ? 'off'
            : speakerSeparationSupported
                ? 'on'
                : 'unavailable';
    const speakerSeparationProviderLabel = sttProvider === 'qcloud-stt' ? 'QCLOUD API' : 'Doubao AUC';

    const handleSttKeySubmit = async (provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc', key: string) => {
        if (!key.trim()) return;

        // Reject masked/preview values that get rendered into the input after loading from disk.
        // The backend returns keys as `sk-...<last4>`; if the user clicks Save without replacing
        // the masked string we'd silently overwrite the real key with the masked placeholder.
        const masked = key.trim();
        if (/^sk-\.\.\./.test(masked) || /^sk-…/.test(masked) || /^•/.test(masked)) {
            setSttTestStatus('error');
            setSttTestError('输入框显示的是已保存 key 的遮罩值。请重新输入完整的 API key。');
            setSttSaving(false);
            return;
        }

        // Auto-test before saving
        setSttSaving(true);
        setSttTestStatus('testing');
        setSttTestError('');

        try {
            // @ts-ignore
            const testResult = await window.electronAPI?.testSttConnection?.(
                provider,
                key.trim(),
                provider === 'azure' ? sttAzureRegion : undefined
            );

            if (!testResult?.success) {
                setSttTestStatus('error');
                setSttTestError(testResult?.error || 'Validation failed. Key not saved.');
                setSttSaving(false);
                return; // Stop save
            }

            // If success, proceed to save
            setSttTestStatus('success');
            setTimeout(() => setSttTestStatus('idle'), 3000);

            if (provider === 'groq') {
                // @ts-ignore
                const result = await window.electronAPI?.setGroqSttApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredSttGroqKey(true);
            } else if (provider === 'openai') {
                // @ts-ignore
                const result = await window.electronAPI?.setOpenAiSttApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredSttOpenaiKey(true);
            } else if (provider === 'elevenlabs') {
                // @ts-ignore
                const result = await window.electronAPI?.setElevenLabsApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredElevenLabsKey(true);
            } else if (provider === 'azure') {
                // @ts-ignore
                const result = await window.electronAPI?.setAzureApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredAzureKey(true);
            } else if (provider === 'ibmwatson') {
                // @ts-ignore
                const result = await window.electronAPI?.setIbmWatsonApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredIbmWatsonKey(true);
            } else if (provider === 'soniox') {
                // @ts-ignore
                const result = await window.electronAPI?.setSonioxApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredSonioxKey(true);
            } else if (provider === 'doubao' || provider === 'doubao-auc') {
                // @ts-ignore
                const result = await window.electronAPI?.setDoubaoApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredDoubaoKey(true);
            } else {
                // @ts-ignore
                const result = await window.electronAPI?.setDeepgramApiKey?.(key.trim());
                if (!result?.success) {
                    setSttTestStatus('error');
                    setSttTestError(result?.error || '保存失败');
                    setSttSaving(false);
                    return;
                }
                setHasStoredDeepgramKey(true);
            }

            setSttSaved(true);
            setTimeout(() => setSttSaved(false), 2000);
        } catch (e: any) {
            console.error(`Failed to save ${provider} STT key:`, e);
            setSttTestStatus('error');
            setSttTestError(e.message || 'Validation failed');
        } finally {
            setSttSaving(false);
        }
    };

    const handleRemoveSttKey = async (provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc') => {
        if (!confirm(`Are you sure you want to remove the ${provider === 'ibmwatson' ? 'IBM Watson' : provider.charAt(0).toUpperCase() + provider.slice(1)} API key?`)) return;

        try {
            if (provider === 'groq') {
                // @ts-ignore
                await window.electronAPI?.setGroqSttApiKey?.('');
                setSttGroqKey('');
                setHasStoredSttGroqKey(false);
            } else if (provider === 'openai') {
                // @ts-ignore
                await window.electronAPI?.setOpenAiSttApiKey?.('');
                setSttOpenaiKey('');
                setHasStoredSttOpenaiKey(false);
            } else if (provider === 'elevenlabs') {
                // @ts-ignore
                await window.electronAPI?.setElevenLabsApiKey?.('');
                setSttElevenLabsKey('');
                setHasStoredElevenLabsKey(false);
            } else if (provider === 'azure') {
                // @ts-ignore
                await window.electronAPI?.setAzureApiKey?.('');
                setSttAzureKey('');
                setHasStoredAzureKey(false);
            } else if (provider === 'ibmwatson') {
                // @ts-ignore
                await window.electronAPI?.setIbmWatsonApiKey?.('');
                setSttIbmKey('');
                setHasStoredIbmWatsonKey(false);
            } else if (provider === 'soniox') {
                // @ts-ignore
                await window.electronAPI?.setSonioxApiKey?.('');
                setSttSonioxKey('');
                setHasStoredSonioxKey(false);
            } else if (provider === 'doubao' || provider === 'doubao-auc') {
                // @ts-ignore
                await window.electronAPI?.setDoubaoApiKey?.('');
                setSttDoubaoKey('');
                setHasStoredDoubaoKey(false);
            } else {
                // @ts-ignore
                await window.electronAPI?.setDeepgramApiKey?.('');
                setSttDeepgramKey('');
                setHasStoredDeepgramKey(false);
            }
        } catch (e) {
            console.error(`Failed to remove ${provider} STT key:`, e);
        }
    };

    const handleTestSttConnection = async () => {
        if (sttProvider === 'none' || sttProvider === 'google' || sttProvider === 'natively' || sttProvider === 'local-whisper' || sttProvider === 'local-sensevoice') return;

        // Always test the SAVED key from disk, not whatever happens to be in the input.
        // Rationale: the input is pre-populated with a masked preview (`sk-...xxxx`) on
        // open, so testing it would always fail. The whole point of this button is to
        // verify "is the key I previously saved still valid?", which only the stored
        // value can answer. If the user wants to test a freshly typed key, they should
        // click Save (which auto-tests as part of the save flow).
        setSttTestStatus('testing');
        setSttTestError('');
        setSttTestOnlyVerified(false);
        try {
            // @ts-ignore
            const result = await window.electronAPI?.testSavedSttConnection?.(
                sttProvider,
                sttProvider === 'azure' ? sttAzureRegion : undefined
            );
            if (result?.success) {
                setSttTestStatus('success');
                setSttTestOnlyVerified(true);
                setTimeout(() => setSttTestStatus('idle'), 3000);
                setTimeout(() => setSttTestOnlyVerified(false), 5000);
            } else if (result?.error === 'no_saved_key') {
                setSttTestStatus('error');
                setSttTestError(sttProvider === 'qcloud-stt'
                    ? 'QCLOUD API key 未配置。请先在 QCLOUD API 设置中保存 key。'
                    : '尚未保存该提供商的 API Key。请先点击保存。');
            } else {
                setSttTestStatus('error');
                setSttTestOnlyVerified(false);
                setSttTestError(result?.error || 'Connection failed');
            }
        } catch (e: any) {
            setSttTestStatus('error');
            setSttTestOnlyVerified(false);
            setSttTestError(e.message || 'Test failed');
        }
    };


    // Load stored credentials on mount




    const handleCheckForUpdates = async () => {
        if (updateStatus === 'checking') return;
        setUpdateStatus('checking');
        try {
            await window.electronAPI.checkForUpdates();
        } catch (error) {
            console.error("Failed to check for updates:", error);
            setUpdateStatus('error');
            setTimeout(() => setUpdateStatus('idle'), 3000);
        }
    };

    useEffect(() => {
        if (!isOpen) return;

        const unsubs = [
            window.electronAPI.onUpdateChecking(() => {
                setUpdateStatus('checking');
            }),
            window.electronAPI.onUpdateAvailable(() => {
                setUpdateStatus('available');
                // Don't close settings - let user see the button change to "Update Available"
            }),
            window.electronAPI.onUpdateNotAvailable(() => {
                setUpdateStatus('uptodate');
                setTimeout(() => setUpdateStatus('idle'), 3000);
            }),
            window.electronAPI.onUpdateError((err) => {
                console.error('[Settings] Update error:', err);
                setUpdateStatus('error');
                setTimeout(() => setUpdateStatus('idle'), 3000);
            })
        ];

        return () => unsubs.forEach(unsub => unsub());
    }, [isOpen, onClose]);



    useEffect(() => {
        if (isOpen) {
            // Load settings
            if (window.electronAPI?.getOpenAtLogin) {
                window.electronAPI.getOpenAtLogin().then(setOpenOnLogin);
            }
            if (window.electronAPI?.getThemeMode) {
                window.electronAPI.getThemeMode().then(({ mode }) => setThemeMode(mode));
            }

            // Load settings
            const loadDevices = async () => {
                try {
                    const [inputs, outputs, permissions] = await Promise.all([
                        // @ts-ignore
                        window.electronAPI?.getInputDevices() || Promise.resolve([]),
                        // @ts-ignore
                        window.electronAPI?.getOutputDevices() || Promise.resolve([]),
                        window.electronAPI?.checkPermissions().catch(() => null) || Promise.resolve(null)
                    ]);

                    // Map to shape compatible with CustomSelect (which expects MediaDeviceInfo-like objects)
                    const formatDevices = (devs: any[]) => devs.map(d => ({
                        deviceId: d.id,
                        label: d.name,
                        kind: 'audioinput' as MediaDeviceKind,
                        groupId: '',
                        toJSON: () => d
                    }));

                    const inputId = localStorage.getItem('preferredInputDeviceId') || 'default';
                    const outputId = localStorage.getItem('preferredOutputDeviceId') || 'default';
                    setInputDevices(formatDevices(getAudioDeviceOptions(inputs, inputId, !permissions || (permissions.platform === 'darwin' && permissions.microphone !== 'granted'))));
                    setOutputDevices(formatDevices(getAudioDeviceOptions(outputs, outputId)));

                    setSelectedInput(inputId);
                    setSelectedOutput(outputId);
                } catch (e) {
                    console.error("Error loading native devices:", e);
                }
            };
            loadDevices();
            window.addEventListener('focus', loadDevices);

            // Load Experimental SCK pref
            const savedSck = localStorage.getItem('useExperimentalSckBackend') === 'true';
            setUseExperimentalSck(savedSck);

            return () => window.removeEventListener('focus', loadDevices);
        }
    }, [isOpen, selectedInput, selectedOutput]); // Re-run if isOpen changes, or if selected devices are cleared

    // Listen for device-selection-applied so the user can see when their saved
    // device couldn't be opened and audio fell back to the system default.
    // Pre-fix this was silent: settings showed "AirPods" selected but capture
    // was actually using the built-in mic, leaving users to wonder why their
    // device choice "doesn't work".
    useEffect(() => {
        if (!window.electronAPI?.onDeviceSelectionApplied) return;
        const unsubscribe = window.electronAPI.onDeviceSelectionApplied((payload) => {
            if (payload.fellBack) {
                setDeviceFallbackNotice({
                    kind: payload.kind,
                    requested: payload.requested,
                    actual: payload.actual,
                    reason: payload.reason,
                });
            } else {
                // Successful apply for this kind — clear any stale notice that
                // pointed at the same channel.
                setDeviceFallbackNotice(prev =>
                    prev && prev.kind === payload.kind ? null : prev
                );
            }
        });
        return unsubscribe;
    }, []);

    // Use the native mic test path so device IDs stay consistent with the meeting runtime.
    useEffect(() => {
        if (isOpen && activeTab === 'audio') {
            const operationId = crypto.randomUUID();
            let disposed = false;
            let testRunning = false;
            let interrupted = false;
            const unsubscribe = window.electronAPI?.onAudioTestLevel?.((level) => {
                if (testRunning) setMicLevel(Math.max(0, Math.min(100, level * 100)));
            });
            const unsubscribeState = window.electronAPI?.onAudioTestState?.((state) => {
                if (state.operationId !== operationId || disposed) return;
                testRunning = state.status === 'running';
                if (!testRunning) { interrupted = true; setMicLevel(0); }
            });
            window.electronAPI?.startAudioTest(selectedInput || undefined, operationId).then((result) => {
                if (disposed || interrupted) return;
                testRunning = result.success;
                if (!result.success) setMicLevel(0);
                else if (result.usedDefaultFallback) setDeviceFallbackNotice({
                    kind: 'input', requested: selectedInput || null, actual: '系统默认麦克风',
                });
            }).catch(() => { if (!disposed) { testRunning = false; setMicLevel(0); } });

            return () => {
                disposed = true;
                testRunning = false;
                unsubscribe?.();
                unsubscribeState?.();
                void window.electronAPI?.stopAudioTest?.(operationId).catch(() => {});
                setMicLevel(0);
            };
        } else {
            setMicLevel(0);
            void window.electronAPI?.stopAudioTest?.().catch(() => {});
        }
    }, [isOpen, activeTab, selectedInput]);

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    id="settings-backdrop"
                    className={`fixed inset-0 z-50 flex items-center justify-center p-8 transition-colors duration-150 ${isPreviewingOpacity ? 'bg-transparent backdrop-blur-none' : 'bg-black/60 backdrop-blur-sm'}`}
                >
                    <motion.div
                        id="settings-panel-wrapper"
                        initial={{ scale: 0.94, opacity: 0, y: 20 }}
                        animate={{ scale: 1, opacity: 1, y: 0 }}
                        exit={{ scale: 0.94, opacity: 0, y: 20 }}
                        transition={{
                            type: "spring",
                            stiffness: 400,
                            damping: 32,
                            mass: 1
                        }}
                        className="bg-bg-elevated w-full max-w-4xl h-[80vh] rounded-2xl border border-border-subtle shadow-2xl overflow-hidden relative"
                    >
                        <div
                            id="settings-panel"
                            className="flex w-full h-full"
                            style={{ visibility: isPreviewingOpacity ? 'hidden' : 'visible' }}
                        >
                        {/* Sidebar */}
                        <div className="w-64 bg-bg-sidebar flex flex-col border-r border-border-subtle">
                            <div className="p-6">
                                <h2 className="font-semibold text-gray-400 text-xs uppercase tracking-wider mb-2">设置</h2>
                                <nav className="space-y-1">
                                    <button
                                        onClick={() => setActiveTab('general')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'general' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <Monitor size={16} /> 通用
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('natively-api')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'natively-api' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <Cloud size={16} className={activeTab === 'natively-api' ? 'text-blue-500' : 'text-blue-500/70'} />
                                        <span>{getAiProviderLabel('natively')}</span>
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('ai-providers')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'ai-providers' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <FlaskConical size={16} /> AI 提供商
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('knowledge')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'knowledge' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <LibraryBig size={16} /> 知识源
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('skills')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'skills' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <Sparkles size={16} className={activeTab === 'skills' ? 'text-accent-primary' : 'text-text-secondary'} /> 技能
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('speaker-verification')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'speaker-verification' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <User size={16} className={activeTab === 'speaker-verification' ? 'text-accent-primary' : 'text-text-secondary'} /> 我的声音
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('audio')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'audio' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <Mic size={16} /> 音频
                                    </button>
                                    <button
                                        onClick={() => setActiveTab('keybinds')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'keybinds' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <Keyboard size={16} /> 快捷键
                                    </button>

                                    <button
                                        onClick={() => setActiveTab('help')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-[13px] font-medium transition-colors flex items-center gap-3 ${activeTab === 'help' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <HelpCircle size={16} /> 设置与帮助
                                    </button>

                                    <button
                                        onClick={() => setActiveTab('about')}
                                        className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-3 ${activeTab === 'about' ? 'bg-bg-item-active text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50'}`}
                                    >
                                        <Info size={16} /> 关于
                                    </button>
                                </nav>
                            </div>

                            <div className="mt-auto p-6 border-t border-border-subtle">
                                <button
                                    onClick={() => window.electronAPI.quitApp()}
                                    className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-red-400 hover:bg-red-500/10 transition-colors flex items-center gap-3"
                                >
                                    <LogOut size={16} /> 退出 CueUp
                                </button>
                                <button onClick={onClose} className="group mt-2 w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-bg-item-active/50 transition-colors flex items-center gap-3">
                                    <X size={18} className="group-hover:text-red-500 transition-colors" /> 关闭
                                </button>
                            </div>
                        </div>

                        {/* Content */}
                        <div className="flex-1 min-w-0 relative overflow-hidden bg-bg-main">
                            <div
                                ref={settingsContentRef}
                                onScroll={syncHelpScrollHint}
                                className="h-full overflow-y-auto p-8"
                            >
                            {activeTab === 'general' && (
                                <div className="space-y-6 animated fadeIn">
                                    <button aria-label="初始设置" onClick={() => { void window.electronAPI.openOnboarding().then(result => { if (result.success) onClose(); }); }}
                                        className="no-drag mb-5 flex w-full items-center justify-between rounded-xl border border-border-muted bg-bg-elevated px-4 py-3 text-left text-sm font-medium text-text-primary hover:bg-bg-item-active focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary">
                                        初始设置 <span className="text-xs font-normal text-text-secondary">查看声音与 AI 设置</span>
                                    </button>
                                    <div className="space-y-3.5">
                                        {/* Mouse Passthrough Toggle — Adapted from public PR #113 */}
                                        <div className={`${isLight ? 'bg-bg-card' : 'bg-bg-item-surface'} rounded-xl p-5 border border-border-subtle flex items-center justify-between transition-all ${isMousePassthrough ? 'shadow-lg shadow-sky-500/10' : ''}`}>
                                            <div className="flex flex-col gap-1">
                                                <div className="flex items-center gap-2">
                                                    <PointerOff size={18} className={isMousePassthrough ? 'text-sky-400' : 'text-text-primary'} />
                                                    <h3 className="text-lg font-bold text-text-primary">鼠标穿透</h3>
                                                </div>
                                                <p className="text-xs text-text-secondary">
                                                    覆盖层保持可见,但允许所有鼠标点击穿透到下方的应用。
                                                </p>
                                            </div>
                                            <div
                                                onClick={() => {
                                                    const newState = !isMousePassthrough;
                                                    setIsMousePassthrough(newState);
                                                    window.electronAPI?.setOverlayMousePassthrough(newState);
                                                }}
                                                className={`w-11 h-6 rounded-full relative transition-colors cursor-pointer ${isMousePassthrough ? 'bg-sky-500' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                            >
                                                <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${isMousePassthrough ? 'translate-x-5' : 'translate-x-0'}`} />
                                            </div>
                                        </div>

                                        <div>
                                            <h3 className="text-lg font-bold text-text-primary mb-1">通用设置</h3>
                                            <p className="text-xs text-text-secondary mb-2">自定义 CueUp 的工作方式</p>

                                            <div className={`rounded-xl border ${isLight ? 'bg-bg-card border-border-subtle divide-y divide-border-subtle' : 'bg-transparent border-transparent divide-y divide-border-subtle/20'}`}>
                                            <div className="space-y-0">
                                                {/* Open at Login */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            openOnLogin
                                                                ? isLight
                                                                    ? 'border-indigo-500/30 text-indigo-600 bg-indigo-50/50'
                                                                    : 'border-indigo-500/40 text-indigo-400 bg-indigo-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <Power size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">登录时打开 CueUp</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">登录电脑时 CueUp 会自动打开</p>
                                                        </div>
                                                    </div>
                                                    <div
                                                        onClick={() => {
                                                            const newState = !openOnLogin;
                                                            setOpenOnLogin(newState);
                                                            window.electronAPI?.setOpenAtLogin(newState);
                                                        }}
                                                        className={`w-11 h-6 rounded-full relative transition-colors ${openOnLogin ? 'bg-accent-primary' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                                    >
                                                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${openOnLogin ? 'translate-x-5' : 'translate-x-0'}`} />
                                                    </div>
                                                </div>

                                                {/* Meeting Retention */}
                                                <div
                                                    className="flex items-start justify-between px-4 py-3 gap-4"
                                                    data-testid="meeting-retention-row"
                                                >
                                                    <div className="flex items-start gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            meetingRetention === 'never'
                                                                ? isLight
                                                                    ? 'border-emerald-500/30 text-emerald-600 bg-emerald-50/50'
                                                                    : 'border-emerald-500/40 text-emerald-400 bg-emerald-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <Shield size={20} />
                                                        </div>
                                                        <div className="flex-1">
                                                            <h3 className="text-sm font-bold text-text-primary">不保存会议</h3>
                                                            <p
                                                                className="text-xs text-text-secondary mt-0.5 leading-normal"
                                                                data-testid="meeting-retention-description"
                                                            >启用后,实时辅助正常工作,但会议结束时会丢弃转录、摘要和历史记录</p>
                                                            <p data-testid="meeting-retention-current" className="mt-1 text-xs text-text-secondary">当前策略：{getMeetingRetentionLabel(meetingRetention)}</p>
                                                        </div>
                                                    </div>
                                                    <div
                                                        onClick={() => {
                                                            const nextRetention = meetingRetention === 'never' ? 'forever' : 'never';
                                                            setMeetingRetention(nextRetention);
                                                            window.electronAPI?.setMeetingRetention?.(nextRetention);
                                                        }}
                                                        className={`w-11 h-6 rounded-full relative transition-colors cursor-pointer shrink-0 mt-2 ${meetingRetention === 'never' ? 'bg-emerald-500' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                                        role="switch"
                                                        aria-checked={meetingRetention === 'never'}
                                                        aria-label="不保存会议"
                                                    >
                                                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${meetingRetention === 'never' ? 'translate-x-5' : 'translate-x-0'}`} />
                                                    </div>
                                                </div>

                                                {/* Debug Logging */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            verboseLogging
                                                                ? isLight
                                                                    ? 'border-amber-500/30 text-amber-600 bg-amber-50/50'
                                                                    : 'border-amber-500/40 text-amber-400 bg-amber-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <Terminal size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">详细调试日志</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">输出详细的音频、语音转写和管线诊断信息</p>
                                                        </div>
                                                    </div>
                                                    <div
                                                        onClick={() => {
                                                            const newState = !verboseLogging;
                                                            setVerboseLogging(newState);
                                                            window.electronAPI?.setVerboseLogging?.(newState);
                                                            if (newState) {
                                                                setShowVerboseToast(true);
                                                            }
                                                        }}
                                                        className={`w-11 h-6 rounded-full relative transition-colors cursor-pointer ${verboseLogging ? 'bg-amber-500' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                                    >
                                                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${verboseLogging ? 'translate-x-5' : 'translate-x-0'}`} />
                                                    </div>
                                                </div>

                                                {/* Verbose logging toast */}
                                                <AnimatePresence>
                                                    {showVerboseToast && (
                                                        <motion.div
                                                            key="verbose-toast"
                                                            initial={{ opacity: 0, y: -6, height: 0 }}
                                                            animate={{ opacity: 1, y: 0, height: 'auto' }}
                                                            exit={{ opacity: 0, y: -4, height: 0 }}
                                                            transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
                                                            className="mx-4 mb-1 overflow-hidden"
                                                        >
                                                            <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20">
                                                                <div className="flex items-center gap-2.5 min-w-0">
                                                                    <Terminal size={14} className="text-amber-400 shrink-0" />
                                                                    <p className="text-xs text-amber-200/80 leading-snug truncate">
                                                                        日志已写入应用日志目录，可点击打开查看。
                                                                    </p>
                                                                </div>
                                                                <button
                                                                    onClick={() => window.electronAPI?.openLogFile?.()}
                                                                    className="shrink-0 text-[11px] font-medium text-amber-400 hover:text-amber-300 transition-colors px-2 py-0.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25"
                                                                >
                                                                    Open
                                                                </button>
                                                            </div>
                                                            {/* 5-second drain bar */}
                                                            <motion.div
                                                                className="h-[2px] bg-amber-500/40 rounded-b-xl"
                                                                initial={{ scaleX: 1, originX: 0 }}
                                                                animate={{ scaleX: 0 }}
                                                                transition={{ duration: 5, ease: 'linear', delay: 0.2 }}
                                                            />
                                                        </motion.div>
                                                    )}
                                                </AnimatePresence>

                                                {/* QA Report Export */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4 min-w-0">
                                                        <div className="w-10 h-10 bg-bg-item-surface rounded-lg border border-border-subtle text-text-tertiary flex items-center justify-center shrink-0">
                                                            <Download size={20} />
                                                        </div>
                                                        <div className="min-w-0">
                                                            <h3 className="text-sm font-bold text-text-primary">导出质量报告</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">生成最近 7 天的质量统计、遥测和调试日志支持包</p>
                                                        </div>
                                                    </div>
                                                    <button
                                                        onClick={handleExportQaReport}
                                                        disabled={isExportingQaReport}
                                                        className="shrink-0 text-xs font-medium text-accent-primary hover:text-accent-primary/80 disabled:opacity-60 transition-colors px-3 py-1.5 rounded-md bg-accent-primary/10 hover:bg-accent-primary/15"
                                                    >
                                                        {isExportingQaReport ? '导出中' : '导出'}
                                                    </button>
                                                </div>
                                                {qaReportToast && (
                                                    <div className="mx-4 mb-1 px-3 py-2 rounded-lg border border-border-subtle bg-bg-item-surface text-xs text-text-secondary">
                                                        {qaReportToast === 'success' ? 'Quality report exported' : 'Export failed. Please try again.'}
                                                    </div>
                                                )}

                                                {/* Interviewer Transcript */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            showTranscript
                                                                ? isLight
                                                                    ? 'border-blue-500/30 text-blue-600 bg-blue-50/50'
                                                                    : 'border-blue-500/40 text-blue-400 bg-blue-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <MessageSquare size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">面试官转录文本</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">显示面试官的实时转录文本</p>
                                                        </div>
                                                    </div>
                                                    <div
                                                        onClick={() => {
                                                            const newState = !showTranscript;
                                                            setShowTranscript(newState);
                                                            localStorage.setItem('natively_interviewer_transcript', String(newState));
                                                            window.dispatchEvent(new Event('storage'));
                                                        }}
                                                        className={`w-11 h-6 rounded-full relative transition-colors ${showTranscript ? 'bg-accent-primary' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                                    >
                                                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${showTranscript ? 'translate-x-5' : 'translate-x-0'}`} />
                                                    </div>
                                                </div>

                                                {/* Auto Scroll */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            autoScroll
                                                                ? isLight
                                                                    ? 'border-purple-500/30 text-purple-600 bg-purple-50/50'
                                                                    : 'border-purple-500/40 text-purple-400 bg-purple-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <ArrowDown size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">自动滚动</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">新回复到达时自动滚动到最新消息</p>
                                                        </div>
                                                    </div>
                                                    <div
                                                        onClick={() => {
                                                            const newState = !autoScroll;
                                                            setAutoScroll(newState);
                                                            localStorage.setItem('natively_auto_scroll', String(newState));
                                                            window.dispatchEvent(new Event('storage'));
                                                        }}
                                                        className={`w-11 h-6 rounded-full relative transition-colors cursor-pointer ${autoScroll ? 'bg-accent-primary' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                                    >
                                                        <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${autoScroll ? 'translate-x-5' : 'translate-x-0'}`} />
                                                    </div>
                                                </div>


                                                {/* Theme */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            themeMode !== 'system'
                                                                ? isLight
                                                                    ? 'border-violet-500/30 text-violet-600 bg-violet-50/50'
                                                                    : 'border-violet-500/40 text-violet-400 bg-violet-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <Palette size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">主题</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">自定义 CueUp 在您设备上的外观</p>
                                                        </div>
                                                    </div>

                                                    <div className="relative" ref={themeDropdownRef}>
                                                        <button
                                                            onClick={() => setIsThemeDropdownOpen(!isThemeDropdownOpen)}
                                                            className="bg-bg-component hover:bg-bg-elevated border border-border-subtle text-text-primary px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-2 min-w-[110px] justify-between"
                                                        >
                                                            <div className="flex items-center gap-2 overflow-hidden">
                                                                <span className="text-text-secondary shrink-0">
                                                                    {themeMode === 'system' && <Monitor size={14} />}
                                                                    {themeMode === 'light' && <Sun size={14} />}
                                                                    {themeMode === 'dark' && <Moon size={14} />}
                                                                </span>
                                                                <span className="capitalize text-ellipsis overflow-hidden whitespace-nowrap">{themeMode}</span>
                                                            </div>
                                                            <ChevronDown size={12} className={`shrink-0 transition-transform ${isThemeDropdownOpen ? 'rotate-180' : ''}`} />
                                                        </button>

                                                        {/* Dropdown Menu */}
                                                        {isThemeDropdownOpen && (
                                                            <div className="absolute right-0 top-full mt-1 min-w-full w-max bg-bg-elevated border border-border-subtle rounded-lg shadow-xl overflow-hidden z-20 p-1 animated fadeIn select-none">
                                                                {[
                                                                    { mode: 'system', label: 'System', icon: <Monitor size={14} /> },
                                                                    { mode: 'light', label: 'Light', icon: <Sun size={14} /> },
                                                                    { mode: 'dark', label: 'Dark', icon: <Moon size={14} /> }
                                                                ].map((option) => (
                                                                    <button
                                                                        key={option.mode}
                                                                        onClick={() => {
                                                                            handleSetTheme(option.mode as any);
                                                                            setIsThemeDropdownOpen(false);
                                                                        }}
                                                                        className={`w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors ${themeMode === option.mode ? 'text-text-primary bg-bg-item-active/50' : 'text-text-secondary hover:bg-bg-input hover:text-text-primary'}`}
                                                                    >
                                                                        <span className={themeMode === option.mode ? 'text-text-primary' : 'text-text-secondary group-hover:text-text-primary'}>{option.icon}</span>
                                                                        <span className="font-medium">{option.label}</span>
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Meeting Interface Style */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            meetingInterfaceTheme === 'liquid-glass'
                                                                ? isLight
                                                                    ? 'border-sky-500/30 text-sky-600 bg-sky-50/50'
                                                                    : 'border-sky-500/40 text-sky-400 bg-sky-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <Layout size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">会议界面风格</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">
                                                                {meetingInterfaceTheme === 'liquid-glass'
                                                                    ? '液态玻璃 — 借鉴 Apple 风格的透明覆盖层'
                                                                    : '默认覆盖层外观'}
                                                            </p>
                                                        </div>
                                                    </div>

                                                    <div className="relative" ref={interfaceThemeDropdownRef}>
                                                        <button
                                                            onClick={() => setIsInterfaceThemeDropdownOpen(!isInterfaceThemeDropdownOpen)}
                                                            className="bg-bg-component hover:bg-bg-elevated border border-border-subtle text-text-primary px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-2 min-w-[110px] justify-between"
                                                        >
                                                            <span className="text-ellipsis overflow-hidden whitespace-nowrap">
                                                                {meetingInterfaceTheme === 'liquid-glass' ? 'Liquid Glass' : 'Default'}
                                                            </span>
                                                            <ChevronDown size={12} className={`shrink-0 transition-transform ${isInterfaceThemeDropdownOpen ? 'rotate-180' : ''}`} />
                                                        </button>

                                                        {isInterfaceThemeDropdownOpen && (
                                                            <div className="absolute right-0 top-full mt-1 w-full bg-bg-elevated border border-border-subtle rounded-lg shadow-xl overflow-hidden z-20 p-1 animated fadeIn select-none">
                                                                {([
                                                                    { mode: 'default' as MeetingInterfaceTheme, label: 'Default' },
                                                                    { mode: 'liquid-glass' as MeetingInterfaceTheme, label: 'Liquid Glass' },
                                                                ] as const).map((option) => (
                                                                    <button
                                                                        key={option.mode}
                                                                        onClick={() => {
                                                                            setMeetingInterfaceTheme(option.mode);
                                                                            setMeetingInterfaceThemeState(option.mode);
                                                                            setIsInterfaceThemeDropdownOpen(false);
                                                                        }}
                                                                        className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors ${meetingInterfaceTheme === option.mode ? 'text-text-primary bg-bg-item-active/50' : 'text-text-secondary hover:bg-bg-input hover:text-text-primary'}`}
                                                                    >
                                                                        <span className="font-medium">{option.label}</span>
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                    {/* AI Response Language */}
                                                <div className="flex items-center justify-between px-4 py-3">
                                                    <div className="flex items-center gap-4">
                                                        <div className={`w-10 h-10 bg-bg-item-surface rounded-lg border flex items-center justify-center shrink-0 transition-all duration-200 ${
                                                            aiResponseLanguage !== 'auto'
                                                                ? isLight
                                                                    ? 'border-teal-500/30 text-teal-600 bg-teal-50/50'
                                                                    : 'border-teal-500/40 text-teal-400 bg-teal-500/5'
                                                                : 'border-border-subtle text-text-tertiary'
                                                        }`}>
                                                            <Globe size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">AI 响应语言</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">
                                                                {aiResponseLanguage === 'auto'
                                                                    ? '自动镜像用户的语言'
                                                                    : 'AI 建议和笔记使用的语言'
                                                                }
                                                            </p>
                                                        </div>
                                                    </div>

                                                    <div className="relative" ref={aiLangDropdownRef}>
                                                        <button
                                                            onClick={() => setIsAiLangDropdownOpen(!isAiLangDropdownOpen)}
                                                            className="bg-bg-component hover:bg-bg-elevated border border-border-subtle text-text-primary px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-2 min-w-[110px] justify-between"
                                                        >
                                                            <span className="capitalize text-ellipsis overflow-hidden whitespace-nowrap flex items-center gap-1">
                                                                {aiResponseLanguage === 'auto' ? 'Auto' : aiResponseLanguage}
                                                            </span>
                                                            <ChevronDown size={12} className={`shrink-0 transition-transform ${isAiLangDropdownOpen ? 'rotate-180' : ''}`} />
                                                        </button>

                                                        {/* Dropdown Menu */}
                                                        {isAiLangDropdownOpen && (
                                                            <div className="absolute right-0 top-full mt-1 min-w-full w-max bg-bg-elevated border border-border-subtle rounded-lg shadow-xl overflow-hidden z-20 p-1 animated fadeIn select-none max-h-60 overflow-y-auto custom-scrollbar">
                                                                {availableAiLanguages.map((option) => (
                                                                    <button
                                                                        key={option.code}
                                                                        onClick={() => {
                                                                            handleAiLanguageChange(option.code);
                                                                            setIsAiLangDropdownOpen(false);
                                                                        }}
                                                                        className={`w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors ${aiResponseLanguage === option.code ? 'text-text-primary bg-bg-item-active/50' : 'text-text-secondary hover:bg-bg-input hover:text-text-primary'}`}
                                                                    >
                                                                        {option.code === 'auto' ? (
                                                                            <span className="font-medium">自动</span>
                                                                        ) : (
                                                                            <span className="font-medium">{option.label}</span>
                                                                        )}
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Version */}
                                                <div className="flex items-start justify-between gap-4 px-4 py-3">
                                                    <div className="flex items-start gap-4">
                                                        <div className="w-10 h-10 bg-bg-item-surface rounded-lg border border-border-subtle flex items-center justify-center text-text-tertiary shrink-0">
                                                            <BadgeCheck size={20} />
                                                        </div>
                                                        <div>
                                                            <h3 className="text-sm font-bold text-text-primary">版本</h3>
                                                            <p className="text-xs text-text-secondary mt-0.5">
                                                                您当前正在使用 CueUp 版本 {packageJson.version}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <button
                                                        onClick={async () => {
                                                            if (updateStatus === 'available') {
                                                                try {
                                                                    if (window.electronAPI.platform === 'darwin') {
                                                                        onClose();
                                                                        return;
                                                                    }
                                                                    // @ts-ignore
                                                                    await window.electronAPI.downloadUpdate();
                                                                    onClose(); // Close settings to show the banner
                                                                } catch (err) {
                                                                    console.error("Failed to start download:", err);
                                                                }
                                                            } else {
                                                                handleCheckForUpdates();
                                                            }
                                                        }}
                                                        disabled={updateStatus === 'checking'}
                                                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors flex items-center justify-center gap-2 shrink-0 min-w-[110px] ${
                                                            updateStatus === 'checking'
                                                                ? 'bg-bg-input text-text-tertiary border-border-subtle cursor-wait'
                                                                : updateStatus === 'available'
                                                                    ? 'bg-accent-primary text-white border-accent-primary hover:bg-accent-secondary shadow-lg shadow-blue-500/20'
                                                                    : updateStatus === 'uptodate'
                                                                        ? 'bg-green-500/10 text-green-400 border-green-500/20'
                                                                        : updateStatus === 'error'
                                                                            ? 'bg-red-500/10 text-red-400 border-red-500/20'
                                                                            : 'bg-bg-component hover:bg-bg-elevated text-text-primary border-border-subtle'
                                                        }`}
                                                    >
                                                        {updateStatus === 'checking' ? (
                                                            <>
                                                                <RefreshCw size={14} className="animate-spin" />
                                                                Checking
                                                            </>
                                                        ) : updateStatus === 'available' ? (
                                                            <>
                                                                <ArrowDown size={14} />
                                                                Update
                                                            </>
                                                        ) : updateStatus === 'uptodate' ? (
                                                            <>
                                                                <Check size={14} />
                                                                Up to date
                                                            </>
                                                        ) : updateStatus === 'error' ? (
                                                            <>
                                                                <X size={14} />
                                                                Error
                                                            </>
                                                        ) : (
                                                            <>
                                                                <RefreshCw size={14} />
                                                                Check
                                                            </>
                                                        )}
                                                    </button>
                                                </div>
                                            </div>
                                            </div>

                                                {/* ------------------------------------------------------------------ */}
                                                {/* Interface Opacity (Stealth Mode)                                   */}
                                                {/* ------------------------------------------------------------------ */}
                                                <div
                                                    id="opacity-slider-card"
                                                    style={isPreviewingOpacity ? { visibility: 'visible', position: 'relative', zIndex: 9999 } : {}}
                                                    className={`${isLight ? 'bg-bg-card' : 'bg-bg-item-surface'} rounded-xl p-5 border border-border-subtle mt-4`}
                                                >
                                                    <div className="flex items-center justify-between mb-3">
                                                        <label className="flex items-center gap-2 text-xs font-medium text-text-secondary uppercase tracking-wide">
                                                            <Eye size={13} className="text-text-secondary" />
                                                            覆盖层不透明度
                                                        </label>
                                                        <span className="opacity-percent-label text-xs font-semibold text-text-primary tabular-nums">
                                                            {Math.round(overlayOpacity * 100)}%
                                                        </span>
                                                    </div>

                                                    <input
                                                        type="range"
                                                        min={OVERLAY_OPACITY_MIN}
                                                        max={1.0}
                                                        step={0.01}
                                                        defaultValue={overlayOpacity}
                                                        onChange={(e) => handleOpacityChange(parseFloat(e.target.value))}
                                                        onPointerDown={startPreviewingOpacity}
                                                        onPointerUp={stopPreviewingOpacity}
                                                        onPointerCancel={stopPreviewingOpacity}
                                                        onPointerLeave={stopPreviewingOpacity}
                                                        className="w-full h-1.5 rounded-full appearance-none bg-bg-input accent-accent-primary"
                                                        style={{ WebkitAppearance: 'none' } as React.CSSProperties}
                                                    />

                                                    <div className="flex justify-between mt-1.5">
                                                        <span className="text-[10px] text-text-tertiary">更多隐身</span>
                                                        <span className="text-[10px] text-text-tertiary">完全可见</span>
                                                    </div>

                                                    <p className="text-xs text-text-tertiary mt-2">
                                                        控制会议中覆盖层的可见性。{' '}
                                                        <span className="text-text-secondary">按住滑块可预览效果。</span>
                                                    </p>
                                                </div>

                                                <div className="mt-4">
                                                    <StorageManagement />
                                                </div>

                                        </div>

                                    </div>


                                </div>
                            )}

                            {activeTab === 'ai-providers' && (
                                <AIProvidersSettings />
                            )}
                            {activeTab === 'knowledge' && (
                                <ResearchTabBody />
                            )}
                            {activeTab === 'skills' && (
                                <SkillsSettings />
                            )}
                            {activeTab === 'natively-api' && (
                                <NativelyApiSettings />
                            )}
                            {activeTab === 'keybinds' && (
                                <div className="space-y-5 animated fadeIn select-text pb-4">
                                    <div className="flex items-start justify-between">
                                        <div>
                                            <h3 className="text-lg font-bold text-text-primary mb-1">键盘快捷键</h3>
                                            <p className="text-xs text-text-secondary">使用这些快捷键控制 CueUp 的常用操作。聊天类快捷键在会议悬浮窗模式下全局生效。</p>
                                        </div>
                                        <button
                                            onClick={resetShortcuts}
                                            className="flex items-center gap-2 px-4 py-1.5 rounded-full border border-border-subtle bg-bg-subtle/30 hover:bg-bg-subtle hover:border-green-500/30 transition-all duration-200 text-xs font-medium text-text-secondary hover:text-green-500 active:scale-95 mt-1"
                                        >
                                            <RotateCcw size={13} strokeWidth={2.5} />
                                            恢复默认
                                        </button>
                                    </div>

                                    <div className="grid gap-6">
                                        {/* General Category */}
                                        <div>
                                            <h4 className="text-sm font-bold text-text-primary mb-3">通用</h4>
                                            <div className="space-y-1">
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><Eye size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">切换可见性</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.toggleVisibility}
                                                        onSave={(keys) => updateShortcut('toggleVisibility', keys)}
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><PointerOff size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">切换鼠标穿透</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.toggleMousePassthrough}
                                                        onSave={(keys) => updateShortcut('toggleMousePassthrough', keys)}
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><MessageSquare size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">处理截图</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.processScreenshots}
                                                        onSave={(keys) => updateShortcut('processScreenshots', keys)}
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><Sparkles size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">截图并询问 AI</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.captureAndProcess}
                                                        onSave={(keys) => updateShortcut('captureAndProcess', keys)}
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><RotateCcw size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">重置 / 取消</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.resetCancel}
                                                        onSave={(keys) => updateShortcut('resetCancel', keys)}
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><Camera size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">截取屏幕</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.takeScreenshot}
                                                        onSave={(keys) => updateShortcut('takeScreenshot', keys)}
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between py-1.5 group">
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center"><Crop size={14} /></span>
                                                        <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">选择性截图</span>
                                                    </div>
                                                    <KeyRecorder
                                                        currentKeys={shortcuts.selectiveScreenshot}
                                                        onSave={(keys) => updateShortcut('selectiveScreenshot', keys)}
                                                    />
                                                </div>
                                            </div>
                                        </div>

                                        {/* Chat Category */}
                                        <div>
                                            <div className="mb-3">
                                                <h4 className="text-sm font-bold text-text-primary">聊天</h4>
                                            </div>
                                            <div className="space-y-1">
                                                {[
                                                    { id: 'whatToAnswer', label: '该说什么', icon: <Sparkles size={14} /> },
                                                    { id: 'clarify', label: '澄清', icon: <MessageSquare size={14} /> },
                                                    { id: 'dynamicAction4', label: '复盘 / 头脑风暴', icon: <RefreshCw size={14} /> },
                                                    { id: 'answer', label: '问 AI / 记录', icon: <Mic size={14} /> },
                                                    { id: 'codeHint', label: '获取代码提示', icon: <Zap size={14} /> },
                                                    { id: 'brainstorm', label: '头脑风暴方案', icon: <Zap size={14} /> },
                                                    { id: 'scrollUp', label: '向上滚动', icon: <ArrowUp size={14} /> },
                                                    { id: 'scrollDown', label: '向下滚动', icon: <ArrowDown size={14} /> },
                                                    { id: 'scrollLeft', label: '向左滚动（代码块）', icon: <ArrowLeft size={14} /> },
                                                    { id: 'scrollRight', label: '向右滚动（代码块）', icon: <ArrowRight size={14} /> },
                                                    { id: 'focusInput', label: '切换隐身输入', icon: <MessageSquare size={14} /> },
                                                ].map((item, i) => (
                                                    <div key={i} className="flex items-center justify-between py-1.5 group">
                                                        <div className="flex items-center gap-3">
                                                            <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center">{item.icon}</span>
                                                            <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">{item.label}</span>
                                                        </div>
                                                        <KeyRecorder
                                                            currentKeys={shortcuts[item.id as keyof typeof shortcuts]}
                                                            onSave={(keys) => updateShortcut(item.id as any, keys)}
                                                        />
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        {/* Window Category */}
                                        <div>
                                            <h4 className="text-sm font-bold text-text-primary mb-3">窗口</h4>
                                            <div className="space-y-1">
                                                {[
                                                    { id: 'moveWindowUp', label: '窗口上移', icon: <ArrowUp size={14} /> },
                                                    { id: 'moveWindowDown', label: '窗口下移', icon: <ArrowDown size={14} /> },
                                                    { id: 'moveWindowLeft', label: '窗口左移', icon: <ArrowLeft size={14} /> },
                                                    { id: 'moveWindowRight', label: '窗口右移', icon: <ArrowRight size={14} /> }
                                                ].map((item, i) => (
                                                    <div key={i} className="flex items-center justify-between py-1.5 group">
                                                        <div className="flex items-center gap-3">
                                                            <span className="text-text-tertiary group-hover:text-text-primary transition-colors w-5 flex justify-center">{item.icon}</span>
                                                            <span className="text-sm text-text-secondary font-medium group-hover:text-text-primary transition-colors">{item.label}</span>
                                                        </div>
                                                        <KeyRecorder
                                                            currentKeys={shortcuts[item.id as keyof typeof shortcuts]}
                                                            onSave={(keys) => updateShortcut(item.id as any, keys)}
                                                        />
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {activeTab === 'speaker-verification' && (
                                <div className="space-y-6 animated fadeIn">
                                    <div>
                                        <h3 className="text-lg font-bold text-text-primary mb-1">我的声音</h3>
                                        <p className="text-xs text-text-secondary mb-5">注册本机声音，让会议中你的发言被识别为 ME。</p>
                                        <SpeakerVerificationSettings />
                                    </div>
                                </div>
                            )}

                            {activeTab === 'audio' && (
                                <div className="space-y-6 animated fadeIn">
                                    {/* ── Speech Provider Section ── */}
                                    <div>
                                        <h3 className="text-lg font-bold text-text-primary mb-1">语音提供商</h3>
                                        <p className="text-xs text-text-secondary mb-5">选择用于将音频转写为文字的引擎。</p>

                                        <div className="space-y-4">
                                            <div className="bg-bg-card rounded-xl border border-border-subtle p-4 space-y-3">
                                                <label className="text-xs font-medium text-text-secondary block">语音提供商</label>
                                                <div role="group" aria-label="语音提供商" className="relative">
                                                    <ProviderSelect
                                                        value={sttProvider}
                                                        onChange={(val) => handleSttProviderChange(val as any)}
                                                        options={[
                                                            ...(hasStoredNativelyKey ? [{
                                                                id: 'qcloud-stt',
                                                                label: getSpeechProviderLabel('qcloud-stt'),
                                                                badge: '已保存',
                                                                desc: 'QCLOUD 定稿和说话人分离，安装本地 SenseVoice 后可显示临时字幕',
                                                                color: 'blue',
                                                                icon: <Cloud size={14} className="text-blue-500" />,
                                                            }] : []),
                                                            { id: 'doubao-auc', label: getSpeechProviderLabel('doubao-auc'), badge: hasStoredDoubaoKey ? '已保存' : null, desc: 'AUC 定稿和说话人分离，临时字幕使用另计费的 SAUC，未开通时仅定稿', color: 'orange', icon: <Mic size={14} /> },
                                                            { id: 'local-sensevoice', label: getSpeechProviderLabel('local-sensevoice'), badge: null, desc: '中文优先的本地语音转写', color: 'green', icon: <Cpu size={14} /> },
                                                        ]}
                                                    />
                                                </div>
                                            </div>

                                            {/* Groq Model Selector */}
                                            {sttProvider === 'groq' && (
                                                <div className="bg-bg-card rounded-xl border border-border-subtle p-4">
                                                    <label className="text-xs font-medium text-text-secondary mb-2.5 block">Whisper 模型</label>
                                                    <div className="grid grid-cols-2 gap-2">
                                                        {[
                                                            { id: 'whisper-large-v3-turbo', label: 'V3 Turbo', desc: '速度最快' },
                                                            { id: 'whisper-large-v3', label: 'V3', desc: '准确率最高' },
                                                        ].map((m) => (
                                                            <button
                                                                key={m.id}
                                                                onClick={async () => {
                                                                    setGroqSttModel(m.id);
                                                                    try {
                                                                        // @ts-ignore
                                                                        await window.electronAPI?.setGroqSttModel?.(m.id);
                                                                    } catch (e) {
                                                                        console.error('Failed to set Groq model:', e);
                                                                    }
                                                                }}
                                                                className={`rounded-lg px-3 py-2.5 text-left transition-all duration-200 ease-in-out active:scale-[0.98] ${groqSttModel === m.id
                                                                    ? 'bg-blue-600 text-white shadow-md'
                                                                    : 'bg-bg-input hover:bg-bg-elevated text-text-primary'
                                                                    }`}
                                                            >
                                                                <span className="text-sm font-medium block">{m.label}</span>
                                                                <span className={`text-[11px] transition-colors ${groqSttModel === m.id ? 'text-white/70' : 'text-text-tertiary'
                                                                    }`}>{m.desc}</span>
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}

                                            {/* Google Cloud Service Account */}
                                            {sttProvider === 'google' && (
                                                <div className="bg-bg-card rounded-xl border border-border-subtle p-4">
                                                    <label className="text-xs font-medium text-text-secondary mb-2 block">服务账号 JSON</label>
                                                    <div className="flex gap-2">
                                                        <div className="flex-1 bg-bg-input border border-border-subtle rounded-lg px-3 py-2 text-xs text-text-secondary font-mono truncate">
                                                            {googleServiceAccountPath
                                                                ? <span className="text-text-primary">{googleServiceAccountPath.split('/').pop()}</span>
                                                                : <span className="text-text-tertiary italic">未选择文件</span>}
                                                        </div>
                                                        <button
                                                            onClick={async () => {
                                                                // @ts-ignore
                                                                const result = await window.electronAPI?.selectServiceAccount?.();
                                                                if (result?.success && result.path) {
                                                                    setGoogleServiceAccountPath(result.path);
                                                                }
                                                            }}
                                                            className="px-3 py-2 bg-bg-input hover:bg-bg-elevated border border-border-subtle rounded-lg text-xs font-medium text-text-primary transition-colors flex items-center gap-2"
                                                        >
                                                            <Upload size={14} /> 选择文件
                                                        </button>
                                                    </div>
                                                    <p className="text-[10px] text-text-tertiary mt-2">
                                                        Google Cloud Speech-to-Text 需要服务账号 JSON。
                                                    </p>
                                                </div>
                                            )}

                                            {/* API Key Input (non-Google providers) */}
                                            {sttProvider !== 'google' && sttProvider !== 'local-whisper' && sttProvider !== 'local-sensevoice' && sttProvider !== 'natively' && sttProvider !== 'qcloud-stt' && sttProvider !== 'none' && (
                                                <div className="bg-bg-card rounded-xl border border-border-subtle p-4 space-y-3">
                                                    <label className="text-xs font-medium text-text-secondary block">
                                                        {sttProvider === 'groq' ? 'Groq' : sttProvider === 'openai' ? 'OpenAI STT' : sttProvider === 'elevenlabs' ? 'ElevenLabs' : sttProvider === 'azure' ? 'Azure' : sttProvider === 'ibmwatson' ? 'IBM Watson' : sttProvider === 'soniox' ? 'Soniox' : sttProvider === 'doubao' || sttProvider === 'doubao-auc' ? 'Doubao' : 'Deepgram'} API Key
                                                    </label>
                                                    {sttProvider === 'openai' && (
                                                        <p className="text-[10px] text-text-tertiary mb-1.5">
                                                            这个密钥独立于主 AI 提供商密钥。
                                                        </p>
                                                    )}
                                                    <div className="flex gap-2">
                                                        <input
                                                            type="password"
                                                            value={
                                                                sttProvider === 'groq' ? sttGroqKey
                                                                    : sttProvider === 'openai' ? sttOpenaiKey
                                                                        : sttProvider === 'elevenlabs' ? sttElevenLabsKey
                                                                            : sttProvider === 'azure' ? sttAzureKey
                                                                                : sttProvider === 'ibmwatson' ? sttIbmKey
                                                                                    : sttProvider === 'soniox' ? sttSonioxKey
                                                                                    : sttProvider === 'doubao' || sttProvider === 'doubao-auc' ? sttDoubaoKey
                                                                                        : sttDeepgramKey
                                                            }
                                                            onChange={(e) => {
                                                                if (sttProvider === 'groq') setSttGroqKey(e.target.value);
                                                                else if (sttProvider === 'openai') setSttOpenaiKey(e.target.value);
                                                                else if (sttProvider === 'elevenlabs') setSttElevenLabsKey(e.target.value);
                                                                else if (sttProvider === 'azure') setSttAzureKey(e.target.value);
                                                                else if (sttProvider === 'ibmwatson') setSttIbmKey(e.target.value);
                                                                else if (sttProvider === 'soniox') setSttSonioxKey(e.target.value);
                                                                else if (sttProvider === 'doubao' || sttProvider === 'doubao-auc') setSttDoubaoKey(e.target.value);
                                                                else setSttDeepgramKey(e.target.value);
                                                            }}
                                                            placeholder={
                                                                sttProvider === 'groq'
                                                                    ? (hasStoredSttGroqKey ? '••••••••••••' : '输入 Groq API Key')
                                                                    : sttProvider === 'openai'
                                                                        ? (hasStoredSttOpenaiKey ? '••••••••••••' : '输入 OpenAI STT API Key')
                                                                        : sttProvider === 'elevenlabs'
                                                                            ? (hasStoredElevenLabsKey ? '••••••••••••' : '输入 ElevenLabs API Key')
                                                                            : sttProvider === 'azure'
                                                                                ? (hasStoredAzureKey ? '••••••••••••' : '输入 Azure API Key')
                                                                                : sttProvider === 'ibmwatson'
                                                                                    ? (hasStoredIbmWatsonKey ? '••••••••••••' : '输入 IBM Watson API Key')
                                                                                    : sttProvider === 'soniox'
                                                                                        ? (hasStoredSonioxKey ? '••••••••••••' : '输入 Soniox API Key')
                                                                                        : sttProvider === 'doubao' || sttProvider === 'doubao-auc'
                                                                                            ? (hasStoredDoubaoKey ? '••••••••••••' : '输入 Doubao API Key')
                                                                                            : (hasStoredDeepgramKey ? '••••••••••••' : '输入 Deepgram API Key')
                                                            }
                                                            className="flex-1 bg-bg-input border border-border-subtle rounded-lg px-3 py-2 text-sm text-text-primary placeholder-text-tertiary focus:outline-none focus:border-accent-primary transition-colors"
                                                        />
                                                        <button
                                                            onClick={() => {
                                                                const keyMap: Record<string, string> = {
                                                                    groq: sttGroqKey, openai: sttOpenaiKey, deepgram: sttDeepgramKey,
                                                                    elevenlabs: sttElevenLabsKey, azure: sttAzureKey, ibmwatson: sttIbmKey,
                                                                    soniox: sttSonioxKey, doubao: sttDoubaoKey, 'doubao-auc': sttDoubaoKey,
                                                                };
                                                                handleSttKeySubmit(sttProvider as any, keyMap[sttProvider] || '');
                                                            }}
                                                            disabled={sttSaving || !(() => {
                                                                const keyMap: Record<string, string> = {
                                                                    groq: sttGroqKey, openai: sttOpenaiKey, deepgram: sttDeepgramKey,
                                                                    elevenlabs: sttElevenLabsKey, azure: sttAzureKey, ibmwatson: sttIbmKey,
                                                                    soniox: sttSonioxKey, doubao: sttDoubaoKey, 'doubao-auc': sttDoubaoKey,
                                                                };
                                                                return (keyMap[sttProvider] || '').trim();
                                                            })()}
                                                            className={`px-5 py-2.5 rounded-lg text-xs font-medium transition-colors ${sttSaved
                                                                ? 'bg-green-500/20 text-green-400'
                                                                : 'bg-bg-input hover:bg-bg-input/80 border border-border-subtle text-text-primary disabled:opacity-50'
                                                                }`}
                                                        >
                                                            {sttSaving ? '保存中...' : sttSaved ? '已保存！' : '保存'}
                                                        </button>
                                                        {(() => {
                                                            const hasKeyMap: Record<string, boolean> = {
                                                                groq: hasStoredSttGroqKey,
                                                                openai: hasStoredSttOpenaiKey,
                                                                deepgram: hasStoredDeepgramKey,
                                                                elevenlabs: hasStoredElevenLabsKey,
                                                                azure: hasStoredAzureKey,
                                                                ibmwatson: hasStoredIbmWatsonKey,
                                                                soniox: hasStoredSonioxKey,
                                                                doubao: hasStoredDoubaoKey,
                                                            };
                                                            return hasKeyMap[sttProvider] ? (
                                                                <button
                                                                    onClick={() => handleRemoveSttKey(sttProvider as any)}
                                                                    className="px-2.5 py-2.5 rounded-lg text-xs font-medium text-text-tertiary hover:text-red-500 hover:bg-red-500/10 transition-all"
                                                                    title="移除 API 密钥"
                                                                >
                                                                    <Trash2 size={16} strokeWidth={1.5} />
                                                                </button>
                                                            ) : null;
                                                        })()}
                                                    </div>

                                                    {/* Azure Region Input */}
                                                    {sttProvider === 'azure' && (
                                                        <div className="space-y-1.5">
                                                            <label className="text-xs font-medium text-text-secondary block">地区</label>
                                                            <div className="flex gap-2">
                                                                <input
                                                                    type="text"
                                                                    value={sttAzureRegion}
                                                                    onChange={(e) => setSttAzureRegion(e.target.value)}
                                                                    placeholder="例如 eastus"
                                                                    className="flex-1 bg-bg-input border border-border-subtle rounded-lg px-3 py-2 text-sm text-text-primary placeholder-text-tertiary focus:outline-none focus:border-accent-primary transition-colors"
                                                                />
                                                                <button
                                                                    onClick={async () => {
                                                                        if (!sttAzureRegion.trim()) return;
                                                                        // @ts-ignore
                                                                        await window.electronAPI?.setAzureRegion?.(sttAzureRegion.trim());
                                                                        setSttSaved(true);
                                                                        setTimeout(() => setSttSaved(false), 2000);
                                                                    }}
                                                                    disabled={!sttAzureRegion.trim()}
                                                                    className="px-5 py-2.5 rounded-lg text-xs font-medium bg-bg-input hover:bg-bg-input/80 border border-border-subtle text-text-primary disabled:opacity-50 transition-colors"
                                                                >
                                                                    保存
                                                                </button>
                                                            </div>
                                                            <p className="text-[10px] text-text-tertiary">e.g. eastus, westeurope, westus2</p>
                                                        </div>
                                                    )}

                                                    {/* OpenAI Custom Base URL — for self-hosted OpenAI-compatible servers (e.g. Speaches).
                                                        When set, the WebSocket Realtime path is skipped and REST is used against the custom host. */}
                                                    {sttProvider === 'openai' && (
                                                        <div className="space-y-1.5">
                                                            <label className="text-xs font-medium text-text-secondary block">自定义 Base URL <span className="text-text-tertiary">（可选）</span></label>
                                                            <div className="flex gap-2">
                                                                <input
                                                                    type="text"
                                                                    value={sttOpenaiBaseUrl}
                                                                    onChange={(e) => setSttOpenaiBaseUrl(e.target.value)}
                                                                    placeholder="https://api.openai.com（默认）"
                                                                    className="flex-1 bg-bg-input border border-border-subtle rounded-lg px-3 py-2 text-sm text-text-primary placeholder-text-tertiary focus:outline-none focus:border-accent-primary transition-colors"
                                                                />
                                                                <button
                                                                    onClick={async () => {
                                                                        // @ts-ignore
                                                                        await window.electronAPI?.setOpenAiSttBaseUrl?.(sttOpenaiBaseUrl.trim());
                                                                        setSttSaved(true);
                                                                        setTimeout(() => setSttSaved(false), 2000);
                                                                    }}
                                                                    className="px-5 py-2.5 rounded-lg text-xs font-medium bg-bg-input hover:bg-bg-input/80 border border-border-subtle text-text-primary transition-colors"
                                                                >
                                                                    保存
                                                                </button>
                                                            </div>
                                                            <p className="text-[10px] text-text-tertiary">可指向任意 OpenAI 兼容服务（例如 Speaches）。自定义服务仅使用 REST，不走 Realtime WebSocket。留空则使用默认地址。</p>
                                                        </div>
                                                    )}

                                                    <div className="flex items-center gap-3">
                                                        <button
                                                            onClick={handleTestSttConnection}
                                                            disabled={sttTestStatus === 'testing'}
                                                            className="text-xs bg-bg-input hover:bg-bg-elevated text-text-primary px-3 py-1.5 rounded-md transition-colors flex items-center gap-2 disabled:opacity-50"
                                                        >
                                                            {sttTestStatus === 'testing' ? (
                                                                <><RefreshCw size={12} className="animate-spin" /> 测试中...</>
                                                            ) : sttTestStatus === 'success' ? (
                                                                <><Check size={12} className="text-green-500" /> 已连接</>
                                                            ) : (
                                                                <>测试连接</>
                                                            )}
                                                        </button>
                                                        <button
                                                            onClick={() => {
                                                                const urls: Record<string, string> = {
                                                                    groq: 'https://console.groq.com/keys',
                                                                    openai: 'https://platform.openai.com/api-keys',
                                                                    deepgram: 'https://console.deepgram.com',
                                                                    elevenlabs: 'https://elevenlabs.io/app/settings/api-keys',
                                                                    azure: 'https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeech',
                                                                    ibmwatson: 'https://cloud.ibm.com/catalog/services/speech-to-text',
                                                                    doubao: 'https://www.volcengine.com/docs/6561/1354869',
                                                                    'doubao-auc': 'https://www.volcengine.com/docs/6561/1354869'
                                                                };
                                                                if (urls[sttProvider]) {
                                                                    // @ts-ignore
                                                                    window.electronAPI?.openExternal(urls[sttProvider]);
                                                                }
                                                            }}
                                                            className="text-xs text-text-tertiary hover:text-text-primary flex items-center gap-1 transition-colors ml-1"
                                                            title="获取 API 密钥"
                                                        >
                                                            <ExternalLink size={12} />
                                                        </button>
                                                        {sttTestStatus === 'error' && (
                                                            <span className="text-xs text-red-400">{sttTestError}</span>
                                                        )}
                                                        {sttTestOnlyVerified && sttTestStatus !== 'error' && (
                                                            <span className="text-[10px] text-amber-400/90" title="测试连接只验证连通性，不会写入磁盘。需点击保存才会持久化。">
                                                                ✓ 验证通过 — 点击保存才会持久化
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            )}

                                            {/* Local Whisper Model Panel */}
                                            {sttProvider === 'local-whisper' && (
                                                <LocalWhisperModelPanel
                                                    recognitionLanguage={recognitionLanguage}
                                                    languageCompatibility={sttLanguageCompatibility}
                                                    onConfigChanged={refreshSttLanguageCompatibility}
                                                />
                                            )}

                                            {sttProvider === 'local-sensevoice' && (
                                                <LocalSenseVoiceModelPanel />
                                            )}

                                            <div className="bg-bg-card rounded-xl border border-border-subtle p-4 space-y-3">
                                                <div className="flex items-center justify-between gap-4">
                                                    <div>
                                                        <label className="text-xs font-medium text-text-secondary block">说话人分离</label>
                                                        <p className={`text-[11px] mt-1 ${speakerSeparationStatus === 'unavailable'
                                                            ? 'text-amber-400/90'
                                                            : speakerSeparationStatus === 'off'
                                                                ? 'text-text-tertiary'
                                                                : 'text-green-400'
                                                            }`}>
                                                            {speakerSeparationStatus === 'off'
                                                                ? '说话人分离已关闭'
                                                                : speakerSeparationStatus === 'on'
                                                                    ? `${speakerSeparationProviderLabel} 已开启说话人分离`
                                                                    : '当前语音提供商不支持说话人分离'}
                                                        </p>
                                                    </div>
                                                    <div className="flex rounded-lg bg-bg-input border border-border-subtle p-1">
                                                        {(['auto', 'off'] as const).map((mode) => (
                                                            <button
                                                                key={mode}
                                                                type="button"
                                                                onClick={() => handleSpeakerSeparationModeChange(mode)}
                                                                disabled={sttProvider === 'none'}
                                                                className={`min-w-[64px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${speakerSeparationMode === mode
                                                                    ? 'bg-accent-primary text-white'
                                                                    : 'text-text-secondary hover:text-text-primary hover:bg-bg-elevated'
                                                                    }`}
                                                            >
                                                                {mode === 'auto' ? '自动' : '关闭'}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Recognition Language Family */}
                                            <CustomSelect
                                                label="会议语言"
                                                icon={<Globe size={14} />}
                                                value={selectedSttGroup}
                                                options={languageGroups.map(g => ({
                                                    deviceId: g,
                                                    label: formatLanguageLabel(g),
                                                    kind: 'audioinput' as MediaDeviceKind,
                                                    groupId: '',
                                                    toJSON: () => ({})
                                                }))}
                                                onChange={handleGroupChange}
                                                placeholder="选择语言"
                                            />

                                            {/* Variant/Accent Selector (Conditional) */}
                                            {currentGroupVariants.length > 1 && (
                                                <div className="mt-3 animated fadeIn">
                                                    <CustomSelect
                                                        label="口音/地区"
                                                        icon={<MapPin size={14} />}
                                                        value={recognitionLanguage}
                                                        options={currentGroupVariants}
                                                        onChange={handleLanguageChange}
                                                        placeholder="选择地区"
                                                    />
                                                </div>
                                            )}

                                            <div className="flex gap-2 items-center mt-2 px-1">
                                                <Info size={14} className="text-text-secondary shrink-0" />
                                                <p className="text-xs text-text-secondary">
                                                    {recognitionLanguage === 'auto'
                                                        ? autoDetectedLanguage
                                                            ? (() => {
                                                                const label = Object.values(availableLanguages).find((l: any) =>
                                                                    l.bcp47 === autoDetectedLanguage || l.iso639 === autoDetectedLanguage
                                                                )?.label as string | undefined;
                                                                return `自动模式：已检测到 ${formatLanguageLabel(label) || autoDetectedLanguage}`;
                                                              })()
                                                            : '自动模式：将根据音频开头几秒检测语言。'
                                                        : '选择会议中主要使用的语言。'
                                                    }
                                                </p>
                                            </div>

                                            {recognitionLanguage === 'chinese' && sttLanguageCompatibility && !sttLanguageCompatibility.willHonorSelection && (
                                                <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3.5 py-3">
                                                    <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-300" />
                                                    <div className="min-w-0">
                                                        <p className="text-xs font-semibold text-text-primary">当前语音提供商不会按中文执行</p>
                                                        <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                                                            {sttLanguageCompatibility.message}
                                                        </p>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    <div className="h-px bg-border-subtle" />

                                    {/* ── Audio Configuration Section ── */}
                                    <div>
                                        <h3 className="text-lg font-bold text-text-primary mb-1">音频配置</h3>
                                        <p className="text-xs text-text-secondary mb-5">管理输入和输出设备。</p>

                                        {/* Device-fallback banner: shown when main process couldn't
                                            open the selected device and silently used the default. */}
                                        {deviceFallbackNotice && (
                                            <div className="mb-4 flex items-start gap-2.5 px-3 py-2.5 rounded-xl bg-amber-500/15 border border-amber-400/50">
                                                <AlertCircle size={14} className="text-amber-300 shrink-0 mt-0.5" />
                                                <div className="min-w-0 flex-1">
                                                    {isKnownScreenRecordingFallback ? (
                                                        <p className="text-xs text-text-primary leading-snug">
                                                            屏幕录制权限阻止了系统音频采集。麦克风转写仍可继续，但在恢复权限前，来自输出设备的会议音频不会被捕获。
                                                        </p>
                                                    ) : (
                                                        <p className="text-xs text-text-primary leading-snug">
                                                            无法打开所选{deviceFallbackNotice.kind === 'input' ? '麦克风' : '输出设备'}
                                                            {deviceFallbackNotice.requested ? `“${deviceFallbackNotice.requested}”` : ''}
                                                            ，已改用 <span className="font-medium">{deviceFallbackNotice.actual ?? '无可用设备'}</span>。
                                                        </p>
                                                    )}
                                                    {deviceFallbackNotice.reason && !isKnownScreenRecordingFallback && (
                                                        <p className="text-[11px] text-text-tertiary mt-1 font-mono break-all">{deviceFallbackNotice.reason}</p>
                                                    )}
                                                </div>
                                                <button
                                                    onClick={() => {
                                                        if (isKnownScreenRecordingFallback) {
                                                            if (canRepairScreenTcc) void handleRepairScreenTcc();
                                                            else if (isMac) window.electronAPI.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
                                                            return;
                                                        }
                                                        // Clear stale localStorage so the next meeting starts clean.
                                                        if (deviceFallbackNotice.kind === 'input') {
                                                            localStorage.removeItem('preferredInputDeviceId');
                                                            setSelectedInput('default');
                                                        } else {
                                                            localStorage.removeItem('preferredOutputDeviceId');
                                                            setSelectedOutput('default');
                                                        }
                                                        setDeviceFallbackNotice(null);
                                                    }}
                                                    disabled={isKnownScreenRecordingFallback && isRepairingScreenTcc}
                                                    className="shrink-0 text-[11px] font-medium text-text-primary hover:text-accent-primary transition-colors px-2 py-0.5 rounded-md bg-bg-elevated hover:bg-bg-input"
                                                >
                                                    {isKnownScreenRecordingFallback
                                                        ? isRepairingScreenTcc ? '修复中...' : canRepairScreenTcc ? '修复并重启' : '打开设置'
                                                        : '重置'}
                                                </button>
                                            </div>
                                        )}

                                        <div className="space-y-4">
                                            <CustomSelect
                                                label="输入设备"
                                                icon={<Mic size={16} />}
                                                value={selectedInput}
                                                options={inputDevices}
                                                onChange={(id) => {
                                                    setSelectedInput(id);
                                                    localStorage.setItem('preferredInputDeviceId', id);
                                                }}
                                                placeholder="系统默认"
                                            />

                                            <div>
                                                <div className="flex justify-between text-xs text-text-secondary mb-2 px-1">
                                                    <span>输入级别</span>
                                                </div>
                                                <div className="h-1.5 bg-bg-input rounded-full overflow-hidden">
                                                    <div
                                                        className="h-full bg-green-500 transition-all duration-100 ease-out"
                                                        style={{ width: `${micLevel}%` }}
                                                    />
                                                </div>
                                            </div>

                                            <div className="h-px bg-border-subtle my-2" />

                                            <CustomSelect
                                                label="输出设备"
                                                icon={<Speaker size={16} />}
                                                value={selectedOutput}
                                                options={outputDevices}
                                                onChange={(id) => {
                                                    setSelectedOutput(id);
                                                    localStorage.setItem('preferredOutputDeviceId', id);
                                                }}
                                                placeholder="系统默认"
                                            />

                                            <div className="flex justify-end">
                                                <button
                                                    onClick={async () => {
                                                        try {
                                                            const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
                                                            if (!AudioContext) {
                                                                console.error("Web Audio API not supported");
                                                                return;
                                                            }

                                                            const ctx = new AudioContext();

                                                            if (ctx.state === 'suspended') {
                                                                await ctx.resume();
                                                            }

                                                            const oscillator = ctx.createOscillator();
                                                            const gainNode = ctx.createGain();

                                                            oscillator.connect(gainNode);
                                                            gainNode.connect(ctx.destination);

                                                            oscillator.type = 'sine';
                                                            oscillator.frequency.setValueAtTime(523.25, ctx.currentTime);
                                                            gainNode.gain.setValueAtTime(0.5, ctx.currentTime);
                                                            gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 1.0);

                                                            if (selectedOutput && (ctx as any).setSinkId) {
                                                                try {
                                                                    await (ctx as any).setSinkId(selectedOutput);
                                                                } catch (e) {
                                                                    console.warn("Error setting sink for AudioContext", e);
                                                                }
                                                            }

                                                            oscillator.start();
                                                            oscillator.stop(ctx.currentTime + 1.0);
                                                        } catch (e) {
                                                            console.error("Error playing test sound", e);
                                                        }
                                                    }}
                                                    className="text-xs bg-bg-input hover:bg-bg-elevated text-text-primary px-3 py-1.5 rounded-md transition-colors flex items-center gap-2"
                                                >
                                                    <Speaker size={12} /> 测试声音
                                                </button>
                                            </div>

                                            {/* SCK Backend Toggle — macOS only. The ScreenCaptureKit
                                                backend is a CoreAudio alternative implemented in the
                                                Rust speaker module under #[cfg(target_os="macos")];
                                                Windows audio runs via WASAPI loopback so the toggle
                                                has no meaning there and routing "sck" as a device id
                                                silently breaks system audio (issue #252 audit / F-003). */}
                                            {isMac && (
                                                <>
                                                    <div className="h-px bg-border-subtle my-2" />
                                                    <button
                                                        type="button"
                                                        role="switch"
                                                        aria-checked={useExperimentalSck}
                                                        onClick={toggleExperimentalSck}
                                                        className="w-full text-left bg-amber-500/5 hover:bg-amber-500/10 rounded-xl border border-amber-500/20 p-4 transition-colors cursor-pointer"
                                                    >
                                                        <div className="flex items-center justify-between gap-4">
                                                            <div className="flex items-start gap-3">
                                                                <div className="mt-0.5 p-1.5 rounded-lg bg-amber-500/10 text-amber-500">
                                                                    <FlaskConical size={18} />
                                                                </div>
                                                                <div>
                                                                    <div className="flex items-center gap-2 mb-0.5">
                                                                        <h3 className="text-sm font-bold text-text-primary">SCK 后端</h3>
                                                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-400 uppercase tracking-wide">替代方案</span>
                                                                    </div>
                                                                    <p className="text-xs text-text-secondary leading-relaxed max-w-[300px]">
                                                                        使用 ScreenCaptureKit 后端。如果遇到采集问题，可作为 CoreAudio 的优化替代方案。
                                                                    </p>
                                                                    <p className="mt-1 text-[11px] text-amber-400">
                                                                        {useExperimentalSck ? '已开启' : '已关闭'} · 下次开始会议时生效
                                                                    </p>
                                                                </div>
                                                            </div>
                                                            <div
                                                                className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${useExperimentalSck ? 'bg-amber-500' : 'bg-bg-toggle-switch border border-border-muted'}`}
                                                            >
                                                                <div className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform ${useExperimentalSck ? 'translate-x-5' : 'translate-x-0'}`} />
                                                            </div>
                                                        </div>
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}


                            {activeTab === 'help' && (
                                <HelpSettings />
                            )}

                            {activeTab === 'about' && (
                                <AboutSection />
                            )}
                            </div>
                            <AnimatePresence>
                                {activeTab === 'help' && showHelpScrollHint && (
                                    <motion.div
                                        aria-hidden="true"
                                        initial={{ opacity: 0, y: 4 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, y: 4 }}
                                        transition={{ duration: 0.16, ease: 'easeOut' }}
                                        className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center"
                                    >
                                        <div className="flex items-center gap-1.5 rounded-full border border-border-subtle bg-bg-elevated/90 px-3 py-1.5 text-[11px] font-medium text-text-secondary shadow-lg backdrop-blur-md">
                                            <span>向下滚动查看更多</span>
                                            <ChevronDown className="h-3.5 w-3.5 animate-bounce motion-reduce:animate-none" />
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                    </motion.div>
                </motion.div>
            )
            }


            {/* ------------------------------------------------------------------ */}
            {/* Live Preview — mockup sits below the z-50 modal                    */}
            {/* ------------------------------------------------------------------ */}
            {/* ------------------------------------------------------------------ */}
            {/* Live Preview — mockup sits below the z-50 modal                    */}
            {/* ALWAYS MOUNTED to prevent React AnimatePresence lag spikes         */}
            {/* ------------------------------------------------------------------ */}
            <div
                id="settings-mockup-wrapper"
                className="fixed inset-0 z-[49] pointer-events-none transition-opacity duration-150"
                style={{ opacity: isPreviewingOpacity ? 1 : 0 }}
            >
                <MockupNativelyInterface opacity={previewOverlayOpacity} />
            </div>
        </AnimatePresence >
    );
};

export default SettingsOverlay;
