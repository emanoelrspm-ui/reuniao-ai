export type AudioSourceMode = 'manual' | 'mic' | 'tab' | 'both';

export interface ActiveAudioCapture {
  readonly mode: Exclude<AudioSourceMode, 'manual'>;
  readonly processorType: 'audioworklet' | 'scriptprocessor';
  readonly hasMicTrack: boolean;
  readonly hasTabAudioTrack: boolean;
  stop: () => Promise<void>;
}

export interface AudioCaptureCallbacks {
  onPcm16Chunk: (base64Pcm16k: string) => void;
  onLevel: (normalizedRms: number) => void;
  onTrackEnded: (source: 'mic' | 'tab', reason: string) => void;
}

const WORKLET_CODE = `
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._chunkTarget = 3200; // ~200ms a 16kHz
    this._ratio = sampleRate / 16000;
    this._levelSum = 0;
    this._levelCount = 0;
    this._lastLevelPost = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }
    const channel = input[0];

    // Acumula RMS real do áudio
    for (let i = 0; i < channel.length; i++) {
      const s = channel[i];
      this._levelSum += s * s;
      this._levelCount++;
    }

    if (currentTime - this._lastLevelPost >= 0.08 && this._levelCount > 0) {
      const rms = Math.sqrt(this._levelSum / this._levelCount);
      this.port.postMessage({ type: 'level', rms });
      this._levelSum = 0;
      this._levelCount = 0;
      this._lastLevelPost = currentTime;
    }

    // Reamostragem para 16kHz mono
    if (Math.abs(this._ratio - 1) < 0.001) {
      for (let i = 0; i < channel.length; i++) {
        this._buffer.push(channel[i]);
      }
    } else {
      const outLen = Math.max(1, Math.round(channel.length / this._ratio));
      for (let i = 0; i < outLen; i++) {
        const start = Math.floor(i * this._ratio);
        const end = Math.min(channel.length, Math.floor((i + 1) * this._ratio));
        let sum = 0;
        let count = 0;
        for (let j = start; j < end; j++) {
          sum += channel[j];
          count++;
        }
        this._buffer.push(count > 0 ? sum / count : channel[Math.min(start, channel.length - 1)]);
      }
    }

    while (this._buffer.length >= this._chunkTarget) {
      const slice = this._buffer.splice(0, this._chunkTarget);
      const pcm = new Int16Array(slice.length);
      for (let i = 0; i < slice.length; i++) {
        const s = Math.max(-1, Math.min(1, slice[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this.port.postMessage({ type: 'pcm', buffer: pcm.buffer }, [pcm.buffer]);
    }

    return true;
  }
}
registerProcessor('meeting-ai-pcm16k-processor', Pcm16kProcessor);
`;

function int16BufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return window.btoa(binary);
}

function float32ToPcm16Base64(input: Float32Array): string {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const sample = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return int16BufferToBase64(buffer);
}

function downsampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (Math.abs(sourceRate - 16000) < 1) return input;
  const ratio = sourceRate / 16000;
  const targetLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(targetLength);
  for (let i = 0; i < targetLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    result[i] = count > 0 ? sum / count : input[Math.min(start, input.length - 1)];
  }
  return result;
}

function normalizeRms(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0.0005) return 0;
  // Escala perceptual suave (dB mapeado de -55dB..0dB -> 0..1)
  const db = 20 * Math.log10(rms);
  const normalized = (db + 55) / 55;
  return Math.max(0, Math.min(1, normalized));
}

function formatMediaError(err: unknown, source: 'mic' | 'tab'): Error {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  const target = source === 'mic' ? 'microfone' : 'áudio da aba compartilhada';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return new Error(
      `Permissão negada para capturar ${target}. Autorize o acesso no navegador ou abra a aplicação fora do preview em HTTPS.`
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new Error(`Nenhum dispositivo de ${target} encontrado.`);
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new Error(`Não foi possível acessar o ${target} (pode estar em uso por outro aplicativo).`);
  }
  if (name === 'SecurityError') {
    return new Error(
      `Captura de ${target} bloqueada por política de segurança/iframe. Teste a aplicação fora do preview em HTTPS.`
    );
  }
  if (name === 'AbortError') {
    return new Error(`Seleção de ${target} cancelada pelo usuário.`);
  }
  if (err instanceof Error && err.message) {
    return err;
  }
  return new Error(`Falha ao iniciar captura de ${target}.`);
}

