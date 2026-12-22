package com.subline.live.overlay

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.subline.live.MainActivity
import com.subline.live.R
import com.subline.live.config.SublineConfig
import com.subline.live.live.CaptionState
import com.subline.live.live.GeminiLiveClient
import com.subline.live.live.MediaProjectionHolder
import com.subline.live.live.NativeCaptionEngine
import com.subline.live.permissions.PermissionHelper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlin.math.abs

/**
 * Standalone foreground service hosting Subline over other apps (YouTube, TikTok, etc.):
 * 1. `subtitleRoot`: Native transparent lower-third TextViews with FLAG_NOT_TOUCHABLE
 *    so 100% of taps pass straight through to the video app underneath.
 * 2. `bubbleRoot`: Tiny 46dp draggable circular floating bubble. Tapping expands/collapses
 *    a compact vertical action menu (Mic pause/resume, EN+VI/VI/EN, Break, Clear, Move, Close).
 */
class OverlayCaptionService : Service() {

    private lateinit var windowManager: WindowManager
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private var subtitleRoot: View? = null
    private var subtitleEnView: TextView? = null
    private var subtitleViView: TextView? = null
    private var subtitleParams: WindowManager.LayoutParams? = null
    private var isSubtitleRepositionMode = false

    private var bubbleRoot: View? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var bubbleButton: View? = null
    private var bubbleIcon: ImageView? = null
    private var menuRoot: View? = null
    private var menuParams: WindowManager.LayoutParams? = null
    private var bubbleMenu: LinearLayout? = null
    private var menuBtnMic: TextView? = null
    private var menuBtnLang: TextView? = null
    private var menuBtnMove: TextView? = null
    private var isMenuExpanded = false

