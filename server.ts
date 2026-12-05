import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import {
  GoogleGenAI,
  Modality,
  Type,
  type LiveServerMessage,
} from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  RECORDED_PROVIDER_CATALOG,
  TRANSCRIPTION_PROVIDER_CATALOG,
  type ProviderRealStatus,
  type RecordedProviderStatusDTO,
  type RecordedProviderTestResultDTO,
  type RecordedTranscriptionProviderId,
  type TranscriptionProviderId,
  type TranscriptionProviderStatusDTO,
  type TranscriptionTestResultDTO,
} from './src/models/transcription.ts';
import {
  destroyAllJobs,
  destroyJob,
  detectFfmpegCapabilities,
  getJobChunk,
  getRecordedRuntimeLimits,
  getUploadStagingDir,
  INLINE_LIMIT_BYTES,
  markChunkTranscribedAndCleanup,
  MAX_FILE_SIZE_BYTES,
  MAX_FILE_SIZE_MB,
  MediaValidationError,
  prepareUploadedMediaFile,
  safeUnlink,
  startTempJobReaper,
} from './server/mediaPipeline.ts';
import { runAssistantWithTools } from './server/assistantTools.ts';
import { generateStructuredMinutesOnServer } from './server/minutesGenerator.ts';
import {
  evaluateLiveProviderStatus,
  evaluateRecordedProviderStatusDTO,
  readValidSecret,
  startAssemblyAiServerSession,
  startGeminiLiveServerSession,
  startGroqSegmentedServerSession,
  startSelfHostedAsrServerSession,
  testAssemblyAiRealtimeConnection,
  testFasterWhisperLocalRecorded,
  testGroqWhisperConnection,
  testSelfHostedAsrConnection,
  transcribeRecordedFileChunkWithGroqOrLocal,
  type ActiveServerTranscriptionSession,
} from './server/transcriptionProviders.ts';
import type { AssistantAuthorizedScopeDTO } from './src/models/assistant.ts';
import type {
  GenerateMinutesRequestDTO,
  MinutesConfirmedParticipant,
  MinutesInputSegmentDTO,
} from './src/models/minutes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_TEXT_MODELS = new Set<string>([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
]);

const DEFAULT_TEXT_MODEL = 'gemini-4-hydrogen';
const GEMINI_LIVE_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe-live';
const GEMINI_RECORDED_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';

// readValidSecret e validação de URLs self-hosted vivem em server/transcriptionProviders.ts.

// Clientes Gemini inicializados em escopo de módulo (reutilizados entre requisições/sessões).
// Live API (BidiGenerateContent) exige apiVersion: "v1beta".
const configuredGeminiKey = readValidSecret('GEMINI_API_KEY');

