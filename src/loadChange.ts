// % change in load, shown wherever load is displayed (#142). Green for more load, red for less.

export type ChangeTone = "up" | "down" | "flat";

export interface LoadChange {
  text: string; // "+25%", "-10%", "0%"
  tone: ChangeTone;
}

export function loadChange(pct: number | null | undefined): LoadChange | null {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
  const r = Math.round(pct);
  return { text: `${r > 0 ? "+" : r < 0 ? "-" : ""}${Math.abs(r)}%`, tone: r > 0 ? "up" : r < 0 ? "down" : "flat" };
}

// % of `now` over `before`; null when there is no earlier load to compare with.
export function pctChange(now: number, before: number): number | null {
  return before > 0 ? Math.round((now / before - 1) * 100) : null;
}

// "+25% vs previous week" - the label always says what it is compared with.
export function changeLabel(pct: number | null | undefined, versus: string): string | null {
  const c = loadChange(pct);
  return c ? `${c.text} vs ${versus}` : null;
}
