import type {
  AssistantRequestDTO,
  AssistantResponseDTO,
} from '../models/assistant';
import type { RuntimeCapabilities } from '../models/entities';
import type {
  GenerateMinutesRequestDTO,
  GenerateMinutesResponseDTO,
} from '../models/minutes';
import type {
  PreparedFileJobDTO,
  RecordedProviderStatusDTO,
  RecordedProviderTestResultDTO,
  RecordedRuntimeLimitsDTO,
  RecordedTranscriptionProviderId,
  TranscribeChunkResultDTO,
  TranscriptionProviderId,
  TranscriptionProviderStatusDTO,
  TranscriptionTestResultDTO,
} from '../models/transcription';

export interface AiChatMessagePayload {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiChatResponse {
  reply: string;
  model: string;
  generatedAt: string;
}

export interface AiMinutesResponse {
  summary: string;
  decisions: string[];
  nextSteps: string[];
  model: string;
  generatedAt: string;
}

export interface TranscriptionProvidersResponse {
  providers: TranscriptionProviderStatusDTO[];
  recommendedDefault: TranscriptionProviderId;
  textModelsForMinutes: string[];
  defaultTextModel: string;
  checkedAt: string;
}

export interface RecordedProvidersResponse {
  providers: RecordedProviderStatusDTO[];
  recommendedDefault: RecordedTranscriptionProviderId;
  limits: RecordedRuntimeLimitsDTO;
  checkedAt: string;
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    const parsed = await res.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function fetchRuntimeCapabilities(): Promise<RuntimeCapabilities> {
  const res = await fetch('/api/runtime/capabilities', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('Não foi possível consultar as capacidades do runtime de servidor.');
  }
  return (await res.json()) as RuntimeCapabilities;
}

export async function fetchTranscriptionProviders(): Promise<TranscriptionProvidersResponse> {
  const res = await fetch('/api/transcription/providers', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('Não foi possível consultar o status dos provedores de transcrição.');
  }
  return (await res.json()) as TranscriptionProvidersResponse;
}

export async function testTranscriptionProviderConnection(params: {
  providerId: TranscriptionProviderId;
  language?: 'pt-BR';
  autoDetectLanguage?: boolean;
}): Promise<TranscriptionTestResultDTO> {
  const res = await fetch('/api/transcription/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonSafe(res);
  if (typeof data.providerId === 'string' && typeof data.status === 'string') {
    return data as unknown as TranscriptionTestResultDTO;
  }
  const msg =
    typeof data.error === 'string'
      ? data.error
      : `Erro HTTP ${res.status} ao testar conexão com o provedor.`;
  throw new Error(msg);
}

export async function fetchRecordedProviders(): Promise<RecordedProvidersResponse> {
  const res = await fetch('/api/recorded/providers', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(
      'Não foi possível consultar os provedores e limites de transcrição de arquivos.'
    );
  }
  return (await res.json()) as RecordedProvidersResponse;
}

export async function testRecordedProviderConnection(params: {
  providerId: RecordedTranscriptionProviderId;
}): Promise<RecordedProviderTestResultDTO> {
  const res = await fetch('/api/recorded/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonSafe(res);
  if (typeof data.providerId === 'string' && typeof data.status === 'string') {
    return data as unknown as RecordedProviderTestResultDTO;
  }
  const msg =
    typeof data.error === 'string'
      ? data.error
      : `Erro HTTP ${res.status} ao testar o provedor de arquivos.`;
  throw new Error(msg);
}

export async function prepareRecordedFileOnServer(params: {
  file: File;
  sourceFileId: string;
  signal?: AbortSignal;
}): Promise<PreparedFileJobDTO> {
  const form = new FormData();
  form.append('sourceFileId', params.sourceFileId);
  form.append('file', params.file, params.file.name);

  const res = await fetch('/api/recorded/prepare', {
    method: 'POST',
    body: form,
    signal: params.signal,
  });

  const data = await parseJsonSafe(res);
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} ao validar e preparar o arquivo no servidor.`;
    throw new Error(msg);
  }
  return data as unknown as PreparedFileJobDTO;
}

export async function transcribeRecordedChunkOnServer(params: {
  jobId: string;
  chunkId: string;
  providerId: RecordedTranscriptionProviderId;
  language: 'pt-BR';
  autoDetectLanguage: boolean;
  signal?: AbortSignal;
}): Promise<TranscribeChunkResultDTO> {
  const res = await fetch('/api/recorded/transcribe-chunk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      jobId: params.jobId,
      chunkId: params.chunkId,
      providerId: params.providerId,
      language: params.language,
      autoDetectLanguage: params.autoDetectLanguage,
    }),
    signal: params.signal,
  });

  const data = await parseJsonSafe(res);
  if (!res.ok) {
    const err = new Error(
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} ao transcrever bloco de áudio.`
    ) as Error & { code?: string; status?: number };
    err.code = typeof data.code === 'string' ? data.code : undefined;
    err.status = res.status;
    throw err;
  }
  return data as unknown as TranscribeChunkResultDTO;
}

export async function deleteRecordedJobOnServer(jobId: string): Promise<void> {
  try {
    await fetch(`/api/recorded/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
  } catch {
    // Cleanup é best-effort no cliente; o servidor também aplica TTL automático.
  }
}

export async function sendAiChatMessage(params: {
  message: string;
  context: string;
  history: AiChatMessagePayload[];
  model: string;
}): Promise<AiChatResponse> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} ao consultar o assistente no servidor.`;
    throw new Error(msg);
  }
  return data as unknown as AiChatResponse;
}

export async function requestStructuredMinutesDraft(
  payload: GenerateMinutesRequestDTO
): Promise<GenerateMinutesResponseDTO> {
  const res = await fetch('/api/ai/minutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} ao gerar ata estruturada no servidor.`;
    throw new Error(msg);
  }
  return data as unknown as GenerateMinutesResponseDTO;
}

export async function sendAssistantToolRequest(
  payload: AssistantRequestDTO
): Promise<AssistantResponseDTO> {
  const res = await fetch('/api/ai/assistant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} ao consultar o assistente com ferramentas no servidor.`;
    throw new Error(msg);
  }
  return data as unknown as AssistantResponseDTO;
}

export async function requestTextEmbeddings(
  payload: import('../models/assistant').EmbeddingsRequestDTO
): Promise<import('../models/assistant').EmbeddingsResponseDTO> {
  const res = await fetch('/api/ai/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} ao gerar embeddings no servidor.`;
    throw new Error(msg);
  }
  return data as unknown as import('../models/assistant').EmbeddingsResponseDTO;
}
