/** Page number label formatting (pure). */
export type NumberPosition = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
export type NumberFormat = 'n' | 'page-n' | 'n-of-total' | 'page-n-of-total';

/** The part between the prefix and the suffix. */
export function pageNumber(n: number, total: number, format: NumberFormat): string {
  return format === 'page-n' ? `Page ${n}` : format === 'n-of-total' ? `${n} of ${total}` : format === 'page-n-of-total' ? `Page ${n} of ${total}` : `${n}`;
}

