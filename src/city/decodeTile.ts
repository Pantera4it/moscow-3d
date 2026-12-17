/**
 * Декодер векторного тайла OpenFreeMap (OpenMapTiles schema) в данные для Three.js.
 *
 * Чистая функция без DOM — выполняется в Web Worker. Вся тяжёлая работа
 * (разбор PBF, обрезка по границам тайла, триангуляция, построение LOD0/LOD1,
 * расстановка деревьев) происходит здесь; на главный поток передаются готовые
 * типизированные массивы (transferables) и компактные описания объектов.
 *
 * Защита от дублей на границах тайлов: все полигоны и линии обрезаются строго
 * по [0, 4096]² (буфер ±64 единицы MVT отбрасывается), поэтому каждый тайл
 * владеет только своей частью объекта и соседние тайлы не перекрываются.
 */
import { VectorTile, type VectorTileFeature, type VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { GeoOrigin } from '../three/GeoMath';
import { decodeBuildings, type RawBuildingFeature, type RawBuildingShape, type RawPoiPoint } from './buildings';
import {
  MeshBuilder,
  TILE_EXTENT,
  TileProjector,
  clipRingToTile,
  clipSegmentToTile,
  collectMeshTransfer,
  ensureWinding,
  pointInPolygon,
  pointInRing,
  polygonArea2D,
  ringCentroid,
  ringTouchesOutside,
  triangulatePolygon,
  type LocalPoint,
  type Pt,
} from './geometry';
import {
  BRIDGE_LIFT_M,
  CURB_COLOUR,
  PARK_COLOUR,
  RAIL_CASING,
  RAIL_COLOUR,
  RAIL_TIE_COLOUR,
  RAMP_LIFT_M,
  SIDEWALK_BRIDGE_COLOUR,
  SIDEWALK_COLOUR,
  cssToLinear,
  hash32,
  landcoverColour,
  landuseColour,
  mulberry32,
  railWidthM,
  roadStyle,
  scaleLinear,
  waterColour,
  waterwayColour,
  waterwayWidthM,
  type Rgb,
} from './palette';
import type {
  BuildingInfo,
  CityAddressPointInfo,
  CityLampInstances,
  CityObjectInfo,
  CityObjectKind,
  CityPoiInfo,
  CityRoadNetwork,
  CityStopInfo,
  MeshBuffers,
  StreetLabelInfo,
  TilePayload,
  TreeInstances,
} from './types';

// Высоты слоёв над поверхностью эллипсоида (метры). Все плоские слои прозрачные
// с depthWrite=false, поэтому порядок наложения задаётся renderOrder и этими смещениями.
export const GROUND_Y = {
  landuse: 0.25,
  landcover: 0.5,
  park: 0.68,
  water: 0.95,
  waterway: 0.99,
  rail: 1.15,
  roadBase: 1.4,
  roadStep: 0.035,
  bridgeLift: BRIDGE_LIFT_M,
  rampLift: RAMP_LIFT_M,
} as const;

const linCache = new Map<string, Rgb>();
function lin(css: string): Rgb {
  let c = linCache.get(css);
  if (!c) {
    c = cssToLinear(css);
    linCache.set(css, c);
  }
  return c;
}

/** Детерминированная вариация яркости плоского полигона (0.92..1.08). */
function varyFactor(x: number, y: number, salt: number, spread = 0.16): number {
  return 1 - spread * 0.5 + spread * (((hash32(Math.round(x), Math.round(y), salt) & 1023) / 1023));
}

// ---------------------------------------------------------------------------
// Вспомогательные функции геометрии
// ---------------------------------------------------------------------------

function splitPolygons(rings: Pt[][]): { outer: Pt[]; holes: Pt[][] }[] {
  const valid = rings.filter((r) => r.length >= 3);
  const polys: { outer: Pt[]; holes: Pt[][] }[] = [];
  let cur: { outer: Pt[]; holes: Pt[][] } | null = null;
  for (const r of valid) {
    let s = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j].x * r[i].y - r[i].x * r[j].y;
    if (s >= 0) {
      cur = { outer: r, holes: [] };
      polys.push(cur);
    } else if (cur) {
      cur.holes.push(r);
    }
  }
  if (!polys.length && valid.length) {
    // обратная ориентация — крупнейшее кольцо считаем внешним
    let biggest = 0;
    let best = -1;
    for (let i = 0; i < valid.length; i++) {
      const a = Math.abs(polygonArea2D(valid[i], []));
      if (a > best) {
        best = a;
        biggest = i;
      }
    }
    polys.push({ outer: valid[biggest], holes: valid.filter((_, i) => i !== biggest) });
  }
  return polys;
}

function bboxOf(ring: Pt[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return [minX, minY, maxX, maxY];
}

function toLocalPoints(ring: Pt[], proj: TileProjector): LocalPoint[] {
  const out: LocalPoint[] = new Array(ring.length);
  for (let i = 0; i < ring.length; i++) {
    const l = proj.toLocal(ring[i].x, ring[i].y, 0);
    out[i] = { x: l.x, y: l.y, z: l.z };
  }
  return out;
}

/** Треугольник плоского слоя с нормалью вверх (+Y). */
function addFlatTri(b: MeshBuilder, a: LocalPoint, bb: LocalPoint, c: LocalPoint, colour: Rgb, ref: number): void {
  const ny = (bb.z - a.z) * (c.x - a.x) - (bb.x - a.x) * (c.z - a.z);
  if (ny >= 0) b.addTriangle(a, bb, c, colour, ref);
  else b.addTriangle(a, c, bb, colour, ref);
}

/** Площадной объект (полигон с дырами) на плоском слое. */
function addFlatPolygon(
  b: MeshBuilder,
  outer: LocalPoint[],
  holes: LocalPoint[][],
  yAdd: number,
  colour: Rgb,
  ref: number,
): void {
  const outerFlat: number[] = [];
  for (const p of outer) outerFlat.push(p.x, p.z);
  const validHoles = holes.filter((h) => h.length >= 3);
  const holesFlat = validHoles.map((h) => {
    const arr: number[] = [];
    for (const p of h) arr.push(p.x, p.z);
    return arr;
  });
  const tris = triangulatePolygon(outerFlat, holesFlat);
  const verts: LocalPoint[] = [...outer];
  for (const h of validHoles) verts.push(...h);
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const a = verts[tris[i]];
    const bb = verts[tris[i + 1]];
    const c = verts[tris[i + 2]];
    if (!a || !bb || !c) continue;
    addFlatTri(
      b,
      { x: a.x, y: a.y + yAdd, z: a.z },
      { x: bb.x, y: bb.y + yAdd, z: bb.z },
      { x: c.x, y: c.y + yAdd, z: c.z },
      colour,
      ref,
    );
  }
}

/** Лента постоянной ширины вдоль отрезка (в локальных XZ-координатах). */
function addRibbon(
  b: MeshBuilder,
  a: LocalPoint,
  c: LocalPoint,
  halfWidth: number,
  extend: number,
  yOffset: number,
  colour: Rgb,
  ref: number,
): number {
  const dx = c.x - a.x;
  const dz = c.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.02) return 0;
  const ux = dx / len;
  const uz = dz / len;
  const nx = -uz * halfWidth;
  const nz = ux * halfWidth;
  const ya = a.y + yOffset;
  const yc = c.y + yOffset;
  const p1: LocalPoint = { x: a.x - ux * extend + nx, y: ya, z: a.z - uz * extend + nz };
  const p2: LocalPoint = { x: a.x - ux * extend - nx, y: ya, z: a.z - uz * extend - nz };
  const p3: LocalPoint = { x: c.x + ux * extend - nx, y: yc, z: c.z + uz * extend - nz };
  const p4: LocalPoint = { x: c.x + ux * extend + nx, y: yc, z: c.z + uz * extend + nz };
  addFlatTri(b, p1, p2, p3, colour, ref);
  addFlatTri(b, p1, p3, p4, colour, ref);
  return len;
}

/**
 * Продольная лента вдоль отрезка a→c в заданных поперечных пределах [d0, d1] и
 * продольных [t0, t1] (метры от a; t1 может быть меньше len или отрицательным для
 * небольших выпусков на стыках). Нужна для тротуаров, бордюров, стоп-линий и «зебр».
 */
