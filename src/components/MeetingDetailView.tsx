import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  ExternalLink,
  HardDrive,
  Play,
  Plus,
  Save,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import {
  ACTION_PRIORITY_LABELS,
  ACTION_STATUS_LABELS,
  MEETING_IMPORT_STATUS_LABELS,
  MEETING_STATUS_LABELS,
  MODALITY_LABELS,
  RECORDING_STATUS_LABELS,
  type ActionItemPriority,
  type ActionItemStatus,
  type AppDatabaseSnapshot,
  type Meeting,
  type MeetingModality,
  type MeetingStatus,
  type RuntimeCapabilities,
  type TranscriptSegment,
} from '../models/entities';
import {
  createEmptyStructuredMinutes,
  type MinutesSuggestedTask,
  type StructuredMinutesDocument,
} from '../models/minutes';
import type {
  RecordedProviderStatusDTO,
  RecordedRuntimeLimitsDTO,
  TranscriptionProviderStatusDTO,
} from '../models/transcription';
import {
  formatDatePtBr,
  formatDateTimePtBr,
  formatDurationClock,
  formatFileSize,
  isOverdueDate,
  isSafeHttpUrl,
  statusColorClass,
  toLocalDateTimeInputValue,
} from '../models/formatters';
import { requestStructuredMinutesDraft } from '../services/apiClient';
import {
  createActionItemIdempotent,
  deleteMeetingDerivedData,
  getRetainedAudioBlob,
  removeActionItem,
  removeParticipant,
  removeRecordingFileMetadata,
  removeRetainedAudioBlob,
  removeTranscriptSegment,
  saveActionItem,
  saveMeeting,
  saveMeetingMinutes,
  saveParticipant,
  saveRecordingFileMetadata,
  saveRetainedAudioBlob,
  saveTranscriptSegment,
  type DeleteMeetingDerivedOptions,
} from '../services/repositories';
import { purgeEmbeddingsForMeeting } from '../services/meetingRetrieval';
import {
  downloadTranscriptFile,
  formatMsClock,
  hasReliableTimestampsForExport,
} from '../services/transcriptExport';
import {
  DeleteDerivedDataDialog,
  type DerivedDeletionPreset,
} from './DeleteDerivedDataDialog';
import { LiveTranscriptionPanel } from './LiveTranscriptionPanel';
import { MeetingSummaryTab } from './MeetingSummaryTab';
import { MinutesExportPreviewModal } from './MinutesExportPreviewModal';
import {
  RecordedImportPanel,
  type RecordedImportChangePayload,
} from './RecordedImportPanel';
import { ConfirmDialog, ErrorBanner } from './SharedUI';
import { StructuredMinutesEditor } from './StructuredMinutesEditor';

type DetailTab = 'overview' | 'transcript' | 'summary' | 'minutes' | 'actions';

