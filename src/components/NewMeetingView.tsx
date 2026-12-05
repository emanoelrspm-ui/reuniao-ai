import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  FileAudio,
  MapPin,
  Plus,
  Save,
  Trash2,
  UserPlus,
  Video,
} from 'lucide-react';
import {
  type MeetingImportStatus,
  type MeetingModality,
  type MeetingStatus,
  type ProviderSettings,
  type RecordingFile,
  type TranscriptSegment,
} from '../models/entities';
import type {
  RecordedProviderStatusDTO,
  RecordedRuntimeLimitsDTO,
  TranscriptionProviderStatusDTO,
} from '../models/transcription';
import {
  generateId,
  toLocalDateTimeInputValue,
} from '../models/formatters';
import {
  createMeetingBundle,
  saveRetainedAudioBlob,
} from '../services/repositories';
import {
  LiveTranscriptionPanel,
  type PanelTranscriptSegment,
} from './LiveTranscriptionPanel';
import {
  RecordedImportPanel,
  type RecordedImportChangePayload,
} from './RecordedImportPanel';
import { ErrorBanner } from './SharedUI';

interface DraftParticipant {
  id: string;
  name: string;
  email: string;
  role: string;
  isOrganizer: boolean;
}

interface NewMeetingViewProps {
  settings: ProviderSettings;
  transcriptionProviders: TranscriptionProviderStatusDTO[];
  recordedProviders: RecordedProviderStatusDTO[];
  recordedLimits: RecordedRuntimeLimitsDTO | null;
  onOpenSettings: () => void;
  onSaved: (meetingId: string, title: string) => Promise<void>;
}

const MODALITY_OPTIONS: Array<{
  id: MeetingModality;
  label: string;
  description: string;
  icon: typeof MapPin;
}> = [
  {
    id: 'in_person',
    label: 'Presencial',
    description: 'Sala física, escritório ou visita técnica.',
    icon: MapPin,
  },
  {
    id: 'online',
    label: 'Online',
    description: 'Videoconferência com microfone e/ou aba compartilhada.',
    icon: Video,
  },
  {
    id: 'recording_import',
    label: 'Importar gravação',
    description: 'MP3, WAV, M4A, OGG/OPUS, MP4 ou WEBM (sem microfone).',
    icon: FileAudio,
  },
];

