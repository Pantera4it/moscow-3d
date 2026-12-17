import type { WorldData } from './types';

async function fetchJson<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (e) {
    throw new Error(`Не удалось загрузить ${url}: ${(e as Error).message}`);
  }
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${url}: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

/** Загружает все справочные наборы данных из public/data параллельно. */
export async function loadWorldData(baseUrl: string = import.meta.env.BASE_URL): Promise<WorldData> {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const [districts, metro, epochs, catalog] = await Promise.all([
    fetchJson<WorldData['districts']>(`${base}data/districts.json`),
    fetchJson<WorldData['metro']>(`${base}data/metro.json`),
    fetchJson<WorldData['epochs']>(`${base}data/epochs.json`),
    fetchJson<WorldData['catalog']>(`${base}data/catalog.json`),
  ]);
  return { districts, metro, epochs, catalog };
}
