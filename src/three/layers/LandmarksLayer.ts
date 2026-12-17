/**
 * D4: слой приближённых процедурных 3D-моделей значимых достопримечательностей Москвы.
 *
 * ВАЖНО: это узнаваемые упрощённые реконструкции по справочным координатам каталога legacy
 * и дополнительного списка вокзалов/мостов, а не точные обмеры и не фотограмметрия.
 * Модели процедурные; исторические периоды существования берутся из epochs.json.
 */
import {
  BoxGeometry,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Group,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  SphereGeometry,
  Vector3,
  type Raycaster,
} from 'three';
import type { OverlayLayer } from '../ThreeOverlay';
import { GEO_ANCHOR } from '../../app/config';
import { geodeticToThreeLocal } from '../GeoMath';
import { mergeParts, type ModelPart } from '../models/livingModels';
import type { EpochsFile, LandmarkInfo } from '../../world/types';
import type { ExtraPlaceDef } from '../../world/places';
import { isLandmarkPresent } from '../../world/epochs';
import type { LivingPickPoint } from '../../city/living/LivingCity';

export interface LandmarkPickInfo extends LivingPickPoint {
  id: string;
  name: string;
}

interface LandmarkRuntime {
  id: string;
  name: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
  z: number;
  height: number;
  mesh: Mesh;
  intervals: [number, number][] | null;
  approxYear: number | null;
  /** D5: модель является приближённой заменой здания, которое обычно есть в OSM. */
  osmSuppressible: boolean;
  /** Видимость по эпохе (до применения D5-подавления при наличии реальных OSM-зданий). */
  visibleByEpoch: boolean;
}

/** Ориентиры, которых нет в слое building OSM (башня/парк) — показываются всегда. */
const OSM_ALWAYS_KEEP = new Set(['buildOstankino', 'buildZaryadye']);

function M(
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): Matrix4 {
  const q = new Quaternion().setFromEuler(new Euler(rx, ry, rz, 'YXZ'));
  return new Matrix4().compose(new Vector3(x, y, z), q, new Vector3(sx, sy, sz));
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string, ry = 0): ModelPart => ({
  geometry: new BoxGeometry(w, h, d),
  matrix: M(x, y, z, 0, ry),
  color,
});
const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, color: string, rx = 0, rz = 0, sx = 1, sz = 1): ModelPart => ({
  geometry: new CylinderGeometry(rt, rb, h, seg),
  matrix: M(x, y, z, rx, 0, rz, sx, 1, sz),
  color,
});
const cone = (r: number, h: number, seg: number, x: number, y: number, z: number, color: string, sx = 1, sz = 1): ModelPart => ({
  geometry: new ConeGeometry(r, h, seg),
  matrix: M(x, y, z, 0, 0, 0, sx, 1, sz),
  color,
});
const sph = (r: number, x: number, y: number, z: number, color: string, sx = 1, sy = 1, sz = 1, seg = 10): ModelPart => ({
  geometry: new SphereGeometry(r, seg, Math.max(6, seg - 3)),
  matrix: M(x, y, z, 0, 0, 0, sx, sy, sz),
  color,
});
const onion = (r: number, x: number, y: number, z: number, color: string, sx = 1, sy = 1): ModelPart[] => [
  sph(r, x, y, z, color, sx, sy, sx, 10),
  cone(r * 0.28, r * 0.9, 8, x, y + r * sy * 1.05, z, color),
  box(r * 0.07, r * 0.5, r * 0.07, x, y + r * sy * 1.45, z, '#d9b44a'),
];

// ---------------------------------------------------------------------------
// Модели 11 ориентиров каталога
// ---------------------------------------------------------------------------

