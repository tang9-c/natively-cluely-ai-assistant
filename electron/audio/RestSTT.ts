/**
 * RestSTT - REST-based Speech-to-Text for Groq, OpenAI Whisper, ElevenLabs, Azure, and IBM Watson
 *
 * Implements the same EventEmitter interface as GoogleSTT:
 *   Events: 'transcript' ({ text, isFinal, confidence }), 'error' (Error)
 *   Methods: start(), stop(), write(chunk: Buffer)
 *
 * Buffers raw PCM chunks, prepends a WAV header, and uploads via REST every ~3 seconds.
 * Supports two upload modes:
 *   - Multipart FormData (Groq, OpenAI, ElevenLabs)
 *   - Raw binary body (Azure, IBM Watson)
 */

import axios from 'axios';
import FormData from 'form-data';
import { RECOGNITION_LANGUAGES } from '../config/languages';
import {
    QCLOUD_LLM_BASE_URL,
    QCLOUD_STT_QUERY_ENDPOINT,
    QCLOUD_STT_SUBMIT_ENDPOINT,
} from '../llm/QCloudLlmConstants';
import { SenseVoicePreview } from './sensevoice/SenseVoicePreview';
import type { LocalSttWorkerLease } from './LocalSttWorkerPool';
import type { DoubaoStreamingPreview } from './DoubaoStreamingPreview';
import { BaseSTT } from './BaseSTT';
import {
    extractDoubaoAucTranscript,
    extractDoubaoAucTranscriptionJson,
    transcribeDoubaoAucFile,
    transcribeNewApiDoubaoAucMultipartFile,
    type DoubaoAucTranscriptionResult,
} from './doubaoAucClient';
import { SpeakerDiarizationAligner } from './SpeakerDiarizationAligner';
import { buffer16ToFloat32 } from '../services/speaker/speakerAudioUtils';
import { sanitizeSttQualityDiagnostic } from './SttQualityDiagnostics';

export type RestSttProvider = 'groq' | 'openai' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'doubao' | 'doubao-auc' | 'qcloud-stt';
export type SpeakerSeparationMode = 'auto' | 'off';

interface RestSttOptions {
    preview?: DoubaoStreamingPreview;
    acquireLocalPreview?: () => LocalSttWorkerLease | undefined;
    speakerSeparationMode?: SpeakerSeparationMode;
    enableDdc?: boolean;
    speaker?: 'interviewer' | 'user';
}

interface RestSttProviderConfig {
    endpoint: string;
    model: string;
    authHeader: Record<string, string>;
    uploadType: 'multipart' | 'binary' | 'json' | 'auc-multipart';
    extraFormFields?: Record<string, string>;
    buildMultipartFields?: () => Record<string, string>;
    /** Extract transcript text from the API response */
    extractTranscript: (data: any) => string;
    /** For async providers: submit endpoint (if different from query endpoint) */
    submitEndpoint?: string;
    /** For async providers: query endpoint */
    queryEndpoint?: string;
    /** For async providers: build the request body from audio buffer */
    buildRequestBody?: (audioBase64: string, mimeType: string) => any;
    supportsDiarization?: boolean;
    diarizationMode?: 'none' | 'provider-utterances';
}

type ProviderConfigFactory = (apiKey: string, region?: string, languageKey?: string, options?: RestSttOptions) => RestSttProviderConfig;

const DEFAULT_QCLOUD_AUC_BOOSTING_TABLE_NAME = 'doubaoboostingind';
const DEFAULT_QCLOUD_AUC_CORRECT_TABLE_NAME = 'doubaoreplacements';

function resolveQCloudAucTableName(envName: string, defaultValue: string): string {
    const configuredValue = process.env[envName];
    return typeof configuredValue === 'string' ? configuredValue.trim() : defaultValue;
}

