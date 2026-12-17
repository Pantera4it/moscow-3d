/**
 * Геоматематика для связки CesiumJS ↔ Three.js.
 *
 * Модуль намеренно не зависит ни от Cesium, ни от Three, ни от DOM:
 *  - WGS84 → ECEF → локальная ENU-система;
 *  - перевод ENU в систему координат Three.js (X — восток, Y — вверх, Z — юг);
 *  - матрица «плавающего начала» (floating origin) для содержимого,
 *    построенного в фиксированной якорной ENU-системе;
 *  - поза камеры Three.js по мировой камере Cesium (positionWC/directionWC/upWC/rightWC).
 *
 * Благодаря отсутствию зависимостей формулы покрываются юнит-тестами (GeoMath.test.ts)
 * и используются в рантайме без дублирования логики.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Матрица 3×3, построчно (row-major). */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface GeoOrigin {
  /** Широта, градусы WGS84 */
  lat: number;
  /** Долгота, градусы WGS84 */
  lon: number;
  /** Высота над эллипсоидом, метры */
  h: number;
}

export interface Geodetic {
  lat: number;
  lon: number;
  h: number;
}

/** Компоненты вектора в локальной системе восток/север/вверх. */
export interface EnuVector {
  e: number;
  n: number;
  u: number;
}

export interface EnuBasis {
  east: Vec3;
  north: Vec3;
  up: Vec3;
}

export interface CameraEcef {
  position: Vec3;
  direction: Vec3;
  up: Vec3;
  right: Vec3;
}

export interface CameraPose {
  /** Позиция камеры в локальных координатах Three.js относительно текущего начала координат. */
  position: Vec3;
  /** Матрица поворота камеры (столбцы: right, up, −direction), row-major. */
  rotation: Mat3;
}

/** Аффинное преобразование: p' = rotation * p + translation. */
export interface AffineTransform {
  rotation: Mat3;
  translation: Vec3;
}

export const WGS84_A = 6378137.0;
export const WGS84_F = 1 / 298.257223563;
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);
export const WGS84_B = WGS84_A * (1 - WGS84_F);

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/**
 * Матрица перехода ENU (e, n, u) → Three.js (x = e, y = u, z = −n).
 * Это собственное вращение (det = +1), поэтому правая тройка сохраняется,
 * а «верх» города совпадает с +Y Three.js (удобно для света и теней).
 */
const ENU_TO_THREE: Mat3 = [1, 0, 0, 0, 0, 1, 0, -1, 0];
const THREE_TO_ENU: Mat3 = [1, 0, 0, 0, 0, -1, 0, 1, 0];

export function degToRad(deg: number): number {
  return deg * DEG2RAD;
}

