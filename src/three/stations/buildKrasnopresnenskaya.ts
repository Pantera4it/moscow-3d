/**
 * D7.3 — станция «Краснопресненская» (Кольцевая линия, 1954).
 * Приближённая визуальная модель (тип — пилонная трёхсводчатая):
 *  - пилоны из красного мрамора с белыми прожилками (процедурная текстура);
 *  - бронзовые барельефные панно на пилонах и путевых стенах (революционная тема 1905 г.);
 *  - тёмно-красный гранит пола, бронзовый поясок платформы, бронзовые рёбра свода;
 *  - торшеры-светильники у торцов, бронзовые люстры.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы; барельефы и
 * мрамор — процедурные CanvasTexture, не копии реальных панно.
 */
import {
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  SphereGeometry,
} from 'three';
import {
  box,
  buildArchHead,
  buildPylon,
  buildStationMaterials,
  buildVaultSurface,
  makeInstancedMesh,
  makeMarbleTexture,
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

export const KRASNOPRESNENSKAYA_METRICS: StationMetrics = {
  halfLen: 54,
  hallHeight: 6.2,
  platformWidth: 8.2,
  platformEdge: 4.1,
  platformH: 1.1,
  trackBayHalf: 9.2,
};

export function buildKrasnopresnenskaya(): Group {
  const group = new Group();
  group.name = 'station-krasnopresnenskaya';
  const mats = buildStationMaterials();
  const m = KRASNOPRESNENSKAYA_METRICS;

  // Палитра: красный мрамор, светлый тёплый камень, бронза, тёмно-красный гранит
  mats.wall = new MeshLambertMaterial({ color: 0xd9c9b8, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xcfc3b2, side: DoubleSide });
  mats.column = new MeshLambertMaterial({
    map: makeMarbleTexture('#8a2f2f', '#e8d2c4', 3) ?? undefined,
    side: DoubleSide,
  });
  mats.trim = new MeshLambertMaterial({ color: 0xb08a3e, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x6e2230, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xbfa89a, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x3a2a1e, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#6e2230', endStyle: 'portal' });
  installPlatformSigns(group, m, 'КРАСНОПРЕСНЕНСКАЯ', { color: '#6a2c14' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.5;
  const rise = 1.7;

  // Центральный свод
  const centralVault = mesh(buildVaultSurface(8.4, rise, 2 * half, 24, true), mats.ceil, 'kp-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями и наружные стены
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.9, 1.4, 2 * half, 14, true), mats.ceil, 'kp-side-vault');
    sideVault.position.set(0, 4.1, side * 6.75);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.1, 0.3, 0, 2.05, side * 9.05), mats.wall));
  }

  // Красномраморные пилоны и арки проходов
  const pylonGeo = buildPylon(1.9, 2.2, spring);
  const pylonStep = 5.0;
  const pylonStart = -half + 5;
  const pylonZ = m.platformEdge - 1.05; // 3.05
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const pylon = new Mesh(pylonGeo, mats.column);
      pylon.position.set(x, m.platformH, side * pylonZ);
      group.add(pylon);
    }
  }
  const gap = pylonStep - 1.9;
  const archGeo = buildArchHead(gap / 2, 2.2, 0.14);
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
    map: makeReliefTexture(3, '#7a5a2a', '#35240f') ?? undefined,
    side: DoubleSide,
  });
  const reliefGeo = new PlaneGeometry(1.6, 1.45);
  const reliefItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      reliefItems.push({ x, y: 3.5, z: side * (pylonZ - 1.13), ry: side === 1 ? Math.PI : 0 });
    }
  }
  group.add(makeInstancedMesh(reliefGeo, reliefMat, reliefItems, 'kp-pylon-reliefs'));

  // Крупные барельефы на путевых стенах
  const wallReliefGeo = new PlaneGeometry(5.0, 2.0);
  const wallReliefItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (const side of [-1, 1]) {
    for (let x = -half + 14; x <= half - 14; x += 12) {
      wallReliefItems.push({ x, y: 2.7, z: side * 8.74, ry: side === 1 ? Math.PI : 0 });
    }
  }
  group.add(makeInstancedMesh(wallReliefGeo, reliefMat, wallReliefItems, 'kp-wall-reliefs'));

  // Бронзовые рёбра центрального свода (инстансинг)
  const ribGeo = buildArchHead(4.2, 0.3, 0.12);
  const ribItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (let x = -half + 9; x <= half - 9; x += 9) {
    ribItems.push({ x, y: spring, z: 0, ry: Math.PI / 2 });
  }
  group.add(makeInstancedMesh(ribGeo, mats.trim, ribItems, 'kp-vault-ribs'));

  // Бронзовый поясок вдоль оси платформы
  group.add(mesh(box(2 * half - 6, 0.04, 0.6, 0, m.platformH + 0.02, 0), mats.trim));

  // Торшеры у торцов (бронзовые стойки со светящимися шарами)
  const postGeo = new CylinderGeometry(0.06, 0.1, 2.4, 8);
  const ballGeo = new SphereGeometry(0.2, 12, 8);
  const ballMat = new MeshBasicMaterial({ color: 0xffe9b0, toneMapped: false });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = sx * (half - 13);
      const pz = sz * 1.9;
      const post = new Mesh(postGeo, mats.trim);
      post.position.set(px, m.platformH + 1.2, pz);
      group.add(post);
      const ball = new Mesh(ballGeo, ballMat);
      ball.position.set(px, m.platformH + 2.55, pz);
      group.add(ball);
    }
  }

  // Люстры и светильники
  installChandelierRow(group, mats, m, 0, 12, 2.1);
  installLineLamps(group, mats, m, 6.75, 12);

  // Торцевые порталы
  installVestibuleNode(group, mats, m, 1, {
    label: 'ВЫХОД В ГОРОД',
    mode: 'stairs',
    signColor: '#6a2c14',
  });
  installVestibuleNode(group, mats, m, -1, {
    label: 'ПЕРЕХОД',
    mode: 'passage',
    signColor: '#0b2030',
  });

  installSignPillar(group, mats, 'КРАСНОПРЕСНЕНСКАЯ', -half + 10, 0, 3.2);

  return group;
}
