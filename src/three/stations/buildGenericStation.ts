/**
 * D7.4 — параметрическая 3D-модель станции по архетипу (для всех станций, кроме десяти
 * эталонных). Использует общие компоненты D7.1–D7.3: основание/платформу/пути, порталы
 * с вестибюлем или переходом, подписи, лампы/люстры, своды, колонны, пилоны, арки.
 *
 * Детализация намеренно умеренная (в отличие от десяти эталонных станций): станция
 * узнаваема по архетипу (своды/колонны/пилоны/наземная/эстакадная), но декор — базовый.
 * Все параметры (глубина, тип, размеры) приближённые.
 */
import { DoubleSide, Group, MeshLambertMaterial, type Material } from 'three';
import {
  box,
  buildArchHead,
  buildColumn,
  buildPylon,
  buildSquareColumn,
  buildStationMaterials,
  buildVaultSurface,
  makeInstancedMesh,
  mesh,
} from './stationParts';
import {
  installBenches,
  installChandelierRow,
  installHallBase,
  installLineLamps,
  installPlatformSigns,
  installSignPillar,
  installVestibuleNode,
  type StationMetrics,
} from './stationLayout';
import type { StationMeta } from './stationTypes';

const WALL_SHADES = [0xe6e0d2, 0xdde2e4, 0xe9e2d4, 0xdcd6c8, 0xe4ddd5, 0xd8dfe2];
const FLOOR_CSS = ['#a8a498', '#918c82', '#98938a', '#84807a', '#b0aba0', '#a29a8f'];

export function metricsForArchetype(meta: StationMeta): StationMetrics {
  const halfLen = meta.halfLen;
  const platformWidth = 7.4 + (meta.hash % 3) * 0.4;
  const platformEdge = platformWidth / 2;
  const surfaceLike = meta.archetype === 'surface' || meta.archetype === 'elevated';
  const platformH = surfaceLike ? 0.35 : 1.1;
  const trackBayHalf = platformEdge + 4.4 + (meta.hash % 3) * 0.2;
  let hallHeight: number;
  switch (meta.archetype) {
    case 'column':
      hallHeight = 5.8;
      break;
    case 'pylon':
      hallHeight = 5.6;
      break;
    case 'single_vault':
      hallHeight = 6.2;
      break;
    case 'multi_span':
      hallHeight = 5.2;
      break;
    case 'shallow_column':
      hallHeight = 4.6;
      break;
    case 'surface':
    case 'elevated':
      hallHeight = 4.2;
      break;
    default:
      hallHeight = 5.4;
  }
  return { halfLen, hallHeight, platformWidth, platformEdge, platformH, trackBayHalf };
}

function applyPalette(mats: Record<string, Material>, meta: StationMeta): string {
  const idx = meta.hash % WALL_SHADES.length;
  mats.wall = new MeshLambertMaterial({ color: WALL_SHADES[idx], side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xe2ded5, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xf0ece2, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xc9a44e, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x9a948a, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xcdc7ba, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x4a3b22, side: DoubleSide });
  return FLOOR_CSS[idx];
}

/** Три свода: центральный над платформой, боковые над путями, наружные стены. */
function addTripleVault(
  group: Group,
  mats: Record<string, Material>,
  m: StationMetrics,
  spring: number,
  rise: number,
): void {
  const half = m.halfLen;
  const central = mesh(buildVaultSurface(m.platformWidth + 0.5, rise, 2 * half, 18, true), mats.ceil, 'gen-central-vault');
  central.position.y = spring;
  group.add(central);
  const sideSpring = spring - 0.4;
  const sideW = m.trackBayHalf - m.platformEdge;
  const sideCenter = (m.trackBayHalf + m.platformEdge) / 2;
  for (const side of [-1, 1]) {
    const v = mesh(buildVaultSurface(sideW + 0.3, 1.1, 2 * half, 10, true), mats.ceil, 'gen-side-vault');
    v.position.set(0, sideSpring, side * sideCenter);
    group.add(v);
    group.add(mesh(box(2 * half, sideSpring, 0.3, 0, sideSpring / 2, side * (m.trackBayHalf - 0.15)), mats.wall));
  }
}

/**
 * Строит 3D-интерьер станции по метаданным (архетип, линия, глубина).
 * Возвращает группу в локальной СК станции (центр на оси платформы, +X вдоль платформы).
 */
