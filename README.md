# Meeting AI — Assistente Inteligente de Reuniões

Aplicação web responsiva em português do Brasil para cadastro, organização, **transcrição ao vivo** (streaming nativo e modo por segmentos), **importação de reuniões gravadas** (modalidade principal independente), transcrição manual editável, atas estruturadas com JSON Schema, **exportação em Markdown / PDF / DOCX real (OOXML)**, planos de ação, agenda local e **chat RAG com Function Calling**. Persistência local em **IndexedDB** e runtime seguro de servidor em **Node.js + Express + WebSocket (`ws`)**.

## Princípios e Privacidade

- **Consentimento explícito e bloqueio por sessão:** nenhuma captura de áudio ou envio de gravação inicia automaticamente. Antes de capturar ou enviar, um diálogo exibe o fornecedor, modelo e modo de transmissão (indicando explicitamente quando for **modo por segmentos WAV, não streaming nativo**) e exige confirmação de autorização de todos os participantes. A troca de fornecedor só é permitida ao encerrar a sessão atual e iniciar uma nova com autorização (bloqueio validado no cliente e no servidor `/ws/transcription`).
- **Sem dados inventados e sem simulação de IA:** indicadores são calculados dos registros reais do IndexedDB; horários (`startMs`/`endMs`) e falantes (`speakerId`) nunca são inventados; modelos self-hosted (NVIDIA Nemotron e Faster-Whisper) **nunca são simulados no AI Studio**.
- **Sem troca automática de fornecedor ou cobrança:** serviços sem credenciais ou infraestrutura ativa permanecem `não configurado` ou `indisponível`. Limites de taxa/cota (`HTTP 429` / `402`) interrompem com aviso claro sem habilitar cobrança ou trocar de provedor.
- **Segredos e proteção de rede:** chaves e tokens residem exclusivamente em variáveis de ambiente do servidor (`process.env`), nunca no navegador nem em logs. Endpoints self-hosted exigem token Bearer e passam por validação de URL e resolução DNS que bloqueia credenciais na URL, esquemas inválidos, loopback (`127.0.0.1`, `localhost`), metadados de nuvem (`169.254.169.254`, `metadata.google.internal`) e faixas privadas (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`, `fe80::/10`).
- **Retenção de mídia e exclusão granular:**
  - **Navegador (IndexedDB):** por padrão, nenhum áudio/vídeo bruto é salvo — apenas metadados (`RecordingFile`) e segmentos de texto (`TranscriptSegment`). Há opt-in explícito por arquivo para retenção local (`retainedAudioBlobs`), com exclusão individual e em cascata. A exclusão confirmada na tela da reunião permite apagar separadamente transcrição, ata e metadados/áudios retidos, preservando por padrão as **tarefas já cadastradas no Plano de ação** (limpando apenas referências órfãs quando a transcrição é removida), com opção expressa caso o usuário queira excluí-las.
  - **Servidor:** uploads ficam em diretório temporário restrito (`os.tmpdir()/meeting-ai-recorded-jobs`, permissão `0700`) com nomes 100% UUID. O arquivo original (incluindo vídeo) é apagado após extração de áudio; cada bloco é apagado após transcrito; TTL automático de 20 min e limpeza em `SIGINT`/`SIGTERM`. Nenhum áudio, transcrição ou segredo é gravado em logs.
  - **Provedores externos:** blocos enviados à Gemini Files API (`> 12 MB`) são removidos imediatamente em bloco `finally` (`ai.files.delete`). Em testes e aulas, utilize exclusivamente gravações fictícias.

## Configuração (`.env` / Settings > Secrets)

Configure apenas no servidor (consulte `.env.example`):

| Variável | Uso | Obrigatória |
| --- | --- | --- |
| `GEMINI_API_KEY` | Gemini Live (`gemini-3.5-transcribe-live`), arquivos (`gemini-3.5-transcribe`), atas/chat (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`) e embeddings (`gemini-embedding-2`). | Sim (padrão gratuito) |
| `ASSEMBLYAI_API_KEY` | AssemblyAI STT 3.7 Realtime (`wss://streaming.assemblyai.com/v3/ws`, header `Authorization` bruto sem `Bearer`). | Opcional |
| `GROQ_API_KEY` | Groq Whisper `whisper-large-v3` e `whisper-large-v3-turbo` (`POST /openai/v1/audio/transcriptions`). | Opcional |
| `NEMOTRON_ASR_URL` + `NEMOTRON_ASR_TOKEN` | Endpoint público autenticado (`wss://` ou `https://`) + token Bearer do servidor próprio NVIDIA Nemotron 3.5 ASR 0.6B. | Opcional (self-hosted) |
| `FASTER_WHISPER_URL` + `FASTER_WHISPER_TOKEN` | Endpoint público autenticado + token Bearer do servidor próprio Faster-Whisper / RealtimeSTT (WebSocket ao vivo e HTTP OpenAI-compatible `/v1/audio/transcriptions` para arquivos). | Opcional (self-hosted) |

