import type {
  ActionItemPriority,
  ActionItemStatus,
  CalendarEventStatus,
  MeetingModality,
} from './entities';

export type AssistantToolName =
  | 'listarReunioes'
  | 'consultarAta'
  | 'listarTarefas'
  | 'consultarAgenda'
  | 'proporCriacaoTarefa'
  | 'proporCompromisso';

export type RetrievalMode = 'lexical' | 'hybrid';

export interface RetrievedChunkDTO {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  segmentId: string;
  segmentNumber: number; // 1-based position within the meeting's final segments
  speakerLabel: string;
  timeLabel: string | null;
  text: string;
  score: number;
  lexicalScore: number;
  vectorScore?: number | null;
  matchedTerms: string[];
  retrievalMode: RetrievalMode;
  isGap?: boolean;
  isInaudible?: boolean;
}

export interface AssistantCitation {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  segmentId: string;
  segmentNumber: number;
  speakerLabel: string;
  timeLabel: string | null;
  excerpt: string;
  citedInline: boolean;
  retrievalMode?: RetrievalMode;
  score?: number;
}

export interface AuthorizedMeetingSummaryDTO {
  id: string;
  title: string;
  scheduledAt: string;
  modality: MeetingModality;
  status: string;
  objective?: string;
  agendaItems?: string[];
  locationOrLink?: string;
  elapsedSeconds?: number;
  importStatus?: string;
  segmentCount?: number;
  hasMinutes?: boolean;
  minutesFinalized?: boolean;
  actionCount?: number;
  participants: Array<{ id: string; name: string; role: string }>;
  segmentIds: string[];
  /** Apenas prévias pertinentes (trechos recuperados / evidências de atas/ações), nunca o histórico inteiro. */
  segmentsPreview: Array<{ id: string; speakerLabel: string; text: string }>;
}

export interface AuthorizedMinutesDTO {
  meetingId: string;
  meetingTitle: string;
  scheduledAt: string;
  finalized: boolean;
  approvalStatus: 'draft' | 'approved';
  approvedBy: string | null;
  approvedAt: string | null;
  modelUsed: string | null;
  summary: string;
  discussionTopics: Array<{
    topic: string;
    summary: string;
    sourceSegmentIds: string[];
  }>;
  proposals: Array<{
    description: string;
    proposedBy: string | null;
    sourceSegmentIds: string[];
  }>;
  decisions: Array<{
    description: string;
    decidedBy: string | null;
    sourceSegmentIds: string[];
  }>;
  referrals: Array<{
    description: string;
    ownerName: string | null;
    dueDateExpression: string | null;
    dueDateIso: string | null;
    sourceSegmentIds: string[];
  }>;
  pendingItems: Array<{
    description: string;
    ownerName: string | null;
    sourceSegmentIds: string[];
  }>;
  gapsAndConflicts: Array<{
    kind: string;
    description: string;
    sourceSegmentIds: string[];
  }>;
}

export interface AuthorizedActionItemDTO {
  id: string;
  meetingId: string;
  meetingTitle: string;
  title: string;
  description: string;
  assigneeName: string;
  dueDate: string | null;
  dueDateExpression: string | null;
  priority: ActionItemPriority;
  status: ActionItemStatus;
  sourceActionId: string | null;
  idempotencyKey: string | null;
  sourceSegmentIds: string[];
}

export interface AuthorizedSuggestedTaskDTO {
  meetingId: string;
  meetingTitle: string;
  sourceActionId: string;
  title: string;
  description: string | null;
  assigneeName: string | null;
  dueDateExpression: string | null;
  dueDateIso: string | null;
  priority: ActionItemPriority | null;
  sourceSegmentIds: string[];
  alreadyAdded: boolean;
}

export interface AuthorizedCalendarEventDTO {
  id: string;
  meetingId: string | null;
  meetingTitle: string | null;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  modality: MeetingModality;
  locationOrLink: string;
  status: CalendarEventStatus;
  ownerName: string;
  syncStatus: 'local_only' | 'pending_integration';
  sourceActionId: string | null;
  idempotencyKey: string | null;
  sourceSegmentIds: string[];
}

