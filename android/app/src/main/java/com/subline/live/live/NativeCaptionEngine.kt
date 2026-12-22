package com.subline.live.live

import android.graphics.Color
import android.graphics.Typeface
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan

data class TranscriptEntry(
    val id: Long,
    val en: String,
    val vi: String,
    val timestampMs: Long,
)

data class CaptionState(
    val activeEnFinalized: String = "",
    val unarchivedEn: String = "",
    val activeEnInterim: String = "",
    val activeViFinalized: String = "",
    val activeViInterim: String = "",
    val history: List<TranscriptEntry> = emptyList(),
    val nextId: Long = 1L,
)

/**
 * Pure Kotlin caption engine matching the Subline web logic:
 * - Interim drafts render muted & italic
 * - Finalized clauses promote automatically to crisp bold
 * - Keeps rolling active text bounded for clean 2-line lower-third subtitles
 * - Preserves last 3 finalized Vietnamese sentences for reconnect continuity
 */
object NativeCaptionEngine {
    private const val MAX_HISTORY_ENTRIES = 120
    private const val MAX_ROLLING_CHARS = 155
    private val PUNCT_START_REGEX = Regex("^[,.;:!?…)\\]]")
    private val SPACE_BEFORE_PUNCT_REGEX = Regex("\\s+([,.;:!?…])")
    private val NEWLINES_REGEX = Regex("\\r?\\n+")
    private val MULTISPACE_REGEX = Regex("\\s+")
    private val SENTENCE_SPLIT_REGEX = Regex("[^.!?…]+(?:[.!?…]+[\"”’)\\]]*|$)")
    private val SENTENCE_BOUNDARY_REGEX = Regex("^(.*[.!?…][\"”’)\\]]*)(\\s+.*)?$", RegexOption.DOT_MATCHES_ALL)

    fun normalize(text: String): String = text
        .replace(NEWLINES_REGEX, " ")
        .replace(MULTISPACE_REGEX, " ")
        .replace(SPACE_BEFORE_PUNCT_REGEX, "$1")
        .trim()

    fun smartJoin(existing: String, incoming: String): String {
        val left = existing.trim()
        val right = incoming.trim()
        if (left.isEmpty()) return right
        if (right.isEmpty()) return left
        return if (PUNCT_START_REGEX.containsMatchIn(right)) "$left$right" else "$left $right"
    }

    fun splitIntoSentences(text: String): List<String> {
        val clean = normalize(text)
        if (clean.isEmpty()) return emptyList()
        return SENTENCE_SPLIT_REGEX.findAll(clean)
            .map { it.value.trim() }
            .filter { it.isNotEmpty() }
            .toList()
    }

    private fun trimRollingBuffer(text: String, maxChars: Int = MAX_ROLLING_CHARS): String {
        val clean = normalize(text)
        if (clean.length <= maxChars) return clean

        val sentences = splitIntoSentences(clean)
        if (sentences.size > 1) {
            var kept = sentences.last()
            for (i in sentences.size - 2 downTo 0) {
                val candidate = "${sentences[i]} $kept"
                if (candidate.length <= maxChars) {
                    kept = candidate
                } else {
                    break
                }
            }
            if (kept.length <= maxChars) return kept
        }

        val words = clean.split(' ')
        val keptWords = ArrayDeque<String>()
        var len = 0
        for (i in words.size - 1 downTo 0) {
            val w = words[i]
            val add = if (keptWords.isEmpty()) w.length else w.length + 1
            if (len + add > maxChars && keptWords.isNotEmpty()) break
            keptWords.addFirst(w)
            len += add
        }
        return keptWords.joinToString(" ")
    }

    fun applyInterimInput(state: CaptionState, draft: String): CaptionState =
        state.copy(activeEnInterim = normalize(draft))

    fun applyFinalizedInput(state: CaptionState, chunk: String): CaptionState {
        val clean = normalize(chunk)
        if (clean.isEmpty()) return state.copy(activeEnInterim = "")

        val current = state.activeEnFinalized
        val merged: String
        val delta: String
        when {
            current.isNotEmpty() && clean.startsWith(current, ignoreCase = true) -> {
                merged = clean
                delta = clean.substring(current.length).trim()
            }
            current.isNotEmpty() && current.endsWith(clean, ignoreCase = true) -> {
                merged = current
                delta = ""
            }
            else -> {
                merged = smartJoin(current, clean)
                delta = clean
            }
        }

        val nextUnarchived = if (delta.isNotEmpty()) smartJoin(state.unarchivedEn, delta) else state.unarchivedEn
        return state.copy(
            activeEnFinalized = trimRollingBuffer(merged),
            unarchivedEn = nextUnarchived,
            activeEnInterim = "",
        )
    }

