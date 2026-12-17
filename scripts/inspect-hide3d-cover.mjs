import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
for (const [tx, ty] of [[9904, 5121], [9900, 5122], [9900, 5125], [9903, 5122]]) {
  const url = tpl.replace('{z}', 14).replace('{x}', tx).replace('{y}', ty);
  const vt = new VectorTile(new PbfReader(new Uint8Array(await (await fetch(url)).arrayBuffer())));
  const b = vt.layers.building;
  if (!b) continue;
  const bbox = [];
  for (let i = 0; i < b.length; i++) {
    const f = b.feature(i); const ring = f.loadGeometry()[0];
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, sx = 0, sy = 0;
    for (const p of ring) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); sx += p.x; sy += p.y; }
    bbox.push({ minX, maxX, minY, maxY, cx: sx / ring.length, cy: sy / ring.length, f });
  }
  let total = 0, covered = 0; const uncovered = [];
  for (let i = 0; i < b.length; i++) {
    const f = b.feature(i);
    if (!f.properties.hide_3d) continue;
    total++;
    const me = bbox[i];
    const hit = bbox.find((o, j) => j !== i && o.f.properties.render_min_height > 0 && o.f.properties.render_height >= f.properties.render_height - 0.5 && o.minX <= me.cx && o.maxX >= me.cx && o.minY <= me.cy && o.maxY >= me.cy);
    if (hit) covered++; else uncovered.push({ id: f.id, h: f.properties.render_height, areaPts: f.loadGeometry()[0].length, c: [Math.round(me.cx), Math.round(me.cy)] });
  }
  console.log(`tile ${tx},${ty}: hide_3d total=${total}, covered by parts=${covered}, uncovered=${uncovered.length}`);
  console.log('  uncovered sample:', JSON.stringify(uncovered.slice(0, 10)));
}
