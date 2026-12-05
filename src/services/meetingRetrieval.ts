import type {
  RetrievalMetadataDTO,
  RetrievalMode,
  RetrievedChunkDTO,
} from '../models/assistant';
import type {
  AppDatabaseSnapshot,
  Meeting,
  MeetingModality,
  MeetingStatus,
  TranscriptSegment,
} from '../models/entities';
import { formatDurationClock } from '../models/formatters';
import { requestTextEmbeddings } from './apiClient';

const PT_BR_STOPWORDS = new Set([
  'a', 'ao', 'aos', 'aquela', 'aquelas', 'aquele', 'aqueles', 'aquilo', 'as', 'ate',
  'com', 'como', 'da', 'das', 'de', 'dela', 'delas', 'dele', 'deles', 'depois', 'do', 'dos',
  'e', 'ela', 'elas', 'ele', 'eles', 'em', 'entre', 'era', 'eram', 'essa', 'essas', 'esse',
  'esses', 'esta', 'estamos', 'estao', 'estas', 'estava', 'este', 'estes', 'eu', 'foi', 'for',
  'foram', 'ha', 'isso', 'isto', 'ja', 'la', 'lhe', 'lhes', 'lo', 'mas', 'me', 'mesmo', 'meu',
  'meus', 'minha', 'minhas', 'muito', 'na', 'nao', 'nas', 'nem', 'no', 'nos', 'nossa', 'nossas',
  'nosso', 'nossos', 'num', 'numa', 'o', 'os', 'ou', 'para', 'pela', 'pelas', 'pelo', 'pelos',
  'por', 'qual', 'quais', 'quando', 'que', 'quem', 'se', 'seja', 'sem', 'sera', 'serao', 'seu',
  'seus', 'so', 'sobre', 'sua', 'suas', 'tambem', 'te', 'tem', 'tendo', 'ter', 'teve', 'tinha',
  'todas', 'todo', 'todos', 'tu', 'um', 'uma', 'umas', 'uns', 'vai', 'vamos', 'voce', 'voces',
  'foi', 'falar', 'falou', 'disse', 'reuniao', 'reunioes', 'anterior', 'anteriores', 'sobre',
  'quais', 'qual', 'onde', 'como', 'porque', 'por', 'favor', 'me', 'diga', 'mostre', 'liste',
]);

export function normalizePtBr(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function tokenizePtBr(raw: string, keepStopwords = false): string[] {
  const cleaned = normalizePtBr(raw).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/);
  const filtered = rawTokens.filter((t) => {
    if (t.length < 2) return false;
    if (!keepStopwords && PT_BR_STOPWORDS.has(t)) return false;
    return true;
  });
  // Se todos os termos foram filtrados como stopwords, mantém tokens com >= 2 chars
  return filtered.length > 0 ? filtered : rawTokens.filter((t) => t.length >= 2);
}

function lightStemPtBr(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith('coes')) return token.slice(0, -4) + 'c';
  if (token.endsWith('oes')) return token.slice(0, -3) + 'o';
  if (token.endsWith('mento')) return token.slice(0, -5);
  if (token.endsWith('mentos')) return token.slice(0, -6);
  if (token.endsWith('ando') || token.endsWith('endo') || token.endsWith('indo')) {
    return token.slice(0, -4);
  }
  if (token.endsWith('s') && token.length > 4) return token.slice(0, -1);
  return token;
}

export function formatSegmentTimeLabel(seg: TranscriptSegment): string | null {
  if (typeof seg.startMs === 'number' && Number.isFinite(seg.startMs) && seg.startMs >= 0) {
    return formatDurationClock(Math.floor(seg.startMs / 1000));
  }
  if (
    typeof seg.startedAtSeconds === 'number' &&
    Number.isFinite(seg.startedAtSeconds) &&
    seg.startedAtSeconds >= 0
  ) {
    return formatDurationClock(Math.floor(seg.startedAtSeconds));
  }
  return null;
}