function buildKremlin(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const brick = '#9a3a2f';
  const brickDark = '#7c2d25';
  const wallH = 16;
  const wallT = 8;
  const W = 540;
  const D = 380;
  parts.push(box(W, wallH, wallT, 0, wallH / 2, -D / 2, brick));
  parts.push(box(W, wallH, wallT, 0, wallH / 2, D / 2, brick));
  parts.push(box(wallT, wallH, D, -W / 2, wallH / 2, 0, brick));
  parts.push(box(wallT, wallH, D, W / 2, wallH / 2, 0, brick));
  // зубцы-парапет (упрощённо)
  parts.push(box(W, 2, wallT + 1.5, 0, wallH + 1, -D / 2, brickDark));
  parts.push(box(W, 2, wallT + 1.5, 0, wallH + 1, D / 2, brickDark));
  // башни по углам и вдоль стен
  const tower = (x: number, z: number, h: number, roof = 16, star = false) => {
    parts.push(cyl(9, 11, h, 8, x, h / 2, z, brick));
    parts.push(cone(12, roof, 8, x, h + roof / 2, z, '#2f6b47'));
    if (star) parts.push(sph(2.4, x, h + roof + 2, z, '#d62828', 1, 1, 1, 8));
  };
  tower(-W / 2, -D / 2, 34, 16, true);
  tower(W / 2, -D / 2, 34, 16, true);
  tower(-W / 2, D / 2, 34, 16, true);
  tower(W / 2, D / 2, 34, 16, true);
  tower(0, D / 2, 40, 18, true);
  tower(-W / 2, 0, 36, 16, false);
  tower(W / 2, 0, 36, 16, false);
  // Спасская башня (восточная стена, ближе к Красной площади)
  parts.push(box(20, 48, 20, W / 2, 24, 40, brick));
  parts.push(box(1.2, 8, 8, W / 2 + 10.2, 36, 40, '#efe9d8'));
  parts.push(cyl(8, 10, 24, 8, W / 2, 60, 40, brick));
  parts.push(cone(10, 16, 8, W / 2, 80, 40, '#2f6b47'));
  parts.push(sph(2.8, W / 2, 91, 40, '#d62828', 1, 1, 1, 8));
  // Успенский собор, Архангельский, Благовещенский (упрощённые объёмы с золотыми главами)
  const cathedral = (x: number, z: number, w: number, h: number, domeR: number) => {
    parts.push(box(w, h, w * 0.85, x, h / 2, z, '#e6dfcf'));
    parts.push(cyl(domeR * 0.55, domeR * 0.62, 6, 10, x, h + 3, z, '#e6dfcf'));
    parts.push(...onion(domeR, x, h + 6 + domeR * 0.8, z, '#d9b44a', 1, 1.15));
  };
  cathedral(-40, -30, 36, 28, 6.5);
  cathedral(15, -45, 30, 24, 5.5);
  cathedral(-20, 65, 28, 22, 5);
  // Колокольня Ивана Великого
  parts.push(cyl(5.5, 7.5, 62, 8, 35, 31, -5, '#ece6d8'));
  parts.push(cyl(4.2, 5.2, 14, 8, 35, 69, -5, '#ece6d8'));
  parts.push(...onion(4.6, 35, 82, -5, '#d9b44a', 1, 1.15));
  // Большой Кремлёвский дворец и Арсенал
  parts.push(box(150, 20, 34, 15, 10, -D / 2 + 32, '#d8c7a7'));
  parts.push(box(120, 28, 26, 10, 14, -D / 2 + 64, '#d3bf9a'));
  parts.push(box(16, 12, 120, -W / 2 + 26, 6, 10, '#c9b489'));
  return { parts, height: 95 };
}

function buildRedSquare(): { parts: ModelPart[]; height: number } {
  // D5: Красная площадь — открытое пространство, а не здание. Слои-заглушки D4 (настил
  // 310×72 м, коробка ГУМа, Мавзолей, Лобное место) перекрывали реальную застройку OSM
  // и создавали «лишние здания» на площади. Реальные ГУМ, Исторический музей, Мавзолей,
  // Лобное место, Казанский собор и собор Василия Блаженного приходят из слоя building
  // OpenMapTiles (включая building:part). Процедурная геометрия для площади не строится;
  // поиск и карточка объекта «Красная площадь» остаются.
  return { parts: [], height: 0 };
}

