import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  convertInchesToTwip,
} from 'docx';
import {
  ACTION_PRIORITY_LABELS,
  ACTION_STATUS_LABELS,
  MEETING_IMPORT_STATUS_LABELS,
  MEETING_STATUS_LABELS,
  type ActionItem,
  type Meeting,
  type TranscriptSegment,
} from '../models/entities';
import {
  GAP_KIND_LABELS,
  PROPOSAL_STATUS_LABELS,
  type StructuredMinutesDocument,
} from '../models/minutes';
import {
  formatDatePtBr,
  formatDateTimePtBr,
  formatDurationClock,
} from '../models/formatters';

export interface MinutesExportPayload {
  meeting: Meeting;
  document: StructuredMinutesDocument;
  /** Itens de ação do Plano de ação — serão filtrados estritamente por meeting.id. */
  actionItems: ActionItem[];
  source: 'manual' | 'ai_assisted';
  modelUsed: string | null;
  workspaceName?: string;
  segmentsById?: Map<string, { segment: TranscriptSegment; index: number }>;
  includeSegmentRefs?: boolean;
  exportedAtIso?: string;
}

export function isMinutesDraft(doc: StructuredMinutesDocument): boolean {
  return doc.approval.status !== 'approved';
}

export function buildMinutesFileName(
  meeting: Meeting,
  doc: StructuredMinutesDocument,
  extension: 'md' | 'docx'
): string {
  const slug = (doc.title || meeting.title || 'reuniao')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const datePart = doc.date || meeting.scheduledAt.slice(0, 10) || 'sem-data';
  const statusPart = isMinutesDraft(doc) ? 'minuta' : 'aprovada';
  return `ata-${slug || 'reuniao'}-${datePart}-${statusPart}.${extension}`;
}

export function formatSegmentRefLabels(
  ids: string[],
  segmentsById?: Map<string, { segment: TranscriptSegment; index: number }>
): string[] {
  if (!ids || ids.length === 0) return [];
  const unique = Array.from(new Set(ids.filter(Boolean)));
  return unique.map((id) => {
    const entry = segmentsById?.get(id);
    return entry ? `#${entry.index + 1}` : id.slice(0, 10);
  });
}

