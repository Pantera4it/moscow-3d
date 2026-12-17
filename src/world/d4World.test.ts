import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CatalogFile, DistrictsFile, EpochsFile, MetroFile, WorldData } from './types';
import {
  approxBuildingYear,
  epochComparison,
  epochYear,
  isLandmarkPresent,
  lineOpenedBy,
  stationOpenedBy,
  stationOpenYear,
} from './epochs';
import { EXTRA_PLACES } from './places';
import { buildSearchIndex, normalizeSearchText, searchPlaces } from './search';
import { buildDistrictIndex, findDistrict } from './districts';

function readJson<T>(name: string): T {
  const path = fileURLToPath(new URL(`../../public/data/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

const districts = readJson<DistrictsFile>('districts.json');
const metro = readJson<MetroFile>('metro.json');
const epochs = readJson<EpochsFile>('epochs.json');
const catalog = readJson<CatalogFile>('catalog.json');
const world: WorldData = { districts, metro, epochs, catalog };
const index = buildSearchIndex(world);

describe('D4: исторические эпохи', () => {
  it('условный год здания растёт по стилю и высоте', () => {
    expect(approxBuildingYear({ style: 'historic', height: 12 })).toBe(1850);
    expect(approxBuildingYear({ style: 'panel', height: 30 })).toBe(1960);
    expect(approxBuildingYear({ style: 'historic', height: 160 })).toBeGreaterThanOrEqual(1970);
    expect(approxBuildingYear({ style: 'historic', height: 200 })).toBeGreaterThanOrEqual(2000);
    expect(approxBuildingYear({ style: 'business', height: 300 })).toBe(2010);
    expect(approxBuildingYear({ style: 'stalin', height: 50 })).toBeGreaterThanOrEqual(1935);
    expect(approxBuildingYear(null)).toBe(1950);
  });

  it('epochYear: современность — null, исторические эпохи — год из meta', () => {
    expect(epochYear(epochs, 'now')).toBeNull();
    expect(epochYear(epochs, 'imperial')).toBe(1913);
    expect(epochYear(epochs, 'unknown-key')).toBeNull();
  });

  it('ориентир существует только в своих интервалах', () => {
    expect(isLandmarkPresent(epochs, 'Парк «Зарядье»', null)).toBe(true);
    expect(isLandmarkPresent(epochs, 'Парк «Зарядье»', 1970)).toBe(false);
    expect(isLandmarkPresent(epochs, 'Парк «Зарядье»', 2024)).toBe(true);
    expect(isLandmarkPresent(epochs, 'Неизвестный объект', 1913)).toBe(true);
  });

  it('станции и линии метро открываются по годам справочника', () => {
    expect(stationOpenYear(epochs, 'Сокол', '2')).toBe(1938);
    expect(stationOpenYear(epochs, 'Охотный Ряд', '1')).toBe(1935);
    expect(stationOpenedBy(epochs, 'ВДНХ', '6', 1935)).toBe(false);
    expect(stationOpenedBy(epochs, 'ВДНХ', '6', 1970)).toBe(true);
    expect(stationOpenedBy(epochs, 'Нет такой станции', '1', 1970)).toBe(true);
    expect(lineOpenedBy(epochs, '1', 1935)).toBe(true);
    expect(lineOpenedBy(epochs, '6', 1935)).toBe(false);
    expect(lineOpenedBy(epochs, '6', null)).toBe(true);
  });

  it('сравнение эпохи с современностью уменьшает число объектов', () => {
    const lines = metro.lines.map((line) => ({ ref: line.ref, stationNames: line.stations.map(([n]) => n) }));
    const names = catalog.landmarks.map((l) => l.name);
    const imperial = epochComparison(epochs, 'imperial', names, lines, 226);
    const now = epochComparison(epochs, 'now', names, lines, 226);
    expect(imperial.year).toBe(1913);
    expect(imperial.landmarksPresent).toBeLessThan(now.landmarksPresent);
    expect(imperial.metroStationsOpen).toBe(0);
    expect(imperial.metroLinesOpen).toBe(0);
    expect(now.metroStationsTotal).toBe(226);
    expect(now.changes.length).toBeGreaterThan(0);
    expect(imperial.hiddenLandmarks.length).toBe(now.landmarksTotal - imperial.landmarksPresent);
  });
});

describe('D4: поисковый индекс, доп. объекты и районы', () => {
  it('нормализация запроса: регистр, ё, запятые и точки с запятой', () => {
    expect(normalizeSearchText('  Тверская, 19; Корп. 1  ')).toBe('тверская 19 корп. 1');
    expect(normalizeSearchText('Парк «Зарядье»')).toBe('парк «зарядье»');
  });

  it('в индексе есть вокзалы и мосты из EXTRA_PLACES, они находятся поиском', () => {
    expect(EXTRA_PLACES.length).toBe(13);
    for (const ex of EXTRA_PLACES) {
      expect(index.some((it) => it.id === ex.id)).toBe(true);
    }
    expect(searchPlaces(index, 'Казанский вокзал', 5)[0]?.id).toBe('rail:kazansky');
    expect(searchPlaces(index, 'Крымский мост', 5).some((it) => it.id === 'bridge:krymsky')).toBe(true);
    expect(searchPlaces(index, 'кремль', 10).some((it) => it.id === 'landmark:buildKremlin')).toBe(true);
    expect(searchPlaces(index, 'ВДНХ', 10).some((it) => it.kind === 'metro' || it.kind === 'landmark')).toBe(true);
  });

  it('район определяется по реальным границам OSM, вне Москвы — null', () => {
    const districtIndex = buildDistrictIndex(districts.districts);
    expect(districtIndex.entries.length).toBeGreaterThan(100);
    const center = findDistrict(districtIndex, 55.7518, 37.6176);
    expect(center).toBeTruthy();
    expect(typeof center).toBe('string');
    expect(findDistrict(districtIndex, 0, 0)).toBeNull();
    expect(findDistrict(null, 55.7518, 37.6176)).toBeNull();
  });
});