    private fun appendDeltaWithSpacing(existing: String, delta: String): String {
        if (existing.isEmpty()) return delta
        if (delta.isEmpty()) return existing
        val last = existing.last()
        val first = delta.first()
        val needsSpace = (last == '.' || last == '!' || last == '?' || last == '…' || last == ',' || last == ';' || last == ':') &&
            !first.isWhitespace() && !PUNCT_START_REGEX.containsMatchIn(delta)
        return if (needsSpace) "$existing $delta" else "$existing$delta"
    }

    fun applyTranslationDelta(state: CaptionState, deltaText: String, nowMs: Long = System.currentTimeMillis()): CaptionState {
        if (deltaText.isEmpty()) return state
        val combined = appendDeltaWithSpacing(state.activeViInterim, deltaText)

        if (combined.contains('\n')) {
            val parts = combined.split(NEWLINES_REGEX)
            val completed = normalize(parts.dropLast(1).joinToString(" "))
            val trailing = parts.last().trimStart()
            if (completed.isEmpty()) {
                return state.copy(activeViInterim = trailing)
            }
            val (history, nextId) = appendHistory(state.history, state.nextId, state.unarchivedEn, completed, nowMs)
            // Modern subtitle behavior: keep ONLY the completed sentence (or start clean with trailing new sentence).
            return state.copy(
                activeViFinalized = if (trailing.isNotEmpty()) "" else completed,
                activeViInterim = trailing,
                unarchivedEn = "",
                history = history,
                nextId = nextId,
            )
        }

        val match = SENTENCE_BOUNDARY_REGEX.find(combined)
        if (match != null) {
            val completed = normalize(match.groupValues[1])
            val trailing = match.groupValues.getOrElse(2) { "" }.trimStart()
            if (completed.length >= 2) {
                val (history, nextId) = appendHistory(state.history, state.nextId, state.unarchivedEn, completed, nowMs)
                // Modern subtitle behavior: show the latest sentence cleanly on its own 1–2 lines
                // instead of piling multiple sentences together.
                return state.copy(
                    activeViFinalized = if (trailing.isNotEmpty()) "" else completed,
                    activeViInterim = trailing,
                    unarchivedEn = "",
                    history = history,
                    nextId = nextId,
                )
            }
        }

        // New sentence started after a previously completed sentence -> clear the old sentence cleanly.
        return state.copy(
            activeViFinalized = "",
            activeViInterim = combined.trimStart(),
        )
    }

    fun applyTurnComplete(state: CaptionState, nowMs: Long = System.currentTimeMillis()): CaptionState {
        val pendingVi = normalize(state.activeViInterim)
        val pendingEn = normalize(state.activeEnInterim)

        val nextEnFinal = pendingEn.ifEmpty { state.activeEnFinalized }
        val nextUnarchivedEn = if (pendingEn.isNotEmpty()) {
            smartJoin(state.unarchivedEn, pendingEn)
        } else {
            state.unarchivedEn
        }
        val nextViFinal = pendingVi.ifEmpty { state.activeViFinalized }

        var history = state.history
        var nextId = state.nextId
        var remainingEn = nextUnarchivedEn

        if (pendingVi.isNotEmpty()) {
            val res = appendHistory(history, nextId, nextUnarchivedEn, pendingVi, nowMs)
            history = res.first
            nextId = res.second
            remainingEn = ""
        } else if (nextUnarchivedEn.isNotEmpty() && history.isNotEmpty() && history.last().en.isEmpty()) {
            val last = history.last()
            history = history.dropLast(1) + last.copy(en = nextUnarchivedEn)
            remainingEn = ""
        }

        return state.copy(
            activeEnFinalized = nextEnFinal,
            unarchivedEn = remainingEn,
            activeEnInterim = "",
            activeViFinalized = nextViFinal,
            activeViInterim = "",
            history = history,
            nextId = nextId,
        )
    }

    fun manualBreakSentence(state: CaptionState, nowMs: Long = System.currentTimeMillis()): CaptionState {
        val fullEn = normalize(smartJoin(state.unarchivedEn, state.activeEnInterim))
        val fullVi = normalize(state.activeViInterim)
        var history = state.history
        var nextId = state.nextId
        if (fullEn.isNotEmpty() || fullVi.isNotEmpty()) {
            val res = appendHistory(history, nextId, fullEn, fullVi, nowMs)
            history = res.first
            nextId = res.second
        }
        return state.copy(
            activeEnFinalized = "",
            unarchivedEn = "",
            activeEnInterim = "",
            activeViFinalized = "",
            activeViInterim = "",
            history = history,
            nextId = nextId,
        )
    }

