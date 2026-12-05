import type {
  ITranscriptionProvider,
  NormalizedTranscriptSegment,
  ProviderRealStatus,
  TranscriptGap,
  TranscriptionProviderError,
  TranscriptionSessionConfig,
} from '../../models/transcription';
import { generateId } from '../../models/formatters';

interface ServerWsMessage {
  type: 'ready' | 'transcript' | 'status' | 'error' | 'closed' | 'finalizing';
  status?: 'partial' | 'final';
  text?: string;
  startMs?: number;
  endMs?: number;
  speakerId?: string;
  providerStatus?: ProviderRealStatus;
  detail?: string;
  code?: TranscriptionProviderError['code'];
  message?: string;
}

const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_DELAYS_MS = [1500, 3000, 6000];
const STOP_WAIT_TIMEOUT_MS = 3200;

/**
 * Implementação Strategy real para Gemini Live Transcription (`gemini-3.5-transcribe-live`).
 * - Conecta via WebSocket seguro do servidor (`/ws/transcription`).
 * - Suporta pausa (interrompe envio de áudio), finalização graciosa aguardando últimos finais,
 *   e reconexão automática com sinalização de lacunas (sem trocar de provedor).
 */
export class GeminiLiveTranscriptionProvider implements ITranscriptionProvider {
  readonly id = 'gemini_live' as const;
  readonly model = 'gemini-3.5-transcribe-live';
  readonly implemented = true;

  private ws: WebSocket | null = null;
  private activeConfig: TranscriptionSessionConfig | null = null;
  private paused = false;
  private manualStop = false;
  private fatalError = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private activeDisconnectGap: TranscriptGap | null = null;

  private activePartialId: string | null = null;
  private lastFinalText = '';
  private lastFinalAt = 0;

  private stopResolver: (() => void) | null = null;

  private resultListeners = new Set<(segment: NormalizedTranscriptSegment) => void>();
  private errorListeners = new Set<(error: TranscriptionProviderError) => void>();
  private statusListeners = new Set<(status: ProviderRealStatus, detail?: string) => void>();
  private gapListeners = new Set<(gap: TranscriptGap) => void>();

  private emitStatus(status: ProviderRealStatus, detail?: string) {
    for (const cb of this.statusListeners) cb(status, detail);
  }

  private emitError(code: TranscriptionProviderError['code'], message: string) {
    const err: TranscriptionProviderError = { code, message, provider: this.id };
    for (const cb of this.errorListeners) cb(err);
  }

  private emitResult(segment: NormalizedTranscriptSegment) {
    for (const cb of this.resultListeners) cb(segment);
  }