function buildStBasil(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const white = '#e9e3d6';
  const red = '#9e3f33';
  parts.push(box(30, 6, 30, 0, 3, 0, red));
  parts.push(cyl(13, 14, 12, 10, 0, 12, 0, white));
  // центральный шатровый храм
  parts.push(cyl(7.5, 8.5, 24, 8, 0, 30, 0, red));
  parts.push(cone(8.2, 24, 8, 0, 54, 0, '#2f7a5a'));
  parts.push(...onion(2.0, 0, 68, 0, '#d9b44a', 1, 1.1));
  // восемь приделов с разноцветными куполами
  const colors = ['#c94a3c', '#2f6fb0', '#4f9b59', '#e0b23a', '#7a4fa0', '#e07a2f', '#3f8f8a', '#b84a6a'];
  const pos = [
    [-11, -11], [11, -11], [-11, 11], [11, 11],
    [0, -13], [0, 13], [-13, 0], [13, 0],
  ];
  for (let i = 0; i < pos.length; i++) {
    const [x, z] = pos[i];
    const h = 14 + (i % 3) * 3;
    parts.push(cyl(4.5, 5, h, 8, x, 10 + h / 2, z, i % 2 ? white : red));
    parts.push(...onion(4.2, x, 10 + h + 5.5, z, colors[i], 1, 1.25));
  }
  return { parts, height: 72 };
}

function buildBolshoi(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  parts.push(box(104, 22, 62, 0, 11, 0, '#d6c4a4'));
  parts.push(box(108, 4, 66, 0, 24, 0, '#8d9195'));
  // портик с колоннами (обращён к площади, юг = +Z)
  parts.push(box(62, 3, 18, 0, 1.5, 40, '#cfc4ae'));
  parts.push(box(56, 3, 12, 0, 21, 38, '#e2d5bc'));
  for (let i = 0; i < 8; i++) {
    parts.push(cyl(1.25, 1.4, 18, 8, -22.4 + i * 6.4, 11.5, 40, '#e8e1d2'));
  }
  parts.push(cone(15, 8, 4, 0, 27.5, 38, '#e2d5bc', 1, 0.22));
  // квадрига (упрощённый силуэт)
  parts.push(box(12, 3, 3, 0, 34, 35, '#3d3a37'));
  for (let i = -1; i <= 1; i++) parts.push(box(1.2, 4, 1.2, i * 3.5, 37, 34, '#3d3a37'));
  parts.push(cyl(1.4, 1.8, 7, 8, 0, 37.5, 34, '#3d3a37'));
  // боковые корпуса
  parts.push(box(26, 16, 50, -58, 8, 0, '#cdbb9c'));
  parts.push(box(26, 16, 50, 58, 8, 0, '#cdbb9c'));
  return { parts, height: 40 };
}

function buildCity(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const towers: { x: number; z: number; w: number; d: number; h: number; c: string }[] = [
    { x: 20, z: -10, w: 38, d: 38, h: 374, c: '#3e6988' }, // Федерация
    { x: -35, z: 15, w: 36, d: 36, h: 354, c: '#45718f' }, // OKO
    { x: 55, z: 25, w: 30, d: 30, h: 339, c: '#4f7c98' }, // Меркурий
    { x: -10, z: 55, w: 32, d: 30, h: 302, c: '#3b6482' }, // Город столиц
    { x: 25, z: 55, w: 28, d: 30, h: 290, c: '#3b6482' },
    { x: -65, z: 40, w: 40, d: 26, h: 268, c: '#4b7894' }, // Набережная
    { x: -55, z: -35, w: 30, d: 30, h: 239, c: '#557f9b' }, // Империя
    { x: 65, z: -35, w: 26, d: 26, h: 255, c: '#4d7995' }, // Эволюция
    { x: -5, z: -55, w: 34, d: 28, h: 309, c: '#416c8a' }, // Евразия
    { x: 90, z: 0, w: 30, d: 34, h: 132, c: '#5a839e' }, // Северная башня
  ];
  for (const t of towers) {
    parts.push(box(t.w, t.h, t.d, t.x, t.h / 2, t.z, t.c));
    const stripe = '#9fc0d6';
    for (let k = 1; k <= 3; k++) {
      parts.push(box(t.w + 0.4, 2.2, t.d + 0.4, t.x, t.h * (k / 4), t.z, stripe));
    }
    // вертикальная светлая кромка и шпиль
    parts.push(box(2.4, t.h * 0.92, 2.4, t.x - t.w * 0.25, t.h * 0.47, t.z - t.d * 0.25, '#b5d2e5'));
    if (t.h > 230) {
      parts.push(cyl(1.4, 2.4, 26, 6, t.x, t.h + 13, t.z, '#d8dde2'));
    }
    parts.push(box(t.w * 0.72, 6, t.d * 0.72, t.x, t.h + 2.5, t.z, '#6e8699'));
  }
  parts.push(box(150, 4, 170, 10, 2, 0, '#7a7f84'));
  return { parts, height: 400 };
}

