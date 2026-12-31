# Changelog

## [2.7.38]

### Changed

- Simplify first-run speech setup. Existing Whisper users can switch to a supported speech provider or configure AI first while keeping their saved speech settings.

### Fixed

- Show `lite32k` as the default QCLOUD chat model, consistent with the model sent in requests.
- Require a QCLOUD API key before saving the speech provider and leaving the setup step. Reuse an existing shared key when available.

## [2.7.37]

### Added

- Prepare R2 live meeting suggestions for General, Sales, FDE, and custom modes using the selected QCLOUD model.

### Fixed

- Record an R2 card in meeting history once it is fully readable in either overlay theme.
- Cancel pending R2 suggestions when switching away from QCLOUD or resetting the meeting overlay.
- Let meeting capture check permissions and devices at startup without waiting on first-run setup progress.
- Preserve the current first-run form during navigation and restore focus to the destination heading.

## [2.7.36]

### Fixed

- Honor a meeting's do-not-save setting through a reset or mid-meeting settings change, including in the live search index.
- Keep the latest transcript corrections when speech fragments are merged or older turns are compacted in a long meeting.
- Cancel queued screenshot analysis when screenshot access is revoked, and stop pending automatic suggestions when a meeting ends.
- Keep local vector searches scoped to the current meeting and fall back to existing vector data when the index is incomplete.

## [2.7.35] - 2026-12-24

### Added

- Show possible gaps in meeting audio and combine simultaneous microphone and system capture warnings.

### Fixed

- Distinguish silence from capture loss, recover after device changes or wake, and ignore callbacks from earlier meetings.
- Process long transcripts in sections and preserve original evidence and timestamps for skill exports.
- Reject incomplete exports, preserve existing files on repeat exports, and avoid treating transcript text as a service error.

## [2.7.34] - 2026-12-23

### Added

- Review meeting prompts, including unopened cards, alongside in-meeting questions and answers in the AI assistance history.

### Fixed

- Keep meeting controls visible during long replies and follow streamed Markdown as it grows when auto-scroll is enabled.
- Fix voiceprint re-recording, concurrent recognition timeouts and stale profile results.
- Prevent unintended business queries and interference from audio recovery.
- Keep prior scores and practice material separate in recruiting reviews.
- Exclude raw conversation text from replay reports.

## [2.7.33] - 2026-12-19

### Fixed

- Windows now looks up the previous installer's blockmap using its published GitHub tag. This avoids unnecessary full downloads when two releases have different commit suffixes.
- Windows fetches release notes using the full update tag and clears stale notes when the new version's notes are unavailable.
- The update dialog now shows Chinese summaries, section headings, table rows and notices, including summaries without a list of changes.

## [2.7.32] - 2026-12-16

### Added

- Show microphone and system audio levels separately in the meeting overlay and warn when system audio capture stalls.
- On macOS, switch a mismatched speaker to the system default during a meeting or choose ScreenCaptureKit after capture fails. Both choices apply only to the current meeting.

### Fixed

- Check the physical devices behind default macOS audio selections for input and output conflicts. Skip the default alias when choosing a fallback microphone.
- Allow system audio recovery after retries are exhausted without restarting the microphone.

## [2.7.31] - 2026-11-25

### Added

- Retry a failed meeting summary from meeting details using the latest saved transcript. Keep the original meeting and preserve manual edits.
- Select an enabled business-system knowledge source in the meeting composer and send typed questions through the existing MCP query path.

### Fixed

- Recognize Chinese business-object references and normalize spaced or full-width system acronyms in speech transcripts.

## [2.7.30] - 2026-11-24

### Fixed

- Replenish the system audio capture retry budget after five seconds of advancing raw callbacks, including during silence.

### Changed

- Log capture recovery reasons, retry counts, and timing to the first raw samples and first audio chunk.

## [2.7.29] - 2026-11-22

### Changed

- Update the bundled general recruiting interview review skill to generate structured review notes from interview transcripts, cite candidate evidence, and leave scoring and hiring decisions to the interviewer.

## [2.7.28] - 2026-11-22

### Added

