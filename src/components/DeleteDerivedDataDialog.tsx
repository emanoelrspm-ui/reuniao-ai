import { useEffect, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type {
  DeleteMeetingDerivedOptions,
  RegisteredTasksDeletionPolicy,
} from '../services/repositories';

export type DerivedDeletionPreset = 'transcript' | 'minutes' | 'all_derived';

interface DeleteDerivedDataDialogProps {
  open: boolean;
  meetingTitle: string;
  preset: DerivedDeletionPreset;
  counts: {
    segments: number;
    hasMinutes: boolean;
    minutesApproved: boolean;
    recordingFiles: number;
    retainedAudioFiles: number;
    registeredActions: number;
  };
  onConfirm: (options: DeleteMeetingDerivedOptions) => Promise<void>;
  onCancel: () => void;
}

export function DeleteDerivedDataDialog({
  open,
  meetingTitle,
  preset,
  counts,
  onConfirm,
  onCancel,
}: DeleteDerivedDataDialogProps) {
  const [deleteTranscript, setDeleteTranscript] = useState(false);
  const [deleteMinutes, setDeleteMinutes] = useState(false);
  const [deleteRecordings, setDeleteRecordings] = useState(false);
  const [actionPolicy, setActionPolicy] =
    useState<RegisteredTasksDeletionPolicy>('preserve_clear_refs');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (preset === 'transcript') {
      setDeleteTranscript(counts.segments > 0);
      setDeleteMinutes(false);
      setDeleteRecordings(false);
      setActionPolicy('preserve_clear_refs');
    } else if (preset === 'minutes') {
      setDeleteTranscript(false);
      setDeleteMinutes(counts.hasMinutes);
      setDeleteRecordings(false);
      setActionPolicy('preserve_keep_refs');
    } else {
      setDeleteTranscript(counts.segments > 0);
      setDeleteMinutes(counts.hasMinutes);
      setDeleteRecordings(counts.recordingFiles > 0);
      setActionPolicy('preserve_clear_refs');
    }
    setSubmitting(false);
  }, [open, preset, counts.segments, counts.hasMinutes, counts.recordingFiles]);

  if (!open) return null;

  const nothingSelected =
    !deleteTranscript &&
    !deleteMinutes &&
    !deleteRecordings &&
    actionPolicy !== 'delete_all';

  const handleConfirm = async () => {
    if (nothingSelected || submitting) return;
    setSubmitting(true);
    try {
      await onConfirm({
        deleteTranscript,
        deleteMinutes,
        deleteRecordings,
        actionItemsPolicy:
          counts.registeredActions === 0
            ? 'preserve_keep_refs'
            : deleteTranscript && actionPolicy === 'preserve_keep_refs'
              ? 'preserve_clear_refs'
              : actionPolicy,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-derived-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 py-6"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-[#323746] bg-[#16181D] p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-[#252832] pb-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F87171]/15 text-[#F87171]">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="delete-derived-title"
                className="text-base font-semibold text-[#F1F2F6]"
              >
                Excluir dados derivados da reunião
              </h2>
              <p className="text-xs text-[#A1A6B5] mt-0.5">
                Reunião: <span className="text-[#F1F2F6]">{meetingTitle}</span>. Os metadados e participantes da reunião permanecem salvos.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Fechar diálogo de exclusão"
            className="p-1 text-[#707587] hover:text-[#F1F2F6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2.5 text-xs">
          <p className="font-medium text-[#E4E6EE]">
            Selecione o que deseja remover permanentemente do IndexedDB:
          </p>

          <label
            className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors ${
              counts.segments === 0
                ? 'border-[#252832] bg-[#121318] opacity-50 cursor-not-allowed'
                : deleteTranscript
                  ? 'border-[#F87171]/50 bg-[#F87171]/8'
                  : 'border-[#2B2F3C] bg-[#13151A] hover:border-[#3A3F50]'
            }`}
          >
            <input
              type="checkbox"
              disabled={counts.segments === 0}
              checked={deleteTranscript}
              onChange={(e) => {
                const checked = e.target.checked;
                setDeleteTranscript(checked);
                if (checked && actionPolicy === 'preserve_keep_refs') {
                  setActionPolicy('preserve_clear_refs');
                }
              }}
              className="mt-0.5 h-4 w-4 rounded accent-[#EF4444]"
            />
            <div className="min-w-0">
              <span className="font-medium text-[#F1F2F6] block">
                Transcrição completa ({counts.segments} segmento(s))
              </span>
              <span className="text-[#A1A6B5] block mt-0.5">
                Remove todos os segmentos e limpa os vetores de busca (RAG) em memória. Se a ata for mantida, as referências a trechos removidos serão desvinculadas.
              </span>
            </div>
          </label>

          <label
            className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors ${
              !counts.hasMinutes
                ? 'border-[#252832] bg-[#121318] opacity-50 cursor-not-allowed'
                : deleteMinutes
                  ? 'border-[#F87171]/50 bg-[#F87171]/8'
                  : 'border-[#2B2F3C] bg-[#13151A] hover:border-[#3A3F50]'
            }`}
          >
            <input
              type="checkbox"
              disabled={!counts.hasMinutes}
              checked={deleteMinutes}
              onChange={(e) => setDeleteMinutes(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-[#EF4444]"
            />
            <div className="min-w-0">
              <span className="font-medium text-[#F1F2F6] block">
                Ata e resumo estruturado{' '}
                {counts.hasMinutes
                  ? counts.minutesApproved
                    ? '(Ata aprovada)'
                    : '(Minuta em revisão)'
                  : '(nenhuma salva)'}
              </span>
              <span className="text-[#A1A6B5] block mt-0.5">
                Remove resumo, tópicos, propostas, decisões, pendências, lacunas e tarefas sugeridas não confirmadas.
              </span>
            </div>
          </label>

          <label
            className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors ${
              counts.recordingFiles === 0
                ? 'border-[#252832] bg-[#121318] opacity-50 cursor-not-allowed'
                : deleteRecordings
                  ? 'border-[#F87171]/50 bg-[#F87171]/8'
                  : 'border-[#2B2F3C] bg-[#13151A] hover:border-[#3A3F50]'
            }`}
          >
            <input
              type="checkbox"
              disabled={counts.recordingFiles === 0}
              checked={deleteRecordings}
              onChange={(e) => setDeleteRecordings(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-[#EF4444]"
            />
            <div className="min-w-0">
              <span className="font-medium text-[#F1F2F6] block">
                Metadados de gravações ({counts.recordingFiles} arquivo(s)
                {counts.retainedAudioFiles > 0
                  ? ` · ${counts.retainedAudioFiles} áudio(s) retido(s)`
                  : ''}
                )
              </span>
              <span className="text-[#A1A6B5] block mt-0.5">
                Remove registros de arquivos importados e eventuais cópias locais de áudio bruto salvas por opt-in.
              </span>
            </div>
          </label>
        </div>

        {/* Regra explícita para tarefas já cadastradas no Plano de ação */}
        <div className="rounded-lg border border-[#2B2F3C] bg-[#12141A] p-3.5 space-y-2 text-xs">
          <p className="font-semibold text-[#C7D2FE]">
            Regra para tarefas já cadastradas no Plano de ação ({counts.registeredActions})
          </p>
          {counts.registeredActions === 0 ? (
            <p className="text-[#A1A6B5]">
              Não há tarefas cadastradas para esta reunião. Tarefas sugeridas dentro da ata (ainda não confirmadas) são removidas apenas se você excluir a ata.
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-[#A1A6B5]">
                Por padrão, tarefas já confirmadas no Plano de ação são{' '}
                <strong className="text-[#F1F2F6]">preservadas</strong> porque representam compromissos independentes da ata/transcrição:
              </p>

              <label className="flex items-start gap-2 cursor-pointer text-[#E4E6EE]">
                <input
                  type="radio"
                  name="action-items-policy"
                  checked={actionPolicy !== 'delete_all'}
                  onChange={() =>
                    setActionPolicy(
                      deleteTranscript ? 'preserve_clear_refs' : 'preserve_keep_refs'
                    )
                  }
                  className="mt-0.5 accent-[#6366F1]"
                />
                <span>
                  <strong>Manter todas as {counts.registeredActions} tarefa(s) cadastrada(s)</strong>{' '}
                  (recomendado)
                  {deleteTranscript
                    ? ' — removendo apenas os vínculos aos trechos de transcrição excluídos.'
                    : ' — mantendo título, responsável, prazo, status e evidências intactos.'}
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer text-[#FECACA]">
                <input
                  type="radio"
                  name="action-items-policy"
                  checked={actionPolicy === 'delete_all'}
                  onChange={() => setActionPolicy('delete_all')}
                  className="mt-0.5 accent-[#EF4444]"
                />
                <span>
                  <strong>Excluir também as {counts.registeredActions} tarefa(s) cadastrada(s)</strong>{' '}
                  desta reunião (ação irreversível).
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#252832] pt-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="rounded-lg border border-[#323746] bg-[#16181D] px-3.5 py-2 text-xs font-medium text-[#A1A6B5] hover:text-[#F1F2F6]"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={nothingSelected || submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-medium text-white hover:bg-[#B91C1C] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{submitting ? 'Excluindo...' : 'Confirmar exclusão'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
