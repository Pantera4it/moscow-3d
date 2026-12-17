import { describe, expect, it } from 'vitest';
import type { BuildingInfo } from './types';
import { auditBuildings, type AuditTileInput } from './buildingAudit';

function makeBuilding(over: Partial<BuildingInfo>): BuildingInfo {
  return {
    fid: 1,
    height: 20,
    rawHeight: 20,
    minHeight: 0,
    isPart: false,
    hide3d: false,
    clipped: false,
    hasDataHeight: true,
    hasDataColour: false,
    colourCss: '#aaaaaa',
    seed: 0.5,
    areaM2: 100,
    centroidLat: 55.75,
    centroidLon: 37.62,
    floorsEst: 6,
    style: 'panel',
    roofForm: 'flat',
    eaveHeight: 20,
    groundY: 0,
    poiNames: [],
    poiClasses: [],
    houseNumber: null,
    nearestStreet: null,
    nearestStreetClass: null,
    nearestStreetDistM: null,
    ringOffset: 0,
    ringLength: 8,
    ...over,
  };
}

describe('D5: аудит зданий', () => {
  it('находит дубликат, некорректный контур, часть, здание без высоты и выход геометрии за контур', () => {
    // Пул колец: [0] квадрат 10×10 A; [8] вырожденный контур (прямая); [14] квадрат 30×30 (часть)
    const pool = new Float32Array([
      0, 0, 10, 0, 10, 10, 0, 10,
      0, 0, 1, 0, 2, 0,
      100, 100, 130, 100, 130, 130, 100, 130,
      200, 200, 210, 200, 210, 210, 200, 210,
    ]);
    const buildings: BuildingInfo[] = [
      makeBuilding({ fid: 101, ringOffset: 0, ringLength: 8, height: 20, rawHeight: 20, areaM2: 100 }),
      // Дубликат A с почти той же высотой
      makeBuilding({ fid: 102, ringOffset: 0, ringLength: 8, height: 20.1, rawHeight: 20.1, areaM2: 100 }),
      // Вырожденный контур (нулевая площадь)
      makeBuilding({ fid: 103, ringOffset: 8, ringLength: 6, height: 15, rawHeight: 15, areaM2: 0 }),
      // Часть 3D-модели — не должна считаться дубликатом/пересечением
      makeBuilding({ fid: 104, ringOffset: 14, ringLength: 8, height: 10, rawHeight: 10, areaM2: 900, isPart: true, minHeight: 5 }),
      // Здание без render_height (визуальная оценка 8 м)
      makeBuilding({ fid: 105, ringOffset: 22, ringLength: 8, height: 8, rawHeight: 0, areaM2: 100, hasDataHeight: false }),
    ];
    // LOD0: два треугольника — первый внутри контура A (центр 5;5), второй далеко вне (50;50)
    const lod0Positions = new Float32Array([
      5, 0, 5, 6, 0, 5, 5, 0, 6,
      50, 0, 50, 51, 0, 50, 50, 0, 51,
    ]);
    const tile: AuditTileInput = {
      key: '14/1/1',
      buildings,
      ringPool: pool,
      lod0Positions,
      triRef0: new Uint32Array([0, 0]),
      lod1Positions: null,
      triRef1: null,
    };
    const report = auditBuildings([tile]);
    expect(report.tiles).toBe(1);
    expect(report.buildings).toBe(5);
    expect(report.parts).toBe(1);
    expect(report.invalidContours).toBe(1);
    expect(report.duplicateCandidates).toBe(1);
    expect(report.suspiciousOverlaps).toBe(0);
    expect(report.outOfContour).toBe(1);
    expect(report.outOfContourChecked).toBe(2);
    expect(report.defaultHeight).toBe(1);
    expect(report.maxHeight).toBeCloseTo(20.1, 6);
    expect(report.samples.some((s) => s.kind === 'duplicate' && s.tileKey === '14/1/1' && s.buildingIndex === 0)).toBe(true);
    expect(report.samples.some((s) => s.kind === 'invalid-contour' && s.fid === 103)).toBe(true);
    expect(report.samples.some((s) => s.kind === 'out-of-contour')).toBe(true);
    expect(report.perTile[0].buildings).toBe(5);
  });
});
