/**
 * D7.1 — станция «Комсомольская» (Кольцевая линия, 1952, сталинский ампир).
 *
 * Тип из справочных данных: колонная трёхсводчатая. Приближённая визуальная модель:
 *  - высокий торжественный зал с массивными каннелированными колоннами;
 *  - богато декорированный свод (кессоны), крупные люстры на цепочках;
 *  - тёплый мраморный пол, лепные карнизы.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы.
 */
import { Group, Mesh, MeshLambertMaterial, PlaneGeometry, DoubleSide, CanvasTexture, SRGBColorSpace } from 'three';
import { buildStationMaterials, box, buildColumn, buildVaultSurface, mesh } from './stationParts';
import {
  installBenches,
  installChandelierRow,
  installEscalatorNode,
  installExitBoard,
  installHallBase,
  installPlatformSigns,
  installSignPillar,
  type StationMetrics,
} from './stationLayout';

export const KOMSOMOLSKAYA_METRICS: StationMetrics = {
  halfLen: 56,
  hallHeight: 7.4,
  platformWidth: 8.4,
  platformEdge: 4.2,
  platformH: 1.1,
  trackBayHalf: 9.6,
};

/** Текстура кессонного потолка (лепнина, золотистые тона). */
function makeCofferTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#d9c690';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#8a6a2a';
  ctx.lineWidth = 8;
  ctx.strokeRect(12, 12, 232, 232);
  ctx.strokeStyle = '#b8944a';
  ctx.lineWidth = 4;
  ctx.strokeRect(40, 40, 176, 176);
  ctx.fillStyle = '#c9a44e';
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      if ((i + j) % 2 === 0) {
        ctx.beginPath();
        ctx.arc(60 + i * 20, 60 + j * 20, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export function buildKomsomolskaya(): Group {
  const group = new Group();
  group.name = 'station-komsomolskaya';
  const mats = buildStationMaterials();
  const m = KOMSOMOLSKAYA_METRICS;

  // Палитра: тёплый мрамор, золото, красноватый гранит
  mats.wall = new MeshLambertMaterial({ color: 0xcbb68a, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xe8dcc0, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x8a7a5e, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xb8a88a, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#8a7a5e' });
  installPlatformSigns(group, m, 'КОМСОМОЛЬСКАЯ', { color: '#7a1a1a' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 5.0;
  const rise = 2.4;

  // Высокий центральный свод
  const centralVault = mesh(buildVaultSurface(9.0, rise, 2 * half, 26, true), mats.ceil, 'komso-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.8, 1.4, 2 * half, 14, true), mats.ceil, 'komso-side-vault');
    sideVault.position.set(0, 5.0, side * 7.2);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 5.0, 0.3, 0, 2.5, side * 9.4), mats.wall));
  }

  // Массивные колонны по краям платформы (каннелированные)
  const colGeo = buildColumn(0.5, spring, 6);
  const colStep = 6.4;
  for (let x = -half + 5; x <= half - 5; x += colStep) {
    for (const side of [-1, 1]) {
      const col = new Mesh(colGeo, mats.column);
      col.position.set(x, m.platformH, side * (m.platformEdge - 0.5));
      group.add(col);
    }
  }

  // Кессонные вставки в своде (торжественный узор)
  const cofferMat = new MeshLambertMaterial({ map: makeCofferTexture() ?? undefined, side: DoubleSide });
  for (let x = -half + 10; x <= half - 10; x += 12) {
    const p = new Mesh(new PlaneGeometry(4.0, 4.0), cofferMat);
    p.rotation.x = Math.PI / 2;
    p.position.set(x, spring + rise - 0.35, 0);
    group.add(p);
  }

  // Крупные люстры на цепочках
  installChandelierRow(group, mats, m, 0, 14, 2.6);
  for (const side of [-1, 1]) {
    installChandelierRow(group, mats, m, side * 6.0, 20, 1.8);
  }

  // Эскалаторные узлы
  installEscalatorNode(group, mats, m, 1);
  installEscalatorNode(group, mats, m, -1);

  installExitBoard(group, mats, m, 1);
  installSignPillar(group, mats, 'КОМСОМОЛЬСКАЯ', -half + 10, 0, 3.2);

  return group;
}
