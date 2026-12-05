import { useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  FileText,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { buildActionIdempotencyKey } from '../models/assistant';
import {
  ACTION_PRIORITY_LABELS,
  ACTION_STATUS_LABELS,
  type ActionItem,
  type ActionItemPriority,
  type ActionItemStatus,
  type AppDatabaseSnapshot,
  type RuntimeCapabilities,
  type TranscriptSegment,
} from '../models/entities';
import { formatDatePtBr, isOverdueDate, statusColorClass } from '../models/formatters';
import {
  createActionItemIdempotent,
  removeActionItem,
  saveActionItem,
  saveMeetingMinutes,
} from '../services/repositories';
import { ConfirmDialog, EmptyState, ErrorBanner } from './SharedUI';
import { WorkspaceAssistantBar } from './WorkspaceAssistantBar';

type DueFilter = 'all' | 'overdue' | 'today' | 'next_7_days' | 'with_due' | 'no_due';
type ActionPlanTab = 'confirmed' | 'suggested';

interface SuggestedTaskRow {
  rowKey: string; // meetingId::taskId
  idempotencyKey: string;
  meetingId: string;
  meetingTitle: string;
  sourceActionId: string;
  title: string;
  description: string;
  assigneeName: string;
  dueDate: string;
  dueDateExpression: string | null;
  priority: ActionItemPriority;
  sourceSegmentIds: string[];
  alreadyAdded: boolean;
}

interface ActionPlanViewProps {
  snapshot: AppDatabaseSnapshot;
  capabilities: RuntimeCapabilities | null;
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
  onOpenMeeting: (meetingId: string) => void;
  onCreateMeeting: () => void;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function ActionPlanView({
  snapshot,
  capabilities,
  onRefresh,
  onNotify,
  onOpenMeeting,
  onCreateMeeting,
}: ActionPlanViewProps) {
  const [activeTab, setActiveTab] = useState<ActionPlanTab>('confirmed');
  const [assistantOpen, setAssistantOpen] = useState(false);

  // Filtros de tarefas confirmadas
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ActionItemStatus | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState<ActionItemPriority | 'all'>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [dueFilter, setDueFilter] = useState<DueFilter>('all');
  const [meetingFilter, setMeetingFilter] = useState<string>('all');
  const [expandedEvidenceId, setExpandedEvidenceId] = useState<string | null>(null);

  // Estado CRUD
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ActionItem | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ActionItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [meetingId, setMeetingId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assigneeParticipantId, setAssigneeParticipantId] = useState('');
  const [assigneeName, setAssigneeName] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<ActionItemPriority>('medium');
  const [status, setStatus] = useState<ActionItemStatus>('open');

  // Estado de revisão/edição de tarefas sugeridas das atas
  const [suggestedMeetingFilter, setSuggestedMeetingFilter] = useState<string>('all');
  const [showAlreadyAdded, setShowAlreadyAdded] = useState(false);
  const [suggestedEdits, setSuggestedEdits] = useState<
    Record<string, Partial<SuggestedTaskRow>>
  >({});
  const [selectedSuggested, setSelectedSuggested] = useState<Record<string, boolean>>({});
  const [confirmingSuggested, setConfirmingSuggested] = useState(false);

  const meetingMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of snapshot.meetings) map.set(m.id, m.title);
    return map;
  }, [snapshot.meetings]);

  const segmentsById = useMemo(() => {
    const map = new Map<string, TranscriptSegment>();
    for (const s of snapshot.transcriptSegments) map.set(s.id, s);
    return map;
  }, [snapshot.transcriptSegments]);

  const existingIdempotencyKeys = useMemo(() => {
    const set = new Set<string>();
    for (const a of snapshot.actionItems) {
      if (a.idempotencyKey) set.add(a.idempotencyKey);
      if (a.sourceActionId) {
        set.add(buildActionIdempotencyKey(a.meetingId, a.sourceActionId));
      }
    }
    return set;
  }, [snapshot.actionItems]);

  const uniqueAssignees = useMemo(() => {
    const set = new Set<string>();
    for (const a of snapshot.actionItems) {
      const clean = a.assigneeName.trim();
      if (clean) set.add(clean);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [snapshot.actionItems]);

  const meetingParticipants = useMemo(
    () => snapshot.participants.filter((p) => p.meetingId === meetingId),
    [snapshot.participants, meetingId]
  );

  // Tarefas sugeridas extraídas de todas as atas estruturadas
  const baseSuggestedRows = useMemo<SuggestedTaskRow[]>(() => {
    const rows: SuggestedTaskRow[] = [];
    for (const min of snapshot.meetingMinutes) {
      const mTitle = meetingMap.get(min.meetingId);
      if (!mTitle) continue;
      const tasks = min.structured?.suggestedTasks ?? [];
      for (const t of tasks) {
        const key = buildActionIdempotencyKey(min.meetingId, t.id);
        rows.push({
          rowKey: `${min.meetingId}::${t.id}`,
          idempotencyKey: key,
          meetingId: min.meetingId,
          meetingTitle: mTitle,
          sourceActionId: t.id,
          title: t.title,
          description: t.description ?? '',
          assigneeName: t.assigneeName ?? '',
          dueDate: t.dueDateIso ?? '',
          dueDateExpression: t.dueDateExpression ?? null,
          priority: t.priority ?? 'medium',
          sourceSegmentIds: t.sourceSegmentIds ?? [],
          alreadyAdded: Boolean(t.addedToActionPlan) || existingIdempotencyKeys.has(key),
        });
      }
    }
    return rows;
  }, [snapshot.meetingMinutes, meetingMap, existingIdempotencyKeys]);

  const pendingSuggestedCount = useMemo(
    () => baseSuggestedRows.filter((r) => !r.alreadyAdded).length,
    [baseSuggestedRows]
  );

  const visibleSuggestedRows = useMemo(() => {
    return baseSuggestedRows
      .filter((r) => {
        if (!showAlreadyAdded && r.alreadyAdded) return false;
        if (suggestedMeetingFilter !== 'all' && r.meetingId !== suggestedMeetingFilter) {
          return false;
        }
        return true;
      })
      .map((r) => ({
        ...r,
        ...(suggestedEdits[r.rowKey] ?? {}),
      }));
  }, [baseSuggestedRows, showAlreadyAdded, suggestedMeetingFilter, suggestedEdits]);

  const pendingVisibleSuggested = useMemo(
    () => visibleSuggestedRows.filter((r) => !r.alreadyAdded),
    [visibleSuggestedRows]
  );

  const selectedSuggestedRows = useMemo(
    () => pendingVisibleSuggested.filter((r) => Boolean(selectedSuggested[r.rowKey])),
    [pendingVisibleSuggested, selectedSuggested]
  );

  const todayIso = getLocalTodayIso();
  const plus7Iso = addDaysIso(todayIso, 7);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snapshot.actionItems.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      if (meetingFilter !== 'all' && item.meetingId !== meetingFilter) return false;
      if (assigneeFilter === '__unassigned__') {
        if (item.assigneeName.trim()) return false;
      } else if (assigneeFilter !== 'all' && item.assigneeName.trim() !== assigneeFilter) {
        return false;
      }
      if (dueFilter === 'overdue') {
        if (!isOverdueDate(item.dueDate, item.status === 'done')) return false;
      } else if (dueFilter === 'today') {
        if (item.dueDate !== todayIso) return false;
      } else if (dueFilter === 'next_7_days') {
        if (!item.dueDate || item.dueDate < todayIso || item.dueDate > plus7Iso) return false;
      } else if (dueFilter === 'with_due') {
        if (!item.dueDate) return false;
      } else if (dueFilter === 'no_due') {
        if (item.dueDate) return false;
      }
      if (!q) return true;
      const mTitle = (meetingMap.get(item.meetingId) ?? '').toLowerCase();
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.assigneeName.toLowerCase().includes(q) ||
        (item.dueDateExpression ?? '').toLowerCase().includes(q) ||
        mTitle.includes(q)
      );
    });
  }, [
    snapshot.actionItems,
    search,
    statusFilter,
    priorityFilter,
    meetingFilter,
    assigneeFilter,
    dueFilter,
    todayIso,
    plus7Iso,
    meetingMap,
  ]);

  const counts = useMemo(() => {
    let pending = 0;
    let done = 0;
    let overdue = 0;
    for (const a of snapshot.actionItems) {
      if (a.status === 'done') done++;
      else {
        pending++;
        if (isOverdueDate(a.dueDate, false)) overdue++;
      }
    }
    return { pending, done, overdue };
  }, [snapshot.actionItems]);

  const hasActiveFilters =
    Boolean(search.trim()) ||
    statusFilter !== 'all' ||
    priorityFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    dueFilter !== 'all' ||
    meetingFilter !== 'all';

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setAssigneeFilter('all');
    setDueFilter('all');
    setMeetingFilter('all');
  };

  const openCreateForm = () => {
    setEditing(null);
    setMeetingId(meetingFilter !== 'all' ? meetingFilter : (snapshot.meetings[0]?.id ?? ''));
    setTitle('');
    setDescription('');
    setAssigneeParticipantId('');
    setAssigneeName('');
    setDueDate('');
    setPriority('medium');
    setStatus('open');
    setError(null);
    setFormOpen(true);
  };

  const openEditForm = (item: ActionItem) => {
    setEditing(item);
    setMeetingId(item.meetingId);
    setTitle(item.title);
    setDescription(item.description);
    setAssigneeParticipantId(item.assigneeParticipantId ?? '');
    setAssigneeName(item.assigneeName);
    setDueDate(item.dueDate ?? '');
    setPriority(item.priority);
    setStatus(item.status);
    setError(null);
    setFormOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!meetingId) {
      setError('Selecione a reunião vinculada a este item de ação.');
      return;
    }
    if (!title.trim()) {
      setError('Informe o título da ação.');
      return;
    }
    setError(null);
    try {
      const linked = meetingParticipants.find((p) => p.id === assigneeParticipantId);
      await saveActionItem({
        id: editing?.id,
        createdAt: editing?.createdAt,
        meetingId,
        assigneeParticipantId: linked ? linked.id : null,
        assigneeName: linked ? linked.name : assigneeName.trim(),
        title: title.trim(),
        description: description.trim(),
        dueDate: dueDate || null,
        dueDateExpression: editing?.dueDateExpression,
        priority,
        status,
        sourceActionId: editing?.sourceActionId,
        idempotencyKey: editing?.idempotencyKey,
        sourceSegmentIds: editing?.sourceSegmentIds,
      });
      setFormOpen(false);
      setEditing(null);
      await onRefresh();
      onNotify(editing ? 'Ação atualizada.' : 'Ação criada.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar item de ação.');
    }
  };

  const handleQuickStatus = async (item: ActionItem, nextStatus: ActionItemStatus) => {
    try {
      await saveActionItem({ ...item, status: nextStatus });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status.');
    }
  };

  const updateSuggestedRow = (rowKey: string, patch: Partial<SuggestedTaskRow>) => {
    setSuggestedEdits((prev) => ({
      ...prev,
      [rowKey]: { ...(prev[rowKey] ?? {}), ...patch },
    }));
  };

  const confirmSuggestedRows = async (rows: SuggestedTaskRow[]) => {
    const validRows = rows.filter((r) => !r.alreadyAdded && r.title.trim().length > 0);
    if (validRows.length === 0) {
      setError('Selecione ao menos uma tarefa sugerida com título preenchido.');
      return;
    }
    setError(null);
    setConfirmingSuggested(true);
    let createdCount = 0;
    let duplicateCount = 0;
    const touchedByMeeting = new Map<string, Set<string>>();

    try {
      for (const row of validRows) {
        const cleanAssignee = row.assigneeName.trim();
        const participants = snapshot.participants.filter((p) => p.meetingId === row.meetingId);
        const matched = cleanAssignee
          ? participants.find(
              (p) => p.name.trim().toLowerCase() === cleanAssignee.toLowerCase()
            )
          : undefined;

        const res = await createActionItemIdempotent({
          meetingId: row.meetingId,
          sourceActionId: row.sourceActionId,
          assigneeParticipantId: matched ? matched.id : null,
          assigneeName:
            matched
              ? matched.name
              : cleanAssignee && cleanAssignee.toLowerCase() !== 'a definir'
                ? cleanAssignee
                : '',
          title: row.title.trim(),
          description: row.description.trim(),
          dueDate: row.dueDate.trim() ? row.dueDate.trim() : null,
          dueDateExpression: row.dueDateExpression,
          priority: row.priority,
          status: 'open',
          sourceSegmentIds: row.sourceSegmentIds,
        });

        if (res.created) createdCount++;
        if (res.duplicate) duplicateCount++;

        const set = touchedByMeeting.get(row.meetingId) ?? new Set<string>();
        set.add(row.sourceActionId);
        touchedByMeeting.set(row.meetingId, set);
      }

      // Atualiza flag visual `addedToActionPlan` nas atas correspondentes
      for (const [mId, actionIds] of touchedByMeeting.entries()) {
        const min = snapshot.meetingMinutes.find((m) => m.meetingId === mId);
        if (!min?.structured) continue;
        await saveMeetingMinutes({
          ...min,
          structured: {
            ...min.structured,
            suggestedTasks: min.structured.suggestedTasks.map((t) =>
              actionIds.has(t.id) ? { ...t, addedToActionPlan: true } : t
            ),
          },
        });
      }

      setSelectedSuggested((prev) => {
        const next = { ...prev };
        for (const r of validRows) delete next[r.rowKey];
        return next;
      });
      await onRefresh();
      onNotify(
        `${createdCount} tarefa(s) confirmada(s) no Plano de ação${
          duplicateCount > 0
            ? ` · ${duplicateCount} já existente(s) preservada(s) por idempotência`
            : ''
        }.`,
        createdCount > 0 ? 'success' : 'info'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao confirmar tarefas sugeridas.'
      );
    } finally {
      setConfirmingSuggested(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
            Plano de ação
          </h1>
          <p className="mt-1 text-sm text-[#A1A6B5]">
            Gerencie tarefas, revise sugestões com evidências das atas e aprove propostas com proteção contra duplicidade.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setAssistantOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 min-h-[40px] text-sm font-medium transition-colors whitespace-nowrap ${
              assistantOpen
                ? 'border-[#6366F1] bg-[#6366F1]/14 text-[#C7D2FE]'
                : 'border-[#323746] bg-[#16181D] text-[#F1F2F6] hover:bg-[#1C1F26]'
            }`}
          >
            <Sparkles className="h-4 w-4 text-[#818CF8]" />
            <span>Assistente IA</span>
          </button>
          {snapshot.meetings.length > 0 && (
            <button
              type="button"
              onClick={openCreateForm}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[40px] text-sm font-medium text-white hover:bg-[#5255E5] transition-colors whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>Nova ação</span>
            </button>
          )}
        </div>
      </div>

      {/* Indicadores reais */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-[#252832] bg-[#16181D] px-4 py-3">
          <p className="text-xs text-[#707587]">Pendentes</p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#F1F2F6]">
            {counts.pending}
          </p>
        </div>
        <div className="rounded-xl border border-[#252832] bg-[#16181D] px-4 py-3">
          <p className="text-xs text-[#707587]">Atrasadas</p>
          <p
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              counts.overdue > 0 ? 'text-[#F87171]' : 'text-[#F1F2F6]'
            }`}
          >
            {counts.overdue}
          </p>
        </div>
        <div className="rounded-xl border border-[#252832] bg-[#16181D] px-4 py-3">
          <p className="text-xs text-[#707587]">Concluídas</p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#34D399]">
            {counts.done}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setActiveTab('suggested')}
          className="text-left rounded-xl border border-[#252832] bg-[#16181D] px-4 py-3 hover:border-[#6366F1]/50 transition-colors"
        >
          <p className="text-xs text-[#707587]">Sugeridas (aguardando revisão)</p>
          <p
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              pendingSuggestedCount > 0 ? 'text-[#818CF8]' : 'text-[#F1F2F6]'
            }`}
          >
            {pendingSuggestedCount}
          </p>
        </button>
      </div>

      {assistantOpen && (
        <WorkspaceAssistantBar
          mode="actions"
          snapshot={snapshot}
          capabilities={capabilities}
          scopeMeetingId={meetingFilter !== 'all' ? meetingFilter : null}
          onRefresh={onRefresh}
          onNotify={onNotify}
        />
      )}

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {/* Sub-abas */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#252832] pb-px" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'confirmed'}
          onClick={() => setActiveTab('confirmed')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'confirmed'
              ? 'border-[#6366F1] text-[#F1F2F6]'
              : 'border-transparent text-[#A1A6B5] hover:text-[#F1F2F6]'
          }`}
        >
          Tarefas confirmadas ({snapshot.actionItems.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'suggested'}
          onClick={() => setActiveTab('suggested')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'suggested'
              ? 'border-[#6366F1] text-[#F1F2F6]'
              : 'border-transparent text-[#A1A6B5] hover:text-[#F1F2F6]'
          }`}
        >
          Sugeridas das atas ({pendingSuggestedCount})
        </button>
      </div>

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[#323746] bg-[#16181D] p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[#F1F2F6]">
              {editing ? 'Editar ação' : 'Criar item de ação'}
            </h2>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              aria-label="Fechar formulário"
              className="p-1 text-[#707587] hover:text-[#F1F2F6]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Reunião vinculada *</label>
              <select
                required
                value={meetingId}
                onChange={(e) => {
                  setMeetingId(e.target.value);
                  setAssigneeParticipantId('');
                }}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="">Selecione...</option>
                {snapshot.meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Título *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Enviar proposta revisada"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-[#A1A6B5]">Descrição</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Detalhes ou critério de conclusão (opcional)"
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">
                Responsável (opcional)
              </label>
              {meetingParticipants.length > 0 ? (
                <select
                  value={assigneeParticipantId}
                  onChange={(e) => {
                    setAssigneeParticipantId(e.target.value);
                    const found = meetingParticipants.find((p) => p.id === e.target.value);
                    if (found) setAssigneeName(found.name);
                  }}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  <option value="">Informar manualmente / sem responsável</option>
                  {meetingParticipants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={assigneeName}
                  onChange={(e) => setAssigneeName(e.target.value)}
                  placeholder="A definir"
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
              )}
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Prazo (opcional)</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Prioridade</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as ActionItemPriority)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="low">Baixa</option>
                <option value="medium">Média</option>
                <option value="high">Alta</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as ActionItemStatus)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="open">Aberta</option>
                <option value="in_progress">Em andamento</option>
                <option value="done">Concluída</option>
                <option value="blocked">Bloqueada</option>
              </select>
            </div>
          </div>

          {meetingParticipants.length > 0 && !assigneeParticipantId && (
            <input
              type="text"
              value={assigneeName}
              onChange={(e) => setAssigneeName(e.target.value)}
              placeholder="Nome do responsável (opcional — deixe em branco se indefinido)"
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
            />
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="rounded-lg border border-[#323746] px-4 py-2 text-xs font-medium text-[#F1F2F6] hover:bg-[#1C1F26]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#6366F1] px-4 py-2 text-xs font-medium text-white hover:bg-[#5255E5]"
            >
              {editing ? 'Salvar alterações' : 'Criar ação'}
            </button>
          </div>
        </form>
      )}

      {snapshot.meetings.length === 0 ? (
        <EmptyState
          icon={<CheckSquare className="h-5 w-5" />}
          title="Cadastre uma reunião primeiro"
          description="Todo item do plano de ação é relacionado a uma reunião por ID. Crie sua primeira reunião para começar a registrar encaminhamentos."
          actionLabel="Criar primeira reunião"
          onAction={onCreateMeeting}
        />
      ) : activeTab === 'confirmed' ? (
        snapshot.actionItems.length === 0 ? (
          <EmptyState
            icon={<CheckSquare className="h-5 w-5" />}
            title="Nenhuma ação confirmada ainda"
            description={
              pendingSuggestedCount > 0
                ? `Há ${pendingSuggestedCount} tarefa(s) sugerida(s) nas atas aguardando sua revisão e confirmação explícita.`
                : 'Adicione tarefas manualmente, defina responsáveis opcionais e acompanhe prazos.'
            }
            actionLabel={
              pendingSuggestedCount > 0 ? 'Revisar tarefas sugeridas' : 'Criar primeira ação'
            }
            onAction={
              pendingSuggestedCount > 0
                ? () => setActiveTab('suggested')
                : openCreateForm
            }
          />
        ) : (
          <div className="space-y-4">
            {/* Filtros */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div className="relative sm:col-span-2 lg:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#707587]" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar por tarefa, responsável ou reunião..."
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#16181D] pl-9 pr-3 py-2 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
                />
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ActionItemStatus | 'all')}
                aria-label="Filtrar por status"
                className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="all">Todos os status</option>
                <option value="open">Aberta</option>
                <option value="in_progress">Em andamento</option>
                <option value="done">Concluída</option>
                <option value="blocked">Bloqueada</option>
              </select>

              <select
                value={priorityFilter}
                onChange={(e) =>
                  setPriorityFilter(e.target.value as ActionItemPriority | 'all')
                }
                aria-label="Filtrar por prioridade"
                className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="all">Todas prioridades</option>
                <option value="high">Alta</option>
                <option value="medium">Média</option>
                <option value="low">Baixa</option>
              </select>

              <select
                value={assigneeFilter}
                onChange={(e) => setAssigneeFilter(e.target.value)}
                aria-label="Filtrar por responsável"
                className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="all">Todos responsáveis</option>
                <option value="__unassigned__">Sem responsável</option>
                {uniqueAssignees.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                value={dueFilter}
                onChange={(e) => setDueFilter(e.target.value as DueFilter)}
                aria-label="Filtrar por prazo"
                className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="all">Todos os prazos</option>
                <option value="overdue">Atrasadas</option>
                <option value="today">Vencem hoje</option>
                <option value="next_7_days">Próximos 7 dias</option>
                <option value="with_due">Com prazo definido</option>
                <option value="no_due">Sem prazo</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="text-xs text-[#707587]" htmlFor="action-meeting-filter">
                  Reunião:
                </label>
                <select
                  id="action-meeting-filter"
                  value={meetingFilter}
                  onChange={(e) => setMeetingFilter(e.target.value)}
                  className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#F1F2F6] max-w-[260px] focus:border-[#6366F1]"
                >
                  <option value="all">Todas as reuniões</option>
                  {snapshot.meetings.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-xs text-[#818CF8] hover:text-[#A5B4FC]"
                >
                  Limpar filtros ({filtered.length} de {snapshot.actionItems.length})
                </button>
              )}
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                title="Nenhuma ação corresponde aos filtros"
                description="Ajuste a busca ou limpe os filtros selecionados."
                actionLabel="Limpar filtros"
                onAction={clearFilters}
              />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[#252832] bg-[#16181D]">
                <table className="w-full min-w-[820px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#252832] text-xs font-medium text-[#707587]">
                      <th className="py-3 px-4 w-10">
                        <span className="sr-only">Concluir</span>
                      </th>
                      <th className="py-3 px-4">Tarefa</th>
                      <th className="py-3 px-4">Reunião</th>
                      <th className="py-3 px-4">Responsável</th>
                      <th className="py-3 px-4">Prioridade</th>
                      <th className="py-3 px-4">Prazo</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#252832]">
                    {filtered.map((item) => {
                      const isDone = item.status === 'done';
                      const overdue = isOverdueDate(item.dueDate, isDone);
                      const meetingTitle = meetingMap.get(item.meetingId);
                      const validEvidences = (item.sourceSegmentIds ?? [])
                        .map((id) => segmentsById.get(id))
                        .filter((s): s is TranscriptSegment => Boolean(s));
                      const expanded = expandedEvidenceId === item.id;

                      return (
                        <tr key={item.id} className="hover:bg-[#1C1F26]/70 transition-colors align-top">
                          <td className="py-3 px-4">
                            <input
                              type="checkbox"
                              checked={isDone}
                              onChange={() =>
                                void handleQuickStatus(item, isDone ? 'open' : 'done')
                              }
                              aria-label={`Marcar "${item.title}" como ${isDone ? 'aberta' : 'concluída'}`}
                              className="mt-0.5 h-4 w-4 rounded accent-[#6366F1] cursor-pointer"
                            />
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`block font-medium max-w-[270px] break-words ${
                                isDone ? 'line-through text-[#707587]' : 'text-[#F1F2F6]'
                              }`}
                            >
                              {item.title}
                            </span>
                            {item.description && (
                              <span className="mt-0.5 block text-xs text-[#707587] max-w-[270px] break-words">
                                {item.description}
                              </span>
                            )}
                            {validEvidences.length > 0 && (
                              <div className="mt-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedEvidenceId(expanded ? null : item.id)
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] text-[#818CF8] hover:text-[#C7D2FE]"
                                >
                                  <FileText className="h-3 w-3" />
                                  <span>
                                    {validEvidences.length}{' '}
                                    {validEvidences.length === 1 ? 'evidência' : 'evidências'}
                                  </span>
                                  {expanded ? (
                                    <ChevronUp className="h-3 w-3" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" />
                                  )}
                                </button>
                                {expanded && (
                                  <div className="mt-1.5 space-y-1 max-w-[320px]">
                                    {validEvidences.map((seg) => (
                                      <p
                                        key={seg.id}
                                        className="rounded border border-[#252832] bg-[#13151A] px-2 py-1 text-[11px] text-[#A1A6B5] leading-relaxed"
                                      >
                                        <span className="font-medium text-[#E4E6EE]">
                                          {seg.speakerLabel || 'Falante não identificado'}:
                                        </span>{' '}
                                        &ldquo;{seg.text}&rdquo;
                                      </p>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            {meetingTitle ? (
                              <button
                                type="button"
                                onClick={() => onOpenMeeting(item.meetingId)}
                                className="text-xs text-[#818CF8] hover:text-[#A5B4FC] truncate max-w-[170px] block text-left"
                              >
                                {meetingTitle}
                              </button>
                            ) : (
                              <span className="text-xs text-[#707587]">—</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#A1A6B5] whitespace-nowrap">
                            {item.assigneeName || 'A definir'}
                          </td>
                          <td className="py-3 px-4 text-xs whitespace-nowrap">
                            <span className={`font-medium ${statusColorClass(item.priority)}`}>
                              {ACTION_PRIORITY_LABELS[item.priority]}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs tabular-nums whitespace-nowrap">
                            <span className={overdue ? 'text-[#F87171]' : 'text-[#A1A6B5]'}>
                              {item.dueDate ? formatDatePtBr(item.dueDate) : 'Sem prazo'}
                            </span>
                            {item.dueDateExpression && (
                              <span className="block font-sans text-[10px] text-[#707587]">
                                &ldquo;{item.dueDateExpression}&rdquo;
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <select
                              value={item.status}
                              onChange={(e) =>
                                void handleQuickStatus(item, e.target.value as ActionItemStatus)
                              }
                              aria-label={`Alterar status de ${item.title}`}
                              className="rounded-md border border-[#2B2F3C] bg-[#13151A] px-2 py-1 text-xs text-[#F1F2F6]"
                            >
                              {(['open', 'in_progress', 'done', 'blocked'] as ActionItemStatus[]).map(
                                (st) => (
                                  <option key={st} value={st}>
                                    {ACTION_STATUS_LABELS[st]}
                                  </option>
                                )
                              )}
                            </select>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditForm(item)}
                                aria-label={`Editar ${item.title}`}
                                className="p-1.5 text-[#707587] hover:text-[#F1F2F6]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDelete(item)}
                                aria-label={`Excluir ${item.title}`}
                                className="p-1.5 text-[#707587] hover:text-[#F87171]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )
      ) : (
        /* Aba de tarefas sugeridas com evidências, edição inline e seleção antes da confirmação */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#252832] bg-[#16181D] px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={suggestedMeetingFilter}
                onChange={(e) => setSuggestedMeetingFilter(e.target.value)}
                aria-label="Filtrar sugestões por reunião"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] max-w-[260px]"
              >
                <option value="all">Todas as reuniões</option>
                {snapshot.meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>

              <label className="flex items-center gap-2 text-xs text-[#A1A6B5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAlreadyAdded}
                  onChange={(e) => setShowAlreadyAdded(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#6366F1]"
                />
                <span>Mostrar já confirmadas</span>
              </label>
            </div>

            {pendingVisibleSuggested.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const allSelected =
                      selectedSuggestedRows.length === pendingVisibleSuggested.length;
                    const next: Record<string, boolean> = { ...selectedSuggested };
                    for (const r of pendingVisibleSuggested) next[r.rowKey] = !allSelected;
                    setSelectedSuggested(next);
                  }}
                  className="text-xs text-[#A1A6B5] hover:text-[#F1F2F6]"
                >
                  {selectedSuggestedRows.length === pendingVisibleSuggested.length
                    ? 'Desmarcar todas'
                    : 'Selecionar todas pendentes'}
                </button>
                <button
                  type="button"
                  disabled={selectedSuggestedRows.length === 0 || confirmingSuggested}
                  onClick={() => void confirmSuggestedRows(selectedSuggestedRows)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>
                    {confirmingSuggested
                      ? 'Confirmando...'
                      : `Confirmar selecionadas (${selectedSuggestedRows.length})`}
                  </span>
                </button>
              </div>
            )}
          </div>

          {visibleSuggestedRows.length === 0 ? (
            <EmptyState
              icon={<FileText className="h-5 w-5" />}
              title="Nenhuma tarefa sugerida pendente"
              description="Gere a ata estruturada em uma reunião para visualizar aqui as tarefas sugeridas com seus trechos de evidência para edição e confirmação."
            />
          ) : (
            <div className="space-y-3">
              {visibleSuggestedRows.map((row) => {
                const evidences = row.sourceSegmentIds
                  .map((id) => segmentsById.get(id))
                  .filter((s): s is TranscriptSegment => Boolean(s));
                const participants = snapshot.participants.filter(
                  (p) => p.meetingId === row.meetingId
                );

                return (
                  <article
                    key={row.rowKey}
                    className="rounded-xl border border-[#252832] bg-[#16181D] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {!row.alreadyAdded && (
                          <input
                            type="checkbox"
                            checked={Boolean(selectedSuggested[row.rowKey])}
                            onChange={(e) =>
                              setSelectedSuggested((prev) => ({
                                ...prev,
                                [row.rowKey]: e.target.checked,
                              }))
                            }
                            aria-label={`Selecionar tarefa sugerida ${row.title}`}
                            className="h-4 w-4 rounded accent-[#6366F1] cursor-pointer"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenMeeting(row.meetingId)}
                          className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] truncate max-w-[280px]"
                        >
                          {row.meetingTitle}
                        </button>
                        <span className="font-mono text-[11px] text-[#707587]">
                          · {row.sourceActionId}
                        </span>
                      </div>
                      <span
                        className={`text-xs font-medium ${
                          row.alreadyAdded ? 'text-[#34D399]' : 'text-[#818CF8]'
                        }`}
                      >
                        {row.alreadyAdded
                          ? 'Já confirmada (idempotente)'
                          : 'Edite e confirme antes de criar'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] text-[#707587]">Título *</label>
                        <input
                          type="text"
                          disabled={row.alreadyAdded}
                          value={row.title}
                          onChange={(e) =>
                            updateSuggestedRow(row.rowKey, { title: e.target.value })
                          }
                          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-1.5 text-sm text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] text-[#707587]">Descrição</label>
                        <input
                          type="text"
                          disabled={row.alreadyAdded}
                          value={row.description}
                          onChange={(e) =>
                            updateSuggestedRow(row.rowKey, { description: e.target.value })
                          }
                          placeholder="Critério de conclusão (opcional)"
                          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-1.5 text-sm text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] text-[#707587]">
                          Responsável (opcional)
                        </label>
                        <input
                          type="text"
                          list={`sug-part-${row.rowKey}`}
                          disabled={row.alreadyAdded}
                          value={row.assigneeName}
                          onChange={(e) =>
                            updateSuggestedRow(row.rowKey, { assigneeName: e.target.value })
                          }
                          placeholder="A definir"
                          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                        />
                        {participants.length > 0 && (
                          <datalist id={`sug-part-${row.rowKey}`}>
                            {participants.map((p) => (
                              <option key={p.id} value={p.name} />
                            ))}
                          </datalist>
                        )}
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] text-[#707587]">
                          Prazo opcional
                          {row.dueDateExpression
                            ? ` · citado: "${row.dueDateExpression}"`
                            : ''}
                        </label>
                        <input
                          type="date"
                          disabled={row.alreadyAdded}
                          value={row.dueDate}
                          onChange={(e) =>
                            updateSuggestedRow(row.rowKey, { dueDate: e.target.value })
                          }
                          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-1.5 font-mono text-xs tabular-nums text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] text-[#707587]">Prioridade</label>
                        <select
                          disabled={row.alreadyAdded}
                          value={row.priority}
                          onChange={(e) =>
                            updateSuggestedRow(row.rowKey, {
                              priority: e.target.value as ActionItemPriority,
                            })
                          }
                          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                        >
                          <option value="low">Baixa</option>
                          <option value="medium">Média</option>
                          <option value="high">Alta</option>
                        </select>
                      </div>
                    </div>

                    {evidences.length > 0 ? (
                      <div className="space-y-1 border-t border-[#252832] pt-2.5">
                        <p className="text-[11px] font-medium text-[#A1A6B5]">
                          Evidências na transcrição ({evidences.length})
                        </p>
                        {evidences.map((seg) => (
                          <p
                            key={seg.id}
                            className="rounded-md border border-[#252832] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#A1A6B5] leading-relaxed"
                          >
                            <span className="font-medium text-[#E4E6EE]">
                              {seg.speakerLabel || 'Falante não identificado'}:
                            </span>{' '}
                            &ldquo;{seg.text}&rdquo;
                          </p>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[#707587] font-mono">
                        Sem segmento de origem vinculado
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#252832] pt-2.5">
                      <span className="font-mono text-[10px] text-[#707587] truncate max-w-[300px]">
                        Idempotência: {row.idempotencyKey}
                      </span>
                      {!row.alreadyAdded && (
                        <button
                          type="button"
                          disabled={!row.title.trim() || confirmingSuggested}
                          onClick={() => void confirmSuggestedRows([row])}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#6366F1]/50 bg-[#6366F1]/14 px-3 py-1.5 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Confirmar e adicionar</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Excluir item de ação?"
        description={
          pendingDelete
            ? `A tarefa "${pendingDelete.title}" será removida permanentemente.`
            : ''
        }
        confirmLabel="Excluir"
        destructive
        onConfirm={async () => {
          if (!pendingDelete) return;
          const id = pendingDelete.id;
          setPendingDelete(null);
          await removeActionItem(id);
          await onRefresh();
          onNotify('Ação excluída.', 'info');
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
