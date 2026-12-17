import { describe, expect, it } from 'vitest';
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import {
  WGS84_A,
  WGS84_B,
  applyAffine,
  cesiumCameraPose,
  crossVec3,
  dotVec3,
  ecefToEnuDelta,
  ecefToGeodetic,
  enuBasis,
  enuVectorToEcef,
  geoRootMatrix,
  geodeticToEcef,
  geodeticToEnu,
  geodeticToThreeLocal,
  headingPitchToEnu,
  lengthVec3,
  subVec3,
  threeLocalToGeodetic,
  type CameraEcef,
  type GeoOrigin,
  type Vec3,
} from './GeoMath';

const MOSCOW = { lat: 55.7558, lon: 37.6173, h: 0 } as const;

function expectVecClose(actual: Vec3, expected: Vec3, eps = 1e-6): void {
  expect(Math.abs(actual.x - expected.x)).toBeLessThan(eps);
  expect(Math.abs(actual.y - expected.y)).toBeLessThan(eps);
  expect(Math.abs(actual.z - expected.z)).toBeLessThan(eps);
}

describe('WGS84 ↔ ECEF', () => {
  it('даёт эталонные точки на экваторе и полюсе', () => {
    expectVecClose(geodeticToEcef(0, 0, 0), { x: WGS84_A, y: 0, z: 0 }, 1e-6);
    expectVecClose(geodeticToEcef(0, 90, 0), { x: 0, y: WGS84_A, z: 0 }, 1e-6);
    expectVecClose(geodeticToEcef(90, 0, 0), { x: 0, y: 0, z: WGS84_B }, 1e-6);
    expectVecClose(geodeticToEcef(-90, 45, 0), { x: 0, y: 0, z: -WGS84_B }, 1e-6);
  });

  it('обратное преобразование восстанавливает широту, долготу и высоту', () => {
    const samples = [
      { lat: 55.7558, lon: 37.6173, h: 0 },
      { lat: 55.7518, lon: 37.6176, h: 150 },
      { lat: 55.8264, lon: 37.6324, h: 2400 },
      { lat: 55.57, lon: 37.37, h: -80 },
      { lat: -33.8688, lon: 151.2093, h: 58 },
      { lat: 0.0001, lon: -179.9999, h: 12000 },
    ];
    for (const s of samples) {
      const back = ecefToGeodetic(geodeticToEcef(s.lat, s.lon, s.h));
      expect(back.lat).toBeCloseTo(s.lat, 9);
      expect(back.lon).toBeCloseTo(s.lon, 9);
      expect(back.h).toBeCloseTo(s.h, 5);
    }
  });
});

describe('локальная система ENU', () => {
  it('базис ортонормирован и правый (E × N = U)', () => {
    const b = enuBasis(55.7558, 37.6173);
    for (const v of [b.east, b.north, b.up]) expect(lengthVec3(v)).toBeCloseTo(1, 12);
    expect(dotVec3(b.east, b.north)).toBeCloseTo(0, 12);
    expect(dotVec3(b.east, b.up)).toBeCloseTo(0, 12);
    expect(dotVec3(b.north, b.up)).toBeCloseTo(0, 12);
    expectVecClose(crossVec3(b.east, b.north), b.up, 1e-12);
  });

  it('точка севернее начала имеет положительную северную компоненту', () => {
    const enu = geodeticToEnu(MOSCOW.lat + 0.01, MOSCOW.lon, 0, MOSCOW);
    expect(enu.n).toBeGreaterThan(1100);
    expect(Math.abs(enu.e)).toBeLessThan(0.01);
    expect(enu.u).toBeLessThan(0); // поверхность эллипсоида изгибается вниз
  });

  it('geodetic → ENU → geodetic замыкается с миллиметровой точностью', () => {
    const origin: GeoOrigin = { lat: 55.7558, lon: 37.6173, h: 120 };
    const points = [
      { lat: 55.7518, lon: 37.6176, h: 20 },
      { lat: 55.8264, lon: 37.6324, h: 300 },
      { lat: 55.7005, lon: 37.5306, h: -40 },
      { lat: 55.86, lon: 37.47, h: 1500 },
    ];
    for (const p of points) {
      const local = geodeticToThreeLocal(p.lat, p.lon, p.h, origin);
      const back = threeLocalToGeodetic(local, origin);
      expect(back.lat).toBeCloseTo(p.lat, 9);
      expect(back.lon).toBeCloseTo(p.lon, 9);
      expect(back.h).toBeCloseTo(p.h, 4);
    }
  });

  it('точка прямо над камерой лежит на оси +Y локальной системы', () => {
    const camOrigin: GeoOrigin = { lat: 55.75, lon: 37.62, h: 0 };
    const local = geodeticToThreeLocal(55.75, 37.62, 1234.5, camOrigin);
    expect(local.x).toBeCloseTo(0, 6);
    expect(local.y).toBeCloseTo(1234.5, 6);
    expect(local.z).toBeCloseTo(0, 6);
  });
});

