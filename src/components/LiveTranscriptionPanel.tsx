import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Mic,
  MonitorSpeaker,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  MEETING_STATUS_LABELS,
  type MeetingStatus,
  type ProviderSettings,
} from '../models/entities';
import {
  getProviderMetadata,
  PROVIDER_STATUS_LABELS,
  type AnyTranscriptionProviderId,
  type ITranscriptionProvider,
  type NormalizedTranscriptSegment,
  type ProviderRealStatus,
  type TranscriptGap,
  type TranscriptionProviderId,
  type TranscriptionProviderStatusDTO,
} from '../models/transcription';
import {
  formatDurationClock,
  formatTimePtBr,
  generateId,
  statusColorClass,
} from '../models/formatters';
import {
  startTransientAudioCapture,
  type ActiveAudioCapture,
  type AudioSourceMode,
} from '../services/transcription/audioCapture';
import { createTranscriptionProvider } from '../services/transcription/factory';
import { AudioConsentDialog } from './AudioConsentDialog';
import { ErrorBanner, UnimplementedNotice } from './SharedUI';

export interface PanelParticipantOption {
  id: string;
  name: string;
}

export interface PanelTranscriptSegment {
  id: string;
  participantId: string | null;
  speakerLabel: string;
  startedAtSeconds: number | null;
  text: string;
  source: 'manual' | 'live_transcription' | 'recorded_import';
  status: 'partial' | 'final';
  provider: AnyTranscriptionProviderId;
  startMs?: number;
  endMs?: number;
  speakerId?: string;
  createdAt?: string;
}

interface LiveTranscriptionPanelProps {
  meetingId: string;
  settings: ProviderSettings;
  transcriptionProviders: TranscriptionProviderStatusDTO[];
  participants: PanelParticipantOption[];
  sessionStatus: MeetingStatus;
  elapsedSeconds: number;
  segments: PanelTranscriptSegment[];
  onSessionStatusChange: (nextStatus: MeetingStatus) => void | Promise<void>;
  onResetTimer?: () => void;
  onAddFinalSegment: (segment: PanelTranscriptSegment) => void | Promise<void>;
  onUpdateSegment: (
    id: string,
    updates: { text: string; speakerLabel: string }
  ) => void | Promise<void>;
  onDeleteSegment: (id: string) => void | Promise<void>;
  onOpenSettings: () => void;
  compact?: boolean;
  highlightedSegmentId?: string | null;
}

const SOURCE_OPTIONS: Array<{
  id: AudioSourceMode;
  label: string;
  shortLabel: string;
}> = [
  { id: 'manual', label: 'Somente manual', shortLabel: 'Manual' },
  { id: 'mic', label: 'Microfone', shortLabel: 'Microfone' },
  { id: 'tab', label: 'Aba compartilhada', shortLabel: 'Aba' },
  { id: 'both', label: 'Microfone + Aba', shortLabel: 'Mic + Aba' },
];

