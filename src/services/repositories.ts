import {
  DEFAULT_PROVIDER_SETTINGS,
  MODALITY_LABELS,
  MEETING_STATUS_LABELS,
  MEETING_IMPORT_STATUS_LABELS,
  ACTION_STATUS_LABELS,
  ACTION_PRIORITY_LABELS,
  type ActionItem,
  type AppDatabaseSnapshot,
  type CalendarEvent,
  type DashboardMetrics,
  type Meeting,
  type MeetingMinutes,
  type Participant,
  type ProviderSettings,
  type RecordingFile,
  type RetainedAudioBlob,
  type TranscriptSegment,
} from '../models/entities';
import {
  buildActionIdempotencyKey,
  buildEventIdempotencyKey,
  type AssistantAuthorizedScopeDTO,
} from '../models/assistant';
import {
  formatDatePtBr,
  formatDateTimePtBr,
  formatDurationClock,
  generateId,
  isOverdueDate,
} from '../models/formatters';
import {
  clearAllStores,
  deleteByMeetingIdCascade,
  deleteFromStore,
  getAllFromStore,
  getByIdFromStore,
  putInStore,
  putManyInStore,
} from './indexedDb';

export async function loadDatabaseSnapshot(): Promise<AppDatabaseSnapshot> {
  const [
    meetings,
    participants,
    recordingFiles,
    transcriptSegments,
    meetingMinutes,
    actionItems,
    calendarEvents,
    storedSettings,
  ] = await Promise.all([
    getAllFromStore<Meeting>('meetings'),
    getAllFromStore<Participant>('participants'),
    getAllFromStore<RecordingFile>('recordingFiles'),
    getAllFromStore<TranscriptSegment>('transcriptSegments'),
    getAllFromStore<MeetingMinutes>('meetingMinutes'),
    getAllFromStore<ActionItem>('actionItems'),
    getAllFromStore<CalendarEvent>('calendarEvents'),
    getByIdFromStore<ProviderSettings>('providerSettings', 'default'),
  ]);

  const validProviderIds = new Set([
    'gemini_live',
    'assemblyai_realtime',
    'groq_whisper_v3',
    'groq_whisper_v3_turbo',
    'nvidia_nemotron_asr',
    'faster_whisper_selfhosted',
  ]);

  const validRecordedProviderIds = new Set([
    'gemini_recorded',
    'groq_whisper_v3',
    'groq_whisper_v3_turbo',
    'assemblyai_files',
    'faster_whisper_local',
  ]);

  const rawTranscriptionProvider = storedSettings?.transcriptionProvider;
  const normalizedTranscriptionProvider =
    rawTranscriptionProvider && validProviderIds.has(rawTranscriptionProvider)
      ? rawTranscriptionProvider
      : DEFAULT_PROVIDER_SETTINGS.transcriptionProvider;

  const rawRecordedProvider = storedSettings?.recordedProvider;
  const normalizedRecordedProvider =
    rawRecordedProvider && validRecordedProviderIds.has(rawRecordedProvider)
      ? rawRecordedProvider
      : DEFAULT_PROVIDER_SETTINGS.recordedProvider;

  const providerSettings: ProviderSettings = storedSettings
    ? {
        ...DEFAULT_PROVIDER_SETTINGS,
        ...storedSettings,
        transcriptionProvider: normalizedTranscriptionProvider,
        transcriptionModel:
          rawTranscriptionProvider && validProviderIds.has(rawTranscriptionProvider)
            ? storedSettings.transcriptionModel || DEFAULT_PROVIDER_SETTINGS.transcriptionModel
            : DEFAULT_PROVIDER_SETTINGS.transcriptionModel,
        recordedProvider: normalizedRecordedProvider,
        recordedModel:
          rawRecordedProvider && validRecordedProviderIds.has(rawRecordedProvider)
            ? storedSettings.recordedModel || DEFAULT_PROVIDER_SETTINGS.recordedModel
            : DEFAULT_PROVIDER_SETTINGS.recordedModel,
        recordedAutoDetectLanguage: Boolean(storedSettings.recordedAutoDetectLanguage),
        id: 'default',
        storeRawAudioLocally: false,
      }
    : { ...DEFAULT_PROVIDER_SETTINGS, updatedAt: new Date().toISOString() };

  const normalizedSegments: TranscriptSegment[] = transcriptSegments.map((seg) => ({
    ...seg,
    status: seg.status ?? 'final',
    provider: seg.provider ?? 'manual',
    startedAtSeconds:
      typeof seg.startedAtSeconds === 'number' ? seg.startedAtSeconds : null,
  }));

  meetings.sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  normalizedSegments.sort((a, b) => {
    const aMs = typeof a.startMs === 'number' ? a.startMs : typeof a.startedAtSeconds === 'number' ? a.startedAtSeconds * 1000 : null;
    const bMs = typeof b.startMs === 'number' ? b.startMs : typeof b.startedAtSeconds === 'number' ? b.startedAtSeconds * 1000 : null;
    if (aMs !== null && bMs !== null && aMs !== bMs) return aMs - bMs;
    return a.createdAt.localeCompare(b.createdAt);
  });
  actionItems.sort((a, b) => {
    if (a.status === 'done' && b.status !== 'done') return 1;
    if (a.status !== 'done' && b.status === 'done') return -1;
    return (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31');
  });
  calendarEvents.sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  return {
    meetings,
    participants,
    recordingFiles,
    transcriptSegments: normalizedSegments,
    meetingMinutes,
    actionItems,
    calendarEvents,
    providerSettings,
  };
}

export function computeDashboardMetrics(snapshot: AppDatabaseSnapshot): DashboardMetrics {
  const nowIso = new Date().toISOString();
  const completedMeetings = snapshot.meetings.filter((m) => m.status === 'completed').length;
  const activeMeetings = snapshot.meetings.filter(
    (m) => m.status === 'in_progress' || m.status === 'paused'
  ).length;
  const completedActions = snapshot.actionItems.filter((a) => a.status === 'done').length;
  const pendingActions = snapshot.actionItems.length - completedActions;
  const overdueActions = snapshot.actionItems.filter((a) =>
    isOverdueDate(a.dueDate, a.status === 'done')
  ).length;
  const finalizedMinutes = snapshot.meetingMinutes.filter((m) => m.finalized).length;
  const upcomingEvents = snapshot.calendarEvents.filter((e) => e.endsAt >= nowIso).length;

  return {
    totalMeetings: snapshot.meetings.length,
    completedMeetings,
    activeMeetings,
    totalParticipants: snapshot.participants.length,
    pendingActions,
    completedActions,
    overdueActions,
    finalizedMinutes,
    upcomingEvents,
    totalTranscriptSegments: snapshot.transcriptSegments.length,
    totalRecordedMetadataFiles: snapshot.recordingFiles.length,
  };
}

export interface SaveMeetingBundleInput {
  meeting: Omit<Meeting, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };
  participants: Array<Omit<Participant, 'id' | 'meetingId' | 'createdAt'> & { id?: string }>;
  recordingFiles: Array<Omit<RecordingFile, 'id' | 'meetingId' | 'selectedAt'> & { id?: string; selectedAt?: string }>;
  transcriptSegments: Array<
    Omit<TranscriptSegment, 'id' | 'meetingId' | 'createdAt' | 'updatedAt'> & { id?: string }
  >;
  createCalendarEvent?: boolean;
}