- Add interview review skills for five roles and restore experience follow-ups when candidates discuss past work.
- Expand FDE presales coverage to industrial software, including CAD, CAE and EM alongside PLM and QMS.

### Fixed

- Hide scoring and practice materials in recruiter mode and apply the same document-type rules when uploading or reclassifying materials.
- Reduce generic-word triggers in FDE, Sales and Team modes, and align FDE discovery and Team card labels.

## [2.7.27] - 2026-11-21

### Fixed

- Allow saved, supported cloud speech and AI services to be validated during a meeting without changing configuration or restarting audio capture. Keep local-model and Codex CLI validation locked and retain scope, credential-version, timeout and stale-result checks.
- Show current-session system-audio capture evidence in initial setup: successful capture, capture failure or not yet verified. Refresh success, microphone data and screen permission cannot certify system-audio capture. Preserve actual backend and screenshot permission checks.
- Include the meeting title and bounded active-mode instructions in the existing dynamic-action semantic gate to reject incidental topic-unrelated keyword matches, and show the latest repeated turn as card evidence.
- Update stale regression assertions for audio failure boundaries and shared settings label helpers.

### Testing and known limitations

- Add saved-cloud meeting validation, legacy credential, runtime system-audio state and light/dark production renderer regressions, plus semantic topic-context and repeated-evidence tests. Release candidate and remote three-platform evidence are recorded in `docs/testing/2.7.27-build-release.md`.
- Real account requests, new-package installation, TCC continuity, voiced capture, hardware device changes and semantic-gate quality on real meetings require separate acceptance. Signing and plaintext credential storage are unchanged; SEC-01 remains accepted and non-blocking.

## [2.7.26] - 2026-11-02

### Fixed

- Identify application-managed LLM HTTP requests as `CueUp/<running app version>`, including QCLOUD ordinary generation, SSE streaming, native tool calls and connection tests. Apply the same identity to other built-in SDKs, custom cURL requests, embeddings and cloud model discovery while preserving authentication and cancellation.
- Keep speaker identity menus interactive outside the meeting overlay shell so mouse clicks on dynamic-action and live transcript identity options do not pass through to other applications.
- Clear the old manual identity in the live transcript UI when restoring automatic speaker identification.

### Testing and known limitations

- Add wire-level User-Agent regressions and native mouse-policy assertions for dynamic-action identity editing, restoration and transparent overlay regions. Include identity editing in production renderer regression coverage. Validation and three-platform release evidence are recorded in `docs/testing/2.7.26-build-release.md`.
- External Codex CLI requests control their own User-Agent. New-release installation, real provider requests, gateway forwarding, hardware mouse interaction, TCC continuity and voiced meetings require separate device acceptance. Signing and plaintext credential storage are unchanged; SEC-01 remains accepted and non-blocking.

## [2.7.25] - 2026-11-01

### Fixed

- Gate the shared macOS input-device enumeration entry on confirmed microphone authorization, avoiding passive startup/settings reads entering synchronous native probes while authorization is pending. Keep the original Rust implementation and actual capture/screenshot permission checks.
- Read permissions before passive input readiness checks; preserve saved device IDs and display pending confirmation instead of a disconnected device. Refresh settings devices when the window regains focus and remove the listener when closed.

### Testing and known limitations

- Add shared-entry, existing-configuration, permission-ordering and production UI regressions. Release candidate, three-platform builds and asset verification are recorded in `docs/testing/2.7.25-build-release.md`.
- An isolated candidate using the original native binary remained usable without granting microphone access. New-release installation, real TCC continuity, voiced capture and long-running stability remain unverified; tool observation synchronization is not fully resolved. Signing and plaintext credential storage are unchanged; SEC-01 remains accepted and non-blocking.

## [2.7.24] - 2026-11-01

### Fixed

- Avoid synchronous microphone-device enumeration during native module validation before the first window. Keep real capture and screenshot permission checks in their existing paths.
- Write debug logs to Electron's application logs directory instead of the protected Documents folder; align log-opening IPC, QA exports and the settings hint.
- Restore launcher visibility and focus on explicit macOS application activation outside meetings, while retaining passive meeting-overlay behavior.

### Testing and known limitations

