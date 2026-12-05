/**
 * Consolida texto de blocos consecutivos quando há sobreposição curta (~5s).
 * Remove apenas duplicação exata (normalizada sem pontuação/caixa) na fronteira
 * sufixo(anterior) === prefixo(próximo) entre 3 e 28 palavras, preservando
 * repetições legítimas que ocorram dentro da fala normal.
 */
function normalizeToken(token: string): string {
  return token
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

export function trimBoundaryOverlap(
  previousText: string,
  nextText: string,
  hasOverlapBefore: boolean
): { text: string; removedWords: number } {
  const cleanNext = nextText.trim();
  if (!hasOverlapBefore || !previousText.trim() || !cleanNext) {
    return { text: cleanNext, removedWords: 0 };
  }

  const prevWords = previousText.trim().split(/\s+/);
  const nextWords = cleanNext.split(/\s+/);

  const prevNorm = prevWords.map(normalizeToken);
  const nextNorm = nextWords.map(normalizeToken);

  const maxCheck = Math.min(28, prevWords.length, nextWords.length);
  const minCheck = 3;

  for (let len = maxCheck; len >= minCheck; len--) {
    let matches = true;
    for (let i = 0; i < len; i++) {
      const a = prevNorm[prevNorm.length - len + i];
      const b = nextNorm[i];
      if (!a || !b || a !== b) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const remaining = nextWords.slice(len).join(' ').trim();
      return { text: remaining, removedWords: len };
    }
  }

  return { text: cleanNext, removedWords: 0 };
}