function buildOstankino(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const concrete = '#c9c6bd';
  parts.push(cyl(11, 15, 40, 12, 0, 20, 0, '#a9a69f'));
  parts.push(cyl(6.5, 9, 300, 10, 0, 190, 0, concrete));
  // смотровая площадка / технические этажи
  parts.push(cyl(15.5, 15.5, 7, 14, 0, 337, 0, '#59646e'));
  parts.push(cyl(16.5, 16.5, 2, 14, 0, 341.5, 0, '#d5d2ca'));
  parts.push(cyl(12.5, 12.5, 3, 14, 0, 345.5, 0, '#737d87'));
  parts.push(cyl(3.2, 5.2, 110, 8, 0, 395, 0, concrete));
  parts.push(cyl(0.9, 2.2, 85, 6, 0, 492, 0, '#d8d6cf'));
  parts.push(cyl(0.35, 0.65, 28, 5, 0, 548, 0, '#d8d6cf'));
  return { parts, height: 560 };
}

function buildChristSaviour(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const white = '#e9e5dc';
  const gold = '#d4af45';
  parts.push(box(96, 4, 96, 0, 2, 0, '#c9c3b6'));
  parts.push(box(72, 54, 72, 0, 29, 0, white));
  // портики-выступы по сторонам
  for (let s = -1; s <= 1; s += 2) {
    parts.push(box(34, 44, 6, 0, 26, s * 38, white));
    parts.push(box(6, 44, 34, s * 38, 26, 0, white));
    for (let i = -2; i <= 2; i++) {
      parts.push(cyl(1.5, 1.7, 22, 6, i * 6.2, 15, s * 41.2, '#d6d0c4'));
      parts.push(cyl(1.5, 1.7, 22, 6, s * 41.2, 15, i * 6.2, '#d6d0c4'));
    }
  }
  parts.push(cyl(18, 20, 20, 16, 0, 66, 0, white));
  parts.push(...onion(18, 0, 86, 0, gold, 1, 0.82));
  for (const [x, z] of [[-26, -26], [26, -26], [-26, 26], [26, 26]] as const) {
    parts.push(cyl(6, 7, 14, 10, x, 60, z, white));
    parts.push(...onion(5.4, x, 70, z, gold, 1, 0.95));
  }
  return { parts, height: 108 };
}

function buildMSU(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const cream = '#d8ccb6';
  const dark = '#5d646d';
  parts.push(box(120, 12, 36, 0, 6, 0, cream));
  parts.push(box(44, 128, 44, 0, 64, 0, cream));
  for (let y = 14; y < 128; y += 12) parts.push(box(44.6, 3, 44.6, 0, y, 0, dark));
  parts.push(box(30, 24, 30, 0, 140, 0, cream));
  parts.push(box(18, 38, 18, 0, 171, 0, cream));
  parts.push(cyl(2.2, 4.2, 44, 8, 0, 212, 0, '#d9d2c1'));
  parts.push(cone(2.0, 14, 8, 0, 240, 0, '#d9b44a'));
  // боковые крылья
  for (const s of [-1, 1]) {
    parts.push(box(42, 58, 26, s * 58, 29, 0, cream));
    parts.push(box(28, 36, 22, s * 88, 18, 0, cream));
    for (let y = 10; y < 58; y += 10) parts.push(box(42.4, 2.4, 26.4, s * 58, y, 0, dark));
  }
  parts.push(box(40, 28, 30, 0, 14, 24, cream));
  for (let i = -2; i <= 2; i++) parts.push(cyl(1.4, 1.6, 18, 6, i * 6.5, 22, 39.6, '#e7dfcd'));
  return { parts, height: 250 };
}

