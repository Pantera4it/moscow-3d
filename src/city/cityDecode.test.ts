import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GEO_ANCHOR } from '../app/config';
import { decodeMvtTile } from './decodeTile';
import {
  clipRingToTile,
  clipSegmentToTile,
  polygonArea2D,
  ringTouchesOutside,
  simplifyClosedRing,
  triangulatePolygon,
} from './geometry';
import { lonLatToTileFraction, parseTileKey, tileGeoBounds, tileKey, tileLocalRect, tileUnitToLonLat } from './tileMath';
import type { MeshBuffers, TilePayload } from './types';

const fixture = (x: number, y: number): ArrayBuffer => {
  const path = fileURLToPath(new URL(`./__fixtures__/tile-z14-x${x}-y${y}.pbf`, import.meta.url));
  const buf = readFileSync(path);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

const Z = 14;
const TX = 9900;
const TY = 5139;

function decodeFixture(x = TX, y = TY): TilePayload {
  return decodeMvtTile(fixture(x, y), Z, x, y, { anchor: GEO_ANCHOR });
}

function expectMeshValid(mesh: MeshBuffers | null, label: string): void {
  if (!mesh) return;
  const triCount = mesh.positions.length / 9;
  expect(mesh.positions.length % 9, `${label}: positions % 9`).toBe(0);
  expect(mesh.colors.length, `${label}: colors`).toBe(mesh.positions.length);
  expect(mesh.triRef.length, `${label}: triRef`).toBe(triCount);
  if (mesh.normals) expect(mesh.normals.length, `${label}: normals`).toBe(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i++) {
    if (!Number.isFinite(mesh.positions[i])) throw new Error(`${label}: non-finite position`);
  }
  for (let i = 0; i < mesh.colors.length; i++) {
    if (!Number.isFinite(mesh.colors[i])) throw new Error(`${label}: non-finite color`);
  }
  if (mesh.facadeUV || mesh.facadeInfo) {
    const verts = mesh.positions.length / 3;
    expect(mesh.facadeUV?.length, `${label}: facadeUV length`).toBe(verts * 2);
    expect(mesh.facadeInfo?.length, `${label}: facadeInfo length`).toBe(verts * 2);
    let walls = 0;
    let roofs = 0;
    for (let i = 0; i < verts; i++) {
      if (mesh.facadeInfo![i * 2] > 0) walls++;
      else roofs++;
    }
    expect(walls, `${label}: есть стены с стилем фасада`).toBeGreaterThan(0);
    expect(roofs, `${label}: есть крыша без окон`).toBeGreaterThan(0);
  }
}

describe('tileMath', () => {
  it('переводит координаты тайла ↔ долготу/широту', () => {
    const center = tileUnitToLonLat(Z, TX, TY, 2048, 2048);
    const frac = lonLatToTileFraction(center.lon, center.lat, Z);
    expect(Math.floor(frac.x + 1e-9)).toBe(TX);
    expect(Math.floor(frac.y + 1e-9)).toBe(TY);
    const back = tileUnitToLonLat(Z, TX, TY, 2048, 2048);
    expect(back.lat).toBeCloseTo(center.lat, 9);
    expect(back.lon).toBeCloseTo(center.lon, 9);
  });

  it('определяет центральный тайл Москвы и границы', () => {
    const f = lonLatToTileFraction(37.6173, 55.7558, 14);
    expect(Math.floor(f.x)).toBe(9904);
    expect(Math.floor(f.y)).toBe(5121);
    const b = tileGeoBounds(14, 9904, 5121);
    expect(b.west).toBeLessThan(37.6173);
    expect(b.east).toBeGreaterThan(37.6173);
    expect(b.south).toBeLessThan(55.7558);
    expect(b.north).toBeGreaterThan(55.7558);
  });

  it('строит локальный прямоугольник тайла в якорной ENU', () => {
    const r = tileLocalRect(14, 9904, 5121, GEO_ANCHOR);
    expect(r.maxX).toBeGreaterThan(r.minX);
    expect(r.maxZ).toBeGreaterThan(r.minZ);
    // Тайл ~1.3 км; центр тайла 9904/5121 недалеко от якоря
    expect(Math.abs(r.centerX)).toBeLessThan(2000);
    expect(Math.abs(r.centerZ)).toBeLessThan(2500);
    expect(r.groundY).toBeLessThan(0.05);
  });

  it('разбирает ключ тайла', () => {
    expect(parseTileKey(tileKey(14, 9900, 5139))).toEqual({ z: 14, x: 9900, y: 5139 });
  });
});

describe('geometry helpers', () => {
  it('обрезает кольцо по границам тайла и отбрасывает буфер', () => {
    const ring = [
      { x: -64, y: -64 },
      { x: 4160, y: -64 },
      { x: 4160, y: 4160 },
      { x: -64, y: 4160 },
    ];
    expect(ringTouchesOutside(ring)).toBe(true);
    const clipped = clipRingToTile(ring);
    expect(clipped).toHaveLength(4);
    for (const p of clipped) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(4096);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(4096);
    }
    expect(Math.abs(polygonArea2D(clipped, []))).toBeCloseTo(4096 * 4096, 0);
  });

  it('кольцо, лежащее только в буфере соседнего тайла, обрезается полностью', () => {
    // Кольцо целиком за границей [0,4096] (в буфере -64..0) не принадлежит этому тайлу
    const ring = [
      { x: -50, y: 100 },
      { x: -10, y: 100 },
      { x: -10, y: 140 },
      { x: -50, y: 140 },
    ];
    expect(clipRingToTile(ring)).toHaveLength(0);
  });

  it('обрезает отрезки по границам тайла', () => {
    expect(clipSegmentToTile(-100, 100, 100, 100)).toEqual([0, 100, 100, 100]);
    expect(clipSegmentToTile(-100, -100, -10, -10)).toBeNull();
    const s = clipSegmentToTile(4096 - 10, 4096 - 10, 4096 + 100, 4096 + 100);
    expect(s).not.toBeNull();
    expect(s![2]).toBeCloseTo(4096, 6);
    expect(s![3]).toBeCloseTo(4096, 6);
  });

  it('триангулирует полигон с дырой и даёт нормаль вверх (+Y)', () => {
    const outer = [0, 0, 10, 0, 10, 10, 0, 10];
    const hole = [3, 3, 3, 7, 7, 7, 7, 3];
    const tris = triangulatePolygon(outer, [hole]);
    expect(tris.length).toBeGreaterThanOrEqual(18);
    expect(tris.length % 3).toBe(0);
    const data = [...outer, ...hole];
    let area = 0;
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i];
      const b = tris[i + 1];
      const c = tris[i + 2];
      const ax = data[a * 2];
      const az = data[a * 2 + 1];
      const bx = data[b * 2];
      const bz = data[b * 2 + 1];
      const cx = data[c * 2];
      const cz = data[c * 2 + 1];
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      expect(ny).toBeGreaterThan(0);
      area += ny / 2;
    }
    expect(area).toBeCloseTo(100 - 16, 6);
  });

  it('упрощает замкнутое кольцо, сохраняя форму', () => {
    const ring = [
      { x: 0, y: 0 },
      { x: 50, y: 0.2 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const simp = simplifyClosedRing(ring, 2);
    expect(simp.length).toBeGreaterThanOrEqual(3);
    expect(simp.length).toBeLessThanOrEqual(ring.length);
    // площадь почти прямоугольник 100×100
    let s = 0;
    for (let i = 0, j = simp.length - 1; i < simp.length; j = i++) s += simp[j].x * simp[i].y - simp[i].x * simp[j].y;
    expect(Math.abs(s / 2)).toBeGreaterThan(9900);
  });
});

