import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  PreparedChunkDTO,
  PreparedFileJobDTO,
  RecordedAcceptedFormatDTO,
  RecordedRuntimeLimitsDTO,
} from '../src/models/transcription.ts';

const execFileAsync = promisify(execFile);

export const MAX_FILE_SIZE_MB = 100;
export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
export const MAX_FILES_PER_BATCH = 12;
export const INLINE_LIMIT_BYTES = 12 * 1024 * 1024; // 12 MB
export const CHUNK_DURATION_SEC = 480; // 8 minutos por bloco independente
export const CHUNK_OVERLAP_SEC = 5; // 5 segundos de sobreposição entre blocos
export const MAX_CLIENT_CONCURRENCY = 2;
const JOB_TTL_MS = 20 * 60 * 1000; // 20 minutos

const ROOT_TMP_DIR = path.join(os.tmpdir(), 'meeting-ai-recorded-jobs');
const STAGING_TMP_DIR = path.join(ROOT_TMP_DIR, 'staging');

export interface ServerChunkRecord {
  meta: PreparedChunkDTO;
  filePath: string;
  transcribed: boolean;
}

export interface ServerJobRecord {
  jobId: string;
  sourceFileId: string;
  jobDir: string;
  createdAt: number;
  lastAccessAt: number;
  chunks: Map<string, ServerChunkRecord>;
}

const activeJobs = new Map<string, ServerJobRecord>();

let runtimeProbeCache: {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string | null;
} | null = null;

function ensureDirSyncRestricted(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

export function getUploadStagingDir(): string {
  ensureDirSyncRestricted(ROOT_TMP_DIR);
  ensureDirSyncRestricted(STAGING_TMP_DIR);
  return STAGING_TMP_DIR;
}

function assertInsideRoot(targetPath: string): string {
  const rootResolved = path.resolve(ROOT_TMP_DIR);
  const resolved = path.resolve(targetPath);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    throw new Error('Caminho temporário fora do diretório restrito.');
  }
  return resolved;
}

export async function safeUnlink(filePath: string | null | undefined): Promise<void> {
  if (!filePath) return;
  try {
    const safe = assertInsideRoot(filePath);
    await fsp.unlink(safe);
  } catch {
    // já removido ou inexistente
  }
}

export async function safeRmDir(dirPath: string | null | undefined): Promise<void> {
  if (!dirPath) return;
  try {
    const safe = assertInsideRoot(dirPath);
    if (safe === path.resolve(ROOT_TMP_DIR)) return;
    await fsp.rm(safe, { recursive: true, force: true });
  } catch {
    // já removido ou inexistente
  }
}

export async function detectFfmpegCapabilities(): Promise<{
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string | null;
}> {
  if (runtimeProbeCache) return runtimeProbeCache;

  let ffmpegAvailable = false;
  let ffprobeAvailable = false;
  let ffmpegVersion: string | null = null;

  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], {
      shell: false,
      timeout: 5000,
      maxBuffer: 256 * 1024,
    });
    ffmpegAvailable = true;
    const firstLine = stdout.split('\n')[0]?.trim() ?? '';
    const match = firstLine.match(/ffmpeg version ([^\s]+)/i);
    ffmpegVersion = match ? match[1] : firstLine.slice(0, 48) || null;
  } catch {
    ffmpegAvailable = false;
  }

  try {
    await execFileAsync('ffprobe', ['-version'], {
      shell: false,
      timeout: 5000,
      maxBuffer: 256 * 1024,
    });
    ffprobeAvailable = true;
  } catch {
    ffprobeAvailable = false;
  }

  runtimeProbeCache = { ffmpegAvailable, ffprobeAvailable, ffmpegVersion };
  return runtimeProbeCache;
}