function buildLuzhniki(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  parts.push(cyl(135, 145, 28, 28, 0, 14, 0, '#c7cacf', 0, 0, 1.22, 0.92));
  parts.push(cyl(139, 139, 4, 28, 0, 29, 0, '#e3e5e8', 0, 0, 1.22, 0.92));
  parts.push(cyl(92, 92, 1.2, 24, 0, 1.2, 0, '#3f7a4a', 0, 0, 1.22, 0.92));
  // внешние вертикальные рёбра
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    const x = Math.cos(a) * 143;
    const z = Math.sin(a) * 109;
    parts.push(box(4, 28, 4, x, 14, z, '#dfe1e4', -a));
  }
  parts.push(cyl(70, 70, 10, 24, 0, 33, 0, '#d4d6d9', 0, 0, 1.22, 0.92));
  return { parts, height: 40 };
}

function buildVDNX(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  // Главная арка
  parts.push(box(10, 32, 8, -22, 16, 0, '#e8e2d4'));
  parts.push(box(10, 32, 8, 22, 16, 0, '#e8e2d4'));
  parts.push(box(54, 6, 9, 0, 33, 0, '#e8e2d4'));
  parts.push(box(40, 2.5, 7, 0, 36.2, 0, '#d6b04a'));
  for (let i = -2; i <= 2; i++) parts.push(box(4, 18, 7, i * 9, 18, 0, '#d9d1be'));
  // Центральный павильон
  parts.push(box(58, 22, 34, 0, 11, 52, '#e7e0d0'));
  parts.push(box(26, 38, 26, 0, 19, 52, '#ddd4c0'));
  parts.push(cyl(6.5, 8, 12, 8, 0, 44, 52, '#d8cfb8'));
  parts.push(cone(7.5, 24, 8, 0, 62, 52, '#d2b04c'));
  parts.push(box(0.8, 10, 0.8, 0, 76, 52, '#d2b04c'));
  // Ракета «Восток» на площади (упрощённо)
  parts.push(cyl(4.2, 5.2, 38, 10, 72, 20, 60, '#c8cdd2'));
  parts.push(cone(4.4, 14, 10, 72, 46, 60, '#c8cdd2'));
  parts.push(cyl(1.4, 4.2, 8, 10, 72, 3, 60, '#8f969c'));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    parts.push(cone(1.8, 14, 6, 72 + Math.cos(a) * 6.5, 14, 60 + Math.sin(a) * 6.5, '#aeb4ba'));
  }
  return { parts, height: 80 };
}

function buildZaryadye(): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  parts.push(box(250, 1.6, 130, 0, 0.8, 0, '#4e7c4a'));
  parts.push(box(170, 2.5, 40, -10, 2.2, 35, '#6f8f5b'));
  // парящий мост (V-образная консоль)
  parts.push(box(120, 2.2, 13, 20, 14, 64, '#d9dde0', 0.28));
  parts.push(box(92, 2.2, 11, 108, 20, 72, '#d9dde0', -0.2));
  parts.push(box(10, 14, 10, -34, 7, 46, '#8b9298'));
  parts.push(box(10, 20, 10, 74, 10, 62, '#8b9298'));
  // стеклянный купол филармонии
  parts.push(sph(24, -55, 8, -10, '#7d9eb0', 1.25, 0.55, 1, 14));
  parts.push(box(30, 8, 20, -55, 4, -10, '#95a7b2'));
  // павильоны и деревья
  for (let i = 0; i < 6; i++) parts.push(cyl(0.5, 0.7, 5, 5, -90 + i * 28, 4, 5 + (i % 2) * 14, '#6a4f39'));
  for (let i = 0; i < 6; i++) parts.push(sph(4, -90 + i * 28, 10, 5 + (i % 2) * 14, '#4f8a4f', 1, 1.1, 1, 8));
  return { parts, height: 30 };
}

// ---------------------------------------------------------------------------
// Дополнительные модели: вокзалы и мосты
// ---------------------------------------------------------------------------

