import { Color } from 'three';
import fs from 'node:fs';
const names = Color.NAMES;
const out = `/** CSS-имена цветов (сгенерировано из Three.js Color.NAMES) для разбора properties.colour в воркере. */\nexport const CSS_COLOR_NAMES: Record<string, string> = ${JSON.stringify(names)};\n`;
fs.writeFileSync('src/city/cssColors.ts', out);
console.log('written', Object.keys(names).length, 'names');