export interface RetrievalFilters {
  meetingId?: string | null; // null/undefined/'all' = todas
  modality?: MeetingModality | 'all';
  status?: MeetingStatus | 'all';
  fromDate?: string | null; // YYYY-MM-DD
  toDate?: string | null; // YYYY-MM-DD
  participantOrSpeaker?: string | null;
  onlyWithMinutes?: boolean;
}

export function filterMeetingsByScope(
  snapshot: AppDatabaseSnapshot,
  filters: RetrievalFilters
): Meeting[] {
  const targetId =
    filters.meetingId && filters.meetingId !== 'all' ? filters.meetingId.trim() : null;
  const fromDate = filters.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.fromDate) ? filters.fromDate : null;
  const toDate = filters.toDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.toDate) ? filters.toDate : null;
  const personQuery = filters.participantOrSpeaker
    ? normalizePtBr(filters.participantOrSpeaker.trim())
    : '';
  const minutesSet = filters.onlyWithMinutes
    ? new Set(snapshot.meetingMinutes.map((m) => m.meetingId))
    : null;

  return snapshot.meetings.filter((m) => {
    if (targetId && m.id !== targetId) return false;
    if (filters.modality && filters.modality !== 'all' && m.modality !== filters.modality) {
      return false;
    }
    if (filters.status && filters.status !== 'all' && m.status !== filters.status) {
      return false;
    }
    const day = m.scheduledAt.slice(0, 10);
    if (fromDate && day < fromDate) return false;
    if (toDate && day > toDate) return false;
    if (minutesSet && !minutesSet.has(m.id)) return false;
    if (personQuery) {
      const hasParticipant = snapshot.participants.some(
        (p) =>
          p.meetingId === m.id &&
          (normalizePtBr(p.name).includes(personQuery) || normalizePtBr(p.role).includes(personQuery))
      );
      const hasSpeaker = snapshot.transcriptSegments.some(
        (s) =>
          s.meetingId === m.id &&
          s.status === 'final' &&
          normalizePtBr(s.speakerLabel || s.speakerId || '').includes(personQuery)
      );
      if (!hasParticipant && !hasSpeaker) return false;
    }
    return true;
  });
}

/**
 * Cache em memória (apenas na sessão do navegador) para vetores de embeddings.
 * Nunca guarda segredos e é limpo automaticamente quando reuniões são excluídas.
 */
interface CachedEmbedding {
  meetingId: string;
  version: string;
  vector: number[];
}
const segmentEmbeddingCache = new Map<string, CachedEmbedding>();

export function purgeEmbeddingsForMeeting(meetingId: string): void {
  for (const [key, entry] of segmentEmbeddingCache.entries()) {
    if (entry.meetingId === meetingId) {
      segmentEmbeddingCache.delete(key);
    }
  }
}

export function clearEmbeddingCache(): void {
  segmentEmbeddingCache.clear();
}