## Provedores, Protocolos e Limites (Strategy)

### 1. Sessões ao vivo (`/ws/transcription` — `ITranscriptionProvider`)

| Provedor | Modelo | Modo | Protocolo e Limites |
| --- | --- | --- | --- |
| **Gemini Live** (padrão) | `gemini-3.5-transcribe-live` | Streaming nativo | Gemini Live API `v1beta` (`PCM 16kHz`, `Modality.TEXT`, `inputAudioTranscription`). Sem timestamps por palavra. |
| **AssemblyAI STT 3.7 Realtime** | `assemblyai-stt-3.7-realtime` | Streaming nativo | `wss://streaming.assemblyai.com/v3/ws` (`speech_model`, `sample_rate=16000`, `language_codes=pt` ou omitido para detecção automática em 32 idiomas). Header `Authorization` sem prefixo `Bearer`. Frames binários PCM16 de 100 ms (3.200 B). Eventos `Begin`, `SpeechStarted`, `Turn` (`end_of_turn` parcial/final + `words[].start/end`), `Termination`. Controles `ForceEndpoint` (pausa) e `Terminate` (fim). |
| **Groq Whisper Large v3** | `whisper-large-v3` | **Por segmentos (5–10s — não é streaming nativo)** | Gera arquivos **WAV RIFF** independentes e válidos (`pcm_s16le`, 16 kHz, mono) de **5s, 6s, 8s (padrão) ou 10s** com **1,5s de sobreposição**. Inclui filtro de silêncio por RMS, deduplicação na fronteira (`trimBoundaryOverlap`), contexto recente via `prompt` (~200 chars), filtro `no_speech_prob > 0.85` e fila sequencial respeitando camada gratuita (**~20 RPM**, **2.000 RPD**, **25 MB/arquivo**, duração mínima contabilizada **10s**). |
| **Groq Whisper Large v3 Turbo** | `whisper-large-v3-turbo` | **Por segmentos (5–10s — não é streaming nativo)** | Mesmo pipeline WAV segmentado de 5–10s otimizado para menor latência. |
| **NVIDIA Nemotron 3.5 ASR** | `nemotron-3.5-asr-streaming-0.6b` | Streaming self-hosted | Proxy WebSocket autenticado (`Authorization: Bearer`) para servidor próprio externo. Indisponível sem infraestrutura ativa. |
| **Faster-Whisper / RealtimeSTT** | `faster-whisper-realtimestt` | Streaming self-hosted | Proxy WebSocket autenticado (`Authorization: Bearer`) para servidor próprio externo. Indisponível sem infraestrutura ativa. |

### 2. Arquivos gravados (`IRecordedTranscriptionProvider`)

- **Gemini Transcribe** (`gemini-3.5-transcribe`, padrão), **Groq Whisper Large v3 / Turbo** (blocos até **25 MB**) e **Faster-Whisper Local** (servidor próprio autenticado `/v1/audio/transcriptions`). AssemblyAI assíncrono de arquivos permanece pendente (`unavailable`).
- **Formatos aceitos:** `MP3`, `WAV`, `M4A / AAC`, `OGG / OPUS` (inclui áudios exportados manualmente do WhatsApp), `MP4` e `WEBM` (FFmpeg extrai somente áudio; nenhum frame de vídeo é enviado).
- **Limites do pipeline de importação:** até **100 MB/arquivo**, **12 arquivos/lote**, normalização para MP3 mono 16 kHz / 64 kbps, blocos de até **8 min (480s)** com **5s de sobreposição**, limite inline de **12 MB** e concorrência máxima de **2 blocos simultâneos**.

### 3. Atas, Exportação, Plano de Ação, Agenda e Chat RAG

