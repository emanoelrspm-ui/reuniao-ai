import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  FileAudio,
  FileVideo,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Settings,
  Square,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {
  RECORDING_STATUS_LABELS,
  type MeetingImportStatus,
  type ProviderSettings,
  type RecordingFile,
  type RecordingFileStatus,
  type TranscriptSegment,
} from '../models/entities';
import {
  getRecordedProviderMetadata,
  PROVIDER_STATUS_LABELS,
  type PreparedChunkDTO,
  type RecordedProviderStatusDTO,
  type RecordedRuntimeLimitsDTO,
} from '../models/transcription';
import { formatFileSize, generateId } from '../models/formatters';
import { createRecordedTranscriptionProvider } from '../services/transcription/recorded/recordedFactory';
import { trimBoundaryOverlap } from '../services/transcriptConsolidation';
import {
  downloadTranscriptFile,
  formatMsClock,
  hasReliableTimestampsForExport,
} from '../services/transcriptExport';
import { RecordedUploadConsentDialog } from './RecordedUploadConsentDialog';

export interface LocalQueuedRecordingFile {
  id: string; // sourceFileId idempotente
  file: File;
  objectUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  isVideo: boolean;
  durationSeconds: number | null;
  status: RecordingFileStatus;
  stageMessage: string;
  jobId: string | null;
  chunks: PreparedChunkDTO[];
  completedChunkIds: string[];
  failedChunkIds: string[];
  chunkErrors: Record<string, string>;
  errorMessage: string | null;
  hadVideoStripped: boolean;
  originalCodec: string | null;
  retainLocally: boolean;
}

export interface RecordedImportChangePayload {
  files: RecordingFile[];
  retainedBlobs: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    blob: Blob;
  }>;
  importStatus: MeetingImportStatus;
  totalDurationSeconds: number;
}

interface RecordedImportPanelProps {
  meetingId: string;
  meetingTitle: string;
  settings: ProviderSettings;
  recordedProviders: RecordedProviderStatusDTO[];
  recordedLimits: RecordedRuntimeLimitsDTO | null;
  segments: TranscriptSegment[];
  onUpsertSegment: (segment: TranscriptSegment) => void;
  onUpdateSegment: (id: string, updates: { text?: string; speakerLabel?: string }) => void;
  onDeleteSegment: (id: string) => void;
  onStateChange: (payload: RecordedImportChangePayload) => void;
  onOpenSettings: () => void;
  onProcessingChange?: (isProcessing: boolean) => void;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

function probeBrowserMediaDuration(url: string, isVideo: boolean): Promise<number | null> {
  return new Promise((resolve) => {
    const el = document.createElement(isVideo ? 'video' : 'audio');
    el.preload = 'metadata';
    const timeout = window.setTimeout(() => {
      el.src = '';
      resolve(null);
    }, 4500);

    el.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const d = el.duration;
      el.src = '';
      resolve(Number.isFinite(d) && d > 0 ? Math.round(d) : null);
    };
    el.onerror = () => {
      window.clearTimeout(timeout);
      el.src = '';
      resolve(null);
    };
    el.src = url;
  });
}

function computeImportStatus(items: LocalQueuedRecordingFile[]): MeetingImportStatus {
  if (items.length === 0) return 'none';
  const active = items.some((f) =>
    ['validating', 'extracting', 'splitting', 'uploading', 'transcribing'].includes(f.status)
  );
  if (active) return 'in_progress';
  const completed = items.filter((f) => f.status === 'completed').length;
  const partial = items.filter((f) => f.status === 'partial').length;
  const failed = items.filter((f) => f.status === 'error' || f.status === 'cancelled').length;
  if (completed === items.length) return 'completed';
  if (completed > 0 || partial > 0) return 'partial';
  if (failed > 0) return 'failed';
  return 'none';
}

