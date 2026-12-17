/**
 * Декодирование и построение геометрии зданий из слоя `building` OpenMapTiles:
 *  - LOD0 (дальний): упрощённые призмы;
 *  - LOD1 (средний): полные стены (с внутренними дворами), цоколь, варианты крыш,
 *    ступенчатые ярусы, building:part (render_min_height > 0);
 *  - компактные описания для LOD2 (окна/балконы/входы/парапеты) — генерируются
 *    лениво на главном потоке.
 *
 * Реальные данные тайла: контур, render_height, render_min_height, colour, hide_3d.
 * Форма крыши, стиль, цоколь, этажность — процедурные (детерминированные по fid).
 */
import {
  MeshBuilder,
  clipRingToTile,
  ensureWinding,
  isConvexRing,
  pointInPolygon,
  pointInRing,
  polygonArea2D,
  ringCentroid,
  ringTouchesOutside,
  simplifyClosedRing,
  triangulatePolygon,
  type FacadeTri,
  type LocalPoint,
  type Pt,
  type TileProjector,
} from './geometry';
import {
  FALLBACK_WALLS,
  ROOF_COLOURS_FLAT,
  ROOF_COLOURS_PITCHED,
  chooseRoofForm,
  chooseStyle,
  cssToLinear,
  hash32,
  mixLinear,
  parseOsmColour,
  roofRiseFor,
  scaleLinear,
  styleIdOf,
  type Rgb,
} from './palette';
import type { BuildingInfo, MeshBuffers, RoofForm } from './types';
import { institutionForClasses } from './poiCategories';

/** POI из MVT (точка внутри контура) — подсказка функции здания для стиля и LOD2. */
export interface RawPoiPoint {
  x: number;
  y: number;
  cls: string;
  sub: string;
  name: string;
}

export interface RawBuildingFeature {
  id: number | undefined;
  props: Record<string, unknown>;
  rings: Pt[][];
}

export interface RawBuildingShape {
  /** Обрезанное внешнее кольцо (координаты тайла). */
  outer: Pt[];
  holes: Pt[][];
  bbox: [number, number, number, number];
  centroid: Pt;
}

export interface DecodedBuildingsResult {
  buildings: BuildingInfo[];
  ringPool: Float32Array;
  lod0: MeshBuffers | null;
  lod1: MeshBuffers | null;
  shapes: RawBuildingShape[];
}

const linCache = new Map<string, Rgb>();
function cssLin(css: string): Rgb {
  let c = linCache.get(css);
  if (!c) {
    c = cssToLinear(css);
    linCache.set(css, c);
  }
  return c;
}

function bboxOfRing(ring: Pt[]): [number, number, number, number] {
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

export interface WallFacadeInfo {
  style: number;
  seed: number;
}

/** Стены по кольцу (внешнему — положительная ориентация, дырам — отрицательная). */
function addWalls(
  b: MeshBuilder,
  ring: LocalPoint[],
  yBottomRel: number,
  yTopRel: number,
  wallColour: Rgb,
  plinthH: number,
  plinthColour: Rgb,
  ref: number,
  tintSeed: number,
  tintBase: number,
  tintAmp: number,
  facade?: WallFacadeInfo | null,
): void {
  const n = ring.length;
  if (n < 3 || yTopRel - yBottomRel < 0.05) return;
  const fac = (ua: number, va: number, ub: number, vb: number, uc: number, vc: number): FacadeTri | null =>
    facade && facade.style > 0
      ? { ua, ub, uc, va, vb, vc, style: facade.style, seed: facade.seed }
      : null;
  for (let i = 0; i < n; i++) {
    const A = ring[i];
    const B = ring[(i + 1) % n];
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.08) continue;
    const t = tintBase + (((hash32(tintSeed, i, 7) & 1023) / 1023) - 0.5) * 2 * tintAmp;
    const col = scaleLinear(wallColour, t);
    const aBot = { x: A.x, y: A.y + yBottomRel, z: A.z };
    const bBot = { x: B.x, y: B.y + yBottomRel, z: B.z };
    if (plinthH > 0.05 && plinthH < yTopRel - yBottomRel - 0.1) {
      const aMid = { x: A.x, y: A.y + yBottomRel + plinthH, z: A.z };
      const bMid = { x: B.x, y: B.y + yBottomRel + plinthH, z: B.z };
      const aTop = { x: A.x, y: A.y + yTopRel, z: A.z };
      const bTop = { x: B.x, y: B.y + yTopRel, z: B.z };
      const vMid = yBottomRel + plinthH;
      // plinth (нижняя полоса, темнее)
      const pc = scaleLinear(plinthColour, t * 0.97);
      b.addTriangle(aBot, bMid, bBot, pc, ref, null, fac(0, yBottomRel, len, vMid, len, yBottomRel));
      b.addTriangle(aBot, aMid, bMid, pc, ref, null, fac(0, yBottomRel, 0, vMid, len, vMid));
      b.addTriangle(aMid, bTop, bMid, col, ref, null, fac(0, vMid, len, yTopRel, len, vMid));
      b.addTriangle(aMid, aTop, bTop, col, ref, null, fac(0, vMid, 0, yTopRel, len, yTopRel));
    } else {
      const aTop = { x: A.x, y: A.y + yTopRel, z: A.z };
      const bTop = { x: B.x, y: B.y + yTopRel, z: B.z };
      b.addTriangle(aBot, bTop, bBot, col, ref, null, fac(0, yBottomRel, len, yTopRel, len, yBottomRel));
      b.addTriangle(aBot, aTop, bTop, col, ref, null, fac(0, yBottomRel, 0, yTopRel, len, yTopRel));
    }
  }
}

