import type { RecordingFile, TranscriptSegment } from '../models/entities';

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n: number): string {
  return String(Math.floor(n)).padStart(3, '0');
}

export function formatMsClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(safe / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  return `${pad2(m)}:${pad2(s)}`;
}

export function formatSrtTime(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const rem = safe % 1000;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(rem)}`;
}

export function formatVttTime(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const rem = safe % 1000;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}.${pad3(rem)}`;
}

/**
 * Retorna true somente quando existem segmentos não-lacuna com timestamps
 * explicitamente marcados como confiáveis (startMs/endMs válidos e endMs > startMs).
 */
export function hasReliableTimestampsForExport(segments: TranscriptSegment[]): boolean {
  return segments.some(
    (seg) =>
      !seg.isGap &&
      seg.hasReliableTimestamps === true &&
      typeof seg.startMs === 'number' &&
      typeof seg.endMs === 'number' &&
      Number.isFinite(seg.startMs) &&
      Number.isFinite(seg.endMs) &&
      seg.endMs > seg.startMs
  );
}

export function buildTxtTranscript(
  meetingTitle: string,
  segments: TranscriptSegment[],
  files: RecordingFile[] = []
): string {
  const fileMap = new Map(files.map((f) => [f.id, f.fileName]));
  const lines: string[] = [
    `Transcrição — ${meetingTitle || 'Reunião'}`,
    `Exportado em: ${new Date().toLocaleString('pt-BR')}`,
    '',
  ];

  let lastFileId: string | undefined;
  for (const seg of segments) {
    if (seg.sourceFileId && seg.sourceFileId !== lastFileId) {
      lastFileId = seg.sourceFileId;
      const fname = fileMap.get(seg.sourceFileId) || seg.sourceFileId;
      lines.push(`--- Arquivo: ${fname} ---`);
    }

    const timePart =
      seg.hasReliableTimestamps && typeof seg.startMs === 'number'
        ? `[${formatMsClock(seg.startMs)}${typeof seg.endMs === 'number' ? `–${formatMsClock(seg.endMs)}` : ''}] `
        : typeof seg.startedAtSeconds === 'number'
          ? `[${formatMsClock(seg.startedAtSeconds * 1000)}] `
          : '';

    const speaker = seg.speakerLabel || seg.speakerId || '';
    const prefix = speaker ? `${speaker}: ` : '';
    lines.push(`${timePart}${prefix}${seg.text}`);
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function buildSrtTranscript(segments: TranscriptSegment[]): string {
  const timed = segments.filter(
    (seg) =>
      !seg.isGap &&
      seg.hasReliableTimestamps === true &&
      typeof seg.startMs === 'number' &&
      typeof seg.endMs === 'number' &&
      seg.endMs > seg.startMs
  );

  return (
    timed
      .map((seg, idx) => {
        const speaker = seg.speakerLabel || seg.speakerId || '';
        const text = speaker ? `${speaker}: ${seg.text}` : seg.text;
        return `${idx + 1}\n${formatSrtTime(seg.startMs!)} --> ${formatSrtTime(seg.endMs!)}\n${text}`;
      })
      .join('\n\n') + '\n'
  );
}

export function buildVttTranscript(segments: TranscriptSegment[]): string {
  const timed = segments.filter(
    (seg) =>
      !seg.isGap &&
      seg.hasReliableTimestamps === true &&
      typeof seg.startMs === 'number' &&
      typeof seg.endMs === 'number' &&
      seg.endMs > seg.startMs
  );

  const cues = timed
    .map((seg) => {
      const speaker = seg.speakerLabel || seg.speakerId || '';
      const text = speaker ? `<v ${speaker}>${seg.text}` : seg.text;
      return `${formatVttTime(seg.startMs!)} --> ${formatVttTime(seg.endMs!)}\n${text}`;
    })
    .join('\n\n');

  return `WEBVTT\n\n${cues}\n`;
}

function sanitizeDownloadBaseName(title: string): string {
  const normalized = (title || 'reuniao')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return normalized || 'reuniao';
}

export function downloadTranscriptFile(params: {
  format: 'txt' | 'srt' | 'vtt';
  meetingTitle: string;
  segments: TranscriptSegment[];
  files?: RecordingFile[];
}): void {
  const { format, meetingTitle, segments, files = [] } = params;
  const base = sanitizeDownloadBaseName(meetingTitle);

  let content = '';
  let mime = 'text/plain;charset=utf-8';
  if (format === 'txt') {
    content = buildTxtTranscript(meetingTitle, segments, files);
  } else if (format === 'srt') {
    content = buildSrtTranscript(segments);
    mime = 'application/x-subrip;charset=utf-8';
  } else {
    content = buildVttTranscript(segments);
    mime = 'text/vtt;charset=utf-8';
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${base}-transcricao.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
