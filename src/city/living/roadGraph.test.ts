import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GEO_ANCHOR } from '../../app/config';
import { decodeMvtTile } from '../decodeTile';
import type { TilePayload } from '../types';
import { LivingCity, type LivingAgentSystem, type LivingUpdateFrame } from './LivingCity';
import { planarLength, projectOnSegment, sampleRoadSegment, yawForDirection } from './roadGraph';

const fixture = (x: number, y: number): ArrayBuffer => {
  const path = fileURLToPath(new URL(`../__fixtures__/tile-z14-x${x}-y${y}.pbf`, import.meta.url));
  const buf = readFileSync(path);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

function decodeFixture(x = 9900, y = 5139): TilePayload {
  return decodeMvtTile(fixture(x, y), 14, x, y, { anchor: GEO_ANCHOR });
}

describe('геометрия дорожной сети LivingCity', () => {
  it('sampleRoadSegment: середина, правая сторона и ориентация', () => {
    const s = sampleRoadSegment(0, 0, 0, 10, 2, 0, 0.5, 0);
    expect(s).not.toBeNull();
    expect(s!.x).toBeCloseTo(5, 9);
    expect(s!.y).toBeCloseTo(1, 9);
    expect(s!.z).toBeCloseTo(0, 9);
    expect(s!.dirX).toBeCloseTo(1, 9);
    expect(s!.dirZ).toBeCloseTo(0, 9);
    expect(s!.heading).toBeCloseTo(0, 9);
    expect(s!.yaw).toBeCloseTo(0, 9);

    // Для движения на восток «вправо» — юг (+Z в Three-системе X восток, Z юг)
    const r = sampleRoadSegment(0, 0, 0, 10, 0, 0, 0.5, 2);
    expect(r!.z).toBeCloseTo(2, 9);
    expect(r!.x).toBeCloseTo(5, 9);

    // Движение на юг: heading = +π/2, yaw = −π/2; поворот локального +X даёт (0, +1) в XZ
    const south = sampleRoadSegment(0, 0, 0, 0, 0, 10, 0.25, 0)!;
    expect(south.heading).toBeCloseTo(Math.PI / 2, 9);
    expect(south.yaw).toBeCloseTo(-Math.PI / 2, 9);
    expect(Math.cos(south.yaw)).toBeCloseTo(0, 9);
    expect(-Math.sin(south.yaw)).toBeCloseTo(1, 9);

    // t ограничивается [0,1], вырожденный отрезок → null
    expect(sampleRoadSegment(0, 0, 0, 4, 0, 0, 5, 0)!.x).toBeCloseTo(4, 9);
    expect(sampleRoadSegment(1, 1, 1, 1, 1, 1, 0.5, 0)).toBeNull();
  });

  it('yawForDirection согласован с поворотом вокруг +Y в Three.js', () => {
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
      [0.6, -0.8],
    ]) {
      const len = Math.hypot(dx, dz);
      const ux = dx / len;
      const uz = dz / len;
      const yaw = yawForDirection(ux, uz);
      expect(Math.cos(yaw)).toBeCloseTo(ux, 9);
      expect(-Math.sin(yaw)).toBeCloseTo(uz, 9);
    }
  });

  it('projectOnSegment: параметр, расстояние и знак бокового смещения', () => {
    const a = projectOnSegment(3, 2, 0, 0, 10, 0);
    expect(a.t).toBeCloseTo(0.3, 9);
    expect(a.distM).toBeCloseTo(2, 9);
    expect(a.side).toBeCloseTo(2, 9);
    const b = projectOnSegment(-5, -1, 0, 0, 10, 0);
    expect(b.t).toBe(0);
    expect(b.distM).toBeCloseTo(Math.hypot(5, 1), 9);
    expect(planarLength(0, 0, 3, 4)).toBeCloseTo(5, 9);
  });
});