export function syncEmbeddingCacheWithSnapshot(snapshot: AppDatabaseSnapshot): void {
  const validMeetingIds = new Set(snapshot.meetings.map((m) => m.id));
  const validSegIds = new Set(snapshot.transcriptSegments.map((s) => s.id));
  for (const [segId, entry] of segmentEmbeddingCache.entries()) {
    if (!validMeetingIds.has(entry.meetingId) || !validSegIds.has(segId)) {
      segmentEmbeddingCache.delete(segId);
    }
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

interface InternalCandidate {
  meeting: Meeting;
  segment: TranscriptSegment;
  segmentNumber: number;
  speakerLabel: string;
  timeLabel: string | null;
  docTokens: string[];
  docStems: string[];
  metaNormalized: string;
  textNormalized: string;
  lexicalScore: number;
  matchedTerms: string[];
}

export interface RetrieveRelevantChunksOptions {
  query: string;
  snapshot: AppDatabaseSnapshot;
  filters?: RetrievalFilters;
  mode?: RetrievalMode;
  maxChunks?: number;
  maxTotalChars?: number;
}

export interface RetrieveRelevantChunksResult {
  chunks: RetrievedChunkDTO[];
  scopedMeetings: Meeting[];
  meta: RetrievalMetadataDTO;
}

/**
 * Recuperação lexical real (BM25 + boost de frase exata e metadados da reunião),
 * com opção de evolução híbrida via embeddings reais (`gemini-embedding-2` no servidor).
 */
export async function retrieveRelevantMeetingChunks(
  options: RetrieveRelevantChunksOptions
): Promise<RetrieveRelevantChunksResult> {
  const {
    query,
    snapshot,
    filters = {},
    mode = 'lexical',
    maxChunks = 14,
    maxTotalChars = 10000,
  } = options;

  syncEmbeddingCacheWithSnapshot(snapshot);

  const scopedMeetings = filterMeetingsByScope(snapshot, filters);
  const meetingById = new Map(scopedMeetings.map((m) => [m.id, m]));
  const personQuery = filters.participantOrSpeaker
    ? normalizePtBr(filters.participantOrSpeaker.trim())
    : '';

  const queryNormalized = normalizePtBr(query.trim());
  const queryTerms = Array.from(new Set(tokenizePtBr(query)));
  const queryStems = queryTerms.map(lightStemPtBr);

  // Monta índice posicional (#1, #2...) por reunião sobre segmentos finais
  const candidates: InternalCandidate[] = [];
  const segCountByMeeting = new Map<string, number>();

  for (const seg of snapshot.transcriptSegments) {
    if (seg.status !== 'final') continue;
    const meeting = meetingById.get(seg.meetingId);
    if (!meeting) continue;
    const num = (segCountByMeeting.get(seg.meetingId) ?? 0) + 1;
    segCountByMeeting.set(seg.meetingId, num);

    const text = seg.text.trim();
    if (!text) continue;

    const speakerLabel =
      seg.speakerLabel?.trim() ||
      seg.speakerId?.trim() ||
      (seg.isGap ? 'Lacuna' : 'Falante não identificado');

    if (personQuery) {
      const segSpeakerNorm = normalizePtBr(speakerLabel);
      const meetingHasParticipant = snapshot.participants.some(
        (p) => p.meetingId === meeting.id && normalizePtBr(p.name).includes(personQuery)
      );
      if (!segSpeakerNorm.includes(personQuery) && !meetingHasParticipant) continue;
    }

    const metaNormalized = normalizePtBr(
      `${meeting.title} ${meeting.objective} ${meeting.agendaItems.join(' ')} ${speakerLabel}`
    );
    const textNormalized = normalizePtBr(text);
    const docTokens = tokenizePtBr(`${speakerLabel} ${text}`, true);
    const docStems = docTokens.map(lightStemPtBr);

    candidates.push({
      meeting,
      segment: seg,
      segmentNumber: num,
      speakerLabel,
      timeLabel: formatSegmentTimeLabel(seg),
      docTokens,
      docStems,
      metaNormalized,
      textNormalized,
      lexicalScore: 0,
      matchedTerms: [],
    });
  }

  if (candidates.length === 0) {
    return {
      chunks: [],
      scopedMeetings,
      meta: {
        mode: 'lexical',
        queryTerms,
        totalCandidatesScanned: 0,
        totalMeetingsInScope: scopedMeetings.length,
        selectedChunkCount: 0,
      },
    };
  }

  // BM25 real sobre o conjunto de candidatos autorizados
  const N = candidates.length;
  const avgDl =
    candidates.reduce((acc, c) => acc + Math.max(1, c.docStems.length), 0) / Math.max(1, N);
  const k1 = 1.5;
  const b = 0.75;

  const df = new Map<string, number>();
  for (const stem of new Set(queryStems)) {
    let count = 0;
    for (const c of candidates) {
      if (c.docStems.some((ds) => ds === stem || (stem.length >= 4 && ds.startsWith(stem)))) {
        count++;
      }
    }
    df.set(stem, count);
  }

  for (const c of candidates) {
    if (queryTerms.length === 0) {
      c.lexicalScore = 0;
      continue;
    }
    const dl = Math.max(1, c.docStems.length);
    let score = 0;
    const matched = new Set<string>();

    for (let i = 0; i < queryTerms.length; i++) {
      const term = queryTerms[i];
      const stem = queryStems[i];

      let tf = 0;
      for (const ds of c.docStems) {
        if (ds === stem) tf += 1;
        else if (stem.length >= 4 && ds.startsWith(stem)) tf += 0.65;
      }

      if (tf > 0) {
        matched.add(term);
        const docFreq = df.get(stem) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        const bm25Term = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * dl) / avgDl)));
        score += bm25Term;
      } else if (c.metaNormalized.includes(term)) {
        // Pequeno boost quando o termo está no título/pauta/objetivo da reunião
        matched.add(term);
        score += 0.35;
      }
    }

    // Boost para correspondência de frase exata (> 5 chars)
    if (queryNormalized.length >= 6 && c.textNormalized.includes(queryNormalized)) {
      score += 2.5;
    }

    // Boost de cobertura (quantos termos distintos da consulta apareceram)
    if (matched.size > 1) {
      score *= 1 + Math.min(0.6, (matched.size / queryTerms.length) * 0.5);
    }

    // Penaliza levemente marcadores de lacuna/inaudível a menos que o usuário pergunte por eles
    if ((c.segment.isGap || c.segment.isInaudible) && !/lacun|inaudiv|falh/.test(queryNormalized)) {
      score *= 0.25;
    }

    c.lexicalScore = Number(score.toFixed(4));
    c.matchedTerms = Array.from(matched);
  }

  const lexicalRanked = [...candidates].sort((a, b) => {
    if (b.lexicalScore !== a.lexicalScore) return b.lexicalScore - a.lexicalScore;
    return b.meeting.scheduledAt.localeCompare(a.meeting.scheduledAt);
  });

  // Se modo híbrido (Lexical + Embeddings reais), calcula similaridade de cosseno via /api/ai/embeddings
  let effectiveMode: RetrievalMode = 'lexical';
  let embeddingModel: string | null = null;
  let fallbackReason: string | null = null;
  const vectorScores = new Map<string, number>();

  if (mode === 'hybrid' && query.trim().length > 0) {
    try {
      // Seleciona pool enxuto (até 40 trechos) priorizando candidatos lexicais + recentes
      const pool: InternalCandidate[] = [];
      const seen = new Set<string>();
      for (const c of lexicalRanked) {
        if (pool.length >= 28) break;
        if (c.lexicalScore > 0) {
          pool.push(c);
          seen.add(c.segment.id);
        }
      }
      const recentSorted = [...candidates].sort((a, b) =>
        b.meeting.scheduledAt.localeCompare(a.meeting.scheduledAt)
      );
      for (const c of recentSorted) {
        if (pool.length >= 40) break;
        if (!seen.has(c.segment.id)) {
          pool.push(c);
          seen.add(c.segment.id);
        }
      }

      const uncached = pool.filter((c) => {
        const hit = segmentEmbeddingCache.get(c.segment.id);
        return !hit || hit.version !== c.segment.updatedAt;
      });

      // Solicita embedding da pergunta + trechos ainda não cacheados (em lote respeitando limite de 48)
      const textsToEmbed = [
        query.trim().slice(0, 800),
        ...uncached.map((c) =>
          `${c.meeting.title} — ${c.speakerLabel}: ${c.segment.text}`.slice(0, 1000)
        ),
      ];

      const embedRes = await requestTextEmbeddings({ texts: textsToEmbed });
      embeddingModel = embedRes.model;

      const queryVec = embedRes.embeddings[0];
      if (!Array.isArray(queryVec) || queryVec.length === 0) {
        throw new Error('Vetor de consulta vazio retornado pelo serviço de embeddings.');
      }

      for (let i = 0; i < uncached.length; i++) {
        const vec = embedRes.embeddings[i + 1];
        if (Array.isArray(vec) && vec.length > 0) {
          segmentEmbeddingCache.set(uncached[i].segment.id, {
            meetingId: uncached[i].meeting.id,
            version: uncached[i].segment.updatedAt,
            vector: vec,
          });
        }
      }

      for (const c of pool) {
        const cached = segmentEmbeddingCache.get(c.segment.id);
        if (cached) {
          const sim = cosineSimilarity(queryVec, cached.vector);
          vectorScores.set(c.segment.id, Number(sim.toFixed(4)));
        }
      }
      effectiveMode = 'hybrid';
    } catch (err) {
      effectiveMode = 'lexical';
      fallbackReason =
        err instanceof Error
          ? err.message
          : 'Embeddings indisponíveis; usada recuperação lexical.';
    }
  }

  // Normaliza escores e seleciona apenas trechos realmente relevantes (sem despejar histórico inteiro)
  const maxLex = Math.max(0.0001, ...candidates.map((c) => c.lexicalScore));
  const scored = candidates.map((c) => {
    const lexNorm = c.lexicalScore > 0 ? c.lexicalScore / maxLex : 0;
    const vecSim = vectorScores.get(c.segment.id) ?? null;
    const combined =
      effectiveMode === 'hybrid' && vecSim !== null
        ? Number((lexNorm * 0.45 + Math.max(0, vecSim) * 0.55).toFixed(4))
        : c.lexicalScore;
    return { candidate: c, combined, vecSim };
  });

  scored.sort((a, b) => {
    if (b.combined !== a.combined) return b.combined - a.combined;
    return b.candidate.meeting.scheduledAt.localeCompare(a.candidate.meeting.scheduledAt);
  });

  const selected: RetrievedChunkDTO[] = [];
  let charBudget = 0;

  for (const row of scored) {
    if (selected.length >= maxChunks) break;
    const hasLexMatch = row.candidate.lexicalScore > 0;
    const hasStrongVecMatch = effectiveMode === 'hybrid' && (row.vecSim ?? 0) >= 0.38;
    if (!hasLexMatch && !hasStrongVecMatch) continue;

    const cleanText = row.candidate.segment.text.trim().slice(0, 750);
    if (charBudget + cleanText.length > maxTotalChars && selected.length > 0) break;

    selected.push({
      meetingId: row.candidate.meeting.id,
      meetingTitle: row.candidate.meeting.title,
      meetingDate: row.candidate.meeting.scheduledAt,
      segmentId: row.candidate.segment.id,
      segmentNumber: row.candidate.segmentNumber,
      speakerLabel: row.candidate.speakerLabel,
      timeLabel: row.candidate.timeLabel,
      text: cleanText,
      score: row.combined,
      lexicalScore: row.candidate.lexicalScore,
      ...(row.vecSim !== null ? { vectorScore: row.vecSim } : {}),
      matchedTerms: row.candidate.matchedTerms,
      retrievalMode: effectiveMode,
      ...(row.candidate.segment.isGap ? { isGap: true } : {}),
      ...(row.candidate.segment.isInaudible ? { isInaudible: true } : {}),
    });
    charBudget += cleanText.length;
  }

  return {
    chunks: selected,
    scopedMeetings,
    meta: {
      mode: effectiveMode,
      queryTerms,
      totalCandidatesScanned: candidates.length,
      totalMeetingsInScope: scopedMeetings.length,
      selectedChunkCount: selected.length,
      embeddingModel,
      fallbackReason,
    },
  };
}

