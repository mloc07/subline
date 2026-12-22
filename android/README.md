# Subline Android Native Wrapper (Kotlin WebView)

Native Android wrapper for the **Subline** real-time English/Vietnamese live captioning web app, featuring:

- **Transparent Floating Overlay (`OverlayCaptionService`)**: Two-window `TYPE_APPLICATION_OVERLAY` foreground service (`foregroundServiceType="microphone|specialUse"`):
  - Full-width transparent lower-third `WebView` (`android:background="@android:color/transparent"`, `FLAG_NOT_TOUCHABLE`) loading `/?overlay=1&native=1&autostart=1` so all taps, scrubs, and gestures pass directly through to YouTube, TikTok, or any underlying app.
  - Compact, draggable touchable floating pill bar (`WRAP_CONTENT`, no `FLAG_NOT_TOUCHABLE`) synced with React via `window.SublineNativeBridge` and `@JavascriptInterface` (`AndroidSubline`), with Mic toggle, `EN+VI`/`VI`/`EN` cycle, Break Sentence, Clear, vertical subtitle reposition toggle, and Close.
- **Quick Settings Tile (`SublineTileService`)**: Titled **Subline**; toggles the floating caption overlay ON/OFF immediately without opening the app once permissions are granted (and supports one-tap pinning on Android 13+).
- **First-Launch Permissions (`MainActivity` + `PermissionHelper`)**: Guides users cleanly through `RECORD_AUDIO`, `POST_NOTIFICATIONS` (Android 13+), and `SYSTEM_ALERT_WINDOW` ("Display over other apps").

## Build & Run in Android Studio

1. Open the `/android` folder in **Android Studio** (Ladybug or newer, JDK 17).
2. *(Optional)* To point to a custom Subline backend URL (e.g., local emulator dev server), add to `/android/local.properties`:
   ```properties
   SUBLINE_APP_URL=http://10.0.2.2:3000
   ```
   By default, `BuildConfig.SUBLINE_APP_URL` points to your deployed Subline HTTPS URL.
3. Run on a physical Android device (API 26+) or emulator and grant Microphone, Notification, and Display Over Other Apps permissions on first launch.
4. Swipe down Quick Settings -> Edit -> drag **Subline** into your active tiles (or tap **Pin Quick Tile** in the top bar on Android 13+).
