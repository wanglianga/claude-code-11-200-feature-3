// 绘制与帧串行控制器（关键路径命令式提交，保证 120ms 节拍下准时可点读）。
// 规则：
// - 选择串行处理：一次朝向选择未完整出画前，后续选择排队等待（重复朝向同样等）。
// - 新画面就绪前不清屏：上一幅已呈现画面（连同其旧朝向标记）原样留在屏上，
//   期间停用点读；新帧的星点（canvas）与星名（标签 DOM）在数据齐备的同一同步
//   任务内原子交换，同属一次选择的画面才标可点读。
// - 跨 0 度由 geometry.shortestDelta 按实际星位投影。
import {
  DAY_SKY,
  INK,
  starBox,
  project,
  type Box,
  type Dot,
  type Star,
} from './geometry';
import { loadWindowStars, loadLabelPlan, prefetchNeighborPlans, type LabelPlan } from './catalog';
import { trafficEntries } from './traffic';

export interface PresentedFrame {
  centre: number;
  dots: Dot[];
  boxes: Box[];
  presentedAt: number;
}

export interface SelectionRecord {
  seq: number;
  centre: number;
  selectedAt: number; // 讲解员选择入队（已接收）时刻
  dataReadyAt: number; // 星表与标签资料齐备时刻
  presentedAt: number; // 完整出画、可点读时刻
  retainedCentre: number | null; // 选择入队时屏上保留的旧朝向
  fetched: { url: string; bytes: number }[]; // 本次选择实际新到的资料
}

export interface SkyEvent {
  kind: 'received' | 'presented';
  seq: number;
  centre: number;
  at: number;
  retainedCentre: number | null; // 仅 received：入队瞬间屏上旧画面朝向
}

export interface SkySnapshot {
  seq: number;
  requested: number; // 当前已接收的朝向
  waiting: boolean; // 当前朝向是否未就绪
  frame: PresentedFrame | null; // 屏上真实呈现的完整画面
  readoutId: number | null; // 最近一次点读报出的星号
  problem: string;
  history: SelectionRecord[];
  events: SkyEvent[];
}

interface QueuedSelection {
  seq: number;
  centre: number;
  enqueuedAt: number;
}

type Listener = (snap: SkySnapshot) => void;

