import { describe, expect, it } from 'vitest';
import {
  ATMOSPHERE,
  atmosphereAtHour,
  hourToPreset,
  normalizeHour,
  TIME_OF_DAY_ORDER,
  TIME_PRESET_HOURS,
} from './atmosphere';
import {
  computeEnvironmentEffects,
  SEASON_ORDER,
  SEASON_PRESETS,
  WEATHER_ORDER,
  WEATHER_PRESETS,
  type Season,
  type WeatherKind,
} from './weather';

describe('D4: время суток и солнечная модель', () => {
  it('normalizeHour приводит часы в [0, 24)', () => {
    expect(normalizeHour(25)).toBeCloseTo(1, 9);
    expect(normalizeHour(-1)).toBeCloseTo(23, 9);
    expect(normalizeHour(24)).toBeCloseTo(0, 9);
    expect(normalizeHour(Number.NaN)).toBe(12);
  });

  it('hourToPreset распределяет сутки по пяти периодам', () => {
    expect(hourToPreset(3)).toBe('night');
    expect(hourToPreset(6)).toBe('dawn');
    expect(hourToPreset(9)).toBe('morning');
    expect(hourToPreset(13.5)).toBe('day');
    expect(hourToPreset(19.5)).toBe('sunset');
    expect(hourToPreset(23)).toBe('night');
    expect(hourToPreset(22)).toBe('night');
  });

  it('день светлее ночи: выше солнце, сильнее свет, ночь включает окна и фонари', () => {
    const day = atmosphereAtHour(13.5, 'summer');
    const night = atmosphereAtHour(23.5, 'summer');
    expect(day.actualSunElevationDeg).toBeGreaterThan(40);
    expect(night.actualSunElevationDeg).toBeLessThan(0);
    expect(day.night).toBeLessThan(0.05);
    expect(night.night).toBeGreaterThan(0.95);
    expect(day.sunIntensity).toBeGreaterThan(night.sunIntensity);
    expect(day.hemiIntensity).toBeGreaterThan(night.hemiIntensity);
    expect(night.osmBrightness).toBeLessThan(day.osmBrightness);
    expect(night.sunAzimuthDeg).toBe(140);
  });

  it('сезон меняет высоту солнца: летом выше, чем зимой', () => {
    const summer = atmosphereAtHour(13.5, 'summer');
    const winter = atmosphereAtHour(13.5, 'winter');
    expect(summer.actualSunElevationDeg).toBeGreaterThan(winter.actualSunElevationDeg + 15);
  });

  it('именованные пресеты соответствуют характерным часам и порядку', () => {
    expect(TIME_OF_DAY_ORDER).toEqual(['dawn', 'morning', 'day', 'sunset', 'night']);
    for (const key of TIME_OF_DAY_ORDER) {
      expect(ATMOSPHERE[key].hour).toBeCloseTo(TIME_PRESET_HOURS[key], 9);
      expect(ATMOSPHERE[key].label.length).toBeGreaterThan(0);
    }
    expect(ATMOSPHERE.night.night).toBeGreaterThan(0.9);
    expect(ATMOSPHERE.day.night).toBeLessThan(0.1);
  });
});

describe('D4: погода и сезоны', () => {
  const allWeather = WEATHER_ORDER;
  const allSeasons = SEASON_ORDER;

  it('все пресеты определены и дают конечные эффекты', () => {
    for (const w of allWeather) {
      expect(WEATHER_PRESETS[w].label.length).toBeGreaterThan(0);
      for (const s of allSeasons) {
        const fx = computeEnvironmentEffects(w, s);
        expect(fx.weather).toBe(w);
        expect(fx.season).toBe(s);
        for (const v of [fx.cloud, fx.fogMul, fx.lightMul, fx.wetness, fx.snowCover, fx.osmBrightMul, fx.osmSatMul]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(fx.snowCover).toBeGreaterThanOrEqual(0);
        expect(fx.snowCover).toBeLessThanOrEqual(1);
      }
    }
  });

  it('дождь: частицы, мокрые поверхности, приглушённый свет и плотнее дымка', () => {
    const clear = computeEnvironmentEffects('clear', 'summer');
    const rain = computeEnvironmentEffects('rain', 'summer');
    expect(rain.particles).toBe('rain');
    expect(clear.particles).toBeNull();
    expect(rain.wetness).toBeGreaterThan(0.5);
    expect(rain.lightMul).toBeLessThan(clear.lightMul);
    expect(rain.fogMul).toBeGreaterThan(clear.fogMul);
    expect(rain.osmBrightMul).toBeLessThan(1);
  });

  it('снег: частицы снега; зимой снежный покров больше, чем летом', () => {
    const snowWinter = computeEnvironmentEffects('snow', 'winter');
    const snowSummer = computeEnvironmentEffects('snow', 'summer');
    const clearWinter = computeEnvironmentEffects('clear', 'winter');
    const clearSummer = computeEnvironmentEffects('clear', 'summer');
    expect(snowWinter.particles).toBe('snow');
    expect(snowWinter.snowCover).toBeGreaterThan(0.7);
    expect(clearWinter.snowCover).toBeGreaterThan(clearSummer.snowCover);
    expect(snowSummer.snowCover).toBeGreaterThan(0.3);
  });

  it('туман: малая видимость (максимальная плотность дымки)', () => {
    const fog = computeEnvironmentEffects('fog', 'autumn');
    for (const w of allWeather) {
      if (w === 'fog') continue;
      expect(fog.fogMul).toBeGreaterThanOrEqual(WEATHER_PRESETS[w].fogMul);
    }
    expect(fog.veilAlpha).toBeGreaterThan(0.15);
  });

  it('сезоны меняют цвета растительности и тонирование парков', () => {
    const crowns = new Set(allSeasons.map((s) => SEASON_PRESETS[s].deciduousCrown));
    expect(crowns.size).toBe(4);
    const summer = computeEnvironmentEffects('clear', 'summer');
    const autumn = computeEnvironmentEffects('clear', 'autumn');
    expect(autumn.deciduousCrown).not.toBe(summer.deciduousCrown);
    expect(autumn.parkTint[0]).toBeGreaterThan(autumn.parkTint[2]);
  });

  it('типы погоды и сезонов покрывают все ключи пресетов', () => {
    const ws: WeatherKind[] = ['clear', 'cloudy', 'overcast', 'rain', 'snow', 'fog'];
    const ss: Season[] = ['spring', 'summer', 'autumn', 'winter'];
    expect([...allWeather].sort()).toEqual([...ws].sort());
    expect([...allSeasons].sort()).toEqual([...ss].sort());
  });
});
