// 低流量资料装载：环片二进制星表 + 每朝向预制标签计划，均按 URL 在会话内缓存，
// 同一资料不重复请求；缓存未命中才走网络（重复响应照计流量，因此绝不多取）。
import { WIDTH, WORLD, type Box, type Star } from './geometry';
import { fetchSky } from './traffic';

const BASE = import.meta.env.BASE_URL + 'sky/';

const sliceCache = new Map<number, Star[]>();
const sliceInflight = new Map<number, Promise<Star[]>>();
const planCache = new Map<number, LabelPlan>();
const planInflight = new Map<number, Promise<LabelPlan>>();

export interface LabelPlan {
  centre: number;
  dotCount: number;
  boxes: Box[]; // 已按星号从大到小排好的保留标签
}

function decodeSlice(slice: number, buf: ArrayBuffer): Star[] {
  const view = new DataView(buf);
  const stars: Star[] = [];
  for (let off = 0; off + 4 <= view.byteLength; off += 4) {
    const id = view.getUint16(off);
    const longitude = slice * WIDTH + view.getUint8(off + 2);
    const packed = view.getUint8(off + 3);
    stars.push({ id, longitude, height: packed >> 1, ink: (packed & 1) as 0 | 1 });
  }
  return stars;
}

function fetchSlice(slice: number): Promise<Star[]> {
  const hit = sliceCache.get(slice);
  if (hit) return Promise.resolve(hit);
  const inflight = sliceInflight.get(slice);
  if (inflight) return inflight;
  const task = fetchSky(`${BASE}cat/s${slice}.bin`)
    .then((buf) => {
      const stars = decodeSlice(slice, buf);
      sliceCache.set(slice, stars);
      sliceInflight.delete(slice);
      return stars;
    })
    .catch((err) => {
      sliceInflight.delete(slice);
      throw err;
    });
  sliceInflight.set(slice, task);
  return task;
}

// 一个朝向窗口覆盖 [origin-120, origin+120) 列，环回处拆成两片。
export function slicesForBearing(centre: number): number[] {
  const origin = centre * 4;
  const mod = (n: number) => ((n % WORLD) + WORLD) % WORLD;
  const first = Math.floor(mod(origin - WIDTH / 2) / WIDTH);
  const second = Math.floor(mod(origin + WIDTH / 2 - 1) / WIDTH);
  return first === second ? [first] : [first, second];
}

// 取当前朝向窗口所需的环片（通常两片），并按星号升序合并。
export async function loadWindowStars(centre: number): Promise<Star[]> {
  const slices = await Promise.all(slicesForBearing(centre).map(fetchSlice));
  return slices.flat().sort((a, b) => a.id - b.id);
}

function decodePlan(centre: number, buf: ArrayBuffer): LabelPlan {
  const view = new DataView(buf);
  const dotCount = view.getUint16(0);
  const count = view.getUint8(2);
  const boxes: Box[] = [];
  for (let i = 0; i < count; i++) {
    const off = 3 + i * 5;
    boxes.push({
      id: view.getUint16(off),
      x: view.getUint8(off + 2),
      y: view.getUint8(off + 3),
      w: 34,
      h: 12,
    });
  }
  return { centre, dotCount, boxes };
}

export function loadLabelPlan(centre: number): Promise<LabelPlan> {
  const hit = planCache.get(centre);
  if (hit) return Promise.resolve(hit);
  const inflight = planInflight.get(centre);
  if (inflight) return inflight;
  const task = fetchSky(`${BASE}lab/${centre}.bin`)
    .then((buf) => {
      const plan = decodePlan(centre, buf);
      planCache.set(centre, plan);
      planInflight.delete(centre);
      return plan;
    })
    .catch((err) => {
      planInflight.delete(centre);
      throw err;
    });
  planInflight.set(centre, task);
  return task;
}

const mod360 = (n: number) => ((n % 360) + 360) % 360;

// 出画后预取相邻朝向的预制标签计划：连转每步只移动 2 度，
// 让下一站的 80ms 网络延迟与当前帧的讲解时间重叠，选择真正到来时即纯缓存命中。
// 只预取标签小文件（约 125B/个），环片星表在相邻朝向间不变，无需预取。
export function prefetchNeighborPlans(centre: number, deltas: number[]): void {
  for (const d of deltas) {
    const c = mod360(centre + d);
    if (!planCache.has(c) && !planInflight.has(c)) {
      loadLabelPlan(c).catch(() => {
        /* 预取失败静默处理，正式选择时会再次尝试并上抛 */
      });
    }
  }
}

export function cacheSummary() {
  return { slices: [...sliceCache.keys()], plans: [...planCache.keys()] };
}
