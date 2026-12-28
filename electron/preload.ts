import type { MeetingAudioStatus, MeetingStateEvent } from '../shared/meetingAudio';
import type { OnboardingAPI, MeetingStartResult } from '../shared/onboarding';
import type { AudioTestResult, AudioTestState } from '../shared/onboarding';
import type { MeetingEditRequest, MeetingEditResult, MeetingSummaryRetryResult } from '../shared/meetingEdits';
import { contextBridge, ipcRenderer } from 'electron';
import type { ModeEventContext } from './llm';
import type { TranscriptEmotion, TranscriptEmotionDegree, TranscriptEmotionSource } from '../shared/senseVoiceEmotion';
import type { DynamicActionAvailabilityEvent } from '../shared/dynamicActionAvailability';
import type { DynamicActionUiStageReport } from '../shared/dynamicActionUiStage';
import type {
  NativeAudioTranscriptPayload,
  TranscriptBatchPayload,
} from '../shared/transcriptIpc';
import type {
  DownloadedModelKind,
  StorageMutationResult,
  StorageUsageSummary,
} from './services/StorageUsageService';
import type {
  MeetingSearchChunkEvent,
  MeetingSearchCompleteEvent,
  MeetingSearchErrorEvent,
  MeetingSearchRequest,
  MeetingSearchResult,
} from '../shared/meetingSearch';
import type { GlobalMeetingSearchResponse } from '../shared/globalMeetingSearch';
import type {
  LongMeetingBenchmarkPhase,
  LongMeetingBenchmarkSample,
} from '../shared/longMeetingBenchmark';
import type {
  MeetingContext,
  MeetingPreparationOperationResult,
  MeetingPreparationRecord,
  MeetingPreparationSaveInput,
  PrepareContextResult,
} from '../shared/meetingPreparation';
import type { ProfileResearchCompanyResponse } from '../shared/companyResearch';

type RAGStreamChunkPayload =
  | MeetingSearchChunkEvent
  | { meetingId?: string; global?: boolean; live?: boolean; chunk: string };
type RAGStreamCompletePayload =
  | MeetingSearchCompleteEvent
  | { meetingId?: string; global?: boolean; live?: boolean };
type RAGStreamErrorPayload =
  | MeetingSearchErrorEvent
  | { meetingId?: string; global?: boolean; live?: boolean; error: string };

// Every preload answers even when no meeting editor is mounted.
const meetingCloseHandlers = new Set<(timedOut: boolean) => Promise<boolean>>();
ipcRenderer.on('meeting-edits-flush', async (_event, requestId: number, timedOut: boolean) => {
  try {
    const results = await Promise.all([...meetingCloseHandlers].map(handler => handler(timedOut)));
    if (!timedOut) ipcRenderer.send('meeting-edits-flushed', requestId, results.every(ok => ok));
  } catch {
    if (!timedOut) ipcRenderer.send('meeting-edits-flushed', requestId, false);
  }
});

// Types for the exposed Electron API
type ResearchProgressStage =
  | 'cache-check'
  | 'searching'
  | 'synthesizing'
  | 'done'
  | 'error';

interface ResearchProgressPayload {
  requestId?: string;
  stage: ResearchProgressStage;
  message: string;
}

interface SkillActivation {
  skillId: string;
  scope: 'global_default' | 'meeting' | 'session' | 'turn' | 'ephemeral';
  source: 'default' | 'user' | 'voice' | 'auto' | 'post_call';
  activatedAt: number;
  expiresAt?: number;
  reason?: string;
}

interface SkillSettings {
  defaultActiveSkillIds: string[];
  skillsAutoTriggerEnabled: boolean;
}

interface SkillWatcherSettings {
  skillsWatcherEnabled: boolean;
  skillsWatcherAutoActivateThreshold: number;
  skillsWatcherSuggestThreshold: number;
}

interface SkillWatcherSuggestion {
  id: string;
  skillId: string;
  action: 'suggest';
  scope: 'meeting' | 'ephemeral';
  confidence: number;
  reason: string;
  expiresAt?: number;
  createdAt: number;
  status: 'pending' | 'accepted' | 'dismissed';
}

interface LocalSenseVoiceTermEntry {
  id: string;
  canonical: string;
  variants: string[];
  enabled: boolean;
}

type MeetingStartStatus = {
  phase: 'starting' | 'ready' | 'failed';
  message?: string;
};

interface ElectronAPI extends OnboardingAPI {
  onRealtimeReply: (listener: (event: import('../shared/realtimeReply').ReplyEvent) => void) => () => void;
  readRealtimeReply: (key: import('../shared/realtimeReply').ReplyKey) => Promise<import('../shared/realtimeReply').ReplyCard | null>;
  ackRealtimeReply: (key: import('../shared/realtimeReply').ReplyKey) => Promise<boolean>;
  meetingPreparationSave: (input: MeetingPreparationSaveInput) => Promise<MeetingPreparationRecord>;
  meetingPreparationGet: (id: string) => Promise<MeetingPreparationRecord | null>;
  meetingPreparationList: () => Promise<MeetingPreparationRecord[]>;
  meetingPreparationDelete: (id: string) => Promise<{ success: true }>;
  meetingPreparationParseInput: (input: {
    id: string;
    rawInput: string;
  }) => Promise<MeetingPreparationOperationResult<MeetingContext>>;
  meetingPreparationPrepareContext: (input: {
    id: string;
    context: MeetingContext;
  }) => Promise<MeetingPreparationOperationResult<PrepareContextResult>>;
  meetingPreparationGenerate: (id: string) => Promise<MeetingPreparationOperationResult<MeetingPreparationRecord>>;
  meetingPreparationRecheckQuestion: (input: {
    preparationId: string;
    questionId: string;
  }) => Promise<MeetingPreparationOperationResult<MeetingPreparationRecord>>;
  meetingPreparationApplyMode: (id: string) => Promise<{ success: boolean; error?: 'failed' }>;
  meetingPreparationCancelOperation: (id: string) => Promise<{ success: boolean }>;
  meetingPreparationDictationStart: () => Promise<{
    success: boolean;
    error?: 'audio_session_busy' | 'stt_not_configured' | 'failed';
  }>;
  meetingPreparationDictationStop: () => Promise<{ success: true }>;
  meetingPreparationDictationCancel: () => Promise<{ success: true }>;
  meetingPreparationDictationInject?: (payload: {
    text: string;
    final: boolean;
    timestamp?: number;
  }) => Promise<{ success: true }>;
  onMeetingPreparationDictationTranscript: (
    callback: (payload: { text: string; final: boolean; timestamp: number }) => void,
  ) => () => void;
  updateContentDimensions: (dimensions: { width: number; height: number }) => Promise<void>;
  updateContentDimensionsCentered: (dimensions: { width: number; height: number }) => Promise<void>;
  getRecognitionLanguages: () => Promise<Record<string, any>>;
  getScreenshots: () => Promise<Array<{ path: string; preview: string; accessToken: string }>>;
  deleteScreenshot: (path: string) => Promise<{ success: boolean; error?: string }>;
  onScreenshotTaken: (callback: (data: { path: string; preview: string; accessToken: string }) => void) => () => void;
  onScreenshotAttached: (callback: (data: { path: string; preview: string; accessToken: string }) => void) => () => void;
  onCaptureAndProcess: (callback: (data: { path: string; preview: string; accessToken: string }) => void) => () => void;
  onSolutionsReady: (callback: (solutions: string) => void) => () => void;
  onResetView: (callback: () => void) => () => void;
  onSolutionStart: (callback: () => void) => () => void;
  onDebugStart: (callback: () => void) => () => void;
  onDebugSuccess: (callback: (data: any) => void) => () => void;
  onSolutionError: (callback: (error: string) => void) => () => void;
  onProcessingNoScreenshots: (callback: () => void) => () => void;
  onProblemExtracted: (callback: (data: any) => void) => () => void;
  onSolutionSuccess: (callback: (data: any) => void) => () => void;

  onUnauthorized: (callback: () => void) => () => void;
  onDebugError: (callback: (error: string) => void) => () => void;
  takeScreenshot: () => Promise<{ path: string; preview: string; accessToken: string }>;
  takeSelectiveScreenshot: () => Promise<{ path: string; preview: string; accessToken: string; cancelled?: boolean }>;
  moveWindowLeft: () => Promise<void>;
  moveWindowRight: () => Promise<void>;
  moveWindowUp: () => Promise<void>;
  moveWindowDown: () => Promise<void>;
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;
  windowIsMaximized: () => Promise<boolean>;

  analyzeImageFile: (fileToken: string) => Promise<void>;
  quitApp: () => Promise<void>;

