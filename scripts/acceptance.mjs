// 星名放映台端到端验收（Playwright + Chromium，800×640，DPR 1）。
// 运行：先 npm run build，再 node scripts/acceptance.mjs（脚本自行启动 vite preview）。
//
// 验收矩阵：两组操作 × 两档网络
//   A 连转：首屏 0° 完整出画后，每隔 120ms 依次选 358、356、354、120、354、0
//   B 单开：新会话直接打开 354°，随后跳 120° 并停住
//   网络档：local（无附加延迟）/ slow（每个 /sky/ 资料请求附加 80ms）
// 统一条件：HTTP 缓存关闭、CPU 四倍降速。
// 核对：每幅图的星点像素、星名身份/位置、已接收/屏上朝向、等待中停用点读、
//       点读报号、120ms 节拍 / 250ms 远跳 / 500ms 首屏时限、3.5KiB 与 8KiB 流量预算，
//       并输出单独打开与连转到同一朝向的实际时差对照。

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require('/opt/node-22/lib/node_modules/playwright');
}
const { chromium } = playwright;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'test-results');

// 动态取一个空闲端口，避免多次运行间残留 preview 互相抢占 4173。
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}
const PORT = await freePort();
const ORIGIN = `http://127.0.0.1:${PORT}`;

const WIDTH = 240;
const HEIGHT = 120;
const WORLD = 1440;
const LABEL_W = 34;
const LABEL_H = 12;
const DAY_SKY = [11, 19, 40, 255];
const INK = [
  [100, 229, 224, 255], // #64e5e0
  [248, 182, 64, 255], // #f8b640
];
const FIRST_SCREEN_BUDGET = 3.5 * 1024;
const SESSION_BUDGET = 8 * 1024;
const BEAT_MS = 120;
const FAR_JUMP_MS = 250;
const FIRST_SCREEN_MS = 500;
const SLOW_DELAY_MS = 80;

const failures = [];
function check(name, ok, detail = '') {
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---------- 参考真值：直接从附件 A 星表元组独立重算 ----------
const rows = JSON.parse(await readFile(join(ROOT, 'scripts', 'data', 'A.json'), 'utf8'));

function referenceDots(centre) {
  const origin = centre * 4;
  const dots = [];
  for (const [id, longitude, y, ink] of rows) {
    let dx = longitude - origin;
    dx = ((dx + WORLD + WORLD / 2) % WORLD) - WORLD / 2;
    if (dx < -WIDTH / 2 || dx >= WIDTH / 2) continue;
    dots.push({ id, x: dx + WIDTH / 2, y, ink });
  }
  return dots.sort((a, b) => a.id - b.id);
}

const overlap = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + b.w && a.y < b.y + b.h && b.y < a.y + b.h;

function referenceLabels(dots) {
  const accepted = [];
  for (const dot of [...dots].reverse()) {
    const box = { id: dot.id, x: dot.x + 5, y: dot.y - 6, w: LABEL_W, h: LABEL_H };
    if (box.x < 0 || box.y < 0 || box.x + box.w > WIDTH || box.y + box.h > HEIGHT) continue;
    if (accepted.some((used) => overlap(box, used))) continue;
    accepted.push(box);
  }
  return accepted;
}

function referencePixels(dots) {
  const px = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let i = 0; i < WIDTH * HEIGHT; i++) px.set(DAY_SKY, i * 4);
  for (const dot of dots) {
    const color = INK[dot.ink];
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const x = dot.x + dx;
        const y = dot.y + dy;
        if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) continue;
        px.set(color, (y * WIDTH + x) * 4); // 升序绘制，大号自然盖小号
      }
    }
  }
  return px;
}

const REFERENCE = new Map();
for (const c of [0, 358, 356, 354, 120]) {
  const dots = referenceDots(c);
  REFERENCE.set(c, { dots, labels: referenceLabels(dots), pixels: referencePixels(dots) });
}

