/**
 * Простые процедурные модели D3 для инстанс-рендеринга (Three.js):
 * автомобили (легковые, такси, фургоны, грузовики), автобусы, электробусы, трамваи,
 * электрички/поезда, пешеходы (6 вариантов), светофоры (авто и пешеходные), платформы.
 *
 * Модуль не содержит логики симуляции. Все модели собираются из примитивов (Box/Cylinder/
 * Sphere) и объединяются в одну BufferGeometry с вершинными цветами (Lambert) — один draw call
 * на вариант при InstancedMesh. Локальные оси транспорта: +X — вперёд, +Y — вверх, +Z — вправо;
 * начало координат — на уровне дороги/платформы по центру длины.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Matrix4,
  SphereGeometry,
} from 'three';

export interface ModelPart {
  geometry: BufferGeometry;
  matrix?: Matrix4;
  color: string;
}

export function mergeParts(parts: ModelPart[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const color = new Color();
  for (const part of parts) {
    const src = part.geometry;
    const g = src.index ? src.toNonIndexed() : src.clone();
    if (part.matrix) g.applyMatrix4(part.matrix);
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    color.set(part.color);
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
      colors.push(color.r, color.g, color.b);
    }
    g.dispose();
    src.dispose();
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.computeBoundingSphere();
  return geometry;
}

const T = (x: number, y: number, z: number): Matrix4 => new Matrix4().makeTranslation(x, y, z);
const wheelMatrix = (x: number, y: number, z: number, r: number, w: number, frontAxis: boolean): Matrix4 => {
  const m = new Matrix4().makeRotationX(frontAxis ? Math.PI / 2 : 0);
  // Ось цилиндра: по умолчанию Y; для колеса нужна ось Z (поперёк машины)
  const rot = new Matrix4().makeRotationX(Math.PI / 2);
  void m;
  return new Matrix4().multiplyMatrices(T(x, y, z), rot);
};

function wheel(x: number, y: number, z: number, r: number, w: number): ModelPart {
  const g = new CylinderGeometry(r, r, w, 8);
  const rotZtoY = new Matrix4().makeRotationX(Math.PI / 2); // ось Y → Z
  const mat = new Matrix4().multiplyMatrices(T(x, y, z), rotZtoY);
  return { geometry: g, matrix: mat, color: '#1b1d20' };
}
void wheelMatrix;

// ---------------------------------------------------------------------------
// Автомобили
// ---------------------------------------------------------------------------

function buildSedanGeometry(paint: string, detail: boolean): BufferGeometry {
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(4.3, 0.78, 1.78), matrix: T(0, 0.72, 0), color: paint },
      { geometry: new BoxGeometry(2.3, 0.55, 1.6), matrix: T(-0.15, 1.3, 0), color: '#2b3742' },
    ]);
  }
  const parts: ModelPart[] = [
    { geometry: new BoxGeometry(4.3, 0.55, 1.78), matrix: T(0, 0.62, 0), color: paint },
    { geometry: new BoxGeometry(1.15, 0.16, 1.7), matrix: T(1.5, 0.94, 0), color: paint },
    { geometry: new BoxGeometry(2.3, 0.52, 1.6), matrix: T(-0.15, 1.12, 0), color: '#2b3742' },
    { geometry: new BoxGeometry(1.9, 0.08, 1.5), matrix: T(-0.15, 1.41, 0), color: paint },
    { geometry: new BoxGeometry(0.12, 0.26, 1.7), matrix: T(2.16, 0.44, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.12, 0.26, 1.7), matrix: T(-2.16, 0.44, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.06, 0.13, 0.32), matrix: T(2.19, 0.7, 0.58), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.13, 0.32), matrix: T(2.19, 0.7, -0.58), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.12, 0.3), matrix: T(-2.19, 0.7, 0.58), color: '#d23a2f' },
    { geometry: new BoxGeometry(0.06, 0.12, 0.3), matrix: T(-2.19, 0.7, -0.58), color: '#d23a2f' },
    wheel(1.35, 0.33, 0.84, 0.33, 0.22),
    wheel(1.35, 0.33, -0.84, 0.33, 0.22),
    wheel(-1.35, 0.33, 0.84, 0.33, 0.22),
    wheel(-1.35, 0.33, -0.84, 0.33, 0.22),
  ];
  const byColor: Record<string, string> = {};
  void byColor;
  return mergeParts(parts);
}

function buildTaxiGeometry(paint: string, detail: boolean): BufferGeometry {
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(4.4, 0.8, 1.82), matrix: T(0, 0.72, 0), color: paint },
      { geometry: new BoxGeometry(2.3, 0.55, 1.62), matrix: T(-0.15, 1.3, 0), color: '#2b3742' },
      { geometry: new BoxGeometry(0.3, 0.16, 0.85), matrix: T(-0.15, 1.68, 0), color: '#23262a' },
    ]);
  }
  const parts: ModelPart[] = [
    { geometry: new BoxGeometry(4.4, 0.55, 1.82), matrix: T(0, 0.62, 0), color: paint },
    { geometry: new BoxGeometry(1.15, 0.16, 1.74), matrix: T(1.55, 0.94, 0), color: paint },
    { geometry: new BoxGeometry(2.3, 0.52, 1.62), matrix: T(-0.15, 1.12, 0), color: '#2b3742' },
    { geometry: new BoxGeometry(1.9, 0.08, 1.52), matrix: T(-0.15, 1.41, 0), color: paint },
    { geometry: new BoxGeometry(0.3, 0.17, 0.9), matrix: T(-0.15, 1.54, 0), color: '#23262a' },
    { geometry: new BoxGeometry(0.24, 0.1, 0.7), matrix: T(-0.15, 1.67, 0), color: '#f4f1e6' },
    // «шашечки» по борту
    { geometry: new BoxGeometry(3.8, 0.1, 0.03), matrix: T(0, 0.88, 0.92), color: '#2a2d31' },
    { geometry: new BoxGeometry(3.8, 0.1, 0.03), matrix: T(0, 0.88, -0.92), color: '#2a2d31' },
    { geometry: new BoxGeometry(0.12, 0.26, 1.74), matrix: T(2.21, 0.44, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.12, 0.26, 1.74), matrix: T(-2.21, 0.44, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.06, 0.13, 0.32), matrix: T(2.24, 0.7, 0.58), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.13, 0.32), matrix: T(2.24, 0.7, -0.58), color: '#fff0c0' },
    wheel(1.38, 0.33, 0.86, 0.33, 0.22),
    wheel(1.38, 0.33, -0.86, 0.33, 0.22),
    wheel(-1.38, 0.33, 0.86, 0.33, 0.22),
    wheel(-1.38, 0.33, -0.86, 0.33, 0.22),
  ];
  return mergeParts(parts);
}

function buildSuvGeometry(paint: string, detail: boolean): BufferGeometry {
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(4.6, 0.95, 1.88), matrix: T(0, 0.86, 0), color: paint },
      { geometry: new BoxGeometry(2.8, 0.6, 1.74), matrix: T(-0.2, 1.55, 0), color: '#2b3742' },
    ]);
  }
  return mergeParts([
    { geometry: new BoxGeometry(4.6, 0.72, 1.88), matrix: T(0, 0.78, 0), color: paint },
    { geometry: new BoxGeometry(2.8, 0.6, 1.74), matrix: T(-0.2, 1.42, 0), color: '#2b3742' },
    { geometry: new BoxGeometry(2.5, 0.08, 1.66), matrix: T(-0.2, 1.74, 0), color: paint },
    { geometry: new BoxGeometry(0.12, 0.3, 1.8), matrix: T(2.3, 0.52, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.12, 0.3, 1.8), matrix: T(-2.3, 0.52, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.06, 0.14, 0.34), matrix: T(2.33, 0.86, 0.6), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.14, 0.34), matrix: T(2.33, 0.86, -0.6), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.14, 0.32), matrix: T(-2.33, 0.86, 0.6), color: '#d23a2f' },
    { geometry: new BoxGeometry(0.06, 0.14, 0.32), matrix: T(-2.33, 0.86, -0.6), color: '#d23a2f' },
    wheel(1.45, 0.38, 0.9, 0.38, 0.25),
    wheel(1.45, 0.38, -0.9, 0.38, 0.25),
    wheel(-1.45, 0.38, 0.9, 0.38, 0.25),
    wheel(-1.45, 0.38, -0.9, 0.38, 0.25),
  ]);
}

function buildVanGeometry(paint: string, detail: boolean): BufferGeometry {
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(5.2, 1.75, 2.0), matrix: T(-0.15, 1.18, 0), color: paint },
      { geometry: new BoxGeometry(1.1, 0.68, 1.9), matrix: T(2.0, 1.1, 0), color: '#2b3742' },
    ]);
  }
  return mergeParts([
    { geometry: new BoxGeometry(4.0, 1.85, 2.0), matrix: T(-0.7, 1.35, 0), color: paint },
    { geometry: new BoxGeometry(1.3, 1.15, 1.94), matrix: T(1.95, 1.0, 0), color: paint },
    { geometry: new BoxGeometry(1.15, 0.55, 1.86), matrix: T(2.05, 1.5, 0), color: '#2b3742' },
    { geometry: new BoxGeometry(2.4, 0.5, 2.02), matrix: T(-1.1, 1.5, 0), color: '#2b3742' },
    { geometry: new BoxGeometry(0.12, 0.3, 1.95), matrix: T(2.65, 0.55, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.12, 0.3, 1.95), matrix: T(-2.75, 0.55, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.06, 0.16, 0.36), matrix: T(2.68, 0.86, 0.62), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.16, 0.36), matrix: T(2.68, 0.86, -0.62), color: '#fff0c0' },
    wheel(1.8, 0.36, 0.94, 0.36, 0.24),
    wheel(1.8, 0.36, -0.94, 0.36, 0.24),
    wheel(-1.65, 0.36, 0.94, 0.36, 0.24),
    wheel(-1.65, 0.36, -0.94, 0.36, 0.24),
  ]);
}

function buildTruckGeometry(cabPaint: string, cargoPaint: string, detail: boolean): BufferGeometry {
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(2.2, 2.3, 2.35), matrix: T(2.75, 1.55, 0), color: cabPaint },
      { geometry: new BoxGeometry(5.0, 2.85, 2.45), matrix: T(-0.9, 2.0, 0), color: cargoPaint },
    ]);
  }
  return mergeParts([
    { geometry: new BoxGeometry(2.05, 2.1, 2.35), matrix: T(2.75, 1.55, 0), color: cabPaint },
    { geometry: new BoxGeometry(0.08, 0.75, 2.1), matrix: T(3.78, 2.05, 0), color: '#273440' },
    { geometry: new BoxGeometry(2.0, 0.5, 2.37), matrix: T(2.75, 2.35, 0), color: '#273440' },
    { geometry: new BoxGeometry(4.9, 2.85, 2.45), matrix: T(-0.9, 2.02, 0), color: cargoPaint },
    { geometry: new BoxGeometry(4.9, 0.3, 2.47), matrix: T(-0.9, 0.72, 0), color: '#4d5257' },
    { geometry: new BoxGeometry(0.14, 0.32, 2.4), matrix: T(3.85, 0.55, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.14, 0.32, 2.4), matrix: T(-3.38, 0.55, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.06, 0.16, 0.4), matrix: T(3.88, 0.85, 0.75), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.16, 0.4), matrix: T(3.88, 0.85, -0.75), color: '#fff0c0' },
    wheel(2.75, 0.46, 1.02, 0.46, 0.3),
    wheel(2.75, 0.46, -1.02, 0.46, 0.3),
    wheel(-1.4, 0.46, 1.02, 0.46, 0.3),
    wheel(-1.4, 0.46, -1.02, 0.46, 0.3),
    wheel(-2.4, 0.46, 1.02, 0.46, 0.3),
    wheel(-2.4, 0.46, -1.02, 0.46, 0.3),
  ]);
}

function buildBusGeometry(paint: string, stripe: string, electric: boolean, detail: boolean): BufferGeometry {
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(11.6, 2.35, 2.48), matrix: T(0, 1.72, 0), color: paint },
      { geometry: new BoxGeometry(10.9, 0.78, 2.52), matrix: T(0, 2.28, 0), color: '#26323d' },
      { geometry: new BoxGeometry(11.2, 0.24, 2.3), matrix: T(0, 2.92, 0), color: '#d5d7d8' },
    ]);
  }
  const parts: ModelPart[] = [
    { geometry: new BoxGeometry(11.6, 2.25, 2.48), matrix: T(0, 1.68, 0), color: paint },
    { geometry: new BoxGeometry(11.62, 0.34, 2.5), matrix: T(0, 1.12, 0), color: stripe },
    { geometry: new BoxGeometry(10.9, 0.82, 2.52), matrix: T(0, 2.26, 0), color: '#26323d' },
    { geometry: new BoxGeometry(0.08, 1.0, 2.3), matrix: T(5.82, 2.05, 0), color: '#1f2a34' },
    { geometry: new BoxGeometry(0.08, 0.95, 2.2), matrix: T(-5.82, 2.05, 0), color: '#1f2a34' },
    { geometry: new BoxGeometry(11.3, 0.22, 2.32), matrix: T(0, 2.9, 0), color: '#d8dadb' },
    // двери справа (z = +1.25)
    { geometry: new BoxGeometry(1.15, 1.95, 0.06), matrix: T(3.6, 1.62, 1.25), color: '#33424e' },
    { geometry: new BoxGeometry(1.15, 1.95, 0.06), matrix: T(-0.2, 1.62, 1.25), color: '#33424e' },
    { geometry: new BoxGeometry(1.15, 1.95, 0.06), matrix: T(-4.1, 1.62, 1.25), color: '#33424e' },
    { geometry: new BoxGeometry(0.08, 0.32, 2.46), matrix: T(5.83, 0.6, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.08, 0.32, 2.46), matrix: T(-5.83, 0.6, 0), color: '#25282c' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.38), matrix: T(5.86, 0.92, 0.8), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.38), matrix: T(5.86, 0.92, -0.8), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.38), matrix: T(-5.86, 0.92, 0.8), color: '#d23a2f' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.38), matrix: T(-5.86, 0.92, -0.8), color: '#d23a2f' },
    wheel(3.8, 0.5, 1.06, 0.5, 0.32),
    wheel(3.8, 0.5, -1.06, 0.5, 0.32),
    wheel(-3.6, 0.5, 1.06, 0.5, 0.32),
    wheel(-3.6, 0.5, -1.06, 0.5, 0.32),
  ];
  if (electric) {
    parts.push({ geometry: new BoxGeometry(2.6, 0.28, 1.8), matrix: T(-0.5, 3.14, 0), color: '#3c4f45' });
    parts.push({ geometry: new BoxGeometry(0.9, 0.16, 1.4), matrix: T(2.6, 3.1, 0), color: '#3c4f45' });
  } else {
    parts.push({ geometry: new BoxGeometry(2.2, 0.2, 1.6), matrix: T(-1.2, 3.1, 0), color: '#bfc4c7' });
  }
  return mergeParts(parts);
}

export function buildTramGeometry(detail: boolean): BufferGeometry {
  const body = '#c33d32';
  const stripe = '#efe9df';
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(9.6, 2.4, 2.4), matrix: T(5.5, 1.75, 0), color: body },
      { geometry: new BoxGeometry(8.6, 2.4, 2.4), matrix: T(-6.2, 1.75, 0), color: body },
      { geometry: new BoxGeometry(1.4, 2.1, 2.2), matrix: T(0.0, 1.65, 0), color: '#33373c' },
    ]);
  }
  const glass = '#24313d';
  const dark = '#2c3035';
  return mergeParts([
    // передняя секция
    { geometry: new BoxGeometry(9.8, 2.3, 2.4), matrix: T(5.5, 1.65, 0), color: body },
    { geometry: new BoxGeometry(9.82, 0.34, 2.42), matrix: T(5.5, 1.05, 0), color: stripe },
    { geometry: new BoxGeometry(9.2, 0.82, 2.44), matrix: T(5.5, 2.22, 0), color: glass },
    { geometry: new BoxGeometry(0.08, 1.05, 2.2), matrix: T(10.43, 2.0, 0), color: glass },
    { geometry: new BoxGeometry(9.4, 0.24, 2.26), matrix: T(5.5, 2.9, 0), color: '#b9bdc0' },
    // задняя секция
    { geometry: new BoxGeometry(8.8, 2.3, 2.4), matrix: T(-6.2, 1.65, 0), color: body },
    { geometry: new BoxGeometry(8.82, 0.34, 2.42), matrix: T(-6.2, 1.05, 0), color: stripe },
    { geometry: new BoxGeometry(8.2, 0.82, 2.44), matrix: T(-6.2, 2.22, 0), color: glass },
    { geometry: new BoxGeometry(0.08, 1.05, 2.2), matrix: T(-10.63, 2.0, 0), color: glass },
    { geometry: new BoxGeometry(8.4, 0.24, 2.26), matrix: T(-6.2, 2.9, 0), color: '#b9bdc0' },
    // гармошка
    { geometry: new BoxGeometry(1.5, 2.15, 2.2), matrix: T(0.0, 1.68, 0), color: dark },
    // двери справа
    { geometry: new BoxGeometry(1.2, 1.9, 0.06), matrix: T(6.5, 1.62, 1.25), color: dark },
    { geometry: new BoxGeometry(1.2, 1.9, 0.06), matrix: T(3.4, 1.62, 1.25), color: dark },
    { geometry: new BoxGeometry(1.2, 1.9, 0.06), matrix: T(-6.4, 1.62, 1.25), color: dark },
    { geometry: new BoxGeometry(1.2, 1.9, 0.06), matrix: T(-9.0, 1.62, 1.25), color: dark },
    // фары/габариты
    { geometry: new BoxGeometry(0.06, 0.18, 0.36), matrix: T(10.45, 0.85, 0.75), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.36), matrix: T(10.45, 0.85, -0.75), color: '#fff0c0' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.36), matrix: T(-10.65, 0.85, 0.75), color: '#d23a2f' },
    { geometry: new BoxGeometry(0.06, 0.18, 0.36), matrix: T(-10.65, 0.85, -0.75), color: '#d23a2f' },
    // D6: ходовая часть (тележки), маршрутное табло и зеркала — узнаваемый силуэт трамвая
    { geometry: new BoxGeometry(3.6, 0.42, 2.05), matrix: T(5.5, 0.42, 0), color: '#22262a' },
    { geometry: new BoxGeometry(3.6, 0.42, 2.05), matrix: T(-6.2, 0.42, 0), color: '#22262a' },
    { geometry: new BoxGeometry(0.05, 0.32, 1.15), matrix: T(10.46, 2.86, 0), color: '#f2f4f6' },
    { geometry: new BoxGeometry(0.16, 0.28, 0.22), matrix: T(10.1, 2.55, 1.32), color: dark },
    { geometry: new BoxGeometry(0.16, 0.28, 0.22), matrix: T(10.1, 2.55, -1.32), color: dark },
    // пантограф
    { geometry: new BoxGeometry(0.08, 0.9, 0.08), matrix: new Matrix4().makeRotationZ(0.5).setPosition(1.0, 3.4, 0), color: dark },
    { geometry: new BoxGeometry(0.08, 0.9, 0.08), matrix: new Matrix4().makeRotationZ(-0.5).setPosition(0.4, 3.4, 0), color: dark },
    { geometry: new BoxGeometry(1.8, 0.07, 0.07), matrix: T(0.7, 3.85, 0), color: dark },
  ]);
}

/** Процедурный вагон электропоезда / поезда дальнего следования (несколько сцепленных вагонов). */
export function buildTrainGeometry(body: string, stripe: string, glass: string, cars: number, carLen: number, detail = true): BufferGeometry {
  const parts: ModelPart[] = [];
  const total = cars * carLen;
  const startX = -total / 2;
  for (let i = 0; i < cars; i++) {
    const cx = startX + carLen * (i + 0.5);
    const w = carLen - 0.7;
    if (!detail) {
      parts.push({ geometry: new BoxGeometry(w, 2.9, 3.1), matrix: T(cx, 2.15, 0), color: body });
      parts.push({ geometry: new BoxGeometry(w - 1.2, 0.8, 3.14), matrix: T(cx, 2.5, 0), color: glass });
      continue;
    }
    parts.push({ geometry: new BoxGeometry(w, 2.8, 3.1), matrix: T(cx, 2.1, 0), color: body });
    parts.push({ geometry: new BoxGeometry(w + 0.02, 0.34, 3.12), matrix: T(cx, 1.35, 0), color: stripe });
    parts.push({ geometry: new BoxGeometry(w - 1.4, 0.85, 3.14), matrix: T(cx, 2.48, 0), color: glass });
    parts.push({ geometry: new BoxGeometry(w - 0.8, 0.22, 2.7), matrix: T(cx, 3.58, 0), color: '#787d83' });
    // тележки
    parts.push({ geometry: new BoxGeometry(2.6, 0.7, 2.5), matrix: T(cx - w * 0.32, 0.5, 0), color: '#2a2d31' });
    parts.push({ geometry: new BoxGeometry(2.6, 0.7, 2.5), matrix: T(cx + w * 0.32, 0.5, 0), color: '#2a2d31' });
    // двери
    parts.push({ geometry: new BoxGeometry(1.1, 1.9, 0.05), matrix: T(cx - w * 0.2, 1.95, 1.56), color: '#2e3a45' });
    parts.push({ geometry: new BoxGeometry(1.1, 1.9, 0.05), matrix: T(cx + w * 0.2, 1.95, 1.56), color: '#2e3a45' });
    parts.push({ geometry: new BoxGeometry(1.1, 1.9, 0.05), matrix: T(cx - w * 0.2, 1.95, -1.56), color: '#2e3a45' });
    parts.push({ geometry: new BoxGeometry(1.1, 1.9, 0.05), matrix: T(cx + w * 0.2, 1.95, -1.56), color: '#2e3a45' });
  }
  if (detail) {
    // лобовая часть первого и последнего вагонов
    const frontX = startX + (carLen - 0.7) / 2 + 0.36;
    const backX = -frontX;
    parts.push({ geometry: new BoxGeometry(0.08, 1.0, 2.5), matrix: T(frontX, 2.45, 0), color: glass });
    parts.push({ geometry: new BoxGeometry(0.08, 1.0, 2.5), matrix: T(backX, 2.45, 0), color: glass });
    parts.push({ geometry: new BoxGeometry(0.08, 0.18, 0.36), matrix: T(frontX + 0.02, 1.05, 0.9), color: '#fff0c0' });
    parts.push({ geometry: new BoxGeometry(0.08, 0.18, 0.36), matrix: T(frontX + 0.02, 1.05, -0.9), color: '#fff0c0' });
    parts.push({ geometry: new BoxGeometry(0.08, 0.18, 0.36), matrix: T(backX - 0.02, 1.05, 0.9), color: '#d23a2f' });
    parts.push({ geometry: new BoxGeometry(0.08, 0.18, 0.36), matrix: T(backX - 0.02, 1.05, -0.9), color: '#d23a2f' });
  }
  return mergeParts(parts);
}

