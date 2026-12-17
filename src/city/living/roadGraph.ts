/**
 * Геометрические помощники дорожной сети LivingCity (без Three.js/Cesium).
 *
 * Система координат — якорная ENU Three.js: X — восток, Y — вверх, Z — юг, метры.
 * Направление отрезка в плане: heading = atan2(dz, dx) (математический угол в XZ).
 * Поворот объекта Three.js вокруг +Y, при котором его локальная ось +X смотрит вдоль
 * отрезка: yaw = atan2(-dz, dx).
 */

/** Полное описание отрезка дороги для агентов (LivingCity). */
export interface RoadSegmentView {
  tileKey: string;
  /** Индекс отрезка внутри тайла. */
  index: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  /** Полуширина проезжей части, м. */
  halfW: number;
  /** Ранг дороги (1 — тропа … 9 — автомагистраль). */
  rank: number;
  /** Длина отрезка в плане, м. */
  length: number;
  /** Индекс объекта в objects тайла (название улицы, класс). */
  ref: number;
}

/** Точка и ориентация на отрезке дороги. */
export interface RoadSample {
  x: number;
  y: number;
  z: number;
  /** Единичное направление вдоль отрезка (a → b) в плане. */
  dirX: number;
  dirZ: number;
  /** atan2(dirZ, dirX). */
  heading: number;
  /** Поворот вокруг +Y для Three.js (локальный +X вдоль отрезка). */
  yaw: number;
}

/** Узел перекрёстка (дороги/светофоры/пешеходные переходы). */
export interface RoadNodeView {
  tileKey: string;
  index: number;
  x: number;
  y: number;
  z: number;
  distM: number;
}

/** Поворот вокруг +Y, направляющий локальную ось +X вдоль (dx, dz). */
export function yawForDirection(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}

/** Длина отрезка в плане (XZ), м. */
export function planarLength(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

/**
 * Точка на отрезке: t ∈ [0,1] вдоль (a → b), sideOffset — боковое смещение вправо
 * относительно направления движения (вправо = (−dirZ, dirX) в системе X — восток, Z — юг).
 */
export function sampleRoadSegment(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  t: number,
  sideOffset = 0,
): RoadSample | null {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return null;
  const ux = dx / len;
  const uz = dz / len;
  // Вектор «вправо» по ходу движения в плане (X — восток, Z — юг): поворот (ux, uz) на +90°.
  const rx = -uz;
  const rz = ux;
  const tt = Math.max(0, Math.min(1, t));
  return {
    x: ax + dx * tt + rx * sideOffset,
    y: ay + (by - ay) * tt,
    z: az + dz * tt + rz * sideOffset,
    dirX: ux,
    dirZ: uz,
    heading: Math.atan2(uz, ux),
    yaw: yawForDirection(ux, uz),
  };
}

/**
 * Проекция точки (px, pz) на отрезок в плане: параметр t ∈ [0,1], расстояние, знак
 * бокового смещения (положительный — правая сторона по направлению a → b).
 */
export function projectOnSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { t: number; distM: number; side: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-9) return { t: 0, distM: Math.hypot(px - ax, pz - az), side: 0 };
  const tRaw = ((px - ax) * dx + (pz - az) * dz) / l2;
  const t = Math.max(0, Math.min(1, tRaw));
  const qx = ax + dx * t;
  const qz = az + dz * t;
  const distM = Math.hypot(px - qx, pz - qz);
  const len = Math.sqrt(l2);
  const rx = -dz / len;
  const rz = dx / len;
  const side = (px - qx) * rx + (pz - qz) * rz;
  return { t, distM, side };
}
