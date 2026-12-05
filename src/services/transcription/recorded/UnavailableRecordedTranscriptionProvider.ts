import {
  getRecordedProviderMetadata,
  type IRecordedTranscriptionProvider,
  type PreparedFileJobDTO,
  type ProviderCapabilities,
  type RecordedChunkTranscribeOutput,
  type RecordedChunkTranscribeParams,
  type RecordedTranscriptionProviderId,
} from '../../../models/transcription';

/**
 * Adaptador explícito para provedores de arquivos ainda não testados/implementados.
 * Nunca simula transcrição e nunca troca de provedor automaticamente.
 */
export class UnavailableRecordedTranscriptionProvider
  implements IRecordedTranscriptionProvider
{
  readonly id: RecordedTranscriptionProviderId;
  readonly model: string;
  readonly implemented = false;
  readonly capabilities: ProviderCapabilities;
  private readonly displayName: string;

  constructor(id: RecordedTranscriptionProviderId) {
    const meta = getRecordedProviderMetadata(id);
    this.id = meta.id;
    this.model = meta.model;
    this.capabilities = meta.capabilities;
    this.displayName = meta.displayName;
  }

  async prepareFile(): Promise<PreparedFileJobDTO> {
    throw new Error(
      `${this.displayName} (${this.model}) está indisponível nesta versão. Nenhuma troca automática de fornecedor foi realizada.`
    );
  }

  async transcribeChunk(
    _params: RecordedChunkTranscribeParams
  ): Promise<RecordedChunkTranscribeOutput> {
    throw new Error(
      `${this.displayName} (${this.model}) não possui adaptador de transcrição de arquivos testado nesta versão.`
    );
  }

  async cleanupJob(): Promise<void> {
    // noop
  }
}
