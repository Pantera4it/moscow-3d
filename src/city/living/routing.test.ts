import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { GEO_ANCHOR } from '../../app/config';
import { decodeMvtTile } from '../decodeTile';
import { geodeticToThreeLocal } from '../../three/GeoMath';
import { tileGeoBounds } from '../tileMath';
import type { MetroFile } from '../../world/types';
import { buildLaneGraph, type LaneGraph } from './graph';
import { routeByCar, routeByMetro, routeSurfaceUnavailable, routeWalking } from './routing';

let graph: LaneGraph;
let bounds: ReturnType<typeof tileGeoBounds>;
let metro: MetroFile;

beforeAll(() => {
  const fixturePath = fileURLToPath(new URL('../__fixtures__/tile-z14-x9900-y5139.pbf', import.meta.url));
  const buf = readFileSync(fixturePath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const payload = decodeMvtTile(ab, 14, 9900, 5139, { anchor: GEO_ANCHOR });
  bounds = tileGeoBounds(14, 9900, 5139);
  const c = geodeticToThreeLocal(bounds.centerLat, bounds.centerLon, 0, GEO_ANCHOR);
  graph = buildLaneGraph(
    [{ key: '14/9900/5139', data: payload.roadNetwork, objects: payload.objects, stops: payload.stops, centerX: c.x, centerZ: c.z }],
    { centerX: c.x, centerZ: c.z, radiusM: 3000, version: 1 },
  );
  const metroPath = fileURLToPath(new URL('../../../public/data/metro.json', import.meta.url));
  metro = JSON.parse(readFileSync(metroPath, 'utf8')) as MetroFile;
});

describe('D4: маршруты по загруженной дорожной сети (фикстурный тайл)', () => {
  it('автомобильный маршрут строится между точками рядом с центром тайла', () => {
    const r = routeByCar(graph, bounds.centerLat, bounds.centerLon, bounds.centerLat + 0.002, bounds.centerLon + 0.002);
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('car');
    expect(r.distanceM).toBeGreaterThan(50);
    expect(r.durationMin).toBeGreaterThan(0);
    expect(r.path.length).toBeGreaterThanOrEqual(2);
    expect(r.warnings.length).toBeGreaterThan(0);
    expect(r.color).toBe('#ff9d4d');
    for (const p of r.path) {
      expect(Number.isFinite(p.lat) && Number.isFinite(p.lon)).toBe(true);
    }
  });

  it('автомобильный маршрут честно отказывает для точек вне загруженной сети', () => {
    const r = routeByCar(graph, 55.7518, 37.6176, 55.7601, 37.6186);
    expect(r.ok).toBe(false);
    expect(r.path.length).toBe(0);
    expect(r.warnings[0]).toMatch(/дорожной сети/);
  });

  it('пеший маршрут строится по тротуарной сети', () => {
    const r = routeWalking(graph, bounds.centerLat, bounds.centerLon, bounds.centerLat + 0.002, bounds.centerLon + 0.002);
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('walk');
    expect(r.distanceM).toBeGreaterThan(50);
    expect(r.path.length).toBeGreaterThanOrEqual(2);
    expect(r.warnings.join(' ')).toMatch(/тротуар/);
  });

  it('пеший маршрут отказывает, если точки слишком далеко от сети', () => {
    const r = routeWalking(graph, 55.7518, 37.6176, 55.7601, 37.6186);
    expect(r.ok).toBe(false);
    expect(r.warnings[0]).toMatch(/тротуарной/);
  });
});

describe('D4: маршрут на метро и честный отказ для наземного ОТ', () => {
  it('метро: Кремль → ВДНХ строится по справочной сети', () => {
    const r = routeByMetro(metro, 55.7518, 37.6176, 55.8259, 37.6324);
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('metro');
    expect(r.distanceM).toBeGreaterThan(5000);
    expect(r.steps.length).toBeGreaterThanOrEqual(3);
    expect(r.steps[0]).toMatch(/Пешком до станции/);
    expect(r.path.length).toBeGreaterThanOrEqual(3);
    expect(r.warnings.join(' ')).toMatch(/метро legacy/);
  });

  it('метро: Кремль → Большой театр использует близкую пересадку и не делает круг', () => {
    const r = routeByMetro(metro, 55.7518, 37.6176, 55.7601, 37.6186);
    expect(r.ok).toBe(true);
    expect(r.distanceM).toBeLessThan(4000);
    expect(r.steps.some((s) => s.startsWith('Линия «') || s.startsWith('Пересадка'))).toBe(true);
  });

  it('наземный общественный транспорт явно помечен как недоступный', () => {
    const r = routeSurfaceUnavailable('Кремль', 'ВДНХ');
    expect(r.ok).toBe(false);
    expect(r.mode).toBe('surface');
    expect(r.warnings[0]).toMatch(/наземном общественном транспорте/);
    expect(r.path.length).toBe(0);
  });
});
