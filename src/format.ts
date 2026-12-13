// Number formatting shared by the show_answer text fallback and its view.
// No imports, so the view bundle stays small.

export interface NumberFormat {
  prefix?: string | undefined;
  suffix?: string | undefined;
  decimals?: number | undefined;
}

export function formatValue(v: number, f?: NumberFormat): string {
  const d = f?.decimals ?? (Number.isInteger(v) ? 0 : 1);
  const s = Math.abs(v).toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${v < 0 ? '−' : ''}${f?.prefix ?? ''}${s}${f?.suffix ?? ''}`;
}
