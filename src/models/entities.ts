import type { StructuredMinutesDocument } from './minutes';
import type {
  AnyTranscriptionProviderId,
  RecordedTranscriptionProviderId,
  TranscriptionProviderId,
  TranscriptSegmentStatus,
} from './transcription';

export type NavigationSection =
  | 'dashboard'
  | 'new-meeting'
  | 'history'
  | 'action-plan'
  | 'calendar'
  | 'ai-chat'
  | 'settings';

export type MeetingModality = 'in_person' | 'online' | 'recording_import';

export type MeetingStatus = 'draft' | 'in_progress' | 'paused' | 'completed' | 'cancelled';

export type MeetingImportStatus =
  | 'none'
  | 'in_progress'
  | 'partial'
  | 'completed'
  | 'failed';

export type RecordingFileStatus =
  | 'metadata_only'
  | 'awaiting_pipeline'
  | 'queued'
  | 'validating'
  | 'extracting'
  | 'splitting'
  | 'uploading'
  | 'transcribing'
  | 'completed'
  | 'partial'
  | 'error'
  | 'cancelled';

export type ActionItemStatus = 'open' | 'in_progress' | 'done' | 'blocked';

export type ActionItemPriority = 'low' | 'medium' | 'high';

export type CalendarSyncStatus = 'local_only' | 'pending_integration';

export type CalendarEventStatus = 'scheduled' | 'confirmed' | 'completed' | 'cancelled';

export type MinutesSource = 'manual' | 'ai_assisted';

