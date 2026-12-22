package com.subline.live

import android.Manifest
import android.app.Activity
import android.app.StatusBarManager
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isVisible
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.subline.live.config.SublineConfig
import com.subline.live.live.CaptionState
import com.subline.live.live.GeminiLiveClient
import com.subline.live.live.MediaProjectionHolder
import com.subline.live.live.NativeCaptionEngine
import com.subline.live.overlay.OverlayCaptionService
import com.subline.live.overlay.OverlayStateStore
import com.subline.live.permissions.PermissionHelper
import com.subline.live.tile.SublineTileService
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    private lateinit var settingsButton: Button
    private lateinit var addTileButton: Button
    private lateinit var launchOverlayButton: Button

    private lateinit var studioStatusDot: View
    private lateinit var studioStatusText: TextView
    private lateinit var studioAudioSourceBtn: TextView
    private lateinit var studioModelBadge: TextView
    private lateinit var studioErrorBanner: TextView

    private lateinit var apiSetupCard: LinearLayout
    private lateinit var inputApiKey: EditText
    private lateinit var btnPasteApiKey: Button
    private lateinit var inputModelName: EditText
    private lateinit var btnSaveSettings: Button

    private lateinit var permissionCard: LinearLayout
    private lateinit var audioStatusText: TextView
    private lateinit var overlayStatusText: TextView
    private lateinit var notificationStatusText: TextView
    private lateinit var grantNextButton: Button

    private lateinit var studioCaptionEn: TextView
    private lateinit var studioCaptionVi: TextView
    private lateinit var btnStudioMic: Button
    private lateinit var btnStudioMode: Button
    private lateinit var btnStudioBreak: Button
    private lateinit var btnStudioClear: Button
    private lateinit var studioTranscriptHeader: TextView
    private lateinit var studioTranscriptBody: TextView

    private var pendingAutoStartOverlay = false
    private var pendingActionAfterProjection: (() -> Unit)? = null
    private var currentDisplayMode = SublineConfig.MODE_BILINGUAL

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val action = pendingActionAfterProjection
        pendingActionAfterProjection = null
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            MediaProjectionHolder.saveGrant(result.resultCode, result.data)
            action?.invoke()
        } else {
            Toast.makeText(
                this,
                "Đã hủy quyền âm thanh hệ thống — chuyển sang dùng Micro",
                Toast.LENGTH_SHORT,
            ).show()
            SublineConfig.saveAudioSource(this, SublineConfig.AUDIO_MIC)
            refreshAudioSourceBadge()
            action?.invoke()
        }
    }

    private val recordAudioLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        refreshPermissionUi()
        continuePermissionWizard()
    }

    private val notificationLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        refreshPermissionUi()
        continuePermissionWizard()
    }

    private val overlaySettingsLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        refreshPermissionUi()
        if (pendingAutoStartOverlay && PermissionHelper.snapshot(this).readyForOverlay) {
            pendingAutoStartOverlay = false
            startFloatingOverlayAndMinimize()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        pendingAutoStartOverlay = intent.getBooleanExtra(EXTRA_START_OVERLAY_AFTER_SETUP, false)
        currentDisplayMode = SublineConfig.getDisplayMode(this)

        bindViews()
        populateSettingsFields()
        setupListeners()
        observeState()

        apiSetupCard.isVisible = !SublineConfig.hasApiKey(this)
        addTileButton.isVisible = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
        refreshPermissionUi()
        refreshModeButton()
        refreshAudioSourceBadge()
    }

    private fun bindViews() {
        settingsButton = findViewById(R.id.btnSettings)
        addTileButton = findViewById(R.id.btnAddQuickTile)
        launchOverlayButton = findViewById(R.id.btnToggleOverlay)

        studioStatusDot = findViewById(R.id.studioStatusDot)
        studioStatusText = findViewById(R.id.studioStatusText)
        studioAudioSourceBtn = findViewById(R.id.studioAudioSourceBtn)
        studioModelBadge = findViewById(R.id.studioModelBadge)
        studioErrorBanner = findViewById(R.id.studioErrorBanner)

        apiSetupCard = findViewById(R.id.apiSetupCard)
        inputApiKey = findViewById(R.id.inputApiKey)
        btnPasteApiKey = findViewById(R.id.btnPasteApiKey)
        inputModelName = findViewById(R.id.inputModelName)
        btnSaveSettings = findViewById(R.id.btnSaveSettings)

        permissionCard = findViewById(R.id.permissionCard)
        audioStatusText = findViewById(R.id.statusAudio)
        overlayStatusText = findViewById(R.id.statusOverlay)
        notificationStatusText = findViewById(R.id.statusNotifications)
        grantNextButton = findViewById(R.id.btnGrantPermissions)

        studioCaptionEn = findViewById(R.id.studioCaptionEn)
        studioCaptionVi = findViewById(R.id.studioCaptionVi)
        btnStudioMic = findViewById(R.id.btnStudioMic)
        btnStudioMode = findViewById(R.id.btnStudioMode)
        btnStudioBreak = findViewById(R.id.btnStudioBreak)
        btnStudioClear = findViewById(R.id.btnStudioClear)
        studioTranscriptHeader = findViewById(R.id.studioTranscriptHeader)
        studioTranscriptBody = findViewById(R.id.studioTranscriptBody)
    }

    private fun populateSettingsFields() {
        inputApiKey.setText(SublineConfig.getApiKey(this))
        val model = SublineConfig.getModelName(this)
        inputModelName.setText(model)
        studioModelBadge.text = "Model: $model"
    }

    private fun setupListeners() {
        settingsButton.setOnClickListener {
            populateSettingsFields()
            apiSetupCard.isVisible = !apiSetupCard.isVisible
        }

        btnPasteApiKey.setOnClickListener {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            val clipText = clipboard?.primaryClip?.getItemAt(0)?.text?.toString()?.trim().orEmpty()
            if (clipText.isNotEmpty()) {
                inputApiKey.setText(clipText)
                Toast.makeText(this, "Đã dán API key", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "Clipboard đang trống", Toast.LENGTH_SHORT).show()
            }
        }

        btnSaveSettings.setOnClickListener {
            val key = inputApiKey.text?.toString()?.trim().orEmpty()
            val model = inputModelName.text?.toString()?.trim().orEmpty()
            if (key.isEmpty()) {
                Toast.makeText(this, "Vui lòng dán Gemini API key", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            SublineConfig.saveApiKey(this, key)
            SublineConfig.saveModelName(this, model)
            populateSettingsFields()
            apiSetupCard.isVisible = false
            Toast.makeText(this, "Đã lưu API key & model (${SublineConfig.getModelName(this)})", Toast.LENGTH_SHORT).show()
        }

        grantNextButton.setOnClickListener {
            requestNextMissingPermission()
        }

        launchOverlayButton.setOnClickListener {
            if (OverlayStateStore.isRunning) {
                OverlayCaptionService.stop(this)
            } else if (!SublineConfig.hasApiKey(this)) {
                apiSetupCard.isVisible = true
                Toast.makeText(this, "Hãy dán & lưu API key trước", Toast.LENGTH_SHORT).show()
            } else if (PermissionHelper.snapshot(this).readyForOverlay) {
                startFloatingOverlayAndMinimize()
            } else {
                pendingAutoStartOverlay = true
                requestNextMissingPermission()
            }
        }

        addTileButton.setOnClickListener {
            requestPinQuickSettingsTile()
        }

        studioAudioSourceBtn.setOnClickListener {
            val next = if (SublineConfig.getAudioSource(this) == SublineConfig.AUDIO_SYSTEM) {
                SublineConfig.AUDIO_MIC
            } else {
                SublineConfig.AUDIO_SYSTEM
            }
            SublineConfig.saveAudioSource(this, next)
            refreshAudioSourceBadge()
            Toast.makeText(
                this,
                if (next == SublineConfig.AUDIO_SYSTEM) {
                    "Nguồn âm: Hệ thống (dịch trực tiếp video đang phát)"
                } else {
                    "Nguồn âm: Micro"
                },
                Toast.LENGTH_SHORT,
            ).show()
        }

        btnStudioMic.setOnClickListener {
            if (!SublineConfig.hasApiKey(this)) {
                apiSetupCard.isVisible = true
                Toast.makeText(this, "Hãy dán & lưu API key trước", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            if (!PermissionHelper.hasRecordAudio(this)) {
                requestNextMissingPermission()
                return@setOnClickListener
            }
            if (GeminiLiveClient.isActive()) {
                GeminiLiveClient.stop()
            } else {
                ensureProjectionThenRun {
                    // Start via OverlayCaptionService so Android 14+ foregroundServiceType=mediaProjection is active
                    if (SublineConfig.getAudioSource(this) == SublineConfig.AUDIO_SYSTEM &&
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                        MediaProjectionHolder.hasGrant()
                    ) {
                        startFloatingOverlayAndMinimize()
                    } else {
                        GeminiLiveClient.start(this)
                    }
                }
            }
        }

        btnStudioMode.setOnClickListener {
            currentDisplayMode = SublineConfig.cycleDisplayMode(currentDisplayMode)
            SublineConfig.saveDisplayMode(this, currentDisplayMode)
            refreshModeButton()
            renderStudioCaptions(GeminiLiveClient.captionState.value, GeminiLiveClient.status.value)
        }

        btnStudioBreak.setOnClickListener {
            GeminiLiveClient.breakSentence()
        }

        btnStudioClear.setOnClickListener {
            GeminiLiveClient.clearActive(clearHistory = false)
        }
    }

    private fun observeState() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch {
                    OverlayStateStore.state.collect { state ->
                        launchOverlayButton.text = getString(
                            if (state.isRunning) R.string.action_stop_overlay else R.string.action_launch_overlay,
                        )
                    }
                }
                launch {
                    combine(
                        GeminiLiveClient.status,
                        GeminiLiveClient.errorMessage,
                        GeminiLiveClient.captionState,
                        GeminiLiveClient.reconnectCount,
                    ) { status, error, caption, reconnects ->
                        Quad(status, error, caption, reconnects)
                    }.collect { (status, error, caption, reconnects) ->
                        renderStudioStatus(status, error)
                        renderStudioCaptions(caption, status)
                        renderTranscript(caption, reconnects)
                    }
                }
            }
        }
    }

    private fun renderStudioStatus(status: String, error: String?) {
        val (label, dotColorHex) = when (status) {
            "listening" -> "Đang nghe" to "#34D399"
            "connecting" -> "Đang kết nối..." to "#FBBF24"
            "reconnecting" -> "Đang kết nối lại..." to "#FBBF24"
            "error" -> "Lỗi" to "#EF4444"
            else -> "Sẵn sàng" to "#94A3B8"
        }
        studioStatusText.text = label
        (studioStatusDot.background?.mutate() as? GradientDrawable)?.setColor(Color.parseColor(dotColorHex))

        val isActive = status == "listening" || status == "connecting" || status == "reconnecting"
        btnStudioMic.text = if (isActive) "Dừng" else "Bắt đầu"
        btnStudioMic.setBackgroundColor(Color.parseColor(if (isActive) "#DC2626" else "#2563EB"))

        if (!error.isNullOrEmpty()) {
            studioErrorBanner.text = error
            studioErrorBanner.visibility = View.VISIBLE
        } else {
            studioErrorBanner.visibility = View.GONE
        }
    }

    private fun renderStudioCaptions(state: CaptionState, status: String) {
        val showEn = currentDisplayMode == SublineConfig.MODE_BILINGUAL ||
            currentDisplayMode == SublineConfig.MODE_EN
        val showVi = currentDisplayMode == SublineConfig.MODE_BILINGUAL ||
            currentDisplayMode == SublineConfig.MODE_VI

        val en = if (showEn) {
            NativeCaptionEngine.buildStyledSubtitle(
                state.activeEnFinalized,
                state.activeEnInterim,
                isPrimary = currentDisplayMode == SublineConfig.MODE_EN,
            )
        } else ""

        val vi = if (showVi) {
            NativeCaptionEngine.buildStyledSubtitle(
                state.activeViFinalized,
                state.activeViInterim,
                isPrimary = true,
            )
        } else ""

        if (en.isEmpty() && vi.isEmpty()) {
            studioCaptionEn.visibility = View.GONE
            studioCaptionVi.visibility = View.VISIBLE
            studioCaptionVi.text = when (status) {
                "listening" -> "Đang nghe — hãy nói hoặc phát video..."
                "connecting", "reconnecting" -> "Đang kết nối Gemini Live..."
                else -> "Bấm Bắt đầu nghe hoặc Launch Overlay để dịch phụ đề trực tiếp."
            }
            return
        }

        studioCaptionEn.text = en
        studioCaptionEn.visibility = if (en.isNotEmpty()) View.VISIBLE else View.GONE
        studioCaptionVi.text = vi
        studioCaptionVi.visibility = if (vi.isNotEmpty()) View.VISIBLE else View.GONE
    }

    private fun renderTranscript(state: CaptionState, reconnects: Int) {
        val continuity = NativeCaptionEngine.getContinuitySentences(state.history, 3)
        studioTranscriptHeader.text = "Nhật ký phụ đề (${state.history.size}) · Ngữ cảnh ${continuity.size}/3 · Reconnect: $reconnects"
        if (state.history.isEmpty()) {
            studioTranscriptBody.text = "Chưa có câu hoàn tất nào."
            return
        }
        val text = state.history.takeLast(12).reversed().joinToString("\n\n") { entry ->
            buildString {
                if (entry.en.isNotEmpty()) append("EN: ${entry.en}\n")
                if (entry.vi.isNotEmpty()) append("VI: ${entry.vi}")
            }.trimEnd()
        }
        studioTranscriptBody.text = text
    }

    private fun refreshModeButton() {
        btnStudioMode.text = when (currentDisplayMode) {
            SublineConfig.MODE_VI -> "VI Only"
            SublineConfig.MODE_EN -> "EN Only"
            else -> "EN+VI"
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(EXTRA_START_OVERLAY_AFTER_SETUP, false)) {
            pendingAutoStartOverlay = true
            if (PermissionHelper.snapshot(this).readyForOverlay && SublineConfig.hasApiKey(this)) {
                pendingAutoStartOverlay = false
                startFloatingOverlayAndMinimize()
            } else {
                requestNextMissingPermission()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        currentDisplayMode = SublineConfig.getDisplayMode(this)
        refreshModeButton()
        refreshPermissionUi()
    }

    private fun refreshPermissionUi() {
        val snap = PermissionHelper.snapshot(this)
        audioStatusText.text = getString(if (snap.recordAudioGranted) R.string.perm_granted else R.string.perm_required)
        audioStatusText.setTextColor(Color.parseColor(if (snap.recordAudioGranted) "#34D399" else "#FBBF24"))

        overlayStatusText.text = getString(if (snap.overlayGranted) R.string.perm_granted else R.string.perm_required)
        overlayStatusText.setTextColor(Color.parseColor(if (snap.overlayGranted) "#34D399" else "#FBBF24"))

        notificationStatusText.text = getString(if (snap.notificationsGranted) R.string.perm_granted else R.string.perm_required)
        notificationStatusText.setTextColor(Color.parseColor(if (snap.notificationsGranted) "#34D399" else "#FBBF24"))

        permissionCard.isVisible = !snap.allGranted
    }

    private fun requestNextMissingPermission() {
        val snap = PermissionHelper.snapshot(this)
        when {
            !snap.recordAudioGranted -> recordAudioLauncher.launch(Manifest.permission.RECORD_AUDIO)
            !snap.notificationsGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            !snap.overlayGranted -> {
                Toast.makeText(this, getString(R.string.toast_enable_overlay_setting), Toast.LENGTH_LONG).show()
                overlaySettingsLauncher.launch(PermissionHelper.createOverlaySettingsIntent(this))
            }
            pendingAutoStartOverlay -> {
                pendingAutoStartOverlay = false
                startFloatingOverlayAndMinimize()
            }
        }
    }

    private fun continuePermissionWizard() {
        val snap = PermissionHelper.snapshot(this)
        if (!snap.allGranted) {
            requestNextMissingPermission()
        } else if (pendingAutoStartOverlay && SublineConfig.hasApiKey(this)) {
            pendingAutoStartOverlay = false
            startFloatingOverlayAndMinimize()
        }
    }

    private fun refreshAudioSourceBadge() {
        val isSystem = SublineConfig.getAudioSource(this) == SublineConfig.AUDIO_SYSTEM
        studioAudioSourceBtn.text = if (isSystem) "Âm thanh: Hệ thống" else "Âm thanh: Micro"
        studioAudioSourceBtn.setTextColor(Color.parseColor(if (isSystem) "#93C5FD" else "#CBD5E1"))
    }

    private fun ensureProjectionThenRun(onReady: () -> Unit) {
        val wantsSystem = SublineConfig.getAudioSource(this) == SublineConfig.AUDIO_SYSTEM
        val needsConsent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            wantsSystem &&
            !MediaProjectionHolder.hasGrant() &&
            MediaProjectionHolder.activeProjection == null

        if (!needsConsent) {
            onReady()
            return
        }

        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        pendingActionAfterProjection = onReady
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            mpm.createScreenCaptureIntent()
        }
        mediaProjectionLauncher.launch(intent)
    }

    private fun startFloatingOverlayAndMinimize() {
        ensureProjectionThenRun {
            OverlayCaptionService.start(this)
            moveTaskToBack(true)
        }
    }

    private fun requestPinQuickSettingsTile() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val statusBarManager = getSystemService(StatusBarManager::class.java) ?: return
        statusBarManager.requestAddTileService(
            ComponentName(this, SublineTileService::class.java),
            getString(R.string.qs_tile_label),
            Icon.createWithResource(this, R.drawable.ic_tile_subline),
            mainExecutor,
        ) { resultCode ->
            val msg = when (resultCode) {
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED -> getString(R.string.toast_tile_added)
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED -> getString(R.string.toast_tile_exists)
                else -> null
            }
            if (msg != null) Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
        }
    }

    private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

    companion object {
        const val EXTRA_START_OVERLAY_AFTER_SETUP = "com.subline.live.extra.START_OVERLAY_AFTER_SETUP"
    }
}