export function buildGenericStation(meta: StationMeta): Group {
  const group = new Group();
  group.name = `station-generic-${meta.name}`;
  const mats = buildStationMaterials();
  const floorCss = applyPalette(mats, meta);
  const m = metricsForArchetype(meta);
  const a = meta.archetype;
  const half = m.halfLen;
  const accent = meta.lineColor;

  installHallBase(group, mats, m, { floor: floorCss, endStyle: 'portal' });
  installPlatformSigns(group, m, meta.name.toUpperCase(), { color: accent, step: 20 });
  installBenches(group, mats, m, 24);

  switch (a) {
    case 'column': {
      const spring = 4.0;
      const rise = 1.8;
      addTripleVault(group, mats, m, spring, rise);
      const colGeo = buildColumn(0.28, spring, 4);
      const items: { x: number; y: number; z: number }[] = [];
      for (let x = -half + 5; x <= half - 5; x += 4.8) {
        for (const side of [-1, 1]) items.push({ x, y: m.platformH, z: side * (m.platformEdge - 0.45) });
      }
      group.add(makeInstancedMesh(colGeo, mats.column, items, 'gen-columns'));
      installLineLamps(group, mats, m, m.platformEdge - 1.0, 12);
      installChandelierRow(group, mats, m, 0, 18, 1.6);
      break;
    }
    case 'pylon': {
      const spring = 4.0;
      const rise = 1.6;
      addTripleVault(group, mats, m, spring, rise);
      const step = 5.2;
      const pylonZ = m.platformEdge - 0.95;
      const pylonGeo = buildPylon(1.8, 2.0, spring);
      const pylonItems: { x: number; y: number; z: number }[] = [];
      for (let x = -half + 5; x <= half - 5; x += step) {
        for (const side of [-1, 1]) pylonItems.push({ x, y: m.platformH, z: side * pylonZ });
      }
      group.add(makeInstancedMesh(pylonGeo, mats.column, pylonItems, 'gen-pylons'));
      const gap = step - 1.8;
      const archGeo = buildArchHead(gap / 2, 2.0, 0.12);
      const archItems: { x: number; y: number; z: number }[] = [];
      const archY = m.platformH + spring - gap / 2 - 0.05;
      for (let x = -half + 5 + step / 2; x <= half - 5; x += step) {
        for (const side of [-1, 1]) archItems.push({ x, y: archY, z: side * pylonZ });
      }
      group.add(makeInstancedMesh(archGeo, mats.wall, archItems, 'gen-arches'));
      installLineLamps(group, mats, m, m.platformEdge - 1.0, 12);
      installChandelierRow(group, mats, m, 0, 18, 1.4);
      break;
    }
    case 'single_vault': {
      const spring = 3.8;
      const rise = 2.4;
      const span = 2 * (m.trackBayHalf - 0.15);
      const vault = mesh(buildVaultSurface(span, rise, 2 * half, 20, true), mats.ceil, 'gen-single-vault');
      vault.position.y = spring;
      group.add(vault);
      for (const side of [-1, 1]) {
        group.add(mesh(box(2 * half, spring, 0.3, 0, spring / 2, side * (m.trackBayHalf - 0.15)), mats.wall));
      }
      installLineLamps(group, mats, m, 2.2, 10);
      installChandelierRow(group, mats, m, 0, 20, 1.6);
      break;
    }
    case 'multi_span': {
      const ceilY = m.hallHeight;
      group.add(mesh(box(2 * half, 0.2, 2 * m.trackBayHalf, 0, ceilY + 0.1, 0), mats.ceil));
      const beamGeo = box(0.4, 0.3, 2 * (m.trackBayHalf - 0.3), 0, 0, 0);
      const beamItems: { x: number; y: number; z: number }[] = [];
      const colH = ceilY - m.platformH - 0.44;
      const colGeo = buildSquareColumn(0.9, colH);
      const colItems: { x: number; y: number; z: number }[] = [];
      for (let x = -half + 5; x <= half - 5; x += 5) {
        beamItems.push({ x, y: ceilY - 0.15, z: 0 });
        for (const side of [-1, 1]) colItems.push({ x, y: m.platformH, z: side * (m.platformEdge - 0.8) });
      }
      group.add(makeInstancedMesh(beamGeo, mats.ceilingBeam ?? mats.column, beamItems, 'gen-beams'));
      group.add(makeInstancedMesh(colGeo, mats.column, colItems, 'gen-columns'));
      for (const side of [-1, 1]) {
        group.add(mesh(box(2 * half, ceilY, 0.3, 0, ceilY / 2, side * (m.trackBayHalf - 0.15)), mats.wall));
      }
      installLineLamps(group, mats, m, m.platformEdge - 1.4, 12);
      break;
    }
    case 'shallow_column': {
      const ceilY = m.hallHeight;
      group.add(mesh(box(2 * half, 0.18, 2 * m.trackBayHalf, 0, ceilY + 0.09, 0), mats.ceil));
      const colH = ceilY - m.platformH;
      const colGeo = buildColumn(0.3, colH, 4);
      const items: { x: number; y: number; z: number }[] = [];
      for (let x = -half + 4.5; x <= half - 4.5; x += 4.6) {
        for (const side of [-1, 1]) items.push({ x, y: m.platformH, z: side * (m.platformEdge - 0.5) });
      }
      group.add(makeInstancedMesh(colGeo, mats.column, items, 'gen-columns'));
      for (const side of [-1, 1]) {
        group.add(mesh(box(2 * half, ceilY, 0.3, 0, ceilY / 2, side * (m.trackBayHalf - 0.15)), mats.wall));
      }
      installLineLamps(group, mats, m, m.platformEdge - 1.1, 12);
      break;
    }
    case 'surface':
    case 'elevated': {
      const roofY = m.hallHeight;
      const isElevated = a === 'elevated';
      // Парапеты/низкие стены по краям
      for (const side of [-1, 1]) {
        group.add(mesh(box(2 * half, 1.1, 0.22, 0, 0.55, side * (m.trackBayHalf - 0.15)), mats.wall));
      }
      // Навес над платформой
      group.add(mesh(box(2 * half, 0.22, m.platformWidth + 2.6, 0, roofY - 0.1, 0), mats.ceil));
      const postH = roofY - m.platformH - 0.21;
      const postGeo = buildColumn(0.2, postH, 4);
      const postItems: { x: number; y: number; z: number }[] = [];
      for (let x = -half + 6; x <= half - 6; x += 6) {
        for (const side of [-1, 1]) postItems.push({ x, y: m.platformH, z: side * (m.platformEdge - 0.5) });
      }
      group.add(makeInstancedMesh(postGeo, mats.column, postItems, 'gen-canopy-posts'));
      if (isElevated) {
        // Настил эстакады и опоры до земли (группа поднята на baseHeight = +6)
        group.add(mesh(box(2 * half + 2, 0.4, 2 * m.trackBayHalf, 0, -0.2, 0), mats.wall));
        const pierGeo = box(0.6, 6.0, 1.2, 0, -3.2, 0);
        const pierItems: { x: number; y: number; z: number }[] = [];
        for (let x = -half + 10; x <= half - 10; x += 16) {
          for (const side of [-1, 1]) pierItems.push({ x, y: 0, z: side * (m.platformEdge - 0.2) });
        }
        group.add(makeInstancedMesh(pierGeo, mats.wall, pierItems, 'gen-piers'));
      }
      installLineLamps(group, mats, m, 2.0, 12);
      break;
    }
    default: {
      const spring = 4.0;
      const rise = 1.6;
      addTripleVault(group, mats, m, spring, rise);
      installLineLamps(group, mats, m, m.platformEdge - 1.0, 12);
    }
  }

  // Портал́ы в торцах: выход в город и (для пересадочных) переход
  const exitMode = meta.hash % 2 === 0 ? 'escalator' : 'stairs';
  installVestibuleNode(group, mats, m, 1, {
    label: 'ВЫХОД В ГОРОД',
    mode: exitMode,
    signColor: accent,
  });
  if (meta.transfer) {
    installVestibuleNode(group, mats, m, -1, { label: 'ПЕРЕХОД', mode: 'passage', signColor: '#0b2030' });
  } else {
    installVestibuleNode(group, mats, m, -1, { label: 'ВЫХОД В ГОРОД', mode: 'passage', signColor: accent });
  }

  installSignPillar(group, mats, meta.name.toUpperCase(), -half + 10, 0, 3.0, accent);

  return group;
}
