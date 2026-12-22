import type { ConnectionStatus, DisplayMode, SubtitleSize } from './captionEngine';

export interface LaunchFlags {
  overlay: boolean;
  nativeHost: boolean;
  autostart: boolean;
}

export interface SublineNativeBridgeApi {
  toggleMic: () => void;
  startListening: () => void;
  stopListening: () => void;
  cycleDisplayMode: () => void;
  setDisplayMode: (mode: DisplayMode) => void;
  setSubtitleSize: (size: SubtitleSize) => void;
  breakSentence: () => void;
  clear: () => void;
  startSimulation: () => void;
  stopSimulation: () => void;
}

export interface AndroidSublineInterface {
  onStateChanged?: (status: ConnectionStatus, displayMode: DisplayMode) => void;
  requestExitOverlay?: () => void;
}

declare global {
  interface Window {
    SublineNativeBridge?: SublineNativeBridgeApi;
    AndroidSubline?: AndroidSublineInterface;
  }
}

/**
 * Parses URL query flags used when Subline is hosted inside the Android
 * floating overlay WebView (`?overlay=1&native=1&autostart=1`).
 */
export function parseLaunchFlags(search: string): LaunchFlags {
  const params = new URLSearchParams(search);
  const isTruthy = (key: string): boolean => {
    const value = params.get(key)?.trim().toLowerCase();
    return value === '1' || value === 'true';
  };

  return {
    overlay: isTruthy('overlay'),
    nativeHost: isTruthy('native'),
    autostart: isTruthy('autostart'),
  };
}

/**
 * Safely notifies the Android @JavascriptInterface when live caption status or
 * language display mode updates, without throwing in standard web browsers.
 */
export function notifyAndroidHostState(
  status: ConnectionStatus,
  displayMode: DisplayMode,
  host: AndroidSublineInterface | undefined = typeof window !== 'undefined'
    ? window.AndroidSubline
    : undefined,
): void {
  try {
    host?.onStateChanged?.(status, displayMode);
  } catch {
    // Ignore bridge errors if host detaches during teardown
  }
}
