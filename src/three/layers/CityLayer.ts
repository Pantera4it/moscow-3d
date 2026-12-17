/**
 * Three.js-слой городской поверхности (тайлы OpenFreeMap / OpenMapTiles).
 *
 * Принимает декодированные TilePayload от TileManager, создаёт BufferGeometry
 * (цвета упакованы в Uint8; нормали зданий считаются в шейдере flatShading)
 * и управляет видимостью подслоёв и LOD:
 *  - LOD0/LOD1 зданий по наклонной дистанции до тайла;
 *  - деревья и дорожная разметка — только вблизи;
 *  - каждый подслой (buildings, roads, water, parks, rail, landuse, trees)
 *    включён/выключен своим переключателем.
 *
 * Геометрия каждого тайла освобождается при вытеснении из кэша (removeTile/dispose).
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
IcosahedronGeometry,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Material,
  type Raycaster,
} from 'three';
import type { OverlayFrameInfo, OverlayLayer } from '../ThreeOverlay';
import { CITY_QUALITY, GEO_ANCHOR, type QualityKey } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';
import { groundDistanceM } from '../../city/tileSelection';
import { tileGeoBounds } from '../../city/tileMath';
import { auditBuildings, type AuditTileInput, type BuildingAuditReport } from '../../city/buildingAudit';
import {
  CITY_LAYER_KEYS,
  type BuildingInfo,
  type BuildingStyle,
  type CityAddressPointInfo,
  type CityLampInstances,
  type CityLayerKey,
  type CityObjectInfo,
  type CityPoiInfo,
  type CityStopInfo,
  type MeshBuffers,
  type StreetLabelInfo,
  type TilePayload,
  type TreeInstances,
} from '../../city/types';
import { TREE_TRUNK_COLOUR } from '../../city/palette';
import { POI_CATEGORIES, categorizePoi, type PoiLayerKey } from '../../city/poiCategories';
import { ATMOSPHERE } from '../atmosphere';
import {
  computeEnvironmentEffects,
  SEASON_PRESETS,
  type EnvironmentEffects,
  type Season,
  type WeatherKind,
} from '../weather';
import { approxBuildingYear, epochStyleLabel } from '../../world/epochs';
import type { SearchItem } from '../../world/search';

type TileItemKind =
  | 'lod0'
  | 'lod1'
  | 'lod2'
  | 'roads'
  | 'markings'
  | 'stops'
  | 'tramStops'
  | 'lamps'
  | 'lampHeads'
  | 'rail'
  | 'tramRail'
  | 'tramCatenary'
  | 'tramPoles'
  | 'water'
  | 'green'
  | 'landuse'
  | 'trees';

/** Высота установки остановок/входов метро над поверхностью эллипсоида (уровень тротуара), м. */
const STOP_GROUND_OFFSET_M = 1.62;

interface TileItem {
  mesh: Mesh;
  layer: CityLayerKey;
  kind: TileItemKind;
}

interface TileView {
  key: string;
  z: number;
  x: number;
  y: number;
  centerLat: number;
  centerLon: number;
  halfDiagM: number;
  /** Наклонная дистанция от камеры до ближайшей точки тайла, м. */
  slantM: number;
  displayed: boolean;
  lod0: Mesh | null;
  lod1: Mesh | null;
  items: TileItem[];
  geometries: BufferGeometry[];
  treeMeshes: InstancedMesh[];
  stopMeshes: InstancedMesh[];
  lampMeshes: InstancedMesh[];
  buildingsCount: number;
  treesCount: number;
  geometryBytes: number;
  // LOD2: метаданные зданий/колец и ленивая генерация деталей
  buildingsMeta: BuildingInfo[];
  ringPool: Float32Array;
  /** Метаданные не-зданий и POI тайла для поиска D4. */
  objects: CityObjectInfo[];
  pois: CityPoiInfo[];
  /** D6: подписи улиц, адресные точки и остановки тайла (для DOM-подписей). */
  streetLabels: StreetLabelInfo[];
  addressPoints: CityAddressPointInfo[];
  stops: CityStopInfo[];
  /** triRef буферов LOD0/LOD1 (индекс здания по треугольнику) — для выбора зданий мышью. */
  triRefLod0: Uint32Array | null;
  triRefLod1: Uint32Array | null;
  detailState: 'none' | 'queued' | 'building' | 'ready';
  detailOrder: Int32Array | null;
  detailCursor: number;
  detailAcc: { balconies: number[]; entrances: number[]; trims: number[] };
  detailMeshes: InstancedMesh[];
  detailsCount: { balconies: number; entrances: number; trims: number };
}

export interface CityLayerStats {
  tiles: number;
  displayedTiles: number;
  lod1Tiles: number;
  lod2Tiles: number;
  lod2Balconies: number;
  lod2Entrances: number;
  lod2Trims: number;
  buildings: number;
  trees: number;
  stops: number;
  lamps: number;
  triangles: number;
  geometryBytes: number;
  layerVisible: Record<CityLayerKey, boolean>;
  lod1DistM: number;
  lod2DistM: number;
}

interface StyleDetailParams {
  floorH: number;
  bayW: number;
  balconyProb: number;
  balconyStartRow: number;
  balconiesPerBuilding: number;
  entranceWidth: number;
  trimH: number;
  trimD: number;
}

const STYLE_DETAIL: Record<BuildingStyle, StyleDetailParams> = {
  historic: { floorH: 3.55, bayW: 2.6, balconyProb: 0.2, balconyStartRow: 2, balconiesPerBuilding: 5, entranceWidth: 2.4, trimH: 0.42, trimD: 0.36 },
  stalin: { floorH: 3.65, bayW: 3.0, balconyProb: 0.26, balconyStartRow: 2, balconiesPerBuilding: 6, entranceWidth: 2.8, trimH: 0.46, trimD: 0.38 },
  panel: { floorH: 2.75, bayW: 3.15, balconyProb: 0.42, balconyStartRow: 1, balconiesPerBuilding: 10, entranceWidth: 2.2, trimH: 0.18, trimD: 0.22 },
  modern: { floorH: 3.0, bayW: 3.3, balconyProb: 0.46, balconyStartRow: 1, balconiesPerBuilding: 10, entranceWidth: 2.6, trimH: 0.22, trimD: 0.26 },
  highrise: { floorH: 3.3, bayW: 2.0, balconyProb: 0, balconyStartRow: 1, balconiesPerBuilding: 0, entranceWidth: 3.0, trimH: 0.28, trimD: 0.3 },
  business: { floorH: 3.55, bayW: 1.9, balconyProb: 0, balconyStartRow: 1, balconiesPerBuilding: 0, entranceWidth: 3.2, trimH: 0.3, trimD: 0.32 },
  industrial: { floorH: 4.4, bayW: 4.4, balconyProb: 0, balconyStartRow: 1, balconiesPerBuilding: 0, entranceWidth: 3.6, trimH: 0.26, trimD: 0.3 },
  commercial: { floorH: 3.45, bayW: 3.0, balconyProb: 0.12, balconyStartRow: 2, balconiesPerBuilding: 4, entranceWidth: 3.0, trimH: 0.34, trimD: 0.36 },
  lowrise: { floorH: 3.0, bayW: 2.7, balconyProb: 0, balconyStartRow: 1, balconiesPerBuilding: 0, entranceWidth: 2.0, trimH: 0.26, trimD: 0.26 },
};

/** Быстрый детерминированный [0,1) для LOD2-генерации. */
function hash01(a: number, b: number, c: number): number {
  let h = Math.imul((a * 374761393) | 0, 0x9e3779b1) ^ Math.imul((b * 668265263) | 0, 0x85ebca6b) ^ Math.imul((c * 2246822519) | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const EARTH_CIRCUMFERENCE_M = 40075016.686;

function packColorsLinear(src: Float32Array): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    out[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
  }
  return out;
}

/** MeshBuffers (non-indexed треугольники) → BufferGeometry с позициями, цветами и атрибутами фасада. */
function geometryFromBuffers(buffers: MeshBuffers, buildingsMeta?: BuildingInfo[]): { geometry: BufferGeometry; bytes: number } {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(buffers.positions, 3));
  const packed = packColorsLinear(buffers.colors);
  geometry.setAttribute('color', new BufferAttribute(packed, 3, true));
  let bytes = buffers.positions.byteLength + packed.byteLength;
  if (buffers.facadeUV && buffers.facadeInfo) {
    geometry.setAttribute('aFacadeUV', new BufferAttribute(buffers.facadeUV, 2, true));
    geometry.setAttribute('aFacadeInfo', new BufferAttribute(buffers.facadeInfo, 2, true));
    bytes += buffers.facadeUV.byteLength + buffers.facadeInfo.byteLength;
  }
  // D4: условный «год появления» здания на вершину — для шейдерного фильтра исторических эпох
  if (buildingsMeta && buffers.triRef && buffers.triRef.length) {
    const vertexCount = buffers.positions.length / 3;
    const years = new Float32Array(vertexCount);
    const triCount = buffers.triRef.length;
    for (let t = 0; t < triCount; t++) {
      const bi = buildingsMeta[buffers.triRef[t]];
      const y = approxBuildingYear(bi ? { style: bi.style, height: bi.height } : null);
      const o = t * 3;
      if (o + 2 < vertexCount) {
        years[o] = y;
        years[o + 1] = y;
        years[o + 2] = y;
      }
    }
    geometry.setAttribute('aBuildYear', new BufferAttribute(years, 1));
    bytes += years.byteLength;
  }
  geometry.computeBoundingSphere();
  return { geometry, bytes };
}

