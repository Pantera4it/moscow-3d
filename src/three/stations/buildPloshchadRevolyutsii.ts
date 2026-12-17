/**
 * D7.1 — станция «Площадь Революции» (Арбатско-Покровская линия, 1938, арх. А. Душкин).
 *
 * Тип из справочных данных: пилонная. Приближённая визуальная модель:
 *  - три зала, разделённые массивными пилонами с арочными проходами;
 *  - бронзовые скульптурные фигуры в нишах-арках (упрощённые силуэты);
 *  - светло-серый и тёплый мрамор, свод.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы.
 */
import { DoubleSide, Group, Mesh, MeshLambertMaterial } from 'three';
import { buildStationMaterials, box, buildPylon, buildVaultSurface, buildArchHead, mesh, buildChandelierFixture, buildChandelierBulbs } from './stationParts';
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

export const REVOLYUTSII_METRICS: StationMetrics = {
  halfLen: 52,
  hallHeight: 5.8,
  platformWidth: 7.4,
  platformEdge: 3.7,
  platformH: 1.1,
  trackBayHalf: 8.6,
};

/** Упрощённая бронзовая фигура в арочной нише. */
function buildBronzeFigure(): Group {
  const g = new Group();
  const bronze = new MeshLambertMaterial({ color: 0x6b5a33, side: DoubleSide });
  const gear = new MeshLambertMaterial({ color: 0x4c4027, side: DoubleSide });
  g.add(mesh(box(0.9, 0.5, 0.9, 0, 0.25, 0), gear));
  g.add(mesh(box(0.5, 0.9, 0.4, 0, 0.95, 0), bronze));
  g.add(mesh(box(0.42, 0.5, 0.34, 0, 1.55, 0), bronze));
  g.add(mesh(box(0.26, 0.26, 0.26, 0, 1.95, 0), bronze));
  g.add(mesh(box(0.16, 0.6, 0.16, -0.3, 1.35, 0), bronze));
  g.add(mesh(box(0.16, 0.6, 0.16, 0.3, 1.35, 0), bronze));
  return g;
}

export function buildPloshchadRevolyutsii(): Group {
  const group = new Group();
  group.name = 'station-ploshchad-revolyutsii';
  const mats = buildStationMaterials();
  const m = REVOLYUTSII_METRICS;

  mats.wall = new MeshLambertMaterial({ color: 0xc4beb2, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xd6d1c6, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x8a8477, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xbdb6a8, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#928b7d' });
  installPlatformSigns(group, m, 'ПЛОЩАДЬ РЕВОЛЮЦИИ', { color: '#0f4c5c' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.0;
  const rise = 1.6;

  // Центральный свод над платформой
  const centralVault = mesh(buildVaultSurface(7.6, rise, 2 * half, 20, true), mats.ceil, 'rev-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);
  // Боковые своды над путями
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.6, 1.2, 2 * half, 14, true), mats.ceil, 'rev-side-vault');
    sideVault.position.set(0, 4.0, side * 6.4);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.0, 0.3, 0, 2.0, side * 8.6), mats.wall));
  }

  // Ряды массивных пилонов вдоль платформы (с арочными проходами между ними)
  const pylonGeo = buildPylon(2.0, 2.4, spring);
  const pylonStep = 4.4;
  const pylonStart = -half + 5;
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const pylon = new Mesh(pylonGeo, mats.column);
      pylon.position.set(x, m.platformH, side * (m.platformEdge - 0.9));
      group.add(pylon);
    }
  }

  // Арочные проходы между соседними пилонами (арка заполняет проём над проходом)
  const gap = pylonStep - 2.0;
  const archGeo = buildArchHead(gap / 2, 2.4, 0.14);
  const archY = m.platformH + spring - gap / 2 - 0.05;
  for (let x = pylonStart + pylonStep / 2; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const arch = new Mesh(archGeo, mats.wall);
      arch.position.set(x, archY, side * (m.platformEdge - 0.9));
      group.add(arch);
    }
    // бронзовая фигура в арочном проёме (у края платформы)
    if (x < 0) {
      const fig = buildBronzeFigure();
      fig.position.set(x, m.platformH, -m.platformEdge + 1.9);
      group.add(fig);
    }
  }

  // Люстры-светильники в центральном зале (каркас + яркие плафоны)
  const fixGeo = buildChandelierFixture(0.6, 1.4);
  const bulbGeo = buildChandelierBulbs(0.6, 1.4);
  for (let x = -half + 10; x <= half - 10; x += 12) {
    const fx = new Mesh(fixGeo, mats.chandelier ?? mats.lamp);
    fx.position.set(x, m.hallHeight - 0.6, 0);
    group.add(fx);
    const bulbs = new Mesh(bulbGeo, mats.lamp);
    bulbs.position.set(x, m.hallHeight - 0.6, 0);
    group.add(bulbs);
  }
  installLineLamps(group, mats, m, 6.4, 12);

  installEscalatorNode(group, mats, m, 1);
  installEscalatorNode(group, mats, m, -1);
  installExitBoard(group, mats, m, 1);
  installSignPillar(group, mats, 'ПЛОЩАДЬ РЕВОЛЮЦИИ', -half + 10, 0, 3.2);

  return group;
}
