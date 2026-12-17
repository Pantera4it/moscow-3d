/**
 * D7.1 — станция «Маяковская» (Замоскворецкая линия, 1938, арх. А. Душкин).
 *
 * Тип из справочных данных: колонная трёхсводчатая. Приближённая визуальная модель:
 *  - лёгкие стальные колонны с капителями по краям платформы;
 *  - высокий центральный бочкообразный свод с овальными кессонами-светильниками;
 *  - боковые своды над путями; платформа, пути, скамейки, указатели.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы.
 */
import { DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, CanvasTexture } from 'three';
import { buildStationMaterials, box, buildColumn, buildVaultSurface, mesh } from './stationParts';
import {
  installBenches,
  installEscalatorNode,
  installExitBoard,
  installHallBase,
  installPlatformSigns,
  installSignPillar,
  installLineLamps,
  type StationMetrics,
} from './stationLayout';

export const MAYAKOVSKAYA_METRICS: StationMetrics = {
  halfLen: 52,
  hallHeight: 5.6,
  platformWidth: 7.2,
  platformEdge: 3.6,
  platformH: 1.1,
  trackBayHalf: 8.4,
};

/** Текстура мозаичного панно (упрощённый цветной узор для овального кессона). */
function makeMosaicTexture(seed = 1): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#1b2a4a';
  ctx.fillRect(0, 0, 128, 128);
  const palette = ['#d9b24a', '#7fb1e6', '#c4623a', '#e6d7a8', '#5a7fb0', '#3f6b52'];
  const cols = 16;
  const cell = 128 / cols;
  for (let yy = 0; yy < cols; yy++) {
    for (let xx = 0; xx < cols; xx++) {
      const n = (Math.sin(xx * 1.7 + yy * 0.9 + seed) + 1) * 0.5;
      ctx.fillStyle = palette[Math.floor(n * palette.length) % palette.length];
      ctx.fillRect(xx * cell, yy * cell, cell - 1, cell - 1);
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export function buildMayakovskaya(): Group {
  const group = new Group();
  group.name = 'station-mayakovskaya';
  const mats = buildStationMaterials();
  const m = MAYAKOVSKAYA_METRICS;

  installHallBase(group, mats, m, { floor: '#8f897e' });
  installPlatformSigns(group, m, 'МАЯКОВСКАЯ', { color: '#0f4c5c' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 3.6;
  const rise = 2.0;

  // Центральный свод над платформой
  const centralVault = mesh(buildVaultSurface(7.4, rise, 2 * half, 22, true), mats.ceil, 'mayak-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.6, 1.2, 2 * half, 14, true), mats.ceil, 'mayak-side-vault');
    sideVault.position.set(0, 3.9, side * 6.2);
    group.add(sideVault);
  }

  // Боковые стены под сводами путей
  for (const side of [-1, 1]) {
    group.add(mesh(box(2 * half, 3.9, 0.3, 0, 1.95, side * 8.3), mats.wall));
  }

  // Ряды стальных колонн по краям платформы
  const colGeo = buildColumn(0.24, spring, 6);
  const colStep = 4.6;
  for (let x = -half + 4; x <= half - 4; x += colStep) {
    for (const side of [-1, 1]) {
      const col = new Mesh(colGeo, mats.column);
      col.position.set(x, m.platformH, side * (m.platformEdge - 0.35));
      group.add(col);
    }
  }

  // Овальные мозаичные кессоны-светильники в центральном своде
  const mosaicMat = new MeshBasicMaterial({ map: makeMosaicTexture(3) ?? undefined, toneMapped: false, side: DoubleSide });
  for (let x = -half + 8; x <= half - 8; x += 8) {
    const coffer = new Mesh(new PlaneGeometry(2.6, 3.4), mosaicMat);
    coffer.rotation.x = Math.PI / 2;
    coffer.position.set(x, spring + rise - 0.3, 0);
    group.add(coffer);
  }

  // Светильники вдоль боковых сводов
  installLineLamps(group, mats, m, 6.2, 10);

  // Эскалаторные узлы в торцах
  installEscalatorNode(group, mats, m, 1);
  installEscalatorNode(group, mats, m, -1);

  // Указатель выхода и колонна-указатель
  installExitBoard(group, mats, m, 1);
  installSignPillar(group, mats, 'МАЯКОВСКАЯ', -half + 10, 0, 3.0);

  return group;
}