export interface RetrievalMetadataDTO {
  mode: RetrievalMode;
  queryTerms: string[];
  totalCandidatesScanned: number;
  totalMeetingsInScope: number;
  selectedChunkCount: number;
  embeddingModel?: string | null;
  fallbackReason?: string | null;
}

export interface AssistantAuthorizedScopeDTO {
  scopeMeetingId: string | null; // null = todas as reuniões autorizadas do workspace (após filtros)
  referenceDateIso: string; // YYYY-MM-DD (data local do usuário)
  meetings: AuthorizedMeetingSummaryDTO[];
  minutesCatalog?: AuthorizedMinutesDTO[];
  retrievedChunks?: RetrievedChunkDTO[];
  retrievalMeta?: RetrievalMetadataDTO;
  actionItems: AuthorizedActionItemDTO[];
  suggestedTasks: AuthorizedSuggestedTaskDTO[];
  calendarEvents: AuthorizedCalendarEventDTO[];
}

export interface PendingTaskProposal {
  proposalId: string;
  kind: 'task';
  meetingId: string;
  meetingTitle: string;
  sourceActionId: string;
  idempotencyKey: string;
  title: string;
  description: string;
  assigneeName: string | null; // null quando não informado — nunca inventado
  dueDate: string | null; // YYYY-MM-DD opcional
  dueDateExpression: string | null;
  priority: ActionItemPriority;
  status: ActionItemStatus;
  sourceSegmentIds: string[];
  evidenceSnippets: Array<{ segmentId: string; speakerLabel: string; text: string }>;
  rationale: string | null;
  alreadyExists: boolean;
  existingActionId: string | null;
  validationErrors: string[];
  warnings: string[];
}

export interface PendingCalendarProposal {
  proposalId: string;
  kind: 'calendar_event';
  meetingId: string | null;
  meetingTitle: string | null;
  sourceActionId: string;
  idempotencyKey: string;
  title: string;
  description: string;
  startsAt: string; // ISO string
  endsAt: string; // ISO string
  modality: MeetingModality;
  locationOrLink: string;
  ownerName: string | null; // null quando não informado
  status: CalendarEventStatus;
  sourceSegmentIds: string[];
  evidenceSnippets: Array<{ segmentId: string; speakerLabel: string; text: string }>;
  rationale: string | null;
  alreadyExists: boolean;
  existingEventId: string | null;
  validationErrors: string[];
  warnings: string[];
}

export interface ExecutedToolTrace {
  name: AssistantToolName;
  mode: 'read' | 'proposal_only';
  summary: string;
  resultCount?: number;
}

export interface AssistantRequestDTO {
  message: string;
  model: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  contextText?: string;
  authorizedScope: AssistantAuthorizedScopeDTO;
}

export interface AssistantResponseDTO {
  reply: string;
  model: string;
  generatedAt: string;
  toolTraces: ExecutedToolTrace[];
  citations: AssistantCitation[];
  proposals: {
    tasks: PendingTaskProposal[];
    events: PendingCalendarProposal[];
  };
}

export interface EmbeddingsRequestDTO {
  texts: string[];
}

export interface EmbeddingsResponseDTO {
  model: string;
  embeddings: number[][];
  dimensions: number;
}

export function buildActionIdempotencyKey(meetingId: string, sourceActionId: string): string {
  const cleanMeeting = meetingId.trim();
  const cleanAction = sourceActionId.trim().toLowerCase();
  return `action::${cleanMeeting}::${cleanAction}`;
}

export function buildEventIdempotencyKey(
  meetingId: string | null,
  sourceActionId: string
): string {
  const cleanMeeting = meetingId && meetingId.trim() ? meetingId.trim() : 'standalone';
  const cleanAction = sourceActionId.trim().toLowerCase();
  return `event::${cleanMeeting}::${cleanAction}`;
}
