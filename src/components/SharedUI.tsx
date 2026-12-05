import type { ReactNode } from 'react';
import { AlertCircle, Info, X } from 'lucide-react';
import type { ToastMessage } from '../hooks/useAppData';

interface EmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: ReactNode;
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  icon,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#2B2F3C] bg-[#14161B]/60 px-6 py-12 text-center">
      {icon && (
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg bg-[#1C1F26] text-[#818CF8]">
          {icon}
        </div>
      )}
      <h3 className="text-base font-semibold text-[#F1F2F6]">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-[#A1A6B5] leading-relaxed">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-5 inline-flex items-center justify-center rounded-lg bg-[#6366F1] px-4 py-2 min-h-[40px] text-sm font-medium text-white hover:bg-[#5255E5] transition-colors whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

interface ErrorBannerProps {
  message: string;
  onDismiss?: () => void;
  onRetry?: () => void;
}

export function ErrorBanner({ message, onDismiss, onRetry }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-3 text-sm text-[#FECACA]"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <AlertCircle className="h-4 w-4 mt-0.5 text-[#F87171] shrink-0" />
        <p className="leading-relaxed">{message}</p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="text-xs font-medium text-white underline underline-offset-4 hover:text-[#FECACA] whitespace-nowrap"
          >
            Tentar novamente
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Fechar aviso de erro"
            className="p-1 text-[#FECACA] hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}

interface UnimplementedNoticeProps {
  title: string;
  description: string;
}

export function UnimplementedNotice({ title, description }: UnimplementedNoticeProps) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-[#6366F1]/25 bg-[#6366F1]/[0.06] px-4 py-3 text-sm">
      <Info className="h-4 w-4 mt-0.5 text-[#818CF8] shrink-0" />
      <div className="min-w-0">
        <p className="font-medium text-[#E0E2FF]">{title}</p>
        <p className="mt-0.5 text-xs text-[#A1A6B5] leading-relaxed">{description}</p>
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="fixed inset-0 bg-black/70 backdrop-blur-[1px]" onClick={onCancel} />
      <div className="relative z-10 w-full max-w-md rounded-xl border border-[#2B2F3C] bg-[#16181D] p-6 shadow-2xl">
        <h3 id="confirm-dialog-title" className="text-lg font-semibold text-[#F1F2F6]">
          {title}
        </h3>
        <p className="mt-2 text-sm text-[#A1A6B5] leading-relaxed">{description}</p>
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#323746] bg-transparent px-4 py-2 min-h-[40px] text-sm font-medium text-[#F1F2F6] hover:bg-[#1C1F26] transition-colors whitespace-nowrap"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-lg px-4 py-2 min-h-[40px] text-sm font-medium text-white transition-colors whitespace-nowrap ${
              destructive
                ? 'bg-[#DC2626] hover:bg-[#B91C1C]'
                : 'bg-[#6366F1] hover:bg-[#5255E5]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)]"
    >
      {toasts.map((toast) => {
        const borderClass =
          toast.tone === 'error'
            ? 'border-[#F87171]/40'
            : toast.tone === 'success'
              ? 'border-[#34D399]/40'
              : 'border-[#6366F1]/40';
        const label =
          toast.tone === 'error' ? 'Erro' : toast.tone === 'success' ? 'Concluído' : 'Aviso';
        const labelColor =
          toast.tone === 'error'
            ? 'text-[#F87171]'
            : toast.tone === 'success'
              ? 'text-[#34D399]'
              : 'text-[#818CF8]';

        return (
          <div
            key={toast.id}
            className={`flex items-start justify-between gap-3 rounded-xl border ${borderClass} bg-[#181B22] px-4 py-3 text-sm text-[#F1F2F6] shadow-xl`}
          >
            <div className="min-w-0">
              <span className={`block text-xs font-medium ${labelColor}`}>{label}</span>
              <p className="mt-0.5 text-sm text-[#E4E6EE] leading-snug">{toast.text}</p>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dispensar notificação"
              className="p-1 text-[#707587] hover:text-[#F1F2F6] transition-colors shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