function stopStreamTracks(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.onended = null;
      track.stop();
    } catch {
      // ignore
    }
  }
}

/**
 * Inicia captura transitória de áudio (microfone, aba compartilhada ou ambos mixados).
 * - Nunca captura nem envia imagens/frames de vídeo da tela.
 * - Nunca salva áudio bruto em armazenamento local.
 * - Prefere AudioWorklet com fallback automático para ScriptProcessorNode.
 */
export async function startTransientAudioCapture(
  mode: Exclude<AudioSourceMode, 'manual'>,
  callbacks: AudioCaptureCallbacks
): Promise<ActiveAudioCapture> {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    throw new Error(
      'A captura de áudio requer contexto seguro (HTTPS ou localhost). Abra a aplicação em HTTPS fora do preview.'
    );
  }
  if (!navigator.mediaDevices) {
    throw new Error('API navigator.mediaDevices indisponível neste navegador.');
  }

  let micStream: MediaStream | null = null;
  let tabStream: MediaStream | null = null;
  let audioContext: AudioContext | null = null;
  let workletUrl: string | null = null;

  try {
    if (mode === 'mic' || mode === 'both') {
      if (typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('getUserMedia não suportado neste navegador.');
      }
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } catch (err) {
        throw formatMediaError(err, 'mic');
      }

      if (micStream.getAudioTracks().length === 0) {
        throw new Error('O microfone selecionado não retornou nenhuma faixa de áudio.');
      }
    }

    if (mode === 'tab' || mode === 'both') {
      if (typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
        throw new Error(
          'Compartilhamento de aba (getDisplayMedia) não suportado neste navegador. Teste fora do preview em HTTPS.'
        );
      }
      try {
        // video: true é exigido pela especificação de getDisplayMedia em vários navegadores,
        // mas desabilitamos imediatamente a faixa de vídeo e NUNCA lemos ou enviamos frames.
        tabStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (err) {
        throw formatMediaError(err, 'tab');
      }

      const tabAudioTracks = tabStream.getAudioTracks();
      if (tabAudioTracks.length === 0) {
        stopStreamTracks(tabStream);
        tabStream = null;
        throw new Error(
          'A aba/tela selecionada não possui faixa de áudio. Compartilhe novamente marcando a opção "Compartilhar áudio da aba".'
        );
      }

      // Garante que nenhuma imagem da tela seja usada ou transmitida.
      for (const videoTrack of tabStream.getVideoTracks()) {
        videoTrack.enabled = false;
      }
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioContext = new AudioCtx({ sampleRate: 16000 });
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    // Grafo de mixagem Web Audio API para reduzir eco, clipping e duplicação
    const highPass = audioContext.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.value = 85;

    const compressor = audioContext.createDynamicsCompressor();
    compressor.threshold.value = -24;
    compressor.knee.value = 24;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.2;

    const mixBus = audioContext.createGain();
    mixBus.gain.value = 1.0;
    mixBus.connect(highPass);
    highPass.connect(compressor);

    const nodesToDisconnect: AudioNode[] = [mixBus, highPass, compressor];

    if (micStream) {
      const micSource = audioContext.createMediaStreamSource(micStream);
      const micGain = audioContext.createGain();
      // Atenuação suave quando combinando duas fontes para reduzir retorno/saturação
      micGain.gain.value = mode === 'both' ? 0.78 : 1.0;
      micSource.connect(micGain);
      micGain.connect(mixBus);
      nodesToDisconnect.push(micSource, micGain);

      const primaryMic = micStream.getAudioTracks()[0];
      if (primaryMic) {
        primaryMic.onended = () => {
          callbacks.onTrackEnded('mic', 'A faixa de áudio do microfone foi encerrada.');
        };
      }
    }

    if (tabStream) {
      // Usa exclusivamente as faixas de áudio da aba compartilhada (zero vídeo).
      const audioOnlyTabStream = new MediaStream(tabStream.getAudioTracks());
      const tabSource = audioContext.createMediaStreamSource(audioOnlyTabStream);
      const tabGain = audioContext.createGain();
      tabGain.gain.value = mode === 'both' ? 0.72 : 1.0;
      tabSource.connect(tabGain);
      tabGain.connect(mixBus);
      nodesToDisconnect.push(tabSource, tabGain);

      const primaryTab = tabStream.getAudioTracks()[0];
      if (primaryTab) {
        primaryTab.onended = () => {
          callbacks.onTrackEnded('tab', 'O compartilhamento de áudio da aba foi encerrado.');
        };
      }
    }

    // Destino silencioso para manter o grafo de processamento ativo sem reproduzir eco nos alto-falantes
    const silentSink = audioContext.createGain();
    silentSink.gain.value = 0;
    silentSink.connect(audioContext.destination);
    nodesToDisconnect.push(silentSink);

    let processorType: 'audioworklet' | 'scriptprocessor' = 'scriptprocessor';

    if (audioContext.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        workletUrl = URL.createObjectURL(blob);
        await audioContext.audioWorklet.addModule(workletUrl);
        const workletNode = new AudioWorkletNode(audioContext, 'meeting-ai-pcm16k-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event: MessageEvent<{ type: string; rms?: number; buffer?: ArrayBuffer }>) => {
          const payload = event.data;
          if (!payload) return;
          if (payload.type === 'level' && typeof payload.rms === 'number') {
            callbacks.onLevel(normalizeRms(payload.rms));
          } else if (payload.type === 'pcm' && payload.buffer instanceof ArrayBuffer) {
            callbacks.onPcm16Chunk(int16BufferToBase64(payload.buffer));
          }
        };
        compressor.connect(workletNode);
        workletNode.connect(silentSink);
        nodesToDisconnect.push(workletNode);
        processorType = 'audioworklet';
      } catch {
        // Fallback silencioso para ScriptProcessorNode se CSP/navegador bloquear Blob worklet
        if (workletUrl) {
          URL.revokeObjectURL(workletUrl);
          workletUrl = null;
        }
      }
    }

    if (processorType === 'scriptprocessor') {
      const scriptNode = audioContext.createScriptProcessor(4096, 1, 1);
      const currentRate = audioContext.sampleRate;
      scriptNode.onaudioprocess = (event) => {
        const channel = event.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < channel.length; i++) {
          sum += channel[i] * channel[i];
        }
        callbacks.onLevel(normalizeRms(Math.sqrt(sum / channel.length)));
        const resampled = downsampleTo16k(channel, currentRate);
        callbacks.onPcm16Chunk(float32ToPcm16Base64(resampled));
      };
      compressor.connect(scriptNode);
      scriptNode.connect(silentSink);
      nodesToDisconnect.push(scriptNode);
    }

    let stopped = false;
    return {
      mode,
      processorType,
      hasMicTrack: Boolean(micStream && micStream.getAudioTracks().length > 0),
      hasTabAudioTrack: Boolean(tabStream && tabStream.getAudioTracks().length > 0),
      stop: async () => {
        if (stopped) return;
        stopped = true;
        callbacks.onLevel(0);
        for (const node of nodesToDisconnect) {
          try {
            node.disconnect();
          } catch {
            // ignore
          }
        }
        stopStreamTracks(micStream);
        stopStreamTracks(tabStream);
        if (workletUrl) {
          URL.revokeObjectURL(workletUrl);
          workletUrl = null;
        }
        if (audioContext && audioContext.state !== 'closed') {
          await audioContext.close().catch(() => {});
        }
      },
    };
  } catch (err) {
    stopStreamTracks(micStream);
    stopStreamTracks(tabStream);
    if (workletUrl) {
      URL.revokeObjectURL(workletUrl);
    }
    if (audioContext && audioContext.state !== 'closed') {
      await audioContext.close().catch(() => {});
    }
    throw err;
  }
}