export function NewMeetingView({
  settings,
  transcriptionProviders,
  recordedProviders,
  recordedLimits,
  onOpenSettings,
  onSaved,
}: NewMeetingViewProps) {
  const draftMeetingIdRef = useRef<string>(generateId());
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [modality, setModality] = useState<MeetingModality>('online');
  const [scheduledAt, setScheduledAt] = useState(() => toLocalDateTimeInputValue(new Date()));
  const [locationOrLink, setLocationOrLink] = useState('');
  const [notes, setNotes] = useState('');
  const [createCalendarEvent, setCreateCalendarEvent] = useState(
    settings.autoCreateCalendarEvent
  );

  // Pauta
  const [agendaInput, setAgendaInput] = useState('');
  const [agendaItems, setAgendaItems] = useState<string[]>([]);

  // Participantes
  const [participants, setParticipants] = useState<DraftParticipant[]>([]);
  const [pName, setPName] = useState('');
  const [pEmail, setPEmail] = useState('');
  const [pRole, setPRole] = useState('');
  const [pOrganizer, setPOrganizer] = useState(false);

  // Importação de gravações (Etapa 03B — modalidade independente)
  const [recordedFiles, setRecordedFiles] = useState<RecordingFile[]>([]);
  const [retainedBlobs, setRetainedBlobs] = useState<
    RecordedImportChangePayload['retainedBlobs']
  >([]);
  const [importStatus, setImportStatus] = useState<MeetingImportStatus>('none');
  const [importedDurationSec, setImportedDurationSec] = useState(0);
  const [isImportingFiles, setIsImportingFiles] = useState(false);
  const [recordedSegments, setRecordedSegments] = useState<TranscriptSegment[]>([]);

  // Estado da sessão ao vivo e segmentos manuais/streaming
  const [sessionStatus, setSessionStatus] = useState<MeetingStatus>('draft');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [segments, setSegments] = useState<PanelTranscriptSegment[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (sessionStatus !== 'in_progress') return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sessionStatus]);

  const handleAddAgendaItem = () => {
    const trimmed = agendaInput.trim();
    if (!trimmed) return;
    setAgendaItems((prev) => [...prev, trimmed]);
    setAgendaInput('');
  };

  const handleRemoveAgendaItem = (index: number) => {
    setAgendaItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddParticipant = () => {
    const trimmedName = pName.trim();
    if (!trimmedName) {
      setFormError('Informe o nome do participante antes de adicionar.');
      return;
    }
    setFormError(null);
    setParticipants((prev) => [
      ...prev,
      {
        id: generateId(),
        name: trimmedName,
        email: pEmail.trim(),
        role: pRole.trim(),
        isOrganizer: pOrganizer,
      },
    ]);
    setPName('');
    setPEmail('');
    setPRole('');
    setPOrganizer(false);
  };

  const handleRemoveParticipant = (id: string) => {
    setParticipants((prev) => prev.filter((p) => p.id !== id));
  };

  const handleRecordedStateChange = useCallback((payload: RecordedImportChangePayload) => {
    setRecordedFiles(payload.files);
    setRetainedBlobs(payload.retainedBlobs);
    setImportStatus(payload.importStatus);
    setImportedDurationSec(payload.totalDurationSeconds);
  }, []);

  const handleUpsertRecordedSegment = useCallback((segment: TranscriptSegment) => {
    setRecordedSegments((prev) => {
      const idx = prev.findIndex((item) => item.id === segment.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = segment;
        return next;
      }
      return [...prev, segment];
    });
  }, []);

  const handleUpdateRecordedSegment = useCallback(
    (id: string, updates: { text?: string; speakerLabel?: string }) => {
      setRecordedSegments((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                ...(updates.text !== undefined ? { text: updates.text } : {}),
                ...(updates.speakerLabel !== undefined
                  ? { speakerLabel: updates.speakerLabel }
                  : {}),
                updatedAt: new Date().toISOString(),
              }
            : item
        )
      );
    },
    []
  );

  const handleDeleteRecordedSegment = useCallback((id: string) => {
    setRecordedSegments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isImportingFiles) {
      setFormError(
        'Aguarde a conclusão ou cancele os envios pendentes antes de salvar a reunião.'
      );
      return;
    }
    if (!title.trim()) {
      setFormError('O título da reunião é obrigatório.');
      return;
    }

    const parsedDate = new Date(scheduledAt);
    if (Number.isNaN(parsedDate.getTime())) {
      setFormError('Informe uma data e hora válidas.');
      return;
    }

    setFormError(null);
    setSubmitting(true);

    try {
      const pendingAgenda = agendaInput.trim()
        ? [...agendaItems, agendaInput.trim()]
        : agendaItems;

      const isImportMode = modality === 'recording_import';
      const combinedSegments = isImportMode
        ? recordedSegments
        : [...segments, ...recordedSegments];

      const effectiveStatus: MeetingStatus =
        isImportMode && (importStatus === 'completed' || importStatus === 'partial')
          ? 'completed'
          : sessionStatus;

      const effectiveDuration =
        isImportMode && importedDurationSec > 0 ? importedDurationSec : elapsedSeconds;

      const created = await createMeetingBundle({
        meeting: {
          id: draftMeetingIdRef.current,
          title: title.trim(),
          objective: objective.trim(),
          agendaItems: pendingAgenda,
          modality,
          scheduledAt: parsedDate.toISOString(),
          locationOrLink: locationOrLink.trim(),
          status: effectiveStatus,
          importStatus: recordedFiles.length > 0 ? importStatus : 'none',
          elapsedSeconds: effectiveDuration,
          notes: notes.trim(),
        },
        participants,
        recordingFiles: recordedFiles,
        transcriptSegments: combinedSegments,
        createCalendarEvent,
      });

      // Persiste cópia local de áudio bruto SOMENTE para arquivos em que o usuário marcou opt-in explícito.
      for (const item of retainedBlobs) {
        await saveRetainedAudioBlob({
          id: item.id,
          meetingId: created.id,
          fileName: item.fileName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          blob: item.blob,
        });
      }

      await onSaved(created.id, created.title);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Não foi possível salvar a reunião no banco local.';
      setFormError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const locationLabel =
    modality === 'in_person'
      ? 'Local / Sala'
      : modality === 'online'
        ? 'Link da videoconferência'
        : 'Origem ou referência da gravação';

  const locationPlaceholder =
    modality === 'in_person'
      ? 'Ex.: Sala de reuniões 3, andar 5'
      : modality === 'online'
        ? 'https://meet.google.com/...'
        : 'Ex.: Gravação enviada pela equipe de produto';

  return (
    <form onSubmit={handleSubmit} className="space-y-8 max-w-6xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#F1F2F6]">
            Nova reunião
          </h1>
          <p className="mt-1 text-sm text-[#A1A6B5]">
            Cadastre os detalhes, participantes, metadados de gravação e conduza a transcrição com consentimento.
          </p>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#6366F1] px-5 py-2.5 min-h-[42px] text-sm font-medium text-white hover:bg-[#5255E5] disabled:opacity-50 transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <Save className="h-4 w-4" />
          <span>{submitting ? 'Salvando...' : 'Salvar reunião'}</span>
        </button>
      </div>

      {formError && <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Coluna principal de cadastro */}
        <div className="xl:col-span-7 space-y-6">
          {/* Modalidade */}
          <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-[#F1F2F6]">Modalidade</h2>
              <p className="mt-0.5 text-xs text-[#707587]">
                Selecione como esta reunião acontece ou será registrada.
              </p>
            </div>
            <div
              className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              role="radiogroup"
              aria-label="Modalidade da reunião"
            >
              {MODALITY_OPTIONS.map((option) => {
                const Icon = option.icon;
                const selected = modality === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setModality(option.id)}
                    className={`flex flex-col items-start rounded-lg border p-3.5 text-left transition-colors duration-150 ${
                      selected
                        ? 'border-[#6366F1] bg-[#6366F1]/12 text-[#F1F2F6]'
                        : 'border-[#2B2F3C] bg-[#13151A] text-[#A1A6B5] hover:border-[#3A4052] hover:text-[#F1F2F6]'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 mb-2 ${selected ? 'text-[#818CF8]' : 'text-[#707587]'}`}
                    />
                    <span className="text-sm font-medium">{option.label}</span>
                    <span className="mt-1 text-xs text-[#707587] leading-snug">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Informações básicas */}
          <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <h2 className="text-base font-semibold text-[#F1F2F6]">Dados da reunião</h2>

            <div className="space-y-1.5">
              <label htmlFor="meeting-title" className="block text-xs font-medium text-[#A1A6B5]">
                Título *
              </label>
              <input
                id="meeting-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Alinhamento semanal de produto"
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] transition-colors"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="meeting-objective"
                className="block text-xs font-medium text-[#A1A6B5]"
              >
                Objetivo
              </label>
              <textarea
                id="meeting-objective"
                rows={2}
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="Descreva o propósito principal e o resultado esperado."
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] transition-colors resize-y"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="meeting-date" className="block text-xs font-medium text-[#A1A6B5]">
                  Data e hora *
                </label>
                <input
                  id="meeting-date"
                  type="datetime-local"
                  required
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 font-mono text-xs tabular-nums text-[#F1F2F6] focus:border-[#6366F1] transition-colors"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="meeting-location"
                  className="block text-xs font-medium text-[#A1A6B5]"
                >
                  {locationLabel}
                </label>
                <input
                  id="meeting-location"
                  type="text"
                  value={locationOrLink}
                  onChange={(e) => setLocationOrLink(e.target.value)}
                  placeholder={locationPlaceholder}
                  className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] transition-colors"
                />
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label htmlFor="agenda-input" className="block text-xs font-medium text-[#A1A6B5]">
                Pauta (tópicos)
              </label>
              <div className="flex gap-2">
                <input
                  id="agenda-input"
                  type="text"
                  value={agendaInput}
                  onChange={(e) => setAgendaInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddAgendaItem();
                    }
                  }}
                  placeholder="Adicionar tópico e pressionar Enter"
                  className="flex-1 rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] transition-colors"
                />
                <button
                  type="button"
                  onClick={handleAddAgendaItem}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3.5 py-2 min-h-[40px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Adicionar</span>
                </button>
              </div>

              {agendaItems.length > 0 && (
                <ol className="mt-2 divide-y divide-[#252832] border-t border-[#252832]">
                  {agendaItems.map((item, idx) => (
                    <li
                      key={`${item}-${idx}`}
                      className="flex items-center justify-between gap-3 py-2 text-sm"
                    >
                      <span className="text-[#E4E6EE] min-w-0 break-words">
                        <span className="font-mono text-xs text-[#707587] mr-2 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {item}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveAgendaItem(idx)}
                        aria-label={`Remover tópico ${item}`}
                        className="p-1.5 text-[#707587] hover:text-[#F87171] transition-colors shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="meeting-notes" className="block text-xs font-medium text-[#A1A6B5]">
                Notas iniciais
              </label>
              <textarea
                id="meeting-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Observações de preparo, links de apoio ou contexto adicional."
                className="w-full rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3.5 py-2.5 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1] transition-colors resize-y"
              />
            </div>

            <label className="flex items-center gap-2.5 pt-1 text-sm text-[#A1A6B5] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={createCalendarEvent}
                onChange={(e) => setCreateCalendarEvent(e.target.checked)}
                className="h-4 w-4 rounded border-[#323746] bg-[#13151A] accent-[#6366F1]"
              />
              <span>Criar evento correspondente na Agenda local (duração padrão de 1h)</span>
            </label>
          </section>

          {/* Participantes */}
          <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">Participantes</h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Informe manualmente as pessoas envolvidas (nomes nunca são atribuídos automaticamente na transcrição).
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-[#707587]">
                {participants.length} {participants.length === 1 ? 'pessoa' : 'pessoas'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                value={pName}
                onChange={(e) => setPName(e.target.value)}
                placeholder="Nome completo"
                aria-label="Nome do participante"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
              />
              <input
                type="email"
                value={pEmail}
                onChange={(e) => setPEmail(e.target.value)}
                placeholder="E-mail (opcional)"
                aria-label="E-mail do participante"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
              />
              <input
                type="text"
                value={pRole}
                onChange={(e) => setPRole(e.target.value)}
                placeholder="Cargo ou papel (opcional)"
                aria-label="Cargo do participante"
                className="rounded-lg border border-[#2B2F3C] bg-[#13151A] px-3 py-2 text-sm text-[#F1F2F6] placeholder:text-[#5B6070] focus:border-[#6366F1]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-[#A1A6B5] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={pOrganizer}
                  onChange={(e) => setPOrganizer(e.target.checked)}
                  className="h-4 w-4 rounded border-[#323746] bg-[#13151A] accent-[#6366F1]"
                />
                <span>Marcar como organizador</span>
              </label>

              <button
                type="button"
                onClick={handleAddParticipant}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#323746] bg-[#1C1F26] px-3.5 py-2 min-h-[38px] text-xs font-medium text-[#F1F2F6] hover:bg-[#252934] transition-colors whitespace-nowrap"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>Adicionar participante</span>
              </button>
            </div>

            {participants.length === 0 ? (
              <p className="border-t border-[#252832] pt-3 text-xs text-[#707587]">
                Nenhum participante informado ainda.
              </p>
            ) : (
              <ul className="divide-y divide-[#252832] border-t border-[#252832]">
                {participants.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-[#F1F2F6] truncate">{p.name}</p>
                      <p className="text-xs text-[#707587] truncate">
                        {[p.role, p.email, p.isOrganizer ? 'Organizador' : '']
                          .filter(Boolean)
                          .join(' · ') || 'Sem informações adicionais'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveParticipant(p.id)}
                      aria-label={`Remover participante ${p.name}`}
                      className="p-1.5 text-[#707587] hover:text-[#F87171] transition-colors shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Importação de gravações (exibida em destaque quando modalidade = recording_import) */}
          {modality === 'recording_import' && (
            <RecordedImportPanel
              meetingId={draftMeetingIdRef.current}
              meetingTitle={title}
              settings={settings}
              recordedProviders={recordedProviders}
              recordedLimits={recordedLimits}
              segments={recordedSegments}
              onUpsertSegment={handleUpsertRecordedSegment}
              onUpdateSegment={handleUpdateRecordedSegment}
              onDeleteSegment={handleDeleteRecordedSegment}
              onStateChange={handleRecordedStateChange}
              onOpenSettings={onOpenSettings}
              onProcessingChange={setIsImportingFiles}
            />
          )}
        </div>

        {/* Coluna lateral: na modalidade importação, NÃO monta captura de microfone */}
        <div className="xl:col-span-5 xl:sticky xl:top-24">
          {modality === 'recording_import' ? (
            <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-[#F1F2F6]">
                  Resumo da importação
                </h2>
                <p className="mt-0.5 text-xs text-[#707587]">
                  Nesta modalidade nenhum acesso ao microfone ou captura de tela é solicitado.
                </p>
              </div>
              <dl className="divide-y divide-[#252832] border-t border-b border-[#252832] text-xs">
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#707587]">Arquivos na fila</dt>
                  <dd className="font-mono tabular-nums text-[#F1F2F6]">{recordedFiles.length}</dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#707587]">Segmentos consolidados</dt>
                  <dd className="font-mono tabular-nums text-[#F1F2F6]">
                    {recordedSegments.length}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#707587]">Retenção local (opt-in)</dt>
                  <dd className="font-mono tabular-nums text-[#A1A6B5]">
                    {retainedBlobs.length}{' '}
                    {retainedBlobs.length === 1 ? 'arquivo' : 'arquivos'}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#707587]">Provedor de arquivos</dt>
                  <dd className="font-mono text-[#818CF8]">{settings.recordedModel}</dd>
                </div>
              </dl>
              <p className="text-xs text-[#A1A6B5] leading-relaxed">
                Após concluir a transcrição (ou mesmo em importação parcial), clique em{' '}
                <strong className="text-[#F1F2F6]">Salvar reunião</strong> para reutilizar os segmentos na geração de ata, Histórico, Plano de ação e Chat com IA.
              </p>
              <p className="text-[11px] text-[#707587] leading-relaxed">
                Dica: decisões, prazos e tarefas sugeridos por IA devem sempre ser revisados e aprovados manualmente antes de serem tratados como finais.
              </p>
            </section>
          ) : (
            <section className="rounded-xl border border-[#252832] bg-[#16181D] p-5">
              <LiveTranscriptionPanel
                meetingId={draftMeetingIdRef.current}
                settings={settings}
                transcriptionProviders={transcriptionProviders}
                participants={participants.map((p) => ({ id: p.id, name: p.name }))}
                sessionStatus={sessionStatus}
                elapsedSeconds={elapsedSeconds}
                segments={segments}
                onSessionStatusChange={(next) => setSessionStatus(next)}
                onResetTimer={() => setElapsedSeconds(0)}
                onAddFinalSegment={(seg) => setSegments((prev) => [...prev, seg])}
                onUpdateSegment={(id, updates) =>
                  setSegments((prev) =>
                    prev.map((item) => (item.id === id ? { ...item, ...updates } : item))
                  )
                }
                onDeleteSegment={(id) =>
                  setSegments((prev) => prev.filter((item) => item.id !== id))
                }
                onOpenSettings={onOpenSettings}
                compact
              />
            </section>
          )}
        </div>
      </div>
    </form>
  );
}
