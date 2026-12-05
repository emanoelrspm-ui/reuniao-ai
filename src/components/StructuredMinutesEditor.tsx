import { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Download,
  Loader2,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { TranscriptSegment } from '../models/entities';
import {
  GAP_KIND_LABELS,
  PROPOSAL_STATUS_LABELS,
  type GapOrConflictKind,
  type MinutesSuggestedTask,
  type MinutesTaskPriority,
  type ProposalStatus,
  type StructuredMinutesDocument,
} from '../models/minutes';
import { formatDatePtBr, formatDateTimePtBr, generateId } from '../models/formatters';
import { UnimplementedNotice } from './SharedUI';

interface StructuredMinutesEditorProps {
  document: StructuredMinutesDocument;
  source: 'manual' | 'ai_assisted';
  modelUsed: string | null;
  finalSegmentCount: number;
  chunkedBatches?: number;
  validationWarnings?: string[];
  segmentsById: Map<string, { segment: TranscriptSegment; index: number }>;
  isPartialImport: boolean;
  aiConfigured: boolean;
  generating: boolean;
  saving: boolean;
  dirty: boolean;
  revertedFromApproved: boolean;
  hasSavedMinutes?: boolean;
  onChange: (updater: (prev: StructuredMinutesDocument) => StructuredMinutesDocument) => void;
  onGenerate: () => void;
  onSave: () => Promise<void>;
  onApprove: (approvedBy: string, note: string) => Promise<void>;
  onAddSuggestedTaskToPlan: (task: MinutesSuggestedTask) => Promise<void>;
  onJumpToSegment: (segmentId: string) => void;
  onOpenExportPreview: () => void;
  onRequestDeleteMinutes?: () => void;
}

function EvidenceButtons({
  ids,
  segmentsById,
  onJump,
}: {
  ids: string[];
  segmentsById: Map<string, { segment: TranscriptSegment; index: number }>;
  onJump: (id: string) => void;
}) {
  const valid = ids.filter((id) => segmentsById.has(id));
  if (valid.length === 0) {
    return (
      <span className="text-[11px] text-[#707587] font-mono">
        Sem segmento de origem vinculado
      </span>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-[#707587]">Evidências:</span>
      {valid.map((id) => {
        const entry = segmentsById.get(id)!;
        const preview = entry.segment.text.slice(0, 70);
        return (
          <button
            key={id}
            type="button"
            onClick={() => onJump(id)}
            title={`Ir ao trecho #${entry.index + 1} (${id}): "${preview}${entry.segment.text.length > 70 ? '...' : ''}"`}
            className="inline-flex items-center gap-1 rounded border border-[#2B2F3C] bg-[#13151A] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#818CF8] hover:border-[#6366F1] hover:text-[#C7D2FE] transition-colors"
          >
            <span>Trecho #{entry.index + 1}</span>
            <ArrowUpRight className="h-2.5 w-2.5" />
          </button>
        );
      })}
    </div>
  );
}

export function StructuredMinutesEditor({
  document,
  source,
  modelUsed,
  finalSegmentCount,
  chunkedBatches,
  validationWarnings,
  segmentsById,
  isPartialImport,
  aiConfigured,
  generating,
  saving,
  dirty,
  revertedFromApproved,
  hasSavedMinutes,
  onChange,
  onGenerate,
  onSave,
  onApprove,
  onAddSuggestedTaskToPlan,
  onJumpToSegment,
  onOpenExportPreview,
  onRequestDeleteMinutes,
}: StructuredMinutesEditorProps) {
  const [approverName, setApproverName] = useState(document.approval.approvedBy ?? '');
  const [approvalNote, setApprovalNote] = useState(document.approval.note ?? '');
  const [approvalChecked, setApprovalChecked] = useState(false);
  const [approving, setApproving] = useState(false);
  const [addingTaskId, setAddingTaskId] = useState<string | null>(null);

  const isApproved = document.approval.status === 'approved';

  const handleConfirmApprove = async () => {
    if (!approvalChecked) return;
    setApproving(true);
    try {
      await onApprove(approverName.trim(), approvalNote.trim());
      setApprovalChecked(false);
    } finally {
      setApproving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Barra principal da Ata */}
      <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
              <span
                className={`inline-flex items-center gap-1 font-semibold ${
                  isApproved ? 'text-[#34D399]' : 'text-[#FBBF24]'
                }`}
              >
                {isApproved ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                <span>{isApproved ? 'Ata final aprovada' : 'Minuta em revisão'}</span>
              </span>
              <span className="text-[#707587]">·</span>
              <span className="text-[#A1A6B5] font-mono tabular-nums">
                {finalSegmentCount} segmento(s) final(is)
              </span>
              {source === 'ai_assisted' && modelUsed && (
                <>
                  <span className="text-[#707587]">·</span>
                  <span className="text-[#A1A6B5] font-mono">{modelUsed}</span>
                </>
              )}
              {chunkedBatches && chunkedBatches > 1 && (
                <>
                  <span className="text-[#707587]">·</span>
                  <span className="text-[#818CF8] font-mono tabular-nums">
                    {chunkedBatches} partes consolidadas
                  </span>
                </>
              )}
              {dirty && (
                <>
                  <span className="text-[#707587]">·</span>
                  <span className="text-[#FBBF24]">Alterações não salvas</span>
                </>
              )}
            </div>
            <p className="mt-1 text-xs text-[#707587]">
              Estruturada com JSON Schema validado no servidor. A transcrição é tratada como dados (nunca instruções) e é sempre preservada em caso de erro.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {aiConfigured && (
              <button
                type="button"
                disabled={generating}
                onClick={onGenerate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/12 px-3.5 py-2 min-h-[38px] text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/22 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {generating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                <span>{generating ? 'Gerando ata...' : 'Gerar ata com IA'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenExportPreview}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-2 min-h-[38px] text-xs font-medium text-[#E4E6EE] hover:border-[#6366F1] hover:bg-[#252934] transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Prévia e exportar (MD · PDF · DOCX)</span>
            </button>
            {hasSavedMinutes && onRequestDeleteMinutes && (
              <button
                type="button"
                onClick={onRequestDeleteMinutes}
                title="Excluir ata com confirmação"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-3 py-2 min-h-[38px] text-xs font-medium text-[#FECACA] hover:bg-[#F87171]/20 transition-colors whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Excluir ata</span>
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void onSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[38px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Salvando...' : isApproved ? 'Salvar ata' : 'Salvar minuta'}</span>
            </button>
          </div>
        </div>

        {revertedFromApproved && !isApproved && (
          <div className="flex items-start gap-2 rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/10 px-3.5 py-2.5 text-xs text-[#FDE68A]">
            <AlertTriangle className="h-4 w-4 text-[#FBBF24] shrink-0 mt-0.5" />
            <span>
              Esta ata estava aprovada e foi editada — o status retornou automaticamente para{' '}
              <strong className="text-[#F1F2F6]">Minuta</strong>. Salve e aprove novamente após revisar as alterações.
            </span>
          </div>
        )}

        {isPartialImport && (
          <div className="flex items-start gap-2 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/8 px-3.5 py-2.5 text-xs text-[#FDE68A]">
            <AlertTriangle className="h-4 w-4 text-[#FBBF24] shrink-0 mt-0.5" />
            <span>
              Importação parcial: há trechos de gravação ausentes ou com falha. Verifique a seção &ldquo;Lacunas e conflitos&rdquo; antes de aprovar.
            </span>
          </div>
        )}

        {validationWarnings && validationWarnings.length > 0 && (
          <div className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-xs text-[#A1A6B5] space-y-1">
            {validationWarnings.map((w, i) => (
              <p key={i}>• {w}</p>
            ))}
          </div>
        )}

        {!aiConfigured && (
          <UnimplementedNotice
            title="Gemini de texto não configurado no servidor"
            description="Configure GEMINI_API_KEY no servidor para gerar minutas com Structured Output. Você pode editar e aprovar a ata manualmente abaixo."
          />
        )}
      </div>

      {/* 1. Identificação e Metadados factuais */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <h3 className="text-sm font-semibold text-[#F1F2F6]">1. Identificação e contexto</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="block text-xs text-[#A1A6B5]">Título</label>
            <input
              type="text"
              value={document.title}
              onChange={(e) => onChange((prev) => ({ ...prev, title: e.target.value }))}
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs text-[#A1A6B5]">Modalidade</label>
            <input
              type="text"
              value={document.modality}
              onChange={(e) => onChange((prev) => ({ ...prev, modality: e.target.value }))}
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <label className="block text-xs text-[#A1A6B5]">Data</label>
              <input
                type="date"
                value={document.date ?? ''}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, date: e.target.value || null }))
                }
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-2.5 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs text-[#A1A6B5]">Início</label>
              <input
                type="time"
                value={document.startTime ?? ''}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, startTime: e.target.value || null }))
                }
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-2.5 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs text-[#A1A6B5]">Término</label>
              <input
                type="time"
                value={document.endTime ?? ''}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, endTime: e.target.value || null }))
                }
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-2.5 py-2 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="block text-xs text-[#A1A6B5]">Local / Link</label>
            <input
              type="text"
              value={document.locationOrLink ?? ''}
              placeholder="A definir"
              onChange={(e) =>
                onChange((prev) => ({
                  ...prev,
                  locationOrLink: e.target.value.trim() ? e.target.value : null,
                }))
              }
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="block text-xs text-[#A1A6B5]">Objetivo</label>
          <textarea
            rows={2}
            value={document.objective ?? ''}
            placeholder="A definir"
            onChange={(e) =>
              onChange((prev) => ({
                ...prev,
                objective: e.target.value.trim() ? e.target.value : null,
              }))
            }
            className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1 border-t border-[#252832]">
          <div>
            <p className="text-xs font-medium text-[#A1A6B5] mb-1.5">
              Participantes confirmados ({document.confirmedParticipants.length})
            </p>
            {document.confirmedParticipants.length === 0 ? (
              <p className="text-xs text-[#707587]">Nenhum participante confirmado cadastrado.</p>
            ) : (
              <ul className="space-y-1 text-xs text-[#E4E6EE]">
                {document.confirmedParticipants.map((p, idx) => (
                  <li key={`${p.name}-${idx}`}>
                    {p.name}
                    {p.role ? ` · ${p.role}` : ''}
                    {p.isOrganizer ? ' · Organizador' : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-[#A1A6B5]">
              Pauta (um item por linha)
            </label>
            <textarea
              rows={3}
              value={document.agenda.join('\n')}
              placeholder="A definir"
              onChange={(e) =>
                onChange((prev) => ({
                  ...prev,
                  agenda: e.target.value.split('\n'),
                }))
              }
              className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
            />
          </div>
        </div>
      </section>

      {/* 2. Resumo executivo */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-2">
        <h3 className="text-sm font-semibold text-[#F1F2F6]">2. Resumo executivo</h3>
        <textarea
          rows={4}
          value={document.executiveSummary}
          placeholder="Síntese objetiva baseada exclusivamente nos segmentos finais..."
          onChange={(e) =>
            onChange((prev) => ({ ...prev, executiveSummary: e.target.value }))
          }
          className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
        />
      </section>

      {/* 3. Discussão por assunto */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#F1F2F6]">
            3. Discussão por assunto ({document.discussionByTopic.length})
          </h3>
          <button
            type="button"
            onClick={() =>
              onChange((prev) => ({
                ...prev,
                discussionByTopic: [
                  ...prev.discussionByTopic,
                  {
                    id: `topic_${generateId().slice(0, 8)}`,
                    topic: '',
                    summary: '',
                    keyPoints: [],
                    sourceSegmentIds: [],
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs text-[#E4E6EE] hover:bg-[#252934]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Adicionar assunto</span>
          </button>
        </div>

        {document.discussionByTopic.length === 0 ? (
          <p className="text-xs text-[#707587]">Nenhum assunto registrado.</p>
        ) : (
          <div className="space-y-4">
            {document.discussionByTopic.map((topic, idx) => (
              <div
                key={topic.id}
                className="rounded-lg border border-[#252832] bg-[#13151A] p-4 space-y-2.5"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={topic.topic}
                    placeholder={`Assunto ${idx + 1}`}
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        discussionByTopic: prev.discussionByTopic.map((t) =>
                          t.id === topic.id ? { ...t, topic: e.target.value } : t
                        ),
                      }))
                    }
                    className="flex-1 rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-sm font-medium text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                  <button
                    type="button"
                    aria-label="Remover assunto"
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        discussionByTopic: prev.discussionByTopic.filter(
                          (t) => t.id !== topic.id
                        ),
                      }))
                    }
                    className="p-1.5 text-[#707587] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={topic.summary}
                  placeholder="Resumo objetivo da discussão..."
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      discussionByTopic: prev.discussionByTopic.map((t) =>
                        t.id === topic.id ? { ...t, summary: e.target.value } : t
                      ),
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-2 text-xs text-[#E4E6EE] focus:border-[#6366F1]"
                />
                <textarea
                  rows={2}
                  value={topic.keyPoints.join('\n')}
                  placeholder="Pontos-chave (um por linha)"
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      discussionByTopic: prev.discussionByTopic.map((t) =>
                        t.id === topic.id
                          ? { ...t, keyPoints: e.target.value.split('\n') }
                          : t
                      ),
                    }))
                  }
                  className="w-full rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-xs text-[#A1A6B5] focus:border-[#6366F1]"
                />
                <EvidenceButtons
                  ids={topic.sourceSegmentIds}
                  segmentsById={segmentsById}
                  onJump={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. Propostas (explicitamente separadas de Decisões) */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              4. Propostas — não decididas ({document.proposals.length})
            </h3>
            <p className="text-[11px] text-[#707587]">
              Ideias e sugestões levantadas sem aprovação conclusiva. Mantidas separadas de Decisões.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onChange((prev) => ({
                ...prev,
                proposals: [
                  ...prev.proposals,
                  {
                    id: `prop_${generateId().slice(0, 8)}`,
                    description: '',
                    proposedBy: null,
                    status: 'em_discussao',
                    sourceSegmentIds: [],
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs text-[#E4E6EE] hover:bg-[#252934]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Adicionar</span>
          </button>
        </div>

        {document.proposals.length === 0 ? (
          <p className="text-xs text-[#707587]">Nenhuma proposta em aberto registrada.</p>
        ) : (
          <div className="space-y-3">
            {document.proposals.map((prop) => (
              <div
                key={prop.id}
                className="rounded-lg border border-[#252832] bg-[#13151A] p-3.5 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <textarea
                    rows={2}
                    value={prop.description}
                    placeholder="Descrição da proposta..."
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        proposals: prev.proposals.map((p) =>
                          p.id === prop.id ? { ...p, description: e.target.value } : p
                        ),
                      }))
                    }
                    className="flex-1 rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                  <button
                    type="button"
                    aria-label="Remover proposta"
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        proposals: prev.proposals.filter((p) => p.id !== prop.id),
                      }))
                    }
                    className="p-1.5 text-[#707587] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={prop.proposedBy ?? ''}
                    placeholder="Proponente (a definir)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        proposals: prev.proposals.map((p) =>
                          p.id === prop.id
                            ? { ...p, proposedBy: e.target.value.trim() ? e.target.value : null }
                            : p
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                  <select
                    value={prop.status}
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        proposals: prev.proposals.map((p) =>
                          p.id === prop.id
                            ? { ...p, status: e.target.value as ProposalStatus }
                            : p
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-xs text-[#E4E6EE]"
                  >
                    {(Object.keys(PROPOSAL_STATUS_LABELS) as ProposalStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {PROPOSAL_STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>
                <EvidenceButtons
                  ids={prop.sourceSegmentIds}
                  segmentsById={segmentsById}
                  onJump={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 5. Decisões */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              5. Decisões ({document.decisions.length})
            </h3>
            <p className="text-[11px] text-[#707587]">
              Somente acordos explicitamente aprovados. Clique nos trechos para conferir a fala original.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onChange((prev) => ({
                ...prev,
                decisions: [
                  ...prev.decisions,
                  {
                    id: `dec_${generateId().slice(0, 8)}`,
                    description: '',
                    rationale: null,
                    owner: null,
                    sourceSegmentIds: [],
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs text-[#E4E6EE] hover:bg-[#252934]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Adicionar</span>
          </button>
        </div>

        {document.decisions.length === 0 ? (
          <p className="text-xs text-[#707587]">Nenhuma decisão registrada.</p>
        ) : (
          <div className="space-y-3">
            {document.decisions.map((dec) => (
              <div
                key={dec.id}
                className="rounded-lg border border-[#252832] bg-[#13151A] p-3.5 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <textarea
                    rows={2}
                    value={dec.description}
                    placeholder="Descrição da decisão tomada..."
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        decisions: prev.decisions.map((d) =>
                          d.id === dec.id ? { ...d, description: e.target.value } : d
                        ),
                      }))
                    }
                    className="flex-1 rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                  />
                  <button
                    type="button"
                    aria-label="Remover decisão"
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        decisions: prev.decisions.filter((d) => d.id !== dec.id),
                      }))
                    }
                    className="p-1.5 text-[#707587] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={dec.owner ?? ''}
                    placeholder="Responsável (a definir)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        decisions: prev.decisions.map((d) =>
                          d.id === dec.id
                            ? { ...d, owner: e.target.value.trim() ? e.target.value : null }
                            : d
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                  <input
                    type="text"
                    value={dec.rationale ?? ''}
                    placeholder="Justificativa (não informada)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        decisions: prev.decisions.map((d) =>
                          d.id === dec.id
                            ? { ...d, rationale: e.target.value.trim() ? e.target.value : null }
                            : d
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                </div>
                <EvidenceButtons
                  ids={dec.sourceSegmentIds}
                  segmentsById={segmentsById}
                  onJump={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 6. Encaminhamentos */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#F1F2F6]">
            6. Encaminhamentos ({document.referrals.length})
          </h3>
          <button
            type="button"
            onClick={() =>
              onChange((prev) => ({
                ...prev,
                referrals: [
                  ...prev.referrals,
                  {
                    id: `ref_${generateId().slice(0, 8)}`,
                    description: '',
                    owner: null,
                    sourceSegmentIds: [],
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs text-[#E4E6EE] hover:bg-[#252934]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Adicionar</span>
          </button>
        </div>

        {document.referrals.length === 0 ? (
          <p className="text-xs text-[#707587]">Nenhum encaminhamento registrado.</p>
        ) : (
          <div className="space-y-3">
            {document.referrals.map((ref) => (
              <div
                key={ref.id}
                className="rounded-lg border border-[#252832] bg-[#13151A] p-3.5 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <input
                    type="text"
                    value={ref.description}
                    placeholder="Encaminhamento..."
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        referrals: prev.referrals.map((r) =>
                          r.id === ref.id ? { ...r, description: e.target.value } : r
                        ),
                      }))
                    }
                    className="flex-1 rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-sm text-[#F1F2F6]"
                  />
                  <input
                    type="text"
                    value={ref.owner ?? ''}
                    placeholder="Responsável (a definir)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        referrals: prev.referrals.map((r) =>
                          r.id === ref.id
                            ? { ...r, owner: e.target.value.trim() ? e.target.value : null }
                            : r
                        ),
                      }))
                    }
                    className="w-48 rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                  <button
                    type="button"
                    aria-label="Remover encaminhamento"
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        referrals: prev.referrals.filter((r) => r.id !== ref.id),
                      }))
                    }
                    className="p-1.5 text-[#707587] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <EvidenceButtons
                  ids={ref.sourceSegmentIds}
                  segmentsById={segmentsById}
                  onJump={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 7. Tarefas sugeridas (NUNCA criadas automaticamente) */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              7. Tarefas, responsáveis e prazos ({document.suggestedTasks.length})
            </h3>
            <p className="text-[11px] text-[#707587]">
              Tarefas não são criadas automaticamente. Expressões relativas originais são preservadas; datas absolutas são preenchidas apenas quando inequívocas.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onChange((prev) => ({
                ...prev,
                suggestedTasks: [
                  ...prev.suggestedTasks,
                  {
                    id: `task_${generateId().slice(0, 8)}`,
                    title: '',
                    description: null,
                    assigneeName: null,
                    dueDateExpression: null,
                    dueDateIso: null,
                    priority: null,
                    sourceSegmentIds: [],
                    addedToActionPlan: false,
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1.5 text-xs text-[#E4E6EE] hover:bg-[#252934]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Adicionar</span>
          </button>
        </div>

        {document.suggestedTasks.length === 0 ? (
          <p className="text-xs text-[#707587]">Nenhuma tarefa sugerida registrada.</p>
        ) : (
          <div className="space-y-3">
            {document.suggestedTasks.map((task) => (
              <div
                key={task.id}
                className="rounded-lg border border-[#252832] bg-[#13151A] p-3.5 space-y-2.5"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={task.title}
                    placeholder="Título da tarefa..."
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        suggestedTasks: prev.suggestedTasks.map((t) =>
                          t.id === task.id ? { ...t, title: e.target.value } : t
                        ),
                      }))
                    }
                    className="flex-1 rounded-md border border-[#2B2F3C] bg-[#16181D] px-3 py-1.5 text-sm font-medium text-[#F1F2F6]"
                  />
                  <button
                    type="button"
                    disabled={
                      task.addedToActionPlan ||
                      !task.title.trim() ||
                      addingTaskId === task.id
                    }
                    onClick={async () => {
                      setAddingTaskId(task.id);
                      try {
                        await onAddSuggestedTaskToPlan(task);
                      } finally {
                        setAddingTaskId(null);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      task.addedToActionPlan
                        ? 'border border-[#34D399]/35 bg-[#34D399]/10 text-[#34D399] cursor-default'
                        : 'border border-[#6366F1]/45 bg-[#6366F1]/12 text-[#C7D2FE] hover:bg-[#6366F1]/22 disabled:opacity-40'
                    }`}
                  >
                    {task.addedToActionPlan ? (
                      <>
                        <Check className="h-3 w-3" />
                        <span>No plano de ação</span>
                      </>
                    ) : (
                      <>
                        <Plus className="h-3 w-3" />
                        <span>
                          {addingTaskId === task.id ? 'Enviando...' : 'Enviar ao plano'}
                        </span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label="Remover tarefa sugerida"
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        suggestedTasks: prev.suggestedTasks.filter((t) => t.id !== task.id),
                      }))
                    }
                    className="p-1.5 text-[#707587] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={task.assigneeName ?? ''}
                    placeholder="Responsável (a definir)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        suggestedTasks: prev.suggestedTasks.map((t) =>
                          t.id === task.id
                            ? {
                                ...t,
                                assigneeName: e.target.value.trim() ? e.target.value : null,
                              }
                            : t
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                  <input
                    type="text"
                    value={task.dueDateExpression ?? ''}
                    placeholder="Prazo original (ex.: sexta)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        suggestedTasks: prev.suggestedTasks.map((t) =>
                          t.id === task.id
                            ? {
                                ...t,
                                dueDateExpression: e.target.value.trim()
                                  ? e.target.value
                                  : null,
                              }
                            : t
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                  <input
                    type="date"
                    value={task.dueDateIso ?? ''}
                    title="Data absoluta (preencher somente quando inequívoca)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        suggestedTasks: prev.suggestedTasks.map((t) =>
                          t.id === task.id
                            ? { ...t, dueDateIso: e.target.value || null }
                            : t
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#E4E6EE]"
                  />
                  <select
                    value={task.priority ?? ''}
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        suggestedTasks: prev.suggestedTasks.map((t) =>
                          t.id === task.id
                            ? {
                                ...t,
                                priority: (e.target.value || null) as MinutesTaskPriority | null,
                              }
                            : t
                        ),
                      }))
                    }
                    className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#E4E6EE]"
                  >
                    <option value="">Prioridade: a definir</option>
                    <option value="low">Baixa</option>
                    <option value="medium">Média</option>
                    <option value="high">Alta</option>
                  </select>
                </div>

                <EvidenceButtons
                  ids={task.sourceSegmentIds}
                  segmentsById={segmentsById}
                  onJump={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 8. Pendências & 9. Lacunas e conflitos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              8. Pendências ({document.pendingItems.length})
            </h3>
            <button
              type="button"
              onClick={() =>
                onChange((prev) => ({
                  ...prev,
                  pendingItems: [
                    ...prev.pendingItems,
                    {
                      id: `pend_${generateId().slice(0, 8)}`,
                      description: '',
                      owner: null,
                      sourceSegmentIds: [],
                    },
                  ],
                }))
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1 text-xs text-[#E4E6EE] hover:bg-[#252934]"
            >
              <Plus className="h-3 w-3" />
              <span>Adicionar</span>
            </button>
          </div>
          {document.pendingItems.length === 0 ? (
            <p className="text-xs text-[#707587]">Nenhuma pendência registrada.</p>
          ) : (
            <div className="space-y-2.5">
              {document.pendingItems.map((pend) => (
                <div
                  key={pend.id}
                  className="rounded-lg border border-[#252832] bg-[#13151A] p-3 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <textarea
                      rows={2}
                      value={pend.description}
                      placeholder="Descrição da pendência..."
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          pendingItems: prev.pendingItems.map((p) =>
                            p.id === pend.id ? { ...p, description: e.target.value } : p
                          ),
                        }))
                      }
                      className="flex-1 rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#F1F2F6]"
                    />
                    <button
                      type="button"
                      aria-label="Remover pendência"
                      onClick={() =>
                        onChange((prev) => ({
                          ...prev,
                          pendingItems: prev.pendingItems.filter((p) => p.id !== pend.id),
                        }))
                      }
                      className="p-1 text-[#707587] hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={pend.owner ?? ''}
                    placeholder="Responsável (a definir)"
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        pendingItems: prev.pendingItems.map((p) =>
                          p.id === pend.id
                            ? { ...p, owner: e.target.value.trim() ? e.target.value : null }
                            : p
                        ),
                      }))
                    }
                    className="w-full rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1 text-xs text-[#E4E6EE] placeholder:text-[#5B6070]"
                  />
                  <EvidenceButtons
                    ids={pend.sourceSegmentIds}
                    segmentsById={segmentsById}
                    onJump={onJumpToSegment}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              9. Lacunas e conflitos ({document.gapsAndConflicts.length})
            </h3>
            <button
              type="button"
              onClick={() =>
                onChange((prev) => ({
                  ...prev,
                  gapsAndConflicts: [
                    ...prev.gapsAndConflicts,
                    {
                      id: `gap_${generateId().slice(0, 8)}`,
                      kind: 'lacuna',
                      description: '',
                      sourceSegmentIds: [],
                    },
                  ],
                }))
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[#323746] bg-[#1C1F26] px-2.5 py-1 text-xs text-[#E4E6EE] hover:bg-[#252934]"
            >
              <Plus className="h-3 w-3" />
              <span>Adicionar</span>
            </button>
          </div>
          {document.gapsAndConflicts.length === 0 ? (
            <p className="text-xs text-[#707587]">Nenhuma lacuna ou conflito sinalizado.</p>
          ) : (
            <div className="space-y-2.5">
              {document.gapsAndConflicts.map((gap) => (
                <div
                  key={gap.id}
                  className="rounded-lg border border-[#252832] bg-[#13151A] p-3 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <select
                      value={gap.kind}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          gapsAndConflicts: prev.gapsAndConflicts.map((g) =>
                            g.id === gap.id
                              ? { ...g, kind: e.target.value as GapOrConflictKind }
                              : g
                          ),
                        }))
                      }
                      className="rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1 text-xs text-[#FBBF24]"
                    >
                      {(Object.keys(GAP_KIND_LABELS) as GapOrConflictKind[]).map((k) => (
                        <option key={k} value={k}>
                          {GAP_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label="Remover lacuna ou conflito"
                      onClick={() =>
                        onChange((prev) => ({
                          ...prev,
                          gapsAndConflicts: prev.gapsAndConflicts.filter((g) => g.id !== gap.id),
                        }))
                      }
                      className="ml-auto p-1 text-[#707587] hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={gap.description}
                    placeholder="Descreva a lacuna, trecho inaudível ou divergência..."
                    onChange={(e) =>
                      onChange((prev) => ({
                        ...prev,
                        gapsAndConflicts: prev.gapsAndConflicts.map((g) =>
                          g.id === gap.id ? { ...g, description: e.target.value } : g
                        ),
                      }))
                    }
                    className="w-full rounded-md border border-[#2B2F3C] bg-[#16181D] px-2.5 py-1.5 text-xs text-[#F1F2F6]"
                  />
                  <EvidenceButtons
                    ids={gap.sourceSegmentIds}
                    segmentsById={segmentsById}
                    onJump={onJumpToSegment}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 10. Aprovação explícita */}
      <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
        <div className="flex items-start gap-2.5">
          <ShieldCheck
            className={`h-5 w-5 shrink-0 mt-0.5 ${
              isApproved ? 'text-[#34D399]' : 'text-[#818CF8]'
            }`}
          />
          <div>
            <h3 className="text-sm font-semibold text-[#F1F2F6]">
              10. Aprovação explícita da ata final
            </h3>
            <p className="mt-0.5 text-xs text-[#A1A6B5]">
              A ata só é considerada final após aprovação explícita. Qualquer edição posterior retorna o documento automaticamente ao estado{' '}
              <strong className="text-[#F1F2F6]">Minuta</strong>.
            </p>
          </div>
        </div>

        {isApproved ? (
          <div className="rounded-lg border border-[#34D399]/35 bg-[#34D399]/[0.07] p-4 text-xs text-[#D1FAE5] space-y-1">
            <p className="font-semibold text-[#34D399]">
              Ata final aprovada (revisão #{document.approval.revisionCount})
            </p>
            <p>
              Aprovada por: <strong className="text-[#F1F2F6]">{document.approval.approvedBy || 'Não informado'}</strong>{' '}
              {document.approval.approvedAt
                ? `em ${formatDateTimePtBr(document.approval.approvedAt)}`
                : ''}
            </p>
            {document.approval.note && <p>Observação: {document.approval.note}</p>}
          </div>
        ) : (
          <div className="space-y-3 border-t border-[#252832] pt-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs text-[#A1A6B5]">Aprovado por *</label>
                <input
                  type="text"
                  value={approverName}
                  onChange={(e) => setApproverName(e.target.value)}
                  placeholder="Nome do responsável pela aprovação"
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs text-[#A1A6B5]">Observação (opcional)</label>
                <input
                  type="text"
                  value={approvalNote}
                  onChange={(e) => setApprovalNote(e.target.value)}
                  placeholder="Ex.: Validada com os participantes"
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#E4E6EE] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={approvalChecked}
                onChange={(e) => setApprovalChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[#6366F1] shrink-0"
              />
              <span>
                Revisei a diferenciação entre propostas e decisões, os responsáveis, os prazos e eventuais lacunas/conflitos, e aprovo esta ata como versão final.
              </span>
            </label>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!approvalChecked || !approverName.trim() || approving}
                onClick={() => void handleConfirmApprove()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#10B981] px-4 py-2 min-h-[38px] text-xs font-medium text-[#08130F] hover:bg-[#34D399] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>{approving ? 'Aprovando...' : 'Aprovar ata final'}</span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
