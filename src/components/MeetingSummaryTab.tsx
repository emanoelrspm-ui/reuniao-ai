import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FileText,
  Loader2,
  Wand2,
} from 'lucide-react';
import type { TranscriptSegment } from '../models/entities';
import {
  GAP_KIND_LABELS,
  PROPOSAL_STATUS_LABELS,
  type StructuredMinutesDocument,
} from '../models/minutes';
import { formatDatePtBr, formatDateTimePtBr } from '../models/formatters';

interface MeetingSummaryTabProps {
  document: StructuredMinutesDocument | null;
  hasSavedMinutes: boolean;
  finalSegmentCount: number;
  segmentsById: Map<string, { segment: TranscriptSegment; index: number }>;
  modelUsed: string | null;
  chunkedBatches?: number;
  validationWarnings?: string[];
  aiConfigured: boolean;
  generating: boolean;
  onGenerate: () => void;
  onJumpToSegment: (segmentId: string) => void;
  onOpenMinutesTab: () => void;
  onOpenActionsTab: () => void;
}

function SegmentLinks({
  ids,
  segmentsById,
  onJump,
}: {
  ids: string[];
  segmentsById: Map<string, { segment: TranscriptSegment; index: number }>;
  onJump: (id: string) => void;
}) {
  const valid = ids.filter((id) => segmentsById.has(id));
  if (valid.length === 0) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 ml-1">
      {valid.map((id) => {
        const entry = segmentsById.get(id)!;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onJump(id)}
            title={`Ir para o trecho #${entry.index + 1} (${id}) na transcrição`}
            className="inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums text-[#818CF8] hover:text-[#C7D2FE] underline decoration-[#6366F1]/50 underline-offset-2 transition-colors"
          >
            <span>#{entry.index + 1}</span>
            <ArrowUpRight className="h-2.5 w-2.5" />
          </button>
        );
      })}
    </span>
  );
}

