// 放映台引导：不依赖 React，模块图极小，尽早启动帧控制器以满足首屏 500ms 时限。
// 核心区（canvas、标签层、状态、点读、朝向标记）全部由 FrameController 命令式驱动；
// React 仅在外围 #react-panels 渲染台账与流量表。
import './style.css';
import { FrameController } from './projection';
import { subscribeTraffic, trafficBytes } from './traffic';

function initialBearing(): number {
  const param = new URLSearchParams(window.location.search).get('bearing');
  const value = param === null ? 0 : Number(param);
  return Number.isInteger(value) && value >= 0 && value < 360 ? value : 0;
}

const canvas = document.getElementById('sky') as HTMLCanvasElement;
const namesEl = document.getElementById('names') as HTMLElement;
const frameBearingEl = document.getElementById('frame-bearing') as HTMLElement;
const statusEl = document.getElementById('status') as HTMLElement;
const readoutEl = document.getElementById('readout') as HTMLElement;
const requestedEl = document.getElementById('requested-bearing') as HTMLElement;
const labelCountEl = document.getElementById('label-count') as HTMLElement;
const dotCountEl = document.getElementById('dot-count') as HTMLElement;
const trafficEl = document.getElementById('traffic-bytes') as HTMLElement;
const selectEl = document.getElementById('centre') as HTMLSelectElement;
const chartEl = document.getElementById('chart') as HTMLElement;

const initial = initialBearing();
const controller = new FrameController(
  canvas, namesEl, frameBearingEl, statusEl, readoutEl, initial,
);
(window as unknown as { __sky: FrameController }).__sky = controller;

controller.subscribe((snap) => {
  requestedEl.textContent = `${snap.requested}°`;
  selectEl.value = String(snap.requested);
  chartEl.dataset.ready = snap.waiting ? 'waiting' : 'ready';
  labelCountEl.textContent = String(snap.frame?.boxes.length ?? 0);
  dotCountEl.textContent = String(snap.frame?.dots.length ?? 0);
});
subscribeTraffic(() => {
  trafficEl.textContent = String(trafficBytes());
});

selectEl.value = String(initial);
selectEl.addEventListener('change', () => controller.select(Number(selectEl.value)));

// 立即选择初始朝向：预取链接已让资料在并行下载，命中缓存即几乎零等待。
controller.select(initial);

// React 面板推迟到首帧完整出画后才加载，把 186KB 的 React chunk 完全移出
// 首屏关键路径，保证 4× CPU 降速下导航→就绪稳定低于 500ms。
let panelsLoaded = false;
controller.subscribe((snap) => {
  if (!panelsLoaded && !snap.waiting && snap.frame) {
    panelsLoaded = true;
    void import('./main.tsx');
  }
});
