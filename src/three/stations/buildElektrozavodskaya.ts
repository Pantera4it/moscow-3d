/**
 * D7.3 — станция «Электрозаводская» (Арбатско-Покровская линия, 1944).
 * Приближённая визуальная модель (тип — пилонная трёхсводчатая):
 *  - холодный сине-стальной пилонный зал с тремя сводами;
 *  - выразительный «световой свод»: продольные светящиеся полосы по центральному своду;
 *  - бронзовые барельефные панно на пилонах и путевых стенах (электрификация/труд);
 *  - светящиеся диски-светильники над панно, бронзовые люстры.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы; барельефы
 * процедурные CanvasTexture, не копии реальных панно.
 */
import { CircleGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry } from 'three';
import {
  box,
  buildArchHead,
  buildPylon,
  buildStationMaterials,
  buildVaultSurface,
  makeInstancedMesh,
  makeReliefTexture,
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

export const ELEKTROZAVODSKAYA_METRICS: StationMetrics = {
  halfLen: 54,
  hallHeight: 6.2,
  platformWidth: 8.8,
  platformEdge: 4.4,
  platformH: 1.1,
  trackBayHalf: 9.6,
};

export function buildElektrozavodskaya(): Group {
  const group = new Group();
  group.name = 'station-elektrozavodskaya';
  const mats = buildStationMaterials();
  const m = ELEKTROZAVODSKAYA_METRICS;

  // Палитра: стальной сине-серый, бронза, светлый мрамор пилонов
  mats.wall = new MeshLambertMaterial({ color: 0x8fa6b5, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xc9d6dc, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xdfe6e8, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xb08a3e, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x6e7a84, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xbfc7cc, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x3a3a2c, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#6e7a84', endStyle: 'portal' });
  installPlatformSigns(group, m, 'ЭЛЕКТРОЗАВОДСКАЯ', { color: '#0f4c5c' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.5;
  const rise = 1.7;

  // Центральный свод
  const centralVault = mesh(buildVaultSurface(9.0, rise, 2 * half, 24, true), mats.ceil, 'ez-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями и наружные стены
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(5.2, 1.4, 2 * half, 14, true), mats.ceil, 'ez-side-vault');
    sideVault.position.set(0, 4.1, side * 7.0);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.1, 0.3, 0, 2.05, side * 9.45), mats.wall));
  }

  // Пилоны и арки
  const pylonGeo = buildPylon(2.0, 2.3, spring);
  const pylonStep = 5.0;
  const pylonStart = -half + 5;
  const pylonZ = m.platformEdge - 1.1; // 3.3
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const pylon = new Mesh(pylonGeo, mats.column);
      pylon.position.set(x, m.platformH, side * pylonZ);
      group.add(pylon);
    }
  }
  const gap = pylonStep - 2.0;
  const archGeo = buildArchHead(gap / 2, 2.3, 0.14);
  const archY = m.platformH + spring - gap / 2 - 0.05;
  for (let x = pylonStart + pylonStep / 2; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const arch = new Mesh(archGeo, mats.wall);
      arch.position.set(x, archY, side * pylonZ);
      group.add(arch);
    }
  }

  // Бронзовые барельефы на пилонах (инстансинг)
  const reliefMat = new MeshLambertMaterial({
    map: makeReliefTexture(1, '#8a6b32', '#3d2c12') ?? undefined,
    side: DoubleSide,
  });
  const reliefGeo = new PlaneGeometry(1.7, 1.5);
  const reliefItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      reliefItems.push({ x, y: 3.5, z: side * (pylonZ - 1.17), ry: side === 1 ? Math.PI : 0 });
    }
  }
  group.add(makeInstancedMesh(reliefGeo, reliefMat, reliefItems, 'ez-pylon-reliefs'));

  // Светящиеся диски-светильники над барельефами на пилонах
  const discMat = new MeshBasicMaterial({ color: 0xfff2cc, toneMapped: false, side: DoubleSide });
  const discGeo = new CircleGeometry(0.24, 16);
  const discItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      discItems.push({ x, y: 4.55, z: side * (pylonZ - 1.17), ry: side === 1 ? Math.PI : 0 });
    }
  }
  group.add(makeInstancedMesh(discGeo, discMat, discItems, 'ez-pylon-discs'));

  // Крупные барельефные панно на путевых стенах
  const wallReliefGeo = new PlaneGeometry(4.2, 2.0);
  const wallReliefItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (const side of [-1, 1]) {
    for (let x = -half + 12; x <= half - 12; x += 10) {
      wallReliefItems.push({ x, y: 2.8, z: side * 9.14, ry: side === 1 ? Math.PI : 0 });
    }
  }
  group.add(makeInstancedMesh(wallReliefGeo, reliefMat, wallReliefItems, 'ez-wall-reliefs'));

  // «Световой свод»: продольные светящиеся полосы по поверхности центрального свода
  const halfSpan = 4.5;
  const stripGeo = new PlaneGeometry(2 * half - 4, 0.5);
  for (const z of [0, -1.1, 1.1, -2.2, 2.2, -3.2, 3.2]) {
    const y = spring + rise * Math.sqrt(Math.max(0, 1 - (z / halfSpan) ** 2)) - 0.05;
    const strip = new Mesh(stripGeo, mats.lamp);
    strip.rotation.x = Math.PI / 2;
    strip.position.set(0, y, z);
    group.add(strip);
  }

  // Люстры и боковые светильники
  installChandelierRow(group, mats, m, 0, 16, 2.0);
  installLineLamps(group, mats, m, 7.0, 12);

  // Торцевые порталы
  installVestibuleNode(group, mats, m, 1, {
    label: 'ВЫХОД В ГОРОД',
    mode: 'stairs',
    signColor: '#0f4c5c',
  });
  installVestibuleNode(group, mats, m, -1, {
    label: 'ПЕРЕХОД',
    mode: 'passage',
    signColor: '#0b2030',
  });

  installSignPillar(group, mats, 'ЭЛЕКТРОЗАВОДСКАЯ', -half + 10, 0, 3.2);

  return group;
}