- Add startup safety and real Electron activation/theme regressions. Release candidate, three-platform build and attachment results are recorded in `docs/testing/2.7.24-build-release.md`.
- An isolated local packaged candidate passed native first-window, settings, light/dark and external-link-return checks. This does not replace new-release installer, real TCC continuity, voiced capture or long-running stability acceptance. Signing and plaintext credential storage are unchanged; SEC-01 remains accepted and non-blocking.

## [2.7.23] - 2026-10-31

### Fixed

- Update in-app Settings and Help for the five-step initial setup, shared QCLOUD API key, separate screenshot and system-audio permission checks, provider configuration, global data scopes, retention, plaintext credential storage and manual macOS updates. Use configured shortcuts and clearly label demonstration animations.
- Replace the stale QCLOUD source-literal assertion with runtime name mapping and actual settings dropdown display/selection checks; add light/dark production help regressions.

### Testing and known limitations

- Related unit checks passed 125/125 and production renderer scenarios passed 33/33 before release preparation. Final candidate and remote build results are recorded in `docs/testing/2.7.23-build-release.md`.
- Real account, macOS TCC, voiced capture, physical device and new-installer acceptance remain unverified. Signing and credential storage are unchanged; SEC-01 remains an accepted, non-blocking risk.

## [2.7.22] - 2026-10-30

### Fixed

- Stop inferring system-audio denial or authorization from screen-recording permission during initial setup. Show pending runtime verification until the selected audio backend checks access when a meeting starts.
- Clear obsolete system-audio limitation acknowledgements after a successful passive refresh. Preserve permission-read errors, missing-device checks, actual capture failures and screenshot authorization checks.

### Testing and known limitations

- Add unit/IPC and light/dark production-renderer regressions for screen-only permission results and refresh. Candidate and remote build results are recorded in `docs/testing/2.7.22-build-release.md`; overlapping suites are not summed as unique tests.
- Real macOS TCC authorization and voiced capture with the new installer remain unverified. This release does not change signing identity or credential storage; SEC-01 remains an accepted, non-blocking risk.

## [2.7.21] - 2026-10-30

### Fixed

- Reuse the saved QCLOUD API Key between speech recognition and AI in initial setup, including after provider changes, without exposing credential contents.
- Invalidate stale language and service validation messages when configuration changes.
- Align provider, language, model, device and data-scope labels with Settings while preserving persisted IDs, custom model spelling, legacy providers and Codex CLI selectors.
- Open configuration help at the matching settings page; distinguish a saved key from a verified connection and disclose that legacy 7/30-day automatic cleanup is not enabled.

### Testing and known limitations

- Candidate checks passed 177 unit/contract tests, 58 development Electron scenarios, 29 production renderer scenarios, both TypeScript checks and production builds. Categories may overlap; final remote build and asset checks are recorded in `docs/testing/2.7.21-build-release.md`.
- Plaintext credential storage remains the user-accepted, non-blocking SEC-01 risk. Real account responses, fresh-device TCC, voiced capture/full meetings, physical hotplug and interactive new-installer/theme acceptance remain unverified.

## [2.7.20] - 2026-10-30

### Fixed

- Show QCLOUD API correctly in initial setup, preserve existing internal provider identifiers, use its dedicated key and chat model for validation, and provide a separate account/token guide at the QCLOUD API portal.
- Let the native system-audio backend check its own authorization instead of blocking meeting startup, device changes or recovery on screen enumeration. Do not interpret CoreAudio silence as a screen permission denial; retain actual native failure handling and screenshot permission checks.
- Distinguish undetermined permissions from explicit denial and show progress, success and failure when refreshing devices and permissions.
- Use shared theme-aware information, success, warning and error colors throughout initial setup. Match the application's selected theme even when the OS theme differs, and distinguish historical checks from current successful validation.

### Testing and known limitations