/** Горизонтальная крыша (триангуляция с дырами) на высоте yRoofRel. */
function addFlatRoof(
  b: MeshBuilder,
  outer: LocalPoint[],
  holes: LocalPoint[][],
  yRoofRel: number,
  roofColour: Rgb,
  ref: number,
): void {
  const data: number[] = [];
  for (const p of outer) data.push(p.x, p.z);
  const holeIdx: number[] = [];
  for (const h of holes) {
    if (h.length < 3) continue;
    holeIdx.push(data.length / 2);
    for (const p of h) data.push(p.x, p.z);
  }
  let tris: number[];
  if (holeIdx.length) {
    // triangulatePolygon ожидает flat внешнее кольцо и отдельные дыры
    tris = triangulatePolygon(
      outer.flatMap((p) => [p.x, p.z]),
      holes.filter((h) => h.length >= 3).map((h) => h.flatMap((p) => [p.x, p.z])),
    );
  } else {
    tris = triangulatePolygon(data);
  }
  // Восстанавливаем массив вершин в порядке triangulatePolygon (outer + holes)
  const verts: LocalPoint[] = [...outer];
  for (const h of holes) {
    if (h.length >= 3) verts.push(...h);
  }
  const yAvg = outer.length ? outer[0].y : 0;
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const a = verts[tris[i]];
    const bb = verts[tris[i + 1]];
    const c = verts[tris[i + 2]];
    if (!a || !bb || !c) continue;
    const pa = { x: a.x, y: a.y + yRoofRel, z: a.z };
    const pb = { x: bb.x, y: bb.y + yRoofRel, z: bb.z };
    const pc = { x: c.x, y: c.y + yRoofRel, z: c.z };
    void yAvg;
    b.addTriangle(pa, pb, pc, roofColour, ref);
  }
}

