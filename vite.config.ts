import { defineConfig } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const CESIUM_BUILD_DIR = 'node_modules/cesium/Build/Cesium';
const CESIUM_ASSET_DIRS = ['Workers', 'ThirdParty', 'Assets', 'Widgets'] as const;

/**
 * CesiumJS требует собственные статические ресурсы (Workers, ThirdParty, Assets, Widgets)
 * по адресу CESIUM_BASE_URL. Копируем их в dist/cesium при сборке; в dev-режиме
 * vite-plugin-static-copy отдаёт их напрямую.
 *
 * Важно: src у vite-plugin-static-copy 4 — путь относительно корня проекта с прямыми
 * слешами; структура каталогов сохраняется, поэтому rename.stripBase = 4 срезает
 * сегменты «node_modules/cesium/Build/Cesium», оставляя Workers/…, ThirdParty/… и т.д.
 */
export default defineConfig({
  base: './',
  plugins: [
    viteStaticCopy({
      targets: CESIUM_ASSET_DIRS.map((dir) => ({
        src: `${CESIUM_BUILD_DIR}/${dir}`,
        dest: 'cesium',
        rename: { stripBase: 4 },
      })),
    }),
  ],
  server: {
    port: 5173,
    host: '127.0.0.1',
    open: false,
  },
  preview: {
    port: 4173,
    host: '127.0.0.1',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 5600,
    sourcemap: false,
  },
  optimizeDeps: {
    include: ['cesium', 'three', 'zustand'],
  },
});