export function buildAcceptedFormats(ffmpegAvailable: boolean): RecordedAcceptedFormatDTO[] {
  return [
    {
      extension: '.mp3',
      label: 'MP3',
      mimeTypes: ['audio/mpeg', 'audio/mp3'],
      kind: 'audio',
      requiresFfmpeg: false,
      supportedNow: true,
    },
    {
      extension: '.wav',
      label: 'WAV',
      mimeTypes: ['audio/wav', 'audio/x-wav', 'audio/wave'],
      kind: 'audio',
      requiresFfmpeg: false,
      supportedNow: true,
    },
    {
      extension: '.m4a',
      label: 'M4A / AAC',
      mimeTypes: ['audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/m4a'],
      kind: 'audio',
      requiresFfmpeg: false,
      supportedNow: true,
    },
    {
      extension: '.ogg',
      label: 'OGG / OPUS (incl. WhatsApp)',
      mimeTypes: ['audio/ogg', 'audio/opus', 'application/ogg'],
      kind: 'audio',
      requiresFfmpeg: false,
      supportedNow: true,
    },
    {
      extension: '.opus',
      label: 'OPUS (incl. WhatsApp)',
      mimeTypes: ['audio/opus', 'audio/ogg'],
      kind: 'audio',
      requiresFfmpeg: true,
      supportedNow: ffmpegAvailable,
    },
    {
      extension: '.mp4',
      label: 'MP4 (somente áudio extraído)',
      mimeTypes: ['video/mp4'],
      kind: 'video',
      requiresFfmpeg: true,
      supportedNow: ffmpegAvailable,
    },
    {
      extension: '.webm',
      label: 'WEBM (somente áudio extraído)',
      mimeTypes: ['video/webm', 'audio/webm'],
      kind: 'video',
      requiresFfmpeg: true,
      supportedNow: ffmpegAvailable,
    },
  ];
}

export async function getRecordedRuntimeLimits(): Promise<RecordedRuntimeLimitsDTO> {
  const probe = await detectFfmpegCapabilities();
  return {
    ffmpegAvailable: probe.ffmpegAvailable,
    ffprobeAvailable: probe.ffprobeAvailable,
    ffmpegVersion: probe.ffmpegVersion,
    maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
    maxFileSizeMb: MAX_FILE_SIZE_MB,
    maxFilesPerBatch: MAX_FILES_PER_BATCH,
    inlineLimitBytes: INLINE_LIMIT_BYTES,
    chunkDurationSec: CHUNK_DURATION_SEC,
    chunkOverlapSec: CHUNK_OVERLAP_SEC,
    maxConcurrency: MAX_CLIENT_CONCURRENCY,
    acceptedFormats: buildAcceptedFormats(probe.ffmpegAvailable && probe.ffprobeAvailable),
  };
}

type DetectedMagicKind = 'mp3' | 'wav' | 'mp4_m4a' | 'ogg_opus' | 'webm' | 'aac_adts' | 'unknown';

async function detectMagicBytes(filePath: string): Promise<DetectedMagicKind> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buf, 0, 16, 0);
    if (bytesRead < 4) return 'unknown';

    // WAV: RIFF....WAVE
    if (
      bytesRead >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WAVE'
    ) {
      return 'wav';
    }
    // OGG / OPUS: OggS
    if (buf.toString('ascii', 0, 4) === 'OggS') {
      return 'ogg_opus';
    }
    // MP4 / M4A: ....ftyp
    if (bytesRead >= 8 && buf.toString('ascii', 4, 8) === 'ftyp') {
      return 'mp4_m4a';
    }
    // WEBM / Matroska: 1A 45 DF A3
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return 'webm';
    }
    // MP3 ID3 tag
    if (buf.toString('ascii', 0, 3) === 'ID3') {
      return 'mp3';
    }
    // Raw MP3 frame sync (0xFF 0xE0..0xFF)
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
      // ADTS AAC has layer bits == 00 (0xFF 0xF1 or 0xFF 0xF9)
      if ((buf[1] & 0x06) === 0x00) {
        return 'aac_adts';
      }
      return 'mp3';
    }
    return 'unknown';
  } finally {
    await handle.close();
  }
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  sample_rate?: string;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    size?: string;
  };
}

const ALLOWED_CONTAINER_TOKENS = new Set([
  'mp3',
  'wav',
  'ogg',
  'opus',
  'mov',
  'mp4',
  'm4a',
  '3gp',
  '3g2',
  'mj2',
  'matroska',
  'webm',
  'aac',
]);

async function probeMediaWithFfprobe(filePath: string): Promise<{
  durationSec: number | null;
  audioCodec: string | null;
  audioChannels: number | null;
  sampleRateHz: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
  containerFormat: string | null;
}> {
  const safePath = assertInsideRoot(filePath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      safePath,
    ],
    {
      shell: false,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    }
  );

  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const videoStream = streams.find((s) => s.codec_type === 'video');

  const formatDuration = parsed.format?.duration ? Number(parsed.format.duration) : NaN;
  const streamDuration = audioStream?.duration ? Number(audioStream.duration) : NaN;
  const rawDur =
    Number.isFinite(formatDuration) && formatDuration > 0
      ? formatDuration
      : Number.isFinite(streamDuration) && streamDuration > 0
        ? streamDuration
        : null;

  const sampleRateNum = audioStream?.sample_rate ? Number(audioStream.sample_rate) : NaN;

  return {
    durationSec: rawDur,
    audioCodec: audioStream?.codec_name ?? null,
    audioChannels: typeof audioStream?.channels === 'number' ? audioStream.channels : null,
    sampleRateHz: Number.isFinite(sampleRateNum) ? sampleRateNum : null,
    hasAudio: Boolean(audioStream),
    hasVideo: Boolean(videoStream),
    containerFormat: parsed.format?.format_name ?? null,
  };
}

