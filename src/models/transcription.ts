export type TranscriptionProviderId =
  | 'gemini_live'
  | 'assemblyai_realtime'
  | 'groq_whisper_v3'
  | 'groq_whisper_v3_turbo'
  | 'nvidia_nemotron_asr'
  | 'faster_whisper_selfhosted';

export type RecordedTranscriptionProviderId =
  | 'gemini_recorded'
  | 'groq_whisper_v3'
  | 'groq_whisper_v3_turbo'
  | 'assemblyai_files'
  | 'faster_whisper_local';

export type AnyTranscriptionProviderId =
  | TranscriptionProviderId
  | RecordedTranscriptionProviderId
  | 'manual';

export type TranscriptionMode =
  | 'streaming_live'
  | 'batch_chunked'
  | 'self_hosted_streaming'
  | 'recorded_file'
  | 'self_hosted_file';

export type ProviderRealStatus =
  | 'not_configured'
  | 'ready'
  | 'connecting'
  | 'unavailable'
  | 'quota_exceeded';

export type TranscriptSegmentStatus = 'partial' | 'final';

export interface ProviderCapabilities {
  live: boolean;
  file: boolean;
  diarization: boolean;
  timestamps: boolean;
}

/**
 * Segmento normalizado compartilhado entre streaming ao vivo e arquivos gravados.
 * Campos de tempo e falante permanecem ausentes (undefined) quando não confiáveis
 * ou não retornados pelo provedor — nunca são inventados.
 */
export interface NormalizedTranscriptSegment {
  id: string;
  meetingId: string;
  text: string;
  status: TranscriptSegmentStatus;
  provider: AnyTranscriptionProviderId;
  /** Posição acumulada na reunião (ms), quando conhecida de forma confiável. */
  startMs?: number;
  endMs?: number;
  /** Posição relativa ao arquivo de origem (ms), para seek no player local. */
  fileStartMs?: number;
  fileEndMs?: number;
  /** Indica se startMs/endMs são confiáveis para seek e exportação SRT/VTT. */
  hasReliableTimestamps?: boolean;
  /** Identificador de falante somente quando houver diarização confiável. */
  speakerId?: string;
  /** Rastreamento de origem para arquivos importados. */
  sourceFileId?: string;
  chunkId?: string;
  isInaudible?: boolean;
  isGap?: boolean;
}

export interface TranscriptionProviderMetadata {
  id: TranscriptionProviderId;
  displayName: string;
  vendor: string;
  model: string;
  mode: TranscriptionMode;
  modeLabel: string;
  primaryLanguage: 'pt-BR';
  supportsAutoDetect: boolean;
  freeTierCondition: string;
  requiredEnvVars: string[];
  selfHosted: boolean;
  implemented: boolean;
  protocolSummary: string;
  capabilities: ProviderCapabilities;
}

export interface TranscriptionProviderStatusDTO extends TranscriptionProviderMetadata {
  credentialsConfigured: boolean;
  status: ProviderRealStatus;
  statusDetail: string;
}

export interface TranscriptionTestResultDTO {
  providerId: TranscriptionProviderId;
  model: string;
  status: ProviderRealStatus;
  ok: boolean;
  message: string;
  latencyMs: number | null;
  testedAt: string;
  protocol?: string;
}

export interface RecordedProviderMetadata {
  id: RecordedTranscriptionProviderId;
  displayName: string;
  vendor: string;
  model: string;
  mode: 'recorded_file' | 'self_hosted_file';
  modeLabel: string;
  primaryLanguage: 'pt-BR';
  supportsAutoDetect: boolean;
  freeTierCondition: string;
  requiredEnvVars: string[];
  selfHosted: boolean;
  implemented: boolean;
  protocolSummary: string;
  capabilities: ProviderCapabilities;
}

export interface RecordedProviderStatusDTO extends RecordedProviderMetadata {
  credentialsConfigured: boolean;
  status: ProviderRealStatus;
  statusDetail: string;
}

export interface RecordedProviderTestResultDTO {
  providerId: RecordedTranscriptionProviderId;
  model: string;
  status: ProviderRealStatus;
  ok: boolean;
  message: string;
  latencyMs: number | null;
  testedAt: string;
  protocol?: string;
}

export interface RecordedAcceptedFormatDTO {
  extension: string;
  label: string;
  mimeTypes: string[];
  kind: 'audio' | 'video';
  requiresFfmpeg: boolean;
  supportedNow: boolean;
}

export interface RecordedRuntimeLimitsDTO {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string | null;
  maxFileSizeBytes: number;
  maxFileSizeMb: number;
  maxFilesPerBatch: number;
  inlineLimitBytes: number;
  chunkDurationSec: number;
  chunkOverlapSec: number;
  maxConcurrency: number;
  acceptedFormats: RecordedAcceptedFormatDTO[];
}