  private emitGap(gap: TranscriptGap) {
    for (const cb of this.gapListeners) cb(gap);
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private openSocket(config: TranscriptionSessionConfig, isReconnect: boolean): Promise<void> {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/transcription`;

    this.emitStatus(
      'connecting',
      isReconnect
        ? `Reconectando sessão Gemini Live (tentativa ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`
        : 'Abrindo sessão Gemini Live API via servidor...'
    );

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const timeoutId = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          const msg = 'Tempo esgotado ao conectar na sessão Gemini Live.';
          this.emitStatus('unavailable', msg);
          reject(new Error(msg));
        }
      }, 15000);

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'start',
            provider: this.id,
            meetingId: config.meetingId,
            language: config.language,
            autoDetectLanguage: config.autoDetectLanguage,
          })
        );
      };

      ws.onmessage = (event) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === 'ready') {
          if (!settled) {
            settled = true;
            window.clearTimeout(timeoutId);
            this.reconnectAttempts = 0;

            if (this.activeDisconnectGap) {
              this.emitGap({
                ...this.activeDisconnectGap,
                endedAt: new Date().toISOString(),
                message: 'Conexão restabelecida. Pode haver lacuna de áudio no intervalo.',
              });
              this.activeDisconnectGap = null;
            }

            if (this.paused) {
              ws.send(JSON.stringify({ type: 'pause' }));
            }

            this.emitStatus(
              'ready',
              msg.detail || 'Sessão ativa (gemini-3.5-transcribe-live).'
            );
            resolve();
          }
          return;
        }

        if (msg.type === 'status' && msg.providerStatus) {
          this.emitStatus(msg.providerStatus, msg.detail);
          return;
        }

        if (msg.type === 'transcript' && typeof msg.text === 'string' && msg.text.trim()) {
          const cleanText = msg.text.trim();
          const segStatus = msg.status === 'partial' ? 'partial' : 'final';

          // Evita duplicação imediata do mesmo texto final dentro de 1.5s
          if (segStatus === 'final') {
            const now = Date.now();
            if (cleanText === this.lastFinalText && now - this.lastFinalAt < 1500) {
              this.activePartialId = null;
              return;
            }
            this.lastFinalText = cleanText;
            this.lastFinalAt = now;
          }

          let id: string;
          if (segStatus === 'partial') {
            if (!this.activePartialId) {
              this.activePartialId = generateId();
            }
            id = this.activePartialId;
          } else {
            id = this.activePartialId ?? generateId();
            this.activePartialId = null;
          }

          // Nunca inventamos startMs, endMs ou speakerId.
          const normalized: NormalizedTranscriptSegment = {
            id,
            meetingId: config.meetingId,
            text: cleanText,
            status: segStatus,
            provider: this.id,
            ...(typeof msg.startMs === 'number' ? { startMs: msg.startMs } : {}),
            ...(typeof msg.endMs === 'number' ? { endMs: msg.endMs } : {}),
            ...(typeof msg.speakerId === 'string' && msg.speakerId.trim()
              ? { speakerId: msg.speakerId.trim() }
              : {}),
          };

          this.emitResult(normalized);
          return;
        }

        if (msg.type === 'closed') {
          if (this.stopResolver) {
            const done = this.stopResolver;
            this.stopResolver = null;
            done();
          }
          return;
        }

        if (msg.type === 'error') {
          const code = msg.code ?? 'unavailable';
          const text = msg.message || 'Erro na sessão de transcrição Gemini Live.';

          if (code === 'quota_exceeded' || code === 'not_configured') {
            this.fatalError = true;
            this.emitStatus(code, text);
            if (code === 'quota_exceeded') {
              this.emitGap({
                id: generateId(),
                reason: 'quota_exceeded',
                startedAt: new Date().toISOString(),
                message: 'Cota esgotada no provedor Gemini. Segmentos finais anteriores foram preservados.',
              });
            }
          } else if (code === 'unavailable') {
            this.emitStatus('unavailable', text);
          }

          this.emitError(code, text);

          if (!settled) {
            settled = true;
            window.clearTimeout(timeoutId);
            reject(new Error(text));
          }
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          reject(new Error('Falha na conexão WebSocket com o servidor de transcrição.'));
        }
      };

      ws.onclose = () => {
        window.clearTimeout(timeoutId);
        if (this.ws === ws) {
          this.ws = null;
        }

        if (this.stopResolver) {
          const done = this.stopResolver;
          this.stopResolver = null;
          done();
        }

        if (!settled) {
          settled = true;
          reject(new Error('A conexão de transcrição foi encerrada antes de iniciar.'));
          return;
        }

        // Reconexão automática apenas em quedas inesperadas não fatais
        if (!this.manualStop && !this.fatalError && this.activeConfig) {
          this.scheduleReconnect();
        }
      };
    });
  }

  private scheduleReconnect() {
    if (this.manualStop || this.fatalError || !this.activeConfig) return;

    if (!this.activeDisconnectGap) {
      this.activeDisconnectGap = {
        id: generateId(),
        reason: 'connection_lost',
        startedAt: new Date().toISOString(),
        message: 'Conexão perdida durante a transcrição. Tentando reconectar sem trocar de provedor...',
      };
      this.emitGap(this.activeDisconnectGap);
    }

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      const msg =
        'Conexão perdida e não foi possível reconectar após 3 tentativas. Os segmentos finais anteriores foram preservados.';
      this.emitStatus('unavailable', msg);
      this.emitError('unavailable', msg);
      if (this.activeDisconnectGap) {
        this.emitGap({
          ...this.activeDisconnectGap,
          endedAt: new Date().toISOString(),
          message: 'Reconexão interrompida após 3 tentativas. Lacuna de áudio a partir deste ponto.',
        });
        this.activeDisconnectGap = null;
      }
      return;
    }

    const delayMs = RECONNECT_DELAYS_MS[this.reconnectAttempts] ?? 6000;
    this.reconnectAttempts += 1;
    const cfg = this.activeConfig;

    this.emitStatus(
      'connecting',
      `Conexão perdida. Reconectando em ${(delayMs / 1000).toFixed(1)}s (${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`
    );

    this.clearReconnectTimer();
    this.reconnectTimer = window.setTimeout(() => {
      if (this.manualStop || this.fatalError) return;
      this.openSocket(cfg, true).catch(() => {
        if (!this.manualStop && !this.fatalError) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
  }

  async start(config: TranscriptionSessionConfig): Promise<void> {
    await this.stop();
    this.activeConfig = config;
    this.paused = false;
    this.manualStop = false;
    this.fatalError = false;
    this.reconnectAttempts = 0;
    this.activeDisconnectGap = null;
    this.activePartialId = null;
    this.lastFinalText = '';
    this.lastFinalAt = 0;

    await this.openSocket(config, false);
  }

  sendAudio(pcm16Base64: string, sampleRateHz = 16000): void {
    if (this.paused || this.manualStop || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        type: 'audio',
        data: pcm16Base64,
        sampleRateHz,
      })
    );
  }

  pause(): void {
    this.paused = true;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'pause' }));
    }
  }

  resume(): void {
    this.paused = false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'resume' }));
    }
  }

  async stop(): Promise<void> {
    this.manualStop = true;
    this.paused = false;
    this.clearReconnectTimer();
    this.activeConfig = null;
    this.activeDisconnectGap = null;

    const ws = this.ws;
    if (!ws) {
      this.activePartialId = null;
      return;
    }

    if (ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          window.clearTimeout(timer);
          this.stopResolver = null;
          resolve();
        };

        this.stopResolver = finish;
        const timer = window.setTimeout(finish, STOP_WAIT_TIMEOUT_MS);

        try {
          ws.send(JSON.stringify({ type: 'stop' }));
        } catch {
          finish();
        }
      });
    }

    this.ws = null;
    this.activePartialId = null;

    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'Sessão encerrada pelo usuário');
      }
    } catch {
      // ignore
    }
  }

  onResult(callback: (segment: NormalizedTranscriptSegment) => void): () => void {
    this.resultListeners.add(callback);
    return () => this.resultListeners.delete(callback);
  }

  onError(callback: (error: TranscriptionProviderError) => void): () => void {
    this.errorListeners.add(callback);
    return () => this.errorListeners.delete(callback);
  }

  onStatusChange(callback: (status: ProviderRealStatus, detail?: string) => void): () => void {
    this.statusListeners.add(callback);
    return () => this.statusListeners.delete(callback);
  }

  onGap(callback: (gap: TranscriptGap) => void): () => void {
    this.gapListeners.add(callback);
    return () => this.gapListeners.delete(callback);
  }
}
