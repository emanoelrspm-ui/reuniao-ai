import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { TranscriptionProviderMetadata } from '../models/transcription';
import type { AudioSourceMode } from '../services/transcription/audioCapture';

const SOURCE_LABELS: Record<Exclude<AudioSourceMode, 'manual'>, string> = {
  mic: 'Microfone (getUserMedia)',
  tab: 'Áudio da aba compartilhada (getDisplayMedia — sem envio de vídeo)',
  both: 'Microfone + Áudio da aba compartilhada (mixagem Web Audio API — sem envio de vídeo)',
};

interface AudioConsentDialogProps {
  open: boolean;
  provider: TranscriptionProviderMetadata;
  audioSource: Exclude<AudioSourceMode, 'manual'>;
  languageLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function AudioConsentDialog({
  open,
  provider,
  audioSource,
  languageLabel,
  onConfirm,
  onCancel,
}: AudioConsentDialogProps) {
  const [acknowledged, setAcknowledged] = useState(false);

  if (!open) return null;

  const handleClose = () => {
    setAcknowledged(false);
    onCancel();
  };

  const handleAccept = () => {
    if (!acknowledged) return;
    setAcknowledged(false);
    onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="audio-consent-title"
    >
      <div className="fixed inset-0 bg-black/75 backdrop-blur-[1px]" onClick={handleClose} />
      <div className="relative z-10 w-full max-w-lg rounded-xl border border-[#323746] bg-[#16181D] p-6 shadow-2xl space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#6366F1]/14 text-[#818CF8] shrink-0">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h3 id="audio-consent-title" className="text-lg font-semibold text-[#F1F2F6]">
              Confirmar autorização antes de capturar áudio
            </h3>
            <p className="mt-1 text-xs text-[#A1A6B5] leading-relaxed">
              A captura nunca é iniciada automaticamente. Revise o destino do áudio abaixo antes de prosseguir.
            </p>
          </div>
        </div>

        <dl className="rounded-lg border border-[#252832] bg-[#13151A] p-4 space-y-2.5 text-xs">
          <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
            <dt className="text-[#707587]">Fornecedor que receberá o áudio</dt>
            <dd className="font-medium text-[#F1F2F6] sm:text-right">
              {provider.vendor} — {provider.displayName}
            </dd>
          </div>
          <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
            <dt className="text-[#707587]">Modelo</dt>
            <dd className="font-mono text-[#818CF8] sm:text-right">{provider.model}</dd>
          </div>
          <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
            <dt className="text-[#707587]">Modo de transmissão</dt>
            <dd className="text-[#E4E6EE] sm:text-right">
              {provider.modeLabel}
              {provider.mode === 'batch_chunked' && (
                <span className="block text-[11px] text-[#FBBF24]">
                  Envio em arquivos WAV independentes (não é streaming nativo)
                </span>
              )}
            </dd>
          </div>
          <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
            <dt className="text-[#707587]">Fonte selecionada</dt>
            <dd className="text-[#E4E6EE] sm:text-right">{SOURCE_LABELS[audioSource]}</dd>
          </div>
          <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
            <dt className="text-[#707587]">Idioma configurado</dt>
            <dd className="text-[#E4E6EE] sm:text-right">{languageLabel}</dd>
          </div>
          <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
            <dt className="text-[#707587]">Áudio bruto e vídeo</dt>
            <dd className="text-[#E4E6EE] sm:text-right">
              Nenhum áudio bruto é salvo localmente; nenhuma imagem de tela é enviada.
            </dd>
          </div>
        </dl>

        <label className="flex items-start gap-3 rounded-lg border border-[#2B2F3C] bg-[#13151A]/80 p-3.5 text-sm text-[#E4E6EE] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded accent-[#6366F1] shrink-0"
          />
          <span className="leading-snug text-xs sm:text-sm">
            Confirmo que todos os participantes desta reunião foram informados de que o áudio será transmitido para{' '}
            <strong className="font-semibold text-white">{provider.vendor}</strong> e autorizaram expressamente a transcrição.
          </span>
        </label>

        <div className="flex items-center justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-[#323746] px-4 py-2 min-h-[40px] text-sm font-medium text-[#F1F2F6] hover:bg-[#1C1F26] transition-colors whitespace-nowrap"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={!acknowledged}
            onClick={handleAccept}
            className="rounded-lg bg-[#6366F1] px-4 py-2 min-h-[40px] text-sm font-medium text-white hover:bg-[#5255E5] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            Autorizar e iniciar
          </button>
        </div>
      </div>
    </div>
  );
}
