/**
 * D7.4 — типология и каталог всех станций метро (для универсальных 3D-интерьеров).
 *
 * Доступные данные (public/data/metro.json): линии со станциями (координаты), глубины лишь
 * у 26 названий, архитектура — у 7. Поэтому для большинства станций тип и глубина
 * определяются ПРИБЛИЖЁННО (по линии, базовой глубине линии и детерминированному хешу
 * названия). Это эвристика, а не достоверная архитектурная справка.
 */
import type { MetroFile } from '../../world/types';

export const REFERENCE_STATION_NAMES = [
  'Маяковская',
  'Комсомольская',
  'Площадь Революции',
  'Киевская',
  'Новослободская',
  'Белорусская',
  'Проспект Мира',
  'Электрозаводская',
  'Таганская',
  'Краснопресненская',
] as const;
export type ReferenceStationName = (typeof REFERENCE_STATION_NAMES)[number];

export type StationArchetype =
  | 'pylon' // пилонная (глубокого заложения)
  | 'column' // колонная (глубокого заложения, своды)
  | 'single_vault' // односводчатая
  | 'multi_span' // многопролётная (плоское балочное перекрытие)
  | 'shallow_column' // колонная мелкого заложения (низкое плоское перекрытие)
  | 'surface' // наземная
  | 'elevated'; // эстакадная

export interface StationLineRef {
  ref: string;
  name: string;
  color: string;
}

export interface StationMeta {
  name: string;
  lat: number;
  lon: number;
  primaryRef: string;
  lineName: string;
  lineColor: string;
  lineColorInt: number;
  lines: StationLineRef[];
  /** Справочная/условная глубина, м (для наземных/эстакадных — 0). */
  depth: number;
  /** Высота установки модели: -depth под землёй, 0 наземная, +6 эстакадная. */
  baseHeight: number;
  archetype: StationArchetype;
  isDeep: boolean;
  transfer: boolean;
  camHeadingDeg: number;
  rotationY: number;
  halfLen: number;
  hash: number;
  isReference: boolean;
  /** Глубина не из справочника станций, а из базовой глубины линии (приближённо). */
  approxDepth: boolean;
  /** Тип определён эвристикой (нет записи architecture). */
  approxType: boolean;
  /** Архитектурная справка из metro.json, если есть. */
  archNote?: string;
}

const RING_REFS = new Set(['5', '11', '11А']);

/** Наземные станции (по общеизвестной типологии; приближённый список). */
const SURFACE_NAMES = new Set([
  'Студенческая',
  'Кутузовская',
  'Фили',
  'Багратионовская',
  'Филёвский парк',
  'Пионерская',
  'Кунцевская',
  'Партизанская',
]);

