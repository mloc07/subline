package com.subline.live.live

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import com.subline.live.config.SublineConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt

/**
 * Direct standalone Gemini Live API WebSocket client (zero server required).
 * Reads the user's API key & model name directly from [SublineConfig] (SharedPreferences),
 * captures 16kHz mono 16-bit PCM audio in 100ms chunks (1600 samples = 3200 bytes),
 * streams directly to BidiGenerateContent, and keeps captions updated with:
 * - interimInputTranscription (italic muted draft)
 * - inputTranscription & modelTurn text (crisp bold finalized)
 * - proactive 9.5 min reconnect injecting last 3 finalized Vietnamese sentences
 */
object GeminiLiveClient {
    private const val SAMPLE_RATE = 16000
    private const val CHUNK_SAMPLES = 960 // 60ms @ 16kHz for lower live latency
    private const val CHUNK_BYTES = CHUNK_SAMPLES * 2 // 1920 bytes (16-bit PCM)
    private const val MAX_WS_QUEUE_BYTES = 64L * 1024L // Drop stale frames instead of lagging behind
    private const val PROACTIVE_REFRESH_MS = (9.5 * 60 * 1000).toLong()
    private const val MAX_RECONNECT_ATTEMPTS = 8

    // Prefer IPv4 addresses first: on Wi-Fi networks where IPv6 packets are silently dropped,
    // default DNS order causes OkHttp to stall ~60s on AAAA before falling back to IPv4.
    private val ipv4FirstDns = object : okhttp3.Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val all = okhttp3.Dns.SYSTEM.lookup(hostname)
            val v4 = all.filterIsInstance<Inet4Address>()
            return if (v4.isNotEmpty()) v4 + all.filterNot { it is Inet4Address } else all
        }
    }

    private val client = OkHttpClient.Builder()
        .dns(ipv4FirstDns)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .build()

    private val mainHandler = Handler(Looper.getMainLooper())

    private val _status = MutableStateFlow("idle")
    val status: StateFlow<String> = _status.asStateFlow()

    private val _errorMessage = MutableStateFlow<String?>(null)
    val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

    private val _captionState = MutableStateFlow(CaptionState())
    val captionState: StateFlow<CaptionState> = _captionState.asStateFlow()

    private val _audioLevel = MutableStateFlow(0f)
    val audioLevel: StateFlow<Float> = _audioLevel.asStateFlow()

    private val _reconnectCount = MutableStateFlow(0)
    val reconnectCount: StateFlow<Int> = _reconnectCount.asStateFlow()

    private val _activeAudioSourceLabel = MutableStateFlow("Chờ")
    val activeAudioSourceLabel: StateFlow<String> = _activeAudioSourceLabel.asStateFlow()

    private var appContext: Context? = null
    private var activeSocket: WebSocket? = null
    private var audioRecord: AudioRecord? = null
    private var audioThread: Thread? = null

    private val wantStreaming = AtomicBoolean(false)
    private val sessionReady = AtomicBoolean(false)
    private val isRecording = AtomicBoolean(false)

    private var reconnectAttempts = 0
    private var useAudioTranscriptFallback = true
    private var didAttemptFallbackThisSession = false
    private var setupCompleted = false
    private var sessionResumptionHandle: String? = null
    private var connectStartedAtMs = 0L
    private var firstFinalInAtMs = -1L
    private var firstViAtMs = -1L

    private val reconnectRunnable = Runnable {
        if (wantStreaming.get()) {
            connectSocket(isReconnect = true, useFallback = useAudioTranscriptFallback)
        }
    }

    private val refreshRunnable = Runnable {
        if (wantStreaming.get()) {
            scheduleReconnect(immediate = true)
        }
    }

    fun start(context: Context, projection: MediaProjection? = MediaProjectionHolder.activeProjection) {
        appContext = context.applicationContext
        val apiKey = SublineConfig.getApiKey(context)
        if (apiKey.isEmpty()) {
            _status.value = "error"
            _errorMessage.value = "Chưa nhập Gemini API Key. Hãy mở Cài đặt để dán API key và tên model."
            return
        }

        if (wantStreaming.get()) return
        wantStreaming.set(true)
        reconnectAttempts = 0
        useAudioTranscriptFallback = true
        didAttemptFallbackThisSession = false
        sessionResumptionHandle = null
        _errorMessage.value = null
        _status.value = "connecting"

        val preferSystem = SublineConfig.getAudioSource(context) == SublineConfig.AUDIO_SYSTEM
        // Start WebSocket handshake FIRST so DNS/TLS overlaps with AudioRecord initialization
        connectSocket(isReconnect = false, useFallback = true)
        startAudioCapture(preferSystem, projection)
    }

    fun stop() {
        wantStreaming.set(false)
        sessionReady.set(false)
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(refreshRunnable)
        stopAudioCapture()
        closeSocket()
        _audioLevel.value = 0f
        _status.value = "idle"
        _errorMessage.value = null
    }

    fun toggle(context: Context) {
        if (wantStreaming.get()) stop() else start(context)
    }

    fun isActive(): Boolean = wantStreaming.get()

    fun breakSentence() {
        // Local break only: sending audioStreamEnd=true mid-stream causes gemini-4-live
        // to close the WebSocket session.
        _captionState.value = NativeCaptionEngine.manualBreakSentence(_captionState.value)
    }

    fun clearActive(clearHistory: Boolean = false) {
        _captionState.value = NativeCaptionEngine.clearActive(_captionState.value, clearHistory)
    }

    private fun closeSocket() {
        val old = activeSocket
        activeSocket = null
        sessionReady.set(false)
        try {
            old?.close(1000, "Client stopped")
        } catch (_: Throwable) {
        }
    }

    private fun scheduleReconnect(immediate: Boolean) {
        if (!wantStreaming.get()) return
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(refreshRunnable)

        if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
            wantStreaming.set(false)
            stopAudioCapture()
            closeSocket()
            _status.value = "error"
            _errorMessage.value = "Mất kết nối lặp lại nhiều lần. Vui lòng kiểm tra mạng, API key và tên model."
            return
        }

        val delayMs = if (immediate) {
            100L
        } else {
            min(4000.0, 300.0 * 1.6.pow(reconnectAttempts.toDouble())).toLong()
        }
        reconnectAttempts += 1
        _status.value = "reconnecting"
        mainHandler.postDelayed(reconnectRunnable, delayMs)
    }

    private fun connectSocket(isReconnect: Boolean, useFallback: Boolean) {
        val ctx = appContext ?: return
        val apiKey = SublineConfig.getApiKey(ctx)
        val modelName = SublineConfig.getModelName(ctx).removePrefix("models/")
        if (apiKey.isEmpty()) {
            wantStreaming.set(false)
            stopAudioCapture()
            _status.value = "error"
            _errorMessage.value = "Thiếu Gemini API Key."
            return
        }

        closeSocket()
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(refreshRunnable)
        setupCompleted = false
        connectStartedAtMs = System.currentTimeMillis()
        firstFinalInAtMs = -1L
        firstViAtMs = -1L
        _status.value = if (isReconnect) "reconnecting" else "connecting"

        val encodedKey = URLEncoder.encode(apiKey, "UTF-8")
        val url = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=$encodedKey"
        val request = Request.Builder().url(url).build()

        val ws = client.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    val openMs = System.currentTimeMillis() - connectStartedAtMs
                    Log.d("SublineLive", "WebSocket onOpen in ${openMs}ms model=$modelName fallback=$useFallback")
                    if (activeSocket !== webSocket || !wantStreaming.get()) {
                        webSocket.close(1000, "Stale socket")
                        return
                    }
                    sendSetupMessage(webSocket, modelName, useFallback, isReconnect)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (activeSocket !== webSocket || !wantStreaming.get()) return
                    Log.d("SublineLive", "WS txt: ${text.take(240)}")
                    handleServerJson(text, isReconnect, useFallback)
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    if (activeSocket !== webSocket || !wantStreaming.get()) return
                    val text = bytes.utf8()
                    // Skip logging massive 16KB silent inlineData PCM frames to avoid Logcat spam
                    if (!text.contains("\"inlineData\"")) {
                        Log.d("SublineLive", "WS bin(${bytes.size}): ${text.take(240)}")
                    }
                    handleServerJson(text, isReconnect, useFallback)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    Log.e("SublineLive", "WebSocket onFailure code=${response?.code} msg=${t.message}", t)
                    if (activeSocket !== webSocket || !wantStreaming.get()) return
                    sessionReady.set(false)
                    val code = response?.code
                    val msg = t.message ?: "Lỗi kết nối WebSocket"
                    if (code == 401 || code == 403 || code == 404) {
                        wantStreaming.set(false)
                        stopAudioCapture()
                        _status.value = "error"
                        _errorMessage.value = "Lỗi ($code): $msg"
                    } else {
                        _errorMessage.value = msg
                        scheduleReconnect(immediate = false)
                    }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    Log.w("SublineLive", "WebSocket onClosed code=$code reason=$reason setupDone=$setupCompleted")
                    if (activeSocket !== webSocket) return
                    activeSocket = null
                    sessionReady.set(false)
                    if (!wantStreaming.get()) return

                    // If model rejects AUDIO modality (code 1007), try TEXT modality once; vice versa.
                    if (!setupCompleted && !didAttemptFallbackThisSession && code == 1007) {
                        didAttemptFallbackThisSession = true
                        val nextFallback = !useFallback
                        useAudioTranscriptFallback = nextFallback
                        mainHandler.post {
                            if (wantStreaming.get()) {
                                connectSocket(isReconnect = false, useFallback = nextFallback)
                            }
                        }
                        return
                    }

                    val isFatalConfigError = code == 1008 ||
                        Regex("API_KEY|PERMISSION_DENIED|NOT_FOUND|invalid|not supported", RegexOption.IGNORE_CASE).containsMatchIn(reason)
                    if (isFatalConfigError) {
                        wantStreaming.set(false)
                        stopAudioCapture()
                        _status.value = "error"
                        _errorMessage.value = reason.ifEmpty { "Lỗi cấu hình model hoặc API key (code $code)." }
                    } else {
                        _errorMessage.value = reason.ifEmpty { "Ngắt kết nối (code $code) — đang thử lại..." }
                        scheduleReconnect(immediate = false)
                    }
                }
            },
        )
        activeSocket = ws
    }

    private fun sendSetupMessage(
        webSocket: WebSocket,
        modelName: String,
        useFallback: Boolean,
        isReconnect: Boolean,
    ) {
        val recentVi = NativeCaptionEngine.getContinuitySentences(_captionState.value.history, 3)
        val systemInstructionText = NativeCaptionEngine.buildInterpreterSystemInstruction(recentVi)

        val generationConfig = JSONObject()
            .put("responseModalities", JSONArray().put(if (useFallback) "AUDIO" else "TEXT"))
        if (useFallback) {
            generationConfig.put("speechConfig", JSONObject().put("languageCode", "vi-VN"))
        } else {
            generationConfig.put("thinkingConfig", JSONObject().put("thinkingLevel", "MINIMAL"))
        }

        val realtimeInputConfig = JSONObject()
            .put("activityHandling", "NO_INTERRUPTION")
            .put(
                "automaticActivityDetection",
                JSONObject()
                    .put("endOfSpeechSensitivity", "END_SENSITIVITY_HIGH")
                    .put("silenceDurationMs", 200)
                    .put("prefixPaddingMs", 40),
            )

        val sessionResumption = JSONObject()
        val handle = if (isReconnect) sessionResumptionHandle else null
        if (!handle.isNullOrEmpty()) {
            sessionResumption.put("handle", handle)
        }

        val setup = JSONObject()
            .put("model", "models/$modelName")
            .put("generationConfig", generationConfig)
            .put("realtimeInputConfig", realtimeInputConfig)
            .put("sessionResumption", sessionResumption)
            .put("inputAudioTranscription", JSONObject())
            .put(
                "systemInstruction",
                JSONObject().put(
                    "parts",
                    JSONArray().put(JSONObject().put("text", systemInstructionText)),
                ),
            )

        if (useFallback) {
            setup.put("outputAudioTranscription", JSONObject())
        }

        val root = JSONObject().put("setup", setup)
        webSocket.send(root.toString())
    }

    private fun handleServerJson(raw: String, isReconnect: Boolean, useFallback: Boolean) {
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return

        if (json.has("setupComplete") && !setupCompleted) {
            setupCompleted = true
            sessionReady.set(true)
            reconnectAttempts = 0
            if (isReconnect) {
                _reconnectCount.value = _reconnectCount.value + 1
            }
            val setupMs = System.currentTimeMillis() - connectStartedAtMs
            Log.d("SublineLive", "setupComplete in ${setupMs}ms! Streaming audio now.")
            _status.value = "listening"
            _errorMessage.value = null
            mainHandler.removeCallbacks(refreshRunnable)
            mainHandler.postDelayed(refreshRunnable, PROACTIVE_REFRESH_MS)
        }

        val resumption = json.optJSONObject("sessionResumptionUpdate")
        if (resumption != null && resumption.optBoolean("resumable", false)) {
            val handle = resumption.optString("newHandle", "")
            if (handle.isNotEmpty()) {
                sessionResumptionHandle = handle
            }
        }

        if (json.has("goAway")) {
            mainHandler.post {
                if (wantStreaming.get()) scheduleReconnect(immediate = true)
            }
            return
        }

        val serverContent = json.optJSONObject("serverContent") ?: return

        val interimInput = serverContent.optJSONObject("interimInputTranscription")?.optString("text").orEmpty()
        if (interimInput.isNotEmpty()) {
            _captionState.value = NativeCaptionEngine.applyInterimInput(_captionState.value, interimInput)
        }

        val finalInput = serverContent.optJSONObject("inputTranscription")?.optString("text").orEmpty()
        if (finalInput.isNotEmpty()) {
            if (firstFinalInAtMs < 0L) {
                firstFinalInAtMs = System.currentTimeMillis() - connectStartedAtMs
                Log.d("SublineLive", "firstFinalIn at +${firstFinalInAtMs}ms")
            }
            _captionState.value = NativeCaptionEngine.applyFinalizedInput(_captionState.value, finalInput)
        }

        val parts = serverContent.optJSONObject("modelTurn")?.optJSONArray("parts")
        if (parts != null) {
            for (i in 0 until parts.length()) {
                val part = parts.optJSONObject(i) ?: continue
                if (part.optBoolean("thought", false)) continue
                val text = part.optString("text", "")
                if (text.isNotEmpty()) {
                    if (firstViAtMs < 0L) {
                        firstViAtMs = System.currentTimeMillis() - connectStartedAtMs
                        val delta = if (firstFinalInAtMs >= 0L) firstViAtMs - firstFinalInAtMs else -1L
                        Log.d("SublineLive", "firstViDelta at +${firstViAtMs}ms (afterIn=${delta}ms)")
                    }
                    _captionState.value = NativeCaptionEngine.applyTranslationDelta(_captionState.value, text)
                }
            }
        }

        if (useFallback) {
            val outTranscript = serverContent.optJSONObject("outputTranscription")?.optString("text").orEmpty()
            if (outTranscript.isNotEmpty()) {
                if (firstViAtMs < 0L) {
                    firstViAtMs = System.currentTimeMillis() - connectStartedAtMs
                    val delta = if (firstFinalInAtMs >= 0L) firstViAtMs - firstFinalInAtMs else -1L
                    Log.d("SublineLive", "firstViDelta at +${firstViAtMs}ms (afterIn=${delta}ms)")
                }
                _captionState.value = NativeCaptionEngine.applyTranslationDelta(_captionState.value, outTranscript)
            }
        }

        if (serverContent.optBoolean("turnComplete", false) ||
            serverContent.optBoolean("generationComplete", false)
        ) {
            _captionState.value = NativeCaptionEngine.applyTurnComplete(_captionState.value)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioCapture(preferSystemAudio: Boolean, projection: MediaProjection?) {
        stopAudioCapture()
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        ).coerceAtLeast(CHUNK_BYTES)

        var usedSystemAudio = false
        var recorder: AudioRecord? = null

        if (preferSystemAudio && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && projection != null) {
            recorder = runCatching {
                val captureConfig = AudioPlaybackCaptureConfiguration.Builder(projection)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                    .addMatchingUsage(AudioAttributes.USAGE_GAME)
                    .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                    .build()
                val audioFormat = AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .build()
                AudioRecord.Builder()
                    .setAudioPlaybackCaptureConfig(captureConfig)
                    .setAudioFormat(audioFormat)
                    .setBufferSizeInBytes(minBuf)
                    .build()
                    .also { rec ->
                        if (rec.state != AudioRecord.STATE_INITIALIZED) {
                            rec.release()
                            error("System AudioRecord failed to initialize")
                        }
                        usedSystemAudio = true
                    }
            }.getOrNull()
        }

        if (recorder == null) {
            recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf,
                )
            } catch (_: Throwable) {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf,
                )
            }
        }

        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            _status.value = "error"
            _errorMessage.value = "Không thể khởi tạo nguồn thu âm (16kHz PCM)."
            wantStreaming.set(false)
            return
        }

        _activeAudioSourceLabel.value = if (usedSystemAudio) "Hệ thống" else "Micro"
        audioRecord = recorder
        isRecording.set(true)
        recorder.startRecording()

        audioThread = Thread {
            runCatching {
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO)
            }
            val buffer = ByteArray(CHUNK_BYTES)
            var lastMeterAt = 0L
            while (isRecording.get() && wantStreaming.get()) {
                val read = recorder.read(buffer, 0, CHUNK_BYTES)
                if (read > 0) {
                    val now = System.currentTimeMillis()
                    if (now - lastMeterAt >= 80L) {
                        lastMeterAt = now
                        _audioLevel.value = computeRms(buffer, read)
                    }

                    val ws = activeSocket
                    // Backpressure guard: drop stale audio instead of letting latency snowball
                    if (ws != null && sessionReady.get() && ws.queueSize() < MAX_WS_QUEUE_BYTES) {
                        val b64 = Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP)
                        val msg = JSONObject().put(
                            "realtimeInput",
                            JSONObject().put(
                                "audio",
                                JSONObject()
                                    .put("mimeType", "audio/pcm;rate=16000")
                                    .put("data", b64),
                            ),
                        )
                        ws.send(msg.toString())
                    }
                }
            }
        }.apply {
            name = "SublinePcmCapture"
            isDaemon = true
            start()
        }
    }

    private fun stopAudioCapture() {
        isRecording.set(false)
        audioThread?.let { t ->
            runCatching { t.join(300) }
        }
        audioThread = null
        audioRecord?.let { rec ->
            runCatching {
                if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    rec.stop()
                }
                rec.release()
            }
        }
        audioRecord = null
    }

    private fun computeRms(pcm: ByteArray, length: Int): Float {
        val sampleCount = length / 2
        if (sampleCount == 0) return 0f
        var sumSq = 0.0
        var i = 0
        while (i + 1 < length) {
            val lo = pcm[i].toInt() and 0xFF
            val hi = pcm[i + 1].toInt()
            val sample = ((hi shl 8) or lo) / 32768.0
            sumSq += sample * sample
            i += 2
        }
        val rms = sqrt(sumSq / sampleCount).toFloat()
        return (rms * 4.0f).coerceIn(0f, 1f)
    }
}