// ---------------------------------------------------------------------------
// Пешеходы
// ---------------------------------------------------------------------------

export interface PedVariantDef {
  jacket: string;
  pants: string;
  skin: string;
  hair: string;
  heightScale: number;
}

export const PED_VARIANTS: PedVariantDef[] = [
  { jacket: '#3e6b8a', pants: '#2b3440', skin: '#d8b090', hair: '#2c2320', heightScale: 1.0 },
  { jacket: '#8a3e3e', pants: '#3b3f45', skin: '#c99a78', hair: '#5a4634', heightScale: 0.96 },
  { jacket: '#4a7a52', pants: '#4a4038', skin: '#e0bfa0', hair: '#1c1a19', heightScale: 1.03 },
  { jacket: '#b08a3e', pants: '#23324a', skin: '#b98a66', hair: '#7a6a58', heightScale: 0.98 },
  { jacket: '#6b4a8a', pants: '#3d3d3d', skin: '#d1a37f', hair: '#3a2c22', heightScale: 1.05 },
  { jacket: '#555b63', pants: '#5a4b3a', skin: '#e6c7a8', hair: '#4a3a2c', heightScale: 0.94 },
];

export function buildPedestrianGeometry(v: PedVariantDef, detail: boolean): BufferGeometry {
  const s = v.heightScale;
  if (!detail) {
    return mergeParts([
      { geometry: new BoxGeometry(0.28, 1.0, 0.40), matrix: T(0, 0.85 * s, 0), color: v.jacket },
      { geometry: new BoxGeometry(0.22, 0.36, 0.3), matrix: T(0, 1.5 * s, 0), color: v.skin },
      { geometry: new BoxGeometry(0.2, 0.45, 0.34), matrix: T(0, 0.22 * s, 0), color: v.pants },
    ]);
  }
  return mergeParts([
    // ноги в лёгком шаге
    { geometry: new BoxGeometry(0.17, 0.82, 0.15), matrix: T(0.07, 0.42 * s, 0.11), color: v.pants },
    { geometry: new BoxGeometry(0.17, 0.82, 0.15), matrix: T(-0.07, 0.42 * s, -0.11), color: v.pants },
    { geometry: new BoxGeometry(0.26, 0.09, 0.16), matrix: T(0.12, 0.05, 0.11), color: '#22252a' },
    { geometry: new BoxGeometry(0.26, 0.09, 0.16), matrix: T(-0.02, 0.05, -0.11), color: '#22252a' },
    // торс
    { geometry: new BoxGeometry(0.26, 0.62, 0.42), matrix: T(0, 1.12 * s, 0), color: v.jacket },
    // руки (противоход)
    { geometry: new BoxGeometry(0.11, 0.56, 0.11), matrix: new Matrix4().makeRotationZ(0.22).setPosition(-0.05, 1.12 * s, 0.28), color: v.jacket },
    { geometry: new BoxGeometry(0.11, 0.56, 0.11), matrix: new Matrix4().makeRotationZ(-0.22).setPosition(0.05, 1.12 * s, -0.28), color: v.jacket },
    // голова и волосы
    { geometry: new SphereGeometry(0.115, 6, 5), matrix: T(0, 1.58 * s, 0), color: v.skin },
    { geometry: new BoxGeometry(0.21, 0.09, 0.22), matrix: T(-0.01, 1.67 * s, 0), color: v.hair },
  ]);
}

