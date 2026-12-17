/**
 * D5: диагностика зданий по загруженным тайлам (чистый TypeScript, без Three/Cesium).
 *
 * Проверяет:
 *  - корректность контуров (число точек, конечность, нулевая площадь, повторы, самопересечения);
 *  - дубликаты и подозрительные пересечения контуров (по отображаемым не-частям зданий);
 *  - выход треугольников LOD0/LOD1 за пределы исходного контура/внутрь двора (по выборке);
 *  - высоты (здания без render_height, максимум).
 *
 * Диагностика ничего не удаляет и не меняет: она только показывает счётчики и примеры
 * с указанием тайла, индекса здания и fid, чтобы можно было проверить спорные случаи.
 */
import type { BuildingInfo } from './types';

export interface AuditTileInput {
  key: string;
  buildings: BuildingInfo[];
  ringPool: Float32Array;
  lod0Positions: ArrayLike<number> | null;
  triRef0: Uint32Array | null;
  lod1Positions: ArrayLike<number> | null;
  triRef1: Uint32Array | null;
}

export type AuditSampleKind = 'invalid-contour' | 'duplicate' | 'overlap' | 'out-of-contour' | 'height';

export interface AuditSample {
  kind: AuditSampleKind;
  tileKey: string;
  buildingIndex: number;
  fid: number;
  detail: string;
}

export interface AuditTileSummary {
  tileKey: string;
  buildings: number;
  parts: number;
  invalidContours: number;
  seconds: number;
  samples: number;
}

export interface BuildingAuditReport {
  tiles: number;
  buildings: number;
  parts: number;
  invalidContours: number;
  duplicateCandidates: number;
  suspiciousOverlaps: number;
  outOfContour: number;
  outOfContourChecked: number;
  defaultHeight: number;
  maxHeight: number;
  samples: AuditSample[];
  perTile: AuditTileSummary[];
}

const MAX_SAMPLES = 80;

function ringPoints(pool: Float32Array, offset: number, length: number): { x: number; z: number }[] | null {
  const n = Math.floor(length / 2);
  if (n < 3 || offset < 0 || offset + n * 2 > pool.length) return null;
  const out: { x: number; z: number }[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { x: pool[offset + i * 2], z: pool[offset + i * 2 + 1] };
  return out;
}

function ringArea2(ring: { x: number; z: number }[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j].x * ring[i].z - ring[i].x * ring[j].z;
  return s / 2;
}

function bboxOf(ring: { x: number; z: number }[]): [number, number, number, number] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return [minX, minZ, maxX, maxZ];
}

function pointInRing(x: number, z: number, ring: { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const zi = ring[i].z;
    const xj = ring[j].x;
    const zj = ring[j].z;
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function pointSegmentDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-12) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function ringDist(x: number, z: number, ring: { x: number; z: number }[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const d = pointSegmentDist(x, z, ring[j].x, ring[j].z, ring[i].x, ring[i].z);
    if (d < best) best = d;
  }
  return best;
}

function segmentsIntersect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): boolean {
  const cross = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = cross(ax, az, bx, bz, cx, cz);
  const d2 = cross(ax, az, bx, bz, dx, dz);
  const d3 = cross(cx, cz, dx, dz, ax, az);
  const d4 = cross(cx, cz, dx, dz, bx, bz);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function findSelfIntersection(ring: { x: number; z: number }[]): string | null {
  const n = ring.length;
  if (n > 80) return null; // слишком длинные кольца проверяем только базовыми тестами
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = ring[j];
      const d = ring[(j + 1) % n];
      if (segmentsIntersect(a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z)) return `пересечение сегментов ${i} и ${j}`;
    }
  }
  return null;
}

function bboxOverlapRatio(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ix0 = Math.max(a[0], b[0]);
  const iz0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iz1 = Math.min(a[3], b[3]);
  if (ix1 <= ix0 || iz1 <= iz0) return 0;
  const inter = (ix1 - ix0) * (iz1 - iz0);
  const areaA = Math.max(1e-6, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1e-6, (b[2] - b[0]) * (b[3] - b[1]));
  return inter / Math.min(areaA, areaB);
}

interface LocalAuditContext {
  tileKey: string;
  samples: AuditSample[];
  push(sample: AuditSample): void;
}

