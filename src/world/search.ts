import type { WorldData } from './types';
import { EXTRA_PLACES } from './places';

export type PlaceKind =
  | 'landmark'
  | 'metro'
  | 'district'
  | 'airport'
  | 'park'
  | 'viewpoint'
  | 'transport'
  | 'street'
  | 'building'
  | 'organization'
  | 'rail'
  | 'bridge';

export interface SearchItem {
  id: string;
  title: string;
  subtitle: string;
  kind: PlaceKind;
  kindLabel: string;
  lat: number;
  lon: number;
  /** Высота точки, на которую смотрит камера при перелёте */
  altitude: number;
  /** Дистанция камеры до точки */
  range: number;
  /** Наклон камеры при перелёте (отрицательный — вниз) */
  pitchDeg: number;
  description: string;
  facts: [string, string][];
  warn?: string;
  source?: string;
  color?: string;
  /** Названия линий метро (для станций) */
  lines?: string[];
  /** Дополнительные строки для поиска (адрес, алиасы, названия POI и т.п.). */
  aliases?: string[];
}

export function intColorToCss(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
}

export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[,;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Строит единый индекс поиска из извлечённых справочных данных. */
export function buildSearchIndex(data: WorldData): SearchItem[] {
  const items: SearchItem[] = [];

  // --- Достопримечательности ---
  for (const lm of data.catalog.landmarks) {
    if (lm.lat == null || lm.lon == null) continue;
    items.push({
      id: `landmark:${lm.builder}`,
      title: lm.name,
      subtitle: 'Достопримечательность · процедурная модель legacy',
      kind: 'landmark',
      kindLabel: 'Достопримечательность',
      lat: lm.lat,
      lon: lm.lon,
      altitude: 18,
      range: 1150,
      pitchDeg: -28,
      description: lm.desc,
      facts: lm.facts,
      warn: lm.warn,
      source: 'Координаты — справочный центр; геометрия в legacy упрощена и не является точной копией.',
    });
  }

  // --- Станции метро (объединяем одноимённые станции разных линий) ---
  const stations = new Map<string, { lat: number; lon: number; lines: { ref: string; name: string; color: string }[] }>();
  for (const line of data.metro.lines) {
    const meta = data.metro.lineFix[line.ref] ?? data.metro.lineMeta[line.ref] ?? { name: `Линия ${line.ref}`, color: 0x8a94a6 };
    const color = intColorToCss(meta.color);
    for (const [name, lat, lon] of line.stations) {
      let entry = stations.get(name);
      if (!entry) {
        entry = { lat, lon, lines: [] };
        stations.set(name, entry);
      }
      if (!entry.lines.some((l) => l.ref === line.ref)) {
        entry.lines.push({ ref: line.ref, name: meta.name, color });
      }
    }
  }
  for (const [name, st] of stations) {
    st.lines.sort((a, b) => a.ref.localeCompare(b.ref, 'ru', { numeric: true }));
    const lineNames = st.lines.map((l) => l.name);
    const depth = data.metro.stationDepths[name];
    const arch = data.metro.architecture[name];
    const facts: [string, string][] = [
      ['Линии', st.lines.map((l) => `${l.ref} · ${l.name}`).join('; ')],
      ['Глубина', depth != null ? `${depth} м (справочно)` : 'нет точных данных'],
    ];
    if (arch) facts.push(['Архитектура', `${arch.type} · ${arch.note}`]);
    items.push({
      id: `metro:${name}`,
      title: name,
      subtitle: `Метро · ${lineNames.join(', ')}`,
      kind: 'metro',
      kindLabel: 'Станция метро',
      lat: st.lat,
      lon: st.lon,
      altitude: 0,
      range: 750,
      pitchDeg: -40,
      description: `Станция Московского метрополитена «${name}». Линии: ${lineNames.join(', ')}.`,
      facts,
      warn: 'Координаты станции — приближённые (сотни метров); глубины — справочные или условные.',
      source: 'Справочная сеть метро из legacy MOSCOW 3D.',
      color: st.lines[0]?.color,
      lines: lineNames,
    });
  }

  // --- Районы Москвы ---
  for (const d of data.districts.districts) {
    items.push({
      id: `district:${d.n}`,
      title: d.n,
      subtitle: `Район Москвы · ${d.a.toFixed(2)} км²`,
      kind: 'district',
      kindLabel: 'Район',
      lat: d.c[0],
      lon: d.c[1],
      altitude: 0,
      range: 4200,
      pitchDeg: -48,
      description: `Район Москвы «${d.n}». Границы — OpenStreetMap (admin_level=8), извлечены из legacy-файла.`,
      facts: [
        ['Площадь', `${d.a.toFixed(2)} км²`],
        ['Центр', `${d.c[0].toFixed(4)}, ${d.c[1].toFixed(4)}`],
        ['Колец границы', String(d.r.length)],
      ],
      source: '© OpenStreetMap contributors, ODbL 1.0',
    });
  }

  // --- Аэропорты ---
  for (const a of data.catalog.airports) {
    items.push({
      id: `airport:${a.code}`,
      title: `${a.name} (${a.code})`,
      subtitle: `Аэропорт · ${a.city}`,
      kind: 'airport',
      kindLabel: 'Аэропорт',
      lat: a.lat,
      lon: a.lon,
      altitude: 0,
      range: 5200,
      pitchDeg: -38,
      description: `Аэропорт ${a.name} (${a.code}), ${a.city}. Справочные данные из каталога legacy.`,
      facts: [
        ['Код ИАТА', a.code],
        ['Город', a.city],
        ['ВПП', `${a.runways} × ${a.len} м, ширина ${a.width} м`],
        ['Курс ВПП', `${a.hdg}°`],
      ],
      source: 'Справочный каталог legacy MOSCOW 3D.',
    });
  }

  // --- Парки ---
  for (const p of data.catalog.parkPoints) {
    items.push({
      id: `park:${p.name}`,
      title: p.name,
      subtitle: 'Парк · справочная точка',
      kind: 'park',
      kindLabel: 'Парк',
      lat: p.lat,
      lon: p.lon,
      altitude: 0,
      range: Math.max(900, p.r * 2.4),
      pitchDeg: -35,
      description: `Зелёная зона «${p.name}» (радиус окрестности ≈ ${p.r} м).`,
      facts: [['Радиус окрестности', `${p.r} м`]],
      source: 'Справочный каталог legacy MOSCOW 3D.',
    });
  }

  // --- Точки обзора ---
  for (const [i, o] of data.catalog.observationPoints.entries()) {
    items.push({
      id: `viewpoint:${i}`,
      title: o.name,
      subtitle: `Точка обзора · ${o.kind}`,
      kind: 'viewpoint',
      kindLabel: 'Точка обзора',
      lat: o.lat,
      lon: o.lon,
      altitude: 0,
      range: 1400,
      pitchDeg: -25,
      description: `Точка обзора «${o.name}».`,
      facts: [['Тип', o.kind]],
      source: 'Каталог legacy MOSCOW 3D.',
    });
  }

  // --- Дополнительные справочные объекты D4: вокзалы и мосты ---
  for (const extra of EXTRA_PLACES) {
    items.push({
      id: extra.id,
      title: extra.name,
      subtitle: extra.kind === 'rail' ? 'Железнодорожный вокзал · справочно' : 'Мост · справочно',
      kind: extra.kind,
      kindLabel: extra.kind === 'rail' ? 'Вокзал' : 'Мост',
      lat: extra.lat,
      lon: extra.lon,
      altitude: 0,
      range: extra.kind === 'rail' ? 650 : 520,
      pitchDeg: -28,
      description: extra.desc,
      facts: extra.facts,
      warn: extra.warn,
      source: 'Справочные данные D4 (координаты и датировка приближённые); модель процедурная.',
    });
  }

  return items;
}

/** Расстояние Левенштейна с ранним отсечением по порогу maxDist. */
export function editDistanceAtMost(a: string, b: string, maxDist: number): boolean {
  if (Math.abs(a.length - b.length) > maxDist) return false;
  if (a === b) return true;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > maxDist) return false;
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length] <= maxDist;
}

