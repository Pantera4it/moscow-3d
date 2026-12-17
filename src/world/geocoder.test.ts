import { describe, expect, it } from 'vitest';
import {
  AddressGeocoder,
  corpusFromHouseNumber,
  normalizeGeocodeQuery,
  nominatimRawToSearchItem,
  type RawNominatim,
} from './geocoder';

function raw(overrides: Partial<RawNominatim>): RawNominatim {
  return {
    place_id: 1,
    osm_type: 'way',
    osm_id: 100,
    lat: '55.7650',
    lon: '37.6050',
    category: 'building',
    type: 'yes',
    place_rank: 30,
    addresstype: 'building',
    name: '',
    display_name: 'улица Тверская, 13, Тверской район, Москва',
    boundingbox: ['55.76', '55.77', '37.60', '37.61'],
    address: {
      road: 'улица Тверская',
      house_number: '13',
      suburb: 'Тверской район',
      borough: 'Центральный административный округ',
      city: 'Москва',
    },
    ...overrides,
  };
}

describe('D8: нормализация и маппинг геокодера', () => {
  it('нормализует запрос адреса (регистр, ё, «Москва», запятые)', () => {
    expect(normalizeGeocodeQuery('Москва, Тверская улица, 13')).toBe('тверская улица 13');
    expect(normalizeGeocodeQuery('  г. Москва, ул. Арбат, 1 ')).toBe('ул арбат 1');
    expect(normalizeGeocodeQuery('Ленинградский проспект, 37')).toBe('ленинградский проспект 37');
  });

  it('адресное здание → building с полным адресом, районом и округом', () => {
    const item = nominatimRawToSearchItem(raw({}))!;
    expect(item.kind).toBe('building');
    expect(item.title).toBe('улица Тверская, 13');
    expect(item.subtitle).toContain('Тверской район');
    const facts = Object.fromEntries(item.facts);
    expect(facts['Адрес']).toBe('улица Тверская, 13');
    expect(facts['Район']).toBe('Тверской район');
    expect(facts['Округ']).toBe('Центральный административный округ');
    expect(item.source).toContain('OpenStreetMap');
  });

  it('улица без дома → street (а не случайное здание)', () => {
    const item = nominatimRawToSearchItem(
      raw({
        category: 'highway',
        type: 'residential',
        addresstype: 'road',
        address: { road: 'Тверская улица', suburb: 'Тверской район', city: 'Москва' },
      }),
    )!;
    expect(item.kind).toBe('street');
    expect(item.title).toBe('Тверская улица');
  });

  it('корпус/строение попадает в адрес и факты', () => {
    const item = nominatimRawToSearchItem(
      raw({
        address: {
          road: 'улица Арбат',
          house_number: '1 к2',
          suburb: 'Арбат',
          city: 'Москва',
        },
      }),
    )!;
    expect(item.title).toBe('улица Арбат, 1 к2');
    expect(Object.fromEntries(item.facts)['Корпус / строение']).toBe('к2');
  });

  it('название здания не смешивается с корпусом', () => {
    const item = nominatimRawToSearchItem(
      raw({
        name: 'Бизнес-центр «Альфа»',
        address: {
          road: 'улица Арбат',
          house_number: '1',
          house: 'Бизнес-центр «Альфа»',
          suburb: 'район Арбат',
          city: 'Москва',
        },
      }),
    )!;
    expect(item.title).toBe('улица Арбат, 1');
    expect(Object.fromEntries(item.facts)['Название здания']).toBe('Бизнес-центр «Альфа»');
    expect(Object.fromEntries(item.facts)['Корпус / строение']).toBeUndefined();
  });

  it('corpusFromHouseNumber выделяет корпус/строение', () => {
    expect(corpusFromHouseNumber('37 к2')).toBe('к2');
    expect(corpusFromHouseNumber('12 с1А')).toBe('с1А');
    expect(corpusFromHouseNumber('13')).toBeNull();
  });

  it('организация по названию → organization', () => {
    const item = nominatimRawToSearchItem(
      raw({
        category: 'amenity',
        type: 'hospital',
        addresstype: 'hospital',
        name: 'Городская клиническая больница № 1',
        address: { road: 'Ленинский проспект', house_number: '10', suburb: 'Гагаринский район', city: 'Москва' },
      }),
    )!;
    expect(item.kind).toBe('organization');
    expect(item.title).toBe('Городская клиническая больница № 1');
    expect(item.subtitle).toContain('Организация');
    expect(item.subtitle).toContain('Ленинский проспект, 10');
  });

  it('остановки (bus_stop) не считаются улицами и отбрасываются', () => {
    expect(
      nominatimRawToSearchItem(
        raw({ category: 'highway', type: 'bus_stop', name: 'Больница', address: { road: 'Лечебная улица' } }),
      ),
    ).toBeNull();
  });
});

describe('D8: кэш и устойчивость AddressGeocoder', () => {
  it('повторный запрос берётся из кэша без обращения к сети', async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return { ok: true, json: async () => [raw({})] } as unknown as Response;
    }) as unknown as typeof fetch;
    const geo = new AddressGeocoder();
    const first = await geo.search('Тверская улица, 13', 5, fetcher);
    const second = await geo.search('Москва, Тверская улица, 13', 5, fetcher);
    expect(calls).toBe(1);
    expect(first.length).toBe(1);
    expect(second.length).toBe(1);
    expect(second[0].kind).toBe('building');
  });

  it('ошибка сети не ломает поиск и возвращает пустой список', async () => {
    const fetcher = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const geo = new AddressGeocoder();
    await expect(geo.search('Несуществующий адрес 9999', 5, fetcher)).resolves.toEqual([]);
  });
});