// ---------------------------------------------------------------------------
// Светофоры и платформы
// ---------------------------------------------------------------------------

/** Корпус автомобильного светофора (локальный +Z — лицевая сторона с лампами). */
export function buildTrafficLightHousingGeometry(): BufferGeometry {
  const metal = '#4b5056';
  return mergeParts([
    { geometry: new CylinderGeometry(0.05, 0.065, 3.1, 6), matrix: T(0, 1.55, 0), color: metal },
    { geometry: new BoxGeometry(0.36, 0.98, 0.24), matrix: T(0, 3.18, 0), color: '#202327' },
    { geometry: new BoxGeometry(0.44, 0.06, 0.34), matrix: T(0, 3.7, 0.03), color: metal },
    { geometry: new BoxGeometry(0.2, 0.24, 0.06), matrix: T(0, 2.9, 0.16), color: '#e4e0cf' },
  ]);
}

/** Корпус пешеходного светофора (локальный +Z — лицо). */
export function buildPedSignalHousingGeometry(): BufferGeometry {
  const metal = '#4b5056';
  return mergeParts([
    { geometry: new CylinderGeometry(0.04, 0.055, 2.5, 6), matrix: T(0, 1.25, 0), color: metal },
    { geometry: new BoxGeometry(0.32, 0.6, 0.2), matrix: T(0, 2.62, 0), color: '#202327' },
  ]);
}

