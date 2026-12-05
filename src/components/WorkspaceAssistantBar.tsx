import { useState, type FormEvent } from 'react';
import { Loader2, Send, Sparkles, X } from 'lucide-react';
import type {
  ExecutedToolTrace,
  PendingCalendarProposal,
  PendingTaskProposal,
} from '../models/assistant';
import type { AppDatabaseSnapshot, RuntimeCapabilities } from '../models/entities';
import { sendAssistantToolRequest } from '../services/apiClient';
import { buildAuthorizedAssistantScope } from '../services/repositories';
import { AssistantProposalsPanel } from './AssistantProposalsPanel';
import { ErrorBanner } from './SharedUI';

type ProposalOutcome = 'pending' | 'approved' | 'duplicate' | 'rejected';

interface WorkspaceAssistantBarProps {
  mode: 'actions' | 'calendar';
  snapshot: AppDatabaseSnapshot;
  capabilities: RuntimeCapabilities | null;
  scopeMeetingId?: string | null;
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

const QUICK_PROMPTS: Record<'actions' | 'calendar', string[]> = {
  actions: [
    'Liste tarefas atrasadas e pendentes de alta prioridade',
    'Liste tarefas sugeridas das atas ainda não adicionadas',
    'Proponha uma tarefa de acompanhamento sem inventar responsável',
  ],
  calendar: [
    'Consulte meus próximos compromissos locais',
    'Proponha uma reunião de acompanhamento de 30 minutos para amanhã às 10h',
    'Liste tarefas com prazo definido para planejar blocos na agenda',
  ],
};

export function WorkspaceAssistantBar({
  mode,
  snapshot,
  capabilities,
  scopeMeetingId = null,
  onRefresh,
  onNotify,
}: WorkspaceAssistantBarProps) {
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState<string | null>(null);
  const [modelUsed, setModelUsed] = useState<string | null>(null);
  const [traces, setTraces] = useState<ExecutedToolTrace[]>([]);
  const [taskProposals, setTaskProposals] = useState<PendingTaskProposal[]>([]);
  const [eventProposals, setEventProposals] = useState<PendingCalendarProposal[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, ProposalOutcome>>({});

  const aiReady = Boolean(capabilities?.aiConfigured);

  const runPrompt = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || loading || !aiReady) return;
    setError(null);
    setLoading(true);
    try {
      const authorizedScope = buildAuthorizedAssistantScope(snapshot, scopeMeetingId);
      const res = await sendAssistantToolRequest({
        message: trimmed,
        model: snapshot.providerSettings.textModel,
        history: [],
        authorizedScope,
      });
      setReply(res.reply);
      setModelUsed(res.model);
      setTraces(res.toolTraces);
      setTaskProposals(res.proposals.tasks);
      setEventProposals(res.proposals.events);
      setOutcomes({});
      setPrompt('');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao consultar o assistente no servidor.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runPrompt(prompt);
  };

  const clearResult = () => {
    setReply(null);
    setTraces([]);
    setTaskProposals([]);
    setEventProposals([]);
    setOutcomes({});
    setError(null);
  };

  return (
    <section className="rounded-xl border border-[#252832] bg-[#16181D] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#818CF8]" />
          <h2 className="text-sm font-semibold text-[#F1F2F6]">
            {mode === 'actions'
              ? 'Assistente de tarefas (Function Calling)'
              : 'Assistente de agenda (Function Calling)'}
          </h2>
        </div>
        <span className="font-mono text-[11px] text-[#707587]">
          {aiReady
            ? `${snapshot.providerSettings.textModel} · criação só com aprovação`
            : 'Gemini não configurado no servidor'}
        </span>
      </div>

      <p className="text-xs text-[#A1A6B5]">
        Consultas (<code className="font-mono text-[#C7D2FE]">listarTarefas</code>,{' '}
        <code className="font-mono text-[#C7D2FE]">consultarAgenda</code>) leem apenas dados autorizados.{' '}
        <code className="font-mono text-[#C7D2FE]">proporCriacaoTarefa</code> e{' '}
        <code className="font-mono text-[#C7D2FE]">proporCompromisso</code> geram prévia editável e nunca gravam automaticamente.
      </p>

      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          disabled={!aiReady || loading}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            mode === 'actions'
              ? 'Ex.: Liste tarefas abertas ou proponha uma tarefa vinculada à última reunião...'
              : 'Ex.: Consulte compromissos da semana ou proponha um follow-up amanhã às 15h...'
          }
          aria-label="Comando para o assistente"
          className="flex-1 rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!aiReady || loading || !prompt.trim()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[38px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 whitespace-nowrap"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Send className="h-3.5 w-3.5" />
          )}
          <span>{loading ? 'Consultando...' : 'Consultar'}</span>
        </button>
      </form>

      {aiReady && !reply && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {QUICK_PROMPTS[mode].map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading}
              onClick={() => void runPrompt(q)}
              className="text-left text-[11px] text-[#A1A6B5] hover:text-[#F1F2F6] underline decoration-[#323746] hover:decoration-[#6366F1] underline-offset-4 transition-colors disabled:opacity-40"
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {(reply || traces.length > 0 || taskProposals.length > 0 || eventProposals.length > 0) && (
        <div className="space-y-3 border-t border-[#252832] pt-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-2 flex-1">
              {traces.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-[#818CF8]">
                  {traces.map((tr, i) => (
                    <span key={`${tr.name}-${i}`}>
                      {tr.name} ({tr.mode === 'read' ? 'leitura' : 'proposta'}):{' '}
                      <span className="font-sans text-[#A1A6B5]">{tr.summary}</span>
                    </span>
                  ))}
                </div>
              )}
              {reply && (
                <p className="text-sm text-[#E4E6EE] leading-relaxed whitespace-pre-wrap break-words">
                  {reply}
                </p>
              )}
              {modelUsed && (
                <p className="text-[11px] font-mono text-[#707587]">Modelo: {modelUsed}</p>
              )}
            </div>
            <button
              type="button"
              onClick={clearResult}
              aria-label="Limpar resultado do assistente"
              className="p-1 text-[#707587] hover:text-[#F1F2F6] shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <AssistantProposalsPanel
            snapshot={snapshot}
            taskProposals={taskProposals}
            eventProposals={eventProposals}
            onRefresh={onRefresh}
            onNotify={onNotify}
            onUpdateTaskProposal={(id, updater) =>
              setTaskProposals((prev) => prev.map((p) => (p.proposalId === id ? updater(p) : p)))
            }
            onUpdateEventProposal={(id, updater) =>
              setEventProposals((prev) => prev.map((p) => (p.proposalId === id ? updater(p) : p)))
            }
            outcomes={outcomes}
            onSetOutcome={(id, outcome) =>
              setOutcomes((prev) => ({ ...prev, [id]: outcome }))
            }
          />
        </div>
      )}
    </section>
  );
}
