export function countUnicodeCodePoints(text: string): number {
  return Array.from(text).length;
}

export function truncateUnicodeCodePoints(text: string, maxLength: number): string {
  return Array.from(text).slice(0, maxLength).join('');
}
