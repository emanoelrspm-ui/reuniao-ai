import { useState } from 'react';
import {
  AlertTriangle,
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  CheckSquare,
  FileText,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  PendingCalendarProposal,
  PendingTaskProposal,
} from '../models/assistant';
import type {
  ActionItemPriority,
  AppDatabaseSnapshot,
  CalendarEventStatus,
  MeetingModality,
} from '../models/entities';
import { toLocalDateTimeInputValue } from '../models/formatters';
import {
  createActionItemIdempotent,
  createCalendarEventIdempotent,
  saveMeetingMinutes,
} from '../services/repositories';

type ProposalOutcome = 'pending' | 'approved' | 'duplicate' | 'rejected';

interface AssistantProposalsPanelProps {
  snapshot: AppDatabaseSnapshot;
  taskProposals: PendingTaskProposal[];
  eventProposals: PendingCalendarProposal[];
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
  onUpdateTaskProposal: (
    proposalId: string,
    updater: (prev: PendingTaskProposal) => PendingTaskProposal
  ) => void;
  onUpdateEventProposal: (
    proposalId: string,
    updater: (prev: PendingCalendarProposal) => PendingCalendarProposal
  ) => void;
  outcomes: Record<string, ProposalOutcome>;
  onSetOutcome: (proposalId: string, outcome: ProposalOutcome) => void;
}

function validateTaskDraft(p: PendingTaskProposal): string[] {
  const errs: string[] = [];
  if (!p.meetingId.trim()) errs.push('Selecione uma reunião vinculada.');
  if (!p.title.trim()) errs.push('Informe o título da tarefa.');
  if (p.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(p.dueDate.trim())) {
    errs.push('Prazo deve estar em formato YYYY-MM-DD ou vazio.');
  }
  return errs;
}

function validateEventDraft(p: PendingCalendarProposal): string[] {
  const errs: string[] = [];
  if (!p.title.trim()) errs.push('Informe o título do compromisso.');
  const s = new Date(p.startsAt);
  const e = new Date(p.endsAt);
  if (!p.startsAt || Number.isNaN(s.getTime())) errs.push('Início inválido.');
  if (!p.endsAt || Number.isNaN(e.getTime())) errs.push('Término inválido.');
  if (!Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && e <= s) {
    errs.push('Término deve ser posterior ao início.');
  }
  if (/^\s*(javascript|data|vbscript):/i.test(p.locationOrLink)) {
    errs.push('Link com esquema não permitido.');
  }
  return errs;
}

