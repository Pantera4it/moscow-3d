/**
 * D7.2 — станция «Киевская» (Кольцевая линия, 1954; тип по справочным данным:
 * пилонная трёхсводчатая). Приближённая визуальная модель:
 *  - три свода: центральный зал + боковые залы над путями, разделённые пилонами;
 *  - ряды пилонов с арочными проходами, декорированными золочёными приставными колоннами;
 *  - мозаичные панно на путевых стенах и мозаичные медальоны в торцах зала;
 *  - бронзовые люстры, платформа, пути, скамейки, указатели, порталы в переход/вестибюль.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы, а мозаики
 * процедурные (не копии реальных панно).
 */
import { DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry } from 'three';
import {
  buildStationMaterials,
  box,
  buildArchHead,
  buildColumn,
  buildPylon,
  buildVaultSurface,
  makeMosaicMedallionTexture,
  makeMosaicPanelTexture,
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

export const KIEVSKAYA_METRICS: StationMetrics = {
  halfLen: 54,
  hallHeight: 6.4,
  platformWidth: 7.6,
  platformEdge: 3.8,
  platformH: 1.1,
  trackBayHalf: 8.8,
};

export function buildKievskaya(): Group {
  const group = new Group();
  group.name = 'station-kievskaya';
  const mats = buildStationMaterials();
  const m = KIEVSKAYA_METRICS;

  // Палитра: тёплый мрамор, золото, красноватый гранит пола
  mats.wall = new MeshLambertMaterial({ color: 0xd7c9ad, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xd6cbb5, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xefe6d2, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xc9a45c, side: DoubleSide }); // золочёные детали
  mats.floor = new MeshLambertMaterial({ color: 0x7f4a3e, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xcbc0a6, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x4a3b22, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#7f4a3e', endStyle: 'portal' });
  installPlatformSigns(group, m, 'КИЕВСКАЯ', { color: '#6a2c14' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.5;
  const rise = 1.9;

  // Центральный свод над платформой
  const centralVault = mesh(buildVaultSurface(7.8, rise, 2 * half, 24, true), mats.ceil, 'kiev-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями и наружные стены
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.7, 1.4, 2 * half, 14, true), mats.ceil, 'kiev-side-vault');
    sideVault.position.set(0, 4.1, side * 6.55);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.1, 0.3, 0, 2.05, side * 8.65), mats.wall));
  }

  // Ряды массивных пилонов вдоль платформы
  const pylonGeo = buildPylon(1.9, 2.2, spring);
  const pylonStep = 4.8;
  const pylonStart = -half + 5;
  const pylonZ = m.platformEdge - 1.0; // 2.8
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const pylon = new Mesh(pylonGeo, mats.column);
      pylon.position.set(x, m.platformH, side * pylonZ);
      group.add(pylon);
      // золочёные приставные колонны на углах пилона, обращённых в центральный зал
      for (const dx of [-0.62, 0.62]) {
        const col = new Mesh(buildColumn(0.17, spring - 0.55, 4), mats.trim);
        col.position.set(x + dx, m.platformH, side * (pylonZ - 1.12));
        group.add(col);
      }
    }
  }

  // Арочные проходы между соседними пилонами (в каждом ряду; свод арки от пят до коронки)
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

  // Мозаичные панно на путевых стенах (напротив арочных проёмов — видны сквозь аркады)
  const panelMat = new MeshBasicMaterial({
    map: makeMosaicPanelTexture(2) ?? undefined,
    toneMapped: false,
    side: DoubleSide,
  });
  const panelGeo = new PlaneGeometry(2.7, 2.2);
  for (const side of [-1, 1]) {
    for (let x = pylonStart + pylonStep / 2; x <= half - 5; x += pylonStep * 2) {
      const p = new Mesh(panelGeo, panelMat);
      p.rotation.y = side === 1 ? Math.PI : 0; // лицом внутрь зала к платформе
      p.position.set(x, 2.75, side * 8.47);
      group.add(p);
    }
  }

  // Мозаичные медальоны на пилонах (на гранях, обращённых в центральный зал)
  const medMat = new MeshBasicMaterial({
    map: makeMosaicMedallionTexture(1) ?? undefined,
    toneMapped: false,
    side: DoubleSide,
  });
  const pylonMedGeo = new PlaneGeometry(1.2, 1.2);
  let pylonIdx = 0;
  for (let x = pylonStart; x <= half - 5; x += pylonStep, pylonIdx++) {
    if (pylonIdx % 2 !== 0) continue;
    for (const side of [-1, 1]) {
      const med = new Mesh(pylonMedGeo, medMat);
      med.position.set(x, 3.5, side * (pylonZ - 1.13));
      group.add(med);
    }
  }

  // Мозаичные медальоны на торцах зала (по обе стороны от портала)
  const medGeo = new PlaneGeometry(1.9, 1.9);
  for (const end of [-1, 1]) {
    for (const side of [-1, 1]) {
      const med = new Mesh(medGeo, medMat);
      med.rotation.y = -end * (Math.PI / 2);
      med.position.set(end * (half - 0.02), 4.35, side * 5.3);
      group.add(med);
    }
  }

  // Бронзовые люстры в центральном зале
  installChandelierRow(group, mats, m, 0, 14, 2.0);
  // Светильники в боковых сводах
  installLineLamps(group, mats, m, 6.55, 11);

  // Торцевые порталы: вестибюль с эскалатором и переход
  installVestibuleNode(group, mats, m, 1, {
    label: 'ВЫХОД В ГОРОД',
    mode: 'escalator',
    signColor: '#6a2c14',
  });
  installVestibuleNode(group, mats, m, -1, {
    label: 'ПЕРЕХОД',
    mode: 'passage',
    signColor: '#0b2030',
  });

  installSignPillar(group, mats, 'КИЕВСКАЯ', -half + 10, 0, 3.2);

  return group;
}