function addLateralRibbon(
  b: MeshBuilder,
  a: LocalPoint,
  c: LocalPoint,
  d0: number,
  d1: number,
  t0: number,
  t1: number,
  yOffset: number,
  colour: Rgb,
  ref: number,
): void {
  const dx = c.x - a.x;
  const dz = c.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.02) return;
  const ux = dx / len;
  const uz = dz / len;
  const nx = -uz;
  const nz = ux;
  const y0 = a.y + ((c.y - a.y) * t0) / len + yOffset;
  const y1 = a.y + ((c.y - a.y) * t1) / len + yOffset;
  const p1: LocalPoint = { x: a.x + ux * t0 + nx * d0, y: y0, z: a.z + uz * t0 + nz * d0 };
  const p2: LocalPoint = { x: a.x + ux * t0 + nx * d1, y: y0, z: a.z + uz * t0 + nz * d1 };
  const p3: LocalPoint = { x: a.x + ux * t1 + nx * d1, y: y1, z: a.z + uz * t1 + nz * d1 };
  const p4: LocalPoint = { x: a.x + ux * t1 + nx * d0, y: y1, z: a.z + uz * t1 + nz * d0 };
  addFlatTri(b, p1, p2, p3, colour, ref);
  addFlatTri(b, p1, p3, p4, colour, ref);
}

/**
 * D6: обрезка отрезка по тайлу с «перекрытием шва» — если конец отрезка лёг на границу
 * тайла, он продлевается наружу на 0.8 м, чтобы соседний тайл стыковался без щели.
 */
export function clipAndExtendSegment(x1: number, y1: number, x2: number, y2: number, mpU: number): [number, number, number, number] | null {
  const aa = clipSegmentToTile(x1, y1, x2, y2);
  if (!aa) return null;
  let [ax, ay, bx, by] = aa;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [ax, ay, bx, by];
  const ux = dx / len;
  const uy = dy / len;
  const ext = 0.8 / mpU;
  const onEdge = (x: number, y: number) => x <= 0.02 || x >= TILE_EXTENT - 0.02 || y <= 0.02 || y >= TILE_EXTENT - 0.02;
  const aEdge = onEdge(ax, ay);
  const bEdge = onEdge(bx, by);
  if (aEdge) {
    ax -= ux * ext;
    ay -= uy * ext;
  }
  if (bEdge) {
    bx += ux * ext;
    by += uy * ext;
  }
  return [ax, ay, bx, by];
}

// ---------------------------------------------------------------------------
// Контекст декодирования
// ---------------------------------------------------------------------------

interface TreeCandidate {
  outer: Pt[];
  holes: Pt[][];
  bbox: [number, number, number, number];
  areaM2: number;
  style: 'wood' | 'park' | 'grass';
  density: number;
  objIndex: number;
}

interface NamedSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  name: string;
  cls: string;
}

interface WaterShape {
  outer: Pt[];
  holes: Pt[][];
  bbox: [number, number, number, number];
  centroid: Pt;
  objIndex: number;
}

interface WaterNamePoint {
  x: number;
  y: number;
  name: string;
}

interface NamedObjectRef {
  objIndex: number;
  x: number;
  y: number;
}

interface DecodeOptions {
  anchor: GeoOrigin;
  /** Декодировать building (по умолчанию да; на z<14 принудительно выключено — нет высот). */
  buildings?: boolean;
  /** Строить LOD1 зданий (по умолчанию да). */
  lod1?: boolean;
  /** Расставлять деревья (по умолчанию да; на z<14 принудительно выключено). */
  trees?: boolean;
}

