package com.subline.live.live

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjection

/**
 * Holds the user-consented MediaProjection grant in memory so OverlayCaptionService
 * can call startForeground(FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) first, then
 * acquire the MediaProjection instance safely on Android 14+.
 */
object MediaProjectionHolder {
    @Volatile
    var resultCode: Int = Activity.RESULT_CANCELED

    @Volatile
    var resultData: Intent? = null

    @Volatile
    var activeProjection: MediaProjection? = null

    fun hasGrant(): Boolean = resultCode == Activity.RESULT_OK && resultData != null

    fun saveGrant(code: Int, data: Intent?) {
        resultCode = code
        resultData = data
    }

    fun clear() {
        runCatching { activeProjection?.stop() }
        activeProjection = null
        resultCode = Activity.RESULT_CANCELED
        resultData = null
    }
}