function checkLayerGeometry(
  ctx: LocalAuditContext,
  positions: ArrayLike<number> | null,
  triRef: Uint32Array | null,
  label: 'LOD0' | 'LOD1',
  rings: (ReturnType<typeof ringPoints> | undefined)[],
  result: { checked: number; out: number },
): void {
  if (!positions || !triRef || positions.length < 9) return;
  const triCount = Math.floor(positions.length / 9);
  const stride = Math.max(1, Math.floor(triCount / 2000));
  const tol = label === 'LOD0' ? 0.9 : 0.25;
  for (let t = 0; t < triCount; t += stride) {
    const bi = triRef[t];
    if (bi == null) continue;
    const ring = rings[bi];
    if (!ring) continue;
    const o = t * 9;
    const cx = (positions[o] + positions[o + 3] + positions[o + 6]) / 3;
    const cz = (positions[o + 2] + positions[o + 5] + positions[o + 8]) / 3;
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) {
      result.checked++;
      result.out++;
      ctx.push({ kind: 'out-of-contour', tileKey: ctx.tileKey, buildingIndex: bi, fid: -1, detail: `${label}: нечисловые координаты треугольника ${t}` });
      continue;
    }
    result.checked++;
    if (pointInRing(cx, cz, ring)) continue;
    // Граница контура (стены/свесы) — допустимо в пределах допуска
    if (ringDist(cx, cz, ring) <= tol) continue;
    result.out++;
    ctx.push({
      kind: 'out-of-contour',
      tileKey: ctx.tileKey,
      buildingIndex: bi,
      fid: -1,
      detail: `${label}: вершина треугольника ${t} вне контура на ${ringDist(cx, cz, ring).toFixed(1)} м`,
    });
  }
}

