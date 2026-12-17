import { describe, expect, it } from 'vitest';
import { CITY_QUALITY } from '../app/config';
import {
  chooseTargetZoom,
  effectiveRangeM,
  groundDistanceM,
  selectTilesFromSamples,
  tileCameraMetrics,
} from './tileSelection';
import { tileGeoBounds, tileKey, tileUnitToLonLat } from './tileMath';

describe('chooseTargetZoom', () => {
  it('выбирает z14 у земли и понижает зум с высотой', () => {
    expect(chooseTargetZoom(100, 'medium')).toBe(14);
    expect(chooseTargetZoom(3600, 'medium')).toBe(14);
    expect(chooseTargetZoom(9000, 'medium')).toBe(13);
    expect(chooseTargetZoom(20000, 'medium')).toBe(12);
    expect(chooseTargetZoom(40000, 'medium')).toBe(11);
  });

  it('соблюдает пороги профилей качества', () => {
    const high = CITY_QUALITY.high;
    const low = CITY_QUALITY.low;
    expect(chooseTargetZoom(high.z14MaxHeight, 'high')).toBe(14);
    expect(chooseTargetZoom(high.z14MaxHeight + 1, 'high')).toBe(13);
    expect(chooseTargetZoom(low.z14MaxHeight + 1, 'low')).toBe(13);
    expect(chooseTargetZoom(CITY_QUALITY.medium.z13MaxHeight + 1, 'medium')).toBe(12);
  });

  it('не превышает maxZoom сервиса', () => {
    expect(chooseTargetZoom(10, 'high', 14)).toBe(14);
    expect(chooseTargetZoom(10, 'high', 12)).toBe(12);
  });
});

describe('tileCameraMetrics', () => {
  it('считает дистанцию до тайла и наклонную дальность', () => {
    const m = tileCameraMetrics(14, 9904, 5121, 55.7558, 37.6173, 100);
    expect(m.centerLat).toBeGreaterThan(55.74);
    expect(m.centerLat).toBeLessThan(55.77);
    expect(m.halfDiagM).toBeGreaterThan(500);
    expect(m.halfDiagM).toBeLessThan(1100);
    expect(m.nearestDistM).toBeGreaterThanOrEqual(0);
    expect(m.slantM).toBeGreaterThanOrEqual(100);
    expect(Math.hypot(m.centerDistM, 100)).toBeGreaterThanOrEqual(m.slantM - 1e-6);
  });
});

