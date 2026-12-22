package com.subline.live.permissions

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat

data class PermissionSnapshot(
    val recordAudioGranted: Boolean,
    val overlayGranted: Boolean,
    val notificationsGranted: Boolean,
) {
    val allGranted: Boolean
        get() = recordAudioGranted && overlayGranted && notificationsGranted

    val readyForOverlay: Boolean
        get() = recordAudioGranted && overlayGranted
}

object PermissionHelper {

    fun hasRecordAudio(context: Context): Boolean =
        ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED

    fun hasOverlayPermission(context: Context): Boolean =
        Settings.canDrawOverlays(context)

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun snapshot(context: Context): PermissionSnapshot = PermissionSnapshot(
        recordAudioGranted = hasRecordAudio(context),
        overlayGranted = hasOverlayPermission(context),
        notificationsGranted = hasNotificationPermission(context),
    )

    fun createOverlaySettingsIntent(context: Context): Intent =
        Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}"),
        )
}
