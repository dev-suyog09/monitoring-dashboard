/** CPU usage of a bot's machine. Same thresholds as the backend (cpu.ts): idle bots sit around 2-5%. */
export const CPU_WARN = 70;
export const CPU_HIGH = 90;

export type CpuLevel = 'ok' | 'warn' | 'bad' | 'none';

export function cpuLevel(pct: number | null | undefined): CpuLevel {
  if (pct === null || pct === undefined) return 'none';
  return pct >= CPU_HIGH ? 'bad' : pct >= CPU_WARN ? 'warn' : 'ok';
}

/** "4%" / "4.5%" (one decimal below 10, where the difference matters) / "–". */
export function fmtCpu(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return '–';
  return `${pct < 10 ? Math.round(pct * 10) / 10 : Math.round(pct)}%`;
}

/** Hover text for one bot: newest reading, average and peak of the last hour. */
export function cpuTitle(i: { cpuPct?: number | null; cpuAvgPct?: number | null; cpuPeakPct?: number | null; cpuAt?: string | null }): string {
  if (i.cpuPct === null || i.cpuPct === undefined) return 'CPU: no reading';
  const at = i.cpuAt ? ` (at ${new Date(i.cpuAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : '';
  return `CPU now ${fmtCpu(i.cpuPct)}${at} · average ${fmtCpu(i.cpuAvgPct)} · peak ${fmtCpu(i.cpuPeakPct)} over the last hour`;
}

/** Width of the bar, in percent: at least a sliver when there is any load so a busy-ish bot is never an empty bar. */
export const barWidth = (pct: number | null | undefined): number => (pct === null || pct === undefined ? 0 : Math.min(100, Math.max(pct > 0 ? 4 : 0, pct)));

/** The busiest instance's CPU (null when none has a reading). */
export function maxCpu(list: Array<{ cpuPct?: number | null }>): number | null {
  const v = list.map((i) => i.cpuPct).filter((x): x is number => typeof x === 'number');
  return v.length ? Math.max(...v) : null;
}
