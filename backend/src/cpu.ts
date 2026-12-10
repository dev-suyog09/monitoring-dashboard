import { ResourceGraphClient } from '@azure/arm-resourcegraph';
import type { TokenCredential } from '@azure/identity';
import { graphAll } from './azure.js';

/**
 * CPU usage of the bot instances. The bots are Azure Cloud Services; Azure Monitor reports "Percentage CPU" for every role instance
 * (dimension RoleInstanceId). The bots' own Application Insights carries no CPU, so this is the only source.
 *
 * ON DEMAND ONLY, like everything else that reads from Azure here: it runs when someone checks bots or opens a customer.
 */
const ARM = 'https://management.azure.com';
export const CPU_KEY = 'cpu';
/** Monitor intervals this metric supports, in minutes. */
const INTERVALS_MIN = [1, 5, 15, 30, 60, 360];
/** At or above this a bot is flagged as busy (a healthy idle bot sits around 2-5%). */
export const CPU_WARN = 70;
export const CPU_HIGH = 90;

export interface CpuPoint {
  t: string;
  avg: number | null;
  max: number | null;
  min: number | null;
}

export interface CpuSummary {
  /** Newest average reading. */
  now: number | null;
  /** Mean of the averages over the window. */
  avg: number | null;
  /** Highest single reading in the window. */
  peak: number | null;
  /** Time of the newest reading (Azure Monitor lags a few minutes). */
  at: string | null;
}

export const EMPTY_CPU: CpuSummary = { now: null, avg: null, peak: null, at: null };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

/** Window length -> a Monitor interval that gives about 70 points (the largest supported one that is not coarser than that). */
export function cpuIntervalMin(hours: number): number {
  const target = Math.max(1, Math.round((hours * 60) / 72));
  return [...INTERVALS_MIN].reverse().find((m) => m <= target) ?? 1;
}
const isoInterval = (min: number): string => (min % 60 === 0 ? `PT${min / 60}H` : `PT${min}M`);

/** A cloud service resource id exactly as Azure writes it; anything else is never put into a request. */
const SERVICE_ID = /^\/subscriptions\/[0-9a-f-]{36}\/resourcegroups\/[\w.()-]+\/providers\/microsoft\.compute\/cloudservices\/[\w.-]+$/i;
export const isServiceId = (v: unknown): v is string => typeof v === 'string' && SERVICE_ID.test(v);

export function cpuUrl(serviceId: string, hours: number, now = Date.now()): string {
  if (!isServiceId(serviceId)) throw new Error('bad cloud service id');
  const from = new Date(now - hours * 3_600_000).toISOString().slice(0, 19) + 'Z';
  const to = new Date(now).toISOString().slice(0, 19) + 'Z';
  return (
    `${ARM}${serviceId}/providers/microsoft.insights/metrics?api-version=2018-01-01&metricnames=Percentage%20CPU` +
    `&aggregation=Average,Maximum,Minimum&interval=${isoInterval(cpuIntervalMin(hours))}&timespan=${from}/${to}` +
    `&$filter=RoleInstanceId%20eq%20'*'`
  );
}

interface MonitorBody {
  value?: Array<{
    timeseries?: Array<{
      metadatavalues?: Array<{ name?: { value?: string }; value?: string }>;
      data?: Array<{ timeStamp?: string; average?: number; maximum?: number; minimum?: number }>;
    }>;
  }>;
}

/** The Azure Monitor answer -> readings per role instance (oldest first). */
export function parseCpu(body: unknown): Map<string, CpuPoint[]> {
  const out = new Map<string, CpuPoint[]>();
  for (const ts of (body as MonitorBody | null)?.value?.[0]?.timeseries ?? []) {
    const inst = ts.metadatavalues?.find((m) => m.name?.value?.toLowerCase() === 'roleinstanceid')?.value;
    if (!inst) continue;
    const pts: CpuPoint[] = [];
    for (const d of ts.data ?? []) {
      if (typeof d.timeStamp !== 'string') continue;
      const p = { t: d.timeStamp, avg: num(d.average), max: num(d.maximum), min: num(d.minimum) };
      if (p.avg !== null || p.max !== null) pts.push(p);
    }
    pts.sort((a, b) => a.t.localeCompare(b.t));
    out.set(inst, [...(out.get(inst) ?? []), ...pts]);
  }
  return out;
}

