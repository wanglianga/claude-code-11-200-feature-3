// 离线生成器：把附件 A 星表（元组形式真值）加工成低流量的环片星表与预制标签资料。
// 运行：node scripts/generate-data.mjs
// 产物（public/sky/）：
//   cat/sN.bin   6 个环片，每片覆盖 240 列（60 度）；每条星 4 字节
//                [id 高字节, id 低字节, 片内经度偏移 0..239, (height<<1)|ink]
//   lab/C.bin    每个朝向一份预制标签计划（C=0..359）：
//                星点数(2B) + 标签数(1B) + 每条标签 (id 2B, x 1B, y 1B) = 3+5n 字节
// 几何约定与附件 README 完全一致：1440 列环、240×120 画面、7×7 星点、
// 标签框为星点右移 5、上移 6，宽 34 高 12，按星号从大到小判重保留。

import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'sky');

export const WIDTH = 240;
export const HEIGHT = 120;
export const WORLD = 1440;
export const LABEL_W = 34;
export const LABEL_H = 12;

const overlap = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function project(rows, centre) {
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

// 与附件 strategy.labels 同一算法：星号从大到小，框须完全在画面内，
// 与已保留框无面积重叠（恰触边允许）。
function labelPlan(dots) {
  const accepted = [];
  for (const dot of [...dots].reverse()) {
    const box = { id: dot.id, x: dot.x + 5, y: dot.y - 6, w: LABEL_W, h: LABEL_H };
    if (box.x < 0 || box.y < 0 || box.x + box.w > WIDTH || box.y + box.h > HEIGHT) continue;
    if (accepted.some((used) => overlap(box, used))) continue;
    accepted.push(box);
  }
  return accepted;
}

async function main() {
  const rows = JSON.parse(await readFile(join(ROOT, 'scripts', 'data', 'A.json'), 'utf8'));

  await rm(join(OUT, 'cat'), { recursive: true, force: true });
  await rm(join(OUT, 'lab'), { recursive: true, force: true });
  await mkdir(join(OUT, 'cat'), { recursive: true });
  await mkdir(join(OUT, 'lab'), { recursive: true });

  // ---- 环片星表：按 longitude 所在的 240 列片切分，片内按 id 升序 ----
  const slices = Array.from({ length: WORLD / WIDTH }, () => []);
  for (const row of rows) slices[Math.floor(row[1] / WIDTH)].push(row);
  for (let s = 0; s < slices.length; s++) {
    const buf = Buffer.alloc(slices[s].length * 4);
    slices[s].sort((a, b) => a[0] - b[0]).forEach(([id, longitude, h, ink], i) => {
      buf.writeUInt16BE(id, i * 4);
      buf.writeUInt8(longitude - s * WIDTH, i * 4 + 2);
      buf.writeUInt8((h << 1) | (ink & 1), i * 4 + 3);
    });
    await writeFile(join(OUT, 'cat', `s${s}.bin`), buf);
  }

  // ---- 预制标签计划：360 个朝向各一份 ----
  let planBytes = 0;
  const planSizes = {};
  for (let centre = 0; centre < 360; centre++) {
    const dots = project(rows, centre);
    const boxes = labelPlan(dots);
    const seg = Buffer.alloc(3 + boxes.length * 5);
    seg.writeUInt16BE(dots.length, 0);
    seg.writeUInt8(boxes.length, 2);
    boxes.forEach((b, i) => {
      seg.writeUInt16BE(b.id, 3 + i * 5);
      seg.writeUInt8(b.x, 5 + i * 5);
      seg.writeUInt8(b.y, 6 + i * 5);
    });
    await writeFile(join(OUT, 'lab', `${centre}.bin`), seg);
    planBytes += seg.length;
    planSizes[centre] = seg.length;
  }

  const catBytes = slices.reduce((n, s) => n + s.length * 4, 0);
  console.log(JSON.stringify({
    slices: slices.map((s) => s.length),
    catalogueBytes: catBytes,
    planFiles: 360,
    planBytesTotal: planBytes,
    samplePlans: [0, 354, 356, 358, 120].map((c) => ({
      centre: c,
      fileBytes: planSizes[c],
      dots: project(rows, c).length,
    })),
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
