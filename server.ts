import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { buildInterpreterSystemInstruction } from './src/utils/captionEngine.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const LIVE_MODEL = 'gemini-4-live-translate';
const MAX_WS_PAYLOAD_BYTES = 128 * 1024;

// Dedicated module-scope Live API client using v1beta as required by BidiGenerateContent
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

interface ClientMessage {
  type: 'start' | 'audio' | 'break' | 'stop' | 'ping';
  data?: string;
  recentTranslations?: unknown;
  sessionHandle?: string;
}

// gemini-4-live rejects responseModalities: ["TEXT"] with close code 1007.
// Defaulting to AUDIO + outputAudioTranscription avoids a wasted double handshake (~220-500ms).
let preferAudioTranscriptMode = true;

type LiveSession = Awaited<ReturnType<typeof liveAi.live.connect>>;

function sanitizeRecentTranslations(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, 400))
    .filter(Boolean)
    .slice(-3);
}

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      model: LIVE_MODEL,
      configured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  if (IS_PRODUCTION) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  server.on('upgrade', (request, socket, head) => {
    const requestUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (requestUrl.pathname !== '/ws/live') {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (clientWs) => {
    let activeSession: LiveSession | null = null;
    let isClosingClient = false;
    let isIntentionalStop = false;
    let didAttemptAudioTranscriptionFallback = false;

    const closeGeminiSession = () => {
      if (activeSession) {
        const toClose = activeSession;
        activeSession = null;
        try {
          toClose.close();
        } catch {
          // Ignore close errors on already-closed sessions
        }
      }
    };

    const connectGeminiLive = async (
      recentTranslations: string[],
      useSilentAudioFallback: boolean = preferAudioTranscriptMode,
      sessionHandle?: string,
    ) => {
      closeGeminiSession();
      isIntentionalStop = false;

      if (!process.env.GEMINI_API_KEY) {
        safeSend(clientWs, {
          type: 'error',
          code: 'MISSING_API_KEY',
          message: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to start live captioning.',
          fatal: true,
        });
        return;
      }

      const systemInstruction = buildInterpreterSystemInstruction(recentTranslations);
      const connectStartedAt = Date.now();
      let setupCompleted = false;
      let firstInputAt: number | null = null;
      let firstViAt: number | null = null;

      try {
        const realtimeInputConfig = {
          activityHandling: 'NO_INTERRUPTION',
          automaticActivityDetection: {
            endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
            silenceDurationMs: 200,
            prefixPaddingMs: 40,
          },
        };

        const sessionResumption = sessionHandle ? { handle: sessionHandle } : {};

        const config = useSilentAudioFallback
          ? {
              responseModalities: [Modality.AUDIO],
              speechConfig: { languageCode: 'vi-VN' },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              realtimeInputConfig,
              sessionResumption,
              systemInstruction,
            }
          : {
              responseModalities: [Modality.TEXT],
              thinkingConfig: { thinkingLevel: 'MINIMAL' },
              inputAudioTranscription: {},
              realtimeInputConfig,
              sessionResumption,
              systemInstruction,
            };

        const session = await liveAi.live.connect({
          model: LIVE_MODEL,
          config: config as Parameters<typeof liveAi.live.connect>[0]['config'],
          callbacks: {
            onopen: () => {
              console.log(`[SublineLive] WS open in ${Date.now() - connectStartedAt}ms (mode=${useSilentAudioFallback ? 'AUDIO_TX' : 'TEXT'})`);
            },
            onmessage: (message: LiveServerMessage) => {
              if (isClosingClient) return;

              if (message.setupComplete && !setupCompleted) {
                setupCompleted = true;
                console.log(`[SublineLive] setupComplete in ${Date.now() - connectStartedAt}ms`);
                safeSend(clientWs, {
                  type: 'ready',
                  model: LIVE_MODEL,
                  mode: useSilentAudioFallback ? 'TEXT_VIA_TRANSCRIPT' : 'TEXT',
                  contextCount: recentTranslations.length,
                });
              }

              const resumption = (
                message as LiveServerMessage & {
                  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
                }
              ).sessionResumptionUpdate;
              if (resumption?.resumable && resumption.newHandle) {
                safeSend(clientWs, {
                  type: 'session_resumption',
                  handle: resumption.newHandle,
                });
              }

              if (message.goAway) {
                safeSend(clientWs, {
                  type: 'go_away',
                  timeLeft: message.goAway.timeLeft ?? null,
                });
              }

              const content = message.serverContent;
              if (!content) return;

              // Live draft original speech (interimInputTranscription)
              const interimInput = (
                content as LiveServerMessage['serverContent'] & {
                  interimInputTranscription?: { text?: string };
                }
              )?.interimInputTranscription?.text;

              if (interimInput) {
                safeSend(clientWs, {
                  type: 'interim_input',
                  text: interimInput,
                });
              }

              // Finalized original speech (inputTranscription)
              if (content.inputTranscription?.text) {
                if (firstInputAt === null) {
                  firstInputAt = Date.now();
                  console.log(`[SublineLive] firstInput at +${firstInputAt - connectStartedAt}ms`);
                }
                safeSend(clientWs, {
                  type: 'final_input',
                  text: content.inputTranscription.text,
                });
              }

              // Model translated Vietnamese text output (never forward audio bytes)
              for (const part of content.modelTurn?.parts ?? []) {
                const isThought = Boolean((part as { thought?: boolean }).thought);
                if (!isThought && typeof part.text === 'string' && part.text.length > 0) {
                  if (firstViAt === null) {
                    firstViAt = Date.now();
                    console.log(`[SublineLive] firstViDelta at +${firstViAt - connectStartedAt}ms`);
                  }
                  safeSend(clientWs, {
                    type: 'translation_delta',
                    text: part.text,
                  });
                }
              }

              // Silent fallback: capture Vietnamese text from outputTranscription without emitting audio
              if (useSilentAudioFallback && content.outputTranscription?.text) {
                if (firstViAt === null) {
                  firstViAt = Date.now();
                  const deltaAfterIn = firstInputAt ? firstViAt - firstInputAt : -1;
                  console.log(`[SublineLive] firstViDelta at +${firstViAt - connectStartedAt}ms (afterInput=${deltaAfterIn}ms)`);
                }
                safeSend(clientWs, {
                  type: 'translation_delta',
                  text: content.outputTranscription.text,
                });
              }

              if (content.interrupted) {
                safeSend(clientWs, { type: 'interrupted' });
              }

              const generationComplete = Boolean(
                (content as LiveServerMessage['serverContent'] & { generationComplete?: boolean })
                  .generationComplete,
              );

              if (content.turnComplete || generationComplete) {
                safeSend(clientWs, { type: 'turn_complete' });
              }
            },
            onerror: (event: unknown) => {
              if (isClosingClient || isIntentionalStop) return;
              const errMsg =
                event && typeof event === 'object' && 'message' in event
                  ? String((event as { message: unknown }).message)
                  : 'Gemini Live WebSocket connection encountered an error.';
              safeSend(clientWs, {
                type: 'error',
                message: errMsg,
                fatal: false,
              });
            },
            onclose: (event: unknown) => {
              if (activeSession === session) {
                activeSession = null;
              }
              if (isClosingClient || isIntentionalStop) return;

              const closeCode =
                event && typeof event === 'object' && 'code' in event
                  ? Number((event as { code: unknown }).code)
                  : 1000;
              const closeReason =
                event && typeof event === 'object' && 'reason' in event
                  ? String((event as { reason: unknown }).reason || '')
                  : '';

              // If upstream rejects TEXT/AUDIO modality on handshake (code 1007), flip once and cache.
              if (
                !setupCompleted &&
                !didAttemptAudioTranscriptionFallback &&
                closeCode === 1007
              ) {
                didAttemptAudioTranscriptionFallback = true;
                const nextFallback = !useSilentAudioFallback;
                preferAudioTranscriptMode = nextFallback;
                void connectGeminiLive(recentTranslations, nextFallback, sessionHandle);
                return;
              }

              const isAuthOrConfigError =
                closeCode === 1008 ||
                /API_KEY|PERMISSION_DENIED|NOT_FOUND/i.test(closeReason);

              safeSend(clientWs, {
                type: 'session_closed',
                code: closeCode,
                reason: closeReason,
                shouldReconnect: !isAuthOrConfigError,
              });
            },
          },
        });

        if (isClosingClient || isIntentionalStop) {
          session.close();
          return;
        }

        activeSession = session;

        // If setupComplete already arrived synchronously or SDK resolved after setup
        if (!setupCompleted) {
          setupCompleted = true;
          safeSend(clientWs, {
            type: 'ready',
            model: LIVE_MODEL,
            mode: useSilentAudioFallback ? 'TEXT_VIA_TRANSCRIPT' : 'TEXT',
            contextCount: recentTranslations.length,
          });
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to connect to Gemini Live API.';
        const fatal = /API_KEY|PERMISSION_DENIED|401|403/i.test(message);
        safeSend(clientWs, {
          type: 'error',
          message,
          fatal,
        });
      }
    };

    clientWs.on('message', (rawData) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(rawData.toString()) as ClientMessage;
      } catch {
        return;
      }

      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        safeSend(clientWs, { type: 'pong' });
        return;
      }

      if (msg.type === 'start') {
        didAttemptAudioTranscriptionFallback = false;
        const recent = sanitizeRecentTranslations(msg.recentTranslations);
        const handle = typeof msg.sessionHandle === 'string' && msg.sessionHandle.length > 0
          ? msg.sessionHandle
          : undefined;
        void connectGeminiLive(recent, preferAudioTranscriptMode, handle);
        return;
      }

      if (msg.type === 'audio') {
        if (!activeSession || typeof msg.data !== 'string' || msg.data.length === 0) {
          return;
        }
        try {
          activeSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          // Ignore transient write errors while reconnecting
        }
        return;
      }

      if (msg.type === 'break') {
        // NOTE: Do NOT send audioStreamEnd=true while live audio is continuously streaming;
        // gemini-4-live closes the WebSocket session on mid-stream audioStreamEnd.
        // Sentence break is handled cleanly on the client caption engine.
        return;
      }

      if (msg.type === 'stop') {
        isIntentionalStop = true;
        closeGeminiSession();
        safeSend(clientWs, { type: 'stopped' });
      }
    });

    clientWs.on('close', () => {
      isClosingClient = true;
      closeGeminiSession();
    });

    clientWs.on('error', () => {
      isClosingClient = true;
      closeGeminiSession();
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Subline server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
