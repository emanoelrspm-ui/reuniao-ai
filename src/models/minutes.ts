export type ProposalStatus = 'em_discussao' | 'sem_consenso' | 'adiada' | 'rejeitada';

export type GapOrConflictKind =
  | 'lacuna'
  | 'conflito'
  | 'inaudivel'
  | 'importacao_parcial';

export type MinutesTaskPriority = 'low' | 'medium' | 'high';

export type MinutesApprovalStatus = 'draft' | 'approved';

export interface MinutesConfirmedParticipant {
  name: string;
  role: string | null;
  isOrganizer: boolean;
}

export interface MinutesDiscussionTopic {
  id: string;
  topic: string;
  summary: string;
  keyPoints: string[];
  sourceSegmentIds: string[];
}

export interface MinutesProposal {
  id: string;
  description: string;
  proposedBy: string | null;
  status: ProposalStatus;
  sourceSegmentIds: string[];
}

export interface MinutesDecision {
  id: string;
  description: string;
  rationale: string | null;
  owner: string | null;
  sourceSegmentIds: string[];
}

export interface MinutesReferral {
  id: string;
  description: string;
  owner: string | null;
  sourceSegmentIds: string[];
}

export interface MinutesSuggestedTask {
  id: string;
  title: string;
  description: string | null;
  assigneeName: string | null;
  /** Expressão original falada (ex.: "sexta-feira que vem", "em 15 dias"). */
  dueDateExpression: string | null;
  /** Data absoluta YYYY-MM-DD SOMENTE quando inequívoca em relação à data da reunião. */
  dueDateIso: string | null;
  priority: MinutesTaskPriority | null;
  sourceSegmentIds: string[];
  /** Controle local: só se torna true quando o usuário clica explicitamente para adicionar ao Plano de ação. */
  addedToActionPlan?: boolean;
}

export interface MinutesPendingItem {
  id: string;
  description: string;
  owner: string | null;
  sourceSegmentIds: string[];
}

export interface MinutesGapOrConflict {
  id: string;
  kind: GapOrConflictKind;
  description: string;
  sourceSegmentIds: string[];
}

export interface MinutesApprovalInfo {
  status: MinutesApprovalStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  note: string | null;
  revisionCount: number;
}

export interface StructuredMinutesDocument {
  schemaVersion: 1;
  title: string;
  date: string | null; // YYYY-MM-DD
  startTime: string | null; // HH:mm
  endTime: string | null; // HH:mm
  modality: string;
  locationOrLink: string | null;
  confirmedParticipants: MinutesConfirmedParticipant[];
  objective: string | null;
  agenda: string[];
  executiveSummary: string;
  discussionByTopic: MinutesDiscussionTopic[];
  proposals: MinutesProposal[];
  decisions: MinutesDecision[];
  referrals: MinutesReferral[];
  suggestedTasks: MinutesSuggestedTask[];
  pendingItems: MinutesPendingItem[];
  gapsAndConflicts: MinutesGapOrConflict[];
  approval: MinutesApprovalInfo;
}

export interface MinutesInputSegmentDTO {
  id: string;
  speakerLabel: string;
  text: string;
  startMs?: number | null;
  endMs?: number | null;
  startedAtSeconds?: number | null;
  sourceFileName?: string | null;
  isGap?: boolean;
  isInaudible?: boolean;
}

export interface GenerateMinutesRequestDTO {
  model: string;
  metadata: {
    meetingId: string;
    title: string;
    scheduledAtIso: string;
    referenceDateIso: string | null; // YYYY-MM-DD (data local da reunião)
    startTime: string | null; // HH:mm
    endTime: string | null; // HH:mm
    elapsedSeconds: number;
    modalityLabel: string;
    locationOrLink: string | null;
    objective: string | null;
    agendaItems: string[];
    notes: string | null;
    importStatus: 'none' | 'in_progress' | 'partial' | 'completed' | 'failed';
    confirmedParticipants: MinutesConfirmedParticipant[];
  };
  finalSegments: MinutesInputSegmentDTO[];
}

export interface GenerateMinutesResponseDTO {
  structured: StructuredMinutesDocument;
  summary: string;
  decisions: string[];
  nextSteps: string[];
  model: string;
  generatedAt: string;
  segmentCountUsed: number;
  chunkedProcessing: {
    used: boolean;
    batches: number;
  };
  validationWarnings: string[];
}

export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  em_discussao: 'Em discussão',
  sem_consenso: 'Sem consenso',
  adiada: 'Adiada',
  rejeitada: 'Rejeitada',
};