describe('LivingCity: сеть из реального тайла OpenFreeMap и реестр систем', () => {
  const payload = decodeFixture();
  const rn = payload.roadNetwork;

  it('дорожная сеть, ж/д и узлы согласованы с objects', () => {
    expect(rn.segmentCount).toBeGreaterThan(0);
    expect(rn.segments.length).toBe(rn.segmentCount * 8);
    expect(rn.segmentRef.length).toBe(rn.segmentCount);
    for (let i = 0; i < rn.segmentCount; i++) {
      const o = i * 8;
      const seg = rn.segments;
      for (let k = 0; k < 6; k++) expect(Number.isFinite(seg[o + k])).toBe(true);
      const len = Math.hypot(seg[o + 3] - seg[o], seg[o + 5] - seg[o + 2]);
      expect(len).toBeGreaterThan(0.05);
      expect(seg[o + 6]).toBeGreaterThan(0);
      expect(seg[o + 7]).toBeGreaterThanOrEqual(1);
      expect(seg[o + 7]).toBeLessThanOrEqual(9);
      const ref = rn.segmentRef[i];
      expect(ref).toBeLessThan(payload.objects.length);
      expect(payload.objects[ref].kind).toBe('road');
    }
    expect(rn.nodes.length).toBe(rn.nodeCount * 3);
    for (let i = 0; i < rn.nodes.length; i++) expect(Number.isFinite(rn.nodes[i])).toBe(true);
    expect(rn.railSegmentCount).toBeGreaterThan(0);
    expect(rn.railSegments.length).toBe(rn.railSegmentCount * 7);
    for (let i = 0; i < rn.railSegments.length; i++) expect(Number.isFinite(rn.railSegments[i])).toBe(true);
  });

  it('остановки и фонари: размеры массивов, конечные углы, привязка к улицам', () => {
    expect(payload.stops.length).toBeGreaterThan(0);
    for (const s of payload.stops) {
      expect(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z)).toBe(true);
      expect(Number.isFinite(s.yaw)).toBe(true);
      expect(Math.abs(s.yaw)).toBeLessThanOrEqual(Math.PI * 2 + 1e-6);
    }
    expect(payload.lamps.count).toBeGreaterThan(0);
    expect(payload.lamps.count).toBeLessThanOrEqual(160);
    expect(payload.lamps.xyz.length).toBe(payload.lamps.count * 3);
    expect(payload.lamps.yaw.length).toBe(payload.lamps.count);
    for (let i = 0; i < payload.lamps.xyz.length; i++) expect(Number.isFinite(payload.lamps.xyz[i])).toBe(true);
    for (let i = 0; i < payload.lamps.yaw.length; i++) expect(Number.isFinite(payload.lamps.yaw[i])).toBe(true);

    // Фонари стоят у дорог: каждый — в пределах 15 м от найденного отрезка
    const city = new LivingCity();
    city.addTile(payload);
    city.setDisplayedTiles(new Set([payload.key]));
    for (let i = 0; i < payload.lamps.count; i++) {
      const near = city.nearestRoadSegment(payload.lamps.xyz[i * 3], payload.lamps.xyz[i * 3 + 2], 15, { minRank: 4 });
      expect(near, `фонарь ${i} вне дороги`).not.toBeNull();
      expect(near!.rank).toBeGreaterThanOrEqual(4);
    }
    city.dispose();
  });

  it('nearestRoadSegment / nearestNode находят реальные объекты сети', () => {
    const city = new LivingCity();
    city.addTile(payload);
    city.setDisplayedTiles(new Set([payload.key]));

    const seg0 = {
      ax: rn.segments[0],
      az: rn.segments[2],
      bx: rn.segments[3],
      bz: rn.segments[5],
    };
    const mx = (seg0.ax + seg0.bx) / 2;
    const mz = (seg0.az + seg0.bz) / 2;
    const near = city.nearestRoadSegment(mx, mz, 5);
    expect(near).not.toBeNull();
    expect(near!.tileKey).toBe(payload.key);
    const proj = projectOnSegment(mx, mz, near!.ax, near!.az, near!.bx, near!.bz);
    expect(proj.distM).toBeLessThan(1e-6);

    if (rn.nodeCount > 0) {
      const nx = rn.nodes[0];
      const nz = rn.nodes[2];
      const node = city.nearestNode(nx, nz, 1);
      expect(node).not.toBeNull();
      expect(node!.x).toBeCloseTo(nx, 6);
      expect(node!.z).toBeCloseTo(nz, 6);
      expect(node!.distM).toBeLessThan(1e-6);
    } else {
      expect(city.nearestNode(0, 0, 1)).toBeNull();
    }
    city.dispose();
  });

  it('реестр систем: регистрация, дубликаты, кадровые обновления, вытеснение тайлов', () => {
    const city = new LivingCity();
    city.addTile(payload);
    const frames: LivingUpdateFrame[] = [];
    const shown: string[][] = [];
    let attached = false;
    let disposed = false;
    const system: LivingAgentSystem = {
      name: 'test-system',
      attach: () => {
        attached = true;
      },
      setDisplayedTiles: (keys) => shown.push([...keys]),
      update: (f) => frames.push(f),
      dispose: () => {
        disposed = true;
      },
    };
    city.registerSystem(system);
    expect(attached).toBe(true);
    expect(() => city.registerSystem({ ...system })).toThrow();
    city.setDisplayedTiles(new Set([payload.key]));
    expect(shown.at(-1)).toEqual([payload.key]);
    const frame: LivingUpdateFrame = { time: 1.5, dt: 0.016, night: 0.5, cameraHeight: 120 };
    city.update(frame);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toBe(frame);

    const st = city.getStats();
    expect(st.tiles).toBe(1);
    expect(st.displayedTiles).toBe(1);
    expect(st.roadSegments).toBe(rn.segmentCount);
    expect(st.roadNodes).toBe(rn.nodeCount);
    expect(st.railSegments).toBe(rn.railSegmentCount);
    expect(st.stops).toBe(payload.stops.length);
    expect(st.systems).toEqual(['test-system']);

    city.removeTile(payload.key);
    expect(city.getStats().tiles).toBe(0);
    expect(city.getNetwork(payload.key)).toBeUndefined();

    city.unregisterSystem('test-system');
    expect(disposed).toBe(true);
    expect(city.getSystemNames()).toEqual([]);
    city.dispose();
  });
});
