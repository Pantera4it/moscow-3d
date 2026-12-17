import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
const url = tpl.replace('{z}', '14').replace('{x}', '9904').replace('{y}', '5121');
const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
const vt = new VectorTile(new PbfReader(buf));
const b = vt.layers.building;
console.log('buildings:', b.length);
// Find buildings with large footprint / heights, collect ids
const sample = [];
for (let i = 0; i < b.length && sample.length < 6; i++) {
  const f = b.feature(i);
  sample.push({ id: f.id, h: f.properties.render_height, mh: f.properties.render_min_height, colour: f.properties.colour, hide: f.properties.hide_3d });
}
console.log(JSON.stringify(sample));
for (const s of sample.slice(0, 4)) {
  const t0 = performance.now();
  try {
    const res = await fetch(`https://api.openstreetmap.org/api/0.6/way/${s.id}/full.json`, {
      headers: { 'User-Agent': 'moscow-3d-research/0.1' },
      signal: AbortSignal.timeout(15000),
    });
    const ms = Math.round(performance.now() - t0);
    const header = res.headers.get('access-control-allow-origin');
    const text = await res.text();
    console.log(`\nway ${s.id}: status=${res.status} ms=${ms} cors=${header} bytes=${text.length}`);
    if (res.ok) {
      const j = JSON.parse(text);
      const way = j.elements.find((e) => e.type === 'way');
      console.log('  nodes:', j.elements.filter((e) => e.type === 'node').length, 'tags:', JSON.stringify(way?.tags));
    } else console.log('  body:', text.slice(0, 160).replace(/\s+/g, ' '));
  } catch (e) { console.log(`way ${s.id}: ERROR ${e.message}`); }
  await new Promise((r) => setTimeout(r, 300));
}