function escapeMdCell(raw: string): string {
  return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function getScopedActionItems(payload: MinutesExportPayload): ActionItem[] {
  return payload.actionItems.filter((a) => a.meetingId === payload.meeting.id);
}

/**
 * Gera documento completo em Markdown (.md) apenas para a reunião selecionada.
 */
export function generateMinutesMarkdown(payload: MinutesExportPayload): string {
  const { meeting, document: doc, source, modelUsed, segmentsById } = payload;
  const includeRefs = payload.includeSegmentRefs !== false;
  const draft = isMinutesDraft(doc);
  const actions = getScopedActionItems(payload);
  const exportedAt = formatDateTimePtBr(payload.exportedAtIso ?? new Date().toISOString());

  const refsSuffix = (ids: string[]) => {
    if (!includeRefs) return '';
    const labels = formatSegmentRefLabels(ids, segmentsById);
    return labels.length > 0 ? ` *(Trechos: ${labels.join(', ')})*` : '';
  };

  const refsCell = (ids: string[]) => {
    if (!includeRefs) return '—';
    const labels = formatSegmentRefLabels(ids, segmentsById);
    return labels.length > 0 ? labels.join(', ') : '—';
  };

  const lines: string[] = [];

  if (draft) {
    lines.push('> **⚠️ MINUTA — NÃO APROVADA**');
    lines.push(
      '> Este documento está em revisão e ainda não recebeu aprovação explícita. Não substitui a ata final aprovada.'
    );
    lines.push('');
  } else {
    lines.push('> **ATA FINAL APROVADA**');
    lines.push('');
  }

  lines.push(`# ${draft ? '[MINUTA] ' : ''}Ata de Reunião — ${doc.title || meeting.title}`);
  lines.push('');

  lines.push('## 1. Metadados da reunião');
  lines.push('');
  lines.push('| Campo | Informação |');
  lines.push('| --- | --- |');
  lines.push(
    `| Status do documento | **${draft ? 'MINUTA — não aprovada' : 'Ata final aprovada'}** |`
  );
  lines.push(`| Reunião | ${escapeMdCell(doc.title || meeting.title)} |`);
  lines.push(`| ID da reunião | \`${meeting.id}\` |`);
  if (payload.workspaceName) {
    lines.push(`| Workspace | ${escapeMdCell(payload.workspaceName)} |`);
  }
  lines.push(`| Data | ${doc.date ? formatDatePtBr(doc.date) : formatDatePtBr(meeting.scheduledAt.slice(0, 10))} |`);
  lines.push(`| Horário | ${doc.startTime || 'A definir'} – ${doc.endTime || 'A definir'} |`);
  lines.push(`| Duração registrada | ${formatDurationClock(meeting.elapsedSeconds)} |`);
  lines.push(`| Modalidade | ${escapeMdCell(doc.modality)} |`);
  lines.push(`| Status da reunião | ${MEETING_STATUS_LABELS[meeting.status]} |`);
  if (meeting.importStatus && meeting.importStatus !== 'none') {
    lines.push(`| Importação de gravação | ${MEETING_IMPORT_STATUS_LABELS[meeting.importStatus]} |`);
  }
  lines.push(`| Local / Link | ${escapeMdCell(doc.locationOrLink || 'A definir')} |`);
  lines.push(`| Objetivo | ${escapeMdCell(doc.objective || 'A definir')} |`);
  lines.push(
    `| Origem da ata | ${source === 'ai_assisted' ? `Assistida por IA (${modelUsed || 'Gemini'})` : 'Manual'} |`
  );
  lines.push(`| Exportado em | ${exportedAt} |`);
  lines.push('');

  if (meeting.importStatus === 'partial') {
    lines.push(
      '> **Atenção (importação parcial):** esta reunião possui blocos ou arquivos de gravação com falha/lacuna. Verifique a seção de Lacunas e conflitos.'
    );
    lines.push('');
  }

  lines.push('## 2. Participantes confirmados');
  lines.push('');
  if (doc.confirmedParticipants.length > 0) {
    lines.push('| Nome | Função / Papel | Organizador |');
    lines.push('| --- | --- | --- |');
    for (const p of doc.confirmedParticipants) {
      lines.push(
        `| ${escapeMdCell(p.name)} | ${escapeMdCell(p.role || '—')} | ${p.isOrganizer ? 'Sim' : 'Não'} |`
      );
    }
  } else {
    lines.push('_Nenhum participante confirmado informado._');
  }
  lines.push('');

  lines.push('## 3. Pauta');
  lines.push('');
  if (doc.agenda.length > 0) {
    doc.agenda.forEach((item, idx) => lines.push(`${idx + 1}. ${item}`));
  } else {
    lines.push('_Pauta não informada._');
  }
  lines.push('');

  lines.push('## 4. Resumo executivo');
  lines.push('');
  lines.push(doc.executiveSummary?.trim() || '_Não preenchido._');
  lines.push('');

  lines.push('## 5. Discussão por assunto');
  lines.push('');
  if (doc.discussionByTopic.length > 0) {
    for (const topic of doc.discussionByTopic) {
      lines.push(`### ${topic.topic}`);
      if (topic.summary) lines.push(topic.summary);
      for (const kp of topic.keyPoints) {
        lines.push(`- ${kp}`);
      }
      if (includeRefs) {
        const labels = formatSegmentRefLabels(topic.sourceSegmentIds, segmentsById);
        if (labels.length > 0) {
          lines.push(`_Evidências: trechos ${labels.join(', ')}_`);
        }
      }
      lines.push('');
    }
  } else {
    lines.push('_Nenhum assunto registrado._');
    lines.push('');
  }

  lines.push('## 6. Propostas (não decididas)');
  lines.push('');
  if (doc.proposals.length > 0) {
    for (const p of doc.proposals) {
      lines.push(
        `- ${p.description} — **Status:** ${PROPOSAL_STATUS_LABELS[p.status]} · **Proponente:** ${p.proposedBy || 'A definir'}${refsSuffix(p.sourceSegmentIds)}`
      );
    }
  } else {
    lines.push('_Nenhuma proposta registrada._');
  }
  lines.push('');

  lines.push('## 7. Decisões');
  lines.push('');
  if (doc.decisions.length > 0) {
    lines.push('| Decisão | Responsável | Justificativa | Evidências |');
    lines.push('| --- | --- | --- | --- |');
    for (const d of doc.decisions) {
      lines.push(
        `| ${escapeMdCell(d.description)} | ${escapeMdCell(d.owner || 'A definir')} | ${escapeMdCell(d.rationale || '—')} | ${refsCell(d.sourceSegmentIds)} |`
      );
    }
  } else {
    lines.push('_Nenhuma decisão registrada._');
  }
  lines.push('');

  lines.push('## 8. Encaminhamentos');
  lines.push('');
  if (doc.referrals.length > 0) {
    for (const r of doc.referrals) {
      lines.push(
        `- ${r.description} — **Responsável:** ${r.owner || 'A definir'}${refsSuffix(r.sourceSegmentIds)}`
      );
    }
  } else {
    lines.push('_Nenhum encaminhamento registrado._');
  }
  lines.push('');

  lines.push('## 9. Plano de ação cadastrado');
  lines.push('');
  if (actions.length > 0) {
    lines.push('| Tarefa | Responsável | Prazo | Prioridade | Status | Evidências |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const a of actions) {
      const prazo = a.dueDate
        ? formatDatePtBr(a.dueDate)
        : a.dueDateExpression
          ? `${a.dueDateExpression} (relativo)`
          : 'A definir';
      const titleWithDesc = a.description ? `**${a.title}** — ${a.description}` : `**${a.title}**`;
      lines.push(
        `| ${escapeMdCell(titleWithDesc)} | ${escapeMdCell(a.assigneeName || 'A definir')} | ${escapeMdCell(prazo)} | ${ACTION_PRIORITY_LABELS[a.priority]} | ${ACTION_STATUS_LABELS[a.status]} | ${refsCell(a.sourceSegmentIds ?? [])} |`
      );
    }
  } else {
    lines.push('_Nenhuma tarefa cadastrada no Plano de ação para esta reunião._');
  }
  lines.push('');

  if (doc.suggestedTasks.length > 0) {
    lines.push('### Tarefas sugeridas na ata');
    lines.push('');
    lines.push('| Sugestão | Responsável | Prazo original | Data absoluta | Situação | Evidências |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const t of doc.suggestedTasks) {
      lines.push(
        `| ${escapeMdCell(t.title)} | ${escapeMdCell(t.assigneeName || 'A definir')} | ${escapeMdCell(t.dueDateExpression || 'A definir')} | ${t.dueDateIso ? formatDatePtBr(t.dueDateIso) : 'A definir'} | ${t.addedToActionPlan ? 'Cadastrada no plano' : 'Aguardando confirmação'} | ${refsCell(t.sourceSegmentIds)} |`
      );
    }
    lines.push('');
  }

  lines.push('## 10. Pendências');
  lines.push('');
  if (doc.pendingItems.length > 0) {
    for (const item of doc.pendingItems) {
      lines.push(
        `- ${item.description} — **Responsável:** ${item.owner || 'A definir'}${refsSuffix(item.sourceSegmentIds)}`
      );
    }
  } else {
    lines.push('_Nenhuma pendência registrada._');
  }
  lines.push('');

  lines.push('## 11. Lacunas e conflitos');
  lines.push('');
  if (doc.gapsAndConflicts.length > 0) {
    for (const g of doc.gapsAndConflicts) {
      lines.push(
        `- **[${GAP_KIND_LABELS[g.kind]}]** ${g.description}${refsSuffix(g.sourceSegmentIds)}`
      );
    }
  } else {
    lines.push('_Nenhuma lacuna ou conflito sinalizado._');
  }
  lines.push('');

  lines.push('## 12. Aprovação');
  lines.push('');
  if (draft) {
    lines.push('- **Status:** **MINUTA — não aprovada**');
    lines.push(`- **Revisão atual:** ${doc.approval.revisionCount}`);
    lines.push('- **Aprovado por:** ______________________________');
    lines.push('- **Data / hora da aprovação:** ____/____/______ às ____:____');
    lines.push('- **Assinatura / visto:** ______________________________');
    if (doc.approval.note) {
      lines.push(`- **Observações:** ${doc.approval.note}`);
    }
  } else {
    lines.push('- **Status:** **Aprovada (ata final)**');
    lines.push(`- **Aprovado por:** ${doc.approval.approvedBy || 'Não informado'}`);
    lines.push(
      `- **Data / hora da aprovação:** ${doc.approval.approvedAt ? formatDateTimePtBr(doc.approval.approvedAt) : 'Não informada'}`
    );
    lines.push(`- **Revisão:** ${doc.approval.revisionCount}`);
    if (doc.approval.note) {
      lines.push(`- **Observações:** ${doc.approval.note}`);
    }
  }
  lines.push('');
  lines.push('---');
  lines.push(`_Exportado pelo Meeting AI em ${exportedAt} · Escopo: somente reunião \`${meeting.id}\`._`);

  return lines.join('\n');
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function downloadMinutesMarkdown(payload: MinutesExportPayload): string {
  const md = generateMinutesMarkdown(payload);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const fileName = buildMinutesFileName(payload.meeting, payload.document, 'md');
  triggerBlobDownload(blob, fileName);
  return fileName;
}

// ============================================================================
// Exportação DOCX real (OOXML via biblioteca `docx` — nunca HTML renomeado)
// ============================================================================

const BORDER_COLOR = 'CBD5E1';
const HEADER_BG = 'EEF2FF';
const ACCENT_HEX = '4338CA';
const INK_HEX = '0F172A';
const MUTED_HEX = '475569';
const DRAFT_BG = 'FEF3C7';
const DRAFT_BORDER = 'D97706';
const DRAFT_INK = '92400E';
const APPROVED_BG = 'D1FAE5';
const APPROVED_BORDER = '059669';
const APPROVED_INK = '065F46';

const CELL_BORDERS = {
  top: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
  left: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
  right: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
};

const CELL_MARGINS = {
  top: convertInchesToTwip(0.06),
  bottom: convertInchesToTwip(0.06),
  left: convertInchesToTwip(0.09),
  right: convertInchesToTwip(0.09),
};

function makeSectionHeading(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 260, after: 100 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 6, color: 'C7D2FE' },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 24, // 12pt
        color: ACCENT_HEX,
        font: 'Calibri',
      }),
    ],
  });
}

