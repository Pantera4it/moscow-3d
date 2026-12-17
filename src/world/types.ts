/** Типы справочных данных, извлечённых из legacy MOSCOW 3D (public/data/*.json). */

export type LineColorMap = Record<string, { name: string; color: number; status?: string }>;

export interface MetroLine {
  ref: string;
  /** [название станции, широта, долгота] */
  stations: [string, number, number][];
}

export interface MetroFile {
  source: string;
  note: string;
  lines: MetroLine[];
  lineMeta: LineColorMap;
  lineFix: LineColorMap;
  stationDepths: Record<string, number>;
  lineBaseDepth: Record<string, number>;
  architecture: Record<string, { type: string; note: string }>;
}

export interface District {
  /** Название района */
  n: string;
  /** Центр [широта, долгота] */
  c: [number, number];
  /** Площадь, км² */
  a: number;
  /** Код округа (из legacy) */
  e: number;
  /** Кольца границ: [долгота, широта][] */
  r: [number, number][][];
}

export interface DistrictsFile {
  source: string;
  license: string;
  districts: District[];
  simplifiedFallback: unknown;
}

export interface EpochMeta {
  key: string;
  year: number;
  label: string;
  period: string;
  short: string;
  desc: string;
  changes: string[];
  maxH: number;
  hideModern: boolean;
  [key: string]: unknown;
}

export interface EpochsFile {
  order: string[];
  meta: Record<string, EpochMeta>;
  landmarks: Record<string, [number, number][]>;
  metroOpen: Record<string, number>;
  metroLineOpen: Record<string, number>;
}

export interface LandmarkInfo {
  name: string;
  kind: string;
  builder: string;
  lat: number;
  lon: number;
  desc: string;
  facts: [string, string][];
  warn: string;
  source: string;
  coordSource?: string;
}

export interface Airport {
  code: string;
  name: string;
  lat: number;
  lon: number;
  hdg: number;
  len: number;
  width: number;
  runways: number;
  city: string;
}

export interface ParkPoint {
  name: string;
  lat: number;
  lon: number;
  r: number;
}

export interface CityEvent {
  id: string;
  type: string;
  name: string;
  lat: number;
  lon: number;
  r: number;
  active: boolean;
}

export interface ObservationPoint {
  name: string;
  lat: number;
  lon: number;
  kind: string;
}

export interface TourStep {
  name: string;
  ll: [number, number];
}

export interface Tour {
  name: string;
  kind: 'city' | 'theme';
  steps: TourStep[];
}

export interface CatalogFile {
  airports: Airport[];
  parkPoints: ParkPoint[];
  riverPoints: [number, number][];
  events: CityEvent[];
  observationPoints: ObservationPoint[];
  landmarks: LandmarkInfo[];
  tours: Tour[];
}

export interface WorldData {
  districts: DistrictsFile;
  metro: MetroFile;
  epochs: EpochsFile;
  catalog: CatalogFile;
}
