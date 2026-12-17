/** Определение района Москвы по координатам (границы OSM admin_level=8 из districts.json). */
import type { District } from './types';

interface DistrictEntry {
  d: District;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  ringBoxes: { minLon: number; maxLon: number; minLat: number; maxLat: number }[];
}

export interface DistrictIndex {
  entries: DistrictEntry[];
}

function pointInRing(lon: number, lat: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function buildDistrictIndex(districts: District[]): DistrictIndex {
  const entries: DistrictEntry[] = [];
  for (const d of districts) {
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    const ringBoxes: DistrictEntry['ringBoxes'] = [];
    for (const ring of d.r) {
      let rminLon = Infinity;
      let rmaxLon = -Infinity;
      let rminLat = Infinity;
      let rmaxLat = -Infinity;
      for (const [lon, lat] of ring) {
        if (lon < rminLon) rminLon = lon;
        if (lon > rmaxLon) rmaxLon = lon;
        if (lat < rminLat) rminLat = lat;
        if (lat > rmaxLat) rmaxLat = lat;
      }
      ringBoxes.push({ minLon: rminLon, maxLon: rmaxLon, minLat: rminLat, maxLat: rmaxLat });
      if (rminLon < minLon) minLon = rminLon;
      if (rmaxLon > maxLon) maxLon = rmaxLon;
      if (rminLat < minLat) minLat = rminLat;
      if (rmaxLat > maxLat) maxLat = rmaxLat;
    }
    if (ringBoxes.length) entries.push({ d, minLon, maxLon, minLat, maxLat, ringBoxes });
  }
  return { entries };
}

export function findDistrict(index: DistrictIndex | null, lat: number, lon: number): string | null {
  if (!index) return null;
  for (const e of index.entries) {
    if (lon < e.minLon || lon > e.maxLon || lat < e.minLat || lat > e.maxLat) continue;
    // внешние кольца (первое — внешнее, остальные могут быть дырами/эксклавами)
    let inside = false;
    for (let i = 0; i < e.d.r.length; i++) {
      const box = e.ringBoxes[i];
      if (lon < box.minLon || lon > box.maxLon || lat < box.minLat || lat > box.maxLat) continue;
      if (pointInRing(lon, lat, e.d.r[i])) inside = i === 0 ? true : false;
    }
    if (inside) return e.d.n;
  }
  return null;
}
