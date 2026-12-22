export type DisplayMode = 'bilingual' | 'vi' | 'en';
export type SubtitleSize = 'compact' | 'standard' | 'large';
export type ConnectionStatus = 'idle' | 'connecting' | 'listening' | 'reconnecting' | 'error';

export interface TranscriptEntry {
  id: string;
  en: string;
  vi: string;
  timestamp: number;
}

export interface SubtitleToken {
  text: string;
  isInterim: boolean;
}

export interface CaptionState {
  /** Finalized English source text for the current active display window */
  activeEnFinalized: string;
  /** Finalized English text not yet paired with an archived transcript entry */
  unarchivedEn: string;
  /** Live draft English speech (interimInputTranscription) */
  activeEnInterim: string;
  /** Finalized Vietnamese translation for the current active display window */
  activeViFinalized: string;
  /** Live streaming Vietnamese draft translation before sentence/turn completion */
  activeViInterim: string;
  /** Completed sentence/clause entries for the Transcript panel & reconnect continuity */
  history: TranscriptEntry[];
  /** Counter for deterministic IDs */
  nextId: number;
}

export const MAX_ACTIVE_LINES = 2;
export const MAX_HISTORY_ENTRIES = 120;

export function createInitialCaptionState(): CaptionState {
  return {
    activeEnFinalized: '',
    unarchivedEn: '',
    activeEnInterim: '',
    activeViFinalized: '',
    activeViInterim: '',
    history: [],
    nextId: 1,
  };
}

export function getLineCharBudget(size: SubtitleSize): number {
  switch (size) {
    case 'compact':
      return 60;
    case 'large':
      return 40;
    case 'standard':
    default:
      return 48;
  }
}

/**
 * Joins two transcript fragments with clean punctuation-aware spacing.
 */
export function smartJoinText(existing: string, incoming: string): string {
  const left = existing.trim();
  const right = incoming.trim();
  if (!left) return right;
  if (!right) return left;

  // Don't insert a leading space before closing punctuation
  if (/^[,.;:!?…)\]]/.test(right)) {
    return `${left}${right}`;
  }
  return `${left} ${right}`;
}

/**
 * Normalizes whitespace and trims redundant spaces around punctuation.
 */
export function normalizeCaptionText(text: string): string {
  return text
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?…])/g, '$1')
    .trim();
}

/**
 * Splits a long string into compact visual lines, preferring sentence endings
 * (. ! ? …) and clause breaks (, ; : —) before falling back to word boundaries.
 * Returns at most `maxLines` lines from the tail of the stream, preserving whether
 * each token is finalized (crisp bold) or interim (muted italic gray).
 */