export function stationHash(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function classifyArchetype(
  name: string,
  depth: number,
  refs: string[],
  archType: string | undefined,
  hash: number,
): StationArchetype {
  if (refs.includes('13')) return 'elevated'; // монорельс — эстакадный
  if (name === 'Воробьёвы горы') return 'elevated';
  if (refs.includes('12') || SURFACE_NAMES.has(name)) return 'surface'; // Бутовская — наземная
  if (archType) {
    if (/пилон/i.test(archType)) return 'pylon';
    if (/колон/i.test(archType)) return 'column';
    if (/свод/i.test(archType)) return 'single_vault';
  }
  const r10 = hash % 10;
  if (depth <= 14) {
    if (r10 < 4) return 'single_vault';
    if (r10 < 7) return 'shallow_column';
    return 'multi_span';
  }
  // Глубокое заложение: кольцевая линия — преимущественно пилонные
  if (refs.includes('5')) return r10 < 7 ? 'pylon' : 'column';
  if (r10 < 3) return 'pylon';
  if (r10 < 6) return 'column';
  if (r10 < 8) return 'single_vault';
  return 'multi_span';
}

/**
 * Строит каталог всех уникальных станций из metro.json (с отбрасыванием дублей
 * «одноимённых» станций разных линий в одну запись с перечнем линий).
 */
export function buildStationCatalog(metro: MetroFile): Map<string, StationMeta> {
  interface Acc {
    lat: number;
    lon: number;
    refs: string[];
    firstRef: string;
  }
  const acc = new Map<string, Acc>();
  for (const line of metro.lines) {
    const meta = metro.lineFix[line.ref] ?? metro.lineMeta[line.ref] ?? { name: `Линия ${line.ref}`, color: 0x8a94a6 };
    for (const [name, lat, lon] of line.stations) {
      if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) continue;
      let a = acc.get(name);
      if (!a) {
        a = { lat, lon, refs: [], firstRef: line.ref };
        acc.set(name, a);
      }
      if (!a.refs.includes(line.ref)) a.refs.push(line.ref);
    }
    void meta;
  }

  const out = new Map<string, StationMeta>();
  for (const [name, a] of acc) {
    const hash = stationHash(name);
    const primaryRef = a.firstRef;
    const lines: StationLineRef[] = a.refs.map((ref) => {
      const lm = metro.lineFix[ref] ?? metro.lineMeta[ref] ?? { name: `Линия ${ref}`, color: 0x8a94a6 };
      return { ref, name: lm.name, color: `#${(lm.color & 0xffffff).toString(16).padStart(6, '0')}` };
    });
    const meta0 = metro.lineFix[primaryRef] ?? metro.lineMeta[primaryRef] ?? { name: `Линия ${primaryRef}`, color: 0x8a94a6 };
    const knownDepth = metro.stationDepths[name];
    const baseDepth = Math.abs(metro.lineBaseDepth[primaryRef] ?? 20);
    const depthRaw = knownDepth != null ? Math.abs(knownDepth) : baseDepth;
    const arch = metro.architecture[name];
    const archType = arch?.type;
    const archetype = classifyArchetype(name, depthRaw, a.refs, archType, hash);
    const isSurfaceLike = archetype === 'surface' || archetype === 'elevated';
    const depth = isSurfaceLike ? 0 : depthRaw;
    const baseHeight = archetype === 'elevated' ? 6 : archetype === 'surface' ? 0 : -depth;

    // Курс платформы по соседним станциям основной линии (кольцевые линии замыкаются).
    let camHeadingDeg = 0;
    let rotationY = 0;
    const line = metro.lines.find((l) => l.ref === primaryRef);
    if (line) {
      const n = line.stations.length;
      let idx = line.stations.findIndex((s) => s[0] === name);
      if (idx < 0) idx = 0;
      let prev = line.stations[idx - 1] ?? null;
      let next = line.stations[idx + 1] ?? null;
      if (RING_REFS.has(primaryRef) && n > 2) {
        if (!prev) prev = line.stations[n - 1];
        if (!next) next = line.stations[0];
      }
      if (prev && next) {
        const cosLat = Math.cos((a.lat * Math.PI) / 180);
        const east = (next[2] - prev[2]) * 111320 * cosLat;
        const north = (next[1] - prev[1]) * 111320;
        camHeadingDeg = (Math.atan2(east, north) * 180) / Math.PI;
        rotationY = Math.atan2(north, east);
      }
    }

    out.set(name, {
      name,
      lat: a.lat,
      lon: a.lon,
      primaryRef,
      lineName: meta0.name,
      lineColor: `#${(meta0.color & 0xffffff).toString(16).padStart(6, '0')}`,
      lineColorInt: meta0.color,
      lines,
      depth,
      baseHeight,
      archetype,
      isDeep: !isSurfaceLike && depth > 14,
      transfer: a.refs.length > 1,
      camHeadingDeg,
      rotationY,
      halfLen: 46 + (hash % 9),
      hash,
      isReference: (REFERENCE_STATION_NAMES as readonly string[]).includes(name),
      approxDepth: !isSurfaceLike && knownDepth == null,
      approxType: !archType,
      archNote: arch?.note,
    });
  }
  return out;
}

export const ARCHETYPE_LABEL: Record<StationArchetype, string> = {
  pylon: 'пилонная',
  column: 'колонная',
  single_vault: 'односводчатая',
  multi_span: 'многопролётная',
  shallow_column: 'колонная мелкого заложения',
  surface: 'наземная',
  elevated: 'эстакадная',
};
