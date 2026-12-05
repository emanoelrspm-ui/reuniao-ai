import {
  getProviderMetadata,
  type ITranscriptionProvider,
  type NormalizedTranscriptSegment,
  type ProviderRealStatus,
  type TranscriptionProviderError,
  type TranscriptionProviderId,
  type TranscriptionSessionConfig,
} from '../../models/transcription';

/**
 * Adaptador explícito para provedores alternativos ainda não implementados/testados.
 * Nunca simula transcrição e nunca troca de fornecedor automaticamente.
 */
export class UnavailableTranscriptionProvider implements ITranscriptionProvider {
  readonly id: TranscriptionProviderId;
  readonly model: string;
  readonly implemented = false;
  private readonly displayName: string;

  private errorListeners = new Set<(error: TranscriptionProviderError) => void>();
  private statusListeners = new Set<(status: ProviderRealStatus, detail?: string) => void>();

  constructor(providerId: TranscriptionProviderId) {
    const meta = getProviderMetadata(providerId);
    this.id = meta.id;
    this.model = meta.model;
    this.displayName = meta.displayName;
  }

  async start(_config: TranscriptionSessionConfig): Promise<void> {
    const message = `${this.displayName} (${this.model}) ainda não possui adaptador testado nesta versão. Nenhuma troca automática de provedor foi realizada.`;
    for (const cb of this.statusListeners) {
      cb('unavailable', message);
    }
    for (const cb of this.errorListeners) {
      cb({
        code: 'unavailable',
        message,
        provider: this.id,
      });
    }
    throw new Error(message);
  }

  sendAudio(_pcm16Base64: string, _sampleRateHz?: number): void {
    // Intencionalmente inoperante: provedor indisponível.
  }

  pause(): void {
    // Intencionalmente inoperante.
  }

  resume(): void {
    // Intencionalmente inoperante.
  }

  async stop(): Promise<void> {
    // Nada a encerrar.
  }

  onResult(_callback: (segment: NormalizedTranscriptSegment) => void): () => void {
    return () => {};
  }

  onError(callback: (error: TranscriptionProviderError) => void): () => void {
    this.errorListeners.add(callback);
    return () => this.errorListeners.delete(callback);
  }

  onStatusChange(callback: (status: ProviderRealStatus, detail?: string) => void): () => void {
    this.statusListeners.add(callback);
    return () => this.statusListeners.delete(callback);
  }
}