function buildStation(variant: string): { parts: ModelPart[]; height: number } {
  const palettes: Record<string, [string, string, string]> = {
    stationBelorussky: ['#d8d2c6', '#9a8d7a', '#40605a'],
    stationKazansky: ['#c9a98a', '#8f5a45', '#3c6e58'],
    stationYaroslavsky: ['#d9c6a5', '#8a6f52', '#3f6b58'],
    stationLeningradsky: ['#d2c3a9', '#8c7a62', '#7c5a45'],
    stationKursky: ['#cfc2ad', '#7c6a58', '#546b7a'],
    stationPaveletsky: ['#d7cbb8', '#8b6f58', '#5a7a6a'],
    stationKievsky: ['#d0c5b2', '#7f6a58', '#4d6d85'],
    stationRizhsky: ['#c8b79e', '#5a7a5d', '#6b4a3d'],
    stationSavelovsky: ['#cfc7b8', '#84725f', '#4d6a7a'],
  };
  const [wall, accent, roof] = palettes[variant] ?? ['#d4c8b3', '#887660', '#4d6a6a'];
  const parts: ModelPart[] = [];
  const tall = variant === 'stationKazansky' || variant === 'stationYaroslavsky' || variant === 'stationKievsky';
  parts.push(box(140, 4, 60, 0, 2, 0, '#bdb7ab'));
  parts.push(box(118, 24, 46, 0, 16, 0, wall));
  parts.push(box(122, 4, 50, 0, 29, 0, roof));
  // ризалит/фронтон
  parts.push(box(42, 30, 12, 0, 19, 26, accent));
  parts.push(box(50, 4, 14, 0, 35, 26, wall));
  // окна-арки (упрощённо)
  for (let i = -4; i <= 4; i++) {
    parts.push(box(3.2, 7, 1.2, i * 11, 15, 23.3, '#3e4a54'));
    if (i !== 0) parts.push(cyl(2.0, 2.0, 1.2, 8, i * 11, 18.5, 23.3, '#3e4a54', Math.PI / 2));
  }
  // часовая башня
  const th = tall ? 58 : 46;
  parts.push(box(18, th, 18, 0, th / 2 + 6, -2, wall));
  parts.push(box(20, 3, 20, 0, th + 7.5, -2, accent));
  parts.push(cone(13, 18, 4, 0, th + 18, -2, roof));
  parts.push(box(0.8, 10, 0.8, 0, th + 32, -2, '#d4b24a'));
  parts.push(cyl(4.2, 4.2, 1.0, 12, 0, th - 6, 7.4, '#f0ead8', Math.PI / 2));
  parts.push(box(0.5, 3.4, 0.6, 0, th - 6, 7.9, '#333a40'));
  // боковые крылья
  parts.push(box(28, 16, 38, -72, 12, 0, wall));
  parts.push(box(28, 16, 38, 72, 12, 0, wall));
  // платформы/навесы за зданием
  parts.push(box(150, 1.2, 30, 0, 4.5, -42, '#8d9196'));
  for (let i = -3; i <= 3; i++) parts.push(cyl(0.5, 0.6, 6, 5, i * 22, 5, -46, '#6b7178'));
  return { parts, height: th + 38 };
}

