import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import dns from 'node:dns/promises';
import fsp from 'node:fs/promises';
import net from 'node:net';
import WebSocket from 'ws';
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
} from '../src/models/transcription.ts';
import { trimBoundaryOverlap } from '../src/services/transcriptConsolidation.ts';

export const GEMINI_LIVE_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe-live';
export const GEMINI_RECORDED_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const ASSEMBLYAI_REALTIME_MODEL = 'assemblyai-stt-3.7-realtime';
export const ASSEMBLYAI_WS_URL = 'wss://streaming.assemblyai.com/v3/ws';
export const GROQ_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';

/** Limite de arquivo da camada gratuita Groq Whisper (25 MB). */
export const GROQ_FREE_MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Duração padrão de cada segmento WAV independente enviado ao Groq (entre 5s e 10s). */
export const GROQ_DEFAULT_SEGMENT_SEC = 8;
export const GROQ_MIN_SEGMENT_SEC = 5;
export const GROQ_MAX_SEGMENT_SEC = 10;
/** Sobreposição de contexto acústico mantida entre segmentos consecutivos do Groq (1.5s). */
export const GROQ_OVERLAP_SEC = 1.5;
/** Intervalo mínimo entre requisições para respeitar limite gratuito (~20 RPM = 1 req / 3s). */
export const GROQ_MIN_REQUEST_INTERVAL_MS = 3100;
/** Limiar conservador de RMS (PCM16 normalizado 0..1) abaixo do qual o trecho é considerado silêncio. */
const SILENCE_RMS_THRESHOLD = 0.0035;

export function readValidSecret(envName: string): string | null {
  const raw = process.env[envName]?.trim();
  if (!raw || raw === 'MY_GEMINI_API_KEY') return null;
  return raw;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice('::ffff:'.length);
    if (net.isIPv4(v4)) return isPrivateOrReservedIpv4(v4);
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata' ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIPv4(lower)) return isPrivateOrReservedIpv4(lower);
  if (net.isIPv6(lower)) return isPrivateOrReservedIpv6(lower);
  return false;
}

export interface SelfHostedUrlValidation {
  ok: boolean;
  url?: URL;
  reason?: string;
}

/**
 * Valida sintaticamente a URL de servidor próprio configurada em variável de ambiente.
 * Bloqueia esquemas não permitidos, loopback, link-local/metadata e faixas privadas.
 */
export function validateSelfHostedUrlSync(
  raw: string | null,
  allowedProtocols: Array<'https:' | 'http:' | 'wss:' | 'ws:'> = ['https:', 'wss:', 'http:', 'ws:']
): SelfHostedUrlValidation {
  if (!raw) {
    return { ok: false, reason: 'URL não configurada.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'URL inválida.' };
  }
  if (!allowedProtocols.includes(parsed.protocol as 'https:' | 'http:' | 'wss:' | 'ws:')) {
    return { ok: false, reason: `Protocolo não suportado (${parsed.protocol}).` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Credenciais embutidas na URL não são permitidas; use a variável de token.' };
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!cleanHost || isBlockedHostname(cleanHost)) {
    return {
      ok: false,
      reason: 'Endereço local, privado ou de metadados bloqueado por política de segurança.',
    };
  }
  return { ok: true, url: parsed };
}

/**
 * Validação assíncrona com resolução DNS para impedir redirecionamento a IPs privados/metadata.
 */
export async function validateSelfHostedUrlResolved(
  raw: string | null,
  allowedProtocols?: Array<'https:' | 'http:' | 'wss:' | 'ws:'>
): Promise<SelfHostedUrlValidation> {
  const base = validateSelfHostedUrlSync(raw, allowedProtocols);
  if (!base.ok || !base.url) return base;

  const cleanHost = base.url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(cleanHost)) {
    return base;
  }

  try {
    const records = await dns.lookup(cleanHost, { all: true, verbatim: true });
    if (records.length === 0) {
      return { ok: false, reason: 'Não foi possível resolver o host do servidor próprio.' };
    }
    for (const rec of records) {
      if (rec.family === 4 && isPrivateOrReservedIpv4(rec.address)) {
        return { ok: false, reason: 'Host resolve para endereço IP privado/reservado bloqueado.' };
      }
      if (rec.family === 6 && isPrivateOrReservedIpv6(rec.address)) {
        return { ok: false, reason: 'Host resolve para endereço IPv6 privado/reservado bloqueado.' };
      }
    }
    return base;
  } catch {
    return { ok: false, reason: 'Servidor próprio inacessível (falha na resolução DNS).' };
  }
}

function toWebSocketUrl(url: URL): string {
  const copy = new URL(url.toString());
  if (copy.protocol === 'https:') copy.protocol = 'wss:';
  else if (copy.protocol === 'http:') copy.protocol = 'ws:';
  return copy.toString();
}

/**
 * Gera um arquivo WAV (RIFF / PCM signed 16-bit little-endian) independente e válido
 * a partir de um buffer PCM16 bruto.
 */
export function encodePcm16ToWavBuffer(
  pcm16: Buffer,
  sampleRateHz = 16000,
  numChannels = 1
): Buffer {
  const bitsPerSample = 16;
  const byteRate = (sampleRateHz * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcm16.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcm16]);
}