/** Скатная крыша (gable/hip) для выпуклого контура без дыр. */
function addPitchedRoof(
  b: MeshBuilder,
  ring: LocalPoint[],
  eaveRel: number,
  rise: number,
  form: 'gable' | 'hip',
  roofColour: Rgb,
  ref: number,
  cx: number,
  cz: number,
): void {
  const n = ring.length;
  if (n < 3 || rise < 0.2) return;
  // Главная ось контура (PCA)
  let mx = 0;
  let mz = 0;
  for (const p of ring) {
    mx += p.x;
    mz += p.z;
  }
  mx /= n;
  mz /= n;
  let sxx = 0;
  let sxz = 0;
  let szz = 0;
  for (const p of ring) {
    const dx = p.x - mx;
    const dz = p.z - mz;
    sxx += dx * dx;
    sxz += dx * dz;
    szz += dz * dz;
  }
  const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const ax = Math.cos(theta);
  const az = Math.sin(theta);
  // Перпендикулярная ось
  const bx = -az;
  const bz = ax;
  let tMin = Infinity;
  let tMax = -Infinity;
  let wMin = Infinity;
  let wMax = -Infinity;
  for (const p of ring) {
    const t = (p.x - mx) * ax + (p.z - mz) * az;
    const w = (p.x - mx) * bx + (p.z - mz) * bz;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    if (w < wMin) wMin = w;
    if (w > wMax) wMax = w;
  }
  const halfWidth = (wMax - wMin) / 2;
  const wMid = (wMin + wMax) / 2;
  // Точка на оси на расстоянии t от центра проекции
  const axisPoint = (t: number) => ({ x: mx + ax * t + bx * wMid, z: mz + az * t + bz * wMid });
  const yEave = ring[0].y + eaveRel;
  const yRidge = ring[0].y + eaveRel + rise;
  const inset = form === 'hip' ? Math.min(halfWidth * 0.92, (tMax - tMin) * 0.42) : 0;
  const tR0 = tMin + inset;
  const tR1 = tMax - inset;
  const pyr = tR1 - tR0 < Math.max(0.3, (tMax - tMin) * 0.06);

  const project = (p: LocalPoint) => (p.x - mx) * ax + (p.z - mz) * az;
  const ridgePoint = (t: number): LocalPoint => {
    if (pyr) {
      const pt = axisPoint((tMin + tMax) / 2);
      return { x: pt.x, y: yRidge, z: pt.z };
    }
    const tc = Math.max(tR0, Math.min(tR1, t));
    const pt = axisPoint(tc);
    return { x: pt.x, y: yRidge, z: pt.z };
  };

  const addRoofTri = (p: LocalPoint, q: LocalPoint, r: LocalPoint) => {
    const ux = q.x - p.x;
    const uy = q.y - p.y;
    const uz = q.z - p.z;
    const vx = r.x - p.x;
    const vy = r.y - p.y;
    const vz = r.z - p.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const areaLen = Math.hypot(nx, ny, nz);
    if (areaLen < 1e-4) return;
    if (Math.abs(ny) > areaLen * 0.08) {
      if (ny < 0) b.addTriangle(p, r, q, roofColour, ref);
      else b.addTriangle(p, q, r, roofColour, ref);
    } else {
      // вертикальный фронтон: наружу — от центра контура
      const gx = (p.x + q.x + r.x) / 3 - cx;
      const gz = (p.z + q.z + r.z) / 3 - cz;
      if (nx * gx + nz * gz >= 0) b.addTriangle(p, q, r, roofColour, ref);
      else b.addTriangle(p, r, q, roofColour, ref);
    }
  };

  for (let i = 0; i < n; i++) {
    const A = ring[i];
    const B = ring[(i + 1) % n];
    const pa: LocalPoint = { x: A.x, y: yEave, z: A.z };
    const pb: LocalPoint = { x: B.x, y: yEave, z: B.z };
    const ra = ridgePoint(project(A));
    const rb = ridgePoint(project(B));
    // Вырожденные случаи
    if (pyr) {
      addRoofTri(pa, pb, ra);
      continue;
    }
    if (Math.abs(ra.x - rb.x) < 1e-4 && Math.abs(ra.z - rb.z) < 1e-4) {
      addRoofTri(pa, pb, ra);
    } else {
      // четырёхугольник pa, pb, rb, ra (диагональ pb-ra)
      addRoofTri(pa, pb, rb);
      addRoofTri(pa, rb, ra);
    }
  }
}

function scaleRing(ring: LocalPoint[], cx: number, cz: number, s: number): LocalPoint[] {
  return ring.map((p) => ({ x: cx + (p.x - cx) * s, y: p.y, z: cz + (p.z - cz) * s }));
}

function toLocalXZ(pt: Pt, proj: TileProjector, groundY: number): { x: number; y: number; z: number } {
  const lp = proj.toLocal(pt.x, pt.y, 0);
  return { x: lp.x, y: groundY, z: lp.z };
}