export function decodeMvtTile(buffer: ArrayBuffer, z: number, x: number, y: number, options: DecodeOptions): TilePayload {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const key = `${z}/${x}/${y}`;
  const proj = new TileProjector(z, x, y, options.anchor);
  const mpU = proj.metersPerUnit;
  const mpU2 = mpU * mpU;
  const tileHash = hash32(x * 73856093, y * 19349663, z * 83492791 + 17);
  // OpenFreeMap/OpenMapTiles отдаёт render_height и building:part только на z14.
  // На z13 слой building — один мультиполигон без свойств (контуры без высот), поэтому
  // 3D-здания строим только по z14, чтобы не выдавать условные 8-метровые коробки за данные.
  const includeBuildings = options.buildings !== false && z >= 14;
  const includeLod1 = includeBuildings && options.lod1 !== false;
  const includeTrees = options.trees !== false && z >= 14;

  const emptyTrees = (): TreeInstances => ({
    count: 0,
    xyz: new Float32Array(0),
    scale: new Float32Array(0),
    yaw: new Float32Array(0),
    objIndex: new Uint32Array(0),
  });

  const emptyPayload = (decodeMs: number, bytes: number, counts: Record<string, number>): TilePayload => ({
    key,
    z,
    x,
    y,
    decodeMs,
    bytes,
    buildings: [],
    ringPool: new Float32Array(0),
    objects: [],
    trees: { conifer: emptyTrees(), deciduous: emptyTrees() },
    lod0: null,
    lod1: null,
    roads: null,
    markings: null,
    rail: null,
    tramRail: null,
    tramCatenary: null,
    tramPoles: { count: 0, xyz: new Float32Array(0), yaw: new Float32Array(0) },
    water: null,
    green: null,
    landuse: null,
    stops: [],
    pois: [],
    streetLabels: [],
    addressPoints: [],
    lamps: { count: 0, xyz: new Float32Array(0), yaw: new Float32Array(0) },
    roadNetwork: {
      segmentCount: 0,
      segments: new Float32Array(0),
      segmentRef: new Uint32Array(0),
      segmentFlags: new Uint8Array(0),
      nodeCount: 0,
      nodes: new Float32Array(0),
      railSegmentCount: 0,
      railSegments: new Float32Array(0),
      railKinds: new Uint8Array(0),
      railRef: new Uint32Array(0),
    },
    featureCounts: counts,
    lod1Included: includeLod1,
  });

  if (!buffer || buffer.byteLength === 0) {
    return emptyPayload(0, 0, {});
  }

  let vt: VectorTile;
  try {
    vt = new VectorTile(new PbfReader(new Uint8Array(buffer)));
  } catch {
    return emptyPayload(0, buffer.byteLength, {});
  }

  const featureCounts: Record<string, number> = {};
  for (const name of Object.keys(vt.layers)) featureCounts[name] = vt.layers[name].length;
  const L = (name: string): VectorTileLayer | undefined => vt.layers[name];

  const objects: CityObjectInfo[] = [];
  const addObject = (info: Omit<CityObjectInfo, 'lat' | 'lon'>, lat: number, lon: number): number => {
    objects.push({ ...info, lat, lon });
    return objects.length - 1;
  };

  // -------------------------------------------------------------------------
  // Здания
  // -------------------------------------------------------------------------
  const rawBuildings: RawBuildingFeature[] = [];
  if (includeBuildings) {
    const layer = L('building');
    if (layer) {
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        if (f.type !== 3) continue;
        rawBuildings.push({
          id: f.id,
          props: f.properties as Record<string, unknown>,
          rings: f.loadGeometry() as Pt[][],
        });
      }
    }
  }
  // POI-точки тайла (имена/классы) — передаём в декодер зданий для функции/стиля и LOD2;
  // остановки общественного транспорта собираем в отдельный список для CityLayer.
  const rawPois: RawPoiPoint[] = [];
  const stops: CityStopInfo[] = [];
  const pois: CityPoiInfo[] = [];
  {
    const poiLayer = L('poi');
    if (poiLayer) {
      for (let i = 0; i < poiLayer.length; i++) {
        const f = poiLayer.feature(i);
        if (f.type !== 1) continue;
        const geom = f.loadGeometry() as Pt[][];
        const p0 = geom[0]?.[0];
        if (!p0) continue;
        const props = f.properties as Record<string, unknown>;
        const cls = String(props.class ?? '');
        const sub = String(props.subclass ?? '');
        const name = String(props['name:ru'] || props.name || props.name_en || '').trim();
        if (cls || name) rawPois.push({ x: p0.x, y: p0.y, cls, sub, name });
        let stopKind: CityStopInfo['kind'] | null = null;
        if (cls === 'bus' && sub === 'bus_stop') stopKind = 'bus';
        else if (cls === 'railway' && sub === 'tram_stop') stopKind = 'tram';
        else if ((cls === 'entrance' || cls === 'railway') && sub === 'subway_entrance') stopKind = 'metro';
        const lp = proj.toLocal(p0.x, p0.y, 0);
        if (stopKind) {
          stops.push({ kind: stopKind, x: lp.x, y: lp.y, z: lp.z, yaw: 0, name: name || null });
        }
        if (name) {
          const ll = proj.toLonLat(p0.x, p0.y);
          pois.push({ cls, subclass: sub, name, lat: ll.lat, lon: ll.lon, x: lp.x, z: lp.z });
        }
      }
    }
  }
  const decodedB = decodeBuildings(rawBuildings, proj, tileHash, includeLod1, rawPois);
  const buildings = decodedB.buildings;
  const shapes: RawBuildingShape[] = decodedB.shapes;

  // -------------------------------------------------------------------------
  // Итераторы слоёв
  // -------------------------------------------------------------------------
  const forEachPolygon = (
    layer: VectorTileLayer | undefined,
    minAreaM2: number,
    cb: (f: VectorTileFeature, outer: Pt[], holes: Pt[][], clipped: boolean, centroid: Pt, areaM2: number) => void,
  ): void => {
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 3) continue;
      const rings = f.loadGeometry() as Pt[][];
      for (const poly of splitPolygons(rings)) {
        const clipped = ringTouchesOutside(poly.outer) || poly.holes.some((h) => ringTouchesOutside(h));
        const outerRaw = clipRingToTile(poly.outer);
        if (outerRaw.length < 3) continue;
        const outer = ensureWinding(outerRaw, true);
        const holes = poly.holes
          .map((h) => clipRingToTile(h))
          .filter((h) => h.length >= 3)
          .map((h) => ensureWinding(h, false))
          .filter((h) => polygonArea2D(h, []) * mpU2 > 1);
        const areaM2 = polygonArea2D(outer, holes) * mpU2;
        if (areaM2 < minAreaM2) continue;
        cb(f, outer, holes, clipped, ringCentroid(outer), areaM2);
      }
    }
  };

  const forEachLine = (layer: VectorTileLayer | undefined, cb: (f: VectorTileFeature, line: Pt[]) => void): void => {
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 2) continue;
      const lines = f.loadGeometry() as Pt[][];
      for (const line of lines) {
        if (line.length >= 2) cb(f, line);
      }
    }
  };

  const forEachPoint = (layer: VectorTileLayer | undefined, cb: (f: VectorTileFeature, px: number, py: number) => void): void => {
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 1) continue;
      const geom = f.loadGeometry() as Pt[][];
      const p = geom[0]?.[0];
      if (p) cb(f, p.x, p.y);
    }
  };

  // -------------------------------------------------------------------------
  // Именованные линейные объекты (улицы) из transportation_name
  // -------------------------------------------------------------------------
  const namedSegments: NamedSegment[] = [];
  const streetLabelsByName = new Map<string, StreetLabelInfo>();
  const namedLayer = L('transportation_name');
  if (namedLayer) {
    forEachLine(namedLayer, (f, line) => {
      const p = f.properties;
      const name = String(p['name:ru'] || p.name || p.name_en || '').trim();
      if (!name) return;
      const cls = String(p.class ?? '');
      const subclass = String(p.subclass ?? '');
      for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i];
        const b = line[i + 1];
        if (a.x < -80 || a.x > TILE_EXTENT + 80 || a.y < -80 || a.y > TILE_EXTENT + 80) continue;
        namedSegments.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, name, cls });
      }
      // D6: кандидат подписи улицы — самая длинная непрерывная часть именованной линии в тайле
      type RunPt = { x: number; y: number; d: number };
      const runs: RunPt[][] = [];
      let run: RunPt[] = [];
      let total = 0;
      let lastX = 0;
      let lastY = 0;
      let hasLast = false;
      for (let i = 0; i + 1 < line.length; i++) {
        const aa = clipSegmentToTile(line[i].x, line[i].y, line[i + 1].x, line[i + 1].y);
        if (!aa) {
          if (run.length > 1) runs.push(run);
          run = [];
          total = 0;
          hasLast = false;
          continue;
        }
        if (hasLast && Math.hypot(aa[0] - lastX, aa[1] - lastY) > 0.6) {
          if (run.length > 1) runs.push(run);
          run = [];
          total = 0;
          hasLast = false;
        }
        const segLen = Math.hypot(aa[2] - aa[0], aa[3] - aa[1]);
        if (segLen < 0.01) continue;
        if (!run.length) run.push({ x: aa[0], y: aa[1], d: 0 });
        total += segLen;
        run.push({ x: aa[2], y: aa[3], d: total });
        lastX = aa[2];
        lastY = aa[3];
        hasLast = true;
      }
      if (run.length > 1) runs.push(run);
      let bestRun: RunPt[] | null = null;
      let bestLen = 0;
      for (const r of runs) {
        const l = r[r.length - 1].d;
        if (l > bestLen) {
          bestLen = l;
          bestRun = r;
        }
      }
      if (!bestRun || bestLen * mpU < 25) return;
      const halfD = bestLen / 2;
      let k = 1;
      while (k < bestRun.length - 1 && bestRun[k].d < halfD) k++;
      const p0 = bestRun[k - 1];
      const p1 = bestRun[k];
      const fT = p1.d > p0.d ? (halfD - p0.d) / (p1.d - p0.d) : 0;
      const mx = p0.x + (p1.x - p0.x) * fT;
      const my = p0.y + (p1.y - p0.y) * fT;
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dl = Math.hypot(dx, dy) || 1;
      const lp = proj.toLocal(mx, my, 0);
      const ll = proj.toLonLat(mx, my);
      const lp2 = proj.toLocal(mx + (dx / dl) * 5, my + (dy / dl) * 5, 0);
      const ddx = lp2.x - lp.x;
      const ddz = lp2.z - lp.z;
      const ddl = Math.hypot(ddx, ddz) || 1;
      const rank = roadStyle(cls, subclass, null)?.rank ?? 2;
      const cand: StreetLabelInfo = {
        name,
        cls,
        subclass,
        rank,
        x: lp.x,
        y: lp.y + 0.6,
        z: lp.z,
        dirX: ddx / ddl,
        dirZ: ddz / ddl,
        lengthM: bestLen * mpU,
        lat: ll.lat,
        lon: ll.lon,
      };
      const prev = streetLabelsByName.get(name);
      if (!prev || cand.lengthM > prev.lengthM) streetLabelsByName.set(name, cand);
    });
  }
  const streetLabels = [...streetLabelsByName.values()].sort((a, b) => b.lengthM - a.lengthM).slice(0, 60);

  const nearestNamedSegment = (px: number, py: number, maxDistUnits: number): { name: string; cls: string; distUnits: number } | null => {
    let bestD2 = maxDistUnits * maxDistUnits;
    let best: NamedSegment | null = null;
    for (const s of namedSegments) {
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 1e-9 ? ((px - s.ax) * dx + (py - s.ay) * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = s.ax + t * dx;
      const cy = s.ay + t * dy;
      const d2 = (px - cx) ** 2 + (py - cy) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = s;
      }
    }
    return best ? { name: best.name, cls: best.cls, distUnits: Math.sqrt(bestD2) } : null;
  };

  // -------------------------------------------------------------------------
  // Сопоставление POI / номеров домов / улиц со зданиями
  // -------------------------------------------------------------------------
  const addressPoints: CityAddressPointInfo[] = [];
  {
    const findBuildingForPoint = (px: number, py: number, filter?: (i: number) => boolean): number => {
      for (let i = 0; i < shapes.length; i++) {
        const s = shapes[i];
        if (px < s.bbox[0] || px > s.bbox[2] || py < s.bbox[1] || py > s.bbox[3]) continue;
        if (filter && !filter(i)) continue;
        if (pointInPolygon(px, py, s.outer, s.holes)) return i;
      }
      return -1;
    };

    const hnLayer = L('housenumber');
    if (hnLayer) {
      forEachPoint(hnLayer, (f, px, py) => {
        const num = String(f.properties.housenumber ?? '').trim();
        if (!num) return;
        const idx = findBuildingForPoint(px, py, (i) => buildings[i].houseNumber === null);
        if (idx >= 0) buildings[idx].houseNumber = num;
        // D6: сохраняем саму адресную точку (реальный узел OSM) для подписей номеров домов
        const near = namedSegments.length ? nearestNamedSegment(px, py, 70 / mpU) : null;
        const lp = proj.toLocal(px, py, 0);
        const ll = proj.toLonLat(px, py);
        addressPoints.push({
          housenumber: num,
          street: near ? near.name : null,
          x: lp.x,
          y: lp.y,
          z: lp.z,
          lat: ll.lat,
          lon: ll.lon,
        });
      });
    }

    if (namedSegments.length) {
      const maxDist = 160 / mpU;
      for (let bi = 0; bi < buildings.length; bi++) {
        const b = buildings[bi];
        const s = shapes[bi];
        const near = nearestNamedSegment(s.centroid.x, s.centroid.y, maxDist);
        if (near) {
          b.nearestStreet = near.name;
          b.nearestStreetClass = near.cls;
          b.nearestStreetDistM = Math.round(near.distUnits * mpU * 10) / 10;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Землепользование (landuse) — подложка-тинт
  // -------------------------------------------------------------------------
  const bLanduse = new MeshBuilder(false);
  forEachPolygon(L('landuse'), 30, (f, outer, holes, _clipped, centroid, areaM2) => {
    const cls = String(f.properties.class ?? 'landuse');
    const ll = proj.toLonLat(centroid.x, centroid.y);
    const ref = addObject(
      { kind: 'landuse', id: f.id ?? null, cls, subclass: '', brunnel: null, name: null, layer: 0, widthM: 0, areaM2 },
      ll.lat,
      ll.lon,
    );
    addFlatPolygon(
      bLanduse,
      toLocalPoints(outer, proj),
      holes.map((h) => toLocalPoints(h, proj)),
      GROUND_Y.landuse,
      scaleLinear(lin(landuseColour(cls)), varyFactor(centroid.x, centroid.y, 11)),
      ref,
    );
  });

  // -------------------------------------------------------------------------
  // Зелёные зоны: landcover + park, кандидаты на деревья
  // -------------------------------------------------------------------------
  const bGreen = new MeshBuilder(false);
  const treeCandidates: TreeCandidate[] = [];
  const greenObjects: NamedObjectRef[] = [];

  forEachPolygon(L('landcover'), 18, (f, outer, holes, _clipped, centroid, areaM2) => {
    const cls = String(f.properties.class ?? 'grass');
    const subclass = String(f.properties.subclass ?? '');
    const ll = proj.toLonLat(centroid.x, centroid.y);
    const ref = addObject(
      { kind: 'landcover', id: f.id ?? null, cls, subclass, brunnel: null, name: null, layer: 0, widthM: 0, areaM2 },
      ll.lat,
      ll.lon,
    );
    addFlatPolygon(
      bGreen,
      toLocalPoints(outer, proj),
      holes.map((h) => toLocalPoints(h, proj)),
      GROUND_Y.landcover,
      scaleLinear(lin(landcoverColour(cls, subclass)), varyFactor(centroid.x, centroid.y, 17, 0.14)),
      ref,
    );
    // Кандидаты на деревья: лес, парки, газоны, сады
    const isWood = cls === 'wood';
    const isParkGrass = cls === 'grass' && (subclass === 'park' || subclass === 'garden' || subclass === 'recreation_ground' || subclass === 'grassland' || subclass === 'scrub');
    if (areaM2 >= 900 && (isWood || isParkGrass)) {
      let density = 0;
      if (isWood) density = 1 / 170;
      else if (subclass === 'park') density = 1 / 330;
      else if (subclass === 'garden') density = 1 / 260;
      else if (subclass === 'recreation_ground') density = 1 / 380;
      else if (subclass === 'grassland') density = 1 / 480;
      else density = 1 / 420;
      treeCandidates.push({
        outer,
        holes,
        bbox: bboxOf(outer),
        areaM2,
        style: isWood ? 'wood' : 'park',
        density,
        objIndex: ref,
      });
    }
  });

  forEachPolygon(L('park'), 250, (f, outer, holes, _clipped, centroid, areaM2) => {
    const cls = String(f.properties.class ?? 'park');
    // D5: слой `park` в OpenMapTiles содержит не только парки. `protected_area` — это,
    // например, буферная зона ЮНЕСКО «Московский Кремль и Красная площадь», покрывающая
    // весь центр (раньше она заливалась зелёным и засаживалась деревьями поверх Красной
    // площади и Кремля); `historic` — фундаменты/памятники, а не газоны. Не рисуем их
    // как парковую зелень и не сажаем в них деревья; настоящие парки приходят из
    // landcover (grass/park) и park class=park/nature_reserve.
    if (cls === 'protected_area' || cls === 'historic') return;
    const name = String(f.properties['name:ru'] || f.properties.name || '').trim() || null;
    const ll = proj.toLonLat(centroid.x, centroid.y);
    const ref = addObject(
      { kind: 'park', id: f.id ?? null, cls, subclass: '', brunnel: null, name, layer: 0, widthM: 0, areaM2 },
      ll.lat,
      ll.lon,
    );
    addFlatPolygon(
      bGreen,
      toLocalPoints(outer, proj),
      holes.map((h) => toLocalPoints(h, proj)),
      GROUND_Y.park,
      scaleLinear(lin(PARK_COLOUR), varyFactor(centroid.x, centroid.y, 23, 0.12)),
      ref,
    );
    if (areaM2 >= 1500) {
      treeCandidates.push({
        outer,
        holes,
        bbox: bboxOf(outer),
        areaM2,
        style: 'park',
        density: 1 / 420,
        objIndex: ref,
      });
    }
  });

  // Деревья: детерминированная расстановка внутри зелёных полигонов (инстансы).
  // На z<14 не строим — деревья на таком масштабе неразличимы, а тратить время и память не нужно.
  const trees = includeTrees
    ? buildTrees(treeCandidates, shapes, proj, tileHash, GROUND_Y.landcover, GROUND_Y.park)
    : { conifer: emptyTrees(), deciduous: emptyTrees() };

  // -------------------------------------------------------------------------
  // Вода: полигоны + линейные водотоки + имена из water_name
  // -------------------------------------------------------------------------
  const bWater = new MeshBuilder(false);
  const waterShapes: WaterShape[] = [];
  const waterNamePoints: WaterNamePoint[] = [];

  forEachPoint(L('water_name'), (f, px, py) => {
    const p = f.properties;
    const name = String(p['name:ru'] || p.name || p.name_en || '').trim();
    if (name) waterNamePoints.push({ x: px, y: py, name });
  });
  {
    // Линейные объекты water_name — берём середину линии как точку привязки имени
    const wn = L('water_name');
    if (wn) {
      forEachLine(wn, (f, line) => {
        const p = f.properties;
        const name = String(p['name:ru'] || p.name || p.name_en || '').trim();
        if (!name) return;
        const mid = line[Math.floor(line.length / 2)];
        waterNamePoints.push({ x: mid.x, y: mid.y, name });
      });
    }
  }

  forEachPolygon(L('water'), 6, (f, outer, holes, _clipped, centroid, areaM2) => {
    const cls = String(f.properties.class ?? 'water');
    const ll = proj.toLonLat(centroid.x, centroid.y);
    const ref = addObject(
      { kind: 'water', id: f.id ?? null, cls, subclass: '', brunnel: null, name: null, layer: 0, widthM: 0, areaM2 },
      ll.lat,
      ll.lon,
    );
    addFlatPolygon(
      bWater,
      toLocalPoints(outer, proj),
      holes.map((h) => toLocalPoints(h, proj)),
      GROUND_Y.water,
      scaleLinear(lin(waterColour(cls)), varyFactor(centroid.x, centroid.y, 29, 0.08)),
      ref,
    );
    waterShapes.push({ outer, holes, bbox: bboxOf(outer), centroid, objIndex: ref });
  });

  forEachLine(L('waterway'), (f, line) => {
    const p = f.properties;
    if (p.brunnel === 'tunnel') return;
    const cls = String(p.class ?? 'stream');
    const name = String(p['name:ru'] || p.name || p.name_en || '').trim() || null;
    const local = toLocalPoints(line, proj);
    const segs: { a: LocalPoint; b: LocalPoint }[] = [];
    for (let i = 0; i + 1 < local.length; i++) {
      const la = local[i];
      const lb = local[i + 1];
      // грубая обрезка по bbox тайла (для линий достаточно проверить концы)
      const aa = clipSegmentToTile(line[i].x, line[i].y, line[i + 1].x, line[i + 1].y);
      if (!aa) continue;
      if (Math.abs(aa[0] - line[i].x) < 1e-9 && Math.abs(aa[1] - line[i].y) < 1e-9 && Math.abs(aa[2] - line[i + 1].x) < 1e-9 && Math.abs(aa[3] - line[i + 1].y) < 1e-9) {
        segs.push({ a: la, b: lb });
      } else {
        const pa = proj.toLocal(aa[0], aa[1], 0);
        const pb = proj.toLocal(aa[2], aa[3], 0);
        segs.push({ a: { x: pa.x, y: pa.y, z: pa.z }, b: { x: pb.x, y: pb.y, z: pb.z } });
      }
    }
    if (!segs.length) return;
    const midPt = line[Math.floor(line.length / 2)];
    const ll = proj.toLonLat(midPt.x, midPt.y);
    const widthM = waterwayWidthM(cls);
    const ref = addObject(
      { kind: 'waterway', id: f.id ?? null, cls, subclass: '', brunnel: null, name, layer: 0, widthM, areaM2: 0 },
      ll.lat,
      ll.lon,
    );
    const colour = lin(waterwayColour(cls));
    const halfW = widthM / 2;
    for (const s of segs) addRibbon(bWater, s.a, s.b, halfW, halfW * 0.45, GROUND_Y.waterway, colour, ref);
  });

  if (waterNamePoints.length) {
    const maxDist = 140 / mpU;
    for (const ws of waterShapes) {
      let bestName: string | null = null;
      let bestScore = Infinity;
      for (const np of waterNamePoints) {
        const inside = pointInPolygon(np.x, np.y, ws.outer, ws.holes);
        const d = Math.hypot(np.x - ws.centroid.x, np.y - ws.centroid.y);
        const score = inside ? -1 : d;
        if (score < bestScore && (inside || d * mpU < maxDist)) {
          bestScore = score;
          bestName = np.name;
        }
      }
      if (bestName) objects[ws.objIndex].name = bestName;
    }
  }

  // -------------------------------------------------------------------------
  // Транспорт: дороги, разметка, железные дороги
  // -------------------------------------------------------------------------
  const bRoads = new MeshBuilder(false);
  const bMarkings = new MeshBuilder(false);
  const bRail = new MeshBuilder(false);
  const bTramRail = new MeshBuilder(false);
  const bTramCatenary = new MeshBuilder(false);
  const namedObjRefs: NamedObjectRef[] = [];

  interface RoadSeg {
    a: LocalPoint;
    b: LocalPoint;
    halfW: number;
    halfCasing: number;
    /** Ширина тротуара с каждой стороны, м (0 — без тротуара). */
    sidewalkM: number;
    sidewalkColour: Rgb;
    colour: Rgb;
    casing: Rgb;
    yOffset: number;
    rank: number;
    marking: boolean;
    /** D6: тоннельный участок (рисуется темнее, без тротуаров). */
    tunnel: boolean;
    ref: number;
    /** Направленность oneway: 0 — двусторонняя, 1 — a→b, 2 — b→a. */
    onewayFlag: number;
    /** Обрезка тротуаров/разметки у перекрёстка со стороны начала/конца отрезка, м. */
    trimA: number;
    trimB: number;
  }
  interface RoadNode {
    x: number;
    y: number;
    z: number;
    entries: { seg: number; end: 0 | 1 }[];
    refs: Set<number>;
  }
  interface RailSeg {
    a: LocalPoint;
    b: LocalPoint;
    halfW: number;
    yOffset: number;
    tie: boolean;
    ref: number;
    /** Вид пути: 1 — железная дорога, 2 — трамвай, 3 — метро/лёгкое метро/монорельс. */
    kind: number;
  }
  const roadSegs: RoadSeg[] = [];
  const railSegs: RailSeg[] = [];

  const transportLayer = L('transportation');
  if (transportLayer) {
    forEachLine(transportLayer, (f, line) => {
      const p = f.properties;
      const cls = String(p.class ?? '');
      const subclass = String(p.subclass ?? '');
      const service = String(p.service ?? '');
      const brunnelRaw = p.brunnel != null ? String(p.brunnel) : null;
      const layerNum = Number.isFinite(Number(p.layer)) ? Number(p.layer) : 0;
      const indoor = p.indoor === 1 || p.indoor === true;
      if (indoor) return;
      if (cls === 'aerialway') return;
      if (cls === 'path' && subclass === 'platform') return;
      // метро/фуникулёры не относятся к дорожной поверхности; трамвай (transit/tram) — относится
      if (cls === 'transit' && subclass !== 'tram') return;
      if (cls === 'ferry' && brunnelRaw === 'tunnel') return;

      const isRail = cls === 'rail' || (cls === 'transit' && subclass === 'tram');
      const isBridge = brunnelRaw === 'bridge';
      const ramp = p.ramp === 1 || p.ramp === true || brunnelRaw === 'ramp';
      // D6: тоннели показываем (кроме indoor-переходов внутри зданий) — тёмными лентами без тротуаров
      const isTunnel = brunnelRaw === 'tunnel' || p.tunnel === 1 || subclass === 'tunnel';
      if (isRail && isTunnel && subclass !== 'tram') return;
      const lift = isBridge
        ? GROUND_Y.bridgeLift + Math.min(2, Math.max(0, layerNum)) * 0.8
        : ramp
          ? GROUND_Y.rampLift
          : 0;

      // Собираем обрезанные отрезки в локальных координатах.
      // D6: концы на границе тайла продлеваются наружу на 0.8 м — стык соседних тайлов без щели.
      const local = toLocalPoints(line, proj);
      const clippedLocal: { a: LocalPoint; b: LocalPoint }[] = [];
      for (let i = 0; i + 1 < local.length; i++) {
        const aa = clipAndExtendSegment(line[i].x, line[i].y, line[i + 1].x, line[i + 1].y, mpU);
        if (!aa) continue;
        const same =
          Math.abs(aa[0] - line[i].x) < 1e-9 &&
          Math.abs(aa[1] - line[i].y) < 1e-9 &&
          Math.abs(aa[2] - line[i + 1].x) < 1e-9 &&
          Math.abs(aa[3] - line[i + 1].y) < 1e-9;
        if (same) {
          clippedLocal.push({ a: local[i], b: local[i + 1] });
        } else {
          const pa = proj.toLocal(aa[0], aa[1], 0);
          const pb = proj.toLocal(aa[2], aa[3], 0);
          clippedLocal.push({ a: { x: pa.x, y: pa.y, z: pa.z }, b: { x: pb.x, y: pb.y, z: pb.z } });
        }
      }
      if (!clippedLocal.length) return;

      const midPt = line[Math.floor(line.length / 2)];
      const ll = proj.toLonLat(midPt.x, midPt.y);

      if (isRail) {
        const widthM = railWidthM(subclass);
        const ref = addObject(
          {
            kind: 'rail',
            id: f.id ?? null,
            cls: cls === 'transit' ? 'tram' : 'rail',
            subclass,
            brunnel: brunnelRaw,
            name: null,
            layer: layerNum,
            widthM,
            areaM2: 0,
          },
          ll.lat,
          ll.lon,
        );
        namedObjRefs.push({ objIndex: ref, x: midPt.x, y: midPt.y });
        // D6: трамвайные пути идут по проезжей части улиц — поднимаем их выше полотна дорог,
        // чтобы рельсы и контактная сеть были видны поверх асфальта (ж/д остаётся на своём уровне).
        const yOffset =
          subclass === 'tram'
            ? GROUND_Y.roadBase + 9 * GROUND_Y.roadStep + 0.06 + lift + Math.min(2, Math.max(-2, layerNum)) * 0.02
            : GROUND_Y.rail + Math.min(3, Math.max(-2, layerNum)) * 0.03 + lift;
        const railKind =
          subclass === 'tram'
            ? 2
            : subclass === 'subway' || subclass === 'light_rail' || subclass === 'monorail'
              ? 3
              : 1;
        for (const s of clippedLocal) {
          railSegs.push({ a: s.a, b: s.b, halfW: widthM / 2, yOffset, tie: subclass !== 'tram', ref, kind: railKind });
        }
        return;
      }

      const rs = roadStyle(cls, subclass, isTunnel ? null : brunnelRaw, service);
      if (!rs) return;
      const ref = addObject(
        {
          kind: 'road',
          id: f.id ?? null,
          cls,
          subclass,
          brunnel: brunnelRaw,
          name: null,
          layer: layerNum,
          widthM: rs.widthM,
          areaM2: 0,
        },
        ll.lat,
        ll.lon,
      );
      namedObjRefs.push({ objIndex: ref, x: midPt.x, y: midPt.y });
      const yOffset = isTunnel
        ? GROUND_Y.roadBase - 0.22 + rs.rank * 0.008
        : GROUND_Y.roadBase + rs.rank * GROUND_Y.roadStep + lift + Math.min(2, Math.max(-2, layerNum)) * 0.015;
      const colour = isTunnel ? scaleLinear(lin(rs.colour), 0.62) : lin(rs.colour);
      const casing = isTunnel ? scaleLinear(lin(rs.casing), 0.55) : lin(rs.casing);
      const halfW = rs.widthM / 2;
      const halfCasing = halfW + (rs.widthM >= 6 ? 0.75 : 0.45);
      const sidewalkColour = lin(isBridge || lift > 0 ? SIDEWALK_BRIDGE_COLOUR : SIDEWALK_COLOUR);
      const onewayRaw = p.oneway as unknown;
      const onewayFlag =
        onewayRaw === -1 || onewayRaw === '-1'
          ? 2
          : onewayRaw === 1 || onewayRaw === '1' || onewayRaw === true || onewayRaw === 'yes' || onewayRaw === 'true'
            ? 1
            : 0;
      for (const s of clippedLocal) {
        roadSegs.push({
          a: s.a,
          b: s.b,
          halfW,
          halfCasing,
          sidewalkM: isTunnel ? 0 : rs.sidewalkM,
          sidewalkColour,
          colour,
          casing,
          yOffset,
          rank: rs.rank,
          marking: isTunnel ? false : rs.marking,
          tunnel: isTunnel,
          ref,
          onewayFlag,
          trimA: 0,
          trimB: 0,
        });
      }
    });
  }

  // Узлы пересечений: общие вершины отрезков дорог (>= 3 разных объектов).
  // Используются для обрезки тротуаров на «устьях» примыкающих улиц и для «зебр».
  const nodes: RoadNode[] = [];
  {
    const buckets = new Map<string, RoadNode>();
    for (let i = 0; i < roadSegs.length; i++) {
      const s = roadSegs[i];
      if (s.rank < 3) continue;
      if (Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z) < 1.2) continue;
      const add = (p: LocalPoint, end: 0 | 1) => {
        const key = `${Math.round(p.x * 2)}:${Math.round(p.z * 2)}`;
        let n = buckets.get(key);
        if (!n) {
          n = { x: p.x, y: p.y, z: p.z, entries: [], refs: new Set() };
          buckets.set(key, n);
        }
        n.entries.push({ seg: i, end });
        n.refs.add(s.ref);
      };
      add(s.a, 0);
      add(s.b, 1);
    }
    for (const n of buckets.values()) {
      if (n.refs.size >= 3 && n.entries.length >= 3) nodes.push(n);
    }
  }
  // Тротуары не должны пересекать проезжую часть поперечной улицы: обрезаем их у узла
  // на половину ширины самой широкой из пересекающихся улиц (+ небольшой зазор).
  for (const n of nodes) {
    for (const e of n.entries) {
      let maxOther = 0;
      for (const o of n.entries) {
        if (o.seg === e.seg) continue;
        const os = roadSegs[o.seg];
        if (os.halfCasing > maxOther) maxOther = os.halfCasing;
      }
      const trim = maxOther + 0.25;
      const s = roadSegs[e.seg];
      if (e.end === 0) s.trimA = Math.max(s.trimA, trim);
      else s.trimB = Math.max(s.trimB, trim);
    }
  }

  // Тротуары и бордюры вдоль улиц (вне проезжей части, за обводкой-бордюром).
  {
    const curb = lin(CURB_COLOUR);
    for (let i = 0; i < roadSegs.length; i++) {
      const s = roadSegs[i];
      if (s.sidewalkM < 0.35) continue;
      const len = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z);
      if (len < 0.6) continue;
      const t0 = s.trimA > 0 ? s.trimA : -0.25;
      const t1 = s.trimB > 0 ? len - s.trimB : len + 0.25;
      if (t1 - t0 < 1.0) continue;
      const inner = s.halfCasing - 0.02;
      const curbW = 0.22;
      const swInner = inner + curbW;
      const swOuter = swInner + s.sidewalkM;
      // Микросдвиг по высоте между отрезками, чтобы перекрытия тротуаров на поворотах
      // и перекрёстках не мерцали (разница долей миллиметра незаметна).
      const jitter = ((i % 7) - 3) * 0.0012;
      const yCurb = s.yOffset - 0.012 + jitter;
      const ySw = s.yOffset - 0.03 + jitter;
      for (const side of [1, -1]) {
        const a0 = side * inner;
        const a1 = side * swInner;
        const b1 = side * swOuter;
        addLateralRibbon(bRoads, s.a, s.b, Math.min(a0, a1), Math.max(a0, a1), t0, t1, yCurb, curb, s.ref);
        addLateralRibbon(bRoads, s.a, s.b, Math.min(a1, b1), Math.max(a1, b1), t0, t1, ySw, s.sidewalkColour, s.ref);
      }
    }
  }

  // Дороги: порядок отрисовки — по возрастанию ранга; сначала обводки, затем полотна.
  const emitRank = (rank: number) => {
    for (const s of roadSegs) {
      if (s.rank !== rank) continue;
      addRibbon(bRoads, s.a, s.b, s.halfCasing, s.halfCasing * 0.45, s.yOffset - 0.05, s.casing, s.ref);
    }
    for (const s of roadSegs) {
      if (s.rank !== rank) continue;
      addRibbon(bRoads, s.a, s.b, s.halfW, s.halfW * 0.4, s.yOffset, s.colour, s.ref);
    }
  };
  const ranks = [...new Set(roadSegs.map((s) => s.rank))].sort((a, b) => a - b);
  for (const r of ranks) emitRank(r);

  // Дорожная разметка (отдельный меш, виден вблизи/на средней дистанции):
  // осевые прерывистые линии, краевые линии вдоль бордюра и «зебры» на перекрёстках.
  {
    const markColour = lin('#f4efdf');
    const dash = 3.0;
    const period = 7.6;
    for (const s of roadSegs) {
      if (!s.marking) continue;
      const dx = s.b.x - s.a.x;
      const dz = s.b.z - s.a.z;
      const len = Math.hypot(dx, dz);
      if (len < 3.2) continue;
      const ux = dx / len;
      const uz = dz / len;
      const tStart = Math.max(1.4, s.trimA + 0.5);
      const tEnd = Math.min(len - 0.3, len - s.trimB - 0.5);
      for (let s0 = tStart; s0 + dash <= tEnd; s0 += period) {
        if (s0 < s.trimA || s0 + dash > len - s.trimB) continue;
        const a: LocalPoint = {
          x: s.a.x + ux * s0,
          y: s.a.y + (s.b.y - s.a.y) * (s0 / len),
          z: s.a.z + uz * s0,
        };
        const b: LocalPoint = {
          x: s.a.x + ux * (s0 + dash),
          y: s.a.y + (s.b.y - s.a.y) * ((s0 + dash) / len),
          z: s.a.z + uz * (s0 + dash),
        };
        addRibbon(bMarkings, a, b, 0.11, 0, s.yOffset + 0.045, markColour, s.ref);
      }
      // Краевые линии вдоль бордюра (для улиц шириной от ~9 м и длиной от 8 м)
      if (len >= 8 && s.halfW >= 4.5 && tEnd - tStart > 2) {
        const edgeD = s.halfW - 0.38;
        for (const side of [1, -1]) {
          addLateralRibbon(
            bMarkings,
            s.a,
            s.b,
            side * edgeD - 0.06,
            side * edgeD + 0.06,
            tStart,
            tEnd,
            s.yOffset + 0.045,
            markColour,
            s.ref,
          );
        }
      }
    }
    // D6: стрелки направления на односторонних улицах (из свойства oneway OpenMapTiles)
    for (const s of roadSegs) {
      if (s.onewayFlag === 0 || s.rank < 4 || s.tunnel) continue;
      const dx = s.b.x - s.a.x;
      const dz = s.b.z - s.a.z;
      const len = Math.hypot(dx, dz);
      if (len < 14) continue;
      const ux = dx / len;
      const uz = dz / len;
      const sign = s.onewayFlag === 1 ? 1 : -1;
      const tx = ux * sign;
      const tz = uz * sign;
      const px = -tz;
      const pz = tx;
      const tStart = s.trimA + 7;
      const tEnd = len - s.trimB - 6;
      if (tEnd - tStart < 6) continue;
      for (let t = tStart + 6; t <= tEnd; t += 26) {
        const bx = s.a.x + ux * t;
        const bz = s.a.z + uz * t;
        const by = s.a.y + (s.b.y - s.a.y) * (t / len) + s.yOffset + 0.055;
        const tip: LocalPoint = { x: bx + tx * 1.5, y: by, z: bz + tz * 1.5 };
        const b1: LocalPoint = { x: bx - tx * 0.1 + px * 0.52, y: by, z: bz - tz * 0.1 + pz * 0.52 };
        const b2: LocalPoint = { x: bx - tx * 0.1 - px * 0.52, y: by, z: bz - tz * 0.1 - pz * 0.52 };
        addFlatTri(bMarkings, tip, b1, b2, markColour, s.ref);
        const s0a: LocalPoint = { x: bx - tx * 1.5 + px * 0.2, y: by, z: bz - tz * 1.5 + pz * 0.2 };
        const s0b: LocalPoint = { x: bx - tx * 1.5 - px * 0.2, y: by, z: bz - tz * 1.5 - pz * 0.2 };
        const s1a: LocalPoint = { x: bx - tx * 0.1 + px * 0.2, y: by, z: bz - tz * 0.1 + pz * 0.2 };
        const s1b: LocalPoint = { x: bx - tx * 0.1 - px * 0.2, y: by, z: bz - tz * 0.1 - pz * 0.2 };
        addFlatTri(bMarkings, s0a, s1a, s1b, markColour, s.ref);
        addFlatTri(bMarkings, s0a, s1b, s0b, markColour, s.ref);
      }
    }

    // Пешеходные переходы: полосы поперёк каждой «ноги» перекрёстка (шириной полосы 3 м).
    const zebraLen = 3.0;
    for (const n of nodes) {
      for (const e of n.entries) {
        const s = roadSegs[e.seg];
        if (s.rank < 4 || s.halfW < 3.2) continue;
        const len = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z);
        const trim = e.end === 0 ? s.trimA : s.trimB;
        const start = trim + 0.9;
        if (len - s.trimA - s.trimB < start + zebraLen + 2.0) continue;
        const t0 = e.end === 0 ? start : len - start - zebraLen;
        const t1 = t0 + zebraLen;
        if (t0 < 0.4 || t1 > len - 0.4) continue;
        const usable = s.halfW - 0.55;
        if (usable < 0.9) continue;
        const stripeW = 0.44;
        const pitch = 0.92;
        const count = Math.max(1, Math.floor((usable * 2 - stripeW) / pitch) + 1);
        const total = (count - 1) * pitch + stripeW;
        const first = -total / 2 + stripeW / 2;
        for (let k = 0; k < count; k++) {
          const d = first + k * pitch;
          addLateralRibbon(bMarkings, s.a, s.b, d - stripeW / 2, d + stripeW / 2, t0, t1, s.yOffset + 0.058, markColour, s.ref);
        }
      }
    }
  }

  // Остановки общественного транспорта: ориентация вдоль ближайшей улицы,
  // входом (локальный +Z) к проезжей части.
  if (stops.length) {
    for (const st of stops) {
      let best = Infinity;
      let bd: { ux: number; uz: number; nx: number; nz: number; ax: number; az: number } | null = null;
      for (const s of roadSegs) {
        if (s.rank < 3) continue;
        const dx = s.b.x - s.a.x;
        const dz = s.b.z - s.a.z;
        const l2 = dx * dx + dz * dz;
        if (l2 < 0.04) continue;
        const t = Math.max(0, Math.min(1, ((st.x - s.a.x) * dx + (st.z - s.a.z) * dz) / l2));
        const px = s.a.x + dx * t;
        const pz = s.a.z + dz * t;
        const d2 = (st.x - px) * (st.x - px) + (st.z - pz) * (st.z - pz);
        if (d2 < best && d2 <= 45 * 45) {
          best = d2;
          const l = Math.sqrt(l2);
          const ux = dx / l;
          const uz = dz / l;
          bd = { ux, uz, nx: -uz, nz: ux, ax: s.a.x, az: s.a.z };
        }
      }
      if (bd) {
        let yaw = Math.atan2(-bd.uz, bd.ux);
        const cross = bd.nx * (st.x - bd.ax) + bd.nz * (st.z - bd.az);
        if (cross > 0) yaw += Math.PI;
        st.yaw = yaw;
      } else {
        st.yaw = (hash32(Math.round(st.x * 10), Math.round(st.z * 10), 71) % 628) / 100;
      }
    }
  }

  // Железные дороги и трамвайные пути (D6: раздельные меши — переключатели «Железные дороги» и «Трамвайные пути»).
  // Ж/д: обводка/балласт, полотно, светлая середина; трамвай: тёмное основание + два рельса + контактный провод.
  const tramPolesArr: { xs: number[]; ys: number[]; zs: number[]; yaws: number[] } = { xs: [], ys: [], zs: [], yaws: [] };
  {
    const railCol = lin(RAIL_COLOUR);
    const railCas = lin(RAIL_CASING);
    const railTie = lin(RAIL_TIE_COLOUR);
    const tramBedCol = lin('#565a5e');
    const tramWireCol = lin('#2f3234');
    const railOnly = railSegs.filter((s) => s.kind !== 2);
    const tramOnly = railSegs.filter((s) => s.kind === 2);
    for (const s of railOnly) addRibbon(bRail, s.a, s.b, s.halfW + 0.65, s.halfW * 0.4, s.yOffset - 0.04, railCas, s.ref);
    for (const s of railOnly) addRibbon(bRail, s.a, s.b, s.halfW, s.halfW * 0.4, s.yOffset, railCol, s.ref);
    for (const s of railOnly) {
      if (!s.tie) continue;
      addRibbon(bRail, s.a, s.b, 0.4, 0, s.yOffset + 0.035, railTie, s.ref);
    }
    for (const s of tramOnly) {
      const len = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z);
      const dx = (s.b.x - s.a.x) / (len || 1);
      const dz = (s.b.z - s.a.z) / (len || 1);
      const nx = -dz;
      const nz = dx;
      // основание трамвайной линии (чуть шире колеи)
      addRibbon(bTramRail, s.a, s.b, s.halfW + 0.18, (s.halfW + 0.18) * 0.35, s.yOffset - 0.03, tramBedCol, s.ref);
      // два рельса на колее 1.52 м
      for (const side of [1, -1]) {
        const d = side * 0.76;
        const p1: LocalPoint = { x: s.a.x + nx * d - 0.07 * dx, y: s.a.y + s.yOffset, z: s.a.z + nz * d - 0.07 * dz };
        const p2: LocalPoint = { x: s.a.x + nx * d + 0.07 * dx, y: s.a.y + s.yOffset, z: s.a.z + nz * d + 0.07 * dz };
        const p3: LocalPoint = { x: s.b.x + nx * d + 0.07 * dx, y: s.b.y + s.yOffset, z: s.b.z + nz * d + 0.07 * dz };
        const p4: LocalPoint = { x: s.b.x + nx * d - 0.07 * dx, y: s.b.y + s.yOffset, z: s.b.z + nz * d - 0.07 * dz };
        addFlatTri(bTramRail, p1, p2, p3, railCol, s.ref);
        addFlatTri(bTramRail, p1, p3, p4, railCol, s.ref);
      }
      // контактный провод над путём (на высоте пантографа модели трамвая)
      addRibbon(bTramCatenary, s.a, s.b, 0.055, 0, s.yOffset + 3.88, tramWireCol, s.ref);
      // опоры контактной сети (шаг ~38 м, чередование сторон)
      if (len >= 8) {
        const step = 38;
        const off = 6 + (hash32(Math.round(s.a.x * 3), Math.round(s.a.z * 3), 311) % 16);
        let k = 0;
        for (let t = off; t <= len - 4 && tramPolesArr.xs.length < 90; t += step, k++) {
          const side = (hash32(s.ref, k, 313) & 1) === 0 ? 1 : -1;
          const lat = s.halfW + 1.15;
          const px = s.a.x + dx * t + nx * lat * side;
          const pz = s.a.z + dz * t + nz * lat * side;
          const py = s.a.y + (s.b.y - s.a.y) * (t / len) + s.yOffset - 0.02;
          tramPolesArr.xs.push(px);
          tramPolesArr.ys.push(py);
          tramPolesArr.zs.push(pz);
          tramPolesArr.yaws.push(Math.atan2(side * dz, -side * dx));
        }
      }
    }
  }
  const tramPoles: CityLampInstances = (() => {
    const count = tramPolesArr.xs.length;
    const xyz = new Float32Array(count * 3);
    const yaw = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      xyz[i * 3] = tramPolesArr.xs[i];
      xyz[i * 3 + 1] = tramPolesArr.ys[i];
      xyz[i * 3 + 2] = tramPolesArr.zs[i];
      yaw[i] = tramPolesArr.yaws[i];
    }
    return { count, xyz, yaw };
  })();

  // Имена дорог/ж/д по ближайшему именованному отрезку transportation_name
  if (namedSegments.length && namedObjRefs.length) {
    const maxDist = 45 / mpU;
    for (const r of namedObjRefs) {
      const near = nearestNamedSegment(r.x, r.y, maxDist);
      if (near) objects[r.objIndex].name = near.name;
    }
  }

  // Уличные фонари: вдоль улиц от minor и выше, с чередованием сторон.
  const lamps: CityLampInstances = (() => {
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const yaws: number[] = [];
    const MAX_LAMPS = 160;
    const SPACING = 36;
    for (let i = 0; i < roadSegs.length && xs.length < MAX_LAMPS; i++) {
      const s = roadSegs[i];
      if (s.rank < 4) continue;
      const dx = s.b.x - s.a.x;
      const dz = s.b.z - s.a.z;
      const len = Math.hypot(dx, dz);
      if (len < 12) continue;
      const ux = dx / len;
      const uz = dz / len;
      const nx = -uz;
      const nz = ux;
      const lat = s.halfCasing + (s.sidewalkM >= 0.7 ? 0.5 : 0.34);
      const tStart = Math.max(s.trimA, 4);
      const tEnd = len - Math.max(s.trimB, 4);
      if (tEnd - tStart < 8) continue;
      const offset = 4 + (hash32(Math.round(s.a.x), Math.round(s.a.z), 131) % 14);
      let k = 0;
      for (let t = tStart + offset; t <= tEnd && xs.length < MAX_LAMPS; t += SPACING, k++) {
        const side = (hash32(i, k, 137) & 1) === 0 ? 1 : -1;
        const px = s.a.x + ux * t + nx * lat * side;
        const pz = s.a.z + uz * t + nz * lat * side;
        const py = s.a.y + (s.b.y - s.a.y) * (t / len) + s.yOffset - 0.02;
        xs.push(px);
        ys.push(py);
        zs.push(pz);
        // Локальный +Z кронштейна — к проезжей части (−side·n)
        yaws.push(Math.atan2(side * uz, -side * ux));
      }
    }
    const count = xs.length;
    const xyz = new Float32Array(count * 3);
    const yaw = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      xyz[i * 3] = xs[i];
      xyz[i * 3 + 1] = ys[i];
      xyz[i * 3 + 2] = zs[i];
      yaw[i] = yaws[i];
    }
    return { count, xyz, yaw };
  })();

  // Дорожная сеть для LivingCity (топология без геометрии отрисовки).
  const roadNetwork: CityRoadNetwork = (() => {
    const segCount = roadSegs.length;
    const segments = new Float32Array(segCount * 8);
    const segmentRef = new Uint32Array(segCount);
    const segmentFlags = new Uint8Array(segCount);
    for (let i = 0; i < segCount; i++) {
      const s = roadSegs[i];
      const o = i * 8;
      segments[o] = s.a.x;
      segments[o + 1] = s.a.y + s.yOffset;
      segments[o + 2] = s.a.z;
      segments[o + 3] = s.b.x;
      segments[o + 4] = s.b.y + s.yOffset;
      segments[o + 5] = s.b.z;
      segments[o + 6] = s.halfW;
      segments[o + 7] = s.rank;
      segmentRef[i] = s.ref;
      segmentFlags[i] = s.onewayFlag;
    }
    const nodesArr = new Float32Array(nodes.length * 3);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      nodesArr[i * 3] = n.x;
      nodesArr[i * 3 + 1] = n.y + GROUND_Y.roadBase + 0.2;
      nodesArr[i * 3 + 2] = n.z;
    }
    const railArr = new Float32Array(railSegs.length * 7);
    const railKinds = new Uint8Array(railSegs.length);
    const railRef = new Uint32Array(railSegs.length);
    for (let i = 0; i < railSegs.length; i++) {
      const r = railSegs[i];
      const o = i * 7;
      railArr[o] = r.a.x;
      railArr[o + 1] = r.a.y + r.yOffset;
      railArr[o + 2] = r.a.z;
      railArr[o + 3] = r.b.x;
      railArr[o + 4] = r.b.y + r.yOffset;
      railArr[o + 5] = r.b.z;
      railArr[o + 6] = r.halfW;
      railKinds[i] = r.kind;
      railRef[i] = r.ref;
    }
    return {
      segmentCount: segCount,
      segments,
      segmentRef,
      segmentFlags,
      nodeCount: nodes.length,
      nodes: nodesArr,
      railSegmentCount: railSegs.length,
      railSegments: railArr,
      railKinds,
      railRef,
    };
  })();

  const payload: TilePayload = {
    key,
    z,
    x,
    y,
    decodeMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    bytes: buffer.byteLength,
    buildings,
    ringPool: decodedB.ringPool,
    objects,
    trees,
    lod0: decodedB.lod0,
    lod1: decodedB.lod1,
    roads: bRoads.finish(),
    markings: bMarkings.finish(),
    rail: bRail.finish(),
    tramRail: bTramRail.finish(),
    tramCatenary: bTramCatenary.finish(),
    tramPoles,
    water: bWater.finish(),
    green: bGreen.finish(),
    landuse: bLanduse.finish(),
    stops,
    pois,
    streetLabels,
    addressPoints,
    lamps,
    roadNetwork,
    featureCounts,
    lod1Included: includeLod1,
  };
  void greenObjects;
  return payload;
}