const PROVIDER_CONFIGS: Record<RestSttProvider, ProviderConfigFactory> = {
    groq: (apiKey, region, languageKey) => {
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.iso639 : undefined;
        return {
            endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
            model: 'whisper-large-v3-turbo',
            authHeader: { Authorization: `Bearer ${apiKey}` },
            uploadType: 'multipart',
            extraFormFields: {
                temperature: '0',
                response_format: 'json',
                ...(lang ? { language: lang } : {})
            },
            extractTranscript: (data: any) => {
                if (typeof data === 'string') return data;
                return data?.text ?? '';
            },
        };
    },
    openai: (apiKey, region, languageKey) => {
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.iso639 : undefined;
        return {
            endpoint: 'https://api.openai.com/v1/audio/transcriptions',
            model: 'whisper-1',
            authHeader: { Authorization: `Bearer ${apiKey}` },
            uploadType: 'multipart',
            extraFormFields: {
                ...(lang ? { language: lang } : {})
            },
            extractTranscript: (data: any) => {
                if (typeof data === 'string') return data;
                return data?.text ?? '';
            },
        };
    },
    elevenlabs: (apiKey, region, languageKey) => {
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.iso639 : undefined;
        return {
            endpoint: 'https://api.elevenlabs.io/v1/speech-to-text',
            model: 'scribe_v2',
            authHeader: { 'xi-api-key': apiKey },
            uploadType: 'multipart',
            extraFormFields: {
                ...(lang ? { language_code: lang } : {})
            },
            extractTranscript: (data: any) => {
                if (typeof data === 'string') return data;
                return data?.text ?? '';
            },
        };
    },
    azure: (apiKey, region = 'eastus', languageKey) => {
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.bcp47 : undefined;
        const finalLang = lang || 'en-US';
        return {
            endpoint: `https://${region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${finalLang}`,
            model: '',
            authHeader: { 'Ocp-Apim-Subscription-Key': apiKey },
            uploadType: 'binary',
            extractTranscript: (data: any) => {
                return data?.DisplayText ?? '';
            },
        };
    },
    ibmwatson: (apiKey, region = 'us-south', languageKey) => {
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.bcp47 : undefined;
        const finalLang = lang || 'en-US';
        return {
            endpoint: `https://api.${region}.speech-to-text.watson.cloud.ibm.com/v1/recognize?language=${finalLang}`,
            model: '',
            authHeader: { Authorization: `Basic ${Buffer.from(`apikey:${apiKey}`).toString('base64')}` },
            uploadType: 'binary',
            extractTranscript: (data: any) => {
                try {
                    return data?.results?.[0]?.alternatives?.[0]?.transcript ?? '';
                } catch {
                    return '';
                }
            },
        };
    },
    doubao: (apiKey, region, languageKey) => {
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.iso639 : undefined;
        return {
            endpoint: 'https://ark.cn-beijing.volces.com/api/v3/audio/transcriptions',
            model: 'volc.seedasr.sauc.duration',
            authHeader: { Authorization: `Bearer ${apiKey}` },
            uploadType: 'multipart',
            extraFormFields: {
                ...(lang ? { language: lang } : {})
            },
            extractTranscript: (data: any) => {
                if (typeof data === 'string') return data;
                return data?.text ?? '';
            },
        };
    },
    'doubao-auc': (apiKey, region, languageKey, options) => {
        // New console API uses single X-Api-Key header (no more AppId|AccessKey)
        const authHeader: Record<string, string> = {
            'X-Api-Key': apiKey.trim(),
            'X-Api-Resource-Id': 'volc.seedasr.auc',
        };
        const lang = (languageKey && languageKey !== 'auto') ? RECOGNITION_LANGUAGES[languageKey]?.bcp47 : undefined;
        const speakerSeparationMode = options?.speakerSeparationMode ?? 'auto';
        const languageSupportsSpeakerSeparation = !lang || lang === 'zh-CN';
        const enableSpeakerSeparation = speakerSeparationMode === 'auto' && languageSupportsSpeakerSeparation;

        return {
            endpoint: 'https://openspeech-direct.zijieapi.com/api/v3/auc/bigmodel',
            model: 'volc.seedasr.auc',
            authHeader,
            uploadType: 'json',
            submitEndpoint: 'https://openspeech-direct.zijieapi.com/api/v3/auc/bigmodel/submit',
            queryEndpoint: 'https://openspeech-direct.zijieapi.com/api/v3/auc/bigmodel/query',
            supportsDiarization: true,
            diarizationMode: 'provider-utterances',
            buildRequestBody: (audioBase64: string, mimeType: string) => {
                const format = mimeType.includes('wav') ? 'wav' : mimeType.includes('mp3') ? 'mp3' : 'wav';
                return {
                    user: { uid: 'cluely-user' },
                    audio: {
                        data: audioBase64,
                        format: format,
                        codec: 'raw',
                        rate: 16000,
                        bits: 16,
                        channel: 1,
                        ...(lang ? { language: lang } : {}),
                    },
                    request: {
                        model_name: 'bigmodel',
                        enable_itn: true,
                        enable_punc: true,
                        enable_ddc: false,
                        enable_emotion_detection: true,
                        enable_speaker_info: enableSpeakerSeparation,
                        ...(enableSpeakerSeparation ? { ssd_version: '200' } : {}),
                        enable_channel_split: false,
                        show_utterances: true,
                        vad_segment: true,
                    },
                };
            },
            extractTranscript: extractDoubaoAucTranscript,
        };
    },
    'qcloud-stt': (apiKey, _region, languageKey, options) => {
        const requestedLanguage = languageKey || 'auto';
        const requestedBcp47 = requestedLanguage !== 'auto'
            ? RECOGNITION_LANGUAGES[requestedLanguage]?.bcp47
            : undefined;
        const speakerSeparationMode = options?.speakerSeparationMode ?? 'auto';
        const languageSupportsSpeakerSeparation =
            requestedLanguage === 'auto'
            || requestedLanguage === 'chinese'
            || requestedBcp47 === 'zh-CN';
        const enableSpeakerSeparation =
            speakerSeparationMode === 'auto' && languageSupportsSpeakerSeparation;
        const enableDdc = options?.enableDdc ?? true;
        const boostingTableName = resolveQCloudAucTableName(
            'QCLOUD_AUC_BOOSTING_TABLE_NAME',
            DEFAULT_QCLOUD_AUC_BOOSTING_TABLE_NAME,
        );
        const correctTableName = resolveQCloudAucTableName(
            'QCLOUD_AUC_CORRECT_TABLE_NAME',
            DEFAULT_QCLOUD_AUC_CORRECT_TABLE_NAME,
        );

        return {
            endpoint: `${QCLOUD_LLM_BASE_URL}/v1/doubao/audio/auc`,
            submitEndpoint: QCLOUD_STT_SUBMIT_ENDPOINT,
            queryEndpoint: QCLOUD_STT_QUERY_ENDPOINT,
            model: 'bigmodel',
            authHeader: {
                Authorization: `Bearer ${apiKey.trim()}`,
            },
            uploadType: 'auc-multipart',
            supportsDiarization: true,
            diarizationMode: 'provider-utterances',
            buildMultipartFields: () => ({
                model: 'bigmodel',
                enable_speaker_info: enableSpeakerSeparation ? 'true' : 'false',
                enable_emotion_detection: 'true',
                show_utterances: 'true',
                enable_itn: 'true',
                enable_ddc: String(enableDdc),
                ...(boostingTableName ? { boosting_table_name: boostingTableName } : {}),
                ...(correctTableName ? { correct_table_name: correctTableName } : {}),
            }),
            extractTranscript: extractDoubaoAucTranscript,
        };
    },
};