export function radToDeg(rad: number): number {
  return rad * RAD2DEG;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec3(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lengthVec3(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function normalizeVec3(a: Vec3): Vec3 {
  const len = lengthVec3(a);
  return len > 0 ? { x: a.x / len, y: a.y / len, z: a.z / len } : { x: 0, y: 0, z: 0 };
}

// ---------------------------------------------------------------------------
// WGS84 ↔ ECEF
// ---------------------------------------------------------------------------

/** Геодезические координаты (градусы, метры) → ECEF (метры). */
export function geodeticToEcef(latDeg: number, lonDeg: number, h = 0): Vec3 {
  const lat = degToRad(latDeg);
  const lon = degToRad(lonDeg);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  return {
    x: (n + h) * cosLat * Math.cos(lon),
    y: (n + h) * cosLat * Math.sin(lon),
    z: (n * (1 - WGS84_E2) + h) * sinLat,
  };
}

/** ECEF → геодезические координаты (итеративное уточнение, сходится за 5–7 шагов). */
export function ecefToGeodetic(p: Vec3): Geodetic {
  const lon = Math.atan2(p.y, p.x);
  const rho = Math.hypot(p.x, p.y);

  if (rho < 1e-9) {
    // Полюса
    const lat = p.z >= 0 ? 90 : -90;
    return { lat, lon: 0, h: Math.abs(p.z) - WGS84_B };
  }

  let lat = Math.atan2(p.z, rho * (1 - WGS84_E2));
  let h = 0;
  for (let i = 0; i < 10; i++) {
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    h = cosLat > 1e-10 ? rho / cosLat - n : Math.abs(p.z) / Math.max(Math.abs(sinLat), 1e-10) - n * (1 - WGS84_E2);
    const nextLat = Math.atan2(p.z, rho * (1 - (WGS84_E2 * n) / (n + h)));
    if (Math.abs(nextLat - lat) < 1e-14) {
      lat = nextLat;
      break;
    }
    lat = nextLat;
  }
  return { lat: lat * RAD2DEG, lon: lon * RAD2DEG, h };
}

// ---------------------------------------------------------------------------
// ENU
// ---------------------------------------------------------------------------

/** Ортонормированный базис ENU в точке эллипсоида (векторы заданы в ECEF). */
export function enuBasis(latDeg: number, lonDeg: number): EnuBasis {
  const lat = degToRad(latDeg);
  const lon = degToRad(lonDeg);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  return {
    east: { x: -sinLon, y: cosLon, z: 0 },
    north: { x: -sinLat * cosLon, y: -sinLat * sinLon, z: cosLat },
    up: { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat },
  };
}

/** ECEF-точка → компоненты ENU относительно опорной точки. */
export function ecefToEnuDelta(pointEcef: Vec3, originEcef: Vec3, basis: EnuBasis): EnuVector {
  const d = subVec3(pointEcef, originEcef);
  return {
    e: dotVec3(d, basis.east),
    n: dotVec3(d, basis.north),
    u: dotVec3(d, basis.up),
  };
}

/** ENU-компоненты → ECEF-вектор (без переноса). */
export function enuVectorToEcef(v: EnuVector, basis: EnuBasis): Vec3 {
  return {
    x: v.e * basis.east.x + v.n * basis.north.x + v.u * basis.up.x,
    y: v.e * basis.east.y + v.n * basis.north.y + v.u * basis.up.y,
    z: v.e * basis.east.z + v.n * basis.north.z + v.u * basis.up.z,
  };
}

/** ENU (e, n, u) → Three.js (x = e, y = u, z = −n). */
export function enuToThree(e: number, n: number, u: number): Vec3 {
  return { x: e, y: u, z: -n };
}

/** Компоненты ENU-вектора в осях Three.js. */
export function enuVectorToThree(v: EnuVector): Vec3 {
  return enuToThree(v.e, v.n, v.u);
}

/** Геодезическая точка → ENU относительно произвольного начала. */
export function geodeticToEnu(latDeg: number, lonDeg: number, h: number, origin: GeoOrigin): EnuVector {
  const originEcef = geodeticToEcef(origin.lat, origin.lon, origin.h);
  const pointEcef = geodeticToEcef(latDeg, lonDeg, h);
  return ecefToEnuDelta(pointEcef, originEcef, enuBasis(origin.lat, origin.lon));
}

/** ENU-координаты относительно начала → геодезические координаты. */
export function enuToGeodetic(v: EnuVector, origin: GeoOrigin): Geodetic {
  const originEcef = geodeticToEcef(origin.lat, origin.lon, origin.h);
  const basis = enuBasis(origin.lat, origin.lon);
  const offset = enuVectorToEcef(v, basis);
  return ecefToGeodetic(addVec3(originEcef, offset));
}

/**
 * Геодезическая точка → координаты Three.js в локальной ENU-системе начала.
 * X — восток, Y — вверх, Z — юг (метры).
 */
export function geodeticToThreeLocal(latDeg: number, lonDeg: number, h: number, origin: GeoOrigin): Vec3 {
  const enu = geodeticToEnu(latDeg, lonDeg, h, origin);
  return enuToThree(enu.e, enu.n, enu.u);
}

/** Координаты Three.js в ENU-системе начала → геодезические координаты. */
export function threeLocalToGeodetic(p: Vec3, origin: GeoOrigin): Geodetic {
  return enuToGeodetic({ e: p.x, n: -p.z, u: p.y }, origin);
}

// ---------------------------------------------------------------------------
// Матричная арифметика
// ---------------------------------------------------------------------------

export function identity3(): Mat3 {
  return [...IDENTITY3] as Mat3;
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out[row * 3 + col] =
        a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col];
    }
  }
  return out as Mat3;
}

export function transposeMat3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function mulMat3Vec3(m: Mat3, v: Vec3): Vec3 {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  };
}

