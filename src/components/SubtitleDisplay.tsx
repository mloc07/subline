import {
  getLineCharBudget,
  segmentSubtitleLines,
  type CaptionState,
  type DisplayMode,
  type SubtitleSize,
  type SubtitleToken,
} from '../utils/captionEngine';

interface SubtitleDisplayProps {
  captionState: CaptionState;
  displayMode: DisplayMode;
  subtitleSize: SubtitleSize;
  overlayMode: boolean;
  stageBackdrop?: 'dark' | 'bright' | 'alpha';
  isListening: boolean;
  isSimulating: boolean;
}

function TokenLine({
  tokens,
  isPrimary,
  overlayMode,
  stageBackdrop,
}: {
  tokens: SubtitleToken[];
  isPrimary: boolean;
  overlayMode: boolean;
  stageBackdrop: 'dark' | 'bright' | 'alpha';
}) {
  const useOutline = overlayMode || stageBackdrop === 'bright' || stageBackdrop === 'alpha';

  return (
    <span className="block">
      {tokens.map((token, idx) => {
        if (token.isInterim) {
          return (
            <span
              key={idx}
              className={`italic font-normal transition-colors duration-150 ${
                useOutline
                  ? 'text-zinc-200/90 subtitle-outline-muted'
                  : 'text-slate-400'
              }`}
            >
              {token.text}
            </span>
          );
        }

        return (
          <span
            key={idx}
            className={`not-italic transition-colors duration-150 ${
              isPrimary ? 'font-bold text-white' : 'font-semibold text-slate-100'
            } ${useOutline ? 'subtitle-outline' : ''}`}
          >
            {token.text}
          </span>
        );
      })}
    </span>
  );
}

export function SubtitleDisplay({
  captionState,
  displayMode,
  subtitleSize,
  overlayMode,
  stageBackdrop = 'dark',
  isListening,
  isSimulating,
}: SubtitleDisplayProps) {
  const charBudget = getLineCharBudget(subtitleSize);

  const enLines = segmentSubtitleLines(
    captionState.activeEnFinalized,
    captionState.activeEnInterim,
    charBudget + 12,
    2,
  );
  const viLines = segmentSubtitleLines(
    captionState.activeViFinalized,
    captionState.activeViInterim,
    charBudget,
    2,
  );

  const showEn = displayMode === 'bilingual' || displayMode === 'en';
  const showVi = displayMode === 'bilingual' || displayMode === 'vi';

  const hasVisibleText =
    (showEn && enLines.length > 0) || (showVi && viLines.length > 0);

  const viSizeClass =
    subtitleSize === 'compact'
      ? 'text-lg sm:text-xl leading-snug'
      : subtitleSize === 'large'
        ? 'text-2xl sm:text-[2rem] leading-tight'
        : 'text-xl sm:text-[1.625rem] leading-snug';

  const enSizeClass =
    subtitleSize === 'compact'
      ? 'text-sm sm:text-base leading-snug'
      : subtitleSize === 'large'
        ? 'text-lg sm:text-xl leading-snug'
        : 'text-base sm:text-lg leading-snug';

  // Transparent Overlay Mode: zero background container, broadcast text-shadow only
  if (overlayMode) {
    return (
      <div
        data-testid="subtitle-stage"
        data-overlay="true"
        aria-live="polite"
        aria-atomic="false"
        className="fixed bottom-8 left-1/2 -translate-x-1/2 w-[min(92vw,960px)] z-40 pointer-events-none text-center px-4 select-none"
        style={{ fontFamily: 'var(--font-subtitle)' }}
      >
        {!hasVisibleText ? (
          <p className="text-sm italic text-zinc-300/80 subtitle-outline-muted">
            {isListening
              ? 'Listening for speech...'
              : 'Overlay active — click Start Mic in the corner bar'}
          </p>
        ) : (
          <div className="space-y-2">
            {showEn && enLines.length > 0 && (
              <div
                data-testid="subtitle-en"
                className={`${enSizeClass} tracking-[0.01em] line-clamp-2`}
              >
                {enLines.map((tokens, i) => (
                  <TokenLine
                    key={`en-${i}`}
                    tokens={tokens}
                    isPrimary={displayMode === 'en'}
                    overlayMode={true}
                    stageBackdrop={stageBackdrop}
                  />
                ))}
              </div>
            )}

            {showVi && viLines.length > 0 && (
              <div
                data-testid="subtitle-vi"
                className={`${viSizeClass} tracking-[0.005em] line-clamp-2`}
              >
                {viLines.map((tokens, i) => (
                  <TokenLine
                    key={`vi-${i}`}
                    tokens={tokens}
                    isPrimary={true}
                    overlayMode={true}
                    stageBackdrop={stageBackdrop}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Studio Mode: Lower-third broadcast monitor framing
  return (
    <div
      data-testid="subtitle-stage"
      data-overlay="false"
      aria-live="polite"
      aria-atomic="false"
      className="w-full max-w-4xl mx-auto px-5 pb-6 pt-4 text-center"
      style={{ fontFamily: 'var(--font-subtitle)' }}
    >
      {!hasVisibleText ? (
        <div
          className={`inline-block rounded-lg px-5 py-3 ${
            stageBackdrop === 'bright'
              ? 'bg-black/65 backdrop-blur-sm text-white/90'
              : 'bg-white/[0.04] border border-white/[0.07] text-slate-400'
          }`}
        >
          <p className="text-sm font-normal">
            {isListening
              ? 'Listening — speak in English to see real-time bilingual captions.'
              : isSimulating
                ? 'Starting caption preview...'
                : 'Start Listening to stream microphone audio, or click Test Captions to preview subtitle layout.'}
          </p>
        </div>
      ) : (
        <div
          className={`inline-block max-w-full rounded-xl px-6 py-4 transition-colors duration-150 ${
            stageBackdrop === 'dark'
              ? 'bg-black/75 border border-white/[0.08] shadow-lg'
              : 'bg-transparent'
          }`}
        >
          <div className="space-y-2.5">
            {showEn && enLines.length > 0 && (
              <div
                data-testid="subtitle-en"
                className={`${enSizeClass} tracking-[0.01em] line-clamp-2`}
              >
                {enLines.map((tokens, i) => (
                  <TokenLine
                    key={`en-${i}`}
                    tokens={tokens}
                    isPrimary={displayMode === 'en'}
                    overlayMode={false}
                    stageBackdrop={stageBackdrop}
                  />
                ))}
              </div>
            )}

            {showVi && viLines.length > 0 && (
              <div
                data-testid="subtitle-vi"
                className={`${viSizeClass} tracking-[0.005em] line-clamp-2`}
              >
                {viLines.map((tokens, i) => (
                  <TokenLine
                    key={`vi-${i}`}
                    tokens={tokens}
                    isPrimary={true}
                    overlayMode={false}
                    stageBackdrop={stageBackdrop}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