// Minimum buffer size before sending (avoid sending tiny fragments)
// 16kHz * 2 bytes/sample * 1 channel * 0.125 seconds = 4000 bytes
// Lowered from 16000 to allow short command utterances ("Yes", "Stop") to flush instantly.
const MIN_BUFFER_BYTES = 4000;

// Safety-net upload interval (ms). Primary flush is triggered by speech_ended events.
// This fires as a backstop if someone talks continuously for >10s without any pause,
// preventing unbounded buffer growth and Whisper API timeouts.
const SAFETY_NET_INTERVAL_MS = 10000;

// Silence threshold - if RMS is below this, skip the upload
const SILENCE_RMS_THRESHOLD = 50;
const AUC_MIC_SILENCE_RMS_THRESHOLD = 15;

export class RestSTT extends BaseSTT {
    private provider: RestSttProvider;
    private apiKey: string;
    private region?: string;
    private config: RestSttProviderConfig;
    private options: RestSttOptions;
    private diarizationAligner: SpeakerDiarizationAligner;

    private chunks: Buffer[] = [];
    private bufferedVerificationGeneration?: string;
    private totalBufferedBytes = 0;
    private safetyNetTimer: NodeJS.Timeout | null = null;
    private isUploading = false;
    private flushPending = false;  // Bug #2 fix: queue flush when upload in progress
    private currentUploadPromise: Promise<void> | null = null;
    private segmentSequence = 0;
    private generation = 0;
    private localPreviewWorker?: LocalSttWorkerLease;
    private localPreview?: SenseVoicePreview;
    private previewOffset = 0;
    private previewBytes = 0;
    private previewText = '';
    private previousTranscriptTail = '';

    // Audio config (must match SystemAudioCapture output)
    private bitsPerSample = 16;

    constructor(provider: RestSttProvider, apiKey: string, modelOverride?: string, region?: string, options: RestSttOptions = {}) {
        super();
        this.provider = provider;
        this.apiKey = apiKey;
        this.region = region;
        this.options = { speaker: 'interviewer', ...options };
        this.config = PROVIDER_CONFIGS[provider](apiKey, region, undefined, this.options);
        this.diarizationAligner = new SpeakerDiarizationAligner(this.options.speaker || 'interviewer');
        if (modelOverride) {
            this.config.model = modelOverride;
        }
        console.log(`[RestSTT] Initialized for provider: ${provider}, model: ${this.config.model || '(default)'}`);
    }

    /**
     * Update API key (e.g., when user saves a new key)
     */
    setApiKey(apiKey: string): void {
        if (this.apiKey !== apiKey) this.options.preview?.finish();
        this.apiKey = apiKey;
        this.config = PROVIDER_CONFIGS[this.provider](apiKey, this.region, this._languageKey, this.options);
        console.log(`[RestSTT] API key updated for ${this.provider}`);
    }

    /**
     * Update sample rate to match the audio source
     */
    setSampleRate(rate: number): void {
        if (this._sampleRate === rate) return;
        console.log(`[RestSTT] Updating sample rate to ${rate}Hz`);
        this._sampleRate = rate;
    }

    /**
     * Update channel count
     */
    setAudioChannelCount(count: number): void {
        if (this._numChannels === count) return;
        console.log(`[RestSTT] Updating channel count to ${count}`);
        this._numChannels = count;
    }

    /**
     * Update recognition language
     */
    setRecognitionLanguage(key: string): void {
        this._languageKey = key;
        console.log(`[RestSTT] Updating recognition language to: ${key}`);
        this.config = PROVIDER_CONFIGS[this.provider](this.apiKey, this.region, key, this.options);
    }

    /**
     * No-op for RestSTT (no Google credentials needed)
     */
    setCredentials(_keyFilePath: string): void {
        console.log(`[RestSTT] setCredentials called (no-op for REST provider)`);
    }