export interface HistorySubjectMatch {
  meeting: Meeting;
  score: number;
  matchedFields: string[];
  topSegments: Array<{
    segmentId: string;
    segmentNumber: number;
    speakerLabel: string;
    timeLabel: string | null;
    text: string;
  }>;
  matchedMinutesSnippet: string | null;
}

/**
 * Pesquisa lexical por assunto no Histórico de reuniões:
 * cobre título, objetivo, pauta, local/link, notas, participantes, transcrição final, atas e tarefas.
 */
export function searchMeetingsBySubject(
  snapshot: AppDatabaseSnapshot,
  query: string,
  filters: Omit<RetrievalFilters, 'meetingId'> = {}
): HistorySubjectMatch[] {
  const scoped = filterMeetingsByScope(snapshot, filters);
  const trimmed = query.trim();
  if (!trimmed) {
    return scoped.map((meeting) => ({
      meeting,
      score: 0,
      matchedFields: [],
      topSegments: [],
      matchedMinutesSnippet: null,
    }));
  }

  const queryNorm = normalizePtBr(trimmed);
  const terms = Array.from(new Set(tokenizePtBr(trimmed)));
  const stems = terms.map(lightStemPtBr);

  const matches: HistorySubjectMatch[] = [];

  for (const meeting of scoped) {
    let score = 0;
    const fields = new Set<string>();

    const checkField = (text: string, label: string, weight: number) => {
      if (!text) return false;
      const norm = normalizePtBr(text);
      let hit = false;
      if (queryNorm.length >= 3 && norm.includes(queryNorm)) {
        score += weight * 1.8;
        hit = true;
      } else {
        for (let i = 0; i < terms.length; i++) {
          if (norm.includes(terms[i]) || (stems[i].length >= 4 && norm.includes(stems[i]))) {
            score += weight;
            hit = true;
          }
        }
      }
      if (hit) fields.add(label);
      return hit;
    };

    checkField(meeting.title, 'Título', 5);
    checkField(meeting.objective, 'Objetivo', 3);
    checkField(meeting.agendaItems.join(' '), 'Pauta', 3);
    checkField(meeting.locationOrLink, 'Local/Link', 1.5);
    checkField(meeting.notes, 'Notas', 2);

    const parts = snapshot.participants.filter((p) => p.meetingId === meeting.id);
    for (const p of parts) {
      checkField(`${p.name} ${p.role}`, 'Participantes', 2.5);
    }

    const actions = snapshot.actionItems.filter((a) => a.meetingId === meeting.id);
    for (const a of actions) {
      checkField(`${a.title} ${a.description} ${a.assigneeName}`, 'Tarefas', 2);
    }

    let matchedMinutesSnippet: string | null = null;
    const min = snapshot.meetingMinutes.find((mm) => mm.meetingId === meeting.id);
    if (min) {
      const minuteTexts = [
        min.summary,
        ...min.decisions,
        ...min.nextSteps,
        ...(min.structured?.discussionByTopic.map((d) => `${d.topic}: ${d.summary}`) ?? []),
        ...(min.structured?.proposals.map((p) => p.description) ?? []),
        ...(min.structured?.pendingItems.map((p) => p.description) ?? []),
      ].filter(Boolean);

      for (const mt of minuteTexts) {
        if (checkField(mt, 'Ata', 3.2) && !matchedMinutesSnippet) {
          matchedMinutesSnippet = mt.slice(0, 180);
        }
      }
    }

    const finalSegs = snapshot.transcriptSegments.filter(
      (s) => s.meetingId === meeting.id && s.status === 'final'
    );
    const hitSegments: Array<{
      score: number;
      segmentId: string;
      segmentNumber: number;
      speakerLabel: string;
      timeLabel: string | null;
      text: string;
    }> = [];

    finalSegs.forEach((seg, idx) => {
      const norm = normalizePtBr(`${seg.speakerLabel} ${seg.text}`);
      let segScore = 0;
      if (queryNorm.length >= 4 && norm.includes(queryNorm)) {
        segScore += 4;
      }
      for (let i = 0; i < terms.length; i++) {
        if (norm.includes(terms[i]) || (stems[i].length >= 4 && norm.includes(stems[i]))) {
          segScore += 1.5;
        }
      }
      if (segScore > 0) {
        hitSegments.push({
          score: segScore,
          segmentId: seg.id,
          segmentNumber: idx + 1,
          speakerLabel:
            seg.speakerLabel?.trim() ||
            seg.speakerId?.trim() ||
            (seg.isGap ? 'Lacuna' : 'Falante não identificado'),
          timeLabel: formatSegmentTimeLabel(seg),
          text: seg.text.trim(),
        });
      }
    });

    if (hitSegments.length > 0) {
      fields.add(`Transcrição (${hitSegments.length})`);
      hitSegments.sort((a, b) => b.score - a.score);
      score += Math.min(10, hitSegments.slice(0, 4).reduce((acc, s) => acc + s.score, 0));
    }

    if (score > 0) {
      matches.push({
        meeting,
        score: Number(score.toFixed(2)),
        matchedFields: Array.from(fields),
        topSegments: hitSegments.slice(0, 2).map(({ score: _s, ...rest }) => rest),
        matchedMinutesSnippet,
      });
    }
  }

  return matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.meeting.scheduledAt.localeCompare(a.meeting.scheduledAt);
  });
}