function isAllowedContainer(formatName: string | null): boolean {
  if (!formatName) return false;
  const tokens = formatName
    .toLowerCase()
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  return tokens.some((token) => ALLOWED_CONTAINER_TOKENS.has(token));
}

export class MediaValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function magicToDirectMime(kind: DetectedMagicKind): string | null {
  switch (kind) {
    case 'mp3':
      return 'audio/mp3';
    case 'wav':
      return 'audio/wav';
    case 'ogg_opus':
      return 'audio/ogg';
    case 'mp4_m4a':
      return 'audio/mp4';
    case 'aac_adts':
      return 'audio/aac';
    default:
      return null;
  }
}

export async function prepareUploadedMediaFile(params: {
  stagedFilePath: string;
  sourceFileId: string;
  reportedMimeType: string;
  sizeBytes: number;
}): Promise<PreparedFileJobDTO> {
  const { stagedFilePath, sourceFileId, reportedMimeType, sizeBytes } = params;
  const safeStaged = assertInsideRoot(stagedFilePath);

  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    await safeUnlink(safeStaged);
    throw new MediaValidationError('Arquivo vazio (0 bytes). Selecione uma gravação válida.');
  }
  if (sizeBytes > MAX_FILE_SIZE_BYTES) {
    await safeUnlink(safeStaged);
    throw new MediaValidationError(
      `Arquivo excede o limite configurado de ${MAX_FILE_SIZE_MB} MB.`,
      413
    );
  }

  const magic = await detectMagicBytes(safeStaged);
  const caps = await detectFfmpegCapabilities();

  // Sem FFmpeg/FFprobe: aceita somente formatos de áudio direto com magic bytes válidos e sem vídeo
  if (!caps.ffmpegAvailable || !caps.ffprobeAvailable) {
    const looksLikeVideo =
      reportedMimeType.startsWith('video/') || magic === 'webm';
    if (looksLikeVideo) {
      await safeUnlink(safeStaged);
      throw new MediaValidationError(
        'FFmpeg não está disponível neste runtime para extrair áudio de vídeos MP4/WEBM. Envie um arquivo de áudio MP3, WAV, M4A ou OGG compatível.',
        422
      );
    }
    const directMime = magicToDirectMime(magic);
    if (!directMime) {
      await safeUnlink(safeStaged);
      throw new MediaValidationError(
        'Formato de arquivo não reconhecido ou corrompido. Envie MP3, WAV, M4A ou OGG válido.'
      );
    }
    if (sizeBytes > INLINE_LIMIT_BYTES * 2) {
      await safeUnlink(safeStaged);
      throw new MediaValidationError(
        'FFmpeg indisponível para dividir gravações grandes. Envie arquivos de áudio menores ou em formato comprimido (MP3/OGG).',
        422
      );
    }

    const jobId = crypto.randomUUID();
    const jobDir = assertInsideRoot(path.join(ROOT_TMP_DIR, jobId));
    await fsp.mkdir(jobDir, { recursive: true, mode: 0o700 });
    const chunkId = `${sourceFileId}__chunk_0`;
    const chunkPath = assertInsideRoot(path.join(jobDir, `${crypto.randomUUID()}.audio`));
    await fsp.rename(safeStaged, chunkPath);

    const chunkMeta: PreparedChunkDTO = {
      chunkId,
      index: 0,
      totalChunks: 1,
      offsetMs: 0,
      durationMs: 0,
      hasOverlapBefore: false,
      overlapMs: 0,
      sizeBytes,
      mimeType: directMime,
    };

    const chunksMap = new Map<string, ServerChunkRecord>();
    chunksMap.set(chunkId, { meta: chunkMeta, filePath: chunkPath, transcribed: false });

    const now = Date.now();
    activeJobs.set(jobId, {
      jobId,
      sourceFileId,
      jobDir,
      createdAt: now,
      lastAccessAt: now,
      chunks: chunksMap,
    });

    return {
      jobId,
      sourceFileId,
      durationMs: null,
      originalCodec: null,
      containerFormat: magic,
      hadVideoStripped: false,
      audioChannels: null,
      sampleRateHz: null,
      chunks: [chunkMeta],
    };
  }

  // Com FFmpeg + FFprobe disponíveis: validação real de container e faixas de áudio
  let probe: Awaited<ReturnType<typeof probeMediaWithFfprobe>>;
  try {
    probe = await probeMediaWithFfprobe(safeStaged);
  } catch {
    await safeUnlink(safeStaged);
    throw new MediaValidationError(
      'Arquivo corrompido, inválido ou não decodificável pelo servidor.'
    );
  }

  if (!isAllowedContainer(probe.containerFormat) && magic === 'unknown') {
    await safeUnlink(safeStaged);
    throw new MediaValidationError(
      'Formato real do arquivo não suportado. Utilize MP3, WAV, M4A, OGG/OPUS, MP4 ou WEBM.'
    );
  }

  if (!probe.hasAudio) {
    await safeUnlink(safeStaged);
    throw new MediaValidationError(
      'Nenhuma faixa de áudio foi encontrada neste arquivo. Arquivos sem áudio são rejeitados.'
    );
  }

  if (probe.durationSec !== null && probe.durationSec <= 0.05) {
    await safeUnlink(safeStaged);
    throw new MediaValidationError(
      'A faixa de áudio está vazia ou tem duração insuficiente para transcrição.'
    );
  }

  const jobId = crypto.randomUUID();
  const jobDir = assertInsideRoot(path.join(ROOT_TMP_DIR, jobId));
  await fsp.mkdir(jobDir, { recursive: true, mode: 0o700 });

  const normalizedAudioPath = assertInsideRoot(
    path.join(jobDir, `norm-${crypto.randomUUID()}.mp3`)
  );

  try {
    // Extrai SOMENTE áudio (-vn), mono 16kHz MP3 64kbps — nenhuma imagem de vídeo é mantida ou enviada.
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        safeStaged,
        '-vn',
        '-sn',
        '-dn',
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '64k',
        normalizedAudioPath,
      ],
      {
        shell: false,
        timeout: 180_000,
        maxBuffer: 512 * 1024,
      }
    );
  } catch {
    await safeUnlink(safeStaged);
    await safeRmDir(jobDir);
    throw new MediaValidationError(
      'Não foi possível extrair ou converter a faixa de áudio deste arquivo. Verifique se o conteúdo não está corrompido ou tente exportar em MP3/WAV.',
      422
    );
  } finally {
    // Remove o upload original (incluindo vídeo) imediatamente após a extração de áudio.
    await safeUnlink(safeStaged);
  }

  try {
    const normStat = await fsp.stat(normalizedAudioPath);
    if (normStat.size <= 0) {
      throw new MediaValidationError(
        'A extração resultou em áudio vazio. Verifique o arquivo de origem.'
      );
    }

    const normProbe = await probeMediaWithFfprobe(normalizedAudioPath);
    const totalDurationSec = normProbe.durationSec ?? probe.durationSec;

    const chunksMap = new Map<string, ServerChunkRecord>();
    const chunkMetas: PreparedChunkDTO[] = [];

    const needsSplit =
      (totalDurationSec !== null && totalDurationSec > CHUNK_DURATION_SEC) ||
      normStat.size > INLINE_LIMIT_BYTES;

    if (!needsSplit || totalDurationSec === null) {
      const chunkId = `${sourceFileId}__chunk_0`;
      const finalChunkPath = assertInsideRoot(
        path.join(jobDir, `chunk-0-${crypto.randomUUID()}.mp3`)
      );
      await fsp.rename(normalizedAudioPath, finalChunkPath);

      const durMs = totalDurationSec !== null ? Math.round(totalDurationSec * 1000) : 0;
      const meta: PreparedChunkDTO = {
        chunkId,
        index: 0,
        totalChunks: 1,
        offsetMs: 0,
        durationMs: durMs,
        hasOverlapBefore: false,
        overlapMs: 0,
        sizeBytes: normStat.size,
        mimeType: 'audio/mp3',
      };
      chunksMap.set(chunkId, { meta, filePath: finalChunkPath, transcribed: false });
      chunkMetas.push(meta);
    } else {
      const stepSec = Math.max(60, CHUNK_DURATION_SEC - CHUNK_OVERLAP_SEC);
      const ranges: Array<{ startSec: number; durSec: number; hasOverlapBefore: boolean }> = [];

      let cursor = 0;
      while (cursor < totalDurationSec - 0.1) {
        const hasOverlapBefore = cursor > 0;
        const startSec = cursor;
        const remaining = totalDurationSec - startSec;
        const durSec = Math.min(CHUNK_DURATION_SEC, remaining);
        ranges.push({ startSec, durSec, hasOverlapBefore });
        if (startSec + durSec >= totalDurationSec - 0.1) break;
        cursor += stepSec;
      }

      for (let i = 0; i < ranges.length; i++) {
        const range = ranges[i];
        const chunkId = `${sourceFileId}__chunk_${i}`;
        const chunkPath = assertInsideRoot(
          path.join(jobDir, `chunk-${i}-${crypto.randomUUID()}.mp3`)
        );

        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            range.startSec.toFixed(3),
            '-t',
            range.durSec.toFixed(3),
            '-i',
            normalizedAudioPath,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '64k',
            chunkPath,
          ],
          {
            shell: false,
            timeout: 120_000,
            maxBuffer: 256 * 1024,
          }
        );

        const cStat = await fsp.stat(chunkPath);
        const cProbe = await probeMediaWithFfprobe(chunkPath).catch(() => null);
        const actualDurMs = cProbe?.durationSec
          ? Math.round(cProbe.durationSec * 1000)
          : Math.round(range.durSec * 1000);

        const meta: PreparedChunkDTO = {
          chunkId,
          index: i,
          totalChunks: ranges.length,
          offsetMs: Math.round(range.startSec * 1000),
          durationMs: actualDurMs,
          hasOverlapBefore: range.hasOverlapBefore,
          overlapMs: range.hasOverlapBefore ? CHUNK_OVERLAP_SEC * 1000 : 0,
          sizeBytes: cStat.size,
          mimeType: 'audio/mp3',
        };
        chunksMap.set(chunkId, { meta, filePath: chunkPath, transcribed: false });
        chunkMetas.push(meta);
      }

      // Remove o MP3 normalizado completo após gerar os blocos independentes.
      await safeUnlink(normalizedAudioPath);
    }

    const now = Date.now();
    activeJobs.set(jobId, {
      jobId,
      sourceFileId,
      jobDir,
      createdAt: now,
      lastAccessAt: now,
      chunks: chunksMap,
    });

    return {
      jobId,
      sourceFileId,
      durationMs: totalDurationSec !== null ? Math.round(totalDurationSec * 1000) : null,
      originalCodec: probe.audioCodec,
      containerFormat: probe.containerFormat,
      hadVideoStripped: probe.hasVideo,
      audioChannels: probe.audioChannels,
      sampleRateHz: probe.sampleRateHz,
      chunks: chunkMetas,
    };
  } catch (err) {
    await safeRmDir(jobDir);
    if (err instanceof MediaValidationError) throw err;
    throw new MediaValidationError(
      'Falha ao dividir a gravação em blocos independentes.',
      500
    );
  }
}