export async function createMeetingBundle(input: SaveMeetingBundleInput): Promise<Meeting> {
  const now = new Date().toISOString();
  const meetingId = input.meeting.id || generateId();

  const meeting: Meeting = {
    ...input.meeting,
    id: meetingId,
    title: input.meeting.title.trim(),
    objective: input.meeting.objective.trim(),
    locationOrLink: input.meeting.locationOrLink.trim(),
    notes: input.meeting.notes.trim(),
    agendaItems: input.meeting.agendaItems.map((item) => item.trim()).filter(Boolean),
    createdAt: now,
    updatedAt: now,
  };

  await putInStore('meetings', meeting);

  const participantRecords: Participant[] = input.participants
    .filter((p) => p.name.trim().length > 0)
    .map((p) => ({
      id: p.id || generateId(),
      meetingId,
      name: p.name.trim(),
      email: p.email.trim(),
      role: p.role.trim(),
      isOrganizer: p.isOrganizer,
      createdAt: now,
    }));

  if (participantRecords.length > 0) {
    await putManyInStore('participants', participantRecords);
  }

  const fileRecords: RecordingFile[] = input.recordingFiles.map((f, idx) => ({
    id: f.id || generateId(),
    meetingId,
    fileName: f.fileName,
    mimeType: f.mimeType || 'application/octet-stream',
    sizeBytes: Math.max(0, Number(f.sizeBytes) || 0),
    durationSeconds: f.durationSeconds,
    status: f.status,
    selectedAt: f.selectedAt || now,
    note: f.note.trim(),
    orderIndex: typeof f.orderIndex === 'number' ? f.orderIndex : idx,
    ...(typeof f.chunksTotal === 'number' ? { chunksTotal: f.chunksTotal } : {}),
    ...(typeof f.chunksCompleted === 'number' ? { chunksCompleted: f.chunksCompleted } : {}),
    ...(typeof f.chunksFailed === 'number' ? { chunksFailed: f.chunksFailed } : {}),
    ...(f.errorMessage ? { errorMessage: f.errorMessage } : {}),
    retainedLocally: Boolean(f.retainedLocally),
    ...(typeof f.hadVideoStripped === 'boolean' ? { hadVideoStripped: f.hadVideoStripped } : {}),
    ...(f.originalCodec !== undefined ? { originalCodec: f.originalCodec } : {}),
  }));

  if (fileRecords.length > 0) {
    await putManyInStore('recordingFiles', fileRecords);
  }

  const segmentRecords: TranscriptSegment[] = input.transcriptSegments
    .filter((s) => s.text.trim().length > 0)
    .map((s) => ({
      id: s.id || generateId(),
      meetingId,
      participantId: s.participantId ?? null,
      speakerLabel: s.speakerLabel.trim(),
      startedAtSeconds:
        typeof s.startedAtSeconds === 'number' ? Math.max(0, Math.floor(s.startedAtSeconds)) : null,
      text: s.text.trim(),
      source: s.source ?? 'manual',
      status: s.status ?? 'final',
      provider: s.provider ?? 'manual',
      ...(typeof s.startMs === 'number' ? { startMs: s.startMs } : {}),
      ...(typeof s.endMs === 'number' ? { endMs: s.endMs } : {}),
      ...(typeof s.fileStartMs === 'number' ? { fileStartMs: s.fileStartMs } : {}),
      ...(typeof s.fileEndMs === 'number' ? { fileEndMs: s.fileEndMs } : {}),
      ...(typeof s.hasReliableTimestamps === 'boolean'
        ? { hasReliableTimestamps: s.hasReliableTimestamps }
        : {}),
      ...(s.speakerId ? { speakerId: s.speakerId } : {}),
      ...(s.sourceFileId ? { sourceFileId: s.sourceFileId } : {}),
      ...(s.chunkId ? { chunkId: s.chunkId } : {}),
      ...(typeof s.isInaudible === 'boolean' ? { isInaudible: s.isInaudible } : {}),
      ...(typeof s.isGap === 'boolean' ? { isGap: s.isGap } : {}),
      createdAt: now,
      updatedAt: now,
    }));

  if (segmentRecords.length > 0) {
    await putManyInStore('transcriptSegments', segmentRecords);
  }

  if (input.createCalendarEvent) {
    const start = new Date(meeting.scheduledAt);
    const validStart = Number.isNaN(start.getTime()) ? new Date() : start;
    const end = new Date(validStart.getTime() + 60 * 60 * 1000);
    const event: CalendarEvent = {
      id: generateId(),
      meetingId,
      title: meeting.title,
      description: meeting.objective,
      startsAt: validStart.toISOString(),
      endsAt: end.toISOString(),
      modality: meeting.modality,
      locationOrLink: meeting.locationOrLink,
      syncStatus: 'local_only',
      createdAt: now,
      updatedAt: now,
    };
    await putInStore('calendarEvents', event);
  }

  return meeting;
}

