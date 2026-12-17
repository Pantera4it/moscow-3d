/**
 * Чистые геометрические примитивы для декодера тайлов:
 *  - обрезка полигонов/отрезков по границам тайла [0, 4096] (убирает дубли в буфере тайлов);
 *  - ориентация колец, площадь, центроид, упрощение, выпуклость;
 *  - построитель буферов треугольников (non-indexed) в якорной ENU.
 */
import earcut from 'earcut';
import { geodeticToThreeLocal, type GeoOrigin } from '../three/GeoMath';
import { tileUnitToLonLat } from './tileMath';
import { FACADE_UV_SCALE, type MeshBuffers } from './types';
import type { Rgb } from './palette';

export interface Pt {
  x: number;
  y: number;
}

export interface LocalPoint {
  x: number;
  y: number;
  z: number;
}

export const TILE_EXTENT = 4096;

// ---------------------------------------------------------------------------
// Площади, ориентация, центроиды
// ---------------------------------------------------------------------------

/** Удвоенная знаковая площадь кольца в координатах тайла (x вправо, y вниз). */
export function ringSignedArea2(ring: Pt[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  }
  return s;
}

export function ringSignedArea(ring: Pt[]): number {
  return ringSignedArea2(ring) / 2;
}

/** Приводит кольцо к нужной ориентации: positive = «по часовой» в координатах тайла (y вниз). */
export function ensureWinding(ring: Pt[], positive: boolean): Pt[] {
  const s = ringSignedArea2(ring);
  if ((s > 0) === positive) return ring;
  return ring.slice().reverse();
}

export function ringCentroid(ring: Pt[]): Pt {
  let cx = 0;
  let cy = 0;
  let a2 = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const cross = ring[j].x * ring[i].y - ring[i].x * ring[j].y;
    a2 += cross;
    cx += (ring[j].x + ring[i].x) * cross;
    cy += (ring[j].y + ring[i].y) * cross;
  }
  if (Math.abs(a2) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const p of ring) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / Math.max(1, ring.length), y: sy / Math.max(1, ring.length) };
  }
  return { x: cx / (3 * a2), y: cy / (3 * a2) };
}

/** Площадь полигона (внешнее кольцо минус дыры) в единицах тайла². */
export function polygonArea2D(outer: Pt[], holes: Pt[][]): number {
  let a = Math.abs(ringSignedArea(outer));
  for (const h of holes) a -= Math.abs(ringSignedArea(h));
  return Math.max(0, a);
}

// ---------------------------------------------------------------------------
// Точка в полигоне
// ---------------------------------------------------------------------------

export function pointInRing(px: number, py: number, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(px: number, py: number, outer: Pt[], holes: Pt[][] = []): boolean {
  if (!pointInRing(px, py, outer)) return false;
  for (const h of holes) if (pointInRing(px, py, h)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Обрезка по прямоугольнику [0, 4096]²
// ---------------------------------------------------------------------------

function clipEdge(
  ring: Pt[],
  inside: (p: Pt) => boolean,
  intersect: (a: Pt, b: Pt) => Pt,
): Pt[] {
  const out: Pt[] = [];
  if (ring.length === 0) return out;
  let prev = ring[ring.length - 1];
  let prevIn = inside(prev);
  for (const cur of ring) {
    const curIn = inside(cur);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
    prev = cur;
    prevIn = curIn;
  }
  return out;
}

/** Обрезка кольца полигона прямоугольником [0, extent]² (Сазерленд — Ходжман). */
export function clipRingToTile(ring: Pt[], extent = TILE_EXTENT): Pt[] {
  if (ring.length < 3) return [];
  let r = ring;
  // x >= 0
  r = clipEdge(
    r,
    (p) => p.x >= 0,
    (a, b) => ({ x: 0, y: a.y + ((b.y - a.y) * (0 - a.x)) / (b.x - a.x) }),
  );
  // x <= extent
  r = clipEdge(
    r,
    (p) => p.x <= extent,
    (a, b) => ({ x: extent, y: a.y + ((b.y - a.y) * (extent - a.x)) / (b.x - a.x) }),
  );
  // y >= 0
  r = clipEdge(
    r,
    (p) => p.y >= 0,
    (a, b) => ({ x: a.x + ((b.x - a.x) * (0 - a.y)) / (b.y - a.y), y: 0 }),
  );
  // y <= extent
  r = clipEdge(
    r,
    (p) => p.y <= extent,
    (a, b) => ({ x: a.x + ((b.x - a.x) * (extent - a.y)) / (b.y - a.y), y: extent }),
  );
  return cleanRing(r);
}

/** Убирает повторяющиеся подряд и замыкающие точки. */
export function cleanRing(ring: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of ring) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-6 && Math.abs(last.y - p.y) < 1e-6) continue;
    out.push(p);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.y - last.y) < 1e-6) out.pop();
  }
  return out;
}

