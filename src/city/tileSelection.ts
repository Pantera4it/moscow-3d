/**
 * Чистый выбор тайлов городской поверхности по видимой области камеры.
 *
 * Не зависит от Cesium/DOM/Three — покрывается юнит-тестами. TileManager лишь
 * собирает точки земли под экраном (через камеру Cesium) и передаёт их сюда.
 */
import { CITY_MAX_ZOOM, CITY_QUALITY, type QualityKey } from '../app/config';
import { lonLatToTileFraction, tileGeoBounds, tileKey } from './tileMath';

export interface GroundSample {
  lat: number;
  lon: number;
  /** Вес точки (центр экрана важнее краёв). */
  weight: number;
}

export interface ViewSamplesInput {
  camLat: number;
  camLon: number;
  camHeight: number;
  samples: GroundSample[];
}

export interface TileCameraMetrics {
  centerLat: number;
  centerLon: number;
  /** Половина диагонали тайла на земле, м (приближённо). */
  halfDiagM: number;
  /** Горизонтальное расстояние от точки под камерой до центра тайла, м. */
  centerDistM: number;
  /** Горизонтальное расстояние до ближайшей точки тайла (0 — камера над тайлом). */
  nearestDistM: number;
  /** Наклонная дистанция от камеры до ближайшей точки тайла, м. */
  slantM: number;
}

export interface SelectedTile extends TileCameraMetrics {
  key: string;
  z: number;
  x: number;
  y: number;
  /** Суммарный вес попавших в тайл точек обзора. */
  weight: number;
}

export interface TileSelection {
  /** Целевой зум (null — в кадре нет земли). */
  z: number | null;
  tiles: SelectedTile[];
}

const EARTH_CIRCUMFERENCE_M = 40075016.686;

/** Приближённое расстояние между двумя точками на поверхности, м (равнопромежуточная проекция). */
export function groundDistanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const refLat = ((lat1 + lat2) / 2) * (Math.PI / 180);
  const dLat = (lat2 - lat1) * 111132.92;
  const dLon = (lon2 - lon1) * 111412.84 * Math.cos(refLat);
  return Math.hypot(dLat, dLon);
}

/** Целевой зум тайлов по высоте камеры и профилю качества. */
export function chooseTargetZoom(camHeight: number, quality: QualityKey, maxZoom: number = CITY_MAX_ZOOM): number {
  const preset = CITY_QUALITY[quality];
  const h = Math.max(0, camHeight);
  let z: number;
  if (h <= preset.z14MaxHeight) z = 14;
  else if (h <= preset.z13MaxHeight) z = 13;
  else if (h <= 26000) z = 12;
  else z = 11;
  return Math.min(z, maxZoom, 14);
}

/** Геодезические параметры тайла относительно камеры (для выбора LOD и приоритетов). */
export function tileCameraMetrics(
  z: number,
  x: number,
  y: number,
  camLat: number,
  camLon: number,
  camHeight: number,
): TileCameraMetrics {
  const b = tileGeoBounds(z, x, y);
  const centerLat = b.centerLat;
  const centerLon = b.centerLon;
  const widthM = (EARTH_CIRCUMFERENCE_M * Math.cos((centerLat * Math.PI) / 180)) / 2 ** z;
  const halfDiagM = widthM * Math.SQRT1_2;
  const centerDistM = groundDistanceM(camLat, camLon, centerLat, centerLon);
  const nearestDistM = Math.max(0, centerDistM - halfDiagM);
  const slantM = Math.hypot(Math.max(0, camHeight), nearestDistM);
  return { centerLat, centerLon, halfDiagM, centerDistM, nearestDistM, slantM };
}

/**
 * Дальность загрузки тайлов с учётом высоты камеры.
 * Для z14 (здания) действует фиксированный бюджет качества; для дальних
 * обзорных тайлов z13/z12 дальность растёт с высотой, иначе точка земли под
 * центром экрана при взгляде под углом оказывалась бы за пределами выборки.
 */
export function effectiveRangeM(camHeight: number, quality: QualityKey, z: number): number {
  const preset = CITY_QUALITY[quality];
  if (z >= 14) return preset.maxRangeM;
  const k = quality === 'low' ? 1.2 : quality === 'medium' ? 1.6 : 2.0;
  return Math.max(preset.maxRangeM, Math.min(32000, Math.max(0, camHeight) * k));
}

/**
 * Выбирает до `maxTiles` тайлов одного зума, покрывающих видимую землю.
 * Приоритет: тайлы с наибольшим весом точек обзора, затем ближайшие к камере.
 */
export function selectTilesFromSamples(
  input: ViewSamplesInput,
  quality: QualityKey,
  maxZoom: number = CITY_MAX_ZOOM,
): TileSelection {
  const preset = CITY_QUALITY[quality];
  const z = chooseTargetZoom(input.camHeight, quality, maxZoom);
  const maxRange = effectiveRangeM(input.camHeight, quality, z);
  const byKey = new Map<string, { x: number; y: number; weight: number }>();

  for (const s of input.samples) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const dist = groundDistanceM(input.camLat, input.camLon, s.lat, s.lon);
    if (dist > maxRange) continue;
    const f = lonLatToTileFraction(s.lon, s.lat, z);
    const n = 2 ** z;
    const tx = Math.min(n - 1, Math.max(0, Math.floor(f.x)));
    const ty = Math.min(n - 1, Math.max(0, Math.floor(f.y)));
    const key = tileKey(z, tx, ty);
    const existing = byKey.get(key);
    if (existing) existing.weight += s.weight;
    else byKey.set(key, { x: tx, y: ty, weight: s.weight });
  }

  if (!byKey.size) return { z: null, tiles: [] };

  const tiles: SelectedTile[] = [];
  for (const [key, info] of byKey) {
    const metrics = tileCameraMetrics(z, info.x, info.y, input.camLat, input.camLon, input.camHeight);
    tiles.push({ key, z, x: info.x, y: info.y, weight: info.weight, ...metrics });
  }

  tiles.sort((a, b) => b.weight - a.weight || a.nearestDistM - b.nearestDistM || a.key.localeCompare(b.key));
  return { z, tiles: tiles.slice(0, preset.maxTiles) };
}