- **Ata estruturada (`POST /api/ai/minutes`):** Gemini de texto com Structured Output (`responseSchema`) e validação em código, separando propostas de decisões, preservando expressões relativas de prazo e protegendo contra prompt injection (`<TRANSCRIPT_DATA_ONLY>`). Edições após aprovação revertem automaticamente para **Minuta**.
- **Exportação da reunião selecionada:** **Markdown (`.md`)**, **impressão/PDF** em layout A4 dedicado (`@media print` via portal React, sem `window.open`) e **DOCX real (OOXML)** gerado com a biblioteca `docx` (ZIP válido com `word/document.xml`), com prévia visual/Markdown e marcação explícita **`MINUTA — NÃO APROVADA`** quando não aprovada.
- **Plano de ação, Agenda local e Chat RAG:** CRUD local com filtros, exportação `.ics`, busca lexical BM25 + embeddings vetoriais opcionais (`gemini-embedding-2`), citações clicáveis aos trechos (`#N`) e Function Calling (`listarTarefas`, `consultarAgenda`, `listarReunioes`, `consultarAta`, `proporCriacaoTarefa`, `proporCompromisso` com aprovação explícita e idempotência).

## Comparação real entre provedores disponíveis (mesmo áudio fictício)

Executada em **2026-12-05** usando o mesmo áudio fictício falado em `pt-BR` (`42,13 s`, `16 kHz`, mono, `pcm_s16le`, `1.317 KB`, sintetizado via `gemini-2.5-flash-preview-tts` e removido imediatamente após o teste). As sessões ao vivo foram transmitidas em paralelo em **tempo real (`1,0x`)** com frames de `100 ms` (`3.200 bytes`) através do endpoint real `ws://127.0.0.1:3000/ws/transcription`.

**Roteiro de referência (fictício):**
> *"Bom dia, pessoal. Aqui é **Mariana Figueiredo** com **Henrique Bastos** e **Camila Nakahara**. Nesta reunião fictícia, aprovamos o orçamento de **R$ 148.750**, com redução de **37,5%** na latência até **18 de dezembro de 2026**. Vamos migrar o banco para **PostgreSQL 16** na porta **5432**, em **Kubernetes**, com **OAuth 2.0**, **AudioWorklet**, **WebSocket**, **JSON Schema** e **IndexedDB**, mantendo tempo médio abaixo de **420 milissegundos**."*

| Métrica | `gemini_live` (`gemini-3.5-transcribe-live`) | `assemblyai_realtime` (`assemblyai-stt-3.7-realtime`) | `gemini_recorded` (`gemini-3.5-transcribe`, ref. arquivo) |
| --- | --- | --- | --- |
| **Modo** | Streaming nativo (`v1beta`) | Streaming nativo (`v3/ws`) | Arquivo em lote (`generateContent`) |
| **Handshake / Preparo** | **165 ms** | 389 ms | 926 ms (FFmpeg) |
| **Latência até 1º texto** | **668 ms** (`partial`: `"Bom"`) | 1.336 ms (`partial`: `"Bom dia, pessoal!"`) | 1.052 ms (só transcrição) |
| **Latência até segmento final** | 43.661 ms (`1.091 ms` após fim do áudio) | **43.261 ms** (`658 ms` após fim do áudio) | **1.979 ms** (total pós-upload) |
| **Parciais / Finais emitidos** | 87 parciais / 1 final | 42 parciais / 1 final | 0 parciais / 1 final |
| **Timestamps confiáveis** | Não | **Sim** (`startMs: 0`, `endMs: 42190`) | Sim (limites do bloco) |
| **Erros em nomes próprios** (3) | **0 erros** (3/3 corretos) | **0 erros** (3/3 corretos) | **0 erros** (3/3 corretos) |
| **Erros em números/datas** (5) | **0 erros** (5/5 corretos) | **0 erros** (5/5 corretos; sem espaço em `R$148.750`) | **0 erros** (5/5 corretos) |
| **Erros em termos técnicos** (7) | **1 erro:** `AudioWorklet` → **`OIDC Workload`** | **2 variações leves:** `PostgreSQL 16` → `Postgres 16`; `AudioWorklet` → `Audio Worklet` | **1 erro:** `AudioWorklet` → **`OIDC Workload`** |
| **Pontuação / segmentação** | Fiel ao roteiro | Ponto extra antes de `"Até 18 de dezembro de 2026."` | Fiel ao roteiro |
| **Erros de conexão/protocolo** | 0 | 0 | 0 |

*Observação:* **Groq Whisper (`whisper-large-v3` / `turbo`), NVIDIA Nemotron 3.5 ASR e Faster-Whisper/RealtimeSTT** não foram incluídos na comparação ao vivo porque suas credenciais/servidores (`GROQ_API_KEY`, `NEMOTRON_ASR_URL`, `FASTER_WHISPER_URL`) não estavam configurados neste ambiente; nenhuma métrica foi estimada ou simulada.