export interface Meeting {
  id: string;
  title: string;
  objective: string;
  agendaItems: string[];
  modality: MeetingModality;
  scheduledAt: string; // ISO string
  locationOrLink: string;
  status: MeetingStatus;
  importStatus?: MeetingImportStatus;
  elapsedSeconds: number;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface Participant {
  id: string;
  meetingId: string;
  name: string;
  email: string;
  role: string;
  isOrganizer: boolean;
  createdAt: string;
}

/**
 * Armazena metadados de arquivos de gravação selecionados/importados.
 * Por padrão, áudio ou vídeo bruto NÃO é salvo no navegador.
 * A retenção local ocorre somente quando o usuário marca opt-in explícito
 * (armazenada separadamente na store `retainedAudioBlobs`).
 */
export interface RecordingFile {
  id: string;
  meetingId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  status: RecordingFileStatus;
  selectedAt: string;
  note: string;
  orderIndex?: number;
  chunksTotal?: number;
  chunksCompleted?: number;
  chunksFailed?: number;
  errorMessage?: string;
  retainedLocally?: boolean;
  hadVideoStripped?: boolean;
  originalCodec?: string | null;
}

/**
 * Áudio bruto retido localmente SOMENTE mediante opt-in explícito do usuário.
 */
export interface RetainedAudioBlob {
  id: string; // mesmo id do RecordingFile
  meetingId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  blob: Blob;
  retainedAt: string;
}

export interface TranscriptSegment {
  id: string;
  meetingId: string;
  participantId: string | null;
  speakerLabel: string;
  /** Em segundos para registros manuais; null quando omitido pelo provedor de transcrição. */
  startedAtSeconds: number | null;
  text: string;
  source: 'manual' | 'live_transcription' | 'recorded_import';
  status: TranscriptSegmentStatus;
  provider: AnyTranscriptionProviderId;
  /** Posição acumulada na reunião (ms), quando conhecida de forma confiável. */
  startMs?: number;
  endMs?: number;
  /** Posição relativa ao arquivo de origem (ms), quando confiável. */
  fileStartMs?: number;
  fileEndMs?: number;
  hasReliableTimestamps?: boolean;
  speakerId?: string;
  sourceFileId?: string;
  chunkId?: string;
  isInaudible?: boolean;
  isGap?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingMinutes {
  id: string;
  meetingId: string;
  summary: string;
  decisions: string[];
  nextSteps: string[];
  structured?: StructuredMinutesDocument;
  generatedFromSegmentCount?: number;
  chunkedBatches?: number;
  validationWarnings?: string[];
  source: MinutesSource;
  modelUsed: string | null;
  finalized: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ActionItem {
  id: string;
  meetingId: string;
  assigneeParticipantId: string | null;
  assigneeName: string;
  title: string;
  description: string;
  dueDate: string | null; // YYYY-MM-DD (opcional)
  /** Expressão relativa original preservada (ex.: "próxima sprint"), quando originada de ata/proposta. */
  dueDateExpression?: string | null;
  priority: ActionItemPriority;
  status: ActionItemStatus;
  /** ID de origem da ação/sugestão na reunião para idempotência. */
  sourceActionId?: string | null;
  /** Chave idempotente composta por reunião + ID da ação (evita duplicação). */
  idempotencyKey?: string | null;
  /** IDs dos segmentos de transcrição que evidenciam esta tarefa. */
  sourceSegmentIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CalendarEvent {
  id: string;
  meetingId: string | null;
  title: string;
  description: string;
  startsAt: string; // ISO string
  endsAt: string; // ISO string
  modality: MeetingModality;
  locationOrLink: string;
  status?: CalendarEventStatus;
  /** Responsável ou organizador opcional do compromisso (nunca inventado). */
  ownerName?: string;
  syncStatus: CalendarSyncStatus;
  /** ID de origem da ação/sugestão para idempotência. */
  sourceActionId?: string | null;
  /** Chave idempotente composta por reunião + ID da ação (evita duplicação). */
  idempotencyKey?: string | null;
  /** IDs dos segmentos de transcrição que evidenciam este compromisso. */
  sourceSegmentIds?: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Preferências operacionais não sensíveis.
 * Chaves de API, tokens e segredos são mantidos exclusivamente no servidor.
 */
export interface ProviderSettings {
  id: 'default';
  preferredProvider: 'gemini_server';
  textModel: string;
  transcriptionProvider: TranscriptionProviderId;
  transcriptionModel: string;
  transcriptionLanguage: 'pt-BR';
  autoDetectLanguage: boolean;
  recordedProvider: RecordedTranscriptionProviderId;
  recordedModel: string;
  recordedAutoDetectLanguage: boolean;
  calendarProvider: 'not_configured';
  defaultLanguage: 'pt-BR';
  workspaceName: string;
  autoCreateCalendarEvent: boolean;
  storeRawAudioLocally: false;
  updatedAt: string;
}

export interface AppDatabaseSnapshot {
  meetings: Meeting[];
  participants: Participant[];
  recordingFiles: RecordingFile[];
  transcriptSegments: TranscriptSegment[];
  meetingMinutes: MeetingMinutes[];
  actionItems: ActionItem[];
  calendarEvents: CalendarEvent[];
  providerSettings: ProviderSettings;
}

export interface DashboardMetrics {
  totalMeetings: number;
  completedMeetings: number;
  activeMeetings: number;
  totalParticipants: number;
  pendingActions: number;
  completedActions: number;
  overdueActions: number;
  finalizedMinutes: number;
  upcomingEvents: number;
  totalTranscriptSegments: number;
  totalRecordedMetadataFiles: number;
}

export interface RuntimeCapabilities {
  serverRuntime: string;
  aiConfigured: boolean;
  allowedModels: string[];
  defaultModel: string;
  embeddingModel?: string | null;
  ffmpegAvailable?: boolean;
  features: {
    realTimeAudioCapture: boolean;
    automaticTranscription: boolean;
    recordedFileTranscription?: boolean;
    mediaFileStorage: boolean;
    externalCalendarSync: boolean;
    serverSideAiChat: boolean;
    serverSideMinutesDraft: boolean;
    vectorEmbeddings?: boolean;
  };
}

export const MODALITY_LABELS: Record<MeetingModality, string> = {
  in_person: 'Presencial',
  online: 'Online',
  recording_import: 'Importação de gravação',
};

export const MEETING_STATUS_LABELS: Record<MeetingStatus, string> = {
  draft: 'Rascunho',
  in_progress: 'Em andamento',
  paused: 'Pausada',
  completed: 'Encerrada',
  cancelled: 'Cancelada',
};

export const MEETING_IMPORT_STATUS_LABELS: Record<MeetingImportStatus, string> = {
  none: 'Sem importação',
  in_progress: 'Importando gravações',
  partial: 'Importação parcial',
  completed: 'Importação concluída',
  failed: 'Falha na importação',
};

export const ACTION_STATUS_LABELS: Record<ActionItemStatus, string> = {
  open: 'Aberta',
  in_progress: 'Em andamento',
  done: 'Concluída',
  blocked: 'Bloqueada',
};

export const ACTION_PRIORITY_LABELS: Record<ActionItemPriority, string> = {
  low: 'Baixa',
  medium: 'Média',
  high: 'Alta',
};

export const CALENDAR_EVENT_STATUS_LABELS: Record<CalendarEventStatus, string> = {
  scheduled: 'Agendado',
  confirmed: 'Confirmado',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

export const RECORDING_STATUS_LABELS: Record<RecordingFileStatus, string> = {
  metadata_only: 'Somente metadados',
  awaiting_pipeline: 'Aguardando processamento',
  queued: 'Na fila',
  validating: 'Validando',
  extracting: 'Extraindo áudio',
  splitting: 'Dividindo em blocos',
  uploading: 'Enviando',
  transcribing: 'Transcrevendo',
  completed: 'Concluído',
  partial: 'Parcial',
  error: 'Erro',
  cancelled: 'Cancelado',
};

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  id: 'default',
  preferredProvider: 'gemini_server',
  textModel: 'gemini-4-hydrogen',
  transcriptionProvider: 'gemini_live',
  transcriptionModel: 'gemini-3.5-transcribe-live',
  transcriptionLanguage: 'pt-BR',
  autoDetectLanguage: false,
  recordedProvider: 'gemini_recorded',
  recordedModel: 'gemini-3.5-transcribe',
  recordedAutoDetectLanguage: false,
  calendarProvider: 'not_configured',
  defaultLanguage: 'pt-BR',
  workspaceName: 'Workspace principal',
  autoCreateCalendarEvent: true,
  storeRawAudioLocally: false,
  updatedAt: new Date(0).toISOString(),
};