- Add focused system-audio permission/lifecycle tests and production-renderer theme regressions. Run the permission unit suite before packaging all three platforms and run isolated production UI checks on pushes and pull requests.
- Local verification before the version bump passed 120 system-audio tests, 90 QCLOUD-related unit tests, eight content/form checks, 51 joint development Electron scenarios, and the final 14-scenario production suite. Both TypeScript checks and production builds passed. Release-candidate verification and remote results are recorded separately in `docs/testing/2.7.20-build-release.md`.
- Credentials remain plaintext JSON: SEC-01 is the user-accepted, non-blocking risk. Real QCLOUD account/model validation, fresh-device TCC, actual microphone/system-audio transcription and interactive installer acceptance remain unverified; isolated UI tests and fixed-audio runtime smoke checks do not replace those checks.

## [2.7.19] - 2026-10-28

### Fixed

- Let first-time users enter initial setup after clicking Start setup. Keep lazy loading of the main interface from interrupting the welcome screen's exit animation; users no longer need to restart to see the setup overview.

### Testing and known limitations

- Added cold-start regression tests against production renderer chunks loaded over file URLs, covering normal and reduced motion, actual removal of the welcome screen, button hit testing, and navigation. Strengthened the existing welcome regression.
- The P1 verification passed both production scenarios, all 50 related Electron scenarios on the final run, nine content checks, and both TypeScript checks. A locally packaged ARM64 candidate passed native clicks through welcome, overview, permissions, and returning home. The initial suite run had one startup timeout; the isolated rerun and full rerun passed, as recorded in the acceptance report.
- Credential plaintext storage remains the user-accepted, non-blocking SEC-01 risk. Complete first-meeting acceptance with real AI accounts, fresh-device system permissions, and actual audio transcription remains pending; this release does not claim those checks passed.

## [2.7.18] - 2026-10-27

### Added

- Guide first-time users through initial setup, permissions, speech recognition, AI service checks, and starting their first real meeting. Resume unfinished setup without losing saved configuration.
- Explain microphone and system-audio limitations, model downloads, validation failures, and recovery actions within the setup flow.

### Fixed

- Keep setup progress and validation receipts consistent when settings change or multiple windows are open. Release audio-test resources before starting a meeting.
- Distinguish entering a meeting from receiving real audio and transcript results; synthetic test events cannot complete onboarding milestones.

### Testing and known limitations

- The implementation acceptance run passed 3,382 unit tests and 50 isolated Electron scenarios, plus renderer and Electron type checks and production builds. The release candidate is checked again before remote builds.
- Credentials remain stored as plaintext JSON with restricted file permissions. SEC-01 is a user-accepted, non-blocking known risk; this release does not add encryption or migrate old credential files.
- Fresh-device permission prompts, physical microphone/system-audio capture, real provider-account validation, and interactive installer acceptance remain unverified. Remote packaging and runtime smoke checks are recorded separately from these manual checks.

## [2.7.17] - 2026-10-23

### Fixes

- Route macOS permission-repair restarts through the existing edit and meeting save barriers. Cancel the restart when saving fails, report partial permission resets, and direct ordinary permission denials to System Settings instead of resetting grants.
- Avoid classifying temporary screen-source enumeration errors as stale authorization.
- Remove full-transcript formatting from summary and transcript keystrokes, retain unchanged transcript references, and cache row timestamps. Generate transcript Skill input from the latest saved snapshot after flushing edits.

### Testing

- Permission-repair and shutdown regression checks passed 83 tests; editing and transcript regression checks passed 29 tests. Nine isolated Electron UI scenarios passed, including 5,000-row typing, failed-save retry, reopen, immediate copy, Word output, and synthetic composition events.
- Fresh-device authorization, actual permission-repair restart and system-audio capture, real input methods, and final candidate device acceptance remain pending. This candidate is not approved for publication.

## [2.7.16] - 2026-10-18

### Fixes

- Count only voiced frames toward the minimum speech duration, preventing brief noise followed by silence from being sent to local speech recognition. Preserve trailing context and validate retained tails and forced segments.

### Testing

- Passed 84 focused regression tests. Fixed-noise input no longer produces spurious text in either local SenseVoice channel; isolated system-audio speech remains intact. Microphone speech, broader noise robustness, and final candidate device acceptance remain pending. This candidate is not approved for publication.

## [2.7.15] - 2026-10-17

### Fixes

- Seal the macOS application after native module signing so the final bundle retains a valid resource signature. Native signing failures now stop packaging.

### Testing