## Testes efetivamente executados

- `npm run lint` (`tsc --noEmit`) e `npm run build` (`vite build`): aprovados sem erros.
- **Testes de conexão real (`POST /api/transcription/test`):**
  - `gemini_live` (`gemini-3.5-transcribe-live`): HTTP `200`, `ok: true`, `status: ready` (`797 ms`).
  - `assemblyai_realtime` (`assemblyai-stt-3.7-realtime` via `v3/ws`): HTTP `200`, `ok: true`, `status: ready` (`403 ms`).
  - `groq_whisper_v3`, `groq_whisper_v3_turbo`, `nvidia_nemotron_asr`, `faster_whisper_selfhosted` (sem variáveis configuradas): HTTP `503`, `status: not_configured`, sem fallback automático.
- **Testes de conexão de arquivos (`POST /api/recorded/test`):**
  - `gemini_recorded` (`gemini-3.5-transcribe`): HTTP `200`, `ok: true`, `status: ready` (`115 ms`).
  - `groq_whisper_v3`, `groq_whisper_v3_turbo`, `faster_whisper_local`: HTTP `503` (`not_configured`); `assemblyai_files`: HTTP `501` (`unavailable`).
- **Bloqueio de troca de provedor em sessão ativa (`/ws/transcription`):** tentativa de enviar `start` para `assemblyai_realtime` durante sessão ativa de `gemini_live` foi rejeitada com `code: "protocol_error"`.
- **Pipeline WAV segmentado (Groq) e segurança de URLs self-hosted:**
  - `encodePcm16ToWavBuffer` (6s senoide 440 Hz @ 16 kHz mono): cabeçalho `RIFF/WAVE` válido confirmado via `ffprobe` (`pcm_s16le`, `16000 Hz`, `1 ch`, `6.000000s`, `rms: 0.1726`; silêncio `rms: 0.000000`).
  - `trimBoundaryOverlap`: removeu exatamente 5 palavras duplicadas na fronteira de sobreposição; `buildWhisperContextPrompt`: truncamento em `197` chars em limite de palavra; `clampGroqSegmentSec`: limitou `2 → 5`, `8 → 8`, `25 → 10`.
  - `validateSelfHostedUrlSync`: bloqueou `169.254.169.254`, `metadata.google.internal`, `127.0.0.1`, `localhost`, `10.0.0.5`, `192.168.1.20`, credenciais na URL e `file://`; permitiu `wss://asr.example.com/v1/stream`.
- **Comparação com áudio fictício `pt-BR` (`42,13 s`):** executada de ponta a ponta em `gemini_live`, `assemblyai_realtime` e `gemini_recorded` (resultados detalhados na tabela acima).
- **Exportação DOCX real:** buffer validado com magic bytes ZIP `PK\x03\x04` (`14.057 bytes`), estrutura OOXML válida (`[Content_Types].xml` + `word/document.xml`, 21 entradas), marcação `MINUTA` presente e isolamento estrito à reunião selecionada (`0` vazamento de tarefas de outras reuniões).
- **Importação de mídia, Ata estruturada, Function Calling e RAG:**
  - `POST /api/recorded/prepare` rejeitou arquivo vazio (`400`), corrompido (`400`) e MP4 sem áudio (`400`); extraiu áudio de MP4 com caracteres de shell no nome (`200`, `hadVideoStripped: true`).
  - `POST /api/ai/minutes` (`gemini-3.1-flash-lite`): validou schema em lote único (`2.897 ms`, `13/13` `sourceSegmentIds`) e em partes > 22.000 chars (`7.770 ms`, `2` lotes, `26/26` `sourceSegmentIds`), ignorando prompt injection.
  - `POST /api/ai/embeddings` (`gemini-embedding-2`): HTTP `200`, vetores reais de `3.072` dimensões; `POST /api/ai/assistant`: validou `listarReunioes`, `consultarAta`, `listarTarefas`, `consultarAgenda`, propostas com idempotência e proteção contra prompt injection.

## Scripts

```bash
npm run dev     # Inicia Express + WebSocket + Vite em dev na porta 3000
npm run lint    # Verifica tipos TypeScript (tsc --noEmit)
npm run build   # Gera bundle de produção em dist/
npm start       # Executa o servidor em produção (node server.ts)
```
