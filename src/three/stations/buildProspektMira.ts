/**
 * D7.3 — станция «Проспект Мира» (Кольцевая линия, 1952; до 1966 — «Ботанический сад»).
 * Приближённая визуальная модель (тип — пилонная трёхсводчатая):
 *  - светлый мраморный пилонный зал с тремя сводами;
 *  - полированная сталь в отделке арок и приставных колонн;
 *  - венки-медальоны с растительным орнаментом на пилонах (тема сельского хозяйства);
 *  - мозаичные панно в центральном своде (процедурный «урожай»: небо, солнце, поле);
 *  - люстры, платформа, пути, скамейки, порталы в вестибюль/переход.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы; мозаики и
 * медальоны — процедурные CanvasTexture, не копии реальных панно.
 */
import {
  CircleGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
} from 'three';
import {
  box,
  buildArchHead,
  buildColumn,
  buildPylon,
  buildStationMaterials,
  buildVaultSurface,
  makeHarvestMosaicTexture,
  makeInstancedMesh,
  makeWreathMedallionTexture,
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

export const PROSPEKT_MIRA_METRICS: StationMetrics = {
  halfLen: 54,
  hallHeight: 6.3,
  platformWidth: 8.0,
  platformEdge: 4.0,
  platformH: 1.1,
  trackBayHalf: 9.0,
};

export function buildProspektMira(): Group {
  const group = new Group();
  group.name = 'station-prospekt-mira';
  const mats = buildStationMaterials();
  const m = PROSPEKT_MIRA_METRICS;

  // Палитра: светлый мрамор, сталь, золото, зелень венков
  mats.wall = new MeshLambertMaterial({ color: 0xe7e2d6, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xdcd8cc, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xf0ece2, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xc9a44e, side: DoubleSide });
  mats.steel = new MeshLambertMaterial({ color: 0xb9c2c9, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0xa9a598, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xcbc6b8, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x50442e, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#a9a598', endStyle: 'portal' });
  installPlatformSigns(group, m, 'ПРОСПЕКТ МИРА', { color: '#6a2c14' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.6;
  const rise = 1.7;

  // Центральный свод
  const centralVault = mesh(buildVaultSurface(8.2, rise, 2 * half, 24, true), mats.ceil, 'pm-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями и наружные стены
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.8, 1.3, 2 * half, 14, true), mats.ceil, 'pm-side-vault');
    sideVault.position.set(0, 4.2, side * 6.6);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.2, 0.3, 0, 2.1, side * 8.85), mats.wall));
  }

  // Пилоны, арки и стальные приставные колонны
  const pylonGeo = buildPylon(1.9, 2.2, spring);
  const pylonStep = 4.8;
  const pylonStart = -half + 5;
  const pylonZ = m.platformEdge - 1.0; // 3.0
  const colGeo = buildColumn(0.2, spring - 0.5, 6);
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const pylon = new Mesh(pylonGeo, mats.column);
      pylon.position.set(x, m.platformH, side * pylonZ);
      group.add(pylon);
      for (const dx of [-0.56, 0.56]) {
        const col = new Mesh(colGeo, mats.steel);
        col.position.set(x + dx, m.platformH, side * (pylonZ - 1.12));
        group.add(col);
      }
    }
  }
  const gap = pylonStep - 1.9;
  const archGeo = buildArchHead(gap / 2, 2.2, 0.12);
  const archY = m.platformH + spring - gap / 2 - 0.05;
  for (let x = pylonStart + pylonStep / 2; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const arch = new Mesh(archGeo, mats.steel);
      arch.position.set(x, archY, side * pylonZ);
      group.add(arch);
    }
  }

  // Венки-медальоны на пилонах (инстансинг: один draw call)
  const medMat = new MeshBasicMaterial({
    map: makeWreathMedallionTexture() ?? undefined,
    toneMapped: false,
    side: DoubleSide,
  });
  const medGeo = new CircleGeometry(0.52, 20);
  const medItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      medItems.push({ x, y: 3.5, z: side * (pylonZ - 1.16), ry: side === 1 ? Math.PI : 0 });
    }
  }
  group.add(makeInstancedMesh(medGeo, medMat, medItems, 'pm-wreath-medallions'));

  // Мозаичные панно в центральном своде
  const mosaicMat = new MeshBasicMaterial({
    map: makeHarvestMosaicTexture() ?? undefined,
    toneMapped: false,
    side: DoubleSide,
  });
  const mosaicGeo = new PlaneGeometry(10.5, 2.2);
  for (const mx of [-18, 0, 18]) {
    const panel = new Mesh(mosaicGeo, mosaicMat);
    panel.rotation.x = Math.PI / 2;
    panel.position.set(mx, spring + rise - 0.24, 0);
    group.add(panel);
  }

  // Люстры и светильники
  installChandelierRow(group, mats, m, 0, 14, 1.9);
  installLineLamps(group, mats, m, 6.6, 12);

  // Торцевые порталы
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

  installSignPillar(group, mats, 'ПРОСПЕКТ МИРА', -half + 10, 0, 3.2);

  return group;
}