describe('decodeMvtTile (реальный тайл OpenFreeMap 14/9900/5139)', () => {
  const payload = decodeFixture();

  it('пустой буфер даёт пустой payload без ошибок', () => {
    const empty = decodeMvtTile(new ArrayBuffer(0), 14, 9904, 5121, { anchor: GEO_ANCHOR });
    expect(empty.buildings).toHaveLength(0);
    expect(empty.lod0).toBeNull();
    expect(empty.roads).toBeNull();
  });

  it('декодирует здания и наполняет слои', () => {
    expect(payload.featureCounts.building).toBeGreaterThan(10);
    expect(payload.buildings.length).toBeGreaterThan(10);
    expect(payload.lod0).not.toBeNull();
    expect(payload.lod1).not.toBeNull();
    expect(payload.roads).not.toBeNull();
    expect(payload.water).not.toBeNull();
    expect(payload.green).not.toBeNull();
    expect(payload.landuse).not.toBeNull();
    expect(payload.objects.length).toBeGreaterThan(30);
    expect(payload.decodeMs).toBeGreaterThan(0);
    expect(payload.featureCounts.transportation).toBeGreaterThan(10);
    // диагностика состава
    const kinds = new Map<string, number>();
    for (const o of payload.objects) kinds.set(o.kind, (kinds.get(o.kind) ?? 0) + 1);
    // eslint-disable-next-line no-console
    console.info(
      `[fixture 14/9900/5139] buildings=${payload.buildings.length} lod0=${payload.lod0?.positions.length ?? 0} lod1=${payload.lod1?.positions.length ?? 0} objects=${JSON.stringify(Object.fromEntries(kinds))} trees=${payload.trees.conifer.count}+${payload.trees.deciduous.count} decodeMs=${payload.decodeMs.toFixed(1)}`,
    );
  });

  it('все буферы корректны и индексы ссылаются на существующие объекты', () => {
    for (const [name, mesh] of Object.entries({
      lod0: payload.lod0,
      lod1: payload.lod1,
      roads: payload.roads,
      markings: payload.markings,
      rail: payload.rail,
      water: payload.water,
      green: payload.green,
      landuse: payload.landuse,
    })) {
      expectMeshValid(mesh, name);
    }
    expect(payload.lod1!.triRef.length).toBeGreaterThan(payload.lod0!.triRef.length);
    for (const r of payload.lod0!.triRef) expect(r).toBeLessThan(payload.buildings.length);
    for (const r of payload.lod1!.triRef) expect(r).toBeLessThan(payload.buildings.length);
    for (const r of payload.roads!.triRef) expect(r).toBeLessThan(payload.objects.length);
    for (const r of payload.water!.triRef) expect(r).toBeLessThan(payload.objects.length);
    // нормали стен — единичной длины
    const n = payload.lod1!.normals!;
    for (let i = 0; i + 2 < Math.min(n.length, 300); i += 3) {
      expect(Math.hypot(n[i], n[i + 1], n[i + 2])).toBeCloseTo(1, 3);
    }
  });

  it('описания зданий согласованы с геометрией и данными', () => {
    let withColour = 0;
    let withStreet = 0;
    let withPoi = 0;
    let pitched = 0;
    for (const b of payload.buildings) {
      expect(b.height).toBeGreaterThanOrEqual(2.2);
      expect(b.height).toBeLessThanOrEqual(600);
      expect(b.areaM2).toBeGreaterThan(0);
      expect(b.floorsEst).toBeGreaterThanOrEqual(1);
      expect(b.ringLength).toBeGreaterThanOrEqual(6);
      expect(b.ringOffset + b.ringLength).toBeLessThanOrEqual(payload.ringPool.length);
      expect(b.centroidLat).toBeGreaterThan(55.5);
      expect(b.centroidLat).toBeLessThan(56.0);
      expect(b.centroidLon).toBeGreaterThan(37.3);
      expect(b.centroidLon).toBeLessThan(37.9);
      if (b.hasDataColour) withColour++;
      if (b.nearestStreet) withStreet++;
      if (b.poiNames.length) withPoi++;
      if (b.roofForm !== 'flat') pitched++;
    }
    // eslint-disable-next-line no-console
    console.info(`[buildings] withColour=${withColour}/${payload.buildings.length} withStreet=${withStreet} withPoi=${withPoi} pitched=${pitched}`);
    expect(withColour + withStreet + withPoi).toBeGreaterThan(0);
    // LOD1 несёт атрибуты фасадов, LOD0 — нет
    expect(payload.lod1!.facadeUV?.length).toBe((payload.lod1!.positions.length / 3) * 2);
    expect(payload.lod1!.facadeInfo?.length).toBe((payload.lod1!.positions.length / 3) * 2);
    expect(payload.lod0!.facadeUV).toBeUndefined();
    for (const b of payload.buildings) {
      expect(b.seed).toBeGreaterThanOrEqual(0);
      expect(b.seed).toBeLessThanOrEqual(1);
    }
  });

  it('все вершины зданий находятся в границах своего тайла (нет перекрытия соседних тайлов)', () => {
    const rect = tileLocalRect(Z, TX, TY, GEO_ANCHOR);
    const pool = payload.ringPool;
    for (let i = 0; i < pool.length; i += 2) {
      expect(pool[i]).toBeGreaterThanOrEqual(rect.minX - 0.5);
      expect(pool[i]).toBeLessThanOrEqual(rect.maxX + 0.5);
      expect(pool[i + 1]).toBeGreaterThanOrEqual(rect.minZ - 0.5);
      expect(pool[i + 1]).toBeLessThanOrEqual(rect.maxZ + 0.5);
    }
  });

  it('детерминирован: повторное декодирование даёт те же данные', () => {
    const again = decodeFixture();
    expect(again.buildings.length).toBe(payload.buildings.length);
    expect(again.lod1!.positions.length).toBe(payload.lod1!.positions.length);
    for (let i = 0; i < payload.buildings.length; i++) {
      expect(again.buildings[i].style).toBe(payload.buildings[i].style);
      expect(again.buildings[i].roofForm).toBe(payload.buildings[i].roofForm);
      expect(again.buildings[i].colourCss).toBe(payload.buildings[i].colourCss);
      expect(again.buildings[i].height).toBe(payload.buildings[i].height);
    }
    expect(again.ringPool).toEqual(payload.ringPool);
  });

  it('соседние тайлы 14/9900/5139 и 14/9901/5139 не перекрываются по владению', () => {
    const east = decodeFixture(9901, 5139);
    const westRect = tileLocalRect(Z, 9900, 5139, GEO_ANCHOR);
    const eastRect = tileLocalRect(Z, 9901, 5139, GEO_ANCHOR);
    // Здания западного тайла не выходят восточнее общей границы (с допуском 0.5 м)
    for (let i = 0; i < payload.ringPool.length; i += 2) {
      expect(payload.ringPool[i]).toBeLessThanOrEqual(westRect.maxX + 0.5);
    }
    // Здания восточного тайла не выходят западнее общей границы
    for (let i = 0; i < east.ringPool.length; i += 2) {
      expect(east.ringPool[i]).toBeGreaterThanOrEqual(eastRect.minX - 0.5);
    }
    // общая граница: северо-восточный угол западного тайла совпадает с северо-западным восточного
    const ne = westRect.corners[1];
    const nw = eastRect.corners[0];
    expect(Math.hypot(ne.x - nw.x, ne.z - nw.z)).toBeLessThan(0.01);
    // здания, пересекающие границу, представлены фрагментами: каждый фрагмент лежит в своём тайле
    const westIds = new Set(payload.buildings.map((b) => b.fid));
    const shared = east.buildings.filter((b) => westIds.has(b.fid));
    for (const b of shared) {
      const xLocal = east.ringPool[b.ringOffset];
      expect(xLocal).toBeGreaterThanOrEqual(eastRect.corners[0].x - 0.5);
    }
  });
});

