import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FileText,
  Loader2,
  Printer,
  X,
} from 'lucide-react';
import {
  ACTION_PRIORITY_LABELS,
  ACTION_STATUS_LABELS,
  MEETING_IMPORT_STATUS_LABELS,
  MEETING_STATUS_LABELS,
  type ActionItem,
  type Meeting,
  type TranscriptSegment,
} from '../models/entities';
import {
  GAP_KIND_LABELS,
  PROPOSAL_STATUS_LABELS,
  type StructuredMinutesDocument,
} from '../models/minutes';
import {
  formatDatePtBr,
  formatDateTimePtBr,
  formatDurationClock,
} from '../models/formatters';
import {
  buildMinutesFileName,
  downloadMinutesDocx,
  downloadMinutesMarkdown,
  formatSegmentRefLabels,
  generateMinutesMarkdown,
  isMinutesDraft,
  type MinutesExportPayload,
} from '../services/minutesExport';

interface MinutesExportPreviewModalProps {
  open: boolean;
  meeting: Meeting;
  document: StructuredMinutesDocument;
  actionItems: ActionItem[];
  source: 'manual' | 'ai_assisted';
  modelUsed: string | null;
  workspaceName?: string;
  segmentsById: Map<string, { segment: TranscriptSegment; index: number }>;
  dirty?: boolean;
  onClose: () => void;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

type PreviewTab = 'document' | 'markdown';

function PrintableMinutesSheet({
  payload,
}: {
  payload: MinutesExportPayload;
}) {
  const { meeting, document: doc, source, modelUsed, segmentsById } = payload;
  const includeRefs = payload.includeSegmentRefs !== false;
  const draft = isMinutesDraft(doc);
  const actions = payload.actionItems.filter((a) => a.meetingId === meeting.id);
  const exportedAt = formatDateTimePtBr(payload.exportedAtIso ?? new Date().toISOString());
  const titleText = doc.title || meeting.title;

  const renderRefs = (ids: string[]) => {
    if (!includeRefs) return '—';
    const labels = formatSegmentRefLabels(ids, segmentsById);
    return labels.length > 0 ? labels.join(', ') : '—';
  };

  return (
    <article className="bg-white text-slate-900 text-[12px] leading-[1.48] font-sans">
      {/* Cabeçalho institucional da folha */}
      <div className="flex items-center justify-between gap-4 border-b border-slate-300 pb-2 mb-4 text-[10px] text-slate-600">
        <span className="font-medium truncate">
          {payload.workspaceName || 'Meeting AI'} · Ata de Reunião
        </span>
        <span
          className={`font-bold uppercase tracking-wider px-2 py-0.5 rounded border shrink-0 ${
            draft
              ? 'bg-amber-100 text-amber-900 border-amber-500'
              : 'bg-emerald-100 text-emerald-900 border-emerald-600'
          }`}
        >
          {draft ? 'MINUTA — NÃO APROVADA' : 'ATA FINAL APROVADA'}
        </span>
      </div>

      {/* Faixa destacada de status */}
      {draft ? (
        <div className="print-avoid-break mb-5 rounded border border-amber-500 border-l-4 bg-amber-50 px-3.5 py-2.5 text-amber-950">
          <p className="text-[11px] font-bold tracking-wide uppercase">
            MINUTA — NÃO APROVADA
          </p>
          <p className="text-[11px] mt-0.5 text-amber-900">
            Este documento encontra-se em revisão e ainda não recebeu aprovação explícita. Não substitui a ata final aprovada.
          </p>
        </div>
      ) : (
        <div className="print-avoid-break mb-5 rounded border border-emerald-600 border-l-4 bg-emerald-50 px-3.5 py-2.5 text-emerald-950">
          <p className="text-[11px] font-bold tracking-wide uppercase">
            ATA FINAL APROVADA
          </p>
          <p className="text-[11px] mt-0.5 text-emerald-900">
            Aprovada por <strong>{doc.approval.approvedBy || 'não informado'}</strong> em{' '}
            {doc.approval.approvedAt ? formatDateTimePtBr(doc.approval.approvedAt) : 'data não informada'}{' '}
            (Revisão nº {doc.approval.revisionCount}).
          </p>
        </div>
      )}

      {/* Título */}
      <header className="mb-5">
        <h1 className="text-[20px] font-bold text-slate-950 leading-tight">
          {draft ? '[MINUTA] ' : ''}
          {titleText}
        </h1>
        <p className="mt-1 text-[10.5px] text-slate-500 font-mono">
          ID da reunião: {meeting.id} · Exportado em {exportedAt}
        </p>
      </header>

      {/* 1. Metadados */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          1. Metadados da reunião
        </h2>
        <table className="print-table w-full border-collapse text-[11px]">
          <tbody>
            {[
              ['Status do documento', draft ? 'MINUTA — não aprovada' : 'Ata final aprovada'],
              [
                'Data',
                doc.date
                  ? formatDatePtBr(doc.date)
                  : formatDatePtBr(meeting.scheduledAt.slice(0, 10)),
              ],
              ['Horário', `${doc.startTime || 'A definir'} – ${doc.endTime || 'A definir'}`],
              ['Duração registrada', formatDurationClock(meeting.elapsedSeconds)],
              ['Modalidade', doc.modality],
              ['Status da reunião', MEETING_STATUS_LABELS[meeting.status]],
              ...(meeting.importStatus && meeting.importStatus !== 'none'
                ? [['Importação de gravação', MEETING_IMPORT_STATUS_LABELS[meeting.importStatus]]]
                : []),
              ['Local / Link', doc.locationOrLink || 'A definir'],
              ['Objetivo', doc.objective || 'A definir'],
              [
                'Origem da ata',
                source === 'ai_assisted'
                  ? `Assistida por IA (${modelUsed || 'Gemini'})`
                  : 'Manual',
              ],
            ].map(([label, value], idx) => (
              <tr key={label} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                <th className="w-[30%] text-left font-semibold text-slate-700 border border-slate-300 px-2.5 py-1.5 bg-indigo-50/60">
                  {label}
                </th>
                <td className="border border-slate-300 px-2.5 py-1.5 text-slate-900 break-words">
                  {value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {meeting.importStatus === 'partial' && (
          <div className="mt-2 rounded border border-amber-400 bg-amber-50 px-3 py-1.5 text-[10.5px] text-amber-900">
            <strong>Importação parcial:</strong> esta reunião possui blocos ou arquivos de gravação com falha/lacuna. Verifique a seção 11.
          </div>
        )}
      </section>

      {/* 2. Participantes */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          2. Participantes confirmados
        </h2>
        {doc.confirmedParticipants.length > 0 ? (
          <table className="print-table w-full border-collapse text-[11px]">
            <thead>
              <tr className="bg-indigo-50 text-slate-800">
                <th className="text-left border border-slate-300 px-2.5 py-1.5">Nome</th>
                <th className="text-left border border-slate-300 px-2.5 py-1.5">Função / Papel</th>
                <th className="text-left border border-slate-300 px-2.5 py-1.5 w-[16%]">
                  Organizador
                </th>
              </tr>
            </thead>
            <tbody>
              {doc.confirmedParticipants.map((p, idx) => (
                <tr key={`${p.name}-${idx}`} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                  <td className="border border-slate-300 px-2.5 py-1.5 font-medium">{p.name}</td>
                  <td className="border border-slate-300 px-2.5 py-1.5 text-slate-700">
                    {p.role || '—'}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5">
                    {p.isOrganizer ? 'Sim' : 'Não'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="italic text-slate-500 text-[11px]">
            Nenhum participante confirmado informado.
          </p>
        )}
      </section>

      {/* 3. Pauta */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          3. Pauta
        </h2>
        {doc.agenda.length > 0 ? (
          <ol className="list-decimal list-inside space-y-1 text-[11.5px]">
            {doc.agenda.map((item, idx) => (
              <li key={`${idx}-${item}`}>{item}</li>
            ))}
          </ol>
        ) : (
          <p className="italic text-slate-500 text-[11px]">Pauta não informada.</p>
        )}
      </section>

      {/* 4. Resumo executivo */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          4. Resumo executivo
        </h2>
        <p className="text-[11.5px] whitespace-pre-wrap text-slate-800">
          {doc.executiveSummary?.trim() || 'Não preenchido.'}
        </p>
      </section>

      {/* 5. Discussão por assunto */}
      <section className="mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          5. Discussão por assunto
        </h2>
        {doc.discussionByTopic.length > 0 ? (
          <div className="space-y-3">
            {doc.discussionByTopic.map((topic) => (
              <div key={topic.id} className="print-avoid-break">
                <h3 className="text-[11.5px] font-bold text-slate-900">{topic.topic}</h3>
                {topic.summary && (
                  <p className="text-[11px] text-slate-800 mt-0.5 whitespace-pre-wrap">
                    {topic.summary}
                  </p>
                )}
                {topic.keyPoints.length > 0 && (
                  <ul className="list-disc list-inside mt-1 space-y-0.5 text-[11px] text-slate-700">
                    {topic.keyPoints.map((kp, i) => (
                      <li key={i}>{kp}</li>
                    ))}
                  </ul>
                )}
                {includeRefs && topic.sourceSegmentIds.length > 0 && (
                  <p className="text-[10px] font-mono text-slate-500 mt-0.5">
                    Evidências: trechos {renderRefs(topic.sourceSegmentIds)}
                  </p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="italic text-slate-500 text-[11px]">Nenhum assunto registrado.</p>
        )}
      </section>

      {/* 6. Propostas (não decididas) */}
      <section className="mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          6. Propostas (não decididas)
        </h2>
        {doc.proposals.length > 0 ? (
          <table className="print-table w-full border-collapse text-[11px]">
            <thead>
              <tr className="bg-indigo-50 text-slate-800">
                <th className="text-left border border-slate-300 px-2 py-1.5">Proposta</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[18%]">Status</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[20%]">Proponente</th>
                {includeRefs && (
                  <th className="text-left border border-slate-300 px-2 py-1.5 w-[14%]">
                    Trechos
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.proposals.map((p, idx) => (
                <tr key={p.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                  <td className="border border-slate-300 px-2 py-1.5">{p.description}</td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {PROPOSAL_STATUS_LABELS[p.status]}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {p.proposedBy || 'A definir'}
                  </td>
                  {includeRefs && (
                    <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px] text-slate-600">
                      {renderRefs(p.sourceSegmentIds)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="italic text-slate-500 text-[11px]">Nenhuma proposta registrada.</p>
        )}
      </section>

      {/* 7. Decisões */}
      <section className="mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          7. Decisões
        </h2>
        {doc.decisions.length > 0 ? (
          <table className="print-table w-full border-collapse text-[11px]">
            <thead>
              <tr className="bg-indigo-50 text-slate-800">
                <th className="text-left border border-slate-300 px-2 py-1.5">Decisão</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[18%]">
                  Responsável
                </th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[26%]">
                  Justificativa
                </th>
                {includeRefs && (
                  <th className="text-left border border-slate-300 px-2 py-1.5 w-[14%]">
                    Trechos
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.decisions.map((d, idx) => (
                <tr key={d.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                  <td className="border border-slate-300 px-2 py-1.5 font-medium">
                    {d.description}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {d.owner || 'A definir'}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-slate-700">
                    {d.rationale || '—'}
                  </td>
                  {includeRefs && (
                    <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px] text-slate-600">
                      {renderRefs(d.sourceSegmentIds)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="italic text-slate-500 text-[11px]">Nenhuma decisão registrada.</p>
        )}
      </section>

      {/* 8. Encaminhamentos */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          8. Encaminhamentos
        </h2>
        {doc.referrals.length > 0 ? (
          <ul className="list-disc list-inside space-y-1 text-[11px]">
            {doc.referrals.map((r) => (
              <li key={r.id}>
                <span>{r.description}</span>{' '}
                <span className="text-slate-600 italic">
                  — Responsável: {r.owner || 'A definir'}
                  {includeRefs && r.sourceSegmentIds.length > 0
                    ? ` (Trechos: ${renderRefs(r.sourceSegmentIds)})`
                    : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="italic text-slate-500 text-[11px]">Nenhum encaminhamento registrado.</p>
        )}
      </section>

      {/* 9. Plano de ação cadastrado */}
      <section className="mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          9. Plano de ação cadastrado ({actions.length})
        </h2>
        {actions.length > 0 ? (
          <table className="print-table w-full border-collapse text-[10.5px]">
            <thead>
              <tr className="bg-indigo-50 text-slate-800">
                <th className="text-left border border-slate-300 px-2 py-1.5">Tarefa</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[17%]">
                  Responsável
                </th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[15%]">Prazo</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[11%]">Prior.</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[12%]">Status</th>
                {includeRefs && (
                  <th className="text-left border border-slate-300 px-2 py-1.5 w-[11%]">
                    Trechos
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {actions.map((a, idx) => (
                <tr key={a.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                  <td className="border border-slate-300 px-2 py-1.5">
                    <span className="font-semibold text-slate-900 block">{a.title}</span>
                    {a.description && (
                      <span className="text-slate-600 text-[10px] block mt-0.5">
                        {a.description}
                      </span>
                    )}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {a.assigneeName || 'A definir'}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px]">
                    {a.dueDate
                      ? formatDatePtBr(a.dueDate)
                      : a.dueDateExpression
                        ? `${a.dueDateExpression} (rel.)`
                        : 'A definir'}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {ACTION_PRIORITY_LABELS[a.priority]}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {ACTION_STATUS_LABELS[a.status]}
                  </td>
                  {includeRefs && (
                    <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px] text-slate-600">
                      {renderRefs(a.sourceSegmentIds ?? [])}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="italic text-slate-500 text-[11px]">
            Nenhuma tarefa cadastrada no Plano de ação para esta reunião.
          </p>
        )}

        {doc.suggestedTasks.length > 0 && (
          <div className="mt-3">
            <h3 className="text-[11px] font-bold text-slate-700 mb-1.5">
              Tarefas sugeridas na ata ({doc.suggestedTasks.length})
            </h3>
            <table className="print-table w-full border-collapse text-[10.5px]">
              <thead>
                <tr className="bg-slate-100 text-slate-800">
                  <th className="text-left border border-slate-300 px-2 py-1">Sugestão</th>
                  <th className="text-left border border-slate-300 px-2 py-1 w-[17%]">
                    Responsável
                  </th>
                  <th className="text-left border border-slate-300 px-2 py-1 w-[16%]">
                    Prazo original
                  </th>
                  <th className="text-left border border-slate-300 px-2 py-1 w-[13%]">Data abs.</th>
                  <th className="text-left border border-slate-300 px-2 py-1 w-[16%]">Situação</th>
                </tr>
              </thead>
              <tbody>
                {doc.suggestedTasks.map((t, idx) => (
                  <tr key={t.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                    <td className="border border-slate-300 px-2 py-1 font-medium">{t.title}</td>
                    <td className="border border-slate-300 px-2 py-1">
                      {t.assigneeName || 'A definir'}
                    </td>
                    <td className="border border-slate-300 px-2 py-1">
                      {t.dueDateExpression || 'A definir'}
                    </td>
                    <td className="border border-slate-300 px-2 py-1 font-mono text-[10px]">
                      {t.dueDateIso ? formatDatePtBr(t.dueDateIso) : 'A definir'}
                    </td>
                    <td className="border border-slate-300 px-2 py-1">
                      {t.addedToActionPlan ? 'Cadastrada' : 'Aguardando confirmação'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 10. Pendências */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          10. Pendências
        </h2>
        {doc.pendingItems.length > 0 ? (
          <table className="print-table w-full border-collapse text-[11px]">
            <thead>
              <tr className="bg-indigo-50 text-slate-800">
                <th className="text-left border border-slate-300 px-2 py-1.5">Pendência</th>
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[22%]">
                  Responsável
                </th>
                {includeRefs && (
                  <th className="text-left border border-slate-300 px-2 py-1.5 w-[14%]">
                    Trechos
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.pendingItems.map((p, idx) => (
                <tr key={p.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                  <td className="border border-slate-300 px-2 py-1.5">{p.description}</td>
                  <td className="border border-slate-300 px-2 py-1.5">
                    {p.owner || 'A definir'}
                  </td>
                  {includeRefs && (
                    <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px] text-slate-600">
                      {renderRefs(p.sourceSegmentIds)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="italic text-slate-500 text-[11px]">Nenhuma pendência registrada.</p>
        )}
      </section>

      {/* 11. Lacunas e conflitos */}
      <section className="print-avoid-break mb-5">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          11. Lacunas e conflitos
        </h2>
        {doc.gapsAndConflicts.length > 0 ? (
          <table className="print-table w-full border-collapse text-[11px]">
            <thead>
              <tr className="bg-indigo-50 text-slate-800">
                <th className="text-left border border-slate-300 px-2 py-1.5 w-[20%]">Tipo</th>
                <th className="text-left border border-slate-300 px-2 py-1.5">Descrição</th>
                {includeRefs && (
                  <th className="text-left border border-slate-300 px-2 py-1.5 w-[14%]">
                    Trechos
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.gapsAndConflicts.map((g, idx) => (
                <tr key={g.id} className={idx % 2 === 1 ? 'bg-slate-50' : ''}>
                  <td className="border border-slate-300 px-2 py-1.5 font-semibold">
                    {GAP_KIND_LABELS[g.kind]}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5">{g.description}</td>
                  {includeRefs && (
                    <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px] text-slate-600">
                      {renderRefs(g.sourceSegmentIds)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="italic text-slate-500 text-[11px]">
            Nenhuma lacuna ou conflito sinalizado.
          </p>
        )}
      </section>

      {/* 12. Aprovação e assinaturas */}
      <section className="print-avoid-break mb-4">
        <h2 className="text-[12.5px] font-bold text-indigo-800 border-b border-indigo-200 pb-1 mb-2">
          12. Aprovação e registro formal
        </h2>
        <div
          className={`rounded border p-3.5 text-[11px] ${
            draft ? 'border-amber-400 bg-amber-50/40' : 'border-emerald-500 bg-emerald-50/40'
          }`}
        >
          {draft ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-amber-900">
                  Status: MINUTA — não aprovada
                </span>
                <span className="font-mono text-[10px] text-slate-600">
                  Revisão nº {doc.approval.revisionCount}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-4 pt-3">
                <div>
                  <div className="border-b border-slate-400 h-6" />
                  <p className="text-[10px] text-slate-600 mt-1">Nome do aprovador</p>
                </div>
                <div>
                  <div className="border-b border-slate-400 h-6" />
                  <p className="text-[10px] text-slate-600 mt-1">Data e hora da aprovação</p>
                </div>
              </div>
              <div className="pt-2">
                <div className="border-b border-slate-400 h-6" />
                <p className="text-[10px] text-slate-600 mt-1">Assinatura / visto</p>
              </div>
              {doc.approval.note && (
                <p className="text-[10.5px] text-slate-700 pt-1">
                  <strong>Observações:</strong> {doc.approval.note}
                </p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <span className="text-[10px] uppercase text-slate-500 block">Status</span>
                <strong className="text-emerald-900">Ata final aprovada</strong>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-500 block">Revisão</span>
                <span className="font-mono">Nº {doc.approval.revisionCount}</span>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-500 block">Aprovado por</span>
                <strong>{doc.approval.approvedBy || 'Não informado'}</strong>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-500 block">Data e hora</span>
                <span className="font-mono">
                  {doc.approval.approvedAt
                    ? formatDateTimePtBr(doc.approval.approvedAt)
                    : 'Não informada'}
                </span>
              </div>
              {doc.approval.note && (
                <div className="sm:col-span-2 pt-1 border-t border-emerald-200">
                  <span className="text-[10px] uppercase text-slate-500 block">Observações</span>
                  <span className="text-slate-800">{doc.approval.note}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Rodapé da folha */}
      <footer className="border-t border-slate-300 pt-2 mt-6 flex items-center justify-between gap-2 text-[9.5px] text-slate-500 font-mono">
        <span>Meeting AI · Exportação restrita à reunião {meeting.id}</span>
        <span>{exportedAt}</span>
      </footer>
    </article>
  );
}

export function MinutesExportPreviewModal({
  open,
  meeting,
  document: doc,
  actionItems,
  source,
  modelUsed,
  workspaceName,
  segmentsById,
  dirty,
  onClose,
  onNotify,
}: MinutesExportPreviewModalProps) {
  const [previewTab, setPreviewTab] = useState<PreviewTab>('document');
  const [includeSegmentRefs, setIncludeSegmentRefs] = useState(true);
  const [exportingDocx, setExportingDocx] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);

  const exportedAtIso = useMemo(() => new Date().toISOString(), [open]);

  const payload: MinutesExportPayload = useMemo(
    () => ({
      meeting,
      document: doc,
      actionItems: actionItems.filter((a) => a.meetingId === meeting.id),
      source,
      modelUsed,
      workspaceName,
      segmentsById,
      includeSegmentRefs,
      exportedAtIso,
    }),
    [meeting, doc, actionItems, source, modelUsed, workspaceName, segmentsById, includeSegmentRefs, exportedAtIso]
  );

  const markdownPreview = useMemo(
    () => (open ? generateMinutesMarkdown(payload) : ''),
    [open, payload]
  );

  if (!open) return null;

  const draft = isMinutesDraft(doc);
  const mdFileName = buildMinutesFileName(meeting, doc, 'md');
  const docxFileName = buildMinutesFileName(meeting, doc, 'docx');

  const handleDownloadMd = () => {
    try {
      const name = downloadMinutesMarkdown(payload);
      onNotify(`Ata exportada em Markdown (${name}).`, 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Erro ao exportar Markdown.',
        'error'
      );
    }
  };

  const handleDownloadDocx = async () => {
    if (exportingDocx) return;
    setExportingDocx(true);
    try {
      const name = await downloadMinutesDocx(payload);
      onNotify(`Arquivo DOCX real gerado (${name}).`, 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Erro ao gerar arquivo DOCX.',
        'error'
      );
    } finally {
      setExportingDocx(false);
    }
  };

  const handlePrintPdf = () => {
    const prevTitle = window.document.title;
    window.document.title = `${draft ? '[MINUTA] ' : ''}Ata - ${doc.title || meeting.title}`;
    window.setTimeout(() => {
      window.print();
      window.setTimeout(() => {
        window.document.title = prevTitle;
      }, 400);
    }, 60);
  };

  const handleCopyMd = async () => {
    try {
      await navigator.clipboard.writeText(markdownPreview);
      setCopiedMd(true);
      onNotify('Markdown copiado para a área de transferência.', 'info');
      window.setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      onNotify('Não foi possível copiar automaticamente. Use o botão Baixar .md.', 'info');
    }
  };

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-minutes-title"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-6"
      >
        <div className="flex flex-col w-full max-w-5xl max-h-[92vh] rounded-xl border border-[#2B2F3C] bg-[#16181D] overflow-hidden">
          {/* Header do modal */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#252832] px-5 py-4 shrink-0">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="export-minutes-title"
                  className="text-base font-semibold text-[#F1F2F6]"
                >
                  Prévia e exportação da ata
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${
                    draft
                      ? 'bg-[#FBBF24]/15 text-[#FBBF24] border border-[#FBBF24]/35'
                      : 'bg-[#34D399]/15 text-[#34D399] border border-[#34D399]/35'
                  }`}
                >
                  {draft ? (
                    <>
                      <AlertTriangle className="h-3 w-3" />
                      MINUTA — não aprovada
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3 w-3" />
                      Ata final aprovada
                    </>
                  )}
                </span>
              </div>
              <p className="mt-1 text-xs text-[#A1A6B5] truncate">
                Escopo exclusivo: <span className="text-[#F1F2F6]">{doc.title || meeting.title}</span>{' '}
                · {payload.actionItems.length} tarefa(s) do plano de ação incluída(s)
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar prévia de exportação"
              className="p-1.5 text-[#707587] hover:text-[#F1F2F6] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {dirty && (
            <div className="border-b border-[#FBBF24]/30 bg-[#FBBF24]/10 px-5 py-2 text-xs text-[#FDE68A] shrink-0">
              Atenção: há edições ainda não salvas na ata. A prévia e os arquivos exportados refletem o conteúdo atual em tela.
            </div>
          )}

          {/* Barra de alternância e opções */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252832] bg-[#13151A] px-5 py-2.5 shrink-0">
            <div className="inline-flex rounded-lg border border-[#2B2F3C] bg-[#101114] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setPreviewTab('document')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                  previewTab === 'document'
                    ? 'bg-[#6366F1] text-white'
                    : 'text-[#A1A6B5] hover:text-[#F1F2F6]'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Documento (PDF / DOCX)</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('markdown')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                  previewTab === 'markdown'
                    ? 'bg-[#6366F1] text-white'
                    : 'text-[#A1A6B5] hover:text-[#F1F2F6]'
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span>Markdown (.md)</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-2 text-[#E4E6EE] cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSegmentRefs}
                  onChange={(e) => setIncludeSegmentRefs(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#323746] bg-[#101114] accent-[#6366F1]"
                />
                <span>Incluir referências de trechos (#N)</span>
              </label>

              {previewTab === 'markdown' && (
                <button
                  type="button"
                  onClick={() => void handleCopyMd()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#16181D] px-2.5 py-1 text-xs text-[#E4E6EE] hover:border-[#6366F1]"
                >
                  {copiedMd ? (
                    <Check className="h-3.5 w-3.5 text-[#34D399]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedMd ? 'Copiado' : 'Copiar .md'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Área da prévia */}
          <div className="flex-1 overflow-y-auto bg-[#0D0E11] p-4 sm:p-6">
            {previewTab === 'document' ? (
              <div className="mx-auto max-w-[794px] rounded-md bg-white p-6 sm:p-10 shadow-xl ring-1 ring-black/15">
                <PrintableMinutesSheet payload={payload} />
              </div>
            ) : (
              <pre className="mx-auto max-w-4xl rounded-lg border border-[#252832] bg-[#13151A] p-4 sm:p-5 text-xs font-mono text-[#E4E6EE] whitespace-pre-wrap break-words leading-relaxed">
                {markdownPreview}
              </pre>
            )}
          </div>

          {/* Rodapé com ações de exportação */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-[#252832] bg-[#13151A] px-5 py-3.5 shrink-0">
            <p className="text-[11px] text-[#707587] font-mono truncate">
              {previewTab === 'markdown' ? mdFileName : docxFileName} · OOXML real (docx)
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadMd}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3.5 py-2 text-xs font-medium text-[#E4E6EE] hover:border-[#6366F1] transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Markdown (.md)</span>
              </button>
              <button
                type="button"
                onClick={handlePrintPdf}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3.5 py-2 text-xs font-medium text-[#E4E6EE] hover:border-[#6366F1] transition-colors"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>Imprimir / Salvar PDF</span>
              </button>
              <button
                type="button"
                disabled={exportingDocx}
                onClick={() => void handleDownloadDocx()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 transition-colors"
              >
                {exportingDocx ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{exportingDocx ? 'Gerando DOCX...' : 'Baixar DOCX (.docx)'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Portal dedicado de impressão/PDF — visível apenas em @media print */}
      {typeof window !== 'undefined' &&
        createPortal(
          <div id="minutes-print-portal">
            <PrintableMinutesSheet payload={payload} />
          </div>,
          window.document.body
        )}
    </>
  );
}