/** Есть ли слово в haystack с опечаткой (1–2 замены в зависимости от длины токена). */
function fuzzyWordMatch(token: string, haystack: string): boolean {
  const maxDist = token.length >= 7 ? 2 : token.length >= 4 ? 1 : 0;
  if (maxDist === 0) return false;
  for (const word of haystack.split(' ')) {
    if (Math.abs(word.length - token.length) > maxDist) continue;
    if (editDistanceAtMost(token, word, maxDist)) return true;
  }
  return false;
}

/**
 * Ранжированный поиск по названию, подзаголовку, типу и алиасам.
 * D8: неполные запросы (подстроки), разные варианты написания (через normalize),
 * приоритет улицы без номера дома и конкретного дома с номером, а при отсутствии
 * точных токенов — нечёткий проход по опечаткам.
 */
export function searchPlaces(index: SearchItem[], query: string, limit = 14): SearchItem[] {
  const q = normalizeSearchText(query);
  if (!q) return [];
  const tokens = q.split(' ').filter(Boolean);
  const hasDigit = /\d/.test(q);
  const hasStreetWord = /(улиц|проспект|переул|проезд|бульвар|шоссе|набережн|площад|аллея|тупик|микрорайон)/.test(q);

  const runPass = (fuzzy: boolean): { item: SearchItem; score: number }[] => {
    const scored: { item: SearchItem; score: number }[] = [];
    for (const item of index) {
      const title = normalizeSearchText(item.title);
      const aliases = item.aliases && item.aliases.length ? ` ${normalizeSearchText(item.aliases.join(' '))}` : '';
      const haystack = `${title} ${normalizeSearchText(item.subtitle)} ${normalizeSearchText(item.kindLabel)}${aliases}`;
      let matched = true;
      for (const t of tokens) {
        if (haystack.includes(t)) continue;
        if (fuzzy && fuzzyWordMatch(t, haystack)) continue;
        matched = false;
        break;
      }
      if (!matched) continue;
      let score = 0;
      const wholeWord = title === q || title.startsWith(q + ' ') || title.endsWith(' ' + q) || title.includes(' ' + q + ' ');
      if (title === q) score += 200;
      else if (wholeWord) score += 130;
      else if (title.startsWith(q)) score += 80;
      else if (title.includes(q)) score += 60;
      for (const t of tokens) if (title.includes(t)) score += 15;
      // Алиасы (адрес/название организации/алиас улицы) помогают поиску, но чуть ниже заголовка
      for (const t of tokens) if (aliases.includes(t)) score += 6;
      // Немного выше поднимаем достопримечательности, метро и точные адреса/улицы
      if (item.kind === 'landmark') score += 8;
      if (item.kind === 'metro') score += 5;
      if (item.kind === 'street' || item.kind === 'building' || item.kind === 'rail') score += 3;
      // D8: без номера дома показываем улицу, а не случайное здание; с номером — дом.
      if (!hasDigit && item.kind === 'street') score += 22;
      if (hasDigit && item.kind === 'building') score += 25;
      if (hasStreetWord && item.kind === 'street') score += 30;
      if (fuzzy) score -= 30; // нечёткие совпадения всегда ниже точных
      score -= Math.min(20, title.length * 0.15);
      scored.push({ item, score });
    }
    return scored;
  };

  let scored = runPass(false);
  if (!scored.length) scored = runPass(true);
  scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title, 'ru'));
  return scored.slice(0, limit).map((s) => s.item);
}