export interface PreparedChunkDTO {
  chunkId: string;
  index: number;
  totalChunks: number;
  offsetMs: number;
  durationMs: number;
  hasOverlapBefore: boolean;
  overlapMs: number;
  sizeBytes: number;
  mimeType: string;
}

export interface PreparedFileJobDTO {
  jobId: string;
  sourceFileId: string;
  durationMs: number | null;
  originalCodec: string | null;
  containerFormat: string | null;
  hadVideoStripped: boolean;
  audioChannels: number | null;
  sampleRateHz: number | null;
  chunks: PreparedChunkDTO[];
}

export interface TranscribeChunkResultDTO {
  chunkId: string;
  providerId: RecordedTranscriptionProviderId;
  model: string;
  usedFilesApi: boolean;
  text: string;
  segments: Array<{
    text: string;
    startMs?: number;
    endMs?: number;
    speakerId?: string;
    isInaudible?: boolean;
  }>;
  hasReliableTimestamps: boolean;
  warnings: string[];
}

export interface TranscriptionSessionConfig {
  meetingId: string;
  language: 'pt-BR';
  autoDetectLanguage: boolean;
  /** Usado apenas em provedores por segmentos (Groq Whisper: 5 a 10 segundos). */
  segmentDurationSec?: number;
}

export interface TranscriptionProviderError {
  code: ProviderRealStatus | 'protocol_error' | 'audio_error';
  message: string;
  provider: AnyTranscriptionProviderId;
}

export interface TranscriptGap {
  id: string;
  reason:
    | 'pause'
    | 'connection_lost'
    | 'reconnecting'
    | 'track_ended'
    | 'quota_exceeded'
    | 'chunk_failed'
    | 'cancelled';
  startedAt: string; // ISO real do cliente
  endedAt?: string;
  message: string;
}

/**
 * Contrato Strategy para provedores de transcrição ao vivo (streaming).
 */
export interface ITranscriptionProvider {
  readonly id: TranscriptionProviderId;
  readonly model: string;
  readonly implemented: boolean;

  start(config: TranscriptionSessionConfig): Promise<void>;
  sendAudio(pcm16Base64: string, sampleRateHz?: number): void;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
  onResult(callback: (segment: NormalizedTranscriptSegment) => void): () => void;
  onError(callback: (error: TranscriptionProviderError) => void): () => void;
  onStatusChange?(callback: (status: ProviderRealStatus, detail?: string) => void): () => void;
  onGap?(callback: (gap: TranscriptGap) => void): () => void;
}

export interface RecordedChunkTranscribeParams {
  meetingId: string;
  sourceFileId: string;
  jobId: string;
  chunk: PreparedChunkDTO;
  meetingOffsetMs: number | null;
  language: 'pt-BR';
  autoDetectLanguage: boolean;
  signal?: AbortSignal;
}

export interface RecordedChunkTranscribeOutput {
  segments: NormalizedTranscriptSegment[];
  rawText: string;
  usedFilesApi: boolean;
  model: string;
  warnings: string[];
}

/**
 * Contrato Strategy dedicado ao processamento de arquivos gravados.
 * Separado de ITranscriptionProvider (streaming), mas compartilhando
 * o contrato de segmentos normalizados (NormalizedTranscriptSegment).
 */
export interface IRecordedTranscriptionProvider {
  readonly id: RecordedTranscriptionProviderId;
  readonly model: string;
  readonly implemented: boolean;
  readonly capabilities: ProviderCapabilities;

  prepareFile(params: {
    file: File;
    sourceFileId: string;
    signal?: AbortSignal;
  }): Promise<PreparedFileJobDTO>;

  transcribeChunk(
    params: RecordedChunkTranscribeParams
  ): Promise<RecordedChunkTranscribeOutput>;

  cleanupJob(jobId: string): Promise<void>;
}

export const PROVIDER_STATUS_LABELS: Record<ProviderRealStatus, string> = {
  not_configured: 'Não configurado',
  ready: 'Pronto',
  connecting: 'Conectando',
  unavailable: 'Indisponível',
  quota_exceeded: 'Cota esgotada',
};

