// 星图资料流量台账：所有星表/标签请求统一经此 fetch 包装，
// 按实收字节（response.arrayBuffer 的 byteLength）逐条记录，重复响应照计。
export interface TrafficEntry {
  url: string;
  bytes: number;
  at: number;
}

const entries: TrafficEntry[] = [];
const listeners = new Set<() => void>();

export function trafficEntries(): readonly TrafficEntry[] {
  return entries;
}

export function trafficBytes(): number {
  return entries.reduce((n, e) => n + e.bytes, 0);
}

export function subscribeTraffic(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function fetchSky(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`资料无法读取：${url}`);
  const buf = await res.arrayBuffer();
  entries.push({ url, bytes: buf.byteLength, at: performance.now() });
  for (const fn of listeners) fn();
  return buf;
}
