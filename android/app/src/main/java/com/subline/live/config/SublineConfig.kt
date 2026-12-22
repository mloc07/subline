package com.subline.live.config

import android.content.Context

object SublineConfig {
    private const val PREFS_NAME = "subline_native_prefs"
    private const val KEY_API_KEY = "gemini_api_key"
    private const val KEY_MODEL_NAME = "gemini_model_name"
    private const val KEY_DISPLAY_MODE = "display_mode"
    private const val KEY_AUDIO_SOURCE = "audio_source"
    private const val KEY_PILL_X = "pill_x"
    private const val KEY_PILL_Y = "pill_y"
    private const val KEY_SUBTITLE_Y_OFFSET = "subtitle_y_offset"

    const val DEFAULT_MODEL_NAME = "gemini-4-live-translate"
    const val MODE_BILINGUAL = "bilingual"
    const val MODE_VI = "vi"
    const val MODE_EN = "en"
    const val AUDIO_SYSTEM = "system"
    const val AUDIO_MIC = "mic"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getApiKey(context: Context): String =
        prefs(context).getString(KEY_API_KEY, "")?.trim().orEmpty()

    fun saveApiKey(context: Context, apiKey: String) {
        prefs(context).edit().putString(KEY_API_KEY, apiKey.trim()).apply()
    }

    fun getModelName(context: Context): String {
        val stored = prefs(context).getString(KEY_MODEL_NAME, DEFAULT_MODEL_NAME)?.trim().orEmpty()
        return if (stored.isNotEmpty()) stored else DEFAULT_MODEL_NAME
    }

    fun saveModelName(context: Context, modelName: String) {
        val clean = modelName.trim().removePrefix("models/")
        prefs(context)
            .edit()
            .putString(KEY_MODEL_NAME, if (clean.isNotEmpty()) clean else DEFAULT_MODEL_NAME)
            .apply()
    }

    fun hasApiKey(context: Context): Boolean = getApiKey(context).isNotEmpty()

    fun getDisplayMode(context: Context): String {
        val stored = prefs(context).getString(KEY_DISPLAY_MODE, MODE_BILINGUAL)
        return when (stored) {
            MODE_BILINGUAL, MODE_VI, MODE_EN -> stored
            else -> MODE_BILINGUAL
        }
    }

    fun saveDisplayMode(context: Context, mode: String) {
        val safe = when (mode) {
            MODE_BILINGUAL, MODE_VI, MODE_EN -> mode
            else -> MODE_BILINGUAL
        }
        prefs(context).edit().putString(KEY_DISPLAY_MODE, safe).apply()
    }

    fun cycleDisplayMode(current: String): String = when (current) {
        MODE_BILINGUAL -> MODE_VI
        MODE_VI -> MODE_EN
        else -> MODE_BILINGUAL
    }

    fun getAudioSource(context: Context): String {
        val stored = prefs(context).getString(KEY_AUDIO_SOURCE, AUDIO_SYSTEM)
        return if (stored == AUDIO_MIC) AUDIO_MIC else AUDIO_SYSTEM
    }

    fun saveAudioSource(context: Context, source: String) {
        val safe = if (source == AUDIO_MIC) AUDIO_MIC else AUDIO_SYSTEM
        prefs(context).edit().putString(KEY_AUDIO_SOURCE, safe).apply()
    }

    fun savePillPosition(context: Context, x: Int, y: Int) {
        prefs(context).edit().putInt(KEY_PILL_X, x).putInt(KEY_PILL_Y, y).apply()
    }

    fun getPillPosition(context: Context, defaultX: Int, defaultY: Int): Pair<Int, Int> {
        val p = prefs(context)
        return p.getInt(KEY_PILL_X, defaultX) to p.getInt(KEY_PILL_Y, defaultY)
    }

    fun saveSubtitleBottomOffset(context: Context, offsetPx: Int) {
        prefs(context).edit().putInt(KEY_SUBTITLE_Y_OFFSET, offsetPx).apply()
    }

    fun getSubtitleBottomOffset(context: Context, defaultOffsetPx: Int): Int =
        prefs(context).getInt(KEY_SUBTITLE_Y_OFFSET, defaultOffsetPx)
}
