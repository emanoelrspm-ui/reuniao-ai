import { ArrowRight, Calendar, CheckSquare, FolderOpen } from 'lucide-react';
import {
  ACTION_PRIORITY_LABELS,
  ACTION_STATUS_LABELS,
  MEETING_STATUS_LABELS,
  MODALITY_LABELS,
  type ActionItem,
  type AppDatabaseSnapshot,
  type DashboardMetrics,
  type NavigationSection,
} from '../models/entities';
import {
  formatDatePtBr,
  formatDateTimePtBr,
  formatDurationClock,
  isOverdueDate,
  statusColorClass,
} from '../models/formatters';
import { EmptyState } from './SharedUI';

interface DashboardViewProps {
  snapshot: AppDatabaseSnapshot;
  metrics: DashboardMetrics;
  loading: boolean;
  onNavigate: (section: NavigationSection) => void;
  onOpenMeeting: (meetingId: string) => void;
  onToggleActionDone: (action: ActionItem) => Promise<void>;
}

export function DashboardView({
  snapshot,
  metrics,
  loading,
  onNavigate,
  onOpenMeeting,
  onToggleActionDone,
}: DashboardViewProps) {
  const recentMeetings = snapshot.meetings.slice(0, 6);
  const pendingActions = snapshot.actionItems
    .filter((item) => item.status !== 'done')
    .slice(0, 5);
  const nowIso = new Date().toISOString();
  const upcomingEvents = snapshot.calendarEvents
    .filter((event) => event.endsAt >= nowIso)
    .slice(0, 5);

  const participantCountByMeeting = new Map<string, number>();
  for (const p of snapshot.participants) {
    participantCountByMeeting.set(
      p.meetingId,
      (participantCountByMeeting.get(p.meetingId) ?? 0) + 1
    );
  }

  const meetingTitleById = new Map<string, string>();
  for (const m of snapshot.meetings) {
    meetingTitleById.set(m.id, m.title);
  }

  if (loading) {
    return (
      <div className="space-y-8 animate-pulse" aria-busy="true" aria-label="Carregando indicadores">
        <div className="space-y-2">
          <div className="h-7 w-56 rounded bg-[#1C1F26]" />
          <div className="h-4 w-80 rounded bg-[#16181D]" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[116px] rounded-xl border border-[#252832] bg-[#16181D] p-5" />
          ))}
        </div>
        <div className="h-[280px] rounded-xl border border-[#252832] bg-[#16181D]" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
            Visão geral
          </h1>
          <p className="mt-1 text-sm text-[#A1A6B5]">
            Indicadores calculados exclusivamente a partir dos registros salvos localmente.
          </p>
        </div>
        {snapshot.meetings.length > 0 && (
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#818CF8] hover:text-[#A5B4FC] transition-colors whitespace-nowrap self-start sm:self-auto"
          >
            <span>Ver todo o histórico</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        )}
      </section>

      <section
        aria-label="Indicadores principais"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5">
          <p className="text-xs font-medium text-[#A1A6B5]">Reuniões registradas</p>
          <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-[#F1F2F6]">
            {metrics.totalMeetings}
          </p>
          <p className="mt-2 text-xs text-[#707587] tabular-nums">
            {metrics.completedMeetings} encerradas · {metrics.activeMeetings} em andamento
          </p>
        </div>

        <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5">
          <p className="text-xs font-medium text-[#A1A6B5]">Ações pendentes</p>
          <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-[#F1F2F6]">
            {metrics.pendingActions}
          </p>
          <p className="mt-2 text-xs text-[#707587] tabular-nums">
            <span className={metrics.overdueActions > 0 ? 'text-[#F87171]' : ''}>
              {metrics.overdueActions} atrasadas
            </span>{' '}
            · {metrics.completedActions} concluídas
          </p>
        </div>

        <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5">
          <p className="text-xs font-medium text-[#A1A6B5]">Atas finalizadas</p>
          <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-[#F1F2F6]">
            {metrics.finalizedMinutes}
          </p>
          <p className="mt-2 text-xs text-[#707587] tabular-nums">
            {metrics.totalTranscriptSegments} segmentos de transcrição
          </p>
        </div>

        <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5">
          <p className="text-xs font-medium text-[#A1A6B5]">Próximos eventos</p>
          <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-[#F1F2F6]">
            {metrics.upcomingEvents}
          </p>
          <p className="mt-2 text-xs text-[#707587] tabular-nums">
            {metrics.totalParticipants} participantes vinculados
          </p>
        </div>
      </section>

      <section aria-labelledby="recent-meetings-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 id="recent-meetings-heading" className="text-lg font-semibold text-[#F1F2F6]">
            Reuniões recentes
          </h2>
          {metrics.totalRecordedMetadataFiles > 0 && (
            <span className="text-xs text-[#707587] tabular-nums">
              {metrics.totalRecordedMetadataFiles}{' '}
              {metrics.totalRecordedMetadataFiles === 1
                ? 'arquivo vinculado (metadados)'
                : 'arquivos vinculados (metadados)'}
            </span>
          )}
        </div>

        {recentMeetings.length === 0 ? (
          <EmptyState
            icon={<FolderOpen className="h-5 w-5" />}
            title="Nenhuma reunião registrada"
            description="Quando você cadastrar reuniões presenciais, online ou importar metadados de gravações, elas aparecerão aqui com seus respectivos indicadores reais."
            actionLabel="Criar primeira reunião"
            onAction={() => onNavigate('new-meeting')}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#252832] bg-[#16181D]">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#252832] text-xs font-medium text-[#707587]">
                  <th className="py-3 px-4">Título</th>
                  <th className="py-3 px-4">Modalidade</th>
                  <th className="py-3 px-4">Data</th>
                  <th className="py-3 px-4 text-right">Participantes</th>
                  <th className="py-3 px-4 text-right">Duração</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252832]">
                {recentMeetings.map((meeting) => {
                  const count = participantCountByMeeting.get(meeting.id) ?? 0;
                  return (
                    <tr
                      key={meeting.id}
                      onClick={() => onOpenMeeting(meeting.id)}
                      className="cursor-pointer hover:bg-[#1C1F26] transition-colors"
                    >
                      <td className="py-3 px-4 font-medium text-[#F1F2F6]">
                        <span className="block truncate max-w-[280px]">{meeting.title}</span>
                        {meeting.objective && (
                          <span className="block truncate max-w-[280px] text-xs font-normal text-[#707587]">
                            {meeting.objective}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-[#A1A6B5] whitespace-nowrap">
                        {MODALITY_LABELS[meeting.modality]}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-[#A1A6B5] whitespace-nowrap">
                        {formatDateTimePtBr(meeting.scheduledAt)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-[#A1A6B5]">
                        {count}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-[#A1A6B5]">
                        {formatDurationClock(meeting.elapsedSeconds)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`text-xs font-medium ${statusColorClass(meeting.status)}`}>
                          {MEETING_STATUS_LABELS[meeting.status]}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="flex flex-col rounded-xl border border-[#252832] bg-[#16181D] p-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#252832]">
            <h2 className="text-base font-semibold text-[#F1F2F6]">Ações pendentes</h2>
            <button
              type="button"
              onClick={() => onNavigate('action-plan')}
              className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] transition-colors whitespace-nowrap"
            >
              Abrir plano de ação
            </button>
          </div>

          {pendingActions.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
              <CheckSquare className="h-5 w-5 text-[#707587] mb-2" />
              <p className="text-sm font-medium text-[#A1A6B5]">Nenhuma ação pendente</p>
              <p className="mt-1 text-xs text-[#707587] max-w-xs">
                Crie tarefas vinculadas às suas reuniões para acompanhar responsáveis e prazos.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#252832]">
              {pendingActions.map((action) => {
                const overdue = isOverdueDate(action.dueDate, false);
                const meetingTitle = meetingTitleById.get(action.meetingId);
                return (
                  <li key={action.id} className="flex items-start gap-3 py-3">
                    <input
                      type="checkbox"
                      checked={false}
                      onChange={() => void onToggleActionDone(action)}
                      aria-label={`Marcar ação "${action.title}" como concluída`}
                      className="mt-1 h-4 w-4 rounded border-[#323746] bg-[#13151A] accent-[#6366F1] cursor-pointer shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[#F1F2F6] truncate">{action.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#707587]">
                        <span>{action.assigneeName || 'Sem responsável'}</span>
                        <span aria-hidden="true">·</span>
                        <span className={statusColorClass(action.priority)}>
                          Prioridade {ACTION_PRIORITY_LABELS[action.priority].toLowerCase()}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{ACTION_STATUS_LABELS[action.status]}</span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-mono tabular-nums ${overdue ? 'text-[#F87171]' : ''}`}>
                          {overdue ? `Atrasada (${formatDatePtBr(action.dueDate)})` : formatDatePtBr(action.dueDate)}
                        </span>
                        {meetingTitle && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[160px]">{meetingTitle}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-col rounded-xl border border-[#252832] bg-[#16181D] p-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#252832]">
            <h2 className="text-base font-semibold text-[#F1F2F6]">Agenda próxima</h2>
            <button
              type="button"
              onClick={() => onNavigate('calendar')}
              className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] transition-colors whitespace-nowrap"
            >
              Abrir agenda
            </button>
          </div>

          {upcomingEvents.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
              <Calendar className="h-5 w-5 text-[#707587] mb-2" />
              <p className="text-sm font-medium text-[#A1A6B5]">Nenhum evento agendado</p>
              <p className="mt-1 text-xs text-[#707587] max-w-xs">
                Agende compromissos diretamente na Agenda ou ao cadastrar uma nova reunião.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#252832]">
              {upcomingEvents.map((event) => (
                <li key={event.id} className="py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-medium text-[#F1F2F6] truncate">{event.title}</p>
                    <span className="font-mono text-xs tabular-nums text-[#818CF8] whitespace-nowrap shrink-0">
                      {formatDateTimePtBr(event.startsAt)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#707587]">
                    <span>{MODALITY_LABELS[event.modality]}</span>
                    {event.locationOrLink && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[220px]">{event.locationOrLink}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>Armazenamento local</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