export function AssistantProposalsPanel({
  snapshot,
  taskProposals,
  eventProposals,
  onRefresh,
  onNotify,
  onUpdateTaskProposal,
  onUpdateEventProposal,
  outcomes,
  onSetOutcome,
}: AssistantProposalsPanelProps) {
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [committingId, setCommittingId] = useState<string | null>(null);
  const [committingBatch, setCommittingBatch] = useState(false);

  if (taskProposals.length === 0 && eventProposals.length === 0) return null;

  const isSelected = (id: string, defaultOn: boolean) =>
    selectedIds[id] !== undefined ? selectedIds[id] : defaultOn;

  const markMinuteTaskAddedIfMatched = async (meetingId: string, sourceActionId: string) => {
    const minutes = snapshot.meetingMinutes.find((m) => m.meetingId === meetingId);
    if (!minutes?.structured) return;
    const hasMatch = minutes.structured.suggestedTasks.some(
      (t) => t.id === sourceActionId && !t.addedToActionPlan
    );
    if (!hasMatch) return;
    await saveMeetingMinutes({
      ...minutes,
      structured: {
        ...minutes.structured,
        suggestedTasks: minutes.structured.suggestedTasks.map((t) =>
          t.id === sourceActionId ? { ...t, addedToActionPlan: true } : t
        ),
      },
    });
  };

  const commitTaskProposal = async (p: PendingTaskProposal, silent = false) => {
    const errs = validateTaskDraft(p);
    if (errs.length > 0) {
      if (!silent) onNotify(errs[0], 'error');
      return 'invalid' as const;
    }

    const participants = snapshot.participants.filter((pt) => pt.meetingId === p.meetingId);
    const cleanAssignee = (p.assigneeName ?? '').trim();
    const matched = cleanAssignee
      ? participants.find((pt) => pt.name.trim().toLowerCase() === cleanAssignee.toLowerCase())
      : undefined;

    const result = await createActionItemIdempotent({
      meetingId: p.meetingId,
      sourceActionId: p.sourceActionId,
      assigneeParticipantId: matched ? matched.id : null,
      assigneeName: matched ? matched.name : cleanAssignee,
      title: p.title.trim(),
      description: p.description.trim(),
      dueDate: p.dueDate && p.dueDate.trim() ? p.dueDate.trim() : null,
      dueDateExpression: p.dueDateExpression,
      priority: p.priority,
      status: p.status,
      sourceSegmentIds: p.sourceSegmentIds,
    });

    if (result.duplicate) {
      onSetOutcome(p.proposalId, 'duplicate');
      if (!silent) {
        onNotify(
          `Tarefa "${p.title}" já existia para esta reunião e ID de ação (duplicação evitada).`,
          'info'
        );
      }
      return 'duplicate' as const;
    }

    await markMinuteTaskAddedIfMatched(p.meetingId, p.sourceActionId);
    onSetOutcome(p.proposalId, 'approved');
    if (!silent) {
      onNotify(`Tarefa "${p.title}" aprovada e salva no Plano de ação.`, 'success');
    }
    return 'approved' as const;
  };

  const commitEventProposal = async (p: PendingCalendarProposal, silent = false) => {
    const errs = validateEventDraft(p);
    if (errs.length > 0) {
      if (!silent) onNotify(errs[0], 'error');
      return 'invalid' as const;
    }

    const result = await createCalendarEventIdempotent({
      meetingId: p.meetingId || null,
      sourceActionId: p.sourceActionId,
      title: p.title.trim(),
      description: p.description.trim(),
      startsAt: new Date(p.startsAt).toISOString(),
      endsAt: new Date(p.endsAt).toISOString(),
      modality: p.modality,
      locationOrLink: p.locationOrLink.trim(),
      status: p.status,
      ownerName: (p.ownerName ?? '').trim(),
      syncStatus: 'local_only',
      sourceSegmentIds: p.sourceSegmentIds,
    });

    if (result.duplicate) {
      onSetOutcome(p.proposalId, 'duplicate');
      if (!silent) {
        onNotify(
          `Compromisso "${p.title}" já existia para esta chave de idempotência (duplicação evitada).`,
          'info'
        );
      }
      return 'duplicate' as const;
    }

    onSetOutcome(p.proposalId, 'approved');
    if (!silent) {
      onNotify(`Compromisso "${p.title}" aprovado e salvo na Agenda local.`, 'success');
    }
    return 'approved' as const;
  };

  const actionableTasks = taskProposals.filter((p) => {
    const out = outcomes[p.proposalId] ?? 'pending';
    return out === 'pending' && !p.alreadyExists && validateTaskDraft(p).length === 0;
  });
  const actionableEvents = eventProposals.filter((p) => {
    const out = outcomes[p.proposalId] ?? 'pending';
    return out === 'pending' && !p.alreadyExists && validateEventDraft(p).length === 0;
  });
  const selectedTasks = actionableTasks.filter((p) => isSelected(p.proposalId, true));
  const selectedEvents = actionableEvents.filter((p) => isSelected(p.proposalId, true));
  const totalSelected = selectedTasks.length + selectedEvents.length;

  const handleConfirmSelectedBatch = async () => {
    if (totalSelected === 0) return;
    setCommittingBatch(true);
    let createdCount = 0;
    let dupCount = 0;
    try {
      for (const t of selectedTasks) {
        const st = await commitTaskProposal(t, true);
        if (st === 'approved') createdCount++;
        if (st === 'duplicate') dupCount++;
      }
      for (const ev of selectedEvents) {
        const st = await commitEventProposal(ev, true);
        if (st === 'approved') createdCount++;
        if (st === 'duplicate') dupCount++;
      }
      await onRefresh();
      onNotify(
        `${createdCount} proposta(s) aprovada(s) e salva(s)${
          dupCount > 0 ? ` · ${dupCount} duplicata(s) ignorada(s) por idempotência` : ''
        }.`,
        createdCount > 0 ? 'success' : 'info'
      );
    } finally {
      setCommittingBatch(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-[#6366F1]/35 bg-[#13151A] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252832] pb-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#C7D2FE]">
          <ShieldCheck className="h-4 w-4 text-[#818CF8]" />
          <span>
            Prévia de propostas ({taskProposals.length + eventProposals.length}) — aguardando aprovação explícita
          </span>
        </div>
        {actionableTasks.length + actionableEvents.length > 1 && (
          <button
            type="button"
            disabled={totalSelected === 0 || committingBatch}
            onClick={() => void handleConfirmSelectedBatch()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 transition-colors"
          >
            <Check className="h-3.5 w-3.5" />
            <span>
              {committingBatch
                ? 'Salvando...'
                : `Aprovar selecionadas (${totalSelected})`}
            </span>
          </button>
        )}
      </div>

      {/* Propostas de Tarefas */}
      {taskProposals.map((p) => {
        const outcome = outcomes[p.proposalId] ?? (p.alreadyExists ? 'duplicate' : 'pending');
        const errs = validateTaskDraft(p);
        const locked = outcome !== 'pending';
        const meetingParticipants = snapshot.participants.filter(
          (pt) => pt.meetingId === p.meetingId
        );

        return (
          <div
            key={p.proposalId}
            className="rounded-lg border border-[#252832] bg-[#16181D] p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                {!locked && (
                  <input
                    type="checkbox"
                    checked={isSelected(p.proposalId, true)}
                    onChange={(e) =>
                      setSelectedIds((prev) => ({
                        ...prev,
                        [p.proposalId]: e.target.checked,
                      }))
                    }
                    aria-label={`Selecionar proposta ${p.title}`}
                    className="h-4 w-4 rounded accent-[#6366F1] cursor-pointer"
                  />
                )}
                <CheckSquare className="h-3.5 w-3.5 text-[#818CF8]" />
                <span className="font-semibold text-[#F1F2F6]">Proposta de tarefa</span>
                <span className="font-mono text-[11px] text-[#707587]">
                  · {p.sourceActionId}
                </span>
              </div>
              <span
                className={`text-[11px] font-medium ${
                  outcome === 'approved'
                    ? 'text-[#34D399]'
                    : outcome === 'duplicate'
                      ? 'text-[#FBBF24]'
                      : outcome === 'rejected'
                        ? 'text-[#707587]'
                        : 'text-[#818CF8]'
                }`}
              >
                {outcome === 'approved'
                  ? 'Aprovada e salva'
                  : outcome === 'duplicate'
                    ? 'Já existente (idempotente)'
                    : outcome === 'rejected'
                      ? 'Descartada'
                      : 'Não executada — edite e confirme'}
              </span>
            </div>

            {p.rationale && (
              <p className="text-xs text-[#A1A6B5] leading-relaxed">{p.rationale}</p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Título *</label>
                <input
                  type="text"
                  disabled={locked}
                  value={p.title}
                  onChange={(e) =>
                    onUpdateTaskProposal(p.proposalId, (prev) => ({
                      ...prev,
                      title: e.target.value,
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Reunião vinculada *</label>
                <select
                  disabled={locked}
                  value={p.meetingId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const found = snapshot.meetings.find((m) => m.id === nextId);
                    onUpdateTaskProposal(p.proposalId, (prev) => ({
                      ...prev,
                      meetingId: nextId,
                      meetingTitle: found?.title ?? 'Reunião não definida',
                    }));
                  }}
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                >
                  <option value="">Selecione...</option>
                  {snapshot.meetings.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-[#707587]">Descrição (opcional)</label>
              <input
                type="text"
                disabled={locked}
                value={p.description}
                onChange={(e) =>
                  onUpdateTaskProposal(p.proposalId, (prev) => ({
                    ...prev,
                    description: e.target.value,
                  }))
                }
                placeholder="Critério de conclusão ou contexto"
                className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">
                  Responsável (opcional)
                </label>
                <input
                  type="text"
                  list={`participants-${p.proposalId}`}
                  disabled={locked}
                  value={p.assigneeName ?? ''}
                  onChange={(e) =>
                    onUpdateTaskProposal(p.proposalId, (prev) => ({
                      ...prev,
                      assigneeName: e.target.value || null,
                    }))
                  }
                  placeholder="A definir"
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] disabled:opacity-60 focus:border-[#6366F1]"
                />
                {meetingParticipants.length > 0 && (
                  <datalist id={`participants-${p.proposalId}`}>
                    {meetingParticipants.map((pt) => (
                      <option key={pt.id} value={pt.name} />
                    ))}
                  </datalist>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">
                  Prazo opcional
                  {p.dueDateExpression ? ` · citado: "${p.dueDateExpression}"` : ''}
                </label>
                <input
                  type="date"
                  disabled={locked}
                  value={p.dueDate ?? ''}
                  onChange={(e) =>
                    onUpdateTaskProposal(p.proposalId, (prev) => ({
                      ...prev,
                      dueDate: e.target.value || null,
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Prioridade</label>
                <select
                  disabled={locked}
                  value={p.priority}
                  onChange={(e) =>
                    onUpdateTaskProposal(p.proposalId, (prev) => ({
                      ...prev,
                      priority: e.target.value as ActionItemPriority,
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                >
                  <option value="low">Baixa</option>
                  <option value="medium">Média</option>
                  <option value="high">Alta</option>
                </select>
              </div>
            </div>

            {p.evidenceSnippets.length > 0 && (
              <div className="border-t border-[#252832] pt-2 space-y-1">
                <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[#A1A6B5]">
                  <FileText className="h-3 w-3 text-[#818CF8]" />
                  <span>Evidências da transcrição ({p.evidenceSnippets.length})</span>
                </p>
                {p.evidenceSnippets.map((ev) => (
                  <p
                    key={ev.segmentId}
                    className="text-[11px] text-[#A1A6B5] bg-[#13151A] border border-[#252832] rounded px-2.5 py-1.5 leading-relaxed"
                  >
                    <span className="font-medium text-[#E4E6EE]">{ev.speakerLabel}:</span>{' '}
                    &ldquo;{ev.text}&rdquo;
                  </p>
                ))}
              </div>
            )}

            {(errs.length > 0 || p.warnings.length > 0) && (
              <div className="space-y-1 text-[11px]">
                {errs.map((err, i) => (
                  <p key={`err-${i}`} className="flex items-center gap-1.5 text-[#FCA5A5]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span>{err}</span>
                  </p>
                ))}
                {p.warnings.map((w, i) => (
                  <p key={`warn-${i}`} className="flex items-center gap-1.5 text-[#FDE68A]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#252832] pt-2.5">
              <span className="font-mono text-[10px] text-[#707587] truncate max-w-[260px]">
                Chave: {p.idempotencyKey}
              </span>
              {outcome === 'pending' ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSetOutcome(p.proposalId, 'rejected')}
                    className="inline-flex items-center gap-1 rounded-md border border-[#323746] px-2.5 py-1.5 text-xs text-[#A1A6B5] hover:text-[#F1F2F6] hover:bg-[#1C1F26]"
                  >
                    <X className="h-3 w-3" />
                    <span>Descartar</span>
                  </button>
                  <button
                    type="button"
                    disabled={errs.length > 0 || committingId === p.proposalId}
                    onClick={async () => {
                      setCommittingId(p.proposalId);
                      try {
                        await commitTaskProposal(p);
                        await onRefresh();
                      } finally {
                        setCommittingId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-[#6366F1] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {committingId === p.proposalId ? 'Salvando...' : 'Aprovar e criar tarefa'}
                    </span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        );
      })}

      {/* Propostas de Compromissos */}
      {eventProposals.map((p) => {
        const outcome = outcomes[p.proposalId] ?? (p.alreadyExists ? 'duplicate' : 'pending');
        const errs = validateEventDraft(p);
        const locked = outcome !== 'pending';
        const startLocal =
          p.startsAt && !Number.isNaN(new Date(p.startsAt).getTime())
            ? toLocalDateTimeInputValue(new Date(p.startsAt))
            : '';
        const endLocal =
          p.endsAt && !Number.isNaN(new Date(p.endsAt).getTime())
            ? toLocalDateTimeInputValue(new Date(p.endsAt))
            : '';

        return (
          <div
            key={p.proposalId}
            className="rounded-lg border border-[#252832] bg-[#16181D] p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                {!locked && (
                  <input
                    type="checkbox"
                    checked={isSelected(p.proposalId, true)}
                    onChange={(e) =>
                      setSelectedIds((prev) => ({
                        ...prev,
                        [p.proposalId]: e.target.checked,
                      }))
                    }
                    aria-label={`Selecionar compromisso ${p.title}`}
                    className="h-4 w-4 rounded accent-[#6366F1] cursor-pointer"
                  />
                )}
                <CalendarIcon className="h-3.5 w-3.5 text-[#818CF8]" />
                <span className="font-semibold text-[#F1F2F6]">
                  Proposta de compromisso (agenda local)
                </span>
                <span className="font-mono text-[11px] text-[#707587]">
                  · {p.sourceActionId}
                </span>
              </div>
              <span
                className={`text-[11px] font-medium ${
                  outcome === 'approved'
                    ? 'text-[#34D399]'
                    : outcome === 'duplicate'
                      ? 'text-[#FBBF24]'
                      : outcome === 'rejected'
                        ? 'text-[#707587]'
                        : 'text-[#818CF8]'
                }`}
              >
                {outcome === 'approved'
                  ? 'Aprovado e agendado'
                  : outcome === 'duplicate'
                    ? 'Já existente (idempotente)'
                    : outcome === 'rejected'
                      ? 'Descartado'
                      : 'Não executado — edite e confirme'}
              </span>
            </div>

            {p.rationale && (
              <p className="text-xs text-[#A1A6B5] leading-relaxed">{p.rationale}</p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Título *</label>
                <input
                  type="text"
                  disabled={locked}
                  value={p.title}
                  onChange={(e) =>
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      title: e.target.value,
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">
                  Reunião vinculada (opcional)
                </label>
                <select
                  disabled={locked}
                  value={p.meetingId ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value || null;
                    const found = nextId
                      ? snapshot.meetings.find((m) => m.id === nextId)
                      : undefined;
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      meetingId: nextId,
                      meetingTitle: found?.title ?? null,
                    }));
                  }}
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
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

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Início *</label>
                <input
                  type="datetime-local"
                  disabled={locked}
                  value={startLocal}
                  onChange={(e) => {
                    const dt = new Date(e.target.value);
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      startsAt: Number.isNaN(dt.getTime()) ? '' : dt.toISOString(),
                    }));
                  }}
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Término *</label>
                <input
                  type="datetime-local"
                  disabled={locked}
                  value={endLocal}
                  onChange={(e) => {
                    const dt = new Date(e.target.value);
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      endsAt: Number.isNaN(dt.getTime()) ? '' : dt.toISOString(),
                    }));
                  }}
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Modalidade</label>
                <select
                  disabled={locked}
                  value={p.modality}
                  onChange={(e) =>
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      modality: e.target.value as MeetingModality,
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                >
                  <option value="online">Online</option>
                  <option value="in_person">Presencial</option>
                  <option value="recording_import">Importação de gravação</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Status</label>
                <select
                  disabled={locked}
                  value={p.status}
                  onChange={(e) =>
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      status: e.target.value as CalendarEventStatus,
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] disabled:opacity-60 focus:border-[#6366F1]"
                >
                  <option value="scheduled">Agendado</option>
                  <option value="confirmed">Confirmado</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Responsável (opcional)</label>
                <input
                  type="text"
                  disabled={locked}
                  value={p.ownerName ?? ''}
                  onChange={(e) =>
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      ownerName: e.target.value || null,
                    }))
                  }
                  placeholder="A definir"
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Local ou link</label>
                <input
                  type="text"
                  disabled={locked}
                  value={p.locationOrLink}
                  onChange={(e) =>
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      locationOrLink: e.target.value,
                    }))
                  }
                  placeholder="Sala ou URL http/https"
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#707587]">Descrição</label>
                <input
                  type="text"
                  disabled={locked}
                  value={p.description}
                  onChange={(e) =>
                    onUpdateEventProposal(p.proposalId, (prev) => ({
                      ...prev,
                      description: e.target.value,
                    }))
                  }
                  placeholder="Notas breves"
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#13151A] px-2.5 py-1.5 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] disabled:opacity-60 focus:border-[#6366F1]"
                />
              </div>
            </div>

            {p.evidenceSnippets.length > 0 && (
              <div className="border-t border-[#252832] pt-2 space-y-1">
                <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[#A1A6B5]">
                  <FileText className="h-3 w-3 text-[#818CF8]" />
                  <span>Evidências da transcrição ({p.evidenceSnippets.length})</span>
                </p>
                {p.evidenceSnippets.map((ev) => (
                  <p
                    key={ev.segmentId}
                    className="text-[11px] text-[#A1A6B5] bg-[#13151A] border border-[#252832] rounded px-2.5 py-1.5 leading-relaxed"
                  >
                    <span className="font-medium text-[#E4E6EE]">{ev.speakerLabel}:</span>{' '}
                    &ldquo;{ev.text}&rdquo;
                  </p>
                ))}
              </div>
            )}

            {(errs.length > 0 || p.warnings.length > 0) && (
              <div className="space-y-1 text-[11px]">
                {errs.map((err, i) => (
                  <p key={`err-${i}`} className="flex items-center gap-1.5 text-[#FCA5A5]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span>{err}</span>
                  </p>
                ))}
                {p.warnings.map((w, i) => (
                  <p key={`warn-${i}`} className="flex items-center gap-1.5 text-[#FDE68A]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#252832] pt-2.5">
              <span className="font-mono text-[10px] text-[#707587] truncate max-w-[260px]">
                Chave: {p.idempotencyKey}
              </span>
              {outcome === 'pending' ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSetOutcome(p.proposalId, 'rejected')}
                    className="inline-flex items-center gap-1 rounded-md border border-[#323746] px-2.5 py-1.5 text-xs text-[#A1A6B5] hover:text-[#F1F2F6] hover:bg-[#1C1F26]"
                  >
                    <X className="h-3 w-3" />
                    <span>Descartar</span>
                  </button>
                  <button
                    type="button"
                    disabled={errs.length > 0 || committingId === p.proposalId}
                    onClick={async () => {
                      setCommittingId(p.proposalId);
                      try {
                        await commitEventProposal(p);
                        await onRefresh();
                      } finally {
                        setCommittingId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-[#6366F1] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {committingId === p.proposalId
                        ? 'Salvando...'
                        : 'Aprovar e salvar na agenda'}
                    </span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