function makeBodyParagraph(text: string, opts?: { italic?: boolean; color?: string; spaceAfter?: number }): Paragraph {
  return new Paragraph({
    spacing: { after: opts?.spaceAfter ?? 90 },
    children: [
      new TextRun({
        text,
        italics: opts?.italic,
        size: 20, // 10pt
        color: opts?.color ?? INK_HEX,
        font: 'Calibri',
      }),
    ],
  });
}

function makeBullet(runs: TextRun[]): Paragraph {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 60 },
    children: runs,
  });
}

function makeStyledTable(headers: string[], rows: string[][], columnWidthsPct?: number[]): Table {
  const colCount = headers.length;
  const pcts =
    columnWidthsPct && columnWidthsPct.length === colCount
      ? columnWidthsPct
      : headers.map(() => Math.floor(100 / colCount));

  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map(
      (h, idx) =>
        new TableCell({
          width: { size: pcts[idx], type: WidthType.PERCENTAGE },
          shading: { type: ShadingType.CLEAR, fill: HEADER_BG },
          borders: CELL_BORDERS,
          margins: CELL_MARGINS,
          children: [
            new Paragraph({
              children: [
                new TextRun({
                  text: h,
                  bold: true,
                  size: 18, // 9pt
                  color: '1E293B',
                  font: 'Calibri',
                }),
              ],
            }),
          ],
        })
    ),
  });

  const bodyRows = rows.map(
    (row, rIdx) =>
      new TableRow({
        children: row.map(
          (cellText, cIdx) =>
            new TableCell({
              width: { size: pcts[cIdx], type: WidthType.PERCENTAGE },
              shading:
                rIdx % 2 === 1
                  ? { type: ShadingType.CLEAR, fill: 'F8FAFC' }
                  : undefined,
              borders: CELL_BORDERS,
              margins: CELL_MARGINS,
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: cellText,
                      size: 18, // 9pt
                      color: INK_HEX,
                      font: 'Calibri',
                    }),
                  ],
                }),
              ],
            })
        ),
      })
  );

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...bodyRows],
  });
}