    fun clearActive(state: CaptionState, clearHistory: Boolean = false): CaptionState =
        state.copy(
            activeEnFinalized = "",
            unarchivedEn = "",
            activeEnInterim = "",
            activeViFinalized = "",
            activeViInterim = "",
            history = if (clearHistory) emptyList() else state.history,
        )

    private fun appendHistory(
        history: List<TranscriptEntry>,
        nextId: Long,
        en: String,
        vi: String,
        nowMs: Long,
    ): Pair<List<TranscriptEntry>, Long> {
        val cleanEn = normalize(en)
        val cleanVi = normalize(vi)
        if (cleanEn.isEmpty() && cleanVi.isEmpty()) return history to nextId
        val last = history.lastOrNull()
        if (last != null && normalize(last.vi) == cleanVi && cleanVi.isNotEmpty()) {
            return history to nextId
        }
        val updated = (history + TranscriptEntry(nextId, cleanEn, cleanVi, nowMs))
            .takeLast(MAX_HISTORY_ENTRIES)
        return updated to (nextId + 1L)
    }

    fun getContinuitySentences(history: List<TranscriptEntry>, limit: Int = 3): List<String> {
        val all = mutableListOf<String>()
        for (entry in history) {
            if (entry.vi.isNotEmpty()) {
                all.addAll(splitIntoSentences(entry.vi))
            }
        }
        return all.takeLast(limit)
    }

    fun buildInterpreterSystemInstruction(recentVietnameseSentences: List<String>): String {
        // Keep directive short and direct: gemini-4-live-translate falls back to English
        // on non-English speech (e.g. Chinese) when given long multi-rule system prompts.
        val base = "Translate all spoken audio into natural Vietnamese only. Output only the Vietnamese translation."

        val cleaned = recentVietnameseSentences.map { normalize(it) }.filter { it.isNotEmpty() }.takeLast(3)
        if (cleaned.isEmpty()) return base

        return "$base\nPrevious Vietnamese context (do not repeat): ${cleaned.joinToString(" ")}"
    }

    /**
     * Renders one clean subtitle cue at a time (1 line for short sentences, up to 2 lines for
     * longer sentences), matching modern broadcast/streaming subtitles.
     */
    fun buildStyledSubtitle(
        finalized: String,
        interim: String,
        isPrimary: Boolean,
        maxTailChars: Int = 90,
    ): CharSequence {
        val cleanFinal = normalize(finalized)
        val cleanInterim = normalize(interim)
        if (cleanFinal.isEmpty() && cleanInterim.isEmpty()) return ""

        // Show active interim sentence alone when a new sentence is being spoken;
        // show finalized sentence cleanly once completed.
        val showText = if (cleanInterim.isNotEmpty()) cleanInterim else cleanFinal
        val isInterim = cleanInterim.isNotEmpty()

        val displayText = if (showText.length <= maxTailChars) {
            showText
        } else {
            // Long unpunctuated sentence: flip cleanly to the latest clause instead of cramming.
            val clauses = showText.split(Regex("(?<=[,;:])\\s+"))
            var kept = clauses.last()
            for (i in clauses.size - 2 downTo 0) {
                val candidate = "${clauses[i]} $kept"
                if (candidate.length <= maxTailChars) kept = candidate else break
            }
            if (kept.length <= maxTailChars) {
                kept
            } else {
                val pageSize = (maxTailChars * 0.78).toInt().coerceAtLeast(28)
                val pages = (showText.length - 1) / pageSize
                val startIdx = (pages * pageSize).coerceAtMost(showText.length - 1)
                val rawPage = showText.substring(startIdx)
                val firstSpace = if (startIdx > 0) rawPage.indexOf(' ') else -1
                if (firstSpace in 0 until rawPage.length - 1) {
                    rawPage.substring(firstSpace + 1).trimStart()
                } else {
                    rawPage.trimStart()
                }
            }
        }

        val builder = SpannableStringBuilder(displayText)
        if (isInterim) {
            builder.setSpan(StyleSpan(Typeface.ITALIC), 0, builder.length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            builder.setSpan(
                ForegroundColorSpan(if (isPrimary) Color.parseColor("#F4F4F5") else Color.parseColor("#CBD5E1")),
                0,
                builder.length,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
            )
        } else {
            builder.setSpan(StyleSpan(Typeface.BOLD), 0, builder.length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            builder.setSpan(
                ForegroundColorSpan(if (isPrimary) Color.WHITE else Color.parseColor("#E2E8F0")),
                0,
                builder.length,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
            )
        }
        return builder
    }
}
