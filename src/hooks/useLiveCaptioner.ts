import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyFinalizedInput,
  applyInterimInput,
  applyTranslationDelta,
  applyTranslationTurnComplete,
  clearCaptions,
  createInitialCaptionState,
  getContinuitySentences,
  manualBreakSentence,
  type CaptionState,
  type ConnectionStatus,
} from '../utils/captionEngine';
import {
  LIVE_CHUNK_SAMPLES_16K,
  PcmChunkAccumulator,
  TARGET_SAMPLE_RATE,
  calculateRmsLevel,
  int16ToBase64,
} from '../utils/pcm';

const PROACTIVE_REFRESH_MS = 9.5 * 60 * 1000; // Refresh gracefully before the ~10 min WebSocket session cap
const MAX_RECONNECT_ATTEMPTS = 8;

const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
`;

interface ServerEvent {
  type:
    | 'ready'
    | 'interim_input'
    | 'final_input'
    | 'translation_delta'
    | 'turn_complete'
    | 'interrupted'
    | 'go_away'
    | 'session_resumption'
    | 'session_closed'
    | 'error'
    | 'stopped'
    | 'pong';
  text?: string;
  handle?: string;
  message?: string;
  fatal?: boolean;
  shouldReconnect?: boolean;
  code?: number;
  reason?: string;
  contextCount?: number;
}

const DEMO_SCRIPT: Array<{
  enDrafts: string[];
  enFinal: string;
  viChunks: string[];
}> = [
  {
    enDrafts: [
      'Welcome everyone to our quarterly',
      'Welcome everyone to our quarterly engineering walkthrough',
    ],
    enFinal: 'Welcome everyone to our quarterly engineering walkthrough.',
    viChunks: [
      'Chào mừng mọi người đến với ',
      'buổi giới thiệu kỹ thuật ',
      'hàng quý của chúng tôi.',
    ],
  },
  {
    enDrafts: [
      'Today we will review how low-latency',
      'Today we will review how low-latency streaming handles live video',
    ],
    enFinal:
      'Today we will review how low-latency streaming handles live video without covering the presenter.',
    viChunks: [
      'Hôm nay chúng ta sẽ xem cách ',
      'truyền phát độ trễ thấp xử lý video trực tiếp ',
      'mà không che mất diễn giả.',
    ],
  },
  {
    enDrafts: [
      'Notice how draft words stay muted',
      'Notice how draft words stay muted and snap to bold once finalized',
    ],
    enFinal: 'Notice how draft words stay muted and snap to bold once finalized.',
    viChunks: [
      'Hãy chú ý cách các từ nháp hiển thị chữ nghiêng mờ ',
      'và chuyển sang chữ đậm sắc nét ',
      'ngay khi câu hoàn tất.',
    ],
  },
  {
    enDrafts: [
      'If the connection ever refreshes after ten minutes',
      'If the connection ever refreshes after ten minutes, the last three sentences preserve context',
    ],
    enFinal:
      'If the connection ever refreshes after ten minutes, the last three sentences preserve context.',
    viChunks: [
      'Nếu kết nối tự làm mới sau mười phút, ',
      'ba câu dịch gần nhất sẽ được giữ lại ',
      'để đảm bảo mạch ngữ cảnh liền mạch.',
    ],
  },
];

export function useLiveCaptioner() {
  const [status, setStatus] = useState<ConnectionStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [lastContextInjected, setLastContextInjected] = useState<string[]>([]);
  const [captionState, setCaptionState] = useState<CaptionState>(() => createInitialCaptionState());
  const [isSimulating, setIsSimulating] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const sessionReadyRef = useRef(false);
  const sessionHandleRef = useRef<string | undefined>(undefined);
  const wantStreamingRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  const uptimeTimerRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const scriptNodeRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const accumulatorRef = useRef<PcmChunkAccumulator>(
    new PcmChunkAccumulator(LIVE_CHUNK_SAMPLES_16K, TARGET_SAMPLE_RATE),
  );
  const lastLevelUpdateRef = useRef(0);

  const historyRef = useRef(captionState.history);
  historyRef.current = captionState.history;

  const simTimersRef = useRef<number[]>([]);

  const clearSimTimers = useCallback(() => {
    for (const id of simTimersRef.current) {
      window.clearTimeout(id);
    }
    simTimersRef.current = [];
  }, []);

  const stopSimulation = useCallback(() => {
    clearSimTimers();
    setIsSimulating(false);
    setAudioLevel(0);
  }, [clearSimTimers]);

  const clearReconnectTimers = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  const stopUptimeClock = useCallback(() => {
    if (uptimeTimerRef.current !== null) {
      window.clearInterval(uptimeTimerRef.current);
      uptimeTimerRef.current = null;
    }
    sessionStartedAtRef.current = null;
    setSessionSeconds(0);
  }, []);

  const startUptimeClock = useCallback(() => {
    stopUptimeClock();
    sessionStartedAtRef.current = Date.now();
    uptimeTimerRef.current = window.setInterval(() => {
      if (sessionStartedAtRef.current !== null) {
        setSessionSeconds(Math.floor((Date.now() - sessionStartedAtRef.current) / 1000));
      }
    }, 1000);
  }, [stopUptimeClock]);

  const teardownAudio = useCallback(() => {
    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null;
        workletNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      workletNodeRef.current = null;
    }
    if (scriptNodeRef.current) {
      try {
        scriptNodeRef.current.onaudioprocess = null;
        scriptNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      scriptNodeRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      sourceNodeRef.current = null;
    }
    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // ignore
      }
      silentGainRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    accumulatorRef.current.reset();
    setAudioLevel(0);
  }, []);

  const closeSocket = useCallback((sendStop: boolean) => {
    sessionReadyRef.current = false;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        if (sendStop && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'stop' }));
        }
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore
      }
    }
  }, []);

  const connectWebSocketRef = useRef<(isReconnect: boolean) => void>(() => {});

  const scheduleReconnect = useCallback((immediate: boolean = false) => {
    if (!wantStreamingRef.current) return;
    clearReconnectTimers();

    if (reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS) {
      wantStreamingRef.current = false;
      teardownAudio();
      stopUptimeClock();
      setStatus('error');
      setErrorMessage('Connection was interrupted repeatedly. Click Start Listening to retry.');
      return;
    }

    const attempt = reconnectAttemptsRef.current;
    reconnectAttemptsRef.current += 1;
    setStatus('reconnecting');

    const delayMs = immediate ? 150 : Math.min(5000, 600 * Math.pow(1.8, attempt));
    reconnectTimerRef.current = window.setTimeout(() => {
      if (!wantStreamingRef.current) return;
      connectWebSocketRef.current(true);
    }, delayMs);
  }, [clearReconnectTimers, stopUptimeClock, teardownAudio]);

  const connectWebSocket = useCallback(
    (isReconnect: boolean) => {
      closeSocket(false);
      clearReconnectTimers();

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/live`;

      setStatus(isReconnect ? 'reconnecting' : 'connecting');
      setErrorMessage(null);

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws || !wantStreamingRef.current) {
          ws.close();
          return;
        }
        const recentTranslations = getContinuitySentences(historyRef.current, 3);
        setLastContextInjected(recentTranslations);
        ws.send(
          JSON.stringify({
            type: 'start',
            recentTranslations,
            sessionHandle: isReconnect ? sessionHandleRef.current : undefined,
          }),
        );
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        let msg: ServerEvent;
        try {
          msg = JSON.parse(String(event.data)) as ServerEvent;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'ready':
            sessionReadyRef.current = true;
            reconnectAttemptsRef.current = 0;
            if (isReconnect) {
              setReconnectCount((c) => c + 1);
            }
            setStatus('listening');
            setErrorMessage(null);
            startUptimeClock();
            // Schedule proactive refresh before the ~10 min Gemini Live session limit
            refreshTimerRef.current = window.setTimeout(() => {
              if (wantStreamingRef.current) {
                scheduleReconnect(true);
              }
            }, PROACTIVE_REFRESH_MS);
            break;

          case 'interim_input':
            if (typeof msg.text === 'string') {
              setCaptionState((prev) => applyInterimInput(prev, msg.text!));
            }
            break;

          case 'final_input':
            if (typeof msg.text === 'string') {
              setCaptionState((prev) => applyFinalizedInput(prev, msg.text!));
            }
            break;

          case 'translation_delta':
            if (typeof msg.text === 'string') {
              setCaptionState((prev) => applyTranslationDelta(prev, msg.text!));
            }
            break;

          case 'turn_complete':
            setCaptionState((prev) => applyTranslationTurnComplete(prev));
            break;

          case 'session_resumption':
            if (typeof msg.handle === 'string' && msg.handle.length > 0) {
              sessionHandleRef.current = msg.handle;
            }
            break;

          case 'go_away':
            // Server warned session is nearing its time limit: reconnect seamlessly now
            if (wantStreamingRef.current) {
              scheduleReconnect(true);
            }
            break;

          case 'session_closed':
            sessionReadyRef.current = false;
            if (wantStreamingRef.current) {
              if (msg.shouldReconnect === false) {
                wantStreamingRef.current = false;
                teardownAudio();
                stopUptimeClock();
                setStatus('error');
                setErrorMessage(
                  msg.reason || 'Live session closed due to configuration or API key error.',
                );
              } else {
                scheduleReconnect(false);
              }
            }
            break;

          case 'error':
            if (msg.fatal) {
              wantStreamingRef.current = false;
              closeSocket(false);
              teardownAudio();
              stopUptimeClock();
              setStatus('error');
              setErrorMessage(msg.message || 'Unable to connect to Gemini Live.');
            } else {
              setErrorMessage(msg.message || 'Temporary Live API interruption.');
            }
            break;
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        // Let onclose handle reconnect or terminal error cleanly
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        sessionReadyRef.current = false;
        if (wantStreamingRef.current) {
          scheduleReconnect(false);
        }
      };
    },
    [
      clearReconnectTimers,
      closeSocket,
      scheduleReconnect,
      startUptimeClock,
      stopUptimeClock,
      teardownAudio,
    ],
  );

  connectWebSocketRef.current = connectWebSocket;

  const handleAudioSamples = useCallback((samples: Float32Array, sampleRate: number) => {
    const now = performance.now();
    if (now - lastLevelUpdateRef.current >= 60) {
      lastLevelUpdateRef.current = now;
      setAudioLevel(calculateRmsLevel(samples));
    }

    const pcmChunks = accumulatorRef.current.push(samples, sampleRate);
    if (pcmChunks.length === 0) return;

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !sessionReadyRef.current) {
      return;
    }

    for (const chunk of pcmChunks) {
      const base64 = int16ToBase64(chunk);
      ws.send(JSON.stringify({ type: 'audio', data: base64 }));
    }
  }, []);

  const setupMicrophone = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone capture is not supported in this browser.');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    mediaStreamRef.current = stream;

    const AudioCtxCtor =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) {
      throw new Error('Web Audio API is unavailable in this browser.');
    }

    const audioCtx = new AudioCtxCtor({ sampleRate: TARGET_SAMPLE_RATE });
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    audioCtxRef.current = audioCtx;
    accumulatorRef.current.reset();

    const source = audioCtx.createMediaStreamSource(stream);
    sourceNodeRef.current = source;

    // Route through a zero-gain node so audio graph runs without echoing mic to speakers
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(audioCtx.destination);
    silentGainRef.current = silentGain;

    if (audioCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(blob);
        try {
          await audioCtx.audioWorklet.addModule(blobUrl);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
        const workletNode = new AudioWorkletNode(audioCtx, 'pcm-capture-processor');
        workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) {
            handleAudioSamples(event.data, audioCtx.sampleRate);
          }
        };
        source.connect(workletNode);
        workletNode.connect(silentGain);
        workletNodeRef.current = workletNode;
        return;
      } catch {
        // Fall through cleanly to ScriptProcessorNode fallback
      }
    }

    const scriptNode = audioCtx.createScriptProcessor(2048, 1, 1);
    scriptNode.onaudioprocess = (e) => {
      const channelData = e.inputBuffer.getChannelData(0);
      handleAudioSamples(channelData, audioCtx.sampleRate);
    };
    source.connect(scriptNode);
    scriptNode.connect(silentGain);
    scriptNodeRef.current = scriptNode;
  }, [handleAudioSamples]);

  const startListening = useCallback(async () => {
    stopSimulation();
    if (wantStreamingRef.current) return;

    setErrorMessage(null);
    setStatus('connecting');
    wantStreamingRef.current = true;
    reconnectAttemptsRef.current = 0;

    try {
      // Open WebSocket in parallel with mic initialization to overlap TLS/DNS handshake
      connectWebSocket(false);
      await setupMicrophone();
      if (!wantStreamingRef.current) {
        teardownAudio();
        return;
      }
    } catch (err) {
      wantStreamingRef.current = false;
      teardownAudio();
      setStatus('error');
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setErrorMessage('Microphone permission denied. Allow mic access in your browser and try again.');
      } else if (err instanceof DOMException && err.name === 'NotFoundError') {
        setErrorMessage('No microphone detected. Connect an audio input device and retry.');
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to initialize microphone.');
      }
    }
  }, [connectWebSocket, setupMicrophone, stopSimulation, teardownAudio]);

  const stopListening = useCallback(() => {
    wantStreamingRef.current = false;
    sessionHandleRef.current = undefined;
    clearReconnectTimers();
    closeSocket(true);
    teardownAudio();
    stopUptimeClock();
    setStatus('idle');
    setErrorMessage(null);
  }, [clearReconnectTimers, closeSocket, stopUptimeClock, teardownAudio]);

  const breakSentence = useCallback(() => {
    setCaptionState((prev) => manualBreakSentence(prev));
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && sessionReadyRef.current) {
      ws.send(JSON.stringify({ type: 'break' }));
    }
  }, []);

  const clearAll = useCallback((clearHistory: boolean = false) => {
    setCaptionState((prev) => clearCaptions(prev, clearHistory));
  }, []);

  const startSimulation = useCallback(() => {
    if (wantStreamingRef.current) {
      stopListening();
    }
    clearSimTimers();
    setIsSimulating(true);
    setErrorMessage(null);

    let elapsed = 80;
    for (let sIdx = 0; sIdx < DEMO_SCRIPT.length; sIdx++) {
      const item = DEMO_SCRIPT[sIdx];

      // Stream English interim drafts first
      for (const draft of item.enDrafts) {
        const t = elapsed;
        simTimersRef.current.push(
          window.setTimeout(() => {
            setAudioLevel(0.42 + (sIdx % 3) * 0.14);
            setCaptionState((prev) => applyInterimInput(prev, draft));
          }, t),
        );
        elapsed += 520;
      }

      // Finalize English source
      const finalizeEnAt = elapsed;
      simTimersRef.current.push(
        window.setTimeout(() => {
          setAudioLevel(0.58);
          setCaptionState((prev) => applyFinalizedInput(prev, item.enFinal));
        }, finalizeEnAt),
      );
      elapsed += 320;

      // Stream Vietnamese translation chunks
      for (const chunk of item.viChunks) {
        const chunkAt = elapsed;
        simTimersRef.current.push(
          window.setTimeout(() => {
            setAudioLevel(0.32);
            setCaptionState((prev) => applyTranslationDelta(prev, chunk));
          }, chunkAt),
        );
        elapsed += 460;
      }

      // Complete turn
      const doneAt = elapsed;
      simTimersRef.current.push(
        window.setTimeout(() => {
          setAudioLevel(0.12);
          setCaptionState((prev) => applyTranslationTurnComplete(prev));
        }, doneAt),
      );
      elapsed += 750;
    }

    simTimersRef.current.push(
      window.setTimeout(() => {
        setIsSimulating(false);
        setAudioLevel(0);
      }, elapsed),
    );
  }, [clearSimTimers, stopListening]);

  useEffect(() => {
    return () => {
      wantStreamingRef.current = false;
      clearSimTimers();
      clearReconnectTimers();
      closeSocket(true);
      teardownAudio();
      stopUptimeClock();
    };
  }, [clearReconnectTimers, clearSimTimers, closeSocket, stopUptimeClock, teardownAudio]);

  return {
    status,
    errorMessage,
    audioLevel,
    sessionSeconds,
    reconnectCount,
    lastContextInjected,
    captionState,
    isSimulating,
    startListening,
    stopListening,
    breakSentence,
    clearAll,
    startSimulation,
    stopSimulation,
  };
}
