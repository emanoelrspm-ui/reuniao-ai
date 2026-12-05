import { useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  Download,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_PROVIDER_SETTINGS,
  type AppDatabaseSnapshot,
  type RuntimeCapabilities,
} from '../models/entities';
import {
  getProviderMetadata,
  getRecordedProviderMetadata,
  PROVIDER_STATUS_LABELS,
  RECORDED_PROVIDER_CATALOG,
  TRANSCRIPTION_PROVIDER_CATALOG,
  type ProviderRealStatus,
  type RecordedProviderStatusDTO,
  type RecordedProviderTestResultDTO,
  type RecordedRuntimeLimitsDTO,
  type RecordedTranscriptionProviderId,
  type TranscriptionProviderId,
  type TranscriptionProviderStatusDTO,
  type TranscriptionTestResultDTO,
} from '../models/transcription';
import { formatDateTimePtBr } from '../models/formatters';
import {
  testRecordedProviderConnection,
  testTranscriptionProviderConnection,
} from '../services/apiClient';
import {
  exportSnapshotAsJson,
  resetAllLocalData,
  saveProviderSettings,
} from '../services/repositories';
import { ConfirmDialog, ErrorBanner } from './SharedUI';

type SettingsTab = 'ai-transcription' | 'workspace-data';

interface SettingsViewProps {
  snapshot: AppDatabaseSnapshot;
  capabilities: RuntimeCapabilities | null;
  transcriptionProviders: TranscriptionProviderStatusDTO[];
  recordedProviders: RecordedProviderStatusDTO[];
  recordedLimits: RecordedRuntimeLimitsDTO | null;
  onRefresh: () => Promise<void>;
  onRefreshProviders: () => Promise<void>;
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

function providerStatusColor(status: ProviderRealStatus): string {
  switch (status) {
    case 'ready':
      return 'text-[#34D399]';
    case 'connecting':
      return 'text-[#818CF8]';
    case 'quota_exceeded':
      return 'text-[#FBBF24]';
    case 'unavailable':
      return 'text-[#F87171]';
    case 'not_configured':
    default:
      return 'text-[#A1A6B5]';
  }
}

export function SettingsView({
  snapshot,
  capabilities,
  transcriptionProviders,
  recordedProviders,
  recordedLimits,
  onRefresh,
  onRefreshProviders,
  onNotify,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('ai-transcription');

  // Preferências não sensíveis (ao vivo + arquivos gravados separados)
  const [selectedProviderId, setSelectedProviderId] = useState<TranscriptionProviderId>(
    snapshot.providerSettings.transcriptionProvider
  );
  const [autoDetectLanguage, setAutoDetectLanguage] = useState<boolean>(
    snapshot.providerSettings.autoDetectLanguage
  );
  const [selectedRecordedId, setSelectedRecordedId] = useState<RecordedTranscriptionProviderId>(
    snapshot.providerSettings.recordedProvider
  );
  const [recordedAutoDetect, setRecordedAutoDetect] = useState<boolean>(
    snapshot.providerSettings.recordedAutoDetectLanguage
  );
  const [textModel, setTextModel] = useState<string>(snapshot.providerSettings.textModel);
  const [workspaceName, setWorkspaceName] = useState<string>(
    snapshot.providerSettings.workspaceName
  );
  const [autoCreateCalendarEvent, setAutoCreateCalendarEvent] = useState<boolean>(
    snapshot.providerSettings.autoCreateCalendarEvent
  );

  // Estado de teste real de conexão (ao vivo)
  const [statusOverrides, setStatusOverrides] = useState<
    Partial<Record<TranscriptionProviderId, { status: ProviderRealStatus; detail: string }>>
  >({});
  const [testingProviderId, setTestingProviderId] = useState<TranscriptionProviderId | null>(null);
  const [lastTestResult, setLastTestResult] = useState<TranscriptionTestResultDTO | null>(null);

  // Estado de teste real de conexão (arquivos gravados)
  const [recordedOverrides, setRecordedOverrides] = useState<
    Partial<Record<RecordedTranscriptionProviderId, { status: ProviderRealStatus; detail: string }>>
  >({});
  const [testingRecordedId, setTestingRecordedId] =
    useState<RecordedTranscriptionProviderId | null>(null);
  const [lastRecordedTest, setLastRecordedTest] =
    useState<RecordedProviderTestResultDTO | null>(null);

  const [refreshingStatuses, setRefreshingStatuses] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const allowedTextModels = capabilities?.allowedModels ?? [
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
  ];

  const mergedProviders: TranscriptionProviderStatusDTO[] = useMemo(() => {
    const serverMap = new Map(transcriptionProviders.map((p) => [p.id, p]));
    return TRANSCRIPTION_PROVIDER_CATALOG.map((meta) => {
      const fromServer = serverMap.get(meta.id);
      const override = statusOverrides[meta.id];
      const base: TranscriptionProviderStatusDTO = fromServer ?? {
        ...meta,
        credentialsConfigured: false,
        status: 'not_configured',
        statusDetail: 'Consultando variáveis de ambiente no servidor...',
      };
      if (testingProviderId === meta.id) {
        return {
          ...base,
          status: 'connecting',
          statusDetail: 'Testando conexão real com o provedor no servidor...',
        };
      }
      if (override) {
        return {
          ...base,
          status: override.status,
          statusDetail: override.detail,
        };
      }
      return base;
    });
  }, [transcriptionProviders, statusOverrides, testingProviderId]);

  const selectedProvider =
    mergedProviders.find((p) => p.id === selectedProviderId) ?? mergedProviders[0];

  const handleSelectProvider = (id: TranscriptionProviderId) => {
    setSelectedProviderId(id);
    const meta = getProviderMetadata(id);
    if (!meta.supportsAutoDetect) {
      setAutoDetectLanguage(false);
    }
  };

  const handleTestConnection = async () => {
    setError(null);
    const targetId = selectedProviderId;
    setTestingProviderId(targetId);

    try {
      const result = await testTranscriptionProviderConnection({
        providerId: targetId,
        language: 'pt-BR',
        autoDetectLanguage: selectedProvider.supportsAutoDetect ? autoDetectLanguage : false,
      });
      setLastTestResult(result);
      setStatusOverrides((prev) => ({
        ...prev,
        [targetId]: {
          status: result.status,
          detail: result.message,
        },
      }));
      if (result.ok) {
        onNotify(`Conexão validada com ${result.model}.`, 'success');
      } else {
        onNotify(result.message, result.status === 'quota_exceeded' ? 'info' : 'error');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao executar o teste real de conexão.';
      setError(msg);
      setStatusOverrides((prev) => ({
        ...prev,
        [targetId]: {
          status: 'unavailable',
          detail: msg,
        },
      }));
    } finally {
      setTestingProviderId(null);
    }
  };

  const mergedRecordedProviders: RecordedProviderStatusDTO[] = useMemo(() => {
    const serverMap = new Map(recordedProviders.map((p) => [p.id, p]));
    return RECORDED_PROVIDER_CATALOG.map((meta) => {
      const fromServer = serverMap.get(meta.id);
      const override = recordedOverrides[meta.id];
      const base: RecordedProviderStatusDTO = fromServer ?? {
        ...meta,
        credentialsConfigured: false,
        status: 'not_configured',
        statusDetail: 'Consultando variáveis de ambiente no servidor...',
      };
      if (testingRecordedId === meta.id) {
        return {
          ...base,
          status: 'connecting',
          statusDetail: 'Verificando disponibilidade real do modelo no servidor...',
        };
      }
      if (override) {
        return {
          ...base,
          status: override.status,
          statusDetail: override.detail,
        };
      }
      return base;
    });
  }, [recordedProviders, recordedOverrides, testingRecordedId]);

  const handleTestRecordedConnection = async () => {
    setError(null);
    const targetId = selectedRecordedId;
    setTestingRecordedId(targetId);
    try {
      const result = await testRecordedProviderConnection({ providerId: targetId });
      setLastRecordedTest(result);
      setRecordedOverrides((prev) => ({
        ...prev,
        [targetId]: { status: result.status, detail: result.message },
      }));
      if (result.ok) {
        onNotify(`Modelo de arquivos validado: ${result.model}.`, 'success');
      } else {
        onNotify(result.message, result.status === 'quota_exceeded' ? 'info' : 'error');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao testar provedor de arquivos.';
      setError(msg);
      setRecordedOverrides((prev) => ({
        ...prev,
        [targetId]: { status: 'unavailable', detail: msg },
      }));
    } finally {
      setTestingRecordedId(null);
    }
  };

  const handleRefreshServerStatuses = async () => {
    setRefreshingStatuses(true);
    setStatusOverrides({});
    setRecordedOverrides({});
    try {
      await onRefreshProviders();
    } finally {
      setRefreshingStatuses(false);
    }
  };

  const persistPreferences = async (overrides?: {
    providerId?: TranscriptionProviderId;
    autoDetect?: boolean;
    recordedId?: RecordedTranscriptionProviderId;
    recordedAuto?: boolean;
    model?: string;
    workspace?: string;
    autoCalendar?: boolean;
  }) => {
    setError(null);
    setSaving(true);
    try {
      const nextProviderId = overrides?.providerId ?? selectedProviderId;
      const meta = getProviderMetadata(nextProviderId);
      const nextAutoDetect = meta.supportsAutoDetect
        ? (overrides?.autoDetect ?? autoDetectLanguage)
        : false;

      const nextRecordedId = overrides?.recordedId ?? selectedRecordedId;
      const recordedMeta = getRecordedProviderMetadata(nextRecordedId);
      const nextRecordedAuto = recordedMeta.supportsAutoDetect
        ? (overrides?.recordedAuto ?? recordedAutoDetect)
        : false;

      await saveProviderSettings({
        preferredProvider: 'gemini_server',
        textModel: overrides?.model ?? textModel,
        transcriptionProvider: nextProviderId,
        transcriptionModel: meta.model,
        transcriptionLanguage: 'pt-BR',
        autoDetectLanguage: nextAutoDetect,
        recordedProvider: nextRecordedId,
        recordedModel: recordedMeta.model,
        recordedAutoDetectLanguage: nextRecordedAuto,
        calendarProvider: 'not_configured',
        defaultLanguage: 'pt-BR',
        workspaceName: (overrides?.workspace ?? workspaceName).trim() || 'Workspace principal',
        autoCreateCalendarEvent: overrides?.autoCalendar ?? autoCreateCalendarEvent,
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar preferências.');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await persistPreferences();
      onNotify('Preferências não sensíveis salvas no IndexedDB.', 'success');
    } catch {
      // erro já exibido no banner
    }
  };

  const handleRestoreDefaults = async () => {
    const def = DEFAULT_PROVIDER_SETTINGS;
    setSelectedProviderId(def.transcriptionProvider);
    setAutoDetectLanguage(def.autoDetectLanguage);
    setSelectedRecordedId(def.recordedProvider);
    setRecordedAutoDetect(def.recordedAutoDetectLanguage);
    setTextModel(def.textModel);
    setLastTestResult(null);
    setLastRecordedTest(null);
    try {
      await persistPreferences({
        providerId: def.transcriptionProvider,
        autoDetect: def.autoDetectLanguage,
        recordedId: def.recordedProvider,
        recordedAuto: def.recordedAutoDetectLanguage,
        model: def.textModel,
      });
      onNotify(
        'Padrão restaurado: gemini-3.5-transcribe-live (ao vivo) e gemini-3.5-transcribe (arquivos).',
        'info'
      );
    } catch {
      // erro já exibido no banner
    }
  };

  const handleResetDatabase = async () => {
    setConfirmReset(false);
    try {
      await resetAllLocalData();
      await onRefresh();
      onNotify('Todos os dados locais foram removidos.', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao limpar dados locais.');
    }
  };

  return (
    <div className="space-y-6 max-w-6xl">
      <div>
        <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
          Configurações
        </h1>
        <p className="mt-1 text-sm text-[#A1A6B5]">
          Gerencie provedores de IA e transcrição, preferências do workspace e dados locais.
        </p>
      </div>

      <div
        className="flex items-center gap-1 overflow-x-auto border-b border-[#252832] pb-px"
        role="tablist"
        aria-label="Seções de configurações"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ai-transcription'}
          onClick={() => setActiveTab('ai-transcription')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'ai-transcription'
              ? 'border-[#6366F1] text-[#F1F2F6]'
              : 'border-transparent text-[#A1A6B5] hover:text-[#F1F2F6]'
          }`}
        >
          IA e Transcrição
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'workspace-data'}
          onClick={() => setActiveTab('workspace-data')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'workspace-data'
              ? 'border-[#6366F1] text-[#F1F2F6]'
              : 'border-transparent text-[#A1A6B5] hover:text-[#F1F2F6]'
          }`}
        >
          Workspace e dados
        </button>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {activeTab === 'ai-transcription' && (
        <form onSubmit={handleSaveSubmit} className="space-y-6">
          {/* Seleção de provedor de transcrição */}
          <section className="rounded-xl border border-[#252832] bg-[#16181D] overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 border-b border-[#252832]">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">
                  Provedor de transcrição (Strategy)
                </h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Padrão inicial: Gemini gratuito (<span className="font-mono">gemini-3.5-transcribe-live</span>). Nenhuma cobrança ou troca automática de fornecedor ocorre.
                </p>
              </div>
              <button
                type="button"
                disabled={refreshingStatuses}
                onClick={() => void handleRefreshServerStatuses()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3 py-1.5 min-h-[36px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-50 whitespace-nowrap self-start sm:self-auto"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshingStatuses ? 'animate-spin' : ''}`} />
                <span>Atualizar status</span>
              </button>
            </div>

            <div className="divide-y divide-[#252832]" role="radiogroup" aria-label="Selecionar provedor de transcrição">
              {mergedProviders.map((provider) => {
                const isSelected = provider.id === selectedProviderId;
                return (
                  <label
                    key={provider.id}
                    className={`flex flex-col gap-2.5 px-5 py-4 cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#6366F1]/[0.08]' : 'hover:bg-[#1C1F26]/70'
                    }`}
                  >
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <input
                          type="radio"
                          name="transcription-provider"
                          value={provider.id}
                          checked={isSelected}
                          onChange={() => handleSelectProvider(provider.id)}
                          className="mt-1 h-4 w-4 accent-[#6366F1] shrink-0 cursor-pointer"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-sm font-semibold text-[#F1F2F6]">
                              {provider.displayName}
                            </span>
                            <span className="font-mono text-xs text-[#818CF8]">
                              {provider.model}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#A1A6B5]">
                            <span>{provider.modeLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>Idioma: {provider.primaryLanguage}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Detecção automática:{' '}
                              {provider.supportsAutoDetect ? 'suportada' : 'não suportada'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {provider.implemented ? 'Adaptador ativo' : 'Adaptador não testado'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="pl-7 md:pl-0 md:text-right shrink-0">
                        <span
                          className={`text-xs font-semibold whitespace-nowrap ${providerStatusColor(
                            provider.status
                          )}`}
                        >
                          {PROVIDER_STATUS_LABELS[provider.status]}
                        </span>
                        <p className="mt-0.5 font-mono text-[11px] text-[#707587] whitespace-nowrap">
                          {provider.requiredEnvVars.join(' + ')}
                        </p>
                      </div>
                    </div>

                    <div className="pl-7 space-y-1 text-xs text-[#707587] leading-relaxed">
                      <p>
                        <span className="text-[#A1A6B5]">Gratuidade:</span>{' '}
                        {provider.freeTierCondition}
                      </p>
                      <p>
                        <span className="text-[#A1A6B5]">Diagnóstico real:</span>{' '}
                        {provider.statusDetail}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </section>

          {/* Provedor de transcrição de arquivos gravados (IRecordedTranscriptionProvider) */}
          <section className="rounded-xl border border-[#252832] bg-[#16181D] overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 border-b border-[#252832]">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">
                  Provedor de arquivos gravados (IRecordedTranscriptionProvider)
                </h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Configurado separadamente do streaming ao vivo. Padrão:{' '}
                  <span className="font-mono">gemini-3.5-transcribe</span>.{' '}
                  {recordedLimits && (
                    <span className="font-mono tabular-nums">
                      FFmpeg:{' '}
                      {recordedLimits.ffmpegAvailable
                        ? `ativo (${recordedLimits.ffmpegVersion || 'ok'})`
                        : 'indisponível'}{' '}
                      · Máx. {recordedLimits.maxFileSizeMb} MB · Blocos de{' '}
                      {Math.round(recordedLimits.chunkDurationSec / 60)} min (sobreposição{' '}
                      {recordedLimits.chunkOverlapSec}s)
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                disabled={testingRecordedId !== null}
                onClick={() => void handleTestRecordedConnection()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/12 px-3 py-1.5 min-h-[36px] text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/22 disabled:opacity-50 whitespace-nowrap self-start sm:self-auto"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>
                  {testingRecordedId !== null ? 'Testando modelo...' : 'Testar provedor de arquivos'}
                </span>
              </button>
            </div>

            <div
              className="divide-y divide-[#252832]"
              role="radiogroup"
              aria-label="Selecionar provedor de transcrição de arquivos gravados"
            >
              {mergedRecordedProviders.map((provider) => {
                const isSelected = provider.id === selectedRecordedId;
                const caps = [
                  provider.capabilities.live ? 'Ao vivo' : null,
                  provider.capabilities.file ? 'Arquivo' : null,
                  provider.capabilities.diarization ? 'Diarização' : 'Sem diarização',
                  provider.capabilities.timestamps ? 'Timestamps (bloco)' : 'Sem timestamps',
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <label
                    key={provider.id}
                    className={`flex flex-col gap-2 px-5 py-4 cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#6366F1]/[0.08]' : 'hover:bg-[#1C1F26]/70'
                    }`}
                  >
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <input
                          type="radio"
                          name="recorded-provider"
                          value={provider.id}
                          checked={isSelected}
                          onChange={() => setSelectedRecordedId(provider.id)}
                          className="mt-1 h-4 w-4 accent-[#6366F1] shrink-0 cursor-pointer"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-sm font-semibold text-[#F1F2F6]">
                              {provider.displayName}
                            </span>
                            <span className="font-mono text-xs text-[#818CF8]">
                              {provider.model}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-[#A1A6B5]">
                            {provider.modeLabel} · {caps}
                          </p>
                        </div>
                      </div>
                      <div className="pl-7 md:pl-0 md:text-right shrink-0">
                        <span
                          className={`text-xs font-semibold whitespace-nowrap ${providerStatusColor(
                            provider.status
                          )}`}
                        >
                          {PROVIDER_STATUS_LABELS[provider.status]}
                        </span>
                        <p className="mt-0.5 font-mono text-[11px] text-[#707587] whitespace-nowrap">
                          {provider.requiredEnvVars.join(' + ')}
                        </p>
                      </div>
                    </div>
                    <div className="pl-7 space-y-1 text-xs text-[#707587] leading-relaxed">
                      <p>
                        <span className="text-[#A1A6B5]">Gratuidade:</span>{' '}
                        {provider.freeTierCondition}
                      </p>
                      <p>
                        <span className="text-[#A1A6B5]">Diagnóstico real:</span>{' '}
                        {provider.statusDetail}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="border-t border-[#252832] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 bg-[#13151A]/60">
              <label className="flex items-center gap-2.5 text-xs text-[#E4E6EE] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={recordedAutoDetect}
                  onChange={(e) => setRecordedAutoDetect(e.target.checked)}
                  className="h-4 w-4 rounded accent-[#6366F1]"
                />
                <span>
                  Ativar detecção automática de idioma em gravações importadas (padrão: pt-BR)
                </span>
              </label>
            </div>
          </section>

          {lastRecordedTest && (
            <section
              aria-live="polite"
              className={`rounded-xl border px-5 py-4 text-sm space-y-1.5 ${
                lastRecordedTest.ok
                  ? 'border-[#34D399]/35 bg-[#34D399]/[0.07]'
                  : lastRecordedTest.status === 'quota_exceeded'
                    ? 'border-[#FBBF24]/35 bg-[#FBBF24]/[0.07]'
                    : 'border-[#F87171]/35 bg-[#F87171]/[0.07]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-[#F1F2F6]">
                  Teste de arquivos gravados ·{' '}
                  <span className="font-mono text-xs">{lastRecordedTest.model}</span>
                </p>
                <span
                  className={`text-xs font-semibold ${providerStatusColor(
                    lastRecordedTest.status
                  )}`}
                >
                  {PROVIDER_STATUS_LABELS[lastRecordedTest.status]}
                </span>
              </div>
              <p className="text-sm text-[#E4E6EE] leading-relaxed">{lastRecordedTest.message}</p>
              <p className="text-xs text-[#A1A6B5] font-mono tabular-nums">
                Testado em {formatDateTimePtBr(lastRecordedTest.testedAt)}
                {lastRecordedTest.latencyMs !== null
                  ? ` · Latência: ${lastRecordedTest.latencyMs} ms`
                  : ''}
                {lastRecordedTest.protocol ? ` · ${lastRecordedTest.protocol}` : ''}
              </p>
            </section>
          )}

          {/* Parâmetros de idioma + Modelo Gemini para atas (JSON Schema) */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
            <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">Idioma da transcrição</h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Configuração aplicada ao provedor selecionado ({selectedProvider.model}).
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#A1A6B5]">Idioma padrão</label>
                <input
                  type="text"
                  value="Português do Brasil (pt-BR)"
                  disabled
                  className="w-full rounded-lg border border-[#252832] bg-[#13151A]/70 px-3 py-2 text-sm text-[#A1A6B5]"
                />
              </div>

              <label
                className={`flex items-start gap-2.5 text-sm select-none ${
                  selectedProvider.supportsAutoDetect
                    ? 'text-[#E4E6EE] cursor-pointer'
                    : 'text-[#707587] cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!selectedProvider.supportsAutoDetect}
                  checked={selectedProvider.supportsAutoDetect && autoDetectLanguage}
                  onChange={(e) => setAutoDetectLanguage(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-[#6366F1]"
                />
                <span>
                  <span className="block font-medium">Ativar detecção automática de idioma</span>
                  <span className="block text-xs text-[#707587] mt-0.5">
                    {selectedProvider.supportsAutoDetect
                      ? 'Quando desativada, força pt-BR. Quando ativada, envia lista de idiomas vazia para detecção automática.'
                      : 'Este provedor não suporta detecção automática nesta configuração.'}
                  </span>
                </span>
              </label>
            </div>

            <div className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">
                  Geração de ata e Chat com IA
                </h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Atas são sempre estruturadas por um modelo Gemini de texto com suporte a JSON Schema.
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="minutes-model" className="block text-xs font-medium text-[#A1A6B5]">
                  Modelo Gemini de texto (JSON Schema)
                </label>
                <select
                  id="minutes-model"
                  value={textModel}
                  onChange={(e) => setTextModel(e.target.value)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 font-mono text-xs text-[#F1F2F6] focus:border-[#6366F1]"
                >
                  {allowedTextModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>

              <p className="text-xs text-[#707587] leading-relaxed">
                Status do proxy de texto no servidor:{' '}
                <span
                  className={`font-medium ${
                    capabilities?.aiConfigured ? 'text-[#34D399]' : 'text-[#A1A6B5]'
                  }`}
                >
                  {capabilities?.aiConfigured ? 'Pronto (GEMINI_API_KEY ativa)' : 'Não configurado'}
                </span>
                . Nenhum número de consumo é exibido pois a API não retorna faturamento em tempo real aqui.
              </p>
            </div>
          </section>

          {/* Resultado do último teste real */}
          {lastTestResult && (
            <section
              aria-live="polite"
              className={`rounded-xl border px-5 py-4 text-sm space-y-1.5 ${
                lastTestResult.ok
                  ? 'border-[#34D399]/35 bg-[#34D399]/[0.07]'
                  : lastTestResult.status === 'quota_exceeded'
                    ? 'border-[#FBBF24]/35 bg-[#FBBF24]/[0.07]'
                    : 'border-[#F87171]/35 bg-[#F87171]/[0.07]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-[#F1F2F6]">
                  Resultado do teste real ·{' '}
                  <span className="font-mono text-xs">{lastTestResult.model}</span>
                </p>
                <span
                  className={`text-xs font-semibold ${providerStatusColor(lastTestResult.status)}`}
                >
                  {PROVIDER_STATUS_LABELS[lastTestResult.status]}
                </span>
              </div>
              <p className="text-sm text-[#E4E6EE] leading-relaxed">{lastTestResult.message}</p>
              <p className="text-xs text-[#A1A6B5] font-mono tabular-nums">
                Testado em {formatDateTimePtBr(lastTestResult.testedAt)}
                {lastTestResult.latencyMs !== null ? ` · Handshake: ${lastTestResult.latencyMs} ms` : ''}
                {lastTestResult.protocol ? ` · ${lastTestResult.protocol}` : ''}
              </p>
            </section>
          )}

          {/* Barra de ações */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#252832] bg-[#16181D] px-5 py-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={testingProviderId !== null}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-2 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/12 px-4 py-2 min-h-[40px] text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/22 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>
                  {testingProviderId !== null ? 'Testando conexão...' : 'Testar conexão'}
                </span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => void handleRestoreDefaults()}
                className="inline-flex items-center gap-2 rounded-lg border border-[#323746] bg-[#1C1F26] px-4 py-2 min-h-[40px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restaurar padrão</span>
              </button>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-[#6366F1] px-5 py-2 min-h-[40px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Salvando...' : 'Salvar preferências'}</span>
            </button>
          </div>

          {/* Segurança de segredos e servidores próprios */}
          <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-2.5">
            <div className="flex items-center gap-2 text-[#F1F2F6]">
              <ShieldCheck className="h-4 w-4 text-[#818CF8]" />
              <h2 className="text-sm font-semibold">Segredos no servidor e servidores próprios</h2>
            </div>
            <p className="text-xs text-[#A1A6B5] leading-relaxed">
              Por segurança, nenhuma chave de API ou token é inserido ou gravado no navegador. Configure
              <span className="font-mono text-[#E4E6EE]"> GEMINI_API_KEY</span>,
              <span className="font-mono text-[#E4E6EE]"> ASSEMBLYAI_API_KEY</span> ou
              <span className="font-mono text-[#E4E6EE]"> GROQ_API_KEY</span> exclusivamente nas variáveis
              de ambiente do servidor. Para servidores próprios, defina
              <span className="font-mono text-[#E4E6EE]"> NEMOTRON_ASR_URL</span> +
              <span className="font-mono text-[#E4E6EE]"> NEMOTRON_ASR_TOKEN</span> ou
              <span className="font-mono text-[#E4E6EE]"> FASTER_WHISPER_URL</span> +
              <span className="font-mono text-[#E4E6EE]"> FASTER_WHISPER_TOKEN</span> no servidor.
              Apenas preferências não sensíveis são persistidas no IndexedDB.
            </p>
          </section>
        </form>
      )}

      {activeTab === 'workspace-data' && (
        <div className="space-y-6 max-w-4xl">
          <form
            onSubmit={handleSaveSubmit}
            className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-5"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">
                  Preferências gerais do workspace
                </h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Última atualização:{' '}
                  <span className="font-mono tabular-nums">
                    {snapshot.providerSettings.updatedAt === new Date(0).toISOString()
                      ? 'Padrão inicial'
                      : formatDateTimePtBr(snapshot.providerSettings.updatedAt)}
                  </span>
                </p>
              </div>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[38px] text-xs font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{saving ? 'Salvando...' : 'Salvar'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="ws-name" className="block text-xs font-medium text-[#A1A6B5]">
                  Nome do workspace
                </label>
                <input
                  id="ws-name"
                  type="text"
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] focus:border-[#6366F1]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#A1A6B5]">
                  Gravação de áudio bruto no navegador
                </label>
                <input
                  type="text"
                  value="Desabilitada (apenas streaming transitório em memória)"
                  disabled
                  className="w-full rounded-lg border border-[#252832] bg-[#13151A]/60 px-3 py-2 text-xs text-[#707587]"
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-sm text-[#A1A6B5] cursor-pointer">
              <input
                type="checkbox"
                checked={autoCreateCalendarEvent}
                onChange={(e) => setAutoCreateCalendarEvent(e.target.checked)}
                className="h-4 w-4 rounded accent-[#6366F1]"
              />
              <span>
                Marcar por padrão a criação de evento na Agenda ao cadastrar uma nova reunião
              </span>
            </label>
          </form>

          <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-[#F1F2F6]">Dados locais (IndexedDB)</h2>
              <p className="mt-0.5 text-xs text-[#707587] font-mono tabular-nums">
                {snapshot.meetings.length} reuniões · {snapshot.participants.length} participantes ·{' '}
                {snapshot.transcriptSegments.length} segmentos · {snapshot.actionItems.length} ações
                · {snapshot.calendarEvents.length} eventos · {snapshot.recordingFiles.length}{' '}
                metadados de arquivo
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  exportSnapshotAsJson(snapshot);
                  onNotify('Backup JSON exportado.', 'success');
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-[#323746] bg-[#1C1F26] px-4 py-2 min-h-[40px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] transition-colors whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Exportar backup JSON</span>
              </button>

              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-2 min-h-[40px] text-xs font-medium text-[#FECACA] hover:bg-[#F87171]/20 transition-colors whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Limpar todos os dados locais</span>
              </button>
            </div>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={confirmReset}
        title="Limpar todo o banco de dados local?"
        description="Esta ação apaga permanentemente todas as reuniões, participantes, metadados de arquivos, transcrições, atas, planos de ação, eventos da agenda e preferências armazenados no IndexedDB deste navegador."
        confirmLabel="Apagar tudo"
        destructive
        onConfirm={() => void handleResetDatabase()}
        onCancel={() => setConfirmReset(false)}
      />
    </div>
  );
}
