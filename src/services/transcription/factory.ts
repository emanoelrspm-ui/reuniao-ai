import {
  getProviderMetadata,
  type ITranscriptionProvider,
  type TranscriptionProviderId,
} from '../../models/transcription';
import { ServerWsTranscriptionProvider } from './ServerWsTranscriptionProvider';
import { UnavailableTranscriptionProvider } from './UnavailableTranscriptionProvider';

/**
 * Fábrica Strategy: retorna exatamente o provedor escolhido pelo usuário,
 * sem troca automática ou fallback silencioso.
 */
export function createTranscriptionProvider(
  providerId: TranscriptionProviderId
): ITranscriptionProvider {
  const meta = getProviderMetadata(providerId);
  if (meta.implemented) {
    return new ServerWsTranscriptionProvider(providerId);
  }
  return new UnavailableTranscriptionProvider(providerId);
}