describe('floating origin (якорь → текущее начало)', () => {
  it('совпадает с прямым пересчётом точки в новой системе координат', () => {
    const anchor: GeoOrigin = { lat: 55.7558, lon: 37.6173, h: 0 };
    const origins: GeoOrigin[] = [
      { lat: 55.7518, lon: 37.6176, h: 0 },
      { lat: 55.8264, lon: 37.6324, h: 0 },
      { lat: 55.57, lon: 37.37, h: 0 },
      { lat: 55.9, lon: 37.9, h: 0 },
    ];
    const targets = [
      { lat: 55.7525, lon: 37.6231, h: 120 },
      { lat: 55.7492, lon: 37.539, h: 373 },
      { lat: 55.7033, lon: 37.5306, h: 240 },
      { lat: 55.66, lon: 37.75, h: 15 },
    ];
    for (const origin of origins) {
      const transform = geoRootMatrix(anchor, origin);
      // Жёсткость: длины и углы сохраняются, определитель +1
      const r = transform.rotation;
      const det =
        r[0] * (r[4] * r[8] - r[5] * r[7]) - r[1] * (r[3] * r[8] - r[5] * r[6]) + r[2] * (r[3] * r[7] - r[4] * r[6]);
      expect(det).toBeCloseTo(1, 10);
      for (const t of targets) {
        const pAnchor = geodeticToThreeLocal(t.lat, t.lon, t.h, anchor);
        const viaRoot = applyAffine(transform, pAnchor);
        const direct = geodeticToThreeLocal(t.lat, t.lon, t.h, origin);
        expectVecClose(viaRoot, direct, 1e-5);
      }
    }
  });

  it('при совпадении якоря и начала даёт единичную матрицу', () => {
    const t = geoRootMatrix(MOSCOW, MOSCOW);
    expectVecClose(t.translation, { x: 0, y: 0, z: 0 }, 1e-9);
    const r = t.rotation;
    expect(r[0]).toBeCloseTo(1, 12);
    expect(r[4]).toBeCloseTo(1, 12);
    expect(r[8]).toBeCloseTo(1, 12);
    expect(r[1]).toBeCloseTo(0, 12);
    expect(r[3]).toBeCloseTo(0, 12);
  });
});

