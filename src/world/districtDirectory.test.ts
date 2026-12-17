import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DistrictsFile } from './types';
import {
  MOSCOW_OKRUGS,
  buildDistrictDirectory,
  measureDistrict,
  normalizeDistrictQuery,
  okrugForDistrict,
} from './districtDirectory';

const districts = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../public/data/districts.json', import.meta.url)), 'utf8'),
) as DistrictsFile;

describe('D5: справочник районов и округов', () => {
  it('все 119 районов districts.json распределены по 9 округам без потерь и дублей', () => {
    const groups = buildDistrictDirectory(districts.districts);
    expect(groups.length).toBe(9);
    const names: string[] = [];
    for (const g of groups) {
      expect(g.code).not.toBe('—');
      for (const e of g.entries) names.push(e.district.n);
    }
    expect(names.length).toBe(districts.districts.length);
    expect(new Set(names).size).toBe(names.length);
    expect(groups.reduce((s, g) => s + g.entries.length, 0)).toBe(districts.districts.length);
    // «Прочих» районов быть не должно: состав округов покрывает все районы
    expect(groups.some((g) => g.code === '—')).toBe(false);
  });

  it('округ определяется по названию (с учётом ё/регистра), районы отсортированы', () => {
    expect(okrugForDistrict('Арбат')?.code).toBe('ЦАО');
    expect(okrugForDistrict('митино')?.code).toBe('СЗАО');
    expect(okrugForDistrict('Тёплый Стан')?.code).toBe('ЮЗАО');
    expect(okrugForDistrict('Теплый стан')?.code).toBe('ЮЗАО');
    expect(okrugForDistrict('Неизвестный район')).toBeNull();
    const groups = buildDistrictDirectory(districts.districts);
    for (const g of groups) {
      const ns = g.entries.map((e) => e.district.n);
      expect(ns).toEqual([...ns].sort((a, b) => a.localeCompare(b, 'ru')));
    }
  });

  it('поиск нормализует строку', () => {
    expect(normalizeDistrictQuery('  Тёплый   Стан ')).toBe('теплый стан');
    expect(normalizeDistrictQuery('СОКОЛЬНИКИ')).toBe('сокольники');
  });

  it('все районы имеют непустые члены округов', () => {
    for (const o of MOSCOW_OKRUGS) {
      expect(o.members.length).toBeGreaterThan(0);
      expect(o.name.length).toBeGreaterThan(5);
    }
    expect(MOSCOW_OKRUGS.reduce((s, o) => s + o.members.length, 0)).toBeGreaterThanOrEqual(119);
  });
});

describe('D5: измерение района по реальным границам', () => {
  it('measureDistrict считает центр и габариты по кольцам, а не по одной точке', () => {
    const arbat = districts.districts.find((d) => d.n === 'Арбат')!;
    const mitino = districts.districts.find((d) => d.n === 'Митино')!;
    const mArbat = measureDistrict(arbat);
    const mMitino = measureDistrict(mitino);
    expect(mArbat.spanM).toBeGreaterThan(500);
    expect(mArbat.spanM).toBeLessThan(4000);
    expect(mMitino.spanM).toBeGreaterThan(mArbat.spanM);
    expect(mArbat.widthM).toBeGreaterThan(0);
    expect(mArbat.depthM).toBeGreaterThan(0);
    expect(Math.abs(mArbat.centerLat - arbat.c[0])).toBeLessThan(0.03);
    expect(Math.abs(mArbat.centerLon - arbat.c[1])).toBeLessThan(0.05);
    expect(mArbat.spanM).toBeGreaterThanOrEqual(Math.max(mArbat.widthM, mArbat.depthM) - 1e-6);
  });
});
