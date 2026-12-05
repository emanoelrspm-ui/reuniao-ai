import { useState } from 'react';
import { AlertTriangle, Lock, ShieldCheck, X } from 'lucide-react';
import { formatFileSize } from '../models/formatters';

interface RecordedUploadConsentDialogProps {
  open: boolean;
  providerDisplayName: string;
  providerVendor: string;
  model: string;
  selfHosted: boolean;
  languageLabel: string;
  fileCount: number;
  totalSizeBytes: number;
  hasVideoFiles: boolean;
  retainLocallyCount: number;
  onCancel: () => void;
  onConfirm: () => void;
}

export function RecordedUploadConsentDialog({
  open,
  providerDisplayName,
  providerVendor,
  model,
  selfHosted,
  languageLabel,
  fileCount,
  totalSizeBytes,
  hasVideoFiles,
  retainLocallyCount,
  onCancel,
  onConfirm,
}: RecordedUploadConsentDialogProps) {
  const [authorized, setAuthorized] = useState(false);

  if (!open) return null;

  const handleClose = () => {
    setAuthorized(false);
    onCancel();
  };

  const handleConfirm = () => {
    if (!authorized) return;
    setAuthorized(false);
    onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recorded-consent-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-[#2B2F3C] bg-[#16181D] p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-[#818CF8] shrink-0 mt-0.5" />
            <div>
              <h2
                id="recorded-consent-title"
                className="text-base font-semibold text-[#F1F2F6]"
              >
                Autorização antes de enviar gravações
              </h2>
              <p className="mt-1 text-xs text-[#A1A6B5]">
                Nenhum arquivo é enviado antes da sua confirmação explícita.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Fechar aviso de consentimento"
            className="p-1 text-[#707587] hover:text-[#F1F2F6] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-lg border border-[#252832] bg-[#13151A] p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#707587]">Fornecedor destinatário</span>
            <span className="text-[#F1F2F6] font-medium text-right">
              {providerDisplayName}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#707587]">Origem / Modelo</span>
            <span className="font-mono text-[#A1A6B5] text-right">
              {providerVendor} · {model}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#707587]">Destino dos dados</span>
            <span className="text-[#A1A6B5] text-right">
              {selfHosted
                ? 'Servidor local / próprio (sem envio externo)'
                : 'API externa via servidor seguro'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#707587]">Lote a processar</span>
            <span className="font-mono tabular-nums text-[#F1F2F6]">
              {fileCount} {fileCount === 1 ? 'arquivo' : 'arquivos'} · {formatFileSize(totalSizeBytes)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#707587]">Idioma</span>
            <span className="text-[#A1A6B5]">{languageLabel}</span>
          </div>
          {retainLocallyCount > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#707587]">Retenção local (opt-in)</span>
              <span className="text-[#FBBF24] font-mono tabular-nums">
                {retainLocallyCount}{' '}
                {retainLocallyCount === 1 ? 'arquivo mantido no navegador' : 'arquivos mantidos no navegador'}
              </span>
            </div>
          )}
        </div>

        <ul className="space-y-1.5 text-xs text-[#A1A6B5] leading-relaxed">
          {hasVideoFiles && (
            <li className="flex items-start gap-2">
              <Lock className="h-3.5 w-3.5 text-[#818CF8] shrink-0 mt-0.5" />
              <span>
                Vídeos MP4/WEBM têm <strong className="text-[#F1F2F6]">apenas o áudio extraído</strong> no servidor. Nenhuma imagem do vídeo é transmitida ao modelo.
              </span>
            </li>
          )}
          <li className="flex items-start gap-2">
            <Lock className="h-3.5 w-3.5 text-[#818CF8] shrink-0 mt-0.5" />
            <span>
              Arquivos temporários no servidor e eventuais uploads na Files API são removidos imediatamente após a transcrição, cancelamento ou erro.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <AlertTriangle className="h-3.5 w-3.5 text-[#FBBF24] shrink-0 mt-0.5" />
            <span>
              Você pode cancelar envios pendentes a qualquer momento, porém solicitações já transmitidas ao provedor podem não ser canceláveis.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <AlertTriangle className="h-3.5 w-3.5 text-[#FBBF24] shrink-0 mt-0.5" />
            <span>
              Em ambiente de aula, testes ou demonstração, utilize <strong className="text-[#F1F2F6]">somente gravações fictícias</strong>, sem dados pessoais sensíveis.
            </span>
          </li>
        </ul>

        <label className="flex items-start gap-2.5 rounded-lg border border-[#2B2F3C] bg-[#13151A] p-3 text-xs text-[#E4E6EE] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={authorized}
            onChange={(e) => setAuthorized(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-[#323746] bg-[#101114] accent-[#6366F1] shrink-0"
          />
          <span>
            Confirmo que todos os participantes presentes nas gravações foram informados e autorizaram o envio do áudio para{' '}
            <strong className="text-[#F1F2F6]">{providerDisplayName}</strong>.
          </span>
        </label>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-[#323746] bg-[#1C1F26] px-4 py-2 text-xs font-medium text-[#E4E6EE] hover:bg-[#252934] transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={!authorized}
            onClick={handleConfirm}
            className="rounded-lg bg-[#6366F1] px-4 py-2 text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Confirmar e transcrever
          </button>
        </div>
      </div>
    </div>
  );
}
