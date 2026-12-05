import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Filter,
  Loader2,
  MessageSquare,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AssistantCitation,
  ExecutedToolTrace,
  PendingCalendarProposal,
  PendingTaskProposal,
  RetrievalMetadataDTO,
  RetrievalMode,
} from '../models/assistant';
import type {
  AppDatabaseSnapshot,
  MeetingModality,
  RuntimeCapabilities,
} from '../models/entities';
import { formatDatePtBr, formatDateTimePtBr, generateId } from '../models/formatters';
import { sendAssistantToolRequest } from '../services/apiClient';
import {
  filterMeetingsByScope,
  retrieveRelevantMeetingChunks,
} from '../services/meetingRetrieval';
import { buildAuthorizedAssistantScope } from '../services/repositories';
import { AssistantProposalsPanel } from './AssistantProposalsPanel';
import { ErrorBanner, UnimplementedNotice } from './SharedUI';

type ProposalOutcome = 'pending' | 'approved' | 'duplicate' | 'rejected';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  model?: string;
  toolTraces?: ExecutedToolTrace[];
  citations?: AssistantCitation[];
  retrievalMeta?: RetrievalMetadataDTO;
  taskProposals?: PendingTaskProposal[];
  eventProposals?: PendingCalendarProposal[];
}

interface AiChatViewProps {
  snapshot: AppDatabaseSnapshot;
  capabilities: RuntimeCapabilities | null;
  initialMeetingId: string | null;
  onCreateMeeting: () => void;
  onOpenMeetingSegment: (meetingId: string, segmentId?: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

const REF_TOKEN_REGEX = /\[\[ref:([^|\]]+)\|([^\]]+)\]\]/g;