    /**
     * Start the upload timer
     */
    public start(): void {
        if (this._isActive) return;

        console.log(`[RestSTT] Starting (${this.provider})...`);
        this._isActive = true;
        this.generation++;
        this.resetPreview();
        if (this.options.acquireLocalPreview) {
            try {
                this.localPreviewWorker = this.options.acquireLocalPreview();
                if (this.localPreviewWorker) this.localPreview = new SenseVoicePreview(this.localPreviewWorker);
            } catch {
                console.warn('[RestSTT] Local preview unavailable, continuing with QCLOUD finals');
            }
        }
        this.flushPending = false;
        this.chunks = [];
        this.totalBufferedBytes = 0;

        // Safety-net timer: flush even during continuous speech to prevent
        // unbounded buffer growth and Whisper API file-size/timeout errors.
        // Primary flush is driven by Rust speech_ended events.
        this.safetyNetTimer = setInterval(() => {
            void this.flushAndUpload('safety-net');
        }, SAFETY_NET_INTERVAL_MS);
    }

    /**
     * Stop the upload timer and flush remaining buffer
     */
    stop(): void {
        if (!this._isActive) return;

        console.log(`[RestSTT] Stopping (${this.provider})...`);
        this._isActive = false;
        this.options.preview?.finish();
        this.localPreview?.reset();
        this.localPreview = undefined;
        void this.localPreviewWorker?.release();
        this.localPreviewWorker = undefined;

        if (this.safetyNetTimer) {
            clearInterval(this.safetyNetTimer);
            this.safetyNetTimer = null;
        }

        // Flush remaining audio
        void this.flushAndUpload('stop');
    }

    /**
     * Write raw PCM audio data to the internal buffer
     */
    write(audioData: Buffer): void {
        if (!this._isActive) return;
        if (this.chunks.length === 0) {
            this.bufferedVerificationGeneration = this.speakerVerificationAnnotator?.getGenerationToken?.();
        }
        this.chunks.push(audioData);
        this.totalBufferedBytes += audioData.length;

        if (this.localPreview) {
            const duration = this.calculatePcmDurationMs(this.totalBufferedBytes, this._sampleRate, this._numChannels);
            if (duration <= SAFETY_NET_INTERVAL_MS) {
                this.localPreview.update(duration, () => {
                    const raw = Buffer.concat(this.chunks);
                    if (this.isSilent(raw)) return undefined;
                    return buffer16ToFloat32(this.resampleTo16kHz(raw));
                }, this._languageKey, text => this.updatePreview(text));
            }
            return;
        }
        const preview = this.options.preview;
        if (!preview) return;
        this.previewBytes += audioData.length;
        if (this.totalBufferedBytes < MIN_BUFFER_BYTES ||
            this.calculatePcmDurationMs(this.previewBytes, this._sampleRate, this._numChannels) < 200) return;

        const raw = Buffer.concat(this.chunks.slice(this.previewOffset));
        this.previewOffset = this.chunks.length;
        this.previewBytes = 0;
        // Keep pauses once speech starts so SAUC sees natural word boundaries.
        if (!preview.active && this.isSilent(raw)) return;
        const pcm = this._sampleRate === 16000 && this._numChannels === 1 ? raw : this.resampleTo16kHz(raw);
        preview.write(this.apiKey.trim(), pcm, text => this.updatePreview(text));
    }

    private updatePreview(text: string): void {
        if (!this._isActive || text === this.previewText) return;
        this.previewText = text;
        this.emitPreview(text);
    }

    private emitPreview(text: string): void {
        this.emit('transcript', { text, isFinal: false, confidence: 0 });
    }

    private resetPreview(): void {
        this.localPreview?.reset();
        this.options.preview?.finish();
        this.previewOffset = 0;
        this.previewBytes = 0;
        this.previewText = '';
    }

    /**
     * Called when the native SilenceSuppressor detects speech has ended.
     * The internal Rust engine already applies a 150-200ms VAD hangover to avoid
     * word-breaks, so we flush immediately without adding redundant TS debouncing.
     */
    notifySpeechEnded(): void {
        if (!this._isActive) return;

        console.log(`[RestSTT] Speech ended detected by native VAD — flushing buffer immediately`);
        void this.flushAndUpload('speech-ended');
    }

    finalize(): void {
        if (!this._isActive) return;
        console.log(`[RestSTT] Finalize — flushing buffer immediately`);
        void this.flushAndUpload('finalize');
    }

    async drainFinals(timeoutMs: number = 5000): Promise<void> {
        this.finalize();

        const startedAt = Date.now();
        while (this.isUploading || this.flushPending || this.currentUploadPromise) {
            const remainingMs = timeoutMs - (Date.now() - startedAt);
            if (remainingMs <= 0) {
                console.warn(`[RestSTT] drainFinals timed out after ${timeoutMs}ms; continuing with pending upload`);
                return;
            }

            const inFlight = this.currentUploadPromise;
            if (inFlight) {
                await Promise.race([
                    inFlight.catch((): void => undefined),
                    new Promise<void>(resolve => setTimeout(resolve, Math.min(remainingMs, 50))),
                ]);
            } else {
                await new Promise<void>(resolve => setTimeout(resolve, Math.min(remainingMs, 50)));
            }
        }
    }

