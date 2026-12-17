import { describe, expect, it } from 'vitest';
import { assignTramRouteRefs, type RailLine, type TramRouteGeometry } from './railNetwork';

function makeLine(length: number, opts?: { z?: number }): RailLine {
  const z = opts?.z ?? 0;
  return {
    id: 0,
    kind: 2,
    name: null,
    tileKey: 'test',
    x: new Float32Array([0, length]),
    y: new Float32Array([2, 2]),
    z: new Float32Array([z, z]),
    cum: new Float32Array([0, length]),
    length,
    stops: [],
    distToCenter: 0,
    loop: false,
    routeRefs: [],
  };
}

function routeAlongX(ref: string, from: number, to: number, z = 0, step = 20): TramRouteGeometry {
  const points: { x: number; z: number }[] = [];
  for (let x = from; x <= to; x += step) points.push({ x, z });
  return { ref, name: `Маршрут ${ref}`, points };
}

describe('D6: сопоставление трамвайных маршрутов OSM с линиями', () => {
  it('назначает номер маршрута линии, идущей вдоль его геометрии', () => {
    const line = makeLine(1000);
    const far = makeLine(1000, { z: 400 });
    far.id = 1;
    const refs = assignTramRouteRefs([line, far], [routeAlongX('А', 0, 1000)]);
    expect(line.routeRefs).toEqual(['А']);
    expect(far.routeRefs).toEqual([]);
    expect(refs).toEqual(['А']);
  });

  it('не назначает маршрут при малом перекрытии и принимает частичное (>=40%)', () => {
    const line = makeLine(1000);
    const partial = routeAlongX('7', 0, 500);
    const tiny = routeAlongX('50', 0, 90);
    const refs = assignTramRouteRefs([line], [partial, tiny]);
    expect(line.routeRefs).toEqual(['7']);
    expect(refs).toEqual(['7']);
  });

  it('сохраняет номера в естественном порядке и не трогает железнодорожные линии', () => {
    const tram = makeLine(1000);
    const rail = makeLine(1000);
    rail.kind = 1;
    const refs = assignTramRouteRefs([tram, rail], [routeAlongX('т2', 0, 1000), routeAlongX('7', 0, 1000)]);
    expect(tram.routeRefs).toEqual(['7', 'т2']);
    expect(rail.routeRefs).toEqual([]);
    expect(refs).toEqual(['7', 'т2']);
  });
});
