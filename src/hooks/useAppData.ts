import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_PROVIDER_SETTINGS,
  type AppDatabaseSnapshot,
  type DashboardMetrics,
  type RuntimeCapabilities,
} from '../models/entities';
import {
  RECORDED_PROVIDER_CATALOG,
  TRANSCRIPTION_PROVIDER_CATALOG,
  type RecordedProviderStatusDTO,
  type RecordedRuntimeLimitsDTO,
  type TranscriptionProviderStatusDTO,
} from '../models/transcription';
import { generateId } from '../models/formatters';
import {
  fetchRecordedProviders,
  fetchRuntimeCapabilities,
  fetchTranscriptionProviders,
} from '../services/apiClient';
import { computeDashboardMetrics, loadDatabaseSnapshot } from '../services/repositories';

export interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'error';
  text: string;
}

const EMPTY_SNAPSHOT: AppDatabaseSnapshot = {
  meetings: [],
  participants: [],
  recordingFiles: [],
  transcriptSegments: [],
  meetingMinutes: [],
  actionItems: [],
  calendarEvents: [],
  providerSettings: DEFAULT_PROVIDER_SETTINGS,
};

function buildFallbackProviderStatuses(): TranscriptionProviderStatusDTO[] {
  return TRANSCRIPTION_PROVIDER_CATALOG.map((meta) => ({
    ...meta,
    credentialsConfigured: false,
    status: 'unavailable',
    statusDetail: 'Servidor de runtime indisponível para verificar credenciais.',
  }));
}

function buildFallbackRecordedProviderStatuses(): RecordedProviderStatusDTO[] {
  return RECORDED_PROVIDER_CATALOG.map((meta) => ({
    ...meta,
    credentialsConfigured: false,
    status: 'unavailable',
    statusDetail: 'Servidor de runtime indisponível para verificar credenciais.',
  }));
}

export function useAppData() {
  const [snapshot, setSnapshot] = useState<AppDatabaseSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<RuntimeCapabilities | null>(null);
  const [transcriptionProviders, setTranscriptionProviders] = useState<
    TranscriptionProviderStatusDTO[]
  >([]);
  const [recordedProviders, setRecordedProviders] = useState<RecordedProviderStatusDTO[]>([]);
  const [recordedLimits, setRecordedLimits] = useState<RecordedRuntimeLimitsDTO | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    const id = generateId();
    setToasts((prev) => [...prev, { id, tone, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const data = await loadDatabaseSnapshot();
      setSnapshot(data);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro inesperado ao carregar os dados locais no IndexedDB.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    const [liveRes, recordedRes] = await Promise.allSettled([
      fetchTranscriptionProviders(),
      fetchRecordedProviders(),
    ]);

    if (liveRes.status === 'fulfilled') {
      setTranscriptionProviders(liveRes.value.providers);
    } else {
      setTranscriptionProviders(buildFallbackProviderStatuses());
    }

    if (recordedRes.status === 'fulfilled') {
      setRecordedProviders(recordedRes.value.providers);
      setRecordedLimits(recordedRes.value.limits);
    } else {
      setRecordedProviders(buildFallbackRecordedProviderStatuses());
    }
  }, []);

  useEffect(() => {
    void refresh();
    void refreshProviders();
    fetchRuntimeCapabilities()
      .then(setCapabilities)
      .catch(() => {
        setCapabilities({
          serverRuntime: 'indisponível',
          aiConfigured: false,
          allowedModels: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          defaultModel: 'gemini-4-hydrogen',
          ffmpegAvailable: false,
          features: {
            realTimeAudioCapture: false,
            automaticTranscription: false,
            recordedFileTranscription: false,
            mediaFileStorage: false,
            externalCalendarSync: false,
            serverSideAiChat: false,
            serverSideMinutesDraft: false,
          },
        });
      });
  }, [refresh, refreshProviders]);

  const metrics: DashboardMetrics = useMemo(
    () => computeDashboardMetrics(snapshot),
    [snapshot]
  );

  return {
    snapshot,
    metrics,
    loading,
    error,
    setError,
    capabilities,
    transcriptionProviders,
    recordedProviders,
    recordedLimits,
    refresh,
    refreshProviders,
    toasts,
    pushToast,
    dismissToast,
  };
}