// ---------- vite preview 进程 ----------
function startPreview() {
  // detached 建独立进程组，结束时整组回收，避免 npx 退出后 node 子进程变孤儿。
  const child = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const stop = () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* 已退出 */ }
  };
  process.on('exit', stop);
  process.on('SIGINT', () => { stop(); process.exit(130); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview 启动超时')), 20000);
    const tryConnect = async () => {
      try {
        const res = await fetch(ORIGIN + '/index.html');
        if (res.ok) {
          clearTimeout(timer);
          resolve(child);
        } else setTimeout(tryConnect, 100);
      } catch {
        setTimeout(tryConnect, 100);
      }
    };
    child.on('exit', (code) => reject(new Error(`preview 退出码 ${code}`)));
    void tryConnect();
  });
}

async function newSession(browser, profile) {
  const context = await browser.newContext({
    viewport: { width: 800, height: 640 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const traffic = [];
  if (profile === 'slow') {
    await context.route('**/sky/**', async (route) => {
      await new Promise((r) => setTimeout(r, SLOW_DELAY_MS));
      await route.continue();
    });
  }
  page.on('response', async (res) => {
    const url = res.url();
    if (!url.includes('/sky/')) return;
    const headers = res.headers();
    const body = await res.body();
    traffic.push({
      url: url.split('/sky/')[1],
      bytes: body.length,
      encoding: headers['content-encoding'] || 'identity',
      at: Date.now(),
    });
  });
  return { context, page, traffic };
}

async function waitReady(page, centre) {
  await page.waitForFunction(
    (c) => {
      const s = window.__sky?.snapshot;
      return s && !s.waiting && s.frame && s.frame.centre === c;
    },
    centre,
    { timeout: 4000 },
  );
}

// 连转的中间帧转瞬即逝，外部轮询会错过窗口；只等整条链的终态（队列清空、
// 最后一站完整出画），中间各站的节拍用控制器内部时间戳确定性判定。
async function waitChainSettled(page, totalSelections, lastCentre) {
  await page.waitForFunction(
    ({ total, last }) => {
      const s = window.__sky?.snapshot;
      return s && !s.waiting && s.frame && s.frame.centre === last &&
        s.history.length === total;
    },
    { total: totalSelections, last: lastCentre },
    { timeout: 6000 },
  );
}

// 页内时钟的首屏导航→就绪毫秒数（performance.now 以 timeOrigin=导航起点为零）
async function inPageReadyMs(page) {
  return page.evaluate(() => Math.round(window.__sky.snapshot.history[0].presentedAt));
}

async function readCanvas(page) {
  return page.evaluate(() => {
    const c = document.getElementById('sky');
    const ctx = c.getContext('2d');
    return Array.from(ctx.getImageData(0, 0, c.width, c.height).data);
  });
}

async function readLabels(page) {
  return page.evaluate(() => {
    const names = document.getElementById('names');
    return [...names.querySelectorAll('.star-label')].map((el) => ({
      id: Number(el.dataset.id),
      cssLeft: Number.parseFloat(el.style.left),
      cssTop: Number.parseFloat(el.style.top),
      width: el.getBoundingClientRect().width,
      height: el.getBoundingClientRect().height,
    }));
  });
}

// 逐帧核对：像素、标签身份与位置、朝向标记、标签框约束、点读状态
async function verifyFrame(page, centre, tag, report) {
  const ref = REFERENCE.get(centre);
  const snap = await page.evaluate(() => window.__sky.snapshot);

  // 已接收朝向 = 屏上朝向（就绪态）
  check(`[${tag}] 就绪态已接收朝向与屏上朝向同为 ${centre}°`,
    snap.requested === centre && snap.frame.centre === centre,
    `requested=${snap.requested} frame=${snap.frame.centre}`);

  // 星点像素逐格比对参考实现
  const actual = await readCanvas(page);
  let mismatch = 0;
  const firstBad = [];
  for (let i = 0; i < actual.length; i += 4) {
    if (actual[i] !== ref.pixels[i] || actual[i + 1] !== ref.pixels[i + 1] ||
        actual[i + 2] !== ref.pixels[i + 2] || actual[i + 3] !== ref.pixels[i + 3]) {
      mismatch++;
      if (firstBad.length < 3) firstBad.push(i / 4);
    }
  }
  check(`[${tag}] ${centre}° 画布像素与参考实现逐格一致（${ref.dots.length} 星点）`,
    mismatch === 0, `不符 ${mismatch} 格，首批位置 ${firstBad.join(',')}`);

  // 星名身份、数量与位置（CSS 像素 = 原生坐标 ×2）
  const labels = await readLabels(page);
  const expectIds = ref.labels.map((b) => b.id).join(',');
  const actualIds = labels.map((l) => l.id).join(',');
  check(`[${tag}] ${centre}° 星名集合与参考标签计划一致`, expectIds === actualIds,
    `期望 [${expectIds}] 实得 [${actualIds}]`);
  let posBad = 0;
  for (const box of ref.labels) {
    const got = labels.find((l) => l.id === box.id);
    if (!got || got.cssLeft !== box.x * 2 || got.cssTop !== box.y * 2 ||
        got.width !== LABEL_W * 2 || got.height !== LABEL_H * 2) posBad++;
  }
  check(`[${tag}] ${centre}° 每个标签框位置/尺寸符合附件约定`, posBad === 0, `${posBad} 个不符`);

  // 框完全在画面内、两两无面积重叠（边缘相接允许）
  const inside = ref.labels.every((b) => b.x >= 0 && b.y >= 0 &&
    b.x + b.w <= WIDTH && b.y + b.h <= HEIGHT);
  let overlapCount = 0;
  for (let i = 0; i < ref.labels.length; i++)
    for (let j = i + 1; j < ref.labels.length; j++)
      if (overlap(ref.labels[i], ref.labels[j])) overlapCount++;
  check(`[${tag}] ${centre}° 标签框全部在画面内且无面积重叠`, inside && overlapCount === 0,
    `inside=${inside} overlap=${overlapCount}`);

  // 标签星号必须属于同一次选择的星点
  const dotIds = new Set(ref.dots.map((d) => d.id));
  const orphan = ref.labels.filter((b) => !dotIds.has(b.id));
  check(`[${tag}] ${centre}° 每个星名对应同次选择的真实星点`, orphan.length === 0,
    orphan.map((b) => b.id).join(','));

  // 可点读：逐一点名字，报出同图星号
  const disabled = await page.getAttribute('#names', 'aria-disabled');
  check(`[${tag}] ${centre}° 就绪后标签层可点读`, disabled === 'false');
  let readoutBad = 0;
  for (const box of ref.labels) {
    await page.click(`.star-label[data-id="${box.id}"]`);
    const text = await page.textContent('#readout');
    if (text !== `S${box.id}`) readoutBad++;
  }
  check(`[${tag}] ${centre}° 点名字逐次报出同图星号（${ref.labels.length} 个）`,
    readoutBad === 0, `${readoutBad} 个报错`);

  report.frames.push({
    tag, centre, dots: ref.dots.length, labels: ref.labels.length,
    labelIds: ref.labels.map((b) => b.id),
  });
}

// 等待期间行为核对（基于控制器事件日志 + 同步探针）：
// - 每个 received 事件记录入队瞬间屏上保留的旧朝向；
// - select() 返回的同一同步任务内，新朝向已接收但未出画，点读必须停用、旧画面留屏。
async function verifyWaitingState(page, newCentre, expectedRetained, tag, report) {
  const probe = await page.evaluate((c) => {
    window.__sky.select(c);
    const s = window.__sky.snapshot;
    return {
      waiting: s.waiting,
      requested: s.requested,
      frameBearing: s.frame ? s.frame.centre : null,
      disabled: document.getElementById('names').getAttribute('aria-disabled'),
      readout: document.getElementById('readout').textContent,
      status: document.getElementById('status').textContent,
    };
  }, newCentre);
  check(`[${tag}] 选择 ${newCentre}° 同步任务内即标记已接收且处于等待`,
    probe.waiting === true && probe.requested === newCentre,
    JSON.stringify(probe));
  check(`[${tag}] 等待 ${newCentre}° 时屏上清楚保留旧朝向 ${expectedRetained}°`,
    probe.frameBearing === expectedRetained,
    `保留=${probe.frameBearing} 期望=${expectedRetained}`);
  check(`[${tag}] 等待 ${newCentre}° 时点读停用`,
    probe.disabled === 'true' && probe.readout === '停用');
  report.waitsObserved.push({
    tag, requested: newCentre, retained: probe.frameBearing, probe,
  });
}

// 事件日志复核：按时间顺序重放，received 记录的保留朝向必须等于入队瞬间屏上画面；
// 串行积压时后入队的选择保留更旧的画面是正确行为（不清屏、不插队）。
async function verifyEventLog(page, expectedCentres, tag, report) {
  const { events, history } = await page.evaluate(() => ({
    events: window.__sky.snapshot.events,
    history: window.__sky.snapshot.history,
  }));
  const received = events.filter((e) => e.kind === 'received');
  const presented = events.filter((e) => e.kind === 'presented');
  const centresOk = received.length === expectedCentres.length &&
    presented.length === expectedCentres.length &&
    received.every((r, i) => r.centre === expectedCentres[i]);
  check(`[${tag}] 事件日志中 received/presented 各 ${expectedCentres.length} 条且朝向序列一致`, centresOk);

  let lastPresented = null;
  let replayBad = 0;
  for (const e of [...received, ...presented].sort((a, b) => a.at - b.at ||
      (a.kind === 'received' ? -1 : 1))) {
    if (e.kind === 'received') {
      if (e.retainedCentre !== lastPresented) replayBad++;
    } else {
      if (e.at < received.find((r) => r.seq === e.seq).at) replayBad++;
      lastPresented = e.centre;
    }
  }
  check(`[${tag}] 每次选择入队时保留的旧朝向与重放顺序一致（积压时保留更旧画面）`,
    replayBad === 0, `${replayBad} 处不符`);
  report.waitsObserved.push({ tag, history: history.map((h) => ({
    centre: h.centre, retained: h.retainedCentre,
    waitMs: Math.round(h.presentedAt - h.selectedAt),
  })) });
}

// ---------- 场景 A：连转 ----------
async function runChain(browser, profile, report) {
  const tag = `连转/${profile}`;
  const { context, page, traffic } = await newSession(browser, profile);
  await page.goto(`${ORIGIN}/?bearing=0`, { waitUntil: 'domcontentloaded' });
  await waitReady(page, 0);
  const firstReadyMs = await inPageReadyMs(page);
  check(`[${tag}] 首屏 0° 导航到就绪 ≤ ${FIRST_SCREEN_MS}ms`, firstReadyMs <= FIRST_SCREEN_MS,
    `${firstReadyMs}ms`);
  // 首屏资料 = 初始朝向窗口的两个环片星表 + 一份预制标签计划（预取在出画后才发起，不计入）
  const firstScreenUrls = ['cat/s5.bin', 'cat/s0.bin', 'lab/0.bin'];
  const firstScreenBytes = traffic
    .filter((e) => firstScreenUrls.includes(e.url))
    .reduce((n, e) => n + e.bytes, 0);
  check(`[${tag}] 首屏实收星表+标签资料 ≤ 3.5 KiB`, firstScreenBytes <= FIRST_SCREEN_BUDGET,
    `${firstScreenBytes}B`);
  await verifyFrame(page, 0, tag, report);

  const seq = [358, 356, 354, 120, 354, 0];
  // 节拍由页面内时钟发起，选择不等上一幅
  await page.evaluate(({ bearings, beat }) => {
    const c = window.__sky;
    bearings.forEach((b, i) => setTimeout(() => c.select(b), (i + 1) * beat));
  }, { bearings: seq, beat: BEAT_MS });

  // 等整条链处理完（不轮询中间帧，避免竞态漏帧）
  await waitChainSettled(page, seq.length + 1, 0);
  // 最后一次选择须完整出画
  const finalSnap = await page.evaluate(() => window.__sky.snapshot);
  check(`[${tag}] 最后一站 0° 完整出画（星点 ${finalSnap.frame.dots.length}、星名 ${finalSnap.frame.boxes.length}）`,
    !finalSnap.waiting && finalSnap.frame.centre === 0);

  await verifyEventLog(page, [0, ...seq], tag, report);

  // 节拍判定：除 120° 远跳（序列第 4 站）外，每站 presentedAt 必须早于下一次
  // 选择的入队时刻；最后一站以自身 120ms 为限。远跳按 250ms 停住口径单独记录。
  const history = await page.evaluate(() => window.__sky.snapshot.history);
  const chain = history.slice(1); // 去掉首屏 0°
  const FAR_INDEX = 3;
  const chainTiming = [];
  chain.forEach((rec, i) => {
    const latency = Math.round(rec.presentedAt - rec.selectedAt);
    chainTiming.push({ step: i + 1, centre: rec.centre, latency, far: i === FAR_INDEX });
    if (i === FAR_INDEX) return; // 120° 远跳豁免 120ms 节拍判定
    if (i < chain.length - 1) {
      const nextEnqueue = chain[i + 1].selectedAt;
      check(`[${tag}] 第 ${i + 1} 站 ${rec.centre}° 在下一次选择前可点读`,
        rec.presentedAt <= nextEnqueue,
        `presented=${Math.round(rec.presentedAt)} 下一站入队=${Math.round(nextEnqueue)}`);
    }
  });
  check(`[${tag}] 最后一站 0° 以 ${BEAT_MS}ms 为限可点读`,
    chainTiming.at(-1).latency <= BEAT_MS, `${chainTiming.at(-1).latency}ms`);
  console.log(`INFO  [${tag}] 120° 远跳入队→出画 ${chainTiming[FAR_INDEX].latency}ms（豁免 120ms 节拍判定，停住口径见单开场景）`);

  const dupes = traffic.map((e) => e.url).filter((u, i, arr) => arr.indexOf(u) !== i);
  check(`[${tag}] 会话内同一资料不重复请求（缓存命中）`, dupes.length === 0, dupes.join(','));
  check(`[${tag}] 全部资料未经内容编码（实收即原始字节）`,
    traffic.every((e) => e.encoding === 'identity'));

  // 节拍测量后，用会话缓存逐帧重访连转序列，逐幅核对真实画面。
  // 重访选择本身必须零新增请求（控制器台账 fetched 为空）；出画后的相邻朝向
  // 预取属于后台预热，单列统计，不计入选择流量，且总量仍受 8KiB 会话预算约束。
  const historyBeforeRevisit = (await page.evaluate(() => window.__sky.snapshot.history)).length;
  for (const centre of [0, ...seq]) {
    await page.evaluate((c) => window.__sky.select(c), centre);
    await waitReady(page, centre);
    await verifyFrame(page, centre, tag, report);
  }
  const revisitRecords = await page.evaluate((n) =>
    window.__sky.snapshot.history.slice(n), historyBeforeRevisit);
  const revisitFetched = revisitRecords.reduce((n, r) => n + r.fetched.length, 0);
  check(`[${tag}] 缓存重访的每个选择本身零新增星图请求`, revisitFetched === 0,
    `${revisitFetched} 个选择带了新请求`);

  const totalBytes = traffic.reduce((n, e) => n + e.bytes, 0);
  check(`[${tag}] 含后台预取的会话累计实收仍 ≤ 8 KiB`, totalBytes <= SESSION_BUDGET, `${totalBytes}B`);

  report.sessions.push({ scenario: 'chain', profile, firstReadyMs, firstScreenBytes,
    totalBytes, requests: traffic, timing: chainTiming });
  await context.close();
}

// ---------- 场景 B：新会话直接打开 354°，再跳 120° 停住 ----------
async function runDirect(browser, profile, report) {
  const tag = `单开/${profile}`;
  const { context, page, traffic } = await newSession(browser, profile);
  await page.goto(`${ORIGIN}/?bearing=354`, { waitUntil: 'domcontentloaded' });
  await waitReady(page, 354);
  const firstReadyMs = await inPageReadyMs(page);
  check(`[${tag}] 首屏 354° 导航到就绪 ≤ ${FIRST_SCREEN_MS}ms`, firstReadyMs <= FIRST_SCREEN_MS,
    `${firstReadyMs}ms`);
  const firstScreenBytes = traffic
    .filter((e) => ['cat/s5.bin', 'cat/s0.bin', 'lab/354.bin'].includes(e.url))
    .reduce((n, e) => n + e.bytes, 0);
  check(`[${tag}] 首屏实收星表+标签资料 ≤ 3.5 KiB`, firstScreenBytes <= FIRST_SCREEN_BUDGET,
    `${firstScreenBytes}B`);
  await verifyFrame(page, 354, tag, report);

  // 远跳 120° 并停住：同步探针核对等待态（旧 354° 画面留屏、点读停用）
  await verifyWaitingState(page, 120, 354, tag, report);
  await waitReady(page, 120);
  const jumpLatency = await page.evaluate(() => {
    const rec = window.__sky.snapshot.history.at(-1);
    return Math.round(rec.presentedAt - rec.selectedAt);
  });
  check(`[${tag}] 停住的 120° 远跳在 ${FAR_JUMP_MS}ms 内就绪`, jumpLatency <= FAR_JUMP_MS,
    `${jumpLatency}ms`);
  await verifyFrame(page, 120, tag, report);
  await verifyEventLog(page, [354, 120], tag, report);

  // 停住后持续可点读
  await page.click('.star-label[data-id="696"]');
  const readout = await page.textContent('#readout');
  check(`[${tag}] 停住后点读 S696 报号正确`, readout === 'S696', readout);

  const totalBytes = traffic.reduce((n, e) => n + e.bytes, 0);
  check(`[${tag}] 会话累计实收 ≤ 8 KiB`, totalBytes <= SESSION_BUDGET, `${totalBytes}B`);
  check(`[${tag}] 全部资料未经内容编码`, traffic.every((e) => e.encoding === 'identity'));
  report.sessions.push({ scenario: 'direct', profile, firstReadyMs, firstScreenBytes,
    totalBytes, requests: traffic, farJumpMs: jumpLatency });
  await context.close();
}

// ---------- 主流程 ----------
const report = { generatedAt: new Date().toISOString(), frames: [], waitsObserved: [], sessions: [] };
await rm(OUT_DIR, { recursive: true, force: true });
await mkdir(OUT_DIR, { recursive: true });

const preview = await startPreview();
const browser = await chromium.launch();
try {
  // 预热上下文：吸收浏览器/渲染进程的一次性冷启动开销，避免首会话 500ms
  // 测量被与功能无关的初始化争用污染。
  const warm = await browser.newContext({ viewport: { width: 800, height: 640 }, deviceScaleFactor: 1 });
  const warmPage = await warm.newPage();
  await warmPage.goto(`${ORIGIN}/?bearing=0`, { waitUntil: 'domcontentloaded' });
  await warmPage.waitForFunction(() => {
    const s = window.__sky?.snapshot;
    return s && !s.waiting && s.frame?.centre === 0;
  }, { timeout: 4000 });
  await warm.close();

  for (const profile of ['local', 'slow']) {
    await runChain(browser, profile, report);
    await runDirect(browser, profile, report);
  }

  // 同一朝向：单独打开 vs 连转到的实际出现时差对照
  const diff = [];
  for (const centre of [354, 120]) {
    for (const profile of ['local', 'slow']) {
      const chain = report.sessions.find((s) => s.scenario === 'chain' && s.profile === profile);
      const direct = report.sessions.find((s) => s.scenario === 'direct' && s.profile === profile);
      const chainRec = chain.timing.find((t) => t.centre === centre);
      const chainMs = chainRec ? chainRec.latency : null;
      const directMs = centre === 120 ? direct.farJumpMs : direct.firstReadyMs;
      diff.push({
        centre, profile,
        chainMs, // 连转：选择 → 星点与星名同帧出现
        directMs, // 单开：导航/远跳 → 星点与星名同帧出现
        deltaMs: chainMs === null ? null : directMs - chainMs,
      });
    }
  }
  report.appearanceDiff = diff;
  console.log('\n同一朝向星点/星名实际出现时差对照（ms）：');
  console.table(diff);
  console.log('\n等待中均为旧画面留屏且点读停用；就绪后才出现最终正确画面，详见 waitsObserved。');

  await writeFile(join(OUT_DIR, 'acceptance-report.json'), JSON.stringify(report, null, 2));
} finally {
  await browser.close().catch(() => {});
  try { process.kill(-preview.pid, 'SIGTERM'); } catch { /* 已退出 */ }
}

console.log(`\n${failures.length ? `失败 ${failures.length} 项` : '全部核对通过'}，报告：test-results/acceptance-report.json`);
if (failures.length) {
  for (const f of failures) console.log(' - ' + f);
  process.exit(1);
}
