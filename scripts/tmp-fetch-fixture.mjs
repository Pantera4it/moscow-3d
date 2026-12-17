import fs from 'node:fs';
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const tpl = tj.tiles[0];
for (const [x, y] of [[9901, 5139]]) {
  const url = tpl.replace('{z}', 14).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url);
  const buf = new Uint8Array(await res.arrayBuffer());
  console.log(x, y, res.status, buf.length);
  fs.writeFileSync(`src/city/__fixtures__/tile-z14-x${x}-y${y}.pbf`, buf);
}