export const TRANSCRIPTION_PROVIDER_CATALOG: TranscriptionProviderMetadata[] = [
  {
    id: 'gemini_live',
    displayName: 'Gemini Live Transcription (Gratuito)',
    vendor: 'Google Gemini API',
    model: 'gemini-3.5-transcribe-live',
    mode: 'streaming_live',
    modeLabel: 'Streaming ao vivo (Live API)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Camada gratuita do Google AI Studio sujeita a limites de cota; cobrança nunca é ativada automaticamente.',
    requiredEnvVars: ['GEMINI_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'WebSocket no servidor → Gemini Live API v1beta (PCM 16kHz, Modality.TEXT, inputAudioTranscription).',
    capabilities: {
      live: true,
      file: false,
      diarization: false,
      timestamps: false,
    },
  },
  {
    id: 'assemblyai_realtime',
    displayName: 'AssemblyAI STT 3.7 Realtime',
    vendor: 'AssemblyAI',
    model: 'assemblyai-stt-3.7-realtime',
    mode: 'streaming_live',
    modeLabel: 'Streaming nativo (WebSocket v3)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Créditos iniciais gratuitos limitados em conta AssemblyAI (conforme plano da conta). Nenhuma cobrança automática é ativada.',
    requiredEnvVars: ['ASSEMBLYAI_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'WebSocket no servidor → wss://streaming.assemblyai.com/v3/ws (header Authorization bruto, PCM 16kHz 100ms, eventos Begin/Turn/Termination, controles ForceEndpoint/Terminate).',
    capabilities: {
      live: true,
      file: false,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'groq_whisper_v3',
    displayName: 'Groq Whisper Large v3',
    vendor: 'Groq',
    model: 'whisper-large-v3',
    mode: 'batch_chunked',
    modeLabel: 'Por segmentos WAV de 5–10s (não é streaming nativo)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Camada gratuita Groq: ~20 req/min, 2.000 req/dia, até 25 MB/arquivo (duração mínima contabilizada: 10s). Sem cobrança automática.',
    requiredEnvVars: ['GROQ_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'Modo por segmentos (não streaming nativo): gera arquivos WAV RIFF independentes de 8s (5–10s) com 1,5s de sobreposição, filtro de silêncio, contexto via prompt, deduplicação na fronteira e controle ~20 RPM → POST /openai/v1/audio/transcriptions.',
    capabilities: {
      live: true,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'groq_whisper_v3_turbo',
    displayName: 'Groq Whisper Large v3 Turbo',
    vendor: 'Groq',
    model: 'whisper-large-v3-turbo',
    mode: 'batch_chunked',
    modeLabel: 'Por segmentos WAV de 5–10s (não é streaming nativo · rápido)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Camada gratuita Groq: ~20 req/min, 2.000 req/dia, até 25 MB/arquivo (duração mínima contabilizada: 10s). Sem cobrança automática.',
    requiredEnvVars: ['GROQ_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'Modo por segmentos (não streaming nativo): gera arquivos WAV RIFF independentes de 8s (5–10s) com 1,5s de sobreposição, filtro de silêncio, contexto via prompt, deduplicação na fronteira e controle ~20 RPM → POST /openai/v1/audio/transcriptions.',
    capabilities: {
      live: true,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'nvidia_nemotron_asr',
    displayName: 'NVIDIA Nemotron 3.5 ASR Streaming 0.6B',
    vendor: 'Servidor próprio (Self-hosted)',
    model: 'nemotron-3.5-asr-streaming-0.6b',
    mode: 'self_hosted_streaming',
    modeLabel: 'Streaming em servidor próprio autenticado',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: false,
    freeTierCondition:
      'Gratuito em software (requer sua própria GPU/infraestrutura externa; nunca é simulado no AI Studio).',
    requiredEnvVars: ['NEMOTRON_ASR_URL', 'NEMOTRON_ASR_TOKEN'],
    selfHosted: true,
    implemented: true,
    protocolSummary:
      'Proxy WebSocket autenticado (Authorization: Bearer NEMOTRON_ASR_TOKEN) para servidor próprio público validado (bloqueia IPs privados/metadados). Permanece indisponível sem infraestrutura ativa.',
    capabilities: {
      live: true,
      file: false,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'faster_whisper_selfhosted',
    displayName: 'Faster-Whisper / RealtimeSTT',
    vendor: 'Servidor próprio (Self-hosted)',
    model: 'faster-whisper-realtimestt',
    mode: 'self_hosted_streaming',
    modeLabel: 'Streaming em servidor próprio autenticado',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Código aberto gratuito (requer sua própria infraestrutura externa; nunca é simulado no AI Studio).',
    requiredEnvVars: ['FASTER_WHISPER_URL', 'FASTER_WHISPER_TOKEN'],
    selfHosted: true,
    implemented: true,
    protocolSummary:
      'Proxy WebSocket autenticado (Authorization: Bearer FASTER_WHISPER_TOKEN) para servidor próprio público validado (bloqueia IPs privados/metadados). Permanece indisponível sem infraestrutura ativa.',
    capabilities: {
      live: true,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
];

export const RECORDED_PROVIDER_CATALOG: RecordedProviderMetadata[] = [
  {
    id: 'gemini_recorded',
    displayName: 'Gemini Transcribe (Arquivos — Gratuito)',
    vendor: 'Google Gemini API',
    model: 'gemini-3.5-transcribe',
    mode: 'recorded_file',
    modeLabel: 'Upload / blocos independentes (generateContent + Files API)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Camada gratuita do Google AI Studio sujeita a limites de cota; cobrança nunca é ativada automaticamente.',
    requiredEnvVars: ['GEMINI_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'Extração de áudio no servidor via FFmpeg (sem vídeo), divisão em blocos de até 8 min com sobreposição de 5s e envio via ai.models.generateContent (inlineData ou Files API com remoção imediata após uso).',
    capabilities: {
      live: false,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'groq_whisper_v3',
    displayName: 'Groq Whisper Large v3 (Arquivos)',
    vendor: 'Groq',
    model: 'whisper-large-v3',
    mode: 'recorded_file',
    modeLabel: 'Por blocos independentes (API REST, até 25 MB/bloco)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Camada gratuita Groq: ~20 req/min, 2.000 req/dia, até 25 MB/arquivo (duração mínima contabilizada: 10s).',
    requiredEnvVars: ['GROQ_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'Envia cada bloco MP3 extraído pelo servidor via multipart/form-data para POST https://api.groq.com/openai/v1/audio/transcriptions (verbose_json, filtro no_speech_prob).',
    capabilities: {
      live: false,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'groq_whisper_v3_turbo',
    displayName: 'Groq Whisper Large v3 Turbo (Arquivos)',
    vendor: 'Groq',
    model: 'whisper-large-v3-turbo',
    mode: 'recorded_file',
    modeLabel: 'Por blocos independentes (API REST rápida, até 25 MB/bloco)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Camada gratuita Groq: ~20 req/min, 2.000 req/dia, até 25 MB/arquivo (duração mínima contabilizada: 10s).',
    requiredEnvVars: ['GROQ_API_KEY'],
    selfHosted: false,
    implemented: true,
    protocolSummary:
      'Envia cada bloco MP3 extraído pelo servidor via multipart/form-data para POST https://api.groq.com/openai/v1/audio/transcriptions (verbose_json, filtro no_speech_prob).',
    capabilities: {
      live: false,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
  {
    id: 'assemblyai_files',
    displayName: 'AssemblyAI (Arquivos)',
    vendor: 'AssemblyAI',
    model: 'assemblyai-universal-2',
    mode: 'recorded_file',
    modeLabel: 'Transcrição assíncrona de arquivos',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Créditos iniciais gratuitos limitados em conta AssemblyAI (conforme plano da conta).',
    requiredEnvVars: ['ASSEMBLYAI_API_KEY'],
    selfHosted: false,
    implemented: false,
    protocolSummary:
      'Adaptador assíncrono de arquivos pendente (use AssemblyAI STT 3.7 Realtime para sessões ao vivo via WebSocket v3).',
    capabilities: {
      live: false,
      file: true,
      diarization: true,
      timestamps: true,
    },
  },
  {
    id: 'faster_whisper_local',
    displayName: 'Faster-Whisper Local (Self-hosted)',
    vendor: 'Servidor próprio autenticado',
    model: 'faster-whisper-local',
    mode: 'self_hosted_file',
    modeLabel: 'Servidor próprio HTTP OpenAI-compatible (sem terceiros)',
    primaryLanguage: 'pt-BR',
    supportsAutoDetect: true,
    freeTierCondition:
      'Código aberto gratuito (executa apenas em seu servidor próprio; nunca simulado no AI Studio).',
    requiredEnvVars: ['FASTER_WHISPER_URL', 'FASTER_WHISPER_TOKEN'],
    selfHosted: true,
    implemented: true,
    protocolSummary:
      'Envia blocos para FASTER_WHISPER_URL/v1/audio/transcriptions com Authorization: Bearer FASTER_WHISPER_TOKEN. Indisponível sem servidor próprio ativo.',
    capabilities: {
      live: false,
      file: true,
      diarization: false,
      timestamps: true,
    },
  },
];

export function getProviderMetadata(
  id: TranscriptionProviderId
): TranscriptionProviderMetadata {
  return (
    TRANSCRIPTION_PROVIDER_CATALOG.find((item) => item.id === id) ??
    TRANSCRIPTION_PROVIDER_CATALOG[0]
  );
}

export function getRecordedProviderMetadata(
  id: RecordedTranscriptionProviderId
): RecordedProviderMetadata {
  return (
    RECORDED_PROVIDER_CATALOG.find((item) => item.id === id) ??
    RECORDED_PROVIDER_CATALOG[0]
  );
}
