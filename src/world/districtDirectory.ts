/**
 * D5: справочник административных округов Москвы и привязка к ним районов из districts.json.
 *
 * Состав округов взят из старой версии MOSCOW 3D (`ADDR_AO` в legacy moscow_3d.html,
 * 9 округов старой Москвы: ЦАО, САО, СВАО, ВАО, ЮВАО, ЮАО, ЮЗАО, ЗАО, СЗАО; всего 119 районов
 * из загруженных границ OSM admin_level=8). ТиНАО в districts.json не имеет полигонов и здесь
 * не выдумывается. Геометрия для перелёта считается по реальным кольцам района.
 */
import type { District } from './types';

export interface OkrugDef {
  code: string;
  name: string;
  short: string;
  members: string[];
}

export const MOSCOW_OKRUGS: OkrugDef[] = [
  {
    code: 'ЦАО',
    name: 'Центральный административный округ',
    short: 'Центр',
    members: [
      'Арбат', 'Басманный', 'Замоскворечье', 'Красносельский', 'Мещанский',
      'Пресненский', 'Таганский', 'Тверской', 'Хамовники', 'Якиманка',
    ],
  },
  {
    code: 'САО',
    name: 'Северный административный округ',
    short: 'Север',
    members: [
      'Аэропорт', 'Беговой', 'Бескудниковский', 'Войковский', 'Восточное Дегунино', 'Головинский',
      'Дмитровский', 'Западное Дегунино', 'Коптево', 'Левобережный', 'Молжаниновский',
      'Савёловский', 'Сокол', 'Тимирязевский', 'Ховрино', 'Хорошёвский',
    ],
  },
  {
    code: 'СВАО',
    name: 'Северо-Восточный административный округ',
    short: 'Северо-Восток',
    members: [
      'Алексеевский', 'Алтуфьевский', 'Бабушкинский', 'Бибирево', 'Бутырский', 'Лианозово',
      'Лосиноостровский', 'Марфино', 'Марьина Роща', 'Останкинский', 'Отрадное', 'Ростокино',
      'Свиблово', 'Северное Медведково', 'Северный', 'Южное Медведково', 'Ярославский',
    ],
  },
  {
    code: 'ВАО',
    name: 'Восточный административный округ',
    short: 'Восток',
    members: [
      'Богородское', 'Вешняки', 'Восточное Измайлово', 'Восточный', 'Гольяново', 'Ивановское',
      'Измайлово', 'Косино-Ухтомский', 'Метрогородок', 'Новогиреево', 'Новокосино', 'Перово',
      'Преображенское', 'Северное Измайлово', 'Соколиная Гора', 'Сокольники',
    ],
  },
  {
    code: 'ЮВАО',
    name: 'Юго-Восточный административный округ',
    short: 'Юго-Восток',
    members: [
      'Выхино-Жулебино', 'Капотня', 'Кузьминки', 'Лефортово', 'Люблино', 'Марьино',
      'Некрасовка', 'Нижегородский', 'Печатники', 'Рязанский', 'Текстильщики', 'Южнопортовый',
    ],
  },
  {
    code: 'ЮАО',
    name: 'Южный административный округ',
    short: 'Юг',
    members: [
      'Бирюлёво Восточное', 'Бирюлёво Западное', 'Братеево', 'Даниловский', 'Донской', 'Зябликово',
      'Москворечье-Сабурово', 'Нагатино-Садовники', 'Нагатинский Затон', 'Нагорный',
      'Орехово-Борисово Северное', 'Орехово-Борисово Южное', 'Царицыно', 'Чертаново Северное',
      'Чертаново Центральное', 'Чертаново Южное',
    ],
  },
  {
    code: 'ЮЗАО',
    name: 'Юго-Западный административный округ',
    short: 'Юго-Запад',
    members: [
      'Академический', 'Гагаринский', 'Зюзино', 'Коньково', 'Котловка', 'Ломоносовский',
      'Обручевский', 'Северное Бутово', 'Тёплый Стан', 'Черёмушки', 'Южное Бутово', 'Ясенево',
    ],
  },
  {
    code: 'ЗАО',
    name: 'Западный административный округ',
    short: 'Запад',
    members: [
      'Внуково', 'Дорогомилово', 'Крылатское', 'Кунцево', 'Можайский', 'Ново-Переделкино',
      'Очаково-Матвеевское', 'Проспект Вернадского', 'Раменки', 'Солнцево',
      'Тропарёво-Никулино', 'Филёвский Парк', 'Фили-Давыдково',
    ],
  },
  {
    code: 'СЗАО',
    name: 'Северо-Западный административный округ',
    short: 'Северо-Запад',
    members: [
      'Куркино', 'Митино', 'Покровское-Стрешнево', 'Северное Тушино', 'Строгино',
      'Хорошёво-Мнёвники', 'Щукино', 'Южное Тушино',
    ],
  },
];