export const GAP_KIND_LABELS: Record<GapOrConflictKind, string> = {
  lacuna: 'Lacuna',
  conflito: 'Conflito',
  inaudivel: 'Trecho inaudível',
  importacao_parcial: 'Importação parcial',
};

const VALID_PROPOSAL_STATUSES = new Set<ProposalStatus>([
  'em_discussao',
  'sem_consenso',
  'adiada',
  'rejeitada',
]);

const VALID_GAP_KINDS = new Set<GapOrConflictKind>([
  'lacuna',
  'conflito',
  'inaudivel',
  'importacao_parcial',
]);

const VALID_PRIORITIES = new Set<MinutesTaskPriority>(['low', 'medium', 'high']);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^\d{2}:\d{2}$/;

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!ISO_DATE_RE.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function asNullableString(val: unknown, maxLen = 4000): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
    return null;
  }
  return trimmed.slice(0, maxLen);
}

function asRequiredString(val: unknown, fallback: string, maxLen = 4000): string {
  return asNullableString(val, maxLen) ?? fallback;
}

function asStringArray(val: unknown, maxItems = 100, maxLen = 1000): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val.slice(0, maxItems)) {
    const s = asNullableString(item, maxLen);
    if (s) out.push(s);
  }
  return out;
}

function filterValidSegmentIds(
  raw: unknown,
  allowedIds: Set<string>,
  droppedCounter: { count: number }
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id) continue;
    if (allowedIds.has(id)) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    } else {
      droppedCounter.count += 1;
    }
  }
  return out;
}

/**
 * Validação rigorosa em código do JSON retornado pelo Structured Output do Gemini.
 * - Rejeita payload que não seja objeto JSON.
 * - Garante tipos, nulabilidade e formatos (YYYY-MM-DD / HH:mm).
 * - Filtra sourceSegmentIds contra os IDs reais dos segmentos finais enviados.
 * - Preserva metadados reais (título, data, modalidade, participantes confirmados) sem permitir invenção.
 */
