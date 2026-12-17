import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GEO_ANCHOR } from '../app/config';
import { clipAndExtendSegment, decodeMvtTile } from './decodeTile';
import { roadStyle } from './palette';

const fixture = (x: number, y: number): ArrayBuffer => {
  const path = fileURLToPath(new URL(`./__fixtures__/tile-z14-x${x}-y${y}.pbf`, import.meta.url));
  const buf = readFileSync(path);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

describe('D6: декодер городской инфраструктуры', () => {
  const payload = decodeMvtTile(fixture(9900, 5139), 14, 9900, 5139, { anchor: GEO_ANCHOR, lod1: false, trees: false });

  it('извлекает подписи улиц с корректным направлением и рангом', () => {
    expect(payload.streetLabels.length).toBeGreaterThan(0);
    for (const s of payload.streetLabels) {
      expect(s.name.length).toBeGreaterThan(0);
      expect(Number.isFinite(s.x) && Number.isFinite(s.z)).toBe(true);
      expect(Math.hypot(s.dirX, s.dirZ)).toBeGreaterThan(0.9);
      expect(s.lengthM).toBeGreaterThan(25);
      expect(s.rank).toBeGreaterThanOrEqual(1);
    }
    // подписи уникальны по названию в пределах тайла (оставлена самая длинная часть)
    const names = payload.streetLabels.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('извлекает реальные адресные точки housenumber с улицами', () => {
    expect(payload.addressPoints.length).toBeGreaterThan(0);
    const withNum = payload.addressPoints.filter((p) => p.housenumber.length > 0);
    expect(withNum.length).toBe(payload.addressPoints.length);
    expect(payload.addressPoints.some((p) => p.street && p.street.length > 0)).toBe(true);
  });

  it('не создаёт выдуманных трамвайных путей там, где их нет в данных', () => {
    // в fixture 14/9900/5139 есть только railway/subway, трамвайных линий нет
    expect(payload.tramPoles.count).toBe(0);
    expect(payload.tramCatenary?.positions.length ?? 0).toBe(0);
    expect(payload.tramRail?.positions.length ?? 0).toBe(0);
  });

  it('расширяет отрезки на границе тайла (шов без разрыва) и не трогает внутренние', () => {
    const mpU = 0.55;
    const seam = clipAndExtendSegment(-10, 2048, 40, 2048, mpU);
    expect(seam).not.toBeNull();
    expect(seam![0]).toBeLessThan(-0.8 / mpU + 1e-6);
    expect(seam![2]).toBeCloseTo(40, 5);
    const inner = clipAndExtendSegment(100, 100, 200, 100, mpU);
    expect(inner).toEqual([100, 100, 200, 100]);
  });

  it('различает типы дорог визуально: велодорожка, пешеходная и дворовый проезд', () => {
    const cycle = roadStyle('path', 'cycleway', null);
    const footway = roadStyle('path', 'footway', null);
    const driveway = roadStyle('service', '', null, 'driveway');
    const parking = roadStyle('service', '', null, 'parking_aisle');
    expect(cycle).not.toBeNull();
    expect(footway).not.toBeNull();
    expect(cycle!.colour).not.toBe(footway!.colour);
    expect(cycle!.colour).toBe('#5f9c84');
    expect(driveway!.widthM).toBeLessThan(4.4);
    expect(parking!.widthM).toBeLessThan(driveway!.widthM);
    expect(driveway!.colour).not.toBe(parking!.colour);
    // неизвестные служебные классы не отбрасываются
    const unknown = roadStyle('minor_construction', '', null);
    expect(unknown).not.toBeNull();
  });
});