export async function saveMeeting(meeting: Meeting): Promise<Meeting> {
  const updated: Meeting = {
    ...meeting,
    title: meeting.title.trim(),
    objective: meeting.objective.trim(),
    locationOrLink: meeting.locationOrLink.trim(),
    notes: meeting.notes.trim(),
    agendaItems: meeting.agendaItems.map((i) => i.trim()).filter(Boolean),
    updatedAt: new Date().toISOString(),
  };
  return putInStore('meetings', updated);
}

export async function removeMeetingCascade(meetingId: string): Promise<void> {
  return deleteByMeetingIdCascade(meetingId);
}

export async function saveParticipant(
  data: Omit<Participant, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
): Promise<Participant> {
  const record: Participant = {
    id: data.id || generateId(),
    meetingId: data.meetingId,
    name: data.name.trim(),
    email: data.email.trim(),
    role: data.role.trim(),
    isOrganizer: data.isOrganizer,
    createdAt: data.createdAt || new Date().toISOString(),
  };
  return putInStore('participants', record);
}

export async function removeParticipant(id: string): Promise<void> {
  return deleteFromStore('participants', id);
}

export async function saveRecordingFileMetadata(
  data: Omit<RecordingFile, 'id' | 'selectedAt'> & { id?: string; selectedAt?: string }
): Promise<RecordingFile> {
  const record: RecordingFile = {
    id: data.id || generateId(),
    meetingId: data.meetingId,
    fileName: data.fileName,
    mimeType: data.mimeType || 'application/octet-stream',
    sizeBytes: Math.max(0, Number(data.sizeBytes) || 0),
    durationSeconds: data.durationSeconds,
    status: data.status,
    selectedAt: data.selectedAt || new Date().toISOString(),
    note: data.note.trim(),
    ...(typeof data.orderIndex === 'number' ? { orderIndex: data.orderIndex } : {}),
    ...(typeof data.chunksTotal === 'number' ? { chunksTotal: data.chunksTotal } : {}),
    ...(typeof data.chunksCompleted === 'number' ? { chunksCompleted: data.chunksCompleted } : {}),
    ...(typeof data.chunksFailed === 'number' ? { chunksFailed: data.chunksFailed } : {}),
    ...(data.errorMessage ? { errorMessage: data.errorMessage } : {}),
    retainedLocally: Boolean(data.retainedLocally),
    ...(typeof data.hadVideoStripped === 'boolean'
      ? { hadVideoStripped: data.hadVideoStripped }
      : {}),
    ...(data.originalCodec !== undefined ? { originalCodec: data.originalCodec } : {}),
  };
  return putInStore('recordingFiles', record);
}

export async function removeRecordingFileMetadata(id: string): Promise<void> {
  await deleteFromStore('recordingFiles', id);
  await deleteFromStore('retainedAudioBlobs', id);
}

/**
 * Retenção local de áudio bruto — SOMENTE mediante opt-in explícito do usuário.
 */
export async function saveRetainedAudioBlob(
  record: Omit<RetainedAudioBlob, 'retainedAt'> & { retainedAt?: string }
): Promise<RetainedAudioBlob> {
  const item: RetainedAudioBlob = {
    ...record,
    retainedAt: record.retainedAt || new Date().toISOString(),
  };
  return putInStore('retainedAudioBlobs', item);
}

export async function getRetainedAudioBlob(
  recordingFileId: string
): Promise<RetainedAudioBlob | undefined> {
  return getByIdFromStore<RetainedAudioBlob>('retainedAudioBlobs', recordingFileId);
}

export async function removeRetainedAudioBlob(recordingFileId: string): Promise<void> {
  return deleteFromStore('retainedAudioBlobs', recordingFileId);
}