export function validateAndNormalizeMinutesOutput(params: {
  raw: unknown;
  metadata: GenerateMinutesRequestDTO['metadata'];
  allowedSegmentIds: Set<string>;
  existingGapSegments: Array<{ id: string; text: string; isGap?: boolean; isInaudible?: boolean }>;
}): { document: StructuredMinutesDocument; warnings: string[] } {
  const { raw, metadata, allowedSegmentIds, existingGapSegments } = params;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Saída estruturada inválida: esperado objeto JSON.');
  }

  const obj = raw as Record<string, unknown>;
  const warnings: string[] = [];
  const dropped = { count: 0 };

  const discussionByTopic: MinutesDiscussionTopic[] = Array.isArray(obj.discussionByTopic)
    ? obj.discussionByTopic
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 60)
        .map((item, idx) => ({
          id: `topic_${idx + 1}`,
          topic: asRequiredString(item.topic, `Assunto ${idx + 1}`, 300),
          summary: asRequiredString(item.summary, 'Sem detalhamento registrado.', 3000),
          keyPoints: asStringArray(item.keyPoints, 25, 600),
          sourceSegmentIds: filterValidSegmentIds(item.sourceSegmentIds, allowedSegmentIds, dropped),
        }))
    : [];

  const proposals: MinutesProposal[] = Array.isArray(obj.proposals)
    ? obj.proposals
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 80)
        .map((item, idx) => {
          const rawStatus = typeof item.status === 'string' ? item.status.trim() : '';
          const status: ProposalStatus = VALID_PROPOSAL_STATUSES.has(rawStatus as ProposalStatus)
            ? (rawStatus as ProposalStatus)
            : 'em_discussao';
          return {
            id: `prop_${idx + 1}`,
            description: asRequiredString(item.description, '', 1200),
            proposedBy: asNullableString(item.proposedBy, 160),
            status,
            sourceSegmentIds: filterValidSegmentIds(
              item.sourceSegmentIds,
              allowedSegmentIds,
              dropped
            ),
          };
        })
        .filter((p) => p.description.length > 0)
    : [];

  const decisions: MinutesDecision[] = Array.isArray(obj.decisions)
    ? obj.decisions
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 80)
        .map((item, idx) => ({
          id: `dec_${idx + 1}`,
          description: asRequiredString(item.description, '', 1200),
          rationale: asNullableString(item.rationale, 1000),
          owner: asNullableString(item.owner, 160),
          sourceSegmentIds: filterValidSegmentIds(
            item.sourceSegmentIds,
            allowedSegmentIds,
            dropped
          ),
        }))
        .filter((d) => d.description.length > 0)
    : [];

  const referrals: MinutesReferral[] = Array.isArray(obj.referrals)
    ? obj.referrals
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 80)
        .map((item, idx) => ({
          id: `ref_${idx + 1}`,
          description: asRequiredString(item.description, '', 1200),
          owner: asNullableString(item.owner, 160),
          sourceSegmentIds: filterValidSegmentIds(
            item.sourceSegmentIds,
            allowedSegmentIds,
            dropped
          ),
        }))
        .filter((r) => r.description.length > 0)
    : [];

  let droppedInvalidDates = 0;
  const suggestedTasks: MinutesSuggestedTask[] = Array.isArray(obj.suggestedTasks)
    ? obj.suggestedTasks
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 80)
        .map((item, idx) => {
          const rawDueIso = asNullableString(item.dueDateIso, 32);
          let dueDateIso: string | null = null;
          if (rawDueIso !== null) {
            if (isValidIsoDate(rawDueIso)) {
              dueDateIso = rawDueIso;
            } else {
              droppedInvalidDates += 1;
            }
          }
          const rawPriority = typeof item.priority === 'string' ? item.priority.trim() : '';
          const priority: MinutesTaskPriority | null = VALID_PRIORITIES.has(
            rawPriority as MinutesTaskPriority
          )
            ? (rawPriority as MinutesTaskPriority)
            : null;
          return {
            id: `task_${idx + 1}`,
            title: asRequiredString(item.title, '', 300),
            description: asNullableString(item.description, 1000),
            assigneeName: asNullableString(item.assigneeName, 160),
            dueDateExpression: asNullableString(item.dueDateExpression, 200),
            dueDateIso,
            priority,
            sourceSegmentIds: filterValidSegmentIds(
              item.sourceSegmentIds,
              allowedSegmentIds,
              dropped
            ),
            addedToActionPlan: false,
          };
        })
        .filter((t) => t.title.length > 0)
    : [];

  const pendingItems: MinutesPendingItem[] = Array.isArray(obj.pendingItems)
    ? obj.pendingItems
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 80)
        .map((item, idx) => ({
          id: `pend_${idx + 1}`,
          description: asRequiredString(item.description, '', 1000),
          owner: asNullableString(item.owner, 160),
          sourceSegmentIds: filterValidSegmentIds(
            item.sourceSegmentIds,
            allowedSegmentIds,
            dropped
          ),
        }))
        .filter((p) => p.description.length > 0)
    : [];

  const gapsAndConflicts: MinutesGapOrConflict[] = Array.isArray(obj.gapsAndConflicts)
    ? obj.gapsAndConflicts
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 80)
        .map((item, idx) => {
          const rawKind = typeof item.kind === 'string' ? item.kind.trim() : '';
          const kind: GapOrConflictKind = VALID_GAP_KINDS.has(rawKind as GapOrConflictKind)
            ? (rawKind as GapOrConflictKind)
            : 'lacuna';
          return {
            id: `gap_${idx + 1}`,
            kind,
            description: asRequiredString(item.description, '', 1000),
            sourceSegmentIds: filterValidSegmentIds(
              item.sourceSegmentIds,
              allowedSegmentIds,
              dropped
            ),
          };
        })
        .filter((g) => g.description.length > 0)
    : [];

  // Garante sinalização de importação parcial mesmo que o modelo não tenha incluído.
  if (
    metadata.importStatus === 'partial' &&
    !gapsAndConflicts.some((g) => g.kind === 'importacao_parcial')
  ) {
    gapsAndConflicts.unshift({
      id: 'gap_import_partial',
      kind: 'importacao_parcial',
      description:
        'A importação de gravações desta reunião está parcial; há blocos ou arquivos com falha/cancelamento. Informações ausentes podem existir fora do trecho transcrito.',
      sourceSegmentIds: [],
    });
  }

  // Garante preservação de lacunas e trechos [inaudível] registrados nos segmentos finais.
  const referencedGapSegIds = new Set(gapsAndConflicts.flatMap((g) => g.sourceSegmentIds));
  for (const seg of existingGapSegments) {
    if (referencedGapSegIds.has(seg.id)) continue;
    gapsAndConflicts.push({
      id: `gap_seg_${gapsAndConflicts.length + 1}`,
      kind: seg.isGap ? 'lacuna' : 'inaudivel',
      description: seg.isGap
        ? `Lacuna registrada na transcrição: ${seg.text.slice(0, 260)}`
        : 'Segmento contém marcação de trecho inaudível ([inaudível]).',
      sourceSegmentIds: allowedSegmentIds.has(seg.id) ? [seg.id] : [],
    });
  }

  if (dropped.count > 0) {
    warnings.push(
      `${dropped.count} referência(s) de ID de segmento inválida(s) foi(ram) descartada(s) na validação do servidor.`
    );
  }
  if (droppedInvalidDates > 0) {
    warnings.push(
      `${droppedInvalidDates} data(s) absoluta(s) malformada(s) foi(ram) convertida(s) para null; a expressão original foi preservada.`
    );
  }

  const startTime =
    metadata.startTime && HHMM_RE.test(metadata.startTime) ? metadata.startTime : null;
  const endTime =
    metadata.endTime && HHMM_RE.test(metadata.endTime) ? metadata.endTime : null;
  const date = isValidIsoDate(metadata.referenceDateIso) ? metadata.referenceDateIso : null;

  const executiveSummary = asRequiredString(
    obj.executiveSummary,
    'Sem resumo executivo disponível com base nos registros fornecidos.',
    4000
  );

  // Metadados factuais (título, data, horários, modalidade, participantes confirmados)
  // vêm SEMPRE dos registros reais da reunião — nunca inventados pelo modelo.
  const document: StructuredMinutesDocument = {
    schemaVersion: 1,
    title: metadata.title.trim() || 'Reunião sem título',
    date,
    startTime,
    endTime,
    modality: metadata.modalityLabel,
    locationOrLink: asNullableString(metadata.locationOrLink, 500),
    confirmedParticipants: metadata.confirmedParticipants.map((p) => ({
      name: p.name.trim(),
      role: asNullableString(p.role, 120),
      isOrganizer: Boolean(p.isOrganizer),
    })),
    objective: asNullableString(metadata.objective, 1500),
    agenda: metadata.agendaItems.map((a) => a.trim()).filter(Boolean),
    executiveSummary,
    discussionByTopic,
    proposals,
    decisions,
    referrals,
    suggestedTasks,
    pendingItems,
    gapsAndConflicts,
    approval: {
      status: 'draft',
      approvedBy: null,
      approvedAt: null,
      note: null,
      revisionCount: 1,
    },
  };

  return { document, warnings };
}

