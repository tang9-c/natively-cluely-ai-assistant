import type { MeetingStartResult } from '../shared/onboarding';
import React, { useState, useEffect, useCallback } from "react" // forcing refresh
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ToastProvider, ToastViewport } from "./components/ui/toast"
import { AnimatePresence, motion, useReducedMotion } from "framer-motion"
import { AlertCircle } from "lucide-react"
import { clampOverlayOpacity, OVERLAY_OPACITY_DEFAULT, getDefaultOverlayOpacity } from "./lib/overlayAppearance"
import { getMeetingInterfaceTheme, type MeetingInterfaceTheme } from './lib/meetingInterfaceTheme'
import { isMac } from "./utils/platformUtils"
import { analytics } from "./lib/analytics/analytics.service"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { useResolvedTheme } from "./hooks/useResolvedTheme"

const queryClient = new QueryClient()
const AppFallback = (
  <div
    role="status"
    aria-live="polite"
    aria-label="正在加载 CueUp"
    className="flex h-full min-h-0 w-full items-center justify-center bg-bg-primary text-xs text-text-tertiary"
  >
    正在加载 CueUp...
  </div>
);

const SettingsPopup = React.lazy(() => import("./components/SettingsPopup"));
const Launcher = React.lazy(() => import("./components/Launcher"));
const ModelSelectorWindow = React.lazy(() => import("./components/ModelSelectorWindow"));
const NativelyInterface = React.lazy(() => import("./components/NativelyInterface"));
const SettingsOverlay = React.lazy(() => import("./components/SettingsOverlay"));
const StartupSequence = React.lazy(() => import("./components/StartupSequence"));
const UpdateBanner = React.lazy(() => import("./components/UpdateBanner"));
const ModesSettings = React.lazy(() => import("./components/settings/ModesSettings"));
const ProfileIntelligenceSettings = React.lazy(() =>
  import("./components/ProfileIntelligenceSettings").then((mod) => ({
    default: mod.ProfileIntelligenceSettings,
  })),
);
const ResearchPanel = React.lazy(() =>
  import("./components/research/ResearchPanel").then((mod) => ({
    default: mod.ResearchPanel,
  })),
);
const PermissionsToaster = React.lazy(() =>
  import("./components/onboarding/PermissionsToaster").then((mod) => ({
    default: mod.PermissionsToaster,
  })),
);

import { useOnboarding } from './hooks/useOnboarding';
import OnboardingFlow from './components/onboarding/OnboardingFlow';
import OnboardingResumeCard from './components/onboarding/OnboardingResumeCard';