describe('selectTilesFromSamples', () => {
  const CENTER = { lat: 55.7558, lon: 37.6173 };

  function gridSamples(radiusM: number, weightFn?: (x: number, y: number) => number) {
    const samples = [];
    const dLat = radiusM / 111132.92;
    const dLon = radiusM / (111412.84 * Math.cos((CENTER.lat * Math.PI) / 180));
    for (let j = -2; j <= 2; j++) {
      for (let i = -2; i <= 2; i++) {
        samples.push({
          lat: CENTER.lat + (j / 2) * dLat,
          lon: CENTER.lon + (i / 2) * dLon,
          weight: weightFn ? weightFn(i, j) : 1,
        });
      }
    }
    return samples;
  }

  it('на малой высоте выбирает тайлы z14 вокруг центра Москвы, включая 14/9904/5121', () => {
    const sel = selectTilesFromSamples(
      { camLat: CENTER.lat, camLon: CENTER.lon, camHeight: 300, samples: gridSamples(1200) },
      'medium',
    );
    expect(sel.z).toBe(14);
    expect(sel.tiles.length).toBeGreaterThan(0);
    expect(sel.tiles.length).toBeLessThanOrEqual(CITY_QUALITY.medium.maxTiles);
    expect(sel.tiles.some((t) => t.key === tileKey(14, 9904, 5121))).toBe(true);
    const keys = new Set(sel.tiles.map((t) => t.key));
    expect(keys.size).toBe(sel.tiles.length);
    for (const t of sel.tiles) {
      expect(t.z).toBe(14);
      expect(t.nearestDistM).toBeLessThanOrEqual(CITY_QUALITY.medium.maxRangeM);
    }
  });

  it('с высоты 9 км переключается на z13, с 20 км — на z12', () => {
    const mid = selectTilesFromSamples(
      { camLat: CENTER.lat, camLon: CENTER.lon, camHeight: 9000, samples: gridSamples(6000) },
      'medium',
    );
    expect(mid.z).toBe(13);
    expect(mid.tiles.length).toBeGreaterThan(0);
    expect(mid.tiles.every((t) => t.z === 13)).toBe(true);

    const far = selectTilesFromSamples(
      { camLat: CENTER.lat, camLon: CENTER.lon, camHeight: 20000, samples: gridSamples(18000) },
      'medium',
    );
    expect(far.z).toBe(12);
    expect(far.tiles.length).toBeGreaterThan(0);
    expect(far.tiles.every((t) => t.z === 12)).toBe(true);
  });

  it('ограничивает число тайлов профилем качества и берёт самые весомые', () => {
    const preset = CITY_QUALITY.low;
    const samples: { lat: number; lon: number; weight: number }[] = [];
    // 16 тайлов z14 сеткой 4×4 вокруг центра Москвы (все в пределах low.maxRangeM = 6.5 км)
    let w = 0;
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        w++;
        const ll = tileUnitToLonLat(14, 9902 + dx, 5119 + dy, 2048, 2048);
        samples.push({ lat: ll.lat, lon: ll.lon, weight: w });
      }
    }
    const cam = tileUnitToLonLat(14, 9904, 5121, 2048, 2048);
    const sel = selectTilesFromSamples(
      { camLat: cam.lat, camLon: cam.lon, camHeight: 500, samples },
      'low',
    );
    expect(sel.tiles).toHaveLength(preset.maxTiles);
    // первые в списке — с наибольшим весом
    for (let i = 1; i < sel.tiles.length; i++) {
      expect(sel.tiles[i - 1].weight).toBeGreaterThanOrEqual(sel.tiles[i].weight);
    }
    expect(sel.tiles[0].weight).toBe(16);
  });

  it('возвращает пустой выбор, если все точки дальше maxRange', () => {
    const farSamples = [
      { lat: CENTER.lat + 0.3, lon: CENTER.lon + 0.3, weight: 1 },
      { lat: CENTER.lat - 0.3, lon: CENTER.lon - 0.3, weight: 1 },
    ];
    const sel = selectTilesFromSamples(
      { camLat: CENTER.lat, camLon: CENTER.lon, camHeight: 500, samples: farSamples },
      'medium',
    );
    expect(sel.z).toBeNull();
    expect(sel.tiles).toHaveLength(0);
  });

  it('groundDistanceM даёт правдоподобные расстояния', () => {
    expect(groundDistanceM(55.75, 37.6, 55.76, 37.6)).toBeGreaterThan(1100);
    expect(groundDistanceM(55.75, 37.6, 55.76, 37.6)).toBeLessThan(1120);
    expect(groundDistanceM(55.75, 37.6, 55.75, 37.6)).toBe(0);
  });

  it('effectiveRangeM расширяет дальность для обзорных z13/z12 и ограничивает её', () => {
    expect(effectiveRangeM(3600, 'medium', 14)).toBe(CITY_QUALITY.medium.maxRangeM);
    expect(effectiveRangeM(12000, 'medium', 13)).toBeGreaterThan(CITY_QUALITY.medium.maxRangeM);
    expect(effectiveRangeM(24000, 'medium', 12)).toBeGreaterThan(12000);
    expect(effectiveRangeM(100000, 'high', 11)).toBeLessThanOrEqual(32000);
  });

  it('на высоте 9 км (z13) выбирает тайлы у центра экрана, а не только у нижнего края', () => {
    // Точка в 11.5 км к северу — примерно центр экрана при высоте 9 км и наклоне -38°
    const target = { lat: CENTER.lat + 11500 / 111132.92, lon: CENTER.lon };
    const samples = [
      { lat: target.lat, lon: target.lon, weight: 1 },
      { lat: target.lat + 0.01, lon: CENTER.lon, weight: 1 },
      { lat: CENTER.lat + 6000 / 111132.92, lon: CENTER.lon, weight: 1 },
    ];
    const sel = selectTilesFromSamples(
      { camLat: CENTER.lat, camLon: CENTER.lon, camHeight: 9000, samples },
      'medium',
    );
    expect(sel.z).toBe(13);
    expect(sel.tiles.length).toBeGreaterThan(0);
    const f = { x: ((target.lon + 180) / 360) * 2 ** 13, y: 0 };
    void f;
    const targetTile = sel.tiles.find((t) => {
      const b = tileGeoBounds(13, t.x, t.y);
      return target.lat <= b.north && target.lat >= b.south && target.lon <= b.east && target.lon >= b.west;
    });
    expect(targetTile).toBeDefined();
  });

  it('на высоте 20 км (z12) дальний обзор тоже выбирает тайлы', () => {
    const samples = [];
    const dLat = 9000 / 111132.92;
    for (let j = -1; j <= 3; j++) {
      for (let i = -2; i <= 2; i++) {
        samples.push({ lat: CENTER.lat + j * dLat, lon: CENTER.lon + i * dLat, weight: 1 });
      }
    }
    const sel = selectTilesFromSamples(
      { camLat: CENTER.lat, camLon: CENTER.lon, camHeight: 20000, samples },
      'medium',
    );
    expect(sel.z).toBe(12);
    expect(sel.tiles.length).toBeGreaterThan(0);
    expect(sel.tiles.length).toBeLessThanOrEqual(CITY_QUALITY.medium.maxTiles);
  });
});