export function buildLampGeometry(size = 0.22): BufferGeometry {
  return mergeParts([{ geometry: new BoxGeometry(size, size, 0.06), matrix: new Matrix4(), color: '#ffffff' }]);
}

/** Ж/д платформа: начало координат — на оси пути, локальный +Z — вправо от направления линии. */
export function buildRailPlatformGeometry(): BufferGeometry {
  return mergeParts([
    { geometry: new BoxGeometry(140, 0.4, 4.2), matrix: T(0, 0.2, 3.6), color: '#9d9a93' },
    { geometry: new BoxGeometry(140, 0.06, 0.28), matrix: T(0, 0.43, 1.62), color: '#d8c36a' },
    { geometry: new BoxGeometry(6.0, 0.1, 2.2), matrix: T(0, 3.0, 3.8), color: '#5b6168' },
    { geometry: new BoxGeometry(0.12, 2.6, 0.12), matrix: T(-2.9, 1.7, 3.8), color: '#4b5056' },
    { geometry: new BoxGeometry(0.12, 2.6, 0.12), matrix: T(2.9, 1.7, 3.8), color: '#4b5056' },
    { geometry: new BoxGeometry(0.1, 3.0, 0.1), matrix: T(-10, 1.5, 1.9), color: '#4b5056' },
    { geometry: new BoxGeometry(0.9, 0.55, 0.08), matrix: T(-10, 3.1, 1.9), color: '#2f62a8' },
  ]);
}

