/** Append a final segment to the committed text with sane spacing. */
export function joinText(prev: string, next: string): string {
  if (!prev) return next.trim();
  if (!next) return prev;
  // Server already supplies spacing → keep it verbatim.
  if (/\s$/.test(prev) || /^\s/.test(next)) return (prev + next).replace(/\s{2,}/g, " ");
  // No space before closing punctuation.
  if (/^[.,!?;:…)\]}%]/.test(next)) return prev + next;
  return `${prev} ${next}`;
}

export const countWords = (t: string): number => (t.trim() ? t.trim().split(/\s+/).length : 0);