export function getJobChunk(
  jobId: string,
  chunkId: string
): { job: ServerJobRecord; chunk: ServerChunkRecord } | null {
  const job = activeJobs.get(jobId);
  if (!job) return null;
  job.lastAccessAt = Date.now();
  const chunk = job.chunks.get(chunkId);
  if (!chunk) return null;
  return { job, chunk };
}

export async function markChunkTranscribedAndCleanup(
  jobId: string,
  chunkId: string
): Promise<void> {
  const job = activeJobs.get(jobId);
  if (!job) return;
  const chunk = job.chunks.get(chunkId);
  if (chunk) {
    chunk.transcribed = true;
    await safeUnlink(chunk.filePath);
  }
  const allDone = Array.from(job.chunks.values()).every((c) => c.transcribed);
  if (allDone) {
    activeJobs.delete(jobId);
    await safeRmDir(job.jobDir);
  }
}

export async function destroyJob(jobId: string): Promise<boolean> {
  const job = activeJobs.get(jobId);
  if (!job) return false;
  activeJobs.delete(jobId);
  await safeRmDir(job.jobDir);
  return true;
}

export async function destroyAllJobs(): Promise<void> {
  const ids = Array.from(activeJobs.keys());
  await Promise.all(ids.map((id) => destroyJob(id)));
  await safeRmDir(STAGING_TMP_DIR);
}

let reaperTimer: ReturnType<typeof setInterval> | null = null;

export function startTempJobReaper(): void {
  if (reaperTimer) return;
  reaperTimer = setInterval(() => {
    const now = Date.now();
    for (const [jobId, job] of activeJobs.entries()) {
      if (now - job.lastAccessAt > JOB_TTL_MS) {
        void destroyJob(jobId);
      }
    }
  }, 60_000);
  reaperTimer.unref?.();
}