function makeCalloutBox(title: string, subtitle: string, bg: string, borderHex: string, inkHex: string): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: bg },
            borders: {
              top: { style: BorderStyle.SINGLE, size: 8, color: borderHex },
              bottom: { style: BorderStyle.SINGLE, size: 8, color: borderHex },
              left: { style: BorderStyle.SINGLE, size: 24, color: borderHex },
              right: { style: BorderStyle.SINGLE, size: 8, color: borderHex },
            },
            margins: {
              top: convertInchesToTwip(0.09),
              bottom: convertInchesToTwip(0.09),
              left: convertInchesToTwip(0.14),
              right: convertInchesToTwip(0.14),
            },
            children: [
              new Paragraph({
                spacing: { after: 30 },
                children: [
                  new TextRun({
                    text: title,
                    bold: true,
                    size: 20,
                    color: inkHex,
                    font: 'Calibri',
                  }),
                ],
              }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: subtitle,
                    size: 18,
                    color: inkHex,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

/**
 * Constrói um arquivo DOCX OOXML real (ZIP com word/document.xml) usando `docx`.
 */
export function buildMinutesDocxDocument(payload: MinutesExportPayload): Document {
  const { meeting, document: doc, source, modelUsed, segmentsById } = payload;
  const includeRefs = payload.includeSegmentRefs !== false;
  const draft = isMinutesDraft(doc);
  const actions = getScopedActionItems(payload);
  const exportedAt = formatDateTimePtBr(payload.exportedAtIso ?? new Date().toISOString());
  const titleText = doc.title || meeting.title;

  const refsText = (ids: string[]) => {
    if (!includeRefs) return '—';
    const labels = formatSegmentRefLabels(ids, segmentsById);
    return labels.length > 0 ? labels.join(', ') : '—';
  };

  const children: Array<Paragraph | Table> = [];

  // Banner de status obrigatório
  children.push(
    draft
      ? makeCalloutBox(
          'MINUTA — NÃO APROVADA',
          'Este documento encontra-se em revisão e não recebeu aprovação explícita. Não substitui a ata final aprovada.',
          DRAFT_BG,
          DRAFT_BORDER,
          DRAFT_INK
        )
      : makeCalloutBox(
          'ATA FINAL APROVADA',
          `Aprovada por ${doc.approval.approvedBy || 'responsável não informado'} em ${
            doc.approval.approvedAt ? formatDateTimePtBr(doc.approval.approvedAt) : 'data não informada'
          } (Revisão nº ${doc.approval.revisionCount}).`,
          APPROVED_BG,
          APPROVED_BORDER,
          APPROVED_INK
        )
  );

  // Título principal
  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { before: 220, after: 40 },
      children: [
        new TextRun({
          text: `${draft ? '[MINUTA] ' : ''}${titleText}`,
          bold: true,
          size: 36, // 18pt
          color: INK_HEX,
          font: 'Calibri',
        }),
      ],
    })
  );

  children.push(
    new Paragraph({
      spacing: { after: 180 },
      children: [
        new TextRun({
          text: `Ata de Reunião · ${payload.workspaceName || 'Meeting AI'} · Reunião ID: ${meeting.id}`,
          size: 18,
          color: MUTED_HEX,
          font: 'Calibri',
        }),
      ],
    })
  );

  // 1. Metadados
  children.push(makeSectionHeading('1. Metadados da reunião'));
  const metaRows: string[][] = [
    ['Status do documento', draft ? 'MINUTA — não aprovada' : 'Ata final aprovada'],
    [
      'Data',
      doc.date ? formatDatePtBr(doc.date) : formatDatePtBr(meeting.scheduledAt.slice(0, 10)),
    ],
    ['Horário', `${doc.startTime || 'A definir'} – ${doc.endTime || 'A definir'}`],
    ['Duração registrada', formatDurationClock(meeting.elapsedSeconds)],
    ['Modalidade', doc.modality],
    ['Status da reunião', MEETING_STATUS_LABELS[meeting.status]],
    ['Local / Link', doc.locationOrLink || 'A definir'],
    ['Objetivo', doc.objective || 'A definir'],
    [
      'Origem da ata',
      source === 'ai_assisted' ? `Assistida por IA (${modelUsed || 'Gemini'})` : 'Manual',
    ],
    ['Exportado em', exportedAt],
  ];
  if (meeting.importStatus && meeting.importStatus !== 'none') {
    metaRows.splice(6, 0, [
      'Importação de gravação',
      MEETING_IMPORT_STATUS_LABELS[meeting.importStatus],
    ]);
  }
  children.push(makeStyledTable(['Campo', 'Informação'], metaRows, [30, 70]));

  if (meeting.importStatus === 'partial') {
    children.push(new Paragraph({ spacing: { before: 100 } }));
    children.push(
      makeCalloutBox(
        'Aviso de importação parcial',
        'Esta reunião possui blocos ou arquivos de gravação com falha/lacuna. Consulte a seção de Lacunas e conflitos.',
        DRAFT_BG,
        DRAFT_BORDER,
        DRAFT_INK
      )
    );
  }

  // 2. Participantes confirmados
  children.push(makeSectionHeading('2. Participantes confirmados'));
  if (doc.confirmedParticipants.length > 0) {
    children.push(
      makeStyledTable(
        ['Nome', 'Função / Papel', 'Organizador'],
        doc.confirmedParticipants.map((p) => [
          p.name,
          p.role || '—',
          p.isOrganizer ? 'Sim' : 'Não',
        ]),
        [45, 40, 15]
      )
    );
  } else {
    children.push(
      makeBodyParagraph('Nenhum participante confirmado informado.', {
        italic: true,
        color: MUTED_HEX,
      })
    );
  }

  // 3. Pauta
  children.push(makeSectionHeading('3. Pauta'));
  if (doc.agenda.length > 0) {
    doc.agenda.forEach((item, idx) => {
      children.push(makeBodyParagraph(`${idx + 1}. ${item}`, { spaceAfter: 50 }));
    });
  } else {
    children.push(makeBodyParagraph('Pauta não informada.', { italic: true, color: MUTED_HEX }));
  }

  // 4. Resumo executivo
  children.push(makeSectionHeading('4. Resumo executivo'));
  children.push(
    makeBodyParagraph(doc.executiveSummary?.trim() || 'Não preenchido.', {
      italic: !doc.executiveSummary?.trim(),
      color: doc.executiveSummary?.trim() ? INK_HEX : MUTED_HEX,
    })
  );

  // 5. Discussão por assunto
  children.push(makeSectionHeading('5. Discussão por assunto'));
  if (doc.discussionByTopic.length > 0) {
    for (const topic of doc.discussionByTopic) {
      children.push(
        new Paragraph({
          spacing: { before: 120, after: 40 },
          children: [
            new TextRun({
              text: topic.topic,
              bold: true,
              size: 21,
              color: INK_HEX,
              font: 'Calibri',
            }),
          ],
        })
      );
      if (topic.summary) {
        children.push(makeBodyParagraph(topic.summary, { spaceAfter: 50 }));
      }
      for (const kp of topic.keyPoints) {
        children.push(
          makeBullet([new TextRun({ text: kp, size: 19, color: INK_HEX, font: 'Calibri' })])
        );
      }
      if (includeRefs) {
        const labels = formatSegmentRefLabels(topic.sourceSegmentIds, segmentsById);
        if (labels.length > 0) {
          children.push(
            makeBodyParagraph(`Evidências: trechos ${labels.join(', ')}`, {
              italic: true,
              color: MUTED_HEX,
              spaceAfter: 80,
            })
          );
        }
      }
    }
  } else {
    children.push(
      makeBodyParagraph('Nenhum assunto registrado.', { italic: true, color: MUTED_HEX })
    );
  }

  // 6. Propostas (não decididas)
  children.push(makeSectionHeading('6. Propostas (não decididas)'));
  if (doc.proposals.length > 0) {
    children.push(
      makeStyledTable(
        ['Proposta', 'Status', 'Proponente', 'Evidências'],
        doc.proposals.map((p) => [
          p.description,
          PROPOSAL_STATUS_LABELS[p.status],
          p.proposedBy || 'A definir',
          refsText(p.sourceSegmentIds),
        ]),
        [46, 18, 20, 16]
      )
    );
  } else {
    children.push(
      makeBodyParagraph('Nenhuma proposta registrada.', { italic: true, color: MUTED_HEX })
    );
  }

  // 7. Decisões
  children.push(makeSectionHeading('7. Decisões'));
  if (doc.decisions.length > 0) {
    children.push(
      makeStyledTable(
        ['Decisão', 'Responsável', 'Justificativa', 'Evidências'],
        doc.decisions.map((d) => [
          d.description,
          d.owner || 'A definir',
          d.rationale || '—',
          refsText(d.sourceSegmentIds),
        ]),
        [40, 18, 28, 14]
      )
    );
  } else {
    children.push(
      makeBodyParagraph('Nenhuma decisão registrada.', { italic: true, color: MUTED_HEX })
    );
  }

  // 8. Encaminhamentos
  children.push(makeSectionHeading('8. Encaminhamentos'));
  if (doc.referrals.length > 0) {
    for (const r of doc.referrals) {
      const refStr = includeRefs ? refsText(r.sourceSegmentIds) : '—';
      children.push(
        makeBullet([
          new TextRun({ text: r.description, size: 19, color: INK_HEX, font: 'Calibri' }),
          new TextRun({
            text: ` — Responsável: ${r.owner || 'A definir'}${refStr !== '—' ? ` (Trechos: ${refStr})` : ''}`,
            italics: true,
            size: 18,
            color: MUTED_HEX,
            font: 'Calibri',
          }),
        ])
      );
    }
  } else {
    children.push(
      makeBodyParagraph('Nenhum encaminhamento registrado.', { italic: true, color: MUTED_HEX })
    );
  }

  // 9. Plano de ação cadastrado
  children.push(makeSectionHeading('9. Plano de ação cadastrado'));
  if (actions.length > 0) {
    children.push(
      makeStyledTable(
        ['Tarefa', 'Responsável', 'Prazo', 'Prioridade', 'Status', 'Evidências'],
        actions.map((a) => [
          a.description ? `${a.title}\n${a.description}` : a.title,
          a.assigneeName || 'A definir',
          a.dueDate
            ? formatDatePtBr(a.dueDate)
            : a.dueDateExpression
              ? `${a.dueDateExpression} (relativo)`
              : 'A definir',
          ACTION_PRIORITY_LABELS[a.priority],
          ACTION_STATUS_LABELS[a.status],
          refsText(a.sourceSegmentIds ?? []),
        ]),
        [34, 17, 15, 11, 12, 11]
      )
    );
  } else {
    children.push(
      makeBodyParagraph('Nenhuma tarefa cadastrada no Plano de ação para esta reunião.', {
        italic: true,
        color: MUTED_HEX,
      })
    );
  }

  if (doc.suggestedTasks.length > 0) {
    children.push(
      new Paragraph({
        spacing: { before: 160, after: 60 },
        children: [
          new TextRun({
            text: 'Tarefas sugeridas na ata',
            bold: true,
            size: 20,
            color: '334155',
            font: 'Calibri',
          }),
        ],
      })
    );
    children.push(
      makeStyledTable(
        ['Sugestão', 'Responsável', 'Prazo original', 'Data absoluta', 'Situação', 'Evidências'],
        doc.suggestedTasks.map((t) => [
          t.title,
          t.assigneeName || 'A definir',
          t.dueDateExpression || 'A definir',
          t.dueDateIso ? formatDatePtBr(t.dueDateIso) : 'A definir',
          t.addedToActionPlan ? 'Cadastrada' : 'Aguardando confirmação',
          refsText(t.sourceSegmentIds),
        ]),
        [30, 16, 15, 13, 15, 11]
      )
    );
  }

  // 10. Pendências
  children.push(makeSectionHeading('10. Pendências'));
  if (doc.pendingItems.length > 0) {
    children.push(
      makeStyledTable(
        ['Pendência', 'Responsável', 'Evidências'],
        doc.pendingItems.map((p) => [
          p.description,
          p.owner || 'A definir',
          refsText(p.sourceSegmentIds),
        ]),
        [62, 22, 16]
      )
    );
  } else {
    children.push(
      makeBodyParagraph('Nenhuma pendência registrada.', { italic: true, color: MUTED_HEX })
    );
  }

  // 11. Lacunas e conflitos
  children.push(makeSectionHeading('11. Lacunas e conflitos'));
  if (doc.gapsAndConflicts.length > 0) {
    children.push(
      makeStyledTable(
        ['Tipo', 'Descrição', 'Evidências'],
        doc.gapsAndConflicts.map((g) => [
          GAP_KIND_LABELS[g.kind],
          g.description,
          refsText(g.sourceSegmentIds),
        ]),
        [20, 64, 16]
      )
    );
  } else {
    children.push(
      makeBodyParagraph('Nenhuma lacuna ou conflito sinalizado.', { italic: true, color: MUTED_HEX })
    );
  }

  // 12. Campos de aprovação
  children.push(makeSectionHeading('12. Aprovação e registro formal'));
  const approvalRows: string[][] = draft
    ? [
        ['Status', 'MINUTA — não aprovada (pendente de aprovação explícita)'],
        ['Revisão atual', String(doc.approval.revisionCount)],
        ['Aprovado por', '______________________________________________'],
        ['Data e hora', '____ / ____ / ________  às  ____ : ____'],
        ['Assinatura / visto', '______________________________________________'],
        ['Observações', doc.approval.note || '______________________________________________'],
      ]
    : [
        ['Status', 'Ata final aprovada'],
        ['Aprovado por', doc.approval.approvedBy || 'Não informado'],
        [
          'Data e hora',
          doc.approval.approvedAt ? formatDateTimePtBr(doc.approval.approvedAt) : 'Não informada',
        ],
        ['Revisão', String(doc.approval.revisionCount)],
        ['Observações', doc.approval.note || '—'],
      ];
  children.push(makeStyledTable(['Campo', 'Registro'], approvalRows, [28, 72]));

  return new Document({
    creator: 'Meeting AI — Assistente Inteligente de Reuniões',
    title: `${draft ? '[MINUTA] ' : ''}Ata — ${titleText}`,
    description: `Ata exportada exclusivamente da reunião ${meeting.id}`,
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: convertInchesToTwip(0.75),
              right: convertInchesToTwip(0.7),
              bottom: convertInchesToTwip(0.75),
              left: convertInchesToTwip(0.7),
            },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                border: {
                  bottom: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
                },
                spacing: { after: 80 },
                children: [
                  new TextRun({
                    text: `Meeting AI · ${titleText.slice(0, 50)}   |   `,
                    size: 16,
                    color: MUTED_HEX,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    text: draft ? 'MINUTA — NÃO APROVADA' : 'ATA APROVADA',
                    bold: true,
                    size: 16,
                    color: draft ? DRAFT_INK : APPROVED_INK,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                border: {
                  top: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
                },
                spacing: { before: 80 },
                children: [
                  new TextRun({
                    text: `Reunião ${meeting.id} · Exportado em ${exportedAt} · Página `,
                    size: 15,
                    color: MUTED_HEX,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    size: 15,
                    color: MUTED_HEX,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    text: ' de ',
                    size: 15,
                    color: MUTED_HEX,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    children: [PageNumber.TOTAL_PAGES],
                    size: 15,
                    color: MUTED_HEX,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
}

export async function buildMinutesDocxBlob(payload: MinutesExportPayload): Promise<Blob> {
  const doc = buildMinutesDocxDocument(payload);
  return Packer.toBlob(doc);
}

export async function downloadMinutesDocx(payload: MinutesExportPayload): Promise<string> {
  const blob = await buildMinutesDocxBlob(payload);
  const fileName = buildMinutesFileName(payload.meeting, payload.document, 'docx');
  triggerBlobDownload(blob, fileName);
  return fileName;
}