const ai: GoogleGenAI | null = configuredGeminiKey
  ? new GoogleGenAI({
      apiKey: configuredGeminiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const liveAi: GoogleGenAI | null = configuredGeminiKey
  ? new GoogleGenAI({
      apiKey: configuredGeminiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

// @google/genai >= 3.x usa v1 por padrão; gemini-3.5-transcribe requer v1beta.
const recordedAi: GoogleGenAI | null = liveAi;

function isNonEmptyString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

function sanitizeHistory(raw: unknown): ChatHistoryMessage[] {
  if (!Array.isArray(raw)) return [];
  const result: ChatHistoryMessage[] = [];
  for (const item of raw.slice(-20)) {
    if (
      item &&
      typeof item === 'object' &&
      'role' in item &&
      'content' in item &&
      (item.role === 'user' || item.role === 'assistant') &&
      typeof item.content === 'string' &&
      item.content.trim().length > 0
    ) {
      result.push({
        role: item.role,
        content: item.content.slice(0, 6000),
      });
    }
  }
  return result;
}

function extractErrorDetails(err: unknown): {
  status: number;
  providerStatus: ProviderRealStatus;
  message: string;
} {
  if (err && typeof err === 'object') {
    const maybeErr = err as { status?: number; code?: number; message?: string; reason?: string };
    const status =
      typeof maybeErr.status === 'number'
        ? maybeErr.status
        : typeof maybeErr.code === 'number'
          ? maybeErr.code
          : 502;
    const rawMsg = `${maybeErr.message ?? ''} ${maybeErr.reason ?? ''}`.trim();

    if (
      status === 429 ||
      rawMsg.includes('RESOURCE_EXHAUSTED') ||
      rawMsg.toLowerCase().includes('quota')
    ) {
      return {
        status: 429,
        providerStatus: 'quota_exceeded',
        message:
          'Cota do provedor Gemini esgotada ou limite de taxa atingido. Nenhuma cobrança ou troca automática de fornecedor foi ativada.',
      };
    }
    if (
      status === 401 ||
      status === 403 ||
      rawMsg.includes('PERMISSION_DENIED') ||
      rawMsg.includes('API_KEY_INVALID') ||
      rawMsg.includes('unauthenticated')
    ) {
      return {
        status: 403,
        providerStatus: 'unavailable',
        message:
          'A credencial GEMINI_API_KEY no servidor foi recusada. Verifique a chave em Settings > Secrets.',
      };
    }
    if (status === 404 || rawMsg.includes('NOT_FOUND')) {
      return {
        status: 404,
        providerStatus: 'unavailable',
        message: 'O modelo solicitado não está disponível para esta credencial/região.',
      };
    }
    if (
      status === 503 ||
      rawMsg.includes('UNAVAILABLE') ||
      rawMsg.toLowerCase().includes('high demand') ||
      rawMsg.toLowerCase().includes('overloaded')
    ) {
      return {
        status: 503,
        providerStatus: 'unavailable',
        message:
          'O modelo Gemini selecionado está temporariamente sobrecarregado (503). Tente novamente em instantes ou selecione outro modelo Gemini manualmente em Configurações.',
      };
    }
    if (rawMsg.length > 0) {
      return {
        status: 502,
        providerStatus: 'unavailable',
        message: `Falha ao comunicar com o provedor: ${rawMsg.slice(0, 220)}`,
      };
    }
  }
  return {
    status: 502,
    providerStatus: 'unavailable',
    message: 'Não foi possível concluir a chamada ao provedor de IA no servidor.',
  };
}

function evaluateProviderStatus(id: TranscriptionProviderId): TranscriptionProviderStatusDTO {
  return evaluateLiveProviderStatus(id, liveAi !== null);
}

function evaluateRecordedProviderStatus(
  id: RecordedTranscriptionProviderId
): RecordedProviderStatusDTO {
  return evaluateRecordedProviderStatusDTO(id, ai !== null);
}

async function testGeminiRecordedModel(): Promise<RecordedProviderTestResultDTO> {
  const testedAt = new Date().toISOString();
  if (!recordedAi) {
    return {
      providerId: 'gemini_recorded',
      model: GEMINI_RECORDED_TRANSCRIBE_MODEL,
      status: 'not_configured',
      ok: false,
      message: 'GEMINI_API_KEY não está configurada no servidor.',
      latencyMs: null,
      testedAt,
      protocol: 'Gemini v1beta generateContent / Files API (áudio gravado)',
    };
  }

  const startedAt = Date.now();
  try {
    const modelInfo = await recordedAi.models.get({ model: GEMINI_RECORDED_TRANSCRIBE_MODEL });
    const latencyMs = Date.now() - startedAt;
    const resolvedName = modelInfo?.name || GEMINI_RECORDED_TRANSCRIBE_MODEL;
    return {
      providerId: 'gemini_recorded',
      model: GEMINI_RECORDED_TRANSCRIBE_MODEL,
      status: 'ready',
      ok: true,
      message: `Modelo de arquivos verificado no servidor (${resolvedName}). Pronto para transcrição independente do streaming.`,
      latencyMs,
      testedAt,
      protocol: 'Gemini v1beta generateContent / Files API (áudio gravado)',
    };
  } catch (err) {
    const details = extractErrorDetails(err);
    return {
      providerId: 'gemini_recorded',
      model: GEMINI_RECORDED_TRANSCRIBE_MODEL,
      status: details.providerStatus,
      ok: false,
      message: details.message,
      latencyMs: Date.now() - startedAt,
      testedAt,
      protocol: 'Gemini v1beta generateContent / Files API (áudio gravado)',
    };
  }
}

async function testGeminiLiveSession(params: {
  autoDetectLanguage: boolean;
}): Promise<TranscriptionTestResultDTO> {
  const testedAt = new Date().toISOString();
  if (!liveAi) {
    return {
      providerId: 'gemini_live',
      model: GEMINI_LIVE_TRANSCRIBE_MODEL,
      status: 'not_configured',
      ok: false,
      message: 'GEMINI_API_KEY não está configurada no servidor.',
      latencyMs: null,
      testedAt,
      protocol: 'Gemini Live API v1beta (BidiGenerateContent)',
    };
  }

  const startedAt = Date.now();
  let closeError: string | null = null;
  let errorPayload: unknown = null;
  let setupCompleted = false;

  try {
    const session = await liveAi.live.connect({
      model: GEMINI_LIVE_TRANSCRIBE_MODEL,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes: params.autoDetectLanguage ? [] : ['pt-BR'],
        },
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          if (message.setupComplete) {
            setupCompleted = true;
          }
        },
        onerror: (err: unknown) => {
          errorPayload = err;
        },
        onclose: (event: { code?: number; reason?: string }) => {
          if (event && typeof event.code === 'number' && event.code !== 1000 && event.code !== 1005) {
            closeError = `WebSocket encerrado (código ${event.code})${event.reason ? `: ${event.reason}` : ''}`;
          }
        },
      },
    });

    // Pequena janela para capturar setupComplete ou rejeição imediata (ex.: 1007/1008/quota).
    await new Promise((resolve) => setTimeout(resolve, 650));
    const latencyMs = Date.now() - startedAt;

    try {
      session.close();
    } catch {
      // ignora erro ao encerrar sessão de teste
    }

    if (errorPayload) {
      const details = extractErrorDetails(errorPayload);
      return {
        providerId: 'gemini_live',
        model: GEMINI_LIVE_TRANSCRIBE_MODEL,
        status: details.providerStatus,
        ok: false,
        message: details.message,
        latencyMs,
        testedAt,
        protocol: 'Gemini Live API v1beta (BidiGenerateContent)',
      };
    }

    if (closeError) {
      const details = extractErrorDetails({ message: closeError });
      return {
        providerId: 'gemini_live',
        model: GEMINI_LIVE_TRANSCRIBE_MODEL,
        status: details.providerStatus,
        ok: false,
        message: details.message,
        latencyMs,
        testedAt,
        protocol: 'Gemini Live API v1beta (BidiGenerateContent)',
      };
    }

    return {
      providerId: 'gemini_live',
      model: GEMINI_LIVE_TRANSCRIBE_MODEL,
      status: 'ready',
      ok: true,
      message: setupCompleted
        ? `Sessão real estabelecida e encerrada com sucesso (${params.autoDetectLanguage ? 'detecção automática de idioma' : 'idioma pt-BR'}).`
        : `Conexão Live API estabelecida e encerrada sem erros (${params.autoDetectLanguage ? 'detecção automática de idioma' : 'idioma pt-BR'}).`,
      latencyMs,
      testedAt,
      protocol: 'Gemini Live API v1beta (BidiGenerateContent)',
    };
  } catch (err) {
    const details = extractErrorDetails(err);
    return {
      providerId: 'gemini_live',
      model: GEMINI_LIVE_TRANSCRIBE_MODEL,
      status: details.providerStatus,
      ok: false,
      message: details.message,
      latencyMs: Date.now() - startedAt,
      testedAt,
      protocol: 'Gemini Live API v1beta (BidiGenerateContent)',
    };
  }
}

function attachTranscriptionWebSocket(server: http.Server) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== '/ws/transcription') {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws);
    });
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let activeSession: ActiveServerTranscriptionSession | null = null;
    let sessionLockedProvider: string | null = null;

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const destroyActiveSession = () => {
      if (activeSession) {
        activeSession.destroy();
        activeSession = null;
      }
    };

    clientWs.on('message', async (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
      } catch {
        sendJson({ type: 'error', code: 'protocol_error', message: 'Mensagem WebSocket inválida.' });
        return;
      }

      const type = msg.type;

      if (type === 'start') {
        const provider = typeof msg.provider === 'string' ? msg.provider : '';

        // Troca de fornecedor exige encerramento e abertura de nova sessão autorizada.
        if (sessionLockedProvider && sessionLockedProvider !== provider && activeSession) {
          sendJson({
            type: 'error',
            code: 'protocol_error',
            message:
              'Não é permitido trocar de fornecedor durante uma sessão ativa. Encerre a sessão atual e inicie uma nova com autorização explícita.',
          });
          return;
        }

        destroyActiveSession();
        const autoDetectLanguage = Boolean(msg.autoDetectLanguage);
        const segmentDurationSec =
          typeof msg.segmentDurationSec === 'number' ? msg.segmentDurationSec : undefined;

        if (provider === 'gemini_live') {
          activeSession = await startGeminiLiveServerSession({
            liveAi,
            autoDetectLanguage,
            sendJson,
            extractErrorDetails,
          });
        } else if (provider === 'assemblyai_realtime') {
          activeSession = await startAssemblyAiServerSession({
            autoDetectLanguage,
            sendJson,
          });
        } else if (provider === 'groq_whisper_v3' || provider === 'groq_whisper_v3_turbo') {
          activeSession = await startGroqSegmentedServerSession({
            providerId: provider,
            autoDetectLanguage,
            segmentDurationSec,
            sendJson,
          });
        } else if (
          provider === 'nvidia_nemotron_asr' ||
          provider === 'faster_whisper_selfhosted'
        ) {
          activeSession = await startSelfHostedAsrServerSession({
            providerId: provider,
            autoDetectLanguage,
            sendJson,
          });
        } else {
          sendJson({
            type: 'error',
            code: 'unavailable',
            message:
              'Provedor de transcrição inválido ou não suportado. Nenhuma troca automática foi feita.',
          });
          return;
        }

        if (activeSession) {
          sessionLockedProvider = activeSession.providerId;
        }
        return;
      }

      if (type === 'audio') {
        if (!activeSession) return;
        if (typeof msg.data !== 'string' || msg.data.length === 0 || msg.data.length > 180000) {
          return;
        }
        const sampleRateHz =
          typeof msg.sampleRateHz === 'number' && msg.sampleRateHz > 0 ? msg.sampleRateHz : 16000;
        activeSession.sendAudio(msg.data, sampleRateHz);
        return;
      }

      if (type === 'pause') {
        activeSession?.pause();
        return;
      }

      if (type === 'resume') {
        activeSession?.resume();
        return;
      }

      if (type === 'stop') {
        const current = activeSession;
        activeSession = null;
        sessionLockedProvider = null;
        if (current) {
          await current.stop();
        } else {
          sendJson({ type: 'closed' });
        }
      }
    });

    clientWs.on('close', () => {
      sessionLockedProvider = null;
      destroyActiveSession();
    });

    clientWs.on('error', () => {
      sessionLockedProvider = null;
      destroyActiveSession();
    });
  });
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
    next();
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/api/ai/minutes' || req.path === '/api/ai/assistant') return next();
    return express.json({ limit: '512kb' })(req, res, next);
  });

  const uploadMiddleware = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        try {
          cb(null, getUploadStagingDir());
        } catch (err) {
          cb(err as Error, '');
        }
      },
      // Nome de arquivo 100% UUID — nunca usa file.originalname em caminhos ou comandos.
      filename: (_req, _file, cb) => {
        cb(null, `upload-${crypto.randomUUID()}.bin`);
      },
    }),
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: 1,
      fields: 5,
    },
  });

  startTempJobReaper();

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.get('/api/runtime/capabilities', async (_req: Request, res: Response) => {
    const aiConfigured = ai !== null;
    const ffmpegProbe = await detectFfmpegCapabilities();
    res.json({
      serverRuntime: 'express',
      aiConfigured,
      allowedModels: Array.from(ALLOWED_TEXT_MODELS),
      defaultModel: DEFAULT_TEXT_MODEL,
      embeddingModel: aiConfigured ? GEMINI_EMBEDDING_MODEL : null,
      ffmpegAvailable: ffmpegProbe.ffmpegAvailable && ffmpegProbe.ffprobeAvailable,
      features: {
        realTimeAudioCapture: liveAi !== null,
        automaticTranscription: liveAi !== null,
        recordedFileTranscription: aiConfigured,
        mediaFileStorage: false,
        externalCalendarSync: false,
        serverSideAiChat: aiConfigured,
        serverSideMinutesDraft: aiConfigured,
        vectorEmbeddings: aiConfigured,
      },
    });
  });

  app.get('/api/recorded/providers', async (_req: Request, res: Response) => {
    const providers = RECORDED_PROVIDER_CATALOG.map((meta) =>
      evaluateRecordedProviderStatus(meta.id)
    );
    const limits = await getRecordedRuntimeLimits();
    res.json({
      providers,
      recommendedDefault: 'gemini_recorded' as RecordedTranscriptionProviderId,
      limits,
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/recorded/test', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const providerId = typeof body?.providerId === 'string' ? body.providerId : '';
    const match = RECORDED_PROVIDER_CATALOG.find((item) => item.id === providerId);

    if (!match) {
      res.status(400).json({ error: 'Provedor de transcrição de arquivos inválido.' });
      return;
    }

    const sendResult = (result: RecordedProviderTestResultDTO) => {
      res
        .status(
          result.ok
            ? 200
            : result.status === 'quota_exceeded'
              ? 429
              : result.status === 'not_configured'
                ? 503
                : 502
        )
        .json(result);
    };

    if (match.id === 'gemini_recorded') {
      sendResult(await testGeminiRecordedModel());
      return;
    }

    if (match.id === 'groq_whisper_v3' || match.id === 'groq_whisper_v3_turbo') {
      sendResult(await testGroqWhisperConnection(match.id));
      return;
    }

    if (match.id === 'faster_whisper_local') {
      sendResult(await testFasterWhisperLocalRecorded());
      return;
    }

    const current = evaluateRecordedProviderStatus(match.id);
    const result: RecordedProviderTestResultDTO = {
      providerId: match.id,
      model: match.model,
      status: current.status,
      ok: false,
      message: current.credentialsConfigured
        ? `${match.displayName}: credenciais presentes no servidor, porém o adaptador assíncrono de arquivos ainda não foi habilitado. Use AssemblyAI STT 3.7 Realtime para ao vivo.`
        : `${match.displayName}: variáveis de ambiente obrigatórias (${match.requiredEnvVars.join(', ')}) não configuradas no servidor.`,
      latencyMs: null,
      testedAt: new Date().toISOString(),
      protocol: match.protocolSummary,
    };
    res.status(current.status === 'not_configured' ? 503 : 501).json(result);
  });

  app.post('/api/recorded/prepare', (req: Request, res: Response) => {
    uploadMiddleware.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError) {
          if (uploadErr.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({
              error: `Arquivo excede o limite máximo de ${MAX_FILE_SIZE_MB} MB por arquivo.`,
            });
            return;
          }
          res.status(400).json({ error: `Erro no upload: ${uploadErr.message}` });
          return;
        }
        res.status(500).json({ error: 'Falha ao receber o arquivo temporário no servidor.' });
        return;
      }

      const uploaded = req.file;
      if (!uploaded) {
        res.status(400).json({ error: 'Nenhum arquivo de áudio ou vídeo foi enviado.' });
        return;
      }

      const rawSourceFileId =
        typeof req.body?.sourceFileId === 'string' ? req.body.sourceFileId.trim() : '';
      const safeSourceFileId =
        /^[a-zA-Z0-9_-]{4,80}$/.test(rawSourceFileId) ? rawSourceFileId : crypto.randomUUID();

      try {
        const prepared = await prepareUploadedMediaFile({
          stagedFilePath: uploaded.path,
          sourceFileId: safeSourceFileId,
          reportedMimeType: uploaded.mimetype || 'application/octet-stream',
          sizeBytes: uploaded.size,
        });
        res.json(prepared);
      } catch (err) {
        await safeUnlink(uploaded.path);
        if (err instanceof MediaValidationError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({
          error: 'Não foi possível validar e preparar o arquivo de mídia no servidor.',
        });
      }
    });
  });

  app.post('/api/recorded/transcribe-chunk', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const jobId = typeof body?.jobId === 'string' ? body.jobId.trim() : '';
    const chunkId = typeof body?.chunkId === 'string' ? body.chunkId.trim() : '';
    const providerId = typeof body?.providerId === 'string' ? body.providerId.trim() : '';
    const autoDetectLanguage = Boolean(body?.autoDetectLanguage);

    if (!/^[a-f0-9-]{16,64}$/i.test(jobId) || !/^[a-zA-Z0-9_-]{4,120}$/.test(chunkId)) {
      res.status(400).json({ error: 'Identificadores de job ou bloco inválidos.' });
      return;
    }

    const providerMeta = RECORDED_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!providerMeta) {
      res.status(400).json({ error: 'Provedor de transcrição de arquivos inválido.' });
      return;
    }

    if (providerMeta.id === 'assemblyai_files') {
      const current = evaluateRecordedProviderStatus(providerMeta.id);
      res.status(current.status === 'not_configured' ? 503 : 501).json({
        code: current.status,
        error: `${providerMeta.displayName} não está disponível para arquivos assíncronos nesta versão. Nenhuma troca automática de fornecedor foi feita.`,
      });
      return;
    }

    if (
      providerMeta.id === 'groq_whisper_v3' ||
      providerMeta.id === 'groq_whisper_v3_turbo' ||
      providerMeta.id === 'faster_whisper_local'
    ) {
      const current = evaluateRecordedProviderStatus(providerMeta.id);
      if (!current.credentialsConfigured) {
        res.status(503).json({
          code: 'not_configured',
          error: `${providerMeta.displayName}: variáveis (${providerMeta.requiredEnvVars.join(', ')}) não configuradas no servidor. Nenhuma troca automática foi feita.`,
        });
        return;
      }

      const foundOther = getJobChunk(jobId, chunkId);
      if (!foundOther) {
        res.status(404).json({
          error:
            'Bloco temporário não encontrado ou expirado. Envie o arquivo novamente para reprocessar.',
        });
        return;
      }

      try {
        const out = await transcribeRecordedFileChunkWithGroqOrLocal({
          providerId: providerMeta.id,
          filePath: foundOther.chunk.filePath,
          mimeType: foundOther.chunk.meta.mimeType,
          autoDetectLanguage,
        });
        const warnings: string[] = [];
        if (out.text.length === 0) {
          warnings.push('Nenhuma fala audível foi detectada neste bloco.');
        }
        await markChunkTranscribedAndCleanup(jobId, chunkId);
        res.json({
          chunkId,
          providerId: providerMeta.id,
          model: out.model,
          usedFilesApi: false,
          text: out.text,
          segments: out.segments,
          hasReliableTimestamps: out.segments.some((s) => typeof s.startMs === 'number'),
          warnings,
        });
      } catch (err) {
        const typed = err as Error & {
          httpStatus?: number;
          providerStatus?: ProviderRealStatus;
        };
        res.status(typed.httpStatus ?? 502).json({
          code: typed.providerStatus ?? 'unavailable',
          error: typed.message || `Falha ao transcrever bloco com ${providerMeta.displayName}.`,
        });
      }
      return;
    }

    if (!recordedAi) {
      res.status(503).json({
        code: 'not_configured',
        error: 'GEMINI_API_KEY não configurada no servidor.',
      });
      return;
    }

    const found = getJobChunk(jobId, chunkId);
    if (!found) {
      res.status(404).json({
        error:
          'Bloco temporário não encontrado ou expirado. Envie o arquivo novamente para reprocessar.',
      });
      return;
    }

    const { chunk } = found;
    let uploadedRemoteFileName: string | null = null;

    try {
      const stat = await fsp.stat(chunk.filePath);
      const useFilesApi = stat.size > INLINE_LIMIT_BYTES;

      const audioPart = useFilesApi
        ? await (async () => {
            const uploaded = await recordedAi.files.upload({
              file: chunk.filePath,
              config: { mimeType: chunk.meta.mimeType },
            });
            uploadedRemoteFileName = uploaded.name ?? null;
            return {
              fileData: {
                fileUri: uploaded.uri!,
                mimeType: uploaded.mimeType || chunk.meta.mimeType,
              },
            };
          })()
        : {
            inlineData: {
              data: (await fsp.readFile(chunk.filePath)).toString('base64'),
              mimeType: chunk.meta.mimeType,
            },
          };

      const languageInstruction = autoDetectLanguage
        ? 'Detecte automaticamente o idioma falado (com prioridade para português do Brasil quando aplicável).'
        : 'Idioma principal: português do Brasil (pt-BR).';

      const prompt = [
        'Transcreva fielmente o conteúdo falado deste trecho de áudio de reunião.',
        languageInstruction,
        'Regras obrigatórias:',
        '- Retorne apenas o texto transcrito, sem comentários, prefácios, resumos ou explicações.',
        '- Não invente falas, palavras, datas, decisões ou nomes de pessoas.',
        '- Quando um trecho estiver inaudível ou incompreensível, escreva exatamente [inaudível].',
        '- Se não houver fala audível neste trecho (apenas silêncio ou ruído), retorne uma string vazia.',
        '- Não invente marcações de tempo ou nomes de participantes.',
      ].join('\n');

      const response = await recordedAi.models.generateContent({
        model: GEMINI_RECORDED_TRANSCRIBE_MODEL,
        contents: {
          parts: [audioPart, { text: prompt }],
        },
      });

      const rawText = (response.text ?? '').trim();
      const warnings: string[] = [];
      const hasReliableBounds = chunk.meta.durationMs > 0;

      // Não logar rawText (privacidade — nunca gravar transcrições em logs do servidor).
      const segments =
        rawText.length > 0
          ? [
              {
                text: rawText,
                ...(hasReliableBounds ? { startMs: 0, endMs: chunk.meta.durationMs } : {}),
                isInaudible: /^\[inaud[ií]vel\]$/i.test(rawText),
              },
            ]
          : [];

      if (rawText.length === 0) {
        warnings.push('Nenhuma fala audível foi detectada neste bloco.');
      }

      await markChunkTranscribedAndCleanup(jobId, chunkId);

      res.json({
        chunkId,
        providerId: 'gemini_recorded',
        model: GEMINI_RECORDED_TRANSCRIBE_MODEL,
        usedFilesApi: useFilesApi,
        text: rawText,
        segments,
        hasReliableTimestamps: hasReliableBounds,
        warnings,
      });
    } catch (err) {
      const details = extractErrorDetails(err);
      res.status(details.status).json({
        code: details.providerStatus,
        error: details.message,
      });
    } finally {
      // Remove imediatamente qualquer arquivo enviado à Gemini Files API.
      if (uploadedRemoteFileName && recordedAi) {
        try {
          await recordedAi.files.delete({ name: uploadedRemoteFileName });
        } catch {
          // best-effort; não bloquear resposta nem logar conteúdo sensível
        }
      }
    }
  });

  app.delete('/api/recorded/jobs/:jobId', async (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    if (!/^[a-f0-9-]{16,64}$/i.test(jobId)) {
      res.status(400).json({ error: 'Identificador de job inválido.' });
      return;
    }
    const removed = await destroyJob(jobId);
    res.json({ ok: true, removed });
  });

  app.get('/api/transcription/providers', (_req: Request, res: Response) => {
    const providers = TRANSCRIPTION_PROVIDER_CATALOG.map((meta) =>
      evaluateProviderStatus(meta.id)
    );
    res.json({
      providers,
      recommendedDefault: 'gemini_live' as TranscriptionProviderId,
      textModelsForMinutes: Array.from(ALLOWED_TEXT_MODELS),
      defaultTextModel: DEFAULT_TEXT_MODEL,
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/transcription/test', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const providerId = typeof body?.providerId === 'string' ? body.providerId : '';
    const match = TRANSCRIPTION_PROVIDER_CATALOG.find((item) => item.id === providerId);

    if (!match) {
      res.status(400).json({ error: 'Provedor de transcrição inválido.' });
      return;
    }

    const sendLiveTest = (result: TranscriptionTestResultDTO) => {
      res
        .status(
          result.ok
            ? 200
            : result.status === 'quota_exceeded'
              ? 429
              : result.status === 'not_configured'
                ? 503
                : 502
        )
        .json(result);
    };

    const autoDetectLanguage = Boolean(body?.autoDetectLanguage);

    if (match.id === 'gemini_live') {
      sendLiveTest(await testGeminiLiveSession({ autoDetectLanguage }));
      return;
    }

    if (match.id === 'assemblyai_realtime') {
      sendLiveTest(await testAssemblyAiRealtimeConnection({ autoDetectLanguage }));
      return;
    }

    if (match.id === 'groq_whisper_v3' || match.id === 'groq_whisper_v3_turbo') {
      sendLiveTest(await testGroqWhisperConnection(match.id));
      return;
    }

    if (match.id === 'nvidia_nemotron_asr' || match.id === 'faster_whisper_selfhosted') {
      sendLiveTest(await testSelfHostedAsrConnection(match.id));
      return;
    }

    const current = evaluateProviderStatus(match.id);
    sendLiveTest({
      providerId: match.id,
      model: match.model,
      status: current.status,
      ok: false,
      message: `${match.displayName}: provedor indisponível.`,
      latencyMs: null,
      testedAt: new Date().toISOString(),
      protocol: match.protocolSummary,
    });
  });

  app.post('/api/ai/chat', async (req: Request, res: Response) => {
    if (!ai) {
      res.status(503).json({
        error: 'Provedor de IA não configurado no ambiente do servidor. Nenhuma resposta simulada foi gerada.',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Corpo da requisição inválido.' });
      return;
    }

    if (!isNonEmptyString(body.message, 4000)) {
      res.status(400).json({ error: 'Informe uma mensagem válida (até 4.000 caracteres).' });
      return;
    }

    const requestedModel = typeof body.model === 'string' ? body.model : DEFAULT_TEXT_MODEL;
    const model = ALLOWED_TEXT_MODELS.has(requestedModel) ? requestedModel : DEFAULT_TEXT_MODEL;
    const contextText = typeof body.context === 'string' ? body.context.slice(0, 32000) : '';
    const history = sanitizeHistory(body.history);

    const systemInstruction = [
      'Você é o assistente do Meeting AI — Assistente Inteligente de Reuniões.',
      'Responda sempre em português do Brasil, de forma objetiva, clara e profissional.',
      'REGRA CRÍTICA: Baseie-se estritamente nos registros reais fornecidos no contexto abaixo.',
      'Nunca invente participantes, decisões, datas, métricas, transcrições ou fatos que não estejam no contexto.',
      'Se a informação solicitada não constar nos registros fornecidos, diga explicitamente que não há registro disponível.',
      '',
      '--- CONTEXTO REAL DOS REGISTROS ---',
      contextText.trim().length > 0
        ? contextText.trim()
        : 'Nenhum registro de reunião foi selecionado ou cadastrado até o momento.',
    ].join('\n');

    const conversationLines = history.map((msg) =>
      `${msg.role === 'user' ? 'Usuário' : 'Assistente'}: ${msg.content}`
    );
    conversationLines.push(`Usuário: ${body.message.trim()}`);

    try {
      const response = await ai.models.generateContent({
        model,
        contents: conversationLines.join('\n\n'),
        config: {
          systemInstruction,
        },
      });

      const reply = response.text?.trim();
      if (!reply) {
        res.status(502).json({
          error: 'O modelo retornou uma resposta vazia. Tente reformular a pergunta.',
        });
        return;
      }

      res.json({
        reply,
        model,
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      const details = extractErrorDetails(err);
      res.status(details.status).json({ error: details.message });
    }
  });

  // Embeddings reais via Gemini (evolução opcional de busca vetorial/híbrida no chat RAG)
  app.post(
    '/api/ai/embeddings',
    express.json({ limit: '256kb' }),
    async (req: Request, res: Response) => {
      if (!ai) {
        res.status(503).json({
          error:
            'Provedor Gemini não configurado no servidor. A busca permanece em modo lexical.',
        });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      const rawTexts = body?.texts;
      if (!Array.isArray(rawTexts) || rawTexts.length === 0) {
        res.status(400).json({ error: 'Envie um array não vazio de textos para embedding.' });
        return;
      }
      if (rawTexts.length > 48) {
        res.status(400).json({ error: 'Limite máximo de 48 trechos por requisição de embedding.' });
        return;
      }

      const texts = rawTexts
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().slice(0, 1200));
      if (texts.length !== rawTexts.length || texts.some((t) => t.length === 0)) {
        res.status(400).json({ error: 'Todos os itens de texts devem ser strings não vazias.' });
        return;
      }

      try {
        // gemini-embedding-2 trata um array de strings em `contents` como partes de um único
        // conteúdo multimodal; chamamos por texto com concorrência limitada para obter 1 vetor por trecho.
        const vectors: number[][] = new Array(texts.length);
        const concurrency = 6;
        let cursor = 0;

        const worker = async () => {
          while (cursor < texts.length) {
            const idx = cursor++;
            const single = await ai.models.embedContent({
              model: GEMINI_EMBEDDING_MODEL,
              contents: texts[idx],
            });
            const values = single.embeddings?.[0]?.values;
            vectors[idx] = Array.isArray(values) ? values : [];
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, texts.length) }, () => worker())
        );

        if (vectors.length !== texts.length || vectors.some((v) => v.length === 0)) {
          res.status(502).json({
            error: 'O serviço de embeddings não retornou vetores completos. Usando busca lexical.',
          });
          return;
        }

        res.json({
          model: GEMINI_EMBEDDING_MODEL,
          embeddings: vectors,
          dimensions: vectors[0].length,
        });
      } catch (err) {
        const details = extractErrorDetails(err);
        res.status(details.status).json({ error: details.message });
      }
    }
  );

  // Assistente com Function Calling do Gemini + RAG lexical/híbrido:
  // - listarReunioes, consultarAta, listarTarefas e consultarAgenda (somente leitura)
  // - proporCriacaoTarefa e proporCompromisso (retornam propostas validadas, NUNCA gravam)
  app.post(
    '/api/ai/assistant',
    express.json({ limit: '1.5mb' }),
    async (req: Request, res: Response) => {
      if (!ai) {
        res.status(503).json({
          error:
            'Provedor Gemini não configurado no ambiente do servidor. Nenhuma ferramenta ou resposta simulada foi executada.',
        });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Corpo da requisição inválido.' });
        return;
      }

      if (!isNonEmptyString(body.message, 4000)) {
        res.status(400).json({ error: 'Informe uma mensagem válida (até 4.000 caracteres).' });
        return;
      }

      const rawScope = body.authorizedScope as Record<string, unknown> | undefined;
      if (!rawScope || typeof rawScope !== 'object') {
        res.status(400).json({ error: 'Escopo autorizado de dados ausente.' });
        return;
      }

      const requestedModel = typeof body.model === 'string' ? body.model : DEFAULT_TEXT_MODEL;
      const model = ALLOWED_TEXT_MODELS.has(requestedModel) ? requestedModel : DEFAULT_TEXT_MODEL;
      const history = sanitizeHistory(body.history);
      const contextText = typeof body.contextText === 'string' ? body.contextText.slice(0, 24000) : undefined;

      const safeRefDate =
        typeof rawScope.referenceDateIso === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(rawScope.referenceDateIso.trim())
          ? rawScope.referenceDateIso.trim()
          : new Date().toISOString().slice(0, 10);

      const allowedModalities = new Set(['in_person', 'online', 'recording_import']);
      const allowedPriorities = new Set(['low', 'medium', 'high']);
      const allowedActionStatuses = new Set(['open', 'in_progress', 'done', 'blocked']);
      const allowedEventStatuses = new Set(['scheduled', 'confirmed', 'completed', 'cancelled']);

      const meetings = Array.isArray(rawScope.meetings)
        ? rawScope.meetings
            .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
            .slice(0, 40)
            .map((m) => ({
              id: typeof m.id === 'string' ? m.id.trim().slice(0, 100) : '',
              title: typeof m.title === 'string' ? m.title.trim().slice(0, 300) : 'Reunião',
              scheduledAt: typeof m.scheduledAt === 'string' ? m.scheduledAt.slice(0, 64) : '',
              modality: (typeof m.modality === 'string' && allowedModalities.has(m.modality)
                ? m.modality
                : 'online') as 'in_person' | 'online' | 'recording_import',
              status: typeof m.status === 'string' ? m.status.slice(0, 40) : 'draft',
              objective: typeof m.objective === 'string' ? m.objective.slice(0, 320) : '',
              agendaItems: Array.isArray(m.agendaItems)
                ? m.agendaItems
                    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
                    .slice(0, 15)
                    .map((item) => item.trim().slice(0, 160))
                : [],
              locationOrLink:
                typeof m.locationOrLink === 'string' ? m.locationOrLink.slice(0, 200) : '',
              elapsedSeconds:
                typeof m.elapsedSeconds === 'number' && Number.isFinite(m.elapsedSeconds)
                  ? Math.max(0, Math.floor(m.elapsedSeconds))
                  : 0,
              importStatus: typeof m.importStatus === 'string' ? m.importStatus.slice(0, 32) : 'none',
              segmentCount:
                typeof m.segmentCount === 'number' && Number.isFinite(m.segmentCount)
                  ? Math.max(0, Math.floor(m.segmentCount))
                  : undefined,
              hasMinutes: Boolean(m.hasMinutes),
              minutesFinalized: Boolean(m.minutesFinalized),
              actionCount:
                typeof m.actionCount === 'number' && Number.isFinite(m.actionCount)
                  ? Math.max(0, Math.floor(m.actionCount))
                  : 0,
              participants: Array.isArray(m.participants)
                ? m.participants
                    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
                    .slice(0, 40)
                    .map((p) => ({
                      id: typeof p.id === 'string' ? p.id.slice(0, 100) : '',
                      name: typeof p.name === 'string' ? p.name.trim().slice(0, 140) : '',
                      role: typeof p.role === 'string' ? p.role.trim().slice(0, 120) : '',
                    }))
                    .filter((p) => p.name.length > 0)
                : [],
              segmentIds: Array.isArray(m.segmentIds)
                ? m.segmentIds
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .slice(0, 300)
                    .map((s) => s.trim().slice(0, 120))
                : [],
              segmentsPreview: Array.isArray(m.segmentsPreview)
                ? m.segmentsPreview
                    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
                    .slice(0, 50)
                    .map((s) => ({
                      id: typeof s.id === 'string' ? s.id.trim().slice(0, 120) : '',
                      speakerLabel:
                        typeof s.speakerLabel === 'string'
                          ? s.speakerLabel.trim().slice(0, 120)
                          : 'Falante não identificado',
                      text: typeof s.text === 'string' ? s.text.slice(0, 280) : '',
                    }))
                    .filter((s) => s.id.length > 0 && s.text.length > 0)
                : [],
            }))
            .filter((m) => m.id.length > 0)
        : [];

      const authorizedMeetingIdSet = new Set(meetings.map((m) => m.id));

      const sanitizeSegIdArr = (val: unknown, max = 15): string[] =>
        Array.isArray(val)
          ? val
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .slice(0, max)
              .map((s) => s.trim().slice(0, 120))
          : [];

      const minutesCatalog = Array.isArray(rawScope.minutesCatalog)
        ? rawScope.minutesCatalog
            .filter((min): min is Record<string, unknown> => Boolean(min && typeof min === 'object'))
            .slice(0, 40)
            .map((min) => ({
              meetingId: typeof min.meetingId === 'string' ? min.meetingId.trim().slice(0, 100) : '',
              meetingTitle:
                typeof min.meetingTitle === 'string' ? min.meetingTitle.trim().slice(0, 300) : '',
              scheduledAt: typeof min.scheduledAt === 'string' ? min.scheduledAt.slice(0, 64) : '',
              finalized: Boolean(min.finalized),
              approvalStatus: (min.approvalStatus === 'approved' ? 'approved' : 'draft') as
                | 'draft'
                | 'approved',
              approvedBy:
                typeof min.approvedBy === 'string' && min.approvedBy.trim()
                  ? min.approvedBy.trim().slice(0, 140)
                  : null,
              approvedAt:
                typeof min.approvedAt === 'string' && min.approvedAt.trim()
                  ? min.approvedAt.trim().slice(0, 64)
                  : null,
              modelUsed:
                typeof min.modelUsed === 'string' && min.modelUsed.trim()
                  ? min.modelUsed.trim().slice(0, 80)
                  : null,
              summary: typeof min.summary === 'string' ? min.summary.slice(0, 1200) : '',
              discussionTopics: Array.isArray(min.discussionTopics)
                ? min.discussionTopics
                    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
                    .slice(0, 15)
                    .map((d) => ({
                      topic: typeof d.topic === 'string' ? d.topic.slice(0, 160) : '',
                      summary: typeof d.summary === 'string' ? d.summary.slice(0, 500) : '',
                      sourceSegmentIds: sanitizeSegIdArr(d.sourceSegmentIds, 15),
                    }))
                : [],
              proposals: Array.isArray(min.proposals)
                ? min.proposals
                    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
                    .slice(0, 15)
                    .map((p) => ({
                      description:
                        typeof p.description === 'string' ? p.description.slice(0, 320) : '',
                      proposedBy:
                        typeof p.proposedBy === 'string' && p.proposedBy.trim()
                          ? p.proposedBy.trim().slice(0, 140)
                          : null,
                      sourceSegmentIds: sanitizeSegIdArr(p.sourceSegmentIds, 12),
                    }))
                : [],
              decisions: Array.isArray(min.decisions)
                ? min.decisions
                    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
                    .slice(0, 20)
                    .map((d) => ({
                      description:
                        typeof d.description === 'string' ? d.description.slice(0, 320) : '',
                      decidedBy:
                        typeof d.decidedBy === 'string' && d.decidedBy.trim()
                          ? d.decidedBy.trim().slice(0, 140)
                          : null,
                      sourceSegmentIds: sanitizeSegIdArr(d.sourceSegmentIds, 12),
                    }))
                : [],
              referrals: Array.isArray(min.referrals)
                ? min.referrals
                    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
                    .slice(0, 20)
                    .map((r) => ({
                      description:
                        typeof r.description === 'string' ? r.description.slice(0, 320) : '',
                      ownerName:
                        typeof r.ownerName === 'string' && r.ownerName.trim()
                          ? r.ownerName.trim().slice(0, 140)
                          : null,
                      dueDateExpression:
                        typeof r.dueDateExpression === 'string' && r.dueDateExpression.trim()
                          ? r.dueDateExpression.trim().slice(0, 160)
                          : null,
                      dueDateIso:
                        typeof r.dueDateIso === 'string' &&
                        /^\d{4}-\d{2}-\d{2}$/.test(r.dueDateIso.trim())
                          ? r.dueDateIso.trim()
                          : null,
                      sourceSegmentIds: sanitizeSegIdArr(r.sourceSegmentIds, 12),
                    }))
                : [],
              pendingItems: Array.isArray(min.pendingItems)
                ? min.pendingItems
                    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
                    .slice(0, 15)
                    .map((p) => ({
                      description:
                        typeof p.description === 'string' ? p.description.slice(0, 320) : '',
                      ownerName:
                        typeof p.ownerName === 'string' && p.ownerName.trim()
                          ? p.ownerName.trim().slice(0, 140)
                          : null,
                      sourceSegmentIds: sanitizeSegIdArr(p.sourceSegmentIds, 12),
                    }))
                : [],
              gapsAndConflicts: Array.isArray(min.gapsAndConflicts)
                ? min.gapsAndConflicts
                    .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
                    .slice(0, 15)
                    .map((g) => ({
                      kind: typeof g.kind === 'string' ? g.kind.slice(0, 40) : 'gap',
                      description:
                        typeof g.description === 'string' ? g.description.slice(0, 320) : '',
                      sourceSegmentIds: sanitizeSegIdArr(g.sourceSegmentIds, 12),
                    }))
                : [],
            }))
            .filter((min) => min.meetingId.length > 0 && authorizedMeetingIdSet.has(min.meetingId))
        : [];

      const retrievedChunks = Array.isArray(rawScope.retrievedChunks)
        ? rawScope.retrievedChunks
            .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
            .slice(0, 20)
            .map((c) => ({
              meetingId: typeof c.meetingId === 'string' ? c.meetingId.trim().slice(0, 100) : '',
              meetingTitle:
                typeof c.meetingTitle === 'string' ? c.meetingTitle.trim().slice(0, 300) : '',
              meetingDate: typeof c.meetingDate === 'string' ? c.meetingDate.slice(0, 64) : '',
              segmentId: typeof c.segmentId === 'string' ? c.segmentId.trim().slice(0, 120) : '',
              segmentNumber:
                typeof c.segmentNumber === 'number' && Number.isFinite(c.segmentNumber)
                  ? Math.max(1, Math.floor(c.segmentNumber))
                  : 1,
              speakerLabel:
                typeof c.speakerLabel === 'string'
                  ? c.speakerLabel.trim().slice(0, 120)
                  : 'Falante não identificado',
              timeLabel:
                typeof c.timeLabel === 'string' && c.timeLabel.trim()
                  ? c.timeLabel.trim().slice(0, 32)
                  : null,
              text: typeof c.text === 'string' ? c.text.slice(0, 800) : '',
              score: typeof c.score === 'number' && Number.isFinite(c.score) ? c.score : 0,
              lexicalScore:
                typeof c.lexicalScore === 'number' && Number.isFinite(c.lexicalScore)
                  ? c.lexicalScore
                  : 0,
              ...(typeof c.vectorScore === 'number' && Number.isFinite(c.vectorScore)
                ? { vectorScore: c.vectorScore }
                : {}),
              matchedTerms: Array.isArray(c.matchedTerms)
                ? c.matchedTerms
                    .filter((t): t is string => typeof t === 'string')
                    .slice(0, 20)
                    .map((t) => t.slice(0, 60))
                : [],
              retrievalMode: (c.retrievalMode === 'hybrid' ? 'hybrid' : 'lexical') as
                | 'lexical'
                | 'hybrid',
              ...(typeof c.isGap === 'boolean' ? { isGap: c.isGap } : {}),
              ...(typeof c.isInaudible === 'boolean' ? { isInaudible: c.isInaudible } : {}),
            }))
            .filter(
              (c) =>
                c.meetingId.length > 0 &&
                c.segmentId.length > 0 &&
                c.text.length > 0 &&
                authorizedMeetingIdSet.has(c.meetingId)
            )
        : [];

      const rawMeta = rawScope.retrievalMeta as Record<string, unknown> | undefined;
      const retrievalMeta =
        rawMeta && typeof rawMeta === 'object'
          ? {
              mode: (rawMeta.mode === 'hybrid' ? 'hybrid' : 'lexical') as 'lexical' | 'hybrid',
              queryTerms: Array.isArray(rawMeta.queryTerms)
                ? rawMeta.queryTerms
                    .filter((t): t is string => typeof t === 'string')
                    .slice(0, 20)
                : [],
              totalCandidatesScanned:
                typeof rawMeta.totalCandidatesScanned === 'number'
                  ? Math.max(0, Math.floor(rawMeta.totalCandidatesScanned))
                  : 0,
              totalMeetingsInScope:
                typeof rawMeta.totalMeetingsInScope === 'number'
                  ? Math.max(0, Math.floor(rawMeta.totalMeetingsInScope))
                  : meetings.length,
              selectedChunkCount: retrievedChunks.length,
              embeddingModel:
                typeof rawMeta.embeddingModel === 'string' ? rawMeta.embeddingModel.slice(0, 80) : null,
              fallbackReason:
                typeof rawMeta.fallbackReason === 'string'
                  ? rawMeta.fallbackReason.slice(0, 240)
                  : null,
            }
          : undefined;

      const actionItems = Array.isArray(rawScope.actionItems)
        ? rawScope.actionItems
            .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
            .slice(0, 250)
            .map((a) => ({
              id: typeof a.id === 'string' ? a.id.trim().slice(0, 100) : '',
              meetingId: typeof a.meetingId === 'string' ? a.meetingId.trim().slice(0, 100) : '',
              meetingTitle:
                typeof a.meetingTitle === 'string' ? a.meetingTitle.trim().slice(0, 200) : '',
              title: typeof a.title === 'string' ? a.title.trim().slice(0, 200) : '',
              description: typeof a.description === 'string' ? a.description.slice(0, 400) : '',
              assigneeName:
                typeof a.assigneeName === 'string' ? a.assigneeName.trim().slice(0, 140) : '',
              dueDate:
                typeof a.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.dueDate.trim())
                  ? a.dueDate.trim()
                  : null,
              dueDateExpression:
                typeof a.dueDateExpression === 'string' && a.dueDateExpression.trim()
                  ? a.dueDateExpression.trim().slice(0, 160)
                  : null,
              priority: (typeof a.priority === 'string' && allowedPriorities.has(a.priority)
                ? a.priority
                : 'medium') as 'low' | 'medium' | 'high',
              status: (typeof a.status === 'string' && allowedActionStatuses.has(a.status)
                ? a.status
                : 'open') as 'open' | 'in_progress' | 'done' | 'blocked',
              sourceActionId:
                typeof a.sourceActionId === 'string' && a.sourceActionId.trim()
                  ? a.sourceActionId.trim().slice(0, 80)
                  : null,
              idempotencyKey:
                typeof a.idempotencyKey === 'string' && a.idempotencyKey.trim()
                  ? a.idempotencyKey.trim().slice(0, 220)
                  : null,
              sourceSegmentIds: Array.isArray(a.sourceSegmentIds)
                ? a.sourceSegmentIds
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .slice(0, 40)
                : [],
            }))
            .filter((a) => a.id.length > 0 && a.title.length > 0)
        : [];

      const suggestedTasks = Array.isArray(rawScope.suggestedTasks)
        ? rawScope.suggestedTasks
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .slice(0, 200)
            .map((t) => ({
              meetingId: typeof t.meetingId === 'string' ? t.meetingId.trim().slice(0, 100) : '',
              meetingTitle:
                typeof t.meetingTitle === 'string' ? t.meetingTitle.trim().slice(0, 200) : '',
              sourceActionId:
                typeof t.sourceActionId === 'string' ? t.sourceActionId.trim().slice(0, 80) : '',
              title: typeof t.title === 'string' ? t.title.trim().slice(0, 200) : '',
              description:
                typeof t.description === 'string' && t.description.trim()
                  ? t.description.trim().slice(0, 400)
                  : null,
              assigneeName:
                typeof t.assigneeName === 'string' && t.assigneeName.trim()
                  ? t.assigneeName.trim().slice(0, 140)
                  : null,
              dueDateExpression:
                typeof t.dueDateExpression === 'string' && t.dueDateExpression.trim()
                  ? t.dueDateExpression.trim().slice(0, 160)
                  : null,
              dueDateIso:
                typeof t.dueDateIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.dueDateIso.trim())
                  ? t.dueDateIso.trim()
                  : null,
              priority: (typeof t.priority === 'string' && allowedPriorities.has(t.priority)
                ? t.priority
                : null) as 'low' | 'medium' | 'high' | null,
              sourceSegmentIds: Array.isArray(t.sourceSegmentIds)
                ? t.sourceSegmentIds
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .slice(0, 40)
                : [],
              alreadyAdded: Boolean(t.alreadyAdded),
            }))
            .filter((t) => t.meetingId.length > 0 && t.sourceActionId.length > 0)
        : [];

      const calendarEvents = Array.isArray(rawScope.calendarEvents)
        ? rawScope.calendarEvents
            .filter((ev): ev is Record<string, unknown> => Boolean(ev && typeof ev === 'object'))
            .slice(0, 250)
            .map((ev) => ({
              id: typeof ev.id === 'string' ? ev.id.trim().slice(0, 100) : '',
              meetingId:
                typeof ev.meetingId === 'string' && ev.meetingId.trim()
                  ? ev.meetingId.trim().slice(0, 100)
                  : null,
              meetingTitle:
                typeof ev.meetingTitle === 'string' && ev.meetingTitle.trim()
                  ? ev.meetingTitle.trim().slice(0, 200)
                  : null,
              title: typeof ev.title === 'string' ? ev.title.trim().slice(0, 200) : '',
              description: typeof ev.description === 'string' ? ev.description.slice(0, 400) : '',
              startsAt: typeof ev.startsAt === 'string' ? ev.startsAt.slice(0, 64) : '',
              endsAt: typeof ev.endsAt === 'string' ? ev.endsAt.slice(0, 64) : '',
              modality: (typeof ev.modality === 'string' && allowedModalities.has(ev.modality)
                ? ev.modality
                : 'online') as 'in_person' | 'online' | 'recording_import',
              locationOrLink:
                typeof ev.locationOrLink === 'string' ? ev.locationOrLink.slice(0, 400) : '',
              status: (typeof ev.status === 'string' && allowedEventStatuses.has(ev.status)
                ? ev.status
                : 'scheduled') as 'scheduled' | 'confirmed' | 'completed' | 'cancelled',
              ownerName: typeof ev.ownerName === 'string' ? ev.ownerName.trim().slice(0, 140) : '',
              syncStatus: 'local_only' as const,
              sourceActionId:
                typeof ev.sourceActionId === 'string' && ev.sourceActionId.trim()
                  ? ev.sourceActionId.trim().slice(0, 80)
                  : null,
              idempotencyKey:
                typeof ev.idempotencyKey === 'string' && ev.idempotencyKey.trim()
                  ? ev.idempotencyKey.trim().slice(0, 220)
                  : null,
              sourceSegmentIds: Array.isArray(ev.sourceSegmentIds)
                ? ev.sourceSegmentIds
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .slice(0, 40)
                : [],
            }))
            .filter((ev) => ev.id.length > 0 && ev.title.length > 0)
        : [];

      const authorizedScope: AssistantAuthorizedScopeDTO = {
        scopeMeetingId:
          typeof rawScope.scopeMeetingId === 'string' && rawScope.scopeMeetingId.trim()
            ? rawScope.scopeMeetingId.trim().slice(0, 100)
            : null,
        referenceDateIso: safeRefDate,
        meetings,
        minutesCatalog,
        retrievedChunks,
        ...(retrievalMeta ? { retrievalMeta } : {}),
        actionItems,
        suggestedTasks,
        calendarEvents,
      };

      try {
        const result = await runAssistantWithTools({
          ai,
          model,
          request: {
            message: body.message.trim(),
            model,
            history,
            contextText,
            authorizedScope,
          },
        });
        res.json(result);
      } catch (err) {
        const details = extractErrorDetails(err);
        res.status(details.status).json({ error: details.message });
      }
    }
  );

  // Geração de ata estruturada por modelo Gemini de texto com Structured Output,
  // JSON Schema validado em código e consolidação por partes para reuniões longas.
  app.post(
    '/api/ai/minutes',
    express.json({ limit: '2mb' }),
    async (req: Request, res: Response) => {
      if (!ai) {
        res.status(503).json({
          error:
            'Provedor Gemini de texto não configurado no ambiente do servidor. A transcrição foi preservada; edite a ata manualmente.',
        });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Corpo da requisição inválido.' });
        return;
      }

      const requestedModel = typeof body.model === 'string' ? body.model : DEFAULT_TEXT_MODEL;
      if (!ALLOWED_TEXT_MODELS.has(requestedModel)) {
        res.status(400).json({
          error: `Modelo inválido para geração de ata com JSON Schema. Use: ${Array.from(ALLOWED_TEXT_MODELS).join(', ')}.`,
        });
        return;
      }

      const rawMeta = body.metadata as Record<string, unknown> | undefined;
      if (!rawMeta || typeof rawMeta !== 'object' || !isNonEmptyString(rawMeta.title, 300)) {
        res.status(400).json({ error: 'Metadados da reunião ausentes ou inválidos.' });
        return;
      }

      const rawParticipants = Array.isArray(rawMeta.confirmedParticipants)
        ? rawMeta.confirmedParticipants
        : [];
      const confirmedParticipants: MinutesConfirmedParticipant[] = rawParticipants
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .slice(0, 120)
        .map((p) => ({
          name: typeof p.name === 'string' ? p.name.trim().slice(0, 160) : '',
          role:
            typeof p.role === 'string' && p.role.trim()
              ? p.role.trim().slice(0, 120)
              : null,
          isOrganizer: Boolean(p.isOrganizer),
        }))
        .filter((p) => p.name.length > 0);

      const rawSegments = Array.isArray(body.finalSegments) ? body.finalSegments : [];
      const finalSegments: MinutesInputSegmentDTO[] = rawSegments
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .slice(0, 2000)
        .map((s) => ({
          id: typeof s.id === 'string' ? s.id.trim().slice(0, 120) : '',
          speakerLabel:
            typeof s.speakerLabel === 'string' ? s.speakerLabel.trim().slice(0, 160) : '',
          text: typeof s.text === 'string' ? s.text.trim().slice(0, 12000) : '',
          startMs: typeof s.startMs === 'number' && Number.isFinite(s.startMs) ? s.startMs : null,
          endMs: typeof s.endMs === 'number' && Number.isFinite(s.endMs) ? s.endMs : null,
          startedAtSeconds:
            typeof s.startedAtSeconds === 'number' && Number.isFinite(s.startedAtSeconds)
              ? s.startedAtSeconds
              : null,
          sourceFileName:
            typeof s.sourceFileName === 'string' && s.sourceFileName.trim()
              ? s.sourceFileName.trim().slice(0, 200)
              : null,
          isGap: Boolean(s.isGap),
          isInaudible: Boolean(s.isInaudible),
        }))
        .filter((s) => s.id.length > 0 && s.text.length > 0);

      if (finalSegments.length === 0) {
        res.status(400).json({
          error:
            'Envie pelo menos um segmento final com texto para gerar a ata estruturada.',
        });
        return;
      }

      const importStatusRaw =
        typeof rawMeta.importStatus === 'string' ? rawMeta.importStatus : 'none';
      const allowedImportStatuses = new Set([
        'none',
        'in_progress',
        'partial',
        'completed',
        'failed',
      ]);

      const normalizedRequest: GenerateMinutesRequestDTO = {
        model: requestedModel,
        metadata: {
          meetingId:
            typeof rawMeta.meetingId === 'string' ? rawMeta.meetingId.trim().slice(0, 100) : '',
          title: rawMeta.title.trim().slice(0, 300),
          scheduledAtIso:
            typeof rawMeta.scheduledAtIso === 'string'
              ? rawMeta.scheduledAtIso.slice(0, 64)
              : new Date().toISOString(),
          referenceDateIso:
            typeof rawMeta.referenceDateIso === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(rawMeta.referenceDateIso.trim())
              ? rawMeta.referenceDateIso.trim()
              : null,
          startTime:
            typeof rawMeta.startTime === 'string' && /^\d{2}:\d{2}$/.test(rawMeta.startTime.trim())
              ? rawMeta.startTime.trim()
              : null,
          endTime:
            typeof rawMeta.endTime === 'string' && /^\d{2}:\d{2}$/.test(rawMeta.endTime.trim())
              ? rawMeta.endTime.trim()
              : null,
          elapsedSeconds:
            typeof rawMeta.elapsedSeconds === 'number' && Number.isFinite(rawMeta.elapsedSeconds)
              ? Math.max(0, Math.floor(rawMeta.elapsedSeconds))
              : 0,
          modalityLabel:
            typeof rawMeta.modalityLabel === 'string' && rawMeta.modalityLabel.trim()
              ? rawMeta.modalityLabel.trim().slice(0, 80)
              : 'Não informada',
          locationOrLink:
            typeof rawMeta.locationOrLink === 'string' && rawMeta.locationOrLink.trim()
              ? rawMeta.locationOrLink.trim().slice(0, 500)
              : null,
          objective:
            typeof rawMeta.objective === 'string' && rawMeta.objective.trim()
              ? rawMeta.objective.trim().slice(0, 1500)
              : null,
          agendaItems: Array.isArray(rawMeta.agendaItems)
            ? rawMeta.agendaItems
                .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
                .slice(0, 100)
                .map((a) => a.trim().slice(0, 400))
            : [],
          notes:
            typeof rawMeta.notes === 'string' && rawMeta.notes.trim()
              ? rawMeta.notes.trim().slice(0, 8000)
              : null,
          importStatus: allowedImportStatuses.has(importStatusRaw)
            ? (importStatusRaw as GenerateMinutesRequestDTO['metadata']['importStatus'])
            : 'none',
          confirmedParticipants,
        },
        finalSegments,
      };

      try {
        const result = await generateStructuredMinutesOnServer({
          ai,
          request: normalizedRequest,
        });
        res.json(result);
      } catch (err) {
        const details = extractErrorDetails(err);
        res.status(details.status).json({ error: details.message });
      }
    }
  );

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Rota de API não encontrada.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build não encontrado. Execute npm run build.');
      }
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err) {
      res.status(400).json({ error: 'JSON malformado na requisição.' });
      return;
    }
    res.status(500).json({ error: 'Erro interno no servidor.' });
  });

  const httpServer = http.createServer(app);
  attachTranscriptionWebSocket(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Meeting AI server listening on http://0.0.0.0:${PORT}`);
  });

  const handleShutdown = () => {
    void destroyAllJobs().finally(() => {
      process.exit(0);
    });
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
}

createServer().catch((err) => {
  console.error('Failed to start Meeting AI server:', err);
  process.exit(1);
});
