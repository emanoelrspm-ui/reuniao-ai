import {
  getRecordedProviderMetadata,
  type IRecordedTranscriptionProvider,
  type NormalizedTranscriptSegment,
  type PreparedFileJobDTO,
  type ProviderCapabilities,
  type RecordedChunkTranscribeOutput,
  type RecordedChunkTranscribeParams,
} from '../../../models/transcription';
import {
  deleteRecordedJobOnServer,
  prepareRecordedFileOnServer,
  transcribeRecordedChunkOnServer,
} from '../../apiClient';

/**
 * Implementação Strategy para transcrição de arquivos gravados via Gemini
 * (`gemini-3.5-transcribe` no servidor, separado do endpoint de streaming Live API).
 */
export class GeminiRecordedTranscriptionProvider implements IRecordedTranscriptionProvider {
  readonly id: 'gemini_recorded' | 'groq_whisper_v3' | 'groq_whisper_v3_turbo' | 'faster_whisper_local';
  readonly model: string;
  readonly implemented = true;
  readonly capabilities: ProviderCapabilities;

  constructor(
    providerId:
      | 'gemini_recorded'
      | 'groq_whisper_v3'
      | 'groq_whisper_v3_turbo'
      | 'faster_whisper_local' = 'gemini_recorded'
  ) {
    const meta = getRecordedProviderMetadata(providerId);
    this.id = providerId;
    this.model = meta.model;
    this.capabilities = meta.capabilities;
  }

  async prepareFile(params: {
    file: File;
    sourceFileId: string;
    signal?: AbortSignal;
  }): Promise<PreparedFileJobDTO> {
    return prepareRecordedFileOnServer(params);
  }

  async transcribeChunk(
    params: RecordedChunkTranscribeParams
  ): Promise<RecordedChunkTranscribeOutput> {
    const res = await transcribeRecordedChunkOnServer({
      jobId: params.jobId,
      chunkId: params.chunk.chunkId,
      providerId: this.id,
      language: params.language,
      autoDetectLanguage: params.autoDetectLanguage,
      signal: params.signal,
    });

    const hasChunkBounds = params.chunk.durationMs > 0;
    const reliable = res.hasReliableTimestamps && hasChunkBounds;

    const segments: NormalizedTranscriptSegment[] = [];
    const sourceSegments =
      res.segments.length > 0
        ? res.segments
        : res.text.trim().length > 0
          ? [{ text: res.text.trim(), isInaudible: false }]
          : [];

    for (let i = 0; i < sourceSegments.length; i++) {
      const raw = sourceSegments[i];
      const text = raw.text.trim();
      if (!text) continue;

      const fileStartMs =
        reliable && typeof raw.startMs === 'number'
          ? params.chunk.offsetMs + raw.startMs
          : reliable
            ? params.chunk.offsetMs
            : undefined;

      const fileEndMs =
        reliable && typeof raw.endMs === 'number'
          ? params.chunk.offsetMs + raw.endMs
          : reliable
            ? params.chunk.offsetMs + params.chunk.durationMs
            : undefined;

      const startMs =
        reliable &&
        typeof fileStartMs === 'number' &&
        typeof params.meetingOffsetMs === 'number'
          ? params.meetingOffsetMs + fileStartMs
          : undefined;

      const endMs =
        reliable &&
        typeof fileEndMs === 'number' &&
        typeof params.meetingOffsetMs === 'number'
          ? params.meetingOffsetMs + fileEndMs
          : undefined;

      // ID determinístico/idempotente por bloco e índice para evitar duplicatas em retentativas.
      const id = `rec_${params.chunk.chunkId}_${i}`;

      segments.push({
        id,
        meetingId: params.meetingId,
        sourceFileId: params.sourceFileId,
        chunkId: params.chunk.chunkId,
        text,
        status: 'final',
        provider: this.id,
        ...(typeof startMs === 'number' ? { startMs } : {}),
        ...(typeof endMs === 'number' ? { endMs } : {}),
        ...(typeof fileStartMs === 'number' ? { fileStartMs } : {}),
        ...(typeof fileEndMs === 'number' ? { fileEndMs } : {}),
        hasReliableTimestamps: Boolean(reliable),
        ...(raw.speakerId ? { speakerId: raw.speakerId } : {}),
        ...(raw.isInaudible || /\[inaud[ií]vel\]/i.test(text) ? { isInaudible: true } : {}),
      });
    }

    return {
      segments,
      rawText: res.text,
      usedFilesApi: res.usedFilesApi,
      model: res.model,
      warnings: res.warnings,
    };
  }

  async cleanupJob(jobId: string): Promise<void> {
    await deleteRecordedJobOnServer(jobId);
  }
}