export function RecordedImportPanel({
  meetingId,
  meetingTitle,
  settings,
  recordedProviders,
  recordedLimits,
  segments,
  onUpsertSegment,
  onUpdateSegment,
  onDeleteSegment,
  onStateChange,
  onOpenSettings,
  onProcessingChange,
}: RecordedImportPanelProps) {
  const [queue, setQueue] = useState<LocalQueuedRecordingFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [validationNotice, setValidationNotice] = useState<string | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [pendingRunMode, setPendingRunMode] = useState<'all' | 'retry_failed'>('all');
  const [isProcessing, setIsProcessing] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [activeAudioFileId, setActiveAudioFileId] = useState<string | null>(null);
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editSpeaker, setEditSpeaker] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRefs = useRef<Map<string, HTMLAudioElement>>(new Map());
  const abortControllersRef = useRef<Set<AbortController>>(new Set());
  const cancelFlagRef = useRef(false);
  const queueRef = useRef<LocalQueuedRecordingFile[]>([]);
  queueRef.current = queue;

  const selectedProviderMeta = useMemo(
    () => getRecordedProviderMetadata(settings.recordedProvider),
    [settings.recordedProvider]
  );

  const selectedProviderStatus = useMemo(
    () =>
      recordedProviders.find((p) => p.id === settings.recordedProvider) ?? {
        ...selectedProviderMeta,
        credentialsConfigured: false,
        status: 'unavailable' as const,
        statusDetail: 'Status do provedor ainda não verificado.',
      },
    [recordedProviders, settings.recordedProvider, selectedProviderMeta]
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Revoga todos os ObjectURLs ao desmontar o painel
  useEffect(() => {
    return () => {
      for (const ctrl of abortControllersRef.current) {
        ctrl.abort();
      }
      for (const item of queueRef.current) {
        URL.revokeObjectURL(item.objectUrl);
      }
    };
  }, []);

  // Propaga metadados atualizados e blobs opt-in ao pai
  useEffect(() => {
    const files: RecordingFile[] = queue.map((item, idx) => ({
      id: item.id,
      meetingId,
      fileName: item.fileName,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      durationSeconds: item.durationSeconds,
      status: item.status,
      selectedAt: new Date().toISOString(),
      note: item.stageMessage || 'Selecionado para importação.',
      orderIndex: idx,
      chunksTotal: item.chunks.length,
      chunksCompleted: item.completedChunkIds.length,
      chunksFailed: item.failedChunkIds.length,
      ...(item.errorMessage ? { errorMessage: item.errorMessage } : {}),
      retainedLocally: item.retainLocally,
      hadVideoStripped: item.hadVideoStripped,
      originalCodec: item.originalCodec,
    }));

    const retainedBlobs = queue
      .filter((item) => item.retainLocally)
      .map((item) => ({
        id: item.id,
        fileName: item.fileName,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        blob: item.file,
      }));

    const totalDurationSeconds = queue.reduce(
      (sum, item) => sum + (item.durationSeconds ?? 0),
      0
    );

    onStateChange({
      files,
      retainedBlobs,
      importStatus: computeImportStatus(queue),
      totalDurationSeconds,
    });
  }, [queue, meetingId, onStateChange]);

  useEffect(() => {
    onProcessingChange?.(isProcessing);
  }, [isProcessing, onProcessingChange]);

  const supportedExtensions = useMemo(() => {
    if (!recordedLimits) {
      return ['.mp3', '.wav', '.m4a', '.ogg', '.opus', '.mp4', '.webm'];
    }
    return recordedLimits.acceptedFormats
      .filter((f) => f.supportedNow)
      .map((f) => f.extension);
  }, [recordedLimits]);

  const acceptAttr = useMemo(() => {
    if (!recordedLimits) {
      return '.mp3,.wav,.m4a,.ogg,.opus,.mp4,.webm,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/opus,video/mp4,video/webm';
    }
    const items = recordedLimits.acceptedFormats.filter((f) => f.supportedNow);
    return Array.from(
      new Set([...items.map((i) => i.extension), ...items.flatMap((i) => i.mimeTypes)])
    ).join(',');
  }, [recordedLimits]);

  const maxSizeBytes = recordedLimits?.maxFileSizeBytes ?? 100 * 1024 * 1024;
  const maxSizeMb = recordedLimits?.maxFileSizeMb ?? 100;
  const maxFiles = recordedLimits?.maxFilesPerBatch ?? 12;

  const addFilesToQueue = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      setValidationNotice(null);

      const rejected: string[] = [];
      const incoming = Array.from(fileList);
      const remainingSlots = Math.max(0, maxFiles - queueRef.current.length);

      if (incoming.length > remainingSlots) {
        rejected.push(
          `Limite de ${maxFiles} arquivos por lote (${remainingSlots} vaga(s) restante(s)).`
        );
      }

      const toAdd: LocalQueuedRecordingFile[] = [];

      for (const file of incoming.slice(0, remainingSlots)) {
        const ext = getFileExtension(file.name);
        const mime = (file.type || '').toLowerCase();

        if (file.size <= 0) {
          rejected.push(`"${file.name}": arquivo vazio (0 bytes).`);
          continue;
        }
        if (file.size > maxSizeBytes) {
          rejected.push(`"${file.name}": excede o limite de ${maxSizeMb} MB.`);
          continue;
        }

        const isVideo =
          ext === '.mp4' ||
          ext === '.webm' ||
          mime === 'video/mp4' ||
          mime === 'video/webm';

        const formatAllowed =
          supportedExtensions.includes(ext) ||
          (recordedLimits?.acceptedFormats.some(
            (f) => f.supportedNow && f.mimeTypes.includes(mime)
          ) ??
            false);

        if (!formatAllowed) {
          if (isVideo && recordedLimits && !recordedLimits.ffmpegAvailable) {
            rejected.push(
              `"${file.name}": FFmpeg indisponível neste servidor para extrair áudio de vídeo. Converta para MP3, WAV, M4A ou OGG.`
            );
          } else {
            rejected.push(
              `"${file.name}": formato não suportado neste ambiente. Aceitos: ${supportedExtensions.join(', ')}.`
            );
          }
          continue;
        }

        const objectUrl = URL.createObjectURL(file);
        const id = `file_${generateId().replace(/-/g, '').slice(0, 16)}`;

        toAdd.push({
          id,
          file,
          objectUrl,
          fileName: file.name,
          mimeType: file.type || (isVideo ? 'video/mp4' : 'audio/mpeg'),
          sizeBytes: file.size,
          isVideo,
          durationSeconds: null,
          status: 'queued',
          stageMessage: 'Aguardando confirmação e envio',
          jobId: null,
          chunks: [],
          completedChunkIds: [],
          failedChunkIds: [],
          chunkErrors: {},
          errorMessage: null,
          hadVideoStripped: false,
          originalCodec: null,
          retainLocally: false, // Padrão: nunca reter áudio bruto no navegador
        });
      }

      if (rejected.length > 0) {
        setValidationNotice(rejected.join(' '));
      }

      if (toAdd.length === 0) return;

      setQueue((prev) => [...prev, ...toAdd]);

      // Lê duração via metadata do navegador (best-effort, sem enviar nada)
      for (const item of toAdd) {
        void probeBrowserMediaDuration(item.objectUrl, item.isVideo).then((dur) => {
          if (dur !== null) {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id && q.durationSeconds === null
                  ? { ...q, durationSeconds: dur }
                  : q
              )
            );
          }
        });
      }
    },
    [maxFiles, maxSizeBytes, maxSizeMb, recordedLimits, supportedExtensions]
  );

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    void addFilesToQueue(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    void addFilesToQueue(e.dataTransfer.files);
  };

  const moveItem = (index: number, direction: -1 | 1) => {
    if (isProcessing) return;
    const target = index + direction;
    if (target < 0 || target >= queue.length) return;
    setQueue((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const removeItem = (id: string) => {
    if (isProcessing) return;
    const found = queue.find((item) => item.id === id);
    if (found) {
      URL.revokeObjectURL(found.objectUrl);
      if (found.jobId) {
        const provider = createRecordedTranscriptionProvider(settings.recordedProvider);
        void provider.cleanupJob(found.jobId);
      }
    }
    if (activeAudioFileId === id) setActiveAudioFileId(null);
    setQueue((prev) => prev.filter((item) => item.id !== id));
  };

  const toggleRetainLocally = (id: string) => {
    setQueue((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, retainLocally: !item.retainLocally } : item
      )
    );
  };

  const updateQueueItem = (
    id: string,
    updater: (item: LocalQueuedRecordingFile) => LocalQueuedRecordingFile
  ) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? updater(item) : item)));
  };

  const handleCancelPending = async () => {
    cancelFlagRef.current = true;
    setCancelRequested(true);
    for (const ctrl of abortControllersRef.current) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();

    const provider = createRecordedTranscriptionProvider(settings.recordedProvider);
    for (const item of queueRef.current) {
      if (item.jobId) {
        void provider.cleanupJob(item.jobId);
      }
    }
  };

  const runProcessing = async (mode: 'all' | 'retry_failed') => {
    const provider = createRecordedTranscriptionProvider(settings.recordedProvider);
    cancelFlagRef.current = false;
    setCancelRequested(false);
    setIsProcessing(true);
    setValidationNotice(null);

    try {
      const snapshotOrder = [...queueRef.current];
      const maxConcurrency = Math.max(1, Math.min(2, recordedLimits?.maxConcurrency ?? 2));

      // Calcula offset acumulado na reunião somente quando todas as durações anteriores são conhecidas
      const computeMeetingOffsetMs = (fileIndex: number): number | null => {
        let totalSec = 0;
        for (let i = 0; i < fileIndex; i++) {
          const prev = queueRef.current[i];
          if (!prev || prev.durationSeconds === null) return null;
          totalSec += prev.durationSeconds;
        }
        return Math.round(totalSec * 1000);
      };

      for (let fileIdx = 0; fileIdx < snapshotOrder.length; fileIdx++) {
        const current = queueRef.current.find((q) => q.id === snapshotOrder[fileIdx].id);
        if (!current) continue;

        if (mode === 'all' && current.status === 'completed') continue;
        if (
          mode === 'retry_failed' &&
          current.status !== 'error' &&
          current.status !== 'partial' &&
          current.status !== 'cancelled'
        ) {
          continue;
        }

        if (cancelFlagRef.current) {
          updateQueueItem(current.id, (it) => ({
            ...it,
            status: it.completedChunkIds.length > 0 ? 'partial' : 'cancelled',
            stageMessage: 'Cancelado antes do envio.',
          }));
          continue;
        }

        let jobId = current.jobId;
        let chunks = current.chunks;
        let completedSet = new Set(current.completedChunkIds);

        // Etapa 1: Preparar/validar/extrair/dividir no servidor quando ainda não há job ativo
        const needsPrepare = !jobId || chunks.length === 0;
        if (needsPrepare) {
          const prepareCtrl = new AbortController();
          abortControllersRef.current.add(prepareCtrl);

          updateQueueItem(current.id, (it) => ({
            ...it,
            status: it.isVideo ? 'extracting' : 'validating',
            stageMessage: it.isVideo
              ? 'Validando vídeo e extraindo somente áudio no servidor...'
              : 'Validando formato real e preparando áudio no servidor...',
            errorMessage: null,
          }));

          try {
            const prepared = await provider.prepareFile({
              file: current.file,
              sourceFileId: current.id,
              signal: prepareCtrl.signal,
            });
            jobId = prepared.jobId;
            chunks = prepared.chunks;
            completedSet = new Set();

            const durSec =
              prepared.durationMs !== null
                ? Math.round(prepared.durationMs / 1000)
                : current.durationSeconds;

            updateQueueItem(current.id, (it) => ({
              ...it,
              jobId: prepared.jobId,
              chunks: prepared.chunks,
              durationSeconds: durSec,
              hadVideoStripped: prepared.hadVideoStripped,
              originalCodec: prepared.originalCodec,
              status: prepared.chunks.length > 1 ? 'splitting' : 'uploading',
              stageMessage:
                prepared.chunks.length > 1
                  ? `Dividido em ${prepared.chunks.length} blocos independentes (sobreposição de 5s).`
                  : 'Áudio validado. Iniciando transcrição...',
              failedChunkIds: [],
              chunkErrors: {},
              errorMessage: null,
            }));
          } catch (err) {
            abortControllersRef.current.delete(prepareCtrl);
            const aborted = cancelFlagRef.current || (err instanceof DOMException && err.name === 'AbortError');
            const msg = aborted
              ? 'Envio cancelado pelo usuário.'
              : err instanceof Error
                ? err.message
                : 'Falha ao preparar o arquivo no servidor.';

            updateQueueItem(current.id, (it) => ({
              ...it,
              status: aborted ? 'cancelled' : 'error',
              stageMessage: aborted ? 'Cancelado' : 'Falha na validação/preparo',
              errorMessage: aborted ? null : msg,
            }));

            if (!aborted) {
              const now = new Date().toISOString();
              onUpsertSegment({
                id: `gap_${current.id}_prepare`,
                meetingId,
                participantId: null,
                speakerLabel: 'Aviso de lacuna',
                startedAtSeconds: null,
                text: `[Lacuna — arquivo "${current.fileName}" não processado: ${msg}]`,
                source: 'recorded_import',
                status: 'final',
                provider: settings.recordedProvider,
                sourceFileId: current.id,
                hasReliableTimestamps: false,
                isGap: true,
                createdAt: now,
                updatedAt: now,
              });
            }
            continue;
          } finally {
            abortControllersRef.current.delete(prepareCtrl);
          }
        }

        // Etapa 2: Transcrever blocos pendentes com concorrência limitada (1–2)
        const pendingChunks = chunks.filter((c) => !completedSet.has(c.chunkId));
        if (pendingChunks.length === 0) {
          updateQueueItem(current.id, (it) => ({
            ...it,
            status: 'completed',
            stageMessage: 'Transcrição concluída.',
            errorMessage: null,
          }));
          continue;
        }

        updateQueueItem(current.id, (it) => ({
          ...it,
          status: 'transcribing',
          stageMessage: `Transcrevendo ${completedSet.size}/${chunks.length} bloco(s)...`,
          errorMessage: null,
        }));

        const meetingOffsetMs = computeMeetingOffsetMs(fileIdx);
        const resultsByChunkIndex = new Map<
          number,
          { text: string; chunk: PreparedChunkDTO; segments: TranscriptSegment[] }
        >();
        const failedIds = new Set<string>();
        const chunkErrors: Record<string, string> = {};
        let quotaHit = false;
        let nextCursor = 0;

        const worker = async () => {
          while (true) {
            if (cancelFlagRef.current || quotaHit) return;
            const localIdx = nextCursor++;
            if (localIdx >= pendingChunks.length) return;
            const chunk = pendingChunks[localIdx];
            const ctrl = new AbortController();
            abortControllersRef.current.add(ctrl);

            try {
              const out = await provider.transcribeChunk({
                meetingId,
                sourceFileId: current.id,
                jobId: jobId!,
                chunk,
                meetingOffsetMs,
                language: 'pt-BR',
                autoDetectLanguage: settings.recordedAutoDetectLanguage,
                signal: ctrl.signal,
              });

              const now = new Date().toISOString();
              const built: TranscriptSegment[] = out.segments.map((seg) => ({
                id: seg.id,
                meetingId: seg.meetingId,
                participantId: null,
                speakerLabel: seg.speakerId || '',
                startedAtSeconds:
                  typeof seg.startMs === 'number' ? Math.floor(seg.startMs / 1000) : null,
                text: seg.text,
                source: 'recorded_import',
                status: 'final',
                provider: seg.provider,
                ...(typeof seg.startMs === 'number' ? { startMs: seg.startMs } : {}),
                ...(typeof seg.endMs === 'number' ? { endMs: seg.endMs } : {}),
                ...(typeof seg.fileStartMs === 'number' ? { fileStartMs: seg.fileStartMs } : {}),
                ...(typeof seg.fileEndMs === 'number' ? { fileEndMs: seg.fileEndMs } : {}),
                hasReliableTimestamps: seg.hasReliableTimestamps,
                ...(seg.speakerId ? { speakerId: seg.speakerId } : {}),
                sourceFileId: current.id,
                chunkId: chunk.chunkId,
                ...(seg.isInaudible ? { isInaudible: true } : {}),
                createdAt: now,
                updatedAt: now,
              }));

              resultsByChunkIndex.set(chunk.index, {
                text: out.rawText,
                chunk,
                segments: built,
              });
              completedSet.add(chunk.chunkId);
              onDeleteSegment(`gap_${chunk.chunkId}`);

              updateQueueItem(current.id, (it) => ({
                ...it,
                completedChunkIds: Array.from(completedSet),
                failedChunkIds: it.failedChunkIds.filter((fid) => fid !== chunk.chunkId),
                stageMessage: `Transcrevendo ${completedSet.size}/${chunks.length} bloco(s)...`,
              }));
            } catch (err) {
              const aborted =
                cancelFlagRef.current ||
                (err instanceof DOMException && err.name === 'AbortError');
              if (aborted) return;

              const typedErr = err as Error & { code?: string; status?: number };
              const msg = typedErr?.message || 'Falha ao transcrever bloco.';
              if (typedErr?.code === 'quota_exceeded' || typedErr?.status === 429) {
                quotaHit = true;
              }
              // Se o job expirou (404), limpa jobId para forçar novo upload na retentativa
              if (typedErr?.status === 404) {
                updateQueueItem(current.id, (it) => ({ ...it, jobId: null }));
              }
              failedIds.add(chunk.chunkId);
              chunkErrors[chunk.chunkId] = msg;

              const rangeLabel =
                chunk.durationMs > 0
                  ? `${formatMsClock(chunk.offsetMs)}–${formatMsClock(chunk.offsetMs + chunk.durationMs)}`
                  : `bloco ${chunk.index + 1}`;
              const now = new Date().toISOString();
              onUpsertSegment({
                id: `gap_${chunk.chunkId}`,
                meetingId,
                participantId: null,
                speakerLabel: 'Aviso de lacuna',
                startedAtSeconds:
                  typeof meetingOffsetMs === 'number'
                    ? Math.floor((meetingOffsetMs + chunk.offsetMs) / 1000)
                    : null,
                text: `[Lacuna — falha em "${current.fileName}" (${rangeLabel}): ${msg}]`,
                source: 'recorded_import',
                status: 'final',
                provider: settings.recordedProvider,
                sourceFileId: current.id,
                chunkId: chunk.chunkId,
                ...(typeof meetingOffsetMs === 'number'
                  ? {
                      startMs: meetingOffsetMs + chunk.offsetMs,
                      endMs: meetingOffsetMs + chunk.offsetMs + chunk.durationMs,
                    }
                  : {}),
                fileStartMs: chunk.offsetMs,
                fileEndMs: chunk.offsetMs + chunk.durationMs,
                hasReliableTimestamps: false,
                isGap: true,
                createdAt: now,
                updatedAt: now,
              });
            } finally {
              abortControllersRef.current.delete(ctrl);
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(maxConcurrency, pendingChunks.length) }, () => worker())
        );

        // Consolida em ordem de bloco, removendo apenas duplicação exata na fronteira de sobreposição (~5s)
        const orderedIndices = Array.from(resultsByChunkIndex.keys()).sort((a, b) => a - b);
        let prevText = '';
        for (const idx of orderedIndices) {
          const entry = resultsByChunkIndex.get(idx)!;
          if (entry.segments.length === 0) {
            prevText = '';
            continue;
          }
          for (let sIdx = 0; sIdx < entry.segments.length; sIdx++) {
            const seg = entry.segments[sIdx];
            if (sIdx === 0 && entry.chunk.hasOverlapBefore && prevText) {
              const trimmed = trimBoundaryOverlap(prevText, seg.text, true);
              if (trimmed.text.length > 0) {
                onUpsertSegment({ ...seg, text: trimmed.text });
                prevText = trimmed.text;
              }
            } else {
              onUpsertSegment(seg);
              prevText = seg.text;
            }
          }
        }

        const totalDone = completedSet.size;
        const totalChunks = chunks.length;
        const allFailedList = Array.from(failedIds);

        if (totalDone === totalChunks && allFailedList.length === 0) {
          updateQueueItem(current.id, (it) => ({
            ...it,
            status: 'completed',
            jobId: null,
            completedChunkIds: Array.from(completedSet),
            failedChunkIds: [],
            chunkErrors: {},
            errorMessage: null,
            stageMessage: `Concluído (${totalDone}/${totalChunks} ${totalChunks === 1 ? 'bloco' : 'blocos'}).`,
          }));
        } else if (cancelFlagRef.current) {
          updateQueueItem(current.id, (it) => ({
            ...it,
            status: totalDone > 0 ? 'partial' : 'cancelled',
            jobId: null,
            completedChunkIds: Array.from(completedSet),
            failedChunkIds: chunks
              .filter((c) => !completedSet.has(c.chunkId))
              .map((c) => c.chunkId),
            stageMessage:
              totalDone > 0
                ? `Parcial — cancelado após ${totalDone}/${totalChunks} bloco(s).`
                : 'Cancelado pelo usuário.',
          }));
        } else {
          const firstErr = Object.values(chunkErrors)[0] || 'Falha em um ou mais blocos.';
          updateQueueItem(current.id, (it) => ({
            ...it,
            status: totalDone > 0 ? 'partial' : 'error',
            completedChunkIds: Array.from(completedSet),
            failedChunkIds: chunks
              .filter((c) => !completedSet.has(c.chunkId))
              .map((c) => c.chunkId),
            chunkErrors,
            errorMessage: firstErr,
            stageMessage:
              totalDone > 0
                ? `Parcial (${totalDone}/${totalChunks} blocos concluídos).`
                : 'Falha na transcrição.',
          }));
          if (quotaHit) break;
        }
      }
    } finally {
      setIsProcessing(false);
      setCancelRequested(false);
    }
  };

  const requestStart = (mode: 'all' | 'retry_failed') => {
    if (!isOnline && !selectedProviderMeta.selfHosted) {
      setValidationNotice(
        'Você está offline. Prepare, reordene e ouça os arquivos localmente; reconecte-se à internet para enviar ao provedor em nuvem.'
      );
      return;
    }
    if (!selectedProviderMeta.implemented || selectedProviderStatus.status !== 'ready') {
      setValidationNotice(
        `${selectedProviderMeta.displayName}: ${selectedProviderStatus.statusDetail} Nenhuma troca automática de fornecedor será feita.`
      );
      return;
    }
    setPendingRunMode(mode);
    setConsentOpen(true);
  };

  const targetFilesForConsent = useMemo(() => {
    if (pendingRunMode === 'retry_failed') {
      return queue.filter(
        (q) => q.status === 'error' || q.status === 'partial' || q.status === 'cancelled'
      );
    }
    return queue.filter((q) => q.status !== 'completed');
  }, [queue, pendingRunMode]);

  const hasRetryable = queue.some(
    (q) => q.status === 'error' || q.status === 'partial' || q.status === 'cancelled'
  );
  const hasPending = queue.some((q) => q.status !== 'completed');
  const importStatus = computeImportStatus(queue);
  const canExportTimed = hasReliableTimestampsForExport(segments);
  const fileNameById = useMemo(
    () => new Map(queue.map((item) => [item.id, item.fileName])),
    [queue]
  );

  const handleSeekSegment = (seg: TranscriptSegment) => {
    if (!seg.sourceFileId || typeof seg.fileStartMs !== 'number') return;
    setActiveAudioFileId(seg.sourceFileId);
    window.setTimeout(() => {
      const audioEl = audioRefs.current.get(seg.sourceFileId!);
      if (!audioEl) return;
      audioEl.currentTime = Math.max(0, seg.fileStartMs! / 1000);
      void audioEl.play().catch(() => {
        // autoplay pode exigir clique direto no player
      });
      audioEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 50);
  };

  const beginEdit = (seg: TranscriptSegment) => {
    setEditingSegId(seg.id);
    setEditText(seg.text);
    setEditSpeaker(seg.speakerLabel || '');
  };

  const commitEdit = (id: string) => {
    if (!editText.trim()) return;
    onUpdateSegment(id, { text: editText.trim(), speakerLabel: editSpeaker.trim() });
    setEditingSegId(null);
  };

  const totalChunksAll = queue.reduce((acc, q) => acc + q.chunks.length, 0);
  const completedChunksAll = queue.reduce((acc, q) => acc + q.completedChunkIds.length, 0);

  return (
    <div className="space-y-6">
      {/* Cabeçalho de provedor de arquivos (independente do streaming ao vivo) */}
      <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#F1F2F6]">
              Importar reunião gravada
            </h2>
            <p className="mt-0.5 text-xs text-[#A1A6B5]">
              Modalidade independente do streaming ao vivo · Nenhum acesso ao microfone é solicitado.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] transition-colors self-start"
          >
            <Settings className="h-3.5 w-3.5 text-[#818CF8]" />
            <span>Configurar provedor</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#A1A6B5] border-t border-[#252832] pt-3 font-mono tabular-nums">
          <span className="text-[#F1F2F6] font-sans font-medium">
            {selectedProviderMeta.displayName}
          </span>
          <span>·</span>
          <span>{selectedProviderMeta.model}</span>
          <span>·</span>
          <span
            className={
              selectedProviderStatus.status === 'ready'
                ? 'text-[#34D399]'
                : selectedProviderStatus.status === 'quota_exceeded'
                  ? 'text-[#FBBF24]'
                  : 'text-[#F87171]'
            }
          >
            {PROVIDER_STATUS_LABELS[selectedProviderStatus.status]}
          </span>
          <span>·</span>
          <span>
            {settings.recordedAutoDetectLanguage ? 'Idioma: auto' : 'Idioma: pt-BR'}
          </span>
          {recordedLimits && (
            <>
              <span>·</span>
              <span>
                FFmpeg: {recordedLimits.ffmpegAvailable ? 'ativo (vídeo → áudio)' : 'indisponível'}
              </span>
              <span>·</span>
              <span>Máx. {recordedLimits.maxFileSizeMb} MB/arquivo</span>
            </>
          )}
        </div>

        {!isOnline && (
          <div className="flex items-start gap-2.5 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/8 p-3 text-xs text-[#FDE68A]">
            <WifiOff className="h-4 w-4 shrink-0 mt-0.5 text-[#FBBF24]" />
            <div>
              <p className="font-medium text-[#F1F2F6]">Modo offline detectado</p>
              <p className="mt-0.5 text-[#D1D5DB]">
                Você pode selecionar, reordenar e ouvir os arquivos localmente agora.{' '}
                {selectedProviderMeta.selfHosted
                  ? 'Provedor local configurado: nenhum áudio é enviado a serviços externos; a geração de ata com Gemini ainda requer internet.'
                  : 'A transcrição em nuvem e a geração de ata com Gemini exigem conexão com a internet.'}
              </p>
            </div>
          </div>
        )}

        {validationNotice && (
          <div className="flex items-start justify-between gap-2.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/8 p-3 text-xs text-[#FCA5A5]">
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-[#F87171]" />
              <span>{validationNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setValidationNotice(null)}
              aria-label="Fechar aviso"
              className="text-[#FCA5A5] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Área drag-and-drop */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isProcessing) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center rounded-lg border border-dashed px-4 py-7 text-center transition-colors ${
            isDragging
              ? 'border-[#6366F1] bg-[#6366F1]/10'
              : 'border-[#323746] bg-[#13151A]'
          }`}
        >
          <Upload className="h-5 w-5 text-[#818CF8] mb-2" />
          <p className="text-sm font-medium text-[#F1F2F6]">
            Arraste gravações de áudio ou vídeo aqui
          </p>
          <p className="mt-1 text-xs text-[#A1A6B5] max-w-md">
            MP3, WAV, M4A, OGG/OPUS (incluindo áudios exportados manualmente do WhatsApp)
            {recordedLimits === null || recordedLimits.ffmpegAvailable
              ? ', MP4 e WEBM (somente áudio extraído).'
              : '. Vídeos MP4/WEBM indisponíveis sem FFmpeg.'}
          </p>
          <p className="mt-1 text-[11px] text-[#707587]">
            Até {maxFiles} arquivos · {maxSizeMb} MB por arquivo · Não acessa contas do WhatsApp automaticamente.
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={acceptAttr}
            disabled={isProcessing}
            onChange={handleFileChange}
            className="sr-only"
          />
          <button
            type="button"
            disabled={isProcessing}
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 rounded-lg border border-[#323746] bg-[#1C1F26] px-4 py-2 min-h-[38px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-40 transition-colors"
          >
            Selecionar arquivos
          </button>
        </div>

        {/* Fila de arquivos */}
        {queue.length > 0 && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-[#A1A6B5] font-mono tabular-nums">
                Fila de arquivos ({queue.length})
                {totalChunksAll > 0 ? ` · ${completedChunksAll}/${totalChunksAll} blocos concluídos` : ''}
                {importStatus === 'partial' ? ' · Importação parcial' : ''}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {isProcessing ? (
                  <button
                    type="button"
                    disabled={cancelRequested}
                    onClick={() => void handleCancelPending()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/40 bg-[#F87171]/12 px-3 py-1.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#F87171]/20 disabled:opacity-50 transition-colors"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>
                      {cancelRequested ? 'Cancelando pendentes...' : 'Cancelar novos envios'}
                    </span>
                  </button>
                ) : (
                  <>
                    {hasRetryable && (
                      <button
                        type="button"
                        onClick={() => requestStart('retry_failed')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#FBBF24]/40 bg-[#FBBF24]/10 px-3 py-1.5 text-xs font-medium text-[#FDE68A] hover:bg-[#FBBF24]/20 transition-colors"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Tentar falhas novamente</span>
                      </button>
                    )}
                    {hasPending && (
                      <button
                        type="button"
                        onClick={() => requestStart('all')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#5255E5] transition-colors"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Transcrever fila</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {isProcessing && (
              <p className="text-[11px] text-[#707587]">
                Solicitações já enviadas ao provedor podem não ser canceláveis mesmo ao interromper novos envios.
              </p>
            )}

            <ul className="divide-y divide-[#252832] border-t border-b border-[#252832]">
              {queue.map((item, idx) => {
                const Icon = item.isVideo ? FileVideo : FileAudio;
                const isBusy = [
                  'validating',
                  'extracting',
                  'splitting',
                  'uploading',
                  'transcribing',
                ].includes(item.status);
                const hasDeterminateProgress =
                  item.status === 'transcribing' && item.chunks.length > 0;
                const pct = hasDeterminateProgress
                  ? Math.round((item.completedChunkIds.length / item.chunks.length) * 100)
                  : null;
                const isPlayerOpen = activeAudioFileId === item.id;

                return (
                  <li key={item.id} className="py-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className="font-mono text-xs tabular-nums text-[#707587] mt-0.5 w-5 shrink-0">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <Icon className="h-4 w-4 text-[#818CF8] mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#F1F2F6] truncate">
                            {item.fileName}
                          </p>
                          <p className="mt-0.5 text-xs text-[#707587] font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>{formatFileSize(item.sizeBytes)}</span>
                            <span>·</span>
                            <span>
                              {item.durationSeconds !== null
                                ? formatMsClock(item.durationSeconds * 1000)
                                : 'duração desconhecida'}
                            </span>
                            <span>·</span>
                            <span
                              className={
                                item.status === 'completed'
                                  ? 'text-[#34D399]'
                                  : item.status === 'partial' || item.status === 'cancelled'
                                    ? 'text-[#FBBF24]'
                                    : item.status === 'error'
                                      ? 'text-[#F87171]'
                                      : isBusy
                                        ? 'text-[#818CF8]'
                                        : 'text-[#A1A6B5]'
                              }
                            >
                              {RECORDING_STATUS_LABELS[item.status]}
                            </span>
                            {item.chunks.length > 1 && (
                              <>
                                <span>·</span>
                                <span>
                                  {item.completedChunkIds.length}/{item.chunks.length} blocos
                                </span>
                              </>
                            )}
                            {item.hadVideoStripped && (
                              <>
                                <span>·</span>
                                <span className="text-[#A1A6B5]">vídeo descartado</span>
                              </>
                            )}
                          </p>
                          {item.stageMessage && (
                            <p className="mt-1 text-xs text-[#A1A6B5] flex items-center gap-1.5">
                              {isBusy && (
                                <Loader2 className="h-3 w-3 animate-spin text-[#818CF8] shrink-0" />
                              )}
                              {item.status === 'completed' && (
                                <CheckCircle2 className="h-3 w-3 text-[#34D399] shrink-0" />
                              )}
                              <span>{item.stageMessage}</span>
                            </p>
                          )}
                          {item.errorMessage && (
                            <p className="mt-1 text-xs text-[#FCA5A5]">{item.errorMessage}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setActiveAudioFileId(isPlayerOpen ? null : item.id)
                          }
                          className="rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1 text-[11px] font-medium text-[#E4E6EE] hover:border-[#6366F1] transition-colors"
                        >
                          {isPlayerOpen ? 'Ocultar player' : 'Ouvir'}
                        </button>
                        <button
                          type="button"
                          disabled={isProcessing || idx === 0}
                          onClick={() => moveItem(idx, -1)}
                          aria-label={`Mover ${item.fileName} para cima`}
                          className="p-1.5 text-[#707587] hover:text-[#F1F2F6] disabled:opacity-25 transition-colors"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isProcessing || idx === queue.length - 1}
                          onClick={() => moveItem(idx, 1)}
                          aria-label={`Mover ${item.fileName} para baixo`}
                          className="p-1.5 text-[#707587] hover:text-[#F1F2F6] disabled:opacity-25 transition-colors"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={() => removeItem(item.id)}
                          aria-label={`Remover ${item.fileName}`}
                          className="p-1.5 text-[#707587] hover:text-[#F87171] disabled:opacity-25 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Barra de progresso real (determinada por blocos ou indeterminada durante preparo) */}
                    {isBusy && (
                      <div className="pl-7">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#252832]">
                          {pct !== null ? (
                            <div
                              className="h-full bg-[#6366F1] transition-all duration-300"
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          ) : (
                            <div className="h-full w-1/3 bg-[#6366F1] animate-pulse" />
                          )}
                        </div>
                      </div>
                    )}

                    {/* Player temporário no navegador */}
                    {isPlayerOpen && (
                      <div className="pl-7 space-y-1.5">
                        <audio
                          ref={(el) => {
                            if (el) audioRefs.current.set(item.id, el);
                            else audioRefs.current.delete(item.id);
                          }}
                          controls
                          preload="metadata"
                          src={item.objectUrl}
                          className="w-full h-9"
                        />
                        <p className="text-[11px] text-[#707587]">
                          Reprodução temporária em memória (sem salvar áudio bruto por padrão). Para ouvir novamente após sair desta tela, marque a retenção local opcional abaixo ou selecione o arquivo novamente.
                        </p>
                      </div>
                    )}

                    {/* Opt-in explícito de retenção local */}
                    <div className="pl-7">
                      <label className="inline-flex items-center gap-2 text-[11px] text-[#A1A6B5] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={item.retainLocally}
                          onChange={() => toggleRetainLocally(item.id)}
                          className="h-3.5 w-3.5 rounded border-[#323746] bg-[#13151A] accent-[#6366F1]"
                        />
                        <HardDrive className="h-3 w-3 text-[#707587]" />
                        <span>
                          Reter cópia local deste arquivo no navegador (opcional, para reouvir depois)
                        </span>
                      </label>
                    </div>
                  </li>
                );
              })}
            </ul>

            <p className="text-[11px] text-[#707587]">
              Política de privacidade: por padrão, apenas metadados e segmentos de texto são salvos no IndexedDB. Arquivos temporários no servidor e na Files API são apagados automaticamente após o processamento.
            </p>
          </div>
        )}
      </div>

      {/* Aviso de importação parcial */}
      {importStatus === 'partial' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/8 p-4 text-xs text-[#FDE68A]">
          <AlertTriangle className="h-4 w-4 text-[#FBBF24] shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-[#F1F2F6]">Importação parcial</p>
            <p className="mt-0.5 text-[#D1D5DB]">
              Alguns arquivos ou blocos falharam ou foram cancelados. Os trechos concluídos foram preservados e as lacunas estão sinalizadas abaixo. Use &ldquo;Tentar falhas novamente&rdquo; para reprocessar apenas o que faltou.
            </p>
          </div>
        </div>
      )}

      {/* Transcrição consolidada, revisão e exportação */}
      <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-[#F1F2F6]">
              Transcrição consolidada
            </h3>
            <p className="mt-0.5 text-xs text-[#707587]">
              Revise texto e atribua falantes manualmente quando necessário. Nomes nunca são atribuídos automaticamente às vozes.
            </p>
          </div>

          {segments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  downloadTranscriptFile({
                    format: 'txt',
                    meetingTitle: meetingTitle || 'reuniao',
                    segments,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>TXT</span>
              </button>
              <button
                type="button"
                disabled={!canExportTimed}
                title={
                  canExportTimed
                    ? 'Exportar legendas SRT com timestamps confiáveis'
                    : 'Indisponível: não há timestamps confiáveis registrados'
                }
                onClick={() =>
                  downloadTranscriptFile({
                    format: 'srt',
                    meetingTitle: meetingTitle || 'reuniao',
                    segments,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>SRT</span>
              </button>
              <button
                type="button"
                disabled={!canExportTimed}
                title={
                  canExportTimed
                    ? 'Exportar legendas WebVTT com timestamps confiáveis'
                    : 'Indisponível: não há timestamps confiáveis registrados'
                }
                onClick={() =>
                  downloadTranscriptFile({
                    format: 'vtt',
                    meetingTitle: meetingTitle || 'reuniao',
                    segments,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>VTT</span>
              </button>
            </div>
          )}
        </div>

        {segments.length === 0 ? (
          <p className="border-t border-[#252832] pt-4 text-xs text-[#707587]">
            Nenhum segmento transcrito ainda. Selecione um ou mais arquivos acima e clique em &ldquo;Transcrever fila&rdquo;.
          </p>
        ) : (
          <ul className="divide-y divide-[#252832] border-t border-[#252832]">
            {segments.map((seg) => {
              const sourceName = seg.sourceFileId
                ? fileNameById.get(seg.sourceFileId)
                : undefined;
              const canSeek =
                Boolean(seg.sourceFileId && queue.some((q) => q.id === seg.sourceFileId)) &&
                typeof seg.fileStartMs === 'number' &&
                !seg.isGap;
              const isEditing = editingSegId === seg.id;

              return (
                <li key={seg.id} className="py-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#707587]">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {seg.speakerLabel ? (
                        <span className="font-sans font-medium text-[#E4E6EE]">
                          {seg.speakerLabel}
                        </span>
                      ) : seg.isGap ? (
                        <span className="font-sans font-medium text-[#FBBF24]">Lacuna</span>
                      ) : (
                        <span className="font-sans text-[#707587]">Falante não identificado</span>
                      )}
                      {sourceName && (
                        <>
                          <span>·</span>
                          <span className="truncate max-w-[200px]">{sourceName}</span>
                        </>
                      )}
                      {seg.hasReliableTimestamps && typeof seg.fileStartMs === 'number' && (
                        <>
                          <span>·</span>
                          <span>
                            Arquivo {formatMsClock(seg.fileStartMs)}
                            {typeof seg.fileEndMs === 'number'
                              ? `–${formatMsClock(seg.fileEndMs)}`
                              : ''}
                          </span>
                        </>
                      )}
                      {seg.hasReliableTimestamps &&
                        typeof seg.startMs === 'number' &&
                        seg.startMs !== seg.fileStartMs && (
                          <>
                            <span>·</span>
                            <span>
                              Reunião {formatMsClock(seg.startMs)}
                              {typeof seg.endMs === 'number'
                                ? `–${formatMsClock(seg.endMs)}`
                                : ''}
                            </span>
                          </>
                        )}
                      {seg.isInaudible && (
                        <>
                          <span>·</span>
                          <span className="text-[#FBBF24]">contém trecho inaudível</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-1 font-sans">
                      {canSeek && (
                        <button
                          type="button"
                          onClick={() => handleSeekSegment(seg)}
                          className="inline-flex items-center gap-1 rounded border border-[#2B2F3C] bg-[#13151A] px-2 py-0.5 text-[11px] text-[#818CF8] hover:border-[#6366F1] transition-colors"
                        >
                          <Play className="h-2.5 w-2.5" />
                          <span>Ouvir trecho</span>
                        </button>
                      )}
                      {!isEditing && (
                        <button
                          type="button"
                          onClick={() => beginEdit(seg)}
                          aria-label="Editar segmento"
                          className="p-1 text-[#707587] hover:text-[#F1F2F6] transition-colors"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteSegment(seg.id)}
                        aria-label="Remover segmento"
                        className="p-1 text-[#707587] hover:text-[#F87171] transition-colors"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="space-y-2 pt-1">
                      <input
                        type="text"
                        value={editSpeaker}
                        onChange={(e) => setEditSpeaker(e.target.value)}
                        placeholder="Identificação manual do falante (opcional)"
                        className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-1.5 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
                      />
                      <textarea
                        rows={3}
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1] resize-y"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingSegId(null)}
                          className="rounded-md border border-[#323746] px-2.5 py-1 text-xs text-[#A1A6B5] hover:text-[#F1F2F6]"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={() => commitEdit(seg.id)}
                          className="inline-flex items-center gap-1 rounded-md bg-[#6366F1] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#5255E5]"
                        >
                          <Check className="h-3 w-3" />
                          <span>Salvar</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p
                      className={`text-sm leading-relaxed whitespace-pre-wrap ${
                        seg.isGap ? 'text-[#FDE68A] text-xs font-mono' : 'text-[#E4E6EE]'
                      }`}
                    >
                      {seg.text}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <RecordedUploadConsentDialog
        open={consentOpen}
        providerDisplayName={selectedProviderMeta.displayName}
        providerVendor={selectedProviderMeta.vendor}
        model={selectedProviderMeta.model}
        selfHosted={selectedProviderMeta.selfHosted}
        languageLabel={
          settings.recordedAutoDetectLanguage
            ? 'Detecção automática (prioridade pt-BR)'
            : 'Português do Brasil (pt-BR)'
        }
        fileCount={targetFilesForConsent.length}
        totalSizeBytes={targetFilesForConsent.reduce((acc, f) => acc + f.sizeBytes, 0)}
        hasVideoFiles={targetFilesForConsent.some((f) => f.isVideo)}
        retainLocallyCount={targetFilesForConsent.filter((f) => f.retainLocally).length}
        onCancel={() => setConsentOpen(false)}
        onConfirm={() => {
          setConsentOpen(false);
          void runProcessing(pendingRunMode);
        }}
      />
    </div>
  );
}
