import { useMemo, useState, type FormEvent } from 'react';
import {
  FileText,
  Filter,
  History,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  MEETING_STATUS_LABELS,
  MODALITY_LABELS,
  type AppDatabaseSnapshot,
  type Meeting,
  type MeetingModality,
  type MeetingStatus,
} from '../models/entities';
import {
  formatDateTimePtBr,
  formatDurationClock,
  statusColorClass,
  toLocalDateTimeInputValue,
} from '../models/formatters';
import { searchMeetingsBySubject } from '../services/meetingRetrieval';
import { saveMeeting } from '../services/repositories';
import { ConfirmDialog, EmptyState, ErrorBanner } from './SharedUI';

interface HistoryViewProps {
  snapshot: AppDatabaseSnapshot;
  onOpenMeeting: (meetingId: string, options?: { tab?: 'overview' | 'transcript' | 'summary' | 'minutes' | 'actions'; segmentId?: string }) => void;
  onOpenInChat: (meetingId: string) => void;
  onDeleteMeeting: (meetingId: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
  onCreateNew: () => void;
}

type SortOrder = 'relevance' | 'recent' | 'oldest';

export function HistoryView({
  snapshot,
  onOpenMeeting,
  onOpenInChat,
  onDeleteMeeting,
  onRefresh,
  onNotify,
  onCreateNew,
}: HistoryViewProps) {
  const [search, setSearch] = useState('');
  const [modalityFilter, setModalityFilter] = useState<MeetingModality | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<MeetingStatus | 'all'>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [onlyWithMinutes, setOnlyWithMinutes] = useState(false);
  const [sortOrder, setSortOrder] = useState<SortOrder>('recent');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<Meeting | null>(null);
  const [editingMeeting, setEditingMeeting] = useState<Meeting | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editObjective, setEditObjective] = useState('');
  const [editModality, setEditModality] = useState<MeetingModality>('online');
  const [editStatus, setEditStatus] = useState<MeetingStatus>('draft');
  const [editScheduledAt, setEditScheduledAt] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editAgendaItems, setEditAgendaItems] = useState<string[]>([]);
  const [newAgendaItem, setNewAgendaItem] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const counts = useMemo(() => {
    const participants = new Map<string, number>();
    const files = new Map<string, number>();
    const segments = new Map<string, number>();
    const actions = new Map<string, number>();
    const events = new Map<string, number>();
    const minutesStatus = new Map<string, 'draft' | 'approved'>();

    for (const p of snapshot.participants) {
      participants.set(p.meetingId, (participants.get(p.meetingId) ?? 0) + 1);
    }
    for (const f of snapshot.recordingFiles) {
      files.set(f.meetingId, (files.get(f.meetingId) ?? 0) + 1);
    }
    for (const s of snapshot.transcriptSegments) {
      if (s.status === 'final') {
        segments.set(s.meetingId, (segments.get(s.meetingId) ?? 0) + 1);
      }
    }
    for (const a of snapshot.actionItems) {
      actions.set(a.meetingId, (actions.get(a.meetingId) ?? 0) + 1);
    }
    for (const ev of snapshot.calendarEvents) {
      if (ev.meetingId) {
        events.set(ev.meetingId, (events.get(ev.meetingId) ?? 0) + 1);
      }
    }
    for (const m of snapshot.meetingMinutes) {
      minutesStatus.set(m.meetingId, m.finalized ? 'approved' : 'draft');
    }
    return { participants, files, segments, actions, events, minutesStatus };
  }, [snapshot]);

  const hasActiveQuery = search.trim().length > 0;
  const activeAdvancedCount =
    (fromDate ? 1 : 0) + (toDate ? 1 : 0) + (onlyWithMinutes ? 1 : 0);

  const matches = useMemo(() => {
    const raw = searchMeetingsBySubject(snapshot, search, {
      modality: modalityFilter,
      status: statusFilter,
      fromDate: fromDate || null,
      toDate: toDate || null,
      onlyWithMinutes,
    });

    const effectiveSort: SortOrder =
      hasActiveQuery && sortOrder === 'relevance'
        ? 'relevance'
        : sortOrder === 'oldest'
          ? 'oldest'
          : hasActiveQuery && sortOrder === 'recent'
            ? 'recent'
            : 'recent';

    if (effectiveSort === 'relevance') {
      return raw;
    }
    return [...raw].sort((a, b) =>
      effectiveSort === 'oldest'
        ? a.meeting.scheduledAt.localeCompare(b.meeting.scheduledAt)
        : b.meeting.scheduledAt.localeCompare(a.meeting.scheduledAt)
    );
  }, [
    snapshot,
    search,
    modalityFilter,
    statusFilter,
    fromDate,
    toDate,
    onlyWithMinutes,
    sortOrder,
    hasActiveQuery,
  ]);

  const clearFilters = () => {
    setSearch('');
    setModalityFilter('all');
    setStatusFilter('all');
    setFromDate('');
    setToDate('');
    setOnlyWithMinutes(false);
    setSortOrder('recent');
  };

  const openEditModal = (meeting: Meeting) => {
    setEditingMeeting(meeting);
    setEditTitle(meeting.title);
    setEditObjective(meeting.objective);
    setEditModality(meeting.modality);
    setEditStatus(meeting.status);
    setEditScheduledAt(toLocalDateTimeInputValue(new Date(meeting.scheduledAt)));
    setEditLocation(meeting.locationOrLink);
    setEditAgendaItems([...meeting.agendaItems]);
    setNewAgendaItem('');
    setEditError(null);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingMeeting || savingEdit) return;
    const cleanTitle = editTitle.trim();
    if (!cleanTitle) {
      setEditError('Informe o título da reunião.');
      return;
    }
    const parsedDate = new Date(editScheduledAt);
    if (Number.isNaN(parsedDate.getTime())) {
      setEditError('Informe uma data e hora válidas.');
      return;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      await saveMeeting({
        ...editingMeeting,
        title: cleanTitle,
        objective: editObjective.trim(),
        modality: editModality,
        status: editStatus,
        scheduledAt: parsedDate.toISOString(),
        locationOrLink: editLocation.trim(),
        agendaItems: editAgendaItems.map((i) => i.trim()).filter(Boolean),
      });
      await onRefresh();
      onNotify(`Reunião "${cleanTitle}" atualizada.`, 'success');
      setEditingMeeting(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Erro ao atualizar reunião.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const targetId = pendingDelete.id;
    setPendingDelete(null);
    await onDeleteMeeting(targetId);
  };

  const deleteDescription = useMemo(() => {
    if (!pendingDelete) return '';
    const p = counts.participants.get(pendingDelete.id) ?? 0;
    const f = counts.files.get(pendingDelete.id) ?? 0;
    const s = counts.segments.get(pendingDelete.id) ?? 0;
    const a = counts.actions.get(pendingDelete.id) ?? 0;
    const ev = counts.events.get(pendingDelete.id) ?? 0;
    const min = counts.minutesStatus.get(pendingDelete.id);
    const linked = [
      p > 0 ? `${p} participante(s)` : null,
      f > 0 ? `${f} arquivo(s)` : null,
      s > 0 ? `${s} segmento(s) de transcrição` : null,
      min ? `1 ata (${min === 'approved' ? 'aprovada' : 'minuta'})` : null,
      a > 0 ? `${a} tarefa(s)` : null,
      ev > 0 ? `${ev} evento(s) na agenda` : null,
    ].filter(Boolean);

    return `A reunião "${pendingDelete.title}" será removida permanentemente do IndexedDB e deixará de aparecer nas buscas e no Chat com IA.${
      linked.length > 0 ? ` Registros vinculados incluídos: ${linked.join(', ')}.` : ''
    }`;
  }, [pendingDelete, counts]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
          Histórico de reuniões
        </h1>
        <p className="mt-1 text-sm text-[#A1A6B5]">
          Pesquise por assunto em títulos, pautas, participantes, transcrições, atas e tarefas. Abra, edite ou exclua com confirmação.
        </p>
      </div>

      {snapshot.meetings.length === 0 ? (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title="Histórico vazio"
          description="Ainda não existem reuniões salvas no IndexedDB. Crie uma nova reunião para começar a organizar participantes, transcrições, atas e ações."
          actionLabel="Nova reunião"
          onAction={onCreateNew}
        />
      ) : (
        <>
          <div className="space-y-3">
            <div className="flex flex-col lg:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#707587]" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSearch(next);
                    if (next.trim() && sortOrder === 'recent') {
                      setSortOrder('relevance');
                    } else if (!next.trim() && sortOrder === 'relevance') {
                      setSortOrder('recent');
                    }
                  }}
                  placeholder="Pesquisar por assunto, fala da transcrição, decisão da ata, pauta ou participante..."
                  aria-label="Pesquisar reuniões por assunto"
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#16181D] pl-9 pr-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <select
                  value={modalityFilter}
                  onChange={(e) => setModalityFilter(e.target.value as MeetingModality | 'all')}
                  aria-label="Filtrar por modalidade"
                  className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-3 py-2.5 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  <option value="all">Todas as modalidades</option>
                  <option value="in_person">Presencial</option>
                  <option value="online">Online</option>
                  <option value="recording_import">Importação de gravação</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as MeetingStatus | 'all')}
                  aria-label="Filtrar por status"
                  className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-3 py-2.5 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  <option value="all">Todos os status</option>
                  <option value="draft">Rascunho</option>
                  <option value="in_progress">Em andamento</option>
                  <option value="paused">Pausada</option>
                  <option value="completed">Encerrada</option>
                  <option value="cancelled">Cancelada</option>
                </select>

                <button
                  type="button"
                  onClick={() => setShowAdvancedFilters((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2.5 text-sm transition-colors ${
                    showAdvancedFilters || activeAdvancedCount > 0
                      ? 'border-[#6366F1] bg-[#1C1F2A] text-[#C7D2FE]'
                      : 'border-[#2B2F3C] bg-[#16181D] text-[#A1A6B5] hover:text-[#F1F2F6]'
                  }`}
                >
                  <Filter className="h-4 w-4" />
                  <span>Período{activeAdvancedCount > 0 ? ` (${activeAdvancedCount})` : ''}</span>
                </button>
              </div>
            </div>

            {showAdvancedFilters && (
              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-[#252832] bg-[#16181D] p-3.5 text-xs">
                <label className="flex flex-col gap-1 text-[#A1A6B5]">
                  <span>Data inicial</span>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[#A1A6B5]">
                  <span>Data final</span>
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[#A1A6B5]">
                  <span>Ordenar por</span>
                  <select
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value as SortOrder)}
                    className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
                  >
                    {hasActiveQuery && <option value="relevance">Relevância do assunto</option>}
                    <option value="recent">Mais recentes</option>
                    <option value="oldest">Mais antigas</option>
                  </select>
                </label>
                <label className="inline-flex items-center gap-2 py-1.5 text-[#E4E6EE] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyWithMinutes}
                    onChange={(e) => setOnlyWithMinutes(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#323746] bg-[#101114] accent-[#6366F1]"
                  />
                  <span>Somente com ata</span>
                </label>
                {(hasActiveQuery ||
                  modalityFilter !== 'all' ||
                  statusFilter !== 'all' ||
                  activeAdvancedCount > 0) && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="ml-auto text-xs text-[#818CF8] hover:text-[#A5B4FC] py-1.5"
                  >
                    Limpar filtros
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 text-xs text-[#707587] tabular-nums">
            <span>
              Exibindo {matches.length} de {snapshot.meetings.length}{' '}
              {snapshot.meetings.length === 1 ? 'reunião' : 'reuniões'}
              {hasActiveQuery ? ' (busca lexical em metadados, transcrições, atas e tarefas)' : ''}
            </span>
          </div>

          {matches.length === 0 ? (
            <EmptyState
              title="Nenhum resultado encontrado"
              description="Nenhuma reunião corresponde ao assunto ou aos filtros aplicados."
              actionLabel="Limpar filtros"
              onAction={clearFilters}
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#252832] bg-[#16181D]">
              <table className="w-full min-w-[820px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[#252832] text-xs font-medium text-[#707587]">
                    <th className="py-3 px-4">Reunião e correspondências</th>
                    <th className="py-3 px-4">Modalidade</th>
                    <th className="py-3 px-4">Data</th>
                    <th className="py-3 px-4 text-right">Duração</th>
                    <th className="py-3 px-4 text-right">Vínculos</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252832]">
                  {matches.map(({ meeting, matchedFields, topSegments, matchedMinutesSnippet }) => {
                    const pCount = counts.participants.get(meeting.id) ?? 0;
                    const sCount = counts.segments.get(meeting.id) ?? 0;
                    const aCount = counts.actions.get(meeting.id) ?? 0;
                    const minState = counts.minutesStatus.get(meeting.id);

                    return (
                      <tr
                        key={meeting.id}
                        className="hover:bg-[#1C1F26] transition-colors align-top"
                      >
                        <td className="py-3.5 px-4 max-w-[380px]">
                          <button
                            type="button"
                            onClick={() => onOpenMeeting(meeting.id)}
                            className="text-left group w-full"
                          >
                            <span className="block font-medium text-[#F1F2F6] group-hover:text-[#A5B4FC] transition-colors truncate">
                              {meeting.title}
                            </span>
                            <span className="block text-xs text-[#707587] truncate mt-0.5">
                              {meeting.objective || 'Sem objetivo informado'}
                            </span>
                          </button>

                          {hasActiveQuery && matchedFields.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              <p className="text-[11px] text-[#818CF8]">
                                Encontrado em: {matchedFields.join(' · ')}
                              </p>
                              {matchedMinutesSnippet && (
                                <button
                                  type="button"
                                  onClick={() => onOpenMeeting(meeting.id, { tab: 'minutes' })}
                                  className="block w-full text-left rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-[11px] text-[#A1A6B5] hover:border-[#6366F1] transition-colors"
                                >
                                  <span className="inline-flex items-center gap-1 font-medium text-[#C7D2FE] mr-1.5">
                                    <FileText className="h-3 w-3" />
                                    Ata:
                                  </span>
                                  <span className="line-clamp-2">{matchedMinutesSnippet}</span>
                                </button>
                              )}
                              {topSegments.map((seg) => (
                                <button
                                  key={seg.segmentId}
                                  type="button"
                                  onClick={() =>
                                    onOpenMeeting(meeting.id, {
                                      tab: 'transcript',
                                      segmentId: seg.segmentId,
                                    })
                                  }
                                  className="block w-full text-left rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-[11px] text-[#A1A6B5] hover:border-[#6366F1] transition-colors"
                                >
                                  <span className="font-mono text-[#818CF8] mr-1.5">
                                    #{seg.segmentNumber}
                                    {seg.timeLabel ? ` · ${seg.timeLabel}` : ''}
                                  </span>
                                  <span className="text-[#E4E6EE] font-medium mr-1">
                                    {seg.speakerLabel}:
                                  </span>
                                  <span className="line-clamp-2">"{seg.text}"</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td
                          onClick={() => onOpenMeeting(meeting.id)}
                          className="py-3.5 px-4 text-[#A1A6B5] whitespace-nowrap cursor-pointer"
                        >
                          {MODALITY_LABELS[meeting.modality]}
                        </td>
                        <td
                          onClick={() => onOpenMeeting(meeting.id)}
                          className="py-3.5 px-4 font-mono text-xs tabular-nums text-[#A1A6B5] whitespace-nowrap cursor-pointer"
                        >
                          {formatDateTimePtBr(meeting.scheduledAt)}
                        </td>
                        <td
                          onClick={() => onOpenMeeting(meeting.id)}
                          className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-[#A1A6B5] cursor-pointer"
                        >
                          {formatDurationClock(meeting.elapsedSeconds)}
                        </td>
                        <td
                          onClick={() => onOpenMeeting(meeting.id)}
                          className="py-3.5 px-4 text-right text-xs text-[#707587] tabular-nums whitespace-nowrap cursor-pointer"
                        >
                          {pCount} part. · {sCount} seg. · {aCount} ações
                          {minState === 'approved'
                            ? ' · Ata aprovada'
                            : minState === 'draft'
                              ? ' · Minuta'
                              : ''}
                        </td>
                        <td
                          onClick={() => onOpenMeeting(meeting.id)}
                          className="py-3.5 px-4 whitespace-nowrap cursor-pointer"
                        >
                          <span className={`text-xs font-medium ${statusColorClass(meeting.status)}`}>
                            {MEETING_STATUS_LABELS[meeting.status]}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onOpenMeeting(meeting.id)}
                              className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] transition-colors px-2 py-1"
                            >
                              Abrir
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenInChat(meeting.id)}
                              title="Perguntar no Chat com IA sobre esta reunião"
                              aria-label={`Perguntar no Chat sobre ${meeting.title}`}
                              className="p-1.5 text-[#707587] hover:text-[#818CF8] transition-colors"
                            >
                              <MessageSquare className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(meeting)}
                              title="Editar dados da reunião"
                              aria-label={`Editar reunião ${meeting.title}`}
                              className="p-1.5 text-[#707587] hover:text-[#F1F2F6] transition-colors"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDelete(meeting)}
                              title="Excluir reunião"
                              aria-label={`Excluir reunião ${meeting.title}`}
                              className="p-1.5 text-[#707587] hover:text-[#F87171] transition-colors"
                            >
                              <Trash2 className="h-4 w-4" />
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
        </>
      )}

      {/* Modal de edição rápida da reunião */}
      {editingMeeting && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-meeting-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 py-6"
        >
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border border-[#2B2F3C] bg-[#16181D] p-5 sm:p-6">
            <div className="flex items-start justify-between gap-3 border-b border-[#252832] pb-3">
              <div>
                <h2
                  id="edit-meeting-dialog-title"
                  className="text-base font-semibold text-[#F1F2F6]"
                >
                  Editar reunião
                </h2>
                <p className="text-xs text-[#707587] mt-0.5">
                  Altere metadados e pauta diretamente no histórico. Para transcrição ou ata, clique em Abrir.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingMeeting(null)}
                aria-label="Fechar modal de edição"
                className="p-1 text-[#707587] hover:text-[#F1F2F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="mt-4 space-y-4">
              {editError && (
                <ErrorBanner message={editError} onDismiss={() => setEditError(null)} />
              )}

              <div>
                <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                  Título *
                </label>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                  Objetivo
                </label>
                <textarea
                  rows={2}
                  maxLength={600}
                  value={editObjective}
                  onChange={(e) => setEditObjective(e.target.value)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                    Data e hora *
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={editScheduledAt}
                    onChange={(e) => setEditScheduledAt(e.target.value)}
                    className="w-full rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                    Modalidade
                  </label>
                  <select
                    value={editModality}
                    onChange={(e) => setEditModality(e.target.value as MeetingModality)}
                    className="w-full rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  >
                    <option value="in_person">Presencial</option>
                    <option value="online">Online</option>
                    <option value="recording_import">Importação de gravação</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                    Status
                  </label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as MeetingStatus)}
                    className="w-full rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  >
                    <option value="draft">Rascunho</option>
                    <option value="in_progress">Em andamento</option>
                    <option value="paused">Pausada</option>
                    <option value="completed">Encerrada</option>
                    <option value="cancelled">Cancelada</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                    Local ou link
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={editLocation}
                    onChange={(e) => setEditLocation(e.target.value)}
                    placeholder="Sala ou URL"
                    className="w-full rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A1A6B5] mb-1">
                  Itens da pauta ({editAgendaItems.length})
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newAgendaItem}
                    onChange={(e) => setNewAgendaItem(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const v = newAgendaItem.trim();
                        if (v) {
                          setEditAgendaItems((prev) => [...prev, v]);
                          setNewAgendaItem('');
                        }
                      }
                    }}
                    placeholder="Adicionar tópico..."
                    className="flex-1 rounded-lg border border-[#2B2F3C] bg-[#101114] px-3 py-1.5 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const v = newAgendaItem.trim();
                      if (v) {
                        setEditAgendaItems((prev) => [...prev, v]);
                        setNewAgendaItem('');
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-1.5 text-xs font-medium text-[#E4E6EE] hover:border-[#6366F1]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Incluir</span>
                  </button>
                </div>
                {editAgendaItems.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {editAgendaItems.map((item, idx) => (
                      <li
                        key={`${idx}-${item}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-[#252832] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#E4E6EE]"
                      >
                        <span className="truncate">
                          {idx + 1}. {item}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditAgendaItems((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={`Remover tópico ${item}`}
                          className="text-[#707587] hover:text-[#F87171]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#252832] pt-4">
                <button
                  type="button"
                  onClick={() => setEditingMeeting(null)}
                  className="rounded-lg border border-[#323746] bg-[#16181D] px-3.5 py-2 text-xs font-medium text-[#A1A6B5] hover:text-[#F1F2F6]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="rounded-lg bg-[#6366F1] px-4 py-2 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50"
                >
                  {savingEdit ? 'Salvando...' : 'Salvar alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Excluir reunião permanentemente?"
        description={deleteDescription}
        confirmLabel="Excluir tudo"
        destructive
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