export interface DistrictDirectoryEntry {
  district: District;
  okrug: string;
  okrugName: string;
  /** Нормализованное название для поиска (нижний регистр, ё → е). */
  query: string;
}

export interface DistrictDirectoryGroup {
  code: string;
  name: string;
  entries: DistrictDirectoryEntry[];
}

export function normalizeDistrictQuery(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

const OKRUG_BY_MEMBER: Map<string, OkrugDef> = (() => {
  const m = new Map<string, OkrugDef>();
  for (const o of MOSCOW_OKRUGS) {
    for (const member of o.members) m.set(normalizeDistrictQuery(member), o);
  }
  return m;
})();

export function okrugForDistrict(name: string): OkrugDef | null {
  return OKRUG_BY_MEMBER.get(normalizeDistrictQuery(name)) ?? null;
}

/** Группирует районы из districts.json по округам (119 районов, без выдуманных). */
export function buildDistrictDirectory(districts: District[]): DistrictDirectoryGroup[] {
  const groups = new Map<string, DistrictDirectoryGroup>();
  for (const o of MOSCOW_OKRUGS) {
    groups.set(o.code, { code: o.code, name: o.name, entries: [] });
  }
  const other: DistrictDirectoryEntry[] = [];
  for (const d of districts) {
    const o = okrugForDistrict(d.n);
    const entry: DistrictDirectoryEntry = {
      district: d,
      okrug: o ? o.code : '—',
      okrugName: o ? o.name : 'Без округа',
      query: normalizeDistrictQuery(d.n),
    };
    const g = o ? groups.get(o.code) : null;
    if (g) g.entries.push(entry);
    else other.push(entry);
  }
  const out: DistrictDirectoryGroup[] = [];
  for (const o of MOSCOW_OKRUGS) {
    const g = groups.get(o.code)!;
    if (!g.entries.length) continue;
    g.entries.sort((a, b) => a.district.n.localeCompare(b.district.n, 'ru'));
    out.push(g);
  }
  if (other.length) {
    other.sort((a, b) => a.district.n.localeCompare(b.district.n, 'ru'));
    out.push({ code: '—', name: 'Прочие районы', entries: other });
  }
  return out;
}

export interface DistrictMeasure {
  centerLat: number;
  centerLon: number;
  /** Ширина/глубина габаритов реального контура, м. */
  widthM: number;
  depthM: number;
  spanM: number;
  areaKm2: number;
}

/**
 * Измеряет район по его реальным кольцам (не по заранее заданной точке):
 * центр прямоугольника габаритов и максимальный размер в метрах (локальная равнопромежуточная
 * проекция вокруг центра из districts.json).
 */
export function measureDistrict(d: District): DistrictMeasure {
  const lat0 = d.c[0];
  const lon0 = d.c[1];
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let has = false;
  for (const ring of d.r) {
    for (const [lon, lat] of ring) {
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      const x = (lon - lon0) * mPerLon;
      const z = -(lat - lat0) * mPerLat;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      has = true;
    }
  }
  if (!has) {
    return { centerLat: lat0, centerLon: lon0, widthM: 0, depthM: 0, spanM: 0, areaKm2: d.a };
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const widthM = maxX - minX;
  const depthM = maxZ - minZ;
  return {
    centerLat: lat0 - cz / mPerLat,
    centerLon: lon0 + cx / mPerLon,
    widthM,
    depthM,
    spanM: Math.max(widthM, depthM),
    areaKm2: d.a,
  };
}
