/** Небольшие помощники для DOM и форматирования. */

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatNumber(value: number, digits = 0): string {
  return value.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatLat(lat: number): string {
  return `${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? 'с.ш.' : 'ю.ш.'}`;
}

export function formatLon(lon: number): string {
  return `${Math.abs(lon).toFixed(5)}° ${lon >= 0 ? 'в.д.' : 'з.д.'}`;
}

export function formatHeight(meters: number): string {
  const rounded = Math.round(meters);
  if (Math.abs(rounded) >= 10000) return `${formatNumber(Math.round(rounded / 100) * 100)} м`;
  return `${formatNumber(rounded)} м`;
}

export function formatCoords(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}