describe('синхронизация камеры Cesium → Three.js', () => {
  function makeCameraEcef(enuOrigin: GeoOrigin, camEnu: { e: number; n: number; u: number }, heading: number, pitch: number, fovYDeg: number) {
    const basis = enuBasis(enuOrigin.lat, enuOrigin.lon);
    const groundEcef = geodeticToEcef(enuOrigin.lat, enuOrigin.lon, enuOrigin.h);
    const position = {
      x: groundEcef.x + camEnu.e * basis.east.x + camEnu.n * basis.north.x + camEnu.u * basis.up.x,
      y: groundEcef.y + camEnu.e * basis.east.y + camEnu.n * basis.north.y + camEnu.u * basis.up.y,
      z: groundEcef.z + camEnu.e * basis.east.z + camEnu.n * basis.north.z + camEnu.u * basis.up.z,
    };
    const dirs = headingPitchToEnu(heading, pitch);
    const toEcef = (v: { e: number; n: number; u: number }): Vec3 => enuVectorToEcef(v, basis);
    const camera: CameraEcef = {
      position,
      direction: toEcef(dirs.forward),
      up: toEcef(dirs.up),
      right: toEcef(dirs.right),
    };
    return { camera, fovYRad: (fovYDeg * Math.PI) / 180 };
  }

  it('пиксельная проекция точки в Three совпадает с аналитической проекцией камеры Cesium', () => {
    const anchor: GeoOrigin = { lat: 55.7558, lon: 37.6173, h: 0 };
    // Камера в 2 км от якоря — проверяем именно плавающее начало, а не тривиальный случай origin = anchor
    const enuOrigin: GeoOrigin = { lat: 55.742, lon: 37.605, h: 0 };
    const camEnu = { e: 180, n: -260, u: 950 };
    const heading = 0.42;
    const pitch = -0.48;
    const fovYDeg = 48;
    const { camera, fovYRad } = makeCameraEcef(enuOrigin, camEnu, heading, pitch, fovYDeg);

    // Точка — шпиль / верх ориентира рядом с Кремлём
    const target = { lat: 55.7525, lon: 37.6231, h: 120 };
    const targetEcef = geodeticToEcef(target.lat, target.lon, target.h);

    // --- Эталон: проекция по базису камеры Cesium (ECEF), без Three.js ---
    const width = 1920;
    const height = 1080;
    const aspect = width / height;
    const v = subVec3(targetEcef, camera.position);
    const xc = dotVec3(v, camera.right);
    const yc = dotVec3(v, camera.up);
    const zc = dotVec3(v, camera.direction);
    expect(zc).toBeGreaterThan(0);
    const tanHalfY = Math.tan(fovYRad / 2);
    const ndcX = xc / (zc * tanHalfY * aspect);
    const ndcY = yc / (zc * tanHalfY);
    const expectedPx = { x: (ndcX + 1) * 0.5 * width, y: (1 - ndcY) * 0.5 * height };

    // --- Путь приложения: GeoMath → Three.PerspectiveCamera → geoRoot ---
    const pose = cesiumCameraPose(camera, enuOrigin);
    const camera3 = new PerspectiveCamera(fovYDeg, aspect, 0.5, 120000);
    camera3.position.set(pose.position.x, pose.position.y, pose.position.z);
    const r = pose.rotation;
    const rot4 = new Matrix4().set(
      r[0], r[1], r[2], 0,
      r[3], r[4], r[5], 0,
      r[6], r[7], r[8], 0,
      0, 0, 0, 1,
    );
    camera3.quaternion.setFromRotationMatrix(rot4);
    camera3.updateMatrixWorld(true);
    camera3.updateProjectionMatrix();

    const pAnchor = geodeticToThreeLocal(target.lat, target.lon, target.h, anchor);
    const pCurrent = applyAffine(geoRootMatrix(anchor, enuOrigin), pAnchor);
    const projected = new Vector3(pCurrent.x, pCurrent.y, pCurrent.z).project(camera3);
    const actualPx = { x: (projected.x + 1) * 0.5 * width, y: (1 - projected.y) * 0.5 * height };

    expect(actualPx.x).toBeCloseTo(expectedPx.x, 3);
    expect(actualPx.y).toBeCloseTo(expectedPx.y, 3);
    expect(Math.abs(actualPx.x - expectedPx.x)).toBeLessThan(0.01);
    expect(Math.abs(actualPx.y - expectedPx.y)).toBeLessThan(0.01);

    // Кватернион камеры должен быть нормированным
    const q = new Quaternion().copy(camera3.quaternion);
    expect(q.length()).toBeCloseTo(1, 10);
  });

  it('позиция камеры в локальной системе равна (0, высота, 0) при origin под камерой', () => {
    const camOrigin: GeoOrigin = { lat: 55.76, lon: 37.64, h: 0 };
    const { camera } = makeCameraEcef(camOrigin, { e: 0, n: 0, u: 1500 }, 1.0, -0.3, 50);
    const pose = cesiumCameraPose(camera, camOrigin);
    expect(pose.position.x).toBeCloseTo(0, 6);
    expect(pose.position.y).toBeCloseTo(1500, 6);
    expect(pose.position.z).toBeCloseTo(0, 6);
  });

  it('прямо вперёд по направлению камеры соответствует оси −Z Three.js', () => {
    const camOrigin: GeoOrigin = { lat: 55.76, lon: 37.64, h: 0 };
    const { camera } = makeCameraEcef(camOrigin, { e: 10, n: 20, u: 900 }, 0.7, -0.35, 55);
    const pose = cesiumCameraPose(camera, camOrigin);
    // Точка на расстоянии 1 м вперёд в ECEF
    const ahead: Vec3 = {
      x: camera.position.x + camera.direction.x,
      y: camera.position.y + camera.direction.y,
      z: camera.position.z + camera.direction.z,
    };
    const basis = enuBasis(camOrigin.lat, camOrigin.lon);
    const originEcef = geodeticToEcef(camOrigin.lat, camOrigin.lon, camOrigin.h);
    const delta = ecefToEnuDelta(ahead, originEcef, basis);
    const localAhead = { x: delta.e, y: delta.u, z: -delta.n };
    const rel = subVec3(localAhead, pose.position);
    // В системе камеры вектор (0, 0, −1): Rᵀ · rel
    const r = pose.rotation;
    const camX = r[0] * rel.x + r[3] * rel.y + r[6] * rel.z;
    const camY = r[1] * rel.x + r[4] * rel.y + r[7] * rel.z;
    const camZ = r[2] * rel.x + r[5] * rel.y + r[8] * rel.z;
    expect(camX).toBeCloseTo(0, 6);
    expect(camY).toBeCloseTo(0, 6);
    expect(camZ).toBeCloseTo(-1, 6);
  });
});