export function applyAffine(t: AffineTransform, p: Vec3): Vec3 {
  return addVec3(mulMat3Vec3(t.rotation, p), t.translation);
}

/**
 * Матрица перехода между якорной ENU-системой контента и ENU-системой текущего
 * «плавающего начала» (совпадает с позицией камеры на поверхности).
 *
 * Контент хранится в координатах якоря (anchor), камера — в координатах
 * текущего начала (origin). Обе системы — Three-подобные (X восток, Y вверх, Z юг).
 * Возвращает жёсткое преобразование p_origin = R · p_anchor + t (без масштаба).
 */
export function geoRootMatrix(anchor: GeoOrigin, origin: GeoOrigin): AffineTransform {
  const basisA = enuBasis(anchor.lat, anchor.lon);
  const basisO = enuBasis(origin.lat, origin.lon);
  const ecefA = geodeticToEcef(anchor.lat, anchor.lon, anchor.h);
  const ecefO = geodeticToEcef(origin.lat, origin.lon, origin.h);

  // M: ENU_anchor → ENU_origin (строки — оси системы origin, столбцы — оси системы anchor).
  const axesA = [basisA.east, basisA.north, basisA.up];
  const axesO = [basisO.east, basisO.north, basisO.up];
  const m = new Array<number>(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      m[i * 3 + j] = dotVec3(axesA[j], axesO[i]);
    }
  }
  const mMat = m as Mat3;

  // R_three = P · M · Pᵀ, где P — переход ENU → Three.
  const rotation = mulMat3(mulMat3(ENU_TO_THREE, mMat), THREE_TO_ENU);

  // Перенос: ECEF-вектор (anchor − origin), выраженный в ENU origin, затем в Three.
  const deltaEnu = ecefToEnuDelta(ecefA, ecefO, basisO);
  const translation = enuVectorToThree(deltaEnu);

  return { rotation, translation };
}

/** Точка в координатах якоря → координаты текущего плавающего начала. */
export function anchorPointToOrigin(pAnchor: Vec3, anchor: GeoOrigin, origin: GeoOrigin): Vec3 {
  return applyAffine(geoRootMatrix(anchor, origin), pAnchor);
}

/** Мировая камера Cesium (ECEF) → поза камеры Three.js в текущем плавающем начале. */
export function cesiumCameraPose(camera: CameraEcef, origin: GeoOrigin): CameraPose {
  const basis = enuBasis(origin.lat, origin.lon);
  const originEcef = geodeticToEcef(origin.lat, origin.lon, origin.h);

  const toLocal = (p: Vec3): Vec3 => enuVectorToThree(ecefToEnuDelta(p, originEcef, basis));
  const dirToLocal = (v: Vec3): Vec3 => {
    const enu = { e: dotVec3(v, basis.east), n: dotVec3(v, basis.north), u: dotVec3(v, basis.up) };
    return enuVectorToThree(enu);
  };

  const position = toLocal(camera.position);
  const right = dirToLocal(camera.right);
  const up = dirToLocal(camera.up);
  const dir = dirToLocal(camera.direction);

  // Столбцы матрицы поворота камеры Three.js: right, up, −direction.
  const rotation: Mat3 = [
    right.x, up.x, -dir.x,
    right.y, up.y, -dir.y,
    right.z, up.z, -dir.z,
  ];

  return { position, rotation };
}

/**
 * Направления взгляда и «верха» свободной камеры (heading/pitch) в ENU-точке.
 * heading: 0 — север, +90° — восток; pitch: отрицательный — вниз.
 */
export function headingPitchToEnu(headingRad: number, pitchRad: number): { forward: EnuVector; right: EnuVector; up: EnuVector } {
  const cosPitch = Math.cos(pitchRad);
  const forward: EnuVector = {
    e: Math.sin(headingRad) * cosPitch,
    n: Math.cos(headingRad) * cosPitch,
    u: Math.sin(pitchRad),
  };
  // right = forward × upWorld (в ENU), up = right × forward
  const f = { x: forward.e, y: forward.n, z: forward.u };
  const rightV = normalizeVec3(crossVec3(f, { x: 0, y: 0, z: 1 }));
  const upV = normalizeVec3(crossVec3(rightV, f));
  return {
    forward,
    right: { e: rightV.x, n: rightV.y, u: rightV.z },
    up: { e: upV.x, n: upV.y, u: upV.z },
  };
}