export class FrameController {
  readonly snapshot: SkySnapshot;

  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly listeners = new Set<Listener>();
  private readonly queue: QueuedSelection[] = [];
  private running = false;
  private seq = 0;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly namesEl: HTMLElement,
    private readonly frameBearingEl: HTMLElement,
    private readonly statusEl: HTMLElement,
    private readonly readoutEl: HTMLElement,
    initialCentre: number,
  ) {
    this.snapshot = {
      seq: 0,
      requested: initialCentre,
      waiting: true,
      frame: null,
      readoutId: null,
      problem: '',
      history: [],
      events: [],
    };
    this.ctx = canvas.getContext('2d')!;
    this.canvas = canvas;
    this.namesEl.addEventListener('click', (event) => {
      const span = (event.target as HTMLElement).closest<HTMLElement>('[data-id]');
      if (!span || this.snapshot.waiting) return;
      this.readout(Number(span.dataset.id));
    });
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn({ ...this.snapshot });
  }

  private markWaiting(centre: number) {
    this.snapshot.waiting = true;
    this.snapshot.readoutId = null;
    // 命令式即时反映到 DOM，保证 select() 返回的同一同步任务内点读已停用
    // （React 的重渲染稍后只会协调成相同值）。
    this.namesEl.setAttribute('aria-disabled', 'true');
    this.readoutEl.textContent = '停用';
    this.statusEl.textContent = `等待星图（已接收朝向 ${centre}°）`;
    this.canvas.parentElement!.dataset.ready = 'waiting';
  }

  private markReady(centre: number) {
    this.snapshot.waiting = false;
    this.snapshot.readoutId = null;
    this.namesEl.setAttribute('aria-disabled', 'false');
    this.readoutEl.textContent = '待点读';
    this.statusEl.textContent = `星图就绪（屏上朝向 ${centre}°）`;
    this.canvas.parentElement!.dataset.ready = 'ready';
  }

  // 讲解员选择一个朝向：仅登记入队，绝不打断正在出画的帧。
  select(centre: number) {
    const seq = ++this.seq;
    const retainedCentre = this.snapshot.frame ? this.snapshot.frame.centre : null;
    this.queue.push({ seq, centre, enqueuedAt: performance.now() });
    this.snapshot.requested = centre;
    this.snapshot.events.push({
      kind: 'received',
      seq,
      centre,
      at: performance.now(),
      retainedCentre,
    });
    this.markWaiting(centre);
    this.emit();
    void this.drain();
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift()!;
        await this.present(item);
      }
    } finally {
      this.running = false;
    }
  }

  private async present(item: QueuedSelection) {
    const { seq, centre, enqueuedAt: selectedAt } = item;
    const trafficBefore = trafficEntries().length;
    this.snapshot.seq = seq;
    this.snapshot.requested = centre;
    this.snapshot.problem = '';
    this.markWaiting(centre);
    this.emit();

    let stars: Star[];
    let plan: LabelPlan;
    try {
      [stars, plan] = await Promise.all([
        loadWindowStars(centre),
        loadLabelPlan(centre),
      ]);
    } catch (err) {
      this.snapshot.problem = err instanceof Error ? err.message : '星图资料无法读取';
      this.statusEl.textContent = this.snapshot.problem;
      this.emit();
      return;
    }
    const dataReadyAt = performance.now();

    // 星点与标签必须同属一次选择：预制计划的星点数须与实算投影一致。
    const dots = project(stars, centre);
    if (dots.length !== plan.dotCount || plan.centre !== centre) {
      this.snapshot.problem = '星点与标签资料不属于同一次选择';
      this.statusEl.textContent = this.snapshot.problem;
      this.emit();
      return;
    }

    // 数据在同一任务内齐备后立即原子交换画布与标签；浏览器下一次合成即上屏，
    // 等待期间上一幅画面（含旧朝向）原样保留、点读停用。
    this.paint(dots);
    this.renderLabels(plan.boxes);
    this.frameBearingEl.textContent = `${centre}°`;
    const presentedAt = performance.now();
    const frame: PresentedFrame = { centre, dots, boxes: plan.boxes, presentedAt };
    this.snapshot.frame = frame;
    this.markReady(centre);
    const retainedCentre = this.snapshot.events.find(
      (e) => e.kind === 'received' && e.seq === seq,
    )?.retainedCentre ?? null;
    this.snapshot.history.push({
      seq,
      centre,
      selectedAt,
      dataReadyAt,
      presentedAt,
      retainedCentre,
      fetched: trafficEntries()
        .slice(trafficBefore)
        .map((e) => ({ url: e.url, bytes: e.bytes })),
    });
    this.snapshot.events.push({
      kind: 'presented',
      seq,
      centre,
      at: presentedAt,
      retainedCentre: null,
    });
    this.emit();
    // 出画后立即预取相邻朝向的标签计划：fetch 只负责发起，80ms 的网络等待
    // 与当前帧讲解时间并行，下一站选择到来时即纯缓存命中。
    prefetchNeighborPlans(centre, [-2, 2, -4, 4]);
  }

  private paint(dots: Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = DAY_SKY;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    // 星号升序绘制，较大编号后画，盖住较小编号。
    for (const dot of dots) {
      const box = starBox(dot);
      ctx.fillStyle = INK[dot.ink];
      ctx.fillRect(box.x, box.y, box.w, box.h);
    }
  }

  // 标签按附件尺寸以 2 倍 CSS 像素定位（画布 240×120 原生，显示 480×240）。
  private renderLabels(boxes: Box[]) {
    const frag = document.createDocumentFragment();
    for (const box of boxes) {
      const span = document.createElement('span');
      span.className = 'star-label';
      span.dataset.id = String(box.id);
      span.style.left = `${box.x * 2}px`;
      span.style.top = `${box.y * 2}px`;
      span.textContent = `S${box.id}`;
      frag.appendChild(span);
    }
    this.namesEl.replaceChildren(frag);
  }

  // 点名字报星号：仅当当前朝向已就绪、标签属于屏上这一次选择时生效。
  readout(id: number): number | null {
    if (this.snapshot.waiting || !this.snapshot.frame) return null;
    if (this.snapshot.frame.centre !== this.snapshot.requested) return null;
    if (!this.snapshot.frame.boxes.some((b) => b.id === id)) return null;
    this.snapshot.readoutId = id;
    this.readoutEl.textContent = `S${id}`;
    this.emit();
    return id;
  }
}