export function segmentSubtitleLines(
  finalizedText: string,
  interimText: string,
  maxCharsPerLine: number = 62,
  maxLines: number = MAX_ACTIVE_LINES,
): SubtitleToken[][] {
  const cleanFinal = normalizeCaptionText(finalizedText);
  const cleanInterim = normalizeCaptionText(interimText);

  if (!cleanFinal && !cleanInterim) {
    return [];
  }

  interface WordUnit {
    text: string;
    isInterim: boolean;
    sentenceBreakAfter: boolean;
    clauseBreakAfter: boolean;
  }

  const units: WordUnit[] = [];

  const pushWords = (source: string, isInterim: boolean) => {
    if (!source) return;
    const words = source.split(' ');
    for (const word of words) {
      if (!word) continue;
      units.push({
        text: word,
        isInterim,
        sentenceBreakAfter: /[.!?…]["”’)\]]*$/.test(word),
        clauseBreakAfter: /[,;:—–]["”’)\]]*$/.test(word),
      });
    }
  };

  pushWords(cleanFinal, false);
  pushWords(cleanInterim, true);

  if (units.length === 0) return [];

  const rawLines: WordUnit[][] = [];
  let currentLine: WordUnit[] = [];
  let currentLen = 0;

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const addedLen = currentLine.length === 0 ? unit.text.length : unit.text.length + 1;

    if (currentLine.length > 0 && currentLen + addedLen > maxCharsPerLine) {
      // Look back slightly to see if a recent clause/sentence boundary makes a cleaner break
      let splitIdx = -1;
      for (let j = currentLine.length - 1; j >= Math.max(0, currentLine.length - 4); j--) {
        if (currentLine[j].sentenceBreakAfter || currentLine[j].clauseBreakAfter) {
          splitIdx = j + 1;
          break;
        }
      }

      if (splitIdx > 0 && splitIdx < currentLine.length) {
        rawLines.push(currentLine.slice(0, splitIdx));
        const carried = currentLine.slice(splitIdx);
        currentLine = [...carried, unit];
        currentLen = currentLine.reduce((acc, w, idx) => acc + w.text.length + (idx > 0 ? 1 : 0), 0);
      } else {
        rawLines.push(currentLine);
        currentLine = [unit];
        currentLen = unit.text.length;
      }
    } else {
      currentLine.push(unit);
      currentLen += addedLen;
    }

    // Break cleanly after a sentence ending if the line is already reasonably filled
    const hasMoreUnits = i < units.length - 1;
    if (hasMoreUnits && unit.sentenceBreakAfter && currentLen >= Math.floor(maxCharsPerLine * 0.55)) {
      rawLines.push(currentLine);
      currentLine = [];
      currentLen = 0;
    }
  }

  if (currentLine.length > 0) {
    rawLines.push(currentLine);
  }

  // Strictly keep only the most recent `maxLines` (2) lines
  const visibleLines = rawLines.slice(-maxLines);

  // Merge adjacent words of the same interim/finalized status into clean runs
  return visibleLines.map((lineUnits) => {
    const merged: SubtitleToken[] = [];
    for (const unit of lineUnits) {
      const last = merged[merged.length - 1];
      if (last && last.isInterim === unit.isInterim) {
        last.text = `${last.text} ${unit.text}`;
      } else {
        merged.push({
          text: merged.length > 0 ? ` ${unit.text}` : unit.text,
          isInterim: unit.isInterim,
        });
      }
    }
    return merged;
  });
}

/**
 * Keeps rolling active finalized text bounded so old sentences roll off cleanly
 * once more than ~2 sentences or ~220 characters accumulate.
 */
function trimRollingActiveBuffer(text: string, maxChars: number = 175): string {
  const clean = normalizeCaptionText(text);
  if (clean.length <= maxChars) return clean;

  // Prefer keeping the latest 1–2 sentences within maxChars
  const sentences = splitIntoSentences(clean);
  if (sentences.length > 1) {
    let kept = sentences[sentences.length - 1];
    for (let i = sentences.length - 2; i >= 0; i--) {
      const candidate = `${sentences[i]} ${kept}`;
      if (candidate.length <= maxChars) {
        kept = candidate;
      } else {
        break;
      }
    }
    if (kept.length <= maxChars) {
      return kept;
    }
  }

  // Fallback: keep trailing words within maxChars
  const words = clean.split(' ');
  const keptWords: string[] = [];
  let len = 0;
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i];
    const add = keptWords.length === 0 ? w.length : w.length + 1;
    if (len + add > maxChars && keptWords.length > 0) break;
    keptWords.unshift(w);
    len += add;
  }
  return keptWords.join(' ');
}

/**
 * Splits a block of text into finalized sentences.
 */