export function auditBuildings(tiles: AuditTileInput[]): BuildingAuditReport {
  const report: BuildingAuditReport = {
    tiles: tiles.length,
    buildings: 0,
    parts: 0,
    invalidContours: 0,
    duplicateCandidates: 0,
    suspiciousOverlaps: 0,
    outOfContour: 0,
    outOfContourChecked: 0,
    defaultHeight: 0,
    maxHeight: 0,
    samples: [],
    perTile: [],
  };
  const t0 = performance.now();
  for (let ti = 0; ti < tiles.length; ti++) {
    const tile = tiles[ti];
    const ctx: LocalAuditContext = {
      tileKey: tile.key,
      samples: report.samples,
      push(sample) {
        if (this.samples.length < MAX_SAMPLES) this.samples.push(sample);
      },
    };
    let parts = 0;
    let invalid = 0;
    const rings: ({ x: number; z: number }[] | undefined)[] = new Array(tile.buildings.length);
    const validRings: { index: number; info: BuildingInfo; ring: { x: number; z: number }[]; bbox: [number, number, number, number]; areaM2: number }[] = [];

    for (let i = 0; i < tile.buildings.length; i++) {
      const b = tile.buildings[i];
      report.buildings++;
      if (b.isPart) parts++;
      if (b.rawHeight <= 0) report.defaultHeight++;
      if (b.height > report.maxHeight) report.maxHeight = b.height;
      const ring = ringPoints(tile.ringPool, b.ringOffset, b.ringLength);
      if (!ring) {
        invalid++;
        report.invalidContours++;
        ctx.push({ kind: 'invalid-contour', tileKey: tile.key, buildingIndex: i, fid: b.fid, detail: 'кольцо короче 3 точек или выходит за пределы пула' });
        continue;
      }
      let finite = true;
      for (const p of ring) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) {
          finite = false;
          break;
        }
      }
      if (!finite) {
        invalid++;
        report.invalidContours++;
        ctx.push({ kind: 'invalid-contour', tileKey: tile.key, buildingIndex: i, fid: b.fid, detail: 'NaN/Infinity в координатах контура' });
        continue;
      }
      const area = Math.abs(ringArea2(ring));
      if (area < 0.05) {
        invalid++;
        report.invalidContours++;
        ctx.push({ kind: 'invalid-contour', tileKey: tile.key, buildingIndex: i, fid: b.fid, detail: `нулевая площадь контура (${area.toFixed(3)} м²)` });
        continue;
      }
      // Повторы подряд и самопересечения — признаки некорректного контура/триангуляции
      let dupVertex = false;
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k];
        const c = ring[(k + 1) % ring.length];
        if (Math.hypot(a.x - c.x, a.z - c.z) < 1e-4) {
          dupVertex = true;
          break;
        }
      }
      const self = dupVertex ? 'повторяющаяся вершина' : findSelfIntersection(ring);
      if (self) {
        invalid++;
        report.invalidContours++;
        ctx.push({ kind: 'invalid-contour', tileKey: tile.key, buildingIndex: i, fid: b.fid, detail: self });
      }
      rings[i] = ring;
      validRings.push({ index: i, info: b, ring, bbox: bboxOf(ring), areaM2: area });
    }
    report.parts += parts;

    // Дубликаты и подозрительные пересечения среди не-частей (части модели намеренно
    // перекрывают друг друга и контур здания — для них это норма, а не ошибка).
    const solids = validRings.filter((r) => !r.info.isPart && !r.info.hide3d);
    const cell = 60;
    const grid = new Map<string, typeof solids>();
    for (const r of solids) {
      const cx = (r.bbox[0] + r.bbox[2]) / 2;
      const cz = (r.bbox[1] + r.bbox[3]) / 2;
      const key = `${Math.floor(cx / cell)}:${Math.floor(cz / cell)}`;
      let arr = grid.get(key);
      if (!arr) {
        arr = [];
        grid.set(key, arr);
      }
      arr.push(r);
    }
    for (const r of solids) {
      if (r.areaM2 < 1) continue;
      const cx = (r.bbox[0] + r.bbox[2]) / 2;
      const cz = (r.bbox[1] + r.bbox[3]) / 2;
      const gx = Math.floor(cx / cell);
      const gz = Math.floor(cz / cell);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const arr = grid.get(`${gx + dx}:${gz + dz}`);
          if (!arr) continue;
          for (const s of arr) {
            if (s.index <= r.index) continue;
            const ratio = bboxOverlapRatio(r.bbox, s.bbox);
            if (ratio < 0.3) continue;
            // Пересечение контуров: центроид одного внутри другого или >50% вершин меньшего
            const small = r.areaM2 <= s.areaM2 ? r : s;
            const large = small === r ? s : r;
            const cInside =
              pointInRing((small.bbox[0] + small.bbox[2]) / 2, (small.bbox[1] + small.bbox[3]) / 2, large.ring) ||
              pointInRing((large.bbox[0] + large.bbox[2]) / 2, (large.bbox[1] + large.bbox[3]) / 2, small.ring);
            if (!cInside) continue;
            const areaRatio = Math.abs(r.areaM2 - s.areaM2) / Math.max(r.areaM2, s.areaM2);
            const hDiff = Math.abs(r.info.height - s.info.height);
            const sameShape = ratio >= 0.78 && areaRatio <= 0.14 && hDiff <= Math.max(1.5, 0.08 * Math.max(r.info.height, s.info.height));
            if (sameShape) {
              report.duplicateCandidates++;
              ctx.push({
                kind: 'duplicate',
                tileKey: tile.key,
                buildingIndex: r.index,
                fid: r.info.fid,
                detail: `похож на здание #${s.index} (fid ${s.info.fid}): bbox overlap ${(ratio * 100).toFixed(0)}%, площади ${r.areaM2.toFixed(0)}/${s.areaM2.toFixed(0)} м², высоты ${r.info.height.toFixed(1)}/${s.info.height.toFixed(1)} м`,
              });
            } else if (ratio >= 0.42 && Math.min(r.areaM2, s.areaM2) >= 30) {
              report.suspiciousOverlaps++;
              ctx.push({
                kind: 'overlap',
                tileKey: tile.key,
                buildingIndex: r.index,
                fid: r.info.fid,
                detail: `пересечение/вложенность со зданием #${s.index} (fid ${s.info.fid}): bbox overlap ${(ratio * 100).toFixed(0)}%, высоты ${r.info.height.toFixed(1)}/${s.info.height.toFixed(1)} м`,
              });
            }
          }
        }
      }
    }

    // Геометрия LOD0/LOD1 против контура (выборка до ~2000 треугольников на слой на тайл)
    const geomRes = { checked: 0, out: 0 };
    checkLayerGeometry(ctx, tile.lod0Positions, tile.triRef0, 'LOD0', rings, geomRes);
    checkLayerGeometry(ctx, tile.lod1Positions, tile.triRef1, 'LOD1', rings, geomRes);
    report.outOfContour += geomRes.out;
    report.outOfContourChecked += geomRes.checked;

    report.perTile.push({
      tileKey: tile.key,
      buildings: tile.buildings.length,
      parts,
      invalidContours: invalid,
      seconds: 0,
      samples: report.samples.length,
    });
  }
  const elapsed = performance.now() - t0;
  if (report.perTile.length) report.perTile[0].seconds = Math.round(elapsed);
  return report;
}
