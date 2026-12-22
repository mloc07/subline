import { useState } from 'react';
import { Check, Copy, RotateCcw, Trash2 } from 'lucide-react';
import { getContinuitySentences, type TranscriptEntry } from '../utils/captionEngine';

interface TranscriptPanelProps {
  history: TranscriptEntry[];
  reconnectCount: number;
  onClearHistory: () => void;
}

function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function TranscriptPanel({
  history,
  reconnectCount,
  onClearHistory,
}: TranscriptPanelProps) {
  const [copied, setCopied] = useState(false);
  const continuitySentences = getContinuitySentences(history, 3);

  const handleCopyAll = async () => {
    if (history.length === 0) return;
    const text = history
      .map((entry) => {
        const lines: string[] = [];
        if (entry.en) lines.push(`EN: ${entry.en}`);
        if (entry.vi) lines.push(`VI: ${entry.vi}`);
        return lines.join('\n');
      })
      .join('\n\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <aside
      aria-label="Transcript and reconnect continuity"
      className="w-full lg:w-[360px] shrink-0 flex flex-col border-t lg:border-t-0 lg:border-l border-white/[0.08] bg-[#0F131B]"
    >
      {/* Continuity Memory Section */}
      <div className="px-5 py-4 border-b border-white/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">Session Continuity</h2>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 font-mono tabular-nums">
            <RotateCcw className="h-3 w-3 text-slate-500" aria-hidden="true" />
            <span>{reconnectCount}</span>
            <span aria-hidden="true">·</span>
            <span>{continuitySentences.length}/3</span>
          </div>
        </div>
        <p className="mt-1 text-xs text-slate-400 leading-relaxed">
          Last 3 finalized Vietnamese sentences auto-injected into system context on WebSocket reconnect.
        </p>

        {continuitySentences.length > 0 ? (
          <ol
            data-testid="continuity-list"
            className="mt-3 space-y-1.5 text-xs text-slate-300"
            style={{ fontFamily: 'var(--font-subtitle)' }}
          >
            {continuitySentences.map((sentence, idx) => (
              <li key={idx} className="flex items-baseline gap-2 leading-snug">
                <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                  {idx + 1}.
                </span>
                <span className="line-clamp-2 text-slate-200">{sentence}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-3 text-xs text-slate-500 italic">
            Waiting for finalized Vietnamese translations.
          </p>
        )}
      </div>

      {/* Transcript Log Header */}
      <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-white/[0.08]">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <span>Transcript Log</span>
          <span className="text-xs font-mono font-normal text-slate-500 tabular-nums">
            · {history.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleCopyAll}
            disabled={history.length === 0}
            aria-label="Copy transcript"
            className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-slate-300 hover:bg-white/[0.06] hover:text-white disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClearHistory}
            disabled={history.length === 0}
            aria-label="Clear transcript history"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-white/[0.06] hover:text-white disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Transcript Entries */}
      <div
        data-testid="transcript-log"
        className="flex-1 overflow-y-auto divide-y divide-white/[0.06] max-h-[380px] lg:max-h-none"
      >
        {history.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-slate-400">No finalized sentences yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Completed clauses appear here automatically while the lower-third stays compact at 2 lines.
            </p>
          </div>
        ) : (
          [...history].reverse().map((entry) => (
            <div
              key={entry.id}
              className="px-5 py-3.5 hover:bg-white/[0.02] transition-colors"
              style={{ fontFamily: 'var(--font-subtitle)' }}
            >
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 tabular-nums mb-1.5">
                <span>{formatClock(entry.timestamp)}</span>
              </div>
              {entry.en && (
                <p className="text-xs text-slate-400 leading-relaxed mb-1">{entry.en}</p>
              )}
              {entry.vi && (
                <p className="text-sm font-medium text-slate-100 leading-relaxed">{entry.vi}</p>
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
