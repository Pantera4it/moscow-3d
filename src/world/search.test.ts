import { describe, expect, it } from 'vitest';
import { editDistanceAtMost, searchPlaces, type SearchItem } from './search';

function item(partial: Partial<SearchItem> & Pick<SearchItem, 'id' | 'title' | 'kind' | 'kindLabel'>): SearchItem {
  return {
    subtitle: partial.kindLabel,
    lat: 55.75,
    lon: 37.62,
    altitude: 0,
    range: 400,
    pitchDeg: -30,
    description: '',
    facts: [],
    ...partial,
  };
}

const index: SearchItem[] = [
  item({ id: 'street:tverskaya', title: 'улица Тверская', kind: 'street', kindLabel: 'Улица' }),
  item({ id: 'street:tverskaya-yam', title: 'Тверская-Ямская улица', kind: 'street', kindLabel: 'Улица' }),
  item({ id: 'building:1', title: 'улица Тверская, 13', kind: 'building', kindLabel: 'Здание / адрес' }),
  item({ id: 'building:2', title: 'улица Тверская, 5', kind: 'building', kindLabel: 'Здание / адрес' }),
  item({ id: 'landmark:red', title: 'Красная площадь', kind: 'landmark', kindLabel: 'Достопримечательность' }),
  item({ id: 'org:hospital', title: 'Городская клиническая больница № 1', kind: 'organization', kindLabel: 'Организация' }),
  item({ id: 'metro:arbat', title: 'Арбатская', kind: 'metro', kindLabel: 'Станция метро' }),
];

describe('D8: ранжирование адресного поиска', () => {
  it('только название улицы → первой идёт улица, а не случайный дом', () => {
    const res = searchPlaces(index, 'Тверская', 5);
    expect(res[0].kind).toBe('street');
    expect(res[0].title).toBe('улица Тверская');
  });

  it('улица + номер дома → первым идёт нужный дом', () => {
    const res = searchPlaces(index, 'Тверская улица, 13', 5);
    expect(res[0].kind).toBe('building');
    expect(res[0].title).toBe('улица Тверская, 13');
  });

  it('опечатка в названии улицы всё равно находит адрес', () => {
    const res = searchPlaces(index, 'Тверскя 13', 5);
    expect(res.some((r) => r.title === 'улица Тверская, 13')).toBe(true);
  });

  it('неполный запрос находит известное место и организацию', () => {
    expect(searchPlaces(index, 'Красн площ', 5)[0]?.title).toBe('Красная площадь');
    expect(searchPlaces(index, 'Больниц', 5)[0]?.kind).toBe('organization');
  });

  it('отсутствующий адрес возвращает пустой список (без выдуманных совпадений)', () => {
    expect(searchPlaces(index, 'Несуществующая улица, 987', 5)).toEqual([]);
  });

  it('editDistanceAtMost считает замены с отсечением', () => {
    expect(editDistanceAtMost('тверская', 'тверскя', 1)).toBe(true);
    expect(editDistanceAtMost('арбат', 'арбатская', 1)).toBe(false);
  });
});