    private var currentDisplayMode: String = SublineConfig.MODE_BILINGUAL

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        currentDisplayMode = SublineConfig.getDisplayMode(this)
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            GeminiLiveClient.stop()
            stopSelf()
            return START_NOT_STICKY
        }

        if (!PermissionHelper.hasOverlayPermission(this) || !PermissionHelper.hasRecordAudio(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        val wantSystemAudio = SublineConfig.getAudioSource(this) == SublineConfig.AUDIO_SYSTEM
        val hasProjectionGrant = MediaProjectionHolder.hasGrant()
        startForegroundSafely(includeMediaProjection = wantSystemAudio && hasProjectionGrant)

        if (wantSystemAudio && hasProjectionGrant && MediaProjectionHolder.activeProjection == null) {
            runCatching {
                val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                MediaProjectionHolder.activeProjection = mpm.getMediaProjection(
                    MediaProjectionHolder.resultCode,
                    MediaProjectionHolder.resultData!!,
                )
            }
        }

        if (subtitleRoot == null && bubbleRoot == null) {
            attachSubtitleOverlayWindow()
            attachFloatingBubbleWindow()
            observeLiveState()
            OverlayStateStore.setRunning(this, true)
            if (SublineConfig.hasApiKey(this) && !GeminiLiveClient.isActive()) {
                GeminiLiveClient.start(this, MediaProjectionHolder.activeProjection)
            }
        }

        return START_STICKY
    }

    override fun onDestroy() {
        serviceScope.cancel()
        GeminiLiveClient.stop()
        MediaProjectionHolder.clear()
        detachAllWindows()
        OverlayStateStore.setRunning(this, false)
        super.onDestroy()
    }

    private fun startForegroundSafely(includeMediaProjection: Boolean) {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            var fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            if (includeMediaProjection) {
                fgsType = fgsType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            startForeground(NOTIFICATION_ID, notification, fgsType)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            var fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                0
            }
            if (includeMediaProjection) {
                fgsType = fgsType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            startForeground(NOTIFICATION_ID, notification, fgsType)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun attachSubtitleOverlayWindow() {
        val inflater = LayoutInflater.from(this)
        val root = inflater.inflate(R.layout.layout_overlay_subtitles, null)
        root.setBackgroundColor(Color.TRANSPARENT)

        subtitleEnView = root.findViewById(R.id.overlayTextEn)
        subtitleViView = root.findViewById(R.id.overlayTextVi)

        val savedBottomOffset = SublineConfig.getSubtitleBottomOffset(this, dp(48))
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            y = savedBottomOffset
        }

        var dragStartRawY = 0f
        var initialBottomY = 0
        root.setOnTouchListener { _, event ->
            if (!isSubtitleRepositionMode) return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dragStartRawY = event.rawY
                    initialBottomY = params.y
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val deltaY = (dragStartRawY - event.rawY).toInt()
                    val screenHeight = resources.displayMetrics.heightPixels
                    params.y = (initialBottomY + deltaY).coerceIn(dp(8), screenHeight - dp(180))
                    windowManager.updateViewLayout(root, params)
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    SublineConfig.saveSubtitleBottomOffset(this, params.y)
                    setSubtitleRepositionMode(false)
                    true
                }
                else -> false
            }
        }

        windowManager.addView(root, params)
        subtitleRoot = root
        subtitleParams = params
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun attachFloatingBubbleWindow() {
        val inflater = LayoutInflater.from(this)
        val root = inflater.inflate(R.layout.layout_overlay_bubble, null)

        val (savedX, savedY) = SublineConfig.getPillPosition(this, dp(12), dp(140))
        val params = WindowManager.LayoutParams(
            dp(46),
            dp(46),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = savedX
            y = savedY
        }

        // Fixed 46x46dp window for the mic bubble so it NEVER resizes or jitters when menu opens.
        bubbleButton = root
        bubbleIcon = root.findViewById(R.id.bubbleIcon)

        // Separate lightweight window for the collapsible menu, only attached while expanded.
        val menuView = inflater.inflate(R.layout.layout_overlay_menu, null) as LinearLayout
        val mParams = WindowManager.LayoutParams(
            dp(132),
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = savedX
            y = savedY + dp(54)
        }
        bubbleMenu = menuView
        menuRoot = menuView
        menuParams = mParams

        menuBtnMic = menuView.findViewById(R.id.menuBtnMic)
        menuBtnLang = menuView.findViewById(R.id.menuBtnLang)
        menuBtnMove = menuView.findViewById(R.id.menuBtnMove)

        val menuBtnBreak = menuView.findViewById<TextView>(R.id.menuBtnBreak)
        val menuBtnClear = menuView.findViewById<TextView>(R.id.menuBtnClear)
        val menuBtnClose = menuView.findViewById<TextView>(R.id.menuBtnClose)

        menuBtnMic?.setOnClickListener {
            if (GeminiLiveClient.isActive()) {
                GeminiLiveClient.stop()
            } else {
                GeminiLiveClient.start(this, MediaProjectionHolder.activeProjection)
            }
            setMenuExpanded(false)
        }
        menuBtnLang?.setOnClickListener {
            currentDisplayMode = SublineConfig.cycleDisplayMode(currentDisplayMode)
            SublineConfig.saveDisplayMode(this, currentDisplayMode)
            renderBubbleState(GeminiLiveClient.status.value)
            renderCaptions(GeminiLiveClient.captionState.value, GeminiLiveClient.status.value)
        }
        menuBtnBreak.setOnClickListener {
            GeminiLiveClient.breakSentence()
            setMenuExpanded(false)
        }
        menuBtnClear.setOnClickListener {
            GeminiLiveClient.clearActive(clearHistory = false)
            setMenuExpanded(false)
        }
        menuBtnMove?.setOnClickListener {
            setSubtitleRepositionMode(!isSubtitleRepositionMode)
            setMenuExpanded(false)
        }
        menuBtnClose.setOnClickListener {
            stopSelf()
        }

        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop
        bubbleButton?.setOnTouchListener(object : View.OnTouchListener {
            private var startRawX = 0f
            private var startRawY = 0f
            private var startX = 0
            private var startY = 0
            private var dragging = false

            override fun onTouch(v: View, event: MotionEvent): Boolean {
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        startRawX = event.rawX
                        startRawY = event.rawY
                        startX = params.x
                        startY = params.y
                        dragging = false
                        return true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = (startRawX - event.rawX).toInt()
                        val dy = (event.rawY - startRawY).toInt()
                        if (!dragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) {
                            dragging = true
                            if (isMenuExpanded) setMenuExpanded(false)
                        }
                        if (dragging) {
                            val metrics = resources.displayMetrics
                            params.x = (startX + dx).coerceIn(0, metrics.widthPixels - dp(54))
                            params.y = (startY + dy).coerceIn(dp(24), metrics.heightPixels - dp(120))
                            windowManager.updateViewLayout(root, params)
                        }
                        return true
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        if (dragging) {
                            SublineConfig.savePillPosition(this@OverlayCaptionService, params.x, params.y)
                        } else {
                            setMenuExpanded(!isMenuExpanded)
                            v.performClick()
                        }
                        return true
                    }
                }
                return false
            }
        })

        windowManager.addView(root, params)
        bubbleRoot = root
        bubbleParams = params
        renderBubbleState(GeminiLiveClient.status.value)
    }

    private fun setMenuExpanded(expanded: Boolean) {
        if (isMenuExpanded == expanded) return
        isMenuExpanded = expanded
        val menu = menuRoot ?: return
        val mParams = menuParams ?: return
        val bParams = bubbleParams ?: return

        menu.animate().cancel()
        if (expanded) {
            mParams.x = bParams.x
            mParams.y = bParams.y + dp(54)
            // Make menu window touchable without recreating the Surface (prevents close/open flicker)
            mParams.flags = mParams.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            menu.visibility = View.VISIBLE
            runCatching {
                if (menu.windowToken == null) {
                    menu.alpha = 0f
                    windowManager.addView(menu, mParams)
                } else {
                    windowManager.updateViewLayout(menu, mParams)
                }
            }
            menu.animate()
                .alpha(1f)
                .setDuration(110L)
                .start()
        } else {
            // Immediately allow touches to pass through while fading out; keep Surface alive
            // with View.INVISIBLE + FLAG_NOT_TOUCHABLE so SurfaceFlinger never flashes on destroy.
            mParams.flags = mParams.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            if (menu.windowToken != null) {
                runCatching { windowManager.updateViewLayout(menu, mParams) }
                menu.animate()
                    .alpha(0f)
                    .setDuration(90L)
                    .withEndAction {
                        if (!isMenuExpanded) {
                            menu.visibility = View.INVISIBLE
                        }
                    }
                    .start()
            }
        }
    }

    private fun observeLiveState() {
        serviceScope.launch {
            combine(
                GeminiLiveClient.status,
                GeminiLiveClient.captionState,
            ) { status, caption -> status to caption }
                .collect { (status, caption) ->
                    OverlayStateStore.updateCaptionState(status, currentDisplayMode)
                    renderBubbleState(status)
                    renderCaptions(caption, status)
                }
        }
    }

    private fun renderCaptions(state: CaptionState, status: String) {
        val showEn = currentDisplayMode == SublineConfig.MODE_BILINGUAL ||
            currentDisplayMode == SublineConfig.MODE_EN
        val showVi = currentDisplayMode == SublineConfig.MODE_BILINGUAL ||
            currentDisplayMode == SublineConfig.MODE_VI

        val enText = if (showEn) {
            NativeCaptionEngine.buildStyledSubtitle(
                state.activeEnFinalized,
                state.activeEnInterim,
                isPrimary = currentDisplayMode == SublineConfig.MODE_EN,
                maxTailChars = 110,
            )
        } else {
            ""
        }

        val viText = if (showVi) {
            NativeCaptionEngine.buildStyledSubtitle(
                state.activeViFinalized,
                state.activeViInterim,
                isPrimary = true,
                maxTailChars = 90,
            )
        } else {
            ""
        }

        if (enText.isEmpty() && viText.isEmpty()) {
            subtitleEnView?.visibility = View.GONE
            subtitleViView?.apply {
                visibility = View.VISIBLE
                val err = GeminiLiveClient.errorMessage.value
                text = when {
                    !SublineConfig.hasApiKey(this@OverlayCaptionService) ->
                        "Chưa nhập API key — mở Subline > Cài đặt"
                    status == "listening" -> "Đang nghe (${GeminiLiveClient.activeAudioSourceLabel.value})..."
                    status == "connecting" || status == "reconnecting" ->
                        if (!err.isNullOrEmpty()) "Đang thử lại: $err" else "Đang kết nối Gemini Live..."
                    status == "error" -> err ?: "Lỗi kết nối"
                    else -> "Bấm nút tròn để bật dịch"
                }
                alpha = 0.85f
            }
            return
        }

        subtitleEnView?.apply {
            text = enText
            visibility = if (enText.isNotEmpty()) View.VISIBLE else View.GONE
        }
        subtitleViView?.apply {
            text = viText
            alpha = 1.0f
            visibility = if (viText.isNotEmpty()) View.VISIBLE else View.GONE
        }
    }

    private fun setSubtitleRepositionMode(enabled: Boolean) {
        isSubtitleRepositionMode = enabled
        val root = subtitleRoot ?: return
        val params = subtitleParams ?: return

        params.flags = if (enabled) {
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        } else {
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        }

        root.setBackgroundResource(
            if (enabled) R.drawable.bg_subtitle_drag_guide else android.R.color.transparent,
        )
        windowManager.updateViewLayout(root, params)
        renderBubbleState(GeminiLiveClient.status.value)
    }

    private fun renderBubbleState(status: String) {
        val ringColor = when (status) {
            "listening" -> Color.parseColor("#34D399")
            "connecting", "reconnecting" -> Color.parseColor("#FBBF24")
            "error" -> Color.parseColor("#EF4444")
            else -> Color.parseColor("#94A3B8")
        }
        (bubbleButton?.background?.mutate() as? GradientDrawable)?.setStroke(dp(2), ringColor)

        val isActive = status == "listening" || status == "connecting" || status == "reconnecting"
        bubbleIcon?.setImageResource(if (isActive) R.drawable.ic_mic else R.drawable.ic_mic_off)
        bubbleIcon?.setColorFilter(if (isActive) Color.WHITE else Color.parseColor("#CBD5E1"))

        menuBtnMic?.text = if (isActive) "Tạm dừng" else "Tiếp tục nghe"
        menuBtnLang?.text = when (currentDisplayMode) {
            SublineConfig.MODE_VI -> "Chế độ: VI"
            SublineConfig.MODE_EN -> "Chế độ: EN"
            else -> "Chế độ: EN+VI"
        }
        menuBtnMove?.text = if (isSubtitleRepositionMode) "Khóa vị trí" else "Chỉnh độ cao"
    }

    private fun detachAllWindows() {
        menuRoot?.let {
            it.animate().cancel()
            if (it.windowToken != null) {
                runCatching { windowManager.removeView(it) }
            }
        }
        menuRoot = null
        menuParams = null
        bubbleMenu = null
        bubbleRoot?.let { runCatching { windowManager.removeView(it) } }
        bubbleRoot = null
        bubbleParams = null
        subtitleRoot?.let { runCatching { windowManager.removeView(it) } }
        subtitleRoot = null
        subtitleEnView = null
        subtitleViView = null
        subtitleParams = null
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notification_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.notification_channel_desc)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val openPending = PendingIntent.getActivity(
            this,
            100,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopIntent = Intent(this, OverlayCaptionService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this,
            101,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_tile_subline)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(getString(R.string.notification_text))
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openPending)
            .addAction(0, getString(R.string.action_stop_overlay), stopPending)
            .build()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val ACTION_START = "com.subline.live.action.START_OVERLAY"
        const val ACTION_STOP = "com.subline.live.action.STOP_OVERLAY"
        private const val CHANNEL_ID = "subline_live_overlay"
        private const val NOTIFICATION_ID = 4201

        fun start(context: Context) {
            val intent = Intent(context, OverlayCaptionService::class.java).apply {
                action = ACTION_START
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, OverlayCaptionService::class.java))
        }
    }
}