    /**
     * Concatenate buffered chunks, add WAV header, and upload to REST API
     */
    private async flushAndUpload(trigger: string = 'manual'): Promise<void> {
        // Skip if no data
        if (this.chunks.length === 0 || this.totalBufferedBytes < MIN_BUFFER_BYTES) {
            if (trigger !== 'safety-net') {
                const reason = this.chunks.length === 0 ? 'empty-buffer' : 'below-min-buffer';
                console.log(
                    `[RestSTT] Flush skipped (${reason})`,
                    {
                        provider: this.provider,
                        trigger,
                        chunks: this.chunks.length,
                        bufferedBytes: this.totalBufferedBytes,
                        minBytes: MIN_BUFFER_BYTES,
                    },
                );
            }
            return;
        }

        // Bug #2 fix: if currently uploading, queue a flush for when it completes
        if (this.isUploading) {
            this.flushPending = true;
            return this.currentUploadPromise ?? Promise.resolve();
        }

        // Reset safety-net timer to prevent double-flush
        if (this.safetyNetTimer) {
            clearInterval(this.safetyNetTimer);
            this.safetyNetTimer = setInterval(() => {
                void this.flushAndUpload('safety-net');
            }, SAFETY_NET_INTERVAL_MS);
        }

        const generation = this.generation;
        const hadPreview = !!this.previewText;
        this.resetPreview();
        // Grab current buffer and reset
        const currentChunks = this.chunks;
        const verificationGeneration = this.bufferedVerificationGeneration;
        this.chunks = [];
        const currentBytes = this.totalBufferedBytes;
        this.totalBufferedBytes = 0;
        const segmentSequence = ++this.segmentSequence;
        const inputDurationMs = this.calculatePcmDurationMs(currentBytes, this._sampleRate, this._numChannels);
        const inputChunkSizes = currentChunks.map(chunk => chunk.length).sort((a, b) => a - b);
        const inputChunkBytesMin = inputChunkSizes[0] ?? 0;
        const inputChunkBytesMax = inputChunkSizes[inputChunkSizes.length - 1] ?? 0;
        const inputChunkBytesMedian = inputChunkSizes.length === 0
            ? 0
            : inputChunkSizes[Math.floor(inputChunkSizes.length / 2)];

        // Concatenate all chunks
        const rawPcm = Buffer.concat(currentChunks);

        // Check for silence (skip upload if audio is too quiet)
        const level = this.measurePcm16Level(rawPcm);
        const silenceThreshold = this.getSilenceRmsThreshold();
        if (level.rms < silenceThreshold) {
            if (hadPreview) this.emitPreview('');
            console.log(`[RestSTT] Skipping silent buffer`, {
                provider: this.provider,
                speaker: this.options.speaker,
                trigger,
                bytes: rawPcm.length,
                rms: level.rms,
                peak: level.peak,
                threshold: silenceThreshold,
                sampleRate: this._sampleRate,
                channels: this._numChannels,
            });
            return;
        }

        // Resample to 16kHz mono before upload. At 48kHz stereo this produces a
        // 6x smaller WAV file, reducing upload latency and keeping file sizes well
        // under the Groq/OpenAI 25MB limit even for 10-second safety-net flushes.
        const TARGET_RATE = 16_000;
        const pcm16k = this._sampleRate === TARGET_RATE && this._numChannels === 1
            ? rawPcm
            : this.resampleTo16kHz(rawPcm);

        // Add WAV header — stamp with actual rate/channel after resampling (always 16kHz mono)
        const wavBuffer = this.addWavHeader(pcm16k, TARGET_RATE);

        this.isUploading = true;
        let emittedFinal = false;
        const uploadStartedAt = Date.now();
        const uploadPromise = (async () => {
            const transcript = await this.uploadAudio(wavBuffer);
            if (generation !== this.generation) return;
            const uploadCompletedAt = Date.now();
            const outputText = this.extractOutputTextForDiagnostics(transcript);
            this.emitQualityDiagnostic({
                provider: this.provider,
                speaker: this.options.speaker || 'interviewer',
                segmentSequence,
                trigger,
                inputDurationMs,
                bufferedBytes: currentBytes,
                inputChunkCount: currentChunks.length,
                inputChunkBytesMin,
                inputChunkBytesMedian,
                inputChunkBytesMax,
                uploadLatencyMs: uploadCompletedAt - uploadStartedAt,
                speechEndToFinalMs: uploadCompletedAt - uploadStartedAt,
                outputChars: outputText.trim().length,
                duplicateBoundaryDetected: this.detectDuplicateBoundary(outputText),
                status: 'completed',
            });
            emittedFinal = await this.emitUploadResult(transcript, pcm16k, generation, verificationGeneration);
        })()
            .catch(err => {
                if (generation !== this.generation) return;
                this.emitQualityDiagnostic({
                    provider: this.provider,
                    speaker: this.options.speaker || 'interviewer',
                    segmentSequence,
                    trigger,
                    inputDurationMs,
                    bufferedBytes: currentBytes,
                    inputChunkCount: currentChunks.length,
                    inputChunkBytesMin,
                    inputChunkBytesMedian,
                    inputChunkBytesMax,
                    uploadLatencyMs: Date.now() - uploadStartedAt,
                    outputChars: 0,
                    duplicateBoundaryDetected: false,
                    status: 'failed',
                });
                console.error(`[RestSTT] Upload error:`, {
                    name: err?.name,
                    status: err?.response?.status,
                    code: err?.code,
                });
                this.emit('error', err instanceof Error ? err : new Error(String(err)));
            })
            .finally(() => {
                this.isUploading = false;
                if (this.currentUploadPromise === uploadPromise) {
                    this.currentUploadPromise = null;
                }

                // A final replaces the same channel's partial in the renderer.
                // Restore a newer preview, or clear a failed/empty segment.
                if (generation === this.generation && this._isActive) {
                    if (emittedFinal && this.previewText) this.emitPreview(this.previewText);
                    if (!emittedFinal && hadPreview && !this.previewText) this.emitPreview('');
                }

                // Bug #2 fix: if a flush was requested while we were uploading, process it now
                if (this.flushPending) {
                    this.flushPending = false;
                    void this.flushAndUpload('queued');
                }
            });

        this.currentUploadPromise = uploadPromise;
        return uploadPromise;
    }

