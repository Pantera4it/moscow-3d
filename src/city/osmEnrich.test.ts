import { describe, expect, it } from 'vitest';
import { cellBbox, cellKeyFor, parseOsmMapXml } from './osmEnrich';

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<osm version="0.6" generator="test">
  <node id="1" lat="55.7600" lon="37.6300">
    <tag k="entrance" v="main"/>
    <tag k="addr:street" v="улица Тестовая"/>
    <tag k="addr:housenumber" v="5"/>
  </node>
  <node id="2" lat="55.7610" lon="37.6310">
    <tag k="entrance" v="staircase"/>
  </node>
  <node id="3" lat="55.7620" lon="37.6320">
    <tag k="highway" v="crossing"/>
  </node>
  <node id="4" lat="55.7625" lon="37.6325">
    <tag k="entrance" v="no"/>
  </node>
  <node id="10" lat="55.7600" lon="37.6300"/>
  <node id="11" lat="55.7601" lon="37.6301"/>
  <node id="12" lat="55.7602" lon="37.6302"/>
  <node id="13" lat="55.7610" lon="37.6300"/>
  <node id="14" lat="55.7611" lon="37.6301"/>
  <way id="100"><nd ref="10"/><nd ref="11"/><nd ref="12"/></way>
  <way id="101"><nd ref="12"/><nd ref="13"/><nd ref="14"/></way>
  <node id="20" lat="55.7605" lon="37.6305">
    <tag k="railway" v="tram_stop"/>
    <tag k="name" v="Трамвайная А"/>
  </node>
  <relation id="500">
    <member type="way" ref="100" role=""/>
    <member type="way" ref="101" role=""/>
    <member type="node" ref="20" role="stop"/>
    <tag k="route" v="tram"/>
    <tag k="ref" v="А"/>
    <tag k="name" v="Трамвай А: Тест &amp; Тест"/>
  </relation>
  <relation id="501">
    <member type="way" ref="100" role=""/>
    <tag k="route" v="bus"/>
    <tag k="ref" v="1"/>
  </relation>
</osm>`;

describe('D6: парсер OSM API (входы и трамвайные маршруты)', () => {
  it('извлекает только реальные входы entrance (кроме entrance=no)', () => {
    const res = parseOsmMapXml(SAMPLE_XML);
    expect(res.entrances).toHaveLength(2);
    expect(res.entrances[0]).toMatchObject({ id: 1, type: 'main', street: 'улица Тестовая', housenumber: '5' });
    expect(res.entrances[1]).toMatchObject({ id: 2, type: 'staircase' });
    expect(res.entrances.some((e) => e.id === 3 || e.id === 4)).toBe(false);
  });

  it('извлекает трамвайные остановки', () => {
    const res = parseOsmMapXml(SAMPLE_XML);
    expect(res.tramStops).toEqual([{ lat: 55.7605, lon: 37.6305, name: 'Трамвайная А' }]);
  });

  it('строит геометрию только для route=tram и декодирует XML-сущности', () => {
    const res = parseOsmMapXml(SAMPLE_XML);
    expect(res.tramRoutes).toHaveLength(1);
    const r = res.tramRoutes[0];
    expect(r.ref).toBe('А');
    expect(r.name).toBe('Трамвай А: Тест & Тест');
    expect(r.parts).toHaveLength(2);
    expect(r.parts[0]).toHaveLength(3);
    expect(r.parts[1]).toHaveLength(3);
    expect(r.parts[0][0]).toEqual([55.76, 37.63]);
  });

  it('ячейка и bbox согласованы и покрывают точку с запасом', () => {
    const key = cellKeyFor(55.7658, 37.6625);
    const bb = cellBbox(key);
    expect(key).toMatch(/^-?\d+_-?\d+$/);
    expect(55.7658).toBeGreaterThan(bb.minLat);
    expect(55.7658).toBeLessThan(bb.maxLat);
    expect(37.6625).toBeGreaterThan(bb.minLon);
    expect(37.6625).toBeLessThan(bb.maxLon);
    expect(cellKeyFor(55.7658, 37.6625)).toBe(key);
  });
});