export function LiveTranscriptionPanel({
  meetingId,
  settings,
  transcriptionProviders,
  participants,
  sessionStatus,
  elapsedSeconds,
  segments,
  onSessionStatusChange,
  onResetTimer,
  onAddFinalSegment,
  onUpdateSegment,
  onDeleteSegment,
  onOpenSettings,
  compact = false,
  highlightedSegmentId = null,
}: LiveTranscriptionPanelProps) {
  const [audioSource, setAudioSource] = useState<AudioSourceMode>('manual');
  const [consentOpen, setConsentOpen] = useState(false);

  const [isCapturingAudio, setIsCapturingAudio] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [processorLabel, setProcessorLabel] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [liveStatus, setLiveStatus] = useState<ProviderRealStatus | null>(null);
  const [liveStatusDetail, setLiveStatusDetail] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [lockedProviderId, setLockedProviderId] = useState<TranscriptionProviderId | null>(null);
  const [groqSegmentSec, setGroqSegmentSec] = useState<number>(8);

  const [partialSegment, setPartialSegment] = useState<NormalizedTranscriptSegment | null>(null);
  const [gaps, setGaps] = useState<TranscriptGap[]>([]);
  const pauseGapRef = useRef<TranscriptGap | null>(null);

  // Manual entry
  const [segParticipantId, setSegParticipantId] = useState('');
  const [segSpeaker, setSegSpeaker] = useState('');
  const [segText, setSegText] = useState('');

  // Inline segment edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editSpeaker, setEditSpeaker] = useState('');

  // Mutable refs for audio callback safety
  const providerRef = useRef<ITranscriptionProvider | null>(null);
  const captureRef = useRef<ActiveAudioCapture | null>(null);
  const isPausedRef = useRef(false);
  const committedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    committedIdsRef.current = new Set(segments.map((s) => s.id));
  }, [segments]);

  const effectiveProviderId = lockedProviderId ?? settings.transcriptionProvider;
  const activeProviderMeta = getProviderMetadata(effectiveProviderId);
  const activeProviderInfo = transcriptionProviders.find(
    (p) => p.id === effectiveProviderId
  );
  const pendingProviderChange =
    lockedProviderId !== null && lockedProviderId !== settings.transcriptionProvider;
  const displayedProviderStatus: ProviderRealStatus =
    liveStatus ?? activeProviderInfo?.status ?? 'not_configured';

  const languageLabel =
    activeProviderMeta.supportsAutoDetect && settings.autoDetectLanguage
      ? 'Detecção automática (fallback pt-BR)'
      : 'Português do Brasil (pt-BR)';

  // Mapeia speakerId confiável retornado pelo provedor -> "Falante 1", "Falante 2"...
  // Nunca atribui nomes de participantes automaticamente.
  const diarizationMap = useMemo(() => {
    const map = new Map<string, string>();
    let index = 1;
    for (const seg of segments) {
      if (seg.speakerId && !map.has(seg.speakerId)) {
        map.set(seg.speakerId, `Falante ${index++}`);
      }
    }
    return map;
  }, [segments]);

  const upsertGap = (gap: TranscriptGap) => {
    setGaps((prev) => {
      const idx = prev.findIndex((item) => item.id === gap.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = gap;
        return copy;
      }
      return [...prev, gap];
    });
  };

  const releaseResources = async (waitForFinals: boolean) => {
    isPausedRef.current = true;
    setAudioLevel(0);

    // 1. Primeiro interrompe a captura de áudio (tracks + AudioContext + Worklet)
    if (captureRef.current) {
      await captureRef.current.stop();
      captureRef.current = null;
    }

    // 2. Finaliza o provedor aguardando resultados finais quando solicitado
    if (providerRef.current) {
      if (waitForFinals) {
        setIsFinalizing(true);
      }
      try {
        await providerRef.current.stop();
      } finally {
        providerRef.current = null;
        setIsFinalizing(false);
      }
    }

    setIsCapturingAudio(false);
    setLockedProviderId(null);
    setProcessorLabel(null);
    setPartialSegment(null);
  };

  useEffect(() => {
    return () => {
      void releaseResources(false);
    };
  }, []);

  const startLiveAudioSession = async (source: Exclude<AudioSourceMode, 'manual'>) => {
    setLiveError(null);
    setIsStarting(true);

    try {
      const authorizedProviderId = settings.transcriptionProvider;
      const authorizedMeta = getProviderMetadata(authorizedProviderId);
      setLockedProviderId(authorizedProviderId);
      const provider = createTranscriptionProvider(authorizedProviderId);
      providerRef.current = provider;

      provider.onStatusChange?.((st, detail) => {
        setLiveStatus(st);
        setLiveStatusDetail(detail ?? null);
      });

      provider.onError((err) => {
        setLiveError(err.message);
        if (err.code === 'quota_exceeded') {
          void releaseResources(false).then(() => onSessionStatusChange('paused'));
        }
      });

      provider.onGap?.((gap) => {
        upsertGap(gap);
      });

      provider.onResult((normalized) => {
        if (normalized.status === 'partial') {
          setPartialSegment(normalized);
          return;
        }
        setPartialSegment(null);
        if (committedIdsRef.current.has(normalized.id)) {
          return;
        }
        committedIdsRef.current.add(normalized.id);

        const nowIso = new Date().toISOString();
        void onAddFinalSegment({
          id: normalized.id,
          participantId: null,
          // Nunca atribui nome automaticamente; speakerId confiável é exibido como Falante 1/2
          speakerLabel: '',
          startedAtSeconds:
            typeof normalized.startMs === 'number'
              ? Math.floor(normalized.startMs / 1000)
              : null,
          text: normalized.text,
          source: 'live_transcription',
          status: 'final',
          provider: normalized.provider,
          ...(typeof normalized.startMs === 'number' ? { startMs: normalized.startMs } : {}),
          ...(typeof normalized.endMs === 'number' ? { endMs: normalized.endMs } : {}),
          ...(normalized.speakerId ? { speakerId: normalized.speakerId } : {}),
          createdAt: nowIso,
        });
      });

      // Abre sessão no servidor antes de capturar faixas do navegador
      await provider.start({
        meetingId,
        language: 'pt-BR',
        autoDetectLanguage: authorizedMeta.supportsAutoDetect
          ? settings.autoDetectLanguage
          : false,
        ...(authorizedMeta.mode === 'batch_chunked'
          ? { segmentDurationSec: groqSegmentSec }
          : {}),
      });

      isPausedRef.current = false;
      const capture = await startTransientAudioCapture(source, {
        onPcm16Chunk: (base64Pcm16k) => {
          if (!isPausedRef.current) {
            providerRef.current?.sendAudio(base64Pcm16k, 16000);
          }
        },
        onLevel: (rms) => {
          setAudioLevel(isPausedRef.current ? 0 : rms);
        },
        onTrackEnded: (endedSource, reason) => {
          upsertGap({
            id: generateId(),
            reason: 'track_ended',
            startedAt: new Date().toISOString(),
            message: `${reason} Os segmentos finais anteriores foram preservados.`,
          });
          setLiveError(
            `${reason} ${endedSource === 'tab' ? 'Você pode encerrar ou reiniciar compartilhando a aba novamente.' : ''}`
          );
          if (source !== 'both') {
            isPausedRef.current = true;
            providerRef.current?.pause();
            setAudioLevel(0);
            void onSessionStatusChange('paused');
          }
        },
      });

      captureRef.current = capture;
      setIsCapturingAudio(true);
      setProcessorLabel(
        capture.processorType === 'audioworklet' ? 'AudioWorklet 16kHz' : 'ScriptProcessor 16kHz'
      );
      await onSessionStatusChange('in_progress');
    } catch (err) {
      await releaseResources(false);
      setLiveError(
        err instanceof Error
          ? err.message
          : 'Não foi possível iniciar a captura e transcrição ao vivo.'
      );
    } finally {
      setIsStarting(false);
    }
  };

  const handleClickStart = () => {
    setLiveError(null);
    if (audioSource === 'manual') {
      void onSessionStatusChange('in_progress');
      return;
    }
    // Exige consentimento explícito antes de qualquer captura/transmissão
    setConsentOpen(true);
  };

  const handlePause = async () => {
    isPausedRef.current = true;
    setAudioLevel(0);
    if (providerRef.current) {
      providerRef.current.pause();
      const gap: TranscriptGap = {
        id: generateId(),
        reason: 'pause',
        startedAt: new Date().toISOString(),
        message: 'Captura pausada: envio de áudio interrompido temporariamente.',
      };
      pauseGapRef.current = gap;
      upsertGap(gap);
    }
    await onSessionStatusChange('paused');
  };

  const handleResume = async () => {
    isPausedRef.current = false;
    if (providerRef.current) {
      providerRef.current.resume();
      if (pauseGapRef.current) {
        upsertGap({
          ...pauseGapRef.current,
          endedAt: new Date().toISOString(),
          message: 'Captura retomada após pausa (lacuna no intervalo).',
        });
        pauseGapRef.current = null;
      }
    }
    await onSessionStatusChange('in_progress');
  };

  const handleEnd = async () => {
    if (pauseGapRef.current) {
      upsertGap({
        ...pauseGapRef.current,
        endedAt: new Date().toISOString(),
        message: 'Sessão encerrada enquanto estava pausada.',
      });
      pauseGapRef.current = null;
    }
    await releaseResources(Boolean(providerRef.current));
    await onSessionStatusChange('completed');
  };

  const handleReset = async () => {
    await releaseResources(false);
    setLiveError(null);
    setLiveStatus(null);
    setLiveStatusDetail(null);
    setGaps([]);
    pauseGapRef.current = null;
    onResetTimer?.();
    await onSessionStatusChange('draft');
  };

  const handleAddManualSegment = async () => {
    const clean = segText.trim();
    if (!clean) return;
    const linked = participants.find((p) => p.id === segParticipantId);
    const id = generateId();
    committedIdsRef.current.add(id);
    await onAddFinalSegment({
      id,
      participantId: linked ? linked.id : null,
      speakerLabel: linked ? linked.name : segSpeaker.trim(),
      startedAtSeconds: elapsedSeconds,
      text: clean,
      source: 'manual',
      status: 'final',
      provider: 'manual',
      createdAt: new Date().toISOString(),
    });
    setSegText('');
  };

  const beginEdit = (seg: PanelTranscriptSegment) => {
    setEditingId(seg.id);
    setEditText(seg.text);
    setEditSpeaker(seg.speakerLabel);
  };

  const commitEdit = async () => {
    if (!editingId || !editText.trim()) return;
    await onUpdateSegment(editingId, {
      text: editText.trim(),
      speakerLabel: editSpeaker.trim(),
    });
    setEditingId(null);
    setEditText('');
    setEditSpeaker('');
  };

  const isRunningOrPaused = sessionStatus === 'in_progress' || sessionStatus === 'paused';
  const levelPercent = Math.round(audioLevel * 100);
  const inIframe = typeof window !== 'undefined' && window.self !== window.top;

  return (
    <div className="space-y-4">
      {/* Cabeçalho do painel */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#F1F2F6]">Painel de transcrição</h2>
          <p className="mt-0.5 text-xs text-[#707587]">
            Provedor:{' '}
            <span className="font-mono text-[#E4E6EE]">{activeProviderMeta.model}</span> ·{' '}
            <span>{PROVIDER_STATUS_LABELS[displayedProviderStatus]}</span>
            {activeProviderMeta.mode === 'batch_chunked' && (
              <>
                {' '}·{' '}
                <span className="text-[#FBBF24]">
                  Modo por segmentos ({groqSegmentSec}s — não streaming nativo)
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {!isCapturingAudio && activeProviderMeta.mode === 'batch_chunked' && (
            <label className="flex items-center gap-1.5 text-xs text-[#A1A6B5]">
              <span>Segmento</span>
              <select
                value={groqSegmentSec}
                onChange={(e) => setGroqSegmentSec(Number(e.target.value))}
                className="rounded border border-[#323746] bg-[#13151A] px-2 py-1 text-xs text-[#F1F2F6]"
                aria-label="Duração de cada segmento WAV enviado ao Groq"
              >
                <option value={5}>5s</option>
                <option value={6}>6s</option>
                <option value={8}>8s</option>
                <option value={10}>10s</option>
              </select>
            </label>
          )}
          <button
            type="button"
            disabled={isCapturingAudio}
            title={
              isCapturingAudio
                ? 'Encerre a sessão atual para trocar de fornecedor com nova autorização.'
                : 'Configurar provedores de IA e transcrição'
            }
            onClick={onOpenSettings}
            className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
          >
            Configurar IA
          </button>
          <span
            className={`text-xs font-medium whitespace-nowrap ${statusColorClass(sessionStatus)}`}
          >
            {isFinalizing ? 'Finalizando...' : MEETING_STATUS_LABELS[sessionStatus]}
          </span>
        </div>
      </div>

      {pendingProviderChange && (
        <div className="rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/8 px-3.5 py-2.5 text-xs text-[#FDE68A]">
          Sessão atual bloqueada em <span className="font-mono">{activeProviderMeta.model}</span>. A troca para{' '}
          <span className="font-mono">{getProviderMetadata(settings.transcriptionProvider).model}</span>{' '}
          só será aplicada ao encerrar esta sessão e iniciar uma nova com autorização explícita.
        </div>
      )}

      {/* Seleção de fonte de áudio */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-[#A1A6B5]">Fonte de entrada</p>
        <div
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-lg bg-[#13151A] border border-[#252832] p-1"
          role="radiogroup"
          aria-label="Fonte de áudio da transcrição"
        >
          {SOURCE_OPTIONS.map((opt) => {
            const active = audioSource === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isRunningOrPaused || isStarting || isFinalizing}
                onClick={() => {
                  setAudioSource(opt.id);
                  setLiveError(null);
                }}
                className={`px-2.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                  active
                    ? 'bg-[#6366F1] text-white'
                    : 'text-[#A1A6B5] hover:text-[#F1F2F6] hover:bg-[#1C1F26]'
                }`}
              >
                {compact ? opt.shortLabel : opt.label}
              </button>
            );
          })}
        </div>
        {audioSource !== 'manual' && (
          <p className="text-[11px] text-[#707587] leading-relaxed">
            {audioSource === 'tab' &&
              'Compartilhe a aba marcando "Compartilhar áudio da aba". Nenhuma imagem da tela é enviada.'}
            {audioSource === 'mic' &&
              'Captura transitória do microfone em PCM 16kHz (sem gravar áudio bruto).'}
            {audioSource === 'both' &&
              'Combina microfone e áudio da aba via Web Audio API com cancelamento de eco e compressor (sem vídeo).'}
            {inIframe && ' Se o preview bloquear permissões, teste fora do preview em HTTPS.'}
          </p>
        )}
      </div>

      {/* Cronômetro + indicador real de captura + nível real de áudio */}
      <div className="rounded-lg border border-[#252832] bg-[#13151A] p-4 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-xs text-[#707587]">Tempo da sessão</p>
            <p className="mt-0.5 font-mono text-2xl font-medium tabular-nums text-[#F1F2F6]">
              {formatDurationClock(elapsedSeconds)}
            </p>
          </div>

          <div className="text-right">
            {isCapturingAudio ? (
              <div className="inline-flex items-center gap-2 text-xs font-medium">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${
                    sessionStatus === 'in_progress'
                      ? 'bg-[#34D399]'
                      : 'bg-[#FBBF24]'
                  }`}
                />
                <span
                  className={
                    sessionStatus === 'in_progress' ? 'text-[#34D399]' : 'text-[#FBBF24]'
                  }
                >
                  {sessionStatus === 'in_progress'
                    ? 'Capturando áudio ao vivo'
                    : 'Envio de áudio pausado'}
                </span>
              </div>
            ) : (
              <span className="text-xs text-[#707587]">
                {isFinalizing
                  ? 'Aguardando resultados finais...'
                  : 'Sem captura de áudio ativa'}
              </span>
            )}
            {processorLabel && (
              <p className="mt-0.5 font-mono text-[11px] text-[#707587] flex items-center justify-end gap-1">
                {audioSource === 'tab' || audioSource === 'both' ? (
                  <MonitorSpeaker className="h-3 w-3" />
                ) : (
                  <Mic className="h-3 w-3" />
                )}
                <span>{processorLabel}</span>
              </p>
            )}
            {onResetTimer && (sessionStatus === 'paused' || sessionStatus === 'completed') && !isFinalizing && (
              <button
                type="button"
                onClick={() => void handleReset()}
                className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[#A1A6B5] hover:text-[#F1F2F6]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Zerar</span>
              </button>
            )}
          </div>
        </div>

        {/* Barra de nível real de áudio (RMS) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-[#707587]">
            <span>Nível de áudio (RMS real)</span>
            <span className="font-mono tabular-nums">{levelPercent}%</span>
          </div>
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-[#1C1F26]"
            role="meter"
            aria-label="Nível real de áudio"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={levelPercent}
          >
            <div
              className={`h-full transition-transform duration-75 origin-left ${
                levelPercent > 85
                  ? 'bg-[#F87171]'
                  : levelPercent > 60
                    ? 'bg-[#FBBF24]'
                    : 'bg-[#6366F1]'
              }`}
              style={{ transform: `scaleX(${Math.max(0, Math.min(1, audioLevel))})` }}
            />
          </div>
        </div>

        {liveStatusDetail && isCapturingAudio && (
          <p className="text-[11px] text-[#A1A6B5] truncate">{liveStatusDetail}</p>
        )}
      </div>

      {liveError && <ErrorBanner message={liveError} onDismiss={() => setLiveError(null)} />}

      {/* Controles da sessão */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <button
          type="button"
          disabled={sessionStatus === 'in_progress' || sessionStatus === 'paused' || isStarting || isFinalizing}
          onClick={handleClickStart}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-3 py-2.5 min-h-[40px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          <Play className="h-3.5 w-3.5" />
          <span>{isStarting ? 'Conectando...' : 'Iniciar'}</span>
        </button>

        <button
          type="button"
          disabled={sessionStatus !== 'in_progress' || isFinalizing}
          onClick={() => void handlePause()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-2.5 min-h-[40px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          <Pause className="h-3.5 w-3.5" />
          <span>Pausar</span>
        </button>

        <button
          type="button"
          disabled={sessionStatus !== 'paused' || isFinalizing}
          onClick={() => void handleResume()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-2.5 min-h-[40px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          <Play className="h-3.5 w-3.5" />
          <span>Retomar</span>
        </button>

        <button
          type="button"
          disabled={sessionStatus === 'draft' || sessionStatus === 'completed' || isFinalizing}
          onClick={() => void handleEnd()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3 py-2.5 min-h-[40px] text-xs font-medium text-[#FECACA] hover:bg-[#F87171]/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          <Square className="h-3.5 w-3.5" />
          <span>{isFinalizing ? 'Finalizando...' : 'Encerrar'}</span>
        </button>
      </div>

      {!activeProviderMeta.implemented && audioSource !== 'manual' && (
        <UnimplementedNotice
          title={`${activeProviderMeta.displayName} está indisponível`}
          description="Este adaptador ainda não foi testado e não haverá troca automática de fornecedor. Selecione Gemini Live (gemini-3.5-transcribe-live) em Configurações > IA e Transcrição ou use o modo manual."
        />
      )}

      {/* Sinalização explícita de lacunas */}
      {gaps.length > 0 && (
        <div className="rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/[0.06] px-3.5 py-2.5 space-y-1.5">
          <p className="flex items-center gap-1.5 text-xs font-medium text-[#FDE68A]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              {gaps.length}{' '}
              {gaps.length === 1 ? 'lacuna sinalizada na sessão' : 'lacunas sinalizadas na sessão'}
            </span>
          </p>
          <ul className="space-y-1 text-[11px] text-[#E4E6EE]">
            {gaps.map((gap) => (
              <li key={gap.id} className="leading-snug">
                <span className="font-mono tabular-nums text-[#FDE68A]">
                  {formatTimePtBr(gap.startedAt)}
                  {gap.endedAt ? `–${formatTimePtBr(gap.endedAt)}` : ''}
                </span>{' '}
                · {gap.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Segmento parcial temporário (não duplicado nos finais) */}
      {partialSegment && (
        <div className="rounded-lg border border-[#6366F1]/35 bg-[#6366F1]/[0.07] px-3.5 py-2.5">
          <p className="text-[11px] font-medium text-[#818CF8]">
            Parcial temporário · {partialSegment.provider}
          </p>
          <p className="mt-1 text-xs sm:text-sm text-[#E4E6EE] italic leading-relaxed break-words">
            {partialSegment.text}
          </p>
        </div>
      )}

      {/* Entrada manual de segmento */}
      <div className="space-y-2.5 border-t border-[#252832] pt-4">
        <p className="text-xs font-medium text-[#A1A6B5]">
          Registrar segmento manual ({formatDurationClock(elapsedSeconds)})
        </p>

        {participants.length > 0 && (
          <select
            value={segParticipantId}
            onChange={(e) => {
              setSegParticipantId(e.target.value);
              if (e.target.value) setSegSpeaker('');
            }}
            aria-label="Selecionar participante falante"
            className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
          >
            <option value="">Informar rótulo de falante manualmente</option>
            {participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}

        {!segParticipantId && (
          <input
            type="text"
            value={segSpeaker}
            onChange={(e) => setSegSpeaker(e.target.value)}
            placeholder="Falante (opcional — nunca preenchido automaticamente)"
            aria-label="Rótulo do falante"
            className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
          />
        )}

        <textarea
          rows={2}
          value={segText}
          onChange={(e) => setSegText(e.target.value)}
          placeholder="Digite um trecho ou decisão..."
          aria-label="Texto do segmento manual"
          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] resize-y"
        />

        <button
          type="button"
          disabled={!segText.trim()}
          onClick={() => void handleAddManualSegment()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3.5 py-2 min-h-[38px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-40 transition-colors"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Adicionar segmento</span>
        </button>
      </div>

      {/* Lista de segmentos finais persistidos com edição */}
      <div className="border-t border-[#252832] pt-4">
        <div className="flex items-center justify-between text-xs text-[#707587] mb-2">
          <span>Segmentos finais</span>
          <span className="font-mono tabular-nums">{segments.length}</span>
        </div>

        {segments.length === 0 ? (
          <p className="text-xs text-[#707587] py-5 text-center">
            Nenhum segmento final registrado ainda.
          </p>
        ) : (
          <ul
            className={`${
              compact ? 'max-h-72 overflow-y-auto pr-1' : ''
            } divide-y divide-[#252832]`}
          >
            {segments.map((seg, idx) => {
              const isEditing = editingId === seg.id;
              const isHighlighted = highlightedSegmentId === seg.id;
              const timeText =
                typeof seg.startMs === 'number'
                  ? formatDurationClock(Math.floor(seg.startMs / 1000))
                  : typeof seg.startedAtSeconds === 'number'
                    ? formatDurationClock(seg.startedAtSeconds)
                    : seg.createdAt
                      ? formatTimePtBr(seg.createdAt)
                      : null;

              // Apenas usa "Falante 1/2" quando existe speakerId confiável do provedor
              const speakerText = seg.speakerLabel
                ? seg.speakerLabel
                : seg.speakerId
                  ? diarizationMap.get(seg.speakerId) ?? 'Falante não identificado'
                  : 'Falante não identificado';

              return (
                <li
                  key={seg.id}
                  id={`segment-${seg.id}`}
                  className={`py-3 transition-colors ${
                    isHighlighted
                      ? 'rounded-lg bg-[#6366F1]/12 ring-1 ring-[#6366F1] px-2.5 -mx-2.5'
                      : ''
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-2 rounded-lg border border-[#323746] bg-[#13151A] p-3">
                      <input
                        type="text"
                        value={editSpeaker}
                        onChange={(e) => setEditSpeaker(e.target.value)}
                        placeholder="Rótulo do falante (opcional)"
                        aria-label="Editar rótulo do falante"
                        className="w-full rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#F1F2F6]"
                      />
                      <textarea
                        rows={2}
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        aria-label="Editar texto do segmento"
                        className="w-full rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs sm:text-sm text-[#F1F2F6]"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#323746] px-2.5 py-1 text-xs text-[#A1A6B5] hover:text-[#F1F2F6]"
                        >
                          <X className="h-3 w-3" />
                          <span>Cancelar</span>
                        </button>
                        <button
                          type="button"
                          disabled={!editText.trim()}
                          onClick={() => void commitEdit()}
                          className="inline-flex items-center gap-1 rounded-md bg-[#6366F1] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40"
                        >
                          <Check className="h-3 w-3" />
                          <span>Salvar</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs text-[#818CF8] font-medium flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-mono text-[11px] tabular-nums text-[#707587]">
                            #{idx + 1}
                          </span>
                          {timeText && (
                            <span className="font-mono tabular-nums text-[#707587]">
                              {timeText}
                            </span>
                          )}
                          <span>{speakerText}</span>
                          <span className="text-[#707587] font-normal">
                            · final · {seg.provider === 'manual' ? 'manual' : seg.provider}
                          </span>
                        </p>
                        <p className="mt-1 text-xs sm:text-sm text-[#E4E6EE] leading-relaxed break-words">
                          {seg.text}
                        </p>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => beginEdit(seg)}
                          aria-label="Editar segmento"
                          className="p-1.5 text-[#707587] hover:text-[#F1F2F6]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteSegment(seg.id)}
                          aria-label="Remover segmento"
                          className="p-1.5 text-[#707587] hover:text-[#F87171]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {audioSource !== 'manual' && (
        <AudioConsentDialog
          open={consentOpen}
          provider={activeProviderMeta}
          audioSource={audioSource}
          languageLabel={languageLabel}
          onConfirm={() => {
            setConsentOpen(false);
            void startLiveAudioSession(audioSource);
          }}
          onCancel={() => setConsentOpen(false)}
        />
      )}
    </div>
  );
}