function buildBridge(variant: string): { parts: ModelPart[]; height: number } {
  const parts: ModelPart[] = [];
  const length = variant === 'bridgeKrymsky' ? 300 : variant === 'bridgePatriarshy' ? 220 : lineLength(variant);
  const width = variant === 'bridgePatriarshy' ? 12 : 30;
  const deckColor = variant === 'bridgePatriarshy' ? '#d7dbde' : '#7c8188';
  parts.push(box(length, 3, width, 0, 8, 0, deckColor));
  parts.push(box(length, 0.8, width + 1.5, 0, 9.8, 0, '#aeb3b8'));
  // опоры
  for (const x of [-length * 0.33, length * 0.33]) {
    parts.push(box(10, 10, width + 4, x, 3, 0, '#9a9a95'));
  }
  if (variant === 'bridgeKrymsky') {
    for (const x of [-length * 0.25, length * 0.25]) {
      parts.push(box(5, 30, 5, x, 16, -width / 2 + 2, '#c8ccd0'));
      parts.push(box(5, 30, 5, x, 16, width / 2 - 2, '#c8ccd0'));
      parts.push(box(6, 33, width, x, 32, 0, '#c8ccd0'));
    }
    // цепи/нити (упрощённо)
    for (const z of [-width / 2 + 2, width / 2 - 2]) {
      parts.push(box(length * 0.62, 0.9, 0.9, 0, 20, z, '#a9afb4', 0));
      parts.push(box(length * 0.34, 0.9, 0.9, -length * 0.38, 14, z, '#a9afb4', 0.16));
      parts.push(box(length * 0.34, 0.9, 0.9, length * 0.38, 14, z, '#a9afb4', -0.16));
    }
  } else if (variant === 'bridgePatriarshy') {
    // белая арка
    parts.push(box(16, 22, 4, -length * 0.18, 18, -width / 2 + 3, '#e3e6e8'));
    parts.push(box(16, 22, 4, length * 0.18, 18, -width / 2 + 3, '#e3e6e8'));
    parts.push(box(16, 22, 4, -length * 0.18, 18, width / 2 - 3, '#e3e6e8'));
    parts.push(box(16, 22, 4, length * 0.18, 18, width / 2 - 3, '#e3e6e8'));
    parts.push(box(length * 0.36, 4, width, 0, 27, 0, '#e3e6e8'));
    parts.push(cyl(length * 0.2, length * 0.2, width - 4, 16, 0, 12, 0, '#e3e6e8', Math.PI / 2, 0, 1, 0.25));
  } else {
    // арочный автодорожный мост
    parts.push(box(length * 0.28, 10, width + 2, 0, 12, 0, '#b9b9b3'));
    parts.push(box(length * 0.55, 2, 4, 0, 17, -width / 2 + 3, '#cfd2d4'));
    parts.push(box(length * 0.55, 2, 4, 0, 17, width / 2 - 3, '#cfd2d4'));
  }
  return { parts, height: variant === 'bridgeKrymsky' ? 36 : 30 };
}

function lineLength(variant: string): number {
  if (variant === 'bridgeKamenny') return 480;
  if (variant === 'bridgeMoskvoretsky') return 550;
  return 360;
}

const LANDMARK_BUILDERS: Record<string, () => { parts: ModelPart[]; height: number }> = {
  buildKremlin,
  buildRedSquare,
  buildStBasil,
  buildBolshoi,
  buildCity,
  buildOstankino,
  buildChristSaviour,
  buildMSU,
  buildLuzhniki,
  buildVDNX,
  buildZaryadye,
};

export class LandmarksLayer implements OverlayLayer {
  readonly root = new Group();
  private readonly material = new MeshLambertMaterial({ vertexColors: true });
  private readonly items: LandmarkRuntime[] = [];
  private epochYear: number | null = null;
  private osmCovered: ((lat: number, lon: number) => boolean) | null = null;