interface MeetingDetailViewProps {
  meeting: Meeting;
  snapshot: AppDatabaseSnapshot;
  capabilities: RuntimeCapabilities | null;
  transcriptionProviders: TranscriptionProviderStatusDTO[];
  recordedProviders: RecordedProviderStatusDTO[];
  recordedLimits: RecordedRuntimeLimitsDTO | null;
  initialTab?: DetailTab;
  initialSegmentId?: string | null;
  onBack: () => void;
  onDeleteMeeting: (meetingId: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
  onOpenInChat: (meetingId: string) => void;
  onOpenSettings: () => void;
}

export function MeetingDetailView({
  meeting,
  snapshot,
  capabilities,
  transcriptionProviders,
  recordedProviders,
  recordedLimits,
  initialTab,
  initialSegmentId,
  onBack,
  onDeleteMeeting,
  onRefresh,
  onNotify,
  onOpenInChat,
  onOpenSettings,
}: MeetingDetailViewProps) {
  const [tab, setTab] = useState<DetailTab>(
    initialSegmentId ? 'transcript' : initialTab ?? 'overview'
  );
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [derivedDeletePreset, setDerivedDeletePreset] =
    useState<DerivedDeletionPreset | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // Dados editáveis da reunião
  const [title, setTitle] = useState(meeting.title);
  const [objective, setObjective] = useState(meeting.objective);
  const [modality, setModality] = useState<MeetingModality>(meeting.modality);
  const [status, setStatus] = useState<MeetingStatus>(meeting.status);
  const [scheduledAt, setScheduledAt] = useState(() =>
    toLocalDateTimeInputValue(new Date(meeting.scheduledAt))
  );
  const [locationOrLink, setLocationOrLink] = useState(meeting.locationOrLink);
  const [notes, setNotes] = useState(meeting.notes);
  const [agendaItems, setAgendaItems] = useState<string[]>(meeting.agendaItems);
  const [newAgenda, setNewAgenda] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(meeting.elapsedSeconds);
  const [savingMeeting, setSavingMeeting] = useState(false);

  // Participantes
  const participants = snapshot.participants.filter((p) => p.meetingId === meeting.id);
  const [pName, setPName] = useState('');
  const [pEmail, setPEmail] = useState('');
  const [pRole, setPRole] = useState('');
  const [pOrg, setPOrg] = useState(false);

  // Arquivos gravados e reprodução local (opt-in retido ou re-seleção temporária)
  const files = snapshot.recordingFiles
    .filter((f) => f.meetingId === meeting.id)
    .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
  const [playbackUrls, setPlaybackUrls] = useState<Record<string, string>>({});
  const playbackUrlsRef = useRef<Record<string, string>>({});
  playbackUrlsRef.current = playbackUrls;
  const audioElRefs = useRef<Map<string, HTMLAudioElement>>(new Map());
  const [showImportDrawer, setShowImportDrawer] = useState(false);

  // Transcrição
  const segments = snapshot.transcriptSegments.filter((s) => s.meetingId === meeting.id);

  // Revoga ObjectURLs ao desmontar
  useEffect(() => {
    return () => {
      for (const url of Object.values(playbackUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  const handleLoadRetainedAudio = async (fileId: string) => {
    if (playbackUrls[fileId]) return;
    try {
      const record = await getRetainedAudioBlob(fileId);
      if (!record) {
        onNotify(
          'Áudio bruto não está retido localmente. Re-selecione o arquivo para ouvir.',
          'info'
        );
        return;
      }
      const url = URL.createObjectURL(record.blob);
      setPlaybackUrls((prev) => ({ ...prev, [fileId]: url }));
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Erro ao carregar áudio retido localmente.'
      );
    }
  };

  const handleRemoveRetainedAudio = async (fileId: string) => {
    try {
      await removeRetainedAudioBlob(fileId);
      const existingUrl = playbackUrls[fileId];
      if (existingUrl) {
        URL.revokeObjectURL(existingUrl);
        setPlaybackUrls((prev) => {
          const next = { ...prev };
          delete next[fileId];
          return next;
        });
      }
      const meta = files.find((f) => f.id === fileId);
      if (meta) {
        await saveRecordingFileMetadata({ ...meta, retainedLocally: false });
      }
      await onRefresh();
      onNotify('Cópia local de áudio bruto excluída do navegador.', 'info');
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Erro ao excluir cópia local do áudio.'
      );
    }
  };

  const handleTemporaryReattachFile = (fileId: string, file: File) => {
    const prevUrl = playbackUrls[fileId];
    if (prevUrl) URL.revokeObjectURL(prevUrl);
    const url = URL.createObjectURL(file);
    setPlaybackUrls((prev) => ({ ...prev, [fileId]: url }));
  };

  const handleSeekSavedSegment = async (seg: TranscriptSegment) => {
    if (!seg.sourceFileId || typeof seg.fileStartMs !== 'number') return;
    const fileId = seg.sourceFileId;
    if (!playbackUrlsRef.current[fileId]) {
      const record = await getRetainedAudioBlob(fileId).catch(() => undefined);
      if (!record) {
        onNotify(
          'Para ouvir este trecho, carregue novamente o arquivo de origem na lista ao lado (áudio bruto não foi retido por padrão).',
          'info'
        );
        return;
      }
      const url = URL.createObjectURL(record.blob);
      setPlaybackUrls((prev) => ({ ...prev, [fileId]: url }));
    }
    window.setTimeout(() => {
      const audioEl = audioElRefs.current.get(fileId);
      if (!audioEl) return;
      audioEl.currentTime = Math.max(0, seg.fileStartMs! / 1000);
      void audioEl.play().catch(() => {});
      audioEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
  };

  const handleImportedBatchState = useCallback(
    async (payload: RecordedImportChangePayload) => {
      for (const f of payload.files) {
        await saveRecordingFileMetadata(f);
      }
      for (const b of payload.retainedBlobs) {
        await saveRetainedAudioBlob({
          id: b.id,
          meetingId: meeting.id,
          fileName: b.fileName,
          mimeType: b.mimeType,
          sizeBytes: b.sizeBytes,
          blob: b.blob,
        });
      }
      if (payload.importStatus !== 'none' && payload.importStatus !== meeting.importStatus) {
        await saveMeeting({
          ...meeting,
          importStatus: payload.importStatus,
        });
      }
      await onRefresh();
    },
    [meeting, onRefresh]
  );

  // Índices e segmentos finais para geração de ata e navegação cruzada
  const segmentsById = useMemo(() => {
    const map = new Map<string, { segment: TranscriptSegment; index: number }>();
    segments.forEach((segment, index) => {
      map.set(segment.id, { segment, index });
    });
    return map;
  }, [segments]);

  const finalSegments = useMemo(
    () => segments.filter((s) => s.status === 'final'),
    [segments]
  );

  const [highlightedSegmentId, setHighlightedSegmentId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const handleJumpToSegment = useCallback((segmentId: string) => {
    setTab('transcript');
    setHighlightedSegmentId(segmentId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    window.setTimeout(() => {
      const el = document.getElementById(`segment-${segmentId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedSegmentId(null);
    }, 3500);
  }, []);

  useEffect(() => {
    if (initialSegmentId) {
      handleJumpToSegment(initialSegmentId);
    }
  }, [initialSegmentId, handleJumpToSegment]);

  // Ata estruturada
  const existingMinutes = snapshot.meetingMinutes.find((m) => m.meetingId === meeting.id);
  const [minutesDoc, setMinutesDoc] = useState<StructuredMinutesDocument>(() => {
    if (existingMinutes?.structured) {
      return existingMinutes.structured;
    }
    return createEmptyStructuredMinutes({
      title: meeting.title,
      scheduledAtIso: meeting.scheduledAt,
      elapsedSeconds: meeting.elapsedSeconds,
      modalityLabel: MODALITY_LABELS[meeting.modality],
      locationOrLink: meeting.locationOrLink,
      objective: meeting.objective,
      agendaItems: meeting.agendaItems,
      confirmedParticipants: participants.map((p) => ({
        name: p.name,
        role: p.role.trim() || null,
        isOrganizer: p.isOrganizer,
      })),
      legacySummary: existingMinutes?.summary,
      legacyDecisions: existingMinutes?.decisions,
      legacyNextSteps: existingMinutes?.nextSteps,
      legacyFinalized: existingMinutes?.finalized,
    });
  });
  const [minSource, setMinSource] = useState<'manual' | 'ai_assisted'>(
    existingMinutes?.source ?? 'manual'
  );
  const [minModel, setMinModel] = useState<string | null>(existingMinutes?.modelUsed ?? null);
  const [minutesDirty, setMinutesDirty] = useState(false);
  const [revertedFromApproved, setRevertedFromApproved] = useState(false);
  const [savingMinutes, setSavingMinutes] = useState(false);
  const [generatingMinutes, setGeneratingMinutes] = useState(false);
  const [chunkedBatches, setChunkedBatches] = useState<number | undefined>(
    existingMinutes?.chunkedBatches
  );
  const [validationWarnings, setValidationWarnings] = useState<string[]>(
    existingMinutes?.validationWarnings ?? []
  );
  const [generatedFromSegmentCount, setGeneratedFromSegmentCount] = useState<number | undefined>(
    existingMinutes?.generatedFromSegmentCount
  );

  // Ações
  const actions = snapshot.actionItems.filter((a) => a.meetingId === meeting.id);
  const [actTitle, setActTitle] = useState('');
  const [actDesc, setActDesc] = useState('');
  const [actParticipantId, setActParticipantId] = useState('');
  const [actAssigneeName, setActAssigneeName] = useState('');
  const [actDueDate, setActDueDate] = useState('');
  const [actPriority, setActPriority] = useState<ActionItemPriority>('medium');

  useEffect(() => {
    if (status !== 'in_progress') return;
    const id = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [status]);

  const handleSaveMeeting = async (overrideStatus?: MeetingStatus) => {
    if (!title.trim()) {
      setLocalError('O título da reunião não pode ficar vazio.');
      return;
    }
    const parsedDate = new Date(scheduledAt);
    if (Number.isNaN(parsedDate.getTime())) {
      setLocalError('Data e hora inválidas.');
      return;
    }
    setLocalError(null);
    setSavingMeeting(true);
    try {
      const nextStatus = overrideStatus ?? status;
      await saveMeeting({
        ...meeting,
        title: title.trim(),
        objective: objective.trim(),
        modality,
        status: nextStatus,
        scheduledAt: parsedDate.toISOString(),
        locationOrLink: locationOrLink.trim(),
        notes: notes.trim(),
        agendaItems,
        elapsedSeconds,
      });
      if (overrideStatus) setStatus(overrideStatus);
      await onRefresh();
      onNotify('Reunião atualizada no IndexedDB.', 'success');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao atualizar reunião.');
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleAddParticipant = async () => {
    if (!pName.trim()) return;
    try {
      await saveParticipant({
        meetingId: meeting.id,
        name: pName.trim(),
        email: pEmail.trim(),
        role: pRole.trim(),
        isOrganizer: pOrg,
      });
      setPName('');
      setPEmail('');
      setPRole('');
      setPOrg(false);
      await onRefresh();
      onNotify('Participante adicionado.', 'success');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao salvar participante.');
    }
  };



  const handleUpdateSegment = async (
    id: string,
    updates: { text: string; speakerLabel: string }
  ) => {
    const existing = segments.find((s) => s.id === id);
    if (!existing) return;
    try {
      await saveTranscriptSegment({
        ...existing,
        text: updates.text,
        speakerLabel: updates.speakerLabel,
      });
      await onRefresh();
      onNotify('Segmento atualizado.', 'success');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao editar segmento.');
    }
  };

  const handleChangeMinutesDoc = useCallback(
    (updater: (prev: StructuredMinutesDocument) => StructuredMinutesDocument) => {
      let didRevert = false;
      setMinutesDoc((prev) => {
        const updated = updater(prev);
        if (prev.approval.status === 'approved') {
          didRevert = true;
          return {
            ...updated,
            approval: {
              status: 'draft',
              approvedBy: prev.approval.approvedBy,
              approvedAt: null,
              note: prev.approval.note,
              revisionCount: prev.approval.revisionCount + 1,
            },
          };
        }
        return updated;
      });
      setMinutesDirty(true);
      if (didRevert) {
        setRevertedFromApproved(true);
        onNotify(
          'Ata alterada após aprovação — status revertido automaticamente para Minuta.',
          'info'
        );
      }
    },
    [onNotify]
  );

  const persistMinutesDocument = async (
    docToSave: StructuredMinutesDocument,
    opts?: {
      source?: 'manual' | 'ai_assisted';
      modelUsed?: string | null;
      chunked?: number;
      warnings?: string[];
      segmentCount?: number;
    }
  ) => {
    await saveMeetingMinutes({
      id: existingMinutes?.id,
      createdAt: existingMinutes?.createdAt,
      meetingId: meeting.id,
      summary: docToSave.executiveSummary,
      decisions: docToSave.decisions.map((d) => d.description).filter(Boolean),
      nextSteps: docToSave.referrals.map((r) => r.description).filter(Boolean),
      source: opts?.source ?? minSource,
      modelUsed: opts?.modelUsed !== undefined ? opts.modelUsed : minModel,
      finalized: docToSave.approval.status === 'approved',
      structured: docToSave,
      generatedFromSegmentCount: opts?.segmentCount ?? generatedFromSegmentCount,
      chunkedBatches: opts?.chunked ?? chunkedBatches,
      validationWarnings: opts?.warnings ?? validationWarnings,
    });
    await onRefresh();
  };

  const handleSaveMinutes = async () => {
    setLocalError(null);
    setSavingMinutes(true);
    try {
      await persistMinutesDocument(minutesDoc);
      setMinutesDirty(false);
      onNotify(
        minutesDoc.approval.status === 'approved'
          ? 'Ata aprovada salva com sucesso.'
          : 'Minuta da ata salva com sucesso.',
        'success'
      );
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao salvar ata.');
    } finally {
      setSavingMinutes(false);
    }
  };

  const handleApproveMinutes = async (approvedBy: string, note: string) => {
    setLocalError(null);
    setSavingMinutes(true);
    try {
      const approvedDoc: StructuredMinutesDocument = {
        ...minutesDoc,
        approval: {
          status: 'approved',
          approvedBy: approvedBy.trim(),
          approvedAt: new Date().toISOString(),
          note: note.trim() || null,
          revisionCount: minutesDoc.approval.revisionCount,
        },
      };
      setMinutesDoc(approvedDoc);
      await persistMinutesDocument(approvedDoc);
      setMinutesDirty(false);
      setRevertedFromApproved(false);
      onNotify('Ata aprovada explicitamente e registrada como versão final.', 'success');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao aprovar ata.');
    } finally {
      setSavingMinutes(false);
    }
  };

  const handleGenerateMinutesWithAi = async () => {
    if (finalSegments.length === 0) {
      setLocalError(
        'Não há segmentos finais para gerar a ata. Registre ou transcreva pelo menos um trecho final.'
      );
      return;
    }
    setLocalError(null);
    setGeneratingMinutes(true);
    try {
      const dt = new Date(scheduledAt || meeting.scheduledAt);
      const validDt = !Number.isNaN(dt.getTime());
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const referenceDateIso = validDt
        ? `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
        : null;
      const startTime = validDt ? `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}` : null;
      const endTime =
        validDt && elapsedSeconds > 0
          ? (() => {
              const endDt = new Date(dt.getTime() + elapsedSeconds * 1000);
              return `${pad2(endDt.getHours())}:${pad2(endDt.getMinutes())}`;
            })()
          : null;

      const fileNameById = new Map<string, string>();
      files.forEach((f) => fileNameById.set(f.id, f.fileName));

      const result = await requestStructuredMinutesDraft({
        model: snapshot.providerSettings.textModel,
        metadata: {
          meetingId: meeting.id,
          title: title.trim() || meeting.title,
          scheduledAtIso: validDt ? dt.toISOString() : meeting.scheduledAt,
          referenceDateIso,
          startTime,
          endTime,
          elapsedSeconds,
          modalityLabel: MODALITY_LABELS[modality],
          locationOrLink: locationOrLink.trim() || null,
          objective: objective.trim() || null,
          agendaItems,
          notes: notes.trim() || null,
          importStatus: meeting.importStatus ?? 'none',
          confirmedParticipants: participants.map((p) => ({
            name: p.name,
            role: p.role.trim() || null,
            isOrganizer: p.isOrganizer,
          })),
        },
        finalSegments: finalSegments.map((seg) => ({
          id: seg.id,
          speakerLabel: seg.speakerLabel || (seg.isGap ? 'Lacuna' : 'Falante não identificado'),
          text: seg.text,
          startMs: typeof seg.startMs === 'number' ? seg.startMs : null,
          endMs: typeof seg.endMs === 'number' ? seg.endMs : null,
          startedAtSeconds:
            typeof seg.startedAtSeconds === 'number' ? seg.startedAtSeconds : null,
          sourceFileName: seg.sourceFileId ? (fileNameById.get(seg.sourceFileId) ?? null) : null,
          isGap: Boolean(seg.isGap),
          isInaudible: Boolean(seg.isInaudible),
        })),
      });

      const wasApproved = minutesDoc.approval.status === 'approved';
      const nextRevision = existingMinutes?.structured
        ? minutesDoc.approval.revisionCount + 1
        : 1;
      const draftDoc: StructuredMinutesDocument = {
        ...result.structured,
        approval: {
          status: 'draft',
          approvedBy: null,
          approvedAt: null,
          note: null,
          revisionCount: nextRevision,
        },
      };

      setMinutesDoc(draftDoc);
      setMinSource('ai_assisted');
      setMinModel(result.model);
      setChunkedBatches(result.chunkedProcessing.used ? result.chunkedProcessing.batches : 1);
      setValidationWarnings(result.validationWarnings);
      setGeneratedFromSegmentCount(result.segmentCountUsed);
      setMinutesDirty(true);
      if (wasApproved) setRevertedFromApproved(true);

      onNotify(
        result.chunkedProcessing.used
          ? `Minuta estruturada em ${result.chunkedProcessing.batches} partes (${result.segmentCountUsed} segmentos finais). Revise, salve e aprove manualmente.`
          : `Minuta estruturada a partir de ${result.segmentCountUsed} segmentos finais. Revise, salve e aprove manualmente.`,
        'info'
      );
      if (tab !== 'minutes' && tab !== 'summary') {
        setTab('minutes');
      }
    } catch (err) {
      setLocalError(
        `${
          err instanceof Error
            ? err.message
            : 'Não foi possível gerar rascunho da ata no servidor.'
        } Sua transcrição e a ata anterior foram preservadas integralmente.`
      );
    } finally {
      setGeneratingMinutes(false);
    }
  };

  const handleAddSuggestedTaskToPlan = async (task: MinutesSuggestedTask) => {
    setLocalError(null);
    try {
      const normalizedOwner = (task.assigneeName ?? '').trim().toLowerCase();
      const matchedParticipant = normalizedOwner
        ? participants.find((p) => p.name.trim().toLowerCase() === normalizedOwner)
        : undefined;

      const descriptionParts: string[] = [];
      if (task.description) descriptionParts.push(task.description);
      if (task.dueDateExpression && !task.dueDateIso) {
        descriptionParts.push(`Prazo citado na reunião (relativo): "${task.dueDateExpression}".`);
      } else if (task.dueDateExpression && task.dueDateIso) {
        descriptionParts.push(`Expressão original do prazo: "${task.dueDateExpression}".`);
      }

      const result = await createActionItemIdempotent({
        meetingId: meeting.id,
        sourceActionId: task.id,
        assigneeParticipantId: matchedParticipant ? matchedParticipant.id : null,
        assigneeName: matchedParticipant
          ? matchedParticipant.name
          : task.assigneeName && task.assigneeName.toLowerCase() !== 'a definir'
            ? task.assigneeName
            : '',
        title: task.title.trim() || 'Tarefa sem título',
        description: descriptionParts.join(' '),
        dueDate: task.dueDateIso ?? null,
        dueDateExpression: task.dueDateExpression ?? null,
        priority: task.priority ?? 'medium',
        status: 'open',
        sourceSegmentIds: task.sourceSegmentIds,
      });

      const updatedDoc: StructuredMinutesDocument = {
        ...minutesDoc,
        suggestedTasks: minutesDoc.suggestedTasks.map((t) =>
          t.id === task.id ? { ...t, addedToActionPlan: true } : t
        ),
      };
      setMinutesDoc(updatedDoc);
      if (existingMinutes) {
        await persistMinutesDocument(updatedDoc);
      } else {
        await onRefresh();
      }
      onNotify(
        result.duplicate
          ? `Tarefa "${task.title}" já estava registrada no Plano de ação (duplicação evitada).`
          : `Tarefa "${task.title}" adicionada ao Plano de ação.`,
        result.duplicate ? 'info' : 'success'
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Erro ao enviar tarefa ao Plano de ação.'
      );
    }
  };

  const handleAddAction = async () => {
    if (!actTitle.trim()) return;
    const linked = participants.find((p) => p.id === actParticipantId);
    try {
      await saveActionItem({
        meetingId: meeting.id,
        assigneeParticipantId: linked ? linked.id : null,
        assigneeName: linked ? linked.name : actAssigneeName.trim(),
        title: actTitle.trim(),
        description: actDesc.trim(),
        dueDate: actDueDate || null,
        priority: actPriority,
        status: 'open',
      });
      setActTitle('');
      setActDesc('');
      setActParticipantId('');
      setActAssigneeName('');
      setActDueDate('');
      setActPriority('medium');
      await onRefresh();
      onNotify('Item de ação criado.', 'success');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao criar item de ação.');
    }
  };

  const handleChangeActionStatus = async (actionId: string, nextStatus: ActionItemStatus) => {
    const item = actions.find((a) => a.id === actionId);
    if (!item) return;
    try {
      await saveActionItem({ ...item, status: nextStatus });
      await onRefresh();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao atualizar status da ação.');
    }
  };

  const handleConfirmDeleteDerived = async (options: DeleteMeetingDerivedOptions) => {
    setLocalError(null);
    try {
      const res = await deleteMeetingDerivedData(meeting.id, options);
      if (options.deleteTranscript) {
        purgeEmbeddingsForMeeting(meeting.id);
      }
      if (options.deleteMinutes) {
        setMinutesDoc(
          createEmptyStructuredMinutes({
            title: meeting.title,
            scheduledAtIso: meeting.scheduledAt,
            elapsedSeconds: meeting.elapsedSeconds,
            modalityLabel: MODALITY_LABELS[meeting.modality],
            locationOrLink: meeting.locationOrLink || '',
            objective: meeting.objective || '',
            agendaItems: meeting.agendaItems,
            confirmedParticipants: participants.map((p) => ({
              name: p.name,
              role: p.role || null,
              isOrganizer: p.isOrganizer,
            })),
          })
        );
        setMinutesDirty(false);
        setRevertedFromApproved(false);
        setValidationWarnings([]);
        setChunkedBatches(undefined);
        setMinSource('manual');
        setMinModel(null);
      }
      if (options.deleteRecordings) {
        for (const url of Object.values(playbackUrlsRef.current)) {
          URL.revokeObjectURL(url);
        }
        setPlaybackUrls({});
      }
      setDerivedDeletePreset(null);
      await onRefresh();

      const parts: string[] = [];
      if (res.deletedSegments > 0) parts.push(`${res.deletedSegments} segmento(s)`);
      if (res.deletedMinutes > 0) parts.push('ata estruturada');
      if (res.deletedFiles > 0) parts.push(`${res.deletedFiles} arquivo(s)`);
      if (res.deletedActions > 0) parts.push(`${res.deletedActions} tarefa(s)`);
      const preservedNote =
        res.deletedActions === 0 && actions.length > 0
          ? ` (${actions.length} tarefa(s) cadastrada(s) preservada(s))`
          : '';
      onNotify(
        parts.length > 0
          ? `Removido(s): ${parts.join(', ')}${preservedNote}.`
          : 'Nenhum registro foi removido.',
        'info'
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Erro ao excluir dados derivados da reunião.'
      );
    }
  };

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1A6B5] hover:text-[#F1F2F6] transition-colors mb-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Voltar ao histórico</span>
          </button>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F1F2F6] break-words">
            {meeting.title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A1A6B5]">
            <span>{MODALITY_LABELS[meeting.modality]}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatDateTimePtBr(meeting.scheduledAt)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatDurationClock(elapsedSeconds)}</span>
            <span aria-hidden="true">·</span>
            <span className={`font-medium ${statusColorClass(status)}`}>
              {MEETING_STATUS_LABELS[status]}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExportPreviewOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#16181D] px-3 py-2 min-h-[40px] text-xs font-medium text-[#E4E6EE] hover:border-[#6366F1] hover:bg-[#1C1F26] transition-colors whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Exportar ata</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenInChat(meeting.id)}
            className="rounded-lg border border-[#323746] bg-[#16181D] px-3.5 py-2 min-h-[40px] text-xs font-medium text-[#F1F2F6] hover:bg-[#1C1F26] transition-colors whitespace-nowrap"
          >
            Consultar no Chat
          </button>
          {(segments.length > 0 || Boolean(existingMinutes) || files.length > 0) && (
            <button
              type="button"
              onClick={() => setDerivedDeletePreset('all_derived')}
              className="rounded-lg border border-[#323746] bg-[#16181D] px-3 py-2 min-h-[40px] text-xs font-medium text-[#A1A6B5] hover:border-[#F87171]/50 hover:text-[#FECACA] transition-colors whitespace-nowrap"
            >
              Limpar dados
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2 min-h-[40px] text-xs font-medium text-[#FECACA] hover:bg-[#F87171]/20 transition-colors whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Excluir reunião</span>
          </button>
        </div>
      </div>

      {localError && <ErrorBanner message={localError} onDismiss={() => setLocalError(null)} />}

      {/* Abas interativas */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#252832] pb-px" role="tablist">
        {(
          [
            { id: 'overview', label: `Geral (${participants.length})` },
            { id: 'transcript', label: `Transcrição (${segments.length})` },
            { id: 'summary', label: 'Resumo' },
            {
              id: 'minutes',
              label:
                minutesDoc.approval.status === 'approved'
                  ? 'Ata (aprovada)'
                  : existingMinutes || minutesDirty
                    ? 'Ata (minuta)'
                    : 'Ata',
            },
            { id: 'actions', label: `Plano de ação (${actions.length})` },
          ] as Array<{ id: DetailTab; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              tab === item.id
                ? 'border-[#6366F1] text-[#F1F2F6]'
                : 'border-transparent text-[#A1A6B5] hover:text-[#F1F2F6]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#F1F2F6]">Editar reunião</h2>
              <button
                type="button"
                disabled={savingMeeting}
                onClick={() => void handleSaveMeeting()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 py-2 min-h-[38px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingMeeting ? 'Salvando...' : 'Salvar alterações'}</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#A1A6B5]">Título</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#A1A6B5]">Objetivo</label>
              <textarea
                rows={2}
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#A1A6B5]">Modalidade</label>
                <select
                  value={modality}
                  onChange={(e) => setModality(e.target.value as MeetingModality)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  <option value="in_person">Presencial</option>
                  <option value="online">Online</option>
                  <option value="recording_import">Importação de gravação</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#A1A6B5]">Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as MeetingStatus)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  <option value="draft">Rascunho</option>
                  <option value="in_progress">Em andamento</option>
                  <option value="paused">Pausada</option>
                  <option value="completed">Encerrada</option>
                  <option value="cancelled">Cancelada</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#A1A6B5]">Data e hora</label>
                <input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#A1A6B5]">Local ou link</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={locationOrLink}
                  onChange={(e) => setLocationOrLink(e.target.value)}
                  className="flex-1 rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
                {isSafeHttpUrl(locationOrLink) && (
                  <a
                    href={locationOrLink.trim()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-2 text-xs text-[#818CF8] hover:text-[#A5B4FC] whitespace-nowrap"
                  >
                    <span>Abrir</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#A1A6B5]">Pauta</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newAgenda}
                  onChange={(e) => setNewAgenda(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (newAgenda.trim()) {
                        setAgendaItems((prev) => [...prev, newAgenda.trim()]);
                        setNewAgenda('');
                      }
                    }
                  }}
                  placeholder="Novo tópico da pauta"
                  className="flex-1 rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (newAgenda.trim()) {
                      setAgendaItems((prev) => [...prev, newAgenda.trim()]);
                      setNewAgenda('');
                    }
                  }}
                  className="rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-2 text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] whitespace-nowrap"
                >
                  Adicionar
                </button>
              </div>
              {agendaItems.length > 0 && (
                <ol className="divide-y divide-[#252832] border-t border-[#252832]">
                  {agendaItems.map((item, idx) => (
                    <li key={`${item}-${idx}`} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="text-[#E4E6EE]">
                        <span className="font-mono text-xs text-[#707587] mr-2 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {item}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setAgendaItems((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remover tópico ${item}`}
                        className="p-1 text-[#707587] hover:text-[#F87171]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#A1A6B5]">Notas gerais</label>
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <h2 className="text-base font-semibold text-[#F1F2F6]">Participantes vinculados</h2>

            <div className="space-y-2.5">
              <input
                type="text"
                value={pName}
                onChange={(e) => setPName(e.target.value)}
                placeholder="Nome completo"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="email"
                  value={pEmail}
                  onChange={(e) => setPEmail(e.target.value)}
                  placeholder="E-mail"
                  className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
                <input
                  type="text"
                  value={pRole}
                  onChange={(e) => setPRole(e.target.value)}
                  placeholder="Cargo / papel"
                  className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-[#A1A6B5] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pOrg}
                    onChange={(e) => setPOrg(e.target.checked)}
                    className="h-4 w-4 rounded accent-[#6366F1]"
                  />
                  <span>Organizador</span>
                </label>
                <button
                  type="button"
                  disabled={!pName.trim()}
                  onClick={() => void handleAddParticipant()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-2 text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-40 whitespace-nowrap"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>Adicionar</span>
                </button>
              </div>
            </div>

            {participants.length === 0 ? (
              <p className="border-t border-[#252832] pt-4 text-xs text-[#707587]">
                Nenhum participante vinculado a esta reunião.
              </p>
            ) : (
              <ul className="divide-y divide-[#252832] border-t border-[#252832]">
                {participants.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-[#F1F2F6] truncate">{p.name}</p>
                      <p className="text-xs text-[#707587] truncate">
                        {[p.role, p.email, p.isOrganizer ? 'Organizador' : '']
                          .filter(Boolean)
                          .join(' · ') || 'Sem detalhes'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await removeParticipant(p.id);
                        await onRefresh();
                      }}
                      aria-label={`Remover ${p.name}`}
                      className="p-1.5 text-[#707587] hover:text-[#F87171] shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'transcript' && (
        <div className="space-y-6">
          {meeting.importStatus === 'partial' && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/8 p-4 text-xs text-[#FDE68A]">
              <AlertTriangle className="h-4 w-4 text-[#FBBF24] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-[#F1F2F6]">
                  {MEETING_IMPORT_STATUS_LABELS.partial}
                </p>
                <p className="mt-0.5 text-[#D1D5DB]">
                  Esta reunião contém arquivos ou blocos com falha/cancelamento. Os segmentos concluídos foram preservados e as lacunas estão marcadas.
                </p>
              </div>
            </div>
          )}

          {/* Barra de exportação (TXT sempre; SRT/VTT somente com timestamps confiáveis) */}
          {segments.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#252832] bg-[#16181D] px-5 py-3">
              <p className="text-xs text-[#A1A6B5] font-mono tabular-nums">
                {segments.length} {segments.length === 1 ? 'segmento' : 'segmentos'} ·{' '}
                {hasReliableTimestampsForExport(segments)
                  ? 'timestamps de bloco confiáveis (SRT/VTT habilitados)'
                  : 'sem timestamps confiáveis para SRT/VTT'}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    downloadTranscriptFile({
                      format: 'txt',
                      meetingTitle: meeting.title,
                      segments,
                      files,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>TXT</span>
                </button>
                <button
                  type="button"
                  disabled={!hasReliableTimestampsForExport(segments)}
                  title={
                    hasReliableTimestampsForExport(segments)
                      ? 'Exportar legendas SRT'
                      : 'Indisponível sem timestamps confiáveis'
                  }
                  onClick={() =>
                    downloadTranscriptFile({
                      format: 'srt',
                      meetingTitle: meeting.title,
                      segments,
                      files,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>SRT</span>
                </button>
                <button
                  type="button"
                  disabled={!hasReliableTimestampsForExport(segments)}
                  title={
                    hasReliableTimestampsForExport(segments)
                      ? 'Exportar legendas WebVTT'
                      : 'Indisponível sem timestamps confiáveis'
                  }
                  onClick={() =>
                    downloadTranscriptFile({
                      format: 'vtt',
                      meetingTitle: meeting.title,
                      segments,
                      files,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>VTT</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDerivedDeletePreset('transcript')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-2.5 py-1.5 text-xs font-medium text-[#FECACA] hover:bg-[#F87171]/20 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Limpar transcrição</span>
                </button>
              </div>
            </div>
          )}

          {showImportDrawer && (
            <RecordedImportPanel
              meetingId={meeting.id}
              meetingTitle={meeting.title}
              settings={snapshot.providerSettings}
              recordedProviders={recordedProviders}
              recordedLimits={recordedLimits}
              segments={segments}
              onUpsertSegment={async (seg) => {
                await saveTranscriptSegment(seg);
                await onRefresh();
              }}
              onUpdateSegment={async (id, updates) => {
                const existing = segments.find((s) => s.id === id);
                if (!existing) return;
                await saveTranscriptSegment({
                  ...existing,
                  ...(updates.text !== undefined ? { text: updates.text } : {}),
                  ...(updates.speakerLabel !== undefined
                    ? { speakerLabel: updates.speakerLabel }
                    : {}),
                });
                await onRefresh();
              }}
              onDeleteSegment={async (id) => {
                await removeTranscriptSegment(id);
                await onRefresh();
              }}
              onStateChange={(payload) => {
                if (payload.files.length > 0) {
                  void handleImportedBatchState(payload);
                }
              }}
              onOpenSettings={onOpenSettings}
            />
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
              {meeting.modality === 'recording_import' ? (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-[#F1F2F6]">
                      Transcrição importada
                    </h2>
                    <p className="mt-0.5 text-xs text-[#707587]">
                      Modalidade de gravação importada (sem captura de microfone). Nomes nunca são atribuídos automaticamente às vozes.
                    </p>
                  </div>
                  {segments.length === 0 ? (
                    <p className="border-t border-[#252832] pt-4 text-xs text-[#707587]">
                      Nenhum segmento transcrito ainda. Clique em &ldquo;Importar gravações&rdquo; ao lado para processar arquivos.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[#252832] border-t border-[#252832]">
                      {segments.map((seg, idx) => {
                        const fileName = seg.sourceFileId
                          ? files.find((f) => f.id === seg.sourceFileId)?.fileName
                          : undefined;
                        const isHighlighted = highlightedSegmentId === seg.id;
                        return (
                          <li
                            key={seg.id}
                            id={`segment-${seg.id}`}
                            className={`py-3 space-y-1.5 transition-colors ${
                              isHighlighted
                                ? 'rounded-lg bg-[#6366F1]/12 ring-1 ring-[#6366F1] px-2.5 -mx-2.5'
                                : ''
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#707587]">
                              <div className="flex flex-wrap items-center gap-x-2">
                                <span className="text-[#707587]">#{idx + 1}</span>
                                <span className="font-sans font-medium text-[#E4E6EE]">
                                  {seg.speakerLabel ||
                                    (seg.isGap ? 'Lacuna' : 'Falante não identificado')}
                                </span>
                                {fileName && (
                                  <>
                                    <span>·</span>
                                    <span className="truncate max-w-[180px]">{fileName}</span>
                                  </>
                                )}
                                {seg.hasReliableTimestamps &&
                                  typeof seg.fileStartMs === 'number' && (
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
                              </div>
                              <div className="flex items-center gap-1.5 font-sans">
                                {seg.sourceFileId &&
                                  typeof seg.fileStartMs === 'number' &&
                                  !seg.isGap && (
                                    <button
                                      type="button"
                                      onClick={() => void handleSeekSavedSegment(seg)}
                                      className="inline-flex items-center gap-1 rounded border border-[#2B2F3C] bg-[#13151A] px-2 py-0.5 text-[11px] text-[#818CF8] hover:border-[#6366F1]"
                                    >
                                      <Play className="h-2.5 w-2.5" />
                                      <span>Ouvir trecho</span>
                                    </button>
                                  )}
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await removeTranscriptSegment(seg.id);
                                    await onRefresh();
                                  }}
                                  aria-label="Remover segmento"
                                  className="p-1 text-[#707587] hover:text-[#F87171]"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            <p
                              className={`text-sm leading-relaxed whitespace-pre-wrap ${
                                seg.isGap
                                  ? 'text-[#FDE68A] text-xs font-mono'
                                  : 'text-[#E4E6EE]'
                              }`}
                            >
                              {seg.text}
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : (
                <LiveTranscriptionPanel
                  meetingId={meeting.id}
                  settings={snapshot.providerSettings}
                  transcriptionProviders={transcriptionProviders}
                  participants={participants.map((p) => ({ id: p.id, name: p.name }))}
                  sessionStatus={status}
                  elapsedSeconds={elapsedSeconds}
                  segments={segments}
                  onSessionStatusChange={(next) => handleSaveMeeting(next)}
                  onAddFinalSegment={async (seg) => {
                    try {
                      await saveTranscriptSegment({
                        id: seg.id,
                        meetingId: meeting.id,
                        participantId: seg.participantId,
                        speakerLabel: seg.speakerLabel,
                        startedAtSeconds: seg.startedAtSeconds,
                        text: seg.text,
                        source: seg.source,
                        status: 'final',
                        provider: seg.provider,
                        ...(typeof seg.startMs === 'number' ? { startMs: seg.startMs } : {}),
                        ...(typeof seg.endMs === 'number' ? { endMs: seg.endMs } : {}),
                        ...(seg.speakerId ? { speakerId: seg.speakerId } : {}),
                        createdAt: seg.createdAt,
                      });
                      await onRefresh();
                    } catch (err) {
                      setLocalError(
                        err instanceof Error ? err.message : 'Erro ao persistir segmento.'
                      );
                    }
                  }}
                  onUpdateSegment={handleUpdateSegment}
                  onDeleteSegment={async (id) => {
                    await removeTranscriptSegment(id);
                    await onRefresh();
                  }}
                  onOpenSettings={onOpenSettings}
                  highlightedSegmentId={highlightedSegmentId}
                />
              )}
            </div>

            <div className="lg:col-span-5 rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-[#F1F2F6]">
                  Arquivos gravados
                </h2>
                <button
                  type="button"
                  onClick={() => setShowImportDrawer((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/12 px-3 py-1.5 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/22 whitespace-nowrap"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{showImportDrawer ? 'Ocultar importador' : 'Importar gravações'}</span>
                </button>
              </div>
              <p className="text-xs text-[#707587] leading-relaxed">
                Por padrão, apenas metadados e segmentos transcritos são mantidos no navegador. Áudios com retenção local opcional podem ser ouvidos ou excluídos individualmente abaixo.
              </p>
              {files.length === 0 ? (
                <p className="border-t border-[#252832] pt-4 text-xs text-[#707587]">
                  Nenhum arquivo vinculado.
                </p>
              ) : (
                <ul className="divide-y divide-[#252832] border-t border-[#252832]">
                  {files.map((file) => {
                    const url = playbackUrls[file.id];
                    return (
                      <li key={file.id} className="py-3 space-y-2 text-sm">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-[#F1F2F6] truncate">{file.fileName}</p>
                            <p className="text-xs text-[#707587] font-mono tabular-nums truncate">
                              {formatFileSize(file.sizeBytes)}
                              {file.durationSeconds !== null
                                ? ` · ${formatMsClock(file.durationSeconds * 1000)}`
                                : ''}{' '}
                              · {RECORDING_STATUS_LABELS[file.status] ?? file.status}
                            </p>
                            {typeof file.chunksTotal === 'number' && file.chunksTotal > 1 && (
                              <p className="text-[11px] text-[#A1A6B5] font-mono tabular-nums">
                                {file.chunksCompleted ?? 0}/{file.chunksTotal} blocos concluídos
                              </p>
                            )}
                            {file.retainedLocally && (
                              <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-[#34D399]">
                                <HardDrive className="h-3 w-3" />
                                <span>Cópia local retida (opt-in)</span>
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              if (url) URL.revokeObjectURL(url);
                              await removeRecordingFileMetadata(file.id);
                              await onRefresh();
                            }}
                            aria-label={`Remover ${file.fileName}`}
                            className="p-1.5 text-[#707587] hover:text-[#F87171] shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {file.retainedLocally && !url && (
                            <button
                              type="button"
                              onClick={() => void handleLoadRetainedAudio(file.id)}
                              className="rounded border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1 text-[11px] text-[#E4E6EE] hover:border-[#6366F1]"
                            >
                              Carregar player local
                            </button>
                          )}
                          {file.retainedLocally && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveRetainedAudio(file.id)}
                              className="rounded border border-[#F87171]/35 bg-[#F87171]/8 px-2.5 py-1 text-[11px] text-[#FCA5A5] hover:bg-[#F87171]/15"
                            >
                              Excluir áudio local
                            </button>
                          )}
                          {!file.retainedLocally && !url && (
                            <label className="rounded border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1 text-[11px] text-[#A1A6B5] hover:text-[#F1F2F6] hover:border-[#6366F1] cursor-pointer">
                              <span>Selecionar arquivo para ouvir</span>
                              <input
                                type="file"
                                accept="audio/*,video/*"
                                className="sr-only"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) handleTemporaryReattachFile(file.id, f);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          )}
                        </div>

                        {url && (
                          <audio
                            ref={(el) => {
                              if (el) audioElRefs.current.set(file.id, el);
                              else audioElRefs.current.delete(file.id);
                            }}
                            controls
                            preload="metadata"
                            src={url}
                            className="w-full h-9"
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'summary' && (
        <MeetingSummaryTab
          document={existingMinutes || minutesDirty ? minutesDoc : null}
          hasSavedMinutes={Boolean(existingMinutes)}
          finalSegmentCount={finalSegments.length}
          segmentsById={segmentsById}
          modelUsed={minModel}
          chunkedBatches={chunkedBatches}
          validationWarnings={validationWarnings}
          aiConfigured={Boolean(capabilities?.aiConfigured)}
          generating={generatingMinutes}
          onGenerate={() => void handleGenerateMinutesWithAi()}
          onJumpToSegment={handleJumpToSegment}
          onOpenMinutesTab={() => setTab('minutes')}
          onOpenActionsTab={() => setTab('actions')}
        />
      )}

      {tab === 'minutes' && (
        <StructuredMinutesEditor
          document={minutesDoc}
          source={minSource}
          modelUsed={minModel}
          finalSegmentCount={finalSegments.length}
          chunkedBatches={chunkedBatches}
          validationWarnings={validationWarnings}
          segmentsById={segmentsById}
          isPartialImport={meeting.importStatus === 'partial'}
          aiConfigured={Boolean(capabilities?.aiConfigured)}
          generating={generatingMinutes}
          saving={savingMinutes}
          dirty={minutesDirty}
          revertedFromApproved={revertedFromApproved}
          hasSavedMinutes={Boolean(existingMinutes)}
          onChange={handleChangeMinutesDoc}
          onGenerate={() => void handleGenerateMinutesWithAi()}
          onSave={handleSaveMinutes}
          onApprove={handleApproveMinutes}
          onAddSuggestedTaskToPlan={handleAddSuggestedTaskToPlan}
          onJumpToSegment={handleJumpToSegment}
          onOpenExportPreview={() => setExportPreviewOpen(true)}
          onRequestDeleteMinutes={() => setDerivedDeletePreset('minutes')}
        />
      )}

      {tab === 'actions' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <h2 className="text-base font-semibold text-[#F1F2F6]">Novo item de ação</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                value={actTitle}
                onChange={(e) => setActTitle(e.target.value)}
                placeholder="Título da ação *"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
              {participants.length > 0 ? (
                <select
                  value={actParticipantId}
                  onChange={(e) => {
                    setActParticipantId(e.target.value);
                    if (e.target.value) setActAssigneeName('');
                  }}
                  className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  <option value="">Responsável manual</option>
                  {participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={actAssigneeName}
                  onChange={(e) => setActAssigneeName(e.target.value)}
                  placeholder="Nome do responsável"
                  className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
              )}
            </div>

            {participants.length > 0 && !actParticipantId && (
              <input
                type="text"
                value={actAssigneeName}
                onChange={(e) => setActAssigneeName(e.target.value)}
                placeholder="Nome do responsável (opcional)"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="date"
                value={actDueDate}
                onChange={(e) => setActDueDate(e.target.value)}
                aria-label="Prazo da ação"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
              <select
                value={actPriority}
                onChange={(e) => setActPriority(e.target.value as ActionItemPriority)}
                aria-label="Prioridade"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="low">Prioridade baixa</option>
                <option value="medium">Prioridade média</option>
                <option value="high">Prioridade alta</option>
              </select>
              <button
                type="button"
                disabled={!actTitle.trim()}
                onClick={() => void handleAddAction()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Adicionar ação</span>
              </button>
            </div>
            <input
              type="text"
              value={actDesc}
              onChange={(e) => setActDesc(e.target.value)}
              placeholder="Descrição ou critério de conclusão (opcional)"
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
            />
          </div>

          <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5">
            {actions.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#707587]">
                Nenhum item de ação vinculado a esta reunião.
              </p>
            ) : (
              <ul className="divide-y divide-[#252832]">
                {actions.map((item) => {
                  const overdue = isOverdueDate(item.dueDate, item.status === 'done');
                  return (
                    <li
                      key={item.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3"
                    >
                      <div className="min-w-0">
                        <p
                          className={`text-sm font-medium ${
                            item.status === 'done'
                              ? 'line-through text-[#707587]'
                              : 'text-[#F1F2F6]'
                          }`}
                        >
                          {item.title}
                        </p>
                        {item.description && (
                          <p className="mt-0.5 text-xs text-[#A1A6B5]">{item.description}</p>
                        )}
                        <p className="mt-1 text-xs text-[#707587]">
                          {item.assigneeName || 'Sem responsável'} ·{' '}
                          <span className={statusColorClass(item.priority)}>
                            {ACTION_PRIORITY_LABELS[item.priority]}
                          </span>{' '}
                          ·{' '}
                          <span className={`font-mono tabular-nums ${overdue ? 'text-[#F87171]' : ''}`}>
                            {formatDatePtBr(item.dueDate)}
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          value={item.status}
                          onChange={(e) =>
                            void handleChangeActionStatus(
                              item.id,
                              e.target.value as ActionItemStatus
                            )
                          }
                          aria-label={`Status de ${item.title}`}
                          className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6]"
                        >
                          {(['open', 'in_progress', 'done', 'blocked'] as ActionItemStatus[]).map(
                            (st) => (
                              <option key={st} value={st}>
                                {ACTION_STATUS_LABELS[st]}
                              </option>
                            )
                          )}
                        </select>
                        <button
                          type="button"
                          onClick={async () => {
                            await removeActionItem(item.id);
                            await onRefresh();
                          }}
                          aria-label={`Excluir ação ${item.title}`}
                          className="p-1.5 text-[#707587] hover:text-[#F87171]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      <MinutesExportPreviewModal
        open={exportPreviewOpen}
        meeting={meeting}
        document={minutesDoc}
        actionItems={actions}
        source={minSource}
        modelUsed={minModel}
        workspaceName={snapshot.providerSettings.workspaceName}
        segmentsById={segmentsById}
        dirty={minutesDirty}
        onClose={() => setExportPreviewOpen(false)}
        onNotify={onNotify}
      />

      <DeleteDerivedDataDialog
        open={derivedDeletePreset !== null}
        meetingTitle={meeting.title}
        preset={derivedDeletePreset ?? 'all_derived'}
        counts={{
          segments: segments.length,
          hasMinutes: Boolean(existingMinutes),
          minutesApproved: Boolean(existingMinutes?.finalized),
          recordingFiles: files.length,
          retainedAudioFiles: files.filter((f) => f.retainedLocally).length,
          registeredActions: actions.length,
        }}
        onConfirm={handleConfirmDeleteDerived}
        onCancel={() => setDerivedDeletePreset(null)}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Excluir reunião permanentemente?"
        description={`A reunião "${meeting.title}" e todos os registros relacionados (${participants.length} participante(s), ${segments.length} segmento(s), ${existingMinutes ? '1 ata, ' : ''}${actions.length} tarefa(s) e eventos vinculados) serão removidos do IndexedDB. Para preservar tarefas já cadastradas, use "Limpar dados".`}
        confirmLabel="Excluir tudo"
        destructive
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          void onDeleteMeeting(meeting.id);
        }}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}
