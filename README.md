# Subline

Real-time simultaneous speech translation into Vietnamese subtitles for **Android (floating overlay over YouTube, TikTok, and any app)** and **Web**.

Powered by **Gemini 4 Live Translate** (`gemini-4-live-translate`) over `BidiGenerateContent` WebSocket.

---

## Features

- **Low-latency simultaneous translation** (`~235–480 ms` after source phrases) using `gemini-4-live-translate` instead of turn-based conversational live models.
- **Standalone Android Overlay** (`android/`):
  - Captures system audio (`AudioPlaybackCapture`) or microphone directly to the Gemini Live API with **no backend server required**.
  - Transparent click-through centered subtitles (`FLAG_NOT_TOUCHABLE`) at the bottom of the screen.
  - **1-sentence / 1–2 line modern subtitle layout**: clears completed sentences cleanly when a new sentence begins, prevents word-gluing across chunks, and keeps short lines on 1 line / long sentences on 2 centered lines.
  - **Flicker-free floating bubble & menu**: separate fixed `46dp × 46dp` mic bubble window and lightweight overlay menu window (`FLAG_NOT_TOUCHABLE` + `View.INVISIBLE` on close to avoid Surface destroy flicker).
  - **Quick Settings Tile** for fast launch.
- **Web Studio** (`server.ts` + `src/`):
  - React + Vite frontend with Express/WebSocket proxy to Gemini Live (`60ms` 16kHz PCM streaming).
  - Parallel mic + WebSocket startup, proactive session refresh (~9.5 min), and transcript history.
- **Display modes**: `VI` (Vietnamese only), `EN` (source only), `EN+VI` (bilingual).

---

## Key Technical Optimizations

| Problem | Root Cause | Fix |
|---|---|---|
| High translation latency & truncated lines on continuous video | `gemini-4-live` waits for turn-taking silence (VAD) and interrupts output on barge-in | Switched default model to `gemini-4-live-translate` with `realtimeInputConfig` (`NO_INTERRUPTION`, `END_SENSITIVITY_HIGH`, `silenceDurationMs: 200`, `prefixPaddingMs: 40`) |
| Chinese → English instead of Vietnamese | `gemini-4-live-translate` defaults to English with long multi-rule English prompts | Added `speechConfig: { languageCode: "vi-VN" }` and simplified the system prompt to a single direct Vietnamese directive |
| Wasted double WebSocket handshake on Web | `gemini-4-live` and `gemini-4-live-translate` reject `responseModalities: ["TEXT"]` (`code 1007`) | Default to `AUDIO` + `outputAudioTranscription` directly (discarding audio bytes) and cache mode flips |
| ~64s connection delay (yellow → green) on Android Wi-Fi | Broken IPv6 route (100% packet loss) caused OkHttp to stall on AAAA lookup before falling back to IPv4 | Added IPv4-first `Dns` resolver and `connectTimeout(5s)` in `GeminiLiveClient.kt` |
| Bubble & menu flicker on open/close | Resizing a single `WRAP_CONTENT` overlay window and calling `removeView` during fade-out | Split into two overlay windows; keep menu Surface alive with `FLAG_NOT_TOUCHABLE` + `View.INVISIBLE` when hidden |
| Mid-stream break closing WebSocket | Sending `audioStreamEnd: true` while continuous audio is streaming closes the session | Handle sentence breaks locally in the caption engine |

---

## Benchmark Summary (PC, 16kHz mono PCM, 60ms chunks)

| Video | Model / Config | `setupComplete` | First Source Text | First VI Translation |
|---|---|---:|---:|---:|
| **English** | `gemini-4-live` (baseline) | 484 ms | *(none in 25s)* | *(none in 25s)* |
| **English** | `gemini-4-live` (tuned VAD) | 562 ms | 9,500 ms | 9,813 ms |
| **English** | **`gemini-4-live-translate`** | **468 ms** | **8,297 ms** | **8,532 ms** (`+235 ms`) |
| **Chinese** | `gemini-4-live` (baseline) | 500 ms | 6,766 ms | 6,766 ms *(truncated)* |
| **Chinese** | `gemini-4-live` (tuned VAD) | 1,094 ms | 2,547 ms | 6,688 ms |
| **Chinese** | **`gemini-4-live-translate` + `vi-VN` + short prompt** | **~437 ms** | **1,375 ms** | **1,688 ms** |

---

## Project Structure

```text
subline/
├── server.ts                          # Express + WebSocket proxy to Gemini Live (v1beta)
├── src/
│   ├── hooks/useLiveCaptioner.ts      # Web Audio capture, WS lifecycle, session resumption
│   ├── utils/captionEngine.ts         # Subtitle state machine & short VI system prompt
│   ├── utils/pcm.ts                   # 16kHz PCM resampling & 60ms live chunking
│   └── components/                    # SubtitleDisplay, OverlayPillBar, TranscriptPanel
└── android/
    └── app/src/main/java/com/subline/live/
        ├── config/SublineConfig.kt    # SharedPreferences (API key, model, mode, audio source)
        ├── live/GeminiLiveClient.kt   # Direct BidiGenerateContent WS + IPv4-first DNS
        ├── live/NativeCaptionEngine.kt# One-sentence centered subtitle engine
        └── overlay/OverlayCaptionService.kt # 2-window bubble/menu + subtitle overlay
```

---

## Run Locally (Web)

**Prerequisites:** Node.js (or Bun) and a Gemini API key.

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and set your key:
   ```env
   GEMINI_API_KEY=your_api_key_here
   ```
3. Start the dev server:
   ```bash
   npm run dev
   ```

---

## Build & Install (Android)

1. Open `android/` in **Android Studio** (or set `JAVA_HOME` to Android Studio's JBR and run Gradle `assembleDebug`).
2. Install the debug APK:
   ```bash
   adb install -r android/app/build/outputs/apk/debug/app-debug.apk
   ```
3. Open **Subline → Cài đặt**:
   - Paste your Gemini API key.
   - Ensure model name is **`gemini-4-live-translate`**.
4. Grant **Microphone** and **Display Over Other Apps** permissions, then tap **Overlay**.
5. Optional latency inspection:
   ```bash
   adb logcat -s SublineLive
   ```

---

## License

Private / personal project.