  constructor(
    landmarks: LandmarkInfo[],
    extras: ExtraPlaceDef[],
    private readonly epochs: EpochsFile | null = null,
  ) {
    this.root.name = 'landmarks-layer';
    for (const lm of landmarks) {
      if (!Number.isFinite(lm.lat) || !Number.isFinite(lm.lon)) continue;
      const builder = LANDMARK_BUILDERS[lm.builder];
      if (!builder) continue;
      const built = builder();
      // Пустые модели (например, Красная площадь — открытое пространство) не создают меш.
      if (!built.parts.length) continue;
      const geo: BufferGeometry = mergeParts(built.parts);
      const mesh = new Mesh(geo, this.material);
      mesh.name = `landmark-${lm.builder}`;
      const local = geodeticToThreeLocal(lm.lat, lm.lon, 0, GEO_ANCHOR);
      mesh.position.set(local.x, 0, local.z);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.root.add(mesh);
      this.items.push({
        id: `landmark:${lm.builder}`,
        name: lm.name,
        lat: lm.lat,
        lon: lm.lon,
        x: local.x,
        y: 0,
        z: local.z,
        height: built.height,
        mesh,
        intervals: this.epochs?.landmarks[lm.name] ?? null,
        approxYear: null,
        osmSuppressible: !OSM_ALWAYS_KEEP.has(lm.builder),
        visibleByEpoch: true,
      });
    }
    for (const ex of extras) {
      const built = ex.kind === 'bridge' ? buildBridge(ex.model) : buildStation(ex.model);
      if (!built.parts.length) continue;
      const geo = mergeParts(built.parts);
      const mesh = new Mesh(geo, this.material);
      mesh.name = `extra-${ex.model}`;
      const local = geodeticToThreeLocal(ex.lat, ex.lon, 0, GEO_ANCHOR);
      mesh.position.set(local.x, 0, local.z);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.root.add(mesh);
      this.items.push({
        id: ex.id,
        name: ex.name,
        lat: ex.lat,
        lon: ex.lon,
        x: local.x,
        y: 0,
        z: local.z,
        height: built.height,
        mesh,
        intervals: null,
        approxYear: ex.approxYear,
        // Вокзалы — здания (в OSM обычно есть); мосты — нет, их модель остаётся всегда.
        osmSuppressible: ex.kind === 'rail',
        visibleByEpoch: true,
      });
    }
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  /**
   * D5: подмена процедурных заглушек реальными OSM-зданиями. Если слой зданий видим и
   * тайл с застройкой вокруг ориентира уже загружен, приближённая коробка скрывается —
   * иначе она перекрывает настоящую геометрию (Кремль, ГУМ, Большой театр и т.п.).
   * При отключённом слое зданий или вне загруженных тайлов модели снова показываются.
   */
  setOsmBuildingCoverage(covered: ((lat: number, lon: number) => boolean) | null): void {
    this.osmCovered = covered;
    for (const it of this.items) this.applyVisibility(it);
  }

  private applyVisibility(it: LandmarkRuntime): void {
    let visible = it.visibleByEpoch;
    if (visible && it.osmSuppressible && this.osmCovered && this.osmCovered(it.lat, it.lon)) visible = false;
    it.mesh.visible = visible;
  }

  setEpochYear(year: number | null): void {
    this.epochYear = year;
    for (const it of this.items) {
      let visible = true;
      if (year != null) {
        if (it.intervals && it.intervals.length) {
          visible = isLandmarkPresent(this.epochs as EpochsFile, it.name, year);
        }
        if (it.approxYear != null && year < it.approxYear) visible = false;
      }
      it.visibleByEpoch = visible;
      this.applyVisibility(it);
    }
  }

  getPickables(): LandmarkPickInfo[] {
    const out: LandmarkPickInfo[] = [];
    if (!this.root.visible) return out;
    for (const it of this.items) {
      if (!it.mesh.visible) continue;
      out.push({ id: it.id, name: it.name, agentId: 0, x: it.x, y: Math.min(it.height * 0.45, 130), z: it.z });
    }
    return out;
  }

  /** D4: точный выбор ориентира/вокзала/моста лучом камеры по его 3D-модели. */
  pickByRay(raycaster: Raycaster): LandmarkPickInfo | null {
    if (!this.root.visible) return null;
    this.root.updateMatrixWorld(true);
    const meshes: Mesh[] = [];
    for (const it of this.items) if (it.mesh.visible) meshes.push(it.mesh);
    if (!meshes.length) return null;
    const hits = raycaster.intersectObjects(meshes, false);
    for (const hit of hits) {
      const it = this.items.find((x) => x.mesh === hit.object);
      if (it) {
        return { id: it.id, name: it.name, agentId: 0, x: it.x, y: Math.min(it.height * 0.45, 130), z: it.z };
      }
    }
    return null;
  }

  getStats(): { total: number; visible: number } {
    let visible = 0;
    for (const it of this.items) if (it.mesh.visible) visible++;
    return { total: this.items.length, visible };
  }

  dispose(): void {
    for (const it of this.items) {
      it.mesh.removeFromParent();
      it.mesh.geometry.dispose();
    }
    this.items.length = 0;
    this.material.dispose();
  }
}