- Added a real macOS codesign regression test and strict signature gates for the packaged app, extracted ZIP app, and app inside the final DMG. System permission prompts and actual capture still require device acceptance; this candidate is not approved for publication.

## [2.7.14] - 2026-10-17

### Fixes

- Allow the first user-initiated screen capture or meeting to reach the macOS authorization prompt instead of blocking undecided permissions. Startup permission checks remain passive.
- Clarify unavailable screen-recording permission messages in Chinese, including how to add CueUp when it is missing from System Settings.

### Testing

- Added isolated permission-resolution regression coverage. Real macOS authorization and system-audio capture remain subject to device acceptance; this candidate is not approved for publication.

## [2.7.13] - 2026-09-18

### Summary

This patch release keeps real-time meeting answers fast by making writing Skills opt-in, while preserving manual Skill use and correcting QCLOUD response-language handling.

### Fixes

- Stop applying the global `humanize-ai-text` Skill automatically to real-time meeting answers; explicit manual and trigger-based use remains available.
- Default automatic Skill triggering to off and warn in Settings that enabling it can delay real-time answers.
- Let thinking-enabled Skill requests use the full request budget instead of failing at the ordinary first-token deadline.
- Send the configured response-language instruction as a QCLOUD streaming system message so Chinese remains effective for English-only queries such as `qms test`.

### Testing

- Added regression coverage for real-time Skill activation, automatic-trigger defaults, manual invocation, thinking timeouts, and QCLOUD streaming language instructions.
- Passed the full Electron test suite: 3,105 tests.

## [2.7.12] - 2026-09-18

### Summary

This patch release restores the meeting overlay on Apple Silicon Macs and prevents false QCLOUD first-token timeouts in real-time assistance.

### Fixes

- Keep the meeting overlay visible on Apple Silicon, including Intel builds running under Rosetta, while retaining content protection on Intel Macs.
- Start the QCLOUD first-token deadline after provider rate-limit queueing so queued requests are not reported as failed before they are sent.

### Testing

- Added coverage for Apple Silicon and Intel Mac overlay content-protection behavior.
- Added a delayed-limiter regression test for QCLOUD streaming and verified the shared real-time assistance path.

