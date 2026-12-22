package com.subline.live.overlay

import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface

/**
 * Exposed to the trusted Subline WebView as `window.AndroidSubline`.
 * Receives lightweight status/mode updates from React and keeps the native
 * draggable floating pill bar synchronized.
 */
class SublineJsBridge(
    private val onStateChangedCallback: (status: String, displayMode: String) -> Unit,
    private val onExitRequestedCallback: () -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun onStateChanged(status: String?, displayMode: String?) {
        val safeStatus = when (status) {
            "idle", "connecting", "listening", "reconnecting", "error" -> status
            else -> "idle"
        }
        val safeMode = when (displayMode) {
            "bilingual", "vi", "en" -> displayMode
            else -> "bilingual"
        }
        mainHandler.post {
            onStateChangedCallback(safeStatus, safeMode)
        }
    }

    @JavascriptInterface
    fun requestExitOverlay() {
        mainHandler.post {
            onExitRequestedCallback()
        }
    }
}