describe('decodeMvtTile: опции декодирования и низкие зумы', () => {
  it('z<14: здания и деревья пропускаются (на z13 в OpenMapTiles нет высот)', () => {
    const p = decodeMvtTile(fixture(TX, TY), 13, 4952, 2560, { anchor: GEO_ANCHOR });
    expect(p.buildings).toHaveLength(0);
    expect(p.lod0).toBeNull();
    expect(p.lod1).toBeNull();
    expect(p.trees.conifer.count + p.trees.deciduous.count).toBe(0);
    expect(p.lod1Included).toBe(false);
    expect(p.roads).not.toBeNull();
    expect(p.objects.length).toBeGreaterThan(30);
  });

  it('lod1:false — LOD0 строится, LOD1 отсутствует', () => {
    const p = decodeMvtTile(fixture(TX, TY), Z, TX, TY, { anchor: GEO_ANCHOR, lod1: false });
    expect(p.buildings.length).toBeGreaterThan(10);
    expect(p.lod0).not.toBeNull();
    expect(p.lod1).toBeNull();
    expect(p.lod1Included).toBe(false);
  });

  it('buildings:false — без зданий, остальные слои на месте', () => {
    const p = decodeMvtTile(fixture(TX, TY), Z, TX, TY, { anchor: GEO_ANCHOR, buildings: false });
    expect(p.buildings).toHaveLength(0);
    expect(p.lod0).toBeNull();
    expect(p.lod1).toBeNull();
    expect(p.lod1Included).toBe(false);
    expect(p.roads).not.toBeNull();
    expect(p.objects.length).toBeGreaterThan(30);
  });

  it('z14 по умолчанию: LOD1 включён и отмечен в payload', () => {
    const p = decodeFixture();
    expect(p.lod1Included).toBe(true);
    expect(p.lod1).not.toBeNull();
  });
});