// ---------------------------------------------------------------------------
// Деревья (инстансы)
// ---------------------------------------------------------------------------

function buildTrees(
  candidates: TreeCandidate[],
  buildingShapes: RawBuildingShape[],
  proj: TileProjector,
  tileHash: number,
  yLandcover: number,
  yPark: number,
): { conifer: TreeInstances; deciduous: TreeInstances } {
  const CONIFER_CAP = 170;
  const DECIDUOUS_CAP = 170;
  const conifer = { xyz: [] as number[], scale: [] as number[], yaw: [] as number[], obj: [] as number[] };
  const deciduous = { xyz: [] as number[], scale: [] as number[], yaw: [] as number[], obj: [] as number[] };
  if (!candidates.length) {
    return {
      conifer: { count: 0, xyz: new Float32Array(0), scale: new Float32Array(0), yaw: new Float32Array(0), objIndex: new Uint32Array(0) },
      deciduous: { count: 0, xyz: new Float32Array(0), scale: new Float32Array(0), yaw: new Float32Array(0), objIndex: new Uint32Array(0) },
    };
  }
  // Желаемое число деревьев по кандидатам
  const desired = candidates.map((c) => Math.min(64, Math.max(1, Math.round(c.areaM2 * c.density))));
  let sumCon = 0;
  let sumDec = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const conShare = c.style === 'wood' ? 0.62 : 0.06;
    sumCon += desired[i] * conShare;
    sumDec += desired[i] * (1 - conShare);
  }
  const kCon = sumCon > CONIFER_CAP ? CONIFER_CAP / sumCon : 1;
  const kDec = sumDec > DECIDUOUS_CAP ? DECIDUOUS_CAP / sumDec : 1;

  const insideBuilding = (px: number, py: number): boolean => {
    for (const s of buildingShapes) {
      if (px < s.bbox[0] || px > s.bbox[2] || py < s.bbox[1] || py > s.bbox[3]) continue;
      if (pointInPolygon(px, py, s.outer, s.holes)) return true;
    }
    return false;
  };

  for (let ci = 0; ci < candidates.length; ci++) {
    const c = candidates[ci];
    const total = desired[ci];
    const conShare = c.style === 'wood' ? 0.62 : 0.06;
    const wantCon = Math.round(total * conShare * kCon);
    const wantDec = Math.round(total * (1 - conShare) * kDec);
    const totalWant = wantCon + wantDec;
    if (totalWant <= 0) continue;
    const rng = mulberry32(hash32(c.objIndex + 1, tileHash, 77));
    const yAdd = c.style === 'park' ? yPark : yLandcover;
    const [minX, minY, maxX, maxY] = c.bbox;
    let placed = 0;
    let guard = 0;
    while (placed < totalWant && guard < totalWant * 16) {
      guard++;
      const px = minX + rng() * (maxX - minX);
      const py = minY + rng() * (maxY - minY);
      if (px < 0 || px > TILE_EXTENT || py < 0 || py > TILE_EXTENT) continue;
      if (!pointInRing(px, py, c.outer)) continue;
      let inHole = false;
      for (const h of c.holes) {
        if (pointInRing(px, py, h)) {
          inHole = true;
          break;
        }
      }
      if (inHole) continue;
      if (insideBuilding(px, py)) continue;
      const lp = proj.toLocal(px, py, 0);
      const scale = 0.72 + rng() * 0.7;
      const yaw = rng() * Math.PI * 2;
      const isCon = placed < wantCon;
      const bucket = isCon ? conifer : deciduous;
      bucket.xyz.push(lp.x, lp.y + yAdd, lp.z);
      bucket.scale.push(scale);
      bucket.yaw.push(yaw);
      bucket.obj.push(c.objIndex);
      placed++;
    }
  }

  const pack = (src: { xyz: number[]; scale: number[]; yaw: number[]; obj: number[] }): TreeInstances => ({
    count: src.scale.length,
    xyz: new Float32Array(src.xyz),
    scale: new Float32Array(src.scale),
    yaw: new Float32Array(src.yaw),
    objIndex: new Uint32Array(src.obj),
  });
  return { conifer: pack(conifer), deciduous: pack(deciduous) };
}

