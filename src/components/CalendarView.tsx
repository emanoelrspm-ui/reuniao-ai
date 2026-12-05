import { useMemo, useState, type FormEvent } from 'react';
import {
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { buildEventIdempotencyKey } from '../models/assistant';
import {
  CALENDAR_EVENT_STATUS_LABELS,
  MODALITY_LABELS,
  type AppDatabaseSnapshot,
  type CalendarEvent,
  type CalendarEventStatus,
  type MeetingModality,
  type RuntimeCapabilities,
  type TranscriptSegment,
} from '../models/entities';
import {
  formatDatePtBr,
  formatDateTimePtBr,
  formatTimePtBr,
  isSafeHttpUrl,
  toLocalDateTimeInputValue,
} from '../models/formatters';
import { downloadCalendarEventIcs } from '../services/calendarExport';
import {
  createCalendarEventIdempotent,
  removeCalendarEvent,
  saveCalendarEvent,
} from '../services/repositories';
import { ConfirmDialog, EmptyState, ErrorBanner } from './SharedUI';
import { WorkspaceAssistantBar } from './WorkspaceAssistantBar';

type ScopeFilter = 'upcoming' | 'past' | 'all';

interface SuggestedTaskBlockDraft {
  actionId: string;
  meetingId: string;
  meetingTitle: string;
  sourceActionId: string;
  idempotencyKey: string;
  title: string;
  ownerName: string;
  dueDate: string;
  startLocal: string;
  endLocal: string;
  modality: MeetingModality;
  sourceSegmentIds: string[];
  alreadyScheduled: boolean;
}

interface CalendarViewProps {
  snapshot: AppDatabaseSnapshot;
  capabilities: RuntimeCapabilities | null;
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
  onOpenMeeting: (meetingId: string) => void;
}

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

const EVENT_STATUS_COLOR: Record<CalendarEventStatus, string> = {
  scheduled: 'text-[#818CF8]',
  confirmed: 'text-[#34D399]',
  completed: 'text-[#A1A6B5]',
  cancelled: 'text-[#F87171]',
};

export function CalendarView({
  snapshot,
  capabilities,
  onRefresh,
  onNotify,
  onOpenMeeting,
}: CalendarViewProps) {
  const [scope, setScope] = useState<ScopeFilter>('upcoming');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<CalendarEventStatus | 'all'>('all');
  const [modalityFilter, setModalityFilter] = useState<MeetingModality | 'all'>('all');
  const [meetingFilter, setMeetingFilter] = useState<string>('all');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);

  const [cursorDate, setCursorDate] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CalendarEvent | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState(() => toLocalDateTimeInputValue(new Date()));
  const [endsAt, setEndsAt] = useState(() =>
    toLocalDateTimeInputValue(new Date(Date.now() + 60 * 60 * 1000))
  );
  const [modality, setModality] = useState<MeetingModality>('online');
  const [eventStatus, setEventStatus] = useState<CalendarEventStatus>('scheduled');
  const [ownerName, setOwnerName] = useState('');
  const [locationOrLink, setLocationOrLink] = useState('');
  const [meetingId, setMeetingId] = useState('');

  // Sugestões de agendamento a partir de tarefas com prazo definido
  const [showTaskSuggestions, setShowTaskSuggestions] = useState(false);
  const [blockEdits, setBlockEdits] = useState<
    Record<string, Partial<SuggestedTaskBlockDraft>>
  >({});
  const [selectedBlocks, setSelectedBlocks] = useState<Record<string, boolean>>({});
  const [schedulingBlocks, setSchedulingBlocks] = useState(false);
  const [expandedEvidenceId, setExpandedEvidenceId] = useState<string | null>(null);

  const meetingTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of snapshot.meetings) map.set(m.id, m.title);
    return map;
  }, [snapshot.meetings]);

  const segmentsById = useMemo(() => {
    const map = new Map<string, TranscriptSegment>();
    for (const s of snapshot.transcriptSegments) map.set(s.id, s);
    return map;
  }, [snapshot.transcriptSegments]);

  const uniqueOwners = useMemo(() => {
    const set = new Set<string>();
    for (const ev of snapshot.calendarEvents) {
      const clean = (ev.ownerName ?? '').trim();
      if (clean) set.add(clean);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [snapshot.calendarEvents]);

  const existingEventKeys = useMemo(() => {
    const set = new Set<string>();
    for (const ev of snapshot.calendarEvents) {
      if (ev.idempotencyKey) set.add(ev.idempotencyKey);
      if (ev.sourceActionId) {
        set.add(buildEventIdempotencyKey(ev.meetingId, ev.sourceActionId));
      }
    }
    return set;
  }, [snapshot.calendarEvents]);

  const suggestedTaskBlocks = useMemo<SuggestedTaskBlockDraft[]>(() => {
    return snapshot.actionItems
      .filter((a) => a.status !== 'done' && Boolean(a.dueDate))
      .map((a) => {
        const sourceActionId = `deadline-${a.id}`;
        const key = buildEventIdempotencyKey(a.meetingId, sourceActionId);
        const startDefault = `${a.dueDate}T09:00`;
        const endDefault = `${a.dueDate}T09:30`;
        return {
          actionId: a.id,
          meetingId: a.meetingId,
          meetingTitle: meetingTitleMap.get(a.meetingId) ?? 'Reunião',
          sourceActionId,
          idempotencyKey: key,
          title: `Prazo: ${a.title}`,
          ownerName: a.assigneeName,
          dueDate: a.dueDate!,
          startLocal: startDefault,
          endLocal: endDefault,
          modality: 'online' as MeetingModality,
          sourceSegmentIds: a.sourceSegmentIds ?? [],
          alreadyScheduled: existingEventKeys.has(key),
          ...(blockEdits[a.id] ?? {}),
        };
      })
      .filter((b) => !b.alreadyScheduled);
  }, [snapshot.actionItems, meetingTitleMap, existingEventKeys, blockEdits]);

  const eventDays = useMemo(() => {
    const set = new Set<string>();
    for (const ev of snapshot.calendarEvents) {
      if ((ev.status ?? 'scheduled') === 'cancelled') continue;
      const d = new Date(ev.startsAt);
      if (!Number.isNaN(d.getTime())) {
        set.add(
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        );
      }
    }
    return set;
  }, [snapshot.calendarEvents]);

  const monthGrid = useMemo(() => {
    const year = cursorDate.getFullYear();
    const month = cursorDate.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ key: string; day: number } | null> = [];
    for (let i = 0; i < firstWeekday; i++) cells.push(null);
    for (let day = 1; day <= daysInMonth; day++) {
      cells.push({
        key: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        day,
      });
    }
    return cells;
  }, [cursorDate]);

  const monthLabel = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
  }).format(cursorDate);

  const filteredEvents = useMemo(() => {
    const nowIso = new Date().toISOString();
    const q = search.trim().toLowerCase();
    return snapshot.calendarEvents.filter((ev) => {
      const st = ev.status ?? 'scheduled';
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (modalityFilter !== 'all' && ev.modality !== modalityFilter) return false;
      if (meetingFilter === '__none__') {
        if (ev.meetingId) return false;
      } else if (meetingFilter !== 'all' && ev.meetingId !== meetingFilter) {
        return false;
      }
      if (ownerFilter !== 'all' && (ev.ownerName ?? '').trim() !== ownerFilter) {
        return false;
      }
      if (selectedDayKey) {
        const d = new Date(ev.startsAt);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        if (key !== selectedDayKey) return false;
      } else {
        if (scope === 'upcoming' && ev.endsAt < nowIso) return false;
        if (scope === 'past' && ev.endsAt >= nowIso) return false;
      }
      if (!q) return true;
      const mTitle = ev.meetingId ? (meetingTitleMap.get(ev.meetingId) ?? '').toLowerCase() : '';
      return (
        ev.title.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q) ||
        ev.locationOrLink.toLowerCase().includes(q) ||
        (ev.ownerName ?? '').toLowerCase().includes(q) ||
        mTitle.includes(q)
      );
    });
  }, [
    snapshot.calendarEvents,
    scope,
    selectedDayKey,
    search,
    statusFilter,
    modalityFilter,
    meetingFilter,
    ownerFilter,
    meetingTitleMap,
  ]);

  const openCreateForm = () => {
    const base = selectedDayKey ? new Date(`${selectedDayKey}T09:00:00`) : new Date();
    setEditing(null);
    setTitle('');
    setDescription('');
    setStartsAt(toLocalDateTimeInputValue(base));
    setEndsAt(toLocalDateTimeInputValue(new Date(base.getTime() + 60 * 60 * 1000)));
    setModality('online');
    setEventStatus('scheduled');
    setOwnerName('');
    setLocationOrLink('');
    setMeetingId(
      meetingFilter !== 'all' && meetingFilter !== '__none__' ? meetingFilter : ''
    );
    setError(null);
    setFormOpen(true);
  };

  const openEditForm = (ev: CalendarEvent) => {
    setEditing(ev);
    setTitle(ev.title);
    setDescription(ev.description);
    setStartsAt(toLocalDateTimeInputValue(new Date(ev.startsAt)));
    setEndsAt(toLocalDateTimeInputValue(new Date(ev.endsAt)));
    setModality(ev.modality);
    setEventStatus(ev.status ?? 'scheduled');
    setOwnerName(ev.ownerName ?? '');
    setLocationOrLink(ev.locationOrLink);
    setMeetingId(ev.meetingId ?? '');
    setError(null);
    setFormOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Informe o título do evento.');
      return;
    }
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      setError('Datas inválidas.');
      return;
    }
    if (end <= start) {
      setError('O horário de término deve ser posterior ao início.');
      return;
    }
    if (/^\s*(javascript|data|vbscript):/i.test(locationOrLink)) {
      setError('Link com esquema não permitido. Use http:// ou https://.');
      return;
    }
    setError(null);
    try {
      await saveCalendarEvent({
        id: editing?.id,
        createdAt: editing?.createdAt,
        meetingId: meetingId || null,
        title: title.trim(),
        description: description.trim(),
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        modality,
        status: eventStatus,
        ownerName: ownerName.trim(),
        locationOrLink: locationOrLink.trim(),
        syncStatus: 'local_only',
        sourceActionId: editing?.sourceActionId,
        idempotencyKey: editing?.idempotencyKey,
        sourceSegmentIds: editing?.sourceSegmentIds,
      });
      setFormOpen(false);
      setEditing(null);
      await onRefresh();
      onNotify(editing ? 'Compromisso atualizado.' : 'Compromisso salvo na agenda local.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar compromisso.');
    }
  };

  const handleQuickStatus = async (ev: CalendarEvent, nextStatus: CalendarEventStatus) => {
    try {
      await saveCalendarEvent({ ...ev, status: nextStatus });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status do evento.');
    }
  };

  const handleScheduleTaskBlocks = async (blocks: SuggestedTaskBlockDraft[]) => {
    if (blocks.length === 0) return;
    setError(null);
    setSchedulingBlocks(true);
    let created = 0;
    let duplicates = 0;
    try {
      for (const b of blocks) {
        const s = new Date(b.startLocal);
        const e = new Date(b.endLocal);
        if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
          setError(`Horário inválido para "${b.title}". O término deve ser posterior ao início.`);
          continue;
        }
        const res = await createCalendarEventIdempotent({
          meetingId: b.meetingId,
          sourceActionId: b.sourceActionId,
          title: b.title.trim() || 'Acompanhamento de prazo',
          description: `Lembrete local vinculado ao prazo (${formatDatePtBr(b.dueDate)}) da tarefa do Plano de ação.`,
          startsAt: s.toISOString(),
          endsAt: e.toISOString(),
          modality: b.modality,
          locationOrLink: '',
          status: 'scheduled',
          ownerName: b.ownerName.trim(),
          syncStatus: 'local_only',
          sourceSegmentIds: b.sourceSegmentIds,
        });
        if (res.created) created++;
        if (res.duplicate) duplicates++;
      }
      setSelectedBlocks({});
      await onRefresh();
      if (created > 0 || duplicates > 0) {
        onNotify(
          `${created} compromisso(s) criado(s) na agenda local${
            duplicates > 0 ? ` · ${duplicates} duplicata(s) ignorada(s)` : ''
          }.`,
          created > 0 ? 'success' : 'info'
        );
      }
    } finally {
      setSchedulingBlocks(false);
    }
  };

  const selectedBlockList = suggestedTaskBlocks.filter((b) => Boolean(selectedBlocks[b.actionId]));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
            Agenda
          </h1>
          <p className="mt-1 text-sm text-[#A1A6B5]">
            Agenda local independente (IndexedDB) com vínculo a reuniões, exportação .ics e propostas via IA. Google Calendar via OAuth é extensão opcional.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {suggestedTaskBlocks.length > 0 && (
            <button
              type="button"
              onClick={() => setShowTaskSuggestions((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 min-h-[40px] text-xs font-medium transition-colors whitespace-nowrap ${
                showTaskSuggestions
                  ? 'border-[#6366F1] bg-[#6366F1]/14 text-[#C7D2FE]'
                  : 'border-[#323746] bg-[#16181D] text-[#E4E6EE] hover:bg-[#1C1F26]'
              }`}
            >
              <CalendarIcon className="h-3.5 w-3.5 text-[#818CF8]" />
              <span>Prazos p/ agendar ({suggestedTaskBlocks.length})</span>
            </button>
          )}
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
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[40px] text-sm font-medium text-white hover:bg-[#5255E5] transition-colors whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Novo evento</span>
          </button>
        </div>
      </div>

      {assistantOpen && (
        <WorkspaceAssistantBar
          mode="calendar"
          snapshot={snapshot}
          capabilities={capabilities}
          scopeMeetingId={
            meetingFilter !== 'all' && meetingFilter !== '__none__' ? meetingFilter : null
          }
          onRefresh={onRefresh}
          onNotify={onNotify}
        />
      )}

      {showTaskSuggestions && suggestedTaskBlocks.length > 0 && (
        <section className="rounded-xl border border-[#6366F1]/35 bg-[#16181D] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252832] pb-2.5">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F2F6]">
                Sugerir lembretes para tarefas com prazo ({suggestedTaskBlocks.length})
              </h2>
              <p className="text-xs text-[#707587]">
                Edite horários e selecione quais deseja confirmar na agenda local (com idempotência por reunião e tarefa).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedBlockList.length === 0 || schedulingBlocks}
                onClick={() => void handleScheduleTaskBlocks(selectedBlockList)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                <span>
                  {schedulingBlocks
                    ? 'Agendando...'
                    : `Agendar selecionados (${selectedBlockList.length})`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setShowTaskSuggestions(false)}
                aria-label="Fechar sugestões de prazos"
                className="p-1 text-[#707587] hover:text-[#F1F2F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {suggestedTaskBlocks.map((b) => (
              <div
                key={b.actionId}
                className="rounded-lg border border-[#252832] bg-[#13151A] p-3 grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center"
              >
                <div className="lg:col-span-4 flex items-start gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedBlocks[b.actionId])}
                    onChange={(e) =>
                      setSelectedBlocks((prev) => ({
                        ...prev,
                        [b.actionId]: e.target.checked,
                      }))
                    }
                    aria-label={`Selecionar ${b.title}`}
                    className="mt-1 h-4 w-4 rounded accent-[#6366F1] cursor-pointer"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <input
                      type="text"
                      value={b.title}
                      onChange={(e) =>
                        setBlockEdits((prev) => ({
                          ...prev,
                          [b.actionId]: { ...(prev[b.actionId] ?? {}), title: e.target.value },
                        }))
                      }
                      className="w-full rounded border border-[#2B2F3C] bg-[#16181D] px-2 py-1 text-xs text-[#F1F2F6]"
                    />
                    <p className="text-[11px] text-[#707587] truncate">
                      {b.meetingTitle} · {b.ownerName || 'Sem responsável'}
                    </p>
                  </div>
                </div>
                <input
                  type="datetime-local"
                  value={b.startLocal}
                  onChange={(e) =>
                    setBlockEdits((prev) => ({
                      ...prev,
                      [b.actionId]: { ...(prev[b.actionId] ?? {}), startLocal: e.target.value },
                    }))
                  }
                  aria-label="Início do lembrete"
                  className="lg:col-span-3 rounded border border-[#2B2F3C] bg-[#16181D] px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#F1F2F6]"
                />
                <input
                  type="datetime-local"
                  value={b.endLocal}
                  onChange={(e) =>
                    setBlockEdits((prev) => ({
                      ...prev,
                      [b.actionId]: { ...(prev[b.actionId] ?? {}), endLocal: e.target.value },
                    }))
                  }
                  aria-label="Término do lembrete"
                  className="lg:col-span-3 rounded border border-[#2B2F3C] bg-[#16181D] px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#F1F2F6]"
                />
                <div className="lg:col-span-2 flex justify-end">
                  <button
                    type="button"
                    disabled={schedulingBlocks}
                    onClick={() => void handleScheduleTaskBlocks([b])}
                    className="inline-flex items-center gap-1 rounded-md border border-[#6366F1]/50 bg-[#6366F1]/14 px-2.5 py-1.5 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/24 whitespace-nowrap"
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Confirmar</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[#323746] bg-[#16181D] p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[#F1F2F6]">
              {editing ? 'Editar compromisso' : 'Novo compromisso na agenda local'}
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
              <label className="text-xs font-medium text-[#A1A6B5]">Título *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Revisão de trimestre"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">
                Vincular reunião (opcional)
              </label>
              <select
                value={meetingId}
                onChange={(e) => setMeetingId(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="">Sem vínculo</option>
                {snapshot.meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Início *</label>
              <input
                type="datetime-local"
                required
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Término *</label>
              <input
                type="datetime-local"
                required
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Modalidade</label>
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
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Status</label>
              <select
                value={eventStatus}
                onChange={(e) => setEventStatus(e.target.value as CalendarEventStatus)}
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="scheduled">Agendado</option>
                <option value="confirmed">Confirmado</option>
                <option value="completed">Concluído</option>
                <option value="cancelled">Cancelado</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">
                Responsável (opcional)
              </label>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="A definir"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Local ou link</label>
              <input
                type="text"
                value={locationOrLink}
                onChange={(e) => setLocationOrLink(e.target.value)}
                placeholder="Sala ou URL http/https"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#A1A6B5]">Descrição</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Notas breves do compromisso"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
          </div>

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
              {editing ? 'Salvar alterações' : 'Salvar evento'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Mini calendário */}
        <div className="lg:col-span-4 rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold capitalize text-[#F1F2F6]">{monthLabel}</h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Mês anterior"
                onClick={() =>
                  setCursorDate(
                    (prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1)
                  )
                }
                className="p-1.5 rounded-md text-[#A1A6B5] hover:bg-[#1C1F26] hover:text-[#F1F2F6]"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Próximo mês"
                onClick={() =>
                  setCursorDate(
                    (prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1)
                  )
                }
                className="p-1.5 rounded-md text-[#A1A6B5] hover:bg-[#1C1F26] hover:text-[#F1F2F6]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[#707587]">
            {WEEKDAYS.map((d) => (
              <span key={d} className="py-1">
                {d}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {monthGrid.map((cell, idx) => {
              if (!cell) return <span key={`empty-${idx}`} />;
              const hasEvent = eventDays.has(cell.key);
              const isSelected = selectedDayKey === cell.key;
              return (
                <button
                  key={cell.key}
                  type="button"
                  onClick={() =>
                    setSelectedDayKey((prev) => (prev === cell.key ? null : cell.key))
                  }
                  className={`relative flex h-9 items-center justify-center rounded-md font-mono text-xs tabular-nums transition-colors ${
                    isSelected
                      ? 'bg-[#6366F1] text-white font-medium'
                      : hasEvent
                        ? 'bg-[#6366F1]/14 text-[#C7D2FE] hover:bg-[#6366F1]/24'
                        : 'text-[#A1A6B5] hover:bg-[#1C1F26]'
                  }`}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          {selectedDayKey && (
            <button
              type="button"
              onClick={() => setSelectedDayKey(null)}
              className="w-full text-xs text-[#818CF8] hover:text-[#A5B4FC] pt-1"
            >
              Limpar filtro de data ({selectedDayKey.split('-').reverse().join('/')})
            </button>
          )}

          <p className="border-t border-[#252832] pt-3 text-[11px] text-[#707587] leading-relaxed">
            Modo local ativo. Exportação <span className="font-mono">.ics</span> disponível em cada compromisso. Sincronização OAuth com Google Calendar é opcional e não está ativada.
          </p>
        </div>

        {/* Lista de eventos + filtros */}
        <div className="lg:col-span-8 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg bg-[#16181D] border border-[#252832] p-1">
              {(
                [
                  { id: 'upcoming', label: 'Próximos' },
                  { id: 'past', label: 'Passados' },
                  { id: 'all', label: 'Todos' },
                ] as Array<{ id: ScopeFilter; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setSelectedDayKey(null);
                    setScope(opt.id);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    scope === opt.id && !selectedDayKey
                      ? 'bg-[#6366F1] text-white'
                      : 'text-[#A1A6B5] hover:text-[#F1F2F6]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <span className="font-mono text-xs tabular-nums text-[#707587]">
              {filteredEvents.length} {filteredEvents.length === 1 ? 'evento' : 'eventos'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#707587]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar título, local ou responsável..."
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#16181D] pl-8 pr-2.5 py-2 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as CalendarEventStatus | 'all')}
              aria-label="Filtrar por status do evento"
              className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
            >
              <option value="all">Todos status</option>
              <option value="scheduled">Agendado</option>
              <option value="confirmed">Confirmado</option>
              <option value="completed">Concluído</option>
              <option value="cancelled">Cancelado</option>
            </select>

            <select
              value={modalityFilter}
              onChange={(e) => setModalityFilter(e.target.value as MeetingModality | 'all')}
              aria-label="Filtrar por modalidade"
              className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
            >
              <option value="all">Modalidades</option>
              <option value="online">Online</option>
              <option value="in_person">Presencial</option>
              <option value="recording_import">Importação</option>
            </select>

            <select
              value={meetingFilter}
              onChange={(e) => setMeetingFilter(e.target.value)}
              aria-label="Filtrar por reunião vinculada"
              className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
            >
              <option value="all">Todas reuniões</option>
              <option value="__none__">Sem vínculo</option>
              {snapshot.meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>

          {uniqueOwners.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="calendar-owner-filter" className="text-xs text-[#707587]">
                Responsável:
              </label>
              <select
                id="calendar-owner-filter"
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value)}
                className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1 text-xs text-[#F1F2F6]"
              >
                <option value="all">Todos</option>
                {uniqueOwners.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {filteredEvents.length === 0 ? (
            <EmptyState
              icon={<CalendarIcon className="h-5 w-5" />}
              title="Nenhum evento nesta visualização"
              description={
                selectedDayKey
                  ? 'Não há compromissos registrados para o dia selecionado.'
                  : 'Crie um novo compromisso local, ajuste os filtros ou use o Assistente IA para propor um agendamento.'
              }
              actionLabel="Agendar evento"
              onAction={openCreateForm}
            />
          ) : (
            <div className="rounded-xl border border-[#252832] bg-[#16181D] divide-y divide-[#252832]">
              {filteredEvents.map((ev) => {
                const st = ev.status ?? 'scheduled';
                const linkedMeetingTitle = ev.meetingId
                  ? meetingTitleMap.get(ev.meetingId)
                  : undefined;

                return (
                  <article
                    key={ev.id}
                    className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 p-4 hover:bg-[#1C1F26]/70 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-mono tabular-nums text-[#818CF8]">
                          {formatDateTimePtBr(ev.startsAt)} – {formatTimePtBr(ev.endsAt)}
                        </span>
                        <span aria-hidden="true" className="text-[#707587]">·</span>
                        <span className={`font-medium ${EVENT_STATUS_COLOR[st]}`}>
                          {CALENDAR_EVENT_STATUS_LABELS[st]}
                        </span>
                      </div>
                      <h3
                        className={`mt-1 text-sm font-semibold break-words ${
                          st === 'cancelled'
                            ? 'line-through text-[#707587]'
                            : 'text-[#F1F2F6]'
                        }`}
                      >
                        {ev.title}
                      </h3>
                      {ev.description && (
                        <p className="mt-1 text-xs text-[#A1A6B5] leading-relaxed">
                          {ev.description}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#707587]">
                        <span>{MODALITY_LABELS[ev.modality]}</span>
                        {ev.ownerName && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#A1A6B5]">{ev.ownerName}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>Somente local</span>
                        {ev.locationOrLink && (
                          <>
                            <span aria-hidden="true">·</span>
                            {isSafeHttpUrl(ev.locationOrLink) ? (
                              <a
                                href={ev.locationOrLink.trim()}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[#818CF8] hover:text-[#A5B4FC]"
                              >
                                <span>Abrir link</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="truncate max-w-[220px]">{ev.locationOrLink}</span>
                            )}
                          </>
                        )}
                        {linkedMeetingTitle && ev.meetingId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => onOpenMeeting(ev.meetingId!)}
                              className="text-[#818CF8] hover:text-[#A5B4FC] truncate max-w-[200px]"
                            >
                              Reunião: {linkedMeetingTitle}
                            </button>
                          </>
                        )}
                      </div>
                      {(() => {
                        const evSegments = (ev.sourceSegmentIds ?? [])
                          .map((id) => segmentsById.get(id))
                          .filter((s): s is TranscriptSegment => Boolean(s));
                        if (evSegments.length === 0) return null;
                        const isOpen = expandedEvidenceId === ev.id;
                        return (
                          <div className="mt-2">
                            <button
                              type="button"
                              onClick={() => setExpandedEvidenceId(isOpen ? null : ev.id)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#818CF8] hover:text-[#C7D2FE]"
                            >
                              <FileText className="h-3 w-3" />
                              <span>
                                {evSegments.length}{' '}
                                {evSegments.length === 1 ? 'evidência' : 'evidências'} da transcrição
                              </span>
                              {isOpen ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                            </button>
                            {isOpen && (
                              <div className="mt-1.5 space-y-1">
                                {evSegments.map((seg) => (
                                  <p
                                    key={seg.id}
                                    className="rounded border border-[#252832] bg-[#13151A] px-2.5 py-1.5 text-[11px] text-[#A1A6B5] leading-relaxed"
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
                        );
                      })()}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <select
                        value={st}
                        onChange={(e) =>
                          void handleQuickStatus(ev, e.target.value as CalendarEventStatus)
                        }
                        aria-label={`Alterar status de ${ev.title}`}
                        className="rounded-md border border-[#2B2F3C] bg-[#13151A] px-2 py-1 text-[11px] text-[#F1F2F6]"
                      >
                        {(
                          ['scheduled', 'confirmed', 'completed', 'cancelled'] as CalendarEventStatus[]
                        ).map((opt) => (
                          <option key={opt} value={opt}>
                            {CALENDAR_EVENT_STATUS_LABELS[opt]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => downloadCalendarEventIcs(ev)}
                        aria-label={`Exportar ${ev.title} (.ics)`}
                        title="Exportar arquivo .ics"
                        className="p-1.5 text-[#707587] hover:text-[#F1F2F6]"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditForm(ev)}
                        aria-label={`Editar evento ${ev.title}`}
                        className="p-1.5 text-[#707587] hover:text-[#F1F2F6]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDelete(ev)}
                        aria-label={`Excluir evento ${ev.title}`}
                        className="p-1.5 text-[#707587] hover:text-[#F87171]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Excluir evento?"
        description={
          pendingDelete
            ? `O evento "${pendingDelete.title}" será removido da agenda local. A reunião vinculada (se houver) será preservada.`
            : ''
        }
        confirmLabel="Excluir"
        destructive
        onConfirm={async () => {
          if (!pendingDelete) return;
          const id = pendingDelete.id;
          setPendingDelete(null);
          await removeCalendarEvent(id);
          await onRefresh();
          onNotify('Evento removido.', 'info');
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
