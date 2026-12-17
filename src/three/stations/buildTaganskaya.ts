/**
 * D7.3 — станция «Таганская» (Кольцевая линия, 1950).
 * Приближённая визуальная модель (тип — пилонная трёхсводчатая):
 *  - беломраморные пилоны с неглубокими стрельчатыми нишами;
 *  - майоликовые панно с позолотой в нишах (процедурный кобальтово-золотой узор);
 *  - золочёные арки проходов и поперечные золочёные рёбра центрального свода;
 *  - люстры, платформа, пути, порталы в вестибюль/переход.
 *
 * Это НЕ точная реконструкция: планировка, пропорции и декор аппроксимированы; майоликовые
 * панно — процедурные CanvasTexture, не копии реальных изображений.
 */
import { DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial } from 'three';
import {
  box,
  buildArchHead,
  buildPointedArchGeometry,
  buildPylon,
  buildStationMaterials,
  buildVaultSurface,
  makeInstancedMesh,
  makeMajolicaTexture,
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

export const TAGANSKAYA_METRICS: StationMetrics = {
  halfLen: 54,
  hallHeight: 6.1,
  platformWidth: 8.2,
  platformEdge: 4.1,
  platformH: 1.1,
  trackBayHalf: 9.2,
};

export function buildTaganskaya(): Group {
  const group = new Group();
  group.name = 'station-taganskaya';
  const mats = buildStationMaterials();
  const m = TAGANSKAYA_METRICS;

  // Палитра: белый мрамор, золото, кобальт майолики
  mats.wall = new MeshLambertMaterial({ color: 0xe8e4da, side: DoubleSide });
  mats.ceil = new MeshLambertMaterial({ color: 0xdcd8cf, side: DoubleSide });
  mats.column = new MeshLambertMaterial({ color: 0xefece4, side: DoubleSide });
  mats.trim = new MeshLambertMaterial({ color: 0xc9a44e, side: DoubleSide });
  mats.cobalt = new MeshLambertMaterial({ color: 0x1c3f86, side: DoubleSide });
  mats.floor = new MeshLambertMaterial({ color: 0xa8a59b, side: DoubleSide });
  mats.platform = new MeshLambertMaterial({ color: 0xcfcbc0, side: DoubleSide });
  mats.chandelier = new MeshLambertMaterial({ color: 0x4a3b22, side: DoubleSide });

  installHallBase(group, mats, m, { floor: '#a8a59b', endStyle: 'portal' });
  installPlatformSigns(group, m, 'ТАГАНСКАЯ', { color: '#6a2c14' });
  installBenches(group, mats, m);

  const half = m.halfLen;
  const spring = 4.4;
  const rise = 1.7;

  // Центральный свод
  const centralVault = mesh(buildVaultSurface(8.4, rise, 2 * half, 24, true), mats.ceil, 'tag-central-vault');
  centralVault.position.y = spring;
  group.add(centralVault);

  // Боковые своды над путями и наружные стены
  for (const side of [-1, 1]) {
    const sideVault = mesh(buildVaultSurface(4.9, 1.4, 2 * half, 14, true), mats.ceil, 'tag-side-vault');
    sideVault.position.set(0, 4.1, side * 6.75);
    group.add(sideVault);
    group.add(mesh(box(2 * half, 4.1, 0.3, 0, 2.05, side * 9.05), mats.wall));
  }

  // Пилоны и золочёные арки проходов
  const pylonGeo = buildPylon(2.0, 2.3, spring);
  const pylonStep = 4.8;
  const pylonStart = -half + 5;
  const pylonZ = m.platformEdge - 1.05; // 3.05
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
      const arch = new Mesh(archGeo, mats.trim);
      arch.position.set(x, archY, side * pylonZ);
      group.add(arch);
    }
  }

  // Стрельчатые ниши с майоликовыми панно на пилонах (инстансинг)
  const frameMat = mats.trim;
  const frameGeo = buildPointedArchGeometry(1.56, 2.14);
  const panelMat = new MeshBasicMaterial({
    map: makeMajolicaTexture(1) ?? undefined,
    toneMapped: false,
    side: DoubleSide,
  });
  const panelGeo = buildPointedArchGeometry(1.24, 1.84);
  const frameItems: { x: number; y: number; z: number; ry: number }[] = [];
  const panelItems: { x: number; y: number; z: number; ry: number }[] = [];
  const nicheBaseY = m.platformH + 0.85;
  for (let x = pylonStart; x <= half - 5; x += pylonStep) {
    for (const side of [-1, 1]) {
      const ry = side === 1 ? Math.PI : 0;
      frameItems.push({ x, y: nicheBaseY, z: side * (pylonZ - 1.16), ry });
      panelItems.push({ x, y: nicheBaseY + 0.1, z: side * (pylonZ - 1.185), ry });
    }
  }
  group.add(makeInstancedMesh(frameGeo, frameMat, frameItems, 'tag-niche-frames'));
  group.add(makeInstancedMesh(panelGeo, panelMat, panelItems, 'tag-majolica-panels'));

  // Кобальтовый поясок под карнизом на наружных стенах
  for (const side of [-1, 1]) {
    group.add(mesh(box(2 * half, 0.22, 0.08, 0, 3.75, side * 8.88), mats.cobalt));
    group.add(mesh(box(2 * half, 0.06, 0.1, 0, 3.92, side * 8.87), mats.trim));
  }

  // Поперечные золочёные рёбра центрального свода (инстансинг)
  const ribGeo = buildArchHead(4.2, 0.24, 0.1);
  const ribItems: { x: number; y: number; z: number; ry: number }[] = [];
  for (let x = -half + 9; x <= half - 9; x += 9) {
    ribItems.push({ x, y: spring, z: 0, ry: Math.PI / 2 });
  }
  group.add(makeInstancedMesh(ribGeo, mats.trim, ribItems, 'tag-vault-ribs'));

  // Люстры и светильники
  installChandelierRow(group, mats, m, 0, 14, 2.0);
  installLineLamps(group, mats, m, 6.75, 12);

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

  installSignPillar(group, mats, 'ТАГАНСКАЯ', -half + 10, 0, 3.2);

  return group;
}
