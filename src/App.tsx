import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CornerDownLeft,
  Layers,
  Mic,
  MicOff,
  Play,
  Square,
  Trash2,
} from 'lucide-react';
import { OverlayPillBar } from './components/OverlayPillBar';
import { SubtitleDisplay } from './components/SubtitleDisplay';
import { TranscriptPanel } from './components/TranscriptPanel';
import { useLiveCaptioner } from './hooks/useLiveCaptioner';
import type { ConnectionStatus, DisplayMode, SubtitleSize } from './utils/captionEngine';
import { notifyAndroidHostState, parseLaunchFlags } from './utils/nativeBridge';

type StageBackdrop = 'dark' | 'bright' | 'alpha';

const STATUS_DISPLAY: Record<
  ConnectionStatus,
  { label: string; dotClass: string; textClass: string }
> = {
  idle: { label: 'Ready', dotClass: 'bg-slate-500', textClass: 'text-slate-400' },
  connecting: { label: 'Connecting', dotClass: 'bg-amber-400', textClass: 'text-amber-300' },
  listening: { label: 'Listening', dotClass: 'bg-emerald-400', textClass: 'text-emerald-300' },
  reconnecting: { label: 'Reconnecting', dotClass: 'bg-amber-400', textClass: 'text-amber-300' },
  error: { label: 'Error', dotClass: 'bg-red-500', textClass: 'text-red-400' },
};

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function readStoredPreference<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const val = window.localStorage.getItem(key) as T | null;
    if (val && allowed.includes(val)) return val;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export default function App() {
  const launchFlags = useMemo(() => parseLaunchFlags(window.location.search), []);

  const [displayMode, setDisplayMode] = useState<DisplayMode>(() =>
    readStoredPreference('subline_display_mode', ['bilingual', 'vi', 'en'] as const, 'bilingual'),
  );
  const [subtitleSize, setSubtitleSize] = useState<SubtitleSize>(() =>
    readStoredPreference('subline_subtitle_size', ['compact', 'standard', 'large'] as const, 'standard'),
  );
  const [stageBackdrop, setStageBackdrop] = useState<StageBackdrop>('dark');
  const [overlayMode, setOverlayMode] = useState(() => launchFlags.overlay);
  const autostartFiredRef = useRef(false);

  const {
    status,
    errorMessage,
    audioLevel,
    sessionSeconds,
    reconnectCount,
    captionState,
    isSimulating,
    startListening,
    stopListening,
    breakSentence,
    clearAll,
    startSimulation,
    stopSimulation,
  } = useLiveCaptioner();

  const isStreaming =
    status === 'listening' || status === 'connecting' || status === 'reconnecting';

  useEffect(() => {
    try {
      window.localStorage.setItem('subline_display_mode', displayMode);
      window.localStorage.setItem('subline_subtitle_size', subtitleSize);
    } catch {
      // ignore
    }
  }, [displayMode, subtitleSize]);

  // Notify native Android host (if running inside Kotlin WebView) of live state changes
  useEffect(() => {
    notifyAndroidHostState(status, displayMode);
  }, [status, displayMode]);

  // Optional autostart when launched by the Android Quick Settings tile or ?autostart=1
  useEffect(() => {
    if (launchFlags.autostart && !autostartFiredRef.current) {
      autostartFiredRef.current = true;
      void startListening();
    }
  }, [launchFlags.autostart, startListening]);

  // Ensure document root & body stay strictly transparent in Overlay Mode
  useEffect(() => {
    if (overlayMode) {
      document.documentElement.style.backgroundColor = 'transparent';
      document.body.style.backgroundColor = 'transparent';
    } else {
      document.documentElement.style.backgroundColor = '#0B0E14';
      document.body.style.backgroundColor = '#0B0E14';
    }
    return () => {
      document.documentElement.style.backgroundColor = '';
      document.body.style.backgroundColor = '';
    };
  }, [overlayMode]);

  const handleToggleMic = useCallback(() => {
    if (isStreaming) {
      stopListening();
    } else {
      void startListening();
    }
  }, [isStreaming, startListening, stopListening]);

  const handleCycleDisplayMode = useCallback(() => {
    setDisplayMode((prev) =>
      prev === 'bilingual' ? 'vi' : prev === 'vi' ? 'en' : 'bilingual',
    );
  }, []);

  // Register JS bridge so the native Android touchable floating pill bar can drive
  // the touch-through transparent subtitle WebView seamlessly
  useEffect(() => {
    window.SublineNativeBridge = {
      toggleMic: handleToggleMic,
      startListening: () => {
        void startListening();
      },
      stopListening,
      cycleDisplayMode: handleCycleDisplayMode,
      setDisplayMode: (mode: DisplayMode) => {
        if (mode === 'bilingual' || mode === 'vi' || mode === 'en') {
          setDisplayMode(mode);
        }
      },
      setSubtitleSize: (size: SubtitleSize) => {
        if (size === 'compact' || size === 'standard' || size === 'large') {
          setSubtitleSize(size);
        }
      },
      breakSentence,
      clear: () => clearAll(false),
      startSimulation,
      stopSimulation,
    };

    return () => {
      delete window.SublineNativeBridge;
    };
  }, [
    breakSentence,
    clearAll,
    handleCycleDisplayMode,
    handleToggleMic,
    startListening,
    startSimulation,
    stopListening,
    stopSimulation,
  ]);

  // Keyboard shortcuts for hands-free broadcast control
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.key === 'Escape' && overlayMode) {
        event.preventDefault();
        setOverlayMode(false);
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === 'o' || event.key === 'O') {
        event.preventDefault();
        setOverlayMode((prev) => !prev);
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        breakSentence();
      } else if (event.key === 'c' || event.key === 'C') {
        event.preventDefault();
        clearAll(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [breakSentence, clearAll, overlayMode]);

  // Transparent Overlay Mode: zero opaque chrome, floating pill bar + outlined lower-third subtitles
  if (overlayMode) {
    return (
      <div
        data-testid="app-shell"
        data-mode="overlay"
        data-native-host={launchFlags.nativeHost ? 'true' : 'false'}
        className="min-h-screen w-full bg-transparent overflow-hidden"
      >
        {!launchFlags.nativeHost && (
          <OverlayPillBar
            status={status}
            displayMode={displayMode}
            onCycleDisplayMode={handleCycleDisplayMode}
            onToggleMic={handleToggleMic}
            onBreakSentence={breakSentence}
            onClear={() => clearAll(false)}
            onExitOverlay={() => {
              if (window.AndroidSubline?.requestExitOverlay) {
                window.AndroidSubline.requestExitOverlay();
              } else {
                setOverlayMode(false);
              }
            }}
          />
        )}

        <SubtitleDisplay
          captionState={captionState}
          displayMode={displayMode}
          subtitleSize={subtitleSize}
          overlayMode={true}
          isListening={status === 'listening'}
          isSimulating={isSimulating}
        />
      </div>
    );
  }

  const statusMeta = STATUS_DISPLAY[status];
  const meterBars = [0.18, 0.34, 0.5, 0.66, 0.82];

  return (
    <div
      data-testid="app-shell"
      data-mode="studio"
      className="min-h-screen flex flex-col bg-[#0B0E14] text-slate-100"
    >
      {/* Top Bar: Clean 3-Zone Broadcast Studio Contract */}
      <header className="h-16 shrink-0 flex items-center justify-between gap-6 px-5 sm:px-7 border-b border-white/[0.08] bg-[#0B0E14]">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="/"
          onClick={(e) => e.preventDefault()}
          className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          Subline
        </a>

        {/* Zone 2: Unboxed Live Connection Telemetry */}
        <div
          data-testid="connection-status"
          className="hidden sm:flex items-center gap-3 text-xs font-medium whitespace-nowrap"
        >
          <span className={`inline-flex items-center gap-2 ${statusMeta.textClass}`}>
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${statusMeta.dotClass} ${
                status === 'listening' ? 'animate-pulse' : ''
              }`}
            />
            <span>{statusMeta.label}</span>
          </span>

          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>

          <span className="font-mono text-slate-400 tabular-nums">
            {isStreaming ? formatDuration(sessionSeconds) : '16kHz PCM'}
          </span>

          {/* Subtle real-time mic activity bars */}
          <div
            aria-label="Microphone audio level"
            className="flex items-end gap-0.5 h-3.5 pl-1"
          >
            {meterBars.map((threshold, idx) => {
              const active = (isStreaming || isSimulating) && audioLevel >= threshold;
              return (
                <span
                  key={idx}
                  className={`w-1 rounded-xs transition-colors duration-75 ${
                    active ? 'bg-emerald-400' : 'bg-slate-700'
                  }`}
                  style={{ height: `${40 + idx * 15}%` }}
                />
              );
            })}
          </div>
        </div>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleToggleMic}
            className={`inline-flex items-center gap-2 h-10 px-4 rounded-lg text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 ${
              isStreaming
                ? 'bg-red-600 hover:bg-red-500 text-white'
                : 'bg-blue-600 hover:bg-blue-500 text-white'
            }`}
          >
            {isStreaming ? (
              <>
                <MicOff className="h-4 w-4" aria-hidden="true" />
                <span>Stop Listening</span>
              </>
            ) : (
              <>
                <Mic className="h-4 w-4" aria-hidden="true" />
                <span>Start Listening</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        <main className="flex-1 flex flex-col min-w-0 px-5 sm:px-7 py-6 gap-5">
          {/* Error Banner when Mic or Gemini Live fails */}
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start justify-between gap-4 rounded-lg border border-red-500/30 bg-red-950/40 px-4 py-3 text-sm text-red-200"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => void startListening()}
                className="text-xs font-semibold text-white bg-red-600 hover:bg-red-500 rounded-md px-3 py-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Live Caption Monitor Stage */}
          <section
            aria-label="Live subtitle monitor"
            className={`relative flex-1 min-h-[340px] sm:min-h-[420px] rounded-xl border border-white/[0.08] overflow-hidden flex flex-col justify-between transition-colors duration-200 ${
              stageBackdrop === 'bright'
                ? 'bg-gradient-to-br from-slate-100 via-zinc-200 to-slate-300'
                : stageBackdrop === 'alpha'
                  ? 'alpha-checkerboard'
                  : 'bg-gradient-to-b from-[#111621] to-[#0D111A]'
            }`}
          >
            {/* Stage Top Bar: Backdrop legibility test switcher + mobile status */}
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-2 text-xs">
                <span
                  className={`font-medium ${
                    stageBackdrop === 'bright' ? 'text-slate-700' : 'text-slate-400'
                  }`}
                >
                  Lower-Third Monitor
                </span>
                <span
                  className={`sm:hidden inline-flex items-center gap-1.5 font-medium ${statusMeta.textClass}`}
                >
                  <span aria-hidden="true">·</span>
                  <span>{statusMeta.label}</span>
                </span>
              </div>

              <div
                role="group"
                aria-label="Stage backdrop preview"
                className={`flex items-center gap-1 p-0.5 rounded-lg border text-xs ${
                  stageBackdrop === 'bright'
                    ? 'bg-black/10 border-black/10'
                    : 'bg-black/30 border-white/[0.08]'
                }`}
              >
                {(
                  [
                    { id: 'dark', label: 'Dark' },
                    { id: 'bright', label: 'Bright' },
                    { id: 'alpha', label: 'Alpha' },
                  ] as const
                ).map((item) => {
                  const active = stageBackdrop === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setStageBackdrop(item.id)}
                      className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-800 text-white'
                          : stageBackdrop === 'bright'
                            ? 'text-slate-700 hover:text-slate-950'
                            : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active 2-Line Bilingual Subtitle Viewport */}
            <SubtitleDisplay
              captionState={captionState}
              displayMode={displayMode}
              subtitleSize={subtitleSize}
              overlayMode={false}
              stageBackdrop={stageBackdrop}
              isListening={status === 'listening'}
              isSimulating={isSimulating}
            />
          </section>

          {/* Workspace Control Toolbar */}
          <section
            aria-label="Caption controls"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#121721] px-4 py-3"
          >
            {/* Left group: Language Display Mode + Size */}
            <div className="flex flex-wrap items-center gap-3">
              {/* EN + VI / VI Only / EN Only */}
              <div
                role="group"
                aria-label="Subtitle language display"
                className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0E14] border border-white/[0.06]"
              >
                {(
                  [
                    { id: 'bilingual', label: 'EN + VI' },
                    { id: 'vi', label: 'VI Only' },
                    { id: 'en', label: 'EN Only' },
                  ] as const
                ).map((mode) => {
                  const active = displayMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDisplayMode(mode.id)}
                      className={`h-9 px-3 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400 ${
                        active
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {mode.label}
                    </button>
                  );
                })}
              </div>

              {/* Font Scale */}
              <div
                role="group"
                aria-label="Subtitle text size"
                className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0E14] border border-white/[0.06]"
              >
                {(
                  [
                    { id: 'compact', label: 'Compact' },
                    { id: 'standard', label: 'Standard' },
                    { id: 'large', label: 'Large' },
                  ] as const
                ).map((size) => {
                  const active = subtitleSize === size.id;
                  return (
                    <button
                      key={size.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSubtitleSize(size.id)}
                      className={`h-9 px-2.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400 ${
                        active
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {size.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right group: Break Sentence, Clear, Test Captions, Overlay Mode */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={breakSentence}
                title="Finalize active clause and start a new line (N)"
                className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-white/[0.1] bg-[#181F2C] hover:bg-[#20293A] text-xs font-semibold text-slate-100 whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400"
              >
                <CornerDownLeft className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
                <span>Break Sentence</span>
              </button>

              <button
                type="button"
                onClick={() => clearAll(false)}
                title="Clear active subtitle lines (C)"
                className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-white/[0.1] bg-[#181F2C] hover:bg-[#20293A] text-xs font-semibold text-slate-100 whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400"
              >
                <Trash2 className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
                <span>Clear</span>
              </button>

              <button
                type="button"
                onClick={isSimulating ? stopSimulation : startSimulation}
                title="Preview live interim draft and finalized EN/VI caption flow"
                className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-white/[0.1] bg-[#181F2C] hover:bg-[#20293A] text-xs font-semibold text-slate-100 whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400"
              >
                {isSimulating ? (
                  <>
                    <Square className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                    <span>Stop Preview</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    <span>Test Captions</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setOverlayMode(true)}
                title="Switch to transparent video overlay mode (O)"
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg border border-blue-500/40 bg-blue-600/15 hover:bg-blue-600/25 text-xs font-semibold text-blue-200 whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400"
              >
                <Layers className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
                <span>Overlay Mode</span>
              </button>
            </div>
          </section>

          {/* Subtle keyboard shortcut legend (unboxed metadata) */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-500">
            <span>
              Shortcuts: <span className="font-mono text-slate-400">O</span> Overlay Mode ·{' '}
              <span className="font-mono text-slate-400">N</span> Break Sentence ·{' '}
              <span className="font-mono text-slate-400">C</span> Clear
            </span>
            <span>Max 2 lines per language · Text-only Gemini Live output</span>
          </div>
        </main>

        {/* Right Panel: Context Continuity + Rolling Transcript */}
        <TranscriptPanel
          history={captionState.history}
          reconnectCount={reconnectCount}
          onClearHistory={() => clearAll(true)}
        />
      </div>
    </div>
  );
}