/** Обрезка отрезка прямоугольником [0, extent]² (Лианг — Барски). */
export function clipSegmentToTile(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  extent = TILE_EXTENT,
): [number, number, number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, ax)) return null;
  if (!clip(dx, extent - ax)) return null;
  if (!clip(-dy, ay)) return null;
  if (!clip(dy, extent - ay)) return null;
  if (t1 - t0 < 1e-9) return null;
  return [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
}

/** Флаг: контур выходит за пределы тайла (был обрезан буфером/границей). */
export function ringTouchesOutside(ring: Pt[], extent = TILE_EXTENT, eps = 1e-6): boolean {
  for (const p of ring) {
    if (p.x < -eps || p.x > extent + eps || p.y < -eps || p.y > extent + eps) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Упрощение и выпуклость
// ---------------------------------------------------------------------------

function perpDistSq(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  const tc = Math.max(0, Math.min(1, t));
  const cx = a.x + tc * dx;
  const cy = a.y + tc * dy;
  return (p.x - cx) ** 2 + (p.y - cy) ** 2;
}

/** Дуглас — Пекер для открытой цепочки: всегда добавляет первую точку, последнюю — нет. */
function dpOpen(pts: Pt[], tolSq: number, out: Pt[]): void {
  const n = pts.length;
  if (n < 2) return;
  if (n === 2) {
    out.push(pts[0]);
    return;
  }
  const first = pts[0];
  const last = pts[n - 1];
  let maxD = -1;
  let idx = -1;
  for (let i = 1; i < n - 1; i++) {
    const d = perpDistSq(pts[i], first, last);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > tolSq && idx > 0) {
    dpOpen(pts.slice(0, idx + 1), tolSq, out);
    dpOpen(pts.slice(idx), tolSq, out);
  } else {
    out.push(first);
  }
}

/** Упрощение замкнутого кольца (Дуглас — Пекер) с допуском tol в единицах тайла. */
export function simplifyClosedRing(ring: Pt[], tol: number): Pt[] {
  const n = ring.length;
  if (n <= 4 || tol <= 0) return ring;
  // Разбиваем кольцо на две цепочки по самой удалённой от ring[0] вершине
  let far = 1;
  let maxD = -1;
  for (let i = 1; i < n; i++) {
    const d = (ring[i].x - ring[0].x) ** 2 + (ring[i].y - ring[0].y) ** 2;
    if (d > maxD) {
      maxD = d;
      far = i;
    }
  }
  const tolSq = tol * tol;
  const out1: Pt[] = [];
  dpOpen(ring.slice(0, far + 1), tolSq, out1);
  out1.push(ring[far]);
  const out2: Pt[] = [];
  dpOpen([...ring.slice(far), ring[0]], tolSq, out2);
  // out2 начинается с ring[far] (уже есть в out1) и не содержит замыкающую ring[0]
  const res = cleanRing([...out1, ...out2.slice(1)]);
  return res.length >= 3 ? res : ring;
}

/** Проверка выпуклости кольца (с допуском на коллинеарность). */
export function isConvexRing(ring: Pt[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const c = ring[(i + 2) % n];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const scale = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y);
    if (Math.abs(cross) < scale * 1e-4) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return sign !== 0;
}

/** Точка внутри выпуклого кольца? (для выпуклых — быстрый тест по знаку cross). */
export function pointInConvex(px: number, py: number, ring: Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (Math.abs(cross) < 1e-9) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Триангуляция (earcut) → индексы вершин плоского массива [x,z,x,z,...]
// ---------------------------------------------------------------------------

/** Триангулирует полигон с дырами. Возвращает тройки индексов (в порядке против часовой для вида сверху +Y). */
export function triangulatePolygon(outer: number[], holes: number[][] = []): number[] {
  let data: number[] = outer.slice();
  const holeIndices: number[] = [];
  for (const h of holes) {
    if (h.length < 6) continue;
    holeIndices.push(data.length / 2);
    data = data.concat(h);
  }
  if (data.length < 6) return [];
  let idx: number[] | null = null;
  try {
    idx = earcut(data, holeIndices.length ? holeIndices : undefined, 2) as number[];
  } catch {
    idx = null;
  }
  if (!idx || idx.length < 3) {
    // fallback: веер из первой вершины (для выпуклых)
    const n = outer.length / 2;
    idx = [];
    for (let i = 1; i < n - 1; i++) idx.push(0, i, i + 1);
  }
  // Гарантируем нормаль вверх (+Y) для координат (X, Z): нормаль = (b-a)×(c-a); Ny = (bz-az)*(cx-ax) - (bx-ax)*(cz-az)
  // В координатах (x, z) против часовой стрелке при взгляде сверху (Y вниз на XZ) даёт +Y.
  const out: number[] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    let a = idx[t];
    let b = idx[t + 1];
    let c = idx[t + 2];
    const ax = data[a * 2];
    const az = data[a * 2 + 1];
    const bx = data[b * 2];
    const bz = data[b * 2 + 1];
    const cx = data[c * 2];
    const cz = data[c * 2 + 1];
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (ny < 0) {
      const tmp = b;
      b = c;
      c = tmp;
    }
    if (Math.abs(ny) < 1e-9) continue;
    out.push(a, b, c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Построитель буферов меша (non-indexed)
// ---------------------------------------------------------------------------

export interface FacadeTri {
  /** U вдоль стены, м (0 в начале ребра). */
  ua: number;
  ub: number;
  uc: number;
  /** V — высота над землёй, м. */
  va: number;
  vb: number;
  vc: number;
  /** Числовой id стиля (1..9); 0 — крыша/не стена. */
  style: number;
  /** Seed здания 0..1. */
  seed: number;
}

export class MeshBuilder {
  private pos: number[] = [];
  private nrm: number[] | null;
  private col: number[] = [];
  private ref: number[] = [];
  private facUV: number[] | null;
  private facInfo: number[] | null;
  triangles = 0;

  constructor(withNormals: boolean, withFacade = false) {
    this.nrm = withNormals ? [] : null;
    this.facUV = withFacade ? [] : null;
    this.facInfo = withFacade ? [] : null;
  }

  get isEmpty(): boolean {
    return this.triangles === 0;
  }

  private pushFacade(facade: FacadeTri | null | undefined): void {
    if (!this.facUV || !this.facInfo) return;
    if (!facade || facade.style <= 0) {
      this.facUV.push(0, 0, 0, 0, 0, 0);
      this.facInfo.push(0, 0, 0, 0, 0, 0);
      return;
    }
    this.facUV.push(facade.ua, facade.va, facade.ub, facade.vb, facade.uc, facade.vc);
    const styleByte = Math.max(0, Math.min(255, Math.round((facade.style / 15) * 255)));
    const seedByte = Math.max(0, Math.min(255, Math.round(facade.seed * 255)));
    for (let i = 0; i < 3; i++) this.facInfo.push(styleByte, seedByte);
  }

  /** Треугольник с явными позициями/нормалями и линейными цветами. */
  addTriangle(
    a: LocalPoint,
    b: LocalPoint,
    c: LocalPoint,
    colour: Rgb,
    ref: number,
    normals?: [LocalPoint, LocalPoint, LocalPoint] | null,
    facade?: FacadeTri | null,
  ): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    this.col.push(colour[0], colour[1], colour[2], colour[0], colour[1], colour[2], colour[0], colour[1], colour[2]);
    if (this.nrm) {
      if (normals) {
        const [na, nb, nc] = normals;
        this.nrm.push(na.x, na.y, na.z, nb.x, nb.y, nb.z, nc.x, nc.y, nc.z);
      } else {
        const ux = b.x - a.x;
        const uy = b.y - a.y;
        const uz = b.z - a.z;
        const vx = c.x - a.x;
        const vy = c.y - a.y;
        const vz = c.z - a.z;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        this.nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      }
    }
    this.pushFacade(facade);
    this.ref.push(ref);
    this.triangles++;
  }

  /** Треугольник с разными цветами вершин (для плавных переходов/вариаций). */
  addTriangleColors(
    a: LocalPoint,
    b: LocalPoint,
    c: LocalPoint,
    ca: Rgb,
    cb: Rgb,
    cc: Rgb,
    ref: number,
  ): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    this.col.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
    if (this.nrm) {
      const ux = b.x - a.x;
      const uy = b.y - a.y;
      const uz = b.z - a.z;
      const vx = c.x - a.x;
      const vy = c.y - a.y;
      const vz = c.z - a.z;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      this.nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    }
    this.pushFacade(null);
    this.ref.push(ref);
    this.triangles++;
  }

  /** Четырёхугольник a-b-c-d (против часовой, если смотреть снаружи): два треугольника. */
  addQuad(a: LocalPoint, b: LocalPoint, c: LocalPoint, d: LocalPoint, colour: Rgb, ref: number): void {
    this.addTriangle(a, b, c, colour, ref);
    this.addTriangle(a, c, d, colour, ref);
  }

  finish(): MeshBuffers | null {
    if (this.triangles === 0) return null;
    const out: MeshBuffers = {
      positions: new Float32Array(this.pos),
      normals: this.nrm ? new Float32Array(this.nrm) : null,
      colors: new Float32Array(this.col),
      triRef: new Uint32Array(this.ref),
    };
    if (this.facUV && this.facInfo) {
      const verts = this.pos.length / 3;
      const uv = new Uint16Array(verts * 2);
      const info = new Uint8Array(verts * 2);
      for (let v = 0; v < verts; v++) {
        const u = Math.max(0, Math.min(1, this.facUV[v * 2] / FACADE_UV_SCALE));
        const vv = Math.max(0, Math.min(1, this.facUV[v * 2 + 1] / FACADE_UV_SCALE));
        uv[v * 2] = Math.round(u * 65535);
        uv[v * 2 + 1] = Math.round(vv * 65535);
        info[v * 2] = this.facInfo[v * 2];
        info[v * 2 + 1] = this.facInfo[v * 2 + 1];
      }
      out.facadeUV = uv;
      out.facadeInfo = info;
    }
    return out;
  }
}

/** Собирает список transferable ArrayBuffer из буферов меша (для postMessage). */
export function collectMeshTransfer(buffers: MeshBuffers | null, out: ArrayBuffer[]): void {
  if (!buffers) return;
  out.push(buffers.positions.buffer as ArrayBuffer);
  out.push(buffers.colors.buffer as ArrayBuffer);
  out.push(buffers.triRef.buffer as ArrayBuffer);
  if (buffers.normals) out.push(buffers.normals.buffer as ArrayBuffer);
  if (buffers.facadeUV) out.push(buffers.facadeUV.buffer as ArrayBuffer);
  if (buffers.facadeInfo) out.push(buffers.facadeInfo.buffer as ArrayBuffer);
}

// ---------------------------------------------------------------------------
// Перевод координат тайла в якорную ENU
// ---------------------------------------------------------------------------

export class TileProjector {
  private readonly cosLat: number;
  private readonly sinLat: number;
  private readonly lon0: number;
  // Кэш последнего квадрата? Не нужен: конвертация вызывается по уникальным вершинам.

  constructor(
    readonly z: number,
    readonly x: number,
    readonly y: number,
    readonly anchor: GeoOrigin,
  ) {
    const b = tileUnitToLonLat(z, x, y, 2048, 2048);
    this.cosLat = Math.cos((b.lat * Math.PI) / 180);
    this.sinLat = Math.sin((b.lat * Math.PI) / 180);
    this.lon0 = b.lon;
  }

  /** Приблизительный масштаб: метров на единицу тайла. */
  get metersPerUnit(): number {
    return (40075016.686 * this.cosLat) / (2 ** this.z * TILE_EXTENT);
  }

  /** Точка тайла (px, py, extent=4096) → локальные координаты якорной ENU (на эллипсоиде). */
  toLocal(px: number, py: number, height = 0): LocalPoint {
    const ll = tileUnitToLonLat(this.z, this.x, this.y, px, py, TILE_EXTENT);
    const p = geodeticToThreeLocal(ll.lat, ll.lon, height, this.anchor);
    return { x: p.x, y: p.y, z: p.z };
  }

  /** Точка тайла → долгота/широта. */
  toLonLat(px: number, py: number): { lat: number; lon: number } {
    return tileUnitToLonLat(this.z, this.x, this.y, px, py, TILE_EXTENT);
  }
}