export function AiChatView({
  snapshot,
  capabilities,
  initialMeetingId,
  onCreateMeeting,
  onOpenMeetingSegment,
  onRefresh,
  onNotify,
}: AiChatViewProps) {
  const [selectedScope, setSelectedScope] = useState<string>(initialMeetingId ?? 'all');
  const [modalityFilter, setModalityFilter] = useState<MeetingModality | 'all'>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [personFilter, setPersonFilter] = useState('');
  const [onlyWithMinutes, setOnlyWithMinutes] = useState(false);
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>('lexical');
  const [showFilters, setShowFilters] = useState(false);
  const [expandedContextMsgIds, setExpandedContextMsgIds] = useState<Record<string, boolean>>({});

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [proposalOutcomes, setProposalOutcomes] = useState<Record<string, ProposalOutcome>>({});
  const [input, setInput] = useState('');
  const [sendingPhase, setSendingPhase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [scopeDeletedNotice, setScopeDeletedNotice] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const sending = sendingPhase !== null;
  const aiReady = Boolean(capabilities?.aiConfigured);
  const embeddingsAvailable = Boolean(capabilities?.features?.vectorEmbeddings);

  // Respeita exclusão: se a reunião selecionada no escopo for removida, volta para "Todas"
  useEffect(() => {
    if (selectedScope !== 'all' && !snapshot.meetings.some((m) => m.id === selectedScope)) {
      setSelectedScope('all');
      setScopeDeletedNotice(
        'A reunião selecionada foi excluída e removida do escopo autorizado do chat.'
      );
    }
  }, [selectedScope, snapshot.meetings]);

  const liveMeetingIds = useMemo(
    () => new Set(snapshot.meetings.map((m) => m.id)),
    [snapshot.meetings]
  );
  const liveSegmentIds = useMemo(
    () => new Set(snapshot.transcriptSegments.map((s) => s.id)),
    [snapshot.transcriptSegments]
  );

  const scopedMeetings = useMemo(
    () =>
      filterMeetingsByScope(snapshot, {
        meetingId: selectedScope === 'all' ? null : selectedScope,
        modality: modalityFilter,
        fromDate: fromDate || null,
        toDate: toDate || null,
        participantOrSpeaker: personFilter || null,
        onlyWithMinutes,
      }),
    [snapshot, selectedScope, modalityFilter, fromDate, toDate, personFilter, onlyWithMinutes]
  );

  const activeFilterCount =
    (modalityFilter !== 'all' ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0) +
    (personFilter.trim() ? 1 : 0) +
    (onlyWithMinutes ? 1 : 0);

  const activeScopeLabel = useMemo(() => {
    if (selectedScope === 'all') {
      return `${scopedMeetings.length} de ${snapshot.meetings.length} reunião(ões)`;
    }
    const found = snapshot.meetings.find((m) => m.id === selectedScope);
    return found ? found.title : `${scopedMeetings.length} reunião(ões)`;
  }, [selectedScope, scopedMeetings.length, snapshot.meetings]);

  const suggestedQuestions = useMemo(() => {
    if (snapshot.meetings.length === 0) return [];
    const targetMeeting =
      selectedScope !== 'all'
        ? snapshot.meetings.find((m) => m.id === selectedScope) ?? scopedMeetings[0]
        : scopedMeetings[0];
    const hasMinutes = snapshot.meetingMinutes.some((m) =>
      targetMeeting ? m.meetingId === targetMeeting.id : true
    );

    const list: string[] = [];
    if (targetMeeting && selectedScope !== 'all') {
      list.push(
        hasMinutes
          ? `Quais foram as decisões e propostas registradas na ata de "${targetMeeting.title}"?`
          : `Quais assuntos foram mais discutidos em "${targetMeeting.title}"? Cite os trechos.`
      );
      list.push(`Há alguma pendência ou lacuna mencionada em "${targetMeeting.title}"?`);
    } else {
      list.push('Liste minhas reuniões recentes e informe quais já possuem ata aprovada.');
      if (targetMeeting && hasMinutes) {
        list.push(`Consulte a ata de "${targetMeeting.title}" e resuma as decisões com referências.`);
      } else if (targetMeeting) {
        list.push(`O que foi discutido em "${targetMeeting.title}"? Cite os segmentos.`);
      }
    }
    list.push('Liste tarefas pendentes ou atrasadas e verifique se há compromissos próximos na agenda.');
    list.push('Proponha uma tarefa de acompanhamento com base nos trechos sem inventar responsável.');
    return list.slice(0, 4);
  }, [snapshot.meetings, snapshot.meetingMinutes, selectedScope, scopedMeetings]);

  const executePrompt = async (promptText: string, appendUserMessage = true) => {
    const trimmed = promptText.trim();
    if (!trimmed || sending || !aiReady) return;

    setError(null);
    setLastFailedPrompt(null);
    setScopeDeletedNotice(null);

    const historyPayload = messages.map((m) => ({ role: m.role, content: m.content }));
    if (appendUserMessage) {
      const userMsg: ChatMessage = {
        id: generateId(),
        role: 'user',
        content: trimmed,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMsg]);
      setInput('');
    }

    try {
      const effectiveRequestedMode: RetrievalMode =
        retrievalMode === 'hybrid' && embeddingsAvailable ? 'hybrid' : 'lexical';

      setSendingPhase(
        effectiveRequestedMode === 'hybrid'
          ? 'Recuperando trechos relevantes e calculando embeddings...'
          : 'Recuperando trechos relevantes por palavras-chave (RAG lexical)...'
      );

      const retrieval = await retrieveRelevantMeetingChunks({
        query: trimmed,
        snapshot,
        filters: {
          meetingId: selectedScope === 'all' ? null : selectedScope,
          modality: modalityFilter,
          fromDate: fromDate || null,
          toDate: toDate || null,
          participantOrSpeaker: personFilter || null,
          onlyWithMinutes,
        },
        mode: effectiveRequestedMode,
        maxChunks: 14,
        maxTotalChars: 9500,
      });

      if (retrieval.meta.fallbackReason) {
        onNotify(
          `Busca vetorial indisponível (${retrieval.meta.fallbackReason}). Continuando com busca lexical.`,
          'info'
        );
      }

      setSendingPhase('Consultando Gemini e ferramentas autorizadas no servidor...');

      const authorizedScope = buildAuthorizedAssistantScope(
        snapshot,
        selectedScope === 'all' ? null : selectedScope,
        {
          allowedMeetingIds: retrieval.scopedMeetings.map((m) => m.id),
          retrievedChunks: retrieval.chunks,
          retrievalMeta: retrieval.meta,
        }
      );

      const response = await sendAssistantToolRequest({
        message: trimmed,
        history: historyPayload,
        model: snapshot.providerSettings.textModel,
        authorizedScope,
      });

      const assistantMsg: ChatMessage = {
        id: generateId(),
        role: 'assistant',
        content: response.reply,
        timestamp: response.generatedAt,
        model: response.model,
        toolTraces: response.toolTraces,
        citations: response.citations ?? [],
        retrievalMeta: retrieval.meta,
        taskProposals: response.proposals.tasks,
        eventProposals: response.proposals.events,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      window.setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    } catch (err) {
      setLastFailedPrompt(trimmed);
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao obter resposta do assistente no servidor.'
      );
    } finally {
      setSendingPhase(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await executePrompt(input, true);
  };

  const handleCitationClick = (meetingId: string, segmentId: string) => {
    if (!liveMeetingIds.has(meetingId)) {
      onNotify('Esta reunião foi excluída e não está mais disponível.', 'info');
      return;
    }
    if (!liveSegmentIds.has(segmentId)) {
      onNotify('O segmento citado foi removido; abrindo a reunião.', 'info');
      onOpenMeetingSegment(meetingId);
      return;
    }
    onOpenMeetingSegment(meetingId, segmentId);
  };

  /**
   * Renderiza a resposta do assistente substituindo tokens validados [[ref:meetingId|segmentId]]
   * por botões clicáveis seguros (React nodes, sem innerHTML).
   */
  const renderAssistantContent = (msg: ChatMessage): ReactNode => {
    const citations = msg.citations ?? [];
    const byKey = new Map(citations.map((c) => [`${c.meetingId}|${c.segmentId}`, c]));
    const parts: ReactNode[] = [];
    let lastIndex = 0;
    const text = msg.content;
    REF_TOKEN_REGEX.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = REF_TOKEN_REGEX.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(text.slice(lastIndex, match.index));
      }
      const mId = match[1].trim();
      const sId = match[2].trim();
      const cit = byKey.get(`${mId}|${sId}`);
      const stillExists = liveMeetingIds.has(mId) && liveSegmentIds.has(sId);

      if (cit) {
        parts.push(
          <button
            key={`${mId}-${sId}-${match.index}`}
            type="button"
            onClick={() => handleCitationClick(mId, sId)}
            title={
              stillExists
                ? `Abrir "${cit.meetingTitle}" no segmento #${cit.segmentNumber}`
                : 'Registro excluído do histórico local'
            }
            className={`mx-0.5 inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-mono align-baseline transition-colors ${
              stillExists
                ? 'border-[#3E435A] bg-[#1C1F2B] text-[#A5B4FC] hover:border-[#6366F1] hover:text-white'
                : 'border-[#2B2F3C] bg-[#181A20] text-[#707587] line-through cursor-not-allowed'
            }`}
          >
            <span className="font-sans max-w-[160px] truncate">{cit.meetingTitle}</span>
            <span>· #{cit.segmentNumber}</span>
            {stillExists && <ArrowUpRight className="h-3 w-3 shrink-0" />}
          </button>
        );
      }
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      parts.push(text.slice(lastIndex));
    }
    return parts.length > 0 ? parts : text;
  };

  return (
    <div className="flex flex-col h-[calc(100vh-8rem)] max-w-5xl space-y-3.5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
            Chat com IA
          </h1>
          <p className="mt-1 text-sm text-[#A1A6B5]">
            Pergunte sobre reuniões anteriores com recuperação de trechos relevantes (RAG), citações clicáveis e ferramentas de ata, tarefas e agenda.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedScope}
            onChange={(e) => {
              setSelectedScope(e.target.value);
              setScopeDeletedNotice(null);
            }}
            aria-label="Selecionar reunião de escopo"
            className="rounded-lg border border-[#2B2F3C] bg-[#16181D] px-3 py-2 text-xs text-[#F1F2F6] focus:border-[#6366F1] max-w-[240px]"
          >
            <option value="all">Todas as reuniões ({snapshot.meetings.length})</option>
            {snapshot.meetings.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
              showFilters || activeFilterCount > 0 || retrievalMode === 'hybrid'
                ? 'border-[#6366F1] bg-[#1C1F2A] text-[#C7D2FE]'
                : 'border-[#2B2F3C] bg-[#16181D] text-[#A1A6B5] hover:text-[#F1F2F6]'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>
              RAG e filtros
              {activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </span>
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setProposalOutcomes({});
                setError(null);
                setLastFailedPrompt(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#16181D] px-2.5 py-2 text-xs font-medium text-[#A1A6B5] hover:text-[#F1F2F6] transition-colors whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Limpar</span>
            </button>
          )}
        </div>
      </div>

      {showFilters && (
        <div className="shrink-0 rounded-xl border border-[#252832] bg-[#16181D] p-3.5 space-y-3 text-xs">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[#A1A6B5]">
              <span>Modo de recuperação (RAG)</span>
              <select
                value={retrievalMode}
                onChange={(e) => setRetrievalMode(e.target.value as RetrievalMode)}
                className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="lexical">Lexical (BM25 — palavras-chave)</option>
                <option value="hybrid" disabled={!embeddingsAvailable}>
                  {embeddingsAvailable
                    ? `Híbrida (Lexical + ${capabilities?.embeddingModel ?? 'gemini-embedding-2'})`
                    : 'Híbrida (embeddings indisponíveis no servidor)'}
                </option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[#A1A6B5]">
              <span>Modalidade</span>
              <select
                value={modalityFilter}
                onChange={(e) => setModalityFilter(e.target.value as MeetingModality | 'all')}
                className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              >
                <option value="all">Todas</option>
                <option value="in_person">Presencial</option>
                <option value="online">Online</option>
                <option value="recording_import">Importação de gravação</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[#A1A6B5]">
              <span>De</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[#A1A6B5]">
              <span>Até</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] focus:border-[#6366F1]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[#A1A6B5] min-w-[160px] flex-1">
              <span>Participante ou falante</span>
              <input
                type="text"
                value={personFilter}
                onChange={(e) => setPersonFilter(e.target.value)}
                placeholder="Ex.: Ana, Falante 1..."
                className="rounded-lg border border-[#2B2F3C] bg-[#101114] px-2.5 py-1.5 text-xs text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#252832]">
            <label className="inline-flex items-center gap-2 text-[#E4E6EE] cursor-pointer">
              <input
                type="checkbox"
                checked={onlyWithMinutes}
                onChange={(e) => setOnlyWithMinutes(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[#323746] bg-[#101114] accent-[#6366F1]"
              />
              <span>Restringir a reuniões com ata</span>
            </label>

            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setModalityFilter('all');
                  setFromDate('');
                  setToDate('');
                  setPersonFilter('');
                  setOnlyWithMinutes(false);
                }}
                className="text-xs text-[#818CF8] hover:text-[#A5B4FC]"
              >
                Limpar filtros de escopo
              </button>
            )}
          </div>
        </div>
      )}

      {!aiReady && capabilities !== null && (
        <div className="shrink-0">
          <UnimplementedNotice
            title="Provedor de IA não configurado no ambiente do servidor"
            description="Nenhuma resposta é simulada no navegador. Quando o runtime do servidor possuir a credencial configurada via variáveis de ambiente, o chat será habilitado automaticamente."
          />
        </div>
      )}

      {scopeDeletedNotice && (
        <div className="shrink-0 flex items-center justify-between gap-2 rounded-lg border border-[#3B3322] bg-[#1E1A12] px-3.5 py-2 text-xs text-[#FBBF24]">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {scopeDeletedNotice}
          </span>
          <button
            type="button"
            onClick={() => setScopeDeletedNotice(null)}
            className="underline text-[#FDE68A]"
          >
            Ok
          </button>
        </div>
      )}

      {error && (
        <div className="shrink-0">
          <ErrorBanner
            message={error}
            onDismiss={() => setError(null)}
            onRetry={
              lastFailedPrompt
                ? () => void executePrompt(lastFailedPrompt, false)
                : undefined
            }
          />
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-[#252832] bg-[#16181D] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252832] px-4 py-2.5 text-xs text-[#707587] shrink-0">
          <span className="truncate">
            Escopo: <span className="text-[#E4E6EE]">{activeScopeLabel}</span> · RAG{' '}
            {retrievalMode === 'hybrid' && embeddingsAvailable ? 'híbrido' : 'lexical'} · 6 ferramentas
          </span>
          <span className="font-mono whitespace-nowrap shrink-0">
            {snapshot.providerSettings.textModel}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center py-6">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg bg-[#1C1F26] text-[#818CF8]">
                <MessageSquare className="h-5 w-5" />
              </div>
              <h2 className="text-base font-semibold text-[#F1F2F6]">
                {snapshot.meetings.length === 0
                  ? 'Sem registros de reuniões no momento'
                  : 'Faça perguntas sobre suas reuniões anteriores'}
              </h2>
              <p className="mt-1.5 max-w-lg text-sm text-[#A1A6B5] leading-relaxed">
                {snapshot.meetings.length === 0
                  ? 'Cadastre ou importe ao menos uma reunião para pesquisar falas, atas, tarefas e compromissos com referências clicáveis.'
                  : 'Apenas os trechos relevantes ao assunto são enviados ao Gemini (nunca o histórico inteiro). Se algo não existir nos registros, o assistente informará explicitamente.'}
              </p>

              {snapshot.meetings.length === 0 ? (
                <button
                  type="button"
                  onClick={onCreateMeeting}
                  className="mt-4 rounded-lg bg-[#6366F1] px-4 py-2 text-sm font-medium text-white hover:bg-[#5255E5] transition-colors"
                >
                  Cadastrar reunião
                </button>
              ) : (
                <div className="mt-5 w-full max-w-2xl grid grid-cols-1 sm:grid-cols-2 gap-2 text-left">
                  {suggestedQuestions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={!aiReady || sending}
                      onClick={() => void executePrompt(q, true)}
                      className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-xs text-[#E4E6EE] hover:border-[#6366F1] hover:bg-[#191C24] disabled:opacity-40 transition-colors flex items-start gap-2"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[#818CF8] shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{q}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            messages.map((msg) => {
              const hasProposals =
                (msg.taskProposals?.length ?? 0) > 0 ||
                (msg.eventProposals?.length ?? 0) > 0;
              const inlineCitations = (msg.citations ?? []).filter((c) => c.citedInline);
              const retrievedOnlyCitations = (msg.citations ?? []).filter((c) => !c.citedInline);
              const showExtraContext = Boolean(expandedContextMsgIds[msg.id]);

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col space-y-2 ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[92%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                      msg.role === 'user'
                        ? 'bg-[#6366F1] text-white'
                        : 'border border-[#2B2F3C] bg-[#13151A] text-[#E4E6EE]'
                    }`}
                  >
                    {msg.role === 'assistant' &&
                      (msg.retrievalMeta || (msg.toolTraces && msg.toolTraces.length > 0)) && (
                        <div className="mb-2.5 border-b border-[#252832] pb-2 space-y-1 text-[11px] text-[#A1A6B5]">
                          {msg.retrievalMeta && (
                            <p className="inline-flex items-center gap-1.5 text-[#8E93A6]">
                              <Search className="h-3 w-3 text-[#818CF8] shrink-0" />
                              <span>
                                RAG {msg.retrievalMeta.mode === 'hybrid' ? 'híbrido' : 'lexical'}:{' '}
                                {msg.retrievalMeta.selectedChunkCount} de{' '}
                                {msg.retrievalMeta.totalCandidatesScanned} trecho(s) pertinente(s) enviado(s)
                                {msg.retrievalMeta.totalMeetingsInScope > 0
                                  ? ` (${msg.retrievalMeta.totalMeetingsInScope} reunião(ões) no escopo)`
                                  : ''}
                              </span>
                            </p>
                          )}
                          {msg.toolTraces?.map((tr, idx) => (
                            <p key={`${tr.name}-${idx}`} className="font-mono text-[#818CF8]">
                              {tr.name} ({tr.mode === 'read' ? 'leitura' : 'proposta'}):{' '}
                              <span className="font-sans text-[#A1A6B5]">{tr.summary}</span>
                            </p>
                          ))}
                        </div>
                      )}

                    {msg.role === 'assistant' ? renderAssistantContent(msg) : msg.content}

                    {msg.role === 'assistant' &&
                      (inlineCitations.length > 0 || retrievedOnlyCitations.length > 0) && (
                        <div className="mt-3 border-t border-[#252832] pt-2.5 space-y-2">
                          {inlineCitations.length > 0 && (
                            <div className="space-y-1.5">
                              <p className="text-[11px] font-medium text-[#A1A6B5]">
                                Referências citadas ({inlineCitations.length})
                              </p>
                              <div className="grid grid-cols-1 gap-1.5">
                                {inlineCitations.map((cit) => {
                                  const exists =
                                    liveMeetingIds.has(cit.meetingId) &&
                                    liveSegmentIds.has(cit.segmentId);
                                  return (
                                    <button
                                      key={`${cit.meetingId}-${cit.segmentId}`}
                                      type="button"
                                      onClick={() =>
                                        handleCitationClick(cit.meetingId, cit.segmentId)
                                      }
                                      className={`w-full text-left rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                                        exists
                                          ? 'border-[#2B2F3C] bg-[#16181D] hover:border-[#6366F1]'
                                          : 'border-[#252832] bg-[#121318] opacity-60 cursor-not-allowed'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-medium text-[#C7D2FE] truncate">
                                          {cit.meetingTitle}
                                        </span>
                                        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#818CF8] shrink-0">
                                          #{cit.segmentNumber}
                                          {cit.timeLabel ? ` · ${cit.timeLabel}` : ''}
                                          {exists ? (
                                            <ArrowUpRight className="h-3 w-3" />
                                          ) : (
                                            <span className="text-[#707587] font-sans">
                                              (excluído)
                                            </span>
                                          )}
                                        </span>
                                      </div>
                                      <p className="mt-0.5 text-[11px] text-[#A1A6B5] line-clamp-2">
                                        <span className="text-[#E4E6EE]">{cit.speakerLabel}:</span>{' '}
                                        {cit.excerpt}
                                      </p>
                                      <p className="mt-0.5 text-[10px] font-mono text-[#707587]">
                                        {formatDatePtBr(cit.meetingDate.slice(0, 10))}
                                      </p>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {retrievedOnlyCitations.length > 0 && (
                            <div>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedContextMsgIds((prev) => ({
                                    ...prev,
                                    [msg.id]: !prev[msg.id],
                                  }))
                                }
                                className="inline-flex items-center gap-1 text-[11px] text-[#8E93A6] hover:text-[#F1F2F6]"
                              >
                                {showExtraContext ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {inlineCitations.length > 0
                                    ? `Outros trechos recuperados no contexto (${retrievedOnlyCitations.length})`
                                    : `Ver trechos recuperados no contexto (${retrievedOnlyCitations.length})`}
                                </span>
                              </button>

                              {showExtraContext && (
                                <div className="mt-1.5 grid grid-cols-1 gap-1.5">
                                  {retrievedOnlyCitations.map((cit) => {
                                    const exists =
                                      liveMeetingIds.has(cit.meetingId) &&
                                      liveSegmentIds.has(cit.segmentId);
                                    return (
                                      <button
                                        key={`${cit.meetingId}-${cit.segmentId}`}
                                        type="button"
                                        onClick={() =>
                                          handleCitationClick(cit.meetingId, cit.segmentId)
                                        }
                                        className={`w-full text-left rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                                          exists
                                            ? 'border-[#252832] bg-[#16181D] hover:border-[#6366F1]'
                                            : 'border-[#252832] bg-[#121318] opacity-60 cursor-not-allowed'
                                        }`}
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="font-medium text-[#E4E6EE] truncate">
                                            {cit.meetingTitle}
                                          </span>
                                          <span className="font-mono text-[#818CF8] shrink-0">
                                            #{cit.segmentNumber}
                                            {cit.timeLabel ? ` · ${cit.timeLabel}` : ''}
                                            {exists ? '' : ' (excluído)'}
                                          </span>
                                        </div>
                                        <p className="mt-0.5 text-[#A1A6B5] line-clamp-2">
                                          {cit.speakerLabel}: {cit.excerpt}
                                        </p>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                  </div>

                  {hasProposals && (
                    <div className="w-full max-w-[96%]">
                      <AssistantProposalsPanel
                        snapshot={snapshot}
                        taskProposals={msg.taskProposals ?? []}
                        eventProposals={msg.eventProposals ?? []}
                        onRefresh={onRefresh}
                        onNotify={onNotify}
                        onUpdateTaskProposal={(proposalId, updater) =>
                          setMessages((prev) =>
                            prev.map((m) =>
                              m.id !== msg.id
                                ? m
                                : {
                                    ...m,
                                    taskProposals: (m.taskProposals ?? []).map((p) =>
                                      p.proposalId === proposalId ? updater(p) : p
                                    ),
                                  }
                            )
                          )
                        }
                        onUpdateEventProposal={(proposalId, updater) =>
                          setMessages((prev) =>
                            prev.map((m) =>
                              m.id !== msg.id
                                ? m
                                : {
                                    ...m,
                                    eventProposals: (m.eventProposals ?? []).map((p) =>
                                      p.proposalId === proposalId ? updater(p) : p
                                    ),
                                  }
                            )
                          )
                        }
                        outcomes={proposalOutcomes}
                        onSetOutcome={(proposalId, outcome) =>
                          setProposalOutcomes((prev) => ({ ...prev, [proposalId]: outcome }))
                        }
                      />
                    </div>
                  )}

                  <span className="text-[11px] text-[#707587] font-mono tabular-nums">
                    {msg.role === 'user'
                      ? 'Você'
                      : msg.model
                        ? `Assistente · ${msg.model}`
                        : 'Assistente'}{' '}
                    · {formatDateTimePtBr(msg.timestamp)}
                  </span>
                </div>
              );
            })
          )}

          {sending && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-xs text-[#A1A6B5]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#818CF8]" />
              <span>{sendingPhase}</span>
            </div>
          )}

          {lastFailedPrompt && !sending && (
            <button
              type="button"
              onClick={() => void executePrompt(lastFailedPrompt, false)}
              className="inline-flex items-center gap-1.5 text-xs text-[#818CF8] hover:text-[#A5B4FC]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reenviar última pergunta</span>
            </button>
          )}
          <div ref={endRef} />
        </div>

        <form
          onSubmit={handleSubmit}
          className="border-t border-[#252832] bg-[#13151A] p-3 flex items-end gap-2 shrink-0"
        >
          <textarea
            rows={1}
            value={input}
            disabled={!aiReady || sending}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit(e);
              }
            }}
            placeholder={
              aiReady
                ? 'Pergunte sobre decisões, falas anteriores, atas, tarefas ou agenda...'
                : 'Envio desabilitado: provedor de IA indisponível no servidor.'
            }
            aria-label="Mensagem para o assistente"
            className="flex-1 resize-none rounded-lg border border-[#2B2F3C] bg-[#16181D] px-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!aiReady || sending || !input.trim()}
            aria-label="Enviar mensagem"
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2.5 min-h-[42px] text-sm font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="h-4 w-4" />
            <span className="hidden sm:inline">Enviar</span>
          </button>
        </form>
      </div>
    </div>
  );
}
