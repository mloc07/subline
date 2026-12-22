import { CornerDownLeft, Maximize2, Mic, MicOff, Trash2 } from 'lucide-react';
import type { ConnectionStatus, DisplayMode } from '../utils/captionEngine';

interface OverlayPillBarProps {
  status: ConnectionStatus;
  displayMode: DisplayMode;
  onCycleDisplayMode: () => void;
  onToggleMic: () => void;
  onBreakSentence: () => void;
  onClear: () => void;
  onExitOverlay: () => void;
}

const MODE_LABELS: Record<DisplayMode, string> = {
  bilingual: 'EN + VI',
  vi: 'VI Only',
  en: 'EN Only',
};

const STATUS_META: Record<ConnectionStatus, { label: string; dotClass: string }> = {
  idle: { label: 'Ready', dotClass: 'bg-zinc-400' },
  connecting: { label: 'Connecting', dotClass: 'bg-amber-400' },
  listening: { label: 'Listening', dotClass: 'bg-emerald-400' },
  reconnecting: { label: 'Reconnecting', dotClass: 'bg-amber-400' },
  error: { label: 'Error', dotClass: 'bg-red-500' },
};

export function OverlayPillBar({
  status,
  displayMode,
  onCycleDisplayMode,
  onToggleMic,
  onBreakSentence,
  onClear,
  onExitOverlay,
}: OverlayPillBarProps) {
  const isActive = status === 'listening' || status === 'connecting' || status === 'reconnecting';
  const statusInfo = STATUS_META[status];

  return (
    <div
      data-testid="overlay-pill-bar"
      role="toolbar"
      aria-label="Overlay quick controls"
      className="fixed top-4 right-4 z-50 flex items-center gap-1.5 rounded-full bg-zinc-950/75 hover:bg-zinc-950/95 focus-within:bg-zinc-950/95 backdrop-blur-md border border-white/15 px-2.5 py-1.5 shadow-xl transition-opacity duration-200 opacity-80 hover:opacity-100 focus-within:opacity-100"
    >
      {/* Real-time connection status */}
      <div className="flex items-center gap-1.5 pl-1.5 pr-2 text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0">
        <span
          aria-hidden="true"
          className={`h-2 w-2 rounded-full ${statusInfo.dotClass} ${
            status === 'listening' ? 'animate-pulse' : ''
          }`}
        />
        <span>{statusInfo.label}</span>
      </div>

      <div className="h-4 w-px bg-white/15" aria-hidden="true" />

      {/* Mic toggle */}
      <button
        type="button"
        onClick={onToggleMic}
        aria-label={isActive ? 'Stop Listening' : 'Start Listening'}
        title={isActive ? 'Stop Listening' : 'Start Listening'}
        className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400 ${
          isActive
            ? 'bg-red-500/90 text-white hover:bg-red-500'
            : 'bg-blue-600 text-white hover:bg-blue-500'
        }`}
      >
        {isActive ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
      </button>

      {/* Language mode quick cycle */}
      <button
        type="button"
        onClick={onCycleDisplayMode}
        aria-label={`Switch subtitle language (current: ${MODE_LABELS[displayMode]})`}
        title="Cycle display mode: EN+VI / VI Only / EN Only"
        className="h-8 px-2.5 rounded-full text-xs font-semibold text-zinc-100 bg-white/10 hover:bg-white/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400"
      >
        {MODE_LABELS[displayMode]}
      </button>

      {/* Break Sentence */}
      <button
        type="button"
        onClick={onBreakSentence}
        aria-label="Break Sentence"
        title="Break Sentence / New Line (N)"
        className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-200 hover:bg-white/15 hover:text-white transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400"
      >
        <CornerDownLeft className="h-3.5 w-3.5" />
      </button>

      {/* Clear active captions */}
      <button
        type="button"
        onClick={onClear}
        aria-label="Clear Subtitles"
        title="Clear Subtitles (C)"
        className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-200 hover:bg-white/15 hover:text-white transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>

      <div className="h-4 w-px bg-white/15" aria-hidden="true" />

      {/* Exit Overlay */}
      <button
        type="button"
        onClick={onExitOverlay}
        aria-label="Exit Overlay Mode"
        title="Return to Studio View (Esc)"
        className="flex h-8 items-center gap-1.5 px-2.5 rounded-full text-xs font-medium text-zinc-200 hover:bg-white/15 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400"
      >
        <Maximize2 className="h-3.5 w-3.5" />
        <span>Exit Overlay</span>
      </button>
    </div>
  );
}
