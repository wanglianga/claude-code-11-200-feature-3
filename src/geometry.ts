// 环上几何与画面常量，全部沿用附件 README 的像素约定。
export const WIDTH = 240;
export const HEIGHT = 120;
export const WORLD = 1440; // 360 度 × 每度 4 列
export const RADIUS = 3; // 星点为中心 ±3 的 7×7 方块
export const LABEL_W = 34;
export const LABEL_H = 12;
export const LABEL_DX = 5; // 标签框左上角相对星点中心
export const LABEL_DY = -6;

export const DAY_SKY = '#0b1328';
export const INK = ['#64e5e0', '#f8b640'] as const;

export interface Star {
  id: number;
  longitude: number; // 0..1439 的环上列
  height: number; // 原生像素行，原样作为纵坐标
  ink: 0 | 1;
}

export interface Dot {
  id: number;
  x: number;
  y: number;
  ink: 0 | 1;
}

export interface Box {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

// 环上最短差落在 [-720, 720)，跨 0 度按实际星位计算。
export function shortestDelta(longitude: number, origin: number): number {
  return ((longitude - origin + WORLD + WORLD / 2) % WORLD) - WORLD / 2;
}

// 与附件 geometry.project 同一投影：左边含在窗内，右边与下一窗起点重合。
export function project(stars: Star[], centre: number): Dot[] {
  const origin = centre * 4;
  const dots: Dot[] = [];
  for (const star of stars) {
    const dx = shortestDelta(star.longitude, origin);
    if (dx < -WIDTH / 2 || dx >= WIDTH / 2) continue;
    dots.push({ id: star.id, x: dx + WIDTH / 2, y: star.height, ink: star.ink });
  }
  return dots.sort((a, b) => a.id - b.id);
}

// 面积重叠判定：恰触边不算重叠（严格不等号），边缘相接允许同时保留。
export function overlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function starBox(dot: Dot): Box {
  return { id: dot.id, x: dot.x - RADIUS, y: dot.y - RADIUS, w: RADIUS * 2 + 1, h: RADIUS * 2 + 1 };
}

export function labelBox(dot: Dot): Box {
  return { id: dot.id, x: dot.x + LABEL_DX, y: dot.y + LABEL_DY, w: LABEL_W, h: LABEL_H };
}

export function boxInside(box: Box): boolean {
  return box.x >= 0 && box.y >= 0 && box.x + box.w <= WIDTH && box.y + box.h <= HEIGHT;
}
