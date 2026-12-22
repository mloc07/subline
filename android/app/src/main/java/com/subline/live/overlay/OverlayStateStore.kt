package com.subline.live.overlay

import android.content.ComponentName
import android.content.Context
import android.service.quicksettings.TileService
import com.subline.live.tile.SublineTileService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class OverlayRuntimeState(
    val isRunning: Boolean = false,
    val connectionStatus: String = "idle",
    val displayMode: String = "bilingual",
)

object OverlayStateStore {
    private val _state = MutableStateFlow(OverlayRuntimeState())
    val state: StateFlow<OverlayRuntimeState> = _state.asStateFlow()

    val isRunning: Boolean
        get() = _state.value.isRunning

    fun setRunning(context: Context, running: Boolean) {
        _state.value = if (running) {
            _state.value.copy(isRunning = true)
        } else {
            OverlayRuntimeState(isRunning = false)
        }
        requestTileRefresh(context)
    }

    fun updateCaptionState(connectionStatus: String, displayMode: String) {
        _state.value = _state.value.copy(
            connectionStatus = connectionStatus,
            displayMode = displayMode,
        )
    }

    fun requestTileRefresh(context: Context) {
        runCatching {
            TileService.requestListeningState(
                context.applicationContext,
                ComponentName(context.applicationContext, SublineTileService::class.java),
            )
        }
    }
}