export function splitIntoSentences(text: string): string[] {
  const clean = normalizeCaptionText(text);
  if (!clean) return [];
  const matches = clean.match(/[^.!?…]+(?:[.!?…]+["”’)\]]*|$)/g);
  if (!matches) return [clean];
  return matches.map((s) => s.trim()).filter(Boolean);
}

/**
 * Handles live draft English/source speech (`interimInputTranscription`).
 */
export function applyInterimInput(state: CaptionState, draftText: string): CaptionState {
  const clean = normalizeCaptionText(draftText);
  return {
    ...state,
    activeEnInterim: clean,
  };
}

/**
 * Handles finalized English/source speech (`inputTranscription`).
 * Replaces the active interim draft cleanly with finalized text.
 */
export function applyFinalizedInput(state: CaptionState, finalizedChunk: string): CaptionState {
  const clean = normalizeCaptionText(finalizedChunk);
  if (!clean) {
    return {
      ...state,
      activeEnInterim: '',
    };
  }

  // Avoid echoing identical finalized text twice if the API sends cumulative fragments
  const current = state.activeEnFinalized;
  let merged: string;
  let deltaForUnarchived = clean;
  if (current && clean.toLowerCase().startsWith(current.toLowerCase())) {
    merged = clean;
    deltaForUnarchived = clean.slice(current.length).trim();
  } else if (current && current.toLowerCase().endsWith(clean.toLowerCase())) {
    merged = current;
    deltaForUnarchived = '';
  } else {
    merged = smartJoinText(current, clean);
  }

  const nextUnarchived = deltaForUnarchived
    ? smartJoinText(state.unarchivedEn, deltaForUnarchived)
    : state.unarchivedEn;

  return {
    ...state,
    activeEnFinalized: trimRollingActiveBuffer(merged),
    unarchivedEn: nextUnarchived,
    activeEnInterim: '',
  };
}

/**
 * Handles streaming Vietnamese translation deltas from Gemini Live modelTurn text
 * (or outputTranscription fallback).
 * Live streaming tokens render in muted italic gray (`activeViInterim`) and
 * automatically promote completed sentences (ending in . ! ? … or newline) into
 * crisp bold finalized text (`activeViFinalized`) in real time!
 */
export function applyTranslationDelta(
  state: CaptionState,
  deltaText: string,
  now: number = Date.now(),
): CaptionState {
  if (!deltaText) return state;

  // Preserve leading space semantics inside streaming token concatenation
  const rawCombined = state.activeViInterim + deltaText;

  // Check if a sentence boundary or explicit newline completed inside the stream
  const hasExplicitNewline = rawCombined.includes('\n');
  const sentenceBoundaryMatch = rawCombined.match(/^(.*[.!?…]["”’)\]]*)(\s+.*)?$/s);

  if (hasExplicitNewline) {
    const parts = rawCombined.split(/\r?\n/);
    const completedPart = normalizeCaptionText(parts.slice(0, -1).join(' '));
    const remainingDraft = parts[parts.length - 1].replace(/^\s+/, '');

    if (!completedPart) {
      return {
        ...state,
        activeViInterim: remainingDraft,
      };
    }

    const updatedFinalized = trimRollingActiveBuffer(
      smartJoinText(state.activeViFinalized, completedPart),
    );
    const nextHistory = appendHistoryIfMeaningful(
      state.history,
      state.nextId,
      state.unarchivedEn,
      completedPart,
      now,
    );

    return {
      ...state,
      activeViFinalized: updatedFinalized,
      activeViInterim: remainingDraft,
      unarchivedEn: '',
      history: nextHistory.history,
      nextId: nextHistory.nextId,
    };
  }

  if (sentenceBoundaryMatch && sentenceBoundaryMatch[1]) {
    const completedSentence = normalizeCaptionText(sentenceBoundaryMatch[1]);
    const trailingDraft = (sentenceBoundaryMatch[2] ?? '').replace(/^\s+/, '');

    if (completedSentence.length >= 2) {
      const updatedFinalized = trimRollingActiveBuffer(
        smartJoinText(state.activeViFinalized, completedSentence),
      );
      const nextHistory = appendHistoryIfMeaningful(
        state.history,
        state.nextId,
        state.unarchivedEn,
        completedSentence,
        now,
      );

      return {
        ...state,
        activeViFinalized: updatedFinalized,
        activeViInterim: trailingDraft,
        unarchivedEn: '',
        history: nextHistory.history,
        nextId: nextHistory.nextId,
      };
    }
  }

  return {
    ...state,
    activeViInterim: rawCombined.replace(/^\s+/, ''),
  };
}

/**
 * Handles turnComplete / generationComplete from Gemini Live:
 * promotes any remaining Vietnamese draft into crisp bold finalized text
 * and archives the completed entry for Transcript & reconnect continuity.
 */
export function applyTranslationTurnComplete(
  state: CaptionState,
  now: number = Date.now(),
): CaptionState {
  const pendingVi = normalizeCaptionText(state.activeViInterim);
  const pendingEn = normalizeCaptionText(state.activeEnInterim);

  const nextEnFinal = pendingEn
    ? trimRollingActiveBuffer(smartJoinText(state.activeEnFinalized, pendingEn))
    : state.activeEnFinalized;

  const nextUnarchivedEn = pendingEn
    ? smartJoinText(state.unarchivedEn, pendingEn)
    : state.unarchivedEn;

  const nextViFinal = pendingVi
    ? trimRollingActiveBuffer(smartJoinText(state.activeViFinalized, pendingVi))
    : state.activeViFinalized;

  let history = state.history;
  let nextId = state.nextId;
  let remainingUnarchivedEn = nextUnarchivedEn;

  if (pendingVi) {
    const res = appendHistoryIfMeaningful(history, nextId, nextUnarchivedEn, pendingVi, now);
    history = res.history;
    nextId = res.nextId;
    remainingUnarchivedEn = '';
  } else if (nextUnarchivedEn && history.length > 0) {
    // Backfill English source on the latest entry if EN finalized slightly after VI
    const last = history[history.length - 1];
    if (!last.en) {
      history = [
        ...history.slice(0, -1),
        { ...last, en: nextUnarchivedEn },
      ];
      remainingUnarchivedEn = '';
    }
  }

  return {
    ...state,
    activeEnFinalized: nextEnFinal,
    unarchivedEn: remainingUnarchivedEn,
    activeEnInterim: '',
    activeViFinalized: nextViFinal,
    activeViInterim: '',
    history,
    nextId,
  };
}

/**
 * Manual "Break Sentence / New Line" action:
 * Finalizes any active text into history and starts a fresh empty active subtitle stage.
 */
export function manualBreakSentence(
  state: CaptionState,
  now: number = Date.now(),
): CaptionState {
  const fullEn = normalizeCaptionText(smartJoinText(state.unarchivedEn, state.activeEnInterim));
  const fullVi = normalizeCaptionText(state.activeViInterim);

  let history = state.history;
  let nextId = state.nextId;

  if (fullEn || fullVi) {
    const last = history[history.length - 1];
    const isDuplicate =
      last &&
      normalizeCaptionText(last.vi) === fullVi &&
      normalizeCaptionText(last.en) === fullEn;

    if (!isDuplicate) {
      history = [
        ...history,
        {
          id: `cap-${nextId}`,
          en: fullEn,
          vi: fullVi,
          timestamp: now,
        },
      ].slice(-MAX_HISTORY_ENTRIES);
      nextId += 1;
    }
  }

  return {
    ...state,
    activeEnFinalized: '',
    unarchivedEn: '',
    activeEnInterim: '',
    activeViFinalized: '',
    activeViInterim: '',
    history,
    nextId,
  };
}

/**
 * Clears active captions (and optionally transcript history).
 */
export function clearCaptions(state: CaptionState, clearHistory: boolean = false): CaptionState {
  return {
    ...state,
    activeEnFinalized: '',
    unarchivedEn: '',
    activeEnInterim: '',
    activeViFinalized: '',
    activeViInterim: '',
    history: clearHistory ? [] : state.history,
  };
}

function appendHistoryIfMeaningful(
  history: TranscriptEntry[],
  nextId: number,
  enText: string,
  viSentence: string,
  now: number,
): { history: TranscriptEntry[]; nextId: number } {
  const cleanVi = normalizeCaptionText(viSentence);
  const cleanEn = normalizeCaptionText(enText);
  if (!cleanVi && !cleanEn) {
    return { history, nextId };
  }

  const last = history[history.length - 1];
  if (last && normalizeCaptionText(last.vi) === cleanVi && cleanVi.length > 0) {
    return { history, nextId };
  }

  const updated = [
    ...history,
    {
      id: `cap-${nextId}`,
      en: cleanEn,
      vi: cleanVi,
      timestamp: now,
    },
  ].slice(-MAX_HISTORY_ENTRIES);

  return {
    history: updated,
    nextId: nextId + 1,
  };
}

/**
 * Extracts the last `limit` (default 3) finalized Vietnamese translated sentences
 * to inject into the new Gemini Live session's systemInstruction upon auto-reconnect.
 */
export function getContinuitySentences(
  history: TranscriptEntry[],
  limit: number = 3,
): string[] {
  const allSentences: string[] = [];
  for (const entry of history) {
    if (!entry.vi) continue;
    const sentences = splitIntoSentences(entry.vi);
    for (const s of sentences) {
      if (s.length > 0) {
        allSentences.push(s);
      }
    }
  }
  return allSentences.slice(-limit);
}

/**
 * Builds the strict real-time simultaneous interpreter system instruction,
 * optionally injecting the last 3 finalized translated Vietnamese sentences
 * for seamless context continuity across WebSocket reconnects.
 */
export function buildInterpreterSystemInstruction(
  recentVietnameseSentences: string[] = [],
): string {
  // Keep directive short and direct: gemini-4-live-translate falls back to English
  // on non-English speech (e.g. Chinese) when given long multi-rule system prompts.
  const baseInstruction = 'Translate all spoken audio into natural Vietnamese only. Output only the Vietnamese translation.';

  const cleanedContext = recentVietnameseSentences
    .map((s) => normalizeCaptionText(s))
    .filter(Boolean)
    .slice(-3);

  if (cleanedContext.length === 0) {
    return baseInstruction;
  }

  return `${baseInstruction}\nPrevious Vietnamese context (do not repeat): ${cleanedContext.join(' ')}`;
}
