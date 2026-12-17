import { describe, expect, it } from 'vitest';
import { chooseStyle, poiClassSignals, STYLE_ID, styleIdOf } from './palette';

describe('архитектурная классификация зданий', () => {
  it('различает POI-сигналы функций', () => {
    const s = poiClassSignals(['industrial/warehouse', 'office/company', 'shop/supermarket', 'hospital/clinic']);
    expect(s.industrial).toBeGreaterThan(0);
    expect(s.office).toBeGreaterThan(0);
    expect(s.commercial).toBeGreaterThan(0);
    expect(s.public).toBeGreaterThan(0);
    expect(poiClassSignals(undefined)).toEqual({ industrial: 0, office: 0, commercial: 0, public: 0 });
  });

  it('выбирает промышленный стиль по POI/большому пятну', () => {
    expect(chooseStyle(0.5, 12, 3200, false, ['industrial/warehouse'])).toBe('industrial');
    expect(chooseStyle(0.2, 9, 6000, false)).toBe('industrial');
  });

  it('выбирает деловой центр для офисных высотных зданий', () => {
    expect(chooseStyle(0.5, 70, 1800, false, ['office/company'])).toBe('business');
    expect(chooseStyle(0.5, 35, 2600, false, ['office/government'])).toBe('business');
  });

  it('выбирает торговый/общественный стиль', () => {
    expect(chooseStyle(0.5, 20, 1200, false, ['shop/supermarket'])).toBe('commercial');
    expect(chooseStyle(0.5, 18, 1400, false, ['school/school'])).toBe('commercial');
    expect(chooseStyle(0.5, 96, 3000, false, ['shop/supermarket'])).toBe('business');
  });

  it('без POI различает высотки, современные, панельные, сталинки, исторические и малоэтажные', () => {
    expect(chooseStyle(0.5, 120, 1800, false)).toBe('highrise');
    expect(chooseStyle(0.5, 70, 1600, false)).toBe('modern');
    expect(chooseStyle(0.2, 24, 900, false)).toBe('panel');
    expect(chooseStyle(0.6, 24, 900, false)).toBe('historic');
    expect(chooseStyle(0.8, 24, 900, false)).toBe('stalin');
    expect(chooseStyle(0.5, 7, 150, false)).toBe('lowrise');
  });

  it('у каждого стиля есть числовой id шейдера (1..9) и он уникален', () => {
    const ids = Object.values(STYLE_ID);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toBeGreaterThanOrEqual(1);
      expect(id).toBeLessThanOrEqual(9);
    }
    expect(styleIdOf('historic')).toBe(1);
    expect(styleIdOf('lowrise')).toBe(9);
  });
});