export function createEmptyStructuredMinutes(params: {
  title: string;
  scheduledAtIso: string;
  elapsedSeconds: number;
  modalityLabel: string;
  locationOrLink: string;
  objective: string;
  agendaItems: string[];
  confirmedParticipants: MinutesConfirmedParticipant[];
  legacySummary?: string;
  legacyDecisions?: string[];
  legacyNextSteps?: string[];
  legacyFinalized?: boolean;
}): StructuredMinutesDocument {
  const dt = new Date(params.scheduledAtIso);
  const validDt = !Number.isNaN(dt.getTime());
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const date = validDt
    ? `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
    : null;
  const startTime = validDt ? `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}` : null;
  const endTime =
    validDt && params.elapsedSeconds > 0
      ? (() => {
          const endDt = new Date(dt.getTime() + params.elapsedSeconds * 1000);
          return `${pad2(endDt.getHours())}:${pad2(endDt.getMinutes())}`;
        })()
      : null;

  return {
    schemaVersion: 1,
    title: params.title,
    date,
    startTime,
    endTime,
    modality: params.modalityLabel,
    locationOrLink: params.locationOrLink.trim() || null,
    confirmedParticipants: params.confirmedParticipants,
    objective: params.objective.trim() || null,
    agenda: params.agendaItems,
    executiveSummary: params.legacySummary ?? '',
    discussionByTopic: [],
    proposals: [],
    decisions: (params.legacyDecisions ?? []).map((desc, idx) => ({
      id: `dec_${idx + 1}`,
      description: desc,
      rationale: null,
      owner: null,
      sourceSegmentIds: [],
    })),
    referrals: (params.legacyNextSteps ?? []).map((desc, idx) => ({
      id: `ref_${idx + 1}`,
      description: desc,
      owner: null,
      sourceSegmentIds: [],
    })),
    suggestedTasks: [],
    pendingItems: [],
    gapsAndConflicts: [],
    approval: {
      status: params.legacyFinalized ? 'approved' : 'draft',
      approvedBy: null,
      approvedAt: null,
      note: null,
      revisionCount: 1,
    },
  };
}
