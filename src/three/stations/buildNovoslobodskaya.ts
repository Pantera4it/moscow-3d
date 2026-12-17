/**
 * D7.2 — станция «Новослободская» (Кольцевая линия, 1952; тип по справочным данным:
 * колонная трёхсводчатая, «витражи»). Приближённая визуальная модель:
 *  - центральный зал с двумя рядами колонн, между которыми — аркады с подсвеченными
 *    витражами (процедурный цветной узор в бронзовой оправе);
 *  - мозаичные (витражные) розетки в своде, люстры на цепочках, тёплый мрамор;
 *  - платформа, пути, скамейки, указатели, порталы в переход/вестибюль.
 *
 * Это НЕ точная реконструкция: реальные витражи не воспроизводятся — узор процедурный.
 */
import {
  CircleGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  PointLight,
} from 'three';
import {
  buildColumn,
  buildStationMaterials,
  buildVaultSurface,
  buildVitrageFrame,
  box,
  makeMosaicMedallionTexture,
  makeStainedGlassTexture,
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

export const NOVOSLOBODSKAYA_METRICS: StationMetrics = {
  halfLen: 54,
  hallHeight: 6.0,
  platformWidth: 8.0,
  platformEdge: 4.0,
  platformH: 1.1,
  trackBayHalf: 9.0,
};

export function buildNovoslobodskaya(): Group {
  const group = new Group();
  group.name = 'station-novoslobodskaya';
  const mats = buildStationMaterials();
  const m = NOVOSLOBODSKAYA_METRICS;

  // Палитра: светлый тёплый мрамор, бронза, гранит
  mats.wall = new MeshLambertMaterial({ color: 0xd9d0bd, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xd8d3c8, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xece4d2, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xb8934a, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0x8f8a80, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xc9c1b2, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x4a3b28, side: DoubleSide });
  mats.vitrageFrame = new MeshLambertMaterial({ color: 0x3a2c1c, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#8f8a80', endStyle: 'portal' });
  installPlatformSigns(group, m, 'НОВОСЛОБОДСКАЯ', { color: '#6a2c14' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.3;
  const rise = 1.7;

  // Центральный свод над платформой
  const centralVault = mesh(buildVaultSurface(8.1, rise, 2 * half, 24, true), mats.ceil, 'novo-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями и наружные стены
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.8, 1.3, 2 * half, 14, true), mats.ceil, 'novo-side-vault');
    sideVault.position.set(0, 4.0, side * 6.6);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.0, 0.3, 0, 2.0, side * 8.85), mats.wall));
  }

  // Колонны и витражи в аркадах между ними
  const colZ = m.platformEdge - 0.6; // 3.4
  const colRadius = 0.34;
  const colStep = 4.6;
  const colGeo = buildColumn(colRadius, spring);
  const vitrageMats = [1, 2, 3, 4].map((seed) =>
    new MeshBasicMaterial({ map: makeStainedGlassTexture(seed) ?? undefined, toneMapped: false, side: DoubleSide }),
  );
  const glassW = colStep - colRadius * 2 - 0.6; // ~3.32
  const glassH = 2.3;
  const glassY = m.platformH + 1.75 + glassH / 2; // низ ~1.75 над полом, верх ~4.05
  const glassGeo = new PlaneGeometry(glassW, glassH);
  const frameGeo = buildVitrageFrame(glassW, glassH, 0.16, 0.22);
  const fanGeo = new CircleGeometry(0.85, 14, 0, Math.PI);
  let bayIdx = 0;

  for (let x = -half + 4.5; x <= half - 4.5; x += colStep) {
    for (const side of [-1, 1]) {
      const col = new Mesh(colGeo, mats.column);
      col.position.set(x, m.platformH, side * colZ);
      group.add(col);
    }
  }
  for (let x = -half + 4.5 + colStep / 2; x <= half - 4.5 - colStep / 2; x += colStep) {
    const mat = vitrageMats[bayIdx % vitrageMats.length];
    bayIdx++;
    for (const side of [-1, 1]) {
      const glass = new Mesh(glassGeo, mat);
      glass.position.set(x, glassY, side * colZ);
      group.add(glass);
      const frame = new Mesh(frameGeo, mats.vitrageFrame);
      frame.position.set(x, glassY, side * colZ);
      group.add(frame);
      // верхний «веер» (полукруглая вставка) над окном
      const fan = new Mesh(fanGeo, mat);
      fan.position.set(x, glassY + glassH / 2, side * colZ);
      group.add(fan);
    }
  }

  // Розетки-медальоны в центральном своде
  const rosetteMat = new MeshBasicMaterial({
    map: makeMosaicMedallionTexture(2) ?? undefined,
    toneMapped: false,
    side: DoubleSide,
  });
  const rosetteGeo = new PlaneGeometry(2.0, 2.0);
  for (let x = -half + 8; x <= half - 8; x += 9) {
    const r = new Mesh(rosetteGeo, rosetteMat);
    r.rotation.x = Math.PI / 2;
    r.position.set(x, spring + rise - 0.28, 0);
    group.add(r);
  }

  // Люстры и светильники
  installChandelierRow(group, mats, m, 0, 14, 2.2);
  installLineLamps(group, mats, m, 6.6, 11);

  // Цветная подсветка от витражей
  for (const side of [-1, 1]) {
    const l = new PointLight(0xffc890, 0.9, 18, 1.6);
    l.position.set(0, 3.3, side * colZ);
    group.add(l);
  }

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

  installSignPillar(group, mats, 'НОВОСЛОБОДСКАЯ', -half + 10, 0, 3.2);

  return group;
}