/**
 * Декодирует здания тайла и возвращает описания + буферы LOD0/LOD1.
 */
export function decodeBuildings(
  features: RawBuildingFeature[],
  proj: TileProjector,
  tileHash: number,
  includeLod1 = true,
  poiPoints: RawPoiPoint[] = [],
): DecodedBuildingsResult {
  const mpU = proj.metersPerUnit;
  const mpU2 = mpU * mpU;

  // Пространственный индекс POI (сетка 16×16 по 256 единиц тайла) — быстрый поиск POI внутри здания
  const POI_BUCKET = 256;
  const poiGrid: RawPoiPoint[][] = Array.from({ length: 256 }, () => []);
  for (const p of poiPoints) {
    const bx = Math.max(0, Math.min(15, Math.floor(p.x / POI_BUCKET)));
    const by = Math.max(0, Math.min(15, Math.floor(p.y / POI_BUCKET)));
    poiGrid[bx + by * 16].push(p);
  }

  interface TempFeature {
    fid: number;
    index: number;
    rawHeight: number;
    height: number;
    minH: number;
    hide3d: boolean;
    colourCss: string;
    colourFromData: boolean;
    polygons: { outer: Pt[]; holes: Pt[][] }[];
    skip: boolean;
    /** D5: часть 3D-модели здания (вложена в скрытый контур hide_3d). */
    inHiddenModel: boolean;
  }

  const temps: TempFeature[] = [];
  for (let fi = 0; fi < features.length; fi++) {
    const f = features[fi];
    if (!f.rings.length) continue;
    const fid = typeof f.id === 'number' && Number.isFinite(f.id) ? f.id : 1_000_000 + fi;
    const p = f.props;
    const rawHeightNum = Number(p.render_height);
    const rawHeight = Number.isFinite(rawHeightNum) && rawHeightNum > 0 ? rawHeightNum : 0;
    const minHNum = Number(p.render_min_height);
    const minH = Number.isFinite(minHNum) && minHNum > 0 ? minHNum : 0;
    const height = rawHeight > 0 ? Math.max(2.2, Math.min(600, rawHeight)) : 8;
    const osmColour = parseOsmColour(p.colour);
    // classifyRings: разбиваем на полигоны (внешнее кольцо + дыры) по ориентации
    const polys: { outer: Pt[]; holes: Pt[][] }[] = [];
    const rings = f.rings.filter((r) => r.length >= 3);
    if (rings.length) {
      // внешние кольца — с площадью > 0 (в координатах тайла y вниз — «по часовой»)
      let cur: { outer: Pt[]; holes: Pt[][] } | null = null;
      // Сначала вычислим ориентацию: MVT-спека задаёт внешние кольца по часовой (signed area > 0 в экранных координатах)
      for (const r of rings) {
        // ringSignedArea через сумму
        let s = 0;
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j].x * r[i].y - r[i].x * r[j].y;
        if (s >= 0) {
          cur = { outer: r, holes: [] };
          polys.push(cur);
        } else if (cur) {
          cur.holes.push(r);
        }
      }
      // Если ориентация в данных обратная — трактуем наибольшие кольца как внешние
      if (!polys.length) {
        const sorted = rings.slice().sort((a, b) => {
          const area = (r: Pt[]) => {
            let s = 0;
            for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j].x * r[i].y - r[i].x * r[j].y;
            return Math.abs(s);
          };
          return area(b) - area(a);
        });
        polys.push({ outer: sorted[0], holes: sorted.slice(1) });
      }
    }
    if (!polys.length) continue;
    temps.push({
      fid,
      index: fi,
      rawHeight,
      height,
      minH: Math.min(minH, height - 1),
      hide3d: p.hide_3d === true || p.hide_3d === 1 || p.hide_3d === 'true',
      colourCss: osmColour ?? '',
      colourFromData: osmColour !== null,
      polygons: polys,
      skip: false,
      inHiddenModel: false,
    });
  }

  // D5: hide_3d в OpenMapTiles означает «контур здания, у которого есть building:part, не
  // отображать в 3D» (см. схему OpenMapTiles). Раньше контур пропускался только при наличии
  // части выше него почти на всю высоту — из-за этого, например, контур собора Василия
  // Блаженного (67 м) рисовался поверх 116 частей модели (макс. 61 м) и превращался в лишнее
  // здание на Красной площади. Теперь скрытый контур пропускается, если внутри него есть
  // какие-либо другие фичи (части модели); части с render_min_height = 0 внутри такого контура
  // тоже считаются частями (isPart) и не получают случайную скатную крышу/стиль.
  // Если частей нет (редкие случаи), контур остаётся как обычное здание — дырки в застройке нет.
  for (const f of temps) {
    if (!f.hide3d) continue;
    let hasParts = false;
    for (const poly of f.polygons) {
      const bb = bboxOfRing(poly.outer);
      for (const g of temps) {
        if (g === f) continue;
        let inside = false;
        for (const gp of g.polygons) {
          if (!gp.outer.length) continue;
          const c = ringCentroid(gp.outer);
          if (c.x >= bb[0] && c.x <= bb[2] && c.y >= bb[1] && c.y <= bb[3] && pointInRing(c.x, c.y, poly.outer)) {
            inside = true;
            break;
          }
          // Часть может пересекать границу тайла: проверяем также её вершины
          for (const v of gp.outer) {
            if (v.x >= bb[0] && v.x <= bb[2] && v.y >= bb[1] && v.y <= bb[3] && pointInRing(v.x, v.y, poly.outer)) {
              inside = true;
              break;
            }
          }
          if (inside) break;
        }
        if (inside) {
          g.inHiddenModel = true;
          hasParts = true;
        }
      }
    }
    if (hasParts) f.skip = true;
  }

  const buildings: BuildingInfo[] = [];
  const shapes: RawBuildingShape[] = [];
  const ringPoolArr: number[] = [];
  const bLod0 = new MeshBuilder(true);
  const bLod1 = new MeshBuilder(true, true);

  for (const temp of temps) {
    if (temp.skip) continue;
    for (let pi = 0; pi < temp.polygons.length; pi++) {
      const poly = temp.polygons[pi];
      const clipped = ringTouchesOutside(poly.outer) || poly.holes.some((h) => ringTouchesOutside(h));
      const outerRaw = clipRingToTile(poly.outer);
      if (outerRaw.length < 3) continue;
      const outer = ensureWinding(outerRaw, true);
      const holesRaw = poly.holes.map((h) => clipRingToTile(h)).filter((h) => h.length >= 3);
      const holes = holesRaw.map((h) => ensureWinding(h, false)).filter((h) => Math.abs(polygonArea2D(h, [])) * mpU2 > 1);
      const areaUnits2 = polygonArea2D(outer, holes);
      const areaM2 = areaUnits2 * mpU2;
      if (areaM2 < 0.4) continue;

      const centroid = ringCentroid(outer);
      const centroidLocal = proj.toLocal(centroid.x, centroid.y, 0);
      const groundY = centroidLocal.y;
      const cx = centroidLocal.x;
      const cz = centroidLocal.z;

      const fid = temp.fid;
      const isPart = temp.minH > 0.3 || temp.inHiddenModel;
      const height = temp.height;
      // Приподнятые части не могут начинаться выше верха
      const minH = Math.min(temp.minH, Math.max(0, height - 0.6));
      const areaEff = Math.max(0, height - minH);
      const h = isPart ? Math.max(minH + 0.6, height) : height;

      const rStyle = hash32(fid, tileHash, 101 + pi) / 4294967296;
      const rColour = hash32(fid, tileHash, 211 + pi) / 4294967296;
      const rRoof = hash32(fid, tileHash, 307 + pi) / 4294967296;
      const rRoofCol = hash32(fid, tileHash, 401 + pi) / 4294967296;
      const seed = hash32(fid, tileHash, 503 + pi) / 4294967296;

      // POI внутри контура (для функции здания и стиля); сканируем только пересекаемые ячейки сетки
      const poiNames: string[] = [];
      const poiClasses: string[] = [];
      if (poiPoints.length) {
        const bb = bboxOfRing(outer);
        const bx0 = Math.max(0, Math.min(15, Math.floor(bb[0] / POI_BUCKET)));
        const bx1 = Math.max(0, Math.min(15, Math.floor(bb[2] / POI_BUCKET)));
        const by0 = Math.max(0, Math.min(15, Math.floor(bb[1] / POI_BUCKET)));
        const by1 = Math.max(0, Math.min(15, Math.floor(bb[3] / POI_BUCKET)));
        for (let by = by0; by <= by1; by++) {
          for (let bx = bx0; bx <= bx1; bx++) {
            for (const p of poiGrid[bx + by * 16]) {
              if (p.x < bb[0] - 1 || p.x > bb[2] + 1 || p.y < bb[1] - 1 || p.y > bb[3] + 1) continue;
              if (!pointInPolygon(p.x, p.y, outer, holes)) continue;
              if (p.name && poiNames.length < 3 && !poiNames.includes(p.name)) poiNames.push(p.name);
              const cls = p.sub ? `${p.cls}/${p.sub}` : p.cls;
              if (cls && poiClasses.length < 12 && !poiClasses.includes(cls)) poiClasses.push(cls);
            }
          }
        }
      }

      const style = chooseStyle(rStyle, h, areaM2, isPart, poiClasses);
      const styleId = styleIdOf(style);
      const facade: WallFacadeInfo | null = includeLod1 && styleId > 0 ? { style: styleId, seed } : null;
      const convex = !clipped && holes.length === 0 && isConvexRing(outer);
      const roofForm: RoofForm = chooseRoofForm({
        style,
        height: h,
        areaM2,
        isPart,
        clipped,
        hasHoles: holes.length > 0,
        convex,
        r: rRoof,
      });
      const rise = roofRiseFor(roofForm, h, areaM2);
      // D6: реальное учреждение в здании (по POI OSM) — аккуратная визуальная стилизация фасада.
      // Если у здания есть собственный цвет из OSM, он не переопределяется.
      const institution = institutionForClasses(poiClasses, poiNames);
      const colourCss = temp.colourFromData
        ? temp.colourCss
        : institution?.tint && !isPart
          ? institution.tint
          : FALLBACK_WALLS[style][Math.min(FALLBACK_WALLS[style].length - 1, Math.floor(rColour * FALLBACK_WALLS[style].length))];
      const wallLin = cssLin(colourCss);
      const flatRoofLin = cssLin(ROOF_COLOURS_FLAT[Math.floor(rRoofCol * ROOF_COLOURS_FLAT.length) % ROOF_COLOURS_FLAT.length]);
      const pitchedRoofLin = cssLin(ROOF_COLOURS_PITCHED[Math.floor(rRoofCol * ROOF_COLOURS_PITCHED.length) % ROOF_COLOURS_PITCHED.length]);
      const plinthLin = mixLinear(wallLin, cssLin('#3d352d'), 0.42);

      // Локальные кольца здания (y = groundY)
      const outerLocal = outer.map((p) => toLocalXZ(p, proj, groundY));
      const holesLocal = holes.map((ring) => ring.map((p) => toLocalXZ(p, proj, groundY)));

      const idx = buildings.length;
      const floorH = style === 'highrise' ? 3.9 : style === 'stalin' ? 3.5 : 3.2;
      const floorsEst = Math.max(1, Math.round(Math.max(0.8, areaEff) / floorH));

      // Внешнее кольцо в пул для LOD2
      const ringOffset = ringPoolArr.length;
      for (const p of outerLocal) {
        ringPoolArr.push(p.x, p.z);
      }
      const ringLength = outerLocal.length * 2;

      let eaveHeight = h;
      if (roofForm === 'gable' || roofForm === 'hip') eaveHeight = h - rise;
      else if (roofForm === 'crown') eaveHeight = h * 0.84;

      buildings.push({
        fid,
        height: h,
        rawHeight: temp.rawHeight,
        minHeight: minH,
        isPart,
        hide3d: false,
        clipped,
        hasDataHeight: temp.rawHeight > 0,
        hasDataColour: temp.colourFromData,
        colourCss,
        seed,
        areaM2,
        centroidLat: 0,
        centroidLon: 0,
        floorsEst,
        style,
        roofForm,
        eaveHeight,
        groundY,
        poiNames,
        poiClasses,
        institution: institution ? institution.category : null,
        houseNumber: null,
        nearestStreet: null,
        nearestStreetClass: null,
        nearestStreetDistM: null,
        ringOffset,
        ringLength,
      });
      const ll = proj.toLonLat(centroid.x, centroid.y);
      buildings[idx].centroidLat = ll.lat;
      buildings[idx].centroidLon = ll.lon;
      shapes.push({ outer, holes, bbox: bboxOfRing(outer), centroid });

      // ---------------------------------------------------------------------
      // LOD0: упрощённая призма (внешнее кольцо, без дыр и цоколя)
      // ---------------------------------------------------------------------
      {
        // D5: LOD0 упрощается только для выпуклых контуров без внутренних дворов —
        // хорды выпуклого контура всегда внутри исходного контура. Для невыпуклых/с дворами
        // используется точный контур (иначе упрощение могло выходить за пределы контура),
        // а дворы сохраняются в крыше LOD0 (раньше крыша LOD0 перекрывала внутренние дворы).
        const simplifyOk = convex && holesLocal.length === 0 && !clipped;
        const ring0 = simplifyOk
          ? simplifyClosedRing(outer, 1.1 / mpU).map((p) => toLocalXZ(p, proj, groundY))
          : outerLocal;
        const lod0Wall = scaleLinear(mixLinear(wallLin, cssLin('#9aa2aa'), 0.14), 0.95);
        addWalls(bLod0, ring0, minH, h, lod0Wall, 0, plinthLin, idx, fid + pi, 1.0, 0.015);
        addFlatRoof(bLod0, ring0, holesLocal, h, scaleLinear(flatRoofLin, 0.92), idx);
      }

      // ---------------------------------------------------------------------
      // LOD1: полная геометрия (для дальних тайлов можно не строить — экономия памяти и времени)
      // ---------------------------------------------------------------------
      if (!includeLod1) continue;
      const plinthH = !isPart && h - minH > 5.2 ? Math.min(3.8, (h - minH) * 0.3) : 0;
      if (roofForm === 'crown') {
        const h1 = h * 0.84;
        const h2 = h * 0.945;
        const h3 = h;
        addWalls(bLod1, outerLocal, minH, h1, wallLin, plinthH, plinthLin, idx, fid * 31 + 5, 0.97, 0.045, facade);
        addFlatRoof(bLod1, outerLocal, holesLocal, h1, flatRoofLin, idx);
        const tier2 = scaleRing(outerLocal, cx, cz, 0.72);
        addWalls(bLod1, tier2, h1, h2, scaleLinear(wallLin, 0.98), 0, plinthLin, idx, fid * 31 + 6, 0.97, 0.03, facade);
        addFlatRoof(bLod1, tier2, [], h2, flatRoofLin, idx);
        const tier3 = scaleRing(outerLocal, cx, cz, 0.44);
        addWalls(bLod1, tier3, h2, h3, scaleLinear(wallLin, 1.02), 0, plinthLin, idx, fid * 31 + 7, 0.97, 0.03, facade);
        addFlatRoof(bLod1, tier3, [], h3, flatRoofLin, idx);
      } else {
        addWalls(bLod1, outerLocal, minH, eaveHeight, wallLin, plinthH, plinthLin, idx, fid * 31 + 5, 0.97, 0.045, facade);
        for (let hi = 0; hi < holesLocal.length; hi++) {
          addWalls(bLod1, holesLocal[hi], minH, eaveHeight, wallLin, plinthH, plinthLin, idx, fid * 31 + 100 + hi, 0.82, 0.03, facade);
        }
        if (roofForm === 'gable' || roofForm === 'hip') {
          addPitchedRoof(bLod1, outerLocal, eaveHeight, rise, roofForm, pitchedRoofLin, idx, cx, cz);
        } else {
          addFlatRoof(bLod1, outerLocal, holesLocal, h, flatRoofLin, idx);
        }
      }
    }
  }

  return {
    buildings,
    ringPool: new Float32Array(ringPoolArr),
    lod0: bLod0.finish(),
    lod1: bLod1.finish(),
    shapes,
  };
}