export function MeetingSummaryTab({
  document,
  hasSavedMinutes,
  finalSegmentCount,
  segmentsById,
  modelUsed,
  chunkedBatches,
  validationWarnings,
  aiConfigured,
  generating,
  onGenerate,
  onJumpToSegment,
  onOpenMinutesTab,
  onOpenActionsTab,
}: MeetingSummaryTabProps) {
  const hasContent =
    Boolean(document) &&
    (hasSavedMinutes ||
      (document?.executiveSummary.trim().length ?? 0) > 0 ||
      (document?.decisions.length ?? 0) > 0 ||
      (document?.proposals.length ?? 0) > 0 ||
      (document?.discussionByTopic.length ?? 0) > 0);

  if (!document || !hasContent) {
    return (
      <div className="rounded-xl border border-[#252832] bg-[#16181D] p-8 max-w-3xl space-y-4">
        <div className="flex items-start gap-3">
          <FileText className="h-5 w-5 text-[#818CF8] shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[#F1F2F6]">
              Resumo ainda não gerado
            </h2>
            <p className="text-sm text-[#A1A6B5] leading-relaxed">
              Gere a ata estruturada a partir dos{' '}
              <span className="font-mono tabular-nums text-[#F1F2F6]">{finalSegmentCount}</span>{' '}
              segmento(s) final(is) e dos metadados reais desta reunião. Nenhuma tarefa será criada automaticamente e a transcrição permanece preservada em caso de falha.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          {aiConfigured && (
            <button
              type="button"
              disabled={generating}
              onClick={onGenerate}
              className="inline-flex items-center gap-2 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[40px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 transition-colors"
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              <span>{generating ? 'Gerando ata estruturada...' : 'Gerar ata com IA'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenMinutesTab}
            className="inline-flex items-center gap-2 rounded-lg border border-[#323746] bg-[#1C1F26] px-4 py-2 min-h-[40px] text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] transition-colors"
          >
            <span>Preencher ata manualmente</span>
          </button>
        </div>
      </div>
    );
  }

  const isApproved = document.approval.status === 'approved';
  const timeRange =
    document.startTime && document.endTime
      ? `${document.startTime}–${document.endTime}`
      : document.startTime
        ? `Início ${document.startTime} (término a definir)`
        : 'Horário a definir';

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Cabeçalho e status de aprovação */}
      <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums">
              <span
                className={`inline-flex items-center gap-1 font-sans font-semibold ${
                  isApproved ? 'text-[#34D399]' : 'text-[#FBBF24]'
                }`}
              >
                {isApproved ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                <span>{isApproved ? 'Ata final aprovada' : 'Minuta (aguardando aprovação)'}</span>
              </span>
              {modelUsed && (
                <>
                  <span className="text-[#707587]">·</span>
                  <span className="text-[#A1A6B5]">{modelUsed}</span>
                </>
              )}
              {chunkedBatches && chunkedBatches > 1 && (
                <>
                  <span className="text-[#707587]">·</span>
                  <span className="text-[#818CF8]">Consolidada em {chunkedBatches} partes</span>
                </>
              )}
            </div>
            <h2 className="mt-2 text-lg font-semibold text-[#F1F2F6]">{document.title}</h2>
            <p className="mt-0.5 text-xs text-[#A1A6B5] font-mono tabular-nums">
              {document.date ? formatDatePtBr(document.date) : 'Data a definir'} · {timeRange} ·{' '}
              <span className="font-sans">{document.modality}</span> ·{' '}
              {document.confirmedParticipants.length} participante(s) confirmado(s)
            </p>
            {isApproved && document.approval.approvedAt && (
              <p className="mt-1 text-xs text-[#34D399]/90">
                Aprovada por {document.approval.approvedBy || 'Responsável não informado'} em{' '}
                {formatDateTimePtBr(document.approval.approvedAt)}.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {aiConfigured && (
              <button
                type="button"
                disabled={generating}
                onClick={onGenerate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/12 px-3 py-1.5 min-h-[36px] text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/22 disabled:opacity-50"
              >
                {generating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                <span>{generating ? 'Gerando...' : 'Regerar minuta'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenMinutesTab}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 py-1.5 min-h-[36px] text-xs font-medium text-white hover:bg-[#5255E5]"
            >
              <span>Editar e aprovar na Ata</span>
            </button>
          </div>
        </div>

        <div className="border-t border-[#252832] pt-4 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#707587]">
            Resumo executivo
          </h3>
          <p className="text-sm text-[#E4E6EE] leading-relaxed whitespace-pre-wrap">
            {document.executiveSummary || 'Resumo não preenchido.'}
          </p>
        </div>

        {/* Contadores objetivos */}
        <dl className="grid grid-cols-2 sm:grid-cols-6 gap-3 border-t border-[#252832] pt-4 text-xs">
          <div>
            <dt className="text-[#707587]">Assuntos</dt>
            <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#F1F2F6]">
              {document.discussionByTopic.length}
            </dd>
          </div>
          <div>
            <dt className="text-[#707587]">Propostas</dt>
            <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#F1F2F6]">
              {document.proposals.length}
            </dd>
          </div>
          <div>
            <dt className="text-[#707587]">Decisões</dt>
            <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#34D399]">
              {document.decisions.length}
            </dd>
          </div>
          <div>
            <dt className="text-[#707587]">Encaminhamentos</dt>
            <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#F1F2F6]">
              {document.referrals.length}
            </dd>
          </div>
          <div>
            <dt className="text-[#707587]">Tarefas sugeridas</dt>
            <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[#818CF8]">
              {document.suggestedTasks.length}
            </dd>
          </div>
          <div>
            <dt className="text-[#707587]">Lacunas/conflitos</dt>
            <dd
              className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${
                document.gapsAndConflicts.length > 0 ? 'text-[#FBBF24]' : 'text-[#F1F2F6]'
              }`}
            >
              {document.gapsAndConflicts.length}
            </dd>
          </div>
        </dl>
      </div>

      {validationWarnings && validationWarnings.length > 0 && (
        <div className="rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/8 p-4 text-xs text-[#FDE68A] space-y-1">
          <p className="font-semibold text-[#F1F2F6]">Avisos de validação de esquema</p>
          {validationWarnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}

      {/* Decisões vs Propostas lado a lado */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1F2F6]">
            Decisões confirmadas ({document.decisions.length})
          </h3>
          {document.decisions.length === 0 ? (
            <p className="text-xs text-[#707587]">Nenhuma decisão conclusiva registrada.</p>
          ) : (
            <ul className="divide-y divide-[#252832] border-t border-[#252832]">
              {document.decisions.map((dec) => (
                <li key={dec.id} className="py-2.5 text-sm space-y-1">
                  <p className="text-[#E4E6EE] leading-relaxed">
                    {dec.description}
                    <SegmentLinks
                      ids={dec.sourceSegmentIds}
                      segmentsById={segmentsById}
                      onJump={onJumpToSegment}
                    />
                  </p>
                  <p className="text-xs text-[#707587]">
                    Responsável: {dec.owner || 'A definir'}
                    {dec.rationale ? ` · Justificativa: ${dec.rationale}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1F2F6]">
            Propostas — não decididas ({document.proposals.length})
          </h3>
          {document.proposals.length === 0 ? (
            <p className="text-xs text-[#707587]">Nenhuma proposta em aberto registrada.</p>
          ) : (
            <ul className="divide-y divide-[#252832] border-t border-[#252832]">
              {document.proposals.map((prop) => (
                <li key={prop.id} className="py-2.5 text-sm space-y-1">
                  <p className="text-[#E4E6EE] leading-relaxed">
                    {prop.description}
                    <SegmentLinks
                      ids={prop.sourceSegmentIds}
                      segmentsById={segmentsById}
                      onJump={onJumpToSegment}
                    />
                  </p>
                  <p className="text-xs text-[#707587]">
                    Status: {PROPOSAL_STATUS_LABELS[prop.status]} · Proponente:{' '}
                    {prop.proposedBy || 'A definir'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Tarefas sugeridas + Lacunas e conflitos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              Tarefas sugeridas ({document.suggestedTasks.length})
            </h3>
            <button
              type="button"
              onClick={onOpenActionsTab}
              className="text-xs text-[#818CF8] hover:text-[#C7D2FE]"
            >
              Ver plano de ação
            </button>
          </div>
          <p className="text-[11px] text-[#707587]">
            Nenhuma tarefa é criada automaticamente. Revise e envie individualmente na aba Ata.
          </p>
          {document.suggestedTasks.length === 0 ? (
            <p className="text-xs text-[#707587]">Nenhuma tarefa sugerida identificada.</p>
          ) : (
            <ul className="divide-y divide-[#252832] border-t border-[#252832]">
              {document.suggestedTasks.map((t) => (
                <li key={t.id} className="py-2.5 text-xs space-y-0.5">
                  <p className="text-sm text-[#E4E6EE] font-medium">
                    {t.title}
                    <SegmentLinks
                      ids={t.sourceSegmentIds}
                      segmentsById={segmentsById}
                      onJump={onJumpToSegment}
                    />
                  </p>
                  <p className="text-[#707587] font-mono tabular-nums">
                    <span className="font-sans">
                      Resp.: {t.assigneeName || 'A definir'}
                    </span>{' '}
                    · Prazo:{' '}
                    {t.dueDateExpression || t.dueDateIso
                      ? [
                          t.dueDateExpression ? `"${t.dueDateExpression}"` : null,
                          t.dueDateIso ? formatDatePtBr(t.dueDateIso) : 'data absoluta a definir',
                        ]
                          .filter(Boolean)
                          .join(' → ')
                      : 'A definir'}
                    {t.addedToActionPlan ? ' · Enviada ao plano' : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1F2F6]">
            Lacunas e conflitos ({document.gapsAndConflicts.length})
          </h3>
          {document.gapsAndConflicts.length === 0 ? (
            <p className="text-xs text-[#707587]">Nenhuma lacuna ou conflito sinalizado.</p>
          ) : (
            <ul className="divide-y divide-[#252832] border-t border-[#252832]">
              {document.gapsAndConflicts.map((gap) => (
                <li key={gap.id} className="py-2.5 text-xs space-y-1">
                  <span className="font-semibold text-[#FBBF24]">
                    {GAP_KIND_LABELS[gap.kind]}
                  </span>
                  <p className="text-sm text-[#E4E6EE] leading-relaxed">
                    {gap.description}
                    <SegmentLinks
                      ids={gap.sourceSegmentIds}
                      segmentsById={segmentsById}
                      onJump={onJumpToSegment}
                    />
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
