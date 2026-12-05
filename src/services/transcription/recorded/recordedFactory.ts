import type {
  IRecordedTranscriptionProvider,
  RecordedTranscriptionProviderId,
} from '../../../models/transcription';
import { GeminiRecordedTranscriptionProvider } from './GeminiRecordedTranscriptionProvider';
import { UnavailableRecordedTranscriptionProvider } from './UnavailableRecordedTranscriptionProvider';

export function createRecordedTranscriptionProvider(
  providerId: RecordedTranscriptionProviderId
): IRecordedTranscriptionProvider {
  if (
    providerId === 'gemini_recorded' ||
    providerId === 'groq_whisper_v3' ||
    providerId === 'groq_whisper_v3_turbo' ||
    providerId === 'faster_whisper_local'
  ) {
    return new GeminiRecordedTranscriptionProvider(providerId);
  }
  return new UnavailableRecordedTranscriptionProvider(providerId);
}