export async function saveTranscriptSegment(
  data: Omit<TranscriptSegment, 'id' | 'createdAt' | 'updatedAt'> & {
    id?: string;
    createdAt?: string;
  }
): Promise<TranscriptSegment> {
  const now = new Date().toISOString();
  const record: TranscriptSegment = {
    id: data.id || generateId(),
    meetingId: data.meetingId,
    participantId: data.participantId ?? null,
    speakerLabel: data.speakerLabel.trim(),
    startedAtSeconds:
      typeof data.startedAtSeconds === 'number'
        ? Math.max(0, Math.floor(data.startedAtSeconds))
        : null,
    text: data.text.trim(),
    source: data.source ?? 'manual',
    status: data.status ?? 'final',
    provider: data.provider ?? 'manual',
    ...(typeof data.startMs === 'number' ? { startMs: data.startMs } : {}),
    ...(typeof data.endMs === 'number' ? { endMs: data.endMs } : {}),
    ...(typeof data.fileStartMs === 'number' ? { fileStartMs: data.fileStartMs } : {}),
    ...(typeof data.fileEndMs === 'number' ? { fileEndMs: data.fileEndMs } : {}),
    ...(typeof data.hasReliableTimestamps === 'boolean'
      ? { hasReliableTimestamps: data.hasReliableTimestamps }
      : {}),
    ...(data.speakerId ? { speakerId: data.speakerId } : {}),
    ...(data.sourceFileId ? { sourceFileId: data.sourceFileId } : {}),
    ...(data.chunkId ? { chunkId: data.chunkId } : {}),
    ...(typeof data.isInaudible === 'boolean' ? { isInaudible: data.isInaudible } : {}),
    ...(typeof data.isGap === 'boolean' ? { isGap: data.isGap } : {}),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore('transcriptSegments', record);
}

export async function removeTranscriptSegment(id: string): Promise<void> {
  return deleteFromStore('transcriptSegments', id);
}

export async function saveMeetingMinutes(
  data: Omit<MeetingMinutes, 'id' | 'createdAt' | 'updatedAt'> & {
    id?: string;
    createdAt?: string;
  }
): Promise<MeetingMinutes> {
  const now = new Date().toISOString();
  const structured = data.structured;
  const derivedFinalized = structured
    ? structured.approval.status === 'approved'
    : Boolean(data.finalized);

  const record: MeetingMinutes = {
    id: data.id || generateId(),
    meetingId: data.meetingId,
    summary: (structured ? structured.executiveSummary : data.summary).trim(),
    decisions: (structured
      ? structured.decisions.map((d) => d.description)
      : data.decisions
    )
      .map((d) => d.trim())
      .filter(Boolean),
    nextSteps: (structured
      ? structured.referrals.map((r) => r.description)
      : data.nextSteps
    )
      .map((s) => s.trim())
      .filter(Boolean),
    ...(structured ? { structured } : {}),
    ...(typeof data.generatedFromSegmentCount === 'number'
      ? { generatedFromSegmentCount: data.generatedFromSegmentCount }
      : {}),
    ...(typeof data.chunkedBatches === 'number'
      ? { chunkedBatches: data.chunkedBatches }
      : {}),
    ...(Array.isArray(data.validationWarnings)
      ? { validationWarnings: data.validationWarnings }
      : {}),
    source: data.source,
    modelUsed: data.modelUsed ?? null,
    finalized: derivedFinalized,
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore('meetingMinutes', record);
}

export async function removeMeetingMinutes(id: string): Promise<void> {
  return deleteFromStore('meetingMinutes', id);
}

export type RegisteredTasksDeletionPolicy =
  | 'preserve_keep_refs'
  | 'preserve_clear_refs'
  | 'delete_all';

export interface DeleteMeetingDerivedOptions {
  deleteTranscript: boolean;
  deleteMinutes: boolean;
  deleteRecordings: boolean;
  actionItemsPolicy: RegisteredTasksDeletionPolicy;
}

export interface DeleteMeetingDerivedResult {
  deletedSegments: number;
  deletedMinutes: number;
  deletedFiles: number;
  deletedAudioBlobs: number;
  updatedActions: number;
  deletedActions: number;
}

/**
 * Exclusão granular e confirmada de transcrição, ata e arquivos/áudios derivados
 * de uma reunião específica, aplicando regra explícita para tarefas já cadastradas.
 */
export async function deleteMeetingDerivedData(
  meetingId: string,
  options: DeleteMeetingDerivedOptions
): Promise<DeleteMeetingDerivedResult> {
  const result: DeleteMeetingDerivedResult = {
    deletedSegments: 0,
    deletedMinutes: 0,
    deletedFiles: 0,
    deletedAudioBlobs: 0,
    updatedActions: 0,
    deletedActions: 0,
  };

  if (options.deleteTranscript) {
    const allSegments = await getAllFromStore<TranscriptSegment>('transcriptSegments');
    const targets = allSegments.filter((s) => s.meetingId === meetingId);
    for (const seg of targets) {
      await deleteFromStore('transcriptSegments', seg.id);
      result.deletedSegments++;
    }
  }

  if (options.deleteMinutes) {
    const allMinutes = await getAllFromStore<MeetingMinutes>('meetingMinutes');
    const targets = allMinutes.filter((m) => m.meetingId === meetingId);
    for (const min of targets) {
      await deleteFromStore('meetingMinutes', min.id);
      result.deletedMinutes++;
    }
  } else if (options.deleteTranscript) {
    // Se a transcrição foi excluída mas a ata permaneceu, preserva a ata e limpa referências órfãs
    const allMinutes = await getAllFromStore<MeetingMinutes>('meetingMinutes');
    const existing = allMinutes.find((m) => m.meetingId === meetingId);
    if (existing?.structured) {
      const st = existing.structured;
      const cleanedDoc = {
        ...st,
        discussionByTopic: st.discussionByTopic.map((t) => ({ ...t, sourceSegmentIds: [] })),
        proposals: st.proposals.map((p) => ({ ...p, sourceSegmentIds: [] })),
        decisions: st.decisions.map((d) => ({ ...d, sourceSegmentIds: [] })),
        referrals: st.referrals.map((r) => ({ ...r, sourceSegmentIds: [] })),
        suggestedTasks: st.suggestedTasks.map((t) => ({ ...t, sourceSegmentIds: [] })),
        pendingItems: st.pendingItems.map((p) => ({ ...p, sourceSegmentIds: [] })),
        gapsAndConflicts: st.gapsAndConflicts.map((g) => ({ ...g, sourceSegmentIds: [] })),
      };
      await putInStore('meetingMinutes', {
        ...existing,
        structured: cleanedDoc,
        generatedFromSegmentCount: 0,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  if (options.deleteRecordings) {
    const allFiles = await getAllFromStore<RecordingFile>('recordingFiles');
    const targetFiles = allFiles.filter((f) => f.meetingId === meetingId);
    for (const f of targetFiles) {
      await deleteFromStore('recordingFiles', f.id);
      result.deletedFiles++;
    }
    const allBlobs = await getAllFromStore<RetainedAudioBlob>('retainedAudioBlobs');
    const targetBlobs = allBlobs.filter((b) => b.meetingId === meetingId);
    for (const b of targetBlobs) {
      await deleteFromStore('retainedAudioBlobs', b.id);
      result.deletedAudioBlobs++;
    }
    const meeting = await getByIdFromStore<Meeting>('meetings', meetingId);
    if (meeting && meeting.importStatus && meeting.importStatus !== 'none') {
      await putInStore('meetings', {
        ...meeting,
        importStatus: 'none',
        updatedAt: new Date().toISOString(),
      });
    }
  }

  // Regra explícita para tarefas já cadastradas no Plano de ação
  const allActions = await getAllFromStore<ActionItem>('actionItems');
  const meetingActions = allActions.filter((a) => a.meetingId === meetingId);

  if (options.actionItemsPolicy === 'delete_all') {
    for (const a of meetingActions) {
      await deleteFromStore('actionItems', a.id);
      result.deletedActions++;
    }
  } else if (options.actionItemsPolicy === 'preserve_clear_refs') {
    const now = new Date().toISOString();
    for (const a of meetingActions) {
      if (a.sourceSegmentIds && a.sourceSegmentIds.length > 0) {
        const { sourceSegmentIds: _removed, ...rest } = a;
        await putInStore('actionItems', {
          ...rest,
          updatedAt: now,
        });
        result.updatedActions++;
      }
    }
  }

  // Limpa referências de segmentos órfãs em eventos de agenda quando a transcrição foi excluída
  if (options.deleteTranscript) {
    const allEvents = await getAllFromStore<CalendarEvent>('calendarEvents');
    const now = new Date().toISOString();
    for (const ev of allEvents) {
      if (ev.meetingId === meetingId && ev.sourceSegmentIds && ev.sourceSegmentIds.length > 0) {
        const { sourceSegmentIds: _removed, ...rest } = ev;
        await putInStore('calendarEvents', { ...rest, updatedAt: now });
      }
    }
  }

  return result;
}

export async function saveActionItem(
  data: Omit<ActionItem, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: string }
): Promise<ActionItem> {
  const now = new Date().toISOString();
  const cleanSourceActionId =
    typeof data.sourceActionId === 'string' && data.sourceActionId.trim()
      ? data.sourceActionId.trim()
      : null;
  const computedIdempotencyKey =
    typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim()
      ? data.idempotencyKey.trim()
      : cleanSourceActionId
        ? buildActionIdempotencyKey(data.meetingId, cleanSourceActionId)
        : null;

  const record: ActionItem = {
    id: data.id || generateId(),
    meetingId: data.meetingId,
    assigneeParticipantId: data.assigneeParticipantId ?? null,
    assigneeName: data.assigneeName.trim(),
    title: data.title.trim(),
    description: data.description.trim(),
    dueDate: data.dueDate && data.dueDate.trim() ? data.dueDate.trim() : null,
    ...(data.dueDateExpression !== undefined
      ? {
          dueDateExpression:
            typeof data.dueDateExpression === 'string' && data.dueDateExpression.trim()
              ? data.dueDateExpression.trim()
              : null,
        }
      : {}),
    priority: data.priority,
    status: data.status,
    ...(cleanSourceActionId ? { sourceActionId: cleanSourceActionId } : {}),
    ...(computedIdempotencyKey ? { idempotencyKey: computedIdempotencyKey } : {}),
    ...(Array.isArray(data.sourceSegmentIds) && data.sourceSegmentIds.length > 0
      ? {
          sourceSegmentIds: Array.from(
            new Set(data.sourceSegmentIds.map((id) => id.trim()).filter(Boolean))
          ),
        }
      : {}),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore('actionItems', record);
}

/**
 * Cria um item de ação garantindo idempotência por (meetingId, sourceActionId).
 * Se já existir um registro com a mesma chave, não duplica e retorna o existente.
 */
export async function createActionItemIdempotent(
  data: Omit<ActionItem, 'id' | 'createdAt' | 'updatedAt'> & {
    sourceActionId: string;
  }
): Promise<{ record: ActionItem; created: boolean; duplicate: boolean }> {
  const key = buildActionIdempotencyKey(data.meetingId, data.sourceActionId);
  const existingAll = await getAllFromStore<ActionItem>('actionItems');
  const existing = existingAll.find(
    (item) =>
      item.idempotencyKey === key ||
      (item.meetingId === data.meetingId &&
        item.sourceActionId &&
        item.sourceActionId.trim().toLowerCase() === data.sourceActionId.trim().toLowerCase())
  );
  if (existing) {
    return { record: existing, created: false, duplicate: true };
  }
  const createdRecord = await saveActionItem({
    ...data,
    sourceActionId: data.sourceActionId.trim(),
    idempotencyKey: key,
  });
  return { record: createdRecord, created: true, duplicate: false };
}

export async function removeActionItem(id: string): Promise<void> {
  return deleteFromStore('actionItems', id);
}

export async function saveCalendarEvent(
  data: Omit<CalendarEvent, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: string }
): Promise<CalendarEvent> {
  const now = new Date().toISOString();
  const cleanMeetingId = data.meetingId && data.meetingId.trim() ? data.meetingId.trim() : null;
  const cleanSourceActionId =
    typeof data.sourceActionId === 'string' && data.sourceActionId.trim()
      ? data.sourceActionId.trim()
      : null;
  const computedIdempotencyKey =
    typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim()
      ? data.idempotencyKey.trim()
      : cleanSourceActionId
        ? buildEventIdempotencyKey(cleanMeetingId, cleanSourceActionId)
        : null;

  const record: CalendarEvent = {
    id: data.id || generateId(),
    meetingId: cleanMeetingId,
    title: data.title.trim(),
    description: data.description.trim(),
    startsAt: data.startsAt,
    endsAt: data.endsAt,
    modality: data.modality,
    locationOrLink: data.locationOrLink.trim(),
    status: data.status ?? 'scheduled',
    ...(typeof data.ownerName === 'string' && data.ownerName.trim()
      ? { ownerName: data.ownerName.trim() }
      : { ownerName: '' }),
    syncStatus: data.syncStatus,
    ...(cleanSourceActionId ? { sourceActionId: cleanSourceActionId } : {}),
    ...(computedIdempotencyKey ? { idempotencyKey: computedIdempotencyKey } : {}),
    ...(Array.isArray(data.sourceSegmentIds) && data.sourceSegmentIds.length > 0
      ? {
          sourceSegmentIds: Array.from(
            new Set(data.sourceSegmentIds.map((id) => id.trim()).filter(Boolean))
          ),
        }
      : {}),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore('calendarEvents', record);
}

/**
 * Cria um evento na agenda local garantindo idempotência por (meetingId, sourceActionId).
 */
export async function createCalendarEventIdempotent(
  data: Omit<CalendarEvent, 'id' | 'createdAt' | 'updatedAt'> & {
    sourceActionId: string;
  }
): Promise<{ record: CalendarEvent; created: boolean; duplicate: boolean }> {
  const cleanMeetingId = data.meetingId && data.meetingId.trim() ? data.meetingId.trim() : null;
  const key = buildEventIdempotencyKey(cleanMeetingId, data.sourceActionId);
  const existingAll = await getAllFromStore<CalendarEvent>('calendarEvents');
  const existing = existingAll.find(
    (ev) =>
      ev.idempotencyKey === key ||
      ((ev.meetingId ?? null) === cleanMeetingId &&
        ev.sourceActionId &&
        ev.sourceActionId.trim().toLowerCase() === data.sourceActionId.trim().toLowerCase())
  );
  if (existing) {
    return { record: existing, created: false, duplicate: true };
  }
  const createdRecord = await saveCalendarEvent({
    ...data,
    meetingId: cleanMeetingId,
    sourceActionId: data.sourceActionId.trim(),
    idempotencyKey: key,
  });
  return { record: createdRecord, created: true, duplicate: false };
}

export async function removeCalendarEvent(id: string): Promise<void> {
  return deleteFromStore('calendarEvents', id);
}

export async function saveProviderSettings(
  data: Omit<ProviderSettings, 'id' | 'storeRawAudioLocally' | 'updatedAt'>
): Promise<ProviderSettings> {
  const record: ProviderSettings = {
    ...data,
    id: 'default',
    workspaceName: data.workspaceName.trim() || 'Workspace principal',
    storeRawAudioLocally: false,
    updatedAt: new Date().toISOString(),
  };
  return putInStore('providerSettings', record);
}

export async function resetAllLocalData(): Promise<void> {
  await clearAllStores();
}

export function buildMeetingContextText(
  meeting: Meeting,
  snapshot: AppDatabaseSnapshot
): string {
  const participants = snapshot.participants.filter((p) => p.meetingId === meeting.id);
  const files = snapshot.recordingFiles.filter((f) => f.meetingId === meeting.id);
  const segments = snapshot.transcriptSegments.filter((s) => s.meetingId === meeting.id);
  const minutes = snapshot.meetingMinutes.find((m) => m.meetingId === meeting.id);
  const actions = snapshot.actionItems.filter((a) => a.meetingId === meeting.id);

  const lines: string[] = [
    `Reunião: ${meeting.title}`,
    `Data: ${formatDateTimePtBr(meeting.scheduledAt)}`,
    `Modalidade: ${MODALITY_LABELS[meeting.modality]}`,
    `Status: ${MEETING_STATUS_LABELS[meeting.status]}`,
    ...(meeting.importStatus && meeting.importStatus !== 'none'
      ? [`Status de importação: ${MEETING_IMPORT_STATUS_LABELS[meeting.importStatus]}`]
      : []),
    `Duração registrada: ${formatDurationClock(meeting.elapsedSeconds)}`,
  ];

  if (meeting.importStatus === 'partial') {
    lines.push(
      'ATENÇÃO: Esta reunião possui importação parcial — há blocos ou arquivos com falha/lacuna. Não assuma informações ausentes.'
    );
  }
  if (meeting.locationOrLink) {
    lines.push(`Local/Link: ${meeting.locationOrLink}`);
  }
  if (meeting.objective) {
    lines.push(`Objetivo: ${meeting.objective}`);
  }
  if (meeting.agendaItems.length > 0) {
    lines.push('Pauta:');
    meeting.agendaItems.forEach((item, idx) => lines.push(`  ${idx + 1}. ${item}`));
  }
  if (participants.length > 0) {
    lines.push('Participantes:');
    participants.forEach((p) => {
      const details = [p.role, p.email, p.isOrganizer ? 'Organizador' : ''].filter(Boolean).join(' · ');
      lines.push(`  - ${p.name}${details ? ` (${details})` : ''}`);
    });
  }
  if (meeting.notes) {
    lines.push(`Notas gerais: ${meeting.notes}`);
  }
  if (files.length > 0) {
    lines.push('Arquivos vinculados:');
    files.forEach((f) => lines.push(`  - ${f.fileName} (${f.mimeType}, status: ${f.status})`));
  }
  if (segments.length > 0) {
    lines.push('Segmentos de transcrição registrados:');
    segments.forEach((s) => {
      const timeLabel =
        typeof s.startMs === 'number'
          ? `[${formatDurationClock(Math.floor(s.startMs / 1000))}] `
          : typeof s.startedAtSeconds === 'number'
            ? `[${formatDurationClock(s.startedAtSeconds)}] `
            : '';
      const speaker = s.speakerLabel || s.speakerId || 'Falante não identificado';
      lines.push(`  ${timeLabel}${speaker}: ${s.text}`);
    });
  }
  if (minutes) {
    lines.push(
      `Ata (${minutes.finalized ? 'Aprovada / Final' : 'Minuta em revisão'}):`
    );
    if (minutes.summary) lines.push(`  Resumo: ${minutes.summary}`);
    if (minutes.structured?.proposals?.length) {
      lines.push(
        `  Propostas (não decididas): ${minutes.structured.proposals.map((p) => p.description).join('; ')}`
      );
    }
    if (minutes.decisions.length > 0) {
      lines.push(`  Decisões: ${minutes.decisions.join('; ')}`);
    }
    if (minutes.nextSteps.length > 0) {
      lines.push(`  Encaminhamentos: ${minutes.nextSteps.join('; ')}`);
    }
    if (minutes.structured?.pendingItems?.length) {
      lines.push(
        `  Pendências: ${minutes.structured.pendingItems.map((p) => p.description).join('; ')}`
      );
    }
    if (minutes.structured?.gapsAndConflicts?.length) {
      lines.push(
        `  Lacunas/Conflitos: ${minutes.structured.gapsAndConflicts.map((g) => `[${g.kind}] ${g.description}`).join('; ')}`
      );
    }
  }
  if (actions.length > 0) {
    lines.push('Itens do plano de ação:');
    actions.forEach((a) => {
      lines.push(
        `  - ${a.title} | Status: ${ACTION_STATUS_LABELS[a.status]} | Prioridade: ${ACTION_PRIORITY_LABELS[a.priority]} | Responsável: ${a.assigneeName || 'Não definido'} | Prazo: ${formatDatePtBr(a.dueDate)}`
      );
    });
  }

  return lines.join('\n');
}

export function buildWorkspaceSummaryContext(snapshot: AppDatabaseSnapshot): string {
  if (snapshot.meetings.length === 0 && snapshot.actionItems.length === 0) {
    return 'Não há reuniões, transcrições ou planos de ação cadastrados no momento.';
  }

  const sections: string[] = [
    `Total de reuniões: ${snapshot.meetings.length}`,
    `Total de ações: ${snapshot.actionItems.length}`,
    `Total de eventos na agenda: ${snapshot.calendarEvents.length}`,
    '',
  ];

  for (const meeting of snapshot.meetings.slice(0, 12)) {
    sections.push(buildMeetingContextText(meeting, snapshot));
    sections.push('---');
  }

  return sections.join('\n');
}

export interface BuildAssistantScopeOptions {
  allowedMeetingIds?: string[];
  retrievedChunks?: import('../models/assistant').RetrievedChunkDTO[];
  retrievalMeta?: import('../models/assistant').RetrievalMetadataDTO;
}

export function buildAuthorizedAssistantScope(
  snapshot: AppDatabaseSnapshot,
  scopeMeetingId: string | null = null,
  options?: BuildAssistantScopeOptions
): AssistantAuthorizedScopeDTO {
  const now = new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const referenceDateIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

  const explicitIdSet = options?.allowedMeetingIds
    ? new Set(options.allowedMeetingIds)
    : null;

  const scopedMeetings = snapshot.meetings.filter((m) => {
    if (scopeMeetingId && m.id !== scopeMeetingId) return false;
    if (explicitIdSet && !explicitIdSet.has(m.id)) return false;
    return true;
  });
  const allowedMeetingIds = new Set(scopedMeetings.map((m) => m.id));
  const titleByMeetingId = new Map<string, string>();
  for (const m of scopedMeetings) titleByMeetingId.set(m.id, m.title);

  // Coleta apenas IDs de segmentos pertinentes (recuperados via RAG ou citados em atas/ações)
  // para nunca enviar o histórico inteiro indiscriminadamente.
  const pertinentSegmentIdsByMeeting = new Map<string, Set<string>>();
  const markPertinent = (meetingId: string, segId: string) => {
    if (!allowedMeetingIds.has(meetingId)) return;
    let set = pertinentSegmentIdsByMeeting.get(meetingId);
    if (!set) {
      set = new Set<string>();
      pertinentSegmentIdsByMeeting.set(meetingId, set);
    }
    set.add(segId);
  };

  const retrievedChunks = (options?.retrievedChunks ?? []).filter((c) =>
    allowedMeetingIds.has(c.meetingId)
  );
  for (const chunk of retrievedChunks) {
    markPertinent(chunk.meetingId, chunk.segmentId);
  }

  const minutesByMeetingId = new Map<string, MeetingMinutes>();
  for (const min of snapshot.meetingMinutes) {
    if (!allowedMeetingIds.has(min.meetingId)) continue;
    minutesByMeetingId.set(min.meetingId, min);
    const st = min.structured;
    if (st) {
      for (const t of st.suggestedTasks) {
        t.sourceSegmentIds.forEach((id) => markPertinent(min.meetingId, id));
      }
      for (const d of st.decisions) {
        d.sourceSegmentIds.forEach((id) => markPertinent(min.meetingId, id));
      }
      for (const p of st.proposals) {
        p.sourceSegmentIds.forEach((id) => markPertinent(min.meetingId, id));
      }
    }
  }

  for (const a of snapshot.actionItems) {
    if (allowedMeetingIds.has(a.meetingId)) {
      (a.sourceSegmentIds ?? []).forEach((id) => markPertinent(a.meetingId, id));
    }
  }

  const actionCountByMeeting = new Map<string, number>();
  for (const a of snapshot.actionItems) {
    if (allowedMeetingIds.has(a.meetingId)) {
      actionCountByMeeting.set(a.meetingId, (actionCountByMeeting.get(a.meetingId) ?? 0) + 1);
    }
  }

  const meetings = scopedMeetings.slice(0, 40).map((m) => {
    const participants = snapshot.participants
      .filter((p) => p.meetingId === m.id)
      .slice(0, 40)
      .map((p) => ({ id: p.id, name: p.name, role: p.role }));
    const segs = snapshot.transcriptSegments.filter(
      (s) => s.meetingId === m.id && s.status === 'final'
    );
    const pertinentSet = pertinentSegmentIdsByMeeting.get(m.id);
    const min = minutesByMeetingId.get(m.id);
    const previewSegs = pertinentSet && pertinentSet.size > 0
      ? segs.filter((s) => pertinentSet.has(s.id)).slice(0, 40)
      : [];

    return {
      id: m.id,
      title: m.title,
      scheduledAt: m.scheduledAt,
      modality: m.modality,
      status: m.status,
      objective: m.objective.slice(0, 300),
      agendaItems: m.agendaItems.slice(0, 15).map((item) => item.slice(0, 160)),
      locationOrLink: m.locationOrLink.slice(0, 200),
      elapsedSeconds: m.elapsedSeconds,
      importStatus: m.importStatus ?? 'none',
      segmentCount: segs.length,
      hasMinutes: Boolean(min),
      minutesFinalized: Boolean(min?.finalized),
      actionCount: actionCountByMeeting.get(m.id) ?? 0,
      participants,
      segmentIds: segs.slice(0, 300).map((s) => s.id),
      segmentsPreview: previewSegs.map((s) => ({
        id: s.id,
        speakerLabel: s.speakerLabel || (s.isGap ? 'Lacuna' : 'Falante não identificado'),
        text: s.text.slice(0, 280),
      })),
    };
  });

  const minutesCatalog: NonNullable<AssistantAuthorizedScopeDTO['minutesCatalog']> = [];
  for (const m of scopedMeetings.slice(0, 40)) {
    const min = minutesByMeetingId.get(m.id);
    if (!min) continue;
    const st = min.structured;
    minutesCatalog.push({
      meetingId: m.id,
      meetingTitle: m.title,
      scheduledAt: m.scheduledAt,
      finalized: min.finalized,
      approvalStatus: st ? st.approval.status : min.finalized ? 'approved' : 'draft',
      approvedBy: st?.approval.approvedBy ?? null,
      approvedAt: st?.approval.approvedAt ?? null,
      modelUsed: min.modelUsed ?? null,
      summary: (st?.executiveSummary || min.summary || '').slice(0, 1200),
      discussionTopics: (st?.discussionByTopic ?? []).slice(0, 15).map((d) => ({
        topic: d.topic.slice(0, 160),
        summary: d.summary.slice(0, 500),
        sourceSegmentIds: d.sourceSegmentIds.slice(0, 15),
      })),
      proposals: (st?.proposals ?? []).slice(0, 15).map((p) => ({
        description: p.description.slice(0, 320),
        proposedBy: p.proposedBy ?? null,
        sourceSegmentIds: p.sourceSegmentIds.slice(0, 12),
      })),
      decisions: st
        ? st.decisions.slice(0, 20).map((d) => ({
            description: d.description.slice(0, 320),
            decidedBy: d.owner ?? null,
            sourceSegmentIds: d.sourceSegmentIds.slice(0, 12),
          }))
        : min.decisions.slice(0, 20).map((desc) => ({
            description: desc.slice(0, 320),
            decidedBy: null,
            sourceSegmentIds: [],
          })),
      referrals: st
        ? st.referrals.slice(0, 20).map((r) => ({
            description: r.description.slice(0, 320),
            ownerName: r.owner ?? null,
            dueDateExpression: null,
            dueDateIso: null,
            sourceSegmentIds: r.sourceSegmentIds.slice(0, 12),
          }))
        : min.nextSteps.slice(0, 20).map((desc) => ({
            description: desc.slice(0, 320),
            ownerName: null,
            dueDateExpression: null,
            dueDateIso: null,
            sourceSegmentIds: [],
          })),
      pendingItems: (st?.pendingItems ?? []).slice(0, 15).map((p) => ({
        description: p.description.slice(0, 320),
        ownerName: p.owner ?? null,
        sourceSegmentIds: p.sourceSegmentIds.slice(0, 12),
      })),
      gapsAndConflicts: (st?.gapsAndConflicts ?? []).slice(0, 15).map((g) => ({
        kind: g.kind,
        description: g.description.slice(0, 320),
        sourceSegmentIds: g.sourceSegmentIds.slice(0, 12),
      })),
    });
  }

  const isFilteredScope = Boolean(scopeMeetingId) || explicitIdSet !== null;

  const actionItems = snapshot.actionItems
    .filter((a) => !isFilteredScope || allowedMeetingIds.has(a.meetingId))
    .slice(0, 250)
    .map((a) => ({
      id: a.id,
      meetingId: a.meetingId,
      meetingTitle: titleByMeetingId.get(a.meetingId) ?? 'Reunião',
      title: a.title,
      description: a.description.slice(0, 400),
      assigneeName: a.assigneeName,
      dueDate: a.dueDate,
      dueDateExpression: a.dueDateExpression ?? null,
      priority: a.priority,
      status: a.status,
      sourceActionId: a.sourceActionId ?? null,
      idempotencyKey: a.idempotencyKey ?? null,
      sourceSegmentIds: a.sourceSegmentIds ?? [],
    }));

  const existingActionKeys = new Set<string>();
  for (const a of snapshot.actionItems) {
    if (a.idempotencyKey) existingActionKeys.add(a.idempotencyKey);
    if (a.sourceActionId) {
      existingActionKeys.add(buildActionIdempotencyKey(a.meetingId, a.sourceActionId));
    }
  }

  const suggestedTasks: AssistantAuthorizedScopeDTO['suggestedTasks'] = [];
  for (const min of snapshot.meetingMinutes) {
    if (!allowedMeetingIds.has(min.meetingId)) continue;
    const tasks = min.structured?.suggestedTasks ?? [];
    for (const t of tasks) {
      const key = buildActionIdempotencyKey(min.meetingId, t.id);
      suggestedTasks.push({
        meetingId: min.meetingId,
        meetingTitle: titleByMeetingId.get(min.meetingId) ?? 'Reunião',
        sourceActionId: t.id,
        title: t.title,
        description: t.description,
        assigneeName: t.assigneeName,
        dueDateExpression: t.dueDateExpression,
        dueDateIso: t.dueDateIso,
        priority: t.priority,
        sourceSegmentIds: t.sourceSegmentIds,
        alreadyAdded: Boolean(t.addedToActionPlan) || existingActionKeys.has(key),
      });
    }
  }

  const calendarEvents = snapshot.calendarEvents
    .filter((ev) => {
      if (!isFilteredScope) return true;
      return ev.meetingId ? allowedMeetingIds.has(ev.meetingId) : false;
    })
    .slice(0, 250)
    .map((ev) => ({
      id: ev.id,
      meetingId: ev.meetingId,
      meetingTitle: ev.meetingId ? (titleByMeetingId.get(ev.meetingId) ?? null) : null,
      title: ev.title,
      description: ev.description.slice(0, 400),
      startsAt: ev.startsAt,
      endsAt: ev.endsAt,
      modality: ev.modality,
      locationOrLink: ev.locationOrLink,
      status: ev.status ?? 'scheduled',
      ownerName: ev.ownerName ?? '',
      syncStatus: ev.syncStatus,
      sourceActionId: ev.sourceActionId ?? null,
      idempotencyKey: ev.idempotencyKey ?? null,
      sourceSegmentIds: ev.sourceSegmentIds ?? [],
    }));

  return {
    scopeMeetingId,
    referenceDateIso,
    meetings,
    minutesCatalog,
    retrievedChunks: retrievedChunks.slice(0, 20),
    ...(options?.retrievalMeta ? { retrievalMeta: options.retrievalMeta } : {}),
    actionItems,
    suggestedTasks: suggestedTasks.slice(0, 200),
    calendarEvents,
  };
}

export function exportSnapshotAsJson(snapshot: AppDatabaseSnapshot): void {
  const payload = {
    exportedAt: new Date().toISOString(),
    schemaVersion: 1,
    notice: 'Backup estruturado do Meeting AI. Não contém áudio bruto nem segredos de API.',
    data: snapshot,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `meeting-ai-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
