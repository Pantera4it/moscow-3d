/**
 * Математика веб-меркатора (XYZ-тайлы) и привязка тайлов к якорной ENU-системе.
 * Не зависит от DOM/Cesium/Three — используется и в воркерах, и в юнит-тестах.
 */
import { geodeticToThreeLocal, type GeoOrigin } from '../three/GeoMath';

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface LonLat {
  lat: number;
  lon: number;
}

export interface TileGeoBounds {
  west: number;
  east: number;
  north: number;
  south: number;
  centerLat: number;
  centerLon: number;
}

export function tileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}

export function parseTileKey(key: string): TileCoord {
  const [z, x, y] = key.split('/').map(Number);
  return { z, x, y };
}

const DEG2RAD = Math.PI / 180;

/** Долгота/широта → дробные координаты тайла z. */
export function lonLatToTileFraction(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = lat * DEG2RAD;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/** Долгота/широта → целочисленный тайл z. */
export function lonLatToTile(lon: number, lat: number, z: number): TileCoord {
  const f = lonLatToTileFraction(lon, lat, z);
  const n = 2 ** z;
  return {
    z,
    x: Math.min(n - 1, Math.max(0, Math.floor(f.x))),
    y: Math.min(n - 1, Math.max(0, Math.floor(f.y))),
  };
}

/** Координаты внутри тайла (px, py; extent=4096, y вниз) → долгота/широта. */
export function tileUnitToLonLat(z: number, x: number, y: number, px: number, py: number, extent = 4096): LonLat {
  const n = 2 ** z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const wy = y + py / extent;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / n)));
  return { lat: latRad / DEG2RAD, lon };
}

/** Географические границы тайла. */
export function tileGeoBounds(z: number, x: number, y: number): TileGeoBounds {
  const nw = tileUnitToLonLat(z, x, y, 0, 0);
  const se = tileUnitToLonLat(z, x, y, 4096, 4096);
  const c = tileUnitToLonLat(z, x, y, 2048, 2048);
  return { west: nw.lon, east: se.lon, north: nw.lat, south: se.lat, centerLat: c.lat, centerLon: c.lon };
}

/** Приблизительный размер единицы тайла (1/4096 тайла) в метрах на широте lat. */
export function tileMetersPerUnit(z: number, lat: number): number {
  const earthCircumference = 40075016.686;
  return (earthCircumference * Math.cos(lat * DEG2RAD)) / (2 ** z * 4096);
}

/** Прямоугольник тайла в якорной ENU-системе Three (X — восток, Z — юг). */
export interface TileLocalRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  /** Средняя высота поверхности эллипсоида в углах тайла (якорные Y, обычно чуть ниже 0). */
  groundY: number;
  /** Углы тайла в локальных координатах: СЗ, СВ, ЮВ, ЮЗ. */
  corners: { lon: number; lat: number; x: number; y: number; z: number }[];
}

/** Вычисляет прямоугольник тайла в якорной ENU (используется для LOD и выбора тайлов). */
export function tileLocalRect(z: number, x: number, y: number, anchor: GeoOrigin): TileLocalRect {
  const b = tileGeoBounds(z, x, y);
  const mk = (lat: number, lon: number) => {
    const p = geodeticToThreeLocal(lat, lon, 0, anchor);
    return { lon, lat, x: p.x, y: p.y, z: p.z };
  };
  const corners = [
    mk(b.north, b.west),
    mk(b.north, b.east),
    mk(b.south, b.east),
    mk(b.south, b.west),
  ];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let groundY = 0;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x);
    minZ = Math.min(minZ, c.z);
    maxZ = Math.max(maxZ, c.z);
    groundY += c.y / corners.length;
  }
  const c = mk(b.centerLat, b.centerLon);
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    centerX: c.x,
    centerZ: c.z,
    groundY: c.y,
    corners,
  };
}