/** Знак симуляционной трамвайной остановки. */
export function buildTramStopSignGeometry(): BufferGeometry {
  return mergeParts([
    { geometry: new CylinderGeometry(0.04, 0.055, 2.7, 6), matrix: T(0, 1.35, 0), color: '#4b5056' },
    { geometry: new BoxGeometry(0.5, 0.4, 0.06), matrix: T(0, 2.6, 0), color: '#c33d32' },
  ]);
}

// ---------------------------------------------------------------------------
// Каталог вариантов транспорта
// ---------------------------------------------------------------------------

export type VehicleCategoryId = 'car' | 'taxi' | 'van' | 'truck' | 'bus' | 'electrobus';

export interface VehicleModelVariant {
  id: number;
  category: VehicleCategoryId;
  name: string;
  detail: BufferGeometry;
  lod: BufferGeometry;
}

let variantCache: VehicleModelVariant[] | null = null;

/** Ленивое создание каталога вариантов (по 2 геометрии на вариант: детальная и упрощённая). */
export function getVehicleVariants(): VehicleModelVariant[] {
  if (variantCache) return variantCache;
  const defs: { category: VehicleCategoryId; name: string; build: (detail: boolean) => BufferGeometry }[] = [
    // Легковые: 4 седана + 2 кроссовера
    { category: 'car', name: 'седан (серебристый)', build: (d) => buildSedanGeometry('#c9cdd2', d) },
    { category: 'car', name: 'седан (тёмно-синий)', build: (d) => buildSedanGeometry('#2f3b4a', d) },
    { category: 'car', name: 'седан (красный)', build: (d) => buildSedanGeometry('#8a322e', d) },
    { category: 'car', name: 'седан (белый)', build: (d) => buildSedanGeometry('#e8e6e0', d) },
    { category: 'car', name: 'кроссовер (графит)', build: (d) => buildSuvGeometry('#3a3d42', d) },
    { category: 'car', name: 'кроссовер (перламутровый)', build: (d) => buildSuvGeometry('#9aa0a6', d) },
    { category: 'taxi', name: 'такси (жёлтый)', build: (d) => buildTaxiGeometry('#f0c02e', d) },
    { category: 'van', name: 'фургон (белый)', build: (d) => buildVanGeometry('#e7e7e2', d) },
    { category: 'van', name: 'фургон (синий)', build: (d) => buildVanGeometry('#4e6b8a', d) },
    { category: 'truck', name: 'грузовик (белая кабина)', build: (d) => buildTruckGeometry('#dcdcd6', '#d6d3cd', d) },
    { category: 'truck', name: 'грузовик (синяя кабина)', build: (d) => buildTruckGeometry('#5c7185', '#9aa0a4', d) },
    { category: 'bus', name: 'автобус (красный)', build: (d) => buildBusGeometry('#bf3a30', '#f0ece3', false, d) },
    { category: 'bus', name: 'автобус (синий)', build: (d) => buildBusGeometry('#2f6fb0', '#eef0f2', false, d) },
    { category: 'electrobus', name: 'электробус (бирюзовый)', build: (d) => buildBusGeometry('#2f9a8c', '#eef2ef', true, d) },
    { category: 'electrobus', name: 'электробус (сине-зелёный)', build: (d) => buildBusGeometry('#337a74', '#eef2ef', true, d) },
  ];
  const variants: VehicleModelVariant[] = defs.map((def, i) => ({
    id: i,
    category: def.category,
    name: def.name,
    detail: def.build(true),
    lod: def.build(false),
  }));
  variantCache = variants;
  return variants;
}

/** Индексы вариантов по категориям. */
export function getVariantGroups(): Record<VehicleCategoryId, number[]> {
  const variants = getVehicleVariants();
  const out: Record<VehicleCategoryId, number[]> = {
    car: [],
    taxi: [],
    van: [],
    truck: [],
    bus: [],
    electrobus: [],
  };
  for (const v of variants) out[v.category].push(v.id);
  return out;
}

export function disposeVehicleVariants(): void {
  if (!variantCache) return;
  for (const v of variantCache) {
    v.detail.dispose();
    v.lod.dispose();
  }
  variantCache = null;
}
