/**
 * Исторические эпохи D4: чистые функции для сцены и сравнения.
 *
 * ВАЖНО: в MVT/OSM-тайлах нет годов постройки зданий, поэтому «год появления» здания —
 * условная визуальная эвристика по процедурному стилю и высоте (не историческая дата).
 * Достоверные временные данные — только справочники epochs.json (периоды существования
 * ориентиров, годы открытия станций и линий метро).
 */
import type { EpochsFile } from './types';

export interface EpochBuildRule {
  style: string;
  height: number;
}

/** Условный «год появления» здания для фильтра эпох (визуальная эвристика, не данные OSM). */
export function approxBuildingYear(b: EpochBuildRule | null | undefined): number {
  if (!b) return 1950;
  const style = b.style || 'lowrise';
  const base: Record<string, number> = {
    historic: 1850,
    lowrise: 1900,
    industrial: 1900,
    stalin: 1935,
    panel: 1960,
    commercial: 1985,
    modern: 1995,
    business: 2000,
    highrise: 2000,
  };
  let y = base[style] ?? 1950;
  const h = b.height || 0;
  if (h > 250) y = Math.max(y, 2010);
  else if (h > 180) y = Math.max(y, 2000);
  else if (h > 120) y = Math.max(y, 1970);
  else if (h > 70) y = Math.max(y, 1955);
  else if (h > 40) y = Math.max(y, 1935);
  if (style === 'highrise' || style === 'business') y = Math.max(y, 1995);
  return y;
}

export function epochYear(epochs: EpochsFile, key: string): number | null {
  if (key === 'now') return null;
  const meta = epochs.meta[key];
  return meta && Number.isFinite(meta.year) ? meta.year : null;
}

/** Ориентир существует в году year согласно интервалам [[from, to], ...]. */
export function isLandmarkPresent(epochs: EpochsFile, name: string, year: number | null): boolean {
  if (year == null) return true;
  const intervals = epochs.landmarks[name];
  if (!intervals || !intervals.length) return true;
  for (const [from, to] of intervals) {
    if (year >= from && year <= to) return true;
  }
  return false;
}

function normName(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

/** Год открытия станции: прямой справочник, иначе год открытия линии; null — нет данных. */
export function stationOpenYear(epochs: EpochsFile, stationName: string, lineRef: string): number | null {
  const key = normName(stationName);
  const direct = epochs.metroOpen[key] ?? epochs.metroOpen[stationName];
  if (typeof direct === 'number') return direct;
  // Прямой поиск по нормализованным ключам (регистр/ё могут различаться)
  for (const [name, y] of Object.entries(epochs.metroOpen ?? {})) {
    if (normName(name) === key) return y;
  }
  const lineYear = epochs.metroLineOpen[lineRef];
  return typeof lineYear === 'number' ? lineYear : null;
}

export function stationOpenedBy(
  epochs: EpochsFile,
  stationName: string,
  lineRef: string,
  year: number | null,
): boolean {
  if (year == null) return true;
  const openYear = stationOpenYear(epochs, stationName, lineRef);
  // Нет датировки — не скрываем станцию в исторической эпохе (честнее, чем выдумывать год)
  return openYear == null ? true : openYear <= year;
}

export function lineOpenedBy(epochs: EpochsFile, lineRef: string, year: number | null): boolean {
  if (year == null) return true;
  const y = epochs.metroLineOpen[lineRef];
  return typeof y === 'number' ? y <= year : false;
}

export interface EpochComparison {
  year: number | null;
  landmarksPresent: number;
  landmarksTotal: number;
  hiddenLandmarks: string[];
  metroStationsOpen: number;
  metroStationsTotal: number;
  metroLinesOpen: number;
  metroLinesTotal: number;
  changes: string[];
  desc: string;
  label: string;
  period: string;
}

/** Сводка «эпоха vs современность» по доступным достоверным данным. */
export function epochComparison(
  epochs: EpochsFile,
  key: string,
  landmarkNames: string[],
  metroLines: { ref: string; stationNames: string[] }[],
  totalStations: number,
): EpochComparison {
  const meta = epochs.meta[key] ?? epochs.meta.now;
  const year = epochYear(epochs, key);
  const hiddenLandmarks = landmarkNames.filter((n) => !isLandmarkPresent(epochs, n, year));
  let stationsOpen = 0;
  let linesOpen = 0;
  const allStationNames = new Set<string>();
  for (const line of metroLines) {
    for (const name of line.stationNames) allStationNames.add(normName(name));
    let lineHas = false;
    for (const name of line.stationNames) {
      if (stationOpenedBy(epochs, name, line.ref, year)) {
        lineHas = true;
        break;
      }
    }
    if (lineHas) linesOpen++;
  }
  for (const name of allStationNames) {
    // станция открыта, если открыта хотя бы на одной линии
    let open = false;
    for (const line of metroLines) {
      if (line.stationNames.some((n) => normName(n) === name) && stationOpenedBy(epochs, name, line.ref, year)) {
        open = true;
        break;
      }
    }
    if (open) stationsOpen++;
  }
  return {
    year,
    landmarksPresent: landmarkNames.length - hiddenLandmarks.length,
    landmarksTotal: landmarkNames.length,
    hiddenLandmarks,
    metroStationsOpen: year == null ? totalStations : stationsOpen,
    metroStationsTotal: totalStations,
    metroLinesOpen: year == null ? metroLines.length : linesOpen,
    metroLinesTotal: metroLines.length,
    changes: Array.isArray(meta?.changes) ? meta.changes : [],
    desc: meta?.desc ?? '',
    label: meta?.label ?? key,
    period: meta?.period ?? '',
  };
}

export function epochStyleLabel(style: string): string {
  switch (style) {
    case 'historic':
      return 'историческая застройка';
    case 'stalin':
      return 'сталинская архитектура';
    case 'panel':
      return 'панельный дом';
    case 'modern':
      return 'современный жилой/общественный';
    case 'highrise':
      return 'высотное здание';
    case 'business':
      return 'деловой центр / бизнес-здание';
    case 'commercial':
      return 'коммерческое здание';
    case 'industrial':
      return 'промышленное здание';
    case 'lowrise':
      return 'малоэтажное здание';
    default:
      return style || 'здание';
  }
}