// ---------------------------------------------------------------------------
// Сбор transferables
// ---------------------------------------------------------------------------

export function collectPayloadTransferables(payload: TilePayload, out: ArrayBuffer[]): void {
  const addMesh = (m: MeshBuffers | null) => collectMeshTransfer(m, out);
  addMesh(payload.lod0);
  addMesh(payload.lod1);
  addMesh(payload.roads);
  addMesh(payload.markings);
  addMesh(payload.rail);
  addMesh(payload.tramRail);
  addMesh(payload.tramCatenary);
  addMesh(payload.water);
  addMesh(payload.green);
  addMesh(payload.landuse);
  const addTrees = (t: TreeInstances) => {
    out.push(t.xyz.buffer as ArrayBuffer, t.scale.buffer as ArrayBuffer, t.yaw.buffer as ArrayBuffer, t.objIndex.buffer as ArrayBuffer);
  };
  addTrees(payload.trees.conifer);
  addTrees(payload.trees.deciduous);
  out.push(payload.ringPool.buffer as ArrayBuffer);
  out.push(payload.lamps.xyz.buffer as ArrayBuffer, payload.lamps.yaw.buffer as ArrayBuffer);
  out.push(payload.tramPoles.xyz.buffer as ArrayBuffer, payload.tramPoles.yaw.buffer as ArrayBuffer);
  out.push(
    payload.roadNetwork.segments.buffer as ArrayBuffer,
    payload.roadNetwork.segmentRef.buffer as ArrayBuffer,
    payload.roadNetwork.segmentFlags.buffer as ArrayBuffer,
    payload.roadNetwork.nodes.buffer as ArrayBuffer,
    payload.roadNetwork.railSegments.buffer as ArrayBuffer,
    payload.roadNetwork.railKinds.buffer as ArrayBuffer,
    payload.roadNetwork.railRef.buffer as ArrayBuffer,
  );
  // Дедупликация буферов (на случай переиспользования)
  const unique = new Set<ArrayBuffer>();
  const result: ArrayBuffer[] = [];
  for (const b of out) {
    if (!unique.has(b)) {
      unique.add(b);
      result.push(b);
    }
  }
  out.length = 0;
  out.push(...result);
}

export type { BuildingInfo, CityObjectInfo, CityObjectKind };