const App: React.FC = () => {
  const reduceMotion = useReducedMotion();
  const isLightTheme = useResolvedTheme() === 'light';
  const isSettingsWindow = new URLSearchParams(window.location.search).get('window') === 'settings';
  const isLauncherWindow = new URLSearchParams(window.location.search).get('window') === 'launcher';
  const isOverlayWindow = new URLSearchParams(window.location.search).get('window') === 'overlay';
  const isModelSelectorWindow = new URLSearchParams(window.location.search).get('window') === 'model-selector';
  const isCropperWindow = new URLSearchParams(window.location.search).get('window') === 'cropper';

  // Default to launcher if not specified (dev mode safety)
  const isDefault = !isSettingsWindow && !isOverlayWindow && !isModelSelectorWindow && !isCropperWindow;

  if (isCropperWindow) {
    const Cropper = React.lazy(() => import('./components/Cropper'));
    return (
      <React.Suspense fallback={<div className="w-screen h-screen bg-transparent" />}>
        <Cropper />
      </React.Suspense>
    );
  }

  // Initialize Analytics
  useEffect(() => {
    // Only init if we are in a main window context to avoid duplicate events from helper windows
    // Actually, we probably want to track app open from the main entry point.
    // Let's protect initialization to ensure single run per window.
    // The service handles single-init, but let's be thoughtful about WHICH window tracks "App Open".
    // Launcher is the main entry. Overlay is the "Assistant".

    analytics.initAnalytics();

    if (isLauncherWindow || isDefault) {
      analytics.trackAppOpen();
    }

    if (isOverlayWindow) {
      analytics.trackAssistantStart();
    }

    // Cleanup / Session End
    const handleUnload = () => {
      if (isOverlayWindow) {
        analytics.trackAssistantStop();
      }
      if (isLauncherWindow || isDefault) {
        analytics.trackAppClose();
      }
    };

    window.addEventListener('beforeunload', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
    };
  }, [isLauncherWindow, isOverlayWindow, isDefault]);

  const onboarding = useOnboarding(isLauncherWindow || isDefault);
  const showStartup = onboarding.isOpen && onboarding.showWelcome;
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<string>('general');
  const [isModesOpen, setIsModesOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isResearchPanelOpen, setIsResearchPanelOpen] = useState(false);
  const [researchInitialName, setResearchInitialName] = useState('');
  const openSettingsExclusive = useCallback((tab: string = 'general') => {
    setIsModesOpen(false);
    setIsProfileOpen(false);
    setSettingsInitialTab(tab);
    setIsSettingsOpen(true);
  }, []);
  const openProfileExclusive = useCallback(() => {
    setIsModesOpen(false);
    setIsSettingsOpen(false);
    setIsProfileOpen(true);
  }, []);
  const openModesExclusive = useCallback(() => {
    setIsProfileOpen(false);
    setIsSettingsOpen(false);
    setIsModesOpen(true);
  }, []);
  const openResearchExclusive = useCallback(() => {
    setIsProfileOpen(false);
    setIsSettingsOpen(false);
    setIsModesOpen(false);
    setResearchInitialName('');
    setIsResearchPanelOpen(true);
  }, []);
  // Overlay opacity — only meaningful when isOverlayWindow, but stored centrally
  // so it can be initialized once from localStorage and updated via IPC.
  const [overlayOpacity, setOverlayOpacity] = useState<number>(() => {
    const stored = localStorage.getItem('natively_overlay_opacity');
    const parsed = stored ? parseFloat(stored) : NaN;
    // Treat missing value or the old default (0.65) as "not user-set"
    const isUserSet = Number.isFinite(parsed) && parsed !== OVERLAY_OPACITY_DEFAULT;
    return isUserSet ? clampOverlayOpacity(parsed) : getDefaultOverlayOpacity();
  });

  const [meetingInterfaceTheme, setMeetingInterfaceThemeState] = useState<MeetingInterfaceTheme>(getMeetingInterfaceTheme);

  const [isLauncherMainView, setIsLauncherMainView] = useState(true);

  // Ollama Auto-Pull State
  const [ollamaPullStatus, setOllamaPullStatus] = useState<'idle' | 'downloading' | 'complete' | 'failed'>('idle');
  const [ollamaPullPercent, setOllamaPullPercent] = useState<number>(0);
  const [ollamaPullMessage, setOllamaPullMessage] = useState<string>('');

  // Re-index State
  const [incompatibleWarning, setIncompatibleWarning] = useState<{count: number; oldProvider: string; newProvider: string} | null>(null);

  // ── Onboarding ───────────────────────────
  const [showPermissionsToaster, setShowPermissionsToaster] = useState(false);

  useEffect(() => {
    // Clean up old local storage
    localStorage.removeItem('useLegacyAudioBackend');


    // Listen for open-settings-tab events from other windows (e.g. overlay Modes button)
    const removeOpenSettingsTab = window.electronAPI?.onOpenSettingsTab?.((tab: string) => {
      openSettingsExclusive(tab);
    });
    const removeOpenModesManager = window.electronAPI?.onOpenModesManager?.(() => {
      openModesExclusive();
    });

    // Listen for Ollama Auto-Pull Progress
    let removeProgress: (() => void) | undefined;
    let removeComplete: (() => void) | undefined;
    if (window.electronAPI?.onOllamaPullProgress && window.electronAPI?.onOllamaPullComplete) {
      removeProgress = window.electronAPI.onOllamaPullProgress((data) => {
        setOllamaPullStatus('downloading');
        setOllamaPullPercent(data.percent || 0);
        setOllamaPullMessage(data.status || 'Downloading...');
      });

      removeComplete = window.electronAPI.onOllamaPullComplete(() => {
        setOllamaPullStatus('complete');
        setOllamaPullMessage('Local AI memory ready');
        setOllamaPullPercent(100);
        setTimeout(() => setOllamaPullStatus('idle'), 3000);
      });
    }

    let removeWarning: (() => void) | undefined;
    if (window.electronAPI?.onIncompatibleProviderWarning) {
      removeWarning = window.electronAPI.onIncompatibleProviderWarning((data) => {
        setIncompatibleWarning(data);
      });
    }

    return () => {

      if (removeProgress) removeProgress();
      if (removeComplete) removeComplete();
      if (removeWarning) removeWarning();
      if (removeOpenSettingsTab) removeOpenSettingsTab();
      if (removeOpenModesManager) removeOpenModesManager();
    }
  }, []);

  useEffect(() => {
    let onboardingCancelled = false;
    // ── Onboarding ──────────────────────────────────
    if ((isLauncherWindow || isDefault) && onboarding.status === 'ready' && onboarding.snapshot?.progress.origin === 'existing' && !onboarding.isOpen) {
      const permsShown = localStorage.getItem('natively_perms_shown_v1');
      if (!permsShown) {
        const maybeShowPermissionsToaster = async () => {
          try {
            const permissions = await window.electronAPI?.checkPermissions?.();
            const micGranted =
              permissions?.microphone === 'granted' ||
              permissions?.microphoneHealth?.effectiveGranted === true;
            const permissionsAlreadyGranted = permissions?.platform === 'darwin'
              ? micGranted &&
                permissions?.screenHealth?.effectiveGranted === true &&
                permissions?.systemAudioHealth?.effectiveGranted === true
              : micGranted;

            if (permissionsAlreadyGranted) {
              localStorage.setItem('natively_perms_shown_v1', '1');
              return;
            }
          } catch (error) {
            console.warn('[App] Failed to preflight permissions toaster state:', error);
          }

          if (!onboardingCancelled) {
            setShowPermissionsToaster(true);
          }
        };

        void maybeShowPermissionsToaster();
      }
    }

    return () => { onboardingCancelled = true; };
  }, [isLauncherWindow, isDefault, onboarding.status, onboarding.snapshot?.progress.origin, onboarding.isOpen]);
  useEffect(() => {
    if (onboarding.isOpen) {
      setIsSettingsOpen(false); setIsModesOpen(false); setIsProfileOpen(false); setIsResearchPanelOpen(false); setShowPermissionsToaster(false);
    }
  }, [onboarding.isOpen]);

  // Listen for overlay opacity changes — scoped to overlay window only
  useEffect(() => {
    if (!isOverlayWindow) return;
    const removeOpacityListener = window.electronAPI?.onOverlayOpacityChanged?.((opacity) => {
      setOverlayOpacity(opacity);
    });
    return () => {
      if (removeOpacityListener) removeOpacityListener();
    };
  }, [isOverlayWindow]);

  // When the theme switches and no user preference is stored, reset to theme-aware default
  useEffect(() => {
    if (!isOverlayWindow || !window.electronAPI?.onThemeChanged) return;
    return window.electronAPI.onThemeChanged(() => {
      const stored = localStorage.getItem('natively_overlay_opacity');
      if (!stored) {
        setOverlayOpacity(getDefaultOverlayOpacity());
      }
    });
  }, [isOverlayWindow]);

  useEffect(() => {
    const handleStorage = () => setMeetingInterfaceThemeState(getMeetingInterfaceTheme());
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Listen for open-research-panel events (from ProfileIntelligenceSettings quick action)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ companyName: string }>).detail;
      setResearchInitialName(detail?.companyName ?? '');
      setIsResearchPanelOpen(true);
    };
    window.addEventListener('open-research-panel', handler);
    return () => window.removeEventListener('open-research-panel', handler);
  }, []);


  // Handlers
  const handleReindex = async () => {
    if (window.electronAPI?.reindexIncompatibleMeetings) {
      setIncompatibleWarning(null);
      await window.electronAPI.reindexIncompatibleMeetings();
    }
  };

  const handleStartMeeting = async (): Promise<MeetingStartResult> => {
    try {
      localStorage.setItem('natively_last_meeting_start', Date.now().toString());
      const inputDeviceId = localStorage.getItem('preferredInputDeviceId');
      let outputDeviceId = localStorage.getItem('preferredOutputDeviceId');
      // SCK is a macOS-only backend (ScreenCaptureKit + CoreAudio Process Tap
      // live in the Rust speaker module under #[cfg(target_os = "macos")]).
      // F-003 hid the toggle UI on Windows, but the localStorage key can be
      // present on a Windows machine via cross-OS sync or restored backup —
      // routing "sck" as an outputDeviceId then hands the Windows speaker
      // module an unknown WASAPI device id and silently breaks system audio.
      // Defense-in-depth: also require isMac at the consumer.
      const useExperimentalSck = isMac && localStorage.getItem('useExperimentalSckBackend') === 'true';

      // Override output device ID to force SCK if experimental mode is enabled
      // Default to CoreAudio unless experimental is enabled
      if (useExperimentalSck) {
        console.log("[App] Using ScreenCaptureKit backend (Experimental).");
        outputDeviceId = "sck";
      } else if (isMac) {
        console.log("[App] Using CoreAudio backend (Default).");
      }

      const meetingRetention = await window.electronAPI.getMeetingRetention?.().catch(() => 'forever');
      const result = await window.electronAPI.startMeeting({
        audio: { inputDeviceId, outputDeviceId },
        doNotPersist: meetingRetention === 'never'
      });
      if (result.success) {
        analytics.trackMeetingStarted();
        // Window swap happens inside main's startMeeting() now (before the
        // meeting-state broadcast) to avoid a blue→green CTA flash on the
        // launcher. No follow-up setWindowMode IPC needed here.
        return result;
      } else {
        console.error("Failed to start meeting:", result.error);
        return result;
      }
    } catch (err) {
      console.error("Failed to start meeting:", err);
      return { success: false, errorCode: 'network_error' };
    }
  };

  const handleEndMeeting = () => {
    console.log("[App.tsx] handleEndMeeting triggered");
    analytics.trackMeetingEnded();

    // Local bookkeeping that does not depend on the main process.
    const startStr = localStorage.getItem('natively_last_meeting_start');
    if (startStr) {
      const duration = Date.now() - parseInt(startStr, 10);
      const threshold = import.meta.env.DEV ? 10000 : 180000;
      if (duration >= threshold) {
        localStorage.setItem('natively_show_profile_toaster', 'true');
      }
      localStorage.removeItem('natively_last_meeting_start');
    }

    // Fire-and-forget: main's endMeeting() handler now performs the
    // launcher swap synchronously at the top, BEFORE any blocking audio
    // teardown. Awaiting here would stall the overlay's React render
    // loop for the IPC round-trip while libuv-blocking setImmediate
    // native stops fire on the main process — which is the lag the user
    // was seeing. The launcher window receives a 'meetings-updated'
    // event after the BG teardown so its list refreshes on its own.
    window.electronAPI.endMeeting().catch(err => {
      console.error("Failed to end meeting:", err);
      // Belt-and-suspenders: if the IPC itself rejected, the swap may
      // not have happened — request it manually so the user isn't
      // stranded on a dead overlay.
      window.electronAPI.setWindowMode('launcher');
    });
  };

  // Origin is resolved before the welcome page or legacy launcher can mount.
  if ((isLauncherWindow || isDefault) && onboarding.status === 'loading') return AppFallback;
  if ((isLauncherWindow || isDefault) && onboarding.status === 'error' && !onboarding.snapshot) return (
    <div className="flex h-full items-center justify-center bg-bg-primary p-8 text-text-primary no-drag"><div className="space-y-4" role="alert">
      <p>{onboarding.error}</p><button className="rounded-lg border border-border-muted px-4 py-2" onClick={onboarding.retry}>重试</button>
    </div></div>
  );

  // Render Logic
  if (isSettingsWindow) {
    return (
      <ErrorBoundary context="SettingsPopup">
        <React.Suspense fallback={AppFallback}>
          <div className="h-full min-h-0 w-full">
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <SettingsPopup />
                <ToastViewport />
              </ToastProvider>
            </QueryClientProvider>
          </div>
        </React.Suspense>
      </ErrorBoundary>
    );
  }

  if (isModelSelectorWindow) {
    return (
      <ErrorBoundary context="ModelSelector">
        <React.Suspense fallback={AppFallback}>
          <div className="h-full min-h-0 w-full overflow-hidden">
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <ModelSelectorWindow />
                <ToastViewport />
              </ToastProvider>
            </QueryClientProvider>
          </div>
        </React.Suspense>
      </ErrorBoundary>
    );
  }

  // --- OVERLAY WINDOW (Meeting Interface) ---
  if (isOverlayWindow) {
    return (
      <ErrorBoundary context="Overlay">
        <React.Suspense fallback={AppFallback}>
          <div className="w-full relative max-h-screen overflow-y-auto bg-transparent">
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <div
                  style={{
                    ['--overlay-opacity' as '--overlay-opacity']: String(overlayOpacity),
                    transition: 'background-color 75ms ease, border-color 75ms ease, box-shadow 75ms ease'
                  } as React.CSSProperties}
                >
                  <NativelyInterface
                    onEndMeeting={handleEndMeeting}
                    overlayOpacity={overlayOpacity}
                    interfaceTheme={meetingInterfaceTheme}
                    onOpenModes={() => {
                      window.electronAPI?.openModesManager?.();
                    }}
                  />
                </div>
                <ToastViewport />
              </ToastProvider>
            </QueryClientProvider>
          </div>
        </React.Suspense>
      </ErrorBoundary>
    );
  }

  // --- LAUNCHER WINDOW (Default) ---
  // Renders if window=launcher OR no param
  return (
    <ErrorBoundary context="Launcher">
    <React.Suspense fallback={AppFallback}>
    <div className="h-full min-h-0 w-full relative bg-[#000000]">
      <AnimatePresence>
        {showStartup ? (
          <motion.div
            key="startup"
            initial={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 1.1, pointerEvents: "none", transition: { duration: reduceMotion ? 0 : 0.6, ease: "easeInOut" } }}
          >
            <StartupSequence pending={onboarding.pending} error={onboarding.error} onComplete={() => { void onboarding.begin(); }} />
          </motion.div>
        ) : (
          <motion.div
            key="main"
            className="h-full w-full"
            initial={false}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.12, ease: "easeOut" }}
          >
            {/* A cold lazy main must not suspend the welcome's exit lifecycle. */}
            <React.Suspense fallback={AppFallback}>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <div id="launcher-container" className="h-full w-full relative" style={{ display: onboarding.isOpen ? 'none' : undefined }}>
                  <Launcher
                    onStartMeeting={handleStartMeeting}
                    suppressLegacyOnboarding={onboarding.isOpen || onboarding.snapshot?.progress.origin !== 'existing'}
                    onboardingCard={onboarding.error ? <div role="alert" className="rounded-xl border border-amber-500/30 bg-bg-elevated p-3 text-xs text-text-primary">{onboarding.error} <button className="ml-2 underline" onClick={onboarding.retry}>重试</button></div> : onboarding.snapshot ? <OnboardingResumeCard snapshot={onboarding.snapshot} onContinue={() => onboarding.open({ step: onboarding.snapshot?.meeting.recoveryStep })} /> : null}
                    onOpenSettings={(tab = 'general') => openSettingsExclusive(tab)}
                    onOpenProfile={() => openProfileExclusive()}
                    onOpenModes={() => openModesExclusive()}
                    onOpenResearch={() => openResearchExclusive()}
                    onPageChange={setIsLauncherMainView}
                    ollamaPullStatus={ollamaPullStatus}
                    ollamaPullPercent={ollamaPullPercent}
                    ollamaPullMessage={ollamaPullMessage}
                  />
                </div>
                {onboarding.isOpen && !isSettingsOpen && onboarding.snapshot && <OnboardingFlow snapshot={onboarding.snapshot} pending={onboarding.pending} error={onboarding.error}
                  refresh={onboarding.refresh} registerFormGuard={onboarding.registerFormGuard} onStartMeeting={handleStartMeeting}
                  confirmLeave={onboarding.confirmLeave} onResolveLeave={onboarding.resolveLeave} onNavigate={onboarding.navigate} onDefer={onboarding.defer}
                  onOpenSettings={tab => { void onboarding.openSettings(() => openSettingsExclusive(tab)); }} />}
                <SettingsOverlay
                  isOpen={isSettingsOpen}
                  onClose={() => {
                    void onboarding.refresh().then(() => setIsSettingsOpen(false));
                  }}
                  initialTab={settingsInitialTab}
                />
                <ResearchPanel
                  isOpen={isResearchPanelOpen}
                  initialCompanyName={researchInitialName}
                  onClose={() => setIsResearchPanelOpen(false)}
                />
                <AnimatePresence>
                  {isModesOpen && (
                    <motion.div
                      key="modes-panel"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.15 }}
                      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
                      onClick={(e) => { if (e.target === e.currentTarget) setIsModesOpen(false); }}
                    >
                      <motion.div
                        initial={{ opacity: 0, scale: 0.92, y: 18, filter: 'blur(12px)' }}
                        animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
                        exit={{ opacity: 0, scale: 0.96, y: 8, filter: 'blur(8px)' }}
                        transition={{
                          opacity: { duration: 0.32, ease: [0.23, 1, 0.32, 1] },
                          filter: { duration: 0.34, ease: [0.23, 1, 0.32, 1] },
                          scale: { type: 'spring', stiffness: 320, damping: 34, mass: 0.9 },
                          y: { type: 'spring', stiffness: 320, damping: 34, mass: 0.9 },
                        }}
                        style={{
                          willChange: 'transform, opacity, filter',
                          transformOrigin: 'center',
                          boxShadow: '0 30px 80px -20px rgba(0,0,0,0.65), 0 16px 40px -12px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.06)',
                        }}
                        className={`w-[min(920px,calc(100vw-32px))] h-[min(720px,calc(100vh-32px))] max-w-[95vw] max-h-[calc(100vh-32px)] min-h-0 rounded-2xl overflow-hidden border ${
                          isLightTheme
                            ? 'border-black/10 bg-bg-card'
                            : 'border-white/10 bg-bg-card'
                        }`}
                      >
                        <ModesSettings onClose={() => setIsModesOpen(false)} />
                      </motion.div>
                    </motion.div>
                  )}
                </AnimatePresence>
                <AnimatePresence>
                  {isProfileOpen && (
                    <motion.div
                      key="profile-panel"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.15 }}
                      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
                      onClick={(e) => { if (e.target === e.currentTarget) setIsProfileOpen(false); }}
                    >
                      <motion.div
                        initial={{ opacity: 0, scale: 0.92, y: 18, filter: 'blur(12px)' }}
                        animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
                        exit={{ opacity: 0, scale: 0.96, y: 8, filter: 'blur(8px)' }}
                        transition={{
                          opacity: { duration: 0.32, ease: [0.23, 1, 0.32, 1] },
                          filter: { duration: 0.34, ease: [0.23, 1, 0.32, 1] },
                          scale: { type: 'spring', stiffness: 320, damping: 34, mass: 0.9 },
                          y: { type: 'spring', stiffness: 320, damping: 34, mass: 0.9 },
                        }}
                        style={{
                          willChange: 'transform, opacity, filter',
                          transformOrigin: 'center',
                          boxShadow: '0 30px 80px -20px rgba(0,0,0,0.65), 0 16px 40px -12px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.06)',
                        }}
                        className={`w-[min(920px,calc(100vw-32px))] h-[min(720px,calc(100vh-32px))] max-w-[95vw] max-h-[calc(100vh-32px)] min-h-0 rounded-2xl overflow-hidden border ${
                          isLightTheme
                            ? 'border-black/10 bg-bg-card'
                            : 'border-white/10 bg-bg-card'
                        }`}
                      >
                        <ProfileIntelligenceSettings
                          onClose={() => setIsProfileOpen(false)}
                        />
                      </motion.div>
                    </motion.div>
                  )}
                </AnimatePresence>
                <ToastViewport />
              </ToastProvider>
            </QueryClientProvider>
            </React.Suspense>
          </motion.div>
        )}
      </AnimatePresence>


      <AnimatePresence>
        {incompatibleWarning && isDefault && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="fixed bottom-6 right-6 z-50 pointer-events-auto"
          >
            <div className="bg-[#1A1A1A] border border-[#ff3333]/30 shadow-2xl rounded-2xl p-5 max-w-[340px] flex flex-col gap-3">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-[#ff3333] shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-[#E0E0E0] font-medium text-sm">提供商已更改</h3>
                  <p className="text-[#A0A0A0] text-xs mt-1 leading-relaxed">
                    ⚠ {incompatibleWarning.count} meetings used your previous AI provider ({incompatibleWarning.oldProvider}) and won't appear in search results under {incompatibleWarning.newProvider}.
                  </p>
                </div>
              </div>
              <div className="flex gap-2 mt-1 justify-end">
                <button 
                  onClick={() => setIncompatibleWarning(null)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-[#A0A0A0] hover:text-white hover:bg-white/5 transition-colors"
                >
                  Dismiss
                </button>
                <button 
                  onClick={handleReindex}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#ff3333]/10 text-[#ff3333] hover:bg-[#ff3333]/20 transition-colors"
                >
                  Re-index automatically
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <UpdateBanner />

      {/* Permissions toaster — first ever launch */}
      <PermissionsToaster
        isOpen={showPermissionsToaster && !onboarding.isOpen && onboarding.snapshot?.progress.origin === 'existing'}
        onDismiss={() => {
          localStorage.setItem('natively_perms_shown_v1', '1');
          setShowPermissionsToaster(false);
        }}
      />
    </div>
    </React.Suspense>
    </ErrorBoundary>
  )
}

export default App