/** Точка внутри плоского кольца из ringPool (пары x,z). */
function pointInFlatRing(ring: Float32Array, start: number, length: number, x: number, z: number): boolean {
  let inside = false;
  const n = Math.floor(length / 2);
  if (n < 3) return false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[start + i * 2];
    const zi = ring[start + i * 2 + 1];
    const xj = ring[start + j * 2];
    const zj = ring[start + j * 2 + 1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Центроид плоского кольца (пары x,z) из ringPool. */
function centroidOfRing(ring: Float32Array, start: number, length: number): { x: number; z: number } {
  const n = Math.floor(length / 2);
  if (n < 1) return { x: 0, z: 0 };
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < n; i++) {
    sx += ring[start + i * 2];
    sz += ring[start + i * 2 + 1];
  }
  return { x: sx / n, z: sz / n };
}

const ROAD_CLASS_LABEL: Record<string, string> = {
  motorway: 'магистраль',
  trunk: 'магистральная улица',
  primary: 'главная улица',
  secondary: 'улица районного значения',
  tertiary: 'улица',
  minor: 'улица/переулок',
  service: 'проезд/служебная',
  path: 'пешеходная дорожка',
  track: 'грунтовая дорога',
  pier: 'причал',
  ferry: 'паром',
  bridge: 'мост',
};

const POI_CLASS_LABEL: Record<string, string> = {
  shop: 'Магазин',
  grocery: 'Продукты',
  cafe: 'Кафе',
  restaurant: 'Ресторан',
  fast_food: 'Фастфуд',
  bank: 'Банк',
  pharmacy: 'Аптека',
  hospital: 'Больница/клиника',
  school: 'Школа/образование',
  office: 'Офис/организация',
  lodging: 'Гостиница',
  clothing_store: 'Магазин одежды',
  alcohol_shop: 'Магазин алкоголя',
  hairdresser: 'Парикмахерская',
  car: 'Автосервис/авто',
  fuel: 'АЗС',
  post: 'Почта',
  police: 'Полиция',
  place_of_worship: 'Храм',
  park: 'Парк',
  railway: 'Железнодорожный объект',
  entrance: 'Вход',
};

// ---------------------------------------------------------------------------
// Процедурный шейдер фасадов LOD1 (окна, рамы, балконы, панельные швы,
// рустовка, витрины, пилястры, светящиеся окна ночью). Генерируется по стилю
// здания (aFacadeInfo.x), seed (aFacadeInfo.y) и локальным координатам стены
// (aFacadeUV * 1024 м). Крышам соответствует styleId = 0 → шейдер ничего не меняет.
// ---------------------------------------------------------------------------

const FACADE_FRAGMENT_PARS = /* glsl */ `
uniform float uNight;
varying vec2 vFacadeUV;
varying vec2 vFacadeInfo;

float facHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float facBand(float x, float a, float b, float aa) {
  return smoothstep(a - aa, a + aa, x) * (1.0 - smoothstep(b - aa, b + aa, x));
}
float facRect(vec2 c, vec2 lo, vec2 hi, float aa) {
  return facBand(c.x, lo.x, hi.x, aa) * facBand(c.y, lo.y, hi.y, aa);
}
`;

const FACADE_FRAGMENT_MAIN = /* glsl */ `
  float facStyleId = floor(vFacadeInfo.x * 15.0 + 0.5);
  if (facStyleId > 0.5) {
    vec2 fuv = vFacadeUV * 1024.0;
    float fseed = vFacadeInfo.y;
    int st = int(facStyleId + 0.5);
    float bayW = 3.0;
    float floorH = 3.2;
    float winW = 0.44;
    float winH = 0.52;
    float sill = 0.24;
    float frameW = 0.055;
    float glassReflect = 0.45;
    float litProb = 0.32;
    float balconyCols = 0.0;
    float balconyMinRow = 1.0;
    float panelSeams = 0.0;
    float pilasters = 0.0;
    float rustic = 0.0;
    float industrialStyle = 0.0;
    float shopfront = 0.0;
    if (st == 1) {
      bayW = 2.6; floorH = 3.55; winW = 0.40; winH = 0.56; sill = 0.28; frameW = 0.08;
      glassReflect = 0.35; litProb = 0.28; balconyCols = 0.22; balconyMinRow = 2.0; rustic = 1.0;
    } else if (st == 2) {
      bayW = 3.0; floorH = 3.65; winW = 0.42; winH = 0.54; sill = 0.26; frameW = 0.07;
      glassReflect = 0.42; litProb = 0.32; balconyCols = 0.26; balconyMinRow = 2.0; pilasters = 1.0;
    } else if (st == 3) {
      bayW = 3.15; floorH = 2.75; winW = 0.38; winH = 0.46; sill = 0.30; frameW = 0.045;
      glassReflect = 0.38; litProb = 0.36; balconyCols = 0.42; balconyMinRow = 1.0; panelSeams = 1.0;
    } else if (st == 4) {
      bayW = 3.3; floorH = 3.0; winW = 0.50; winH = 0.56; sill = 0.20; frameW = 0.04;
      glassReflect = 0.55; litProb = 0.38; balconyCols = 0.46; balconyMinRow = 1.0;
    } else if (st == 5) {
      bayW = 2.0; floorH = 3.3; winW = 0.78; winH = 0.62; sill = 0.17; frameW = 0.025;
      glassReflect = 0.72; litProb = 0.34;
    } else if (st == 6) {
      bayW = 1.9; floorH = 3.55; winW = 0.84; winH = 0.64; sill = 0.14; frameW = 0.03;
      glassReflect = 0.78; litProb = 0.40; shopfront = 1.0;
    } else if (st == 7) {
      bayW = 4.4; floorH = 4.4; winW = 0.60; winH = 0.42; sill = 0.38; frameW = 0.065;
      glassReflect = 0.30; litProb = 0.16; industrialStyle = 1.0;
    } else if (st == 8) {
      bayW = 3.0; floorH = 3.45; winW = 0.50; winH = 0.52; sill = 0.26; frameW = 0.06;
      glassReflect = 0.50; litProb = 0.46; shopfront = 1.0;
    } else {
      bayW = 2.7; floorH = 3.0; winW = 0.32; winH = 0.42; sill = 0.34; frameW = 0.07;
      glassReflect = 0.32; litProb = 0.28;
    }
    float colI = floor(fuv.x / bayW);
    float rowI = floor(fuv.y / floorH);
    vec2 cell = vec2(fract(fuv.x / bayW), fract(fuv.y / floorH));
    float aaU = max(fwidth(fuv.x) / bayW, 0.002);
    float aaV = max(fwidth(fuv.y) / floorH, 0.002);
    float aa = max(aaU, aaV);
    float colRand = facHash(vec2(colI, fseed * 91.7));
    float cellRand = facHash(vec2(colI * 3.1 + 0.7, rowI * 1.7 + fseed * 37.0));
    bool ground = rowI < 0.5;

    // Тонирование базового цвета: умеренная десатурация (OSM colour бывает ярким) + вариация по зданию
    vec3 base = diffuseColor.rgb;
    float lum = dot(base, vec3(0.2126, 0.7152, 0.0722));
    vec3 wall = mix(vec3(lum), base, 0.70) * (0.90 + 0.20 * fseed);
    vec3 col = wall;

    // Панельные швы, рустовка исторического низа, кирпичные строки промышленных зданий
    if (panelSeams > 0.5) {
      float lineX = 1.0 - smoothstep(0.0, 0.03 + aaU, min(cell.x, 1.0 - cell.x));
      float lineY = 1.0 - smoothstep(0.0, 0.03 + aaV, min(cell.y, 1.0 - cell.y));
      col *= 1.0 - max(lineX, lineY) * 0.20;
    }
    if (rustic > 0.5) {
      float band = smoothstep(0.42, 0.5, fract(fuv.y / 0.62));
      col *= 1.0 - 0.10 * band * (1.0 - smoothstep(1.2, 4.6, fuv.y));
    }
    if (industrialStyle > 0.5) {
      float brickY = 1.0 - smoothstep(0.0, 0.035 + aaV, min(cell.y, 1.0 - cell.y));
      float brickX = 1.0 - smoothstep(0.0, 0.025 + aaU, min(cell.x, 1.0 - cell.x));
      col *= 1.0 - max(brickY * 0.35, brickX * 0.25);
    }
    if (pilasters > 0.5) {
      float pil = facBand(cell.x, 0.0, 0.085, aaU) + facBand(cell.x, 0.915, 1.0, aaU);
      col = mix(col, wall * 1.14 + 0.015, clamp(pil, 0.0, 1.0) * 0.85);
    }

    // Витрины на первом этаже (торговые/общественные/деловые здания)
    bool isShop = ground && shopfront > 0.5 && colRand < 0.86;
    float frameMask = 0.0;
    float winMask = 0.0;
    vec3 frameCol = vec3(0.72, 0.71, 0.67);
    vec3 glassCol = vec3(0.10, 0.15, 0.20);
    float shopLit = 0.0;
    if (isShop) {
      float sg = facRect(cell, vec2(0.045, 0.12), vec2(0.955, 0.64), aa);
      float of = facRect(cell, vec2(0.015, 0.08), vec2(0.985, 0.69), aa);
      float mull = facBand(cell.x, 0.48, 0.52, aa);
      float door = facRect(cell, vec2(0.40, 0.02), vec2(0.60, 0.62), aa);
      winMask = clamp(sg * (1.0 - 0.85 * mull), 0.0, 1.0);
      frameMask = clamp(of - sg, 0.0, 1.0);
      frameCol = vec3(0.10, 0.11, 0.12);
      float signBand = facRect(cell, vec2(0.03, 0.72), vec2(0.97, 0.86), aa);
      vec3 signCol = mix(vec3(0.14, 0.17, 0.21), vec3(0.32 + 0.25 * colRand, 0.23 + 0.12 * cellRand, 0.16), 0.6);
      col = mix(col, signCol, signBand * 0.9);
      glassCol = mix(vec3(0.13, 0.19, 0.24), vec3(0.30, 0.40, 0.47), 0.35 + 0.4 * cellRand);
      shopLit = 0.55 + 0.45 * facHash(vec2(colI, fseed * 13.0 + 7.0));
      // тёмная дверь внутри витринного проёма
      col = mix(col, vec3(0.06, 0.08, 0.10), door * 0.5);
      winMask *= (1.0 - 0.45 * door);
    } else {
      float left = (1.0 - winW) * 0.5;
      float right = left + winW;
      float bottom = sill;
      float top = sill + winH;
      bool hasBalcony = balconyCols > 0.0 && !ground && rowI >= balconyMinRow && colRand < balconyCols;
      if (hasBalcony) {
        bottom = 0.24;
        left = 0.10;
        right = 0.90;
        top = sill + winH + 0.02;
      }
      float outer = facRect(cell, vec2(left - frameW, bottom - frameW), vec2(right + frameW, top + frameW), aa);
      float inner = facRect(cell, vec2(left, bottom), vec2(right, top), aa);
      float localFrame = clamp(outer - inner, 0.0, 1.0);
      float localWin = inner;
      // оконные переплёты
      float mullion = facBand(cell.x, 0.5 - 0.016, 0.5 + 0.016, aa);
      float transom = facBand(cell.y, bottom + winH * 0.62 - 0.014, bottom + winH * 0.62 + 0.014, aa) * inner;
      float bars = 0.0;
      if (st == 1 || st == 2) bars = max(mullion * inner, transom);
      else if (st == 5 || st == 6) bars = mullion * inner;
      else if (st == 3 || st == 4) bars = max(mullion * inner * 0.8, transom * 0.5);
      else if (st == 7) bars = max(mullion * inner, facBand(cell.y, bottom + winH * 0.5, bottom + winH * 0.52, aa) * inner);
      else bars = mullion * inner * 0.6;
      localWin = clamp(localWin - bars * 0.82, 0.0, 1.0);
      localFrame = clamp(localFrame + bars * 0.45, 0.0, 1.0);
      winMask = localWin;
      frameMask = localFrame;
      if (st == 1) frameCol = vec3(0.80, 0.76, 0.67);
      else if (st == 2) frameCol = vec3(0.72, 0.67, 0.58);
      else if (st == 3) frameCol = vec3(0.80, 0.80, 0.78);
      else if (st == 5 || st == 6) frameCol = vec3(0.22, 0.26, 0.30);
      else if (st == 7) frameCol = vec3(0.30, 0.27, 0.24);
      else frameCol = vec3(0.76, 0.75, 0.71);
      vec3 dayGlass = mix(vec3(0.07, 0.11, 0.15), vec3(0.30, 0.44, 0.56), clamp(glassReflect * (0.55 + 0.45 * cellRand), 0.0, 1.0));
      glassCol = dayGlass;
      if (hasBalcony) {
        // балконная плита и ограждение (вертикальные стойки)
        float slab = facRect(cell, vec2(0.05, 0.13), vec2(0.95, 0.22), aa);
        float railArea = facRect(cell, vec2(0.05, 0.22), vec2(0.95, 0.50), aa);
        float picket = step(0.55, fract(cell.x * 14.0));
        float railMask = railArea * (0.55 + 0.45 * picket);
        col = mix(col, wall * 0.55, clamp(slab + railMask * 0.78, 0.0, 1.0));
        // стекло балкона слегка светлее дневного
        glassCol = mix(glassCol, vec3(0.16, 0.22, 0.27), 0.4);
      }
    }

    col = mix(col, frameCol, frameMask * 0.95);
    col = mix(col, glassCol, clamp(winMask, 0.0, 1.0));

    // Ночная подсветка окон (умеренная): доля светящихся окон по hash, тёплый оттенок
    float litRand = facHash(vec2(colI * 1.7 + fseed * 13.0, rowI * 2.3 + fseed * 7.0));
    float lit = isShop ? shopLit : step(1.0 - litProb, litRand);
    vec3 warm = mix(vec3(1.0, 0.70, 0.38), vec3(1.0, 0.86, 0.62), facHash(vec2(colI + 3.0, rowI + fseed * 19.0)));
    float glow = (0.45 + 0.55 * litRand) * lit;
    diffuseColor.rgb = col;
    totalEmissiveRadiance += warm * winMask * glow * uNight;
  }
`;

// ---------------------------------------------------------------------------
// Геометрия деревьев (простая процедурная: ствол + крона), общая для всех тайлов
// ---------------------------------------------------------------------------

interface TreePart {
  geometry: BufferGeometry;
  matrix: Matrix4;
  color: string;
}

function mergeColoredParts(parts: TreePart[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const color = new Color();
  for (const part of parts) {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
    g.applyMatrix4(part.matrix);
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    color.set(part.color);
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
      colors.push(color.r, color.g, color.b);
    }
    g.dispose();
    part.geometry.dispose();
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.computeBoundingSphere();
  return geometry;
}

function createConiferGeometry(): BufferGeometry {
  return mergeColoredParts([
    {
      geometry: new CylinderGeometry(0.22, 0.32, 2.0, 5, 1),
      matrix: new Matrix4().makeTranslation(0, 1.0, 0),
      color: TREE_TRUNK_COLOUR,
    },
    {
      geometry: new ConeGeometry(2.3, 6.0, 7, 1),
      matrix: new Matrix4().makeTranslation(0, 4.5, 0),
      color: '#356844',
    },
  ]);
}

function createDeciduousGeometry(): BufferGeometry {
  return mergeColoredParts([
    {
      geometry: new CylinderGeometry(0.26, 0.36, 2.4, 5, 1),
      matrix: new Matrix4().makeTranslation(0, 1.2, 0),
      color: TREE_TRUNK_COLOUR,
    },
    {
      geometry: new IcosahedronGeometry(2.5, 1),
      matrix: new Matrix4().makeScale(1, 1.12, 1).setPosition(0, 4.7, 0),
      color: '#5d8c4b',
    },
  ]);
}

// ---------------------------------------------------------------------------
// LOD2: геометрии балконов, входных групп и карнизов (общие для всех тайлов).
// Локальные координаты: X — вдоль стены (масштаб length), Y — вверх (height),
// Z — наружу от стены (depth); для балкона/входа Z начинается от 0 у стены.
// ---------------------------------------------------------------------------

function createBalconyGeometry(): BufferGeometry {
  const rail = '#45525c';
  return mergeColoredParts([
    { geometry: new BoxGeometry(1, 0.14, 1), matrix: new Matrix4().makeTranslation(0, 0.07, 0.5), color: '#b5b0a6' },
    { geometry: new BoxGeometry(1, 0.9, 0.05), matrix: new Matrix4().makeTranslation(0, 0.59, 0.975), color: rail },
    { geometry: new BoxGeometry(0.05, 0.9, 1), matrix: new Matrix4().makeTranslation(-0.475, 0.59, 0.5), color: rail },
    { geometry: new BoxGeometry(0.05, 0.9, 1), matrix: new Matrix4().makeTranslation(0.475, 0.59, 0.5), color: rail },
  ]);
}

function createEntranceGeometry(): BufferGeometry {
  return mergeColoredParts([
    { geometry: new BoxGeometry(0.42, 2.05, 0.08), matrix: new Matrix4().makeTranslation(0, 1.025, 0.05), color: '#2e3439' },
    { geometry: new BoxGeometry(1, 0.16, 1), matrix: new Matrix4().makeTranslation(0, 2.55, 0.5), color: '#8f8e88' },
    { geometry: new BoxGeometry(0.06, 2.45, 0.06), matrix: new Matrix4().makeTranslation(-0.44, 1.225, 0.9), color: '#3d444a' },
    { geometry: new BoxGeometry(0.06, 2.45, 0.06), matrix: new Matrix4().makeTranslation(0.44, 1.225, 0.9), color: '#3d444a' },
    { geometry: new BoxGeometry(1, 0.12, 1.15), matrix: new Matrix4().makeTranslation(0, 0.06, 0.575), color: '#a39f96' },
  ]);
}

function createTrimGeometry(): BufferGeometry {
  return mergeColoredParts([{ geometry: new BoxGeometry(1, 1, 1), matrix: new Matrix4(), color: '#c8c2b5' }]);
}

// ---------------------------------------------------------------------------
// Инфраструктура остановок (инстансы на тайл): павильон автобуса/трамвая и
// вход в метро. Локальные координаты: X — вдоль улицы, +Z — входом к дороге.
// ---------------------------------------------------------------------------

function createStopShelterGeometry(roofColour: string, signColour: string): BufferGeometry {
  const frame = '#3d444a';
  return mergeColoredParts([
    { geometry: new BoxGeometry(4.4, 0.12, 1.6), matrix: new Matrix4().makeTranslation(0, 2.58, 0.35), color: roofColour },
    { geometry: new BoxGeometry(4.0, 1.9, 0.07), matrix: new Matrix4().makeTranslation(0, 1.35, -0.3), color: '#7e97a8' },
    { geometry: new BoxGeometry(0.08, 2.52, 0.08), matrix: new Matrix4().makeTranslation(-2.05, 1.26, -0.3), color: frame },
    { geometry: new BoxGeometry(0.08, 2.52, 0.08), matrix: new Matrix4().makeTranslation(2.05, 1.26, -0.3), color: frame },
    { geometry: new BoxGeometry(0.08, 2.52, 0.08), matrix: new Matrix4().makeTranslation(-2.05, 1.26, 1.0), color: frame },
    { geometry: new BoxGeometry(0.08, 2.52, 0.08), matrix: new Matrix4().makeTranslation(2.05, 1.26, 1.0), color: frame },
    { geometry: new BoxGeometry(2.7, 0.08, 0.44), matrix: new Matrix4().makeTranslation(0, 0.56, -0.05), color: '#8a6f52' },
    { geometry: new BoxGeometry(0.07, 0.54, 0.38), matrix: new Matrix4().makeTranslation(-1.05, 0.27, -0.05), color: frame },
    { geometry: new BoxGeometry(0.07, 0.54, 0.38), matrix: new Matrix4().makeTranslation(1.05, 0.27, -0.05), color: frame },
    { geometry: new BoxGeometry(0.07, 1.92, 1.12), matrix: new Matrix4().makeTranslation(-2.0, 1.36, 0.35), color: '#d9d6cc' },
    { geometry: new CylinderGeometry(0.05, 0.05, 3.1, 6), matrix: new Matrix4().makeTranslation(2.75, 1.55, 0.7), color: '#6b7075' },
    { geometry: new BoxGeometry(0.62, 0.44, 0.07), matrix: new Matrix4().makeTranslation(2.75, 3.0, 0.7), color: signColour },
  ]);
}

function createMetroEntranceGeometry(): BufferGeometry {
  return mergeColoredParts([
    { geometry: new BoxGeometry(3.8, 2.9, 0.2), matrix: new Matrix4().makeTranslation(0, 1.45, -1.25), color: '#b9b1a3' },
    { geometry: new BoxGeometry(0.2, 2.9, 2.6), matrix: new Matrix4().makeTranslation(-1.8, 1.45, 0), color: '#b0a89b' },
    { geometry: new BoxGeometry(0.2, 2.9, 2.6), matrix: new Matrix4().makeTranslation(1.8, 1.45, 0), color: '#b0a89b' },
    { geometry: new BoxGeometry(4.3, 0.26, 3.1), matrix: new Matrix4().makeTranslation(0, 3.03, 0), color: '#53585e' },
    { geometry: new BoxGeometry(3.2, 2.5, 1.2), matrix: new Matrix4().makeTranslation(0, 1.25, -0.55), color: '#262b30' },
    { geometry: new BoxGeometry(0.62, 1.5, 0.14), matrix: new Matrix4().makeTranslation(0, 3.95, 1.3), color: '#b3261e' },
    { geometry: new BoxGeometry(3.9, 0.16, 0.5), matrix: new Matrix4().makeTranslation(0, 0.08, 1.35), color: '#9c968c' },
  ]);
}

// ---------------------------------------------------------------------------
// Уличные фонари (инстансы): столб с кронштейном (локальный +Z — к дороге)
// и отдельный «плафон» на Basic-материале, который светится в вечер/ночь.
// ---------------------------------------------------------------------------

function createLampPoleGeometry(): BufferGeometry {
  const metal = '#565c63';
  return mergeColoredParts([
    { geometry: new CylinderGeometry(0.075, 0.115, 8.4, 6), matrix: new Matrix4().makeTranslation(0, 4.2, 0), color: metal },
    { geometry: new BoxGeometry(0.09, 0.09, 2.0), matrix: new Matrix4().makeTranslation(0, 8.3, 1.0), color: metal },
    { geometry: new BoxGeometry(0.075, 0.5, 0.075), matrix: new Matrix4().makeTranslation(0, 8.12, 0.32), color: metal },
  ]);
}

function createLampHeadGeometry(): BufferGeometry {
  return mergeColoredParts([
    { geometry: new BoxGeometry(0.52, 0.16, 0.78), matrix: new Matrix4().makeTranslation(0, 8.2, 1.78), color: '#ffffff' },
  ]);
}

/** D6: опора контактной сети трамвая (столб с кронштейном в сторону пути, локальный +Z). */
function createTramPoleGeometry(): BufferGeometry {
  const metal = '#545a60';
  return mergeColoredParts([
    { geometry: new CylinderGeometry(0.06, 0.1, 4.0, 6), matrix: new Matrix4().makeTranslation(0, 2.0, 0), color: metal },
    { geometry: new BoxGeometry(0.07, 0.07, 2.9), matrix: new Matrix4().makeTranslation(0, 3.86, 1.45), color: metal },
    { geometry: new BoxGeometry(0.05, 0.05, 1.4), matrix: new Matrix4().makeRotationX(-0.75).setPosition(0, 3.4, 0.55), color: metal },
    { geometry: new BoxGeometry(0.05, 0.32, 0.05), matrix: new Matrix4().makeTranslation(0, 3.72, 2.7), color: metal },
  ]);
}

export class CityLayer implements OverlayLayer {
  readonly root = new Group();
  private readonly layerGroups = new Map<CityLayerKey, Group>();
  private readonly layerVisible: Record<CityLayerKey, boolean> = {
    buildings: true,
    roads: true,
    water: true,
    parks: true,
    rail: true,
    landuse: true,
    trees: true,
  };
  private readonly tiles = new Map<string, TileView>();
  private quality: QualityKey = 'medium';

  // Материалы и общие геометрии (создаются один раз, освобождаются в dispose)
  private readonly buildingFarMat: MeshLambertMaterial;
  private readonly buildingNearMat: MeshLambertMaterial;
  private readonly nightUniform = { value: 0 };
  private readonly treeMat: MeshLambertMaterial;
  private readonly roadMat: MeshBasicMaterial;
  private readonly railMat: MeshBasicMaterial;
  private readonly waterMat: MeshBasicMaterial;
  private readonly greenMat: MeshBasicMaterial;
  private readonly landuseMat: MeshBasicMaterial;
  private readonly markingsMat: MeshBasicMaterial;
  private readonly detailMat: MeshLambertMaterial;
  private readonly coniferGeo: BufferGeometry;
  private readonly deciduousGeo: BufferGeometry;
  private readonly balconyGeo: BufferGeometry;
  private readonly entranceGeo: BufferGeometry;
  private readonly trimGeo: BufferGeometry;
  private readonly busStopGeo: BufferGeometry;
  private readonly tramStopGeo: BufferGeometry;
  private readonly metroStopGeo: BufferGeometry;
  private readonly lampPoleGeo: BufferGeometry;
  private readonly lampHeadGeo: BufferGeometry;
  private readonly tramPoleGeo: BufferGeometry;
  private readonly lampHeadMat: MeshBasicMaterial;
  // D6: отдельные переключатели трамвайных путей и трамвайных остановок (внутри слоя rail/roads)
  private tramTracksVisible = true;
  private tramStopsVisible = true;
  private readonly lampNightColor = new Color(ATMOSPHERE.night.lampColor);
  private readonly lampDayColor = new Color(ATMOSPHERE.day.lampColor);
  private readonly detailQueue: string[] = [];
  // D4: эпохи, погода/сезоны, версия данных для динамического поиска
  private readonly epochUniform = { value: 9999 };
private epochYear: number | null = null;
  private readonly epochTint = new Color(1, 1, 1);
  private season: Season = 'summer';
  private weather: WeatherKind = 'clear';
  private dataVersion = 0;
  private baseConiferColors: Float32Array = new Float32Array(0);
  private baseDeciduousColors: Float32Array = new Float32Array(0);
  // D8: подсветка контура выбранного здания (видна поверх геометрии)
  private readonly highlightGroup = new Group();
  private highlightMesh: Line | null = null;
  private readonly highlightMat = new LineBasicMaterial({
    color: 0x49e0ff,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
  });

  constructor() {
    this.root.name = 'city-layer';
    for (const key of CITY_LAYER_KEYS) {
      const group = new Group();
      group.name = `city-${key}`;
this.layerGroups.set(key, group);
      this.root.add(group);
    }
    this.highlightGroup.name = 'city-highlight';
    this.root.add(this.highlightGroup);

    // Здания: LOD0 — простая призма; LOD1 — шейдерные фасады (окна/рамы/балконы/витрины/ночной свет).
    // flatShading считает нормали граней из позиций, атрибут normal не требуется.
    this.buildingFarMat = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.buildingFarMat.onBeforeCompile = (shader) => {
      shader.uniforms.uEpochYear = this.epochUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aBuildYear;\nvarying float vBuildYear;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBuildYear = aBuildYear;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uEpochYear;\nvarying float vBuildYear;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  if (vBuildYear > uEpochYear) discard;');
    };
    this.buildingFarMat.customProgramCacheKey = () => 'moscow3d-epoch-far-v1';
    this.buildingNearMat = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.buildingNearMat.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = this.nightUniform;
      shader.uniforms.uEpochYear = this.epochUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          'varying vec3 vViewPosition;',
          'varying vec3 vViewPosition;\nattribute vec2 aFacadeUV;\nattribute vec2 aFacadeInfo;\nattribute float aBuildYear;\nvarying vec2 vFacadeUV;\nvarying vec2 vFacadeInfo;\nvarying float vBuildYear;',
        )
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vFacadeUV = aFacadeUV; vFacadeInfo = aFacadeInfo; vBuildYear = aBuildYear;');
      shader.fragmentShader = shader.fragmentShader
        .replace('uniform float opacity;', `uniform float opacity;\nuniform float uEpochYear;\nvarying float vBuildYear;\n${FACADE_FRAGMENT_PARS}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n  if (vBuildYear > uEpochYear) discard;\n${FACADE_FRAGMENT_MAIN}`);
    };
    this.buildingNearMat.customProgramCacheKey = () => 'moscow3d-facade-epoch-v1';
    this.treeMat = new MeshLambertMaterial({ vertexColors: true });

    // Плоские слои: готовые цвета, без освещения. Отрицательный polygonOffset поднимает
    // слой над нижележащими (в дополнение к разным высотам GROUND_Y в декодере).
    const flat = (factor: number, offset: boolean): MeshBasicMaterial =>
      offset
        ? new MeshBasicMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: factor, polygonOffsetUnits: factor })
        : new MeshBasicMaterial({ vertexColors: true });
    this.landuseMat = flat(0, false);
    this.greenMat = flat(-1, true);
    this.waterMat = flat(-1, true);
    this.railMat = flat(-2, true);
    this.roadMat = flat(-2, true);
    this.markingsMat = flat(-4, true);

    this.coniferGeo = createConiferGeometry();
    this.deciduousGeo = createDeciduousGeometry();
    this.detailMat = new MeshLambertMaterial({ vertexColors: true });
    this.balconyGeo = createBalconyGeometry();
    this.entranceGeo = createEntranceGeometry();
    this.trimGeo = createTrimGeometry();
    this.busStopGeo = createStopShelterGeometry('#4a5158', '#2e6cb5');
    this.tramStopGeo = createStopShelterGeometry('#5b6067', '#c0392b');
    this.metroStopGeo = createMetroEntranceGeometry();
    this.lampPoleGeo = createLampPoleGeometry();
    this.lampHeadGeo = createLampHeadGeometry();
    this.tramPoleGeo = createTramPoleGeometry();
    this.lampHeadMat = new MeshBasicMaterial({ color: ATMOSPHERE.day.lampColor });
    this.baseConiferColors = this.captureColors(this.coniferGeo);
    this.baseDeciduousColors = this.captureColors(this.deciduousGeo);
    this.applyMaterialTints();
  }

  private captureColors(geo: BufferGeometry): Float32Array {
    const attr = geo.getAttribute('color') as BufferAttribute | undefined;
    if (!attr) return new Float32Array(0);
    return new Float32Array(attr.array as ArrayLike<number>);
  }

  /** D4: погода и сезон — тонирование материалов и сезонная листва (без частиц/тумана — они в ThreeOverlay). */
  setEnvironment(season: Season, weather: WeatherKind): void {
    if (this.season === season && this.weather === weather) return;
    this.season = season;
    this.weather = weather;
    const fx = computeEnvironmentEffects(weather, season);
    this.paintTreeColors(this.coniferGeo, this.baseConiferColors, fx.coniferCrown, fx.snowCover, fx, true);
    this.paintTreeColors(this.deciduousGeo, this.baseDeciduousColors, fx.deciduousCrown, fx.snowCover, fx, false);
    this.applyMaterialTints(fx);
  }

  private paintTreeColors(
    geo: BufferGeometry,
    base: Float32Array,
    crownHex: string,
    snowCover: number,
    fx: EnvironmentEffects,
    conifer: boolean,
  ): void {
    const attr = geo.getAttribute('color') as BufferAttribute | undefined;
    if (!attr || !base.length) return;
    const arr = attr.array as Float32Array;
    const crown = new Color(crownHex);
    const snow = new Color('#eef3f7');
    const target = crown.clone().lerp(snow, Math.min(1, snowCover * (conifer ? 0.5 : 0.72)));
    const amb = fx.ambientTint;
    target.multiply(new Color(amb[0], amb[1], amb[2]));
    for (let i = 0; i + 2 < arr.length && i + 2 < base.length; i += 3) {
      const br = base[i];
      const bg = base[i + 1];
      const bb = base[i + 2];
      const isCrown = bg > br * 1.04 && bg > bb * 1.04;
      if (isCrown) {
        arr[i] = Math.min(1, Math.max(0, target.r));
        arr[i + 1] = Math.min(1, Math.max(0, target.g));
        arr[i + 2] = Math.min(1, Math.max(0, target.b));
      } else {
        arr[i] = br;
        arr[i + 1] = bg;
        arr[i + 2] = bb;
      }
    }
    attr.needsUpdate = true;
  }

  /** D4: историческая эпоха — шейдерный фильтр зданий (условный год) и скрытие LOD2 в исторических эпохах. */
  setEpochYear(year: number | null): void {
    this.epochYear = year;
    this.epochUniform.value = year == null ? 9999 : year;
    if (year == null) this.epochTint.setRGB(1, 1, 1);
    else if (year <= 1913) this.epochTint.setRGB(1.06, 0.94, 0.83);
    else if (year <= 1935) this.epochTint.setRGB(1.02, 0.96, 0.9);
    else if (year <= 1970) this.epochTint.setRGB(1.01, 0.98, 0.95);
    else if (year <= 1995) this.epochTint.setRGB(0.98, 0.99, 1.02);
    else this.epochTint.setRGB(1, 1, 1);
    this.applyMaterialTints();
    for (const tile of this.tiles.values()) if (tile.displayed) this.applyVisibility(tile);
  }

  private applyMaterialTints(fxIn?: EnvironmentEffects): void {
    const fx = fxIn ?? computeEnvironmentEffects(this.weather, this.season);
    const snow = fx.snowCover;
    const wet = fx.wetness;
    const amb = fx.ambientTint;
    const et = this.epochTint;
    const clamp01 = (v: number): number => Math.max(0.05, Math.min(1.9, v));
    const set = (mat: { color: Color }, r: number, g: number, b: number): void => {
      mat.color.setRGB(clamp01(r), clamp01(g), clamp01(b));
    };
    // Здания: лёгкое затемнение/похолодание в дождь, тёплый/холодный оттенок эпохи
    const bR = (1 - 0.16 * wet - 0.03 * snow) * amb[0] * et.r * (1 - 0.03 * fx.cloud);
    const bG = (1 - 0.15 * wet - 0.02 * snow) * amb[1] * et.g * (1 - 0.02 * fx.cloud);
    const bB = (1 - 0.1 * wet + 0.05 * snow) * amb[2] * et.b * (1 + 0.01 * fx.cloud);
    set(this.buildingFarMat, bR, bG, bB);
    set(this.buildingNearMat, bR, bG, bB);
    set(this.detailMat, bR, bG, bB);
    // Дороги: мокрые темнее и холоднее; снег — светлее
    const wetMul = 1 - 0.36 * wet;
    const snowLight = 1 + 0.55 * snow;
    set(this.roadMat, wetMul * snowLight * amb[0], wetMul * snowLight * 1.01 * amb[1], wetMul * snowLight * 1.04 * amb[2]);
    set(this.railMat, (1 - 0.28 * wet) * (1 + 0.35 * snow) * amb[0], (1 - 0.28 * wet) * (1 + 0.35 * snow) * amb[1], (1 - 0.25 * wet) * (1 + 0.38 * snow) * amb[2]);
    set(this.markingsMat, 1 - 0.3 * wet, 1 - 0.3 * wet, 1 - 0.25 * wet);
    set(this.waterMat, 1 - 0.2 * wet, 1 - 0.16 * wet, 1 - 0.08 * wet + 0.08 * snow);
    // Парки и землепользование: сезонные оттенки + снежное осветление
    const pt = fx.parkTint;
    set(this.greenMat, pt[0] * (1 + 0.45 * snow) * amb[0], pt[1] * (1 + 0.5 * snow) * amb[1], pt[2] * (1 + 0.55 * snow) * amb[2]);
    const lt = fx.landuseTint;
    set(this.landuseMat, lt[0] * (1 - 0.1 * wet + 0.35 * snow) * amb[0], lt[1] * (1 - 0.1 * wet + 0.38 * snow) * amb[1], lt[2] * (1 - 0.08 * wet + 0.42 * snow) * amb[2]);
    set(this.treeMat, (1 - 0.12 * wet) * amb[0] * et.r, (1 - 0.12 * wet) * amb[1] * et.g, (1 - 0.1 * wet) * amb[2] * et.b);
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  /** 0 — день, 1 — ночь: свечение окон зданий LOD1 и плафонов уличных фонарей. */
  setNightFactor(value: number): void {
    const t = Math.max(0, Math.min(1, value));
    this.nightUniform.value = t;
    this.lampHeadMat.color.copy(this.lampDayColor).lerp(this.lampNightColor, t);
  }

  setQuality(quality: QualityKey): void {
    if (this.quality === quality) return;
    this.quality = quality;
    for (const tile of this.tiles.values()) if (tile.displayed) this.applyVisibility(tile);
  }

  setLayerVisible(layer: CityLayerKey, visible: boolean): void {
    if (this.layerVisible[layer] === visible) return;
    this.layerVisible[layer] = visible;
    const group = this.layerGroups.get(layer);
    if (group) group.visible = visible;
    for (const tile of this.tiles.values()) {
      if (tile.displayed) this.applyVisibility(tile);
    }
  }

  getLayerVisible(layer: CityLayerKey): boolean {
    return this.layerVisible[layer];
  }

  /** D6: отдельная видимость трамвайных путей/контактной сети внутри слоя rail. */
  setTramTracksVisible(visible: boolean): void {
    if (this.tramTracksVisible === visible) return;
    this.tramTracksVisible = visible;
    for (const tile of this.tiles.values()) if (tile.displayed) this.applyVisibility(tile);
  }

  /** D6: отдельная видимость трамвайных остановок внутри слоя roads. */
  setTramStopsVisible(visible: boolean): void {
    if (this.tramStopsVisible === visible) return;
    this.tramStopsVisible = visible;
    for (const tile of this.tiles.values()) if (tile.displayed) this.applyVisibility(tile);
  }

  /** Добавляет (или заменяет при обновлении LOD) тайл. */
  addTile(payload: TilePayload): void {
    // При перекодировании (LOD1) тайл заменяется: сохраняем его отображаемость,
    // иначе новый TileView остался бы скрытым до следующей смены набора тайлов.
    const wasDisplayed = this.tiles.get(payload.key)?.displayed ?? false;
    if (this.tiles.has(payload.key)) this.removeTile(payload.key);

    const bounds = tileGeoBounds(payload.z, payload.x, payload.y);
    const widthM = (EARTH_CIRCUMFERENCE_M * Math.cos((bounds.centerLat * Math.PI) / 180)) / 2 ** payload.z;
    const tile: TileView = {
      key: payload.key,
      z: payload.z,
      x: payload.x,
      y: payload.y,
      centerLat: bounds.centerLat,
      centerLon: bounds.centerLon,
      halfDiagM: widthM * Math.SQRT1_2,
      slantM: Infinity,
      displayed: false,
      lod0: null,
      lod1: null,
      items: [],
      geometries: [],
      treeMeshes: [],
      stopMeshes: [],
      lampMeshes: [],
      buildingsCount: payload.buildings.length,
      treesCount: 0,
      geometryBytes: 0,
      buildingsMeta: payload.buildings,
      ringPool: payload.ringPool,
      objects: payload.objects,
      pois: payload.pois ?? [],
      streetLabels: payload.streetLabels ?? [],
      addressPoints: payload.addressPoints ?? [],
      stops: payload.stops ?? [],
      triRefLod0: payload.lod0?.triRef ?? null,
      triRefLod1: payload.lod1?.triRef ?? null,
      detailState: 'none',
      detailOrder: null,
      detailCursor: 0,
      detailAcc: { balconies: [], entrances: [], trims: [] },
      detailMeshes: [],
      detailsCount: { balconies: 0, entrances: 0, trims: 0 },
    };

    const addMesh = (
      buffers: MeshBuffers | null,
      material: Material,
      layer: CityLayerKey,
      kind: TileItemKind,
      name: string,
      buildingsMeta?: BuildingInfo[],
    ): Mesh | null => {
      if (!buffers || buffers.positions.length === 0) return null;
      const group = this.layerGroups.get(layer);
      if (!group) return null;
      const { geometry, bytes } = geometryFromBuffers(buffers, buildingsMeta);
      const mesh = new Mesh(geometry, material);
      mesh.name = `${name}-${payload.key}`;
      mesh.visible = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      tile.geometries.push(geometry);
      tile.items.push({ mesh, layer, kind });
      tile.geometryBytes += bytes;
      return mesh;
    };

    // --- Здания: LOD0 (простая призма) и LOD1 (полная геометрия + шейдерные фасады) ---
    tile.lod0 = addMesh(payload.lod0, this.buildingFarMat, 'buildings', 'lod0', 'buildings-lod0', payload.buildings);
    tile.lod1 = addMesh(payload.lod1, this.buildingNearMat, 'buildings', 'lod1', 'buildings-lod1', payload.buildings);
    for (const m of [tile.lod0, tile.lod1]) {
      if (!m) continue;
      m.castShadow = true;
      m.receiveShadow = true;
    }

    // --- Дороги, разметка, ж/д, вода, зелень, землепользование ---
    addMesh(payload.roads, this.roadMat, 'roads', 'roads', 'roads');
    addMesh(payload.markings, this.markingsMat, 'roads', 'markings', 'markings');
    addMesh(payload.rail, this.railMat, 'rail', 'rail', 'rail');
    addMesh(payload.tramRail, this.railMat, 'rail', 'tramRail', 'tram-rail');
    addMesh(payload.tramCatenary, this.railMat, 'rail', 'tramCatenary', 'tram-catenary');
    addMesh(payload.water, this.waterMat, 'water', 'water', 'water');
    addMesh(payload.green, this.greenMat, 'parks', 'green', 'green');
    addMesh(payload.landuse, this.landuseMat, 'landuse', 'landuse', 'landuse');

    // --- Деревья (инстансы, общая геометрия на вид) ---
    const treesGroup = this.layerGroups.get('trees');
    if (treesGroup) {
      this.addTreeInstances(tile, payload.trees.conifer, this.coniferGeo, treesGroup, 'conifer');
      this.addTreeInstances(tile, payload.trees.deciduous, this.deciduousGeo, treesGroup, 'deciduous');
    }

    // --- Остановки общественного транспорта и уличные фонари (инстансы в слое дорог) ---
    const roadsGroup = this.layerGroups.get('roads');
    if (roadsGroup) {
      if (payload.stops.length) this.addStopInstances(tile, payload.stops, roadsGroup);
      if (payload.lamps.count > 0) this.addLampInstances(tile, payload.lamps, roadsGroup);
    }
    // --- D6: опоры контактной сети трамвая (инстансы в слое rail) ---
    const railGroup = this.layerGroups.get('rail');
    if (railGroup && payload.tramPoles?.count > 0) {
      this.addTramPoleInstances(tile, payload.tramPoles, railGroup);
    }

    if (wasDisplayed) tile.displayed = true;
    this.tiles.set(tile.key, tile);
    this.dataVersion++;
    this.applyVisibility(tile);
  }

  private addLampInstances(tile: TileView, lamps: TilePayload['lamps'], group: Group): void {
    if (lamps.count <= 0) return;
    const poleMesh = new InstancedMesh(this.lampPoleGeo, this.detailMat, lamps.count);
    const headMesh = new InstancedMesh(this.lampHeadGeo, this.lampHeadMat, lamps.count);
    const m = new Matrix4();
    const rot = new Matrix4();
    const pos = new Vector3();
    for (let i = 0; i < lamps.count; i++) {
      rot.makeRotationY(lamps.yaw[i]);
      pos.set(lamps.xyz[i * 3], lamps.xyz[i * 3 + 1], lamps.xyz[i * 3 + 2]);
      m.copy(rot).setPosition(pos);
      poleMesh.setMatrixAt(i, m);
      headMesh.setMatrixAt(i, m);
    }
    const entries: { mesh: InstancedMesh; kind: TileItemKind; name: string }[] = [
      { mesh: poleMesh, kind: 'lamps', name: 'lamps' },
      { mesh: headMesh, kind: 'lampHeads', name: 'lamp-heads' },
    ];
    for (const e of entries) {
      e.mesh.instanceMatrix.needsUpdate = true;
      e.mesh.computeBoundingSphere();
      e.mesh.name = `${e.name}-${tile.key}`;
      e.mesh.visible = false;
      e.mesh.matrixAutoUpdate = false;
      e.mesh.updateMatrix();
      group.add(e.mesh);
      tile.lampMeshes.push(e.mesh);
      tile.items.push({ mesh: e.mesh, layer: 'roads', kind: e.kind });
    }
  }

  /** D6: опоры контактной сети трамвая (инстансы, тот же формат, что у фонарей). */
  private addTramPoleInstances(tile: TileView, poles: CityLampInstances, group: Group): void {
    if (poles.count <= 0) return;
    const mesh = new InstancedMesh(this.tramPoleGeo, this.detailMat, poles.count);
    const m = new Matrix4();
    const rot = new Matrix4();
    const pos = new Vector3();
    for (let i = 0; i < poles.count; i++) {
      rot.makeRotationY(poles.yaw[i]);
      pos.set(poles.xyz[i * 3], poles.xyz[i * 3 + 1], poles.xyz[i * 3 + 2]);
      m.copy(rot).setPosition(pos);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.name = `tram-poles-${tile.key}`;
    mesh.visible = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    tile.lampMeshes.push(mesh);
    tile.items.push({ mesh, layer: 'rail', kind: 'tramPoles' });
  }

  private addStopInstances(tile: TileView, stops: CityStopInfo[], group: Group): void {
    const kinds: { kind: CityStopInfo['kind']; geo: BufferGeometry; name: string }[] = [
      { kind: 'bus', geo: this.busStopGeo, name: 'bus-stops' },
      { kind: 'tram', geo: this.tramStopGeo, name: 'tram-stops' },
      { kind: 'metro', geo: this.metroStopGeo, name: 'metro-stops' },
    ];
    const m = new Matrix4();
    const rot = new Matrix4();
    const pos = new Vector3();
    for (const k of kinds) {
      const list = stops.filter((s) => s.kind === k.kind);
      if (!list.length) continue;
      const mesh = new InstancedMesh(k.geo, this.detailMat, list.length);
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        rot.makeRotationY(s.yaw);
        pos.set(s.x, s.y + STOP_GROUND_OFFSET_M, s.z);
        m.copy(rot).setPosition(pos);
        mesh.setMatrixAt(i, m);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = `${k.name}-${tile.key}`;
      mesh.visible = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      tile.stopMeshes.push(mesh);
      tile.items.push({ mesh, layer: 'roads', kind: k.kind === 'tram' ? 'tramStops' : 'stops' });
    }
  }

  private addTreeInstances(
    tile: TileView,
    inst: TreeInstances,
    geometry: BufferGeometry,
    group: Group,
    species: string,
  ): void {
    if (inst.count === 0) return;
    const mesh = new InstancedMesh(geometry, this.treeMat, inst.count);
    mesh.name = `trees-${species}-${tile.key}`;
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3();
    const up = new Vector3(0, 1, 0);
    const mat = new Matrix4();
    for (let i = 0; i < inst.count; i++) {
      pos.set(inst.xyz[i * 3], inst.xyz[i * 3 + 1], inst.xyz[i * 3 + 2]);
      quat.setFromAxisAngle(up, inst.yaw[i]);
      const s = inst.scale[i];
      scl.set(s, s, s);
      mat.compose(pos, quat, scl);
      mesh.setMatrixAt(i, mat);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.visible = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    tile.treeMeshes.push(mesh);
    tile.items.push({ mesh, layer: 'trees', kind: 'trees' });
    tile.treesCount += inst.count;
  }

  removeTile(key: string): void {
    const tile = this.tiles.get(key);
    if (!tile) return;
    for (const item of tile.items) {
      item.mesh.removeFromParent();
    }
    for (const inst of tile.treeMeshes) inst.dispose();
    for (const inst of tile.detailMeshes) inst.dispose();
    for (const inst of tile.stopMeshes) inst.dispose();
    for (const inst of tile.lampMeshes) inst.dispose();
    for (const geometry of tile.geometries) geometry.dispose();
    this.tiles.delete(key);
    this.dataVersion++;
  }

  setDisplayedTiles(keys: Set<string>): void {
    for (const tile of this.tiles.values()) {
      const displayed = keys.has(tile.key);
      if (displayed === tile.displayed) continue;
      tile.displayed = displayed;
      if (displayed) tile.slantM = Infinity; // пересчитать дистанцию при следующем кадре
      this.applyVisibility(tile);
      this.dataVersion++;
    }
  }

  /** Версия данных для кэша динамического поиска D4. */
  getDataVersion(): number {
    return this.dataVersion;
  }

  /**
   * D6: источники для DOM-слоя подписей по отображаемым тайлам.
   * Возвращает только реальные данные OpenMapTiles (подписи улиц, адресные точки,
   * именованные парки, именованные POI, трамвайные остановки).
   */
  getLabelSources(): {
    streets: (StreetLabelInfo & { tileKey: string })[];
    houses: (CityAddressPointInfo & { tileKey: string })[];
    parks: { name: string; x: number; y: number; z: number; lat: number; lon: number; areaM2: number }[];
    pois: (CityPoiInfo & { tileKey: string })[];
    tramStops: (CityStopInfo & { tileKey: string })[];
  } {
    const streets: (StreetLabelInfo & { tileKey: string })[] = [];
    const houses: (CityAddressPointInfo & { tileKey: string })[] = [];
    const parks: { name: string; x: number; y: number; z: number; lat: number; lon: number; areaM2: number }[] = [];
    const pois: (CityPoiInfo & { tileKey: string })[] = [];
    const tramStops: (CityStopInfo & { tileKey: string })[] = [];
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      for (const s of tile.streetLabels) streets.push({ ...s, tileKey: tile.key });
      for (const h of tile.addressPoints) houses.push({ ...h, tileKey: tile.key });
      for (const o of tile.objects) {
        if (o.kind !== 'park' || !o.name || o.areaM2 < 1200) continue;
        const loc = geodeticToThreeLocal(o.lat, o.lon, 0, GEO_ANCHOR);
        parks.push({ name: o.name, x: loc.x, y: loc.y, z: loc.z, lat: o.lat, lon: o.lon, areaM2: o.areaM2 });
      }
      for (const p of tile.pois) pois.push({ ...p, tileKey: tile.key });
      for (const st of tile.stops) if (st.kind === 'tram') tramStops.push({ ...st, tileKey: tile.key });
    }
    return { streets, houses, parks, pois, tramStops };
  }

  /** D6 (отладка): ключи загруженных и отображаемых тайлов CityLayer. */
  getTileKeysDebug(): { all: string[]; displayed: string[] } {
    const all: string[] = [];
    const displayed: string[] = [];
    for (const t of this.tiles.values()) {
      all.push(t.key);
      if (t.displayed) displayed.push(t.key);
    }
    return { all, displayed };
  }

  /** D6: статистика покрытия по отображаемым тайлам (для панели диагностики). */
  getCoverageStats(): {
    tiles: number;
    displayedTiles: number;
    roadObjects: number;
    namedStreets: string[];
    streetLabels: number;
    addressPoints: number;
    buildingsWithAddress: number;
    parksTotal: number;
    namedParks: number;
    parkPois: number;
    poisNamed: number;
    poisByLayer: Record<PoiLayerKey, number>;
    tramStops: number;
  } {
    let displayedTiles = 0;
    let roadObjects = 0;
    const streetNameSet = new Set<string>();
    let streetLabels = 0;
    let addressPoints = 0;
    let buildingsWithAddress = 0;
    let parksTotal = 0;
    let parkPois = 0;
    const parkNames = new Set<string>();
    let poisNamed = 0;
    const poisByLayer: Record<PoiLayerKey, number> = {
      poiHospitals: 0,
      poiClinics: 0,
      poiPharmacies: 0,
      poiPolice: 0,
      poiShops: 0,
      poiMarkets: 0,
      poiSchools: 0,
      poiOther: 0,
    };
    let tramStops = 0;
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      displayedTiles++;
      streetLabels += tile.streetLabels.length;
      addressPoints += tile.addressPoints.length;
      for (const b of tile.buildingsMeta) if (b.houseNumber) buildingsWithAddress++;
      for (const o of tile.objects) {
        if (o.kind === 'road') {
          roadObjects++;
          if (o.name) streetNameSet.add(o.name.trim().toLowerCase());
        } else if (o.kind === 'park') {
          parksTotal++;
          if (o.name && o.areaM2 >= 1200) parkNames.add(o.name.trim().toLowerCase());
        }
      }
      for (const st of tile.stops) if (st.kind === 'tram') tramStops++;
      for (const p of tile.pois) {
        if (!p.name) continue;
        if (p.cls === 'park' || p.cls === 'garden' || p.subclass === 'park' || p.cls === 'cemetery') {
          parkPois++;
          parkNames.add(p.name.trim().toLowerCase());
        }
        const cat = categorizePoi(p.cls, p.subclass, p.name);
        if (!cat) continue;
        poisNamed++;
        const lk = POI_CATEGORIES[cat].layerKey;
        poisByLayer[lk]++;
      }
    }
    return {
      tiles: this.tiles.size,
      displayedTiles,
      roadObjects,
      namedStreets: [...streetNameSet],
      streetLabels,
      addressPoints,
      buildingsWithAddress,
      parksTotal,
      namedParks: parkNames.size,
      parkPois,
      poisNamed,
      poisByLayer,
      tramStops,
    };
  }

  /**
   * D5: есть ли в отображаемых тайлах реальные OSM-здания рядом с точкой.
   * Используется, чтобы не рисовать процедурные заглушки ориентиров поверх
   * настоящей геометрии OSM (см. LandmarksLayer.setOsmBuildingCoverage).
   */
  hasDisplayedBuildingsNear(lat: number, lon: number, radiusM = 100): boolean {
    for (const tile of this.tiles.values()) {
      if (!tile.displayed || tile.buildingsMeta.length === 0) continue;
      if (groundDistanceM(lat, lon, tile.centerLat, tile.centerLon) <= tile.halfDiagM + radiusM) return true;
    }
    return false;
  }

  /** D5: быстрая сводка по зданиям отображаемых тайлов (без полного аудита). */
  getBuildingStatsSummary(): { tiles: number; buildings: number; parts: number; noHeight: number; maxHeight: number } {
    let tiles = 0;
    let buildings = 0;
    let parts = 0;
    let noHeight = 0;
    let maxHeight = 0;
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      tiles++;
      for (const b of tile.buildingsMeta) {
        buildings++;
        if (b.isPart) parts++;
        if (b.rawHeight <= 0) noHeight++;
        if (b.height > maxHeight) maxHeight = b.height;
      }
    }
    return { tiles, buildings, parts, noHeight, maxHeight };
  }

  /** D5: диагностика зданий по отображаемым тайлам (дубли, контуры, выход геометрии, пересечения). */
  auditBuildings(): BuildingAuditReport {
    const inputs: AuditTileInput[] = [];
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      const pos0 = tile.lod0 ? (tile.lod0.geometry.getAttribute('position').array as ArrayLike<number>) : null;
      const pos1 = tile.lod1 ? (tile.lod1.geometry.getAttribute('position').array as ArrayLike<number>) : null;
      inputs.push({
        key: tile.key,
        buildings: tile.buildingsMeta,
        ringPool: tile.ringPool,
        lod0Positions: pos0,
        triRef0: tile.triRefLod0,
        lod1Positions: pos1,
        triRef1: tile.triRefLod1,
      });
    }
    return auditBuildings(inputs);
  }

  /**
   * D4: динамический поисковый индекс по загруженным/отображаемым тайлам:
   * улицы, здания и адреса, именованные POI (организации) и ж/д объекты.
   * Это только загруженный фрагмент города, а не вся Москва.
   */
  getDynamicSearchItems(): SearchItem[] {
    const items: SearchItem[] = [];
    const nowYear = this.epochYear;

    // --- Улицы ---
    const streets = new Map<string, { name: string; cls: string; latSum: number; lonSum: number; count: number }>();
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      for (const obj of tile.objects) {
        if (obj.kind !== 'road' || !obj.name || !obj.name.trim()) continue;
        const name = obj.name.trim();
        const key = name.toLowerCase().replace(/ё/g, 'е');
        let e = streets.get(key);
        if (!e) {
          e = { name, cls: obj.cls, latSum: 0, lonSum: 0, count: 0 };
          streets.set(key, e);
        }
        if (obj.cls && (obj.cls === 'primary' || !e.cls)) e.cls = obj.cls;
        e.latSum += obj.lat;
        e.lonSum += obj.lon;
        e.count++;
      }
    }
    for (const e of streets.values()) {
      const clsLabel = ROAD_CLASS_LABEL[e.cls] ?? e.cls;
      items.push({
        id: `street:${e.name.toLowerCase().replace(/ё/g, 'е')}`,
        title: e.name,
        subtitle: `Улица · ${clsLabel}`,
        kind: 'street',
        kindLabel: 'Улица',
        lat: e.latSum / Math.max(1, e.count),
        lon: e.lonSum / Math.max(1, e.count),
        altitude: 0,
        range: 1500,
        pitchDeg: -32,
        description: `Улица «${e.name}» (класс OSM: ${e.cls || '—'}). Точка — приблизительный центр по загруженным тайлам.`,
        facts: [
          ['Класс дороги', clsLabel],
          ['Сегментов в загруженных тайлах', String(e.count)],
          ['Источник', 'OpenStreetMap / OpenMapTiles (MVT)'],
        ],
        warn: 'Координаты — усреднённый центр по загруженным z14-тайлам; улица может выходить за их пределы.',
        source: '© OpenStreetMap contributors (ODbL), OpenMapTiles.',
        aliases: [e.cls],
      });
    }

    // --- Здания и адреса ---
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      for (let bi = 0; bi < tile.buildingsMeta.length; bi++) {
        const b = tile.buildingsMeta[bi];
        if (b.isPart || b.hide3d) continue;
        if (nowYear != null && approxBuildingYear({ style: b.style, height: b.height }) > nowYear) continue;
        const addr = b.houseNumber && b.nearestStreet ? `${b.nearestStreet}, ${b.houseNumber}` : b.houseNumber ? `дом ${b.houseNumber}` : null;
        const name = addr ?? (b.poiNames.length ? b.poiNames[0] : null);
        if (!name) continue;
        const facts: [string, string][] = [];
        if (addr) facts.push(['Адрес', addr]);
        if (b.poiNames.length) facts.push(['Название / POI', b.poiNames.join(', ')]);
        facts.push(['Высота', `${Math.round(b.height)} м ${b.hasDataHeight ? '(render_height OSM)' : '(визуальная оценка)'}`]);
        facts.push(['Этажность (оценка)', `≈ ${b.floorsEst}`]);
        facts.push(['Тип (процедурно)', epochStyleLabel(b.style)]);
        if (b.nearestStreet) facts.push(['Улица', b.nearestStreet]);
        facts.push(['Год постройки', 'нет данных в MVT-тайлах']);
        items.push({
          id: `building:${tile.key}:${bi}`,
          title: name,
          subtitle: `Здание · ${b.nearestStreet ?? 'адрес не указан'} · ${Math.round(b.height)} м`,
          kind: 'building',
          kindLabel: addr ? 'Здание / адрес' : 'Здание',
          lat: b.centroidLat,
          lon: b.centroidLon,
          altitude: 0,
          range: 360,
          pitchDeg: -28,
          description: `Здание в загруженном тайле ${tile.key}. Контур и высота — из OpenStreetMap/OpenMapTiles; архитектурный стиль, этажность и форма крыши — процедурная оценка.`,
          facts,
          warn: 'Год постройки в MVT-тайлах отсутствует; стиль и этажность — процедурные оценки; полный адрес есть не у всех зданий.',
          source: '© OpenStreetMap contributors (ODbL), OpenMapTiles; атрибуция по загруженным тайлам.',
          aliases: [b.nearestStreet ?? '', b.houseNumber ?? '', ...b.poiNames, b.style, b.poiClasses.join(' ')],
        });
      }
    }

    // --- Организации/POI и ж/д станции из POI-слоя ---
    const skipPoi = new Set([
      'bus', 'parking', 'playground', 'pitch', 'waste_basket', 'toilets', 'gate', 'lift_gate',
      'picnic_site', 'bicycle_parking', 'recycling', 'atm', 'post_box', 'bicycle', 'park', 'cemetery',
    ]);
    const seenPoi = new Set<string>();
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      for (const poi of tile.pois) {
        const name = poi.name.trim();
        if (!name) continue;
        let kind: 'organization' | 'rail' | null = null;
        let kindLabel = 'Организация / POI';
        if (poi.cls === 'railway') {
          if (poi.subclass === 'subway' || poi.subclass === 'subway_entrance' || poi.subclass === 'tram_stop') continue;
          kind = 'rail';
          kindLabel = 'Ж/д объект';
        } else if (poi.cls === 'entrance') {
          continue;
        } else if (!skipPoi.has(poi.cls)) {
          kind = 'organization';
        }
        if (!kind) continue;
        const dedupe = `${kind}|${name.toLowerCase()}|${poi.lat.toFixed(4)}|${poi.lon.toFixed(4)}`;
        if (seenPoi.has(dedupe)) continue;
        seenPoi.add(dedupe);
        const clsLabel = POI_CLASS_LABEL[poi.cls] ?? (poi.cls ? `${poi.cls}/${poi.subclass || '—'}` : 'POI');
        items.push({
          id: `poi:${kind}:${poi.cls}:${poi.subclass}:${poi.lat.toFixed(5)}:${poi.lon.toFixed(5)}:${name.toLowerCase()}`,
          title: name,
          subtitle: `${kindLabel} · ${clsLabel}`,
          kind,
          kindLabel: kind === 'rail' ? 'Ж/д объект' : clsLabel,
          lat: poi.lat,
          lon: poi.lon,
          altitude: 0,
          range: kind === 'rail' ? 700 : 300,
          pitchDeg: -28,
          description:
            kind === 'rail'
              ? `Железнодорожный объект «${name}» из POI-слоя OpenMapTiles (класс ${poi.cls}/${poi.subclass || '—'}).`
              : `Организация/объект «${name}» из POI-слоя OpenMapTiles (${poi.cls}/${poi.subclass || '—'}).`,
          facts: [
            ['Тип POI', clsLabel],
            ['Класс OSM', `${poi.cls}/${poi.subclass || '—'}`],
            ['Координаты', `${poi.lat.toFixed(5)}, ${poi.lon.toFixed(5)}`],
          ],
          warn: 'Это не полный справочник организаций: только именованные POI, попавшие в загруженные z14-тайлы OpenMapTiles.',
          source: '© OpenStreetMap contributors (ODbL), OpenMapTiles.',
          aliases: [poi.cls, poi.subclass],
        });
      }
    }
    return items;
  }

  /** D4: выбор здания лучом камеры Three (по видимым мешам LOD0/LOD1 и triRef). */
  pickBuildingByRay(raycaster: Raycaster): { tileKey: string; buildingIndex: number; info: BuildingInfo } | null {
    this.root.updateMatrixWorld(true);
    const entries: { mesh: Mesh; tile: TileView; triRef: Uint32Array }[] = [];
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      if (tile.lod0 && tile.lod0.visible && tile.triRefLod0) entries.push({ mesh: tile.lod0, tile, triRef: tile.triRefLod0 });
      if (tile.lod1 && tile.lod1.visible && tile.triRefLod1) entries.push({ mesh: tile.lod1, tile, triRef: tile.triRefLod1 });
    }
    if (!entries.length) return null;
    const byMesh = new Map<object, { mesh: Mesh; tile: TileView; triRef: Uint32Array }>();
    for (const e of entries) byMesh.set(e.mesh, e);
    const hits = raycaster.intersectObjects(entries.map((e) => e.mesh), false);
    for (const hit of hits) {
      if (hit.faceIndex == null) continue;
      const e = byMesh.get(hit.object);
      if (!e) continue;
      const idx = e.triRef[hit.faceIndex];
      const info = idx != null ? e.tile.buildingsMeta[idx] : undefined;
      if (!info) continue;
      if (this.epochYear != null && approxBuildingYear({ style: info.style, height: info.height }) > this.epochYear) continue;
      return { tileKey: e.tile.key, buildingIndex: idx, info };
    }
    return null;
  }

  /** D4: резервный выбор здания по точке земли XZ (проверка попадания в контур здания). */
  pickBuildingAt(x: number, z: number): { tileKey: string; buildingIndex: number; info: BuildingInfo } | null {
    let best: { tileKey: string; buildingIndex: number; info: BuildingInfo } | null = null;
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      for (let i = 0; i < tile.buildingsMeta.length; i++) {
        const b = tile.buildingsMeta[i];
        if (b.isPart || b.hide3d) continue;
        if (this.epochYear != null && approxBuildingYear({ style: b.style, height: b.height }) > this.epochYear) continue;
        if (!pointInFlatRing(tile.ringPool, b.ringOffset, b.ringLength, x, z)) continue;
        if (!best || b.height > best.info.height) best = { tileKey: tile.key, buildingIndex: i, info: b };
      }
    }
    return best;
  }

  /** D8: подсветить контур здания по его tileKey и индексу в buildingsMeta. */
  highlightBuilding(tileKey: string, buildingIndex: number): boolean {
    const tile = this.tiles.get(tileKey);
    const b = tile?.buildingsMeta[buildingIndex];
    if (!tile || !b || b.ringLength < 6) return false;
    const pool = tile.ringPool;
    const n = Math.floor(b.ringLength / 2);
    const pts = new Float32Array((n + 1) * 3);
    const startOff = b.ringOffset;
    for (let i = 0; i < n; i++) {
      pts[i * 3] = pool[startOff + i * 2];
      pts[i * 3 + 1] = 0;
      pts[i * 3 + 2] = pool[startOff + i * 2 + 1];
    }
    pts[n * 3] = pool[startOff];
    pts[n * 3 + 1] = 0;
    pts[n * 3 + 2] = pool[startOff + 1];
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(pts, 3));
    this.setHighlightMesh(new Line(geo, this.highlightMat));
    return true;
  }

  /**
   * D8: найти и подсветить здание, ближайшее к точке (lat/lon) — для адресов,
   * полученных через внешний геокодер, когда их тайл уже подгружен.
   */
  highlightBuildingAt(lat: number, lon: number, maxDistM = 60): boolean {
    const loc = geodeticToThreeLocal(lat, lon, 0, GEO_ANCHOR);
    let best: { tileKey: string; bi: number; d2: number } | null = null;
    for (const tile of this.tiles.values()) {
      if (!tile.displayed) continue;
      const pool = tile.ringPool;
      for (let i = 0; i < tile.buildingsMeta.length; i++) {
        const b = tile.buildingsMeta[i];
        if (b.isPart || b.hide3d) continue;
        if (this.epochYear != null && approxBuildingYear({ style: b.style, height: b.height }) > this.epochYear) continue;
        if (b.ringLength < 6) continue;
        // Если точка внутри контура — это почти наверняка искомое здание.
        if (pointInFlatRing(pool, b.ringOffset, b.ringLength, loc.x, loc.z)) {
          if (this.highlightBuilding(tile.key, i)) return true;
          continue;
        }
        const c = centroidOfRing(pool, b.ringOffset, b.ringLength);
        const d2 = (c.x - loc.x) * (c.x - loc.x) + (c.z - loc.z) * (c.z - loc.z);
        if (!best || d2 < best.d2) best = { tileKey: tile.key, bi: i, d2 };
      }
    }
    if (!best || Math.sqrt(best.d2) > maxDistM) return false;
    return this.highlightBuilding(best.tileKey, best.bi);
  }

  /** D8: убрать подсветку (при снятии выделения / закрытии карточки). */
  clearHighlight(): void {
    this.setHighlightMesh(null);
  }

  /** D8: есть ли сейчас активная подсветка контура здания. */
  hasHighlight(): boolean {
    return this.highlightMesh != null;
  }

  private setHighlightMesh(mesh: Line | null): void {
    if (this.highlightMesh === mesh) return;
    if (this.highlightMesh) {
      this.highlightGroup.remove(this.highlightMesh);
      this.highlightMesh.geometry.dispose();
      this.highlightMesh = null;
    }
    if (mesh) {
      this.highlightMesh = mesh;
      this.highlightGroup.add(mesh);
    }
  }

  /** Каждый кадр: дистанции до тайлов, переключение LOD и порционная генерация LOD2. */
  update(frame: OverlayFrameInfo): void {
    const camH = Math.max(0, frame.cameraHeight);
    const preset = CITY_QUALITY[this.quality];
    for (const tile of this.tiles.values()) {
      const dist = groundDistanceM(frame.origin.lat, frame.origin.lon, tile.centerLat, tile.centerLon);
      const nearest = Math.max(0, dist - tile.halfDiagM);
      const slant = Math.hypot(camH, nearest);
      const changed = tile.slantM === Infinity || Math.abs(slant - tile.slantM) > 10;
      if (changed) {
        tile.slantM = slant;
        if (tile.displayed) this.applyVisibility(tile);
      }
    }
    if (preset.lod2DistM > 0) {
      this.collectLod2Tiles(preset);
      this.processLod2Queue(preset);
    }
  }

  // -------------------------------------------------------------------------
  // LOD2: ленивая генерация балконов, входных групп и карнизов из ringPool
  // -------------------------------------------------------------------------

  private collectLod2Tiles(preset: (typeof CITY_QUALITY)[QualityKey]): void {
    if (this.epochYear != null) return;
    for (const tile of this.tiles.values()) {
      if (!tile.displayed || tile.lod1 === null || tile.detailState !== 'none') continue;
      if (tile.slantM > preset.lod2DistM) continue;
      if (!tile.buildingsMeta.length || !tile.ringPool.length) continue;
      tile.detailState = 'queued';
      this.detailQueue.push(tile.key);
    }
  }

  private processLod2Queue(preset: (typeof CITY_QUALITY)[QualityKey]): void {
    if (this.epochYear != null) {
      this.detailQueue.length = 0;
      return;
    }
    if (!this.detailQueue.length) return;
    const start = performance.now();
    const budgetMs = this.quality === 'high' ? 2.6 : 2.0;
    while (this.detailQueue.length > 0 && performance.now() - start < budgetMs) {
      const key = this.detailQueue[0];
      const tile = this.tiles.get(key);
      if (!tile) {
        this.detailQueue.shift();
        continue;
      }
      if (!tile.displayed || tile.lod1 === null || tile.slantM > preset.lod2DistM * 1.3) {
        // Камера ушла — отменяем незавершённую генерацию (следующий подлёт начнёт заново)
        tile.detailState = 'none';
        tile.detailOrder = null;
        tile.detailCursor = 0;
        tile.detailAcc = { balconies: [], entrances: [], trims: [] };
        this.detailQueue.shift();
        continue;
      }
      if (tile.detailState === 'queued') {
        tile.detailState = 'building';
        tile.detailOrder = this.buildDetailOrder(tile);
        tile.detailCursor = 0;
        tile.detailAcc = { balconies: [], entrances: [], trims: [] };
      }
      const order = tile.detailOrder;
      if (!order || order.length === 0) {
        this.finalizeDetails(tile);
        this.detailQueue.shift();
        continue;
      }
      let processed = 0;
      while (tile.detailCursor < order.length && processed < 70 && performance.now() - start < budgetMs) {
        const bi = tile.buildingsMeta[order[tile.detailCursor]];
        if (bi) this.accumulateBuildingDetails(tile, bi, tile.detailCursor, preset);
        tile.detailCursor++;
        processed++;
      }
      if (tile.detailCursor >= order.length) {
        this.finalizeDetails(tile);
        this.detailQueue.shift();
      } else {
        break; // бюджет кадра исчерпан — продолжим в следующем кадре
      }
    }
  }

  private buildDetailOrder(tile: TileView): Int32Array {
    const ids: number[] = [];
    const meta = tile.buildingsMeta;
    for (let i = 0; i < meta.length; i++) {
      const b = meta[i];
      if (b.isPart || b.clipped || b.areaM2 < 24 || b.height < 4) continue;
      ids.push(i);
    }
    ids.sort((a, b) => meta[b].height - meta[a].height || meta[b].areaM2 - meta[a].areaM2 || a - b);
    return Int32Array.from(ids);
  }

  private accumulateBuildingDetails(
    tile: TileView,
    bi: BuildingInfo,
    orderIndex: number,
    preset: (typeof CITY_QUALITY)[QualityKey],
  ): void {
    const pool = tile.ringPool;
    const startOff = bi.ringOffset;
    const count = Math.floor(bi.ringLength / 2);
    if (count < 3) return;
    const params = STYLE_DETAIL[bi.style];
    if (!params) return;

    // Рёбра внешнего кольца: направление, длина, внешняя нормаль (кольцо положительное — по часовой в XZ)
    const edges: { ax: number; az: number; dx: number; dz: number; nx: number; nz: number; len: number; idx: number }[] = [];
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const ax = pool[startOff + i * 2];
      const az = pool[startOff + i * 2 + 1];
      const bx = pool[startOff + j * 2];
      const bz = pool[startOff + j * 2 + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 2.2) continue;
      const id = dx / len;
      const jd = dz / len;
      edges.push({ ax, az, dx: id, dz: jd, nx: jd, nz: -id, len, idx: i });
    }
    if (!edges.length) return;
    edges.sort((a, b) => b.len - a.len);
    const seedKey = Math.floor(bi.seed * 100003);
    const baseY = bi.groundY + bi.minHeight;
    const overallH = Math.max(1, bi.eaveHeight - bi.minHeight);
    const floors = Math.max(1, Math.floor(overallH / params.floorH));

    // --- Входные группы (на самом длинном/двух длинных фасадах) ---
    const entrances = tile.detailAcc.entrances;
    if (preset.maxLod2Entrances > 0 && entrances.length / 8 < preset.maxLod2Entrances) {
      const main = edges[0];
      if (main && main.len >= 4) {
        const maxEnt = bi.style === 'industrial' || bi.style === 'highrise' || bi.style === 'business' ? 2 : 3;
        const nEnt = Math.max(1, Math.min(maxEnt, Math.floor(main.len / 18) + 1));
        for (let k = 0; k < nEnt; k++) {
          if (entrances.length / 8 >= preset.maxLod2Entrances) break;
          const r = hash01(seedKey + orderIndex, main.idx, k + 11);
          if (k > 0 && r > 0.72) continue;
          const s = ((k + 0.5) / nEnt) * main.len;
          if (s < 1.0 || s > main.len - 1.0) continue;
          const width = params.entranceWidth * (0.9 + 0.2 * r);
          const depth = bi.style === 'industrial' ? 1.1 : 0.9 + 0.25 * hash01(seedKey, main.idx, k + 23);
          this.pushDetail(
            entrances,
            main.ax + main.dx * s + main.nx * 0.04,
            baseY + 0.02,
            main.az + main.dz * s + main.nz * 0.04,
            main.dx,
            main.dz,
            width,
            depth,
            1.0,
          );
        }
      }
    }

    // --- Балконы (только для подходящих жилых/исторических стилей) ---
    const balconies = tile.detailAcc.balconies;
    if (
      params.balconyProb > 0 &&
      params.balconiesPerBuilding > 0 &&
      preset.maxLod2Balconies > 0 &&
      balconies.length / 8 < preset.maxLod2Balconies
    ) {
      let budget = params.balconiesPerBuilding;
      const chosenEdges = Math.min(2, edges.length);
      for (let ei = 0; ei < chosenEdges && budget > 0; ei++) {
        const e = edges[ei];
        if (e.len < 5) continue;
        const cols = Math.floor(e.len / params.bayW);
        for (let col = 0; col < cols && budget > 0; col++) {
          if (balconies.length / 8 >= preset.maxLod2Balconies) break;
          const r = hash01(seedKey, e.idx, col);
          if (r > params.balconyProb) continue;
          const maxRows = Math.min(floors, params.balconyStartRow + 5);
          for (let row = params.balconyStartRow; row < maxRows && budget > 0; row++) {
            if (balconies.length / 8 >= preset.maxLod2Balconies) break;
            const s = (col + 0.5) * params.bayW;
            if (s > e.len - 0.4) continue;
            const y = baseY + row * params.floorH + 0.16;
            if (y > bi.groundY + bi.eaveHeight - 1.4) continue;
            const width = Math.min(2.4, Math.max(1.3, params.bayW * 0.68));
            const depth = 0.85 + 0.2 * hash01(seedKey, e.idx, row + 37);
            this.pushDetail(
              balconies,
              e.ax + e.dx * s + e.nx * 0.03,
              y,
              e.az + e.dz * s + e.nz * 0.03,
              e.dx,
              e.dz,
              width,
              depth,
              1.0,
            );
            budget--;
          }
        }
      }
    }

    // --- Карнизы/пояса по верху стен (кроме ярусных crown-крыш) ---
    const trims = tile.detailAcc.trims;
    if (preset.maxLod2Trims > 0 && bi.roofForm !== 'crown' && trims.length / 8 < preset.maxLod2Trims) {
      const trimH = params.trimH;
      const trimD = params.trimD;
      const trimY = bi.groundY + bi.eaveHeight - trimH * 0.5 - 0.04;
      let maxEdges = 20;
      for (const e of edges) {
        if (maxEdges <= 0) break;
        if (e.len < 3) continue;
        if (trims.length / 8 >= preset.maxLod2Trims) break;
        const mx = (e.ax + (e.ax + e.dx * e.len)) * 0.5;
        const mz = (e.az + (e.az + e.dz * e.len)) * 0.5;
        this.pushDetail(
          trims,
          mx + e.nx * (trimD * 0.5 + 0.02),
          trimY,
          mz + e.nz * (trimD * 0.5 + 0.02),
          e.dx,
          e.dz,
          e.len + 0.25,
          trimD,
          trimH,
        );
        maxEdges--;
      }
    }
  }

  private pushDetail(
    arr: number[],
    px: number,
    py: number,
    pz: number,
    dx: number,
    dz: number,
    length: number,
    depth: number,
    height: number,
  ): void {
    arr.push(px, py, pz, dx, dz, length, depth, height);
  }

  private finalizeDetails(tile: TileView): void {
    const group = this.layerGroups.get('buildings');
    if (group) {
      const types: { key: 'balconies' | 'entrances' | 'trims'; arr: number[]; geo: BufferGeometry; name: string }[] = [
        { key: 'balconies', arr: tile.detailAcc.balconies, geo: this.balconyGeo, name: 'balconies' },
        { key: 'entrances', arr: tile.detailAcc.entrances, geo: this.entranceGeo, name: 'entrances' },
        { key: 'trims', arr: tile.detailAcc.trims, geo: this.trimGeo, name: 'trims' },
      ];
      for (const t of types) {
        const count = Math.floor(t.arr.length / 8);
        tile.detailsCount[t.key] = count;
        if (count <= 0) continue;
        const mesh = new InstancedMesh(t.geo, this.detailMat, count);
        const m = new Matrix4();
        for (let i = 0; i < count; i++) {
          const o = i * 8;
          const px = t.arr[o];
          const py = t.arr[o + 1];
          const pz = t.arr[o + 2];
          const dx = t.arr[o + 3];
          const dz = t.arr[o + 4];
          const length = t.arr[o + 5];
          const depth = t.arr[o + 6];
          const height = t.arr[o + 7];
          // Столбцы: X = -t * length (вдоль стены), Y = up * height, Z = n * depth (наружу), T = position
          m.set(
            -dx * length, 0, dz * depth, px,
            0, height, 0, py,
            -dz * length, 0, -dx * depth, pz,
            0, 0, 0, 1,
          );
          mesh.setMatrixAt(i, m);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = `details-${t.name}-${tile.key}`;
        mesh.visible = false;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        group.add(mesh);
        tile.detailMeshes.push(mesh);
        tile.items.push({ mesh, layer: 'buildings', kind: 'lod2' });
      }
    }
    tile.detailAcc = { balconies: [], entrances: [], trims: [] };
    tile.detailOrder = null;
    tile.detailState = 'ready';
    if (tile.displayed) this.applyVisibility(tile);
  }

  private applyVisibility(tile: TileView): void {
    const preset = CITY_QUALITY[this.quality];
    const lod1On = tile.lod1 !== null && tile.slantM <= preset.lod1DistM;
    const lod2Allowed = this.epochYear == null;
    for (const item of tile.items) {
      let vis = tile.displayed && this.layerVisible[item.layer];
      if (vis) {
        if (item.kind === 'lod0') vis = !lod1On;
        else if (item.kind === 'lod1') vis = lod1On;
        else if (item.kind === 'lod2') vis = lod2Allowed && lod1On && preset.lod2DistM > 0 && tile.slantM <= preset.lod2DistM;
        else if (item.kind === 'markings' || item.kind === 'stops') vis = tile.slantM <= preset.markingsDistM;
        else if (item.kind === 'tramStops') vis = this.tramStopsVisible && tile.slantM <= preset.markingsDistM;
        else if (item.kind === 'tramRail' || item.kind === 'tramCatenary' || item.kind === 'tramPoles') {
          vis = this.tramTracksVisible && tile.slantM <= preset.treesDistM + 400;
        }
        else if (item.kind === 'lamps' || item.kind === 'lampHeads') vis = tile.slantM <= preset.treesDistM;
        else if (item.kind === 'trees') vis = tile.slantM <= preset.treesDistM;
      }
      item.mesh.visible = vis;
    }
  }

  getStats(): CityLayerStats {
    const preset = CITY_QUALITY[this.quality];
    let displayedTiles = 0;
    let lod1Tiles = 0;
    let lod2Tiles = 0;
    let lod2Balconies = 0;
    let lod2Entrances = 0;
    let lod2Trims = 0;
    let triangles = 0;
    let geometryBytes = 0;
    let buildings = 0;
    let trees = 0;
    let stops = 0;
    let lamps = 0;
    for (const tile of this.tiles.values()) {
      geometryBytes += tile.geometryBytes;
      if (!tile.displayed) continue;
      displayedTiles++;
      if (tile.lod1 && tile.lod1.visible) lod1Tiles++;
      let treesVisible = false;
      let lod2Visible = false;
      for (const item of tile.items) {
        if (!item.mesh.visible) continue;
        const pos = item.mesh.geometry.getAttribute('position');
        if (!pos) continue;
        if (item.mesh instanceof InstancedMesh) {
          triangles += (pos.count / 3) * item.mesh.count;
          if (item.kind === 'trees') treesVisible = true;
          if (item.kind === 'lod2') lod2Visible = true;
          if (item.kind === 'stops' || item.kind === 'tramStops') stops += item.mesh.count;
          if (item.kind === 'lamps') lamps += item.mesh.count;
        } else {
          triangles += pos.count / 3;
        }
      }
      if (this.layerVisible.buildings) buildings += tile.buildingsCount;
      if (treesVisible) trees += tile.treesCount;
      if (lod2Visible) {
        lod2Tiles++;
        lod2Balconies += tile.detailsCount.balconies;
        lod2Entrances += tile.detailsCount.entrances;
        lod2Trims += tile.detailsCount.trims;
      }
    }
    return {
      tiles: this.tiles.size,
      displayedTiles,
      lod1Tiles,
      lod2Tiles,
      lod2Balconies,
      lod2Entrances,
      lod2Trims,
      buildings,
      trees,
      stops,
      lamps,
      triangles,
      geometryBytes,
      layerVisible: { ...this.layerVisible },
      lod1DistM: preset.lod1DistM,
      lod2DistM: preset.lod2DistM,
    };
  }

dispose(): void {
    for (const key of [...this.tiles.keys()]) this.removeTile(key);
    for (const group of this.layerGroups.values()) group.removeFromParent();
    this.layerGroups.clear();
    this.setHighlightMesh(null);
    this.highlightMat.dispose();
    this.highlightGroup.removeFromParent();
    this.buildingFarMat.dispose();
    this.buildingNearMat.dispose();
    this.treeMat.dispose();
    this.roadMat.dispose();
    this.railMat.dispose();
    this.waterMat.dispose();
    this.greenMat.dispose();
    this.landuseMat.dispose();
    this.markingsMat.dispose();
    this.coniferGeo.dispose();
    this.deciduousGeo.dispose();
    this.detailMat.dispose();
    this.balconyGeo.dispose();
    this.entranceGeo.dispose();
    this.trimGeo.dispose();
    this.busStopGeo.dispose();
    this.tramStopGeo.dispose();
    this.metroStopGeo.dispose();
    this.lampPoleGeo.dispose();
    this.lampHeadGeo.dispose();
    this.tramPoleGeo.dispose();
    this.lampHeadMat.dispose();
  }
}

