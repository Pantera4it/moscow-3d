/**
 * Палитры, стили и детерминированные процедурные правила D1.
 *
 * ВАЖНО: цвета дорог/воды/зелени, ширина дорог, формы крыш, архитектурные стили,
 * окна/балконы — визуальные (процедурные) решения, а не данные OSM. Реальные данные
 * тайла: геометрия контуров/линий, render_height, render_min_height, colour, hide_3d,
 * классы/подклассы/названия объектов.
 */
import { CSS_COLOR_NAMES } from './cssColors';
import type { BuildingStyle, RoofForm } from './types';

export type Rgb = [number, number, number];

// ---------------------------------------------------------------------------
// Детерминированный ГПСЧ
// ---------------------------------------------------------------------------

/** Быстрый 32-битный хеш (для стабильных процедурных признаков объекта). */
export function hash32(a: number, b = 0, c = 0): number {
  let h = (a | 0) ^ Math.imul(b | 0, 0x9e3779b1) ^ Math.imul(c | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** ГПСЧ с возвратом float в [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Цвета
// ---------------------------------------------------------------------------

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Разбирает CSS-цвет (#rgb, #rrggbb, rgb(), имя цвета) в sRGB 0..255. */
export function parseCssColour(css: string): Rgb | null {
  const s = css.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return Number.isFinite(r + g + b) ? [r, g, b] : null;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return Number.isFinite(r + g + b) ? [r, g, b] : null;
    }
    return null;
  }
  const rgbMatch = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(s);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  const named = CSS_COLOR_NAMES[s];
  if (typeof named === 'number') return [(named >> 16) & 255, (named >> 8) & 255, named & 255];
  return null;
}

/** CSS-цвет (строка) → линейный RGB для вершинных цветов Three.js. */
export function cssToLinear(css: string): Rgb {
  const rgb = parseCssColour(css) ?? [160, 150, 140];
  return [srgbToLinear(rgb[0] / 255), srgbToLinear(rgb[1] / 255), srgbToLinear(rgb[2] / 255)];
}

export function rgbToCss(rgb: Rgb): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[c(rgb[0]), c(rgb[1]), c(rgb[2])].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Масштабирует/смешивает линейный цвет. */
export function scaleLinear(c: Rgb, k: number): Rgb {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export function mixLinear(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Разбирает properties.colour OpenMapTiles (hex, CSS-имя или список через ';'). */
export function parseOsmColour(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const tokens = raw.split(';').map((t) => t.trim());
  for (const token of tokens) {
    const rgb = parseCssColour(token);
    if (rgb) return rgbToCss(rgb);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Здания: процедурные стили, формы крыш, палитры
// ---------------------------------------------------------------------------

export const FALLBACK_WALLS: Record<BuildingStyle, string[]> = {
  highrise: ['#71879a', '#667e93', '#7f95a6', '#5d768c', '#8b9eab', '#6f889b'],
  modern: ['#b9b3a8', '#a9b1b9', '#c4bbac', '#9da6ac', '#b8a792', '#c9c3b7'],
  panel: ['#b8b8b4', '#c3bfb5', '#adb4bb', '#cfc9bd', '#a6b0b6', '#d2ccc0'],
  stalin: ['#b39a81', '#bfa48a', '#a78f79', '#c9b49a', '#b29b88', '#c0a890'],
  historic: ['#c2a184', '#b58d6c', '#ceb193', '#ab8167', '#c7a78c', '#bfab95', '#a99581', '#cdb69d', '#b98f75', '#d6bea3'],
  business: ['#5d7284', '#6b8092', '#506575', '#788a99', '#63798c', '#7d8f9d'],
  commercial: ['#c5bcae', '#b7b0a6', '#d0c6b7', '#aab0b5', '#c9b9a6', '#bfb5a4'],
  industrial: ['#9a7765', '#8f8a83', '#a58168', '#807e79', '#ad9d8e', '#8d7669'],
  lowrise: ['#d2b596', '#c4a184', '#dcc4a6', '#b89278', '#d0bfa6', '#b6a18a', '#c9ad90'],
};

export const STYLE_LABEL_RU: Record<BuildingStyle, string> = {
  highrise: 'высотное здание / небоскрёб (процедурный облик)',
  modern: 'современный жилой комплекс (процедурный облик)',
  panel: 'панельный дом / хрущёвка (процедурный облик)',
  stalin: 'сталинская архитектура (процедурный облик)',
  historic: 'историческая застройка (процедурный облик)',
  business: 'деловой центр (процедурный облик)',
  commercial: 'торговое или общественное здание (процедурный облик)',
  industrial: 'промышленное здание (процедурный облик)',
  lowrise: 'малоэтажная застройка (процедурный облик)',
};

/** Числовые идентификаторы стилей для шейдера фасадов (0 зарезервирован под крыши). */
export const STYLE_ID: Record<BuildingStyle, number> = {
  historic: 1,
  stalin: 2,
  panel: 3,
  modern: 4,
  highrise: 5,
  business: 6,
  industrial: 7,
  commercial: 8,
  lowrise: 9,
};

export function styleIdOf(style: BuildingStyle): number {
  return STYLE_ID[style] ?? 0;
}

export const ROOF_LABEL_RU: Record<RoofForm, string> = {
  flat: 'плоская',
  gable: 'двускатная',
  hip: 'вальмовая',
  crown: 'ступенчатая (ярусная)',
};

export const ROOF_COLOURS_PITCHED = ['#8a5a44', '#7c4f3c', '#6d5445', '#99664c', '#5e6b5e', '#76706a', '#84594a'];
export const ROOF_COLOURS_FLAT = ['#67696b', '#73726e', '#5f6468', '#7b776f', '#6c6963'];

// Классификаторы функции здания по POI (OpenMapTiles: class/subclass).
// Это эвристика по реальным POI внутри контура; при отсутствии POI — геометрия/высота.
const INDUSTRIAL_RE = /(^|[\/_])(industrial|factory|warehouse|works|depot|car_repair|car_wash|fuel|power|substation|construction|garage)/i;
const OFFICE_RE = /(^|[\/_])(office|company|bank|government|insurance|telecommunication|police|townhall|embassy|courthouse|post_office|it)/i;
const COMMERCIAL_RE = /(^|[\/_])(shop|grocery|supermarket|clothing_store|clothes|department_store|mall|market|restaurant|cafe|fast_food|bar|pub|hotel|lodging|bakery|butcher|electronics|furniture|hardware|jewelry|travel_agency|beauty|cosmetics|alcohol_shop|tobacco|watches|gift|florist|atm)/i;
const PUBLIC_RE = /(^|[\/_])(school|university|college|kindergarten|hospital|clinic|museum|theatre|cinema|library|place_of_worship|art_gallery|community_centre|stadium)/i;

export interface StylePoiSignals {
  industrial: number;
  office: number;
  commercial: number;
  public: number;
}

export function poiClassSignals(poiClasses: readonly string[] | undefined): StylePoiSignals {
  const s: StylePoiSignals = { industrial: 0, office: 0, commercial: 0, public: 0 };
  if (!poiClasses) return s;
  for (const raw of poiClasses) {
    const pc = raw.toLowerCase();
    if (INDUSTRIAL_RE.test(pc)) s.industrial++;
    if (OFFICE_RE.test(pc)) s.office++;
    if (COMMERCIAL_RE.test(pc)) s.commercial++;
    if (PUBLIC_RE.test(pc)) s.public++;
  }
  return s;
}

/**
 * Выбор процедурного архитектурного стиля по высоте/площади и POI-подсказкам.
 * r — детерминированный [0,1). POI дают лишь эвристическую функцию здания
 * (офис/торговля/промышленность/общественное), а не точную архитектурную классификацию.
 */
export function chooseStyle(
  r: number,
  height: number,
  areaM2: number,
  isPart: boolean,
  poiClasses?: readonly string[],
): BuildingStyle {
  if (isPart) {
    if (height >= 80) return r < 0.3 ? 'business' : 'highrise';
    if (height >= 30) return r < 0.5 ? 'modern' : 'stalin';
    return 'historic';
  }
  const sig = poiClassSignals(poiClasses);

  // Промышленные/складские объекты: низкие/средние, с большим пятном или явным POI.
  if (sig.industrial > 0 && height <= 35 && (sig.industrial > sig.office + sig.commercial || areaM2 > 1400)) {
    return 'industrial';
  }
  if (height < 30 && areaM2 > 5200 && r < 0.45 + sig.industrial * 0.12) return 'industrial';

  // Деловые центры: офисы в высотных зданиях или крупные административные корпуса.
  if (sig.office > 0 && (height >= 48 || (height >= 28 && areaM2 > 2200 && r > 0.35))) {
    return 'business';
  }
  if (sig.office > 0 && height >= 80) return 'business';
  if (sig.office > 0 && sig.commercial === 0 && sig.public === 0 && height >= 35) return 'business';

  // Торговые и общественные здания.
  const civic = sig.commercial + sig.public;
  if (civic > 0 && (height >= 14 || areaM2 > 900)) {
    if (height >= 90) return r < 0.6 ? 'business' : 'highrise';
    if (height >= 55) return 'business';
    return 'commercial';
  }

  // Высотные здания и небоскрёбы.
  if (height >= 90) {
    if (r < 0.13 && height < 220) return 'stalin';
    return r < 0.86 ? 'highrise' : 'business';
  }
  if (height >= 55) {
    if (r < 0.22) return 'stalin';
    if (r < 0.74) return 'modern';
    return 'business';
  }
  if (height >= 30) {
    if (areaM2 > 3200 && r < 0.28) return 'commercial';
    if (r < 0.25) return 'stalin';
    if (r < 0.64) return 'panel';
    if (r < 0.86) return 'modern';
    return 'business';
  }
  if (height >= 14) {
    if (areaM2 > 3000 && r < 0.32) return 'commercial';
    if (r < 0.46) return 'panel';
    if (r < 0.74) return 'historic';
    if (r < 0.88) return 'stalin';
    return 'modern';
  }
  if (areaM2 > 2600 && r < 0.35) return 'commercial';
  if (areaM2 > 5000 && r < 0.5) return 'industrial';
  return 'lowrise';
}

export interface RoofContext {
  style: BuildingStyle;
  height: number;
  areaM2: number;
  isPart: boolean;
  clipped: boolean;
  hasHoles: boolean;
  convex: boolean;
  r: number;
}

/** Выбор процедурной формы крыши. Скатные крыши — только для выпуклых контуров без дыр. */
export function chooseRoofForm(ctx: RoofContext): RoofForm {
  const { style, height, areaM2, isPart, clipped, hasHoles, convex, r } = ctx;
  if (isPart || clipped || hasHoles || !convex) return 'flat';
  if (height < 7 || areaM2 < 90 || areaM2 > 4200) return 'flat';
  if (style === 'stalin' && height >= 30) return r < 0.35 ? 'crown' : 'flat';
  if (
    style === 'highrise' ||
    style === 'modern' ||
    style === 'business' ||
    style === 'panel' ||
    style === 'commercial' ||
    style === 'industrial'
  ) {
    return 'flat';
  }
  if (style === 'historic') {
    if (r < 0.42) return 'flat';
    if (r < 0.68) return 'hip';
    return 'gable';
  }
  // lowrise
  if (r < 0.36) return 'flat';
  if (r < 0.66) return 'gable';
  return 'hip';
}

/** Высота скатной части крыши (от карниза до конька), м. */
export function roofRiseFor(form: RoofForm, height: number, areaM2: number): number {
  if (form === 'flat' || form === 'crown') return 0;
  const span = Math.sqrt(Math.max(1, areaM2));
  const base = Math.max(1.2, Math.min(4.2, span * 0.16));
  return Math.min(base, height * 0.32);
}

// ---------------------------------------------------------------------------
// Окна / балконы
// ---------------------------------------------------------------------------

export const WINDOW_GLASS = ['#2f3f4f', '#3a4d5c', '#34434d', '#455866', '#2c3a44'];
export const WINDOW_GLASS_HIGHRISE = ['#4f7896', '#5b88a6', '#3f6784', '#6d97b0', '#486f8c'];
export const WINDOW_WARM = ['#efcf96', '#e8c07a', '#f2d9a6'];

// ---------------------------------------------------------------------------
// Дороги и железные дороги (визуальные ширины и цвета)
// ---------------------------------------------------------------------------

export interface RoadStyle {
  /** Ширина проезжей части/полотна, м (визуальная оценка). */
  widthM: number;
  /** Тротуар с каждой стороны, м (0 — без тротуара; визуальная оценка). */
  sidewalkM: number;
  /** CSS-цвет полотна (linear считается на месте). */
  colour: string;
  /** CSS-цвет обводки/бордюра. */
  casing: string;
  /** Порядок отрисовки: чем больше, тем «главнее» (выше по y). */
  rank: number;
  /** Осевая разметка (прерывистая) для крупных улиц. */
  marking: boolean;
}

const ROAD_STYLES: Record<string, Omit<RoadStyle, 'marking'> & { marking?: boolean }> = {
  motorway: { widthM: 20, sidewalkM: 2.2, colour: '#4e5359', casing: '#383c41', rank: 9, marking: true },
  trunk: { widthM: 16.5, sidewalkM: 2.2, colour: '#53585e', casing: '#3b3f44', rank: 8, marking: true },
  primary: { widthM: 14, sidewalkM: 2.0, colour: '#585d64', casing: '#3e4247', rank: 7, marking: true },
  secondary: { widthM: 11.5, sidewalkM: 1.7, colour: '#5f646b', casing: '#43474c', rank: 6, marking: true },
  tertiary: { widthM: 9, sidewalkM: 1.4, colour: '#666b72', casing: '#484c52', rank: 5, marking: true },
  minor: { widthM: 6.8, sidewalkM: 1.0, colour: '#6f747a', casing: '#50545a', rank: 4, marking: false },
  service: { widthM: 4.4, sidewalkM: 0.4, colour: '#7b7e82', casing: '#5c6064', rank: 3, marking: false },
  track: { widthM: 3.4, sidewalkM: 0, colour: '#9a8f7a', casing: '#6d6457', rank: 2, marking: false },
  pier: { widthM: 3.2, sidewalkM: 0, colour: '#b8b0a2', casing: '#7d766b', rank: 2, marking: false },
  ferry: { widthM: 2.2, sidewalkM: 0, colour: '#8fb0c8', casing: '#6b879b', rank: 1, marking: false },
  bridge: { widthM: 4.2, sidewalkM: 0.5, colour: '#63686f', casing: '#454a50', rank: 2, marking: false },
  path: { widthM: 2.1, sidewalkM: 0, colour: '#c9bda6', casing: '#8d8474', rank: 1, marking: false },
};

const PATH_SUBCLASS_WIDTH: Record<string, number> = {
  pedestrian: 4.4,
  footway: 2.1,
  path: 1.8,
  cycleway: 2.2,
  steps: 1.9,
  corridor: 1.8,
  platform: 3.5,
  path_construction: 2.0,
  track: 2.4,
};

/** D6: визуальные цвета пешеходных/вело-подтипов (чтобы типы различались на карте). */
const PATH_SUBCLASS_STYLE: Record<string, { colour: string; casing: string }> = {
  pedestrian: { colour: '#cdbfa6', casing: '#948873' },
  footway: { colour: '#c9bda6', casing: '#8d8474' },
  path: { colour: '#b9ad95', casing: '#8a806c' },
  cycleway: { colour: '#5f9c84', casing: '#3d7561' },
  steps: { colour: '#b7b3aa', casing: '#7f7b73' },
  platform: { colour: '#b9b3a5', casing: '#8e887c' },
  track: { colour: '#9a8f7a', casing: '#6d6457' },
};

/** D6: ширина и оттенок служебных проездов по значению service (дворовые, подъездные и т.п.). */
const SERVICE_STYLE: Record<string, { widthM: number; colour: string }> = {
  driveway: { widthM: 3.8, colour: '#7b7e82' },
  parking_aisle: { widthM: 3.1, colour: '#787b7f' },
  alley: { widthM: 3.5, colour: '#858078' },
  spur: { widthM: 3.8, colour: '#7e8185' },
  crossover: { widthM: 4.2, colour: '#777a7e' },
  emergency_access: { widthM: 3.3, colour: '#808286' },
};

/** Визуальный стиль дороги по class/subclass/brunnel/service. */
export function roadStyle(cls: string, subclass: string, brunnel: string | null, service = ''): RoadStyle | null {
  if (brunnel === 'tunnel' || subclass === 'tunnel') return null;
  if (cls === 'rail') return null;
  if (cls === 'transit') {
    // трамвайные/лёгкие линии в дорожном слое не рисуем (метро — отдельный слой D0)
    if (subclass === 'tram') return null;
    return null;
  }
  const base = ROAD_STYLES[cls];
  if (cls === 'path' || cls === 'path_construction' || cls === 'footway' || cls === 'pedestrian' || cls === 'steps' || cls === 'cycleway') {
    const w = PATH_SUBCLASS_WIDTH[subclass] ?? 2.1;
    const subStyle = PATH_SUBCLASS_STYLE[subclass];
    const colour = cls === 'path_construction' ? '#b6ad9c' : subStyle?.colour ?? base?.colour ?? '#c9bda6';
    const casing = cls === 'path_construction' ? '#847c6e' : subStyle?.casing ?? base?.casing ?? '#8d8474';
    // велодорожки — чуть выше по порядку отрисовки, чтобы не терялись под пешеходными
    const rank = subclass === 'cycleway' ? 1.2 : 1;
    return { widthM: w, sidewalkM: 0, colour, casing, rank, marking: false };
  }
  if (base) {
    if (cls === 'service') {
      const sv = SERVICE_STYLE[service];
      if (sv) return { widthM: sv.widthM, sidewalkM: 0.4, colour: sv.colour, casing: base.casing, rank: base.rank, marking: false };
    }
    return {
      widthM: base.widthM,
      sidewalkM: base.sidewalkM ?? 0,
      colour: base.colour,
      casing: base.casing,
      rank: base.rank,
      marking: base.marking ?? false,
    };
  }
  // Неизвестные классы (в т.ч. *_construction) — тонкая служебная линия
  if (cls.endsWith('_construction')) {
    return { widthM: 4, sidewalkM: 0, colour: '#b6ad9c', casing: '#847c6e', rank: 2, marking: false };
  }
  return { widthM: 3.5, sidewalkM: 0, colour: '#9a9b9c', casing: '#6e7072', rank: 2, marking: false };
}

export const SIDEWALK_COLOUR = '#b9b5ad';
export const SIDEWALK_BRIDGE_COLOUR = '#c3c5c7';
export const CURB_COLOUR = '#7c7a75';

/** Приподнятие мостов/эстакад над землёй, м. */
export const BRIDGE_LIFT_M = 5.2;
export const RAMP_LIFT_M = 2.4;

/** Ж/д пути: стиль полотна. */
export function railWidthM(subclass: string): number {
  if (subclass === 'tram') return 2.6;
  if (subclass === 'subway' || subclass === 'light_rail' || subclass === 'monorail') return 3.0;
  return 3.6;
}

export const RAIL_COLOUR = '#8d8a86';
export const RAIL_CASING = '#5f5c58';
export const RAIL_TIE_COLOUR = '#b7ab97';

// ---------------------------------------------------------------------------
// Вода, зелень, землепользование
// ---------------------------------------------------------------------------

export function waterColour(cls: string): string {
  switch (cls) {
    case 'river':
      return '#3d6f93';
    case 'pond':
      return '#3b6c8d';
    case 'lake':
      return '#3a6a8b';
    case 'swimming_pool':
      return '#4a8ca8';
    default:
      return '#3d6f93';
  }
}

export function waterwayColour(cls: string): string {
  switch (cls) {
    case 'river':
      return '#3d6f93';
    case 'canal':
      return '#3f7194';
    case 'stream':
      return '#4a7c9c';
    case 'drain':
    case 'ditch':
      return '#567a8e';
    default:
      return '#4a7c9c';
  }
}

/** Визуальная ширина линейного водотока (waterway), м. */
export function waterwayWidthM(cls: string): number {
  switch (cls) {
    case 'river':
      return 14;
    case 'canal':
      return 11;
    case 'stream':
      return 3.6;
    case 'drain':
    case 'ditch':
      return 2.2;
    default:
      return 4;
  }
}

export function landcoverColour(cls: string, subclass: string): string {
  if (cls === 'wood') return subclass === 'forest' ? '#3c5c40' : '#446347';
  if (cls === 'wetland') return '#5a7d72';
  if (cls === 'farmland') return '#9da679';
  if (cls === 'sand') return '#c8bc91';
  switch (subclass) {
    case 'park':
      return '#62845a';
    case 'grass':
      return '#748d66';
    case 'grassland':
      return '#7f966f';
    case 'garden':
      return '#6d895f';
    case 'flowerbed':
      return '#7c9468';
    case 'scrub':
      return '#738a62';
    case 'recreation_ground':
      return '#6f8a62';
    case 'orchard':
      return '#7e9462';
    default:
      return '#748d66';
  }
}

export function landuseColour(cls: string): string {
  switch (cls) {
    case 'residential':
      return '#b9ad9d';
    case 'commercial':
      return '#b3a3a2';
    case 'retail':
      return '#bca695';
    case 'industrial':
      return '#a5a29d';
    case 'garages':
      return '#a7a29a';
    case 'railway':
      return '#9e9992';
    case 'school':
    case 'college':
    case 'university':
    case 'kindergarten':
      return '#b7b49f';
    case 'hospital':
      return '#c0abab';
    case 'playground':
      return '#c9b99a';
    case 'pitch':
      return '#839c76';
    case 'track':
      return '#b99f88';
    case 'stadium':
      return '#8c9f82';
    case 'cemetery':
      return '#8e9a89';
    case 'military':
      return '#a3a196';
    case 'theme_park':
      return '#a9b694';
    case 'exhibition_centre':
      return '#b5abb7';
    case 'library':
      return '#b6afa4';
    case 'bus_station':
      return '#a8adb2';
    case 'parking':
      return '#7f8285';
    case 'fountain':
      return '#789db4';
    case 'quarter':
    case 'neighbourhood':
    case 'suburb':
      return '#beb5a7';
    default:
      return '#b3aca0';
  }
}

export const PARK_COLOUR = '#5a7d55';

// ---------------------------------------------------------------------------
// Деревья
// ---------------------------------------------------------------------------

export const TREE_TRUNK_COLOUR = '#5b4532';
export const TREE_CONIFER_CROWNS = ['#2f5a3b', '#356844', '#2a5136', '#3a6b45'];
export const TREE_DECIDUOUS_CROWNS = ['#4f7d43', '#5d8c4b', '#6a9752', '#7a9a4d', '#588348', '#7f9a50'];