## [2.7.11] - 2026-09-13

    ### Summary

    This release improves the reliability and relevance of real-time Sales assistance, while fixing dynamic action cards that could become stale or disappear after the interface reloaded.

    ### Improvements

    - Expanded Sales assistance for explicit pricing, competitor comparison, implementation timeline, migration risk, demo, follow-up material, and discount questions.
    - Generalized competitor comparison detection beyond specific product names.
    - Distinguished ROI calculation questions from customer proof and case-study requests so the generated assistance matches the user's intent.
    - Safely upgrades unchanged official Sales intent defaults for existing installations while preserving user-customized values.

    ### Fixes

    - Replaced superseded dynamic action cards in the interface instead of leaving an expired duplicate visible.
    - Restored active dynamic action cards after the meeting overlay loads or remounts.

    ### Testing

    - Clarified the boundary between fixture-oracle state-machine tests and real decision-path quality tests.
    - Added Sales fixtures using production speaker roles and coverage for common customer questions, ROI calculation, and competitor comparisons.

    ## [2.0.7] - 2026-03-20

    ### What's New
    
    - **Single-Trigger Analysis**: Added a new global keybind (`Cmd+Shift+Enter`) for "Capture and Process" to instantly take a screenshot and run AI analysis.
    - **Tavily Search Integration**: Replaced Google Custom Search Engine with the Tavily Search API. Features advanced depth and raw content extraction for vastly improved RAG and Company Research.
    - **Enhanced Company Dossiers**: Massively expanded the Premium Profile Intelligence UI. Now includes interview difficulty badges, a 5-star work culture grid with sub-dimensions, employee reviews with sentiment analysis, critics/complaints tracking, and core benefits pills.

    ### Improvements
    
    - **AI Language Strict Enforcement**: Rewrote the AI language enforcement pipeline. Native languages (Spanish, French, etc.) are now strongly prioritized over system prompt defaults using a triple-layer strict injection, guaranteeing the AI never incorrectly defaults back to English.
    - **Model Selection Accuracy**: Rewrote `LLMHelper` routing logic to guarantee your specifically selected cloud provider model (e.g., `gpt-4o`, `claude-3-5-sonnet`) is rigorously respected during vision fallbacks, multimodal processing, and streaming.
    - **Robust AI Fallbacks**: Added Gemini Flash and local Ollama models to the structured generation fallback chains, ensuring features like resume parsing work continuously even when primary models face rate limits or outages.
    - **Smoother Animations**: Mac window transitions now utilize zero-opacity pre-hiding to eliminate jarring animation flashes during rapid screenshot captures.
    
    ### Fixes
    
    - Fixed a bug where custom cURL endpoints and the "What to Say" auto-suggestion path would occasionally bypass the user's language preferences.
    - Fixed the OpenAI API validation ping by upgrading the deprecated connection test model to `gpt-4o-mini`.
    - Fixed UI sync issues where the AI response language dropdown could fall out of sync with the backend upon an IPC failure via a new optimistic playback system.
    - Removed unused dead user interface components and completely sanitized legacy template variables from core system prompts.

    ## [2.0.5] - 2026-03-15

    ### Improvements

    - **Stealth Mode UI**: The Process Disguise selector is now visually disabled and locked while Undetectable mode is active, preventing accidental state mismatches.
    - **State Synchronization**: Greatly improved internal state synchronization across all application windows (Settings, Launcher, Overlay).

    ### Fixes

    - **Infinite Feedback Loops**: Completely eliminated the bug where toggling Undetectable mode would sometimes cause the app to rapidly toggle itself on and off.
    - **Delayed Dock Reappearance**: Fixed a regression where the macOS dock icon would mysteriously reappear several seconds after entering stealth mode if a disguise had recently been changed.
    - **Initial State Loading**: Fixed an issue where the Settings UI would briefly show incorrect toggle states when first opened.
    - **macOS OS-level Events**: Hardened the app against macOS `activate` events (like clicking the app in Finder) accidentally breaking stealth mode.

    ### Technical

    - Refactored IPC (Inter-Process Communication) listeners for `SettingsPopup` and `SettingsOverlay` to use a strict one-way (receive-only) data binding pattern.
    - Added strict management and cancellation of `forceUpdate` timeouts during stealth mode transitions.
    - Added explicit type safety for the new getters in `electron.d.ts`.

    ## [2.0.4] - 2026-03-14

    ### Summary

    Version 2.0.4 introduces a massive architectural overhaul to the native audio pipeline, guaranteeing production-ready stability, true zero-allocation data transfer, and instantaneous STT responsiveness with WebRTC ML-based VAD.

    ### What's New

    - **Two-Stage Silence Processing**: Replaced basic RMS noise gating with a two-stage pipeline combining an adaptive RMS threshold and WebRTC Machine Learning VAD. Rejects typing, fan noise, and non-speech sounds before they bill STT APIs.
    - **Zero-Copy ABI Transfers**: Transitioned the `ThreadsafeFunction` bridging to direct `napi::Buffer` (Uint8Array) allocations, completely eliminating V8 garbage collection pressure during continuous capture.
    - **Sliding-Window RAG**: Implemented a 50-token semantic overlap in `SemanticChunker.ts` to prevent conversational context loss across chunk boundaries.

    ### Improvements

    - **Latency & Responsiveness Tuning**: Stripped redundant TS debouncing, slashed `MIN_BUFFER_BYTES`, and reduced native hangover, achieving a ~300ms reduction in end-to-end transcription latency. short utterances ("Yes", "Stop") no longer sit trapped in the buffer.
    - Removed floating-point division truncation for superior downsampling from 44.1kHz external microphones.

    ### Fixes

    - Fixed a critical bug where the native Rust monitor returned a hardcoded `16000Hz` while actually streaming 48kHz audio. Now syncs true hardware sample rates.
    - Resolved the "Input missing" silent crash bug on microphone restarts by properly recreating the CPAL stream.
    - Restored the 10s continuous speech backstop for REST APIs to prevent unbounded buffer growth.
    - Added missing `notifySpeechEnded()` properties and cleaned up dangerous type casts.

    ### Technical

    - Audio processing transitioned entirely to strict ABI memory bridging (`napi::Buffer`)
    - Re-architected native silence_suppression state machine around WebRTC VAD inputs.

    ## [2.0.3] - 2026-03-13

    ### What's New

    - **Dynamic AI Model Selection:** Replaced static model lists with dynamic dropdowns. Your preferred models synced from providers (like OpenAI, Anthropic, Google) now automatically appear across the entire app.
    - **Multimodal Resilience:** Added a "Smart Dynamic Fallback" using Groq Llama 4 Scout. If default vision models fail or get rate-limited during screen analysis, CueUp instantly reroutes the image to ensure uninterrupted performance.
    - **Multiple Screenshot Support:** The CueUp Interface can now handle and process multiple attached screenshots simultaneously instead of just one.
    - **Improved Settings UX:** API keys now auto-save after 5 seconds of inactivity, and selecting a preferred model immediately updates the rest of the application without requiring a page reload.

    ### Architecture & Fixes

    - **Better Embeddings:** Migrated from Gemini Embedding to a completely new and more robust embedding architecture.
    - **Claude Fixes:** Resolved max_tokens and context limits issues specific to Anthropic Claude interactions.
    - **DRY Refactoring:** Centralized model configuration strings across the codebase to ensure easier future updates.

    ## [2.0.2] - 2026-03-10

    ### Summary

    v2.0.2 focuses on fixing Windows system audio capture, improving RAG stability, and resolving critical Soniox STT configuration issues.

    ### What's New

    - Fully functional system audio capture for Windows
    - Introduced system for manual transcript finalization and interim/final bridging during recordings

    ### Improvements

    - Migrated to `app.getAppPath()` for reliable cross-platform resource discovery
    - Ensured `sqlite-vec` compatibility and fixed embedding queue management
    - Upgraded `@google/genai` and optimized embedding dimensionality for lower latency

    ### Fixes

    - Improved Soniox STT streaming reliability, manual flushing, and configuration persistence
    - Resolved application entry point and module resolution issues in production builds
    - Fixed transcript bridging for manual recording mode
    - Corrected stealth activation and window focus inconsistencies

    ### Technical

    - Dependency updates for `@google/genai`
    - Cleaned up native compiler warnings for Windows
    - Fixed module resolution for internal Electron paths

    ## [2.0.1] - 2026-03-06

    ### New Features

    - **Premium Profile Intelligence**: Job Description (JD) and Resume context awareness, company research, and negotiation assistance.
    - **Live Meeting RAG**: Instant intelligent retrieval of context directly during a live meeting using local vectors.
    - **Soniox Speech Provider**: Added support for ultra-fast and highly accurate streaming STT with Soniox.
    - **Multilingual Support**: Choose from various response languages, set speech recognition matching specific accents and dialects.

    ### Improvements & Fixes

    - Fixed numerous issues and merged 3 community pull requests to improve overall stability.

    ## [1.1.8] - 2026-02-23

    ### Summary

    Patch update addressing OpenAI GPT 5.x compatibility and increasing token output limits for all providers.

    ### What's New

    - Replaced deprecated `max_tokens` parameter with `max_completion_tokens` required by GPT 5.x models.
    - Increased max output tokens for OpenAI (GPT 5.2) and Claude (Sonnet 4.5) to 65,536.
    - Increased max output tokens for Groq (Llama 3.3 70B) to 32,768.

    ### Improvements

    - Improved response length capabilities across all text-generation AI models.
    - Updated connection test model to use `gpt-5.2-chat-latest` instead of the deprecated `gpt-3.5-turbo`.

    ### Fixes

    - Fixed 400 error when using OpenAI GPT 5.x models for text queries and toggle actions.

    ### Technical

    - Replaced `max_tokens` with `max_completion_tokens` in `LLMHelper.ts` and `ipcHandlers.ts`.

    ## [1.1.7] - 2026-02-20

    ### Summary

    Security hardening, memory optimization, and stability improvements for a more robust and reliable experience.

    ### What's New

    - API rate limiting to prevent 429 errors on free-tier plans (Gemini, Groq, OpenAI, Claude)
    - Cross-platform screenshot support (macOS, Linux, Windows)
    - Official website link added to the About section

    ### Improvements

    - Smarter transcript memory management with epoch summarization instead of hard truncation — no more losing early meeting context
    - API keys are now scrubbed from memory on app quit to minimize exposure window
    - Credentials manager now overwrites key data before disposal for enhanced security
    - Helper process renaming for improved stealth in Activity Monitor

    ### Fixes

    - Fixed V8/Electron entitlements crash on Intel Macs by including entitlements.mac.plist during ad-hoc signing
    - Fixed process disguise not applying correctly when undetectable mode is toggled on
    - Fixed usage array capping with dedicated helper method to prevent unbounded growth

    ### Technical

    - Added `RateLimiter` service (token bucket algorithm with configurable burst and refill rates)
    - Added `PRIVACY.md` and `SECURITY.md` policy documents
    - Refactored ad-hoc signing script with helper renaming and proper entitlements flow
    - Version bump to 1.1.7

    ## [1.1.6] - 2026-02-15

    ### New Features

    - **Speech Providers**: Added support for multiple speech providers including Google, Groq, OpenAI, Deepgram, ElevenLabs, Azure, and IBM Watson.
    - **Fast Response Mode**: Introduced ultra-fast text responses using Groq Llama 3.
    - **Local RAG & Memory**: Full offline vector retrieval for past meetings using SQLite.
    - **Custom Key Bindings**: Added ability to customize global shortcuts for easier control.
    - **Stealth Mode Improvements**: Enhanced disguise modes (Terminal, Settings, Activity Monitor) for better privacy.
    - **Markdown Support**: Improved Markdown rendering in the Usage section for better readability of AI responses.
    - **Image Processing**: Integrated `sharp` for optimized image handling and faster analysis.

    ### Improvements & Fixes

    - Fixed various UI bugs and focus stealing issues.
    - Improved application stability and performance.

    ## [1.1.5] - 2026-02-13

    ### Summary

    The Stealth & Intelligence Update: Enhances stealth capabilities, expands AI provider support, and improves local AI integration.

    ### What's New

    - **Native Speech Provider Support:** Added Deepgram, Groq, and OpenAI speech providers.
    - **Custom LLM Providers:** Connect to any OpenAI-compatible API including OpenRouter and DeepSeek.
    - **Smart Local AI:** Auto-detection of available Ollama models for local AI.
    - **Global Spotlight Search:** Toggle chat overlay with Cmd+K (macOS) and Ctrl+K (Windows/Linux).
    - **Masquerading Mode:** Appear as system processes like Terminal or Activity Monitor.
    - **Improved Stealth Mode:** Enhanced activation and window focus transitions.

    ### Improvements

    - **Natural Responses:** Updated system prompts for more concise and natural responses.
    - **Conversational Logic:** Reduced robotic preambles and unnecessary explanations.
    - **Performance:** Improved UI scaling and reduced speech-to-text latency.

    ### Fixes

    - No critical fixes reported in this release.

    ### Technical

    - Internal logic refinements for improved conversational flow.
    - Updater and background process stability improvements.

    #### macOS Installation (Unsigned Build)

    If you see "App is damaged":

    1. Move the app to your Applications folder.
    2. Open Terminal and run: `xattr -cr /Applications/Natively.app`

    ## [1.1.4] - 2026-02-12

    ### What's New in v1.1.4

    - **Custom LLM Providers:** Connect to any OpenAI-compatible API (OpenRouter, DeepSeek, commercial endpoints) simply by pasting a cURL command.
    - **Smart Local AI:** Enhanced Ollama integration that automatically detects and lists your available local models—no configuration required.
    - **Refined Human Persona:** Major updates to system prompts (`prompts.ts`) to ensure responses are concise, conversational, and indistinguishable from a real candidate.
    - **Anti-Chatbot Logic:** Specific negative constraints to prevent "AI-like" lectures, distinct "robot" preambles, and over-explanation.
    - **Global Spotlight Search:** Access AI chat instantly with `Cmd+K` / `Ctrl+K`.
    - **Masquerading (Undetectable Mode):** Stealth capability to disguise the app as common utility processes (Terminal, Activity Monitor) for discreet usage.