    private calculatePcmDurationMs(bytes: number, sampleRate: number, channelCount: number): number {
        const bytesPerSecond = sampleRate * channelCount * (this.bitsPerSample / 8);
        return bytesPerSecond > 0 ? Math.round((bytes / bytesPerSecond) * 1000) : 0;
    }

    private extractOutputTextForDiagnostics(transcript: string | DoubaoAucTranscriptionResult): string {
        if (typeof transcript === 'string') return transcript;
        return extractDoubaoAucTranscript(transcript);
    }

    private normalizeForBoundaryDiagnostics(text: string): string {
        return String(text ?? '')
            .normalize('NFKC')
            .replace(/[^\p{L}\p{N}\s]+/gu, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    private detectDuplicateBoundary(text: string): boolean {
        const current = this.normalizeForBoundaryDiagnostics(text);
        const previous = this.previousTranscriptTail;
        this.previousTranscriptTail = current.slice(-120);
        if (!previous || !current) return false;
        const compactPrevious = previous.replace(/\s+/g, '');
        const compactCurrent = current.replace(/\s+/g, '');
        const maxCompact = Math.min(compactPrevious.length, compactCurrent.length, 80);
        for (let size = maxCompact; size >= 12; size -= 1) {
            if (compactPrevious.slice(-size) === compactCurrent.slice(0, size)) return true;
        }
        const previousWords = previous.split(/\s+/).filter(Boolean);
        const currentWords = current.split(/\s+/).filter(Boolean);
        const maxWords = Math.min(previousWords.length, currentWords.length, 20);
        for (let size = maxWords; size >= 6; size -= 1) {
            if (previousWords.slice(-size).join(' ') === currentWords.slice(0, size).join(' ')) return true;
        }
        return false;
    }

    private emitQualityDiagnostic(value: Record<string, unknown>): void {
        const diagnostic = sanitizeSttQualityDiagnostic({
            code: 'rest_stt_upload_diagnostics',
            ...value,
            inputSampleRate: this._sampleRate,
            inputChannelCount: this._numChannels,
            policyProfile: 'current',
        });
        if (diagnostic) this.emit('quality-diagnostic', diagnostic);
    }

    /**
     * Upload WAV audio to the REST endpoint
     */
    private async emitUploadResult(
        transcript: string | DoubaoAucTranscriptionResult,
        pcm16k: Buffer,
        generation = this.generation,
        verificationGeneration = this.speakerVerificationAnnotator?.getGenerationToken?.(),
    ): Promise<boolean> {
        const verificationCurrent = () => verificationGeneration === this.speakerVerificationAnnotator?.getGenerationToken?.();
        if (typeof transcript === 'string') {
            if (transcript && transcript.trim().length > 0) {
                console.log(`[RestSTT] Transcript received`, { length: transcript.trim().length });
                const speakerVerification = await this.speakerVerificationAnnotator?.annotate(buffer16ToFloat32(pcm16k), verificationGeneration);
                if (generation !== this.generation) return false;
                this.emit('transcript', {
                    text: transcript.trim(),
                    isFinal: true,
                    confidence: 1.0,
                    ...(speakerVerification && verificationCurrent() ? { speakerVerification } : {}),
                });
                return true;
            }
            return false;
        }

        if (!transcript || !Array.isArray(transcript.utterances)) return false;
        const aligned = this.diarizationAligner.align({
            utterances: transcript.utterances,
            emitAfterMs: 0,
        });

        const annotatedUtterances = await Promise.all(aligned
            .filter(utterance => utterance.text.trim())
            .map(async (utterance) => {
                const utteranceSamples = this.slicePcm16kByTime(pcm16k, utterance.startMs, utterance.endMs);
                const speakerVerification = await this.speakerVerificationAnnotator?.annotate(utteranceSamples, verificationGeneration);
                return { utterance, speakerVerification };
            }));

        if (generation !== this.generation) return false;
        for (const { utterance, speakerVerification } of annotatedUtterances) {
            const diarizationMetadata = utterance.providerSpeakerId && utterance.speakerId && utterance.speakerLabel
                ? {
                    speakerId: utterance.speakerId,
                    speakerLabel: utterance.speakerLabel,
                    providerSpeakerId: utterance.providerSpeakerId,
                    diarizationProvider: (this.provider === 'qcloud-stt' ? 'qcloud' : 'doubao-auc') as 'qcloud' | 'doubao-auc',
                }
                : {};
            const emotionMetadata = utterance.emotion && utterance.emotion !== 'neutral'
                ? {
                    emotion: utterance.emotion,
                    emotionSource: (this.provider === 'doubao-auc' ? 'doubao-auc' : 'qcloud') as 'doubao-auc' | 'qcloud',
                    ...(utterance.emotionDegree ? { emotionDegree: utterance.emotionDegree } : {}),
                    ...(utterance.emotionScore != null ? { emotionScore: utterance.emotionScore } : {}),
                    ...(utterance.emotionDegreeScore != null ? { emotionDegreeScore: utterance.emotionDegreeScore } : {}),
                }
                : {};
            this.emit('transcript', {
                text: utterance.text.trim(),
                isFinal: true,
                confidence: 1.0,
                ...diarizationMetadata,
                startTimestampMs: utterance.startMs,
                endTimestampMs: utterance.endMs,
                ...(speakerVerification && verificationCurrent() ? { speakerVerification } : {}),
                ...emotionMetadata,
            });
        }
        return annotatedUtterances.length > 0;
    }

    private slicePcm16kByTime(pcm16k: Buffer, startMs?: number, endMs?: number): Float32Array {
        if (startMs == null || endMs == null || endMs <= startMs) {
            return buffer16ToFloat32(pcm16k);
        }
        const startByte = Math.max(0, Math.floor((startMs / 1000) * 16000) * 2);
        const endByte = Math.min(pcm16k.length, Math.ceil((endMs / 1000) * 16000) * 2);
        return buffer16ToFloat32(pcm16k.subarray(startByte, endByte));
    }

    private async uploadAudio(wavBuffer: Buffer): Promise<string | DoubaoAucTranscriptionResult> {
        if (this.config.uploadType === 'binary') {
            return this.uploadBinary(wavBuffer);
        }
        if (this.config.uploadType === 'json') {
            return this.uploadJson(wavBuffer);
        }
        if (this.config.uploadType === 'auc-multipart') {
            return this.uploadAucMultipart(wavBuffer);
        }
        return this.uploadMultipart(wavBuffer);
    }

    /**
     * Upload via multipart FormData (Groq, OpenAI, ElevenLabs)
     */
    private async uploadMultipart(wavBuffer: Buffer): Promise<string> {
        const form = new FormData();

        form.append('file', wavBuffer, {
            filename: 'audio.wav',
            contentType: 'audio/wav',
        });

        // ElevenLabs uses 'model_id' instead of 'model'
        if (this.provider === 'elevenlabs') {
            form.append('model_id', this.config.model);
        } else {
            form.append('model', this.config.model);
        }

        if (this.config.extraFormFields) {
            for (const [key, value] of Object.entries(this.config.extraFormFields)) {
                form.append(key, value);
            }
        }

        const response = await axios.post(this.config.endpoint, form, {
            headers: {
                ...this.config.authHeader,
                ...form.getHeaders(),
            },
            timeout: 30000,
        });

        return this.config.extractTranscript(response.data);
    }

    /**
     * Upload via raw binary body (Azure, IBM Watson)
     */
    private async uploadBinary(wavBuffer: Buffer): Promise<string> {
        const response = await axios.post(this.config.endpoint, wavBuffer, {
            headers: {
                ...this.config.authHeader,
                'Content-Type': 'audio/wav',
            },
            timeout: 30000,
        });

        return this.config.extractTranscript(response.data);
    }

    /**
     * Upload via new-api Doubao AUC multipart submit + task_id JSON query (QCLOUD API).
     */
    private async uploadAucMultipart(wavBuffer: Buffer): Promise<string | DoubaoAucTranscriptionResult> {
        const jsonText = await transcribeNewApiDoubaoAucMultipartFile({
            submitEndpoint: this.config.submitEndpoint || this.config.endpoint,
            queryEndpoint: this.config.queryEndpoint || this.config.endpoint,
            authHeader: this.config.authHeader,
            audioBuffer: wavBuffer,
            filename: 'audio.wav',
            contentType: 'audio/wav',
            formFields: this.config.buildMultipartFields?.() || {},
            extractTranscript: extractDoubaoAucTranscriptionJson,
            post: (url, body, options) => axios.post(url, body, options),
            logger: console,
        });
        try {
            return JSON.parse(jsonText) as DoubaoAucTranscriptionResult;
        } catch {
            return jsonText;
        }
    }

    /**
     * Upload via JSON body with Base64 audio (Doubao AUC)
     * Two-step async process: submit -> query for results
     */
    private async uploadJson(wavBuffer: Buffer): Promise<string | DoubaoAucTranscriptionResult> {
        const submitEndpoint = this.config.submitEndpoint || this.config.endpoint;
        const queryEndpoint = this.config.queryEndpoint || this.config.endpoint;

        // Convert WAV buffer to Base64
        const audioBase64 = wavBuffer.toString('base64');
        const mimeType = 'audio/wav';

        // Build request body
        const requestBody = this.config.buildRequestBody
            ? this.config.buildRequestBody(audioBase64, mimeType)
            : { audio: audioBase64 };

        if (this.config.supportsDiarization && requestBody?.request?.enable_speaker_info) {
            const jsonText = await transcribeDoubaoAucFile({
                submitEndpoint,
                queryEndpoint,
                authHeader: this.config.authHeader,
                requestBody,
                extractTranscript: extractDoubaoAucTranscriptionJson,
                post: (url, body, options) => axios.post(url, body, options),
                logger: console,
            });
            try {
                return JSON.parse(jsonText) as DoubaoAucTranscriptionResult;
            } catch {
                return jsonText;
            }
        }

        return transcribeDoubaoAucFile({
            submitEndpoint,
            queryEndpoint,
            authHeader: this.config.authHeader,
            requestBody,
            extractTranscript: this.config.extractTranscript,
            post: (url, body, options) => axios.post(url, body, options),
            logger: console,
        });
    }

    /**
     * Resample Int16LE PCM from inputRate/numChannels → 16kHz mono.
     * Uses integer decimation (same approach as Rust DSP and OpenAIStreamingSTT).
     * Returns a new Buffer containing the resampled 16-bit mono PCM.
     */
    private resampleTo16kHz(raw: Buffer): Buffer {
        const TARGET_RATE = 16_000;

        // Build Int16Array from the raw buffer using safe byte-by-byte reads
        // to avoid alignment issues with unaligned ArrayBuffer slices.
        const numSamples = Math.floor(raw.length / 2);
        const inputS16 = new Int16Array(numSamples);
        for (let i = 0; i < numSamples; i++) {
            inputS16[i] = raw.readInt16LE(i * 2);
        }

        // Already at target rate and mono — return as-is
        if (this._sampleRate === TARGET_RATE && this._numChannels === 1) {
            return Buffer.from(inputS16.buffer);
        }

        // Mix down multi-channel to mono
        let monoS16: Int16Array;
        if (this._numChannels > 1) {
            const monoLen = Math.floor(inputS16.length / this._numChannels);
            monoS16 = new Int16Array(monoLen);
            for (let i = 0; i < monoLen; i++) {
                let sum = 0;
                for (let c = 0; c < this._numChannels; c++) {
                    sum += inputS16[i * this._numChannels + c];
                }
                monoS16[i] = Math.round(sum / this._numChannels);
            }
        } else {
            monoS16 = inputS16;
        }

        // Decimate to target rate
        if (this._sampleRate === TARGET_RATE) {
            return Buffer.from(monoS16.buffer);
        }

        const factor = this._sampleRate / TARGET_RATE;
        const outLen = Math.floor(monoS16.length / factor);
        const outS16 = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
            outS16[i] = monoS16[Math.floor(i * factor)];
        }
        return Buffer.from(outS16.buffer);
    }

    /**
     * Check if audio buffer is essentially silence
     */
    protected isSilent(pcmBuffer: Buffer): boolean {
        return this.measurePcm16Level(pcmBuffer).rms < this.getSilenceRmsThreshold();
    }

    private getSilenceRmsThreshold(): number {
        if ((this.provider === 'doubao-auc' || this.provider === 'qcloud-stt') && this.options.speaker === 'user') {
            return AUC_MIC_SILENCE_RMS_THRESHOLD;
        }
        return SILENCE_RMS_THRESHOLD;
    }

    private measurePcm16Level(pcmBuffer: Buffer): { rms: number; peak: number; sampledFrames: number } {
        let sum = 0;
        const step = 20; // Sample every 20th sample for speed
        let count = 0;
        let peak = 0;

        for (let i = 0; i < pcmBuffer.length - 1; i += 2 * step) {
            const sample = pcmBuffer.readInt16LE(i);
            const abs = Math.abs(sample);
            sum += sample * sample;
            if (abs > peak) peak = abs;
            count++;
        }

        if (count === 0) return { rms: 0, peak: 0, sampledFrames: 0 };
        const rms = Math.sqrt(sum / count);
        return { rms, peak, sampledFrames: count };
    }

    /**
     * Add a WAV RIFF header to raw PCM data.
     * channels defaults to 1 (mono) because callers always resample to mono first.
     * Critical: Most REST STT APIs require a valid WAV file, NOT raw PCM.
     */
    protected addWavHeader(samples: Buffer, sampleRate: number = 16_000, channels: number = 1): Buffer {
        const buffer = Buffer.alloc(44 + samples.length);
        // RIFF chunk descriptor
        buffer.write('RIFF', 0);
        buffer.writeUInt32LE(36 + samples.length, 4);
        buffer.write('WAVE', 8);
        // fmt sub-chunk
        buffer.write('fmt ', 12);
        buffer.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
        buffer.writeUInt16LE(1, 20);  // AudioFormat (1 = PCM)
        buffer.writeUInt16LE(channels, 22);
        buffer.writeUInt32LE(sampleRate, 24);
        buffer.writeUInt32LE(sampleRate * channels * (this.bitsPerSample / 8), 28); // ByteRate
        buffer.writeUInt16LE(channels * (this.bitsPerSample / 8), 32);              // BlockAlign
        buffer.writeUInt16LE(this.bitsPerSample, 34);
        // data sub-chunk
        buffer.write('data', 36);
        buffer.writeUInt32LE(samples.length, 40);
        // Copy raw PCM data
        samples.copy(buffer, 44);

        return buffer;
    }
}