export function summarizeCpu(points: CpuPoint[] | undefined): CpuSummary {
  const pts = (points ?? []).filter((p) => p.avg !== null || p.max !== null);
  if (pts.length === 0) return EMPTY_CPU;
  const avgs = pts.map((p) => p.avg).filter((v): v is number => v !== null);
  const peaks = pts.map((p) => p.max ?? p.avg).filter((v): v is number => v !== null);
  const newest = [...pts].reverse().find((p) => p.avg !== null) ?? pts[pts.length - 1]!;
  return {
    now: round1(newest.avg),
    avg: avgs.length ? round1(avgs.reduce((a, b) => a + b, 0) / avgs.length) : null,
    peak: peaks.length ? round1(Math.max(...peaks)) : null,
    at: newest.t,
  };
}

/** "MicrosoftTeams.RecordingService_IN_12" and "RecordingService_IN_12" are the same bot: compare on the IN_n tail. */
export const instanceKey = (name: string): string => {
  const m = /(IN_\d+)$/i.exec(name);
  return (m ? m[1]! : name).toLowerCase();
};

/**
 * Two bots (cloud services) in one recording group can both have an `IN_0`, and the call numbers do not say which of them they
 * belong to. When names collide the busier reading wins (never an invented, lower one), so a hot bot is not hidden.
 */
export function mergeCpu(into: Map<string, CpuPoint[]>, more: Map<string, CpuPoint[]>): Map<string, CpuPoint[]> {
  for (const [k, pts] of more) {
    const mine = into.get(k);
    if (!mine || (summarizeCpu(pts).peak ?? -1) > (summarizeCpu(mine).peak ?? -1)) into.set(k, pts);
  }
  return into;
}

/** Rows in the same shape the Application Insights series uses, so the existing chart code shapes them. */
export function cpuRows(byInstance: Map<string, CpuPoint[]>, agg: 'max' | 'avg' | 'min'): Record<string, unknown>[] {
  const field = agg === 'max' ? 'max' : agg === 'min' ? 'min' : 'avg';
  const rows: Record<string, unknown>[] = [];
  for (const [inst, pts] of byInstance)
    for (const p of pts) rows.push({ timestamp: p.t, cloud_RoleInstance: inst, v: p[field] ?? p.avg, t: p.t });
  return rows.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
}

// ---------------------------------------------------------------- Azure calls

export class CpuDenied extends Error {}

/** Readings of every instance of one cloud service. Throws CpuDenied on 401/403, Error on anything else. */
export async function fetchCpu(cred: TokenCredential, serviceId: string, hours: number): Promise<Map<string, CpuPoint[]>> {
  const url = cpuUrl(serviceId, hours);
  for (let attempt = 0; ; attempt++) {
    const token = await cred.getToken(`${ARM}/.default`);
    if (!token) throw new Error('no token');
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token.token}` }, signal: AbortSignal.timeout(40_000) });
    if (res.status === 401 || res.status === 403) throw new CpuDenied();
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      const wait = Number(res.headers.get('retry-after')) * 1000 || 1500 * 2 ** attempt;
      await new Promise((r) => setTimeout(r, Math.min(wait, 8000)));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseCpu(await res.json());
  }
}

export interface CloudServiceRef {
  id: string;
  name: string;
  resourceGroup: string;
}

/** Which bots a subscription has changes rarely: remember the answer for 10 minutes. */
const servicesCache = new Map<string, { at: number; list: Promise<CloudServiceRef[]> }>();
const SERVICES_TTL_MS = 10 * 60_000;

export function findCloudServices(cred: TokenCredential, subscriptionId: string): Promise<CloudServiceRef[]> {
  const hit = servicesCache.get(subscriptionId);
  if (hit && Date.now() - hit.at < SERVICES_TTL_MS) return hit.list;
  const list = (async () => {
    const found = await graphAll(
      new ResourceGraphClient(cred),
      `Resources | where type =~ 'microsoft.compute/cloudservices' | project id, name, resourceGroup | order by resourceGroup asc`,
      [subscriptionId],
    );
    return found.filter((r) => isServiceId(r.id)).map((r) => ({ id: r.id!, name: r.name!, resourceGroup: r.resourceGroup! }));
  })();
  servicesCache.set(subscriptionId, { at: Date.now(), list });
  list.catch(() => servicesCache.delete(subscriptionId)); // never remember a failure
  return list;
}