  // LLM Model Management
  getCurrentLlmConfig: () => Promise<{
    provider: 'ollama' | 'gemini' | 'custom' | 'codex-cli' | 'doubao' | 'natively';
    model: string;
    isOllama: boolean;
  }>;
  getAvailableOllamaModels: () => Promise<string[]>;
  switchToOllama: (model?: string, url?: string) => Promise<{ success: boolean; error?: string }>;
  switchToGemini: (
    apiKey?: string,
    modelId?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  testLlmConnection: (
    provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'doubao',
    apiKey?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  selectServiceAccount: () => Promise<{
    success: boolean;
    path?: string;
    cancelled?: boolean;
    error?: string;
  }>;

  // API Key Management
  setGeminiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setGroqApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setOpenaiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setClaudeApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setDoubaoLlmApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setDoubaoEmbeddingModel: (model: string) => Promise<{ success: boolean; error?: string }>;
  setNativelyApiKey: (apiKey: string, options?: { selectAsDefault?: boolean; deferValidation?: boolean }) => Promise<{ success: boolean; error?: string }>;
  getStoredCredentials: () => Promise<{
    hasGeminiKey: boolean;
    hasGroqKey: boolean;
    hasOpenaiKey: boolean;
    hasClaudeKey: boolean;
    hasNativelyKey: boolean;
    geminiKey?: string;
    groqKey?: string;
    openaiKey?: string;
    claudeKey?: string;
    doubaoKey?: string;
    googleServiceAccountPath: string | null;
    sttProvider: string;
    hasSttGroqKey: boolean;
    hasSttOpenaiKey: boolean;
    hasDeepgramKey: boolean;
    hasElevenLabsKey: boolean;
    hasAzureKey: boolean;
    azureRegion: string;
    hasIbmWatsonKey: boolean;
    ibmWatsonRegion: string;
    hasSonioxKey: boolean;
  }>;
  onModesActiveCleared: (cb: () => void) => () => void;

  // STT Provider Management
  setSttProvider: (
    provider:
      | 'none'
      | 'google'
      | 'groq'
      | 'openai'
      | 'deepgram'
      | 'elevenlabs'
      | 'azure'
      | 'ibmwatson'
      | 'soniox'
      | 'doubao'
      | 'doubao-auc'
      | 'qcloud-stt'
      | 'natively'
      | 'local-whisper'
      | 'local-sensevoice',
  ) => Promise<{ success: boolean; error?: string }>;
  getSpeakerSeparationMode: () => Promise<'auto' | 'off'>;
  setSpeakerSeparationMode: (mode: 'auto' | 'off') => Promise<{ success: boolean; error?: string }>;
  getSpeakerVerificationMode: () => Promise<'off' | 'local'>;
  setSpeakerVerificationMode: (mode: 'off' | 'local') => Promise<{ success: boolean; error?: string }>;
  speakerVerificationGetStatus: () => Promise<import('../src/types/electron').SpeakerVerificationStatus>;
  speakerVerificationGetHealth: (options?: { smokeTest?: boolean }) => Promise<import('../src/types/electron').SpeakerVerificationHealth>;
  speakerVerificationEnroll: (samples: Array<{ samples?: number[]; pcm16?: ArrayBuffer; sampleRate: number; deviceFingerprint?: string }>) => Promise<{ success: boolean; status?: import('../src/types/electron').SpeakerVerificationStatus; error?: string }>;
  speakerVerificationDeleteProfile: () => Promise<{ success: boolean; error?: string }>;
  speakerVerificationSetSessionOverride: (input: import('../shared/transcriptIpc').SpeakerVerificationSessionOverride) => Promise<{ success: boolean; error?: string }>;
  confirmDynamicActionSpeaker: (input: import('../src/types/electron').DynamicActionSpeakerConfirmation) => Promise<{ success: boolean; actionIds?: string[]; error?: string }>;
  localWhisperGetModels: () => Promise<{ models: any[]; activeModelId: string }>;
  getStorageUsage: () => Promise<StorageUsageSummary>;
  deleteDownloadedModel: (kind: DownloadedModelKind, modelId: string) => Promise<StorageMutationResult>;
  deleteLegacyData: (candidateId: string) => Promise<StorageMutationResult>;
  localWhisperSetModel: (modelId: string) => Promise<{ success: boolean }>;
  localWhisperDeleteModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  localWhisperStartDownload: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  onLocalWhisperDownloadProgress: (
    callback: (data: { modelId: string; progress: number }) => void,
  ) => () => void;
  onLocalWhisperDownloadComplete: (callback: (data: { modelId: string }) => void) => () => void;
  onLocalWhisperDownloadError: (
    callback: (data: { modelId: string; error: string }) => void,
  ) => () => void;
  localWhisperPreload: (
    modelId?: string,
  ) => Promise<{ success: boolean; reason?: string; error?: string }>;
  localSenseVoiceGetModels: () => Promise<{ models: any[]; activeModelId: string }>;
  localSenseVoiceGetTerms: () => Promise<{
    terms: LocalSenseVoiceTermEntry[];
    correctionEnabled: boolean;
    revision: number;
  }>;
  localSenseVoiceSetTerms: (input: {
    terms: LocalSenseVoiceTermEntry[];
    revision: number;
    correctionEnabled?: boolean;
  }) => Promise<{ success: boolean; error?: string }>;
  localSenseVoiceAddTermPair: (input: { variant: string; canonical: string }) => Promise<{ success: boolean; enabled?: boolean; error?: string }>;
  localSenseVoiceDeleteModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  localSenseVoiceStartDownload: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  onLocalSenseVoiceDownloadProgress: (
    callback: (data: { modelId: string; progress: number }) => void,
  ) => () => void;
  onLocalSenseVoiceDownloadComplete: (callback: (data: { modelId: string }) => void) => () => void;
  onLocalSenseVoiceDownloadError: (
    callback: (data: { modelId: string; error: string }) => void,
  ) => () => void;
  localSenseVoicePreload: (
    modelId?: string,
  ) => Promise<{ success: boolean; reason?: string; error?: string }>;
  localWhisperGetChannelConfig: () => Promise<{
    enabled: boolean;
    micModelId: string;
    systemModelId: string;
    globalModelId: string;
  }>;
  localWhisperSetChannelConfig: (cfg: {
    enabled?: boolean;
    micModelId?: string;
    systemModelId?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  localWhisperGetHardware: () => Promise<{
    arch: string;
    platform: string;
    cpuModel: string;
    isAppleSilicon: boolean;
    totalRamGb: number;
    tier: string;
    recommendation: string;
    recommendedModel: string;
  }>;

  // Local ONNX Models Management
  localModelsGetList: () => Promise<{ models: any[] }>;
  localModelsStartDownload: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  localModelsDeleteModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  onLocalModelsDownloadProgress: (
    callback: (data: { modelId: string; progress: number }) => void,
  ) => () => void;
  onLocalModelsDownloadComplete: (callback: (data: { modelId: string }) => void) => () => void;
  onLocalModelsDownloadError: (
    callback: (data: { modelId: string; error: string }) => void,
  ) => () => void;

  getSttProvider: () => Promise<string>;
  setGroqSttApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setOpenAiSttApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setOpenAiSttBaseUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
  setDeepgramApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setElevenLabsApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setAzureApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setAzureRegion: (region: string) => Promise<{ success: boolean; error?: string }>;
  setIbmWatsonApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setGroqSttModel: (model: string) => Promise<{ success: boolean; error?: string }>;
  setSonioxApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setDoubaoApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setIbmWatsonRegion: (region: string) => Promise<{ success: boolean; error?: string }>;
  testSttConnection: (
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt',
    apiKey: string,
    region?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  testSavedSttConnection: (
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt',
    region?: string,
  ) => Promise<{ success: boolean; error?: string }>;

  // STT Config Events
  onSttConfigChanged: (
    callback: (data: { configured: boolean; provider: string }) => void,
  ) => () => void;
  onCredentialsChanged: (callback: () => void) => () => void;

  // Native Audio Service Events
  onSpeakerIdentityCorrected: (callback: (segment: NativeAudioTranscriptPayload) => void) => () => void;
  onNativeAudioTranscriptBatch: (
    callback: (batch: TranscriptBatchPayload) => void,
  ) => () => void;
  onNativeAudioTranscript: (
    callback: (transcript: NativeAudioTranscriptPayload) => void,
  ) => () => void;
  onNativeAudioSuggestion: (
    callback: (suggestion: { context: string; lastQuestion: string; confidence: number }) => void,
  ) => () => void;
  onNativeAudioConnected: (callback: () => void) => () => void;
  onNativeAudioDisconnected: (callback: () => void) => () => void;
  onSuggestionGenerated: (
    callback: (data: { question: string; suggestion: string; confidence: number }) => void,
  ) => () => void;
  onSuggestionProcessingStart: (callback: () => void) => () => void;
  onSuggestionError: (callback: (error: { error: string }) => void) => () => void;
  generateSuggestion: (context: string, lastQuestion: string) => Promise<{ suggestion: string }>;
  getInputDevices: () => Promise<Array<{ id: string; name: string }>>;
  getMeetingAudioStatus: () => Promise<MeetingAudioStatus | null>;
  switchMeetingAudioOutput: (epoch: number, target: 'default' | 'sck') => Promise<boolean>;
  getOutputDevices: () => Promise<Array<{ id: string; name: string }>>;
  setRecognitionLanguage: (key: string) => Promise<{ success: boolean; error?: string }>;
  getAiResponseLanguages: () => Promise<Array<{ label: string; code: string }>>;
  setAiResponseLanguage: (language: string) => Promise<{ success: boolean; error?: string }>;
  getSttLanguage: () => Promise<string>;
  getSttLanguageCompatibility: () => Promise<{
    requestedLanguageKey: string;
    effectiveLanguageKey: string;
    willHonorSelection: boolean;
    reasonCode: 'AUTO_NORMALIZED_TO_ENGLISH' | 'MODEL_ENGLISH_ONLY' | 'PROVIDER_LANGUAGE_UNSUPPORTED' | 'SUPPORTED';
    message: string;
  }>;
  getAiResponseLanguage: () => Promise<string>;
  onSttLanguageAutoDetected: (callback: (bcp47: string) => void) => () => void;
  onSystemAudioPermissionDenied: (callback: (message: string) => void) => () => void;
  onDeviceSelectionApplied: (
    callback: (payload: {
      kind: 'input' | 'output';
      requested: string | null;
      actual: string | null;
      fellBack: boolean;
      reason?: string;
    }) => void,
  ) => () => void;
  onAudioCaptureFailed: (
    callback: (payload: {
      channel: 'system' | 'mic';
      state?: 'starting' | 'healthy' | 'recovering' | 'failed';
      source?: 'capture' | 'stt';
      message: string;
      code?: string;
      recommendedFix?: 'open-settings' | 'reset-tcc' | 'restart-app' | 'none';
      staleGrantSuspected?: boolean;
      attempt: number;
      maxAttempts: number;
      backend?: string;
      routeDiagnostics?: {
        requestedOutputId: string | null;
        requestedOutputName: string | null;
        defaultOutputId: string | null;
        defaultOutputName: string | null;
        usingDefaultRoute: boolean;
        selectedDiffersFromDefault: boolean;
      };
      terminal?: boolean;
      stuck?: boolean;
    }) => void,
  ) => () => void;

  // STT Status Events
  onSttStatusChanged: (
    callback: (data: {
      state: 'connected' | 'reconnecting' | 'failed';
      provider: string;
      error?: string;
      channel: 'user' | 'interviewer';
      reconnectAttempts?: number;
    }) => void,
  ) => () => void;

  // Intelligence Mode IPC
  generateAssist: () => Promise<{ insight: string | null }>;
  generateWhatToSay: (
    question?: string,
    imageTokens?: string[],
    options?: { promptInstruction?: string; persist?: boolean; source?: 'overlay' | 'launcher' | 'dynamic_action'; requestId?: string; modeEvent?: ModeEventContext; businessSystemSourceId?: string },
  ) => Promise<{
    answerId?: string;
    answer: string | null;
    question?: string;
    error?: string;
    statusCode?: 'ok' | 'invalid-request' | 'no-context' | 'no-result' | 'retrieval-error' | 'permission-denied' | 'scope-rejected' | 'provider-error' | 'answer-trace-unavailable' | 'partial-trace-unavailable' | 'business-system-unavailable';
    contextTrace?: any;
    degradedReason?: string;
    citations?: any[];
    screenContextStatus?: 'not_available' | 'available' | 'failed';
    ocrTextLength?: number;
    imageCount?: number;
    usedImageInput?: boolean;
  }>;
  generateRecap: () => Promise<{ summary: string | null }>;
  submitManualQuestion: (question: string) => Promise<{ answer: string | null; question: string }>;
  getIntelligenceContext: () => Promise<{
    context: string;
    lastAssistantMessage: string | null;
    activeMode: string;
  }>;
  testInjectTranscript: (segment: {
    speaker: string;
    text: string;
    timestamp?: number;
    final?: boolean;
  }) => Promise<{ success: boolean; error?: string }>;
  testGetModeContext: () => Promise<{
    success: boolean;
    block?: string;
    suffix?: string;
    error?: string;
  }>;
  resetIntelligence: () => Promise<{ success: boolean; error?: string }>;

  reportDynamicActionUiStage: (report: DynamicActionUiStageReport) => Promise<{
    success: boolean;
    acknowledged?: boolean;
    duplicate?: boolean;
    error?: string;
  }>;

  // Meeting Lifecycle
  startMeeting: (metadata?: any) => Promise<MeetingStartResult>;
  endMeeting: () => Promise<{ success: boolean; error?: string }>;
  benchmarkInjectTranscript: (
    payload: NativeAudioTranscriptPayload,
  ) => Promise<{ success: true }>;
  benchmarkPrepareRag: (input: { fileName: string; content: string }) => Promise<{ success: true }>;
  benchmarkRunRagQuery: (input: { query: string; transcript?: string; runId?: string }) => Promise<{ success: true; hasContext: boolean }>;
  benchmarkGetRuntimeSnapshot: (input: {
    elapsedMs: number;
    phase: LongMeetingBenchmarkPhase;
    checkpoint?: 'T0' | 'T1' | 'T2';
  }) => Promise<LongMeetingBenchmarkSample>;
  benchmarkMarkStop: () => Promise<{ success: true }>;
  finalizeMicSTT: () => Promise<void>;
  getRecentMeetings: () => Promise<
    Array<{ id: string; title: string; date: string; duration: string; summary: string }>
  >;
  getMeetingDetails: (id: string) => Promise<any>;
  retryMeetingSummary: (id: string) => Promise<MeetingSummaryRetryResult>;
  exportMeetingDocx: (
    meetingId: string,
    includeTranscript: boolean | { profile: 'minutes' | 'archive'; expectedRevision: number },
  ) => Promise<{ success: boolean; filePath?: string; error?: string; cancelled?: boolean }>;
  copyMeetingMinutes: (meetingId: string, expectedRevision: number) => Promise<{ success: boolean; error?: string }>;
  onMeetingCloseRequest: (callback: (timedOut: boolean) => Promise<boolean>) => () => void;
  applyMeetingEdit: (request: MeetingEditRequest) => Promise<MeetingEditResult>;
  updateMeetingTitle: (id: string, title: string) => Promise<boolean>;
  updateMeetingSummary: (
    id: string,
    updates: {
      overview?: string;
      actionItems?: string[];
      keyPoints?: string[];
      actionItemsTitle?: string;
      keyPointsTitle?: string;
    },
  ) => Promise<boolean>;
  onMeetingsUpdated: (callback: () => void) => () => void;

  // Intelligence Mode Events
  onIntelligenceAssistUpdate: (callback: (data: { insight: string }) => void) => () => void;
  onIntelligenceSuggestedAnswer: (
    callback: (data: { answer: string; question: string; confidence: number; requestId?: string }) => void,
  ) => () => void;
  onIntelligenceRefinedAnswer: (
    callback: (data: { answer: string; intent: string }) => void,
  ) => () => void;
  onIntelligenceRecap: (callback: (data: { summary: string }) => void) => () => void;
  onIntelligenceClarify: (callback: (data: { clarification: string }) => void) => () => void;
  onIntelligenceClarifyToken: (callback: (data: { token: string }) => void) => () => void;
  onIntelligenceManualStarted: (callback: () => void) => () => void;
  onIntelligenceManualResult: (
    callback: (data: { answer: string; question: string }) => void,
  ) => () => void;
  onIntelligenceModeChanged: (callback: (data: { mode: string }) => void) => () => void;
  onIntelligenceError: (callback: (data: { error: string; mode: string; requestId?: string }) => void) => () => void;
  // Sprint 7: dedicated negotiation-coaching channel. Replaces the
  // sentinel-string multiplex through suggested_answer_token / suggested_answer.
  onIntelligenceNegotiationCoaching: (callback: (data: { payload: any }) => void) => () => void;
  // Sprint 9: time-batched IPC token channel. Carries a batch of streaming
  // tokens for ANY of the 5 streaming kinds in one IPC send. Replaces
  // per-token sends to the 5 individual channels (which still exist as
  // unused defense-in-depth bridges).
  onIntelligenceTokenBatch: (
    callback: (data: {
      kind: 'suggested_answer' | 'refined_answer' | 'recap' | 'clarify' | 'follow_up_questions';
      items: any[];
    }) => void,
  ) => () => void;

  // Model Management
  getDefaultModel: () => Promise<{ model: string }>;
  setModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  setDefaultModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  toggleModelSelector: (coords: { x: number; y: number }) => Promise<void>;
  modelSelectorCloseIfOpen: () => Promise<void>;
  forceRestartOllama: () => Promise<void>;

  // Settings Window
  toggleSettingsWindow: (coords?: { x: number; y: number }) => Promise<void>;

  getCodexCliConfig: () => Promise<{
    enabled: boolean;
    path: string;
    model: string;
    timeoutMs: number;
    sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  }>;
  setCodexCliConfig: (config: {
    enabled: boolean;
    path: string;
    model: string;
    timeoutMs: number;
    sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  }) => Promise<{
    success: boolean;
    error?: string;
    config?: {
      enabled: boolean;
      path: string;
      model: string;
      timeoutMs: number;
      sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
    };
  }>;
  testCodexCli: (config?: {
    enabled?: boolean;
    path?: string;
    model?: string;
    timeoutMs?: number;
    sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  }) => Promise<{
    success: boolean;
    error?: string;
    resolvedPath?: string;
    config?: {
      enabled: boolean;
      path: string;
      model: string;
      timeoutMs: number;
      sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
    };
  }>;

  // Demo
  seedDemo: () => Promise<{ success: boolean }>;

  // Custom Providers
  saveCustomProvider: (provider: any) => Promise<{ success: boolean; id?: string; error?: string }>;
  getCustomProviders: () => Promise<any[]>;
  deleteCustomProvider: (id: string) => Promise<{ success: boolean; error?: string }>;
  getBusinessSystemKnowledgeSources: () => Promise<any[]>;
  saveBusinessSystemKnowledgeSource: (input: any) => Promise<{ success: boolean; id?: string; error?: string }>;
  deleteBusinessSystemKnowledgeSource: (id: string) => Promise<{ success: boolean; error?: string }>;
  testBusinessSystemKnowledgeSource: (input: any) => Promise<{ success: boolean; status?: string; sourceName?: string; error?: string; message?: string; detailCode?: string; toolCount?: number }>;

  // Audio Test
  startAudioTest: (deviceId?: string, operationId?: string) => Promise<AudioTestResult>;
  stopAudioTest: (operationId?: string) => Promise<{ success: boolean }>;
  onAudioTestState: (callback: (state: AudioTestState) => void) => () => void;
  onAudioTestLevel: (callback: (level: number) => void) => () => void;

  // Database
  flushDatabase: () => Promise<{ success: boolean }>;
  showWindow: () => Promise<void>;
  hideWindow: () => Promise<void>;
  showOverlay: () => Promise<void>;
  hideOverlay: () => Promise<void>;
  getMeetingActive: () => Promise<boolean>;
  onMeetingStateChanged: (callback: (data: MeetingStateEvent) => void) => () => void;
  onMeetingStartStatus: (callback: (status: MeetingStartStatus) => void) => () => void;
  onMeetingAudioError: (callback: (message: string) => void) => () => void;
  onWindowMaximizedChanged: (callback: (isMaximized: boolean) => void) => () => void;
  onEnsureExpanded: (callback: () => void) => () => void;
  onToggleExpand: (callback: () => void) => () => void;
  toggleAdvancedSettings: () => Promise<void>;
  openSettingsTab: (tab: string) => Promise<void>;
  openModesManager: () => Promise<void>;
  onOpenSettingsTab: (callback: (tab: string) => void) => () => void;
  onOpenModesManager: (callback: () => void) => () => void;
  setOverlayMousePassthrough: (enabled: boolean) => Promise<{ success: boolean }>;
  setOverlayAutomaticInteractive: (interactive: boolean) => Promise<{ success: boolean }>;
  toggleOverlayMousePassthrough: () => Promise<{ success: boolean; enabled: boolean }>;
  getOverlayMousePassthrough: () => Promise<boolean>;
  onOverlayMousePassthroughChanged: (callback: (enabled: boolean) => void) => () => void;

  // Streaming listeners
  streamGeminiChat: (
    message: string,
    imageTokens?: string[],
    context?: string,
    options?: { skipSystemPrompt?: boolean; ignoreKnowledgeMode?: boolean },
  ) => Promise<void>;
  onGeminiStreamToken: (callback: (token: string) => void) => () => void;
  onGeminiStreamDone: (callback: () => void) => () => void;
  onGeminiStreamError: (callback: (error: string) => void) => () => void;
  onChatContextStatus: (callback: (payload: {
    degradedReason?: string;
    sourceStatus?: any;
    uploadedMaterialHitCount: number;
    citationCount: number;
  }) => void) => () => void;

  onModelChanged: (callback: (modelId: string) => void) => () => void;

  // Ollama
  onOllamaPullProgress: (
    callback: (data: { status: string; percent: number }) => void,
  ) => () => void;
  onOllamaPullComplete: (callback: () => void) => () => void;

  // Theme API
  getThemeMode: () => Promise<{ mode: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }>;
  setThemeMode: (mode: 'system' | 'light' | 'dark') => Promise<void>;
  onThemeChanged: (
    callback: (data: { mode: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }) => void,
  ) => () => void;

  // Auto-Update
  onUpdateAvailable: (callback: (info: any) => void) => () => void;
  onUpdateDownloaded: (callback: (info: any) => void) => () => void;
  onUpdateChecking: (callback: () => void) => () => void;
  onUpdateNotAvailable: (callback: (info: any) => void) => () => void;
  onUpdateError: (callback: (err: string) => void) => () => void;
  onDownloadProgress: (callback: (progressObj: any) => void) => () => void;
  restartAndInstall: () => Promise<void>;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  testReleaseFetch: () => Promise<{ success: boolean; error?: string }>;

  // RAG (Retrieval-Augmented Generation) API
  ragQueryMeeting: (
    request: MeetingSearchRequest,
  ) => Promise<MeetingSearchResult>;
  ragQueryLive: (
    query: string,
  ) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>;
  ragQueryGlobal: (
    query: string,
  ) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>;
  ragCancelQuery: (options: {
    meetingId?: string;
    requestId?: string;
    global?: boolean;
  }) => Promise<{ success: boolean }>;
  ragIsMeetingProcessed: (meetingId: string) => Promise<boolean>;
  ragGetQueueStatus: () => Promise<{
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  }>;
  ragRetryEmbeddings: () => Promise<{ success: boolean }>;
  trackAnswerQualityEvent: (input: {
    answerId: string;
    eventType: 'shown' | 'copied' | 'accepted' | 'ignored' | 'regenerated';
    surface?: string;
    metadata?: Record<string, unknown>;
  }) => Promise<{ success: boolean; id?: string; error?: string }>;
  getAnswerQualityMetrics: (input?: {
    sinceMs?: number;
    mode?: string;
  }) => Promise<{ success: boolean; metrics?: any; error?: string }>;
  getRealtimeDiagnosticsSummary: (input?: {
    sinceMs?: number;
    mode?: string;
  }) => Promise<{ success: boolean; summary?: any; error?: string }>;
  openAnswerCitation: (input: { answerId: string; citationId: string }) => Promise<{
    success: boolean;
    status: 'ok' | 'stale-citation' | 'missing-citation' | 'unsupported-citation';
    previewText?: string | null;
    citation?: any;
    error?: string;
  }>;
  getContextHealth: () => Promise<any>;
  knowledgeSelectMaterials: () => Promise<{ success?: boolean; cancelled?: boolean; filePaths?: string[]; error?: string }>;
  knowledgeCheckQCloudAvailability: () => Promise<{
    success: boolean;
    hasNativelyApiKey: boolean;
    activeProvider: string;
    available: boolean;
    error?: string;
  }>;
  knowledgeUploadMaterials: (filePaths: string[]) => Promise<{ success: boolean; materials: any[]; errors?: Array<{ filePath: string; error: string }> }>;
  knowledgeListMaterials: () => Promise<{ success: boolean; materials: any[]; error?: string }>;
  knowledgeDeleteMaterial: (id: string) => Promise<{ success: boolean; error?: string }>;
  knowledgeReindexMaterial: (id: string) => Promise<{ success: boolean; material?: any; error?: string }>;
  onRAGStreamChunk: (
    callback: (data: RAGStreamChunkPayload) => void,
  ) => () => void;
  onRAGStreamComplete: (
    callback: (data: RAGStreamCompletePayload) => void,
  ) => () => void;
  onRAGStreamError: (
    callback: (data: RAGStreamErrorPayload) => void,
  ) => () => void;

  // Keybind Management
  getKeybinds: () => Promise<
    Array<{
      id: string;
      label: string;
      accelerator: string;
      isGlobal: boolean;
      defaultAccelerator: string;
    }>
  >;
  setKeybind: (id: string, accelerator: string) => Promise<boolean>;
  resetKeybinds: () => Promise<
    Array<{
      id: string;
      label: string;
      accelerator: string;
      isGlobal: boolean;
      defaultAccelerator: string;
    }>
  >;
  onKeybindsUpdate: (callback: (keybinds: Array<any>) => void) => () => void;

  // Global shortcut events (stealth: fired even when window is not focused)
  onGlobalShortcut: (callback: (data: { action: string }) => void) => () => void;

  // Profile Engine API
  profileUploadResume: (fileToken: string) => Promise<{ success: boolean; error?: string }>;
  profileGetStatus: () => Promise<{
    hasProfile: boolean;
    profileMode: boolean;
    name?: string;
    role?: string;
    totalExperienceYears?: number;
  }>;
  profileSetMode: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  profileDelete: () => Promise<{ success: boolean; error?: string }>;
  profileGetProfile: () => Promise<any>;
  profileSelectFile: () => Promise<{
    success?: boolean;
    cancelled?: boolean;
    fileToken?: string;
    fileName?: string;
    error?: string;
  }>;
  profileGetActiveScenario: () => Promise<{ success: boolean; scenario?: any; error?: string }>;
  profileListDocuments: (params?: { modeId?: string }) => Promise<{ success: boolean; documents: any[]; error?: string }>;
  profileUploadDocument: (params: { fileToken: string; docSubtype: string }) => Promise<{ success: boolean; id?: string; error?: string }>;
  profileUpdateDocumentSubtype: (params: { referenceFileId: string; docSubtype: string }) => Promise<{ success: boolean; error?: string }>;
  profileDeleteDocument: (params: { referenceFileId: string }) => Promise<{ success: boolean; error?: string }>;
  profileGetMasterProfile: () => Promise<{ success: boolean; profile?: any; error?: string }>;
  profileUpdateMasterProfile: (profile: any) => Promise<{ success: boolean; error?: string }>;

  // JD & Research API
  profileUploadJD: (fileToken: string) => Promise<{ success: boolean; error?: string }>;
  profileDeleteJD: () => Promise<{ success: boolean; error?: string }>;
  profileResearchCompany: (
    companyName: string,
    options?: { forceRefresh?: boolean; requestId?: string },
  ) => Promise<ProfileResearchCompanyResponse>;
  onResearchProgressChanged: (callback: (data: ResearchProgressPayload) => void) => () => void;
  profileClearResearchCache: () => Promise<{ success: boolean; deleted?: number; error?: string }>;
  testTavilyApiKey: (key: string) => Promise<{
    valid: boolean;
    reason?: string;
    quotaLow?: boolean;
    message?: string;
  }>;
  profileGenerateNegotiation: (
    force?: boolean,
  ) => Promise<{ success: boolean; script?: any; error?: string }>;
  profileGetNegotiationState: () => Promise<{
    success: boolean;
    state?: any;
    isActive?: boolean;
    error?: string;
  }>;
  profileResetNegotiation: () => Promise<{ success: boolean; error?: string }>;

  // Tavily Search API
  setTavilyApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;

  // Overlay Opacity (Stealth Mode)
  setOverlayOpacity: (opacity: number) => Promise<void>;
  onOverlayOpacityChanged: (callback: (opacity: number) => void) => () => void;

  // Verbose / Debug Logging
  getVerboseLogging: () => Promise<boolean>;
  setVerboseLogging: (enabled: boolean) => Promise<{ success: boolean }>;
  exportQaReport: () => Promise<{
    success: boolean;
    filePath?: string;
    error?: string;
    cancelled?: boolean;
  }>;
  getMeetingRetention: () => Promise<'forever' | '7d' | '30d' | 'never'>;
  setMeetingRetention: (
    retention: 'forever' | '7d' | '30d' | 'never',
  ) => Promise<{ success: boolean; error?: string }>;
  onMeetingRetentionChanged: (
    callback: (retention: 'forever' | '7d' | '30d' | 'never') => void,
  ) => () => void;
  getProviderDataScopes: () => Promise<{
    transcript?: boolean;
    screenshots?: boolean;
    reference_files?: boolean;
    profile_history?: boolean;
    embeddings?: boolean;
    post_call_summary?: boolean;
  }>;
  setProviderDataScopes: (scopes: {
    transcript?: boolean;
    screenshots?: boolean;
    reference_files?: boolean;
    profile_history?: boolean;
    embeddings?: boolean;
    post_call_summary?: boolean;
  }, options?: { mode: 'replace' | 'patch' }) => Promise<{ success: boolean; error?: string }>;
  onProviderDataScopesChanged: (
    callback: (scopes: {
      transcript?: boolean;
      screenshots?: boolean;
      reference_files?: boolean;
      profile_history?: boolean;
      embeddings?: boolean;
      post_call_summary?: boolean;
    }) => void,
  ) => () => void;
  getScreenUnderstandingMode: () => Promise<'vision_first' | 'vision_only' | 'private_vision'>;
  setScreenUnderstandingMode: (
    mode: 'vision_first' | 'vision_only' | 'private_vision',
  ) => Promise<{ success: boolean; error?: string }>;
  onScreenUnderstandingModeChanged: (
    callback: (mode: 'vision_first' | 'vision_only' | 'private_vision') => void,
  ) => () => void;
  getTechnicalInterviewVisionFirst: () => Promise<boolean>;
  setTechnicalInterviewVisionFirst: (
    enabled: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  onTechnicalInterviewVisionFirstChanged: (callback: (enabled: boolean) => void) => () => void;
  getLocalIntentEnhancementEnabled: () => Promise<boolean>;
  setLocalIntentEnhancementEnabled: (
    enabled: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  onLocalIntentEnhancementEnabledChanged: (callback: (enabled: boolean) => void) => () => void;
  /** @deprecated alias for technicalInterviewVisionFirst — retained so older renderer builds keep working. */
  getTechnicalInterviewDirectVision: () => Promise<boolean>;
  /** @deprecated alias for technicalInterviewVisionFirst — retained so older renderer builds keep working. */
  setTechnicalInterviewDirectVision: (
    enabled: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  /** @deprecated alias for technicalInterviewVisionFirstChanged — retained so older renderer builds keep working. */
  onTechnicalInterviewDirectVisionChanged: (callback: (enabled: boolean) => void) => () => void;
  getLogFilePath: () => Promise<string | null>;
  openLogFile: () => Promise<{ success: boolean; error?: string }>;

  // Arch
  getArch: () => Promise<string>;
  getOsVersion: () => Promise<string>;

  // Cropper API
  cropperConfirmed: (bounds: Electron.Rectangle) => void;
  cropperCancelled: () => void;
  onResetCropper: (
    callback: (data: { hudPosition: { x: number; y: number } }) => void,
  ) => () => void;

  // Platform
  platform: NodeJS.Platform;

  // Modes API
  modesGetAll: () => Promise<
    Array<{
      id: string;
      name: string;
      templateType: string;
      customContext: string;
      intentKeywords: Array<{ intent: string; keywordsCsv: string }>;
      isActive: boolean;
      createdAt: string;
      referenceFileCount: number;
    }>
  >;
  modesGetActive: () => Promise<{
    id: string;
    name: string;
    templateType: string;
    customContext: string;
    intentKeywords: Array<{ intent: string; keywordsCsv: string }>;
    isActive: boolean;
    createdAt: string;
  } | null>;
  modesCreate: (params: {
    name: string;
    templateType: string;
  }) => Promise<{ success: boolean; mode?: any; error?: string }>;
  modesUpdate: (
    id: string,
    updates: { name?: string; templateType?: string; customContext?: string; intentKeywords?: Array<{ intent: string; keywordsCsv: string }> },
  ) => Promise<{ success: boolean; error?: string }>;
  modesResetIntentKeywords: (
    id: string,
  ) => Promise<{ success: boolean; intentKeywords?: Array<{ intent: string; keywordsCsv: string }>; error?: string }>;
  modesDelete: (id: string) => Promise<{ success: boolean; error?: string }>;
  modesSetActive: (id: string | null) => Promise<{ success: boolean; error?: string }>;
  modesGetReferenceFiles: (
    modeId: string,
  ) => Promise<
    Array<{ id: string; modeId: string; fileName: string; content: string; createdAt: string }>
  >;
  modesUploadReferenceFile: (
    modeId: string,
  ) => Promise<{ success: boolean; cancelled?: boolean; file?: any; error?: string }>;
  modesDeleteReferenceFile: (id: string) => Promise<{ success: boolean; error?: string }>;
  modesSetReferenceFilePublish: (
    modeId: string,
    fileId: string,
    enabled: boolean,
  ) => Promise<{
    success: boolean;
    grant?: { modeId: string; revision: number; publish: Array<{ id: string; sha256: string }> };
    error?: string;
  }>;
  modesGetNoteSections: (modeId: string) => Promise<
    Array<{
      id: string;
      modeId: string;
      title: string;
      description: string;
      sortOrder: number;
      createdAt: string;
    }>
  >;
  modesAddNoteSection: (
    modeId: string,
    title: string,
    description: string,
  ) => Promise<{ success: boolean; section?: any; error?: string }>;
  modesUpdateNoteSection: (
    id: string,
    updates: { title?: string; description?: string },
  ) => Promise<{ success: boolean; error?: string }>;
  modesDeleteNoteSection: (id: string) => Promise<{ success: boolean; error?: string }>;
  modesRemoveAllNoteSections: (modeId: string) => Promise<{ success: boolean; error?: string }>;

  skillsRefresh: () => Promise<Array<{ id: string; name: string; description: string; source: 'builtin' | 'userData' }>>;
  skillsOpenFolder: () => Promise<{ success: boolean; path: string; error?: string }>;
  skillsGetSettings: () => Promise<SkillSettings>;
  skillsSetSettings: (settings: SkillSettings) => Promise<{ success: boolean; error?: string }>;
  skillsListActivations: () => Promise<SkillActivation[]>;
  skillsActivate: (input: {
    skillId: string;
    scope?: SkillActivation['scope'];
    source?: SkillActivation['source'];
    ttlMs?: number;
    reason?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  skillsDeactivate: (skillId: string, scope?: SkillActivation['scope']) => Promise<{ success: boolean; error?: string }>;
  skillsGetWatcherSettings: () => Promise<SkillWatcherSettings>;
  skillsSetWatcherSettings: (settings: Partial<SkillWatcherSettings>) => Promise<{ success: boolean; settings?: SkillWatcherSettings; error?: string }>;
  skillsListWatcherSuggestions: () => Promise<SkillWatcherSuggestion[]>;
  skillsAcceptWatcherSuggestion: (suggestionId: string) => Promise<{ success: boolean; suggestion?: SkillWatcherSuggestion; error?: string }>;
  skillsDismissWatcherSuggestion: (suggestionId: string) => Promise<{ success: boolean; suggestion?: SkillWatcherSuggestion; error?: string }>;
  transcriptSkillRun: (input: {
    skillId: string;
    meetingId?: string;
    meetingTitle?: string;
    transcriptMarkdown: string;
  }) => Promise<{ success: boolean; filePath?: string; error?: string }>;
  openPath: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
  onSkillWatcherSuggestionCreated: (callback: (data: { suggestion: SkillWatcherSuggestion }) => void) => () => void;
}

export const PROCESSING_EVENTS = {
  //global states
  UNAUTHORIZED: 'procesing-unauthorized',
  NO_SCREENSHOTS: 'processing-no-screenshots',

  //states for generating the initial solution
  INITIAL_START: 'initial-start',
  PROBLEM_EXTRACTED: 'problem-extracted',
  SOLUTION_SUCCESS: 'solution-success',
  INITIAL_SOLUTION_ERROR: 'solution-error',

  //states for processing the debugging
  DEBUG_START: 'debug-start',
  DEBUG_SUCCESS: 'debug-success',
  DEBUG_ERROR: 'debug-error',
} as const;

// Expose the Electron API to the renderer process
contextBridge.exposeInMainWorld('electronAPI', {
  getOnboardingState: selection => ipcRenderer.invoke('get-onboarding-state', selection),
  updateOnboardingProgress: action => ipcRenderer.invoke('update-onboarding-progress', action),
  validateOnboardingService: input => ipcRenderer.invoke('validate-onboarding-service', input),
  onOnboardingStateChanged: callback => {
    const listener = (_event: unknown, snapshot: Parameters<typeof callback>[0]) => callback(snapshot);
    ipcRenderer.on('onboarding-state-changed', listener);
    return () => { ipcRenderer.removeListener('onboarding-state-changed', listener); };
  },
  openOnboarding: input => ipcRenderer.invoke('open-onboarding', input),
  onOpenOnboarding: callback => {
    const listener = (_event: unknown, input: Parameters<typeof callback>[0]) => callback(input);
    ipcRenderer.on('open-onboarding', listener);
    return () => { ipcRenderer.removeListener('open-onboarding', listener); };
  },
  meetingPreparationSave: (input: MeetingPreparationSaveInput) =>
    ipcRenderer.invoke('meeting-preparation-save', input),
  meetingPreparationGet: (id: string) => ipcRenderer.invoke('meeting-preparation-get', id),
  meetingPreparationList: () => ipcRenderer.invoke('meeting-preparation-list'),
  meetingPreparationDelete: (id: string) => ipcRenderer.invoke('meeting-preparation-delete', id),
  meetingPreparationParseInput: (input: { id: string; rawInput: string }) =>
    ipcRenderer.invoke('meeting-preparation-parse-input', input),
  meetingPreparationPrepareContext: (input: { id: string; context: MeetingContext }) =>
    ipcRenderer.invoke('meeting-preparation-prepare-context', input),
  meetingPreparationGenerate: (id: string) => ipcRenderer.invoke('meeting-preparation-generate', id),
  meetingPreparationRecheckQuestion: (input: { preparationId: string; questionId: string }) =>
    ipcRenderer.invoke('meeting-preparation-recheck-question', input),
  meetingPreparationApplyMode: (id: string) => ipcRenderer.invoke('meeting-preparation-apply-mode', id),
  meetingPreparationCancelOperation: (id: string) =>
    ipcRenderer.invoke('meeting-preparation-cancel-operation', id),
  meetingPreparationDictationStart: () =>
    ipcRenderer.invoke('meeting-preparation-dictation-start'),
  meetingPreparationDictationStop: () =>
    ipcRenderer.invoke('meeting-preparation-dictation-stop'),
  meetingPreparationDictationCancel: () =>
    ipcRenderer.invoke('meeting-preparation-dictation-cancel'),
  ...(process.env.ELECTRON_E2E === '1'
    ? {
        meetingPreparationDictationInject: (payload: {
          text: string;
          final: boolean;
          timestamp?: number;
        }) => ipcRenderer.invoke('meeting-preparation-dictation-inject', payload),
      }
    : {}),
  onMeetingPreparationDictationTranscript: (
    callback: (payload: { text: string; final: boolean; timestamp: number }) => void,
  ) => {
    const subscription = (
      _event: Electron.IpcRendererEvent,
      payload: { text: string; final: boolean; timestamp: number },
    ) => callback(payload);
    ipcRenderer.on('meeting-preparation-dictation-transcript', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-preparation-dictation-transcript', subscription);
    };
  },
  updateContentDimensions: (dimensions: { width: number; height: number }) =>
    ipcRenderer.invoke('update-content-dimensions', dimensions),
  updateContentDimensionsCentered: (dimensions: { width: number; height: number }) =>
    ipcRenderer.invoke('update-content-dimensions-centered', dimensions),
  getRecognitionLanguages: () => ipcRenderer.invoke('get-recognition-languages'),
  takeScreenshot: () => ipcRenderer.invoke('take-screenshot'),
  takeSelectiveScreenshot: () => ipcRenderer.invoke('take-selective-screenshot'),
  getScreenshots: () => ipcRenderer.invoke('get-screenshots'),
  deleteScreenshot: (path: string) => ipcRenderer.invoke('delete-screenshot', path),

  // Event listeners
  onScreenshotTaken: (callback: (data: { path: string; preview: string; accessToken: string }) => void) => {
    const subscription = (_: any, data: { path: string; preview: string; accessToken: string }) => callback(data);
    ipcRenderer.on('screenshot-taken', subscription);
    return () => {
      ipcRenderer.removeListener('screenshot-taken', subscription);
    };
  },
  onScreenshotAttached: (callback: (data: { path: string; preview: string; accessToken: string }) => void) => {
    const subscription = (_: any, data: { path: string; preview: string; accessToken: string }) => callback(data);
    ipcRenderer.on('screenshot-attached', subscription);
    return () => {
      ipcRenderer.removeListener('screenshot-attached', subscription);
    };
  },
  onCaptureAndProcess: (callback: (data: { path: string; preview: string; accessToken: string }) => void) => {
    const subscription = (_: any, data: { path: string; preview: string; accessToken: string }) => callback(data);
    ipcRenderer.on('capture-and-process', subscription);
    return () => {
      ipcRenderer.removeListener('capture-and-process', subscription);
    };
  },
  onSolutionsReady: (callback: (solutions: string) => void) => {
    const subscription = (_: any, solutions: string) => callback(solutions);
    ipcRenderer.on('solutions-ready', subscription);
    return () => {
      ipcRenderer.removeListener('solutions-ready', subscription);
    };
  },
  onResetView: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('reset-view', subscription);
    return () => {
      ipcRenderer.removeListener('reset-view', subscription);
    };
  },
  onSolutionStart: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.INITIAL_START, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.INITIAL_START, subscription);
    };
  },
  onDebugStart: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.DEBUG_START, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.DEBUG_START, subscription);
    };
  },

  onDebugSuccess: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('debug-success', subscription);
    return () => {
      ipcRenderer.removeListener('debug-success', subscription);
    };
  },
  onDebugError: (callback: (error: string) => void) => {
    const subscription = (_: any, error: string) => callback(error);
    ipcRenderer.on(PROCESSING_EVENTS.DEBUG_ERROR, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.DEBUG_ERROR, subscription);
    };
  },
  onSolutionError: (callback: (error: string) => void) => {
    const subscription = (_: any, error: string) => callback(error);
    ipcRenderer.on(PROCESSING_EVENTS.INITIAL_SOLUTION_ERROR, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.INITIAL_SOLUTION_ERROR, subscription);
    };
  },
  onProcessingNoScreenshots: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.NO_SCREENSHOTS, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.NO_SCREENSHOTS, subscription);
    };
  },

  onProblemExtracted: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on(PROCESSING_EVENTS.PROBLEM_EXTRACTED, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.PROBLEM_EXTRACTED, subscription);
    };
  },
  onSolutionSuccess: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on(PROCESSING_EVENTS.SOLUTION_SUCCESS, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.SOLUTION_SUCCESS, subscription);
    };
  },
  onUnauthorized: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.UNAUTHORIZED, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.UNAUTHORIZED, subscription);
    };
  },
  moveWindowLeft: () => ipcRenderer.invoke('move-window-left'),
  moveWindowRight: () => ipcRenderer.invoke('move-window-right'),
  moveWindowUp: () => ipcRenderer.invoke('move-window-up'),
  moveWindowDown: () => ipcRenderer.invoke('move-window-down'),
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  windowIsMaximized: () => ipcRenderer.invoke('window-is-maximized'),

  analyzeImageFile: (fileToken: string) => ipcRenderer.invoke('analyze-image-file', fileToken),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  toggleWindow: () => ipcRenderer.invoke('toggle-window'),
  showWindow: (inactive?: boolean) => ipcRenderer.invoke('show-window', inactive),
  hideWindow: () => ipcRenderer.invoke('hide-window'),
  showOverlay: () => ipcRenderer.invoke('show-overlay'),
  hideOverlay: () => ipcRenderer.invoke('hide-overlay'),
  getMeetingActive: () => ipcRenderer.invoke('get-meeting-active'),
  onMeetingStateChanged: (callback: (data: MeetingStateEvent) => void) => {
    const subscription = (_: any, data: MeetingStateEvent) => callback(data);
    ipcRenderer.on('meeting-state-changed', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-state-changed', subscription);
    };
  },
  onMeetingStartStatus: (callback: (status: MeetingStartStatus) => void) => {
    const subscription = (_: any, status: MeetingStartStatus) => callback(status);
    ipcRenderer.on('meeting-start-status', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-start-status', subscription);
    };
  },
  onMeetingAudioError: (callback: (message: string) => void) => {
    const subscription = (_: any, message: string) => callback(message);
    ipcRenderer.on('meeting-audio-error', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-audio-error', subscription);
    };
  },
  onWindowMaximizedChanged: (callback: (isMaximized: boolean) => void) => {
    const subscription = (_: any, isMaximized: boolean) => callback(isMaximized);
    ipcRenderer.on('window-maximized-changed', subscription);
    return () => {
      ipcRenderer.removeListener('window-maximized-changed', subscription);
    };
  },
  onEnsureExpanded: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('ensure-expanded', subscription);
    return () => {
      ipcRenderer.removeListener('ensure-expanded', subscription);
    };
  },
  toggleAdvancedSettings: () => ipcRenderer.invoke('toggle-advanced-settings'),
  openSettingsTab: (tab: string) => ipcRenderer.invoke('settings:open-tab', tab),
  openModesManager: () => ipcRenderer.invoke('modes:open-manager'),
  onOpenSettingsTab: (callback: (tab: string) => void) => {
    const subscription = (_: any, tab: string) => callback(tab);
    ipcRenderer.on('settings:open-tab', subscription);
    return () => {
      ipcRenderer.removeListener('settings:open-tab', subscription);
    };
  },
  onOpenModesManager: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('modes:open-manager', subscription);
    return () => {
      ipcRenderer.removeListener('modes:open-manager', subscription);
    };
  },
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  getLauncherAds: () => ipcRenderer.invoke('get-launcher-ads'),
  openAdLink: (url: string) => ipcRenderer.invoke('open-ad-link', url),
  setOverlayMousePassthrough: (enabled: boolean) =>
    ipcRenderer.invoke('set-overlay-mouse-passthrough', enabled),
  setOverlayAutomaticInteractive: (interactive: boolean) =>
    ipcRenderer.invoke('set-overlay-automatic-interactive', interactive),
  toggleOverlayMousePassthrough: () => ipcRenderer.invoke('toggle-overlay-mouse-passthrough'),
  getOverlayMousePassthrough: () => ipcRenderer.invoke('get-overlay-mouse-passthrough'),
  setOpenAtLogin: (open: boolean) => ipcRenderer.invoke('set-open-at-login', open),
  getOpenAtLogin: () => ipcRenderer.invoke('get-open-at-login'),

  // Skills — local SKILL.md instructions surfaced in Settings and the overlay.
  skillsRefresh: () => ipcRenderer.invoke('skills:list'),
  skillsOpenFolder: () => ipcRenderer.invoke('skills:open-folder'),
  skillsGetSettings: () => ipcRenderer.invoke('skills:get-settings'),
  skillsSetSettings: (settings) => ipcRenderer.invoke('skills:set-settings', settings),
  skillsListActivations: () => ipcRenderer.invoke('skills:list-activations'),
  skillsActivate: (input) => ipcRenderer.invoke('skills:activate', input),
  skillsDeactivate: (skillId, scope) => ipcRenderer.invoke('skills:deactivate', skillId, scope),
  skillsGetWatcherSettings: () => ipcRenderer.invoke('skills:get-watcher-settings'),
  skillsSetWatcherSettings: (settings) => ipcRenderer.invoke('skills:set-watcher-settings', settings),
  skillsListWatcherSuggestions: () => ipcRenderer.invoke('skills:list-watcher-suggestions'),
  skillsAcceptWatcherSuggestion: (suggestionId) => ipcRenderer.invoke('skills:accept-watcher-suggestion', suggestionId),
  skillsDismissWatcherSuggestion: (suggestionId) => ipcRenderer.invoke('skills:dismiss-watcher-suggestion', suggestionId),
  transcriptSkillRun: (input) => ipcRenderer.invoke('transcript-skills:run', input),
  openPath: (targetPath) => ipcRenderer.invoke('shell:open-path', targetPath),


  onSettingsVisibilityChange: (callback: (isVisible: boolean) => void) => {
    const subscription = (_: any, isVisible: boolean) => callback(isVisible);
    ipcRenderer.on('settings-visibility-changed', subscription);
    return () => {
      ipcRenderer.removeListener('settings-visibility-changed', subscription);
    };
  },

  onToggleExpand: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('toggle-expand', subscription);
    return () => {
      ipcRenderer.removeListener('toggle-expand', subscription);
    };
  },

  // LLM Model Management
  getCurrentLlmConfig: () => ipcRenderer.invoke('get-current-llm-config'),
  getAvailableOllamaModels: () => ipcRenderer.invoke('get-available-ollama-models'),
  switchToOllama: (model?: string, url?: string) =>
    ipcRenderer.invoke('switch-to-ollama', model, url),
  switchToGemini: (apiKey?: string, modelId?: string) =>
    ipcRenderer.invoke('switch-to-gemini', apiKey, modelId),
  testLlmConnection: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'doubao', apiKey: string) =>
    ipcRenderer.invoke('test-llm-connection', provider, apiKey),
  selectServiceAccount: () => ipcRenderer.invoke('select-service-account'),

  // API Key Management
  setGeminiApiKey: (apiKey: string) => ipcRenderer.invoke('set-gemini-api-key', apiKey),
  setGroqApiKey: (apiKey: string) => ipcRenderer.invoke('set-groq-api-key', apiKey),
  setOpenaiApiKey: (apiKey: string) => ipcRenderer.invoke('set-openai-api-key', apiKey),
  setClaudeApiKey: (apiKey: string) => ipcRenderer.invoke('set-claude-api-key', apiKey),
  setDoubaoLlmApiKey: (apiKey: string) => ipcRenderer.invoke('set-doubao-llm-api-key', apiKey),
  setDoubaoEmbeddingModel: (model: string) => ipcRenderer.invoke('set-doubao-embedding-model', model),
  setNativelyApiKey: (apiKey: string, options?: { selectAsDefault?: boolean; deferValidation?: boolean }) => ipcRenderer.invoke('set-natively-api-key', apiKey, options),
  getStoredCredentials: () => ipcRenderer.invoke('get-stored-credentials'),

  // Permissions
  checkPermissions: () => ipcRenderer.invoke('permissions:check'),
  requestMicPermission: () => ipcRenderer.invoke('permissions:request-mic'),
  repairTccPermission: (scope: 'screen' | 'microphone' | 'both') =>
    ipcRenderer.invoke('permissions:repair-tcc', scope),
  restartAfterTccRepair: () => ipcRenderer.invoke('permissions:restart-after-repair'),

  // STT Provider Management
  setSttProvider: (
    provider:
      | 'none'
      | 'google'
      | 'groq'
      | 'openai'
      | 'deepgram'
      | 'elevenlabs'
      | 'azure'
      | 'ibmwatson'
      | 'soniox'
      | 'doubao'
      | 'doubao-auc'
      | 'qcloud-stt'
      | 'natively'
      | 'local-whisper'
      | 'local-sensevoice',
  ) => ipcRenderer.invoke('set-stt-provider', provider),
  getSttProvider: () => ipcRenderer.invoke('get-stt-provider'),
  getSpeakerSeparationMode: () => ipcRenderer.invoke('get-speaker-separation-mode'),
  setSpeakerSeparationMode: (mode: 'auto' | 'off') =>
    ipcRenderer.invoke('set-speaker-separation-mode', mode),
  getSpeakerVerificationMode: () => ipcRenderer.invoke('get-speaker-verification-mode'),
  setSpeakerVerificationMode: (mode: 'off' | 'local') =>
    ipcRenderer.invoke('set-speaker-verification-mode', mode),
  speakerVerificationGetStatus: () => ipcRenderer.invoke('speaker-verification:get-status'),
  speakerVerificationGetHealth: (options?: { smokeTest?: boolean }) => ipcRenderer.invoke('speaker-verification:get-health', options),
  speakerVerificationGetQualityPolicy: () => ipcRenderer.invoke('speaker-verification:get-quality-policy'),
  speakerVerificationEnroll: (samples: Array<{ samples?: number[]; pcm16?: ArrayBuffer; sampleRate: number; deviceFingerprint?: string }>) =>
    ipcRenderer.invoke('speaker-verification:enroll', samples),
  speakerVerificationDeleteProfile: () => ipcRenderer.invoke('speaker-verification:delete-profile'),
  speakerVerificationSetSessionOverride: (input: import('../shared/transcriptIpc').SpeakerVerificationSessionOverride) => ipcRenderer.invoke('speaker-verification:set-session-override', input),
  confirmDynamicActionSpeaker: (input: import('../src/types/electron').DynamicActionSpeakerConfirmation) =>
    ipcRenderer.invoke('speaker-confirmation:confirm-dynamic-actions', input),
  setGroqSttApiKey: (apiKey: string) => ipcRenderer.invoke('set-groq-stt-api-key', apiKey),
  setOpenAiSttApiKey: (apiKey: string) => ipcRenderer.invoke('set-openai-stt-api-key', apiKey),
  setOpenAiSttBaseUrl: (url: string) => ipcRenderer.invoke('set-openai-stt-base-url', url),
  setDeepgramApiKey: (apiKey: string) => ipcRenderer.invoke('set-deepgram-api-key', apiKey),
  setElevenLabsApiKey: (apiKey: string) => ipcRenderer.invoke('set-elevenlabs-api-key', apiKey),
  setAzureApiKey: (apiKey: string) => ipcRenderer.invoke('set-azure-api-key', apiKey),
  setAzureRegion: (region: string) => ipcRenderer.invoke('set-azure-region', region),
  setIbmWatsonApiKey: (apiKey: string) => ipcRenderer.invoke('set-ibmwatson-api-key', apiKey),
  setGroqSttModel: (model: string) => ipcRenderer.invoke('set-groq-stt-model', model),
  setSonioxApiKey: (apiKey: string) => ipcRenderer.invoke('set-soniox-api-key', apiKey),
  setDoubaoApiKey: (apiKey: string) => ipcRenderer.invoke('set-doubao-api-key', apiKey),
  setIbmWatsonRegion: (region: string) => ipcRenderer.invoke('set-ibmwatson-region', region),
  testSttConnection: (
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt',
    apiKey: string,
    region?: string,
  ) => ipcRenderer.invoke('test-stt-connection', provider, apiKey, region),
  testSavedSttConnection: (
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'doubao' | 'doubao-auc' | 'qcloud-stt',
    region?: string,
  ) => ipcRenderer.invoke('test-saved-stt-connection', provider, region),
  localWhisperGetModels: () => ipcRenderer.invoke('local-whisper-get-models'),
  getStorageUsage: () => ipcRenderer.invoke('storage:get-usage'),
  deleteDownloadedModel: (kind: DownloadedModelKind, modelId: string) =>
    ipcRenderer.invoke('storage:delete-downloaded-model', kind, modelId),
  deleteLegacyData: (candidateId: string) =>
    ipcRenderer.invoke('storage:delete-legacy-data', candidateId),
  localWhisperSetModel: (modelId: string) => ipcRenderer.invoke('local-whisper-set-model', modelId),
  localWhisperDeleteModel: (modelId: string) =>
    ipcRenderer.invoke('local-whisper-delete-model', modelId),
  localWhisperStartDownload: (modelId: string) =>
    ipcRenderer.invoke('local-whisper-start-download', modelId),
  onLocalWhisperDownloadProgress: (cb: (data: { modelId: string; progress: number }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-whisper-download-progress', listener);
    return () => ipcRenderer.removeListener('local-whisper-download-progress', listener);
  },
  onLocalWhisperDownloadComplete: (cb: (data: { modelId: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-whisper-download-complete', listener);
    return () => ipcRenderer.removeListener('local-whisper-download-complete', listener);
  },
  onLocalWhisperDownloadError: (cb: (data: { modelId: string; error: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-whisper-download-error', listener);
    return () => ipcRenderer.removeListener('local-whisper-download-error', listener);
  },
  localWhisperPreload: (modelId?: string) => ipcRenderer.invoke('local-whisper-preload', modelId),
  localSenseVoiceGetModels: () => ipcRenderer.invoke('local-sensevoice-get-models'),
  localSenseVoiceGetTerms: () => ipcRenderer.invoke('local-sensevoice-get-terms'),
  localSenseVoiceSetTerms: (input: {
    terms: LocalSenseVoiceTermEntry[];
    revision: number;
    correctionEnabled?: boolean;
  }) => ipcRenderer.invoke('local-sensevoice-set-terms', input),
  localSenseVoiceAddTermPair: (input: { variant: string; canonical: string }) => ipcRenderer.invoke('local-sensevoice-add-term-pair', input),
  localSenseVoiceDeleteModel: (modelId: string) =>
    ipcRenderer.invoke('local-sensevoice-delete-model', modelId),
  localSenseVoiceStartDownload: (modelId: string) =>
    ipcRenderer.invoke('local-sensevoice-start-download', modelId),
  onLocalSenseVoiceDownloadProgress: (cb: (data: { modelId: string; progress: number }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-sensevoice-download-progress', listener);
    return () => ipcRenderer.removeListener('local-sensevoice-download-progress', listener);
  },
  onLocalSenseVoiceDownloadComplete: (cb: (data: { modelId: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-sensevoice-download-complete', listener);
    return () => ipcRenderer.removeListener('local-sensevoice-download-complete', listener);
  },
  onLocalSenseVoiceDownloadError: (cb: (data: { modelId: string; error: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-sensevoice-download-error', listener);
    return () => ipcRenderer.removeListener('local-sensevoice-download-error', listener);
  },
  localSenseVoicePreload: (modelId?: string) => ipcRenderer.invoke('local-sensevoice-preload', modelId),
  localWhisperGetChannelConfig: () => ipcRenderer.invoke('local-whisper-get-channel-config'),
  localWhisperSetChannelConfig: (cfg: { enabled?: boolean; micModelId?: string; systemModelId?: string }) =>
    ipcRenderer.invoke('local-whisper-set-channel-config', cfg),
  localWhisperGetHardware: () => ipcRenderer.invoke('local-whisper-get-hardware'),

  // Local ONNX Models Management
  localModelsGetList: () => ipcRenderer.invoke('local-models-get-list'),
  localModelsStartDownload: (modelId: string) =>
    ipcRenderer.invoke('local-models-start-download', modelId),
  localModelsDeleteModel: (modelId: string) =>
    ipcRenderer.invoke('local-models-delete-model', modelId),
  onLocalModelsDownloadProgress: (cb: (data: { modelId: string; progress: number }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-models-download-progress', listener);
    return () => ipcRenderer.removeListener('local-models-download-progress', listener);
  },
  onLocalModelsDownloadComplete: (cb: (data: { modelId: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-models-download-complete', listener);
    return () => ipcRenderer.removeListener('local-models-download-complete', listener);
  },
  onLocalModelsDownloadError: (cb: (data: { modelId: string; error: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-models-download-error', listener);
    return () => ipcRenderer.removeListener('local-models-download-error', listener);
  },

  // STT Config Events (Adapted from public PR #173 — verify premium interaction)
  onSttConfigChanged: (callback: (data: { configured: boolean; provider: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('stt-config-changed', subscription);
    return () => {
      ipcRenderer.removeListener('stt-config-changed', subscription);
    };
  },
  onCredentialsChanged: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('credentials-changed', subscription);
    return () => {
      ipcRenderer.removeListener('credentials-changed', subscription);
    };
  },

  // Native Audio Service Events
  onSpeakerIdentityCorrected: (callback: (segment: NativeAudioTranscriptPayload) => void) => {
    const subscription = (_: Electron.IpcRendererEvent, segment: NativeAudioTranscriptPayload) => callback(segment);
    ipcRenderer.on('speaker-identity-corrected', subscription);
    return () => { ipcRenderer.removeListener('speaker-identity-corrected', subscription); };
  },
  onNativeAudioTranscriptBatch: (
    callback: (batch: TranscriptBatchPayload) => void,
  ) => {
    const subscription = (_: Electron.IpcRendererEvent, batch: TranscriptBatchPayload) => callback(batch);
    ipcRenderer.on('native-audio-transcript-batch', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-transcript-batch', subscription);
    };
  },
  onNativeAudioTranscript: (
    callback: (transcript: NativeAudioTranscriptPayload) => void,
  ) => {
    const subscription = (_: Electron.IpcRendererEvent, batch: TranscriptBatchPayload) => {
      batch.items.forEach(callback);
    };
    ipcRenderer.on('native-audio-transcript-batch', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-transcript-batch', subscription);
    };
  },
  onNativeAudioSuggestion: (
    callback: (suggestion: { context: string; lastQuestion: string; confidence: number }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('native-audio-suggestion', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-suggestion', subscription);
    };
  },
  onNativeAudioConnected: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('native-audio-connected', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-connected', subscription);
    };
  },
  onNativeAudioDisconnected: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('native-audio-disconnected', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-disconnected', subscription);
    };
  },
  onSuggestionGenerated: (
    callback: (data: { question: string; suggestion: string; confidence: number }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('suggestion-generated', subscription);
    return () => {
      ipcRenderer.removeListener('suggestion-generated', subscription);
    };
  },
  onSuggestionProcessingStart: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('suggestion-processing-start', subscription);
    return () => {
      ipcRenderer.removeListener('suggestion-processing-start', subscription);
    };
  },
  onSuggestionError: (callback: (error: { error: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('suggestion-error', subscription);
    return () => {
      ipcRenderer.removeListener('suggestion-error', subscription);
    };
  },
  generateSuggestion: (context: string, lastQuestion: string) =>
    ipcRenderer.invoke('generate-suggestion', context, lastQuestion),

  getNativeAudioStatus: () => ipcRenderer.invoke('native-audio-status'),
  getInputDevices: () => ipcRenderer.invoke('get-input-devices'),
  getMeetingAudioStatus: () => ipcRenderer.invoke('get-meeting-audio-status'),
  switchMeetingAudioOutput: (epoch, target) => ipcRenderer.invoke('switch-meeting-audio-output', epoch, target),
  getOutputDevices: () => ipcRenderer.invoke('get-output-devices'),
  setRecognitionLanguage: (key: string) => ipcRenderer.invoke('set-recognition-language', key),
  getAiResponseLanguages: () => ipcRenderer.invoke('get-ai-response-languages'),
  setAiResponseLanguage: (language: string) =>
    ipcRenderer.invoke('set-ai-response-language', language),
  getSttLanguage: () => ipcRenderer.invoke('get-stt-language'),
  getSttLanguageCompatibility: () => ipcRenderer.invoke('get-stt-language-compatibility'),
  getAiResponseLanguage: () => ipcRenderer.invoke('get-ai-response-language'),
  onSttLanguageAutoDetected: (callback: (bcp47: string) => void) => {
    const subscription = (_: any, bcp47: string) => callback(bcp47);
    ipcRenderer.on('stt-language-auto-detected', subscription);
    return () => {
      ipcRenderer.removeListener('stt-language-auto-detected', subscription);
    };
  },
  onSystemAudioPermissionDenied: (callback: (message: string) => void) => {
    const subscription = (_: any, message: string) => callback(message);
    ipcRenderer.on('system-audio-permission-denied', subscription);
    return () => {
      ipcRenderer.removeListener('system-audio-permission-denied', subscription);
    };
  },
  onDeviceSelectionApplied: (
    callback: (payload: {
      kind: 'input' | 'output';
      requested: string | null;
      actual: string | null;
      fellBack: boolean;
      reason?: string;
    }) => void,
  ) => {
    const subscription = (_: any, payload: any) => callback(payload);
    ipcRenderer.on('device-selection-applied', subscription);
    return () => {
      ipcRenderer.removeListener('device-selection-applied', subscription);
    };
  },
  onAudioCaptureFailed: (
    callback: (payload: {
      channel: 'system' | 'mic';
      state?: 'starting' | 'healthy' | 'recovering' | 'failed';
      source?: 'capture' | 'stt';
      message: string;
      code?: string;
      recommendedFix?: 'open-settings' | 'reset-tcc' | 'restart-app' | 'none';
      staleGrantSuspected?: boolean;
      attempt: number;
      maxAttempts: number;
      backend?: string;
      routeDiagnostics?: {
        requestedOutputId: string | null;
        requestedOutputName: string | null;
        defaultOutputId: string | null;
        defaultOutputName: string | null;
        usingDefaultRoute: boolean;
        selectedDiffersFromDefault: boolean;
      };
      terminal?: boolean;
      stuck?: boolean;
    }) => void,
  ) => {
    const subscription = (_: any, payload: any) => callback(payload);
    ipcRenderer.on('audio-capture-failed', subscription);
    return () => {
      ipcRenderer.removeListener('audio-capture-failed', subscription);
    };
  },

  // STT Status Events
  onSttStatusChanged: (
    callback: (data: {
      state: 'connected' | 'reconnecting' | 'failed';
      provider: string;
      error?: string;
      channel: 'user' | 'interviewer';
      reconnectAttempts?: number;
    }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('stt-status', subscription);
    return () => {
      ipcRenderer.removeListener('stt-status', subscription);
    };
  },

  // Intelligence Mode IPC
  generateAssist: () => ipcRenderer.invoke('generate-assist'),
  generateWhatToSay: (
    question?: string,
    imageTokens?: string[],
    options?: { promptInstruction?: string; persist?: boolean; source?: 'overlay' | 'launcher' | 'dynamic_action'; requestId?: string; modeEvent?: ModeEventContext; businessSystemSourceId?: string },
  ) => ipcRenderer.invoke('generate-what-to-say', question, imageTokens, options),
  generateClarify: () => ipcRenderer.invoke('generate-clarify'),
  generateCodeHint: (imageTokens?: string[], problemStatement?: string) =>
    ipcRenderer.invoke('generate-code-hint', imageTokens, problemStatement),
  generateBrainstorm: (imageTokens?: string[], problemStatement?: string) =>
    ipcRenderer.invoke('generate-brainstorm', imageTokens, problemStatement),
  generateRecap: () => ipcRenderer.invoke('generate-recap'),
  submitManualQuestion: (question: string) =>
    ipcRenderer.invoke('submit-manual-question', question),
  getIntelligenceContext: () => ipcRenderer.invoke('get-intelligence-context'),
  testInjectTranscript: (segment: {
    speaker: string;
    text: string;
    timestamp?: number;
    final?: boolean;
  }) => ipcRenderer.invoke('test-inject-transcript', segment),
  testGetModeContext: () => ipcRenderer.invoke('test-get-mode-context'),
  resetIntelligence: () => ipcRenderer.invoke('reset-intelligence'),

  // Action Button Mode (Dynamic Recap / Brainstorm toggle)
  getActionButtonMode: () => ipcRenderer.invoke('get-action-button-mode'),
  setActionButtonMode: (mode: 'recap' | 'brainstorm') =>
    ipcRenderer.invoke('set-action-button-mode', mode),
  onActionButtonModeChanged: (callback: (mode: 'recap' | 'brainstorm') => void) => {
    const subscription = (_: any, mode: 'recap' | 'brainstorm') => callback(mode);
    ipcRenderer.on('action-button-mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('action-button-mode-changed', subscription);
    };
  },

  onModeChanged: (callback: (data: { id: string | null; name: string | null }) => void) => {
    const subscription = (_: any, data: { id: string | null; name: string | null }) =>
      callback(data);
    ipcRenderer.on('mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('mode-changed', subscription);
    };
  },

  // Meeting Lifecycle
  startMeeting: (metadata?: any) => ipcRenderer.invoke('start-meeting', metadata),
  endMeeting: () => ipcRenderer.invoke('end-meeting'),
  benchmarkInjectTranscript: (payload: NativeAudioTranscriptPayload) =>
    ipcRenderer.invoke('benchmark:inject-transcript', payload),
  benchmarkPrepareRag: (input: { fileName: string; content: string }) =>
    ipcRenderer.invoke('benchmark:prepare-rag', input),
  benchmarkRunRagQuery: (input: { query: string; transcript?: string; runId?: string }) =>
    ipcRenderer.invoke('benchmark:run-rag-query', input),
  benchmarkGetRuntimeSnapshot: (input: {
    elapsedMs: number;
    phase: LongMeetingBenchmarkPhase;
    checkpoint?: 'T0' | 'T1' | 'T2';
  }) => ipcRenderer.invoke('benchmark:get-runtime-snapshot', input),
  benchmarkMarkStop: () => ipcRenderer.invoke('benchmark:mark-stop'),
  finalizeMicSTT: () => ipcRenderer.invoke('finalize-mic-stt'),
  getRecentMeetings: () => ipcRenderer.invoke('get-recent-meetings'),
  getMeetingDetails: (id: string) => ipcRenderer.invoke('get-meeting-details', id),
  retryMeetingSummary: (id: string) => ipcRenderer.invoke('retry-meeting-summary', id),
  exportMeetingDocx: (meetingId: string, includeTranscript: boolean | { profile: 'minutes' | 'archive'; expectedRevision: number }) =>
    ipcRenderer.invoke('export-meeting-docx', meetingId, includeTranscript),
  copyMeetingMinutes: (meetingId: string, expectedRevision: number) => ipcRenderer.invoke('copy-meeting-minutes', meetingId, expectedRevision),
  onMeetingCloseRequest: (callback: (timedOut: boolean) => Promise<boolean>) => {
    meetingCloseHandlers.add(callback);
    return () => { meetingCloseHandlers.delete(callback); };
  },
  applyMeetingEdit: (request: MeetingEditRequest) => ipcRenderer.invoke('meeting-apply-edit', request),
  updateMeetingTitle: (id: string, title: string) =>
    ipcRenderer.invoke('update-meeting-title', { id, title }),
  updateMeetingSummary: (id: string, updates: any) =>
    ipcRenderer.invoke('update-meeting-summary', { id, updates }),
  deleteMeeting: (id: string) => ipcRenderer.invoke('delete-meeting', id),

  onMeetingsUpdated: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('meetings-updated', subscription);
    return () => {
      ipcRenderer.removeListener('meetings-updated', subscription);
    };
  },

  // Window Mode
  setWindowMode: (mode: 'launcher' | 'overlay', inactive?: boolean) =>
    ipcRenderer.invoke('set-window-mode', mode, inactive),

  // Intelligence Mode Events
  onIntelligenceAssistUpdate: (callback: (data: { insight: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-assist-update', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-assist-update', subscription);
    };
  },
  // Phase 3 — Dynamic Action Cards
  onRealtimeReply: (callback: (data: import('../shared/realtimeReply').ReplyEvent) => void) => {
    const listener = (_event: unknown, data: import('../shared/realtimeReply').ReplyEvent) => callback(data);
    ipcRenderer.on('realtime-reply', listener);
    return () => ipcRenderer.removeListener('realtime-reply', listener);
  },
  readRealtimeReply: (key: import('../shared/realtimeReply').ReplyKey) => ipcRenderer.invoke('read-realtime-reply', key),
  ackRealtimeReply: (key: import('../shared/realtimeReply').ReplyKey) => ipcRenderer.invoke('ack-realtime-reply', key),
  onIntelligenceDynamicAction: (callback: (data: { action: any }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-dynamic-action', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-dynamic-action', subscription);
    };
  },
  onIntelligenceDynamicActionAvailability: (callback: (data: DynamicActionAvailabilityEvent) => void) => {
    const subscription = (_: unknown, data: DynamicActionAvailabilityEvent) => callback(data);
    ipcRenderer.on('intelligence-dynamic-action-availability', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-dynamic-action-availability', subscription);
    };
  },
  onSkillWatcherSuggestionCreated: (callback: (data: { suggestion: SkillWatcherSuggestion }) => void) => {
    const subscription = (_: any, data: { suggestion: SkillWatcherSuggestion }) => callback(data);
    ipcRenderer.on('skill-watcher-suggestion-created', subscription);
    return () => {
      ipcRenderer.removeListener('skill-watcher-suggestion-created', subscription);
    };
  },
  acceptDynamicAction: (actionId: string, options?: { triggerSource?: 'manual' | 'auto_countdown' }) =>
    ipcRenderer.invoke('dynamic-action:accept', actionId, options),
  reportDynamicActionUiStage: (report: DynamicActionUiStageReport) =>
    ipcRenderer.invoke('dynamic-action:ui-stage', report),
  completeDynamicAction: (actionId: string) =>
    ipcRenderer.invoke('dynamic-action:complete', actionId),
  failDynamicActionGeneration: (actionId: string) =>
    ipcRenderer.invoke('dynamic-action:generation-failed', actionId),
  dismissDynamicAction: (actionId: string) =>
    ipcRenderer.invoke('dynamic-action:dismiss', actionId),
  listDynamicActions: () => ipcRenderer.invoke('dynamic-action:list'),
  onIntelligenceSuggestedAnswerToken: (
    callback: (data: { token: string; question: string; confidence: number; requestId?: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-suggested-answer-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-suggested-answer-token', subscription);
    };
  },
  onIntelligenceSuggestedAnswer: (
    callback: (data: { answer: string; question: string; confidence: number; requestId?: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-suggested-answer', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-suggested-answer', subscription);
    };
  },
  // Sprint 7: dedicated negotiation-coaching channel.
  onIntelligenceNegotiationCoaching: (callback: (data: { payload: any }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-negotiation-coaching', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-negotiation-coaching', subscription);
    };
  },
  // Sprint 9: time-batched IPC token channel.
  onIntelligenceTokenBatch: (callback: (data: { kind: string; items: any[] }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-token-batch', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-token-batch', subscription);
    };
  },
  onIntelligenceRefinedAnswerToken: (
    callback: (data: { token: string; intent: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-refined-answer-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-refined-answer-token', subscription);
    };
  },
  onIntelligenceRefinedAnswer: (callback: (data: { answer: string; intent: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-refined-answer', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-refined-answer', subscription);
    };
  },
  onIntelligenceRecapToken: (callback: (data: { token: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-recap-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-recap-token', subscription);
    };
  },
  onIntelligenceRecap: (callback: (data: { summary: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-recap', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-recap', subscription);
    };
  },
  onIntelligenceClarifyToken: (callback: (data: { token: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-clarify-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-clarify-token', subscription);
    };
  },
  onIntelligenceClarify: (callback: (data: { clarification: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-clarify', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-clarify', subscription);
    };
  },
  onIntelligenceManualStarted: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('intelligence-manual-started', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-manual-started', subscription);
    };
  },
  onIntelligenceManualResult: (callback: (data: { answer: string; question: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-manual-result', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-manual-result', subscription);
    };
  },
  onIntelligenceModeChanged: (callback: (data: { mode: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-mode-changed', subscription);
    };
  },
  onIntelligenceError: (callback: (data: { error: string; mode: string; requestId?: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-error', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-error', subscription);
    };
  },
  onSessionReset: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('session-reset', subscription);
    return () => {
      ipcRenderer.removeListener('session-reset', subscription);
    };
  },

  // Streaming Chat
  streamGeminiChat: (
    message: string,
    imageTokens?: string[],
    context?: string,
    options?: { skipSystemPrompt?: boolean; ignoreKnowledgeMode?: boolean },
  ) => ipcRenderer.invoke('gemini-chat-stream', message, imageTokens, context, options),

  onGeminiStreamToken: (callback: (token: string) => void) => {
    const subscription = (_: any, token: string) => callback(token);
    ipcRenderer.on('gemini-stream-token', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-token', subscription);
    };
  },

  onGeminiStreamDone: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('gemini-stream-done', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-done', subscription);
    };
  },

  onGeminiStreamError: (callback: (error: string) => void) => {
    const subscription = (_: any, error: string) => callback(error);
    ipcRenderer.on('gemini-stream-error', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-error', subscription);
    };
  },

  onChatContextStatus: (callback: (payload: {
    degradedReason?: string;
    sourceStatus?: any;
    uploadedMaterialHitCount: number;
    citationCount: number;
  }) => void) => {
    const subscription = (_: any, payload: any) => callback(payload);
    ipcRenderer.on('chat-context-status', subscription);
    return () => {
      ipcRenderer.removeListener('chat-context-status', subscription);
    };
  },

  // Model Management
  getDefaultModel: () => ipcRenderer.invoke('get-default-model'),
  setModel: (modelId: string) => ipcRenderer.invoke('set-model', modelId),
  setDefaultModel: (modelId: string) => ipcRenderer.invoke('set-default-model', modelId),
  toggleModelSelector: (coords: { x: number; y: number }) =>
    ipcRenderer.invoke('toggle-model-selector', coords),
  modelSelectorCloseIfOpen: () => ipcRenderer.invoke('model-selector:close-if-open'),
  forceRestartOllama: () => ipcRenderer.invoke('force-restart-ollama'),

  // Settings Window
  toggleSettingsWindow: (coords?: { x: number; y: number }) =>
    ipcRenderer.invoke('toggle-settings-window', coords),

  getCodexCliConfig: () => ipcRenderer.invoke('get-codex-cli-config'),
  setCodexCliConfig: (config: {
    enabled: boolean;
    path: string;
    model: string;
    timeoutMs: number;
    sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  }) => ipcRenderer.invoke('set-codex-cli-config', config),
  testCodexCli: (config?: {
    enabled?: boolean;
    path?: string;
    model?: string;
    timeoutMs?: number;
    sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  }) => ipcRenderer.invoke('test-codex-cli', config),

  // Demo
  seedDemo: () => ipcRenderer.invoke('seed-demo'),

  // Custom Providers
  saveCustomProvider: (provider: any) => ipcRenderer.invoke('save-custom-provider', provider),
  getCustomProviders: () => ipcRenderer.invoke('get-custom-providers'),
  deleteCustomProvider: (id: string) => ipcRenderer.invoke('delete-custom-provider', id),
  getBusinessSystemKnowledgeSources: () => ipcRenderer.invoke('business-system:list-sources'),
  saveBusinessSystemKnowledgeSource: (input: any) => ipcRenderer.invoke('business-system:save-source', input),
  deleteBusinessSystemKnowledgeSource: (id: string) => ipcRenderer.invoke('business-system:delete-source', id),
  testBusinessSystemKnowledgeSource: (input: any) => ipcRenderer.invoke('business-system:test-source', input),

  // Audio Test
  startAudioTest: (deviceId?: string, operationId?: string) => ipcRenderer.invoke('start-audio-test', deviceId, operationId),
  stopAudioTest: (operationId?: string) => ipcRenderer.invoke('stop-audio-test', operationId),
  onAudioTestState: (callback: (state: AudioTestState) => void) => {
    const subscription = (_event: unknown, state: AudioTestState) => callback(state);
    ipcRenderer.on('audio-test-state', subscription);
    return () => { ipcRenderer.removeListener('audio-test-state', subscription); };
  },
  onAudioTestLevel: (callback: (level: number) => void) => {
    const subscription = (_: any, level: number) => callback(level);
    ipcRenderer.on('audio-test-level', subscription);
    return () => {
      ipcRenderer.removeListener('audio-test-level', subscription);
    };
  },

  // Database
  flushDatabase: () => ipcRenderer.invoke('flush-database'),

  onOverlayMousePassthroughChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('overlay-mouse-passthrough-changed', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-mouse-passthrough-changed', subscription);
    };
  },

  onModelChanged: (callback: (modelId: string) => void) => {
    const subscription = (_: any, modelId: string) => callback(modelId);
    ipcRenderer.on('model-changed', subscription);
    return () => {
      ipcRenderer.removeListener('model-changed', subscription);
    };
  },

  onOllamaPullProgress: (callback: (data: { status: string; percent: number }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('ollama:pull-progress', subscription);
    return () => {
      ipcRenderer.removeListener('ollama:pull-progress', subscription);
    };
  },

  onOllamaPullComplete: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('ollama:pull-complete', subscription);
    return () => {
      ipcRenderer.removeListener('ollama:pull-complete', subscription);
    };
  },

  // Theme API
  getThemeMode: () => ipcRenderer.invoke('theme:get-mode'),
  setThemeMode: (mode: 'system' | 'light' | 'dark') => ipcRenderer.invoke('theme:set-mode', mode),
  onThemeChanged: (
    callback: (data: { mode: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('theme:changed', subscription);
    return () => {
      ipcRenderer.removeListener('theme:changed', subscription);
    };
  },

  // Auto-Update
  onUpdateAvailable: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('update-available', subscription);
    return () => {
      ipcRenderer.removeListener('update-available', subscription);
    };
  },
  onUpdateDownloaded: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('update-downloaded', subscription);
    return () => {
      ipcRenderer.removeListener('update-downloaded', subscription);
    };
  },
  onUpdateChecking: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('update-checking', subscription);
    return () => {
      ipcRenderer.removeListener('update-checking', subscription);
    };
  },
  onUpdateNotAvailable: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('update-not-available', subscription);
    return () => {
      ipcRenderer.removeListener('update-not-available', subscription);
    };
  },
  onUpdateError: (callback: (err: string) => void) => {
    const subscription = (_: any, err: string) => callback(err);
    ipcRenderer.on('update-error', subscription);
    return () => {
      ipcRenderer.removeListener('update-error', subscription);
    };
  },
  onDownloadProgress: (callback: (progressObj: any) => void) => {
    const subscription = (_: any, progressObj: any) => callback(progressObj);
    ipcRenderer.on('download-progress', subscription);
    return () => {
      ipcRenderer.removeListener('download-progress', subscription);
    };
  },
  restartAndInstall: () => ipcRenderer.invoke('quit-and-install-update'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  testReleaseFetch: () => ipcRenderer.invoke('test-release-fetch'),

  // RAG API
  ragQueryMeeting: (request: MeetingSearchRequest) =>
    ipcRenderer.invoke('rag:query-meeting', request),
  ragQueryLive: (query: string) => ipcRenderer.invoke('rag:query-live', { query }),
  ragQueryGlobal: (query: string) => ipcRenderer.invoke('rag:query-global', { query }),
  ragSearchGlobalMeetings: (query: string, limit = 5): Promise<GlobalMeetingSearchResponse> =>
    ipcRenderer.invoke('rag:search-global-meetings', { query, limit }),
  ragCancelQuery: (options: { meetingId?: string; requestId?: string; global?: boolean }) =>
    ipcRenderer.invoke('rag:cancel-query', options),
  ragIsMeetingProcessed: (meetingId: string) =>
    ipcRenderer.invoke('rag:is-meeting-processed', meetingId),
  ragGetQueueStatus: () => ipcRenderer.invoke('rag:get-queue-status'),
  ragRetryEmbeddings: () => ipcRenderer.invoke('rag:retry-embeddings'),
  trackAnswerQualityEvent: (input: {
    answerId: string;
    eventType: 'shown' | 'copied' | 'accepted' | 'ignored' | 'regenerated';
    surface?: string;
    metadata?: Record<string, unknown>;
  }) => ipcRenderer.invoke('track-answer-quality-event', input),
  getAnswerQualityMetrics: (input?: { sinceMs?: number; mode?: string }) =>
    ipcRenderer.invoke('get-answer-quality-metrics', input),
  getRealtimeDiagnosticsSummary: (input?: { sinceMs?: number; mode?: string }) =>
    ipcRenderer.invoke('quality:get-realtime-diagnostics-summary', input),
  openAnswerCitation: (input: { answerId: string; citationId: string }) =>
    ipcRenderer.invoke('open-answer-citation', input),
  getContextHealth: () => ipcRenderer.invoke('get-context-health'),
  knowledgeSelectMaterials: () => ipcRenderer.invoke('knowledge:select-materials'),
  knowledgeCheckQCloudAvailability: () => ipcRenderer.invoke('knowledge:check-qcloud-availability'),
  knowledgeUploadMaterials: (filePaths: string[]) =>
    ipcRenderer.invoke('knowledge:upload-materials', filePaths),
  knowledgeListMaterials: () => ipcRenderer.invoke('knowledge:list-materials'),
  knowledgeDeleteMaterial: (id: string) => ipcRenderer.invoke('knowledge:delete-material', id),
  knowledgeReindexMaterial: (id: string) => ipcRenderer.invoke('knowledge:reindex-material', id),

  onIncompatibleProviderWarning: (
    callback: (data: { count: number; oldProvider: string; newProvider: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('embedding:incompatible-provider-warning', subscription);
    return () => {
      ipcRenderer.removeListener('embedding:incompatible-provider-warning', subscription);
    };
  },
  reindexIncompatibleMeetings: () => ipcRenderer.invoke('rag:reindex-incompatible-meetings'),

  onRAGStreamChunk: (
    callback: (data: RAGStreamChunkPayload) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('rag:stream-chunk', subscription);
    return () => {
      ipcRenderer.removeListener('rag:stream-chunk', subscription);
    };
  },
  onRAGStreamComplete: (callback: (data: RAGStreamCompletePayload) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('rag:stream-complete', subscription);
    return () => {
      ipcRenderer.removeListener('rag:stream-complete', subscription);
    };
  },
  onRAGStreamError: (
    callback: (data: RAGStreamErrorPayload) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('rag:stream-error', subscription);
    return () => {
      ipcRenderer.removeListener('rag:stream-error', subscription);
    };
  },

  // Keybind Management
  getKeybinds: () => ipcRenderer.invoke('keybinds:get-all'),
  setKeybind: (id: string, accelerator: string) =>
    ipcRenderer.invoke('keybinds:set', id, accelerator),
  resetKeybinds: () => ipcRenderer.invoke('keybinds:reset'),
  onKeybindsUpdate: (callback: (keybinds: Array<any>) => void) => {
    const subscription = (_: any, keybinds: any) => callback(keybinds);
    ipcRenderer.on('keybinds:update', subscription);
    return () => {
      ipcRenderer.removeListener('keybinds:update', subscription);
    };
  },
  onKeybindRegistrationFailed: (callback: (data: { id: string; accelerator: string }) => void) => {
    const subscription = (_: any, data: { id: string; accelerator: string }) => callback(data);
    ipcRenderer.on('keybinds:registration-failed', subscription);
    return () => {
      ipcRenderer.removeListener('keybinds:registration-failed', subscription);
    };
  },

  // Global shortcut listener — fired stealthily from main process without focusing the window
  onGlobalShortcut: (callback: (data: { action: string }) => void) => {
    const subscription = (_: any, data: { action: string }) => callback(data);
    ipcRenderer.on('global-shortcut', subscription);
    return () => {
      ipcRenderer.removeListener('global-shortcut', subscription);
    };
  },

  // Profile Engine API
  profileUploadResume: (fileToken: string) => ipcRenderer.invoke('profile:upload-resume', fileToken),
  profileGetStatus: () => ipcRenderer.invoke('profile:get-status'),
  profileSetMode: (enabled: boolean) => ipcRenderer.invoke('profile:set-mode', enabled),
  profileDelete: () => ipcRenderer.invoke('profile:delete'),
  profileGetProfile: () => ipcRenderer.invoke('profile:get-profile'),
  profileSelectFile: () => ipcRenderer.invoke('profile:select-file'),
  profileGetActiveScenario: () => ipcRenderer.invoke('profile:get-active-scenario'),
  profileListDocuments: (params?: { modeId?: string }) =>
    ipcRenderer.invoke('profile:list-documents', params),
  profileUploadDocument: (params: { fileToken: string; docSubtype: string }) =>
    ipcRenderer.invoke('profile:upload-document', params),
  profileUpdateDocumentSubtype: (params: { referenceFileId: string; docSubtype: string }) =>
    ipcRenderer.invoke('profile:update-document-subtype', params),
  profileDeleteDocument: (params: { referenceFileId: string }) =>
    ipcRenderer.invoke('profile:delete-document', params),
  profileGetMasterProfile: () => ipcRenderer.invoke('profile:get-master-profile'),
  profileUpdateMasterProfile: (profile: any) =>
    ipcRenderer.invoke('profile:update-master-profile', profile),

  // JD & Research API
  profileUploadJD: (fileToken: string) => ipcRenderer.invoke('profile:upload-jd', fileToken),
  profileDeleteJD: () => ipcRenderer.invoke('profile:delete-jd'),
  profileResearchCompany: (companyName: string, options?: { forceRefresh?: boolean; requestId?: string }) =>
    ipcRenderer.invoke('profile:research-company', companyName, options),
  profileClearResearchCache: () => ipcRenderer.invoke('profile:clear-research-cache'),
  testTavilyApiKey: (key: string) => ipcRenderer.invoke('profile:test-tavily-key', key),
  profileGenerateNegotiation: (force?: boolean) =>
    ipcRenderer.invoke('profile:generate-negotiation', force),
  profileGetNegotiationState: () => ipcRenderer.invoke('profile:get-negotiation-state'),
  profileResetNegotiation: () => ipcRenderer.invoke('profile:reset-negotiation'),
  profileGetNotes: () => ipcRenderer.invoke('profile:get-notes'),
  profileSaveNotes: (content: string) => ipcRenderer.invoke('profile:save-notes', content),
  profileGetPersona: () => ipcRenderer.invoke('profile:get-persona'),
  profileSavePersona: (content: string) => ipcRenderer.invoke('profile:save-persona', content),

  // Tavily Search API
  setTavilyApiKey: (apiKey: string) => ipcRenderer.invoke('set-tavily-api-key', apiKey),

  // Dynamic Model Discovery
  fetchProviderModels: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'doubao', apiKey: string) =>
    ipcRenderer.invoke('fetch-provider-models', provider, apiKey),
  setProviderPreferredModel: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'doubao', modelId: string) =>
    ipcRenderer.invoke('set-provider-preferred-model', provider, modelId),

  onModesActiveCleared: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('modes-active-cleared', subscription);
    return () => {
      ipcRenderer.removeListener('modes-active-cleared', subscription);
    };
  },

  // Overlay Opacity (Stealth Mode)
  setOverlayOpacity: (opacity: number) => ipcRenderer.invoke('set-overlay-opacity', opacity),
  onOverlayOpacityChanged: (callback: (opacity: number) => void) => {
    const subscription = (_: any, opacity: number) => callback(opacity);
    ipcRenderer.on('overlay-opacity-changed', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-opacity-changed', subscription);
    };
  },

  // Verbose / Debug Logging
  getVerboseLogging: () => ipcRenderer.invoke('get-verbose-logging'),
  setVerboseLogging: (enabled: boolean) => ipcRenderer.invoke('set-verbose-logging', enabled),
  exportQaReport: () => ipcRenderer.invoke('export-qa-report'),
  getMeetingRetention: () => ipcRenderer.invoke('get-meeting-retention'),
  setMeetingRetention: (retention: 'forever' | '7d' | '30d' | 'never') =>
    ipcRenderer.invoke('set-meeting-retention', retention),
  onMeetingRetentionChanged: (
    callback: (retention: 'forever' | '7d' | '30d' | 'never') => void,
  ) => {
    const subscription = (_: any, retention: 'forever' | '7d' | '30d' | 'never') =>
      callback(retention);
    ipcRenderer.on('meeting-retention-changed', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-retention-changed', subscription);
    };
  },
  getProviderDataScopes: () => ipcRenderer.invoke('get-provider-data-scopes'),
  setProviderDataScopes: (scopes, options) => ipcRenderer.invoke('set-provider-data-scopes', scopes, options),
  onProviderDataScopesChanged: (callback: (scopes: any) => void) => {
    const subscription = (_: any, scopes: any) => callback(scopes);
    ipcRenderer.on('provider-data-scopes-changed', subscription);
    return () => {
      ipcRenderer.removeListener('provider-data-scopes-changed', subscription);
    };
  },
  getScreenUnderstandingMode: () => ipcRenderer.invoke('get-screen-understanding-mode'),
  setScreenUnderstandingMode: (mode: 'vision_first' | 'vision_only' | 'private_vision') =>
    ipcRenderer.invoke('set-screen-understanding-mode', mode),
  onScreenUnderstandingModeChanged: (
    callback: (mode: 'vision_first' | 'vision_only' | 'private_vision') => void,
  ) => {
    const subscription = (_: any, mode: 'vision_first' | 'vision_only' | 'private_vision') =>
      callback(mode);
    ipcRenderer.on('screen-understanding-mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('screen-understanding-mode-changed', subscription);
    };
  },
  onSpeakerSeparationModeChanged: (callback: (mode: 'auto' | 'off') => void) => {
    const subscription = (_: any, mode: 'auto' | 'off') => callback(mode);
    ipcRenderer.on('speaker-separation-mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('speaker-separation-mode-changed', subscription);
    };
  },
  getTechnicalInterviewVisionFirst: () =>
    ipcRenderer.invoke('get-technical-interview-vision-first'),
  setTechnicalInterviewVisionFirst: (enabled: boolean) =>
    ipcRenderer.invoke('set-technical-interview-vision-first', enabled),
  onTechnicalInterviewVisionFirstChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('technical-interview-vision-first-changed', subscription);
    return () => {
      ipcRenderer.removeListener('technical-interview-vision-first-changed', subscription);
    };
  },
  getLocalIntentEnhancementEnabled: () =>
    ipcRenderer.invoke('get-local-intent-enhancement-enabled'),
  setLocalIntentEnhancementEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('set-local-intent-enhancement-enabled', enabled),
  onLocalIntentEnhancementEnabledChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('local-intent-enhancement-enabled-changed', subscription);
    return () => {
      ipcRenderer.removeListener('local-intent-enhancement-enabled-changed', subscription);
    };
  },
  // Deprecated aliases — kept so renderer builds compiled against the old API keep working.
  getTechnicalInterviewDirectVision: () =>
    ipcRenderer.invoke('get-technical-interview-direct-vision'),
  setTechnicalInterviewDirectVision: (enabled: boolean) =>
    ipcRenderer.invoke('set-technical-interview-direct-vision', enabled),
  onTechnicalInterviewDirectVisionChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('technical-interview-vision-first-changed', subscription);
    return () => {
      ipcRenderer.removeListener('technical-interview-vision-first-changed', subscription);
    };
  },
  onResearchProgressChanged: (callback: (data: ResearchProgressPayload) => void) => {
    const subscription = (_: any, data: ResearchProgressPayload) => callback(data);
    ipcRenderer.on('research-progress-changed', subscription);
    return () => {
      ipcRenderer.removeListener('research-progress-changed', subscription);
    };
  },
  getLogFilePath: () => ipcRenderer.invoke('get-log-file-path'),
  openLogFile: () => ipcRenderer.invoke('open-log-file'),

  // Arch
  getArch: () => ipcRenderer.invoke('get-arch'),
  getOsVersion: () => ipcRenderer.invoke('get-os-version'),

  // Cropper API
  cropperConfirmed: (bounds: Electron.Rectangle) => ipcRenderer.send('cropper-confirmed', bounds),
  cropperCancelled: () => ipcRenderer.send('cropper-cancelled'),
  onResetCropper: (callback: (data: { hudPosition: { x: number; y: number } }) => void) => {
    const subscription = (
      _: Electron.IpcRendererEvent,
      data: { hudPosition: { x: number; y: number } },
    ) => callback(data);
    ipcRenderer.on('reset-cropper', subscription);
    return () => {
      ipcRenderer.removeListener('reset-cropper', subscription);
    };
  },

  // Platform
  platform: process.platform,

  // Modes API
  modesGetAll: () => ipcRenderer.invoke('modes:get-all'),
  modesGetActive: () => ipcRenderer.invoke('modes:get-active'),
  modesCreate: (params: { name: string; templateType: string }) =>
    ipcRenderer.invoke('modes:create', params),
  modesUpdate: (
    id: string,
    updates: { name?: string; templateType?: string; customContext?: string; intentKeywords?: Array<{ intent: string; keywordsCsv: string }> },
  ) => ipcRenderer.invoke('modes:update', id, updates),
  modesResetIntentKeywords: (id: string) => ipcRenderer.invoke('modes:reset-intent-keywords', id),
  modesDelete: (id: string) => ipcRenderer.invoke('modes:delete', id),
  modesSetActive: (id: string | null) => ipcRenderer.invoke('modes:set-active', id),
  modesGetReferenceFiles: (modeId: string) =>
    ipcRenderer.invoke('modes:get-reference-files', modeId),
  modesUploadReferenceFile: (modeId: string) =>
    ipcRenderer.invoke('modes:upload-reference-file', modeId),
  modesDeleteReferenceFile: (id: string) => ipcRenderer.invoke('modes:delete-reference-file', id),
  modesSetReferenceFilePublish: (modeId: string, fileId: string, enabled: boolean) => ipcRenderer.invoke('modes:set-reference-file-publish', modeId, fileId, enabled),
  modesGetNoteSections: (modeId: string) => ipcRenderer.invoke('modes:get-note-sections', modeId),
  modesAddNoteSection: (modeId: string, title: string, description: string) =>
    ipcRenderer.invoke('modes:add-note-section', modeId, title, description),
  modesUpdateNoteSection: (id: string, updates: { title?: string; description?: string }) =>
    ipcRenderer.invoke('modes:update-note-section', id, updates),
  modesDeleteNoteSection: (id: string) => ipcRenderer.invoke('modes:delete-note-section', id),
  modesRemoveAllNoteSections: (modeId: string) =>
    ipcRenderer.invoke('modes:remove-all-note-sections', modeId),
} as ElectronAPI);

// Renderer-side console forwarding to main-process log file.
// When verbose logging is on, patch console.log/warn/error so that renderer
// output appears in the application log directory alongside main-process logs.
(function patchRendererConsole() {
  let _verbose = false;

  const _origLog = console.log.bind(console);
  const _origWarn = console.warn.bind(console);
  const _origError = console.error.bind(console);

  function serialize(...args: any[]): string {
    return args
      .map((a) => {
        if (a instanceof Error) return a.stack || a.message;
        if (typeof a === 'object') {
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        }
        return String(a);
      })
      .join(' ');
  }

  console.log = (...args: any[]) => {
    _origLog(...args);
    if (_verbose) ipcRenderer.send('forward-log-to-file', 'log', serialize(...args));
  };
  console.warn = (...args: any[]) => {
    _origWarn(...args);
    if (_verbose) ipcRenderer.send('forward-log-to-file', 'warn', serialize(...args));
  };
  console.error = (...args: any[]) => {
    _origError(...args);
    if (_verbose) ipcRenderer.send('forward-log-to-file', 'error', serialize(...args));
  };

  // Sync verbose flag from main process at startup
  ipcRenderer
    .invoke('get-verbose-logging')
    .then((v: boolean) => {
      _verbose = v;
    })
    .catch(() => {});

  // Keep flag in sync when the user toggles verbose in settings
  ipcRenderer.on('verbose-logging-changed', (_event: any, enabled: boolean) => {
    _verbose = enabled;
  });
})();