/** Calcula o RMS normalizado (0..1) de um buffer PCM16 little-endian. */
export function computePcm16Rms(pcm16: Buffer): number {
  const sampleCount = Math.floor(pcm16.length / 2);
  if (sampleCount === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcm16.readInt16LE(i * 2) / 32768;
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}

/** Extrai cauda curta (~200 chars) do histórico recente para usar como contexto (prompt) do Whisper. */
export function buildWhisperContextPrompt(previousTranscript: string, maxChars = 200): string {
  const clean = previousTranscript.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(-maxChars);
  const firstSpace = slice.indexOf(' ');
  return firstSpace > 0 ? slice.slice(firstSpace + 1).trim() : slice.trim();
}

export function clampGroqSegmentSec(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : GROQ_DEFAULT_SEGMENT_SEC;
  return Math.min(GROQ_MAX_SEGMENT_SEC, Math.max(GROQ_MIN_SEGMENT_SEC, Math.round(n)));
}

function mapHttpStatusToProviderError(
  providerName: string,
  status: number,
  detail: string
): { status: number; providerStatus: ProviderRealStatus; message: string } {
  const safeDetail = detail.slice(0, 180).trim();
  if (status === 429) {
    return {
      status: 429,
      providerStatus: 'quota_exceeded',
      message: `Limite de taxa/cota atingido em ${providerName} (HTTP 429). Nenhuma cobrança ou troca automática foi ativada.${safeDetail ? ` (${safeDetail})` : ''}`,
    };
  }
  if (status === 402) {
    return {
      status: 402,
      providerStatus: 'quota_exceeded',
      message: `Créditos esgotados em ${providerName} (HTTP 402). Nenhuma cobrança automática foi ativada.`,
    };
  }
  if (status === 401 || status === 403) {
    return {
      status: status,
      providerStatus: 'unavailable',
      message: `Credencial/token recusado por ${providerName} (HTTP ${status}). Verifique as variáveis de ambiente no servidor.`,
    };
  }
  if (status === 413) {
    return {
      status: 413,
      providerStatus: 'unavailable',
      message: `Arquivo/segmento excede o tamanho máximo aceito por ${providerName} (HTTP 413).`,
    };
  }
  return {
    status: 502,
    providerStatus: 'unavailable',
    message: `Falha ao comunicar com ${providerName} (HTTP ${status}).${safeDetail ? ` ${safeDetail}` : ''}`,
  };
}

export function evaluateLiveProviderStatus(
  id: TranscriptionProviderId,
  hasGeminiLive: boolean
): TranscriptionProviderStatusDTO {
  const meta =
    TRANSCRIPTION_PROVIDER_CATALOG.find((item) => item.id === id) ??
    TRANSCRIPTION_PROVIDER_CATALOG[0];

  if (id === 'gemini_live') {
    return {
      ...meta,
      credentialsConfigured: hasGeminiLive,
      status: hasGeminiLive ? 'ready' : 'not_configured',
      statusDetail: hasGeminiLive
        ? 'GEMINI_API_KEY presente no servidor. Use "Testar conexão" para validar uma sessão real Live API.'
        : 'GEMINI_API_KEY não configurada no ambiente do servidor.',
    };
  }

  if (id === 'assemblyai_realtime') {
    const hasKey = readValidSecret('ASSEMBLYAI_API_KEY') !== null;
    return {
      ...meta,
      credentialsConfigured: hasKey,
      status: hasKey ? 'ready' : 'not_configured',
      statusDetail: hasKey
        ? 'ASSEMBLYAI_API_KEY presente no servidor. Adaptador WebSocket v3 (STT 3.7 Realtime) pronto; clique em "Testar conexão" para validar handshake.'
        : 'ASSEMBLYAI_API_KEY não configurada no servidor. Permanece indisponível sem troca automática.',
    };
  }

  if (id === 'groq_whisper_v3' || id === 'groq_whisper_v3_turbo') {
    const hasKey = readValidSecret('GROQ_API_KEY') !== null;
    return {
      ...meta,
      credentialsConfigured: hasKey,
      status: hasKey ? 'ready' : 'not_configured',
      statusDetail: hasKey
        ? `GROQ_API_KEY presente no servidor. Opera por segmentos WAV independentes de 5–10s (não é streaming nativo; sobreposição 1,5s, limite gratuito ~20 RPM / 25 MB).`
        : 'GROQ_API_KEY não configurada no servidor. Permanece indisponível sem troca automática.',
    };
  }

  if (id === 'nvidia_nemotron_asr') {
    const rawUrl = readValidSecret('NEMOTRON_ASR_URL');
    const token = readValidSecret('NEMOTRON_ASR_TOKEN');
    const urlCheck = validateSelfHostedUrlSync(rawUrl);
    if (!rawUrl || !token) {
      return {
        ...meta,
        credentialsConfigured: false,
        status: 'not_configured',
        statusDetail:
          'Defina NEMOTRON_ASR_URL e NEMOTRON_ASR_TOKEN no servidor. Este modelo não é executado nem simulado no AI Studio.',
      };
    }
    if (!urlCheck.ok) {
      return {
        ...meta,
        credentialsConfigured: false,
        status: 'unavailable',
        statusDetail: `NEMOTRON_ASR_URL rejeitada: ${urlCheck.reason}`,
      };
    }
    return {
      ...meta,
      credentialsConfigured: true,
      status: 'unavailable',
      statusDetail:
        'NEMOTRON_ASR_URL e token configurados. Use "Testar conexão" para confirmar disponibilidade real do servidor próprio.',
    };
  }

  const fwUrl = readValidSecret('FASTER_WHISPER_URL');
  const fwToken = readValidSecret('FASTER_WHISPER_TOKEN');
  const fwCheck = validateSelfHostedUrlSync(fwUrl);
  if (!fwUrl || !fwToken) {
    return {
      ...meta,
      credentialsConfigured: false,
      status: 'not_configured',
      statusDetail:
        'Defina FASTER_WHISPER_URL e FASTER_WHISPER_TOKEN no servidor. Este modelo não é executado nem simulado no AI Studio.',
    };
  }
  if (!fwCheck.ok) {
    return {
      ...meta,
      credentialsConfigured: false,
      status: 'unavailable',
      statusDetail: `FASTER_WHISPER_URL rejeitada: ${fwCheck.reason}`,
    };
  }
  return {
    ...meta,
    credentialsConfigured: true,
    status: 'unavailable',
    statusDetail:
      'FASTER_WHISPER_URL e token configurados. Use "Testar conexão" para confirmar disponibilidade real do servidor próprio.',
  };
}

export function evaluateRecordedProviderStatusDTO(
  id: RecordedTranscriptionProviderId,
  hasGemini: boolean
): RecordedProviderStatusDTO {
  const meta =
    RECORDED_PROVIDER_CATALOG.find((item) => item.id === id) ??
    RECORDED_PROVIDER_CATALOG[0];

  if (id === 'gemini_recorded') {
    return {
      ...meta,
      credentialsConfigured: hasGemini,
      status: hasGemini ? 'ready' : 'not_configured',
      statusDetail: hasGemini
        ? `GEMINI_API_KEY presente no servidor. Modelo dedicado de arquivos (${GEMINI_RECORDED_TRANSCRIBE_MODEL}), independente do streaming ao vivo.`
        : 'GEMINI_API_KEY não configurada no ambiente do servidor.',
    };
  }

  if (id === 'groq_whisper_v3' || id === 'groq_whisper_v3_turbo') {
    const hasKey = readValidSecret('GROQ_API_KEY') !== null;
    return {
      ...meta,
      credentialsConfigured: hasKey,
      status: hasKey ? 'ready' : 'not_configured',
      statusDetail: hasKey
        ? 'GROQ_API_KEY presente no servidor. Envia blocos de até 25 MB via POST /openai/v1/audio/transcriptions (verbose_json).'
        : 'GROQ_API_KEY não configurada no servidor.',
    };
  }

  if (id === 'assemblyai_files') {
    const hasKey = readValidSecret('ASSEMBLYAI_API_KEY') !== null;
    return {
      ...meta,
      credentialsConfigured: hasKey,
      status: hasKey ? 'unavailable' : 'not_configured',
      statusDetail: hasKey
        ? 'ASSEMBLYAI_API_KEY detectada, mas o adaptador assíncrono de arquivos ainda não foi habilitado (use STT 3.7 Realtime para ao vivo).'
        : 'ASSEMBLYAI_API_KEY não configurada no servidor.',
    };
  }

  const fwUrl = readValidSecret('FASTER_WHISPER_URL');
  const fwToken = readValidSecret('FASTER_WHISPER_TOKEN');
  const fwCheck = validateSelfHostedUrlSync(fwUrl, ['https:', 'http:']);
  if (!fwUrl || !fwToken) {
    return {
      ...meta,
      credentialsConfigured: false,
      status: 'not_configured',
      statusDetail:
        'Defina FASTER_WHISPER_URL (HTTPS/HTTP) e FASTER_WHISPER_TOKEN no servidor próprio. Nunca é simulado no AI Studio.',
    };
  }
  if (!fwCheck.ok) {
    return {
      ...meta,
      credentialsConfigured: false,
      status: 'unavailable',
      statusDetail: `FASTER_WHISPER_URL rejeitada: ${fwCheck.reason}`,
    };
  }
  return {
    ...meta,
    credentialsConfigured: true,
    status: 'unavailable',
    statusDetail:
      'Servidor próprio configurado. Use "Testar provedor de arquivos" para confirmar disponibilidade real.',
  };
}

/** Constrói a URL oficial do AssemblyAI Streaming API v3 (`v3/ws`). */
export function buildAssemblyAiRealtimeUrl(params: {
  sampleRateHz?: number;
  autoDetectLanguage: boolean;
}): string {
  const url = new URL(ASSEMBLYAI_WS_URL);
  url.searchParams.set('speech_model', ASSEMBLYAI_REALTIME_MODEL);
  url.searchParams.set('sample_rate', String(params.sampleRateHz ?? 16000));
  if (!params.autoDetectLanguage) {
    // Documentação AssemblyAI v3/ws: `language_codes=pt` direciona para português;
    // omitir o parâmetro habilita detecção automática nativa nos 32 idiomas.
    url.searchParams.set('language_codes', 'pt');
  }
  return url.toString();
}

export async function testAssemblyAiRealtimeConnection(params: {
  autoDetectLanguage: boolean;
}): Promise<TranscriptionTestResultDTO> {
  const testedAt = new Date().toISOString();
  const apiKey = readValidSecret('ASSEMBLYAI_API_KEY');
  const protocol = 'AssemblyAI Streaming WebSocket API v3 (wss://streaming.assemblyai.com/v3/ws)';

  if (!apiKey) {
    return {
      providerId: 'assemblyai_realtime',
      model: ASSEMBLYAI_REALTIME_MODEL,
      status: 'not_configured',
      ok: false,
      message: 'ASSEMBLYAI_API_KEY não está configurada no servidor.',
      latencyMs: null,
      testedAt,
      protocol,
    };
  }

  const startedAt = Date.now();
  const wsUrl = buildAssemblyAiRealtimeUrl({
    sampleRateHz: 16000,
    autoDetectLanguage: params.autoDetectLanguage,
  });

  return new Promise<TranscriptionTestResultDTO>((resolve) => {
    let settled = false;
    const finish = (result: TranscriptionTestResultDTO) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    // Documentação oficial: header Authorization usa a API key bruta, SEM prefixo "Bearer".
    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: apiKey,
      },
      handshakeTimeout: 8000,
    });

    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      finish({
        providerId: 'assemblyai_realtime',
        model: ASSEMBLYAI_REALTIME_MODEL,
        status: 'unavailable',
        ok: false,
        message: 'Tempo esgotado ao aguardar handshake/Begin da AssemblyAI v3.',
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    }, 9000);

    ws.on('unexpected-response', (_req, res) => {
      const code = res.statusCode ?? 502;
      const mapped = mapHttpStatusToProviderError('AssemblyAI', code, res.statusMessage ?? '');
      finish({
        providerId: 'assemblyai_realtime',
        model: ASSEMBLYAI_REALTIME_MODEL,
        status: mapped.providerStatus,
        ok: false,
        message: mapped.message,
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    });

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString()) as { type?: string; id?: string; error?: string };
        if (parsed.type === 'Begin') {
          const latencyMs = Date.now() - startedAt;
          try {
            ws.send(JSON.stringify({ type: 'Terminate' }));
          } catch {
            // ignore
          }
          setTimeout(() => {
            try {
              ws.close(1000, 'Teste concluído');
            } catch {
              // ignore
            }
          }, 150);
          finish({
            providerId: 'assemblyai_realtime',
            model: ASSEMBLYAI_REALTIME_MODEL,
            status: 'ready',
            ok: true,
            message: `Sessão real AssemblyAI STT 3.7 Realtime iniciada (Begin) e encerrada com Terminate (${params.autoDetectLanguage ? 'detecção automática' : 'pt'}).`,
            latencyMs,
            testedAt,
            protocol,
          });
        } else if (parsed.error) {
          finish({
            providerId: 'assemblyai_realtime',
            model: ASSEMBLYAI_REALTIME_MODEL,
            status: 'unavailable',
            ok: false,
            message: `AssemblyAI retornou erro: ${String(parsed.error).slice(0, 180)}`,
            latencyMs: Date.now() - startedAt,
            testedAt,
            protocol,
          });
        }
      } catch {
        // ignora frames não-JSON
      }
    });

    ws.on('error', (err) => {
      finish({
        providerId: 'assemblyai_realtime',
        model: ASSEMBLYAI_REALTIME_MODEL,
        status: 'unavailable',
        ok: false,
        message: `Erro na conexão WebSocket com AssemblyAI: ${err.message.slice(0, 160)}`,
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    });

    ws.on('close', (code, reasonBuf) => {
      if (settled) return;
      const reason = reasonBuf.toString();
      const isAuthOrQuota = code === 4001 || code === 4002 || code === 4003 || code === 4029;
      const status: ProviderRealStatus =
        code === 4002 || code === 4029 ? 'quota_exceeded' : 'unavailable';
      finish({
        providerId: 'assemblyai_realtime',
        model: ASSEMBLYAI_REALTIME_MODEL,
        status,
        ok: false,
        message: isAuthOrQuota
          ? `AssemblyAI encerrou a sessão (código ${code})${reason ? `: ${reason.slice(0, 150)}` : ''}. Verifique chave/créditos sem ativar cobrança automática.`
          : `Conexão AssemblyAI fechada antes do evento Begin (código ${code})${reason ? `: ${reason.slice(0, 150)}` : ''}.`,
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    });
  });
}

export async function testGroqWhisperConnection(
  providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo'
): Promise<TranscriptionTestResultDTO & RecordedProviderTestResultDTO> {
  const model = providerId === 'groq_whisper_v3_turbo' ? 'whisper-large-v3-turbo' : 'whisper-large-v3';
  const testedAt = new Date().toISOString();
  const apiKey = readValidSecret('GROQ_API_KEY');
  const protocol =
    'Groq Audio Transcriptions API (POST /openai/v1/audio/transcriptions — segmentos WAV 5–10s, não streaming nativo)';

  if (!apiKey) {
    return {
      providerId,
      model,
      status: 'not_configured',
      ok: false,
      message: 'GROQ_API_KEY não está configurada no servidor.',
      latencyMs: null,
      testedAt,
      protocol,
    };
  }

  const startedAt = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${GROQ_MODELS_URL}/${encodeURIComponent(model)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const mapped = mapHttpStatusToProviderError('Groq', res.status, errText);
      return {
        providerId,
        model,
        status: mapped.providerStatus,
        ok: false,
        message: mapped.message,
        latencyMs,
        testedAt,
        protocol,
      };
    }

    return {
      providerId,
      model,
      status: 'ready',
      ok: true,
      message: `Modelo ${model} verificado na API Groq. Modo ao vivo usa segmentos WAV independentes de 5–10s (não é streaming nativo).`,
      latencyMs,
      testedAt,
      protocol,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'erro de rede';
    return {
      providerId,
      model,
      status: 'unavailable',
      ok: false,
      message: `Falha ao validar modelo ${model} na Groq: ${msg.slice(0, 160)}`,
      latencyMs: Date.now() - startedAt,
      testedAt,
      protocol,
    };
  }
}

export async function testSelfHostedAsrConnection(
  providerId: 'nvidia_nemotron_asr' | 'faster_whisper_selfhosted'
): Promise<TranscriptionTestResultDTO> {
  const testedAt = new Date().toISOString();
  const isNemotron = providerId === 'nvidia_nemotron_asr';
  const model = isNemotron ? 'nemotron-3.5-asr-streaming-0.6b' : 'faster-whisper-realtimestt';
  const urlEnv = isNemotron ? 'NEMOTRON_ASR_URL' : 'FASTER_WHISPER_URL';
  const tokenEnv = isNemotron ? 'NEMOTRON_ASR_TOKEN' : 'FASTER_WHISPER_TOKEN';
  const rawUrl = readValidSecret(urlEnv);
  const token = readValidSecret(tokenEnv);
  const protocol = `Servidor próprio autenticado via WebSocket (Bearer ${tokenEnv})`;

  if (!rawUrl || !token) {
    return {
      providerId,
      model,
      status: 'not_configured',
      ok: false,
      message: `Variáveis ${urlEnv} e ${tokenEnv} não configuradas no servidor. Este modelo não é simulado no AI Studio.`,
      latencyMs: null,
      testedAt,
      protocol,
    };
  }

  const check = await validateSelfHostedUrlResolved(rawUrl);
  if (!check.ok || !check.url) {
    return {
      providerId,
      model,
      status: 'unavailable',
      ok: false,
      message: `URL ${urlEnv} rejeitada: ${check.reason}`,
      latencyMs: null,
      testedAt,
      protocol,
    };
  }

  const startedAt = Date.now();
  const wsUrl = toWebSocketUrl(check.url);

  return new Promise<TranscriptionTestResultDTO>((resolve) => {
    let settled = false;
    const finish = (result: TranscriptionTestResultDTO) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      handshakeTimeout: 6000,
    });

    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      finish({
        providerId,
        model,
        status: 'unavailable',
        ok: false,
        message: `Tempo esgotado ao conectar no servidor próprio (${check.url!.host}).`,
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    }, 7000);

    ws.on('unexpected-response', (_req, res) => {
      const code = res.statusCode ?? 502;
      const mapped = mapHttpStatusToProviderError('servidor próprio', code, res.statusMessage ?? '');
      finish({
        providerId,
        model,
        status: mapped.providerStatus,
        ok: false,
        message: mapped.message,
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    });

    ws.on('open', () => {
      const latencyMs = Date.now() - startedAt;
      try {
        ws.close(1000, 'Teste de disponibilidade');
      } catch {
        // ignore
      }
      finish({
        providerId,
        model,
        status: 'ready',
        ok: true,
        message: `Servidor próprio autenticado acessível (${check.url!.host}).`,
        latencyMs,
        testedAt,
        protocol,
      });
    });

    ws.on('error', (err) => {
      finish({
        providerId,
        model,
        status: 'unavailable',
        ok: false,
        message: `Servidor próprio indisponível: ${err.message.slice(0, 150)}`,
        latencyMs: Date.now() - startedAt,
        testedAt,
        protocol,
      });
    });
  });
}

export async function testFasterWhisperLocalRecorded(): Promise<RecordedProviderTestResultDTO> {
  const testedAt = new Date().toISOString();
  const rawUrl = readValidSecret('FASTER_WHISPER_URL');
  const token = readValidSecret('FASTER_WHISPER_TOKEN');
  const protocol = 'Servidor próprio autenticado HTTP OpenAI-compatible (/v1/audio/transcriptions)';

  if (!rawUrl || !token) {
    return {
      providerId: 'faster_whisper_local',
      model: 'faster-whisper-local',
      status: 'not_configured',
      ok: false,
      message:
        'FASTER_WHISPER_URL e FASTER_WHISPER_TOKEN não configurados no servidor. Nenhuma execução local é simulada no AI Studio.',
      latencyMs: null,
      testedAt,
      protocol,
    };
  }

  const check = await validateSelfHostedUrlResolved(rawUrl, ['https:', 'http:']);
  if (!check.ok || !check.url) {
    return {
      providerId: 'faster_whisper_local',
      model: 'faster-whisper-local',
      status: 'unavailable',
      ok: false,
      message: `FASTER_WHISPER_URL rejeitada: ${check.reason}`,
      latencyMs: null,
      testedAt,
      protocol,
    };
  }

  const startedAt = Date.now();
  try {
    const healthUrl = new URL('/health', check.url.origin);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(healthUrl.toString(), {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;

    if (!res.ok) {
      const mapped = mapHttpStatusToProviderError('Faster-Whisper self-hosted', res.status, '');
      return {
        providerId: 'faster_whisper_local',
        model: 'faster-whisper-local',
        status: mapped.providerStatus,
        ok: false,
        message: mapped.message,
        latencyMs,
        testedAt,
        protocol,
      };
    }

    return {
      providerId: 'faster_whisper_local',
      model: 'faster-whisper-local',
      status: 'ready',
      ok: true,
      message: `Servidor Faster-Whisper autenticado respondeu em ${healthUrl.host}.`,
      latencyMs,
      testedAt,
      protocol,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'erro de rede';
    return {
      providerId: 'faster_whisper_local',
      model: 'faster-whisper-local',
      status: 'unavailable',
      ok: false,
      message: `Servidor Faster-Whisper indisponível: ${msg.slice(0, 150)}`,
      latencyMs: Date.now() - startedAt,
      testedAt,
      protocol,
    };
  }
}

interface GroqVerboseSegment {
  text?: string;
  start?: number;
  end?: number;
  no_speech_prob?: number;
}

interface GroqVerboseResponse {
  text?: string;
  segments?: GroqVerboseSegment[];
}

export async function transcribeAudioBufferWithGroq(params: {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  model: 'whisper-large-v3' | 'whisper-large-v3-turbo';
  autoDetectLanguage: boolean;
  prompt?: string;
  endpointUrl?: string;
  bearerToken?: string;
  providerLabel?: string;
}): Promise<{
  text: string;
  segments: Array<{ text: string; startMs?: number; endMs?: number }>;
}> {
  const token = params.bearerToken ?? readValidSecret('GROQ_API_KEY');
  const label = params.providerLabel ?? 'Groq';
  if (!token) {
    const err = new Error('GROQ_API_KEY não configurada no servidor.') as Error & {
      httpStatus?: number;
      providerStatus?: ProviderRealStatus;
    };
    err.httpStatus = 503;
    err.providerStatus = 'not_configured';
    throw err;
  }

  if (params.buffer.length === 0) {
    return { text: '', segments: [] };
  }
  if (!params.endpointUrl && params.buffer.length > GROQ_FREE_MAX_FILE_BYTES) {
    const err = new Error(
      `Arquivo excede o limite de 25 MB da camada gratuita Groq (${(params.buffer.length / (1024 * 1024)).toFixed(1)} MB).`
    ) as Error & { httpStatus?: number; providerStatus?: ProviderRealStatus };
    err.httpStatus = 413;
    err.providerStatus = 'unavailable';
    throw err;
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mimeType });
  form.append('file', blob, params.filename);
  form.append('model', params.model);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (!params.autoDetectLanguage) {
    form.append('language', 'pt');
  }
  if (params.prompt && params.prompt.trim().length > 0) {
    form.append('prompt', params.prompt.trim().slice(0, 220));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  let res: globalThis.Response;
  try {
    res = await fetch(params.endpointUrl ?? GROQ_TRANSCRIPTIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const mapped = mapHttpStatusToProviderError(label, res.status, bodyText);
    const err = new Error(mapped.message) as Error & {
      httpStatus?: number;
      providerStatus?: ProviderRealStatus;
    };
    err.httpStatus = mapped.status;
    err.providerStatus = mapped.providerStatus;
    throw err;
  }

  const json = (await res.json()) as GroqVerboseResponse;
  const rawSegments = Array.isArray(json.segments) ? json.segments : [];
  const filteredSegments: Array<{ text: string; startMs?: number; endMs?: number }> = [];

  for (const seg of rawSegments) {
    // Descarta trechos com altíssima probabilidade de ausência de fala (evita alucinações do Whisper)
    if (typeof seg.no_speech_prob === 'number' && seg.no_speech_prob > 0.85) continue;
    const text = typeof seg.text === 'string' ? seg.text.trim() : '';
    if (!text) continue;
    const startMs = typeof seg.start === 'number' && seg.start >= 0 ? Math.round(seg.start * 1000) : undefined;
    const endMs = typeof seg.end === 'number' && seg.end >= 0 ? Math.round(seg.end * 1000) : undefined;
    filteredSegments.push({
      text,
      ...(typeof startMs === 'number' ? { startMs } : {}),
      ...(typeof endMs === 'number' ? { endMs } : {}),
    });
  }

  const joinedText =
    filteredSegments.length > 0
      ? filteredSegments.map((s) => s.text).join(' ').trim()
      : typeof json.text === 'string'
        ? json.text.trim()
        : '';

  return { text: joinedText, segments: filteredSegments };
}

export async function transcribeRecordedFileChunkWithGroqOrLocal(params: {
  providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo' | 'faster_whisper_local';
  filePath: string;
  mimeType: string;
  autoDetectLanguage: boolean;
}): Promise<{
  model: string;
  text: string;
  segments: Array<{ text: string; startMs?: number; endMs?: number }>;
}> {
  const buf = await fsp.readFile(params.filePath);
  const ext = params.mimeType.includes('wav') ? 'wav' : 'mp3';

  if (params.providerId === 'faster_whisper_local') {
    const rawUrl = readValidSecret('FASTER_WHISPER_URL');
    const token = readValidSecret('FASTER_WHISPER_TOKEN');
    if (!rawUrl || !token) {
      const err = new Error(
        'FASTER_WHISPER_URL e FASTER_WHISPER_TOKEN não configurados no servidor.'
      ) as Error & { httpStatus?: number; providerStatus?: ProviderRealStatus };
      err.httpStatus = 503;
      err.providerStatus = 'not_configured';
      throw err;
    }
    const check = await validateSelfHostedUrlResolved(rawUrl, ['https:', 'http:']);
    if (!check.ok || !check.url) {
      const err = new Error(`FASTER_WHISPER_URL rejeitada: ${check.reason}`) as Error & {
        httpStatus?: number;
        providerStatus?: ProviderRealStatus;
      };
      err.httpStatus = 502;
      err.providerStatus = 'unavailable';
      throw err;
    }
    const endpoint = new URL('/v1/audio/transcriptions', check.url.origin).toString();
    const out = await transcribeAudioBufferWithGroq({
      buffer: buf,
      filename: `chunk.${ext}`,
      mimeType: params.mimeType,
      model: 'whisper-large-v3',
      autoDetectLanguage: params.autoDetectLanguage,
      endpointUrl: endpoint,
      bearerToken: token,
      providerLabel: 'Faster-Whisper self-hosted',
    });
    return { model: 'faster-whisper-local', ...out };
  }

  const model =
    params.providerId === 'groq_whisper_v3_turbo' ? 'whisper-large-v3-turbo' : 'whisper-large-v3';
  const out = await transcribeAudioBufferWithGroq({
    buffer: buf,
    filename: `chunk.${ext}`,
    mimeType: params.mimeType,
    model,
    autoDetectLanguage: params.autoDetectLanguage,
  });
  return { model, ...out };
}

/**
 * Interface interna para sessões ativas no WebSocket `/ws/transcription`.
 * Cada sessão permanece vinculada ao único provedor autorizado pelo usuário.
 */
export interface ActiveServerTranscriptionSession {
  readonly providerId: TranscriptionProviderId;
  sendAudio(pcm16Base64: string, sampleRateHz: number): void;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
  destroy(): void;
}

type SendClientJson = (payload: Record<string, unknown>) => void;
type ExtractGeminiErrorFn = (err: unknown) => {
  status: number;
  providerStatus: ProviderRealStatus;
  message: string;
};

/** Sessão Gemini Live API (`gemini-3.5-transcribe-live`). */
export async function startGeminiLiveServerSession(params: {
  liveAi: GoogleGenAI | null;
  autoDetectLanguage: boolean;
  sendJson: SendClientJson;
  extractErrorDetails: ExtractGeminiErrorFn;
}): Promise<ActiveServerTranscriptionSession | null> {
  const { liveAi, autoDetectLanguage, sendJson, extractErrorDetails } = params;
  if (!liveAi) {
    sendJson({
      type: 'error',
      code: 'not_configured',
      message: 'GEMINI_API_KEY não configurada no servidor.',
    });
    return null;
  }

  let isPaused = false;
  let closing = false;
  let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;

  try {
    liveSession = await liveAi.live.connect({
      model: GEMINI_LIVE_TRANSCRIBE_MODEL,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes: autoDetectLanguage ? [] : ['pt-BR'],
        },
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent as
            | (LiveServerMessage['serverContent'] & {
                interimInputTranscription?: { text?: string };
              })
            | undefined;

          const interimText = content?.interimInputTranscription?.text;
          if (typeof interimText === 'string' && interimText.trim().length > 0) {
            sendJson({ type: 'transcript', status: 'partial', text: interimText });
          }

          const finalText = content?.inputTranscription?.text;
          if (typeof finalText === 'string' && finalText.trim().length > 0) {
            sendJson({ type: 'transcript', status: 'final', text: finalText });
          }
        },
        onerror: (err: unknown) => {
          if (closing) return;
          const details = extractErrorDetails(err);
          sendJson({ type: 'error', code: details.providerStatus, message: details.message });
        },
        onclose: (event: { code?: number; reason?: string }) => {
          liveSession = null;
          if (closing) return;
          if (event && typeof event.code === 'number' && event.code !== 1000 && event.code !== 1005) {
            const details = extractErrorDetails({
              message: `Sessão Live encerrada (${event.code}) ${event.reason ?? ''}`,
            });
            sendJson({ type: 'error', code: details.providerStatus, message: details.message });
          } else {
            sendJson({ type: 'closed' });
          }
        },
      },
    });

    sendJson({
      type: 'ready',
      model: GEMINI_LIVE_TRANSCRIBE_MODEL,
      mode: 'streaming_live',
      detail: `Conectado a ${GEMINI_LIVE_TRANSCRIBE_MODEL} — streaming nativo (${autoDetectLanguage ? 'detecção automática' : 'pt-BR'}).`,
    });
  } catch (err) {
    const details = extractErrorDetails(err);
    sendJson({ type: 'error', code: details.providerStatus, message: details.message });
    return null;
  }

  const closeRaw = () => {
    if (liveSession) {
      try {
        liveSession.close();
      } catch {
        // ignore
      }
      liveSession = null;
    }
  };

  return {
    providerId: 'gemini_live',
    sendAudio(pcm16Base64) {
      if (isPaused || closing || !liveSession) return;
      try {
        liveSession.sendRealtimeInput({
          audio: { data: pcm16Base64, mimeType: 'audio/pcm;rate=16000' },
        });
      } catch (err) {
        const details = extractErrorDetails(err);
        sendJson({ type: 'error', code: details.providerStatus, message: details.message });
      }
    },
    pause() {
      isPaused = true;
      if (liveSession) {
        try {
          liveSession.sendRealtimeInput({ audioStreamEnd: true });
        } catch {
          // ignore
        }
      }
    },
    resume() {
      isPaused = false;
    },
    async stop() {
      if (closing) return;
      closing = true;
      isPaused = true;
      sendJson({ type: 'finalizing' });
      if (liveSession) {
        try {
          liveSession.sendRealtimeInput({ audioStreamEnd: true });
        } catch {
          // ignore
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      closeRaw();
      sendJson({ type: 'closed' });
    },
    destroy() {
      closing = true;
      closeRaw();
    },
  };
}

/**
 * Sessão AssemblyAI STT 3.7 Realtime via WebSocket oficial v3 (`wss://streaming.assemblyai.com/v3/ws`).
 * - Autenticação: header `Authorization: <ASSEMBLYAI_API_KEY>` (sem prefixo Bearer).
 * - Envia frames binários PCM16 16kHz mono (agrupados em ~100ms = 3200 bytes).
 * - Eventos recebidos: `Begin`, `SpeechStarted`, `Turn` (`end_of_turn` -> partial/final), `Termination`.
 * - Controles enviados: `ForceEndpoint` (na pausa) e `Terminate` (no encerramento).
 */
export async function startAssemblyAiServerSession(params: {
  autoDetectLanguage: boolean;
  sendJson: SendClientJson;
}): Promise<ActiveServerTranscriptionSession | null> {
  const { autoDetectLanguage, sendJson } = params;
  const apiKey = readValidSecret('ASSEMBLYAI_API_KEY');
  if (!apiKey) {
    sendJson({
      type: 'error',
      code: 'not_configured',
      message: 'ASSEMBLYAI_API_KEY não configurada no servidor. Nenhuma troca automática foi feita.',
    });
    return null;
  }

  const wsUrl = buildAssemblyAiRealtimeUrl({ sampleRateHz: 16000, autoDetectLanguage });
  const FRAME_TARGET_BYTES = 3200; // 100ms @ 16kHz, 16-bit mono PCM

  let isPaused = false;
  let closing = false;
  let readySent = false;
  let pcmQueue = Buffer.alloc(0);
  let terminationResolver: (() => void) | null = null;

  const upstream = new WebSocket(wsUrl, {
    headers: {
      Authorization: apiKey,
    },
    handshakeTimeout: 10000,
  });

  const flushPendingFrames = (forceRemainder: boolean) => {
    if (upstream.readyState !== WebSocket.OPEN) return;
    while (pcmQueue.length >= FRAME_TARGET_BYTES) {
      const frame = pcmQueue.subarray(0, FRAME_TARGET_BYTES);
      pcmQueue = pcmQueue.subarray(FRAME_TARGET_BYTES);
      upstream.send(frame, { binary: true });
    }
    if (forceRemainder && pcmQueue.length > 0) {
      const rem = pcmQueue;
      pcmQueue = Buffer.alloc(0);
      upstream.send(rem, { binary: true });
    }
  };

  upstream.on('unexpected-response', (_req, res) => {
    const mapped = mapHttpStatusToProviderError(
      'AssemblyAI',
      res.statusCode ?? 502,
      res.statusMessage ?? ''
    );
    sendJson({ type: 'error', code: mapped.providerStatus, message: mapped.message });
  });

  upstream.on('message', (raw) => {
    let msg: {
      type?: string;
      id?: string;
      transcript?: string;
      end_of_turn?: boolean;
      words?: Array<{ start?: number; end?: number }>;
      error?: string;
    };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'Begin' && !readySent) {
      readySent = true;
      sendJson({
        type: 'ready',
        model: ASSEMBLYAI_REALTIME_MODEL,
        mode: 'streaming_live',
        detail: `Conectado à AssemblyAI STT 3.7 Realtime via WebSocket v3 (${autoDetectLanguage ? 'detecção automática' : 'pt'}).`,
      });
      return;
    }

    if (msg.type === 'Turn') {
      const text = typeof msg.transcript === 'string' ? msg.transcript.trim() : '';
      if (!text) return;

      const words = Array.isArray(msg.words) ? msg.words : [];
      const firstStart = words.length > 0 && typeof words[0]?.start === 'number' ? words[0].start : undefined;
      const lastEnd =
        words.length > 0 && typeof words[words.length - 1]?.end === 'number'
          ? words[words.length - 1].end
          : undefined;

      sendJson({
        type: 'transcript',
        status: msg.end_of_turn ? 'final' : 'partial',
        text,
        ...(typeof firstStart === 'number' ? { startMs: firstStart } : {}),
        ...(typeof lastEnd === 'number' ? { endMs: lastEnd } : {}),
      });
      return;
    }

    if (msg.type === 'Termination') {
      if (terminationResolver) {
        const done = terminationResolver;
        terminationResolver = null;
        done();
      }
      return;
    }

    if (msg.error && !closing) {
      sendJson({
        type: 'error',
        code: 'unavailable',
        message: `AssemblyAI retornou erro: ${String(msg.error).slice(0, 180)}`,
      });
    }
  });

  upstream.on('error', (err) => {
    if (closing) return;
    sendJson({
      type: 'error',
      code: 'unavailable',
      message: `Erro WebSocket AssemblyAI: ${err.message.slice(0, 160)}`,
    });
  });

  upstream.on('close', (code, reasonBuf) => {
    if (terminationResolver) {
      const done = terminationResolver;
      terminationResolver = null;
      done();
    }
    if (closing) return;
    const reason = reasonBuf.toString();
    if (code === 4002 || code === 4029) {
      sendJson({
        type: 'error',
        code: 'quota_exceeded',
        message: `Limite/créditos da AssemblyAI esgotados (código ${code}). Nenhuma cobrança automática foi ativada.`,
      });
    } else if (code !== 1000 && code !== 1005) {
      sendJson({
        type: 'error',
        code: 'unavailable',
        message: `Sessão AssemblyAI encerrada (${code})${reason ? `: ${reason.slice(0, 140)}` : ''}.`,
      });
    } else {
      sendJson({ type: 'closed' });
    }
  });

  return {
    providerId: 'assemblyai_realtime',
    sendAudio(pcm16Base64) {
      if (isPaused || closing || upstream.readyState !== WebSocket.OPEN) return;
      const chunk = Buffer.from(pcm16Base64, 'base64');
      if (chunk.length === 0) return;
      pcmQueue = Buffer.concat([pcmQueue, chunk]);
      flushPendingFrames(false);
    },
    pause() {
      isPaused = true;
      flushPendingFrames(true);
      if (upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(JSON.stringify({ type: 'ForceEndpoint' }));
        } catch {
          // ignore
        }
      }
    },
    resume() {
      isPaused = false;
    },
    async stop() {
      if (closing) return;
      closing = true;
      isPaused = true;
      sendJson({ type: 'finalizing' });

      if (upstream.readyState === WebSocket.OPEN) {
        flushPendingFrames(true);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2500);
          terminationResolver = () => {
            clearTimeout(timer);
            resolve();
          };
          try {
            upstream.send(JSON.stringify({ type: 'Terminate' }));
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }

      try {
        if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
          upstream.close(1000, 'Sessão encerrada pelo usuário');
        }
      } catch {
        // ignore
      }
      sendJson({ type: 'closed' });
    },
    destroy() {
      closing = true;
      try {
        upstream.terminate();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Sessão Groq Whisper Large v3 / Turbo em **MODO POR SEGMENTOS** (5–10s, NÃO é streaming nativo).
 * - Gera arquivos WAV independentes e válidos (RIFF PCM16 mono 16kHz).
 * - Mantém sobreposição de 1,5s entre segmentos consecutivos e deduplica fronteiras (`trimBoundaryOverlap`).
 * - Envia contexto textual recente no parâmetro `prompt` do Whisper.
 * - Aplica filtro de silêncio por RMS e controle de ritmo (~20 RPM na camada gratuita).
 */
export async function startGroqSegmentedServerSession(params: {
  providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo';
  autoDetectLanguage: boolean;
  segmentDurationSec?: number;
  sendJson: SendClientJson;
}): Promise<ActiveServerTranscriptionSession | null> {
  const { providerId, autoDetectLanguage, sendJson } = params;
  const apiKey = readValidSecret('GROQ_API_KEY');
  const model =
    providerId === 'groq_whisper_v3_turbo' ? 'whisper-large-v3-turbo' : 'whisper-large-v3';

  if (!apiKey) {
    sendJson({
      type: 'error',
      code: 'not_configured',
      message: 'GROQ_API_KEY não configurada no servidor. Nenhuma troca automática foi feita.',
    });
    return null;
  }

  const sampleRateHz = 16000;
  const bytesPerSecond = sampleRateHz * 2; // 16-bit mono
  const segmentSec = clampGroqSegmentSec(params.segmentDurationSec);
  const stepBytes = Math.round(segmentSec * bytesPerSecond);
  const overlapBytes = Math.round(GROQ_OVERLAP_SEC * bytesPerSecond);
  const minFlushBytes = Math.round(0.6 * bytesPerSecond);

  let isPaused = false;
  let closing = false;
  let destroyed = false;
  let accumulatedNew = Buffer.alloc(0);
  let overlapTail = Buffer.alloc(0);
  let totalProcessedNewBytes = 0;
  let lastCommittedText = '';
  let lastRequestAt = 0;
  let seq = 0;

  // Fila sequencial para preservar ordem, contexto (`prompt`) e limites de taxa (~20 RPM)
  let queueChain: Promise<void> = Promise.resolve();

  const enqueueSegment = (
    newAudio: Buffer,
    prefixOverlap: Buffer,
    offsetNewStartMs: number
  ) => {
    if (destroyed || newAudio.length === 0) return;
    const hasOverlap = prefixOverlap.length > 0;
    const combinedPcm = hasOverlap ? Buffer.concat([prefixOverlap, newAudio]) : newAudio;
    const rms = computePcm16Rms(newAudio);
    if (rms < SILENCE_RMS_THRESHOLD) {
      return;
    }

    const wavBuffer = encodePcm16ToWavBuffer(combinedPcm, sampleRateHz, 1);
    const segmentIndex = ++seq;
    const windowStartMs = Math.max(0, offsetNewStartMs - Math.round((prefixOverlap.length / bytesPerSecond) * 1000));
    const windowEndMs = offsetNewStartMs + Math.round((newAudio.length / bytesPerSecond) * 1000);

    queueChain = queueChain.then(async () => {
      if (destroyed) return;

      // Controle de taxa conservador para camada gratuita (~20 RPM)
      const waitMs = Math.max(0, GROQ_MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt));
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      if (destroyed) return;

      lastRequestAt = Date.now();
      sendJson({
        type: 'status',
        providerStatus: 'ready',
        detail: `Modo por segmentos (${segmentSec}s): transcrevendo bloco #${segmentIndex} (${model})...`,
      });

      try {
        const prompt = buildWhisperContextPrompt(lastCommittedText, 200);
        const result = await transcribeAudioBufferWithGroq({
          buffer: wavBuffer,
          filename: `segment-${segmentIndex}.wav`,
          mimeType: 'audio/wav',
          model,
          autoDetectLanguage,
          prompt,
        });

        if (destroyed) return;
        const rawText = result.text.trim();
        if (!rawText) return;

        // Deduplicação na fronteira de sobreposição (prefixo igual ao sufixo do segmento anterior)
        const trimmed = trimBoundaryOverlap(lastCommittedText, rawText, hasOverlap);
        const cleanText = trimmed.text.trim();
        if (!cleanText) return;

        // Evita repetir integralmente o segmento imediatamente anterior
        const normPrev = lastCommittedText.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const normCur = cleanText.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        if (normCur.length > 0 && normPrev.endsWith(normCur)) return;

        lastCommittedText = `${lastCommittedText} ${cleanText}`.trim().slice(-1200);

        sendJson({
          type: 'transcript',
          status: 'final',
          text: cleanText,
          startMs: windowStartMs,
          endMs: windowEndMs,
        });
      } catch (err) {
        if (destroyed) return;
        const typed = err as Error & { providerStatus?: ProviderRealStatus };
        sendJson({
          type: 'error',
          code: typed.providerStatus ?? 'unavailable',
          message: typed.message || `Falha ao transcrever segmento #${segmentIndex} via Groq.`,
        });
      }
    });
  };

  const flushAccumulator = (forceRemainder: boolean) => {
    while (accumulatedNew.length >= stepBytes) {
      const slice = accumulatedNew.subarray(0, stepBytes);
      accumulatedNew = accumulatedNew.subarray(stepBytes);
      const offsetMs = Math.round((totalProcessedNewBytes / bytesPerSecond) * 1000);
      totalProcessedNewBytes += slice.length;
      const prefix = overlapTail;
      overlapTail =
        slice.length >= overlapBytes
          ? Buffer.from(slice.subarray(slice.length - overlapBytes))
          : Buffer.from(slice);
      enqueueSegment(slice, prefix, offsetMs);
    }

    if (forceRemainder && accumulatedNew.length >= minFlushBytes) {
      const slice = accumulatedNew;
      accumulatedNew = Buffer.alloc(0);
      const offsetMs = Math.round((totalProcessedNewBytes / bytesPerSecond) * 1000);
      totalProcessedNewBytes += slice.length;
      const prefix = overlapTail;
      overlapTail = Buffer.alloc(0);
      enqueueSegment(slice, prefix, offsetMs);
    } else if (forceRemainder) {
      accumulatedNew = Buffer.alloc(0);
    }
  };

  sendJson({
    type: 'ready',
    model,
    mode: 'batch_chunked',
    detail: `Pronto em modo por segmentos WAV de ${segmentSec}s (sobreposição ${GROQ_OVERLAP_SEC}s — não é streaming nativo; ${model}).`,
  });

  return {
    providerId,
    sendAudio(pcm16Base64) {
      if (isPaused || closing || destroyed) return;
      const chunk = Buffer.from(pcm16Base64, 'base64');
      if (chunk.length === 0) return;
      accumulatedNew = Buffer.concat([accumulatedNew, chunk]);
      flushAccumulator(false);
    },
    pause() {
      isPaused = true;
      flushAccumulator(true);
    },
    resume() {
      isPaused = false;
      overlapTail = Buffer.alloc(0);
    },
    async stop() {
      if (closing) return;
      closing = true;
      isPaused = true;
      sendJson({ type: 'finalizing' });
      flushAccumulator(true);
      await Promise.race([
        queueChain,
        new Promise<void>((resolve) => setTimeout(resolve, 12000)),
      ]);
      sendJson({ type: 'closed' });
    },
    destroy() {
      closing = true;
      destroyed = true;
      accumulatedNew = Buffer.alloc(0);
      overlapTail = Buffer.alloc(0);
    },
  };
}

/**
 * Proxy autenticado para servidores próprios (NVIDIA Nemotron 3.5 ASR / Faster-Whisper RealtimeSTT).
 * Conecta exclusivamente a URL e token configurados em `process.env`. Nunca simula execução local.
 */
export async function startSelfHostedAsrServerSession(params: {
  providerId: 'nvidia_nemotron_asr' | 'faster_whisper_selfhosted';
  autoDetectLanguage: boolean;
  sendJson: SendClientJson;
}): Promise<ActiveServerTranscriptionSession | null> {
  const { providerId, autoDetectLanguage, sendJson } = params;
  const isNemotron = providerId === 'nvidia_nemotron_asr';
  const model = isNemotron ? 'nemotron-3.5-asr-streaming-0.6b' : 'faster-whisper-realtimestt';
  const urlEnv = isNemotron ? 'NEMOTRON_ASR_URL' : 'FASTER_WHISPER_URL';
  const tokenEnv = isNemotron ? 'NEMOTRON_ASR_TOKEN' : 'FASTER_WHISPER_TOKEN';

  const rawUrl = readValidSecret(urlEnv);
  const token = readValidSecret(tokenEnv);
  if (!rawUrl || !token) {
    sendJson({
      type: 'error',
      code: 'not_configured',
      message: `${urlEnv} e ${tokenEnv} não configurados no servidor. Este modelo não é simulado no AI Studio.`,
    });
    return null;
  }

  const check = await validateSelfHostedUrlResolved(rawUrl);
  if (!check.ok || !check.url) {
    sendJson({
      type: 'error',
      code: 'unavailable',
      message: `${urlEnv} rejeitada: ${check.reason}`,
    });
    return null;
  }

  let isPaused = false;
  let closing = false;
  const wsUrl = toWebSocketUrl(check.url);

  const upstream = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
    handshakeTimeout: 8000,
  });

  upstream.on('unexpected-response', (_req, res) => {
    const mapped = mapHttpStatusToProviderError(
      `servidor próprio (${model})`,
      res.statusCode ?? 502,
      res.statusMessage ?? ''
    );
    sendJson({ type: 'error', code: mapped.providerStatus, message: mapped.message });
  });

  upstream.on('open', () => {
    try {
      upstream.send(
        JSON.stringify({
          type: 'start',
          model,
          sampleRateHz: 16000,
          encoding: 'pcm_s16le',
          channels: 1,
          language: isNemotron || !autoDetectLanguage ? 'pt-BR' : 'auto',
        })
      );
    } catch {
      // ignore
    }
    sendJson({
      type: 'ready',
      model,
      mode: 'self_hosted_streaming',
      detail: `Conectado ao servidor próprio autenticado (${check.url!.host} · ${model}).`,
    });
  });

  upstream.on('message', (raw) => {
    let msg: {
      type?: string;
      status?: string;
      is_final?: boolean;
      text?: string;
      transcript?: string;
      startMs?: number;
      endMs?: number;
      speakerId?: string;
      message?: string;
      error?: string;
    };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'error' || msg.error) {
      sendJson({
        type: 'error',
        code: 'unavailable',
        message: `Servidor próprio retornou erro: ${String(msg.message ?? msg.error).slice(0, 180)}`,
      });
      return;
    }

    const text = (typeof msg.text === 'string' ? msg.text : msg.transcript ?? '').trim();
    if (!text) return;

    const isFinal =
      msg.status === 'final' ||
      msg.type === 'final' ||
      msg.is_final === true ||
      (msg.status !== 'partial' && msg.type !== 'partial' && msg.type !== 'realtime');

    sendJson({
      type: 'transcript',
      status: isFinal ? 'final' : 'partial',
      text,
      ...(typeof msg.startMs === 'number' ? { startMs: msg.startMs } : {}),
      ...(typeof msg.endMs === 'number' ? { endMs: msg.endMs } : {}),
      ...(typeof msg.speakerId === 'string' && msg.speakerId.trim()
        ? { speakerId: msg.speakerId.trim() }
        : {}),
    });
  });

  upstream.on('error', (err) => {
    if (closing) return;
    sendJson({
      type: 'error',
      code: 'unavailable',
      message: `Servidor próprio (${model}) indisponível: ${err.message.slice(0, 150)}`,
    });
  });

  upstream.on('close', (code, reasonBuf) => {
    if (closing) return;
    const reason = reasonBuf.toString();
    if (code !== 1000 && code !== 1005) {
      sendJson({
        type: 'error',
        code: 'unavailable',
        message: `Conexão com servidor próprio encerrada (${code})${reason ? `: ${reason.slice(0, 140)}` : ''}.`,
      });
    } else {
      sendJson({ type: 'closed' });
    }
  });

  return {
    providerId,
    sendAudio(pcm16Base64) {
      if (isPaused || closing || upstream.readyState !== WebSocket.OPEN) return;
      const buf = Buffer.from(pcm16Base64, 'base64');
      if (buf.length > 0) {
        upstream.send(buf, { binary: true });
      }
    },
    pause() {
      isPaused = true;
      if (upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(JSON.stringify({ type: 'pause' }));
        } catch {
          // ignore
        }
      }
    },
    resume() {
      isPaused = false;
      if (upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(JSON.stringify({ type: 'resume' }));
        } catch {
          // ignore
        }
      }
    },
    async stop() {
      if (closing) return;
      closing = true;
      isPaused = true;
      sendJson({ type: 'finalizing' });
      if (upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(JSON.stringify({ type: 'stop' }));
        } catch {
          // ignore
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
        try {
          upstream.close(1000, 'Sessão encerrada pelo usuário');
        } catch {
          // ignore
        }
      }
      sendJson({ type: 'closed' });
    },
    destroy() {
      closing = true;
      try {
        upstream.terminate();
      } catch {
        // ignore
      }
    },
  };
}
