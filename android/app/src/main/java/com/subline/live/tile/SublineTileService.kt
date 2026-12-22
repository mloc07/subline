package com.subline.live.tile

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.subline.live.MainActivity
import com.subline.live.R
import com.subline.live.config.SublineConfig
import com.subline.live.live.MediaProjectionHolder
import com.subline.live.overlay.OverlayCaptionService
import com.subline.live.overlay.OverlayStateStore
import com.subline.live.permissions.PermissionHelper

/**
 * Quick Settings Tile labeled "Subline".
 * Tapping toggles the floating caption overlay ON/OFF immediately without opening
 * the main activity (as long as RECORD_AUDIO and SYSTEM_ALERT_WINDOW are granted).
 */
class SublineTileService : TileService() {

    override fun onTileAdded() {
        super.onTileAdded()
        syncTileUi(OverlayStateStore.isRunning)
    }

    override fun onStartListening() {
        super.onStartListening()
        syncTileUi(OverlayStateStore.isRunning)
    }

    override fun onClick() {
        super.onClick()

        if (OverlayStateStore.isRunning) {
            OverlayCaptionService.stop(this)
            syncTileUi(false)
            return
        }

        val perms = PermissionHelper.snapshot(this)
        val needsProjectionConsent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            SublineConfig.getAudioSource(this) == SublineConfig.AUDIO_SYSTEM &&
            !MediaProjectionHolder.hasGrant() &&
            MediaProjectionHolder.activeProjection == null

        if (perms.readyForOverlay && SublineConfig.hasApiKey(this) && !needsProjectionConsent) {
            // Start floating overlay directly without launching MainActivity
            OverlayCaptionService.start(this)
            syncTileUi(true)
        } else {
            // Needs permissions, API key, or Android-mandatory MediaProjection consent dialog
            val intent = Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(MainActivity.EXTRA_START_OVERLAY_AFTER_SETUP, true)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val pendingIntent = PendingIntent.getActivity(
                    this,
                    202,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                startActivityAndCollapse(pendingIntent)
            } else {
                @Suppress("DEPRECATION")
                startActivityAndCollapse(intent)
            }
        }
    }

    private fun syncTileUi(active: Boolean) {
        val tile = qsTile ?: return
        tile.label = getString(R.string.qs_tile_label)
        tile.state = if (active) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.subtitle = getString(
                if (active) R.string.qs_tile_subtitle_on else R.string.qs_tile_subtitle_off,
            )
        }
        tile.updateTile()
    }
}
